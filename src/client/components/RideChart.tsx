import { ElevationProfile } from "./ElevationProfile";
import { useRouteTerrain } from "../lib/useRouteTerrain";
import { useMetricVisibility, hasMetricData, type OptionalMetric } from "../lib/metricVisibility";
import { useAppearance } from "../lib/appearance";
import { useCanvasChart } from "../lib/useCanvasChart";
import { metricChartStyle, readVisualTheme } from "../lib/visualTheme";
import { metricTone } from "../lib/metricTheme";
import { useEffect, useState } from "react";
import * as echarts from "echarts/core";
import { GridComponent, MarkLineComponent, TooltipComponent } from "echarts/components";
import { LineChart } from "echarts/charts";
import { CanvasRenderer } from "echarts/renderers";

import type { RoutePoint } from "../../shared/contracts";
import { formatTime } from "../lib/format";

echarts.use([GridComponent, MarkLineComponent, TooltipComponent, LineChart, CanvasRenderer]);

type RideMetric = "elevationM" | "heartRateBpm" | "speedMps" | "powerW" | "cadenceRpm";

const metrics: Record<RideMetric, { label: string; unit: string; value: (point: RoutePoint) => number | null | undefined }> = {
  elevationM: { label: "Elevación", unit: "m", value: (point) => point.elevationM },
  heartRateBpm: { label: "Pulso", unit: "ppm", value: (point) => point.heartRateBpm },
  speedMps: { label: "Velocidad", unit: "km/h", value: (point) => point.speedMps === null || point.speedMps === undefined ? null : point.speedMps * 3.6 },
  powerW: { label: "Potencia", unit: "W", value: (point) => point.powerW },
  cadenceRpm: { label: "Cadencia", unit: "rpm", value: (point) => point.cadenceRpm },
};

function SensorRideChart({ points, onHover }: { points: RoutePoint[]; onHover: (index: number) => void }) {
  const { ref, chartRef } = useCanvasChart();
  const { resolved } = useAppearance();
  const { visible, preferences } = useMetricVisibility();
  const metricKeys: Record<RideMetric, OptionalMetric> = { elevationM: "elevation", heartRateBpm: "heartRate", speedMps: "speed", powerW: "power", cadenceRpm: "cadence" };
  const available = (Object.keys(metrics) as RideMetric[]).filter(key => key !== "elevationM" && visible(metricKeys[key], points.some(point => hasMetricData(metrics[key].value(point)))));
  const [metric, setMetric] = useState<RideMetric>(available.includes("elevationM") ? "elevationM" : available[0] ?? "elevationM");
  const selectedMetric = available.includes(metric) ? metric : available[0];
  useEffect(() => {
    if (!chartRef.current) return;
    const theme = readVisualTheme();
    const metric = selectedMetric;
    if (!metric) { chartRef.current.clear(); return; }
    const chart = chartRef.current;
    const visual = metricChartStyle(theme, metric);
    const chartPoints = points.flatMap((point, index) => point.segmentStart && index > 0 ? [null, { point, index }] : [{ point, index }]);
    const labels = chartPoints.map((entry) => entry ? (entry.point.timestamp ? formatTime(entry.point.timestamp) : String(entry.index + 1)) : "Corte");
    const values = chartPoints.map((entry) => entry ? metrics[metric].value(entry.point) ?? null : null);
    const numericValues = values.filter((value): value is number => value !== null);
    const average = numericValues.length ? numericValues.reduce((total, value) => total + value, 0) / numericValues.length : null;
    chart.setOption({
      animation: false,
      backgroundColor: "transparent",
      grid: { left: 12, right: 18, top: 26, bottom: 12, containLabel: true },
      tooltip: { ...visual.tooltip,
        trigger: "axis",
        confine: true,
        valueFormatter: (value: unknown) => {
          const numeric = Number(value);
          return Number.isFinite(numeric) ? `${Math.round(numeric).toLocaleString("es-ES")} ${metrics[metric].unit}` : "—";
        },
      },
      xAxis: {
        type: "category",
        data: labels,
        boundaryGap: false,
        axisLine: { lineStyle: { color: theme.rule } },
        axisLabel: { color: theme.muted, fontFamily: theme.font, hideOverlap: true },
      },
      yAxis: {
          type: "value",
          name: metrics[metric].unit,
          scale: true,
          axisLabel: { color: theme.muted, fontFamily: theme.font },
          splitLine: { lineStyle: { color: theme.rule } },
        },
      series: [
        {
          name: metrics[metric].label,
          type: "line",
          data: values,
          showSymbol: false,
          smooth: 0.15,
          connectNulls: false,
          itemStyle: { color: visual.color },
          lineStyle: { color: visual.color, width: 2.5 },
          areaStyle: { color: visual.area },
          markLine: average === null ? undefined : {
            silent: true,
            symbol: "none",
            lineStyle: { color: theme.ink, type: "dashed", width: 1.25, opacity: 0.85 },
            label: { position: "insideStartTop", distance: 5, color: theme.ink, fontFamily: theme.font, fontSize: 10, formatter: `Media ${average.toLocaleString("es-ES", { maximumFractionDigits: 1 })} ${metrics[metric].unit}` },
            data: [{ yAxis: average }],
          },
        },
      ],
    }, { replaceMerge: ["series"] });
    chart.on("updateAxisPointer", (event: unknown) => {
      const info = event as { axesInfo?: Array<{ value?: number | string }> };
      const index = Number(info.axesInfo?.[0]?.value);
      if (Number.isFinite(index) && chartPoints[index]) onHover(chartPoints[index]!.index);
    });
    return () => { if (!chart.isDisposed()) chart.off("updateAxisPointer"); };
  }, [resolved, chartRef, selectedMetric, onHover, points, preferences]);
  return <div data-tone={metricTone(selectedMetric ?? "elevationM")} className="ride-chart-wrap" hidden={!available.length}><div className="ride-chart-switch">{available.map((key) => <button key={key} data-tone={metricTone(key)} aria-pressed={selectedMetric === key} className={selectedMetric === key ? "active" : ""} onClick={() => setMetric(key)}>{metrics[key].label}</button>)}</div><div className="ride-chart" ref={ref} /></div>;
}

export function RideChart({ points, activityId, onHover, onSelect }: { points: RoutePoint[]; activityId: string; onHover: (index: number) => void; onSelect: (selection: [number, number] | null) => void }) {
  const terrain = useRouteTerrain(activityId);
  return <><ElevationProfile points={points} onHover={onHover} onSelect={onSelect} terrain={terrain.result} onRetry={terrain.retry} /><SensorRideChart points={points} onHover={onHover} /></>;
}
