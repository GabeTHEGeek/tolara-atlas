/**
 * ingestion/sync.ts
 * Daily ingestion entry point. Loads verified companies from
 * data/companies.csv, fetches current postings per ATS platform — once
 * per board, unfiltered — then classifies each posting into the two role
 * families and upserts each family into its own SQLite database with
 * content-hash diffing so a re-sync can tell "this posting changed" from
 * "still the same, still open."
 *
 *   pm  → matchesProductManagerFilter → data/tolara.db (unchanged since
 *         before the eng family existed)
 *   eng → matchesEngineeringFilter    → data/tolara-eng.db, strict mode
 *         for companies in company-categories.json's `hardware` category
 *
 * The eng family mirrors companies, company_sources and
 * company_board_locations from the PM database (the single source of
 * truth for company data) so its database is self-contained, then shares
 * the exact same upsert SQL via createRoleWriter/upsertRoles — one code
 * path, two handles. An eng-side failure is caught per platform and
 * recorded in the eng database's sync_runs: the PM sync and its commit
 * must never be hostage to the newer family.
 *
 * Usage: npm run sync [--platforms=workday,oracle]
 */

import { createHash } from "node:crypto";
import { PAY_FROM_DETAIL_PAGE, paysOnCompanySite } from "./payOnCompanySite.js";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { parseSalary, type ParsedSalary } from "./salary.js";
import { extractSalary } from "./extract.js";
import type Database from "better-sqlite3";

import { getDb } from "../db/client.js";
import { parseCompaniesCsv, SUPPORTED_PLATFORMS, type CompanyRow, type Platform } from "./csv.js";
import { searchGreenhouse } from "./sources/greenhouse.js";
import { searchAshby } from "./sources/ashby.js";
import { searchLever } from "./sources/lever.js";
import { searchBambooHr } from "./sources/bamboohr.js";
import { searchWorkday } from "./sources/workday.js";
import { searchPaylocity } from "./sources/paylocity.js";
import { searchIcims } from "./sources/icims.js";
import { searchJobvite } from "./sources/jobvite.js";
import { searchTikTok } from "./sources/tiktok.js";
import { searchApple } from "./sources/apple.js";
import { searchMeta } from "./sources/meta.js";
import { searchEightfold } from "./sources/eightfold.js";
import { searchAtlassian } from "./sources/atlassian.js";
import { searchAmazon } from "./sources/amazon.js";
import { searchMicrosoft } from "./sources/microsoft.js";
import { searchBooking } from "./sources/booking.js";
import { searchSmartRecruiters } from "./sources/smartrecruiters.js";
import { searchOracle } from "./sources/oracle.js";
import { searchGoogle } from "./sources/google.js";
import { matchesProductManagerFilter } from "./filters/productManager.js";
import { matchesEngineeringFilter } from "./filters/engineering.js";
import type { RawJob, SearchMeta } from "./sources/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMPANIES_CSV_PATH = path.join(__dirname, "..", "..", "data", "companies.csv");
const CATEGORIES_PATH = path.join(__dirname, "..", "..", "data", "company-categories.json");

// Per-board result cap. This now caps the UNFILTERED fetch (see
// fetchPlatform below) — boards are per-company, so even a generous cap
// like this just bounds a pathological case (a board with thousands of
// postings) from dominating one sync run; it's not the PM filter.
const PER_BOARD_LIMIT = 500;

function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Companies in company-categories.json's `hardware` category, whose
 * boards are majority physical-domain "engineers" (SpaceX, Anduril,
 * Rocket Lab, …). The eng filter runs in strict mode for them — see
 * filters/engineering.ts. Loaded leniently: this is an eng-only input,
 * so a broken/missing categories file must never fail the PM sync; the
 * warning says the eng board ran broad, which is the honest degradation.
 */
function loadHardwareSlugs(): Set<string> {
  try {
    const parsed = JSON.parse(readFileSync(CATEGORIES_PATH, "utf-8")) as {
      categories: Array<{ id: string; companies?: string[] }>;
    };
    return new Set(parsed.categories.find((c) => c.id === "hardware")?.companies ?? []);
  } catch (err) {
    console.warn(
      `[eng] WARNING: could not read ${CATEGORIES_PATH} (${err instanceof Error ? err.message : err}); ` +
        `eng classification ran in broad mode everywhere`,
    );
    return new Set();
  }
}

interface RoleCounters {
  inserted: number;
  updated: number;
  closed: number;
  salariesRepaired: number;
  postedAtRepaired: number;
}

interface RoleWriter {
  getRole: Database.Statement;
  insertRole: Database.Statement;
  touchRole: Database.Statement;
  updateRole: Database.Statement;
  repairSalary: Database.Statement;
  closeStaleRoles: Database.Statement;
  repairPostedAt: Database.Statement;
}

/**
 * The per-family role statements, built from one set of SQL strings for
 * whichever database handle is passed in. Both families upsert through
 * this factory — the eng database (phase 3) is the second user, not a
 * fork of the logic. The SQL is verbatim what each statement held when
 * the PM family was the only one.
 */
function createRoleWriter(db: Database.Database): RoleWriter {
  const getRole = db.prepare(`
    SELECT id, content_hash, status, posted_at, salary_min, salary_max, salary_currency, salary_period
    FROM roles WHERE company_id = ? AND source_job_id = ?
  `);
  const insertRole = db.prepare(`
    INSERT INTO roles (
      company_id, source_job_id, platform, title, description, location,
      salary_min, salary_max, salary_currency, salary_period, category, url, posted_at,
      content_hash, status
    ) VALUES (
      @companyId, @sourceJobId, @platform, @title, @description, @location,
      @salaryMin, @salaryMax, @salaryCurrency, @salaryPeriod, @category, @url, @postedAt,
      @contentHash, 'active'
    )
  `);
  const touchRole = db.prepare(`
    UPDATE roles SET last_seen_at = datetime('now'), status = 'active' WHERE id = ?
  `);
  // Resets geocoded_at/resolved_city/resolved_state/latitude/longitude to
  // NULL whenever content_hash actually changed -- that's the ONLY thing
  // that makes geocode.ts (which only looks at roles WHERE geocoded_at IS
  // NULL) re-resolve a role whose location text changed since the last
  // sync, rather than leaving it pointed at a now-stale city forever. The
  // role's role_locations rows are separately cleared and rebuilt by
  // geocode.ts itself once it reprocesses the role.
  // A board that sends no description (Workday's list endpoint) keeps the
  // one fetchDescriptions.ts stored, rather than blanking it each sync --
  // and, the same way, keeps the pay band read from that text when the
  // board sends neither pay nor text (keepSalary).
  const updateRole = db.prepare(`
    UPDATE roles SET
      title = @title,
      description = CASE WHEN length(@description) = 0 THEN description ELSE @description END,
      location = @location,
      salary_min = CASE WHEN @salaryMin IS NULL AND @keepSalary = 1 THEN salary_min ELSE @salaryMin END,
      salary_max = CASE WHEN @salaryMin IS NULL AND @keepSalary = 1 THEN salary_max ELSE @salaryMax END,
      salary_currency = CASE WHEN @salaryMin IS NULL AND @keepSalary = 1 THEN salary_currency ELSE @salaryCurrency END,
      salary_period = CASE WHEN @salaryMin IS NULL AND @keepSalary = 1 THEN salary_period ELSE @salaryPeriod END,
      category = @category, url = @url, posted_at = @postedAt,
      content_hash = @contentHash, last_seen_at = datetime('now'), status = 'active',
      geocoded_at = NULL, resolved_city = NULL, resolved_state = NULL, latitude = NULL, longitude = NULL
    WHERE id = @id
  `);
  // Salary repair for a posting whose text is byte-identical to last time
  // (so content_hash matches and updateRole never runs) but whose stored
  // numbers were produced by an older, worse parser. Without this, every
  // role mis-parsed before the K-suffix fix would keep its wrong band
  // until the board happened to re-word the posting. Deliberately narrow:
  // it touches only the salary columns, never content_hash or the
  // geocoding fields.
  const repairSalary = db.prepare(`
    UPDATE roles SET
      salary_min = @salaryMin, salary_max = @salaryMax,
      salary_currency = @salaryCurrency, salary_period = @salaryPeriod
    WHERE id = @id
  `);
  const closeStaleRoles = db.prepare(`
    UPDATE roles SET status = 'closed'
    WHERE company_id = ? AND status = 'active' AND last_seen_at < datetime('now', '-1 day')
  `);
  // Posted-date repair, deliberately narrow like repairSalary: when a
  // board's current date statement for an unchanged posting differs from
  // what we stored, only posted_at moves — never content_hash, never the
  // geocoding fields. This is how the stored dates backfill after a
  // reader fix (Greenhouse's first_published switch, December 2026):
  // every board is re-read the very next sync, so wrong dates correct
  // themselves in one night instead of persisting until each posting's
  // text happens to change. Boards that send no date are skipped rather
  // than blanking a stored value.
  const repairPostedAt = db.prepare(`
    UPDATE roles SET posted_at = ? WHERE id = ?
  `);
  return { getRole, insertRole, touchRole, updateRole, repairSalary, closeStaleRoles, repairPostedAt };
}

/**
 * Upserts one board's jobs for one family — the same insert / hash-change
 * update / touch / salary-repair ladder both families run. Extracted when
 * the eng family (phase 3) needed the identical path against a second
 * database handle; the PM flow below calls it with the same jobs, in the
 * same order, as before.
 */
function upsertRoles(writer: RoleWriter, jobs: RawJob[], companyId: number, platform: string, counters: RoleCounters): void {
  for (const job of jobs) {
    const hash = contentHash(job);
    // Boards without a pay field (Amazon) may still state it in the
    // text they list -- the same text fetchDescriptions.ts re-reads.
    const salary = parseSalary(job.salary || extractSalary(job.description));
    const { min, max, currency } = salary;
    const existingRole = writer.getRole.get(companyId, job.id) as
      | {
          id: number;
          content_hash: string;
          status: string;
          posted_at: string | null;
          salary_min: number | null;
          salary_max: number | null;
          salary_currency: string | null;
          salary_period: string | null;
        }
      | undefined;

    if (!existingRole) {
      writer.insertRole.run({
        companyId,
        sourceJobId: job.id,
        platform,
        title: job.title,
        description: job.description,
        location: job.location,
        salaryMin: min,
        salaryMax: max,
        salaryCurrency: currency,
        salaryPeriod: salary.period,
        category: job.category,
        url: job.url,
        postedAt: job.published || null,
        contentHash: hash,
      });
      counters.inserted += 1;
    } else if (existingRole.content_hash !== hash) {
      writer.updateRole.run({
        id: existingRole.id,
        title: job.title,
        description: job.description,
        location: job.location,
        salaryMin: min,
        salaryMax: max,
        salaryCurrency: currency,
        salaryPeriod: salary.period,
        category: job.category,
        url: job.url,
        postedAt: job.published || null,
        contentHash: hash,
        keepSalary: keepsStoredSalary(job) ? 1 : 0,
      });
      counters.updated += 1;
    } else {
      writer.touchRole.run(existingRole.id);
      if (salariesDiffer(existingRole, salary) && !(min == null && keepsStoredSalary(job))) {
        writer.repairSalary.run({
          id: existingRole.id,
          salaryMin: min,
          salaryMax: max,
          salaryCurrency: currency,
          salaryPeriod: salary.period,
        });
        counters.salariesRepaired += 1;
      }
      // The board's current date statement wins when it differs from what
      // we stored (see repairPostedAt in createRoleWriter): this is the
      // backfill path for reader date fixes. Only when the board sent one.
      if (job.published && job.published !== existingRole.posted_at) {
        writer.repairPostedAt.run(job.published, existingRole.id);
        counters.postedAtRepaired += 1;
      }
    }
  }
}

// `location` is included alongside title/description/salary so an adapter
// improvement that changes what location text a role reports (e.g.
// workday.ts's locationFromExternalPath fix) is picked up as a real change
// on the next sync instead of being silently invisible -- content_hash
// staying the same means updateRole never runs and the role's stale
// location/geocoding sits there forever. See updateRole below for the
// other half of this: a changed hash also needs to clear geocoded_at so
// geocode.ts actually re-resolves it rather than skipping an already-
// geocoded role.
function salariesDiffer(
  stored: { salary_min: number | null; salary_max: number | null; salary_currency: string | null; salary_period: string | null },
  parsed: ParsedSalary,
): boolean {
  return (
    stored.salary_min !== parsed.min ||
    stored.salary_max !== parsed.max ||
    stored.salary_currency !== parsed.currency ||
    stored.salary_period !== parsed.period
  );
}

// A posting listed with neither pay nor full text (Workday, Microsoft, Meta
// and the other boards fetchDescriptions.ts fills in; iCIMS lists a short
// snippet) can't say its pay is gone: its band, if any, was read from the
// text fetched afterwards. Left to the repair below, every sync blanked
// those bands again. 200 is fetchDescriptions.ts's "missing text" bar.
// The same goes for boards whose pay is read from somewhere other than the
// listing's text -- each posting's detail page (Apple, Meta) or the
// company's own careers site (Stripe) -- see payOnCompanySite.ts.
function keepsStoredSalary(job: RawJob): boolean {
  if (job.salary !== "") return false;
  return job.description.length < 200 || PAY_FROM_DETAIL_PAGE.includes(job.source) || paysOnCompanySite(job.url);
}

function contentHash(job: RawJob): string {
  return createHash("sha256").update(`${job.title}\n${job.description}\n${job.salary}\n${job.location}`).digest("hex");
}

/**
 * Fetches EVERY posting from each board, unfiltered — no title include/
 * exclude passed to the adapter at all. PM classification happens
 * afterward via matchesProductManagerFilter, so tuning that function
 * changes what the next sync stores without touching these adapters.
 */
const ALL_PLATFORMS: readonly Platform[] = SUPPORTED_PLATFORMS;

// Boards big enough that PER_BOARD_LIMIT would cut off real roles.
// Greenhouse returns a whole board in one request and caps before the PM
// filter, so Anduril (2,600 postings) and SpaceX (3,200) need the room. TikTok
// is one company with ~4,300 postings worldwide, and the cap is applied
// before the PM filter, so 500 would keep an arbitrary eighth of them.
// Oracle boards search one loose keyword, best matches first: JPMorgan's
// "product" matches thousands, with PM and Product Owner titles spread
// through the first ~1,000 (sources/oracle.ts).
//
// Phase 4 (December 2026): the keyword boards now also run each family's
// eng searches, so these caps cover the merged pool both families
// classify from. Sized from live probes: Amazon's PM search is ~480
// postings and its eng search (10,000 cap, approved) several thousand;
// Microsoft's three searches are ~420 + ~480 + a smaller data set;
// Google's quoted phrases are ~170 + ~350 + ~370 overlapping; Apple's
// PM phrases ~70 total plus eng phrases ~800; Meta's phrases each return
// their whole match set in one response; Oracle runs its PM keyword plus
// "engineer" per row.
const PER_BOARD_LIMIT_OVERRIDES: Partial<Record<Platform, number>> = {
  tiktok: 10000,
  eightfold: 2000,
  amazon: 10500,
  microsoft: 2000,
  oracle: 3000,
  meta: 5000,
  greenhouse: 5000,
  google: 2000,
  apple: 2000,
};

async function fetchPlatform(platform: Platform, boards: string[]): Promise<{ jobs: RawJob[]; meta: SearchMeta }> {
  const options = { boards, limit: PER_BOARD_LIMIT_OVERRIDES[platform] ?? PER_BOARD_LIMIT };
  switch (platform) {
    case "greenhouse":
      return searchGreenhouse("", options);
    case "ashby":
      return searchAshby("", options);
    case "lever":
      return searchLever("", options);
    case "bamboohr":
      return searchBambooHr("", options);
    case "workday":
      return searchWorkday("", options);
    case "paylocity":
      return searchPaylocity("", options);
    case "icims":
      return searchIcims("", options);
    case "jobvite":
      return searchJobvite("", options);
    case "tiktok":
      return searchTikTok("", options);
    case "apple":
      return searchApple("", options);
    case "meta":
      return searchMeta("", options);
    case "eightfold":
      return searchEightfold("", options);
    case "atlassian":
      return searchAtlassian("", options);
    case "amazon":
      return searchAmazon("", options);
    case "microsoft":
      return searchMicrosoft("", options);
    case "booking":
      return searchBooking("", options);
    case "smartrecruiters":
      return searchSmartRecruiters("", options);
    case "oracle":
      return searchOracle("", options);
    case "google":
      return searchGoogle("", options);
  }
}

async function main() {
  const db = getDb();
  const dbEng = getDb("eng");
  const hardwareSlugs = loadHardwareSlugs();

  // Some cities used to resolve under two spellings ("New York City" and
  // "New York", "Washington D.C." and "Washington"), splitting one city in
  // two on the map and in city filters. The parser now gives one spelling;
  // this folds in rows geocoded before that (they're never re-parsed). A
  // no-op once they're gone. A role with both rows keeps just the one, so
  // it isn't counted twice.
  for (const [from, to, state] of [
    ["New York City", "New York", "NY"],
    ["Washington D.C.", "Washington", "DC"],
    ["Washington DC", "Washington", "DC"],
    ["Washington, D.C.", "Washington", "DC"],
    ["District of Columbia", "Washington", "DC"],
  ] as const) {
    db.prepare(
      `DELETE FROM role_locations WHERE resolved_city = ? AND resolved_state = ?
         AND role_id IN (SELECT role_id FROM role_locations WHERE resolved_city = ? AND resolved_state = ?)`,
    ).run(from, state, to, state);
    db.prepare(`UPDATE role_locations SET resolved_city = ? WHERE resolved_city = ? AND resolved_state = ?`).run(to, from, state);
    db.prepare(`UPDATE roles SET resolved_city = ? WHERE resolved_city = ? AND resolved_state = ?`).run(to, from, state);
  }

  const csvText = readFileSync(COMPANIES_CSV_PATH, "utf-8");
  // --platforms=workday,oracle syncs only those platforms, e.g. to re-run
  // Workday from a machine it doesn't rate-limit. Roles are only closed on
  // boards that were checked, so the platforms left out stay as they were.
  const only = process.argv.find((a) => a.startsWith("--platforms="))?.slice("--platforms=".length).split(",").filter(Boolean);
  const platforms = only?.length ? ALL_PLATFORMS.filter((p) => only.includes(p)) : ALL_PLATFORMS;
  const rows = parseCompaniesCsv(csvText).filter(
    (r) => r.status === "verified" && (platforms as string[]).includes(r.platform),
  );

  const byPlatform = new Map<string, CompanyRow[]>();
  for (const row of rows) {
    const list = byPlatform.get(row.platform) ?? [];
    list.push(row);
    byPlatform.set(row.platform, list);
  }

  const runStmt = db.prepare(
    `INSERT INTO sync_runs (status) VALUES ('running')`,
  );
  const runId = runStmt.run().lastInsertRowid as number;
  // The eng family's own audit row in its own database: one glance at
  // either sync_runs table shows that family's last pass.
  const engRunId = dbEng
    .prepare(`INSERT INTO sync_runs (status) VALUES ('running')`)
    .run().lastInsertRowid as number;

  let companiesSynced = 0;
  const pmCounters: RoleCounters = { inserted: 0, updated: 0, closed: 0, salariesRepaired: 0, postedAtRepaired: 0 };
  const engCounters: RoleCounters = { inserted: 0, updated: 0, closed: 0, salariesRepaired: 0, postedAtRepaired: 0 };
  let engCompaniesSynced = 0;
  let engElapsedMs = 0;
  const engErrors: Array<{ platform: string; error: string }> = [];
  let runError: string | null = null;

  try {
    const upsertCompany = db.prepare(`
      INSERT INTO companies (name, slug)
      VALUES (@name, @slug)
      ON CONFLICT (slug) DO UPDATE SET updated_at = datetime('now')
      RETURNING id
    `);
    const getCompanyBySlug = db.prepare(`SELECT id FROM companies WHERE slug = ?`);
    const getCompanyBySource = db.prepare(
      `SELECT company_id AS id FROM company_sources WHERE platform = ? AND token = ?`,
    );
    const renameCompany = db.prepare(
      `UPDATE companies SET name = @name, slug = @slug, updated_at = datetime('now')
       WHERE id = @id AND (name IS NOT @name OR slug IS NOT @slug)`,
    );

    // Folds company `fromId` into `intoId`: its boards and roles move over,
    // then the emptied company row is deleted. A role that already exists
    // under `intoId` with the same source_job_id (the same posting listed on
    // two of the company's boards) can't move without breaking
    // UNIQUE(company_id, source_job_id), so UPDATE OR IGNORE leaves it
    // behind and the final DELETE's cascade drops that duplicate.
    const mergeCompany = db.transaction((fromId: number, intoId: number) => {
      db.prepare(`UPDATE OR IGNORE roles SET company_id = ? WHERE company_id = ?`).run(intoId, fromId);
      db.prepare(`UPDATE company_sources SET company_id = ? WHERE company_id = ?`).run(intoId, fromId);
      db.prepare(`UPDATE company_board_locations SET company_id = ? WHERE company_id = ?`).run(intoId, fromId);
      db.prepare(`DELETE FROM companies WHERE id = ?`).run(fromId);
    });

    /**
     * The company a board belongs to, looked up by the board itself
     * (company_sources) before falling back to the name's slug. Going by
     * slug alone meant renaming a company in companies.csv (e.g. fixing a
     * raw "Duckcreek|wd1|duckcreekcareers" display name) created a brand-new
     * company and orphaned the old one's roles as active forever, since
     * nothing ever checked or closed them again. Now a rename updates the
     * existing row in place, and renaming a board to a company that already
     * exists under another board merges the two.
     */
    function resolveCompanyId(platform: string, board: string, name: string, slug: string): number {
      const bySource = getCompanyBySource.get(platform, board) as { id: number } | undefined;
      const bySlug = getCompanyBySlug.get(slug) as { id: number } | undefined;
      if (bySource) {
        if (bySlug && bySlug.id !== bySource.id) {
          mergeCompany(bySource.id, bySlug.id);
          return bySlug.id;
        }
        // Covers both a real rename (new slug) and a display-only fix with
        // the same slug ("Gitlab" -> "GitLab"); the WHERE clause makes it a
        // no-op when nothing changed.
        renameCompany.run({ id: bySource.id, name, slug });
        return bySource.id;
      }
      return bySlug ? bySlug.id : (upsertCompany.get({ name, slug }) as { id: number }).id;
    }

    const upsertSource = db.prepare(`
      INSERT INTO company_sources (company_id, platform, token, status, last_checked)
      VALUES (@companyId, @platform, @token, 'verified', datetime('now'))
      ON CONFLICT (platform, token) DO UPDATE SET status = 'verified', last_checked = datetime('now')
    `);

    // Both families upsert through the same statement set — see
    // createRoleWriter. The PM handle is the same getDb() connection this
    // code always used.
    const pmWriter = createRoleWriter(db);
    const engWriter = createRoleWriter(dbEng);

    // ----- eng mirrors -----
    // The eng database mirrors the PM database's company rows (ids
    // identical) so it's self-contained: its roles FK, its geocode
    // fallbacks and its future export read only tolara-eng.db. Read from
    // the PM database right after its pass wrote the fresh values, INSERT
    // OR IGNORE so a re-mirror is a no-op.
    const readCompanyRow = db.prepare(`
      SELECT id, name, slug, website, industry, city, state, latitude, longitude,
             geocoded_at, created_at, updated_at
      FROM companies WHERE id = ?
    `);
    const engMirrorCompany = dbEng.prepare(`
      INSERT OR IGNORE INTO companies (
        id, name, slug, website, industry, city, state, latitude, longitude,
        geocoded_at, created_at, updated_at
      ) VALUES (
        @id, @name, @slug, @website, @industry, @city, @state, @latitude, @longitude,
        @geocoded_at, @created_at, @updated_at
      )
    `);
    const readSourceRow = db.prepare(`
      SELECT id, company_id, platform, token, status, last_checked, notes
      FROM company_sources WHERE platform = ? AND token = ?
    `);
    const engMirrorSource = dbEng.prepare(`
      INSERT OR IGNORE INTO company_sources (id, company_id, platform, token, status, last_checked, notes)
      VALUES (@id, @company_id, @platform, @token, @status, @last_checked, @notes)
    `);
    const engDeleteBoardLocations = dbEng.prepare(`DELETE FROM company_board_locations WHERE company_id = ?`);
    const readBoardLocations = db.prepare(
      `SELECT raw_location, posting_count FROM company_board_locations WHERE company_id = ?`,
    );
    const engInsertBoardLocation = dbEng.prepare(`
      INSERT INTO company_board_locations (company_id, raw_location, posting_count)
      VALUES (?, ?, ?)
    `);

    // Replaced wholesale per company on every sync -- see schema.sql's
    // comment on company_board_locations for why this isn't incremental.
    const deleteBoardLocations = db.prepare(`DELETE FROM company_board_locations WHERE company_id = ?`);
    const insertBoardLocation = db.prepare(`
      INSERT INTO company_board_locations (company_id, raw_location, posting_count)
      VALUES (?, ?, ?)
    `);

    const seenCompanySlugs = new Set<string>();
    // eng pass equivalents: which companies already got their eng
    // board-location mirror this run.
    const engSeenCompanySlugs = new Set<string>();
    // Platforms whose adapters carry eng-specific queries (SEARCHES /
    // SEARCH_PHRASES for eng), not just a whole-board fetch. The sync
    // records the first run that executes them in eng_query_first_run;
    // the eng export uses that record as the per-platform baseline
    // (December 19 decision: a keyword-searched board's baseline is when
    // its eng queries first ran, not when the seed's PM queries
    // incidentally returned eng titles).
    const engQueriesRan = new Set([
      "amazon",
      "microsoft",
      "google",
      "meta",
      "apple",
      "oracle",
    ]);

    for (const [platform, platformRows] of byPlatform) {
      const boards = platformRows.map((r) => r.token);
      const nameByToken = new Map(platformRows.map((r) => [r.token, r.company]));

      const { jobs: allJobs, meta } = await fetchPlatform(platform as Platform, boards);
      const jobs = allJobs.filter((job) => matchesProductManagerFilter(job.title));
      // "checked" = boards that actually returned data, whether or not that
      // data included any postings. "failed" is now only boards whose fetch
      // genuinely couldn't complete (timeout even after retry, network
      // error, non-2xx response) -- a board that loaded fine with zero
      // current postings shows up in boardsEmpty instead, so a dead token
      // doesn't get lost in the noise of real companies with nothing open.
      console.log(
        `[${platform}] checked ${meta.boardsChecked.length} boards (${meta.boardsEmpty.length} empty), ${meta.boardsFailed.length} failed, ${allJobs.length} total postings, ${jobs.length} classified as PM`,
      );
      // Boards down for the vendor's scheduled maintenance are still in
      // boardsFailed (so their roles are left untouched, same as any other
      // failure), but get their own line so a weekend maintenance window
      // doesn't read as a pile of dead tokens.
      const inMaintenance = new Set(meta.boardsInMaintenance ?? []);
      const otherFailed = meta.boardsFailed.filter((b) => !inMaintenance.has(b));
      if (inMaintenance.size > 0) {
        console.log(
          `[${platform}] ${inMaintenance.size} boards down for scheduled vendor maintenance (temporary, retry later): ${[...inMaintenance].join(", ")}`,
        );
      }
      if (otherFailed.length > 0) {
        const reasons = meta.failureReasons ?? {};
        const label = (b: string) => (reasons[b] ? `${b} (${reasons[b]})` : b);
        console.log(`[${platform}] failed boards: ${otherFailed.map(label).join(", ")}`);
      }
      if (meta.boardsEmpty.length > 0) {
        console.log(`[${platform}] empty boards (loaded fine, 0 postings): ${meta.boardsEmpty.join(", ")}`);
      }

      const jobsByBoard = new Map<string, RawJob[]>();
      for (const job of jobs) {
        const list = jobsByBoard.get(job.board) ?? [];
        list.push(job);
        jobsByBoard.set(job.board, list);
      }

      // Same grouping, but over allJobs (every department, unfiltered) --
      // this feeds geocode.ts's board-wide dominant-office fallback so a
      // company with no resolved PM office can still be pinned from its
      // other postings' real locations instead of vanishing off the map.
      const allJobsByBoard = new Map<string, RawJob[]>();
      for (const job of allJobs) {
        const list = allJobsByBoard.get(job.board) ?? [];
        list.push(job);
        allJobsByBoard.set(job.board, list);
      }

      for (const board of meta.boardsChecked) {
        const companyName = nameByToken.get(board) ?? board;
        const slug = slugify(companyName);

        const companyId = resolveCompanyId(platform, board, companyName, slug);

        upsertSource.run({ companyId, platform, token: board });
        const firstBoardForCompany = !seenCompanySlugs.has(slug);
        if (firstBoardForCompany) {
          seenCompanySlugs.add(slug);
          companiesSynced += 1;
        }

        // Tally raw location strings across the company's FULL board (all
        // departments, from allJobsByBoard) -- not just its PM postings --
        // and replace this company's company_board_locations rows with the
        // fresh count. See schema.sql for why geocode.ts wants this. Only
        // cleared on the company's FIRST board this run -- a company with
        // several boards (Peak6, Duck Creek) would otherwise have each
        // board wipe the locations the previous one just wrote.
        const boardAllJobs = allJobsByBoard.get(board) ?? [];
        const locationTally = new Map<string, number>();
        for (const job of boardAllJobs) {
          const loc = job.location?.trim();
          if (!loc) continue;
          locationTally.set(loc, (locationTally.get(loc) ?? 0) + 1);
        }
        if (firstBoardForCompany) deleteBoardLocations.run(companyId);
        for (const [rawLocation, count] of locationTally) {
          insertBoardLocation.run(companyId, rawLocation, count);
        }

        const boardJobs = jobsByBoard.get(board) ?? [];
        upsertRoles(pmWriter, boardJobs, companyId, platform, pmCounters);

        const closeResult = pmWriter.closeStaleRoles.run(companyId);
        pmCounters.closed += closeResult.changes;
      }

      // ----- eng family pass (same fetched boards, own database) -----
      // Wrapped per platform so a failure in the newer family can never
      // fail the PM sync above it: the error is recorded (console +
      // sync_runs) and the run moves on. See the header comment.
      const engPlatformStart = Date.now();
      try {
        const engJobsByBoard = new Map<string, RawJob[]>();
        const engStrictBoards = new Set<string>();
        for (const job of allJobs) {
          const companyName = nameByToken.get(job.board) ?? job.board;
          const strict = hardwareSlugs.has(slugify(companyName));
          if (strict) engStrictBoards.add(job.board);
          if (matchesEngineeringFilter(job.title, { strict })) {
            const list = engJobsByBoard.get(job.board) ?? [];
            list.push(job);
            engJobsByBoard.set(job.board, list);
          }
        }

        for (const board of meta.boardsChecked) {
          const companyName = nameByToken.get(board) ?? board;
          const slug = slugify(companyName);
          const companyId = resolveCompanyId(platform, board, companyName, slug);
          const engJobs = engJobsByBoard.get(board) ?? [];

          // Mirror the company (and its board source row) into the eng
          // database — same ids as the PM database, INSERT OR IGNORE —
          // but only once it actually has eng roles to store, so 1,462
          // nightly board checks don't mirror companies the eng family
          // has no interest in.
          if (engJobs.length > 0) {
            const companyRow = readCompanyRow.get(companyId) as Record<string, unknown> | undefined;
            if (companyRow) engMirrorCompany.run(companyRow);
            const sourceRow = readSourceRow.get(platform, board) as Record<string, unknown> | undefined;
            if (sourceRow) engMirrorSource.run(sourceRow);
            if (!engSeenCompanySlugs.has(slug)) {
              engSeenCompanySlugs.add(slug);
              engDeleteBoardLocations.run(companyId);
              for (const loc of readBoardLocations.all(companyId) as Array<{
                raw_location: string;
                posting_count: number;
              }>) {
                engInsertBoardLocation.run(companyId, loc.raw_location, loc.posting_count);
              }
              engCompaniesSynced += 1;
            }
            upsertRoles(engWriter, engJobs, companyId, platform, engCounters);
          }

          // Close stale eng roles on every checked board, exactly like
          // the PM loop — a company whose board was checked must have its
          // gone-from-the-board eng roles closed even when it has no eng
          // roles this run (a no-op UPDATE for companies with no eng
          // rows at all).
          const engCloseResult = engWriter.closeStaleRoles.run(companyId);
          engCounters.closed += engCloseResult.changes;
        }

        // Record that this sync ran eng-specific queries for this
        // platform (the first sync that does so becomes the platform's
        // per-board baseline — see exportEngData.ts and the
        // eng_query_first_run table in schema.sql).
        if (engQueriesRan.has(platform as string)) {
          dbEng
            .prepare(`INSERT OR IGNORE INTO eng_query_first_run (platform, run_id) VALUES (?, ?)`)
            .run(platform, engRunId);
        }

        engElapsedMs += Date.now() - engPlatformStart;
        console.log(
          `[${platform}] eng: ${engJobsByBoard.size} boards with eng roles` +
            `${engStrictBoards.size > 0 ? ` (${engStrictBoards.size} hardware-strict)` : ""}, ` +
            `classified from ${allJobs.length} postings in ${((Date.now() - engPlatformStart) / 1000).toFixed(1)}s`,
        );
      } catch (engErr) {
        engErrors.push({ platform, error: engErr instanceof Error ? engErr.message : String(engErr) });
        console.error(`[${platform}] eng pass FAILED (PM unaffected): ${engErrors[engErrors.length - 1].error}`);
      }
    }

    db.prepare(
      `UPDATE sync_runs SET status = 'success', finished_at = datetime('now'),
       companies_synced = ?, roles_inserted = ?, roles_updated = ?, roles_closed = ? WHERE id = ?`,
    ).run(companiesSynced, pmCounters.inserted, pmCounters.updated, pmCounters.closed, runId);
    dbEng
      .prepare(
        `UPDATE sync_runs SET status = ?, finished_at = datetime('now'),
         companies_synced = ?, roles_inserted = ?, roles_updated = ?, roles_closed = ?, error = ? WHERE id = ?`,
      )
      .run(
        engErrors.length > 0 ? "failed" : "success",
        engCompaniesSynced,
        engCounters.inserted,
        engCounters.updated,
        engCounters.closed,
        engErrors.length > 0 ? engErrors.map((e) => `${e.platform}: ${e.error}`).join("; ").slice(0, 2000) : null,
        engRunId,
      );
  } catch (err) {
    runError = err instanceof Error ? err.message : String(err);
    db.prepare(
      `UPDATE sync_runs SET status = 'failed', finished_at = datetime('now'),
       companies_synced = ?, roles_inserted = ?, roles_updated = ?, roles_closed = ?, error = ? WHERE id = ?`,
    ).run(companiesSynced, pmCounters.inserted, pmCounters.updated, pmCounters.closed, runError, runId);
    // The PM run failed, so the eng pass never got to finish either.
    dbEng
      .prepare(
        `UPDATE sync_runs SET status = 'failed', finished_at = datetime('now'), error = ? WHERE id = ?`,
      )
      .run(`PM sync failed first: ${runError}`.slice(0, 2000), engRunId);
    throw err;
  }

  console.log(
    `Sync run #${runId} complete: ${companiesSynced} companies, ${pmCounters.inserted} inserted, ${pmCounters.updated} updated, ` +
      `${pmCounters.closed} closed` +
      (pmCounters.salariesRepaired > 0 ? `, ${pmCounters.salariesRepaired} salary bands re-parsed` : "") +
      (pmCounters.postedAtRepaired > 0 ? `, ${pmCounters.postedAtRepaired} posted dates corrected` : ""),
  );
  console.log(
    `[eng] run #${engRunId}: ${engCompaniesSynced} companies, ${engCounters.inserted} inserted, ` +
      `${engCounters.updated} updated, ${engCounters.closed} closed` +
      (engCounters.salariesRepaired > 0 ? `, ${engCounters.salariesRepaired} salary bands re-parsed` : "") +
      (engCounters.postedAtRepaired > 0 ? `, ${engCounters.postedAtRepaired} posted dates corrected` : "") +
      ` — added ${(engElapsedMs / 1000).toFixed(0)}s to the sync` +
      (engErrors.length > 0
        ? ` — FAILED on ${engErrors.map((e) => e.platform).join(", ")} (PM unaffected, see sync_runs)`
        : ""),
  );
}

main().catch((err) => {
  console.error("Sync failed:", err);
  process.exitCode = 1;
});
