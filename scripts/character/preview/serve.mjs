// 솔루미 미리보기용 작은 정적 서버(읽기 전용). 포트를 안 주면 비어 있는 아무 포트(0)를 쓴다 — 다른 작업의 포트(4400~4404)와 겹치지 않게.
//   node scripts/character/preview/serve.mjs [port]   → http://127.0.0.1:<port>/?debug
//   /img/*   → public/img/*            (그림 묶음 · 방 배경 · 로고)
//   /brand/* → scripts/character/brand/* (OG 이미지 틀)
//   /*       → scripts/character/preview/*
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const MOUNTS = [
  ['/img/', path.join(ROOT, 'public/img')],
  ['/brand/', path.join(ROOT, 'scripts/character/brand')],
  ['/', HERE],
];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png', '.svg': 'image/svg+xml', '.css': 'text/css' };

export function serve(port = 0) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    let file = null;
    for (const [prefix, dir] of MOUNTS) {
      if (!url.pathname.startsWith(prefix)) continue;
      const rel = decodeURIComponent(url.pathname.slice(prefix.length)) || 'index.html';
      const abs = path.resolve(dir, rel);
      if (abs.startsWith(dir + path.sep) || abs === dir) file = abs;
      break;
    }
    if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { url } = await serve(Number(process.argv[2]) || 0);
  console.log(`${url}/?debug`);
}
