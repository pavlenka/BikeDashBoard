import { AppIcon } from "./AppIcon";
import { metricTone } from "../lib/metricTheme";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ActivityMergeCandidates, ActivityMergePart, ActivityMergePreview } from "../../shared/contracts";
import { splitSegments } from "../../shared/segments";
import { api, ApiError } from "../lib/api";
import { formatDistance, formatDuration, formatElevation } from "../lib/format";
import { RouteMap } from "./RouteMap";

const errors: Record<string, string> = {
  merge_overlapping: "Estos tramos se solapan en el tiempo. Selecciona grabaciones consecutivas.",
  merge_different_days: "Selecciona actividades que empiecen el mismo día.",
  merge_different_types: "No se pueden unir salidas de interior y exterior.",
  already_merged: "Una de las rutas ya está unida. Deshaz esa unión antes de cambiar sus tramos.",
  activity_not_found: "Una de las rutas ya no está disponible. Cierra esta ventana y vuelve a intentarlo.",
  route_too_large: "La selección supera el límite de 250.000 puntos GPS.",
  merge_preview_changed: "Los datos han cambiado durante la selección. Revisa la nueva vista previa antes de unir.",
};
export function mergeError(error: unknown) {
  return error instanceof ApiError ? errors[error.code] ?? "No se ha podido completar la operación. Inténtalo de nuevo." : "No se ha podido conectar. Inténtalo de nuevo.";
}

export function MergeActivityDialog({ activityId, onClose, onMerged }: { activityId: string; onClose: () => void; onMerged: (id: string) => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const savingRef = useRef(false);
  const [candidates, setCandidates] = useState<ActivityMergePart[]>([]);
  const [timezone, setTimezone] = useState("Europe/Madrid");
  const [selected, setSelected] = useState([activityId]);
  const [loading, setLoading] = useState(true);
  const [preview, setPreview] = useState<ActivityMergePreview | null>(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [committedId, setCommittedId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    dialog.current?.showModal();
    const controller = new AbortController();
    api<ActivityMergeCandidates>(`/api/activities/${activityId}/merge-candidates`, { signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) { setCandidates(result.activities); setTimezone(result.timezone); } }).catch((err) => { if (!controller.signal.aborted) setError(mergeError(err)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [activityId]);
  useEffect(() => {
    setPreview(null);
    if (selected.length < 2) { setChecking(false); return; }
    const controller = new AbortController();
    setChecking(true);
    api<ActivityMergePreview>("/api/activities/merge-preview", { method: "POST", body: JSON.stringify({ activityIds: selected }), signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setPreview(result); }).catch((err) => { if (!controller.signal.aborted) setError(mergeError(err)); })
      .finally(() => { if (!controller.signal.aborted) setChecking(false); });
    return () => controller.abort();
  }, [selected, retry]);
  const routes = useMemo(() => splitSegments(preview?.activity.route ?? []).map((points) => points.map((point) => [point.longitude, point.latitude] as [number, number])), [preview]);
  const time = (value: string) => new Intl.DateTimeFormat("es-ES", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(value));

  async function save() {
    if (savingRef.current || (!preview && !committedId)) return;
    savingRef.current = true; setSaving(true); setError("");
    let id = committedId;
    try {
      if (!id) {
        const result = await api<{ id: string }>("/api/activities/merge", { method: "POST", body: JSON.stringify({ activityIds: selected, revision: preview!.revision }) });
        id = result.id; setCommittedId(id);
      }
      await onMerged(id);
      onClose();
    } catch (err) {
      setError(id ? "La unión se ha guardado, pero no se ha podido abrir. Pulsa «Abrir ruta unida» para reintentarlo." : mergeError(err));
      if (err instanceof ApiError && err.code === "merge_preview_changed") { setPreview(null); setRetry((value) => value + 1); }
    } finally { savingRef.current = false; setSaving(false); }
  }

  return <dialog className="merge-dialog" ref={dialog} aria-labelledby="merge-title" onCancel={(event) => { event.preventDefault(); if (!saving) onClose(); }}>
    <header className="merge-dialog__header"><div><p className="eyebrow">Una salida, varios tramos</p><h2 id="merge-title">Unir rutas</h2></div><button className="button button--quiet" aria-label="Cerrar" disabled={saving} onClick={onClose}><AppIcon name="close" /></button></header>
    <p>Elige las grabaciones del mismo día. Sumarás sus tiempos grabados y podrás deshacer la unión.</p>
    {loading ? <p role="status">Buscando tramos…</p> : <fieldset className="merge-candidates" disabled={saving || Boolean(committedId)}><legend>Tramos de la salida</legend>
      {candidates.map((part) => <label key={part.id} className="merge-candidate">
        <input type="checkbox" checked={selected.includes(part.id)} disabled={part.id === activityId} onChange={(event) => { setError(""); setPreview(null); setSelected((ids) => event.target.checked ? [...ids, part.id] : ids.filter((id) => id !== part.id)); }} />
        <span><strong>{time(part.startAt)} – {time(part.endAt)}</strong><span>{part.title}{part.id === activityId ? " · Ruta actual" : ""}</span></span>
        <span className="merge-candidate__metrics">{formatDistance(part.distanceM)} · {formatDuration(part.durationS)}{!part.hasRoute && <small>Sin GPS</small>}</span>
      </label>)}
      {candidates.length < 2 && <p>No hay otros tramos disponibles de este tipo en el mismo día.</p>}
    </fieldset>}
    {checking && <p role="status">Calculando la ruta unida…</p>}
    {error && <p className="notice notice--error" role="alert">{error}</p>}
    {preview && <section className="merge-preview" aria-label="Vista previa de la unión">
      {routes.length > 0 && <div className="merge-preview__map"><RouteMap routes={routes} compact showRecenter summary={{ distanceM: preview.activity.distanceM.value, durationS: preview.activity.durationS.value }} /></div>}
      <dl className="merge-preview__totals"><div data-tone={metricTone("distance")}><dt>Distancia</dt><dd>{formatDistance(preview.activity.distanceM.value)}</dd></div><div><dt>Tiempo grabado</dt><dd>{formatDuration(preview.activity.durationS.value)}</dd></div><div data-tone={metricTone("elevation")}><dt>Desnivel</dt><dd>{formatElevation(preview.activity.elevationGainM.value)}</dd></div><div><dt>Pausas entre tramos</dt><dd>{formatDuration(preview.activity.merge!.gapDurationS)}</dd></div></dl>
      <p>Se guardará como una sola salida. Las pausas entre grabaciones no se suman al tiempo grabado.</p>
      {preview.activity.warnings.map((warning) => <p className="notice" key={warning}>{warning}</p>)}
    </section>}
    <footer className="merge-dialog__footer"><button className="button button--quiet" disabled={saving} onClick={onClose}>Cancelar</button><button className="button button--primary" disabled={saving || (!committedId && (!preview || checking))} onClick={() => void save()}>{saving ? "Guardando…" : committedId ? "Abrir ruta unida" : selected.length < 2 ? "Selecciona otro tramo" : `Unir ${selected.length} tramos`}</button></footer>
  </dialog>;
}
