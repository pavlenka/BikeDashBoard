import { metricTone } from "../lib/metricTheme";
import { VisibleMetric } from "./VisibleMetric";
import { useCallback, useEffect, useState } from "react";
import type { CalibrationCandidate, CalibrationFeedback, CoachAssessment, CoachCalibration, GuidedCalibrationRun } from "../../shared/contracts";
import { guidedMatches } from "../../shared/guidedCalibration";
import { ApiError, api } from "../lib/api";
import { GUIDED_STORAGE_KEY, GuidedCalibrationTimer } from "./GuidedCalibrationTimer";

const statusLabel = { eligible: "Sirve como referencia inicial", partial: "Datos incompletos", unsuitable: "No sirve como referencia" };
const date = (value: string) => new Date(value).toLocaleDateString("es-ES", { day: "numeric", month: "short", year: "numeric" });
const minutes = (value: number) => `${Math.round(value / 60)} min`;
const percent = (value: number) => `${Math.round(value * 100)} %`;
const emptyFeedback = (): CalibrationFeedback => ({ perceivedEffort: null, discomfort: "unknown", recoveredAfterMinutes: null, movementComfort: { squat: "unknown", hinge: "unknown", push: "unknown", pull: "unknown" }, notes: "" });
function errorMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === "calibration_activity_not_eligible") return "La salida ya no cumple los criterios. Actualiza el análisis o elige otra.";
    if (error.code === "calibration_activity_not_matching") return "La salida no coincide con el horario de la prueba. Revisa la asociación.";
    if (error.code === "guided_test_not_confirmed") return "Completa y confirma la prueba antes de guardar.";
    if (error.code === "calibration_activity_not_recent") return "Elige una salida de las últimas ocho semanas.";
  }
  return "No se ha podido completar la operación. Tus datos siguen guardados; vuelve a intentarlo.";
}

function Evidence({ candidate }: { candidate: CalibrationCandidate }) {
  const block = candidate.block;
  return <article className={`calibration-evidence calibration-evidence--${candidate.status}`}>
    <header><span className="eyebrow">{date(candidate.startAt)}</span><strong>{statusLabel[candidate.status]}</strong></header>
    <h3>{candidate.title}</h3>
    <ul>{candidate.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
    <dl className="calibration-stats"><div><dt>Actividad</dt><dd>{minutes(candidate.durationS)}</dd></div><div><dt>Transcurrido</dt><dd>{minutes(candidate.elapsedS)}</dd></div><VisibleMetric metric="movingTime" value={candidate.movingS === null ? "Sin dato" : minutes(candidate.movingS)}><div data-tone={metricTone("time")}><dt>En movimiento</dt><dd>{candidate.movingS === null ? "Sin dato" : minutes(candidate.movingS)}</dd></div></VisibleMetric><div><dt>Cobertura de pulso</dt><dd>{percent(candidate.heartRateCoverage)}</dd></div></dl>
    {block && <div className="calibration-block"><p className="eyebrow">Bloque elegido · minutos {Math.round(block.offsetS / 60)}–{Math.round((block.offsetS + block.durationS) / 60)} desde el inicio</p><dl className="calibration-stats"><VisibleMetric metric="heartRate" value={Math.round(block.averageHeartRateBpm)}><div data-tone={metricTone("heart")}><dt>Pulso medio</dt><dd>{Math.round(block.averageHeartRateBpm)} <small>ppm</small></dd></div></VisibleMetric><div><dt>Movimiento</dt><dd>{percent(block.movingFraction)}</dd></div><div><dt>Variación de pulso</dt><dd>{Math.round(block.heartRateSpreadBpm)} <small>ppm</small></dd></div><VisibleMetric metric="elevation" value={block.elevationChangeM}><div><dt>Desnivel neto</dt><dd>{block.elevationChangeM === null ? "Sin dato" : `${Math.round(block.elevationChangeM)} m`}</dd></div></VisibleMetric>{block.averagePowerW !== null && <VisibleMetric metric="power" value={Math.round(block.averagePowerW)}><div><dt>Potencia media</dt><dd>{Math.round(block.averagePowerW)} W</dd></div></VisibleMetric>}{block.averageCadenceRpm !== null && <VisibleMetric metric="cadence" value={Math.round(block.averageCadenceRpm)}><div><dt>Cadencia media</dt><dd>{Math.round(block.averageCadenceRpm)} rpm</dd></div></VisibleMetric>}</dl>
      {block.zones.length > 0 ? <div className="calibration-zones" aria-label="Tiempo por zona en el bloque">{block.zones.map((zone) => <span key={zone.zone}>Z{zone.zone}<strong>{Math.round(zone.seconds / 60 * 10) / 10} min</strong></span>)}</div> : <p className="calibration-note">Zonas sin configurar: usamos el pulso en ppm, sin inventar umbrales.</p>}
      <p className="calibration-note">La variación compara los percentiles 90 y 10. El pulso fuera de las zonas configuradas no se asigna a una zona. Estos datos describen el tramo, no tu esfuerzo percibido.</p>
    </div>}
  </article>;
}

export function CalibrationPanel({ calibration, assessment, onSaved }: { calibration: CoachCalibration | null; assessment: CoachAssessment | null; onSaved: () => void }) {
  const [mode, setMode] = useState<"routes" | "guided">("routes");
  const [candidates, setCandidates] = useState<CalibrationCandidate[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<CalibrationFeedback>(emptyFeedback);
  const [run, setRun] = useState<GuidedCalibrationRun | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [association, setAssociation] = useState("");
  const [savedNotice, setSavedNotice] = useState("");
  const completedRun = useCallback((value: GuidedCalibrationRun | null) => { setRun(value); setConfirmed(false); setAssociation(""); }, []);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setError("");
    try {
      const values = await api<CalibrationCandidate[]>("/api/coach/calibration/candidates", { signal });
      if (signal?.aborted) return;
      setCandidates(values); setSelectedId((current) => values.some((v) => v.activityId === current) ? current : values[0]?.activityId ?? "");
    } catch (e) { if (!signal?.aborted) setError(errorMessage(e)); }
    finally { if (!signal?.aborted) setLoading(false); }
  }, []);
  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort(); }, [load]);
  const selected = candidates.find((v) => v.activityId === selectedId);
  const matches = run ? guidedMatches(candidates, run) : [];
  const associated = matches.find((v) => v.activityId === association);

  async function reanalyze() {
    if (!selectedId) return;
    setLoading(true); setError("");
    try {
      const report = await api<CalibrationCandidate>("/api/coach/calibration/analyze", { method: "POST", body: JSON.stringify({ activityId: selectedId }) });
      setCandidates((values) => values.map((v) => v.activityId === report.activityId ? report : v));
    } catch (e) { setError(errorMessage(e)); }
    finally { setLoading(false); }
  }
  async function save() {
    setSaving(true); setError(""); setSavedNotice("");
    try {
      await api<CoachCalibration>("/api/coach/calibration", { method: "POST", body: JSON.stringify({
        source: mode === "routes" ? "activity" : associated ? "guided" : "manual",
        activityId: mode === "routes" ? selectedId : associated?.activityId ?? null,
        feedback, guidedRun: mode === "guided" && run ? { ...run, completed: confirmed } : null,
      }) });
      if (mode === "guided") { try { localStorage.removeItem(GUIDED_STORAGE_KEY); } catch { /* No persistent timer is available. */ } setRun(null); setMode("routes"); }
      setSavedNotice("Referencia guardada. El primer ciclo de bici será conversacional, sin tempo."); onSaved();
    } catch (e) { setError(errorMessage(e)); }
    finally { setSaving(false); }
  }
  const ready = mode === "routes" ? selected?.status === "eligible" : Boolean(run && confirmed && (association === "manual" || associated));

  return <section className="coach-sheet coach-calibration"><header><div><p className="eyebrow">03 · Tu referencia inicial</p><h2>Empieza por lo que ya has pedaleado</h2></div><span>{calibration?.needsReview ? "Revisión pendiente" : calibration || assessment ? "Registrada" : "Pendiente"}</span></header>
    <p>Buscamos una salida con datos suficientes para empezar. La prueba guiada queda como alternativa si tu historial no sirve. Tus zonas de pulso no cambian.</p>
    {calibration && <div className={`calibration-saved ${calibration.needsReview ? "calibration-saved--review" : ""}`}><strong>{calibration.needsReview ? "Revisa tu referencia" : `Referencia guardada · ${date(calibration.createdAt)}`}</strong><p>{calibration.reviewReason ?? (calibration.source === "activity" ? `Salida del ${date(calibration.evidence!.startAt)} · ${calibration.evidence!.title}` : calibration.source === "manual" ? "Prueba guiada confirmada por ti, sin datos de sensores asociados." : "Prueba guiada con salida asociada.")}</p>{calibration.safetyFlag && <p>Has indicado molestias. Revisa esa situación antes de generar un plan.</p>}</div>}
    {!calibration && assessment && <p className="calibration-note">Tu evaluación manual anterior sigue siendo válida. Puedes conservarla o guardar una nueva referencia.</p>}
    <div className="calibration-options" role="group" aria-label="Método de calibración"><button type="button" aria-pressed={mode === "routes"} onClick={() => { setMode("routes"); setError(""); }}><span>01</span><strong>Usar una salida registrada</strong><small>Recomendación basada en tus últimas ocho semanas</small></button><button type="button" aria-pressed={mode === "guided"} onClick={() => { setMode("guided"); setError(""); }}><span>02</span><strong>Hacer una prueba guiada</strong><small>30 minutos · graba con tu reloj</small></button></div>
    {error && <p className="notice notice--error" role="alert">{error}</p>}
    {savedNotice && <p className="calibration-saved" role="status">{savedNotice}</p>}
    {mode === "routes" ? <div aria-busy={loading}>
      <div className="calibration-route-picker"><label><span>Salida de referencia</span><select value={selectedId} disabled={loading || saving || !candidates.length} onChange={(event) => { setSelectedId(event.target.value); setFeedback(emptyFeedback()); setSavedNotice(""); }}><option value="" disabled>{loading ? "Revisando tus salidas…" : "Sin salidas recientes"}</option>{candidates.map((candidate, index) => <option key={candidate.activityId} value={candidate.activityId}>{index === 0 && candidate.status === "eligible" ? "Recomendada · " : ""}{date(candidate.startAt)} · {candidate.title}</option>)}</select></label><button type="button" className="button button--quiet" disabled={loading || saving} onClick={() => void load()}>{loading ? "Analizando…" : "Actualizar salidas"}</button></div>
      {selected && <><Evidence candidate={selected} /><button type="button" className="button button--quiet" disabled={loading || saving} onClick={reanalyze}>Volver a analizar esta salida</button></>}
      {!loading && !candidates.length && <p className="calibration-empty">No hay salidas en las últimas ocho semanas. Importa una salida o elige la prueba guiada.</p>}
      {selected && selected.status !== "eligible" && <p className="calibration-note">Puedes elegir otra salida o hacer la prueba guiada. Esta ruta no se guardará como una referencia suficiente.</p>}
    </div> : <><GuidedCalibrationTimer onComplete={completedRun} />{run && <div className="calibration-association"><label className="calibration-check"><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />Confirmo que he completado las tres fases con la bici.</label><label><span>Asociar la salida grabada</span><select value={association} disabled={loading || saving} onChange={(event) => setAssociation(event.target.value)}><option value="">Confirma una opción</option>{matches.map((candidate, i) => <option key={candidate.activityId} value={candidate.activityId}>{i === 0 ? "Mayor coincidencia · " : ""}{date(candidate.startAt)} · {candidate.title}</option>)}<option value="manual">Guardar valoración manual, sin sensores asociados</option></select></label><p className="calibration-note">{matches.length ? "Estas salidas coinciden con al menos el 80 % del horario. Confirma cuál corresponde a tu prueba." : "La salida aún no aparece. Puedes esperar a la importación y actualizar, o guardar una valoración manual."}</p><button type="button" className="button button--quiet" disabled={loading} onClick={() => void load()}>Buscar la salida importada</button>{associated && <Evidence candidate={associated} />}</div>}</>}
    {(mode === "routes" && selected?.status === "eligible" || mode === "guided" && run) && <div className="calibration-feedback"><h3>Lo que los sensores no pueden contar</h3><p>Valora la salida completa. Si no recuerdas una sensación, déjala como desconocida.</p><div className="coach-form-grid">
      <label><span>Esfuerzo percibido · de 1 a 10</span><select value={feedback.perceivedEffort ?? ""} onChange={(event) => setFeedback({ ...feedback, perceivedEffort: event.target.value ? Number(event.target.value) : null })}><option value="">No lo recuerdo</option>{Array.from({ length: 10 }, (_, i) => <option value={i + 1} key={i}>{i + 1}{i === 0 ? " · muy fácil" : i === 5 ? " · moderado y controlado" : i === 9 ? " · máximo" : ""}</option>)}</select></label>
      <label><span>¿Hubo dolor, mareo u otras molestias?</span><select value={feedback.discomfort} onChange={(event) => setFeedback({ ...feedback, discomfort: event.target.value as CalibrationFeedback["discomfort"] })}><option value="unknown">No lo recuerdo</option><option value="none">No</option><option value="yes">Sí</option></select></label>
      <label><span>Minutos hasta sentirte recuperado</span><input type="number" min="0" max="10080" placeholder="No lo recuerdo" value={feedback.recoveredAfterMinutes ?? ""} onChange={(event) => setFeedback({ ...feedback, recoveredAfterMinutes: event.target.value === "" ? null : Number(event.target.value) })} /></label>
    </div><details className="calibration-mobility"><summary>Movilidad para fuerza · valoración separada</summary><p>La ruta no evalúa estos movimientos. Indica únicamente lo que sabes de tus sensaciones actuales.</p><div className="movement-grid">{([["squat", "Sentadilla"], ["hinge", "Bisagra"], ["push", "Empuje"], ["pull", "Tracción"]] as const).map(([key, label]) => <label key={key}><span>{label}</span><select value={feedback.movementComfort[key]} onChange={(event) => setFeedback({ ...feedback, movementComfort: { ...feedback.movementComfort, [key]: event.target.value as CalibrationFeedback["movementComfort"][typeof key] } })}><option value="unknown">Sin valorar</option><option value="comfortable">Cómodo</option><option value="limited">Limitado</option><option value="painful">Con dolor</option></select></label>)}</div></details>
      <label><span>Contexto de la salida, opcional</span><textarea maxLength={2000} value={feedback.notes} placeholder="Por ejemplo: viento en contra bajando al mar…" onChange={(event) => setFeedback({ ...feedback, notes: event.target.value })} /></label>
      <footer><button type="button" className="button button--primary" disabled={!ready || saving || loading} onClick={save}>{saving ? "Comprobando y guardando…" : "Guardar referencia inicial"}</button><p className="calibration-note">El servidor vuelve a comprobar los datos. Guardar esta referencia no modifica un plan que ya hayas aprobado.</p></footer>
    </div>}
  </section>;
}
