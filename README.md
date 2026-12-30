# Bike Dashboard

Dashboard privado para rutas ciclistas de Apple Fitness/Salud. La exportación ZIP se analiza dentro del navegador: el archivo completo no se sube y el servidor solo recibe entrenamientos de ciclismo, métricas y trazados GPS.

## Desarrollo local

Requiere Node.js 24 o posterior.

```bash
cp .env.example .env
npm install
npm run dev
```

Abre `http://localhost:5173`. Para el primer acceso usa el valor de `BOOTSTRAP_TOKEN`; después se registra una passkey con Touch ID.

Comprobaciones:

```bash
npm run check
```

## Importar desde Apple Fitness

1. En el iPhone abre Salud, toca tu foto y selecciona **Exportar todos los datos de salud**.
2. Lleva `export.zip` al Mac sin descomprimirlo.
3. En Bike Dashboard abre **Importar**, selecciona el ZIP, revisa la vista previa y sincroniza.

El navegador hace dos pasadas en streaming por `export.xml`, conserva solo ciclismo y asocia los GPX de `workout-routes`. Una importación completa reemplaza de forma transaccional el conjunto anterior.

Las reparaciones administrativas de GPS se conservan en `activity_route_repairs`, junto con el payload original y la procedencia del GPX. Al reimportar se mantienen la ruta y sus métricas corregidas, sin sustituir las nuevas series de pulso, potencia, cadencia ni calorías. Si cambian las horas de inicio o fin, la importación se rechaza para revisar la reparación. Para revertirla, elimina su registro y vuelve a guardar el payload original mediante `upsertActivity`; la salida unida y su análisis se actualizan automáticamente.

## Sincronización automática con Health Auto Export

El servidor acepta exportaciones JSON v2 de entrenamientos en:

```text
POST https://bike.example.com/api/auto-export/workouts
Authorization: Bearer <HEALTH_AUTO_EXPORT_TOKEN>
```

Los envíos son incrementales e idempotentes: el UUID de HealthKit actualiza la misma salida y nunca borra el histórico. Solo se guardan entrenamientos de ciclismo. Se normalizan kilómetros, millas, velocidad, energía, desnivel, pulso, potencia, cadencia y ruta GPS al mismo contrato interno que usa el importador ZIP.

Para generar una credencial de 256 bits y el enlace que crea la automatización en el iPhone:

```bash
npm run autoexport:setup
```

Si `.env` ya contiene `HEALTH_AUTO_EXPORT_TOKEN`, el comando reutiliza esa credencial. El enlace configura Health Auto Export con JSON v2, solo ciclismo (tipo HealthKit `13`), rutas, métricas por minuto, peticiones por lotes, rango **Since Last Sync** y sincronización cada hora. El enlace contiene la credencial y no debe compartirse.

Después de instalar la app:

1. Añade al `.env` del VPS la línea que muestra el comando y redespliega/reinicia el contenedor.
2. Abre el enlace generado en Safari del iPhone y autoriza a Health Auto Export a leer entrenamientos, rutas y métricas necesarias.
3. En la automatización **Bike Dashboard**, ejecuta **Manual Export** con un rango corto. La respuesta correcta muestra `accepted`, `created`, `updated` e `ignored`.
4. Para recuperar el histórico, ejecuta una segunda exportación manual con el rango deseado. Mantén activados Background App Refresh y las peticiones por lotes.

El mismo comando genera una segunda automatización para el entrenador. Envía a `/api/auto-export/metrics` tendencias diarias de peso, VO₂ máx., pulso en reposo, HRV y sueño. Las lecturas importadas conservan su procedencia; una corrección manual no modifica el dato original.

Las automatizaciones de iOS no tienen horario garantizado y no pueden leer Salud mientras el iPhone está bloqueado. Cargar el teléfono, abrir la app periódicamente y añadir su widget mejora la regularidad. La importación ZIP sigue disponible como respaldo; recuerda que una importación ZIP completa reemplaza el conjunto almacenado por el contenido de ese ZIP.

## Entrenador

La sección **Entrenador** combina el historial ciclista con una entrevista, una referencia inicial y un objetivo principal para proponer cuatro semanas de bici y fuerza. Las propuestas se validan en el servidor y requieren aprobación explícita antes de sustituir el plan activo.

El plan, las métricas y los check-ins funcionan sin un proveedor de IA. Para activar la conversación contextual configura `OPENAI_API_KEY` y concede el consentimiento desde **Tu punto de partida**; opcionalmente ajusta `OPENAI_BASE_URL`, `COACH_MODEL`, `COACH_REASONING_EFFORT` y `COACH_TIMEOUT_MS`. Por defecto se usa `gpt-5.6-luna` con esfuerzo `high`. Las solicitudes usan la Responses API con almacenamiento remoto desactivado y solo reciben resúmenes, nunca rutas GPS ni series completas.

`NUTRI_APP_URL` añade un enlace de traspaso a NutriAgente. La integración de objetivos y carga queda preparada mediante el contrato `CoachNutritionHandoffV1`, pero no hay intercambio automático entre servicios en esta versión.

### Calibración con una salida o una prueba guiada

El entrenador revisa las 20 salidas más recientes de las últimas ocho semanas y recomienda una referencia por cobertura de pulso, estabilidad del bloque y fecha. Se necesitan 30 minutos de actividad y un 80 % de cobertura de pulso en movimiento. Busca bloques de 12 minutos después de los primeros 10, con un 90 % de movimiento, un 80 % de cobertura de pulso, huecos de hasta 120 segundos y una diferencia P90–P10 de hasta 15 ppm. Estos son criterios de calidad del registro, no una prueba fisiológica ni un cálculo de umbrales.

Las muestras duplicadas no añaden tiempo; se excluyen las pausas y no se rellenan los huecos largos. GPS o velocidad permiten comprobar el movimiento; en interior puede utilizarse cadencia medida. Sin zonas configuradas se conservan los resultados en ppm. El viento y las sensaciones son contexto declarado, nunca inferido del desnivel o la velocidad.

Antes de guardar se pide esfuerzo, molestias y recuperación, con valores desconocidos permitidos. La movilidad se declara por separado. El servidor recalcula la evidencia y guarda la referencia en `coach_calibrations`, con su versión y huella. Si cambia la actividad, los ajustes de zonas o el algoritmo, o desaparece la salida, la referencia necesita revisión; un plan aprobado sigue intacto. Las evaluaciones manuales anteriores se conservan.

La prueba guiada alterna 10 minutos suaves, 12 minutos a esfuerzo 6/10 y 8 minutos suaves. Guarda el temporizador localmente, permite pausas y solicita mantener la pantalla encendida cuando el navegador lo admite. Los avisos sonoros requieren la página activa y una interacción para habilitar el audio; no hay recepción de pulso en directo. Al terminar se confirma expresamente la sesión y se puede asociar una salida que cubra al menos el 80 % de su horario, o guardar una valoración manual sin sensores. La referencia inicial genera un ciclo ciclista conversacional, sin tempo; la propuesta se aprueba por separado.

API autenticada: `GET /api/coach/calibration/candidates`, `POST /api/coach/calibration/analyze` y `POST /api/coach/calibration`. El bootstrap incluye `calibration` y `readiness`, que comparten las comprobaciones de preparación con el servidor. El análisis es local y no requiere IA ni servicios meteorológicos.

### Lectura del entrenador por salida

Cada salida nueva se encola para recibir un debrief escrito sin retrasar su importación. El informe combina sus métricas, series temporales, zonas y un GPS reducido a un máximo de 1.000 puntos representativos con los resúmenes de las 20 salidas inmediatamente anteriores. La ficha de la ruta muestra el progreso y permite crear o reintentar el análisis cuando falte o falle.

Los municipios se calculan localmente con **todos** los puntos GPS y los límites oficiales del ICGC (1:5.000, 20/01/2026, CC BY 4.0), antes de reducir la ruta para la IA. Se conserva el orden de paso y las reentradas, sin inferir cruces en huecos del GPS. La cobertura es Cataluña; no se inventan nombres fuera de esta cobertura. En resumen, detalle y listado se muestran como máximo salida, municipio intermedio más alejado del punto de salida (distancia geográfica entre puntos GPS) y llegada. «Ver todos los municipios» despliega el itinerario completo y «Mostrar menos» lo vuelve a resumir. El campo derivado `route_summary` se recalcula para el histórico sin modificar los payloads. Una migración actualiza los nombres históricos y el campo geográfico del análisis, conservando el texto deportivo, sus fechas y las métricas. Las nuevas importaciones y uniones se nombran incluso sin IA. Fuente, licencia y actualización: `src/server/geodata/README.md`.

El worker procesa una salida cada vez, recupera trabajos interrumpidos tras un reinicio y reintenta hasta tres veces los fallos temporales. Las sincronizaciones idénticas reutilizan el análisis existente; un cambio real en la actividad lo invalida y vuelve a encolarlo. En la primera ejecución se preparan automáticamente las 20 rutas más recientes.

`ACTIVITY_ANALYSIS_HISTORY_COUNT` permite ajustar el histórico entre 1 y 40 rutas y vale `20` por defecto. El análisis reutiliza `COACH_MODEL`, `COACH_REASONING_EFFORT`, `COACH_TIMEOUT_MS` y el consentimiento general de IA. Las coordenadas completas y el prompt no se guardan: solo se persisten el informe, el modelo, los identificadores comparados y una huella del contenido.

## Producción

El Compose espera el dominio público en `BIKE_DOMAIN` y puede conectarse a una red externa de Traefik mediante `TRAEFIK_NETWORK`. En el directorio superior al checkout debe existir un `.env` con:

```dotenv
BOOTSTRAP_TOKEN=un-token-largo-y-aleatorio
HEALTH_AUTO_EXPORT_TOKEN=otro-token-independiente-de-64-caracteres
BACKUP_AGE_RECIPIENT=age1...
```

Los datos quedan en el directorio `data` situado junto al checkout; los backups SQLite cifrados con age, en `backups`. Se conservan los siete últimos. La clave privada de age no debe almacenarse en el VPS.

Despliegue:

```bash
chmod +x scripts/deploy-vps.sh
cp .deploy.env.example .deploy.env
# Edita .deploy.env con tu host, ruta, dominio y red de Traefik.
./scripts/deploy-vps.sh
```

El token de activación solo se necesita para registrar la primera passkey. Guárdalo en un gestor de contraseñas y conserva también los códigos de recuperación que se muestran una única vez.

### Unir grabaciones de una salida

Abre una actividad y pulsa **Unir con otras**. Selecciona los tramos del mismo día y revisa el mapa, los totales y las pausas antes de confirmar. La unión cuenta como una sola salida; suma el tiempo grabado y conserva los cortes de GPS. No admite horarios solapados ni mezclar interior y exterior.

**Deshacer unión** recupera los originales con sus datos más recientes. Las sincronizaciones de Health Auto Export y las importaciones ZIP actualizan los tramos ocultos y recalculan la unión; la limpieza de una importación no elimina uniones ni sus componentes. Si una corrección impide recalcularla, se conserva la última versión válida con un aviso. Eliminar una unión elimina y excluye también sus originales de futuras sincronizaciones.

La migración SQLite es automática y aditiva. Los endpoints autenticados `merge-candidates`, `merge-preview`, `merge` y `unmerge` viven bajo `/api/activities`; la confirmación del cliente incluye la revisión de la vista previa para detectar cambios concurrentes. El contrato de importación sigue siendo `apple-health-cycling/v1`.

### Datos visibles

En Ajustes → Datos visibles, la opción «Ocultar datos sin información» está activada por defecto. Omite las tarjetas sin valor y las columnas o métricas de gráfico sin lecturas en el conjunto mostrado; un cero registrado sigue siendo un dato válido. También permite ocultar permanentemente familias como potencia o cadencia, incluidos sus valores medios y máximos. La preferencia se aplica al instante, se guarda por navegador y se sincroniza entre sus pestañas; no altera datos importados ni cálculos. Distancia, tiempo total y número de salidas permanecen como información básica.

### Entrenador y progresión de fondo

El perfil admite preferencias de bicicleta (número de salidas, rango semanal y duración mínima) y fuerza opcional con tiempo separado. El contexto común del entrenador, chat y lectura de rutas distingue distancia exterior de carga interior, récord histórico de máximo mensual y periodos completos de comparaciones a igual número de días transcurridos. La vista del entrenador muestra seis meses de evolución y enlaces a las salidas largas recientes.

El generador conserva sus límites de progresión: si no puede respetar las preferencias, devuelve `coach_preferences_progression_conflict`, no sesiones más cortas. Es un límite del generador, no una evaluación de la capacidad máxima del deportista. La revisión explícita de un ciclo completado con sensaciones registradas permite salir de la fase inicial sin invalidar la calibración. Las propuestas siempre requieren aprobación.

Las lecturas anteriores se marcan como desactualizadas al cambiar objetivos, preferencias o versión de contexto; `POST /api/activities/:id/analysis` permite actualizarlas individualmente. No se regenera todo el historial al desplegar. `scripts/configure-endurance.mjs` muestra por defecto la configuración solicitada; `--apply` la aplica una sola vez dentro del contenedor, sin alterar experiencia ni planes aprobados.


### Bicicletas

La sección **Bicis** permite crear, editar, archivar y restaurar bicicletas con nombre,
marca, modelo y tipo. Cada ficha muestra los totales de todo el historial visible,
incluidas las distancias estimadas de interior, identificadas como tales.

Se pueden elegir predeterminadas distintas para exterior e interior. Solo se aplican
al incorporar una actividad por primera vez; las salidas existentes y las
asignaciones manuales, incluido «Sin asignar», se conservan al resincronizar.
El selector del detalle y la selección múltiple del libro de ruta permiten cambiar
la bicicleta. «Seleccionar todas» abarca las salidas del filtro actual.

Una unión hereda la bicicleta si todos sus tramos coinciden. Asignar una bicicleta
a la unión también actualiza sus originales; deshacerla conserva esas asignaciones.
Archivar una bici conserva sus rutas y deja vacías las predeterminadas que la usaban.

Datos locales en `bikes`, `bike_defaults` y `activity_bikes`, separados del payload
de Apple Health. API con sesión: `GET/POST /api/bikes`, `PUT /api/bikes/:id`,
`PUT /api/bike-defaults` y `PUT /api/activity-bikes` (una o varias salidas).
`GET /api/activities` admite `bikeId` (`unassigned` para las no asignadas), `limit`
y `offset`; el libro recorre todas las páginas antes de habilitar la selección.

### Perfil de ruta y cartografía outdoor

El detalle ofrece un perfil por distancia con pendiente coloreada, selección de tramos (arrastre, dos extremos o Mayús + flechas) y subidas/bajadas seleccionables. Estos cálculos son derivados: no modifican los datos de Apple Health ni los totales históricos. Se remuestrea cada 25 m y se suaviza en una ventana de 100 m, respetando cortes de grabación y altitudes ausentes. Una subida/bajada requiere pendiente sostenida desde ±2 %, 300 m y 20 m de desnivel; se unen interrupciones menores de 100 m y de hasta 5 m de desnivel contrario. Los números indican orden de recorrido, no categorías deportivas.

Los mapas usan OpenFreeMap Liberty y relieve Mapterhorn, con ruta azul, flechas, escala, pantalla completa, selector de velocidad y 3D opcional. Se conservan los overrides `VITE_MAP_STYLE_URL` / `VITE_MAP_STYLE_DARK_URL`. Si falla el relieve se mantiene la vista 2D. La política CSP permite los recursos de `tiles.openfreemap.org` y `tiles.mapterhorn.com`.

Al abrir una salida, el cliente consulta `GET /api/activities/:id/terrain` y solicita `POST` si faltan datos. Ambos requieren sesión. El servidor consulta vías próximas en Overpass, sin enviar tiempos ni sensores, y asocia únicamente coincidencias suficientemente claras. Superficie, tipo de vía y escala MTB proceden de etiquetas explícitas de OpenStreetMap. Una respuesta completa significa que terminó la consulta, no que todos los caminos estén etiquetados.

La caché derivada usa `route_terrain_cache` (geometría + versión, 30 días) y `osm_terrain_cells` (zonas reutilizables, 30 días), dentro de SQLite. Solo se procesan salidas abiertas: no hay backfill del historial. Se permite una consulta externa simultánea, hasta cuatro trabajos pendientes, 15 s por petición y 60 s / 48 consultas nuevas por trabajo. Los fallos tienen una espera de cinco minutos; los resultados parciales se conservan y el usuario puede reintentar para completar las zonas pendientes. El mapa y el perfil siguen funcionando sin Overpass.

### Mantenimiento de bicicletas

En **Bicis → Mantenimiento** puedes añadir piezas del catálogo o componentes personalizados, separados por sistema y posición. Cada pieza guarda modelo, notas, fecha de inicio y uso anterior, y acumula kilómetros y horas de las rutas asignadas a su bicicleta. Los datos de mantenimiento se guardan en SQLite y se incluyen en sus copias de seguridad.

Configura intervalos independientes por kilómetros, horas o días: el estado avisa al alcanzar cualquiera de ellos y muestra «próximo» desde el 80 %. Los intervalos los define el usuario según fabricante y uso; los avisos aparecen dentro de la aplicación. Las distancias estimadas y las mediciones incompletas se identifican expresamente.

Una revisión reinicia los avisos; una sustitución reinicia también el uso de la pieza actual, conservando los registros anteriores. Una anotación permite guardar un gasto o trabajo sin reiniciar contadores. Los registros admiten fecha, descripción, coste en euros y notas, y se pueden corregir o eliminar con confirmación. Las fechas se interpretan al inicio del día en Europe/Madrid: las rutas de ese día cuentan después del mantenimiento. Retirar un componente detiene su uso en esa fecha y conserva el historial; restaurarlo deshace la retirada y vuelve a contar desde su inicio.
