// Catalog rules shared by the Worker (orders, studio) and the browser (wizard).

/** The platform row is fixed at 5% on every product. */
export const PLATFORM_BPS = 500;

/** The one creator row that receives the platform share (its wallet = the platform address). Seed id. */
export const PLATFORM_CREATOR_ID = 'cr_platform';

/** Product kinds. voice_pack / wallpaper / collection are Solumi's; image_set is what the wizard sells. */
export const KINDS = ['voice_pack', 'wallpaper', 'collection', 'image_set'];

/**
 * Check a product's revenue split. Returns null when valid, otherwise a short error code
 * (stable, so screens can translate it):
 *   'splits_empty' · 'creator_missing' · 'role_missing' · 'bps_invalid' (not an integer 1..10000)
 *   'creator_duplicate' · 'platform_creator' (role 'platform' ⇔ creatorId PLATFORM_CREATOR_ID)
 *   'platform_missing' · 'platform_duplicate' · 'platform_bps' (must be 500)
 *   'bps_sum' (must add up to 10000)
 * The platform row is matched by creator id as well as role, so a client cannot label its own creator row
 * "platform" and take the platform's 5%.
 * @param {{creatorId: string, role: string, bps: number}[]} rows
 * @returns {string|null}
 */
export function validateSplits(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return 'splits_empty';
  const seen = new Set();
  let platformRows = 0;
  let sum = 0;
  for (const r of rows) {
    if (typeof r?.creatorId !== 'string' || !r.creatorId.trim()) return 'creator_missing';
    if (typeof r.role !== 'string' || !r.role.trim()) return 'role_missing';
    if (!Number.isInteger(r.bps) || r.bps < 1 || r.bps > 10000) return 'bps_invalid';
    if (seen.has(r.creatorId)) return 'creator_duplicate';
    seen.add(r.creatorId);
    if ((r.role === 'platform') !== (r.creatorId === PLATFORM_CREATOR_ID)) return 'platform_creator';
    if (r.role === 'platform') {
      platformRows += 1;
      if (r.bps !== PLATFORM_BPS) return 'platform_bps';
    }
    sum += r.bps;
  }
  if (platformRows === 0) return 'platform_missing';
  if (platformRows > 1) return 'platform_duplicate';
  if (sum !== 10000) return 'bps_sum';
  return null;
}
