import type { PendingOperation } from '../lib/offlineDb'

const ETIQUETAS: Record<string, string> = {
  CREATE_PEDIDO: 'Crear pedido',
  UPDATE_PEDIDO: 'Actualizar pedido',
  DELETE_PEDIDO: 'Eliminar pedido',
  CREATE_CLIENTE: 'Crear cliente',
  UPDATE_CLIENTE: 'Actualizar cliente',
  UPDATE_PRODUCTO: 'Actualizar producto',
  SYNC_PAGO: 'Sincronizar pago',
}

/** Lo que se encoló de un alta (`guardarPedidoOffline`). Uno viejo puede no traer los nombres. */
export interface PedidoEncolado {
  clienteId?: string | number
  clienteNombre?: string
  total?: number
  tipoFactura?: string
  items?: Array<{ productoId?: string | number; nombre?: string; cantidad?: number; esBonificacion?: boolean }>
}

/** Cómo se nombra la operación: el cliente si es un pedido, y si no, qué se quiso hacer. */
export function nombreDeOperacion(op: PendingOperation): string {
  if (op.type !== 'CREATE_PEDIDO') return ETIQUETAS[op.type] ?? op.type
  const { clienteId, clienteNombre } = op.payload as PedidoEncolado
  return clienteNombre || (clienteId != null ? `Cliente #${clienteId}` : 'Cliente desconocido')
}
