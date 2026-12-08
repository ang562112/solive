// Solumi's voice packs, made with ElevenLabs into assets-private/<productId>/, then measured (each line must be
// 3–12 s) and one free preview per pack is cut into public/img/products/<productId>-preview.mp3.
//   solumi_winter_voice    (Task 7)  winter greeting · cheer-up · good-night, ko·en·ja × 2 = 6 lines
//   solumi_morning_voice   (Task G)  wake-up call · cheer for the day,       ko·en·ja × 2 = 6 lines
//   solumi_birthday_voice  (Task G)  birthday wish,                          ko·en·ja × 1 = 3 lines
//
//   node scripts/voicepack.mjs                          every pack: make the missing lines, measure all, rebuild the previews
//   node scripts/voicepack.mjs --pack solumi_morning_voice   one pack only
//   node scripts/voicepack.mjs --force                  remake every line (spends ElevenLabs characters again)
//   node scripts/voicepack.mjs --pack <id> --force --only ko-2   remake one line of one pack
//   node scripts/voicepack.mjs --measure                only measure, no API call
//
// Keys: ELEVENLABS_API_KEY and ELEVENLABS_VOICE_ID (Solumi's voice) from the environment, else from the first of
// solive/.dev.vars, solive/.env, ../.env (SSNS) that has them, or --env <file>. Values are never printed.
// Model: eleven_v3 (stability 0.5 = "Natural"); if v3 refuses, eleven_multilingual_v2.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const PRODUCT_ID = 'solumi_winter_voice';
export const OUT_DIR = join(ROOT, 'assets-private', PRODUCT_ID);
export const PREVIEW = join(ROOT, 'public/img/products', `${PRODUCT_ID}-preview.mp3`);
export const PREVIEW_FROM = 'ko-1.mp3'; // the free listen = the Korean winter greeting, mono 64 kbps with a short fade-out
export const MIN_S = 3;
export const MAX_S = 12;
export const MODELS = ['eleven_v3', 'eleven_multilingual_v2'];

// Solumi's way of talking (seed speech_style): short and soft — 해요체, warm light English, gentle です・ます.
// Winter topics: greeting ko-1·en-2, cheer-up en-1·ja-1, good-night ko-2·ja-2. Order = seed files_json order.
export const LINES = [
  { file: 'ko-1.mp3', lang: 'ko', topic: 'greeting', text: '안녕하세요, 솔루미예요. 오늘 밤엔 창밖에 작은 별이 눈처럼 내려요. 따뜻하게 입고 왔어요?' },
  { file: 'ko-2.mp3', lang: 'ko', topic: 'goodnight', text: '오늘 하루도 수고 많았어요. 밖은 추워도 이불 속은 따뜻하죠? 좋은 꿈 꾸고, 잘 자요.' },
  { file: 'en-1.mp3', lang: 'en', topic: 'cheer', text: "Was today a cold one? Come warm up by the window with me for a bit. I'm cheering for you, really." },
  { file: 'en-2.mp3', lang: 'en', topic: 'greeting', text: "Hi there, Solumi here! Look outside, the stars are falling like snow tonight. Stay warm, okay?" },
  { file: 'ja-1.mp3', lang: 'ja', topic: 'cheer', text: '寒い中、今日もがんばりましたね。少しだけ、ここで休んでいってください。ちゃんと応援していますよ。' },
  { file: 'ja-2.mp3', lang: 'ja', topic: 'goodnight', text: '今日もおつかれさまでした。窓の外では、小さな星が雪みたいに降っています。あったかくして、おやすみなさい。' },
];

// Morning Call: -1 = wake-up, -2 = cheer for the day ahead.
export const MORNING_LINES = [
  { file: 'ko-1.mp3', lang: 'ko', topic: 'wake-up', text: '좋은 아침이에요, 솔루미예요. 일어날 시간이에요! 창밖에 아직 별 하나가 남아 있어요.' },
  { file: 'ko-2.mp3', lang: 'ko', topic: 'cheer', text: '오늘도 바쁜 하루죠? 너무 서두르지 말고, 물 한 잔 마시고 천천히 가요. 잘 다녀와요!' },
  { file: 'en-1.mp3', lang: 'en', topic: 'wake-up', text: "Good morning, it's Solumi! Time to get up. There's still one little star left outside your window." },
  { file: 'en-2.mp3', lang: 'en', topic: 'cheer', text: "Big day today? Take it one step at a time, and don't skip breakfast. See you tonight!" },
  { file: 'ja-1.mp3', lang: 'ja', topic: 'wake-up', text: 'おはようございます、ソルミです。そろそろ起きる時間ですよ。窓の外に、まだ星がひとつ残っています。' },
  { file: 'ja-2.mp3', lang: 'ja', topic: 'cheer', text: '今日も忙しい一日ですね。あわてずに、お水を一杯飲んでから出かけてください。いってらっしゃい！' },
];

// Birthday: one wish per language.
export const BIRTHDAY_LINES = [
  { file: 'ko-1.mp3', lang: 'ko', topic: 'birthday', text: '생일 축하해요! 오늘 밤 부티크에서 제일 밝은 별은 당신 거예요. 태어나 줘서 고마워요.' },
  { file: 'en-1.mp3', lang: 'en', topic: 'birthday', text: "Happy birthday! Tonight, the brightest star in my boutique is yours. I'm so glad you were born." },
  { file: 'ja-1.mp3', lang: 'ja', topic: 'birthday', text: 'お誕生日おめでとうございます！今夜いちばん明るい星は、あなたのものです。生まれてきてくれて、ありがとう。' },
];

/**
 * Every pack: product id → its lines (order = seed files_json) and the line its free preview is cut from.
 * Morning: ko-2 — ko-1 says the name; its first take was heard two different ways by two speech-to-text engines
 * ("솔룸이"/"썰룸이 … 청각계에") and was remade (scripts/products/README.md), but the public sample stays on the line that
 * does not hang on how the name sounds. Birthday: only 3 lines, so the free listen stops at the first
 * pause after 2.5 s ("생일 축하해요! 오늘 밤 부티크에서…") instead of giving the whole Korean wish away.
 */
export const PACKS = [
  { id: PRODUCT_ID, lines: LINES, previewFrom: PREVIEW_FROM },
  { id: 'solumi_morning_voice', lines: MORNING_LINES, previewFrom: 'ko-2.mp3' },
  { id: 'solumi_birthday_voice', lines: BIRTHDAY_LINES, previewFrom: 'ko-1.mp3', previewCutAfter: 2.5 },
].map((p) => ({
  ...p,
  outDir: join(ROOT, 'assets-private', p.id),
  preview: join(ROOT, 'public/img/products', `${p.id}-preview.mp3`),
}));

function parseEnvFile(file) {
  const out = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/** → { key, voice, from } — `from` names where they came from (never the values). */
export function loadKeys(envFile) {
  if (process.env.ELEVENLABS_API_KEY && process.env.ELEVENLABS_VOICE_ID) {
    return { key: process.env.ELEVENLABS_API_KEY, voice: process.env.ELEVENLABS_VOICE_ID, from: 'environment' };
  }
  const candidates = envFile ? [envFile] : [join(ROOT, '.dev.vars'), join(ROOT, '.env'), join(ROOT, '..', '.env')];
  for (const f of candidates) {
    if (!existsSync(f)) continue;
    const e = parseEnvFile(f);
    if (e.ELEVENLABS_API_KEY && e.ELEVENLABS_VOICE_ID) return { key: e.ELEVENLABS_API_KEY, voice: e.ELEVENLABS_VOICE_ID, from: f };
  }
  throw new Error('ELEVENLABS_API_KEY / ELEVENLABS_VOICE_ID not found (environment, .dev.vars, .env, ../.env)');
}

function bin(name) {
  for (const b of [name, `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`]) {
    if (spawnSync(b, ['-version'], { encoding: 'utf8' }).status === 0) return b;
  }
  throw new Error(`${name} not found`);
}

export function durationS(file) {
  const r = spawnSync(bin('ffprobe'), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffprobe failed on ${relative(ROOT, file)}`);
  return Number(r.stdout.trim());
}

/** One ElevenLabs call → MP3 bytes. Returns { buf } or { status, reason } (reason never contains a key). */
async function tts({ key, voice }, line, model, withLang) {
  const body = { text: line.text, model_id: model, voice_settings: { stability: 0.5, similarity_boost: 0.75 } };
  if (withLang) body.language_code = line.lang;
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'audio/mpeg' },
    body: JSON.stringify(body),
  });
  if (res.ok) return { buf: Buffer.from(await res.arrayBuffer()) };
  let reason = '';
  try {
    const j = await res.json();
    reason = String(j?.detail?.status || j?.detail?.code || j?.detail?.message || j?.detail || '').slice(0, 120);
  } catch { /* not json */ }
  return { status: res.status, reason };
}

/** Try v3 with language_code, v3 without, then multilingual_v2 without. Auth/quota errors stop at once. */
async function makeLine(keys, line) {
  const tries = [[MODELS[0], true], [MODELS[0], false], [MODELS[1], false]];
  const errors = [];
  for (const [model, withLang] of tries) {
    const r = await tts(keys, line, model, withLang);
    if (r.buf) return { buf: r.buf, model, withLang };
    errors.push(`${model}${withLang ? '+lang' : ''} → ${r.status} ${r.reason}`);
    if (r.status === 401 || r.status === 402 || r.status === 429) break;
  }
  throw new Error(`${line.file}: ${errors.join(' · ')}`);
}

function writeAtomic(file, buf) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, buf);
  renameSync(tmp, file);
}

/**
 * The first pause (≥ 0.15 s under -35 dB) that starts at or after `afterS` seconds → { start, end }, or null.
 * Read from ffmpeg silencedetect, so a remade line (--force) still gets cut between words, not inside one.
 */
export function firstPauseAfter(file, afterS) {
  const r = spawnSync(bin('ffmpeg'), ['-hide_banner', '-nostats', '-i', file, '-af', 'silencedetect=n=-35dB:d=0.15', '-f', 'null', '-'],
    { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg silencedetect failed on ${relative(ROOT, file)}`);
  const starts = [...r.stderr.matchAll(/silence_start: ([\d.]+)/g)].map((m) => Number(m[1]));
  const ends = [...r.stderr.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]));
  const i = starts.findIndex((s) => s >= afterS);
  return i < 0 ? null : { start: starts[i], end: ends[i] ?? starts[i] + 0.15 };
}

/**
 * The free listen of one pack (default: the winter pack): its preview line, mono 64 kbps, 0.4 s fade-out.
 * With `previewCutAfter`, only the part up to the first pause after that many seconds (0.2 s fade into the pause);
 * if the line has no such pause, the whole line.
 */
export function buildPreview(pack = PACKS[0]) {
  const src = join(pack.outDir, pack.previewFrom);
  const out = pack.preview;
  const d = durationS(src);
  let end = d;
  let fadeLen = 0.4;
  if (pack.previewCutAfter) {
    const pause = firstPauseAfter(src, pack.previewCutAfter);
    if (pause && pause.start < d - 1) {
      end = Math.min(pause.end, pause.start + 0.2);
      fadeLen = 0.2;
    }
  }
  const fade = Math.max(0, end - fadeLen).toFixed(2);
  mkdirSync(dirname(out), { recursive: true });
  const tmp = `${out}.tmp.mp3`;
  const r = spawnSync(bin('ffmpeg'), ['-y', '-v', 'error', '-i', src, '-map_metadata', '-1', '-ac', '1', '-ar', '44100', '-b:a', '64k',
    ...(end < d ? ['-t', end.toFixed(2)] : []),
    '-af', `afade=t=out:st=${fade}:d=${fadeLen}`, tmp], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg preview failed: ${r.stderr.slice(0, 200)}`);
  renameSync(tmp, out);
  return durationS(out);
}

async function main(argv) {
  const force = argv.includes('--force');
  const measureOnly = argv.includes('--measure');
  const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : null;
  const packId = argv.includes('--pack') ? argv[argv.indexOf('--pack') + 1] : null;
  const envFile = argv.includes('--env') ? argv[argv.indexOf('--env') + 1] : null;
  const packs = PACKS.filter((p) => !packId || p.id === packId);
  if (!packs.length) throw new Error(`no pack ${packId} (have: ${PACKS.map((p) => p.id).join(', ')})`);
  if (only && !packId && force) throw new Error('--only with --force needs --pack <id> (line names repeat across packs)');

  const todo = packs.flatMap((pack) => pack.lines
    .filter((l) => (!only || l.file === `${only}.mp3` || l.file === only) && (force || !existsSync(join(pack.outDir, l.file))))
    .map((line) => ({ pack, line })));

  if (!measureOnly && todo.length) {
    const keys = loadKeys(envFile);
    console.log(`keys from ${keys.from === 'environment' ? 'environment' : relative(ROOT, keys.from) || keys.from} (values not shown)`);
    let chars = 0;
    for (const { pack, line } of todo) {
      const { buf, model, withLang } = await makeLine(keys, line);
      writeAtomic(join(pack.outDir, line.file), buf);
      chars += [...line.text].length;
      console.log(`made ${pack.id}/${line.file} with ${model}${withLang ? ` (language_code=${line.lang})` : ''} — ${buf.length} bytes`);
    }
    console.log(`ElevenLabs characters sent this run: ${chars}`);
  }

  let bad = 0;
  for (const pack of packs) {
    console.log(`\n${pack.id}\nfile       lang  topic      chars  seconds`);
    for (const l of pack.lines) {
      const f = join(pack.outDir, l.file);
      if (!existsSync(f)) { console.log(`${l.file.padEnd(10)} missing`); bad++; continue; }
      const s = durationS(f);
      const ok = s >= MIN_S && s <= MAX_S;
      if (!ok) bad++;
      console.log(`${l.file.padEnd(10)} ${l.lang.padEnd(5)} ${l.topic.padEnd(10)} ${String([...l.text].length).padStart(5)}  ${s.toFixed(2).padStart(7)}${ok ? '' : `  OUT OF RANGE (${MIN_S}–${MAX_S} s)`}`);
    }
    if (existsSync(join(pack.outDir, pack.previewFrom))) {
      const ps = buildPreview(pack);
      console.log(`preview ${relative(ROOT, pack.preview)} ← ${pack.previewFrom}${pack.previewCutAfter ? ` up to the first pause after ${pack.previewCutAfter} s` : ''} (mono 64 kbps, fade-out) — ${ps.toFixed(2)} s`);
    }
    for (const l of pack.lines) rmSync(join(pack.outDir, `${l.file}.tmp`), { force: true });
  }
  if (bad) {
    console.error(`\n${bad} line(s) missing or out of range`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e.message);
    process.exit(1);
  });
}
