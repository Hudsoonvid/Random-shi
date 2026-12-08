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
CREATE TABLE IF NOT EXISTS comments (
  id INTEGER PRIMARY KEY,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  char_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL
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
`);

export const now = () => Date.now();
export const one = (sql, ...p) => db.prepare(sql).get(...p);
export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);

export const dmThread = (charId) => `dm:${charId}`;
export const ccThread = (a, b) => (a < b ? `cc:${a}:${b}` : `cc:${b}:${a}`);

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
                     u.username AS other_owner
              FROM bonds JOIN characters c ON c.id = CASE WHEN bonds.a = ? THEN bonds.b ELSE bonds.a END
              JOIN users u ON u.id = c.owner_id
              WHERE bonds.a = ? OR bonds.b = ? ORDER BY bonds.score DESC`, charId, charId, charId);
}

export function addMessage(thread, senderType, senderId, text) {
  const r = run('INSERT INTO messages (thread,sender_type,sender_id,text,created_at) VALUES (?,?,?,?,?)',
    thread, senderType, senderId, String(text).slice(0, 4000), now());
  return Number(r.lastInsertRowid);
}

export function parseChar(c) {
  if (!c) return c;
  let interests = [];
  try { interests = JSON.parse(c.interests); } catch { /* keep empty */ }
  return { ...c, interests };
}
