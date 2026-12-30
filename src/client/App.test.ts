import { afterEach, expect, it, vi } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import App from "./App";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof React>();
  return { ...actual, useState: vi.fn(actual.useState) };
});

vi.mock("./components/Dashboard", () => ({ Dashboard: () => React.createElement("p", null, "Tu cuaderno todavía está en blanco") }));
vi.mock("./components/AuthScreen", () => ({ AuthScreen: () => React.createElement("p", null, "Iniciar sesión") }));

vi.mock("./lib/appearance", () => ({ useAppearance: () => ({ theme: "light" }), setAppearance: vi.fn() }));

afterEach(() => vi.restoreAllMocks());

it("shows loading instead of an empty notebook while authenticated data is pending", () => {
  vi.mocked(React.useState).mockImplementationOnce(() => [
    { authenticated: true, setupRequired: false }, vi.fn(),
  ]);
  const html = renderToStaticMarkup(React.createElement(App));
  expect(html).toContain("Cargando tus datos");
  expect(html).not.toContain("Tu cuaderno todavía está en blanco");
  expect(html).not.toContain("Importar Apple Fitness");
});
