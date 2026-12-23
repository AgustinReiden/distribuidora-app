import { Suspense, useState, useEffect, useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { LucideIcon } from 'lucide-react'
import { User, MapPin, Phone, CreditCard, ShoppingBag, TrendingUp, DollarSign, Clock, Package, ChevronDown, ChevronUp, FileText, Plus, AlertTriangle, CheckCircle, Tag, Building2, Percent, ArrowLeftRight, Trash2, FileMinus } from 'lucide-react'
import ModalBase from './ModalBase'
import QueryErrorState from '../layout/QueryErrorState'
import { Button } from '../ui/Button'
import { useFichaCliente, usePagos } from '../../hooks/supabase'
import { useAuthData } from '../../contexts/AuthDataContext'
import { useNotification } from '../../contexts/NotificationContext'
import { puedeRegistrarPagoCliente, puedeAnularPago, puedeImputarCreditoAMano, puedeAnularNotaCreditoVenta, puedeVerPreciosLineaPedido } from '../../lib/permisos'
import { formatPrecio as formatCurrency, formatFecha as formatDate, fechaLocalISO } from '../../utils/formatters'
import { Badge } from '../ui/Badge'
import { toneDeEstadoPedido, toneDeEstadoPago } from '../../lib/estadoTones'
import { logger } from '../../utils/logger'
import { vendedorDeLaFicha } from '../../utils/ventaCliente'
import { esAdelantoSueldo, filtrarPagosPorForma, filtroEfectivo, totalAdelantosSueldo, type FiltroFormaPago } from '../../utils/adelantosSueldo'
import { formaPagoLabel, esFormaPagoNoDineraria } from '../../constants/formasPago'
import NotasCreditoVentaCliente from './NotasCreditoVentaCliente'
import CanjesCliente from './CanjesCliente'
import { lazyWithReload } from '../../utils/lazyWithReload'
import { esSaldoAFavorAplicado, textoNotaCreditoAplicada } from '../../utils/saldoAFavor'
import { TOLERANCIA_CENTAVOS, faltantePedido } from '../../utils/imputacionCredito'
import type { CreditoAImputar } from './ModalImputarCredito'
import type { ClienteDB, PedidoDB, PagoDBWithUsuario, ResumenCuenta, EstadisticasCliente, PedidoClienteWithItems } from '../../types'

const ModalImputarCredito = lazyWithReload(() => import('./ModalImputarCredito'))
const ModalQuitarRedondeo = lazyWithReload(() => import('./ModalQuitarRedondeo'))

// =============================================================================
// TIPOS
// =============================================================================

/** Tipo de tab activa */
type ActiveTab = 'resumen' | 'pedidos' | 'pagos' | 'notas_credito' | 'canjes';

/** Props del componente principal */
export interface ModalFichaClienteProps {
  cliente: ClienteDB | null;
  onClose: () => void;
  onRegistrarPago?: (cliente: ClienteDB) => void;
  onVerPedido?: (pedido: PedidoDB) => void;
  /** Abre el modal de cambio/devolución como parada con el cliente fijo. */
  onCambioEnRuta?: (cliente: ClienteDB) => void;
}

/** Colores de tarjeta estadistica */
type StatCardColor = 'blue' | 'green' | 'purple' | 'red' | 'gray';

/** Props del componente StatCard */
interface StatCardProps {
  icon: LucideIcon;
  label: string;
  value: string | number;
  color: StatCardColor;
}

/** Tab de navegacion */
interface TabItem {
  id: ActiveTab;
  label: string;
  icon: LucideIcon;
}

/**
 * El día (argentino) en que se cargó el pago, si no es el de su fecha (04-7). El pedazo de un pago que
 * se partió nace el día en que se aplicó, no en el que se cargó: de ése no se dice nada.
 */
function cargadoOtroDia(pago: Pick<PagoDBWithUsuario, 'fecha' | 'created_at' | 'pago_origen_id'>): string | null {
  if (!pago.fecha || !pago.created_at || pago.pago_origen_id != null) return null
  const dia = fechaLocalISO(new Date(pago.created_at))
  return dia === pago.fecha ? null : dia
}

export default function ModalFichaCliente({ cliente, onClose, onRegistrarPago, onVerPedido, onCambioEnRuta }: ModalFichaClienteProps) {
  // `error` y `pedidosTotales` pueden faltar (un mock viejo del hook): sin error y sin
  // total, la ficha se comporta como siempre.
  const { perfil, rolesEfectivos } = useAuthData()
  // El preventista ve en las cifras de compra sólo lo que él le vendió (H-4 y #1773), como su Dashboard.
  const vendedorFicha = vendedorDeLaFicha(perfil?.id, rolesEfectivos)
  const { pedidosCliente, estadisticas, loading, error: errorFicha = false, pedidosTotales = 0, refetch: refetchFicha } = useFichaCliente(cliente?.id, vendedorFicha)
  // `errorPagos` puede faltar (un mock viejo del hook): sin él, la ficha se comporta como siempre.
  const { pagos, loading: loadingPagos, errorPagos = false, fetchPagosCliente, obtenerResumenCuenta, eliminarPago, desimputarPago } = usePagos()
  const notify = useNotification()
  const queryClient = useQueryClient()
  const rol = perfil?.rol
  const puedeRegistrarPago = puedeRegistrarPagoCliente(rol)
  const puedeAnular = puedeAnularPago(rol)
  // #1728: imputar a mano un saldo a favor es del admin; lo normal es que se impute solo.
  const puedeImputar = puedeImputarCreditoAMano(rol)
  // #1699 (PE): «Quitar redondeo» es de admin y encargado (lo hace cumplir la RPC).
  const puedeQuitarRedondeo = rol === 'admin' || rol === 'encargado'
  const [redondeoAQuitar, setRedondeoAQuitar] = useState<{ pagoId: string; pedidoId: string | null; redondeo: number } | null>(null)
  const [resumenCuenta, setResumenCuenta] = useState<ResumenCuenta | null>(null)
  // La RPC del resumen falló (COB-F-6): se muestra "no disponible", nunca un saldo
  // recalculado en el front, que cuenta los vales blancos como deuda.
  const [resumenNoDisponible, setResumenNoDisponible] = useState(false)
  const aplicarResumen = (res: ResumenCuenta | null): void => {
    setResumenCuenta(res)
    setResumenNoDisponible(res === null)
  }
  const [activeTab, setActiveTab] = useState<ActiveTab>('resumen')
  const [expandedPedido, setExpandedPedido] = useState<string | null>(null)
  // Anulacion de pagos (solo admin): confirmacion inline dentro del modal.
  const [anulandoId, setAnulandoId] = useState<string | null>(null)
  const [procesandoAnular, setProcesandoAnular] = useState<boolean>(false)
  // #832: filtro del historial por forma de pago + total de adelantos de sueldo.
  const [filtroPagosElegido, setFiltroPagos] = useState<FiltroFormaPago>('todos')
  const hayAdelantos = useMemo(() => pagos.some(esAdelantoSueldo), [pagos])
  const filtroPagos = filtroEfectivo(filtroPagosElegido, hayAdelantos)
  const pagosVisibles = useMemo(() => filtrarPagosPorForma(pagos, filtroPagos), [pagos, filtroPagos])
  const totalAdelantos = useMemo(() => totalAdelantosSueldo(pagos), [pagos])
  // Crédito a favor (pago sin pedido) que se está imputando a un pedido elegido.
  const [creditoAImputar, setCreditoAImputar] = useState<CreditoAImputar | null>(null)

  useEffect(() => {
    if (cliente?.id) {
      fetchPagosCliente(cliente.id)
      obtenerResumenCuenta(cliente.id)
        .then(aplicarResumen)
        .catch((err: Error) => {
          logger.error('Error al obtener resumen de cuenta:', err.message)
          aplicarResumen(null)
        })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cliente?.id])

  const saldoActual = useMemo((): number => {
    // Saldo = deuda real (resumenCuenta es la fuente de verdad). montoPendiente
    // ahora representa pedidos sin entregar, no deuda — no sirve como fallback.
    if (resumenCuenta?.saldo_actual !== undefined) return resumenCuenta.saldo_actual
    return 0
  }, [resumenCuenta])

  // Anular un pago (admin). El borrado dispara los triggers que revierten el
  // saldo del cliente (mig 086) y recalculan el pedido (mig 035). Lo frena la
  // caja cerrada: el DELETE de un pago de un día ya cerrado lo rechaza
  // `pagos_guard_anulacion_caja_cerrada` (mig 181). El saldo a favor aplicado a una
  // boleta (`esSaldoAFavorAplicado`) no se borra (mig 479, COB-2): se quita de la
  // boleta con `desimputar_pago` y vuelve a ser crédito suelto del cliente, sin
  // mover el saldo ni la caja.
  const handleConfirmarAnular = async (pago: PagoDBWithUsuario): Promise<void> => {
    if (!cliente?.id) return
    setProcesandoAnular(true)
    try {
      const quitar = esSaldoAFavorAplicado(pago)
      let yaEstabaSuelto = false
      let adelantoDevuelto: boolean | undefined = false
      if (quitar) {
        ;({ yaEstabaSuelto, adelantoDevuelto } = await desimputarPago(String(pago.id), String(pago.pedido_id)))
      } else {
        await eliminarPago(String(pago.id))
      }
      await fetchPagosCliente(cliente.id)
      const res = await obtenerResumenCuenta(cliente.id)
      aplicarResumen(res)
      // FRT-1 (#1544): la ficha (estadísticas y pedidos, con su estado de pago) es estado
      // local, no TanStack: invalidar `['pedidos']` no la refresca, y la boleta quedaba
      // «pagada» tras quitarle un pago.
      void refetchFicha()
      queryClient.invalidateQueries({ queryKey: ['clientes'] })
      queryClient.invalidateQueries({ queryKey: ['pedidos'] })
      // 1544-b1/b2: quitar el crédito de una NC lo deja suelto (la NC vuelve a figurar con saldo
      // por imputar), y la deuda vencida de la lista de mora cambia con el pago.
      queryClient.invalidateQueries({ queryKey: ['notas_credito_venta'] })
      queryClient.invalidateQueries({ queryKey: ['deudores-mora'] })
      notify.success(!quitar
        ? 'Pago anulado. Se ajustó el saldo del cliente.'
        : yaEstabaSuelto
          ? 'Ese pago ya estaba fuera de la boleta.'
          : adelantoDevuelto
            ? 'Se quitó el adelanto de la boleta: vuelve a la cuenta del empleado y la boleta lo vuelve a deber.'
            : 'Se quitó de la boleta: vuelve a saldo a favor del cliente.')
      setAnulandoId(null)
    } catch (err) {
      // El pago pudo haber dejado de existir (0 filas, 1559-b13): la lista tiene que mostrarlo.
      void fetchPagosCliente(cliente.id)
      notify.error(err instanceof Error ? err.message : esSaldoAFavorAplicado(pago) ? 'No se pudo quitar el pago de la boleta' : 'No se pudo anular el pago')
    } finally {
      setProcesandoAnular(false)
    }
  }

  // Pagos, saldo y estadísticas de la ficha son estado local (no TanStack): la
  // mutation invalida las queries, pero esto se refresca a mano.
  const refrescarTrasImputar = (): void => {
    if (!cliente?.id) return
    void fetchPagosCliente(cliente.id)
    void refetchFicha()
    obtenerResumenCuenta(cliente.id)
      .then(aplicarResumen)
      .catch(() => { aplicarResumen(null) })
  }

  const limiteCredito: number = cliente?.limite_credito || 0
  const creditoDisponible: number = limiteCredito - saldoActual
  const porcentajeUsado: number = limiteCredito > 0 ? (saldoActual / limiteCredito * 100) : 0
  const excedido: boolean = saldoActual > limiteCredito && limiteCredito > 0
  // El resumen todavía no llegó (ni como dato ni como falla): el saldo se ve como "—",
  // nunca como "$0 · Sin deuda" (FRT-3).
  const cargandoResumen: boolean = resumenCuenta === null && !resumenNoDisponible
  // La ficha falló y no hay estadísticas que mostrar: error con "Reintentar", no ceros.
  const fichaFallida: boolean = errorFicha && !estadisticas

  if (!cliente) return null

  return (
    <ModalBase title="Ficha Cliente" description={cliente.nombre_fantasia} onClose={onClose} maxWidth="max-w-4xl">
      <div className="flex flex-col">
        {/* Header */}
        <div className="px-5 pt-5 pb-5 border-b border-gray-200 dark:border-gray-700">
          <div className="flex items-start gap-4">
            <div className="w-16 h-16 bg-blue-600 rounded-xl flex items-center justify-center shrink-0">
              <User className="w-8 h-8 text-white" />
            </div>
            <div className="flex-1">
              <div className="flex items-center gap-3 flex-wrap">
                <h2 className="text-2xl font-bold text-gray-900 dark:text-white">{cliente.nombre_fantasia}</h2>
                {cliente.rubro && (
                  <span className="px-2 py-1 bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300 rounded-full text-xs font-medium flex items-center gap-1">
                    <Tag className="w-3 h-3" />
                    {cliente.rubro}
                  </span>
                )}
                {(cliente.descuento_porcentaje ?? 0) > 0 && (
                  <span className="px-2 py-1 bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 rounded-full text-xs font-medium flex items-center gap-1" title="Descuento precargado por el administrador">
                    <Percent className="w-3 h-3" />
                    Dto. {cliente.descuento_porcentaje}%
                  </span>
                )}
              </div>
              <p className="text-gray-600 dark:text-gray-400 flex items-center gap-1">
                <Building2 className="w-4 h-4" />
                {cliente.razon_social}
              </p>
              {cliente.cuit && (
                <p className="text-sm text-gray-500 dark:text-gray-400 mt-1">
                  CUIT: <span className="font-mono">{cliente.cuit}</span>
                </p>
              )}
              <div className="flex items-center gap-4 mt-2 text-sm text-gray-500 dark:text-gray-400 flex-wrap">
                {cliente.direccion && (
                  <span className="flex items-center gap-1">
                    <MapPin className="w-4 h-4" />
                    {cliente.direccion}
                  </span>
                )}
                {cliente.telefono && (
                  <span className="flex items-center gap-1">
                    <Phone className="w-4 h-4" />
                    {cliente.telefono}
                    {cliente.contacto && (
                      <span className="text-gray-400">({cliente.contacto})</span>
                    )}
                  </span>
                )}
              </div>
              {cliente.horarios_atencion && (
                <div className="flex items-center gap-1 mt-2 text-sm text-gray-500 dark:text-gray-400">
                  <Clock className="w-4 h-4" />
                  <span>{cliente.horarios_atencion}</span>
                </div>
              )}
            </div>
          </div>

          {/* Account Balance Card */}
          <div className={`mt-4 p-4 rounded-xl ${excedido ? 'bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800' : 'bg-blue-50 dark:bg-blue-900/20'}`}>
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400">Saldo Cuenta Corriente</p>
                {resumenNoDisponible ? (
                  <p role="status" className="text-lg font-semibold text-gray-500 dark:text-gray-400">
                    Saldo no disponible
                  </p>
                ) : cargandoResumen ? (
                  <p role="status" aria-label="Cargando saldo" className="text-3xl font-bold text-gray-400 dark:text-gray-500">
                    —
                  </p>
                ) : (
                  <>
                    <p className={`text-3xl font-bold ${saldoActual > 0 ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400'}`}>
                      {formatCurrency(Math.abs(saldoActual))}
                    </p>
                    {saldoActual > 0 && <p className="text-sm text-gray-500">Debe</p>}
                    {saldoActual < 0 && <p className="text-sm text-green-600 dark:text-green-400 font-medium">A favor</p>}
                    {saldoActual === 0 && <p className="text-sm text-gray-500">Sin deuda</p>}
                  </>
                )}
              </div>
              <div className="text-right">
                <p className="text-sm text-gray-600 dark:text-gray-400">Límite de Crédito</p>
                <p className="text-xl font-semibold text-gray-900 dark:text-white">{formatCurrency(limiteCredito)}</p>
                {limiteCredito > 0 && !resumenNoDisponible && !cargandoResumen && (
                  <p className={`text-sm ${excedido ? 'text-red-600' : 'text-green-600'}`}>
                    Disponible: {formatCurrency(Math.max(0, creditoDisponible))}
                  </p>
                )}
              </div>
              {puedeRegistrarPago && (
                <Button
                  onClick={() => onRegistrarPago?.(cliente)}
                  title={saldoActual > 0 ? 'Registrar pago del cliente' : 'Registrar pago anticipado / saldo a favor'}
                  variant="success"
                  size="md"
                  className="ml-4"
                >
                  <Plus className="w-4 h-4" />
                  Registrar Pago
                </Button>
              )}
              {onCambioEnRuta && (
                <Button
                  onClick={() => onCambioEnRuta(cliente)}
                  title="Agregar un cambio/devolución como parada del recorrido"
                  variant="primary"
                  size="md"
                  className="ml-2"
                >
                  <ArrowLeftRight className="w-4 h-4" />
                  Cambio/devolución
                </Button>
              )}
            </div>
            {limiteCredito > 0 && !resumenNoDisponible && !cargandoResumen && (
              <div className="mt-3">
                <div className="h-2 bg-gray-200 dark:bg-gray-700 rounded-full overflow-hidden">
                  <div
                    className={`h-full transition-all ${porcentajeUsado > 100 ? 'bg-red-500' : porcentajeUsado > 80 ? 'bg-yellow-500' : 'bg-green-500'}`}
                    style={{ width: `${Math.min(100, porcentajeUsado)}%` }}
                  />
                </div>
                <p className="text-xs text-gray-500 mt-1">{Math.max(0, porcentajeUsado).toFixed(0)}% del crédito utilizado</p>
              </div>
            )}
            {excedido && (
              <div className="mt-2 flex items-center gap-2 text-red-600 dark:text-red-400">
                <AlertTriangle className="w-4 h-4" />
                <span className="text-sm font-medium">Cliente excedió el límite de crédito</span>
              </div>
            )}
          </div>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-gray-200 dark:border-gray-700 px-5">
          {(([
            { id: 'resumen', label: 'Resumen', icon: TrendingUp },
            { id: 'pedidos', label: 'Pedidos', icon: ShoppingBag },
            { id: 'pagos', label: 'Pagos', icon: DollarSign },
            // #833: sólo admin/encargado leen notas_credito_venta (RLS).
            ...(puedeRegistrarPago ? [{ id: 'notas_credito', label: 'Notas de crédito', icon: FileMinus }] : []),
            // #1370: cambios_productos también es sólo de admin/encargado (RLS).
            ...(puedeRegistrarPago ? [{ id: 'canjes', label: 'Canjes', icon: ArrowLeftRight }] : [])
          ]) as TabItem[]).map(tab => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`flex-1 px-4 py-3 flex items-center justify-center gap-2 font-medium transition-colors ${
                activeTab === tab.id
                  ? 'text-blue-600 border-b-2 border-blue-600 bg-blue-50/50 dark:bg-blue-900/20'
                  : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'
              }`}
            >
              <tab.icon className="w-4 h-4" />
              {tab.label}
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto px-5 py-5">
          {loading || loadingPagos ? (
            <div className="flex items-center justify-center h-48">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
            </div>
          ) : fichaFallida && (activeTab === 'resumen' || activeTab === 'pedidos') ? (
            // Resumen y Pedidos salen de la misma carga (useFichaCliente); Pagos, NC y
            // Canjes tienen la suya y siguen andando.
            <QueryErrorState onRetry={() => { void refetchFicha() }} />
          ) : activeTab === 'resumen' ? (
            <div className="space-y-6">
              {/* Stats Grid */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <StatCard
                  icon={ShoppingBag}
                  label="Compras entregadas"
                  value={estadisticas?.totalPedidos || 0}
                  color="blue"
                />
                <div>
                  <StatCard
                    icon={DollarSign}
                    label="Total comprado"
                    value={formatCurrency(estadisticas?.totalCompras || 0)}
                    color="green"
                  />
                  {(estadisticas?.montoPendiente ?? 0) > 0 && (
                    <p className="mt-1 px-1 text-xs text-gray-500 dark:text-gray-400">
                      +{formatCurrency(estadisticas?.montoPendiente || 0)} pendiente de entrega ({estadisticas?.pedidosPendientes || 0})
                    </p>
                  )}
                  {(estadisticas?.consumoInterno?.cantidad ?? 0) > 0 && (
                    <p className="mt-1 px-1 text-xs text-gray-500 dark:text-gray-400" data-testid="ficha-consumo-interno">
                      Consumo interno (vales blancos, a costo, no es venta): {formatCurrency(estadisticas?.consumoInterno?.monto || 0)} en {estadisticas?.consumoInterno?.cantidad || 0} {(estadisticas?.consumoInterno?.cantidad ?? 0) === 1 ? 'vale' : 'vales'}
                    </p>
                  )}
                </div>
                <StatCard
                  icon={TrendingUp}
                  label="Ticket Promedio"
                  value={formatCurrency(estadisticas?.ticketPromedio || 0)}
                  color="purple"
                />
                <StatCard
                  icon={Clock}
                  label="Días sin Comprar"
                  value={estadisticas?.diasDesdeUltimoPedido ?? 'N/A'}
                  color={(estadisticas?.diasDesdeUltimoPedido ?? 0) > 30 ? 'red' : 'gray'}
                />
              </div>

              {/* Payment Status */}
              <div className="grid grid-cols-2 gap-4">
                <div className="p-4 bg-green-50 dark:bg-green-900/20 rounded-xl">
                  <div className="flex items-center gap-2 text-green-600 dark:text-green-400 mb-2">
                    <CheckCircle className="w-5 h-5" />
                    <span className="font-medium">Pagado</span>
                  </div>
                  <p className="text-2xl font-bold text-green-700 dark:text-green-300">
                    {formatCurrency(estadisticas?.montoPagado || 0)}
                  </p>
                  <p className="text-sm text-green-600">{estadisticas?.pedidosPagados || 0} pedidos</p>
                  {textoNotaCreditoAplicada(estadisticas?.notaCreditoAplicada ?? 0) && (
                    <p className="mt-1 text-xs text-green-700 dark:text-green-400" data-testid="ficha-nc-aplicada">
                      {textoNotaCreditoAplicada(estadisticas?.notaCreditoAplicada ?? 0)}
                    </p>
                  )}
                  {(estadisticas?.adelantoSueldo ?? 0) > 0.005 && (
                    <p className="mt-1 text-xs text-green-700 dark:text-green-400" data-testid="ficha-adelanto-sueldo">
                      Adelanto de sueldo: {formatCurrency(estadisticas?.adelantoSueldo ?? 0)}
                    </p>
                  )}
                  {(estadisticas?.saldoAFavorAplicado ?? 0) > 0.005 && (
                    <p className="mt-1 text-xs text-green-700 dark:text-green-400" data-testid="ficha-saldo-aplicado">
                      De eso, {formatCurrency(estadisticas?.saldoAFavorAplicado ?? 0)} se aplicaron desde saldo a favor
                    </p>
                  )}
                </div>
                <div className="p-4 bg-yellow-50 dark:bg-yellow-900/20 rounded-xl">
                  <div className="flex items-center gap-2 text-yellow-600 dark:text-yellow-400 mb-2">
                    <Clock className="w-5 h-5" />
                    <span className="font-medium">Pendiente de entrega</span>
                  </div>
                  <p className="text-2xl font-bold text-yellow-700 dark:text-yellow-300">
                    {formatCurrency(estadisticas?.montoPendiente || 0)}
                  </p>
                  <p className="text-sm text-yellow-600">{estadisticas?.pedidosPendientes || 0} pedidos</p>
                </div>
              </div>

              {/* Favorite Products */}
              {(estadisticas?.productosFavoritos?.length ?? 0) > 0 && estadisticas && (
                <div>
                  <h3 className="text-lg font-semibold text-gray-900 dark:text-white mb-3 flex items-center gap-2">
                    <Package className="w-5 h-5" />
                    Productos Favoritos
                  </h3>
                  <div className="space-y-2">
                    {estadisticas.productosFavoritos?.map((prod, idx) => (
                      <div key={idx} className="flex items-center justify-between p-3 bg-gray-50 dark:bg-gray-700/50 rounded-lg">
                        <span className="font-medium text-gray-900 dark:text-white">{prod.nombre}</span>
                        <div className="text-right">
                          <span className="text-blue-600 dark:text-blue-400 font-semibold">{prod.cantidad} unidades</span>
                          <span className="text-gray-500 text-sm ml-2">({prod.veces} pedidos)</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Credit Info */}
              <div className="p-4 bg-gray-50 dark:bg-gray-700/50 rounded-xl">
                <h3 className="font-semibold text-gray-900 dark:text-white mb-2 flex items-center gap-2">
                  <CreditCard className="w-5 h-5" />
                  Información de Crédito
                </h3>
                <div className="grid grid-cols-2 gap-4 text-sm">
                  <div>
                    <span className="text-gray-500">Límite de Crédito:</span>
                    <span className="ml-2 font-medium">{formatCurrency(limiteCredito)}</span>
                  </div>
                  <div>
                    <span className="text-gray-500">Días de Crédito:</span>
                    <span className="ml-2 font-medium">{cliente.dias_credito ?? 30} días</span>
                  </div>
                  {(cliente.descuento_porcentaje ?? 0) > 0 && (
                    <div>
                      <span className="text-gray-500">Descuento:</span>
                      <span className="ml-2 font-medium text-emerald-600">{cliente.descuento_porcentaje}%</span>
                    </div>
                  )}
                  <div>
                    <span className="text-gray-500">Frecuencia de Compra:</span>
                    <span className="ml-2 font-medium">{(estadisticas?.frecuenciaCompra || 0).toFixed(1)} pedidos/mes</span>
                  </div>
                </div>
              </div>

              {/* Notas del cliente */}
              {cliente.notas && (
                <div className="p-4 bg-yellow-50 dark:bg-yellow-900/20 rounded-xl">
                  <h3 className="font-semibold text-gray-900 dark:text-white mb-2 flex items-center gap-2">
                    <FileText className="w-5 h-5 text-yellow-600" />
                    Notas
                  </h3>
                  <p className="text-sm text-gray-700 dark:text-gray-300 whitespace-pre-wrap">{cliente.notas}</p>
                </div>
              )}
            </div>
          ) : activeTab === 'pedidos' ? (
            <div className="space-y-3">
              {/* FRT-7: la ficha trae sólo los últimos 50 pedidos; si hay más, se avisa. */}
              {pedidosTotales > pedidosCliente.length && (
                <p role="status" className="text-sm text-gray-500 dark:text-gray-400">
                  Se muestran los últimos {pedidosCliente.length} de {pedidosTotales} pedidos.
                </p>
              )}
              {pedidosCliente.length === 0 ? (
                <div className="text-center py-12 text-gray-500">
                  <ShoppingBag className="w-12 h-12 mx-auto mb-3 opacity-50" />
                  <p>Este cliente no tiene pedidos</p>
                </div>
              ) : (
                pedidosCliente.map(pedido => {
                  // En un vale blanco el precio por línea es el costo: el rol sin acceso a costos ve sólo el total.
                  const verPreciosLinea = puedeVerPreciosLineaPedido(rol, pedido.tipo_factura)
                  // 04-7: un cancelado y un vale blanco no deben nada (total 0, o saldado por naturaleza).
                  const falta = faltantePedido(pedido)
                  return (
                  <div key={pedido.id} className="border border-gray-200 dark:border-gray-700 rounded-xl overflow-hidden">
                    <div
                      className="p-4 flex flex-wrap items-center justify-between gap-y-2 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-700/50"
                      onClick={() => setExpandedPedido(expandedPedido === pedido.id ? null : pedido.id)}
                    >
                      <div className="flex items-center gap-4">
                        <div className="text-center">
                          <p className="text-xs text-gray-500">Pedido</p>
                          <p className="font-bold text-lg">#{pedido.id}</p>
                        </div>
                        <div>
                          <p className="text-sm text-gray-500">{formatDate(pedido.created_at)}</p>
                          <div className="flex gap-2 mt-1">
                            <Badge tone={toneDeEstadoPedido(pedido.estado)} className="rounded font-medium">
                              {pedido.estado}
                            </Badge>
                            <Badge tone={toneDeEstadoPago(pedido.estado_pago)} className="rounded font-medium">
                              {pedido.estado_pago}
                            </Badge>
                          </div>
                        </div>
                      </div>
                      <div className="ml-auto flex items-center gap-4">
                        <div className="text-right">
                          <p className="text-xl font-bold text-gray-900 dark:text-white">
                            {formatCurrency(pedido.total)}
                          </p>
                          {falta > TOLERANCIA_CENTAVOS && (
                            <p className="text-sm font-medium text-red-600 dark:text-red-400">
                              Falta {formatCurrency(falta)}
                            </p>
                          )}
                        </div>
                        {expandedPedido === pedido.id ? <ChevronUp className="w-5 h-5" /> : <ChevronDown className="w-5 h-5" />}
                      </div>
                    </div>
                    {expandedPedido === pedido.id && (
                      <div className="px-4 pb-4 border-t border-gray-100 dark:border-gray-700">
                        <table className="w-full mt-3 text-sm">
                          <thead>
                            <tr className="text-gray-500 text-left">
                              <th className="pb-2">Producto</th>
                              <th className="pb-2 text-right">Cant.</th>
                              {verPreciosLinea && <th className="pb-2 text-right">Precio</th>}
                              {verPreciosLinea && <th className="pb-2 text-right">Subtotal</th>}
                            </tr>
                          </thead>
                          <tbody>
                            {pedido.items?.map(item => (
                              <tr key={item.id} className="border-t border-gray-100 dark:border-gray-700">
                                <td className="py-2">{item.producto?.nombre || 'Producto'}</td>
                                <td className="py-2 text-right">{item.cantidad}</td>
                                {verPreciosLinea && <td className="py-2 text-right">{formatCurrency(item.precio_unitario)}</td>}
                                {verPreciosLinea && <td className="py-2 text-right font-medium">{formatCurrency(item.subtotal)}</td>}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {onVerPedido && (
                          <Button
                            onClick={() => onVerPedido(pedido)}
                            variant="ghost"
                            size="sm"
                            className="mt-3 gap-1 text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300"
                          >
                            <FileText className="w-4 h-4" />
                            Ver detalle completo
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                  )
                })
              )}
            </div>
          ) : activeTab === 'pagos' ? (
            <div className="space-y-3">
              <div className="flex justify-between items-center mb-4">
                <h3 className="font-semibold text-gray-900 dark:text-white">Historial de Pagos</h3>
                {puedeRegistrarPago && (
                  <Button onClick={() => onRegistrarPago?.(cliente)} variant="success" size="sm" className="gap-1">
                    <Plus className="w-4 h-4" />
                    Nuevo Pago
                  </Button>
                )}
              </div>
              {hayAdelantos && (
                <div className="flex flex-wrap items-center justify-between gap-2 p-3 bg-orange-50 dark:bg-orange-900/20 rounded-xl text-sm">
                  <div className="flex items-center gap-2">
                    <label htmlFor="filtro-pagos-forma" className="text-orange-800 dark:text-orange-300 font-medium">
                      Mostrar
                    </label>
                    <select
                      id="filtro-pagos-forma"
                      value={filtroPagos}
                      onChange={e => setFiltroPagos(e.target.value as FiltroFormaPago)}
                      className="px-2 py-1 border border-orange-200 dark:border-orange-800 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white"
                    >
                      <option value="todos">Todos los pagos</option>
                      <option value="adelanto_sueldo">Solo {formaPagoLabel('adelanto_sueldo')}s</option>
                    </select>
                  </div>
                  <span className="text-orange-800 dark:text-orange-300">
                    Adelantos de sueldo: <strong>{formatCurrency(totalAdelantos)}</strong>
                  </span>
                </div>
              )}
              {errorPagos ? (
                // 1598-b6: una carga fallida no es "sin pagos".
                <QueryErrorState onRetry={() => { void fetchPagosCliente(cliente.id) }} />
              ) : pagosVisibles.length === 0 ? (
                <div className="text-center py-12 text-gray-500">
                  <DollarSign className="w-12 h-12 mx-auto mb-3 opacity-50" />
                  <p>No hay pagos registrados</p>
                </div>
              ) : (
                pagosVisibles.map(pago => {
                  const diaDeCarga = cargadoOtroDia(pago)
                  return (
                  <div key={pago.id} className="p-4 bg-gray-50 dark:bg-gray-700/50 rounded-xl">
                    <div className="flex items-center justify-between">
                      <div>
                        <p className="font-semibold text-gray-900 dark:text-white">
                          {formatCurrency(pago.monto)}
                        </p>
                        <p className="text-sm text-gray-500">
                          {formatDate(pago.fecha ?? pago.created_at)} • {esFormaPagoNoDineraria(pago.forma_pago) ? formaPagoLabel(pago.forma_pago) : pago.forma_pago}
                          {pago.referencia && ` • Ref: ${pago.referencia}`}
                        </p>
                        {diaDeCarga && (
                          <p className="text-xs text-gray-500 dark:text-gray-400">cargado el {formatDate(diaDeCarga)}</p>
                        )}
                        {pago.notas && <p className="text-sm text-gray-400 mt-1">{pago.notas}</p>}
                        {/* #1699: el redondeo del cobro en el reparto. La boleta queda saldada por el
                            monto; lo que entró en la caja fue monto + redondeo. */}
                        {Number(pago.redondeo) !== 0 && pago.redondeo != null && (
                          <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                            Redondeo: entró {formatCurrency(Number(pago.monto) + Number(pago.redondeo))}{' '}
                            ({Number(pago.redondeo) > 0 ? 'pagó' : 'se le redondearon'} {formatCurrency(Math.abs(Number(pago.redondeo)))}{Number(pago.redondeo) > 0 ? ' de más' : ''})
                            {puedeQuitarRedondeo && (
                              <button
                                type="button"
                                className="ml-2 underline text-blue-600 dark:text-blue-400"
                                onClick={() => setRedondeoAQuitar({
                                  pagoId: String(pago.id),
                                  pedidoId: pago.pedido_id ? String(pago.pedido_id) : null,
                                  redondeo: Number(pago.redondeo),
                                })}
                              >
                                Quitar redondeo
                              </button>
                            )}
                          </p>
                        )}
                      </div>
                      <div className="flex items-start gap-3">
                        <div className="text-right text-sm text-gray-500">
                          {pago.usuario?.nombre || 'Sistema'}
                          {pago.pedido_id && <p>Pedido #{pago.pedido_id}</p>}
                        </div>
                        {/* #833: el crédito de una NC se anula anulando la NC (la base
                            rechaza el borrado directo). */}
                        {pago.nota_credito_id && (
                          <span className="text-xs text-teal-700 dark:text-teal-400">NC #{pago.nota_credito_id}</span>
                        )}
                        {/* Crédito a favor (sin pedido): el admin lo puede imputar a un
                            pedido elegido en vez de esperar al FIFO (#1728). */}
                        {puedeImputar && !pago.pedido_id && Number(pago.monto) > TOLERANCIA_CENTAVOS && (
                          <Button
                            onClick={() => setCreditoAImputar({
                              pagoId: String(pago.id),
                              monto: Number(pago.monto),
                              notaCreditoId: pago.nota_credito_id ? String(pago.nota_credito_id) : null,
                            })}
                            variant="secondary"
                            size="sm"
                          >
                            Imputar a pedido
                          </Button>
                        )}
                        {puedeAnular && (!pago.nota_credito_id || esSaldoAFavorAplicado(pago)) && anulandoId !== String(pago.id) && (
                          <Button
                            onClick={() => setAnulandoId(String(pago.id))}
                            title={esSaldoAFavorAplicado(pago) ? 'Quitar de la boleta' : 'Anular pago'}
                            aria-label={esSaldoAFavorAplicado(pago) ? 'Quitar de la boleta' : 'Anular pago'}
                            variant="ghost"
                            size="iconSm"
                            className="text-gray-400 hover:text-red-600 hover:bg-red-50 dark:hover:text-red-400 dark:hover:bg-red-900/20"
                          >
                            <Trash2 className="w-4 h-4" />
                          </Button>
                        )}
                      </div>
                    </div>
                    {anulandoId === String(pago.id) && (
                      <div className="mt-3 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
                        <p className="text-sm text-red-700 dark:text-red-300 mb-2 flex items-start gap-2">
                          <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                          {esSaldoAFavorAplicado(pago) && pago.forma_pago === 'adelanto_sueldo' ? (
                            <span>
                              {/* #1721: un adelanto no queda a favor: vuelve a la cuenta del empleado. */}
                              ¿Quitar este adelanto de sueldo de <strong>{formatCurrency(pago.monto)}</strong> de la boleta #{pago.pedido_id}?{' '}
                              Vuelve a la cuenta del empleado (deja de debérselo) y la boleta lo vuelve a deber.
                            </span>
                          ) : esSaldoAFavorAplicado(pago) ? (
                            <span>
                              ¿Quitar este pago de <strong>{formatCurrency(pago.monto)}</strong> de la boleta #{pago.pedido_id}?{' '}
                              Vuelve a saldo a favor del cliente y el saldo no cambia. Ojo: el próximo pedido o pago a
                              cuenta de este cliente lo vuelve a tomar solo, de la boleta más vieja a la más nueva, y casi
                              siempre cae de nuevo en esta misma. Para dirigirlo a otra boleta, imputalo a mano antes.
                            </span>
                          ) : (
                            <span>
                              ¿Anular este pago de <strong>{formatCurrency(pago.monto)}</strong>?{' '}
                              {pago.pedido_id
                                ? `Se borra el cobro: la boleta #${pago.pedido_id} vuelve a deber ese monto y el saldo del cliente sube.`
                                : 'Es un pago a cuenta / saldo a favor: se ajustará el saldo del cliente.'}
                            </span>
                          )}
                        </p>
                        <div className="flex gap-2 justify-end">
                          <Button
                            onClick={() => setAnulandoId(null)}
                            disabled={procesandoAnular}
                            variant="secondary"
                            size="sm"
                          >
                            Cancelar
                          </Button>
                          <Button
                            onClick={() => { void handleConfirmarAnular(pago) }}
                            disabled={procesandoAnular}
                            variant="danger"
                            size="sm"
                          >
                            {esSaldoAFavorAplicado(pago)
                              ? (procesandoAnular ? 'Quitando…' : 'Sí, quitar')
                              : (procesandoAnular ? 'Anulando…' : 'Sí, anular')}
                          </Button>
                        </div>
                      </div>
                    )}
                  </div>
                  )
                })
              )}
            </div>
          ) : activeTab === 'notas_credito' ? (
            <NotasCreditoVentaCliente
              clienteId={cliente.id}
              puedeAnular={puedeAnularNotaCreditoVenta(rol)}
              pagos={pagos}
              pagosNoDisponibles={errorPagos}
              onImputar={puedeImputar && !errorPagos ? setCreditoAImputar : undefined}
              // FRT-1 (#1544): anular una NC cambia pagos, saldo y el estado de pago de las
              // boletas de la ficha: se refresca todo, no sólo pagos y resumen.
              onCambio={refrescarTrasImputar}
            />
          ) : activeTab === 'canjes' ? (
            <CanjesCliente clienteId={cliente.id} />
          ) : null}
        </div>
      </div>
      {/* Anidado DENTRO de la ficha (como ModalCompra → ModalProveedor): un modal
          hermano en el container quedaría detrás del overlay. */}
      {redondeoAQuitar && (
        <Suspense fallback={null}>
          <ModalQuitarRedondeo
            pagoId={redondeoAQuitar.pagoId}
            pedidoId={redondeoAQuitar.pedidoId}
            redondeo={redondeoAQuitar.redondeo}
            onClose={() => setRedondeoAQuitar(null)}
            onHecho={refrescarTrasImputar}
          />
        </Suspense>
      )}
      {creditoAImputar && (
        <Suspense fallback={null}>
          <ModalImputarCredito
            clienteId={String(cliente.id)}
            credito={creditoAImputar}
            onClose={() => setCreditoAImputar(null)}
            onImputado={refrescarTrasImputar}
          />
        </Suspense>
      )}
    </ModalBase>
  )
}

function StatCard({ icon: Icon, label, value, color }: StatCardProps) {
  const colorClasses: Record<StatCardColor, string> = {
    blue: 'bg-blue-50 dark:bg-blue-900/20 text-blue-600 dark:text-blue-400',
    green: 'bg-green-50 dark:bg-green-900/20 text-green-600 dark:text-green-400',
    purple: 'bg-purple-50 dark:bg-purple-900/20 text-purple-600 dark:text-purple-400',
    red: 'bg-red-50 dark:bg-red-900/20 text-red-600 dark:text-red-400',
    gray: 'bg-gray-50 dark:bg-gray-700/50 text-gray-600 dark:text-gray-400'
  }

  return (
    <div className={`p-4 rounded-xl ${colorClasses[color] || colorClasses.gray}`}>
      <Icon className="w-5 h-5 mb-2" />
      <p className="text-xs opacity-75">{label}</p>
      <p className="text-xl font-bold">{value}</p>
    </div>
  )
}
