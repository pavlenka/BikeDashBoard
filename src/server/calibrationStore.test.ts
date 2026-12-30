import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import type Database from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalibrationFeedback, CoachBootstrap, CoachCalibration } from "../shared/contracts.js";
import { testRide } from "./calibration.fixtures.js";

let db: Database.Database;
let store: typeof import("./calibrationStore.js");
let app: FastifyInstance;
const headers = { cookie: "bike_session=test-calibration" };
const feedback: CalibrationFeedback = { perceivedEffort: null, discomfort: "unknown", recoveredAfterMinutes: null, movementComfort: { squat: "unknown", hinge: "unknown", push: "unknown", pull: "unknown" }, notes: "Viento en contra, según recuerdo." };
const now = new Date("2026-09-25T16:00:00Z");
const post = (payload: object) => app.inject({ method: "POST", url: "/api/coach/calibration", headers, payload });
const bootstrap = async () => (await app.inject({ url: "/api/coach/bootstrap", headers })).json<CoachBootstrap>();
const saveRoute = (changes = {}) => post({ source: "activity", activityId: "test-ride", feedback, guidedRun: null, ...changes });

beforeAll(async () => {
  process.env.DATABASE_PATH = ":memory:";
  process.env.OPENAI_API_KEY = "";
  ({ db } = await import("./db.js"));
  store = await import("./calibrationStore.js");
  const { registerCoachRoutes } = await import("./coach.js");
  app = Fastify(); await app.register(cookie); await registerCoachRoutes(app); await app.ready();
});
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(now);
  db.exec("DELETE FROM coach_calibrations; DELETE FROM coach_assessments; DELETE FROM coach_proposals; DELETE FROM planned_sessions; DELETE FROM training_plans; DELETE FROM activity_payloads; DELETE FROM activities; DELETE FROM import_runs; DELETE FROM sessions; DELETE FROM coaching_goals;");
  db.prepare("INSERT INTO sessions(token_hash,created_at,expires_at) VALUES (?,?,?)").run(createHash("sha256").update("test-calibration").digest("hex"), now.toISOString(), "2026-10-01T00:00:00Z");
  db.prepare("UPDATE coach_profile SET onboarding_complete=1, safety_answers='{}', weekly_minutes_available=240, available_days='[1,3,5,6]', preferred_ride_days='[3,6]' WHERE id=1").run();
  db.prepare("UPDATE analytics_preferences SET maximum_heart_rate_bpm=184,resting_heart_rate_bpm=60 WHERE id=1").run();
  db.prepare("INSERT INTO coaching_goals(id,kind,priority,title,notes,active,created_at,updated_at) VALUES ('goal','endurance','primary','Ganar fondo','',1,?,?)").run(now.toISOString(), now.toISOString());
  db.prepare("INSERT INTO import_runs(id,status,started_at) VALUES ('import','complete',?)").run(now.toISOString());
  const ride = testRide();
  db.prepare(`INSERT INTO activities(id,source_id,source_name,title,start_at,end_at,timezone,duration_s,moving_time_s,distance_m,seen_import_id,created_at,updated_at) VALUES ('test-ride',?,'test',?,?,?,?,?,?,?,'import',?,?)`)
    .run(ride.sourceId, ride.title, ride.startAt, ride.endAt, ride.timezone, ride.durationS.value, ride.movingTimeS.value, ride.distanceM.value, now.toISOString(), now.toISOString());
  db.prepare("INSERT INTO activity_payloads(activity_id,schema_version,payload_gzip) VALUES ('test-ride',?,?)").run(ride.schemaVersion, gzipSync(JSON.stringify(ride)));
});
afterAll(async () => { vi.useRealTimers(); await app.close(); db.close(); });

describe("persisted calibration and coaching readiness", () => {
  it("authenticates reads and writes", async () => {
    expect((await app.inject({ url: "/api/coach/calibration/candidates" })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/coach/calibration", payload: {} })).statusCode).toBe(401);
  });
  it("saves unknown sensations without fabricating RPE and unlocks an easy proposal", async () => {
    expect((await bootstrap()).readiness.ready).toBe(false);
    const response = await saveRoute(); expect(response.statusCode).toBe(200);
    expect(response.json<CoachCalibration>().feedback.perceivedEffort).toBeNull();
    expect((await bootstrap()).readiness).toMatchObject({ ready: true, conservative: true, calibrationSource: "activity" });
    const generated = await app.inject({ method: "POST", url: "/api/coach/plans/generate", headers, payload: {} });
    expect(generated.statusCode).toBe(200);
    const plan = generated.json().payload;
    expect(plan.sessions.filter((s: { sport: string; highStress: boolean; rpeTarget: number }) => s.sport === "cycling").every((s: { highStress: boolean; rpeTarget: number }) => !s.highStress && s.rpeTarget === 3)).toBe(true);
    expect(db.prepare("SELECT count(*) count FROM training_plans").get()).toEqual({ count: 0 });
  });
  it("recomputes on save rather than trusting client evidence", async () => {
    const ride = testRide(); ride.series.heartRate = [];
    db.prepare("UPDATE activity_payloads SET payload_gzip=?").run(gzipSync(JSON.stringify(ride)));
    const response = await saveRoute({ evidence: { status: "eligible" } });
    expect(response.statusCode).toBe(409);
    expect(store.readCalibration()).toBeNull();
  });
  it("marks a changed or deleted source for review without replacing an approved plan", async () => {
    await saveRoute();
    const generated = (await app.inject({ method: "POST", url: "/api/coach/plans/generate", headers, payload: {} })).json();
    expect((await app.inject({ method: "POST", url: `/api/coach/proposals/${generated.id}/approve`, headers, payload: {} })).statusCode).toBe(200);
    const activeId = (await bootstrap()).activePlan!.id;
    const ride = testRide(); ride.series.heartRate[0].value = 150;
    db.prepare("UPDATE activity_payloads SET payload_gzip=?").run(gzipSync(JSON.stringify(ride)));
    expect(store.readCalibration()?.needsReview).toBe(true);
    expect((await bootstrap()).readiness.ready).toBe(false);
    expect((await bootstrap()).activePlan?.id).toBe(activeId);
    db.prepare("DELETE FROM activities WHERE id='test-ride'").run();
    expect(store.readCalibration()?.needsReview).toBe(true);
    expect((await bootstrap()).activePlan?.id).toBe(activeId);
  });
  it("keeps discomfort and movement pain blocking plan generation", async () => {
    await saveRoute({ feedback: { ...feedback, discomfort: "yes" } });
    expect((await bootstrap()).readiness.ready).toBe(false);
    expect((await app.inject({ method: "POST", url: "/api/coach/plans/generate", headers, payload: {} })).statusCode).toBe(409);
    await saveRoute({ feedback: { ...feedback, movementComfort: { ...feedback.movementComfort, squat: "painful" } } });
    expect(store.readCalibration()?.safetyFlag).toBe(true);
  });
  it("rejects a pending proposal if new discomfort is reported before approval", async () => {
    await saveRoute();
    const proposal = (await app.inject({ method: "POST", url: "/api/coach/plans/generate", headers, payload: {} })).json();
    await saveRoute({ feedback: { ...feedback, discomfort: "yes" } });
    expect((await app.inject({ method: "POST", url: `/api/coach/proposals/${proposal.id}/approve`, headers, payload: {} })).statusCode).toBe(409);
    expect((await bootstrap()).activePlan).toBeNull();
  });
  it("does not clear an existing safety flag with unknown sensations", async () => {
    await saveRoute({ feedback: { ...feedback, discomfort: "yes" } });
    await saveRoute();
    expect((await bootstrap()).readiness.ready).toBe(false);
    await saveRoute({ feedback: { ...feedback, discomfort: "none", movementComfort: { squat: "comfortable", hinge: "comfortable", push: "comfortable", pull: "comfortable" } } });
    expect((await bootstrap()).readiness.ready).toBe(true);
  });
  it("retains legacy assessment compatibility", async () => {
    const response = await app.inject({ method: "POST", url: "/api/coach/assessment", headers, payload: { performedAt: now.toISOString(), durationS: 1800, averageHeartRateBpm: null, perceivedEffort: 5, recoveredAfterMinutes: null, movementComfort: { squat: "comfortable", hinge: "comfortable", push: "comfortable", pull: "comfortable" }, notes: "Anterior", safetyFlag: false } });
    expect(response.statusCode).toBe(200);
    expect((await bootstrap()).readiness).toMatchObject({ ready: true, conservative: false, calibrationSource: "legacy" });
    expect((await app.inject({ method: "POST", url: "/api/coach/plans/generate", headers, payload: {} })).statusCode).toBe(200);
  });
  it("requires explicit guided completion and validates associated timestamps", async () => {
    const guidedRun = { startedAt: testRide().startAt, endedAt: testRide().endAt, activeSeconds: 1800, completed: false };
    expect((await post({ source: "manual", activityId: null, feedback, guidedRun })).statusCode).toBe(400);
    guidedRun.completed = true;
    expect((await post({ source: "guided", activityId: "test-ride", feedback, guidedRun })).statusCode).toBe(200);
    guidedRun.startedAt = "2026-09-24T10:00:00Z"; guidedRun.endedAt = "2026-09-24T10:30:00Z";
    expect((await post({ source: "guided", activityId: "test-ride", feedback, guidedRun })).statusCode).toBe(409);
    const manual = await post({ source: "manual", activityId: null, feedback, guidedRun });
    expect(manual.statusCode).toBe(200); expect(manual.json().evidence).toBeNull();
  });
  it("rejects malformed feedback and short or future timer submissions", async () => {
    expect((await saveRoute({ feedback: { ...feedback, perceivedEffort: "6" } })).statusCode).toBe(400);
    expect((await saveRoute({ feedback: { ...feedback, movementComfort: {} } })).statusCode).toBe(400);
    expect(store.validGuidedRun({ completed: true, startedAt: now.toISOString(), endedAt: new Date(now.getTime() + 1_800_000).toISOString(), activeSeconds: 1800 })).toBe(false);
    expect(store.validGuidedRun({ completed: true, startedAt: testRide().startAt, endedAt: testRide().endAt, activeSeconds: 1799 })).toBe(false);
  });
  it("excludes old routes and keeps a corrupt candidate visible with a reason", async () => {
    db.prepare("UPDATE activity_payloads SET payload_gzip=?").run(Buffer.from("bad"));
    expect(store.calibrationCandidates(now)[0]).toMatchObject({ status: "unsuitable", reasons: ["No se pueden leer las muestras de esta salida."] });
    db.prepare("UPDATE activities SET start_at='2026-01-01T00:00:00Z'").run();
    expect(store.calibrationCandidates(now)).toEqual([]);
  });
});
