import { createHash } from "node:crypto";
import type { AnalyticsPreferences, CalibrationBlock, CalibrationCandidate, NormalizedCyclingActivityV1, SensorSeriesPoint } from "../shared/contracts.js";

export const CALIBRATION_VERSION = "route-baseline/v1";
type Interval = { start: number; end: number; value: number };
const seconds = (date: string) => Date.parse(date) / 1_000;
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const overlap = (a: number, b: number, c: number, d: number) => Math.max(0, Math.min(b, d) - Math.max(a, c));
const median = (values: number[]) => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : 60;
};

// Duplicate timestamps are one observation, never extra minutes of coverage.
function samples(points: SensorSeriesPoint[], start: number, end: number, min: number, max: number) {
  const unique = new Map<number, { sum: number; count: number; end: number; segmentStart: boolean }>();
  for (const point of points) {
    const time = seconds(point.timestamp);
    if (!Number.isFinite(time) || time < start || time > end || !Number.isFinite(point.value) || point.value < min || point.value > max) continue;
    const entry = unique.get(time) ?? { sum: 0, count: 0, end, segmentStart: false };
    if (point.segmentEndAt) entry.end = Math.min(entry.end, seconds(point.segmentEndAt));
    entry.segmentStart ||= Boolean(point.segmentStart);
    entry.sum += point.value; entry.count += 1; unique.set(time, entry);
  }
  return [...unique].map(([time, { sum, count, end, segmentStart }]) => ({ time, value: sum / count, end, segmentStart })).sort((a, b) => a.time - b.time);
}

function intervals(points: ReturnType<typeof samples>, end: number): Interval[] {
  const cadence = Math.min(120, median(points.slice(1).flatMap((p, i) => p.segmentStart ? [] : [p.time - points[i].time])));
  return points.map((point, i) => ({ start: point.time, end: Math.min(end, point.end, point.time + cadence, points[i + 1]?.time ?? end), value: point.value }))
    .filter((p) => p.end > p.start);
}

function weighted(points: Interval[], start: number, end: number) {
  let sum = 0; let duration = 0;
  for (const point of points) {
    const weight = overlap(start, end, point.start, point.end);
    sum += point.value * weight; duration += weight;
  }
  return { mean: duration ? sum / duration : null, duration };
}

function percentile(points: Interval[], start: number, end: number, fraction: number) {
  const values = points.map((p) => ({ value: p.value, weight: overlap(start, end, p.start, p.end) }))
    .filter((p) => p.weight > 0).sort((a, b) => a.value - b.value);
  const target = values.reduce((sum, p) => sum + p.weight, 0) * fraction;
  let total = 0;
  return values.find((p) => { total += p.weight; return total >= target; })?.value ?? 0;
}

function distance(a: { latitude: number; longitude: number }, b: { latitude: number; longitude: number }) {
  const r = Math.PI / 180;
  const h = Math.sin((b.latitude - a.latitude) * r / 2) ** 2
    + Math.cos(a.latitude * r) * Math.cos(b.latitude * r) * Math.sin((b.longitude - a.longitude) * r / 2) ** 2;
  return 12_742_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function movement(activity: NormalizedCyclingActivityV1, start: number, end: number): Interval[] {
  const speed = samples(activity.series.speed, start, end, 0, 35);
  if (speed.length >= 2) return intervals(speed, end).filter((p) => p.value >= 1);
  const route = activity.route.filter((p) => p.timestamp && Number.isFinite(seconds(p.timestamp))
    && seconds(p.timestamp) >= start && seconds(p.timestamp) <= end
    && Number.isFinite(p.latitude) && Number.isFinite(p.longitude) && Math.abs(p.latitude) <= 90 && Math.abs(p.longitude) <= 180)
    .toSorted((a, b) => seconds(a.timestamp!) - seconds(b.timestamp!));
  const result: Interval[] = [];
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1]; const b = route[i];
    if (b.segmentStart) continue;
    const from = seconds(a.timestamp!); const to = seconds(b.timestamp!); const gap = to - from;
    if (gap <= 0 || gap > 120) continue;
    const speedMps = distance(a, b) / gap;
    if (speedMps >= 1 && speedMps <= 35) result.push({ start: from, end: to, value: speedMps });
  }
  // Indoor activities may have no GPS/speed. Measured cadence can establish pedalling.
  if (!route.length && activity.indoor) return intervals(samples(activity.series.cadence, start, end, 0, 250), end).filter((p) => p.value >= 20);
  return result;
}

export function analyzeCalibrationActivity(activityId: string, activity: NormalizedCyclingActivityV1, preferences: AnalyticsPreferences): CalibrationCandidate {
  const start = seconds(activity.startAt); const end = seconds(activity.endAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new Error("invalid_activity_times");
  const elapsedS = end - start;
  const durationS = Number.isFinite(activity.durationS.value) && activity.durationS.value! > 0 ? Math.min(activity.durationS.value!, elapsedS) : 0;
  const direct = samples(activity.series.heartRate, start, end, 40, 230);
  const readings = direct.length ? direct : samples(activity.route.filter((p) => p.timestamp && p.heartRateBpm != null)
    .map((p) => ({ timestamp: p.timestamp!, value: p.heartRateBpm! })), start, end, 40, 230);
  const pulse = intervals(readings, end);
  const motion = movement(activity, start, end);
  const observedMovingS = motion.reduce((sum, p) => sum + p.end - p.start, 0);
  const movingS = Number.isFinite(activity.movingTimeS.value) && activity.movingTimeS.value! >= 0 ? Math.min(activity.movingTimeS.value!, elapsedS) : motion.length ? observedMovingS : null;
  let supportedMovingS = 0;
  let pulseIndex = 0;
  for (const m of motion) {
    while (pulseIndex < pulse.length && pulse[pulseIndex].end <= m.start) pulseIndex++;
    for (let i = pulseIndex; i < pulse.length && pulse[i].start < m.end; i++) supportedMovingS += overlap(m.start, m.end, pulse[i].start, pulse[i].end);
  }
  const heartRateCoverage = motion.length
    ? clamp(supportedMovingS / Math.max(observedMovingS, movingS ?? 0, 1))
    : clamp(weighted(pulse, start, end).duration / elapsedS);
  const power = intervals(samples(activity.series.power, start, end, 0, 3_000), end);
  const cadence = intervals(samples(activity.series.cadence, start, end, 0, 250), end);
  const maximum = preferences.maximumHeartRateBpm; const resting = preferences.restingHeartRateBpm;
  const limits = maximum !== null && resting !== null && maximum > resting
    ? [0.5, 0.6, 0.7, 0.8, 0.9, 1].map((ratio) => Math.round(resting + (maximum - resting) * ratio)) : [];
  const elevations = activity.route.filter((p) => p.timestamp && Number.isFinite(p.elevationM)).map((p) => ({ time: seconds(p.timestamp!), value: p.elevationM! })).sort((a, b) => a.time - b.time);
  let best: CalibrationBlock | null = null;
  for (let from = start + 600; from + 720 <= end; from += 60) {
    const to = from + 720;
    if (activity.merge && !activity.merge.parts.some((part) => from >= seconds(part.startAt) && to <= seconds(part.endAt))) continue;
    const hr = weighted(pulse, from, to);
    const coverage = hr.duration / 720;
    const movingFraction = weighted(motion, from, to).duration / 720;
    if (hr.mean === null || coverage < 0.8 || movingFraction < 0.9) continue;
    const relevant = readings.filter((p, i) => p.time <= to && (readings[i + 1]?.time ?? end) >= from);
    let maximumGapS = Math.max(0, (relevant[0]?.time ?? to) - from, to - (relevant.at(-1)?.time ?? from));
    for (let i = 1; i < relevant.length; i++) maximumGapS = Math.max(maximumGapS, relevant[i].time - relevant[i - 1].time);
    const spread = percentile(pulse, from, to, 0.9) - percentile(pulse, from, to, 0.1);
    if (maximumGapS > 120 || spread > 15) continue;
    const elevation = elevations.filter((p) => p.time >= from && p.time <= to);
    const zones = limits.length ? Array.from({ length: 5 }, (_, i) => ({ zone: i + 1, seconds: pulse.reduce((sum, p) => sum + (p.value >= limits[i] && (i === 4 ? p.value <= limits[i + 1] : p.value < limits[i + 1]) ? overlap(from, to, p.start, p.end) : 0), 0) })) : [];
    const block: CalibrationBlock = {
      startAt: new Date(from * 1_000).toISOString(), endAt: new Date(to * 1_000).toISOString(), offsetS: from - start, durationS: 720,
      heartRateCoverage: coverage, movingFraction, maximumGapS, averageHeartRateBpm: hr.mean, heartRateSpreadBpm: spread,
      elevationChangeM: elevation.length > 1 && elevation[0].time - from <= 120 && to - elevation.at(-1)!.time <= 120 ? elevation.at(-1)!.value - elevation[0].value : null,
      averagePowerW: weighted(power, from, to).mean, averageCadenceRpm: weighted(cadence, from, to).mean, zones,
    };
    if (!best || coverage > best.heartRateCoverage || (coverage === best.heartRateCoverage && spread < best.heartRateSpreadBpm)) best = block;
  }
  const reasons: string[] = [];
  if (durationS < 1_800) reasons.push("Se necesitan al menos 30 minutos de actividad registrada.");
  if (!readings.length) reasons.push("No hay muestras válidas de pulso; una media de la salida no basta.");
  else if (heartRateCoverage < 0.8) reasons.push("El pulso cubre menos del 80 % del tiempo de movimiento de referencia.");
  if (!motion.length) reasons.push("No hay datos suficientes para comprobar el movimiento y excluir las pausas.");
  if (!best) reasons.push("No aparece un bloque de 12 minutos con movimiento continuo y pulso suficientemente estable después del calentamiento.");
  const status = reasons.length === 0 ? "eligible" : !readings.length || durationS < 1_800 ? "unsuitable" : "partial";
  if (status === "eligible") reasons.push("Hay un bloque continuo con cobertura y estabilidad suficientes para una referencia inicial.");
  return {
    activityId, title: activity.title, startAt: activity.startAt, endAt: activity.endAt, status, reasons, durationS, elapsedS, movingS,
    heartRateCoverage, block: best, algorithmVersion: CALIBRATION_VERSION,
    fingerprint: createHash("sha256").update(JSON.stringify({ activity, maximum, resting, version: CALIBRATION_VERSION })).digest("hex"),
  };
}

export function rankCalibrationCandidates(candidates: CalibrationCandidate[]) {
  const rank = { eligible: 0, partial: 1, unsuitable: 2 };
  return candidates.toSorted((a, b) => rank[a.status] - rank[b.status] || b.heartRateCoverage - a.heartRateCoverage
    || (a.block?.heartRateSpreadBpm ?? Infinity) - (b.block?.heartRateSpreadBpm ?? Infinity) || Date.parse(b.startAt) - Date.parse(a.startAt));
}
