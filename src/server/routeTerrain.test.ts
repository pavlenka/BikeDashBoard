import { createHash } from "node:crypto";
import cookie from "@fastify/cookie";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { testRide } from "./calibration.fixtures.js";
import type { RoutePoint } from "../shared/contracts.js";
import type { OsmWay } from "./routeTerrain.js";
let terrain: typeof import("./routeTerrain.js");
let db: typeof import("./db.js")["db"];
let activities: typeof import("./activities.js");
let app: FastifyInstance;
const headers = { cookie: "bike_session=terrain-test" };
const route: RoutePoint[] = Array.from({ length: 9 }, (_, i) => ({ latitude: 41.005, longitude: 2.005 + i * .0001, elevationM: 100, timestamp: null }));
const way: OsmWay = { id: 1, tags: { highway: "track", surface: "gravel", "mtb:scale": "0" }, geometry: [{ lat: 41.005, lon: 2.004 }, { lat: 41.005, lon: 2.008 }] };
beforeAll(async () => {
  process.env.DATABASE_PATH = ":memory:"; process.env.OPENAI_API_KEY = "";
  terrain = await import("./routeTerrain.js"); ({ db } = await import("./db.js")); activities = await import("./activities.js");
  app = Fastify(); await app.register(cookie); await terrain.registerTerrainRoutes(app); await app.ready();
  db.prepare("INSERT INTO import_runs(id,status,started_at) VALUES ('terrain','complete',?)").run(new Date().toISOString());
  db.prepare("INSERT INTO sessions(token_hash,created_at,expires_at) VALUES (?,?,?)").run(createHash("sha256").update("terrain-test").digest("hex"), new Date().toISOString(), "2099-01-01T00:00:00Z");
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
afterAll(async () => { await app.close(); db.close(); });
function insert(sourceId: string, points = route) {
  const ride = testRide(100); ride.sourceId = sourceId; ride.route = points;
  activities.upsertActivity("terrain", ride);
  return (db.prepare("SELECT id FROM activities WHERE source_id=?").get(sourceId) as { id: string }).id;
}
async function completed(id: string) {
  for (let i = 0; i < 100; i++) {
    const response = (await app.inject({ url: `/api/activities/${id}/terrain`, headers })).json();
    if (response.status !== "loading") return response;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error("Terrain worker did not finish");
}
describe("OSM matching", () => {
  it("uses explicit tags and never invents a missing surface", () => {
    expect(terrain.matchTerrain(route, [way])).toEqual([{ startIndex: 0, endIndex: 8, surface: "gravel", highway: "track", mtbScale: "0" }]);
    expect(terrain.matchTerrain(route, [{ ...way, tags: { highway: "path" } }])[0].surface).toBeNull();
  });
  it("rejects parallel roads, perpendicular crossings and distant ways", () => {
    const parallel = { ...way, id: 2, geometry: way.geometry.map(p => ({ ...p, lat: p.lat + .00003 })) };
    expect(terrain.matchTerrain(route, [way, parallel])).toEqual([]);
    expect(terrain.matchTerrain(route, [{ ...way, geometry: [{ lat: 41, lon: 2.005 }, { lat: 41.01, lon: 2.005 }] }])).toEqual([]);
    expect(terrain.matchTerrain(route, [{ ...way, geometry: way.geometry.map(p => ({ ...p, lat: p.lat + .01 })) }])).toEqual([]);
  });
  it("splits recording boundaries and fingerprints geometry rather than health metrics", () => {
    const split = route.map((p, i) => ({ ...p, segmentStart: i === 4 }));
    expect(terrain.matchTerrain(split, [way])).toHaveLength(2);
    expect(terrain.terrainFingerprint(route)).not.toBe(terrain.terrainFingerprint(split));
    expect(terrain.terrainFingerprint(route)).toBe(terrain.terrainFingerprint(route.map(p => ({ ...p, heartRateBpm: 180, elevationM: 200 }))));
  });
});
describe("terrain endpoints and cache", () => {
  it("requires authentication and checks visibility", async () => {
    expect((await app.inject({ url: "/api/activities/missing/terrain" })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/api/activities/missing/terrain", headers })).statusCode).toBe(404);
  });
  it("loads once, shares cells across rides and invalidates changed geometry without changing payloads", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ elements: [way] })));
    vi.stubGlobal("fetch", fetcher);
    const id = insert("terrain-one");
    const payloadBefore = db.prepare("SELECT payload_gzip FROM activity_payloads WHERE activity_id=?").get(id);
    expect((await app.inject({ url: `/api/activities/${id}/terrain`, headers })).json().status).toBe("missing");
    await app.inject({ method: "POST", url: `/api/activities/${id}/terrain`, headers });
    expect((await completed(id)).status).toBe("complete");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(db.prepare("SELECT payload_gzip FROM activity_payloads WHERE activity_id=?").get(id)).toEqual(payloadBefore);
    const second = insert("terrain-two");
    await app.inject({ method: "POST", url: `/api/activities/${second}/terrain`, headers }); await completed(second);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const sent = String((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].body);
    expect(sent).not.toContain("timestamp"); expect(sent).not.toContain("heartRate");
    insert("terrain-one", route.map(p => ({ ...p, longitude: p.longitude + .00001 })));
    expect((await app.inject({ url: `/api/activities/${id}/terrain`, headers })).json().status).toBe("missing");
    db.prepare("UPDATE route_terrain_cache SET expires_at=0 WHERE activity_id=?").run(second);
    expect((await app.inject({ url: `/api/activities/${second}/terrain`, headers })).json().status).toBe("missing");
  });
  it("serializes requests and deduplicates concurrent requests for the same ride", async () => {
    let active = 0, peak = 0;
    const fetcher = vi.fn(async () => {
      active++; peak = Math.max(peak, active);
      await new Promise(resolve => setTimeout(resolve, 20));
      active--; return new Response(JSON.stringify({ elements: [] }));
    });
    vi.stubGlobal("fetch", fetcher);
    const a = insert("terrain-concurrent-a", route.map(p => ({ ...p, latitude: p.latitude + .04 })));
    const b = insert("terrain-concurrent-b", route.map(p => ({ ...p, latitude: p.latitude + .08 })));
    await Promise.all([a, a, b].map(id => app.inject({ method: "POST", url: `/api/activities/${id}/terrain`, headers })));
    await Promise.all([completed(a), completed(b)]);
    expect(peak).toBe(1); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("backs off on provider failure without repeated requests", async () => {
    const fetcher = vi.fn(async () => new Response("busy", { status: 429 })); vi.stubGlobal("fetch", fetcher);
    const id = insert("terrain-error", route.map(p => ({ ...p, latitude: p.latitude + 1 })));
    await app.inject({ method: "POST", url: `/api/activities/${id}/terrain`, headers });
    const result = await completed(id);
    expect(result.status).toBe("error"); expect(Date.parse(result.retryAfter)).toBeGreaterThan(Date.now());
    await app.inject({ method: "POST", url: `/api/activities/${id}/terrain`, headers });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("retains completed cells as partial results when a later area fails", async () => {
    const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now + 360_000);
    const fetcher = vi.fn(async () => new Response("unavailable", { status: 503 })); vi.stubGlobal("fetch", fetcher);
    const extra = route.map((p, i) => ({ ...p, latitude: p.latitude + 2, segmentStart: i === 0 }));
    const id = insert("terrain-partial", [...route, ...extra]);
    await app.inject({ method: "POST", url: `/api/activities/${id}/terrain`, headers });
    const result = await completed(id);
    expect(result.status).toBe("partial"); expect(result.spans[0].surface).toBe("gravel");
    expect(result.spans.every((span: { endIndex: number }) => span.endIndex < route.length)).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
