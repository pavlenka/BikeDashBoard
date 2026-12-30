import { AppIcon, type AppIconName } from "./AppIcon";
import { useEffect, useRef, useState } from "react";
import { RoadBikeMark } from "./RoadBikeMark";

export type AppView = "dashboard" | "coach" | "analytics" | "routes" | "bikes" | "import" | "settings";

const sections: Array<{ view: AppView; label: string; icon: AppIconName; tone: string }> = [
  { view: "dashboard", label: "Resumen", icon: "dashboard", tone: "blue" },
  { view: "coach", label: "Entrenador", icon: "coach", tone: "teal" },
  { view: "analytics", label: "Análisis", icon: "analytics", tone: "blue" },
  { view: "routes", label: "Rutas", icon: "routes", tone: "yellow" },
  { view: "bikes", label: "Bicis", icon: "rides", tone: "yellow" },
  { view: "import", label: "Importar", icon: "import", tone: "amber" },
  { view: "settings", label: "Ajustes", icon: "settings", tone: "amber" },
];

export function AppNavigation({ view, inActivity, onNavigate }: { view: AppView; inActivity: boolean; onNavigate: (view: AppView) => void }) {
  const [expanded, setExpanded] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  function closeMenu() {
    setExpanded(false);
    toggle.current?.focus();
  }
  useEffect(() => {
    if (!expanded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); closeMenu(); }
    };
    const desktop = window.matchMedia("(min-width: 900px)");
    const onResize = () => { if (desktop.matches) setExpanded(false); };
    document.addEventListener("keydown", onKey);
    desktop.addEventListener("change", onResize);
    return () => { document.removeEventListener("keydown", onKey); desktop.removeEventListener("change", onResize); };
  }, [expanded]);
  function navigate(next: AppView) {
    onNavigate(next);
    if (expanded) closeMenu();
  }
  return <header className={`app-navigation${expanded ? " is-expanded" : ""}`}>
    <div className="navigation-brand">
      <button className="wordmark" onClick={() => navigate("dashboard")} aria-label="Bike Dashboard · Resumen">
        <span className="brand-bike"><RoadBikeMark /></span><strong>Bike<br className="brand-break" /> Dashboard</strong>
      </button>
      <button ref={toggle} className="navigation-toggle" aria-expanded={expanded} aria-controls="main-navigation" aria-label={expanded ? "Cerrar menú" : "Abrir menú"} onClick={() => setExpanded((value) => !value)}>
        <AppIcon name={expanded ? "close" : "menu"} />
      </button>
    </div>
    <p className="navigation-caption">Tu cuaderno<br />de ciclismo.</p>
    <nav id="main-navigation" aria-label="Principal">
      {sections.map((section) => {
        const active = view === section.view && !inActivity;
        return <button key={section.view} className={`navigation-item navigation-item--${section.tone}${active ? " active" : ""}`} aria-current={active ? "page" : undefined} onClick={() => navigate(section.view)}>
          <AppIcon name={section.icon} /><span>{section.label}</span><i aria-hidden="true" />
        </button>;
      })}
    </nav>
    <div className="navigation-footer" aria-hidden="true"><span /><span /><span /></div>
  </header>;
}
