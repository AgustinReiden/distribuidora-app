// Handler HTTP del webhook de Telegram.
//
// Vive separado de index.ts —que sólo hace `serve(handleWebhookRequest)`—
// para que los tests puedan ejercitar el flujo entero sin levantar un
// servidor, e inyectar handlers falsos.
//
// Responsabilidades:
//  1. Aceptar solo POST (Telegram nunca usa otros métodos).
//  2. Validar el secret que configuramos al hacer setWebhook
//     (header X-Telegram-Bot-Api-Secret-Token, comparado en constant-time).
//  3. Descartar los reintentos de Telegram por update_id (mig 248).
//  4. Parsear el JSON del Update y delegar al handler.
//  5. Loguear errores en bot_audit_log para post-mortem.
//  6. SIEMPRE responder 200 OK al final del flujo "happy" (después del
//     check de auth), porque si devolvemos 4xx/5xx Telegram reintenta y
//     se desordena el procesamiento de updates. Errores internos se logean
//     pero igual respondemos 200.

import { logEvent, textoDeDesconocido } from "../_shared/audit.ts";
import { consumirCupoDesconocido } from "../_shared/cupo.ts";
import { getServiceRoleClient } from "../_shared/supabase.ts";
import { resolveUserByTelegramId } from "../_shared/auth.ts";
import { TURNO_AGENTE_MS } from "../_shared/plazos.ts";
import { parseUpdate, timingSafeEqual } from "../_shared/telegram.ts";
import type { TelegramCallbackQuery, TelegramUpdate } from "../_shared/types.ts";
import { handleCallbackQuery, handleUpdate, type OpcionesUpdate } from "./handlers.ts";
import { esUpdateNuevo } from "./dedup.ts";

/**
 * Colaboradores del handler. Existen para que el test pueda observar si el
 * update llegó (o no) al agente; en producción se usan los defaults.
 */
export interface WebhookDeps {
  handleUpdate: (update: TelegramUpdate, opciones?: OpcionesUpdate) => Promise<void>;
  handleCallbackQuery: (cb: TelegramCallbackQuery) => Promise<void>;
  esUpdateNuevo: (updateId: number) => Promise<boolean>;
  /** Bot-B21: el cupo de desconocidos, antes de loguear un update que no se procesa. */
  cupoDesconocido?: (telegramUserId: number) => Promise<boolean>;
  /**
   * Revisión de #1757: si el que escribe está vinculado. En el duplicado y en
   * el error, su texto sólo se tapa en el /vincular (logEvent); el de un no
   * vinculado, además, en todo lo que tiene forma de código.
   */
  esVinculado?: (telegramUserId: number) => Promise<boolean>;
}

const DEFAULT_DEPS: WebhookDeps = {
  handleUpdate,
  handleCallbackQuery,
  esUpdateNuevo,
  cupoDesconocido: async (id) => (await consumirCupoDesconocido(getServiceRoleClient(), id)).ok,
  esVinculado: async (id) => (await resolveUserByTelegramId(id)) !== null,
};

/**
 * El texto para el log del duplicado y del error: el de un vinculado va como
 * vino (logEvent tapa el /vincular); el de quien no resuelve (o si la base no
 * contesta), recortado y con lo que tenga forma de código tapado.
 */
async function textoParaLog(
  deps: WebhookDeps,
  texto: string | null | undefined,
  de: number | undefined,
): Promise<string | null> {
  if (texto == null) return null;
  let vinculado = false;
  if (de !== undefined && deps.esVinculado) {
    try {
      vinculado = await deps.esVinculado(de);
    } catch {
      vinculado = false;
    }
  }
  return vinculado ? texto : textoDeDesconocido(texto);
}

export async function handleWebhookRequest(
  req: Request,
  deps: WebhookDeps = DEFAULT_DEPS,
): Promise<Response> {
  // Bot-B13: el plazo del update arranca acá, al entrar, no después de
  // transcribir: la transcripción y el agente corren dentro del mismo.
  const vence = Date.now() + TURNO_AGENTE_MS;

  if (req.method !== "POST") {
    return new Response("method not allowed", { status: 405 });
  }

  // ---------- 1) Validar secret ---------------------------------------
  const expected = Deno.env.get("TELEGRAM_WEBHOOK_SECRET");
  if (!expected) {
    // Fail-closed: si el secret no está configurado, rechazamos todo.
    console.error("TELEGRAM_WEBHOOK_SECRET not set");
    return new Response("forbidden", { status: 403 });
  }

  // Telegram manda el secret SOLO en el header `X-Telegram-Bot-Api-Secret-Token`
  // cuando configuramos `setWebhook` con `secret_token`. No aceptamos query
  // param: queda en logs/history/error reports y es un anti-pattern para
  // material secreto.
  const headerSecret = req.headers.get("X-Telegram-Bot-Api-Secret-Token") ?? "";
  if (!timingSafeEqual(headerSecret, expected)) {
    return new Response("forbidden", { status: 403 });
  }

  // ---------- 2) Parsear body -----------------------------------------
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return new Response("bad request", { status: 400 });
  }

  const update = parseUpdate(body);

  // ---------- 3) Dedup por update_id ----------------------------------
  // Va ANTES de delegar: el reintento de Telegram trae el mismo update_id y
  // reprocesarlo duplica pedidos. Sólo aplica si el payload traía un
  // update_id parseable; si no, no hay nada por qué dedupear y cae en la
  // rama de "shape no soportado" más abajo.
  if (update && !(await deps.esUpdateNuevo(update.update_id))) {
    try {
      await logEvent({
        telegram_user_id: update.message?.from?.id ?? update.callback_query?.from.id,
        tipo: "duplicado",
        // Bot-B7: el de un no vinculado, recortado y con lo que parezca un
        // código tapado; el de un vinculado, sólo el /vincular (logEvent).
        texto_usuario: await textoParaLog(deps, update.message?.text, update.message?.from?.id),
        resultado_meta: {
          update_id: update.update_id,
          reason: "reintento_de_telegram",
        },
      });
    } catch (auditErr) {
      console.error("telegram-webhook audit duplicado failed", auditErr);
    }
    return new Response("ok");
  }

  // Discriminamos por shape:
  //   - callback_query: usuario tocó un inline keyboard.
  //   - message con text+from: slash command o NL.
  //   - cualquier otro shape (edited_message, channel_post, sin texto, etc.)
  //     se ignora — auditamos para visibilidad.
  if (update?.callback_query) {
    try {
      await deps.handleCallbackQuery(update.callback_query);
    } catch (err) {
      console.error("telegram-webhook callback handler error", err);
      try {
        await logEvent({
          telegram_user_id: update.callback_query.from.id,
          tipo: "error",
          resultado_meta: {
            error: err instanceof Error ? err.message : String(err),
            source: "callback_query",
          },
        });
      } catch (auditErr) {
        console.error("telegram-webhook audit-of-callback-error failed", auditErr);
      }
    }
    return new Response("ok");
  }

  // El handleUpdate acepta message con text, voice o audio. Cualquier otro
  // shape (edited_message, channel_post, sticker, etc.) lo descartamos
  // como unsupported.
  const msg = update?.message;
  const hasContent = !!(msg?.text || msg?.voice || msg?.audio);
  if (!msg || !hasContent || !msg.from) {
    // Bot-B21: el log de un update que no se procesa también gasta el cupo de
    // desconocidos (contador aparte del de los vinculados). Pasado, ni se loguea.
    const de = msg?.from?.id;
    // Revisión de #1757: un update sin `from` (edited_message, channel_post,
    // my_chat_member…) no se loguea: no hay a quién ponerle el cupo.
    if (de === undefined) return new Response("ok");
    if (deps.cupoDesconocido && !(await deps.cupoDesconocido(de))) {
      return new Response("ok");
    }
    try {
      await logEvent({
        telegram_user_id: msg?.from?.id,
        tipo: "mensaje",
        texto_usuario: null,
        resultado_meta: {
          reason: "unsupported_update_shape",
          raw_keys: body && typeof body === "object"
            ? Object.keys(body as Record<string, unknown>)
            : [],
        },
      });
    } catch (auditErr) {
      console.error("telegram-webhook audit dropped-update failed", auditErr);
    }
    return new Response("ok");
  }

  // ---------- 4) Handler con catch defensivo --------------------------
  try {
    await deps.handleUpdate(update, { vence });
  } catch (err) {
    console.error("telegram-webhook handler error", err);
    try {
      await logEvent({
        telegram_user_id: msg.from!.id,
        tipo: "error",
        texto_usuario: await textoParaLog(deps, msg.text, msg.from!.id),
        resultado_meta: { error: err instanceof Error ? err.message : String(err) },
      });
    } catch (auditErr) {
      console.error("telegram-webhook audit-of-error failed", auditErr);
    }
  }

  return new Response("ok");
}
