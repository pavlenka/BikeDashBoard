import { RouteIllustration } from "./RouteIllustration";
import { AppIcon } from "./AppIcon";
import { metricTone } from "../lib/metricTheme";
import { useMetricVisibility, hasMetricData } from "../lib/metricVisibility";
import { VisibleMetric } from "./VisibleMetric";
import { useEffect, useMemo, useState } from "react";

import type { ActivitySummary, DashboardSummary, TimeGranularity } from "../../shared/contracts";
import { api } from "../lib/api";
import { formatTrainingHours, formatDate, formatDistance, formatDuration, formatElevation, formatPeriod, formatPeriodLabel, formatSpeed, periodStartForDate } from "../lib/format";
import { MetricCard, IconBadge } from "./MetricCard";
import { RouteMap } from "./RouteMap";
import { ActivityMapFallback } from "./ActivityMapFallback";
import { RouteTitle } from "./RouteTitle";
import { PeriodChart, type PeriodChartMetric } from "./WeeklyChart";

export function Dashboard({ summary, activities, onSelect, onImport }: { summary: DashboardSummary; activities: ActivitySummary[]; onSelect: (id: string) => void; onImport: () => void }) {
  const { visible } = useMetricVisibility();
  const [granularity, setGranularity] = useState<TimeGranularity>("week");
  const [requestedChartMetric, setChartMetric] = useState<PeriodChartMetric>("distance");
  const chartMetric = requestedChartMetric === "elevation" && !visible("elevation", activities.some(item => hasMetricData(item.elevationGainM))) ? "distance" : requestedChartMetric;
  const [selectedPeriod, setSelectedPeriod] = useState<string | null>(null);
  const [chartSummary, setChartSummary] = useState(summary);
  useEffect(() => {
    if (granularity === summary.granularity) {
      setChartSummary(summary);
      return;
    }
    api<DashboardSummary>(`/api/dashboard/summary?groupBy=${granularity}`).then(setChartSummary);
  }, [granularity, summary]);
  const highlights = useMemo(() => {
    const best = [...chartSummary.series].sort((a, b) => b.distanceM - a.distanceM)[0];
    const longest = [...activities].filter((item) => !item.indoor && item.distanceM !== null).sort((a, b) => (b.distanceM ?? 0) - (a.distanceM ?? 0))[0];
    const last = chartSummary.series.at(-1);
    const previous = chartSummary.series.at(-2);
    const change = last && previous?.distanceM ? (last.distanceM - previous.distanceM) / previous.distanceM : null;
    return { best, longest, change };
  }, [activities, chartSummary.series]);
  const latest = activities[0];
  const latestMapRoutes = useMemo(() => latest?.hasRoute ? (latest.routePreviewSegments ?? [latest.routePreview]) : [], [latest]);
  const latestSpeedRoutes = useMemo(() => latest?.hasRoute ? [latest.routeSpeedPreview] : [], [latest]);
  const latestAverageSpeeds = useMemo(() => latest?.hasRoute ? [latest.averageSpeedMps] : [], [latest]);
  const historyActivities = useMemo(
    () => selectedPeriod
      ? activities.filter((activity) => periodStartForDate(activity.startAt, granularity) === selectedPeriod)
      : activities.slice(0, 8),
    [activities, granularity, selectedPeriod],
  );
  // La columna de desnivel se decide para toda la lista: las salidas de rodillo dejan la celda vacía y no descuadran la fila.
  const showListElevation = visible("elevation", historyActivities.some(activity => hasMetricData(activity.elevationGainM)));
  if (!activities.length) {
    return (
      <section className="empty-state">
        <div className="empty-route"><RouteIllustration compact /></div>
        <p className="eyebrow">Kilómetro cero</p>
        <h1>Tu cuaderno todavía está en blanco</h1>
        <p>Importa la exportación de Salud para dibujar tus primeras rutas.</p>
        <button className="button button--primary" onClick={onImport}>Importar Apple Fitness</button>
      </section>
    );
  }
  return (
    <div className="dashboard-page">
      <section className="totals-strip" aria-label="Totales del periodo">
        <MetricCard label="Distancia total" value={formatDistance(summary.distanceM)} icon="distance" featured contextInside context={summary.indoorRides > 0 ? `+ ${formatDistance(summary.indoorDistanceM)} de interior` : undefined} />
        <MetricCard label="Tiempo" value={formatDuration(summary.durationS)} icon="time" contextInside context={`${formatDuration(summary.averageDurationS)} de media por salida`} />
        <MetricCard label="Desnivel" value={formatElevation(summary.elevationGainM)} icon="elevation" hasData={activities.some(item => !item.indoor && hasMetricData(item.elevationGainM))} contextInside context={`${formatElevation(summary.averageElevationGainM)} de media por salida`} />
        <MetricCard label="Salidas" value={summary.rides} icon="rides" contextInside context={summary.indoorRides > 0 ? `+ ${summary.indoorRides} ${summary.indoorRides === 1 ? "sesión" : "sesiones"} de interior` : undefined} />
        <MetricCard label="Energía" value={Math.round(summary.energyKcal).toLocaleString("es-ES")} unit="kcal" icon="energy" hasData={activities.some(item => !item.indoor && hasMetricData(item.energyKcal))} contextInside context={`${summary.averageEnergyKcal === null ? "—" : `${Math.round(summary.averageEnergyKcal).toLocaleString("es-ES")} kcal`} de media por salida`} />
      </section>

      <section className="highlight-rail" aria-label="Destacados">
        <div><span>Mejor {granularity === "week" ? "semana" : granularity === "month" ? "mes" : "año"}</span><strong>{highlights.best ? formatDistance(highlights.best.distanceM) : "—"}</strong><small>{highlights.best ? formatPeriod(highlights.best.periodStart, granularity) : "Sin datos"}</small></div>
        <div><span>Salida más larga{highlights.longest && <button type="button" className="highlight-route-link" onClick={() => onSelect(highlights.longest!.id)}>Ver ruta <AppIcon name="arrowRight" size={16} /></button>}</span><strong>{formatDistance(highlights.longest?.distanceM)}</strong><small>{highlights.longest ? formatDate(highlights.longest.startAt, "short") : "Sin datos"}</small></div>
        <div><span>Último cambio</span><strong>{highlights.change === null ? "—" : `${highlights.change >= 0 ? "+" : ""}${Math.round(highlights.change * 100)} %`}</strong><small>frente al periodo anterior</small></div>
        <div><span>Horas de bici / semana</span><strong>{formatTrainingHours(summary.trainingTime.weeklyHours)}</strong><small>Media histórica hasta hoy · exterior + interior</small></div>
      </section>

      <section className="content-grid">
        <article className="chart-panel" data-tone={metricTone(chartMetric)}>
          <header>
            <div><p className="eyebrow">Ritmo reciente</p><h2>{chartMetric === "distance" ? "Distancia" : chartMetric === "elevation" ? "Desnivel" : "Rutas"} por periodo</h2></div>
            <div className="chart-panel__controls">
              <div><span>Ver</span><div className="segmented" aria-label="Métrica del gráfico">
                {(["distance", "elevation", "rides"] as const).filter(value => value !== "elevation" || visible("elevation", activities.some(item => hasMetricData(item.elevationGainM)))).map((value) => <button key={value} data-tone={metricTone(value)} aria-pressed={chartMetric === value} className={chartMetric === value ? "active" : ""} onClick={() => setChartMetric(value)}>{value === "distance" ? "Distancia" : value === "elevation" ? "Desnivel" : "Rutas"}</button>)}
              </div></div>
              <div><span>Agrupar</span><div className="segmented" aria-label="Agrupar resumen">
                {(["week", "month", "year"] as const).map((value) => <button key={value} aria-pressed={granularity === value} className={granularity === value ? "active" : ""} onClick={() => { setGranularity(value); setSelectedPeriod(null); }}>{value === "week" ? "Semanas" : value === "month" ? "Meses" : "Años"}</button>)}
              </div></div>
            </div>
          </header>
          <PeriodChart data={chartSummary.series} granularity={granularity} metric={chartMetric} selectedPeriod={selectedPeriod} onSelect={setSelectedPeriod} />
        </article>
        <article className="ride-list-panel">
          <header><div><p className="eyebrow">Historial</p><h2>{selectedPeriod ? formatPeriodLabel(selectedPeriod, granularity) : "Salidas recientes"}</h2></div>{selectedPeriod && <button className="ride-list-reset" onClick={() => setSelectedPeriod(null)}>Ver recientes</button>}</header>
          <ol className={showListElevation ? "ride-list" : "ride-list ride-list--no-elevation"}>
            {historyActivities.map((activity) => (
              <li key={activity.id}>
                <button onClick={() => onSelect(activity.id)}>
                  <time>{formatDate(activity.startAt, "short")}</time>
                  <span>{activity.distanceEstimated ? "≈ " : ""}{formatDistance(activity.distanceM)}</span>
                  {showListElevation && <small>{hasMetricData(activity.elevationGainM) ? formatElevation(activity.elevationGainM) : ""}</small>}
                  <i aria-hidden="true"><AppIcon name="arrowRight" /></i>
                </button>
              </li>
            ))}
          </ol>
          {selectedPeriod && historyActivities.length === 0 && <p className="ride-list-empty">No hay salidas disponibles para este periodo.</p>}
        </article>
      </section>

      <section className="ride-hero">
        <div className="ride-hero__copy">
          <p className="eyebrow">Última salida · {formatDate(latest.startAt, "short")}</p>
          <div className="hero-distance"><IconBadge icon="distance" /><h1>{formatDistance(latest.distanceM)}</h1></div>
          {latest.distanceEstimated && <p className="estimated-distance-label">Distancia estimada · rodillo · incluida en tus totales</p>}
          <RouteTitle key={latest.id} title={latest.title} summary={latest.routeSummary} />
        <div className="ride-hero__map">
          {latest.hasRoute
            ? <RouteMap showRecenter summary={{ distanceM: latest.distanceM, durationS: latest.durationS, estimated: latest.distanceEstimated }} routes={latestMapRoutes} speedRoutes={latestSpeedRoutes} averageSpeeds={latestAverageSpeeds} />
            : latest.mapFallbackLocation
              ? <ActivityMapFallback location={latest.mapFallbackLocation} compact />
              : <RouteMap showRecenter summary={{ distanceM: latest.distanceM, durationS: latest.durationS, estimated: latest.distanceEstimated }} routes={latestMapRoutes} speedRoutes={latestSpeedRoutes} averageSpeeds={latestAverageSpeeds} />}
        </div>
          <dl className="hero-metrics">
            <div data-tone={metricTone("time")}><dt className="metric-icon-label"><AppIcon name="time" />Tiempo</dt><dd>{formatDuration(latest.durationS)}</dd></div>
            <VisibleMetric metric="elevation" value={latest.elevationGainM}><div data-tone={metricTone("elevation")}><dt className="metric-icon-label"><AppIcon name="elevation" />Desnivel</dt><dd>{formatElevation(latest.elevationGainM)}</dd></div></VisibleMetric>
            <VisibleMetric metric="heartRate" value={latest.averageHeartRateBpm}><div data-tone={metricTone("heart")}><dt className="metric-icon-label"><AppIcon name="heart" />Pulso medio</dt><dd>{latest.averageHeartRateBpm ? `${Math.round(latest.averageHeartRateBpm)} ppm` : "—"}</dd></div></VisibleMetric>
            <VisibleMetric metric="speed" value={latest.maximumSpeedMps}><div data-tone={metricTone("speed")}><dt className="metric-icon-label"><AppIcon name="speed" />Velocidad máxima</dt><dd>{formatSpeed(latest.maximumSpeedMps)}</dd></div></VisibleMetric>
          </dl>
          <button className="button button--dark" onClick={() => onSelect(latest.id)}>Ver la salida</button>
        </div>
      </section>
    </div>
  );
}
