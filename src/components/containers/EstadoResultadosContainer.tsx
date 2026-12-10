import React, { Suspense, useCallback, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import { useEstadoResultadosQuery } from '../../hooks/queries'
import { useSucursal } from '../../contexts/SucursalContext'
import { useDiaArgentino } from '../../hooks/useDiaArgentino'
import { escribirSucursal, leerSucursal } from '../../utils/paramsReporte'
import { mesesParaElegir, primerDiaDelMes } from '../../utils/estadoResultados'
import { lazyWithReload } from '../../utils/lazyWithReload'

const VistaEstadoResultados = lazyWithReload(() => import('../vistas/VistaEstadoResultados'))

const PARAM_MES = 'mes'

/**
 * #1269: el estado de resultados de un mes, de una sucursal o de la Red, contra el mes anterior.
 * La sucursal y el mes viven en la URL (`suc`, `mes`), como en Reportes Gerenciales: el link se
 * comparte y el reload los conserva. Arranca en la sucursal activa y en el mes en curso.
 */
export default function EstadoResultadosContainer(): React.ReactElement {
  const hoy = useDiaArgentino()
  const meses = useMemo(() => mesesParaElegir(hoy), [hoy])
  const [searchParams, setSearchParams] = useSearchParams()

  const mesUrl = searchParams.get(PARAM_MES)
  const mes = mesUrl && /^\d{4}-\d{2}/.test(mesUrl) && primerDiaDelMes(mesUrl) <= primerDiaDelMes(hoy)
    ? primerDiaDelMes(mesUrl)
    : meses[0]

  const { sucursales, hasMultipleSucursales, currentSucursalId } = useSucursal()
  const opcionesSucursal = useMemo(() => {
    const list = sucursales.map(s => ({ id: s.id as number | null, nombre: s.nombre }))
    return hasMultipleSucursales ? [{ id: null, nombre: 'Red (consolidado)' }, ...list] : list
  }, [sucursales, hasMultipleSucursales])

  // La URL manda (`suc=red` es la Red); una sucursal ajena cae al default. Sin URL, la activa.
  const sucursalUrl = leerSucursal(searchParams)
  const sucursalValida = sucursalUrl != null && !sucursales.some(s => s.id === sucursalUrl) ? undefined : sucursalUrl
  const [sucursalElegida, setSucursalElegida] = useState<number | null | undefined>(undefined)
  const sucursalActiva = sucursales.find(s => s.id === currentSucursalId)
  const sucursalPorDefecto: number | undefined = sucursalActiva
    ? sucursalActiva.id
    : (!hasMultipleSucursales && sucursales.length > 0 ? sucursales[0].id : undefined)
  const sucursalSel = sucursalValida !== undefined ? sucursalValida
    : (sucursalElegida !== undefined ? sucursalElegida : sucursalPorDefecto)

  const onSucursal = useCallback((id: number | null): void => {
    setSucursalElegida(id)
    setSearchParams(escribirSucursal(searchParams, id), { replace: true })
  }, [searchParams, setSearchParams])

  const onMes = useCallback((m: string): void => {
    const next = new URLSearchParams(searchParams)
    next.set(PARAM_MES, m.slice(0, 7))
    setSearchParams(next, { replace: true })
  }, [searchParams, setSearchParams])

  const ready = sucursalSel !== undefined
  const { data, isLoading, error } = useEstadoResultadosQuery(sucursalSel ?? null, mes, ready)

  return (
    <Suspense fallback={<div className="flex justify-center py-12"><Loader2 className="w-6 h-6 animate-spin text-stone-400" /></div>}>
      <VistaEstadoResultados
        datos={data}
        cargando={!ready || isLoading}
        error={error instanceof Error ? error.message : (error ? 'No se pudo cargar el estado de resultados' : null)}
        mes={mes}
        meses={meses}
        onMes={onMes}
        sucursalId={sucursalSel ?? null}
        opcionesSucursal={opcionesSucursal}
        onSucursal={onSucursal}
      />
    </Suspense>
  )
}
