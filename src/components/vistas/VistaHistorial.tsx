import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import PageHeader from '../layout/PageHeader'
import QueryErrorState from '../layout/QueryErrorState'
import EmptyState from '../ui/EmptyState'
import { Button } from '../ui/Button'
import { formatNumber } from '../../utils/formatters'
import {
  TIPOS_HISTORIAL, type CambioHistorial, type FilaHistorial, type FiltrosHistorial, type TipoHistorial,
} from '../../hooks/queries/useHistorialQuery'

export interface VistaHistorialProps {
  filas: FilaHistorial[]
  filtros: FiltrosHistorial
  onFiltros: (cambio: Partial<FiltrosHistorial>) => void
  personas: Array<{ id: string; nombre: string }>
  /** Vacía si trabaja en una sola: no hay nada que elegir ni que aclarar. */
  sucursales: Array<{ id: number; nombre: string }>
  fechasAlReves: boolean
  cargando: boolean
  error: boolean
  onReintentar: () => void
  hayMas: boolean
  cargandoMas: boolean
  onVerMas: () => void
}

const CAMPO = 'mt-1 w-full min-h-11 px-3 py-2 border border-stone-300 dark:border-stone-600 rounded-lg bg-white dark:bg-stone-800 text-sm text-stone-900 dark:text-white'
const ROTULO = 'block text-xs font-medium text-stone-600 dark:text-stone-300'

/** En 24 horas: «10:30 p. m.» se lee mal en una lista. */
const FECHA_Y_HORA = new Intl.DateTimeFormat('es-AR', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  timeZone: 'America/Argentina/Buenos_Aires',
})

/** Cuántos datos de un guardado se ven sin abrirlo. */
const DATOS_A_LA_VISTA = 3

const ETIQUETA_TIPO = Object.fromEntries(TIPOS_HISTORIAL.map(t => [t.valor, t.etiqueta])) as Record<TipoHistorial, string>

function Cambio({ cambio, esBaja }: { cambio: CambioHistorial; esBaja: boolean }) {
  const { dato, antes, despues } = cambio
  // De una cosa que se borró entera se muestra lo que tenía; en el resto, sacar un dato se dice.
  const soloLoQueHabia = esBaja && despues == null
  return (
    <li className="break-words">
      <span className="text-stone-500 dark:text-stone-400">{dato}: </span>
      {antes != null && !soloLoQueHabia && (
        <>
          <span className="text-stone-600 dark:text-stone-300">{antes}</span>
          <span aria-hidden="true"> → </span>
          <span className="sr-only"> pasó a </span>
        </>
      )}
      <span className="font-medium text-stone-900 dark:text-white">{soloLoQueHabia ? antes : despues ?? 'se sacó'}</span>
    </li>
  )
}

function Renglon({ fila, conSucursal }: { fila: FilaHistorial; conSucursal: boolean }) {
  const [abierto, setAbierto] = useState(false)
  const visibles = abierto ? fila.cambios : fila.cambios.slice(0, DATOS_A_LA_VISTA)
  const escondidos = fila.cambios.length - DATOS_A_LA_VISTA
  return (
    <li className="p-4 space-y-1.5">
      <p className="text-xs text-stone-500 dark:text-stone-400">
        <span className="font-medium text-stone-700 dark:text-stone-200">{fila.quien ?? 'Desde fuera de la app'}</span>
        {' · '}<time dateTime={fila.cuando}>{FECHA_Y_HORA.format(new Date(fila.cuando))}</time>
        {conSucursal && fila.sucursal && <>{' · '}{fila.sucursal}</>}
        {' · '}{ETIQUETA_TIPO[fila.tipo] ?? fila.tipo}
      </p>
      <p className="font-medium text-stone-900 dark:text-white break-words">{fila.que}</p>
      {visibles.length > 0 && (
        <ul className="text-sm space-y-0.5">
          {visibles.map((c, i) => <Cambio key={i} cambio={c} esBaja={fila.es_baja === true} />)}
        </ul>
      )}
      {escondidos > 0 && (
        <Button variant="ghost" size="sm" aria-expanded={abierto} onClick={() => setAbierto(a => !a)}>
          {abierto ? 'Ver menos' : `Ver ${formatNumber(escondidos)} más`}
        </Button>
      )}
      {abierto && fila.recortado && (
        <p className="text-xs text-stone-500 dark:text-stone-400">
          Es una parte: en total fueron {formatNumber(fila.renglones ?? fila.cantidad)} cambios.
        </p>
      )}
    </li>
  )
}

export default function VistaHistorial({
  filas, filtros, onFiltros, personas, sucursales, fechasAlReves, cargando, error, onReintentar, hayMas, cargandoMas, onVerMas,
}: VistaHistorialProps) {
  return (
    <div className="space-y-4">
      <PageHeader titulo="Historial" crumbs={['Administración', 'Quién cambió qué']} loading={cargando} />

      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <label className={ROTULO}>
          Desde
          <input type="date" className={CAMPO} value={filtros.desde} onChange={e => onFiltros({ desde: e.target.value })} />
        </label>
        <label className={ROTULO}>
          Hasta
          <input type="date" className={CAMPO} value={filtros.hasta} onChange={e => onFiltros({ hasta: e.target.value })} />
        </label>
        <label className={ROTULO}>
          Tipo
          <select className={CAMPO} value={filtros.tipo ?? ''} onChange={e => onFiltros({ tipo: (e.target.value || null) as TipoHistorial | null })}>
            <option value="">Todos</option>
            {TIPOS_HISTORIAL.map(t => <option key={t.valor} value={t.valor}>{t.etiqueta}</option>)}
          </select>
        </label>
        <label className={ROTULO}>
          Persona
          <select className={CAMPO} value={filtros.usuarioId ?? ''} onChange={e => onFiltros({ usuarioId: e.target.value || null })}>
            <option value="">Todas</option>
            {personas.map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
          </select>
        </label>
        {sucursales.length > 1 && (
          <label className={ROTULO}>
            Sucursal
            <select className={CAMPO} value={filtros.sucursalId ?? ''} onChange={e => onFiltros({ sucursalId: sucursales.find(s => String(s.id) === e.target.value)?.id ?? null })}>
              <option value="">Todas</option>
              {sucursales.map(s => <option key={s.id} value={s.id}>{s.nombre}</option>)}
            </select>
          </label>
        )}
      </div>

      {fechasAlReves ? (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">La fecha «Desde» es posterior a «Hasta».</p>
      ) : cargando ? (
        <div className="flex items-center justify-center py-20" role="status">
          <Loader2 className="w-8 h-8 animate-spin text-blue-600" aria-hidden="true" />
          <span className="sr-only">Cargando el historial</span>
        </div>
      ) : error && filas.length === 0 ? (
        <QueryErrorState onRetry={onReintentar} />
      ) : filas.length === 0 ? (
        <EmptyState title="No hay cambios en esas fechas" description="Probá con otras fechas o sacá algún filtro." isFiltered />
      ) : (
        <>
          <ul className="bg-white dark:bg-stone-800 border border-stone-200 dark:border-stone-700 rounded-xl divide-y divide-stone-200 dark:divide-stone-700">
            {filas.map(f => <Renglon key={f.id} fila={f} conSucursal={sucursales.length > 1} />)}
          </ul>
          {error ? (
            <QueryErrorState onRetry={onReintentar} />
          ) : hayMas && (
            <div className="flex justify-center">
              <Button variant="secondary" onClick={onVerMas} disabled={cargandoMas}>
                {cargandoMas ? 'Cargando…' : 'Ver más'}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
