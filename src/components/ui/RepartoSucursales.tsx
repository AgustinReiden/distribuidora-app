/**
 * RepartoSucursales - El % de cada sucursal en un gasto compartido o en el sueldo de un empleado
 * «de las dos» (#1269, decisión del dueño del 10/12): se fija al cargar, se guarda y no se
 * recalcula. Un `CampoNumero sinMiles` por sucursal (su rojo entra en el registro de ilegibles del
 * formulario de alrededor); el padre lee los textos con `partesTipeadas` y frena el guardado con
 * `errorDeReparto`, que acá se muestra en rojo.
 */
import type { ReactElement, ReactNode } from 'react'
import { CampoNumero } from './CampoNumero'
import { formatPrecio } from '../../utils/formatters'

export interface RepartoSucursalesProps {
  idBase: string
  sucursales: Array<{ id: number; nombre: string }>
  textos: Record<number, string>
  onChange: (sucursalId: number, texto: string) => void
  /** Lo que le toca a cada sucursal en $ (sólo en el gasto). */
  montos?: Record<number, number> | null
  error: string | null
  pie?: ReactNode
  /** Sólo se muestra: el reparto de un compartido lo cambia sólo un admin de todas las sucursales. */
  soloLectura?: boolean
}

export function RepartoSucursales({
  idBase, sucursales, textos, onChange, montos, error, pie, soloLectura = false,
}: RepartoSucursalesProps): ReactElement {
  const ordenadas = [...sucursales].sort((a, b) => a.id - b.id)
  return (
    <fieldset className="p-3 rounded-xl border border-gray-200 dark:border-gray-700 space-y-2">
      <legend className="px-1 text-sm font-semibold text-gray-800 dark:text-gray-200">Reparto entre sucursales</legend>
      {ordenadas.map(s => (
        <div key={s.id} className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
          {soloLectura ? (
            <span className="flex-1 min-w-0 truncate">{s.nombre}</span>
          ) : (
            <label htmlFor={`${idBase}-${s.id}`} className="flex-1 min-w-0 truncate">{s.nombre}</label>
          )}
          {soloLectura ? (
            <span className="w-24 text-right tabular-nums">{textos[s.id] ?? ''}</span>
          ) : <CampoNumero
            id={`${idBase}-${s.id}`}
            sinMiles
            decimales={2}
            aria-label={`Porcentaje de ${s.nombre}`}
            value={textos[s.id] ?? ''}
            onChange={t => onChange(s.id, t)}
            className="w-24 px-2 py-1 border border-gray-300 dark:border-gray-600 rounded-md text-right dark:bg-gray-700 dark:text-white"
          />}
          <span aria-hidden="true">%</span>
          {montos ? (
            <span className="w-28 text-right tabular-nums text-gray-900 dark:text-white">{formatPrecio(montos[s.id] ?? 0)}</span>
          ) : null}
        </div>
      ))}
      {error ? <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p> : null}
      {pie ? <p className="text-xs text-gray-500">{pie}</p> : null}
    </fieldset>
  )
}

export default RepartoSucursales
