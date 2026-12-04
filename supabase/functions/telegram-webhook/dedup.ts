// Dedup de updates de Telegram por update_id.
//
// Telegram reintenta el webhook cuando no recibe 200 a tiempo, y una respuesta
// lenta del LLM alcanza para llegar al timeout. Sin esto, cada reintento se
// reprocesa entero: el mismo mensaje pasa dos veces por el agente y un callback
// de "confirmar pedido" puede intentar crear el pedido dos veces
// (crear_pedido_completo_bot no es idempotente por update).
//
// La marca vive en la base (tabla bot_updates_procesados, mig 248), NO en
// memoria del isolate: Supabase lo recicla entre invocaciones y un reintento
// puede caer en otro isolate, así que un Set en memoria no dedupea nada.

// ORDEN DE DEPLOY (ola 3, #1690): la migración 572_ola3_bot va PRIMERO, obligatorio.
// Esta versión llama `bot_marcar_update` con `p_bot_id`; contra una base sin la
// migración la RPC no existe con esa firma, el dedup cae en su fail-open y cada
// reintento de Telegram se procesa dos veces. Lo mismo, con menos daño, para
// `bot_costo_llm_*` con el chat, `bot_promos_cupo` y
// `bot_consumir_cupo_desconocido`, que también fallan abiertas.

import { getServiceRoleClient } from "../_shared/supabase.ts";

/**
 * El número del bot: lo que va antes de los dos puntos en su token (es público,
 * es el id de usuario del bot; el secreto es lo de después). La marca es por bot
 * (Bot-B15): los update_id de un bot nuevo vuelven a empezar y no son reintentos
 * del anterior. Sin token o con otra forma, 0, como la marca de antes.
 */
export function botIdDelToken(token: string | undefined): number {
  const m = /^(\d{1,15}):/.exec(token ?? "");
  return m ? Number(m[1]) : 0;
}

/**
 * ¿Es la primera vez que vemos este update_id?
 *
 * `true`  → procesalo.
 * `false` → es un reintento de Telegram; respondé 200 y no lo proceses.
 *
 * Fail-OPEN a propósito: si la RPC falla (base caída, red), devolvemos `true`
 * y logueamos. Mejor un duplicado que un mensaje perdido — el duplicado el
 * usuario lo ve y lo puede corregir; el mensaje perdido no deja rastro.
 */
export async function esUpdateNuevo(updateId: number): Promise<boolean> {
  try {
    const supabase = getServiceRoleClient();
    const { data, error } = await supabase.rpc("bot_marcar_update", {
      p_update_id: updateId,
      p_bot_id: botIdDelToken(Deno.env.get("TELEGRAM_BOT_TOKEN")),
    });
    if (error) {
      console.error("telegram-webhook bot_marcar_update error", error);
      return true;
    }
    return data !== false;
  } catch (err) {
    console.error("telegram-webhook bot_marcar_update threw", err);
    return true;
  }
}
