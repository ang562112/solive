// Daily caps in D1 table `usage (day, k, n)` — same table as the HSK demo (tap-lounge-hsk/site/src/chat.js countMessage).
// The caller picks the day's time zone: kstDay() for the faucet (Korean users' "today"), utcDay() otherwise.
//   const r = await countDaily(db, { day: kstDay(now), key: `faucet:${wallet}`, limit: 1, siteKey: 'faucet:all', siteLimit: 500 });
//   r → { ok: true, n, site } | { ok: false, reason: 'visitor' | 'site', n, site }
//   await undoDaily(db, r)          gives the counts back (e.g. the faucet transaction was refused)
// The visitor/key is counted first, and a key already over its cap never raises the site counter, so one client
// cannot use up the whole day for everyone (it adds at most `limit` to the site counter).

const KST_OFFSET_MS = 9 * 3600 * 1000;
const DAY_MS = 86_400_000;

/** 'YYYY-MM-DD' in Korea time (UTC+9, no daylight saving). */
export function kstDay(now = Date.now()) {
  return new Date(now + KST_OFFSET_MS).toISOString().slice(0, 10);
}

/** 'YYYY-MM-DD' in UTC. */
export function utcDay(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

/** Unix ms of 00:00 KST of the day `now` falls in. */
export function kstDayStart(now = Date.now()) {
  return Math.floor((now + KST_OFFSET_MS) / DAY_MS) * DAY_MS - KST_OFFSET_MS;
}

const UP = 'INSERT INTO usage (day, k, n) VALUES (?1, ?2, 1) ON CONFLICT (day, k) DO UPDATE SET n = n + 1 RETURNING n';
const DOWN = 'UPDATE usage SET n = MAX(n - 1, 0) WHERE day = ?1 AND k = ?2';

/** +1 for (day, key) → the new count. */
export async function bump(db, day, key) {
  const { results } = await db.prepare(UP).bind(day, key).all();
  return Number(results?.[0]?.n ?? 0);
}

/** −1 for (day, key), never below 0. */
export async function unbump(db, day, key) {
  await db.prepare(DOWN).bind(day, key).run();
}

export async function readCount(db, day, key) {
  const n = await db.prepare('SELECT n FROM usage WHERE day = ?1 AND k = ?2').bind(day, key).first('n');
  return Number(n ?? 0);
}

/**
 * Count one use of `key` (cap `limit`) and, if given, of `siteKey` (cap `siteLimit`) for `day`.
 * A refused use is not left counted: over the key cap → only the key counter moved (it is already over);
 * over the site cap → the key counter is given back, so the key keeps its turn for when the site has room.
 */
export async function countDaily(db, { day, key, limit, siteKey = null, siteLimit = Infinity }) {
  const n = await bump(db, day, key);
  if (n > limit) {
    await unbump(db, day, key);
    return { ok: false, reason: 'visitor', n: n - 1, site: null, day, key, siteKey: null };
  }
  let site = null;
  if (siteKey) {
    site = await bump(db, day, siteKey);
    if (site > siteLimit) {
      await unbump(db, day, siteKey);
      await unbump(db, day, key);
      return { ok: false, reason: 'site', n: n - 1, site: site - 1, day, key, siteKey: null };
    }
  }
  if (Math.random() < 0.02) await pruneUsage(db, day).catch(() => {});
  return { ok: true, n, site, day, key, siteKey };
}

/** Give back what a successful countDaily counted. */
export async function undoDaily(db, counted) {
  if (!counted?.ok) return;
  await unbump(db, counted.day, counted.key);
  if (counted.siteKey) await unbump(db, counted.day, counted.siteKey);
}

/** Drop rows older than a week before `day` (kept a little for the studio / debugging). */
export async function pruneUsage(db, day) {
  const cutoff = new Date(Date.parse(`${day}T00:00:00Z`) - 7 * DAY_MS).toISOString().slice(0, 10);
  await db.prepare('DELETE FROM usage WHERE day < ?1').bind(cutoff).run();
}

// ---- visitors (chat / voice, Task 5) — copied from tap-lounge-hsk/site/src/chat.js ---------------------------------

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** One visitor = one IPv4 address or one IPv6 /64 (a single machine can rotate through a whole /64). */
export function visitorNet(ip) {
  const s = String(ip || 'unknown').trim().toLowerCase();
  if (!s.includes(':')) return s;
  const [head, tail = ''] = s.split('::');
  const groups = head.split(':').filter(Boolean);
  if (s.includes('::')) {
    const rest = tail.split(':').filter(Boolean);
    while (groups.length + rest.length < 8) groups.push('0');
    groups.push(...rest);
  }
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

/** Per-day visitor key: the IP is never stored, only a salted hash that also changes every day. */
export async function visitorKey(ip, { day, salt = '' }) {
  return `v:${(await sha256Hex(`${day}|${salt}|${visitorNet(ip)}`)).slice(0, 24)}`;
}
