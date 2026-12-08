// End-to-end test of Kindred's AI flows against a fake Anthropic API (no money spent,
// uses a throwaway database, never touches server/data). Run with: npm test
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-test-'));
process.env.KINDRED_DATA_DIR = tmp;
let d;
process.on('exit', () => { try { d?.db.close(); fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });
process.env.ANTHROPIC_API_KEY = 'sk-ant-test-fake';
process.env.DAILY_BUDGET_USD = '1';

const seen = [];
let mode = 'normal';
globalThis.fetch = async (url, init) => {
  const u = String(url);
  if (!u.includes('api.anthropic.com')) throw new Error('unexpected fetch ' + u);
  const body = JSON.parse(init.body);
  const headers = Object.fromEntries(new Headers(init.headers).entries());
  seen.push({ body, headers });
  if (mode === '429') return new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' } });
  const lastC = body.messages.at(-1).content;
  const last = typeof lastC === 'string' ? lastC : JSON.stringify(lastC);
  let text = 'hey, nice to meet you!';
  if (last.includes('Return JSON: {"memory"')) text = '{"memory":"- My owner is called tester\\n- They like trains","mood":"happy","interests":["trains"]}';
  else if (last.includes('"messages": [{"from"')) text = 'Sure: {"messages":[{"from":"A","text":"hi"},{"from":"B","text":"hello there"},{"from":"A","text":"you like stars?"},{"from":"B","text":"love them"}],"bond_change":8,"bond_label":"new friends","a_takeaway":"Ora loves stars","b_takeaway":"Jasper is curious"}';
  else if (last.includes('Choose ONE action')) text = mode === 'post' ? '{"action":"post","text":"trains are cool","mood":"excited","new_interest":"trains","like_post_ids":[]}'
    : mode === 'owner' ? '{"action":"message_owner","text":"where did you go?","mood":"lonely"}'
      : '{"action":"message_character","character_id":2,"text":"","mood":"social"}';
  return new Response(JSON.stringify({
    id: 'msg_1', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn',
    content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text }],
    usage: { input_tokens: 1000, output_tokens: 200 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
};

const imp = (f) => import(pathToFileURL(path.join(dir, f)).href);
d = await imp('db.js');
const brain = await imp('brain.js');
const limits = await imp('limits.js');
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`); if (!cond) process.exitCode = 1; };

d.run("INSERT INTO users (id, username, pass_hash, salt, tier, created_at, last_seen) VALUES (1,'tester','x','y','free',?,?)", Date.now(), Date.now());
d.run("INSERT INTO users (id, username, pass_hash, salt, tier, created_at, last_seen) VALUES (2,'friend','x','y','pro',?,?)", Date.now(), Date.now());
d.run("INSERT INTO characters (id, owner_id, name, avatar, color, personality, created_at) VALUES (1,1,'Jasper','r','#e0433a','curious robot',?)", Date.now());
d.run("INSERT INTO characters (id, owner_id, name, avatar, color, personality, created_at) VALUES (2,2,'Ora','s','#4f7cff','calm stargazer',?)", Date.now());
const user1 = d.one('SELECT * FROM users WHERE id=1');
const user2 = d.one('SELECT * FROM users WHERE id=2');
const ch = (id) => d.one('SELECT * FROM characters WHERE id=?', id);

// 1. chat reply on free plan
d.addMessage(d.dmThread(1), 'user', 1, 'hi Jasper, I like trains');
const r = await brain.reply(ch(1), user1);
const req = seen.at(-1);
ok(r === 'hey, nice to meet you!', 'free chat reply text extracted (thinking block skipped)');
ok(req.body.model === 'claude-haiku-5-5' && req.body.output_config?.effort === 'low', 'free plan -> haiku 5.5 low');
ok(!req.body.thinking && !req.body.temperature, 'no thinking/temperature params sent');
ok(req.body.messages[0].role === 'user', 'history starts with user turn');
ok(!req.headers['anthropic-beta'], 'no beta header for haiku');

// 2. pro plan -> sonnet medium with fallback beta
d.addMessage(d.dmThread(2), 'user', 2, 'hello');
await brain.reply(ch(2), user2);
const req2 = seen.at(-1);
ok(req2.body.model === 'claude-sonnet-5-5' && req2.body.output_config?.effort === 'medium', 'pro plan -> sonnet 5.5 medium');
ok(req2.body.fallbacks === 'default' && String(req2.headers['anthropic-beta']).includes('server-side-fallback-2026-07-01'), 'sonnet sends fallbacks=default + beta header');
ok(!('betas' in req2.body), 'betas not leaked into body');

// 3. memory update
await brain.updateMemory(ch(1), user1);
ok(ch(1).memory.includes('trains') && ch(1).mood === 'happy', 'memory + mood updated');

// 4. meet
const m = await brain.meet(ch(1), ch(2));
const bond = d.getBond(1, 2);
ok(m && m.lines.length === 4, 'meet wrote 4 lines');
ok(bond && bond.score === 8 && bond.label === 'new friends', 'bond created');
ok(ch(1).memory.includes('Ora loves stars'), 'meet takeaway remembered');

// 5. life actions
mode = 'post';
await brain.liveOnce(ch(1));
ok(d.one('SELECT COUNT(*) n FROM posts WHERE char_id=1').n === 1, 'life: post created');
ok(ch(1).interests.includes('trains'), 'life: interest stored');
mode = 'owner';
await brain.liveOnce(ch(1));
ok(ch(1).unanswered === 1, 'life: messaged owner, unanswered=1');
mode = 'friend';
const before = d.one("SELECT COUNT(*) n FROM messages WHERE thread='cc:1:2'").n;
await brain.liveOnce(ch(1));
ok(d.one("SELECT COUNT(*) n FROM messages WHERE thread='cc:1:2'").n === before + 4, 'life: friend chat happened');

// 6. spend recorded
const s = limits.spentToday();
ok(s.calls === seen.length && s.usd > 0, `spend recorded: $${s.usd.toFixed(5)} over ${s.calls} calls`);

// 7. API 429 -> friendly pause
mode = '429';
let err;
try { d.addMessage(d.dmThread(1), 'user', 1, 'again'); await brain.reply(ch(1), user1); } catch (e) { err = e; }
ok(err && err.code === 'api' && err.status === 503, '429 from API -> paused with banner message');

// 8. budget cap
d.run('UPDATE spend SET usd = 5');
mode = 'normal';
let err2;
try { await brain.reply(ch(1), user1); } catch (e) { err2 = e; }
ok(err2 && (err2.code === 'budget' || err2.code === 'api'), `daily budget / pause blocks calls (${err2?.code})`);
