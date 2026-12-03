// Tests Deno para la Edge Function telegram-webhook.
// Correr con: deno task test (desde supabase/functions/).
//
// Cubrimos:
//   1. parseUpdate rechaza payloads malformados
//   2. escapeMarkdownV2 escapa todos los caracteres especiales
//   3. sendMessage POSTea correctamente (mock de fetch)
//   4. handleVincular se integra con el RPC (mock del cliente Supabase)
//   4 bis/ter. resolveUserByTelegramId contra bot_resolver_usuario, OTP de 8
//      caracteres y lockout del canje (mig 237)
//   5. parseCommand: extracción de nombre + args (con / sin @bot)
//   6. /cliente, /saldo: flow integrado (router → tool → formatter → sendMessage)
//   7. Scope checks: /misclientes con admin, /recorrido con preventista
//   8. Comando desconocido → mensaje "no reconocido"

import { assert, assertEquals, assertStringIncludes } from "std/assert/mod.ts";
import {
  escapeMarkdownV2,
  parseUpdate,
  sendMessage,
  sendMessageMarkdownSafe,
  timingSafeEqual,
} from "../_shared/telegram.ts";
import { _setServiceRoleClientForTests } from "../_shared/supabase.ts";
import { resolveUserByTelegramId } from "../_shared/auth.ts";
import { _resetRegisterFlagForTests, _clearToolsForTests } from "../_shared/tools/index.ts";
import { parseCommand } from "../telegram-webhook/commands/parser.ts";
import { clearCommandsForTests } from "../telegram-webhook/commands/router.ts";

// ============================================================================
// 1. parseUpdate
// ============================================================================

Deno.test("parseUpdate rechaza payloads malformados", () => {
  assertEquals(parseUpdate(null), null);
  assertEquals(parseUpdate(undefined), null);
  assertEquals(parseUpdate("string"), null);
  assertEquals(parseUpdate(42), null);
  assertEquals(parseUpdate({}), null);
  assertEquals(parseUpdate({ update_id: "no-number" }), null);
  assertEquals(parseUpdate({ message: { text: "hola" } }), null);
});

Deno.test("parseUpdate acepta un Update mínimo válido", () => {
  const got = parseUpdate({
    update_id: 1,
    message: {
      message_id: 10,
      date: 1700000000,
      chat: { id: 99, type: "private" },
      from: { id: 99, is_bot: false, first_name: "Tito" },
      text: "/start",
    },
  });
  assert(got !== null);
  assertEquals(got!.update_id, 1);
  assertEquals(got!.message?.text, "/start");
  assertEquals(got!.message?.from?.first_name, "Tito");
  assertEquals(got!.message?.chat.type, "private");
});

Deno.test("parseUpdate ignora chat.type desconocido", () => {
  const got = parseUpdate({
    update_id: 1,
    message: {
      message_id: 10,
      date: 1700000000,
      chat: { id: 99, type: "telephonic" }, // no es válido
      from: { id: 99, is_bot: false, first_name: "Tito" },
      text: "/start",
    },
  });
  // El update_id sigue siendo válido pero el message no se incluye.
  assert(got !== null);
  assertEquals(got!.message, undefined);
});

// ============================================================================
// 2. escapeMarkdownV2
// ============================================================================

Deno.test("escapeMarkdownV2 escapa todos los chars especiales", () => {
  // Lista oficial: _ * [ ] ( ) ~ ` > # + - = | { } . !  y backslash
  const input = "_*[](){}.!#+-=|>~`\\";
  const expected = "\\_\\*\\[\\]\\(\\)\\{\\}\\.\\!\\#\\+\\-\\=\\|\\>\\~\\`\\\\";
  assertEquals(escapeMarkdownV2(input), expected);
});

Deno.test("escapeMarkdownV2 deja texto normal intacto", () => {
  assertEquals(escapeMarkdownV2("hola mundo"), "hola mundo");
  assertEquals(escapeMarkdownV2("Tito Pérez"), "Tito Pérez");
});

Deno.test("escapeMarkdownV2 escapa nombres con punto", () => {
  // Caso típico: apellido + ".com" o iniciales con punto.
  assertEquals(escapeMarkdownV2("Juan A. Pérez"), "Juan A\\. Pérez");
});

// ============================================================================
// timingSafeEqual
// ============================================================================

Deno.test("timingSafeEqual matchea strings iguales", () => {
  assertEquals(timingSafeEqual("", ""), true);
  assertEquals(timingSafeEqual("a", "a"), true);
  assertEquals(timingSafeEqual("supersecret-123", "supersecret-123"), true);
});

Deno.test("timingSafeEqual rechaza longitudes distintas", () => {
  assertEquals(timingSafeEqual("a", "ab"), false);
  assertEquals(timingSafeEqual("abc", ""), false);
  assertEquals(timingSafeEqual("", "abc"), false);
});

Deno.test("timingSafeEqual rechaza diff en primer char", () => {
  assertEquals(timingSafeEqual("xbc", "abc"), false);
});

Deno.test("timingSafeEqual rechaza diff en último char", () => {
  assertEquals(timingSafeEqual("abc", "abx"), false);
});

// ============================================================================
// 3. sendMessage (mock de fetch)
// ============================================================================

Deno.test("sendMessage POSTea a la URL correcta con el body correcto", async () => {
  const original = globalThis.fetch;
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token-123");

  let capturedUrl: string | URL | Request | null = null;
  let capturedInit: RequestInit | undefined;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    capturedUrl = input;
    capturedInit = init;
    return Promise.resolve(
      new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }) as typeof fetch;

  try {
    const result = await sendMessage(123, "hola", { parse_mode: "MarkdownV2" });
    assertEquals(result.ok, true);

    assertEquals(
      String(capturedUrl),
      "https://api.telegram.org/bottest-token-123/sendMessage",
    );
    assertEquals(capturedInit?.method, "POST");
    const body = JSON.parse(capturedInit?.body as string);
    assertEquals(body.chat_id, 123);
    assertEquals(body.text, "hola");
    assertEquals(body.parse_mode, "MarkdownV2");
  } finally {
    globalThis.fetch = original;
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("sendMessage lanza si la API responde con ok:false", async () => {
  const original = globalThis.fetch;
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token-123");

  globalThis.fetch = (() =>
    Promise.resolve(
      new Response(
        JSON.stringify({ ok: false, error_code: 400, description: "Bad chat_id" }),
        { status: 400, headers: { "Content-Type": "application/json" } },
      ),
    )) as typeof fetch;

  try {
    let threw = false;
    try {
      await sendMessage(0, "hola");
    } catch (err) {
      threw = true;
      assertStringIncludes(
        err instanceof Error ? err.message : String(err),
        "Bad chat_id",
      );
    }
    assert(threw, "sendMessage debió lanzar ante ok:false");
  } finally {
    globalThis.fetch = original;
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("sendMessageMarkdownSafe cae a plain text si MarkdownV2 falla", async () => {
  const original = globalThis.fetch;
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token-123");

  // Capturamos cada call. Primero retornamos 400 (formato roto), luego 200.
  const calls: Array<{ url: string; init: RequestInit | undefined }> = [];
  let callIdx = 0;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    callIdx++;
    if (callIdx === 1) {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: false,
            error_code: 400,
            description: "Bad Request: can't parse entities",
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
    return Promise.resolve(
      new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }) as typeof fetch;

  try {
    // Texto que simula MarkdownV2 con escapes (`\.`) y bold (`*x*`).
    const md = "*Pepito*\nfecha: 20/04/26 \\| saldo";
    await sendMessageMarkdownSafe(123, md);

    assertEquals(calls.length, 2, "debió hacer 2 fetches (md fail + plain retry)");

    // Primer call: con parse_mode MarkdownV2 y el texto crudo.
    const body1 = JSON.parse(calls[0].init?.body as string);
    assertEquals(body1.parse_mode, "MarkdownV2");
    assertEquals(body1.text, md);

    // Segundo call: SIN parse_mode, texto sin `*` y con `\|` despojado a `|`.
    const body2 = JSON.parse(calls[1].init?.body as string);
    assertEquals(
      body2.parse_mode,
      undefined,
      "el retry no debería tener parse_mode",
    );
    assertStringIncludes(body2.text, "Pepito");
    // Ya no debería haber `*` en el plain text.
    assertEquals(body2.text.includes("*"), false, "* no debería sobrevivir");
    // El `\|` debió convertirse a `|` (unescape).
    assertStringIncludes(body2.text, "| saldo");
  } finally {
    globalThis.fetch = original;
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

// ============================================================================
// 4. handleVincular integrado con mock del cliente Supabase
// ============================================================================
//
// Estrategia: importamos handlers.ts AFTER setear el mock del cliente.
// Para evitar contaminación entre tests, reseteamos el singleton y el fetch
// global en finally{}.

interface MockSupabase {
  rpc: (
    fn: string,
    params: Record<string, unknown>,
  ) => Promise<{ data: unknown; error: { message: string } | null }>;
  from: (table: string) => MockTable;
  __rpcCalls: Array<{ fn: string; params: Record<string, unknown> }>;
  __inserts: Array<{ table: string; row: Record<string, unknown> }>;
}

/**
 * Lo que devuelve `bot_resolver_usuario` (mig 237) para un usuario dado, o
 * para nadie. Desde la 237 el bot no lee `bot_usuarios` de prepo: cada mensaje
 * pasa por esa RPC, que resuelve rol, alta/baja y sucursal contra `perfiles` y
 * `usuario_sucursales` en vivo.
 */
function resolverPayload(
  user: Record<string, unknown> | null,
): { data: unknown; error: { message: string } | null } {
  if (!user) {
    return { data: { ok: false, motivo: "no_vinculado" }, error: null };
  }
  return {
    data: {
      ok: true,
      perfil_id: user.perfil_id,
      rol: user.rol,
      nombre: user.nombre ?? "Tito",
      sucursal_id: user.sucursal_id ?? null,
      activo: true,
    },
    error: null,
  };
}

interface MockTable {
  insert: (
    row: Record<string, unknown>,
  ) => Promise<{ error: { message: string } | null }>;
  select: (cols: string) => MockQuery;
}

interface MockQuery {
  eq: (col: string, val: unknown) => MockQuery;
  maybeSingle: () => Promise<
    { data: Record<string, unknown> | null; error: { message: string } | null }
  >;
}

function createMockSupabase(opts: {
  rpcResponse?: { data: unknown; error: { message: string } | null };
  resolveUserData?: Record<string, unknown> | null;
  /** Payload crudo de `bot_resolver_usuario`; pisa a `resolveUserData`. */
  resolverResponse?: { data: unknown; error: { message: string } | null };
}): MockSupabase {
  const calls: MockSupabase = {
    __rpcCalls: [],
    __inserts: [],
    rpc(fn, params) {
      calls.__rpcCalls.push({ fn, params });
      if (fn === "bot_resolver_usuario") {
        return Promise.resolve(
          opts.resolverResponse ?? resolverPayload(opts.resolveUserData ?? null),
        );
      }
      return Promise.resolve(opts.rpcResponse ?? { data: null, error: null });
    },
    from(table) {
      return {
        insert(row) {
          calls.__inserts.push({ table, row });
          return Promise.resolve({ error: null });
        },
        select(_cols: string) {
          const query: MockQuery = {
            eq() {
              return query;
            },
            maybeSingle() {
              return Promise.resolve({ data: null, error: null });
            },
          };
          return query;
        },
      };
    },
  };
  return calls;
}

function mockTelegramFetch(): { restore: () => void; sent: Array<unknown> } {
  const original = globalThis.fetch;
  const sent: Array<unknown> = [];
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(input), body: init?.body });
    return Promise.resolve(
      new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }) as typeof fetch;
  return {
    restore: () => {
      globalThis.fetch = original;
    },
    sent,
  };
}

Deno.test("handleUpdate /vincular OK llama al RPC y manda mensaje de éxito", async () => {
  const { handleUpdate } = await import("../telegram-webhook/handlers.ts");

  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const mockSupabase = createMockSupabase({
    rpcResponse: {
      data: {
        success: true,
        perfil_id: "11111111-1111-1111-1111-111111111111",
        rol: "preventista",
        sucursal_id: 7,
        nombre: "Tito",
      },
      error: null,
    },
    resolveUserData: null,
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(mockSupabase as any);

  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Tito", username: "tito" },
        text: "/vincular K7QX2M9P",
      },
    });

    // Se llamó al RPC con los args correctos.
    const rpcCall = mockSupabase.__rpcCalls.find((c) =>
      c.fn === "canjear_codigo_vinculacion_bot"
    );
    assert(rpcCall, "no se llamó al RPC canjear_codigo_vinculacion_bot");
    assertEquals(rpcCall!.params.p_codigo, "K7QX2M9P");
    assertEquals(rpcCall!.params.p_telegram_user_id, 999);
    assertEquals(rpcCall!.params.p_telegram_username, "tito");

    // Se mandó al menos un mensaje a Telegram con el éxito.
    const exitoMsg = fetchMock.sent.find((s) => {
      const sBody = (s as { body?: string }).body ?? "";
      return sBody.includes("Vinculado correctamente");
    });
    assert(exitoMsg, "no se envió el mensaje de éxito a Telegram");

    // Se logueó audit del comando con success=true.
    const auditOk = mockSupabase.__inserts.find((i) =>
      i.table === "bot_audit_log" && i.row.tool_name === "vincular" &&
      (i.row.resultado_meta as { success?: boolean })?.success === true
    );
    assert(auditOk, "no se logueó audit del vincular OK");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("handleUpdate /vincular código expirado manda mensaje de error", async () => {
  const { handleUpdate } = await import("../telegram-webhook/handlers.ts");

  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const mockSupabase = createMockSupabase({
    rpcResponse: {
      data: { success: false, error: "expirado" },
      error: null,
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(mockSupabase as any);

  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 2,
      message: {
        message_id: 2,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Tito" },
        text: "/vincular K7QX2M9P",
      },
    });

    const errorMsg = fetchMock.sent.find((s) => {
      const sBody = (s as { body?: string }).body ?? "";
      return sBody.includes("expir") || sBody.includes("expiró");
    });
    assert(errorMsg, "no se envió mensaje de error de expirado");

    // Audit con success=false.
    const auditFail = mockSupabase.__inserts.find((i) =>
      i.table === "bot_audit_log" && i.row.tool_name === "vincular" &&
      (i.row.resultado_meta as { success?: boolean })?.success === false
    );
    assert(auditFail, "no se logueó audit del vincular fallido");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("handleUpdate audita el mensaje con perfil_id/rol cuando el user está vinculado", async () => {
  const { handleUpdate } = await import("../telegram-webhook/handlers.ts");

  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const mockSupabase = createMockSupabase({
    resolveUserData: {
      telegram_user_id: 999,
      perfil_id: "22222222-2222-2222-2222-222222222222",
      rol: "preventista",
      sucursal_id: 5,
      activo: true,
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(mockSupabase as any);

  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 10,
      message: {
        message_id: 10,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Tito" },
        text: "/ayuda",
      },
    });

    // Audit del mensaje DEBE incluir perfil_id y rol del usuario resuelto.
    const auditMensaje = mockSupabase.__inserts.find((i) =>
      i.table === "bot_audit_log" && i.row.tipo === "mensaje"
    );
    assert(auditMensaje, "no se logueó audit del mensaje");
    assertEquals(
      auditMensaje!.row.perfil_id,
      "22222222-2222-2222-2222-222222222222",
    );
    assertEquals(auditMensaje!.row.rol, "preventista");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("handleUpdate /vincular código con formato inválido no llama al RPC", async () => {
  const { handleUpdate } = await import("../telegram-webhook/handlers.ts");

  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const mockSupabase = createMockSupabase({});
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(mockSupabase as any);

  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 3,
      message: {
        message_id: 3,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Tito" },
        text: "/vincular abc", // 3 chars, no válido
      },
    });

    // No debió llamar al RPC.
    const rpcCalls = mockSupabase.__rpcCalls.filter((c) =>
      c.fn === "canjear_codigo_vinculacion_bot"
    );
    assertEquals(rpcCalls.length, 0);

    const errorMsg = fetchMock.sent.find((s) => {
      const sBody = (s as { body?: string }).body ?? "";
      return sBody.includes("inv");
    });
    assert(errorMsg, "se debió mandar mensaje de código inválido");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

// ============================================================================
// 4 bis. resolveUserByTelegramId contra bot_resolver_usuario (mig 237)
// ============================================================================
//
// El contrato nuevo: el bot no lee `bot_usuarios` para saber quién sos. Llama a
// `bot_resolver_usuario`, que mira `perfiles` y `usuario_sucursales` en vivo.
// Acá probamos el mapeo del jsonb; que el SQL devuelva lo que tiene que
// devolver lo prueba el ensayo funcional de la migración 237.

Deno.test("resolveUserByTelegramId llama a bot_resolver_usuario con el chat", async () => {
  const mockSupabase = createMockSupabase({
    resolveUserData: {
      telegram_user_id: 999,
      perfil_id: "44444444-4444-4444-4444-444444444444",
      rol: "admin",
      sucursal_id: 2,
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(mockSupabase as any);

  try {
    const user = await resolveUserByTelegramId(999);
    assert(user, "tenía que resolver el usuario");
    // El rol sale del resolver (o sea, de perfiles), no de un SELECT a
    // bot_usuarios: si alguien vuelve a leer la columna vieja, este test no lo
    // ve, pero el que sigue sí.
    assertEquals(user!.rol, "admin");
    assertEquals(user!.sucursal_id, 2);
    assertEquals(user!.perfil_id, "44444444-4444-4444-4444-444444444444");

    const rpcCall = mockSupabase.__rpcCalls.find((c) => c.fn === "bot_resolver_usuario");
    assert(rpcCall, "no se llamó a bot_resolver_usuario");
    assertEquals(rpcCall!.params.p_telegram_user_id, 999);
  } finally {
    _setServiceRoleClientForTests(null);
  }
});

Deno.test("resolveUserByTelegramId: un perfil con activo=false no resuelve usuario", async () => {
  // Lo que devuelve la RPC cuando el empleado está dado de baja en la app: el
  // chat sigue vinculado y bot_usuarios.activo sigue en true, y aun así no hay
  // usuario. Antes de la 237 este caso devolvía al usuario con su rol viejo.
  const mockSupabase = createMockSupabase({
    resolverResponse: { data: { ok: false, motivo: "perfil_inactivo" }, error: null },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(mockSupabase as any);

  try {
    assertEquals(await resolveUserByTelegramId(999), null);
  } finally {
    _setServiceRoleClientForTests(null);
  }
});

Deno.test("resolveUserByTelegramId: sin vincular tampoco resuelve", async () => {
  const mockSupabase = createMockSupabase({ resolveUserData: null });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(mockSupabase as any);

  try {
    assertEquals(await resolveUserByTelegramId(12345), null);
  } finally {
    _setServiceRoleClientForTests(null);
  }
});

Deno.test("handleUpdate usa el rol que devuelve el resolver, no el de bot_usuarios", async () => {
  const handleUpdate = await freshHandleUpdate();

  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  // Vinculado como preventista; hoy es admin en perfiles. El audit del mensaje
  // tiene que decir admin.
  const { client, spy } = createRouterMockSupabase({
    resolverUser: {
      telegram_user_id: 999,
      perfil_id: "55555555-5555-5555-5555-555555555555",
      rol: "admin",
      sucursal_id: 1,
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 237,
      message: {
        message_id: 237,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Tito" },
        text: "/ayuda",
      },
    });

    const auditMensaje = spy.inserts.find((i) =>
      i.table === "bot_audit_log" && i.row.tipo === "mensaje"
    );
    assert(auditMensaje, "no se logueó audit del mensaje");
    assertEquals(auditMensaje!.row.rol, "admin");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

// ============================================================================
// 4 ter. OTP de 8 caracteres y lockout del canje (mig 237)
// ============================================================================

Deno.test("handleUpdate /vincular con un código de 6 chars no llama al RPC", async () => {
  const handleUpdate = await freshHandleUpdate();

  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({});
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 4,
      message: {
        message_id: 4,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Tito" },
        text: "/vincular ABC123", // el formato viejo: 6 chars
      },
    });

    const rpcCalls = spy.rpcCalls.filter((c) => c.fn === "canjear_codigo_vinculacion_bot");
    assertEquals(rpcCalls.length, 0, "un código de 6 chars no tiene que llegar al canje");

    const errorMsg = fetchMock.sent.find((s) => {
      const sBody = (s as { body?: string }).body ?? "";
      return sBody.includes("8 caracteres");
    });
    assert(errorMsg, "se debió avisar que ahora son 8 caracteres");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("handleUpdate /vincular bloqueado avisa cuántos minutos faltan", async () => {
  const handleUpdate = await freshHandleUpdate();

  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  // El sexto intento fallido dentro de la ventana: la RPC ya no mira el código
  // y devuelve el lockout con lo que falta.
  const { client, spy } = createRouterMockSupabase({
    rpcByFn: {
      canjear_codigo_vinculacion_bot: {
        data: {
          success: false,
          error: "bloqueado",
          segundos_restantes: 540,
        },
        error: null,
      },
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 5,
      message: {
        message_id: 5,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Tito" },
        text: "/vincular K7QX2M9P",
      },
    });

    const aviso = fetchMock.sent.find((s) => {
      const sBody = (s as { body?: string }).body ?? "";
      return sBody.includes("Demasiados intentos") && sBody.includes("9 minutos");
    });
    assert(aviso, "no se avisó del bloqueo con los minutos que faltan");

    const auditFail = spy.inserts.find((i) =>
      i.table === "bot_audit_log" && i.row.tool_name === "vincular" &&
      (i.row.resultado_meta as { error?: string })?.error === "bloqueado"
    );
    assert(auditFail, "no se auditó el intento bloqueado");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

// ============================================================================
// 5. parseCommand
// ============================================================================

Deno.test("parseCommand extrae /<name> + rawArgs", () => {
  assertEquals(parseCommand("/cliente Pepe"), {
    command: "/cliente",
    rawArgs: "Pepe",
  });
  assertEquals(parseCommand("/start"), { command: "/start", rawArgs: "" });
  assertEquals(parseCommand("/saldo  42"), {
    command: "/saldo",
    rawArgs: "42",
  });
});

Deno.test("parseCommand strip @bot_name sufix", () => {
  assertEquals(parseCommand("/cliente@mi_bot Pepe"), {
    command: "/cliente",
    rawArgs: "Pepe",
  });
  assertEquals(parseCommand("/start@mi_bot"), {
    command: "/start",
    rawArgs: "",
  });
});

Deno.test("parseCommand normaliza a lowercase", () => {
  assertEquals(parseCommand("/CLIENTE Pepe"), {
    command: "/cliente",
    rawArgs: "Pepe",
  });
  assertEquals(parseCommand("/Ayuda"), {
    command: "/ayuda",
    rawArgs: "",
  });
});

Deno.test("parseCommand retorna null si no es comando", () => {
  assertEquals(parseCommand("hola"), null);
  assertEquals(parseCommand(""), null);
  assertEquals(parseCommand("   "), null);
  assertEquals(parseCommand("/-invalido"), null);
});

// ============================================================================
// 6/7/8. Tests de comandos del router (mock más completo + import dinámico)
// ============================================================================
//
// Estos tests usan un mock de Supabase más completo que el de la sección 4
// (los handlers de tools encadenan select+eq+or+order+limit, no solo
// eq+maybeSingle). Cada test resetea el registry y el singleton del cliente
// y vuelve a importar handlers.ts para que `bootCommands()` re-registre.

interface RouterMockSpy {
  rpcCalls: Array<{ fn: string; params: Record<string, unknown> }>;
  inserts: Array<{ table: string; row: Record<string, unknown> }>;
  selectQueries: Array<{ table: string; cols: string; filters: unknown[] }>;
  deletes: Array<{ table: string; filters: unknown[] }>;
  updates: Array<{ table: string; row: Record<string, unknown>; filters: unknown[] }>;
}

interface RouterMockOpts {
  /** Respuesta para `.rpc(...)`. Puede variar por nombre de RPC. */
  rpcByFn?: Record<string, { data: unknown; error: { message: string } | null }>;
  /** Respuesta para `.from(table).select(...).<chain>` resuelto como await. */
  selectResponseByTable?: Record<string, {
    data: unknown[] | null;
    error: { message: string } | null;
    count?: number | null;
  }>;
  /** Respuesta para `.from(table).select(...).<chain>.maybeSingle()`. */
  maybeSingleByTable?: Record<string, {
    data: Record<string, unknown> | null;
    error: { message: string } | null;
  }>;
  /**
   * Usuario que `bot_resolver_usuario` devuelve para el chat del update;
   * null o ausente = chat sin vincular.
   */
  resolverUser?: Record<string, unknown> | null;
}

// deno-lint-ignore no-explicit-any
function createRouterMockSupabase(opts: RouterMockOpts = {}): { client: any; spy: RouterMockSpy } {
  const spy: RouterMockSpy = {
    rpcCalls: [],
    inserts: [],
    selectQueries: [],
    deletes: [],
    updates: [],
  };

  function makeBuilder(table: string) {
    const filters: unknown[] = [];
    let isSelect = false;
    let isDelete = false;
    let isUpdate = false;
    let cols = "";

    // deno-lint-ignore no-explicit-any
    const builder: any = {
      insert(row: Record<string, unknown>) {
        spy.inserts.push({ table, row });
        return Promise.resolve({ error: null });
      },
      select(c: string, _selOpts?: Record<string, unknown>) {
        isSelect = true;
        cols = c;
        spy.selectQueries.push({ table, cols, filters });
        return builder;
      },
      delete() {
        isDelete = true;
        spy.deletes.push({ table, filters });
        return builder;
      },
      update(row: Record<string, unknown>) {
        isUpdate = true;
        spy.updates.push({ table, row, filters });
        return builder;
      },
      eq(col: string, val: unknown) {
        filters.push({ type: "eq", col, val });
        return builder;
      },
      neq(col: string, val: unknown) {
        filters.push({ type: "neq", col, val });
        return builder;
      },
      or(expr: string) {
        filters.push({ type: "or", expr });
        return builder;
      },
      order(col: string, _opts?: Record<string, unknown>) {
        filters.push({ type: "order", col });
        return builder;
      },
      limit(n: number) {
        filters.push({ type: "limit", n });
        return builder;
      },
      maybeSingle() {
        const r = opts.maybeSingleByTable?.[table] ??
          { data: null, error: null };
        return Promise.resolve(r);
      },
      // Thenable: cuando se hace `await query` sin terminator explícito,
      // resolvemos con selectResponseByTable[table] o {error: null} para
      // delete/update.
      // deno-lint-ignore no-explicit-any
      then(onFulfilled?: (v: any) => any, onRejected?: (e: any) => any) {
        // update(...).select(...): las filas que tocó, de selectResponseByTable.
        if (isUpdate && isSelect) {
          return Promise.resolve(
            opts.selectResponseByTable?.[table] ?? { data: [], error: null },
          ).then(onFulfilled, onRejected);
        }
        if (isDelete || isUpdate) {
          return Promise.resolve({ error: null }).then(onFulfilled, onRejected);
        }
        if (!isSelect) {
          return Promise.resolve({ data: [], error: null }).then(
            onFulfilled,
            onRejected,
          );
        }
        const r = opts.selectResponseByTable?.[table] ??
          { data: [], error: null, count: 0 };
        return Promise.resolve(r).then(onFulfilled, onRejected);
      },
    };
    return builder;
  }

  const client = {
    from(table: string) {
      return makeBuilder(table);
    },
    rpc(fn: string, params: Record<string, unknown>) {
      spy.rpcCalls.push({ fn, params });
      if (fn === "bot_resolver_usuario" && !opts.rpcByFn?.[fn]) {
        return Promise.resolve(resolverPayload(opts.resolverUser ?? null));
      }
      const r = opts.rpcByFn?.[fn] ?? { data: null, error: null };
      return Promise.resolve(r);
    },
  };
  return { client, spy };
}

async function freshHandleUpdate() {
  // Limpia el registry de tools, el de comandos y el flag _booted del módulo
  // handlers.ts — el primer call a handleUpdate va a re-bootear todo. Esto
  // asegura que cada test arranca con el registry limpio (importante porque
  // registerCommand throws on duplicate).
  _clearToolsForTests();
  _resetRegisterFlagForTests();
  clearCommandsForTests();
  const mod = await import("../telegram-webhook/handlers.ts");
  if (typeof mod._resetBootForTests === "function") {
    mod._resetBootForTests();
  }
  return mod.handleUpdate as (u: import("../_shared/types.ts").TelegramUpdate) => Promise<void>;
}

Deno.test("/cliente Pe flow: invoca buscar_cliente y manda mensaje MarkdownV2", async () => {
  const handleUpdate = await freshHandleUpdate();

  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: {
      telegram_user_id: 999,
      perfil_id: "33333333-3333-3333-3333-333333333333",
      rol: "preventista",
      sucursal_id: 1,
      activo: true,
    },
    rpcByFn: {
      bot_buscar_cliente: {
        data: [
          {
            id: 42,
            codigo: 100,
            nombre_fantasia: "Pepito SA",
            razon_social: null,
            saldo_cuenta: "1500",
            direccion: "Calle 1",
            zona: "Centro",
            sucursal_id: 1,
          },
        ],
        error: null,
      },
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);

  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 100,
      message: {
        message_id: 100,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Tito" },
        text: "/cliente Pe",
      },
    });

    // Se invocó al RPC bot_buscar_cliente con el q + scope del preventista.
    const rpcCall = spy.rpcCalls.find((c) => c.fn === "bot_buscar_cliente");
    assert(rpcCall, "no se invocó al RPC bot_buscar_cliente");
    assertEquals(rpcCall!.params.p_q, "Pe");
    assertEquals(rpcCall!.params.p_rol, "preventista");
    assertEquals(rpcCall!.params.p_sucursal_id, 1);
    assertEquals(
      rpcCall!.params.p_perfil_id,
      "33333333-3333-3333-3333-333333333333",
    );

    // Se mandó al menos un mensaje a Telegram (con MarkdownV2 + el nombre).
    const msg = fetchMock.sent.find((s) => {
      const sBody = (s as { body?: string }).body ?? "";
      return sBody.includes("Pepito SA") && sBody.includes("MarkdownV2");
    });
    assert(msg, "no se mandó el mensaje formateado de buscar_cliente");

    // Inline keyboard adjunto: callback_data v1:cliente:42 (action=cliente)
    // y label con el nombre del cliente.
    const msgBody = (msg as { body?: string }).body ?? "";
    assertStringIncludes(
      msgBody,
      "reply_markup",
      "el mensaje debe llevar reply_markup con el inline keyboard",
    );
    assertStringIncludes(
      msgBody,
      "v1:cliente:42",
      "el callback_data del botón debe ser v1:cliente:<id>",
    );
    assertStringIncludes(msgBody, "Ver ficha", "el botón debe decir Ver ficha");

    // Se logueó el comando (tipo=comando, tool_name=cliente).
    const auditCmd = spy.inserts.find((i) =>
      i.table === "bot_audit_log" && i.row.tool_name === "cliente" &&
      i.row.tipo === "comando"
    );
    assert(auditCmd, "no se logueó audit del comando /cliente");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("/saldo 42 flow: invoca ficha_cliente con cliente_id=42", async () => {
  const handleUpdate = await freshHandleUpdate();

  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: {
      telegram_user_id: 999,
      perfil_id: "33333333-3333-3333-3333-333333333333",
      rol: "preventista",
      sucursal_id: 1,
      activo: true,
    },
    rpcByFn: {
      obtener_resumen_cuenta_cliente_bot: {
        data: {
          saldo_actual: 1500,
          limite_credito: 5000,
          credito_disponible: 3500,
          total_pedidos: 10,
          total_compras: 50000,
          total_pagos: 48500,
          pedidos_pendientes_pago: 2,
          ultimo_pedido: "2026-04-20",
          ultimo_pago: "2026-04-15",
        },
        error: null,
      },
    },
    maybeSingleByTable: {
      clientes: {
        data: {
          id: 42,
          codigo: 100,
          nombre_fantasia: "Pepito SA",
          razon_social: null,
          direccion: "Calle 1",
          telefono: "+541112345678",
          zona: "Centro",
          sucursal_id: 1,
        },
        error: null,
      },
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);

  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 101,
      message: {
        message_id: 101,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Tito" },
        text: "/saldo 42",
      },
    });

    // Verificar que el RPC se llamó con el cliente_id correcto.
    const rpcCall = spy.rpcCalls.find((c) =>
      c.fn === "obtener_resumen_cuenta_cliente_bot"
    );
    assert(rpcCall, "no se llamó al RPC obtener_resumen_cuenta_cliente_bot");
    assertEquals(rpcCall!.params.p_cliente_id, 42);

    // Mensaje de ficha enviado en MarkdownV2 con el nombre del cliente.
    const msg = fetchMock.sent.find((s) => {
      const sBody = (s as { body?: string }).body ?? "";
      return sBody.includes("Pepito SA") && sBody.includes("MarkdownV2") &&
        sBody.includes("Saldo actual");
    });
    assert(msg, "no se mandó la ficha formateada");

    // Audit del comando /saldo.
    const auditCmd = spy.inserts.find((i) =>
      i.table === "bot_audit_log" && i.row.tool_name === "saldo" &&
      i.row.tipo === "comando"
    );
    assert(auditCmd, "no se logueó audit del comando /saldo");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("/misclientes con rol admin: bloqueado por scope", async () => {
  const handleUpdate = await freshHandleUpdate();

  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: {
      telegram_user_id: 999,
      perfil_id: "33333333-3333-3333-3333-333333333333",
      rol: "admin",
      sucursal_id: 1, // con sucursal: lo que se prueba es el scope (sin sucursal frena antes, SEG-06)
      activo: true,
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);

  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 102,
      message: {
        message_id: 102,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Admin" },
        text: "/misclientes",
      },
    });

    // El RPC bot_mis_clientes NO debe haberse llamado.
    const rpcCall = spy.rpcCalls.find((c) => c.fn === "bot_mis_clientes");
    assertEquals(rpcCall, undefined, "no debió invocarse el tool bot_mis_clientes");

    // Mensaje de scope-block.
    const msg = fetchMock.sent.find((s) => {
      const sBody = (s as { body?: string }).body ?? "";
      return sBody.includes("preventista") && sBody.includes("solo para");
    });
    assert(msg, "no se mandó el mensaje de scope bloqueado");

    // Audit con blocked=rol_no_permitido.
    const auditBlock = spy.inserts.find((i) =>
      i.table === "bot_audit_log" && i.row.tool_name === "misclientes" &&
      (i.row.resultado_meta as { blocked?: string })?.blocked ===
        "rol_no_permitido"
    );
    assert(auditBlock, "no se logueó audit del scope-block");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("/recorrido con rol preventista: bloqueado por scope", async () => {
  const handleUpdate = await freshHandleUpdate();

  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: {
      telegram_user_id: 999,
      perfil_id: "33333333-3333-3333-3333-333333333333",
      rol: "preventista",
      sucursal_id: 1,
      activo: true,
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);

  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 103,
      message: {
        message_id: 103,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Pre" },
        text: "/recorrido",
      },
    });

    // bot_mi_recorrido NO debe haberse llamado.
    const rpcCall = spy.rpcCalls.find((c) => c.fn === "bot_mi_recorrido");
    assertEquals(rpcCall, undefined);

    const msg = fetchMock.sent.find((s) => {
      const sBody = (s as { body?: string }).body ?? "";
      return sBody.includes("transportista") && sBody.includes("solo para");
    });
    assert(msg, "no se mandó el mensaje de scope bloqueado");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("/comando_desconocido manda 'no reconocido'", async () => {
  const handleUpdate = await freshHandleUpdate();

  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client } = createRouterMockSupabase({
    resolverUser: {
      telegram_user_id: 999,
      perfil_id: "33333333-3333-3333-3333-333333333333",
      rol: "preventista",
      sucursal_id: 1,
      activo: true,
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);

  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 104,
      message: {
        message_id: 104,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Tito" },
        text: "/comando_inexistente foo",
      },
    });

    const msg = fetchMock.sent.find((s) => {
      const sBody = (s as { body?: string }).body ?? "";
      return sBody.includes("no reconocido");
    });
    assert(msg, "no se mandó el mensaje 'no reconocido'");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

// ============================================================================
// /sugerencias (clientes atrasados) — scope check + parsing del límite
// ============================================================================

Deno.test("/sugerencias con preventista invoca tool con limit default 10", async () => {
  const handleUpdate = await freshHandleUpdate();

  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: {
      telegram_user_id: 999,
      perfil_id: "33333333-3333-3333-3333-333333333333",
      rol: "preventista",
      sucursal_id: 1,
      activo: true,
    },
    rpcByFn: {
      // mig 308: /sugerencias usa clientes_atrasados (antes, la RFM).
      bot_clientes_atrasados: {
        data: {
          cartera: "preventista",
          montos: "propios",
          clientes_en_cartera: 40,
          por_estado: { al_dia: 39, atrasado: 1 },
          atrasados: 1,
          monto_mensual_en_riesgo: 50000,
          clientes: [
            {
              cliente_id: 1,
              codigo: 100,
              nombre: "Almacén Test",
              zona: "Centro",
              es_comodin: false,
              saldo: 0,
              ultima_compra: "2026-09-20",
              dias_sin_comprar: 17,
              frecuencia_dias: 7,
              ratio: 2.43,
              estado: "atrasado",
              monto_mensual: 50000,
            },
          ],
        },
        error: null,
      },
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);

  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 200,
      message: {
        message_id: 200,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Pre" },
        text: "/sugerencias",
      },
    });

    // Se llamó al RPC con limit default = 10.
    const rpcCall = spy.rpcCalls.find((c) => c.fn === "bot_clientes_atrasados");
    assert(rpcCall, "no se llamó al RPC bot_clientes_atrasados");
    assertEquals(rpcCall!.params.p_limit, 10);
    assertEquals(rpcCall!.params.p_sucursal_id, 1);

    // Mensaje formateado en MarkdownV2 con el nombre del cliente.
    const msg = fetchMock.sent.find((s) => {
      const sBody = (s as { body?: string }).body ?? "";
      return sBody.includes("Almacén Test") && sBody.includes("MarkdownV2");
    });
    assert(msg, "no se mandó el mensaje formateado de /sugerencias");

    // Audit del comando.
    const auditCmd = spy.inserts.find((i) =>
      i.table === "bot_audit_log" && i.row.tool_name === "sugerencias" &&
      i.row.tipo === "comando"
    );
    assert(auditCmd, "no se logueó audit del comando /sugerencias");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("/sugerencias 5 con preventista invoca tool con limit=5", async () => {
  const handleUpdate = await freshHandleUpdate();

  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: {
      telegram_user_id: 999,
      perfil_id: "33333333-3333-3333-3333-333333333333",
      rol: "preventista",
      sucursal_id: 1,
      activo: true,
    },
    rpcByFn: {
      bot_clientes_atrasados: {
        data: { clientes_en_cartera: 0, atrasados: 0, monto_mensual_en_riesgo: 0, clientes: [] },
        error: null,
      },
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);

  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 201,
      message: {
        message_id: 201,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Pre" },
        text: "/sugerencias 5",
      },
    });

    // Se llamó al RPC con limit = 5 (parseado del arg).
    const rpcCall = spy.rpcCalls.find((c) => c.fn === "bot_clientes_atrasados");
    assert(rpcCall, "no se llamó al RPC bot_clientes_atrasados");
    assertEquals(rpcCall!.params.p_limit, 5);
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

// mig 308: admin y encargado también la usan; el transportista no.
Deno.test("/sugerencias con rol transportista: bloqueado por scope", async () => {
  const handleUpdate = await freshHandleUpdate();

  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: {
      telegram_user_id: 999,
      perfil_id: "33333333-3333-3333-3333-333333333333",
      rol: "transportista",
      sucursal_id: 1, // con sucursal: lo que se prueba es el scope (sin sucursal frena antes, SEG-06)
      activo: true,
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);

  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 202,
      message: {
        message_id: 202,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Admin" },
        text: "/sugerencias",
      },
    });

    // El RPC NO debe haberse llamado.
    const rpcCall = spy.rpcCalls.find((c) => c.fn === "bot_clientes_atrasados");
    assertEquals(rpcCall, undefined, "no debió invocarse bot_clientes_atrasados");

    // Mensaje de scope-block con "preventista" en el texto.
    const msg = fetchMock.sent.find((s) => {
      const sBody = (s as { body?: string }).body ?? "";
      return sBody.includes("preventista") && sBody.includes("solo para");
    });
    assert(msg, "no se mandó el mensaje de scope bloqueado");

    // Audit con blocked=rol_no_permitido.
    const auditBlock = spy.inserts.find((i) =>
      i.table === "bot_audit_log" && i.row.tool_name === "sugerencias" &&
      (i.row.resultado_meta as { blocked?: string })?.blocked ===
        "rol_no_permitido"
    );
    assert(auditBlock, "no se logueó audit del scope-block");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

// ============================================================================
// Fase 3 commands: /menu, /reset, /desvincular, errorMessageFor
// ============================================================================

const linkedAdmin = {
  telegram_user_id: 999,
  perfil_id: "11111111-1111-1111-1111-111111111111",
  rol: "admin",
  sucursal_id: 1,
  activo: true,
};
const linkedPreventista = {
  telegram_user_id: 888,
  perfil_id: "22222222-2222-2222-2222-222222222222",
  rol: "preventista",
  sucursal_id: 1,
  activo: true,
};

Deno.test("/menu (admin) manda keyboard con opciones para admin", async () => {
  const handleUpdate = await freshHandleUpdate();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client } = createRouterMockSupabase({
    resolverUser: linkedAdmin,
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1700000000,
        chat: { id: 999, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Admin" },
        text: "/menu",
      },
    });
    const sent = fetchMock.sent.find((s) =>
      ((s as { body?: string }).body ?? "").includes("¿Qué querés hacer?")
    );
    assert(sent, "no se mandó el mensaje del menú");
    const body = (sent as { body?: string }).body ?? "";
    assertStringIncludes(body, "Buscar cliente");
    assertStringIncludes(body, "Buscar producto");
    assertStringIncludes(body, "Ayuda");
    assertStringIncludes(body, "v1:menu:buscar_cliente");
    assertStringIncludes(body, "v1:menu:buscar_producto");
    assertStringIncludes(body, "v1:menu:ayuda");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("/menu (preventista) keyboard incluye Mis clientes y Sugerencias", async () => {
  const handleUpdate = await freshHandleUpdate();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client } = createRouterMockSupabase({
    resolverUser: linkedPreventista,
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1700000000,
        chat: { id: 888, type: "private" },
        from: { id: 888, is_bot: false, first_name: "Vendedor" },
        text: "/menu",
      },
    });
    const sent = fetchMock.sent.find((s) =>
      ((s as { body?: string }).body ?? "").includes("Mis clientes")
    );
    assert(sent, "no se mandó el menú con 'Mis clientes'");
    const body = (sent as { body?: string }).body ?? "";
    assertStringIncludes(body, "Sugerencias");
    assertStringIncludes(body, "v1:menu:mis_clientes");
    assertStringIncludes(body, "v1:menu:sugerencias");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("/reset borra bot_conversaciones y manda confirmación", async () => {
  const handleUpdate = await freshHandleUpdate();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: linkedAdmin,
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1700000000,
        chat: { id: 999, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Admin" },
        text: "/reset",
      },
    });
    const del = spy.deletes.find((d) => d.table === "bot_conversaciones");
    assert(del, "no se hizo delete sobre bot_conversaciones");
    const eq = (del!.filters as Array<Record<string, unknown>>).find((f) =>
      f.type === "eq" && f.col === "telegram_user_id"
    );
    assert(eq, "delete debió tener eq(telegram_user_id)");
    assertEquals(eq!.val, 999);

    const confirm = fetchMock.sent.find((s) =>
      ((s as { body?: string }).body ?? "").includes("borré la memoria")
    );
    assert(confirm, "no se mandó confirmación de reset");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("/desvincular hace soft delete (activo=false) y confirma", async () => {
  const handleUpdate = await freshHandleUpdate();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: linkedAdmin,
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1700000000,
        chat: { id: 999, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Admin" },
        text: "/desvincular",
      },
    });
    const upd = spy.updates.find((u) => u.table === "bot_usuarios");
    assert(upd, "no se hizo update sobre bot_usuarios");
    assertEquals(upd!.row.activo, false);
    const eq = (upd!.filters as Array<Record<string, unknown>>).find((f) =>
      f.type === "eq" && f.col === "telegram_user_id"
    );
    assert(eq, "update debió tener eq(telegram_user_id)");
    assertEquals(eq!.val, 999);

    const confirm = fetchMock.sent.find((s) =>
      ((s as { body?: string }).body ?? "").includes("desvinculé")
    );
    assert(confirm, "no se mandó confirmación de desvincular");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("errorMessageFor: 429/rate limit -> mensaje 'saturado'", async () => {
  const { errorMessageFor } = await import("../telegram-webhook/handlers.ts");
  const r1 = errorMessageFor(new Error("Gemini 429: rate limited"));
  assertStringIncludes(r1, "saturado");
  const r2 = errorMessageFor(new Error("too many requests"));
  assertStringIncludes(r2, "saturado");
});

Deno.test("errorMessageFor: 403/forbidden -> mensaje de config", async () => {
  const { errorMessageFor } = await import("../telegram-webhook/handlers.ts");
  const r1 = errorMessageFor(new Error("Gemini 403: forbidden"));
  assertStringIncludes(r1, "config");
  const r2 = errorMessageFor(new Error("API_KEY_IP_ADDRESS_BLOCKED"));
  assertStringIncludes(r2, "config");
});

Deno.test("errorMessageFor: error genérico -> mensaje default", async () => {
  const { errorMessageFor } = await import("../telegram-webhook/handlers.ts");
  const r = errorMessageFor(new Error("ECONNRESET pillin"));
  assertStringIncludes(r, "problema procesando");
});

// ============================================================================
// /sucursal command (multi-sucursal)
// ============================================================================

const dosSucursalesAdmin = [
  {
    sucursal_id: 1,
    sucursales: { id: 1, nombre: "Tucuman", activa: true },
  },
  {
    sucursal_id: 2,
    sucursales: { id: 2, nombre: "Taco Pozo", activa: true },
  },
];

Deno.test("/sucursal sin args lista las asignadas con la activa marcada", async () => {
  const handleUpdate = await freshHandleUpdate();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: linkedAdmin,
    selectResponseByTable: {
      usuario_sucursales: {
        data: dosSucursalesAdmin,
        error: null,
      },
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1700000000,
        chat: { id: 999, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Admin" },
        text: "/sucursal",
      },
    });

    const sent = fetchMock.sent.find((s) =>
      ((s as { body?: string }).body ?? "").includes("Sucursales asignadas")
    );
    assert(sent, "no se mandó la lista de sucursales");
    const body = (sent as { body: string }).body;
    assertStringIncludes(body, "Tucuman");
    assertStringIncludes(body, "Taco Pozo");
    // Tucumán es la activa (linkedAdmin.sucursal_id=1) → debe llevar el ✓.
    assertStringIncludes(body, "✓");
    // Inline keyboard con callback_data sucursal_switch:1 y :2.
    assertStringIncludes(body, "sucursal_switch:1");
    assertStringIncludes(body, "sucursal_switch:2");

    // No debe haber UPDATE sobre bot_usuarios — solo listó.
    const upd = spy.updates.find((u) => u.table === "bot_usuarios");
    assertEquals(upd, undefined, "no debió hacer update solo por listar");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("/sucursal 2 cambia la activa y confirma", async () => {
  const handleUpdate = await freshHandleUpdate();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: linkedAdmin,
    selectResponseByTable: {
      usuario_sucursales: {
        data: dosSucursalesAdmin,
        error: null,
      },
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1700000000,
        chat: { id: 999, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Admin" },
        text: "/sucursal 2",
      },
    });

    // UPDATE bot_usuarios SET sucursal_id=2 WHERE telegram_user_id=999
    const upd = spy.updates.find((u) => u.table === "bot_usuarios");
    assert(upd, "debió updatear bot_usuarios");
    assertEquals(upd!.row.sucursal_id, 2);
    const eq = (upd!.filters as Array<Record<string, unknown>>).find((f) =>
      f.type === "eq" && f.col === "telegram_user_id"
    );
    assertEquals(eq!.val, 999);

    // Confirmación.
    const sent = fetchMock.sent.find((s) =>
      ((s as { body?: string }).body ?? "").includes("Sucursal activa")
    );
    assert(sent, "no se mandó confirmación");
    assertStringIncludes((sent as { body: string }).body, "Taco Pozo");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("/sucursal con id no asignado rechaza sin update", async () => {
  const handleUpdate = await freshHandleUpdate();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: linkedAdmin,
    selectResponseByTable: {
      usuario_sucursales: {
        data: dosSucursalesAdmin,
        error: null,
      },
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1700000000,
        chat: { id: 999, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Admin" },
        text: "/sucursal 99",
      },
    });

    // No debe hacer update.
    const upd = spy.updates.find((u) => u.table === "bot_usuarios");
    assertEquals(upd, undefined, "no debió updatear bot_usuarios");

    // Mensaje de error claro.
    const sent = fetchMock.sent.find((s) =>
      ((s as { body?: string }).body ?? "").includes("no está asignada")
    );
    assert(sent, "debió responder con error de no asignada");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("/sucursal con rol preventista es bloqueado por scope", async () => {
  const handleUpdate = await freshHandleUpdate();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: linkedPreventista,
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();

  try {
    await handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1700000000,
        chat: { id: 888, type: "private" },
        from: { id: 888, is_bot: false, first_name: "Prev" },
        text: "/sucursal",
      },
    });

    // No debe haber select sobre usuario_sucursales — el router cortó por scope.
    const sel = spy.selectQueries.find((q) => q.table === "usuario_sucursales");
    assertEquals(sel, undefined, "no debió tocar usuario_sucursales");

    // Mensaje de "comando es solo para".
    const sent = fetchMock.sent.find((s) =>
      ((s as { body?: string }).body ?? "").toLowerCase().includes("solo para")
    );
    assert(sent, "debió responder con 'comando solo para X'");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

// ============================================================================
// 296. Sólo chat privado, cupo de uso, sin transcribir a desconocidos
// ============================================================================

const PREVENTISTA_VINCULADO = {
  telegram_user_id: 999,
  perfil_id: "33333333-3333-3333-3333-333333333333",
  rol: "preventista",
  sucursal_id: 1,
  activo: true,
};

function textosEnviados(sent: Array<unknown>): string[] {
  return sent
    .filter((s) => String((s as { url: string }).url).endsWith("/sendMessage"))
    .map((s) => String((s as { body?: string }).body ?? ""));
}

Deno.test("296: en un grupo el bot no resuelve al usuario ni contesta", async () => {
  const handleUpdate = await freshHandleUpdate();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({ resolverUser: PREVENTISTA_VINCULADO });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();
  try {
    await handleUpdate({
      update_id: 2961,
      message: {
        message_id: 2961,
        date: 1700000000,
        chat: { id: -100555, type: "group" },
        from: { id: 999, is_bot: false, first_name: "Tito" },
        text: "/saldo 42",
      },
    });
    // Sólo el cupo de desconocidos (Bot-B21, contador aparte): no resuelve al usuario.
    assertEquals(spy.rpcCalls.map((c) => c.fn), ["bot_consumir_cupo_desconocido"]);
    assertEquals(textosEnviados(fetchMock.sent).length, 0, "no debió contestar en el grupo");
    const audit = spy.inserts.find((i) => i.table === "bot_audit_log");
    assertEquals(
      (audit?.row.resultado_meta as Record<string, unknown>)?.blocked,
      "chat_no_privado",
    );
  } finally {
    fetchMock.restore();
  }
});

Deno.test("296: con el cupo agotado no se llama al modelo", async () => {
  const handleUpdate = await freshHandleUpdate();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: PREVENTISTA_VINCULADO,
    rpcByFn: {
      bot_consumir_cupo: { data: { ok: false, motivo: "por_dia", conteo: 151 }, error: null },
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();
  try {
    await handleUpdate({
      update_id: 2962,
      message: {
        message_id: 2962,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Tito" },
        text: "¿cuánto le vendí a Pepito este mes?",
      },
    });
    const cupo = spy.rpcCalls.find((c) => c.fn === "bot_consumir_cupo");
    assertEquals(cupo?.params.p_telegram_user_id, 999);
    assert(
      !fetchMock.sent.some((s) => String((s as { url: string }).url).includes("generativelanguage")),
      "no debió llamar a Gemini",
    );
    assert(
      textosEnviados(fetchMock.sent).some((b) => b.includes("Llegaste al máximo")),
      "debió avisar que se agotó el cupo",
    );
  } finally {
    fetchMock.restore();
  }
});

Deno.test("296: los comandos no consumen cupo", async () => {
  const handleUpdate = await freshHandleUpdate();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({ resolverUser: PREVENTISTA_VINCULADO });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();
  try {
    await handleUpdate({
      update_id: 2963,
      message: {
        message_id: 2963,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Tito" },
        text: "/ayuda",
      },
    });
    assertEquals(spy.rpcCalls.some((c) => c.fn === "bot_consumir_cupo"), false);
  } finally {
    fetchMock.restore();
  }
});

Deno.test("296: un audio de alguien sin vincular no se transcribe", async () => {
  const handleUpdate = await freshHandleUpdate();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({ resolverUser: null });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();
  try {
    await handleUpdate({
      update_id: 2964,
      message: {
        message_id: 2964,
        date: 1700000000,
        chat: { id: 556, type: "private" },
        from: { id: 1234, is_bot: false, first_name: "Desconocido" },
        voice: { file_id: "abc", file_unique_id: "u-abc", duration: 12, mime_type: "audio/ogg" },
      },
    });
    assert(
      !fetchMock.sent.some((s) => String((s as { url: string }).url).endsWith("/getFile")),
      "no debió bajar el audio",
    );
    // Un no vinculado sólo gasta el cupo propio de desconocidos (Bot-B21), nunca el del modelo.
    assertEquals(
      spy.rpcCalls.filter((c) => c.fn === "bot_consumir_cupo").length,
      0,
    );
    assert(
      textosEnviados(fetchMock.sent).some((b) => b.includes("no estás vinculado")),
      "debió pedirle que se vincule",
    );
  } finally {
    fetchMock.restore();
  }
});

Deno.test("296: un error de red no filtra el token del bot", async () => {
  const { fetchSinFiltrarToken } = await import("../_shared/telegram.ts");
  const original = globalThis.fetch;
  const token = "123456:SECRETO-del-bot";
  globalThis.fetch = ((input: string | URL | Request) => {
    return Promise.reject(new TypeError(`error sending request for url (${String(input)})`));
  }) as typeof fetch;
  try {
    let mensaje = "";
    try {
      await fetchSinFiltrarToken(`https://api.telegram.org/file/bot${token}/voice/x.oga`, token);
    } catch (err) {
      mensaje = err instanceof Error ? err.message : String(err);
    }
    assert(mensaje.length > 0, "debió fallar");
    assert(!mensaje.includes("SECRETO"), `el mensaje filtra el token: ${mensaje}`);
    assertStringIncludes(mensaje, "<token>");
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test("296: resolveUserByTelegramId toma los roles extra y descarta los desconocidos", async () => {
  const { resolveUserByTelegramId } = await import("../_shared/auth.ts");
  const { client } = createRouterMockSupabase({
    rpcByFn: {
      bot_resolver_usuario: {
        data: {
          ok: true,
          perfil_id: "33333333-3333-3333-3333-333333333333",
          rol: "preventista",
          roles: ["preventista", "transportista", "superadmin"],
          sucursal_id: 2,
        },
        error: null,
      },
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const u = await resolveUserByTelegramId(999);
  assertEquals(u?.rol, "preventista");
  assertEquals(u?.roles, ["preventista", "transportista"]);
});

// ============================================================================
// #1311: voz con presupuesto, canje apagado por el admin, pedido cancelado
// ============================================================================

/** Los `text` de los sendMessage que salieron, ya parseados. */
function mensajesEnviados(sent: Array<unknown>): string[] {
  return sent
    .filter((s) => String((s as { url: string }).url).endsWith("/sendMessage"))
    .map((s) => {
      try {
        return String(JSON.parse(String((s as { body?: string }).body ?? "{}")).text ?? "");
      } catch {
        return "";
      }
    });
}

/**
 * fetch para una nota de voz: Telegram (getFile, la descarga y los envíos) y
 * Gemini como transcriptor, que contesta `transcripcion`. Anota cada llamada.
 */
function mockVozFetch(transcripcion: string): {
  restore: () => void;
  sent: Array<unknown>;
  geminiCalls: () => number;
  getFileCalls: () => number;
} {
  const original = globalThis.fetch;
  const sent: Array<unknown> = [];
  let gemini = 0;
  let getFile = 0;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    sent.push({ url, body: init?.body });
    if (url.includes("generativelanguage.googleapis.com")) {
      gemini++;
      return Promise.resolve(
        new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: transcripcion }] } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }
    if (url.endsWith("/getFile")) {
      getFile++;
      return Promise.resolve(
        new Response(JSON.stringify({ ok: true, result: { file_path: "voice/x.oga" } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
    if (url.includes("/file/bot")) {
      return Promise.resolve(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    }
    return Promise.resolve(
      new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }) as typeof fetch;
  return {
    restore: () => {
      globalThis.fetch = original;
    },
    sent,
    geminiCalls: () => gemini,
    getFileCalls: () => getFile,
  };
}

function updateDeVoz(updateId: number) {
  return {
    update_id: updateId,
    message: {
      message_id: updateId,
      date: 1700000000,
      chat: { id: 555, type: "private" as const },
      from: { id: 999, is_bot: false, first_name: "Tito" },
      voice: { file_id: "abc", file_unique_id: "u-abc", duration: 12, mime_type: "audio/ogg" },
    },
  };
}

Deno.test("1311: una nota de voz con el presupuesto agotado y sólo botones no consume cupo ni transcribe", async () => {
  const { MENSAJE_AUDIO_SIN_PRESUPUESTO } = await import("../_shared/llm/presupuesto.ts");
  const handleUpdate = await freshHandleUpdate();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  Deno.env.set("GEMINI_API_KEY", "test-gemini");
  Deno.env.set("BOT_TRANSCRIPTION_MODEL", "gemini");
  // Sin modelo más barato: el texto también pasa a sólo botones (decidirModelo).
  Deno.env.set("BOT_LLM_MODEL_FALLBACK", "ninguno");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: PREVENTISTA_VINCULADO,
    rpcByFn: {
      bot_costo_llm_estado: { data: { usd: 10.4, techo: 10, nivel: "agotado" }, error: null },
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const f = mockVozFetch("/ayuda");
  try {
    await handleUpdate(updateDeVoz(13111));

    assert(
      spy.rpcCalls.some((c) => c.fn === "bot_costo_llm_estado"),
      "debió mirar el presupuesto antes de transcribir",
    );
    assertEquals(
      spy.rpcCalls.some((c) => c.fn === "bot_consumir_cupo"),
      false,
      "no debió consumir cupo: no se hizo nada",
    );
    assertEquals(f.getFileCalls(), 0, "no debió pedir el archivo");
    assertEquals(f.geminiCalls(), 0, "no debió transcribir");
    assertEquals(
      spy.rpcCalls.some((c) => c.fn === "bot_costo_llm_sumar"),
      false,
      "no se gastó nada",
    );
    assertEquals(mensajesEnviados(f.sent), [MENSAJE_AUDIO_SIN_PRESUPUESTO]);
  } finally {
    f.restore();
    Deno.env.delete("GEMINI_API_KEY");
    Deno.env.delete("BOT_TRANSCRIPTION_MODEL");
    Deno.env.delete("BOT_LLM_MODEL_FALLBACK");
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
    _setServiceRoleClientForTests(null);
  }
});

Deno.test("1311: agotado pero con un modelo más barato, la voz se sigue escuchando (misma política que el texto)", async () => {
  const handleUpdate = await freshHandleUpdate();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  Deno.env.set("GEMINI_API_KEY", "test-gemini");
  Deno.env.set("BOT_TRANSCRIPTION_MODEL", "gemini");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: PREVENTISTA_VINCULADO,
    rpcByFn: {
      bot_costo_llm_estado: { data: { usd: 10.4, techo: 10, nivel: "agotado" }, error: null },
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const f = mockVozFetch("/ayuda");
  try {
    await handleUpdate(updateDeVoz(13112));

    assert(spy.rpcCalls.some((c) => c.fn === "bot_consumir_cupo"), "debió consumir el cupo");
    assert(f.getFileCalls() > 0, "debió bajar el audio");
    assert(spy.rpcCalls.some((c) => c.fn === "bot_costo_llm_sumar"), "debió sumar el costo del audio");
  } finally {
    f.restore();
    Deno.env.delete("GEMINI_API_KEY");
    Deno.env.delete("BOT_TRANSCRIPTION_MODEL");
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
    _setServiceRoleClientForTests(null);
  }
});

Deno.test("1311: una nota de voz con presupuesto ok transcribe y suma el costo del audio", async () => {
  const handleUpdate = await freshHandleUpdate();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  Deno.env.set("GEMINI_API_KEY", "test-gemini");
  Deno.env.set("BOT_TRANSCRIPTION_MODEL", "gemini");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: PREVENTISTA_VINCULADO,
    rpcByFn: {
      bot_costo_llm_estado: { data: { usd: 1, techo: 10, nivel: "ok" }, error: null },
      bot_consumir_cupo: { data: { ok: true }, error: null },
      bot_costo_llm_sumar: {
        data: { usd: 1.0006, techo: 10, nivel: "ok", avisar: null },
        error: null,
      },
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  // "/ayuda": la transcripción se trata como un comando, sin pasar por el modelo del chat.
  const f = mockVozFetch("/ayuda");
  try {
    await handleUpdate(updateDeVoz(13112));

    const nombres = spy.rpcCalls.map((c) => c.fn);
    assert(nombres.includes("bot_costo_llm_estado"));
    assert(nombres.includes("bot_consumir_cupo"));
    assertEquals(f.geminiCalls(), 1, "debió transcribir una vez");

    // El presupuesto se mira antes de consumir cupo y de transcribir.
    assert(nombres.indexOf("bot_costo_llm_estado") < nombres.indexOf("bot_consumir_cupo"));

    const suma = spy.rpcCalls.find((c) => c.fn === "bot_costo_llm_sumar");
    assert(suma, "debió sumar el costo de la transcripción");
    assert(Number(suma!.params.p_usd) > 0, `p_usd debía ser > 0 (${suma!.params.p_usd})`);
    // 12 s de gemini: 12/60 * 0,003.
    assertEquals(Number(suma!.params.p_usd), 0.0006);
    assertEquals(suma!.params.p_llamadas, 1);
    // Se suma después de transcribir.
    assert(nombres.indexOf("bot_consumir_cupo") < nombres.indexOf("bot_costo_llm_sumar"));
    assert(
      mensajesEnviados(f.sent).some((m) => m.includes('Te entendí: "/ayuda"')),
      "debió mostrar lo que entendió",
    );
  } finally {
    f.restore();
    Deno.env.delete("GEMINI_API_KEY");
    Deno.env.delete("BOT_TRANSCRIPTION_MODEL");
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
    _setServiceRoleClientForTests(null);
  }
});

Deno.test("1311: /vincular con el bot apagado por un admin lo dice, sin 'error procesando'", async () => {
  const handleUpdate = await freshHandleUpdate();
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    rpcByFn: {
      canjear_codigo_vinculacion_bot: {
        data: { success: false, error: "apagado_por_admin" },
        error: null,
      },
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();
  try {
    await handleUpdate({
      update_id: 13113,
      message: {
        message_id: 13113,
        date: 1700000000,
        chat: { id: 555, type: "private" },
        from: { id: 999, is_bot: false, first_name: "Tito" },
        text: "/vincular K7QX2M9P",
      },
    });
    const textos = mensajesEnviados(fetchMock.sent);
    assert(
      textos.some((t) => t.includes("Un administrador te apagó el bot")),
      `debió avisar que un admin lo apagó: ${JSON.stringify(textos)}`,
    );
    assert(!textos.some((t) => t.includes("Hubo un error procesando")));
    const auditFail = spy.inserts.find((i) =>
      i.table === "bot_audit_log" && i.row.tool_name === "vincular" &&
      (i.row.resultado_meta as { error?: string })?.error === "apagado_por_admin"
    );
    assert(auditFail, "no se auditó el intento");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

const CONFIRMACION_PEDIDO = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function callbackDePedido(action: "pedido_confirmar" | "pedido_cancelar", updateId: number) {
  return {
    id: `cb-${updateId}`,
    from: { id: 999, is_bot: false, first_name: "Tito" },
    message: {
      message_id: updateId,
      date: 1700000000,
      chat: { id: 555, type: "private" as const },
    },
    data: `v1:${action}:${CONFIRMACION_PEDIDO}`,
  };
}

Deno.test("1311: confirmar un pedido que se canceló no lo crea y avisa que se canceló", async () => {
  await freshHandleUpdate();
  const { handleCallbackQuery } = await import("../telegram-webhook/handlers.ts");
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: PREVENTISTA_VINCULADO,
    maybeSingleByTable: {
      bot_pedidos_pendientes: {
        data: { items: [], cancelado_at: "2026-10-29T12:00:00Z" },
        error: null,
      },
    },
    rpcByFn: {
      crear_pedido_completo_bot: {
        data: { success: false, error: "pedido ya creado" },
        error: null,
      },
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();
  try {
    await handleCallbackQuery(callbackDePedido("pedido_confirmar", 13114));

    assertEquals(
      spy.rpcCalls.some((c) => c.fn === "crear_pedido_completo_bot"),
      false,
      "un pedido cancelado no debe llegar al RPC que lo crea",
    );
    const textos = mensajesEnviados(fetchMock.sent);
    assert(
      textos.some((t) => t.includes("Ese pedido lo cancelaste")),
      `debió contestar que se canceló: ${JSON.stringify(textos)}`,
    );
    assert(!textos.some((t) => t.includes("ya creado")), "no es un pedido 'ya creado'");
    assert(!textos.some((t) => t.includes("No pude crear el pedido")));
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("1311: cancelar un pedido marca consumido + cancelado_at, sólo si sigue vivo", async () => {
  await freshHandleUpdate();
  const { handleCallbackQuery } = await import("../telegram-webhook/handlers.ts");
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client, spy } = createRouterMockSupabase({
    resolverUser: PREVENTISTA_VINCULADO,
    // El UPDATE tocó el borrador: estaba vivo.
    selectResponseByTable: {
      bot_pedidos_pendientes: { data: [{ id: CONFIRMACION_PEDIDO }], error: null },
    },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();
  try {
    await handleCallbackQuery(callbackDePedido("pedido_cancelar", 13115));

    const upd = spy.updates.find((u) => u.table === "bot_pedidos_pendientes");
    assert(upd, "debió actualizar el pendiente");
    assertEquals(upd!.row.consumido, true);
    assertEquals(typeof upd!.row.cancelado_at, "string");
    assert(!Number.isNaN(Date.parse(String(upd!.row.cancelado_at))), "cancelado_at es una fecha");
    const eqs = (upd!.filters as Array<{ type: string; col?: string; val?: unknown }>)
      .filter((x) => x.type === "eq");
    // Sólo el suyo, sólo ese borrador y sólo si todavía no se consumió: uno ya
    // creado sigue creado.
    assert(eqs.some((x) => x.col === "id" && x.val === CONFIRMACION_PEDIDO));
    assert(eqs.some((x) => x.col === "perfil_id" && x.val === PREVENTISTA_VINCULADO.perfil_id));
    assert(eqs.some((x) => x.col === "consumido" && x.val === false));
    assert(mensajesEnviados(fetchMock.sent).some((t) => t.includes("Cancelado")));
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});

Deno.test("1311: cancelar un pedido que ya se creó no dice 'Cancelado'", async () => {
  await freshHandleUpdate();
  const { handleCallbackQuery } = await import("../telegram-webhook/handlers.ts");
  Deno.env.set("TELEGRAM_BOT_TOKEN", "test-token");
  const { client } = createRouterMockSupabase({
    resolverUser: PREVENTISTA_VINCULADO,
    // El UPDATE no tocó nada: el borrador ya estaba consumido.
    selectResponseByTable: { bot_pedidos_pendientes: { data: [], error: null } },
  });
  // deno-lint-ignore no-explicit-any
  _setServiceRoleClientForTests(client as any);
  const fetchMock = mockTelegramFetch();
  try {
    await handleCallbackQuery(callbackDePedido("pedido_cancelar", 13116));

    const enviados = mensajesEnviados(fetchMock.sent);
    assertEquals(enviados.some((t) => t.includes("❌ Cancelado")), false, "no lo canceló: no lo puede decir");
    assert(enviados.some((t) => t.includes("ya se había creado")), "tiene que decir que el pedido existe");
  } finally {
    fetchMock.restore();
    _setServiceRoleClientForTests(null);
    Deno.env.delete("TELEGRAM_BOT_TOKEN");
  }
});
