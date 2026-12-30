import { useEffect, useRef, useState } from "react";
import type { BikeComponent, BikeWithTotals, ComponentUsage, MaintenanceEvent, MaintenanceResponse } from "../../shared/contracts";
import { api, ApiError } from "../lib/api";
import { ComponentEditor, MaintenanceEventEditor, componentInput } from "./MaintenanceForms";

const number = (n: number) => n.toLocaleString("es-ES", { maximumFractionDigits: 1 });
const money = (n: number) => (n / 100).toLocaleString("es-ES", { style: "currency", currency: "EUR" });
const day = (value: string) => new Date(`${value}T12:00:00Z`).toLocaleDateString("es-ES", { timeZone: "Europe/Madrid" });
const statusLabels = { ok: "Al día", soon: "Próximo mantenimiento", due: "Mantenimiento pendiente", unconfigured: "Sin avisos configurados", retired: "Retirado" };
const kindLabels = { service: "Revisión", replacement: "Sustitución", note: "Anotación" };
function UsageNotes({ usage }: { usage: ComponentUsage }) {
  return <>{usage.estimatedRides > 0 && <p className="maintenance-help">Incluye distancia estimada en {usage.estimatedRides} salidas.</p>}{usage.missingDistanceRides > 0 && <p className="maintenance-help">{usage.missingDistanceRides} salidas sin distancia: el kilometraje está incompleto.</p>}{usage.missingDurationRides > 0 && <p className="maintenance-help">{usage.missingDurationRides} salidas sin duración: las horas están incompletas.</p>}</>;
}
export function MaintenanceComponentCard({ component: c, busy, onEdit, onEvent, onRetire, onDelete }: { component: BikeComponent; busy: boolean; onEdit: () => void; onEvent: (event?: MaintenanceEvent) => void; onRetire: () => void; onDelete: (event: MaintenanceEvent) => void }) {
  const limits = [c.intervalKm !== null ? { label: "km", used: c.sinceService.km, limit: c.intervalKm } : null, c.intervalHours !== null ? { label: "h", used: c.sinceService.hours, limit: c.intervalHours } : null, c.intervalDays !== null ? { label: "días", used: c.elapsedDays, limit: c.intervalDays } : null].filter(v => v !== null);
  return <article className={`maintenance-card maintenance-card--${c.status}`}>
    <header className="maintenance-card-heading"><div><p className="eyebrow">{c.category}</p><h2>{c.name}</h2>{c.model && <p>{c.model}</p>}</div><span className={`maintenance-status maintenance-status--${c.status}`}>{statusLabels[c.status]}</span></header>
    <dl className="maintenance-usage"><div><dt>Uso de la pieza actual</dt><dd>{number(c.usage.km)} km <span>· {number(c.usage.hours)} h</span></dd></div><div><dt>Desde la última revisión</dt><dd>{number(c.sinceService.km)} km <span>· {number(c.sinceService.hours)} h</span></dd></div></dl>
    <p className="maintenance-help">{c.events.some(e => e.kind !== "note") ? "Última revisión / sustitución" : "Inicio del seguimiento"}: {day(c.serviceOn)} · {c.elapsedDays} días{c.retiredOn ? ` · Retirado el ${day(c.retiredOn)}` : ""}</p>
    <div className="maintenance-limits">{limits.map(limit => <div key={limit.label}><div className="maintenance-limit-label"><span>{number(limit.used)} / {number(limit.limit)} {limit.label}</span><strong>{limit.used >= limit.limit ? `Excedido en ${number(limit.used - limit.limit)} ${limit.label}` : `Quedan ${number(limit.limit - limit.used)} ${limit.label}`}</strong></div><progress aria-label={`Intervalo de ${c.name} en ${limit.label}`} value={Math.min(limit.used, limit.limit)} max={limit.limit} /></div>)}</div>
    <UsageNotes usage={c.usage} />
    {c.notes && <p className="maintenance-notes">{c.notes}</p>}
    <div className="bike-actions"><button className="button" disabled={busy} onClick={() => onEvent()}>Registrar mantenimiento</button><button className="back-button" disabled={busy} onClick={onEdit}>Editar componente</button><button className="back-button" disabled={busy} onClick={onRetire}>{c.retired ? "Restaurar componente" : "Retirar componente"}</button></div>
    <details className="maintenance-history"><summary>Historial · {c.events.length} registros · {money(c.totalCostCents)}</summary>{!c.events.length && <p className="maintenance-help">Todavía no hay trabajos registrados para esta pieza.</p>}<ol>{c.events.map(event => <li key={event.id}><div><span className="maintenance-help">{day(event.performedOn)} · {kindLabels[event.kind]}</span><h3>{event.description}</h3>{event.notes && <p className="maintenance-notes">{event.notes}</p>}</div><strong>{money(event.costCents)}</strong><div className="bike-actions"><button className="back-button" disabled={busy} onClick={() => onEvent(event)} aria-label={`Editar ${event.description}`}>Editar</button><button className="back-button" disabled={busy} onClick={() => onDelete(event)} aria-label={`Eliminar ${event.description}`}>Eliminar</button></div></li>)}</ol></details>
  </article>;
}
export function MaintenancePanel({ bike, onBack }: { bike: BikeWithTotals; onBack: () => void }) {
  const [data, setData] = useState<MaintenanceResponse | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const [editing, setEditing] = useState<BikeComponent | null | undefined>(undefined);
  const [eventEditor, setEventEditor] = useState<{ component: BikeComponent; event?: MaintenanceEvent } | null>(null);
  const [deleting, setDeleting] = useState<{ component: BikeComponent; event: MaintenanceEvent } | null>(null);
  const [showRetired, setShowRetired] = useState(false);
  const [filter, setFilter] = useState("all");
  const editorRef = useRef<HTMLDivElement>(null);
  const root = `/api/bikes/${bike.id}/maintenance`;
  useEffect(() => {
    let cancelled = false; setError("");
    api<MaintenanceResponse>(root).then(value => { if (!cancelled) setData(value); }).catch(() => { if (!cancelled) setError("No se ha podido cargar el mantenimiento. Puedes reintentarlo."); });
    return () => { cancelled = true; };
  }, [root, retry]);
  useEffect(() => { if (editing !== undefined || eventEditor || deleting) editorRef.current?.scrollIntoView({ behavior: "auto", block: "start" }); }, [editing, eventEditor, deleting]);
  async function change(action: () => Promise<unknown>, success: string) {
    setBusy(true); setError(""); setMessage("");
    try {
      await action(); setEditing(undefined); setEventEditor(null); setDeleting(null); setMessage(success);
      try { setData(await api<MaintenanceResponse>(root)); }
      catch { setError("El cambio está guardado, pero no se ha podido actualizar la lista. Pulsa Reintentar."); }
    } catch (e) {
      setError(e instanceof ApiError && e.status === 400 ? "Revisa los datos: las fechas deben ser válidas, no futuras y posteriores al inicio del seguimiento; los importes y el uso no pueden ser negativos." : "No se ha podido guardar el cambio. Tus datos del formulario se conservan; vuelve a intentarlo.");
    } finally { setBusy(false); }
  }
  function openComponent(component: BikeComponent | null) { setEditing(component); setEventEditor(null); setDeleting(null); setMessage(""); }
  const active = data?.components.filter(c => !c.retired) ?? [];
  const shown = data?.components.filter(c => (showRetired || !c.retired) && (filter === "all" || c.status === "due" || c.status === "soon")) ?? [];
  return <section className="maintenance-page">
    <button className="back-button" onClick={onBack} disabled={busy}>← Todas las bicis</button>
    <header className="page-heading page-heading--inline"><div><p className="eyebrow">{bike.name} · Taller</p><h1>Mantenimiento</h1><p>Cada pieza, su uso y su historial.</p></div><button className="button" disabled={busy || !data} onClick={() => openComponent(null)}>Añadir componente</button></header>
    {error && <div role="alert" className="notice notice--error">{error} <button className="back-button" disabled={busy} onClick={() => setRetry(n => n + 1)}>Reintentar</button></div>}
    {message && <p role="status" className="bike-status">{message}</p>}
    {!data && !error && <p role="status">Cargando mantenimiento…</p>}
    {data && <>
      <div className="maintenance-summary"><div><span>Componentes activos</span><strong>{active.length}</strong></div><div><span>Pendientes</span><strong>{active.filter(c => c.status === "due").length}</strong></div><div><span>Próximos</span><strong>{active.filter(c => c.status === "soon").length}</strong></div><div><span>Gasto registrado · todo el historial</span><strong>{money(data.totalCostCents)}</strong></div></div>
      <p className="maintenance-help">Los avisos se muestran aquí y se actualizan con las rutas asignadas a esta bici. Retirar una pieza conserva su historial y detiene el recuento; restaurarla vuelve a incluir las rutas desde su inicio.</p>
      <div ref={editorRef} className="maintenance-editor-anchor">
        {editing !== undefined && <ComponentEditor key={editing?.id ?? "new"} component={editing} busy={busy} onCancel={() => setEditing(undefined)} onSave={input => void change(() => api(`${root}/components${editing ? `/${editing.id}` : ""}`, { method: editing ? "PUT" : "POST", body: JSON.stringify(input) }), "Componente guardado.")} />}
        {eventEditor && <MaintenanceEventEditor key={`${eventEditor.component.id}-${eventEditor.event?.id ?? 'new'}`} component={eventEditor.component} event={eventEditor.event} busy={busy} onCancel={() => setEventEditor(null)} onSave={input => void change(() => api(`${root}/components/${eventEditor.component.id}/events${eventEditor.event ? `/${eventEditor.event.id}` : ""}`, { method: eventEditor.event ? "PUT" : "POST", body: JSON.stringify(input) }), "Registro guardado. Contadores actualizados.")} />}
        {deleting && <div className="maintenance-editor" role="alert"><h2>Eliminar «{deleting.event.description}»</h2><p>Se eliminará este registro de {deleting.component.name} y se recalcularán el gasto y los avisos.</p><div className="bike-actions"><button className="button" disabled={busy} onClick={() => void change(() => api(`${root}/components/${deleting.component.id}/events/${deleting.event.id}`, { method: "DELETE" }), "Registro eliminado.")}>Eliminar registro</button><button className="back-button" disabled={busy} onClick={() => setDeleting(null)}>Cancelar</button></div></div>}
      </div>
      {data.components.length > 0 && <div className="maintenance-toolbar"><label>Mostrar<select value={filter} onChange={e => setFilter(e.target.value)}><option value="all">Todos los componentes</option><option value="attention">Pendientes y próximos</option></select></label><label className="bike-archive-toggle"><input type="checkbox" checked={showRetired} onChange={e => setShowRetired(e.target.checked)} /> Incluir retirados</label></div>}
      <div className="maintenance-grid">{shown.map(c => <MaintenanceComponentCard key={c.id} component={c} busy={busy} onEdit={() => openComponent(c)} onEvent={event => { setEventEditor({ component: c, event }); setEditing(undefined); setDeleting(null); }} onRetire={() => void change(() => api(`${root}/components/${c.id}`, { method: "PUT", body: JSON.stringify({ ...componentInput(c), retired: !c.retired }) }), c.retired ? "Componente restaurado." : "Componente retirado. Su historial se conserva.")} onDelete={event => { setDeleting({ component: c, event }); setEditing(undefined); setEventEditor(null); }} />)}</div>
      {!shown.length && <div className="bike-empty"><h2>{data.components.length ? "No hay componentes con este filtro" : "Empieza por las piezas de tu bici"}</h2><p>{data.components.length ? "Cambia el filtro o incluye los componentes retirados." : "Añade cadena, frenos, neumáticos, suspensiones o cualquier otra pieza. Cada una tendrá sus propios intervalos y registros."}</p>{!data.components.length && <button className="button" disabled={busy} onClick={() => openComponent(null)}>Añadir mi primer componente</button>}</div>}
    </>}
  </section>;
}
