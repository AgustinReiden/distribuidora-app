/**
 * Qué rutas del aviso de rutas abiertas están desplegadas.
 *
 * Cómo arranca cada una se decide una sola vez, la primera que se ve; de ahí en más sólo cambia
 * cuando la persona toca su encabezado, aunque después queden menos boletas.
 */
import { useState } from 'react'
import type { RutaAbierta } from '../utils/rutaAbierta'

/** Con más boletas que éstas, la ruta arranca plegada: empujaba la pantalla de siempre muy abajo. */
const MAXIMO_PARA_ARRANCAR_ABIERTA = 5

export interface PlegadoDeRutas {
  estaAbierta: (ruta: RutaAbierta) => boolean
  alternar: (ruta: RutaAbierta) => void
}

/** `rutas`: las que se están mostrando. */
export function usePlegadoDeRutas(rutas: RutaAbierta[]): PlegadoDeRutas {
  const [abiertas, setAbiertas] = useState<Record<string, boolean>>({})
  const deEntrada = (ruta: RutaAbierta) => ruta.boletas.length <= MAXIMO_PARA_ARRANCAR_ABIERTA

  // Se anota durante el render: con un efecto, la primera pintada saldría sin decidir.
  const nuevas = rutas.filter(r => abiertas[r.id] === undefined)
  if (nuevas.length > 0) {
    setAbiertas({ ...abiertas, ...Object.fromEntries(nuevas.map(r => [r.id, deEntrada(r)])) })
  }

  const estaAbierta = (ruta: RutaAbierta) => abiertas[ruta.id] ?? deEntrada(ruta)
  return {
    estaAbierta,
    alternar: ruta => setAbiertas(antes => ({ ...antes, [ruta.id]: !(antes[ruta.id] ?? deEntrada(ruta)) })),
  }
}
