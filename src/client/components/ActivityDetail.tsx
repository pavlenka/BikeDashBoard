import { AppIcon } from "./AppIcon";
import { ActivityBike } from "./ActivityBike";
import type { BikeReference } from "../../shared/contracts";
import { metricTone } from "../lib/metricTheme";
import { VisibleMetric } from "./VisibleMetric";
import { IconBadge, MetricCard } from "./MetricCard";
import { splitSegments } from "../../shared/segments";
import { MergeActivityDialog, mergeError } from "./MergeActivityDialog";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { ActivityAnalysisState, ActivityDetailResponse, ActivityHeartRateZones } from "../../shared/contracts";
import { api } from "../lib/api";
import { formatDate, formatDistance, formatDuration, formatElevation, formatSpeed } from "../lib/format";
import { RideChart } from "./RideChart";
import { RouteMap } from "./RouteMap";
import { RouteTitle } from "./RouteTitle";
import { EquivalentDistanceEstimate } from "./EquivalentDistanceEstimate";
import { ActivityMapFallback } from "./ActivityMapFallback";

function metric(value: number | null, suffix: string) {
  return value === null ? "—" : `${Math.round(value).toLocaleString("es-ES")} ${suffix}`;
}

const analysisErrors: Record<string, string> = {
  ai_consent_required: "Activa el consentimiento de IA en Entrenador para analizar esta salida.",
  openai_not_configured: "El modelo del entrenador todavía no está configurado.",
  openai_output_limit: "El modelo agotó el límite de respuesta antes de terminar el informe.",
  openai_incomplete: "El servicio de IA devolvió un análisis incompleto.",
  openai_invalid_response: "El informe generado no cumple el formato esperado.",
  openai_request_failed: "No se pudo completar la conexión con el servicio de IA.",
  openai_timeout: "El análisis tardó demasiado. Puedes volver a intentarlo.",
  openai_429: "El entrenador está atendiendo demasiadas peticiones. Puedes reintentarlo en unos minutos.",
};

function zoneDuration(seconds: number) {
  if (seconds < 60) return seconds > 0 ? `${Math.round(seconds)} s` : "0 min";
  return formatDuration(seconds);
}

function HeartRateZoneBreakdown({ activityId, onConfigure }: { activityId: string; onConfigure: () => void }) {
  const [breakdown, setBreakdown] = useState<ActivityHeartRateZones | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    setBreakdown(null);
    setError(false);
    api<ActivityHeartRateZones>(`/api/activities/${activityId}/heart-rate-zones`)
      .then((result) => { if (active) setBreakdown(result); })
      .catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [activityId]);

  if (error) return <section className="activity-zones activity-zones--empty"><div><p className="eyebrow">Zonas de pulso</p><h2>No se ha podido calcular el reparto</h2><p>Los datos de la salida siguen guardados. Vuelve a abrirla para intentarlo de nuevo.</p></div></section>;
  if (!breakdown) return <section className="activity-zones activity-zones--loading" aria-label="Calculando zonas de pulso"><span /></section>;
  if (!breakdown.configured) return <section className="activity-zones activity-zones--empty">
    <div><p className="eyebrow">Zonas de pulso</p><h2>Configura tus umbrales personales</h2><p>Necesitamos tu frecuencia máxima y en reposo para calcular las cinco zonas con el mismo método de Karvonen que usa Análisis.</p></div>
    <button className="button button--primary" onClick={onConfigure}>Configurar zonas</button>
  </section>;
  if (!breakdown.hasHeartRate) return <section className="activity-zones activity-zones--empty"><div><p className="eyebrow">Zonas de pulso</p><h2>Esta salida no tiene muestras de pulso</h2><p>Cuando el reloj registre la frecuencia cardiaca, aquí verás el tiempo y la distancia recorrida en cada zona.</p></div></section>;

  return <section className="activity-zones">
    <header>
      <div><p className="eyebrow">Zonas de pulso</p><h2>Dónde se fue el esfuerzo</h2></div>
      <div className="activity-zones__coverage"><div data-tone={metricTone("time")}><span>Con pulso en zona</span><strong>{zoneDuration(breakdown.totalSeconds)}</strong></div><div data-tone={metricTone("distance")}><span>Con GPS y pulso</span><strong>{formatDistance(breakdown.totalDistanceM)}</strong></div></div>
    </header>
    <div className="activity-zones__rows">
      {breakdown.zones.map((zone) => <article className={`heart-zone-row heart-zone-row--${zone.zone}`} key={zone.zone}>
        <div className="heart-zone-row__label"><strong>Z{zone.zone}</strong><span>{zone.fromBpm}–{zone.toBpm} ppm</span></div>
        <div className="heart-zone-row__bar"><i style={{ width: `${Math.max(zone.percentage * 100, zone.seconds ? 1 : 0)}%` }} /></div>
        <dl>
          <div data-tone={metricTone("time")}><dt>Tiempo</dt><dd>{zoneDuration(zone.seconds)}</dd></div>
          <div><dt>Reparto</dt><dd>{Math.round(zone.percentage * 100)} %</dd></div>
          <div data-tone={metricTone("distance")}><dt>Distancia</dt><dd>{formatDistance(zone.distanceM)}</dd></div>
          <VisibleMetric metric="heartRate" value={metric(zone.averageHeartRateBpm, "ppm")}><div data-tone={metricTone("heart")}><dt>Pulso medio</dt><dd>{metric(zone.averageHeartRateBpm, "ppm")}</dd></div></VisibleMetric>
        </dl>
      </article>)}
    </div>
    <p className="activity-zones__note">El tiempo usa las muestras del pulsómetro. La distancia cuenta los tramos GPS que también tienen pulso, por eso puede ser menor que la distancia total.</p>
  </section>;
}

function CoachDebrief({ activityId, onRouteNamed }: { activityId: string; onRouteNamed: (title: string) => void }) {
  const [analysis, setAnalysis] = useState<ActivityAnalysisState | null>(null);
  const [loading, setLoading] = useState(true);
  const [requesting, setRequesting] = useState(false);
  const [loadError, setLoadError] = useState("");

  const load = useCallback(async () => {
    try {
      const next = await api<ActivityAnalysisState>(`/api/activities/${activityId}/analysis`);
      setAnalysis(next);
      if (next.status === "completed" && next.content?.routeMunicipalities?.length) {
        onRouteNamed(next.content.routeMunicipalities.join(" - "));
      }
      setLoadError("");
    } catch {
      setLoadError("No se ha podido consultar la lectura del entrenador.");
    } finally {
      setLoading(false);
    }
  }, [activityId, onRouteNamed]);

  useEffect(() => {
    setAnalysis(null);
    setLoading(true);
    void load();
  }, [load]);

  useEffect(() => {
    if (analysis?.status !== "queued" && analysis?.status !== "running") return;
    const timer = window.setInterval(() => void load(), 2_500);
    return () => window.clearInterval(timer);
  }, [analysis?.status, load]);

  async function requestAnalysis() {
    setRequesting(true);
    setLoadError("");
    try {
      setAnalysis(await api<ActivityAnalysisState>(`/api/activities/${activityId}/analysis`, { method: "POST", body: "{}" }));
    } catch {
      setLoadError("No se ha podido iniciar el análisis. Inténtalo de nuevo.");
    } finally {
      setRequesting(false);
    }
  }

  if (loading) return <section className="ride-debrief ride-debrief--pending"><div className="debrief-scan" /><p>Buscando la lectura del entrenador…</p></section>;
  if (loadError && !analysis) return <section className="ride-debrief ride-debrief--empty"><p>{loadError}</p><button className="button button--dark" onClick={() => void load()}>Volver a consultar</button></section>;
  if (!analysis || analysis.status === "missing") return <section className="ride-debrief ride-debrief--empty">
    <div><p className="eyebrow">Lectura del entrenador</p><h2>Esta salida todavía no tiene resumen</h2><p>El entrenador la situará dentro de tu semana, tu mes y los meses anteriores.</p></div>
    <button className="button button--primary" disabled={requesting} onClick={requestAnalysis}>{requesting ? "Encolando…" : "Analizar esta salida"}</button>
    {loadError && <p className="notice notice--error">{loadError}</p>}
  </section>;
  if (analysis.status === "queued" || analysis.status === "running") return <section className="ride-debrief ride-debrief--pending">
    <div className="debrief-scan" />
    <div><p className="eyebrow">Lectura del entrenador</p><h2>{analysis.status === "queued" ? "Salida en la mesa de análisis" : "Leyendo cada tramo"}</h2><p>La importación ya ha terminado. Puedes salir de esta pantalla; el informe seguirá preparándose en segundo plano.</p></div>
  </section>;
  if (analysis.status === "blocked") return <section className="ride-debrief ride-debrief--empty">
    <div><p className="eyebrow">Lectura del entrenador</p><h2>Análisis pendiente de permiso</h2><p>{analysisErrors[analysis.errorCode ?? ""] ?? "El entrenador no puede procesar esta salida con la configuración actual."}</p></div>
  </section>;
  if (analysis.status === "failed") return <section className="ride-debrief ride-debrief--empty">
    <div><p className="eyebrow">Lectura del entrenador</p><h2>El análisis no ha terminado</h2><p>{analysisErrors[analysis.errorCode ?? ""] ?? "Los datos siguen guardados y puedes volver a intentarlo sin importar de nuevo la salida."}</p></div>
    <button className="button button--primary" disabled={requesting} onClick={requestAnalysis}>{requesting ? "Reintentando…" : "Reintentar análisis"}</button>
  </section>;
  if (!analysis.content) return null;
  const content = analysis.content;
  return <section className="ride-debrief">
    <header className="ride-debrief__header">
      <div><p className="eyebrow">Lectura del entrenador</p><h2>{content.headline}</h2></div>
    </header>
    {analysis.stale && <div className="notice"><p>Esta lectura se generó con objetivos o preferencias anteriores.</p><button className="button button--quiet" disabled={requesting} onClick={requestAnalysis}>{requesting ? "Actualizando…" : "Actualizar con mis objetivos actuales"}</button></div>}
    <div className="ride-debrief__prose">
      <article><span>Esta salida</span><p>{content.rideSummary}</p></article>
      <article><span>En contexto</span><p>{content.recentContext}</p></article>
    </div>
    <div className="ride-debrief__next-actions">
      <header><span>Qué hacer ahora</span></header>
      <article><span>Próxima sesión</span><p>{content.nextSession}</p></article>
      <article><span>Próxima semana</span><p>{content.nextWeek}</p></article>
    </div>
    <small className="ride-debrief__meta">Generado {analysis.generatedAt ? new Date(analysis.generatedAt).toLocaleString("es-ES", { dateStyle: "medium", timeStyle: "short" }) : "recientemente"} · {analysis.model}</small>
  </section>;
}

export function ActivityDetail({ onPrevious, onNext, navigating, navigationError, bikes, onBikeSaved, activityId, activity, onBack, onDelete, onConfigure, onActivityChanged }: { onPrevious?: () => void; onNext?: () => void; navigating: boolean; navigationError: string; bikes: BikeReference[]; onBikeSaved: () => Promise<void>; activityId: string; activity: ActivityDetailResponse; onBack: () => void; onDelete: () => Promise<void>; onConfigure: () => void; onActivityChanged: (id: string) => Promise<void> }) {
  const [merging, setMerging] = useState(false);
  const [unmerging, setUnmerging] = useState(false);
  const undoingRef = useRef(false);
  const [restoredId, setRestoredId] = useState<string | null>(null);
  const [mergeFailure, setMergeFailure] = useState("");
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [profileSelection, setProfileSelection] = useState<[number, number] | null>(null);
  useEffect(() => { setProfileSelection(null); setHoverIndex(null); }, [activityId, activity.route]);
  const selectedRoutes = useMemo(() => profileSelection ? splitSegments(activity.route.slice(profileSelection[0], profileSelection[1] + 1)).map(part => part.map(p => [p.longitude, p.latitude] as [number, number])) : [], [activity.route, profileSelection]);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [displayTitle, setDisplayTitle] = useState(activity.title);
  useEffect(() => setDisplayTitle(activity.title), [activity.title]);
  const recordingTime = (value: string) => new Intl.DateTimeFormat("es-ES", { timeZone: activity.timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value));
  const onRouteNamed = useCallback((title: string) => setDisplayTitle(title), []);
  const onHover = useCallback((index: number) => setHoverIndex(index), []);
  const hovered = hoverIndex === null ? null : activity.route[hoverIndex];
  const route = useMemo(
    () => activity.route.map((point) => [point.longitude, point.latitude] as [number, number]),
    [activity.route],
  );
  const mapRoutes = useMemo(() => splitSegments(activity.route).map((part) => part.map((point) => [point.longitude, point.latitude] as [number, number])), [activity.route]);
  const speedRoutes = useMemo(() => [activity.route], [activity.route]);
  const averageSpeeds = useMemo(() => [activity.averageSpeedMps.value], [activity.averageSpeedMps.value]);
  async function confirmDelete() {
    if (!window.confirm(activity.merge ? "¿Eliminar la ruta unida y todos sus tramos originales de forma permanente? No volverán a aparecer al sincronizar." : "¿Eliminar esta salida de forma permanente? Dejará de contar en las estadísticas y no volverá a aparecer al sincronizar.")) return;
    setDeleting(true);
    setDeleteError("");
    try {
      await onDelete();
    } catch {
      setDeleteError("No se ha podido eliminar la salida. Inténtalo de nuevo.");
      setDeleting(false);
    }
  }
  async function undoMerge() {
    if (undoingRef.current) return;
    undoingRef.current = true;
    setUnmerging(true); setMergeFailure("");
    let target = restoredId;
    try {
      if (!target) {
        const result = await api<{ activityIds: string[] }>(`/api/activities/${activityId}/unmerge`, { method: "POST", body: "{}" });
        target = result.activityIds[0]; setRestoredId(target);
      }
      await onActivityChanged(target);
    } catch (error) { setMergeFailure(target ? "La unión se ha deshecho. Pulsa «Abrir originales» para actualizar la pantalla." : mergeError(error)); }
    finally { undoingRef.current = false; setUnmerging(false); }
  }
  return (
    <section className="activity-page">
      <div className="activity-actions">
        <button className="back-button" onClick={onBack}><AppIcon name="arrowLeft" size={16} /> Volver al resumen</button>
        <nav className="activity-route-navigation" aria-label="Navegar entre rutas">
          <button type="button" className="button button--quiet" aria-label="Ruta anterior" title="Ruta anterior" disabled={!onPrevious || navigating || deleting || unmerging} onClick={onPrevious}><AppIcon name="arrowLeft" /></button>
          <button type="button" className="button button--quiet" aria-label="Ruta siguiente" title="Ruta siguiente" disabled={!onNext || navigating || deleting || unmerging} onClick={onNext}><AppIcon name="arrowRight" /></button>
        </nav>
        <div className="activity-actions__edit">
        {activity.merge ? <button className="button button--quiet" disabled={deleting || unmerging} onClick={() => void undoMerge()}>{unmerging ? "Separando…" : restoredId ? "Abrir originales" : "Deshacer unión"}</button> : <button className="button button--quiet" disabled={deleting} onClick={() => setMerging(true)}>Unir con otras</button>}
        <button className="delete-activity-button" disabled={deleting || unmerging || Boolean(restoredId)} onClick={confirmDelete}>{deleting ? "Eliminando…" : "Eliminar salida"}</button></div>
      </div>
      {navigationError && <p className="notice notice--error" role="alert">{navigationError}</p>}
      {merging && <MergeActivityDialog activityId={activityId} onClose={() => setMerging(false)} onMerged={onActivityChanged} />}
      {mergeFailure && <p className="notice notice--error" role="alert">{mergeFailure}</p>}
      {activity.merge && <section className="merge-info">
        <p><strong>{activity.merge.parts.length} tramos unidos</strong> · {formatDuration(activity.merge.gapDurationS)} de pausa entre grabaciones</p>
        <details><summary>Ver tramos originales</summary><ul>{activity.merge.parts.map((part) => <li key={part.id}>{recordingTime(part.startAt)} – {recordingTime(part.endAt)} · {formatDistance(part.distanceM)} · {formatDuration(part.durationS)}</li>)}</ul></details>
        {activity.merge.reviewReason && <p className="notice notice--error" role="alert">Una corrección de los originales requiere revisar la unión. Se conserva la última versión válida. Deshaz la unión para revisar los tramos.</p>}
      </section>}
      {deleteError && <p className="notice notice--error">{deleteError}</p>}
      <header className="activity-heading">
        <div className="activity-heading__identity"><p className="eyebrow">{formatDate(activity.startAt)}</p><span className="activity-distance-label">Distancia de la salida</span><div className="hero-distance"><IconBadge icon="distance" /><h1>{formatDistance(activity.countedDistanceM)}</h1></div>{activity.distanceEstimated && <p className="estimated-distance-label">Distancia estimada · rodillo · incluida en tus totales</p>}<RouteTitle key={activityId} title={displayTitle} summary={activity.routeSummary} /></div>
        <div className="activity-heading__metrics" aria-label="Datos de la salida">
          <MetricCard label="Tiempo total" value={formatDuration(activity.durationS.value)} icon="time" />
          <VisibleMetric metric="movingTime" value={activity.movingTimeS.value}><MetricCard label="En movimiento" value={formatDuration(activity.movingTimeS.value)} icon="time" /></VisibleMetric>
          <VisibleMetric metric="elevation" value={activity.elevationGainM.value}><MetricCard label="Desnivel" value={formatElevation(activity.elevationGainM.value)} icon="elevation" /></VisibleMetric>
          <VisibleMetric metric="speed" value={activity.averageSpeedMps.value}><MetricCard label="Velocidad media" value={formatSpeed(activity.averageSpeedMps.value)} icon="speed" /></VisibleMetric>
        <MetricCard label="Pulso medio" value={metric(activity.averageHeartRateBpm.value, "ppm")} icon="heart" />
        <MetricCard label="Pulso máximo" value={metric(activity.maximumHeartRateBpm.value, "ppm")} icon="heart" />
        <MetricCard label="Potencia media" value={metric(activity.averagePowerW.value, "W")} icon="power" />
        <MetricCard label="Cadencia media" value={metric(activity.averageCadenceRpm.value, "rpm")} icon="cadence" />
        <MetricCard label="Calorías" value={metric(activity.energyKcal.value, "kcal")} icon="energy" />
        <MetricCard label="Velocidad máxima" value={formatSpeed(activity.maximumSpeedMps.value)} icon="speed" />
        <MetricCard label="Potencia máxima" value={metric(activity.maximumPowerW.value, "W")} icon="power" />
        <MetricCard label="Cadencia máxima" value={metric(activity.maximumCadenceRpm.value, "rpm")} icon="cadence" />
        </div>
      </header>
      {activity.indoor && <EquivalentDistanceEstimate key={activityId} activityId={activityId} />}
      <ActivityBike activityId={activityId} current={activity.bike} bikes={bikes} merged={Boolean(activity.merge)} onSaved={onBikeSaved} />
      <div className="activity-map-wrap">
        {route.length
          ? <RouteMap selectedRoutes={selectedRoutes} showRecenter summary={{ distanceM: activity.countedDistanceM, durationS: activity.durationS.value, estimated: activity.distanceEstimated }} routes={mapRoutes} speedRoutes={speedRoutes} averageSpeeds={averageSpeeds} activePoint={hovered ? [hovered.longitude, hovered.latitude] : null} />
          : activity.mapFallbackLocation
            ? <ActivityMapFallback location={activity.mapFallbackLocation} />
            : <div className="no-route-detail">Ruta no disponible para esta actividad</div>}
      </div>
      {route.length > 1 && <RideChart key={activityId} activityId={activityId} points={activity.route} onHover={onHover} onSelect={setProfileSelection} />}

      <VisibleMetric metric="heartRate" value={activity.averageHeartRateBpm.value ?? activity.maximumHeartRateBpm.value}><HeartRateZoneBreakdown activityId={activityId} onConfigure={onConfigure} /></VisibleMetric>
      <CoachDebrief activityId={activityId} onRouteNamed={onRouteNamed} />
      {activity.warnings.map((warning) => <p className="notice" key={warning}>{warning}</p>)}
    </section>
  );
}
