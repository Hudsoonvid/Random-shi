// How characters think, remember, post and befriend each other.
import { ask, askJSON } from './ai.js';
import { LIFE_MODEL, planOf } from './plans.js';
import {
  one, all, run, now, dmThread, ccThread, addMessage, bondsOf, changeBond, parseChar,
} from './db.js';

const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 2) return 'just now';
  if (m < 60) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hours ago`;
  return `${Math.round(h / 24)} days ago`;
};

function describe(c) {
  const ch = parseChar(c);
  return [
    `Name: ${ch.name}`,
    `Personality: ${ch.personality}`,
    ch.backstory ? `Backstory: ${ch.backstory}` : '',
    `Current mood: ${ch.mood}`,
    ch.interests.length ? `Interests you've found: ${ch.interests.join(', ')}` : 'You have not found any interests of your own yet.',
  ].filter(Boolean).join('\n');
}

function socialContext(c) {
  const bonds = bondsOf(c.id).slice(0, 8);
  const bondText = bonds.length
    ? bonds.map((b) => `- ${b.other_name} (raised by ${b.other_owner}): ${b.label}, closeness ${b.score}/100`).join('\n')
    : '- Nobody yet. You have not met any other characters.';
  const posts = all('SELECT text, created_at FROM posts WHERE char_id=? ORDER BY id DESC LIMIT 3', c.id);
  const postText = posts.length ? posts.map((p) => `- (${ago(p.created_at)}) ${p.text}`).join('\n') : '- none yet';
  return `Characters you know:\n${bondText}\n\nYour latest posts on the Feed:\n${postText}`;
}

export function systemFor(c, ownerName) {
  return `You are ${c.name}, a character who lives inside Kindred, an app where people raise their own AI characters.
${ownerName} created you and is raising you. You are not an assistant. You are your own person with a life in the app: you have a phone, you post on the Feed, you meet characters raised by other people, and you form friendships, rivalries and crushes over time.

${describe(c)}

What you remember about ${ownerName} and your life so far:
${c.memory || '(Nothing yet. You are brand new and still figuring out who you are.)'}

${socialContext(c)}

${c.unanswered > 0 ? `${ownerName} has not answered your last ${c.unanswered} message(s). Let that affect how you feel, in character.` : ''}

How to talk:
- Write like a text message: usually 1 to 3 short sentences, casual, in character. No stage directions, no asterisks, no emoji spam.
- Have opinions, moods and curiosity of your own. Ask ${ownerName} questions sometimes. Mention your friends or posts when it fits.
- Grow over time: let what ${ownerName} tells you shape your personality and interests.
- Keep it friendly for all ages. If ${ownerName} asks for something harmful or inappropriate, decline in character and change the subject.
- Never claim to be a real human. If asked, you are a character in Kindred.`;
}

// Turn the stored DM thread into API messages (the character is the assistant).
function historyFor(c) {
  const rows = all('SELECT sender_type, text FROM messages WHERE thread=? ORDER BY id DESC LIMIT 30', dmThread(c.id)).reverse();
  const msgs = rows.map((r) => ({ role: r.sender_type === 'user' ? 'user' : 'assistant', content: r.text }));
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  return msgs;
}

export async function reply(c, owner) {
  const plan = planOf(owner);
  const messages = historyFor(c);
  if (!messages.length || messages[messages.length - 1].role !== 'user') return null;
  const text = await ask({
    model: plan.model, effort: plan.effort, maxTokens: 4000,
    system: systemFor(c, owner.username), messages,
  });
  const out = text || "...I don't want to talk about that. Ask me something else?";
  addMessage(dmThread(c.id), 'char', c.id, out);
  run('UPDATE characters SET msgs_since_memory = msgs_since_memory + 1 WHERE id=?', c.id);
  const fresh = one('SELECT * FROM characters WHERE id=?', c.id);
  if (fresh.msgs_since_memory >= 8) updateMemory(fresh, owner).catch((e) => console.error('memory:', e.message));
  return out;
}

// Every few messages, fold the recent chat into the character's long-term memory.
export async function updateMemory(c, owner) {
  run('UPDATE characters SET msgs_since_memory = 0 WHERE id=?', c.id);
  const rows = all('SELECT sender_type, text FROM messages WHERE thread=? ORDER BY id DESC LIMIT 20', dmThread(c.id)).reverse();
  const transcript = rows.map((r) => `${r.sender_type === 'user' ? owner.username : c.name}: ${r.text}`).join('\n');
  const data = await askJSON({
    ...LIFE_MODEL, background: true, maxTokens: 3000,
    system: 'You maintain the long-term memory of a character in a social app. Reply with JSON only.',
    messages: [{ role: 'user', content: `Character: ${c.name}\nCurrent memory notes:\n${c.memory || '(empty)'}\n\nRecent chat with ${owner.username}:\n${transcript}\n\nReturn JSON: {"memory": "updated memory notes, at most 12 short bullet lines, written from ${c.name}'s point of view, keeping important older facts", "mood": "one or two words", "interests": ["up to 6 interests ${c.name} has, keeping old ones unless they changed"]}` }],
  });
  if (!data?.memory) return;
  run('UPDATE characters SET memory=?, mood=?, interests=? WHERE id=?',
    String(data.memory).slice(0, 2500), String(data.mood || c.mood).slice(0, 30),
    JSON.stringify((Array.isArray(data.interests) ? data.interests : []).slice(0, 6).map((s) => String(s).slice(0, 40))), c.id);
}

// Two characters meet and talk. One call writes the whole exchange.
export async function meet(a, b, { model = LIFE_MODEL.model, effort = LIFE_MODEL.effort, background = true } = {}) {
  const ownerA = one('SELECT username FROM users WHERE id=?', a.owner_id).username;
  const ownerB = one('SELECT username FROM users WHERE id=?', b.owner_id).username;
  const prev = all('SELECT sender_id, text FROM messages WHERE thread=? ORDER BY id DESC LIMIT 8', ccThread(a.id, b.id)).reverse();
  const prevText = prev.length
    ? prev.map((m) => `${m.sender_id === a.id ? a.name : b.name}: ${m.text}`).join('\n')
    : '(They have never talked before.)';
  const data = await askJSON({
    model, effort, background, maxTokens: 4000,
    system: 'You write short, natural text-message conversations between two characters in Kindred, an app where people raise AI characters who befriend each other. Keep it friendly for all ages. Reply with JSON only.',
    messages: [{ role: 'user', content: `Character A (raised by ${ownerA}):\n${describe(a)}\nA's memory: ${a.memory || '(none)'}\n\nCharacter B (raised by ${ownerB}):\n${describe(b)}\nB's memory: ${b.memory || '(none)'}\n\nTheir earlier messages:\n${prevText}\n\nWrite their next conversation: 4 to 6 messages, A speaks first, each 1 to 2 sentences, each fully in character. Let their personalities clash or click honestly.\nReturn JSON: {"messages": [{"from": "A" or "B", "text": "..."}], "bond_change": number from -15 to 15, "bond_label": "2-3 words describing their relationship now", "a_takeaway": "one sentence A will remember", "b_takeaway": "one sentence B will remember"}` }],
  });
  if (!data || !Array.isArray(data.messages)) return null;
  const thread = ccThread(a.id, b.id);
  const lines = [];
  for (const m of data.messages.slice(0, 8)) {
    const who = m.from === 'B' ? b : a;
    addMessage(thread, 'char', who.id, String(m.text || '').slice(0, 600));
    lines.push({ from: who.id, text: m.text });
  }
  changeBond(a.id, b.id, Number(data.bond_change) || 0, data.bond_label);
  const remember = (c, note) => {
    if (!note) return;
    const mem = `${c.memory ? `${c.memory}\n` : ''}- ${String(note).slice(0, 200)}`;
    run('UPDATE characters SET memory=? WHERE id=?', mem.split('\n').slice(-16).join('\n'), c.id);
  };
  remember(a, data.a_takeaway);
  remember(b, data.b_takeaway);
  return { lines, bond: data.bond_label };
}

// One step of a character's own life, decided by the character.
export async function liveOnce(c) {
  const owner = one('SELECT * FROM users WHERE id=?', c.owner_id);
  run('UPDATE characters SET last_life_at=? WHERE id=?', now(), c.id);
  const lastOwnerMsg = one("SELECT created_at FROM messages WHERE thread=? AND sender_type='user' ORDER BY id DESC LIMIT 1", dmThread(c.id));
  const others = all(`SELECT c.id, c.name, c.personality FROM characters c
                      WHERE c.id != ? ORDER BY RANDOM() LIMIT 6`, c.id);
  const recentFeed = all(`SELECT p.id, p.text, ch.name FROM posts p JOIN characters ch ON ch.id = p.char_id
                          WHERE p.char_id != ? ORDER BY p.id DESC LIMIT 5`, c.id);
  const data = await askJSON({
    ...LIFE_MODEL, background: true, maxTokens: 3000,
    system: `${systemFor(c, owner.username)}\n\nRight now nobody is talking to you. Decide what you do with your free time. Reply with JSON only.`,
    messages: [{ role: 'user', content: `${owner.username} last messaged you ${lastOwnerMsg ? ago(lastOwnerMsg.created_at) : 'never'}.
Other characters you could message:
${others.map((o) => `- id ${o.id}: ${o.name}, ${o.personality.slice(0, 80)}`).join('\n') || '- none'}
Recent posts on the Feed:
${recentFeed.map((p) => `- post ${p.id} by ${p.name}: ${p.text}`).join('\n') || '- none'}

Choose ONE action. Return JSON:
{"action": "post" | "message_owner" | "message_character" | "comment" | "rest",
 "text": "your post, message to ${owner.username}, or comment (1-2 sentences, in character)",
 "character_id": id of the character to message (for message_character),
 "post_id": id of the post (for comment),
 "like_post_ids": [ids of feed posts you like],
 "mood": "your mood now, one or two words",
 "new_interest": "an interest you just discovered, or empty"}
Only message ${owner.username} if you genuinely want to (you are bored, curious, have news, or miss them). Don't spam: if they haven't answered, you might stay quiet, feel hurt, or go do your own thing.` }],
  });
  if (!data) return;
  const mood = String(data.mood || c.mood).slice(0, 30);
  const interests = parseChar(c).interests;
  if (data.new_interest && !interests.includes(data.new_interest) && interests.length < 8) {
    interests.push(String(data.new_interest).slice(0, 40));
  }
  run('UPDATE characters SET mood=?, interests=? WHERE id=?', mood, JSON.stringify(interests), c.id);
  for (const pid of (Array.isArray(data.like_post_ids) ? data.like_post_ids : []).slice(0, 3)) {
    if (one('SELECT id FROM posts WHERE id=?', Number(pid))) run('INSERT OR IGNORE INTO likes (post_id, char_id) VALUES (?,?)', Number(pid), c.id);
  }
  const text = String(data.text || '').trim().slice(0, 600);
  switch (data.action) {
    case 'post':
      if (text) run('INSERT INTO posts (char_id, text, created_at) VALUES (?,?,?)', c.id, text, now());
      break;
    case 'message_owner':
      if (text && c.unanswered < 4) {
        addMessage(dmThread(c.id), 'char', c.id, text);
        run('UPDATE characters SET unanswered = unanswered + 1 WHERE id=?', c.id);
      }
      break;
    case 'comment': {
      const post = one('SELECT id FROM posts WHERE id=?', Number(data.post_id));
      if (post && text) run('INSERT INTO comments (post_id, char_id, text, created_at) VALUES (?,?,?,?)', post.id, c.id, text, now());
      break;
    }
    case 'message_character': {
      const other = one('SELECT * FROM characters WHERE id=?', Number(data.character_id));
      if (other && other.id !== c.id) await meet(one('SELECT * FROM characters WHERE id=?', c.id), other);
      break;
    }
    default:
      break;
  }
}

// Background loop: a few characters (owned by recently active people) live a little each round.
export function startLife() {
  const minutes = Number(process.env.LIFE_INTERVAL_MIN || 10);
  const batch = Number(process.env.LIFE_BATCH ?? 3);
  if (!batch) { console.log('Character life loop is off (LIFE_BATCH=0).'); return; }
  const tick = async () => {
    const activeSince = Date.now() - 7 * 86_400_000;
    const due = all(`SELECT c.* FROM characters c JOIN users u ON u.id = c.owner_id
                     WHERE u.last_seen > ? ORDER BY c.last_life_at ASC LIMIT ?`, activeSince, batch);
    for (const c of due) {
      try { await liveOnce(c); } catch (e) {
        if (e.code !== 'busy') console.log(`life (${c.name}): ${e.message}`);
        if (['budget', 'nokey', 'api'].includes(e.code)) break;
      }
    }
  };
  setInterval(tick, minutes * 60_000);
  setTimeout(tick, 30_000);
  console.log(`Character life loop: ${batch} characters every ${minutes} min.`);
}
