import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { BikeComponent, BikeComponentInput, ComponentUsage, MaintenanceEvent, MaintenanceEventInput, MaintenanceResponse } from "../shared/contracts.js";
import { maintenanceDay } from "../shared/maintenance.js";
import { db } from "./db.js";
import { requireSession } from "./auth.js";
import { countedActivityDistance } from "./equivalentDistanceStore.js";

type ComponentRow = { id: string; payload: string; retired_on: string | null };
function fail(message: string, statusCode = 400): never { throw Object.assign(new Error(message), { statusCode }); }
function requireBike(bikeId: string) {
  if (!db.prepare("SELECT 1 FROM bikes WHERE id=?").get(bikeId)) fail("bike_not_found", 404);
}
function componentRow(bikeId: string, id: string): ComponentRow {
  requireBike(bikeId);
  const row = db.prepare("SELECT id,payload,retired_on FROM bike_components WHERE bike_id=? AND id=?").get(bikeId, id) as ComponentRow | undefined;
  if (!row) fail("component_not_found", 404);
  return row;
}
function validDay(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value || value < "1900-01-01" || value > maintenanceDay()) fail("invalid_maintenance_date");
}
function eventsFor(id: string): MaintenanceEvent[] {
  const rows = db.prepare("SELECT id,payload,created_at FROM bike_maintenance_events WHERE component_id=? ORDER BY created_at,id").all(id) as { id: string; payload: string; created_at: string }[];
  return rows.map(row => ({ ...JSON.parse(row.payload), id: row.id, createdAt: row.created_at })).sort((a, b) => b.performedOn.localeCompare(a.performedOn) || b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}
export function maintenanceForBike(bikeId: string): MaintenanceResponse {
  requireBike(bikeId);
  const today = maintenanceDay();
  // Use original workouts so merging does not double count or move usage across service dates.
  const rows = db.prepare(`SELECT a.id,a.start_at,a.indoor,a.distance_m,a.duration_s FROM activities a
    JOIN activity_bikes ab ON ab.activity_id=a.id WHERE ab.bike_id=?
    AND NOT EXISTS (SELECT 1 FROM activity_merges m WHERE m.activity_id=a.id)`).all(bikeId) as { id: string; start_at: string; indoor: number; distance_m: number | null; duration_s: number | null }[];
  const rides = rows.map(row => ({ day: maintenanceDay(row.start_at), duration: row.duration_s, ...countedActivityDistance(row.id, Boolean(row.indoor), row.distance_m, true) }));
  function usage(from: string, to: string, initialKm = 0, initialHours = 0): ComponentUsage {
    const result: ComponentUsage = { km: initialKm, hours: initialHours, missingDistanceRides: 0, missingDurationRides: 0, estimatedRides: 0 };
    for (const ride of rides) {
      if (ride.day < from || ride.day > to) continue;
      if (ride.distanceM === null) result.missingDistanceRides++; else result.km += ride.distanceM / 1000;
      if (ride.duration === null) result.missingDurationRides++; else result.hours += ride.duration / 3600;
      if (ride.distanceEstimated) result.estimatedRides++;
    }
    return result;
  }
  const components = (db.prepare("SELECT id,payload,retired_on FROM bike_components WHERE bike_id=? ORDER BY rowid").all(bikeId) as ComponentRow[]).map(row => {
    const input: BikeComponentInput = JSON.parse(row.payload);
    const events = eventsFor(row.id);
    const replacement = events.find(event => event.kind === "replacement");
    const lastService = events.find(event => event.kind !== "note");
    const until = row.retired_on ?? today;
    const serviceOn = lastService?.performedOn ?? input.startedOn;
    const total = usage(replacement?.performedOn ?? input.startedOn, until, replacement ? 0 : input.initialKm, replacement ? 0 : input.initialHours);
    const sinceService = usage(serviceOn, until, lastService ? 0 : input.initialKm, lastService ? 0 : input.initialHours);
    const elapsedDays = Math.max(0, Math.floor((Date.parse(until) - Date.parse(serviceOn)) / 86400000));
    const ratios = [input.intervalKm === null ? null : sinceService.km / input.intervalKm, input.intervalHours === null ? null : sinceService.hours / input.intervalHours, input.intervalDays === null ? null : elapsedDays / input.intervalDays].filter((n): n is number => n !== null);
    const status: BikeComponent["status"] = input.retired ? "retired" : !ratios.length ? "unconfigured" : Math.max(...ratios) >= 1 ? "due" : Math.max(...ratios) >= 0.8 ? "soon" : "ok";
    return { ...input, id: row.id, retiredOn: row.retired_on, events, usage: total, sinceService, serviceOn, elapsedDays, status, totalCostCents: events.reduce((sum, event) => sum + event.costCents, 0) };
  });
  return { components, totalCostCents: components.reduce((sum, c) => sum + c.totalCostCents, 0) };
}
function saveComponent(bikeId: string, id: string | null, input: BikeComponentInput) {
  requireBike(bikeId); validDay(input.startedOn);
  const previous = id ? componentRow(bikeId, id) : undefined;
  if (!input.name.trim() || !input.category.trim()) fail("component_name_required");
  if (id && eventsFor(id).some(event => event.performedOn < input.startedOn)) fail("component_start_after_event");
  const retiredOn = input.retired ? previous?.retired_on ?? maintenanceDay() : null;
  if (retiredOn && input.startedOn > retiredOn) fail("invalid_maintenance_date");
  const savedId = id ?? randomUUID();
  const payload = { ...input, name: input.name.trim(), category: input.category.trim(), model: input.model.trim(), notes: input.notes.trim() };
  db.prepare(`INSERT INTO bike_components(id,bike_id,payload,retired_on) VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET payload=excluded.payload,retired_on=excluded.retired_on`).run(savedId, bikeId, JSON.stringify(payload), retiredOn);
  return { id: savedId };
}
function saveEvent(bikeId: string, componentId: string, id: string | null, input: MaintenanceEventInput) {
  const component = componentRow(bikeId, componentId);
  validDay(input.performedOn);
  if (input.performedOn < (JSON.parse(component.payload) as BikeComponentInput).startedOn || (component.retired_on && input.performedOn > component.retired_on)) fail("event_outside_component_dates");
  if (!input.description.trim()) fail("maintenance_description_required");
  if (id && !db.prepare("SELECT 1 FROM bike_maintenance_events WHERE id=? AND component_id=?").get(id, componentId)) fail("maintenance_event_not_found", 404);
  const savedId = id ?? randomUUID();
  db.prepare(`INSERT INTO bike_maintenance_events(id,component_id,payload,created_at) VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET payload=excluded.payload`).run(savedId, componentId, JSON.stringify({ ...input, description: input.description.trim(), notes: input.notes.trim() }), new Date().toISOString());
  return { id: savedId };
}
const text = (maxLength: number) => ({ type: "string", maxLength });
const number = { type: "number", minimum: 0, maximum: 100000000 };
const optionalInterval = { type: ["number", "null"], exclusiveMinimum: 0, maximum: 10000000 };
const componentProperties = { name: { ...text(120), minLength: 1 }, category: { ...text(120), minLength: 1 }, model: text(200), startedOn: text(10), initialKm: number, initialHours: number, intervalKm: optionalInterval, intervalHours: optionalInterval, intervalDays: { type: ["integer", "null"], minimum: 1, maximum: 36500 }, notes: text(4000), retired: { type: "boolean" } };
const eventProperties = { kind: { type: "string", enum: ["service", "replacement", "note"] }, performedOn: text(10), description: { ...text(200), minLength: 1 }, costCents: { type: "integer", minimum: 0, maximum: 100000000 }, notes: text(4000) };
const body = (properties: object) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
type Params = { bikeId: string; componentId: string; eventId: string };
export async function registerMaintenanceRoutes(app: FastifyInstance) {
  const root = "/api/bikes/:bikeId/maintenance";
  app.get<{ Params: Params }>(root, { preHandler: requireSession }, request => maintenanceForBike(request.params.bikeId));
  app.post<{ Params: Params; Body: BikeComponentInput }>(`${root}/components`, { preHandler: requireSession, schema: { body: body(componentProperties) } }, (request, reply) => reply.code(201).send(saveComponent(request.params.bikeId, null, request.body)));
  app.put<{ Params: Params; Body: BikeComponentInput }>(`${root}/components/:componentId`, { preHandler: requireSession, schema: { body: body(componentProperties) } }, request => saveComponent(request.params.bikeId, request.params.componentId, request.body));
  app.post<{ Params: Params; Body: MaintenanceEventInput }>(`${root}/components/:componentId/events`, { preHandler: requireSession, schema: { body: body(eventProperties) } }, (request, reply) => reply.code(201).send(saveEvent(request.params.bikeId, request.params.componentId, null, request.body)));
  app.put<{ Params: Params; Body: MaintenanceEventInput }>(`${root}/components/:componentId/events/:eventId`, { preHandler: requireSession, schema: { body: body(eventProperties) } }, request => saveEvent(request.params.bikeId, request.params.componentId, request.params.eventId, request.body));
  app.delete<{ Params: Params }>(`${root}/components/:componentId/events/:eventId`, { preHandler: requireSession }, request => {
    componentRow(request.params.bikeId, request.params.componentId);
    const result = db.prepare("DELETE FROM bike_maintenance_events WHERE id=? AND component_id=?").run(request.params.eventId, request.params.componentId);
    if (!result.changes) fail("maintenance_event_not_found", 404);
    return { deleted: true };
  });
}
