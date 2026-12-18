// Tool: ficha_cliente
//
// Obtiene la ficha financiera completa de un cliente reusando la RPC SQL
// `obtener_resumen_cuenta_cliente_bot` (definida en migrations/015_bot_rpcs_phase2.sql).
//
// La RPC `_bot` es una copia de `obtener_resumen_cuenta_cliente` que recibe
// quién pregunta (`p_perfil_id`, `p_sucursal_id`) en vez de leer `auth.uid()`:
// la edge function corre con service_role, sin JWT de usuario. Adentro aplica
// la regla de la app, `_cliente_visible_bot` (mig 601, #1798), y rechaza con
// 42501 el cliente que ese perfil no ve. Es el único gate: no se repite acá,
// para que el bot no se aparte de la app. Por eso se la llama ANTES de leer
// los datos de contacto del cliente.
//
// Sobre el shape de ultimo_pedido/ultimo_pago: la RPC actual retorna sólo
// la fecha — `MAX(pedidos.fecha)`, un YYYY-MM-DD, desde #1387; el último pago
// sigue siendo la timestamp `MAX(created_at)`. Acá soportamos AMBOS shapes — string o
// objeto {fecha, monto} — por si una migración futura enriquece la RPC
// y para que esta tool no rompa.

import type { Tool } from "../base.ts";

/**
 * Lo que un pedido suma a las compras del cliente: la venta de CLAUDE.md
 * (#1310, BOT-8), la misma que `obtener_resumen_cuenta_cliente_bot` para admin
 * y encargado. Entregado y sin canjes; el total sin el cargo de envío (espejo
 * de ventaDePedido). El VB ya lo saca el filtro de las filas.
 */
function ventaDeFila(
  f: {
    total: number | string | null;
    cargo_envio?: number | string | null;
    estado?: string | null;
    canal?: string | null;
  },
): number {
  if (f.estado !== "entregado" || f.canal === "cambio") return 0;
  return Math.max(Number(f.total ?? 0) - Number(f.cargo_envio ?? 0), 0);
}

export interface FichaClienteParams {
  cliente_id: number;
}

export interface UltimoMov {
  fecha: string;
  monto: number;
}

export interface FichaClienteResult {
  cliente: {
    id: number;
    codigo: number | null;
    nombre: string;
    direccion: string | null;
    telefono: string | null;
    zona: string | null;
  };
  saldo_actual: number;
  limite_credito: number;
  credito_disponible: number;
  total_pedidos: number;
  total_compras: number;
  /**
   * De quién son `total_pedidos` y `total_compras` (mig 296). Admin y
   * encargado ven todos los pedidos del cliente; cualquier otro rol, sólo los
   * que cargó o reparte, igual que `mt_pedidos_select` en la app.
   */
  alcance_totales: "todos" | "propios";
  /** null si el rol no ve los pagos del cliente en la app (transportista, depósito). */
  total_pagos: number | null;
  /** Con el mismo alcance que `total_pedidos`. */
  pedidos_pendientes_pago: number;
  /** Es un hecho (cuándo compró), no un monto: sale de todos los pedidos. */
  ultimo_pedido: UltimoMov | null;
  ultimo_pago: UltimoMov | null;
  /** Cliente genérico de mostrador (mig 300), no un comercio real. */
  es_comodin: boolean;
  /**
   * Cliente de consumo interno (`tipo_factura_default = 'VB'`, vale blanco).
   * Sus vales NO son venta: `total_pedidos` y `total_compras` los excluyen y
   * van aparte en `consumo_interno`. `null` si el cliente no es VB.
   */
  consumo_interno: { monto: number; pedidos: number } | null;
}

/** Roles que en la app ven todos los pedidos de la sucursal (mt_pedidos_select). */
const VEN_TODOS_LOS_PEDIDOS = new Set(["admin", "encargado"]);
/**
 * Roles que en la app ven los pagos de la sucursal (mt_pagos_select:
 * es_preventista(), que incluye admin y encargado). El transportista sólo ve
 * los de sus repartos y el depósito ninguno: para ellos el bot no los suma.
 */
const VEN_LOS_PAGOS = new Set(["admin", "encargado", "preventista"]);

interface ClienteLookupRow {
  id: number;
  codigo: number | null;
  nombre_fantasia: string | null;
  razon_social: string | null;
  direccion: string | null;
  telefono: string | null;
  /** La zona sale de `zonas` por `zona_id` (#1336): `clientes.zona` ya no existe. */
  zona_ref: { nombre: string | null } | null;
  /** 'VB' = cliente de consumo interno (vale blanco). */
  tipo_factura_default?: string | null;
}

/**
 * Normaliza el shape de ultimo_pedido / ultimo_pago. La RPC actual devuelve
 * un timestamp string; futuras versiones pueden devolver {fecha, monto}.
 */
function parseUltimoMov(value: unknown): UltimoMov | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") {
    if (value === "") return null;
    return { fecha: value, monto: 0 };
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const fecha = typeof obj.fecha === "string" ? obj.fecha : null;
    if (!fecha) return null;
    const monto = Number(obj.monto ?? 0);
    return { fecha, monto: Number.isFinite(monto) ? monto : 0 };
  }
  return null;
}

export const fichaClienteTool: Tool<FichaClienteParams, FichaClienteResult> = {
  name: "ficha_cliente",
  description:
    "Obtiene la ficha financiera completa de un cliente: saldo actual, " +
    "límite de crédito, total comprado/pagado, último pedido y último pago. " +
    "Sólo de los clientes que el usuario ve en la app: el preventista, los " +
    "suyos y los sin asignar; el transportista, los de los pedidos que reparte " +
    "o vendió. Si no lo ve, responde 'Cliente no encontrado o sin permiso'.",
  parameters: {
    type: "object",
    properties: {
      cliente_id: {
        type: "integer",
        minimum: 1,
        description: "ID numérico del cliente (no el campo 'codigo').",
      },
    },
    required: ["cliente_id"],
  },
  // Sin depósito (#1552, B-1): en la app `mt_clientes_select` lo deja en 0
  // clientes, y esto es saldo, límite, teléfono y dirección.
  allowedRoles: ["admin", "preventista", "transportista", "encargado"],
  handler: async ({ cliente_id }, ctx) => {
    if (!Number.isInteger(cliente_id) || cliente_id <= 0) {
      throw new Error("cliente_id inválido");
    }

    // Multi-tenancy guardrail: nadie opera sin sucursal asignada.
    // SEG-06 (ola 3): tampoco el admin. Sin sucursal activa, la consulta iba sin
    // filtro de sucursal con service_role: veía toda la red.
    if (ctx.sucursal_id == null) {
      throw new Error("Sucursal no asignada en bot_usuarios — contactá al administrador");
    }

    const sb = ctx.supabase;

    // Step 1: el gate. Quién ve el cliente lo decide la RPC con la regla de la app
    // (`_cliente_visible_bot`, la copia de `_cliente_visible` para el server; #1798):
    // admin y encargado, todos los de la sucursal; quien actúa como preventista, los
    // libres y los suyos sin reservados; cualquiera, el que le vendió y el de un
    // pedido que reparte. Va ANTES de leer el teléfono y la dirección: esta tool
    // corre con service_role y no pasa por RLS. Cubre también el callback
    // `v1:cliente:<id>`, que llega por invokeTool.
    const { data: resumen, error: rErr } = await sb.rpc(
      "obtener_resumen_cuenta_cliente_bot",
      { p_cliente_id: cliente_id, p_perfil_id: ctx.perfil_id, p_sucursal_id: ctx.sucursal_id },
    );
    if (rErr) {
      // 42501: no existe o no lo ve. El mismo mensaje para los dos casos.
      if (rErr.code === "42501") {
        throw new Error("Cliente no encontrado o sin permiso");
      }
      throw new Error(`ficha_cliente: rpc: ${rErr.message}`);
    }
    if (resumen === null || resumen === undefined) {
      throw new Error("Cliente no encontrado o sin permiso");
    }

    // Step 2: los datos de contacto, del mismo cliente, activo y de la sucursal.
    let clienteQuery = sb.from("clientes")
      .select("id, codigo, nombre_fantasia, razon_social, direccion, telefono, zona_ref:zonas(nombre), sucursal_id, tipo_factura_default")
      .eq("id", cliente_id)
      .eq("activo", true);
    if (ctx.sucursal_id != null) {
      clienteQuery = clienteQuery.eq("sucursal_id", ctx.sucursal_id);
    }
    const { data: clienteData, error: cErr } = await clienteQuery.maybeSingle();
    if (cErr) {
      throw new Error(`ficha_cliente: cliente lookup: ${cErr.message}`);
    }
    if (!clienteData) {
      throw new Error("Cliente no encontrado o sin permiso");
    }

    const cliente = clienteData as unknown as ClienteLookupRow;

    // Guard por si una futura migración cambia el shape a un {error}.
    const r = (resumen ?? {}) as Record<string, unknown>;
    if (typeof r.error === "string") {
      throw new Error(`ficha_cliente: ${r.error}`);
    }

    // Totales: los propios para quien en la app no ve los pedidos ajenos
    // (296). El último pedido sigue siendo el del cliente: es un hecho, no
    // un monto, y sirve para saber si dejó de comprar.
    const veTodo = VEN_TODOS_LOS_PEDIDOS.has(ctx.rol);
    let totalPedidos = Number(r.total_pedidos ?? 0);
    let totalCompras = Number(r.total_compras ?? 0);
    let pendientesPago = Number(r.pedidos_pendientes_pago ?? 0);
    let ultimoPedido = parseUltimoMov(r.ultimo_pedido);
    if (!veTodo) {
      // El filtro de estado va en código y no en la query: así un pedido con
      // estado NULL cuenta, igual que en historico y recurrentes
      // (COALESCE(estado,'') NOT IN ('cancelado','anulado')).
      let propiosQuery = sb.from("pedidos")
        .select("total, cargo_envio, estado, estado_pago, tipo_factura, canal")
        .eq("cliente_id", cliente_id)
        .or(`usuario_id.eq.${ctx.perfil_id},transportista_id.eq.${ctx.perfil_id}`)
        .limit(5000);
      if (ctx.sucursal_id != null) {
        propiosQuery = propiosQuery.eq("sucursal_id", ctx.sucursal_id);
      }
      const { data: propios, error: pErr } = await propiosQuery;
      if (pErr) {
        throw new Error(`ficha_cliente: pedidos propios: ${pErr.message}`);
      }
      const filas = ((propios ?? []) as Array<{
        total: number | string | null;
        cargo_envio?: number | string | null;
        estado: string | null;
        estado_pago: string | null;
        tipo_factura?: string | null;
        canal?: string | null;
      }>).filter((f) =>
        f.estado !== "cancelado" && f.estado !== "anulado" &&
        // Un vale blanco no es venta: no suma a pedidos, compras ni pendientes.
        f.tipo_factura !== "VB" &&
        // Un canje tampoco es un pedido del cliente, como en la RPC (324).
        f.canal !== "cambio"
      );
      totalPedidos = filas.length;
      totalCompras = filas.reduce((acc, f) => acc + ventaDeFila(f), 0);
      // También los pendientes: al lado de "Tus pedidos: 2", un "pendientes:
      // 5" contaría los impagos que el cliente tiene con otros vendedores.
      pendientesPago = filas.filter((f) => f.estado_pago !== "pagado").length;
      // La fecha del último pedido es un hecho; el monto, si algún día la RPC
      // lo trae, puede ser de otro vendedor.
      if (ultimoPedido) ultimoPedido = { ...ultimoPedido, monto: 0 };
    }
    const vePagos = VEN_LOS_PAGOS.has(ctx.rol);

    // Cliente de consumo interno: sus vales van aparte, nunca dentro de los
    // totales de venta. Admin/encargado ven todo; el resto, sólo lo que cargó.
    // No lo que reparte: el total de un VB es su costo, y el VB no se le abre al
    // transportista (mig 332, #1034, mismo alcance que mt_pedidos_select).
    let consumoInterno: { monto: number; pedidos: number } | null = null;
    if (cliente.tipo_factura_default === "VB") {
      let vbQuery = sb.from("pedidos")
        .select("total, estado")
        .eq("cliente_id", cliente_id)
        .eq("tipo_factura", "VB")
        .limit(5000);
      if (!veTodo) {
        vbQuery = vbQuery.eq("usuario_id", ctx.perfil_id);
      }
      if (ctx.sucursal_id != null) {
        vbQuery = vbQuery.eq("sucursal_id", ctx.sucursal_id);
      }
      const { data: vbRows, error: vbErr } = await vbQuery;
      if (vbErr) {
        throw new Error(`ficha_cliente: consumo interno: ${vbErr.message}`);
      }
      const vivos = ((vbRows ?? []) as Array<{
        total: number | string | null;
        estado: string | null;
      }>).filter((f) => f.estado !== "cancelado" && f.estado !== "anulado");
      consumoInterno = {
        monto: vivos.reduce((acc, f) => acc + Number(f.total ?? 0), 0),
        pedidos: vivos.length,
      };
    }

    return {
      cliente: {
        id: Number(cliente.id),
        codigo: cliente.codigo === null || cliente.codigo === undefined
          ? null
          : Number(cliente.codigo),
        nombre: cliente.nombre_fantasia || cliente.razon_social || "(sin nombre)",
        direccion: cliente.direccion ?? null,
        telefono: cliente.telefono ?? null,
        zona: cliente.zona_ref?.nombre ?? null,
      },
      saldo_actual: Number(r.saldo_actual ?? 0),
      limite_credito: Number(r.limite_credito ?? 0),
      credito_disponible: Number(r.credito_disponible ?? 0),
      total_pedidos: totalPedidos,
      total_compras: totalCompras,
      alcance_totales: veTodo ? "todos" : "propios",
      total_pagos: vePagos ? Number(r.total_pagos ?? 0) : null,
      pedidos_pendientes_pago: pendientesPago,
      ultimo_pedido: ultimoPedido,
      ultimo_pago: vePagos ? parseUltimoMov(r.ultimo_pago) : null,
      es_comodin: r.es_comodin === true,
      consumo_interno: consumoInterno,
    };
  },
};
