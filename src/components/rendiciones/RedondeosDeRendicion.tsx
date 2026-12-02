/**
 * El detalle de los redondeos de una rendición (#1699, P1 del dueño del 02/12): qué cobros tuvieron
 * redondeo, de qué cliente y boleta, cuánto de más o de menos, y el total. Lo da
 * `obtener_resumen_rendiciones` («redondeos»): de la foto si la rendición está cerrada, de los pagos
 * vivos si no. El efectivo a entregar ya los tiene en cuenta (la caja es monto + redondeo).
 */
import type { ReactElement } from 'react'
import { formatPrecio } from '../../utils/formatters'
import type { RedondeosRendicion } from '../../types'

const conSigno = (n: number): string => `${n > 0 ? '+' : '−'}${formatPrecio(Math.abs(n))}`

export default function RedondeosDeRendicion({ redondeos, className = '' }: {
  redondeos?: RedondeosRendicion | null
  className?: string
}): ReactElement | null {
  if (!redondeos || redondeos.cobros.length === 0) return null
  return (
    <details className={`text-xs text-gray-600 dark:text-gray-300 ${className}`} data-testid="redondeos-rendicion">
      <summary className="cursor-pointer">
        {`Redondeos: ${redondeos.cobros.length} ${redondeos.cobros.length === 1 ? 'cobro' : 'cobros'}, total ${conSigno(redondeos.total)}`}
      </summary>
      <ul className="mt-1 space-y-0.5 pl-4">
        {redondeos.cobros.map(c => (
          <li key={c.pago_id}>
            {`${c.cliente ?? `Cliente #${c.cliente_id ?? '?'}`}${c.pedido_id ? ` · boleta #${c.pedido_id}` : ''}: `}
            {`${conSigno(c.redondeo)} ${c.redondeo > 0 ? 'de más' : 'de menos'}`}
          </li>
        ))}
      </ul>
    </details>
  )
}
