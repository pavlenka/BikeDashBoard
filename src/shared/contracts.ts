export const DATA_SCHEMA_VERSION = "apple-health-cycling/v1" as const;

export type MetricOrigin = "apple" | "calculated" | "unavailable";

export interface MetricValue {
  value: number | null;
  origin: MetricOrigin;
}

export interface RoutePoint {
  segmentStart?: boolean;
  latitude: number;
  longitude: number;
  elevationM: number | null;
  timestamp: string | null;
  heartRateBpm?: number | null;
  speedMps?: number | null;
  powerW?: number | null;
  cadenceRpm?: number | null;
}

export interface RouteSpeedPoint {
  segmentStart?: boolean;
  latitude: number;
  longitude: number;
  speedMps?: number | null;
  timestamp?: string | null;
}

export interface ActivityMapFallbackLocation {
  latitude: number;
  longitude: number;
  label: string;
}

export interface SensorSeriesPoint {
  timestamp: string;
  value: number;
  segmentStart?: boolean;
  segmentEndAt?: string;
}

export interface ActivityMergePart {
  id: string;
  title: string;
  startAt: string;
  endAt: string;
  distanceM: number | null;
  durationS: number | null;
  hasRoute: boolean;
}

export interface ActivityMergeInfo {
  parts: ActivityMergePart[];
  gapDurationS: number;
  reviewReason: string | null;
}

export interface ActivityMergePreview {
  activity: NormalizedCyclingActivityV1;
  revision: string;
}

export interface ActivityMergeCandidates {
  timezone: string;
  activities: ActivityMergePart[];
}

export interface NormalizedCyclingActivityV1 {
  routeSummary?: string | null;
  merge?: ActivityMergeInfo;
  schemaVersion: typeof DATA_SCHEMA_VERSION;
  sourceId: string;
  sourceName: string;
  title: string;
  startAt: string;
  endAt: string;
  timezone: string;
  indoor: boolean;
  durationS: MetricValue;
  movingTimeS: MetricValue;
  distanceM: MetricValue;
  energyKcal: MetricValue;
  elevationGainM: MetricValue;
  averageSpeedMps: MetricValue;
  maximumSpeedMps: MetricValue;
  averageHeartRateBpm: MetricValue;
  maximumHeartRateBpm: MetricValue;
  averagePowerW: MetricValue;
  maximumPowerW: MetricValue;
  averageCadenceRpm: MetricValue;
  maximumCadenceRpm: MetricValue;
  route: RoutePoint[];
  series: {
    heartRate: SensorSeriesPoint[];
    power: SensorSeriesPoint[];
    cadence: SensorSeriesPoint[];
    speed: SensorSeriesPoint[];
  };
  warnings: string[];
}

export interface ActivityDetailResponse extends NormalizedCyclingActivityV1 {
  bike?: BikeReference | null;
  mapFallbackLocation: ActivityMapFallbackLocation | null;
  countedDistanceM: number | null;
  distanceEstimated: boolean;
}

export interface ImportPreview {
  totalCyclingActivities: number;
  activitiesWithRoutes: number;
  activitiesWithoutRoutes: number;
  dateFrom: string | null;
  dateTo: string | null;
  warnings: string[];
}

export interface ActivitySummary {
  bike?: BikeReference | null;
  routeSummary?: string | null;
  id: string;
  sourceId: string;
  title: string;
  startLocation: string;
  startAt: string;
  endAt: string;
  indoor: boolean;
  durationS: number | null;
  movingTimeS: number | null;
  distanceM: number | null;
  energyKcal: number | null;
  elevationGainM: number | null;
  averageSpeedMps: number | null;
  maximumSpeedMps: number | null;
  averageHeartRateBpm: number | null;
  averagePowerW: number | null;
  averageCadenceRpm: number | null;
  hasRoute: boolean;
  routePreview: Array<[number, number]>;
  routePreviewSegments?: Array<Array<[number, number]>>;
  routeSpeedPreview: RouteSpeedPoint[];
  mapFallbackLocation?: ActivityMapFallbackLocation | null;
  distanceEstimated?: boolean;
}

export type EquivalentDistanceReason =
  | "missing_target_heart_rate"
  | "no_reference_rides"
  | "insufficient_comparable_blocks"
  | "insufficient_coverage";

export interface EquivalentDistanceEstimate {
  activityId: string;
  status: "estimated" | "insufficient";
  reason: EquivalentDistanceReason | null;
  estimatedDistanceM: number | null;
  lowerDistanceM: number | null;
  upperDistanceM: number | null;
  coveredSeconds: number;
  totalSeconds: number;
  coverage: number;
  comparableBlockCount: number;
  references: Array<{ activityId: string; title: string; startAt: string; blocksUsed: number }>;
}

export type ActivityAnalysisStatus = "missing" | "queued" | "running" | "completed" | "failed" | "blocked";

export interface ActivityAnalysisContent {
  headline: string;
  rideSummary: string;
  recentContext: string;
  nextSession: string;
  nextWeek: string;
  routeMunicipalities: string[];
}

export interface ActivityAnalysisState {
  stale?: boolean;
  activityId: string;
  status: ActivityAnalysisStatus;
  content: ActivityAnalysisContent | null;
  model: string | null;
  comparisonCount: number;
  attempts: number;
  errorCode: string | null;
  generatedAt: string | null;
  updatedAt: string | null;
}

export type TimeGranularity = "day" | "week" | "month" | "year";
export type ActivityTypeFilter = "all" | "outdoor" | "indoor";

export interface PeriodSeriesPoint {
  periodStart: string;
  rides: number;
  distanceM: number;
  durationS: number;
  movingTimeS: number;
  elevationGainM: number;
  energyKcal: number;
  averageSpeedMps: number | null;
  maximumSpeedMps: number | null;
  averageHeartRateBpm: number | null;
  trainingLoad: number;
}

export interface TrainingTimeAverages {
  weeklyHours: number | null;
  monthlyHours: number | null;
  yearlyHours: number | null;
}

export interface DashboardSummary {
  trainingTime: TrainingTimeAverages;
  from: string | null;
  to: string | null;
  granularity: TimeGranularity;
  rides: number;
  distanceM: number;
  indoorDistanceM: number;
  indoorRides: number;
  averageDurationS: number | null;
  averageElevationGainM: number | null;
  averageEnergyKcal: number | null;
  durationS: number;
  movingTimeS: number;
  elevationGainM: number;
  energyKcal: number;
  maximumSpeedMps: number | null;
  series: PeriodSeriesPoint[];
}

export interface AnalyticsPreferences {
  timezone: string;
  maximumHeartRateBpm: number | null;
  restingHeartRateBpm: number | null;
}

export interface ActivityHeartRateZones {
  configured: boolean;
  hasHeartRate: boolean;
  totalSeconds: number;
  totalDistanceM: number;
  zones: Array<{
    zone: number;
    fromBpm: number;
    toBpm: number;
    seconds: number;
    percentage: number;
    distanceM: number;
    averageHeartRateBpm: number | null;
  }>;
}

export interface PeriodGoal {
  period: string;
  distanceM: number | null;
  durationS: number | null;
  elevationGainM: number | null;
  rides: number | null;
}

export interface AnalyticsCoverage {
  rides: number;
  distance: number;
  duration: number;
  movingTime: number;
  elevation: number;
  energy: number;
  speed: number;
  heartRate: number;
  power: number;
  cadence: number;
  route: number;
}

export interface AnalyticsTotals {
  rides: number;
  distanceM: number;
  durationS: number;
  movingTimeS: number;
  elevationGainM: number;
  energyKcal: number;
  averageSpeedMps: number | null;
  maximumSpeedMps: number | null;
  averageHeartRateBpm: number | null;
}

export interface AnalyticsRecord {
  key: "distance" | "duration" | "elevation" | "speed" | "maxSpeed" | "load" | "day" | "week" | "month" | "year";
  label: string;
  value: number;
  unit: "m" | "s" | "mps" | "load";
  activityId: string | null;
  periodStart: string | null;
}

export interface PeriodGoalProgress extends PeriodGoal {
  actual: {
    distanceM: number;
    durationS: number;
    elevationGainM: number;
    rides: number;
  };
  elapsedRatio: number;
}

export interface AnalyticsOverview {
  trainingTime: TrainingTimeAverages;
  range: { from: string | null; to: string | null; granularity: TimeGranularity; activityType: ActivityTypeFilter };
  totals: AnalyticsTotals;
  previousTotals: AnalyticsTotals | null;
  deltas: Record<keyof AnalyticsTotals, number | null>;
  coverage: AnalyticsCoverage;
  timeline: PeriodSeriesPoint[];
  previousTimeline: PeriodSeriesPoint[];
  calendar: Array<{ date: string; rides: number; distanceM: number; durationS: number }>;
  consistency: {
    activeDays: number;
    ridesPerWeek: number;
    ridesPerMonth: number;
    daysSinceLastRide: number | null;
    currentWeekStreak: number;
    longestWeekStreak: number;
  };
  records: AnalyticsRecord[];
  patterns: {
    weekdays: Array<{ day: number; rides: number; distanceM: number }>;
    hours: Array<{ hour: number; rides: number }>;
    weekdayRides: number;
    weekendRides: number;
  };
  terrain: {
    elevationPer100Km: number | null;
    flatRides: number;
    rollingRides: number;
    mountainRides: number;
    scatter: Array<{ activityId: string; distanceM: number; elevationGainM: number; averageSpeedMps: number | null; averageHeartRateBpm: number | null }>;
  };
  heartRate: {
    configured: boolean;
    zones: Array<{ zone: number; fromBpm: number; toBpm: number; seconds: number; percentage: number }>;
    totalLoad: number;
    scatter: Array<{ activityId: string; averageHeartRateBpm: number; averageSpeedMps: number | null; distanceM: number; elevationGainM: number }>;
  };
  exploration: {
    gpsDistanceM: number;
    cells: number;
    newCells: number;
    heatCells: Array<{ longitude: number; latitude: number; visits: number }>;
  };
  goals: PeriodGoalProgress[];
  insights: string[];
}

export interface AuthStatus {
  authenticated: boolean;
  setupRequired: boolean;
  recoverySession?: boolean;
}

export type CoachingGoalKind = "fat_loss" | "endurance" | "performance" | "consistency" | "custom";
export type GoalPriority = "primary" | "supporting";
export type BodyMetricType = "body_mass_kg" | "vo2_max" | "resting_heart_rate_bpm" | "heart_rate_variability_ms" | "sleep_hours";
export type MetricSource = "health_auto_export" | "manual";
export type PlanStatus = "draft" | "active" | "superseded" | "completed";
export type SessionSport = "cycling" | "strength" | "recovery" | "rest" | "assessment";
export type SessionStatus = "planned" | "completed" | "skipped";
export type ProposalStatus = "pending" | "approved" | "rejected";

export interface TrainingPreferences {
  ridesPerWeek: number;
  weeklyCyclingMinMinutes: number;
  weeklyCyclingMaxMinutes: number;
  minimumRideMinutes: number;
  strengthSessionsPerWeek: number;
  strengthSessionMinutes: number;
  consolidationNote: string;
}

export interface EnduranceProgress {
  months: Array<{ period: string; rides: number; meanDistanceM: number | null; maxDistanceM: number | null; recordDistanceM: number | null; incomplete: boolean }>;
  longest: Array<{ id: string; startAt: string; distanceM: number; durationS: number | null }>;
  recordDistanceM: number | null;
  recent: { days: number; rides: number; meanDistanceM: number | null; maxDistanceM: number | null; ridesOver45Km: number; ridesOver60Km: number };
  indoor: { sessions: number; durationS: number };
}

export interface InitialCycleState {
  reviewed: boolean;
  eligiblePlanId: string | null;
  reason: string;
}

export interface CoachProfile {
  trainingPreferences?: TrainingPreferences | null;
  timezone: string;
  experienceLevel: "beginner" | "intermediate" | "advanced";
  availableDays: number[];
  weeklyMinutesAvailable: number;
  preferredRideDays: number[];
  strengthEquipment: string[];
  indoorTrainer: boolean;
  ftpW: number | null;
  limitations: string;
  medicationsOrConditions: string;
  aiContextConsent: boolean;
  safetyAnswers: {
    chestPain: boolean;
    faintingOrDizziness: boolean;
    medicalRestriction: boolean;
    currentInjury: boolean;
  };
  onboardingComplete: boolean;
  updatedAt: string | null;
}

export interface CoachingGoal {
  id: string;
  kind: CoachingGoalKind;
  priority: GoalPriority;
  title: string;
  targetValue: number | null;
  targetUnit: string | null;
  targetDate: string | null;
  notes: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface BodyMetric {
  id: string;
  type: BodyMetricType;
  value: number;
  unit: string;
  observedAt: string;
  source: MetricSource;
  sourceId: string;
  originalValue: number | null;
  originalUnit: string | null;
  supersedesId: string | null;
  createdAt: string;
}

export interface BodyMetricTrend {
  type: BodyMetricType;
  current: number | null;
  change: number | null;
  unit: string;
  confidence: "none" | "low" | "good";
  points: Array<{ observedAt: string; value: number; source: MetricSource }>;
}

export interface CoachAssessment {
  id: string;
  performedAt: string;
  durationS: number;
  averageHeartRateBpm: number | null;
  perceivedEffort: number;
  recoveredAfterMinutes: number | null;
  movementComfort: Record<"squat" | "hinge" | "push" | "pull", "comfortable" | "limited" | "painful">;
  notes: string;
  safetyFlag: boolean;
  createdAt?: string;
}

export interface CalibrationBlock {
  startAt: string;
  endAt: string;
  offsetS: number;
  durationS: number;
  heartRateCoverage: number;
  movingFraction: number;
  maximumGapS: number;
  averageHeartRateBpm: number;
  heartRateSpreadBpm: number;
  elevationChangeM: number | null;
  averagePowerW: number | null;
  averageCadenceRpm: number | null;
  zones: Array<{ zone: number; seconds: number }>;
}

export interface CalibrationCandidate {
  activityId: string;
  title: string;
  startAt: string;
  endAt: string;
  status: "eligible" | "partial" | "unsuitable";
  reasons: string[];
  durationS: number;
  elapsedS: number;
  movingS: number | null;
  heartRateCoverage: number;
  block: CalibrationBlock | null;
  fingerprint: string;
  algorithmVersion: string;
}

export interface CalibrationFeedback {
  perceivedEffort: number | null;
  discomfort: "none" | "yes" | "unknown";
  recoveredAfterMinutes: number | null;
  movementComfort: Record<"squat" | "hinge" | "push" | "pull", "comfortable" | "limited" | "painful" | "unknown">;
  notes: string;
}

export interface GuidedCalibrationRun {
  startedAt: string;
  endedAt: string;
  activeSeconds: number;
  completed: boolean;
}

export interface CoachCalibration {
  id: string;
  source: "activity" | "guided" | "manual";
  activityId: string | null;
  evidence: CalibrationCandidate | null;
  feedback: CalibrationFeedback;
  guidedRun: GuidedCalibrationRun | null;
  safetyFlag: boolean;
  needsReview: boolean;
  reviewReason: string | null;
  createdAt: string;
}

export interface CoachReadiness {
  ready: boolean;
  reasons: string[];
  calibrationSource: "activity" | "guided" | "manual" | "legacy" | null;
  conservative: boolean;
}

export interface StrengthExercise {
  name: string;
  sets: number;
  reps: string;
  restS: number;
  notes: string;
}

export interface SessionCheckIn {
  perceivedEffort: number;
  fatigue: number;
  pain: boolean;
  painArea: string;
  notes: string;
  createdAt: string;
}

export interface PlannedSession {
  id: string;
  planId: string;
  scheduledDate: string;
  scheduledTime: string | null;
  sport: SessionSport;
  title: string;
  description: string;
  durationS: number;
  rpeTarget: number | null;
  heartRateZone: number | null;
  powerTargetW: number | null;
  highStress: boolean;
  exercises: StrengthExercise[];
  status: SessionStatus;
  matchedActivityId: string | null;
  matchConfidence: number | null;
  checkIn: SessionCheckIn | null;
}

export interface TrainingPlan {
  id: string;
  status: PlanStatus;
  startsOn: string;
  endsOn: string;
  title: string;
  rationale: string;
  generatedBy: "deterministic" | "openai";
  createdAt: string;
  approvedAt: string | null;
  sessions: PlannedSession[];
}

export interface CoachProposal {
  id: string;
  kind: "initial_plan" | "plan_adjustment" | "goal_reconciliation";
  status: ProposalStatus;
  summary: string;
  payload: TrainingPlan;
  createdAt: string;
  resolvedAt: string | null;
}

export interface CoachMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
}

export interface TrainingBaseline {
  historyWeeks: number;
  weeklyDurationS: number;
  weeklyDistanceM: number;
  weeklyTrainingLoad: number;
  ridesPerWeek: number;
  dataConfidence: "none" | "low" | "good";
}

export interface CoachBootstrap {
  endurance: EnduranceProgress;
  initialCycle: InitialCycleState;
  configured: boolean;
  nutritionUrl: string | null;
  profile: CoachProfile;
  goals: CoachingGoal[];
  metrics: BodyMetricTrend[];
  assessment: CoachAssessment | null;
  calibration: CoachCalibration | null;
  readiness: CoachReadiness;
  baseline: TrainingBaseline;
  activePlan: TrainingPlan | null;
  pendingProposal: CoachProposal | null;
  messages: CoachMessage[];
}

export interface CoachNutritionHandoffV1 {
  schemaVersion: "coach-nutrition/v1";
  generatedAt: string;
  goal: Pick<CoachingGoal, "kind" | "title" | "targetValue" | "targetUnit" | "targetDate"> | null;
  body: { weightKg: number | null; trendKg: number | null; observedAt: string | null };
  training: { weeklyPlannedMinutes: number; hardDays: number; strengthDays: number };
}

export interface BikeReference { id: string; name: string; archived: boolean }
export interface Bike extends BikeReference { brand: string | null; model: string | null; type: string | null }
export interface BikeTotals { rides: number; distanceM: number | null; durationS: number | null; estimatedRides: number; missingDistanceRides: number; missingDurationRides: number }
export interface BikeWithTotals extends Bike { totals: BikeTotals }
export interface BikeDefaults { outdoorBikeId: string | null; indoorBikeId: string | null }
export interface BikesResponse { bikes: BikeWithTotals[]; defaults: BikeDefaults }
export interface BikeInput { name: string; brand: string | null; model: string | null; type: string | null; archived: boolean }

/** Derived OSM metadata, never part of the imported Health payload. */
export interface RouteTerrainSpan {
  startIndex: number;
  endIndex: number;
  surface: string | null;
  highway: string | null;
  mtbScale: string | null;
}
export interface RouteTerrainResponse {
  status: "missing" | "loading" | "complete" | "partial" | "error";
  spans: RouteTerrainSpan[];
  updatedAt: string | null;
  retryAfter: string | null;
}

export interface BikeComponentInput {
  name: string;
  category: string;
  model: string;
  startedOn: string;
  initialKm: number;
  initialHours: number;
  intervalKm: number | null;
  intervalHours: number | null;
  intervalDays: number | null;
  notes: string;
  retired: boolean;
}
export interface MaintenanceEventInput {
  kind: "service" | "replacement" | "note";
  performedOn: string;
  description: string;
  costCents: number;
  notes: string;
}
export interface MaintenanceEvent extends MaintenanceEventInput { id: string; createdAt: string }
export interface ComponentUsage {
  km: number;
  hours: number;
  missingDistanceRides: number;
  missingDurationRides: number;
  estimatedRides: number;
}
export interface BikeComponent extends BikeComponentInput {
  id: string;
  retiredOn: string | null;
  events: MaintenanceEvent[];
  usage: ComponentUsage;
  sinceService: ComponentUsage;
  serviceOn: string;
  elapsedDays: number;
  status: "ok" | "soon" | "due" | "unconfigured" | "retired";
  totalCostCents: number;
}
export interface MaintenanceResponse { components: BikeComponent[]; totalCostCents: number }
