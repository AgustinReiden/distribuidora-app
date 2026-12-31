#!/usr/bin/env node
/**
 * Cierre diario de los recorridos que quedaron "en curso" (#1056).
 *
 * Antes un recorrido se cerraba al aprobar su rendición; hoy la rendición se
 * controla por fecha y chofer, y nada los cerraba: se acumularon 70 entre agosto
 * y octubre de 2026. `cerrar_recorridos_vencidos()` (mig 183, corregida en las
 * migs 330 y 334) pasa a `completado` los de días pasados (día argentino) sin
 * ninguna parada todavía 'asignado'; los que tienen pendientes quedan abiertos.
 *
 * Ésos los avisa `avisar_rutas_abiertas()` a la oficina de la sucursal, por la campanita. La corre
 * pg_cron cada mañana (job `avisar-rutas-abiertas`) y acá va de respaldo: llamarla dos veces no
 * avisa dos veces. Por eso una ruta abierta ya no deja rojo este workflow; rojo es que algo no corrió.
 *
 * También de respaldo, `revisar_telefonos_callados()`: avisa del teléfono que no vuelve y a los 7 días
 * borra lo que había informado, que son datos de clientes. Corre aunque el aviso de rutas haya fallado.
 *
 * Requiere env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (la función es
 * server-only: sólo la ejecuta service_role).
 * Uso local:  SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/cerrar-recorridos.mjs
 */
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!url || !key) {
  console.error('Faltan SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY en el entorno.');
  process.exit(2);
}

const base = url.replace(/\/$/, '');
const headers = {
  apikey: key,
  Authorization: `Bearer ${key}`,
  'Content-Type': 'application/json',
};

/** Llama un RPC por PostgREST. Si la llamada en sí falla, el script sale con 2:
 *  un cierre que no pudo correr tiene que verse rojo, no verde. */
async function rpc(nombre, body = {}) {
  const res = await fetch(`${base}/rest/v1/rpc/${nombre}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`El RPC ${nombre}() falló: HTTP ${res.status}\n${await res.text()}`);
  }
  return res.json();
}

/** Rojo, pero sin cortar lo que sigue. Y no process.exit(): con la conexión todavía cerrándose, Node
 *  se cae en Windows con otro código. */
function fallo(err) {
  console.error(err.message);
  process.exitCode = 2;
}

try {
  // RETURNS TABLE(cerrados, con_pendientes): PostgREST la devuelve como array.
  const filas = await rpc('cerrar_recorridos_vencidos', { p_sucursal_id: null });
  const fila = Array.isArray(filas) ? filas[0] : null;
  if (!fila || !Number.isInteger(fila.cerrados) || !Number.isInteger(fila.con_pendientes)) {
    throw new Error(`cerrar_recorridos_vencidos() devolvió algo inesperado: ${JSON.stringify(filas)}`);
  }
  console.log(`cerrar_recorridos_vencidos(): ${fila.cerrados} cerrado(s).`);
  if (fila.con_pendientes > 0) {
    console.log(`Quedan ${fila.con_pendientes} recorrido(s) de días pasados con boletas sin marcar: los resuelve la oficina.`);
  }
} catch (err) {
  fallo(err);
}

for (const [nombre, que] of [
  ['avisar_rutas_abiertas', 'aviso(s)'],
  ['revisar_telefonos_callados', 'teléfono(s) avisado(s) o dado(s) de baja'],
]) {
  try {
    console.log(`${nombre}(): ${await rpc(nombre)} ${que}.`);
  } catch (err) {
    fallo(err);
  }
}
