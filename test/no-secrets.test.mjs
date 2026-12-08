// Secrets must never reach the browser: no value from .dev.vars may appear in any file under public/ (assets + bundle).
// Skips a check when .dev.vars or public/app.js does not exist yet. Failure messages name the key and file, never the value.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// NO_SECRETS_ROOT lets the guard be checked against a scratch folder (a fake .dev.vars + public/).
const ROOT = process.env.NO_SECRETS_ROOT || fileURLToPath(new URL('..', import.meta.url));
const DEV_VARS = join(ROOT, '.dev.vars');
const PUBLIC = join(ROOT, 'public');
const BUNDLE = join(PUBLIC, 'app.js');
const MIN_LEN = 8; // shorter values (e.g. "devnet") are not secrets and would match by accident
const SECRET_NAMES = ['PLATFORM_SECRET', 'SESSION_SECRET', 'DEMO_BUYER_SECRET', 'DGRID_API_KEY', 'ELEVENLABS_API_KEY'];

/** → { vars: [{key, value}] checked, short: [key] skipped (non-empty but shorter than MIN_LEN) } or null. */
function readDevVars() {
  if (!existsSync(DEV_VARS)) return null;
  const vars = [];
  const short = [];
  for (const line of readFileSync(DEV_VARS, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (v.length >= MIN_LEN) vars.push({ key: m[1], value: v });
    else if (v.length > 0) short.push(m[1]);
  }
  return { vars, short };
}

/** Every file under dir. Follows symlinks (assets may be linked in) but visits each real folder once. */
function walk(dir, seen = new Set()) {
  const real = realpathSync(dir);
  if (seen.has(real)) return [];
  seen.add(real);
  const files = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    let st;
    try {
      st = statSync(p);
    } catch {
      continue; // broken symlink: nothing to read
    }
    if (st.isDirectory()) files.push(...walk(p, seen));
    else if (st.isFile()) files.push(p);
  }
  return files;
}

function assertClean(files, vars) {
  for (const f of files) {
    const buf = readFileSync(f);
    for (const { key, value } of vars) {
      assert.ok(!buf.includes(value), `${key} value found in ${relative(ROOT, f)}`);
    }
  }
}

const devVars = readDevVars();
const vars = devVars?.vars;

test('no .dev.vars value in any file under public/', {
  skip: !vars ? '.dev.vars not found' : !existsSync(PUBLIC) ? 'public/ not found' : false,
}, (t) => {
  // names only, never values
  if (devVars.short.length) t.diagnostic(`short values not checked: ${devVars.short.join(', ')}`);
  assertClean(walk(PUBLIC), vars);
});

test('no .dev.vars value in the browser bundle public/app.js', {
  skip: !vars ? '.dev.vars not found' : !existsSync(BUNDLE) ? 'public/app.js not built' : false,
}, () => {
  assertClean([BUNDLE], vars);
});

test('no secret variable names in public/ (web code must not wire secrets)', {
  skip: !existsSync(PUBLIC) ? 'public/ not found' : false,
}, () => {
  assertClean(walk(PUBLIC), SECRET_NAMES.map((n) => ({ key: `name ${n}`, value: n })));
});

// ── the guard checks itself ──
// Runs this file again in a child process against a scratch folder (fake .dev.vars + public/) and expects it to
// pass when clean and fail when a fake value is planted — without the value showing up in the output.
// The child has NO_SECRETS_ROOT set, so it skips this block (no recursion).
test('guard self-check: clean scratch passes, a planted fake value fails without printing it', {
  skip: process.env.NO_SECRETS_ROOT ? 'child run' : false,
}, () => {
  const dir = mkdtempSync(join(tmpdir(), 'solive-no-secrets-'));
  try {
    const fake = `fake-${randomBytes(12).toString('hex')}`; // random, not a real secret
    writeFileSync(join(dir, '.dev.vars'), `SESSION_SECRET="${fake}"\nCLUSTER=devnet\n`);
    mkdirSync(join(dir, 'public/img'), { recursive: true });
    writeFileSync(join(dir, 'public/index.html'), '<!doctype html><title>Solive</title>');
    writeFileSync(join(dir, 'public/app.js'), 'console.log("hi")');
    symlinkSync('..', join(dir, 'public/img/loop')); // a symlink loop must not hang the walk

    const env = { ...process.env, NO_SECRETS_ROOT: dir };
    delete env.NODE_TEST_CONTEXT; // let the child report on its own instead of to this runner
    const run = () => spawnSync(process.execPath, ['--test', '--test-reporter=tap', fileURLToPath(import.meta.url)], { env, encoding: 'utf8', timeout: 30000 });

    const clean = run();
    assert.equal(clean.error, undefined, 'child run finished (no hang)');
    assert.equal(clean.status, 0, 'clean scratch passes');
    assert.match(clean.stdout, /short values not checked: CLUSTER/);

    // value inside a binary file deep under public/
    writeFileSync(join(dir, 'public/img/x.bin'), Buffer.concat([Buffer.from([0, 255, 7]), Buffer.from(fake), Buffer.from([0])]));
    const inAsset = run();
    assert.notEqual(inAsset.status, 0, 'value in an asset fails');
    assert.match(inAsset.stdout, /SESSION_SECRET value found in public\/img\/x\.bin/);
    assert.ok(!`${inAsset.stdout}${inAsset.stderr}`.includes(fake), 'output must not contain the value');
    rmSync(join(dir, 'public/img/x.bin'));

    // value in the bundle
    writeFileSync(join(dir, 'public/app.js'), `const k=${JSON.stringify(fake)};`);
    const inBundle = run();
    assert.notEqual(inBundle.status, 0, 'value in the bundle fails');
    assert.match(inBundle.stdout, /SESSION_SECRET value found in public\/app\.js/);
    assert.ok(!`${inBundle.stdout}${inBundle.stderr}`.includes(fake), 'output must not contain the value');

    // a secret variable name wired into web code
    writeFileSync(join(dir, 'public/app.js'), 'fetch(env.DGRID_API_KEY)');
    const named = run();
    assert.notEqual(named.status, 0, 'secret name in public/ fails');
    assert.match(named.stdout, /name DGRID_API_KEY value found in public\/app\.js/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
