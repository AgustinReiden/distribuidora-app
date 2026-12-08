// Tests para la alerta de crédito de previsualizar_pedido (#531/#587).
//
// El bot alertaba sólo cuando `limite_credito` estaba cargado (1 de 718
// clientes en prod). El dueño pidió el mismo criterio que la app: avisar
// también por `saldo_cuenta > 0` (deuda previa), que es lo que muestra
// `avisoDeudaCliente` en `src/utils/deudaCliente.ts` y lo que usa 121 de esos
// 718 clientes. Cubrimos las dos ramas + que "límite superado" pisa a "deuda"
// cuando las dos aplican (es la alerta más específica).
//
// Correr con: deno task test (desde supabase/functions/).

import { assert, assertEquals } from "std/assert/mod.ts";
import type { SupabaseClient } from "@supabase/supabase-js";

import { previsualizarPedidoTool } from "../_shared/tools/preventista/previsualizar_pedido.ts";
import type { ToolContext } from "../_shared/tools/base.ts";

// ============================================================================
// Mock genérico: cada tabla resuelve con un dato fijo sin importar la cadena
// de builder que se le aplique (select/eq/in/order/limit/maybeSingle/single).
// A esta tool no le probamos la lógica de pricing (eso lo cubre
// orquestacion_precios.test.ts) — con las tablas de pricing vacías el total
// queda en precio de lista, que es lo que necesitamos para la alerta de
// crédito.
// ============================================================================

interface TableConfig {
  /** Para `.await` sin terminator explícito (selects planos). */
  select?: { data: unknown; error: { message: string } | null };
  /** Para `.maybeSingle()`. */
  maybeSingle?: { data: unknown; error: { message: string } | null };
  /** Para `.insert(...).select(...).single()`. */
  single?: { data: unknown; error: { message: string } | null };
}

function createMockSupabase(
  perTable: Record<string, TableConfig>,
  /** Si se pasa, cada `.insert(payload)` se anota acá por tabla. */
  inserts?: Record<string, unknown[]>,
): SupabaseClient {
  // deno-lint-ignore no-explicit-any
  const client: any = {
    from(table: string) {
      const cfg = perTable[table] ?? {};
      // deno-lint-ignore no-explicit-any
      const builder: any = {
        select() {
          return builder;
        },
        insert(payload: unknown) {
          if (inserts) (inserts[table] ??= []).push(payload);
          return builder;
        },
        eq() {
          return builder;
        },
        in() {
          return builder;
        },
        lte() {
          return builder;
        },
        gte() {
          return builder;
        },
        or() {
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        maybeSingle() {
          return Promise.resolve(
            cfg.maybeSingle ?? { data: null, error: null },
          );
        },
        single() {
          return Promise.resolve(cfg.single ?? { data: null, error: null });
        },
        then(
          // deno-lint-ignore no-explicit-any
          onFulfilled?: (value: any) => any,
          // deno-lint-ignore no-explicit-any
          onRejected?: (reason: any) => any,
        ) {
          const r = cfg.select ?? { data: [], error: null };
          return Promise.resolve(r).then(onFulfilled, onRejected);
        },
      };
      return builder;
    },
  };
  return client as SupabaseClient;
}

function makeCtx(client: SupabaseClient): ToolContext {
  return {
    perfil_id: "11111111-1111-1111-1111-111111111111",
    rol: "preventista",
    sucursal_id: 1,
    supabase: client,
  };
}

const PRODUCTO_BASE = {
  id: 900,
  codigo: "P900",
  nombre: "Aceite 900ml",
  precio: 1000,
  stock: 100,
  categoria: null,
  porcentaje_iva: 0,
  impuestos_internos: 0,
  cantidad_minima_venta: null,
  venta_de_a: null as number | null,
  sucursal_id: 1,
  activo: true,
};

function baseTables(clienteRow: Record<string, unknown>) {
  return {
    clientes: { maybeSingle: { data: clienteRow, error: null } },
    cliente_preventistas: { select: { data: [], error: null } }, // huérfano
    productos: { select: { data: [PRODUCTO_BASE], error: null } },
    cliente_descuentos_categoria: { select: { data: [], error: null } },
    politicas_comerciales: { maybeSingle: { data: null, error: null } },
    bot_pedidos_pendientes: {
      single: { data: { id: "conf-uuid-1" }, error: null },
    },
  };
}

// ============================================================================
// 1. Sin límite cargado pero con saldo_cuenta > 0 → alerta "deuda", mismo
//    texto que ve el preventista en la app.
// ============================================================================

Deno.test("previsualizar_pedido: saldo_cuenta > 0 y sin límite → alerta de deuda", async () => {
  const client = createMockSupabase(
    baseTables({
      id: 42,
      codigo: 7,
      nombre_fantasia: "Almacén Deudor",
      razon_social: "Deudor SA",
      saldo_cuenta: 15000,
      limite_credito: 0,
      descuento_porcentaje: 0,
      activo: true,
      sucursal_id: 1,
      reservado_admin: false,
    }),
  );
  const ctx = makeCtx(client);

  const result = await previsualizarPedidoTool.handler(
    { cliente_id: 42, items: [{ producto_id: 900, cantidad: 1 }] },
    ctx,
  );

  assert(result.alertas.credito, "debió generar alerta de crédito");
  assertEquals(result.alertas.credito!.motivo, "deuda");
  assertEquals(result.alertas.credito!.saldo_actual, 15000);
  assertEquals(result.alertas.credito!.limite, 0);
  // Mismo texto que src/utils/deudaCliente.ts → avisoDeudaCliente().detalle
  // (Intl mete un espacio no-break entre "$" y el número — normalizamos).
  assertEquals(
    result.alertas.credito!.mensaje.replace(/ /g, " "),
    "Este cliente tiene una deuda previa de $ 15.000.",
  );
});

// ============================================================================
// 2. Cliente sin límite y sin saldo → sin alerta.
// ============================================================================

Deno.test("previsualizar_pedido: sin límite y saldo_cuenta 0 → sin alerta de crédito", async () => {
  const client = createMockSupabase(
    baseTables({
      id: 43,
      codigo: 8,
      nombre_fantasia: "Almacén Al Día",
      razon_social: "Al Día SA",
      saldo_cuenta: 0,
      limite_credito: 0,
      descuento_porcentaje: 0,
      activo: true,
      sucursal_id: 1,
      reservado_admin: false,
    }),
  );
  const ctx = makeCtx(client);

  const result = await previsualizarPedidoTool.handler(
    { cliente_id: 43, items: [{ producto_id: 900, cantidad: 1 }] },
    ctx,
  );

  assertEquals(result.alertas.credito, null);
});

// ============================================================================
// 3. Límite cargado y superado por el pedido → alerta "limite" (no "deuda"),
//    aunque el cliente también tenga saldo > 0.
// ============================================================================

Deno.test("previsualizar_pedido: límite superado → alerta de límite, no de deuda", async () => {
  const client = createMockSupabase(
    baseTables({
      id: 44,
      codigo: 9,
      nombre_fantasia: "Almacén Con Límite",
      razon_social: "Con Límite SA",
      saldo_cuenta: 5000,
      limite_credito: 5500,
      descuento_porcentaje: 0,
      activo: true,
      sucursal_id: 1,
      reservado_admin: false,
    }),
  );
  const ctx = makeCtx(client);

  // 1 unidad a $1000: saldo (5000) + total (1000) = 6000 > límite (5500).
  const result = await previsualizarPedidoTool.handler(
    { cliente_id: 44, items: [{ producto_id: 900, cantidad: 1 }] },
    ctx,
  );

  assert(result.alertas.credito, "debió generar alerta de crédito");
  assertEquals(result.alertas.credito!.motivo, "limite");
  assertEquals(result.alertas.credito!.excedente, 500);
});

// ============================================================================
// Producto desactivado (baja lógica): error claro, no "no encontrado".
// ============================================================================

Deno.test("previsualizar_pedido: producto inactivo → error 'está desactivado'", async () => {
  const tables = baseTables({
    id: 45,
    codigo: 10,
    nombre_fantasia: "Almacén Cualquiera",
    razon_social: "Cualquiera SA",
    saldo_cuenta: 0,
    limite_credito: 0,
    descuento_porcentaje: 0,
    activo: true,
    sucursal_id: 1,
    reservado_admin: false,
  });
  tables.productos = {
    select: { data: [{ ...PRODUCTO_BASE, activo: false }], error: null },
  };
  const ctx = makeCtx(createMockSupabase(tables));

  let msg = "";
  try {
    await previsualizarPedidoTool.handler(
      { cliente_id: 45, items: [{ producto_id: 900, cantidad: 1 }] },
      ctx,
    );
  } catch (err) {
    msg = err instanceof Error ? err.message : String(err);
  }
  assertEquals(msg, "«Aceite 900ml» está desactivado y no se puede vender.");
});

// ============================================================================
// Vale blanco (N14): el bot no carga consumo interno. Rechaza antes de
// persistir nada en bot_pedidos_pendientes.
// ============================================================================

Deno.test("previsualizar_pedido: cliente VB (consumo interno) → rechazo y sin insert", async () => {
  const tables = baseTables({
    id: 46,
    codigo: 11,
    nombre_fantasia: "Empresa Propia",
    razon_social: "Propia SA",
    saldo_cuenta: 0,
    limite_credito: 0,
    descuento_porcentaje: 0,
    activo: true,
    sucursal_id: 1,
    reservado_admin: false,
    tipo_factura_default: "VB",
  });
  let inserts = 0;
  const client = createMockSupabase(tables);
  const originalFrom = client.from.bind(client);
  // deno-lint-ignore no-explicit-any
  (client as any).from = (table: string) => {
    if (table === "bot_pedidos_pendientes") inserts++;
    return originalFrom(table);
  };
  const ctx = makeCtx(client);

  let msg = "";
  try {
    await previsualizarPedidoTool.handler(
      { cliente_id: 46, items: [{ producto_id: 900, cantidad: 1 }] },
      ctx,
    );
  } catch (err) {
    msg = err instanceof Error ? err.message : String(err);
  }
  assertEquals(
    msg,
    "Este cliente es de consumo interno: el vale blanco se carga desde la app",
  );
  assertEquals(inserts, 0, "no debe tocar bot_pedidos_pendientes");
});

Deno.test("previsualizar_pedido: cliente ZZ/FC normal sigue pasando", async () => {
  const client = createMockSupabase(
    baseTables({
      id: 47,
      codigo: 12,
      nombre_fantasia: "Almacén Normal",
      razon_social: "Normal SA",
      saldo_cuenta: 0,
      limite_credito: 0,
      descuento_porcentaje: 0,
      activo: true,
      sucursal_id: 1,
      reservado_admin: false,
      tipo_factura_default: "ZZ",
    }),
  );
  const result = await previsualizarPedidoTool.handler(
    { cliente_id: 47, items: [{ producto_id: 900, cantidad: 1 }] },
    makeCtx(client),
  );
  assertEquals(result.confirmacion_id, "conf-uuid-1");
});

// ============================================================================
// Compra mínima y cargo de envío según el modo de la sucursal (mig 389,
// cargo_3_bot). Antes la vista previa miraba sólo `monto_minimo_pedido` y
// rechazaba bajo el mínimo también en modo 'cargo', donde el pedido tiene que
// entrar y pagar el envío.
// ============================================================================

const CLIENTE_AL_DIA = {
  id: 48,
  codigo: 13,
  nombre_fantasia: "Almacén Envío",
  razon_social: "Envío SA",
  saldo_cuenta: 0,
  limite_credito: 0,
  descuento_porcentaje: 0,
  activo: true,
  sucursal_id: 1,
  reservado_admin: false,
};

function tablasConPolitica(
  politica: Record<string, unknown>,
  cliente: Record<string, unknown> = CLIENTE_AL_DIA,
) {
  return {
    ...baseTables(cliente),
    politicas_comerciales: { maybeSingle: { data: politica, error: null } },
  };
}

async function mensajeDeError(fn: () => Promise<unknown>): Promise<string> {
  try {
    await fn();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  return "";
}

const POLITICA_CARGO = {
  modo_minimo_pedido: "cargo",
  monto_minimo_pedido: 15000,
  monto_envio_gratis: 0,
  cargo_envio_pedido: 500,
};

const POLITICA_ESCALAS = {
  modo_minimo_pedido: "escalas",
  monto_minimo_pedido: 5000,
  monto_envio_gratis: 15000,
  cargo_envio_pedido: 500,
};

Deno.test("previsualizar_pedido: modo cargo bajo el mínimo no rechaza, muestra el envío y lo guarda en el pendiente", async () => {
  const inserts: Record<string, unknown[]> = {};
  const client = createMockSupabase(tablasConPolitica(POLITICA_CARGO), inserts);

  // 3 × $1000 = $3000, bajo el mínimo de $15.000.
  const result = await previsualizarPedidoTool.handler(
    { cliente_id: 48, items: [{ producto_id: 900, cantidad: 3 }] },
    makeCtx(client),
  );

  assertEquals(result.total, 3000);
  assertEquals(result.cargo_envio, 500);
  assertEquals(result.total_a_pagar, 3500);
  const pendientes = inserts["bot_pedidos_pendientes"] ?? [];
  assertEquals(pendientes.length, 1);
  const pendiente = pendientes[0] as { total: number; cargo_mostrado: number };
  assertEquals(pendiente.total, 3000, "el total del pendiente es de productos, sin el envío");
  assertEquals(pendiente.cargo_mostrado, 500);
});

Deno.test("previsualizar_pedido: modo cargo desde el mínimo no cobra envío ni lo menciona", async () => {
  const inserts: Record<string, unknown[]> = {};
  const client = createMockSupabase(tablasConPolitica(POLITICA_CARGO), inserts);

  const result = await previsualizarPedidoTool.handler(
    { cliente_id: 48, items: [{ producto_id: 900, cantidad: 15 }] },
    makeCtx(client),
  );

  assertEquals(result.total, 15000);
  assertEquals("cargo_envio" in result, false);
  assertEquals("total_a_pagar" in result, false);
  const pendiente = (inserts["bot_pedidos_pendientes"] ?? [])[0] as { cargo_mostrado: number };
  assertEquals(pendiente.cargo_mostrado, 0);
});

Deno.test("previsualizar_pedido: modo escalas bajo el mínimo rechaza y no persiste", async () => {
  const inserts: Record<string, unknown[]> = {};
  const client = createMockSupabase(tablasConPolitica(POLITICA_ESCALAS), inserts);

  const msg = await mensajeDeError(() =>
    previsualizarPedidoTool.handler(
      { cliente_id: 48, items: [{ producto_id: 900, cantidad: 3 }] },
      makeCtx(client),
    )
  );
  assertEquals(
    msg.replace(/ /g, " "),
    "El pedido no alcanza la compra mínima de $ 5.000. Faltan $ 2.000.",
  );
  assertEquals(inserts["bot_pedidos_pendientes"], undefined, "no debe persistir la confirmación");
});

Deno.test("previsualizar_pedido: modo escalas entre el mínimo y el gratis paga el envío", async () => {
  const inserts: Record<string, unknown[]> = {};
  const client = createMockSupabase(tablasConPolitica(POLITICA_ESCALAS), inserts);

  const result = await previsualizarPedidoTool.handler(
    { cliente_id: 48, items: [{ producto_id: 900, cantidad: 6 }] },
    makeCtx(client),
  );

  assertEquals(result.cargo_envio, 500);
  assertEquals(result.total_a_pagar, 6500);
  const pendiente = (inserts["bot_pedidos_pendientes"] ?? [])[0] as { cargo_mostrado: number };
  assertEquals(pendiente.cargo_mostrado, 500);
});

Deno.test("previsualizar_pedido: modo bloquear no muestra envío aunque haya un cargo cargado", async () => {
  const inserts: Record<string, unknown[]> = {};
  const client = createMockSupabase(
    tablasConPolitica({
      modo_minimo_pedido: "bloquear",
      monto_minimo_pedido: 0,
      monto_envio_gratis: 0,
      cargo_envio_pedido: 500,
    }),
    inserts,
  );

  const result = await previsualizarPedidoTool.handler(
    { cliente_id: 48, items: [{ producto_id: 900, cantidad: 1 }] },
    makeCtx(client),
  );

  assertEquals(result.total, 1000);
  assertEquals("cargo_envio" in result, false);
  assertEquals("total_a_pagar" in result, false);
  const pendiente = (inserts["bot_pedidos_pendientes"] ?? [])[0] as { cargo_mostrado: number };
  assertEquals(pendiente.cargo_mostrado, 0);
});

Deno.test("previsualizar_pedido: modo bloquear bajo el mínimo sigue rechazando", async () => {
  const client = createMockSupabase(
    tablasConPolitica({
      modo_minimo_pedido: "bloquear",
      monto_minimo_pedido: 15000,
      monto_envio_gratis: 0,
      cargo_envio_pedido: 0,
    }),
  );

  const msg = await mensajeDeError(() =>
    previsualizarPedidoTool.handler(
      { cliente_id: 48, items: [{ producto_id: 900, cantidad: 1 }] },
      makeCtx(client),
    )
  );
  assert(msg.startsWith("El pedido no alcanza la compra mínima"), msg);
});

Deno.test("previsualizar_pedido: la alerta de límite cuenta el envío", async () => {
  const client = createMockSupabase(
    tablasConPolitica(POLITICA_CARGO, { ...CLIENTE_AL_DIA, limite_credito: 3200 }),
  );

  // $3000 de productos + $500 de envío = $3500 > límite $3200.
  const result = await previsualizarPedidoTool.handler(
    { cliente_id: 48, items: [{ producto_id: 900, cantidad: 3 }] },
    makeCtx(client),
  );
  assert(result.alertas.credito, "debió generar alerta de crédito");
  assertEquals(result.alertas.credito!.motivo, "limite");
  assertEquals(result.alertas.credito!.pedido_total, 3500);
  assertEquals(result.alertas.credito!.excedente, 300);
});

// ============================================================================
// #1656 (D4a): las marcas del cliente. El cargo que guarda la vista previa
// (`cargo_mostrado`) es el que `crear_pedido_completo_bot` compara con el suyo:
// tienen que aplicar las mismas marcas.
// ============================================================================

Deno.test("previsualizar_pedido: cliente sin cargo de envío no paga el envío y se guarda cargo_mostrado 0", async () => {
  const inserts: Record<string, unknown[]> = {};
  const cliente = { ...CLIENTE_AL_DIA, sin_cargo_envio: true };
  const client = createMockSupabase(tablasConPolitica(POLITICA_CARGO, cliente), inserts);

  const result = await previsualizarPedidoTool.handler(
    { cliente_id: 48, items: [{ producto_id: 900, cantidad: 3 }] },
    makeCtx(client),
  );

  assertEquals(result.total, 3000);
  assertEquals("cargo_envio" in result, false);
  assertEquals("total_a_pagar" in result, false);
  const pendiente = (inserts["bot_pedidos_pendientes"] ?? [])[0] as { cargo_mostrado: number };
  assertEquals(pendiente.cargo_mostrado, 0);
});

Deno.test("previsualizar_pedido: cliente sin compra mínima no se rechaza bajo el mínimo (modo escalas)", async () => {
  const inserts: Record<string, unknown[]> = {};
  const cliente = { ...CLIENTE_AL_DIA, sin_compra_minima: true };
  const client = createMockSupabase(tablasConPolitica(POLITICA_ESCALAS, cliente), inserts);

  const result = await previsualizarPedidoTool.handler(
    { cliente_id: 48, items: [{ producto_id: 900, cantidad: 3 }] },
    makeCtx(client),
  );

  assertEquals(result.total, 3000);
  assertEquals((inserts["bot_pedidos_pendientes"] ?? []).length, 1);
  // D4d (decisión del dueño del 07/12): «Sin compra mínima sí paga envío». Bajo el mínimo
  // paga como el tramo del medio, y el pendiente guarda ese cargo para el alta.
  assertEquals(result.cargo_envio, 500);
  const pendiente = (inserts["bot_pedidos_pendientes"] ?? [])[0] as { cargo_mostrado: number };
  assertEquals(pendiente.cargo_mostrado, 500);
});

Deno.test("previsualizar_pedido: con las dos marcas, bajo el mínimo en escalas, ni rechaza ni cobra (D4d)", async () => {
  const inserts: Record<string, unknown[]> = {};
  const cliente = { ...CLIENTE_AL_DIA, sin_compra_minima: true, sin_cargo_envio: true };
  const result = await previsualizarPedidoTool.handler(
    { cliente_id: 48, items: [{ producto_id: 900, cantidad: 3 }] },
    makeCtx(createMockSupabase(tablasConPolitica(POLITICA_ESCALAS, cliente), inserts)),
  );
  // Sin envío, la respuesta no trae cargo_envio; el pendiente guarda 0.
  assertEquals(result.cargo_envio ?? 0, 0);
  assertEquals(result.total, 3000);
  const pendiente = (inserts["bot_pedidos_pendientes"] ?? [])[0] as { cargo_mostrado: number };
  assertEquals(pendiente.cargo_mostrado, 0);
});

Deno.test("previsualizar_pedido: sin compra mínima NO saca el envío, y sin envío NO saca el mínimo", async () => {
  // Modo cargo + sin compra mínima: bajo el mínimo sigue pagando el envío.
  const insertsCargo: Record<string, unknown[]> = {};
  const clienteMin = { ...CLIENTE_AL_DIA, sin_compra_minima: true };
  const r1 = await previsualizarPedidoTool.handler(
    { cliente_id: 48, items: [{ producto_id: 900, cantidad: 3 }] },
    makeCtx(createMockSupabase(tablasConPolitica(POLITICA_CARGO, clienteMin), insertsCargo)),
  );
  assertEquals(r1.cargo_envio, 500);

  // Modo escalas + sin envío: bajo el mínimo sigue rechazando.
  const clienteEnv = { ...CLIENTE_AL_DIA, sin_cargo_envio: true };
  const msg = await mensajeDeError(() =>
    previsualizarPedidoTool.handler(
      { cliente_id: 48, items: [{ producto_id: 900, cantidad: 3 }] },
      makeCtx(createMockSupabase(tablasConPolitica(POLITICA_ESCALAS, clienteEnv))),
    )
  );
  assert(msg.includes("compra mínima"), `esperaba el rechazo por mínimo, vino: ${msg}`);
});

// ============================================================================
// Venta de a N (#1774)
// ============================================================================

const CLIENTE_HUERFANO = {
  id: 45,
  codigo: 10,
  nombre_fantasia: "Almacén Cualquiera",
  razon_social: "Cualquiera SA",
  saldo_cuenta: 0,
  limite_credito: 0,
  descuento_porcentaje: 0,
  activo: true,
  sucursal_id: 1,
  reservado_admin: false,
};

async function previsualizarDeA(cantidad: number): Promise<string> {
  const tables = baseTables(CLIENTE_HUERFANO);
  tables.productos = {
    select: { data: [{ ...PRODUCTO_BASE, venta_de_a: 3 }], error: null },
  };
  const ctx = makeCtx(createMockSupabase(tables));
  try {
    await previsualizarPedidoTool.handler(
      { cliente_id: 45, items: [{ producto_id: 900, cantidad }] },
      ctx,
    );
    return "";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

Deno.test("previsualizar_pedido: de a 3, pedir 4 se rechaza con el motivo (#1774)", async () => {
  assertEquals(
    await previsualizarDeA(4),
    "Hay productos que se venden de a varios. «Aceite 900ml» se vende de a 3 (pediste 4)",
  );
});

Deno.test("previsualizar_pedido: de a 3, pedir 6 no choca con la venta de a N (#1774)", async () => {
  const msg = await previsualizarDeA(6);
  assertEquals(msg.includes("se venden de a varios"), false);
});
