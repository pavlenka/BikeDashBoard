import { useSyncExternalStore } from "react";

export const optionalMetrics = {
  movingTime: "Tiempo en movimiento",
  elevation: "Desnivel y elevación",
  energy: "Calorías y energía",
  speed: "Velocidad media y máxima",
  heartRate: "Pulso medio, máximo y zonas",
  power: "Potencia media y máxima",
  cadence: "Cadencia media y máxima",
  load: "Carga de entrenamiento",
  body: "Métricas de salud del entrenador",
} as const;
export type OptionalMetric = keyof typeof optionalMetrics;
export interface MetricVisibility { hideEmpty: boolean; hidden: OptionalMetric[] }
export const visibilityKey = "bike-metric-visibility-v1";
const defaults: MetricVisibility = { hideEmpty: true, hidden: [] };

export function parseVisibility(raw: string | null): MetricVisibility {
  try {
    const value = JSON.parse(raw ?? "null");
    if (!value || typeof value !== "object") return defaults;
    return {
      hideEmpty: typeof value.hideEmpty === "boolean" ? value.hideEmpty : true,
      hidden: Array.isArray(value.hidden) ? [...new Set(value.hidden.filter((key: unknown): key is OptionalMetric => typeof key === "string" && Object.hasOwn(optionalMetrics, key)))] as OptionalMetric[] : [],
    };
  } catch { return defaults; }
}
export function hasMetricData(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  return typeof value === "string" && value.trim() !== "" && !["—", "Sin dato", "Sin datos"].includes(value.trim());
}
export function metricVisible(preferences: MetricVisibility, metric: OptionalMetric | undefined, hasData = true): boolean {
  return (!metric || !preferences.hidden.includes(metric)) && (!preferences.hideEmpty || hasData);
}
export function createVisibilityStore(storage?: Pick<Storage, "getItem" | "setItem">) {
  let snapshot = defaults;
  try { snapshot = parseVisibility(storage?.getItem(visibilityKey) ?? null); } catch { /* In-memory settings remain usable. */ }
  const listeners = new Set<() => void>();
  function apply(next: MetricVisibility) {
    if (JSON.stringify(snapshot) === JSON.stringify(next)) return;
    snapshot = next;
    listeners.forEach(listener => listener());
  }
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    set: (next: MetricVisibility) => {
      const valid = parseVisibility(JSON.stringify(next));
      apply(valid);
      try { storage?.setItem(visibilityKey, JSON.stringify(valid)); } catch { /* No storage permission required. */ }
    },
    receive: (key: string | null, value: string | null) => { if (key === null || key === visibilityKey) apply(parseVisibility(value)); },
  };
}
let storage: Storage | undefined;
try { if (typeof window !== "undefined") storage = window.localStorage; } catch { /* Browser can block storage access. */ }
const store = createVisibilityStore(storage);
if (typeof window !== "undefined") window.addEventListener("storage", event => store.receive(event.key, event.newValue));
export const setMetricVisibility = store.set;
export function useMetricVisibility() {
  const preferences = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return { preferences, visible: (metric: OptionalMetric | undefined, hasData = true) => metricVisible(preferences, metric, hasData) };
}
