import { registerMaintenanceRoutes } from "./maintenance.js";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { Bike, BikeDefaults, BikeInput, BikeReference, BikesResponse, BikeTotals } from "../shared/contracts.js";
import { db } from "./db.js";
import { requireSession } from "./auth.js";
import { countedActivityDistance } from "./equivalentDistanceStore.js";

const bikeColumns = "id,name,brand,model,type,archived";
function normalize(row: Bike): Bike { return { ...row, archived: Boolean(row.archived) }; }
export function bikeDefaults(): BikeDefaults {
  return db.prepare("SELECT outdoor_bike_id outdoorBikeId, indoor_bike_id indoorBikeId FROM bike_defaults WHERE id=1").get() as BikeDefaults;
}
export function activityBike(id: string): BikeReference | null {
  const row = db.prepare("SELECT b.id,b.name,b.archived FROM activity_bikes ab JOIN bikes b ON b.id=ab.bike_id WHERE ab.activity_id=?").get(id) as BikeReference | undefined;
  return row ? { ...row, archived: Boolean(row.archived) } : null;
}
export function assignDefaultBike(id: string, indoor: boolean) {
  const defaults = bikeDefaults();
  db.prepare("INSERT INTO activity_bikes(activity_id,bike_id) VALUES (?,?)").run(id, (indoor ? defaults?.indoorBikeId : defaults?.outdoorBikeId) ?? null);
}
export function inheritMergedBike(id: string, partIds: string[]) {
  const ids = partIds.map(partId => activityBike(partId)?.id ?? null);
  const bikeId = ids.every(value => value === ids[0]) ? ids[0] : null;
  db.prepare("INSERT INTO activity_bikes(activity_id,bike_id) VALUES (?,?) ON CONFLICT(activity_id) DO UPDATE SET bike_id=excluded.bike_id").run(id, bikeId);
}
function fail(code: string, statusCode = 400): never { throw Object.assign(new Error(code), { statusCode }); }
function requireActive(id: string | null) {
  if (id === null) return;
  const bike = db.prepare("SELECT archived FROM bikes WHERE id=?").get(id) as { archived: number } | undefined;
  if (!bike) fail("bike_not_found", 404);
  if (bike.archived) fail("bike_archived", 409);
}
export function assignBikes(ids: string[], bikeId: string | null) {
  return db.transaction(() => {
    requireActive(bikeId);
    const unique = [...new Set(ids)];
    for (const id of unique) if (!db.prepare("SELECT 1 FROM visible_activities WHERE id=?").get(id)) fail("activity_not_found", 404);
    const update = db.prepare("INSERT INTO activity_bikes(activity_id,bike_id) VALUES (?,?) ON CONFLICT(activity_id) DO UPDATE SET bike_id=excluded.bike_id");
    for (const id of unique) {
      update.run(id, bikeId);
      const parts = db.prepare("SELECT activity_id id FROM activity_merge_parts WHERE merged_activity_id=?").all(id) as { id: string }[];
      for (const part of parts) update.run(part.id, bikeId);
    }
    return { updated: unique.length };
  })();
}
export function listBikes(): BikesResponse {
  const bikes = (db.prepare(`SELECT ${bikeColumns} FROM bikes ORDER BY archived,name COLLATE NOCASE,id`).all() as Bike[]).map(normalize);
  const totals = new Map<string, BikeTotals>();
  for (const bike of bikes) totals.set(bike.id, { rides: 0, distanceM: null, durationS: null, estimatedRides: 0, missingDistanceRides: 0, missingDurationRides: 0 });
  const rows = db.prepare(`SELECT a.id,a.indoor,a.distance_m distanceM,a.duration_s durationS,ab.bike_id bikeId
    FROM visible_activities a JOIN activity_bikes ab ON ab.activity_id=a.id WHERE ab.bike_id IS NOT NULL`).all() as { id: string; indoor: number; distanceM: number | null; durationS: number | null; bikeId: string }[];
  for (const row of rows) {
    const total = totals.get(row.bikeId)!;
    const distance = countedActivityDistance(row.id, Boolean(row.indoor), row.distanceM);
    total.rides++;
    if (distance.distanceM === null) total.missingDistanceRides++; else total.distanceM = (total.distanceM ?? 0) + distance.distanceM;
    if (row.durationS === null) total.missingDurationRides++; else total.durationS = (total.durationS ?? 0) + row.durationS;
    if (distance.distanceEstimated) total.estimatedRides++;
  }
  return { bikes: bikes.map(bike => ({ ...bike, totals: bikeTotals(totals.get(bike.id)!) })), defaults: bikeDefaults() };
}
function bikeTotals(total: BikeTotals) { return total.rides ? total : { ...total, distanceM: 0, durationS: 0 }; }
export function saveBike(id: string | null, input: BikeInput): Bike {
  const name = input.name.trim();
  if (!name) fail("bike_name_required");
  return db.transaction(() => {
    if (id && !db.prepare("SELECT 1 FROM bikes WHERE id=?").get(id)) fail("bike_not_found", 404);
    const bike: Bike = { id: id ?? randomUUID(), name, brand: input.brand?.trim() || null, model: input.model?.trim() || null, type: input.type?.trim() || null, archived: input.archived };
    db.prepare(`INSERT INTO bikes(id,name,brand,model,type,archived) VALUES (?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET name=excluded.name,brand=excluded.brand,model=excluded.model,type=excluded.type,archived=excluded.archived`).run(bike.id, bike.name, bike.brand, bike.model, bike.type, bike.archived ? 1 : 0);
    if (bike.archived) db.prepare(`UPDATE bike_defaults SET outdoor_bike_id=CASE WHEN outdoor_bike_id=? THEN NULL ELSE outdoor_bike_id END,
      indoor_bike_id=CASE WHEN indoor_bike_id=? THEN NULL ELSE indoor_bike_id END WHERE id=1`).run(bike.id, bike.id);
    return bike;
  })();
}
export function saveBikeDefaults(input: BikeDefaults) {
  return db.transaction(() => {
    requireActive(input.outdoorBikeId); requireActive(input.indoorBikeId);
    db.prepare("UPDATE bike_defaults SET outdoor_bike_id=?,indoor_bike_id=? WHERE id=1").run(input.outdoorBikeId, input.indoorBikeId);
    return bikeDefaults();
  })();
}
const nullableId = { anyOf: [{ type: "string", minLength: 1, maxLength: 100 }, { type: "null" }] };
const nullableText = { anyOf: [{ type: "string", maxLength: 120 }, { type: "null" }] };
const bikeBody = { type: "object", additionalProperties: false, required: ["name", "brand", "model", "type", "archived"], properties: { name: { type: "string", minLength: 1, maxLength: 120 }, brand: nullableText, model: nullableText, type: nullableText, archived: { type: "boolean" } } };
export async function registerBikeRoutes(app: FastifyInstance) {
  await registerMaintenanceRoutes(app);
  app.get("/api/bikes", { preHandler: requireSession }, () => listBikes());
  app.post<{ Body: BikeInput }>("/api/bikes", { preHandler: requireSession, schema: { body: bikeBody } }, (request, reply) => reply.code(201).send(saveBike(null, request.body)));
  app.put<{ Params: { id: string }; Body: BikeInput }>("/api/bikes/:id", { preHandler: requireSession, schema: { body: bikeBody } }, request => saveBike(request.params.id, request.body));
  app.put<{ Body: BikeDefaults }>("/api/bike-defaults", { preHandler: requireSession, schema: { body: { type: "object", additionalProperties: false, required: ["outdoorBikeId", "indoorBikeId"], properties: { outdoorBikeId: nullableId, indoorBikeId: nullableId } } } }, request => saveBikeDefaults(request.body));
  app.put<{ Body: { activityIds: string[]; bikeId: string | null } }>("/api/activity-bikes", { preHandler: requireSession, schema: { body: { type: "object", additionalProperties: false, required: ["activityIds", "bikeId"], properties: { activityIds: { type: "array", minItems: 1, maxItems: 100000, uniqueItems: true, items: { type: "string", minLength: 1, maxLength: 100 } }, bikeId: nullableId } } } }, request => assignBikes(request.body.activityIds, request.body.bikeId));
}
