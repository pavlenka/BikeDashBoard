import { useEffect, useMemo, useRef, useState } from "react";
import type { RoutePoint, RouteTerrainResponse } from "../../shared/contracts";
import { buildRouteProfile, gradeColor, profileRange } from "../../shared/routeProfile";
import { formatDistance, formatDuration, formatElevation, formatSpeed } from "../lib/format";
import { terrainLabel } from "../lib/useRouteTerrain";
import { useMetricVisibility, hasMetricData } from "../lib/metricVisibility";

type Selection = [number, number] | null;
const number = (value: number | null, unit: string, decimals = 0) => value === null || !Number.isFinite(value) ? "Sin datos" : `${value.toLocaleString("es-ES", { maximumFractionDigits: decimals })} ${unit}`;

export function ElevationProfile({ points, onHover, onSelect, terrain, onRetry }: {
  points: RoutePoint[]; onHover: (index: number) => void; onSelect: (selection: Selection) => void;
  terrain: RouteTerrainResponse | null; onRetry: () => void;
}) {
  const profile = useMemo(() => buildRouteProfile(points), [points]);
  const { samples } = profile;
  const { visible } = useMetricVisibility();
  const [active, setActive] = useState<number | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [tab, setTab] = useState<"up" | "down">("up");
  const [choosing, setChoosing] = useState(false);
  const anchor = useRef<number | null>(null);
  const drag = useRef<{ index: number; x: number } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ width: 1000, height: 295 });
  const X = 58, RIGHT = Math.max(80, size.width - 15), TOP = 25, BOTTOM = size.height - 35;
  useEffect(() => {
    if (!svg.current) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width && entry.contentRect.height) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(svg.current);
    return () => observer.disconnect();
  }, [samples.length >= 2, visible("elevation", true)]);
  useEffect(() => {
    setActive(null); setSelection(null); setChoosing(false); anchor.current = null; drag.current = null;
    onSelect(null);
  }, [points, onSelect]);
  const extrema = useMemo(() => samples.reduce((result, p) => ({ min: Math.min(result.min, p.elevationM), max: Math.max(result.max, p.elevationM) }), { min: Infinity, max: -Infinity }), [samples]);
  const low = Math.floor(extrema.min / 100) * 100, high = Math.max(low + 100, Math.ceil(extrema.max / 100) * 100);
  const x = (distance: number) => X + distance / Math.max(1, profile.distanceM) * (RIGHT - X);
  const y = (elevation: number) => BOTTOM - (elevation - low) / (high - low) * (BOTTOM - TOP);
  const paths = useMemo(() => {
    const runs: Array<{ color: string; line: string; area: string }> = [];
    let first = 0;
    for (let i = 1; i <= samples.length; i++) {
      const prev = samples[i - 1], next = samples[i];
      if (next && next.group === prev.group && gradeColor(next.grade) === gradeColor(prev.grade)) continue;
      const start = samples[first];
      if (start) {
        const end = next?.group === prev.group ? i : i - 1;
        const line = samples.slice(first, end + 1).map((p, j) => `${j ? "L" : "M"}${x(p.distanceM).toFixed(2)},${y(p.elevationM).toFixed(2)}`).join(" ");
        runs.push({ color: gradeColor(prev.grade), line, area: `${line} L${x(samples[end].distanceM)},${BOTTOM} L${x(start.distanceM)},${BOTTOM} Z` });
      }
      first = i;
    }
    return runs;
  }, [samples, profile.distanceM, low, high, size]); // Coordinates only change with the profile.
  if (samples.length < 2 || !visible("elevation", true)) return null;
  function activate(index: number) { setActive(index); onHover(samples[index].index); }
  function select(value: Selection) {
    setSelection(value);
    onSelect(value ? [samples[Math.min(...value)].index, samples[Math.max(...value)].index] : null);
  }
  function nearest(clientX: number) {
    const bounds = svg.current!.getBoundingClientRect();
    const distance = Math.max(0, Math.min(profile.distanceM, ((clientX - bounds.left) / bounds.width * size.width - X) / (RIGHT - X) * profile.distanceM));
    let lo = 0, hi = samples.length - 1;
    while (lo < hi) { const middle = Math.floor((lo + hi) / 2); if (samples[middle].distanceM < distance) lo = middle + 1; else hi = middle; }
    return lo > 0 && Math.abs(samples[lo - 1].distanceM - distance) < Math.abs(samples[lo].distanceM - distance) ? lo - 1 : lo;
  }
  const current = active === null ? null : samples[active];
  const point = current ? points[current.index] : null;
  const metadata = current ? terrain?.spans.find(span => span.startIndex <= current.index && span.endIndex >= current.index) : null;
  const range = selection ? profileRange(profile, ...selection) : null;
  const climbs = profile.climbs.filter(climb => climb.kind === tab);
  return <section className="elevation-profile" aria-label="Perfil de elevación">
    <header className="elevation-profile__header"><div><p className="eyebrow">EL RECORRIDO, METRO A METRO</p><h2>Perfil de elevación</h2></div>
      <div className="profile-actions"><button className="button" aria-pressed={choosing} onClick={() => { setChoosing(!choosing); anchor.current = null; }}>{choosing ? "Cancelar selección" : "Elegir dos extremos"}</button>{selection && <button className="button" onClick={() => { select(null); anchor.current = null; }}>Quitar selección</button>}</div>
    </header>
    <p className="profile-hint">{choosing ? anchor.current === null ? "Toca el inicio del tramo." : "Toca el final del tramo." : "Explora el perfil o arrastra para seleccionar un tramo. Con teclado: flechas para recorrer y Mayús + flechas para seleccionar."}</p>
    <div className="profile-legend" aria-label="Pendiente de subida">{[["< 3 %", "#80b52b"], ["3–6 %", "#efbd43"], ["6–10 %", "#ff8311"], ["≥ 10 %", "#bd343b"]].map(([label, color]) => <span key={label}><i style={{ background: color }} />{label}</span>)}<span>Bajadas en verde</span></div>
    <div className="profile-plot">
      <svg ref={svg} viewBox={`0 0 ${size.width} ${size.height}`} preserveAspectRatio="none" tabIndex={0} role="slider" aria-label="Posición en el perfil de elevación" aria-valuemin={0} aria-valuemax={Math.round(profile.distanceM)} aria-valuenow={Math.round(current?.distanceM ?? 0)} aria-valuetext={current ? `${formatDistance(current.distanceM)}, altitud ${formatElevation(current.elevationM)}, pendiente ${number(current.grade, "%", 1)}` : "Inicio del perfil"}
        onKeyDown={event => {
          const index = active ?? 0;
          if (event.key === "Escape") { select(null); setChoosing(false); anchor.current = null; return; }
          if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
          event.preventDefault();
          const next = event.key === "Home" ? 0 : event.key === "End" ? samples.length - 1 : Math.max(0, Math.min(samples.length - 1, index + (event.key === "ArrowLeft" ? -1 : 1)));
          activate(next);
          if (event.shiftKey) { if (anchor.current === null) anchor.current = index; select([anchor.current, next]); } else anchor.current = null;
        }}
        onPointerDown={event => {
          if (event.button !== 0) return;
          const index = nearest(event.clientX); activate(index);
          if (choosing) {
            if (anchor.current === null) anchor.current = index;
            else { select([anchor.current, index]); anchor.current = null; setChoosing(false); }
          } else if (event.pointerType !== "touch") { drag.current = { index, x: event.clientX }; event.currentTarget.setPointerCapture(event.pointerId); }
        }}
        onPointerMove={event => { const index = nearest(event.clientX); activate(index); if (drag.current && Math.abs(event.clientX - drag.current.x) > 4) select([drag.current.index, index]); }}
        onPointerUp={event => { drag.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
        onPointerCancel={() => { drag.current = null; }}>
        {[0, 1, 2, 3, 4].map(i => { const value = low + (high - low) * i / 4; return <g key={i}><line className="profile-grid" x1={X} x2={RIGHT} y1={y(value)} y2={y(value)} /><text x={X - 12} y={y(value) + 4} textAnchor="end">{Math.round(value)} m</text></g>; })}
        {(size.width < 500 ? [0, 2, 4] : [0, 1, 2, 3, 4]).map(i => <g key={i}><line className="profile-grid" x1={x(profile.distanceM * i / 4)} x2={x(profile.distanceM * i / 4)} y1={TOP} y2={BOTTOM} /><text x={x(profile.distanceM * i / 4)} y={BOTTOM + 25} textAnchor={i === 4 ? "end" : "middle"}>{(profile.distanceM * i / 4000).toLocaleString("es-ES", { maximumFractionDigits: 1 })} km</text></g>)}
        {paths.map((path, i) => <g key={i}><path d={path.area} fill={path.color} opacity=".18" /><path d={path.line} fill="none" stroke={path.color} strokeWidth="3" vectorEffect="non-scaling-stroke" strokeLinejoin="round" /></g>)}
        {selection && samples[selection[0]] && samples[selection[1]] && <rect x={x(samples[Math.min(...selection)].distanceM)} y={TOP} width={Math.max(1, x(samples[Math.max(...selection)].distanceM) - x(samples[Math.min(...selection)].distanceM))} height={BOTTOM - TOP} className="profile-selection" />}
        {current && <g><line x1={x(current.distanceM)} x2={x(current.distanceM)} y1={TOP} y2={BOTTOM} className="profile-cursor" /><circle cx={x(current.distanceM)} cy={y(current.elevationM)} r="5" fill={gradeColor(current.grade)} stroke="var(--paper)" strokeWidth="3" /></g>}
      </svg>
    </div>
    {current && point && <div className="profile-readout" aria-live="polite">
      <strong>Después de {formatDistance(current.distanceM)}</strong><span>{profile.completeTime ? formatDuration(current.timeS) : "Tiempo sin datos"}</span>
      <dl><div><dt>Altitud</dt><dd>{formatElevation(current.elevationM)}</dd></div><div><dt>Pendiente</dt><dd style={{ color: gradeColor(current.grade) }}>≈ {number(current.grade, "%", 1)}</dd></div><div><dt>Ascenso</dt><dd>{formatElevation(current.ascentM)}</dd></div><div><dt>Descenso</dt><dd>{formatElevation(current.descentM)}</dd></div>
        {visible("speed", hasMetricData(point.speedMps)) && <div><dt>Velocidad</dt><dd>{formatSpeed(point.speedMps)}</dd></div>}
        {visible("heartRate", hasMetricData(point.heartRateBpm)) && <div><dt>Pulso</dt><dd>{number(point.heartRateBpm ?? null, "ppm")}</dd></div>}
        {visible("power", hasMetricData(point.powerW)) && <div><dt>Potencia</dt><dd>{number(point.powerW ?? null, "W")}</dd></div>}
        {visible("cadence", hasMetricData(point.cadenceRpm)) && <div><dt>Cadencia</dt><dd>{number(point.cadenceRpm ?? null, "rpm")}</dd></div>}
        <div><dt>Superficie · OSM</dt><dd>{terrainLabel(metadata?.surface, "surface")}</dd></div><div><dt>Tipo de vía · OSM</dt><dd>{terrainLabel(metadata?.highway, "highway")}{metadata?.mtbScale ? ` · MTB ${metadata.mtbScale}` : ""}</dd></div>
      </dl>
    </div>}
    {range && <div className="profile-range"><strong>Tramo seleccionado</strong><dl><div><dt>Distancia</dt><dd>{formatDistance(range.distanceM)}</dd></div><div><dt>Tiempo</dt><dd>{formatDuration(range.durationS)}</dd></div><div><dt>Velocidad media</dt><dd>{formatSpeed(range.speedMps)}</dd></div><div><dt>Ascenso</dt><dd>{formatElevation(range.ascentM)}</dd></div><div><dt>Descenso</dt><dd>{formatElevation(range.descentM)}</dd></div><div><dt>Pendiente media</dt><dd>{number(range.grade, "%", 1)}</dd></div></dl></div>}
    <dl className="profile-totals"><div><dd>{formatElevation(samples.at(-1)!.ascentM)}</dd><dt>Ascenso</dt></div><div><dd>{formatElevation(samples.at(-1)!.descentM)}</dd><dt>Descenso</dt></div><div><dd>{formatElevation(extrema.max)}</dd><dt>Punto más alto</dt></div><div><dd>{formatElevation(extrema.min)}</dd><dt>Punto más bajo</dt></div></dl>
    <p className="profile-note">Calculado sobre el perfil GPS suavizado. Las métricas originales de Apple Health se conservan.</p>
    <div className="profile-terrain-status"><span>{!terrain || terrain.status === "loading" ? "Consultando superficie y caminos…" : terrain.status === "error" ? "No se han podido completar los datos de caminos." : terrain.status === "partial" ? "Datos de caminos disponibles parcialmente." : "Caminos: OpenStreetMap · Sin datos donde faltan etiquetas o la coincidencia es dudosa."}{terrain?.retryAfter && Date.parse(terrain.retryAfter) > Date.now() ? ` Reintento disponible a las ${new Date(terrain.retryAfter).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}.` : ""}</span>{(terrain?.status === "error" || terrain?.status === "partial") && <button className="button" onClick={onRetry}>Reintentar</button>}</div>
    <section className="profile-climbs"><h3>Subidas y bajadas</h3><div className="ride-chart-switch"><button aria-pressed={tab === "up"} className={tab === "up" ? "active" : ""} onClick={() => setTab("up")}>Subidas <small>{profile.climbs.filter(c => c.kind === "up").length}</small></button><button aria-pressed={tab === "down"} className={tab === "down" ? "active" : ""} onClick={() => setTab("down")}>Bajadas <small>{profile.climbs.filter(c => c.kind === "down").length}</small></button></div>
      {climbs.length ? <div className="profile-climb-list">{climbs.map((climb, i) => <button key={climb.start} aria-pressed={selection?.[0] === climb.start && selection?.[1] === climb.end} onClick={() => { select([climb.start, climb.end]); activate(climb.start); }}><strong>#{i + 1}</strong><span><i style={{ background: gradeColor(Math.abs(climb.grade)) }} />{number(climb.grade, "%", 1)}</span><span>{tab === "up" ? "↗" : "↘"} {formatElevation(climb.elevationM)}</span><span>↔ {formatDistance(climb.distanceM)}</span><small>km {(samples[climb.start].distanceM / 1000).toLocaleString("es-ES", { maximumFractionDigits: 1 })}</small></button>)}</div> : <p className="profile-note">No hay {tab === "up" ? "subidas" : "bajadas"} sostenidas con al menos 300 m y 20 m de desnivel.</p>}
      <p className="profile-note">Numerados por orden de recorrido. Detección propia desde el 2 % de pendiente; no son categorías de dificultad.</p>
    </section>
  </section>;
}
