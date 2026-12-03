// Tests de la ola 3 del bot (#1690, tanda 11): Bot-B6, B7, B12, B18, B20 y B21.
// Correr con: deno task test (desde supabase/functions/).
//
//   B6  · el botón «Sucursal» del menú del admin corre /sucursal.
//   B7  · /vincular CODIGO no queda en claro en bot_audit_log.texto_usuario.
//   B12 · el aviso de vencimiento reserva la marca ANTES de mandar.
//   B18 · el patrón de búsqueda de productos va entre comillas para PostgREST.
//   B20 · /ayuda no dice «Próximamente» de cosas que ya existen.
//   B21 · un no vinculado tiene su propio cupo y su texto se recorta en el log.

import { assert, assertEquals, assertStringIncludes } from "std/assert/mod.ts";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { _setServiceRoleClientForTests } from "../_shared/supabase.ts";
import { _clearToolsForTests, _resetRegisterFlagForTests } from "../_shared/tools/index.ts";
import { clearCommandsForTests } from "../telegram-webhook/commands/router.ts";
import { logEvent, redactarTextoUsuario } from "../_shared/audit.ts";
import { enviarAvisoVencimiento } from "../telegram-digest/vencimientos.ts";
import { filtroOrNombreCodigo, patronContieneOr } from "../_shared/utils/postgrestFiltro.ts";
import { buscarProductoTool } from "../_shared/tools/common/buscar_producto.ts";
import { productosPorCategoriaTool } from "../_shared/tools/common/productos_por_categoria.ts";
import {
  CUPO_DESCONOCIDO_POR_DIA,
  CUPO_DESCONOCIDO_POR_MINUTO,
  CUPO_POR_DIA,
  CUPO_POR_MINUTO,
} from "../_shared/cupo.ts";
import type { BotRol, TelegramUpdate } from "../_shared/types.ts";
import type { ToolContext } from "../_shared/tools/base.ts";

// ----------------------------------------------------------------------------
// Mock de Supabase para handlers: registra inserts y RPCs; el resolver y el
// cupo se configuran por test.
// ----------------------------------------------------------------------------

interface Spy {
  rpcCalls: Array<{ fn: string; params: Record<string, unknown> }>;
  inserts: Array<{ table: string; row: Record<string, unknown> }>;
}

function mockHandlers(opts: {
  user?: { rol: string } | null;
  cupoDesconocido?: { ok: boolean; motivo?: string };
}) {
  const spy: Spy = { rpcCalls: [], inserts: [] };
  const builder = (table: string) => {
    // deno-lint-ignore no-explicit-any
    const b: any = {
      insert(row: Record<string, unknown>) {
        spy.inserts.push({ table, row });
        return Promise.resolve({ error: null });
      },
      select: () => b,
      eq: () => b,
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
    rpc(fn: string, params: Record<string, unknown>) {
      spy.rpcCalls.push({ fn, params });
      if (fn === "bot_resolver_usuario") {
        if (!opts.user) {
          return Promise.resolve({ data: { ok: false, motivo: "no_vinculado" }, error: null });
        }
        return Promise.resolve({
          data: {
            ok: true,
            perfil_id: "11111111-1111-1111-1111-111111111111",
            rol: opts.user.rol,
            nombre: "Tito",
            sucursal_id: 1,
            activo: true,
          },
          error: null,
        });
      }
      if (fn === "bot_consumir_cupo_desconocido") {
        return Promise.resolve({ data: opts.cupoDesconocido ?? { ok: true }, error: null });
      }
      if (fn === "bot_consumir_cupo") {
        return Promise.resolve({ data: { ok: true }, error: null });
      }
      return Promise.resolve({ data: null, error: null });
    },
  };
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  return spy;
}

function mockFetchTelegram() {
  const original = globalThis.fetch;
  const sent: Array<{ method: string; body: Record<string, unknown> }> = [];
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    sent.push({
      method: url.split("/").pop() ?? "",
      body: init?.body ? JSON.parse(init.body as string) : {},
    });
    return Promise.resolve(
      new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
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

function texto(text: string, userId = 999): TelegramUpdate {
  return {
    update_id: 1,
    message: {
      message_id: 1,
      date: 1700000000,
      chat: { id: 555, type: "private" },
      from: { id: userId, is_bot: false, first_name: "Tito" },
      text,
    },
  };
}

function callbackMenu(key: string) {
  return {
    id: "cb-1",
    from: { id: 999, is_bot: false, first_name: "Tito" },
    message: { message_id: 1, date: 1700000000, chat: { id: 555, type: "private" as const } },
    data: `v1:menu:${key}`,
  };
}

async function conEntorno(fn: () => Promise<void>) {
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  Deno.env.delete("BOT_AUDIT_DISABLED");
  try {
    await fn();
  } finally {
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
}

const mensajes = (sent: Array<{ method: string; body: Record<string, unknown> }>) =>
  sent.filter((s) => s.method === "sendMessage").map((s) => String(s.body.text));

// ============================================================================
// B6 · menú → sucursal
// ============================================================================

Deno.test("Bot-B6: el botón «sucursal» del menú corre /sucursal para el admin", async () => {
  const { handleCallbackQuery } = await handlersFrescos();
  await conEntorno(async () => {
    mockHandlers({ user: { rol: "admin" } });
    const f = mockFetchTelegram();
    try {
      await handleCallbackQuery(callbackMenu("sucursal"));
      const textos = mensajes(f.sent);
      assert(textos.length > 0, "no contestó nada");
      assert(
        !textos.some((t) => t.includes("no reconocida")),
        `cayó en el default del menú: ${JSON.stringify(textos)}`,
      );
      // Lo que contesta es el handler de /sucursal (el mock no le asigna ninguna).
      assert(textos.some((t) => t.includes("sucursal")), JSON.stringify(textos));
    } finally {
      f.restore();
    }
  });
});

Deno.test("Bot-B6: el botón «sucursal» de un no admin dice «solo para», como el router", async () => {
  const { handleCallbackQuery } = await handlersFrescos();
  await conEntorno(async () => {
    mockHandlers({ user: { rol: "preventista" } });
    const f = mockFetchTelegram();
    try {
      await handleCallbackQuery(callbackMenu("sucursal"));
      assertEquals(mensajes(f.sent), ["Este comando es solo para: admin."]);
    } finally {
      f.restore();
    }
  });
});

// ============================================================================
// B7 · /vincular redactado en el audit
// ============================================================================

Deno.test("Bot-B7: redactarTextoUsuario deja XX****** en cualquier forma de /vincular", () => {
  assertEquals(redactarTextoUsuario("/vincular ABCD2345"), "/vincular AB******");
  assertEquals(redactarTextoUsuario("/vincular@MiBot ABCD2345"), "/vincular@MiBot AB******");
  assertEquals(redactarTextoUsuario("/VINCULAR abcd2345"), "/VINCULAR ab******");
  assertEquals(redactarTextoUsuario("  /vincular    ABCD2345  "), "/vincular AB******");
  // Código que no es de 8: no se muestra nada.
  assertEquals(redactarTextoUsuario("/vincular ABC"), "/vincular ******");
  assertEquals(redactarTextoUsuario("/vincular ABCD23456789"), "/vincular ******");
});

Deno.test("Bot-B7: redactarTextoUsuario no toca ningún otro texto", () => {
  for (
    const t of [
      "hola",
      "/vincular",
      "/vincular   ",
      "/vincularme ABCD2345",
      "quiero /vincular ABCD2345",
      "/ayuda",
      "ventas del mes",
      "",
    ]
  ) {
    assertEquals(redactarTextoUsuario(t), t);
  }
  assertEquals(redactarTextoUsuario(null), null);
  assertEquals(redactarTextoUsuario(undefined), undefined);
});

Deno.test("Bot-B7: logEvent no escribe el código en claro", async () => {
  await conEntorno(async () => {
    const spy = mockHandlers({ user: null });
    await logEvent({ tipo: "mensaje", telegram_user_id: 1, texto_usuario: "/vincular ABCD2345" });
    await logEvent({ tipo: "duplicado", telegram_user_id: 1, texto_usuario: "/vincular@Bot k7qx2m9p" });
    const filas = spy.inserts.filter((i) => i.table === "bot_audit_log");
    assertEquals(filas.map((f) => f.row.texto_usuario), ["/vincular AB******", "/vincular@Bot k7******"]);
  });
});

Deno.test("Bot-B7: handleUpdate con /vincular no deja el código en ninguna fila del audit", async () => {
  const { handleUpdate } = await handlersFrescos();
  await conEntorno(async () => {
    const spy = mockHandlers({ user: null });
    const f = mockFetchTelegram();
    try {
      await handleUpdate(texto("/vincular ABCD2345"));
    } finally {
      f.restore();
    }
    const filas = spy.inserts.filter((i) => i.table === "bot_audit_log");
    assert(filas.length > 0);
    assert(!JSON.stringify(filas).includes("ABCD2345"), JSON.stringify(filas));
  });
});

// ============================================================================
// B12 · el aviso de vencimiento reserva antes de mandar
// ============================================================================

const DEST = { telegram_user_id: 99, perfil_id: "22222222-2222-2222-2222-222222222222", sucursal_id: 2 };

function mockVencimientos(opts: { insertError?: { code?: string; message: string } }) {
  const eventos: string[] = [];
  // deno-lint-ignore no-explicit-any
  const cliente: any = {
    from(table: string) {
      // deno-lint-ignore no-explicit-any
      const b: any = {
        select: () => b,
        eq: () => b,
        in: () => b,
        maybeSingle: () => {
          if (table === "politicas_comerciales") {
            return Promise.resolve({ data: { dias_critico_vencimiento: 15 }, error: null });
          }
          return Promise.resolve({ data: null, error: null });
        },
        insert(_row: Record<string, unknown>) {
          eventos.push("insert");
          return Promise.resolve({ error: opts.insertError ?? null });
        },
        delete() {
          eventos.push("delete");
          return b;
        },
        // deno-lint-ignore no-explicit-any
        then: (f?: (v: any) => any, r?: (e: any) => any) => Promise.resolve({ error: null }).then(f, r),
      };
      return b;
    },
    rpc() {
      return Promise.resolve({
        data: [{
          producto_nombre: "Yogur",
          producto_codigo: "YOG",
          cantidad_restante: 3,
          fecha_vencimiento: "2026-09-20",
          dias_restantes: 4,
        }],
        error: null,
      });
    },
  };
  return { cliente: cliente as SupabaseClient, eventos };
}

function telegramQueRegistra(ok: boolean, eventos: string[]) {
  const original = globalThis.fetch;
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  globalThis.fetch = (() => {
    eventos.push("send");
    return Promise.resolve(
      new Response(JSON.stringify(ok ? { ok: true, result: { message_id: 1 } } : { ok: false }), {
        status: ok ? 200 : 500,
      }),
    );
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  };
}

Deno.test("Bot-B12: reserva (insert) antes de mandar", async () => {
  const { cliente, eventos } = mockVencimientos({});
  const restore = telegramQueRegistra(true, eventos);
  try {
    const r = await enviarAvisoVencimiento(cliente, DEST, "2026-09-15");
    assertEquals(r.status, "sent");
    assertEquals(eventos, ["insert", "send"]);
  } finally {
    restore();
  }
});

Deno.test("Bot-B12: si otra corrida ya tomó la marca (23505) no manda", async () => {
  const { cliente, eventos } = mockVencimientos({
    insertError: { code: "23505", message: "duplicate key" },
  });
  const restore = telegramQueRegistra(true, eventos);
  try {
    const r = await enviarAvisoVencimiento(cliente, DEST, "2026-09-15");
    assertEquals(r.status, "skipped");
    assertEquals(r.reason, "already_sent");
    assertEquals(eventos, ["insert"]);
  } finally {
    restore();
  }
});

Deno.test("Bot-B12: si la base no contesta al reservar no manda", async () => {
  const { cliente, eventos } = mockVencimientos({ insertError: { message: "connection lost" } });
  const restore = telegramQueRegistra(true, eventos);
  try {
    const r = await enviarAvisoVencimiento(cliente, DEST, "2026-09-15");
    assertEquals(r.status, "error");
    assertEquals(eventos, ["insert"]);
  } finally {
    restore();
  }
});

Deno.test("Bot-B12: si el envío falla suelta la marca para que la próxima corrida reintente", async () => {
  const { cliente, eventos } = mockVencimientos({});
  const restore = telegramQueRegistra(false, eventos);
  try {
    const r = await enviarAvisoVencimiento(cliente, DEST, "2026-09-15");
    assertEquals(r.status, "error");
    assertEquals(eventos.filter((e) => e !== "send"), ["insert", "delete"]);
  } finally {
    restore();
  }
});

// Revisión de #1757: un plazo vencido no dice si Telegram lo recibió: la marca se queda.
Deno.test("Bot-B12/B13: con el envío vencido por plazo no suelta la marca", async () => {
  const { cliente, eventos } = mockVencimientos({});
  const original = globalThis.fetch;
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  globalThis.fetch = (() => {
    eventos.push("send");
    return Promise.reject(new DOMException("se venció", "TimeoutError"));
  }) as typeof fetch;
  try {
    const r = await enviarAvisoVencimiento(cliente, DEST, "2026-09-15");
    assertEquals(r.status, "error");
    assertEquals(eventos, ["insert", "send"]);
  } finally {
    globalThis.fetch = original;
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

// Revisión de #1758: «chat not found» no se reintenta: la marca se queda y sale como skipped.
Deno.test("Bot-B12: con «chat not found» no suelta la marca", async () => {
  const { cliente, eventos } = mockVencimientos({});
  const original = globalThis.fetch;
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  globalThis.fetch = (() => {
    eventos.push("send");
    return Promise.resolve(
      new Response(JSON.stringify({ ok: false, error_code: 400, description: "Bad Request: chat not found" }), {
        status: 400,
      }),
    );
  }) as typeof fetch;
  try {
    const r = await enviarAvisoVencimiento(cliente, DEST, "2026-09-15");
    assertEquals(r.status, "skipped");
    assertEquals(eventos, ["insert", "send"]);
  } finally {
    globalThis.fetch = original;
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

// ============================================================================
// B18 · filtro .or() de productos
// ============================================================================

Deno.test("Bot-B18: el patrón va entre comillas, con \\ y \" escapados y los comodines de LIKE literales", () => {
  assertEquals(patronContieneOr("Pérez, Juan"), '"%Pérez, Juan%"');
  assertEquals(patronContieneOr("a.b"), '"%a.b%"');
  // 50% → LIKE `50\%` → entre comillas `50\\%`.
  assertEquals(patronContieneOr("50%"), '"%50\\\\%%"');
  assertEquals(patronContieneOr("a_b"), '"%a\\\\_b%"');
  // Revisión de #1757: el * también (PostgREST lo convierte en comodín).
  assertEquals(patronContieneOr("2*3"), '"%2\\\\*3%"');
  assertEquals(patronContieneOr('co"ca'), '"%co\\"ca%"');
  assertEquals(patronContieneOr("a\\b"), '"%a\\\\\\\\b%"');
});

Deno.test("Bot-B18: la URL que arma supabase-js para el .or() conserva la coma dentro de las comillas", () => {
  const sb = createClient("http://localhost:54321", "anon-key-de-prueba", {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
  const url = (q: string) =>
    // deno-lint-ignore no-explicit-any
    new URL((sb.from("productos").select("id").or(filtroOrNombreCodigo(q)) as any).url.toString());
  const orDe = (q: string) => url(q).searchParams.get("or");
  assertEquals(orDe("Pérez, Juan"), '(nombre.ilike."%Pérez, Juan%",codigo.ilike."%Pérez, Juan%")');
  assertEquals(orDe("a.b"), '(nombre.ilike."%a.b%",codigo.ilike."%a.b%")');
  assertEquals(orDe("50%"), '(nombre.ilike."%50\\\\%%",codigo.ilike."%50\\\\%%")');
  assertEquals(orDe('co"ca'), '(nombre.ilike."%co\\"ca%",codigo.ilike."%co\\"ca%")');
});

function ctxProducto(or: string[]): ToolContext {
  // deno-lint-ignore no-explicit-any
  const b: any = {
    select: () => b,
    eq: () => b,
    ilike: () => b,
    order: () => b,
    limit: () => b,
    gt: () => b,
    in: () => b,
    // Aplica el filtro de catálogo y la búsqueda; sólo importa lo que llega a or().
    or(expr: string) {
      or.push(expr);
      return b;
    },
    maybeSingle: () => Promise.resolve({ data: null, error: null }),
    // deno-lint-ignore no-explicit-any
    then: (f?: (v: any) => any, r?: (e: any) => any) =>
      Promise.resolve({ data: [], error: null, count: 0 }).then(f, r),
  };
  return {
    perfil_id: "p",
    rol: "admin" as BotRol,
    roles: ["admin"] as BotRol[],
    telegram_user_id: 1,
    sucursal_id: 1,
    // deno-lint-ignore no-explicit-any
    supabase: { from: () => b, rpc: () => Promise.resolve({ data: null, error: null }) } as any,
  };
}

Deno.test("Bot-B18: buscar_producto y productos_por_categoria pasan el patrón entre comillas", async () => {
  const orA: string[] = [];
  await buscarProductoTool.handler({ q: "Pérez, Juan" }, ctxProducto(orA));
  assert(orA.includes('nombre.ilike."%Pérez, Juan%",codigo.ilike."%Pérez, Juan%"'), orA.join(" | "));

  const orB: string[] = [];
  await productosPorCategoriaTool.handler({ categoria: "Gaseosas", q: 'co"ca' }, ctxProducto(orB));
  assert(orB.includes('nombre.ilike."%co\\"ca%",codigo.ilike."%co\\"ca%"'), orB.join(" | "));
});

// ============================================================================
// B20 · /ayuda sin «Próximamente»
// ============================================================================

Deno.test("Bot-B20: ninguna ayuda por rol dice «Próximamente» ni «Fase»", async () => {
  const { ayudaPorRol } = await handlersFrescos();
  for (const rol of ["admin", "encargado", "preventista", "transportista", "deposito"] as BotRol[]) {
    const t = ayudaPorRol(rol);
    assert(!/Próximamente/i.test(t), `${rol}: ${t}`);
    assert(!/Fase/i.test(t), `${rol}: ${t}`);
    assertStringIncludes(t, "lenguaje natural");
  }
});

// ============================================================================
// B21 · cupo del no vinculado
// ============================================================================

Deno.test("Bot-B21: los topes del desconocido son más chicos que los del vinculado", () => {
  assert(CUPO_DESCONOCIDO_POR_MINUTO < CUPO_POR_MINUTO);
  assert(CUPO_DESCONOCIDO_POR_DIA < CUPO_POR_DIA);
});

Deno.test("Bot-B21: un no vinculado pasado del cupo no deja log ni respuesta", async () => {
  const { handleUpdate } = await handlersFrescos();
  await conEntorno(async () => {
    const spy = mockHandlers({ user: null, cupoDesconocido: { ok: false, motivo: "por_minuto" } });
    const f = mockFetchTelegram();
    try {
      await handleUpdate(texto("hola, soy un desconocido"));
    } finally {
      f.restore();
    }
    const cupo = spy.rpcCalls.find((c) => c.fn === "bot_consumir_cupo_desconocido");
    assertEquals(cupo?.params.p_max_por_minuto, CUPO_DESCONOCIDO_POR_MINUTO);
    assertEquals(cupo?.params.p_max_por_dia, CUPO_DESCONOCIDO_POR_DIA);
    assertEquals(spy.inserts.filter((i) => i.table === "bot_audit_log").length, 0);
    assertEquals(f.sent.length, 0);
  });
});

Deno.test("Bot-B21: un no vinculado dentro del cupo recibe respuesta y su texto se recorta a 500", async () => {
  const { handleUpdate, TEXTO_DESCONOCIDO_MAX } = await handlersFrescos();
  await conEntorno(async () => {
    const spy = mockHandlers({ user: null });
    const f = mockFetchTelegram();
    try {
      await handleUpdate(texto("x".repeat(4000)));
    } finally {
      f.restore();
    }
    assertEquals(TEXTO_DESCONOCIDO_MAX, 500);
    const fila = spy.inserts.find((i) => i.table === "bot_audit_log");
    assertEquals((fila?.row.texto_usuario as string).length, 500);
    assert(mensajes(f.sent).some((t) => t.includes("no estás vinculado")));
  });
});

Deno.test("Bot-B21: un vinculado no cambia (cupo común, texto entero)", async () => {
  const { handleUpdate } = await handlersFrescos();
  await conEntorno(async () => {
    // Un comando no pasa por el modelo: no consume cupo, pero el texto va entero al log.
    const spy = mockHandlers({ user: { rol: "admin" }, cupoDesconocido: { ok: false } });
    const f = mockFetchTelegram();
    try {
      await handleUpdate(texto("/ayuda " + "y".repeat(900)));
    } finally {
      f.restore();
    }
    assert(!spy.rpcCalls.some((c) => c.params.p_max_por_minuto === CUPO_DESCONOCIDO_POR_MINUTO));
    const fila = spy.inserts.find((i) => i.table === "bot_audit_log");
    assertEquals((fila?.row.texto_usuario as string).length, 907);
    assert(f.sent.length > 0);
  });
});

Deno.test("Bot-B21: el callback de un no vinculado pasado del cupo sólo apaga el spinner", async () => {
  const { handleCallbackQuery } = await handlersFrescos();
  await conEntorno(async () => {
    const spy = mockHandlers({ user: null, cupoDesconocido: { ok: false, motivo: "por_dia" } });
    const f = mockFetchTelegram();
    try {
      await handleCallbackQuery(callbackMenu("ayuda"));
    } finally {
      f.restore();
    }
    assertEquals(f.sent.map((s) => s.method), ["answerCallbackQuery"]);
    assertEquals(spy.inserts.filter((i) => i.table === "bot_audit_log").length, 0);
  });
});

Deno.test("Bot-B21: el callback de un no vinculado dentro del cupo recibe el aviso y queda en el log", async () => {
  const { handleCallbackQuery } = await handlersFrescos();
  await conEntorno(async () => {
    const spy = mockHandlers({ user: null });
    const f = mockFetchTelegram();
    try {
      await handleCallbackQuery(callbackMenu("ayuda"));
    } finally {
      f.restore();
    }
    assert(mensajes(f.sent).some((t) => t.includes("estés vinculado")));
    assertEquals(spy.inserts.filter((i) => i.table === "bot_audit_log").length, 1);
  });
});
