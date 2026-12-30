import { gzipSync } from "node:zlib";

import type Database from "better-sqlite3";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { ActivityAnalysisContent, NormalizedCyclingActivityV1 } from "../shared/contracts.js";
import { DATA_SCHEMA_VERSION } from "../shared/contracts.js";

let database: Database.Database;
let analysis: typeof import("./activityAnalysis.js");
let upsertActivity: typeof import("./activities.js").upsertActivity;

const completedContent: ActivityAnalysisContent = {
  headline: "Ritmo constante y trabajo aeróbico bien resuelto",
  rideSummary: "Completaste una salida continua de resistencia, con un ritmo estable y sin una caída clara en la segunda mitad. Los minutos sin movimiento corresponden a descansos normales y no cambian la lectura general del trabajo realizado.",
  recentContext: "La distancia eleva moderadamente el volumen de esta semana respecto a la anterior, pero la intensidad media sigue controlada. En el mes actual mantienes una frecuencia parecida a los meses previos y acumulas algo más de tiempo, sin un salto brusco de carga.",
  nextSession: "Haz una salida fácil de cuarenta a cincuenta minutos, manteniendo una conversación cómoda y evitando perseguir velocidad media.",
  nextWeek: "Conserva tres sesiones: dos suaves y una algo más larga. Añade intensidad solo si llegas recuperado y mantén al menos un día fácil después del recorrido largo.",
  routeMunicipalities: ["L'Hospitalet de Llobregat", "Esplugues de Llobregat", "Sant Just Desvern", "Esplugues de Llobregat", "L'Hospitalet de Llobregat"],
};

function activity(index: number, routePoints = 40): NormalizedCyclingActivityV1 {
  const start = new Date(Date.UTC(2026, 0, index + 1, 8));
  const durationS = 3_600 + index * 30;
  const end = new Date(start.getTime() + durationS * 1_000);
  const metric = (value: number) => ({ value, origin: "apple" as const });
  return {
    schemaVersion: DATA_SCHEMA_VERSION,
    sourceId: `source-${index}`,
    sourceName: "test",
    title: `Salida ${index}`,
    startAt: start.toISOString(),
    endAt: end.toISOString(),
    timezone: "Europe/Madrid",
    indoor: routePoints === 0,
    durationS: metric(durationS),
    movingTimeS: metric(durationS - 120),
    distanceM: metric(20_000 + index * 500),
    energyKcal: metric(400 + index * 5),
    elevationGainM: metric(200 + index * 10),
    averageSpeedMps: metric(6 + index * 0.03),
    maximumSpeedMps: metric(12 + index * 0.05),
    averageHeartRateBpm: metric(130 + index % 5),
    maximumHeartRateBpm: metric(165 + index % 4),
    averagePowerW: { value: null, origin: "unavailable" },
    maximumPowerW: { value: null, origin: "unavailable" },
    averageCadenceRpm: { value: null, origin: "unavailable" },
    maximumCadenceRpm: { value: null, origin: "unavailable" },
    route: Array.from({ length: routePoints }, (_value, pointIndex) => ({
      latitude: 41.4 + pointIndex * 0.00001,
      longitude: 2.1 + pointIndex * 0.00002,
      elevationM: 100 + Math.sin(pointIndex / 10) * 20,
      timestamp: new Date(start.getTime() + pointIndex / Math.max(routePoints - 1, 1) * durationS * 1_000).toISOString(),
      speedMps: 5 + Math.sin(pointIndex / 7),
      heartRateBpm: 125 + pointIndex % 25,
      powerW: null,
      cadenceRpm: null,
    })),
    series: {
      heartRate: Array.from({ length: 30 }, (_value, pointIndex) => ({
        timestamp: new Date(start.getTime() + pointIndex * 120_000).toISOString(),
        value: 125 + pointIndex % 25,
      })),
      speed: [], power: [], cadence: [],
    },
    warnings: [],
  };
}

function insertActivity(index: number, routePoints = 40) {
  const value = activity(index, routePoints);
  const id = `ride-${index}`;
  database.prepare(`INSERT INTO activities(id, source_id, source_name, title, start_at, end_at,
    timezone, indoor, duration_s, moving_time_s, distance_m, energy_kcal, elevation_gain_m,
    average_speed_mps, maximum_speed_mps, average_heart_rate_bpm, maximum_heart_rate_bpm,
    has_route, seen_import_id, created_at, updated_at)
    VALUES (?, ?, 'test', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'test-import', ?, ?)`)
    .run(id, value.sourceId, value.title, value.startAt, value.endAt, value.timezone,
      value.indoor ? 1 : 0, value.durationS.value, value.movingTimeS.value, value.distanceM.value,
      value.energyKcal.value, value.elevationGainM.value, value.averageSpeedMps.value,
      value.maximumSpeedMps.value, value.averageHeartRateBpm.value, value.maximumHeartRateBpm.value,
      value.route.length ? 1 : 0, value.startAt, value.startAt);
  const serialized = JSON.stringify(value);
  database.prepare(`INSERT INTO activity_payloads(activity_id, schema_version, payload_gzip)
    VALUES (?, ?, ?)`).run(id, DATA_SCHEMA_VERSION, gzipSync(Buffer.from(serialized)));
  return { id, serialized };
}

function seed(count = 22) {
  for (let index = 0; index < count; index += 1) insertActivity(index);
}

beforeAll(async () => {
  process.env.DATABASE_PATH = ":memory:";
  process.env.OPENAI_API_KEY = "test-key";
  process.env.ACTIVITY_ANALYSIS_HISTORY_COUNT = "20";
  ({ db: database } = await import("./db.js"));
  analysis = await import("./activityAnalysis.js");
  ({ upsertActivity } = await import("./activities.js"));
});

beforeEach(() => {
  database.exec(`DELETE FROM activity_analyses; DELETE FROM activity_payloads; DELETE FROM activities;
    DELETE FROM import_runs; DELETE FROM data_migrations; DELETE FROM coaching_goals;`);
  database.prepare(`INSERT INTO import_runs(id, status, started_at, warnings)
    VALUES ('test-import', 'complete', ?, '[]')`).run(new Date().toISOString());
  database.prepare(`UPDATE coach_profile SET ai_context_consent = 1, experience_level = 'intermediate',
    ftp_w = 220, limitations = '', safety_answers = '{}' WHERE id = 1`).run();
  database.prepare(`UPDATE analytics_preferences SET maximum_heart_rate_bpm = 190,
    resting_heart_rate_bpm = 55 WHERE id = 1`).run();
});

afterEach(() => vi.unstubAllGlobals());

describe("preparación del análisis de una salida", () => {
  it("limits a long route while preserving its endpoints and extrema", () => {
    const route = activity(0, 5_000).route;
    const bounded = analysis.boundedRoute(route, 1_000);
    expect(bounded.length).toBeLessThanOrEqual(1_000);
    expect(bounded.length).toBeGreaterThan(900);
    expect(bounded[0]).toMatchObject({ latitude: route[0].latitude, longitude: route[0].longitude });
    expect(bounded.at(-1)).toMatchObject({ latitude: route.at(-1)!.latitude, longitude: route.at(-1)!.longitude });
    expect(Math.max(...bounded.map((point) => point.elevationM ?? -Infinity)))
      .toBeCloseTo(Math.max(...route.map((point) => point.elevationM ?? -Infinity)), 1);
  });

  it("builds useful buckets for outdoor data and accepts an indoor ride without GPS", () => {
    const outdoor = analysis.buildTimeBuckets(activity(0, 500));
    expect(outdoor.length).toBeGreaterThan(1);
    expect(outdoor.reduce((sum, bucket) => sum + (bucket.distanceM ?? 0), 0)).toBeGreaterThan(0);
    expect(outdoor.some((bucket) => bucket.averageHeartRateBpm !== null)).toBe(true);
    const indoor = analysis.buildTimeBuckets(activity(0, 0));
    expect(indoor.length).toBeGreaterThan(1);
    expect(indoor.every((bucket) => bucket.distanceM === 0)).toBe(true);
    expect(indoor.some((bucket) => bucket.averageHeartRateBpm !== null)).toBe(true);
  });

  it("compares only with the twenty immediately preceding rides", () => {
    seed();
    const result = analysis.buildActivityAnalysisContext("ride-21");
    expect(result.comparisonActivityIds).toHaveLength(20);
    expect(result.comparisonActivityIds[0]).toBe("ride-20");
    expect(result.comparisonActivityIds.at(-1)).toBe("ride-1");
    expect(result.comparisonActivityIds).not.toContain("ride-0");
    expect(result.comparisonActivityIds).not.toContain("ride-21");
    expect((result.context.comparison as { periods: { previousMonths: unknown[] } }).periods.previousMonths).toHaveLength(3);
  });

  it("treats elapsed time outside the recording as rest", () => {
    const value = activity(0);
    value.startAt = "2026-08-20T08:00:00Z";
    value.endAt = "2026-08-20T11:15:00Z";
    value.durationS.value = 2 * 3_600 + 46 * 60;
    value.movingTimeS.value = value.durationS.value;
    expect(analysis.activityTiming(value)).toMatchObject({
      elapsedTimeS: 11_700,
      recordedDurationS: 9_960,
      restingTimeS: 1_740,
      restsOutsideRecordedDurationS: 1_740,
      consistent: true,
    });
  });

  it("normalizes municipalities while preserving later re-entries", () => {
    expect(analysis.normalizeMunicipalities([
      " L'Hospitalet de Llobregat ", "l'hospitalet de llobregat", "Esplugues de Llobregat",
      "Sant Just Desvern", "Esplugues de Llobregat",
    ])).toEqual(["L'Hospitalet de Llobregat", "Esplugues de Llobregat", "Sant Just Desvern", "Esplugues de Llobregat"]);
    expect(analysis.validActivityAnalysisContent(completedContent)).toBe(true);
  });
});

describe("cola de análisis", () => {
  it("is idempotent and invalidates a completed analysis only when activity data changes", async () => {
    const ride = insertActivity(1);
    const firstFingerprint = analysis.fingerprintActivityPayload(ride.serialized);
    expect(analysis.enqueueActivityAnalysis(ride.id, firstFingerprint)).toBe(true);
    expect(analysis.enqueueActivityAnalysis(ride.id, firstFingerprint)).toBe(false);
    expect(await analysis.processNextActivityAnalysis(async () => completedContent)).toBe(true);
    expect(analysis.readActivityAnalysisState(ride.id)?.status).toBe("completed");
    expect(database.prepare("SELECT route_title routeTitle, start_location startLocation FROM activities WHERE id = ?")
      .get(ride.id)).toMatchObject({
        routeTitle: "Sant Just Desvern",
        startLocation: "Sant Just Desvern",
      });
    expect(analysis.readActivityAnalysisState(ride.id)?.content?.routeMunicipalities).toEqual(["Sant Just Desvern"]);
    expect(analysis.enqueueActivityAnalysis(ride.id, firstFingerprint)).toBe(false);
    expect(analysis.enqueueActivityAnalysis(ride.id, analysis.fingerprintActivityPayload(`${ride.serialized} changed`))).toBe(true);
    expect(analysis.readActivityAnalysisState(ride.id)?.status).toBe("queued");
  });

  it("retries transient failures three times and then exposes a failed state", async () => {
    const ride = insertActivity(2);
    analysis.enqueueActivityAnalysis(ride.id, analysis.fingerprintActivityPayload(ride.serialized));
    const fail = async () => { throw new analysis.AnalysisGenerationError("openai_503", true); };
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      database.prepare("UPDATE activity_analyses SET next_attempt_at = NULL WHERE activity_id = ?").run(ride.id);
      expect(await analysis.processNextActivityAnalysis(fail)).toBe(true);
    }
    const state = analysis.readActivityAnalysisState(ride.id);
    expect(state).toMatchObject({ status: "failed", attempts: 3, errorCode: "openai_503" });
  });

  it("preserves verified municipalities when the same activity is imported again", async () => {
    const ride = insertActivity(7);
    analysis.enqueueActivityAnalysis(ride.id, analysis.fingerprintActivityPayload(ride.serialized));
    expect(await analysis.processNextActivityAnalysis(async () => completedContent)).toBe(true);
    expect(upsertActivity("test-import", activity(7), { updateImportMarker: false })).toBe("updated");
    expect(database.prepare("SELECT route_title routeTitle, start_location startLocation FROM activities WHERE id = ?")
      .get(ride.id)).toMatchObject({
        routeTitle: expect.stringContaining("Sant Just Desvern"),
        startLocation: "Sant Just Desvern",
      });
  });

  it("repairs historical municipalities without regenerating coaching or altering activity metrics", async () => {
    const ride = insertActivity(1);
    analysis.enqueueActivityAnalysis(ride.id, analysis.fingerprintActivityPayload(ride.serialized));
    await analysis.processNextActivityAnalysis(async () => completedContent);
    database.prepare("UPDATE activities SET route_title='Municipio inventado' WHERE id=?").run(ride.id);
    const before = analysis.readActivityAnalysisState(ride.id)!;
    const { backfillRouteMunicipalities } = await import("./routeMunicipalityStore.js");
    backfillRouteMunicipalities();
    expect(analysis.readActivityAnalysisState(ride.id)).toEqual(before);
    expect(database.prepare("SELECT route_title,distance_m FROM activities WHERE id=?").get(ride.id))
      .toEqual({ route_title: "Sant Just Desvern", distance_m: 20500 });
    expect((database.prepare("SELECT payload_gzip FROM activity_payloads WHERE activity_id=?").get(ride.id) as { payload_gzip: Buffer }).payload_gzip)
      .toEqual(gzipSync(ride.serialized));
    backfillRouteMunicipalities();
    expect(analysis.readActivityAnalysisState(ride.id)).toEqual(before);
  });

  it("uses the full GPS route to retain Rubí even when the model omits it", async () => {
    const value = activity(0, 2501);
    value.route[1251] = { ...value.route[1251], latitude: 41.4933, longitude: 2.03278 };
    upsertActivity("test-import", value);
    const { id } = database.prepare("SELECT id FROM activities WHERE source_id=?").get(value.sourceId) as { id: string };
    const context = analysis.buildActivityAnalysisContext(id).context.activity as { municipalities: { names: string[]; totalPoints: number } };
    expect(context.municipalities.names).toContain("Rubí");
    expect(context.municipalities.totalPoints).toBe(2501);
    await analysis.processNextActivityAnalysis(async () => ({ ...completedContent, routeMunicipalities: ["Municipio inventado"] }));
    const towns = analysis.readActivityAnalysisState(id)?.content?.routeMunicipalities;
    expect(towns).toContain("Rubí");
    expect(towns).not.toContain("Municipio inventado");
  });

  it("does not assign invented municipalities to a ride without GPS", async () => {
    const ride = insertActivity(8, 0);
    analysis.enqueueActivityAnalysis(ride.id, analysis.fingerprintActivityPayload(ride.serialized));
    expect(await analysis.processNextActivityAnalysis(async () => completedContent)).toBe(true);
    expect(analysis.readActivityAnalysisState(ride.id)?.content?.routeMunicipalities).toEqual([]);
    expect(database.prepare("SELECT route_title routeTitle, start_location startLocation FROM activities WHERE id = ?")
      .get(ride.id)).toMatchObject({ routeTitle: null, startLocation: null });
  });

  it("keeps a rate-limited request queued with its provider error", async () => {
    const ride = insertActivity(4);
    analysis.enqueueActivityAnalysis(ride.id, analysis.fingerprintActivityPayload(ride.serialized));
    vi.stubGlobal("fetch", vi.fn(async () => new Response("rate limited", { status: 429 })));
    expect(await analysis.processNextActivityAnalysis()).toBe(true);
    expect(analysis.readActivityAnalysisState(ride.id)).toMatchObject({
      status: "queued", attempts: 1, errorCode: "openai_429",
    });
  });

  it("preserves municipalities beyond the eighth, including the return journey", () => {
    const towns = Array.from({ length: 12 }, (_, index) => `Municipio ${index}`);
    towns.push(towns[0]);
    expect(analysis.normalizeMunicipalities(towns)).toEqual(towns);
    expect(analysis.validActivityAnalysisContent({ ...completedContent, routeMunicipalities: towns })).toBe(true);
  });

  it("increases the response budget across retries and preserves the incomplete reason", async () => {
    const ride = insertActivity(7);
    analysis.enqueueActivityAnalysis(ride.id, analysis.fingerprintActivityPayload(ride.serialized));
    const request = vi.fn(async () => new Response(JSON.stringify({
      id: "resp_test", status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      usage: { output_tokens: 4000 },
    }), { status: 200 }));
    vi.stubGlobal("fetch", request);
    for (const budget of [4000, 8000, 16000]) {
      database.prepare("UPDATE activity_analyses SET next_attempt_at = NULL").run();
      await analysis.processNextActivityAnalysis();
      const options = (request.mock.calls.at(-1) as unknown as [string, RequestInit])[1];
      expect(JSON.parse(String(options.body)).max_output_tokens).toBe(budget);
      expect(analysis.readActivityAnalysisState(ride.id)?.errorCode).toBe("openai_output_limit");
    }
    expect(analysis.readActivityAnalysisState(ride.id)?.status).toBe("failed");
  });

  it("schedules a retry after a model timeout", async () => {
    const ride = insertActivity(6);
    analysis.enqueueActivityAnalysis(ride.id, analysis.fingerprintActivityPayload(ride.serialized));
    const timeout = async () => { throw new analysis.AnalysisGenerationError("openai_timeout", true); };
    expect(await analysis.processNextActivityAnalysis(timeout)).toBe(true);
    expect(analysis.readActivityAnalysisState(ride.id)).toMatchObject({
      status: "queued", attempts: 1, errorCode: "openai_timeout",
    });
  });

  it("retries when the provider returns invalid structured JSON", async () => {
    const ride = insertActivity(5);
    analysis.enqueueActivityAnalysis(ride.id, analysis.fingerprintActivityPayload(ride.serialized));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ output_text: "{" }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })));
    expect(await analysis.processNextActivityAnalysis()).toBe(true);
    expect(analysis.readActivityAnalysisState(ride.id)).toMatchObject({
      status: "queued", attempts: 1, errorCode: "openai_invalid_json",
    });
  });

  it("blocks without consent, resumes after consent and cascades on deletion", async () => {
    const ride = insertActivity(3);
    database.prepare("UPDATE coach_profile SET ai_context_consent = 0 WHERE id = 1").run();
    analysis.enqueueActivityAnalysis(ride.id, analysis.fingerprintActivityPayload(ride.serialized));
    expect(analysis.readActivityAnalysisState(ride.id)?.status).toBe("blocked");
    database.prepare("UPDATE coach_profile SET ai_context_consent = 1 WHERE id = 1").run();
    expect(await analysis.processNextActivityAnalysis(async () => completedContent)).toBe(true);
    expect(analysis.readActivityAnalysisState(ride.id)?.status).toBe("completed");
    database.prepare("DELETE FROM activities WHERE id = ?").run(ride.id);
    expect(database.prepare("SELECT 1 FROM activity_analyses WHERE activity_id = ?").get(ride.id)).toBeUndefined();
  });

  it("backfills every existing ride once", () => {
    seed();
    analysis.backfillActivityAnalyses();
    const ids = (database.prepare(`SELECT aa.activity_id id FROM activity_analyses aa
      JOIN activities a ON a.id = aa.activity_id ORDER BY a.start_at DESC`).all() as Array<{ id: string }>).map((row) => row.id);
    expect(ids).toHaveLength(22);
    expect(ids[0]).toBe("ride-21");
    expect(ids.at(-1)).toBe("ride-0");
    analysis.backfillActivityAnalyses();
    expect(database.prepare("SELECT COUNT(*) count FROM activity_analyses").get()).toMatchObject({ count: 22 });
  });
});

describe("endurance analysis context and freshness", () => {
  it("marks old objectives stale without queueing or deleting the existing reading", async () => {
    const ride=insertActivity(1);
    analysis.enqueueActivityAnalysis(ride.id,analysis.fingerprintActivityPayload(ride.serialized));
    await analysis.processNextActivityAnalysis(async()=>completedContent);
    expect(analysis.readActivityAnalysisState(ride.id)?.stale).toBe(false);
    const previousContent=analysis.readActivityAnalysisState(ride.id)?.content;
    database.prepare("UPDATE coach_profile SET training_preferences=? WHERE id=1").run(JSON.stringify({minimumRideMinutes:90}));
    expect(analysis.readActivityAnalysisState(ride.id)).toMatchObject({status:'completed',stale:true,content:previousContent});
    expect(analysis.resetOrCreateAnalysis(ride.id)?.status).toBe('queued');
    await analysis.processNextActivityAnalysis(async()=>completedContent);
    expect(analysis.readActivityAnalysisState(ride.id)?.stale).toBe(false);
    database.prepare("UPDATE coach_profile SET training_preferences=NULL WHERE id=1").run();
  });
  it("compares exterior only, using equivalent elapsed calendar days", () => {
    insertActivity(1); insertActivity(2); insertActivity(10); insertActivity(14);
    database.prepare("UPDATE activities SET indoor=1 WHERE id='ride-2'").run();
    const result=analysis.buildActivityAnalysisContext('ride-14');
    expect(result.comparisonActivityIds).not.toContain('ride-2');
    const comparison=result.context.comparison as {periods:{currentWeek:{rides:number};equivalentPreviousWeek:{rides:number};previousWeek:{rides:number}}};
    expect(comparison.periods.previousWeek.rides).toBe(1);
    expect(comparison.periods.equivalentPreviousWeek.rides).toBe(0);
    expect(result.context.coaching).toBeDefined();
  });
});

it("accepts the expanded explanation budget and still rejects oversized analyses", () => {
  const words=(count:number)=>Array(count).fill("dato").join(" ");
  const report={headline:"Evolución",rideSummary:words(50),recentContext:words(50),nextSession:words(50),nextWeek:words(50),routeMunicipalities:[]};
  expect(analysis.validActivityAnalysisContent(report)).toBe(true);
  expect(analysis.validActivityAnalysisContent({...report,rideSummary:words(110)})).toBe(false);
});
