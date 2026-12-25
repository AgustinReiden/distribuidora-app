/**
 * «Quién cobró» de las ventanas sin confirmación (el cobro de una boleta y la ficha del cliente): el
 * campo dice, al día con lo elegido, en qué caja entra el cobro y de qué día. Los masivos lo dicen
 * además en su confirmación.
 */
import React from 'react'
import CampoQuienCobro from './CampoQuienCobro'
import { useCajaDelCobro } from '../../hooks/useCajaDelCobro'
import { textoDeLaCaja, type QuienCobroResuelto } from '../../utils/quienCobro'

export default function QuienCobroEnSuCaja({ id, quien, yoId, fecha, sinCaja = null, onChange }: {
  id: string
  quien: QuienCobroResuelto
  yoId?: string | null
  /** La fecha del cobro (YYYY-MM-DD). */
  fecha: string
  /** Por qué no se dice en qué caja entra (no entra en ninguna, o todavía no se sabe): va en su lugar. */
  sinCaja?: string | null
  onChange: (id: string | null) => void
}): React.ReactElement {
  const { opciones, cobradoPor, faltaElegir } = quien
  const caja = useCajaDelCobro(cobradoPor, yoId, fecha, !sinCaja)
  const texto = cobradoPor === undefined || sinCaja || !fecha
    ? undefined
    : textoDeLaCaja({ cobradoPor, personas: opciones, yoId, fecha, caja })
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
