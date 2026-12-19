import { useEffect, useRef } from "react";
import maplibregl, { type GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { LocationPinData } from "../types.js";
import { BASEMAP_STYLE, CLUSTER_COLOR, CLUSTER_TEXT, LABEL_HALO, LABEL_HALO_WIDTH, LABEL_TEXT, PIN_COLOR, PIN_STROKE } from "../theme.js";

// Basemap and colors are shared with the role page's mini map -- see theme.ts.

// Fallback view (whole contiguous US) used only until real pin data loads
// and the map can fit itself to where the data actually is.
const FALLBACK_VIEW = { center: [-98.5, 39.5] as [number, number], zoom: 3.4 };

// Below this zoom, the view spans too much ground for per-pin company
// names to be legible (or numerous) enough to show; above it, labels
// fade in above each pin.
const PIN_LABEL_MIN_ZOOM = 7;

// Below this zoom, every city with more than one company's pin collapses
// into a single city bubble (see cityClustersToGeoJSON); at or above it the
// bubbles disappear and the individual pins show. This is our own grouping
// by city name, not MapLibre's `cluster: true` -- see the note on the
// "pins" source below for why that's off the table.
const CITY_CLUSTER_MAX_ZOOM = 9;

// How long clicking a city bubble takes to fly into that city. Deliberately
// slow so the move reads as "zooming into this area" rather than a jump.
// Marked `essential` below: without it MapLibre skips the animation entirely
// whenever the OS has Reduce Motion on (prefers-reduced-motion), and the
// click just teleports -- which reads as the feature being broken.
const CITY_FLY_DURATION_MS = 2500;

// Picking a location from the company search flies here: slower than the
// city-bubble zoom since it's often a cross-country trip, and deep enough
// (the export jitters same-city pins ~1.5km apart) that the chosen pin
// stands apart from its neighbors.
const SEARCH_FLY_DURATION_MS = 3000;
const SEARCH_FLY_ZOOM = 12.5;

// Same-place spellings the geocoder currently emits under different names,
// folded together so one city doesn't show up as two bubbles on top of
// each other.
const CITY_NAME_ALIASES: Record<string, string> = {
  "new york city": "new york",
};

// The classic MapLibre/Mapbox "marching ants" dash sequence: each entry is
// a line-dasharray that's slightly further along than the last, so cycling
// through them on a timer reads as a dash animating along the line rather
// than a static pattern. Half of the sequence is the dash growing from a
// point into a full dash (indices 0-6), the other half is that same dash
// sliding along the line (7-19) -- stepping through both halves in order
// gives one full, seamless loop.
const DASH_SEQUENCE: number[][] = [
  [0, 4, 3],
  [0.5, 4, 2.5],
  [1, 4, 2],
  [1.5, 4, 1.5],
  [2, 4, 1],
  [2.5, 4, 0.5],
  [3, 4, 0],
  [0, 0.3, 3, 3.7],
  [0, 0.6, 3, 3.4],
  [0, 0.9, 3, 3.1],
  [0, 1.2, 3, 2.8],
  [0, 1.5, 3, 2.5],
  [0, 1.8, 3, 2.2],
  [0, 2.1, 3, 1.9],
  [0, 2.4, 3, 1.6],
  [0, 2.7, 3, 1.3],
  [0, 3, 3, 1],
  [0, 3.3, 3, 0.7],
  [0, 3.6, 3, 0.4],
  [0, 3.9, 3, 0.1],
];
const DASH_STEP_MS = 40; // ~25fps -- smooth enough for a slow "marching" read, cheap enough to run indefinitely

// Radar pulse on the focused pin (clicked, picked in search, or open in the
// role drawer): two rings expand from the pin and fade, half a period apart,
// so there's always one on its way out -- reads as a continuous ping.
const RADAR_PERIOD_MS = 1800;
const RADAR_MIN_RADIUS = 8;
const RADAR_MAX_RADIUS = 34;
const RADAR_STEP_MS = 33; // ~30fps
const RADAR_LAYERS = ["pins-radar-a", "pins-radar-b"] as const;

// A request to fly the camera to a pin. `nonce` makes picking the same
// location twice fly again rather than being a no-op state update.
export interface FlyToRequest {
  pin: LocationPinData;
  nonce: number;
}

/** A zoom step. `nonce` makes "zoom in" twice actually zoom twice. */
export interface ZoomRequest {
  direction: "in" | "out" | "reset";
  steps: number;
  nonce: number;
}

export interface CameraState {
  zoom: number;
  center: [number, number]; // [lat, lng]
}

interface MapViewProps {
  pins: LocationPinData[];
  onSelectPin: (pin: LocationPinData) => void;
  selectedPinId: string | null;
  flyToRequest: FlyToRequest | null;
  zoomRequest: ZoomRequest | null;
  // Pixels on the right covered by a side panel. Both flights center on the
  // map area still visible beside it. Passed on every flight (never left
  // implicit) because MapLibre keeps the last flight's padding around.
  rightInset: number;
  /**
   * Pixels along the bottom covered by the voice dock. Zoomed into a city,
   * the dock sits right over the pins it was asked to show, so flights
   * centre on the strip still visible above it rather than behind it.
   */
  bottomInset: number;
  /**
   * Frame every pin once data loads (the PM board's behavior: its pins
   * span the US basin tightly enough that the framing reads as "the US").
   * The eng board's pins reach Anchorage as well as Honolulu and San Juan,
   * so auto-framing pulls the camera past where MapLibre's horizontal
   * world-wrap shows Europe in the wrapped left pane — the eng app passes
   * false and opens on FALLBACK_VIEW (the contiguous US) instead.
   */
  autoFitBounds?: boolean;
  /** Where the camera came to rest after each move -- read by the copilot's debug log. */
  onCameraSettled?: (camera: CameraState) => void;
}

function cityKey(pin: LocationPinData): string {
  const city = (pin.city ?? "").trim().toLowerCase();
  return `${CITY_NAME_ALIASES[city] ?? city}|${(pin.state ?? "").trim().toLowerCase()}`;
}

/** Pins grouped by cityKey, keeping only cities with 2+ pins -- a lone company's city just shows its pin. */
function groupPinsByCity(pins: LocationPinData[]): Map<string, LocationPinData[]> {
  const groups = new Map<string, LocationPinData[]>();
  for (const pin of pins) {
    const key = cityKey(pin);
    const list = groups.get(key) ?? [];
    list.push(pin);
    groups.set(key, list);
  }
  for (const [key, list] of groups) {
    if (list.length < 2) groups.delete(key);
  }
  return groups;
}

function pinsToGeoJSON(pins: LocationPinData[]): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const clustered = groupPinsByCity(pins);
  return {
    type: "FeatureCollection",
    features: pins.map((p) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [p.longitude, p.latitude] },
      properties: { id: p.id, name: p.companyName, roleCount: p.roleCount, inCluster: clustered.has(cityKey(p)) },
    })),
  };
}

/**
 * One bubble per city with 2+ companies, placed at the average of that
 * city's pins (they're all within the export's ~1.5km jitter ring of the
 * city's geocoded point anyway). Labeled with the first pin's own spelling
 * of the city, which after CITY_NAME_ALIASES is the same place for all.
 */
function cityClustersToGeoJSON(pins: LocationPinData[]): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const features: GeoJSON.Feature<GeoJSON.Point>[] = [];
  for (const [key, cityPins] of groupPinsByCity(pins)) {
    const lng = cityPins.reduce((sum, p) => sum + p.longitude, 0) / cityPins.length;
    const lat = cityPins.reduce((sum, p) => sum + p.latitude, 0) / cityPins.length;
    const { city, state } = cityPins[0];
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [lng, lat] },
      properties: {
        key,
        label: state ? `${city}, ${state}` : String(city),
        companyCount: cityPins.length,
        roleCount: cityPins.reduce((sum, p) => sum + p.roleCount, 0),
      },
    });
  }
  return { type: "FeatureCollection", features };
}

// Filter for the per-pin layers: below CITY_CLUSTER_MAX_ZOOM, only pins
// whose city ISN'T drawn as a bubble; from there up, every pin.
const PIN_VISIBILITY_FILTER: maplibregl.FilterSpecification = [
  "step",
  ["zoom"],
  ["==", ["get", "inCluster"], false],
  CITY_CLUSTER_MAX_ZOOM,
  true,
];

const EMPTY_LINES: GeoJSON.FeatureCollection<GeoJSON.LineString> = { type: "FeatureCollection", features: [] };

/**
 * One line per OTHER office of the same company, radiating out from
 * `originId`'s pin -- not a fully-connected mesh between every pair, which
 * would double-draw edges and get messy past 3 offices. A company with
 * only one pin (no other office to connect to) produces no lines.
 */
function officeLinksFromPin(
  allPins: LocationPinData[],
  originId: string,
): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  const origin = allPins.find((p) => p.id === originId);
  if (!origin) return EMPTY_LINES;
  const siblings = allPins.filter((p) => p.companyId === origin.companyId && p.id !== origin.id);
  if (siblings.length === 0) return EMPTY_LINES;

  return {
    type: "FeatureCollection",
    features: siblings.map((s) => ({
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [origin.longitude, origin.latitude],
          [s.longitude, s.latitude],
        ],
      },
      properties: {},
    })),
  };
}

export default function MapView({
  pins,
  onSelectPin,
  selectedPinId,
  flyToRequest,
  zoomRequest,
  rightInset,
  bottomInset,
  autoFitBounds = true,
  onCameraSettled,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  // The moveend handler is registered once; it reads the latest callback here.
  const onCameraSettledRef = useRef(onCameraSettled);
  onCameraSettledRef.current = onCameraSettled;
  // Kept alongside the map instance so click/hover handlers (registered
  // once, when the map loads) can look up the current pin list without
  // re-registering every time `pins` changes identity.
  const pinsByIdRef = useRef<Map<string, LocationPinData>>(new Map());
  const hoverPopupRef = useRef<maplibregl.Popup | null>(null);
  // Only auto-fit the view to the data once, the first time real pins
  // arrive — otherwise every re-render (e.g. after a click) would yank
  // the view back to "fit everything."
  const hasFitBoundsRef = useRef(false);
  // Drives the marching-ants animation on the office-links layer. Only
  // running while a multi-office company is actually hovered (started in
  // mouseenter, cancelled in mouseleave below) rather than continuously --
  // no point animating an invisible, empty-data layer.
  const dashAnimFrameRef = useRef<number | null>(null);
  const radarFrameRef = useRef<number | null>(null);
  // The once-only auto-fit reads this ref so a prop change doesn't rebind
  // the load handler; the eng app sets it false and opens on the US
  // fallback view instead (see MapViewProps.autoFitBounds).
  const autoFitBoundsRef = useRef(autoFitBounds);
  autoFitBoundsRef.current = autoFitBounds;

  useEffect(() => {
    pinsByIdRef.current = new Map(pins.map((p) => [p.id, p]));
  }, [pins]);
  // Read by the map's "load" handler, in case a pin is already selected
  // before the style finishes loading.
  const selectedPinIdRef = useRef<string | null>(selectedPinId);
  selectedPinIdRef.current = selectedPinId;
  // Set once the map's "load" event has fired. map.isStyleLoaded() isn't a
  // substitute: it goes false again whenever tiles are still streaming in
  // (i.e. most of the time right after any interaction), and falling back
  // to map.once("load") then waits for an event that already happened.
  const mapLoadedRef = useRef(false);
  // Read by the city-bubble click handler, registered once on load.
  const rightInsetRef = useRef(rightInset);
  rightInsetRef.current = rightInset;
  const bottomInsetRef = useRef(bottomInset);
  bottomInsetRef.current = bottomInset;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: BASEMAP_STYLE,
      center: FALLBACK_VIEW.center,
      zoom: FALLBACK_VIEW.zoom,
      minZoom: 2,
      maxZoom: 14,
    });
    mapRef.current = map;
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    map.on("moveend", () => {
      targetZoomRef.current = null;
      const c = map.getCenter();
      onCameraSettledRef.current?.({ zoom: +map.getZoom().toFixed(2), center: [+c.lat.toFixed(4), +c.lng.toFixed(4)] });
    });

    hoverPopupRef.current = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      offset: 12,
      className: "pin-tooltip",
    });

    map.on("load", () => {
      mapLoadedRef.current = true;
      // NOTE: this source is deliberately NOT clustered (cluster: true).
      // Enabling clustering here reliably breaks rendering entirely — not
      // just the clustered layer, but the basemap's own vector tiles too
      // (maplibre-gl shares one worker pool between GeoJSON and vector-tile
      // parsing, and something about clustering this source wedges it).
      // Confirmed with the exact same result in `vite dev`, a real
      // `vite build` + `vite preview`, and multiple clusterMaxZoom/Radius
      // values — so this isn't a dev-only quirk to work around later, it's
      // a hard incompatibility to avoid. Individual pins (with the jitter
      // spread for same-city companies) plus fitBounds on load are what
      // keep the initial view legible without algorithmic clustering.
      const initialPins = [...pinsByIdRef.current.values()];
      map.addSource("pins", { type: "geojson", data: pinsToGeoJSON(initialPins) });
      map.addSource("city-clusters", { type: "geojson", data: cityClustersToGeoJSON(initialPins) });

      // Connector lines between a hovered pin and its company's OTHER
      // offices -- empty until a multi-office company is hovered (see the
      // mouseenter/mouseleave handlers below). Added, and drawn, before
      // "pins-layer" so the lines sit under the pin circles instead of
      // covering them.
      map.addSource("office-links", { type: "geojson", data: EMPTY_LINES });
      map.addLayer({
        id: "office-links-layer",
        type: "line",
        source: "office-links",
        layout: { "line-cap": "round" },
        paint: {
          "line-color": PIN_COLOR,
          "line-width": 2,
          "line-opacity": 0.75,
          "line-dasharray": DASH_SEQUENCE[0],
        },
      });

      // Radar pulse rings (animated in the selectedPinId effect below), then
      // a steady highlight ring, all under the pins so the pin stays on top.
      for (const id of RADAR_LAYERS) {
        map.addLayer({
          id,
          type: "circle",
          source: "pins",
          filter: ["==", ["get", "id"], selectedPinIdRef.current ?? ""],
          paint: {
            "circle-radius": RADAR_MIN_RADIUS,
            "circle-opacity": 0,
            "circle-stroke-width": 2,
            "circle-stroke-color": PIN_COLOR,
            "circle-stroke-opacity": 0,
          },
        });
      }
      map.addLayer({
        id: "pins-selected",
        type: "circle",
        source: "pins",
        filter: ["==", ["get", "id"], selectedPinIdRef.current ?? ""],
        paint: {
          "circle-radius": 14,
          "circle-color": PIN_COLOR,
          "circle-opacity": 0.2,
          "circle-stroke-width": 2,
          "circle-stroke-color": PIN_COLOR,
        },
      });

      map.addLayer({
        id: "pins-layer",
        type: "circle",
        source: "pins",
        filter: PIN_VISIBILITY_FILTER,
        paint: {
          "circle-color": PIN_COLOR,
          "circle-radius": 7,
          "circle-stroke-width": 2.5,
          "circle-stroke-color": PIN_STROKE,
        },
      });

      // Company-name labels. Hidden below PIN_LABEL_MIN_ZOOM (the initial
      // fitted view is well below this) so the map isn't a wall of text
      // at the zoomed-out overview; once you zoom in past a city/region,
      // names appear above each pin. text-allow-overlap is left false so
      // MapLibre's own collision detection hides labels that would
      // overlap rather than piling them on top of each other — zooming
      // in further naturally reveals the ones that got hidden.
      map.addLayer({
        id: "pins-labels",
        type: "symbol",
        source: "pins",
        minzoom: PIN_LABEL_MIN_ZOOM,
        filter: PIN_VISIBILITY_FILTER,
        layout: {
          "text-field": ["get", "name"],
          "text-font": ["Noto Sans Regular"],
          "text-size": 12,
          "text-anchor": "top",
          "text-offset": [0, 0.9],
          "text-allow-overlap": false,
          "text-optional": true,
        },
        paint: {
          "text-color": LABEL_TEXT,
          "text-halo-color": LABEL_HALO,
          "text-halo-width": LABEL_HALO_WIDTH,
        },
      });

      // City bubbles, drawn above the pins. Sized by how many PM roles the
      // city has; larger cities sort on top where bubbles overlap (e.g. the
      // Bay Area at the national view).
      map.addLayer({
        id: "city-clusters-layer",
        type: "circle",
        source: "city-clusters",
        maxzoom: CITY_CLUSTER_MAX_ZOOM,
        layout: { "circle-sort-key": ["get", "roleCount"] },
        paint: {
          "circle-color": CLUSTER_COLOR,
          "circle-opacity": 0.95,
          "circle-radius": ["step", ["get", "roleCount"], 13, 10, 16, 40, 20, 150, 25],
          "circle-stroke-width": 2,
          "circle-stroke-color": PIN_STROKE,
        },
      });
      map.addLayer({
        id: "city-clusters-count",
        type: "symbol",
        source: "city-clusters",
        maxzoom: CITY_CLUSTER_MAX_ZOOM,
        layout: {
          "text-field": ["to-string", ["get", "companyCount"]],
          "text-font": ["Noto Sans Regular"],
          "text-size": 12,
          // Where neighboring cities' bubbles overlap (Bay Area, Seattle/
          // Bellevue), let collision detection keep only the biggest city's
          // number instead of printing several on top of each other. Lower
          // sort keys are placed first, so negate roleCount.
          "symbol-sort-key": ["-", 0, ["get", "roleCount"]],
        },
        paint: { "text-color": CLUSTER_TEXT },
      });
      // City names under the bubbles; collision detection drops the ones
      // that would overlap at the national view, same as the pin labels.
      map.addLayer({
        id: "city-clusters-labels",
        type: "symbol",
        source: "city-clusters",
        maxzoom: CITY_CLUSTER_MAX_ZOOM,
        layout: {
          "text-field": ["get", "label"],
          "text-font": ["Noto Sans Regular"],
          "text-size": 11,
          "text-anchor": "top",
          "text-offset": [0, 1.9],
          "text-optional": true,
          "symbol-sort-key": ["-", 0, ["get", "roleCount"]],
        },
        paint: {
          "text-color": LABEL_TEXT,
          "text-halo-color": LABEL_HALO,
          "text-halo-width": LABEL_HALO_WIDTH,
        },
      });

      map.on("click", "city-clusters-layer", (e) => {
        const key = e.features?.[0]?.properties?.key;
        if (key == null) return;
        const cityPins = [...pinsByIdRef.current.values()].filter((p) => cityKey(p) === key);
        if (cityPins.length === 0) return;
        const bounds = new maplibregl.LngLatBounds();
        for (const p of cityPins) bounds.extend([p.longitude, p.latitude]);
        const padding = { top: 80, bottom: 80 + bottomInsetRef.current, left: 80, right: 80 + rightInsetRef.current };
        const camera = map.cameraForBounds(bounds, { padding, maxZoom: 13 });
        hoverPopupRef.current?.remove();
        map.flyTo({
          padding: { top: 0, bottom: bottomInsetRef.current, left: 0, right: rightInsetRef.current },
          // The bounds' own center, not camera.center: cameraForBounds
          // already shifts its center for the asymmetric padding, and
          // flyTo's padding would shift it a second time.
          center: bounds.getCenter(),
          // Always land past CITY_CLUSTER_MAX_ZOOM, so the bubble actually
          // opens up into its pins instead of reappearing at the same spot.
          zoom: (targetZoomRef.current = Math.max(camera?.zoom ?? 0, CITY_CLUSTER_MAX_ZOOM + 1)),
          duration: CITY_FLY_DURATION_MS,
          essential: true,
        });
      });
      map.on("mouseenter", "city-clusters-layer", (e) => {
        map.getCanvas().style.cursor = "pointer";
        const feature = e.features?.[0];
        if (!feature) return;
        const coords = (feature.geometry as GeoJSON.Point).coordinates as [number, number];
        const label = String(feature.properties?.label ?? "");
        const companyCount = Number(feature.properties?.companyCount ?? 0);
        const roleCount = Number(feature.properties?.roleCount ?? 0);
        hoverPopupRef.current
          ?.setLngLat(coords)
          .setHTML(
            `<strong>${escapeHtml(label)}</strong><br/>${companyCount} companies · ${roleCount} open PM role${roleCount === 1 ? "" : "s"}<br/><span class="pin-tooltip-hint">Click to zoom in</span>`,
          )
          .addTo(map);
      });
      map.on("mouseleave", "city-clusters-layer", () => {
        map.getCanvas().style.cursor = "";
        hoverPopupRef.current?.remove();
      });

      // A lone-company city's pin can sit underneath a neighboring city's
      // bubble (e.g. Berkeley under San Francisco at the national view).
      // The bubble is drawn on top, so it owns the click/hover there --
      // otherwise one click both flies into the city AND opens that pin's
      // company panel.
      const isUnderCityBubble = (point: maplibregl.PointLike) =>
        map.queryRenderedFeatures(point, { layers: ["city-clusters-layer"] }).length > 0;

      map.on("click", "pins-layer", (e) => {
        if (isUnderCityBubble(e.point)) return;
        const feature = e.features?.[0];
        const id = feature?.properties?.id;
        if (id == null) return;
        const pin = pinsByIdRef.current.get(id);
        if (pin) onSelectPin(pin);
      });

      map.on("mouseenter", "pins-layer", (e) => {
        if (isUnderCityBubble(e.point)) return;
        map.getCanvas().style.cursor = "pointer";
        const feature = e.features?.[0];
        if (!feature) return;
        const coords = (feature.geometry as GeoJSON.Point).coordinates as [number, number];
        const name = String(feature.properties?.name ?? "");
        const roleCount = Number(feature.properties?.roleCount ?? 0);
        const label = `${roleCount} open PM role${roleCount === 1 ? "" : "s"}`;
        hoverPopupRef.current
          ?.setLngLat(coords)
          .setHTML(`<strong>${escapeHtml(name)}</strong><br/>${label}`)
          .addTo(map);

        const id = feature.properties?.id;
        if (id == null) return;
        const linksSource = map.getSource("office-links") as GeoJSONSource | undefined;
        const links = officeLinksFromPin([...pinsByIdRef.current.values()], String(id));
        linksSource?.setData(links);
        if (links.features.length > 0) startDashAnimation(map);
      });
      map.on("mouseleave", "pins-layer", (e) => {
        // Still over a city bubble: leave its cursor and tooltip alone.
        if (!isUnderCityBubble(e.point)) {
          map.getCanvas().style.cursor = "";
          hoverPopupRef.current?.remove();
        }
        stopDashAnimation();
        (map.getSource("office-links") as GeoJSONSource | undefined)?.setData(EMPTY_LINES);
      });

      function startDashAnimation(mapInstance: maplibregl.Map) {
        if (dashAnimFrameRef.current != null) return; // already running
        let step = 0;
        let lastTick = 0;
        const tick = (now: number) => {
          if (now - lastTick >= DASH_STEP_MS) {
            lastTick = now;
            step = (step + 1) % DASH_SEQUENCE.length;
            mapInstance.setPaintProperty("office-links-layer", "line-dasharray", DASH_SEQUENCE[step]);
          }
          dashAnimFrameRef.current = requestAnimationFrame(tick);
        };
        dashAnimFrameRef.current = requestAnimationFrame(tick);
      }
      function stopDashAnimation() {
        if (dashAnimFrameRef.current != null) {
          cancelAnimationFrame(dashAnimFrameRef.current);
          dashAnimFrameRef.current = null;
        }
      }
    });

    return () => {
      if (dashAnimFrameRef.current != null) {
        cancelAnimationFrame(dashAnimFrameRef.current);
        dashAnimFrameRef.current = null;
      }
      if (radarFrameRef.current != null) {
        cancelAnimationFrame(radarFrameRef.current);
        radarFrameRef.current = null;
      }
      hoverPopupRef.current?.remove();
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the map's data source in sync whenever the pin list changes after
  // the map has already loaded (e.g. once the fetch resolves), and fit the
  // view to the real data the first time non-empty pins show up.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const applyData = () => {
      const source = map.getSource("pins") as GeoJSONSource | undefined;
      if (source) source.setData(pinsToGeoJSON(pins));
      const clusterSource = map.getSource("city-clusters") as GeoJSONSource | undefined;
      if (clusterSource) clusterSource.setData(cityClustersToGeoJSON(pins));

      if (!hasFitBoundsRef.current && pins.length > 0 && autoFitBoundsRef.current) {
        hasFitBoundsRef.current = true;
        const bounds = new maplibregl.LngLatBounds();
        for (const p of pins) bounds.extend([p.longitude, p.latitude]);
        map.fitBounds(bounds, {
          padding: { top: 60, bottom: 60 + bottomInsetRef.current, left: 60, right: 60 + rightInsetRef.current },
          maxZoom: 6,
          duration: 0,
        });
      }
    };

    if (mapLoadedRef.current) applyData();
    else map.once("load", applyData);
  }, [pins]);

  // Zooming keeps the current centre -- "zoom in" means closer to what I'm
  // looking at, not somewhere else. Clamped to the map's own min/max so a
  // request for four steps at the limit isn't silently ignored.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !zoomRequest || !mapLoadedRef.current) return;
    // "All the way out" is about nine levels from a city, well past the
    // step cap, so it's its own move: frame every pin rather than counting
    // levels down.
    if (zoomRequest.direction === "reset") {
      const bounds = new maplibregl.LngLatBounds();
      for (const p of pinsByIdRef.current.values()) bounds.extend([p.longitude, p.latitude]);
      targetZoomRef.current = null;
      if (pinsByIdRef.current.size > 0) {
        map.fitBounds(bounds, {
          padding: { top: 60, bottom: 60 + bottomInsetRef.current, left: 60, right: 60 + rightInsetRef.current },
          maxZoom: 6,
          duration: 900,
          essential: true,
        });
      } else {
        map.easeTo({ center: FALLBACK_VIEW.center, zoom: FALLBACK_VIEW.zoom, duration: 900, essential: true });
      }
      return;
    }

    const delta = zoomRequest.direction === "out" ? -zoomRequest.steps : zoomRequest.steps;
    // Base the step on the flight's destination when one is in progress.
    const from = targetZoomRef.current ?? map.getZoom();
    const target = Math.min(map.getMaxZoom(), Math.max(map.getMinZoom(), from + delta));
    targetZoomRef.current = target;
    map.easeTo({
      zoom: target,
      duration: 600,
      essential: true,
      padding: { top: 0, bottom: bottomInsetRef.current, left: 0, right: rightInsetRef.current },
    });
  }, [zoomRequest]);

  // Opening or closing the dock changes how much map is visible; nudge the
  // camera by the difference so whatever was centred stays centred.
  /**
   * Where the camera is HEADING, not where it is.
   *
   * Flights take three seconds. A "zoom in on New York" that flies and then
   * zooms would read map.getZoom() mid-animation and add its step to a
   * half-finished number, landing short -- which is exactly what "it only
   * went halfway" was. Tracking the destination makes the two compose.
   */
  const targetZoomRef = useRef<number | null>(null);

  const previousBottomInset = useRef(bottomInset);
  useEffect(() => {
    const map = mapRef.current;
    const delta = bottomInset - previousBottomInset.current;
    previousBottomInset.current = bottomInset;
    if (!map || !mapLoadedRef.current || delta === 0) return;
    // panBy cancels any camera move in progress. The dock grows the moment
    // the agent's reply lands -- mid-flight, every time -- so panning
    // straight away stopped "take me to Atlanta" a third of the way there
    // and swallowed zooms whole. Mid-move, wait for the camera to arrive.
    const nudge = () => map.panBy([0, delta / 2], { duration: 220, essential: true });
    if (map.isMoving()) map.once("moveend", nudge);
    else nudge();
  }, [bottomInset]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const stopRadar = () => {
      if (radarFrameRef.current != null) cancelAnimationFrame(radarFrameRef.current);
      radarFrameRef.current = null;
    };
    const apply = () => {
      const filter: maplibregl.FilterSpecification = ["==", ["get", "id"], selectedPinId ?? ""];
      map.setFilter("pins-selected", filter);
      for (const id of RADAR_LAYERS) map.setFilter(id, filter);
      stopRadar();
      if (!selectedPinId) return;
      let last = 0;
      const tick = (now: number) => {
        if (now - last >= RADAR_STEP_MS) {
          last = now;
          RADAR_LAYERS.forEach((id, i) => {
            const phase = ((now / RADAR_PERIOD_MS) + i / RADAR_LAYERS.length) % 1;
            map.setPaintProperty(id, "circle-radius", RADAR_MIN_RADIUS + phase * (RADAR_MAX_RADIUS - RADAR_MIN_RADIUS));
            map.setPaintProperty(id, "circle-stroke-opacity", 0.85 * (1 - phase));
          });
        }
        radarFrameRef.current = requestAnimationFrame(tick);
      };
      radarFrameRef.current = requestAnimationFrame(tick);
    };
    if (mapLoadedRef.current) apply();
    else map.once("load", apply);
    return stopRadar;
  }, [selectedPinId]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !flyToRequest) return;
    const { pin } = flyToRequest;
    const fly = () => {
      hoverPopupRef.current?.remove();
      const flightZoom = Math.max(targetZoomRef.current ?? map.getZoom(), SEARCH_FLY_ZOOM);
      targetZoomRef.current = flightZoom;
      map.flyTo({
        center: [pin.longitude, pin.latitude],
        zoom: flightZoom,
        padding: { top: 0, bottom: bottomInset, left: 0, right: rightInset },
        duration: SEARCH_FLY_DURATION_MS,
        // Same reasoning as the city-bubble flight: without this, Reduce
        // Motion turns the requested slow pan into an instant jump.
        essential: true,
      });
    };
    if (mapLoadedRef.current) fly();
    else map.once("load", fly);
  }, [flyToRequest]);

  return <div ref={containerRef} className="map-container" />;
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
