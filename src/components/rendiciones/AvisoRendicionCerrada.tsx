/**
 * La caja de quien cobró ya está cerrada: el server rechaza el cobro. Lo dicen antes de cobrar los dos
 * masivos. Al encargado, que cobra siempre con hoy, la de hoy; al admin, hasta qué día está cerrada.
 */
import React from 'react'
import { AlertTriangle } from 'lucide-react'
import { formatDate } from '../../utils/formatters'

export default function AvisoRendicionCerrada({ de, puedeSerMio = false, esAdmin = false, hasta = null, sePuedeElegir = false }: {
  /** De quién es la rendición; `null` = de quien carga. */
  de: string | null
  /** El cobro se puede pasar a «Yo». */
  puedeSerMio?: boolean
  esAdmin?: boolean
  /** Hasta qué día está cerrada (YYYY-MM-DD), si se sabe. */
  hasta?: string | null
  /** El cobro se puede poner a nombre de otra persona («Quién cobró»). */
  sePuedeElegir?: boolean
}): React.ReactElement {
  return (
    <div role="alert" className="flex items-start gap-2 p-3 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-900/20 dark:border-amber-700">
      <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" aria-hidden="true" />
      <div className="min-w-0 text-sm text-amber-900 dark:text-amber-200">
        <p className="font-medium">{esAdmin ? 'Caja cerrada' : 'Rendición cerrada'}</p>
        {esAdmin ? (
          <p>
            {de ? `La caja de ${de}` : 'Tu caja'}{' '}
            {hasta ? `está cerrada hasta el ${formatDate(hasta)}` : 'de esa fecha ya está cerrada'}: su cobro se
            rechazaría.{' '}
            {sePuedeElegir
              ? 'Cambiá «Quién cobró» si la plata la recibió otra persona, elegí una fecha posterior o reabrí esa caja.'
              : 'Elegí una fecha posterior o reabrí esa caja.'}
          </p>
        ) : (
          <p>
            {de ? `La rendición de hoy de ${de}` : 'Tu rendición de hoy'} ya fue confirmada: no se le pueden
            sumar cobros de hoy.{' '}
            {puedeSerMio && 'Si la plata la recibiste vos, elegí «Yo» en «Quién cobró». '}
            Si hay que corregir algo, pedíselo a un admin.
          </p>
        )}
      </div>
    </div>
  )
}
