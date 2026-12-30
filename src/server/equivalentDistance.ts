import type { EquivalentDistanceEstimate, NormalizedCyclingActivityV1, RoutePoint, SensorSeriesPoint } from "../shared/contracts.js";

const MAX_ROUTE_GAP_S = 15;
const MAX_HEART_RATE_GAP_S = 90;
const MAX_ROUTE_SPEED_MPS = 35;
const BLOCK_SECONDS = 120;
const HEART_RATE_TOLERANCE_BPM = 5;
const MIN_COMPARABLE_BLOCKS = 10;
const MIN_REFERENCE_RIDES = 3;
const REQUIRED_COVERAGE = 0.8;

type Interval = { start: number; end: number; value: number };
type RouteEdge = {
  start: number;
  end: number;
  startPoint: RoutePoint;
  endPoint: RoutePoint;
  distanceM: number;
  heartRateBpm: number;
};
type ReferenceBlock = { id: string; activityId: string; title: string; startAt: string; heartRateBpm: number; speedMps: number };
type RideReference = { activityId: string; title: string; startAt: string; activity: NormalizedCyclingActivityV1 };

const validNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const timestamp = (value: string | null | undefined) => value ? Date.parse(value) / 1_000 : Number.NaN;

function sensorIntervals(points: SensorSeriesPoint[], start: number, end: number, maxGapS: number): Interval[] {
  const unique = new Map<number, { value: number; segmentStart: boolean; segmentEndAt: number }>();
  for (const point of points) {
    const time = timestamp(point.timestamp);
    if (!Number.isFinite(time) || time < start || time > end || !validNumber(point.value) || point.value < 40 || point.value > 230) continue;
    const prior = unique.get(time);
    unique.set(time, {
      value: prior ? (prior.value + point.value) / 2 : point.value,
      segmentStart: Boolean(point.segmentStart) || Boolean(prior?.segmentStart),
      segmentEndAt: Math.min(prior?.segmentEndAt ?? end, point.segmentEndAt ? timestamp(point.segmentEndAt) : end),
    });
  }
  const samples = [...unique].map(([time, sample]) => ({ time, ...sample })).sort((a, b) => a.time - b.time);
  const result: Interval[] = [];
  for (let index = 0; index + 1 < samples.length; index += 1) {
    const current = samples[index];
    const next = samples[index + 1];
    const gap = next.time - current.time;
    if (next.segmentStart || gap <= 0 || gap > maxGapS) continue;
    const until = Math.min(next.time, current.segmentEndAt, end);
    if (until > current.time) result.push({ start: current.time, end: until, value: current.value });
  }
  return result;
}

function haversine(a: RoutePoint, b: RoutePoint) {
  const rad = Math.PI / 180;
  const lat1 = a.latitude * rad;
  const lat2 = b.latitude * rad;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 12_742_000 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function overlap(start: number, end: number, interval: Interval) {
  return Math.max(0, Math.min(end, interval.end) - Math.max(start, interval.start));
}

function heartRateAt(intervals: Interval[], time: number, index: { value: number }) {
  while (index.value < intervals.length && intervals[index.value].end <= time) index.value += 1;
  const interval = intervals[index.value];
  return interval && interval.start <= time && time < interval.end ? interval.value : null;
}

function routeEdges(activity: NormalizedCyclingActivityV1): RouteEdge[][] {
  const start = timestamp(activity.startAt);
  const end = timestamp(activity.endAt);
  const route = activity.route;
  let heartPoints = activity.series.heartRate;
  if (!heartPoints.length) {
    heartPoints = route.flatMap((point) => point.timestamp && validNumber(point.heartRateBpm)
      ? [{ timestamp: point.timestamp, value: point.heartRateBpm }]
      : []);
  }
  const pulse = sensorIntervals(heartPoints, start, end, MAX_HEART_RATE_GAP_S);
  const runs: RouteEdge[][] = [];
  let run: RouteEdge[] = [];
  let previous: { point: RoutePoint; time: number; heartRateBpm: number } | null = null;
  let pulseIndex = { value: 0 };
  const finishRun = () => { if (run.length) runs.push(run); run = []; };

  for (const point of route) {
    const time = timestamp(point.timestamp);
    const coordinatesValid = validNumber(point.latitude) && validNumber(point.longitude)
      && Math.abs(point.latitude) <= 90 && Math.abs(point.longitude) <= 180;
    const elevationValid = validNumber(point.elevationM);
    const pulseAtPoint = Number.isFinite(time) ? heartRateAt(pulse, time, pulseIndex) : null;
    if (!coordinatesValid || !elevationValid || !Number.isFinite(time) || pulseAtPoint === null || point.segmentStart) {
      finishRun();
      previous = coordinatesValid && elevationValid && Number.isFinite(time) && pulseAtPoint !== null
        ? { point, time, heartRateBpm: pulseAtPoint }
        : null;
      if (Number.isFinite(time)) pulseIndex = { value: 0 };
      continue;
    }
    const current = { point, time, heartRateBpm: pulseAtPoint };
    if (previous) {
      const gap = time - previous.time;
      const distanceM = haversine(previous.point, point);
      const speedMps = distanceM / gap;
      if (gap > 0 && gap <= MAX_ROUTE_GAP_S && speedMps >= 1 && speedMps <= MAX_ROUTE_SPEED_MPS) {
        run.push({ start: previous.time, end: time, startPoint: previous.point, endPoint: point, distanceM, heartRateBpm: (previous.heartRateBpm + pulseAtPoint) / 2 });
      } else {
        finishRun();
      }
    }
    previous = current;
  }
  finishRun();
  return runs;
}

function blockMetrics(edges: RouteEdge[], start: number, end: number) {
  let distanceM = 0;
  let weightedHeartRate = 0;
  let heartRateSeconds = 0;
  const halves = [
    { start, end: start + BLOCK_SECONDS / 2, distanceM: 0, elevationChangeM: 0 },
    { start: start + BLOCK_SECONDS / 2, end, distanceM: 0, elevationChangeM: 0 },
  ];
  for (const edge of edges) {
    const interval: Interval = { start: edge.start, end: edge.end, value: edge.heartRateBpm };
    const seconds = overlap(start, end, interval);
    if (!seconds) continue;
    const edgeSeconds = edge.end - edge.start;
    const proportion = seconds / edgeSeconds;
    const partialDistance = edge.distanceM * proportion;
    distanceM += partialDistance;
    weightedHeartRate += edge.heartRateBpm * seconds;
    heartRateSeconds += seconds;
    for (const half of halves) {
      const halfSeconds = overlap(half.start, half.end, interval);
      if (!halfSeconds) continue;
      const ratio = halfSeconds / edgeSeconds;
      half.distanceM += edge.distanceM * ratio;
      half.elevationChangeM += (edge.endPoint.elevationM! - edge.startPoint.elevationM!) * ratio;
    }
  }
  if (heartRateSeconds < BLOCK_SECONDS - 0.01 || distanceM <= 0) return null;
  if (halves.some((half) => half.distanceM <= 0 || Math.abs(half.elevationChangeM / half.distanceM) > 0.01)) return null;
  return { heartRateBpm: weightedHeartRate / heartRateSeconds, speedMps: distanceM / BLOCK_SECONDS };
}

function referenceBlocks(references: RideReference[]) {
  const blocks: ReferenceBlock[] = [];
  for (const reference of references) {
    for (const run of routeEdges(reference.activity)) {
      const runStart = run[0].start;
      const runEnd = run.at(-1)!.end;
      for (let start = runStart; start + BLOCK_SECONDS <= runEnd + 0.001; start += BLOCK_SECONDS) {
        const metrics = blockMetrics(run, start, start + BLOCK_SECONDS);
        if (!metrics) continue;
        blocks.push({
          id: `${reference.activityId}:${Math.round(start * 1_000)}`,
          activityId: reference.activityId,
          title: reference.title,
          startAt: reference.startAt,
          heartRateBpm: metrics.heartRateBpm,
          speedMps: metrics.speedMps,
        });
      }
    }
  }
  return blocks;
}

function quantile(values: number[], fraction: number) {
  const sorted = values.toSorted((a, b) => a - b);
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function insufficient(
  activityId: string,
  reason: EquivalentDistanceEstimate["reason"],
  totalSeconds: number,
  coveredSeconds = 0,
  blocks: ReferenceBlock[] = [],
): EquivalentDistanceEstimate {
  const used = new Map<string, ReferenceBlock>();
  for (const block of blocks) {
    used.set(block.id, block);
  }
  const rides = new Map<string, { activityId: string; title: string; startAt: string; blocksUsed: number }>();
  for (const block of used.values()) {
    const ride = rides.get(block.activityId) ?? { activityId: block.activityId, title: block.title, startAt: block.startAt, blocksUsed: 0 };
    ride.blocksUsed += 1;
    rides.set(block.activityId, ride);
  }
  return {
    activityId, status: "insufficient", reason, estimatedDistanceM: null, lowerDistanceM: null, upperDistanceM: null,
    coveredSeconds, totalSeconds, coverage: totalSeconds > 0 ? coveredSeconds / totalSeconds : 0,
    comparableBlockCount: used.size, references: [...rides.values()].sort((a, b) => a.startAt.localeCompare(b.startAt)),
  };
}

export function estimateEquivalentDistance(
  activityId: string,
  activity: NormalizedCyclingActivityV1,
  references: RideReference[],
): EquivalentDistanceEstimate {
  const start = timestamp(activity.startAt);
  const end = timestamp(activity.endAt);
  if (!activity.indoor) throw new Error("activity_not_indoor");
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new Error("invalid_activity_times");
  const duration = validNumber(activity.durationS.value) && activity.durationS.value! > 0
    ? Math.min(activity.durationS.value!, end - start)
    : end - start;
  const totalSeconds = duration;
  const heartRate = sensorIntervals(activity.series.heartRate, start, start + totalSeconds, MAX_HEART_RATE_GAP_S);
  if (!heartRate.length) return insufficient(activityId, "missing_target_heart_rate", totalSeconds);

  const candidates = referenceBlocks(references);
  if (!candidates.length) return insufficient(activityId, references.length ? "insufficient_comparable_blocks" : "no_reference_rides", totalSeconds);

  let distanceM = 0;
  let lowerDistanceM = 0;
  let upperDistanceM = 0;
  let coveredSeconds = 0;
  const usedBlocks = new Map<string, ReferenceBlock>();
  for (let minuteStart = start; minuteStart < start + totalSeconds; minuteStart += 60) {
    const minuteEnd = Math.min(minuteStart + 60, start + totalSeconds);
    let weightedPulse = 0;
    let pulseSeconds = 0;
    for (const interval of heartRate) {
      const seconds = overlap(minuteStart, minuteEnd, interval);
      if (!seconds) continue;
      weightedPulse += interval.value * seconds;
      pulseSeconds += seconds;
    }
    if (!pulseSeconds) continue;
    const averagePulse = weightedPulse / pulseSeconds;
    const matches = candidates.filter((block) => Math.abs(block.heartRateBpm - averagePulse) <= HEART_RATE_TOLERANCE_BPM);
    if (!matches.length) continue;
    const speeds = matches.map((block) => block.speedMps);
    const median = quantile(speeds, 0.5)!;
    distanceM += median * pulseSeconds;
    lowerDistanceM += quantile(speeds, 0.25)! * pulseSeconds;
    upperDistanceM += quantile(speeds, 0.75)! * pulseSeconds;
    coveredSeconds += pulseSeconds;
    for (const block of matches) usedBlocks.set(block.id, block);
  }
  const used = [...usedBlocks.values()];
  const distinctRides = new Set(used.map((block) => block.activityId));
  if (used.length < MIN_COMPARABLE_BLOCKS || distinctRides.size < MIN_REFERENCE_RIDES) {
    return insufficient(activityId, candidates.length ? "insufficient_comparable_blocks" : "no_reference_rides", totalSeconds, coveredSeconds, used);
  }
  if (coveredSeconds / totalSeconds < REQUIRED_COVERAGE) {
    return insufficient(activityId, "insufficient_coverage", totalSeconds, coveredSeconds, used);
  }
  const summaries = new Map<string, { activityId: string; title: string; startAt: string; blocksUsed: number }>();
  for (const block of used) {
    const summary = summaries.get(block.activityId) ?? { activityId: block.activityId, title: block.title, startAt: block.startAt, blocksUsed: 0 };
    summary.blocksUsed += 1;
    summaries.set(block.activityId, summary);
  }
  return {
    activityId, status: "estimated", reason: null, estimatedDistanceM: distanceM, lowerDistanceM, upperDistanceM,
    coveredSeconds, totalSeconds, coverage: coveredSeconds / totalSeconds, comparableBlockCount: used.length,
    references: [...summaries.values()].sort((a, b) => a.startAt.localeCompare(b.startAt)),
  };
}
