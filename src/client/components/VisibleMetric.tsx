import type { ReactNode } from "react";
import { useMetricVisibility, hasMetricData, type OptionalMetric } from "../lib/metricVisibility";

export function VisibleMetric({ metric, value, children }: { metric: OptionalMetric; value: unknown; children: ReactNode }) {
  const { visible } = useMetricVisibility();
  return visible(metric, hasMetricData(value)) ? children : null;
}
