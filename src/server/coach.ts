import { sharedCoachingContext, outdoorTrainingBaseline, enduranceProgress, initialCycleState, progressionInstructions } from "./coachingContext.js";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

import type { FastifyInstance, FastifyRequest } from "fastify";

import type {
  BodyMetric,
  BodyMetricTrend,
  BodyMetricType,
  CoachAssessment,
  CoachCalibration,
  CoachBootstrap,
  CoachNutritionHandoffV1,
  CoachMessage,
  CoachProfile,
  CoachProposal,
  CoachingGoal,
  CoachingGoalKind,
  PlannedSession,
  SessionCheckIn,
  StrengthExercise,
  TrainingBaseline,
  TrainingPlan,
} from "../shared/contracts.js";
import { calibrationIsCurrent, calibrationSafetyBlocked, coachReadiness } from "../shared/coachReadiness.js";
import { readCalibration, registerCalibrationRoutes } from "./calibrationStore.js";
import { requireSession } from "./auth.js";
import { config } from "./config.js";
import { db } from "./db.js";

type JsonObject = Record<string, unknown>;

const metricUnits: Record<BodyMetricType, string> = {
  body_mass_kg: "kg",
  vo2_max: "ml/kg/min",
  resting_heart_rate_bpm: "ppm",
  heart_rate_variability_ms: "ms",
  sleep_hours: "h",
};

const metricLimits: Record<BodyMetricType, [number, number]> = {
  body_mass_kg: [25, 400],
  vo2_max: [10, 100],
  resting_heart_rate_bpm: [25, 160],
  heart_rate_variability_ms: [1, 500],
  sleep_hours: [0, 24],
};

function parseHealthMetricDate(value: unknown) {
  if (typeof value !== "string" || !value.trim()) throw new Error("missing_date");
  const match = value.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?\s*([+-]\d{2})(\d{2})$/);
  const normalized = match ? `${match[1]}T${match[2]}${match[3]}:${match[4]}` : value.replace(" ", "T");
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) throw new Error("invalid_date");
  return date.toISOString();
}

function validHealthToken(authorization: string | undefined, token: string) {
  if (!token || !authorization?.startsWith("Bearer ")) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(authorization.slice(7)), digest(token));
}

function object(value: unknown): JsonObject | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : null;
}

function finite(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(number) ? number : null;
}

function json<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function booleanRecord(value: unknown): CoachProfile["safetyAnswers"] | null {
  const candidate = object(value);
  if (!candidate) return null;
  const keys = ["chestPain", "faintingOrDizziness", "medicalRestriction", "currentInjury"] as const;
  if (!keys.every((key) => typeof candidate[key] === "boolean")) return null;
  return Object.fromEntries(keys.map((key) => [key, candidate[key]])) as CoachProfile["safetyAnswers"];
}

function intDays(value: unknown) {
  if (!Array.isArray(value)) return null;
  const values = [...new Set(value.filter((item): item is number => Number.isInteger(item) && item >= 0 && item <= 6))];
  return values.length === value.length ? values.sort((left, right) => left - right) : null;
}

function readProfile(): CoachProfile {
  const row = db.prepare(`SELECT timezone, experience_level experienceLevel,
    available_days availableDays, weekly_minutes_available weeklyMinutesAvailable,
    preferred_ride_days preferredRideDays, strength_equipment strengthEquipment,
    indoor_trainer indoorTrainer, ftp_w ftpW, limitations,
    medications_or_conditions medicationsOrConditions, ai_context_consent aiContextConsent,
    safety_answers safetyAnswers,
    onboarding_complete onboardingComplete, updated_at updatedAt FROM coach_profile WHERE id = 1`).get() as {
      timezone: string;
      experienceLevel: CoachProfile["experienceLevel"];
      availableDays: string;
      weeklyMinutesAvailable: number;
      preferredRideDays: string;
      strengthEquipment: string;
      indoorTrainer: number;
      ftpW: number | null;
      limitations: string;
      medicationsOrConditions: string;
      aiContextConsent: number;
      safetyAnswers: string;
      onboardingComplete: number;
      updatedAt: string;
    };
  const preferencesRow = db.prepare("SELECT training_preferences value FROM coach_profile WHERE id=1").get() as {value: string | null};
  return {
    ...row,
    trainingPreferences: preferencesRow.value ? json(preferencesRow.value, null) : null,
    availableDays: json(row.availableDays, []),
    preferredRideDays: json(row.preferredRideDays, []),
    strengthEquipment: json(row.strengthEquipment, []),
    indoorTrainer: Boolean(row.indoorTrainer),
    aiContextConsent: Boolean(row.aiContextConsent),
    safetyAnswers: json(row.safetyAnswers, {
      chestPain: false,
      faintingOrDizziness: false,
      medicalRestriction: false,
      currentInjury: false,
    }),
    onboardingComplete: Boolean(row.onboardingComplete),
  };
}

export function validTrainingPreferences(value: NonNullable<CoachProfile["trainingPreferences"]>) {
  return Number.isInteger(value.ridesPerWeek) && value.ridesPerWeek >= 2 && value.ridesPerWeek <= 3
    && Number.isInteger(value.minimumRideMinutes) && value.minimumRideMinutes >= 20 && value.minimumRideMinutes <= 300
    && Number.isInteger(value.weeklyCyclingMinMinutes) && value.weeklyCyclingMinMinutes >= value.minimumRideMinutes * value.ridesPerWeek
    && Number.isInteger(value.weeklyCyclingMaxMinutes) && value.weeklyCyclingMaxMinutes >= value.weeklyCyclingMinMinutes && value.weeklyCyclingMaxMinutes <= 1200
    && Number.isInteger(value.strengthSessionsPerWeek) && value.strengthSessionsPerWeek >= 0 && value.strengthSessionsPerWeek <= 2
    && Number.isInteger(value.strengthSessionMinutes) && value.strengthSessionMinutes >= 15 && value.strengthSessionMinutes <= 90
    && typeof value.consolidationNote === "string" && value.consolidationNote.length <= 1000;
}

function validProfile(value: CoachProfile) {
  const days = intDays(value.availableDays);
  const preferred = intDays(value.preferredRideDays);
  const safety = booleanRecord(value.safetyAnswers);
  return typeof value.timezone === "string" && value.timezone.length > 0 && value.timezone.length <= 80
    && ["beginner", "intermediate", "advanced"].includes(value.experienceLevel)
    && days !== null && (!value.onboardingComplete || days.length >= (value.trainingPreferences ? value.trainingPreferences.ridesPerWeek + value.trainingPreferences.strengthSessionsPerWeek : 4))
    && preferred !== null && preferred.every((day) => days.includes(day))
    && Number.isInteger(value.weeklyMinutesAvailable) && value.weeklyMinutesAvailable >= 120 && value.weeklyMinutesAvailable <= 1_200
    && (!value.trainingPreferences || validTrainingPreferences(value.trainingPreferences))
    && Array.isArray(value.strengthEquipment) && value.strengthEquipment.length <= 20
    && value.strengthEquipment.every((item) => typeof item === "string" && item.length <= 60)
    && (value.ftpW === null || (Number.isFinite(value.ftpW) && value.ftpW >= 50 && value.ftpW <= 800))
    && typeof value.limitations === "string" && value.limitations.length <= 2_000
    && typeof value.medicationsOrConditions === "string" && value.medicationsOrConditions.length <= 2_000
    && typeof value.aiContextConsent === "boolean"
    && safety !== null && typeof value.indoorTrainer === "boolean" && typeof value.onboardingComplete === "boolean";
}

function goalFromRow(row: Record<string, unknown>): CoachingGoal {
  return {
    id: String(row.id),
    kind: row.kind as CoachingGoal["kind"],
    priority: row.priority as CoachingGoal["priority"],
    title: String(row.title),
    targetValue: row.targetValue as number | null,
    targetUnit: row.targetUnit as string | null,
    targetDate: row.targetDate as string | null,
    notes: String(row.notes),
    active: Boolean(row.active),
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  };
}

function readGoals() {
  const rows = db.prepare(`SELECT id, kind, priority, title, target_value targetValue,
    target_unit targetUnit, target_date targetDate, notes, active,
    created_at createdAt, updated_at updatedAt FROM coaching_goals
    ORDER BY active DESC, priority = 'primary' DESC, created_at`).all() as Array<Record<string, unknown>>;
  return rows.map(goalFromRow);
}

function validGoal(body: Partial<CoachingGoal>) {
  const kinds: CoachingGoalKind[] = ["fat_loss", "endurance", "performance", "consistency", "custom"];
  return kinds.includes(body.kind as CoachingGoalKind)
    && ["primary", "supporting"].includes(body.priority ?? "")
    && typeof body.title === "string" && body.title.trim().length >= 3 && body.title.length <= 120
    && (body.targetValue === null || body.targetValue === undefined || (Number.isFinite(body.targetValue) && body.targetValue >= 0))
    && (body.targetUnit === null || body.targetUnit === undefined || (typeof body.targetUnit === "string" && body.targetUnit.length <= 30))
    && (body.targetDate === null || body.targetDate === undefined || /^\d{4}-\d{2}-\d{2}$/.test(body.targetDate))
    && (body.notes === undefined || (typeof body.notes === "string" && body.notes.length <= 2_000));
}

function metricFromRow(row: Record<string, unknown>): BodyMetric {
  return {
    id: String(row.id),
    type: row.type as BodyMetricType,
    value: Number(row.value),
    unit: String(row.unit),
    observedAt: String(row.observedAt),
    source: row.source as BodyMetric["source"],
    sourceId: String(row.sourceId),
    originalValue: row.originalValue as number | null,
    originalUnit: row.originalUnit as string | null,
    supersedesId: row.supersedesId as string | null,
    createdAt: String(row.createdAt),
  };
}

function readMetricRows(type?: BodyMetricType) {
  const where = type ? "WHERE metric_type = ?" : "";
  const statement = db.prepare(`SELECT id, metric_type type, value, unit, observed_at observedAt,
    source, source_id sourceId, original_value originalValue, original_unit originalUnit,
    supersedes_id supersedesId, created_at createdAt FROM body_metrics ${where}
    ORDER BY observed_at ASC, source = 'manual' ASC`);
  const rows = (type ? statement.all(type) : statement.all()) as Array<Record<string, unknown>>;
  return rows.map(metricFromRow);
}

function effectiveMetricRows(type: BodyMetricType) {
  const rows = readMetricRows(type);
  const byDay = new Map<string, BodyMetric>();
  for (const row of rows) {
    const key = row.observedAt.slice(0, 10);
    const current = byDay.get(key);
    if (!current || row.source === "manual" || current.source !== "manual") byDay.set(key, row);
  }
  return [...byDay.values()].sort((left, right) => left.observedAt.localeCompare(right.observedAt));
}

function median(values: number[]) {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function movingWeight(rows: BodyMetric[]) {
  if (!rows.length) return [];
  return rows.map((row) => {
    const end = Date.parse(row.observedAt);
    const values = rows.filter((candidate) => {
      const time = Date.parse(candidate.observedAt);
      return time <= end && time >= end - 6 * 86_400_000;
    }).map((candidate) => candidate.value);
    return { row, value: values.length >= 3 ? values.reduce((sum, value) => sum + value, 0) / values.length : row.value };
  });
}

export function metricTrends(): BodyMetricTrend[] {
  return (Object.keys(metricUnits) as BodyMetricType[]).map((type) => {
    const rows = effectiveMetricRows(type);
    const normalized = type === "body_mass_kg"
      ? movingWeight(rows)
      : rows.map((row) => ({ row, value: row.value }));
    const current = normalized.at(-1)?.value ?? null;
    let comparison = normalized.at(0)?.value ?? null;
    if (type === "vo2_max" && normalized.length) {
      const cutoff = Date.now() - 90 * 86_400_000;
      comparison = normalized.find((item) => Date.parse(item.row.observedAt) >= cutoff)?.value ?? comparison;
    }
    return {
      type,
      current,
      change: current === null || comparison === null ? null : current - comparison,
      unit: metricUnits[type],
      confidence: rows.length === 0 ? "none" : rows.length < 3 ? "low" : "good",
      points: normalized.slice(-90).map((item) => ({
        observedAt: item.row.observedAt,
        value: item.value,
        source: item.row.source,
      })),
    };
  });
}

function localDate(value: string, timezone: string) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(value));
}

function mondayFor(dateValue: string) {
  const date = new Date(`${dateValue}T12:00:00Z`);
  const day = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() - day + 1);
  return date.toISOString().slice(0, 10);
}

function addDays(dateValue: string, days: number) {
  const date = new Date(`${dateValue}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function trainingBaseline(now = new Date()): TrainingBaseline {
  return outdoorTrainingBaseline(now, readProfile().timezone);
}

function assessmentFromRow(row: Record<string, unknown>): CoachAssessment {
  return {
    id: String(row.id),
    performedAt: String(row.performedAt),
    durationS: Number(row.durationS),
    averageHeartRateBpm: row.averageHeartRateBpm as number | null,
    perceivedEffort: Number(row.perceivedEffort),
    recoveredAfterMinutes: row.recoveredAfterMinutes as number | null,
    movementComfort: json(String(row.movementComfort), {
      squat: "comfortable", hinge: "comfortable", push: "comfortable", pull: "comfortable",
    }),
    notes: String(row.notes),
    safetyFlag: Boolean(row.safetyFlag),
    createdAt: row.createdAt as string | undefined,
  };
}

function readAssessment() {
  const row = db.prepare(`SELECT id, performed_at performedAt, duration_s durationS,
    average_heart_rate_bpm averageHeartRateBpm, perceived_effort perceivedEffort,
    recovered_after_minutes recoveredAfterMinutes, movement_comfort movementComfort,
    notes, safety_flag safetyFlag, created_at createdAt FROM coach_assessments ORDER BY performed_at DESC LIMIT 1`).get() as Record<string, unknown> | undefined;
  return row ? assessmentFromRow(row) : null;
}

function checkInFromRow(row: Record<string, unknown>): SessionCheckIn | null {
  if (row.checkInCreatedAt === null || row.checkInCreatedAt === undefined) return null;
  return {
    perceivedEffort: Number(row.checkInEffort),
    fatigue: Number(row.checkInFatigue),
    pain: Boolean(row.checkInPain),
    painArea: String(row.checkInPainArea ?? ""),
    notes: String(row.checkInNotes ?? ""),
    createdAt: String(row.checkInCreatedAt),
  };
}

function sessionFromRow(row: Record<string, unknown>): PlannedSession {
  return {
    id: String(row.id),
    planId: String(row.planId),
    scheduledDate: String(row.scheduledDate),
    scheduledTime: row.scheduledTime as string | null,
    sport: row.sport as PlannedSession["sport"],
    title: String(row.title),
    description: String(row.description),
    durationS: Number(row.durationS),
    rpeTarget: row.rpeTarget as number | null,
    heartRateZone: row.heartRateZone as number | null,
    powerTargetW: row.powerTargetW as number | null,
    highStress: Boolean(row.highStress),
    exercises: json(String(row.exercisesJson), []),
    status: row.status as PlannedSession["status"],
    matchedActivityId: row.matchedActivityId as string | null,
    matchConfidence: row.matchConfidence as number | null,
    checkIn: checkInFromRow(row),
  };
}

function readSessions(planId: string) {
  const rows = db.prepare(`SELECT s.id, s.plan_id planId, s.scheduled_date scheduledDate,
    s.scheduled_time scheduledTime, s.sport, s.title, s.description, s.duration_s durationS,
    s.rpe_target rpeTarget, s.heart_rate_zone heartRateZone, s.power_target_w powerTargetW,
    s.high_stress highStress, s.exercises_json exercisesJson, s.status,
    s.matched_activity_id matchedActivityId, s.match_confidence matchConfidence,
    c.perceived_effort checkInEffort, c.fatigue checkInFatigue, c.pain checkInPain,
    c.pain_area checkInPainArea, c.notes checkInNotes, c.created_at checkInCreatedAt
    FROM planned_sessions s LEFT JOIN session_checkins c ON c.session_id = s.id
    WHERE s.plan_id = ? ORDER BY s.scheduled_date, COALESCE(s.scheduled_time, '')`).all(planId) as Array<Record<string, unknown>>;
  return rows.map(sessionFromRow);
}

function planFromRow(row: Record<string, unknown>): TrainingPlan {
  const id = String(row.id);
  return {
    id,
    status: row.status as TrainingPlan["status"],
    startsOn: String(row.startsOn),
    endsOn: String(row.endsOn),
    title: String(row.title),
    rationale: String(row.rationale),
    generatedBy: row.generatedBy as TrainingPlan["generatedBy"],
    createdAt: String(row.createdAt),
    approvedAt: row.approvedAt as string | null,
    sessions: readSessions(id),
  };
}

function readActivePlan() {
  const row = db.prepare(`SELECT id, status, starts_on startsOn, ends_on endsOn, title,
    rationale, generated_by generatedBy, created_at createdAt, approved_at approvedAt
    FROM training_plans WHERE status = 'active' ORDER BY approved_at DESC LIMIT 1`).get() as Record<string, unknown> | undefined;
  return row ? planFromRow(row) : null;
}

function readMessages() {
  const rows = db.prepare(`SELECT id, role, content, created_at createdAt FROM coach_messages
    ORDER BY created_at DESC LIMIT 30`).all() as Array<Record<string, unknown>>;
  return rows.reverse().map((row): CoachMessage => ({
    id: String(row.id), role: row.role as CoachMessage["role"], content: String(row.content), createdAt: String(row.createdAt),
  }));
}

function proposalFromRow(row: Record<string, unknown>): CoachProposal {
  return {
    id: String(row.id),
    kind: row.kind as CoachProposal["kind"],
    status: row.status as CoachProposal["status"],
    summary: String(row.summary),
    payload: json(String(row.payloadJson), null as unknown as TrainingPlan),
    createdAt: String(row.createdAt),
    resolvedAt: row.resolvedAt as string | null,
  };
}

function readPendingProposal() {
  const row = db.prepare(`SELECT id, kind, status, summary, payload_json payloadJson,
    created_at createdAt, resolved_at resolvedAt FROM coach_proposals
    WHERE status = 'pending' ORDER BY created_at DESC LIMIT 1`).get() as Record<string, unknown> | undefined;
  return row ? proposalFromRow(row) : null;
}

function safetyBlocked(profile = readProfile(), assessment = readAssessment(), calibration: CoachCalibration | null = readCalibration()) {
  return Object.values(profile.safetyAnswers).some(Boolean) || calibrationSafetyBlocked(assessment, calibration);
}

function dateForDay(monday: string, weekday: number) {
  return addDays(monday, weekday === 0 ? 6 : weekday - 1);
}

function chooseNonConsecutive(days: number[], count: number) {
  const selected: number[] = [];
  for (const day of days) {
    if (selected.every((candidate) => Math.abs((candidate || 7) - (day || 7)) > 1)) selected.push(day);
    if (selected.length === count) break;
  }
  for (const day of days) {
    if (!selected.includes(day)) selected.push(day);
    if (selected.length === count) break;
  }
  return selected;
}

const baseExercises: StrengthExercise[] = [
  { name: "Sentadilla a una silla", sets: 2, reps: "8–12", restS: 60, notes: "Movimiento controlado y sin dolor." },
  { name: "Bisagra de cadera", sets: 2, reps: "8–12", restS: 60, notes: "Mantén la espalda neutra." },
  { name: "Flexión inclinada", sets: 2, reps: "6–12", restS: 60, notes: "Ajusta la altura para conservar técnica." },
  { name: "Remo con banda o mochila", sets: 2, reps: "8–12", restS: 60, notes: "Junta las escápulas sin encoger hombros." },
  { name: "Dead bug", sets: 2, reps: "6 por lado", restS: 45, notes: "Exhala y mantén el tronco estable." },
];

function nextMonday(timezone: string) {
  const today = localDate(new Date().toISOString(), timezone);
  const monday = mondayFor(today);
  return today === monday ? today : addDays(monday, 7);
}

export function buildDeterministicPlan(
  profile = readProfile(),
  baseline = trainingBaseline(),
  assessment = readAssessment(),
  goal = readGoals().find((item) => item.active && item.priority === "primary") ?? null,
  calibration: CoachCalibration | null = readCalibration(),
  cycleReviewed = calibration ? initialCycleState(calibration.createdAt).reviewed : true,
  evidence?: ReturnType<typeof sharedCoachingContext>,
): TrainingPlan {
  if (!profile.onboardingComplete) throw new Error("coach_onboarding_incomplete");
  const prefs = profile.trainingPreferences;
  const strengthCount = prefs?.strengthSessionsPerWeek ?? 2;
  if (profile.availableDays.length < (prefs ? prefs.ridesPerWeek + strengthCount : 4)) throw new Error("coach_availability_too_low");
  if (safetyBlocked(profile, assessment, calibration)) throw new Error("coach_safety_review_required");

  const conservative = calibrationIsCurrent(calibration, assessment) && !cycleReviewed;
  if (calibrationIsCurrent(calibration, assessment) && calibration?.needsReview) throw new Error("coach_calibration_review_required");
  const id = randomUUID();
  const startsOn = nextMonday(profile.timezone);
  const preferred = profile.preferredRideDays.filter((day) => profile.availableDays.includes(day));
  const strengthPool = profile.availableDays.filter((day) => !preferred.includes(day));
  const strengthDays = strengthCount ? chooseNonConsecutive([...strengthPool, ...profile.availableDays], strengthCount) : [];
  const ridePool = profile.availableDays.filter((day) => !strengthDays.includes(day));
  const rideDays = [...new Set([...preferred.filter((day) => ridePool.includes(day)), ...ridePool])].slice(0, prefs?.ridesPerWeek ?? 3);
  if (rideDays.length < 2) throw new Error("coach_availability_too_low");

  const weeklyCap = prefs?.weeklyCyclingMaxMinutes ?? profile.weeklyMinutesAvailable;
  const historicalBikeMinutes = baseline.weeklyDurationS / 60;
  const firstBikeMinutes = Math.round(Math.min(
    Math.max(60, (weeklyCap - (prefs ? 0 : 60)) / 1.1),
    historicalBikeMinutes > 0 ? historicalBikeMinutes * 1.1 : 90,
  ));
  const minimum = prefs?.minimumRideMinutes ?? 0;
  if (prefs && firstBikeMinutes < Math.max(prefs.weeklyCyclingMinMinutes, minimum * rideDays.length)) throw new Error("coach_preferences_progression_conflict");
  const feedback = (evidence?.recentFeedback ?? []) as Array<{date:string;fatigue:number|null;pain:number|null}>;
  const recentFeedback = feedback.filter(item => item.date >= addDays(localDate(new Date().toISOString(),profile.timezone),-7));
  if (recentFeedback.some(item => item.pain || (item.fatigue ?? 0) >= 4)) throw new Error("coach_recent_feedback_review_required");
  const multipliers = [1, 1.05, 1.1, 0.8];
  const sessions: PlannedSession[] = [];
  for (let week = 0; week < 4; week += 1) {
    const monday = addDays(startsOn, week * 7);
    const bikeMinutes = Math.round(firstBikeMinutes * multipliers[week]);
    const tempoDay = rideDays.length > 1 ? rideDays[0] : null;
    const shares = rideDays.length === 3 ? [0.3, 0.45, 0.25] : [0.42, 0.58];
    const rideMinuteParts = shares.map((share) => Math.round(bikeMinutes * share));
    if (prefs && rideDays.length === 2) {
      rideMinuteParts[0] = minimum;
      rideMinuteParts[1] = bikeMinutes - minimum;
      if (rideMinuteParts[1] < minimum) throw new Error("coach_preferences_progression_conflict");
    } else if (prefs && rideMinuteParts.some(minutes => minutes < minimum)) throw new Error("coach_preferences_progression_conflict");
    rideMinuteParts[rideMinuteParts.length - 1] += bikeMinutes - rideMinuteParts.reduce((sum, value) => sum + value, 0);
    rideDays.forEach((day, index) => {
      const highStress = !conservative && day === tempoDay && week < 3;
      const durationS = rideMinuteParts[index] * 60;
      sessions.push({
        id: randomUUID(), planId: id, scheduledDate: dateForDay(monday, day), scheduledTime: null,
        sport: "cycling", title: highStress ? "Salida habitual · tempo controlado" : index === 1 ? "Salida larga · consolidar fondo" : "Salida habitual · aeróbica",
        description: highStress
          ? "Calienta 12 min, completa 3 bloques de 6 min a RPE 6 con 4 min suaves y termina soltando piernas."
          : "Pedaleo continuo a ritmo conversacional. Acaba con sensación de poder seguir.",
        durationS, rpeTarget: highStress ? 6 : 3, heartRateZone: conservative && !calibration?.evidence?.block?.zones.length ? null : highStress ? 3 : 2,
        powerTargetW: profile.ftpW && highStress ? Math.round(profile.ftpW * 0.85) : null,
        highStress, exercises: [], status: "planned", matchedActivityId: null, matchConfidence: null, checkIn: null,
      });
    });
    strengthDays.forEach((day, index) => sessions.push({
      id: randomUUID(), planId: id, scheduledDate: dateForDay(monday, day), scheduledTime: null,
      sport: "strength", title: `Fuerza ${index === 0 ? "A" : "B"}`,
      description: "Sesión general para pedalear mejor y conservar masa muscular. Detente si aparece dolor agudo.",
      durationS: (prefs?.strengthSessionMinutes ?? 30) * 60, rpeTarget: 5, heartRateZone: null, powerTargetW: null, highStress: false,
      exercises: baseExercises.map((exercise) => ({ ...exercise })), status: "planned",
      matchedActivityId: null, matchConfidence: null, checkIn: null,
    }));
  }
  const goalPhrase: Record<CoachingGoalKind, string> = {
    fat_loss: "perder grasa con constancia",
    endurance: "ganar fondo",
    performance: "rendir mejor",
    consistency: "consolidar el hábito",
    custom: "avanzar hacia tu objetivo",
  };
  const plan: TrainingPlan = {
    id, status: "draft", startsOn, endsOn: addDays(startsOn, 27),
    title: `Cuatro semanas para ${goal ? goalPhrase[goal.kind] : "construir ritmo"}`,
    rationale: `Parte de ${Math.round(historicalBikeMinutes)} min semanales observados y reserva ${strengthCount} sesiones de fuerza aparte${goal ? ` al servicio de “${goal.title}”` : ""}. Las semanas propuestas se revisan según lo que completes y tus sensaciones; no son una obligación de aumentar cada semana. La cuarta semana descarga volumen para asimilar el trabajo. ${prefs?.consolidationNote ? `Objetivos de consolidación (no distancias prescritas): ${prefs.consolidationNote}.` : ""}${conservative ? " La calibración inicial propone un ciclo conversacional, sin tempo y sin modificar tus zonas." : ""}`,
    generatedBy: "deterministic", createdAt: new Date().toISOString(), approvedAt: null,
    sessions: sessions.sort((left, right) => left.scheduledDate.localeCompare(right.scheduledDate)),
  };
  if (evidence) plan.rationale += ` En los últimos 90 días: ${evidence.endurance.recent.rides} salidas exteriores, ${Math.round((evidence.endurance.recent.meanDistanceM ?? 0) / 1000)} km de media y ${Math.round((evidence.endurance.recent.maxDistanceM ?? 0) / 1000)} km de máxima; el récord no garantiza repetir esa distancia hoy.`;
  validateTrainingPlan(plan, profile, baseline, assessment, calibration, cycleReviewed);
  return plan;
}

export function validateTrainingPlan(plan: TrainingPlan, profile = readProfile(), baseline = trainingBaseline(), assessment = readAssessment(), calibration: CoachCalibration | null = readCalibration(), cycleReviewed = calibration ? initialCycleState(calibration.createdAt).reviewed : true) {
  const prefs = profile.trainingPreferences;
  if (calibrationIsCurrent(calibration, assessment)) {
    if (calibration?.needsReview) throw new Error("coach_calibration_review_required");
    if (!cycleReviewed && plan.sessions.some((session) => session.sport === "cycling" && (session.highStress || (session.rpeTarget ?? 0) > 3))) throw new Error("coach_initial_plan_must_be_easy");
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(plan.startsOn) || addDays(plan.startsOn, 27) !== plan.endsOn) throw new Error("invalid_plan_range");
  const ids = new Set<string>();
  const dates = new Set<string>();
  const weeks = Array.from({ length: 4 }, () => ({ cyclingS: 0, totalS: 0, hard: 0, strengthDays: [] as string[], rides: 0 }));
  for (const session of plan.sessions) {
    if (ids.has(session.id) || dates.has(session.scheduledDate)) throw new Error("invalid_plan_collision");
    ids.add(session.id); dates.add(session.scheduledDate);
    if (session.scheduledDate < plan.startsOn || session.scheduledDate > plan.endsOn) throw new Error("invalid_plan_session_date");
    const day = new Date(`${session.scheduledDate}T12:00:00Z`).getUTCDay();
    if (!profile.availableDays.includes(day)) throw new Error("invalid_plan_availability");
    if (prefs && session.sport === "cycling" && session.durationS < prefs.minimumRideMinutes * 60) throw new Error("coach_preferences_progression_conflict");
    if (session.durationS < 0 || session.durationS > 21_600) throw new Error("invalid_plan_duration");
    if (session.rpeTarget !== null && (session.rpeTarget < 1 || session.rpeTarget > 10)) throw new Error("invalid_plan_effort");
    const week = Math.floor((Date.parse(`${session.scheduledDate}T12:00:00Z`) - Date.parse(`${plan.startsOn}T12:00:00Z`)) / (7 * 86_400_000));
    weeks[week].totalS += session.durationS;
    if (session.sport === "cycling") { weeks[week].cyclingS += session.durationS; weeks[week].rides += 1; }
    if (session.highStress) weeks[week].hard += 1;
    if (session.sport === "strength") weeks[week].strengthDays.push(session.scheduledDate);
  }
  weeks.forEach((week, index) => {
    if (prefs && (week.rides !== prefs.ridesPerWeek || week.cyclingS > prefs.weeklyCyclingMaxMinutes * 60)) throw new Error("invalid_plan_weekly_capacity");
    if (week.totalS > (prefs ? prefs.weeklyCyclingMaxMinutes + prefs.strengthSessionsPerWeek * prefs.strengthSessionMinutes : profile.weeklyMinutesAvailable) * 60) throw new Error("invalid_plan_weekly_capacity");
    if (week.hard > 1 || week.strengthDays.length !== (prefs?.strengthSessionsPerWeek ?? 2)) throw new Error("invalid_plan_recovery");
    if (week.strengthDays.length === 2 && Math.abs(Date.parse(week.strengthDays[0]) - Date.parse(week.strengthDays[1])) <= 86_400_000) throw new Error("invalid_plan_strength_spacing");
    if (index > 0 && index < 3 && week.cyclingS > weeks[index - 1].cyclingS * 1.101) throw new Error("invalid_plan_progression");
  });
  const hardDates = plan.sessions.filter((session) => session.highStress).map((session) => session.scheduledDate).sort();
  for (let index = 1; index < hardDates.length; index += 1) {
    if (Date.parse(`${hardDates[index]}T12:00:00Z`) - Date.parse(`${hardDates[index - 1]}T12:00:00Z`) <= 86_400_000) {
      throw new Error("invalid_plan_consecutive_intensity");
    }
  }
  if (weeks[3].cyclingS > weeks[2].cyclingS * 0.85) throw new Error("invalid_plan_deload");
  if (baseline.weeklyDurationS > 0 && weeks[0].cyclingS > baseline.weeklyDurationS * 1.101) throw new Error("invalid_plan_baseline_progression");
  if (baseline.weeklyDurationS === 0 && weeks[0].cyclingS > 90 * 60) throw new Error("invalid_plan_beginner_volume");
  if (safetyBlocked(profile, assessment, calibration) && plan.sessions.some((session) => session.highStress)) throw new Error("coach_safety_review_required");
  return true;
}

export function validateRecoveryAdaptation(plan: TrainingPlan, source: TrainingPlan, profile = readProfile()) {
  const today = localDate(new Date().toISOString(),profile.timezone);
  if (plan.startsOn !== source.startsOn || plan.endsOn !== source.endsOn || plan.sessions.length !== source.sessions.length) throw new Error("invalid_plan_recovery");
  for (const old of source.sessions) {
    const next = plan.sessions.find(item => item.scheduledDate === old.scheduledDate);
    if (!next) throw new Error("invalid_plan_recovery");
    if (old.scheduledDate < today) {
      if (next.sport!==old.sport || next.durationS!==old.durationS || next.status!==old.status || next.matchedActivityId!==old.matchedActivityId) throw new Error("invalid_plan_recovery");
      continue;
    }
    if (next.durationS > old.durationS || next.durationS < 0 || (next.rpeTarget ?? 0) > (old.rpeTarget ?? 0) || (next.highStress && !old.highStress)) throw new Error("invalid_plan_recovery");
    if (next.sport !== old.sport && !(old.sport === "cycling" && next.sport === "rest" && next.durationS === 0)) throw new Error("invalid_plan_recovery");
    if (next.sport === "cycling" && profile.trainingPreferences && next.durationS < profile.trainingPreferences.minimumRideMinutes * 60) throw new Error("coach_preferences_progression_conflict");
  }
  return true;
}

function saveProposal(kind: CoachProposal["kind"], summary: string, plan: TrainingPlan) {
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare("UPDATE coach_proposals SET status = 'rejected', resolved_at = ? WHERE status = 'pending'").run(now);
  db.prepare(`INSERT INTO coach_proposals(id, kind, status, summary, payload_json, created_at)
    VALUES (?, ?, 'pending', ?, ?, ?)`).run(id, kind, summary, JSON.stringify(plan), now);
  return readPendingProposal() as CoachProposal;
}

function insertPlan(plan: TrainingPlan) {
  const approvedAt = new Date().toISOString();
  db.prepare(`INSERT INTO training_plans(id, status, starts_on, ends_on, title, rationale,
    generated_by, created_at, approved_at) VALUES (?, 'active', ?, ?, ?, ?, ?, ?, ?)`).run(
    plan.id, plan.startsOn, plan.endsOn, plan.title, plan.rationale, plan.generatedBy, plan.createdAt, approvedAt,
  );
  const insert = db.prepare(`INSERT INTO planned_sessions(id, plan_id, scheduled_date, scheduled_time,
    sport, title, description, duration_s, rpe_target, heart_rate_zone, power_target_w,
    high_stress, exercises_json, status, matched_activity_id, match_confidence)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  plan.sessions.forEach((session) => insert.run(
    session.id, plan.id, session.scheduledDate, session.scheduledTime, session.sport,
    session.title, session.description, session.durationS, session.rpeTarget,
    session.heartRateZone, session.powerTargetW, session.highStress ? 1 : 0,
    JSON.stringify(session.exercises), session.status, session.matchedActivityId, session.matchConfidence,
  ));
  const insertCheckIn = db.prepare("INSERT INTO session_checkins(session_id,perceived_effort,fatigue,pain,pain_area,notes,created_at) VALUES (?,?,?,?,?,?,?)");
  plan.sessions.forEach(session => { if (session.checkIn) insertCheckIn.run(session.id,session.checkIn.perceivedEffort,session.checkIn.fatigue,session.checkIn.pain ? 1 : 0,session.checkIn.painArea,session.checkIn.notes,session.checkIn.createdAt); });
}

export function adjustedPlan(active: TrainingPlan, reason: string, profile = readProfile()) {
  let minimumConflict = false;
  const today = localDate(new Date().toISOString(), profile.timezone);
  const until = addDays(today, 7);
  const id = randomUUID();
  const sessions = active.sessions.map((session): PlannedSession => {
    const future = session.scheduledDate >= today;
    const recoveryWindow = future && session.scheduledDate <= until && session.status === "planned";
    const reducedDuration = recoveryWindow ? Math.max(1200, Math.round(session.durationS * 0.8)) : session.durationS;
    const rest = Boolean(recoveryWindow && session.sport === "cycling" && profile.trainingPreferences && reducedDuration < profile.trainingPreferences.minimumRideMinutes * 60);
    minimumConflict ||= rest;
    return {
      ...session,
      sport: rest ? "rest" : session.sport,
      title: rest ? "Descanso · revisar disponibilidad" : session.title,
      description: rest ? "La reducción necesaria dejaría esta salida por debajo de tu mínimo. Se propone descanso en vez de una salida más corta; revisa esta propuesta antes de aprobarla." : session.description,
      id: randomUUID(),
      planId: id,
      status: session.status,
      matchedActivityId: session.matchedActivityId,
      matchConfidence: session.matchConfidence,
      checkIn: session.checkIn,
      durationS: rest ? 0 : reducedDuration,
      rpeTarget: recoveryWindow && session.rpeTarget !== null ? Math.min(4, session.rpeTarget) : session.rpeTarget,
      highStress: recoveryWindow ? false : session.highStress,
    };
  });
  return {
    ...active,
    id,
    status: "draft" as const,
    title: "Semana reajustada",
    rationale: reason + (minimumConflict ? " La adaptación entra en conflicto con tu duración mínima: se propone descanso en esas fechas, no salidas más cortas." : ""),
    createdAt: new Date().toISOString(),
    approvedAt: null,
    sessions,
  };
}

function responseText(body: JsonObject) {
  if (typeof body.output_text === "string") return body.output_text;
  if (!Array.isArray(body.output)) return null;
  for (const item of body.output) {
    const output = object(item);
    if (!Array.isArray(output?.content)) continue;
    for (const content of output.content) {
      const entry = object(content);
      if (typeof entry?.text === "string") return entry.text;
    }
  }
  return null;
}

async function callCoachModel(userMessage: string) {
  const profile = readProfile();
  if (!config.openaiApiKey || !profile.aiContextConsent) return null;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.coachTimeoutMs);
  const context = {
    coaching: sharedCoachingContext(),
    profile, goals: readGoals().filter((goal) => goal.active), baseline: trainingBaseline(),
    metrics: metricTrends().map(({ type, current, change, confidence }) => ({ type, current, change, confidence })),
    assessment: readAssessment(), calibration: readCalibration(), plan: readActivePlan(), recentMessages: readMessages().slice(-8),
  };
  const schema = {
    type: "object", additionalProperties: false, required: ["reply", "adjustment_needed", "adjustment_summary", "adjustment_kind"],
    properties: {
      reply: { type: "string", minLength: 1, maxLength: 2_000 },
      adjustment_kind: { type: "string", enum: ["none", "recovery", "rebuild"] },
      adjustment_needed: { type: "boolean" },
      adjustment_summary: { type: "string", maxLength: 500 },
    },
  };
  try {
    const response = await fetch(`${config.openaiBaseUrl.replace(/\/$/, "")}/responses`, {
      method: "POST",
      headers: { "Authorization": `Bearer ${config.openaiApiKey}`, "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        model: config.coachModel,
        reasoning: { effort: config.coachReasoningEffort },
        store: false,
        instructions: progressionInstructions + " Eres un entrenador de ciclismo y fuerza. Responde en español claro. No diagnostiques, no prescribas dietas y no inventes datos. Distingue hechos de inferencias. Si detectas dolor, mareo, dolor torácico, desmayo o restricción médica, recomienda detener intensidad y consultar a un profesional. Solo propones cambios: nunca afirmes que ya los aplicaste. adjustment_kind es recovery solo para reducir por una causa concreta, rebuild si se pide progresar o cambiar estructura y none si no hace falta propuesta. adjustment_needed debe concordar. No digas que has creado una propuesta: el servidor puede rechazarla por incompatibilidad.",
        input: JSON.stringify({ message: userMessage, context }),
        text: { format: { type: "json_schema", name: "coach_reply", strict: true, schema } },
        max_output_tokens: 900,
      }),
    });
    if (!response.ok) throw new Error(`openai_${response.status}`);
    const body = await response.json() as JsonObject;
    const text = responseText(body);
    if (!text) throw new Error("openai_empty_response");
    const parsed = JSON.parse(text) as { reply: string; adjustment_needed: boolean; adjustment_summary: string; adjustment_kind: "none" | "recovery" | "rebuild" };
    if (!parsed.reply || typeof parsed.adjustment_needed !== "boolean") throw new Error("openai_invalid_response");
    return parsed;
  } finally {
    clearTimeout(timeout);
  }
}

function fallbackReply(message: string) {
  const lower = message.toLowerCase();
  if (/dolor|mareo|pecho|desmay/.test(lower)) return {
    reply: "No sigas con intensidad mientras aparezca ese síntoma. Marca dolor en el check-in y consulta a un profesional antes de retomar sesiones exigentes.",
    adjustment_needed: Boolean(readActivePlan()), adjustment_summary: "Reducir la próxima semana y retirar la intensidad hasta revisar el síntoma.",
  };
  if (!readProfile().onboardingComplete) return {
    reply: "Primero necesito tu disponibilidad, experiencia, material y límites. Completa Tu punto de partida y después revisaremos tus salidas para elegir una referencia inicial.",
    adjustment_needed: false, adjustment_summary: "",
  };
  if (!readAssessment() && !readCalibration()) return {
    reply: "Tu perfil está listo. Revisa la salida recomendada para establecer tu punto de partida. Si faltan datos, puedes hacer la prueba guiada de 30 minutos.",
    adjustment_needed: false, adjustment_summary: "",
  };
  return {
    reply: "He guardado tu mensaje. Puedo usar el historial, el plan y tus check-ins para orientar la revisión; configura la clave del modelo para recibir una respuesta personalizada.",
    adjustment_needed: false, adjustment_summary: "",
  };
}

function validMetric(type: BodyMetricType, value: number) {
  const limits = metricLimits[type];
  return limits && value >= limits[0] && value <= limits[1];
}

function normalizeMetric(type: BodyMetricType, value: number, unit: string) {
  const normalizedUnit = unit.toLowerCase().replace(/\s+/g, "");
  if (type === "body_mass_kg") {
    if (["lb", "lbs", "pound", "pounds"].includes(normalizedUnit)) return value * 0.45359237;
    if (["g", "gram", "grams"].includes(normalizedUnit)) return value / 1_000;
  }
  if (type === "heart_rate_variability_ms" && ["s", "sec", "second", "seconds"].includes(normalizedUnit)) return value * 1_000;
  if (type === "sleep_hours") {
    if (["min", "minute", "minutes"].includes(normalizedUnit)) return value / 60;
    if (["s", "sec", "second", "seconds"].includes(normalizedUnit)) return value / 3_600;
  }
  return value;
}

function metricType(name: string): BodyMetricType | null {
  const normalized = name.toLowerCase().replace(/[\s-]+/g, "_");
  if (/^(weight|body_mass|weight_&_body_mass)$/.test(normalized)) return "body_mass_kg";
  if (/^(vo2_max|vo2max)$/.test(normalized)) return "vo2_max";
  if (normalized === "resting_heart_rate") return "resting_heart_rate_bpm";
  if (/^(heart_rate_variability|hrv|heart_rate_variability_sdnn)$/.test(normalized)) return "heart_rate_variability_ms";
  if (/^(sleep|sleep_analysis|sleep_duration)$/.test(normalized)) return "sleep_hours";
  return null;
}

export function parseHealthMetricPayload(body: unknown) {
  const root = object(body);
  const metrics = Array.isArray(body) ? body : Array.isArray(root?.metrics) ? root.metrics : Array.isArray(object(root?.data)?.metrics) ? object(root?.data)?.metrics : null;
  if (!Array.isArray(metrics)) throw new Error("invalid_health_metrics_payload");
  const parsed: Array<Omit<BodyMetric, "id" | "createdAt" | "supersedesId">> = [];
  for (const metricValue of metrics) {
    const metric = object(metricValue);
    if (!metric || typeof metric.name !== "string" || !Array.isArray(metric.data)) continue;
    const type = metricType(metric.name);
    if (!type) continue;
    const defaultUnit = typeof metric.units === "string" ? metric.units : metricUnits[type];
    for (const rawValue of metric.data) {
      const record = object(rawValue);
      if (!record) continue;
      const raw = finite(record.qty ?? record.value ?? record.totalSleep ?? record.asleep);
      if (raw === null) continue;
      let observedAt: string;
      try {
        observedAt = parseHealthMetricDate(record.date ?? record.timestamp);
      } catch {
        continue;
      }
      const unit = typeof record.units === "string" ? record.units : defaultUnit;
      const value = normalizeMetric(type, raw, unit);
      if (!validMetric(type, value)) continue;
      const sourceId = typeof record.id === "string"
        ? record.id
        : createHash("sha256").update(`${metric.name}|${observedAt}|${raw}|${unit}`).digest("hex");
      parsed.push({
        type, value, unit: metricUnits[type], observedAt, source: "health_auto_export", sourceId,
        originalValue: raw, originalUnit: unit,
      });
    }
  }
  return parsed;
}

function storeImportedMetrics(metrics: ReturnType<typeof parseHealthMetricPayload>) {
  const statement = db.prepare(`INSERT INTO body_metrics(id, metric_type, value, unit, observed_at,
    source, source_id, original_value, original_unit, supersedes_id, created_at)
    VALUES (?, ?, ?, ?, ?, 'health_auto_export', ?, ?, ?, NULL, ?)
    ON CONFLICT(metric_type, source, source_id) DO UPDATE SET value=excluded.value,
    unit=excluded.unit, observed_at=excluded.observed_at, original_value=excluded.original_value,
    original_unit=excluded.original_unit`);
  const now = new Date().toISOString();
  db.transaction(() => metrics.forEach((metric) => statement.run(
    randomUUID(), metric.type, metric.value, metric.unit, metric.observedAt,
    metric.sourceId, metric.originalValue, metric.originalUnit, now,
  )))();
}

function saveMessage(role: CoachMessage["role"], content: string) {
  const message: CoachMessage = { id: randomUUID(), role, content, createdAt: new Date().toISOString() };
  db.prepare("INSERT INTO coach_messages(id, role, content, created_at) VALUES (?, ?, ?, ?)").run(
    message.id, message.role, message.content, message.createdAt,
  );
  return message;
}

function maybeCreateAdaptation(summary: string) {
  const active = readActivePlan();
  if (!active || readPendingProposal()) return null;
  const plan = adjustedPlan(active, summary);
  validateRecoveryAdaptation(plan, active);
  return saveProposal("plan_adjustment", summary, plan);
}

export function matchActivityToPlannedSession(activityId: string, startAt: string, durationS: number | null) {
  const profile = readProfile();
  const date = localDate(startAt, profile.timezone);
  const rows = db.prepare(`SELECT s.id, s.duration_s durationS FROM planned_sessions s
    JOIN training_plans p ON p.id = s.plan_id
    WHERE p.status = 'active' AND s.scheduled_date = ? AND s.sport IN ('cycling', 'assessment')
      AND s.status = 'planned' AND s.matched_activity_id IS NULL`).all(date) as Array<{ id: string; durationS: number }>;
  if (!rows.length) return null;
  const actual = durationS ?? rows[0].durationS;
  rows.sort((left, right) => Math.abs(left.durationS - actual) - Math.abs(right.durationS - actual));
  const candidate = rows[0];
  const confidence = Math.max(0, 1 - Math.abs(candidate.durationS - actual) / Math.max(candidate.durationS, actual, 1));
  db.prepare(`UPDATE planned_sessions SET matched_activity_id = ?, match_confidence = ?, status = 'completed'
    WHERE id = ?`).run(activityId, confidence, candidate.id);
  return candidate.id;
}

function bootstrap(): CoachBootstrap {
  const profile = readProfile();
  const assessment = readAssessment();
  const calibration = readCalibration();
  const goals = readGoals();
  return {
    configured: Boolean(config.openaiApiKey && profile.aiContextConsent),
    nutritionUrl: config.nutritionUrl,
    profile,
    goals,
    endurance: enduranceProgress(new Date().toISOString(), profile.timezone),
    initialCycle: initialCycleState(calibrationIsCurrent(calibration, assessment) ? calibration?.createdAt : undefined),
    metrics: metricTrends(),
    assessment,
    calibration,
    readiness: { ...coachReadiness(profile, goals.some((goal) => goal.active && goal.priority === "primary"), assessment, calibration), conservative: calibrationIsCurrent(calibration, assessment) && !initialCycleState(calibration?.createdAt).reviewed },
    baseline: trainingBaseline(),
    activePlan: readActivePlan(),
    pendingProposal: readPendingProposal(),
    messages: readMessages(),
  };
}

export function nutritionHandoff(): CoachNutritionHandoffV1 {
  const goal = readGoals().find((item) => item.active && item.priority === "primary") ?? null;
  const weight = metricTrends().find((metric) => metric.type === "body_mass_kg");
  const plan = readActivePlan();
  const nextWeek = plan?.sessions.filter((session) => session.scheduledDate >= localDate(new Date().toISOString(), readProfile().timezone)).slice(0, 7) ?? [];
  return {
    schemaVersion: "coach-nutrition/v1",
    generatedAt: new Date().toISOString(),
    goal: goal ? {
      kind: goal.kind, title: goal.title, targetValue: goal.targetValue,
      targetUnit: goal.targetUnit, targetDate: goal.targetDate,
    } : null,
    body: {
      weightKg: weight?.current ?? null,
      trendKg: weight?.change ?? null,
      observedAt: weight?.points.at(-1)?.observedAt ?? null,
    },
    training: {
      weeklyPlannedMinutes: Math.round(nextWeek.reduce((sum, session) => sum + session.durationS, 0) / 60),
      hardDays: nextWeek.filter((session) => session.highStress).length,
      strengthDays: nextWeek.filter((session) => session.sport === "strength").length,
    },
  };
}

async function requireHealthToken(request: FastifyRequest, reply: { code: (status: number) => { send: (body: unknown) => unknown } }) {
  if (!config.healthAutoExportToken) return reply.code(503).send({ error: "auto_export_not_configured" });
  if (!validHealthToken(request.headers.authorization, config.healthAutoExportToken)) {
    return reply.code(401).send({ error: "invalid_auto_export_token" });
  }
}

export async function registerCoachRoutes(app: FastifyInstance) {
  await registerCalibrationRoutes(app);
  app.post("/api/coach/initial-cycle/review", { preHandler: requireSession }, async (_request, reply) => {
    const calibration = readCalibration();
    const state = initialCycleState(calibration?.createdAt);
    if (!calibration || !state.eligiblePlanId || safetyBlocked(readProfile(), readAssessment(), calibration) || calibration.needsReview) return reply.code(409).send({error:"coach_cycle_review_unavailable"});
    db.prepare("INSERT INTO coach_cycle_reviews(plan_id,reviewed_at) VALUES (?,?) ON CONFLICT(plan_id) DO NOTHING").run(state.eligiblePlanId,new Date().toISOString());
    return bootstrap();
  });
  app.get("/api/coach/bootstrap", { preHandler: requireSession }, async () => bootstrap());
  app.get("/api/coach/nutrition-handoff", { preHandler: requireSession }, async () => nutritionHandoff());

  app.put<{ Body: CoachProfile }>("/api/coach/profile", { preHandler: requireSession }, async (request, reply) => {
    if (!validProfile(request.body)) return reply.code(400).send({ error: "invalid_coach_profile" });
    const now = new Date().toISOString();
    db.prepare(`UPDATE coach_profile SET timezone=?, experience_level=?, available_days=?,
      weekly_minutes_available=?, preferred_ride_days=?, strength_equipment=?, indoor_trainer=?,
      ftp_w=?, limitations=?, medications_or_conditions=?, ai_context_consent=?, safety_answers=?, onboarding_complete=?,
      updated_at=? WHERE id=1`).run(
      request.body.timezone, request.body.experienceLevel, JSON.stringify(request.body.availableDays),
      request.body.weeklyMinutesAvailable, JSON.stringify(request.body.preferredRideDays),
      JSON.stringify(request.body.strengthEquipment), request.body.indoorTrainer ? 1 : 0,
      request.body.ftpW, request.body.limitations.trim(), request.body.medicationsOrConditions.trim(),
      request.body.aiContextConsent ? 1 : 0, JSON.stringify(request.body.safetyAnswers),
      request.body.onboardingComplete ? 1 : 0, now,
    );
    db.prepare("UPDATE coach_profile SET training_preferences=? WHERE id=1").run(request.body.trainingPreferences ? JSON.stringify(request.body.trainingPreferences) : null);
    return readProfile();
  });

  app.post<{ Body: Partial<CoachingGoal> }>("/api/coach/goals", { preHandler: requireSession }, async (request, reply) => {
    if (!validGoal(request.body)) return reply.code(400).send({ error: "invalid_coaching_goal" });
    const id = randomUUID();
    const now = new Date().toISOString();
    db.transaction(() => {
      if (request.body.priority === "primary") db.prepare("UPDATE coaching_goals SET active=0, updated_at=? WHERE priority='primary' AND active=1").run(now);
      db.prepare(`INSERT INTO coaching_goals(id, kind, priority, title, target_value, target_unit,
        target_date, notes, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`).run(
        id, request.body.kind, request.body.priority, request.body.title?.trim(), request.body.targetValue ?? null,
        request.body.targetUnit ?? null, request.body.targetDate ?? null, request.body.notes?.trim() ?? "", now, now,
      );
    })();
    return readGoals().find((goal) => goal.id === id);
  });

  app.put<{ Params: { id: string }; Body: Partial<CoachingGoal> }>("/api/coach/goals/:id", { preHandler: requireSession }, async (request, reply) => {
    if (!validGoal(request.body)) return reply.code(400).send({ error: "invalid_coaching_goal" });
    const existing = db.prepare("SELECT 1 FROM coaching_goals WHERE id=?").get(request.params.id);
    if (!existing) return reply.code(404).send({ error: "coaching_goal_not_found" });
    const now = new Date().toISOString();
    db.transaction(() => {
      if (request.body.priority === "primary") db.prepare("UPDATE coaching_goals SET active=0, updated_at=? WHERE priority='primary' AND active=1 AND id<>?").run(now, request.params.id);
      db.prepare(`UPDATE coaching_goals SET kind=?, priority=?, title=?, target_value=?, target_unit=?,
        target_date=?, notes=?, active=?, updated_at=? WHERE id=?`).run(
        request.body.kind, request.body.priority, request.body.title?.trim(), request.body.targetValue ?? null,
        request.body.targetUnit ?? null, request.body.targetDate ?? null, request.body.notes?.trim() ?? "",
        request.body.active === false ? 0 : 1, now, request.params.id,
      );
    })();
    return readGoals().find((goal) => goal.id === request.params.id);
  });

  app.post<{ Body: Omit<CoachAssessment, "id"> }>("/api/coach/assessment", { preHandler: requireSession }, async (request, reply) => {
    const body = request.body;
    const comfort = object(body.movementComfort);
    const allowed = ["comfortable", "limited", "painful"];
    if (!Date.parse(body.performedAt) || body.durationS < 600 || body.durationS > 7_200
      || body.perceivedEffort < 1 || body.perceivedEffort > 10
      || (body.averageHeartRateBpm !== null && (body.averageHeartRateBpm < 40 || body.averageHeartRateBpm > 230))
      || !comfort || !["squat", "hinge", "push", "pull"].every((key) => allowed.includes(String(comfort[key])))
      || typeof body.notes !== "string" || body.notes.length > 2_000) {
      return reply.code(400).send({ error: "invalid_coach_assessment" });
    }
    const safetyFlag = body.safetyFlag || Object.values(comfort).includes("painful");
    const id = randomUUID();
    db.prepare(`INSERT INTO coach_assessments(id, performed_at, duration_s, average_heart_rate_bpm,
      perceived_effort, recovered_after_minutes, movement_comfort, notes, safety_flag, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, body.performedAt, body.durationS, body.averageHeartRateBpm, body.perceivedEffort,
      body.recoveredAfterMinutes, JSON.stringify(body.movementComfort), body.notes.trim(), safetyFlag ? 1 : 0,
      new Date().toISOString(),
    );
    return readAssessment();
  });

  app.post<{ Body: { type: BodyMetricType; value: number; observedAt: string; supersedesId?: string | null } }>(
    "/api/coach/metrics", { preHandler: requireSession }, async (request, reply) => {
      const { type, value, observedAt, supersedesId = null } = request.body;
      if (!(type in metricUnits) || !Number.isFinite(value) || !validMetric(type, value) || !Date.parse(observedAt)) {
        return reply.code(400).send({ error: "invalid_body_metric" });
      }
      const id = randomUUID();
      db.prepare(`INSERT INTO body_metrics(id, metric_type, value, unit, observed_at, source,
        source_id, original_value, original_unit, supersedes_id, created_at)
        VALUES (?, ?, ?, ?, ?, 'manual', ?, ?, ?, ?, ?)`).run(
        id, type, value, metricUnits[type], new Date(observedAt).toISOString(), id,
        value, metricUnits[type], supersedesId, new Date().toISOString(),
      );
      return readMetricRows(type).find((metric) => metric.id === id);
    },
  );

  app.post<{ Body: { content: string } }>("/api/coach/messages", { preHandler: requireSession }, async (request, reply) => {
    const content = request.body.content?.trim();
    if (!content || content.length > 4_000) return reply.code(400).send({ error: "invalid_coach_message" });
    saveMessage("user", content);
    let result;
    try {
      result = await callCoachModel(content) ?? fallbackReply(content);
    } catch (error) {
      request.log.warn({ err: error }, "Coach model failed; using local fallback");
      result = fallbackReply(content);
    }
    if (result.adjustment_needed && result.adjustment_summary) {
      try {
        if ("adjustment_kind" in result && result.adjustment_kind === "rebuild") {
          const state = bootstrap();
          if (!state.readiness.ready) throw new Error("coach_assessment_required");
          const plan = buildDeterministicPlan(state.profile,state.baseline,state.assessment,state.goals.find(goal => goal.active && goal.priority === "primary") ?? null,state.calibration,state.initialCycle.reviewed,sharedCoachingContext());
          if (!readPendingProposal()) saveProposal("initial_plan",result.adjustment_summary,plan);
        } else if (!("adjustment_kind" in result) || result.adjustment_kind === "recovery") maybeCreateAdaptation(result.adjustment_summary);
      } catch {
        result.reply += " No he creado una propuesta: revisa en Crear mi plan el conflicto entre preferencias, historial o sensaciones. Tu plan activo no ha cambiado.";
      }
    }
    const message = saveMessage("assistant", result.reply);
    return { message, proposal: readPendingProposal() };
  });

  app.post("/api/coach/plans/generate", { preHandler: requireSession }, async (_request, reply) => {
    if (!readGoals().some((goal) => goal.active && goal.priority === "primary")) return reply.code(409).send({ error: "primary_goal_required" });
    const state = bootstrap();
    if (!state.readiness.ready) return reply.code(409).send({ error: state.calibration?.needsReview ? "coach_calibration_review_required" : safetyBlocked(state.profile, state.assessment, state.calibration) ? "coach_safety_review_required" : "coach_assessment_required", reasons: state.readiness.reasons });
    try {
      const plan = buildDeterministicPlan(state.profile, state.baseline, state.assessment, state.goals.find(goal => goal.active && goal.priority === "primary") ?? null, state.calibration, state.initialCycle.reviewed, sharedCoachingContext());
      return saveProposal("initial_plan", "Un ciclo de cuatro semanas basado en tu disponibilidad, historial y referencia inicial.", plan);
    } catch (error) {
      return reply.code(409).send({ error: error instanceof Error ? error.message : "coach_plan_failed" });
    }
  });

  app.post<{ Params: { id: string; action: "approve" | "reject" } }>(
    "/api/coach/proposals/:id/:action", { preHandler: requireSession }, async (request, reply) => {
      if (!["approve", "reject"].includes(request.params.action)) return reply.code(400).send({ error: "invalid_proposal_action" });
      const row = db.prepare(`SELECT id, kind, status, summary, payload_json payloadJson,
        created_at createdAt, resolved_at resolvedAt FROM coach_proposals WHERE id=?`).get(request.params.id) as Record<string, unknown> | undefined;
      if (!row) return reply.code(404).send({ error: "coach_proposal_not_found" });
      const proposal = proposalFromRow(row);
      if (proposal.status !== "pending") return reply.code(409).send({ error: "coach_proposal_resolved" });
      const now = new Date().toISOString();
      if (request.params.action === "reject") {
        db.prepare("UPDATE coach_proposals SET status='rejected', resolved_at=? WHERE id=?").run(now, proposal.id);
        return { status: "rejected" };
      }
      try {
        const state = bootstrap();
        if (!state.readiness.ready) return reply.code(409).send({ error: state.calibration?.needsReview ? "coach_calibration_review_required" : "coach_safety_review_required" });
        if (proposal.kind === "plan_adjustment") {
          const active = readActivePlan();
          if (!active) throw new Error("invalid_plan_recovery");
          validateRecoveryAdaptation(proposal.payload, active);
        } else validateTrainingPlan(proposal.payload);
        db.transaction(() => {
          db.prepare("UPDATE training_plans SET status='superseded' WHERE status='active'").run();
          insertPlan(proposal.payload);
          db.prepare("UPDATE coach_proposals SET status='approved', resolved_at=? WHERE id=?").run(now, proposal.id);
        })();
        return readActivePlan();
      } catch (error) {
        return reply.code(409).send({ error: error instanceof Error ? error.message : "invalid_training_plan" });
      }
    },
  );

  app.patch<{ Params: { id: string }; Body: { scheduledDate?: string; status?: PlannedSession["status"]; checkIn?: Omit<SessionCheckIn, "createdAt">; matchedActivityId?: string | null } }>(
    "/api/coach/sessions/:id", { preHandler: requireSession }, async (request, reply) => {
      const row = db.prepare("SELECT id, scheduled_date scheduledDate, rpe_target rpeTarget FROM planned_sessions WHERE id=?").get(request.params.id) as { id: string; scheduledDate: string; rpeTarget: number | null } | undefined;
      if (!row) return reply.code(404).send({ error: "planned_session_not_found" });
      const body = request.body;
      if (body.scheduledDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(body.scheduledDate)) return reply.code(400).send({ error: "invalid_session_date" });
      if (body.status !== undefined && !["planned", "completed", "skipped"].includes(body.status)) return reply.code(400).send({ error: "invalid_session_status" });
      if (body.checkIn && (body.checkIn.perceivedEffort < 1 || body.checkIn.perceivedEffort > 10
        || body.checkIn.fatigue < 1 || body.checkIn.fatigue > 5 || typeof body.checkIn.pain !== "boolean"
        || body.checkIn.notes.length > 2_000 || body.checkIn.painArea.length > 200)) return reply.code(400).send({ error: "invalid_session_checkin" });
      const now = new Date().toISOString();
      db.transaction(() => {
        db.prepare(`UPDATE planned_sessions SET scheduled_date=COALESCE(?, scheduled_date),
          status=COALESCE(?, status), matched_activity_id=CASE WHEN ? IS NULL THEN matched_activity_id ELSE ? END
          WHERE id=?`).run(body.scheduledDate ?? null, body.status ?? null, body.matchedActivityId ?? null, body.matchedActivityId ?? null, row.id);
        if (body.checkIn) db.prepare(`INSERT INTO session_checkins(session_id, perceived_effort, fatigue,
          pain, pain_area, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(session_id) DO UPDATE SET perceived_effort=excluded.perceived_effort,
          fatigue=excluded.fatigue, pain=excluded.pain, pain_area=excluded.pain_area,
          notes=excluded.notes, created_at=excluded.created_at`).run(
          row.id, body.checkIn.perceivedEffort, body.checkIn.fatigue, body.checkIn.pain ? 1 : 0,
          body.checkIn.painArea.trim(), body.checkIn.notes.trim(), now,
        );
      })();
      const skipped = db.prepare(`SELECT COUNT(*) count FROM planned_sessions s JOIN training_plans p ON p.id=s.plan_id
        WHERE p.status='active' AND s.status='skipped'`).get() as { count: number };
      if (body.checkIn?.pain || (body.checkIn && (body.checkIn.fatigue >= 4 || (row.rpeTarget !== null && body.checkIn.perceivedEffort >= row.rpeTarget + 2))) || skipped.count >= 2) {
        maybeCreateAdaptation(body.checkIn?.pain
          ? "Has indicado dolor: retirar intensidad y reducir la carga de los próximos siete días."
          : "La fatiga, el esfuerzo percibido o las sesiones omitidas aconsejan una semana más ligera.");
      }
      const active = readActivePlan();
      return active?.sessions.find((session) => session.id === row.id) ?? null;
    },
  );

  app.post("/api/auto-export/metrics", { preHandler: requireHealthToken }, async (request, reply) => {
    try {
      const metrics = parseHealthMetricPayload(request.body);
      if (metrics.length > 10_000) return reply.code(413).send({ error: "too_many_health_metrics" });
      storeImportedMetrics(metrics);
      return { accepted: metrics.length };
    } catch (error) {
      request.log.warn({ err: error }, "Rejected Health Auto Export metrics payload");
      return reply.code(400).send({ error: "invalid_health_metrics_payload" });
    }
  });
}
