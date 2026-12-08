// D1Database stand-in for tests: node:sqlite in memory with migrations/*.sql applied.
//   const db = makeD1();                 empty schema
//   const db = makeD1({ seed: true });   + seed/solumi.json with TEST_ADDRESSES
//   const db = makeD1({ seed: true, addresses: {...} })
// Mirrors the D1 API the Worker uses: prepare().bind().first()/all()/run()/raw(), batch() (all-or-nothing), exec().
// Like D1: ?1 / ? params, booleans → 0/1, undefined and bigint refused (D1_TYPE_ERROR), rows are plain objects,
// errors are prefixed "D1_ERROR: " and keep SQLite's text ("UNIQUE constraint failed: …").
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { buildSeedSql, readSeed } from '../../scripts/seed-sql.mjs';

const MIGRATIONS = new URL('../../migrations/', import.meta.url);
const totalChanges = (sqlite) => Number(sqlite.prepare('SELECT total_changes() AS t').get().t);

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58(bytes) {
  let n = BigInt('0x' + Buffer.from(bytes).toString('hex'));
  let s = '';
  while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b !== 0) break; s = '1' + s; }
  return s;
}
const fakeAddress = (n) => base58(Uint8Array.from({ length: 32 }, (_, i) => (n * 37 + i * 11) % 256));

/** Well-formed (base58, 32-byte) but fake addresses with the same keys as seed/addresses.json. */
export const TEST_ADDRESSES = Object.freeze({
  mint: fakeAddress(1),
  platform: fakeAddress(2),
  creatorOriginal: fakeAddress(3),
  creatorVoice: fakeAddress(4),
  demoBuyer: fakeAddress(5),
});

function toParam(v, i) {
  if (v === undefined) throw new TypeError(`D1_TYPE_ERROR: Type 'undefined' not supported for value 'undefined' (param ${i + 1})`);
  if (typeof v === 'bigint') throw new TypeError(`D1_TYPE_ERROR: Type 'bigint' not supported for value '${v}' (param ${i + 1})`);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  if (Array.isArray(v)) return Uint8Array.from(v);
  if (v !== null && typeof v === 'object' && !ArrayBuffer.isView(v)) {
    throw new TypeError(`D1_TYPE_ERROR: Type 'object' not supported (param ${i + 1})`);
  }
  return v;
}

function plainRow(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) out[k] = v instanceof Uint8Array ? Array.from(v) : v;
  return out;
}

function d1Error(e) {
  const err = new Error(`D1_ERROR: ${e.message}`, { cause: e });
  err.code = e.code;
  return err;
}

class Statement {
  constructor(sqlite, sql, params = []) {
    this.sqlite = sqlite;
    this.sql = sql;
    this.params = params;
  }

  bind(...values) {
    return new Statement(this.sqlite, this.sql, values.map(toParam));
  }

  /** Sync core shared by all()/run()/first()/batch(). Returns a D1Result. */
  _exec() {
    const t0 = performance.now();
    // changes = total_changes() delta, so a write is counted whatever it starts with (WITH …, /* … */)
    // and a read never reports the previous write's count.
    const before = totalChanges(this.sqlite);
    let rows;
    try {
      rows = this.sqlite.prepare(this.sql).all(...this.params).map(plainRow);
    } catch (e) {
      throw d1Error(e);
    }
    const changes = totalChanges(this.sqlite) - before;
    const lastRowId = changes > 0 ? Number(this.sqlite.prepare('SELECT last_insert_rowid() AS id').get().id) : 0;
    return {
      success: true,
      results: rows,
      meta: {
        duration: performance.now() - t0,
        changes,
        last_row_id: lastRowId,
        changed_db: changes > 0,
        rows_read: rows.length,
        rows_written: changes,
        size_after: 0,
      },
    };
  }

  async all() {
    return this._exec();
  }

  async run() {
    return this._exec();
  }

  async first(column) {
    const row = this._exec().results[0];
    if (row === undefined) return null;
    if (column === undefined) return row;
    if (!(column in row)) throw new Error(`D1_COLUMN_NOTFOUND: Column not found (${column})`);
    return row[column];
  }

  async raw({ columnNames = false } = {}) {
    let st;
    try {
      st = this.sqlite.prepare(this.sql);
    } catch (e) {
      throw d1Error(e);
    }
    const rows = this._exec().results.map((r) => Object.values(r));
    if (!columnNames) return rows;
    return [st.columns().map((c) => c.name), ...rows];
  }
}

/** @returns {D1Database-like} plus `.sqlite` (the DatabaseSync) for direct inspection in tests. */
export function makeD1({ seed = false, addresses = TEST_ADDRESSES } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON'); // D1 always enforces foreign keys
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) sqlite.exec(readFileSync(new URL(f, MIGRATIONS), 'utf8'));
  if (seed) sqlite.exec(buildSeedSql(readSeed(), addresses));

  return {
    sqlite,
    prepare(sql) {
      return new Statement(sqlite, sql);
    },
    /** All statements in one transaction; any failure rolls back every one of them (like D1). */
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const out = statements.map((s) => s._exec());
        sqlite.exec('COMMIT');
        return out;
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
    /** Raw multi-statement SQL, no params (like D1 exec). */
    async exec(sql) {
      const t0 = performance.now();
      try {
        sqlite.exec(sql);
      } catch (e) {
        throw d1Error(e);
      }
      const count = sql.split('\n').filter((l) => l.trim() && !l.trim().startsWith('--')).length;
      return { count, duration: performance.now() - t0 };
    },
  };
}
