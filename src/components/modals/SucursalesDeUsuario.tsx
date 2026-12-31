import type { ReactElement } from 'react'
import { Building2 } from 'lucide-react'
import { useSucursal } from '../../contexts/SucursalContext'
import { useLoQueSueltaQuery, useSucursalesDeUsuarioQuery, type LoQueSuelta, type SucursalesDeUsuario as Sucursales } from '../../hooks/queries/useGestionUsuarios'

const cuantos = (n: number, uno: string, varios: string) => `${n} ${n === 1 ? uno : varios}`

function loQueSueltaEnPalabras({ zonas, clientes, metas }: LoQueSuelta): string[] {
  return [
    ...(zonas.length > 0 ? [`${zonas.length === 1 ? 'La zona' : 'Las zonas'} ${zonas.join(', ')} ${zonas.length === 1 ? 'queda' : 'quedan'} sin preventista.`] : []),
    ...(clientes > 0 ? [`${cuantos(clientes, 'cliente queda', 'clientes quedan')} sin asignar: los ven todos los preventistas.`] : []),
    ...(metas > 0 ? [`${cuantos(metas, 'meta vigente queda', 'metas vigentes quedan')} cargada${metas === 1 ? '' : 's'}: revisala${metas === 1 ? '' : 's'} en Metas.`] : []),
  ]
}

const iguales = (a: Sucursales, b: Sucursales) => a.porDefecto === b.porDefecto && a.ids.length === b.ids.length && a.ids.every(id => b.ids.includes(id))

/** En qué sucursales trabaja. Va en el mismo guardado que la ficha; sin cambios, no viaja. */
export default function SucursalesDeUsuario({ usuarioId, nombre, elegidas: marcadas, error, onCambio }: {
  usuarioId: string
  nombre: string
  /** Lo marcado, si cambió; null: como están guardadas. */
  elegidas: Sucursales | null
  error?: string
  onCambio: (s: Sucursales | null) => void
}): ReactElement {
  const { sucursales } = useSucursal()
  const consulta = useSucursalesDeUsuarioQuery(usuarioId)
  const guardadas = consulta.data ?? { ids: [], porDefecto: null }
  const elegidas = marcadas ?? guardadas
  const deja = guardadas.ids.filter(id => !elegidas.ids.includes(id))
  const mira = deja.length > 0 && elegidas.ids.length > 0
  const suelta = useLoQueSueltaQuery(usuarioId, elegidas.ids, mira)
  const lineas = mira && suelta.data ? loQueSueltaEnPalabras(suelta.data) : []

  if (consulta.isError) return <p role="alert" className="text-sm text-red-600 dark:text-red-400">{(consulta.error as Error).message}</p>

  const elegir = (s: Sucursales) => onCambio(iguales(s, guardadas) ? null : s)
  const alternar = (id: number, va: boolean) => {
    const ids = (va ? [...elegidas.ids, id] : elegidas.ids.filter(x => x !== id)).sort((a, b) => a - b)
    // La que abre se conserva mientras la siga teniendo, también si se destildó y se volvió a tildar.
    const abre = [elegidas.porDefecto, guardadas.porDefecto].find(x => x !== null && ids.includes(x)) ?? ids[0] ?? null
    elegir({ ids, porDefecto: abre })
  }

  return (
    <fieldset>
      <legend className="text-sm font-medium mb-1 dark:text-gray-200 flex items-center gap-1">
        <Building2 className="w-4 h-4" aria-hidden="true" />
        Trabaja en
      </legend>
      <div className="border dark:border-gray-600 rounded-lg p-3 space-y-2 bg-white dark:bg-gray-700">
        {sucursales.map(s => (
          <label key={s.id} className="flex items-center gap-2 text-sm dark:text-gray-200 cursor-pointer">
            <input type="checkbox" checked={elegidas.ids.includes(s.id)} disabled={consulta.isPending} onChange={e => alternar(s.id, e.target.checked)} className="w-4 h-4 rounded" />
            {s.nombre}
          </label>
        ))}
        {elegidas.ids.length > 1 && (
          <label className="flex flex-wrap items-center gap-2 pt-1 text-sm dark:text-gray-200">
            Al entrar ve
            <select
              value={elegidas.porDefecto ?? ''}
              onChange={e => elegir({ ...elegidas, porDefecto: sucursales.find(s => String(s.id) === e.target.value)?.id ?? null })}
              className="px-2 py-1 border rounded-lg dark:bg-gray-800 dark:border-gray-600 dark:text-white"
            >
              {sucursales.filter(s => elegidas.ids.includes(s.id)).map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}
            </select>
          </label>
        )}
      </div>
      {error && <p role="alert" className="text-red-500 text-xs mt-1">{error}</p>}
      {mira && suelta.isError && <p role="alert" className="mt-2 text-sm text-red-600 dark:text-red-400">{(suelta.error as Error).message}</p>}
      {mira && !suelta.isError && (
        <div role="status" className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-300">
          <p className="font-medium">{nombre} deja {sucursales.filter(s => deja.includes(s.id)).map(s => s.nombre).join(' y ')}</p>
          {suelta.isPending ? <p>Viendo qué suelta…</p> : lineas.length === 0 ? <p>No tenía nada asignado ahí.</p> : (
            <ul className="list-disc pl-5">{lineas.map(l => <li key={l}>{l}</li>)}</ul>
          )}
          <p>Sus pedidos y su historial quedan como están.</p>
        </div>
      )}
    </fieldset>
  )
}
