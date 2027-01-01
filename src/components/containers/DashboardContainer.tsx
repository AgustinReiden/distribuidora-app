/**
 * DashboardContainer
 *
 * Container que carga datos del dashboard bajo demanda usando TanStack Query.
 * Solo carga métricas cuando el usuario navega a esta vista.
 */
import React, { Suspense, useMemo } from 'react'
import { filtrarProductosOperativos } from '../../utils/productosOperativos'
import { Loader2 } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { useMetricasQuery, useClientesOperativosQuery, useAvanceMetasQuery, useProductosQuery, periodoMensual } from '../../hooks/queries'
import { useAuthData } from '../../contexts/AuthDataContext'
import { useSucursal } from '../../contexts/SucursalContext'
import { useNotification } from '../../contexts/NotificationContext'
import { useBackup } from '../../hooks/supabase'
import { lazyWithReload } from '../../utils/lazyWithReload'
import QueryErrorState from '../layout/QueryErrorState'
import { productosParaReponer } from '../../utils/paraReponer'
import { useReposicionQuery } from '../../hooks/queries/useReposicionQuery'
import AvisoCajasSinCerrar from '../rendiciones/AvisoCajasSinCerrar'
import { dejarFiltros } from '../../hooks/useFiltrosRecordados'
import { filtrosDeCajasSinCerrar } from '../../utils/cajasSinCerrar'

const VistaDashboard = lazyWithReload(() => import('../vistas/VistaDashboard'))

function LoadingState() {
  return (
    <div className="flex items-center justify-center py-20">
      <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
    </div>
  )
}

/** El aviso de cajas en el tablero: «Verlas» lleva a Rendiciones con esas cajas filtradas. */
function AvisoCajasDelTablero({ usuarioId }: { usuarioId: string | undefined }) {
  const { currentSucursalId } = useSucursal()
  const navigate = useNavigate()
  return (
    <AvisoCajasSinCerrar
      onVerlas={desde => {
        dejarFiltros('rendiciones', { usuarioId, sucursalId: currentSucursalId }, filtrosDeCajasSinCerrar(desde))
        navigate('/rendiciones')
      }}
    />
  )
}

export default function DashboardContainer(): React.ReactElement {
  const { user, isAdmin, isPreventista, isEncargado, authReady } = useAuthData()
  const notify = useNotification()

  // Determinar si debe filtrar por usuario (el preventista solo ve sus
  // propios datos)
  const usuarioFiltro = isPreventista && !isAdmin ? user?.id : null

  // Estado local para el filtro de periodo y fechas personalizadas
  const [filtroPeriodo, setFiltroPeriodo] = React.useState('mes')
  const [fechaDesde, setFechaDesde] = React.useState<string | null>(null)
  const [fechaHasta, setFechaHasta] = React.useState<string | null>(null)

  // Cargar métricas bajo demanda - ahora usa filtroPeriodo del estado
  const {
    data: metricas,
    isLoading: loadingMetricas,
    isError: errorMetricas,
    refetch: refetchMetricas
  } = useMetricasQuery(filtroPeriodo, usuarioFiltro, fechaDesde, fechaHasta, authReady)
  // La query espera a la sucursal activa (#1061) y, apagada, da isLoading false sin datos:
  // sin esto la vista mostraría un instante su estado vacío en vez del esqueleto.
  const { currentSucursalId } = useSucursal()
  const cargandoMetricas = loadingMetricas || currentSucursalId == null

  // Cargar clientes solo para el contador
  const { data: clientes = [] } = useClientesOperativosQuery()

  // Productos con stock bajo, para la alerta. Mismo criterio que
  // ProductosContainer (`productosParaReponer`): dos umbrales distintos
  // para la misma alerta hubieran confundido más de lo que hubieran ayudado.
  const { data: productos = [] } = useProductosQuery()
  const { data: reposicion } = useReposicionQuery(authReady && (isAdmin || isEncargado))
  const productosStockBajo = useMemo(
    () => productosParaReponer(filtrarProductosOperativos(productos), reposicion),
    [productos, reposicion],
  )

  // Objetivos del mes (migs 159-161). Siempre del mes corriente: las metas son
  // mensuales y NO siguen al chip de período del dashboard. Se pide sin id, así
  // el RPC devuelve los del usuario logueado.
  const { data: avanceMetas } = useAvanceMetasQuery(
    undefined,
    periodoMensual(),
    authReady && (isPreventista || isAdmin),
  )

  // Backup
  const { exportando, descargarJSON } = useBackup()

  // descargarJSON tira cuando el backup no cierra (traerTodoVerificado, #523):
  // sin este catch, VistaDashboard tipaba onDescargarBackup como `() => void`
  // y DashboardToolbar la llamaba sin await, así que el rechazo quedaba sin
  // manejar y el botón "no hacía nada" ante los ojos de quien lo apretó (#524).
  const handleDescargarBackup = async (tipo: string): Promise<void> => {
    try {
      await descargarJSON(tipo)
    } catch (e) {
      notify.error('No se pudo generar el backup: ' + (e as Error).message)
    }
  }

  const handleCambiarPeriodo = (nuevoPeriodo: string, nuevaFechaDesde?: string | null, nuevaFechaHasta?: string | null) => {
    setFiltroPeriodo(nuevoPeriodo)
    if (nuevoPeriodo === 'personalizado') {
      setFechaDesde(nuevaFechaDesde || null)
      setFechaHasta(nuevaFechaHasta || null)
    } else {
      setFechaDesde(null)
      setFechaHasta(null)
    }
  }

  // Si la query falló y no hay nada en caché, el `|| { ceros }` de abajo se vería como
  // "$0 de ventas" (FRT-3): un dato inventado. Con datos en caché y un refetch fallido
  // (`metricas` definido) la vista sigue mostrándolos.
  if (errorMetricas && !metricas) {
    return <QueryErrorState onRetry={() => { void refetchMetricas() }} />
  }

  return (
    <Suspense fallback={<LoadingState />}>
      <VistaDashboard
        metricas={metricas || {
          ventasPeriodo: 0,
          ventasEnCurso: 0,
          pedidosPeriodo: 0,
          pedidosEntregados: 0,
          pedidosEnCurso: 0,
          productosMasVendidos: [],
          clientesMasActivos: [],
          pedidosPorEstado: { pendiente: 0, asignado: 0, entregado: 0 },
          pedidosRechazados: 0,
          tomadosEntregados: 0,
          ventasPorDia: []
        }}
        loading={cargandoMetricas}
        filtroPeriodo={filtroPeriodo}
        onCambiarPeriodo={handleCambiarPeriodo}
        onRefetch={refetchMetricas}
        onDescargarBackup={handleDescargarBackup}
        exportando={exportando}
        isAdmin={isAdmin}
        isPreventista={isPreventista}
        isEncargado={isEncargado}
        totalClientes={clientes.length}
        avanceMetas={avanceMetas}
        avisarSinMetas={isPreventista && !isAdmin}
        productosStockBajo={productosStockBajo}
        avisoCajas={isAdmin || isEncargado ? <AvisoCajasDelTablero usuarioId={user?.id} /> : null}
      />
    </Suspense>
  )
}
