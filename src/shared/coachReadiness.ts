import type { CoachAssessment, CoachCalibration, CoachProfile, CoachReadiness } from "./contracts.js";

export function calibrationIsCurrent(calibration: CoachCalibration | null, assessment: CoachAssessment | null) {
  return Boolean(calibration && (!assessment || Date.parse(calibration.createdAt) >= Date.parse(assessment.createdAt ?? assessment.performedAt)));
}

export function hasUnknownSafetyFeedback(calibration: CoachCalibration) {
  return calibration.feedback.discomfort === "unknown" || Object.values(calibration.feedback.movementComfort).includes("unknown");
}

export function calibrationSafetyBlocked(assessment: CoachAssessment | null, calibration: CoachCalibration | null) {
  if (!calibrationIsCurrent(calibration, assessment)) return Boolean(assessment?.safetyFlag);
  return Boolean(calibration?.safetyFlag || (assessment?.safetyFlag && calibration && hasUnknownSafetyFeedback(calibration)));
}

export function coachReadiness(profile: CoachProfile, hasGoal: boolean, assessment: CoachAssessment | null, calibration: CoachCalibration | null): CoachReadiness {
  const current = calibrationIsCurrent(calibration, assessment) ? calibration : null;
  const reasons: string[] = [];
  if (!profile.onboardingComplete) reasons.push("Completa tu punto de partida.");
  if (!hasGoal) reasons.push("Elige un objetivo principal.");
  if (!current && !assessment) reasons.push("Usa una salida registrada o completa la prueba guiada.");
  if (current?.needsReview) reasons.push(current.reviewReason ?? "Revisa la salida utilizada para calibrar.");
  if (Object.values(profile.safetyAnswers).some(Boolean) || calibrationSafetyBlocked(assessment, calibration)) reasons.push("Revisa las molestias o restricciones indicadas antes de generar un plan.");
  return { ready: reasons.length === 0, reasons, calibrationSource: current?.source ?? (assessment ? "legacy" : null), conservative: Boolean(current) };
}
