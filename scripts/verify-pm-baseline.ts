/**
 * scripts/verify-pm-baseline.ts
 *
 * The "PM must not change" harness for the eng rollout. Snapshots the PM
 * surfaces, then compares after each phase — any PM difference is a bug
 * unless explicitly approved.
 *
 *   npx tsx scripts/verify-pm-baseline.ts --save    before a phase
 *   npx tsx scripts/verify-pm-baseline.ts --check   after it (exits 1 on drift)
 *
 * What it pins, and why each is enough to catch the failures that matter:
 *   - data/tolara.db: active + total role counts, distinct companies with
 *     active roles, and the last sync_runs row (a sync that touched PM
 *     abnormally shows up as count movement no export can explain)
 *   - public/data/map-data.json: sha256 + roleCount/companyCount — the
 *     single file the live board reads
 *   - public/data/match-facts.json: sha256
 *   - public/data/companies/<slug>.json: sha256 for a fixed sample —
 *     the per-company dossiers the export bakes in
 *
 * Deliberately does NOT pin anything eng: the eng family's files are
 * allowed to move every phase. Lives under .local/ (gitignored) so the
 * baseline is per-machine.
 */
import { createHash } from "node:crypto";
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import Database from "better-sqlite3";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const BASELINE_PATH = path.join(ROOT, ".local", "tmp", "pm-baseline.json");

// Fixed sample: five companies with different industries and board shapes,
// so a broken dossier export shows even if the big aggregate numbers
// happen to survive.
const SAMPLE_COMPANIES = ["stripe", "google", "anthropic", "jpmorgan-chase", "doordashusa"];

interface Baseline {
  db: {
    activeRoles: number;
    totalRoles: number;
    companiesWithActiveRoles: number;
    lastRun: { id: number; status: string; companies_synced: number } | null;
  };
  mapData: { sha: string; roleCount: number | null; companyCount: number | null } | null;
  matchFacts: { sha: string } | null;
  companies: Record<string, string | null>;
}

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function capture(): Baseline {
  // A THROWAWAY read-only connection, not getDb(): this script must never
  // create or migrate a database that isn't there.
  const dbPath = process.env.TOLARA_DB_PATH ?? path.join(ROOT, "data", "tolara.db");
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });

  const activeRoles = (
    db.prepare(`SELECT COUNT(*) AS n FROM roles WHERE status = 'active'`).get() as { n: number }
  ).n;
  const totalRoles = (db.prepare(`SELECT COUNT(*) AS n FROM roles`).get() as { n: number }).n;
  const companiesWithActiveRoles = (
    db.prepare(`SELECT COUNT(DISTINCT company_id) AS n FROM roles WHERE status = 'active'`).get() as {
      n: number;
    }
  ).n;
  const lastRun = db
    .prepare(
      `SELECT id, status, companies_synced FROM sync_runs ORDER BY id DESC LIMIT 1`,
    )
    .get() as Baseline["db"]["lastRun"];
  db.close();

  const mapDataPath = path.join(ROOT, "public", "data", "map-data.json");
  let mapData: Baseline["mapData"] = null;
  if (existsSync(mapDataPath)) {
    const parsed = JSON.parse(readFileSync(mapDataPath, "utf-8")) as {
      roleCount?: number;
      companyCount?: number;
    };
    mapData = {
      sha: sha256(mapDataPath),
      roleCount: parsed.roleCount ?? null,
      companyCount: parsed.companyCount ?? null,
    };
  }

  const matchFactsPath = path.join(ROOT, "public", "data", "match-facts.json");
  const matchFacts: Baseline["matchFacts"] = existsSync(matchFactsPath) ? { sha: sha256(matchFactsPath) } : null;

  const companies: Record<string, string | null> = {};
  for (const slug of SAMPLE_COMPANIES) {
    const file = path.join(ROOT, "public", "data", "companies", `${slug}.json`);
    companies[slug] = existsSync(file) ? sha256(file) : null;
  }

  return { db: { activeRoles, totalRoles, companiesWithActiveRoles, lastRun }, mapData, matchFacts, companies };
}

const args = process.argv.slice(2);

if (args.includes("--save")) {
  const baseline = capture();
  writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + "\n");
  console.log(`PM baseline saved to ${BASELINE_PATH}`);
  console.log(
    `  db: ${baseline.db.activeRoles} active / ${baseline.db.totalRoles} total roles, ` +
      `${baseline.db.companiesWithActiveRoles} companies hiring`,
  );
  console.log(
    `  map-data.json: roleCount=${baseline.mapData?.roleCount ?? "?"} ` +
      `companyCount=${baseline.mapData?.companyCount ?? "?"}`,
  );
  process.exit(0);
}

if (args.includes("--check")) {
  if (!existsSync(BASELINE_PATH)) {
    console.error(`No baseline at ${BASELINE_PATH} — run with --save first.`);
    process.exit(1);
  }
  const before = JSON.parse(readFileSync(BASELINE_PATH, "utf-8")) as Baseline;
  const after = capture();

  let failures = 0;
  const expect = (label: string, a: unknown, b: unknown) => {
    if (String(a) !== String(b)) {
      failures += 1;
      console.error(`  PM DRIFT: ${label}: baseline=${a} now=${b}`);
    }
  };

  expect("db.activeRoles", before.db.activeRoles, after.db.activeRoles);
  expect("db.totalRoles", before.db.totalRoles, after.db.totalRoles);
  expect("db.companiesWithActiveRoles", before.db.companiesWithActiveRoles, after.db.companiesWithActiveRoles);
  expect("db.lastRun.id", before.db.lastRun?.id ?? null, after.db.lastRun?.id ?? null);
  expect("db.lastRun.status", before.db.lastRun?.status ?? null, after.db.lastRun?.status ?? null);
  expect(
    "db.lastRun.companies_synced",
    before.db.lastRun?.companies_synced ?? null,
    after.db.lastRun?.companies_synced ?? null,
  );
  expect("map-data.json sha", before.mapData?.sha ?? null, after.mapData?.sha ?? null);
  expect("map-data.json roleCount", before.mapData?.roleCount ?? null, after.mapData?.roleCount ?? null);
  expect("map-data.json companyCount", before.mapData?.companyCount ?? null, after.mapData?.companyCount ?? null);
  expect("match-facts.json sha", before.matchFacts?.sha ?? null, after.matchFacts?.sha ?? null);
  for (const slug of Object.keys(before.companies)) {
    expect(`companies/${slug}.json sha`, before.companies[slug], after.companies[slug]);
  }

  if (failures > 0) {
    console.error(`PM baseline check FAILED: ${failures} difference(s) — a PM surface moved.`);
    process.exit(1);
  }
  console.log(
    `PM baseline check passed: ${after.db.activeRoles} active roles, map-data sha ${after.mapData?.sha.slice(0, 12)}…, ` +
      `${Object.keys(after.companies).length} company files pinned.`,
  );
  process.exit(0);
}

console.error(`Usage: npx tsx scripts/verify-pm-baseline.ts --save | --check`);
process.exit(1);
