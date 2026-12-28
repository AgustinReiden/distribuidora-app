/**
 * El aviso de las rutas de días anteriores que quedaron abiertas, con cada boleta sin marcar y sus
 * dos salidas. Es el mismo en Pedidos y en Recorridos; quien lo usa resuelve qué hace cada botón
 * y monta las ventanas afuera: el renglón desaparece en cuanto la boleta queda marcada.
 *
 * El aviso puede ser viejo: otro usuario marcó esa boleta y la puso en la ruta de hoy, y marcarla
 * desde acá la sacaría del camión. Por eso cada botón vuelve a leer la ruta antes de abrir nada.
 *
 * Cada ruta se pliega desde su encabezado. Qué está abierto lo guarda quien lo usa
 * (`usePlegadoDeRutas`): acá se perdería al plegar los avisos de Pedidos.
 */
import React, { useId, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Button } from '../ui/Button'
import Card from '../ui/Card'
import { useNotification } from '../../contexts/NotificationContext'
import { useReleerRutasAbiertas } from '../../hooks/queries/useRutasAbiertasQuery'
import { cn } from '../../lib/utils'
import type { PlegadoDeRutas } from '../../hooks/usePlegadoDeRutas'
import { diaMes, plataDeLaBoleta, type RutaAbierta } from '../../utils/rutaAbierta'
import type { PedidoDB } from '../../types'

export interface AvisoRutasAbiertasProps {
  /** Con alguna: sin rutas abiertas no se monta. */
  rutas: RutaAbierta[]
  plegado: PlegadoDeRutas
  /** `fechaRuta` es el día que se propone para la entrega. */
  onSeEntrego: (pedido: PedidoDB, fechaRuta: string) => void
  onNoSeEntrego: (pedido: PedidoDB) => void
}

export default function AvisoRutasAbiertas({
  rutas,
  plegado,
  onSeEntrego,
  onNoSeEntrego,
}: AvisoRutasAbiertasProps): React.ReactElement {
  const notify = useNotification()
  const releer = useReleerRutasAbiertas()
  const idBase = useId()
  /** El botón que está mirando la ruta de nuevo; mientras tanto no entra otro toque. */
  const [revisando, setRevisando] = useState<string | null>(null)

  const abrir = async (
    boton: string, rutaId: string, pedidoId: PedidoDB['id'], seguir: (pedido: PedidoDB, fechaRuta: string) => void,
  ): Promise<void> => {
    if (revisando) return
    setRevisando(boton)
    try {
      const ruta = (await releer()).find(r => r.id === rutaId)
      const boleta = ruta?.boletas.find(b => String(b.pedido.id) === String(pedidoId))
      if (ruta && boleta) seguir(boleta.pedido, ruta.fecha)
      else notify.warning('Esa boleta ya cambió: la marcaron o la pasaron a otra ruta. El aviso se actualizó.')
    } catch (e) {
      notify.error((e as Error).message)
    } finally {
      setRevisando(null)
    }
  }

  return (
    <div className="space-y-3">
      {rutas.map(ruta => {
        const abierta = plegado.estaAbierta(ruta)
        const idCuerpo = `${idBase}-${ruta.id}`
        const cuantas = ruta.boletas.length
        return (
          <Card key={ruta.id} as="section" accent="warning" padding="none">
            {/* El botón hereda el radio del padre: sin pasarlo acá, el foco y el hover salen rectos. */}
            <h2 className="rounded-[inherit]">
              {/* Las clases de foco y hover son las de la línea de `AvisosPedidos`. */}
              <button
                type="button"
                onClick={() => plegado.alternar(ruta)}
                aria-expanded={abierta}
                aria-controls={idCuerpo}
                className="w-full min-h-11 rounded-[inherit] flex items-center gap-3 px-3 py-2 text-left hover:bg-amber-50 dark:hover:bg-amber-900/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-700 dark:focus-visible:ring-amber-400 transition-colors"
              >
                <span className="min-w-0 flex-1 break-words">
                  <span className="block text-sm font-semibold text-amber-800 dark:text-amber-300">
                    La ruta de {ruta.chofer} del {diaMes(ruta.fecha)} quedó abierta
                  </span>{' '}
                  <span className="block text-xs text-gray-600 dark:text-gray-400">
                    {cuantas === 1 ? '1 boleta sin marcar' : `${cuantas} boletas sin marcar`}
                  </span>
                </span>
                <ChevronDown
                  className={cn(
                    'w-4 h-4 shrink-0 text-amber-700 dark:text-amber-300 transition-transform motion-reduce:transition-none',
                    abierta && 'rotate-180',
                  )}
                  aria-hidden="true"
                />
              </button>
            </h2>
            <div id={idCuerpo} hidden={!abierta} className="px-3 pb-3">
              <p className="text-xs text-gray-600 dark:text-gray-400">Marcá qué pasó con cada boleta.</p>
              <ul className="mt-2 divide-y divide-gray-200 dark:divide-gray-700">
                {ruta.boletas.map(({ pedido, cliente }) => (
                  <li key={pedido.id} className="py-2 sm:flex sm:items-center sm:gap-3">
                    <div className="min-w-0 sm:flex-1">
                      <p className="text-sm font-medium text-gray-900 dark:text-white break-words">{cliente}</p>
                      <p className="text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                        Pedido #{pedido.id} · {plataDeLaBoleta(pedido)}
                      </p>
                    </div>
                    <div className="mt-2 flex gap-2 sm:mt-0">
                      <Button
                        type="button"
                        variant="success"
                        size="touch"
                        className="flex-1 px-3 sm:flex-none"
                        aria-label={`Se entregó: ${cliente}`}
                        loading={revisando === `se-${pedido.id}`}
                        onClick={() => { void abrir(`se-${pedido.id}`, ruta.id, pedido.id, onSeEntrego) }}
                      >
                        Se entregó
                      </Button>
                      <Button
                        type="button"
                        variant="secondary"
                        size="touch"
                        className="flex-1 px-3 sm:flex-none"
                        aria-label={`No se entregó: ${cliente}`}
                        loading={revisando === `no-${pedido.id}`}
                        onClick={() => { void abrir(`no-${pedido.id}`, ruta.id, pedido.id, p => onNoSeEntrego(p)) }}
                      >
                        No se entregó
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </Card>
        )
      })}
    </div>
  )
}
