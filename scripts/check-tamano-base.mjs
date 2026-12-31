#!/usr/bin/env node
/**
 * El tamaño de la base contra el tope del plan (auditoría 2026-12, 13-3; decisión del dueño del 29/12).
 *
 * El plan de Supabase da 500 MB y los comparten dos bases: ésta y la de otra app, que desde acá no se puede
 * medir. Para ésa se apartan 70 MB fijos; si crece, se cambia el número de abajo. Rojo (exit 1) desde los
 * 400 MB sumados, con tiempo para depurar. Si no se pudo medir, exit 2: no saber no es estar bien.
 *
 * Requiere env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY. Llama a tamano_de_la_base(), que suma todas las
 * bases del proyecto.
 */
const MB = 1_000_000;
const TOPE_MB = 500;
const AVISO_MB = 400;
const OTRA_BASE_MB = 70;

const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!url || !key) {
  console.error('Faltan SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY en el entorno.');
  process.exit(2);
}

const res = await fetch(`${url.replace(/\/$/, '')}/rest/v1/rpc/tamano_de_la_base`, {
  method: 'POST',
  headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
  body: '{}',
});
const bytes = res.ok ? await res.json().catch(() => null) : null;
// process.exitCode y no process.exit(): con la conexión todavía cerrándose, Node se cae en Windows con otro código.
if (!Number.isFinite(bytes) || bytes <= 0) {
  console.error(`No se pudo medir la base: tamano_de_la_base() respondió HTTP ${res.status} (${JSON.stringify(bytes)}).`);
  process.exitCode = 2;
} else {
  // Para arriba: con 329,6 MB no se dice «329, todo bien» justo antes del aviso.
  const mb = Math.ceil(bytes / MB);
  const total = mb + OTRA_BASE_MB;
  const cuenta = `La base ocupa ${mb} MB y para la otra del mismo plan se cuentan ${OTRA_BASE_MB} MB: ${total} MB de ${TOPE_MB} MB.`;
  if (total >= AVISO_MB) {
    console.log(`::error title=La base se está llenando::${cuenta} Al pasar los ${TOPE_MB}, Supabase puede cortar el servicio.`);
    process.exitCode = 1;
  } else {
    console.log(`✅ ${cuenta} El aviso salta en ${AVISO_MB} MB.`);
  }
}
