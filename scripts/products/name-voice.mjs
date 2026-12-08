// The free listen of the name voice (Task F1): the made-to-order message with an example name, made the same way the
// Worker makes a paid one (src/worker/personal.js messageText → src/worker/voice.js synthesize: the same models in the
// same order), then mono 64 kbps with a short fade-out like the other previews → public/img/products/solumi_name_voice-preview.mp3
// (2–12 s; checked here).
//   node scripts/products/name-voice.mjs                 ko "민지", birthday (the default)
//   node scripts/products/name-voice.mjs --lang en       en "Alex" · --lang ja "ゆい" · --occasion cheer|goodnight
//   node scripts/products/name-voice.mjs --measure       only measure the preview on disk, no API call
// Keys: ELEVENLABS_API_KEY / ELEVENLABS_VOICE_ID as scripts/voicepack.mjs reads them (environment, .dev.vars, .env,
// ../.env). Values are never printed; the script prints the text, its length (ElevenLabs bills characters) and the model.
// The untouched ElevenLabs file stays in assets-private/_raw/ (gitignored).
import { spawnSync } from 'node:child_process';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { durationS, loadKeys } from '../voicepack.mjs';
import { MESSAGES, PERSONAL_PRODUCT_ID, checkName, messageText } from '../../src/worker/personal.js';
import { synthesize } from '../../src/worker/voice.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const PREVIEW = join(ROOT, 'public/img/products', `${PERSONAL_PRODUCT_ID}-preview.mp3`);
export const RAW = join(ROOT, 'assets-private/_raw', `${PERSONAL_PRODUCT_ID}-preview-raw.mp3`);
export const EXAMPLE_NAMES = { ko: '민지', en: 'Alex', ja: 'ゆい' };
export const MIN_S = 2;
export const MAX_S = 12;

function bin(name) {
  for (const b of [name, `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`]) {
    if (spawnSync(b, ['-version'], { encoding: 'utf8' }).status === 0) return b;
  }
  throw new Error(`${name} not found`);
}

/** The raw file → the public preview: mono 64 kbps, 44.1 kHz, no tags, 0.4 s fade-out at the end. → seconds */
function buildPreview() {
  const d = durationS(RAW);
  const tmp = `${PREVIEW}.tmp.mp3`;
  mkdirSync(dirname(PREVIEW), { recursive: true });
  const r = spawnSync(bin('ffmpeg'), ['-y', '-v', 'error', '-i', RAW, '-map_metadata', '-1', '-ac', '1', '-ar', '44100', '-b:a', '64k',
    '-af', `afade=t=out:st=${Math.max(0, d - 0.4).toFixed(2)}:d=0.4`, tmp], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg preview failed: ${r.stderr.slice(0, 200)}`);
  renameSync(tmp, PREVIEW);
  return durationS(PREVIEW);
}

function checkLength(s) {
  if (!(s >= MIN_S && s <= MAX_S)) throw new Error(`preview is ${s.toFixed(2)} s; it must be ${MIN_S}–${MAX_S} s`);
  return s;
}

async function main() {
  const { values } = parseArgs({
    options: { lang: { type: 'string', default: 'ko' }, occasion: { type: 'string', default: 'birthday' }, measure: { type: 'boolean' }, env: { type: 'string' } },
  });
  if (values.measure) {
    console.log(`${PREVIEW.slice(ROOT.length)}: ${checkLength(durationS(PREVIEW)).toFixed(2)} s`);
    return;
  }
  const lang = values.lang;
  if (!MESSAGES[values.occasion]?.[lang]) throw new Error('--lang must be ko|en|ja, --occasion birthday|cheer|goodnight');
  const { name } = checkName(EXAMPLE_NAMES[lang]);
  const text = messageText(name, values.occasion, lang);
  console.log(`text (${[...text].length} characters): ${text}`);
  const { key, voice, from } = loadKeys(values.env);
  console.log(`keys from ${from === 'environment' ? 'the environment' : relative(ROOT, from)} (values not shown)`);
  const out = await synthesize(fetch, { key, voiceId: voice, text, lang, needAlignment: false, budgetMs: 60_000, log: 'preview' });
  if (!out) throw new Error('every voice model failed (see the lines above)');
  mkdirSync(dirname(RAW), { recursive: true });
  writeFileSync(RAW, Buffer.from(out.audioB64, 'base64'));
  console.log(`model ${out.model}: raw ${durationS(RAW).toFixed(2)} s → ${RAW.slice(ROOT.length)}`);
  console.log(`preview ${checkLength(buildPreview()).toFixed(2)} s → ${PREVIEW.slice(ROOT.length)}`);
}

// only when run as a script (test/personal.test.mjs imports the constants)
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => {
  console.error(`name-voice: ${e.message}`);
  process.exit(1);
});
