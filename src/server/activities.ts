import { activityBike, assignDefaultBike } from "./bikes.js";
import { randomUUID } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

import type { FastifyInstance } from "fastify";

import type {
  ActivitySummary,
  ActivityDetailResponse,
  ActivityMapFallbackLocation,
  DashboardSummary,
  EquivalentDistanceEstimate,
  NormalizedCyclingActivityV1,
} from "../shared/contracts.js";
import { DATA_SCHEMA_VERSION } from "../shared/contracts.js";
import { db } from "./db.js";
import { requireSession } from "./auth.js";
import { dashboardSummary, invalidateAnalyticsCache } from "./analytics.js";
import type { TimeGranularity } from "../shared/contracts.js";
import { createRoutePreview, createSpeedRoutePreview, createSegmentedRoutePreview } from "./routePreview.js";
import { matchActivityToPlannedSession } from "./coach.js";
import { enqueueActivityAnalysis, fingerprintActivityPayload } from "./activityAnalysis.js";

import { refreshMergeForPart, registerActivityMergeRoutes } from "./activityMergeStore.js";
import { backfillRouteMunicipalities, refreshRouteMunicipalities } from "./routeMunicipalityStore.js";
import { countedActivityDistance, getEquivalentDistanceEstimate } from "./equivalentDistanceStore.js";

// Kept on the server and returned only by authenticated activity endpoints.
const HOME_MAP_FALLBACK: ActivityMapFallbackLocation = {
  latitude: 41.3757,
  longitude: 2.1033,
  label: "Casa · Avinguda de Tomàs Giménez 9, 08906 L'Hospitalet de Llobregat",
};

function value(metric: { value: number | null }) {
  return Number.isFinite(metric.value) ? metric.value : null;
}

function assertActivity(activity: NormalizedCyclingActivityV1) {
  if (activity.schemaVersion !== DATA_SCHEMA_VERSION) throw new Error("unsupported_schema");
  if (!activity.sourceId || !Date.parse(activity.startAt) || !Date.parse(activity.endAt)) {
    throw new Error("invalid_activity");
  }
  if (activity.route.length > 250_000) throw new Error("route_too_large");
}

function rebuildRoutePreviews() {
  const migrationId = "geometry-aware-route-previews-v1";
  if (db.prepare("SELECT 1 FROM data_migrations WHERE id = ?").get(migrationId)) return;
  const rows = db.prepare(
    `SELECT a.id, p.payload_gzip
       FROM activities a
       JOIN activity_payloads p ON p.activity_id = a.id
      WHERE a.has_route = 1`,
  ).all() as Array<{ id: string; payload_gzip: Buffer }>;

  db.transaction(() => {
    const update = db.prepare("UPDATE activities SET route_preview = ? WHERE id = ?");
    for (const row of rows) {
      const activity = JSON.parse(gunzipSync(row.payload_gzip).toString("utf8")) as NormalizedCyclingActivityV1;
      update.run(JSON.stringify(createRoutePreview(activity.route)), row.id);
    }
    db.prepare("INSERT INTO data_migrations(id, applied_at) VALUES (?, ?)").run(
      migrationId,
      new Date().toISOString(),
    );
  })();
}

function rebuildSpeedRoutePreviews() {
  const migrationId = "speed-route-previews-v2";
  if (db.prepare("SELECT 1 FROM data_migrations WHERE id = ?").get(migrationId)) return;
  const rows = db.prepare(
    `SELECT a.id, p.payload_gzip
       FROM activities a
       JOIN activity_payloads p ON p.activity_id = a.id
      WHERE a.has_route = 1`,
  ).all() as Array<{ id: string; payload_gzip: Buffer }>;

  db.transaction(() => {
    const update = db.prepare("UPDATE activities SET route_speed_preview = ? WHERE id = ?");
    for (const row of rows) {
      const activity = JSON.parse(gunzipSync(row.payload_gzip).toString("utf8")) as NormalizedCyclingActivityV1;
      update.run(JSON.stringify(createSpeedRoutePreview(activity.route)), row.id);
    }
    db.prepare("INSERT INTO data_migrations(id, applied_at) VALUES (?, ?)").run(
      migrationId,
      new Date().toISOString(),
    );
  })();
}

export function upsertActivity(
  importId: string,
  activity: NormalizedCyclingActivityV1,
  options: { updateImportMarker?: boolean; skipEffects?: boolean } = {},
): "created" | "updated" | "ignored" {
  return db.transaction(() => persistActivity(importId, activity, options))();
}

function persistActivity(
  importId: string,
  activity: NormalizedCyclingActivityV1,
  { updateImportMarker = true, skipEffects = false }: { updateImportMarker?: boolean; skipEffects?: boolean } = {},
): "created" | "updated" | "ignored" {
  assertActivity(activity);
  const excluded = db
    .prepare("SELECT 1 FROM excluded_activities WHERE source_id = ?")
    .get(activity.sourceId);
  if (excluded) return "ignored";
  const existing = db
    .prepare("SELECT id, created_at FROM activities WHERE source_id = ?")
    .get(activity.sourceId) as { id: string; created_at: string } | undefined;
  if (!skipEffects && existing && db.prepare("SELECT 1 FROM activity_merges WHERE activity_id=?").get(existing.id)) return "ignored";
  const repair = existing && db.prepare("SELECT payload_gzip FROM activity_route_repairs WHERE activity_id=?").get(existing.id) as { payload_gzip: Buffer } | undefined;
  if (repair) {
    const corrected = JSON.parse(gunzipSync(repair.payload_gzip).toString("utf8")) as NormalizedCyclingActivityV1;
    // Keep incoming physiology and metadata; only the manually repaired route metrics are pinned.
    if (Date.parse(corrected.startAt) !== Date.parse(activity.startAt) || Date.parse(corrected.endAt) !== Date.parse(activity.endAt)) {
      throw new Error("manual_route_repair_time_mismatch");
    }
    activity = {
      ...activity,
      route: corrected.route,
      durationS: corrected.durationS,
      movingTimeS: corrected.movingTimeS,
      distanceM: corrected.distanceM,
      elevationGainM: corrected.elevationGainM,
      averageSpeedMps: corrected.averageSpeedMps,
      maximumSpeedMps: corrected.maximumSpeedMps,
      series: { ...activity.series, speed: corrected.series.speed },
      warnings: [...new Set([...activity.warnings, ...corrected.warnings])],
    };
    assertActivity(activity);
  }
  const id = existing?.id ?? randomUUID();
  const now = new Date().toISOString();
  const serializedActivity = JSON.stringify(activity);
  const segmentedPreview = createSegmentedRoutePreview(activity.route);
  const preview = segmentedPreview.flat();
  const speedPreview = createSpeedRoutePreview(activity.route);

  const seenImportUpdate = updateImportMarker
    ? "seen_import_id=excluded.seen_import_id, updated_at=excluded.updated_at"
    : "updated_at=excluded.updated_at";

  db.prepare(
    `INSERT INTO activities (
      id, source_id, source_name, title, start_at, end_at, timezone, indoor,
      duration_s, moving_time_s, distance_m, energy_kcal, elevation_gain_m,
      average_speed_mps, maximum_speed_mps, average_heart_rate_bpm,
      maximum_heart_rate_bpm, average_power_w, maximum_power_w,
      average_cadence_rpm, maximum_cadence_rpm, has_route, route_preview, route_speed_preview,
      seen_import_id, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
    ) ON CONFLICT(source_id) DO UPDATE SET
      source_name=excluded.source_name, title=excluded.title, start_at=excluded.start_at,
      end_at=excluded.end_at, timezone=excluded.timezone, indoor=excluded.indoor,
      duration_s=excluded.duration_s, moving_time_s=excluded.moving_time_s,
      distance_m=excluded.distance_m, energy_kcal=excluded.energy_kcal,
      elevation_gain_m=excluded.elevation_gain_m,
      average_speed_mps=excluded.average_speed_mps,
      maximum_speed_mps=excluded.maximum_speed_mps,
      average_heart_rate_bpm=excluded.average_heart_rate_bpm,
      maximum_heart_rate_bpm=excluded.maximum_heart_rate_bpm,
      average_power_w=excluded.average_power_w, maximum_power_w=excluded.maximum_power_w,
      average_cadence_rpm=excluded.average_cadence_rpm,
      maximum_cadence_rpm=excluded.maximum_cadence_rpm,
      has_route=excluded.has_route, route_preview=excluded.route_preview,
      route_speed_preview=excluded.route_speed_preview,
      ${seenImportUpdate}`,
  ).run(
    id,
    activity.sourceId,
    activity.sourceName,
    activity.title,
    activity.startAt,
    activity.endAt,
    activity.timezone,
    activity.indoor ? 1 : 0,
    value(activity.durationS),
    value(activity.movingTimeS),
    value(activity.distanceM),
    value(activity.energyKcal),
    value(activity.elevationGainM),
    value(activity.averageSpeedMps),
    value(activity.maximumSpeedMps),
    value(activity.averageHeartRateBpm),
    value(activity.maximumHeartRateBpm),
    value(activity.averagePowerW),
    value(activity.maximumPowerW),
    value(activity.averageCadenceRpm),
    value(activity.maximumCadenceRpm),
    activity.route.length ? 1 : 0,
    JSON.stringify(preview),
    JSON.stringify(speedPreview),
    importId,
    existing?.created_at ?? now,
    now,
  );

  if (!existing && !activity.merge) assignDefaultBike(id, activity.indoor);

  db.prepare(
    `INSERT INTO activity_payloads(activity_id, schema_version, payload_gzip)
     VALUES (?, ?, ?)
     ON CONFLICT(activity_id) DO UPDATE SET
       schema_version=excluded.schema_version, payload_gzip=excluded.payload_gzip`,
  ).run(id, DATA_SCHEMA_VERSION, gzipSync(Buffer.from(serializedActivity)));

  db.prepare("UPDATE activities SET route_segments_preview=? WHERE id=?").run(JSON.stringify(segmentedPreview), id);
  refreshRouteMunicipalities(id, activity.route);
  if (!skipEffects && !refreshMergeForPart(id)) {
    matchActivityToPlannedSession(id, activity.startAt, value(activity.durationS));
    enqueueActivityAnalysis(id, fingerprintActivityPayload(serializedActivity));
  }
  invalidateAnalyticsCache();

  return existing ? "updated" : "created";
}

export function excludeActivity(id: string) {
  const activity = db
    .prepare("SELECT source_id sourceId FROM visible_activities WHERE id = ?")
    .get(id) as { sourceId: string } | undefined;
  if (!activity) return false;

  db.transaction(() => {
    const parts = db.prepare("SELECT a.id, a.source_id sourceId FROM activities a JOIN activity_merge_parts p ON p.activity_id=a.id WHERE p.merged_activity_id=?").all(id) as Array<{ id: string; sourceId: string }>;
    for (const part of parts) {
      db.prepare("INSERT INTO excluded_activities(source_id,deleted_at) VALUES (?,?) ON CONFLICT(source_id) DO NOTHING").run(part.sourceId, new Date().toISOString());
      db.prepare("DELETE FROM activities WHERE id=?").run(part.id);
    }
    db.prepare(
      `INSERT INTO excluded_activities(source_id, deleted_at) VALUES (?, ?)
       ON CONFLICT(source_id) DO UPDATE SET deleted_at=excluded.deleted_at`,
    ).run(activity.sourceId, new Date().toISOString());
    db.prepare("DELETE FROM activities WHERE id = ?").run(id);
  })();
  invalidateAnalyticsCache();
  return true;
}

export async function registerActivityRoutes(app: FastifyInstance) {
  await registerActivityMergeRoutes(app);
  rebuildRoutePreviews();
  rebuildSpeedRoutePreviews();
  backfillRouteMunicipalities();

  app.post<{ Body: { expectedCount?: number; warnings?: string[] } }>(
    "/api/imports",
    { preHandler: requireSession },
    async (request) => {
      const id = randomUUID();
      db.prepare(
        `INSERT INTO import_runs(id, status, expected_count, started_at, warnings)
         VALUES (?, 'open', ?, ?, ?)`,
      ).run(
        id,
        request.body.expectedCount ?? null,
        new Date().toISOString(),
        JSON.stringify(request.body.warnings ?? []),
      );
      return { id };
    },
  );

  app.post<{ Params: { id: string }; Body: { activities: NormalizedCyclingActivityV1[] } }>(
    "/api/imports/:id/activities",
    { preHandler: requireSession },
    async (request, reply) => {
      const run = db
        .prepare("SELECT status FROM import_runs WHERE id = ?")
        .get(request.params.id) as { status: string } | undefined;
      if (!run || run.status !== "open") {
        return reply.code(409).send({ error: "import_not_open" });
      }
      if (!Array.isArray(request.body.activities) || request.body.activities.length > 20) {
        return reply.code(400).send({ error: "invalid_batch" });
      }
      try {
        db.transaction(() => {
          request.body.activities.forEach((activity) => upsertActivity(request.params.id, activity));
          db.prepare(
            "UPDATE import_runs SET received_count = received_count + ? WHERE id = ?",
          ).run(request.body.activities.length, request.params.id);
        })();
      } catch (error) {
        request.log.warn({ err: error }, "Rejected activity batch");
        return reply.code(400).send({ error: "invalid_activity_batch" });
      }
      return { accepted: request.body.activities.length };
    },
  );

  app.post<{ Params: { id: string } }>(
    "/api/imports/:id/finalize",
    { preHandler: requireSession },
    async (request, reply) => {
      const run = db
        .prepare("SELECT expected_count, received_count, status FROM import_runs WHERE id = ?")
        .get(request.params.id) as
        | { expected_count: number | null; received_count: number; status: string }
        | undefined;
      if (!run || run.status !== "open") {
        return reply.code(409).send({ error: "import_not_open" });
      }
      if (run.expected_count !== null && run.expected_count !== run.received_count) {
        return reply.code(409).send({
          error: "import_incomplete",
          expected: run.expected_count,
          received: run.received_count,
        });
      }
      db.transaction(() => {
        db.prepare("DELETE FROM activities WHERE seen_import_id <> ? AND id NOT IN (SELECT activity_id FROM activity_merges) AND id NOT IN (SELECT activity_id FROM activity_merge_parts)").run(request.params.id);
        db.prepare(
          "UPDATE import_runs SET status='complete', completed_at=? WHERE id=?",
        ).run(new Date().toISOString(), request.params.id);
      })();
      invalidateAnalyticsCache();
      return { complete: true, activities: run.received_count };
    },
  );

  app.get<{ Querystring: { from?: string; to?: string; groupBy?: TimeGranularity } }>(
    "/api/dashboard/summary",
    { preHandler: requireSession },
    async (request): Promise<DashboardSummary> => dashboardSummary(request.query),
  );

  app.get<{ Querystring: { from?: string; to?: string; limit?: number; offset?: number; bikeId?: string } }>(
    "/api/activities",
    { preHandler: requireSession },
    async (request): Promise<ActivitySummary[]> => {
      const where: string[] = [];
      const params: Array<string | number> = [];
      if (request.query.from) {
        where.push("start_at >= ?");
        params.push(request.query.from);
      }
      if (request.query.to) {
        where.push("start_at <= ?");
        params.push(request.query.to);
      }
      if (request.query.bikeId) {
        if (request.query.bikeId === "unassigned") where.push("NOT EXISTS (SELECT 1 FROM activity_bikes ab WHERE ab.activity_id=visible_activities.id AND ab.bike_id IS NOT NULL)");
        else { where.push("EXISTS (SELECT 1 FROM activity_bikes ab WHERE ab.activity_id=visible_activities.id AND ab.bike_id=?)"); params.push(request.query.bikeId); }
      }
      const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
      params.push(Math.min(Math.max(Number(request.query.limit ?? 500), 1), 2000));
      params.push(Math.max(0, Math.floor(Number(request.query.offset) || 0)));
      const rows = db
        .prepare(
          `SELECT id, source_id sourceId,
            route_summary routeSummary,
            COALESCE(NULLIF(route_title, ''), title, 'Ruta sin identificar') title,
            COALESCE(NULLIF(start_location, ''), 'Sin identificar') startLocation,
            start_at startAt, end_at endAt,
            indoor, duration_s durationS, moving_time_s movingTimeS,
            distance_m distanceM, energy_kcal energyKcal,
            elevation_gain_m elevationGainM, average_speed_mps averageSpeedMps,
            maximum_speed_mps maximumSpeedMps,
            average_heart_rate_bpm averageHeartRateBpm,
            average_power_w averagePowerW, average_cadence_rpm averageCadenceRpm,
            has_route hasRoute, route_preview routePreview,
            route_speed_preview routeSpeedPreview, route_segments_preview routePreviewSegments
           FROM visible_activities ${clause} ORDER BY start_at DESC, id DESC LIMIT ? OFFSET ?`,
        )
        .all(...params) as Array<Record<string, unknown>>;
      return rows.map((row) => {
        const preview = JSON.parse(String(row.routePreview)) as ActivitySummary["routePreview"];
        const segments = JSON.parse(String(row.routePreviewSegments)) as NonNullable<ActivitySummary["routePreviewSegments"]>;
        return {
          ...(row as unknown as ActivitySummary),
          bike: activityBike(String(row.id)),
          indoor: Boolean(row.indoor),
          hasRoute: Boolean(row.hasRoute),
          ...countedActivityDistance(String(row.id), Boolean(row.indoor), row.distanceM as number | null),
          mapFallbackLocation: row.hasRoute ? null : HOME_MAP_FALLBACK,
          routePreview: preview,
          routePreviewSegments: segments.length ? segments : [preview],
          routeSpeedPreview: JSON.parse(String(row.routeSpeedPreview)),
        };
      });
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/activities/:id",
    { preHandler: requireSession },
    async (request, reply) => {
      const row = db
        .prepare(`SELECT p.payload_gzip, a.route_summary routeSummary,
          COALESCE(NULLIF(a.route_title, ''), a.title, 'Ruta sin identificar') title
          FROM activity_payloads p JOIN visible_activities a ON a.id = p.activity_id
          WHERE p.activity_id = ?`)
        .get(request.params.id) as { payload_gzip: Buffer; title: string; routeSummary: string | null } | undefined;
      if (!row) return reply.code(404).send({ error: "activity_not_found" });
      const activity = JSON.parse(gunzipSync(row.payload_gzip).toString("utf8")) as NormalizedCyclingActivityV1;
      if (activity.merge) {
        const merge = db.prepare("SELECT review_reason reason FROM activity_merges WHERE activity_id=?").get(request.params.id) as { reason: string | null };
        activity.merge.reviewReason = merge?.reason ?? null;
      }
      const counted = countedActivityDistance(request.params.id, activity.indoor, activity.distanceM.value);
      const response: ActivityDetailResponse = {
        ...activity,
        bike: activityBike(request.params.id),
        title: row.title,
        routeSummary: row.routeSummary,
        mapFallbackLocation: activity.route.length ? null : HOME_MAP_FALLBACK,
        countedDistanceM: counted.distanceM,
        distanceEstimated: counted.distanceEstimated,
      };
      return response;
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/activities/:id/equivalent-distance",
    { preHandler: requireSession },
    async (request, reply): Promise<EquivalentDistanceEstimate | { error: string }> => {
      const row = db.prepare(`SELECT p.payload_gzip, a.start_at startAt
        FROM activity_payloads p JOIN visible_activities a ON a.id=p.activity_id
        WHERE p.activity_id=?`).get(request.params.id) as { payload_gzip: Buffer; startAt: string } | undefined;
      if (!row) return reply.code(404).send({ error: "activity_not_found" });
      const activity = JSON.parse(gunzipSync(row.payload_gzip).toString("utf8")) as NormalizedCyclingActivityV1;
      if (!activity.indoor) return reply.code(409).send({ error: "activity_not_indoor" });

      return getEquivalentDistanceEstimate(request.params.id)!;
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/activities/:id",
    { preHandler: requireSession },
    async (request, reply) => {
      if (!excludeActivity(request.params.id)) {
        return reply.code(404).send({ error: "activity_not_found" });
      }
      return reply.code(204).send();
    },
  );
}
