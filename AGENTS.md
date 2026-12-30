# BikeDashBoard

Cuaderno privado de ciclismo. App web de un solo usuario (passkey) que ingiere entrenamientos y métricas de Apple Health, los analiza con gráficos y mapas, y ofrece un entrenador opcional.

## Stack y estructura

- TypeScript ESM. Node >= 24. Fastify 5 + better-sqlite3 + @simplewebauthn/server; React 19 + Vite 8 + echarts + maplibre-gl + @zip.js/zip.js + saxes. Tests con Vitest.

```
src/shared/contracts.ts       Contrato de datos (DATA_SCHEMA_VERSION = "apple-health-cycling/v1")
src/server/                   index, config, db, auth, activities, healthAutoExport, analytics,
                              activityAnalysis, coach, routePreview, backup
src/client/                   App React, componentes, importador ZIP (worker), lib
scripts/deploy-vps.sh         Método manual anterior
scripts/health-auto-export-setup.mjs  Genera los enlaces de configuración de HAE
```

## Comandos

- run (dev): `npm run dev` (API :3001, Vite :5173)
- build: `npm run build`
- test: `DATABASE_PATH=:memory: npm test`
- lint/typecheck: `npm run typecheck`
- check: `DATABASE_PATH=:memory: npm run check`
- configurar HAE: `npm run autoexport:setup -- https://bike.prasoft.es`

## Contrato de Health Auto Export

- Workouts: `POST /api/auto-export/workouts`, `Authorization: Bearer <HEALTH_AUTO_EXPORT_TOKEN>`, JSON v2 con rutas. Solo ciclismo (HealthKit `workouttypes=13`). Idempotente por UUID.
- Métricas: `POST /api/auto-export/metrics`, mismo token, `aggregatedata=true`, `interval=days`.

## Publicación desde GitHub

La rama de producción `main` de `pavlenka/BikeDashBoard` activa **Actions → Prasoft**. Trabaja sobre una copia actualizada de GitHub y compara los cambios locales antes de integrarlos. Una rama de trabajo permite guardar cambios sin publicar.

Con `PRASOFT_PUBLISH` activa, el flujo prueba el commit y envía la versión al VPS. Comprueba la revisión y el resultado del paso de publicación en GitHub. Evita ejecutar a la vez los scripts manuales antiguos o recrear el servicio con Compose.

- Los archivos `.deploy.env` y `.env` son privados. Los directorios `data/` y `backups/` quedan fuera de la imagen.
- La imagen se construye en GitHub. La configuración, los datos y las copias se conservan en el VPS.
- URL pública: https://bike.prasoft.es (Traefik + Let's Encrypt DNS challenge Cloudflare). Contenedor `bike-dashboard`, red `prasoft_traefik`, puerto interno 3001.
- Variables: `BOOTSTRAP_TOKEN`, `HEALTH_AUTO_EXPORT_TOKEN`, `BACKUP_AGE_RECIPIENT`, `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `COACH_MODEL`, `COACH_REASONING_EFFORT`, `COACH_TIMEOUT_MS`.
- Verificación: `curl -fsS https://bike.prasoft.es/healthz` (200) y `docker ps` con `bike-dashboard` en `healthy`.

Antes de publicar en el VPS o cambiar sus copias, consultar [la guía de almacenamiento y recuperación](../VPS_Dashboard/docs/almacenamiento-vps.md).
