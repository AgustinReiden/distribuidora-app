#!/usr/bin/env node
/**
 * Gate del bot de Telegram (#1309, #1311, #1454).
 * Falla (exit 1) si:
 *   · a alguien con el resumen diario activo le tocaba uno entre hace 30 horas y
 *     el fin de la gracia (su hora, un día de los suyos) y no le llegó: ni 'ok'
 *     ni 'skipped' en bot_digests_enviados para esa fecha y esa sucursal. La
 *     gracia es de 70 minutos mientras el disparo de pg_cron anda (un 2xx en las
 *     últimas 26 horas, #1454) y de 2 horas si no, porque entonces lo manda el
 *     respaldo de GitHub (auditoria_bot().gracia_minutos);
 *   · el disparo desde la base no anda (#1454, auditoria_digest_cron()): el job
 *     `telegram-digest` de pg_cron no está o está apagado, falta la URL o la
 *     clave en Vault, o en las últimas 24 horas una corrida falló después del
 *     último 2xx (así se apaga apenas el disparo vuelve a andar), la edge
 *     function contestó algo que no es 2xx (un 500, un 403 por clave distinta,
 *     un timeout) o un disparo quedó sin respuesta. El respaldo de GitHub puede
 *     haber mandado el resumen igual: esto avisa que el disparo puntual se cayó.
 *     En la base local (SUPABASE_URL a localhost, gates-locales.sh) Vault está
 *     vacío a propósito: ahí la falta de secretos, y las corridas que fallaron
 *     por eso, son un aviso y no un rojo;
 *   · alguien está suscripto al resumen y no tiene ninguna sucursal activa
 *     asignada: antes recibía la Red, ahora no recibe nada;
 *   · el trigger que sostiene "apagar el bot desde el panel es definitivo" no
 *     está, está deshabilitado, o hay un chat prendido de un perfil que un
 *     admin apagó.
 * Lo lee del RPC auditoria_bot() (migrations/422_el_bot_resumen_numeros_y_apagado) y el disparo,
 * de auditoria_digest_cron() (la migración del #1454; su ensayo, scripts/test-ola3-digest-pg-cron.sql).
 *
 * Por qué existe: el resumen dependía del cron horario de GitHub con la hora
 * exacta, y en 41 días salió 14 sin que nada se pusiera rojo; el workflow del
 * digest termina en verde aunque no mande nada. Y el canje de un código
 * prendía de nuevo a quien el admin había apagado (decisión del dueño, 29/10:
 * apagarlo es definitivo hasta que un admin lo prenda).
 *
 * La ventana de 30 horas es también la de la recuperación (#1387): un resumen que
 * no salió en su día sale al día siguiente, desde la hora de la persona y con su
 * fecha, así que este gate lo ve rojo hasta que llega y verde después. Uno de más
 * de un día atrás no se recupera: decisión del dueño (02/11).
 *
 * Lo que NO ve: un resumen que salió pero llegó mal (eso lo ve el que lo lee);
 * los avisos de atrasados y de vencimientos, que no son diarios ni para todos.
 * El ensayo con datos armados de las dos reglas es scripts/test-bot-1309-1311.sql.
 *
 * Requiere env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY.
 * Uso local:  SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... node scripts/check-bot.mjs
 */
const url = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!url || !key) {
  console.error('Faltan SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY en el entorno.');
  process.exit(2);
}

// `puedeFaltar`: un 404 (la función no existe) devuelve null en vez de cortar.
async function rpc(nombre, { puedeFaltar = false } = {}) {
  const res = await fetch(`${url.replace(/\/$/, '')}/rest/v1/rpc/${nombre}`, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: '{}',
  });
  if (puedeFaltar && res.status === 404) {
    await res.text();
    return null;
  }
  if (!res.ok) {
    console.error(`El RPC ${nombre}() falló: HTTP ${res.status}\n${await res.text()}`);
    process.exit(2);
  }
  return res.json();
}

const r = await rpc('auditoria_bot');
// Si el PR del #1454 se mergea antes de aplicar su migración, esta función todavía no existe: se avisa
// y se sigue con lo demás (el orden es aplicar, cargar Vault, probar y recién ahí mergear).
const cron = await rpc('auditoria_digest_cron', { puedeFaltar: true });
if (cron === null) {
  console.log('⚠️  auditoria_digest_cron() no existe todavía (falta aplicar la migración del #1454): no se mira el disparo de pg_cron.');
}
// La base local de los gates (rpc-local.mjs) no tiene los secretos en Vault, a propósito.
const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/.test(url);
const faltantes = r.digest_faltantes ?? [];
const sinSucursal = r.sin_sucursal ?? [];
const apagado = r.apagado ?? {};

console.log(`Auditoría del bot @ ${r.generado_at}`);
console.log(
  `Suscripciones al resumen (perfil × sucursal): ${r.suscripciones} | ` +
    `faltantes en las últimas 30 h (gracia ${r.gracia_minutos ?? 120} min): ${faltantes.length} | ` +
    `suscriptos sin sucursal: ${sinSucursal.length} | ` +
    `trigger del apagado: ${apagado.trigger_ok ? 'ok' : 'FALTA'} | ` +
    `chats prendidos con marca: ${apagado.chats_prendidos_con_marca}`,
);

const fallas = [];
for (const f of faltantes) {
  fallas.push(
    `${f.nombre ?? f.perfil_id} · ${f.sucursal ?? f.sucursal_id}: no recibió el resumen del ${f.fecha_resumida} ` +
      `(le tocaba ${f.momento}${f.status ? `, quedó en '${f.status}'` : ', sin ninguna marca'})`,
  );
}
for (const s of sinSucursal) {
  fallas.push(`${s.nombre ?? s.perfil_id}: tiene el resumen activo y ninguna sucursal activa asignada, así que no recibe nada`);
}
if (apagado.trigger_ok !== true) {
  fallas.push('trg_bot_usuarios_respeta_apagado no está o está deshabilitado: el canje puede prender a quien apagó un admin');
}
if (Number(apagado.chats_prendidos_con_marca ?? 0) > 0) {
  fallas.push(`${apagado.chats_prendidos_con_marca} chat(s) prendidos de perfiles que un admin apagó`);
}

// El disparo desde la base (#1454). Nunca se imprime una clave: la auditoría no la devuelve.
function mirarDisparo(c) {
  const job = c.job ?? {};
  const avisos = [];
  if (job.existe !== true) {
    fallas.push("pg_cron no tiene el job 'telegram-digest': el resumen depende sólo del cron de GitHub, que llega tarde");
  } else if (job.activo !== true) {
    fallas.push("el job 'telegram-digest' de pg_cron está apagado (cron.job.active = false)");
  }
  if (c.secretos_cargados !== true) {
    const msg =
      "faltan 'telegram_digest_url' o 'telegram_digest_key' en Vault: el disparo de pg_cron falla en cada corrida " +
      '(pasos en la migración del #1454)';
    (local ? avisos : fallas).push(msg);
  }
  const corridas = c.corridas_fallidas ?? [];
  // En la base local, sin secretos, una corrida que cayó a la hora en punto falla por eso: no es rojo.
  if (corridas.length && (c.secretos_cargados === true || !local)) {
    const ultima = corridas[corridas.length - 1];
    fallas.push(
      `${corridas.length} corrida(s) del job 'telegram-digest' fallaron después del último 2xx (últimas 24 h); la última, ${ultima.inicio}: ` +
        String(ultima.mensaje ?? '').split('\n')[0],
    );
  }
  for (const m of c.respuestas_malas ?? []) {
    const que = m.status_code != null ? `HTTP ${m.status_code}` : m.timed_out ? 'timeout' : (m.error ?? 'sin código');
    fallas.push(`el disparo de pg_cron de ${m.disparado_at} recibió ${que} de la edge function telegram-digest`);
  }
  if (Number(c.sin_respuesta ?? 0) > 0) {
    fallas.push(`${c.sin_respuesta} disparo(s) de pg_cron sin respuesta después de 15 minutos: ¿pg_net anda?`);
  }
  console.log(
    `Disparo desde pg_cron: job ${job.existe ? (job.activo ? `activo (${job.schedule})` : 'APAGADO') : 'FALTA'} | ` +
      `Vault: ${c.secretos_cargados ? 'ok' : 'FALTA'} | corridas fallidas desde el último 2xx: ${corridas.length} | ` +
      `respuestas malas 24 h: ${(c.respuestas_malas ?? []).length} | sin respuesta: ${c.sin_respuesta ?? 0} | ` +
      `último 2xx: ${c.ultimo_ok ?? 'nunca'}`,
  );
  for (const a of avisos) console.log(`⚠️  (base local) ${a}`);
}
if (cron) mirarDisparo(cron);

if (fallas.length) {
  console.error('\n❌ El bot no hizo lo que tenía que hacer:');
  for (const f of fallas) console.error(`   · ${f}`);
  console.error(
    '\n   Resumen: lo dispara pg_cron cada hora en punto (cron.job_run_details del job telegram-digest y\n' +
      '   telegram_digest_disparos: ¿corrió?, ¿qué contestó?); el respaldo, gh run list --workflow=telegram-digest.yml.\n' +
      '   bot_digests_enviados.error_meta dice en qué etapa falló un envío.\n' +
      "   Sin marca, en 'error' o en 'enviando' de hace más de 10 minutos (una corrida que murió en el\n" +
      '   medio, #1759), lo reintenta la corrida siguiente; si no salió en su día, sale al día siguiente\n' +
      '   desde la hora de la persona, con su fecha (#1387); más atrás no se recupera.',
  );
  // exitCode y no process.exit(1): con dos fetch, salir de golpe con los sockets abiertos tira una
  // aserción de libuv en Windows (exit 127 en vez de 1).
  process.exitCode = 1;
} else {
  console.log('\n✅ Todos los resúmenes que tocaban salieron, el disparo de pg_cron anda y el apagado del admin se sostiene.');
}
