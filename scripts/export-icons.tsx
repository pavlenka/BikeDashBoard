import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { iconPaths, type AppIconName } from '../src/client/lib/iconPaths';
import { AppIcon } from '../src/client/components/AppIcon';
import { RoadBikeMark } from '../src/client/components/RoadBikeMark';
import { RouteIllustration } from '../src/client/components/RouteIllustration';

// Static design evidence generated from the same components used by the app.
const labels = ['Distancia','Tiempo','Desnivel','Salidas / bicis','Energía','Pulso','Velocidad','Potencia','Cadencia','Peso','Claro','Oscuro','Sistema','Resumen','Entrenador','Análisis','Rutas','Importar','Subir archivo','Ajustes','Menú','Cerrar','Avanzar','Volver','Ascendente','Descendente','Ordenar','Centrar ruta','Acercar','Alejar','Brújula','Ampliar','Restaurar'];
const names = Object.keys(iconPaths) as AppIconName[];
const palette = (dark: boolean) => ({paper:dark?'#182332':'#ffffff',ink:dark?'#e8eff7':'#172b3a',muted:dark?'#a7b6c8':'#47596b',blue:dark?'#79a9ff':'#2563eb',teal:dark?'#63d0ba':'#0f766e',yellow:dark?'#f5df87':'#766000',red:dark?'#ff929d':'#c2414b',amber:dark?'#f3bd6d':'#b45309',violet:dark?'#bb9aff':'#7c3aed'});
function Board() {
 return <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1120 1260" role="img" aria-labelledby="bike-icons-title bike-icons-desc">
  <title id="bike-icons-title">Bike Dashboard · Familia SVG</title><desc id="bike-icons-desc">Todos los iconos, la bicicleta y la ilustración de ruta en los colores claros y oscuros de la app.</desc>
  <style>{`text{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif}.road-bike-mark__crank{stroke:var(--signal)}.route-illustration__terrain{color:var(--graphite);opacity:.2}.route-illustration__point{fill:var(--signal);stroke:var(--paper);stroke-width:4}`}</style>
  {[false,true].map((dark,skin) => { const c=palette(dark);return <g key={skin} transform={`translate(0 ${skin*630})`} style={{'--signal':c.teal,'--graphite':c.muted,'--paper':c.paper} as React.CSSProperties}>
    <path d="M0 0h1120v630H0Z" fill={c.paper}/>
    <text x="32" y="43" fill={c.ink} fontSize="24" fontWeight="700">Bike Dashboard <tspan fill={c.muted} fontSize="15">/ {dark?'Oscuro':'Claro'} · 24 × 24 · trazo 1,8</tspan></text>
    {names.map((name,i)=>{const x=32+(i%6)*180,y=68+Math.floor(i/6)*65;const color=['rides','routes'].includes(name)?c.yellow:name==='heart'?c.red:['energy','import','upload','settings'].includes(name)?c.amber:['coach','time','cadence'].includes(name)?c.teal:['power','body'].includes(name)?c.violet:c.blue;return <g key={name} transform={`translate(${x} ${y})`} color={color}>
      <AppIcon name={name} size={28}/><g transform="translate(40 6)"><AppIcon name={name} size={16}/></g>
      <text y="48" fill={c.ink} fontSize="13">{labels[i]}</text>
    </g>;})}
    <g transform="translate(32 490)" color={c.blue}><RoadBikeMark/></g>
    <text x="32" y="575" fill={c.muted} fontSize="13">Marca / bicicleta de carretera</text>
    <svg x="380" y="475" width="160" height="145" viewBox="0 0 480 480" color={c.blue}><RouteIllustration/></svg>
    <text x="570" y="535" fill={c.ink} fontSize="16">Una misma familia en toda la app</text>
    <text x="570" y="562" fill={c.muted} fontSize="13">Navegación · métricas · acciones · mapas · acceso</text>
  </g>;})}
 </svg>;
}
mkdirSync('docs/design',{recursive:true});
let svg=renderToStaticMarkup(<Board/>);
// Give the nested logo explicit dimensions (its app dimensions normally come from CSS).
svg=svg.replaceAll('class="road-bike-mark"','class="road-bike-mark" width="136" height="80"');
writeFileSync('docs/design/iconos.svg',svg+'\n');
writeFileSync('docs/design/iconos.html',`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Bike Dashboard · SVG</title><style>body{margin:0;background:#edf3ff}body>svg{display:block;width:100%;max-width:1120px;margin:auto;height:auto}</style>${svg}</html>`);
// A second preview uses real React controls and the app stylesheet at desktop/mobile widths.
const css=readFileSync('src/client/styles.css','utf8');
writeFileSync('docs/design/controles.html',`<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Controles SVG</title><style>${css}body{padding:32px}.preview{display:flex;flex-wrap:wrap;gap:16px;margin-bottom:32px}.preview .navigation-item{width:180px}</style><h1>Controles SVG</h1><div class="preview">${names.map(name=>renderToStaticMarkup(<button className="navigation-item"><AppIcon name={name}/><span>{labels[names.indexOf(name)]}</span></button>)).join('')}</div><div class="preview">${names.slice(0,13).map(name=>renderToStaticMarkup(<span className="icon-badge"><AppIcon name={name}/></span>)).join('')}</div></html>`);
console.log(`Exported ${names.length} icons in light and dark, logo and illustration.`);
