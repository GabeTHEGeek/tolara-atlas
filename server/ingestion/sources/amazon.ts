/**
 * sources/amazon.ts
 * Pulls Amazon's US PM and engineering postings from amazon.jobs.
 *
 * amazon.jobs/en/search.json is the keyless JSON the site's own search page
 * calls (robots.txt only disallows /internal). One search per role family
 * (see SEARCHES below): "product manager" matches ~480 postings and
 * "software engineer" several thousand, 100 per page, each with full
 * description and qualifications text and a structured location list. Pay
 * bands are not in the search results (only on each posting page), so
 * salary is left blank rather than fetched per role.
 *
 * Amazon's search is loose -- "product manager" also matches program and
 * project managers, "software engineer" matches support-flavored titles --
 * which is fine: sync.ts's per-family filters do the real classification
 * as for every other source.
 *
 * Only the one board token "amazon" is valid.
 */

import { stripHtml } from "./common.js";
import type { RawJob, SearchMeta, SearchOptions } from "./types.js";

const AMAZON_BOARD = "amazon";
const SEARCH_URL = "https://www.amazon.jobs/en/search.json";
const SITE_URL = "https://www.amazon.jobs";
const USER_AGENT = "Mozilla/5.0 (compatible; TolaraAtlas/0.1; +https://github.com/GabeTHEGeek/tolara-atlas)";
const PAGE_SIZE = 100;
const MAX_PAGES = 20;
const REQUEST_DELAY_MS = 1000;

// Per-family searches (phase 4, December 2026): one fetch pass runs every
// family's queries and merges the results; sync.ts's per-family filters do
// the real classification from the merged pool, exactly as for whole-board
// sources. Pacing unchanged: 100 per page, 1s between pages, all-or-nothing
// per query. The eng query's 100-page cap is the approved 10,000-posting
// ceiling (Amazon's US "software engineer" search space is several
// thousand); the PM query keeps its original 2,000.
const SEARCHES: Array<{ query: string; maxPages: number }> = [
  { query: "product manager", maxPages: MAX_PAGES },
  { query: "software engineer", maxPages: 100 },
];

interface AmazonJob {
  id?: string;
  id_icims?: string;
  title?: string;
  job_path?: string;
  city?: string;
  state?: string;
  locations?: string[]; // each a JSON string
  posted_date?: string; // "September 10, 2026"
  job_category?: string;
  description?: string;
  basic_qualifications?: string;
  preferred_qualifications?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchPage(offset: number, baseQuery: string, timeoutMs = 30000): Promise<{ hits: number; jobs: AmazonJob[] } | null> {
  const url = new URL(SEARCH_URL);
  url.searchParams.set("base_query", baseQuery);
  url.searchParams.set("country", "USA");
  url.searchParams.set("result_limit", String(PAGE_SIZE));
  url.searchParams.set("offset", String(offset));
  url.searchParams.set("sort", "recent");

  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(url, { signal: controller.signal, headers: { "User-Agent": USER_AGENT } });
      clearTimeout(timer);
      if (!resp.ok) return null;
      const data = (await resp.json()) as { hits?: number; jobs?: AmazonJob[]; error?: unknown };
      if (data.error || !Array.isArray(data.jobs)) return null;
      return { hits: data.hits ?? 0, jobs: data.jobs };
    } catch {
      clearTimeout(timer);
      if (attempt === 0) {
        await sleep(REQUEST_DELAY_MS);
        continue;
      }
      return null;
    }
  }
  return null;
}

/** Every posting all the families' searches return, or `failed: true` if
 * any page couldn't be read (see apple.ts for why all-or-nothing). */
async function fetchBoard(): Promise<{ jobs: AmazonJob[]; failed: boolean }> {
  const byId = new Map<string, AmazonJob>();
  let first = true;
  for (const search of SEARCHES) {
    for (let page = 0; page < search.maxPages; page++) {
      if (!first) await sleep(REQUEST_DELAY_MS);
      first = false;
      const result = await fetchPage(page * PAGE_SIZE, search.query);
      if (!result) return { jobs: [], failed: true };
      for (const job of result.jobs) byId.set(job.id_icims ?? job.id ?? "", job);
      if (result.jobs.length < PAGE_SIZE || (page + 1) * PAGE_SIZE >= result.hits) break;
    }
  }
  byId.delete("");
  return { jobs: [...byId.values()], failed: false };
}

/** "Seattle, WA; Arlington, VA" from the structured list, falling back to the posting's primary city. */
function locationOf(job: AmazonJob): string {
  const places = (job.locations ?? []).flatMap((raw) => {
    try {
      const l = JSON.parse(raw) as { normalizedCityName?: string; city?: string; region?: string; countryIso2a?: string; type?: string };
      const city = l.normalizedCityName ?? l.city;
      if (!city) return l.type === "REMOTE" ? ["Remote"] : [];
      return [l.region ? `${city}, ${l.region}` : city];
    } catch {
      return [];
    }
  });
  if (places.length === 0 && job.city) places.push(job.state ? `${job.city}, ${job.state}` : job.city);
  return [...new Set(places)].join("; ");
}

function isoDate(posted: string | undefined): string {
  if (!posted) return "";
  const ms = Date.parse(`${posted} UTC`);
  return Number.isNaN(ms) ? "" : new Date(ms).toISOString();
}

function normalizeJob(job: AmazonJob): RawJob {
  const id = job.id_icims ?? job.id ?? "";
  const description = stripHtml(
    [job.description, job.basic_qualifications && `Basic qualifications: ${job.basic_qualifications}`, job.preferred_qualifications && `Preferred qualifications: ${job.preferred_qualifications}`]
      .filter(Boolean)
      .join(" "),
  );
  return {
    id: `az_${id}`,
    title: job.title ?? "",
    company: AMAZON_BOARD,
    url: job.job_path ? `${SITE_URL}${job.job_path}` : `${SITE_URL}/en/jobs/${id}`,
    location: locationOf(job),
    salary: "", // only on each posting's own page -- not fetched
    category: job.job_category ?? "",
    published: isoDate(job.posted_date),
    description: description.slice(0, 4000),
    source: "amazon",
    board: AMAZON_BOARD,
  };
}

/** Same contract as the other adapters; `boards` should be ["amazon"]. */
export async function searchAmazon(
  query: string,
  options: SearchOptions = {},
): Promise<{ jobs: RawJob[]; meta: SearchMeta }> {
  const boards = options.boards ?? [];
  const limit = options.limit ?? 15;
  const queryWords = query.split(/\s+/).filter(Boolean).map((w) => w.toLowerCase());

  const jobs: RawJob[] = [];
  const boardsChecked: string[] = [];
  const boardsFailed: string[] = [];
  const boardsEmpty: string[] = [];

  for (const board of boards) {
    if (board !== AMAZON_BOARD) {
      boardsFailed.push(board);
      continue;
    }
    const result = await fetchBoard();
    if (result.failed) {
      boardsFailed.push(board);
      continue;
    }
    boardsChecked.push(board);
    if (result.jobs.length === 0) {
      boardsEmpty.push(board);
      continue;
    }
    let kept = 0;
    for (const job of result.jobs) {
      const titleLower = (job.title ?? "").toLowerCase();
      if (queryWords.length > 0 && !queryWords.some((w) => titleLower.includes(w))) continue;
      jobs.push(normalizeJob(job));
      kept += 1;
      if (kept >= limit) break;
    }
  }

  return { jobs, meta: { boardsChecked, boardsFailed, boardsEmpty } };
}
