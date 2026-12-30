import { describe, expect, it } from "vitest";
import type { RoutePoint } from "./contracts.js";
import { buildRouteProfile, gradeColor, profileRange } from "./routeProfile.js";
function points(heights: Array<number | null>, offset = 0): RoutePoint[] {
  return heights.map((elevationM, i) => ({ latitude: 0, longitude: (i * 25 + offset) / 111319.490793, elevationM, timestamp: new Date(1_700_000_000_000 + i * 5000).toISOString() }));
}
describe("distance elevation profile", () => {
  it("measures a steady climb and descent with signed grade and chronological identifiers", () => {
    const route = points(Array.from({ length: 81 }, (_, i) => i <= 40 ? i * 2 : (80 - i) * 2));
    const result = buildRouteProfile(route);
    expect(result.distanceM).toBeCloseTo(2000, 3);
    expect(result.climbs.map(c => c.kind)).toEqual(["up", "down"]);
    expect(result.climbs[0].grade).toBeGreaterThan(7);
    expect(result.climbs[1].grade).toBeLessThan(-7);
    expect(result.samples.at(-1)!.ascentM).toBeCloseTo(77.6, 0);
    expect(result.samples.at(-1)!.descentM).toBeCloseTo(77.6, 0);
    expect(gradeColor(-12)).toBe("#80b52b");
    expect(gradeColor(4)).toBe("#efbd43");
    expect(gradeColor(9)).toBe("#ff8311");
    expect(gradeColor(12)).toBe("#bd343b");
  });
  it("never bridges recording cuts in distance, duration, altitude or climbs", () => {
    const a = points(Array.from({ length: 21 }, (_, i) => i * 2));
    const b = points(Array.from({ length: 21 }, (_, i) => 1000 + i * 2), 200000);
    b[0].segmentStart = true;
    b.forEach(p => { p.timestamp = new Date(Date.parse(p.timestamp!) + 86400_000).toISOString(); });
    const result = buildRouteProfile([...a, ...b]);
    expect(result.distanceM).toBeCloseTo(1000);
    expect(result.samples.at(-1)!.timeS).toBe(200);
    expect(result.samples.at(-1)!.ascentM).toBeCloseTo(80);
    expect(result.climbs).toHaveLength(2);
    expect(profileRange(result, 0, result.samples.length - 1)?.grade).toBeNull();
  });
  it("does not invent elevation through missing measurements", () => {
    const result = buildRouteProfile(points([10, 11, null, 500, 501]));
    expect(result.samples.at(-1)!.ascentM).toBeCloseTo(2);
    expect(new Set(result.samples.map(p => p.group)).size).toBe(2);
    expect(result.climbs).toEqual([]);
  });
  it("handles stationary points, missing time and empty routes", () => {
    const route = points([10, 10, 10]); route[1] = { ...route[0], timestamp: null };
    const result = buildRouteProfile(route);
    expect(result.completeTime).toBe(false);
    expect(profileRange(result, 0, result.samples.length - 1)?.durationS).toBeNull();
    expect(result.samples.every(p => Number.isFinite(p.elevationM) && (p.grade === null || Number.isFinite(p.grade)))).toBe(true);
    expect(buildRouteProfile([]).samples).toEqual([]);
  });
  it("suppresses alternating altitude noise and ignores short ramps", () => {
    const result = buildRouteProfile(points(Array.from({ length: 60 }, (_, i) => 100 + (i % 2 ? 2 : -2))));
    expect(result.climbs).toEqual([]);
    expect(result.samples.at(-1)!.ascentM).toBeLessThan(40);
  });
  it("selection computes recorded speed and elevation within a single segment", () => {
    const result = buildRouteProfile(points(Array.from({ length: 41 }, (_, i) => 100 + i * 2)));
    const range = profileRange(result, result.samples.length - 1, 0)!;
    expect(range.distanceM).toBeCloseTo(1000);
    expect(range.durationS).toBeCloseTo(200);
    expect(range.speedMps).toBeCloseTo(5);
    expect(range.grade).toBeCloseTo(8);
    expect(range.ascentM).toBeCloseTo(80);
  });
});
