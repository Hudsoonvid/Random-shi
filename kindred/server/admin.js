// Small admin helper, run on this PC only.
//   npm run admin -- users                 list accounts
//   npm run admin -- tier <username> <free|plus|pro>   change someone's plan (e.g. gifts or refunds)
//   npm run admin -- spend                 today's AI spending
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
try { process.loadEnvFile(path.join(here, '.env')); } catch { /* none */ }
const { all, run, one } = await import('./db.js');
const { spentToday, dailyBudget } = await import('./limits.js');

const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'users') {
  console.table(all(`SELECT u.id, u.username, u.tier, (SELECT COUNT(*) FROM characters c WHERE c.owner_id=u.id) AS characters,
                     datetime(u.last_seen/1000,'unixepoch') AS last_seen FROM users u ORDER BY u.id`));
} else if (cmd === 'tier' && a && ['free', 'plus', 'pro'].includes(b)) {
  const u = one('SELECT id FROM users WHERE username=?', a);
  if (!u) { console.log('No such user'); process.exit(1); }
  run('UPDATE users SET tier=?, bought_plus=CASE WHEN ?=\'free\' THEN 0 ELSE bought_plus END WHERE id=?', b, b, u.id);
  console.log(`${a} is now on ${b}`);
} else if (cmd === 'spend') {
  const s = spentToday();
  console.log(`Today: $${s.usd.toFixed(4)} over ${s.calls} calls (daily cap $${dailyBudget()})`);
} else {
  console.log('Usage: npm run admin -- users | tier <username> <free|plus|pro> | spend');
}
