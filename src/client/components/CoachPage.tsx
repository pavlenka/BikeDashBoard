import { AppIcon } from "./AppIcon";
import { formatDate, formatDistance, formatDuration } from "../lib/format";
import { metricTone } from "../lib/metricTheme";
import { MetricCard } from "./MetricCard";
import { Modal } from "./Modal";
import { useEffect, useMemo, useState } from "react";

import type {
  BodyMetricType,
  CoachBootstrap,
  CoachProfile,
  CoachingGoalKind,
  PlannedSession,
  TrainingPlan,
} from "../../shared/contracts";
import { CalibrationPanel } from "./CalibrationPanel";
import { ApiError, api } from "../lib/api";

const weekdays = [
  { value: 1, label: "L" }, { value: 2, label: "M" }, { value: 3, label: "X" },
  { value: 4, label: "J" }, { value: 5, label: "V" }, { value: 6, label: "S" }, { value: 0, label: "D" },
];

const goalLabels: Record<CoachingGoalKind, string> = {
  fat_loss: "Perder grasa",
  endurance: "Ganar fondo",
  performance: "Mejorar rendimiento",
  consistency: "Entrenar con constancia",
  custom: "Objetivo personal",
};

const metricLabels: Record<BodyMetricType, string> = {
  body_mass_kg: "Peso",
  vo2_max: "VO₂ máx.",
  resting_heart_rate_bpm: "Pulso en reposo",
  heart_rate_variability_ms: "HRV",
  sleep_hours: "Sueño",
};

const metricUnits: Record<BodyMetricType, string> = {
  body_mass_kg: "kg",
  vo2_max: "ml/kg/min",
  resting_heart_rate_bpm: "ppm",
  heart_rate_variability_ms: "ms",
  sleep_hours: "h",
};

function messageFor(error: unknown) {
  if (!(error instanceof ApiError)) return "No se pudo completar la acción.";
  const messages: Record<string, string> = {
    coach_onboarding_incomplete: "Completa primero tu punto de partida.",
    primary_goal_required: "Define un objetivo principal antes de generar el plan.",
    coach_assessment_required: "Usa una salida registrada o completa la prueba guiada antes de generar el plan.",
    coach_calibration_review_required: "La salida de referencia ha cambiado. Revisa la calibración antes de crear otra propuesta.",
    coach_initial_plan_must_be_easy: "Esta calibración inicial requiere un plan conversacional. Genera una nueva propuesta.",
    coach_safety_review_required: "Hay una señal de seguridad pendiente. No se generarán sesiones intensas hasta revisarla.",
    coach_recent_feedback_review_required: "Las sensaciones de los últimos siete días indican molestias o fatiga elevada. Revisa esas sensaciones antes de proponer un ciclo de progresión.",
    coach_preferences_progression_conflict: "Tu mínimo por salida o las 4–6 horas deseadas no encajan todavía con la progresión permitida por el historial. No he creado salidas más cortas: revisa disponibilidad o consolida el volumen actual antes de pedir otra propuesta.",
    coach_cycle_review_unavailable: "Completa el ciclo y sus sensaciones antes de cerrar la fase inicial. Si hay molestias o fatiga elevada, revisa primero la recuperación.",
    invalid_plan_weekly_capacity: "La propuesta supera tu disponibilidad o no respeta el número de salidas. Genera una propuesta con tus preferencias actuales.",
    invalid_plan_availability: "La propuesta ya no encaja con tu disponibilidad. Genera una nueva.",
  };
  return messages[error.code] ?? "Revisa los datos e inténtalo de nuevo.";
}

function toggleDay(days: number[], value: number) {
  return days.includes(value) ? days.filter((day) => day !== value) : [...days, value];
}

function DayPicker({ value, onChange, label }: { value: number[]; onChange: (days: number[]) => void; label: string }) {
  return <fieldset className="coach-day-picker"><legend>{label}</legend><div>{weekdays.map((day) => (
    <button type="button" key={day.value} className={value.includes(day.value) ? "active" : ""} onClick={() => onChange(toggleDay(value, day.value))} aria-pressed={value.includes(day.value)}>{day.label}</button>
  ))}</div></fieldset>;
}

function ProfileForm({ value, onSaved }: { value: CoachProfile; onSaved: () => void }) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  useEffect(() => setDraft(value), [value]);

  async function save() {
    setSaving(true); setStatus("");
    try {
      await api("/api/coach/profile", { method: "PUT", body: JSON.stringify({ ...draft, onboardingComplete: true }) });
      setStatus("Punto de partida guardado."); onSaved();
    } catch (error) { setStatus(messageFor(error)); } finally { setSaving(false); }
  }

  const preferences = draft.trainingPreferences ?? { ridesPerWeek: 2, weeklyCyclingMinMinutes: 180, weeklyCyclingMaxMinutes: Math.max(180, draft.weeklyMinutesAvailable - 60), minimumRideMinutes: 60, strengthSessionsPerWeek: 2, strengthSessionMinutes: 30, consolidationNote: "" };
  const preferenceField = (key: "ridesPerWeek" | "weeklyCyclingMinMinutes" | "weeklyCyclingMaxMinutes" | "minimumRideMinutes" | "strengthSessionsPerWeek" | "strengthSessionMinutes", label: string, min: number, max: number) => <label><span>{label}</span><input type="number" min={min} max={max} value={preferences[key]} onChange={event => setDraft({ ...draft, trainingPreferences: { ...preferences, [key]: Number(event.target.value) } })} /></label>;
  const requiredDays = draft.trainingPreferences ? preferences.ridesPerWeek + preferences.strengthSessionsPerWeek : 4;
  const safety = (key: keyof CoachProfile["safetyAnswers"], label: string) => <label className="coach-check"><input type="checkbox" checked={draft.safetyAnswers[key]} onChange={(event) => setDraft({ ...draft, safetyAnswers: { ...draft.safetyAnswers, [key]: event.target.checked } })} /><span>{label}</span></label>;

  return <section className="coach-sheet coach-profile-sheet">
    <header><div><p className="eyebrow">01 · Tu punto de partida</p><h2>Cuándo y con qué entrenas</h2></div><span>{draft.onboardingComplete ? "Completo" : "Pendiente"}</span></header>
    <div className="coach-form-grid">
      <label><span>Experiencia</span><select value={draft.experienceLevel} onChange={(event) => setDraft({ ...draft, experienceLevel: event.target.value as CoachProfile["experienceLevel"] })}><option value="beginner">Estoy empezando</option><option value="intermediate">Entreno con regularidad</option><option value="advanced">Entreno con estructura</option></select></label>
      {!draft.trainingPreferences && <label><span>Disponibilidad anterior · minutos totales</span><input type="number" min="120" max="1200" step="15" value={draft.weeklyMinutesAvailable} onChange={(event) => setDraft({ ...draft, weeklyMinutesAvailable: Number(event.target.value) })} /></label>}
      <label><span>FTP, si lo conoces</span><div className="unit-input"><input type="number" min="50" max="800" value={draft.ftpW ?? ""} onChange={(event) => setDraft({ ...draft, ftpW: event.target.value ? Number(event.target.value) : null })} /><small>W</small></div></label>
      <label><span>Material de fuerza</span><input value={draft.strengthEquipment.join(", ")} onChange={(event) => setDraft({ ...draft, strengthEquipment: event.target.value.split(",").map((item) => item.trim()).filter(Boolean) })} placeholder="Peso corporal, bandas, mancuernas" /></label>
    </div>
    <div className="coach-form-grid">
      {preferenceField("ridesPerWeek", "Salidas exteriores por semana", 2, 3)}
      {preferenceField("minimumRideMinutes", "Mínimo por salida · minutos", 20, 300)}
      {preferenceField("weeklyCyclingMinMinutes", "Tiempo semanal deseado · desde (min)", 40, 1200)}
      {preferenceField("weeklyCyclingMaxMinutes", "Tiempo semanal disponible · hasta (min)", 40, 1200)}
      {preferenceField("strengthSessionsPerWeek", "Sesiones de fuerza aparte · 0 para omitir", 0, 2)}
      {preferenceField("strengthSessionMinutes", "Minutos por sesión de fuerza", 15, 90)}
      <label><span>Próximos objetivos de consolidación</span><textarea value={preferences.consolidationNote} onChange={event => setDraft({ ...draft, trainingPreferences: { ...preferences, consolidationNote: event.target.value } })} /></label>
    </div>
    <div className="coach-days"><DayPicker label={`Días disponibles · al menos ${requiredDays}`} value={draft.availableDays} onChange={(availableDays) => setDraft({ ...draft, availableDays, preferredRideDays: draft.preferredRideDays.filter((day) => availableDays.includes(day)) })} /><DayPicker label="Días preferidos para salir" value={draft.preferredRideDays} onChange={(preferredRideDays) => setDraft({ ...draft, preferredRideDays: preferredRideDays.filter((day) => draft.availableDays.includes(day)) })} /></div>
    <label className="coach-check"><input type="checkbox" checked={draft.indoorTrainer} onChange={(event) => setDraft({ ...draft, indoorTrainer: event.target.checked })} /><span>Tengo rodillo o bicicleta estática</span></label>
    <label className="coach-check"><input type="checkbox" checked={draft.aiContextConsent} onChange={(event) => setDraft({ ...draft, aiContextConsent: event.target.checked })} /><span>Permito enviar al proveedor de IA mi perfil, resúmenes y datos deportivos detallados con GPS simplificado cuando use el chat o analice una salida</span></label>
    <div className="coach-form-grid coach-form-grid--text">
      <label><span>Limitaciones o molestias</span><textarea value={draft.limitations} onChange={(event) => setDraft({ ...draft, limitations: event.target.value })} placeholder="Rodilla, espalda, horarios…" /></label>
      <label><span>Condiciones o medicación relevantes</span><textarea value={draft.medicationsOrConditions} onChange={(event) => setDraft({ ...draft, medicationsOrConditions: event.target.value })} placeholder="Solo lo que deba tener en cuenta el entrenador" /></label>
    </div>
    <fieldset className="coach-safety"><legend>Confirma si ocurre alguna de estas situaciones</legend>{safety("chestPain", "Dolor torácico al hacer esfuerzo")}{safety("faintingOrDizziness", "Mareos fuertes o desmayos")}{safety("medicalRestriction", "Un profesional me ha indicado limitar el ejercicio")}{safety("currentInjury", "Tengo una lesión activa")}</fieldset>
    {Object.values(draft.safetyAnswers).some(Boolean) && <p className="notice notice--error">El entrenador conservará tus datos, pero no propondrá intensidad hasta que puedas revisar esta situación con un profesional.</p>}
    <footer><button className="button button--primary" disabled={saving || draft.availableDays.length < requiredDays} onClick={save}>{saving ? "Guardando…" : "Guardar punto de partida"}</button>{status && <p>{status}</p>}</footer>
  </section>;
}

function GoalForm({ onSaved }: { onSaved: () => void }) {
  const [kind, setKind] = useState<CoachingGoalKind>("endurance");
  const [priority, setPriority] = useState<"primary" | "supporting">("primary");
  const [target, setTarget] = useState("");
  const [date, setDate] = useState("");
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      await api("/api/coach/goals", { method: "POST", body: JSON.stringify({
        kind, priority, title: goalLabels[kind], targetValue: target ? Number(target) : null,
        targetUnit: target ? kind === "fat_loss" ? "kg" : kind === "endurance" ? "km" : null : null, targetDate: date || null, notes: "", active: true,
      }) });
      onSaved();
    } finally { setSaving(false); }
  }

  return <section className="coach-sheet coach-goal-sheet"><header><div><p className="eyebrow">02 · La dirección</p><h2>Objetivos personales</h2></div><span>Uno principal + apoyos</span></header><div className="coach-goal-line">
    <label><span>Prioridad</span><select value={priority} onChange={(event) => setPriority(event.target.value as "primary" | "supporting")}><option value="primary">Principal</option><option value="supporting">De apoyo</option></select></label>
    <label><span>Quiero</span><select value={kind} onChange={(event) => setKind(event.target.value as CoachingGoalKind)}>{Object.entries(goalLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
    <label><span>{kind === "fat_loss" ? "Peso objetivo, opcional" : kind === "endurance" ? "Distancia objetivo, opcional" : "Valor objetivo, opcional"}</span><div className="unit-input"><input type="number" min="0" step="0.1" value={target} onChange={(event) => setTarget(event.target.value)} />{(kind === "fat_loss" || kind === "endurance") && <small>{kind === "fat_loss" ? "kg" : "km"}</small>}</div></label>
    <label><span>Fecha, opcional</span><input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label>
    <button className="button button--dark" disabled={saving} onClick={save}>{saving ? "Guardando…" : "Añadir objetivo"}</button>
  </div></section>;
}

function PlanRoute({ plan, onSession }: { plan: TrainingPlan; onSession: (session: PlannedSession) => void }) {
  const weeks = useMemo(() => Array.from({ length: 4 }, (_, week) => plan.sessions.filter((session) => {
    const offset = (Date.parse(`${session.scheduledDate}T12:00:00`) - Date.parse(`${plan.startsOn}T12:00:00`)) / 86_400_000;
    return Math.floor(offset / 7) === week;
  })), [plan]);
  return <div className="training-route">{weeks.map((sessions, week) => <section key={week} className="training-week"><header><span>Semana {week + 1}</span><small>{week === 3 ? "Descarga" : `${Math.round(sessions.reduce((sum, session) => sum + session.durationS, 0) / 3_600 * 10) / 10} h`}</small></header><div className="training-week__line" />{sessions.map((session) => <button key={session.id} className={`training-node training-node--${session.status} ${session.highStress ? "training-node--hard" : ""}`} onClick={(event) => { event.currentTarget.focus(); onSession(session); }}><i aria-hidden="true" /><time>{new Date(`${session.scheduledDate}T12:00:00`).toLocaleDateString("es-ES", { weekday: "short", day: "numeric" })}</time><strong>{session.title}</strong><small>{Math.round(session.durationS / 60)} min · {session.rpeTarget ? `RPE ${session.rpeTarget}` : "descanso"}</small></button>)}</section>)}</div>;
}

function SessionPanel({ session, onClose, onSaved }: { session: PlannedSession; onClose: () => void; onSaved: () => void }) {
  const [effort, setEffort] = useState(session.rpeTarget ?? 5);
  const [fatigue, setFatigue] = useState(2);
  const [pain, setPain] = useState(false);
  const [painArea, setPainArea] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  async function checkIn(status: "completed" | "skipped") {
    setSaving(true);
    try {
      await api(`/api/coach/sessions/${session.id}`, { method: "PATCH", body: JSON.stringify({ status, checkIn: status === "completed" ? { perceivedEffort: effort, fatigue, pain, painArea, notes } : undefined }) });
      onSaved(); onClose();
    } finally { setSaving(false); }
  }
  return <Modal className="coach-session-backdrop" labelledBy="session-title" onDismiss={onClose}><section className="coach-session-panel"><button className="coach-session-close" onClick={onClose} aria-label="Cerrar"><AppIcon name="close" /></button><p className="eyebrow">{session.sport === "cycling" ? "Bicicleta" : "Fuerza"} · {session.scheduledDate}</p><h2 id="session-title">{session.title}</h2><p>{session.description}</p><dl><div data-tone={metricTone("time")}><dt>Duración</dt><dd>{Math.round(session.durationS / 60)} min</dd></div><div><dt>Intensidad</dt><dd>{session.rpeTarget ? `RPE ${session.rpeTarget}` : "—"}</dd></div><div><dt>Referencia</dt><dd>{session.heartRateZone ? `Zona ${session.heartRateZone}` : "Por sensaciones"}</dd></div></dl>{session.exercises.length > 0 && <ol className="exercise-list">{session.exercises.map((exercise) => <li key={exercise.name}><strong>{exercise.name}</strong><span>{exercise.sets} × {exercise.reps}</span><small>{exercise.notes}</small></li>)}</ol>}
    <div className="checkin-form"><h3>¿Cómo ha sentado?</h3><label><span>Esfuerzo</span><input type="range" min="1" max="10" value={effort} onChange={(event) => setEffort(Number(event.target.value))} /><b>{effort}/10</b></label><label><span>Fatiga</span><input type="range" min="1" max="5" value={fatigue} onChange={(event) => setFatigue(Number(event.target.value))} /><b>{fatigue}/5</b></label><label className="coach-check"><input type="checkbox" checked={pain} onChange={(event) => setPain(event.target.checked)} /><span>He notado dolor</span></label>{pain && <input value={painArea} onChange={(event) => setPainArea(event.target.value)} placeholder="Dónde y cuándo" />}<textarea value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Algo que deba recordar para la próxima semana" /><div><button className="button button--primary" disabled={saving} onClick={() => checkIn("completed")}>Guardar sesión</button><button className="button button--quiet" disabled={saving} onClick={() => checkIn("skipped")}>No la hice</button></div></div>
  </section></Modal>;
}

function MetricsPanel({ data, onSaved }: { data: CoachBootstrap; onSaved: () => void }) {
  const [type, setType] = useState<BodyMetricType>("body_mass_kg");
  const [value, setValue] = useState("");
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  async function save() {
    if (!value) return;
    await api("/api/coach/metrics", { method: "POST", body: JSON.stringify({ type, value: Number(value), observedAt: `${date}T12:00:00` }) });
    setValue(""); onSaved();
  }
  return <section className="coach-metrics"><header><div><p className="eyebrow">Señales de contexto</p><h2>Tendencias, no sentencias</h2></div><span>Salud + manual</span></header><div className="metric-ledger">{data.metrics.map((metric) => <MetricCard key={metric.type} label={metricLabels[metric.type]} metric="body" value={metric.current === null ? "—" : metric.current.toLocaleString("es-ES", { maximumFractionDigits: 1 })} unit={metricUnits[metric.type]} icon={metric.type.includes("heart") ? "heart" : "body"} context={<><span>{metric.confidence === "good" ? "Tendencia fiable" : metric.confidence === "low" ? "Pocos datos" : "Sin datos"}</span>{metric.change !== null && <span>{metric.change > 0 ? "+" : ""}{metric.change.toFixed(1)} desde el inicio</span>}</>} />)}</div><div className="metric-entry"><select value={type} onChange={(event) => setType(event.target.value as BodyMetricType)}>{Object.entries(metricLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select><div className="unit-input"><input type="number" step="0.1" value={value} onChange={(event) => setValue(event.target.value)} /><small>{metricUnits[type]}</small></div><input type="date" value={date} onChange={(event) => setDate(event.target.value)} /><button className="button button--dark" onClick={save}>Añadir lectura</button></div></section>;
}

function Conversation({ data, onSaved }: { data: CoachBootstrap; onSaved: () => void }) {
  const [content, setContent] = useState("");
  const [sending, setSending] = useState(false);
  async function send(event: React.FormEvent) {
    event.preventDefault(); if (!content.trim()) return;
    setSending(true);
    try { await api("/api/coach/messages", { method: "POST", body: JSON.stringify({ content }) }); setContent(""); onSaved(); } finally { setSending(false); }
  }
  return <aside className="coach-conversation"><header><div><span className={`coach-presence ${data.configured ? "online" : "local"}`} /> <strong>Entrenador</strong></div><small>{data.configured ? "Conversación con IA" : "Modo local"}</small></header><div className="coach-messages">{data.messages.length === 0 && <div className="coach-message coach-message--assistant"><p>Cuéntame cómo te están sentando los entrenamientos o qué te cuesta encajar. Antes de cambiar el plan, te enseñaré la propuesta.</p></div>}{data.messages.map((message) => <div key={message.id} className={`coach-message coach-message--${message.role}`}><p>{message.content}</p><time>{new Date(message.createdAt).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })}</time></div>)}</div><form onSubmit={send}><textarea value={content} onChange={(event) => setContent(event.target.value)} placeholder="Por ejemplo: esta semana voy muy cansado…" maxLength={4000} /><button disabled={sending} aria-label="Enviar mensaje"><AppIcon name="arrowRight" /></button></form>{!data.configured && <p className="coach-local-note">Modo local: activa el consentimiento en tu punto de partida y configura el modelo para recibir conversación personalizada.</p>}</aside>;
}

export function CoachPage({ onSelectActivity }: { onSelectActivity: (id: string) => void }) {
  const [data, setData] = useState<CoachBootstrap | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedSession, setSelectedSession] = useState<PlannedSession | null>(null);

  async function load() {
    try { setData(await api<CoachBootstrap>("/api/coach/bootstrap")); setError(""); }
    catch (nextError) { setError(messageFor(nextError)); }
    finally { setLoading(false); }
  }
  useEffect(() => { load(); }, []);

  async function generate() {
    setLoading(true); setError("");
    try { await api("/api/coach/plans/generate", { method: "POST", body: "{}" }); await load(); }
    catch (nextError) { setError(messageFor(nextError)); setLoading(false); }
  }
  async function resolve(action: "approve" | "reject") {
    if (!data?.pendingProposal) return;
    setLoading(true);
    try { await api(`/api/coach/proposals/${data.pendingProposal.id}/${action}`, { method: "POST", body: "{}" }); await load(); }
    catch (nextError) { setError(messageFor(nextError)); setLoading(false); }
  }

  if (loading && !data) return <div className="analysis-loading">Preparando al entrenador…</div>;
  if (!data) return <p className="notice notice--error">{error || "No se pudo cargar el entrenador."}</p>;
  const primaryGoal = data.goals.find((goal) => goal.active && goal.priority === "primary");
  const ready = data.readiness.ready;
  const displayedPlan = data.pendingProposal?.payload ?? data.activePlan;

  return <div className="coach-page">
    <header className="coach-hero"><div><p className="eyebrow">Entrenamiento que se adapta</p><h1>Tu siguiente<br /><em>tramo</em></h1><p>Datos para entender. Conversación para decidir. Un plan que solo cambia cuando tú lo apruebas.</p></div><div className="coach-baseline"><span>Base observada · 8 semanas</span><dl><div data-tone={metricTone("time")}><dt>Tiempo / semana</dt><dd>{Math.round(data.baseline.weeklyDurationS / 3_600 * 10) / 10} h</dd></div><div data-tone={metricTone("rides")}><dt>Salidas / semana</dt><dd>{data.baseline.ridesPerWeek}</dd></div><div><dt>Confianza</dt><dd>{data.baseline.dataConfidence === "good" ? "Buena" : data.baseline.dataConfidence === "low" ? "Inicial" : "Sin historial"}</dd></div></dl></div></header>
    {error && <p className="notice notice--error">{error}</p>}
    <section className="coach-sheet endurance-progress">
      <header><div><p className="eyebrow">Tu evolución · solo exterior</p><h2>{primaryGoal?.title ?? "Avanzar con tu historial"}</h2></div><strong>Récord: {formatDistance(data.endurance.recordDistanceM)}</strong></header>
      <p>Últimos 90 días: {formatDistance(data.endurance.recent.meanDistanceM)} de media · {data.endurance.recent.ridesOver45Km} salidas de al menos 45 km · {data.endurance.recent.ridesOver60Km} de al menos 60 km.</p>
      {data.profile.trainingPreferences && <p>{data.profile.trainingPreferences.ridesPerWeek} salidas por semana · mínimo {data.profile.trainingPreferences.minimumRideMinutes} min · {data.profile.trainingPreferences.weeklyCyclingMinMinutes / 60}–{data.profile.trainingPreferences.weeklyCyclingMaxMinutes / 60} h de bicicleta. {data.profile.trainingPreferences.consolidationNote} <small>Objetivos de consolidación, no sesiones prescritas.</small></p>}
      <div className="endurance-table-wrap"><table className="endurance-table"><thead><tr><th>Mes</th><th>Salidas</th><th>Media</th><th>Más larga del mes</th><th>Récord acumulado</th></tr></thead><tbody>{data.endurance.months.map(month => <tr key={month.period}><th>{new Date(`${month.period}-01T12:00:00Z`).toLocaleDateString("es-ES", { month: "long", year: "numeric", timeZone: "Europe/Madrid" })}{month.incomplete && <small>En curso</small>}</th><td>{month.rides}</td><td>{formatDistance(month.meanDistanceM)}</td><td><span className="endurance-bar" style={{ width: `${data.endurance.recordDistanceM && month.maxDistanceM ? month.maxDistanceM / data.endurance.recordDistanceM * 100 : 0}%` }} />{formatDistance(month.maxDistanceM)}</td><td>{formatDistance(month.recordDistanceM)}</td></tr>)}</tbody></table></div>
      <h3>Salidas más largas · últimos 90 días</h3>
      <div className="endurance-longest">{data.endurance.longest.map(ride => <button type="button" key={ride.id} onClick={() => onSelectActivity(ride.id)}><span>{formatDate(ride.startAt, "short")}</span><strong>{formatDistance(ride.distanceM)}</strong><span>{formatDuration(ride.durationS)} · Ver ruta <AppIcon name="arrowRight" size={16} /></span></button>)}</div>
      {!data.endurance.longest.length && <p>Aún no hay distancias exteriores registradas en este periodo.</p>}
      <p className="endurance-indoor">Interior en 90 días: {data.endurance.indoor.sessions} sesiones · {formatDuration(data.endurance.indoor.durationS)}. Cuenta como entrenamiento, separado de las distancias exteriores.</p>
    </section>
    {data.readiness.conservative && <section className="notice"><p>{data.initialCycle.reason}</p>{data.initialCycle.eligiblePlanId && <button className="button button--quiet" onClick={async () => { try { await api("/api/coach/initial-cycle/review", {method:"POST",body:"{}"}); await load(); } catch (e) {setError(messageFor(e));} }}>He revisado las sensaciones · finalizar fase inicial</button>}</section>}

    {!data.activePlan && !data.pendingProposal && <div className="coach-onboarding"><ProfileForm value={data.profile} onSaved={load} /><GoalForm onSaved={load} />{primaryGoal && <div className="active-goal-stamp"><span>Objetivo activo</span><strong>{primaryGoal.title}</strong><small>{primaryGoal.targetValue ? `${primaryGoal.targetValue} ${primaryGoal.targetUnit ?? ""}` : "La tendencia marcará el avance"}</small></div>}<CalibrationPanel calibration={data.calibration} assessment={data.assessment} onSaved={load} /><section className={`coach-ready ${ready ? "is-ready" : ""}`}><p className="eyebrow">04 · Propuesta</p><h2>{ready ? "Ya puedo construir tus cuatro semanas" : "Faltan datos para construir un plan seguro"}</h2><p>{ready ? "Usaré tu historial, la referencia inicial y el tiempo disponible. La propuesta no entrará en vigor hasta que la revises." : data.readiness.reasons.join(" ")}</p><button className="button button--primary" disabled={!ready || loading} onClick={generate}>{loading ? "Calculando…" : "Crear mi plan"}</button></section></div>}

    {displayedPlan && <div className="coach-workspace"><main><section className="coach-plan-head"><div><p className="eyebrow">{data.pendingProposal ? "Propuesta pendiente" : "Plan activo"}</p><h2>{displayedPlan.title}</h2><p>{displayedPlan.rationale}</p></div>{data.pendingProposal ? <div className="proposal-actions"><span>{data.pendingProposal.summary}</span><button className="button button--primary" onClick={() => resolve("approve")}>Aprobar cambios</button><button className="button button--quiet" onClick={() => resolve("reject")}>Descartar</button></div> : <button className="button button--quiet" onClick={generate}>Crear otro plan</button>}</section><PlanRoute plan={displayedPlan} onSession={setSelectedSession} /><MetricsPanel data={data} onSaved={load} /><details className="coach-settings-drawer"><summary>Revisar objetivo, disponibilidad o calibración</summary><div><ProfileForm value={data.profile} onSaved={load} /><GoalForm onSaved={load} /><CalibrationPanel calibration={data.calibration} assessment={data.assessment} onSaved={load} /></div></details>{data.nutritionUrl && <a className="nutrition-handoff" href={data.nutritionUrl} target="_blank" rel="noreferrer"><span>Nutrición · fase conectada después</span><strong>Abre NutriAgente para coordinar tu alimentación</strong><i><AppIcon name="arrowRight" /></i></a>}</main><Conversation data={data} onSaved={load} /></div>}
    {!displayedPlan && <Conversation data={data} onSaved={load} />}
    {selectedSession && <SessionPanel session={selectedSession} onClose={() => setSelectedSession(null)} onSaved={load} />}
  </div>;
}
