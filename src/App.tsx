import { useCallback, useEffect, useMemo, useState } from "react";
import MapView, { type FlyToRequest, type ZoomRequest } from "./components/MapView.js";
import CompanySearch from "./components/CompanySearch.js";
import CompanyPanel from "./components/CompanyPanel.js";
import RemotePanel from "./components/RemotePanel.js";
import ChangesPanel from "./components/ChangesPanel.js";
import FilterBar from "./components/FilterBar.js";
import VoicePanel from "./components/VoicePanel.js";
import { useVoiceAgent } from "./voice/useVoiceAgent.js";
import { VOICE_ENABLED } from "./features.js";
import { grantAccess, hasAccess, rememberReturnTo, takeReturnTo } from "./access.js";
import RolePage, { type RoleLoadedInfo } from "./components/RolePage.js";
import JobBoard, { type JobSort } from "./components/JobBoard.js";
import MatchQuiz from "./components/MatchQuiz.js";
import LandingPage, { SignupForm } from "./components/LandingPage.js";
import { useQuizOpen } from "./scores.js";
import { currentTheme, setTheme } from "./theme.js";
import { companyJobsHref, onJobsBoard, replaceJobsQuery, replaceMapQuery, useRoute } from "./router.js";
import { buildPayRanker } from "./payRank.js";
import { publicRoleUrl } from "./share.js";
import {
  EMPTY_FILTERS,
  countRoles,
  filterPins,
  filterRemoteCompanies,
  filtersFromParams,
  filtersToParams,
  isFiltering,
  type RoleFilters,
} from "./filters.js";
import type { LocationPinData, MapData } from "./types.js";
import { dataUrl } from "./base.js";
import { track } from "./analytics.js";

/** How many roles the board shows before signup. */
const PREVIEW_ROWS = 10;

export default function App() {
  const route = useRoute();
  const [mapData, setMapData] = useState<MapData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selectedPin, setSelectedPin] = useState<LocationPinData | null>(null);
  const [remotePanelOpen, setRemotePanelOpen] = useState(false);
  const [changesPanelOpen, setChangesPanelOpen] = useState(false);
  // A fresh Set per mount: EMPTY_FILTERS.seniority is shared, and state
  // that aliases it would be a mutation bug waiting to happen.
  // Opening a shared #/jobs?... link starts with the filters it carries.
  const [filters, setFilters] = useState<RoleFilters>(() =>
    route.name === "jobs" || route.name === "map" ? filtersFromParams(route.params) : { ...EMPTY_FILTERS, seniority: new Set() },
  );
  const [linkCopied, setLinkCopied] = useState(false);
  // Which view sits under the role drawer: the one you opened it from.
  // The map stays mounted either way (MapLibre is slow to rebuild); the job
  // board just covers it.
  const [baseView, setBaseView] = useState<"map" | "jobs">(route.name === "map" ? "map" : "jobs");
  const [jobQuery, setJobQuery] = useState(() => (route.name === "jobs" ? (route.params.get("q") ?? "") : ""));
  const quizOpen = useQuizOpen();
  const [unlocked, setUnlocked] = useState(hasAccess);
  const [jobSort, setJobSort] = useState<JobSort>(() => {
    const s = route.name === "jobs" ? route.params.get("sort") : null;
    return s === "salary" || s === "company" || s === "best" ? s : "newest";
  });
  const [flyToRequest, setFlyToRequest] = useState<FlyToRequest | null>(null);
  const [crumbs, setCrumbs] = useState<{ company: string; role: string } | null>(null);
  // The pin of the role open in the drawer: the map flies to it and rings it.
  const [rolePinId, setRolePinId] = useState<string | null>(null);
  // Bumped when the agent warms a company's profile, so an open role page
  // re-reads it instead of still offering "Load company intelligence".
  const [intelRefresh, setIntelRefresh] = useState<{ slug: string; nonce: number } | null>(null);
  // How much of the map the voice dock is covering, measured by the panel.
  const [voiceInset, setVoiceInset] = useState(0);
  const [zoomRequest, setZoomRequest] = useState<ZoomRequest | null>(null);

  useEffect(() => {
    fetch(dataUrl("data/map-data.json"))
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load map data (HTTP ${res.status})`);
        return res.json();
      })
      .then((data: MapData) => setMapData(data))
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  // Pinned at mount rather than read per render: the date filters only care
  // about day granularity, and a moving `now` would invalidate the memos below
  // on every render.
  const [now] = useState(() => Date.now());

  const filteredPins = useMemo(
    () => (mapData ? filterPins(mapData.pins, filters, now, mapData.companyCategories) : []),
    [mapData, filters, now],
  );
  const filteredRemoteCompanies = useMemo(
    () => (mapData ? filterRemoteCompanies(mapData.remoteCompanies, filters, now, mapData.companyCategories) : []),
    [mapData, filters, now],
  );
  // Ranked over every open role, not the filtered set: "top 10% for Senior"
  // shouldn't change because you narrowed the map to one industry.
  const payRank = useMemo(
    () => (mapData ? buildPayRanker(mapData.pins, mapData.remoteCompanies) : null),
    [mapData],
  );
  const matchedRoles = useMemo(
    () => countRoles(filteredPins, filteredRemoteCompanies),
    [filteredPins, filteredRemoteCompanies],
  );
  // The open panel has to show the pin as filtered, not as clicked -- and
  // close itself if the filters removed every role it was listing.
  const visiblePin = useMemo(
    () => (selectedPin ? (filteredPins.find((p) => p.id === selectedPin.id) ?? null) : null),
    [filteredPins, selectedPin],
  );

  // A company link (#/jobs?co=stripe) opens that company's whole list: the
  // other filters and the search are cleared, so nothing hides its roles.
  // Other links carry the company along in their query (filtersToParams),
  // so following them keeps or drops it as the link says.
  useEffect(() => {
    if (route.name !== "jobs" && route.name !== "map") return;
    const co = filtersFromParams(route.params).company;
    setFilters((f) => {
      if (co === f.company) return f;
      if (co != null && route.name === "jobs") return { ...EMPTY_FILTERS, seniority: new Set(), company: co };
      return { ...f, company: co };
    });
    if (co != null && route.name === "jobs" && co !== filters.company) setJobQuery("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route]);

  useEffect(() => {
    if (route.name === "map") setBaseView("map");
    else if (route.name === "jobs") setBaseView("jobs");
  }, [route.name]);

  // Keep the job board's link current, so it can be bookmarked or shared
  // exactly as filtered.
  useEffect(() => {
    // Not while the landing page stands in for a locked board: the home
    // address should stay clean for visitors and search engines.
    if (route.name !== "jobs" || !unlocked) return;
    const params = new URLSearchParams();
    if (jobQuery.trim()) params.set("q", jobQuery.trim());
    filtersToParams(filters, params);
    if (jobSort !== "newest") params.set("sort", jobSort);
    replaceJobsQuery(params);
  }, [route.name, jobQuery, jobSort, filters, unlocked]);

  // Same for the map, so a filtered map ("Senior, $200k+, fintech") is a
  // link you can share too.
  useEffect(() => {
    if (route.name !== "map" || !unlocked) return;
    const params = new URLSearchParams();
    filtersToParams(filters, params);
    replaceMapQuery(params);
  }, [route, filters, unlocked]);

  const mapHash = useCallback(() => {
    const params = new URLSearchParams();
    filtersToParams(filters, params);
    const query = params.toString();
    return `#/map${query ? `?${query}` : ""}`;
  }, [filters]);

  // On a role, the public role page (src/share.ts): it previews with the
  // role's own title and opens without the sign-up gate.
  const copyLink = useCallback(() => {
    const url = route.name === "role" && crumbs ? publicRoleUrl(route.companySlug, route.roleId, crumbs.role) : window.location.href;
    const done = () => {
      setLinkCopied(true);
      window.setTimeout(() => setLinkCopied(false), 2000);
    };
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(url).then(done, () => window.prompt("Copy this link:", url));
    } else {
      window.prompt("Copy this link:", url);
    }
  }, [route, crumbs]);

  const jobsHash = useCallback(() => {
    const params = new URLSearchParams();
    if (jobQuery.trim()) params.set("q", jobQuery.trim());
    filtersToParams(filters, params);
    if (jobSort !== "newest") params.set("sort", jobSort);
    const query = params.toString();
    return `#/jobs${query ? `?${query}` : ""}`;
  }, [jobQuery, jobSort, filters]);

  // Closing a role goes back to wherever it was opened from.
  const closeRole = useCallback(() => {
    setRolePinId(null);
    setCrumbs(null);
    window.location.hash = baseView === "jobs" ? jobsHash() : mapHash();
  }, [baseView, jobsHash, mapHash]);

  /**
   * Opening a company panel closes whatever else was open, the role drawer
   * included. The drawer is 780px and the panel 360px on the same right
   * edge, so leaving both up stacks them -- and asking for one thing plainly
   * means you're done with the other.
   */
  const selectPin = useCallback(
    (pin: LocationPinData) => {
      setRemotePanelOpen(false);
      setChangesPanelOpen(false);
      if (window.location.hash.startsWith("#/company/")) closeRole();
      // A company panel belongs to the map; the job board has none.
      if (onJobsBoard()) window.location.hash = "#/map";
      setSelectedPin(pin);
    },
    [closeRole],
  );
  const flyToPin = useCallback((pin: LocationPinData) => {
    // The copilot moving the map from the job board brings the map back,
    // rather than flying a camera nobody can see.
    if (onJobsBoard()) window.location.hash = "#/map";
    setFlyToRequest({ pin, nonce: Date.now() });
  }, []);

  const onRolePage = route.name === "role";
  const onJobs = baseView === "jobs";
  const routeCompany = route.name === "role" ? route.companySlug : null;

  const onRoleLoaded = useCallback(
    (info: RoleLoadedInfo | null) => {
      setCrumbs(info ? { company: info.company, role: info.role } : null);
      if (!info || !mapData || !routeCompany) return;
      // Fly to the role's first real office (or its remote pin) on the map.
      const office = info.offices.find((o) => !o.isRemote) ?? info.offices[0];
      const pin = office
        ? mapData.pins.find((p) => p.companySlug === routeCompany && p.city === office.city && p.state === office.state)
        : undefined;
      setRolePinId(pin?.id ?? null);
      if (pin) setFlyToRequest({ pin, nonce: Date.now() });
    },
    [mapData, routeCompany],
  );

  // The drawer is min(780px, viewport - 32px) wide plus its 16px margin; the
  // map centers flights in whatever is left visible beside it.
  const drawerInset = Math.min(780, window.innerWidth - 32) + 16;
  const rightInset = onRolePage
    ? window.innerWidth > 720
      ? drawerInset
      : 0
    : visiblePin && window.innerWidth > 720
      ? 360
      : 0;

  const voice = useVoiceAgent({
    mapData,
    // The office of the role in the drawer, so the agent opens THAT panel
    // rather than the company's biggest office.
    currentPinId: onRolePage ? rolePinId : (visiblePin?.id ?? null),
    loadIntelligence: useCallback((slug: string) => setIntelRefresh({ slug, nonce: Date.now() }), []),
    filters,
    setFilters,
    selectPin,
    flyToPin,
    zoomMap: useCallback(
      (direction: "in" | "out" | "reset", steps: number) => setZoomRequest({ direction, steps, nonce: Date.now() }),
      [],
    ),
    // One teardown for "we're going somewhere else now", so a panel never
    // describes a place the map has already left.
    clearPanels: useCallback(() => {
      setSelectedPin(null);
      setRemotePanelOpen(false);
      setChangesPanelOpen(false);
      if (window.location.hash.startsWith("#/company/")) closeRole();
    }, [closeRole]),
    screen: {
      view: onRolePage ? "role" : "map",
      selectedCompany: visiblePin ? { name: visiblePin.companyName, slug: visiblePin.companySlug } : null,
      openRole:
        route.name === "role" && crumbs
          ? { id: route.roleId, title: crumbs.role, companySlug: route.companySlug }
          : null,
      visibleRoleCount: matchedRoles,
    },
  }, VOICE_ENABLED);

  // Before signup, the job board itself opens as a preview: the first
  // PREVIEW_ROWS roles, then the rest blurred behind the signup form. It has
  // to be asked for by address (#/jobs, e.g. "Preview the board"); the bare
  // home address stays the landing page.
  const previewing = !unlocked && route.name === "jobs" && /^#\/jobs/.test(window.location.hash);
  useEffect(() => {
    if (previewing) track("view_board_preview");
  }, [previewing]);
  const unlockHere = () => {
    grantAccess();
    takeReturnTo(); // they're already where they wanted to be
    setUnlocked(true);
  };

  // The landing page is a page of its own over the app, not a view inside it.
  // Until someone signs up (access.ts), every other route shows it; once
  // they're in, they go where they were headed -- a shared role link, say.
  if (route.name === "welcome" || (!unlocked && !previewing)) {
    if (!unlocked) rememberReturnTo(window.location.hash);
    return (
      <LandingPage
        data={mapData}
        error={error}
        unlocked={unlocked}
        onUnlock={() => {
          grantAccess();
          setUnlocked(true);
          const to = takeReturnTo();
          if (window.location.hash !== to) window.location.hash = to;
        }}
      />
    );
  }

  return (
    <div className="app">
      <header className="app-header">
        <a className="brand" href={jobsHash()} aria-label="Tolara Scout — back to the job board">
          <span className="brand-mark" aria-hidden="true">
            T
          </span>
          <span className="brand-name">
            TOLARA <span className="brand-accent">SCOUT</span>
          </span>
        </a>
        <span className="header-divider" aria-hidden="true" />
        {!onRolePage && (
          <nav className="view-toggle" aria-label="View">
            <a href={mapHash()} className={onJobs ? "" : "is-on"} aria-current={onJobs ? undefined : "page"}>
              Map
            </a>
            <a href={jobsHash()} className={onJobs ? "is-on" : ""} aria-current={onJobs ? "page" : undefined}>
              Jobs
            </a>
          </nav>
        )}
        {/* The eng board (phase 5): one small link, the only approved PM-site change. */}
        <a className="eng-link" href={dataUrl("eng/")} title="Tolara Scout: Engineering — the software engineering board">
          Engineering <span aria-hidden="true">↗</span>
        </a>
        {onRolePage ? (
          <nav className="breadcrumbs" aria-label="Breadcrumb">
            <a href={onJobs ? jobsHash() : mapHash()}>{onJobs ? "Jobs" : "Map"}</a>
            {crumbs && (
              <>
                <span aria-hidden="true">›</span>
                {route.name === "role" ? (
                  <a href={companyJobsHref(route.companySlug)}>{crumbs.company}</a>
                ) : (
                  <span>{crumbs.company}</span>
                )}
                <span aria-hidden="true">›</span>
                <span className="breadcrumb-current" aria-current="page">
                  {crumbs.role}
                </span>
              </>
            )}
          </nav>
        ) : (
          mapData && (
            <span className="app-stats">
              {mapData.companyCount} companies ·{" "}
              {isFiltering(filters) ? (
                <strong className="stats-filtered">
                  {matchedRoles.toLocaleString()} of {mapData.roleCount.toLocaleString()}
                </strong>
              ) : (
                mapData.roleCount.toLocaleString()
              )}{" "}
              open Product Manager roles
              {mapData.remoteCompanies.length > 0 && (
                <>
                  {" · "}
                  <button
                    className="remote-panel-toggle"
                    onClick={() => {
                      setSelectedPin(null);
                      setChangesPanelOpen(false);
                      setRemotePanelOpen(true);
                    }}
                  >
                    {filteredRemoteCompanies.reduce((sum, c) => sum + c.roleCount, 0)} more, unmapped
                  </button>
                </>
              )}
              {(mapData.changes.added > 0 || mapData.changes.closed > 0) && (
                <>
                  {" · "}
                  <button
                    className="remote-panel-toggle"
                    onClick={() => {
                      setSelectedPin(null);
                      setRemotePanelOpen(false);
                      setChangesPanelOpen(true);
                    }}
                    title={`What changed in the last ${mapData.changes.windowDays} days`}
                  >
                    +{mapData.changes.added} new · −{mapData.changes.closed} closed
                  </button>
                </>
              )}
            </span>
          )
        )}
        <button
          type="button"
          className="share-link theme-switch"
          onClick={() => setTheme(currentTheme() === "dark" ? "light" : "dark")}
          title={currentTheme() === "dark" ? "Switch to light mode" : "Switch to dark mode"}
          aria-label={currentTheme() === "dark" ? "Switch to light mode" : "Switch to dark mode"}
        >
          {currentTheme() === "dark" ? "☀️" : "🌙"}
        </button>
        <button
          type="button"
          className={`share-link${linkCopied ? " is-copied" : ""}`}
          onClick={copyLink}
          title={onRolePage ? "Copy a link to this role" : "Copy a link to this view, filters included"}
        >
          {linkCopied ? "Link copied ✓" : "🔗 Copy link"}
        </button>
      </header>

      <main className="app-main">
        {quizOpen && <MatchQuiz onSaved={() => setJobSort("best")} />}
        {error && (
          <div className="app-error">
            Couldn't load map data: {error}. Run <code>npm run export</code> first to generate{" "}
            <code>public/data/map-data.json</code>.
          </div>
        )}
        {/* The role drawer floats over the map, which stays live underneath. */}
        {mapData && (
          <MapView
            pins={filteredPins}
            onSelectPin={(pin) => {
              setRemotePanelOpen(false);
              setChangesPanelOpen(false);
              setSelectedPin(pin);
            }}
            selectedPinId={onRolePage ? rolePinId : (selectedPin?.id ?? null)}
            flyToRequest={flyToRequest}
            zoomRequest={zoomRequest}
            onCameraSettled={VOICE_ENABLED ? voice.logCamera : undefined}
            // Side panels cover the right of the map (.company-panel is 360px,
            // the role drawer wider); on a narrow screen they cover most of
            // it anyway, so there's no visible area to center in.
            rightInset={rightInset}
            bottomInset={voiceInset}
          />
        )}
        {mapData && !onJobs && (
          <CompanySearch
            pins={filteredPins}
            onSelectLocation={(pin) => {
              setRemotePanelOpen(false);
              setChangesPanelOpen(false);
              setSelectedPin(pin);
              setFlyToRequest({ pin, nonce: Date.now() });
            }}
          />
        )}
        {mapData && !onRolePage && !onJobs && (
          <FilterBar
            filters={filters}
            onChange={setFilters}
            matched={matchedRoles}
            total={mapData.roleCount}
            categories={mapData.categories ?? []}
          />
        )}
        {/* Never both at once: the drawer wins while it's open, and the
            panel comes back when it closes. */}
        <CompanyPanel pin={onRolePage || onJobs ? null : visiblePin} onClose={() => setSelectedPin(null)} payRank={payRank} />
        {mapData && onJobs && (
          <JobBoard
            pins={filteredPins}
            remoteCompanies={filteredRemoteCompanies}
            logos={mapData.logos ?? {}}
            categories={mapData.categories ?? []}
            filters={filters}
            onFiltersChange={setFilters}
            query={jobQuery}
            onQueryChange={setJobQuery}
            sort={jobSort}
            onSortChange={setJobSort}
            total={mapData.roleCount}
            payRank={payRank ?? (() => null)}
            previewLimit={previewing ? PREVIEW_ROWS : null}
            gate={
              previewing && (
                <div className="lp-theme job-gate-inner">
                  <p className="job-gate-title">
                    See all {mapData.roleCount.toLocaleString()} roles, with pay ranks, ghost flags and match scores
                  </p>
                  <SignupForm unlocked={false} onUnlock={unlockHere} />
                </div>
              )
            }
          />
        )}
        {mapData && (
          <RemotePanel
            companies={filteredRemoteCompanies}
            open={remotePanelOpen}
            onClose={() => setRemotePanelOpen(false)}
            payRank={payRank}
          />
        )}
        {mapData && (
          <ChangesPanel data={mapData} open={changesPanelOpen} onClose={() => setChangesPanelOpen(false)} />
        )}
        {/* Hidden unless VITE_ENABLE_VOICE=1 (features.ts). */}
        {VOICE_ENABLED && <VoicePanel {...voice} onHeightChange={setVoiceInset} />}
        {route.name === "role" && (
          <RolePage
            companySlug={route.companySlug}
            roleId={route.roleId}
            onLoaded={onRoleLoaded}
            onClose={closeRole}
            intelRefresh={intelRefresh}
            payRank={payRank}
          />
        )}
      </main>
    </div>
  );
}
