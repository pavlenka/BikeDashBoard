import { useId, useState } from "react";

export function RouteTitle({ title, summary }: { title: string; summary?: string | null }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const compact = summary || title;
  const expandable = compact.replaceAll(" → ", " - ") !== title;
  return <div className="route-title">
    <p id={id} className="route-title__text">{expanded ? title : compact}</p>
    {expandable && <button type="button" className="route-title__toggle" aria-expanded={expanded} aria-controls={id}
      onClick={() => setExpanded((value) => !value)}>
      {expanded ? "Mostrar menos" : "Ver todos los municipios"}<span aria-hidden="true">{expanded ? "⌃" : "⌄"}</span>
    </button>}
  </div>;
}
