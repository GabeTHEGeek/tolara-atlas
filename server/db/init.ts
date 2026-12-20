/**
 * db/init.ts
 * Runs schema.sql against the local SQLite database, creating it if it
 * doesn't exist. Safe to re-run — every CREATE is IF NOT EXISTS. Also
 * applies small additive migrations (new nullable columns) for databases
 * created before those columns existed, so an existing data/tolara.db
 * doesn't need to be deleted and rebuilt.
 *
 * CREATE TABLE IF NOT EXISTS can't widen a CHECK constraint on a table
 * that's already there, though -- when company_sources.platform's allowed
 * values grow (workday/paylocity/icims added alongside the original
 * greenhouse/ashby/lever/bamboohr/gem), an existing database keeps the OLD,
 * narrower constraint forever unless something rebuilds the table.
 * migrateCompanySourcesPlatformCheck below is that something: SQLite has no
 * ALTER TABLE ... DROP CONSTRAINT, so it renames the table, recreates it
 * from the current schema.sql definition, copies every row across, and
 * drops the renamed original, all inside one transaction.
 *
 * Usage: npm run db:init
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type Database from "better-sqlite3";
import { getDb, dbPath } from "./client.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

interface Migration {
  table: string;
  column: string;
  definition: string;
}

// Additive-only: new nullable/default-bearing columns for tables that may
// already exist from before this column was introduced. SQLite's ALTER
// TABLE ADD COLUMN can't be expressed as "IF NOT EXISTS", so this checks
// PRAGMA table_info first and skips columns that already exist.
const MIGRATIONS: Migration[] = [
  { table: "roles", column: "resolved_city", definition: "TEXT" },
  { table: "roles", column: "resolved_state", definition: "TEXT" },
  { table: "roles", column: "latitude", definition: "REAL" },
  { table: "roles", column: "longitude", definition: "REAL" },
  { table: "roles", column: "geocoded_at", definition: "TEXT" },
  { table: "role_locations", column: "is_remote", definition: "INTEGER NOT NULL DEFAULT 0" },
  { table: "roles", column: "salary_period", definition: "TEXT" },
];

function applyMigrations(db: Database.Database) {
  for (const { table, column, definition } of MIGRATIONS) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (columns.some((c) => c.name === column)) continue;
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    console.log(`  migrated: added ${table}.${column}`);
  }
}

/**
 * One-time backfill for eng_query_first_run on databases created before
 * the table existed (December 19, phase 6+). The sync now records each
 * platform's first eng-query run explicitly; this migration reconstructs
 * that record for the six keyword-searched platforms from what we know:
 * the phase-4 nightly (the first sync whose eng role counts at those
 * platforms jumped far beyond the seed's incidental PM-search matches)
 * is the first eng-query run. Detected by the count jump — a heuristic
 * used ONLY here, never at export time (the table is the source of
 * truth from now on). New databases get the table populated by the
 * sync's first run automatically.
 */
const KEYWORD_SEARCHED = ["amazon", "microsoft", "google", "meta", "apple", "oracle"] as const;

function backfillEngQueryBaselines(db: Database.Database) {
  const existing = db
    .prepare(`SELECT COUNT(*) AS n FROM eng_query_first_run`)
    .get() as { n: number };
  if (existing.n > 0) return; // already populated — nothing to do

  const runs = db
    .prepare(`SELECT id, started_at FROM sync_runs ORDER BY id`)
    .all() as Array<{ id: number; started_at: string }>;
  if (runs.length === 0) return;

  const runOf = (ts: string): number => {
    let run = runs[0]?.id ?? 0;
    for (const r of runs) {
      if (r.started_at <= ts) run = r.id;
      else break;
    }
    return run;
  };

  // All six platforms' eng queries went live in the same commit, so the
  // backfill finds the eng-query-start run from whichever platform shows
  // the clearest count jump, then applies that run to all six. Oracle's
  // jump is only 1.17x (its PM keyword "product" already matched hundreds
  // of eng titles in the seed), so a per-platform detection would
  // wrongly assign it to the seed; using the consensus run is correct.
  let engQueryStartRun: number | null = null;
  for (const platform of KEYWORD_SEARCHED) {
    const counts = db
      .prepare(`SELECT first_seen_at FROM roles WHERE platform = ? AND status = 'active'`)
      .all(platform) as Array<{ first_seen_at: string }>;
    if (counts.length === 0) continue;
    const perRun = new Map<number, number>();
    for (const row of counts) {
      const id = runOf(row.first_seen_at);
      perRun.set(id, (perRun.get(id) ?? 0) + 1);
    }
    const ordered = [...perRun.entries()].sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < ordered.length; i++) {
      if (ordered[i][1] > (ordered[i - 1][1] ?? 0) * 2) {
        const candidate = ordered[i][0];
        if (engQueryStartRun === null || candidate < engQueryStartRun) {
          engQueryStartRun = candidate;
        }
        break;
      }
    }
  }
  // Fallback: the first run (new databases get the table populated by
  // the sync itself, so this only applies to pre-existing DBs with no
  // detectable jump — meaning the eng queries were there from the start).
  const baselineRun = engQueryStartRun ?? runs[0]?.id ?? 0;
  for (const platform of KEYWORD_SEARCHED) {
    db.prepare(`INSERT OR IGNORE INTO eng_query_first_run (platform, run_id) VALUES (?, ?)`).run(platform, baselineRun);
    console.log(`  migrated: eng_query_first_run ${platform} -> run #${baselineRun}`);
  }
}

// The full, current set of allowed company_sources.platform values, kept in
// sync with schema.sql's CHECK constraint by hand (there are only ever a
// handful of ATS adapters, so duplicating the list here beats parsing SQL).
const COMPANY_SOURCES_PLATFORMS = [
  "greenhouse",
  "ashby",
  "lever",
  "bamboohr",
  "workday",
  "paylocity",
  "icims",
  "tiktok",
  "apple",
  "meta",
  "eightfold",
  "atlassian",
  "amazon",
  "microsoft",
  "booking",
  "smartrecruiters",
  "oracle",
  "google",
  "gem",
  "jobvite",
] as const;

/**
 * Rebuilds company_sources in place if its existing CHECK constraint is
 * missing any current platform (detected by checking sqlite_master's stored
 * CREATE TABLE text rather than trying to introspect the CHECK expression
 * itself, which SQLite doesn't expose structurally). A no-op on a fresh
 * database, where schema.sql's CREATE TABLE IF NOT EXISTS above already
 * created the table with the up-to-date constraint.
 */
function migrateCompanySourcesPlatformCheck(db: Database.Database) {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'company_sources'")
    .get() as { sql: string } | undefined;
  if (!row) return; // table doesn't exist yet -- schema.exec above will have just created it correctly

  const missing = COMPANY_SOURCES_PLATFORMS.filter((p) => !row.sql.includes(`'${p}'`));
  if (missing.length === 0) return;

  console.log(`  migrating: company_sources.platform CHECK constraint (adding ${missing.join(", ")})`);
  const platformList = COMPANY_SOURCES_PLATFORMS.map((p) => `'${p}'`).join(", ");
  db.exec(`
    BEGIN;
    ALTER TABLE company_sources RENAME TO company_sources_old;
    CREATE TABLE company_sources (
      id            INTEGER PRIMARY KEY,
      company_id    INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
      platform      TEXT NOT NULL CHECK (platform IN (${platformList})),
      token         TEXT NOT NULL,
      status        TEXT NOT NULL DEFAULT 'unverified' CHECK (status IN ('verified', 'unverified', 'failed')),
      last_checked  TEXT,
      notes         TEXT,
      UNIQUE (platform, token)
    );
    INSERT INTO company_sources (id, company_id, platform, token, status, last_checked, notes)
      SELECT id, company_id, platform, token, status, last_checked, notes FROM company_sources_old;
    DROP TABLE company_sources_old;
    CREATE INDEX IF NOT EXISTS company_sources_company_idx ON company_sources(company_id);
    CREATE INDEX IF NOT EXISTS company_sources_status_idx ON company_sources(status);
    COMMIT;
  `);
}

function initializeFamily(db: Database.Database, schema: string, family: string, dbFile: string) {
  db.exec(schema);
  migrateCompanySourcesPlatformCheck(db);
  applyMigrations(db);
  if (family === "eng") backfillEngQueryBaselines(db);
  console.log(`Initialized ${family} database at ${dbFile}`);
}

function main() {
  const schemaPath = path.join(__dirname, "schema.sql");
  const schema = readFileSync(schemaPath, "utf-8");

  // Both families share one schema.sql: the eng database (phase 3 of the
  // eng rollout) mirrors the PM tables exactly — companies, company_sources
  // and company_board_locations are copied in by the sync as a read-only
  // mirror, roles/role_locations/enrichments are the eng family's own.
  initializeFamily(getDb("pm"), schema, "pm", dbPath("pm"));
  initializeFamily(getDb("eng"), schema, "eng", dbPath("eng"));
}

main();
