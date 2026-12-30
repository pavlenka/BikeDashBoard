import { iconPaths, type AppIconName } from "../lib/iconPaths";
export type { AppIconName } from "../lib/iconPaths";

/** Decorative glyph: its surrounding control supplies the accessible name. */
export function AppIcon({ name, size = 20, className = "" }: { name: AppIconName; size?: number; className?: string }) {
  return <svg className={`app-icon ${className}`.trim()} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false"><path d={iconPaths[name]} /></svg>;
}
