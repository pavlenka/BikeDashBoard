import { metricTone, toneToken, type VisualMetric } from "./metricTheme";

/** CSS owns the palette for DOM controls, canvas charts and MapLibre layers. */
export function readVisualTheme() {
  const style = getComputedStyle(document.documentElement);
  const value = (name: string) => style.getPropertyValue(`--${name}`).trim();
  return {
    dark: document.documentElement.dataset.theme === "dark",
    route: value("route"),
    signal: value("signal"),
    amber: value("amber"),
    yellow: value("yellow"),
    redline: value("redline"),
    violet: value("violet"),
    ink: value("ink"),
    muted: value("graphite"),
    rule: value("rule"),
    paper: value("paper"),
    speedLow: value("speed-low"),
    speedMid: value("speed-mid"),
    speedHigh: value("speed-high"),
    font: getComputedStyle(document.body).fontFamily,
    reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    tooltip: {
      confine: true,
      backgroundColor: value("paper"),
      borderColor: "transparent",
      textStyle: { color: value("ink"), fontFamily: getComputedStyle(document.body).fontFamily },
      extraCssText: "border-radius:16px;padding:12px 16px;box-shadow:var(--relief-shadow);",
    },
  };
}

/** Production CSS can shorten palette tokens, e.g. #ffffff becomes #fff. */
function colorChannels(color: string) {
  const hex = color.trim().replace(/^#/, "");
  const expanded = hex.length === 3 ? [...hex].map(channel => channel + channel).join("") : hex;
  return [0, 2, 4].map(offset => parseInt(expanded.slice(offset, offset + 2), 16));
}

/** MapLibre needs explicit alpha rather than CSS suffixes. */
export function colorWithAlpha(color: string, alpha: number) {
  return `rgba(${colorChannels(color).join(",")},${alpha})`;
}

/** ECharts receives resolved colors; CSS color-mix cannot be drawn onto canvas. */
function mix(color: string, base: string, amount: number) {
  const background = colorChannels(base);
  const channels = colorChannels(color).map((channel, index) => Math.round(channel * amount + background[index] * (1 - amount)));
  return `rgb(${channels.join(",")})`;
}

export function metricChartStyle(theme: ReturnType<typeof readVisualTheme>, metric: VisualMetric) {
  const color = theme[toneToken[metricTone(metric)]];
  const gradient = (from: string, to: string) => ({
    type: "linear" as const, x: 0, y: 0, x2: 0, y2: 1,
    colorStops: [{ offset: 0, color: from }, { offset: 1, color: to }],
  });
  return {
    color,
    area: gradient(colorWithAlpha(color, 0.24), colorWithAlpha(color, 0.015)),
    bar: (selected = false) => ({
      color: gradient(mix(color, theme.paper, selected ? 0.95 : 0.64), color),
      borderRadius: [7, 7, 0, 0],
      borderWidth: 0,
      shadowBlur: selected ? 12 : 4,
      shadowOffsetY: 3,
      shadowColor: colorWithAlpha(color, theme.dark ? 0.16 : 0.2),
    }),
    tooltip: {
      ...theme.tooltip,
      backgroundColor: mix(color, theme.paper, theme.dark ? 0.1 : 0.06),
      borderColor: "transparent",
    },
  };
}
