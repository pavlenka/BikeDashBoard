import { useEffect, useRef, useState } from "react";
import type { GuidedCalibrationRun } from "../../shared/contracts";
import { finishTimer, GUIDED_DURATION_S, GUIDED_PHASES, pauseTimer, restoreTimer, timerElapsed, timerPhase, type GuidedTimerState } from "../../shared/guidedCalibration";

export const GUIDED_STORAGE_KEY = "bike-coach-guided-v1";
const readSaved = () => { try { return restoreTimer(localStorage.getItem(GUIDED_STORAGE_KEY), Date.now()); } catch { return null; } };
const clock = (seconds: number) => `${Math.floor(seconds / 60).toString().padStart(2, "0")}:${(seconds % 60).toString().padStart(2, "0")}`;

export function GuidedCalibrationTimer({ onComplete }: { onComplete: (run: GuidedCalibrationRun | null) => void }) {
  const [timer, setTimer] = useState<GuidedTimerState | null>(readSaved);
  const [now, setNow] = useState(Date.now);
  const [sound, setSound] = useState(true);
  const [wake, setWake] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const audio = useRef<AudioContext | null>(null);
  const lastPhase = useRef<number | null>(null);
  const elapsed = timer ? timerElapsed(timer, now) : 0;
  const phase = timerPhase(elapsed);
  const running = Boolean(timer && timer.resumedAt !== null && !timer.endedAt);
  const done = Boolean(timer?.endedAt);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    const id = window.setInterval(tick, 500);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(id); document.removeEventListener("visibilitychange", tick); };
  }, []);
  useEffect(() => {
    if (timer && !timer.endedAt && elapsed >= GUIDED_DURATION_S * 1_000) setTimer(finishTimer(timer, now));
  }, [elapsed, now, timer]);
  useEffect(() => {
    try { if (timer) localStorage.setItem(GUIDED_STORAGE_KEY, JSON.stringify(timer)); else localStorage.removeItem(GUIDED_STORAGE_KEY); setStorageError(false); }
    catch { setStorageError(true); }
  }, [timer]);
  useEffect(() => {
    onComplete(timer?.endedAt ? { startedAt: new Date(timer.startedAt).toISOString(), endedAt: new Date(timer.endedAt).toISOString(), activeSeconds: GUIDED_DURATION_S, completed: false } : null);
  }, [timer, onComplete]);
  useEffect(() => {
    if (lastPhase.current !== null && phase.index > lastPhase.current && sound && document.visibilityState === "visible" && audio.current?.state === "running") {
      const context = audio.current; const oscillator = context.createOscillator(); const gain = context.createGain();
      oscillator.connect(gain); gain.connect(context.destination); oscillator.frequency.value = 660;
      gain.gain.setValueAtTime(0.15, context.currentTime); gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.6);
      oscillator.start(); oscillator.stop(context.currentTime + 0.6);
    }
    lastPhase.current = phase.index;
  }, [phase.index, sound]);
  useEffect(() => {
    if (!running || !("wakeLock" in navigator)) { setWake(false); return; }
    let disposed = false; let lock: WakeLockSentinel | null = null;
    const acquire = async () => {
      if (document.visibilityState !== "visible" || lock && !lock.released) return;
      try {
        const next = await navigator.wakeLock.request("screen");
        if (disposed) { void next.release(); return; }
        lock = next; setWake(true); next.addEventListener("release", () => { if (!disposed) setWake(false); });
      } catch { if (!disposed) setWake(false); }
    };
    void acquire(); document.addEventListener("visibilitychange", acquire);
    return () => { disposed = true; document.removeEventListener("visibilitychange", acquire); void lock?.release(); };
  }, [running]);
  useEffect(() => () => { void audio.current?.close(); }, []);

  function enableSound() {
    try { audio.current ??= new AudioContext(); void audio.current.resume().catch(() => undefined); } catch { /* Sound is optional; the visual timer remains usable. */ }
  }
  function start() {
    enableSound(); const time = Date.now(); setNow(time);
    setTimer((current) => current ? { ...current, resumedAt: time } : { version: 1, startedAt: time, resumedAt: time, accumulatedMs: 0, endedAt: null });
  }
  function cancel() { setTimer(null); lastPhase.current = null; }

  return <div className="guided-calibration">
    <p>Graba una salida de ciclismo con tu reloj. El móvil te guía por tiempos; el pulso se analizará después de importar la salida.</p>
    <ol className="guided-phases">{GUIDED_PHASES.map((item, index) => <li key={item.title} aria-current={timer && phase.index === index ? "step" : undefined}><span>{item.durationS / 60} min</span><strong>{item.title}</strong></li>)}</ol>
    <div className="guided-clock">
      <p className="eyebrow" aria-live="polite">{done ? "Tiempo terminado · falta tu confirmación" : !timer ? "30 minutos · tú marcas el inicio" : !running ? "En pausa" : `Fase ${phase.index + 1} de 3`}</p>
      <strong className="guided-clock__digits" role="timer" aria-label="Tiempo restante de la fase">{clock(timer ? phase.remainingS : 600)}</strong>
      <h3>{done ? "¿Has completado la sesión?" : GUIDED_PHASES[Math.min(phase.index, 2)].title}</h3>
      <p>{done ? "El reloj del móvil no comprueba que hayas pedaleado. Confirma la sesión y completa tus sensaciones antes de guardar." : GUIDED_PHASES[Math.min(phase.index, 2)].instruction}</p>
      <progress max={GUIDED_DURATION_S} value={elapsed / 1_000} aria-label="Progreso total de la prueba" />
      <div className="calibration-actions">{!done && <button type="button" className="button button--primary" onClick={running ? () => setTimer(pauseTimer(timer!, Date.now())) : start}>{running ? "Pausar" : timer ? "Continuar" : "Empezar prueba"}</button>}{timer && <button type="button" className="button button--quiet" onClick={cancel}>{done ? "Preparar otra prueba" : "Cancelar prueba"}</button>}</div>
    </div>
    <label className="calibration-check"><input type="checkbox" checked={sound} onChange={(event) => { setSound(event.target.checked); if (event.target.checked) enableSound(); }} />Aviso sonoro al cambiar de fase</label>
    <p className="calibration-note">Mantén esta página visible para recibir los avisos. {wake ? "La pantalla permanecerá encendida mientras el dispositivo lo permita." : "El dispositivo puede bloquear la pantalla; el tiempo se recuperará al volver."} Al recargar, pulsa el control de sonido para reactivar los avisos.</p>
    {storageError && <p className="notice notice--error">Este navegador no permite guardar el temporizador. Mantén la página abierta para conservar la prueba.</p>}
    <p className="calibration-note">Si aparece dolor, mareo o presión en el pecho, detén la prueba y no la marques como completada.</p>
  </div>;
}
