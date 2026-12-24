/**
 * El nombre de un cliente como acceso a su ficha, sin salir de la pantalla (16-6). Se puede poner dentro
 * de una fila que se toca o de una ventana: la ficha queda adentro del mismo árbol (por encima) y lo que
 * se toca en ella no llega a la fila.
 */
import { Suspense, useState } from 'react'
import { cn } from '../../lib/utils'
import { lazyWithReload } from '../../utils/lazyWithReload'
import { CLASE_ENLACE } from './claseEnlace'
import Abriendo from './Abriendo'

// Aparte: así la capa de datos y la ficha se cargan recién al tocar.
const FichaPorId = lazyWithReload(() => import('./FichaPorId'))

export interface EnlaceClienteProps {
  nombre: string
  clienteId?: string | number | null
  /** Para las listas que traen el pedido y no el cliente: se busca de quién es al tocar. */
  pedidoId?: string | number | null
  /** Sólo para quien puede abrir la ficha; al resto le queda el texto. */
  puede?: boolean
  className?: string
}

export default function EnlaceCliente({ nombre, clienteId, pedidoId, puede = true, className }: EnlaceClienteProps) {
  const [abierta, setAbierta] = useState(false)
  if (!puede || (clienteId == null && pedidoId == null)) return <span className={className}>{nombre}</span>
  return (
    <span className="min-w-0" onClick={e => e.stopPropagation()}>
      <button
        type="button"
        onClick={() => setAbierta(true)}
        title="Ver la ficha del cliente"
        className={cn(CLASE_ENLACE, className)}
      >
        {nombre}
      </button>
      {abierta && (
        <Suspense fallback={<Abriendo />}>
          <FichaPorId clienteId={clienteId} pedidoId={pedidoId} onClose={() => setAbierta(false)} />
        </Suspense>
      )}
    </span>
  )
}
