/**
 * scripts/test-title-filters.ts
 *
 * Pins the title filters' behavior with real titles: the engineering
 * filter's scope decisions, the PM filter's current behavior (so any
 * accidental edit to productManager.ts fails loudly here — the eng rollout
 * must not change what the PM family keeps), and the boundary between the
 * two families (titles that must match exactly one).
 *
 * No test framework, same as the rest of the repo: plain assertions,
 * run with `npx tsx scripts/test-title-filters.ts`. Every case prints on
 * failure with the title and what went wrong; the run ends with a tally.
 */
import { matchesEngineeringFilter, engineeringMatchReason } from "../server/ingestion/filters/engineering.js";
import { isNewEngRole } from "../server/export/roleFacets.js";
import { matchesProductManagerFilter } from "../server/ingestion/filters/productManager.js";

/** Must land in the eng family. Each entry documents which decision it pins. */
const ENG_MUST_MATCH: Array<[string, string]> = [
  // The brief's explicit should-match list.
  ["Software Engineer", "brief: must match"],
  ["Senior Backend Engineer", "brief: must match"],
  ["Machine Learning Engineer", "brief: must match"],
  ["Data Engineer", "brief: must match"],
  ["Forward Deployed Engineer", "brief: must match"],
  ["Forward Deployed Software Engineer", "brief: must match"],
  // Decided scope: software / data / ML / research engineers.
  ["Software Development Engineer II (L5)", "amazon SDE"],
  ["Software Development Engineer in Test", "SDET spelled out"],
  ["Staff Software Engineer, Payments", "staff IC"],
  ["Principal Engineer, Infrastructure", "principal IC"],
  ["Distinguished Engineer", "top IC tier"],
  ["Full Stack Developer", "developer include"],
  ["ML Engineer, Ranking", "ML abbreviation in full title"],
  ["Research Engineer, Post-Training", "AI labs' research engineer"],
  ["Big Data Engineer", "data engineer via substring"],
  ["iOS Engineer, Consumer", "mobile"],
  ["Android Engineer, Growth", "mobile"],
  ["Embedded Software Engineer", "embedded software is software"],
  // Decided: SRE / DevOps / platform / security / infra in.
  ["Site Reliability Engineer III", "SRE — and proves no 'reliabilityengineer' exclude exists"],
  ["SRE - Platform Reliability", "bare SRE abbreviation"],
  ["SDET (Automation)", "bare SDET abbreviation"],
  ["DevOps Engineer", "devops"],
  ["DevOps Team Leader", "devops without 'engineer' in title"],
  ["Security Engineer, Detection & Response", "security"],
  ["Platform Engineer, Developer Experience", "platform"],
  ["Infrastructure Engineer, Compute", "infra"],
  ["Cloud Infrastructure Engineer", "cloud/infra"],
  // Decided: eng leadership tier in.
  ["Engineering Manager, Backend", "EM"],
  ["Senior Engineering Manager, Payments", "senior EM"],
  ["Director of Engineering", "director"],
  ["VP of Engineering, Core Product", "VP (product qualifier is fine for eng)"],
  ["SVP, Engineering", "SVP"],
  ["Head of Engineering", "head of eng"],
  // Decided edge cases: Product Engineer in; FDE variants in.
  ["Product Engineer", "decided: include"],
  ["Forward Deployed Engineer, Finance", "FDE with qualifier"],
  ["Forward Deployed Engineer (New York)", "FDE with paren"],
  // Decided December 2026: architects in, tight phrases only.
  ["Software Architect", "decided: include"],
  ["Principal Software Architect, Payments", "decided: include"],
  ["Data Architect, Warehouse", "decided: include"],
  ["Master Data Architect", "decided: include"],
  ["Cloud Architect, Infrastructure", "decided: include"],
  ["Principal Cloud Architect", "decided: include"],
  // Generic-include trust: an unfamiliar software specialization still
  // lands in the family without needing a new include term.
  ["Engineer, Site Reliability", "eng-forward title style"],
  ["Software Engineer, Sales Systems", "eng building sales tooling is still eng"],
  // Function excludes are word-boundary anchored: software orgs named
  // "X Engineering" survive ("Backend Software Engineer, Trust and Safety
  // Engineering" is a real TikTok title the substring form used to kill).
  ["Backend Software Engineer, Trust and Safety Engineering", "org-name survival, real TikTok title"],
  ["Quality Engineering Lead", "software QA, real Match Group title"],
  ["Software Engineer, Developer Support Engineering", "eng building support tooling is still eng"],
];

/** Must NOT land in the eng family. */
const ENG_MUST_NOT_MATCH: Array<[string, string]> = [
  // The brief's explicit should-not-match list.
  ["Sales Engineer", "brief: must not match"],
  ["Solutions Engineer", "brief: must not match"],
  ["Support Engineer", "brief: must not match"],
  ["Field Engineer", "brief: must not match"],
  ["Implementation Engineer", "brief: must not match"],
  // Decided exclusions from the phase-1 decisions.
  ["Solutions Architect", "decided: exclude (never reaches an include rule; pinned so that stays true)"],
  ["Cloud Solutions Architect", "the tight 'cloudarchitect' token can't fire across 'solutions'"],
  ["Solutions Architect, Google Cloud", "same trap from the other side"],
  ["AWS Certified Solutions Architect", "still no include token"],
  ["Customer Engineer, Mid-Market", "decided: exclude"],
  ["Mechanical Engineer", "decided: exclude"],
  ["Electrical Engineer II", "decided: exclude"],
  ["Hardware Engineer, Server", "decided: exclude"],
  ["Manufacturing Engineer", "decided: exclude"],
  ["Deployment Strategist", "decided: exclude"],
  ["Forward Deployed Strategist", "strategist, even forward-deployed"],
  // Excludes-first ordering: the support/sales carve-outs beat "software engineer".
  ["Software Support Engineer", "exclude beats the include token"],
  ["Systems Safety Engineer", "aerospace safety role, real Rocket Lab title style"],
  ["Technical Program Manager", "PM-adjacent, in neither family by design"],
  ["Engineering Program Manager", "Apple EPM: not an EM"],
  ["Program Manager, Hardware Engineering", "program manager"],
  ["Project Manager, Engineering", "project manager"],
  ["Project Engineer", "construction-style title"],
  ["Product Manager, Engineering Tools", "PM keeps this one"],
  ["Senior Product Manager, Platform", "PM role"],
  ["Product Owner, Payments", "PM role"],
  // Non-software disciplines beyond the decided four.
  ["Quality Engineer, Assembly", "manufacturing QC"],
  ["Process Engineer, Wafer Fab", "semiconductor process"],
  ["Civil Engineer", "not software"],
  ["Chemical Engineer", "not software"],
  ["Structural Engineer", "not software"],
  ["Environmental Engineer", "not software"],
  ["Facilities Engineer", "not software"],
  ["Maintenance Engineer", "not software"],
  ["Aerospace Engineer", "not software"],
  ["Audio Engineer", "media, not software"],
  ["Safety Engineer", "not software (Security Engineer stays in)"],
  // Developer roles that aren't building software.
  ["Developer Advocate", "community, not eng"],
  ["Developer Relations Manager", "community"],
  ["Developer Marketing Manager", "marketing"],
  ["Business Developer", "sales"],
  ["Real Estate Developer", "property"],
  // Scientist/analyst tracks are out of scope by the brief.
  ["Research Scientist", "scientist track, not engineer"],
  ["Data Scientist", "scientist track"],
  ["Applied Scientist II / Senior Applied Scientist - RAI", "scientist track — pinned December 2026 after the Microsoft probe showed ~46 of these; the eng family takes engineers only, so flip this pin (and re-search Microsoft) if that ever changes"],
  ["Principal Applied Scientist", "scientist track"],
  ["Data Analyst", "analyst track"],
  ["QA Analyst", "analyst track"],
  // Leadership: CTO deliberately not in yet — visible decision, pinned.
  // Real both-family overlaps found in stored data on December 17 (a role
  // was living in the PM and eng databases at once); the eng exclude list
  // now kills each at its "product management" / "product lead" phrase.
  ["Director of Product Management, Marketplace and Developer Technologies", "Apple PM director whose org qualifier says 'Developer Technologies'"],
  ["Director, Product Management - Data Transformation (Frontier Engineering)", "Snowflake PM director with 'Frontier Engineering' in the qualifier"],
  ["Inference Engineering and Product Lead", "Modal product lead with an inference-engineering qualifier"],
  ["Chief Technology Officer", "not in the eng family until explicitly added"],
  ["Head of Product", "PM family's territory"],
  ["Salesforce Administrator", "admin, not eng"],
  ["Technical Account Manager", "account management"],
  ["Solutions Manager", "not eng"],
];

/**
 * PM filter regression pins: current behavior that must not move while the
 * eng family is added. Titles PM keeps, and titles PM rejects (several of
 * which now belong to eng instead).
 */
const PM_MUST_MATCH = [
  "Senior Product Manager",
  "Product Manager, Platform",
  "Technical Product Manager",
  "Group Product Manager, Monetization",
  "Director of Product Management",
  "VP, Product",
  "Product Owner, Growth",
  "Head of Product",
  // PM regression for the December 17 both-family fix: these three real
  // titles stay PM's — the eng exclude now drops them.
  "Director of Product Management, Marketplace and Developer Technologies",
  "Director, Product Management - Data Transformation (Frontier Engineering)",
  "Inference Engineering and Product Lead",
];
const PM_MUST_NOT_MATCH = [
  "Software Engineer",
  "Engineering Manager",
  "Machine Learning Engineer",
  "Sales Engineer",
  "Engineering Program Manager",
  "Chief Technology Officer",
];

/** Titles eng must claim and PM must not double-claim. */
const ENG_ONLY: Array<[string, string]> = [
  ["Software Engineer", "core eng"],
  ["Forward Deployed Engineer", "PM keeps only 'Forward Deployed PM'"],
  ["Engineering Manager, Backend", "PM excludes engineering titles"],
  ["Product Engineer", "PM's exclude list has 'product engineer' explicitly"],
  ["SRE - Platform Reliability", "PM excludes 'sre'"],
  ["DevOps Engineer", "PM excludes 'devops'"],
];

let passed = 0;
let failed = 0;

function check(ok: boolean, label: string) {
  if (ok) {
    passed += 1;
  } else {
    failed += 1;
    console.error(`  FAIL: ${label}`);
  }
}

console.log("Engineering filter — must match:");
for (const [title, why] of ENG_MUST_MATCH) {
  const ok = matchesEngineeringFilter(title);
  check(ok, `"${title}" should match eng (${why}) — got no match`);
  if (ok) {
    // The reason is what the audit buckets are built on; make sure it's
    // always one of the documented forms.
    const reason = engineeringMatchReason(title);
    check(
      reason !== null && /^(strong:|leadership|abbrev:|include:|strict-context)/.test(reason),
      `"${title}" reason malformed: ${reason}`,
    );
  }
}

console.log("Engineering filter — must not match:");
for (const [title, why] of ENG_MUST_NOT_MATCH) {
  const reason = engineeringMatchReason(title);
  check(reason === null, `"${title}" should NOT match eng (${why}) — matched via ${reason}`);
}

console.log("Engineering filter — strict mode (hardware-category companies):");
const STRICT_MUST_MATCH: Array<[string, string]> = [
  ["Flight Software Engineer", "SpaceX-style: software token wins"],
  ["Ground Software Engineer II", "software token"],
  ["Wireless Firmware Engineer", "firmware token"],
  ["Senior Machine Learning Engineer II", "ML token"],
  ["Principal Cybersecurity Engineer", "security token"],
  ["Analytics Engineer II", "data-family token"],
  ["Embedded Software Engineer", "software token"],
  ["Network Software Engineer", "software beats the physical domain"],
  ["Forward Deployed Engineer", "FDE is software even at defense companies"],
  ["Manager, Forward Deployed Engineering", "FDE leadership"],
  ["Engineering Manager", "leadership tier"],
  ["VP, Engineering", "leadership tier, comma form"],
  ["Director of Engineering", "leadership tier"],
  ["DevOps Engineer", "devops token"],
  ["Software Architect", "decided architect include"],
  // The strict-mode generic software rescue list (December 2026): real
  // titles strict mode used to drop at hardware companies, recovered by
  // the context tokens.
  ["Autonomy Engineer - Deep Learning", "strict-context: autonomy (real Skydio title)"],
  ["ML Runtime Engineer", "strict-context: ml (real Loft Orbital title)"],
  ["Staff Python Engineer (Modeling & Simulation)", "strict-context: python (real Code Metal title)"],
  ["AI Vision Engineer", "strict-context: ai (real Nexxa title)"],
  ["AI Ops Engineer", "strict-context: ai (real Fictiv title)"],
  ["Embedded UI Engineer", "strict-context: embedded (real Verkada title)"],
  ["Perception Engineer, Behavior Prediction", "strict-context: perception"],
  ["Rust Engineer, Core Infrastructure", "strict-context: rust"],
  ["C++ Engineer, Simulation", "strict-context: c++"],
];
const STRICT_MUST_NOT_MATCH: Array<[string, string]> = [
  ["Welding Engineer", "physical domain, real SpaceX title"],
  ["Thermal Engineer, AI Satellites", "physical, real SpaceX title"],
  ["Propulsion Engineer II, Engine Systems", "physical, real Rocket Lab title"],
  ["GNC Engineer - Electron", "physical, real Rocket Lab title"],
  ["Avionics Test Engineer I", "physical, real Rocket Lab title"],
  ["Radar Systems Engineer I", "physical, real Rocket Lab title"],
  ["Supplier Development Engineer", "physical, real SpaceX title"],
  ["Build Engineer II", "physical at a launch company"],
  ["Chief Engineer, Space Payloads", "physical"],
  ["Flight Dynamics Engineer II", "physical — the token must be 'flight software', not 'flight'"],
  ["Integration & Test Engineer I", "physical, real Rocket Lab title"],
  ["Test Engineer (Dragon)", "hardware test"],
  ["Superintelligence (SI) Engineer", "accepted strict-mode loss: no software token, noted in the phase-2 report"],
  // Boundary guards for the strict-context tokens: word boundaries and the
  // role-word co-requirement are what keep the rescue list honest.
  ["Airbag Engineer II", "'ai' inside 'Airbag' must not fire (real Lucid title)"],
  ["Trust and Safety Engineer", "'rust' inside 'Trust' must not fire; accepted miss"],
  ["Automation Engineer, Production Equipment", "bare 'automation' must not fire (real Flyzipline title)"],
  ["Sensor Performance Engineer Intern", "accepted miss: sensor is not perception (real Waymo title)"],
  ["Perception Internship Program", "context token without a role word must not fire"],
  ["Ground Systems Engineer II - Fluids", "no context token, stays out (real Rocket Lab title)"],
  ["Automation Engineer - Compute Software Performance", "compute trails the role word — drops with Zoox's physical automation titles (accepted miss)"],
  // December 19: Meta's config-management role in an engineering org, not
  // an engineering IC. The PM filter correctly rejects it too.
  ["PLM- Engineering Product Configuration Manager", "config management, not engineering (same class as Engineering Program Manager)"],
];
for (const [title, why] of STRICT_MUST_MATCH) {
  check(
    matchesEngineeringFilter(title, { strict: true }),
    `strict should keep "${title}" (${why})`,
  );
}
for (const [title, why] of STRICT_MUST_NOT_MATCH) {
  check(
    !matchesEngineeringFilter(title, { strict: true }),
    `strict should drop "${title}" (${why}) — kept`,
  );
}

console.log("Engineering filter — broad mode keeps what strict drops:");
const BROAD_ONLY: Array<[string, string]> = [
  ["GNC Engineer - Electron", "vague title, but a software-only company means it"],
  ["Staff Engineer, Payments Platform", "bare seniority ICs only exist meaningfully at software companies"],
  ["Payments Engineer", "no software token; Stripe is not a hardware company"],
];
for (const [title, why] of BROAD_ONLY) {
  check(matchesEngineeringFilter(title), `broad should keep "${title}" (${why})`);
  check(!matchesEngineeringFilter(title, { strict: true }), `strict should drop "${title}" (${why})`);
}

console.log("Engineering filter — the eng new-role rule (December 18 revision):");
// Posted date wins; first-seen ages only past its own board's first sync.
check(isNewEngRole("2026-12-16T00:00:00Z", "2026-12-10T02:00:00Z", true, Date.parse("2026-12-16T12:00:00Z")), "posted yesterday is new");
check(!isNewEngRole("2026-11-01T00:00:00Z", "2026-12-10T02:00:00Z", true, Date.parse("2026-12-16T12:00:00Z")), "posted 45 days ago is not new");
check(isNewEngRole(null, "2026-12-16T02:00:00Z", true, Date.parse("2026-12-16T12:00:00Z")), "no posting date, first-seen past its board's first sync: new");
check(!isNewEngRole(null, "2026-12-16T02:00:00Z", false, Date.parse("2026-12-16T12:00:00Z")), "no posting date, seen in its board's FIRST eng search: unaged (the big-tech first-search case)");
check(!isNewEngRole(null, "2026-12-01T02:00:00Z", true, Date.parse("2026-12-16T12:00:00Z")), "flag true but first-seen outside the window: not new");

console.log("PM filter — regression pins (eng rollout must not move these):");
for (const title of PM_MUST_MATCH) {
  check(matchesProductManagerFilter(title), `PM should still keep "${title}"`);
}
for (const title of PM_MUST_NOT_MATCH) {
  check(!matchesProductManagerFilter(title), `PM should still drop "${title}"`);
}

console.log("Family boundary — eng-only titles PM must not double-claim:");
for (const [title, why] of ENG_ONLY) {
  check(matchesEngineeringFilter(title), `"${title}" must match eng (${why})`);
  check(!matchesProductManagerFilter(title), `"${title}" must not also match PM (${why})`);
}

console.log("Family boundary — no title may match both filters:");
const allEngTitles = [...ENG_MUST_MATCH, ...ENG_ONLY].map(([t]) => t);
for (const title of allEngTitles) {
  check(
    !(matchesEngineeringFilter(title) && matchesProductManagerFilter(title)),
    `"${title}" matched BOTH families`,
  );
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
