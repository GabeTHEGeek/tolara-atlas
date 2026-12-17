/**
 * db/client.ts
 * The per-family SQLite connections. "pm" is data/tolara.db — the only
 * committed database, unchanged since before the eng family existed, and
 * the default for every caller that doesn't say otherwise. "eng" is
 * data/tolara-eng.db, which the nightly workflow ships as a GitHub
 * Release asset instead of a repo file (GitHub rejects files over 100 MB,
 * and the eng family's role volume would cross it; see
 * .github/workflows/sync.yml and db/maintain.ts).
 *
 * Local dev only for now — swap this file out (or branch on an env var)
 * if/when this moves to a hosted SQLite-compatible service like Turso or
 * Cloudflare D1.
 */

import Database from "better-sqlite3";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** The role families the pipeline knows about. Filters, databases and
 * (from phase 5 on) exports are all parameterized by this. */
export type RoleFamily = "pm" | "eng";

export const FAMILIES: readonly RoleFamily[] = ["pm", "eng"];

// Repo-root/data/<family>.db, overridable for tests or alternate
// environments. The PM path keeps its original variable name (its README
// and test habits reference it); eng gets the parallel one.
function defaultPath(family: RoleFamily): string {
  const file = family === "pm" ? "tolara.db" : "tolara-eng.db";
  return path.join(__dirname, "..", "..", "data", file);
}

function pathFor(family: RoleFamily): string {
  if (family === "pm") return process.env.TOLARA_DB_PATH ?? defaultPath("pm");
  return process.env.TOLARA_ENG_DB_PATH ?? defaultPath("eng");
}

/** The PM database's path — exported for logging and diagnostics, as before. */
export const DB_PATH = pathFor("pm");

/** Every family's path, for init/maintain logging. */
export function dbPath(family: RoleFamily): string {
  return pathFor(family);
}

const dbs = new Map<RoleFamily, Database.Database>();

/** The shared connection for a family. PM callers with no argument get the
 * same single connection getDb() always returned; eng is a separate handle
 * on a separate file, never a second connection to the PM database. */
export function getDb(family: RoleFamily = "pm"): Database.Database {
  let db = dbs.get(family);
  if (db) return db;
  db = new Database(pathFor(family));
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  dbs.set(family, db);
  return db;
}
