import { gunzipSync } from "node:zlib";
import type { NormalizedCyclingActivityV1, RoutePoint } from "../shared/contracts.js";
import { db } from "./db.js";
import { MUNICIPALITY_DATA_VERSION, routeMunicipalities } from "./routeMunicipalities.js";

export function refreshRouteMunicipalities(id: string, route: RoutePoint[]) {
  const result = routeMunicipalities(route);
  db.prepare("UPDATE activities SET route_title=?,start_location=?,route_summary=? WHERE id=?")
    .run(result.names.join(" - ") || null, result.names[0] ?? null, result.summaryNames.join(" → ") || null, id);
  // Update only geographical metadata; preserve the completed coaching text and its date.
  db.prepare(`UPDATE activity_analyses SET content_json=json_set(content_json,'$.routeMunicipalities',json(?))
    WHERE activity_id=? AND content_json IS NOT NULL`).run(JSON.stringify(result.names), id);
  return result;
}

export function backfillRouteMunicipalities() {
  const migration = `route-municipalities-${MUNICIPALITY_DATA_VERSION}`;
  if (db.prepare("SELECT 1 FROM data_migrations WHERE id=?").get(migration)) return;
  const rows = db.prepare("SELECT activity_id id,payload_gzip payload FROM activity_payloads").all() as Array<{ id: string; payload: Buffer }>;
  db.transaction(() => {
    for (const row of rows) {
      const activity = JSON.parse(gunzipSync(row.payload).toString("utf8")) as NormalizedCyclingActivityV1;
      refreshRouteMunicipalities(row.id, activity.route);
    }
    db.prepare("INSERT INTO data_migrations(id,applied_at) VALUES (?,?)").run(migration, new Date().toISOString());
  })();
}
