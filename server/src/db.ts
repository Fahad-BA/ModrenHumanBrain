// Local SQLite storage via Node's built-in node:sqlite (Node >= 22.5),
// bridged into Drizzle through its sqlite-proxy driver so the action
// handlers keep the exact same query code. No native dependencies.
//
// The database file defaults to data/modrenhumanbrain.db next to the
// project root; override with DB_PATH. Tables are created on first boot
// (empty start — no seed data). drizzle/*.sql keeps the schema history
// for reference; the DDL below is the final shape from server/src/schema.ts.

import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { drizzle } from "drizzle-orm/sqlite-proxy";
import * as schema from "./schema";

const dbPath = resolve(process.env.DB_PATH ?? "data/modrenhumanbrain.db");
mkdirSync(dirname(dbPath), { recursive: true });

const sqlite = new DatabaseSync(dbPath);
sqlite.exec("PRAGMA journal_mode = WAL;");

sqlite.exec(`
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  icon TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS ideas (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  category_id INTEGER,
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  text TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'seed',
  energy INTEGER NOT NULL DEFAULT 3,
  pinned INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS nodes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  idea_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  text TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS entities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  normalized_name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'topic',
  aliases TEXT NOT NULL DEFAULT '[]',
  category_id INTEGER,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS entities_normalized_name_idx
  ON entities (normalized_name);
CREATE TABLE IF NOT EXISTS mentions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  idea_id INTEGER NOT NULL,
  entity_id INTEGER NOT NULL,
  surface TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'auto',
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS mentions_unique_idx
  ON mentions (idea_id, entity_id, surface);
`);

type Method = "run" | "all" | "values" | "get";

function execute(sql: string, params: unknown[], method: Method): { rows: unknown[] } {
  const stmt = sqlite.prepare(sql);
  stmt.setReturnArrays(true);
  const args = params as never[];
  if (method === "run") {
    stmt.run(...args);
    return { rows: [] };
  }
  if (method === "get") {
    const row = stmt.get(...args) as unknown[] | undefined;
    return { rows: row ?? [] };
  }
  return { rows: stmt.all(...args) as unknown as unknown[][] };
}

export const db = drizzle(
  async (sql, params, method) => execute(sql, params, method),
  async (queries) => {
    sqlite.exec("BEGIN");
    try {
      const results = queries.map((q) => execute(q.sql, q.params, q.method));
      sqlite.exec("COMMIT");
      return results;
    } catch (err) {
      sqlite.exec("ROLLBACK");
      throw err;
    }
  },
  { schema },
);

export type Db = typeof db;
export { dbPath };
