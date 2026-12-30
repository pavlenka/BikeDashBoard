import { useMemo } from "react";

import type { ActivityMapFallbackLocation } from "../../shared/contracts";
import { RouteMap } from "./RouteMap";

export function ActivityMapFallback({ location, compact = false }: { location: ActivityMapFallbackLocation; compact?: boolean }) {
  const point = useMemo(() => [location.longitude, location.latitude] as [number, number], [location.latitude, location.longitude]);
  return <div className={`activity-map-fallback ${compact ? "activity-map-fallback--compact" : ""}`}>
    <RouteMap routes={[]} fallbackPoint={point} compact={compact} />
    <aside className="activity-map-fallback__label" aria-label="Ubicación habitual mostrada como referencia">
      <span className="eyebrow">Actividad sin GPS</span>
      <strong>Punto de referencia · casa</strong>
      <span>{location.label}</span>
      <small>Este marcador orientativo no forma parte del recorrido registrado.</small>
    </aside>
  </div>;
}
