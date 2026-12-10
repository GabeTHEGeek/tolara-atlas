/**
 * sources/jobvite.ts
 * Pulls live job listings from companies' Jobvite career sites
 * (jobs.jobvite.com/{token}).
 *
 * Jobvite has no public JSON feed, but its job list is plain
 * server-rendered HTML: `jobs.jobvite.com/{token}/search?p={page}` lists 50
 * postings a page with a "1 - 50 of 257" pager, page numbers from 0. Every
 * tenant uses one of two layouts (confirmed live on Imagine Learning and
 * Nutanix), both marked with the same class names:
 *
 *   <a href="/{token}/job/{id}"><span class="jv-job-list-name">Title</span>
 *      <span class="jv-job-list-location">Remote, United States</span></a>
 *
 *   <td class="jv-job-list-name"><a href="/{token}/job/{id}">Title</a></td>
 *   <td class="jv-job-list-location">San Jose, California</td>
 *
 * The list page has no description, pay or posting date; the nightly
 * description step reads those from each PM role's own page
 * (fetchDescriptions.ts), the same split iCIMS uses.
 *
 * `token` is the company's path segment: "imagine-learning" for
 * jobs.jobvite.com/imagine-learning (links shared from LinkedIn add a
 * "/careers" prefix, which isn't part of the token).
 */

import { normalizeTitle, stripHtml, titleMatchesQueryWord } from "./common.js";
import type { RawJob, SearchMeta, SearchOptions } from "./types.js";

const BROWSER_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36";
const JOBVITE_MAX_PAGES = 20; // 1,000 postings, past PER_BOARD_LIMIT anyway
const INTER_PAGE_DELAY_MS = 300;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const ENTITY_MAP: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&apos;": "'",
  "&nbsp;": " ",
};
function decodeEntities(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|#39|apos|nbsp);/g, (m) => ENTITY_MAP[m] ?? m);
}

function cleanText(html: string): string {
  return decodeEntities(stripHtml(html)).replace(/\s+/g, " ").replace(/\s+,/g, ",").trim();
}

interface JobviteRow {
  id: string;
  title: string;
  location: string;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Parse one search page, in either layout (see the header). */
export function parseJobvitePage(html: string, token: string): JobviteRow[] {
  const href = `href="/${escapeRegex(token)}/job/([A-Za-z0-9]+)"`;
  const patterns = [
    // Layout 1: the whole row is the link.
    new RegExp(`${href}[^>]*>\\s*<span class="jv-job-list-name">([\\s\\S]*?)</span>\\s*<span class="jv-job-list-location">([\\s\\S]*?)</a>`, "gi"),
    // Layout 2: a table row, with the link inside the name cell.
    new RegExp(`class="jv-job-list-name">\\s*<a ${href}[^>]*>([\\s\\S]*?)</a>\\s*</td>\\s*<td class="jv-job-list-location">([\\s\\S]*?)</td>`, "gi"),
  ];
  const rows: JobviteRow[] = [];
  for (const pattern of patterns) {
    for (const m of html.matchAll(pattern)) {
      const title = cleanText(m[2]);
      if (!title) continue;
      // A multi-office posting shows its first office and a count
      // ("Remote, 8 Locations"); the count isn't a place.
      const location = cleanText(m[3]).replace(/,?\s*\d+ Locations?$/i, "").replace(/,$/, "").trim();
      rows.push({ id: m[1], title, location });
    }
  }
  return rows;
}

async function fetchPage(token: string, page: number, timeoutMs: number): Promise<string | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(`https://jobs.jobvite.com/${encodeURIComponent(token)}/search?p=${page}`, {
        signal: controller.signal,
        headers: { "User-Agent": BROWSER_USER_AGENT, "Accept-Language": "en-US,en;q=0.9" },
      });
      clearTimeout(timer);
      // An unknown token redirects to Jobvite's job-seeker help page.
      if (!resp.ok || !resp.url.includes("jobs.jobvite.com")) return null;
      return await resp.text();
    } catch {
      clearTimeout(timer);
      if (attempt === 0) continue;
      return null;
    }
  }
  return null;
}

async function fetchBoard(token: string, wantCount: number, timeoutMs = 15000): Promise<{ jobs: JobviteRow[]; failed: boolean }> {
  const jobs: JobviteRow[] = [];
  const seen = new Set<string>();
  for (let page = 0; page < JOBVITE_MAX_PAGES && jobs.length < wantCount; page++) {
    if (page > 0) await sleep(INTER_PAGE_DELAY_MS);
    const html = await fetchPage(token, page, timeoutMs);
    if (html === null) {
      // The first page failing means the board couldn't be read; a later
      // one failing would drop real roles, so that fails the board too
      // (failed boards leave their roles untouched).
      return { jobs: [], failed: true };
    }
    const fresh = parseJobvitePage(html, token).filter((row) => !seen.has(row.id));
    if (fresh.length === 0) break; // past the last page
    for (const row of fresh) seen.add(row.id);
    jobs.push(...fresh);
    const total = Number(html.match(/\bof\s+(\d+)\s/)?.[1]);
    if (!total || jobs.length >= total) break;
  }
  return { jobs, failed: false };
}

/**
 * Pull up to `limit` postings from each Jobvite board in `boards`, filter by
 * `query` words appearing in the title, then apply include/exclude title
 * logic. Same contract as the other adapters.
 */
export async function searchJobvite(query: string, options: SearchOptions = {}): Promise<{ jobs: RawJob[]; meta: SearchMeta }> {
  const boards = options.boards ?? [];
  const limit = options.limit ?? 15;
  const queryWords = query.split(/\s+/).filter(Boolean).map((w) => w.toLowerCase());

  const excludeNormalized = (options.excludeTitles ?? []).map(normalizeTitle);
  const includeNormalized = options.requireTitleKeywords ? options.requireTitleKeywords.map(normalizeTitle) : null;

  const jobs: RawJob[] = [];
  const boardsChecked: string[] = [];
  const boardsFailed: string[] = [];
  const boardsEmpty: string[] = [];

  const rawByBoard = new Map<string, { jobs: JobviteRow[]; failed: boolean }>();
  await Promise.all(
    boards.map(async (board) => {
      rawByBoard.set(board, await fetchBoard(board, limit));
    }),
  );

  for (const board of boards) {
    const result = rawByBoard.get(board) ?? { jobs: [], failed: true };
    if (result.failed) {
      boardsFailed.push(board);
      continue;
    }
    boardsChecked.push(board);
    if (result.jobs.length === 0) {
      boardsEmpty.push(board);
      continue;
    }

    let boardJobCount = 0;
    for (const job of result.jobs) {
      const titleLower = job.title.toLowerCase();
      if (queryWords.length > 0 && !queryWords.some((w) => titleMatchesQueryWord(w, titleLower))) continue;
      const titleNormalized = normalizeTitle(job.title);
      if (includeNormalized !== null && !includeNormalized.some((ok) => titleNormalized.includes(ok))) continue;
      if (excludeNormalized.some((bad) => titleNormalized.includes(bad))) continue;

      jobs.push({
        id: `jv_${job.id}`,
        title: job.title,
        company: board,
        url: `https://jobs.jobvite.com/${board}/job/${job.id}`,
        location: job.location,
        salary: "", // read from the job page by fetchDescriptions.ts
        category: "",
        published: "",
        description: "",
        source: "jobvite",
        board,
      });
      boardJobCount += 1;
      if (boardJobCount >= limit) break;
    }
  }

  return { jobs, meta: { boardsChecked, boardsFailed, boardsEmpty } };
}
