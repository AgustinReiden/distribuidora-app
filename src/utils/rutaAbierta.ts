/**
 * La ruta que quedó abierta: es de un día anterior, sigue «en curso» y tiene boletas sin marcar.
 *
 * El corte es el mismo que el del cierre de la noche (`cerrar_recorridos_vencidos`): lo que la deja
 * abierta es una boleta `asignado` cuya parada no es «reasignado». Una parada «no entregado» que
 * volvió a quedar en camino sin otra ruta también cuenta.
 */
import type { PedidoDB } from '../types'
import { formatPrecio } from './formatters'
import { faltantePedido } from './imputacionCredito'
import { ETIQUETA_CONSUMO_INTERNO, esTipoVB } from './valeBlanco'

/** Lo que trae `useRutasAbiertasQuery` de cada ruta. */
export interface FilaRutaEnCurso {
  id: number | string
  /** 'YYYY-MM-DD'. */
  fecha: string
  transportista?: { nombre?: string | null } | null
  recorrido_pedidos?: Array<{
    orden_entrega?: number | null
    estado_entrega?: string | null
    pedido?: PedidoDB | null
  }> | null
}

export interface BoletaSinMarcar {
  pedido: PedidoDB
  cliente: string
}

export interface RutaAbierta {
  id: string
  fecha: string
  chofer: string
  boletas: BoletaSinMarcar[]
}

export function nombreDeCliente(pedido: Pick<PedidoDB, 'id' | 'cliente'>): string {
  return pedido.cliente?.nombre_fantasia || pedido.cliente?.razon_social || `Pedido #${pedido.id}`
}

/**
 * Lo que hace falta para decidir qué pasó con la boleta: de cuánto es y si está pagada o cuánto
 * debe. Un vale blanco no debe nada y un canje no tiene importe.
 */
export function plataDeLaBoleta(
  pedido: Pick<PedidoDB, 'total' | 'monto_pagado' | 'estado_pago' | 'canal' | 'tipo_factura'>,
): string {
  if (pedido.canal === 'cambio') return 'Cambio/devolución'
  const importe = formatPrecio(pedido.total)
  if (esTipoVB(pedido.tipo_factura)) return `${importe} · ${ETIQUETA_CONSUMO_INTERNO}`
  const debe = faltantePedido(pedido)
  return pedido.estado_pago === 'pagado' || debe === 0 ? `${importe} · Pagada` : `${importe} · Debe ${formatPrecio(debe)}`
}

/**
 * Los pedidos que no nombra ninguna ruta abierta. Los que sí, todavía no se sabe si se entregaron:
 * se marcan en la ruta y no se repiten como trabados.
 */
export function sinLasDeRutasAbiertas<T extends { id: string }>(pedidos: T[], rutas: RutaAbierta[]): T[] {
  const enRutas = new Set(rutas.flatMap(r => r.boletas.map(b => String(b.pedido.id))))
  return pedidos.filter(p => !enRutas.has(p.id))
}

/** 'YYYY-MM-DD' → 'dd/mm'. */
export function diaMes(fecha: string): string {
  const [, m, d] = fecha.split('-')
  return `${d}/${m}`
}

/** Las rutas anteriores a `hoy` (día argentino) con algo sin marcar, la más vieja primero. */
export function rutasQueQuedaronAbiertas(filas: FilaRutaEnCurso[], hoy: string): RutaAbierta[] {
  return filas
    .filter(fila => fila.fecha < hoy)
    .map(fila => ({
      id: String(fila.id),
      fecha: fila.fecha,
      chofer: fila.transportista?.nombre || 'Sin chofer',
      boletas: (fila.recorrido_pedidos ?? [])
        .filter(p => p.estado_entrega !== 'reasignado' && p.pedido?.estado === 'asignado')
        .sort((a, b) => (a.orden_entrega ?? 0) - (b.orden_entrega ?? 0))
        .map(p => ({ pedido: p.pedido as PedidoDB, cliente: nombreDeCliente(p.pedido as PedidoDB) })),
    }))
    .filter(ruta => ruta.boletas.length > 0)
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.chofer.localeCompare(b.chofer))
}
