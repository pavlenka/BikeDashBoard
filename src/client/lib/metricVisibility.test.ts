import { describe, expect, it } from "vitest";
import { createVisibilityStore, hasMetricData, metricVisible, parseVisibility, visibilityKey } from "./metricVisibility";

describe("metric visibility", () => {
  it("hides absent readings by default and keeps recorded zeroes", () => {
    const preferences = parseVisibility(null);
    expect(preferences.hideEmpty).toBe(true);
    for (const value of [null, undefined, NaN, Infinity, "", "—", "Sin dato"]) expect(hasMetricData(value)).toBe(false);
    for (const value of [0, 150, "0 W", "1 h 00 min"]) expect(hasMetricData(value)).toBe(true);
    expect(metricVisible(preferences, "power", false)).toBe(false);
    expect(metricVisible(preferences, "power", hasMetricData(0))).toBe(true);
  });
  it("explicitly hidden sensors stay hidden even with data or empty-data hiding disabled", () => {
    const preferences = { hideEmpty: false, hidden: ["power", "cadence"] as const };
    expect(metricVisible({ ...preferences, hidden: [...preferences.hidden] }, "power", true)).toBe(false);
    expect(metricVisible({ ...preferences, hidden: [...preferences.hidden] }, "cadence", false)).toBe(false);
    expect(metricVisible({ ...preferences, hidden: [...preferences.hidden] }, "heartRate", false)).toBe(true);
  });
  it("sanitizes saved settings without accepting unknown metric keys", () => {
    expect(parseVisibility('{"hideEmpty":false,"hidden":["power","power","unknown",42]}')).toEqual({ hideEmpty: false, hidden: ["power"] });
    expect(parseVisibility("broken")).toEqual({ hideEmpty: true, hidden: [] });
    expect(parseVisibility('{"hideEmpty":"false","hidden":{}}')).toEqual({ hideEmpty: true, hidden: [] });
  });
  it("persists changes and restores them in a fresh store", () => {
    const saved = new Map<string, string>();
    const storage = { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => { saved.set(key, value); } };
    const store = createVisibilityStore(storage);
    store.set({ hideEmpty: true, hidden: ["power", "cadence"] });
    expect(createVisibilityStore(storage).getSnapshot()).toEqual({ hideEmpty: true, hidden: ["power", "cadence"] });
  });
  it("syncs relevant storage events, ignores unrelated ones and resets on clear", () => {
    const store = createVisibilityStore();
    const initial = store.getSnapshot();
    let updates = 0;
    const unsubscribe = store.subscribe(() => updates++);
    store.receive("unrelated", '{"hidden":["power"]}');
    expect(store.getSnapshot()).toBe(initial);
    store.receive(visibilityKey, '{"hidden":["power"]}');
    expect(store.getSnapshot().hidden).toEqual(["power"]);
    store.receive(null, null);
    expect(store.getSnapshot()).toEqual(initial);
    expect(updates).toBe(2);
    unsubscribe();
    store.set({ hideEmpty: false, hidden: [] });
    expect(updates).toBe(2);
  });
  it("keeps settings usable when reading or writing storage throws", () => {
    const store = createVisibilityStore({ getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); } });
    store.set({ hideEmpty: false, hidden: ["power"] });
    expect(store.getSnapshot()).toEqual({ hideEmpty: false, hidden: ["power"] });
  });
});
