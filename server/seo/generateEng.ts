/**
 * server/seo/generateEng.ts
 * Static, crawlable pages for the eng family (phase 5, December 2026),
 * generated at Pages-build time from the eng export — which under the
 * delivery decision never enters git, so these pages are also built from
 * data that exists only in the build (a failed asset fetch or export
 * simply means this generator isn't run and the deploy has no eng pages).
 *
 * The approved scope is COMPANY and CITY pages only — no per-role pages
 * (that would be ~21k pages / ~440MB of HTML; the December 17 ruling).
 *
 *   /eng/jobs/                    hub: every city and company
 *   /eng/jobs/<city-slug>/        a city's open eng roles
 *   /eng/companies/<slug>/        a company's open eng roles
 *   /eng/sitemap.xml              all of the above
 *
 * Every fact comes from the eng export: titles link straight to the
 * company's own posting, pay is shown as posted, and ages come from the
 * board's own posting date only (see exportEngData.ts for the age rules —
 * a role with no date carries no age text rather than a guess).
 */

import { esc, Site, CSS } from "./generate.js";
import type { EngCityChunk, EngMapData, EngRemoteChunk, EngRoleData } from "../../src/eng/types.js";

export interface EngSeoInput {
  siteUrl: string;
  mapData: EngMapData;
  cityChunks: EngCityChunk[];
  remoteChunk: EngRemoteChunk | null;
}

export interface EngSeoOutput {
  files: Map<string, string>;
  pageCount: number;
}

const fmt = (n: number) => n.toLocaleString("en-US");

function payText(role: EngRoleData): string | null {
  const { salaryMin: min, salaryMax: max, salaryCurrency: currency, salaryPeriod: period } = role;
  if (min == null && max == null) return null;
  const unit = period === "hour" ? "/hr" : period === "month" ? "/mo" : "";
  const money = (n: number) => `$${Math.round(n / 1000)}K`;
  const suffix = currency && currency !== "USD" ? ` ${currency}` : "";
  if (min != null && max != null) return `${money(min)} – ${money(max)}${unit}${suffix}`;
  return `${money(min ?? max!)}${unit}${suffix}`;
}

/** Age text from the posting date only; null when there is no date. */
function ageText(role: EngRoleData, now: number): string | null {
  if (role.postedAt == null || Number.isNaN(Date.parse(role.postedAt))) return null;
  const days = Math.floor((now - Date.parse(role.postedAt)) / 86_400_000);
  if (days <= 0) return "posted today";
  if (days === 1) return "posted yesterday";
  if (days < 30) return `posted ${days} days ago`;
  return `posted over a month ago`;
}

interface RoleRowInfo {
  role: EngRoleData;
  companyName: string;
  companySlug: string;
  city: string | null;
  state: string | null;
}

function roleRowsHtml(rows: RoleRowInfo[], now: number): string {
  return rows
    .map((row) => {
      const pay = payText(row.role);
      const age = ageText(row.role, now);
      return `        <li>
          <a class="t" href="${esc(row.role.url ?? "#")}" rel="nofollow">${esc(row.role.title)}</a>
          <span class="m">${esc(row.companyName)}${row.city ? ` · ${esc(row.city)}, ${esc(row.state ?? "")}` : ""}${age ? ` · ${esc(age)}` : ""} · ${esc(row.role.seniority)}</span>
          <span class="p">${pay ? esc(pay) : ""}</span>
        </li>`;
    })
    .join("\n");
}

function shell(site: Site, opts: { title: string; description: string; canonicalPath: string; body: string }): string {
  const { title, description, canonicalPath, body } = opts;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(site.abs(canonicalPath))}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:type" content="website">
<style>${CSS}</style>
</head>
<body>
<header>
  <div class="w">
    <a class="brand" href="${esc(site.href("/eng/"))}"><span class="mark" aria-hidden="true">T</span><span>TOLARA SCOUT · ENGINEERING</span></a>
    <a class="cta" href="${esc(site.href("/eng/"))}">Open the eng board</a>
  </div>
</header>
<main class="w">
${body}
</main>
<footer>
  <div class="w">
    <p>Tolara Scout: Engineering — US software, data, ML, research and forward-deployed engineering roles, read daily from companies' own careers sites. <a href="${esc(site.href("/eng/jobs/"))}">All eng cities</a> · <a href="${esc(site.href("/"))}">Product Manager board</a></p>
  </div>
</footer>
</body>
</html>
`;
}

export function generateEngSeo(input: EngSeoInput): EngSeoOutput {
  const site = new Site(input.siteUrl);
  const { mapData, cityChunks, remoteChunk } = input;
  const now = Date.now();
  const files = new Map<string, string>();
  let pageCount = 0;
  const urls: string[] = [];

  const put = (path: string, contents: string) => {
    files.set(path, contents);
    pageCount += 1;
  };

  // Company -> its eng roles, across every city and the remote set.
  const rolesByCompany = new Map<string, { name: string; rows: RoleRowInfo[] }>();
  const addCompanyRow = (row: RoleRowInfo) => {
    const entry = rolesByCompany.get(row.companySlug) ?? { name: row.companyName, rows: [] };
    entry.rows.push(row);
    rolesByCompany.set(row.companySlug, entry);
  };

  for (const chunk of cityChunks) {
    for (const pin of chunk.pins) {
      for (const role of pin.roles as EngRoleData[]) {
        addCompanyRow({
          role,
          companyName: pin.companyName,
          companySlug: pin.companySlug,
          city: pin.city,
          state: pin.state,
        });
      }
    }
  }
  for (const company of remoteChunk?.remoteCompanies ?? []) {
    for (const role of company.roles as EngRoleData[]) {
      addCompanyRow({ role, companyName: company.companyName, companySlug: company.companySlug, city: null, state: null });
    }
  }

  // ----- city pages -----
  const cityLinks: string[] = [];
  for (const chunk of cityChunks) {
    const rows: RoleRowInfo[] = [];
    for (const pin of chunk.pins) {
      for (const role of pin.roles as EngRoleData[]) {
        rows.push({ role, companyName: pin.companyName, companySlug: pin.companySlug, city: pin.city, state: pin.state });
      }
    }
    if (rows.length === 0) continue;
    const slug = chunk.city.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    const path = `eng/jobs/${slug}-${(chunk.state ?? "").toLowerCase()}/`;
    const cityLabel = `${chunk.city}, ${chunk.state}`;
    const payCount = rows.filter((r) => payText(r.role) != null).length;
    put(
      `${path}index.html`,
      shell(site, {
        title: `Software Engineering Jobs in ${cityLabel} — ${fmt(rows.length)} Open Roles`,
        description: `${fmt(rows.length)} open software, data, ML, research and forward-deployed engineering roles in ${cityLabel}, from companies' own careers sites, updated daily.`,
        canonicalPath: `/${path}`,
        body: `  <nav class="crumbs"><a href="${esc(site.href("/eng/jobs/"))}">All cities</a><span class="sep">›</span><span>${esc(cityLabel)}</span></nav>
  <h1>Software Engineering Jobs in ${esc(cityLabel)}</h1>
  <p class="lede">${fmt(rows.length)} open roles at ${fmt(new Set(rows.map((r) => r.companySlug)).size)} companies${payCount > 0 ? `, ${fmt(payCount)} with a posted pay band` : ""}. Read from the companies' own careers sites and updated daily.</p>
  <ul class="roles">
${roleRowsHtml(rows, now)}
  </ul>
  <p class="more"><a class="btn btn-dark" href="${esc(site.href("/eng/"))}">See these roles on the map</a></p>`,
      }),
    );
    urls.push(path);
    cityLinks.push(`<li><a href="${esc(site.href(path))}">${esc(cityLabel)}</a> — ${fmt(rows.length)} roles</li>`);
  }

  // ----- company pages -----
  const companyLinks: string[] = [];
  const sortedCompanies = [...rolesByCompany.entries()].sort((a, b) => b[1].rows.length - a[1].rows.length);
  for (const [slug, entry] of sortedCompanies) {
    const rows = entry.rows;
    const path = `eng/companies/${slug}/`;
    const payCount = rows.filter((r) => payText(r.role) != null).length;
    put(
      `${path}index.html`,
      shell(site, {
        title: `${entry.name} Software Engineering Jobs — ${fmt(rows.length)} Open Roles`,
        description: `${fmt(rows.length)} open engineering roles at ${entry.name}${payCount > 0 ? `, ${fmt(payCount)} with posted pay` : ""}, read from the company's own careers site daily.`,
        canonicalPath: `/${path}`,
        body: `  <nav class="crumbs"><a href="${esc(site.href("/eng/jobs/"))}">All companies</a><span class="sep">›</span><span>${esc(entry.name)}</span></nav>
  <h1>${esc(entry.name)} Engineering Jobs</h1>
  <p class="lede">${fmt(rows.length)} open software, data, ML, research or forward-deployed engineering roles${payCount > 0 ? `, ${fmt(payCount)} with a posted pay band` : ""}.</p>
  <ul class="roles">
${roleRowsHtml(rows, now)}
  </ul>
  <p class="more"><a class="btn btn-dark" href="${esc(site.href("/eng/"))}">See these roles on the map</a></p>`,
      }),
    );
    urls.push(path);
    companyLinks.push(`<li><a href="${esc(site.href(path))}">${esc(entry.name)}</a> — ${fmt(rows.length)} roles</li>`);
  }

  // ----- the hub -----
  const hubPath = "eng/jobs/";
  put(
    `${hubPath}index.html`,
    shell(site, {
      title: "US Software Engineering Jobs by City and Company — Tolara Scout: Engineering",
      description: `Every US city and company with open software, data, ML, research and forward-deployed engineering roles: ${fmt(mapData.roleCount)} roles across ${fmt(mapData.companyCount)} companies, updated daily from their own careers sites.`,
      canonicalPath: `/${hubPath}`,
      body: `  <h1>US Software Engineering Jobs</h1>
  <p class="lede">${fmt(mapData.roleCount)} open engineering roles at ${fmt(mapData.companyCount)} companies, read daily from their own careers sites — with the pay they post and possible ghost jobs flagged.</p>
  <div class="facts">
    <div class="fact"><b>${fmt(mapData.roleCount)}</b><span>open eng roles</span></div>
    <div class="fact"><b>${fmt(mapData.companyCount)}</b><span>companies hiring</span></div>
    <div class="fact"><b>${fmt(cityChunks.length)}</b><span>cities</span></div>
  </div>
  <p class="actions"><a class="btn btn-dark" href="${esc(site.href("/eng/"))}">Open the eng board and map</a><a class="btn btn-soft" href="${esc(site.href("/"))}">Product Manager board</a></p>
  <h2>By city</h2>
  <ul class="links">
${cityLinks.map((l) => `    ${l}`).join("\n")}
  </ul>
  <h2>By company</h2>
  <ul class="links">
${companyLinks.map((l) => `    ${l}`).join("\n")}
  </ul>`,
    }),
  );
  urls.push(hubPath);

  // ----- sitemap -----
  files.set(
    "eng/sitemap.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls
  .map(
    (u) =>
      `  <url><loc>${esc(site.abs(`/${u.endsWith("/") ? u : `${u}/`}`))}</loc><lastmod>${mapData.generatedAt.slice(0, 10)}</lastmod></url>`,
  )
  .join("\n")}
</urlset>
`,
  );

  return { files, pageCount };
}
