import { MaintenancePanel } from "./MaintenancePanel";
import { AppIcon } from "./AppIcon";
import { useState } from "react";
import type { BikeInput, BikesResponse, BikeWithTotals } from "../../shared/contracts";
import { api } from "../lib/api";
import { formatDistance, formatDuration } from "../lib/format";
import { BikeOptions } from "./BikeSelect";
import { IconBadge } from "./MetricCard";

const empty: BikeInput = { name: "", brand: "", model: "", type: "", archived: false };
export function BikesPage({ data, onSaved, onRoutes }: { data: BikesResponse; onSaved: () => Promise<void>; onRoutes: (id: string) => void }) {
  const [maintenanceBikeId, setMaintenanceBikeId] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null | undefined>(undefined);
  const [draft, setDraft] = useState<BikeInput>(empty);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  async function change(action: () => Promise<unknown>, success: string, close = false) {
    setBusy(true); setError(""); setMessage("");
    try { await action(); await onSaved(); setMessage(success); if (close) setEditing(undefined); }
    catch { setError("No se ha podido completar la operación. Tus datos siguen aquí; inténtalo de nuevo."); }
    finally { setBusy(false); }
  }
  function edit(bike?: BikeWithTotals) { setEditing(bike?.id ?? null); setDraft(bike ? { name: bike.name, brand: bike.brand, model: bike.model, type: bike.type, archived: bike.archived } : { ...empty }); setError(""); }
  const shown = data.bikes.filter(bike => showArchived || !bike.archived);
  const maintenanceBike = data.bikes.find(bike => bike.id === maintenanceBikeId);
  if (maintenanceBike) return <MaintenancePanel key={maintenanceBike.id} bike={maintenanceBike} onBack={() => setMaintenanceBikeId(null)} />;
  return <section className="bikes-page">
    <header className="page-heading page-heading--inline"><div><p className="eyebrow">Tu material · tu historial</p><h1>Bicis</h1></div><button className="button" disabled={busy} onClick={() => edit()}>Añadir bici</button></header>
    <section className="bike-defaults" aria-labelledby="bike-defaults-title">
      <div><h2 id="bike-defaults-title">Para tus próximas salidas</h2><p>Solo se asignan al incorporar una salida por primera vez. Puedes cambiarlas en cada ruta.</p></div>
      {([['outdoorBikeId', 'Exterior'], ['indoorBikeId', 'Interior · rodillo']] as const).map(([key, label]) => <label key={key}>{label}<select disabled={busy} value={data.defaults[key] ?? ""} onChange={event => void change(() => api("/api/bike-defaults", { method: "PUT", body: JSON.stringify({ ...data.defaults, [key]: event.target.value || null }) }), "Predeterminadas guardadas.")}><BikeOptions bikes={data.bikes} /></select></label>)}
    </section>
    {error && <p className="notice notice--error" role="alert">{error}</p>}{message && <p role="status" className="bike-status">{message}</p>}
    {editing !== undefined && <form className="bike-editor" onSubmit={event => { event.preventDefault(); void change(() => api(editing ? `/api/bikes/${editing}` : "/api/bikes", { method: editing ? "PUT" : "POST", body: JSON.stringify(draft) }), "Bicicleta guardada.", true); }}>
      <h2>{editing ? "Editar bicicleta" : "Nueva bicicleta"}</h2>
      <fieldset disabled={busy}><div className="bike-editor__fields">{([['name', 'Nombre'], ['brand', 'Marca (opcional)'], ['model', 'Modelo (opcional)'], ['type', 'Tipo (opcional)']] as const).map(([key, label]) => <label key={key}>{label}<input autoFocus={key === 'name'} required={key === 'name'} maxLength={120} value={draft[key] ?? ""} onChange={event => setDraft({ ...draft, [key]: event.target.value })} /></label>)}</div><div className="bike-actions"><button className="button" type="submit" disabled={!draft.name.trim()}>{busy ? "Guardando…" : "Guardar bici"}</button><button className="back-button" type="button" onClick={() => setEditing(undefined)}>Cancelar</button></div></fieldset>
    </form>}
    {data.bikes.some(bike => bike.archived) && <label className="bike-archive-toggle"><input type="checkbox" checked={showArchived} onChange={event => setShowArchived(event.target.checked)} /> Mostrar archivadas</label>}
    <div className="bike-grid">{shown.map(bike => <article className={`bike-card${bike.archived ? " is-archived" : ""}`} key={bike.id}>
      <header><IconBadge icon="rides" /><div><h2>{bike.name}</h2><p>{[bike.brand, bike.model, bike.type].filter(Boolean).join(" · ") || "Tu bicicleta"}</p></div>{bike.archived && <span className="bike-tag">Archivada</span>}</header>
      <dl className="bike-totals"><div><dt>Distancia</dt><dd>{bike.totals.estimatedRides > 0 ? "≈ " : ""}{formatDistance(bike.totals.distanceM)}</dd></div><div><dt>Tiempo</dt><dd>{formatDuration(bike.totals.durationS)}</dd></div><div><dt>Salidas</dt><dd>{bike.totals.rides.toLocaleString("es-ES")}</dd></div></dl>
      {bike.totals.estimatedRides > 0 && <p className="bike-footnote">Incluye distancia estimada en {bike.totals.estimatedRides} salidas.</p>}
      {bike.totals.missingDistanceRides > 0 && <p className="bike-footnote">{bike.totals.missingDistanceRides} salidas sin distancia disponible.</p>}
      {bike.totals.missingDurationRides > 0 && <p className="bike-footnote">{bike.totals.missingDurationRides} salidas sin tiempo disponible.</p>}
      <div className="bike-actions"><button className="button" onClick={() => setMaintenanceBikeId(bike.id)}>Mantenimiento</button><button className="back-button" onClick={() => onRoutes(bike.id)}>Ver rutas <AppIcon name="arrowRight" size={16} /></button><button className="back-button" disabled={busy} onClick={() => edit(bike)}>Editar</button><button className="back-button" disabled={busy} onClick={() => void change(() => api(`/api/bikes/${bike.id}`, { method: "PUT", body: JSON.stringify({ name: bike.name, brand: bike.brand, model: bike.model, type: bike.type, archived: !bike.archived }) }), bike.archived ? "Bici restaurada." : "Bici archivada. Su historial se conserva.")}>{bike.archived ? "Restaurar" : "Archivar"}</button></div>
    </article>)}</div>
    {!shown.length && <div className="bike-empty"><IconBadge icon="rides" /><h2>{data.bikes.length ? "No tienes bicis activas" : "Cada bici, su historia"}</h2><p>Añade tu primera bicicleta y relaciona las salidas de tu libro de ruta.</p></div>}
  </section>;
}
