import { randomUUID } from "node:crypto";
import { gunzipSync } from "node:zlib";
import type { FastifyInstance } from "fastify";
import type { AnalyticsPreferences, CalibrationCandidate, CalibrationFeedback, CoachCalibration, GuidedCalibrationRun, NormalizedCyclingActivityV1 } from "../shared/contracts.js";
import { guidedMatches } from "../shared/guidedCalibration.js";
import { analyzeCalibrationActivity, CALIBRATION_VERSION, rankCalibrationCandidates } from "./calibration.js";
import { requireSession } from "./auth.js";
import { db } from "./db.js";

function preferences(): AnalyticsPreferences {
  return db.prepare(`SELECT timezone, maximum_heart_rate_bpm maximumHeartRateBpm, resting_heart_rate_bpm restingHeartRateBpm FROM analytics_preferences WHERE id=1`).get() as AnalyticsPreferences;
}
function loadActivity(id: string) {
  const row = db.prepare(`SELECT a.title, a.route_title routeTitle, p.payload_gzip payload FROM visible_activities a JOIN activity_payloads p ON p.activity_id=a.id WHERE a.id=?`).get(id) as { title: string; routeTitle: string | null; payload: Buffer } | undefined;
  if (!row) return null;
  const activity = JSON.parse(gunzipSync(row.payload).toString()) as NormalizedCyclingActivityV1;
  return { ...activity, title: row.routeTitle || row.title };
}
export function analyzeStoredCalibration(id: string) {
  const activity = loadActivity(id);
  if (!activity) return null;
  return analyzeCalibrationActivity(id, activity, preferences());
}
export function calibrationCandidates(now = new Date()): CalibrationCandidate[] {
  const rows = db.prepare(`SELECT id, COALESCE(route_title,title) title, start_at startAt, end_at endAt FROM visible_activities WHERE start_at >= ? AND end_at <= ? ORDER BY start_at DESC LIMIT 20`)
    .all(new Date(now.getTime() - 56 * 86_400_000).toISOString(), now.toISOString()) as Array<{ id: string; title: string; startAt: string; endAt: string }>;
  return rankCalibrationCandidates(rows.map((row) => {
    try { const report = analyzeStoredCalibration(row.id); if (report) return report; } catch { /* A corrupt route must not hide other usable routes. */ }
    return { activityId: row.id, title: row.title, startAt: row.startAt, endAt: row.endAt, status: "unsuitable", reasons: ["No se pueden leer las muestras de esta salida."], durationS: 0, elapsedS: 0, movingS: null, heartRateCoverage: 0, block: null, fingerprint: "", algorithmVersion: CALIBRATION_VERSION } satisfies CalibrationCandidate;
  }));
}
export function readCalibration(): CoachCalibration | null {
  const row = db.prepare("SELECT payload_json FROM coach_calibrations ORDER BY created_at DESC, rowid DESC LIMIT 1").get() as { payload_json: string } | undefined;
  if (!row) return null;
  const value = JSON.parse(row.payload_json) as CoachCalibration;
  if (value.activityId) {
    try {
      const current = analyzeStoredCalibration(value.activityId);
      if (!current || current.fingerprint !== value.evidence?.fingerprint) return { ...value, needsReview: true, reviewReason: "La salida utilizada ha cambiado o ya no está disponible. Vuelve a analizarla o elige otra." };
    } catch { return { ...value, needsReview: true, reviewReason: "No se puede comprobar la salida utilizada. Elige otra referencia." }; }
  }
  return value;
}
const finiteIn = (value: unknown, min: number, max: number) => typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
export function validCalibrationFeedback(value: unknown): value is CalibrationFeedback {
  if (!value || typeof value !== "object") return false;
  const v = value as CalibrationFeedback;
  return (v.perceivedEffort === null || finiteIn(v.perceivedEffort, 1, 10))
    && ["none", "yes", "unknown"].includes(v.discomfort)
    && (v.recoveredAfterMinutes === null || finiteIn(v.recoveredAfterMinutes, 0, 10_080))
    && Boolean(v.movementComfort && typeof v.movementComfort === "object")
    && ["squat", "hinge", "push", "pull"].every((key) => ["comfortable", "limited", "painful", "unknown"].includes(v.movementComfort[key as keyof typeof v.movementComfort]))
    && typeof v.notes === "string" && v.notes.length <= 2_000;
}
export function validGuidedRun(value: unknown, now = Date.now()): value is GuidedCalibrationRun {
  if (!value || typeof value !== "object") return false;
  const v = value as GuidedCalibrationRun;
  const start = Date.parse(v.startedAt); const end = Date.parse(v.endedAt);
  return v.completed === true && Number.isFinite(start) && Number.isFinite(end) && end <= now + 5_000
    && end - start >= 1_800_000 && end - start <= 86_400_000 && finiteIn(v.activeSeconds, 1_800, 1_800);
}

export async function registerCalibrationRoutes(app: FastifyInstance) {
  app.get("/api/coach/calibration/candidates", { preHandler: requireSession }, async () => calibrationCandidates());
  app.post<{ Body: { activityId?: string } }>("/api/coach/calibration/analyze", { preHandler: requireSession }, async (request, reply) => {
    if (typeof request.body?.activityId !== "string") return reply.code(400).send({ error: "invalid_calibration_activity" });
    try {
      const report = analyzeStoredCalibration(request.body.activityId);
      return report ?? reply.code(404).send({ error: "calibration_activity_not_found" });
    } catch { return reply.code(422).send({ error: "calibration_activity_unreadable" }); }
  });
  app.post<{ Body: { source: CoachCalibration["source"]; activityId: string | null; feedback: CalibrationFeedback; guidedRun: GuidedCalibrationRun | null } }>("/api/coach/calibration", { preHandler: requireSession }, async (request, reply) => {
    const body = request.body;
    if (!body || !["activity", "guided", "manual"].includes(body.source) || !validCalibrationFeedback(body.feedback)
      || (body.activityId !== null && typeof body.activityId !== "string")) return reply.code(400).send({ error: "invalid_calibration" });
    if (body.source !== "activity" && !validGuidedRun(body.guidedRun)) return reply.code(400).send({ error: "guided_test_not_confirmed" });
    if ((body.source === "activity" || body.source === "guided") && !body.activityId) return reply.code(400).send({ error: "invalid_calibration_activity" });
    if (body.source === "manual" && body.activityId !== null) return reply.code(400).send({ error: "invalid_calibration" });
    let evidence: CalibrationCandidate | null = null;
    if (body.activityId) {
      try { evidence = analyzeStoredCalibration(body.activityId); } catch { return reply.code(422).send({ error: "calibration_activity_unreadable" }); }
      if (!evidence) return reply.code(404).send({ error: "calibration_activity_not_found" });
      if (Date.parse(evidence.startAt) < Date.now() - 56 * 86_400_000 || Date.parse(evidence.endAt) > Date.now()) return reply.code(409).send({ error: "calibration_activity_not_recent" });
      if (body.source === "activity" && evidence.status !== "eligible") return reply.code(409).send({ error: "calibration_activity_not_eligible" });
      if (body.source === "guided" && !guidedMatches([evidence], body.guidedRun!).length) return reply.code(409).send({ error: "calibration_activity_not_matching" });
    }
    const previous = readCalibration();
    const unresolvedSafety = Boolean(previous?.safetyFlag && (body.feedback.discomfort === "unknown" || Object.values(body.feedback.movementComfort).includes("unknown")));
    const calibration: CoachCalibration = {
      id: randomUUID(), source: body.source, activityId: body.activityId, evidence,
      feedback: { ...body.feedback, notes: body.feedback.notes.trim() }, guidedRun: body.source === "activity" ? null : body.guidedRun,
      safetyFlag: unresolvedSafety || body.feedback.discomfort === "yes" || Object.values(body.feedback.movementComfort).includes("painful"),
      needsReview: false, reviewReason: null, createdAt: new Date().toISOString(),
    };
    db.prepare("INSERT INTO coach_calibrations(id,payload_json,created_at) VALUES (?,?,?)").run(calibration.id, JSON.stringify(calibration), calibration.createdAt);
    return calibration;
  });
}
