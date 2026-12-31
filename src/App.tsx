import { useEffect, Suspense, ReactElement, useCallback, useMemo } from 'react'
import { BrowserRouter, useLocation, Navigate, Route, Routes } from 'react-router-dom'
import { Loader2 } from 'lucide-react'
import {
  AuthProvider,
  setErrorNotifier,
  useAuth,
  useProductos
} from './hooks/supabase'
// Directo, no por el índice `./hooks/queries`: importar el índice desde el chunk
// de entrada metía todas las queries (Compras con su reducer, etc.) en la carga inicial.
import { useInvalidateMetricas } from './hooks/queries/useMetricasQuery'
import { useCrearPedidoMutation } from './hooks/queries/usePedidosQuery'
import { lazyWithReload } from './utils/lazyWithReload'
import { destinoDeRuta, type FlagsRutas, type RutaGuardada } from './lib/guardasRutas'
import { ThemeProvider } from './contexts/ThemeContext'
import { NotificationProvider, useNotification } from './contexts/NotificationContext'
import { AuthDataProvider, type AuthDataContextValue } from './contexts/AuthDataContext'
import { SucursalProvider, useSucursal } from './contexts/SucursalContext'
import type { PerfilDB } from './types'
import { identificarSesion } from './lib/sentry'
import { useInformarColaDelTelefono } from './hooks/useInformarColaDelTelefono'
import { useOfflineSync, type UseOfflineSyncReturn } from './hooks/useOfflineSync'
import { useEnvioReparto } from './hooks/useReparto'
import { faltaMandar } from './lib/envioReparto'
import { useRealtimeInvalidation } from './hooks/useRealtimeInvalidation'
import { useSyncManager, type SyncDependencies } from './hooks/useSyncManager'
import { trackFirstAuthenticatedRender } from './utils/authPerformance'
import LoginScreen from './components/auth/LoginScreen'
import SinSucursalScreen from './components/SinSucursalScreen'
import EsperaSucursalScreen from './components/EsperaSucursalScreen'
import { getOperationCounts } from './lib/offlineDb'
import ErrorBoundary from './components/ErrorBoundary'
import TopNavigation from './components/layout/TopNavigation'
import OfflineIndicator from './components/layout/OfflineIndicator'
import AvisoColaOtraSucursal from './components/layout/AvisoColaOtraSucursal'
import SyncStatusBanner from './components/SyncStatusBanner'
import BannerActualizacion from './components/BannerActualizacion'
import SkipLinks from './components/a11y/SkipLinks'

// lazyWithReload: si un chunk quedó obsoleto tras un deploy (PWA con SW que
// tomó control a mitad de sesión), recarga una vez en vez de colgar el Suspense.
// Las pantallas de todos los días también van lazy: importadas de entrada, el
// chunk inicial cargaba y compilaba ~350 KB de containers (Pedidos, Compras y
// su reducer, Configuración…) antes de pintar nada. Para que sigan andando sin
// señal, apenas hay sesión se precargan cuando el navegador está libre
// (ver `precargarPantallasDiarias` más abajo): el chunk queda en memoria y en el
// precache del SW antes de que el preventista salga a la calle.
const cargarPantallasDiarias = {
  Clientes: () => import('./components/containers/ClientesContainer'),
  Compras: () => import('./components/containers/ComprasContainer'),
  Vencimientos: () => import('./components/containers/VencimientosContainer'),
  Dashboard: () => import('./components/containers/DashboardContainer'),
  Pedidos: () => import('./components/containers/PedidosContainer'),
  Productos: () => import('./components/containers/ProductosContainer'),
  Proveedores: () => import('./components/containers/ProveedoresContainer'),
  RevisionHorarios: () => import('./components/containers/RevisionHorariosContainer'),
  Usuarios: () => import('./components/containers/UsuariosContainer'),
  Configuracion: () => import('./components/containers/ConfiguracionContainer'),
}
const ElegirClaveScreen = lazyWithReload(() => import('./components/auth/ElegirClaveScreen'))
const ClientesContainer = lazyWithReload(cargarPantallasDiarias.Clientes)
const ComprasContainer = lazyWithReload(cargarPantallasDiarias.Compras)
const VencimientosContainer = lazyWithReload(cargarPantallasDiarias.Vencimientos)
const DashboardContainer = lazyWithReload(cargarPantallasDiarias.Dashboard)
const PedidosContainer = lazyWithReload(cargarPantallasDiarias.Pedidos)
const ProductosContainer = lazyWithReload(cargarPantallasDiarias.Productos)
const ProveedoresContainer = lazyWithReload(cargarPantallasDiarias.Proveedores)
const RevisionHorariosContainer = lazyWithReload(cargarPantallasDiarias.RevisionHorarios)
const UsuariosContainer = lazyWithReload(cargarPantallasDiarias.Usuarios)
const ConfiguracionContainer = lazyWithReload(cargarPantallasDiarias.Configuracion)

/**
 * Baja en segundo plano los chunks de las pantallas de todos los días, cuando el
 * navegador está libre. Un fallo no importa: al entrar a la pantalla,
 * `lazyWithReload` lo vuelve a intentar con su recarga de chunk obsoleto.
 */
function precargarPantallasDiarias(): () => void {
  const precargar = () => {
    for (const cargar of Object.values(cargarPantallasDiarias)) {
      cargar().catch(() => {})
    }
  }
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(precargar, { timeout: 4000 })
    return () => window.cancelIdleCallback(id)
  }
  const id = window.setTimeout(precargar, 1500)
  return () => window.clearTimeout(id)
}

const GastosContainer = lazyWithReload(() => import('./components/containers/GastosContainer'))
const VehiculosContainer = lazyWithReload(() => import('./components/containers/VehiculosContainer'))
const PersonalContainer = lazyWithReload(() => import('./components/containers/PersonalContainer'))
const VistaRendiciones = lazyWithReload(() => import('./components/vistas/VistaRendiciones'))
const VistaMisEntregas = lazyWithReload(() => import('./components/vistas/VistaMisEntregas'))
const HoyContainer = lazyWithReload(() => import('./components/containers/HoyContainer'))
const PedidosDepositoContainer = lazyWithReload(() => import('./components/containers/PedidosDepositoContainer'))
const VistaSalvedades = lazyWithReload(() => import('./components/vistas/VistaSalvedades'))
const VistaGeolocalizacion = lazyWithReload(() => import('./components/vistas/VistaGeolocalizacion'))
const AnalyticsContainer = lazyWithReload(() => import('./components/containers/AnalyticsContainer'))
const CuentasPorCobrarContainer = lazyWithReload(() => import('./components/containers/CuentasPorCobrarContainer'))
const ReportesContainer = lazyWithReload(() => import('./components/containers/ReportesContainer'))
const ComisionesContainer = lazyWithReload(() => import('./components/containers/ComisionesContainer'))
const MetasContainer = lazyWithReload(() => import('./components/containers/MetasContainer'))
const ReportesGerencialesContainer = lazyWithReload(() => import('./components/containers/ReportesGerencialesContainer'))
const EstadoResultadosContainer = lazyWithReload(() => import('./components/containers/EstadoResultadosContainer'))
const RecorridosContainer = lazyWithReload(() => import('./components/containers/RecorridosContainer'))
const RecorridoPreventistaContainer = lazyWithReload(() => import('./components/containers/RecorridoPreventistaContainer'))
const MovimientosContainer = lazyWithReload(() => import('./components/containers/MovimientosContainer'))
const PromocionesContainer = lazyWithReload(() => import('./components/containers/PromocionesContainer'))
const HistorialContainer = lazyWithReload(() => import('./components/containers/HistorialContainer'))
const VistaBotTelegramContainer = lazyWithReload(() => import('./components/containers/VistaBotTelegramContainer'))

function LoadingVista(): ReactElement {
  return (
    <div className="flex items-center justify-center py-20">
      <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
    </div>
  )
}

type PendingSyncRuntimeProps = Pick<
  UseOfflineSyncReturn,
  'isOnline' | 'pedidosPendientes' | 'sincronizando' | 'sincronizarPedidos'
>

// Exportado para el test que pasa por este mapeo (#1273).
export function PendingSyncRuntime({
  isOnline,
  pedidosPendientes,
  sincronizando,
  sincronizarPedidos
}: PendingSyncRuntimeProps): ReactElement {
  const notify = useNotification()
  const { productos } = useProductos()
  const invalidateMetricas = useInvalidateMetricas()
  // Antes esto era `usePedidos()`, cuyo `useEffect` de montaje traia TODOS los
  // pedidos (4.800+) con sus items y el producto entero embebido en cada linea,
  // sin `limit` ni filtro — para quedarse solo con `crearPedido`. Y `crearPedido`
  // repetia ese fetch despues de cada alta. Sobre el 3G de un preventista en
  // ruta son varios MB antes de poder hacer nada, justo en el escenario donde la
  // red es peor. Ahora se usa la mutation de TanStack Query, que solo invalida.
  const crearPedidoMut = useCrearPedidoMutation()

  const refetchMetricas = useCallback(async () => {
    invalidateMetricas()
  }, [invalidateMetricas])

  // El replay le pasa el objeto que define `CrearPedidoFunction`; la mutation
  // toma exactamente esa forma, asi que el adaptador es solo el `mutateAsync`.
  const crearPedido = useCallback(
    (input: Parameters<SyncDependencies['crearPedido']>[0]) =>
      crearPedidoMut.mutateAsync(input as Parameters<typeof crearPedidoMut.mutateAsync>[0]),
    [crearPedidoMut],
  )

  const { handleSincronizar } = useSyncManager({
    isOnline,
    pedidosPendientes,
    sincronizando,
    productos,
    sincronizarPedidos,
    crearPedido: crearPedido as SyncDependencies['crearPedido'],
    refetchMetricas,
    notify: notify as SyncDependencies['notify']
  })

  return (
    <OfflineIndicator
      isOnline={isOnline}
      pedidosPendientes={pedidosPendientes.map(pedido => ({
        offlineId: pedido.offlineId,
        clienteId: String(pedido.clienteId),
        clienteNombre: pedido.clienteNombre,
        items: pedido.items.map(item => ({
          producto_id: item.productoId,
          cantidad: item.cantidad
        })),
        total: pedido.total,
        // Sin esto el panel nunca ve el 'VB' y muestra $0 (#1273): se encola con
        // total 0 y lo precia el servidor a costo al sincronizar.
        tipoFactura: pedido.tipoFactura,
        creadoOffline: pedido.creadoOffline,
        ultimoError: pedido.ultimoError
      }))}
      sincronizando={sincronizando}
      onSincronizar={handleSincronizar}
    />
  )
}

function MainApp(): ReactElement {
  const { user, perfil, logout, authReady } = useAuth()
  const globalRol = perfil?.rol ?? null

  return (
    <SucursalProvider userId={user?.id ?? null} globalRol={globalRol}>
      <MainAppInner
        user={user}
        perfil={perfil}
        logout={logout}
        authReady={authReady}
      />
    </SucursalProvider>
  )
}

function MainAppInner({ user, perfil, logout, authReady }: {
  user: { id: string; email?: string } | null
  perfil: PerfilDB | null
  logout: () => Promise<void>
  authReady: boolean
}): ReactElement {
  const notify = useNotification()
  const location = useLocation()
  const offlineSync = useOfflineSync()
  // Lo que el chofer terminó sin señal sale desde cualquier pantalla, no sólo desde la ruta.
  const reparto = useEnvioReparto(user?.id)
  const {
    currentSucursalId,
    currentSucursalNombre,
    currentSucursalRol,
    currentSucursalRolesExtra,
    loading: sucursalLoading,
    sinRespuesta: sucursalSinRespuesta,
    reintentar: reintentarSucursal,
  } = useSucursal()
  const {
    isOnline,
    pedidosPendientes,
    sincronizando,
    refreshPendingOperations,
    sincronizarPedidos
  } = offlineSync

  useInformarColaDelTelefono({ userId: user?.id ?? null, isOnline })

  const hasPendingSync = pedidosPendientes.length > 0

  useEffect(() => {
    setErrorNotifier((message: string) => notify.error(message))
  }, [notify])

  useEffect(() => {
    const handler = (event: Event): void => {
      const detail = (event as CustomEvent<{ type?: string; error?: string }>).detail
      const tipo = detail?.type === 'merma' ? 'merma' : detail?.type === 'pedido' ? 'pedido' : 'dato'
      notify.error(`No se pudo guardar ${tipo} offline: ${detail?.error ?? 'error de almacenamiento'}`, { persist: true })
    }
    window.addEventListener('offline-storage-error', handler)
    return () => window.removeEventListener('offline-storage-error', handler)
  }, [notify])

  useEffect(() => {
    if (user && perfil) {
      trackFirstAuthenticatedRender(location.pathname || '/')
    }
  }, [location, perfil, user])

  const haySesion = Boolean(user && perfil)
  useEffect(() => {
    if (haySesion) return precargarPantallasDiarias()
  }, [haySesion])

  useRealtimeInvalidation({ enabled: isOnline })

  const handleLogout = useCallback(async (): Promise<void> => {
    // La cola de IndexedDB no se borra al cerrar sesión: es del teléfono, y un
    // pedido encolado es plata. Lo que sí pasa es que deja de verse y de
    // replayarse hasta que ese mismo usuario vuelva a entrar (ver
    // getPendingOperations), así que hay que decirlo — si no, el preventista se
    // va creyendo que perdió los pedidos que cargó sin señal.
    if (hasPendingSync) {
      const cuantos = pedidosPendientes.length
      notify.warning(
        `Quedan ${cuantos} operación(es) sin sincronizar en este dispositivo. Se guardan y se van a sincronizar cuando vuelvas a entrar con este mismo usuario.`,
        { persist: true }
      )
    }
    const noEntraron = reparto.cola.filter(x => x.tipo === 'parada' && x.estado === 'rechazada').length
    const sinMandar = reparto.cola.filter(faltaMandar).length - noEntraron
    if (sinMandar > 0) {
      const soloCorreccion = !reparto.cola.some(x => x.tipo === 'parada' && x.estado === 'pendiente')
      notify.warning(
        sinMandar === 1
          ? `Queda 1 ${soloCorreccion ? 'corrección' : 'parada'} del reparto sin mandar. Se guarda en este teléfono y sale sola cuando vuelvas a entrar con este mismo usuario.`
          : `Quedan ${sinMandar} cosas del reparto sin mandar. Se guardan en este teléfono y salen solas cuando vuelvas a entrar con este mismo usuario.`,
        { persist: true }
      )
    }
    if (noEntraron > 0) {
      notify.warning(
        `${noEntraron === 1 ? '1 parada del reparto no entró' : `${noEntraron} paradas del reparto no entraron`}: avisá a la oficina. En este teléfono ${noEntraron === 1 ? 'queda guardada' : 'quedan guardadas'}.`,
        { persist: true }
      )
    }
    // Los rechazados van aparte: no están en `pedidosPendientes`, y el aviso de arriba les
    // prometería que se mandan solos. Sin esperar: contar la cola no puede demorar la salida.
    if (user) {
      void getOperationCounts(user.id, currentSucursalId).then(({ failed }) => {
        if (failed === 0) return
        notify.warning(
          failed === 1
            ? 'Queda 1 pedido rechazado en este teléfono. No se manda solo: cuando vuelvas a entrar, revisalo.'
            : `Quedan ${failed} pedidos rechazados en este teléfono. No se mandan solos: cuando vuelvas a entrar, revisalos.`,
          { persist: true }
        )
      }).catch(err => {
        console.error('No se pudieron contar los pedidos rechazados:', err)
      })
    }

    try {
      await logout()
    } catch (err) {
      console.error('Error during logout:', err)
    }
  }, [currentSucursalId, hasPendingSync, logout, notify, pedidosPendientes.length, reparto.cola, user])

  // Use sucursal-resolved role for permissions
  const effectiveRol = currentSucursalRol ?? perfil?.rol
  const userId = user?.id ?? null
  useEffect(() => {
    identificarSesion(userId ? { id: userId, rol: effectiveRol ?? null, sucursalId: currentSucursalId } : null)
  }, [userId, effectiveRol, currentSucursalId])
  // Al salir se desmonta la app: sin esto los errores del login quedarían a nombre del anterior.
  useEffect(() => () => identificarSesion(null), [])

  const isAdmin = effectiveRol === 'admin'
  const isPreventista = effectiveRol === 'preventista'
  // Los roles extra (mig 155) SUMAN capacidades al rol primario, no lo
  // reemplazan: el preventista de Taco Pozo acompaña al camión, así que es
  // preventista Y transportista a la vez. El rol primario sigue siendo el que
  // mandan los permisos sensibles (ver src/lib/permisos.ts).
  const isTransportista = effectiveRol === 'transportista'
    || currentSucursalRolesExtra.includes('transportista')
  const isEncargado = effectiveRol === 'encargado'
  // Sin rama por roles extra, a diferencia de isTransportista: `deposito` no
  // se otorga como capacidad extra (mig 155, CHECK de perfil_roles).
  const isDeposito = effectiveRol === 'deposito'
  const isAdminOrEncargado = isAdmin || isEncargado
  const rolesEfectivos = useMemo(
    () => (effectiveRol ? [effectiveRol, ...currentSucursalRolesExtra] : [...currentSucursalRolesExtra]),
    [effectiveRol, currentSucursalRolesExtra],
  )

  const defaultRoute = '/pedidos'

  const authDataValue = useMemo<AuthDataContextValue>(() => ({
    user,
    perfil,
    authReady,
    isAdmin,
    isPreventista,
    isTransportista,
    isEncargado,
    isDeposito,
    isAdminOrEncargado,
    rolesEfectivos,
    isOnline,
    logout: handleLogout,
    currentSucursalId,
    currentSucursalNombre,
  }), [user, perfil, authReady, isAdmin, isPreventista, isTransportista, isEncargado, isDeposito, isAdminOrEncargado, rolesEfectivos, isOnline, handleLogout, currentSucursalId, currentSucursalNombre])

  // Las guardas de rol de las rutas viven en src/lib/guardasRutas.ts (#863), no
  // acá: cada <Route> guardado de abajo toma su elemento por `guardar`. Pasar
  // `null` es para la ruta que no monta nada porque, si la guarda deja pasar,
  // redirige (/condiciones-mayoristas).
  // Va DESPUÉS del useMemo de authDataValue: armado antes, el React Compiler
  // da `isTransportista` por mutable (entra en este objeto) y deja de
  // preservar esa memoización (react-hooks/preserve-manual-memoization).
  const flagsRutas: FlagsRutas = { isAdmin, isPreventista, isEncargado, isDeposito, isTransportista }
  const guardar = (ruta: RutaGuardada, elemento: ReactElement | null): ReactElement | null => {
    const destino = destinoDeRuta(ruta, flagsRutas)
    return destino === null ? elemento : <Navigate to={destino} replace />
  }

  const handleRetrySync = useCallback(async () => {
    await refreshPendingOperations()
  }, [refreshPendingOperations])

  // Sin sucursal activa no se monta nada (después de todos los hooks). Dos casos distintos:
  // el servidor contestó que no tiene ninguna (C6: antes se la suponía en la sucursal 1), o
  // todavía no se sabe. Montar igual en el segundo pedía cada lista dos veces.
  // La condición es la sucursal y no `sucursalLoading`: un cambio de rol con la app abierta
  // vuelve a cargar las sucursales, y desmontar la pantalla perdería lo que se está tipeando.
  if (currentSucursalId == null) {
    return !sucursalLoading && !sucursalSinRespuesta
      ? <SinSucursalScreen onLogout={handleLogout} />
      : <EsperaSucursalScreen sinRespuesta={sucursalSinRespuesta} onReintentar={reintentarSucursal} onLogout={handleLogout} />
  }

  return (
    <AuthDataProvider value={authDataValue}>
      <div className="min-h-screen bg-gray-100 dark:bg-gray-900 transition-colors">
        <SkipLinks />
        <TopNavigation perfil={perfil} onLogout={handleLogout} />

        {/* El padding-top es el alto del header fijo (`--header-h`, index.css)
            mas 1rem de aire: sin ese rem el contenido queda pegado al header.
            El mapa de la ruta activa descuenta esta misma suma.
            El padding-bottom es el alto de la barra inferior del celular
            (`--bottom-nav-h`, 0px sin barra) mas el 1.5rem de siempre. No
            `--bottom-inset`: en la ruta activa vale 10rem (lo pone su barra
            de parada) y ahi el <main> no tiene que crecer. */}
        <main id="main-content" className="pt-[calc(var(--header-h)+1rem)] pb-[calc(var(--bottom-nav-h)+1.5rem)] px-4" role="main">
          <div className="max-w-7xl mx-auto">
            <Suspense fallback={<LoadingVista />}>
              <Routes>
                <Route path="/" element={<Navigate to={defaultRoute} replace />} />

                <Route
                  path="/dashboard"
                  element={guardar('/dashboard', <DashboardContainer />)}
                />

                {/* "Hoy" del preventista (WP-48, #773). Sólo el preventista:
                    es el rol primario que lo ve en el menú (TopNavigation).
                    No cambia el aterrizaje, que sigue siendo /pedidos. */}
                <Route
                  path="/hoy"
                  element={guardar('/hoy', <HoyContainer />)}
                />

                <Route
                  path="/mis-entregas"
                  element={guardar('/mis-entregas', <VistaMisEntregas />)}
                />

                {/* Depósito ve las hojas de ruta sin plata (#782), no la lista de
                    pedidos: ésa trae montos y la RLS igual se la devuelve vacía.
                    Por `perfil.rol` y no por `isDeposito` (rol de la sucursal):
                    es el mismo rol que mira la RPC, como todas las policies que
                    nombran a depósito. Si no, un rol por sucursal distinto del
                    principal vería esta pantalla con "No autorizado". */}
                <Route path="/pedidos" element={perfil?.rol === 'deposito' ? <PedidosDepositoContainer /> : <PedidosContainer />} />
                <Route
                  path="/clientes"
                  element={guardar('/clientes', <ClientesContainer />)}
                />
                <Route path="/productos" element={<ProductosContainer />} />

                <Route
                  path="/reportes"
                  element={guardar('/reportes', <ReportesContainer />)}
                />

                <Route
                  path="/usuarios"
                  element={guardar('/usuarios', <UsuariosContainer />)}
                />

                <Route
                  path="/configuracion"
                  element={guardar('/configuracion', <ConfiguracionContainer />)}
                />

                <Route
                  path="/historial"
                  element={guardar('/historial', <HistorialContainer />)}
                />

                <Route
                  path="/recorridos"
                  element={guardar('/recorridos', <RecorridosContainer />)}
                />

                <Route
                  path="/recorrido-preventista"
                  element={guardar('/recorrido-preventista', <RecorridoPreventistaContainer />)}
                />

                <Route
                  path="/compras"
                  element={guardar('/compras', <ComprasContainer />)}
                />

                <Route
                  path="/proveedores"
                  element={guardar('/proveedores', <ProveedoresContainer />)}
                />

                <Route
                  path="/gastos"
                  element={guardar('/gastos', <GastosContainer />)}
                />

                <Route
                  path="/vehiculos"
                  element={guardar('/vehiculos', <VehiculosContainer />)}
                />

                <Route
                  path="/personal"
                  element={guardar('/personal', <PersonalContainer />)}
                />

                {/* Vencimientos por lote (migs 223/224). Deposito entra: es
                    quien ve la mercaderia y quien tiene que rotarla. Dar de
                    baja sigue siendo de administracion, y eso lo decide la
                    RPC, no la ruta. */}
                <Route
                  path="/vencimientos"
                  element={guardar('/vencimientos', <VencimientosContainer />)}
                />

                {/* Las condiciones mayoristas viven dentro de Productos: son un
                    atributo del catalogo, no una seccion aparte. La ruta se
                    mantiene redirigiendo para no romper links guardados. */}
                <Route
                  path="/condiciones-mayoristas"
                  element={guardar('/condiciones-mayoristas', null)}
                />

                {/* Horarios en texto libre que el backfill no pudo convertir (mig 141).
                    Sin horario canonico el cliente cae en la barrida "sin horario". */}
                <Route
                  path="/horarios-clientes"
                  element={guardar('/horarios-clientes', <RevisionHorariosContainer />)}
                />

                <Route
                  path="/promociones"
                  element={guardar('/promociones', <PromocionesContainer />)}
                />

                <Route
                  path="/transferencias"
                  element={guardar('/transferencias', <MovimientosContainer />)}
                />

                <Route
                  path="/rendiciones"
                  element={guardar('/rendiciones', <VistaRendiciones />)}
                />

                <Route
                  path="/cuentas-por-cobrar"
                  element={guardar('/cuentas-por-cobrar', <CuentasPorCobrarContainer />)}
                />

                <Route
                  path="/salvedades"
                  element={guardar('/salvedades', <VistaSalvedades />)}
                />

                <Route
                  path="/analytics"
                  element={guardar('/analytics', <AnalyticsContainer />)}
                />

                <Route
                  path="/comisiones"
                  element={guardar('/comisiones', <ComisionesContainer />)}
                />

                <Route
                  path="/metas"
                  element={guardar('/metas', <MetasContainer />)}
                />

                <Route
                  path="/reportes-gerenciales"
                  element={guardar('/reportes-gerenciales', <ReportesGerencialesContainer />)}
                />

                <Route
                  path="/estado-resultados"
                  element={guardar('/estado-resultados', <EstadoResultadosContainer />)}
                />

                <Route
                  path="/bot-telegram"
                  element={guardar('/bot-telegram', <VistaBotTelegramContainer />)}
                />

                <Route
                  path="/geolocalizacion"
                  element={guardar('/geolocalizacion', <VistaGeolocalizacion />)}
                />

                <Route path="*" element={<Navigate to={defaultRoute} replace />} />
              </Routes>
            </Suspense>
          </div>
        </main>

        {hasPendingSync ? (
          <PendingSyncRuntime
            isOnline={isOnline}
            pedidosPendientes={pedidosPendientes}
            sincronizando={sincronizando}
            sincronizarPedidos={sincronizarPedidos}
          />
        ) : (
          !isOnline && <OfflineIndicator isOnline={isOnline} />
        )}

        <SyncStatusBanner onRetrySync={handleRetrySync} />
        <AvisoColaOtraSucursal pendientes={offlineSync.pendientesOtrasSucursales} />
        {/* D57: con la ruta, para actualizar al cambiar de pantalla. */}
        <BannerActualizacion ruta={location.pathname} />
      </div>
    </AuthDataProvider>
  )
}

function AppContent(): ReactElement {
  const { user, perfil, loading, logout } = useAuth()

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-100 dark:bg-gray-900 flex items-center justify-center transition-colors">
        <Loader2 className="w-8 h-8 animate-spin text-blue-600" aria-label="Cargando" />
      </div>
    )
  }

  // Con una clave provisoria el servidor no da ni guarda nada: antes de la app, elegir la propia.
  if (user && perfil?.clave_provisoria) {
    return (
      <Suspense fallback={<LoadingVista />}>
        <ElegirClaveScreen usuarioId={user.id} email={user.email} onLogout={() => { void logout() }} />
      </Suspense>
    )
  }

  return (user && perfil) ? <MainApp /> : <LoginScreen />
}

export default function App(): ReactElement {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <ThemeProvider>
          <AuthProvider>
            <NotificationProvider>
              <AppContent />
            </NotificationProvider>
          </AuthProvider>
        </ThemeProvider>
      </BrowserRouter>
    </ErrorBoundary>
  )
}
