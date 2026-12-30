# Mantenimiento por componente

**Goal:** Gestionar componentes de cada bicicleta, uso automático y anterior, revisiones, sustituciones, gastos y avisos configurables.
**Architecture:** SQLite conserva componentes y eventos independientemente de Health. El uso se calcula desde las rutas originales asignadas (excluyendo las actividades sintéticas de las uniones) en días Europe/Madrid; los eventos ocurren al inicio del día indicado. Un mantenimiento reinicia el intervalo de servicio; una sustitución reinicia además la vida de la pieza. Los registros informativos no reinician contadores.
**Tech Stack:** TypeScript, Fastify, SQLite, React y estilos existentes, sin nuevas dependencias.
**Scope:** Integración en Bicis, catálogo sugerido editable, retirada/restauración, edición y eliminación de eventos erróneos, coste en EUR, avisos dentro de la aplicación. Uso anterior contado hasta la fecha de inicio inclusive como saldo anterior a las rutas de ese día. Límites opcionales por km, horas y días; vence al alcanzar cualquiera y próximo al 80%. Nunca interpretar datos ausentes como medición completa.
**Approaches:** Registro manual simple; seguimiento automático con historial (elegido por el usuario al solicitar todo); inventario externo descartado para mantenerlo integrado.

## Plan de ejecución
- [x] Contratos, tablas, servicio y API autenticada en maintenance.ts. Pruebas de uso por bici/fecha, reinicio independiente, límites, datos incompletos, uniones, validación y autorización.
- [x] MaintenancePanel y formularios dentro de BikesPage. Catálogo por sistemas, piezas personalizadas, edición de configuración e historial con confirmación al borrar.
- [x] Verificación completa con DATABASE_PATH=:memory: npm run check y revisión independiente.

## Review focus
- No duplicar las rutas unidas ni acumular kilómetros ajenos.
- No borrar historial al sustituir o retirar una pieza.
- Distinguir uso total y uso desde el último mantenimiento.
- Fechas imposibles/futuras, importes negativos y referencias cruzadas deben rechazarse.
- Vacíos, errores y formularios deben funcionar en móvil; sin afirmar notificaciones externas ni despliegue.

Se trabaja sobre el checkout existente preservando cambios previos; sin commit global ni despliegue implícito.

## Verificación y decisiones finales
- Implementados contratos, migración aditiva, API autenticada y pantalla integrada en Bicis.
- 197 tests, typecheck y build correctos; git diff --check sin incidencias. Vite conserva el aviso de bundle grande existente.
- Prueba real en Chrome local, con SQLite aislado: alta, sustitución, corrección de coste, eliminación, retirada y restauración; escritorio 1440 px y móvil 390 px sin overflow ni errores de navegador.
- Revisión independiente iniciada: detectó pérdida de estimaciones indoor al unir rutas. Corregida con acceso interno explícito a originales y caché separada; prueba RED→GREEN. La revisión independiente completa se interrumpió por límite de servicio; el resto se revisó directamente.
- Restaurar significa deshacer la retirada, no modelar periodos intermitentes de montaje; explicado en la pantalla.
- Las pruebas de migración preservan las actividades originales, las asignaciones y el historial de mantenimiento. Se han verificado el reintento tras un error de carga y la conservación del formulario ante un error de guardado.
