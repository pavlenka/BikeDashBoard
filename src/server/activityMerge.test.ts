import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import type Database from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { ActivityMergePreview, NormalizedCyclingActivityV1 } from "../shared/contracts.js";
import { combineActivities } from "./activityMerge.js";
import { testRide } from "./calibration.fixtures.js";
import { splitSegments } from "../shared/segments.js";
import { createSegmentedRoutePreview, createSpeedRoutePreview } from "./routePreview.js";
import { buildSpeedSegments } from "../client/lib/routeSpeed.js";

let db: Database.Database;
let app: FastifyInstance;
let activities: typeof import("./activities.js");
let store: typeof import("./activityMergeStore.js");
let analytics: typeof import("./analytics.js");
let analysis: typeof import("./activityAnalysis.js");
const headers = { cookie: "bike_session=merge-test" };
function ride(index: number, duration = 1800) {
  const activity = testRide(duration);
  const shift = (value: string) => new Date(Date.parse(value) + index * 3600_000).toISOString();
  activity.sourceId = `part-${index}`; activity.title = `Tramo ${index + 1}`;
  activity.startAt = shift(activity.startAt); activity.endAt = shift(activity.endAt);
  activity.route = activity.route.map((point) => ({ ...point, longitude: point.longitude + index * 2, timestamp: shift(point.timestamp!) }));
  activity.series.heartRate = activity.series.heartRate.map((point) => ({ ...point, timestamp: shift(point.timestamp) }));
  return activity;
}
const post = (url: string, payload: unknown = {}) => app.inject({ method: "POST", url, headers, payload: payload as object });
const detail = async (id: string) => (await app.inject({ url: `/api/activities/${id}`, headers })).json<NormalizedCyclingActivityV1>();
function insert(activity: NormalizedCyclingActivityV1) {
  activities.upsertActivity("import", activity);
  return (db.prepare("SELECT id FROM activities WHERE source_id=?").get(activity.sourceId) as { id: string }).id;
}
const originals = () => [insert(ride(0)), insert(ride(1))];

beforeAll(async () => {
  process.env.DATABASE_PATH = ":memory:";
  process.env.OPENAI_API_KEY = "";
  process.env.HEALTH_AUTO_EXPORT_TOKEN = "merge-hae-test";
  ({ db } = await import("./db.js"));
  activities = await import("./activities.js"); store = await import("./activityMergeStore.js");
  analytics = await import("./analytics.js"); analysis = await import("./activityAnalysis.js");
  app = Fastify(); await app.register(cookie);
  await activities.registerActivityRoutes(app); await analytics.registerAnalyticsRoutes(app);
  const { registerHealthAutoExportRoutes } = await import("./healthAutoExport.js");
  await registerHealthAutoExportRoutes(app); await app.ready();
});
beforeEach(() => {
  db.exec("DELETE FROM planned_sessions; DELETE FROM training_plans; DELETE FROM coach_calibrations; DELETE FROM activities; DELETE FROM import_runs; DELETE FROM excluded_activities; DELETE FROM sessions;");
  db.prepare("INSERT INTO sessions(token_hash,created_at,expires_at) VALUES (?,?,?)").run(createHash("sha256").update("merge-test").digest("hex"), new Date().toISOString(), "2099-01-01T00:00:00Z");
  db.prepare("INSERT INTO import_runs(id,status,started_at) VALUES ('import','complete',?)").run(new Date().toISOString());
  db.prepare("UPDATE analytics_preferences SET timezone='Europe/Madrid',maximum_heart_rate_bpm=184,resting_heart_rate_bpm=60 WHERE id=1").run();
  analytics.invalidateAnalyticsCache();
});
afterAll(async () => { await app.close(); db.close(); });

describe("reversible activity merging", () => {
  it("retains a manual GPX repair through reimports and refreshes its merged ride without replacing physiology", async () => {
    const original = ride(0);
    const ids = [insert(original), insert(ride(1))];
    const { id } = store.createMerge(ids);
    const secondBefore = await detail(id);
    const corrected = structuredClone(original);
    corrected.distanceM = { value: 12000, origin: "calculated" };
    corrected.route[1].longitude += 0.01;
    corrected.warnings = ["Tramo recuperado de GPX; pulso parcial."];
    db.prepare("INSERT INTO activity_route_repairs VALUES (?,?,?,?,?)").run(ids[0], gzipSync(JSON.stringify(corrected)), gzipSync(JSON.stringify(original)), "{}", new Date().toISOString());
    original.series.heartRate[0].value = 145;
    original.energyKcal = { value: 450, origin: "apple" };
    insert(original);
    const repaired = await detail(id);
    expect(repaired.distanceM.value).toBe(21000);
    expect(repaired.route[1].longitude).toBe(corrected.route[1].longitude);
    expect(repaired.series.heartRate[0].value).toBe(145);
    expect(repaired.warnings).toContain(corrected.warnings[0]);
    expect(repaired.merge?.parts[1]).toEqual(secondBefore.merge?.parts[1]);
    insert(original);
    expect(await detail(id)).toEqual(repaired);
    expect(analytics.dashboardSummary({}).rides).toBe(1);
    const child = JSON.parse(gunzipSync((db.prepare("SELECT payload_gzip FROM activity_payloads WHERE activity_id=?").get(ids[0]) as { payload_gzip: Buffer }).payload_gzip).toString());
    expect(child.energyKcal).toEqual(original.energyKcal);
    expect(child.series.heartRate).toEqual(original.series.heartRate);
    const shifted = structuredClone(original); shifted.endAt = new Date(Date.parse(original.endAt) + 1000).toISOString();
    expect(() => insert(shifted)).toThrow("manual_route_repair_time_mismatch");
    expect(await detail(id)).toEqual(repaired);
  });
  it("authenticates every new endpoint", async () => {
    for (const url of ["/api/activities/merge-preview", "/api/activities/merge", "/api/activities/x/unmerge"]) expect((await app.inject({ method: "POST", url, payload: {} })).statusCode).toBe(401);
    expect((await app.inject({ url: "/api/activities/x/merge-candidates" })).statusCode).toBe(401);
  });
  it("previews and joins three unordered recordings as one ride, then restores their IDs", async () => {
    const ids = [insert(ride(2)), ...originals()];
    const preview = (await post("/api/activities/merge-preview", { activityIds: ids })).json<ActivityMergePreview>();
    expect(preview.activity.merge?.parts.map((part) => part.id)).toEqual([ids[1], ids[2], ids[0]]);
    expect(preview.activity.durationS.value).toBe(5400); expect(preview.activity.merge?.gapDurationS).toBe(3600);
    expect(analytics.dashboardSummary({}).rides).toBe(3);
    const result = await post("/api/activities/merge", { activityIds: ids, revision: preview.revision });
    expect(result.statusCode).toBe(200); const { id } = result.json();
    expect(analytics.dashboardSummary({})).toMatchObject({ rides: 1, durationS: 5400, distanceM: 27000 });
    const list = (await app.inject({ url: "/api/activities", headers })).json();
    expect(list).toHaveLength(1); expect(list[0].routePreviewSegments).toHaveLength(3);
    expect((await app.inject({ url: `/api/activities/${ids[0]}`, headers })).statusCode).toBe(404);
    expect((await detail(id)).merge?.parts).toHaveLength(3);
    expect((await post(`/api/activities/${id}/unmerge`)).statusCode).toBe(200);
    expect(analytics.dashboardSummary({}).rides).toBe(3);
    expect((await app.inject({ url: "/api/activities", headers })).json().map((r: { id: string }) => r.id).sort()).toEqual(ids.sort());
  });
  it("rejects invalid, mixed, overlapping and already merged selections without writes", async () => {
    const ids = originals();
    for (const activityIds of [null, [], [ids[0]], [ids[0], ids[0]], [ids[0], "missing"]]) expect((await post("/api/activities/merge", { activityIds })).statusCode).toBeGreaterThanOrEqual(400);
    const overlapping = ride(0); overlapping.sourceId = "overlap";
    expect((await post("/api/activities/merge", { activityIds: [ids[0], insert(overlapping)] })).json().error).toBe("merge_overlapping");
    const indoor = ride(3); indoor.indoor = true;
    expect((await post("/api/activities/merge", { activityIds: [ids[0], insert(indoor)] })).json().error).toBe("merge_different_types");
    expect((await post("/api/activities/merge", { activityIds: [ids[0], insert(ride(24))] })).json().error).toBe("merge_different_days");
    const { id } = store.createMerge(ids);
    expect((await post("/api/activities/merge", { activityIds: [id, insert(ride(4))] })).json().error).toBe("already_merged");
  });
  it("uses the configured local day and includes recordings without GPS", () => {
    db.prepare("UPDATE analytics_preferences SET timezone='America/New_York' WHERE id=1").run();
    const a = ride(13); const b = ride(15); b.route = [];
    const ids = [insert(a), insert(b)];
    expect(store.mergeCandidates(ids[0]).map((p) => p.id)).toEqual(ids);
    const preview = store.mergePreview(ids);
    expect(preview.activity.warnings.join(" ")).toContain("sin GPS");
    expect(preview.activity.timezone).toBe("America/New_York");
  });
  it("invalidates a preview changed by synchronization", async () => {
    const ids = originals(); const preview = store.mergePreview(ids);
    const corrected = ride(0); corrected.distanceM.value = 15000; insert(corrected);
    expect((await post("/api/activities/merge", { activityIds: ids, revision: preview.revision })).json().error).toBe("merge_preview_changed");
    expect(analytics.dashboardSummary({}).rides).toBe(2);
  });
  it("updates a hidden original and its parent without duplicates, then undoes to latest data", async () => {
    const ids = originals(); const { id } = store.createMerge(ids);
    const corrected = ride(0); corrected.distanceM.value = 12000;
    insert(corrected); insert(corrected);
    expect(analytics.dashboardSummary({})).toMatchObject({ rides: 1, distanceM: 21000 });
    expect((await detail(id)).distanceM.value).toBe(21000);
    store.unmergeActivity(id); expect((await detail(ids[0])).distanceM.value).toBe(12000);
  });
  it("keeps the last valid union when corrections overlap and clears the warning after repair", async () => {
    const ids = originals(); const { id } = store.createMerge(ids);
    const corrected = ride(0, 4000); insert(corrected);
    expect((await detail(id)).merge?.reviewReason).toBe("merge_overlapping");
    expect((await detail(id)).durationS.value).toBe(3600);
    insert(ride(0)); expect((await detail(id)).merge?.reviewReason).toBeNull();
  });
  it("protects unions and originals when a complete ZIP omits all of them", async () => {
    const ids = originals(); const { id } = store.createMerge(ids); insert(ride(3));
    const run = (await post("/api/imports", { expectedCount: 0 })).json().id;
    expect((await post(`/api/imports/${run}/finalize`)).statusCode).toBe(200);
    expect(analytics.dashboardSummary({}).rides).toBe(1);
    store.unmergeActivity(id); expect(analytics.dashboardSummary({}).rides).toBe(2);
  });
  it("updates the union through both ZIP and Health Auto Export HTTP endpoints", async () => {
    const ids = originals(); const { id } = store.createMerge(ids);
    const corrected = ride(0); corrected.distanceM.value = 14000;
    const run = (await post("/api/imports", { expectedCount: 1 })).json().id;
    expect((await post(`/api/imports/${run}/activities`, { activities: [corrected] })).statusCode).toBe(200);
    expect((await post(`/api/imports/${run}/finalize`)).statusCode).toBe(200);
    expect((await detail(id)).distanceM.value).toBe(23000);
    const payload = { data: { workouts: [{ id: "part-1", name: "Cycling", start: "2026-09-23T11:00:00Z", end: "2026-09-23T11:30:00Z", duration: 1800, location: "Outdoor", distance: { qty: 12, units: "km" } }] } };
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await app.inject({ method: "POST", url: "/api/auto-export/workouts", headers: { authorization: "Bearer merge-hae-test" }, payload });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ created: 0, updated: 1 });
    }
    expect(analytics.dashboardSummary({})).toMatchObject({ rides: 1, distanceM: 26000 });
    store.unmergeActivity(id); expect((await detail(ids[1])).distanceM.value).toBe(12000);
  });
  it("survives reopening SQLite with membership and originals intact", async () => {
    const ids = originals(); const { id } = store.createMerge(ids);
    const { default: SQLite } = await import("better-sqlite3");
    const reopened = new SQLite(db.serialize());
    try {
      expect(reopened.prepare("SELECT id FROM visible_activities").all()).toEqual([{ id }]);
      expect(reopened.prepare("SELECT activity_id FROM activity_merge_parts").all()).toHaveLength(2);
      expect(reopened.prepare("SELECT count(*) n FROM activity_payloads").get()).toEqual({ n: 3 });
    } finally { reopened.close(); }
  });
  it("rolls back an unsuccessful undo without exposing originals", () => {
    const ids = originals(); const { id } = store.createMerge(ids);
    db.exec("CREATE TEMP TRIGGER reject_unmerge BEFORE DELETE ON activity_merges BEGIN SELECT RAISE(ABORT, 'undo failure'); END;");
    try { expect(() => store.unmergeActivity(id)).toThrow("undo failure"); } finally { db.exec("DROP TRIGGER reject_unmerge"); }
    expect(db.prepare("SELECT id FROM visible_activities").all()).toEqual([{ id }]);
    expect(db.prepare("SELECT count(*) n FROM activity_merge_parts").get()).toEqual({ n: 2 });
  });
  it("marks calibration for review while its original is hidden", async () => {
    const ids = originals();
    const calibration = await import("./calibrationStore.js");
    const evidence = calibration.analyzeStoredCalibration(ids[0]);
    db.prepare("INSERT INTO coach_calibrations(id,payload_json,created_at) VALUES ('cal',?,?)").run(JSON.stringify({ activityId: ids[0], evidence, needsReview: false }), new Date().toISOString());
    const { id } = store.createMerge(ids);
    expect(calibration.readCalibration()?.needsReview).toBe(true);
    expect(calibration.calibrationCandidates(new Date("2026-09-24T12:00:00Z")).some((part) => ids.includes(part.activityId))).toBe(false);
    store.unmergeActivity(id); expect(calibration.readCalibration()?.needsReview).toBe(false);
  });
  it("permanently excludes every component when deleting a union", () => {
    const ids = originals(); const { id } = store.createMerge(ids);
    expect(activities.excludeActivity(id)).toBe(true);
    expect(activities.upsertActivity("import", ride(0))).toBe("ignored");
    expect(activities.upsertActivity("import", ride(1))).toBe("ignored");
    expect(analytics.dashboardSummary({}).rides).toBe(0);
    expect(db.prepare("SELECT count(*) n FROM activity_merges").get()).toEqual({ n: 0 });
  });
  it("rolls back the entire merge if association storage fails", () => {
    const ids = originals();
    db.exec("CREATE TEMP TRIGGER reject_merge BEFORE INSERT ON activity_merge_parts BEGIN SELECT RAISE(ABORT, 'test failure'); END;");
    try { expect(() => store.createMerge(ids)).toThrow("test failure"); } finally { db.exec("DROP TRIGGER reject_merge"); }
    expect(analytics.dashboardSummary({}).rides).toBe(2);
    expect(db.prepare("SELECT count(*) n FROM activities").get()).toEqual({ n: 2 });
  });
  it("preserves planned-session links and check-ins through merge and undo", () => {
    const ids = originals();
    db.prepare("INSERT INTO training_plans(id,status,starts_on,ends_on,title,rationale,generated_by,created_at) VALUES ('plan','active','2026-09-20','2026-09-30','Plan','','deterministic',?)").run(new Date().toISOString());
    db.prepare("INSERT INTO planned_sessions(id,plan_id,scheduled_date,sport,title,description,duration_s,status,matched_activity_id,match_confidence) VALUES ('session','plan','2026-09-23','cycling','Salida','',1800,'completed',?,0.8)").run(ids[0]);
    db.prepare("INSERT INTO session_checkins(session_id,perceived_effort,fatigue,pain,pain_area,notes,created_at) VALUES ('session',4,2,0,'','Bien',?)").run(new Date().toISOString());
    const { id } = store.createMerge(ids);
    expect(db.prepare("SELECT matched_activity_id id FROM planned_sessions").get()).toEqual({ id });
    store.unmergeActivity(id);
    expect(db.prepare("SELECT matched_activity_id id,match_confidence confidence FROM planned_sessions").get()).toEqual({ id: ids[0], confidence: 0.8 });
    expect(db.prepare("SELECT notes FROM session_checkins").get()).toEqual({ notes: "Bien" });
  });
  it("persists boundaries in the compressed payload and excludes originals from analysis history", () => {
    const ids = originals(); const { id } = store.createMerge(ids);
    const row = db.prepare("SELECT payload_gzip payload FROM activity_payloads WHERE activity_id=?").get(id) as { payload: Buffer };
    const activity = JSON.parse(gunzipSync(row.payload).toString()) as NormalizedCyclingActivityV1;
    expect(splitSegments(activity.route)).toHaveLength(2);
    expect(analysis.readActivityAnalysisState(ids[0])).toBeNull();
    const context = analysis.buildActivityAnalysisContext(id);
    expect(context.comparisonActivityIds).not.toContain(ids[0]);
    expect(context.comparisonActivityIds).not.toContain(ids[1]);
  });
});

describe("merge measurements and recording boundaries", () => {
  it("weights means, preserves missing metrics and takes maxima", () => {
    const a = ride(0); const b = ride(1, 900);
    a.averageHeartRateBpm.value = 120; b.averageHeartRateBpm.value = 150; b.maximumSpeedMps.value = 12;
    b.distanceM.value = null; b.elevationGainM.value = null;
    const merged = combineActivities([{ id: "a", activity: a }, { id: "b", activity: b }], "Europe/Madrid", "merged");
    expect(merged.averageHeartRateBpm.value).toBe(130); expect(merged.maximumSpeedMps.value).toBe(12);
    expect(merged.energyKcal).toEqual({ value: null, origin: "unavailable" });
    expect(merged.averageSpeedMps.value).toBe(5); expect(merged.elevationGainM.value).toBe(100);
    expect(merged.warnings.join(" ")).toContain("parciales");
  });
  it("never bridges GPS gaps in previews, speed colors, exploration, heart-rate distance or analysis", () => {
    const a = ride(0); const b = ride(1);
    a.route = a.route.map((p) => ({ ...p, heartRateBpm: 140 })); b.route = b.route.map((p) => ({ ...p, heartRateBpm: 140 }));
    const merged = combineActivities([{ id: "a", activity: a }, { id: "b", activity: b }], "Europe/Madrid", "merged");
    expect(createSegmentedRoutePreview(merged.route)).toHaveLength(2);
    const speed = buildSpeedSegments(createSpeedRoutePreview(merged.route));
    expect(speed.segments.every((s) => Math.abs(s.coordinates[0][0] - s.coordinates.at(-1)![0]) < 1)).toBe(true);
    expect(analytics.routeCells(merged.route)).toEqual(new Set([...analytics.routeCells(a.route), ...analytics.routeCells(b.route)]));
    const preferences = { timezone: "Europe/Madrid", maximumHeartRateBpm: 184, restingHeartRateBpm: 60 };
    const zones = analytics.calculateActivityHeartRateZones(merged, preferences);
    expect(zones.totalSeconds).toBe(3600);
    expect(zones.totalDistanceM).toBeCloseTo(analytics.calculateActivityHeartRateZones(a, preferences).totalDistanceM + analytics.calculateActivityHeartRateZones(b, preferences).totalDistanceM);
    const distance = (v: NormalizedCyclingActivityV1) => analysis.buildTimeBuckets(v).reduce((sum, bucket) => sum + (bucket.distanceM ?? 0), 0);
    expect(Math.abs(distance(merged) - distance(a) - distance(b))).toBeLessThan(10);
  });
  it("does not count a short recording gap as heart-rate time", () => {
    const a = ride(0, 3590); const b = ride(1, 60);
    a.series.heartRate.push({ timestamp: new Date(Date.parse(a.startAt) + 3540_000).toISOString(), value: 140 });
    const merged = combineActivities([{ id: "a", activity: a }, { id: "b", activity: b }], "Europe/Madrid", "merged");
    const zones = analytics.calculateZoneSeconds(merged.series.heartRate, analytics.heartRateZones({ timezone: "Europe/Madrid", maximumHeartRateBpm: 184, restingHeartRateBpm: 60 }));
    expect(zones.reduce((sum, zone) => sum + zone.seconds, 0)).toBe(3650);
  });
  it("keeps untimed GPS points inside their own recording in analysis buckets", () => {
    const a = ride(0, 600); const b = ride(2, 600);
    a.route.forEach((point) => { point.timestamp = null; });
    b.route.forEach((point) => { point.timestamp = null; });
    const merged = combineActivities([{ id: "a", activity: a }, { id: "b", activity: b }], "Europe/Madrid", "merged");
    const buckets = analysis.buildTimeBuckets(merged);
    expect(buckets.filter((bucket) => bucket.startS! > 600 && bucket.startS! < 7200)).toHaveLength(0);
    expect(analysis.boundedRoute(merged.route, 10).filter((point) => "segmentStart" in point && point.segmentStart)).toHaveLength(2);
  });
  it("enforces the existing total point limit", () => {
    const a = ride(0); const b = ride(1); a.route = Array(250000).fill(a.route[0]);
    expect(() => combineActivities([{ id: "a", activity: a }, { id: "b", activity: b }], "Europe/Madrid", "merged")).toThrow("route_too_large");
  });
});
