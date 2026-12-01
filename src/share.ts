/**
 * share.ts
 * Links for sharing a role or page. Shares always point at the public,
 * crawlable pages the build writes (server/seo), never at #/ app links:
 * those preview with the role's own title and description, and open
 * without the sign-up gate. The build (server/seo/generate.ts) and the app
 * both use publicRoleUrl, so the two can't drift apart.
 */

declare const __SITE_URL__: string | undefined;

// The live site's address, from vite.config.ts (SITE_URL). Outside Vite
// (the SEO build, the MCP) callers pass their own.
const DEFAULT_SITE_URL = typeof __SITE_URL__ === "string" ? __SITE_URL__ : "https://gabethegeek.github.io/tolara-atlas";

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 70)
    .replace(/-+$/g, "");
}

/** "/companies/stripe/123-senior-product-manager/" -- site-relative. */
export function rolePath(companySlug: string, roleId: number, title: string): string {
  return `/companies/${companySlug}/${roleId}-${slugify(title) || "role"}/`;
}

export function publicRoleUrl(companySlug: string, roleId: number, title: string, siteUrl = DEFAULT_SITE_URL): string {
  return siteUrl + rolePath(companySlug, roleId, title);
}

export function publicCompanyUrl(companySlug: string, siteUrl = DEFAULT_SITE_URL): string {
  return `${siteUrl}/companies/${companySlug}/`;
}

export interface ShareTargets {
  linkedin: string;
  x: string;
  email: string;
}

/** Plain share links: no SDKs, no tracking scripts. */
export function shareTargets(url: string, text: string): ShareTargets {
  const u = encodeURIComponent(url);
  return {
    linkedin: `https://www.linkedin.com/sharing/share-offsite/?url=${u}`,
    x: `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${u}`,
    email: `mailto:?subject=${encodeURIComponent(text)}&body=${encodeURIComponent(`${text}\n\n${url}`)}`,
  };
}
