// Database connection. Real Postgres when DATABASE_URL is set; otherwise PGlite,
// which is Postgres running inside Node, so the project works with no setup.
import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

export interface Db {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  close(): Promise<void>;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS matches (
     id   TEXT PRIMARY KEY,
     name TEXT NOT NULL
   )`,
  // The primary key means one match can never have two balls with the same number.
  `CREATE TABLE IF NOT EXISTS balls (
     match_id      TEXT NOT NULL REFERENCES matches(id),
     seq           INTEGER NOT NULL,
     game          INTEGER NOT NULL,
     innings       INTEGER NOT NULL,
     over          INTEGER NOT NULL,
     data          JSONB NOT NULL,
     commentary    TEXT NOT NULL,
     commentary_by TEXT NOT NULL,
     created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
     PRIMARY KEY (match_id, seq)
   )`,
  `CREATE TABLE IF NOT EXISTS users (
     id            INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     email         TEXT NOT NULL UNIQUE,
     name          TEXT NOT NULL,
     role          TEXT NOT NULL CHECK (role IN ('fan', 'admin')),
     password_hash TEXT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS sessions (
     token_hash TEXT PRIMARY KEY,
     user_id    INTEGER NOT NULL REFERENCES users(id),
     expires_at TIMESTAMPTZ NOT NULL
   )`,
  // The primary key means one fan can never predict the same over twice.
  // `points` stays empty until that over has been bowled.
  `CREATE TABLE IF NOT EXISTS predictions (
     match_id   TEXT NOT NULL REFERENCES matches(id),
     game       INTEGER NOT NULL,
     innings    INTEGER NOT NULL,
     over       INTEGER NOT NULL,
     user_id    INTEGER NOT NULL REFERENCES users(id),
     bucket     TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
     points     INTEGER,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     PRIMARY KEY (match_id, game, innings, over, user_id)
   )`,
  `CREATE INDEX IF NOT EXISTS predictions_waiting ON predictions (match_id) WHERE points IS NULL`,
  `CREATE TABLE IF NOT EXISTS chat_messages (
     id         INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     match_id   TEXT NOT NULL REFERENCES matches(id),
     user_id    INTEGER NOT NULL REFERENCES users(id),
     text       TEXT NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE TABLE IF NOT EXISTS innings_summaries (
     match_id   TEXT NOT NULL REFERENCES matches(id),
     game       INTEGER NOT NULL,
     innings    INTEGER NOT NULL,
     headline   TEXT NOT NULL,
     highlights JSONB NOT NULL,
     written_by TEXT NOT NULL,
     PRIMARY KEY (match_id, game, innings)
   )`,
];

const RETRY_MS = 5000;

function realPostgres(url: string): Db {
  // The time limits mean a stuck database gives an error after 5 seconds instead of hanging for ever.
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    connectionTimeoutMillis: 5000,
    query_timeout: 5000,
    keepAlive: true,
  });
  // When the database restarts, its idle connections break. Without this listener,
  // that error would stop our whole server. The pool opens new connections by itself.
  pool.on("error", (err) => console.error("database connection lost:", err.message));
  return { query: (sql, params) => pool.query(sql, params as any[]) as any, close: () => pool.end() };
}

function localDatabase(dir?: string): Db {
  const lite = new PGlite(dir); // no folder = memory only, used by the tests
  return { query: (sql, params) => lite.query(sql, params as any[]) as any, close: () => lite.close() };
}

export async function openDb(url = process.env.DATABASE_URL, localDir?: string): Promise<Db> {
  const db = url ? realPostgres(url) : localDatabase(localDir);
  // On a host, the database may still be starting when we start. Keep trying; never give up.
  for (;;) {
    try {
      for (const statement of SCHEMA) await db.query(statement);
      return db;
    } catch (err) {
      if (!url) throw err;
      console.error(`database not ready (${(err as Error).message}). Trying again in 5 seconds.`);
      await new Promise((wait) => setTimeout(wait, RETRY_MS));
    }
  }
}
