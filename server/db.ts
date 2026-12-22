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
     match_id   TEXT NOT NULL REFERENCES matches(id),
     seq        INTEGER NOT NULL,
     game       INTEGER NOT NULL,
     innings    INTEGER NOT NULL,
     over       INTEGER NOT NULL,
     data       JSONB NOT NULL,
     commentary TEXT,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     PRIMARY KEY (match_id, seq)
   )`,
  `CREATE INDEX IF NOT EXISTS balls_by_game ON balls (match_id, game, seq)`,
];

export async function openDb(url = process.env.DATABASE_URL, localDir?: string): Promise<Db> {
  let db: Db;
  if (url) {
    const pool = new pg.Pool({ connectionString: url, max: 10 });
    db = { query: (sql, params) => pool.query(sql, params as any[]) as any, close: () => pool.end() };
  } else {
    const lite = new PGlite(localDir); // no folder = memory only, used by the tests
    db = { query: (sql, params) => lite.query(sql, params as any[]) as any, close: () => lite.close() };
  }
  for (const statement of SCHEMA) await db.query(statement);
  return db;
}
