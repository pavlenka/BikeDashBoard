import { useState } from "react";
import type { BikeReference } from "../../shared/contracts";
import { api } from "../lib/api";
import { BikeOptions } from "./BikeSelect";

export function ActivityBike({ activityId, current, bikes, merged, onSaved }: { activityId: string; current?: BikeReference | null; bikes: BikeReference[]; merged: boolean; onSaved: () => Promise<void> }) {
  const [choice, setChoice] = useState(current?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  async function save() {
    setBusy(true); setError(""); setSaved(false);
    try { await api("/api/activity-bikes", { method: "PUT", body: JSON.stringify({ activityIds: [activityId], bikeId: choice || null }) }); await onSaved(); setSaved(true); }
    catch { setError("No se ha podido guardar la bicicleta. Inténtalo de nuevo."); }
    finally { setBusy(false); }
  }
  return <section className="activity-bike" aria-label="Bicicleta de la salida"><label>Bicicleta<select value={choice} disabled={busy} onChange={event => { setChoice(event.target.value); setSaved(false); }}><BikeOptions bikes={bikes} current={current} /></select></label><button className="button" disabled={busy || choice === (current?.id ?? "")} onClick={() => void save()}>{busy ? "Guardando…" : "Guardar bici"}</button>{merged && <p>El cambio también se aplica a los tramos originales, incluso al deshacer la unión.</p>}{!bikes.some(bike => !bike.archived) && <p>Añade una bicicleta desde la sección Bicis.</p>}{error && <p role="alert">{error}</p>}{saved && <span role="status">Bicicleta guardada.</span>}</section>;
}
