// What each plan gets. These are the defaults; the admin panel can override the numbers.
import { getSetting } from './db.js';

export const DEFAULT_PLANS = {
  free: {
    name: 'Free',
    price: 'Free',
    model: 'claude-haiku-5-5',
    effort: 'low',
    modelLabel: 'Quick mind',
    maxChars: 5,
    msgsPerHour: 30,
    introsPerDay: 5,
  },
  plus: {
    name: 'Deep Thinker',
    price: 'One-time purchase',
    model: 'claude-sonnet-5-5',
    effort: 'low',
    modelLabel: 'Deep thinker',
    maxChars: 10,
    msgsPerHour: 60,
    introsPerDay: 15,
  },
  pro: {
    name: 'Deep Thinker+',
    price: 'Monthly',
    model: 'claude-sonnet-5-5',
    effort: 'medium',
    modelLabel: 'Deep thinker+',
    maxChars: 30,
    msgsPerHour: 150,
    introsPerDay: 40,
  },
};

// Only these fields can be changed from the admin panel.
export const EDITABLE_PLAN_FIELDS = ['name', 'price', 'maxChars', 'msgsPerHour', 'introsPerDay', 'effort'];
export const EFFORTS = ['low', 'medium', 'high'];

export function getPlans() {
  const over = getSetting('plans', {}) || {};
  const out = {};
  for (const [k, p] of Object.entries(DEFAULT_PLANS)) out[k] = { ...p, ...(over[k] || {}) };
  return out;
}

// US dollars per million tokens (Anthropic API list prices).
export const PRICES = {
  'claude-haiku-5-5': { in: 0.10, out: 0.50, cacheRead: 0.01, cacheWrite: 0.125 },
  'claude-sonnet-5-5': { in: 2.00, out: 10.00, cacheRead: 0.10, cacheWrite: 2.50 },
};

// Background life (posting, friend chats, comment replies) always runs on the cheap model.
export const LIFE_MODEL = { model: 'claude-haiku-5-5', effort: 'low' };

export const planOf = (user) => {
  const plans = getPlans();
  return plans[user?.tier] || plans.free;
};
