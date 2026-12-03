const path = require("path");
const fs = require("fs");
const { createClient } = require("@libsql/client/web");

const TURSO_URL = process.env.TURSO_DATABASE_URL;
const TURSO_TOKEN = process.env.TURSO_AUTH_TOKEN;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  nickname TEXT UNIQUE COLLATE NOCASE,
  name TEXT,
  email TEXT UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  role TEXT CHECK (role IN ('owner','buyer','seller')),
  created_at TEXT NOT NULL,
  display_since TEXT,
  last_login_at TEXT,
  bio TEXT NOT NULL DEFAULT '',
  avatar TEXT NOT NULL DEFAULT '',
  vip_until TEXT,
  banned INTEGER NOT NULL DEFAULT 0,
  banned_at TEXT,
  banned_reason TEXT,
  chat_warnings INTEGER NOT NULL DEFAULT 0,
  chat_muted_until TEXT,
  chat_mute_cycle_done INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS one_owner ON users(role) WHERE role = 'owner';

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price TEXT NOT NULL,
  buy_url TEXT NOT NULL,
  image TEXT NOT NULL DEFAULT '',
  seller_id TEXT REFERENCES users(id),
  published_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'published'
);

CREATE TABLE IF NOT EXISTS login_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  nickname TEXT,
  ip TEXT,
  success INTEGER NOT NULL,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id TEXT,
  action TEXT NOT NULL,
  target TEXT,
  details TEXT,
  ip TEXT,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS product_clicks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  product_id TEXT NOT NULL,
  ip TEXT,
  at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_clicks_product ON product_clicks(product_id);

CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id),
  text TEXT NOT NULL DEFAULT '',
  image_url TEXT,
  at TEXT NOT NULL,
  deleted INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS chat_notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  message_id INTEGER,
  kind TEXT NOT NULL DEFAULT 'mention',
  seen INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_notif_user_seen ON chat_notifications(user_id, seen);

CREATE TABLE IF NOT EXISTS chat_read_state (
  user_id TEXT PRIMARY KEY,
  last_read_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT,
  device TEXT,
  os TEXT,
  browser TEXT,
  path TEXT,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_studio_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_studio_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  payload TEXT NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS apk_control_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS blocked_ips (
  ip TEXT PRIMARY KEY,
  reason TEXT,
  blocked_until TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS moderation_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  nickname TEXT,
  ip TEXT,
  kind TEXT NOT NULL,
  category TEXT NOT NULL,
  detail TEXT,
  image_path TEXT,
  created_at TEXT NOT NULL
);
`;

function createLocalAdapter() {
  const { DatabaseSync } = require("node:sqlite");
  const DB_DIR = path.join(__dirname, "data");
  fs.mkdirSync(DB_DIR, { recursive: true });
  const sqlite = new DatabaseSync(path.join(DB_DIR, "maguinho.db"));
  sqlite.exec("PRAGMA journal_mode = WAL;");
  sqlite.exec("PRAGMA foreign_keys = ON;");

  return {
    isRemote: false,
    async exec(sql) {
      sqlite.exec(sql);
    },
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      return {
        async get(...params) {
          return stmt.get(...params);
        },
        async all(...params) {
          return stmt.all(...params);
        },
        async run(...params) {
          const info = stmt.run(...params);
          return {
            changes: info.changes ?? 0,
            lastInsertRowid: info.lastInsertRowid ?? null,
          };
        },
      };
    },
    async init() {
      sqlite.exec(SCHEMA_SQL);
    },
  };
}

function createTursoAdapter() {
  const client = createClient({
    url: TURSO_URL,
    authToken: TURSO_TOKEN,
  });

  function splitStatements(sql) {
    return sql
      .split(";")
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && !s.toUpperCase().startsWith("PRAGMA "));
  }

  return {
    isRemote: true,
    async exec(sql) {
      const statements = splitStatements(sql);
      for (const stmt of statements) {
        await client.execute(stmt);
      }
    },
    prepare(sql) {
      return {
        async get(...params) {
          const res = await client.execute({ sql, args: params });
          return res.rows && res.rows.length > 0 ? res.rows[0] : undefined;
        },
        async all(...params) {
          const res = await client.execute({ sql, args: params });
          return res.rows || [];
        },
        async run(...params) {
          const res = await client.execute({ sql, args: params });
          return {
            changes: Number(res.rowsAffected ?? 0),
            lastInsertRowid:
              res.lastInsertRowid !== undefined && res.lastInsertRowid !== null
                ? Number(res.lastInsertRowid)
                : null,
          };
        },
      };
    },
    async init() {
      await this.exec(SCHEMA_SQL);
    },
  };
}

const db = TURSO_URL && TURSO_TOKEN ? createTursoAdapter() : createLocalAdapter();

module.exports = db;
