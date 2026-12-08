#!/usr/bin/env node
// LOCAL DEVELOPMENT ONLY. Forwards the Worker's Solana JSON-RPC calls (wrangler dev) to the devnet RPC from this machine.
// Why: api.devnet.solana.com answers HTTP 403 "Your IP or provider is blocked from this endpoint" to any request that
// carries a CF-Worker header, and workerd adds that header to every subrequest — `wrangler dev --local` included.
// Plain scripts on this machine (scripts/*.mjs) reach the same RPC fine; this proxy makes the local Worker's calls
// plain requests from this machine too. It is not a fix for the deployed Worker: that needs an RPC_URL that serves
// Cloudflare Workers (an RPC provider endpoint), see the Task 4 report.
//   node scripts/dev-rpc-proxy.mjs                 → prints "RPC proxy http://127.0.0.1:<port> → api.devnet.solana.com"
//   npx wrangler dev --port 4400 --local --persist-to .wrangler/state-4400 --var RPC_URL:http://127.0.0.1:<port>
//   options: --port <n> (default 0 = any free port), --show-headers (print the header names of the first request)
// Listens on 127.0.0.1 only, forwards POST JSON bodies (≤ 1 MB) to one fixed devnet URL (UPSTREAM_RPC, never mainnet),
// sends only content-type / accept upstream. Stop it with Ctrl-C when wrangler dev stops.
import http from 'node:http';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { port: { type: 'string', default: '0' }, 'show-headers': { type: 'boolean', default: false } } });
const UPSTREAM = process.env.UPSTREAM_RPC || 'https://api.devnet.solana.com';
if (/mainnet/i.test(new URL(UPSTREAM).hostname)) {
  console.error('dev-rpc-proxy: UPSTREAM_RPC points at mainnet; Solive is devnet only');
  process.exit(1);
}
const MAX = 1024 * 1024;
let shown = !values['show-headers'];

const server = http.createServer((req, res) => {
  if (!shown) {
    shown = true;
    console.log(`first request header names: ${Object.keys(req.headers).sort().join(', ')}`);
  }
  if (req.method !== 'POST') {
    res.writeHead(405, { 'content-type': 'application/json' }).end('{"error":"POST only"}');
    return;
  }
  const chunks = [];
  let size = 0;
  req.on('data', (c) => {
    size += c.length;
    if (size > MAX) req.destroy();
    else chunks.push(c);
  });
  req.on('end', async () => {
    try {
      const r = await fetch(UPSTREAM, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: Buffer.concat(chunks),
        signal: AbortSignal.timeout(30_000),
      });
      const body = Buffer.from(await r.arrayBuffer());
      res.writeHead(r.status, { 'content-type': r.headers.get('content-type') || 'application/json' }).end(body);
    } catch (e) {
      res.writeHead(502, { 'content-type': 'application/json' }).end(JSON.stringify({ error: `upstream: ${e?.message || e}` }));
    }
  });
});

server.listen(Number(values.port), '127.0.0.1', () => {
  console.log(`RPC proxy http://127.0.0.1:${server.address().port} → ${new URL(UPSTREAM).host}`);
});
