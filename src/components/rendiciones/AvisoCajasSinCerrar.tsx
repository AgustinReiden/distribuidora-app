/**
 * El aviso de que la sucursal lleva cajas sin cerrar, en el tablero y en Rendiciones. Lo monta quien ya
 * sabe que es de la oficina (admin o encargado). Si no se pudo contar, no avisa. Una sucursal que todavía no
 * cierra no hace contar al server.
 */
import React from 'react'
import { AlertTriangle } from 'lucide-react'
import { useCajasSinCerrarQuery } from '../../hooks/queries/useCajasSinCerrarQuery'
import { usePoliticasComercialesQuery } from '../../hooks/queries/usePoliticasComercialesQuery'
import { textoCajasSinCerrar } from '../../utils/cajasSinCerrar'

export default function AvisoCajasSinCerrar(): React.ReactElement | null {
  const { politicas } = usePoliticasComercialesQuery()
  const { data } = useCajasSinCerrarQuery(!!politicas.cierraCajasDesde)
  const texto = textoCajasSinCerrar(data)
  if (!texto) return null
  return (
    <div
      role="status"
      className="flex w-fit max-w-full items-start gap-2.5 bg-amber-50 dark:bg-amber-900/15 border border-amber-200 dark:border-amber-800/40 rounded-lg px-3.5 py-2.5 text-sm"
    >
      <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
      <p className="min-w-0 font-medium text-amber-800 dark:text-amber-300">{texto}</p>
    </div>
  )
}
