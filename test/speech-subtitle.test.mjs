// R52 (R4 review r1 m1) — a voiced sentence's subtitle comes with its sound, not with play().
// src/web/room/speech.js createSpeaker on a fake clock (setTimeout · Date), with a fake <audio> whose currentTime runs on
// that clock and a fake OfflineAudioContext that "decodes" a voice starting with 60 ms of silence (the real voices start
// with 30–80 ms of near silence).
//   sound        face → FACE_LEAD_MS → play(); `playing` at 0 s of audio → the subtitle waits for the first sound
//   cold output  `playing` but currentTime stands at 0 (a new browser's audio output) → the subtitle waits for it to run
//   no sound     play() never settles → the subtitle SUBTITLE_WAIT_MS after play(), once
//   blocked      play() refused (autoplay) / an audio error before any sound → the subtitle at once + the silent mouth
//   stop()       while the subtitle waits → nothing shown after the stop
// The face-leads-voice rule (Task M · M2) keeps its own tests in avatar-motion.test.mjs, unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FACE_LEAD_MS, FIRST_SOUND_LEVEL, FIRST_SOUND_MAX_S, SUBTITLE_WAIT_MS, createSpeaker, firstSoundS, readingMs,
} from '../src/web/room/speech.js';

const RATE = 22050;
const SILENCE_S = 0.06; // the fake voice's quiet start
const LINE = '冬のボイスパックです。';

/** Let queued promise callbacks run (timers are mocked, setImmediate is not). */
const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };

/** An <audio> stand-in: currentTime runs on the (mocked) Date clock from run() on. */
class FakeAudio {
  static all = [];
  constructor() {
    this.volume = 1;
    this.paused = true;
    this.runningSince = null;
    this.playCalledAt = null;
    this.onplaying = null;
    this.onended = null;
    this.onerror = null;
    FakeAudio.all.push(this);
  }
  get currentTime() { return this.runningSince === null ? 0 : (Date.now() - this.runningSince) / 1000; }
  play() {
    this.playCalledAt = Date.now();
    this.paused = false;
    return new Promise((resolve, reject) => { this.resolvePlay = resolve; this.rejectPlay = reject; });
  }
  pause() { this.paused = true; }
  /** The browser starts playback: `playing` (and play() resolves); with run=false the audio clock stays at 0. */
  playing({ run = true } = {}) {
    if (run) this.run();
    this.onplaying?.();
    this.resolvePlay?.();
  }
  run() { if (this.runningSince === null) this.runningSince = Date.now(); }
}

/** A voice that decodes to SILENCE_S of silence, then a 0.3-amplitude tone (the speaker measures its loudness). */
class FakeOfflineAudioContext {
  constructor() { this.sampleRate = RATE; }
  async decodeAudioData() {
    const pcm = new Float32Array(Math.round(RATE * 1.2));
    for (let i = Math.round(RATE * SILENCE_S); i < pcm.length; i += 1) pcm[i] = 0.3 * Math.sin((2 * Math.PI * 220 * i) / RATE);
    return { sampleRate: RATE, getChannelData: () => pcm };
  }
}

function withBrowser(t) {
  const real = { Audio: globalThis.Audio, Offline: globalThis.OfflineAudioContext, create: URL.createObjectURL, revoke: URL.revokeObjectURL };
  FakeAudio.all = [];
  globalThis.Audio = FakeAudio;
  globalThis.OfflineAudioContext = FakeOfflineAudioContext;
  URL.createObjectURL = () => 'blob:stub';
  URL.revokeObjectURL = () => {};
  t.after(() => {
    globalThis.Audio = real.Audio;
    if (real.Offline === undefined) delete globalThis.OfflineAudioContext;
    else globalThis.OfflineAudioContext = real.Offline;
    URL.createObjectURL = real.create;
    URL.revokeObjectURL = real.revoke;
  });
}

function harness({ muted = false } = {}) {
  const events = []; // ['face', mood, t] · ['sub', text|null, t]
  const speech = []; // renderer.setSpeech calls
  const fetch = async () => ({ ok: true, json: async () => ({ audioB64: Buffer.from('ID3 fake mp3').toString('base64'), alignment: null }) });
  const sp = createSpeaker({
    slug: 'solumi',
    fetch,
    renderer: { setSpeech: (s) => speech.push(s) },
    onSubtitle: (text) => events.push(['sub', text, Date.now()]),
    onFace: (m) => events.push(['face', m, Date.now()]),
    prefs: () => ({ volume: 1, muted }),
  });
  const subs = () => events.filter((e) => e[0] === 'sub' && e[1]);
  return { sp, events, speech, subs };
}

/** Advance the fake clock in small steps (the subtitle's wait reads currentTime every few ms). */
async function step(t, ms, by = 5) {
  for (let done = 0; done < ms; done += by) {
    t.mock.timers.tick(Math.min(by, ms - done));
    await flush();
  }
}

/** face → say → FACE_LEAD_MS → play(): returns the audio element and the time play() was called. */
async function untilPlay(t, h) {
  h.sp.face('happy');
  h.sp.say(LINE, { lang: 'ja', voice: true });
  await flush();
  assert.deepEqual(h.events, [['face', 'happy', 0]], 'the face first');
  t.mock.timers.tick(FACE_LEAD_MS);
  await flush();
  const audio = FakeAudio.all.at(-1);
  assert.ok(audio, 'play() was called');
  assert.equal(audio.playCalledAt, FACE_LEAD_MS, 'play() FACE_LEAD_MS after the face (Task M rule)');
  return audio;
}

const near = (a, b) => Math.abs(a - b) < 1e-9;

test('firstSoundS: the end of the first loud frame\'s window (FIRST_SOUND_LEVEL ≈ −50 dBFS), capped; 0 when unknown or never', () => {
  const hop = 0.01;
  const frames = Float32Array.from([0, 0.0001, 0.001, 0.003, 0.004, 0.2]);
  assert.equal(FIRST_SOUND_LEVEL, 0.0032);
  assert.ok(Math.abs(20 * Math.log10(FIRST_SOUND_LEVEL) + 50) < 0.2, 'about −50 dBFS');
  // frame 4 (centre 45 ms, hears 30–60 ms) is the first at the level; frame 3 heard nothing up to 50 ms → by 60 ms
  assert.ok(near(firstSoundS({ frames, hop }), 0.06), String(firstSoundS({ frames, hop })));
  assert.ok(near(firstSoundS({ frames: Float32Array.from([0.5]), hop }), 0.02), 'sound from the first frame: by 20 ms');
  assert.equal(firstSoundS({ frames: new Float32Array(200).fill(0.0001), hop }), 0, 'never loud: no wait');
  const late = new Float32Array(200);
  late[150] = 0.5; // 1.5 s of quiet start
  assert.equal(firstSoundS({ frames: late, hop }), FIRST_SOUND_MAX_S, 'a long quiet start holds the subtitle back at most 0.4 s');
  assert.equal(firstSoundS(null), 0, 'the browser could not decode it: no wait');
  assert.equal(firstSoundS({ frames: [], hop }), 0);
});

test('m1: the subtitle comes with the first sound — not at play(), not at `playing`; face → 0.15 s → play() → sound + subtitle (fake clock)', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  withBrowser(t);
  const h = harness();
  const audio = await untilPlay(t, h);
  assert.deepEqual(h.subs(), [], 'no subtitle at play()');
  await step(t, 44); // the browser says `playing` 44 ms after play() (R4 recording: 44 ms)
  audio.playing();
  const playingAt = Date.now();
  await flush();
  assert.deepEqual(h.subs(), [], 'no subtitle at `playing`: the voice starts with silence');
  await step(t, 200, 1);
  const subs = h.subs();
  assert.equal(subs.length, 1, 'the subtitle once');
  const heard = subs[0][2] - playingAt; // ms of audio played when it showed
  // the voice is quiet for 60 ms: the subtitle is never ahead of it, and at most one read (10 ms) late
  assert.ok(heard >= 60 && heard <= 60 + 10, `the subtitle came ${heard} ms into the audio (the sound starts at 60 ms, read every 10 ms)`);
  t.diagnostic(`play() ${audio.playCalledAt} ms · playing ${playingAt} ms · subtitle ${subs[0][2]} ms (${heard} ms of audio)`);
  const face = h.events.find((e) => e[0] === 'face');
  assert.ok(subs[0][2] - face[2] >= FACE_LEAD_MS, 'the face still leads the subtitle by FACE_LEAD_MS or more');
  assert.equal(h.speech[0]?.audioEl, audio, 'the mouth follows this audio');
  audio.onended();
  await flush();
  assert.equal(h.subs().length, 1, 'ended: not shown again');
  h.sp.stop();
});

test('m1: a cold audio output — `playing` while currentTime stands at 0 — holds the subtitle until the audio runs', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  withBrowser(t);
  const h = harness();
  const audio = await untilPlay(t, h);
  await step(t, 20);
  audio.playing({ run: false }); // `playing`, but the output is not running yet (R3: the first sound came ~1.05 s after play())
  await step(t, 900, 10);
  assert.deepEqual(h.subs(), [], 'no sound yet: no subtitle');
  audio.run();
  const runAt = Date.now();
  await step(t, 120, 1);
  const subs = h.subs();
  assert.equal(subs.length, 1);
  const lag = subs[0][2] - runAt;
  assert.ok(lag >= 60 && lag <= 70, `shown with the first sound (60 ms in), ${lag} ms after the audio started to run`);
  t.diagnostic(`playing ${audio.playCalledAt + 20} ms · audio runs ${runAt} ms · subtitle ${subs[0][2]} ms`);
  assert.ok(subs[0][2] - audio.playCalledAt < SUBTITLE_WAIT_MS, 'before the time limit');
  h.sp.stop();
});

test('m1: a voice the browser cannot measure (no loudness) → the subtitle when the audio clock moves, not at play() or `playing`', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  withBrowser(t);
  delete globalThis.OfflineAudioContext; // no decoder here: no loudness, first sound unknown
  const h = harness();
  const audio = await untilPlay(t, h);
  await step(t, 30);
  audio.playing({ run: false }); // `playing` before the output runs
  await step(t, 300, 10);
  assert.deepEqual(h.subs(), [], 'the audio clock stands still: no subtitle yet');
  audio.run();
  const runAt = Date.now();
  await step(t, 30, 1);
  const subs = h.subs();
  assert.equal(subs.length, 1);
  assert.ok(subs[0][2] - runAt > 0 && subs[0][2] - runAt <= 10, `shown once the clock moved (${subs[0][2] - runAt} ms)`);
  h.sp.stop();
});

test('m1: no sound at all (play() never settles) → the subtitle SUBTITLE_WAIT_MS after play(), once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  withBrowser(t);
  const h = harness();
  const audio = await untilPlay(t, h);
  assert.equal(SUBTITLE_WAIT_MS, 1500);
  t.mock.timers.tick(SUBTITLE_WAIT_MS - 1);
  await flush();
  assert.deepEqual(h.subs(), [], 'still waiting for the sound');
  t.mock.timers.tick(1);
  await flush();
  assert.deepEqual(h.subs(), [['sub', LINE, audio.playCalledAt + SUBTITLE_WAIT_MS]], 'the time limit shows it');
  audio.playing(); // the sound comes after all
  await step(t, 300, 10);
  audio.onended();
  await flush();
  assert.equal(h.subs().length, 1, 'not shown a second time');
  h.sp.stop();
});

test('m1: autoplay blocked → the subtitle at once (with play()), the silent mouth for the reading time, shown once', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  withBrowser(t);
  const h = harness();
  h.sp.say(LINE, { lang: 'ja', voice: true }); // no mood: play() at once
  await flush();
  const audio = FakeAudio.all.at(-1);
  assert.equal(audio.playCalledAt, 0);
  audio.rejectPlay(new Error('NotAllowedError'));
  await flush();
  assert.deepEqual(h.subs(), [['sub', LINE, 0]], 'shown at once');
  const silent = h.speech.at(-1);
  assert.ok(silent && silent.audioEl !== audio && silent.alignment, 'the mouth moves silently (subtitle-only clock)');
  await step(t, readingMs(LINE) + 50, 50);
  assert.equal(h.sp.busy, false, 'the sentence ends after its reading time');
  assert.equal(h.subs().length, 1, 'once');
  h.sp.stop();
});

test('m1: an audio error before any sound → the subtitle at once and the silent mouth; after the sound started → kept, no second one', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  withBrowser(t);
  const a = harness();
  a.sp.say(LINE, { lang: 'ja', voice: true });
  await flush();
  const broken = FakeAudio.all.at(-1);
  await step(t, 30);
  broken.onerror(); // the file will not play
  await flush();
  assert.deepEqual(a.subs(), [['sub', LINE, 30]]);
  const silent = a.speech.at(-1);
  assert.ok(silent && silent.audioEl !== broken && silent.alignment, 'the mouth moves silently instead');
  assert.equal(a.sp.busy, true, 'the subtitle stays up for its reading time …');
  await step(t, readingMs(LINE) + 50, 50);
  assert.equal(a.sp.busy, false, '… then the sentence ends');
  assert.equal(a.subs().length, 1);
  a.sp.stop();

  const b = harness();
  b.sp.say('二つ目の文です。', { lang: 'ja', voice: true });
  await flush();
  const audio = FakeAudio.all.at(-1);
  audio.playing();
  await step(t, 100, 5);
  assert.equal(b.subs().length, 1, 'shown with the sound');
  audio.onerror(); // broke off mid-sentence: it was heard, no silent replay
  await flush();
  assert.equal(b.subs().length, 1);
  assert.equal(b.sp.busy, false);
  b.sp.stop();
});

test('m1: stop() while the subtitle waits for the sound → nothing shown after the stop', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  withBrowser(t);
  const h = harness();
  const audio = await untilPlay(t, h);
  audio.playing();
  await step(t, 20, 5); // 20 ms of audio: still the quiet start
  h.sp.stop(); // a new message, the mic, unmount
  await step(t, SUBTITLE_WAIT_MS + 100, 50);
  assert.deepEqual(h.subs(), [], 'no subtitle for a sentence nobody will hear');
  assert.deepEqual(h.events.filter((e) => e[0] === 'sub').map((e) => e[1]), [null], 'only the stop (keep the last line, dimmed)');
});

test('m1: sound off → the subtitle at once (no /api/tts, no audio), as before', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  withBrowser(t);
  const h = harness({ muted: true });
  h.sp.say(LINE, { lang: 'ja', voice: true });
  await flush();
  assert.deepEqual(h.subs(), [['sub', LINE, 0]]);
  assert.equal(FakeAudio.all.length, 0);
  h.sp.stop();
});
