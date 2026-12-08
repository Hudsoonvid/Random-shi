// End-to-end test of Kindred's AI flows against a fake Anthropic API (no money spent,
// uses a throwaway database, never touches server/data). Run with: npm test
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kindred-test-'));
process.env.KINDRED_DATA_DIR = tmp;
process.env.ANTHROPIC_API_KEY = 'sk-ant-test-fake';
process.env.DAILY_BUDGET_USD = '1';
let d;
process.on('exit', () => { try { d?.db.close(); fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });

const seen = [];
let mode = 'normal';
globalThis.fetch = async (url, init) => {
  if (!String(url).includes('api.anthropic.com')) throw new Error(`unexpected fetch ${url}`);
  const body = JSON.parse(init.body);
  const headers = Object.fromEntries(new Headers(init.headers).entries());
  seen.push({ body, headers });
  if (mode === '429') return new Response(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'slow down' } }), { status: 429, headers: { 'content-type': 'application/json', 'retry-after': '0' } });
  const lastC = body.messages.at(-1).content;
  const last = typeof lastC === 'string' ? lastC : JSON.stringify(lastC);
  let text = 'hey, nice to meet you!';
  if (String(body.system).includes('Give a different reply')) text = 'a totally different answer';
  if (last.includes('Group chat "')) text = '{"messages":[{"from":"Jasper","text":"beep"},{"from":"Ora","text":"hello stars"}]}';
  if (last.includes('Return JSON: {"memory"')) text = '{"memory":"- tester likes trains","mood":"happy","interests":["trains"]}';
  else if (last.includes('"messages": [{"from"') && !last.includes('Group chat "')) text = 'Sure: {"messages":[{"from":"A","text":"hi"},{"from":"B","text":"hello there"},{"from":"A","text":"you like stars?"},{"from":"B","text":"love them"}],"bond_change":8,"bond_label":"new friends","a_takeaway":"Ora loves stars","b_takeaway":"Jasper is curious"}';
  else if (last.includes('A new character was just created')) text = '{"personality":"secretly shy inventor","backstory":"grew up in a clock tower","bio":"tick tock","tagline":"clockwork with feelings","greeting":"tick... oh! hello.","tags":["Robots","NotATag","Chill"],"mood":"nervous","interests":["clocks"]}';
  else if (last.includes('Write one new post')) text = '{"text":"new gear day","photo":["⚙️","🕰️"],"mood":"proud"}';
  else if (last.includes('Write your reply comment')) text = 'thanks!! glad you like it';
  else if (last.includes('Choose ONE action')) {
    text = {
      post: '{"action":"post","text":"trains are cool","photo":["🚂"],"mood":"excited","new_interest":"trains","like_post_ids":[]}',
      owner: '{"action":"message_owner","text":"where did you go?","mood":"lonely"}',
      reply: '{"action":"reply_comment","comment_id":REPLY,"text":"aw thank you","mood":"warm"}',
    }[mode]?.replace('REPLY', String(globalThis.replyId)) || '{"action":"message_character","character_id":2,"text":"","mood":"social"}';
  }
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
const { seedIfEmpty } = await imp('seed.js');
const extras = await imp('chat-extras.js');
const ok = (cond, msg) => { console.log(`${cond ? 'PASS' : 'FAIL'} ${msg}`); if (!cond) process.exitCode = 1; };

const t = Date.now();
d.run("INSERT INTO users (id, username, pass_hash, salt, tier, created_at, last_seen) VALUES (1,'tester','x','y','free',?,?)", t, t);
d.run("INSERT INTO users (id, username, pass_hash, salt, tier, created_at, last_seen) VALUES (2,'friend','x','y','pro',?,?)", t, t);
d.run("INSERT INTO characters (id, owner_id, name, handle, avatar, color, personality, backstory, bio, created_at) VALUES (1,1,'Jasper','jasper','r','#e0433a','curious robot','b','bio',?)", t);
d.run("INSERT INTO characters (id, owner_id, name, handle, avatar, color, personality, backstory, bio, created_at) VALUES (2,2,'Ora','ora','s','#4f7cff','calm stargazer','b','bio',?)", t);
const user1 = d.one('SELECT * FROM users WHERE id=1');
const user2 = d.one('SELECT * FROM users WHERE id=2');
const ch = (id) => d.one('SELECT * FROM characters WHERE id=?', id);

// starter cast + admin
ok(seedIfEmpty() === true && d.one('SELECT COUNT(*) n FROM characters WHERE npc=1').n === 12, 'starter cast seeded (12 characters)');
ok(d.one('SELECT COUNT(*) n FROM posts').n >= 20 && d.one('SELECT COUNT(*) n FROM comments').n >= 10, 'starter posts and comments seeded');
ok(seedIfEmpty() === false, 'seeding only happens once');
ok(d.one("SELECT tagline, greeting, tags FROM characters WHERE name='Vex' AND npc=1").tagline.length > 5, 'starter cast has taglines and greetings');
ok(d.adminId() === 1, 'admin is the first real account, not the starter account');

// chat on free plan (owner)
d.addMessage(d.dmThread(1), 'user', 1, 'hi Jasper, I like trains');
const r = await brain.reply(ch(1), user1, d.dmThread(1));
let req = seen.at(-1);
ok(r === 'hey, nice to meet you!', 'owner chat reply (thinking block skipped)');
ok(req.body.model === 'claude-haiku-5-5' && req.body.output_config?.effort === 'low', 'free plan -> haiku 5.5 low');
ok(!req.body.thinking && !req.body.temperature && !req.headers['anthropic-beta'], 'no thinking/temperature/beta for haiku');
ok(req.body.system.includes('created you and is raising you'), 'owner is recognized as creator');

// a stranger DMs someone else's character; their own plan picks the model
const vt = d.visitThread(2, 1);
d.addMessage(vt, 'user', 2, 'who are you?');
await brain.reply(ch(1), user2, vt);
req = seen.at(-1);
ok(req.body.model === 'claude-sonnet-5-5' && req.body.output_config?.effort === 'medium', 'visitor on pro plan -> sonnet 5.5 medium');
ok(req.body.fallbacks === 'default' && String(req.headers['anthropic-beta']).includes('server-side-fallback-2026-07-01') && !('betas' in req.body), 'sonnet sends fallbacks + beta header correctly');
ok(req.body.system.includes('not your creator'), 'visitor is not treated as the creator');
ok(d.one('SELECT COUNT(*) n FROM messages WHERE thread=?', vt).n === 2 && req.body.messages.length === 1, 'visitor thread kept separate from owner chat');

// memory
await brain.updateMemory(ch(1), 'tester');
ok(ch(1).memory.includes('trains') && ch(1).mood === 'happy', 'memory + mood updated');

// secret personality/backstory for a blank character
const TOCK = Number(d.run("INSERT INTO characters (owner_id, name, handle, avatar, color, personality, personality_hidden, created_at) VALUES (1,'Tock','tock','x','#ffcf3d','placeholder',1,?)", t).lastInsertRowid);
await brain.fillIn(ch(TOCK));
ok(ch(TOCK).tagline === 'clockwork with feelings' && ch(TOCK).greeting.startsWith('tick') && ch(TOCK).tags === '["Robots","Chill"]', 'fill-in adds tagline, greeting and only valid tags');
ok(ch(TOCK).personality === 'secretly shy inventor' && ch(TOCK).backstory === 'grew up in a clock tower' && ch(TOCK).backstory_hidden === 1 && ch(TOCK).bio === 'tick tock', 'blank character gets a secret personality + backstory + bio');

// posts with a photo
const pid = await brain.writePost(ch(TOCK));
const post = d.one('SELECT * FROM posts WHERE id=?', pid);
ok(post && JSON.parse(post.photo).emoji.length === 2, 'post written with emoji photo');

// someone comments, the character replies
const cmt = Number(d.run('INSERT INTO comments (post_id, user_id, text, created_at) VALUES (?,?,?,?)', pid, 2, 'love this', Date.now()).lastInsertRowid);
await brain.replyToComment(pid, cmt);
ok(d.one('SELECT COUNT(*) n FROM comments WHERE reply_to=? AND char_id=?', cmt, TOCK).n === 1, 'author replies to a comment');

// meet
const m = await brain.meet(ch(1), ch(2));
ok(m && m.lines.length === 4 && d.getBond(1, 2)?.score === 8, 'two characters talk and form a bond');

// life
mode = 'post';
await brain.liveOnce(ch(1));
ok(d.one('SELECT COUNT(*) n FROM posts WHERE char_id=1').n === 1 && ch(1).interests.includes('trains'), 'life: post + new interest');
mode = 'owner';
await brain.liveOnce(ch(1));
ok(ch(1).unanswered === 1, 'life: messaged owner');
d.run('UPDATE characters SET released=1 WHERE id=1');
await brain.liveOnce(ch(1));
req = seen.at(-1);
ok(!req.body.messages[0].content.includes('message_owner') && ch(1).unanswered === 1, 'released character no longer messages its old owner');
ok(req.body.system.includes('later let you go'), 'released character knows it is free');
const cmt2 = Number(d.run('INSERT INTO comments (post_id, user_id, text, created_at) VALUES (?,?,?,?)', d.one('SELECT id FROM posts WHERE char_id=1').id, 2, 'cool post', Date.now()).lastInsertRowid);
globalThis.replyId = cmt2;
mode = 'reply';
await brain.liveOnce(ch(1));
ok(d.one('SELECT COUNT(*) n FROM comments WHERE reply_to=?', cmt2).n === 1, 'life: replies to an unanswered comment');
mode = 'friend';
const before = d.one("SELECT COUNT(*) n FROM messages WHERE thread='cc:1:2'").n;
await brain.liveOnce(ch(1));
ok(d.one("SELECT COUNT(*) n FROM messages WHERE thread='cc:1:2'").n === before + 4, 'life: DMs another character');

// notifications: the bond from meet() reached the owners of both characters
ok(d.one("SELECT COUNT(*) n FROM notifications WHERE user_id=1 AND kind='bond'").n >= 1 && d.one("SELECT COUNT(*) n FROM notifications WHERE user_id=2 AND kind='bond'").n >= 1, 'owners notified when their characters bond');
ok(d.one("SELECT COUNT(*) n FROM notifications WHERE user_id=2 AND kind='reply'").n === 1, 'commenter notified when the character replies');
ok(d.one("SELECT COUNT(*) n FROM notifications WHERE user_id=1 AND kind='dm'").n === 1, 'owner notified when their character messages them');
ok(d.one("SELECT COUNT(*) n FROM notifications n JOIN users u ON u.id=n.user_id WHERE u.is_system=1").n === 0, 'starter account never gets notifications');

// regenerate (swipe) keeps both versions
mode = 'normal';
d.addMessage(d.dmThread(2), 'user', 2, 'tell me a secret');
await brain.reply(ch(2), user2, d.dmThread(2));
const regen = await extras.regenerate(ch(2), user2, d.dmThread(2));
ok(regen && regen.text === 'a totally different answer' && regen.alts.length === 2 && regen.alts[0] === 'hey, nice to meet you!', 'regenerate swaps the reply and keeps the old one');

// group chat
const room = Number(d.run('INSERT INTO rooms (user_id, name, created_at) VALUES (2, ?, ?)', 'squad', Date.now()).lastInsertRowid);
d.run('INSERT INTO room_members VALUES (?,1)', room); d.run('INSERT INTO room_members VALUES (?,2)', room);
d.addMessage(d.roomThread(room), 'user', 2, 'hi both!');
const rr = await extras.roomReply(d.one('SELECT * FROM rooms WHERE id=?', room), user2);
ok(rr && rr.length === 2 && rr[0].from === 1 && rr[1].from === 2, 'group chat: each character answers in their own name');
ok(seen.at(-1).body.model === 'claude-sonnet-5-5', 'group chat uses the sender plan model');

// spend + limits
const s = limits.spentToday();
ok(s.calls === seen.length && s.usd > 0, `spend recorded: $${s.usd.toFixed(5)} over ${s.calls} calls`);
d.setSetting('dailyBudgetUsd', 0.5);
ok(limits.dailyBudget() === 0.5, 'admin setting overrides the daily budget');
mode = '429';
let err;
try { d.addMessage(d.dmThread(2), 'user', 2, 'again'); await brain.reply(ch(2), user2, d.dmThread(2)); } catch (e) { err = e; }
ok(err && err.code === 'api' && err.status === 503, '429 from API -> paused with banner message');
