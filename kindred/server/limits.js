// Rate limits and the daily spending cap, so a crowd can't drain the API credits.
// Values come from the admin panel's settings, then .env, then these defaults.
import { one, run, getSetting } from './db.js';

const envNum = (k, d) => (process.env[k] === undefined || process.env[k] === '' ? d : Number(process.env[k]));

export const SETTING_DEFAULTS = {
  dailyBudgetUsd: () => envNum('DAILY_BUDGET_USD', 1),
  globalCallsPerMin: () => envNum('GLOBAL_CALLS_PER_MIN', 40),
  lifeIntervalMin: () => envNum('LIFE_INTERVAL_MIN', 10),
  lifeBatch: () => envNum('LIFE_BATCH', 3),
  signupsOpen: () => true,
};
export const setting = (key) => getSetting(key, SETTING_DEFAULTS[key]());

const today = () => new Date().toISOString().slice(0, 10);

export function spentToday() {
  return one('SELECT usd, calls FROM spend WHERE day=?', today()) || { usd: 0, calls: 0 };
}

export function recordSpend(usd) {
  run(`INSERT INTO spend (day, usd, calls) VALUES (?, ?, 1)
       ON CONFLICT(day) DO UPDATE SET usd = usd + excluded.usd, calls = calls + 1`, today(), usd);
}

export const dailyBudget = () => Number(setting('dailyBudgetUsd'));

// Sliding windows kept in memory (they reset if the server restarts, which is fine).
const windows = new Map();
function hit(key, limit, ms) {
  const t = Date.now();
  const arr = (windows.get(key) || []).filter((x) => t - x < ms);
  if (arr.length >= limit) { windows.set(key, arr); return false; }
  arr.push(t);
  windows.set(key, arr);
  return true;
}
function count(key, ms) {
  const t = Date.now();
  return (windows.get(key) || []).filter((x) => t - x < ms).length;
}

export class LimitError extends Error {
  constructor(code, message, status = 429) { super(message); this.code = code; this.status = status; }
}

// Called before every AI call.
export function checkGlobal({ background = false } = {}) {
  if (spentToday().usd >= dailyBudget()) {
    throw new LimitError('budget', "Today's AI limit for the whole site has been reached. Characters will wake up again tomorrow.", 503);
  }
  const perMin = Number(setting('globalCallsPerMin'));
  // Background life only uses half the per-minute room, so it never crowds out people chatting.
  if (background && count('global', 60_000) >= Math.floor(perMin / 2)) {
    throw new LimitError('busy', 'Busy', 503);
  }
  if (!hit('global', perMin, 60_000)) {
    throw new LimitError('busy', 'Lots of people are chatting right now. Try again in a minute.', 503);
  }
}

export function checkUser(user, plan, kind = 'msg') {
  if (kind === 'msg' && !hit(`u:${user.id}:msg`, plan.msgsPerHour, 3_600_000)) {
    throw new LimitError('user', `You've used your ${plan.msgsPerHour} messages for this hour on the ${plan.name} plan.`);
  }
  if (kind === 'intro' && !hit(`u:${user.id}:intro`, plan.introsPerDay, 86_400_000)) {
    throw new LimitError('user', `You've used your ${plan.introsPerDay} introductions for today on the ${plan.name} plan.`);
  }
}

// Brute-force guard for logins and signups, per IP.
export function checkAuthAttempt(ip) {
  if (!hit(`auth:${ip}`, 20, 600_000)) throw new LimitError('auth', 'Too many tries. Wait a few minutes.');
}
