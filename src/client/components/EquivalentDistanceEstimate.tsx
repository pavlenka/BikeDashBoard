import { useEffect, useState } from "react";

import type { EquivalentDistanceEstimate as EquivalentDistanceResult } from "../../shared/contracts";
import { api } from "../lib/api";
import { formatDate, formatDistance } from "../lib/format";

const reasonText: Record<NonNullable<EquivalentDistanceResult["reason"]>, string> = {
  missing_target_heart_rate: "Esta sesión no tiene muestras de pulso suficientes para estimar los kilómetros.",
  no_reference_rides: "No hay salidas exteriores con GPS en los seis meses anteriores.",
  insufficient_comparable_blocks: "Aún no hay diez bloques llanos comparables de al menos tres salidas.",
  insufficient_coverage: "Las comparaciones cubren menos del 80 % del tiempo de esta sesión.",
};

function minutes(seconds: number) {
  return `${new Intl.NumberFormat("es-ES", { maximumFractionDigits: 1 }).format(seconds / 60)} min`;
}

export function EquivalentDistanceEstimate({ activityId }: { activityId: string }) {
  const [result, setResult] = useState<EquivalentDistanceResult | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setResult(null);
    setFailed(false);
    api<EquivalentDistanceResult>(`/api/activities/${encodeURIComponent(activityId)}/equivalent-distance`)
      .then((next) => { if (active) setResult(next); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [activityId]);

  return <section className="equivalent-distance" aria-label="Distancia equivalente estimada">
    <header className="equivalent-distance__header">
      <div><p className="eyebrow">Rodillo · referencia personal</p><h2>Distancia equivalente estimada</h2></div>
      {result?.status === "estimated" && <strong className="equivalent-distance__value">{formatDistance(result.estimatedDistanceM)}</strong>}
    </header>
    {!result && !failed && <p className="equivalent-distance__status" role="status">Comparando el pulso con tus tramos llanos…</p>}
    {failed && <p className="equivalent-distance__status" role="alert">No se ha podido calcular ahora. Vuelve a abrir la sesión para intentarlo de nuevo.</p>}
    {result?.status === "insufficient" && <div className="equivalent-distance__body">
      <p>{reasonText[result.reason ?? "insufficient_comparable_blocks"]}</p>
      <p className="equivalent-distance__coverage">Tiempo comparable: {minutes(result.coveredSeconds)} de {minutes(result.totalSeconds)} ({Math.round(result.coverage * 100)} %).</p>
    </div>}
    {result?.status === "estimated" && <div className="equivalent-distance__body">
      <p className="equivalent-distance__range">Intervalo orientativo: {formatDistance(result.lowerDistanceM)}–{formatDistance(result.upperDistanceM)}</p>
      <p className="equivalent-distance__coverage">Pulso comparable durante {minutes(result.coveredSeconds)} de {minutes(result.totalSeconds)} ({Math.round(result.coverage * 100)} %).</p>
    </div>}
    {result?.references.length ? <details className="equivalent-distance__references">
      <summary>{result.references.length} salidas exteriores usadas · {result.comparableBlockCount} bloques</summary>
      <ul>{result.references.map((reference) => <li key={reference.activityId}>
        <span>{formatDate(reference.startAt, "short")} · {reference.title}</span>
        <small>{reference.blocksUsed} bloques</small>
      </li>)}</ul>
    </details> : null}
    <p className="equivalent-distance__note">Cuando no hay distancia registrada, esta estimación se incluye en tus kilómetros y totales. Se calcula a partir de tramos llanos de tus salidas; no permite garantizar ausencia de viento ni una resistencia concreta en el rodillo.</p>
  </section>;
}
