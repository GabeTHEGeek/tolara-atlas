/**
 * export/roleFacets.ts
 * Facts about a role that both exports derive the same way: how senior it
 * is, and whether it counts as new. Lives here rather than in either
 * export because map-data.json and the per-company detail files must agree
 * -- a role badged NEW in the map's filter bar and not on its own role page
 * (or vice versa) reads as a bug even when both rules are individually
 * defensible.
 *
 * Phase 5: both facts are family-parameterized. The PM family keeps its
 * exact historical behavior (default family). The eng family has its own
 * tier patterns/labels (Staff lands in the principal tier, EM/Director+ in
 * the director tier) and a stricter new-role rule: eng age is read from
 * the board's own posting date ONLY -- the eng database's first fill gave
 * every role the same first_seen_at, so that column can never stand in for
 * a posting date there (see the December 2026 phase-5 decision).
 */

import type { RoleFamily } from "../db/client.js";

export const NEW_ROLE_DAYS = 7;

/**
 * Seniority tiers, ordered lowest to highest. The map's filter chips render
 * in this order, so it's the array that's authoritative, not the union type.
 */
export const SENIORITY_TIERS = ["associate", "mid", "senior", "principal", "director"] as const;
export type Seniority = (typeof SENIORITY_TIERS)[number];

export const SENIORITY_LABELS: Record<Seniority, string> = {
  associate: "Associate",
  mid: "Mid",
  senior: "Senior",
  principal: "Principal / GPM",
  director: "Director+",
};

export const ENG_SENIORITY_LABELS: Record<Seniority, string> = {
  associate: "Associate / New grad",
  mid: "Mid",
  senior: "Senior",
  principal: "Staff / Principal",
  director: "EM / Director+",
};

// Matched high tier first: "Senior Director of Product" is a director role,
// not a senior one, and "Associate Director" is a director role too -- so
// the associate test has to come last, not first. Each pattern is matched
// against the lowercased title with word boundaries, so "Leadership" in a
// team name doesn't make a role a "Lead".
const SENIORITY_PATTERNS: Array<[Seniority, RegExp]> = [
  ["director", /\b(director|vp|vice president|head of|chief|cpo|svp|evp)\b/],
  ["principal", /\b(principal|distinguished|group product manager|gpm|group pm)\b/],
  ["senior", /\b(senior|sr\.?|staff|lead)\b/],
  ["associate", /\b(associate|assoc\.?|junior|jr\.?|apm|intern|entry.level)\b/],
];

// The eng family's ladder. Staff is a tier ABOVE senior in engineering
// titles, so it moves out of PM's "senior" pattern into principal, and
// engineering managers join the director tier (the leadership tier the
// December 2026 scope decided to include). The manager/engineering pair
// covers "Engineering Manager", "Manager, Software Engineering" and
// "Manager of Engineering" without catching "Engineering Product
// Configuration Manager" (manager first, engineering nowhere after it).
const ENG_SENIORITY_PATTERNS: Array<[Seniority, RegExp]> = [
  [
    "director",
    /\b(?:director|vp|vice president|head of|chief|svp|evp|(?:engineering|eng)\s+manager|sw\s+em)\b|\bmanager\b[,\s]+(?:[a-z]+\s+){0,2}(?:engineering|eng)\b|\bmanager\s+of\s+(?:engineering|eng)\b/,
  ],
  ["principal", /\b(principal|distinguished|staff)\b/],
  ["senior", /\b(senior|sr\.?|lead)\b/],
  ["associate", /\b(associate|assoc\.?|junior|jr\.?|intern|entry.level|graduate|university|new\s?grad)\b/],
];

/**
 * Best-guess seniority from the posting's own title -- the only signal the
 * ATS gives us for free. "mid" is the unlabeled default, which is a real
 * tier (a plain "Product Manager" is a mid-level posting) but also absorbs
 * anything worded unusually; it's the residual bucket, not a claim.
 */
export function seniorityOf(title: string, family: RoleFamily = "pm"): Seniority {
  const t = title.toLowerCase();
  const patterns = family === "eng" ? ENG_SENIORITY_PATTERNS : SENIORITY_PATTERNS;
  for (const [tier, pattern] of patterns) {
    if (pattern.test(t)) return tier;
  }
  return "mid";
}

/** SQLite's datetime('now') is "YYYY-MM-DD HH:MM:SS" in UTC. */
export function sqliteToIso(ts: string): string {
  return new Date(`${ts.replace(" ", "T")}Z`).toISOString();
}

export function daysSince(iso: string, now: number): number {
  return Math.floor((now - Date.parse(iso)) / 86_400_000);
}

/**
 * A role is "new" if its own posting date is within the last week. Without
 * a posting date, our first-seen date stands in -- but only for companies
 * we'd already been tracking for over a week, or every role at a company
 * added yesterday would be flagged new.
 */
export function isNewRole(
  role: { posted_at: string | null; first_seen_at: string },
  companyTrackedSince: string,
  now: number,
): boolean {
  if (role.posted_at && !Number.isNaN(Date.parse(role.posted_at))) {
    return daysSince(role.posted_at, now) <= NEW_ROLE_DAYS;
  }
  const firstSeen = sqliteToIso(role.first_seen_at);
  return daysSince(companyTrackedSince, now) > NEW_ROLE_DAYS && daysSince(firstSeen, now) <= NEW_ROLE_DAYS;
}

/**
 * The eng family's new-role rule (December 2026 decision, revised December
 * 18): the board's own posting date first; a first-seen date only when the
 * role has none — and only when that first-seen falls in a LATER sync than
 * its own board's first eng sync (the per-board baseline). A board's first
 * eng search isn't news: when the big-tech searches went live, thousands of
 * postings appeared "for the first time" in one night, and none of them may
 * read as newly posted. The export computes the per-board gate
 * (`firstSeenAges` on each role row, from sync_runs timing); a role with
 * neither a posting date nor a reliable first-seen carries no age-derived
 * flags at all.
 */
export function isNewEngRole(
  postedAt: string | null,
  firstSeenIso: string,
  firstSeenAges: boolean,
  now: number,
): boolean {
  if (postedAt != null && !Number.isNaN(Date.parse(postedAt))) {
    return daysSince(postedAt, now) <= NEW_ROLE_DAYS;
  }
  return firstSeenAges && daysSince(firstSeenIso, now) <= NEW_ROLE_DAYS;
}
