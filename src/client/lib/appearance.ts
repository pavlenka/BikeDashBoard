import { useSyncExternalStore } from "react";

export type AppearancePreference = "light" | "dark" | "system";
export type AppearanceSnapshot = { preference: AppearancePreference; resolved: "light" | "dark" };
interface AppearanceStore {
  getSnapshot: () => AppearanceSnapshot;
  subscribe: (listener: () => void) => () => void;
  setPreference: (value: AppearancePreference) => void;
}
declare global { interface Window { bikeAppearance: AppearanceStore } }
const store = window.bikeAppearance;
export const setAppearance = store.setPreference;
export function useAppearance() {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
