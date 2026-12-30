import { useAppearance } from "../lib/appearance";
import { useCanvasChart } from "../lib/useCanvasChart";
import { metricChartStyle, readVisualTheme } from "../lib/visualTheme";
import { useEffect } from "react";
import * as echarts from "echarts/core";
import { BarChart } from "echarts/charts";
import { GridComponent, MarkLineComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";

import type { PeriodSeriesPoint, TimeGranularity } from "../../shared/contracts";
import { formatDistance, formatElevation, formatPeriod, formatPeriodLabel, formatRouteCount } from "../lib/format";

echarts.use([BarChart, GridComponent, MarkLineComponent, TooltipComponent, CanvasRenderer]);

export type PeriodChartMetric = "distance" | "elevation" | "rides";

const metricConfig: Record<PeriodChartMetric, {
  value: (point: PeriodSeriesPoint) => number;
  format: (value: number) => string;
  axis: (value: number) => string;
}> = {
  distance: {
    value: (point) => Number((point.distanceM / 1000).toFixed(1)),
    format: (value) => `${value.toLocaleString("es-ES", { maximumFractionDigits: 1 })} km`,
    axis: (value) => `${value.toLocaleString("es-ES")} km`,
  },
  elevation: {
    value: (point) => Math.round(point.elevationGainM),
    format: (value) => formatElevation(value),
    axis: (value) => `${value.toLocaleString("es-ES")} m`,
  },
  rides: {
    value: (point) => point.rides,
    format: (value) => formatRouteCount(Math.round(value)),
    axis: (value) => value.toLocaleString("es-ES"),
  },
};

export function PeriodChart({ data, granularity, metric, selectedPeriod, onSelect }: { data: PeriodSeriesPoint[]; granularity: TimeGranularity; metric: PeriodChartMetric; selectedPeriod: string | null; onSelect: (periodStart: string) => void }) {
  const { ref, chartRef } = useCanvasChart();
  const { resolved } = useAppearance();
  useEffect(() => {
    if (!chartRef.current) return;
    const theme = readVisualTheme();
    const chart = chartRef.current;
    const visual = metricChartStyle(theme, metric);
    const limits: Record<TimeGranularity, number> = { day: 31, week: 20, month: 12, year: 20 };
    const visible = data.slice(-limits[granularity]);
    const config = metricConfig[metric];
    const values = visible.map(config.value);
    const average = values.length ? values.reduce((total, value) => total + value, 0) / values.length : 0;
    chart.setOption({
      animation: !theme.reducedMotion,
      animationDuration: 350,
      animationDurationUpdate: 200,
      grid: { left: 12, right: 12, top: 26, bottom: 12, containLabel: true },
      tooltip: { ...visual.tooltip,
        trigger: "axis",
        formatter: (items: unknown) => {
          const item = (items as Array<{ axisValue: string; dataIndex: number; value: number }>)[0];
          const point = visible[item.dataIndex];
          return [
            formatPeriodLabel(point.periodStart, granularity),
            `<strong>${formatDistance(point.distanceM)}</strong>`,
            formatRouteCount(point.rides),
            `Desnivel: ${formatElevation(point.elevationGainM)}`,
          ].join("<br>");
        },
      },
      xAxis: {
        type: "category",
        data: visible.map((item) => formatPeriod(item.periodStart, granularity, true)),
        axisTick: { show: false },
        axisLine: { lineStyle: { color: theme.rule } },
        axisLabel: { color: theme.muted, fontFamily: theme.font, interval: granularity === "week" ? 3 : 0 },
      },
      yAxis: {
        type: "value",
        minInterval: metric === "rides" ? 1 : undefined,
        axisLabel: { color: theme.muted, formatter: (value: number) => config.axis(value), fontFamily: theme.font },
        splitLine: { lineStyle: { color: theme.rule } },
      },
      series: [
        {
          type: "bar",
          data: values.map((value, index) => ({
            value,
            itemStyle: visual.bar(visible[index].periodStart === selectedPeriod),
          })),
          cursor: "pointer",
          itemStyle: visual.bar(),
          emphasis: { itemStyle: visual.bar(true) },
          barMaxWidth: 26,
          markLine: average > 0 ? {
            silent: true,
            symbol: "none",
            lineStyle: { color: theme.ink, type: "dashed", width: 1.25, opacity: 0.85 },
            label: {
              show: true,
              position: "insideStartTop",
              distance: 5,
              color: theme.ink,
              fontFamily: theme.font,
              fontSize: 10,
              formatter: `Media ${config.format(metric === "rides" ? Math.round(average * 10) / 10 : average)}`,
            },
            data: [{ yAxis: average }],
          } : undefined,
        },
      ],
    }, { replaceMerge: ["series"] });
    chart.on("click", (event: unknown) => {
      const index = (event as { dataIndex?: number }).dataIndex;
      const point = index === undefined ? undefined : visible[index];
      if (point) onSelect(point.periodStart);
    });
    return () => { if (!chart.isDisposed()) chart.off("click"); };
  }, [resolved, chartRef, data, granularity, metric, onSelect, selectedPeriod]);
  return <div aria-label={`Gráfico de ${metric === "distance" ? "distancia" : metric === "elevation" ? "desnivel" : "rutas"} por periodo`} className="weekly-chart" ref={ref} role="img" />;
}
