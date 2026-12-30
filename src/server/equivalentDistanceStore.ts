import { gunzipSync } from "node:zlib";
import type { EquivalentDistanceEstimate, NormalizedCyclingActivityV1 } from "../shared/contracts.js";
import { db } from "./db.js";
import { estimateEquivalentDistance } from "./equivalentDistance.js";

const estimates = new Map<string, EquivalentDistanceEstimate>();

export function invalidateEquivalentDistanceCache() { estimates.clear(); }

export function getEquivalentDistanceEstimate(activityId: string, includeMergedOriginal = false): EquivalentDistanceEstimate | undefined {
  const cacheKey = `${includeMergedOriginal ? "original" : "visible"}:${activityId}`;
  const cached = estimates.get(cacheKey);
  if (cached) return cached;
  const row = db.prepare(`SELECT p.payload_gzip, a.start_at startAt
    FROM activity_payloads p JOIN ${includeMergedOriginal ? "activities" : "visible_activities"} a ON a.id=p.activity_id
    WHERE a.id=?`).get(activityId) as { payload_gzip: Buffer; startAt: string } | undefined;
  if (!row) return undefined;
  const activity = JSON.parse(gunzipSync(row.payload_gzip).toString("utf8")) as NormalizedCyclingActivityV1;
  const cutoff = new Date(Date.parse(activity.startAt) - 180 * 86_400_000).toISOString();
  const rows = db.prepare(`SELECT a.id, COALESCE(NULLIF(a.route_title,''),a.title,'Salida exterior') title,
    a.start_at startAt, p.payload_gzip FROM visible_activities a
    JOIN activity_payloads p ON p.activity_id=a.id
    WHERE a.indoor=0 AND a.has_route=1 AND a.start_at<? AND a.start_at>=?
    ORDER BY a.start_at DESC`).all(row.startAt, cutoff) as Array<{ id: string; title: string; startAt: string; payload_gzip: Buffer }>;
  const result = estimateEquivalentDistance(activityId, activity, rows.map((reference) => ({
    activityId: reference.id, title: reference.title, startAt: reference.startAt,
    activity: JSON.parse(gunzipSync(reference.payload_gzip).toString("utf8")) as NormalizedCyclingActivityV1,
  })));
  estimates.set(cacheKey, result);
  return result;
}

export function countedActivityDistance(activityId: string, indoor: boolean, recordedDistanceM: number | null, includeMergedOriginal = false) {
  if (recordedDistanceM !== null || !indoor) return { distanceM: recordedDistanceM, distanceEstimated: false };
  const estimate = getEquivalentDistanceEstimate(activityId, includeMergedOriginal);
  return {
    distanceM: estimate?.status === "estimated" ? estimate.estimatedDistanceM : null,
    distanceEstimated: estimate?.status === "estimated",
  };
}
