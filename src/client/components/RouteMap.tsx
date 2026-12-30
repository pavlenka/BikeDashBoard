import { AppIcon } from "./AppIcon";
import { formatDistance, formatDuration } from "../lib/format";
import { useMetricVisibility } from "../lib/metricVisibility";
import { useAppearance } from "../lib/appearance";
import { readVisualTheme, colorWithAlpha } from "../lib/visualTheme";
import { useEffect, useMemo, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import mapWorkerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import type { FeatureCollection } from "geojson";
import type { GeoJSONSource, LngLatBoundsLike, Map, StyleSpecification } from "maplibre-gl";
import type { RouteSpeedPoint } from "../../shared/contracts";
import { buildSpeedRoutes } from "../lib/routeSpeed";

// MapLibre 6 needs an explicit worker URL when bundled with Vite.
maplibregl.setWorkerUrl(mapWorkerUrl);

interface RouteMapProps {
  routes: Array<Array<[number, number]>>;
  selectedRoutes?: Array<Array<[number, number]>>;
  fallbackPoint?: [number, number] | null;
  heatCells?: Array<{ longitude: number; latitude: number; visits: number }>;
  activePoint?: [number, number] | null;
  speedRoutes?: RouteSpeedPoint[][];
  averageSpeeds?: Array<number | null>;
  compact?: boolean;
  showRecenter?: boolean;
  fitRequest?: number;
  summary?: { distanceM: number | null; durationS: number | null; estimated?: boolean };
}

const EMPTY_HEAT_CELLS: NonNullable<RouteMapProps["heatCells"]> = [];

const EMPTY_ROUTES: Array<Array<[number, number]>> = [];
const ROUTE_BLUE = "#0875d1";
const lightStyleUrl = import.meta.env.VITE_MAP_STYLE_URL || "https://tiles.openfreemap.org/styles/liberty";
const darkStyleUrl = import.meta.env.VITE_MAP_STYLE_DARK_URL || (import.meta.env.VITE_MAP_STYLE_URL ? lightStyleUrl : "https://tiles.openfreemap.org/styles/dark");
const sourceIds = ["heat-cells", "routes", "active-point", "fallback-point", "route-directions", "route-endpoints", "selected-route"];
const layerIds = ["heat-cells", "route-line", "route-arrows", "endpoint-circles", "endpoint-labels", "selected-line", "active-point", "fallback-point"];

export function RouteMap({ routes, selectedRoutes = EMPTY_ROUTES, heatCells = EMPTY_HEAT_CELLS, activePoint, fallbackPoint, speedRoutes, averageSpeeds, compact = false, showRecenter = false, fitRequest = 0, summary }: RouteMapProps) {
  const shellRef = useRef<HTMLDivElement>(null);
  const [colorMode, setColorMode] = useState<"route" | "speed">("route");
  const [terrain3d, setTerrain3d] = useState(false);
  const [terrainAvailable, setTerrainAvailable] = useState(true);
  const [routeVisible, setRouteVisible] = useState(true);
  const terrainEnabled = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<Map | null>(null);
  const styleReady = useRef(false);
  const fitRef = useRef<(() => void) | null>(null);
  const drawRef = useRef<(() => void) | null>(null);
  const { resolved } = useAppearance();
  const styleUrl = resolved === "dark" ? darkStyleUrl : lightStyleUrl;
  const currentStyle = useRef(styleUrl);
  const { visible } = useMetricVisibility();
  const measuredSpeedData = useMemo(() => speedRoutes ? buildSpeedRoutes(speedRoutes, averageSpeeds) : null, [speedRoutes, averageSpeeds]);
  const availableSpeedData = visible("speed", Boolean(measuredSpeedData?.range)) ? measuredSpeedData : null;
  const speedData = colorMode === "speed" ? availableSpeedData : null;
  const latest = useRef({ routes, heatCells, activePoint, fallbackPoint, speedData, compact, selectedRoutes, routeVisible, dark: resolved === "dark" });
  latest.current = { routes, heatCells, activePoint, fallbackPoint, speedData, compact, selectedRoutes, routeVisible, dark: resolved === "dark" };

  useEffect(() => {
    if (!containerRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: currentStyle.current,
      center: latest.current.fallbackPoint ?? [-3.7, 40.4],
      zoom: latest.current.fallbackPoint ? 16 : 5,
      attributionControl: false,
    });
    mapRef.current = map;
    map.addControl(new maplibregl.AttributionControl({ compact: true,
      customAttribution: 'Municipios de Cataluña: <a href="https://www.icgc.cat" target="_blank" rel="noopener noreferrer">ICGC</a> · <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener noreferrer">CC BY 4.0</a>',
    }), "bottom-right");
    if (!latest.current.compact) map.addControl(new maplibregl.NavigationControl({ showCompass: true }), "top-right");
    if (!latest.current.compact) {
      map.addControl(new maplibregl.ScaleControl({ unit: "metric", maxWidth: 120 }), "bottom-left");
      map.addControl(new maplibregl.FullscreenControl({ container: shellRef.current! }), "top-right");
    }
    let userMoved = false;
    map.on("movestart", event => { if (event.originalEvent) userMoved = true; });
    function fitRoute() {
      const { routes, heatCells, compact } = latest.current;
      const coordinates = [...routes.flat(), ...heatCells.map((cell) => [cell.longitude, cell.latitude] as [number, number])];
      if (!coordinates.length) return;
      const bounds = coordinates.reduce(
        (value, coordinate) => value.extend(coordinate),
        new maplibregl.LngLatBounds(coordinates[0], coordinates[0]),
      );
      map.resize();
      map.fitBounds(bounds as LngLatBoundsLike, { padding: compact ? 28 : 48, duration: 0, maxZoom: 15, bearing: 0, pitch: 0 });
    }
    fitRef.current = fitRoute;
    let fitted = false;
    styleReady.current = false;
    function draw() {
      if (!styleReady.current) return;
      const { routes, heatCells, activePoint, fallbackPoint, speedData, compact, selectedRoutes, routeVisible } = latest.current;
      const theme = readVisualTheme();
      // Ocultar la ruta deja la vía al descubierto; el tramo seleccionado y el punto activo siguen al gráfico.
      const routeVisibility: "visible" | "none" = routeVisible ? "visible" : "none";
      for (const id of [...layerIds].reverse()) if (map.getLayer(id)) map.removeLayer(id);
      for (const id of sourceIds) if (map.getSource(id)) map.removeSource(id);
      map.addSource("heat-cells", {
        type: "geojson",
        data: {
          type: "FeatureCollection",
          features: heatCells.map((cell) => ({ type: "Feature", properties: { visits: cell.visits }, geometry: { type: "Point", coordinates: [cell.longitude, cell.latitude] } })),
        },
      });
      map.addLayer({
        id: "heat-cells",
        source: "heat-cells",
        type: "heatmap",
        maxzoom: 16,
        paint: {
          "heatmap-weight": ["interpolate", ["linear"], ["get", "visits"], 1, 0.25, 8, 1],
          "heatmap-intensity": ["interpolate", ["linear"], ["zoom"], 7, 0.7, 15, 2.2],
          "heatmap-radius": ["interpolate", ["linear"], ["zoom"], 7, 6, 15, 22],
          "heatmap-opacity": 0.8,
          "heatmap-color": ["interpolate", ["linear"], ["heatmap-density"], 0, colorWithAlpha(theme.route, 0), 0.25, colorWithAlpha(theme.route, 0.45), 0.62, theme.route, 1, theme.signal],
        },
      });
      map.addSource("routes", {
        type: "geojson",
        data: {
          type: "FeatureCollection",
          features: speedData
            ? speedData.segments.map((segment, index) => ({
                type: "Feature" as const,
                properties: { index, speedMps: segment.speedMps ?? -1 },
                geometry: { type: "LineString" as const, coordinates: segment.coordinates },
              }))
            : routes.map((coordinates, index) => ({
                type: "Feature" as const,
                properties: { index },
                geometry: { type: "LineString" as const, coordinates },
              })),
        },
      });
      // Sin borde blanco: en oscuro el azul claro del tema mantiene el contraste.
      const routeColor = theme.dark ? theme.route : ROUTE_BLUE;
      map.addLayer({
        id: "route-line",
        source: "routes",
        type: "line",
        layout: { "line-cap": "round", "line-join": "round", visibility: routeVisibility },
        paint: {
          "line-color": speedData?.range
            ? [
                "case",
                ["<", ["get", "speedMps"], 0],
                theme.route,
                [
                  "interpolate", ["linear"], ["get", "speedMps"],
                  speedData.range.low, theme.speedLow,
                  (speedData.range.low + speedData.range.high) / 2, theme.speedMid,
                  speedData.range.high, theme.speedHigh,
                ],
              ]
            : routeColor,
          // Trazo fino que deja ver la vía; opaco para que los tramos de velocidad no marquen juntas.
          "line-width": ["interpolate", ["linear"], ["zoom"], 10, compact ? 1.25 : 1.5, 14, compact ? 1.75 : 2, 17, compact ? 2.5 : 3],
          "line-opacity": 1,
        },
      });
      map.addSource("route-directions", { type: "geojson", data: { type: "FeatureCollection", features: routes.filter(r => r.length > 1).map(coordinates => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates } })) } });
      const arrowImage = theme.dark ? "route-arrow-dark" : "route-arrow-light";
      if (!map.hasImage(arrowImage)) {
        // Chevrón pequeño sin caja: marca el sentido sin tapar la vía.
        const canvas = document.createElement("canvas"); canvas.width = canvas.height = 32;
        const ctx = canvas.getContext("2d")!;
        ctx.lineCap = "round"; ctx.lineJoin = "round";
        ctx.beginPath(); ctx.moveTo(12, 8); ctx.lineTo(20, 16); ctx.lineTo(12, 24);
        ctx.strokeStyle = theme.dark ? "#142126" : "#ffffff"; ctx.lineWidth = 8; ctx.stroke();
        ctx.strokeStyle = routeColor; ctx.lineWidth = 4; ctx.stroke();
        map.addImage(arrowImage, ctx.getImageData(0, 0, 32, 32), { pixelRatio: 2 });
      }
      map.addLayer({ id: "route-arrows", type: "symbol", source: "route-directions", minzoom: 9, layout: {
        "symbol-placement": "line", "symbol-spacing": 200, "icon-image": arrowImage, "icon-size": compact ? .85 : 1,
        "icon-rotation-alignment": "map", "icon-keep-upright": false, "icon-allow-overlap": false, visibility: routeVisibility,
      } });
      const first = routes.find(r => r.length)?.[0], last = routes.findLast(r => r.length)?.at(-1);
      const near = first && last && Math.hypot((first[0] - last[0]) * Math.cos(first[1] * Math.PI / 180), first[1] - last[1]) * 111320 < 40;
      const endpoints = first && last ? near ? [{ coordinates: first, label: "A/B", color: "#52751d" }] : [{ coordinates: first, label: "A", color: "#52751d" }, { coordinates: last, label: "B", color: "#cf580a" }] : [];
      map.addSource("route-endpoints", { type: "geojson", data: { type: "FeatureCollection", features: endpoints.map(p => ({ type: "Feature", properties: { label: p.label, color: p.color }, geometry: { type: "Point", coordinates: p.coordinates } })) } });
      map.addLayer({ id: "endpoint-circles", type: "circle", source: "route-endpoints", layout: { visibility: routeVisibility }, paint: { "circle-radius": near ? 18 : 13, "circle-color": ["get", "color"], "circle-stroke-color": "#ffffff", "circle-stroke-width": 3 } });
      map.addLayer({ id: "endpoint-labels", type: "symbol", source: "route-endpoints", layout: { "text-field": ["get", "label"], "text-size": 13, "text-font": ["Noto Sans Regular"], "text-allow-overlap": true, visibility: routeVisibility }, paint: { "text-color": "#ffffff" } });
      map.addSource("selected-route", { type: "geojson", data: selectedGeometry(selectedRoutes) });
      map.addLayer({ id: "selected-line", type: "line", source: "selected-route", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#f58220", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3.5, 14, 4.5, 17, 6] } });
      map.addSource("active-point", {
        type: "geojson",
        data: {
          type: "FeatureCollection",
          features: activePoint
            ? [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: activePoint } }]
            : [],
        },
      });
      map.addLayer({
        id: "active-point",
        source: "active-point",
        type: "circle",
        paint: {
          "circle-radius": 7,
          "circle-color": theme.signal,
          "circle-stroke-color": theme.ink,
          "circle-stroke-width": 3,
        },
      });
      map.addSource("fallback-point", {
        type: "geojson",
        data: {
          type: "FeatureCollection",
          features: fallbackPoint
            ? [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: fallbackPoint } }]
            : [],
        },
      });
      map.addLayer({
        id: "fallback-point",
        source: "fallback-point",
        type: "circle",
        paint: {
          "circle-radius": 10,
          "circle-color": theme.signal,
          "circle-stroke-color": theme.ink,
          "circle-stroke-width": 3,
        },
      });

      if (!fitted) {
        fitRoute();
        fitted = true;
      }
    }
    drawRef.current = draw;
    map.on("style.load", () => {
      styleReady.current = true;
      if (!import.meta.env.VITE_MAP_STYLE_URL && !latest.current.dark) {
        for (const [id, color] of [["landcover_wood", "#b2cd7b"], ["landcover_grass", "#d2dfaa"], ["park", "#c7d99c"], ["landuse_residential", "#e9e8e3"]]) {
          if (map.getLayer(id)) map.setPaintProperty(id, "fill-color", color);
        }
      }
      if (latest.current.dark && !import.meta.env.VITE_MAP_STYLE_DARK_URL && !import.meta.env.VITE_MAP_STYLE_URL) {
        if (map.getLayer("background")) map.setPaintProperty("background", "background-color", "#18262d");
        for (const [id, color] of [["landcover_wood", "#293e33"], ["landuse_park", "#304638"], ["landuse_residential", "#253139"], ["water", "#173d50"]]) {
          if (map.getLayer(id)) map.setPaintProperty(id, "fill-color", color);
        }
        for (const layer of map.getStyle().layers) {
          if (layer.type === "symbol" && layer.layout?.["text-field"]) {
            map.setPaintProperty(layer.id, "text-color", "#c1cdd1");
            map.setPaintProperty(layer.id, "text-halo-color", "#142126");
            map.setPaintProperty(layer.id, "text-halo-width", 1.2);
          }
          if (layer.type === "line" && layer.id.startsWith("highway_")) map.setPaintProperty(layer.id, "line-color", layer.id.includes("casing") ? "#28373d" : "#697572");
        }
      }
      for (const id of ["outdoor-dem", "outdoor-shade"]) if (!map.getSource(id)) map.addSource(id, { type: "raster-dem", url: "https://tiles.mapterhorn.com/tilejson.json" });
      const before = map.getStyle().layers.find(layer => layer.type === "line" || layer.type === "symbol")?.id;
      if (!map.getLayer("outdoor-hillshade")) map.addLayer({ id: "outdoor-hillshade", type: "hillshade", source: "outdoor-shade", paint: { "hillshade-exaggeration": latest.current.dark ? .2 : .35, "hillshade-shadow-color": latest.current.dark ? "#111d20" : "#56613b", "hillshade-highlight-color": latest.current.dark ? "#667068" : "#fff9dc" } }, before);
      setTerrainAvailable(true);
      if (terrainEnabled.current) map.setTerrain({ source: "outdoor-dem", exaggeration: 1 });
      draw();
    });
    map.on("error", event => {
      const sourceId = (event as { sourceId?: string }).sourceId;
      if (sourceId === "outdoor-dem" || sourceId === "outdoor-shade") {
        terrainEnabled.current = false; setTerrain3d(false); setTerrainAvailable(false);
        map.setTerrain(null); map.setPitch(0);
        if (map.getLayer("outdoor-hillshade")) map.setLayoutProperty("outdoor-hillshade", "visibility", "none");
      }
    });
    // Container queries and late layout changes can resize the map after its first fit.
    const observer = new ResizeObserver(() => {
      map.resize();
      if (!userMoved) fitRoute();
    });
    observer.observe(containerRef.current);
    return () => {
      observer.disconnect();
      drawRef.current = null;
      fitRef.current = null;
      mapRef.current = null;
      map.remove();
    };
  }, []);

  useEffect(() => { drawRef.current?.(); }, [resolved, routes, heatCells, fallbackPoint, speedData, compact, routeVisible]);

  // Reframe changed geometry and explicit requests, including reselecting the same ride.
  useEffect(() => { fitRef.current?.(); }, [routes, heatCells, compact, fitRequest]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || currentStyle.current === styleUrl) return;
    const controller = new AbortController();
    // Load first so a failed request leaves the working map intact.
    void fetch(styleUrl, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error("Map style unavailable");
      const style = await response.json() as StyleSpecification;
      if (style.version !== 8 || !style.sources || !Array.isArray(style.layers)) throw new Error("Invalid map style");
      if (controller.signal.aborted || mapRef.current !== map) return;
      currentStyle.current = styleUrl;
      styleReady.current = false;
      map.setStyle(style, { diff: false });
    }).catch(() => { /* Preserve the last successfully loaded basemap. */ });
    return () => controller.abort();
  }, [styleUrl]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const source = map.getSource("active-point") as GeoJSONSource | undefined;
    source?.setData({ type: "FeatureCollection", features: activePoint ? [{ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: activePoint } }] : [] });
  }, [activePoint]);

  useEffect(() => {
    const source = mapRef.current?.getSource("selected-route") as GeoJSONSource | undefined;
    source?.setData(selectedGeometry(selectedRoutes));
  }, [selectedRoutes]);

  return (
    <div ref={shellRef} className={`route-map-shell ${compact ? "route-map-shell--compact" : ""}`}>
      <div className={`route-map ${compact ? "route-map--compact" : ""}`} ref={containerRef} />
      {showRecenter && routes.some(route => route.length > 0) && (
        <button type="button" className="button route-map-recenter" onClick={() => fitRef.current?.()} title="Volver a encuadrar toda la ruta">
          <AppIcon name="recenter" size={18} />
          Centrar ruta
        </button>
      )}
      {summary && routes.some(route => route.length > 0) && <div className="route-map-summary" aria-label="Distancia y tiempo de las rutas mostradas" aria-live="polite">
        <span>{summary.estimated ? "≈ " : ""}{formatDistance(summary.distanceM)}</span><span>{formatDuration(summary.durationS)}</span>
      </div>}
      {!compact && <div className="route-map-options">
        {routes.some(route => route.length > 0) && <label className="map-route-toggle" title="Mostrar u ocultar el trazo de la ruta">
          <input type="checkbox" checked={routeVisible} onChange={event => setRouteVisible(event.target.checked)} />
          Ver ruta
        </label>}
        {availableSpeedData?.range && <div className="map-color-switch" aria-label="Color de la ruta"><button aria-pressed={colorMode === "route"} onClick={() => setColorMode("route")}>Ruta</button><button aria-pressed={colorMode === "speed"} onClick={() => setColorMode("speed")}>Velocidad</button></div>}
        <button className="map-terrain-button" disabled={!terrainAvailable} aria-pressed={terrain3d} title={terrainAvailable ? "Alternar relieve en tres dimensiones" : "Relieve no disponible; mapa en 2D"} onClick={() => {
          const map = mapRef.current; if (!map || !styleReady.current) return;
          const next = !terrain3d; terrainEnabled.current = next; setTerrain3d(next);
          map.setTerrain(next ? { source: "outdoor-dem", exaggeration: 1 } : null);
          map.easeTo({ pitch: next ? 55 : 0, duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 500 });
        }}>{terrain3d ? "2D" : "3D"}</button>
      </div>}
      {speedData?.range && routeVisible && (
        <div className="speed-legend" aria-label="Escala de velocidad de la ruta">
          <span><b>Lento</b>{Math.round(speedData.range.low * 3.6)} km/h</span>
          <i aria-hidden="true" />
          <span><b>Rápido</b>{Math.round(speedData.range.high * 3.6)} km/h</span>
        </div>
      )}
    </div>
  );
}

function selectedGeometry(routes: Array<Array<[number, number]>>): FeatureCollection {
  return { type: "FeatureCollection", features: routes.filter(route => route.length > 1).map(coordinates => ({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates } })) };
}
