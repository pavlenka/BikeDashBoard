import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import type { FastifyInstance } from "fastify";
import type { NormalizedCyclingActivityV1, RoutePoint, RouteTerrainResponse, RouteTerrainSpan } from "../shared/contracts.js";
import { requireSession } from "./auth.js";
import { db } from "./db.js";

const VERSION = "osm-terrain-v1";
const TTL = 30 * 86400_000;
const CELL = .02;
export interface OsmWay { id: number; tags: Record<string, string>; geometry: Array<{ lat: number; lon: number }> }
export const terrainFingerprint = (route: RoutePoint[]) => createHash("sha256").update(VERSION).update(JSON.stringify(route.map(p => [p.latitude, p.longitude, Boolean(p.segmentStart)]))).digest("hex");
const cellKey = (lat: number, lon: number) => `${Math.floor(lat / CELL)},${Math.floor(lon / CELL)}`;
export function terrainCells(route: RoutePoint[]) {
  return [...new Set(route.filter(p => Number.isFinite(p.latitude) && Number.isFinite(p.longitude)).map(p => cellKey(p.latitude, p.longitude)))];
}

/** Conservative matching: never guess between adjacent, similarly aligned roads. */
export function matchTerrain(route: RoutePoint[], ways: OsmWay[]): RouteTerrainSpan[] {
  type Edge = { way: OsmWay; a: { lat: number; lon: number }; b: { lat: number; lon: number } };
  const buckets = new Map<string, Edge[]>();
  const step = .002;
  for (const way of ways) for (let i = 1; i < way.geometry.length; i++) {
    const a = way.geometry[i - 1], b = way.geometry[i];
    const x0 = Math.floor(Math.min(a.lon, b.lon) / step), x1 = Math.floor(Math.max(a.lon, b.lon) / step);
    const y0 = Math.floor(Math.min(a.lat, b.lat) / step), y1 = Math.floor(Math.max(a.lat, b.lat) / step);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 10000) continue;
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const key = `${x},${y}`;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key)!.push({ way, a, b });
    }
  }
  const spans: RouteTerrainSpan[] = [];
  let previousWay: OsmWay | null = null;
  route.forEach((p, index) => {
    if (p.segmentStart) previousWay = null;
    const before = index > 0 && !p.segmentStart ? route[index - 1] : p;
    const after = index + 1 < route.length && !route[index + 1].segmentStart ? route[index + 1] : p;
    const scaleX = 111320 * Math.cos(p.latitude * Math.PI / 180), scaleY = 111320;
    const dx = (after.longitude - before.longitude) * scaleX, dy = (after.latitude - before.latitude) * scaleY;
    const length = Math.hypot(dx, dy);
    if (length < 1) { previousWay = null; return; }
    const x = Math.floor(p.longitude / step), y = Math.floor(p.latitude / step);
    const candidates = new Map<number, { way: OsmWay; score: number }>();
    for (let bx = x - 1; bx <= x + 1; bx++) for (let by = y - 1; by <= y + 1; by++) {
      for (const edge of buckets.get(`${bx},${by}`) ?? []) {
        const ax = (edge.a.lon - p.longitude) * scaleX, ay = (edge.a.lat - p.latitude) * scaleY;
        const ex = (edge.b.lon - edge.a.lon) * scaleX, ey = (edge.b.lat - edge.a.lat) * scaleY;
        const el = Math.hypot(ex, ey);
        if (!el) continue;
        const alignment = Math.abs((ex * dx + ey * dy) / (el * length));
        if (alignment < .8) continue;
        const t = Math.max(0, Math.min(1, -(ax * ex + ay * ey) / (el * el)));
        const distance = Math.hypot(ax + t * ex, ay + t * ey);
        if (distance > 20) continue;
        const score = distance + (1 - alignment) * 20;
        if (score < (candidates.get(edge.way.id)?.score ?? Infinity)) candidates.set(edge.way.id, { way: edge.way, score });
      }
    }
    const ranked = [...candidates.values()].sort((a, b) => a.score - b.score);
    const winner = ranked[0];
    if (!winner || (ranked[1] && ranked[1].score - winner.score < 8)) { previousWay = null; return; }
    // A sudden jump to a disconnected road is uncertain even if it is nearest.
    if (previousWay && previousWay.id !== winner.way.id) {
      const connected = previousWay.geometry.some(a => winner.way.geometry.some(b => a.lat === b.lat && a.lon === b.lon));
      if (!connected) { previousWay = null; return; }
    }
    previousWay = winner.way;
    const tags = winner.way.tags;
    const metadata = { surface: tags.surface ?? null, highway: tags.highway ?? null, mtbScale: tags["mtb:scale"] ?? null };
    const last = spans.at(-1);
    if (!p.segmentStart && last && last.endIndex === index - 1 && last.surface === metadata.surface && last.highway === metadata.highway && last.mtbScale === metadata.mtbScale) last.endIndex = index;
    else spans.push({ startIndex: index, endIndex: index, ...metadata });
  });
  return spans;
}

export async function registerTerrainRoutes(app: FastifyInstance) {
  db.exec(`CREATE TABLE IF NOT EXISTS route_terrain_cache (
    activity_id TEXT PRIMARY KEY REFERENCES activities(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL, result TEXT NOT NULL, expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS osm_terrain_cells (cell TEXT PRIMARY KEY, payload TEXT NOT NULL, expires_at INTEGER NOT NULL);`);
  const jobs = new Map<string, Promise<void>>();
  let queue = Promise.resolve();
  let cooldown = 0;
  const controller = new AbortController();
  app.addHook("onClose", async () => { controller.abort(); await queue; });
  const empty = (): RouteTerrainResponse => ({ status: "missing", spans: [], updatedAt: null, retryAfter: null });
  function readRoute(id: string): RoutePoint[] | null {
    const row = db.prepare(`SELECT p.payload_gzip FROM activity_payloads p JOIN visible_activities a ON a.id=p.activity_id WHERE a.id=?`).get(id) as { payload_gzip: Buffer } | undefined;
    return row ? (JSON.parse(gunzipSync(row.payload_gzip).toString("utf8")) as NormalizedCyclingActivityV1).route : null;
  }
  function cached(id: string, fingerprint: string) {
    const row = db.prepare("SELECT result,expires_at FROM route_terrain_cache WHERE activity_id=? AND fingerprint=?").get(id, fingerprint) as { result: string; expires_at: number } | undefined;
    if (!row || row.expires_at <= Date.now()) return empty();
    const result = JSON.parse(row.result) as RouteTerrainResponse;
    if (result.status === "loading" && !jobs.has(`${id}:${fingerprint}`)) return empty();
    return result;
  }
  function save(id: string, fingerprint: string, result: RouteTerrainResponse, lifetime = TTL) {
    const current = readRoute(id);
    if (!current || terrainFingerprint(current) !== fingerprint) return;
    db.prepare("INSERT OR REPLACE INTO route_terrain_cache VALUES (?,?,?,?)").run(id, fingerprint, JSON.stringify(result), Date.now() + lifetime);
  }
  async function calculate(id: string, route: RoutePoint[], fingerprint: string) {
    const ways = new Map<number, OsmWay>();
    const cells = terrainCells(route);
    let failed = false;
    const deadline = Date.now() + 60_000;
    let requests = 0;
    for (const cell of cells) {
      if (controller.signal.aborted) return;
      const stored = db.prepare("SELECT payload FROM osm_terrain_cells WHERE cell=? AND expires_at>?").get(cell, Date.now()) as { payload: string } | undefined;
      let items: OsmWay[];
      if (stored) items = JSON.parse(stored.payload) as OsmWay[];
      else {
        if (Date.now() < cooldown || Date.now() > deadline || requests >= 48) { failed = true; continue; }
        requests++;
        const [lat, lon] = cell.split(",").map(Number);
        const bounds = [lat * CELL - .0003, lon * CELL - .0003, (lat + 1) * CELL + .0003, (lon + 1) * CELL + .0003];
        try {
          const response = await fetch("https://overpass-api.de/api/interpreter", {
            method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "BikeDashBoard/1.0 (private cycling journal)" },
            body: new URLSearchParams({ data: `[out:json][timeout:12][maxsize:16777216];way[highway](${bounds.join(",")});out tags geom;` }),
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
          });
          if (!response.ok) throw new Error("overpass_unavailable");
          const text = await response.text();
          if (text.length > 16_777_216) throw new Error("overpass_too_large");
          const data = JSON.parse(text) as { elements?: OsmWay[]; remark?: string };
          if (data.remark || !Array.isArray(data.elements)) throw new Error("overpass_partial");
          items = data.elements.filter(w => Number.isFinite(w.id) && w.tags && Array.isArray(w.geometry) && w.geometry.every(p => Number.isFinite(p.lat) && Number.isFinite(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180))
            .map(w => ({ ...w, tags: Object.fromEntries(Object.entries(w.tags).filter((entry): entry is [string, string] => typeof entry[1] === "string").map(([key, value]) => [key, value.slice(0, 256)])) }));
          db.prepare("INSERT OR REPLACE INTO osm_terrain_cells VALUES (?,?,?)").run(cell, JSON.stringify(items), Date.now() + TTL);
        } catch {
          failed = true; cooldown = Date.now() + 300_000; continue;
        }
      }
      for (const way of items) ways.set(way.id, way);
    }
    if (controller.signal.aborted) return;
    const spans = matchTerrain(route, [...ways.values()]);
    const partial = failed;
    save(id, fingerprint, { status: partial ? spans.length ? "partial" : "error" : "complete", spans,
      updatedAt: new Date().toISOString(), retryAfter: partial ? new Date(Math.max(cooldown, Date.now() + 300_000)).toISOString() : null });
  }
  app.get<{ Params: { id: string } }>("/api/activities/:id/terrain", { preHandler: requireSession }, async (request, reply) => {
    const route = readRoute(request.params.id);
    if (!route) return reply.code(404).send({ error: "activity_not_found" });
    return cached(request.params.id, terrainFingerprint(route));
  });
  app.post<{ Params: { id: string } }>("/api/activities/:id/terrain", { preHandler: requireSession }, async (request, reply) => {
    const id = request.params.id, route = readRoute(id);
    if (!route) return reply.code(404).send({ error: "activity_not_found" });
    const fingerprint = terrainFingerprint(route), result = cached(id, fingerprint);
    if (result.status === "complete" || jobs.has(`${id}:${fingerprint}`) || (result.retryAfter && Date.parse(result.retryAfter) > Date.now())) return result;
    if (jobs.size >= 4 || Date.now() < cooldown) return { ...result, status: "error", retryAfter: new Date(Math.max(cooldown, Date.now() + 60_000)).toISOString() } satisfies RouteTerrainResponse;
    const pending: RouteTerrainResponse = { ...result, status: "loading", retryAfter: null };
    save(id, fingerprint, pending);
    const job = queue.then(() => calculate(id, route, fingerprint)).catch(() => {
      if (!controller.signal.aborted) save(id, fingerprint, { ...result, status: "error", retryAfter: new Date(Date.now() + 300_000).toISOString() });
    }).finally(() => { jobs.delete(`${id}:${fingerprint}`); });
    jobs.set(`${id}:${fingerprint}`, job); queue = job;
    return reply.code(202).send(pending);
  });
}
