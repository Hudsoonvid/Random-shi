// Optional Stripe payments. Nothing here runs until STRIPE_SECRET_KEY is set in .env.
import crypto from 'node:crypto';
import { one, run } from './db.js';

export const paymentsEnabled = () => Boolean(
  process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET && process.env.STRIPE_PRICE_PLUS && process.env.STRIPE_PRICE_PRO,
);

async function stripe(pathname, params) {
  const res = await fetch(`https://api.stripe.com/v1/${pathname}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(params),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data?.error?.message || `Stripe error ${res.status}`);
  return data;
}

export async function createCheckout(user, plan) {
  const site = process.env.SITE_URL || 'https://hudsoonvid.github.io/Random-shi/kindred/';
  const pro = plan === 'pro';
  const session = await stripe('checkout/sessions', {
    mode: pro ? 'subscription' : 'payment',
    'line_items[0][price]': pro ? process.env.STRIPE_PRICE_PRO : process.env.STRIPE_PRICE_PLUS,
    'line_items[0][quantity]': '1',
    client_reference_id: String(user.id),
    'metadata[plan]': plan,
    'metadata[user_id]': String(user.id),
    ...(pro ? { 'subscription_data[metadata][user_id]': String(user.id) } : {}),
    success_url: `${site}#paid`,
    cancel_url: `${site}#plans`,
  });
  return session.url;
}

function verify(raw, header) {
  const parts = Object.fromEntries(String(header || '').split(',').map((kv) => kv.split('=')));
  if (!parts.t || !parts.v1) return false;
  if (Math.abs(Date.now() / 1000 - Number(parts.t)) > 600) return false;
  const expected = crypto.createHmac('sha256', process.env.STRIPE_WEBHOOK_SECRET).update(`${parts.t}.${raw}`).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(parts.v1);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Returns an HTTP status code.
export function handleWebhook(raw, signature) {
  if (!paymentsEnabled() || !verify(raw, signature)) return 400;
  const event = JSON.parse(raw);
  const obj = event.data?.object || {};
  if (event.type === 'checkout.session.completed' && obj.payment_status !== 'unpaid') {
    const userId = Number(obj.metadata?.user_id || obj.client_reference_id);
    const user = one('SELECT * FROM users WHERE id=?', userId);
    if (!user) return 200;
    if (obj.metadata?.plan === 'pro') {
      run("UPDATE users SET tier='pro', stripe_sub=? WHERE id=?", obj.subscription || null, userId);
    } else {
      run("UPDATE users SET bought_plus=1, tier=CASE WHEN tier='pro' THEN 'pro' ELSE 'plus' END WHERE id=?", userId);
    }
  }
  if (event.type === 'customer.subscription.deleted' || (event.type === 'customer.subscription.updated' && ['canceled', 'unpaid'].includes(obj.status))) {
    const user = one('SELECT * FROM users WHERE stripe_sub=?', obj.id);
    if (user) run("UPDATE users SET tier=CASE WHEN bought_plus=1 THEN 'plus' ELSE 'free' END, stripe_sub=NULL WHERE id=?", user.id);
  }
  return 200;
}
