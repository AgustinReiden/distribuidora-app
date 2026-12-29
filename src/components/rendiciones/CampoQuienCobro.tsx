/**
 * T4 (#1710) · «Quién cobró»: de qué caja (rendición) es el cobro. `''` en el select es «Yo» (quien
 * carga). A quién se propone y a quién se puede poner lo decide `quienCobroDe`; con `value` en
 * `undefined` falta elegir, y el campo queda en una opción que no se puede volver a tomar.
 */
import React from 'react'
import type { PersonaQueCobra, QuienCobro } from '../../utils/quienCobro'

export type { PersonaQueCobra }

const SIN_ELEGIR = 'sin-elegir'

export interface CampoQuienCobroProps {
  personas: PersonaQueCobra[]
  /** `null` = yo (quien carga); `undefined` = falta elegir. */
  value: QuienCobro
  onChange: (id: string | null) => void
  /** El id de quien carga, para no repetirlo en la lista. */
  yoId?: string | null
  id?: string
  ayuda?: string
  /** La ayuda es algo a mirar antes de cobrar (falta elegir, la caja ya se cerró). */
  aviso?: boolean
}

export default function CampoQuienCobro({
  personas, value, onChange, yoId, id = 'quien-cobro', ayuda, aviso = false,
}: CampoQuienCobroProps): React.ReactElement {
  const otras = personas.filter(p => p.id !== yoId)
  const faltaElegir = value === undefined
  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium mb-1 dark:text-gray-200">
        Quién cobró
      </label>
      <select
        id={id}
        value={faltaElegir ? SIN_ELEGIR : value ?? ''}
        onChange={e => onChange(e.target.value || null)}
        aria-describedby={`${id}-ayuda`}
        className={`w-full px-3 py-2 border rounded-lg dark:bg-gray-700 dark:text-white ${
          faltaElegir ? 'border-amber-400 dark:border-amber-600' : 'dark:border-gray-600'
        }`}
      >
        {faltaElegir && <option value={SIN_ELEGIR} disabled>Elegir…</option>}
        <option value="">Yo</option>
        {otras.map(p => (
          <option key={p.id} value={p.id}>{p.nombre}</option>
        ))}
      </select>
      <p
        id={`${id}-ayuda`}
        role="status"
        className={`mt-1 text-xs ${
          aviso || faltaElegir ? 'text-amber-700 dark:text-amber-400' : 'text-gray-500 dark:text-gray-400'
        }`}
      >
        {ayuda ?? 'El cobro entra en la rendición de quien lo cobró.'}
      </p>
    </div>
  )
}
