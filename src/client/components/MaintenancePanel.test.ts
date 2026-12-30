import { expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MaintenanceComponentCard } from "./MaintenancePanel";
import type { BikeComponent } from "../../shared/contracts";
const usage = { km: 123, hours: 12, missingDistanceRides: 1, missingDurationRides: 0, estimatedRides: 1 };
const component: BikeComponent = { id: "chain", name: "Cadena", category: "Transmisión", model: "11v", startedOn: "2026-01-01", initialKm: 0, initialHours: 0, intervalKm: 100, intervalHours: null, intervalDays: null, notes: "", retired: false, retiredOn: null, usage, sinceService: usage, serviceOn: "2026-01-01", elapsedDays: 20, status: "due", totalCostCents: 1500, events: [{ id: "event", createdAt: "2026-01-01T12:00:00Z", kind: "service", performedOn: "2026-01-01", description: "Limpieza", costCents: 1500, notes: "" }] };
it("renders per-component alerts, incomplete usage and history with explicit actions", () => {
  const html = renderToStaticMarkup(createElement(MaintenanceComponentCard, { component, busy: false, onEdit: () => {}, onEvent: () => {}, onRetire: () => {}, onDelete: () => {} }));
  for (const text of ["Cadena", "Mantenimiento pendiente", "sin distancia", "estimada", "Limpieza", "Registrar mantenimiento", "Editar componente", "Retirar componente", "Historial"]) expect(html).toContain(text);
});
