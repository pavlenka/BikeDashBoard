import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
const source = readFileSync(new URL("../../../public/appearance.js", import.meta.url), "utf8");

function boot(saved: string | null = null, dark = false, storageBlocked = false) {
  const dataset: Record<string, string> = {};
  const style: Record<string, string> = {};
  let themeColor = "";
  let stored = saved;
  const events: Record<string, (event: { key: string | null; newValue: string | null }) => void> = {};
  let mediaChanged = () => {};
  const media = { matches: dark, addEventListener: (_: string, listener: () => void) => { mediaChanged = listener; } };
  const window = { matchMedia: () => media, addEventListener: (name: string, listener: typeof events[string]) => { events[name] = listener; } } as unknown as Window;
  runInNewContext(source, {
    window,
    document: { documentElement: { dataset, style }, querySelector: () => ({ setAttribute: (_: string, value: string) => { themeColor = value; } }) },
    localStorage: { getItem: () => { if (storageBlocked) throw Error("Blocked"); return stored; }, setItem: (_: string, value: string) => { if (storageBlocked) throw Error("Blocked"); stored = value; } },
  });
  return { store: window.bikeAppearance, dataset, style, color: () => themeColor, stored: () => stored,
    system: (value: boolean) => { media.matches = value; mediaChanged(); },
    remote: (value: string | null, key: string | null = "bike-appearance-v1") => events.storage({ key, newValue: value }) };
}

describe("appearance before first paint", () => {
  it("starts light even on a dark device and restores a saved dark choice", () => {
    expect(boot(null, true).dataset.theme).toBe("light");
    const app = boot("dark");
    expect(app.dataset.theme).toBe("dark");
    expect(app.style.colorScheme).toBe("dark");
    expect(app.color()).toBe("#101722");
  });
  it("follows system changes only in automatic mode", () => {
    const app = boot("system"); app.system(true);
    expect(app.store.getSnapshot().resolved).toBe("dark");
    app.store.setPreference("light"); app.system(false); app.system(true);
    expect(app.dataset.theme).toBe("light");
  });
  it("persists choices while keeping stable snapshots for irrelevant changes", () => {
    const app = boot(); const snapshot = app.store.getSnapshot();
    app.system(true); expect(app.store.getSnapshot()).toBe(snapshot);
    app.store.setPreference("dark"); expect(app.stored()).toBe("dark");
    expect(boot(app.stored()).dataset.theme).toBe("dark");
  });
  it("syncs other tabs, ignores unrelated storage and handles clearing preferences", () => {
    const app = boot(); app.remote("dark", "bike-coach-guided-v1");
    expect(app.dataset.theme).toBe("light");
    app.remote("dark"); expect(app.dataset.theme).toBe("dark");
    app.remote(null, null); expect(app.dataset.theme).toBe("light");
  });
  it("falls back from invalid data and permits immediate changes without storage", () => {
    expect(boot("invalid").dataset.theme).toBe("light");
    const app = boot("dark", false, true); app.store.setPreference("dark");
    expect(app.dataset.theme).toBe("dark");
  });
  it("notifies mounted consumers once and cleans up subscriptions", () => {
    const app = boot(); let calls = 0;
    const unsubscribe = app.store.subscribe(() => calls++);
    app.store.setPreference("dark"); app.store.setPreference("dark");
    expect(calls).toBe(1); unsubscribe(); app.store.setPreference("light");
    expect(calls).toBe(1);
  });
});
