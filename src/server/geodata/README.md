# Límites municipales de Cataluña

Fuente: Institut Cartogràfic i Geològic de Catalunya (ICGC),
[Divisions administratives](https://www.icgc.cat/ca/Geoinformacio-i-mapes/Geoinformacio-en-linia-Geoserveis/WMS-i-WFS-Limits-administratius/WMS-i-WFS-Divisions-administratives).
Datos del 20/01/2026, descargados el 27/09/2026. Licencia [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

`catalunya-municipalities.geojson.gz` contiene los 947 municipios de la capa
`divisions_administratives_municipis_5000` (escala 1:5.000), consultada mediante
`https://geoserveis.icgc.cat/vector01/rest/services/divisions_administratives_wfs/MapServer/2/query`.
Se reproyectó a EPSG:4326, con seis decimales, conservando polígonos, huecos y enclaves.
Solo se conservan los atributos CODIMUNI y NOMMUNI; no se simplifican las geometrías.

Actualización: `node scripts/update-municipalities.mjs`. Revisar fecha y cambios y
actualizar `MUNICIPALITY_DATA_VERSION` para recalcular los nombres históricos.
La aplicación consulta esta copia local: no envía rutas a servicios de geocodificación.
Fuera de Cataluña, o sin puntos GPS dentro de un municipio, no se infieren nombres.
