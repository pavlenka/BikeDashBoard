import type { ActivityMergePart, MetricValue, NormalizedCyclingActivityV1, SensorSeriesPoint } from "../shared/contracts.js";

export class MergeError extends Error {
  constructor(public code: string, public statusCode = 409) { super(code); }
}

export function localDay(timestamp: string, timezone: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(timestamp));
}

export type MergeInput = { id: string; activity: NormalizedCyclingActivityV1 };
const metric = (value: number | null): MetricValue => ({ value, origin: value === null ? "unavailable" : "calculated" });
const finite = (value: number | null): value is number => typeof value === "number" && Number.isFinite(value);

export function combineActivities(input: MergeInput[], timezone: string, sourceId: string): NormalizedCyclingActivityV1 {
  if (input.length < 2 || new Set(input.map((part) => part.id)).size !== input.length) throw new MergeError("invalid_merge_selection", 400);
  const parts = input.toSorted((a, b) => Date.parse(a.activity.startAt) - Date.parse(b.activity.startAt));
  const activities = parts.map((part) => part.activity);
  const first = activities[0];
  for (const [index, activity] of activities.entries()) {
    if (activity.merge) throw new MergeError("already_merged");
    if (!Number.isFinite(Date.parse(activity.startAt)) || !Number.isFinite(Date.parse(activity.endAt)) || Date.parse(activity.endAt) <= Date.parse(activity.startAt)) throw new MergeError("invalid_activity_times", 400);
    if (localDay(activity.startAt, timezone) !== localDay(first.startAt, timezone)) throw new MergeError("merge_different_days");
    if (activity.indoor !== first.indoor) throw new MergeError("merge_different_types");
    if (index && Date.parse(activity.startAt) < Date.parse(activities[index - 1].endAt)) throw new MergeError("merge_overlapping");
  }
  if (activities.reduce((count, activity) => count + activity.route.length, 0) > 250_000) throw new MergeError("route_too_large", 400);
  const warnings = new Set(activities.flatMap((activity) => activity.warnings));
  type MetricKey = { [K in keyof NormalizedCyclingActivityV1]: NormalizedCyclingActivityV1[K] extends MetricValue ? K : never }[keyof NormalizedCyclingActivityV1] & string;
  const values = (key: MetricKey) => {
    const all = activities.map((activity) => activity[key].value);
    if (all.some((value) => !finite(value)) && all.some(finite)) warnings.add("Algunas métricas son parciales: no están disponibles en todos los tramos.");
    return all.filter(finite);
  };
  const sum = (key: MetricKey) => { const all = values(key); return metric(all.length ? all.reduce((a, b) => a + b, 0) : null); };
  const max = (key: MetricKey) => { const all = values(key); return metric(all.length ? Math.max(...all) : null); };
  const mean = (key: MetricKey) => {
    values(key);
    let total = 0; let weight = 0;
    for (const activity of activities) {
      const v = activity[key].value; const duration = activity.durationS.value;
      if (finite(v) && finite(duration) && duration > 0) { total += v * duration; weight += duration; }
      else if (finite(v)) warnings.add("No se ha incluido en las medias un tramo sin duración grabada.");
    }
    return metric(weight ? total / weight : null);
  };
  const series = (key: keyof NormalizedCyclingActivityV1["series"]): SensorSeriesPoint[] => activities.flatMap((activity) => {
    const field = { heartRate: "heartRateBpm", power: "powerW", cadence: "cadenceRpm", speed: "speedMps" } as const;
    const samples = activity.series[key].length ? activity.series[key] : activity.route.flatMap((point) =>
      point.timestamp && typeof point[field[key]] === "number" ? [{ timestamp: point.timestamp, value: point[field[key]] as number }] : []);
    return samples.filter((point) => Date.parse(point.timestamp) >= Date.parse(activity.startAt) && Date.parse(point.timestamp) <= Date.parse(activity.endAt))
      .toSorted((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp))
      .map((point, index) => ({ ...point, segmentStart: index === 0, segmentEndAt: activity.endAt }));
  });
  const distanceM = sum("distanceM");
  let speedDistance = 0; let speedSeconds = 0;
  for (const activity of activities) {
    const seconds = activity.movingTimeS.value ?? activity.durationS.value;
    if (finite(activity.distanceM.value) && seconds !== null && seconds > 0) {
      speedDistance += activity.distanceM.value; speedSeconds += seconds;
    } else warnings.add("La velocidad media solo incluye tramos con distancia y tiempo disponibles.");
  }
  const summaries: ActivityMergePart[] = parts.map(({ id, activity }) => ({ id, title: activity.title, startAt: activity.startAt, endAt: activity.endAt, distanceM: activity.distanceM.value, durationS: activity.durationS.value, hasRoute: activity.route.length > 0 }));
  const merged: NormalizedCyclingActivityV1 = {
    ...first, sourceId, sourceName: "BikeDashBoard", timezone,
    endAt: activities.at(-1)!.endAt,
    durationS: sum("durationS"), movingTimeS: sum("movingTimeS"), distanceM,
    energyKcal: sum("energyKcal"), elevationGainM: sum("elevationGainM"),
    averageSpeedMps: metric(speedSeconds ? speedDistance / speedSeconds : null), maximumSpeedMps: max("maximumSpeedMps"),
    averageHeartRateBpm: mean("averageHeartRateBpm"), maximumHeartRateBpm: max("maximumHeartRateBpm"),
    averagePowerW: mean("averagePowerW"), maximumPowerW: max("maximumPowerW"),
    averageCadenceRpm: mean("averageCadenceRpm"), maximumCadenceRpm: max("maximumCadenceRpm"),
    route: activities.flatMap((activity) => activity.route.map((point, index) => ({ ...point, segmentStart: index === 0 || point.segmentStart }))),
    series: { heartRate: series("heartRate"), power: series("power"), cadence: series("cadence"), speed: series("speed") },
    merge: { parts: summaries, gapDurationS: activities.slice(1).reduce((total, activity, index) => total + (Date.parse(activity.startAt) - Date.parse(activities[index].endAt)) / 1_000, 0), reviewReason: null },
    warnings: [],
  };
  if (activities.some((activity) => !activity.route.length)) warnings.add("Hay tramos sin GPS; el mapa solo muestra las partes grabadas.");
  merged.warnings = [...warnings];
  return merged;
}
