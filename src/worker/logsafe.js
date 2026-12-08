// What a Worker log line may say about a caught error (R36, follow-up FU 1).
// A fetch / Solana RPC error can carry the request URL in its message or its cause's message — and the deployed RPC_URL
// holds the Helius key; DGrid and ElevenLabs errors can quote a response body. So a log line keeps only:
//   the error's name, a code (Solana `context.__code`, or a string `code` such as ECONNRESET, or an SSE error `type`
//   such as overloaded_error), and an HTTP status — each only when it is a plain word or an integer.
// Never e.message, e.cause, a body, or a thrown string.
//   errorKind(new TypeError('fetch failed: https://…?api-key=…'))  → 'TypeError'
//   errorKind(<SolanaError HTTP transport, statusCode 429>)          → 'SolanaError #8100002 HTTP 429'
//   errorKind(Object.assign(new Error('…'), { code: 'ECONNRESET' })) → 'Error ECONNRESET'
//   errorKind('a thrown string')                                     → 'error'
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const WORD = /^[A-Za-z0-9_.-]{1,40}$/;

const word = (v) => (typeof v === 'string' && WORD.test(v) ? v : '');
const httpStatus = (v) => (Number.isInteger(v) && v >= 100 && v <= 599 ? v : null);

export function errorKind(e) {
  if (e == null || typeof e !== 'object') return 'error'; // a thrown string or number: its text could be anything
  const name = typeof e.name === 'string' && NAME.test(e.name) ? e.name : 'error';
  const parts = [name];
  const solanaCode = e.context?.__code;
  // DOMException's numeric legacy `code` (TimeoutError → 23) says nothing more than its name: strings only here
  const code = Number.isInteger(solanaCode) ? `#${solanaCode}` : word(e.code);
  if (code) parts.push(code);
  const type = word(e.type);
  if (type && type !== code) parts.push(type);
  const status = httpStatus(e.status) ?? httpStatus(e.context?.statusCode);
  if (status != null) parts.push(`HTTP ${status}`);
  return parts.join(' ');
}
