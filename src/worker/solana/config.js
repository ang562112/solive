// Solana settings for the Worker. Solive runs on devnet only: any other cluster or a mainnet RPC URL throws.
// RPC_URL must be https (it may carry a provider key); plain http is accepted only for 127.0.0.1 / localhost.
// Public values come from wrangler.toml [vars] (CLUSTER, MINT, PLATFORM_ADDR, filled by scripts/devnet-setup.mjs).
// RPC_URL is a secret, not a [vars] value: deployed, the Worker secret RPC_URL (Helius devnet — the URL carries the key);
// locally, .dev.vars. Unset → DEFAULT_RPC_URL, the public devnet RPC (it refuses requests from Workers with 403).
// The platform key comes from the PLATFORM_SECRET secret (.dev.vars locally, Worker secret when deployed).
// Error messages name the variable, never its value.
import { createKeyPairSignerFromBytes, getBase58Encoder, isAddress } from '@solana/kit';

export const CLUSTER = 'devnet';
export const DECIMALS = 6;
export const DEFAULT_RPC_URL = 'https://api.devnet.solana.com';

/** Explorer receipt link for a devnet transaction signature. */
export function explorerTx(sig) {
  return `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
}

/** Explorer link for a devnet account (mint, wallet, token account). */
export function explorerAddress(addr) {
  return `https://explorer.solana.com/address/${addr}?cluster=devnet`;
}

function optionalAddress(env, name) {
  const v = typeof env[name] === 'string' ? env[name].trim() : '';
  if (!v) return null;
  if (!isAddress(v)) throw new Error(`${name} is not a base58 Solana address`);
  return v;
}

function devnetRpcUrl(raw) {
  const v = typeof raw === 'string' && raw.trim() ? raw.trim() : DEFAULT_RPC_URL;
  let url;
  try {
    url = new URL(v);
  } catch {
    throw new Error('RPC_URL is not a valid URL');
  }
  // https only; plain http just for this machine (scripts/dev-rpc-proxy.mjs on 127.0.0.1 during local e2e)
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new Error('RPC_URL must be https (plain http only for 127.0.0.1 / localhost)');
  }
  if (/mainnet/i.test(url.hostname)) throw new Error('RPC_URL points at mainnet; Solive is devnet only');
  return v;
}

/**
 * @param {Record<string, string|undefined>} env Worker env (or process.env in scripts)
 * @returns {{ cluster: 'devnet', rpcUrl: string, mint: string|null, decimals: 6, platform: { address: string|null },
 *   explorerTx: (sig: string) => string, explorerAddress: (addr: string) => string }}
 * mint / platform.address are null until scripts/devnet-setup.mjs has filled MINT / PLATFORM_ADDR.
 */
export function readSolanaConfig(env = {}) {
  const cluster = typeof env.CLUSTER === 'string' && env.CLUSTER.trim() ? env.CLUSTER.trim() : CLUSTER;
  if (cluster !== CLUSTER) throw new Error(`CLUSTER "${cluster}" is not allowed; Solive is devnet only`);
  return {
    cluster,
    rpcUrl: devnetRpcUrl(env.RPC_URL),
    mint: optionalAddress(env, 'MINT'),
    decimals: DECIMALS,
    platform: { address: optionalAddress(env, 'PLATFORM_ADDR') },
    explorerTx,
    explorerAddress,
  };
}

let cached = null; // { secret, promise } — one signer per isolate for the same secret

/**
 * Platform KeyPairSigner (fee payer, tUSDC mint authority, 5% payee) from env.PLATFORM_SECRET:
 * the 64-byte secret key (32-byte seed + 32-byte public key) in base58. The private key is not extractable.
 * If env.PLATFORM_ADDR is set, the key must belong to that address.
 * @returns {Promise<import('@solana/kit').KeyPairSigner>}
 */
export async function loadPlatformSigner(env = {}) {
  const secret = typeof env.PLATFORM_SECRET === 'string' ? env.PLATFORM_SECRET.trim() : '';
  if (!secret) throw new Error('PLATFORM_SECRET is not set');
  const expected = optionalAddress(env, 'PLATFORM_ADDR');
  if (!cached || cached.secret !== secret) {
    const entry = { secret, promise: signerFromSecret(secret, 'PLATFORM_SECRET') };
    entry.promise.catch(() => {
      if (cached === entry) cached = null; // do not keep a failed load
    });
    cached = entry;
  }
  const signer = await cached.promise;
  if (expected && signer.address !== expected) throw new Error('PLATFORM_SECRET does not match PLATFORM_ADDR');
  return signer;
}

/** 64-byte base58 secret → KeyPairSigner. `name` is used in errors instead of the value. */
export async function signerFromSecret(secret, name = 'secret') {
  let bytes;
  try {
    bytes = getBase58Encoder().encode(secret);
  } catch {
    throw new Error(`${name} is not valid base58`);
  }
  if (bytes.length !== 64) throw new Error(`${name} must be a 64-byte key in base58 (got ${bytes.length} bytes)`);
  try {
    return await createKeyPairSignerFromBytes(bytes);
  } catch {
    throw new Error(`${name} is not a valid ed25519 key pair`);
  }
}
