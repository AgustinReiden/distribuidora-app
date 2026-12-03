// Mig 325: aviso semanal de clientes atrasados para preventistas.
//
// Lo que importa: no usa ningún modelo, manda la lista con un botón de visita
// por cliente, no manda nada si no hay atrasados, y una corrida repetida en la
// misma fecha no duplica el mensaje: la marca se toma ANTES de mandar, con
// `bot_aviso_atrasados_reservar` (#1309).

import { assert, assertEquals, assertStringIncludes } from "std/assert/mod.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import { formatAvisoAtrasados, runAvisoAtrasados, runAvisosAtrasados } from "../telegram-digest/atrasados.ts";
import { normalizarDatos } from "../telegram-digest/preventista.ts";
import { _setServiceRoleClientForTests } from "../_shared/supabase.ts";

const ATRASADOS = {
  clientes_en_cartera: 187,
  atrasados: 12,
  monto_mensual_en_riesgo: 659857.2,
  clientes: [
    { cliente_id: 11, nombre: "Despensa Rita", dias_sin_comprar: 16, frecuencia_dias: 7, monto_mensual: 128251.67 },
    { cliente_id: 12, nombre: "Kiosco_Gladys", dias_sin_comprar: 17, frecuencia_dias: 8, monto_mensual: 54868.33 },
  ],
};

const DEST = { telegram_user_id: 555, perfil_id: "44444444-4444-4444-4444-444444444444", sucursal_id: 1 };

function mockSb(opts: {
  /** La marca previa: ok/enviando/skipped → la reserva da false; error → true. */
  previo?: string | null;
  /** Fuerza la respuesta de `bot_aviso_atrasados_reservar` (gana sobre `previo`). */
  reserva?: boolean;
  /** Error de la reserva (la base no contesta). */
  reservaError?: { message: string } | null;
  rpc?: Record<string, { data: unknown; error: { message: string } | null }>;
} = {}) {
  const upserts: Array<Record<string, unknown>> = [];
  const rpcs: Array<{ fn: string; params: Record<string, unknown> }> = [];
  // deno-lint-ignore no-explicit-any
  const b: any = {
    select: () => b,
    eq: () => b,
    maybeSingle: () => Promise.resolve({ data: opts.previo ? { status: opts.previo } : null, error: null }),
    upsert: (row: Record<string, unknown>) => {
      upserts.push(row);
      return Promise.resolve({ error: null });
    },
    insert: () => Promise.resolve({ error: null }),
  };
  // deno-lint-ignore no-explicit-any
  const client: any = {
    from: () => b,
    rpc: (fn: string, params: Record<string, unknown>) => {
      rpcs.push({ fn, params });
      if (fn === "bot_aviso_atrasados_reservar") {
        if (opts.reservaError) return Promise.resolve({ data: null, error: opts.reservaError });
        const yaTomada = opts.previo === "ok" || opts.previo === "enviando" || opts.previo === "skipped";
        return Promise.resolve({ data: opts.reserva ?? !yaTomada, error: null });
      }
      return Promise.resolve(opts.rpc?.[fn] ?? { data: [], error: null });
    },
  };
  return { client: client as SupabaseClient, upserts, rpcs };
}

function stubFetch() {
  const original = globalThis.fetch;
  const calls: Array<{ url: string; body: Record<string, unknown> | null }> = [];
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(input), body: init?.body ? JSON.parse(init.body as string) : null });
    return Promise.resolve(new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200 }));
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = original) };
}

function conEnv(fn: () => Promise<void>) {
  return async () => {
    Deno.env.set("TELEGRAM_BOT_TOKEN", "t");
    try {
      await fn();
    } finally {
      Deno.env.delete("TELEGRAM_BOT_TOKEN");
      _setServiceRoleClientForTests(null);
    }
  };
}

Deno.test("aviso: manda la lista sin modelo, con un botón de visita por cliente", conEnv(async () => {
  const { client, upserts, rpcs } = mockSb({ rpc: { bot_clientes_atrasados: { data: ATRASADOS, error: null } } });
  _setServiceRoleClientForTests(client as never);
  const f = stubFetch();
  try {
    const r = await runAvisoAtrasados(client, DEST, "2026-10-12");
    assertEquals(r.status, "ok");
    assertEquals(f.calls.filter((c) => !c.url.includes("api.telegram.org")).length, 0);
    const tg = f.calls.find((c) => c.url.includes("sendMessage"))!;
    assertEquals(tg.body?.chat_id, 555);
    assertEquals(tg.body?.parse_mode, undefined);
    const kb = tg.body?.reply_markup as { inline_keyboard: Array<Array<{ callback_data: string }>> };
    assertEquals(kb.inline_keyboard.map((f) => f[0].callback_data), ["v1:visita:11", "v1:visita:12"]);
    // Primero la marca, antes de mandar.
    assertEquals(rpcs[0], {
      fn: "bot_aviso_atrasados_reservar",
      params: { p_perfil_id: DEST.perfil_id, p_fecha: "2026-10-12", p_telegram_user_id: 555 },
    });
    // Su cartera, como preventista: nunca la sucursal entera.
    const datos = rpcs.find((c) => c.fn === "bot_clientes_atrasados")!;
    assertEquals(datos.params.p_rol, "preventista");
    assertEquals(datos.params.p_perfil_id, DEST.perfil_id);
    assertEquals(upserts.at(-1)?.status, "ok");
  } finally {
    f.restore();
  }
}));

Deno.test("aviso: sin clientes atrasados no manda nada y lo registra", conEnv(async () => {
  const { client, upserts } = mockSb({
    rpc: {
      bot_clientes_atrasados: {
        data: { clientes_en_cartera: 50, atrasados: 0, monto_mensual_en_riesgo: 0, clientes: [] },
        error: null,
      },
    },
  });
  const f = stubFetch();
  try {
    const r = await runAvisoAtrasados(client, DEST, "2026-10-12");
    assertEquals(r.status, "skipped");
    assertEquals(f.calls.length, 0);
    assertEquals(upserts.at(-1)?.status, "skipped");
  } finally {
    f.restore();
  }
}));

Deno.test("aviso: si ya salió en la fecha, la corrida siguiente no lo repite", conEnv(async () => {
  const { client, rpcs } = mockSb({ previo: "ok" });
  const f = stubFetch();
  try {
    const r = await runAvisoAtrasados(client, DEST, "2026-10-12");
    assertEquals(r.status, "skipped");
    assertEquals(r.reason, "ya_procesado");
    // Sólo la reserva (que dio false): ni datos ni Telegram.
    assertEquals(rpcs.map((c) => c.fn), ["bot_aviso_atrasados_reservar"]);
    assertEquals(f.calls.length, 0);
  } finally {
    f.restore();
  }
}));

Deno.test("aviso: un error de la RPC queda registrado y no manda mensaje", conEnv(async () => {
  const { client, upserts } = mockSb({ rpc: { bot_clientes_atrasados: { data: null, error: { message: "timeout" } } } });
  const f = stubFetch();
  try {
    const r = await runAvisoAtrasados(client, DEST, "2026-10-12");
    assertEquals(r.status, "error");
    assertEquals(f.calls.length, 0);
    assertEquals((upserts.at(-1)?.error_meta as Record<string, unknown>).stage, "datos");
  } finally {
    f.restore();
  }
}));

Deno.test("runAvisosAtrasados: pregunta a quién le toca con la hora y el día de la corrida", conEnv(async () => {
  const { client, rpcs } = mockSb({
    rpc: {
      bot_aviso_atrasados_destinatarios: { data: [DEST], error: null },
      bot_clientes_atrasados: { data: ATRASADOS, error: null },
    },
  });
  const f = stubFetch();
  try {
    const r = await runAvisosAtrasados(client, 8, 1, "2026-10-12");
    assertEquals(rpcs[0], { fn: "bot_aviso_atrasados_destinatarios", params: { p_hora: 8, p_dow: 1 } });
    assertEquals(r.map((x) => x.status), ["ok"]);
  } finally {
    f.restore();
  }
}));

// Bot-B19 (ola 3): el aviso de ayer que no salió se recupera hoy, con su fecha.
Deno.test("runAvisosAtrasados: el de ayer se reserva con la fecha de ayer y lo dice arriba", conEnv(async () => {
  const { client, rpcs } = mockSb({
    rpc: {
      bot_aviso_atrasados_destinatarios: {
        data: [{ ...DEST, sucursal_nombre: "Central", fecha: "2026-11-30", atrasado: true }],
        error: null,
      },
      bot_clientes_atrasados: { data: ATRASADOS, error: null },
    },
  });
  const f = stubFetch();
  try {
    const r = await runAvisosAtrasados(client, 10, 2, "2026-12-01");
    assertEquals(r.map((x) => x.status), ["ok"]);
    const reserva = rpcs.find((c) => c.fn === "bot_aviso_atrasados_reservar")!;
    assertEquals(reserva.params.p_fecha, "2026-11-30");
    const tg = f.calls.find((c) => c.url.includes("sendMessage"))!;
    assertStringIncludes(String(tg.body?.text), "Es el aviso del lun 30/11, que no salió a tiempo");
  } finally {
    f.restore();
  }
}));

Deno.test("runAvisosAtrasados: el de hoy y el de ayer del mismo perfil son dos mensajes", conEnv(async () => {
  const { client, rpcs } = mockSb({
    rpc: {
      bot_aviso_atrasados_destinatarios: {
        data: [
          { ...DEST, fecha: "2026-11-30", atrasado: true },
          { ...DEST, fecha: "2026-12-01", atrasado: false },
        ],
        error: null,
      },
      bot_clientes_atrasados: { data: ATRASADOS, error: null },
    },
  });
  const f = stubFetch();
  try {
    await runAvisosAtrasados(client, 10, 2, "2026-12-01");
    const fechas = rpcs.filter((c) => c.fn === "bot_aviso_atrasados_reservar").map((c) => c.params.p_fecha).sort();
    assertEquals(fechas, ["2026-11-30", "2026-12-01"]);
    const textos = f.calls.filter((c) => c.url.includes("sendMessage")).map((c) => String(c.body?.text));
    assertEquals(textos.filter((t) => t.includes("no salió a tiempo")).length, 1);
  } finally {
    f.restore();
  }
}));

Deno.test("formatAvisoAtrasados: explica qué es 'atrasado' y lista con la plata", () => {
  const t = formatAvisoAtrasados(normalizarDatos({ mis_atrasados: ATRASADOS }).mis_atrasados);
  assertStringIncludes(t, "Clientes que dejaron de comprar");
  assertStringIncludes(t, "el doble de lo que suelen tardar");
  assertStringIncludes(t, "12 clientes atrasados");
  assertStringIncludes(t, "Despensa Rita: 16 días sin comprar (compraba cada ~7)");
  assertStringIncludes(t, "…y 10 más: /atrasados");
  assert(t.includes("Tocá un cliente"));
});

Deno.test("aviso: reserva en false (otra corrida la tiene) → no manda ni registra", conEnv(async () => {
  const { client, rpcs, upserts } = mockSb({
    reserva: false,
    rpc: { bot_clientes_atrasados: { data: ATRASADOS, error: null } },
  });
  const f = stubFetch();
  try {
    const r = await runAvisoAtrasados(client, DEST, "2026-10-12");
    assertEquals(r, { perfil_id: DEST.perfil_id, status: "skipped", reason: "ya_procesado" });
    assertEquals(f.calls.length, 0);
    assertEquals(rpcs.some((c) => c.fn === "bot_clientes_atrasados"), false);
    assertEquals(upserts.length, 0);
  } finally {
    f.restore();
  }
}));

Deno.test("aviso: marca previa en 'enviando' no se retoma, pero en 'error' sí", conEnv(async () => {
  const f = stubFetch();
  try {
    const enviando = mockSb({ previo: "enviando", rpc: { bot_clientes_atrasados: { data: ATRASADOS, error: null } } });
    const r1 = await runAvisoAtrasados(enviando.client, DEST, "2026-10-12");
    assertEquals(r1.status, "skipped");
    assertEquals(f.calls.length, 0);

    const conError = mockSb({ previo: "error", rpc: { bot_clientes_atrasados: { data: ATRASADOS, error: null } } });
    _setServiceRoleClientForTests(conError.client as never);
    const r2 = await runAvisoAtrasados(conError.client, DEST, "2026-10-12");
    assertEquals(r2.status, "ok");
    assertEquals(f.calls.filter((c) => c.url.includes("sendMessage")).length, 1);
  } finally {
    f.restore();
  }
}));

Deno.test("aviso: si la reserva falla (error de la RPC) → status error y no manda", conEnv(async () => {
  const { client, rpcs, upserts } = mockSb({
    reservaError: { message: "connection reset" },
    rpc: { bot_clientes_atrasados: { data: ATRASADOS, error: null } },
  });
  const f = stubFetch();
  try {
    const r = await runAvisoAtrasados(client, DEST, "2026-10-12");
    assertEquals(r.status, "error");
    assertStringIncludes(r.reason ?? "", "connection reset");
    assertEquals(f.calls.length, 0, "sin marca no se manda");
    assertEquals(rpcs.some((c) => c.fn === "bot_clientes_atrasados"), false);
    assertEquals(upserts.length, 0);
  } finally {
    f.restore();
  }
}));
