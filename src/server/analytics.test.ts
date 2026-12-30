import { describe, expect, it } from "vitest";

import type { AnalyticsPreferences, RoutePoint } from "../shared/contracts.js";
import {
  calculateActivityHeartRateZones,
  buildSeries,
  dashboardTotals,
  trainingTimeAverages,
  calculateZoneSeconds,
  heartRateZones,
  localDateParts,
  periodStart,
  routeCells,
  spanishPeriodLabel,
  type ActivityRow,
} from "./analytics.js";

function activity(overrides: Partial<ActivityRow>): ActivityRow {
  return {
    id: "ride",
    title: "Salida",
    startAt: "2026-01-01T10:00:00Z",
    endAt: "2026-01-01T11:00:00Z",
    timezone: "Europe/Madrid",
    indoor: 0,
    durationS: 3600,
    movingTimeS: 3600,
    distanceM: 10_000,
    energyKcal: 400,
    elevationGainM: 200,
    averageSpeedMps: 10 / 3.6,
    maximumSpeedMps: 10,
    averageHeartRateBpm: 140,
    maximumHeartRateBpm: 170,
    averagePowerW: null,
    averageCadenceRpm: null,
    hasRoute: 1,
    ...overrides,
  };
}

describe("analytics calendar", () => {
  it("uses ISO Monday when a week crosses a year", () => {
    expect(periodStart("2026-01-01T10:00:00Z", "week", "Europe/Madrid")).toBe("2025-12-29");
  });

  it("groups using Madrid local time across daylight saving", () => {
    expect(localDateParts("2026-03-29T22:30:00Z", "Europe/Madrid")).toMatchObject({ year: 2026, month: 3, day: 30, hour: 0 });
  });

  it("presents stored periods as Spanish calendar labels", () => {
    expect(spanishPeriodLabel("2026-07")).toBe("julio de 2026");
    expect(spanishPeriodLabel("2026")).toBe("2026");
  });
});

describe("analytics aggregation", () => {
  it("weights speed from total distance and moving time", () => {
    const series = buildSeries([
      activity({ id: "a", distanceM: 10_000, movingTimeS: 1800, maximumSpeedMps: 12 }),
      activity({ id: "b", distanceM: 20_000, movingTimeS: 3600, maximumSpeedMps: 15 }),
    ], "month", "Europe/Madrid");
    expect(series[0].averageSpeedMps).toBeCloseTo(30_000 / 5400);
    expect(series[0].maximumSpeedMps).toBe(15);
    expect(series[0].distanceM).toBe(30_000);
  });
});

describe("heart-rate reserve", () => {
  const preferences: AnalyticsPreferences = { timezone: "Europe/Madrid", maximumHeartRateBpm: 180, restingHeartRateBpm: 60 };

  it("builds five Karvonen zones and weights sample intervals", () => {
    const template = heartRateZones(preferences);
    expect(template.map((zone) => zone.fromBpm)).toEqual([120, 132, 144, 156, 168]);
    const zones = calculateZoneSeconds([
      { timestamp: "2026-01-01T10:00:00Z", value: 125 },
      { timestamp: "2026-01-01T10:01:00Z", value: 136 },
      { timestamp: "2026-01-01T10:02:00Z", value: 150 },
      { timestamp: "2026-01-01T10:03:00Z", value: 160 },
      { timestamp: "2026-01-01T10:04:00Z", value: 172 },
    ], template);
    expect(zones.map((zone) => zone.seconds)).toEqual([60, 60, 60, 60, 60]);
    expect(zones.reduce((sum, zone) => sum + zone.percentage, 0)).toBeCloseTo(1);
  });

  it("adds GPS distance and average pulse to each zone for one activity", () => {
    const result = calculateActivityHeartRateZones({
      schemaVersion: "apple-health-cycling/v1",
      sourceId: "ride",
      sourceName: "Watch",
      title: "Salida",
      startAt: "2026-01-01T10:00:00Z",
      endAt: "2026-01-01T10:02:00Z",
      timezone: "Europe/Madrid",
      indoor: false,
      durationS: { value: 120, origin: "apple" },
      movingTimeS: { value: 120, origin: "apple" },
      distanceM: { value: 222, origin: "apple" },
      energyKcal: { value: null, origin: "unavailable" },
      elevationGainM: { value: null, origin: "unavailable" },
      averageSpeedMps: { value: null, origin: "unavailable" },
      maximumSpeedMps: { value: null, origin: "unavailable" },
      averageHeartRateBpm: { value: 132, origin: "apple" },
      maximumHeartRateBpm: { value: 139, origin: "apple" },
      averagePowerW: { value: null, origin: "unavailable" },
      maximumPowerW: { value: null, origin: "unavailable" },
      averageCadenceRpm: { value: null, origin: "unavailable" },
      maximumCadenceRpm: { value: null, origin: "unavailable" },
      route: [
        { latitude: 41, longitude: 2, elevationM: 0, timestamp: "2026-01-01T10:00:00Z", heartRateBpm: 125 },
        { latitude: 41, longitude: 2.001, elevationM: 0, timestamp: "2026-01-01T10:01:00Z", heartRateBpm: 127 },
        { latitude: 41, longitude: 2.002, elevationM: 0, timestamp: "2026-01-01T10:02:00Z", heartRateBpm: 138 },
      ],
      series: {
        heartRate: [
          { timestamp: "2026-01-01T10:00:00Z", value: 125 },
          { timestamp: "2026-01-01T10:01:00Z", value: 139 },
        ],
        power: [], cadence: [], speed: [],
      },
      warnings: [],
    }, preferences);

    expect(result.configured).toBe(true);
    expect(result.totalSeconds).toBe(120);
    expect(result.zones[0].seconds).toBe(60);
    expect(result.zones[1].seconds).toBe(60);
    expect(result.zones[0].distanceM).toBeGreaterThan(80);
    expect(result.zones[1].distanceM).toBeGreaterThan(80);
    expect(result.zones[1].averageHeartRateBpm).toBe(139);
  });
});

describe("route exploration", () => {
  it("resamples sparse GPS segments into 250 metre cells", () => {
    const route: RoutePoint[] = [
      { latitude: 41.38, longitude: 2.15, elevationM: 20, timestamp: null },
      { latitude: 41.38, longitude: 2.165, elevationM: 20, timestamp: null },
    ];
    expect(routeCells(route).size).toBeGreaterThanOrEqual(5);
  });
});

describe("dashboard outdoor totals", () => {
  it("separates indoor sessions and computes outdoor averages", () => {
    expect(dashboardTotals([
      activity({ id: "a", durationS: 3600, elevationGainM: 100, energyKcal: 400 }),
      activity({ id: "b", durationS: 7200, elevationGainM: 300, energyKcal: 800 }),
      activity({ id: "indoor", indoor: 1, distanceM: 34500, durationS: 9000, elevationGainM: 999, energyKcal: 2000 }),
      activity({ id: "indoor-no-distance", indoor: 1, distanceM: null }),
    ])).toMatchObject({ rides: 2, distanceM: 20000, durationS: 10800, elevationGainM: 400, energyKcal: 1200, indoorRides: 2, indoorDistanceM: 34500, averageDurationS: 5400, averageElevationGainM: 200, averageEnergyKcal: 600 });
  });
  it("does not treat missing metrics as zero in averages", () => {
    expect(dashboardTotals([activity({ elevationGainM: null, energyKcal: null }), activity({ elevationGainM: 0, energyKcal: 600 })])).toMatchObject({ averageElevationGainM: 0, averageEnergyKcal: 600 });
  });
  it("handles empty and indoor-only periods", () => {
    for (const rows of [[], [activity({ indoor: 1 })]]) {
      expect(dashboardTotals(rows)).toMatchObject({ rides: 0, distanceM: 0, durationS: 0, energyKcal: 0, elevationGainM: 0, averageDurationS: null, averageElevationGainM: null, averageEnergyKcal: null });
    }
  });
});


describe("training time averages", () => {
  const timezone = "Europe/Madrid";
  it("counts empty calendar weeks and includes indoor training", () => {
    const result = trainingTimeAverages([
      activity({ startAt: "2026-01-05T10:00:00Z", durationS: 7200 }),
      activity({ startAt: "2026-01-19T10:00:00Z", durationS: 3600, indoor: 1 }),
    ], "2026-01-05T00:00:00Z", "2026-01-25T20:00:00Z", timezone);
    expect(result).toMatchObject({ weeklyHours: 1, monthlyHours: 3, yearlyHours: 3 });
  });
  it("counts partial months and years across a local year boundary", () => {
    const result = trainingTimeAverages([activity({ durationS: 7200 })],
      "2025-12-31T12:00:00Z", "2025-12-31T23:30:00Z", timezone);
    expect(result).toMatchObject({ weeklyHours: 2, monthlyHours: 1, yearlyHours: 1 });
  });
  it("counts weeks across daylight saving without fractional weeks", () => {
    expect(trainingTimeAverages([activity({ durationS: 7200 })],
      "2026-03-23T00:00:00Z", "2026-04-05T20:00:00Z", timezone).weeklyHours).toBe(1);
  });
  it("distinguishes missing durations from an empty period", () => {
    expect(trainingTimeAverages([activity({ durationS: null })],
      "2026-01-01", "2026-01-31", timezone).weeklyHours).toBeNull();
    expect(trainingTimeAverages([], "2026-01-01", "2026-01-31", timezone).weeklyHours).toBe(0);
  });
});
