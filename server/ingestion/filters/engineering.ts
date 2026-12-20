/**
 * filters/engineering.ts
 *
 * The engineering family's title classifier, mirroring productManager.ts:
 * sync.ts fetches every board's full, unfiltered postings and calls this
 * after the fetch, so tuning here changes what the *next* sync stores
 * without touching any ATS adapter.
 *
 * Scope (decided with Gabriel, December 2026):
 *   IN  — software, data, ML and research engineers; forward deployed
 *         engineers (FDE); Engineering Manager / Director / VP / Head of
 *         Engineering (the leadership tier, parallel to how the PM family
 *         keeps Director+); Product Engineer; SRE / DevOps / platform /
 *         security / infrastructure.
 *   OUT — sales, solutions, support, customer, field and implementation
 *         engineers; Deployment Strategist (and any other "strategist");
 *         Solutions Architect; mechanical / electrical / hardware /
 *         manufacturing (and the other non-software engineering
 *         disciplines); PM-family titles that merely contain the word
 *         "engineering" ("Engineering Program Manager", "Product Manager,
 *         Engineering Tools").
 *
 * Structure differs from productManager.ts in one deliberate way: the
 * EXCLUDES are checked *before* any include rule. The eng include rules
 * are broad (any "engineer" / "developer" / "devops"), which only works if
 * the carve-outs get first say — a title like "Software Support Engineer"
 * must be dropped by the support-engineer rule even though it contains
 * "software engineer". The two exclude mechanisms are shaped by different
 * traps: the customer-facing FUNCTION_EXCLUDE is \b-anchored so it can't
 * misfire on software orgs named "Trust and Safety Engineering" or
 * "Quality Engineering", while the discipline excludes are whole
 * normalized phrases that CAN'T misfire on neighbors ("salesengineer" was
 * never a substring of "salesforcesoftwareengineer", and
 * "deploymentengineer" is not a substring of "forwarddeployedengineer").
 *
 * A consequence of the broad include: titles like "Systems Engineer",
 * "Network Engineer", "Test Engineer", "Reliability Engineer", "Prompt
 * Engineer" and "Chief Engineer" currently MATCH. Each is a judgment call
 * (systems/network are software roles at some companies and field roles at
 * others); the December 2026 review kept them all in. "Site Reliability
 * Engineer" is safe either way: note that a "reliabilityengineer" exclude
 * would kill it, so no such exclude exists.
 *
 * Hardware-category companies (strict mode, decided December 2026): boards
 * like SpaceX, Anduril and Rocket Lab are majority physical-domain
 * "engineers", and the broad include would take "Welding Engineer" and
 * "GNC Engineer" along with the software. company-categories.json already
 * hand-labels those companies `hardware`; sync passes strict=true for
 * them, which requires a strong software token, an abbreviation, or eng
 * leadership. scripts/audit-eng-filter.ts additionally flags companies
 * NOT yet labelled whose matches look hardware-ish, so new hardware
 * companies get labelled instead of quietly polluting the board.
 *
 * Titles with no include token at all ("Solutions Architect", "Research
 * Scientist", "Data Analyst", "Chief Technology Officer") never match and
 * need no explicit exclude. CTO is pinned as a non-match in
 * scripts/test-title-filters.ts so adding it later is a visible decision,
 * not an accident.
 */

import { normalizeTitle } from "../sources/common.js";

/**
 * Customer-facing roles that carry "engineer" in the title, as \b-anchored
 * regexes on the RAW lowercased title rather than normalized substrings.
 * The boundary after "engineers?" is load-bearing: tech companies name
 * software ORGS "X Engineering" ("Backend Software Engineer, Trust and
 * Safety Engineering" at TikTok, "Quality Engineering Lead" at Match
 * Group), and a plain substring like "safetyengineer" would drop real
 * software engineers just for the team they sit in. The boundary means
 * "Support Engineer" is dropped while "…, Trust and Safety Engineering"
 * survives. Known cost, accepted: "Support Engineering Manager" and
 * "Manager, Customer Engineering" are support-side leaders that the
 * generic "engineer" include will keep — rarer by far than the org-name
 * titles the boundary protects. "Deployment Engineer" can't collide with
 * "Forward Deployed Engineer": deployed != deployment.
 */
const FUNCTION_EXCLUDE =
  /\b(?:sales|solutions|support|customer|field|implementation|deployment|safety|quality)\s+engineers?\b|\bstrategists?\b/i;

/**
 * Excludes that stay normalized substrings: non-software engineering
 * disciplines ("Mechanical Engineering Manager" must die, and no software
 * org is named "Mechanical Engineering"), PM-family titles that contain
 * the word "engineering", and "developer" roles that don't build
 * software. All spelled in normalizeTitle space (lowercase, whitespace
 * and dashes stripped).
 */
export const ENG_TITLE_EXCLUDE: string[] = [
  // Non-software engineering disciplines.
  "mechanicalengineer",
  "electricalengineer",
  "hardwareengineer",
  "manufacturingengineer",
  "processengineer",
  "civilengineer",
  "chemicalengineer",
  "structuralengineer",
  "industrialengineer",
  "environmentalengineer",
  "facilitiesengineer",
  "maintenanceengineer",
  "buildingengineer",
  "aerospaceengineer",
  "audioengineer",
  "soundengineer",
  "broadcastengineer",
  "locomotiveengineer",
  "trainengineer",

  // PM-family titles: PM keeps these, eng must not double-claim them even
  // though "engineering" inside the title contains the "engineer" token.
  // Found as real stored overlaps in the December 17 validation (three
  // roles existed in both databases): "productmanagement" and
  // "productlead" cover the class — a PM title whose org qualifier happens
  // to say Engineering or Developer Technologies ("Director, Product
  // Management - Data Transformation (Frontier Engineering)").
  "productmanager",
  "productmanagement",
  "productowner",
  "productlead",
  "programmanager", // Apple's "Engineering Program Manager" is not an EM
  "projectmanager",
  "projectengineer", // construction-style title, not software
  // December 19: Meta's "PLM- Engineering Product Configuration Manager"
  // is a lifecycle/config-management role in an engineering org, not an
  // engineering IC — same class as "Engineering Program Manager".
  "configurationmanager",

  // "Developer" roles that are not building software.
  "developeradvocate",
  "developerrelations",
  "developermarketing",
  "businessdeveloper",
  "realestatedeveloper",
];

/**
 * Phrases that alone prove a software-family role, in both filter modes.
 * TIGHT by design: each token ends in the role word, so it can't fire
 * inside a non-IC title — bare "software" would match "Software Account
 * Executive" and bare "machine learning" would match "Machine Learning
 * Program Manager", while "softwareengineer" and
 * "machinelearningengineer" cannot. "devops" is the one bare token: it
 * was already a generic include, so no behavior changes in broad mode,
 * and at a hardware-category company nobody staffs a fake-DevOps title.
 *
 * Includes the December 2026 decisions: "Software Architect", "Data
 * Architect" and "Cloud Architect" are in — tight phrases can't be fooled
 * by "Cloud Solutions Architect" (the substring needs cloud+architect
 * adjacent, which "cloudsolutionsarchitect" does not have), and
 * "Solutions Architect" still has no include token at all.
 */
export const ENG_STRONG_INCLUDE: string[] = [
  "softwareengineer",
  "softwaredeveloper",
  "softwaredevelopmentengineer", // Amazon SDE
  "softwarearchitect",
  "dataarchitect",
  "cloudarchitect",
  "firmwareengineer",
  "embeddedengineer",
  "machinelearningengineer",
  "mlengineer",
  "deeplearningengineer",
  "aiengineer",
  "dataengineer",
  "analyticsengineer",
  "researchengineer",
  "sitereliabilityengineer",
  "devops",
  "platformengineer",
  "infrastructureengineer",
  "cloudengineer",
  "backendengineer",
  "frontendengineer",
  "fullstackengineer",
  "fullstackdeveloper",
  "mobileengineer",
  "iosengineer",
  "androidengineer",
  "webdeveloper",
  "webengineer",
  "cybersecurityengineer", // "Security Engineer" matches via the substring
  "securityengineer",
  "forwarddeployedengineer", // also covers "Forward Deployed Engineering Manager"
];

/**
 * The eng leadership tier (EM / Director / VP / Head of Engineering), as
 * a raw-title regex rather than a normalized substring because
 * normalizeTitle keeps commas: "VP, Engineering" would never match a
 * "vpofengineering" token. Adjacency is the point in strict mode —
 * "Manager, Ground Systems Engineering" is not eng leadership, and
 * Apple's "Engineering Program Manager" is already gone via the
 * programmanager exclude.
 */
const ENG_LEADERSHIP =
  /\bengineering\s+manager\b|^[,\s]*(?:senior\s+|sr\.?\s+)?(?:manager|director|head|vp|svp|vice\s+president)[,\s]+(?:of\s+)?engineering\b/i;

/**
 * Strict-mode-only generic software context (decided December 2026, after
 * reviewing what strict cut at hardware companies): a title that names
 * one of these words AND an engineering role word counts as software
 * even without a tight phrase — recovering "Autonomy Engineer",
 * "ML Runtime Engineer", "Staff Python Engineer", "AI Vision Engineer",
 * "Embedded UI Engineer", "Automation Software Engineer".
 *
 * Two guards make the list honest:
 *   - Word boundaries on the RAW title, so "ai" can't fire inside
 *     "Airbag" and "rust" can't fire inside "Trust". ("c++" is the one
 *     token without a trailing boundary — there is never a word
 *     character after "++" to bound against.)
 *   - POSITION: the token must appear at or before the role word.
 *     Discipline qualifiers lead a title ("AI Vision Engineer"); product
 *     domains trail it ("Thermal Engineer, AI Satellites", "Test
 *     Engineer, Compute Payload" — physical roles whose product happens
 *     to be AI). "Automation" only counts as the phrase "automation
 *     software", so Flyzipline's "Automation Engineer, Production
 *     Equipment" stays out.
 * Known cost, accepted: "Automation Engineer - Compute Software
 * Performance" (the compute token trails) drops with them.
 */
const STRICT_CONTEXT_TOKEN =
  /\b(?:ml|ai|deep\s?learning|perception|autonomy|embedded|python|rust|compute)\b|\bc\+\+|automation\s+software/i;
const STRICT_ROLE_WORD = /\b(?:engineer|developer|architect)/i;

function strictContextMatch(title: string): boolean {
  const token = STRICT_CONTEXT_TOKEN.exec(title);
  const role = STRICT_ROLE_WORD.exec(title);
  return token !== null && role !== null && token.index <= role.index;
}

/**
 * Abbreviations that only count as whole words, matched against the raw
 * (lowercased) title rather than the normalizeTitle form, where there are
 * no word boundaries to anchor on. SRE/SDET/SWE/SDE are job titles in
 * their own right; FDE abbreviates the forward-deployed engineer family.
 * (PM has the analogous special-case handling for "cpo" and "pm".)
 */
const ENG_ABBREVIATION = /\b(sre|sdet|swe|sde|fde)\b/i;

/**
 * The generic includes, broad mode only. Deliberately just three tokens:
 * every unambiguous eng phrase is in ENG_STRONG_INCLUDE, so the excludes
 * do the real scope work and the corpus audit shows exactly which rule
 * fired for each match.
 */
export const ENG_TITLE_INCLUDE: string[] = ["engineer", "developer", "devops"];

const EXCLUDE_NORMALIZED = ENG_TITLE_EXCLUDE.map(normalizeTitle);
const INCLUDE_NORMALIZED = ENG_TITLE_INCLUDE.map(normalizeTitle);
const STRONG_NORMALIZED = ENG_STRONG_INCLUDE.map(normalizeTitle);

/**
 * Which exclude fired for this title, or null — a diagnostic helper for
 * scripts/audit-eng-filter.ts so near-misses can show *why* they were
 * dropped, not just that they were.
 */
export function engineeringExclusion(title: string): string | null {
  const lower = title.toLowerCase();
  const functionMatch = lower.match(FUNCTION_EXCLUDE);
  if (functionMatch) return `regex:${functionMatch[0].replace(/\s+/g, "")}`;
  const normalized = normalizeTitle(title);
  const fired = EXCLUDE_NORMALIZED.find((bad) => normalized.includes(bad));
  return fired ?? null;
}

/**
 * Which include rule matched, for the audit's per-match breakdown:
 * "strong:softwareengineer" / "leadership" / "abbrev:sre" /
 * "include:engineer", or null when the title is out of scope.
 *
 * strict=true is the hardware-company mode (December 2026 decision): the
 * company is in company-categories.json's `hardware` category, its board
 * is full of physical-domain "engineers" (SpaceX: Welding, Thermal,
 * Propulsion; Anduril: GNC, Radar), and only a strong software token,
 * an abbreviation, or eng leadership counts. "Staff Engineer" at Figma
 * and "Payments Engineer" at Stripe keep their broad-mode match because
 * Figma and Stripe aren't hardware companies.
 */
export function engineeringMatchReason(
  title: string,
  { strict = false }: { strict?: boolean } = {},
): string | null {
  if (engineeringExclusion(title)) return null;
  const normalized = normalizeTitle(title);
  const strong = STRONG_NORMALIZED.find((good) => normalized.includes(good));
  if (strong) return `strong:${strong}`;
  if (ENG_LEADERSHIP.test(title)) return "leadership";
  const abbreviation = title.match(ENG_ABBREVIATION);
  if (abbreviation) return `abbrev:${abbreviation[1].toLowerCase()}`;
  if (strict) {
    // The generic-software rescue list (see STRICT_CONTEXT above): only
    // at hardware-category companies, token leading the role word.
    if (strictContextMatch(title)) return "strict-context";
    return null;
  }
  const token = INCLUDE_NORMALIZED.find((good) => normalized.includes(good));
  return token ? `include:${token}` : null;
}

/**
 * Classifies a single job title. The eng family's counterpart to
 * matchesProductManagerFilter — sync.ts calls it on every posting after
 * the board fetch, never inside an adapter, passing strict=true for
 * hardware-category companies.
 */
export function matchesEngineeringFilter(
  title: string,
  opts?: { strict?: boolean },
): boolean {
  return engineeringMatchReason(title, opts) !== null;
}
