// Upload the paid product originals to the FILES KV namespace as files/<productId>/<name>.
// The list comes from seed/solumi.json (files_json of every product); the bytes come from assets-private/<productId>/<name>.
// Every file is checked before anything is uploaded — one missing file and nothing is sent.
//
//   node scripts/put-files.mjs --local                         local dev state (.wrangler/state-4400, the `wrangler dev --port 4400` store)
//   node scripts/put-files.mjs --local --persist-to .wrangler/state-4401   another local dev port's store
//   node scripts/put-files.mjs --remote                        the deployed namespace (Task 13 only, after wrangler.toml has the KV id)
//   add --dry-run to print the plan without running wrangler
//
// Each value carries metadata {"contentType": "..."} so the download route can send the right type.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const DEFAULT_PERSIST = '.wrangler/state-4400';
export const KV_BINDING = 'FILES';
export const KV_MAX_BYTES = 25 * 1024 * 1024; // Workers KV value limit
const TYPES = { '.mp3': 'audio/mpeg', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png' };
const SAFE = /^[a-z0-9][a-z0-9._-]*$/;

/** seed → [{ productId, name, key: 'files/<productId>/<name>', path: '<root>/assets-private/<productId>/<name>', contentType }] */
export function planUploads(seed, root = ROOT) {
  const out = [];
  for (const p of seed.products) {
    const names = Array.isArray(p.files_json) ? p.files_json : JSON.parse(p.files_json);
    for (const name of names) {
      if (!SAFE.test(p.id) || !SAFE.test(name)) throw new Error(`unsafe product id or file name: ${p.id}/${name}`);
      const contentType = TYPES[extname(name).toLowerCase()];
      if (!contentType) throw new Error(`no content type for ${name}`);
      out.push({ productId: p.id, name, key: `files/${p.id}/${name}`, path: join(root, 'assets-private', p.id, name), contentType });
    }
  }
  return out;
}

/** Arguments after `npx` for one `wrangler kv key put`. mode: 'local' | 'remote'. */
export function kvPutArgs(u, { mode, persistTo = DEFAULT_PERSIST } = {}) {
  const base = ['wrangler', 'kv', 'key', 'put', '--binding', KV_BINDING];
  const tail = [u.key, '--path', u.path, '--metadata', JSON.stringify({ contentType: u.contentType })];
  if (mode === 'local') return [...base, '--local', '--persist-to', persistTo, ...tail];
  if (mode === 'remote') return [...base, '--remote', ...tail];
  throw new Error(`mode must be local or remote, got ${mode}`);
}

/** → list of problems (missing, empty, too big) — empty when every file is ready. */
export function checkFiles(plan) {
  const problems = [];
  for (const u of plan) {
    if (!existsSync(u.path)) { problems.push(`missing ${relative(ROOT, u.path)}`); continue; }
    const size = statSync(u.path).size;
    if (size === 0) problems.push(`empty ${relative(ROOT, u.path)}`);
    if (size > KV_MAX_BYTES) problems.push(`over 25 MiB ${relative(ROOT, u.path)}`);
  }
  return problems;
}

function main(argv) {
  const local = argv.includes('--local');
  const remote = argv.includes('--remote');
  if (local === remote) {
    console.error('usage: node scripts/put-files.mjs --local [--persist-to <dir>] | --remote   [--dry-run]');
    process.exit(2);
  }
  const persistTo = argv.includes('--persist-to') ? argv[argv.indexOf('--persist-to') + 1] : DEFAULT_PERSIST;
  const dry = argv.includes('--dry-run');
  const seed = JSON.parse(readFileSync(join(ROOT, 'seed/solumi.json'), 'utf8'));
  const plan = planUploads(seed);
  const problems = checkFiles(plan);
  if (problems.length) {
    console.error(`not uploading anything:\n  ${problems.join('\n  ')}`);
    process.exit(1);
  }
  const mode = local ? 'local' : 'remote';
  console.log(`${plan.length} files → KV ${KV_BINDING} (${mode}${local ? `, ${persistTo}` : ''})${dry ? ' [dry run]' : ''}`);
  for (const u of plan) {
    const args = kvPutArgs(u, { mode, persistTo });
    const kb = Math.round(statSync(u.path).size / 1024);
    if (dry) { console.log(`  npx ${args.map((a) => (/[\s{}"]/.test(a) ? `'${a}'` : a)).join(' ')}`); continue; }
    const r = spawnSync('npx', args, { cwd: ROOT, encoding: 'utf8' });
    if (r.status !== 0) {
      console.error(`  FAIL ${u.key}\n${(r.stderr || r.stdout).trim().split('\n').slice(-6).join('\n')}`);
      process.exit(1);
    }
    console.log(`  ok ${u.key} (${kb} KB, ${u.contentType})`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
