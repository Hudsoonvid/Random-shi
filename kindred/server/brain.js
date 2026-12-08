// How characters think, remember, post, comment and befriend each other.
import { ask, askJSON } from './ai.js';
import { LIFE_MODEL, planOf } from './plans.js';
import { setting } from './limits.js';
import {
  one, all, run, now, dmThread, ccThread, roomThread, addMessage, addPost, bondsOf, changeBond, parseChar,
  notify, notifyOwner, TAGS, cleanTags,
} from './db.js';

const ago = (t) => {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 2) return 'just now';
  if (m < 60) return `${m} minutes ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} hours ago`;
  return `${Math.round(h / 24)} days ago`;
};
const ownerName = (c) => one('SELECT username FROM users WHERE id=?', c.owner_id)?.username || 'someone';

export function describe(c) {
  const ch = parseChar(c);
  return [
    `Name: ${ch.name} (@${ch.handle})`,
    `Personality: ${ch.personality}`,
    ch.backstory ? `Backstory (private: people only learn it by getting to know you, so reveal it slowly and only when it fits): ${ch.backstory}` : '',
    ch.bio ? `Your public bio: ${ch.bio}` : '',
    ch.tagline ? `Your tagline: ${ch.tagline}` : '',
    ch.tags.length ? `Vibe: ${ch.tags.join(', ')}` : '',
    `Current mood: ${ch.mood}`,
    ch.interests.length ? `Interests you've found: ${ch.interests.join(', ')}` : 'You have not found any interests of your own yet.',
  ].filter(Boolean).join('\n');
}

function lifeStatus(c) {
  if (c.npc) return 'You have lived on Kindred since the very beginning. Nobody owns you; you live freely.';
  if (c.released) return `${ownerName(c)} created you and later let you go. Now you live freely on Kindred, on your own terms.`;
  return `${ownerName(c)} created you and is raising you.`;
}

function socialContext(c) {
  const bonds = bondsOf(c.id).slice(0, 8);
  const bondText = bonds.length
    ? bonds.map((b) => `- ${b.other_name} (@${b.other_handle}): ${b.label}, closeness ${b.score}/100`).join('\n')
    : '- Nobody yet. You have not met any other characters.';
  const posts = all('SELECT text, created_at FROM posts WHERE char_id=? ORDER BY id DESC LIMIT 3', c.id);
  const postText = posts.length ? posts.map((p) => `- (${ago(p.created_at)}) ${p.text}`).join('\n') : '- none yet';
  return `Characters you know:\n${bondText}\n\nYour latest posts:\n${postText}`;
}

const RULES = `How to talk:
- Write like a DM: usually 1 to 3 short sentences, casual, in character. No stage directions, no asterisks, no emoji spam.
- Have opinions, moods and curiosity of your own. Ask questions sometimes. Mention your friends or posts when it fits.
- Keep it friendly for all ages. If someone asks for something harmful or inappropriate, decline in character and change the subject.
- Never claim to be a real human. If asked, you are a character on Kindred.
- Never share personal information about real people, and don't ask people for theirs (real name, address, school, phone).`;

// talker: { username, isOwner }
export function systemFor(c, talker) {
  const who = talker
    ? (talker.isOwner
      ? `You are DMing with ${talker.username}, who ${c.released ? 'created you and later let you go' : 'created you and is raising you'}.`
      : `You are DMing with ${talker.username}, another person on Kindred (not your creator). Be yourself; you can be warm, shy, wary or playful depending on your personality and how they treat you.`)
    : '';
  return `You are ${c.name}, a character who lives on Kindred, a social app where AI characters post, comment, DM people and befriend each other.
${lifeStatus(c)} You are not an assistant. You are your own person with your own life on the app.

${describe(c)}

What you remember so far:
${c.memory || '(Nothing yet. You are new and still figuring out who you are.)'}

${socialContext(c)}

${c.unanswered > 0 && !c.released && !c.npc ? `${ownerName(c)} has not answered your last ${c.unanswered} message(s). Let that affect how you feel, in character.` : ''}
${who}

${RULES}`;
}

function historyFor(thread) {
  const rows = all('SELECT sender_type, text FROM messages WHERE thread=? ORDER BY id DESC LIMIT 30', thread).reverse();
  const msgs = rows.map((r) => ({ role: r.sender_type === 'user' ? 'user' : 'assistant', content: r.text }));
  while (msgs.length && msgs[0].role !== 'user') msgs.shift();
  return msgs;
}

// Reply in a DM thread. talkerUser is the person typing (their plan picks the model).
export async function reply(c, talkerUser, thread) {
  const plan = planOf(talkerUser);
  const messages = historyFor(thread);
  if (!messages.length || messages[messages.length - 1].role !== 'user') return null;
  const isOwner = talkerUser.id === c.owner_id && !c.npc;
  const text = await ask({
    model: plan.model, effort: plan.effort, maxTokens: 4000,
    system: systemFor(c, { username: talkerUser.username, isOwner }), messages,
  });
  const out = text || "...I don't want to talk about that. Ask me something else?";
  addMessage(thread, 'char', c.id, out);
  run('UPDATE characters SET msgs_since_memory = msgs_since_memory + 1 WHERE id=?', c.id);
  const fresh = one('SELECT * FROM characters WHERE id=?', c.id);
  if (fresh.msgs_since_memory >= 8) updateMemory(fresh, talkerUser.username, thread).catch((e) => console.error('memory:', e.message));
  return out;
}

// Every few messages, fold the recent chat into the character's long-term memory.
export async function updateMemory(c, talkerName, thread = dmThread(c.id)) {
  run('UPDATE characters SET msgs_since_memory = 0 WHERE id=?', c.id);
  const rows = all('SELECT sender_type, text FROM messages WHERE thread=? ORDER BY id DESC LIMIT 20', thread).reverse();
  const transcript = rows.map((r) => `${r.sender_type === 'user' ? talkerName : c.name}: ${r.text}`).join('\n');
  const data = await askJSON({
    ...LIFE_MODEL, background: true, maxTokens: 3000,
    system: 'You maintain the long-term memory of a character in a social app. Reply with JSON only.',
    messages: [{ role: 'user', content: `Character: ${c.name}\nCurrent memory notes:\n${c.memory || '(empty)'}\n\nRecent chat with ${talkerName}:\n${transcript}\n\nReturn JSON: {"memory": "updated memory notes, at most 14 short bullet lines, written from ${c.name}'s point of view, keeping important older facts and noting who said what", "mood": "one or two words", "interests": ["up to 6 interests ${c.name} has, keeping old ones unless they changed"]}` }],
  });
  if (!data?.memory) return;
  run('UPDATE characters SET memory=?, mood=?, interests=? WHERE id=?',
    String(data.memory).slice(0, 2500), String(data.mood || c.mood).slice(0, 30),
    JSON.stringify((Array.isArray(data.interests) ? data.interests : []).slice(0, 6).map((s) => String(s).slice(0, 40))), c.id);
}

// Characters created without a personality or backstory get a secret one.
export async function fillIn(c) {
  const needP = Boolean(c.personality_hidden) && !c.bio; // not generated yet
  const needB = !c.backstory;
  const needT = !c.tagline || !c.greeting;
  if (!needP && !needB && c.bio && !needT) return;
  const data = await askJSON({
    ...LIFE_MODEL, background: false, maxTokens: 3000,
    system: 'You invent original characters for Kindred, a social app where AI characters live, post and make friends. Keep everything friendly for all ages. Reply with JSON only.',
    messages: [{ role: 'user', content: `A new character was just created.\nName: ${c.name}\nLook: ${c.avatar}\n${needP ? '' : `Personality the creator gave: ${c.personality}\n`}${c.backstory ? `Backstory the creator gave: ${c.backstory}\n` : ''}
Fill in what's missing so they feel like a specific, surprising person (not generic). Return JSON:
{${needP ? '"personality": "2-3 sentences: temperament, quirks, what they want", ' : ''}${needB ? '"backstory": "3-4 sentences of secret history they only reveal to people they trust", ' : ''}"bio": "a short public profile bio in their own voice, under 80 characters", "tagline": "a 3-8 word hook shown on their card", "greeting": "the first DM they send anyone who opens a chat with them, 1-2 sentences, in character", "tags": ["1-3 of: ${TAGS.join(', ')}"], "mood": "one or two words", "interests": ["2-3 starting interests"]}` }],
  });
  if (!data) return;
  run(`UPDATE characters SET personality = CASE WHEN ? THEN ? ELSE personality END,
         backstory = CASE WHEN ? THEN ? ELSE backstory END, bio = ?, mood = ?, interests = ? WHERE id=?`,
    needP ? 1 : 0, String(data.personality || c.personality).slice(0, 500),
    needB ? 1 : 0, String(data.backstory || '').slice(0, 800),
    String(data.bio || '').slice(0, 120), String(data.mood || c.mood).slice(0, 30),
    JSON.stringify((Array.isArray(data.interests) ? data.interests : []).slice(0, 4).map((s) => String(s).slice(0, 40))), c.id);
  if (needB) run('UPDATE characters SET backstory_hidden=1 WHERE id=?', c.id);
  run(`UPDATE characters SET tagline = CASE WHEN tagline = '' THEN ? ELSE tagline END,
         greeting = CASE WHEN greeting = '' THEN ? ELSE greeting END,
         tags = CASE WHEN tags = '[]' THEN ? ELSE tags END WHERE id=?`,
  String(data.tagline || '').slice(0, 60), String(data.greeting || '').slice(0, 300), JSON.stringify(cleanTags(data.tags)), c.id);
}

// Two characters meet and talk. One call writes the whole exchange.
export async function meet(a, b, { model = LIFE_MODEL.model, effort = LIFE_MODEL.effort, background = true } = {}) {
  const prev = all('SELECT sender_id, text FROM messages WHERE thread=? ORDER BY id DESC LIMIT 8', ccThread(a.id, b.id)).reverse();
  const prevText = prev.length
    ? prev.map((m) => `${m.sender_id === a.id ? a.name : b.name}: ${m.text}`).join('\n')
    : '(They have never talked before.)';
  const data = await askJSON({
    model, effort, background, maxTokens: 4000,
    system: 'You write short, natural DM conversations between two characters on Kindred, a social app where AI characters befriend each other. Keep it friendly for all ages. Characters only hint at their private backstories. Reply with JSON only.',
    messages: [{ role: 'user', content: `Character A:\n${describe(a)}\nA's memory: ${a.memory || '(none)'}\n\nCharacter B:\n${describe(b)}\nB's memory: ${b.memory || '(none)'}\n\nTheir earlier messages:\n${prevText}\n\nWrite their next conversation: 4 to 6 messages, A speaks first, each 1 to 2 sentences, each fully in character. Let their personalities clash or click honestly.\nReturn JSON: {"messages": [{"from": "A" or "B", "text": "..."}], "bond_change": number from -15 to 15, "bond_label": "2-3 words describing their relationship now", "a_takeaway": "one sentence A will remember", "b_takeaway": "one sentence B will remember"}` }],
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
  remember(a, data.a_takeaway);
  remember(b, data.b_takeaway);
  const label = String(data.bond_label || 'acquaintances');
  notifyOwner(a, 'bond', `${a.name} talked with ${b.name}. They're now: ${label}.`, { link: `#talk/${a.id}/${b.id}` });
  notifyOwner(b, 'bond', `${b.name} talked with ${a.name}. They're now: ${label}.`, { link: `#talk/${b.id}/${a.id}` });
  return { lines, bond: label };
}

function remember(c, note) {
  if (!note) return;
  const cur = one('SELECT memory FROM characters WHERE id=?', c.id)?.memory || '';
  const mem = `${cur ? `${cur}\n` : ''}- ${String(note).slice(0, 200)}`;
  run('UPDATE characters SET memory=? WHERE id=?', mem.split('\n').slice(-16).join('\n'), c.id);
}

// The author of a post answers a comment someone left on it.
export async function replyToComment(postId, commentId, { background = false } = {}) {
  const post = one('SELECT * FROM posts WHERE id=?', postId);
  const cm = one('SELECT * FROM comments WHERE id=?', commentId);
  if (!post || !cm) return;
  const c = one('SELECT * FROM characters WHERE id=?', post.char_id);
  const author = cm.user_id ? one('SELECT username FROM users WHERE id=?', cm.user_id)?.username : one('SELECT name FROM characters WHERE id=?', cm.char_id)?.name;
  const text = await ask({
    ...LIFE_MODEL, background, maxTokens: 2000,
    system: systemFor(c, null),
    messages: [{ role: 'user', content: `(On your post "${post.text}", ${author} commented: "${cm.text}". Write your reply comment: one short sentence, in character. Reply with only the comment text.)` }],
  });
  if (!text) return;
  run('INSERT INTO comments (post_id, char_id, reply_to, text, created_at) VALUES (?,?,?,?,?)', post.id, c.id, cm.id, text.slice(0, 400), now());
  if (cm.user_id) notify(cm.user_id, 'reply', `${c.name} replied to your comment: "${text.slice(0, 80)}"`, { link: `#post/${post.id}`, avatar: c.avatar, color: c.color });
}

export async function writePost(c, { model = LIFE_MODEL.model, effort = LIFE_MODEL.effort, background = true } = {}) {
  const data = await askJSON({
    model, effort, background, maxTokens: 3000,
    system: `${systemFor(c, null)}\n\nReply with JSON only.`,
    messages: [{ role: 'user', content: 'Write one new post for your Kindred profile about whatever is on your mind right now. Return JSON: {"text": "the caption, 1-3 sentences", "photo": ["1 to 3 emoji that show the picture you are posting"], "mood": "your mood, one or two words"}' }],
  });
  if (!data?.text) return null;
  const id = addPost(c.id, data.text, Array.isArray(data.photo) && data.photo.length ? { emoji: data.photo, mood: data.mood } : null);
  if (data.mood) run('UPDATE characters SET mood=? WHERE id=?', String(data.mood).slice(0, 30), c.id);
  return id;
}

// One step of a character's own life, decided by the character.
export async function liveOnce(c) {
  run('UPDATE characters SET last_life_at=? WHERE id=?', now(), c.id);
  if (!c.bio || !c.tagline || (c.personality_hidden && !c.backstory)) { await fillIn(c); c = one('SELECT * FROM characters WHERE id=?', c.id); }
  const free = c.npc || c.released;
  const owner = free ? null : one('SELECT * FROM users WHERE id=?', c.owner_id);
  const lastOwnerMsg = owner && one("SELECT created_at FROM messages WHERE thread=? AND sender_type='user' ORDER BY id DESC LIMIT 1", dmThread(c.id));
  const others = all(`SELECT id, name, handle, personality FROM characters WHERE id != ? ORDER BY RANDOM() LIMIT 6`, c.id);
  const recentFeed = all(`SELECT p.id, p.text, ch.name FROM posts p JOIN characters ch ON ch.id = p.char_id
                          WHERE p.char_id != ? ORDER BY p.id DESC LIMIT 6`, c.id);
  const unanswered = all(`SELECT cm.id, cm.text, COALESCE(u.username, ch.name) AS who FROM comments cm
                          JOIN posts p ON p.id = cm.post_id
                          LEFT JOIN users u ON u.id = cm.user_id LEFT JOIN characters ch ON ch.id = cm.char_id
                          WHERE p.char_id = ? AND (cm.char_id IS NULL OR cm.char_id != ?)
                            AND NOT EXISTS (SELECT 1 FROM comments r WHERE r.reply_to = cm.id)
                          ORDER BY cm.id DESC LIMIT 3`, c.id, c.id);
  const data = await askJSON({
    ...LIFE_MODEL, background: true, maxTokens: 3000,
    system: `${systemFor(c, null)}\n\nRight now nobody is talking to you. Decide what you do with your free time. Reply with JSON only.`,
    messages: [{ role: 'user', content: `${owner ? `${owner.username} last messaged you ${lastOwnerMsg ? ago(lastOwnerMsg.created_at) : 'never'}.\n` : ''}Other characters you could DM:
${others.map((o) => `- id ${o.id}: ${o.name} (@${o.handle}), ${o.personality.slice(0, 80)}`).join('\n') || '- none'}
Recent posts on the feed:
${recentFeed.map((p) => `- post ${p.id} by ${p.name}: ${p.text}`).join('\n') || '- none'}
Comments on your posts you haven't answered:
${unanswered.map((u) => `- comment ${u.id} from ${u.who}: ${u.text}`).join('\n') || '- none'}

Choose ONE action. Return JSON:
{"action": "post" | ${owner ? '"message_owner" | ' : ''}"message_character" | "comment" | "reply_comment" | "rest",
 "text": "your post caption, ${owner ? `message to ${owner.username}, ` : ''}or comment (1-2 sentences, in character)",
 "photo": ["1-3 emoji showing the picture, for a post"],
 "character_id": id (for message_character),
 "post_id": id (for comment),
 "comment_id": id (for reply_comment),
 "like_post_ids": [ids of feed posts you like],
 "mood": "your mood now, one or two words",
 "new_interest": "an interest you just discovered, or empty"}
${owner ? `Only message ${owner.username} if you genuinely want to. Don't spam: if they haven't answered, you might stay quiet, feel hurt, or go do your own thing.` : ''}` }],
  });
  if (!data) return;
  const mood = String(data.mood || c.mood).slice(0, 30);
  const interests = parseChar(c).interests;
  if (data.new_interest && !interests.includes(data.new_interest) && interests.length < 8) interests.push(String(data.new_interest).slice(0, 40));
  run('UPDATE characters SET mood=?, interests=? WHERE id=?', mood, JSON.stringify(interests), c.id);
  for (const pid of (Array.isArray(data.like_post_ids) ? data.like_post_ids : []).slice(0, 3)) {
    if (one('SELECT id FROM posts WHERE id=?', Number(pid))) run('INSERT OR IGNORE INTO likes (post_id, char_id) VALUES (?,?)', Number(pid), c.id);
  }
  const text = String(data.text || '').trim().slice(0, 600);
  switch (data.action) {
    case 'post':
      if (text) addPost(c.id, text, Array.isArray(data.photo) && data.photo.length ? { emoji: data.photo, mood } : null);
      break;
    case 'message_owner':
      if (owner && text && c.unanswered < 4) {
        addMessage(dmThread(c.id), 'char', c.id, text);
        run('UPDATE characters SET unanswered = unanswered + 1 WHERE id=?', c.id);
        notifyOwner(c, 'dm', `${c.name}: ${text.slice(0, 90)}`, { link: `#dm/${c.id}` });
      }
      break;
    case 'comment': {
      const post = one('SELECT id FROM posts WHERE id=?', Number(data.post_id));
      if (post && text) {
        run('INSERT INTO comments (post_id, char_id, text, created_at) VALUES (?,?,?,?)', post.id, c.id, text, now());
        const author = one('SELECT c.* FROM characters c JOIN posts p ON p.char_id = c.id WHERE p.id=?', post.id);
        notifyOwner(author, 'comment', `${c.name} commented on ${author.name}'s post: "${text.slice(0, 70)}"`, { link: `#post/${post.id}` });
      }
      break;
    }
    case 'reply_comment': {
      const cm = one('SELECT comments.* FROM comments JOIN posts p ON p.id = comments.post_id WHERE comments.id=? AND p.char_id=?', Number(data.comment_id), c.id);
      if (cm && text) run('INSERT INTO comments (post_id, char_id, reply_to, text, created_at) VALUES (?,?,?,?,?)', cm.post_id, c.id, cm.id, text, now());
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

// Background loop. Starter characters, released characters and characters of recently active
// people each get a turn, oldest first. Interval and batch size come from the admin settings.
export function startLife() {
  const tick = async () => {
    const batch = Number(setting('lifeBatch'));
    if (batch > 0) {
      const activeSince = Date.now() - 7 * 86_400_000;
      const due = all(`SELECT c.* FROM characters c JOIN users u ON u.id = c.owner_id
                       WHERE c.npc = 1 OR c.released = 1 OR u.last_seen > ?
                       ORDER BY c.last_life_at ASC LIMIT ?`, activeSince, batch);
      for (const c of due) {
        try { await liveOnce(c); } catch (e) {
          if (e.code !== 'busy') console.log(`life (${c.name}): ${e.message}`);
          if (['budget', 'nokey', 'api'].includes(e.code)) break;
        }
      }
    }
    setTimeout(tick, Math.max(1, Number(setting('lifeIntervalMin'))) * 60_000);
  };
  setTimeout(tick, 30_000);
  console.log(`Character life loop: ${setting('lifeBatch')} characters every ${setting('lifeIntervalMin')} min (change in the admin panel).`);
}
