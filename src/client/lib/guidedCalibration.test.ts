import { describe, expect, it } from "vitest";
import { finishTimer, guidedMatches, pauseTimer, restoreTimer, timerElapsed, timerPhase, type GuidedTimerState } from "../../shared/guidedCalibration";
import type { CalibrationCandidate, GuidedCalibrationRun } from "../../shared/contracts";
const start = Date.parse("2026-09-25T10:00:00Z");
const state: GuidedTimerState = { version: 1, startedAt: start, resumedAt: start, accumulatedMs: 0, endedAt: null };
describe("guided calibration timer", () => {
  it("changes phase on elapsed wall time, even after background throttling", () => {
    expect(timerPhase(timerElapsed(state, start + 600_000))).toEqual({ index: 1, remainingS: 720 });
    expect(timerPhase(timerElapsed(state, start + 1_320_000))).toEqual({ index: 2, remainingS: 480 });
    expect(timerPhase(timerElapsed(state, start + 1_900_000))).toEqual({ index: 3, remainingS: 0 });
  });
  it("excludes pauses and restores a reload without resetting progress", () => {
    const paused = pauseTimer(state, start + 300_000);
    expect(timerElapsed(paused, start + 600_000)).toBe(300_000);
    const resumed = { ...paused, resumedAt: start + 600_000 };
    const restored = restoreTimer(JSON.stringify(resumed), start + 900_000)!;
    expect(timerElapsed(restored, start + 900_000)).toBe(600_000);
    expect(finishTimer(resumed, start + 2_200_000).endedAt).toBe(start + 2_100_000);
  });
  it("restores completion at the actual deadline, without asserting workout completion", () => {
    const restored = restoreTimer(JSON.stringify(state), start + 3_600_000)!;
    expect(restored.endedAt).toBe(start + 1_800_000);
    expect(restored).not.toHaveProperty("completed");
  });
  it("discards cancelled, corrupt, future, or stale state", () => {
    expect(restoreTimer(null, start)).toBeNull();
    expect(restoreTimer("broken", start)).toBeNull();
    expect(restoreTimer(JSON.stringify(state), start - 1)).toBeNull();
    expect(restoreTimer(JSON.stringify(state), start + 86_400_001)).toBeNull();
  });
  it("offers multiple temporal matches without silently choosing one", () => {
    const run: GuidedCalibrationRun = { startedAt: new Date(start).toISOString(), endedAt: new Date(start + 1_800_000).toISOString(), activeSeconds: 1800, completed: true };
    const candidate = (id: string, shift: number) => ({ activityId: id, startAt: new Date(start + shift).toISOString(), endAt: new Date(start + shift + 1_800_000).toISOString() } as CalibrationCandidate);
    expect(guidedMatches([candidate("wrong", 3_600_000), candidate("near", 60_000), candidate("exact", 0)], run).map((v) => v.activityId)).toEqual(["exact", "near"]);
  });
});
