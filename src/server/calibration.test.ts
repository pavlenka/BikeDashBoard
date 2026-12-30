import { describe, expect, it } from "vitest";
import type { AnalyticsPreferences } from "../shared/contracts.js";
import { analyzeCalibrationActivity, rankCalibrationCandidates } from "./calibration.js";

const preferences: AnalyticsPreferences = { timezone: "Europe/Madrid", maximumHeartRateBpm: 184, restingHeartRateBpm: 60 };
import { testRide } from "./calibration.fixtures.js";
const start = Date.parse("2026-09-23T10:00:00Z");
const at = (s: number) => new Date(start + s * 1_000).toISOString();
const metric = (value: number | null) => ({ value, origin: value === null ? "unavailable" as const : "apple" as const });
const analyze = (ride = testRide(), prefs = preferences) => analyzeCalibrationActivity("id-1", ride, prefs);

describe("route calibration evidence", () => {
  it("accepts minute samples and finds a moving 12 minute block after warmup", () => {
    const result = analyze();
    expect(result.status).toBe("eligible");
    expect(result.heartRateCoverage).toBeCloseTo(1);
    expect(result.block).toMatchObject({ offsetS: 600, durationS: 720, averageHeartRateBpm: 140, movingFraction: 1, averagePowerW: null });
    expect(result.block!.zones.find((z) => z.zone === 2)?.seconds).toBe(720);
  });
  it("counts high pulse downhill and lower pulse uphill without inferring wind or effort", () => {
    const down = testRide(); down.series.heartRate.forEach((p) => { p.value = 165; });
    const up = testRide(); up.route.forEach((p, i) => { p.elevationM = 100 + i; });
    expect(analyze(down).block!.zones.find((z) => z.zone === 4)?.seconds).toBe(720);
    expect(analyze(up).block!.zones.find((z) => z.zone === 2)?.seconds).toBe(720);
    expect(analyze(down).block!.elevationChangeM).toBeLessThan(0);
    expect(analyze(up).block!.elevationChangeM).toBeGreaterThan(0);
  });
  it("deduplicates and sorts pulse samples without inflating coverage", () => {
    const ride = testRide(); ride.series.heartRate = [...ride.series.heartRate, ...ride.series.heartRate].reverse();
    const actual = analyze(ride); const expected = analyze();
    expect(actual.heartRateCoverage).toBe(expected.heartRateCoverage);
    expect(actual.block).toEqual(expected.block);
  });
  it("does not bridge missing pulse or treat averages as a series", () => {
    const missing = testRide(); missing.series.heartRate = [];
    expect(analyze(missing).status).toBe("unsuitable");
    const gap = testRide(); gap.series.heartRate = gap.series.heartRate.filter((p) => Date.parse(p.timestamp) < start + 900_000 || Date.parse(p.timestamp) > start + 1_200_000);
    expect(analyze(gap).block).toBeNull();
    const sparse = testRide(); sparse.series.heartRate = [sparse.series.heartRate[0]];
    expect(analyze(sparse).heartRateCoverage).toBeLessThan(0.1);
  });
  it("excludes stops, keeps clock time distinct, and accepts another continuous block", () => {
    const ride = testRide(2_400); ride.durationS = metric(2_100); ride.movingTimeS = metric(2_100);
    ride.route.forEach((p, i) => { if (i >= 60 && i <= 90) p.longitude = ride.route[59].longitude; });
    ride.series.heartRate = ride.series.heartRate.filter((p) => Date.parse(p.timestamp) < start + 600_000 || Date.parse(p.timestamp) >= start + 900_000);
    const result = analyze(ride);
    expect(result.status).toBe("eligible");
    expect(result.elapsedS).toBe(2_400); expect(result.durationS).toBe(2_100);
    expect(result.block!.offsetS).toBeGreaterThanOrEqual(900);
  });
  it("does not accept stationary pulse as continuous riding", () => {
    const ride = testRide(); ride.route.forEach((p) => { p.longitude = 2; });
    expect(analyze(ride).status).toBe("partial"); expect(analyze(ride).block).toBeNull();
  });
  it("uses speed without GPS; lacks movement evidence when both are missing", () => {
    const ride = testRide(); ride.route = [];
    expect(analyze(ride).status).toBe("partial");
    ride.series.speed = ride.series.heartRate.map((p) => ({ ...p, value: 5 }));
    expect(analyze(ride).status).toBe("eligible");
    expect(analyze(ride).block!.elevationChangeM).toBeNull();
  });
  it("does not require configured zones or optional sensors", () => {
    const result = analyze(testRide(), { ...preferences, maximumHeartRateBpm: null, restingHeartRateBpm: null });
    expect(result.status).toBe("eligible"); expect(result.block!.zones).toEqual([]);
  });
  it("rejects short rides and unstable pulse and ignores invalid samples", () => {
    expect(analyze(testRide(1_740)).status).toBe("unsuitable");
    const ride = testRide(); ride.series.heartRate.forEach((p, i) => { p.value = i % 2 ? 170 : 120; });
    expect(analyze(ride).block).toBeNull();
    const valid = testRide(); valid.series.heartRate.push({ timestamp: "bad", value: 140 }, { timestamp: at(0), value: 999 });
    expect(analyze(valid).block).toEqual(analyze().block);
  });
  it("ranks eligibility then coverage, stability, and recency; detects changes", () => {
    const eligible = analyze();
    const partial = { ...eligible, activityId: "partial", status: "partial" as const };
    const latest = { ...eligible, activityId: "latest", startAt: "2026-09-24T10:00:00Z" };
    expect(rankCalibrationCandidates([partial, eligible, latest]).map((v) => v.activityId)).toEqual(["latest", "id-1", "partial"]);
    const changed = testRide(); changed.series.heartRate[0].value = 150;
    expect(analyze(changed).fingerprint).not.toBe(eligible.fingerprint);
  });
});
