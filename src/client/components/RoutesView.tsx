import { AppIcon } from "./AppIcon";
import { api } from "../lib/api";
import { BikeOptions } from "./BikeSelect";
import type { BikeReference } from "../../shared/contracts";
import { metricTone } from "../lib/metricTheme";
import { useMetricVisibility, hasMetricData, type OptionalMetric } from "../lib/metricVisibility";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ActivitySummary, ActivityTypeFilter } from "../../shared/contracts";
import { formatDate, formatDistance, formatDuration, formatElevation, formatSpeed } from "../lib/format";
import { sortRoutes, type RouteSortDirection, type RouteSortKey } from "../lib/routeSort";
import { RouteMap } from "./RouteMap";
import { RouteTitle } from "./RouteTitle";

const columns: Array<{ key: RouteSortKey; label: string; align?: "right" }> = [
  { key: "startAt", label: "Fecha" },
  { key: "startLocation", label: "Recorrido" },
  { key: "distanceM", label: "Distancia", align: "right" },
  { key: "durationS", label: "Tiempo", align: "right" },
  { key: "elevationGainM", label: "Desnivel", align: "right" },
  { key: "averageSpeedMps", label: "Vel. media", align: "right" },
  { key: "maximumSpeedMps", label: "Vel. máxima", align: "right" },
  { key: "averageHeartRateBpm", label: "Pulso", align: "right" },
  { key: "averagePowerW", label: "Potencia", align: "right" },
];

const secondaryKeys: RouteSortKey[] = ["maximumSpeedMps", "averageHeartRateBpm", "averagePowerW"];

function metricValue(activity: ActivitySummary, key: RouteSortKey) {
  switch (key) {
    case "distanceM": return `${activity.distanceEstimated ? "≈ " : ""}${formatDistance(activity.distanceM)}`;
    case "durationS": return formatDuration(activity.durationS);
    case "elevationGainM": return formatElevation(activity.elevationGainM);
    case "averageSpeedMps": return formatSpeed(activity.averageSpeedMps);
    case "maximumSpeedMps": return formatSpeed(activity.maximumSpeedMps);
    case "averageHeartRateBpm": return formatInteger(activity.averageHeartRateBpm, "ppm");
    case "averagePowerW": return formatInteger(activity.averagePowerW, "W");
    default: return "—";
  }
}

function formatInteger(value: number | null, unit: string) {
  return value === null ? "—" : `${Math.round(value).toLocaleString("es-ES")} ${unit}`;
}

export function RoutesView({ activities: initialActivities, onSelect, bikes, bikeFilter, onBikeFilter, onSaved }: { activities: ActivitySummary[]; onSelect: (id: string, sequence?: string[]) => void; bikes: BikeReference[]; bikeFilter: string; onBikeFilter: (id: string) => void; onSaved: () => Promise<void> }) {
  const pageRef = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(true);
  const [mapOpen, setMapOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  useLayoutEffect(() => {
    const page = pageRef.current;
    if (!page) return;
    const update = () => setCompact(page.getBoundingClientRect().width < 1040);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(page);
    return () => observer.disconnect();
  }, []);
  const [activities, setActivities] = useState(initialActivities);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [selection, setSelection] = useState<string[]>([]);
  const [assignment, setAssignment] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let cancelled = false;
    setLoading(true); setLoadFailed(false); setError("");
    async function loadAll() {
      const all: ActivitySummary[] = [];
      for (let offset = 0; ; offset += 2000) {
        const page = await api<ActivitySummary[]>(`/api/activities?limit=2000&offset=${offset}`);
        if (cancelled) return;
        all.push(...page);
        if (page.length < 2000) break;
      }
      if (!cancelled) setActivities([...new Map(all.map(activity => [activity.id, activity])).values()]);
    }
    void loadAll().catch(() => { if (!cancelled) { setLoadFailed(true); setError("No se ha podido cargar todo el historial. Reintenta antes de asignar bicicletas."); } }).finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [initialActivities, retry]);
  const { visible } = useMetricVisibility();
  const [activityType, setActivityType] = useState<ActivityTypeFilter>("all");
  const filteredActivities = useMemo(() => activities.filter(activity => (activityType === "all" || (activityType === "indoor" ? activity.indoor : !activity.indoor)) && (bikeFilter === "all" || (bikeFilter === "unassigned" ? !activity.bike : activity.bike?.id === bikeFilter))), [activities, activityType, bikeFilter]);
  const metricKeys: Partial<Record<RouteSortKey, OptionalMetric>> = { elevationGainM: "elevation", averageSpeedMps: "speed", maximumSpeedMps: "speed", averageHeartRateBpm: "heartRate", averagePowerW: "power" };
  const showColumn = (key: RouteSortKey) => !metricKeys[key] || visible(metricKeys[key], filteredActivities.some(activity => hasMetricData(activity[key])));
  const visibleColumns = columns.filter(column => showColumn(column.key));
  const routed = useMemo(() => filteredActivities.filter((activity) => activity.hasRoute), [filteredActivities]);
  const [mapActivityId, setMapActivityId] = useState<string | null>(null);
  const [fitRequest, setFitRequest] = useState(0);
  const mapSectionRef = useRef<HTMLDivElement>(null);
  const mapActivity = routed.find((activity) => activity.id === mapActivityId);
  const displayedRoutes = useMemo(() => mapActivity ? [mapActivity] : routed, [mapActivity, routed]);
  function showOnMap(id: string) {
    setMapActivityId(id);
    setMapOpen(true);
    setFitRequest(request => request + 1);

  }
  useEffect(() => {
    if (!fitRequest) return;
    mapSectionRef.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" });
    mapSectionRef.current?.focus({ preventScroll: true });
  }, [fitRequest]);
  const [sortKey, setSortKey] = useState<RouteSortKey>("startAt");
  const [sortDirection, setSortDirection] = useState<RouteSortDirection>("desc");
  const effectiveSortKey = showColumn(sortKey) ? sortKey : "startAt";
  const tableColumns = visibleColumns.filter(column => !secondaryKeys.includes(column.key) || column.key === effectiveSortKey);
  const mainMetrics = tableColumns.filter(column => column.align === "right");
  const extraMetrics = visibleColumns.filter(column => secondaryKeys.includes(column.key) && column.key !== effectiveSortKey);
  const sortedRoutes = useMemo(() => sortRoutes(filteredActivities, effectiveSortKey, sortDirection), [filteredActivities, sortDirection, effectiveSortKey]);
  const mapRoutes = useMemo(() => displayedRoutes.flatMap((activity) => activity.routePreviewSegments ?? [activity.routePreview]), [displayedRoutes]);
  const speedRoutes = useMemo(() => displayedRoutes.map((activity) => activity.routeSpeedPreview), [displayedRoutes]);
  const averageSpeeds = useMemo(() => displayedRoutes.map((activity) => activity.averageSpeedMps), [displayedRoutes]);

  const selectedVisible = filteredActivities.filter(activity => selection.includes(activity.id));
  const allSelected = filteredActivities.length > 0 && selectedVisible.length === filteredActivities.length;
  async function saveAssignment() {
    setSaving(true); setError(""); setMessage("");
    try {
      await api("/api/activity-bikes", { method: "PUT", body: JSON.stringify({ activityIds: selectedVisible.map(activity => activity.id), bikeId: assignment || null }) });
      await onSaved(); setMessage(`Bicicleta actualizada en ${selectedVisible.length} salidas.`); setSelection([]);
    } catch { setError("No se ha podido completar la asignación. Se conserva tu selección para reintentar."); }
    finally { setSaving(false); }
  }

  function changeSort(nextKey: RouteSortKey) {
    if (nextKey === sortKey) {
      setSortDirection((current) => current === "asc" ? "desc" : "asc");
      return;
    }
    setSortKey(nextKey);
    setSortDirection(nextKey === "startLocation" ? "asc" : "desc");
  }

  const selectionDisabled = saving || loading || loadFailed;
  function routeCheckbox(activity: ActivitySummary) {
    return <label className="route-selection"><input type="checkbox" aria-label={`Seleccionar salida del ${formatDate(activity.startAt, "short")} ${activity.title}`} checked={selection.includes(activity.id)} disabled={selectionDisabled} onChange={event => setSelection(ids => event.target.checked ? [...ids, activity.id] : ids.filter(id => id !== activity.id))} /><span className="visually-hidden">Seleccionar salida</span></label>;
  }
  function routeIdentity(activity: ActivitySummary) {
    return <><time dateTime={activity.startAt}>{formatDate(activity.startAt, "short")}</time><span className="route-bike-name">{activity.bike?.name ?? "Sin asignar"}{activity.bike?.archived && " · Archivada"}</span></>;
  }
  function routeTitle(activity: ActivitySummary) {
    return <>{activity.indoor && <span className="route-indoor-label">Rodillo · indoor</span>}<RouteTitle title={activity.title} summary={activity.routeSummary} /></>;
  }
  function metricList(activity: ActivitySummary, metrics: typeof columns) {
    return <dl className="route-metrics">{metrics.map(column => <div key={column.key} data-tone={metricTone(column.key === "startAt" || column.key === "startLocation" ? "distance" : column.key)} data-active={column.key === effectiveSortKey || undefined}>
      <dt>{column.label}</dt><dd>{metricValue(activity, column.key)}</dd>
    </div>)}</dl>;
  }
  function moreData(activity: ActivitySummary) {
    return extraMetrics.length > 0 && <details className="route-more"><summary>Más datos</summary>{metricList(activity, extraMetrics)}</details>;
  }
  function routeActions(activity: ActivitySummary) {
    return <div className="route-entry-actions">
      <button type="button" onClick={() => onSelect(activity.id, sortedRoutes.map(route => route.id))} title="Abrir ruta" aria-label={`Abrir salida del ${formatDate(activity.startAt, "short")}`}><AppIcon name="arrowRight" /><span className={compact ? "" : "visually-hidden"}>Abrir ruta</span></button>
      <button type="button" disabled={!activity.hasRoute} onClick={() => showOnMap(activity.id)} aria-pressed={mapActivity?.id === activity.id} title={activity.hasRoute ? "Ver en mapa" : "Esta actividad no tiene recorrido GPS"} aria-label={`Mostrar en el mapa la salida del ${formatDate(activity.startAt, "short")}`}><AppIcon name="routes" /><span className={compact ? "" : "visually-hidden"}>{activity.hasRoute ? "Ver en mapa" : "Sin GPS"}</span></button>
    </div>;
  }

  return (
    <section ref={pageRef} className={`routes-page routes-page--${compact ? "compact" : "wide"}`}>
      <header className="page-heading page-heading--inline">
        <div><p className="eyebrow">Atlas personal</p><h1>Todas tus rutas</h1></div>
        <p aria-live="polite">{filteredActivities.filter(activity => !activity.indoor).length} salidas · {filteredActivities.filter(activity => activity.indoor).length} de interior · {routed.length} con GPS</p>
      </header>
      <div className="routes-filters">
        <label>Tipo de actividad<select aria-label="Tipo de actividad" disabled={saving} value={activityType} onChange={event => { setActivityType(event.target.value as ActivityTypeFilter); setMapActivityId(null); setSelection([]); }}>
          <option value="all">Todas</option><option value="outdoor">Solo exterior</option><option value="indoor">Solo interior</option>
        </select></label>
        <label>Bicicleta<select aria-label="Bicicleta" disabled={saving} value={bikeFilter} onChange={event => { onBikeFilter(event.target.value); setSelection([]); setMapActivityId(null); }}><option value="all">Todas las bicis</option><option value="unassigned">Sin asignar</option>{bikes.map(bike => <option key={bike.id} value={bike.id}>{bike.name}{bike.archived ? " · archivada" : ""}</option>)}</select></label>
        {compact && <button type="button" className="button button--quiet routes-map-toggle" aria-expanded={mapOpen} aria-controls="routes-map-panel" onClick={() => setMapOpen(open => !open)}><AppIcon name="routes" />{mapOpen ? "Ocultar mapa" : "Mostrar mapa"}</button>}
      </div>
      {loading && <p role="status">Cargando el historial completo…</p>}
      {error && <p className="notice notice--error" role="alert">{error}<button className="back-button" onClick={() => setRetry(value => value + 1)}>Reintentar</button></p>}
      {message && <p role="status">{message}</p>}
      <div id="routes-map-panel" hidden={compact && !mapOpen} ref={mapSectionRef} className="atlas-preview" tabIndex={-1} aria-label="Mapa de rutas">
        {(!compact || mapOpen) && <>
          <div className="atlas-preview__heading">
            <p aria-live="polite">{mapActivity ? `Ruta del ${formatDate(mapActivity.startAt, "short")} · ${mapActivity.title}` : routed.length ? "Rutas con GPS del filtro seleccionado" : "No hay recorridos GPS para este filtro"}</p>
            {mapActivity && <button type="button" className="back-button" onClick={() => setMapActivityId(null)}>Ver todas las rutas del filtro</button>}
            {compact && <button type="button" className="back-button" onClick={() => { setMapOpen(false); pageRef.current?.querySelector<HTMLButtonElement>(".routes-map-toggle")?.focus(); }}>Cerrar mapa</button>}
          </div>
          <div className="atlas-map"><RouteMap showRecenter summary={{ distanceM: displayedRoutes.reduce((sum, activity) => sum + (activity.distanceM ?? 0), 0), durationS: displayedRoutes.reduce((sum, activity) => sum + (activity.durationS ?? 0), 0), estimated: displayedRoutes.some(activity => activity.distanceEstimated) }} fitRequest={fitRequest} routes={mapRoutes} speedRoutes={speedRoutes} averageSpeeds={averageSpeeds} /></div>
        </>}
      </div>
      <section className="route-ledger" aria-labelledby="route-ledger-title">
        <header className="route-ledger__heading">
          <div><p className="eyebrow">Archivo de salidas</p><h2 id="route-ledger-title">Libro de ruta</h2></div>
          <button className="button button--quiet" disabled={saving} aria-pressed={selecting} onClick={() => { setSelecting(value => !value); setSelection([]); }}>{selecting ? "Cancelar selección" : "Seleccionar"}</button>
        </header>
        <div className="route-sort-toolbar">
          <label>Ordenar por<select aria-label="Ordenar por" value={effectiveSortKey} onChange={event => changeSort(event.target.value as RouteSortKey)}>{visibleColumns.map(column => <option key={column.key} value={column.key}>{column.label}</option>)}</select></label>
          <button className="button button--quiet" onClick={() => setSortDirection(direction => direction === "asc" ? "desc" : "asc")} aria-label={`Invertir orden: actualmente ${sortDirection === "desc" ? "descendente" : "ascendente"}`}><AppIcon name={sortDirection === "desc" ? "arrowDown" : "arrowUp"} />{effectiveSortKey === "startAt" ? (sortDirection === "desc" ? "Más recientes" : "Más antiguas") : effectiveSortKey === "startLocation" ? (sortDirection === "asc" ? "A a Z" : "Z a A") : (sortDirection === "desc" ? "Mayor a menor" : "Menor a mayor")}</button>
          <span className="route-result-count" role="status">{sortedRoutes.length} salidas</span>
        </div>
        {selecting && <div className="route-bike-bulk">
          <label className="route-selection"><input type="checkbox" aria-label="Seleccionar todas las salidas del filtro" checked={allSelected} disabled={selectionDisabled || !filteredActivities.length} onChange={event => setSelection(event.target.checked ? filteredActivities.map(activity => activity.id) : [])} />Todas las del filtro</label>
          <span role="status">{selectedVisible.length} seleccionadas</span>
          <label>Asignar bici<select aria-label="Asignar bici" disabled={selectionDisabled} value={assignment} onChange={event => setAssignment(event.target.value)}><BikeOptions bikes={bikes} /></select></label>
          <button className="button" disabled={selectionDisabled || !selectedVisible.length} onClick={() => void saveAssignment()}>{saving ? "Guardando…" : `Aplicar a ${selectedVisible.length} salidas`}</button>
          {selectedVisible.length > 0 && <button className="back-button" disabled={saving} onClick={() => setSelection([])}>Quitar selección</button>}
          <small>En rutas unidas también se actualizan sus tramos originales.</small>
        </div>}
        {sortedRoutes.length === 0 ? <p className="route-empty">No hay actividades para este filtro.</p> : compact ? (
          <div className="route-cards">
            {sortedRoutes.map(activity => <article className="route-card" key={activity.id} data-selected={mapActivity?.id === activity.id || undefined} aria-label={`Salida del ${formatDate(activity.startAt, "short")}`}>
              <header className="route-card__identity">{selecting && routeCheckbox(activity)}<div>{routeIdentity(activity)}</div></header>
              <div className="route-card__title" data-active={effectiveSortKey === "startLocation" || undefined}>{routeTitle(activity)}</div>
              {metricList(activity, mainMetrics)}
              {activity.distanceEstimated && <small className="route-estimate-note">≈ Distancia estimada</small>}
              {moreData(activity)}
              {routeActions(activity)}
            </article>)}
          </div>
        ) : (
          <div className="route-table-wrap" tabIndex={0} role="region" aria-label="Salidas del libro de ruta, lista desplazable">
            <table className="route-table">
              <thead><tr>
                {selecting && <th className="route-table__select" scope="col"><span className="visually-hidden">Selección</span></th>}
                {tableColumns.map(column => <th key={column.key} scope="col" data-active={effectiveSortKey === column.key || undefined} className={column.align === "right" ? "numeric" : undefined} aria-sort={effectiveSortKey === column.key ? (sortDirection === "asc" ? "ascending" : "descending") : "none"}>
                  <button type="button" onClick={() => changeSort(column.key)}>{column.label}<AppIcon name={effectiveSortKey === column.key ? (sortDirection === "asc" ? "arrowUp" : "arrowDown") : "sort"} size={16} /></button>
                </th>)}
                <th scope="col"><span className="visually-hidden">Acciones</span></th>
              </tr></thead>
              <tbody>{sortedRoutes.map(activity => <tr key={activity.id} data-selected={mapActivity?.id === activity.id || undefined}>
                {selecting && <td className="route-table__select">{routeCheckbox(activity)}</td>}
                <td className="route-table__identity" data-active={effectiveSortKey === "startAt" || undefined}>{routeIdentity(activity)}</td>
                <td className="route-table__start" data-active={effectiveSortKey === "startLocation" || undefined}>{routeTitle(activity)}{moreData(activity)}</td>
                {mainMetrics.map(column => <td key={column.key} data-active={effectiveSortKey === column.key || undefined} data-tone={metricTone(column.key === "startAt" || column.key === "startLocation" ? "distance" : column.key)} className="numeric" title={column.key === "distanceM" && activity.distanceEstimated ? "Distancia estimada" : undefined}>{metricValue(activity, column.key)}</td>)}
                <td className="route-table__entry-actions">{routeActions(activity)}</td>
              </tr>)}</tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}
