/**
 * «Quién cobró» de las ventanas sin confirmación (el cobro de una boleta y la ficha del cliente): el
 * campo dice, al día con lo elegido, en qué caja entra el cobro y de qué día. Los masivos lo dicen
 * además en su confirmación.
 */
import React from 'react'
import CampoQuienCobro from './CampoQuienCobro'
import { useCajaDelCobro } from '../../hooks/useCajaDelCobro'
import { textoDeLaCaja, type QuienCobroResuelto } from '../../utils/quienCobro'

export default function QuienCobroEnSuCaja({ id, quien, yoId, fecha, sinCaja = null, yaAvisada = false, soloAdelanto = false, onChange }: {
  id: string
  quien: QuienCobroResuelto
  yoId?: string | null
  /** La fecha del cobro (YYYY-MM-DD). */
  fecha: string
  /** Por qué no se dice en qué caja entra (todavía no se sabe): va en su lugar. */
  sinCaja?: string | null
  /** La ventana ya cuenta aparte cómo está esa caja: acá no se repite. */
  yaAvisada?: boolean
  /** Todo es adelanto de sueldo: no entra en ninguna caja, así que no se pregunta de quién es. */
  soloAdelanto?: boolean
  onChange: (id: string | null) => void
}): React.ReactElement {
  const { opciones, cobradoPor, faltaElegir } = quien
  const caja = useCajaDelCobro(cobradoPor, yoId, fecha, !sinCaja && !yaAvisada && !soloAdelanto)
  const texto = cobradoPor === undefined || sinCaja || yaAvisada || !fecha
    ? undefined
    : textoDeLaCaja({ cobradoPor, personas: opciones, yoId, fecha, caja })
  if (soloAdelanto) {
    return <p role="status" className="text-xs text-gray-500 dark:text-gray-400">Un adelanto de sueldo no es plata de ninguna caja.</p>
  }
  return (
    <CampoQuienCobro
      id={id}
      personas={opciones}
      value={cobradoPor}
      yoId={yoId}
      onChange={onChange}
      ayuda={faltaElegir ?? sinCaja ?? texto}
      aviso={!!texto && caja.estado !== 'abierta'}
    />
  )
}
