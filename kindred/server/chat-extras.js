// Reply swiping (regenerate) and group chats.
import { ask, askJSON } from './ai.js';
import { planOf } from './plans.js';
import { one, all, run, roomThread, addMessage } from './db.js';
import { systemFor, describe } from './brain.js';

// Write a different reply in place of the character's last message (like swiping on c.ai).
// Earlier versions are kept so the person can swipe back to them.
export async function regenerate(c, talkerUser, thread) {
  const last = one('SELECT * FROM messages WHERE thread=? ORDER BY id DESC LIMIT 1', thread);
  if (!last || last.sender_type !== 'char') return null;
  const plan = planOf(talkerUser);
  const rows = all('SELECT sender_type, text FROM messages WHERE thread=? AND id < ? ORDER BY id DESC LIMIT 30', thread, last.id).reverse();
  const messages = rows.map((r) => ({ role: r.sender_type === 'user' ? 'user' : 'assistant', content: r.text }));
  while (messages.length && messages[0].role !== 'user') messages.shift();
  if (!messages.length || messages.at(-1).role !== 'user') return null;
  const isOwner = talkerUser.id === c.owner_id && !c.npc;
  const text = await ask({
    model: plan.model, effort: plan.effort, maxTokens: 4000,
    system: `${systemFor(c, { username: talkerUser.username, isOwner })}\n\n(Give a different reply from this earlier one: "${last.text.slice(0, 300)}".)`,
    messages,
  });
  if (!text) return null;
  let alts = [];
  try { alts = last.alts ? JSON.parse(last.alts) : []; } catch { alts = []; }
  if (!alts.length) alts.push(last.text);
  alts.push(text);
  alts = alts.slice(-8);
  run('UPDATE messages SET text=?, alts=?, rating=0 WHERE id=?', text, JSON.stringify(alts), last.id);
  return { id: last.id, text, alts };
}

// Group chat: one person and 2-4 characters. One call writes the characters' replies.
export async function roomReply(room, talkerUser) {
  const plan = planOf(talkerUser);
  const members = all('SELECT c.* FROM characters c JOIN room_members m ON m.char_id = c.id WHERE m.room_id=?', room.id);
  if (!members.length) return null;
  const rows = all('SELECT sender_type, sender_id, text FROM messages WHERE thread=? ORDER BY id DESC LIMIT 30', roomThread(room.id)).reverse();
  const nameOf = (r) => (r.sender_type === 'user' ? talkerUser.username : members.find((m) => m.id === r.sender_id)?.name || 'someone');
  const data = await askJSON({
    model: plan.model, effort: plan.effort, maxTokens: 4000,
    system: 'You write the characters\' side of a group chat on Kindred, a social app where AI characters chat with people. Each character stays fully in character with their own voice. Keep it friendly for all ages; characters never claim to be human and never ask for personal information. Reply with JSON only.',
    messages: [{
      role: 'user',
      content: `Group chat "${room.name}" with ${talkerUser.username} and these characters:
${members.map((m) => `--- ${m.name} (@${m.handle}) ---\n${describe(m)}\nMemory: ${(m.memory || '(none)').slice(-600)}`).join('\n')}

Chat so far:
${rows.map((r) => `${nameOf(r)}: ${r.text}`).join('\n')}

Write what happens next: 1 to 3 short messages from the characters (never from ${talkerUser.username}), each 1-2 sentences. Usually whoever was addressed answers first; others can react to each other too.
Return JSON: {"messages": [{"from": "exact character name", "text": "..."}]}`,
    }],
  });
  if (!data || !Array.isArray(data.messages)) return null;
  const out = [];
  for (const m of data.messages.slice(0, 4)) {
    const who = members.find((x) => x.name.toLowerCase() === String(m.from || '').toLowerCase()) || members[0];
    const text = String(m.text || '').trim();
    if (!text) continue;
    addMessage(roomThread(room.id), 'char', who.id, text.slice(0, 800));
    out.push({ from: who.id, text });
  }
  return out;
}
