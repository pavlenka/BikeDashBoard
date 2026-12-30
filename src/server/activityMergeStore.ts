import { inheritMergedBike } from "./bikes.js";
import { createHash, randomUUID } from "node:crypto";
import { gunzipSync } from "node:zlib";
import type { FastifyInstance } from "fastify";
import type { ActivityMergePart, ActivityMergePreview, NormalizedCyclingActivityV1 } from "../shared/contracts.js";
import { db } from "./db.js";
import { requireSession } from "./auth.js";
import { combineActivities, localDay, MergeError, type MergeInput } from "./activityMerge.js";
import { upsertActivity } from "./activities.js";
import { enqueueActivityAnalysis, fingerprintActivityPayload } from "./activityAnalysis.js";
import { invalidateAnalyticsCache } from "./analytics.js";

type Stored = { id: string; sourceId: string; importId: string; title: string; payload: Buffer };
function stored(id: string, visible = false): Stored {
  const row = db.prepare(`SELECT a.id, a.source_id sourceId, a.seen_import_id importId,
    COALESCE(NULLIF(a.route_title,''), a.title) title, p.payload_gzip payload
    FROM ${visible ? "visible_activities" : "activities"} a JOIN activity_payloads p ON p.activity_id=a.id WHERE a.id=?`).get(id) as Stored | undefined;
  if (!row) throw new MergeError("activity_not_found", 404);
  return row;
}
function input(row: Stored): MergeInput {
  return { id: row.id, activity: { ...JSON.parse(gunzipSync(row.payload).toString("utf8")), title: row.title } };
}
function timezone() { return (db.prepare("SELECT timezone FROM analytics_preferences WHERE id=1").get() as { timezone: string }).timezone; }
function validateIds(ids: unknown): string[] {
  if (!Array.isArray(ids) || ids.length < 2 || ids.some((id) => typeof id !== "string" || !id) || new Set(ids).size !== ids.length) throw new MergeError("invalid_merge_selection", 400);
  return ids;
}
export function mergePreview(ids: unknown): ActivityMergePreview {
  const rows = validateIds(ids).map((id) => stored(id, true));
  const zone = timezone();
  const activity = combineActivities(rows.map(input), zone, "merge-preview");
  const revision = createHash("sha256").update(zone);
  for (const row of rows.toSorted((a, b) => a.id.localeCompare(b.id))) revision.update(row.id).update(row.title).update(row.payload);
  return { activity, revision: revision.digest("hex") };
}

export function mergeCandidates(id: string): ActivityMergePart[] {
  const current = input(stored(id, true)).activity;
  if (current.merge) throw new MergeError("already_merged");
  const zone = timezone(); const day = localDay(current.startAt, zone);
  const rows = db.prepare(`SELECT a.id, COALESCE(NULLIF(a.route_title,''),a.title) title,
    a.start_at startAt, a.end_at endAt, a.duration_s durationS, a.distance_m distanceM, a.has_route hasRoute
    FROM visible_activities a WHERE a.indoor=?
      AND NOT EXISTS (SELECT 1 FROM activity_merges m WHERE m.activity_id=a.id)
    ORDER BY a.start_at`).all(current.indoor ? 1 : 0) as Array<ActivityMergePart>;
  return rows.filter((row) => localDay(row.startAt, zone) === day).map((row) => ({ ...row, hasRoute: Boolean(row.hasRoute) }));
}

export function createMerge(ids: unknown, revision?: string) {
  return db.transaction(() => {
    const preview = mergePreview(ids);
    if (revision && preview.revision !== revision) throw new MergeError("merge_preview_changed");
    const sourceId = `bikedashboard:merge:${randomUUID()}`;
    const activity = { ...preview.activity, sourceId };
    const original = stored(activity.merge!.parts[0].id);
    upsertActivity(original.importId, activity, { skipEffects: true });
    const { id } = db.prepare("SELECT id FROM activities WHERE source_id=?").get(sourceId) as { id: string };
    db.prepare("INSERT INTO activity_merges(activity_id,timezone,created_at) VALUES (?,?,?)").run(id, activity.timezone, new Date().toISOString());
    for (const part of activity.merge!.parts) {
      db.prepare("INSERT INTO activity_merge_parts(activity_id,merged_activity_id) VALUES (?,?)").run(part.id, id);
      db.prepare(`INSERT INTO activity_merge_sessions(merged_activity_id,session_id,original_activity_id,original_confidence)
        SELECT ?,id,matched_activity_id,match_confidence FROM planned_sessions WHERE matched_activity_id=?`).run(id, part.id);
      db.prepare("UPDATE planned_sessions SET matched_activity_id=? WHERE matched_activity_id=?").run(id, part.id);
      // In-flight results must not update a hidden original after the merge.
      db.prepare("DELETE FROM activity_analyses WHERE activity_id=? AND status <> 'completed'").run(part.id);
    }
    inheritMergedBike(id, activity.merge!.parts.map(part => part.id));
    enqueueActivityAnalysis(id, fingerprintActivityPayload(JSON.stringify(activity)));
    invalidateAnalyticsCache();
    return { id };
  })();
}

export function refreshMergeForPart(partId: string) {
  const parent = db.prepare(`SELECT m.activity_id id, m.timezone timezone FROM activity_merges m
    JOIN activity_merge_parts p ON p.merged_activity_id=m.activity_id WHERE p.activity_id=?`).get(partId) as { id: string; timezone: string } | undefined;
  if (!parent) return false;
  const ids = db.prepare("SELECT activity_id id FROM activity_merge_parts WHERE merged_activity_id=?").all(parent.id) as Array<{ id: string }>;
  const row = stored(parent.id);
  try {
    const activity = combineActivities(ids.map(({ id }) => input(stored(id))), parent.timezone, row.sourceId);
    const serialized = JSON.stringify(activity);
    if (serialized !== gunzipSync(row.payload).toString("utf8")) {
      upsertActivity(row.importId, activity, { skipEffects: true, updateImportMarker: false });
      enqueueActivityAnalysis(parent.id, fingerprintActivityPayload(serialized));
    }
    db.prepare("UPDATE activity_merges SET review_reason=NULL WHERE activity_id=?").run(parent.id);
  } catch (error) {
    if (!(error instanceof MergeError)) throw error;
    db.prepare("UPDATE activity_merges SET review_reason=? WHERE activity_id=?").run(error.code, parent.id);
  }
  invalidateAnalyticsCache();
  return true;
}

export function unmergeActivity(id: string) {
  return db.transaction(() => {
    if (!db.prepare("SELECT 1 FROM activity_merges WHERE activity_id=?").get(id)) throw new MergeError("merge_not_found", 404);
    const parts = db.prepare("SELECT activity_id id FROM activity_merge_parts WHERE merged_activity_id=?").all(id) as Array<{ id: string }>;
    const links = db.prepare("SELECT session_id sessionId, original_activity_id activityId, original_confidence confidence FROM activity_merge_sessions WHERE merged_activity_id=?").all(id) as Array<{ sessionId: string; activityId: string | null; confidence: number | null }>;
    for (const link of links) db.prepare("UPDATE planned_sessions SET matched_activity_id=?,match_confidence=? WHERE id=? AND matched_activity_id=?").run(link.activityId, link.confidence, link.sessionId, id);
    db.prepare("DELETE FROM activities WHERE id=?").run(id);
    for (const part of parts) {
      const row = stored(part.id);
      enqueueActivityAnalysis(part.id, fingerprintActivityPayload(gunzipSync(row.payload).toString("utf8")));
      db.prepare("UPDATE activities SET updated_at=? WHERE id=?").run(new Date().toISOString(), part.id);
    }
    invalidateAnalyticsCache();
    return { activityIds: parts.map((part) => part.id) };
  })();
}

export async function registerActivityMergeRoutes(app: FastifyInstance) {
  const handle = <T>(callback: () => T, reply: { code: (code: number) => { send: (body: unknown) => unknown } }) => {
    try { return callback(); } catch (error) {
      if (error instanceof MergeError) return reply.code(error.statusCode).send({ error: error.code });
      throw error;
    }
  };
  app.get<{ Params: { id: string } }>("/api/activities/:id/merge-candidates", { preHandler: requireSession }, (request, reply) => handle(() => ({ timezone: timezone(), activities: mergeCandidates(request.params.id) }), reply));
  app.post<{ Body: { activityIds?: unknown } }>("/api/activities/merge-preview", { preHandler: requireSession }, (request, reply) => handle(() => mergePreview(request.body?.activityIds), reply));
  app.post<{ Body: { activityIds?: unknown; revision?: string } }>("/api/activities/merge", { preHandler: requireSession }, (request, reply) => handle(() => createMerge(request.body?.activityIds, request.body?.revision), reply));
  app.post<{ Params: { id: string } }>("/api/activities/:id/unmerge", { preHandler: requireSession }, (request, reply) => handle(() => unmergeActivity(request.params.id), reply));
}
