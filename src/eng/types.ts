/**
 * src/eng/types.ts
 * Mirrors the JSON written by server/export/exportEngData.ts — the
 * pins-first payload. Keep the two in sync by hand; the export is the
 * source of truth. Role rows are the PM app's RoleData plus the baked
 * pay percentile, so the shared components type-check against them.
 */

import type { RoleData, Seniority, ChangeFeedData } from "../types.js";

export type EngRoleData = RoleData & {
  // Share of same-level banded eng roles this one pays more than, 0-100,
  // computed at export time over the whole corpus (the PM board builds its
  // ranks client-side; a pins-first board can't).
  payPercentile: number | null;
};

/** A pin in the eng payload: no roles — they arrive per city on demand. */
export interface EngPinData {
  id: string;
  companyId: number;
  companyName: string;
  companySlug: string;
  city: string | null;
  state: string | null;
  latitude: number;
  longitude: number;
  roleCount: number;
}

export interface EngCityIndex {
  city: string;
  state: string;
  file: string;
  roleCount: number;
  pinCount: number;
}

export interface EngRemoteCompanyData {
  companyId: number;
  companyName: string;
  companySlug: string;
  roleCount: number;
}

export interface EngMapData {
  family: "eng";
  name: string;
  generatedAt: string;
  roleCount: number;
  companyCount: number;
  pinCount: number;
  // Roles still awaiting the nightly geocode budget — counted honestly
  // rather than shown as fake remote roles; they appear as pins land.
  pendingGeocode: number;
  postedAtCoverage: number | null;
  // The eng first-fill moment (see server/export/roleFacets.ts): the
  // frontend's age rules trust firstSeenAt only when it is AFTER this.
  baselineSeenAt: string;
  pins: EngPinData[];
  cities: EngCityIndex[];
  remoteCompanies: EngRemoteCompanyData[];
  categories: Array<{ id: string; label: string }>;
  companyCategories: Record<string, string>;
  seniorityLabels: Record<Seniority, string>;
  pay: Record<string, { median: number | null; banded: number }>;
  ghostDays: number;
  changes: ChangeFeedData;
}

/** cities/<slug>.json — the on-demand chunk carrying that city's pins with their roles. */
export interface EngCityChunk {
  city: string;
  state: string;
  generatedAt: string;
  pins: Array<EngPinData & { roles: EngRoleData[] }>;
}

/** companies-remote.json — remote-only companies with their roles. */
export interface EngRemoteChunk {
  generatedAt: string;
  remoteCompanies: Array<EngRemoteCompanyData & { roles: EngRoleData[] }>;
}
