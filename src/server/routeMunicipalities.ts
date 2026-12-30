import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { RoutePoint } from "../shared/contracts.js";

type Position = [number, number];
type Polygon = Position[][];
export interface MunicipalityFeature {
  properties: { CODIMUNI: string; NOMMUNI: string };
  geometry: { type: "Polygon"; coordinates: Polygon } | { type: "MultiPolygon"; coordinates: Polygon[] };
}
export const MUNICIPALITY_DATA_VERSION = "icgc-2026-01-20-v2";
const SOURCE = "ICGC, divisions administratives 1:5.000 (2026-01-20), CC BY 4.0";

// Ray casting includes the boundary. Holes and disconnected municipal enclaves are retained.
function inRing(x: number, y: number, ring: Position[]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j]; const [bx, by] = ring[i];
    const cross = (x - ax) * (by - ay) - (y - ay) * (bx - ax);
    if (Math.abs(cross) < 1e-14 && x >= Math.min(ax, bx) && x <= Math.max(ax, bx)
      && y >= Math.min(ay, by) && y <= Math.max(ay, by)) return true;
    if ((ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

export function createMunicipalityResolver(features: MunicipalityFeature[]) {
  const polygons = features.flatMap((feature) => {
    const parts = feature.geometry.type === "Polygon" ? [feature.geometry.coordinates] : feature.geometry.coordinates;
    return parts.map((rings) => {
      const bounds = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [x, y] of rings[0]) {
        bounds[0] = Math.min(bounds[0], x); bounds[1] = Math.min(bounds[1], y);
        bounds[2] = Math.max(bounds[2], x); bounds[3] = Math.max(bounds[3], y);
      }
      return { code: feature.properties.CODIMUNI, name: feature.properties.NOMMUNI, rings, bounds };
    });
  });
  return (route: Pick<RoutePoint, "latitude" | "longitude" | "segmentStart">[]) => {
    const names: string[] = [];
    const distances = new Map<string, number>();
    const origin = route.find((point) => Number.isFinite(point.latitude) && Number.isFinite(point.longitude));
    let matchedPoints = 0;
    let previous: typeof polygons[number] | undefined;
    const contains = (polygon: typeof polygons[number], x: number, y: number) =>
      x >= polygon.bounds[0] && y >= polygon.bounds[1] && x <= polygon.bounds[2] && y <= polygon.bounds[3]
      && inRing(x, y, polygon.rings[0]) && !polygon.rings.slice(1).some((ring) => inRing(x, y, ring));
    // Every original GPS point is checked, before any sampling for the language model.
    // No lines are interpolated across missing GPS or separate recordings.
    for (const point of route) {
      const { longitude: x, latitude: y } = point;
      if (point.segmentStart) previous = undefined;
      const match = previous && contains(previous, x, y) ? previous : polygons.find((polygon) => contains(polygon, x, y));
      previous = match;
      if (!match) continue;
      matchedPoints += 1;
      if (names.at(-1) !== match.name) names.push(match.name);
      if (origin) {
        // Haversine's angular term ranks distance from departure without rounding or sampling.
        const radians = Math.PI / 180;
        const distance = Math.sin((y - origin.latitude) * radians / 2) ** 2
          + Math.cos(y * radians) * Math.cos(origin.latitude * radians) * Math.sin((x - origin.longitude) * radians / 2) ** 2;
        distances.set(match.name, Math.max(distances.get(match.name) ?? 0, distance));
      }
    }
    const first = names[0]; const last = names.at(-1);
    const farthest = [...distances].filter(([name]) => name !== first && name !== last)
      .sort((a, b) => b[1] - a[1])[0]?.[0];
    const summaryNames = [first, farthest, last].filter((name): name is string => Boolean(name))
      .filter((name, index, all) => index === 0 || name !== all[index - 1]);
    return { names, summaryNames, matchedPoints, totalPoints: route.length, source: SOURCE, coverage: "Catalunya" };
  };
}

let resolver: ReturnType<typeof createMunicipalityResolver> | undefined;
export function routeMunicipalities(route: Pick<RoutePoint, "latitude" | "longitude" | "segmentStart">[]) {
  if (!resolver && route.length) {
    const data = JSON.parse(gunzipSync(readFileSync(new URL("./geodata/catalunya-municipalities.geojson.gz", import.meta.url))).toString("utf8")) as { features: MunicipalityFeature[] };
    resolver = createMunicipalityResolver(data.features);
  }
  return resolver ? resolver(route) : { names: [], summaryNames: [], matchedPoints: 0, totalPoints: 0, source: SOURCE, coverage: "Catalunya" };
}
