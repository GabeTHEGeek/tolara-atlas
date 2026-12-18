/**
 * filters.ts
 * The map's role filters. Applied to the exported pin list in App.tsx
 * before anything renders, so the map, the company search, the open
 * company panel and the unmapped list all agree on which roles exist --
 * a pin whose roles are all filtered out disappears rather than opening
 * to an empty panel.
 *
 * Every field here is one the export already carries (see
 * server/export/roleFacets.ts); nothing is inferred in the browser.
 */

import { SENIORITY_TIERS, type LocationPinData, type RemoteCompanyData, type RoleData, type Seniority } from "./types.js";
import { ghostReason } from "./ghost.js";

export type RemoteMode = "all" | "office-only" | "remote-only";

export interface RoleFilters {
  // Empty set means "any" rather than "none" -- an empty filter shows
  // everything, which is also what an all-chips-off state should do.
  seniority: Set<Seniority>;
  // Dollars. A role has to publish a band to clear this bar at all: we
  // can't claim an unbanded posting pays above a floor, so filtering by
  // salary necessarily also filters to roles that state one. The UI says
  // so next to the control.
  minSalary: number | null;
  // Days. Falls back to firstSeenAt when the board's own postedAt is
  // missing or unparseable ("Posted Yesterday" and friends).
  postedWithinDays: number | null;
  newOnly: boolean;
  // Leave out roles tagged "Possible ghost job" (see ghost.ts).
  hideGhost: boolean;
  remote: RemoteMode;
  // An industry id from data/company-categories.json, or null for any.
  // A company with no label counts as "other".
  industry: string | null;
  // One company's slug, or null for every company: "all of Stripe's roles".
  company: string | null;
}

export const EMPTY_FILTERS: RoleFilters = {
  seniority: new Set(),
  minSalary: null,
  postedWithinDays: null,
  newOnly: false,
  hideGhost: false,
  remote: "all",
  industry: null,
  company: null,
};

export function isFiltering(f: RoleFilters): boolean {
  return (
    f.seniority.size > 0 || f.minSalary != null || f.postedWithinDays != null || f.newOnly || f.hideGhost || f.remote !== "all" || f.industry != null || f.company != null
  );
}

/**
 * The eng family's age rule (December 2026 decision): when set, a role's
 * age comes from the board's own posting date ONLY — and a first-seen
 * date is trusted as the fallback just when it falls AFTER this moment.
 * The eng database's first fill stamped every role with the same
 * first_seen_at, so a pre-baseline first-seen can never stand in for a
 * posting date on the eng board (map-data.json carries the eng export's
 * own baselineSeenAt for this). The PM app never calls this, so its
 * behavior is unchanged.
 */
let engBaselineMs: number | null = null;

export function setEngAgeBaseline(iso: string | null): void {
  const parsed = iso != null ? Date.parse(iso) : Number.NaN;
  engBaselineMs = Number.isNaN(parsed) ? null : parsed;
}

/**
 * The most recent date we can defend for a role: its own posting date when
 * the board gave us a real one, otherwise when our sync first saw it.
 * Returns null only if neither parses, in which case date filters skip it
 * rather than guessing.
 */
export function roleDate(role: Pick<RoleData, "postedAt" | "firstSeenAt">): number | null {
  if (role.postedAt) {
    const posted = Date.parse(role.postedAt);
    if (!Number.isNaN(posted)) return posted;
  }
  const seen = Date.parse(role.firstSeenAt);
  if (Number.isNaN(seen)) return null;
  if (engBaselineMs != null && seen <= engBaselineMs) {
    // Pre-baseline first-seen on the eng board: not an age signal.
    return null;
  }
  return seen;
}

export function roleMatches(role: RoleData, f: RoleFilters, now: number): boolean {
  if (f.seniority.size > 0 && !f.seniority.has(role.seniority)) return false;

  if (f.minSalary != null) {
    // An hourly or monthly band can't be compared to a yearly floor without
    // inventing an assumption about hours worked, so those roles sit out a
    // salary filter rather than being converted or silently passed.
    if ((role.salaryPeriod ?? "year") !== "year") return false;
    // Compare against the top of the band: a $150-200k role clears a $180k
    // floor, since that's a salary the role can actually pay.
    const ceiling = role.salaryMax ?? role.salaryMin;
    if (ceiling == null || ceiling < f.minSalary) return false;
  }

  if (f.newOnly && !role.isNew) return false;
  if (f.hideGhost && ghostReason(role, now) != null) return false;

  if (f.postedWithinDays != null) {
    const date = roleDate(role);
    if (date == null || now - date > f.postedWithinDays * 86_400_000) return false;
  }

  if (f.remote === "office-only" && role.isRemote) return false;
  if (f.remote === "remote-only" && !role.isRemote) return false;

  return true;
}

/**
 * Pins with their role lists narrowed, dropping any pin left with nothing.
 * roleCount is recomputed rather than kept, since it drives the pin's size
 * on the map and its "N open roles" heading.
 */
/** Whether a company is in the filtered industry. Industry is per company, not per role. */
function inIndustry(slug: string, f: RoleFilters, categoryOf: Record<string, string>): boolean {
  if (f.company != null && slug !== f.company) return false;
  return f.industry == null || (categoryOf[slug] ?? "other") === f.industry;
}

export function filterPins(
  pins: LocationPinData[],
  f: RoleFilters,
  now: number,
  categoryOf: Record<string, string> = {},
): LocationPinData[] {
  if (!isFiltering(f)) return pins;
  const out: LocationPinData[] = [];
  for (const pin of pins) {
    if (!inIndustry(pin.companySlug, f, categoryOf)) continue;
    const roles = pin.roles.filter((r) => roleMatches(r, f, now));
    if (roles.length > 0) out.push({ ...pin, roles, roleCount: roles.length });
  }
  return out;
}

export function filterRemoteCompanies(
  companies: RemoteCompanyData[],
  f: RoleFilters,
  now: number,
  categoryOf: Record<string, string> = {},
): RemoteCompanyData[] {
  if (!isFiltering(f)) return companies;
  const out: RemoteCompanyData[] = [];
  for (const company of companies) {
    if (!inIndustry(company.companySlug, f, categoryOf)) continue;
    const roles = company.roles.filter((r) => roleMatches(r, f, now));
    if (roles.length > 0) out.push({ ...company, roles, roleCount: roles.length });
  }
  return out;
}

/** Distinct roles across pins and the unmapped list -- a role open in three offices counts once. */
export function countRoles(pins: LocationPinData[], remoteCompanies: RemoteCompanyData[]): number {
  const ids = new Set<number>();
  for (const pin of pins) for (const role of pin.roles) ids.add(role.id);
  for (const company of remoteCompanies) for (const role of company.roles) ids.add(role.id);
  return ids.size;
}

/**
 * The filters as job-board URL params, and back. Only non-default values
 * are written, so an unfiltered list is a bare #/jobs. Unrecognised values
 * are dropped on the way in rather than trusted -- the link may have been
 * hand-edited or come from an older version.
 */
export function filtersToParams(f: RoleFilters, params: URLSearchParams): void {
  for (const key of ["sen", "pay", "posted", "new", "ghost", "where", "ind", "co"]) params.delete(key);
  if (f.seniority.size > 0) params.set("sen", SENIORITY_TIERS.filter((t) => f.seniority.has(t)).join(","));
  if (f.minSalary != null) params.set("pay", String(f.minSalary));
  if (f.postedWithinDays != null) params.set("posted", String(f.postedWithinDays));
  if (f.newOnly) params.set("new", "1");
  if (f.hideGhost) params.set("ghost", "hide");
  if (f.remote !== "all") params.set("where", f.remote);
  if (f.industry != null) params.set("ind", f.industry);
  if (f.company != null) params.set("co", f.company);
}

export function filtersFromParams(params: URLSearchParams): RoleFilters {
  const positive = (v: string | null) => {
    const n = v ? Number(v) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const where = params.get("where");
  return {
    seniority: new Set(
      (params.get("sen") ?? "").split(",").filter((t): t is Seniority => (SENIORITY_TIERS as readonly string[]).includes(t)),
    ),
    minSalary: positive(params.get("pay")),
    postedWithinDays: positive(params.get("posted")),
    newOnly: params.get("new") === "1",
    hideGhost: params.get("ghost") === "hide",
    remote: where === "office-only" || where === "remote-only" ? where : "all",
    // Not checked against the category list here (it arrives with the map
    // data); an unknown id just matches nothing until it's cleared.
    industry: /^[a-z-]+$/.test(params.get("ind") ?? "") ? params.get("ind") : null,
    company: /^[a-z0-9-]+$/.test(params.get("co") ?? "") ? params.get("co") : null,
  };
}
