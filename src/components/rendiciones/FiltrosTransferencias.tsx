/** Buscar y filtrar en «Transferencias a verificar»: texto, quién cobró y fechas. */
import { useId } from 'react'
import { SIN_FILTRO_TRANSFERENCIAS, type FiltroTransferencias } from '../../utils/transferenciasEnBloque'
import { Button } from '../ui/Button'

export interface FiltrosTransferenciasProps {
  filtro: FiltroTransferencias
  onChange: (f: FiltroTransferencias) => void
  cobradores: string[]
}

const campo = 'w-full px-3 py-2 text-sm border rounded-lg dark:bg-gray-700 dark:border-gray-600 dark:text-white'
const etiqueta = 'block text-xs font-medium text-gray-500 dark:text-gray-400 mb-1'

export default function FiltrosTransferencias({ filtro, onChange, cobradores }: FiltrosTransferenciasProps) {
  const id = useId()
  const set = (parcial: Partial<FiltroTransferencias>): void => onChange({ ...filtro, ...parcial })
  const hayFiltro = Object.values(filtro).some(v => v.trim() !== '')
  return (
    <div className="grid grid-cols-2 gap-2 md:grid-cols-[2fr_1fr_1fr_1fr_auto] md:items-end">
      <div className="col-span-2 md:col-span-1">
        <label htmlFor={`${id}-texto`} className={etiqueta}>Buscar</label>
        <input
          id={`${id}-texto`}
          type="search"
          value={filtro.texto}
          onChange={e => set({ texto: e.target.value })}
          placeholder="Cliente, monto, boleta o referencia"
          className={campo}
        />
      </div>
      <div className="col-span-2 md:col-span-1">
        <label htmlFor={`${id}-cobro`} className={etiqueta}>Quién cobró</label>
        <select id={`${id}-cobro`} value={filtro.cobro} onChange={e => set({ cobro: e.target.value })} className={campo}>
          <option value="">Todos</option>
          {cobradores.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor={`${id}-desde`} className={etiqueta}>Desde</label>
        <input id={`${id}-desde`} type="date" value={filtro.desde} onChange={e => set({ desde: e.target.value })} className={campo} />
      </div>
      <div>
        <label htmlFor={`${id}-hasta`} className={etiqueta}>Hasta</label>
        <input id={`${id}-hasta`} type="date" value={filtro.hasta} onChange={e => set({ hasta: e.target.value })} className={campo} />
      </div>
      {/* Siempre está, apagado sin filtro: si apareciera, correría la lista de abajo. */}
      <Button
        type="button" size="sm" variant="ghost" className="col-span-2 justify-self-start md:col-span-1"
        disabled={!hayFiltro} onClick={() => onChange(SIN_FILTRO_TRANSFERENCIAS)}
      >
        Quitar filtros
      </Button>
    </div>
  )
}
