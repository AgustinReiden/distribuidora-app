/**
 * El aviso de que la sucursal lleva cajas sin cerrar, en el tablero y en Rendiciones. Lo monta quien ya
 * sabe que es de la oficina (admin o encargado). Si no se pudo contar, no avisa. Una sucursal que todavía no
 * cierra no hace contar al server. «Verlas» le pasa a quien lo monta desde qué día cierra la sucursal.
 */
import React from 'react'
import { AlertTriangle } from 'lucide-react'
import { useCajasSinCerrarQuery } from '../../hooks/queries/useCajasSinCerrarQuery'
import { usePoliticasComercialesQuery } from '../../hooks/queries/usePoliticasComercialesQuery'
import { textoCajasSinCerrar } from '../../utils/cajasSinCerrar'
import { Button } from '../ui/Button'

export default function AvisoCajasSinCerrar({ onVerlas }: {
  onVerlas?: (cierraDesde: string) => void
}): React.ReactElement | null {
  const { politicas } = usePoliticasComercialesQuery()
  const { data } = useCajasSinCerrarQuery(!!politicas.cierraCajasDesde)
  const texto = textoCajasSinCerrar(data)
  if (!texto) return null
  const desde = politicas.cierraCajasDesde
  return (
    <div
      role="status"
      className="flex w-fit max-w-full flex-wrap items-center gap-x-3 gap-y-2 bg-amber-50 dark:bg-amber-900/15 border border-amber-200 dark:border-amber-800/40 rounded-lg px-3.5 py-2.5 text-sm"
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
        <p className="min-w-0 font-medium text-amber-800 dark:text-amber-300">{texto}</p>
      </div>
      {onVerlas && desde && (
        <Button type="button" variant="secondary" size="lg" className="shrink-0" onClick={() => onVerlas(desde)}>
          Verlas
        </Button>
      )}
    </div>
  )
}
