// Tests de la ola 3 del bot (#1690, tandas 10 y 11): lo de la edge function que
// acompaña a la migración NNN_ola3_bot y lo que no tiene SQL.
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
