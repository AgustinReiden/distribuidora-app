// Tests de la ola 3 del bot (#1690, tandas 10 y 11): lo de la edge function que
// acompaña a la migración 572_ola3_bot y lo que no tiene SQL.
// Correr con: deno task test (desde supabase/functions/).
//
//   B15    · el dedup marca el update con el número del bot.
//   B16    · Confirmar lleva el total del borrador y un renglón del server.
//   B13    · Telegram tiene plazo propio.
//   SEG-06 · sin sucursal activa no se opera, tampoco el admin.
//   PRM-6  · la vista previa conoce el cupo de una promo con límite.

import { assert, assertEquals, assertStringIncludes } from "std/assert/mod.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { _setServiceRoleClientForTests } from "../_shared/supabase.ts";
import { _clearToolsForTests, _resetRegisterFlagForTests } from "../_shared/tools/index.ts";
import { clearCommandsForTests } from "../telegram-webhook/commands/router.ts";
import { botIdDelToken, esUpdateNuevo } from "../telegram-webhook/dedup.ts";
import { buildKeyboardForContext, textoConfirmacionPedido } from "../_shared/telegram-keyboards.ts";
import { sendMessage } from "../_shared/telegram.ts";
import { promosSinCupo } from "../_shared/tools/preventista/previsualizar_pedido.ts";
import type { TelegramUpdate } from "../_shared/types.ts";
import { TEXTO_LOG_MAX, textoDeDesconocido } from "../_shared/audit.ts";
import { MENSAJE_CUPO_DESCONOCIDO } from "../_shared/cupo.ts";
import { handleWebhookRequest } from "../telegram-webhook/request.ts";
import { callGemini, GeminiError } from "../_shared/gemini/client.ts";
import { GroqTranscriber } from "../_shared/transcribe/groq.ts";
import { cierreTrasFalloDeEnvio } from "../telegram-digest/marca.ts";

// ----------------------------------------------------------------------------
// B15 · el dedup por bot
// ----------------------------------------------------------------------------

Deno.test("B15 · botIdDelToken: el número antes de los dos puntos; sin esa forma, 0", () => {
  assertEquals(botIdDelToken("123456789:AAE-secreto"), 123456789);
  assertEquals(botIdDelToken("sin-forma"), 0);
  assertEquals(botIdDelToken(undefined), 0);
  assertEquals(botIdDelToken(":AAE"), 0);
});

Deno.test("B15 · esUpdateNuevo manda el número del bot", async () => {
  const llamadas: Array<Record<string, unknown>> = [];
  const client = {
    rpc(_fn: string, params: Record<string, unknown>) {
      llamadas.push(params);
      return Promise.resolve({ data: true, error: null });
    },
  };
  _setServiceRoleClientForTests(client as never);
  Deno.env.set("TELEGRAM_BOT_TOKEN", "987654:secreto");
  try {
    assertEquals(await esUpdateNuevo(55), true);
    assertEquals(llamadas, [{ p_update_id: 55, p_bot_id: 987654 }]);
  } finally {
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
    _setServiceRoleClientForTests(null);
  }
});

// ----------------------------------------------------------------------------
// B16 · Confirmar con lo del borrador
// ----------------------------------------------------------------------------

Deno.test("B16 · el botón de Confirmar lleva el total y el renglón lo escribe el server", () => {
  const ctx = {
    kind: "pedido_confirmacion" as const,
    confirmacion_id: "11111111-2222-3333-4444-555555555555",
    total: 12345,
    cliente_nombre: "Almacén Ejemplo",
  };
  const kb = buildKeyboardForContext(ctx)!;
  const boton = kb.inline_keyboard[0][0];
  assertStringIncludes(boton.text, "Confirmar");
  assertStringIncludes(boton.text, "12.345");
  assertEquals(boton.callback_data, `v1:pedido_confirmar:${ctx.confirmacion_id}`);
  const texto = textoConfirmacionPedido(ctx);
  assertStringIncludes(texto, "Almacén Ejemplo");
  assertStringIncludes(texto, "12.345");
});

// ----------------------------------------------------------------------------
// B13 · plazo de Telegram
// ----------------------------------------------------------------------------

Deno.test("B13 · sendMessage va con un plazo (AbortSignal)", async () => {
  const original = globalThis.fetch;
  let signal: AbortSignal | null | undefined;
  globalThis.fetch = ((_u: string | URL | Request, init?: RequestInit) => {
    signal = init?.signal;
    return Promise.resolve(new Response(JSON.stringify({ ok: true, result: { message_id: 1 } })));
  }) as typeof fetch;
  Deno.env.set("TELEGRAM_BOT_TOKEN", "1:t");
  try {
    await sendMessage(1, "hola");
    assert(signal instanceof AbortSignal);
  } finally {
    globalThis.fetch = original;
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

// ----------------------------------------------------------------------------
// SEG-06 · sin sucursal activa
// ----------------------------------------------------------------------------

function mockSinSucursal(rol: string) {
  const consultas: string[] = [];
  const rpcs: string[] = [];
  const builder = (table: string) => {
    consultas.push(table);
    // deno-lint-ignore no-explicit-any
    const b: any = {
      insert: () => Promise.resolve({ error: null }),
      select: () => b,
      eq: () => b,
      ilike: () => b,
      or: () => b,
      order: () => b,
      limit: () => b,
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
      // deno-lint-ignore no-explicit-any
      then: (f?: (v: any) => any, r?: (e: any) => any) =>
        Promise.resolve({ data: [], error: null, count: 0 }).then(f, r),
    };
    return b;
  };
  const client = {
    from: builder,
    rpc(fn: string) {
      rpcs.push(fn);
      if (fn === "bot_resolver_usuario") {
        return Promise.resolve({
          data: {
            ok: true,
            perfil_id: "11111111-1111-1111-1111-111111111111",
            rol,
            nombre: "Tito",
            sucursal_id: null,
            activo: true,
          },
          error: null,
        });
      }
      if (fn === "bot_consumir_cupo") return Promise.resolve({ data: { ok: true }, error: null });
      return Promise.resolve({ data: null, error: null });
    },
  };
  _setServiceRoleClientForTests(client as never);
  return { consultas, rpcs };
}

function mockFetch() {
  const original = globalThis.fetch;
  const sent: Array<{ method: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    sent.push({ method: String(input).split("/").pop() ?? "", body: init?.body ? JSON.parse(init.body as string) : {} });
    return Promise.resolve(new Response(JSON.stringify({ ok: true, result: { message_id: 1 } })));
  }) as typeof fetch;
  return { sent, restore: () => (globalThis.fetch = original) };
}

async function handlersFrescos() {
  _clearToolsForTests();
  _resetRegisterFlagForTests();
  clearCommandsForTests();
  const mod = await import("../telegram-webhook/handlers.ts");
  mod._resetBootForTests();
  return mod;
}

function mensaje(text: string): TelegramUpdate {
  return {
    update_id: 1,
    message: {
      message_id: 1,
      date: 1700000000,
      chat: { id: 555, type: "private" },
      from: { id: 999, is_bot: false, first_name: "Tito" },
      text,
    },
  };
}

Deno.test("SEG-06 · un admin sin sucursal activa no consulta: se le dice por qué", async () => {
  const mod = await handlersFrescos();
  const { consultas, rpcs } = mockSinSucursal("admin");
  const f = mockFetch();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "1:t");
  try {
    await mod.handleUpdate(mensaje("/producto coca"));
    await mod.handleUpdate(mensaje("¿cuánto stock hay de coca?"));
    const textos = f.sent.filter((s) => s.method === "sendMessage").map((s) => String(s.body.text));
    assertEquals(textos, [mod.MENSAJE_SIN_SUCURSAL, mod.MENSAJE_SIN_SUCURSAL]);
    assertEquals(consultas.includes("productos"), false);
    assertEquals(rpcs.includes("bot_consumir_cupo"), false);
  } finally {
    f.restore();
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
    _setServiceRoleClientForTests(null);
  }
});

Deno.test("SEG-06 · sin sucursal, /ayuda y /start siguen andando", async () => {
  const mod = await handlersFrescos();
  mockSinSucursal("admin");
  const f = mockFetch();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "1:t");
  try {
    await mod.handleUpdate(mensaje("/ayuda"));
    const textos = f.sent.filter((s) => s.method === "sendMessage").map((s) => String(s.body.text));
    assertEquals(textos.length, 1);
    assert(textos[0] !== mod.MENSAJE_SIN_SUCURSAL);
    assertStringIncludes(textos[0], "/ayuda");
    assertEquals(mod.comandoSinSucursal("/start"), true);
    assertEquals(mod.comandoSinSucursal("/desvincular"), true);
    assertEquals(mod.comandoSinSucursal("/producto coca"), false);
    assertEquals(mod.comandoSinSucursal("hola"), false);
  } finally {
    f.restore();
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
    _setServiceRoleClientForTests(null);
  }
});

Deno.test("SEG-06 · sin sucursal, un botón que consulta no corre", async () => {
  const mod = await handlersFrescos();
  const { rpcs } = mockSinSucursal("admin");
  const f = mockFetch();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "1:t");
  try {
    await mod.handleCallbackQuery({
      id: "cb-1",
      from: { id: 999, is_bot: false, first_name: "Tito" },
      message: { message_id: 1, date: 1700000000, chat: { id: 555, type: "private" } },
      data: "v1:cliente:10",
      chat_instance: "x",
    } as never);
    const respuesta = f.sent.find((s) => s.method === "answerCallbackQuery")!;
    assertEquals(respuesta.body.text, mod.MENSAJE_SIN_SUCURSAL);
    assertEquals(rpcs.filter((r) => r !== "bot_resolver_usuario").length, 0);
  } finally {
    f.restore();
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
    _setServiceRoleClientForTests(null);
  }
});

// ----------------------------------------------------------------------------
// PRM-6 · el cupo de las promos con límite
// ----------------------------------------------------------------------------

function sbCupo(cupo: unknown, error: { message: string } | null = null) {
  const llamadas: Array<{ fn: string; params: Record<string, unknown> }> = [];
  const client = {
    rpc(fn: string, params: Record<string, unknown>) {
      llamadas.push({ fn, params });
      return Promise.resolve({ data: error ? null : cupo, error });
    },
  };
  return { client: client as unknown as SupabaseClient, llamadas };
}

const RESUMEN = [
  { cantidad: 12, es_bonificacion: false, promo_nombre: undefined },
  { cantidad: 2, es_bonificacion: true, promo_nombre: "Promo 12+2" },
  { cantidad: 1, es_bonificacion: true, promo_nombre: "Promo 12+2" },
];
const PROMOS = [null, 7, 7];

Deno.test("PRM-6 · el regalo que no entra en el cupo se avisa, con las partes sumadas", async () => {
  const { client, llamadas } = sbCupo([{ promocion_id: 7, limite_usos: 10, usos: 8, quedan: 2 }]);
  const r = await promosSinCupo(client, 3, RESUMEN, PROMOS);
  assertEquals(llamadas, [{ fn: "bot_promos_cupo", params: { p_sucursal_id: 3 } }]);
  assertEquals(r, [{ promocion_id: 7, nombre: "Promo 12+2", quedan: 2, lleva: 3 }]);
});

Deno.test("PRM-6 · si entra, o si la base no contesta, no se frena", async () => {
  assertEquals(await promosSinCupo(sbCupo([{ promocion_id: 7, quedan: 3 }]).client, 3, RESUMEN, PROMOS), []);
  assertEquals(await promosSinCupo(sbCupo(null, { message: "caída" }).client, 3, RESUMEN, PROMOS), []);
  // Sin regalos ni siquiera pregunta.
  const { client, llamadas } = sbCupo([]);
  assertEquals(await promosSinCupo(client, 3, [RESUMEN[0]], [null]), []);
  assertEquals(llamadas.length, 0);
});

// ----------------------------------------------------------------------------
// Revisión de #1757
// ----------------------------------------------------------------------------

/** Mock para los caminos del no vinculado: registra RPCs e inserts; el cupo de desconocidos, agotado. */
function mockDesconocido(
  cupoOk = false,
  avisos: boolean[] = [],
  /** El cupo de /vincular (la fila en negativo): por defecto, libre. */
  vincular: { ok: boolean; avisar?: boolean }[] = [],
) {
  const rpcs: string[] = [];
  const claves: number[] = [];
  const inserts: Array<{ table: string; row: Record<string, unknown> }> = [];
  const builder = (table: string) => {
    // deno-lint-ignore no-explicit-any
    const b: any = {
      insert(row: Record<string, unknown>) {
        inserts.push({ table, row });
        return Promise.resolve({ error: null });
      },
      select: () => b,
      eq: () => b,
      maybeSingle: () => Promise.resolve({ data: null, error: null }),
    };
    return b;
  };
  const client = {
    from: builder,
    rpc(fn: string, params: Record<string, unknown> = {}) {
      rpcs.push(fn);
      if (fn === "bot_resolver_usuario") {
        return Promise.resolve({ data: { ok: false, motivo: "no_vinculado" }, error: null });
      }
      if (fn === "bot_consumir_cupo_desconocido") {
        const clave = Number(params.p_telegram_user_id);
        claves.push(clave);
        if (clave < 0) {
          const v = vincular.shift() ?? { ok: true };
          return Promise.resolve({
            data: v.ok ? { ok: true } : { ok: false, motivo: "por_dia", ...(v.avisar ? { avisar: true } : {}) },
            error: null,
          });
        }
        const avisar = avisos.shift() === true;
        return Promise.resolve({
          data: cupoOk ? { ok: true } : { ok: false, motivo: "por_minuto", ...(avisar ? { avisar } : {}) },
          error: null,
        });
      }
      if (fn === "canjear_codigo_vinculacion_bot") {
        return Promise.resolve({ data: { ok: false, error: "no_encontrado" }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
  };
  _setServiceRoleClientForTests(client as never);
  return { rpcs, inserts, claves };
}

Deno.test("B7 · textoDeDesconocido recorta y tapa lo que tiene forma de código", () => {
  assertEquals(textoDeDesconocido("ABCD2345"), "AB******");
  assertEquals(textoDeDesconocido("hola K7QX2M9P chau"), "hola K7****** chau");
  assertEquals(textoDeDesconocido("hola, quiero vincularme"), "hola, quiero vincularme");
  assertEquals(textoDeDesconocido("x".repeat(600)).length, TEXTO_LOG_MAX);
});

Deno.test("B21 · /vincular pasa aunque el cupo de desconocidos esté agotado (usa el suyo)", async () => {
  const mod = await handlersFrescos();
  const { rpcs, claves } = mockDesconocido(false);
  const f = mockFetch();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "1:t");
  try {
    await mod.handleUpdate(mensaje("/vincular ABCD2345"));
    assert(rpcs.includes("canjear_codigo_vinculacion_bot"));
    // Su propio contador: la fila en negativo, no la del cupo de desconocidos.
    assertEquals(claves, [-999]);
    assertEquals(f.sent.filter((s) => s.method === "sendMessage").length, 1);
  } finally {
    f.restore();
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
    _setServiceRoleClientForTests(null);
  }
});

Deno.test("B21 · en un grupo, pasado el cupo de desconocidos, ni se loguea", async () => {
  const mod = await handlersFrescos();
  const { inserts } = mockDesconocido(false);
  const f = mockFetch();
  try {
    const u = mensaje("hola");
    u.message!.chat = { id: -100, type: "group" } as never;
    await mod.handleUpdate(u);
    assertEquals(inserts.filter((i) => i.table === "bot_audit_log").length, 0);
  } finally {
    f.restore();
    _setServiceRoleClientForTests(null);
  }
});

Deno.test("B21 · un callback inventado, pasado el cupo, no se loguea", async () => {
  const mod = await handlersFrescos();
  const { inserts } = mockDesconocido(false);
  const f = mockFetch();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "1:t");
  try {
    await mod.handleCallbackQuery({
      id: "cb-x",
      from: { id: 999, is_bot: false, first_name: "Tito" },
      message: { message_id: 1, date: 1700000000, chat: { id: 555, type: "private" } },
      data: "basura",
      chat_instance: "x",
    } as never);
    assertEquals(inserts.filter((i) => i.table === "bot_audit_log").length, 0);
  } finally {
    f.restore();
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
    _setServiceRoleClientForTests(null);
  }
});

function pedido(body: unknown): Request {
  return new Request("http://x/", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "s" },
    body: JSON.stringify(body),
  });
}

Deno.test("B21 · request: un update sin texto, pasado el cupo, no se loguea; B13 · el plazo arranca al entrar", async () => {
  const { inserts } = mockDesconocido(false);
  Deno.env.set("TELEGRAM_WEBHOOK_SECRET", "s");
  let vence: number | undefined;
  const antes = Date.now();
  try {
    const deps = {
      handleUpdate: (_u: TelegramUpdate, o?: { vence?: number }) => {
        vence = o?.vence;
        return Promise.resolve();
      },
      handleCallbackQuery: () => Promise.resolve(),
      esUpdateNuevo: () => Promise.resolve(true),
      cupoDesconocido: () => Promise.resolve(false),
    };
    await handleWebhookRequest(
      pedido({ update_id: 1, message: { message_id: 1, date: 1, chat: { id: 5, type: "private" }, from: { id: 9, is_bot: false, first_name: "X" }, sticker: {} } }),
      deps,
    );
    assertEquals(inserts.filter((i) => i.table === "bot_audit_log").length, 0);
    await handleWebhookRequest(
      pedido({ update_id: 2, message: { message_id: 2, date: 1, chat: { id: 5, type: "private" }, from: { id: 9, is_bot: false, first_name: "X" }, text: "hola" } }),
      deps,
    );
    assert(vence !== undefined && vence >= antes + 90_000 && vence <= Date.now() + 100_000);
  } finally {
    Deno.env.delete("TELEGRAM_WEBHOOK_SECRET");
    _setServiceRoleClientForTests(null);
  }
});

Deno.test("B13 · callGemini: sin tiempo no llama; con un 500 y sin tiempo para esperar, no reintenta", async () => {
  Deno.env.set("GEMINI_API_KEY", "g");
  const original = globalThis.fetch;
  let llamadas = 0;
  globalThis.fetch = (() => {
    llamadas++;
    return Promise.resolve(new Response("caído", { status: 500 }));
  }) as typeof fetch;
  try {
    const req = { contents: [{ role: "user" as const, parts: [{ text: "hola" }] }] };
    const e1 = await callGemini(req, { vence: Date.now() + 500 }).catch((e) => e);
    assert(e1 instanceof GeminiError && e1.status === 408);
    assertEquals(llamadas, 0);
    const e2 = await callGemini(req, { vence: Date.now() + 2_300 }).catch((e) => e);
    assert(e2 instanceof GeminiError && e2.status === 500);
    assertEquals(llamadas, 1);
  } finally {
    globalThis.fetch = original;
    Deno.env.delete("GEMINI_API_KEY");
  }
});

Deno.test("B13 · el transcriptor corre dentro del plazo del update", async () => {
  Deno.env.set("GROQ_API_KEY", "k");
  const original = globalThis.fetch;
  let llamadas = 0;
  globalThis.fetch = (() => {
    llamadas++;
    return Promise.resolve(new Response("hola"));
  }) as typeof fetch;
  try {
    const err = await new GroqTranscriber().transcribe(new Uint8Array([1]), "audio/ogg", { vence: Date.now() + 100 })
      .catch((e) => e);
    assertEquals((err as Error).name, "TimeoutError");
    assertEquals(llamadas, 0);
  } finally {
    globalThis.fetch = original;
    Deno.env.delete("GROQ_API_KEY");
  }
});

Deno.test("B12/B13 · un envío vencido por plazo sale como TimeoutError y no se cierra como 'error'", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (() => Promise.reject(new DOMException("se venció", "TimeoutError"))) as typeof fetch;
  Deno.env.set("TELEGRAM_BOT_TOKEN", "1:t");
  try {
    const err = await sendMessage(1, "hola").catch((e) => e);
    assertEquals((err as Error).name, "TimeoutError");
    assertEquals(cierreTrasFalloDeEnvio(err), null);
    assertEquals(cierreTrasFalloDeEnvio(new Error("Telegram sendMessage failed (status 403, code 403)")), "skipped");
    assertEquals(cierreTrasFalloDeEnvio(new Error("otra cosa")), "error");
    // Revisión de #1758: «chat not found» (nunca abrió el chat) es como el 403.
    assertEquals(
      cierreTrasFalloDeEnvio(new Error("Telegram sendMessage failed (status 400, code 400): Bad Request: chat not found")),
      "skipped",
    );
    // Otro 400 se sigue reintentando.
    assertEquals(
      cierreTrasFalloDeEnvio(new Error("Telegram sendMessage failed (status 400, code 400): Bad Request: can't parse entities")),
      "error",
    );
  } finally {
    globalThis.fetch = original;
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

// Decisión del dueño (03/12): al pasarse, UN aviso por ventana y después silencio.
Deno.test("B21 · el no vinculado que se pasa recibe un solo aviso por ventana, sin log", async () => {
  const mod = await handlersFrescos();
  // La base dice `avisar` sólo al primero que se pasa en la ventana.
  const { inserts } = mockDesconocido(false, [true, false, false]);
  const f = mockFetch();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "1:t");
  try {
    await mod.handleUpdate(mensaje("hola"));
    await mod.handleUpdate(mensaje("hola?"));
    await mod.handleUpdate(mensaje("holaaa"));
    const textos = f.sent.filter((s) => s.method === "sendMessage").map((s) => String(s.body.text));
    assertEquals(textos, [MENSAJE_CUPO_DESCONOCIDO]);
    assertEquals(inserts.filter((i) => i.table === "bot_audit_log").length, 0);
  } finally {
    f.restore();
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
    _setServiceRoleClientForTests(null);
  }
});

// Revisión de #1757: /vincular tiene su cupo propio; pasado, un aviso y después silencio, sin log.
Deno.test("B21 · /vincular pasado su cupo: un aviso, sin canje ni log, y después silencio", async () => {
  const mod = await handlersFrescos();
  const { rpcs, inserts } = mockDesconocido(true, [], [{ ok: false, avisar: true }, { ok: false }]);
  const f = mockFetch();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "1:t");
  try {
    await mod.handleUpdate(mensaje("/vincular ABCD2345"));
    await mod.handleUpdate(mensaje("/vincular ABCD2346"));
    const textos = f.sent.filter((s) => s.method === "sendMessage").map((s) => String(s.body.text));
    assertEquals(textos, [MENSAJE_CUPO_DESCONOCIDO]);
    assertEquals(rpcs.includes("canjear_codigo_vinculacion_bot"), false);
    assertEquals(inserts.filter((i) => i.table === "bot_audit_log").length, 0);
  } finally {
    f.restore();
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
    _setServiceRoleClientForTests(null);
  }
});

Deno.test("request · un update sin from (edited_message) no se loguea", async () => {
  const { inserts } = mockDesconocido(true);
  Deno.env.set("TELEGRAM_WEBHOOK_SECRET", "s");
  try {
    const deps = {
      handleUpdate: () => Promise.resolve(),
      handleCallbackQuery: () => Promise.resolve(),
      esUpdateNuevo: () => Promise.resolve(true),
      cupoDesconocido: () => Promise.resolve(true),
    };
    await handleWebhookRequest(
      pedido({ update_id: 3, edited_message: { message_id: 1, date: 1, chat: { id: 5, type: "private" }, text: "x" } }),
      deps,
    );
    await handleWebhookRequest(pedido({ update_id: 4, my_chat_member: { chat: { id: 5 } } }), deps);
    assertEquals(inserts.filter((i) => i.table === "bot_audit_log").length, 0);
  } finally {
    Deno.env.delete("TELEGRAM_WEBHOOK_SECRET");
    _setServiceRoleClientForTests(null);
  }
});

Deno.test("request · en el duplicado, a un vinculado sólo se le tapa el /vincular; a un desconocido, todo código", async () => {
  const { inserts } = mockDesconocido(true);
  Deno.env.set("TELEGRAM_WEBHOOK_SECRET", "s");
  const update = (id: number, text: string) => ({
    update_id: id,
    message: { message_id: id, date: 1, chat: { id: 5, type: "private" }, from: { id: 9, is_bot: false, first_name: "X" }, text },
  });
  const deps = (vinculado: boolean) => ({
    handleUpdate: () => Promise.resolve(),
    handleCallbackQuery: () => Promise.resolve(),
    esUpdateNuevo: () => Promise.resolve(false),
    cupoDesconocido: () => Promise.resolve(true),
    esVinculado: () => Promise.resolve(vinculado),
  });
  try {
    await handleWebhookRequest(pedido(update(5, "stock de GASEOSAS")), deps(true));
    await handleWebhookRequest(pedido(update(6, "/vincular ABCD2345")), deps(true));
    await handleWebhookRequest(pedido(update(7, "stock de GASEOSAS")), deps(false));
    const textos = inserts.filter((i) => i.table === "bot_audit_log").map((i) => i.row.texto_usuario);
    assertEquals(textos, ["stock de GASEOSAS", "/vincular AB******", "stock de GA******"]);
  } finally {
    Deno.env.delete("TELEGRAM_WEBHOOK_SECRET");
    _setServiceRoleClientForTests(null);
  }
});
