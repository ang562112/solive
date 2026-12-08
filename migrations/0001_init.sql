-- Solive D1 schema.
-- Money: always INTEGER units of tUSDC (6 decimals). 10 tUSDC = 10000000.
-- Time: *_at columns are unix milliseconds (INTEGER, same as Date.now()). usage.day is a 'YYYY-MM-DD' string.
-- Wallets and addresses are base58 TEXT. No FOREIGN KEYs on purpose: the seed uses INSERT OR REPLACE.

CREATE TABLE users (
  wallet            TEXT PRIMARY KEY,
  daily_limit_units INTEGER NOT NULL DEFAULT 20000000 CHECK (daily_limit_units > 0), -- server/screen limit, not enforced on-chain
  created_at        INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);

-- Payees. role: 'original' | 'voice' | 'platform' for Solumi; wizard characters add their own creator rows.
CREATE TABLE creators (
  id     TEXT PRIMARY KEY,
  name   TEXT NOT NULL,
  wallet TEXT NOT NULL,
  role   TEXT NOT NULL
);

-- renderer 'frames' = multi-cut 2D animation (Solumi), 'static' = one illustration + breathing (wizard characters).
-- image_key: for 'frames' the public base path of manifest.json; for 'static' the KV key of the uploaded image.
CREATE TABLE characters (
  id           TEXT PRIMARY KEY,
  slug         TEXT NOT NULL UNIQUE,
  owner_wallet TEXT NOT NULL,
  name_ko      TEXT,
  name_en      TEXT,
  name_ja      TEXT,
  tagline      TEXT NOT NULL DEFAULT '',
  world        TEXT NOT NULL DEFAULT '',
  personality  TEXT NOT NULL DEFAULT '',
  speech_style TEXT NOT NULL DEFAULT '',
  voice_key    TEXT NOT NULL DEFAULT 'default',
  renderer     TEXT NOT NULL DEFAULT 'static' CHECK (renderer IN ('frames', 'static')),
  image_key    TEXT,
  listed       INTEGER NOT NULL DEFAULT 0 CHECK (listed IN (0, 1)), -- 1 = shown on Explore (reviewed); wizard characters stay 0 (link only)
  created_at   INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);
CREATE INDEX characters_owner ON characters (owner_wallet);

-- kind must match src/shared/catalog.js KINDS. files_json = JSON array of file names; KV key = files/<product id>/<name>.
CREATE TABLE products (
  id           TEXT PRIMARY KEY,
  character_id TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('voice_pack', 'wallpaper', 'collection', 'image_set')),
  title_ko     TEXT,
  title_en     TEXT,
  title_ja     TEXT,
  desc_ko      TEXT,
  desc_en      TEXT,
  desc_ja      TEXT,
  price_units  INTEGER NOT NULL CHECK (price_units > 0),
  preview_url  TEXT,
  files_json   TEXT NOT NULL DEFAULT '[]',
  active       INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at   INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);
CREATE INDEX products_character ON products (character_id, active);

-- One row per payee. Rows of a product add up to 10000 bps and include the fixed 500 bps platform row
-- (checked in code by validateSplits, not here).
CREATE TABLE revenue_splits (
  product_id TEXT NOT NULL,
  creator_id TEXT NOT NULL,
  role       TEXT NOT NULL,
  bps        INTEGER NOT NULL CHECK (bps > 0 AND bps <= 10000),
  PRIMARY KEY (product_id, creator_id)
);

-- visitor = the per-day visitor hash (same as usage); wallet when signed in.
CREATE TABLE conversations (
  id           TEXT PRIMARY KEY,
  character_id TEXT NOT NULL,
  visitor      TEXT,
  wallet       TEXT,
  created_at   INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);
CREATE INDEX conversations_character ON conversations (character_id, created_at);

CREATE TABLE messages (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id TEXT NOT NULL,
  role            TEXT NOT NULL,
  text            TEXT NOT NULL,
  lang            TEXT,
  created_at      INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);
CREATE INDEX messages_conversation ON messages (conversation_id, id);

-- created → submitted → paid | failed ; created → expired | cancelled.
-- amount_units always comes from products.price_units, never from the client.
-- An order expires at whichever comes first: the tx blockhash's last_valid_block_height (kit gives a bigint:
-- bind Number(...), D1 refuses bigint) or expires_at (created + 75 s, unix ms).
CREATE TABLE orders (
  id                      TEXT PRIMARY KEY,
  wallet                  TEXT NOT NULL,
  product_id              TEXT NOT NULL,
  amount_units            INTEGER NOT NULL CHECK (amount_units > 0),
  status                  TEXT NOT NULL DEFAULT 'created'
                          CHECK (status IN ('created', 'submitted', 'paid', 'failed', 'expired', 'cancelled')),
  msg_hash                TEXT,
  tx_b64                  TEXT,
  signature               TEXT UNIQUE,
  last_valid_block_height INTEGER,
  expires_at              INTEGER,
  error                   TEXT,
  created_at              INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  updated_at              INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
);
CREATE INDEX orders_wallet ON orders (wallet, created_at);
CREATE INDEX orders_product_status ON orders (product_id, status);
-- At most one open order per wallet + product (two tabs / double click). Before creating a new order,
-- flip a timed-out 'created' order to 'expired', otherwise this index refuses the INSERT.
CREATE UNIQUE INDEX orders_one_open ON orders (wallet, product_id) WHERE status IN ('created', 'submitted');

-- What the server re-read from the chain (getTransaction) and checked.
CREATE TABLE payment_receipts (
  order_id      TEXT PRIMARY KEY,
  signature     TEXT NOT NULL UNIQUE,
  slot          INTEGER,
  block_time    INTEGER, -- unix seconds, as Solana reports it
  verified_json TEXT NOT NULL
);

-- What each payee actually received in a paid order (ata = destination token account).
CREATE TABLE payouts (
  order_id     TEXT NOT NULL,
  creator_id   TEXT NOT NULL,
  role         TEXT NOT NULL,
  wallet       TEXT NOT NULL,
  ata          TEXT NOT NULL,
  amount_units INTEGER NOT NULL CHECK (amount_units >= 0),
  PRIMARY KEY (order_id, creator_id)
);
CREATE INDEX payouts_creator ON payouts (creator_id);

-- Owned digital products (one purchase per wallet + product).
CREATE TABLE collections (
  wallet     TEXT NOT NULL,
  product_id TEXT NOT NULL,
  order_id   TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
  PRIMARY KEY (wallet, product_id)
);

-- Sign-in nonces (SIWS). Delete on use.
CREATE TABLE nonces (
  nonce      TEXT PRIMARY KEY,
  wallet     TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX nonces_expires ON nonces (expires_at);

-- Daily caps (chat, voice, faucet, wizard). Same table as the HSK demo: day = 'YYYY-MM-DD' (the caller picks the
-- time zone, e.g. KST for the faucet), k = counter key, n = count.
CREATE TABLE usage (
  day TEXT NOT NULL,
  k   TEXT NOT NULL,
  n   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, k)
);
