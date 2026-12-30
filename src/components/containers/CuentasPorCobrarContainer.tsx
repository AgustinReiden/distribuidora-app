/**
 * «Cuentas por Cobrar» como pantalla propia, para el admin y el encargado: el mismo reporte de la solapa de
 * Reportes, que es sólo del admin. El rol lo valida también la RPC (`reporte_cuentas_por_cobrar`).
 */
import React, { Suspense, useEffect, useState } from 'react'
import { useClienteQuery } from '../../hooks/queries'
import { useReportesFinancieros } from '../../hooks/supabase/useReportesFinancieros'
import { useSucursal } from '../../contexts/SucursalContext'
import type { ReporteCuentaPorCobrar } from '../../types'
import { formatPrecio } from '../../utils/formatters'
import { lazyWithReload } from '../../utils/lazyWithReload'
import { ReporteCuentasPorCobrar } from '../vistas/reportes/ReporteCuentasPorCobrar'
import { CriterioCuentasPorCobrar } from '../vistas/reportes/CriterioCuentasPorCobrar'

const ModalFichaCliente = lazyWithReload(() => import('../modals/ModalFichaCliente'))

/** Lo de una sucursal: al cambiar de sucursal se monta de nuevo y no queda a la vista lo de la anterior (#1052). */
function CuentasDeLaSucursal(): React.ReactElement {
  const { loading, errorCuentas, generarReporteCuentasPorCobrar } = useReportesFinancieros()
  const [reporte, setReporte] = useState<ReporteCuentaPorCobrar[]>([])
  const [pedido, setPedido] = useState(false)
  const [clienteFichaId, setClienteFichaId] = useState<string | null>(null)
  // Por id contra la base: la lista de clientes no trae los inactivos, y uno inactivo puede deber.
  const { data: clienteFicha } = useClienteQuery(clienteFichaId ?? '')

  const cargar = async (): Promise<void> => {
    setReporte(await generarReporteCuentasPorCobrar())
  }
  useEffect(() => {
    // La carga del montaje: `generar…` cambia de identidad en cada render.
    void cargar().finally(() => setPedido(true))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold text-gray-800 dark:text-white">Cuentas por Cobrar</h1>
      <div>
        <CriterioCuentasPorCobrar />
        <ReporteCuentasPorCobrar
          reporte={reporte}
          loading={loading || !pedido}
          error={errorCuentas}
          onReintentar={() => { void cargar() }}
          formatPrecio={formatPrecio}
          onVerCliente={cliente => setClienteFichaId(String(cliente.id))}
        />
      </div>
      {clienteFichaId && (
        <Suspense fallback={null}>
          <ModalFichaCliente cliente={clienteFicha ?? null} onClose={() => setClienteFichaId(null)} />
        </Suspense>
      )}
    </div>
  )
}

export default function CuentasPorCobrarContainer(): React.ReactElement {
  const { currentSucursalId } = useSucursal()
  return <CuentasDeLaSucursal key={currentSucursalId ?? 'sin-sucursal'} />
}
