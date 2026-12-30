import { useCallback, useEffect, useRef, useState } from "react";
import type { RouteTerrainResponse } from "../../shared/contracts";
import { api } from "./api";

export function useRouteTerrain(activityId: string) {
  const [result, setResult] = useState<RouteTerrainResponse | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retryRequested = useRef(false);
  const retry = useCallback(() => { retryRequested.current = true; setAttempt(n => n + 1); }, []);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const retryNow = retryRequested.current;
    retryRequested.current = false;
    const path = `/api/activities/${encodeURIComponent(activityId)}/terrain`;
    setResult(null);
    const started = Date.now();
    async function read(initial = false) {
      try {
        let next = await api<RouteTerrainResponse>(path, { signal: controller.signal });
        if (initial && (next.status === "missing" || retryNow)) next = await api<RouteTerrainResponse>(path, { method: "POST", signal: controller.signal });
        if (controller.signal.aborted) return;
        setResult(next);
        if (next.status === "loading" && Date.now() - started < 300_000) timer = setTimeout(() => void read(), 2000);
        else if (next.status === "loading") setResult({ ...next, status: "partial" });
      } catch {
        if (!controller.signal.aborted) setResult({ status: "error", spans: [], updatedAt: null, retryAfter: null });
      }
    }
    void read(true);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [activityId, attempt]);
  return { result, retry };
}

const surfaces: Record<string, string> = { asphalt: "Asfalto", paved: "Pavimentado", unpaved: "Sin pavimentar", gravel: "Grava", fine_gravel: "Grava fina", compacted: "Tierra compactada", dirt: "Tierra", earth: "Tierra", ground: "Terreno natural", sand: "Arena", grass: "Hierba", concrete: "Hormigón", paving_stones: "Adoquines", cobblestone: "Empedrado", sett: "Empedrado", rock: "Roca", wood: "Madera", mud: "Barro" };
const highways: Record<string, string> = { path: "Sendero", track: "Pista", cycleway: "Vía ciclista", footway: "Camino peatonal", residential: "Calle residencial", service: "Vía de servicio", unclassified: "Carretera local", tertiary: "Carretera local", secondary: "Carretera secundaria", primary: "Carretera principal", living_street: "Zona residencial", pedestrian: "Zona peatonal", steps: "Escaleras", bridleway: "Camino ecuestre" };
export const terrainLabel = (value: string | null | undefined, kind: "surface" | "highway") => value ? (kind === "surface" ? surfaces : highways)[value] ?? value.replaceAll("_", " ") : "Sin datos";
