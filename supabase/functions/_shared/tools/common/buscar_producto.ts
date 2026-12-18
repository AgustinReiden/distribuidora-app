// Tool: buscar_producto
//
// Busca productos por nombre o código. Catálogo es global por sucursal —
// cualquier rol del bot puede consultarlo. El depósito, sin precio (#1798):
// `vePrecios`.
//
// Devuelve stock + stock_minimo + flag bajo_stock para que el caller pueda
// decidir si alertar.

import type { Tool } from "../base.ts";
import { vePrecios } from "../permissions.ts";
import { stockBajo, stockMinimoEfectivo } from "../../utils/stockMinimo.ts";
import { filtroOrNombreCodigo } from "../../utils/postgrestFiltro.ts";
import {
  aplicarFiltroCatalogo,
  fetchMostrarSinStock,
} from "../../utils/catalogoVisible.ts";

export interface BuscarProductoParams {
  q: string;
  limit?: number;
}

export interface BuscarProductoResult {
  total: number;
  productos: Array<{
    id: number;
    codigo: string | null;
    nombre: string;
    /** null para el depósito, que no ve precios (#1798). */
    precio: number | null;
    stock: number;
    stock_minimo: number;
    bajo_stock: boolean;
    categoria: string | null;
  }>;
}

interface ProductoRow {
  id: number;
  codigo: string | null;
  nombre: string;
  precio?: number | string | null;
  stock: number | null;
  stock_minimo: number | null;
  categoria: string | null;
}

export const buscarProductoTool: Tool<BuscarProductoParams, BuscarProductoResult> = {
  name: "buscar_producto",
  description:
    "Busca productos del catálogo por nombre o código. Devuelve precio (null " +
    "para el depósito, que no ve precios), stock, " +
    "stock mínimo y un flag bajo_stock cuando stock <= stock_minimo " +
    "(un mínimo de 0 es sin alerta). " +
    "Filtra por sucursal del bot user cuando aplica.",
  parameters: {
    type: "object",
    properties: {
      q: {
        type: "string",
        description: "Texto o código a buscar. Mínimo 2 caracteres.",
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 25,
        description: "Cantidad máxima de resultados (default 10, máx 25).",
      },
    },
    required: ["q"],
  },
  allowedRoles: ["admin", "preventista", "transportista", "encargado", "deposito"],
  handler: async ({ q, limit = 10 }, ctx) => {
    if (typeof q !== "string") {
      throw new Error("Parámetro 'q' debe ser texto");
    }
    const trimmed = q.trim();
    if (trimmed.length < 2) {
      throw new Error("Búsqueda muy corta (mínimo 2 caracteres)");
    }
    if (!Number.isFinite(limit) || limit < 1 || limit > 25) {
      throw new Error("Límite fuera de rango (1-25)");
    }

    // Multi-tenancy guardrail: nadie opera sin sucursal asignada.
    // SEG-06 (ola 3): tampoco el admin. Sin sucursal activa, la consulta iba sin
    // filtro de sucursal con service_role: veía toda la red.
    if (ctx.sucursal_id == null) {
      throw new Error("Sucursal no asignada en bot_usuarios — contactá al administrador");
    }

    const sb = ctx.supabase;
    // El depósito no ve precios (#1798): ni se piden. El filtro de catálogo
    // (precio > 0) va igual en la query.
    const conPrecio = vePrecios(ctx);

    // Catálogo ofrecible: activo AND (stock > 0 OR mostrar_sin_stock). El
    // filtro va en la query (no en memoria) para que count y limit sean ciertos.
    const mostrarSinStock = await fetchMostrarSinStock(sb, ctx.sucursal_id);

    let query = sb.from("productos")
      .select(
        // Dos literales enteros (y no un `${...}` adentro): el gate de embeds
        // (scripts/lib/embedsSelect.mjs) lee cada select como texto.
        conPrecio
          ? "id, codigo, nombre, precio, stock, stock_minimo, categoria, sucursal_id"
          : "id, codigo, nombre, stock, stock_minimo, categoria, sucursal_id",
        { count: "exact" },
      )
      .order("nombre", { ascending: true })
      .limit(limit);

    query = aplicarFiltroCatalogo(query, mostrarSinStock);

    if (ctx.sucursal_id != null) {
      query = query.eq("sucursal_id", ctx.sucursal_id);
    }

    // Valor entre comillas y con los comodines de LIKE escapados: ver
    // `postgrestFiltro.ts` (el escape con barra sin comillas rompía con comas).
    query = query.or(filtroOrNombreCodigo(trimmed));

    const { data, error, count } = await query;
    if (error) {
      throw new Error(`buscar_producto: ${error.message}`);
    }

    const rows = (data ?? []) as unknown as ProductoRow[];

    return {
      total: count ?? rows.length,
      productos: rows.map((p) => {
        const stock = Number(p.stock ?? 0);
        // CAT-13 (#1596): vacío usa 10 y 0 es "sin alerta", como en las pantallas.
        const stockMin = stockMinimoEfectivo(p.stock_minimo);
        return {
          id: Number(p.id),
          codigo: p.codigo ?? null,
          nombre: p.nombre,
          precio: conPrecio ? Number(p.precio ?? 0) : null,
          stock,
          stock_minimo: stockMin,
          bajo_stock: stockBajo(stock, stockMin),
          categoria: p.categoria ?? null,
        };
      }),
    };
  },
};
