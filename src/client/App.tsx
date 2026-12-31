import { BikesPage } from "./components/BikesPage";
import type { BikesResponse } from "../shared/contracts";
import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { startRegistration } from "@simplewebauthn/browser";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/browser";

import type {
  ActivitySummary,
  ActivityDetailResponse,
  AuthStatus,
  DashboardSummary,
} from "../shared/contracts";
import { api } from "./lib/api";
import { ActivityDetail } from "./components/ActivityDetail";
import { AnalyticsPage } from "./components/AnalyticsPage";
import { AuthScreen } from "./components/AuthScreen";
import { Dashboard } from "./components/Dashboard";
import { ImportPanel } from "./components/ImportPanel";
import { RoutesView } from "./components/RoutesView";
import { Modal } from "./components/Modal";
import { AppNavigation, type AppView } from "./components/AppNavigation";
import { SettingsPage } from "./components/SettingsPage";
import { CoachPage } from "./components/CoachPage";

const emptySummary: DashboardSummary = {
  trainingTime: { weeklyHours: null, monthlyHours: null, yearlyHours: null },
  from: null,
  to: null,
  rides: 0,
  distanceM: 0,
  indoorDistanceM: 0,
  indoorRides: 0,
  averageDurationS: null,
  averageElevationGainM: null,
  averageEnergyKcal: null,
  durationS: 0,
  movingTimeS: 0,
  elevationGainM: 0,
  energyKcal: 0,
  maximumSpeedMps: null,
  granularity: "week",
  series: [],
};

export default function App() {
  const [auth, setAuth] = useState<AuthStatus | null>(null);
  const [view, setView] = useState<AppView>("dashboard");
  const [bikesData, setBikesData] = useState<BikesResponse>({ bikes: [], defaults: { outdoorBikeId: null, indoorBikeId: null } });
  const [routeBikeFilter, setRouteBikeFilter] = useState("all");
  const [summary, setSummary] = useState(emptySummary);
  const [activities, setActivities] = useState<ActivitySummary[]>([]);
  const [selected, setSelected] = useState<ActivityDetailResponse | null>(null);
  const [routeSequence, setRouteSequence] = useState<string[]>([]);
  const [navigationError, setNavigationError] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [dashboardLoaded, setDashboardLoaded] = useState(false);
  const [dashboardError, setDashboardError] = useState("");

  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [selectedId, view]);

  const loadDashboard = useCallback(async () => {
    setDashboardError("");
    try {
      const [nextSummary, nextActivities, nextBikes] = await Promise.all([
        api<DashboardSummary>("/api/dashboard/summary"),
        api<ActivitySummary[]>("/api/activities"),
        api<BikesResponse>("/api/bikes"),
      ]);
      setBikesData(nextBikes);
      setSummary(nextSummary);
      setActivities(nextActivities);
      setDashboardLoaded(true);
    } catch (error) {
      setDashboardError("No se han podido cargar tus datos. Inténtalo de nuevo.");
      throw error;
    }
  }, []);

  useEffect(() => {
    api<AuthStatus>("/api/auth/status")
      .then(async (status) => {
        setAuth(status);
        if (status.authenticated) await loadDashboard();
      })
      .catch(() => { /* Data errors are shown with a retry action below. */ })
      .finally(() => setLoading(false));
  }, [loadDashboard]);

  async function authenticated(codes?: string[]) {
    const status = await api<AuthStatus>("/api/auth/status");
    setAuth(status);
    if (codes) setRecoveryCodes(codes);
    await loadDashboard();
  }

  async function selectActivity(id: string, sequence?: string[]) {
    setLoading(true);
    try {
      setSelected(await api<ActivityDetailResponse>(`/api/activities/${id}`));
      setSelectedId(id);
      setRouteSequence(sequence ?? activities.map(activity => activity.id));
      setNavigationError("");
    } finally {
      setLoading(false);
    }
  }

  const selectedIndex = selectedId ? routeSequence.indexOf(selectedId) : -1;
  const previousId = selectedIndex > 0 ? routeSequence[selectedIndex - 1] : undefined;
  const nextId = selectedIndex >= 0 ? routeSequence[selectedIndex + 1] : undefined;

  async function navigateActivity(id: string) {
    try {
      await selectActivity(id, routeSequence);
    } catch {
      setNavigationError("No se ha podido cargar la ruta. Inténtalo de nuevo.");
    }
  }

  async function deleteSelectedActivity() {
    if (!selectedId) return;
    await api<void>(`/api/activities/${selectedId}`, { method: "DELETE" });
    setSelected(null);
    setSelectedId(null);
    await loadDashboard();
  }

  async function addPasskey() {
    const optionsJSON = await api<PublicKeyCredentialCreationOptionsJSON>(
      "/api/auth/register/options",
      { method: "POST", body: "{}" },
    );
    const response = await startRegistration({ optionsJSON });
    await api("/api/auth/register/verify", { method: "POST", body: JSON.stringify({ response }) });
    setAuth(await api<AuthStatus>("/api/auth/status"));
  }

  async function logout() {
    await api("/api/auth/logout", { method: "POST", body: "{}" });
    setAuth({ authenticated: false, setupRequired: false });
    setActivities([]);
    setDashboardLoaded(false);
    setDashboardError("");
  }

  if (loading && !auth) return <div className="app-loading"><span /><p>Preparando tu ruta…</p></div>;
  if (!auth?.authenticated) return <AuthScreen setupRequired={auth?.setupRequired ?? false} onAuthenticated={authenticated} />;

  return (
    <div className="app-shell">
      <AppNavigation view={view} inActivity={Boolean(selected)} onNavigate={(next) => { setView(next); setSelected(null); setSelectedId(null); }} />

      <main className="main-content">
        {!dashboardLoaded ? (
          dashboardError ? (
            <section className="empty-state" role="alert">
              <h1>No hemos podido cargar tus datos</h1>
              <p>{dashboardError}</p>
              <button className="button button--primary" onClick={() => { void loadDashboard().catch(() => {}); }}>Reintentar</button>
            </section>
          ) : (
            <div className="app-loading app-loading--content" role="status" aria-live="polite">
              <span aria-hidden="true" /><p>Cargando tus datos…</p>
            </div>
          )
        ) : selected ? (
          <ActivityDetail onPrevious={previousId ? () => { void navigateActivity(previousId); } : undefined} onNext={nextId ? () => { void navigateActivity(nextId); } : undefined} navigating={loading} navigationError={navigationError} bikes={bikesData.bikes} onBikeSaved={async () => { await loadDashboard(); setSelected(await api<ActivityDetailResponse>(`/api/activities/${selectedId}`)); }} key={selectedId} onActivityChanged={async (id) => { await loadDashboard(); await selectActivity(id); }} activityId={selectedId!} activity={selected} onBack={() => { setSelected(null); setSelectedId(null); void loadDashboard(); }} onDelete={deleteSelectedActivity} onConfigure={() => { setSelected(null); setView("settings"); }} />
        ) : view === "dashboard" ? (
          <Dashboard summary={summary} activities={activities} onSelect={selectActivity} onImport={() => setView("import")} />
        ) : view === "coach" ? (
          <CoachPage onSelectActivity={selectActivity} />
        ) : view === "analytics" ? (
          <AnalyticsPage activities={activities} onSelect={selectActivity} onConfigure={() => setView("settings")} />
        ) : view === "routes" ? (
          <RoutesView activities={activities} onSelect={selectActivity} bikes={bikesData.bikes} bikeFilter={routeBikeFilter} onBikeFilter={setRouteBikeFilter} onSaved={loadDashboard} />
        ) : view === "bikes" ? (
          <BikesPage data={bikesData} onSaved={loadDashboard} onRoutes={id => { setRouteBikeFilter(id); setView("routes"); }} />
        ) : view === "import" ? (
          <ImportPanel onImported={async () => { await loadDashboard(); setView("dashboard"); }} />
        ) : <SettingsPage recoverySession={Boolean(auth.recoverySession)} onAddPasskey={addPasskey} onLogout={logout} onSaved={loadDashboard} />}
        <footer className="app-privacy"><a className="legal-link" href="https://prasoft.es/aviso-legal/#bike" target="_blank" rel="noopener noreferrer" aria-label="praSoft · Aviso legal, privacidad y cookies">praSoft · Privacidad y cookies</a></footer>
      </main>

      {recoveryCodes.length > 0 && (
        <Modal className="modal-backdrop" labelledBy="recovery-title">
          <section className="recovery-modal">
            <p className="eyebrow">Solo se mostrarán una vez</p>
            <h2 id="recovery-title">Guarda tus códigos de recuperación</h2>
            <p>Conserva estos códigos fuera del VPS. Cada uno funciona una sola vez.</p>
            <div className="recovery-grid">{recoveryCodes.map((code) => <code key={code}>{code}</code>)}</div>
            <button className="button button--primary" onClick={() => setRecoveryCodes([])}>Ya los he guardado</button>
          </section>
        </Modal>
      )}
      {loading && <div className="loading-line" />}
    </div>
  );
}
