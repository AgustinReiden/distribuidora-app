// Tool: ficha_producto
//
// Devuelve detalle de un producto + métricas básicas (cantidad vendida en
// los últimos 30 días, fecha de última venta). Pensada para alimentar el
// callback `v1:producto:<id>` de los inline keyboards y para que el LLM
// pueda responder consultas de detalle ("dame los datos del producto X").
//
// Delega 100% al RPC bot_ficha_producto (migration 021). El gate de
// sucursal lo hace el RPC (filtra por sucursal_id). El precio, también: con el
// perfil, la RPC lo devuelve en null para el de rol base depósito (mig 601,
// #1798), y acá se repite con `vePrecios` por si el SQL se rompiera.

import type { Tool } from "../base.ts";
import { vePrecios } from "../permissions.ts";
import { stockBajo, stockMinimoEfectivo } from "../../utils/stockMinimo.ts";

export interface FichaProductoParams {
  producto_id: number;
}

export interface FichaProductoResult {
  producto: {
    id: number;
    codigo: string | null;
    nombre: string;
    /** null para el depósito, que no ve precios (#1798). */
    precio: number | null;
    precio_sin_iva: number | null;
    stock: number;
    stock_minimo: number;
    bajo_stock: boolean;
    categoria: string | null;
    proveedor_id: number | null;
  };
  /**
   * Unidades vendidas en la sucursal. null para quien en la app no ve los
   * pedidos ajenos (296): es el volumen de toda la empresa, producto por
   * producto, y la app no se lo muestra a un preventista.
   */
  ventas_30d_cantidad: number | null;
  /** Unidades regaladas en 30 días, aparte de las vendidas (mig 300). Mismo alcance. */
  regaladas_30d_cantidad: number | null;
  ultima_venta: string | null;
}

/** Roles que en la app ven todos los pedidos de la sucursal (mt_pedidos_select). */
const VEN_VENTAS_DE_LA_SUCURSAL = new Set(["admin", "encargado"]);

interface RpcRow {
  producto: {
    id: number;
    codigo: string | null;
    nombre: string;
    precio: number | string | null;
    precio_sin_iva: number | string | null;
    stock: number | null;
    stock_minimo: number | null;
    categoria: string | null;
    proveedor_id: number | null;
  };
  ventas_30d_cantidad: number;
  regaladas_30d_cantidad?: number;
  ultima_venta: string | null;
}

export const fichaProductoTool: Tool<FichaProductoParams, FichaProductoResult> = {
  name: "ficha_producto",
  description:
    "Devuelve el detalle completo de un producto: precio (null para el " +
    "depósito, que no ve precios), stock, stock " +
    "mínimo, categoría, proveedor + métricas (cantidad vendida en los " +
    "últimos 30 días, fecha de última venta). Filtra por sucursal del " +
    "bot user. Unidades VENDIDAS (entregadas, mig 241) en 30 días y, aparte, " +
    "las REGALADAS. Las métricas de venta sólo vienen para admin y encargado; " +
    "para el resto vienen en null y no hay que estimarlas.",
  parameters: {
    type: "object",
    properties: {
      producto_id: {
        type: "integer",
        description: "ID del producto (entero positivo).",
      },
    },
    required: ["producto_id"],
  },
  allowedRoles: ["admin", "preventista", "transportista", "encargado", "deposito"],
  handler: async ({ producto_id }, ctx) => {
    if (!Number.isInteger(producto_id) || producto_id <= 0) {
      throw new Error("producto_id debe ser un entero positivo");
    }
    // SEG-06 (ola 3): tampoco el admin. Sin sucursal activa, la consulta iba sin
    // filtro de sucursal con service_role: veía toda la red.
    if (ctx.sucursal_id == null) {
      throw new Error(
        "Sucursal no asignada en bot_usuarios — contactá al administrador",
      );
    }
    const { data, error } = await ctx.supabase.rpc("bot_ficha_producto", {
      p_producto_id: producto_id,
      p_sucursal_id: ctx.sucursal_id,
      p_perfil_id: ctx.perfil_id,
    });

    if (error) {
      throw new Error(`ficha_producto: ${error.message}`);
    }
    if (data === null || data === undefined) {
      throw new Error("Producto no encontrado o de otra sucursal");
    }

    const row = data as RpcRow;
    const stock = Number(row.producto.stock ?? 0);
    // CAT-13 (#1596): vacío usa 10 y 0 es "sin alerta", como en las pantallas.
    const stockMin = stockMinimoEfectivo(row.producto.stock_minimo);
    // Doble guarda: aunque la RPC los mande, el depósito no los recibe.
    const conPrecio = vePrecios(ctx);

    return {
      producto: {
        id: Number(row.producto.id),
        codigo: row.producto.codigo ?? null,
        nombre: row.producto.nombre,
        precio: conPrecio && row.producto.precio != null ? Number(row.producto.precio) : null,
        precio_sin_iva: conPrecio && row.producto.precio_sin_iva != null
          ? Number(row.producto.precio_sin_iva)
          : null,
        stock,
        stock_minimo: stockMin,
        bajo_stock: stockBajo(stock, stockMin),
        categoria: row.producto.categoria ?? null,
        proveedor_id: row.producto.proveedor_id ?? null,
      },
      ventas_30d_cantidad: VEN_VENTAS_DE_LA_SUCURSAL.has(ctx.rol)
        ? Number(row.ventas_30d_cantidad ?? 0)
        : null,
      regaladas_30d_cantidad: VEN_VENTAS_DE_LA_SUCURSAL.has(ctx.rol)
        ? Number(row.regaladas_30d_cantidad ?? 0)
        : null,
      ultima_venta: VEN_VENTAS_DE_LA_SUCURSAL.has(ctx.rol) ? row.ultima_venta ?? null : null,
    };
  },
};
