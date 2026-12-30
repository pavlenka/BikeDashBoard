import { useEffect, useRef } from "react";
import * as echarts from "echarts/core";

/** Keep the canvas and its interaction state alive across data and theme changes. */
export function useCanvasChart() {
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.EChartsType | null>(null);
  useEffect(() => {
    if (!ref.current) return;
    const container = ref.current;
    // Hidden readouts keep their instance; size it once the container becomes visible.
    const chart = echarts.init(container, undefined, { renderer: "canvas", width: container.clientWidth || 1, height: container.clientHeight || 1 });
    chartRef.current = chart;
    const observer = new ResizeObserver(() => {
      if (container.clientWidth && container.clientHeight) {
        chart.resize({ width: container.clientWidth, height: container.clientHeight });
      }
    });
    observer.observe(ref.current);
    return () => {
      observer.disconnect();
      chartRef.current = null;
      chart.dispose();
    };
  }, []);
  return { ref, chartRef };
}
