// Cuerpo del resumen diario del ADMIN, armado con plantilla (#1041).
//
// Hasta acá lo redactaba Gemini 2.5 Flash a partir del JSON de
// `bot_metricas_admin_dia`, y Google está retirando ese modelo. Los números ya
// vienen calculados por la RPC: un modelo sólo los reescribía, y podía
// reescribirlos mal (#690: "$1.250" por "$1.250.130"). Igual que el del
// preventista (preventista.ts), ahora es una plantilla: cuesta cero y no puede
// inventar ni cortar un número.
//
// Recibe el JSON YA FILTRADO por las secciones del admin (`filtrarMetricas`):
// una clave ausente es una sección apagada y no se nombra. Una sección con
// todo en cero tampoco se muestra — salvo las ventas, donde "no hubo pedidos"
// es en sí el dato.

import { formatCurrency } from "../_shared/format.ts";

type Fila = Record<string, unknown>;

const num = (x: unknown): number => {
  const n = Number(x ?? 0);
  return Number.isFinite(n) ? n : 0;
};
const obj = (x: unknown): Fila | null =>
  x !== null && typeof x === "object" && !Array.isArray(x) ? x as Fila : null;
const lista = (x: unknown): Fila[] => (Array.isArray(x) ? x.filter((f) => obj(f) !== null) as Fila[] : []);
const plural = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`;
// Los nombres vienen con espacios de más ("Instituto técnico "): sin el trim
// queda "técnico  — $".
const nombre = (x: unknown, siFalta = "(sin nombre)"): string => String(x ?? "").trim() || siFalta;

/** "2027-01-04" → "04/01/2027". Es un día, no un instante: sin Date no hay zona horaria que lo corra. */
const diaMesAnio = (x: unknown): string => String(x ?? "").split("-").reverse().join("/");

/** "2026-12-28" → "28/12". */
const diaMes = (x: unknown): string => String(x ?? "").split("-").slice(1).reverse().join("/");

/** Cuántos renglones de cada top. El JSON trae hasta 5. */
const TOP = 3;

/** Cómo se nombra el día resumido en el cuerpo del mensaje. */
interface Dia {
  /** "Ayer no hubo pedidos." */
  sujeto: string;
  /** "Pedidos de ayer" */
  de: string;
  /** "Lo más pedido ayer" */
  en: string;
}
const DIA_AYER: Dia = { sujeto: "Ayer", de: "de ayer", en: "ayer" };
const DIA_ATRASADO: Dia = { sujeto: "Ese día", de: "de ese día", en: "ese día" };

/**
 * `atrasado` (#1387): el resumen de un día que no salió a tiempo y se manda al
 * día siguiente. El encabezado dice la fecha; acá "ayer" pasa a ser "ese día".
 */
export function formatMetricasAdmin(metricas: unknown, opciones: { atrasado?: boolean } = {}): string {
  const m = obj(metricas);
  if (!m) return "";
  const dia = opciones.atrasado ? DIA_ATRASADO : DIA_AYER;
  const bloques = [
    bloqueVentas(m, dia),
    bloqueTopClientes(m, dia),
    bloqueTopProductos(m, dia),
    bloqueStock(m),
    bloqueDeuda(m),
    bloquePendientesEntrega(m),
    bloquePendientesPago(m),
    bloqueRecorridos(m),
    bloqueRendiciones(m),
    bloqueRutasAbiertas(m),
    bloqueTransferencias(m),
  ].filter((b): b is string => b !== null);
  return bloques.join("\n\n");
}

function bloqueVentas(m: Fila, dia: Dia): string | null {
  if (!("ventas_dia" in m) && !("entregado_dia" in m)) return null;
  const tomados = obj(m.ventas_dia);
  const entregado = obj(m.entregado_dia);
  const promedio = obj(m.promedio_7d);
  const pedidosTomados = num(tomados?.pedidos);
  const pedidosEntregados = num(entregado?.pedidos);

  if (pedidosTomados === 0 && pedidosEntregados === 0) {
    return `📊 ${dia.sujeto} no hubo pedidos.`;
  }

  const renglones: string[] = [];
  // ventas_dia son los pedidos TOMADOS (cargados, entregados o no) y entregado_dia, lo que se
  // ENTREGÓ ese día aunque se haya pedido antes (09-3). Desde #1891 la venta de los reportes va por la fecha
  // de entrega, así que lo entregado ayer es la venta de ayer (sin el envío, y sin restar notas de crédito).
  if (pedidosTomados > 0) {
    let comparacion = "";
    const prom = num(promedio?.total_dia_avg);
    if (prom > 0) {
      const delta = m.delta_pct == null ? null : Math.round(num(m.delta_pct));
      const signo = delta == null ? "" : delta > 0 ? `, +${delta}%` : delta < 0 ? `, −${Math.abs(delta)}%` : ", igual";
      comparacion = ` (promedio 7 días: ${formatCurrency(prom)}${signo})`;
    }
    renglones.push(
      `• Tomados: ${formatCurrency(tomados?.total as number)} en ${plural(pedidosTomados, "pedido", "pedidos")}${comparacion}`,
    );
  } else {
    renglones.push("• No se tomaron pedidos.");
  }
  if (entregado) {
    renglones.push(
      pedidosEntregados > 0
        ? `• Entregado ${dia.en}: ${formatCurrency(entregado.total as number)} en ${
          plural(pedidosEntregados, "pedido", "pedidos")
        }`
        : `• Entregado ${dia.en}: nada.`,
    );
  }
  return `📊 Pedidos ${dia.de}\n${renglones.join("\n")}`;
}

function bloqueTopClientes(m: Fila, dia: Dia): string | null {
  const filas = lista(m.top_clientes).slice(0, TOP);
  if (filas.length === 0) return null;
  const renglones = filas.map((c) => {
    // Un comodín agrupa ventas sueltas de mostrador: no es un comercio.
    const n = c.es_comodin ? `${nombre(c.nombre, "Cliente extra")} (mostrador)` : nombre(c.nombre);
    const pedidos = num(c.pedidos);
    return `• ${n} — ${formatCurrency(c.total as number)}${pedidos > 1 ? ` en ${pedidos} pedidos` : ""}`;
  });
  return `🏪 Mejores clientes ${dia.de}\n${renglones.join("\n")}`;
}

function bloqueTopProductos(m: Fila, dia: Dia): string | null {
  const filas = lista(m.top_productos).slice(0, TOP);
  if (filas.length === 0) return null;
  const renglones = filas.map((p) => `• ${nombre(p.nombre)} — ${num(p.cantidad)} u.`);
  return `📦 Lo más pedido ${dia.en}\n${renglones.join("\n")}`;
}

function bloqueStock(m: Fila): string | null {
  const s = obj(m.stock_critico);
  const total = num(s?.count);
  if (!s || total === 0) return null;
  const top = lista(s.top);
  const renglones = top.map((p) =>
    `• ${nombre(p.nombre)}: quedan ${num(p.stock)} (mínimo ${num(p.stock_minimo)})`
  );
  const mas = total > top.length ? `\n…y ${total - top.length} más.` : "";
  return `⚠️ Stock bajo mínimo: ${plural(total, "producto", "productos")}\n${renglones.join("\n")}${mas}`;
}

function bloqueDeuda(m: Fila): string | null {
  // Los dos números salen de Cuentas por cobrar (mig 324, #983): son los de
  // la pantalla.
  const cxc = obj(m.cuentas_por_cobrar);
  const vencido = obj(m.cxc_vencido);
  const deuda = num(cxc?.deuda_total);
  const montoVencido = num(vencido?.monto_vencido);
  if (deuda <= 0 && montoVencido <= 0) return null;
  const renglones: string[] = [];
  if (deuda > 0) {
    renglones.push(
      `• Por cobrar: ${formatCurrency(deuda)} de ${plural(num(cxc?.clientes_con_saldo), "cliente", "clientes")}`,
    );
  }
  if (montoVencido > 0) {
    renglones.push(
      `• Vencido: ${formatCurrency(montoVencido)} de ${
        plural(num(vencido?.clientes_vencidos), "cliente", "clientes")
      }`,
    );
  }
  return `💰 Cuentas por cobrar\n${renglones.join("\n")}`;
}

function bloquePendientesEntrega(m: Fila): string | null {
  const p = obj(m.pendientes_entrega);
  const n = num(p?.count);
  if (n === 0) return null;
  return `🚚 Sin entregar (últimos 14 días): ${plural(n, "pedido", "pedidos")} por ${formatCurrency(p?.monto as number)}`;
}

function bloquePendientesPago(m: Fila): string | null {
  const p = obj(m.pendientes_pago);
  const n = num(p?.count);
  if (n === 0) return null;
  return `🧾 Pedidos con saldo sin pagar: ${n}, por ${formatCurrency(p?.saldo as number)}`;
}

function bloqueRecorridos(m: Fila): string | null {
  // recorridos_hoy es de HOY (CURRENT_DATE en la RPC), no de ayer.
  const r = obj(m.recorridos_hoy);
  const n = num(r?.count);
  if (n === 0) return null;
  const enCurso = num(r?.en_curso);
  return `🗺️ Recorridos de hoy: ${n}${enCurso > 0 ? ` (${enCurso} en curso)` : ""}, ${
    plural(num(r?.total_paradas), "parada", "paradas")
  }`;
}

function bloqueRendiciones(m: Fila): string | null {
  const r = obj(m.rendiciones_pendientes);
  const n = num(r?.count);
  if (n === 0) return null;
  // Las sucursales con fecha de arranque (politicas_comerciales.cierra_cajas_desde) dicen quién no
  // cierra y desde cuándo; sin fecha, o con la base de antes, `sucursales` no viene o viene vacía.
  const sucursales = lista(r?.sucursales);
  if (sucursales.length > 0) {
    return sucursales.map((s) =>
      `📋 ${nombre(s.sucursal)}: ${plural(num(s.cantidad), "caja", "cajas")} sin cerrar desde el ${
        diaMesAnio(s.mas_vieja)
      } · última cerrada: ${s.ultima_cerrada ? diaMesAnio(s.ultima_cerrada) : "nunca"}`
    ).join("\n");
  }
  return `📋 Rendiciones sin controlar: ${n}. La más vieja es de hace ${plural(num(r?.dias_mas_vieja), "día", "días")}.`;
}

// Las dos de abajo cuentan lo que hay HOY, no ayer: con el resumen atrasado siguen diciendo la verdad.
function bloqueRutasAbiertas(m: Fila): string | null {
  const rutas = lista(m.rutas_abiertas);
  if (rutas.length === 0) return null;
  return rutas.map((r) => {
    const dias = num(r.dias);
    const estado = dias < 3 ? "quedó abierta" : `sigue abierta hace ${dias} días`;
    return `🚩 ${nombre(r.sucursal)}: la ruta de ${nombre(r.chofer)} del ${diaMes(r.fecha)} ${estado}, con ${
      plural(num(r.sin_marcar), "boleta", "boletas")
    } sin marcar.`;
  }).join("\n");
}

function bloqueTransferencias(m: Fila): string | null {
  const sucursales = lista(m.transferencias_sin_verificar);
  if (sucursales.length === 0) return null;
  return sucursales.map((s) => {
    const cantidad = num(s.cantidad);
    const dias = num(s.dias);
    const hace = dias <= 0 ? "hoy" : dias === 1 ? "ayer" : `hace ${dias} días`;
    return `🏦 ${nombre(s.sucursal)}: ${plural(cantidad, "transferencia", "transferencias")} sin verificar por ${
      formatCurrency(s.monto as number)
    }. ${cantidad === 1 ? "Es" : "La más vieja es"} del ${diaMes(s.mas_vieja)} (${hace}).`;
  }).join("\n");
}
