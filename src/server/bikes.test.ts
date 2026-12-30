import { createHash } from "node:crypto";
import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import type Database from "better-sqlite3";
import { beforeAll, beforeEach, afterAll, describe, it, expect } from "vitest";
import type { BikeInput, BikesResponse, ActivitySummary, NormalizedCyclingActivityV1 } from "../shared/contracts.js";
import { testRide } from "./calibration.fixtures.js";
let db: Database.Database;
let app: FastifyInstance;
let bikes: typeof import("./bikes.js");
let activities: typeof import("./activities.js");
let merges: typeof import("./activityMergeStore.js");
const headers = { cookie: "bike_session=bikes-test" };
const input = (name: string): BikeInput => ({ name, brand: null, model: null, type: null, archived: false });
const put = (url: string, payload: object) => app.inject({ method: "PUT", url, headers, payload });
function ride(index: number, indoor = false, duration = 180) {
  const result = testRide(duration);
  const shift = (timestamp: string) => new Date(Date.parse(timestamp) + index * 3600000).toISOString();
  result.sourceId = `bike-test-${index}`;
  result.indoor = indoor;
  result.startAt = shift(result.startAt); result.endAt = shift(result.endAt);
  result.route = indoor ? [] : result.route.map(point => ({ ...point, timestamp: shift(point.timestamp!) }));
  result.series.heartRate = result.series.heartRate.map(point => ({ ...point, timestamp: shift(point.timestamp) }));
  return result;
}
function insert(activity: NormalizedCyclingActivityV1) {
  activities.upsertActivity("import", activity, { skipEffects: true });
  return (db.prepare("SELECT id FROM activities WHERE source_id=?").get(activity.sourceId) as { id: string }).id;
}
beforeAll(async () => {
  process.env.DATABASE_PATH = ":memory:"; process.env.OPENAI_API_KEY = "";
  ({ db } = await import("./db.js")); bikes = await import("./bikes.js"); activities = await import("./activities.js"); merges = await import("./activityMergeStore.js");
  app = Fastify(); await app.register(cookie); await bikes.registerBikeRoutes(app); await activities.registerActivityRoutes(app); await app.ready();
});
beforeEach(() => {
  db.exec("DELETE FROM activities; DELETE FROM excluded_activities; UPDATE bike_defaults SET outdoor_bike_id=NULL,indoor_bike_id=NULL; DELETE FROM bikes; DELETE FROM import_runs; DELETE FROM sessions;");
  db.prepare("INSERT INTO import_runs(id,status,started_at) VALUES ('import','complete',?)").run(new Date().toISOString());
  db.prepare("INSERT INTO sessions(token_hash,created_at,expires_at) VALUES (?,?,?)").run(createHash("sha256").update("bikes-test").digest("hex"), new Date().toISOString(), "2099-01-01T00:00:00Z");
});
afterAll(async () => { await app.close(); db.close(); });

describe("bicicletas y asignaciones persistentes", () => {
  it("exige autenticación y valida los datos", async () => {
    for (const [method, url, payload] of [["GET", "/api/bikes", undefined], ["POST", "/api/bikes", input("Bici")], ["PUT", "/api/bike-defaults", { outdoorBikeId: null, indoorBikeId: null }], ["PUT", "/api/activity-bikes", { activityIds: ["x"], bikeId: null }]] as const) expect((await app.inject({ method, url, payload })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/bikes", headers, payload: input("  ") })).statusCode).toBe(400);
    expect((await put("/api/activity-bikes", { activityIds: [], bikeId: null })).statusCode).toBe(400);
    expect((await put("/api/bike-defaults", { outdoorBikeId: "missing", indoorBikeId: null })).statusCode).toBe(404);
  });
  it("crea, edita, archiva y restaura sin perder historial; limpia las predeterminadas", async () => {
    const created = await app.inject({ method: "POST", url: "/api/bikes", headers, payload: input("  Gravel  ") });
    expect(created.statusCode).toBe(201); const bike = created.json(); expect(bike.name).toBe("Gravel");
    const id = insert(ride(0)); bikes.assignBikes([id], bike.id);
    bikes.saveBikeDefaults({ outdoorBikeId: bike.id, indoorBikeId: bike.id });
    expect((await put(`/api/bikes/${bike.id}`, { ...input("Gravel azul"), brand: "Marca", archived: true })).statusCode).toBe(200);
    expect(bikes.bikeDefaults()).toEqual({ outdoorBikeId: null, indoorBikeId: null });
    expect(bikes.activityBike(id)).toMatchObject({ name: "Gravel azul", archived: true });
    expect(bikes.listBikes().bikes[0].totals.rides).toBe(1);
    expect((await put("/api/activity-bikes", { activityIds: [id], bikeId: bike.id })).statusCode).toBe(409);
    expect((await put("/api/bike-defaults", { outdoorBikeId: bike.id, indoorBikeId: null })).statusCode).toBe(409);
    bikes.saveBike(bike.id, input("Gravel")); expect(bikes.listBikes().bikes[0].archived).toBe(false);
    expect(bikes.bikeDefaults().outdoorBikeId).toBeNull();
  });
  it("asigna predeterminadas por tipo solo al crear, conserva elecciones y sin asignar al reimportar", () => {
    const old = insert(ride(0));
    const outside = bikes.saveBike(null, input("Carretera")); const inside = bikes.saveBike(null, input("Rodillo"));
    bikes.saveBikeDefaults({ outdoorBikeId: outside.id, indoorBikeId: inside.id });
    const out = insert(ride(1)); const indoor = insert(ride(2, true));
    expect(bikes.activityBike(old)).toBeNull(); expect(bikes.activityBike(out)?.id).toBe(outside.id); expect(bikes.activityBike(indoor)?.id).toBe(inside.id);
    bikes.assignBikes([out], null); bikes.assignBikes([indoor], outside.id);
    bikes.saveBikeDefaults({ outdoorBikeId: inside.id, indoorBikeId: inside.id });
    insert(ride(0)); insert(ride(1)); insert(ride(2, true));
    expect(bikes.activityBike(old)).toBeNull(); expect(bikes.activityBike(out)).toBeNull(); expect(bikes.activityBike(indoor)?.id).toBe(outside.id);
    expect(bikes.activityBike(insert(ride(3)))?.id).toBe(inside.id);
  });
  it("las asignaciones en lote son atómicas y aparecen en detalle y filtros", async () => {
    const bike = bikes.saveBike(null, input("BTT")); const first = insert(ride(0)); const second = insert(ride(1));
    expect((await put("/api/activity-bikes", { activityIds: [first, "missing"], bikeId: bike.id })).statusCode).toBe(404);
    expect(bikes.activityBike(first)).toBeNull();
    expect((await put("/api/activity-bikes", { activityIds: [first, second], bikeId: bike.id })).json()).toEqual({ updated: 2 });
    expect((await app.inject({ url: `/api/activities/${first}`, headers })).json().bike.id).toBe(bike.id);
    const listed = (await app.inject({ url: `/api/activities?bikeId=${bike.id}`, headers })).json<ActivitySummary[]>(); expect(listed).toHaveLength(2); expect(listed[0].bike?.name).toBe("BTT");
    expect((await app.inject({ url: "/api/activities?bikeId=unassigned", headers })).json()).toHaveLength(0);
    bikes.assignBikes([first], null); expect((await app.inject({ url: "/api/activities?bikeId=unassigned", headers })).json()).toHaveLength(1);
  });
  it("hereda bicicleta común al unir, no duplica totales y propaga cambios al deshacer", () => {
    const bike = bikes.saveBike(null, input("Carretera")); const other = bikes.saveBike(null, input("Gravel"));
    const ids = [insert(ride(0)), insert(ride(1))]; bikes.assignBikes(ids, bike.id);
    const merged = merges.createMerge(ids).id;
    expect(bikes.activityBike(merged)?.id).toBe(bike.id);
    expect(bikes.listBikes().bikes.find(b => b.id === bike.id)?.totals).toMatchObject({ rides: 1, distanceM: 1800, durationS: 360 });
    bikes.assignBikes([merged], other.id); insert(ride(0)); expect(bikes.activityBike(merged)?.id).toBe(other.id);
    merges.unmergeActivity(merged); for (const id of ids) expect(bikes.activityBike(id)?.id).toBe(other.id);
    expect(bikes.listBikes().bikes.find(b => b.id === other.id)?.totals).toMatchObject({ rides: 2, distanceM: 1800 });
  });
  it("no elige predeterminada para una unión mixta y conserva los originales", () => {
    const a = bikes.saveBike(null, input("A")); const b = bikes.saveBike(null, input("B"));
    const ids = [insert(ride(0)), insert(ride(1))]; bikes.assignBikes([ids[0]], a.id); bikes.assignBikes([ids[1]], b.id);
    bikes.saveBikeDefaults({ outdoorBikeId: a.id, indoorBikeId: null });
    const merged = merges.createMerge(ids).id; expect(bikes.activityBike(merged)).toBeNull();
    merges.unmergeActivity(merged); expect(bikes.activityBike(ids[0])?.id).toBe(a.id); expect(bikes.activityBike(ids[1])?.id).toBe(b.id);
  });
  it("los totales recorren más de 2000 registros y excluyen salidas eliminadas", async () => {
    const bike = bikes.saveBike(null, input("Historial")); const base = insert(ride(0));
    const clone = db.prepare(`INSERT INTO activities(id,source_id,source_name,title,start_at,end_at,timezone,indoor,distance_m,duration_s,seen_import_id,created_at,updated_at)
      SELECT ?,? ,source_name,title,start_at,end_at,timezone,indoor,10,20,seen_import_id,created_at,updated_at FROM activities WHERE id=?`);
    const assign = db.prepare("INSERT INTO activity_bikes(activity_id,bike_id) VALUES (?,?)");
    db.transaction(() => { for (let index = 0; index < 2105; index++) { clone.run(`clone-${index}`, `clone-${index}`, base); assign.run(`clone-${index}`, bike.id); } })();
    const result = (await app.inject({ url: "/api/bikes", headers })).json<BikesResponse>(); expect(result.bikes[0].totals).toMatchObject({ rides: 2105, distanceM: 21050, durationS: 42100 });
    const page1 = (await app.inject({ url: `/api/activities?bikeId=${bike.id}&limit=2000`, headers })).json<ActivitySummary[]>();
    const page2 = (await app.inject({ url: `/api/activities?bikeId=${bike.id}&limit=2000&offset=2000`, headers })).json<ActivitySummary[]>();
    expect(page1).toHaveLength(2000); expect(page2).toHaveLength(105); expect(new Set([...page1, ...page2].map(a => a.id)).size).toBe(2105);
    activities.excludeActivity("clone-0"); expect(bikes.listBikes().bikes[0].totals.rides).toBe(2104);
  });
  it("distingue datos ausentes de cero", () => {
    const bike = bikes.saveBike(null, input("Sin sensores")); const activity = ride(0);
    activity.distanceM = { value: null, origin: "unavailable" }; activity.durationS = { value: null, origin: "unavailable" };
    const id = insert(activity); bikes.assignBikes([id], bike.id);
    expect(bikes.listBikes().bikes[0].totals).toMatchObject({ distanceM: null, durationS: null, missingDistanceRides: 1, missingDurationRides: 1 });
  });
  it("usa la misma distancia estimada que el detalle para interior", async () => {
    const bike = bikes.saveBike(null, input("Rodillo"));
    for (const index of [-72, -48, -24]) {
      const reference = ride(index, false, 600); reference.route = reference.route.map(p => ({ ...p, elevationM: 100 }));
      reference.series.heartRate = Array.from({ length: 21 }, (_, i) => ({ timestamp: new Date(Date.parse(reference.startAt) + i * 30000).toISOString(), value: 120 }));
      insert(reference);
    }
    const indoor = ride(0, true, 180); indoor.distanceM = { value: null, origin: "unavailable" };
    indoor.series.heartRate = Array.from({ length: 7 }, (_, i) => ({ timestamp: new Date(Date.parse(indoor.startAt) + i * 30000).toISOString(), value: 120 }));
    const id = insert(indoor); bikes.assignBikes([id], bike.id);
    const detail = (await app.inject({ url: `/api/activities/${id}`, headers })).json();
    expect(detail.distanceEstimated).toBe(true);
    expect(bikes.listBikes().bikes[0].totals).toMatchObject({ distanceM: detail.countedDistanceM, estimatedRides: 1 });
  });
});
