# SVG de BikeDashBoard

Familia original, siguiendo los principios de `diagram-design`: formas simples, trazo uniforme, `currentColor`, SVG decorativos ocultos a tecnologías de asistencia y lámina independiente con título y descripción accesibles.

Se conservan los colores del proyecto, aprobados para esta renovación: azul para distancia, amarillo para rutas y bicis, turquesa para tiempo y entrenador, rojo para pulso, ámbar para energía y violeta para potencia y peso. Los colores de la interfaz siguen las variables de `styles.css` y sus variantes oscuras.

- `src/client/lib/iconPaths.ts`: las 33 geometrías en una cuadrícula de 24 × 24.
- `AppIcon.tsx`: renderizador común, trazo 1,8, extremos y uniones redondeados. El control o texto que lo contiene proporciona su nombre accesible.
- `RoadBikeMark.tsx`: bicicleta de carretera con proporciones propias para la marca.
- `RouteIllustration.tsx`: ilustración abstracta compartida por acceso y estado vacío; no representa una ruta registrada.
- `public/favicon.svg`: versión de la bicicleta con fondo azul y alto contraste.
- `public/icons/`: controles SVG del mapa; conservan los eventos y etiquetas de MapLibre.

Para regenerar la lámina SVG, la vista HTML autónoma y la prueba con el CSS real:

```sh
npx tsx scripts/export-icons.tsx
```

`iconos.html` e `iconos.svg` muestran los dos temas y tamaños de 16 y 28 px. `controles.html` permite comprobar los iconos con los estilos reales de botones e insignias. Estas vistas no contienen datos de entrenamientos.
