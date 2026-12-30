import { AppIcon } from "./AppIcon";
import { metricTone, type MetricTone } from "../lib/metricTheme";
export type { MetricTone } from "../lib/metricTheme";
import { useMetricVisibility, hasMetricData, type OptionalMetric } from "../lib/metricVisibility";
import type { ReactNode } from "react";

export type MetricIcon = "distance" | "time" | "elevation" | "rides" | "energy" | "heart" | "speed" | "power" | "cadence" | "body" | "sun" | "moon" | "appearance";
export function IconBadge({ icon, tone = metricTone(icon), small = false }: { icon: MetricIcon; tone?: MetricTone; small?: boolean }) {
  return <span className={`icon-badge icon-badge--${tone}${small ? " icon-badge--small" : ""}`} aria-hidden="true"><AppIcon name={icon} /></span>;
}
export function MetricCard({ label, value, unit, context, contextInside = false, icon, metric, hasData, tone = metricTone(icon), featured = false }: { label: string; value: ReactNode; unit?: string; context?: ReactNode; contextInside?: boolean; icon: MetricIcon; metric?: OptionalMetric; hasData?: boolean; tone?: MetricTone; featured?: boolean }) {
  const { visible } = useMetricVisibility();
  const iconMetric: Partial<Record<MetricIcon, OptionalMetric>> = { time: "movingTime", elevation: "elevation", energy: "energy", speed: "speed", heart: "heartRate", power: "power", cadence: "cadence", body: "body" };
  // Total duration is core information; movement time has its own setting.
  const key = metric ?? (icon === "time" ? undefined : iconMetric[icon]);
  if (!visible(key, hasData ?? hasMetricData(value))) return null;
  const parts = !unit && typeof value === "string" ? value.match(/^(.*?)[ \u00a0]+(km\/h|kcal|ppm|rpm|km|m|W)$/) : null;
  const duration = !unit && typeof value === "string" ? value.match(/^(\d+) h (\d+) min$/) : null;
  const displayValue = parts ? parts[1] : value;
  const displayUnit = unit ?? parts?.[2];
  return <article data-tone={tone} className={`metric-card metric-card--${tone}${featured ? " metric-card--featured" : ""}`}>
    <header className="metric-card__heading"><IconBadge icon={icon} tone={tone} /><span className="metric-card__label">{label}</span></header>
    <div className="metric-card__readout">
      <strong className="metric-card__value"><span className="metric-card__value-line">{duration ? <><span className="metric-card__duration-part">{duration[1]} <small className="metric-card__unit">h</small></span><span className="metric-card__duration-part">{duration[2]} <small className="metric-card__unit">min</small></span></> : <><span className={displayUnit ? "metric-card__number" : undefined}>{displayValue}</span>{displayUnit && <> <small className="metric-card__unit">{displayUnit}</small></>}</>}</span></strong>
      {contextInside && context && <div className="metric-card__context">{context}</div>}
    </div>
    {!contextInside && context && <div className="metric-card__context">{context}</div>}
  </article>;
}
