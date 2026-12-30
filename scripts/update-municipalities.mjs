import { mkdirSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

// Public administrative boundaries only; no activity coordinates are sent to ICGC.
const service = "https://geoserveis.icgc.cat/vector01/rest/services/divisions_administratives_wfs/MapServer/2/query";
const features = [];
for (let offset = 0; ; offset += 50) {
  const query = new URLSearchParams({ where: "1=1", outFields: "CODIMUNI,NOMMUNI", outSR: "4326",
    geometryPrecision: "6", resultRecordCount: "50", resultOffset: String(offset), orderByFields: "OBJECTID", f: "geojson" });
  const response = await fetch(`${service}?${query}`, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`ICGC HTTP ${response.status}`);
  const page = await response.json();
  if (!Array.isArray(page.features) || !page.features.length) throw new Error("Invalid or empty ICGC page");
  features.push(...page.features);
  if (!page.exceededTransferLimit) break;
}
if (features.length < 900 || new Set(features.map((feature) => feature.properties.CODIMUNI)).size !== features.length) {
  throw new Error("Incomplete or duplicate municipality data");
}
mkdirSync("src/server/geodata", { recursive: true });
writeFileSync("src/server/geodata/catalunya-municipalities.geojson.gz", gzipSync(JSON.stringify({ type: "FeatureCollection", features }), { level: 9 }));
console.log(`Downloaded ${features.length} municipalities. Review source date and bump MUNICIPALITY_DATA_VERSION before deployment.`);
