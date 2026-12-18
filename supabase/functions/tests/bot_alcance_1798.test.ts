// #1798: el bot ve lo que ve la app.
//
//   C · quién ve un cliente lo decide la RPC (`obtener_resumen_cuenta_cliente_bot`
//       con el perfil y la sucursal, mig 601): la tool la llama ANTES de leer el
//       teléfono y la dirección, y si la RPC dice que no, no sale nada. Va por
//       invokeTool, que es el camino del agente y del botón `v1:cliente:<id>`.
//       La RPC falsa de estos tests hace lo que hacía la vieja cuando no recibe
//       el perfil: devuelve la ficha. Así, una tool que la llame sin el perfil, o
//       que lea el cliente antes, falla acá.
//   P · el depósito no ve precios: ni en la búsqueda, ni por categoría, ni en la
//       ficha, ni en stock y ventas; tampoco con el extra de chofer, que corre las
//       tools como transportista. Los formatters no ponen la línea del precio.

import { assert, assertEquals, assertFalse, assertStringIncludes } from "std/assert/mod.ts";
import { _resetRegisterFlagForTests, registerAllTools } from "../_shared/tools/index.ts";
import { _clearToolsForTests, invokeTool } from "../_shared/tools/registry.ts";
import type { ToolContext } from "../_shared/tools/base.ts";
import type { BotRol } from "../_shared/types.ts";
import type { FichaClienteResult } from "../_shared/tools/common/ficha_cliente.ts";
import type { BuscarProductoResult } from "../_shared/tools/common/buscar_producto.ts";
import type { FichaProductoResult } from "../_shared/tools/common/ficha_producto.ts";
import type { ProductosPorCategoriaResult } from "../_shared/tools/common/productos_por_categoria.ts";
import type { StockYVentasResult } from "../_shared/tools/common/productos_stock.ts";
import { formatBuscarProductoResult } from "../telegram-webhook/formatters/producto.ts";
import { formatFichaProducto } from "../telegram-webhook/formatters/ficha-producto.ts";

// ---------------------------------------------------------------------------
// Una base falsa: registra lo que se pide y contesta por tabla / por RPC.
// ---------------------------------------------------------------------------

interface Consulta {
  tabla: string;
  columnas: string;
}

interface Respuesta {
  data: unknown;
  error: { message: string; code?: string } | null;
  count?: number | null;
}

function baseFalsa(opts: {
  tablas?: Record<string, { filas?: unknown[]; una?: unknown }>;
  rpc?: (fn: string, params: Record<string, unknown>) => Respuesta;
}) {
  const consultas: Consulta[] = [];
  const rpcs: Array<{ fn: string; params: Record<string, unknown> }> = [];
  const sb = {
    from(tabla: string) {
      const c: Consulta = { tabla, columnas: "" };
      consultas.push(c);
      const t = opts.tablas?.[tabla] ?? {};
      // deno-lint-ignore no-explicit-any
      const b: any = {
        select(cols: string) {
          c.columnas = cols;
          return b;
        },
        eq: () => b,
        gt: () => b,
        or: () => b,
        ilike: () => b,
        order: () => b,
        limit: () => b,
        maybeSingle: () => Promise.resolve({ data: t.una ?? null, error: null }),
        then(res: (v: Respuesta) => unknown, rej?: (e: unknown) => unknown) {
          const filas = t.filas ?? [];
          return Promise.resolve({ data: filas, error: null, count: filas.length }).then(res, rej);
        },
      };
      return b;
    },
    rpc(fn: string, params: Record<string, unknown>) {
      rpcs.push({ fn, params });
      return Promise.resolve(opts.rpc ? opts.rpc(fn, params) : { data: null, error: null });
    },
  };
  return { sb, consultas, rpcs };
}

function ctxDe(sb: unknown, rol: BotRol, roles: BotRol[] = [rol], perfil = "perfil-1"): ToolContext {
  return {
    perfil_id: perfil,
    rol,
    roles,
    telegram_user_id: 1,
    sucursal_id: 1,
    supabase: sb,
  } as unknown as ToolContext;
}

function registro() {
  _clearToolsForTests();
  _resetRegisterFlagForTests();
  registerAllTools();
}

async function sinAuditoria<T>(fn: () => Promise<T>): Promise<T> {
  Deno.env.set("BOT_AUDIT_DISABLED", "1");
  try {
    return await fn();
  } finally {
    Deno.env.delete("BOT_AUDIT_DISABLED");
  }
}

// ---------------------------------------------------------------------------
// C · ficha_cliente
// ---------------------------------------------------------------------------

const CHOFER = "chofer-uuid";
const CLIENTE_AJENO = 77; // ningún pedido del chofer
const CLIENTE_SUYO = 88; // reparte un pedido suyo

const FICHA = {
  saldo_actual: 12345,
  limite_credito: 50000,
  credito_disponible: 37655,
  total_pedidos: 4,
  total_compras: 9000,
  total_pagos: 1000,
  pedidos_pendientes_pago: 1,
  ultimo_pedido: "2026-12-01",
  ultimo_pago: null,
  es_comodin: false,
};

/** La RPC: con perfil aplica la regla (el chofer ve sólo el suyo); sin perfil, como la vieja. */
function rpcResumen(fn: string, params: Record<string, unknown>): Respuesta {
  if (fn !== "obtener_resumen_cuenta_cliente_bot") return { data: null, error: null };
  if (params.p_perfil_id === undefined) return { data: FICHA, error: null };
  const ve = params.p_perfil_id === CHOFER && params.p_cliente_id === CLIENTE_SUYO &&
    params.p_sucursal_id === 1;
  return ve
    ? { data: FICHA, error: null }
    : { data: null, error: { message: "Cliente no encontrado o sin permiso", code: "42501" } };
}

function clienteFila(id: number) {
  return {
    id,
    codigo: id,
    nombre_fantasia: `Cliente ${id}`,
    razon_social: null,
    direccion: "Calle Secreta 123",
    telefono: "3815550000",
    zona_ref: { nombre: "Centro" },
    sucursal_id: 1,
  };
}

Deno.test("C1: el chofer pide la ficha de un cliente fuera de sus pedidos → no encontrado o sin permiso, sin leer el contacto", async () => {
  registro();
  const { sb, consultas, rpcs } = baseFalsa({
    tablas: { clientes: { una: clienteFila(CLIENTE_AJENO) } },
    rpc: rpcResumen,
  });
  const r = await sinAuditoria(() =>
    invokeTool<FichaClienteResult>("ficha_cliente", { cliente_id: CLIENTE_AJENO }, ctxDe(sb, "transportista", ["transportista"], CHOFER))
  );
  assertFalse(r.ok, JSON.stringify(r));
  if (!r.ok) assertEquals(r.error, "Cliente no encontrado o sin permiso");
  // La RPC recibió quién pregunta, y nadie leyó el teléfono ni la dirección.
  assertEquals(rpcs.length, 1);
  assertEquals(rpcs[0].params, { p_cliente_id: CLIENTE_AJENO, p_perfil_id: CHOFER, p_sucursal_id: 1 });
  assertEquals(consultas.filter((c) => c.tabla === "clientes").length, 0);
});

Deno.test("C2: el depósito con el extra de chofer pasa por la misma regla", async () => {
  registro();
  const { sb, consultas } = baseFalsa({
    tablas: { clientes: { una: clienteFila(CLIENTE_AJENO) } },
    rpc: rpcResumen,
  });
  const r = await sinAuditoria(() =>
    invokeTool<FichaClienteResult>(
      "ficha_cliente",
      { cliente_id: CLIENTE_AJENO },
      ctxDe(sb, "deposito", ["transportista", "deposito"], "deposito-uuid"),
    )
  );
  assertFalse(r.ok);
  if (!r.ok) assertEquals(r.error, "Cliente no encontrado o sin permiso");
  assertEquals(consultas.filter((c) => c.tabla === "clientes").length, 0);
});

Deno.test("C3: el chofer sí ve la ficha del cliente de un pedido que reparte", async () => {
  registro();
  const { sb } = baseFalsa({
    tablas: { clientes: { una: clienteFila(CLIENTE_SUYO) }, pedidos: { filas: [] } },
    rpc: rpcResumen,
  });
  const r = await sinAuditoria(() =>
    invokeTool<FichaClienteResult>("ficha_cliente", { cliente_id: CLIENTE_SUYO }, ctxDe(sb, "transportista", ["transportista"], CHOFER))
  );
  assert(r.ok, JSON.stringify(r));
  if (r.ok) {
    assertEquals(r.data.cliente.id, CLIENTE_SUYO);
    assertEquals(r.data.saldo_actual, 12345);
    // El chofer no ve los pagos del cliente (como antes).
    assertEquals(r.data.total_pagos, null);
  }
});

Deno.test("C4: el preventista tampoco ve lo que la RPC le niega (el gate no depende del rol)", async () => {
  registro();
  const { sb, consultas } = baseFalsa({
    tablas: { clientes: { una: clienteFila(CLIENTE_AJENO) }, cliente_preventistas: { filas: [] } },
    rpc: rpcResumen,
  });
  const r = await sinAuditoria(() =>
    invokeTool<FichaClienteResult>("ficha_cliente", { cliente_id: CLIENTE_AJENO }, ctxDe(sb, "preventista", ["preventista"], "prev-uuid"))
  );
  assertFalse(r.ok);
  if (!r.ok) assertEquals(r.error, "Cliente no encontrado o sin permiso");
  assertEquals(consultas.filter((c) => c.tabla === "clientes").length, 0);
});

// ---------------------------------------------------------------------------
// P · precios
// ---------------------------------------------------------------------------

const PRODUCTO_FILA = {
  id: 5,
  codigo: "A5",
  nombre: "Gaseosa 2L",
  precio: 1500,
  stock: 40,
  stock_minimo: 10,
  categoria: "GASEOSAS",
  sucursal_id: 1,
};

/** Las RPCs de producto como eran: con el precio siempre. La tool no lo tiene que dejar salir. */
function rpcProductos(fn: string): Respuesta {
  if (fn === "bot_ficha_producto") {
    return {
      data: {
        producto: { ...PRODUCTO_FILA, precio_sin_iva: 1239.67, proveedor_id: null },
        ventas_30d_cantidad: 3,
        regaladas_30d_cantidad: 0,
        ultima_venta: null,
      },
      error: null,
    };
  }
  if (fn === "bot_stock_y_ventas") {
    return {
      data: {
        ventas_visibles: false,
        productos_count: 1,
        productos: [{ ...PRODUCTO_FILA, proveedor: null }],
      },
      error: null,
    };
  }
  return { data: null, error: null };
}

const DEPOSITOS: Array<[string, BotRol, BotRol[]]> = [
  ["el depósito", "deposito", ["deposito"]],
  ["el depósito con el extra de chofer", "deposito", ["transportista", "deposito"]],
];

for (const [quien, rol, roles] of DEPOSITOS) {
  Deno.test(`P1: ${quien} busca productos sin precio (ni se pide la columna)`, async () => {
    registro();
    const { sb, consultas } = baseFalsa({
      tablas: { productos: { filas: [PRODUCTO_FILA] }, politicas_comerciales: { una: null } },
    });
    const r = await sinAuditoria(() =>
      invokeTool<BuscarProductoResult>("buscar_producto", { q: "gaseosa" }, ctxDe(sb, rol, roles))
    );
    assert(r.ok, JSON.stringify(r));
    if (r.ok) {
      assertEquals(r.data.productos[0].precio, null);
      assertEquals(r.data.productos[0].stock, 40);
      assertEquals(r.data.productos[0].codigo, "A5");
      assertEquals(r.data.productos[0].categoria, "GASEOSAS");
      const texto = formatBuscarProductoResult(r.data);
      assertFalse(texto.includes("💰"), texto);
      assertFalse(texto.includes("1.500"), texto);
    }
    const q = consultas.find((c) => c.tabla === "productos");
    assert(q);
    assertFalse(/\bprecio\b/.test(q!.columnas), q!.columnas);
  });

  Deno.test(`P2: ${quien} lista una categoría sin precio`, async () => {
    registro();
    const { sb, consultas } = baseFalsa({
      tablas: { productos: { filas: [PRODUCTO_FILA] }, politicas_comerciales: { una: null } },
    });
    const r = await sinAuditoria(() =>
      invokeTool<ProductosPorCategoriaResult>(
        "productos_por_categoria",
        { categoria: "GASEOSAS" },
        ctxDe(sb, rol, roles),
      )
    );
    assert(r.ok, JSON.stringify(r));
    if (r.ok) assertEquals(r.data.productos[0].precio, null);
    const q = consultas.find((c) => c.tabla === "productos");
    assertFalse(/\bprecio\b/.test(q!.columnas), q!.columnas);
  });

  Deno.test(`P3: ${quien} ve la ficha de un producto sin precio (aunque la RPC lo mande)`, async () => {
    registro();
    const { sb, rpcs } = baseFalsa({ rpc: rpcProductos });
    const r = await sinAuditoria(() =>
      invokeTool<FichaProductoResult>("ficha_producto", { producto_id: 5 }, ctxDe(sb, rol, roles, "dep-uuid"))
    );
    assert(r.ok, JSON.stringify(r));
    if (r.ok) {
      assertEquals(r.data.producto.precio, null);
      assertEquals(r.data.producto.precio_sin_iva, null);
      assertEquals(r.data.producto.stock, 40);
      const texto = formatFichaProducto(r.data);
      assertFalse(texto.includes("Precio"), texto);
      assertStringIncludes(texto, "Stock");
    }
    // La RPC recibe el perfil: el segundo freno está en el SQL.
    assertEquals(rpcs[0].params.p_perfil_id, "dep-uuid");
  });

  Deno.test(`P4: ${quien} ve stock y ventas sin precio (aunque la RPC lo mande)`, async () => {
    registro();
    const { sb, rpcs } = baseFalsa({ rpc: rpcProductos });
    const r = await sinAuditoria(() =>
      invokeTool<StockYVentasResult>("stock_y_ventas", { texto: "gaseosa" }, ctxDe(sb, rol, roles, "dep-uuid"))
    );
    assert(r.ok, JSON.stringify(r));
    if (r.ok) {
      assertEquals(r.data.productos[0].precio, null);
      assertEquals(r.data.productos[0].stock, 40);
    }
    assertEquals(rpcs[0].params.p_perfil_id, "dep-uuid");
  });
}

Deno.test("P5: el chofer y el preventista siguen viendo el precio", async () => {
  for (const rol of ["transportista", "preventista"] as BotRol[]) {
    registro();
    const { sb } = baseFalsa({
      tablas: { productos: { filas: [PRODUCTO_FILA] }, politicas_comerciales: { una: null } },
      rpc: rpcProductos,
    });
    const busca = await sinAuditoria(() =>
      invokeTool<BuscarProductoResult>("buscar_producto", { q: "gaseosa" }, ctxDe(sb, rol))
    );
    assert(busca.ok);
    if (busca.ok) {
      assertEquals(busca.data.productos[0].precio, 1500);
      assertStringIncludes(formatBuscarProductoResult(busca.data), "💰");
    }
    const ficha = await sinAuditoria(() =>
      invokeTool<FichaProductoResult>("ficha_producto", { producto_id: 5 }, ctxDe(sb, rol))
    );
    assert(ficha.ok);
    if (ficha.ok) {
      assertEquals(ficha.data.producto.precio, 1500);
      assertStringIncludes(formatFichaProducto(ficha.data), "Precio");
    }
  }
});
