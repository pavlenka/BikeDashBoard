/** Maintenance dates are calendar days in the journal's timezone. */
export function maintenanceDay(value: Date | string = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Madrid", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(value));
}
export const componentCatalog: Record<string, string[]> = {
  "Transmisión": ["Cadena", "Cassette", "Platos", "Cambio trasero", "Desviador delantero", "Bielas", "Pedalier", "Pedal izquierdo", "Pedal derecho", "Cable y funda del cambio"],
  "Frenos": ["Pastillas delanteras", "Pastillas traseras", "Disco delantero", "Disco trasero", "Freno delantero · líquido / cable", "Freno trasero · líquido / cable"],
  "Ruedas": ["Neumático delantero", "Neumático trasero", "Cámara delantera", "Cámara trasera", "Tubeless delantero · líquido y válvula", "Tubeless trasero · líquido y válvula", "Llanta y radios delanteros", "Llanta y radios traseros", "Buje delantero", "Buje trasero", "Núcleo"],
  "Suspensión": ["Horquilla", "Amortiguador", "Rodamientos y bieletas"],
  "Cuadro y contacto": ["Cuadro", "Dirección", "Manillar", "Potencia", "Cinta / puños", "Sillín", "Tija", "Tija telescópica"],
  "Electrónica": ["Batería", "Motor", "Mandos electrónicos", "Potenciómetro"],
};
