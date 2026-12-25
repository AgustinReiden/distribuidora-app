/**
 * La rendición de hoy de quien cobró ya está cerrada: el encargado no puede sumarle cobros (el server
 * los rechaza). Lo dicen antes de cobrar los dos masivos.
 */
import React from 'react'
import { AlertTriangle } from 'lucide-react'

export default function AvisoRendicionCerrada({ de, puedeSerMio = false }: {
  /** De quién es la rendición; `null` = de quien carga. */
  de: string | null
  /** El cobro se puede pasar a «Yo». */
  puedeSerMio?: boolean
}): React.ReactElement {
  return (
    <div role="alert" className="flex items-start gap-2 p-3 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-700">
      <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" aria-hidden="true" />
      <div className="min-w-0 text-sm text-amber-900 dark:text-amber-200">
        <p className="font-medium">Rendición cerrada</p>
        <p>
          {de ? `La rendición de hoy de ${de}` : 'Tu rendición de hoy'} ya fue confirmada: no se le pueden
          sumar cobros de hoy.{' '}
          {puedeSerMio && 'Si la plata la recibiste vos, elegí «Yo» en «Quién cobró». '}
          Si hay que corregir algo, pedíselo a un admin.
        </p>
      </div>
    </div>
  )
}
