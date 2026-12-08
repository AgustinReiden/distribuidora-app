/**
 * Reportes financieros: cuentas por cobrar y rentabilidad.
 *
 * Los dos son wrappers finos sobre RPCs (mig 208): la agregación la hace la
 * base y acá sólo se desempaqueta el JSON. Antes este archivo bajaba miles de
 * filas para sumarlas en el navegador, que era a la vez incorrecto —PostgREST
 * cortaba en 1.000 sin avisar— y caro.
 */
import { useState } from 'react'
import { supabase, notifyError } from './base'
import { traerTodo } from '../../utils/paginacion'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { useSucursal } from '../../contexts/SucursalContext'
import type {
  ReporteCuentaPorCobrar,
  ReporteRentabilidad,
  UseReportesFinancierosReturn,
} from '../../types'

const AVISO_SIN_SUCURSAL = 'No hay una sucursal activa seleccionada.'

/**
 * #1769: la RPC da lo cancelado (`monto_pagado`); para decir la plata que entró hace falta el
 * `pagos.redondeo` de las boletas que todavía deben. Son pocas (el redondeo salda la boleta:
 * sólo queda saldo si después subió su total). Si no se puede leer, el reporte falla.
 */
async function conRedondeo(filas: ReporteCuentaPorCobrar[], sucursalId: number): Promise<ReporteCuentaPorCobrar[]> {
  if (filas.length === 0) return filas
  const pagos = await traerTodo<{ cliente_id: number; redondeo: number }>(
    () => supabase
      .from('pagos')
      .select('cliente_id, redondeo, pedido:pedidos!inner(estado, estado_pago)')
      .eq('sucursal_id', sucursalId)
      .neq('redondeo', 0)
      .neq('pedido.estado', 'cancelado')
      .neq('pedido.estado_pago', 'pagado')
      .order('id'),
    { etiqueta: 'el redondeo de los cobros' },
  )
  const porCliente = new Map<string, number>()
  for (const p of pagos) {
    const id = String(p.cliente_id)
    porCliente.set(id, Math.round(((porCliente.get(id) ?? 0) + Number(p.redondeo)) * 100) / 100)
  }
  return filas.map((f) => {
    const redondeo = porCliente.get(String(f.cliente.id))
    return redondeo ? { ...f, totalRedondeo: redondeo } : f
  })
}

export function useReportesFinancieros(): UseReportesFinancierosReturn {
  const [loading, setLoading] = useState<boolean>(false)
  // REP-A (#1544): un error del RPC no es "sin datos". Antes se avisaba con un toast y se
  // devolvía vacío, y la solapa decía «No hay cuentas pendientes de cobro» o mostraba $0.
  // La vista usa estos flags para pintar el error con «Reintentar» en vez del vacío.
  const [errorCuentas, setErrorCuentas] = useState<boolean>(false)
  const [errorRentabilidad, setErrorRentabilidad] = useState<boolean>(false)
  // Los reportes muestran SÓLO la sucursal activa, como el resto de la app
  // (#1052). `p_sucursal_id: null` en estos RPC significa "toda la red", así que
  // sin sucursal resuelta no se llama: se avisa, no se cae a la red en silencio.
  const { currentSucursalId } = useSucursal()

  /**
   * Cuentas por cobrar. La agregación la hace la BASE (mig 208): devuelve una
   * fila por cliente CON saldo —111 hoy— en vez de bajar los 720 clientes y
   * todos sus pedidos impagos para sumarlos acá.
   *
   * El saldo se deriva pedido por pedido (`total - monto_pagado`) y por
   * construcción es la suma de sus tramos de aging. El RPC devuelve además el
   * `saldo_cuenta` que mantiene el trigger y un bloque `consistencia`: si algún
   * día los dos dejan de coincidir, el reporte lo dice en vez de que dos
   * pantallas muestren números distintos y nadie sepa cuál creer.
   */
  const generarReporteCuentasPorCobrar = async (): Promise<ReporteCuentaPorCobrar[]> => {
    if (currentSucursalId == null) {
      notifyError(AVISO_SIN_SUCURSAL)
      return []
    }
    setLoading(true)
    setErrorCuentas(false)
    try {
      const { data, error } = await supabase.rpc('reporte_cuentas_por_cobrar', {
        p_sucursal_id: currentSucursalId,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar el reporte de cuentas por cobrar. Revisá tu conexión e intentá de nuevo.')

      const res = data as {
        clientes?: unknown[]
        consistencia?: { clientes_con_desvio?: unknown[] }
      } | null

      const desvios = res?.consistencia?.clientes_con_desvio ?? []
      if (desvios.length > 0) {
        // No se rompe el reporte por esto —los números siguen siendo los
        // derivados de los pedidos— pero tiene que verse.
        notifyError(
          `Atención: ${desvios.length} cliente(s) tienen el saldo denormalizado ` +
          `distinto del calculado. El reporte usa el calculado.`
        )
      }

      return await conRedondeo((res?.clientes ?? []) as ReporteCuentaPorCobrar[], currentSucursalId)
    } catch (error) {
      setErrorCuentas(true)
      notifyError('Error al generar reporte: ' + (error as Error).message)
      return []
    } finally {
      setLoading(false)
    }
  }

  /**
   * Rentabilidad por producto, también agregada en la base (mig 208). Antes
   * bajaba los pedidos del período con sus items y sus productos embebidos, que
   * era el payload más pesado de todos los reportes.
   *
   * La cascada de costo y el ingreso real fiscal viven ahora en SQL, con la
   * misma definición que `reporte_gerencial` (migs 130 y 123).
   */
  const generarReporteRentabilidad = async (
    fechaDesde: string | null = null,
    fechaHasta: string | null = null,
    combos: 'incluir' | 'excluir' | 'solo' = 'incluir'
  ): Promise<ReporteRentabilidad> => {
    if (currentSucursalId == null) {
      notifyError(AVISO_SIN_SUCURSAL)
      return { productos: [], totales: {} as ReporteRentabilidad['totales'] }
    }
    setLoading(true)
    setErrorRentabilidad(false)
    try {
      const { data, error } = await supabase.rpc('reporte_rentabilidad', {
        p_desde: fechaDesde,
        p_hasta: fechaHasta,
        p_sucursal_id: currentSucursalId,
        p_combos: combos,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar el reporte de rentabilidad. Revisá tu conexión e intentá de nuevo.')
      const res = data as ReporteRentabilidad | null
      return {
        productos: res?.productos ?? [],
        totales: res?.totales ?? ({} as ReporteRentabilidad['totales']),
      }
    } catch (error) {
      setErrorRentabilidad(true)
      notifyError('Error al generar reporte: ' + (error as Error).message)
      return { productos: [], totales: {} as ReporteRentabilidad['totales'] }
    } finally {
      setLoading(false)
    }
  }

  return {
    loading,
    errorCuentas,
    errorRentabilidad,
    generarReporteCuentasPorCobrar,
    generarReporteRentabilidad
  }
}
