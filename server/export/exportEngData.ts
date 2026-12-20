/**
 * export/exportEngData.ts
 * The eng family's export (phase 5, December 2026). "Tolara Scout:
 * Engineering" is a pins-first board: map-data.json carries the pins and
 * their counts but NOT their role lists, and each city's roles load on
 * demand from cities/<slug>.json — at ~21k roles the PM export's
 * roles-inside-pins shape would be a ~20 MB first load, and the phase-5
 * decision was to keep the eng first load near the PM site's size.
 *
 * Differences from exportMapData.ts, all deliberate:
 *   - Age facts (isNew, and the ghost flag the frontend derives from
 *     postedAt) come from the board's own posting date ONLY — see
 *     isNewEngRole. The eng database's first fill gave every role the same
 *     first_seen_at, so that column never substitutes for a posting date on
 *     this side; a role without a parseable posting date carries no
 *     age-derived flags at all.
 *   - The change feed excludes the first-fill cohort: every role first
 *     seen before the eng database's first successful sync finished is
 *     baseline, not "added this week".
 *   - Pay percentiles are baked in at export time, computed over the whole
 *     eng corpus, because a pins-first board can't build them client-side
 *     the way payRank.ts does over the PM board's in-memory roles.
 *   - repostedFrom is always null for now: repost detection across the
 *     first-fill boundary is noise. It switches on once the eng database
 *     has a few weeks of clean history behind it.
 *   - Roles still awaiting geocoding (geocoded_at NULL — the 15-minute
 *     nightly budget is still working through the first backfill) are
 *     counted in map-data.json as pendingGeocode and exported nowhere
 *     else: they appear on the map the night their pin exists, never as
 *     fake "remote" roles.
 *
 * Company dossiers are NOT re-exported: the eng role page reuses the PM
 * site's existing public/data/companies/<slug>.json when present (the
 * dossier content is family-neutral).
 *
 * Usage: npm run export:eng
 */

import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { getDb } from "../db/client.js";
import { isExplicitlyNonUS } from "../ingestion/locationParser.js";
import { jitterSharedCoordinates, slugifyLocation } from "./pinGeometry.js";
import {
  ENG_SENIORITY_LABELS,
  NEW_ROLE_DAYS,
  SENIORITY_TIERS,
  isNewEngRole,
  seniorityOf,
  sqliteToIso,
  type Seniority,
} from "./roleFacets.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(__dirname, "..", "..", "public", "data", "eng");
const CITIES_DIR = path.join(OUT_DIR, "cities");
const CATEGORIES_PATH = path.join(__dirname, "..", "..", "data", "company-categories.json");

const GHOST_DAYS = 90; // mirrors src/ghost.ts; documented here because the
// eng board's ghost flag shares the postedAt-only age rule.

interface EngRoleExport {
  id: number;
  title: string;
  location: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string | null;
  salaryPeriod: string | null;
  url: string | null;
  postedAt: string | null;
  firstSeenAt: string;
  // True only when this role's first-seen date falls in a LATER sync than
  // its own board's first eng sync (the per-board baseline, December 18
  // revision): a board's first eng search isn't news, so a role without a
  // posting date is never aged by a first-seen from that first search.
  // When false and there's no posting date, the role carries no
  // age-derived flags at all. Baked here so the frontend and the MCP
  // never re-derive it.
  firstSeenAges: boolean;
  repostedFrom: null;
  isNew: boolean;
  seniority: Seniority;
  isRemote: boolean;
  // Share of same-level banded eng roles this one pays more than, 0-100,
  // computed over the whole corpus at export time. null when the tier has
  // too few banded roles to rank (payRank.ts's MIN_SAMPLE rule).
  payPercentile: number | null;
}

interface EngPinExport {
  id: string;
  companyId: number;
  companyName: string;
  companySlug: string;
  city: string | null;
  state: string | null;
  latitude: number;
  longitude: number;
  roleCount: number;
}

interface MappedRow {
  id: number;
  company_id: number;
  company_name: string;
  company_slug: string;
  title: string;
  location: string | null;
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  salary_period: string | null;
  url: string | null;
  posted_at: string | null;
  first_seen_at: string;
  resolved_city: string;
  resolved_state: string;
  latitude: number;
  longitude: number;
  is_remote: number;
}

/** A banded role's midpoint, with payRank.ts's guards: yearly USD, >= $30k. */
function midpointOf(role: {
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  salary_period: string | null;
}): number | null {
  if ((role.salary_period ?? "year") !== "year") return null;
  if ((role.salary_currency ?? "USD") !== "USD") return null;
  const { salary_min: min, salary_max: max } = role;
  if (min == null && max == null) return null;
  const mid = min != null && max != null ? (min + max) / 2 : (min ?? max)!;
  return mid >= 30_000 ? mid : null;
}

/**
 * Workday boards list posting dates as relative strings ("Posted Today",
 * "Posted Yesterday", "Posted 9 Days Ago", "Posted 30+ Days Ago"), which
 * no date parser reads. The sync stores that raw string in posted_at, and
 * the PM family ships it as-is. For the ENG family only (December 2026
 * decision, pending the same ruling for PM): convert it to an absolute
 * date anchored on the sync's first-seen day -- the day we fetched the
 * string is exactly the day "N days ago" was measured against, so the
 * conversion is accurate to within a day for nightly-synced roles (and
 * for the fill cohort, the fill day is the fetch day).
 *
 * "30+ Days Ago" becomes exactly 30 days: a FLOOR, not an estimate -- a
 * 30-day age can never trip a 90-day ghost flag by itself, so this stays
 * conservative rather than inventing precision the string doesn't carry.
 * Anything else returns null and the raw posted_at stands.
 */
function workdayRelativeToDate(postedAt: string | null, firstSeenIso: string): string | null {
  if (postedAt == null) return null;
  const m = postedAt.match(/^posted\s+(today|yesterday|(\d+)\+?\s+days?\s+ago)\.?$/i);
  if (!m) return null;
  const seen = Date.parse(firstSeenIso);
  if (Number.isNaN(seen)) return null;
  let days: number;
  if (m[1].toLowerCase() === "today") days = 0;
  else if (m[1].toLowerCase() === "yesterday") days = 1;
  else days = Number(m[2]);
  return new Date(seen - days * 86_400_000).toISOString();
}

function toEngRoleExport(
  row: Pick<MappedRow, "id" | "title" | "location" | "salary_min" | "salary_max" | "salary_currency" | "salary_period" | "url" | "posted_at" | "first_seen_at" | "company_id">,
  isRemote: boolean,
  now: number,
  firstSeenAges: boolean,
  payPercentile: number | null,
): EngRoleExport {
  const firstSeenIso = sqliteToIso(row.first_seen_at);
  // Eng-only conversion of Workday's relative dates (see above); every
  // other board's raw posted_at passes through unchanged.
  const postedAt = workdayRelativeToDate(row.posted_at, firstSeenIso) ?? row.posted_at;
  return {
    id: row.id,
    title: row.title,
    location: row.location,
    salaryMin: row.salary_min,
    salaryMax: row.salary_max,
    salaryCurrency: row.salary_currency,
    salaryPeriod: row.salary_period,
    url: row.url,
    postedAt,
    firstSeenAt: firstSeenIso,
    firstSeenAges,
    repostedFrom: null, // see the header: switched on once eng has clean history
    isNew: isNewEngRole(postedAt, firstSeenIso, firstSeenAges, now),
    seniority: seniorityOf(row.title, "eng"),
    isRemote,
    payPercentile,
  };
}

interface CityIndex {
  city: string;
  state: string;
  file: string;
  roleCount: number;
  pinCount: number;
}

function main() {
  const db = getDb("eng");
  const now = Date.now();

  // ----- Per-board baselines (December 18 revision) -----
  // "Each board's first successful eng sync": for every company, the sync
  // run in which its board first produced eng roles. A first-seen date
  // ages a role only when it falls in a LATER run than that — the fill
  // cohort reads as unaged forever, and so do the thousands of postings
  // that appeared the night the big-tech eng searches went live (they were
  // first SEEN then; they were not posted then). Derived from sync_runs
  // timing rather than a single global moment, because boards joined eng
  // on different nights.
  const runs = db
    .prepare(`SELECT id, started_at FROM sync_runs ORDER BY id`)
    .all() as Array<{ id: number; started_at: string }>;
  /** The run a timestamp belongs to: the latest run that had started by then. */
  const runOf = (ts: string): number => {
    let run = runs[0]?.id ?? 0;
    for (const r of runs) {
      if (r.started_at <= ts) run = r.id;
      else break;
    }
    return run;
  };
  // A company's first eng appearance, across every role it has ever had
  // (closed included): that moment's run is the board's baseline run.
  //
  // Keyword-searched platforms get a per-PLATFORM baseline: the first
  // sync that ran their eng queries, read from the eng_query_first_run
  // table (populated by the sync, backfilled by db/init.ts's one-time
  // migration — never a runtime heuristic). This replaces the December 18
  // per-company baseline for these platforms: Meta's seed had 155
  // incidental eng roles from the PM GraphQL search, and the 397 the
  // purposeful eng phrases found on the next sync all looked "new" because
  // the per-company baseline pointed at the seed.
  const platformEngBaselineRun = new Map<string, number>();
  for (const row of db
    .prepare(`SELECT platform, run_id FROM eng_query_first_run`)
    .all() as Array<{ platform: string; run_id: number }>) {
    platformEngBaselineRun.set(row.platform, row.run_id);
  }
  // Each company's platform: for keyword-searched platforms, override the
  // per-company baseline with the per-platform one.
  const companyPlatform = new Map<number, string>();
  for (const row of db
    .prepare(
      `SELECT DISTINCT r.company_id, r.platform FROM roles r`,
    )
    .all() as Array<{ company_id: number; platform: string }>) {
    companyPlatform.set(row.company_id, row.platform);
  }

  const boardBaselineRun = new Map<number, number>();
  for (const row of db
    .prepare(`SELECT company_id, MIN(first_seen_at) AS first_seen FROM roles GROUP BY company_id`)
    .all() as Array<{ company_id: number; first_seen: string }>) {
    const platform = companyPlatform.get(row.company_id);
    const keywordBaseline = platform != null ? platformEngBaselineRun.get(platform) : undefined;
    // A keyword-searched platform's eng baseline replaces the company's
    // first appearance: the company's eng roles didn't "start" at the
    // seed, they started when the eng queries went live.
    boardBaselineRun.set(row.company_id, keywordBaseline ?? runOf(row.first_seen));
  }
  const firstSeenAgesOf = new Map<number, boolean>();
  for (const row of db
    .prepare(`SELECT id, company_id, first_seen_at FROM roles`)
    .all() as Array<{ id: number; company_id: number; first_seen_at: string }>) {
    const baselineRun = boardBaselineRun.get(row.company_id) ?? 0;
    firstSeenAgesOf.set(row.id, runOf(row.first_seen_at) > baselineRun);
  }

  const mapped = db
    .prepare(
      `SELECT r.id, r.company_id, c.name AS company_name, c.slug AS company_slug,
              r.title, r.location, r.salary_min, r.salary_max, r.salary_currency, r.salary_period,
              r.url, r.posted_at, r.first_seen_at,
              rl.resolved_city, rl.resolved_state, rl.latitude, rl.longitude, rl.is_remote
       FROM roles r
       JOIN companies c ON c.id = r.company_id
       JOIN role_locations rl ON rl.role_id = r.id
       WHERE r.status = 'active'`,
    )
    .all() as MappedRow[];
  const usMapped = mapped.filter((r) => !isExplicitlyNonUS(r.location));

  // Attempted-but-unresolvable (geocoded, still no pin) -> the remote panel,
  // exactly like the PM export's remoteCompanies.
  const unplaced = db
    .prepare(
      `SELECT r.id, r.company_id, c.name AS company_name, c.slug AS company_slug,
              r.title, r.location, r.salary_min, r.salary_max, r.salary_currency, r.salary_period,
              r.url, r.posted_at, r.first_seen_at
       FROM roles r
       JOIN companies c ON c.id = r.company_id
       WHERE r.status = 'active' AND r.geocoded_at IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM role_locations rl WHERE rl.role_id = r.id)`,
    )
    .all() as Array<Omit<MappedRow, "resolved_city" | "resolved_state" | "latitude" | "longitude" | "is_remote">>;
  const usUnplaced = unplaced.filter((r) => !isExplicitlyNonUS(r.location));

  const pendingGeocode = (
    db.prepare(`SELECT COUNT(*) AS n FROM roles WHERE status = 'active' AND geocoded_at IS NULL`).get() as { n: number }
  ).n;

  // ----- pay percentiles, baked over the whole corpus -----
  const byTierMids = new Map<Seniority, number[]>();
  const midOf = new Map<number, number>();
  for (const row of [...usMapped, ...usUnplaced]) {
    const mid = midpointOf(row);
    if (mid == null) continue;
    const tier = seniorityOf(row.title, "eng");
    const list = byTierMids.get(tier) ?? [];
    list.push(mid);
    byTierMids.set(tier, list);
    midOf.set(row.id, mid);
  }
  const MIN_SAMPLE = 30; // payRank.ts's rule: no rank against a tiny sample
  const payStats: Record<string, { median: number | null; banded: number }> = {};
  for (const tier of SENIORITY_TIERS) {
    const mids = (byTierMids.get(tier) ?? []).slice().sort((a, b) => a - b);
    payStats[tier] = {
      median: mids.length > 0 ? mids[Math.floor(mids.length / 2)] : null,
      banded: mids.length,
    };
  }
  // Per-role percentile: share of same-tier banded midpoints this role pays
  // more than (payRank.ts's rule, computed once over the whole corpus
  // because a pins-first board can't rank client-side).
  const percentileOf = new Map<number, number>();
  for (const row of [...usMapped, ...usUnplaced]) {
    const mid = midOf.get(row.id);
    if (mid == null) continue;
    const tier = seniorityOf(row.title, "eng");
    const mids = byTierMids.get(tier) ?? [];
    if (mids.length < MIN_SAMPLE) continue;
    let below = 0;
    for (const m of mids) if (m < mid) below += 1;
    percentileOf.set(row.id, Math.round((100 * below) / mids.length));
  }

  // ----- pins (slim) and city chunks (with roles) -----
  // Nominatim returns case and spacing variants of the same city ("San
  // Francisco" / "San francisco", "New York" / "NewYork") on different
  // postings; grouping by the raw string would create two pins that
  // slugify to the SAME id. Group by a canonical key instead and keep one
  // display spelling per city: the variant with the most spaces, then
  // lexicographic ("San Francisco" beats "San francisco"; "New York"
  // beats "NewYork").
  const canonCity = (city: string) => city.trim().toLowerCase().replace(/\s+/g, " ");
  const bestSpelling = (variants: Map<string, number>): string =>
    [...variants.keys()].sort((a, b) => {
      const spaces = (b.match(/ /g) ?? []).length - (a.match(/ /g) ?? []).length;
      return spaces !== 0 ? spaces : a.localeCompare(b);
    })[0];

  interface PinGroup {
    companyId: number;
    companyName: string;
    companySlug: string;
    state: string;
    cityVariants: Map<string, number>;
    rows: MappedRow[];
  }
  const groups = new Map<string, PinGroup>();
  for (const row of usMapped) {
    const key = `${row.company_id}|${canonCity(row.resolved_city)}|${row.resolved_state}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        companyId: row.company_id,
        companyName: row.company_name,
        companySlug: row.company_slug,
        state: row.resolved_state,
        cityVariants: new Map(),
        rows: [],
      };
      groups.set(key, group);
    }
    group.cityVariants.set(row.resolved_city, (group.cityVariants.get(row.resolved_city) ?? 0) + 1);
    // A role open at two offices in the SAME city produces two
    // role_locations rows with the same resolved city -- it's one posting
    // at one pin, not two roles (the PM export groups the same way).
    if (group.rows.some((r) => r.id === row.id)) continue;
    group.rows.push(row);
  }

  const pins: EngPinExport[] = [];
  const rolesByPinKey = new Map<string, EngRoleExport[]>();
  // pin.id -> its canonical group key, so the city-chunk builder can look
  // roles up by pin even when the display spelling differs from the
  // canonical one ("San Francisco" vs "san francisco").
  const groupKeyByPinId = new Map<string, string>();
  for (const [key, group] of groups) {
    const city = bestSpelling(group.cityVariants);
    const pin: EngPinExport = {
      id: `${group.companyId}-${slugifyLocation(city, group.state)}`,
      companyId: group.companyId,
      companyName: group.companyName,
      companySlug: group.companySlug,
      city,
      state: group.state,
      latitude: group.rows[0].latitude,
      longitude: group.rows[0].longitude,
      roleCount: group.rows.length,
    };
    pins.push(pin);
    groupKeyByPinId.set(pin.id, key);
    rolesByPinKey.set(key, group.rows.map((row) => toEngRoleExport(row, row.is_remote === 1, now, firstSeenAgesOf.get(row.id) ?? false, percentileOf.get(row.id) ?? null)));
  }
  const jittered = jitterSharedCoordinates(pins);
  for (const pin of pins) {
    const j = jittered.get(pin.id);
    if (j) {
      pin.latitude = j.lat;
      pin.longitude = j.lng;
    }
  }

  const remoteCompanies = new Map<
    number,
    { companyId: number; companyName: string; companySlug: string; roleCount: number }
  >();
  const remoteRolesByCompany = new Map<number, EngRoleExport[]>();
  for (const row of usUnplaced) {
    const existing = remoteCompanies.get(row.company_id);
    if (existing) {
      existing.roleCount += 1;
    } else {
      remoteCompanies.set(row.company_id, {
        companyId: row.company_id,
        companyName: row.company_name,
        companySlug: row.company_slug,
        roleCount: 1,
      });
      remoteRolesByCompany.set(row.company_id, []);
    }
    remoteRolesByCompany.get(row.company_id)!.push(toEngRoleExport(row, true, now, firstSeenAgesOf.get(row.id) ?? false, percentileOf.get(row.id) ?? null));
  }

  // roleCount: distinct roles, the same way the PM export counts.
  const distinctRoles = new Set<number>([...usMapped, ...usUnplaced].map((r) => r.id));
  // Coverage of the age signal: dedupe multi-office roles (they appear once
  // per office in usMapped) before counting, or the ratio exceeds 1. Uses
  // the same Workday-relative conversion the role rows get.
  const distinctWithDate = new Set<number>();
  for (const r of [...usMapped, ...usUnplaced]) {
    const converted = workdayRelativeToDate(r.posted_at, sqliteToIso(r.first_seen_at)) ?? r.posted_at;
    if (converted != null && !Number.isNaN(Date.parse(converted))) distinctWithDate.add(r.id);
  }
  const postedCount = distinctWithDate.size;

  // ----- city chunks -----
  rmSync(CITIES_DIR, { recursive: true, force: true });
  mkdirSync(CITIES_DIR, { recursive: true });
  // Canonical grouping again, at the city level: different companies'
  // pins for the same city can carry different display spellings of it,
  // and they must land in ONE chunk file, not one per spelling.
  const pinsByCity = new Map<string, { state: string; spellings: Map<string, number>; pins: EngPinExport[] }>();
  for (const pin of pins) {
    const key = `${canonCity(pin.city ?? "")}|${pin.state}`;
    let entry = pinsByCity.get(key);
    if (!entry) {
      entry = { state: pin.state ?? "", spellings: new Map(), pins: [] };
      pinsByCity.set(key, entry);
    }
    entry.spellings.set(pin.city ?? "", (entry.spellings.get(pin.city ?? "") ?? 0) + 1);
    entry.pins.push(pin);
  }
  const cities: CityIndex[] = [];
  for (const [, entry] of pinsByCity) {
    const city = bestSpelling(entry.spellings);
    const state = entry.state;
    const file = `cities/${slugifyLocation(city, state)}.json`;
    const withRoles = entry.pins.map((pin) => ({
      ...pin,
      roles: rolesByPinKey.get(groupKeyByPinId.get(pin.id) ?? "") ?? [],
    }));
    writeFileSync(
      path.join(OUT_DIR, file),
      JSON.stringify({
        city,
        state,
        generatedAt: new Date().toISOString(),
        pins: withRoles,
      }) + "\n",
    );
    cities.push({
      city,
      state,
      file,
      roleCount: withRoles.reduce((n, p) => n + p.roles.length, 0),
      pinCount: entry.pins.length,
    });
  }
  cities.sort((a, b) => b.roleCount - a.roleCount);

  // ----- change feed, per-board baseline applied -----
  const since = new Date(now - NEW_ROLE_DAYS * 86_400_000).toISOString().slice(0, 19).replace("T", " ");
  const window = `-${NEW_ROLE_DAYS} days`;
  // ----- change feed: "added" follows the same rule as the role rows'
  // isNew (December 18 revision) — a posting date inside the window first,
  // and only a first-seen when the role has no date AND its own board's
  // first eng sync is behind it (firstSeenAges). -----
  const sinceMs = now - NEW_ROLE_DAYS * 86_400_000;
  let added = 0;
  for (const row of db
    .prepare(`SELECT id, company_id, posted_at, first_seen_at FROM roles WHERE status = 'active'`)
    .all() as Array<{ id: number; company_id: number; posted_at: string | null; first_seen_at: string }>) {
    const seenIso = sqliteToIso(row.first_seen_at);
    const posted = workdayRelativeToDate(row.posted_at, seenIso) ?? row.posted_at;
    if (posted != null && !Number.isNaN(Date.parse(posted))) {
      if (Date.parse(posted) >= sinceMs) added += 1;
      continue;
    }
    if (firstSeenAgesOf.get(row.id) === true && Date.parse(seenIso) >= sinceMs) added += 1;
  }
  const closedCount = (
    db
      .prepare(`SELECT COUNT(*) AS n FROM roles WHERE status = 'closed' AND last_seen_at >= datetime('now', ?)`)
      .get(window) as { n: number }
  ).n;
  const closedRoles = (
    db
      .prepare(
        `SELECT r.id, r.title, c.name AS company_name, c.slug AS company_slug, r.url, r.last_seen_at
         FROM roles r JOIN companies c ON c.id = r.company_id
         WHERE r.status = 'closed' AND r.last_seen_at >= datetime('now', ?)
         ORDER BY r.last_seen_at DESC LIMIT 200`,
      )
      .all(window) as Array<{
        id: number;
        title: string;
        company_name: string;
        company_slug: string;
        url: string | null;
        last_seen_at: string;
      }>
  ).map((r) => ({
    id: r.id,
    title: r.title,
    companyName: r.company_name,
    companySlug: r.company_slug,
    city: null,
    state: null,
    url: r.url,
    closedAt: sqliteToIso(r.last_seen_at),
  }));

  // ----- industry filter (same hand-labelled file as the PM site) -----
  const categoriesFile = JSON.parse(readFileSync(CATEGORIES_PATH, "utf-8")) as {
    categories: Array<{ id: string; label: string; companies: string[] }>;
  };
  const companyCategories: Record<string, string> = {};
  for (const cat of categoriesFile.categories) {
    for (const slug of cat.companies) companyCategories[slug] = cat.id;
  }

  const lastRun = db
    .prepare(`SELECT finished_at, status FROM sync_runs ORDER BY id DESC LIMIT 1`)
    .get() as { finished_at: string | null; status: string } | undefined;

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(
    path.join(OUT_DIR, "map-data.json"),
    JSON.stringify({
      family: "eng",
      name: "Tolara Scout: Engineering",
      generatedAt: new Date().toISOString(),
      // Distinct US-resolved roles on the board. Roles still awaiting
      // geocoding are pendingGeocode and appear as their pins land.
      roleCount: distinctRoles.size,
      companyCount: new Set([...usMapped, ...usUnplaced].map((r) => r.company_id)).size,
      pinCount: pins.length,
      pendingGeocode,
      postedAtCoverage: distinctRoles.size > 0 ? Math.round((100 * postedCount) / distinctRoles.size) / 100 : null,
      // The eng first-fill moment: firstSeenAt at or before this is the seed
      // cohort (never an age signal); after it, firstSeenAt is a reliable
      // fallback when a board gives no posting date.
      // The eng first-fill moment per BOARD (not one global moment): role
      // rows carry firstSeenAges, the per-board gate this export computed
      // from sync_runs timing. A first-seen at or before its board's
      // baseline run is the seed cohort or a first search, never an age.
      firstSeenAgesNote: "ages read postedAt first; firstSeenAt only when the role row's firstSeenAges is true",
      pins,
      cities,
      remoteCompanies: [...remoteCompanies.values()],
      categories: categoriesFile.categories.map((c) => ({ id: c.id, label: c.label })),
      companyCategories,
      seniorityLabels: ENG_SENIORITY_LABELS,
      pay: payStats,
      ghostDays: GHOST_DAYS,
      // postedAt ONLY on the eng side; firstSeenAt is present for the change
      // feed but the frontend never uses it for age (see the header).
      changes: {
        windowDays: NEW_ROLE_DAYS,
        since,
        added,
        closed: closedCount,
        closedRoles,
        lastSync: lastRun ? { finishedAt: lastRun.finished_at, status: lastRun.status } : null,
      },
    }) + "\n",
  );
  writeFileSync(
    path.join(OUT_DIR, "companies-remote.json"),
    JSON.stringify({
      generatedAt: new Date().toISOString(),
      remoteCompanies: [...remoteCompanies.entries()].map(([companyId, meta]) => ({
        ...meta,
        roles: remoteRolesByCompany.get(companyId) ?? [],
      })),
    }) + "\n",
  );

  console.log(
    `Exported eng: ${distinctRoles.size} roles across ${pins.length} pins in ${cities.length} cities ` +
      `(+${remoteCompanies.size} remote-only companies, ${pendingGeocode} pending geocode) to ${OUT_DIR}`,
  );
}

main();
