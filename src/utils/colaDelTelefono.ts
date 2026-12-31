/**
 * Qué le informa este teléfono a la oficina de los pedidos que tiene sin mandar o rechazados, y cuándo.
 *
 * Sale sólo lo que la oficina necesita para rehacer el pedido si el teléfono no vuelve: el cliente, el
 * importe, el motivo y los productos con su cantidad. Las notas, los precios y los teléfonos no viajan.
 */
import { duenioDeLaOperacion, type PendingOperation } from '../lib/offlineDb'
import { nombreDeOperacion, type PedidoEncolado } from './nombreDeOperacion'
import { esTipoVB } from './valeBlanco'

export interface ProductoSinEnviar {
  nombre: string
  cantidad: number
  regalo: boolean
}

export interface PedidoSinEnviar {
  cliente: string
  /** `null`: un vale blanco, que lo precia el servidor. */
  total: number | null
  creado: string
  rechazado: boolean
  motivo: string | null
  productos: ProductoSinEnviar[]
}

export interface ColaSinEnviar {
  sucursal_id: number
  pedidos: PedidoSinEnviar[]
}

/** Lo último que se le informó al servidor. */
export interface UltimoInforme {
  colas: ColaSinEnviar[]
  informadoAt: Date
}

/** Sin cambios se vuelve a informar igual: es cómo el servidor sabe que el teléfono sigue vivo. */
const CADA_CUANTO_MS = 30 * 60_000

function pedidoSinEnviar(op: PendingOperation): PedidoSinEnviar {
  const pedido = op.payload as PedidoEncolado
  // Los demás se reintentan solos: su `lastError` es una falla de red, no un motivo.
  const rechazado = op.status === 'failed' && op.retryCount >= op.maxRetries
  return {
    cliente: nombreDeOperacion(op),
    total: esTipoVB(pedido.tipoFactura) ? null : pedido.total ?? null,
    creado: new Date(op.createdAt).toISOString(),
    rechazado,
    motivo: rechazado ? op.lastError ?? null : null,
    productos: (pedido.items ?? []).map(item => ({
      nombre: item.nombre || `Producto #${item.productoId}`,
      cantidad: item.cantidad ?? 0,
      regalo: item.esBonificacion === true,
    })),
  }
}

/** Los pedidos de `userId` que siguen en el teléfono, por sucursal y del más viejo al más nuevo. */
export function colasParaInformar(operaciones: PendingOperation[], userId: string): ColaSinEnviar[] {
  const porSucursal = new Map<number, PedidoSinEnviar[]>()
  const suyas = operaciones
    .filter(op => op.type === 'CREATE_PEDIDO' && op.status !== 'completed' && op.sucursalId != null)
    // Una heredada sin dueño la ve y la manda quien esté en el teléfono: la informa también.
    .filter(op => (duenioDeLaOperacion(op) ?? userId) === userId)
    .sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt))
  for (const op of suyas) {
    const sucursal = op.sucursalId as number
    porSucursal.set(sucursal, [...(porSucursal.get(sucursal) ?? []), pedidoSinEnviar(op)])
  }
  return [...porSucursal]
    .map(([sucursal_id, pedidos]) => ({ sucursal_id, pedidos }))
    .sort((a, b) => a.sucursal_id - b.sucursal_id)
}

/** Un teléfono sin nada trabado no llama nunca; con algo, apenas cambia y cada media hora. */
export function tocaInformar(anterior: UltimoInforme | null, actual: ColaSinEnviar[], ahora: Date): boolean {
  const antes = anterior?.colas ?? []
  if (JSON.stringify(antes) !== JSON.stringify(actual)) return true
  return actual.length > 0 && anterior != null && Math.abs(ahora.getTime() - anterior.informadoAt.getTime()) >= CADA_CUANTO_MS
}

/** Al volver la señal la cola se manda sola: contarla en ese momento avisaría de algo que ya se resuelve. */
const ESPERA_AL_CONECTAR_MS = 60_000
/** Cargar o reintentar escribe la cola varias veces seguidas. */
const ESPERA_AL_CAMBIAR_MS = 5_000

/**
 * Cuánto falta para informar un cambio. Que algo ya no está se dice en el acto: quien acaba de mandarlo cierra la
 * app, y si la oficina no se entera, a los días le pide que lo cargue de nuevo.
 */
export function esperaParaInformar(anterior: UltimoInforme | null, actual: ColaSinEnviar[], conSenalHaceMs: number): number {
  const claves = (colas: ColaSinEnviar[], cuales: (p: PedidoSinEnviar) => boolean = () => true): string[] =>
    colas.flatMap(c => c.pedidos.filter(cuales).map(p => `${c.sucursal_id}|${p.cliente}|${p.creado}`))
  const ahora = new Set(claves(actual))
  if (actual.length === 0 || claves(anterior?.colas ?? []).some(k => !ahora.has(k))) return 0
  const yaRechazados = new Set(claves(anterior?.colas ?? [], p => p.rechazado))
  if (claves(actual, p => p.rechazado).some(k => !yaRechazados.has(k))) return ESPERA_AL_CAMBIAR_MS
  return Math.max(ESPERA_AL_CAMBIAR_MS, ESPERA_AL_CONECTAR_MS - conSenalHaceMs)
}
