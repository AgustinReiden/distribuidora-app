#!/usr/bin/env node
/**
 * Gate del día de venta (#1891). La venta se cuenta por la fecha de ENTREGA, y la regla vive en una
 * sola función, `_dia_de_venta(estado, fecha, fecha_entrega)` (`_dia_de_venta_metas` es la misma con
 * el corte de las metas). Falla (exit 1) si:
 *   1 · la función no da lo que dice el espejo (`src/utils/diaDeVenta.espejo.json`, de donde salen
 *       también los cortes que la app escribe en pantalla);
 *   2 · una función de public mira pedidos entregados y corta un período por `pedidos.fecha`, sin estar
 *       en `scripts/dia-de-venta-permitidas.json`. Un reporte así da otro número que los demás, y
 *       nada más lo dice. Las permitidas contestan otra cosa (cuándo pidió el cliente, la posición
 *       fiscal), cada una con su motivo, y la lista sólo se achica.
 *
 * Lo que NO ve: una función que arma el corte en una variable, o que se lo pasa a otra.
 *
 * Requiere una base: GATE_DB_CONTENEDOR, GATE_DB_URL o SUPABASE_DB_URL (scripts/lib/pg.mjs). Sólo lee.
 * Salida: 0 bien; 1 algo mal; 2 no se pudo mirar.
 */
import { readFileSync } from 'node:fs';
import { cortesPorFechaDelPedido } from './lib/dia-de-venta.mjs';
import { consultaJson, destino } from './lib/pg.mjs';

const leer = (ruta) => JSON.parse(readFileSync(new URL(ruta, import.meta.url), 'utf8'));
const { casos } = leer('../src/utils/diaDeVenta.espejo.json');
const permitidas = leer('./dia-de-venta-permitidas.json').funciones;

const d = destino();
if (!d) {
  console.error('Falta GATE_DB_CONTENEDOR, GATE_DB_URL o SUPABASE_DB_URL: el gate no puede mirar.');
  process.exit(2);
}

const lit = (s) => (s === null ? 'NULL' : `'${String(s).replace(/'/g, "''")}'`);
let dias;
let funciones;
try {
  dias = consultaJson(
    `SELECT jsonb_agg(jsonb_build_object('dia', public._dia_de_venta(e, f, t), 'dia_metas', public._dia_de_venta_metas(e, f, t)) ORDER BY n)
       FROM (VALUES ${casos.map((c, i) => `(${i}, ${lit(c.estado)}::text, ${lit(c.fecha)}::date, ${lit(c.entrega)}::timestamptz)`).join(', ')}) x(n, e, f, t)`,
  );
  funciones = consultaJson(
    `SELECT jsonb_agg(jsonb_build_object('nombre', p.proname, 'cuerpo', public._sql_sin_comentarios(p.prosrc)))
       FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
        AND p.prosrc ~ 'pedidos' AND p.prosrc ~ 'entregado'`,
  );
} catch (e) {
  console.error(`No pude mirar ${d.descripcion}: ${e.message}`);
  process.exit(2);
}
if (!Array.isArray(funciones) || funciones.length < 20) {
  console.error('Encontré demasiado pocas funciones que miren pedidos entregados: el gate no está mirando nada.');
  process.exit(2);
}

let mal = 0;
casos.forEach((c, i) => {
  const ok = dias[i].dia === c.dia && dias[i].dia_metas === c.dia_metas;
  console.log(`${ok ? '✓' : '✗'} ${c.que}`);
  if (!ok) {
    mal += 1;
    console.error(`  el espejo dice ${c.dia} (metas ${c.dia_metas}) y la base da ${dias[i].dia} (metas ${dias[i].dia_metas})`);
  }
});

const cortan = funciones.filter((f) => cortesPorFechaDelPedido(f.cuerpo).length > 0);
const sueltas = cortan.filter((f) => !Object.hasOwn(permitidas, f.nombre));
if (sueltas.length) {
  mal += sueltas.length;
  console.error('\n❌ Cortan pedidos entregados por la fecha del pedido:');
  for (const f of sueltas) console.error(`  ${f.nombre}: ${cortesPorFechaDelPedido(f.cuerpo).join(' · ')}`);
  console.error(
    '\n   Si contesta cuánto se vendió, va por public._dia_de_venta(estado, fecha, fecha_entrega). Si contesta\n' +
      '   otra cosa (cuándo pidió), se suma a scripts/dia-de-venta-permitidas.json con su motivo.',
  );
}
const sobran = Object.keys(permitidas).filter((n) => !cortan.some((f) => f.nombre === n));
for (const n of sobran) console.log(`⚠ ${n} ya no corta por la fecha del pedido: sacala de dia-de-venta-permitidas.json`);

if (mal) process.exit(1);
console.log(`\n✅ ${casos.length} casos del día de venta y ${funciones.length} funciones: ninguna copia el corte (${cortan.length} permitidas).`);
