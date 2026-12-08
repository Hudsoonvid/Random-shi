// Starts the server, opens a free Cloudflare tunnel to it, and publishes the tunnel's
// address to GitHub so the website can find this PC. Run with `npm start`.
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
try { process.loadEnvFile(path.join(here, '.env')); } catch { /* none yet */ }
const PORT = Number(process.env.PORT || 8787);
const REPO = process.env.GITHUB_REPO || 'Hudsoonvid/Random-shi';
const BRANCH = 'kindred-backend';

const server = spawn(process.execPath, [path.join(here, 'server.js')], { stdio: 'inherit', env: process.env });
server.on('exit', (code) => { console.log(`server exited (${code})`); process.exit(code ?? 1); });

function findCloudflared() {
  const candidates = [
    'cloudflared',
    'C:\\Program Files (x86)\\cloudflared\\cloudflared.exe',
    'C:\\Program Files\\cloudflared\\cloudflared.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'WinGet', 'Links', 'cloudflared.exe'),
  ];
  for (const c of candidates) {
    try { execFileSync(c, ['--version'], { stdio: 'ignore' }); return c; } catch { /* try next */ }
  }
  return null;
}

// The address is written to backend.json on the repo's `kindred-backend` branch
// (a separate branch, so main's history and the GitHub Pages site are not touched).
async function publish(api) {
  let token;
  try { token = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim(); } catch {
    console.log('GitHub CLI is not logged in (run: gh auth login). The website cannot find this server.'); return;
  }
  const url = `https://api.github.com/repos/${REPO}/contents/backend.json`;
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'User-Agent': 'kindred-server' };
  const cur = await fetch(`${url}?ref=${BRANCH}`, { headers });
  const sha = cur.ok ? (await cur.json()).sha : undefined;
  const content = Buffer.from(JSON.stringify({ api, updated: new Date().toISOString() }, null, 2)).toString('base64');
  const res = await fetch(url, {
    method: 'PUT', headers,
    body: JSON.stringify({ message: `Server ${api ? 'online' : 'offline'}`, content, sha, branch: BRANCH }),
  });
  console.log(res.ok ? `Published server address: ${api || '(offline)'}` : `Could not publish address: ${res.status} ${await res.text()}`);
}

// Cloudflare rate-limits new free tunnels (HTTP 429), so retries back off: 15 s, 30 s, 1 min … up to 10 min.
let retryDelay = 15_000;
let current = null;
function startTunnel() {
  const bin = findCloudflared();
  if (!bin) { console.log('cloudflared is not installed (winget install Cloudflare.cloudflared). Only http://localhost works.'); return; }
  const tunnel = spawn(bin, ['tunnel', '--no-autoupdate', '--url', `http://localhost:${PORT}`], { stdio: ['ignore', 'pipe', 'pipe'] });
  current = tunnel;
  let published = false;
  let lastErr = '';
  const watch = (buf) => {
    const text = String(buf);
    const err = text.match(/(failed[^\n]*|error[^\n]*)/i);
    if (err) lastErr = err[1].slice(0, 160);
    const m = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (m && !published) {
      published = true;
      retryDelay = 15_000;
      publish(m[0]).catch((e) => console.log('publish:', e.message));
    }
  };
  tunnel.stdout.on('data', watch);
  tunnel.stderr.on('data', watch);
  tunnel.on('exit', (code) => {
    const wait = retryDelay;
    retryDelay = Math.min(retryDelay * 2, 600_000);
    console.log(`tunnel stopped (${code})${lastErr ? `: ${lastErr}` : ''}. Trying again in ${Math.round(wait / 1000)} s.`);
    setTimeout(startTunnel, wait);
  });
}
const stop = async () => {
  if (current) { try { await publish(null); } catch { /* ignore */ } }
  current?.kill(); server.kill(); process.exit(0);
};
process.once('SIGINT', stop);
process.once('SIGTERM', stop);

if (process.env.USE_TUNNEL === '0') {
  console.log(`USE_TUNNEL=0: no tunnel. Open http://localhost:${PORT}`);
} else {
  startTunnel();
}
