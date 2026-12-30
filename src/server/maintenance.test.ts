import { createHash } from "node:crypto";
import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { beforeAll, beforeEach, afterAll, it, expect } from "vitest";
import type Database from "better-sqlite3";
import { testRide } from "./calibration.fixtures.js";
let db: Database.Database;
let app: FastifyInstance;
let bikes: typeof import("./bikes.js");
let activities: typeof import("./activities.js");
let merges: typeof import("./activityMergeStore.js");
const headers = { cookie: "bike_session=maintenance-test" };
const component = { name: "Cadena", category: "Transmisión", model: "", startedOn: "2026-09-20", initialKm: 100, initialHours: 2, intervalKm: 110, intervalHours: null, intervalDays: null, notes: "", retired: false };
const event = { kind: "service", performedOn: "2026-09-24", description: "Limpieza", costCents: 1200, notes: "" };
const request = (method: "POST" | "PUT" | "DELETE", url: string, payload?: object) => app.inject({ method, url, headers, payload });
let bikeId: string;
const base = () => `/api/bikes/${bikeId}/maintenance`;
async function addComponent(extra = {}) { const r = await request("POST", `${base()}/components`, { ...component, ...extra }); expect(r.statusCode).toBe(201); return r.json().id as string; }
async function list() { const r = await app.inject({ url: base(), headers }); expect(r.statusCode).toBe(200); return r.json(); }
function ride(day: number, distance: number | null = 10000, hour = "10") {
  const r = testRide(1800); r.sourceId = `maintenance-${day}-${hour}`;
  r.startAt = `2026-09-${day}T${hour}:00:00Z`; r.endAt = `2026-09-${day}T${hour}:30:00Z`; r.route = []; r.series.heartRate = [];
  r.distanceM.value = distance; r.distanceM.origin = distance === null ? "unavailable" : "apple";
  activities.upsertActivity("maintenance-import", r, { skipEffects: true });
  const id = (db.prepare("SELECT id FROM activities WHERE source_id=?").get(r.sourceId) as { id: string }).id;
  bikes.assignBikes([id], bikeId); return id;
}
beforeAll(async () => {
  process.env.DATABASE_PATH = ":memory:"; process.env.OPENAI_API_KEY = "";
  ({ db } = await import("./db.js")); bikes = await import("./bikes.js"); activities = await import("./activities.js"); merges = await import("./activityMergeStore.js");
  app = Fastify(); await app.register(cookie);
  // The bike router owns the maintenance endpoints too.
  await bikes.registerBikeRoutes(app); await app.ready();
});
beforeEach(() => {
  db.exec("DELETE FROM activities; UPDATE bike_defaults SET outdoor_bike_id=NULL,indoor_bike_id=NULL; DELETE FROM bikes; DELETE FROM import_runs; DELETE FROM sessions;");
  db.prepare("INSERT INTO import_runs(id,status,started_at) VALUES ('maintenance-import','complete',?)").run(new Date().toISOString());
  db.prepare("INSERT INTO sessions(token_hash,created_at,expires_at) VALUES (?,?,?)").run(createHash("sha256").update("maintenance-test").digest("hex"), new Date().toISOString(), "2099-01-01T00:00:00Z");
  bikeId = bikes.saveBike(null, { name: "Gravel", brand: null, model: null, type: null, archived: false }).id;
});
afterAll(async () => { await app.close(); db.close(); });
it("protects every endpoint and validates dates, numbers and ownership", async () => {
  expect((await app.inject({ url: base() })).statusCode).toBe(401);
  for (const extra of [{ startedOn: "2026-02-30" }, { initialKm: -1 }, { name: " " }, { intervalKm: 0 }, { startedOn: "2099-01-01" }]) expect((await request("POST", `${base()}/components`, { ...component, ...extra })).statusCode).toBe(400);
  const id = await addComponent();
  expect((await request("POST", `${base()}/components/${id}/events`, { ...event, performedOn: "2026-09-01" })).statusCode).toBe(400);
  expect((await request("POST", `/api/bikes/missing/maintenance/components/${id}/events`, event)).statusCode).toBe(404);
  for (const [method, url, payload] of [["POST", `${base()}/components`, component], ["PUT", `${base()}/components/${id}`, component], ["POST", `${base()}/components/${id}/events`, event], ["DELETE", `${base()}/components/${id}/events/missing`, undefined]] as const) expect((await app.inject({ method, url, payload })).statusCode).toBe(401);
});
it("counts assigned rides from start date with previous usage and independently resets service and replacement", async () => {
  ride(19); ride(23); ride(25);
  const id = await addComponent(); const second = await addComponent({ name: "Cassette" });
  let data = await list(); expect(data.components.find((c: {id: string}) => c.id === id)).toMatchObject({ usage: { km: 120, hours: 3 }, status: "due" });
  const saved = await request("POST", `${base()}/components/${id}/events`, event); expect(saved.statusCode).toBe(201);
  data = await list(); expect(data.totalCostCents).toBe(1200);
  expect(data.components.find((c: {id: string}) => c.id === id)).toMatchObject({ usage: { km: 120 }, sinceService: { km: 10 }, status: "ok" });
  expect(data.components.find((c: {id: string}) => c.id === second).sinceService.km).toBe(120);
  const replaced = await request("POST", `${base()}/components/${id}/events`, { ...event, kind: "replacement", performedOn: "2026-09-25" });
  expect(replaced.statusCode).toBe(201);
  data = await list(); expect(data.components.find((c: {id: string}) => c.id === id)).toMatchObject({ usage: { km: 10 }, sinceService: { km: 10 }, events: expect.any(Array) });
  expect((await request("DELETE", `${base()}/components/${id}/events/${replaced.json().id}`)).statusCode).toBe(200);
  expect((await list()).components.find((c: {id: string}) => c.id === id).usage.km).toBe(120);
});
it("preserves history on retirement and permits correction of an event", async () => {
  const id = await addComponent();
  const e = (await request("POST", `${base()}/components/${id}/events`, event)).json();
  expect((await request("PUT", `${base()}/components/${id}/events/${e.id}`, { ...event, costCents: 500, kind: "note" })).statusCode).toBe(200);
  expect((await request("PUT", `${base()}/components/${id}`, { ...component, retired: true })).statusCode).toBe(200);
  const data = await list(); expect(data.totalCostCents).toBe(500); expect(data.components[0].events).toHaveLength(1); expect(data.components[0].status).toBe("retired");
});
it("counts merged originals once and flags missing measurements", async () => {
  const ids = [ride(23), ride(23, 10000, "12")]; await addComponent({ initialKm: 0, initialHours: 0 });
  merges.createMerge(ids);
  expect((await list()).components[0].usage.km).toBe(20);
  ride(25, null);
  expect((await list()).components[0].usage.missingDistanceRides).toBe(1);
});
it("warns at 80 percent and supports hours and elapsed days independently", async () => {
  await addComponent({ initialKm: 80, intervalKm: 100 }); expect((await list()).components[0].status).toBe("soon");
  const id = (await list()).components[0].id;
  await request("PUT", `${base()}/components/${id}`, { ...component, intervalKm: null, intervalHours: 2 }); expect((await list()).components[0].status).toBe("due");
  await request("PUT", `${base()}/components/${id}`, { ...component, intervalKm: null, intervalDays: 1 }); expect((await list()).components[0].status).toBe("due");
});
it("keeps indoor estimates after merging workouts and clearing the cache", async () => {
  const { invalidateEquivalentDistanceCache } = await import("./equivalentDistanceStore.js");
  function insertEstimatedRide(sourceId: string, startAt: string, indoor: boolean) {
    const r = testRide(600); const offset = Date.parse(startAt) - Date.parse(r.startAt);
    r.sourceId = sourceId; r.startAt = startAt; r.endAt = new Date(Date.parse(startAt) + 600000).toISOString(); r.indoor = indoor;
    r.distanceM = { value: null, origin: "unavailable" };
    r.route = indoor ? [] : r.route.map(p => ({ ...p, elevationM: 100, timestamp: new Date(Date.parse(p.timestamp!) + offset).toISOString() }));
    r.series.heartRate = Array.from({ length: 21 }, (_, i) => ({ timestamp: new Date(Date.parse(startAt) + i * 30000).toISOString(), value: 120 }));
    activities.upsertActivity("maintenance-import", r, { skipEffects: true });
    const id = (db.prepare("SELECT id FROM activities WHERE source_id=?").get(sourceId) as { id: string }).id;
    if (indoor) bikes.assignBikes([id], bikeId);
    return id;
  }
  for (const d of [20, 21, 22]) insertEstimatedRide(`reference-${d}`, `2026-09-${d}T10:00:00Z`, false);
  const ids = [insertEstimatedRide("indoor-a", "2026-09-23T10:00:00Z", true), insertEstimatedRide("indoor-b", "2026-09-23T12:00:00Z", true)];
  await addComponent({ initialKm: 0, initialHours: 0 });
  const before = (await list()).components[0].usage;
  expect(before.km).toBeGreaterThan(0); expect(before.estimatedRides).toBe(2);
  merges.createMerge(ids); invalidateEquivalentDistanceCache();
  expect((await list()).components[0].usage).toEqual(before);
});
it("recounts assignments and preserves date boundaries in Madrid", async () => {
  const id = ride(23); const other = bikes.saveBike(null, { name: "Otra", brand: null, model: null, type: null, archived: false });
  await addComponent({ startedOn: "2026-09-24", initialKm: 0, initialHours: 0 });
  expect((await list()).components[0].usage.km).toBe(0);
  db.prepare("UPDATE activities SET start_at=? WHERE id=?").run("2026-09-23T23:30:00Z", id);
  expect((await list()).components[0].usage.km).toBe(10);
  bikes.assignBikes([id], other.id);
  expect((await list()).components[0].usage.km).toBe(0);
});
