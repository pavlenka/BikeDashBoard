/** Decorative route, never a representation of recorded GPS data. */
export function RouteIllustration({ compact = false }: { compact?: boolean }) {
  return <svg className={`route-illustration${compact ? " route-illustration--compact" : ""}`} viewBox="0 0 480 480" fill="none" aria-hidden="true" focusable="false">
    <g className="route-illustration__terrain" stroke="currentColor" strokeWidth="1.5">
      <path d="M40 190c80-120 160-140 230-100s80 130 170 80M20 240c100-120 160-140 230-100s80 130 210 80M20 300c100-120 160-140 230-100s80 130 210 80M40 360c80-120 160-140 230-100s80 130 170 80" />
    </g>
    <path className="route-illustration__track" d="M96 360c-36-80 110-56 96-128s-62-80-12-112 52 68 112 52 92-52 92-76" stroke="currentColor" strokeWidth="7" strokeLinecap="round" />
    <circle className="route-illustration__point" cx="96" cy="360" r="10" /><circle className="route-illustration__point" cx="384" cy="96" r="10" />
  </svg>;
}
