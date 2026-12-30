import { afterEach, describe, expect, it, vi } from "vitest";
import { colorWithAlpha, metricChartStyle, readVisualTheme } from "./visualTheme";

function theme(paper: string) {
  const tokens: Record<string, string> = {
    "--paper": paper, "--route": "#2563eb", "--signal": "#0f766e",
    "--violet": "#7c3aed", "--amber": "#b45309", "--redline": "#c2414b", "--yellow": "#b18e00",
    "--ink": "#172b3a", "--graphite": "#47596b", "--rule": "#d8e2ed",
  };
  vi.stubGlobal("document", { documentElement: { dataset: { theme: "light" } }, body: {} });
  vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: (key: string) => tokens[key] ?? "", fontFamily: "sans-serif" }));
  vi.stubGlobal("window", { matchMedia: () => ({ matches: false }) });
  return readVisualTheme();
}

afterEach(() => vi.unstubAllGlobals());

describe("production chart colors", () => {
  it.each(["distance", "elevation", "time", "energy", "heart", "rides"] as const)("keeps %s gradients valid when CSS minification shortens white", metric => {
    const development = metricChartStyle(theme("#ffffff"), metric);
    const production = metricChartStyle(theme("#fff"), metric);
    expect(production.tooltip).toEqual(development.tooltip);
    expect(production.bar()).toEqual(development.bar());
    expect(production.bar(true)).toEqual(development.bar(true));
    expect(JSON.stringify(production.bar())).not.toContain("NaN");
  });

  it("accepts both short and full hex tokens when adding alpha for charts and maps", () => {
    expect(colorWithAlpha("#abc", 0.24)).toBe("rgba(170,187,204,0.24)");
    expect(colorWithAlpha("#abc", 0.24)).toBe(colorWithAlpha("#aabbcc", 0.24));
    expect(colorWithAlpha("#000", 0)).toBe("rgba(0,0,0,0)");
  });
});
