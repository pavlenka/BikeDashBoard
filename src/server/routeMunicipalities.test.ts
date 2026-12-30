import { describe, expect, it } from "vitest";
import { createMunicipalityResolver, routeMunicipalities, type MunicipalityFeature } from "./routeMunicipalities.js";

const square = (x: number, y: number, size: number): [number, number][] => [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]];
const features: MunicipalityFeature[] = [
  { properties: { CODIMUNI: "1", NOMMUNI: "Exterior" }, geometry: { type: "Polygon", coordinates: [square(0, 0, 10), square(3, 3, 2)] } },
  { properties: { CODIMUNI: "2", NOMMUNI: "Enclave" }, geometry: { type: "MultiPolygon", coordinates: [[square(3, 3, 2)], [square(12, 0, 2)]] } },
];
const resolve = createMunicipalityResolver(features);
const point = (longitude: number, latitude: number, segmentStart = false) => ({ longitude, latitude, segmentStart });

describe("municipalities from administrative polygons", () => {
  it("summarizes departure, the geographically farthest intermediate town and arrival", () => {
    const resolver = createMunicipalityResolver([
      ...features,
      { properties: { CODIMUNI: "3", NOMMUNI: "Lejano" }, geometry: { type: "Polygon", coordinates: [square(20, 0, 2)] } },
      { properties: { CODIMUNI: "4", NOMMUNI: "Llegada" }, geometry: { type: "Polygon", coordinates: [square(15, 0, 2)] } },
    ]);
    const route = [point(1, 1), point(4, 4), point(21, 1), point(4, 4), point(1, 1)];
    expect(resolver(route).summaryNames).toEqual(["Exterior", "Lejano", "Exterior"]);
    expect(resolver([...route, point(16, 1)]).summaryNames).toEqual(["Exterior", "Lejano", "Llegada"]);
    expect(resolve([point(1, 1), point(4, 4)]).summaryNames).toEqual(["Exterior", "Enclave"]);
    expect(resolve([point(1, 1), point(2, 2)]).summaryNames).toEqual(["Exterior"]);
    expect(resolve([]).summaryNames).toEqual([]);
  });
  it("handles holes, disconnected enclaves, short visits and later returns", () => {
    expect(resolve([point(1, 1), point(2, 2), point(4, 4), point(2, 2), point(13, 1)]).names)
      .toEqual(["Exterior", "Enclave", "Exterior", "Enclave"]);
  });
  it("does not invent crossings between recorded points or across separate recordings", () => {
    expect(resolve([point(1, 4), point(9, 4, true)]).names).toEqual(["Exterior"]);
    expect(resolve([point(-10, 4), point(20, 4)]).names).toEqual([]);
  });
  it("does not cap the route, municipality count or return journey", () => {
    const route = Array.from({ length: 10001 }, () => point(1, 1));
    route[9999] = point(4, 4);
    expect(resolve(route)).toMatchObject({ names: ["Exterior", "Enclave", "Exterior"], matchedPoints: 10001 });
    expect(resolve(Array.from({ length: 40 }, (_, i) => i % 2 ? point(4, 4) : point(1, 1))).names).toHaveLength(40);
  });
  it("recognizes official Rubí and Sant Cugat boundaries and reports unsupported coordinates", () => {
    const result = routeMunicipalities([point(2.03278, 41.4933), point(2.085, 41.472), point(2.03278, 41.4933), point(-3.7, 40.4)]);
    expect(result.names).toEqual(["Rubí", "Sant Cugat del Vallès", "Rubí"]);
    expect(result).toMatchObject({ matchedPoints: 3, totalPoints: 4, coverage: "Catalunya" });
    expect(routeMunicipalities([]).names).toEqual([]);
  });
});
