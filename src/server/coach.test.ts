import { describe, expect, it, vi } from "vitest";

vi.mock("./calibrationStore.js", () => ({ readCalibration: () => null, registerCalibrationRoutes: vi.fn() }));
vi.mock("./db.js", () => ({ db: {} }));
vi.mock("./auth.js", () => ({ requireSession: vi.fn() }));

import type { CoachCalibration, CoachProfile, TrainingBaseline } from "../shared/contracts.js";
import {
  buildDeterministicPlan,
  adjustedPlan,
  validateRecoveryAdaptation,
  parseHealthMetricPayload,
  validateTrainingPlan,
} from "./coach.js";

const profile: CoachProfile = {
  timezone: "Europe/Madrid",
  experienceLevel: "intermediate",
  availableDays: [1, 3, 5, 6],
  weeklyMinutesAvailable: 240,
  preferredRideDays: [3, 6],
  strengthEquipment: ["bodyweight"],
  indoorTrainer: false,
  ftpW: null,
  limitations: "",
  medicationsOrConditions: "",
  aiContextConsent: false,
  safetyAnswers: {
    chestPain: false,
    faintingOrDizziness: false,
    medicalRestriction: false,
    currentInjury: false,
  },
  onboardingComplete: true,
  updatedAt: "2026-08-27T10:00:00Z",
};

const baseline: TrainingBaseline = {
  historyWeeks: 8,
  weeklyDurationS: 7_200,
  weeklyDistanceM: 45_000,
  weeklyTrainingLoad: 9_000,
  ridesPerWeek: 2,
  dataConfidence: "good",
};

describe("Health metric ingestion", () => {
  it("normalizes supported Health Auto Export metrics and keeps original values", () => {
    const result = parseHealthMetricPayload({ metrics: [
      { name: "weight_&_body_mass", units: "lb", data: [{ date: "2026-08-27 08:00:00 +0200", qty: 176 }] },
      { name: "vo2_max", units: "mL/kg/min", data: [{ date: "2026-08-27 08:00:00 +0200", qty: 43.2 }] },
      { name: "heart_rate_variability", units: "s", data: [{ date: "2026-08-27 08:00:00 +0200", qty: 0.052 }] },
      { name: "sleep_analysis", units: "min", data: [{ date: "2026-08-27 08:00:00 +0200", totalSleep: 450 }] },
    ] });

    expect(result).toHaveLength(4);
    expect(result[0]).toMatchObject({ type: "body_mass_kg", originalValue: 176, originalUnit: "lb" });
    expect(result[0].value).toBeCloseTo(79.83, 1);
    expect(result[2]).toMatchObject({ type: "heart_rate_variability_ms", value: 52 });
    expect(result[3]).toMatchObject({ type: "sleep_hours", value: 7.5 });
  });

  it("ignores unsupported metrics and invalid values", () => {
    const result = parseHealthMetricPayload({ metrics: [
      { name: "step_count", units: "count", data: [{ date: "2026-08-27 08:00:00 +0200", qty: 8_000 }] },
      { name: "vo2_max", units: "mL/kg/min", data: [{ date: "bad", qty: 500 }] },
    ] });
    expect(result).toEqual([]);
  });
});

describe("deterministic coach plan", () => {
  it("builds four valid weeks with two strength days, one hard ride and a deload", () => {
    const plan = buildDeterministicPlan(profile, baseline, null, null);
    expect(plan.sessions).toHaveLength(16);
    for (let week = 0; week < 4; week += 1) {
      const sessions = plan.sessions.slice(week * 4, week * 4 + 4);
      expect(sessions.filter((session) => session.sport === "strength")).toHaveLength(2);
      expect(sessions.filter((session) => session.highStress)).toHaveLength(week === 3 ? 0 : 1);
    }
    const cyclingByWeek = Array.from({ length: 4 }, (_, week) => plan.sessions.slice(week * 4, week * 4 + 4)
      .filter((session) => session.sport === "cycling").reduce((sum, session) => sum + session.durationS, 0));
    expect(cyclingByWeek[3]).toBeLessThan(cyclingByWeek[2]);
    expect(validateTrainingPlan(plan, profile, baseline, null)).toBe(true);
  });

  it("rejects collisions and safety-risk intensity", () => {
    const plan = buildDeterministicPlan(profile, baseline, null, null);
    plan.sessions[1].scheduledDate = plan.sessions[0].scheduledDate;
    expect(() => validateTrainingPlan(plan, profile, baseline, null)).toThrow("invalid_plan_collision");

    const unsafe = { ...profile, safetyAnswers: { ...profile.safetyAnswers, chestPain: true } };
    expect(() => buildDeterministicPlan(unsafe, baseline, null, null)).toThrow("coach_safety_review_required");
  });
});

describe("endurance preferences", () => {
  const endurance: CoachProfile = { ...profile, availableDays: [3,6], trainingPreferences: { ridesPerWeek:2, weeklyCyclingMinMinutes:240, weeklyCyclingMaxMinutes:360, minimumRideMinutes:90, strengthSessionsPerWeek:0, strengthSessionMinutes:30, consolidationNote:"Consolidar 45–50 km y repetir 60 km." } };
  const enduranceBaseline = { ...baseline, weeklyDurationS: 240*60 };
  it("builds two outdoor sessions, a 90-minute habitual ride and a longer ride, without mandatory strength", () => {
    const plan = buildDeterministicPlan(endurance,enduranceBaseline,null,null,null);
    expect(plan.sessions).toHaveLength(8);
    expect(plan.sessions.every(session => session.sport==='cycling' && session.durationS>=5400)).toBe(true);
    expect(plan.sessions[0].durationS).toBe(5400);
    expect(plan.sessions[1].durationS).toBeGreaterThan(plan.sessions[0].durationS);
    expect(validateTrainingPlan(plan,endurance,enduranceBaseline,null,null)).toBe(true);
  });
  it("reports a conflict instead of silently prescribing shorter rides", () => {
    expect(() => buildDeterministicPlan(endurance,baseline,null,null,null)).toThrow("coach_preferences_progression_conflict");
    const plan = buildDeterministicPlan(endurance,enduranceBaseline,null,null,null);
    plan.sessions[0].durationS=2700;
    expect(() => validateTrainingPlan(plan,endurance,enduranceBaseline,null,null)).toThrow("coach_preferences_progression_conflict");
  });
  it("retains progression and availability checks", () => {
    const plan = buildDeterministicPlan(endurance,enduranceBaseline,null,null,null);
    plan.sessions[2].durationS+=7200;
    expect(() => validateTrainingPlan(plan,endurance,enduranceBaseline,null,null)).toThrow();
    const extra = buildDeterministicPlan(endurance,enduranceBaseline,null,null,null);
    extra.sessions[0].scheduledDate=extra.startsOn;
    expect(() => validateTrainingPlan(extra,endurance,enduranceBaseline,null,null)).toThrow("invalid_plan_availability");
  });
  it("counts optional strength outside the cycling budget", () => {
    const withStrength = {...endurance,availableDays:[1,3,5,6],trainingPreferences:{...endurance.trainingPreferences!,strengthSessionsPerWeek:2}};
    const plan = buildDeterministicPlan(withStrength,enduranceBaseline,null,null,null);
    expect(plan.sessions.filter(s => s.sport==='strength')).toHaveLength(8);
    expect(plan.sessions.filter(s => s.sport==='cycling')).toHaveLength(8);
  });
});

 describe("cycle review and minimum-duration adaptations", () => {
  const calibration: CoachCalibration = { id:"calibration", source:"manual", activityId:null, evidence:null, feedback:{perceivedEffort:3, discomfort:"none",recoveredAfterMinutes:10,movementComfort:{squat:"comfortable",hinge:"comfortable",push:"comfortable",pull:"comfortable"},notes:""}, guidedRun:null,safetyFlag:false,needsReview:false,reviewReason:null,createdAt:"2026-08-01T00:00:00Z" };
  it("allows varied work after review without invalidating the calibration", () => {
    const initial = buildDeterministicPlan(profile,baseline,null,null,calibration,false);
    expect(initial.sessions.some(s=>s.highStress)).toBe(false);
    const reviewed = buildDeterministicPlan(profile,baseline,null,null,calibration,true);
    expect(reviewed.sessions.some(s=>s.highStress)).toBe(true);
    expect(()=>validateTrainingPlan(reviewed,profile,baseline,null,calibration,false)).toThrow("coach_initial_plan_must_be_easy");
    expect(()=>buildDeterministicPlan(profile,baseline,null,null,{...calibration,needsReview:true},true)).toThrow("coach_calibration_review_required");
  });
  it("proposes rest instead of a shorter ride and leaves the active plan untouched", () => {
    const p: CoachProfile={...profile,availableDays:[3,6],trainingPreferences:{ridesPerWeek:2,weeklyCyclingMinMinutes:240,weeklyCyclingMaxMinutes:360,minimumRideMinutes:90,strengthSessionsPerWeek:0,strengthSessionMinutes:30,consolidationNote:""}};
    const plan=buildDeterministicPlan(p,{...baseline,weeklyDurationS:14400},null,null,null);
    // Place the first two rides in the recovery window independently of the current weekday.
    plan.sessions[0].scheduledDate=new Date().toISOString().slice(0,10);
    plan.sessions[1].scheduledDate=new Date(Date.now()+86400000).toISOString().slice(0,10);
    const original=JSON.stringify(plan);
    const adapted=adjustedPlan(plan,"Fatiga elevada registrada",p);
    expect(adapted.sessions[0]).toMatchObject({sport:"rest",durationS:0,highStress:false});
    expect(adapted.rationale).toContain("conflicto");
    expect(validateRecoveryAdaptation(adapted,plan,p)).toBe(true);
    expect(JSON.stringify(plan)).toBe(original);
    adapted.sessions[0].sport="cycling";
    adapted.sessions[0].durationS=2700;
    expect(()=>validateRecoveryAdaptation(adapted,plan,p)).toThrow("coach_preferences_progression_conflict");
  });
});
