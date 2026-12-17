/**
 * db/maintain.ts
 * Nightly housekeeping for the engineering family's database, run by the
 * workflow right before the file is uploaded as the `eng-db` GitHub
 * Release asset.
 *
 *   1. Prune closed eng roles older than 60 days (decided December 2026):
 *      full descriptions are kept, so the file needs a bound on history
 *      instead. 60 days keeps every consumer whole — ghost flags need
 *      ACTIVE roles' first_seen_at (90-day ghosts included), the change
 *      feed looks back 7 days, and a company hiring-pulse chart gets
 *      ~8 weeks of closed-role history.
 *   2. wal_checkpoint(TRUNCATE) + VACUUM, so the uploaded .db is compact
 *      and self-contained: no -wal/-shm side files needed to read it,
 *      and freed pages actually leave the file (SQLite never shrinks on
 *      its own).
 *
 * The PM database is never touched by this script.
 *
 * Usage: npm run db:maintain:eng
 */
import { getDb } from "./client.js";

function main() {
  const db = getDb("eng");

  const prune = db.prepare(
    `DELETE FROM roles WHERE status = 'closed' AND last_seen_at < datetime('now', '-60 days')`,
  );
  const pruned = prune.run().changes;
  // role_locations/role_sources/role_enrichments follow via ON DELETE
  // CASCADE (schema.sql).

  // Fold the WAL into the main file, then rewrite it without the holes
  // the prune left.
  db.pragma("wal_checkpoint(TRUNCATE)");
  db.exec("VACUUM");

  const counts = db
    .prepare(`SELECT status, COUNT(*) AS n FROM roles GROUP BY status`)
    .all() as Array<{ status: string; n: number }>;
  const active = counts.find((c) => c.status === "active")?.n ?? 0;
  const closed = counts.find((c) => c.status === "closed")?.n ?? 0;
  console.log(
    `[eng] maintained: pruned ${pruned} closed roles older than 60 days; ` +
      `${active} active + ${closed} closed remain; checkpointed and VACUUMed`,
  );
}

main();
