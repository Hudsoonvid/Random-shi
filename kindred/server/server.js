// Kindred server: accounts, characters, chat and the AI calls. Run with `npm start` (see README).
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
try { process.loadEnvFile(path.join(here, '.env')); } catch { /* no .env yet */ }

const { one, all, run, now, dmThread, ccThread, addMessage, bondsOf, parseChar } = await import('./db.js');
const { PLANS, planOf } = await import('./plans.js');
const { LimitError, checkUser, checkAuthAttempt, spentToday, dailyBudget } = await import('./limits.js');
const { keyConfigured } = await import('./ai.js');
const brain = await import('./brain.js');
const pay = await import('./stripe.js');

const PORT = Number(process.env.PORT || 8787);
const ORIGINS = (process.env.ALLOWED_ORIGINS || 'https://hudsoonvid.github.io,http://localhost:8787').split(',').map((s) => s.trim());
const STATIC_DIR = path.resolve(here, '..');

// ---------- helpers ----------
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (msg) => new HttpError(400, msg);

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  return { salt, hash: crypto.scryptSync(password, salt, 64).toString('hex') };
}

function publicUser(u) {
  const count = one('SELECT COUNT(*) AS n FROM characters WHERE owner_id=?', u.id).n;
  return { id: u.id, username: u.username, tier: u.tier, plan: planOf(u), characterCount: count };
}

function publicChar(c, { owner = false } = {}) {
  const ch = parseChar(c);
  const base = {
    id: ch.id, name: ch.name, avatar: ch.avatar, color: ch.color, personality: ch.personality,
    mood: ch.mood, interests: ch.interests, ownerId: ch.owner_id,
    ownerName: one('SELECT username FROM users WHERE id=?', ch.owner_id)?.username,
    createdAt: ch.created_at,
  };
  if (!owner) return base;
  const lastUser = one("SELECT id FROM messages WHERE thread=? AND sender_type='user' ORDER BY id DESC LIMIT 1", dmThread(ch.id));
  const unread = one("SELECT COUNT(*) AS n FROM messages WHERE thread=? AND sender_type='char' AND id > ?", dmThread(ch.id), lastUser?.id || 0).n;
  const last = one('SELECT text, sender_type, created_at FROM messages WHERE thread=? ORDER BY id DESC LIMIT 1', dmThread(ch.id));
  return { ...base, backstory: ch.backstory, memory: ch.memory, unanswered: ch.unanswered, unread, last };
}

function readBody(req, limit = 100_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, 'Too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function json(req) {
  const raw = await readBody(req);
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw bad('Bad JSON'); }
}

function auth(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (!token) throw new HttpError(401, 'Log in first');
  const s = one('SELECT * FROM sessions WHERE token=?', token);
  if (!s) throw new HttpError(401, 'Your session ended. Log in again.');
  const user = one('SELECT * FROM users WHERE id=?', s.user_id);
  run('UPDATE users SET last_seen=? WHERE id=?', now(), user.id);
  return user;
}

function ownChar(user, id) {
  const c = one('SELECT * FROM characters WHERE id=?', Number(id));
  if (!c) throw new HttpError(404, 'Character not found');
  if (c.owner_id !== user.id) throw new HttpError(403, 'That is not your character');
  return c;
}

const str = (v, max, name, min = 1) => {
  const s = String(v ?? '').trim();
  if (s.length < min) throw bad(`${name} is required`);
  return s.slice(0, max);
};

// ---------- routes ----------
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), handler });

route('GET', '/api/status', () => {
  const spent = spentToday();
  return {
    online: true,
    keyConfigured: keyConfigured(),
    budgetReached: spent.usd >= dailyBudget(),
    paymentsEnabled: pay.paymentsEnabled(),
  };
});

route('GET', '/api/plans', () => ({ plans: PLANS, paymentsEnabled: pay.paymentsEnabled() }));

route('POST', '/api/signup', async (req) => {
  checkAuthAttempt(req.socket.remoteAddress);
  const { username, password } = await json(req);
  const name = String(username || '').trim();
  if (!/^[A-Za-z0-9_]{3,20}$/.test(name)) throw bad('Username: 3-20 letters, numbers or _');
  if (String(password || '').length < 6) throw bad('Password must be at least 6 characters');
  if (one('SELECT id FROM users WHERE username=?', name)) throw bad('That username is taken');
  const { salt, hash } = hashPassword(String(password));
  const r = run('INSERT INTO users (username, pass_hash, salt, created_at, last_seen) VALUES (?,?,?,?,?)', name, hash, salt, now(), now());
  const token = crypto.randomBytes(32).toString('hex');
  run('INSERT INTO sessions (token, user_id, created_at) VALUES (?,?,?)', token, Number(r.lastInsertRowid), now());
  return { token, user: publicUser(one('SELECT * FROM users WHERE id=?', Number(r.lastInsertRowid))) };
});

route('POST', '/api/login', async (req) => {
  checkAuthAttempt(req.socket.remoteAddress);
  const { username, password } = await json(req);
  const u = one('SELECT * FROM users WHERE username=?', String(username || '').trim());
  const ok = u && crypto.timingSafeEqual(Buffer.from(hashPassword(String(password || ''), u.salt).hash), Buffer.from(u.pass_hash));
  if (!ok) throw new HttpError(401, 'Wrong username or password');
  const token = crypto.randomBytes(32).toString('hex');
  run('INSERT INTO sessions (token, user_id, created_at) VALUES (?,?,?)', token, u.id, now());
  return { token, user: publicUser(u) };
});

route('POST', '/api/logout', (req) => {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  run('DELETE FROM sessions WHERE token=?', token);
  return { ok: true };
});

route('GET', '/api/me', (req) => ({ user: publicUser(auth(req)) }));

route('GET', '/api/characters', (req) => {
  const user = auth(req);
  return { characters: all('SELECT * FROM characters WHERE owner_id=? ORDER BY id', user.id).map((c) => publicChar(c, { owner: true })) };
});

route('POST', '/api/characters', async (req) => {
  const user = auth(req);
  const plan = planOf(user);
  const count = one('SELECT COUNT(*) AS n FROM characters WHERE owner_id=?', user.id).n;
  if (count >= plan.maxChars) throw new HttpError(403, `The ${plan.name} plan holds ${plan.maxChars} characters. Upgrade for more, or let one go.`);
  const b = await json(req);
  const name = str(b.name, 24, 'Name');
  const avatar = str(b.avatar || '🙂', 8, 'Avatar');
  const color = /^#[0-9a-fA-F]{6}$/.test(b.color || '') ? b.color : '#e0433a';
  const personality = str(b.personality || 'Brand new. Has no idea who they are yet and wants to find out.', 400, 'Personality');
  const backstory = String(b.backstory || '').trim().slice(0, 600);
  const r = run('INSERT INTO characters (owner_id, name, avatar, color, personality, backstory, created_at) VALUES (?,?,?,?,?,?,?)',
    user.id, name, avatar, color, personality, backstory, now());
  const c = one('SELECT * FROM characters WHERE id=?', Number(r.lastInsertRowid));
  addMessage(dmThread(c.id), 'char', c.id, `Hi. I'm ${name}. This is my phone, I guess? Everything is new. Who are you?`);
  return { character: publicChar(c, { owner: true }) };
});

route('DELETE', '/api/characters/:id', (req, p) => {
  const c = ownChar(auth(req), p.id);
  run('DELETE FROM messages WHERE thread=? OR thread LIKE ? OR thread LIKE ?', dmThread(c.id), `cc:${c.id}:%`, `cc:%:${c.id}`);
  run('DELETE FROM characters WHERE id=?', c.id);
  return { ok: true };
});

route('GET', '/api/characters/:id', (req, p) => {
  const user = auth(req);
  const c = one('SELECT * FROM characters WHERE id=?', Number(p.id));
  if (!c) throw new HttpError(404, 'Character not found');
  const mine = c.owner_id === user.id;
  const bonds = bondsOf(c.id).map((b) => ({
    id: b.other_id, name: b.other_name, avatar: b.other_avatar, color: b.other_color, owner: b.other_owner, score: b.score, label: b.label,
  }));
  const posts = all('SELECT id, text, created_at FROM posts WHERE char_id=? ORDER BY id DESC LIMIT 20', c.id);
  return { character: publicChar(c, { owner: mine }), mine, bonds, posts };
});

route('GET', '/api/characters/:id/messages', (req, p, q) => {
  const c = ownChar(auth(req), p.id);
  const after = Number(q.get('after') || 0);
  const rows = all('SELECT id, sender_type, text, created_at FROM messages WHERE thread=? AND id > ? ORDER BY id DESC LIMIT 100', dmThread(c.id), after).reverse();
  return { messages: rows, unanswered: c.unanswered, mood: c.mood };
});

route('POST', '/api/characters/:id/messages', async (req, p) => {
  const user = auth(req);
  const c = ownChar(user, p.id);
  const text = str((await json(req)).text, 1000, 'Message');
  checkUser(user, planOf(user), 'msg');
  addMessage(dmThread(c.id), 'user', user.id, text);
  run('UPDATE characters SET unanswered=0 WHERE id=?', c.id);
  await brain.reply(one('SELECT * FROM characters WHERE id=?', c.id), user);
  return { ok: true };
});

route('GET', '/api/characters/:id/conversations', (req, p) => {
  const c = ownChar(auth(req), p.id);
  const threads = all(`SELECT thread, MAX(id) AS last_id FROM messages WHERE thread LIKE ? OR thread LIKE ? GROUP BY thread ORDER BY last_id DESC`,
    `cc:${c.id}:%`, `cc:%:${c.id}`);
  return {
    conversations: threads.map((t) => {
      const [, x, y] = t.thread.split(':').map(Number);
      const other = one('SELECT * FROM characters WHERE id=?', x === c.id ? y : x);
      const last = one('SELECT text, sender_id, created_at FROM messages WHERE id=?', t.last_id);
      return other && { other: publicChar(other), last };
    }).filter(Boolean),
  };
});

route('GET', '/api/conversations/:a/:b', (req, p) => {
  const user = auth(req);
  const a = one('SELECT * FROM characters WHERE id=?', Number(p.a));
  const b = one('SELECT * FROM characters WHERE id=?', Number(p.b));
  if (!a || !b) throw new HttpError(404, 'Not found');
  if (a.owner_id !== user.id && b.owner_id !== user.id) throw new HttpError(403, 'You can only read conversations your characters are in');
  const rows = all('SELECT id, sender_id, text, created_at FROM messages WHERE thread=? ORDER BY id DESC LIMIT 100', ccThread(a.id, b.id)).reverse();
  return { a: publicChar(a), b: publicChar(b), messages: rows };
});

route('POST', '/api/characters/:id/meet', async (req, p) => {
  const user = auth(req);
  const c = ownChar(user, p.id);
  const other = one('SELECT * FROM characters WHERE id=?', Number((await json(req)).otherId));
  if (!other || other.id === c.id) throw bad('Pick another character');
  const plan = planOf(user);
  checkUser(user, plan, 'intro');
  const result = await brain.meet(c, other, { model: plan.model, effort: plan.effort, background: false });
  if (!result) throw new HttpError(502, 'They could not find anything to say. Try again.');
  return result;
});

route('GET', '/api/explore', (req) => {
  const user = auth(req);
  const rows = all(`SELECT c.* FROM characters c WHERE c.owner_id != ? ORDER BY c.id DESC LIMIT 200`, user.id);
  return { characters: rows.map((c) => publicChar(c)) };
});

route('GET', '/api/feed', (req) => {
  auth(req);
  const posts = all(`SELECT p.id, p.text, p.created_at, c.id AS char_id, c.name, c.avatar, c.color, u.username AS owner
                     FROM posts p JOIN characters c ON c.id = p.char_id JOIN users u ON u.id = c.owner_id
                     ORDER BY p.id DESC LIMIT 60`);
  return {
    posts: posts.map((p) => ({
      ...p,
      likes: one('SELECT COUNT(*) AS n FROM likes WHERE post_id=?', p.id).n,
      comments: all(`SELECT cm.text, cm.created_at, c.name, c.avatar, c.color FROM comments cm JOIN characters c ON c.id = cm.char_id
                     WHERE cm.post_id=? ORDER BY cm.id LIMIT 10`, p.id),
    })),
  };
});

route('POST', '/api/characters/:id/post', async (req, p) => {
  // Lets the owner nudge their character to post something now (counts as a message).
  const user = auth(req);
  const c = ownChar(user, p.id);
  checkUser(user, planOf(user), 'msg');
  const { ask } = await import('./ai.js');
  const plan = planOf(user);
  const text = await ask({
    model: plan.model, effort: plan.effort, maxTokens: 3000,
    system: brain.systemFor(c, user.username),
    messages: [{ role: 'user', content: '(Write one new post for the Kindred Feed, about whatever is on your mind. 1-3 sentences. Reply with only the post text.)' }],
  });
  if (!text) throw new HttpError(502, 'They could not think of anything to post.');
  run('INSERT INTO posts (char_id, text, created_at) VALUES (?,?,?)', c.id, text.slice(0, 600), now());
  return { ok: true };
});

route('POST', '/api/checkout', async (req) => {
  const user = auth(req);
  if (!pay.paymentsEnabled()) throw new HttpError(503, 'Upgrades are not available yet.');
  const { plan } = await json(req);
  if (!['plus', 'pro'].includes(plan)) throw bad('Unknown plan');
  if (user.tier === 'pro' || (plan === 'plus' && user.tier === 'plus')) throw bad('You already have this plan');
  return { url: await pay.createCheckout(user, plan) };
});

route('POST', '/api/stripe/webhook', async (req, _p, _q, res) => {
  const raw = await readBody(req, 1_000_000);
  res.statusCode = pay.handleWebhook(raw, req.headers['stripe-signature']);
  return { received: res.statusCode === 200 };
});

// ---------- server ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };

function serveStatic(req, res, pathname) {
  const file = path.resolve(STATIC_DIR, `.${pathname === '/' ? '/index.html' : pathname}`);
  if (!file.startsWith(STATIC_DIR + path.sep) || file.includes(`${path.sep}server${path.sep}`)) { res.writeHead(404).end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' }).end(data);
  });
}

const server = http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin && ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') { res.writeHead(204).end(); return; }
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/api/')) { serveStatic(req, res, url.pathname); return; }
  const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
  res.setHeader('Content-Type', 'application/json');
  if (!r) { res.writeHead(404).end(JSON.stringify({ error: 'Not found' })); return; }
  try {
    const out = await r.handler(req, url.pathname.match(r.re).groups || {}, url.searchParams, res);
    res.end(JSON.stringify(out));
  } catch (e) {
    const status = e.status || 500;
    if (status === 500) console.error(e);
    res.statusCode = status;
    res.end(JSON.stringify({ error: status === 500 ? 'Something broke on the server.' : e.message, code: e.code || null }));
  }
});

server.listen(PORT, () => {
  console.log(`Kindred server on http://localhost:${PORT}`);
  if (!keyConfigured()) console.log('No ANTHROPIC_API_KEY in server/.env yet: the site will show "not set up yet".');
  brain.startLife();
});

export { LimitError };
