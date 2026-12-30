import { useState } from "react";
import type { BikeComponent, BikeComponentInput, MaintenanceEvent, MaintenanceEventInput } from "../../shared/contracts";
import { componentCatalog, maintenanceDay } from "../../shared/maintenance";

export function componentInput(c: BikeComponent): BikeComponentInput {
  const { name, category, model, startedOn, initialKm, initialHours, intervalKm, intervalHours, intervalDays, notes, retired } = c;
  return { name, category, model, startedOn, initialKm, initialHours, intervalKm, intervalHours, intervalDays, notes, retired };
}
export function ComponentEditor({ component, busy, onSave, onCancel }: { component: BikeComponent | null; busy: boolean; onSave: (input: BikeComponentInput) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState<BikeComponentInput>(component ? componentInput(component) : { name: "", category: "Transmisión", model: "", startedOn: maintenanceDay(), initialKm: 0, initialHours: 0, intervalKm: null, intervalHours: null, intervalDays: null, notes: "", retired: false });
  return <form className="maintenance-editor" onSubmit={event => { event.preventDefault(); onSave(draft); }}>
    <h2>{component ? "Editar componente" : "Añadir componente"}</h2>
    <fieldset disabled={busy}>
      {!component && <label>Elegir una pieza habitual<select defaultValue="" onChange={event => { const [category, name] = event.target.value.split("|"); if (name) setDraft({ ...draft, category, name }); }}><option value="">Personalizado · escribe el nombre abajo</option>{Object.entries(componentCatalog).map(([group, names]) => <optgroup key={group} label={group}>{names.map(name => <option key={name} value={`${group}|${name}`}>{name}</option>)}</optgroup>)}</select></label>}
      <div className="maintenance-fields">
        <label>Nombre<input autoFocus required maxLength={120} value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} placeholder="Ej. Pastillas delanteras" /></label>
        <label>Sistema<input required list="maintenance-categories" maxLength={120} value={draft.category} onChange={e => setDraft({ ...draft, category: e.target.value })} /><datalist id="maintenance-categories">{Object.keys(componentCatalog).map(c => <option key={c}>{c}</option>)}</datalist></label>
        <label>Marca / modelo<input maxLength={200} value={draft.model} onChange={e => setDraft({ ...draft, model: e.target.value })} /></label>
        <label>Inicio del seguimiento<input type="date" required min="1900-01-01" max={maintenanceDay()} value={draft.startedOn} onChange={e => setDraft({ ...draft, startedOn: e.target.value })} /></label>
        <label>Kilómetros anteriores<input type="number" required min="0" max="100000000" step="any" value={draft.initialKm} onChange={e => setDraft({ ...draft, initialKm: Number(e.target.value) })} /></label>
        <label>Horas anteriores<input type="number" required min="0" max="100000000" step="any" value={draft.initialHours} onChange={e => setDraft({ ...draft, initialHours: Number(e.target.value) })} /></label>
      </div>
      <p className="maintenance-help">Las rutas asignadas a esta bici se suman desde el inicio del día indicado (hora de Madrid). El uso anterior corresponde a lo acumulado antes de esa fecha y cuenta para el primer aviso.</p>
      <h3>Cuándo revisar esta pieza</h3>
      <p className="maintenance-help">Configura los intervalos según el fabricante y tu uso. El aviso aparece al alcanzar cualquiera de los límites; se marca como próximo desde el 80 %. Déjalos vacíos si no quieres avisos.</p>
      <div className="maintenance-fields">{([['intervalKm', 'Cada kilómetros', 'any'], ['intervalHours', 'Cada horas de uso', 'any'], ['intervalDays', 'Cada días', '1']] as const).map(([key, label, step]) => <label key={key}>{label}<input type="number" min={key === 'intervalDays' ? 1 : 0.001} max={key === 'intervalDays' ? 36500 : 10000000} step={step} placeholder="Sin límite" value={draft[key] ?? ""} onChange={e => setDraft({ ...draft, [key]: e.target.value === "" ? null : Number(e.target.value) })} /></label>)}</div>
      <label>Notas<textarea maxLength={4000} rows={3} value={draft.notes} onChange={e => setDraft({ ...draft, notes: e.target.value })} /></label>
      <div className="bike-actions"><button className="button" disabled={!draft.name.trim() || !draft.category.trim()}>{busy ? "Guardando…" : "Guardar componente"}</button><button type="button" className="back-button" onClick={onCancel}>Cancelar</button></div>
    </fieldset>
  </form>;
}
export function MaintenanceEventEditor({ component, event, busy, onSave, onCancel }: { component: BikeComponent; event?: MaintenanceEvent; busy: boolean; onSave: (input: MaintenanceEventInput) => void; onCancel: () => void }) {
  const [draft, setDraft] = useState<MaintenanceEventInput>(event ? { kind: event.kind, performedOn: event.performedOn, description: event.description, costCents: event.costCents, notes: event.notes } : { kind: "service", performedOn: component.retiredOn ?? maintenanceDay(), description: "", costCents: 0, notes: "" });
  const [cost, setCost] = useState(String(draft.costCents / 100));
  return <form className="maintenance-editor" onSubmit={e => { e.preventDefault(); onSave({ ...draft, costCents: Math.round(Number(cost) * 100) }); }}>
    <h2>{event ? "Editar registro" : "Registrar mantenimiento"} · {component.name}</h2>
    <fieldset disabled={busy}><div className="maintenance-fields">
      <label>Operación<select value={draft.kind} onChange={e => setDraft({ ...draft, kind: e.target.value as MaintenanceEventInput['kind'] })}><option value="service">Revisión / mantenimiento</option><option value="replacement">Sustitución de la pieza</option><option value="note">Anotación / gasto sin reinicio</option></select></label>
      <label>Fecha<input type="date" required min={component.startedOn} max={component.retiredOn ?? maintenanceDay()} value={draft.performedOn} onChange={e => setDraft({ ...draft, performedOn: e.target.value })} /></label>
      <label>Trabajo realizado<input autoFocus required maxLength={200} value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} placeholder="Ej. Cambio de cadena Shimano 11v" /></label>
      <label>Coste (€)<input type="number" required min="0" max="1000000" step="0.01" value={cost} onChange={e => setCost(e.target.value)} /></label>
    </div>
    <p className="maintenance-help">{draft.kind === "replacement" ? "Inicia el uso de la nueva pieza y reinicia los avisos. Se conserva todo el historial anterior." : draft.kind === "service" ? "Reinicia los avisos desde esta fecha. El uso total de la pieza se conserva." : "Guarda el trabajo y su coste sin reiniciar ningún contador."} Las rutas del día indicado cuentan después de la operación.</p>
    <label>Notas / taller / referencia<textarea rows={3} maxLength={4000} value={draft.notes} onChange={e => setDraft({ ...draft, notes: e.target.value })} /></label>
    <div className="bike-actions"><button className="button" disabled={!draft.description.trim()}>{busy ? "Guardando…" : "Guardar registro"}</button><button type="button" className="back-button" onClick={onCancel}>Cancelar</button></div></fieldset>
  </form>;
}
