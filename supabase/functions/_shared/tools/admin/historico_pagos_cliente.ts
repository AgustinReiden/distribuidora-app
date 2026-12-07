// Tool: historico_pagos_cliente
//
// Últimos N pagos registrados de un cliente (forma_pago, monto, fecha).
// `monto` es lo que el pago canceló de deuda; `plata` es lo que entró de verdad
// (monto + redondeo, #1747). Un cobro en efectivo puede entrar de más o de menos.
// Pensada para que el admin/encargado pueda ver el comportamiento de pago
// de un cliente sin abrir la app web ("¿cómo me paga este cliente?").

import type { Tool } from "../base.ts";

export interface HistoricoPagosClienteParams {
  cliente_id: number;
  /** Cantidad máxima de pagos a devolver (default 20, max 50). */
  limit?: number;
}

export interface HistoricoPagosClienteResult {
  cliente_id: number;
  pagos_count: number;
  /** La plata que entró en esos pagos (suma de `plata`). */
  total_ultimos: number;
  /** Σ redondeo: + entró de más, − de menos. `total_ultimos - total_redondeo` es lo cancelado. */
  total_redondeo: number;
  pagos: Array<{
    id: number;
    /** Lo que el pago canceló. */
    monto: number;
    /** Diferencia entre la plata que entró y `monto` (+ de más, − de menos). */
    redondeo: number;
    /** Lo que entró: `monto + redondeo`. */
    plata: number;
    forma_pago: string | null;
    fecha: string;
    referencia: string | null;
    notas: string | null;
    pedido_id: number | null;
  }>;
}

export const historicoPagosClienteTool: Tool<
  HistoricoPagosClienteParams,
  HistoricoPagosClienteResult
> = {
  name: "historico_pagos_cliente",
  description:
    "Últimos N pagos registrados de un cliente, con forma de pago, monto " +
    "y fecha. Útil para ver el comportamiento de pago de un cliente " +
    "(admin/encargado). Filtra por sucursal del bot user. En cada pago, " +
    "`plata` es lo que entró de verdad y `monto` lo que canceló de deuda; " +
    "`redondeo` es la diferencia (+ entró de más, − de menos). " +
    "`total_ultimos` es la plata que entró y `total_redondeo` la suma de los redondeos.",
  parameters: {
    type: "object",
    properties: {
      cliente_id: {
        type: "integer",
        description: "ID del cliente.",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 50,
        description: "Cantidad de pagos a devolver (default 20, max 50).",
      },
    },
    required: ["cliente_id"],
  },
  allowedRoles: ["admin", "encargado"],
  handler: async ({ cliente_id, limit = 20 }, ctx) => {
    if (!Number.isInteger(cliente_id) || cliente_id <= 0) {
      throw new Error("cliente_id debe ser un entero positivo");
    }
    if (!Number.isFinite(limit) || limit < 1 || limit > 50) {
      throw new Error("Límite fuera de rango (1-50)");
    }
    if (ctx.sucursal_id == null) {
      throw new Error("Sucursal no asignada — contactá al administrador");
    }

    const { data, error } = await ctx.supabase.rpc(
      "bot_historico_pagos_cliente",
      {
        p_cliente_id: cliente_id,
        p_sucursal_id: ctx.sucursal_id,
        p_limit: limit,
      },
    );

    if (error) {
      throw new Error(`historico_pagos_cliente: ${error.message}`);
    }

    type RpcPago = {
      id: number;
      monto: number | string;
      redondeo?: number | string | null;
      plata?: number | string | null;
      forma_pago: string | null;
      fecha: string;
      referencia: string | null;
      notas: string | null;
      pedido_id: number | null;
    };
    const r = data as {
      cliente_id: number;
      pagos_count: number;
      total_ultimos: number | string;
      total_redondeo?: number | string | null;
      pagos: RpcPago[];
    };

    return {
      cliente_id: Number(r.cliente_id),
      pagos_count: Number(r.pagos_count ?? 0),
      total_ultimos: Number(r.total_ultimos ?? 0),
      // Una respuesta anterior a #1747 no trae el redondeo: vale 0 y la plata es el monto.
      total_redondeo: Number(r.total_redondeo ?? 0),
      pagos: (r.pagos ?? []).map((p) => ({
        id: Number(p.id),
        monto: Number(p.monto ?? 0),
        redondeo: Number(p.redondeo ?? 0),
        plata: Number(p.plata ?? (Number(p.monto ?? 0) + Number(p.redondeo ?? 0))),
        forma_pago: p.forma_pago ?? null,
        fecha: p.fecha,
        referencia: p.referencia ?? null,
        notas: p.notas ?? null,
        pedido_id: p.pedido_id ?? null,
      })),
    };
  },
};
