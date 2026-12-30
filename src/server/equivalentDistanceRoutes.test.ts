import { createHash } from "node:crypto";
import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import type Database from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { EquivalentDistanceEstimate, NormalizedCyclingActivityV1 } from "../shared/contracts.js";
import { testRide } from "./calibration.fixtures.js";

let db: Database.Database;
let app: FastifyInstance;
let activities: typeof import("./activities.js");
let mergeStore: typeof import("./activityMergeStore.js");
const token = "equivalent-distance-test";
const headers = { cookie: `bike_session=${token}` };

function ride(sourceId: string, startAt: string, duration = 600, indoor = false): NormalizedCyclingActivityV1 {
  const result = testRide(duration);
  const offset = Date.parse(startAt) - Date.parse(result.startAt);
  result.sourceId = sourceId;
  result.title = sourceId;
  result.startAt = startAt;
  result.endAt = new Date(Date.parse(startAt) + duration * 1_000).toISOString();
  result.indoor = indoor;
  result.distanceM = { value: null, origin: "unavailable" };
  result.route = indoor ? [] : result.route.map((point) => ({
    ...point,
    elevationM: 100,
    timestamp: new Date(Date.parse(point.timestamp!) + offset).toISOString(),
  }));
  result.series.heartRate = Array.from({ length: Math.floor(duration / 30) + 1 }, (_, index) => ({
    timestamp: new Date(Date.parse(startAt) + index * 30_000).toISOString(), value: 120,
  }));
  result.averageHeartRateBpm = { value: 120, origin: "apple" };
  result.durationS = { value: duration, origin: "apple" };
  return result;
}

function insert(activity: NormalizedCyclingActivityV1) {
  activities.upsertActivity("import", activity);
  return (db.prepare("SELECT id FROM activities WHERE source_id=?").get(activity.sourceId) as { id: string }).id;
}

beforeAll(async () => {
  process.env.DATABASE_PATH = ":memory:";
  process.env.OPENAI_API_KEY = "";
  ({ db } = await import("./db.js"));
  activities = await import("./activities.js");
  mergeStore = await import("./activityMergeStore.js");
  app = Fastify();
  await app.register(cookie);
  await activities.registerActivityRoutes(app);
  await app.ready();
});

beforeEach(() => {
  db.exec("DELETE FROM activities; DELETE FROM import_runs; DELETE FROM sessions;");
  db.prepare("INSERT INTO import_runs(id,status,started_at) VALUES ('import','complete',?)").run(new Date().toISOString());
  db.prepare("INSERT INTO sessions(token_hash,created_at,expires_at) VALUES (?,?,?)")
    .run(createHash("sha256").update(token).digest("hex"), new Date().toISOString(), "2099-01-01T00:00:00Z");
});

afterAll(async () => { await app.close(); db.close(); });

describe("endpoint de distancia equivalente", () => {
  it("excluye la distancia indoor del total y respeta el periodo consultado", async () => {
    for (const [sourceId, startAt, indoor, distanceM] of [
      ["indoor-current", "2026-09-23T10:00:00.000Z", true, 900],
      ["outdoor-current", "2026-09-23T12:00:00.000Z", false, 1800],
      ["indoor-previous", "2026-09-22T10:00:00.000Z", true, 600],
    ] as const) {
      const activity = ride(sourceId, startAt, 180, indoor);
      activity.distanceM = { value: distanceM, origin: "apple" };
      insert(activity);
    }
    const all = (await app.inject({ url: "/api/dashboard/summary", headers })).json();
    expect(all.distanceM).toBe(1800);
    expect(all.rides).toBe(1);
    expect(all.indoorRides).toBe(2);
    expect(all.indoorDistanceM).toBe(1500);
    const filtered = (await app.inject({ url: "/api/dashboard/summary?from=2026-09-23T00:00:00.000Z", headers })).json();
    expect(filtered.distanceM).toBe(1800);
    expect(filtered.rides).toBe(1);
    expect(filtered.indoorRides).toBe(1);
    expect(filtered.indoorDistanceM).toBe(900);
    const listed = (await app.inject({ url: "/api/activities", headers })).json<Array<{ indoor: boolean }>>();
    expect(listed.filter((activity) => activity.indoor)).toHaveLength(2);
  });

  it("muestra la ubicación habitual solo como referencia cuando la actividad no tiene GPS", async () => {
    const withoutGps = insert(ride("no-gps-target", "2026-09-23T10:00:00.000Z", 180, true));
    const withGps = insert(ride("gps-target", "2026-09-22T10:00:00.000Z"));
    const expectedLocation = {
      latitude: 41.3757,
      longitude: 2.1033,
      label: "Casa · Avinguda de Tomàs Giménez 9, 08906 L'Hospitalet de Llobregat",
    };

    expect((await app.inject({ url: `/api/activities/${withoutGps}` })).statusCode).toBe(401);
    const detail = await app.inject({ url: `/api/activities/${withoutGps}`, headers });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().route).toEqual([]);
    expect(detail.json().mapFallbackLocation).toEqual(expectedLocation);
    expect((await app.inject({ url: `/api/activities/${withGps}`, headers })).json().mapFallbackLocation).toBeNull();

    const summaries = (await app.inject({ url: "/api/activities", headers })).json<Array<{ id: string; mapFallbackLocation: unknown }>>();
    expect(summaries.find((summary) => summary.id === withoutGps)?.mapFallbackLocation).toEqual(expectedLocation);
    expect(summaries.find((summary) => summary.id === withGps)?.mapFallbackLocation).toBeNull();
    expect(db.prepare("SELECT distance_m distanceM, has_route hasRoute FROM activities WHERE id=?").get(withoutGps)).toEqual({ distanceM: null, hasRoute: 0 });
  });

  it("exige sesión y compara una fusión como una única salida de referencia", async () => {
    const target = insert(ride("indoor-target", "2026-09-23T10:00:00.000Z", 180, true));
    const first = insert(ride("merged-part-1", "2026-09-20T10:00:00.000Z"));
    const second = insert(ride("merged-part-2", "2026-09-20T13:00:00.000Z"));
    const otherA = insert(ride("reference-a", "2026-09-21T10:00:00.000Z"));
    const otherB = insert(ride("reference-b", "2026-09-22T10:00:00.000Z"));
    const mergedId = mergeStore.createMerge([first, second]).id;

    const url = `/api/activities/${target}/equivalent-distance`;
    expect((await app.inject({ url })).statusCode).toBe(401);
    const response = await app.inject({ url, headers });
    expect(response.statusCode).toBe(200);
    const result = response.json<EquivalentDistanceEstimate>();
    expect(result.status).toBe("estimated");
    expect(result.references.map((reference) => reference.activityId)).toEqual(expect.arrayContaining([mergedId, otherA, otherB]));
    expect(result.references).toHaveLength(3);
    expect(result.references.map((reference) => reference.activityId)).not.toContain(first);
    expect(result.references.map((reference) => reference.activityId)).not.toContain(second);
    expect(result.comparableBlockCount).toBe(16);
    expect(db.prepare("SELECT distance_m distanceM, has_route hasRoute FROM activities WHERE id=?").get(target)).toEqual({ distanceM: null, hasRoute: 0 });
    const detail = (await app.inject({ url: `/api/activities/${target}`, headers })).json();
    expect(detail.countedDistanceM).toBe(result.estimatedDistanceM);
    expect(detail.distanceEstimated).toBe(true);
    expect(detail.distanceM.value).toBeNull();
    const list = (await app.inject({ url: "/api/activities", headers })).json<Array<{ id: string; distanceM: number; distanceEstimated: boolean }>>();
    expect(list.find((item) => item.id === target)).toMatchObject({ distanceM: result.estimatedDistanceM, distanceEstimated: true });
    const summary = (await app.inject({ url: "/api/dashboard/summary", headers })).json();
    expect(summary.distanceM).toBe(0);
    expect(summary.indoorDistanceM).toBeCloseTo(result.estimatedDistanceM!);
    expect(summary.series.reduce((sum: number, item: { distanceM: number }) => sum + item.distanceM, 0)).toBeCloseTo(result.estimatedDistanceM!);

    const recorded = ride("indoor-target", "2026-09-23T10:00:00.000Z", 180, true);
    recorded.distanceM = { value: 900, origin: "apple" };
    insert(recorded);
    const updatedDetail = (await app.inject({ url: `/api/activities/${target}`, headers })).json();
    expect(updatedDetail.countedDistanceM).toBe(900);
    expect(updatedDetail.distanceEstimated).toBe(false);
    expect((await app.inject({ url: "/api/dashboard/summary", headers })).json().distanceM).toBe(0);
    expect((await app.inject({ url: "/api/dashboard/summary", headers })).json().indoorDistanceM).toBe(900);
  });

  it("returns not found for hidden originals and refuses outdoor activities", async () => {
    const indoor = insert(ride("target", "2026-09-23T10:00:00.000Z", 180, true));
    const first = insert(ride("hidden-part-a", "2026-09-20T10:00:00.000Z"));
    const second = insert(ride("hidden-part-b", "2026-09-20T13:00:00.000Z"));
    const outdoor = insert(ride("outdoor", "2026-09-22T10:00:00.000Z"));
    mergeStore.createMerge([first, second]);
    expect((await app.inject({ url: `/api/activities/${outdoor}/equivalent-distance`, headers })).statusCode).toBe(409);
    expect((await app.inject({ url: `/api/activities/${first}/equivalent-distance`, headers })).statusCode).toBe(404);
    expect((await app.inject({ url: "/api/activities/missing/equivalent-distance", headers })).statusCode).toBe(404);
    expect(indoor).toBeTruthy();
    expect((await app.inject({ url: `/api/activities/${indoor}`, headers })).json().countedDistanceM).toBeNull();
  });
});
