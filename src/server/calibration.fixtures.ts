import type { NormalizedCyclingActivityV1 } from "../shared/contracts.js";
const start = Date.parse("2026-09-23T10:00:00Z");
const at = (s: number) => new Date(start + s * 1_000).toISOString();
const metric = (value: number | null) => ({ value, origin: value === null ? "unavailable" as const : "apple" as const });
export function testRide(duration = 1_800): NormalizedCyclingActivityV1 {
  return {
    schemaVersion: "apple-health-cycling/v1", sourceId: "ride-1", sourceName: "test", title: "Bajada al mar", startAt: at(0), endAt: at(duration), timezone: "Europe/Madrid", indoor: false,
    durationS: metric(duration), movingTimeS: metric(duration), distanceM: metric(duration * 5), energyKcal: metric(null), elevationGainM: metric(100),
    averageSpeedMps: metric(5), maximumSpeedMps: metric(8), averageHeartRateBpm: metric(140), maximumHeartRateBpm: metric(170), averagePowerW: metric(null), maximumPowerW: metric(null), averageCadenceRpm: metric(null), maximumCadenceRpm: metric(null),
    route: Array.from({ length: duration / 10 + 1 }, (_, i) => ({ latitude: 41, longitude: 2 + i * 0.0006, timestamp: at(i * 10), elevationM: 200 - i * 0.5 })),
    series: { heartRate: Array.from({ length: duration / 60 }, (_, i) => ({ timestamp: at(i * 60), value: 140 })), speed: [], cadence: [], power: [] }, warnings: [],
  };
}
