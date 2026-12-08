// Every call to Claude goes through here, so limits and spending are always counted.
import Anthropic from '@anthropic-ai/sdk';
import { PRICES } from './plans.js';
import { checkGlobal, recordSpend, LimitError } from './limits.js';

let client = null;
export const keyConfigured = () => Boolean(process.env.ANTHROPIC_API_KEY);
function getClient() {
  if (!keyConfigured()) throw new LimitError('nokey', 'The site owner has not added an API key yet.', 503);
  client ??= new Anthropic(); // reads ANTHROPIC_API_KEY from the environment
  return client;
}

// Sliding pause after the API itself says "slow down" or our credits run out.
let pausedUntil = 0;

function costOf(model, usage) {
  const p = PRICES[model] || PRICES['claude-sonnet-5-5'];
  const u = usage || {};
  return ((u.input_tokens || 0) * p.in
    + (u.output_tokens || 0) * p.out
    + (u.cache_read_input_tokens || 0) * p.cacheRead
    + (u.cache_creation_input_tokens || 0) * p.cacheWrite) / 1e6;
}

/**
 * Ask Claude. Returns the reply text.
 * opts: { model, effort, system, messages, maxTokens, background }
 */
export async function ask({ model, effort, system, messages, maxTokens = 4000, background = false }) {
  if (Date.now() < pausedUntil) {
    throw new LimitError('api', 'The AI is taking a short break (rate limit reached). Try again in a few minutes.', 503);
  }
  checkGlobal({ background });
  const c = getClient();
  const body = {
    model,
    max_tokens: maxTokens,
    output_config: { effort },
    system,
    messages,
  };
  let res;
  try {
    if (model.startsWith('claude-sonnet')) {
      // If Sonnet declines a message, the API retries it on a suitable model inside the same call.
      res = await c.beta.messages.create({ ...body, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' });
    } else {
      res = await c.messages.create(body);
    }
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) {
      pausedUntil = Date.now() + 2 * 60_000;
      throw new LimitError('api', 'The AI is taking a short break (rate limit reached). Try again in a few minutes.', 503);
    }
    if (err instanceof Anthropic.AuthenticationError) {
      throw new LimitError('nokey', 'The API key on the server is not working.', 503);
    }
    if (err instanceof Anthropic.APIError && /credit|billing/i.test(err.message)) {
      pausedUntil = Date.now() + 10 * 60_000;
      throw new LimitError('budget', 'The site is out of AI credits for now.', 503);
    }
    if (err instanceof Anthropic.APIError) {
      console.error(`Claude API error ${err.status}:`, err.message);
      throw new LimitError('api', 'The AI had a problem answering. Try again.', 502);
    }
    throw err;
  }
  recordSpend(costOf(res.model || model, res.usage));
  if (res.stop_reason === 'refusal') return null;
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  return text || null;
}

// Ask for JSON and parse it leniently.
export async function askJSON(opts) {
  const text = await ask(opts);
  if (!text) return null;
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return null; }
}
