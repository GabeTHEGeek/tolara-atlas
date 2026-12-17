/**
 * scripts/audit-eng-filter.ts
 *
 * Phase-2 diagnostic for the engineering title filter: fetches real,
 * unfiltered postings and reports what the filter would keep and drop, so
 * scope decisions get made against actual boards instead of guesses.
 *
 * Corpus (read-only, nothing touches a database): every verified board on
 * greenhouse/ashby/lever/bamboohr/workday/icims through the same adapters
 * the sync uses (default stride 1 = the whole companies.csv universe),
 * plus TikTok's whole board and Amazon's 200 newest "software engineer"
 * postings. Microsoft/Google/Meta/Apple get eng searches in phase 4;
 * their title patterns are pinned in scripts/test-title-filters.ts.
 *
 * Two filter modes, mirroring the sync:
 *   broad  — every company not in company-categories.json's `hardware`
 *            category (generic "engineer"/"developer" includes allowed)
 *   strict — the hardware category's 43 companies (software token,
 *            abbreviation or eng leadership required; "Welding Engineer"
 *            and friends dropped)
 *
 * Output:
 *   - totals: postings, applied eng matches, PM matches, ratio
 *   - per-hardware-company table: strict (applied) vs broad counts, with
 *     sample strict-dropped titles
 *   - SUSPECTS: companies NOT labelled hardware whose eng matches are
 *     >30% software-token-less (min 5 matches) — the labelling backlog,
 *     per the December 2026 decision
 *   - every FDE match, listed separately
 *   - 50 random applied matches / 50 random near-misses, seeded so the
 *     same sample reproduces run to run
 *
 * Usage: npx tsx scripts/audit-eng-filter.ts [--stride=1] [--sample=50]
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { parseCompaniesCsv, type CompanyRow } from "../server/ingestion/csv.js";
import { searchGreenhouse } from "../server/ingestion/sources/greenhouse.js";
import { searchAshby } from "../server/ingestion/sources/ashby.js";
import { searchLever } from "../server/ingestion/sources/lever.js";
import { searchBambooHr } from "../server/ingestion/sources/bamboohr.js";
import { searchWorkday } from "../server/ingestion/sources/workday.js";
import { searchIcims } from "../server/ingestion/sources/icims.js";
import { searchTikTok } from "../server/ingestion/sources/tiktok.js";
import {
  matchesEngineeringFilter,
  engineeringMatchReason,
  engineeringExclusion,
} from "../server/ingestion/filters/engineering.js";
import { matchesProductManagerFilter } from "../server/ingestion/filters/productManager.js";
import type { RawJob } from "../server/ingestion/sources/types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COMPANIES_CSV_PATH = path.join(__dirname, "..", "data", "companies.csv");
const CATEGORIES_PATH = path.join(__dirname, "..", "data", "company-categories.json");

const args = process.argv.slice(2);
function numFlag(name: string, fallback: number): number {
  const found = args.find((a) => a.startsWith(`--${name}=`));
  return found ? Number(found.split("=")[1]) || fallback : fallback;
}
const STRIDE = numFlag("stride", 1);
const SAMPLE = numFlag("sample", 50);

// Same slug rule as sync.ts's local slugify — kept local here too, the
// way scripts/check-companies.ts does it.
function slugify(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

interface CategoryFile {
  categories: Array<{ id: string; companies: string[] }>;
}
const categoryText = JSON.parse(readFileSync(CATEGORIES_PATH, "utf-8")) as CategoryFile;
const HARDWARE_SLUGS = new Set<string>(
  (categoryText.categories.find((c) => c.id === "hardware")?.companies ?? []),
);

// Deterministic sampling: same seed -> same 50 matches/near-misses on
// re-runs, so two people reviewing this output see the same list.
function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(42);
function sample<T>(items: T[], n: number): T[] {
  const pool = [...items];
  const out: T[] = [];
  while (out.length < n && pool.length > 0) {
    out.push(pool.splice(Math.floor(rng() * pool.length), 1)[0]);
  }
  return out;
}

interface Posting {
  company: string;
  platform: string;
  title: string;
}

const PLATFORM_ADAPTERS = {
  greenhouse: searchGreenhouse,
  ashby: searchAshby,
  lever: searchLever,
  bamboohr: searchBambooHr,
  workday: searchWorkday,
  icims: searchIcims,
} as const;
type StridedPlatform = keyof typeof PLATFORM_ADAPTERS;

async function fetchStride(platform: StridedPlatform, rows: CompanyRow[]): Promise<Posting[]> {
  const boards = rows.map((r) => r.token);
  const nameByToken = new Map(rows.map((r) => [r.token, r.company]));
  console.log(`Fetching ${boards.length} ${platform} boards unfiltered...`);
  const { jobs } = await PLATFORM_ADAPTERS[platform]("", { boards, limit: 3000 });
  return jobs.map((j: RawJob) => ({ company: nameByToken.get(j.board) ?? j.board, platform, title: j.title }));
}

/**
 * Amazon's eng titles for the corpus: same keyless search endpoint
 * sources/amazon.ts uses daily, queried with "software engineer", two
 * pages, 1 request/second. Enough to exercise real SDE-style titles;
 * Amazon's full eng coverage arrives with phase 4's per-family queries.
 */
async function fetchAmazonEng(): Promise<Posting[]> {
  const USER_AGENT = "Mozilla/5.0 (compatible, TolaraAtlas/0.1; +https://github.com/GabeTHEGeek/tolara-atlas)";
  const out: Posting[] = [];
  for (let page = 0; page < 2; page++) {
    const url = new URL("https://www.amazon.jobs/en/search.json");
    url.searchParams.set("base_query", "software engineer");
    url.searchParams.set("country", "USA");
    url.searchParams.set("result_limit", "100");
    url.searchParams.set("offset", String(page * 100));
    url.searchParams.set("sort", "recent");
    try {
      const resp = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
      if (!resp.ok) break;
      const data = (await resp.json()) as { jobs?: Array<{ title?: string }> };
      for (const j of data.jobs ?? []) if (j.title) out.push({ company: "Amazon", platform: "amazon", title: j.title });
    } catch {
      break; // corpus nicety, not worth failing the audit over
    }
    if (page === 0) await new Promise((r) => setTimeout(r, 1000));
  }
  console.log(`Fetched ${out.length} Amazon "software engineer" postings.`);
  return out;
}

const FDE_PATTERN = /forward[\s-]deployed|\bfde\b/i;
const ENG_SIGNAL = /\b(engineer|engineering|developer|devops|sre|sdet|swe|sde|fde)\b/i;

interface CompanyStat {
  company: string;
  slug: string;
  total: number;
  broad: number;
  strict: number; // how many would survive strict mode
  applied: number; // broad unless hardware-labelled, then strict
  strictDropped: string[]; // sample of what strict cut (hardware cos)
  labelled: boolean; // in any category at all
}

const stats = new Map<string, CompanyStat>();
function statFor(company: string): CompanyStat {
  let s = stats.get(company);
  if (!s) {
    const slug = slugify(company);
    // "labelled" = appears in ANY category (the suspect list separates
    // unlabelled companies from other-category ones).
    s = {
      company,
      slug,
      total: 0,
      broad: 0,
      strict: 0,
      applied: 0,
      strictDropped: [],
      labelled: categoryText.categories.some((c) => c.companies.includes(slug)),
    };
    stats.set(company, s);
  }
  return s;
}

async function main() {
  const csvText = readFileSync(COMPANIES_CSV_PATH, "utf-8");
  const verified = parseCompaniesCsv(csvText).filter((r) => r.status === "verified");

  const postings: Posting[] = [];
  for (const platform of Object.keys(PLATFORM_ADAPTERS) as StridedPlatform[]) {
    const rows: CompanyRow[] = [];
    // Stride within each platform so a quick run can sample across the
    // whole alphabet of companies.csv, not just the first N rows.
    verified.forEach((r, i) => {
      if (r.platform === platform && (i % STRIDE === 0 || STRIDE === 1)) rows.push(r);
    });
    if (rows.length === 0) continue;
    postings.push(...(await fetchStride(platform, rows)));
  }

  console.log("Fetching TikTok's whole board...");
  const tiktok = await searchTikTok("", { boards: ["tiktok"], limit: 10000 });
  postings.push(...tiktok.jobs.map((j: RawJob) => ({ company: "TikTok", platform: "tiktok", title: j.title })));

  postings.push(...(await fetchAmazonEng()));

  const appliedMatches: Posting[] = [];
  const nearMisses: Posting[] = [];
  const pmMatches: Posting[] = [];

  for (const p of postings) {
    const s = statFor(p.company);
    s.total += 1;
    const isHardware = HARDWARE_SLUGS.has(s.slug);
    const broad = matchesEngineeringFilter(p.title);
    const strict = matchesEngineeringFilter(p.title, { strict: true });
    if (broad) s.broad += 1;
    if (strict) s.strict += 1;
    const applied = isHardware ? strict : broad;
    if (applied) {
      s.applied += 1;
      appliedMatches.push(p);
    } else if (isHardware && broad && s.strictDropped.length < 3) {
      s.strictDropped.push(p.title);
    }
    if (!broad && ENG_SIGNAL.test(p.title)) nearMisses.push(p);
    if (matchesProductManagerFilter(p.title)) pmMatches.push(p);
  }

  const companies = [...stats.values()];
  const hardwareCos = companies.filter((c) => HARDWARE_SLUGS.has(c.slug) && c.total > 0);

  console.log(`\nCorpus: ${postings.length} postings across ${companies.length} companies (stride ${STRIDE})`);
  console.log(`Applied eng matches: ${appliedMatches.length} (${((100 * appliedMatches.length) / postings.length).toFixed(1)}%)`);
  console.log(`PM matches: ${pmMatches.length} (${((100 * pmMatches.length) / postings.length).toFixed(1)}%)`);
  console.log(`Eng:PM ratio on this corpus: ${(appliedMatches.length / Math.max(pmMatches.length, 1)).toFixed(1)}:1`);
  console.log(`Near-misses (eng signal, no broad match): ${nearMisses.length}`);

  console.log(`\nHardware-category companies — strict applied vs broad (with samples of what strict cut):`);
  for (const c of hardwareCos.sort((a, b) => b.total - a.total)) {
    console.log(`  ${c.company}: applied ${c.applied}/${c.total} (broad would keep ${c.broad})`);
    for (const t of c.strictDropped) console.log(`    strict-dropped: ${t}`);
  }

  console.log(`\nSUSPECTS — not labelled hardware, >30% of broad matches lack a software token (min 5 matches):`);
  console.log(`  (companies to consider adding to the hardware category)`);
  const suspects = companies
    .filter((c) => !HARDWARE_SLUGS.has(c.slug) && c.broad >= 5 && c.broad - c.strict > c.broad * 0.3)
    .sort((a, b) => b.broad - b.strict - (a.broad - a.strict));
  for (const c of suspects) {
    const labelled = c.labelled ? "labelled (other category)" : "UNLABELLED";
    console.log(`  ${c.company}: ${c.broad - c.strict}/${c.broad} matches token-less (${labelled})`);
  }
  if (suspects.length === 0) console.log(`  (none)`);

  const fdeMatches = appliedMatches.filter((p) => FDE_PATTERN.test(p.title));
  console.log(`\nFDE matches (${fdeMatches.length}) — every one, per the phase-2 brief:`);
  for (const p of fdeMatches) {
    console.log(`  FDE: [${p.company}] ${p.title}`);
  }

  console.log(`\n${SAMPLE} random applied eng matches (rule that fired in brackets):`);
  for (const p of sample(appliedMatches, SAMPLE)) {
    console.log(`  [${p.company}] ${p.title} {${engineeringMatchReason(p.title)}}`);
  }

  console.log(`\n${SAMPLE} random near-misses (exclude that fired in brackets):`);
  for (const p of sample(nearMisses, SAMPLE)) {
    const why = engineeringExclusion(p.title) ?? "no include rule reached";
    console.log(`  [${p.company}] ${p.title} {${why}}`);
  }
}

main().catch((err) => {
  console.error("Audit failed:", err);
  process.exitCode = 1;
});
