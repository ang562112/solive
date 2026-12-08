-- Task F1: made-to-order goods (src/worker/personal.js). One row per order of a personal product: the name, occasion
-- and language the buyer gave before paying, the fixed message made from them (the only text the voice reads), and how
-- the making went. The name is personal data (docs/PRIVACY.md): kept while the order is paid for; names of orders
-- that were never paid are deleted on the next personal order (personal.js forgetUnpaid).
-- status: pending (waiting or being made) → ready (file_key in KV FILES) | failed (try again while attempts < 3).
-- attempts: voice attempts taken (personal.js claimAttempt, one conditional UPDATE each; at most 3 per order).
CREATE TABLE personal_orders (
  order_id   TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  occasion   TEXT NOT NULL CHECK (occasion IN ('birthday', 'cheer', 'goodnight')),
  lang       TEXT NOT NULL CHECK (lang IN ('ko', 'en', 'ja')),
  text       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed')),
  file_key   TEXT,
  attempts   INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);
