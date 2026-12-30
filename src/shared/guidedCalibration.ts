import type { CalibrationCandidate, GuidedCalibrationRun } from "./contracts.js";

export const GUIDED_PHASES = [
  { durationS: 600, title: "Calienta con calma", instruction: "Pedalea muy suave. Deberías poder conversar sin esfuerzo." },
  { durationS: 720, title: "Mantén un esfuerzo 6 de 10", instruction: "Un esfuerzo moderado y controlado. Puedes hablar, pero cantar cuesta. No persigas una velocidad ni llegues al máximo." },
  { durationS: 480, title: "Vuelve a la calma", instruction: "Baja la resistencia y pedalea muy suave, dejando que la respiración se calme." },
] as const;
export const GUIDED_DURATION_S = 1_800;
export interface GuidedTimerState {
  version: 1;
  startedAt: number;
  resumedAt: number | null;
  accumulatedMs: number;
  endedAt: number | null;
}
export function timerElapsed(state: GuidedTimerState, now: number) {
  return Math.min(GUIDED_DURATION_S * 1_000, Math.max(0, state.accumulatedMs + (state.resumedAt === null ? 0 : Math.max(0, now - state.resumedAt))));
}
export function timerPhase(elapsedMs: number) {
  let boundary = 0;
  for (let i = 0; i < GUIDED_PHASES.length; i++) {
    boundary += GUIDED_PHASES[i].durationS * 1_000;
    if (elapsedMs < boundary) return { index: i, remainingS: Math.ceil((boundary - elapsedMs) / 1_000) };
  }
  return { index: 3, remainingS: 0 };
}
export function pauseTimer(state: GuidedTimerState, now: number): GuidedTimerState {
  return { ...state, accumulatedMs: timerElapsed(state, now), resumedAt: null };
}
export function finishTimer(state: GuidedTimerState, now: number): GuidedTimerState {
  const finish = state.resumedAt === null ? now : state.resumedAt + GUIDED_DURATION_S * 1_000 - state.accumulatedMs;
  return { ...pauseTimer(state, now), endedAt: Math.min(now, finish) };
}
export function restoreTimer(raw: string | null, now: number): GuidedTimerState | null {
  try {
    const s = JSON.parse(raw ?? "null") as GuidedTimerState | null;
    if (!s || s.version !== 1 || !Number.isFinite(s.startedAt) || s.startedAt > now || now - s.startedAt > 86_400_000
      || !Number.isFinite(s.accumulatedMs) || s.accumulatedMs < 0 || s.accumulatedMs > GUIDED_DURATION_S * 1_000
      || (s.resumedAt !== null && (!Number.isFinite(s.resumedAt) || s.resumedAt < s.startedAt || s.resumedAt > now))
      || (s.endedAt !== null && (!Number.isFinite(s.endedAt) || s.endedAt < s.startedAt || s.endedAt > now))) return null;
    return timerElapsed(s, now) >= GUIDED_DURATION_S * 1_000 && !s.endedAt ? finishTimer(s, now) : s;
  } catch { return null; }
}
export function guidedMatches(candidates: CalibrationCandidate[], run: GuidedCalibrationRun) {
  const start = Date.parse(run.startedAt); const end = Date.parse(run.endedAt);
  return candidates.map((candidate) => ({ candidate, overlap: Math.max(0, Math.min(end, Date.parse(candidate.endAt)) - Math.max(start, Date.parse(candidate.startAt))) }))
    .filter((item) => item.overlap >= (end - start) * 0.8)
    .sort((a, b) => b.overlap - a.overlap).map((item) => item.candidate);
}
