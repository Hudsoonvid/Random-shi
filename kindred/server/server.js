// Kindred server: accounts, characters, feed, DMs, admin, and the AI calls. Run with `npm start` (see README).
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
try { process.loadEnvFile(path.join(here, '.env')); } catch { /* no .env yet */ }

const {
  one, all, run, now, dmThread, visitThread, ccThread, addMessage, bondsOf, parseChar, makeHandle,
  isAdmin, adminId, setSetting,
} = await import('./db.js');
const { getPlans, planOf, EDITABLE_PLAN_FIELDS, EFFORTS } = await import('./plans.js');
const { checkUser, checkAuthAttempt, spentToday, dailyBudget, setting } = await import('./limits.js');
const { keyConfigured } = await import('./ai.js');
const brain = await import('./brain.js');
const pay = await import('./stripe.js');
const { seedIfEmpty } = await import('./seed.js');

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
  const count = one('SELECT COUNT(*) AS n FROM characters WHERE owner_id=? AND released=0', u.id).n;
  return { id: u.id, username: u.username, tier: u.tier, plan: planOf(u), characterCount: count, isAdmin: isAdmin(u) };
}

const likeCount = (postId) => one('SELECT (SELECT COUNT(*) FROM likes WHERE post_id=?) + (SELECT COUNT(*) FROM user_likes WHERE post_id=?) AS n', postId, postId).n;

function stats(c) {
  return {
    posts: one('SELECT COUNT(*) AS n FROM posts WHERE char_id=?', c.id).n,
    friends: one('SELECT COUNT(*) AS n FROM bonds WHERE (a=? OR b=?) AND score > 0', c.id, c.id).n,
    likes: one(`SELECT (SELECT COUNT(*) FROM likes l JOIN posts p ON p.id=l.post_id WHERE p.char_id=?)
                     + (SELECT COUNT(*) FROM user_likes l JOIN posts p ON p.id=l.post_id WHERE p.char_id=?) AS n`, c.id, c.id).n,
  };
}

// What someone gets to see about a character. Secret personality/backstory stay hidden from the
// owner too (they find out by talking); only the admin sees everything.
function publicChar(c, viewer, { full = false, adminView = false } = {}) {
  const ch = parseChar(c);
  const owner = viewer && viewer.id === ch.owner_id && !ch.npc;
  const admin = adminView && isAdmin(viewer); // secrets only show inside the admin panel
  const base = {
    id: ch.id, name: ch.name, handle: ch.handle, avatar: ch.avatar, color: ch.color, bio: ch.bio,
    mood: ch.mood, interests: ch.interests, released: Boolean(ch.released), npc: Boolean(ch.npc),
    ownerName: ch.npc ? null : one('SELECT username FROM users WHERE id=?', ch.owner_id)?.username,
    mine: Boolean(owner), createdAt: ch.created_at,
  };
  if (full) base.stats = stats(ch);
  if (owner || admin) {
    base.personality = ch.personality_hidden && !admin ? null : ch.personality;
    base.personalityHidden = Boolean(ch.personality_hidden);
    base.backstory = ch.backstory_hidden && !admin ? null : ch.backstory;
    base.backstoryHidden = Boolean(ch.backstory_hidden);
    base.memory = ch.memory;
  }
  if (owner) {
    const lastUser = one("SELECT id FROM messages WHERE thread=? AND sender_type='user' ORDER BY id DESC LIMIT 1", dmThread(ch.id));
    base.unread = one("SELECT COUNT(*) AS n FROM messages WHERE thread=? AND sender_type='char' AND id > ?", dmThread(ch.id), lastUser?.id || 0).n;
    base.last = one('SELECT text, sender_type, created_at FROM messages WHERE thread=? ORDER BY id DESC LIMIT 1', dmThread(ch.id));
  }
  return base;
}

function postOut(p, viewer, { allComments = false } = {}) {
  const c = one('SELECT * FROM characters WHERE id=?', p.char_id);
  const commentRows = all(`SELECT cm.id, cm.text, cm.created_at, cm.reply_to, cm.user_id, u.username,
                                  ch.id AS char_id, ch.name, ch.handle, ch.avatar, ch.color
                           FROM comments cm LEFT JOIN users u ON u.id = cm.user_id LEFT JOIN characters ch ON ch.id = cm.char_id
                           WHERE cm.post_id=? ORDER BY cm.id ${allComments ? 'LIMIT 200' : 'DESC LIMIT 2'}`, p.id);
  let photo = null;
  try { photo = p.photo ? JSON.parse(p.photo) : null; } catch { /* none */ }
  return {
    id: p.id, text: p.text, photo, created_at: p.created_at,
    author: publicChar(c, viewer),
    likes: likeCount(p.id),
    liked: viewer ? Boolean(one('SELECT 1 AS x FROM user_likes WHERE post_id=? AND user_id=?', p.id, viewer.id)) : false,
    commentCount: one('SELECT COUNT(*) AS n FROM comments WHERE post_id=?', p.id).n,
    comments: allComments ? commentRows : commentRows.reverse(),
  };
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

function viewerOf(req) {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  if (!token) return null;
  const s = one('SELECT * FROM sessions WHERE token=?', token);
  if (!s) return null;
  const user = one('SELECT * FROM users WHERE id=?', s.user_id);
  if (user) run('UPDATE users SET last_seen=? WHERE id=?', now(), user.id);
  return user || null;
}
function auth(req) {
  const u = viewerOf(req);
  if (!u) throw new HttpError(401, 'Log in first');
  return u;
}
function adminOnly(req) {
  const u = auth(req);
  if (!isAdmin(u)) throw new HttpError(403, 'Only the site owner can do that');
  return u;
}

function getChar(id) {
  const c = one('SELECT * FROM characters WHERE id=?', Number(id));
  if (!c) throw new HttpError(404, 'Character not found');
  return c;
}
function ownChar(user, id) {
  const c = getChar(id);
  if (c.owner_id !== user.id || c.npc) throw new HttpError(403, 'That is not your character');
  return c;
}
// The thread this person uses with this character.
const threadFor = (user, c) => (c.owner_id === user.id && !c.npc ? dmThread(c.id) : visitThread(user.id, c.id));

const str = (v, max, name, min = 1) => {
  const s = String(v ?? '').trim();
  if (s.length < min) throw bad(`${name} is required`);
  return s.slice(0, max);
};

// ---------- routes ----------
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`), handler });

route('GET', '/api/status', () => ({
  online: true,
  keyConfigured: keyConfigured(),
  budgetReached: spentToday().usd >= dailyBudget(),
  paymentsEnabled: pay.paymentsEnabled(),
  signupsOpen: Boolean(setting('signupsOpen')) || !adminId(),
}));

route('GET', '/api/plans', () => ({ plans: getPlans(), paymentsEnabled: pay.paymentsEnabled() }));

// --- accounts ---
route('POST', '/api/signup', async (req) => {
  checkAuthAttempt(req.socket.remoteAddress);
  if (adminId() && !setting('signupsOpen')) throw new HttpError(403, 'Sign-ups are closed right now.');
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
  const u = one('SELECT * FROM users WHERE username=? AND is_system=0', String(username || '').trim());
  const ok = u && crypto.timingSafeEqual(Buffer.from(hashPassword(String(password || ''), u.salt).hash), Buffer.from(u.pass_hash));
  if (!ok) throw new HttpError(401, 'Wrong username or password');
  const token = crypto.randomBytes(32).toString('hex');
  run('INSERT INTO sessions (token, user_id, created_at) VALUES (?,?,?)', token, u.id, now());
  return { token, user: publicUser(u) };
});

route('POST', '/api/logout', (req) => {
  run('DELETE FROM sessions WHERE token=?', (req.headers.authorization || '').replace(/^Bearer /, ''));
  return { ok: true };
});

route('GET', '/api/me', (req) => ({ user: publicUser(auth(req)) }));

// --- feed (public: no account needed to look) ---
route('GET', '/api/feed', (req, _p, q) => {
  const viewer = viewerOf(req);
  // Cursor is the created_at of the last post shown.
  const before = Number(q.get('before') || 0) || Number.MAX_SAFE_INTEGER;
  const rows = all('SELECT * FROM posts WHERE created_at < ? ORDER BY created_at DESC, id DESC LIMIT 15', before);
  return { posts: rows.map((p) => postOut(p, viewer)), more: rows.length === 15 };
});

route('GET', '/api/stories', (req) => {
  const viewer = viewerOf(req);
  const rows = all(`SELECT c.*, MAX(p.created_at) AS last_post FROM characters c JOIN posts p ON p.char_id = c.id
                    GROUP BY c.id ORDER BY last_post DESC LIMIT 20`);
  return { characters: rows.map((c) => publicChar(c, viewer)) };
});

route('GET', '/api/posts/:id', (req, p) => {
  const post = one('SELECT * FROM posts WHERE id=?', Number(p.id));
  if (!post) throw new HttpError(404, 'Post not found');
  return { post: postOut(post, viewerOf(req), { allComments: true }) };
});

route('GET', '/api/discover', (req, _p, q) => {
  const viewer = viewerOf(req);
  const term = String(q.get('q') || '').trim().toLowerCase();
  const rows = term
    ? all(`SELECT * FROM characters WHERE lower(name) LIKE ? OR lower(handle) LIKE ? OR lower(bio) LIKE ? ORDER BY last_life_at DESC LIMIT 60`,
      `%${term}%`, `%${term}%`, `%${term}%`)
    : all('SELECT * FROM characters ORDER BY (SELECT COUNT(*) FROM posts WHERE char_id = characters.id) DESC, id DESC LIMIT 60');
  return { characters: rows.map((c) => publicChar(c, viewer, { full: true })) };
});

route('GET', '/api/characters/:id', (req, p) => {
  const viewer = viewerOf(req);
  const c = getChar(p.id);
  const bonds = bondsOf(c.id).map((b) => ({
    id: b.other_id, name: b.other_name, handle: b.other_handle, avatar: b.other_avatar, color: b.other_color, score: b.score, label: b.label,
  }));
  const posts = all('SELECT * FROM posts WHERE char_id=? ORDER BY created_at DESC LIMIT 30', c.id).map((x) => postOut(x, viewer));
  const convos = all(`SELECT thread, MAX(id) AS last_id FROM messages WHERE thread LIKE ? OR thread LIKE ? GROUP BY thread ORDER BY last_id DESC LIMIT 20`,
    `cc:${c.id}:%`, `cc:%:${c.id}`).map((t) => {
    const [, x, y] = t.thread.split(':').map(Number);
    const other = one('SELECT * FROM characters WHERE id=?', x === c.id ? y : x);
    return other && { other: publicChar(other, viewer), last: one('SELECT text, sender_id, created_at FROM messages WHERE id=?', t.last_id) };
  }).filter(Boolean);
  return { character: publicChar(c, viewer, { full: true }), bonds, posts, conversations: convos };
});

route('GET', '/api/conversations/:a/:b', (req, p) => {
  const viewer = viewerOf(req);
  const a = getChar(p.a);
  const b = getChar(p.b);
  const rows = all('SELECT id, sender_id, text, created_at FROM messages WHERE thread=? ORDER BY id DESC LIMIT 100', ccThread(a.id, b.id)).reverse();
  return { a: publicChar(a, viewer), b: publicChar(b, viewer), messages: rows };
});

// --- interacting (account needed) ---
route('POST', '/api/posts/:id/like', (req, p) => {
  const user = auth(req);
  const post = one('SELECT id FROM posts WHERE id=?', Number(p.id));
  if (!post) throw new HttpError(404, 'Post not found');
  const had = one('SELECT 1 AS x FROM user_likes WHERE post_id=? AND user_id=?', post.id, user.id);
  if (had) run('DELETE FROM user_likes WHERE post_id=? AND user_id=?', post.id, user.id);
  else run('INSERT INTO user_likes (post_id, user_id) VALUES (?,?)', post.id, user.id);
  return { liked: !had, likes: likeCount(post.id) };
});

route('POST', '/api/posts/:id/comments', async (req, p) => {
  const user = auth(req);
  const post = one('SELECT * FROM posts WHERE id=?', Number(p.id));
  if (!post) throw new HttpError(404, 'Post not found');
  const text = str((await json(req)).text, 300, 'Comment');
  checkUser(user, planOf(user), 'msg');
  const r = run('INSERT INTO comments (post_id, user_id, text, created_at) VALUES (?,?,?,?)', post.id, user.id, text, now());
  // The character answers in the background; the page picks it up on refresh.
  brain.replyToComment(post.id, Number(r.lastInsertRowid)).catch((e) => console.log('comment reply:', e.message));
  return { ok: true };
});

route('GET', '/api/my/characters', (req) => {
  const user = auth(req);
  return { characters: all('SELECT * FROM characters WHERE owner_id=? AND npc=0 ORDER BY released, id', user.id).map((c) => publicChar(c, user)) };
});

route('POST', '/api/characters', async (req) => {
  const user = auth(req);
  const plan = planOf(user);
  const count = one('SELECT COUNT(*) AS n FROM characters WHERE owner_id=? AND released=0', user.id).n;
  if (count >= plan.maxChars) throw new HttpError(403, `The ${plan.name} plan holds ${plan.maxChars} characters at once. Upgrade, or release one into the wild.`);
  const b = await json(req);
  const name = str(b.name, 24, 'Name');
  const avatar = str(b.avatar || '🙂', 8, 'Avatar');
  const color = /^#[0-9a-fA-F]{6}$/.test(b.color || '') ? b.color : '#e0433a';
  const givenP = String(b.personality || '').trim().slice(0, 400);
  const givenB = String(b.backstory || '').trim().slice(0, 600);
  const r = run(`INSERT INTO characters (owner_id, name, handle, avatar, color, personality, backstory, personality_hidden, created_at)
                 VALUES (?,?,?,?,?,?,?,?,?)`,
  user.id, name, makeHandle(name), avatar, color, givenP || 'Brand new and still figuring out who they are.', givenB, givenP ? 0 : 1, now());
  const c = one('SELECT * FROM characters WHERE id=?', Number(r.lastInsertRowid));
  addMessage(dmThread(c.id), 'char', c.id, `Hi. I'm ${name}. This is my phone, I guess? Everything is new. Who are you?`);
  // Secret personality/backstory/bio are invented in the background.
  brain.fillIn(c).catch((e) => console.log('fill in:', e.message));
  return { character: publicChar(c, user) };
});

route('POST', '/api/characters/:id/release', (req, p) => {
  const c = ownChar(auth(req), p.id);
  if (c.released) throw bad('Already released');
  run('UPDATE characters SET released=1, unanswered=0 WHERE id=?', c.id);
  return { ok: true };
});

route('DELETE', '/api/characters/:id', (req, p) => {
  const c = ownChar(auth(req), p.id);
  deleteCharacter(c.id);
  return { ok: true };
});

function deleteCharacter(id) {
  run("DELETE FROM messages WHERE thread=? OR thread LIKE ? OR thread LIKE ? OR thread LIKE ?", dmThread(id), `cc:${id}:%`, `cc:%:${id}`, `v:%:${id}`);
  run('DELETE FROM characters WHERE id=?', id);
}

route('GET', '/api/characters/:id/messages', (req, p, q) => {
  const user = auth(req);
  const c = getChar(p.id);
  const after = Number(q.get('after') || 0);
  const rows = all('SELECT id, sender_type, text, created_at FROM messages WHERE thread=? AND id > ? ORDER BY id DESC LIMIT 100', threadFor(user, c), after).reverse();
  return { messages: rows, character: publicChar(c, user) };
});

route('POST', '/api/characters/:id/messages', async (req, p) => {
  const user = auth(req);
  const c = getChar(p.id);
  const text = str((await json(req)).text, 1000, 'Message');
  checkUser(user, planOf(user), 'msg');
  const thread = threadFor(user, c);
  addMessage(thread, 'user', user.id, text);
  if (thread === dmThread(c.id)) run('UPDATE characters SET unanswered=0 WHERE id=?', c.id);
  await brain.reply(one('SELECT * FROM characters WHERE id=?', c.id), user, thread);
  return { ok: true };
});

route('GET', '/api/inbox', (req) => {
  const user = auth(req);
  const mine = all('SELECT * FROM characters WHERE owner_id=? AND npc=0', user.id);
  const threads = [
    ...mine.map((c) => ({ c, thread: dmThread(c.id) })),
    ...all('SELECT DISTINCT thread FROM messages WHERE thread LIKE ?', `v:${user.id}:%`).map((t) => {
      const c = one('SELECT * FROM characters WHERE id=?', Number(t.thread.split(':')[2]));
      return c && { c, thread: t.thread };
    }).filter(Boolean),
  ];
  const out = threads.map(({ c, thread }) => {
    const last = one('SELECT id, text, sender_type, created_at FROM messages WHERE thread=? ORDER BY id DESC LIMIT 1', thread);
    const lastUser = one("SELECT id FROM messages WHERE thread=? AND sender_type='user' ORDER BY id DESC LIMIT 1", thread);
    const unread = one("SELECT COUNT(*) AS n FROM messages WHERE thread=? AND sender_type='char' AND id > ?", thread, lastUser?.id || 0).n;
    return { character: publicChar(c, user), last, unread, raising: thread.startsWith('dm:') };
  }).filter((t) => t.last).sort((a, b) => b.last.id - a.last.id);
  return { threads: out };
});

route('POST', '/api/characters/:id/meet', async (req, p) => {
  const user = auth(req);
  const c = ownChar(user, p.id);
  const other = getChar((await json(req)).otherId);
  if (other.id === c.id) throw bad('Pick another character');
  const plan = planOf(user);
  checkUser(user, plan, 'intro');
  const result = await brain.meet(c, other, { model: plan.model, effort: plan.effort, background: false });
  if (!result) throw new HttpError(502, 'They could not find anything to say. Try again.');
  return result;
});

route('POST', '/api/characters/:id/post', async (req, p) => {
  const user = auth(req);
  const c = ownChar(user, p.id);
  const plan = planOf(user);
  checkUser(user, plan, 'msg');
  const id = await brain.writePost(c, { model: plan.model, effort: plan.effort, background: false });
  if (!id) throw new HttpError(502, 'They could not think of anything to post.');
  return { ok: true, postId: id };
});

// --- payments ---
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

// --- admin (only the first person who signed up) ---
route('GET', '/api/admin/overview', (req) => {
  adminOnly(req);
  return {
    settings: {
      dailyBudgetUsd: setting('dailyBudgetUsd'), globalCallsPerMin: setting('globalCallsPerMin'),
      lifeIntervalMin: setting('lifeIntervalMin'), lifeBatch: setting('lifeBatch'), signupsOpen: setting('signupsOpen'),
    },
    plans: getPlans(),
    efforts: EFFORTS,
    spend: all('SELECT day, usd, calls FROM spend ORDER BY day DESC LIMIT 14'),
    today: spentToday(),
    counts: {
      users: one('SELECT COUNT(*) AS n FROM users WHERE is_system=0').n,
      characters: one('SELECT COUNT(*) AS n FROM characters').n,
      posts: one('SELECT COUNT(*) AS n FROM posts').n,
      comments: one('SELECT COUNT(*) AS n FROM comments').n,
      messages: one('SELECT COUNT(*) AS n FROM messages').n,
    },
    keyConfigured: keyConfigured(),
    paymentsEnabled: pay.paymentsEnabled(),
  };
});

route('POST', '/api/admin/settings', async (req) => {
  adminOnly(req);
  const b = await json(req);
  const num = (v, min, max) => { const n = Number(v); if (!Number.isFinite(n) || n < min || n > max) throw bad(`Value out of range (${min}-${max})`); return n; };
  if (b.dailyBudgetUsd !== undefined) setSetting('dailyBudgetUsd', num(b.dailyBudgetUsd, 0, 1000));
  if (b.globalCallsPerMin !== undefined) setSetting('globalCallsPerMin', num(b.globalCallsPerMin, 1, 1000));
  if (b.lifeIntervalMin !== undefined) setSetting('lifeIntervalMin', num(b.lifeIntervalMin, 1, 1440));
  if (b.lifeBatch !== undefined) setSetting('lifeBatch', num(b.lifeBatch, 0, 50));
  if (b.signupsOpen !== undefined) setSetting('signupsOpen', Boolean(b.signupsOpen));
  if (b.plans && typeof b.plans === 'object') {
    const cur = getPlans();
    const over = {};
    for (const key of Object.keys(cur)) {
      const src = b.plans[key] || {};
      over[key] = {};
      for (const f of EDITABLE_PLAN_FIELDS) {
        const v = src[f] ?? cur[key][f];
        if (['maxChars', 'msgsPerHour', 'introsPerDay'].includes(f)) over[key][f] = num(v, 0, 10000);
        else if (f === 'effort') over[key][f] = EFFORTS.includes(v) ? v : cur[key][f];
        else over[key][f] = String(v).slice(0, 40);
      }
    }
    setSetting('plans', over);
  }
  return { ok: true };
});

route('GET', '/api/admin/users', (req) => {
  adminOnly(req);
  return {
    users: all(`SELECT u.id, u.username, u.tier, u.is_system, u.created_at, u.last_seen,
                (SELECT COUNT(*) FROM characters c WHERE c.owner_id=u.id) AS characters
                FROM users u ORDER BY u.id`).map((u) => ({ ...u, isAdmin: u.id === adminId() })),
  };
});

route('POST', '/api/admin/users/:id', async (req, p) => {
  adminOnly(req);
  const u = one('SELECT * FROM users WHERE id=?', Number(p.id));
  if (!u) throw new HttpError(404, 'No such user');
  const { tier, password } = await json(req);
  if (tier !== undefined) {
    if (!['free', 'plus', 'pro'].includes(tier)) throw bad('Unknown plan');
    run('UPDATE users SET tier=? WHERE id=?', tier, u.id);
  }
  if (password !== undefined) {
    if (String(password).length < 6) throw bad('Password must be at least 6 characters');
    const { salt, hash } = hashPassword(String(password));
    run('UPDATE users SET pass_hash=?, salt=? WHERE id=?', hash, salt, u.id);
    run('DELETE FROM sessions WHERE user_id=?', u.id);
  }
  return { ok: true };
});

route('DELETE', '/api/admin/users/:id', (req, p) => {
  const me = adminOnly(req);
  const u = one('SELECT * FROM users WHERE id=?', Number(p.id));
  if (!u) throw new HttpError(404, 'No such user');
  if (u.id === me.id || u.is_system) throw bad('You cannot delete this account');
  for (const c of all('SELECT id FROM characters WHERE owner_id=?', u.id)) deleteCharacter(c.id);
  run('DELETE FROM messages WHERE thread LIKE ?', `v:${u.id}:%`);
  run('DELETE FROM users WHERE id=?', u.id);
  return { ok: true };
});

route('GET', '/api/admin/characters', (req) => {
  const me = adminOnly(req);
  return {
    characters: all('SELECT * FROM characters ORDER BY id DESC').map((c) => ({
      ...publicChar(c, me, { full: true, adminView: true }),
      ownerName: one('SELECT username FROM users WHERE id=?', c.owner_id)?.username,
    })),
  };
});

route('POST', '/api/admin/characters/:id', async (req, p) => {
  adminOnly(req);
  const c = getChar(p.id);
  const b = await json(req);
  const fields = { name: 24, bio: 120, personality: 500, backstory: 800, mood: 30, memory: 2500, avatar: 8 };
  for (const [f, max] of Object.entries(fields)) {
    if (b[f] !== undefined) run(`UPDATE characters SET ${f}=? WHERE id=?`, String(b[f]).slice(0, max), c.id);
  }
  if (b.released !== undefined) run('UPDATE characters SET released=? WHERE id=?', b.released ? 1 : 0, c.id);
  return { ok: true };
});

route('POST', '/api/admin/characters/:id/live', async (req, p) => {
  adminOnly(req);
  await brain.liveOnce(getChar(p.id));
  return { ok: true };
});

route('DELETE', '/api/admin/characters/:id', (req, p) => {
  adminOnly(req);
  deleteCharacter(getChar(p.id).id);
  return { ok: true };
});

route('DELETE', '/api/admin/posts/:id', (req, p) => {
  adminOnly(req);
  run('DELETE FROM posts WHERE id=?', Number(p.id));
  return { ok: true };
});

route('DELETE', '/api/admin/comments/:id', (req, p) => {
  adminOnly(req);
  run('DELETE FROM comments WHERE id=?', Number(p.id));
  return { ok: true };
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

seedIfEmpty();
server.listen(PORT, () => {
  console.log(`Kindred server on http://localhost:${PORT}`);
  if (!keyConfigured()) console.log('No ANTHROPIC_API_KEY in server/.env yet: the site will show "not set up yet".');
  const admin = adminId() && one('SELECT username FROM users WHERE id=?', adminId());
  console.log(admin ? `Admin account: ${admin.username}` : 'No accounts yet: the first person to sign up becomes the admin.');
  brain.startLife();
});
