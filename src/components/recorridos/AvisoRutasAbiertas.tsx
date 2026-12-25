/**
 * El aviso de las rutas de días anteriores que quedaron abiertas, con cada boleta sin marcar y sus
 * dos salidas. Es el mismo en Pedidos y en Recorridos; quien lo usa resuelve qué hace cada botón
 * y monta las ventanas afuera: el renglón desaparece en cuanto la boleta queda marcada.
 */
import React from 'react'
import { Button } from '../ui/Button'
import Card from '../ui/Card'
import { diaMes, type RutaAbierta } from '../../utils/rutaAbierta'
import type { PedidoDB } from '../../types'

export interface AvisoRutasAbiertasProps {
  rutas: RutaAbierta[]
  /** `fechaRuta` es el día que se propone para la entrega. */
  onSeEntrego: (pedido: PedidoDB, fechaRuta: string) => void
  onNoSeEntrego: (pedido: PedidoDB) => void
}

export default function AvisoRutasAbiertas({
  rutas,
  onSeEntrego,
  onNoSeEntrego,
}: AvisoRutasAbiertasProps): React.ReactElement | null {
  if (rutas.length === 0) return null

  return (
    <div className="space-y-3">
      {rutas.map(ruta => (
        <Card key={ruta.id} as="section" accent="warning" padding="sm">
          <h2 className="text-sm font-semibold text-amber-800 dark:text-amber-300">
            La ruta de {ruta.chofer} del {diaMes(ruta.fecha)} quedó abierta
          </h2>
          <p className="text-xs text-gray-600 dark:text-gray-400">Marcá qué pasó con cada boleta.</p>
          <ul className="mt-2 divide-y divide-gray-200 dark:divide-gray-700">
            {ruta.boletas.map(({ pedido, cliente }) => (
              <li key={pedido.id} className="py-2 sm:flex sm:items-center sm:gap-3">
                <div className="min-w-0 sm:flex-1">
                  <p className="text-sm font-medium text-gray-900 dark:text-white break-words">{cliente}</p>
                  <p className="text-xs text-gray-500 dark:text-gray-400">Pedido #{pedido.id}</p>
                </div>
                <div className="mt-2 flex gap-2 sm:mt-0">
                  <Button
                    type="button"
                    variant="success"
                    size="touch"
                    className="flex-1 px-3 sm:flex-none"
                    aria-label={`Se entregó: ${cliente}`}
                    onClick={() => onSeEntrego(pedido, ruta.fecha)}
                  >
                    Se entregó
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="touch"
                    className="flex-1 px-3 sm:flex-none"
                    aria-label={`No se entregó: ${cliente}`}
                    onClick={() => onNoSeEntrego(pedido)}
                  >
                    No se entregó
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </Card>
      ))}
    </div>
  )
}
