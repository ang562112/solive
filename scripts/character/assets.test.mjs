// 솔루미 그림 묶음(Task 6) 시험: node --test scripts/character/assets.test.mjs
// public/img/solumi/manifest.json 이 아키 manifest 와 같은 형식인지, 컷 파일·방 배경·로고·OG 이미지가 있는지 본다.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const IMG = path.join(ROOT, 'public/img/solumi');
const BRAND = path.join(ROOT, 'public/img/brand');
const CUTS = ['idle', 'speaking_a', 'speaking_i', 'speaking_u', 'speaking_e', 'speaking_o', 'speaking_m', 'blink', 'happy', 'surprised', 'listening', 'thinking', 'hello', 'thanks'];

// 그림 크기: JPEG 는 SOF 표지, PNG 는 IHDR 에서 읽는다(의존성 없이)
function imageSize(file) {
  const b = fs.readFileSync(file);
  if (b[0] === 0x89 && b.toString('latin1', 1, 4) === 'PNG') return { type: 'png', w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  assert.ok(b[0] === 0xff && b[1] === 0xd8, `${path.basename(file)}: JPEG 도 PNG 도 아님`);
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const marker = b[i + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { type: 'jpeg', w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  throw new Error(`${path.basename(file)}: JPEG 크기를 못 찾음`);
}
const manifest = () => JSON.parse(fs.readFileSync(path.join(IMG, 'manifest.json'), 'utf8'));
const isEllipse = (r, size) => ['cx', 'cy', 'rx', 'ry', 'feather'].every((k) => Number.isFinite(r?.[k]) && r[k] >= 0 && r[k] <= size);

test('manifest 는 아키 형식(v·size·base·regions·puppet·frames·reactionVisemes)이다', () => {
  const m = manifest();
  for (const k of ['v', 'size', 'base', 'regions', 'puppet', 'frames', 'reactionVisemes']) assert.ok(Object.hasOwn(m, k), `manifest.${k} 없음`);
  assert.match(String(m.v), /^[a-z0-9]{1,16}$/, 'v 는 tk-avatar.js 가 받아들이는 꼴(영문 소문자·숫자 16자 이하)');
  assert.equal(m.size, 1024);
  assert.equal(m.base, 'idle');
});

test('컷 14개가 모두 있고 그림 파일은 size × size JPEG 다', () => {
  const m = manifest();
  assert.deepEqual(Object.keys(m.frames).sort(), [...CUTS].sort());
  for (const name of CUTS) {
    const f = m.frames[name];
    assert.ok(f.file && !f.file.includes('/'), `${name}: 파일 이름`);
    const s = imageSize(path.join(IMG, f.file));
    assert.deepEqual(s, { type: 'jpeg', w: m.size, h: m.size }, `${name}: ${JSON.stringify(s)}`);
    for (const k of ['face', 'mouth', 'eyes']) assert.ok(Number.isFinite(f[k]?.dx) && Number.isFinite(f[k]?.dy), `${name}.${k} 오프셋`);
  }
  assert.equal(m.frames.idle.role, 'base');
  for (const v of ['a', 'i', 'u', 'e', 'o', 'm']) assert.equal(m.frames[`speaking_${v}`].role, 'viseme');
  assert.equal(m.frames.blink.role, 'eyes');
  for (const p of ['listening', 'thinking', 'hello', 'thanks']) assert.equal(m.frames[p].role, 'pose', `${p} 는 포즈`);
});

test('웃음·놀람은 말하는 얼굴에 얹는 반응 표정이고 reactionVisemes 가 있는 컷만 가리킨다', () => {
  const m = manifest();
  for (const e of ['happy', 'surprised']) assert.equal(m.frames[e].speakingExpression, true, `${e}.speakingExpression`);
  assert.ok(Object.keys(m.reactionVisemes).length > 0);
  for (const [expr, table] of Object.entries(m.reactionVisemes)) {
    assert.ok(m.frames[expr]?.speakingExpression, `${expr}: 반응 표정 컷이 아님`);
    for (const [v, spec] of Object.entries(table)) {
      assert.ok(['a', 'i', 'u', 'e', 'o', 'm'].includes(v), `${expr}.${v}`);
      assert.ok(Array.isArray(spec) && spec.length === 3 && m.frames[spec[0]], `${expr}.${v}: [컷, 가로, 세로]`);
    }
  }
});

test('패치 영역(입·눈·눈꺼풀 둘·반응 눈·반응 입)이 그림 안의 타원이다', () => {
  const m = manifest();
  const r = m.regions;
  assert.ok(isEllipse(r.mouth, m.size) && isEllipse(r.eyes, m.size), 'mouth·eyes');
  assert.ok(Array.isArray(r.lids) && r.lids.length === 2 && r.lids.every((x) => isEllipse(x, m.size)), 'lids 둘');
  assert.ok(r.lids[0].cx < r.lids[1].cx, 'lids 는 왼쪽부터');
  assert.ok(isEllipse(r.reactionEyes, m.size) && isEllipse(r.reactionMouth, m.size), 'reaction*');
  assert.ok(r.eyes.cy < r.mouth.cy, '눈이 입보다 위');
});

test('그물망 설정(puppet)이 있고 눈·입 높이가 구도(눈 37% · 입 50%) 근처다', () => {
  const { puppet: p } = manifest();
  for (const k of ['grid', 'neck', 'waist', 'chin', 'shoulder', 'face', 'hairLeft', 'hairRight', 'hairTop', 'hairFull', 'ahoge', 'ribbon', 'gain', 'eyes', 'marks']) assert.ok(Object.hasOwn(p, k), `puppet.${k}`);
  assert.ok(p.chin < p.shoulder && p.hairTop < p.hairFull, '턱 < 어깨, 머리 흔들림 시작 < 끝');
  assert.equal(p.eyes.length, 2);
  for (const e of p.eyes) assert.ok(e.length === 5 && e.every(Number.isFinite), 'eyes: [x, y, 반폭, 반높이, 기울기]');
  assert.ok(Math.abs(p.marks.eyeY - 0.37) <= 0.05, `눈 높이 ${p.marks.eyeY}`);
  assert.ok(Math.abs(p.marks.mouthY - 0.5) <= 0.05, `입 높이 ${p.marks.mouthY}`);
  assert.ok(Math.abs(p.marks.x - 0.5) <= 0.08, `얼굴 가로 가운데 ${p.marks.x}`);
});

test('대화 목록용 얼굴 그림(face.png 256 · face-128.png)', () => {
  assert.deepEqual(imageSize(path.join(IMG, 'face.png')), { type: 'png', w: 256, h: 256 });
  assert.deepEqual(imageSize(path.join(IMG, 'face-128.png')), { type: 'png', w: 128, h: 128 });
});

test('방 배경 room.jpg 는 16:9 JPEG 다', () => {
  const s = imageSize(path.join(IMG, 'room.jpg'));
  assert.equal(s.type, 'jpeg');
  assert.ok(s.w >= 1600, `가로 ${s.w}`);
  assert.ok(Math.abs(s.w / s.h - 16 / 9) < 0.01, `비율 ${s.w}x${s.h}`);
});

test('별 로고 SVG: 4각 별 + "Solive" 글자, 금색 #D8B878 + 라벤더', () => {
  const svg = fs.readFileSync(path.join(BRAND, 'star.svg'), 'utf8');
  assert.match(svg, /^<svg[\s>]/);
  assert.match(svg, /xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(svg, /viewBox="[\d.\s-]+"/);
  assert.match(svg, />\s*Solive\s*</, '"Solive" 글자');
  assert.match(svg, /#D8B878/i, '금색');
  assert.match(svg, /#A78BFA|#C4B5FD|#DDD6FE/i, '라벤더');
  assert.match(svg, /<title>Solive<\/title>/, '읽기 도우미용 이름');
  // 옛 이름은 문자열을 쪼개 둔다(이 시험 파일에도 옛 이름이 그대로 남지 않게)
  const oldNames = new RegExp(['IP Al' + 'ive', 'M' + 'io', '미' + '오'].join('|'), 'i');
  assert.doesNotMatch(svg, oldNames);
  assert.doesNotMatch(svg, /<script|href="http/i);
});

test('OG 이미지 og.png 는 1200×630 PNG 다', () => {
  assert.deepEqual(imageSize(path.join(BRAND, 'og.png')), { type: 'png', w: 1200, h: 630 });
});

test('public/img/solumi 에는 웹용 그림만 있다(원본 PNG·작업 파일 없음, 합계 6MB 이하)', () => {
  const files = fs.readdirSync(IMG);
  const allowed = new Set([...CUTS.map((c) => `${c}.jpg`), 'manifest.json', 'face.png', 'face-128.png', 'room.jpg',
    'upper_body.webp', 'patches.webp', 'mini.webp']);
  for (const f of files) assert.ok(allowed.has(f), `뜻밖의 파일 ${f}`);
  const total = files.reduce((a, f) => a + fs.statSync(path.join(IMG, f)).size, 0);
  assert.ok(total < 6e6, `${(total / 1e6).toFixed(2)} MB`);
});
