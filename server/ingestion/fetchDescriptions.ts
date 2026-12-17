/**
 * ingestion/fetchDescriptions.ts
 * Fills in the posting text for roles whose board's list endpoint doesn't
 * include it -- Workday, Microsoft, Meta, Oracle, Eightfold, BambooHR and
 * some iCIMS tenants return titles, locations and dates only, and the text
 * needs one more request per posting.
 *
 * Only roles with no stored text (or no pay -- see the cap note in main)
 * are fetched, newest first, so after the first run a nightly pass only
 * touches what was posted since yesterday.
 * Time-budgeted (--minutes) like prewarm.ts, so a big backlog spreads over
 * several nights instead of stretching one. While the full text is in hand
 * it also fills in a missing salary band, since many Workday postings state
 * pay only in the body.
 *
 * Never touches content_hash: the sync hashes what the board's list
 * endpoint returns (no description), so leaving the hash alone means the
 * next sync still sees the posting as unchanged. sync.ts keeps a stored
 * description when the board sends none.
 *
 * --family=pm|eng (default pm) picks which database to fill, so the two
 * families get separate time budgets and one can never starve the other.
 *
 * Usage: npm run descriptions -- [--family=eng] [--minutes=10] [--only=workday,oracle]
 */

import { getDb } from "../db/client.js";
import { decodeEntities, stripHtml } from "./sources/common.js";
import { extractSalary } from "./extract.js";
import { parseSalary } from "./salary.js";
import { PAY_FROM_DETAIL_PAGE, paysOnCompanySite } from "./payOnCompanySite.js";

const USER_AGENT = "Mozilla/5.0 (compatible; TolaraAtlas/0.1; +https://github.com/GabeTHEGeek/tolara-atlas)";
const MAX_DESCRIPTION = 4000; // same cap the adapters use
const MIN_TEXT = 200; // shorter than this counts as missing

type Fetcher = (url: string) => Promise<string | null>;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * One GET, retrying a 429 a few times after a flat wait -- Microsoft's
 * endpoint refuses quick requests with no Retry-After (see
 * sources/microsoft.ts). Returns the body text, or null.
 */
async function getText(url: string, { json = false, rateLimitWaitMs = 15000, timeoutMs = 20000 } = {}): Promise<string | null> {
  for (let attempt = 0; attempt < 4; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const resp = await fetch(url, {
        signal: controller.signal,
        redirect: "follow",
        headers: { "User-Agent": USER_AGENT, Accept: json ? "application/json" : "text/html,application/json" },
      });
      if (resp.status === 429) {
        await sleep(rateLimitWaitMs);
        continue;
      }
      return resp.ok ? await resp.text() : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
  return null;
}

async function getJson(url: string, opts?: { rateLimitWaitMs?: number }): Promise<unknown | null> {
  const text = await getText(url, { json: true, ...opts });
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The schema.org JobPosting a page embeds for search engines -- Meta's and
 * iCIMS's job pages both carry one. Joins its description with the
 * responsibilities/qualifications fields some boards split out.
 */
function jobPostingFromHtml(html: string): string | null {
  for (const block of html.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const parsed = JSON.parse(block[1]) as unknown;
      const items = (Array.isArray(parsed) ? parsed : [parsed]) as Array<Record<string, unknown>>;
      const posting = items.find((i) => i?.["@type"] === "JobPosting") ?? items.flatMap((i) => (i?.["@graph"] as Array<Record<string, unknown>>) ?? []).find((i) => i?.["@type"] === "JobPosting");
      if (!posting) continue;
      const parts = ["description", "responsibilities", "qualifications", "experienceRequirements"]
        .map((k) => posting[k])
        .map((v) => (Array.isArray(v) ? v.join(" ") : typeof v === "string" ? v : ""))
        .filter(Boolean);
      if (parts.length > 0) return parts.join(" ");
    } catch {
      /* a malformed block -- try the next */
    }
  }
  return null;
}

/**
 * A stored Workday URL is the candidate-facing page,
 * https://{tenant}.{dc}.myworkdayjobs.com/{site}/job/...; the same
 * path under /wday/cxs/{tenant}/{site} is the JSON the page itself loads.
 */
const fetchWorkday: Fetcher = async (url) => {
  const m = url.match(/^https:\/\/([^.]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[A-Z]{2}\/)?([^/]+)(\/job\/.+)$/);
  if (!m) return null;
  const [, tenant, dc, site, path] = m;
  const data = (await getJson(`https://${tenant}.${dc}.myworkdayjobs.com/wday/cxs/${tenant}/${site}${path}`)) as {
    jobPostingInfo?: { jobDescription?: string };
  } | null;
  return data?.jobPostingInfo?.jobDescription ?? null;
};

/** https://apply.careers.microsoft.com/careers/job/{id} -> the PCSX details the page loads. */
const fetchMicrosoft: Fetcher = async (url) => {
  const id = url.match(/\/careers\/job\/(\d+)/)?.[1];
  if (!id) return null;
  const data = (await getJson(
    `https://apply.careers.microsoft.com/api/pcsx/position_details?position_id=${id}&domain=microsoft.com&hl=en`,
  )) as { data?: { jobDescription?: string } } | null;
  return data?.data?.jobDescription ?? null;
};

/** {host}/careers/job/{id}?domain={domain} -> Eightfold's per-job JSON (the list omits text even with full=true). */
const fetchEightfold: Fetcher = async (url) => {
  const m = url.match(/^https:\/\/([^/]+)\/careers\/job\/(\d+)\?domain=([^&]+)/);
  if (!m) return null;
  const data = (await getJson(`https://${m[1]}/api/apply/v2/jobs/${m[2]}?domain=${m[3]}`)) as { job_description?: string } | null;
  return data?.job_description ?? null;
};

/** {host}/hcmUI/CandidateExperience/en/sites/{site}/job/{id} -> Oracle's requisition details. */
const fetchOracle: Fetcher = async (url) => {
  const m = url.match(/^https:\/\/([^/]+)\/hcmUI\/CandidateExperience\/[a-z]{2}\/sites\/([^/]+)\/job\/(\d+)/);
  if (!m) return null;
  const [, host, site, id] = m;
  const data = (await getJson(
    `https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails?expand=all&onlyData=true&finder=ById;Id=%22${id}%22,siteNumber=${site}`,
  )) as { items?: Array<Record<string, unknown>> } | null;
  const item = data?.items?.[0] as (Record<string, unknown> & { requisitionFlexFields?: Array<{ Prompt?: string; Value?: string }> }) | undefined;
  if (!item) return null;
  const text = ["ExternalDescriptionStr", "ExternalResponsibilitiesStr", "ExternalQualificationsStr"].map((k) => String(item[k] ?? "")).join(" ");
  // Amex states pay in a custom "Salary Range" field, not in the text.
  const pay = (item.requisitionFlexFields ?? []).find((f) => /salary|pay|compensation/i.test(f.Prompt ?? ""));
  return pay?.Value ? `${text} ${pay.Prompt}: ${pay.Value}` : text;
};

/** {tenant}.bamboohr.com/careers/{id} -> the same path + /detail, which is JSON. */
const fetchBambooHr: Fetcher = async (url) => {
  const m = url.match(/^(https:\/\/[^/]+\.bamboohr\.com\/careers\/\d+)/);
  if (!m) return null;
  const data = (await getJson(`${m[1]}/detail`)) as { result?: { jobOpening?: { description?: string } } } | null;
  return data?.result?.jobOpening?.description ?? null;
};

/**
 * jobs.ashbyhq.com/{board}/{id} -> the posting via the board page's GraphQL.
 * Only boards whose public API is switched off (Whatnot) reach this: every
 * other Ashby board's postings arrive with their text already.
 */
const fetchAshby: Fetcher = async (url) => {
  const m = url.match(/^https:\/\/jobs\.ashbyhq\.com\/([^/]+)\/([0-9a-f-]{36})/);
  if (!m) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const resp = await fetch("https://jobs.ashbyhq.com/api/non-user-graphql?op=ApiJobPosting", {
      method: "POST",
      signal: controller.signal,
      headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
      body: JSON.stringify({
        operationName: "ApiJobPosting",
        variables: { organizationHostedJobsPageName: m[1], jobPostingId: m[2] },
        query: `query ApiJobPosting($organizationHostedJobsPageName: String!, $jobPostingId: String!) {
          jobPosting(organizationHostedJobsPageName: $organizationHostedJobsPageName, jobPostingId: $jobPostingId) { descriptionHtml }
        }`,
      }),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { data?: { jobPosting?: { descriptionHtml?: string } | null } };
    return data.data?.jobPosting?.descriptionHtml ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Meta's job page redirects to its profile view, which embeds a JobPosting.
 * Pay isn't in it: the page carries it separately as public_compensation
 * ("$173,000/year" to "$241,000/year" per country), so the US line is
 * added to the text, where extractSalary reads it.
 */
const fetchMeta: Fetcher = async (url) => {
  const html = await getText(url);
  if (!html) return null;
  const text = jobPostingFromHtml(html);
  const us = html.match(
    /"compensation_amount_minimum":"([^"]+)","compensation_amount_maximum":"([^"]+)","country_code":"US"/,
  );
  if (!text || !us) return text;
  const [min, max] = [us[1], us[2]].map((s) => s.replace(/\\\//g, "/"));
  return `Compensation: ${min} to ${max}. ${text}`;
};

/**
 * Apple's job page embeds the posting in its router data
 * (window.__staticRouterHydrationData = JSON.parse("...")): summary,
 * description, qualifications, and a "Pay & Benefits" footer with the US
 * base range. The pay goes FIRST, so the stored 4,000-character cut can't
 * drop it.
 */
const fetchApple: Fetcher = async (url) => {
  const html = await getText(url);
  const m = html?.match(/__staticRouterHydrationData = JSON\.parse\(("(?:[^"\\]|\\.)*")\)/);
  if (!m) return null;
  let jobs: {
    jobSummary?: string;
    description?: string;
    minimumQualifications?: string;
    preferredQualifications?: string;
    postingFooters?: Array<{ localizations?: { en_US?: Array<{ content?: string }> } }>;
  } | undefined;
  try {
    jobs = JSON.parse(JSON.parse(m[1]))?.loaderData?.jobDetails?.jobsData;
  } catch {
    return null;
  }
  if (!jobs) return null;
  const footers = (jobs.postingFooters ?? []).flatMap((f) => f.localizations?.en_US ?? []).map((l) => l.content ?? "");
  const pay = footers.find((c) => /base pay range/i.test(c)) ?? "";
  return [pay, jobs.jobSummary, jobs.description, jobs.minimumQualifications, jobs.preferredQualifications]
    .filter(Boolean)
    .join("\n\n");
};

/** iCIMS job pages (in_iframe=1, the same WAF-free view icims.ts lists from) embed a JobPosting. */
const fetchIcims: Fetcher = async (url) => {
  const html = await getText(`${url}${url.includes("?") ? "&" : "?"}in_iframe=1`);
  return html ? jobPostingFromHtml(html) : null;
};

/**
 * Jobvite job pages have no JobPosting JSON-LD; the posting is the
 * jv-job-detail-description block, which ends where the page's own
 * bottom "Apply" actions start. Postings pasted from Word split words
 * across inline tags ("$<span>107,</span><span>000</span>"), and turning
 * each tag into a space left "$107, 000", which salary extraction can't
 * read -- so inline tags are dropped outright before the text is cleaned.
 */
const fetchJobvite: Fetcher = async (url) => {
  const html = await getText(url);
  const block = html?.match(/class="jv-job-detail-description"[^>]*>([\s\S]*?)<(?:div|p) class="jv-job-detail-bottom/)?.[1];
  return block ? block.replace(/<\/?(?:span|font|b|strong|em|i|u)\b[^>]*>/gi, "") : null;
};

// One entry per platform, with how gently to ask, run in this order. The
// quick ones go first so Microsoft -- one request per ~12s, its measured
// limit -- can't spend the whole time budget before they get a turn; its
// backlog finishes over a couple of nights. Meta gets the same 1.5s spacing
// sources/meta.ts uses.
const FETCHERS: Record<string, { fetch: Fetcher; concurrency: number; delayMs: number }> = {
  workday: { fetch: fetchWorkday, concurrency: 2, delayMs: 300 },
  oracle: { fetch: fetchOracle, concurrency: 2, delayMs: 300 },
  eightfold: { fetch: fetchEightfold, concurrency: 2, delayMs: 300 },
  bamboohr: { fetch: fetchBambooHr, concurrency: 2, delayMs: 300 },
  icims: { fetch: fetchIcims, concurrency: 2, delayMs: 300 },
  jobvite: { fetch: fetchJobvite, concurrency: 2, delayMs: 300 },
  ashby: { fetch: fetchAshby, concurrency: 2, delayMs: 300 },
  apple: { fetch: fetchApple, concurrency: 2, delayMs: 500 },
  meta: { fetch: fetchMeta, concurrency: 1, delayMs: 1500 },
  microsoft: { fetch: fetchMicrosoft, concurrency: 1, delayMs: 12000 },
};

// Boards whose pay sits outside the posting text the listing gave us
// (Meta's public_compensation field, Apple's pay footer), so a role there
// without a band is fetched again -- a few dozen requests a night.
const PAY_OUTSIDE_TEXT = PAY_FROM_DETAIL_PAGE;

function minutesArg(): number {
  const raw = process.argv.find((a) => a.startsWith("--minutes="))?.split("=")[1];
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 10;
}

function familyArg(): "pm" | "eng" {
  const raw = process.argv.find((a) => a.startsWith("--family="))?.split("=")[1];
  return raw === "eng" ? "eng" : "pm";
}

async function main() {
  const family = familyArg();
  const db = getDb(family);
  const deadline = Date.now() + minutesArg() * 60_000;
  // --only=oracle,eightfold limits a run to some platforms (e.g. to re-test one).
  const only = process.argv.find((a) => a.startsWith("--only="))?.split("=")[1]?.split(",");
  const platforms = Object.keys(FETCHERS).filter((p) => !only || only.includes(p));

  const pending = db
    .prepare(
      `SELECT id, platform, url, salary_min FROM roles
       WHERE status = 'active' AND url IS NOT NULL
         AND platform IN (${platforms.map(() => "?").join(",")})
         AND (description IS NULL OR length(description) < ${MIN_TEXT}
              OR (platform IN (${PAY_OUTSIDE_TEXT.map((p) => `'${p}'`).join(",")}) AND salary_min IS NULL)
              OR (salary_min IS NULL AND length(description) = ${MAX_DESCRIPTION}))
       ORDER BY first_seen_at DESC`,
    )
    .all(...platforms) as Array<{ id: number; platform: string; url: string; salary_min: number | null }>;
  console.log(`[${family}] Descriptions missing: ${pending.length} (${platforms.join(", ")})`);

  const setDescription = db.prepare(`UPDATE roles SET description = ? WHERE id = ?`);
  const setSalary = db.prepare(
    `UPDATE roles SET salary_min = @min, salary_max = @max, salary_currency = @currency, salary_period = @period
     WHERE id = @id AND salary_min IS NULL`,
  );

  // First, no requests at all: re-read pay from text already stored, for
  // roles without a band -- picks up whatever extract.ts has learned since
  // the text was fetched.
  const unpaid = db
    .prepare(`SELECT id, description FROM roles WHERE status = 'active' AND salary_min IS NULL AND length(description) >= ${MIN_TEXT}`)
    .all() as Array<{ id: number; description: string }>;
  let reread = 0;
  for (const role of unpaid) {
    const parsed = parseSalary(extractSalary(role.description));
    if (parsed.min != null) {
      setSalary.run({ id: role.id, ...parsed });
      reread++;
    }
  }
  console.log(`Salary bands re-read from stored text: ${reread} of ${unpaid.length} roles without one`);

  // Roles whose board text has no pay, but whose company states it on its
  // own careers page (Stripe -- see payOnCompanySite.ts). Only the band is
  // taken from that page; the board's text stays as the description.
  const offSite = (
    db
      .prepare(`SELECT id, url FROM roles WHERE status = 'active' AND salary_min IS NULL AND url IS NOT NULL ORDER BY first_seen_at DESC`)
      .all() as Array<{ id: number; url: string }>
  ).filter((r) => paysOnCompanySite(r.url));
  let offSitePaid = 0;
  for (const role of offSite) {
    if (Date.now() > deadline) break;
    const html = await getText(role.url);
    if (html) {
      const text = decodeEntities(stripHtml(html.replace(/<(script|style)[\s\S]*?<\/\1>/gi, " "))).replace(/\s+/g, " ");
      const parsed = parseSalary(extractSalary(text));
      if (parsed.min != null) {
        setSalary.run({ id: role.id, ...parsed });
        offSitePaid++;
      }
    }
    await sleep(1000);
  }
  if (offSite.length > 0) console.log(`Salary bands read from company careers pages: ${offSitePaid} of ${offSite.length}`);

  let filled = 0;
  let salaries = 0;
  let failed = 0;
  let outOfTime = false;
  for (const platform of platforms) {
    const { fetch: fetchOne, concurrency, delayMs } = FETCHERS[platform];
    const queue = pending.filter((r) => r.platform === platform);
    const worker = async () => {
      while (queue.length > 0) {
        if (Date.now() > deadline) {
          outOfTime = true;
          return;
        }
        const role = queue.shift()!;
        const html = await fetchOne(role.url);
        const text = html ? decodeEntities(stripHtml(decodeEntities(html))).replace(/\s+/g, " ").trim() : "";
        if (text.length >= MIN_TEXT) {
          const parsed = role.salary_min == null ? parseSalary(extractSalary(text)) : null;
          // Stored text is cut at MAX_DESCRIPTION, and many boards state pay
          // at the very end -- so an unpaid role whose text fills the cap is
          // fetched again in case the band was past the cut (a sync used to
          // blank bands found that way). One fetch is enough: if the full
          // text has no band, one character less is stored, so it isn't
          // picked up again every night.
          const cap = parsed && parsed.min == null ? MAX_DESCRIPTION - 1 : MAX_DESCRIPTION;
          setDescription.run(text.slice(0, cap), role.id);
          filled++;
          if (parsed?.min != null) {
            setSalary.run({ id: role.id, ...parsed });
            salaries++;
          }
        } else failed++;
        await sleep(delayMs);
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
  }

  console.log(
    `Filled ${filled} descriptions (${salaries} with a salary band found in the text); ${failed} unavailable` +
      (outOfTime ? `; stopped at the time budget -- the rest wait for the next run` : ""),
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
