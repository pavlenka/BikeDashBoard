import type { BikeReference } from "../../shared/contracts";

export function BikeOptions({ bikes, current }: { bikes: BikeReference[]; current?: BikeReference | null }) {
  return <><option value="">Sin asignar</option>{current?.archived && <option value={current.id} disabled>{current.name} · archivada</option>}{bikes.filter(bike => !bike.archived).map(bike => <option key={bike.id} value={bike.id}>{bike.name}</option>)}</>;
}
