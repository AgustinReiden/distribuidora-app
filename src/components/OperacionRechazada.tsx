import type { ReactElement } from 'react'
import type { PendingOperation } from '../lib/offlineDb'
import { formatPrecio } from '../utils/formatters'
import { esTipoVB } from '../utils/valeBlanco'
import { nombreDeOperacion, type PedidoEncolado } from '../utils/nombreDeOperacion'
import { Button } from './ui/Button'

interface OperacionRechazadaProps {
  op: PendingOperation
  onReintentar: () => void
  onEliminar: () => void
  onSinRegalo: () => void
  onSinCombos: () => void
}

/**
 * Una operación rechazada en `SyncStatusBanner`. Un pedido dice de quién es, cuánto y qué lleva:
 * existe sólo en este teléfono, y sin eso no se podía ni rehacer ni saber cuál borrar.
 */
export function OperacionRechazada({ op, onReintentar, onEliminar, onSinRegalo, onSinCombos }: OperacionRechazadaProps): ReactElement {
  const nombre = nombreDeOperacion(op)
  const pedido = op.type === 'CREATE_PEDIDO' ? (op.payload as PedidoEncolado) : null

  return (
    <li className="text-sm text-red-700 dark:text-red-300">
      <div className="flex justify-between gap-2">
        <span className="font-medium break-words min-w-0">{nombre}</span>
        {pedido && (
          <span className="font-medium text-right">
            {esTipoVB(pedido.tipoFactura) ? 'Vale blanco (a costo al sincronizar)' : formatPrecio(pedido.total ?? 0)}
          </span>
        )}
      </div>
      {pedido?.items && pedido.items.length > 0 && (
        <ul className="text-xs list-none">
          {pedido.items.map((item, i) => (
            <li key={i} className="break-words">
              {item.cantidad} × {item.nombre || `Producto #${item.productoId}`}{item.esBonificacion ? ' (regalo)' : ''}
            </li>
          ))}
        </ul>
      )}
      {/* El motivo va DEBAJO y entero: es lo único que le dice al preventista
          qué hacer. Truncado a 150px, un rechazo como "Cliente asignado a otro
          preventista: X (#N) lo atiende Y" se leía "Cliente asignado a…" y
          terminaba en un llamado a la oficina. */}
      <p className="text-red-500 dark:text-red-400 text-xs break-words">
        {op.lastError || 'Error desconocido'}
      </p>
      <div className="flex flex-wrap gap-2 mt-1">
        {op.rechazoRegalo && (
          <Button
            variant="secondary"
            size="sm"
            onClick={onSinRegalo}
            title="Quita las líneas de regalo de este pedido y lo vuelve a mandar. Avisale al cliente."
          >
            Sincronizar sin el regalo
          </Button>
        )}
        {op.rechazoCombo && (
          <Button
            variant="secondary"
            size="sm"
            onClick={onSinCombos}
            title="Pasa las líneas de combo de este pedido a su precio sin combo y lo vuelve a mandar. El total sube: avisale al cliente."
          >
            Sincronizar sin los combos
          </Button>
        )}
        <Button variant="secondary" size="sm" onClick={onReintentar} aria-label={`Reintentar éste: ${nombre}`}>
          Reintentar éste
        </Button>
        <Button variant="secondary" size="sm" onClick={onEliminar} aria-label={`Eliminar éste: ${nombre}`}>
          Eliminar éste
        </Button>
      </div>
    </li>
  )
}
