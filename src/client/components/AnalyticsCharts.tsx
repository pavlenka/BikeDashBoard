import { useMetricVisibility } from "../lib/metricVisibility";
import { useAppearance } from "../lib/appearance";
import { useCanvasChart } from "../lib/useCanvasChart";
import { metricChartStyle, readVisualTheme } from "../lib/visualTheme";
import { useEffect } from "react";
import * as echarts from "echarts/core";
import { BarChart, LineChart, ScatterChart } from "echarts/charts";
import { GridComponent, LegendComponent, MarkLineComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

import type { AnalyticsOverview, PeriodSeriesPoint, TimeGranularity } from "../../shared/contracts";
import { formatPeriod, formatPeriodLabel } from "../lib/format";

echarts.use([BarChart, LineChart, ScatterChart, GridComponent, LegendComponent, MarkLineComponent, TooltipComponent, CanvasRenderer]);

export type EvolutionMetric = "distanceM" | "durationS" | "elevationGainM" | "rides" | "energyKcal" | "averageSpeedMps" | "maximumSpeedMps" | "averageHeartRateBpm" | "trainingLoad";

const metricInfo: Record<EvolutionMetric, { label: string; unit: string; transform: (value: number) => number }> = {
  distanceM: { label: "Distancia", unit: "km", transform: (value) => value / 1000 },
  durationS: { label: "Tiempo", unit: "h", transform: (value) => value / 3600 },
  elevationGainM: { label: "Desnivel", unit: "m", transform: (value) => value },
  rides: { label: "Salidas", unit: "", transform: (value) => value },
  energyKcal: { label: "Energía", unit: "kcal", transform: (value) => value },
  averageSpeedMps: { label: "Velocidad", unit: "km/h", transform: (value) => value * 3.6 },
  maximumSpeedMps: { label: "Vel. máxima", unit: "km/h", transform: (value) => value * 3.6 },
  averageHeartRateBpm: { label: "Pulso", unit: "ppm", transform: (value) => value },
  trainingLoad: { label: "Carga", unit: "pts", transform: (value) => value },
};

export function EvolutionChart({ data, previous, metric, granularity, goalTarget, selectedPeriod, onSelect }: { data: PeriodSeriesPoint[]; previous: PeriodSeriesPoint[]; metric: EvolutionMetric; granularity: TimeGranularity; goalTarget?: number | null; selectedPeriod: string | null; onSelect: (periodStart: string) => void }) {
  const { ref, chartRef } = useCanvasChart();
  const { resolved } = useAppearance();
  useEffect(() => {
    if (!chartRef.current) return;
    const theme = readVisualTheme();
    const chart = chartRef.current;
    const info = metricInfo[metric];
    const visual = metricChartStyle(theme, metric);
    const values = data.map((point) => {
      const raw = point[metric];
      return raw === null ? null : Number(info.transform(raw).toFixed(2));
    });
    const previousValues = previous.map((point) => {
      const raw = point[metric];
      return raw === null ? null : Number(info.transform(raw).toFixed(2));
    });
    const numericValues = values.filter((value): value is number => value !== null);
    const average = numericValues.length ? numericValues.reduce((total, value) => total + value, 0) / numericValues.length : null;
    let running = 0;
    const cumulative = values.map((value) => {
      running += value ?? 0;
      return Number(running.toFixed(2));
    });
    const transformedGoal = goalTarget ? info.transform(goalTarget) : null;
    chart.setOption({
      animation: !theme.reducedMotion,
      animationDuration: 350,
      animationDurationUpdate: 200,
      backgroundColor: "transparent",
      grid: { left: 12, right: 12, top: 52, bottom: 12, containLabel: true },
      legend: { top: 0, right: 0, textStyle: { color: theme.muted, fontFamily: theme.font, fontSize: 10 } },
      tooltip: { ...visual.tooltip,
        trigger: "axis",
        confine: true,
        formatter: (items: unknown) => {
          const entries = items as Array<{ dataIndex: number; marker: string; seriesName: string; value: number | null }>;
          const point = data[entries[0]?.dataIndex];
          const lines = entries
            .filter((entry) => entry.value !== null && entry.value !== undefined)
            .map((entry) => `${entry.marker}${entry.seriesName}: <strong>${Number(entry.value).toLocaleString("es-ES", { maximumFractionDigits: 1 })} ${info.unit}</strong>`);
          return `${point ? formatPeriodLabel(point.periodStart, granularity) : ""}<br>${lines.join("<br>")}`;
        },
      },
      xAxis: { type: "category", data: data.map((point) => formatPeriod(point.periodStart, granularity, true)), axisTick: { show: false }, axisLine: { lineStyle: { color: theme.rule } }, axisLabel: { color: theme.muted, fontFamily: theme.font, hideOverlap: true } },
      yAxis: [
        { type: "value", name: info.unit, nameTextStyle: { color: theme.muted }, axisLabel: { color: theme.muted, fontFamily: theme.font }, splitLine: { lineStyle: { color: theme.rule } } },
        { type: "value", show: false },
      ],
      series: [
        { name: info.label, type: "bar", data: values.map((value, index) => ({ value, itemStyle: visual.bar(data[index].periodStart === selectedPeriod) })), cursor: "pointer", barMaxWidth: 34, itemStyle: visual.bar(), emphasis: { itemStyle: visual.bar(true) }, markLine: average === null ? undefined : { silent: true, symbol: "none", lineStyle: { color: theme.ink, type: "dashed", width: 1.25, opacity: 0.85 }, label: { position: "insideStartTop", distance: 5, color: theme.ink, fontFamily: theme.font, fontSize: 10, formatter: `Media ${average.toLocaleString("es-ES", { maximumFractionDigits: 1 })} ${info.unit}` }, data: [{ yAxis: average }] } },
        { name: "Periodo anterior", type: "line", data: data.map((_point, index) => previousValues[index] ?? null), showSymbol: false, lineStyle: { color: theme.muted, type: "dashed", width: 1.5 } },
        ...(metric === "distanceM" || metric === "durationS" || metric === "elevationGainM" || metric === "rides" ? [{ name: "Acumulado", type: "line" as const, yAxisIndex: 1, data: cumulative, showSymbol: false, itemStyle: { color: visual.color }, lineStyle: { color: visual.color, width: 2.5 }, areaStyle: { color: visual.area } }] : []),
        ...(transformedGoal ? [{ name: "Objetivo", type: "line" as const, yAxisIndex: 1, data: data.map((_point, index) => transformedGoal * (index + 1) / Math.max(1, data.length)), showSymbol: false, lineStyle: { color: theme.ink, width: 1, type: "dotted" as const } }] : []),
      ],
    }, { replaceMerge: ["series"] });
    chart.on("click", (event: unknown) => {
      const index = (event as { dataIndex?: number }).dataIndex;
      const point = index === undefined ? undefined : data[index];
      if (point) onSelect(point.periodStart);
    });
    return () => { if (!chart.isDisposed()) chart.off("click"); };
  }, [resolved, chartRef, data, goalTarget, granularity, metric, onSelect, previous, selectedPeriod]);
  return <div aria-label={`Gráfico de evolución de ${infoLabel(metric)} por periodo. Haz clic en una barra para ver sus detalles.`} className="analytics-evolution" ref={ref} role="img" />;
}

function infoLabel(metric: EvolutionMetric) {
  return metricInfo[metric].label.toLocaleLowerCase("es-ES");
}

export function PerformanceScatter({ points, onSelect }: { points: AnalyticsOverview["heartRate"]["scatter"]; onSelect: (id: string) => void }) {
  const { visible } = useMetricVisibility();
  const show = visible("heartRate", points.length > 0) && visible("speed", points.some(point => point.averageSpeedMps !== null));
  const { ref, chartRef } = useCanvasChart();
  const { resolved } = useAppearance();
  useEffect(() => {
    if (!chartRef.current) return;
    const theme = readVisualTheme();
    const chart = chartRef.current;
    const visual = metricChartStyle(theme, "heart");
    chart.setOption({
      animation: !theme.reducedMotion,
      animationDuration: 300,
      animationDurationUpdate: 200,
      grid: { left: 12, right: 24, top: 30, bottom: 12, containLabel: true },
      tooltip: { ...visual.tooltip, formatter: (item: unknown) => { const value = (item as { value: number[] }).value; return `<strong>${Math.round(value[1]).toLocaleString("es-ES")} ppm</strong><br>${value[0].toLocaleString("es-ES", { maximumFractionDigits: 1 })} km/h · ${value[2].toLocaleString("es-ES", { maximumFractionDigits: 1 })} km`; } },
      xAxis: { type: "value", name: "km/h", nameTextStyle: { color: theme.muted }, axisLabel: { color: theme.muted }, splitLine: { lineStyle: { color: theme.rule } } },
      yAxis: { type: "value", name: "ppm", nameTextStyle: { color: theme.muted }, axisLabel: { color: theme.muted }, splitLine: { lineStyle: { color: theme.rule } } },
      series: [{
        type: "scatter",
        data: points.filter((point) => point.averageSpeedMps !== null).map((point) => ({
          value: [(point.averageSpeedMps ?? 0) * 3.6, point.averageHeartRateBpm, point.distanceM / 1000, point.elevationGainM],
          activityId: point.activityId,
        })),
        symbolSize: (value: number[]) => Math.max(8, Math.min(28, 7 + Math.sqrt(value[2]))),
        itemStyle: { color: visual.bar().color, opacity: 0.9, borderColor: theme.paper, borderWidth: 1.5, shadowBlur: 5, shadowColor: visual.color, shadowOffsetY: 2 },
      }],
    }, { replaceMerge: ["series"] });
    chart.on("click", (event: unknown) => {
      const activityId = (event as { data?: { activityId?: string } }).data?.activityId;
      if (activityId) onSelect(activityId);
    });
    return () => { if (!chart.isDisposed()) chart.off("click"); };
  }, [resolved, chartRef, onSelect, points]);
  return <div className="performance-scatter" hidden={!show} ref={ref} />;
}
