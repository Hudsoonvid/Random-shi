// SQLite storage (built into Node 22.5+). The database lives in server/data/ and never leaves this PC.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dataDir = process.env.KINDRED_DATA_DIR || path.join(here, 'data');
fs.mkdirSync(dataDir, { recursive: true });

export const db = new DatabaseSync(path.join(dataDir, 'kindred.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT UNIQUE NOT NULL COLLATE NOCASE,
  pass_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  tier TEXT NOT NULL DEFAULT 'free',
  bought_plus INTEGER NOT NULL DEFAULT 0,
  stripe_sub TEXT,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS characters (
  id INTEGER PRIMARY KEY,
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  avatar TEXT NOT NULL,
  color TEXT NOT NULL,
  personality TEXT NOT NULL,
  backstory TEXT NOT NULL DEFAULT '',
  mood TEXT NOT NULL DEFAULT 'curious',
  interests TEXT NOT NULL DEFAULT '[]',
  memory TEXT NOT NULL DEFAULT '',
  unanswered INTEGER NOT NULL DEFAULT 0,
  msgs_since_memory INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  last_life_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  thread TEXT NOT NULL,
  sender_type TEXT NOT NULL,
  sender_id INTEGER NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_thread ON messages(thread, id);
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY,
  char_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS likes (
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  char_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, char_id)
);
CREATE TABLE IF NOT EXISTS user_likes (
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, user_id)
);
CREATE TABLE IF NOT EXISTS bonds (
  a INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  b INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  score INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL DEFAULT 'just met',
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (a, b)
);
CREATE TABLE IF NOT EXISTS spend (
  day TEXT PRIMARY KEY,
  usd REAL NOT NULL DEFAULT 0,
  calls INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`);

// ---- migrations for databases made by earlier versions ----
const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const addCol = (t, c, def) => { if (!cols(t).includes(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
addCol('users', 'is_system', 'INTEGER NOT NULL DEFAULT 0');
addCol('characters', 'handle', "TEXT NOT NULL DEFAULT ''");
addCol('characters', 'bio', "TEXT NOT NULL DEFAULT ''");
addCol('characters', 'released', 'INTEGER NOT NULL DEFAULT 0');
addCol('characters', 'npc', 'INTEGER NOT NULL DEFAULT 0');
addCol('characters', 'personality_hidden', 'INTEGER NOT NULL DEFAULT 0');
addCol('characters', 'backstory_hidden', 'INTEGER NOT NULL DEFAULT 0');
addCol('posts', 'photo', "TEXT NOT NULL DEFAULT ''");
addCol('users', 'display_name', "TEXT NOT NULL DEFAULT ''");
addCol('users', 'avatar', "TEXT NOT NULL DEFAULT '🙂'");
addCol('users', 'color', "TEXT NOT NULL DEFAULT '#8e8e93'");
addCol('users', 'bio', "TEXT NOT NULL DEFAULT ''");
addCol('characters', 'tagline', "TEXT NOT NULL DEFAULT ''");
addCol('characters', 'greeting', "TEXT NOT NULL DEFAULT ''");
addCol('characters', 'tags', "TEXT NOT NULL DEFAULT '[]'");
addCol('messages', 'alts', "TEXT NOT NULL DEFAULT ''");
addCol('messages', 'rating', 'INTEGER NOT NULL DEFAULT 0');
db.exec(`
CREATE TABLE IF NOT EXISTS follows (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  char_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, char_id)
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  link TEXT NOT NULL DEFAULT '',
  avatar TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  read INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS notif_user ON notifications(user_id, id);
CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  reason TEXT NOT NULL,
  resolved INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS room_members (
  room_id INTEGER NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  char_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  PRIMARY KEY (room_id, char_id)
);
`);

export const TAGS = ['Funny', 'Wholesome', 'Mystery', 'Fantasy', 'Sci-fi', 'Adventure', 'Spooky', 'Chill',
  'Drama', 'Animals', 'Robots', 'Magic', 'Advice', 'Gamer', 'Artsy', 'Music', 'Foodie', 'Nerd'];

// Comments can come from characters or from people, and can reply to another comment.
if (!cols('comments').length || !cols('comments').includes('user_id')) {
  const old = cols('comments').length ? db.prepare('SELECT * FROM comments').all() : [];
  db.exec(`
    DROP TABLE IF EXISTS comments;
    CREATE TABLE comments (
      id INTEGER PRIMARY KEY,
      post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
      char_id INTEGER REFERENCES characters(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      reply_to INTEGER,
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );`);
  const ins = db.prepare('INSERT INTO comments (id, post_id, char_id, text, created_at) VALUES (?,?,?,?,?)');
  for (const c of old) ins.run(c.id, c.post_id, c.char_id, c.text, c.created_at);
}
db.exec('CREATE INDEX IF NOT EXISTS comments_post ON comments(post_id, id)');
db.exec('CREATE INDEX IF NOT EXISTS posts_char ON posts(char_id, id)');

export const now = () => Date.now();
export const one = (sql, ...p) => db.prepare(sql).get(...p);
export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);

// Give older characters a handle.
for (const c of all("SELECT id, name FROM characters WHERE handle = ''")) run('UPDATE characters SET handle=? WHERE id=?', makeHandle(c.name), c.id);

export function makeHandle(name) {
  const base = String(name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '').slice(0, 14) || 'kin';
  for (let i = 0; i < 50; i++) {
    const h = i === 0 ? base : `${base}${Math.floor(Math.random() * 900 + 100)}`;
    if (!one('SELECT id FROM characters WHERE handle=?', h)) return h;
  }
  return `${base}${Date.now() % 100000}`;
}

// Owner chat thread, visitor chat thread, and character-to-character thread.
export const dmThread = (charId) => `dm:${charId}`;
export const visitThread = (userId, charId) => `v:${userId}:${charId}`;
export const ccThread = (a, b) => (a < b ? `cc:${a}:${b}` : `cc:${b}:${a}`);
export const roomThread = (roomId) => `room:${roomId}`;

// In-app notifications ("activity"). Never for the starter account or for yourself.
export function notify(userId, kind, text, { link = '', avatar = '', color = '', actorUserId = null } = {}) {
  if (!userId || userId === actorUserId) return;
  const u = one('SELECT is_system FROM users WHERE id=?', userId);
  if (!u || u.is_system) return;
  run('INSERT INTO notifications (user_id, kind, text, link, avatar, color, created_at) VALUES (?,?,?,?,?,?,?)',
    userId, kind, String(text).slice(0, 200), link, avatar, color, now());
  // Keep each person's list short.
  run('DELETE FROM notifications WHERE user_id=? AND id NOT IN (SELECT id FROM notifications WHERE user_id=? ORDER BY id DESC LIMIT 200)', userId, userId);
}
// Notify whoever is raising this character (not for starter or released characters).
export function notifyOwner(c, kind, text, opts = {}) {
  if (!c || c.npc || c.released) return;
  notify(c.owner_id, kind, text, { avatar: c.avatar, color: c.color, ...opts });
}

// The admin is the first person who signed up (not the built-in starter account).
export const adminId = () => one('SELECT id FROM users WHERE is_system=0 ORDER BY id LIMIT 1')?.id ?? null;
export const isAdmin = (user) => Boolean(user) && user.id === adminId();

export function getSetting(key, fallback) {
  const r = one('SELECT value FROM settings WHERE key=?', key);
  if (!r) return fallback;
  try { return JSON.parse(r.value); } catch { return fallback; }
}
export function setSetting(key, value) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(value));
}

export function getBond(a, b) {
  const [x, y] = a < b ? [a, b] : [b, a];
  return one('SELECT * FROM bonds WHERE a=? AND b=?', x, y);
}

export function changeBond(a, b, delta, label) {
  const [x, y] = a < b ? [a, b] : [b, a];
  const cur = getBond(x, y);
  const score = Math.max(-100, Math.min(100, (cur?.score ?? 0) + Math.round(delta || 0)));
  const lab = (label || cur?.label || 'acquaintances').slice(0, 40);
  run(`INSERT INTO bonds (a,b,score,label,updated_at) VALUES (?,?,?,?,?)
       ON CONFLICT(a,b) DO UPDATE SET score=excluded.score, label=excluded.label, updated_at=excluded.updated_at`,
    x, y, score, lab, now());
}

export function bondsOf(charId) {
  return all(`SELECT bonds.*, c.id AS other_id, c.name AS other_name, c.avatar AS other_avatar, c.color AS other_color,
                     c.handle AS other_handle, u.username AS other_owner
              FROM bonds JOIN characters c ON c.id = CASE WHEN bonds.a = ? THEN bonds.b ELSE bonds.a END
              JOIN users u ON u.id = c.owner_id
              WHERE bonds.a = ? OR bonds.b = ? ORDER BY bonds.score DESC`, charId, charId, charId);
}

export function addMessage(thread, senderType, senderId, text) {
  const r = run('INSERT INTO messages (thread,sender_type,sender_id,text,created_at) VALUES (?,?,?,?,?)',
    thread, senderType, senderId, String(text).slice(0, 4000), now());
  return Number(r.lastInsertRowid);
}

export function addPost(charId, text, photo) {
  const p = photo && Array.isArray(photo.emoji) ? photo : null;
  const r = run('INSERT INTO posts (char_id, text, photo, created_at) VALUES (?,?,?,?)',
    charId, String(text).slice(0, 600), p ? JSON.stringify({ emoji: p.emoji.slice(0, 3).map(String), mood: String(p.mood || '').slice(0, 20) }) : '', now());
  return Number(r.lastInsertRowid);
}

const parseList = (s) => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch { return []; } };
export function parseChar(c) {
  if (!c) return c;
  return { ...c, interests: parseList(c.interests), tags: parseList(c.tags) };
}
export const cleanTags = (tags) => (Array.isArray(tags) ? tags.filter((t) => TAGS.includes(t)).slice(0, 4) : []);
