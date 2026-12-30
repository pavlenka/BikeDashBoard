/** One semantic palette for cards, controls, readouts and canvas charts. */
export type MetricTone = "blue" | "teal" | "violet" | "amber" | "yellow" | "red";

const tones = {
  distance: "blue", distanceM: "blue", rides: "yellow",
  time: "violet", durationS: "violet", movingTime: "violet", movingTimeS: "violet", body: "violet",
  power: "violet", powerW: "violet", averagePowerW: "violet",
  elevation: "teal", elevationM: "teal", elevationGainM: "teal",
  speed: "teal", speedMps: "teal", averageSpeedMps: "teal", maximumSpeedMps: "teal",
  energy: "amber", energyKcal: "amber", cadence: "amber", cadenceRpm: "amber",
  trainingLoad: "amber", load: "amber",
  heart: "red", heartRate: "red", heartRateBpm: "red", averageHeartRateBpm: "red",
  sun: "amber", moon: "violet", appearance: "violet",
} as const satisfies Record<string, MetricTone>;

export type VisualMetric = keyof typeof tones;
export function metricTone(metric: VisualMetric): MetricTone { return tones[metric]; }
export const toneToken = { blue: "route", teal: "signal", violet: "violet", amber: "amber", yellow: "yellow", red: "redline" } as const;
