/**
 * What each MCP tool answers, as plain functions over Tolara Scout's data.
 * They reuse the website's own code for filters, ghost jobs and pay ranks
 * (src/filters.ts, src/ghost.ts, src/payRank.ts), so an assistant and the
 * job board never disagree about which roles match.
 */

import { EMPTY_FILTERS, roleDate, roleMatches, type RemoteMode, type RoleFilters } from "../../src/filters.js";
import { daysOpenLabel, formatSalary, openSince } from "../../src/format.js";
import { ghostReason } from "../../src/ghost.js";
import { buildPayRanker, payRankShort, type PayRanker } from "../../src/payRank.js";
import { SENIORITY_LABELS, SENIORITY_TIERS, type MapData, type RoleData, type Seniority } from "../../src/types.js";
import { US_STATE_NAMES } from "../../server/ingestion/locationParser.js";
import { slugify } from "../../server/seo/generate.js";
import { getCompanyFile, getMapData, SITE_URL } from "./data.js";

const DAY = 86_400_000;

/** One role, its offices gathered from every pin it sits on (like the job board's rows). */
interface Row {
  role: RoleData;
  companyName: string;
  companySlug: string;
  cities: string[];
  remote: boolean;
  searchText: string;
}

let indexFor: { data: MapData; rows: Row[]; byId: Map<number, Row>; payRank: PayRanker } | null = null;

function index(data: MapData) {
  if (indexFor?.data === data) return indexFor;
  const byId = new Map<number, Row>();
  const add = (role: RoleData, companyName: string, companySlug: string, city: string | null) => {
    let row = byId.get(role.id);
    if (!row) {
      row = { role, companyName, companySlug, cities: [], remote: false, searchText: "" };
      byId.set(role.id, row);
    }
    // A remote role sits at its company's main office on the map only so it
    // has somewhere to be drawn; it isn't based there.
    if (role.isRemote) row.remote = true;
    else if (city && !row.cities.includes(city)) row.cities.push(city);
  };
  for (const pin of data.pins) {
    const city = pin.city ? [pin.city, pin.state].filter(Boolean).join(", ") : null;
    for (const role of pin.roles) add(role, pin.companyName, pin.companySlug, city);
  }
  for (const c of data.remoteCompanies) for (const role of c.roles) add(role, c.companyName, c.companySlug, null);
  const rows = [...byId.values()];
  for (const r of rows) r.searchText = `${r.role.title} ${r.companyName} ${r.cities.join(" ")}${r.remote ? " remote" : ""}`.toLowerCase();
  indexFor = { data, rows, byId, payRank: buildPayRanker(data.pins, data.remoteCompanies) };
  return indexFor;
}

const STATE_CODES = new Set(Object.values(US_STATE_NAMES));
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A location filter: "VA" or "Virginia" matches roles in that state only
 * (not Sunnyvale, CA), and anything else matches whole words of "City, ST",
 * so "New York", "Austin, TX" and "San" work but "york" inside a word doesn't.
 * Returns null for an empty filter.
 */
export function placeMatcher(location: string | undefined): ((city: string | null, state: string | null) => boolean) | null {
  const where = (location ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!where) return null;
  const code = where.length === 2 && STATE_CODES.has(where.toUpperCase()) ? where.toUpperCase() : US_STATE_NAMES[where];
  const words = new RegExp(`(^|[^a-z0-9])${escapeRe(where)}($|[^a-z0-9])`);
  return (city, state) => {
    if (code && (state ?? "").toUpperCase() === code) return true;
    // A bare state code only ever means the state; a full name like
    // "New York" or "Washington" can be the city too.
    if (code && where.length === 2) return false;
    return words.test([city, state].filter(Boolean).join(", ").toLowerCase());
  };
}

/** "Sunnyvale, CA" -> ["Sunnyvale", "CA"]. */
const splitPlace = (place: string): [string, string | null] => {
  const i = place.lastIndexOf(", ");
  return i < 0 ? [place, null] : [place.slice(0, i), place.slice(i + 2)];
};

/** The public page for a role: crawlable, no signup needed. */
export function rolePageUrl(companySlug: string, roleId: number, title: string): string {
  return `${SITE_URL}/companies/${companySlug}/${roleId}-${slugify(title) || "role"}/`;
}
export function companyPageUrl(companySlug: string): string {
  return `${SITE_URL}/companies/${companySlug}/`;
}

/** What an assistant gets back for each role in a list. */
function summary(row: Row, payRank: PayRanker, now: number) {
  const { role } = row;
  const since = openSince(roleDate(role), role.repostedFrom);
  const rank = payRank(role);
  return {
    id: role.id,
    title: role.title,
    company: row.companyName,
    company_slug: row.companySlug,
    level: SENIORITY_LABELS[role.seniority],
    locations: row.cities.length ? row.cities : null,
    remote: row.remote,
    salary: formatSalary(role.salaryMin, role.salaryMax, role.salaryCurrency, role.salaryPeriod) ?? "Not posted",
    pay_rank: rank ? `${payRankShort(rank)} for ${SENIORITY_LABELS[rank.seniority]} PM roles with a posted band` : null,
    open_for: daysOpenLabel(since, now),
    new_this_week: role.isNew,
    reposted: role.repostedFrom ? true : undefined,
    possible_ghost_job: ghostReason(role, now) ?? undefined,
    apply_url: role.url,
    tolara_url: rolePageUrl(row.companySlug, role.id, role.title),
  };
}

export interface SearchArgs {
  query?: string;
  company?: string;
  location?: string;
  levels?: Seniority[];
  min_salary?: number;
  remote?: "any" | "remote" | "in-office";
  industry?: string;
  posted_within_days?: number;
  new_only?: boolean;
  hide_ghost_jobs?: boolean;
  sort?: "newest" | "salary" | "company";
  limit?: number;
  offset?: number;
}

async function resolveCompanySlug(data: MapData, name: string): Promise<{ slug: string; name: string } | null> {
  const { rows } = index(data);
  const want = name.trim().toLowerCase();
  const wantSlug = slugify(name);
  const names = new Map<string, string>();
  for (const r of rows) names.set(r.companySlug, r.companyName);
  for (const [slug, n] of names) if (slug === want || slug === wantSlug || n.toLowerCase() === want) return { slug, name: n };
  // "capital one" -> "Capital One Financial": the first company whose name starts with it, then contains it.
  const starts = [...names].find(([, n]) => n.toLowerCase().startsWith(want));
  if (starts) return { slug: starts[0], name: starts[1] };
  const contains = [...names].find(([, n]) => n.toLowerCase().includes(want));
  return contains ? { slug: contains[0], name: contains[1] } : null;
}

function filtersFrom(args: SearchArgs): RoleFilters {
  const remote: RemoteMode = args.remote === "remote" ? "remote-only" : args.remote === "in-office" ? "office-only" : "all";
  return {
    ...EMPTY_FILTERS,
    seniority: new Set(args.levels ?? []),
    minSalary: args.min_salary ?? null,
    postedWithinDays: args.posted_within_days ?? null,
    newOnly: args.new_only ?? false,
    hideGhost: args.hide_ghost_jobs ?? false,
    remote,
    industry: args.industry ?? null,
  };
}

async function matchingRows(args: SearchArgs, now: number) {
  const data = await getMapData();
  const { rows, payRank } = index(data);
  let company: { slug: string; name: string } | null = null;
  if (args.company) {
    company = await resolveCompanySlug(data, args.company);
    if (!company) return { data, payRank, hits: [] as Row[], note: `No company named "${args.company}" has open PM roles on Tolara Scout right now.` };
  }
  const f = filtersFrom(args);
  const categoryOf = data.companyCategories ?? {};
  const words = (args.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const remoteOnly = (args.location ?? "").trim().toLowerCase() === "remote";
  const place = remoteOnly ? null : placeMatcher(args.location);
  const hits = rows.filter((r) => {
    if (company && r.companySlug !== company.slug) return false;
    if (f.industry && (categoryOf[r.companySlug] ?? "other") !== f.industry) return false;
    if (!roleMatches(r.role, f, now)) return false;
    if (remoteOnly && !r.remote) return false;
    if (place && !r.cities.some((c) => place(...splitPlace(c)))) return false;
    // Every word has to appear somewhere: "senior payments" finds senior payments roles.
    return words.every((w) => r.searchText.includes(w));
  });
  return { data, payRank, hits, note: company && company.name.toLowerCase() !== args.company!.trim().toLowerCase() ? `Showing ${company.name}.` : undefined };
}

export async function searchRoles(args: SearchArgs, now = Date.now()) {
  const { data, payRank, hits, note } = await matchingRows(args, now);
  const sort = args.sort ?? "newest";
  const top = (r: Row) => ((r.role.salaryPeriod ?? "year") === "year" ? (r.role.salaryMax ?? r.role.salaryMin ?? -1) : -1);
  const sorted = [...hits];
  if (sort === "salary") sorted.sort((a, b) => top(b) - top(a));
  else if (sort === "company") sorted.sort((a, b) => a.companyName.localeCompare(b.companyName) || a.role.title.localeCompare(b.role.title));
  else sorted.sort((a, b) => (roleDate(b.role) ?? 0) - (roleDate(a.role) ?? 0));
  const limit = Math.min(Math.max(args.limit ?? 20, 1), 50);
  const offset = Math.max(args.offset ?? 0, 0);
  return {
    total_matching: hits.length,
    showing: `${hits.length === 0 ? 0 : offset + 1}-${Math.min(offset + limit, hits.length)}`,
    note,
    data_updated: data.generatedAt,
    roles: sorted.slice(offset, offset + limit).map((r) => summary(r, payRank, now)),
  };
}

export async function getRole(roleId: number, now = Date.now()) {
  const data = await getMapData();
  const { byId, payRank, rows } = index(data);
  const row = byId.get(roleId);
  if (!row) {
    const closed = data.changes.closedRoles.find((r) => r.id === roleId);
    return closed
      ? { closed: true, message: `${closed.title} at ${closed.companyName} closed on ${closed.closedAt.slice(0, 10)}.` }
      : { closed: true, message: `Role ${roleId} isn't open on Tolara Scout. It may have closed, or the id may be wrong.` };
  }
  const file = await getCompanyFile(row.companySlug);
  const detail = file?.roles.find((r) => r.id === roleId);
  const others = rows.filter((r) => r.companySlug === row.companySlug && r.role.id !== roleId).length;
  return {
    ...summary(row, payRank, now),
    team: detail?.team ?? undefined,
    posted_location: row.role.location,
    what_the_role_focuses_on: detail?.focus?.bullets ?? undefined,
    other_open_pm_roles_at_company: others,
    company_page: companyPageUrl(row.companySlug),
  };
}

export async function getCompany(name: string, now = Date.now()) {
  const data = await getMapData();
  const company = await resolveCompanySlug(data, name);
  if (!company) return { found: false, message: `No company named "${name}" has open PM roles on Tolara Scout right now.` };
  const { rows, payRank } = index(data);
  const file = await getCompanyFile(company.slug);
  const roles = rows
    .filter((r) => r.companySlug === company.slug)
    .sort((a, b) => (roleDate(b.role) ?? 0) - (roleDate(a.role) ?? 0));
  const p = file?.intelligence?.profile ?? null;
  const weeks = file?.pulse?.weeks ?? [];
  const category = data.categories?.find((c) => c.id === data.companyCategories?.[company.slug])?.label ?? null;
  return {
    found: true,
    name: company.name,
    slug: company.slug,
    industry: category,
    about: p
      ? {
          description: p.description,
          founded: p.founded,
          headquarters: p.headquarters,
          employees: p.employees,
          website: p.website,
          linkedin: p.linkedinCompanyUrl,
        }
      : null,
    hiring_signals: file?.signals.map((s) => `${s.text} (${s.detail})`) ?? [],
    hiring_trend_by_week: weeks.slice(-8).map((w) => ({ week_of: w.start.slice(0, 10), open: w.open, opened: w.opened, closed: w.closed })),
    leaders: (file?.intelligence?.leaders ?? []).slice(0, 8).map((l) => ({ name: l.name, title: l.title, linkedin: l.linkedinUrl })),
    recent_news: (file?.intelligence?.news ?? []).slice(0, 5).map((n) => ({ title: n.title, source: n.source, date: n.publishedAt?.slice(0, 10) ?? null, url: n.url })),
    open_pm_roles: roles.length,
    roles: roles.map((r) => summary(r, payRank, now)),
    company_page: companyPageUrl(company.slug),
  };
}

export async function whatsNew(args: SearchArgs & { days?: number }, now = Date.now()) {
  const days = Math.min(Math.max(args.days ?? 1, 1), 7);
  const since = now - days * DAY;
  // "New" means first seen by our sync in the window, so a role that a board
  // backdated still counts as news the day it appears.
  const { data, payRank, hits, note } = await matchingRows({ ...args, posted_within_days: undefined }, now);
  const added = hits
    .filter((r) => Date.parse(r.role.firstSeenAt) >= since)
    .sort((a, b) => Date.parse(b.role.firstSeenAt) - Date.parse(a.role.firstSeenAt));
  const limit = Math.min(Math.max(args.limit ?? 30, 1), 50);

  const company = args.company ? await resolveCompanySlug(data, args.company) : null;
  const words = (args.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const place = (args.location ?? "").trim().toLowerCase() === "remote" ? null : placeMatcher(args.location);
  const closed = data.changes.closedRoles.filter((r) => {
    if (Date.parse(r.closedAt) < since) return false;
    if (company && r.companySlug !== company.slug) return false;
    if (place && !place(r.city, r.state)) return false;
    const text = `${r.title} ${r.companyName} ${r.city ?? ""} ${r.state ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  return {
    window: `last ${days} day${days === 1 ? "" : "s"}`,
    last_sync: data.changes.lastSync?.finishedAt ?? data.generatedAt,
    note,
    new_roles_count: added.length,
    new_roles: added.slice(0, limit).map((r) => summary(r, payRank, now)),
    // The closed feed keeps title, company and office only, so level,
    // salary, remote and industry filters can't narrow it.
    closed_roles_note:
      args.levels?.length || args.min_salary || (args.remote && args.remote !== "any") || args.industry
        ? "Closed roles are filtered by company, keywords and location only."
        : undefined,
    closed_roles_count: closed.length,
    closed_roles: closed.slice(0, limit).map((r) => ({
      title: r.title,
      company: r.companyName,
      location: [r.city, r.state].filter(Boolean).join(", ") || null,
      closed: r.closedAt.slice(0, 10),
    })),
  };
}

export async function overview(now = Date.now()) {
  const data = await getMapData();
  const { rows } = index(data);
  const byLevel = Object.fromEntries(SENIORITY_TIERS.map((t) => [SENIORITY_LABELS[t], rows.filter((r) => r.role.seniority === t).length]));
  const cityCount = new Map<string, number>();
  for (const r of rows) for (const c of r.cities) cityCount.set(c, (cityCount.get(c) ?? 0) + 1);
  return {
    open_pm_roles: rows.length,
    companies: new Set(rows.map((r) => r.companySlug)).size,
    remote_roles: rows.filter((r) => r.remote).length,
    new_this_week: rows.filter((r) => r.role.isNew).length,
    possible_ghost_jobs: rows.filter((r) => ghostReason(r.role, now)).length,
    by_level: byLevel,
    top_cities: [...cityCount].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([city, n]) => ({ city, roles: n })),
    levels: SENIORITY_TIERS.map((t) => ({ id: t, label: SENIORITY_LABELS[t] })),
    industries: data.categories ?? [],
    data_updated: data.generatedAt,
    site: SITE_URL,
  };
}

// ---------------------------------------------------------------------------
// The eng family (phase 6, December 2026). The eng board's roles live in
// per-city chunks, so a scoped search reads only the chunks it needs and
// only an unscoped search hydrates everything (once per cache window, not
// per question). Age rules mirror the board: the posting date when the
// board gives one, a first-seen date only when it falls after the eng
// fill baseline, and no age-derived flags otherwise.
// ---------------------------------------------------------------------------

import { getEngAllRows, getEngCityChunk, getEngMapData, getEngRemoteChunk } from "./data.js";
import type { EngMapData, EngRoleData } from "../../src/eng/types.js";

interface EngRow {
  role: EngRoleData;
  companyName: string;
  companySlug: string;
  city: string | null;
  state: string | null;
  remote: boolean;
  searchText: string;
}

/** The eng board's own date rule: postedAt first; firstSeenAt only after
 *  the fill baseline; null otherwise (see server/export/roleFacets.ts). */
/** The eng board's age rule (December 18 revision): the posting's own date
 *  first; first-seen only when the export's per-board gate allowed it —
 *  the role row's firstSeenAges flag, baked from sync_runs timing so a
 *  board's first eng search never reads as new. */
function engRoleDate(role: EngRoleData): number | null {
  if (role.postedAt != null && !Number.isNaN(Date.parse(role.postedAt))) return Date.parse(role.postedAt);
  if (role.firstSeenAges !== true) return null;
  const seen = Date.parse(role.firstSeenAt);
  return Number.isNaN(seen) ? null : seen;
}

function engGhostReason(role: EngRoleData, ghostDays: number, now: number): string | null {
  const since = engRoleDate(role);
  if (since == null) return null;
  const days = Math.floor((now - since) / DAY);
  if (days >= ghostDays) {
    return `Open ${days} days. Postings up this long are often already filled, on hold, or kept up to collect résumés.`;
  }
  return null;
}

async function engRowsForScope(
  args: { query?: string; company?: string; location?: string; new_only?: boolean; hide_ghost_jobs?: boolean },
  now: number,
): Promise<{ map: EngMapData; rows: EngRow[]; note?: string; cityNote?: string }> {
  const map = await getEngMapData();
  const words = (args.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const remoteOnly = (args.location ?? "").trim().toLowerCase() === "remote";
  const place = remoteOnly ? null : placeMatcher(args.location);
  const want = (args.company ?? "").trim().toLowerCase();
  const companySlugs = want
    ? new Set(
        map.pins
          .filter((p) => p.companyName.toLowerCase().includes(want) || p.companySlug.includes(want.replace(/\s+/g, "-")))
          .map((p) => p.companySlug),
      )
    : null;

  const rows: EngRow[] = [];
  // One row per role, cities merged from every pin it sits on — the PM
  // path's index() dedupes the same way, and a multi-office role must not
  // appear three times in a result list or a "what's new" count.
  const byId = new Map<number, EngRow>();
  const pushRole = (role: EngRoleData, companyName: string, companySlug: string, city: string | null, state: string | null) => {
    if (companySlugs && !companySlugs.has(companySlug)) return;
    const text = `${role.title} ${companyName} ${city ?? ""} ${state ?? ""}`.toLowerCase();
    if (!words.every((w) => text.includes(w))) return;
    const existing = byId.get(role.id);
    if (existing) {
      // The same posting pinned at several offices: merge, don't duplicate.
      if (role.isRemote) existing.remote = true;
      const label = [city, state].filter(Boolean).join(", ");
      if (label && !existing.searchText.includes(label.toLowerCase())) existing.searchText += ` ${label.toLowerCase()}`;
      return;
    }
    if (args.new_only && !role.isNew) return;
    if (args.hide_ghost_jobs && engGhostReason(role, map.ghostDays, now) != null) return;
    byId.set(role.id, {
      role,
      companyName,
      companySlug,
      city,
      state,
      remote: role.isRemote,
      searchText: `${text}${role.isRemote ? " remote" : ""}`,
    });
  };

  if (companySlugs && companySlugs.size === 0) {
    return { map, rows: [], note: `No company named "${args.company}" has open engineering roles on Tolara Scout right now.` };
  }

  if (remoteOnly || place || companySlugs) {
    // Scoped: read only the chunks that can hold matches. A company's
    // pins are known from the slim map-data, so its query fetches just
    // the cities where it has pins — never all 288.
    const cities = map.cities.filter((c) => {
      if (companySlugs) {
        return map.pins.some((p) => companySlugs.has(p.companySlug) && p.city === c.city && p.state === c.state);
      }
      return place ? place(c.city, c.state) : true;
    });
    for (const city of cities) {
      const chunk = await getEngCityChunk(city.file);
      if (!chunk) continue;
      for (const pin of chunk.pins) {
        if (place && !place(pin.city, pin.state)) continue;
        for (const role of pin.roles) {
          if (remoteOnly && !role.isRemote) continue;
          pushRole(role, pin.companyName, pin.companySlug, pin.city, pin.state);
        }
      }
    }
    const remote = await getEngRemoteChunk();
    for (const company of remote?.remoteCompanies ?? []) {
      for (const role of company.roles) pushRole(role, company.companyName, company.companySlug, null, null);
    }
    return { map, rows: [...byId.values()] };
  }

  // Unscoped: everything, hydrated once per cache window.
  const all = await getEngAllRows();
  for (const row of all) pushRole(row, row.companyName, row.companySlug, row.city, row.state);
  return { map, rows: [...byId.values()] };
}

function engSummary(row: EngRow, map: EngMapData, now: number): Record<string, unknown> {
  const ghost = engGhostReason(row.role, map.ghostDays, now);
  const label = map.seniorityLabels[row.role.seniority] ?? row.role.seniority;
  const band =
    row.role.salaryMin != null || row.role.salaryMax != null
      ? formatSalary(row.role.salaryMin, row.role.salaryMax, row.role.salaryCurrency, row.role.salaryPeriod ?? "year")
      : null;
  const date = engRoleDate(row.role);
  const posted = row.role.postedAt?.slice(0, 10) ?? (date != null ? new Date(date).toISOString().slice(0, 10) : "unknown");
  return {
    role_id: row.role.id,
    title: row.role.title,
    company: row.companyName,
    location: [row.city, row.state].filter(Boolean).join(", ") || "remote",
    level: label,
    posted_pay_band: band,
    pay_percentile:
      row.role.payPercentile != null ? `top ${100 - row.role.payPercentile}% for ${label.toLowerCase()} roles` : null,
    posted: row.role.postedAt?.slice(0, 10) ?? (date != null ? new Date(date).toISOString().slice(0, 10) : "unknown"),
    ghost_job: ghost ?? null,
    apply_url: row.role.url,
    // The eng board has no per-role pages; the tolara_url is the company's
    // eng page (generated for every company with eng roles) — the role
    // itself lives on the company's own site via apply_url.
    tolara_url: `${SITE_URL}/eng/companies/${row.companySlug}/`,
    eng_board: `${SITE_URL}/eng/`,
  };
}

export async function searchEngRoles(
  args: {
    query?: string;
    company?: string;
    location?: string;
    levels?: string[];
    min_salary?: number;
    new_only?: boolean;
    hide_ghost_jobs?: boolean;
    sort?: string;
    limit?: number;
    offset?: number;
  },
  now = Date.now(),
) {
  const { map, rows, note } = await engRowsForScope(args, now);
  let hits = rows;
  if (args.levels?.length) hits = hits.filter((r) => args.levels!.includes(r.role.seniority));
  if (args.min_salary != null) {
    hits = hits.filter((r) => {
      if ((r.role.salaryPeriod ?? "year") !== "year" || (r.role.salaryCurrency ?? "USD") !== "USD") return false;
      const ceiling = r.role.salaryMax ?? r.role.salaryMin;
      return ceiling != null && ceiling >= args.min_salary!;
    });
  }
  const sort = args.sort ?? "newest";
  const sorted = [...hits];
  if (sort === "salary") {
    sorted.sort((a, b) => (b.role.salaryMax ?? b.role.salaryMin ?? -1) - (a.role.salaryMax ?? a.role.salaryMin ?? -1));
  } else if (sort === "company") {
    sorted.sort((a, b) => a.companyName.localeCompare(b.companyName) || a.role.title.localeCompare(b.role.title));
  } else {
    sorted.sort((a, b) => (engRoleDate(b.role) ?? 0) - (engRoleDate(a.role) ?? 0));
  }
  const limit = Math.min(Math.max(args.limit ?? 20, 1), 50);
  const offset = Math.max(args.offset ?? 0, 0);
  return {
    board: "eng",
    total_matching: sorted.length,
    showing: `${sorted.length === 0 ? 0 : offset + 1}-${Math.min(offset + limit, sorted.length)}`,
    note,
    data_updated: map.generatedAt,
    roles: sorted.slice(offset, offset + limit).map((r) => engSummary(r, map, now)),
  };
}

export async function getEngCompany(name: string, now = Date.now()) {
  const map = await getEngMapData();
  const want = name.trim().toLowerCase();
  const slugGuess = want.replace(/\s+/g, "-");
  const pins = map.pins.filter(
    (p) => p.companyName.toLowerCase().includes(want) || p.companySlug.includes(slugGuess),
  );
  if (pins.length === 0) {
    return { found: false, message: `No company named "${name}" has open engineering roles on Tolara Scout right now.` };
  }
  const { rows } = await engRowsForScope({ company: pins[0].companyName }, now);
  const company = pins[0];
  // The PM site's per-company file carries family-neutral intel: profile,
  // leaders, news, hiring signals.
  const file = await getCompanyFile(company.companySlug);
  const p = file?.intelligence?.profile ?? null;
  const sorted = [...rows].sort((a, b) => (engRoleDate(b.role) ?? 0) - (engRoleDate(a.role) ?? 0));
  return {
    found: true,
    board: "eng",
    name: company.companyName,
    slug: company.companySlug,
    industry: map.categories?.find((c) => c.id === map.companyCategories?.[company.companySlug])?.label ?? null,
    about: p
      ? {
          description: p.description,
          founded: p.founded,
          headquarters: p.headquarters,
          employees: p.employees,
          website: p.website,
          linkedin: p.linkedinCompanyUrl,
        }
      : null,
    open_eng_roles: sorted.length,
    roles: sorted.slice(0, 50).map((r) => engSummary(r, map, now)),
    eng_board: `${SITE_URL}/eng/`,
    pm_board: `${SITE_URL}/#/jobs`,
  };
}

/**
 * The eng board's "what's new" (December 18 revision). A role counts as
 * new by its POSTING DATE when it has one; a first-seen date counts only
 * when the export's per-board gate allowed it (the role row's
 * firstSeenAges flag, baked from sync_runs timing) — a board's first eng
 * search is not news, so the thousands of postings that appeared the
 * night the big-tech searches went live stay unaged unless their own
 * dates say otherwise (see server/export/exportEngData.ts).
 */
export async function whatsNewEng(
  args: { query?: string; company?: string; location?: string; days?: number; limit?: number },
  now = Date.now(),
) {
  const days = Math.min(Math.max(args.days ?? 1, 1), 7);
  const since = now - days * DAY;
  const { map, rows } = await engRowsForScope({ query: args.query, company: args.company, location: args.location }, now);
  const added = rows
    // New = a posting date inside the window, or (when the board's own
    // first search is behind it) a first-seen inside the window.
    .filter((r) => {
      const posted = r.role.postedAt != null ? Date.parse(r.role.postedAt) : Number.NaN;
      if (!Number.isNaN(posted)) return posted >= since;
      return r.role.firstSeenAges === true && Date.parse(r.role.firstSeenAt) >= since;
    })
    .sort((a, b) => (engRoleDate(b.role) ?? 0) - (engRoleDate(a.role) ?? 0));
  const words = (args.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const place = (args.location ?? "").trim().toLowerCase() === "remote" ? null : placeMatcher(args.location);
  const companySlugs = args.company
    ? new Set(
        map.pins
          .filter((p) => p.companyName.toLowerCase().includes(args.company!.trim().toLowerCase()))
          .map((p) => p.companySlug),
      )
    : null;
  const closed = map.changes.closedRoles.filter((r) => {
    if (Date.parse(r.closedAt) < since) return false;
    if (companySlugs && !companySlugs.has(r.companySlug)) return false;
    if (place && !place(r.city, r.state)) return false;
    const text = `${r.title} ${r.companyName} ${r.city ?? ""} ${r.state ?? ""}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
  const limit = Math.min(Math.max(args.limit ?? 30, 1), 50);
  return {
    board: "eng",
    window: `last ${days} day${days === 1 ? "" : "s"}`,
    note:
      "Eng ages come from postings' own dates; the eng board's initial load is baseline and never counts as new.",
    new_roles_count: added.length,
    new_roles: added.slice(0, limit).map((r) => engSummary(r, map, now)),
    closed_roles_count: closed.length,
    closed_roles: closed.slice(0, limit).map((r) => ({
      title: r.title,
      company: r.companyName,
      location: [r.city, r.state].filter(Boolean).join(", ") || null,
      closed: r.closedAt.slice(0, 10),
    })),
    data_updated: map.generatedAt,
    last_sync: map.changes.lastSync?.finishedAt ?? null,
  };
}

export async function engOverview() {  const map = await getEngMapData();
  return {
    board: "eng",
    open_eng_roles: map.roleCount,
    companies: map.companyCount,
    cities: map.cities.length,
    pending_geocode: map.pendingGeocode > 0 ? map.pendingGeocode : undefined,
    pay_medians_by_level: Object.fromEntries(
      Object.entries(map.pay).map(([tier, s]) => [map.seniorityLabels[tier as keyof typeof map.seniorityLabels] ?? tier, s.median != null ? `$${Math.round(s.median / 1000)}K` : null]),
    ),
    with_posted_pay_date: map.postedAtCoverage != null ? `${Math.round(map.postedAtCoverage * 100)}%` : null,
    industries: map.categories,
    added_this_week: map.changes.added,
    closed_last_week: map.changes.closed,
    data_updated: map.generatedAt,
    eng_board: `${SITE_URL}/eng/`,
  };
}
