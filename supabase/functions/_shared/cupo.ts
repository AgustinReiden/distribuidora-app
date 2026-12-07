// Cupo de uso por chat (mig 296).
//
// Cada mensaje que llega al modelo —texto libre o nota de voz— cuesta plata.
// Sin tope, un usuario vinculado (o un script con su chat) puede disparar
// llamadas sin límite. Los comandos y botones no pasan por el modelo y no
// cuentan.
//
// Los límites son constantes técnicas, no política comercial: por eso viven
// acá y no en `politicas_comerciales`. Alcanzan holgado para el uso real
// (unas 15 consultas por día por persona en el escenario alto).

import type { SupabaseClient } from "@supabase/supabase-js";

export const CUPO_POR_MINUTO = 10;
export const CUPO_POR_DIA = 150;

// Cupo de quien NO está vinculado (Bot-B21, #1690). Cada mensaje suyo escribía
// una fila en `bot_audit_log` (hasta 4096 caracteres) y disparaba una
// invocación, sin tope. Alcanza de sobra para quien se equivoca al tipear el
// código de /vincular.
export const CUPO_DESCONOCIDO_POR_MINUTO = 3;
export const CUPO_DESCONOCIDO_POR_DIA = 20;

export type ResultadoCupo =
  | { ok: true }
  /**
   * `avisar` (sólo el de desconocidos): es el primer mensaje que se pasa en su
   * ventana (el minuto o el día) y recibe el aviso; los demás, silencio.
   */
  | { ok: false; motivo: "por_minuto" | "por_dia"; avisar?: boolean };

/**
 * Bot-B21, decisión del dueño (03/12): lo que recibe un no vinculado, UNA vez
 * por ventana, cuando se pasa del cupo.
 */
export const MENSAJE_CUPO_DESCONOCIDO = "Demasiados mensajes, probá más tarde.";

/**
 * Consume una unidad del cupo del chat. Si la RPC falla, deja pasar: el
 * cupo protege el costo, no la seguridad, y no vale la pena dejar al usuario
 * sin respuesta por un error de infraestructura. El error queda en el log.
 */
export function consumirCupo(
  supabase: SupabaseClient,
  telegram_user_id: number,
): Promise<ResultadoCupo> {
  return consumir(supabase, telegram_user_id, CUPO_POR_MINUTO, CUPO_POR_DIA);
}

/**
 * Cupo propio de un chat no vinculado. Mismo contrato (fail-open si la RPC
 * falla); cambian los topes y el contador, que va aparte
 * (`bot_consumir_cupo_desconocido`, mig 572_ola3_bot): con el de los
 * vinculados, lo que alguien mandaba antes de vincularse le gastaba el cupo
 * del día. Quien se pasa no queda en el log y recibe UNA vez por ventana
 * MENSAJE_CUPO_DESCONOCIDO (`avisar`, decisión del dueño 03/12); después,
 * silencio. `/vincular` no pasa por acá: tiene su propio freno de intentos.
 */
export function consumirCupoDesconocido(
  supabase: SupabaseClient,
  telegram_user_id: number,
): Promise<ResultadoCupo> {
  return consumir(
    supabase,
    telegram_user_id,
    CUPO_DESCONOCIDO_POR_MINUTO,
    CUPO_DESCONOCIDO_POR_DIA,
    "bot_consumir_cupo_desconocido",
  );
}

// Cupo de `/vincular` (revisión de #1757): pasa aunque el cupo de desconocidos
// esté agotado, pero no sin tope, porque cada intento escribe filas en el log.
// Más holgado que el de desconocidos: alcanza para equivocarse tipeando el
// código varias veces (el canje tiene además su propio bloqueo, mig 237).
export const CUPO_VINCULAR_POR_MINUTO = 3;
export const CUPO_VINCULAR_POR_DIA = 10;

/**
 * El cupo de `/vincular`, en la misma tabla que el de desconocidos
 * (`bot_cupo_desconocido`) con su propia fila: la clave es el id de Telegram
 * en negativo (los de usuario son positivos), así no se mezcla con el otro
 * contador y no hace falta SQL nuevo. Pasado, sin log ni respuesta, salvo el
 * aviso único de la ventana (`avisar`).
 */
export function consumirCupoVincular(
  supabase: SupabaseClient,
  telegram_user_id: number,
): Promise<ResultadoCupo> {
  return consumir(
    supabase,
    -Math.abs(telegram_user_id),
    CUPO_VINCULAR_POR_MINUTO,
    CUPO_VINCULAR_POR_DIA,
    "bot_consumir_cupo_desconocido",
  );
}

async function consumir(
  supabase: SupabaseClient,
  telegram_user_id: number,
  maxPorMinuto: number,
  maxPorDia: number,
  rpc = "bot_consumir_cupo",
): Promise<ResultadoCupo> {
  const { data, error } = await supabase.rpc(rpc, {
    p_telegram_user_id: telegram_user_id,
    p_max_por_minuto: maxPorMinuto,
    p_max_por_dia: maxPorDia,
  });
  if (error) {
    console.error(`[cupo] ${rpc} falló, se deja pasar:`, error.message);
    return { ok: true };
  }
  const r = (data ?? {}) as { ok?: unknown; motivo?: unknown; avisar?: unknown };
  if (r.ok === false) {
    return {
      ok: false,
      motivo: r.motivo === "por_dia" ? "por_dia" : "por_minuto",
      ...(r.avisar === true ? { avisar: true } : {}),
    };
  }
  return { ok: true };
}

export function mensajeCupoAgotado(motivo: "por_minuto" | "por_dia"): string {
  return motivo === "por_dia"
    ? `Llegaste al máximo de ${CUPO_POR_DIA} consultas por hoy. Mañana se renueva. ` +
      "Los comandos y botones (/ayuda) siguen funcionando."
    : "Vas muy rápido: esperá un minuto y volvé a preguntar.";
}
