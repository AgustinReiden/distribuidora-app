/**
 * Historial: quién cambió qué, cuándo, y cómo estaba antes. Sólo admin y sólo para mirar.
 * El gate real está en la RPC `historial_cambios` y en la RLS de `audit_logs`.
 */
import { useMemo, useState } from 'react'
import { useHistorialQuery, type FiltrosHistorial } from '../../hooks/queries/useHistorialQuery'
import { useUsuariosQuery } from '../../hooks/queries/useUsuariosQuery'
import { useSucursal } from '../../contexts/SucursalContext'
import { fechaHaceDias, fechaLocalISO } from '../../utils/formatters'
import VistaHistorial from '../vistas/VistaHistorial'

const DIAS_DE_ENTRADA = 30

export default function HistorialContainer() {
  const { sucursales, hasMultipleSucursales } = useSucursal()
  const [filtros, setFiltros] = useState<FiltrosHistorial>(() => ({
    desde: fechaHaceDias(DIAS_DE_ENTRADA),
    hasta: fechaLocalISO(),
    tipo: null,
    usuarioId: null,
    sucursalId: null,
  }))
  const fechasAlReves = filtros.desde > filtros.hasta
  const historial = useHistorialQuery(filtros, !fechasAlReves)
  const { data: usuarios = [] } = useUsuariosQuery()

  const filas = useMemo(() => historial.data?.pages.flat() ?? [], [historial.data])

  // Quien ya no está en la lista de usuarios igual hizo cambios: se lo puede elegir si aparece.
  const personas = useMemo(() => {
    const porId = new Map<string, string>()
    for (const u of usuarios) porId.set(u.id, u.nombre || 'Sin nombre')
    for (const f of filas) if (f.usuario_id && !porId.has(f.usuario_id)) porId.set(f.usuario_id, f.quien || 'Sin nombre')
    return [...porId].map(([id, nombre]) => ({ id, nombre })).sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
  }, [usuarios, filas])

  return (
    <VistaHistorial
      filas={filas}
      filtros={filtros}
      // Borrar una fecha vuelve a la de entrada: sin fecha no se sabe qué se está mirando.
      onFiltros={cambio => setFiltros(f => ({
        ...f,
        ...cambio,
        ...(cambio.desde === '' ? { desde: fechaHaceDias(DIAS_DE_ENTRADA) } : {}),
        ...(cambio.hasta === '' ? { hasta: fechaLocalISO() } : {}),
      }))}
      personas={personas}
      sucursales={hasMultipleSucursales ? sucursales.map(s => ({ id: s.id, nombre: s.nombre })) : []}
      fechasAlReves={fechasAlReves}
      cargando={historial.isLoading}
      error={historial.isError}
      onReintentar={() => { void (filas.length ? historial.fetchNextPage() : historial.refetch()) }}
      hayMas={historial.hasNextPage}
      cargandoMas={historial.isFetchingNextPage}
      onVerMas={() => { void historial.fetchNextPage() }}
    />
  )
}
