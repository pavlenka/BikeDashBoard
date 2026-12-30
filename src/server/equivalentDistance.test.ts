import { describe, expect, it } from "vitest";

import type { NormalizedCyclingActivityV1, RoutePoint } from "../shared/contracts.js";
import { estimateEquivalentDistance } from "./equivalentDistance.js";

const metric = (value: number | null) => ({ value, origin: value === null ? "unavailable" as const : "apple" as const });
const base = Date.parse("2026-09-23T10:00:00Z");
const at = (start: number, seconds: number) => new Date(start + seconds * 1_000).toISOString();

function activity({
  id = "activity",
  start = base,
  duration = 600,
  indoor = false,
  speed = 5,
  heartRate = 120,
  slope = 0,
  stopped = false,
  routeEvery = 10,
}: {
  id?: string; start?: number; duration?: number; indoor?: boolean; speed?: number; heartRate?: number; slope?: number; stopped?: boolean; routeEvery?: number;
} = {}): NormalizedCyclingActivityV1 {
  const unavailable = metric(null);
  const route: RoutePoint[] = [];
  for (let seconds = 0; seconds <= duration; seconds += routeEvery) {
    const riddenSeconds = stopped && seconds >= 180 && seconds < 300 ? 180 : seconds;
    const movedM = speed * riddenSeconds;
    route.push({
      latitude: 41,
      longitude: 2 + movedM / (111_320 * Math.cos(41 * Math.PI / 180)),
      elevationM: 100 + movedM * slope,
      timestamp: at(start, seconds),
    });
  }
  const heart = Array.from({ length: Math.floor(duration / 30) + 1 }, (_, index) => ({
    timestamp: at(start, index * 30), value: heartRate,
  }));
  return {
    schemaVersion: "apple-health-cycling/v1", sourceId: id, sourceName: "test", title: id,
    startAt: at(start, 0), endAt: at(start, duration), timezone: "Europe/Madrid", indoor,
    durationS: metric(duration), movingTimeS: unavailable, distanceM: unavailable, energyKcal: unavailable,
    elevationGainM: unavailable, averageSpeedMps: unavailable, maximumSpeedMps: unavailable,
    averageHeartRateBpm: metric(heartRate), maximumHeartRateBpm: metric(heartRate),
    averagePowerW: unavailable, maximumPowerW: unavailable, averageCadenceRpm: unavailable, maximumCadenceRpm: unavailable,
    route: indoor ? [] : route,
    series: { heartRate: heart, power: [], cadence: [], speed: [] }, warnings: [],
  };
}

function references() {
  return [4, 5, 6].map((speed, index) => {
    const start = Date.parse("2026-09-20T10:00:00Z") + index * 24 * 60 * 60 * 1_000;
    const ride = activity({ id: `ride-${index}`, start, speed });
    return { activityId: ride.sourceId, title: ride.title, startAt: ride.startAt, activity: ride };
  });
}

describe("estimación de distancia equivalente", () => {
  it("integra la mediana de velocidad y devuelve percentiles de los bloques llanos", () => {
    const result = estimateEquivalentDistance("indoor", activity({ indoor: true, duration: 180 }), references());
    expect(result).toMatchObject({
      status: "estimated", reason: null, totalSeconds: 180, coveredSeconds: 180,
      comparableBlockCount: 12,
    });
    expect(result.estimatedDistanceM).toBeCloseTo(899, 0);
    expect(result.lowerDistanceM).toBeCloseTo(719, 0);
    expect(result.upperDistanceM).toBeCloseTo(1_079, 0);
    expect(result.references).toHaveLength(3);
  });

  it("uses only the time for which the indoor pulse has a comparable reference", () => {
    const target = activity({ indoor: true, duration: 180 });
    target.series.heartRate = target.series.heartRate.filter((point) => Date.parse(point.timestamp) <= base + 90_000);
    const result = estimateEquivalentDistance("indoor", target, references());
    expect(result.status).toBe("insufficient");
    expect(result.reason).toBe("insufficient_coverage");
    expect(result.coveredSeconds).toBe(90);
    expect(result.estimatedDistanceM).toBeNull();
  });

  it("reports missing pulse samples and missing outdoor GPS references", () => {
    const target = activity({ indoor: true, duration: 180 });
    target.series.heartRate = [];
    expect(estimateEquivalentDistance("indoor", target, references()).reason).toBe("missing_target_heart_rate");
    target.series.heartRate = activity({ indoor: true, duration: 180 }).series.heartRate;
    expect(estimateEquivalentDistance("indoor", target, []).reason).toBe("no_reference_rides");
  });

  it("requires ten blocks distributed across three reference rides", () => {
    const few = references().map((reference) => {
      const short = activity({ id: reference.activityId, start: Date.parse(reference.startAt), duration: 240 });
      return { ...reference, activity: short };
    });
    const result = estimateEquivalentDistance("indoor", activity({ indoor: true, duration: 180 }), few);
    expect(result.status).toBe("insufficient");
    expect(result.reason).toBe("insufficient_comparable_blocks");
    expect(result.comparableBlockCount).toBeLessThan(10);
  });

  it("rejects sloped, stopped, and GPS routes with gaps longer than fifteen seconds", () => {
    const sloped = references().map((reference) => ({ ...reference, activity: activity({ id: reference.activityId, start: Date.parse(reference.startAt), slope: 0.02 }) }));
    const stopped = references().map((reference) => ({ ...reference, activity: activity({ id: reference.activityId, start: Date.parse(reference.startAt), stopped: true }) }));
    const gapped = references().map((reference) => {
      const ride = activity({ id: reference.activityId, start: Date.parse(reference.startAt) });
      ride.route = ride.route.filter((_, index) => index % 2 === 0);
      return { ...reference, activity: ride };
    });
    const target = activity({ indoor: true, duration: 180 });
    for (const refs of [sloped, stopped, gapped]) {
      expect(estimateEquivalentDistance("indoor", target, refs).reason).toBe("insufficient_comparable_blocks");
    }
  });

  it("does not bridge route segment boundaries", () => {
    const split = references().map((reference) => {
      const ride = structuredClone(reference.activity);
      for (let index = 1; index < ride.route.length; index += 2) ride.route[index].segmentStart = true;
      return { ...reference, activity: ride };
    });
    expect(estimateEquivalentDistance("indoor", activity({ indoor: true, duration: 180 }), split).reason).toBe("insufficient_comparable_blocks");
  });
});
