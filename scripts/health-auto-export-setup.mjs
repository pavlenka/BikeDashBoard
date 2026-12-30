import { randomBytes } from "node:crypto";

const baseUrl = (process.argv[2] ?? process.env.BIKE_DASHBOARD_URL ?? "http://localhost:5173").replace(/\/$/, "");
let workoutEndpoint;
let metricsEndpoint;
try {
  workoutEndpoint = new URL("/api/auto-export/workouts", baseUrl).toString();
  metricsEndpoint = new URL("/api/auto-export/metrics", baseUrl).toString();
} catch {
  console.error("Uso: npm run autoexport:setup -- https://tu-dominio.example");
  process.exit(1);
}

if (!workoutEndpoint.startsWith("https://") && !workoutEndpoint.startsWith("http://localhost")) {
  console.error("El autoexport debe usar HTTPS (excepto durante pruebas en localhost).");
  process.exit(1);
}

const configuredToken = process.env.HEALTH_AUTO_EXPORT_TOKEN?.trim();
const token = configuredToken || randomBytes(32).toString("hex");
if (token.length < 32) {
  console.error("HEALTH_AUTO_EXPORT_TOKEN debe tener al menos 32 caracteres.");
  process.exit(1);
}

const common = {
  format: "json",
  period: "lastsync",
  batchrequests: "true",
  syncinterval: "hours",
  syncquantity: "1",
  requesttimeout: "300",
  notifyonupdate: "false",
  notifywhenrun: "false",
  enabled: "true",
  headers: `Authorization,Bearer ${token}`,
};
const workoutParameters = {
  ...common,
  url: workoutEndpoint,
  name: "Bike Dashboard · Entrenamientos",
  datatype: "workouts",
  exportversion: "v2",
  includeroutes: "true",
  includeworkoutmetadata: "true",
  workoutsmetadatainterval: "minutes",
  workouttypes: "13",
};
const metricsParameters = {
  ...common,
  url: metricsEndpoint,
  name: "Bike Dashboard · Señales",
  datatype: "healthMetrics",
  metrics: "Weight & Body Mass,VO2 Max,Resting Heart Rate,Heart Rate Variability,Sleep Analysis",
  aggregatedata: "true",
  interval: "days",
};
const query = (parameters) => Object.entries(parameters)
  .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
  .join("&");

console.log("\n1. Añade esta línea al .env del servidor y reinicia el contenedor:\n");
console.log(`HEALTH_AUTO_EXPORT_TOKEN=${token}`);
console.log("\n2. Abre estos dos enlaces en Safari del iPhone después de instalar Health Auto Export:\n");
console.log("Entrenamientos:");
console.log(`com.HealthExport://automation?${query(workoutParameters)}`);
console.log("\nPeso, VO₂ máx., pulso en reposo, HRV y sueño:");
console.log(`com.HealthExport://automation?${query(metricsParameters)}`);
console.log("\n3. En ambas automatizaciones, ejecuta Manual Export para comprobarlas.");
console.log("No compartas la línea ni los enlaces: contienen la credencial del receptor.\n");
