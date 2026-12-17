/**
 * sources/google.ts
 * Pulls Google's US PM and engineering postings from
 * google.com/about/careers.
 *
 * Google runs its own careers site, with no public API. Each search results
 * page is server-rendered with the page's postings embedded as JSON in an
 * AF_initDataCallback({key: 'ds:1', ...}) script block: id, title, the
 * about / responsibilities / qualifications HTML (the about section carries
 * the "US: $163000 - $236000 (USD)" pay line), offices and timestamps. So a
 * search is read 20 postings per page, paged until the reported total.
 *
 * Each role family gets its own quoted phrases, scoped server-side to the
 * United States (phase 4, December 2026): "product manager" (~170 today),
 * "software engineer" (~350) and "site reliability engineer" (~370, heavily
 * overlapping the software-engineer set -- titles like "Staff Software
 * Engineer, Site Reliability Engineering" match both, deduplicated by id).
 * The eng filter sorts out whatever the fuzzy match drags in.
 *
 * Note: google.com/robots.txt disallows /about/careers/applications/jobs/
 * results. The owner chose to read it anyway; requests are kept slow and
 * few (about 40 pages per night now, two seconds apart).
 *
 * Only the one board token "google" is valid.
 */

import { stripHtml } from "./common.js";
import type { RawJob, SearchMeta, SearchOptions } from "./types.js";

const GOOGLE_BOARD = "google";
const RESULTS_URL = "https://www.google.com/about/careers/applications/jobs/results";
const USER_AGENT = "Mozilla/5.0 (compatible; TolaraAtlas/0.1; +https://github.com/GabeTHEGeek/tolara-atlas)";
const PAGE_DELAY_MS = 2000;
const MAX_PAGES = 30;

// One quoted phrase per line of work; the first entry is the PM family's
// and keeps the board's all-or-nothing failure semantics.
const SEARCH_PHRASES = [
  '"product manager"',
  '"software engineer"',
  '"site reliability engineer"',
] as const;

// One posting, as the positional array the page embeds. Only the indexes
// read below are typed; the rest are unused.
type GoogleJob = [
  string, // 0 id
  string, // 1 title
  string, // 2 apply URL
  [unknown, string] | null, // 3 responsibilities HTML
  [unknown, string] | null, // 4 qualifications HTML
  ...unknown[],
];

interface GooglePage {
  jobs: GoogleJob[];
  total: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchPage(page: number, phrase: string, timeoutMs = 30000): Promise<GooglePage | null> {
  const params = new URLSearchParams({ q: phrase, location: "United States" });
  if (page > 1) params.set("page", String(page));
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(`${RESULTS_URL}?${params}`, { signal: controller.signal, headers: { "User-Agent": USER_AGENT } });
      clearTimeout(timer);
      if (!resp.ok) return null;
      return parsePage(await resp.text());
    } catch {
      clearTimeout(timer);
      if (attempt === 0) continue;
      return null;
    }
  }
  return null;
}

/** The ds:1 block's data is [jobs, null, total, pageSize]. */
function parsePage(html: string): GooglePage | null {
  const m = html.match(/AF_initDataCallback\(\{key: 'ds:1'[\s\S]*?data:([\s\S]*?), sideChannel:/);
  if (!m) return null;
  try {
    const data = JSON.parse(m[1]) as unknown[];
    if (!Array.isArray(data)) return null;
    return { jobs: (Array.isArray(data[0]) ? data[0] : []) as GoogleJob[], total: typeof data[2] === "number" ? data[2] : 0 };
  } catch {
    return null;
  }
}

const html = (field: unknown): string => (Array.isArray(field) && typeof field[1] === "string" ? field[1] : "");

/** "San Jose, CA, USA" stays as is; the location parser reads the City, ST. */
function locations(field: unknown): string {
  if (!Array.isArray(field)) return "";
  return field.map((loc) => (Array.isArray(loc) && typeof loc[0] === "string" ? loc[0] : "")).filter(Boolean).join("; ");
}

/** [seconds, nanos] -> ISO. */
function isoDate(field: unknown): string {
  return Array.isArray(field) && typeof field[0] === "number" ? new Date(field[0] * 1000).toISOString() : "";
}

function slug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function normalizeJob(job: GoogleJob): RawJob {
  const [id, title] = job;
  const about = stripHtml(html(job[10]));
  // "US: $163000 - $236000 (USD)" -- comma-less, which salary.ts reads.
  const pay = about.match(/US:\s*\$\s?[\d,]+\s*-\s*\$\s?[\d,]+/)?.[0].replace(/^US:\s*/, "") ?? "";
  const description = [about, stripHtml(html(job[3])), stripHtml(html(job[4]))].filter(Boolean).join(" ");
  return {
    id: `go_${id}`,
    title: title ?? "",
    company: GOOGLE_BOARD,
    url: `${RESULTS_URL}/${id}-${slug(title ?? "")}`,
    location: locations(job[9]),
    salary: pay,
    category: "",
    published: isoDate(job[12]),
    description: description.slice(0, 4000),
    source: "google",
    board: GOOGLE_BOARD,
  };
}

/** Same contract as the other adapters; `boards` should be ["google"]. */
export async function searchGoogle(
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
    if (board !== GOOGLE_BOARD) {
      boardsFailed.push(board);
      continue;
    }
    // One pass per family's quoted phrase. The PM phrase keeps the old
    // all-or-nothing semantics (a failed first phrase fails the board, so
    // its roles are left untouched); an eng phrase failing mid-way keeps
    // what earlier phrases read -- a role only closes after being unseen
    // for a full day, so one missed night is a gap, not a mass close.
    const all: GoogleJob[] = [];
    const seenIds = new Set<string>();
    let anyPhraseLoaded = false;
    let pmPhraseFailed = false;
    for (const phrase of SEARCH_PHRASES) {
      const first = await fetchPage(1, phrase);
      if (!first) {
        if (phrase === SEARCH_PHRASES[0]) pmPhraseFailed = true;
        continue;
      }
      anyPhraseLoaded = true;
      if (first.jobs.length === 0) continue;
      const pages = Math.min(MAX_PAGES, Math.ceil(first.total / first.jobs.length));
      for (let page = 1; page <= pages && all.length < limit; page++) {
        if (page > 1 || all.length > 0) await sleep(PAGE_DELAY_MS);
        const next = page === 1 ? first : await fetchPage(page, phrase);
        // A failed page mid-way keeps what was read; the next sync fills in.
        if (!next || next.jobs.length === 0) break;
        for (const job of next.jobs) {
          if (seenIds.has(job[0])) continue;
          seenIds.add(job[0]);
          all.push(job);
        }
      }
    }
    if (!anyPhraseLoaded || pmPhraseFailed) {
      boardsFailed.push(board);
      continue;
    }
    boardsChecked.push(board);
    if (all.length === 0) {
      boardsEmpty.push(board);
      continue;
    }
    for (const job of all) {
      const titleLower = (job[1] ?? "").toLowerCase();
      if (queryWords.length > 0 && !queryWords.some((w) => titleLower.includes(w))) continue;
      jobs.push(normalizeJob(job));
      if (jobs.length >= limit) break;
    }
  }

  return { jobs, meta: { boardsChecked, boardsFailed, boardsEmpty } };
}
