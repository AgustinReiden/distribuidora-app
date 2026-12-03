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
  | { ok: false; motivo: "por_minuto" | "por_dia" };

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
 * falla); sólo cambian los topes. Quien se pasa no recibe respuesta ni queda
 * en el log: contestar o auditar es justo lo que el tope evita.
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
  );
}

async function consumir(
  supabase: SupabaseClient,
  telegram_user_id: number,
  maxPorMinuto: number,
  maxPorDia: number,
): Promise<ResultadoCupo> {
  const { data, error } = await supabase.rpc("bot_consumir_cupo", {
    p_telegram_user_id: telegram_user_id,
    p_max_por_minuto: maxPorMinuto,
    p_max_por_dia: maxPorDia,
  });
  if (error) {
    console.error("[cupo] bot_consumir_cupo falló, se deja pasar:", error.message);
    return { ok: true };
  }
  const r = (data ?? {}) as { ok?: unknown; motivo?: unknown };
  if (r.ok === false) {
    return { ok: false, motivo: r.motivo === "por_dia" ? "por_dia" : "por_minuto" };
  }
  return { ok: true };
}

export function mensajeCupoAgotado(motivo: "por_minuto" | "por_dia"): string {
  return motivo === "por_dia"
    ? `Llegaste al máximo de ${CUPO_POR_DIA} consultas por hoy. Mañana se renueva. ` +
      "Los comandos y botones (/ayuda) siguen funcionando."
    : "Vas muy rápido: esperá un minuto y volvé a preguntar.";
}
