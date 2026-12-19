/**
 * src/eng/EngApp.tsx
 * "Tolara Scout: Engineering" — the eng family's board (phase 5). A lean
 * assembly over the PM app's shared pieces: MapView, FilterBar, the
 * freshness and ghost tags. Deliberately NOT the PM JobBoard — that
 * component's rows route through the PM hash router (roleHref /
 * companyJobsHref), so this board owns a compact list of its own; the
 * shared components it does use are imported unmodified, and none of the
 * PM app's files change behavior.
 *
 * The payload is pins-first (server/export/exportEngData.ts): the first
 * load carries pins and counts only (~70 KB gzipped); a clicked city's
 * roles arrive on demand from its chunk; after first paint the remaining
 * cities prefetch in the background so the whole-corpus search/filter
 * experience is available within seconds. The eng age rules (postedAt
 * first, firstSeenAt only after the fill baseline, never the first-fill
 * date itself) switch on via the payload's baselineSeenAt in filters.ts.
 */

import { useEffect, useMemo, useState } from "react";
import MapView, { type FlyToRequest } from "../components/MapView.js";
import FilterBar from "../components/FilterBar.js";
import GhostTag from "../components/GhostTag.js";
import FreshnessTag from "../components/FreshnessTag.js";
import { currentTheme, setTheme } from "../theme.js";
import { dataUrl } from "../base.js";
import {
  EMPTY_FILTERS,
  countRoles,
  filterPins,
  filterRemoteCompanies,
  roleMatches,
  roleDate,
  setEngAgeRules,
  type RoleFilters,
} from "../filters.js";
import type { LocationPinData, RemoteCompanyData } from "../types.js";
import type { EngCityChunk, EngCityIndex, EngMapData, EngRemoteChunk, EngRoleData } from "./types.js";

type RoleSort = "newest" | "salary" | "company";

interface BoardRow {
  role: EngRoleData;
  companyName: string;
  companySlug: string;
  city: string | null;
  state: string | null;
  pinId: string | null;
}

function bandText(role: EngRoleData): string {
  const { salaryMin: min, salaryMax: max, salaryCurrency: currency, salaryPeriod: period } = role;
  if (min == null && max == null) return "No posted band";
  const unit = period === "hour" ? "/hr" : period === "month" ? "/mo" : "";
  const money = (n: number) => `$${Math.round(n / 1000)}K`;
  if (min != null && max != null) return `${money(min)} – ${money(max)}${unit} ${currency && currency !== "USD" ? currency : ""}`.trim();
  const one = min ?? max!;
  return `${money(one)}${unit} ${currency && currency !== "USD" ? currency : ""}`.trim();
}

function EngRoleDrawer({
  role,
  companyName,
  seniorityLabel,
  bandedSample,
  now,
  onClose,
}: {
  role: EngRoleData;
  companyName: string;
  seniorityLabel: string;
  bandedSample: number;
  now: number;
  onClose: () => void;
}) {
  return (
    <aside className="eng-drawer" role="dialog" aria-label={role.title}>
      <button className="eng-drawer-close" onClick={onClose} aria-label="Close role">
        ×
      </button>
      <h2>{role.title}</h2>
      <p className="eng-drawer-company">{companyName}</p>
      <div className="eng-drawer-tags">
        <FreshnessTag role={role} now={now} />
        <GhostTag role={role} now={now} />
        <span className="eng-drawer-seniority">{seniorityLabel}</span>
      </div>
      <p className="eng-drawer-pay">
        {bandText(role)}
        {role.payPercentile != null && (
          <span className="eng-drawer-percentile"> · top {100 - role.payPercentile}% for {seniorityLabel.toLowerCase()} roles</span>
        )}
        {role.payPercentile == null && bandedSample < 30 && <span className="muted"> · too few banded {seniorityLabel.toLowerCase()} roles to rank</span>}
      </p>
      <p className="eng-drawer-location muted">{role.location ?? "—"}</p>
      {role.url && (
        <a className="eng-drawer-apply" href={role.url} target="_blank" rel="noreferrer">
          View posting on the company's site ↗
        </a>
      )}
      <p className="muted eng-drawer-age">
        {roleDate(role) != null
          ? "Age from the board's own posting date."
          : "No posting date on this board, and first seen at the eng fill baseline — age unknown."}
      </p>
    </aside>
  );
}

export default function EngApp() {
  const [mapData, setMapData] = useState<EngMapData | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Hydration: pin id -> that pin's roles, filled in as city chunks load.
  const [rolesByPin, setRolesByPin] = useState<Map<string, EngRoleData[]>>(new Map());
  const [remoteRoles, setRemoteRoles] = useState<Map<number, EngRoleData[]>>(new Map());
  const [loadedFiles, setLoadedFiles] = useState<Set<string>>(new Set());

  const [filters, setFilters] = useState<RoleFilters>(() => ({ ...EMPTY_FILTERS, seniority: new Set() }));
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<RoleSort>("newest");
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [flyTo, setFlyTo] = useState<FlyToRequest | null>(null);
  const [drawer, setDrawer] = useState<{ role: EngRoleData; companyName: string } | null>(null);

  const [now] = useState(() => Date.now());

  useEffect(() => {
    fetch(dataUrl("data/eng/map-data.json"))
      .then((res) => {
        if (!res.ok) throw new Error(`Eng data unavailable (HTTP ${res.status})`);
        return res.json();
      })
      .then((data: EngMapData) => {
        setMapData(data);
        // The eng age rules: postedAt first, firstSeenAt only where the
        // export's per-row firstSeenAges flag allows it.
        setEngAgeRules(true);
      })
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  const mergeCity = (chunk: EngCityChunk) => {
    setRolesByPin((prev) => {
      const next = new Map(prev);
      for (const pin of chunk.pins) next.set(pin.id, pin.roles);
      return next;
    });
  };

  const loadCity = (city: EngCityIndex) => {
    if (loadedFiles.has(city.file)) return;
    setLoadedFiles((prev) => new Set(prev).add(city.file));
    fetch(dataUrl(`data/eng/${city.file}`))
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((chunk: EngCityChunk) => mergeCity(chunk))
      .catch(() =>
        setLoadedFiles((prev) => {
          const next = new Set(prev);
          next.delete(city.file);
          return next;
        }),
      );
  };

  const loadRemote = () => {
    const file = "companies-remote.json";
    if (loadedFiles.has(file)) return;
    setLoadedFiles((prev) => new Set(prev).add(file));
    fetch(dataUrl(`data/eng/${file}`))
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then((chunk: EngRemoteChunk) => {
        setRemoteRoles((prev) => {
          const next = new Map(prev);
          for (const company of chunk.remoteCompanies) next.set(company.companyId, company.roles);
          return next;
        });
      })
      .catch(() =>
        setLoadedFiles((prev) => {
          const next = new Set(prev);
          next.delete(file);
          return next;
        }),
      );
  };

  // After first paint: prefetch the remaining cities in the background so
  // whole-corpus search and filtering arrive within seconds. Sequential on
  // purpose — 250 small files, and first paint has better things to do.
  useEffect(() => {
    if (!mapData) return;
    let cancelled = false;
    (async () => {
      const pending = mapData.cities.filter((c) => !loadedFiles.has(c.file));
      for (const city of pending) {
        if (cancelled) return;
        try {
          const res = await fetch(dataUrl(`data/eng/${city.file}`));
          if (!res.ok) continue;
          const chunk = (await res.json()) as EngCityChunk;
          if (cancelled) return;
          mergeCity(chunk);
          setLoadedFiles((prev) => new Set(prev).add(city.file));
        } catch {
          /* a missed chunk just stays unhydrated; the header count shows it */
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapData]);

  const hydratedPins = useMemo<Array<LocationPinData>>(
    () =>
      (mapData?.pins ?? []).map((pin) => ({
        ...pin,
        roles: (rolesByPin.get(pin.id) ?? []) as LocationPinData["roles"],
      })),
    [mapData, rolesByPin],
  );
  const hydratedRemote = useMemo<RemoteCompanyData[]>(
    () =>
      (mapData?.remoteCompanies ?? []).map((company) => ({
        ...company,
        roles: (remoteRoles.get(company.companyId) ?? []) as RemoteCompanyData["roles"],
      })),
    [mapData, remoteRoles],
  );

  const filteredPins = useMemo(
    () => (mapData ? filterPins(hydratedPins, filters, now, mapData.companyCategories) : []),
    [mapData, hydratedPins, filters, now],
  );
  const filteredRemote = useMemo(
    () => (mapData ? filterRemoteCompanies(hydratedRemote, filters, now, mapData.companyCategories) : []),
    [mapData, hydratedRemote, filters, now],
  );
  const matched = useMemo(() => countRoles(filteredPins, filteredRemote), [filteredPins, filteredRemote]);

  // The board list: every hydrated role that matches the filters and the
  // search box, across pins and remote companies.
  const rows = useMemo<BoardRow[]>(() => {
    const out: BoardRow[] = [];
    for (const pin of filteredPins) {
      for (const role of pin.roles) {
        if (!roleMatches(role as EngRoleData, filters, now)) continue;
        out.push({
          role: role as EngRoleData,
          companyName: pin.companyName,
          companySlug: pin.companySlug,
          city: pin.city,
          state: pin.state,
          pinId: pin.id,
        });
      }
    }
    for (const company of filteredRemote) {
      for (const role of company.roles) {
        if (!roleMatches(role as EngRoleData, filters, now)) continue;
        out.push({
          role: role as EngRoleData,
          companyName: company.companyName,
          companySlug: company.companySlug,
          city: null,
          state: null,
          pinId: null,
        });
      }
    }
    const q = query.trim().toLowerCase();
    const searched =
      q.length === 0
        ? out
        : out.filter(
            (r) =>
              r.role.title.toLowerCase().includes(q) ||
              r.companyName.toLowerCase().includes(q) ||
              (r.city ?? "").toLowerCase().includes(q),
          );
    const mid = (role: EngRoleData): number => {
      if ((role.salaryPeriod ?? "year") !== "year" || (role.salaryCurrency ?? "USD") !== "USD") return -1;
      const { salaryMin: min, salaryMax: max } = role;
      if (min == null && max == null) return -1;
      return min != null && max != null ? (min + max) / 2 : (min ?? max)!;
    };
    searched.sort((a, b) => {
      if (sort === "salary") {
        const d = mid(b.role) - mid(a.role);
        if (d !== 0) return d;
      }
      if (sort === "company") {
        const d = a.companyName.localeCompare(b.companyName);
        if (d !== 0) return d;
      }
      // Newest first, but a role with no reliable age (undated, and its
      // first-seen at its board's baseline) sorts AFTER dated ones —
      // "-Infinity - -Infinity" is NaN and left the order arbitrary.
      const da = roleDate(a.role);
      const db = roleDate(b.role);
      if (da == null && db == null) return a.companyName.localeCompare(b.companyName) || a.role.title.localeCompare(b.role.title);
      if (da == null) return 1;
      if (db == null) return -1;
      return db - da;
    });
    return searched;
  }, [filteredPins, filteredRemote, filters, query, sort, now]);

  const loadedCities = useMemo(
    () => (mapData ? mapData.cities.filter((c) => loadedFiles.has(c.file)).length : 0),
    [mapData, loadedFiles],
  );

  const onSelectPin = (pin: LocationPinData) => {
    setSelectedPinId(pin.id);
    const city = mapData?.cities.find((c) => c.city === pin.city && c.state === pin.state);
    if (city) loadCity(city);
    loadRemote();
    setFlyTo({ pin, nonce: Date.now() });
  };

  const seniorityLabelOf = (role: EngRoleData): string =>
    (mapData?.seniorityLabels?.[role.seniority] as string | undefined) ?? role.seniority;

  if (error) {
    return (
      <div className="eng-shell">
        <header className="eng-header">
          <h1>Tolara Scout: Engineering</h1>
        </header>
        <div className="eng-error">
          <p>{error}</p>
          <p className="muted">The engineering board's data is published nightly — this usually resolves on its own.</p>
          <p>
            <a href={dataUrl("")}>Back to the Product Manager board</a>
          </p>
        </div>
      </div>
    );
  }

  if (!mapData) {
    return (
      <div className="eng-shell">
        <header className="eng-header">
          <h1>Tolara Scout: Engineering</h1>
        </header>
        <p className="muted eng-loading">Loading the engineering board…</p>
      </div>
    );
  }

  const dark = currentTheme() === "dark";
  const stillHydrating = loadedCities < mapData.cities.length;

  return (
    <div className={dark ? "eng-shell eng-dark" : "eng-shell"}>
      <header className="eng-header">
        <div>
          <h1>
            <a href={dataUrl("eng/")} className="eng-title-link">
              {mapData.name}
            </a>
          </h1>
          <p className="eng-sub">
            {mapData.roleCount.toLocaleString()} open roles · {mapData.companyCount.toLocaleString()} companies ·{" "}
            {matched.toLocaleString()} shown
            {mapData.pendingGeocode > 0 && <> · {mapData.pendingGeocode.toLocaleString()} awaiting placement</>}
            {stillHydrating && (
              <>
                {" "}
                · <span className="eng-hydrating">loading roles {loadedCities}/{mapData.cities.length} cities</span>
              </>
            )}
          </p>
        </div>
        <div className="eng-header-actions">
          <a href={dataUrl("")}>Product Manager board ↗</a>
          <button className="eng-theme-toggle" onClick={() => setTheme(dark ? "light" : "dark")} aria-label="Toggle dark mode">
            {dark ? "☾" : "☀"}
          </button>
        </div>
      </header>

      <div className="eng-body">
        <div className="eng-map-col">
          <MapView
            pins={filteredPins}
            onSelectPin={onSelectPin}
            selectedPinId={selectedPinId}
            flyToRequest={flyTo}
            zoomRequest={null}
            rightInset={520}
            bottomInset={0}
            autoFitBounds={false}
          />
          <FilterBar
            filters={filters}
            onChange={setFilters}
            matched={matched}
            total={mapData.roleCount}
            categories={mapData.categories}
          />
        </div>
        <div className="eng-board-col">
          <div className="eng-board-tools">
            <input
              className="eng-search"
              type="search"
              placeholder="Search title, company, city…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <select className="eng-sort" value={sort} onChange={(e) => setSort(e.target.value as RoleSort)}>
              <option value="newest">Newest</option>
              <option value="salary">Pay band</option>
              <option value="company">Company</option>
            </select>
          </div>
          <ol className="eng-rows">
            {rows.slice(0, 200).map((row) => (
              // Keyed by (pin, role): a multi-office role legitimately appears
              // at each of its pins, like the PM board, so the company+role
              // pair alone isn't unique.
              <li key={`${row.pinId ?? "remote"}-${row.role.id}`} className="eng-row">
                <button
                  className="eng-row-main"
                  onClick={() => setDrawer({ role: row.role, companyName: row.companyName })}
                >
                  <span className="eng-row-title">{row.role.title}</span>
                  <span className="eng-row-company">{row.companyName}</span>
                  <span className="eng-row-meta">
                    {row.city ? `${row.city}, ${row.state} · ` : ""}
                    {bandText(row.role)}
                  </span>
                  <span className="eng-row-tags">
                    <FreshnessTag role={row.role} now={now} />
                    <GhostTag role={row.role} now={now} />
                  </span>
                </button>
                {row.role.url && (
                  <a className="eng-row-apply" href={row.role.url} target="_blank" rel="noreferrer">
                    Apply ↗
                  </a>
                )}
              </li>
            ))}
          </ol>
          {rows.length > 200 && <p className="muted eng-more">Showing the first 200 of {rows.length.toLocaleString()} matching roles — narrow the filters to see the rest.</p>}
          {rows.length === 0 && (
            <p className="muted eng-more">
              {stillHydrating ? "Roles are still loading — this list grows as cities arrive." : "No roles match the current filters."}
            </p>
          )}
        </div>
      </div>

      {drawer && (
        <EngRoleDrawer
          role={drawer.role}
          companyName={drawer.companyName}
          seniorityLabel={seniorityLabelOf(drawer.role)}
          bandedSample={mapData.pay?.[drawer.role.seniority]?.banded ?? 0}
          now={now}
          onClose={() => setDrawer(null)}
        />
      )}
    </div>
  );
}
