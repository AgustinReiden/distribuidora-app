/**
 * PedidosContainer
 *
 * Container que carga pedidos paginados server-side usando TanStack Query.
 * Maneja estado de paginación, filtros, búsqueda y modales.
 * Reemplaza el flujo legacy de App.tsx → VistaPedidos con prop drilling.
 */
import React, { Suspense, useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { filtrarProductosOperativos } from '../../utils/productosOperativos'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { calcularNetoVenta } from '../../utils/calculations'
import { alicuotaIvaVenta } from '../../utils/alicuotaIvaVenta'
import { preventistaIdsDelAlta } from '../../utils/asignacionClienteAlAlta'
import { catalogoDebeRelerse } from '../../utils/catalogoDeVenta'
import { formularioAltaAlAbrir } from '../../utils/formularioAltaAlAbrir'
import { avisoCobroAltaRecortado, mensajeCancelarConCobro, mensajeSaldoAFavorAlta, saldoMostradoAlta } from '../../utils/saldoAFavor'
import { construirOrigenPrecioItems, type OrigenPrecioItem } from '../../utils/origenPrecio'
import AvisosPedidos from '../pedidos/AvisosPedidos'
import { filasPedidosExcel, resumenPagosExcel } from '../../utils/pedidosExcel'
import { invalidarCuposPromo } from '../../hooks/queries/cuposPromoCache'
import { campoFechaDeEntrega, type ReglaFechaEntrega } from '../../utils/fechaEntrega'
import { fechaLocalISO, fechaHaceDias, formatPrecio } from '../../utils/formatters'
import { fechaReferenciaPromo } from '../../utils/fechaReferenciaPromo'
import { motivoDatosDePrecio } from '../../utils/datosDePrecio'
import { camposCombo, camposComboRPC } from '../../utils/combosPedido'
import { CODIGO_PEDIDO_EDITADO_POR_OTRO, esRechazoDeCombo, RechazoDeNegocioError } from '../../utils/rechazoDeNegocio'
import { cargoEnvioConExcepcion, excepcionesDelPedido, payloadExcepcionVenta, reglaMinimoDe, type DecisionEnvio } from '../../utils/montoMinimo'
import { usePoliticasComercialesQuery } from '../../hooks/queries/usePoliticasComercialesQuery'
import { useNombresCombosQuery } from '../../hooks/queries/useCombosQuery'
import { useClienteAdmiteAdelantoQuery } from '../../hooks/queries/usePersonalQuery'
import { explicarErrorDeSesion } from '../../utils/sesionVencida'
import { esPedidoDeBaja } from '../../utils/pedidoDeBaja'
import { preventistaPuedeEditar } from '../../utils/permisosPedido'
import { puedeAlternarRuta as puedeAlternarRutaPorRoles } from '../../utils/rutaActiva'
import { mensajeCancelacion } from '../../utils/cancelacionFaltaStock'
import { mensajeCancelacionRevertida, mensajeConfirmarRevertirCancelacion } from '../../utils/revertirCancelacion'
import { datosDeEntrega, necesitaElegirChofer, type EleccionChofer } from '../../utils/choferDeEntrega'
import { cobradorDeLaEntrega, personasDeLaSucursal } from '../../utils/quienCobro'
import type { PagoPedidoPayload, EntregaSinPagoPayload } from '../modals/ModalPagoPedido'
import {
  clienteHabilitadoVB,
  esTipoVB,
  itemsVBParaCrear,
  mensajeAltaVB,
  tipoFacturaInicial,
  MENSAJE_CLIENTE_NO_HABILITADO_VB,
  MENSAJE_VB_NO_SE_EDITA,
} from '../../utils/valeBlanco'
import { puedeVerDeudaCliente, puedeCrearNotaCreditoVenta, puedeImputarCreditoAMano, puedeAnularSalvedad } from '../../lib/permisos'
import { useRequestIdEstable } from '../../hooks/useRequestIdEstable'
import { mensajeOrigenPendiente, registrarOrigenPrecios } from '../../utils/origenPrecioPendiente'
import { useTrabajoEnCurso } from '../../hooks/useTrabajoEnCurso'
import { cobrarRecordandoSinConfirmar, guardarClavesDeAlta, leerClavesDeAlta } from '../../utils/requestIdPersistente'
import {
  nuevoRequestId,
  pasoDeAlta,
  apartadasTrasEnviar,
  decidirTrasVerificar,
  enDudaTrasFallo,
  mensajeAltaQueYaHabiaEntrado,
  decidirAltaRecuperada,
  mensajeAltaRecuperada,
  mensajeAltaCerradaQueEntro,
  MENSAJE_ALTA_SIN_VERIFICAR,
  verificacionConfiable,
  ofrecerColaTrasFallo,
  huellaDeAlta,
  huellaDeOfertaCola,
  MENSAJE_ALTA_EN_DUDA_ENCOLADA,
  MENSAJE_VB_EN_DUDA_ENCOLADO,
  PLAZO_ALTA_DIRECTA_MS,
  type ClaveDeAlta,
} from '../../utils/idempotencia'
import { verificarClaveDeAlta } from '../../hooks/queries/usePedidosQuery'
import { avisoEntregaConPagoFallido } from '../../utils/avisoEntregaConPagoFallido'
import { errorDeSupabase, ErrorDeSupabase } from '../../utils/errorDeSupabase'
import { esGatewayCaido } from '../../utils/falloDeRed'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import {
  usePedidosPaginatedQuery,
  usePedidoStatsQuery,
  EMPTY_PEDIDO_STATS_SUMMARY,
  useCrearPedidoMutation,
  useCambiarEstadoMutation,
  useVolverPedidoAPendienteMutation,
  useEntregasMasivasMutation,
  useCancelarPedidoMutation,
  useRevertirCancelacionMutation,
  useCambiarClientePedidoMutation,
  usePagosMasivosMutation,
  useEntregaYPagoMasivosMutation,
  usePedidosAsignadosQuery,
  useClientesQuery,
  useClientesOperativosQuery,
  useProductosQuery,
  useSubcategoriasQuery,
  useTransportistasQuery,
  useUsuariosQuery,
  useCrearClienteMutation,
  useActualizarClienteMutation,
  verificarDuplicadoCliente,
  useDepositoCoords,
  useDestinoCoords,
  useCrearPedidoCambioEnRutaMutation,
  useCompletarCambioParadaMutation,
  useZonasEstandarizadasQuery,
  usePreventistaZonasQuery,
  type RegistrarCambioInput,
} from '../../hooks/queries'
import {
  construirFiltrosPedidos,
  aplicarFiltroConSalvedad,
  conSalvedadVigente,
  EMBED_CON_SALVEDAD,
  EMBED_SIN_SALVEDAD,
  sinEmbedSalvedad,
} from '../../utils/construirFiltrosPedidos'
import { filtrosParaStats } from '../../utils/kpiFiltroPedidos'
import { TRANSPORTISTA_SIN_ASIGNAR } from '../../utils/filtrosPedidos'
import { useRecorridoActivoQuery } from '../../hooks/queries/useRecorridoActivoQuery'
import { useAuthData } from '../../contexts/AuthDataContext'
import { useOfflineSync } from '../../hooks/useOfflineSync'
import { avisoAltaQueYaHabiaEntrado, montoCobroDelAlta } from '../../utils/totalDelAlta'
import { useNotification } from '../../contexts/NotificationContext'
import { useOptimizarRuta, horarioParaRutear, type RepartidorParam, type RutaOptimizadaResponse } from '../../hooks/useOptimizarRuta'
import { barridasEfectivas, clasificarBarrida, intercalarSinCoordenadas, type Barrida } from '../../utils/barridas'
import { repartirPedidosSinRuta } from '../../utils/repartoRutaMulti'
import { avisoRutaFallida, barridasDe, barridasSinMarcar, rutasFallidas } from '../../utils/rutasGuardado'
import { usePromocionPedido, type RegaloOverride } from '../../hooks/usePromocionPedido'
import type { ParteReparto } from '../../utils/repartoRegalo'
import { indexarRegaloMueveStock } from '../../utils/stockDelPedido'
import { useDebounce } from '../../hooks/useAsync'
import { useResetOnSucursalChange } from '../../hooks/useResetOnSucursalChange'
import { useFiltrosRecordados, usePaginaPorAmbito, useSoltarFiltroHuerfano } from '../../hooks/useFiltrosRecordados'
import { useSucursal } from '../../contexts/SucursalContext'
import { useRegistrarGeolocalizacionPedido } from '../../hooks/useRegistrarGeolocalizacionPedido'
import type { GpsResult, GpsStatus } from '../../hooks/useGeolocationCapture'
import { pideMotivoSinGps } from '../../utils/ubicacionEquipo'
import { motivoSinGpsDeHoy, recordarMotivoSinGps } from '../../utils/motivoSinGpsDelDia'
import { supabase } from '../../hooks/supabase/base'
import { traerTodoVerificado } from '../../utils/paginacion'
import { usePagos } from '../../hooks/supabase/usePagos'
import { isTransientNetworkError, conPlazoDeRed } from '../../utils/retryWithBackoff'
import { escrituraIdempotente } from '../../utils/escrituraIdempotente'
import { importConRecarga, lazyWithReload } from '../../utils/lazyWithReload'
import { cambioDeVersionDe, versionTrasCambioPropio } from '../../utils/versionPedido'
import type { PedidoDB, PedidoSalvedadResumen, SalvedadItemDBExtended, DestinoCobroSalvedad, FiltrosPedidosState, PerfilDB, RegistrarSalvedadInput, RegistrarSalvedadResult, PagoDBWithUsuario, TipoComprobanteVenta } from '../../types'
import type { PedidoEditItem } from '../modals/ModalEditarPedido'
import type { CambiarClientePayload } from '../modals/ModalCambiarCliente'
import type { RutaMultiResultadoUI } from '../modals/ModalGestionRutas'
import { PRODUCTO_COLUMNAS } from '../../lib/productoColumnas'
import { PEDIDO_ITEM_COLUMNAS } from '../../lib/pedidoItemColumnas'
import { mensajeCobroMasivo, avisoNoCobrados } from '../../utils/avisoCobroMasivo'
import { mensajeEntregaConSalvedades, avisoSalvedadesVigentes } from '../../utils/salvedades'
import { useAnularSalvedadMutation, useAnularSalvedadSoloMarcaMutation } from '../../hooks/queries/useAnularSalvedadMutation'
import { usePedidosGpsQuery } from '../../hooks/queries/pedidoGps'
import { sumarDeA } from '../../utils/ventaDeA'
import { precargarEnReposo } from '../../utils/precargaEnReposo'

// Lazy load de componentes
const VistaPedidos = lazyWithReload(() => import('../vistas/VistaPedidos'))
// «Nuevo pedido» es lo que más se toca: su código se baja apenas Pedidos queda
// libre (precargarEnReposo), así el formulario abre sin esperar la red.
const cargarModalPedido = () => import('../modals/ModalPedido')
const ModalPedido = lazyWithReload(cargarModalPedido)
const ModalConfirmacion = lazyWithReload(() => import('../modals/ModalConfirmacion'))
const ModalHistorialPedido = lazyWithReload(() => import('../modals/ModalHistorialPedido'))
const ModalEditarPedido = lazyWithReload(() => import('../modals/ModalEditarPedido'))
const ModalPagoPedido = lazyWithReload(() => import('../modals/ModalPagoPedido'))
const ModalEditarNotas = lazyWithReload(() => import('../modals/ModalEditarNotas'))
const ModalExportarPDF = lazyWithReload(() => import('../modals/ModalExportarPDF'))
const ModalGestionRutas = lazyWithReload(() => import('../modals/ModalGestionRutas'))
const ModalCambioProducto = lazyWithReload(() => import('../modals/ModalCambioProducto'))
const ModalEntregaConSalvedad = lazyWithReload(() => import('../modals/ModalEntregaConSalvedad'))
const ModalEntregasMasivas = lazyWithReload(() => import('../modals/ModalEntregasMasivas'))
const ModalCancelarPedido = lazyWithReload(() => import('../modals/ModalCancelarPedido'))
const ModalPagosMasivos = lazyWithReload(() => import('../modals/ModalPagosMasivos'))
const ModalEntregaYPagoMasivos = lazyWithReload(() => import('../modals/ModalEntregaYPagoMasivos'))
const ModalMarcarVisita = lazyWithReload(() => import('../modals/ModalMarcarVisita'))
const ModalVisitasHoy = lazyWithReload(() => import('../modals/ModalVisitasHoy'))
const ModalMotivoSinGps = lazyWithReload(() => import('../modals/ModalMotivoSinGps'))
const ModalNotaCreditoVenta = lazyWithReload(() => import('../modals/ModalNotaCreditoVenta'))
const ModalAnularSalvedad = lazyWithReload(() => import('../modals/ModalAnularSalvedad'))
const ModalQuienRepartio = lazyWithReload(() => import('../modals/ModalQuienRepartio'))

const ITEMS_PER_PAGE = 15

// Ventana por defecto al abrir /pedidos: ultimos N dias. El 27/11 se paso al mes
// en curso y los usuarios se quejaron (se pierde lo de fin de mes anterior): vuelve
// a los ultimos 30 dias. El usuario puede ampliar/limpiar el rango con el chip o con
// "Fecha de carga" del panel de filtros. La eleccion no persiste entre sesiones.
const VENTANA_DEFAULT_DIAS = 30

// #1318: las entregas masivas saltean lo que ya estaba entregado (por ejemplo,
// lo entregó el chofer con el modal abierto), lo dado de baja y los canjes.
/** El server reconoció la clave del cobro y devolvió el de un intento anterior (#1410). */
const COBRO_YA_HABIA_ENTRADO = 'Ese cobro ya había entrado en tu intento anterior: no se cobró dos veces.'

/** Lo que se le manda a `aplicar_ordenes_rutas` para la ruta de un chofer. */
interface OrdenAGuardar {
  ordenOptimizado: Array<{ pedido_id: string; orden: number; barrida?: Barrida | null }>
  transportistaId: string
  distancia: number | null
  duracion: number | null
  polylines: string[] | null
  fecha: string
}

/** El horario con que se calculó una ruta. */
interface HorarioReparto { horaInicio: string; horaFin: string }

/** Una ruta ya calculada que no se pudo guardar (03-2). */
interface RutaSinGuardar {
  mensaje: string
  orden: OrdenAGuardar
  resultado: RutaOptimizadaResponse
  /** null si se guardaba sin optimizar. */
  horario: HorarioReparto | null
}

/** El servidor contestó y dejó afuera la ruta de ese chofer (`fallidas`): el aviso ya lo dice entero. */
class RutaRechazada extends Error {}

function avisoNoEntregados(n: number): string {
  return `${n} pedido${n !== 1 ? 's' : ''} no se entregaron: ya estaban entregados, dados de baja o son canjes (esos se entregan desde el pedido). Revisá la lista.`
}

function buildDefaultFiltros(): FiltrosPedidosState {
  return {
    fechaDesde: fechaHaceDias(VENTANA_DEFAULT_DIAS),
    fechaHasta: null,
    estado: 'todos',
    estadoPago: 'todos',
    transportistaId: 'todos',
    usuarioId: 'todos',
    busqueda: '',
    conSalvedad: 'todos',
  }
}

const buildDefaultBusqueda = () => ({ busqueda: '' })

function LoadingState() {
  return (
    <div className="flex items-center justify-center py-20">
      <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
    </div>
  )
}

// Confirm modal config matching ModalConfirmacion's expected interface
interface ConfirmConfig {
  visible: boolean
  tipo?: 'danger' | 'warning' | 'success'
  titulo?: string
  mensaje?: string
  /** Campo de fecha opcional; su valor llega como argumento de onConfirm. */
  campoFecha?: { label: string; valorInicial: string; min?: string; max?: string; ayuda?: string; validar?: (fecha: string) => string | null }
  onConfirm?: (fecha?: string) => void
}

/**
 * Campo de fecha para el "marcar entregado" individual.
 *
 * Se arma en cada apertura y no como constante de módulo porque `fechaLocalISO()`
 * cambia a medianoche y esta app vive en pestañas abiertas por días.
 */
const campoFechaEntrega = (regla: ReglaFechaEntrega): NonNullable<ConfirmConfig['campoFecha']> =>
  campoFechaDeEntrega(regla)

export default function PedidosContainer(): React.ReactElement {
  useEffect(() => precargarEnReposo([cargarModalPedido]), [])
  const queryClient = useQueryClient()
  const { data: nombresCombos } = useNombresCombosQuery()
  const { user, perfil, isAdmin, isPreventista, isTransportista, isEncargado, isDeposito, isOnline, authReady } = useAuthData()
  // Cola offline del alta. La cola real vive en IndexedDB, asi que esta
  // instancia del hook convive sin problema con la de App.tsx (se avisan por
  // el evento OFFLINE_QUEUE_CHANGED).
  const { guardarPedidoOffline } = useOfflineSync()
  const notify = useNotification()

  // Multi-rol (mig 155): quien vende Y reparte alterna entre la lista y el
  // mapa de la ruta. El estado va en la URL (?vista=ruta) y no en useState
  // porque esto es una PWA que se usa arriba del camión: sobrevive al reload y
  // el botón "atrás" de Android vuelve a la lista en vez de salir de la app.
  const [searchParams, setSearchParams] = useSearchParams()
  // La condición vive en utils/rutaActiva.ts (#823): la comparten VistaPedidos
  // y TopNavigation, y entre las tres deciden dónde se ve el mapa.
  const puedeAlternarRuta = puedeAlternarRutaPorRoles({ isAdmin, isPreventista, isEncargado, isTransportista })
  const modoRuta = puedeAlternarRuta && searchParams.get('vista') === 'ruta'

  const verMiRuta = useCallback(() => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      next.set('vista', 'ruta')
      return next
    })
  }, [setSearchParams])

  const salirDeRuta = useCallback(() => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      next.delete('vista')
      return next
    })
  }, [setSearchParams])

  // Badge del botón "Mi ruta". Comparte cache con RutaActivaTransportista
  // (misma query key), así que no agrega un request.
  const { data: recorridoParaBadge } = useRecorridoActivoQuery(
    puedeAlternarRuta ? user?.id : null,
  )
  const paradasPendientes = useMemo(
    () => (recorridoParaBadge?.paradas ?? []).filter(p => p.estado !== 'entregado').length,
    [recorridoParaBadge],
  )

  // `?pedido=<número>`: ese solo, con el detalle abierto. Es a donde lleva el aviso «Pedido no
  // entregado», que puede ser de uno más viejo que la ventana de la lista.
  const pedidoParam = searchParams.get('pedido')
  const pedidoPuntual = pedidoParam && /^\d{1,15}$/.test(pedidoParam) ? pedidoParam : null
  const verTodosLosPedidos = useCallback(() => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev)
      next.delete('pedido')
      return next
    })
  }, [setSearchParams])

  // Pagination state
  // Búsqueda y filtros sobreviven a salir de la pantalla (16-2). La búsqueda guardada entra ya en la
  // primera consulta: el debounce arranca con ella.
  const { currentSucursalId } = useSucursal()
  const ambito = { usuarioId: user?.id, sucursalId: currentSucursalId }
  const [paginaDeLaLista, setPaginaActual] = usePaginaPorAmbito(ambito)
  const { filtros: { busqueda }, cambiar: cambiarBusqueda, limpiar: limpiarBusqueda } =
    useFiltrosRecordados('pedidos:busqueda', ambito, buildDefaultBusqueda)
  // Vaciarla («Limpiar») no espera: la consulta saldría con la búsqueda vieja y sin filtros.
  const busquedaDemorada = useDebounce(busqueda, busqueda === '' ? 0 : 350)
  const busquedaDeLaLista = busqueda === '' ? '' : busquedaDemorada
  const { filtros: filtrosDeLaLista, cambiar: cambiarFiltros, limpiar: limpiarFiltros, hayCambios: hayFiltrosPuestos } =
    useFiltrosRecordados('pedidos', ambito, buildDefaultFiltros)
  // Con un pedido puntual la lista conserva su página, su búsqueda y sus filtros para la vuelta.
  const paginaActual = pedidoPuntual ? 1 : paginaDeLaLista
  const debouncedBusqueda = pedidoPuntual ? '' : busquedaDeLaLista
  const filtros = useMemo(
    (): FiltrosPedidosState => (pedidoPuntual
      ? { ...buildDefaultFiltros(), fechaDesde: null, verCancelados: true, pedidoId: pedidoPuntual }
      : filtrosDeLaLista),
    [pedidoPuntual, filtrosDeLaLista],
  )

  // Queries - use debounced search to avoid firing on every keystroke
  const { registrarPago, registrarPagosBatch, fetchPagosPedido, eliminarPago, desimputarPago, actualizarFormaPagoDePago } = usePagos()

  // dataUpdatedAt: cuándo se trajo esta página del servidor. Sólo se usa para
  // fechar la deuda previa cuando no hay señal — el número que se ve entonces es
  // el del último sync y no incluye lo cobrado después.
  const {
    data: paginatedResult,
    isLoading: loadingPedidos,
    isError: errorPedidos,
    refetch: refetchPedidos,
    dataUpdatedAt: pedidosActualizadosAt,
    isSuccess: pedidosCargados,
    isPlaceholderData: pedidosDeOtraPagina,
  } = usePedidosPaginatedQuery(
    paginaActual, ITEMS_PER_PAGE, filtros, debouncedBusqueda, authReady
  )
  // Los tiles son a la vez resumen y filtro (#715): el summary se calcula SIN
  // estado ni pago, o al tocar uno los otros cinco caerían a 0. Sigue siendo
  // UNA query (pagina hasta 20.000 filas); la lista usa los filtros reales.
  const filtrosStats = useMemo(() => filtrosParaStats(filtros), [filtros])
  const {
    data: statsData,
    isError: errorStatsQuery,
    isPlaceholderData: cargandoStats,
    refetch: refetchStats,
  } = usePedidoStatsQuery(filtrosStats, debouncedBusqueda, authReady && !pedidoPuntual)
  const statsSummary = statsData ?? EMPTY_PEDIDO_STATS_SUMMARY
  // FRT-3: sin datos reales los tiles no pueden decir "0 · $0". Con la consulta
  // fallida (y nada en caché) o todavía en el resumen vacío de relleno, se ve "—".
  const errorStats = errorStatsQuery && statsData === undefined
  const { data: clientes = [], dataUpdatedAt: clientesActualizadosAt } = useClientesQuery()
  // `clientes` es todo lo que la RLS deja ver, historial incluido (mig 358):
  // sirve para resolver por id. Los selectores donde se ELIGE un cliente para
  // trabajar reciben sólo los operables.
  const { data: clientesOperativos = [] } = useClientesOperativosQuery()
  const { data: productos = [], refetch: refetchProductos, dataUpdatedAt: productosActualizadosAt } = useProductosQuery()
  const { data: subcategoriasTabla = [] } = useSubcategoriasQuery()
  // El manifiesto de carga agrupa por rubro -> subrubro (#829). El embed del
  // producto trae `categoria` (rubro) y `subcategoria_id`; el nombre del
  // subrubro sale de acá, y el catálogo resuelve el rubro de lo que no trae
  // producto embebido (el producto que se entrega en una parada de cambio).
  const opcionesManifiesto = useMemo(() => ({
    nombresSubrubro: Object.fromEntries(subcategoriasTabla.map(s => [s.id, s.nombre])),
    productos,
  }), [subcategoriasTabla, productos])
  const { data: transportistas = [] } = useTransportistasQuery()
  // Zonas activas (para elegir zonas preferidas por chofer en el split)
  const { data: zonasRuta = [] } = useZonasEstandarizadasQuery()
  // El «+ Nuevo» cliente del alta: la base sólo acepta el de un preventista con zonas en una de
  // las suyas (mig 359), así que el modal la pide. A admin y encargado no.
  const { data: zonasDelPreventista = [] } = usePreventistaZonasQuery(isPreventista ? user?.id : undefined)
  const { data: usuariosTodos = [] } = useUsuariosQuery()
  const usuarios = useMemo(
    () => (isAdmin ? usuariosTodos : []),
    [isAdmin, usuariosTodos],
  )
  useSoltarFiltroHuerfano(
    filtrosDeLaLista.transportistaId,
    transportistas.map(t => String(t.id)),
    () => cambiarFiltros({ transportistaId: 'todos' }),
    ['todos', TRANSPORTISTA_SIN_ASIGNAR],
  )
  useSoltarFiltroHuerfano(
    filtrosDeLaLista.usuarioId,
    usuarios.map(u => String(u.id)),
    () => cambiarFiltros({ usuarioId: 'todos' }),
    ['todos'],
  )
  // T4 (#1710): las personas para «Quién cobró», cuando carga la oficina. Cada ventana decide con
  // `quienCobroDe` a quién ofrece y a quién propone.
  const quienesCobran = useMemo(
    () => (isAdmin || isEncargado ? personasDeLaSucursal(usuariosTodos) : undefined),
    [isAdmin, isEncargado, usuariosTodos],
  )

  // Mutations
  const crearPedido = useCrearPedidoMutation()
  // Política de la sucursal: el alta compara el cargo de envío que mostró el
  // carrito con el que decidió el servidor.
  const { politicas } = usePoliticasComercialesQuery()
  // Geolocalización: solo se captura cuando el usuario es preventista. El
  // RPC backend valida igualmente la autorización; este flag solo evita
  // mostrar el prompt nativo de GPS a roles que no son target.
  const { capturarGps, registrarGpsPedido } = useRegistrarGeolocalizacionPedido()
  const cambiarEstado = useCambiarEstadoMutation()
  const volverAPendienteMut = useVolverPedidoAPendienteMutation()
  const entregasMasivas = useEntregasMasivasMutation()
  const cancelarPedidoMut = useCancelarPedidoMutation()
  const revertirCancelacionMut = useRevertirCancelacionMutation()
  const cambiarClientePedidoMut = useCambiarClientePedidoMutation()
  const pagosMasivos = usePagosMasivosMutation()
  const entregaYPagoMasivos = useEntregaYPagoMasivosMutation()
  // UUIDs de idempotencia de las acciones masivas de cobro (mig 167).
  const requestIdMasivo = useRequestIdEstable()
  // UUID de idempotencia del cobro que se declara al CREAR el pedido (mig 167).
  const requestIdAlta = useRequestIdEstable()
  // La clave del alta de un cliente desde el pedido (C4b v2): el mismo cliente reintentado no
  // se crea dos veces.
  const claveAltaCliente = useRequestIdEstable()
  /**
   * Clave de idempotencia del ALTA en sí (mig 071, `pedidos.offline_id`).
   *
   * No se deriva del contenido del pedido a propósito: un cliente puede repetir
   * el mismo pedido en el día, y una huella por contenido lo haría desaparecer
   * como si fuera un duplicado. La unidad correcta es la INTENCIÓN de alta: se
   * acuña al primer intento de guardar y se descarta cuando el formulario se
   * limpia (`resetNuevoPedido`), así que todo reintento del mismo pedido —el
   * automático de react-query incluido— reusa el mismo id y el servidor lo
   * reconoce, mientras que un pedido nuevo arranca con otro.
   *
   * Si entre dos intentos el usuario edita el carrito, el cliente, la fecha o las
   * notas, ya es otro pedido: `acuniarIdDeAlta` compara la huella del contenido y
   * acuña otro id. Con el viejo, un primer intento que sí había entrado le
   * devolvía el pedido de antes y la edición se perdía sin aviso.
   *
   * Pero no a ciegas (#1543): una clave que se mandó y no se sabe si entró queda
   * `enDuda`, y antes de acuñar otra se le pregunta al servidor por la anterior
   * (`pasoDeAlta`). Si no, un primer intento perdido después del COMMIT y una
   * edición creaban dos pedidos.
   *
   * Y no sólo en memoria (INF-6, #1563): mientras está en duda también queda en el
   * teléfono (`guardarClavesDeAlta`), así que recargar la app no la pierde. Por eso
   * se escribe siempre con `fijarAltas` (o `fijarAltaId`).
   *
   * Y va atada al cliente del pedido (L2, #1603): una en duda que ya no es la del
   * formulario (se cerró el alta, o se recuperó al recargar) queda APARTADA en
   * `altasApartadasRef`, a lo sumo una por cliente. Sólo un alta del mismo cliente
   * la espera (`pasoDeAlta`); las de otro siguen su camino, online u offline, y a
   * la apartada se le pregunta al servidor al abrir la pantalla, al cerrar el alta
   * y cada vez que vuelve la señal.
   */
  const altaIdRef = useRef<ClaveDeAlta | null>(null)
  const altasApartadasRef = useRef<ClaveDeAlta[]>([])
  const fijarAltas = useCallback((clave: ClaveDeAlta | null, apartadas: ClaveDeAlta[]) => {
    altaIdRef.current = clave
    altasApartadasRef.current = apartadas
    guardarClavesDeAlta([clave, ...apartadas])
  }, [])
  const fijarAltaId = useCallback((clave: ClaveDeAlta | null) => {
    fijarAltas(clave, altasApartadasRef.current)
  }, [fijarAltas])

  // Al abrir la pantalla, las claves de altas que quedaron en duda antes de
  // recargar: se le pregunta al servidor si entraron (INF-6). Hasta que conteste,
  // y si no contesta, quedan apartadas: `pasoDeAlta` reusa una con el mismo
  // contenido y pregunta antes de acuñar otra para el mismo cliente. Una vez por
  // montaje: lo que se guarde después es de esta pantalla, que ya sabe qué hacer.
  //
  // Lo mismo al cerrar el alta con la X después de un error (VTA-1, #1543): el
  // formulario se limpia pero la clave en duda no se tira sin preguntar. Y cuando
  // vuelve la señal (L2, #1603), con todas las apartadas.
  const resolverAltaEnDuda = useCallback((propia: ClaveDeAlta, mensaje: (pedidoId: string) => string) => {
    void verificarClaveDeAlta(propia.id).then(verificacion => {
      // Si mientras tanto se usó en un alta nueva, la respuesta ya no es de ella.
      if (!altasApartadasRef.current.some(a => a.id === propia.id)) return
      // Un «no entró» recién terminado el intento puede ser de uno que sigue
      // corriendo en el servidor (M5, #1603): se conserva hasta la próxima vez.
      const decision = decidirAltaRecuperada(verificacionConfiable(verificacion, propia))
      if (decision.paso === 'conservar') return
      fijarAltas(altaIdRef.current, altasApartadasRef.current.filter(a => a.id !== propia.id))
      if (decision.paso === 'avisar') {
        for (const queryKey of [['pedidos'], ['productos'], ['clientes'], ['promociones']]) {
          void queryClient.invalidateQueries({ queryKey })
        }
        notify.warning(mensaje(decision.pedidoId), { persist: true })
      }
    })
  }, [fijarAltas, notify, queryClient])
  const altaRecuperadaRef = useRef(false)
  useEffect(() => {
    if (altaRecuperadaRef.current) return
    altaRecuperadaRef.current = true
    const nuevas = leerClavesDeAlta().filter(
      r => r.id !== altaIdRef.current?.id && !altasApartadasRef.current.some(a => a.id === r.id),
    )
    if (nuevas.length === 0) return
    altasApartadasRef.current = [...altasApartadasRef.current, ...nuevas]
    for (const recuperada of nuevas) resolverAltaEnDuda(recuperada, mensajeAltaRecuperada)
  }, [resolverAltaEnDuda])
  // Vuelve la señal: se pregunta por las apartadas, así un pedido que había entrado
  // se avisa con su número sin esperar a que se cargue otro del mismo cliente.
  const estabaOnlineRef = useRef(isOnline)
  useEffect(() => {
    const antes = estabaOnlineRef.current
    estabaOnlineRef.current = isOnline
    if (antes || !isOnline) return
    for (const apartada of altasApartadasRef.current) resolverAltaEnDuda(apartada, mensajeAltaCerradaQueEntro)
  }, [isOnline, resolverAltaEnDuda])
  const crearClienteMut = useCrearClienteMutation()
  const actualizarClienteMut = useActualizarClienteMutation()
  const crearCambioEnRutaMut = useCrearPedidoCambioEnRutaMutation()
  const completarCambioParadaMut = useCompletarCambioParadaMutation()

  // Route optimization
  const { loading: loadingOptimizacion, rutaOptimizada, error: errorOptimizacion, optimizarRuta, optimizarRutaMulti, setRutaOptimizada, limpiarRuta } = useOptimizarRuta()
  const deposito = useDepositoCoords()
  const destinoRuta = useDestinoCoords()
  // Inyecta el depósito (origen) y el punto de llegada opcional (destino) de la
  // sucursal en la optimización, así el lado que optimiza y el mapa usan la
  // MISMA ubicación. destino null = la ruta termina en el depósito.
  const optimizarRutaConDeposito = useCallback(
    (transportistaId: string, pedidosData?: PedidoDB[], fecha?: string, horaInicio?: string, horaFin?: string) =>
      optimizarRuta(transportistaId, pedidosData, deposito, destinoRuta, { fecha, horaInicio, horaFin }),
    [optimizarRuta, deposito, destinoRuta],
  )
  const optimizarRutaMultiConDeposito = useCallback(
    (repartidores: RepartidorParam[], pedidosData?: PedidoDB[], fecha?: string, horaInicio?: string, horaFin?: string) =>
      optimizarRutaMulti(repartidores, pedidosData, deposito, destinoRuta, { fecha, horaInicio, horaFin }),
    [optimizarRutaMulti, deposito, destinoRuta],
  )

  // Export
  const [exportando, setExportando] = useState(false)

  // Derived data
  const pedidos = useMemo(() => paginatedResult?.data ?? [], [paginatedResult?.data])
  // El GPS del check-in de la página (permisos-B4): vive en pedido_gps y lo lee sólo el admin.
  const { data: gpsPorPedido } = usePedidosGpsQuery(pedidos.map(p => p.id), { enabled: isAdmin })
  const totalCount = paginatedResult?.totalCount ?? 0
  const totalPaginas = Math.ceil(totalCount / ITEMS_PER_PAGE)
  // FRV-4 (#1598): cancelar o entregar el último pedido de la última página la
  // deja vacía: la página guardada pasa del final y la lista decía «No hay
  // pedidos» con el título contando. Se vuelve a la última que existe. Sólo con
  // la respuesta de esta página, no con la de la anterior que se muestra
  // mientras llega (su total es de otra consulta). Como en MovimientosContainer.
  useEffect(() => {
    if (pedidosCargados && !pedidosDeOtraPagina && paginaActual > Math.max(1, totalPaginas)) {
      setPaginaActual(Math.max(1, totalPaginas))
    }
  }, [pedidosCargados, pedidosDeOtraPagina, paginaActual, totalPaginas, setPaginaActual])

  // Modal state
  const [modalPedidoOpen, setModalPedidoOpen] = useState(false)
  const [modalHistorialOpen, setModalHistorialOpen] = useState(false)
  const [modalEditarOpen, setModalEditarOpen] = useState(false)
  const [modalExportarPDFOpen, setModalExportarPDFOpen] = useState(false)
  const [modalOptimizarRutaOpen, setModalOptimizarRutaOpen] = useState(false)
  const [modalEntregaSalvedadOpen, setModalEntregaSalvedadOpen] = useState(false)
  const [modalEntregasMasivasOpen, setModalEntregasMasivasOpen] = useState(false)
  const [modalCancelarOpen, setModalCancelarOpen] = useState(false)
  const [modalPagosMasivosOpen, setModalPagosMasivosOpen] = useState(false)
  const [modalEntregaYPagoMasivosOpen, setModalEntregaYPagoMasivosOpen] = useState(false)
  const [modalNotasOpen, setModalNotasOpen] = useState(false)
  const [modalPagoPedidoOpen, setModalPagoPedidoOpen] = useState(false)
  const [modalMarcarVisitaOpen, setModalMarcarVisitaOpen] = useState(false)
  const [modalVisitasHoyOpen, setModalVisitasHoyOpen] = useState(false)
  // Cambio/devolución como parada (desde la pantalla de Pedidos)
  const [cambioEnRutaOpen, setCambioEnRutaOpen] = useState(false)
  // Resultado del split multi-repartidor (vista de resultado del modal de rutas)
  const [rutaMultiResultado, setRutaMultiResultado] = useState<RutaMultiResultadoUI | null>(null)
  // 03-2: una ruta ya calculada que no se pudo guardar. Queda con su orden para «Guardar de nuevo».
  const [rutaSinGuardar, setRutaSinGuardar] = useState<RutaSinGuardar | null>(null)
  // Sube con cada armado y al cerrar la ventana: el guardado que termina después de eso avisa con
  // el cartel, pero no pone su resultado en una ventana que ya es de otra ruta.
  const armadoRef = useRef(0)
  const [pedidoPago, setPedidoPago] = useState<PedidoDB | null>(null)
  const [pagosPreviosPedido, setPagosPreviosPedido] = useState<PagoDBWithUsuario[]>([])

  // "Nuevo pedido" desde la pantalla Hoy (WP-48, #773): HoyContainer navega
  // acá con `state: { abrir: 'nuevoPedido' }`. Se consume UNA vez: abre el
  // alta y reemplaza la entrada del historial por la misma URL sin state. Sin
  // ese replace, un refresh (el state vive en history.state) o volver atrás y
  // adelante reabrirían el alta solos.
  const location = useLocation()
  const navigate = useNavigate()
  // #864: ese alta no la abrió ningún botón de ESTA pantalla —el de Hoy se
  // desmontó con el cambio de ruta—, así que el Dialog no tiene a quién
  // devolverle el foco y al cerrarla cae en <body>. `altaPorEstadoRef` marca que
  // la abrió el state; `altaAbiertaRef`, que estuvo abierta (el efecto de abajo
  // corre también al montar, con el alta todavía cerrada).
  const altaPorEstadoRef = useRef(false)
  const altaAbiertaRef = useRef(false)
  useEffect(() => {
    if ((location.state as { abrir?: unknown } | null)?.abrir !== 'nuevoPedido') return
    altaPorEstadoRef.current = true
    setModalPedidoOpen(true)
    navigate(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: null },
    )
  }, [location, navigate])
  // Al cerrarse el alta (por la X, Escape, o al confirmar el pedido: todas pasan
  // por `modalPedidoOpen`) el foco va al "Nuevo pedido" de la toolbar o, si no
  // está, a <main>. En un setTimeout(0), como el Dialog: su devolución va en otro
  // (después del desmontaje) y sólo actúa sobre <body>; este chequeo es el mismo,
  // así que da igual quién llegue primero y a quien ya tenga el foco no se lo saca.
  useEffect(() => {
    const seCerro = altaAbiertaRef.current && !modalPedidoOpen
    altaAbiertaRef.current = modalPedidoOpen
    if (!seCerro || !altaPorEstadoRef.current) return
    altaPorEstadoRef.current = false
    const timer = setTimeout(() => {
      const actual = document.activeElement
      if (actual && actual !== document.body && actual.isConnected) return
      const main = document.getElementById('main-content')
      // La toolbar trae dos (celular y escritorio) y el que está oculto no toma el foco.
      const botones = Array.from((main ?? document).querySelectorAll('button'))
        .filter(boton => boton.textContent?.trim() === 'Nuevo pedido')
      for (const boton of botones) {
        boton.focus({ preventScroll: true })
        if (document.activeElement === boton) return
      }
      if (!main) return
      // <main> no es enfocable de por sí: el tabindex dura lo que dure el foco.
      main.setAttribute('tabindex', '-1')
      main.addEventListener('blur', () => main.removeAttribute('tabindex'), { once: true })
      main.focus({ preventScroll: true })
    }, 0)
    return () => clearTimeout(timer)
  }, [modalPedidoOpen])

  // Pool de pedidos para el modal de gestión de rutas: TODOS los pendiente /
  // en_preparacion de la sucursal, sin paginar (la lista paginada de 15 dejaba
  // pedidos afuera). El armado de ruta los asigna + marca "en camino".
  const { data: pedidosParaRuta = [], isLoading: loadingPedidosRuta } = usePedidosAsignadosQuery(modalOptimizarRutaOpen)
  const [loadingPagosPrevios, setLoadingPagosPrevios] = useState(false)
  // La última carga de pagos previos falló: el modal no deja cobrar (#1410).
  const [pagosPreviosFallaron, setPagosPreviosFallaron] = useState(false)
  // 01-1: de qué pedido es el cobro abierto y cuál es su última consulta de pagos.
  const cobroAbiertoRef = useRef<{ pedidoId: string | null; consulta: number }>({ pedidoId: null, consulta: 0 })
  const [confirmConfig, setConfirmConfig] = useState<ConfirmConfig>({ visible: false })
  // C4b v2: el origen del precio de una edición que no se pudo registrar (los productos ya se
  // guardaron). Al cerrar el editor se ofrece reintentarlo.
  const [origenPendiente, setOrigenPendiente] = useState<{ pedidoId: string; origenes: OrigenPrecioItem[] } | null>(null)

  // Pedido-specific state for modals
  const [pedidoHistorial, setPedidoHistorial] = useState<PedidoDB | null>(null)
  const [historialCambios, setHistorialCambios] = useState<unknown[]>([])
  const [cargandoHistorial, setCargandoHistorial] = useState(false)
  // FRV-4 (#1559): la consulta del historial falló. No es «sin cambios».
  const [errorHistorial, setErrorHistorial] = useState<string | null>(null)
  // 01-1: la última consulta del historial; sólo ella escribe.
  const consultaHistorialRef = useRef(0)
  const [pedidoEditando, setPedidoEditando] = useState<PedidoDB | null>(null)
  // #1323: el `updated_at` contra el que guarda la edición, tal como vino del
  // server. Es un ref porque el modal puede guardar dos veces sin cerrarse (un
  // guardado a medias): la segunda va contra lo que dejó la primera.
  const versionEdicion = useRef<string | null>(null)
  // La edición con renglones guarda en dos pasos: `onSaveItems` y después, siempre,
  // `onSave` (fechas y notas). Las dos invalidaban la lista y la familia recorridos*,
  // y la primera lectura salía antes de que el segundo paso guardara. Ahora el
  // primer paso sólo deja esta marca y el segundo invalida una vez, también si falla.
  const renglonesSinRefrescar = useRef(false)
  const [pedidoParaSalvedad, setPedidoParaSalvedad] = useState<PedidoDB | null>(null)
  // #1700: lo que contestó el server en el último guardado de salvedades del modal de entrega,
  // para que el aviso diga si quedaron resueltas (las de la oficina nacen resueltas).
  const ultimasSalvedadesRef = useRef<RegistrarSalvedadResult[]>([])
  // #1204: un pedido sin chofer pregunta quién lo repartió en la misma pantalla
  // de entrega. Con saldo, adentro de ModalPagoPedido; ya pagado o parada de
  // cambio, en ModalQuienRepartio, que es la confirmación con chofer y fecha.
  const [pedidoSinChofer, setPedidoSinChofer] = useState<PedidoDB | null>(null)
  // #833: nota de crédito de venta sobre un pedido entregado.
  const [pedidoParaNotaCredito, setPedidoParaNotaCredito] = useState<PedidoDB | null>(null)
  const [pedidoCancelando, setPedidoCancelando] = useState<PedidoDB | null>(null)
  // #1760: anular una salvedad desde el detalle del pedido (sólo admin).
  const [salvedadAnular, setSalvedadAnular] = useState<SalvedadItemDBExtended | null>(null)
  const anularSalvedadMut = useAnularSalvedadMutation()
  const anularSalvedadSoloMarcaMut = useAnularSalvedadSoloMarcaMutation()
  const [pedidoNotasEditando, setPedidoNotasEditando] = useState<PedidoDB | null>(null)
  const [guardando, setGuardando] = useState(false)
  // Estado de "entrega con pago pendiente" (declarado aca para poder
  // resetearlo en useResetOnSucursalChange junto al resto de modales).
  const [pedidoEntregaConPago, setPedidoEntregaConPago] = useState<PedidoDB | null>(null)
  // #1721: el cobro de la boleta de un empleado ofrece «Adelanto de sueldo», como la ficha del
  // cliente. Lo carga sólo admin o encargado (la RPC rechaza al resto) y no en la entrega del chofer.
  const { data: clientePagoEsEmpleado } = useClienteAdmiteAdelantoQuery(
    pedidoPago && !pedidoEntregaConPago && (isAdmin || isEncargado) ? pedidoPago.cliente_id : null,
  )

  // Cerrar todos los modales al cambiar de sucursal: evita que queden con
  // datos de la sucursal anterior (hooks legacy con estado local que no se
  // invalidan con queryClient.invalidateQueries).
  useResetOnSucursalChange(() => {
    setModalPedidoOpen(false)
    setModalHistorialOpen(false)
    setModalEditarOpen(false)
    setModalExportarPDFOpen(false)
    setModalOptimizarRutaOpen(false)
    setCambioEnRutaOpen(false)
    setRutaMultiResultado(null)
    armadoRef.current++
    setRutaSinGuardar(null)
    limpiarRuta()
    setModalEntregaSalvedadOpen(false)
    setModalEntregasMasivasOpen(false)
    setModalCancelarOpen(false)
    setModalPagosMasivosOpen(false)
    setModalEntregaYPagoMasivosOpen(false)
    setModalNotasOpen(false)
    setModalPagoPedidoOpen(false)
    setModalMarcarVisitaOpen(false)
    setModalVisitasHoyOpen(false)
    setPedidoPago(null)
    setPedidoHistorial(null)
    setPedidoEditando(null)
    setPedidoParaSalvedad(null)
    setPedidoParaNotaCredito(null)
    setPedidoCancelando(null)
    setPedidoNotasEditando(null)
    setPedidoEntregaConPago(null)
    setConfirmConfig({ visible: false })
  })

  // Nuevo pedido form state
  const [nuevoPedido, setNuevoPedido] = useState({
    clienteId: '',
    items: [] as Array<{ productoId: string; cantidad: number; precioUnitario: number }>,
    notas: '',
    formaPago: 'efectivo',
    estadoPago: 'pendiente',
    montoPagado: 0,
    fecha: fechaLocalISO(),
    tipoFactura: 'ZZ' as TipoComprobanteVenta,
    fechaEntregaProgramada: undefined as string | undefined,
    preventistaId: undefined as string | undefined,
    // #1656 (D4a): excepción de ESTA venta, sólo admin. Ver `excepcionesDelPedido`.
    excepcionMinimo: false,
    excepcionEnvio: false,
    excepcionMotivo: '',
  })

  // frv-B1 (tanda 6): el formulario del alta nace al montar la pantalla. Abierta de un día para el
  // otro, «Nuevo pedido» cargaba la fecha de ayer: al abrirlo, uno todavía en blanco toma hoy.
  useEffect(() => {
    if (!modalPedidoOpen) return
    setNuevoPedido(prev => formularioAltaAlAbrir(prev, fechaLocalISO()))
  }, [modalPedidoOpen])

  // INF-1 (tanda 6): Realtime sólo publica `pedidos`; nada refresca el stock de una pantalla que
  // se queda abierta. Al abrir el alta o la edición se relee el catálogo si su copia tiene más de
  // un minuto, para que un stock cacheado en 0 no deje un producto sin poder elegirse (ni uno
  // que ya no tiene stock se ofrezca). Se lee de refs: lo que dispara es la apertura, no el dato.
  const productosActualizadosAtRef = useRef(productosActualizadosAt)
  const refetchProductosRef = useRef(refetchProductos)
  // La ref se pone al día en el commit, no durante el render (react-hooks/refs, #1772): el layout
  // effect corre antes que cualquier efecto y que cualquier handler, que es donde se lee.
  useLayoutEffect(() => {
    productosActualizadosAtRef.current = productosActualizadosAt
    refetchProductosRef.current = refetchProductos
  })
  useEffect(() => {
    if (!modalPedidoOpen && !modalEditarOpen) return
    if (catalogoDebeRelerse(productosActualizadosAtRef.current, Date.now())) {
      void refetchProductosRef.current?.()
    }
  }, [modalPedidoOpen, modalEditarOpen])

  // Override del regalo al crear (solo admin). promoId -> partes elegidas: una
  // parte cambia el producto; dos o más reparten el regalo en sabores.
  const [regalosOverride, setRegalosOverride] = useState<Record<string, RegaloOverride>>({})

  // Promos quitadas a mano al crear el pedido (admin/preventista/encargado).
  // Guarda {id, nombre} para mostrar la fila "quitada" y restaurar sin re-resolver.
  const [promosEliminadas, setPromosEliminadas] = useState<Array<{ promoId: string; promoNombre: string }>>([])
  const promosEliminadasSet = useMemo(() => new Set(promosEliminadas.map(p => p.promoId)), [promosEliminadas])

  /**
   * D56 (1563-b7, #1563): el alta que falló por la red con la clave en duda. La
   * pantalla ofrece guardarla en la cola con esa misma clave (`ofrecerColaTrasFallo`);
   * no se encola sola. Guarda el GPS del intento y la huella del contenido: si el
   * formulario cambia, la oferta deja de valer (sería otro pedido).
   */
  const [altaParaCola, setAltaParaCola] = useState<{
    gps: GpsResult | null
    motivoOmision?: string
    /** La clave en duda del intento que falló: la cola va con ésa. */
    claveId: string
    /** `huellaDeOfertaCola` del intento: el pedido sin lo que la cola descarta (el cobro). */
    huella: string
  } | null>(null)

  // D57 / H1 de la revisión de B12a: con un alta o un cobro en vuelo, o con la
  // oferta de la cola en pantalla, la actualización obligatoria no recarga encima.
  useTrabajoEnCurso(guardando, 'alta o cobro en curso')
  useTrabajoEnCurso(altaParaCola !== null, 'alta sin confirmar (oferta de la cola)')

  /** Deja el formulario del alta en blanco. La clave del alta la maneja quien llama. */
  const limpiarFormularioAlta = useCallback(() => {
    setAltaParaCola(null)
    setNuevoPedido({
      clienteId: '', items: [], notas: '',
      formaPago: 'efectivo', estadoPago: 'pendiente', montoPagado: 0,
      fecha: fechaLocalISO(),
      tipoFactura: 'ZZ' as TipoComprobanteVenta,
      fechaEntregaProgramada: undefined,
      preventistaId: undefined,
      excepcionMinimo: false,
      excepcionEnvio: false,
      excepcionMotivo: '',
    })
    setRegalosOverride({})
    setPromosEliminadas([])
  }, [])

  /** El alta terminó (se creó, o ya había entrado): la próxima es otra intención. Ver `altaIdRef`. */
  const resetNuevoPedido = useCallback(() => {
    limpiarFormularioAlta()
    fijarAltaId(null)
  }, [limpiarFormularioAlta, fijarAltaId])

  /**
   * Cerrar el alta sin crearla (la X, Escape). VTA-1 (#1543): si el último intento
   * quedó en duda, la clave no se tira sin preguntar. Se le pregunta al servidor
   * como al recargar (INF-6): si entró, se avisa con el número para que no se
   * cargue de nuevo; si no entró, se olvida; si no contesta, queda apartada y la
   * próxima alta pasa por `pasoDeAlta` (con el mismo contenido la reusa; con otro,
   * del mismo cliente, pregunta antes de acuñar; de otro cliente, no la espera).
   */
  const cerrarAlta = useCallback(() => {
    setModalPedidoOpen(false)
    limpiarFormularioAlta()
    const clave = altaIdRef.current
    fijarAltas(null, apartadasTrasEnviar(clave, altasApartadasRef.current))
    if (clave?.enDuda) resolverAltaEnDuda(clave, mensajeAltaCerradaQueEntro)
  }, [limpiarFormularioAlta, fijarAltas, resolverAltaEnDuda])

  /**
   * La clave con la que va este intento, o null si no hay que crear nada: la
   * anterior ya había entrado (se cierra el alta) o no se pudo preguntar (el
   * formulario queda como está). En los dos casos ya se avisó.
   */
  const acuniarIdDeAlta = useCallback(async (
    huella: string,
    clienteId: string,
    declaraCobro: boolean,
  ): Promise<string | null> => {
    const previa = altaIdRef.current
    const paso = pasoDeAlta(previa, huella, clienteId, altasApartadasRef.current)
    if (paso.paso === 'enviar') {
      fijarAltas(paso.clave, apartadasTrasEnviar(previa, altasApartadasRef.current, paso.clave))
      return paso.clave.id
    }
    const decision = decidirTrasVerificar(
      verificacionConfiable(await verificarClaveDeAlta(paso.anterior.id), paso.anterior),
      huella,
      clienteId,
    )
    if (decision.paso === 'esperar_senal') {
      notify.warning(MENSAJE_ALTA_SIN_VERIFICAR, { persist: true })
      return null
    }
    // Entró o no entró: la anterior ya no está en duda y se olvida. La del
    // formulario, si era otra y quedó en duda, se aparta.
    const actual = altaIdRef.current
    const sinAnterior = altasApartadasRef.current.filter(a => a.id !== paso.anterior.id)
    const formulario = actual?.id === paso.anterior.id ? null : actual
    if (decision.paso === 'enviar') {
      fijarAltas(decision.clave, apartadasTrasEnviar(formulario, sinAnterior, decision.clave))
      return decision.clave.id
    }
    // Entró: como un alta exitosa (lista, stock, saldo y cupos al día), pero sin
    // decir que se guardó lo editado.
    limpiarFormularioAlta()
    fijarAltas(null, apartadasTrasEnviar(formulario, sinAnterior))
    setModalPedidoOpen(false)
    for (const queryKey of [['pedidos'], ['productos'], ['clientes'], ['promociones']]) {
      void queryClient.invalidateQueries({ queryKey })
    }
    notify.warning(mensajeAltaQueYaHabiaEntrado(decision.pedidoId, declaraCobro), { persist: true })
    return null
  }, [fijarAltas, limpiarFormularioAlta, notify, queryClient])

  /**
   * Manda el alta marcando la clave en duda mientras viaja; si falla, queda en
   * duda o no según el error (`enDudaTrasFallo`). Si sale bien queda en duda
   * igual: el pedido existe, y si algo después del alta falla y el formulario
   * no se limpia, un cambio no puede acuñar otra clave sin preguntar.
   */
  const mandarAlta = useCallback(async (input: Parameters<typeof crearPedido.mutateAsync>[0]) => {
    const clave = altaIdRef.current
    const enDudaAntes = clave?.enDuda === true
    // `intentoEn` (M5, #1603): mientras el intento pueda seguir corriendo en el
    // servidor, un «no entró» no se cree (`verificacionConfiable`).
    if (clave && clave.id === input.offlineId) fijarAltaId({ ...clave, enDuda: true, intentoEn: Date.now() })
    // H3 (revisión de B12a): con señal que no pasa datos el `fetch` puede quedar
    // colgado y la oferta de la cola (D56) no aparecer nunca. Con plazo, el corte es
    // «sin respuesta» (`PlazoDeRedVencido`): la clave queda en duda y se ofrece la
    // cola. Un alta cortada PUEDE haber entrado: la clave sigue protegiendo igual.
    const alta = conPlazoDeRed(
      signal => crearPedido.mutateAsync({ ...input, signal }),
      PLAZO_ALTA_DIRECTA_MS,
    )
    // El fallo sigue su camino al llamador (el `await` de abajo): acá sólo se
    // anota si la clave queda en duda, antes de que el llamador lo vea.
    alta.catch((e: unknown) => {
      const actual = altaIdRef.current
      if (actual && actual.id === input.offlineId) {
        fijarAltaId({ ...actual, enDuda: enDudaTrasFallo(enDudaAntes, e), intentoEn: Date.now() })
      }
    })
    return await alta
  }, [crearPedido, fijarAltaId])

  // Admin elige el producto del regalo de una promo al crear el pedido, o lo
  // reparte en varios sabores. Cada parte se persiste como una línea de
  // bonificación de la misma promo; el RPC ajusta el stock por línea (modo A
  // descuenta el producto elegido; modo Fracción su contenedor por sabor).
  // El modal manda las partes completas de la promo, también los borradores
  // (una fila sin producto, una suma que todavía no cierra): `orquestarPrecios`
  // no aplica un reparto que no cierra y lo informa en `regalosInvalidos`.
  const handleCambiarRegaloCreacion = useCallback((promoId: string, partes: ParteReparto[]) => {
    setRegalosOverride(prev => ({
      ...prev,
      [String(promoId)]: {
        partes: partes.map(parte => ({
          productoId: String(parte.productoId ?? ''),
          cantidad: Number(parte.cantidad),
          descripcionRegalo: productos.find(p => String(p.id) === String(parte.productoId))?.nombre,
        })),
      },
    }))
  }, [productos])

  // Quitar una promo del pedido en creación. La confirmación se muestra DENTRO
  // de ModalPedido (Radix Dialog modal); una confirmación disparada desde acá
  // quedaba detrás del overlay y era inalcanzable, así que la quita fallaba en
  // silencio. Este callback recibe la orden ya confirmada y solo la aplica.
  const handleEliminarPromoCreacion = useCallback((promoId: string, promoNombre: string) => {
    setPromosEliminadas(prev =>
      prev.some(p => p.promoId === promoId) ? prev : [...prev, { promoId, promoNombre }],
    )
  }, [])

  const handleRestaurarPromoCreacion = useCallback((promoId: string) => {
    setPromosEliminadas(prev => prev.filter(p => p.promoId !== promoId))
  }, [])

  // El cliente del pedido en armado: el hook lo necesita para la tercera capa
  // de precio (descuento general / por categoría), que antes se aplicaba suelta
  // recién al confirmar.
  const clienteNuevoPedido = useMemo(
    () => clientes.find(c => String(c.id) === String(nuevoPedido.clienteId)),
    [clientes, nuevoPedido.clienteId],
  )
  const {
    itemsFinales,
    preciosResueltos,
    lineasConCombos,
    totalConCombos,
    descuentoClientePct,
    descuentoPorCategoria,
    regalosInvalidos,
    promoMap,
    datosPrecio,
  } = usePromocionPedido(
    // Con override del regalo elegido por el admin y las promos que el usuario
    // haya quitado a mano. `preciosResueltos` se usa además para etiquetar el
    // origen del precio de cada ítem al guardar (mig 148/149): es lo único que
    // sabe si el precio lo fijó una escala mayorista y cuál.
    nuevoPedido.items,
    // #1152: las promos de la fecha del pedido topada a hoy, como el server
    // (regalo_fuera_de_promo). Es este llamado, no el del modal, el que arma
    // lo que se guarda y lo que se encola.
    fechaReferenciaPromo(nuevoPedido.fecha),
    regalosOverride,
    promosEliminadasSet,
    { cliente: clienteNuevoPedido, productos },
    // #1191: un vale blanco no lleva combos (lo precia el server a costo).
    { habilitados: !esTipoVB(nuevoPedido.tipoFactura || 'ZZ'), promosFallanConDato: false },
  )
  // FRV-1 (#1559): el modal ya bloquea Confirmar, pero el que arma lo que se guarda y se
  // encola es este llamado: si la consulta cae entre el clic y el guardado (o el alta viene
  // de otro camino), no se confirma a precio de lista. Un error de refetch con dato en memoria
  // no bloquea, como en el modal. Sin señal sí se encola: viaja con el precio que calculó el
  // teléfono y el server sólo valida piso y techo. Un vale blanco se precia a costo y no usa nada de esto.
  const motivoDatosAlta = esTipoVB(nuevoPedido.tipoFactura || 'ZZ')
    ? null
    : motivoDatosDePrecio(datosPrecio, { bloqueaSinSenal: false })
  // Sin señal, la validación de stock necesita saber si el regalo de cada promo
  // mueve stock (#961): se sella en la línea al encolar.
  const regaloMueveStockPorPromo = useMemo(() => indexarRegaloMueveStock(promoMap), [promoMap])

  // =========================================================================
  // VistaPedidos handlers
  // =========================================================================

  const handleBusquedaChange = useCallback((value: string) => {
    cambiarBusqueda({ busqueda: value })
    setPaginaActual(1)
  }, [cambiarBusqueda, setPaginaActual])

  const handleFiltrosChange = useCallback((nuevosFiltros: Partial<FiltrosPedidosState>) => {
    cambiarFiltros(nuevosFiltros)
    setPaginaActual(1)
  }, [cambiarFiltros, setPaginaActual])

  const handlePageChange = useCallback((page: number) => {
    setPaginaActual(page)
  }, [setPaginaActual])

  const handleLimpiarFiltros = useCallback(() => {
    limpiarBusqueda()
    limpiarFiltros()
    setPaginaActual(1)
  }, [limpiarBusqueda, limpiarFiltros, setPaginaActual])

  // `pedidoEntregaConPago` se declara arriba (junto al resto de estado de
  // modales) para entrar en el reset de useResetOnSucursalChange.
  // Marca el flujo "marcar entregado":
  //   - Pedido ya pagado totalmente → confirm simple.
  //   - Saldo pendiente → abrir ModalPagoPedido en modoEntregaTransportista
  //     para cobrar o entregar sin pago en el mismo gesto.

  // Cargar pagos previos del pedido seleccionado para mostrar en el modal de pago.
  // Definido antes de handleMarcarEntregado porque este lo invoca al abrir el modal.
  // 01-1: sólo escribe la última consulta del pedido que está abierto. Lo que llega tarde de otro
  // (la señal lenta, o anular un pago y pasar a otra boleta) se descarta entero: los pagos, el
  // «cargando» y el «falló».
  const refreshPagosPedido = useCallback(async (pedidoId: string) => {
    if (cobroAbiertoRef.current.pedidoId !== pedidoId) return
    const mia = ++cobroAbiertoRef.current.consulta
    const vigente = (): boolean => mia === cobroAbiertoRef.current.consulta
    setLoadingPagosPrevios(true)
    try {
      const previos = await fetchPagosPedido(pedidoId)
      if (!vigente()) return
      setPagosPreviosFallaron(previos === null)
      if (previos !== null) setPagosPreviosPedido(previos)
    } finally {
      if (vigente()) setLoadingPagosPrevios(false)
    }
  }, [fetchPagosPedido])

  // El único lugar que abre el cobro: fija de qué pedido es ANTES de pedir sus pagos. Abrirlo por
  // otro lado dejaría la carga descartada.
  const abrirCobro = useCallback(async (pedido: PedidoDB) => {
    cobroAbiertoRef.current.pedidoId = String(pedido.id)
    setPedidoPago(pedido)
    setPagosPreviosPedido([])
    setPagosPreviosFallaron(false)
    setModalPagoPedidoOpen(true)
    await refreshPagosPedido(String(pedido.id))
  }, [refreshPagosPedido])

  const continuarEntrega = useCallback(async (pedido: PedidoDB) => {
    // Parada de cambio/devolución (canal='cambio'): al completarla se ajusta
    // el stock y se marca el pedido entregado en UNA llamada
    // (completar_cambio_de_parada, idempotente; #1677). No hay cobro (total 0).
    // #1343: la RPC recibe el chofer y el día de la entrega y no aplica nada si
    // esa rendición ya fue controlada.
    if (pedido.canal === 'cambio') {
      setConfirmConfig({
        visible: true, titulo: 'Confirmar cambio/devolución',
        mensaje: `¿Confirmar el cambio/devolución del pedido #${pedido.id}? Se ajustará el stock.`,
        tipo: 'success',
        campoFecha: campoFechaEntrega({ esAdmin: isAdmin, diasAtras: politicas.diasAtrasFechaPedido }),
        onConfirm: async (fechaEntrega?: string) => {
          try {
            await completarCambioParadaMut.mutateAsync({
              pedidoId: String(pedido.id),
              transportistaId: pedido.transportista_id ?? null,
              fecha: fechaEntrega || fechaLocalISO(),
            })
            notify.success('Cambio/devolución completado')
          } catch (e) { notify.error((e as Error).message) }
          setConfirmConfig({ visible: false })
        },
      })
      return
    }
    if (pedido.estado_pago === 'pagado') {
      setConfirmConfig({
        visible: true, titulo: 'Confirmar entrega',
        mensaje: `¿Confirmar entrega del pedido #${pedido.id}?`, tipo: 'success',
        // La fecha es editable porque lo habitual es marcar hoy las entregas de
        // ayer: con la fecha fija en hoy, la rendición del día del reparto
        // quedaba vacía y la del día que se cargó, inflada.
        campoFecha: campoFechaEntrega({ esAdmin: isAdmin, diasAtras: politicas.diasAtrasFechaPedido }),
        onConfirm: async (fechaEntrega?: string) => {
          try {
            await cambiarEstado.mutateAsync({ pedidoId: pedido.id, nuevoEstado: 'entregado', fechaEntrega })
            notify.success('Pedido entregado')
          } catch (e) { notify.error((e as Error).message) }
          setConfirmConfig({ visible: false })
        },
      })
      return
    }
    // Saldo pendiente: abrir modal de pago en modo entrega
    setPedidoEntregaConPago(pedido)
    await abrirCobro(pedido)
  }, [cambiarEstado, notify, abrirCobro, completarCambioParadaMut, isAdmin, politicas.diasAtrasFechaPedido])

  const handleMarcarEntregado = useCallback(async (pedido: PedidoDB) => {
    // Sin chofer y sin cobro de por medio: la confirmación trae el chofer. Con
    // saldo, lo pide el modal de pago (pedirChofer).
    if (necesitaElegirChofer(pedido) && (pedido.canal === 'cambio' || pedido.estado_pago === 'pagado')) {
      setPedidoSinChofer(pedido)
      return
    }
    await continuarEntrega(pedido)
  }, [continuarEntrega])

  const handleConfirmarEntregaConChofer = useCallback(async (eleccion: EleccionChofer, fechaEntrega: string) => {
    const pedido = pedidoSinChofer
    if (!pedido) return
    try {
      if (pedido.canal === 'cambio') {
        // El cambio y la entrega van juntos (#1677): si la entrega no entra, el stock no se mueve.
        await completarCambioParadaMut.mutateAsync({
          pedidoId: String(pedido.id),
          transportistaId: eleccion.tipo === 'chofer' ? eleccion.transportistaId : null,
          retiroDeposito: eleccion.tipo === 'retiro',
          fecha: fechaEntrega,
        })
      } else {
        await cambiarEstado.mutateAsync({
          pedidoId: pedido.id, nuevoEstado: 'entregado', fechaEntrega, ...datosDeEntrega(eleccion),
        })
      }
      setPedidoSinChofer(null)
      notify.success(pedido.canal === 'cambio' ? 'Cambio/devolución completado' : 'Pedido entregado')
    } catch (e) { notify.error((e as Error).message) }
  }, [pedidoSinChofer, completarCambioParadaMut, cambiarEstado, notify])

  const handleAnularSalvedad = useCallback((pedido: PedidoDB, resumen: PedidoSalvedadResumen) => {
    if (!puedeAnularSalvedad(perfil?.rol)) return
    const item = pedido.items?.find(i => String(i.producto_id) === String(resumen.producto_id))
    setSalvedadAnular({
      id: resumen.id,
      pedido_id: String(pedido.id),
      pedido_item_id: item?.id != null ? String(item.id) : (null as unknown as string),
      producto_id: resumen.producto_id,
      cantidad_original: 0,
      cantidad_afectada: resumen.cantidad_afectada,
      cantidad_entregada: 0,
      motivo: resumen.motivo as SalvedadItemDBExtended['motivo'],
      monto_afectado: resumen.monto_afectado,
      precio_unitario: item?.precio_unitario ?? 0,
      estado_resolucion: resumen.estado_resolucion as SalvedadItemDBExtended['estado_resolucion'],
      // El resumen no dice si devolvió stock: el modal sólo lo usa para un renglón del aviso.
      stock_devuelto: false,
      reportado_por: '',
      es_bonificacion: item?.es_bonificacion ?? false,
      producto_nombre: item?.producto?.nombre,
      cliente_nombre: pedido.cliente?.nombre_fantasia,
    })
  }, [perfil?.rol])

  const handleDesmarcarEntregado = useCallback((pedido: PedidoDB) => {
    const aviso = avisoSalvedadesVigentes(pedido.salvedades)
    if (aviso) { notify.warning(aviso); return }
    setConfirmConfig({
      visible: true, titulo: 'Revertir entrega',
      mensaje: `¿Revertir entrega del pedido #${pedido.id}?`, tipo: 'warning',
      onConfirm: async () => {
        try {
          await cambiarEstado.mutateAsync({
            pedidoId: pedido.id,
            nuevoEstado: pedido.transportista_id ? 'asignado' : 'pendiente',
          })
          notify.warning('Pedido revertido')
        } catch (e) { notify.error((e as Error).message) }
        setConfirmConfig({ visible: false })
      },
    })
  }, [cambiarEstado, notify])

  const handleMarcarEnPreparacion = useCallback((pedido: PedidoDB) => {
    setConfirmConfig({
      visible: true, titulo: 'Marcar en preparación',
      mensaje: `¿Marcar pedido #${pedido.id} como "En preparación"?`, tipo: 'success',
      onConfirm: async () => {
        try {
          await cambiarEstado.mutateAsync({ pedidoId: pedido.id, nuevoEstado: 'en_preparacion' })
          notify.success('Pedido en preparación')
        } catch (e) { notify.error((e as Error).message) }
        setConfirmConfig({ visible: false })
      },
    })
  }, [cambiarEstado, notify])

  const handleVolverAPendiente = useCallback((pedido: PedidoDB) => {
    setConfirmConfig({
      visible: true, titulo: 'Volver a pendiente',
      mensaje: `¿Volver el pedido #${pedido.id} a estado "Pendiente"? Si está en una ruta activa, se quitará de ella.`, tipo: 'warning',
      onConfirm: async () => {
        try {
          // Una sola RPC (#1313): suelta el chofer, lo deja pendiente y lo saca
          // de la(s) ruta(s) en curso, así reaparece limpio en "Armar ruta".
          await volverAPendienteMut.mutateAsync({ pedidoId: pedido.id })
          notify.warning('Pedido vuelto a pendiente')
        } catch (e) { notify.error((e as Error).message) }
        setConfirmConfig({ visible: false })
      },
    })
  }, [volverAPendienteMut, notify])

  const handleVerHistorial = useCallback(async (pedido: PedidoDB) => {
    // Lo que llega tarde del historial de otro pedido se descarta entero (01-1).
    const mia = ++consultaHistorialRef.current
    const vigente = (): boolean => mia === consultaHistorialRef.current
    setPedidoHistorial(pedido)
    setModalHistorialOpen(true)
    setCargandoHistorial(true)
    setErrorHistorial(null)
    const MENSAJE_SIN_CONEXION = 'Sin conexión: no se pudo cargar el historial del pedido. Revisá la señal e intentá de nuevo.'
    try {
      const { data, error } = await supabase
        .from('pedido_historial').select('*')
        .eq('pedido_id', pedido.id)
        .order('created_at', { ascending: false })
        // Las filas de una misma transacción empatan en created_at (es la hora de
        // inicio): el id dice en qué orden entraron, y el total entra antes que el
        // estado de pago que causa (#1473).
        .order('id', { ascending: false })
      if (!vigente()) return
      // FRV-4 (#1559): con la consulta caída `data` es null y el modal decía «No hay
      // cambios registrados»: un pedido con historial parecía no tenerlo.
      if (error) {
        setErrorHistorial(errorDeSupabase(error, MENSAJE_SIN_CONEXION).message)
        setHistorialCambios([])
        return
      }
      const filas = (data || []) as Array<Record<string, unknown>>
      // Resolver usuario_id → nombre: la tabla guarda solo el id y el modal
      // muestra `cambio.usuario?.nombre` (si no, "Sistema"). Mismo patrón que
      // fetchAllFilteredPedidos. Sin esto, todo el historial salía como "Sistema".
      const usuarioIds = Array.from(
        new Set(filas.map(f => f.usuario_id).filter(Boolean)),
      ) as string[]
      let perfilesMap: Record<string, { nombre: string }> = {}
      if (usuarioIds.length > 0) {
        const { data: perfiles, error: errorPerfiles } = await supabase
          .from('perfiles').select('id, nombre').in('id', usuarioIds)
        if (!vigente()) return
        // Sin los nombres, todos los cambios salían como «Sistema»: mejor el error.
        if (errorPerfiles) {
          setErrorHistorial(errorDeSupabase(errorPerfiles, MENSAJE_SIN_CONEXION).message)
          setHistorialCambios([])
          return
        }
        if (perfiles) {
          perfilesMap = Object.fromEntries(
            (perfiles as Array<{ id: string; nombre: string }>).map(p => [p.id, { nombre: p.nombre }]),
          )
        }
      }
      setHistorialCambios(filas.map(f => ({
        ...f,
        usuario: f.usuario_id ? (perfilesMap[f.usuario_id as string] ?? null) : null,
      })))
    } catch (e) {
      if (!vigente()) return
      setErrorHistorial(errorDeSupabase(e, MENSAJE_SIN_CONEXION).message)
      setHistorialCambios([])
    } finally { if (vigente()) setCargandoHistorial(false) }
  }, [])

  const handleEditarPedido = useCallback((pedido: PedidoDB) => {
    // Un vale blanco no se edita (ni ítems ni cliente): se cancela y se recarga.
    // El menú ya no lo ofrece; esto cubre cualquier otro camino.
    if (esTipoVB(pedido.tipo_factura)) {
      notify.warning(MENSAJE_VB_NO_SE_EDITA)
      return
    }
    // #1760: con una salvedad vigente la edición se rechaza en el server; se anula primero.
    const avisoSalvedades = avisoSalvedadesVigentes(pedido.salvedades)
    if (avisoSalvedades) {
      notify.warning(avisoSalvedades)
      return
    }
    versionEdicion.current = pedido.updated_at ?? null
    setPedidoEditando(pedido)
    renglonesSinRefrescar.current = false
    setModalEditarOpen(true)
  }, [notify])

  const handleEditarNotas = useCallback((pedido: PedidoDB) => {
    setPedidoNotasEditando(pedido)
    setModalNotasOpen(true)
  }, [])

  const handleGuardarNotas = useCallback(async (notas: string) => {
    if (!pedidoNotasEditando) return
    setGuardando(true)
    try {
      const { error } = await supabase.from('pedidos').update({ notas }).eq('id', pedidoNotasEditando.id)
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que las observaciones se guardaron. Revisá antes de reintentar.')
      queryClient.invalidateQueries({ queryKey: ['pedidos'] })
      setModalNotasOpen(false)
      setPedidoNotasEditando(null)
      notify.success('Observaciones actualizadas')
    } catch (e) { notify.error((e as Error).message) }
    setGuardando(false)
  }, [pedidoNotasEditando, notify, queryClient])

  const handleMarcarEntregadoConSalvedad = useCallback((pedido: PedidoDB) => {
    // #1700: el aviso de esta entrega mira sólo lo que se guarde en este modal, no lo de otro
    // pedido ni lo de una salvedad suelta (la vista del chofer usa el mismo guardado).
    ultimasSalvedadesRef.current = []
    setPedidoParaSalvedad(pedido)
    setModalEntregaSalvedadOpen(true)
  }, [])

  const handleCancelarPedido = useCallback((pedido: PedidoDB) => {
    // Si el pedido ya tiene plata cobrada, avisar ANTES qué pasa con ella. Desde la 479 (#1512,
    // COB-1) la cancelación libera el cobro como saldo a favor del cliente y lo aplica FIFO a
    // sus otras boletas impagas; el pedido cancelado ya no tiene pagos que anular (FRV-3, tanda 6).
    // Un vale blanco tiene monto_pagado = total sin un solo pago (saldado por
    // naturaleza): el aviso de "tiene $X cobrados" sería falso.
    const cobrado = esTipoVB(pedido.tipo_factura) ? 0 : Number(pedido.monto_pagado ?? 0)
    if (cobrado > 0) {
      setConfirmConfig({
        visible: true, tipo: 'warning', titulo: 'El pedido tiene pagos registrados',
        mensaje: mensajeCancelarConCobro(cobrado, pedido.pagos, formatPrecio),
        onConfirm: () => {
          setConfirmConfig({ visible: false })
          setPedidoCancelando(pedido)
          setModalCancelarOpen(true)
        },
      })
      return
    }
    setPedidoCancelando(pedido)
    setModalCancelarOpen(true)
  }, [])

  const handleConfirmarCancelacion = useCallback(async (motivo: string, tipo?: string) => {
    if (!pedidoCancelando) return
    setGuardando(true)
    try {
      await cancelarPedidoMut.mutateAsync({ pedidoId: pedidoCancelando.id, motivo, usuarioId: user?.id, tipo })
      setModalCancelarOpen(false)
      setPedidoCancelando(null)
      // #827: con 'falta_stock' la mercaderia no vuelve al stock (se merma).
      notify.success(mensajeCancelacion(tipo))
    } catch (e) { notify.error((e as Error).message) }
    setGuardando(false)
  }, [pedidoCancelando, cancelarPedidoMut, user, notify])

  // Sólo admin (el menú lo ofrece con puedeRevertirCancelacion y la RPC lo valida
  // de nuevo): la confirmación dice qué vuelve y el aviso qué volvió.
  const handleRevertirCancelacion = useCallback((pedido: PedidoDB) => {
    setConfirmConfig({
      visible: true, titulo: 'Revertir cancelación',
      mensaje: mensajeConfirmarRevertirCancelacion(pedido), tipo: 'warning',
      onConfirm: async () => {
        try {
          const r = await revertirCancelacionMut.mutateAsync({ pedidoId: pedido.id, usuarioId: user?.id })
          notify.success(mensajeCancelacionRevertida(r))
        } catch (e) { notify.error((e as Error).message) }
        setConfirmConfig({ visible: false })
      },
    })
  }, [revertirCancelacionMut, user, notify])

  const handleEntregasMasivas = useCallback(async (transportistaId: string, pedidoIds: string[], fechaEntrega: string) => {
    setGuardando(true)
    try {
      const n = await entregasMasivas.mutateAsync({ pedidoIds, transportistaId, fecha: fechaEntrega })
      setModalEntregasMasivasOpen(false)
      notify.success(`${n} pedido${n !== 1 ? 's' : ''} marcado${n !== 1 ? 's' : ''} como entregado${n !== 1 ? 's' : ''}`)
      // #1318: la RPC saltea lo que ya estaba entregado, lo dado de baja y los canjes.
      if (n < pedidoIds.length) notify.warning(avisoNoEntregados(pedidoIds.length - n))
    } catch (e) { notify.error('Error en entregas masivas: ' + (e as Error).message) }
    setGuardando(false)
  }, [entregasMasivas, notify])

  const handlePagosMasivos = useCallback(async (formaPago: string, pedidoIds: string[], fechaPago: string, cobradoPor?: string | null) => {
    setGuardando(true)
    try {
      // T4: quién cobró es parte del cobro (otra caja, otro cobro).
      const huella = `pagos|${fechaPago}|${formaPago}|${[...pedidoIds].sort().join(',')}${cobradoPor ? `|${cobradoPor}` : ''}`
      const cobrados = await pagosMasivos.mutateAsync({
        pedidoIds, formaPago, fecha: fechaPago, cobradoPor,
        // Mismo lote + misma forma + misma fecha = el mismo cobro. Un reintento
        // tras un error de red no vuelve a cobrarlo (mig 167).
        clientRequestId: requestIdMasivo(huella),
      })
      // Salió bien: un cobro igual después es otro cobro (COB-F-5), no un replay.
      requestIdMasivo.olvidar([huella])
      setModalPagosMasivosOpen(false)
      // 1559-b12 (#1559): lo que cobró el server, no los ids enviados.
      notify.success(mensajeCobroMasivo(cobrados))
      const aviso = avisoNoCobrados(pedidoIds.length, cobrados)
      if (aviso) notify.warning(aviso)
    } catch (e) { notify.error('Error en pagos masivos: ' + (e as Error).message) }
    setGuardando(false)
  }, [pagosMasivos, notify, requestIdMasivo])

  const handleEntregaYPagoMasivos = useCallback(async (
    transportistaId: string,
    formaPago: string,
    ids: { idsEntregar: string[]; idsCobrar: string[] },
    fecha: string,
    cobradoPor?: string | null,
  ) => {
    setGuardando(true)
    try {
      const huella = `${fecha}|${formaPago}|${transportistaId}`
      // Quién cobró las ya entregadas es parte de ese cobro (otra caja, otro cobro), como en Pagos Masivos.
      const huellaCobrar = `cobrar|${huella}|${[...ids.idsCobrar].sort().join(',')}${cobradoPor ? `|${cobradoPor}` : ''}`
      const huellaEntregar = `entregar|${huella}|${[...ids.idsEntregar].sort().join(',')}`
      const resultado = await entregaYPagoMasivos.mutateAsync({
        ...ids, transportistaId, formaPago, fecha, cobradoPor,
        // Son dos RPCs distintas dentro de la misma mutation: un UUID cada una.
        clientRequestIdCobrar: requestIdMasivo(huellaCobrar),
        clientRequestIdEntregar: requestIdMasivo(huellaEntregar),
      })
      // Sólo si salieron los dos pasos: si uno falló, el reintento tiene que
      // llevar la misma clave del que ya entró. Un cobro igual después de un éxito
      // es otro cobro (COB-F-5).
      if (!resultado.error) requestIdMasivo.olvidar([huellaCobrar, huellaEntregar])
      setModalEntregaYPagoMasivosOpen(false)
      if (resultado.error) {
        // No hay transacción común entre las dos RPCs: si la segunda falla, la
        // primera ya entró. El toast tiene que decir qué SÍ se aplicó, no sólo
        // que "algo" salió mal — la plata o la entrega ya en la base no puede
        // quedar sin mención.
        const hechos: string[] = []
        if (resultado.entregados > 0) hechos.push(`se entregaron ${resultado.entregados} pedido${resultado.entregados !== 1 ? 's' : ''}`)
        if (resultado.cobrados > 0) hechos.push(`se cobraron ${resultado.cobrados} boleta${resultado.cobrados !== 1 ? 's' : ''}`)
        const prefijo = hechos.length ? `${hechos.join(' y ')}; ` : ''
        const pasoLabel = resultado.error.paso === 'entregar' ? 'la entrega' : 'el cobro'
        notify.error(`${prefijo}falló ${pasoLabel}: ${resultado.error.mensaje}`, { persist: true })
      } else {
        const total = resultado.entregados + resultado.cobrados
        notify.success(`${total} pedido${total !== 1 ? 's' : ''} procesado${total !== 1 ? 's' : ''}`)
        if (resultado.entregados < ids.idsEntregar.length) {
          notify.warning(avisoNoEntregados(ids.idsEntregar.length - resultado.entregados))
        }
        // 1559-b12 (#1559): las que ya estaban cobradas se saltean.
        const avisoCobro = avisoNoCobrados(ids.idsCobrar.length, resultado.cobrados)
        if (avisoCobro) notify.warning(avisoCobro)
      }
    } catch (e) { notify.error('Error en entrega y pago masivos: ' + (e as Error).message) }
    setGuardando(false)
  }, [entregaYPagoMasivos, notify, requestIdMasivo])

  // Fetch todos los pedidos con filtros actuales para export.
  //
  // "Todos" tiene que ser todos. Sin paginar, esto traía 1.000 de los 5.617
  // pedidos y el Excel/PDF salía igual, con cara de completo: es el mismo
  // truncado silencioso del backup (#523), en un artefacto que también se
  // archiva. Por eso además de paginar se VERIFICA contra el `count` exacto y
  // se tira si no coincide, como `bajarTodoVerificado` en useBackup.ts.
  const fetchAllFilteredPedidos = useCallback(async (): Promise<PedidoDB[]> => {
    const hasSearch = debouncedBusqueda && debouncedBusqueda.trim().length > 0
    const selectStr = hasSearch
      ? `*, cliente:clientes!inner(*), items:pedido_items(${PEDIDO_ITEM_COLUMNAS}, producto:productos(${PRODUCTO_COLUMNAS})), pagos(forma_pago, monto)`
      : `*, cliente:clientes(*), items:pedido_items(${PEDIDO_ITEM_COLUMNAS}, producto:productos(${PRODUCTO_COLUMNAS})), pagos(forma_pago, monto)`

    // Los filtros se arman en `construirFiltrosPedidos`, EL MISMO armado que usan
    // la lista paginada y las cards de stats: el conteo y las páginas tienen que
    // mirar exactamente el mismo universo, o la verificación no prueba nada.
    // El desempate por `id` hace falta porque `created_at` no es único y
    // paginar sin orden estable repite filas y saltea otras.
    type FilaExport = Record<string, unknown> & {
      usuario_id?: string | null
      transportista_id?: string | null
      entregado_por?: string | null
    }
    // 1598-b4: el filtro con/sin salvedad es un embed (ver aplicarFiltroConSalvedad). Con el embed el
    // select ya no es un literal: el tipo de la fila se dice a mano.
    const conSalvedad = conSalvedadVigente(filtros, debouncedBusqueda)
    const armarQuery = (opciones?: { count: 'exact'; head: true }) => {
      let query = supabase
        .from('pedidos')
        .select<string, FilaExport>(selectStr + (conSalvedad === 'con_salvedad' ? EMBED_CON_SALVEDAD : conSalvedad === 'sin_salvedad' ? EMBED_SIN_SALVEDAD : ''), opciones)
        .order('created_at', { ascending: false })
        .order('id')

      query = construirFiltrosPedidos(query, filtros, debouncedBusqueda)
      query = aplicarFiltroConSalvedad(query, conSalvedad)
      return query
    }

    const data = await traerTodoVerificado<FilaExport>(
      () => armarQuery(),
      {
        etiqueta: 'el export de pedidos',
        contar: () => armarQuery({ count: 'exact', head: true }),
      },
    )

    // Enrich with perfiles
    const perfilIds = new Set<string>()
    for (const pedido of (data || [])) {
      if (pedido.usuario_id) perfilIds.add(pedido.usuario_id as string)
      if (pedido.transportista_id) perfilIds.add(pedido.transportista_id as string)
      if (pedido.entregado_por) perfilIds.add(pedido.entregado_por)
    }
    let perfilesMap: Record<string, PerfilDB> = {}
    if (perfilIds.size > 0) {
      const { data: perfiles } = await supabase
        .from('perfiles').select('id, nombre').in('id', Array.from(perfilIds))
      if (perfiles) {
        perfilesMap = Object.fromEntries((perfiles as PerfilDB[]).map(p => [p.id, p]))
      }
    }

    return (data || []).map(pedido => ({
      ...sinEmbedSalvedad(pedido),
      usuario: pedido.usuario_id ? perfilesMap[pedido.usuario_id] : null,
      transportista: pedido.transportista_id ? perfilesMap[pedido.transportista_id] : null,
      entregado_por_perfil: pedido.entregado_por ? (perfilesMap[pedido.entregado_por] ?? null) : null,
    })) as PedidoDB[]
  }, [debouncedBusqueda, filtros])

  // Excel export (multi-sheet con ExcelJS)
  const handleExportarExcel = useCallback(async (modo: 'pagina' | 'filtro' = 'pagina') => {
    setExportando(true)
    try {
      const { createMultiSheetExcel } = await import('../../utils/excel')

      // Determinar qué datos exportar
      const pedidosExport = modo === 'filtro' ? await fetchAllFilteredPedidos() : pedidos

      // Hoja 1: Pedidos
      // Un vale blanco no tiene forma de pago ni plata cobrada (está saldado
      // por naturaleza): se exporta como consumo interno y con 0 cobrado, para
      // que sumar la columna "Monto Pagado" siga dando cobranza real.
      const pedidosData = filasPedidosExcel(pedidosExport)

      // Hoja 2: Detalle Items
      const itemsData = pedidosExport.flatMap(p =>
        (p.items || []).map(item => ({
          'Pedido ID': p.id,
          Cliente: (p.cliente as { nombre_fantasia?: string })?.nombre_fantasia || '',
          Producto: (item.producto as { nombre?: string })?.nombre || '',
          Codigo: (item.producto as { codigo?: string })?.codigo || '',
          Cantidad: item.cantidad,
          'Precio Unit.': item.precio_unitario,
          Subtotal: item.cantidad * item.precio_unitario,
        }))
      )

      // Hoja 3: Resumen Estados
      const estadosCounts: Record<string, number> = {}
      pedidosExport.forEach(p => { estadosCounts[p.estado] = (estadosCounts[p.estado] || 0) + 1 })
      const estadosData = Object.entries(estadosCounts).map(([estado, cantidad]) => ({
        Estado: estado,
        Cantidad: cantidad,
        // Fracción 0..1: el formato de porcentaje lo pone Excel.
        Porcentaje: pedidosExport.length > 0 ? cantidad / pedidosExport.length : 0,
      }))

      // Hoja 4: Resumen Pagos (el vale blanco va aparte como consumo interno: 1598-b3)
      const pagosData = resumenPagosExcel(pedidosExport)

      const suffix = modo === 'filtro' ? 'completo' : 'pagina'
      await createMultiSheetExcel([
        { name: 'Pedidos', data: pedidosData, columnWidths: [8, 25, 30, 15, 12, 15, 12, 12, 12, 20, 20, 30, 18, 22, 20] },
        { name: 'Detalle Items', data: itemsData, columnWidths: [10, 25, 35, 12, 10, 12, 12] },
        { name: 'Resumen Estados', data: estadosData, columnWidths: [20, 12, 12], formatos: { Cantidad: 'entero', Porcentaje: 'porcentaje' } },
        { name: 'Resumen Pagos', data: pagosData, columnWidths: [20, 12, 15] },
      ], `pedidos-${suffix}-${fechaLocalISO()}`, {
        recurso: 'pedidos.excel',
        filtros: {
          modo,
          desde: filtros.fechaDesde,
          hasta: filtros.fechaHasta,
          estado: filtros.estado,
          estado_pago: filtros.estadoPago,
          transportista_id: filtros.transportistaId,
          usuario_id: filtros.usuarioId,
          con_salvedad: filtros.conSalvedad,
          ver_cancelados: filtros.verCancelados,
          entrega_programada: filtros.fechaEntregaProgramada,
          pedido: filtros.pedidoId,
          busqueda: debouncedBusqueda,
        },
      })

      notify.success(`Excel exportado: ${pedidosExport.length} pedidos`)
    } catch (e) {
      // El mensaje va entero: si el export se abortó por venir incompleto, el
      // motivo es justamente lo que hay que leer. Un "Error al exportar" pelado
      // deja al usuario reintentando sin saber qué pasó.
      notify.error('Error al exportar Excel: ' + (e as Error).message)
    }
    setExportando(false)
  }, [pedidos, notify, fetchAllFilteredPedidos, filtros, debouncedBusqueda])

  // =========================================================================
  // Modal-specific handlers
  // =========================================================================

  // Invalidar cache para que los cambios de una edición se reflejen en la UI.
  // Incluye la familia recorridos* para que la hoja de ruta y las comandas
  // re-descargadas desde Exportaciones reflejen el precio, la fecha o las notas
  // editadas (sino sirven paradas cacheadas con el valor viejo).
  const invalidarTrasEdicion = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['pedidos'] })
    queryClient.invalidateQueries({ queryKey: ['recorridos-hoja-ruta'] })
    queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] })
    queryClient.invalidateQueries({ queryKey: ['recorrido-existente'] })
  }, [queryClient])

  // ModalEditarPedido: onSave({ notas, fecha?, fechaEntrega?, fechaEntregaProgramada? })
  // Pago se gestiona desde ModalRegistrarPago (separate flow).
  const handleGuardarEdicion = useCallback(async (data: { notas: string; fecha?: string; fechaEntrega?: string; fechaEntregaProgramada?: string }) => {
    if (!pedidoEditando) return
    setGuardando(true)
    try {
      // #1440 (punto 5): fechas, notas y, si hace falta, la vuelta a pendiente,
      // en una sola RPC. Si el pedido estaba "en camino" (asignado a una ruta
      // activa) y se le cambió el día, vuelve a pendiente y sale de la ruta (#1372):
      // lo decide el server con la fila bloqueada. Antes eran dos llamadas, y si
      // fallaba la segunda el pedido quedaba fuera de la ruta con la fecha vieja.
      // Una columna en null no se toca, como cuando no viajaba en el PATCH.
      const { data: resultado, error } = await supabase.rpc('actualizar_fechas_y_notas_pedido', {
        p_pedido_id: pedidoEditando.id,
        p_notas: data.notas,
        p_fecha: data.fecha || null,
        p_fecha_entrega: data.fechaEntrega
          ? (data.fechaEntrega.includes('T') ? data.fechaEntrega : `${data.fechaEntrega}T12:00:00Z`)
          : null,
        p_fecha_entrega_programada: data.fechaEntregaProgramada || null,
        // 1559-b10: la versión con la que se abrió la edición. Sin versión, no viaja y no se compara.
        ...(versionEdicion.current ? { p_updated_at_esperado: versionEdicion.current } : {}),
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que el pedido se actualizó. Revisá antes de reintentar.')
      const respuesta = resultado as {
        success?: boolean; errores?: string[]; codigo?: string
        vuelto_a_pendiente?: boolean; updated_at_anterior?: string; updated_at?: string
      } | null
      if (respuesta?.success === false) {
        // La lista quedó vieja: al volver a abrir, el pedido tiene que venir fresco.
        if (respuesta.codigo === CODIGO_PEDIDO_EDITADO_POR_OTRO) {
          queryClient.invalidateQueries({ queryKey: ['pedidos'] })
        }
        throw new Error(respuesta.errores?.join(', ') || 'No se pudo actualizar el pedido')
      }
      const revertido = respuesta?.vuelto_a_pendiente === true
      // #1323: guardar mueve el updated_at del pedido (la vuelta a pendiente, y desde
      // 1595-b6 cualquier cambio). Se adopta el nuevo sólo si la edición estaba parada en
      // el de antes; si la RPC falló, no se movió nada y la versión sigue sirviendo.
      versionEdicion.current = versionTrasCambioPropio(versionEdicion.current, cambioDeVersionDe(respuesta))

      renglonesSinRefrescar.current = false
      invalidarTrasEdicion()
      setModalEditarOpen(false)
      setPedidoEditando(null)
      if (revertido) {
        notify.warning('Pedido actualizado. Estaba en camino: volvió a pendiente y se quitó de la ruta activa.')
      } else {
        notify.success('Pedido actualizado')
      }
    } catch (e) {
      // Los renglones ya se guardaron y su paso no recargó nada: la lista no
      // puede quedar con el total de antes porque falló el segundo paso.
      if (renglonesSinRefrescar.current) {
        renglonesSinRefrescar.current = false
        invalidarTrasEdicion()
      }
      notify.error((e as Error).message)
    }
    setGuardando(false)
  }, [pedidoEditando, notify, queryClient, invalidarTrasEdicion])

  // ModalEditarPedido: onSaveItems - guardar cambios de items via RPC.
  // Reenvía el desglose fiscal para que el RPC actualice correctamente
  // total_neto/total_iva (sin esto, los COALESCE(..., precio) del RPC dejaban
  // todo el monto como "neto" ignorando el IVA en facturas FC).
  // cargo_2_edicion: `decisionEnvio` es la respuesta del admin o del encargado
  // al diálogo del envío. Viaja SÓLO si hay una: sin decisión la llamada es la
  // de tres argumentos, la misma que antes de la migración.
  const handleGuardarItemsEdicion = useCallback(async (
    items: PedidoEditItem[],
    origenes?: OrigenPrecioItem[],
    decisionEnvio?: DecisionEnvio,
  ) => {
    if (!pedidoEditando) return
    const itemsParaRPC = items.map(item => ({
      producto_id: item.productoId,
      cantidad: item.cantidad,
      precio_unitario: item.precioUnitario,
      ...(item.esBonificacion ? { es_bonificacion: true } : {}),
      ...(item.promocionId ? { promocion_id: item.promocionId } : {}),
      // H1 de la revisión de C2: el regalo vuelve a su producto de la promo (sin el cambio).
      ...(item.regaloOriginal ? { regalo_original: true } : {}),
      ...(item.neto_unitario !== undefined ? { neto_unitario: item.neto_unitario } : {}),
      ...(item.iva_unitario !== undefined ? { iva_unitario: item.iva_unitario } : {}),
      ...(item.impuestos_internos_unitario !== undefined ? { impuestos_internos_unitario: item.impuestos_internos_unitario } : {}),
      ...(item.porcentaje_iva !== undefined ? { porcentaje_iva: item.porcentaje_iva } : {}),
      // #1191: la línea de un combo (la valida el server).
      ...camposComboRPC(item),
    }))
    const { data, error } = await supabase.rpc('actualizar_pedido_items', {
      p_pedido_id: pedidoEditando.id,
      p_items_nuevos: itemsParaRPC,
      p_usuario_id: user?.id ?? null,
      ...(decisionEnvio ? { p_decision_envio: decisionEnvio } : {}),
      ...(versionEdicion.current ? { p_updated_at_esperado: versionEdicion.current } : {}),
    })
    if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que los items del pedido se guardaron. Revisá antes de reintentar.')
    const response = data as {
      success: boolean; errores?: string[]; codigo?: string
      cargo?: number; franja?: string; total_productos?: number
      updated_at?: string
    }
    if (!response.success) {
      const mensaje = response.errores?.join(', ') || 'Error al actualizar items'
      // La lista quedó vieja: al volver a abrir, el pedido tiene que venir fresco.
      if (response.codigo === CODIGO_PEDIDO_EDITADO_POR_OTRO) {
        queryClient.invalidateQueries({ queryKey: ['pedidos'] })
      }
      // Con código (requiere_decision_envio, combo_fuera_de_regla) el modal
      // puede reaccionar: el detalle lleva lo que necesita para preguntar.
      if (response.codigo) {
        const { success: _s, errores: _e, codigo, ...detalle } = response
        throw new RechazoDeNegocioError(mensaje, codigo, detalle)
      }
      throw new Error(mensaje)
    }
    versionEdicion.current = response.updated_at ?? null
    // El RPC borro y reinserto los items, asi que el origen del precio que se
    // habia registrado al crear el pedido ya no existe: hay que reponerlo o esta
    // venta pasa a comisionarse con la regla generica (mig 148/149).
    if (origenes && origenes.length > 0) {
      // No se propaga: los items ya se guardaron bien y el total es correcto. Pero se avisa (queda
      // en pantalla) y, al cerrar el editor, se ofrece reintentarlo (C4b v2).
      const r = await registrarOrigenPrecios(supabase.rpc.bind(supabase), pedidoEditando.id, origenes as OrigenPrecioItem[])
      if (!r.ok) {
        notify.error(mensajeOrigenPendiente(pedidoEditando.id), { persist: true })
        setOrigenPendiente({ pedidoId: String(pedidoEditando.id), origenes: origenes as OrigenPrecioItem[] })
      }
    }
    // La lista y la familia recorridos* las recarga `handleGuardarEdicion`, que
    // el modal llama siempre después de este paso (ver `renglonesSinRefrescar`).
    renglonesSinRefrescar.current = true
    // Editar las líneas libera o consume cupo de promo (1543-b4).
    void invalidarCuposPromo(queryClient)
    // Editar items mueve stock y saldo, y los dos se leen cacheados: productos
    // tiene staleTime de 10 min, asi que `violacionesStock` del proximo alta
    // bloqueaba de mas o dejaba pasar de mas con el stock de hace un rato, y la
    // cuenta corriente mostraba el saldo anterior al cambio de total.
    // Prefijo pelado (no `productosKeys.all(sucursalId)`) porque las claves son
    // por sucursal y aca no hay una a mano: el prefijo las alcanza a todas.
    queryClient.invalidateQueries({ queryKey: ['productos'] })
    queryClient.invalidateQueries({ queryKey: ['clientes'] })
  }, [pedidoEditando, user, queryClient, notify])

  // Reasignar el preventista del pedido en edicion. Solo admin (la UI ya
  // pasa el flag canEditPreventista={isAdmin}). El RPC tambien valida.
  const handleCambiarPreventistaPedido = useCallback(async (nuevoPreventistaId: string) => {
    if (!pedidoEditando) return
    try {
      const { data, error } = await supabase.rpc('actualizar_preventista_pedido', {
        p_pedido_id: pedidoEditando.id,
        p_nuevo_preventista_id: nuevoPreventistaId,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que el preventista se cambió. Revisá antes de reintentar.')
      const response = data as { success: boolean; error?: string; updated_at_anterior?: string; updated_at?: string }
      if (!response?.success) {
        throw new Error(response?.error || 'Error al cambiar preventista')
      }
      queryClient.invalidateQueries({ queryKey: ['pedidos'] })
      // Actualizar localmente el pedido en edicion para reflejar el cambio
      // sin esperar al refetch.
      setPedidoEditando(prev => prev ? { ...prev, usuario_id: nuevoPreventistaId } as PedidoDB : prev)
      // #1323 y 1559-b9: esta RPC le mueve el updated_at al pedido y devuelve el de antes y
      // el nuevo. La edición sigue con el nuevo si estaba en el de antes. Un server de antes
      // de la migración no los devuelve: ahí la edición deja de comparar, como hasta ahora.
      const cambio = cambioDeVersionDe(response)
      versionEdicion.current = cambio ? versionTrasCambioPropio(versionEdicion.current, cambio) : null
      notify.success('Preventista actualizado')
    } catch (e) {
      notify.error((e as Error).message || 'Error al cambiar preventista')
      throw e
    }
  }, [pedidoEditando, queryClient, notify])

  // Cambiar el cliente de un pedido cargado al cliente equivocado: cancela el
  // viejo y crea uno nuevo idéntico (precios recalculados en el modal) para el
  // cliente correcto, transfiriendo los pagos. Atómico (RPC). Solo admin.
  const handleCambiarClientePedido = useCallback(async (payload: CambiarClientePayload) => {
    if (!pedidoEditando) return
    try {
      const { nuevoPedidoId } = await cambiarClientePedidoMut.mutateAsync({
        pedidoId: String(pedidoEditando.id),
        nuevoClienteId: payload.nuevoClienteId,
        usuarioId: user?.id ?? null,
        items: payload.items,
        total: payload.total,
        totalNeto: payload.totalNeto,
        totalIva: payload.totalIva,
        motivo: payload.motivo,
        destinoPagos: payload.destinoPagos,
      })
      setModalEditarOpen(false)
      setPedidoEditando(null)
      notify.success(`Cliente cambiado: se creó el pedido #${nuevoPedidoId} y se canceló el anterior`)
    } catch (e) {
      notify.error((e as Error).message || 'Error al cambiar el cliente del pedido')
      throw e
    }
  }, [pedidoEditando, cambiarClientePedidoMut, user, notify])

  // ===========================================================================
  // ModalPagoPedido handlers (registrar/anular pagos sobre un pedido)
  // ===========================================================================

  // El error ya fue notificado por usePagos.registrarPagosBatch via notifyError;
  // dejamos que se propague para que el modal lo muestre tambien.
  const handleConfirmarPago = useCallback(async (payload: { pedidoId: string; clienteId: string; fechaPago: string; observaciones?: string; pagos: Array<{ formaPago: string; monto: number }>; clientRequestIds?: string[]; pagadoAntes: number; cobradoPor?: string | null }) => {
    setGuardando(true)
    try {
      // T4: el cobro de la oficina va a la caja que dice «Quién cobró» (sin nadie, quien carga). Se recuerda
      // con el cobro sin confirmar: el reintento con su clave lo manda igual.
      const cobradoPor = payload.cobradoPor ?? null
      const cobro = await cobrarRecordandoSinConfirmar({ ...payload, cobradoPor }, () => registrarPagosBatch({
        clienteId: payload.clienteId,
        pedidoId: payload.pedidoId,
        fecha: payload.fechaPago,
        observaciones: payload.observaciones || null,
        pagos: payload.pagos,
        usuarioId: user?.id ?? null,
        clientRequestIds: payload.clientRequestIds,
        cobradoPor,
      }))
      queryClient.invalidateQueries({ queryKey: ['pedidos'] })
      // FRT-2: el cobro mueve `saldo_cuenta`. Sin esto el alta siguiente del mismo
      // cliente avisaba una deuda que ya no existe (el aviso que evita cobrar de más).
      queryClient.invalidateQueries({ queryKey: ['clientes'] })
      setModalPagoPedidoOpen(false)
      setPedidoPago(null)
      notify.success(cobro.idempotentReplay ? COBRO_YA_HABIA_ENTRADO : 'Pago registrado')
    } finally {
      setGuardando(false)
    }
  }, [registrarPagosBatch, user, queryClient, notify])

  // Modo entrega transportista: "Entregar sin pago" → solo cambia estado.
  const handleEntregarSinPago = useCallback(async ({ fechaEntrega, eleccionChofer }: EntregaSinPagoPayload) => {
    const pedido = pedidoEntregaConPago
    if (!pedido) return
    setGuardando(true)
    try {
      await cambiarEstado.mutateAsync({
        pedidoId: pedido.id, nuevoEstado: 'entregado', fechaEntrega, ...datosDeEntrega(eleccionChofer),
      })
      // La lista la recarga el onSettled de useCambiarEstadoMutation, que corre
      // antes de que resuelva mutateAsync: invalidarla otra vez acá cancelaba
      // ese refetch y lo volvía a empezar.
      setModalPagoPedidoOpen(false)
      setPedidoPago(null)
      setPedidoEntregaConPago(null)
      notify.success('Pedido entregado sin pago registrado')
    } catch (e) { notify.error((e as Error).message) }
    setGuardando(false)
  }, [pedidoEntregaConPago, cambiarEstado, notify])

  // Flujo transportista: "Entregar a cuenta corriente (sin cobrar)" desde el
  // modal de cobranza. Marca entregado sin registrar pago (el saldo queda
  // pendiente = deuda del cliente). Repropaga el error para que el modal del
  // transportista quede abierto y permita reintentar (importante sin red).
  const handleEntregarSinCobrar = useCallback(async (pedido: PedidoDB) => {
    // El botón que dispara esto cierra las dos situaciones (ver ModalPagoPedido):
    // entregar fiado, o confirmar la entrega de un pedido que ya quedó cobrado.
    // Solo cambia el aviso: decirle "a cuenta corriente" sobre un pedido saldado
    // hace dudar al chofer de si cobró bien.
    const saldado = (pedido.monto_pagado || 0) >= (pedido.total || 0) - 0.01
    try {
      await cambiarEstado.mutateAsync({ pedidoId: pedido.id, nuevoEstado: 'entregado' })
      // La lista la recarga el onSettled de useCambiarEstadoMutation.
      notify.success(saldado ? 'Pedido entregado' : 'Entregado a cuenta corriente (sin cobrar)')
    } catch (e) {
      notify.error((e as Error).message)
      throw e
    }
  }, [cambiarEstado, notify])

  // Modo entrega transportista: "Entregar y registrar pago" → cambia estado y registra pagos.
  // Orden: primero entrega (mas critica), luego pagos. Si falla algun pago, queda
  // entregado y el usuario puede usar "Registrar Pago" desde el dropdown.
  const handleEntregarConPago = useCallback(async (payload: PagoPedidoPayload) => {
    const pedido = pedidoEntregaConPago
    if (!pedido) {
      // Fallback: comportamiento normal de registrar pago sin entrega
      await handleConfirmarPago(payload)
      return
    }
    // Después del cobro, no antes: el `onSettled` de `cambiarEstado` ya invalidó el recorrido con el
    // pago todavía sin entrar, y el saldo del cliente nunca se refrescaba (lente B10, H5).
    const invalidarTrasEntregaConPago = () => Promise.all([
      queryClient.invalidateQueries({ queryKey: ['clientes'] }),
      queryClient.invalidateQueries({ queryKey: ['recorridos-hoja-ruta'] }),
      queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] }),
    ])
    setGuardando(true)
    try {
      // La entrega lleva su propia fecha (la que eligió quien entrega); sin ella, la del cobro.
      await cambiarEstado.mutateAsync({
        pedidoId: pedido.id,
        nuevoEstado: 'entregado',
        fechaEntrega: payload.fechaEntrega ?? payload.fechaPago,
        ...datosDeEntrega(payload.eleccionChofer),
      })
      let cobroRepetido = false
      try {
        // Si falla, el modal se cierra igual: el cobro queda guardado con su
        // clave y el "menú de pago" lo vuelve a proponer con ella (#1410).
        // T4 (#1710): la oficina carga la entrega a nombre del chofer: el cobro es suyo (el admin
        // puede elegir otro). Un retiro en depósito es de quien lo carga. Quien no es de la oficina
        // (el chofer en su pedido) cobra a su nombre. Se recuerda con el cobro sin confirmar.
        const cobradoPor = (isAdmin || isEncargado)
          ? cobradorDeLaEntrega(payload.cobradoPor, payload.eleccionChofer, pedido.transportista_id)
          : null
        const cobro = await cobrarRecordandoSinConfirmar({ ...payload, cobradoPor }, () => registrarPagosBatch({
          clienteId: payload.clienteId,
          pedidoId: payload.pedidoId,
          fecha: payload.fechaPago,
          observaciones: payload.observaciones || null,
          pagos: payload.pagos,
          usuarioId: user?.id ?? null,
          clientRequestIds: payload.clientRequestIds,
          cobradoPor,
        }))
        cobroRepetido = cobro.idempotentReplay
      } catch (pagoErr) {
        notify.error(avisoEntregaConPagoFallido(pedido.id, (pagoErr as Error).message), { persist: true })
        queryClient.invalidateQueries({ queryKey: ['pedidos'] })
        void invalidarTrasEntregaConPago()
        setModalPagoPedidoOpen(false)
        setPedidoPago(null)
        setPedidoEntregaConPago(null)
        return
      }
      queryClient.invalidateQueries({ queryKey: ['pedidos'] })
      void invalidarTrasEntregaConPago()
      setModalPagoPedidoOpen(false)
      setPedidoPago(null)
      setPedidoEntregaConPago(null)
      notify.success(cobroRepetido ? `Pedido entregado. ${COBRO_YA_HABIA_ENTRADO}` : 'Pedido entregado y pago registrado')
    } catch (e) {
      notify.error((e as Error).message)
      throw e
    } finally {
      setGuardando(false)
    }
  }, [pedidoEntregaConPago, cambiarEstado, registrarPagosBatch, user, queryClient, notify, handleConfirmarPago, isAdmin, isEncargado])

  const handleAnularPagoPedido = useCallback(async (pagoId: string) => {
    if (!pedidoPago) return
    if (!isAdmin) return
    setGuardando(true)
    try {
      await eliminarPago(pagoId)
      await refreshPagosPedido(String(pedidoPago.id))
      queryClient.invalidateQueries({ queryKey: ['pedidos'] })
      // El saldo del cliente cambia al anular un cobro: la ficha y los selectores lo leen de ahí.
      queryClient.invalidateQueries({ queryKey: ['clientes'] })
      notify.success('Pago anulado')
    } catch (e) {
      notify.error((e as Error).message)
      // El pago pudo haber dejado de existir (0 filas, 1559-b13): la lista tiene que mostrarlo.
      void refreshPagosPedido(String(pedidoPago.id))
    }
    setGuardando(false)
  }, [pedidoPago, isAdmin, eliminarPago, refreshPagosPedido, queryClient, notify])

  // Quitar de la boleta un pago que es saldo a favor aplicado (COB-2, mig 479): no se borra,
  // vuelve a ser crédito suelto del cliente. Sólo admin, igual que anular.
  const handleQuitarPagoDeBoleta = useCallback(async (pagoId: string) => {
    if (!pedidoPago) return
    if (!isAdmin) return
    setGuardando(true)
    try {
      const { yaEstabaSuelto, adelantoDevuelto } = await desimputarPago(pagoId, String(pedidoPago.id))
      await refreshPagosPedido(String(pedidoPago.id))
      queryClient.invalidateQueries({ queryKey: ['pedidos'] })
      queryClient.invalidateQueries({ queryKey: ['clientes'] })
      // 1544-b1/b2: si el pago quitado era de una NC, vuelve a figurar con saldo por imputar; y cambia la mora.
      for (const queryKey of [['notas_credito_venta'], ['deudores-mora']]) queryClient.invalidateQueries({ queryKey })
      notify.success(yaEstabaSuelto
        ? 'Ese pago ya estaba fuera de la boleta.'
        : adelantoDevuelto
          // #1721: un adelanto no queda a favor: vuelve a la cuenta del empleado.
          ? 'Se quitó el adelanto de la boleta: vuelve a la cuenta del empleado y la boleta lo vuelve a deber.'
          : 'Se quitó de la boleta: vuelve a saldo a favor del cliente.')
    } catch (e) {
      notify.error((e as Error).message)
      void refreshPagosPedido(String(pedidoPago.id))
    }
    setGuardando(false)
  }, [pedidoPago, isAdmin, desimputarPago, refreshPagosPedido, queryClient, notify])

  // Editar la forma de pago de un pago previo. Admin o encargado. El RPC
  // bloquea la edicion si la rendicion del dia del pago esta cerrada.
  const handleEditarFormaPagoPedido = useCallback(async (pagoId: string, nuevaForma: string) => {
    if (!pedidoPago) return
    if (!isAdmin && !isEncargado) return
    try {
      await actualizarFormaPagoDePago(pagoId, nuevaForma)
      await refreshPagosPedido(String(pedidoPago.id))
      queryClient.invalidateQueries({ queryKey: ['pedidos'] })
      notify.success('Forma de pago actualizada')
    } catch (e) {
      notify.error((e as Error).message)
      throw e
    }
  }, [pedidoPago, isAdmin, isEncargado, actualizarFormaPagoDePago, refreshPagosPedido, queryClient, notify])

  // ModalPedido handlers
  // Estado para el modal de motivo cuando GPS != ok (timeout/unavailable/error y,
  // desde #1602, denied: ver `pideMotivoSinGps`).
  // Bloquea la creación del pedido hasta que el preventista escriba justificación
  // o cancele.
  const [motivoGpsPending, setMotivoGpsPending] = useState<{
    status: Exclude<GpsStatus, 'ok'>
  } | null>(null)
  // Guardamos el GpsResult capturado mientras esperamos que el preventista
  // escriba el motivo. Usamos ref para no re-renderizar cuando cambia.
  const gpsPendingRef = useRef<GpsResult | null>(null)

  // El rol en una constante: con `perfil?.rol` adentro de un useCallback, el React Compiler infiere
  // `perfil` entero como dependencia y no puede conservar la memoización (#1772). Es el mismo valor.
  const rolPerfil = perfil?.rol

  // Helper: ejecuta la creación efectiva del pedido + check-in GPS.
  // Recibe el GPS ya capturado (admin: gps=null, preventista: GpsResult).
  const ejecutarCreacionPedido = useCallback(async (
    gps: GpsResult | null,
    motivoOmision?: string,
    // D56: quien carga eligió guardar en la cola el alta que quedó en duda por la red.
    opciones: { aCola?: { claveId: string } } = {},
  ) => {
    // Sin red, o porque quien carga lo eligió con la señal inservible (D56): a la cola.
    const encolar = !isOnline || opciones.aCola != null
    // D56 / H4: la cola va con la clave en duda de la oferta, aunque se haya tocado
    // el cobro (que la cola descarta y cambia la huella): es el mismo pedido.
    const claveDeLaOferta = opciones.aCola && altaIdRef.current?.id === opciones.aCola.claveId
      ? altaIdRef.current.id
      : null
    try {
      // Use promo+wholesale-resolved items and total (includes bonificaciones)
      const tipoFactura = nuevoPedido.tipoFactura || 'ZZ'
      // Lo que identifica a ESTE pedido para su clave de alta. Ver `altaIdRef`.
      const huellaDelAlta = huellaDeAlta(nuevoPedido, itemsFinales)
      // #1656 (D4a): las marcas del cliente y la excepción de la venta (sólo admin). El VB no
      // tiene mínimo ni envío y no se exceptúa (su rama de arriba no las usa).
      const excepciones = excepcionesDelPedido({
        cliente: clienteNuevoPedido,
        excepcionVenta: {
          minimo: nuevoPedido.excepcionMinimo,
          envio: nuevoPedido.excepcionEnvio,
          motivo: nuevoPedido.excepcionMotivo,
        },
        esAdmin: isAdmin,
        esVB: esTipoVB(tipoFactura),
      })
      const excepcionVenta = payloadExcepcionVenta(excepciones, nuevoPedido.excepcionMotivo)

      // VALE BLANCO: el servidor lo precia a costo e ignora total, neto, IVA,
      // forma y estado de pago (el front no ve costos, #974). Van sólo producto
      // y cantidad, sin promos, regalos ni orígenes de precio, y sin cobro. Nace
      // entregado: no lleva fecha de entrega programada. Offline viaja igual,
      // con `tipoFactura: 'VB'`, y lo precia el servidor al sincronizar.
      if (esTipoVB(tipoFactura)) {
        const itemsVB = itemsVBParaCrear(nuevoPedido.items)
        // Un VB no declara cobro: el aviso de "ya había entrado" no menciona el cobro.
        const altaIdVB = claveDeLaOferta ?? await acuniarIdDeAlta(huellaDelAlta, String(nuevoPedido.clienteId), false)
        if (altaIdVB === null) {
          setGuardando(false)
          return
        }
        if (encolar) {
          const resultado = await guardarPedidoOffline({
            clienteId: nuevoPedido.clienteId,
            clienteNombre: (clienteNuevoPedido as { nombre_fantasia?: string } | undefined)?.nombre_fantasia,
            items: itemsVB.map(item => ({
              ...item,
              nombre: productos.find(p => String(p.id) === String(item.productoId))?.nombre,
            })),
            total: 0,
            usuarioId: user?.id ?? undefined,
            notas: nuevoPedido.notas,
            estadoPago: 'pendiente',
            fecha: nuevoPedido.fecha,
            tipoFactura,
            totalNeto: 0,
            totalIva: 0,
            preventistaId: nuevoPedido.preventistaId ?? null,
            // #1602: el GPS viaja con el pedido y se registra al sincronizar.
            ...(gps ? { gps, gpsMotivoOmision: motivoOmision } : {}),
          }, { productos, validarStock: true, claveDeAlta: altaIdVB })
          if (!resultado.success) {
            const detalle = resultado.itemsSinStock?.length
              ? resultado.itemsSinStock
                  .map(i => `${i.nombre}: pediste ${i.solicitado}, quedan ${i.disponible}`)
                  .join('\n')
              : resultado.error || 'No se pudo guardar el pedido sin conexión.'
            notify.error(`No se pudo guardar el vale blanco:\n${detalle}`)
            setGuardando(false)
            return
          }
          resetNuevoPedido()
          setModalPedidoOpen(false)
          if (isOnline) notify.warning(MENSAJE_VB_EN_DUDA_ENCOLADO, { persist: true })
          else notify.warning(
            'Sin conexión: el vale blanco quedó guardado en el teléfono y se va a sincronizar solo ' +
              'cuando vuelva la señal. El total a costo lo calcula el servidor al sincronizar.',
          )
          setGuardando(false)
          return
        }
        const vbCreado = await mandarAlta({
          offlineId: altaIdVB,
          clienteId: nuevoPedido.clienteId,
          items: itemsVB,
          total: 0,
          usuarioId: user?.id ?? null,
          notas: nuevoPedido.notas,
          fecha: nuevoPedido.fecha,
          tipoFactura,
          totalNeto: 0,
          totalIva: 0,
          preventistaId: nuevoPedido.preventistaId ?? null,
        })
        if (gps && vbCreado?.id) void registrarGpsPedido(vbCreado.id, gps, motivoOmision)
        resetNuevoPedido()
        setModalPedidoOpen(false)
        notify.success(mensajeAltaVB(vbCreado?.total, formatPrecio))
        setGuardando(false)
        return
      }

      if (motivoDatosAlta) {
        notify.error(`No se puede confirmar el pedido: ${motivoDatosAlta}`)
        setGuardando(false)
        return
      }

      // Promo → mayorista → descuento del cliente ya vienen resueltos por
      // `orquestarPrecios` (adentro de usePromocionPedido), que es la misma
      // función que corre el bot de Telegram. Acá no se recalcula nada: el total
      // que se guarda es exactamente el que ModalPedido viene mostrando.
      // #1191: con los combos ya partidos (cada producto en su parte de combo
      // y su parte suelta), que es lo que el server valida y guarda.
      const itemsConDescuento = lineasConCombos
      const totalConDescuento = totalConCombos
      let totalNeto = 0
      let totalIva = 0
      const itemsParaCrear = itemsConDescuento.map(item => {
        const esBonif = !!item.esBonificacion
        if (esBonif) {
          return {
            productoId: String(item.productoId),
            cantidad: item.cantidad,
            precioUnitario: item.precioUnitario,
            esBonificacion: true as const,
            ...(item.promoId ? { promocionId: item.promoId } : {}),
            neto_unitario: 0, iva_unitario: 0, impuestos_internos_unitario: 0, porcentaje_iva: 0,
          }
        }
        const producto = productos.find(p => String(p.id) === String(item.productoId))
        const pctIva = alicuotaIvaVenta(producto)
        const pctImpInt = producto?.impuestos_internos ?? 0
        const desglose = calcularNetoVenta(item.precioUnitario, pctIva, pctImpInt, tipoFactura)
        totalNeto += desglose.neto * item.cantidad
        totalIva += desglose.iva * item.cantidad
        return {
          productoId: String(item.productoId),
          cantidad: item.cantidad,
          precioUnitario: item.precioUnitario,
          ...(item.promoId ? { promocionId: item.promoId } : {}),
          ...camposCombo(item),
          neto_unitario: desglose.neto,
          iva_unitario: desglose.iva,
          impuestos_internos_unitario: desglose.impuestosInternos,
          porcentaje_iva: pctIva,
        }
      })
      // Por qué se cobró cada precio (mig 148/149). Se arma ANTES de mandar,
      // con el mismo `itemsFinales` que produjo los precios: acá todavía se sabe
      // si el precio vino de una escala mayorista, de un descuento del cliente o
      // de un override manual. Después de guardar, ese contexto se pierde.
      const origenes = construirOrigenPrecioItems(
        itemsFinales.map(item => ({
          productoId: item.productoId,
          precioUnitario: item.precioUnitario,
          esBonificacion: item.esBonificacion,
          precioOverride: item.precioOverride,
        })),
        { preciosResueltos, descuentoClientePct, descuentoPorCategoria },
      )

      // Se acuña en el primer intento y sobrevive a los reintentos: es lo que
      // impide que un corte de señal después del COMMIT cree el pedido dos veces.
      // Con la anterior en duda y el contenido cambiado, primero se pregunta (#1543).
      const altaId = claveDeLaOferta ?? await acuniarIdDeAlta(huellaDelAlta, String(nuevoPedido.clienteId), nuevoPedido.estadoPago !== 'pendiente')
      if (altaId === null) {
        setGuardando(false)
        return
      }

      // SIN RED: el pedido se encola en vez de perderse.
      //
      // Hasta acá la app tenía toda la maquinaria offline construida
      // —`offlineDb`, `useOfflineSync`, el panel "N pendientes" del
      // OfflineIndicator— y nada la alimentaba: el único `guardarPedidoOffline`
      // vivía en un handler que no se renderiza desde hace meses. El preventista
      // en una zona sin señal cargaba el pedido delante del cliente, tocaba
      // Confirmar y le salía "Error al crear pedido". El pedido se perdía entero.
      //
      // Se encola DESPUÉS de resolver precios, promos y desglose fiscal, para que
      // el pedido entre exactamente igual que uno online. El replay pasa por
      // `crear_pedido_idempotente` (mig 071) con la clave de la entrada
      // encolada, que es la de este alta (`altaId`, #1543): si un intento online
      // anterior con el mismo contenido había entrado y se perdió la respuesta,
      // el replay recibe ese pedido en vez de crear otro.
      //
      // Con señal inservible (`navigator.onLine` en true) no se llega acá solo: el
      // alta falla, queda en duda y la pantalla ofrece la cola (D56, ver `altaParaCola`).
      if (encolar) {
        const resultado = await guardarPedidoOffline({
          clienteId: nuevoPedido.clienteId,
          // El panel de pendientes (OfflineIndicator) no tiene forma de pedir
          // la lista de clientes sin señal: se guarda el nombre acá, con el
          // cliente ya resuelto, en vez de hacerlo buscar por id después.
          clienteNombre: (clienteNuevoPedido as { nombre_fantasia?: string } | undefined)?.nombre_fantasia,
          items: itemsParaCrear.map(item => ({
            productoId: String(item.productoId),
            cantidad: item.cantidad,
            precioUnitario: item.precioUnitario,
            nombre: productos.find(p => String(p.id) === String(item.productoId))?.nombre,
            ...('esBonificacion' in item && item.esBonificacion
              ? {
                  esBonificacion: true,
                  regaloMueveStock: item.promocionId
                    ? regaloMueveStockPorPromo.get(String(item.promocionId)) === true
                    : false,
                }
              : {}),
            ...(item.promocionId ? { promocionId: item.promocionId } : {}),
            ...('comboId' in item ? camposCombo(item) : {}),
            neto_unitario: item.neto_unitario,
            iva_unitario: item.iva_unitario,
            impuestos_internos_unitario: item.impuestos_internos_unitario,
            porcentaje_iva: item.porcentaje_iva,
          })),
          total: totalConDescuento,
          usuarioId: user?.id ?? undefined,
          notas: nuevoPedido.notas,
          formaPago: nuevoPedido.formaPago,
          // Sin red NO se declara cobro. El replay no registra pagos, así que un
          // pedido encolado como 'pagado' entraría impago y el chofer se lo
          // cobraría de nuevo al cliente — el mismo bug que se arregló en el
          // camino online. `ModalPedido` ya fuerza 'pendiente' offline; esto es
          // la defensa en profundidad.
          estadoPago: 'pendiente',
          fecha: nuevoPedido.fecha,
          fechaEntregaProgramada: nuevoPedido.fechaEntregaProgramada,
          tipoFactura,
          totalNeto,
          totalIva,
          preventistaId: nuevoPedido.preventistaId ?? null,
          origenes,
          // #1656: la excepción de la venta viaja con lo encolado hasta `crear_pedido_idempotente`.
          ...(excepcionVenta ? { excepcion: excepcionVenta } : {}),
          // #1602: el GPS capturado al confirmar viaja con el pedido encolado y
          // lo registra el replay cuando el pedido entra. Sin esto, todo pedido
          // cargado sin señal quedaba con `gps_status` nulo.
          ...(gps ? { gps, gpsMotivoOmision: motivoOmision } : {}),
        }, {
          productos,
          validarStock: true,
          claveDeAlta: altaId,
          // #1656: la marca del cliente, de la lista que tiene la pantalla (la cola no la cachea).
          clienteSinCompraMinima: excepciones.origenMinimo === 'cliente',
        })

        if (!resultado.success) {
          // El motivo más común es stock: el hook reserva contra los pedidos
          // offline que ya están en la cola, así que dice exactamente qué falta.
          const detalle = resultado.itemsSinStock?.length
            ? resultado.itemsSinStock
                .map(i => `${i.nombre}: pediste ${i.solicitado}, quedan ${i.disponible}`)
                .join('\n')
            : resultado.error || 'No se pudo guardar el pedido sin conexión.'
          notify.error(`No se pudo guardar el pedido:\n${detalle}`)
          setGuardando(false)
          return
        }

        resetNuevoPedido()
        setModalPedidoOpen(false)
        notify.warning(
          isOnline
            ? MENSAJE_ALTA_EN_DUDA_ENCOLADA
            : 'Sin conexión: el pedido quedó guardado en el teléfono y se va a sincronizar solo ' +
              'cuando vuelva la señal. El cobro no se guarda con el pedido: cuando vuelva la señal, cargalo a mano desde la ficha del pedido.',
          { persist: true },
        )
        setGuardando(false)
        return
      }

      const pedidoCreado = await mandarAlta({
        offlineId: altaId,
        clienteId: nuevoPedido.clienteId,
        items: itemsParaCrear,
        origenes,
        total: totalConDescuento,
        usuarioId: user?.id ?? null,
        notas: nuevoPedido.notas,
        formaPago: nuevoPedido.formaPago,
        estadoPago: nuevoPedido.estadoPago,
        montoPagado: nuevoPedido.montoPagado,
        fecha: nuevoPedido.fecha,
        tipoFactura,
        totalNeto,
        totalIva,
        fechaEntregaProgramada: nuevoPedido.fechaEntregaProgramada,
        preventistaId: nuevoPedido.preventistaId ?? null,
        ...(excepcionVenta ? { excepcion: excepcionVenta } : {}),
      })
      // Check-in GPS: ya tenemos el resultado capturado (sincrono para
      // preventistas, null para admin). Persistimos directo, sin esperar.
      if (gps && pedidoCreado?.id) {
        const pedidoId = pedidoCreado.id
        void registrarGpsPedido(pedidoId, gps, motivoOmision)
      }

      // El selector "Estado de Pago" del alta declaraba un cobro que NUNCA se
      // registraba: `montoPagado` llegaba hasta la capa de la query y ahí se
      // descartaba (`crear_pedido_completo` no tiene `p_monto_pagado`), así que
      // el trigger dejaba el pedido en 'pendiente' con monto_pagado 0. El
      // preventista cobraba $50.000 en el mostrador, veía "Pedido creado
      // correctamente", y al día siguiente el chofer llegaba con la boleta
      // marcada impaga y se lo cobraba de nuevo al cliente.
      //
      // El pago va DESPUÉS del alta a propósito: necesita el id del pedido, y su
      // fallo no puede invalidar un pedido que ya existe. Insertar en `pagos`
      // alcanza — `recalcular_monto_pagado_pedido` (mig 035) recalcula
      // monto_pagado y estado_pago en cascada.
      //
      // El cargo de envío lo decide el servidor y se suma a lo que se paga:
      // `totalConDescuento` es sólo de productos. Sin sumarlo, una alta
      // "pagada" dejaba el pedido parcial debiendo el envío. Se usa el cargo que
      // devolvió el servidor (no el que mostró el carrito, que puede haber
      // cambiado); sin él —respuesta anterior a la migración— vale 0.
      const cargoServidor = pedidoCreado?.cargoEnvio ?? 0
      const totalConEnvio = totalConDescuento + cargoServidor
      // Lo que el servidor guardó (productos + cargo). Con respuesta anterior a
      // la migración no viene: se lo reconstruye.
      const totalGuardado = pedidoCreado?.total ?? totalConEnvio
      // #1469: la boleta nueva absorbe el saldo a favor del cliente al crearse.
      // Lo absorbido ya está cobrado: el cobro del alta es lo que falta, o el
      // servidor lo rechaza por pasarse del saldo de la boleta.
      const saldoAFavorAlta = pedidoCreado?.saldoAFavorAplicado ?? 0
      // #1509: lo que el modal descontó del cobro por el saldo a favor, con la
      // misma cuenta que el modal (la lista y el envío que él mostró). Con
      // "Pagado" quien carga cobró eso, y es lo que se registra: si el servidor
      // absorbió menos (caché viejo, otra alta del mismo cliente), el sistema
      // no puede registrar plata que no entró.
      const saldoMostrado = saldoMostradoAlta({
        saldoCuenta: clientesOperativos.find(c => String(c.id) === String(nuevoPedido.clienteId))?.saldo_cuenta,
        totalConEnvio: totalConDescuento + cargoEnvioConExcepcion(totalConDescuento, reglaMinimoDe(politicas), excepciones),
        puedeVerDeuda: puedeVerDeudaCliente(rolPerfil),
        esVB: esTipoVB(nuevoPedido.tipoFactura || 'ZZ'),
        isOffline: !isOnline,
      })
      // I2 de la revisión de B12a, H4 de la de C7 y decisión 5 del dueño: el server devolvió el pedido propio que
      // ya había entrado y cambió (se editó o se canceló). No se creó nada: NO se registra ningún cobro y el aviso
      // dice el total que quedó y que hay que cobrarlo desde el pedido.
      const avisoYaEntro = avisoAltaQueYaHabiaEntrado(pedidoCreado, {
        clienteId: nuevoPedido.clienteId,
        total: totalConDescuento,
        tipoFactura: nuevoPedido.tipoFactura,
        // El total final que el carrito mostró: productos + el envío que mostraba (N2 de la revisión de C7).
        cargoMostrado: cargoEnvioConExcepcion(totalConDescuento, reglaMinimoDe(politicas), excepciones),
      })
      const montoDelAlta = montoCobroDelAlta({
        estadoPago: nuevoPedido.estadoPago,
        montoDeclarado: Number(nuevoPedido.montoPagado) || 0,
        totalConEnvio,
        totalGuardado,
        saldoAplicado: saldoAFavorAlta,
        saldoMostrado,
        volvioDistinto: avisoYaEntro !== null,
      })

      // El carrito mostró un envío y el servidor decidió otro (la política
      // cambió mientras se armaba el pedido): el cobro ya sigue al servidor, pero
      // quien cobra tiene que enterarse.
      if (typeof pedidoCreado?.cargoEnvio === 'number' && !avisoYaEntro) {
        const cargoMostrado = cargoEnvioConExcepcion(totalConDescuento, reglaMinimoDe(politicas), excepciones)
        if (Math.abs(pedidoCreado.cargoEnvio - cargoMostrado) >= 0.01) {
          notify.warning(
            pedidoCreado.cargoEnvio > 0
              ? `El envío del pedido #${pedidoCreado.id} quedó en ${formatPrecio(pedidoCreado.cargoEnvio)}` +
                (cargoMostrado > 0 ? ` (el carrito mostraba ${formatPrecio(cargoMostrado)}).` : ' (el carrito no mostraba envío).')
              : `El pedido #${pedidoCreado.id} no lleva envío (el carrito mostraba ${formatPrecio(cargoMostrado)}).`,
            { persist: true },
          )
        }
      }

      let cobroAltaFallo = false
      if (montoDelAlta > 0 && pedidoCreado?.id) {
        const cobroAlta = {
          pedidoId: String(pedidoCreado.id),
          // La plata entra hoy, aunque el pedido sea de otro día (#1293): la
          // RPC sólo le acepta otra fecha al admin, y con la del pedido el
          // cobro de un pedido de ayer fallaba con el pedido ya creado.
          fechaPago: fechaLocalISO(),
          observaciones: nuevoPedido.estadoPago === 'parcial' ? 'Pago parcial al crear el pedido' : 'Pago al crear el pedido',
          pagos: [{ formaPago: nuevoPedido.formaPago, monto: montoDelAlta }],
          clientRequestIds: [requestIdAlta(`alta|${pedidoCreado.id}|${montoDelAlta}|${nuevoPedido.formaPago}`)],
          // El pedido recién creado no tiene más cobros que el saldo a favor que absorbió.
          pagadoAntes: saldoAFavorAlta,
        }
        try {
          // Si falla, se cobra desde la ficha del pedido: el modal de pago lo
          // propone con esta misma clave (#1410).
          await cobrarRecordandoSinConfirmar(cobroAlta, () => registrarPago({
            clienteId: nuevoPedido.clienteId,
            pedidoId: String(pedidoCreado.id),
            monto: montoDelAlta,
            formaPago: nuevoPedido.formaPago,
            notas: cobroAlta.observaciones,
            fecha: cobroAlta.fechaPago,
            usuarioId: user?.id ?? null,
            clientRequestId: cobroAlta.clientRequestIds[0],
          }))
        } catch (pagoErr) {
          cobroAltaFallo = true
          // El pedido ya existe: el mensaje tiene que decir exactamente eso y
          // qué hacer, no un "error al crear pedido" que invita a recargarlo.
          notify.error(
            `El pedido #${pedidoCreado.id} ${pedidoCreado.idempotente ? 'ya existía' : 'se creó'}, pero no se pudo registrar el cobro de ` +
              `${formatPrecio(montoDelAlta)}: ${(pagoErr as Error).message}. ` +
              'Registralo desde la ficha del pedido.',
            { persist: true },
          )
        }
      }

      resetNuevoPedido()
      setModalPedidoOpen(false)
      // #1469: decisión del dueño: quien carga ve cuánto saldo a favor se aplicó.
      const avisoSaldoFavor = pedidoCreado?.id
        ? mensajeSaldoAFavorAlta(pedidoCreado.id, saldoAFavorAlta, pedidoCreado.saldoAFavorOtras ?? 0)
        : null
      // Si el pedido ya había entrado y cambió, decir «Pedido creado» mentía: se dice qué pasó (y que no hay cobro),
      // con el saldo a favor aplicado si lo hubo, y queda a la vista.
      if (avisoYaEntro) notify.warning(avisoSaldoFavor ? `${avisoYaEntro} ${avisoSaldoFavor}` : avisoYaEntro, { persist: true })
      else if (avisoSaldoFavor) notify.success(`Pedido creado correctamente. ${avisoSaldoFavor}`, { persist: true })
      else notify.success('Pedido creado correctamente')
      // #1503: si se registró menos de lo que se declaró cobrar, quien cobró lo
      // tiene que saber: la diferencia está en su mano y no en el sistema. Si el
      // cobro falló, ya lo dice su error.
      const avisoRecorte = pedidoCreado?.id && !cobroAltaFallo && !avisoYaEntro
        ? avisoCobroAltaRecortado({
            pedidoId: pedidoCreado.id,
            estadoPago: nuevoPedido.estadoPago,
            montoDeclarado: Number(nuevoPedido.montoPagado) || 0,
            totalConEnvio,
            registrado: montoDelAlta,
            saldoAplicado: saldoAFavorAlta,
            saldoMostrado,
            totalGuardado,
          })
        : null
      if (avisoRecorte) notify.warning(avisoRecorte, { persist: true })
    } catch (e) {
      // D56 (1563-b7): falló por la red con la clave en duda. No se encola sola ni
      // se tira: el modal queda abierto con el pedido y ofrece guardarlo en la cola
      // con esta misma clave. Volver a tocar Confirmar reintenta con la misma.
      const enDuda = altaIdRef.current
      if (!encolar && enDuda && ofrecerColaTrasFallo(e, enDuda)) {
        setAltaParaCola({ gps, motivoOmision, claveId: enDuda.id, huella: huellaDeOfertaCola(nuevoPedido, itemsFinales) })
        setGuardando(false)
        return
      }
      // "No se pudo determinar la sucursal activa" casi siempre es el token, no
      // la sucursal: se traduce y se renueva la sesión para que el reintento
      // funcione. Ver src/utils/sesionVencida.ts.
      const crudo = (e as Error).message
      const mensaje = await explicarErrorDeSesion(crudo)
      notify.error(mensaje === crudo ? 'Error al crear pedido: ' + crudo : mensaje)
      // #1191: un combo que llegó a su tope o cambió: se vuelven a pedir los
      // combos, para que el carrito deje de armar el que ya no vale.
      if (esRechazoDeCombo(e)) void queryClient.invalidateQueries({ queryKey: ['combos'] })
    }
    setGuardando(false)
  }, [nuevoPedido, motivoDatosAlta, itemsFinales, preciosResueltos, lineasConCombos, totalConCombos, descuentoClientePct, descuentoPorCategoria, mandarAlta, user, resetNuevoPedido, acuniarIdDeAlta, notify, productos, registrarGpsPedido, registrarPago, requestIdAlta, isOnline, guardarPedidoOffline, clienteNuevoPedido, regaloMueveStockPorPromo, queryClient, politicas, clientesOperativos, rolPerfil, isAdmin])

  // D56: la oferta vale mientras el formulario sea el del intento que falló.
  // Sin el cobro (H4): la cola lo descarta, así que tocarlo no hace otro pedido.
  const huellaFormularioAlta = useMemo(() => huellaDeOfertaCola(nuevoPedido, itemsFinales), [nuevoPedido, itemsFinales])
  const ofrecerColaAlta = altaParaCola !== null && altaParaCola.huella === huellaFormularioAlta
  const handleGuardarAltaEnCola = useCallback(async () => {
    const oferta = altaParaCola
    if (!oferta) return
    // La oferta se limpia sólo si el encolado sale bien (`resetNuevoPedido`): si
    // falla (stock local, mínimo, almacenamiento), sigue ahí con su error (H4).
    setGuardando(true)
    await ejecutarCreacionPedido(oferta.gps, oferta.motivoOmision, { aCola: { claveId: oferta.claveId } })
  }, [altaParaCola, ejecutarCreacionPedido])

  // Handler que arranca el flujo: captura GPS si preventista, decide si bloquear,
  // pedir motivo, o crear directo.
  const handleGuardarPedido = useCallback(async () => {
    if (!nuevoPedido.clienteId || nuevoPedido.items.length === 0) {
      notify.warning('Seleccioná cliente y productos')
      return
    }
    // Un "parcial" sin monto es un pedido que dice estar cobrado a medias y no
    // tiene ningún pago detrás. Se corta acá y no después de crearlo.
    // Vale blanco sólo para un cliente habilitado (el servidor lo revalida).
    if (esTipoVB(nuevoPedido.tipoFactura) && !clienteHabilitadoVB(clienteNuevoPedido as { tipo_factura_default?: string } | undefined)) {
      notify.warning(MENSAJE_CLIENTE_NO_HABILITADO_VB)
      return
    }
    if (!esTipoVB(nuevoPedido.tipoFactura) && nuevoPedido.estadoPago === 'parcial' && !(Number(nuevoPedido.montoPagado) > 0)) {
      notify.warning('Ingresá el monto del pago parcial')
      return
    }
    // Un intento nuevo: la oferta de la cola (D56) vuelve a salir si éste también falla.
    setAltaParaCola(null)
    // Un reparto del regalo que no cierra no se aplica (`orquestarPrecios` deja
    // el regalo default): guardarlo así le mandaría al cliente otra cosa que la
    // que eligió el admin. ModalPedido ya bloquea el confirmar; esto es la defensa.
    if (!esTipoVB(nuevoPedido.tipoFactura) && regalosInvalidos && regalosInvalidos.length > 0) {
      notify.warning('El reparto del regalo no suma la cantidad de la bonificación. Corregilo antes de confirmar.')
      return
    }
    setGuardando(true)

    // Admin / encargado: sin GPS, flujo histórico.
    if (!isPreventista) {
      await ejecutarCreacionPedido(null)
      return
    }

    // Preventista: capturar GPS sincrónicamente antes de crear el pedido.
    // - 'ok' → crear pedido directo.
    // - cualquier otro, también 'denied' (#1602: siguió sin GPS desde la
    //   pantalla de bloqueo) → ModalMotivoSinGps para justificar.
    const gps = await capturarGps()
    if (!pideMotivoSinGps(gps.status)) {
      await ejecutarCreacionPedido(gps)
      return
    }
    // Ubicación bloqueada: el motivo se pide en el primer pedido del día y los
    // demás lo reutilizan (decisión del dueño). Cada pedido lo guarda igual.
    const motivoDeHoy = motivoSinGpsDeHoy(gps.status)
    if (motivoDeHoy) {
      await ejecutarCreacionPedido(gps, motivoDeHoy)
      return
    }
    // Guardamos el GpsResult y dejamos que el ModalMotivoSinGps maneje el
    // resto. El botón Confirmar del ModalPedido queda deshabilitado porque
    // guardando sigue en true hasta que se confirme o cancele el motivo.
    gpsPendingRef.current = gps
    setMotivoGpsPending({ status: gps.status })
  }, [nuevoPedido, regalosInvalidos, isPreventista, capturarGps, ejecutarCreacionPedido, notify, clienteNuevoPedido])

  const handleConfirmarMotivoGps = useCallback(async (motivo: string) => {
    const gps = gpsPendingRef.current
    setMotivoGpsPending(null)
    gpsPendingRef.current = null
    if (!gps) {
      setGuardando(false)
      return
    }
    recordarMotivoSinGps(gps.status, motivo)
    await ejecutarCreacionPedido(gps, motivo)
  }, [ejecutarCreacionPedido])

  const handleCancelarMotivoGps = useCallback(() => {
    setMotivoGpsPending(null)
    gpsPendingRef.current = null
    setGuardando(false)
  }, [])

  // ModalExportarPDF handlers (lazy PDF generation)
  const handleExportarOrdenPreparacion = useCallback(async (pedidosExport: PedidoDB[]) => {
    try {
      const { generarOrdenPreparacion } = await importConRecarga(() => import('../../lib/pdfExport'))
      generarOrdenPreparacion(pedidosExport)
    } catch (e) { notify.error((e as Error).message) }
  }, [notify])

  const handleExportarHojaRuta = useCallback(async (transportista: PerfilDB | undefined, pedidosExport: PedidoDB[], fechaRuta: string) => {
    if (!transportista) return
    try {
      const { generarHojaRutaOptimizada } = await importConRecarga(() => import('../../lib/pdfExport'))
      generarHojaRutaOptimizada(transportista, pedidosExport, { fecha: fechaRuta })
    } catch (e) { notify.error((e as Error).message) }
  }, [notify])

  const handleExportarManifiesto = useCallback(async (transportista: PerfilDB | undefined, pedidosExport: PedidoDB[], fechaRuta: string) => {
    if (!transportista) return
    try {
      const { generarManifiestoCarga } = await importConRecarga(() => import('../../lib/pdfExport'))
      generarManifiestoCarga(transportista, pedidosExport, { fecha: fechaRuta }, opcionesManifiesto)
    } catch (e) { notify.error((e as Error).message) }
  }, [notify, opcionesManifiesto])

  const handleExportarHojaRutaYManifiesto = useCallback(async (transportista: PerfilDB | undefined, pedidosExport: PedidoDB[], fechaRuta: string) => {
    if (!transportista) return
    try {
      const { generarHojaRutaYManifiesto } = await importConRecarga(() => import('../../lib/pdfExport'))
      generarHojaRutaYManifiesto(transportista, pedidosExport, { fecha: fechaRuta }, opcionesManifiesto)
    } catch (e) { notify.error((e as Error).message) }
  }, [notify, opcionesManifiesto])

  const handleImprimirComandas = useCallback(async (pedidosExport: PedidoDB[]) => {
    try {
      const { generarComandasMultiples } = await importConRecarga(() => import('../../lib/pdfExport'))
      // El rol decide si un vale blanco sale con precios por línea (= costo) o sólo con el total.
      // #1191: el nombre del combo al lado de cada línea de combo.
      generarComandasMultiples(pedidosExport, { rol: rolPerfil, nombresCombos })
    } catch (e) { notify.error((e as Error).message) }
  }, [notify, rolPerfil, nombresCombos])

  // ModalGestionRutas handlers
  // Aplica el orden optimizado y persiste el recorrido del día
  // (aplicar_ordenes_rutas, #1677, con la lógica de aplicar_orden_ruta): actualiza
  // pedidos.orden_entrega, edita en el lugar el recorrido en_curso del
  // transportista o crea uno, y marca las barridas, en UNA llamada. Un recorrido
  // vigente por transportista por día.
  // Las polylines se pasan por argumento (no se leen de rutaOptimizada del
  // closure) para evitar usar un valor viejo cuando se encadena optimizar→aplicar.
  const aplicarOrden = useCallback(async (data: OrdenAGuardar): Promise<{ ok: true } | { ok: false; mensaje: string }> => {
    setGuardando(true)
    let resultado: { ok: true } | { ok: false; mensaje: string }
    try {
      const { data: res, error } = await supabase.rpc('aplicar_ordenes_rutas', {
        p_rutas: [{
          transportista_id: data.transportistaId,
          pedidos: data.ordenOptimizado.map(p => ({ pedido_id: p.pedido_id, orden_entrega: p.orden })),
          distancia: data.distancia,
          duracion: data.duracion != null ? Math.round(data.duracion) : null,
          // Ruta real sobre las calles (encoded polylines de Google) para
          // dibujarla en el mapa del transportista y del admin.
          polylines: data.polylines ?? null,
        }],
        // Fecha de entrega elegida por el admin (default mañana en la UI).
        p_fecha: data.fecha,
        // La barrida de cada parada (mig 142): un dato informativo. Va en la misma
        // llamada, y si no se puede marcar la ruta se guarda igual (barridas_ok).
        // Incluye las paradas sin coordenadas: la hoja de ruta separa por barrida y
        // sin este dato la despensa que cierra a las 14 salía sin etiqueta de bloque.
        p_barridas: barridasDe(data.ordenOptimizado),
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que la ruta se guardó. Revisá antes de reintentar.')
      // La ruta de un chofer que ya no reparte (o que el server rechazó) vuelve en
      // `fallidas` y no deja nada guardado (D1 del dueño).
      const [fallida] = rutasFallidas(res)
      if (fallida) {
        throw new RutaRechazada(avisoRutaFallida(fallida, transportistas.find(t => t.id === data.transportistaId)?.nombre))
      }
      if (barridasSinMarcar(res)) console.error('[rutas] la ruta se guardó pero no se pudieron marcar las barridas')
      // No cerramos el modal: queda en la vista de resultado (confirmación +
      // export PDF). El admin cierra con "Cerrar" (que limpia la ruta).
      notify.success('Ruta del día armada y guardada')
      resultado = { ok: true }
    } catch (e) {
      const motivo = (e as Error).message
      notify.error('Error al guardar la ruta: ' + motivo)
      resultado = {
        ok: false,
        // `esFalloDeRed` no: con el navegador sin señal da true también para lo que el servidor rechazó.
        mensaje: (e instanceof ErrorDeSupabase && e.sinServidor) || esGatewayCaido(e)
          ? 'Se cortó la conexión y no se pudo confirmar: la ruta puede haber quedado guardada. Guardarla de nuevo no la duplica.'
          : e instanceof RutaRechazada ? motivo : `La ruta no se guardó: ${motivo}`,
      }
    } finally {
      // Refresca lista paginada + pool rutable (prefijo 'pedidos'), recorridos,
      // la ruta del transportista, la ruta existente (para re-editar) y el
      // resumen para re-descargar la hoja de ruta. También si falló: con la
      // respuesta perdida la ruta puede haber quedado guardada (03-2).
      queryClient.invalidateQueries({ queryKey: ['pedidos'] })
      queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] })
      queryClient.invalidateQueries({ queryKey: ['recorrido-existente'] })
      queryClient.invalidateQueries({ queryKey: ['recorridos-hoja-ruta'] })
    }
    setGuardando(false)
    return resultado
  }, [notify, queryClient, transportistas])

  // Guarda la ruta y, recién si se guardó, la publica como resultado: el modal prende «Ruta
  // guardada» y los botones de imprimir con `rutaOptimizada` (03-2). Si no, queda en
  // `rutaSinGuardar` con el mismo orden, para «Guardar de nuevo» sin optimizar otra vez.
  // Sin confirm de reemplazo: si ya hay una ruta para ese transportista+fecha, el modal la cargó
  // pre-tildada y el RPC (mig 088) la edita in-place (no duplica).
  const guardarRuta = useCallback(async (armado: number, orden: OrdenAGuardar, resultado: RutaOptimizadaResponse, horario: HorarioReparto | null) => {
    const guardado = await aplicarOrden(orden)
    if (armado !== armadoRef.current) return
    if (guardado.ok) {
      setRutaSinGuardar(null)
      setRutaOptimizada(resultado)
    } else {
      setRutaSinGuardar({ mensaje: guardado.mensaje, orden, resultado, horario })
    }
  }, [aplicarOrden, setRutaOptimizada])

  const handleReintentarGuardado = useCallback(() => {
    if (rutaSinGuardar) void guardarRuta(armadoRef.current, rutaSinGuardar.orden, rutaSinGuardar.resultado, rutaSinGuardar.horario)
  }, [rutaSinGuardar, guardarRuta])

  // La identidad de lo que quedó sin guardar: el modal ofrece «Guardar de nuevo» sólo si la
  // selección en pantalla sigue siendo esa.
  const guardadoFallido = useMemo(() => rutaSinGuardar && {
    mensaje: rutaSinGuardar.mensaje,
    transportistaId: rutaSinGuardar.orden.transportistaId,
    fecha: rutaSinGuardar.orden.fecha,
    pedidoIds: rutaSinGuardar.orden.ordenOptimizado.map(o => String(o.pedido_id)),
    ...rutaSinGuardar.horario,
  }, [rutaSinGuardar])

  // Un armado nuevo (de un chofer o dividido), o cerrar la ventana, saca lo del anterior: el
  // resultado y los errores. Si no, después de dividir quedaba el «Guardar de nuevo» viejo, que
  // pisa el orden nuevo.
  const descartarArmado = useCallback((): number => {
    limpiarRuta()
    setRutaSinGuardar(null)
    setRutaMultiResultado(null)
    return ++armadoRef.current
  }, [limpiarRuta])

  // El orden final de la ruta con lo que contestó el optimizador, y su guardado. Sin `ruta`
  // (guardar sin optimizar, 03-5) ninguna parada viene ordenada: van todas por el camino de los
  // clientes sin ubicación, por franja horaria y en el orden de la lista, sin hora estimada.
  const ordenarYGuardar = useCallback(async (armado: number, transportistaId: string, pedidosSeleccionados: PedidoDB[], fecha: string, ruta: (RutaOptimizadaResponse & HorarioReparto) | null) => {
    type ParadaPlan = { pedido_id: string; barrida?: Barrida; hora_estimada?: string }
    // La barrida de cada parada es la EFECTIVA (vecinos adelantados, ver
    // absorberVecinos): la misma que viajo al optimizador y la que imprime la
    // hoja. Se fija aca y no se confia en el eco, para que las etiquetas que se
    // guardan y el bloque donde se intercalan las sin coordenadas no difieran.
    const efectivas = barridasEfectivas(pedidosSeleccionados, p => horarioParaRutear(p.cliente))
    const optimizados = ((ruta?.orden_optimizado ?? []) as Array<ParadaPlan & { orden: number }>)
      .map(o => ({ ...o, barrida: efectivas.get(String(o.pedido_id)) ?? o.barrida }))
    // Los pedidos sin coordenadas NO los devuelve el optimizador (Google necesita
    // el punto), pero igual son entregables y deben formar parte de la ruta. Van
    // al final de SU barrida, no al final de la ruta: sin coordenadas no se sabe
    // por dónde queda la parada, pero sí a qué hora abre y cierra el cliente.
    const idsOptimizados = new Set(optimizados.map(o => String(o.pedido_id)))
    const sinCoordenadas = pedidosSeleccionados
      .filter(p => !idsOptimizados.has(String(p.id)))
      .map((p): ParadaPlan & { barrida: Barrida } => ({
        pedido_id: p.id,
        barrida: efectivas.get(String(p.id)) ?? clasificarBarrida(horarioParaRutear(p.cliente)).barrida,
        // Sin coordenadas el optimizador no las planifica: no hay hora estimada.
        hora_estimada: undefined,
      }))

    const ordenFinal = intercalarSinCoordenadas(optimizados, sinCoordenadas)
    if (ordenFinal.length === 0) return

    await guardarRuta(armado, {
      ordenOptimizado: ordenFinal,
      transportistaId,
      distancia: ruta?.distancia_total ?? null,
      duracion: ruta?.duracion_total ?? null,
      polylines: ruta?.polylines ?? null,
      fecha,
    }, {
      // La ruta REALMENTE armada (optimizadas + sin coordenadas), con la distancia y la
      // duración de la respuesta del optimizador.
      ...(ruta ?? { sin_optimizar: true }),
      success: true,
      transportista_id: transportistaId,
      fecha,
      pedidos: pedidosSeleccionados,
      total_pedidos: ordenFinal.length,
      orden_optimizado: ordenFinal.map(o => ({
        pedido_id: o.pedido_id,
        orden: o.orden,
        // El horario que planificó el optimizador: el modal lo contrasta contra
        // el del cliente para avisar qué paradas caen fuera de hora.
        hora_estimada: o.hora_estimada,
      })),
    }, ruta && { horaInicio: ruta.horaInicio, horaFin: ruta.horaFin })
  }, [guardarRuta])

  // Armar ruta del día: optimiza los pedidos seleccionados y los guarda en un
  // solo paso (sin botón "optimizar" separado).
  const handleArmarRutaDelDia = useCallback(async (transportistaId: string, pedidosSeleccionados: PedidoDB[], fecha: string, horaInicio: string, horaFin: string) => {
    if (!transportistaId || pedidosSeleccionados.length === 0) return
    const armado = descartarArmado()
    const ruta = await optimizarRutaConDeposito(transportistaId, pedidosSeleccionados, fecha, horaInicio, horaFin)
    // ruta es null solo si la optimización falló de verdad (error de red/servicio):
    // optimizarRuta ya dejó el mensaje, y el modal ofrece guardar sin optimizar.
    if (!ruta) return
    await ordenarYGuardar(armado, transportistaId, pedidosSeleccionados, fecha, { ...ruta, horaInicio, horaFin })
  }, [optimizarRutaConDeposito, ordenarYGuardar, descartarArmado])

  // La salida cuando el optimizador falla o no contesta (03-5).
  const handleGuardarSinOptimizar = useCallback(async (transportistaId: string, pedidosSeleccionados: PedidoDB[], fecha: string) => {
    if (!transportistaId || pedidosSeleccionados.length === 0) return
    await ordenarYGuardar(descartarArmado(), transportistaId, pedidosSeleccionados, fecha, null)
  }, [ordenarYGuardar, descartarArmado])

  // Split multi-repartidor: optimiza dividiendo los pedidos entre N choferes y
  // persiste un recorrido por chofer, todos en una llamada (aplicar_ordenes_rutas, #1677).
  // Los pedidos sin coordenadas (que el optimizador no rutea) se reparten por
  // zona preferida o round-robin antes de persistir.
  const handleArmarRutaMulti = useCallback(async (repartidores: RepartidorParam[], pedidosSeleccionados: PedidoDB[], fecha: string, horaInicio: string, horaFin: string) => {
    if (!repartidores.length || pedidosSeleccionados.length === 0) return
    descartarArmado()
    const resp = await optimizarRutaMultiConDeposito(repartidores, pedidosSeleccionados, fecha, horaInicio, horaFin)
    if (!resp) return // error ya notificado por el hook

    const byId = new Map(pedidosSeleccionados.map(p => [String(p.id), p]))

    // Orden por repartidor desde el resultado del optimizador (geocodificados).
    // Barrida efectiva sobre toda la seleccion: es la que viajo al optimizador.
    const efectivas = barridasEfectivas(pedidosSeleccionados, p => horarioParaRutear(p.cliente))
    const ruteadasPorRep = new Map<string, Array<{ pedido_id: string; barrida?: Barrida }>>()
    for (const rep of repartidores) ruteadasPorRep.set(rep.transportista_id, [])
    for (const r of resp.recorridos) {
      ruteadasPorRep.set(
        r.transportista_id,
        (r.orden_optimizado ?? [])
          .slice()
          .sort((a, b) => a.orden - b.orden)
          .map(o => ({ pedido_id: String(o.pedido_id), barrida: efectivas.get(String(o.pedido_id)) ?? o.barrida })),
      )
    }

    // Pedidos que el optimizador NO ruteó → repartir por zona preferida (si el
    // cliente tiene zona) o round-robin. Se intercalan en el bloque horario que
    // les toca, no al final del recorrido del chofer.
    //
    // Se derivan de lo que volvió, no del campo `pedidos_sin_coordenadas_ids`.
    // Con `resp.x ?? fallback` el fallback NUNCA disparaba: la edge devuelve un
    // array VACÍO, no null, y `??` sólo cae ante null/undefined. En Taco Pozo
    // —129 de 134 clientes sin coordenadas— eso significaba armar dos rutas de
    // una parada y perder las otras 38 sin ningún aviso.
    //
    // Hay DOS motivos para quedar afuera y se tratan distinto (#1549, FRT-05; la
    // regla está en `repartirPedidosSinRuta`). Los que la edge devuelve en `skipped`
    // el optimizador sí los vio y no los pudo acomodar (el máximo de paradas de los
    // choferes, una ventana): se reparten sólo hasta el cupo que le queda a cada
    // chofer y el resto queda sin asignar. Todo lo demás es «sin coordenadas»: se
    // reparte siempre, como antes, para que ninguno se pierda en silencio.
    const ruteadosIds = new Set<string>()
    for (const lista of ruteadasPorRep.values()) {
      for (const o of lista) ruteadosIds.add(String(o.pedido_id))
    }
    const sinRuta = pedidosSeleccionados
      .filter(p => !ruteadosIds.has(String(p.id)))
      .map(p => ({
        id: String(p.id),
        zonaId: p.cliente?.zona_id != null ? Number(p.cliente.zona_id) : null,
      }))
    const reparto = repartirPedidosSinRuta({
      repartidores,
      ruteadasPorChofer: new Map([...ruteadasPorRep].map(([id, lista]) => [id, lista.length])),
      pedidosSinRuta: sinRuta,
      skipped: resp.skipped ?? [],
    })
    const sinCoordsPorRep = new Map<string, Array<{ pedido_id: string; barrida: Barrida }>>()
    for (const rep of repartidores) sinCoordsPorRep.set(rep.transportista_id, [])
    for (const a of reparto.asignados) {
      sinCoordsPorRep.get(a.transportistaId)!.push({
        pedido_id: a.pedidoId,
        barrida: clasificarBarrida(horarioParaRutear(byId.get(a.pedidoId)?.cliente)).barrida,
      })
    }
    const sinCoordsCount = reparto.asignados.filter(a => a.motivo === 'sin_coordenadas').length
    const sobrantesConCupoCount = reparto.asignados.length - sinCoordsCount
    const sinAsignarCount = reparto.sinAsignar.length

    const ordenPorRep = new Map<string, Array<{ pedido_id: string; orden: number; barrida: Barrida | null }>>()
    for (const rep of repartidores) {
      ordenPorRep.set(
        rep.transportista_id,
        intercalarSinCoordenadas(
          ruteadasPorRep.get(rep.transportista_id) ?? [],
          sinCoordsPorRep.get(rep.transportista_id) ?? [],
        ),
      )
    }

    // Métricas (distancia/duración/polylines) por chofer desde el optimizador.
    const metricsByRep = new Map(resp.recorridos.map(r => [r.transportista_id, r]))

    // Que no sea silencioso: el encargado tiene que saber que esas paradas
    // entraron sin orden geográfico y por qué, para poder acomodarlas a mano.
    if (sinCoordsCount > 0) {
      notify.warning(
        `${sinCoordsCount} ${sinCoordsCount === 1 ? 'pedido se repartió' : 'pedidos se repartieron'} ` +
          'sin optimizar por falta de coordenadas del cliente. Revisá su lugar en la ruta.',
      )
    }
    if (sobrantesConCupoCount > 0) {
      notify.warning(
        `${sobrantesConCupoCount} ${sobrantesConCupoCount === 1 ? 'pedido que el optimizador no pudo acomodar se sumó' : 'pedidos que el optimizador no pudo acomodar se sumaron'} ` +
          'sin optimizar a un chofer con cupo. Revisá su lugar en la ruta.',
      )
    }
    if (sinAsignarCount > 0) {
      notify.warning(
        `${sinAsignarCount} ${sinAsignarCount === 1 ? 'pedido quedó' : 'pedidos quedaron'} sin chofer: ` +
          'el optimizador no los pudo acomodar y a los choferes no les queda cupo. No se repartieron por encima del máximo de paradas.',
      )
    }

    setGuardando(true)
    const recorridosUI: RutaMultiResultadoUI['recorridos'] = []
    try {
      // Todas las rutas y sus barridas en UNA llamada (#1677). Cada chofer es su
      // unidad (decisión del dueño D1, 07/12): las rutas de los que andan se guardan,
      // y la del que se rechaza (lo desactivaron mientras se armaba) no deja nada y
      // vuelve en `fallidas`, para avisarlo con su nombre. Antes iba un
      // aplicar_orden_ruta por chofer y el error no decía qué había quedado (#1549).
      const conPedidos = repartidores.filter(rep => (ordenPorRep.get(rep.transportista_id) ?? []).length > 0)
      const { data: res, error } = await supabase.rpc('aplicar_ordenes_rutas', {
        p_rutas: conPedidos.map(rep => {
          const lista = ordenPorRep.get(rep.transportista_id) ?? []
          const m = metricsByRep.get(rep.transportista_id)
          return {
            transportista_id: rep.transportista_id,
            pedidos: lista.map(o => ({ pedido_id: o.pedido_id, orden_entrega: o.orden })),
            distancia: m?.distancia_total ?? null,
            duracion: m?.duracion_total != null ? Math.round(m.duracion_total) : null,
            polylines: m?.polylines ?? null,
          }
        }),
        p_fecha: fecha,
        // Barridas de todos los choferes en la misma llamada. Informativo: si no se
        // pueden marcar, las rutas se guardan igual (barridas_ok).
        p_barridas: barridasDe([...ordenPorRep.values()].flat()),
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que las rutas se guardaron. Revisá si quedaron armadas antes de reintentar.')
      if (barridasSinMarcar(res)) console.error('[rutas] las rutas se guardaron pero no se pudieron marcar las barridas')
      const fallidas = rutasFallidas(res)
      const noGuardados = new Set(fallidas.map(f => f.transportistaId))
      for (const f of fallidas) {
        notify.error(avisoRutaFallida(f, transportistas.find(t => t.id === f.transportistaId)?.nombre))
      }
      for (const rep of conPedidos.filter(r => !noGuardados.has(r.transportista_id))) {
        const lista = ordenPorRep.get(rep.transportista_id) ?? []
        const m = metricsByRep.get(rep.transportista_id)
        recorridosUI.push({
          transportista_id: rep.transportista_id,
          transportista_nombre: transportistas.find(t => t.id === rep.transportista_id)?.nombre || 'Transportista',
          total_pedidos: lista.length,
          distancia_formato: m?.distancia_formato,
          duracion_formato: m?.duracion_formato,
          pedido_ids: lista.slice().sort((a, b) => a.orden - b.orden).map(o => o.pedido_id),
        })
      }

      // `skipped` del resultado son sólo los que de verdad quedaron sin chofer; los
      // que se repartieron en el cupo de alguien ya figuran en su recorrido.
      if (recorridosUI.length > 0) {
        setRutaMultiResultado({ recorridos: recorridosUI, skipped: reparto.sinAsignar })
        notify.success(
          `Ruta dividida en ${recorridosUI.length} recorrido(s)` +
          (sinAsignarCount > 0 ? ` · ${sinAsignarCount} pedido(s) sin asignar` : ''),
        )
      }
    } catch (e) {
      notify.error('Error al guardar las rutas: ' + (e as Error).message)
    } finally {
      // Con la respuesta perdida las rutas pueden haber quedado guardadas: sin
      // refrescar, la pantalla seguía con la lista de antes (#1549).
      queryClient.invalidateQueries({ queryKey: ['pedidos'] })
      queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] })
      queryClient.invalidateQueries({ queryKey: ['recorrido-existente'] })
      queryClient.invalidateQueries({ queryKey: ['rutas-en-curso'] })
      queryClient.invalidateQueries({ queryKey: ['recorridos-hoja-ruta'] })
    }
    setGuardando(false)
  }, [optimizarRutaMultiConDeposito, transportistas, notify, queryClient, descartarArmado])

  // Crea una parada de cambio/devolución (pedido especial canal='cambio'). La
  // usa tanto el modal de armar ruta (que además la suma a la selección con el
  // pedido_id que devuelve) como la pantalla de Pedidos. Devuelve el pedido_id.
  const handleCrearCambioEnRuta = useCallback(async (data: RegistrarCambioInput): Promise<string | null> => {
    try {
      const pedidoId = await crearCambioEnRutaMut.mutateAsync(data)
      notify.success('Cambio/devolución agregado como parada')
      return pedidoId != null ? String(pedidoId) : null
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'No se pudo crear la parada de cambio')
      return null
    }
  }, [crearCambioEnRutaMut, notify])

  const handleExportarHojaRutaOptimizada = useCallback(async (transportista: PerfilDB | undefined, pedidosOrdenados: PedidoDB[], infoRuta: { fecha: string; distancia_formato?: string; duracion_formato?: string }) => {
    try {
      const { generarHojaRutaOptimizada } = await importConRecarga(() => import('../../lib/pdfExport'))
      if (transportista) generarHojaRutaOptimizada(transportista, pedidosOrdenados, infoRuta)
    } catch (e) { notify.error((e as Error).message) }
  }, [notify])

  const handleExportarManifiestoOptimizado = useCallback(async (transportista: PerfilDB | undefined, pedidosOrdenados: PedidoDB[], infoRuta: { fecha: string; distancia_formato?: string; duracion_formato?: string }) => {
    try {
      const { generarManifiestoCarga } = await importConRecarga(() => import('../../lib/pdfExport'))
      if (transportista) generarManifiestoCarga(transportista, pedidosOrdenados, infoRuta, opcionesManifiesto)
    } catch (e) { notify.error((e as Error).message) }
  }, [notify, opcionesManifiesto])

  const handleExportarHojaRutaYManifiestoOptimizado = useCallback(async (transportista: PerfilDB | undefined, pedidosOrdenados: PedidoDB[], infoRuta: { fecha: string; distancia_formato?: string; duracion_formato?: string }) => {
    try {
      const { generarHojaRutaYManifiesto } = await importConRecarga(() => import('../../lib/pdfExport'))
      if (transportista) generarHojaRutaYManifiesto(transportista, pedidosOrdenados, infoRuta, opcionesManifiesto)
    } catch (e) { notify.error((e as Error).message) }
  }, [notify, opcionesManifiesto])

  // ModalEntregaConSalvedad handlers
  // Idempotente via client_request_id (mig 049): el RPC hace short-circuit si ya
  // creo la salvedad con ese UUID.
  //
  // El UUID lo trae el caller (`salvedad.clientRequestId`), y eso es lo que hace
  // que sirva: antes se acuñaba uno nuevo ACA, dentro del loop, en cada
  // invocacion. Asi solo cubria el retry interno de retryWithBackoff —que
  // ademas nunca disparaba, ver retryWithBackoff.ts— y no el reintento del
  // usuario: si el lote fallaba a la mitad y volvia a tocar "Confirmar", las
  // salvedades que si habian entrado se aplicaban de nuevo, el total bajaba dos
  // veces y el stock volvia dos veces.
  const handleSaveSalvedades = useCallback(async (salvedades: RegistrarSalvedadInput[]): Promise<RegistrarSalvedadResult[]> => {
    const results: RegistrarSalvedadResult[] = []
    // Un plazo vencido es una red que no pasa datos: seguir con las demás sería
    // esperar otro plazo por cada una (#1366).
    let sinRespuesta = false
    for (const salvedad of salvedades) {
      if (sinRespuesta) {
        results.push({
          success: false,
          error: 'No se llegó a enviar: se cortó la conexión en la salvedad anterior. Revisá el pedido antes de volver a intentar.',
        })
        continue
      }
      const clientRequestId = salvedad.clientRequestId || nuevoRequestId()
      try {
        const { data, error } = await escrituraIdempotente(
          async (signal) => {
            const response = await supabase.rpc('registrar_salvedad', {
              p_pedido_id: parseInt(String(salvedad.pedidoId), 10),
              p_pedido_item_id: parseInt(String(salvedad.pedidoItemId), 10),
              p_cantidad_afectada: salvedad.cantidadAfectada,
              p_motivo: salvedad.motivo,
              p_descripcion: salvedad.descripcion || null,
              p_foto_url: salvedad.fotoUrl || null,
              p_devolver_stock: salvedad.devolverStock !== false,
              p_client_request_id: clientRequestId,
            }).abortSignal(signal)
            // supabase-js puede devolver errores de red en `error` en lugar de
            // lanzarlos. Re-lanzamos como Error para que el reintento de
            // escrituraIdempotente pueda capturarlo y decidir reintentar.
            if (response.error && isTransientNetworkError(response.error)) {
              const e = new Error(response.error.message || 'Load failed')
              throw e
            }
            return response
          },
          'Sin respuesta del servidor: la salvedad puede haber quedado registrada. Revisá el pedido antes de volver a intentar.',
        )
        if (error) {
          // `error` es el objeto plano de supabase-js. Un timeout de withTimeout o un
          // navigator.onLine === false no son "transitorios" para el reintento de arriba
          // pero tampoco hubo servidor: errorDeSupabase los traduce, y el mensaje del
          // servidor (el que trae `code`) pasa intacto (#1062). El texto es el mismo del
          // catch de abajo; reintentar es seguro porque la RPC es idempotente por client_request_id.
          results.push({
            success: false,
            error: errorDeSupabase(error, 'Sin conexion estable. Volve a intentar cuando tengas senal.').message,
          })
        } else {
          const result = data as Record<string, unknown> | null
          results.push({
            success: !!result?.success,
            error: result?.success ? undefined : String(result?.error || 'Error desconocido'),
            codigo: result?.codigo ? String(result.codigo) : undefined,
            // #1700: la de la oficina nace resuelta; el aviso de la entrega lo dice.
            estado_resolucion: result?.estado_resolucion ? String(result.estado_resolucion) : undefined,
          })
        }
      } catch (err) {
        // El único ErrorDeSupabase que sale de acá es el plazo vencido.
        if (err instanceof ErrorDeSupabase) sinRespuesta = true
        const msg = err instanceof ErrorDeSupabase
          ? err.message
          : err instanceof Error
          ? (isTransientNetworkError(err)
              ? 'Sin conexion estable. Volve a intentar cuando tengas senal.'
              : err.message)
          : 'Error desconocido'
        results.push({ success: false, error: msg })
      }
    }
    // Invalidar cache de productos y pedidos para reflejar cambios de stock y totales
    queryClient.invalidateQueries({ queryKey: ['productos'] })
    queryClient.invalidateQueries({ queryKey: ['pedidos'] })
    // Una salvedad sobre un regalo libera su cupo de promo (1543-b4).
    void invalidarCuposPromo(queryClient)
    // FRT-2: una salvedad baja el total de la boleta, y con él el saldo del cliente.
    queryClient.invalidateQueries({ queryKey: ['clientes'] })
    // FRT-01 (#1549): la pantalla del chofer no lee de `['pedidos']` sino de su ruta
    // (`['recorrido-activo']`, staleTime 60 s). Sin esto seguía en «A COBRAR» con el
    // total de antes de la salvedad y el cobro proponía ese monto (el server lo
    // rechaza, pero el cliente ya había puesto la plata en la mano). Se espera el
    // refetch, como en el cobro: al cerrarse el modal el chofer sigue con el saldo
    // nuevo. `invalidateQueries` no tira si el refetch falla (sin red queda lo que había).
    queryClient.invalidateQueries({ queryKey: ['recorridos-hoja-ruta'] })
    await queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] })
    ultimasSalvedadesRef.current = results
    return results
  }, [queryClient])

  // Handler single-salvedad para la vista transportista (wrapper sobre bulk)
  const handleRegistrarSalvedadSingle = useCallback(async (data: {
    pedidoId: string;
    pedidoItemId: string;
    cantidadAfectada: number;
    motivo: import('../../types').MotivoSalvedad;
    descripcion?: string;
    fotoUrl?: string;
    devolverStock: boolean;
    clientRequestId?: string;
  }): Promise<RegistrarSalvedadResult> => {
    const results = await handleSaveSalvedades([data])
    return results[0] ?? { success: false, error: 'Sin respuesta del servidor' }
  }, [handleSaveSalvedades])

  // Handler de registrar pago desde la vista transportista. Usa usePagos +
  // invalida cache de pedidos para refrescar monto_pagado / estado_pago.
  // OJO con `['recorrido-activo']`: la pantalla del chofer NO lee de
  // `['pedidos']`, lee de esa query (useRecorridoActivoQuery). Sin invalidarla,
  // el cobro entraba en la base pero la ruta seguía mostrando la parada como
  // impaga y el header con el total por cobrar viejo.
  const handleRegistrarPagoTransportista = useCallback(async (data: {
    clienteId: string;
    pedidoId: string | null;
    monto: number;
    formaPago: string;
    referencia: string;
    notas: string;
    fecha: string;
    clientRequestId?: string;
  }) => {
    const pago = await registrarPago({
      clienteId: data.clienteId,
      pedidoId: data.pedidoId,
      monto: data.monto,
      formaPago: data.formaPago,
      referencia: data.referencia,
      notas: data.notas,
      fecha: data.fecha,
      usuarioId: user?.id ?? null,
      clientRequestId: data.clientRequestId,
    })
    queryClient.invalidateQueries({ queryKey: ['pedidos'] })
    // Se espera el refetch: al cerrarse el modal se marca entregado, y esa rama
    // depende de que la ruta ya esté al día.
    await queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] })
    return pago
  }, [registrarPago, queryClient, user?.id])

  // Pago dividido sobre la boleta de una parada: UNA llamada a
  // `registrar_pagos_pedido` con todas las formas y una sola clave (COB-F-3).
  const handleRegistrarPagoDivididoTransportista = useCallback(async (data: {
    clienteId: string;
    pedidoId: string;
    pagos: Array<{ formaPago: string; monto: number }>;
    notas: string;
    fecha: string;
    clientRequestId: string;
  }) => {
    const cobro = await registrarPagosBatch({
      clienteId: data.clienteId,
      pedidoId: data.pedidoId,
      fecha: data.fecha,
      observaciones: data.notas,
      pagos: data.pagos,
      clientRequestIds: [data.clientRequestId],
    })
    queryClient.invalidateQueries({ queryKey: ['pedidos'] })
    await queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] })
    const ultimo = cobro.pagos[cobro.pagos.length - 1]
    if (!ultimo) {
      throw new Error('El pago no se pudo confirmar. Revisá la cuenta del cliente antes de cargarlo de nuevo.')
    }
    return { ...ultimo, idempotentReplay: cobro.idempotentReplay }
  }, [registrarPagosBatch, queryClient])

  const handleMarcarEntregadoConSalvedadConfirm = useCallback(async () => {
    if (!pedidoParaSalvedad) return
    try {
      await cambiarEstado.mutateAsync({ pedidoId: pedidoParaSalvedad.id, nuevoEstado: 'entregado' })
      setModalEntregaSalvedadOpen(false)
      setPedidoParaSalvedad(null)
      notify.success(mensajeEntregaConSalvedades(ultimasSalvedadesRef.current))
      ultimasSalvedadesRef.current = []
    } catch (e) { notify.error((e as Error).message) }
  }, [pedidoParaSalvedad, cambiarEstado, notify])

  // Confirm modal config object (matching ModalConfirmacion's config prop)
  const confirmModalConfig = confirmConfig.visible ? {
    visible: true,
    tipo: confirmConfig.tipo || ('warning' as const),
    titulo: confirmConfig.titulo || '',
    mensaje: confirmConfig.mensaje || '',
    // Sin esto, «Confirmar entrega» y «Confirmar cambio/devolución» perdían el
    // campo de fecha y toda entrega quedaba con la de hoy (#804).
    campoFecha: confirmConfig.campoFecha,
    onConfirm: confirmConfig.onConfirm || (() => {}),
  } : null

  // C4b v2: el origen del precio que no se pudo registrar se ofrece reintentar al cerrar el editor
  // (la confirmación del container queda detrás del modal abierto).
  useEffect(() => {
    if (!origenPendiente || modalEditarOpen || confirmConfig.visible) return
    const pendiente = origenPendiente
    setOrigenPendiente(null)
    setConfirmConfig({
      visible: true,
      tipo: 'warning',
      titulo: 'Falta registrar el origen de los precios',
      mensaje: `${mensajeOrigenPendiente(pendiente.pedidoId)} ¿Reintentar ahora?`,
      onConfirm: async () => {
        setConfirmConfig({ visible: false })
        const r = await registrarOrigenPrecios(supabase.rpc.bind(supabase), pendiente.pedidoId, pendiente.origenes)
        if (r.ok) {
          notify.success(`Se registró el origen de los precios del pedido #${pendiente.pedidoId}`)
        } else {
          notify.error(mensajeOrigenPendiente(pendiente.pedidoId), { persist: true })
          setOrigenPendiente(pendiente)
        }
      },
    })
  }, [origenPendiente, modalEditarOpen, confirmConfig.visible, notify])

  return (
    <>
      {/* Una linea de resumen que despliega los dos paneles de alerta (#714):
          los que volvieron sin entregar (mig 144), que van arriba de la lista
          porque vuelven a 'pendiente' y ahi se confunden con los nuevos, y los
          que quedaron trabados en 'asignado', que no los ve el pool de "Armar
          ruta" y sin este panel no aparecen en ninguna pantalla. El de trabados
          dispara el MISMO handler que la fila del pedido — el boton ya existia,
          lo que faltaba era enterarse de que habia que usarlo. */}
      <AvisosPedidos
        enabled={isAdmin || isEncargado}
        onVolverAPendiente={p => handleVolverAPendiente(p as unknown as PedidoDB)}
      />

      <Suspense fallback={<LoadingState />}>
        <VistaPedidos
          pedidos={pedidos}
          gpsPorPedido={gpsPorPedido}
          saldoActualizadoAt={pedidosActualizadosAt}
          totalCount={totalCount}
          statsSummary={statsSummary}
          statsCargando={cargandoStats && !errorStats}
          statsError={errorStats}
          onRetryStats={() => { void refetchStats() }}
          paginaActual={paginaActual}
          totalPaginas={totalPaginas}
          busqueda={busqueda}
          filtros={filtros}
          isAdmin={isAdmin}
          isPreventista={isPreventista}
          isTransportista={isTransportista}
          isEncargado={isEncargado}
          isDeposito={isDeposito}
          modoRuta={modoRuta}
          onVerMiRuta={puedeAlternarRuta ? verMiRuta : undefined}
          onSalirDeRuta={salirDeRuta}
          paradasPendientes={paradasPendientes}
          userId={user?.id ?? ''}
          clientes={clientes}
          productos={productos}
          transportistas={transportistas}
          usuarios={usuarios}
          loading={loadingPedidos}
          buscando={!pedidoPuntual && (pedidosDeOtraPagina || busqueda !== debouncedBusqueda)}
          error={errorPedidos}
          onRetry={refetchPedidos}
          exportando={exportando}
          onBusquedaChange={handleBusquedaChange}
          onFiltrosChange={handleFiltrosChange}
          onLimpiarFiltros={!pedidoPuntual && (hayFiltrosPuestos || busqueda !== '') ? handleLimpiarFiltros : undefined}
          onPageChange={handlePageChange}
          onVerTodos={verTodosLosPedidos}
          onNuevoPedido={() => setModalPedidoOpen(true)}
          onOptimizarRuta={() => setModalOptimizarRutaOpen(true)}
          onCambioEnRuta={(isAdmin || isEncargado) ? () => setCambioEnRutaOpen(true) : undefined}
          onExportarPDF={() => setModalExportarPDFOpen(true)}
          onExportarExcel={handleExportarExcel}
          onVerHistorial={handleVerHistorial}
          onEditarPedido={handleEditarPedido}
          onEditarNotas={handleEditarNotas}
          onMarcarEnPreparacion={handleMarcarEnPreparacion}
          onVolverAPendiente={handleVolverAPendiente}
          onMarcarEntregado={handleMarcarEntregado}
          onMarcarEntregadoConSalvedad={handleMarcarEntregadoConSalvedad}
          onDesmarcarEntregado={handleDesmarcarEntregado}
          onAnularSalvedad={isAdmin ? handleAnularSalvedad : undefined}
          onNotaCreditoVenta={puedeCrearNotaCreditoVenta(perfil?.rol) ? setPedidoParaNotaCredito : undefined}
          onCancelarPedido={handleCancelarPedido}
          onRevertirCancelacion={handleRevertirCancelacion}
          onEntregasMasivas={() => setModalEntregasMasivasOpen(true)}
          onPagosMasivos={() => setModalPagosMasivosOpen(true)}
          onEntregaYPagoMasivos={() => setModalEntregaYPagoMasivosOpen(true)}
          onMarcarVisita={() => setModalMarcarVisitaOpen(true)}
          onVerVisitasHoy={() => setModalVisitasHoyOpen(true)}
          onRegistrarSalvedad={handleRegistrarSalvedadSingle}
          onRegistrarPago={handleRegistrarPagoTransportista}
          onRegistrarPagoDividido={handleRegistrarPagoDivididoTransportista}
          onAbrirPagoPedido={abrirCobro}
          onEntregarSinCobrar={handleEntregarSinCobrar}
        />
      </Suspense>

      {/* Modal Confirmación */}
      {confirmConfig.visible && (
        <Suspense fallback={null}>
          <ModalConfirmacion
            config={confirmModalConfig}
            onClose={() => setConfirmConfig({ visible: false })}
          />
        </Suspense>
      )}

      {/* Modal Nuevo Pedido */}
      {modalPedidoOpen && (
        <Suspense fallback={null}>
          <ModalPedido
            productos={productos}
            clientes={clientesOperativos}
            categorias={[...new Set(filtrarProductosOperativos(productos).map(p => p.categoria).filter(Boolean))] as string[]}
            nuevoPedido={nuevoPedido}
            regalosOverride={regalosOverride}
            onCambiarRegaloCreacion={handleCambiarRegaloCreacion}
            promosEliminadas={promosEliminadas}
            onEliminarPromoCreacion={handleEliminarPromoCreacion}
            onRestaurarPromoCreacion={handleRestaurarPromoCreacion}
            zonasDelAlta={zonasRuta.filter(z => zonasDelPreventista.includes(String(z.id)))}
            onClose={cerrarAlta}
            onClienteChange={(id: string) => setNuevoPedido(prev => ({
              ...prev,
              clienteId: id,
              // Preseleccionar FC/ZZ/VB según el default del cliente (mig 116); pisable
              // por pedido. Un cliente de consumo interno arranca en vale blanco.
              tipoFactura: tipoFacturaInicial(clientes.find(c => String(c.id) === String(id)) as { tipo_factura_default?: string } | undefined),
            }))}
            // `cantidad` la manda el modal con el mínimo de venta del producto
            // (mig 147). Antes este handler declaraba sólo `productoId` y
            // hardcodeaba 1 en las dos ramas: tocar un fardo de mínimo 3 lo
            // cargaba con 1, aparecía el cartel ámbar de violación de mínimo y
            // el confirmar quedaba en gris. El sistema conocía el mínimo y
            // obligaba a tipearlo a mano, con el cliente esperando.
            onAgregarItem={(productoId: string, cantidad = 1, precio?: number) => {
              setNuevoPedido(prev => {
                const existe = prev.items.find(i => i.productoId === productoId)
                const producto = productos.find(p => p.id === productoId)
                // El mínimo es un piso, no un múltiplo: sólo manda al agregar el
                // producto por primera vez. Si ya está en el carrito el piso ya
                // se cumplió y cada toque suma un paso: de a uno, o de a N si el
                // producto se vende de a N (#1774).
                if (existe) {
                  return { ...prev, items: prev.items.map(i => i.productoId === productoId ? { ...i, cantidad: sumarDeA(i.cantidad, producto?.venta_de_a) } : i) }
                }
                return { ...prev, items: [...prev.items, { productoId, cantidad, precioUnitario: precio ?? producto?.precio ?? 0 }] }
              })
            }}
            onActualizarCantidad={(productoId: string, cantidad: number) => {
              if (cantidad <= 0) {
                setNuevoPedido(prev => ({ ...prev, items: prev.items.filter(i => i.productoId !== productoId) }))
              } else {
                setNuevoPedido(prev => ({ ...prev, items: prev.items.map(i => i.productoId === productoId ? { ...i, cantidad } : i) }))
              }
            }}
            onActualizarPrecio={(productoId: string, precio: number) => {
              setNuevoPedido(prev => ({
                ...prev,
                items: prev.items.map(i =>
                  i.productoId === productoId
                    ? { ...i, precioUnitario: precio, precioOverride: true }
                    : i
                )
              }))
            }}
            onCrearCliente={async (clienteData: Record<string, unknown>) => {
              try {
                const idsAsignados = preventistaIdsDelAlta({ isAdmin, isPreventista, userId: user?.id })
                const dbData = {
                  razon_social: (clienteData.razonSocial as string) || (clienteData.nombreFantasia as string) || '',
                  nombre_fantasia: (clienteData.nombreFantasia as string) || (clienteData.nombre as string) || '',
                  direccion: (clienteData.direccion as string) || '',
                  telefono: (clienteData.telefono as string) || undefined,
                  zona_id: (clienteData.zona_id as string | undefined) || undefined,
                  latitud: (clienteData.latitud as number | null) ?? null,
                  longitud: (clienteData.longitud as number | null) ?? null,
                  horarios_atencion: (clienteData.horariosAtencion as string) || undefined,
                  dias_atencion: (clienteData.dias_atencion as string | null) ?? null,
                  duplicado_confirmado: Boolean(clienteData.duplicadoConfirmado),
                  // FRV-2 (tanda 6, decisión del dueño): el cliente que da de alta un preventista
                  // queda asignado a él, como en /clientes. Sin esto nacía «libre» (visible para
                  // todos los preventistas). El admin no manda nada: queda sin asignar, como hoy.
                  ...(idsAsignados && idsAsignados.length > 0 ? { preventista_ids: idsAsignados } : {}),
                }
                const huella = JSON.stringify(dbData)
                const newCliente = await crearClienteMut.mutateAsync({ ...dbData, clave: claveAltaCliente(huella) })
                claveAltaCliente.olvidar([huella])
                notify.success(`Cliente "${newCliente.nombre_fantasia}" creado`)
                return { id: newCliente.id }
              } catch (e) {
                notify.error((e as Error).message || 'Error al crear cliente')
                throw e
              }
            }}
            onVerificarDuplicado={(data) => verificarDuplicadoCliente(data)}
            onGuardarHorarioCliente={async (clienteId, patch) => {
              // Mutación aparte y previa a la creación del pedido: si falla, el
              // pedido armado no se pierde y el error se muestra en el bloque.
              try {
                await actualizarClienteMut.mutateAsync({ id: clienteId, data: patch })
              } catch (e) {
                const msg = (e as Error).message || 'No se pudo guardar el horario'
                notify.error(msg)
                throw e
              }
            }}
            onGuardar={handleGuardarPedido}
            onGuardarEnCola={ofrecerColaAlta ? handleGuardarAltaEnCola : undefined}
            guardando={guardando}
            isAdmin={isAdmin}
            isPreventista={isPreventista}
            isEncargado={isEncargado}
            onNotasChange={(notas: string) => setNuevoPedido(prev => ({ ...prev, notas }))}
            onFormaPagoChange={(fp: string) => setNuevoPedido(prev => ({ ...prev, formaPago: fp }))}
            onEstadoPagoChange={(ep: string) => setNuevoPedido(prev => ({
              ...prev,
              estadoPago: ep,
              // Al salir de "parcial" el monto tipeado deja de tener sentido:
              // si queda, se cobraría de más al confirmar.
              montoPagado: ep === 'parcial' ? prev.montoPagado : 0,
            }))}
            onMontoPagadoChange={(m: number) => setNuevoPedido(prev => ({ ...prev, montoPagado: m }))}
            onFechaChange={(fecha: string) => setNuevoPedido(prev => ({ ...prev, fecha }))}
            onTipoFacturaChange={(tipo: TipoComprobanteVenta) => setNuevoPedido(prev => ({ ...prev, tipoFactura: tipo }))}
            onFechaEntregaProgramadaChange={(fecha: string) => setNuevoPedido(prev => ({ ...prev, fechaEntregaProgramada: fecha }))}
            onPreventistaChange={(preventistaId: string) => setNuevoPedido(prev => ({ ...prev, preventistaId }))}
            onExcepcionChange={(c: { minimo?: boolean; envio?: boolean; motivo?: string }) => setNuevoPedido(prev => ({
              ...prev,
              ...(c.minimo !== undefined ? { excepcionMinimo: c.minimo } : {}),
              ...(c.envio !== undefined ? { excepcionEnvio: c.envio } : {}),
              ...(c.motivo !== undefined ? { excepcionMotivo: c.motivo } : {}),
            }))}
            currentUserId={user?.id}
            isOffline={!isOnline}
            puedeVerDeuda={puedeVerDeudaCliente(perfil?.rol)}
            saldoActualizadoAt={clientesActualizadosAt}
          />
        </Suspense>
      )}


      {/* Modal Historial Pedido */}
      {modalHistorialOpen && pedidoHistorial && (
        <Suspense fallback={null}>
          <ModalHistorialPedido
            pedido={pedidoHistorial}
            historial={historialCambios as Parameters<typeof ModalHistorialPedido>[0]['historial']}
            loading={cargandoHistorial}
            error={errorHistorial}
            onReintentar={() => { void handleVerHistorial(pedidoHistorial) }}
            transportistas={transportistas}
            productos={productos}
            onClose={() => { setModalHistorialOpen(false); setPedidoHistorial(null) }}
          />
        </Suspense>
      )}

      {/* Modal Editar Pedido */}
      {modalEditarOpen && pedidoEditando && (
        <Suspense fallback={null}>
          <ModalEditarPedido
            pedido={pedidoEditando}
            productos={productos}
            // #1323: la comanda de un canje no se edita (el server la rechaza).
            canEditItems={pedidoEditando.canal !== 'cambio' && (
              isAdmin || isEncargado ||
              (isPreventista && preventistaPuedeEditar(pedidoEditando, user?.id))
            )}
            canEditPrices={isAdmin}
            canEditFechaEntrega={
              isAdmin || isEncargado ||
              (isPreventista && preventistaPuedeEditar(pedidoEditando, user?.id))
            }
            // #1155: la fecha del pedido, sólo admin y encargado.
            canEditFechaPedido={isAdmin || isEncargado}
            canSustituirRegalo={isAdmin || isEncargado}
            canCambiarRegaloDeProducto={isAdmin}
            canEliminarPromo={isAdmin || isPreventista || isEncargado}
            canEditPreventista={isAdmin}
            canCambiarCliente={isAdmin}
            clientes={clientes}
            onSave={handleGuardarEdicion}
            onSaveItems={handleGuardarItemsEdicion}
            // cargo_2_edicion: admin y encargado deciden el envío; el resto no.
            // Con el rol de la sucursal activa (effectiveRol), el mismo que usa
            // actualizar_pedido_items para respetar la decisión (#1232).
            esPreventista={!(isAdmin || isEncargado)}
            onCambiarPreventista={handleCambiarPreventistaPedido}
            onCambiarCliente={handleCambiarClientePedido}
            // #1376: sustituir o repartir un regalo le mueve el updated_at al pedido.
            onRegaloCambiado={(version) => { versionEdicion.current = versionTrasCambioPropio(versionEdicion.current, version) }}
            onClose={() => { setModalEditarOpen(false); setPedidoEditando(null) }}
            guardando={guardando}
          />
        </Suspense>
      )}

      {/* Modal Pago Pedido — registrar/anular pagos sobre un pedido.
          modoEntregaTransportista=true cuando el pedido fue abierto via Marcar Entregado
          (estado_pago != 'pagado'): un solo botón, y "Cuenta corriente (sin cobrar)" como
          forma de pago. Si el pedido no tiene chofer, lo pide ahí mismo (#1204). */}
      {modalPagoPedidoOpen && pedidoPago && (
        <Suspense fallback={null}>
          <ModalPagoPedido
            pedido={pedidoPago}
            pagosPrevios={pagosPreviosPedido}
            loadingPagosPrevios={loadingPagosPrevios}
            pagosPreviosFallaron={pagosPreviosFallaron}
            onReintentarPagosPrevios={() => { void refreshPagosPedido(String(pedidoPago.id)) }}
            onConfirmar={pedidoEntregaConPago ? handleEntregarConPago : handleConfirmarPago}
            onAnularPago={isAdmin && !pedidoEntregaConPago ? handleAnularPagoPedido : undefined}
            onQuitarDeBoleta={isAdmin && !pedidoEntregaConPago ? handleQuitarPagoDeBoleta : undefined}
            onEditarFormaPago={(isAdmin || isEncargado) && !pedidoEntregaConPago ? handleEditarFormaPagoPedido : undefined}
            soloAnulacion={esPedidoDeBaja(pedidoPago.estado)}
            isAdmin={isAdmin}
            diasAtrasFechaEntrega={politicas.diasAtrasFechaPedido}
            modoEntregaTransportista={!!pedidoEntregaConPago}
            onEntregarSinPago={pedidoEntregaConPago ? handleEntregarSinPago : undefined}
            pedirChofer={!!pedidoEntregaConPago && necesitaElegirChofer(pedidoEntregaConPago)}
            transportistas={transportistas}
            permitirRetiro={isAdmin || isEncargado}
            quienesCobran={quienesCobran}
            yoId={user?.id ?? null}
            admiteAdelantoSueldo={clientePagoEsEmpleado === true && !pedidoEntregaConPago && (isAdmin || isEncargado)}
            onClose={() => {
              setModalPagoPedidoOpen(false)
              setPedidoPago(null)
              setPedidoEntregaConPago(null)
              setPagosPreviosPedido([])
              setPagosPreviosFallaron(false)
            }}
            guardando={guardando}
          />
        </Suspense>
      )}

      {/* #1204: confirmar la entrega de un pedido sin chofer que no pasa por el cobro */}
      {pedidoSinChofer && (
        <Suspense fallback={null}>
          <ModalQuienRepartio
            pedido={pedidoSinChofer}
            transportistas={transportistas}
            permitirRetiro={isAdmin || isEncargado}
            onConfirm={(eleccion, fecha) => { void handleConfirmarEntregaConChofer(eleccion, fecha) }}
            onClose={() => setPedidoSinChofer(null)}
            esAdmin={isAdmin}
            diasAtrasFechaEntrega={politicas.diasAtrasFechaPedido}
          />
        </Suspense>
      )}

      {/* Modal Editar Notas (preventista) */}
      {modalNotasOpen && pedidoNotasEditando && (
        <Suspense fallback={null}>
          <ModalEditarNotas
            pedido={pedidoNotasEditando}
            onSave={handleGuardarNotas}
            onClose={() => { setModalNotasOpen(false); setPedidoNotasEditando(null) }}
            guardando={guardando}
          />
        </Suspense>
      )}

      {/* Modal Exportar PDF */}
      {modalExportarPDFOpen && (
        <Suspense fallback={null}>
          <ModalExportarPDF
            pedidos={pedidos}
            transportistas={transportistas}
            onExportarOrdenPreparacion={handleExportarOrdenPreparacion}
            onExportarHojaRuta={handleExportarHojaRuta}
            onExportarManifiesto={handleExportarManifiesto}
            onExportarHojaRutaYManifiesto={handleExportarHojaRutaYManifiesto}
            onImprimirComandas={handleImprimirComandas}
            fetchAllFilteredPedidos={fetchAllFilteredPedidos}
            onClose={() => setModalExportarPDFOpen(false)}
          />
        </Suspense>
      )}

      {/* Modal Optimizar Ruta */}
      {modalOptimizarRutaOpen && (
        <Suspense fallback={null}>
          <ModalGestionRutas
            transportistas={transportistas}
            pedidos={pedidosParaRuta}
            clientes={clientes}
            productos={productos}
            zonas={zonasRuta}
            onCrearCambio={handleCrearCambioEnRuta}
            onArmarRuta={handleArmarRutaDelDia as Parameters<typeof ModalGestionRutas>[0]['onArmarRuta']}
            onGuardarSinOptimizar={handleGuardarSinOptimizar as Parameters<typeof ModalGestionRutas>[0]['onGuardarSinOptimizar']}
            guardadoFallido={guardadoFallido}
            onReintentarGuardado={handleReintentarGuardado}
            onArmarRutaMulti={handleArmarRutaMulti as Parameters<typeof ModalGestionRutas>[0]['onArmarRutaMulti']}
            onExportarPDF={handleExportarHojaRutaOptimizada as Parameters<typeof ModalGestionRutas>[0]['onExportarPDF']}
            onImprimirComandas={handleImprimirComandas as Parameters<typeof ModalGestionRutas>[0]['onImprimirComandas']}
            onExportarManifiesto={handleExportarManifiestoOptimizado as Parameters<typeof ModalGestionRutas>[0]['onExportarManifiesto']}
            onExportarHojaRutaYManifiesto={handleExportarHojaRutaYManifiestoOptimizado as Parameters<typeof ModalGestionRutas>[0]['onExportarHojaRutaYManifiesto']}
            onClose={() => { setModalOptimizarRutaOpen(false); descartarArmado() }}
            loading={loadingOptimizacion || loadingPedidosRuta}
            guardando={guardando}
            rutaOptimizada={rutaOptimizada as Parameters<typeof ModalGestionRutas>[0]['rutaOptimizada']}
            rutaMulti={rutaMultiResultado}
            error={errorOptimizacion}
          />
        </Suspense>
      )}

      {/* Modal Cambio/Devolución como parada (desde la pantalla de Pedidos) */}
      {cambioEnRutaOpen && (
        <Suspense fallback={null}>
          <ModalCambioProducto
            clientes={clientesOperativos}
            productos={productos}
            modo="enRuta"
            onSave={async (data) => { await handleCrearCambioEnRuta(data as RegistrarCambioInput) }}
            onClose={() => setCambioEnRutaOpen(false)}
          />
        </Suspense>
      )}

      {/* Modal Entrega con Salvedad */}
      {modalEntregaSalvedadOpen && pedidoParaSalvedad && (
        <Suspense fallback={null}>
          <ModalEntregaConSalvedad
            pedido={pedidoParaSalvedad}
            onSave={handleSaveSalvedades as Parameters<typeof ModalEntregaConSalvedad>[0]['onSave']}
            onMarcarEntregado={handleMarcarEntregadoConSalvedadConfirm}
            onClose={() => { setModalEntregaSalvedadOpen(false); setPedidoParaSalvedad(null); ultimasSalvedadesRef.current = [] }}
          />
        </Suspense>
      )}

      {/* Anular una salvedad desde el pedido (#1760): sólo admin */}
      {salvedadAnular && puedeAnularSalvedad(perfil?.rol) && (
        <Suspense fallback={null}>
          <ModalAnularSalvedad
            salvedad={salvedadAnular}
            onAnular={(notas: string, destinoCobro?: DestinoCobroSalvedad) =>
              anularSalvedadMut.mutateAsync({ salvedadId: salvedadAnular.id, notas, ...(destinoCobro ? { destinoCobro } : {}) })}
            onAnularSoloMarca={async (motivo: string) => {
              await anularSalvedadSoloMarcaMut.mutateAsync({ salvedadId: salvedadAnular.id, motivo })
            }}
            onClose={() => setSalvedadAnular(null)}
          />
        </Suspense>
      )}

      {/* Modal Nota de crédito de venta (#833) */}
      {pedidoParaNotaCredito && (
        <Suspense fallback={null}>
          <ModalNotaCreditoVenta
            pedido={pedidoParaNotaCredito}
            onClose={() => setPedidoParaNotaCredito(null)}
            puedeImputar={puedeImputarCreditoAMano(perfil?.rol)}
          />
        </Suspense>
      )}

      {/* Modal Entregas Masivas */}
      {modalEntregasMasivasOpen && (
        <Suspense fallback={null}>
          <ModalEntregasMasivas
            transportistas={transportistas}
            onConfirm={handleEntregasMasivas}
            onClose={() => setModalEntregasMasivasOpen(false)}
            guardando={guardando}
            isAdmin={isAdmin}
          />
        </Suspense>
      )}


      {/* Modal Cancelar Pedido */}
      {modalCancelarOpen && pedidoCancelando && (
        <Suspense fallback={null}>
          <ModalCancelarPedido
            pedido={pedidoCancelando}
            onConfirm={handleConfirmarCancelacion}
            onClose={() => { setModalCancelarOpen(false); setPedidoCancelando(null) }}
            guardando={guardando}
          />
        </Suspense>
      )}

      {/* Modal Pagos Masivos */}
      {modalPagosMasivosOpen && (
        <Suspense fallback={null}>
          <ModalPagosMasivos
            onConfirm={handlePagosMasivos}
            onClose={() => setModalPagosMasivosOpen(false)}
            guardando={guardando}
            isEncargado={isEncargado}
            isAdmin={isAdmin}
            quienesCobran={quienesCobran}
            yoId={user?.id ?? null}
          />
        </Suspense>
      )}

      {/* Modal Entrega y Pago Masivos (combinado) */}
      {modalEntregaYPagoMasivosOpen && (
        <Suspense fallback={null}>
          <ModalEntregaYPagoMasivos
            transportistas={transportistas}
            onConfirm={handleEntregaYPagoMasivos}
            onClose={() => setModalEntregaYPagoMasivosOpen(false)}
            guardando={guardando}
            isEncargado={isEncargado}
            isAdmin={isAdmin}
            quienesCobran={quienesCobran}
            yoId={user?.id ?? null}
          />
        </Suspense>
      )}

      {/* Modal Marcar Visita (preventista) */}
      {modalMarcarVisitaOpen && (
        <Suspense fallback={null}>
          <ModalMarcarVisita
            clientes={clientesOperativos}
            userId={user?.id ?? null}
            isAdmin={isAdmin}
            isPreventista={isPreventista}
            onClose={() => setModalMarcarVisitaOpen(false)}
          />
        </Suspense>
      )}

      {/* Modal Visitas del día (preventista) */}
      {modalVisitasHoyOpen && (
        <Suspense fallback={null}>
          <ModalVisitasHoy
            userId={user?.id ?? null}
            onClose={() => setModalVisitasHoyOpen(false)}
          />
        </Suspense>
      )}

      {/* Modal de motivo cuando el GPS no es 'ok' al confirmar pedido (preventista).
          Sin `guardando`: el alta lo deja en true mientras espera el motivo, y con
          él el modal tenía deshabilitados «Confirmar sin GPS» y «Cancelar» (#1602):
          ningún motivo se podía confirmar. Confirmar lo cierra en el acto. */}
      {motivoGpsPending && (
        <Suspense fallback={null}>
          <ModalMotivoSinGps
            status={motivoGpsPending.status}
            onConfirm={handleConfirmarMotivoGps}
            onCancel={handleCancelarMotivoGps}
          />
        </Suspense>
      )}
    </>
  )
}
