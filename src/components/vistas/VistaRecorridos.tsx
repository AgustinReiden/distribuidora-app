import React, { useState, useMemo, Suspense, ChangeEvent } from 'react';
import { lazyWithReload } from '../../utils/lazyWithReload';
import { Route, Truck, Calendar, Check, MapPin, Phone, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, Navigation, RefreshCw, BarChart3, X } from 'lucide-react';
import { formatPrecio, formatFecha, fechaLocalISO, fechaHaceDias, parseDateSafe } from '../../utils/formatters';
import { Button } from '../ui/Button';
import LoadingSpinner from '../layout/LoadingSpinner';
import QueryErrorState from '../layout/QueryErrorState';
import { useDepositoCoords } from '../../hooks/queries';
import { decodePolylines } from '../../utils/polyline';
import { esTipoVB, ETIQUETA_CONSUMO_INTERNO } from '../../utils/valeBlanco';
import { pendienteDeRuta, type ParadaParaPendiente } from '../../utils/pendienteRuta';
import {
  efectivoDeBoleta, redondeoDeBoleta, redondeoDeRecorrido, textoRedondeo,
  type PagoConRedondeo, type ParadaConPagos
} from '../../utils/redondeoCobrado';

import PanelNoEntregados from '../recorridos/PanelNoEntregados';
import BotonLimpiar from '../ui/BotonLimpiar';
import EnlaceCliente from '../enlaces/EnlaceCliente';
import EnlacePedido from '../enlaces/EnlacePedido';
import { useFiltrosRecordados, SIN_AMBITO, type AmbitoFiltros } from '../../hooks/useFiltrosRecordados';

// Lazy: leaflet solo se carga al expandir un recorrido
const MapaRuta = lazyWithReload(() => import('../MapaRuta'));
import type {
  RecorridoDBExtended,
  PedidoDB,
  PedidoItemDB,
  EstadisticasRecorridos,
  TransportistaBasic
} from '../../types';

// =============================================================================
// INTERFACES DE PROPS Y TIPOS
// =============================================================================

export interface VistaRecorridosProps {
  recorridos?: RecorridoDBExtended[];
  loading?: boolean;
  /** La carga falló: con la lista vacía se muestra el error con «Reintentar», no «sin recorridos». */
  error?: boolean;
  onRefresh: () => void;
  onFechaChange: (fecha: string) => void;
  fechaSeleccionada: string;
  estadisticas?: EstadisticasRecorridos | null;
  /**
   * Sólo lo pasa el container cuando el usuario es admin. Sin él la tarjeta no
   * dibuja el botón de recalcular.
   */
  onRecalcular?: (recorridoId: string) => void | Promise<void>;
  /** Quién mira y dónde: con esto las estadísticas se recuerdan al volver (16-2). */
  ambito?: AmbitoFiltros;
}

const panelDeFabrica = () => ({ vistaEstadisticas: false });
const rangoDeFabrica = () => ({ fechaDesde: fechaHaceDias(7), fechaHasta: fechaLocalISO() });

interface PedidoRecorrido {
  id?: string;
  orden_entrega?: number;
  pedido_id?: string;
  pedido?: PedidoDB;
  // Allow direct pedido properties when not nested
  estado?: string;
  estado_pago?: string;
  tipo_factura?: string;
  total?: number;
  monto_pagado?: number;
  cliente?: {
    nombre_fantasia?: string;
    direccion?: string;
    telefono?: string;
    latitud?: number | null;
    longitud?: number | null;
  };
  items?: PedidoItemDB[];
  notas?: string;
}

interface RecorridoConPedidos extends RecorridoDBExtended {
  pedidos?: PedidoRecorrido[];
}

interface EstadoRecorrido {
  label: string;
  color: string;
}

interface ResumenDia {
  totalRecorridos: number;
  totalPedidos: number;
  pedidosEntregados: number;
  totalFacturado: number;
  totalCobrado: number;
  totalRedondeo: number;
}

interface PedidoRecorridoCardProps {
  pedido: PedidoRecorrido;
  orden: number;
}

interface RecorridoCardProps {
  recorrido: RecorridoConPedidos;
  defaultExpanded?: boolean;
  /**
   * Recalcula los contadores del recorrido desde sus paradas. Sólo se pasa
   * para admin: el RPC exige encargado o admin y sin él no hay botón.
   */
  onRecalcular?: (recorridoId: string) => void | Promise<void>;
}

// =============================================================================
// COMPONENTE: PedidoRecorridoCard
// =============================================================================

function PedidoRecorridoCard({ pedido, orden }: PedidoRecorridoCardProps): React.ReactElement {
  const [expandido, setExpandido] = useState<boolean>(false);

  const estadoColors: Record<string, string> = {
    entregado: 'bg-green-100 text-green-700 border-green-200',
    asignado: 'bg-blue-100 text-blue-700 border-blue-200',
    pendiente: 'bg-yellow-100 text-yellow-700 border-yellow-200'
  };

  const estadoPagoColors: Record<string, string> = {
    pagado: 'bg-green-100 text-green-700',
    parcial: 'bg-yellow-100 text-yellow-700',
    pendiente: 'bg-red-100 text-red-700'
  };

  const pedidoData = pedido.pedido || pedido;
  const cliente = (pedidoData as PedidoDB).cliente || pedido.cliente || {};

  const estado = (pedidoData as PedidoDB).estado || pedido.estado || 'pendiente';
  const estadoPago = (pedidoData as PedidoDB).estado_pago || pedido.estado_pago || 'pendiente';
  const total = (pedidoData as PedidoDB).total || pedido.total || 0;
  const montoPagado = (pedidoData as PedidoDB).monto_pagado || pedido.monto_pagado || 0;
  // Vale blanco (consumo interno): saldado por naturaleza, sin cobro. Sólo los
  // históricos pueden estar en un recorrido; nunca dice "Pagado".
  const esVB = esTipoVB((pedidoData as PedidoDB).tipo_factura ?? pedido.tipo_factura);
  const items = (pedidoData as PedidoDB).items || pedido.items || [];
  const notas = (pedidoData as PedidoDB).notas || pedido.notas;
  const pedidoId = (pedidoData as PedidoDB).id || pedido.id || pedido.pedido_id;
  const pagos = (pedidoData as { pagos?: PagoConRedondeo[] }).pagos;
  const redondeo = redondeoDeBoleta(pagos);

  return (
    <div className={`bg-white dark:bg-gray-800 rounded-lg border shadow-sm ${
      estado === 'entregado'
        ? 'border-green-300 dark:border-green-700'
        : 'border-gray-200 dark:border-gray-700'
    }`}>
      <div className="p-3">
        <div className="flex items-start gap-3">
          {/* Numero de orden */}
          <div className={`w-8 h-8 rounded-full flex items-center justify-center text-white font-bold text-sm flex-shrink-0 ${
            estado === 'entregado' ? 'bg-green-500' : 'bg-blue-500'
          }`}>
            {estado === 'entregado' ? <Check className="w-4 h-4" /> : orden}
          </div>

          {/* Info del pedido */}
          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h4 className="font-semibold text-gray-900 dark:text-white text-sm">
                  {cliente.nombre_fantasia
                    ? <EnlaceCliente pedidoId={pedidoId} nombre={cliente.nombre_fantasia} />
                    : 'Cliente'}
                </h4>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  <EnlacePedido pedidoId={String(pedidoId)}>Pedido #{pedidoId}</EnlacePedido>
                </p>
              </div>
              <div className="flex flex-col items-end gap-1">
                <span className={`px-2 py-0.5 text-xs font-medium rounded-full ${estadoColors[estado] || estadoColors.pendiente}`}>
                  {estado === 'entregado' ? 'Entregado' : 'Pendiente'}
                </span>
                {esVB ? (
                  <span className="px-2 py-0.5 text-xs font-medium rounded-full bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-200">
                    {ETIQUETA_CONSUMO_INTERNO}
                  </span>
                ) : (
                <span className={`px-2 py-0.5 text-xs font-medium rounded-full ${estadoPagoColors[estadoPago] || estadoPagoColors.pendiente}`}>
                  {estadoPago === 'pagado' ? 'Pagado' : estadoPago === 'parcial' ? 'Parcial' : 'Pend. Pago'}
                </span>
                )}
              </div>
            </div>

            <div className="mt-2 flex items-center gap-4 text-sm">
              <span className="font-bold text-blue-600">{formatPrecio(total)}</span>
              {!esVB && montoPagado > 0 && estadoPago === 'parcial' && (
                <span className="text-xs text-gray-500">
                  (Pagado: {formatPrecio(montoPagado)})
                </span>
              )}
            </div>
            {redondeo !== 0 && (
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Efectivo {formatPrecio(efectivoDeBoleta(pagos))} {textoRedondeo(redondeo, formatPrecio)}
              </p>
            )}

            {/* Direccion */}
            <a
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(cliente.direccion || '')}`}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-start gap-1 mt-2 text-blue-600 dark:text-blue-400 hover:underline text-xs"
            >
              <MapPin className="w-3 h-3 mt-0.5 flex-shrink-0" />
              <span>{cliente.direccion || 'Sin direccion'}</span>
            </a>

            {cliente.telefono && (
              <a
                href={`tel:${cliente.telefono}`}
                className="flex items-center gap-1 mt-1 text-gray-500 dark:text-gray-400 hover:text-blue-600 text-xs"
              >
                <Phone className="w-3 h-3" />
                <span>{cliente.telefono}</span>
              </a>
            )}
          </div>
        </div>

        {/* Expandir detalles */}
        <button
          onClick={() => setExpandido(!expandido)}
          className="w-full flex items-center justify-center gap-1 mt-2 pt-2 border-t dark:border-gray-700 text-gray-500 hover:text-gray-700 dark:hover:text-gray-300 text-xs"
        >
          <span>{expandido ? 'Ver menos' : 'Ver productos'}</span>
          {expandido ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
        </button>
      </div>

      {/* Contenido expandido */}
      {expandido && items && (
        <div className="px-3 pb-3 border-t dark:border-gray-700">
          <div className="mt-2 space-y-1">
            {items.map((item: PedidoItemDB) => (
              <div key={item.id} className="flex justify-between text-xs bg-gray-50 dark:bg-gray-700 p-2 rounded">
                <span className="text-gray-700 dark:text-gray-300">
                  {item.cantidad}x {item.producto?.nombre || 'Producto'}
                </span>
                <span className="text-gray-500">{formatPrecio(item.subtotal || item.precio_unitario * item.cantidad)}</span>
              </div>
            ))}
          </div>
          {notas && (
            <div className="mt-2 p-2 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded text-xs">
              <strong>Nota:</strong> {notas}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// =============================================================================
// COMPONENTE: RecorridoCard
// =============================================================================

function RecorridoCard({ recorrido, defaultExpanded = false, onRecalcular }: RecorridoCardProps): React.ReactElement {
  const [expandido, setExpandido] = useState<boolean>(defaultExpanded);
  const [recalculando, setRecalculando] = useState<boolean>(false);
  const deposito = useDepositoCoords();

  const handleRecalcular = async (): Promise<void> => {
    if (!onRecalcular || !recorrido.id || recalculando) return;
    setRecalculando(true);
    try {
      await onRecalcular(String(recorrido.id));
    } finally {
      setRecalculando(false);
    }
  };

  const pedidosOrdenados = useMemo<PedidoRecorrido[]>(() => {
    if (!recorrido.pedidos) return [];
    return [...recorrido.pedidos].sort((a, b) => (a.orden_entrega || 0) - (b.orden_entrega || 0));
  }, [recorrido.pedidos]);

  const totalPedidos = recorrido.total_pedidos || pedidosOrdenados.length;
  const pedidosEntregados = recorrido.pedidos_entregados ||
    pedidosOrdenados.filter(p => ((p.pedido as PedidoDB)?.estado || p.estado) === 'entregado').length;
  const progreso = totalPedidos > 0 ? Math.round((pedidosEntregados / totalPedidos) * 100) : 0;
  const redondeo = redondeoDeRecorrido(recorrido.pedidos as ParadaConPagos[] | undefined);

  const estadoRecorrido: EstadoRecorrido = recorrido.estado === 'completado'
    ? { label: 'Completado', color: 'bg-green-100 text-green-700 border-green-300' }
    : progreso === 100
      ? { label: 'Listo', color: 'bg-green-100 text-green-700 border-green-300' }
      : { label: 'En curso', color: 'bg-blue-100 text-blue-700 border-blue-300' };

  return (
    <div className="bg-white dark:bg-gray-800 rounded-xl border dark:border-gray-700 shadow-sm overflow-hidden">
      {/* Header */}
      <div className="p-4 bg-blue-50 dark:bg-blue-900/30 border-b dark:border-gray-700">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 bg-blue-600 rounded-full flex items-center justify-center">
              <Truck className="w-6 h-6 text-white" />
            </div>
            <div>
              <h3 className="font-bold text-gray-900 dark:text-white text-lg">
                {recorrido.transportista?.nombre || 'Transportista'}
              </h3>
              <p className="text-sm text-gray-500 dark:text-gray-400">
                {formatFecha(recorrido.fecha)} - {totalPedidos} entregas
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {/*
              Reparar una ruta vieja: hasta la mig 234 `total_facturado` no se
              enteraba de que una salvedad bajaba `pedidos.total`, asi que las
              rutas anteriores siguen mostrando "Pendiente" inflado. El RPC
              recalcula los cuatro contadores desde las paradas y es idempotente.
            */}
            {onRecalcular && (
              <Button
                type="button"
                onClick={() => void handleRecalcular()}
                disabled={recalculando}
                title="Recalcular los totales de esta ruta desde sus paradas"
                aria-label="Recalcular totales del recorrido"
                variant="ghost"
                size="iconSm"
                className="hover:bg-white/60 dark:hover:bg-gray-700/60"
              >
                <RefreshCw className={`w-4 h-4 ${recalculando ? 'animate-spin' : ''}`} />
              </Button>
            )}
            <span className={`px-3 py-1 rounded-full border text-sm font-medium ${estadoRecorrido.color}`}>
              {estadoRecorrido.label}
            </span>
          </div>
        </div>

        {/* Barra de progreso */}
        <div className="mt-4">
          <div className="flex justify-between text-sm mb-1">
            <span className="text-gray-600 dark:text-gray-400">Progreso</span>
            <span className="font-medium text-gray-900 dark:text-white">{pedidosEntregados}/{totalPedidos}</span>
          </div>
          <div className="w-full bg-gray-200 dark:bg-gray-700 rounded-full h-2">
            <div
              className="bg-green-500 h-2 rounded-full transition-all duration-500"
              style={{ width: `${progreso}%` }}
            />
          </div>
        </div>

        {/* Metricas */}
        <div className="grid grid-cols-3 gap-3 mt-4">
          <div className="bg-white/50 dark:bg-gray-700/50 rounded-lg p-2 text-center">
            <p className="text-lg font-bold text-gray-900 dark:text-white">
              {formatPrecio(recorrido.total_facturado || 0)}
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400">Facturado</p>
          </div>
          <div className="bg-white/50 dark:bg-gray-700/50 rounded-lg p-2 text-center">
            <p className="text-lg font-bold text-green-600">
              {formatPrecio((recorrido.total_cobrado || 0) + redondeo)}
            </p>
            {redondeo !== 0 && (
              <p className="text-xs text-gray-500 dark:text-gray-400">{textoRedondeo(redondeo, formatPrecio)}</p>
            )}
            <p className="text-xs text-gray-500 dark:text-gray-400">Cobrado</p>
          </div>
          <div className="bg-white/50 dark:bg-gray-700/50 rounded-lg p-2 text-center">
            <p className="text-lg font-bold text-red-600">
              {/* Rut-B11: contra lo pagado de las boletas, no contra lo cobrado en plata
                  (el saldo a favor y la nota de crédito aplicados no son deuda). */}
              {formatPrecio(pendienteDeRuta(recorrido.total_facturado, (recorrido.pedidos ?? []) as ParadaParaPendiente[]))}
            </p>
            <p className="text-xs text-gray-500 dark:text-gray-400">Pendiente</p>
          </div>
        </div>
      </div>

      {/* Boton expandir */}
      <button
        onClick={() => setExpandido(!expandido)}
        className="w-full flex items-center justify-center gap-2 py-3 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700/50 transition-colors"
      >
        <Navigation className="w-4 h-4" />
        <span>{expandido ? 'Ocultar recorrido' : 'Ver recorrido detallado'}</span>
        {expandido ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
      </button>

      {/* Lista de pedidos */}
      {expandido && (
        <div className="p-4 border-t dark:border-gray-700 bg-gray-50 dark:bg-gray-900/50">
          {/* Mapa de la ruta (paradas con coordenadas) */}
          <Suspense fallback={null}>
            <div className="mb-4">
              <MapaRuta
                paradas={pedidosOrdenados
                  .map((p, i) => {
                    const cliente = p.pedido?.cliente || p.cliente;
                    if (cliente?.latitud == null || cliente?.longitud == null) return null;
                    return {
                      lat: cliente.latitud,
                      lng: cliente.longitud,
                      orden: p.orden_entrega || i + 1,
                      titulo: cliente.nombre_fantasia || 'Cliente',
                      subtitulo: cliente.direccion || undefined,
                      entregado: (p.pedido?.estado || p.estado) === 'entregado',
                    };
                  })
                  .filter((p): p is NonNullable<typeof p> => p !== null)}
                deposito={deposito}
                rutaReal={(() => { const r = decodePolylines(recorrido.polylines); return r.length > 1 ? r : null; })()}
                altura={440}
              />
            </div>
          </Suspense>
          <h4 className="text-sm font-semibold text-gray-700 dark:text-gray-300 mb-3 flex items-center gap-2">
            <Route className="w-4 h-4" />
            Orden de Entregas
          </h4>
          <div className="space-y-3">
            {pedidosOrdenados.length > 0 ? (
              pedidosOrdenados.map((pedido, index) => (
                <PedidoRecorridoCard
                  key={pedido.id || index}
                  pedido={pedido}
                  orden={pedido.orden_entrega || index + 1}
                />
              ))
            ) : (
              <p className="text-center text-gray-500 dark:text-gray-400 py-4">
                No hay pedidos en este recorrido
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// =============================================================================
// COMPONENTE PRINCIPAL
// =============================================================================

export default function VistaRecorridos({
  recorridos = [],
  loading = false,
  error = false,
  onRefresh,
  onFechaChange,
  fechaSeleccionada,
  estadisticas = null,
  onRecalcular,
  ambito = SIN_AMBITO
}: VistaRecorridosProps): React.ReactElement {
  // El panel de estadísticas y su rango sobreviven a salir de la pantalla (16-2).
  const panel = useFiltrosRecordados('recorridos:panel', ambito, panelDeFabrica);
  const { vistaEstadisticas } = panel.filtros;
  const setVistaEstadisticas = (abierta: boolean) => panel.cambiar({ vistaEstadisticas: abierta });
  const rango = useFiltrosRecordados('recorridos:rango', ambito, rangoDeFabrica);
  const { fechaDesde, fechaHasta } = rango.filtros;

  // Resumen del dia
  const resumenDia = useMemo<ResumenDia | null>(() => {
    if (!recorridos.length) return null;

    return recorridos.reduce((acc, r) => ({
      totalRecorridos: acc.totalRecorridos + 1,
      totalPedidos: acc.totalPedidos + (r.total_pedidos || 0),
      pedidosEntregados: acc.pedidosEntregados + (r.pedidos_entregados || 0),
      totalFacturado: acc.totalFacturado + (r.total_facturado || 0),
      totalCobrado: acc.totalCobrado + (r.total_cobrado || 0),
      totalRedondeo: acc.totalRedondeo + redondeoDeRecorrido(r.pedidos as ParadaConPagos[] | undefined)
    }), {
      totalRecorridos: 0,
      totalPedidos: 0,
      pedidosEntregados: 0,
      totalFacturado: 0,
      totalCobrado: 0,
      totalRedondeo: 0
    });
  }, [recorridos]);

  const redondeoEstadisticas = estadisticas?.porTransportista?.reduce((s, t) => s + (t.totalRedondeo ?? 0), 0) || 0;

  const hoy = fechaLocalISO();
  const esHoy = fechaSeleccionada === hoy;
  const esFuturo = fechaSeleccionada > hoy;

  const handleFechaChange = (e: ChangeEvent<HTMLInputElement>): void => {
    onFechaChange(e.target.value);
  };

  const handleFechaDesdeChange = (e: ChangeEvent<HTMLInputElement>): void => {
    rango.cambiar({ fechaDesde: e.target.value });
  };

  const handleFechaHastaChange = (e: ChangeEvent<HTMLInputElement>): void => {
    rango.cambiar({ fechaHasta: e.target.value });
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-800 dark:text-white flex items-center gap-2">
            <Route className="w-7 h-7 text-blue-600" />
            Recorridos
          </h1>
          <p className="text-gray-500 dark:text-gray-400 mt-1">
            {esHoy ? 'Recorridos de hoy' : `Recorridos del ${formatFecha(fechaSeleccionada)}${esFuturo ? ' (futuro)' : ''}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setVistaEstadisticas(!vistaEstadisticas)}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg transition-colors ${
              vistaEstadisticas
                ? 'bg-purple-600 text-white'
                : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
            }`}
          >
            <BarChart3 className="w-5 h-5" />
            <span>Estadisticas</span>
          </button>
          <Button
            onClick={onRefresh}
            disabled={loading}
            variant="primary"
            size="md"
          >
            <RefreshCw className={`w-5 h-5 ${loading ? 'animate-spin' : ''}`} />
            <span>Actualizar</span>
          </Button>
        </div>
      </div>

      {/* Selector de fecha */}
      <div className="bg-white dark:bg-gray-800 rounded-lg border dark:border-gray-700 p-4">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            <Calendar className="w-5 h-5 text-gray-500" />
            <span className="text-gray-700 dark:text-gray-300">Fecha:</span>
          </div>
          <Button
            onClick={() => onFechaChange(fechaHaceDias(1, parseDateSafe(fechaSeleccionada)))}
            variant="ghost"
            size="icon"
            aria-label="Día anterior"
            title="Día anterior"
          >
            <ChevronLeft className="w-5 h-5" />
          </Button>
          <input
            type="date"
            value={fechaSeleccionada}
            onChange={handleFechaChange}
            className="px-3 py-2 border dark:border-gray-600 rounded-lg focus:ring-2 focus:ring-blue-500 dark:bg-gray-700 dark:text-white"
          />
          <Button
            onClick={() => onFechaChange(fechaHaceDias(-1, parseDateSafe(fechaSeleccionada)))}
            variant="ghost"
            size="icon"
            aria-label="Día siguiente"
            title="Día siguiente"
          >
            <ChevronRight className="w-5 h-5" />
          </Button>
          {!esHoy && (
            <Button
              variant="ghost"
              size="md"
              onClick={() => onFechaChange(hoy)}
              className="text-blue-600 dark:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-900/30"
            >
              Ir a hoy
            </Button>
          )}
        </div>
      </div>

      {/* Vista de estadísticas */}
      {vistaEstadisticas && (
        <div className="bg-white dark:bg-gray-800 rounded-xl border dark:border-gray-700 p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-bold text-gray-800 dark:text-white flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-purple-600" />
              Estadisticas de Recorridos
            </h2>
            <Button
              onClick={() => setVistaEstadisticas(false)}
              variant="ghost"
              size="iconSm"
            >
              <X className="w-5 h-5 text-gray-500" />
            </Button>
          </div>

          <div className="flex flex-wrap gap-4 mb-4">
            <div>
              <label className="text-sm text-gray-600 dark:text-gray-400">Desde</label>
              <input
                type="date"
                value={fechaDesde}
                onChange={handleFechaDesdeChange}
                className="ml-2 px-3 py-1 border dark:border-gray-600 rounded-lg dark:bg-gray-700 dark:text-white text-sm"
              />
            </div>
            <div>
              <label className="text-sm text-gray-600 dark:text-gray-400">Hasta</label>
              <input
                type="date"
                value={fechaHasta}
                onChange={handleFechaHastaChange}
                className="ml-2 px-3 py-1 border dark:border-gray-600 rounded-lg dark:bg-gray-700 dark:text-white text-sm"
              />
            </div>
            {rango.hayCambios && (
              <BotonLimpiar
                onClick={() => {
                  rango.limpiar();
                  if (!esHoy) onFechaChange(hoy);
                }}
              />
            )}
          </div>

          {estadisticas ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div className="bg-blue-50 dark:bg-blue-900/20 rounded-lg p-4 text-center">
                  <p className="text-3xl font-bold text-blue-600">{estadisticas.total}</p>
                  <p className="text-sm text-gray-600 dark:text-gray-400">Recorridos totales</p>
                </div>
                <div className="bg-green-50 dark:bg-green-900/20 rounded-lg p-4 text-center">
                  <p className="text-3xl font-bold text-green-600">
                    {estadisticas.porTransportista?.reduce((s, t) => s + t.pedidosEntregados, 0) || 0}
                  </p>
                  <p className="text-sm text-gray-600 dark:text-gray-400">Entregas realizadas</p>
                </div>
                <div className="bg-purple-50 dark:bg-purple-900/20 rounded-lg p-4 text-center">
                  <p className="text-2xl font-bold text-purple-600">
                    {formatPrecio(estadisticas.porTransportista?.reduce((s, t) => s + t.totalFacturado, 0) || 0)}
                  </p>
                  <p className="text-sm text-gray-600 dark:text-gray-400">Total facturado</p>
                </div>
                <div className="bg-emerald-50 dark:bg-emerald-900/20 rounded-lg p-4 text-center">
                  <p className="text-2xl font-bold text-emerald-600">
                    {formatPrecio((estadisticas.porTransportista?.reduce((s, t) => s + t.totalCobrado, 0) || 0) + redondeoEstadisticas)}
                  </p>
                  {redondeoEstadisticas !== 0 && (
                    <p className="text-xs text-gray-500 dark:text-gray-400">{textoRedondeo(redondeoEstadisticas, formatPrecio)}</p>
                  )}
                  <p className="text-sm text-gray-600 dark:text-gray-400">Total cobrado</p>
                </div>
              </div>

              {/* La contracara de las entregas: por que NO se entrego, cruzado
                  con la barrida. Es la metrica que dice si el ruteo por
                  horarios funciono (migs 142-144). */}
              <PanelNoEntregados desde={fechaDesde} hasta={fechaHasta} />

              {estadisticas.porTransportista && estadisticas.porTransportista.length > 0 && (
                <div>
                  <h3 className="font-semibold text-gray-800 dark:text-white mb-3">Por Transportista</h3>
                  <div className="space-y-2">
                    {estadisticas.porTransportista.map((t, idx) => (
                      <div key={idx} className="bg-gray-50 dark:bg-gray-700/50 rounded-lg p-3 flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className="w-10 h-10 bg-blue-100 dark:bg-blue-900/50 rounded-full flex items-center justify-center">
                            <Truck className="w-5 h-5 text-blue-600" />
                          </div>
                          <div>
                            <p className="font-medium text-gray-900 dark:text-white">
                              {t.transportista?.nombre || 'Transportista'}
                            </p>
                            <p className="text-sm text-gray-500">
                              {t.recorridos} recorridos - {t.pedidosEntregados}/{t.pedidosTotales} entregas
                            </p>
                          </div>
                        </div>
                        <div className="text-right">
                          <p className="font-bold text-blue-600">{formatPrecio(t.totalFacturado)}</p>
                          <p className="text-sm text-green-600">
                            Cobrado: {formatPrecio(t.totalCobrado + (t.totalRedondeo ?? 0))}
                            {t.totalRedondeo ? ` ${textoRedondeo(t.totalRedondeo, formatPrecio)}` : ''}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <p className="text-center text-gray-500 dark:text-gray-400 py-8">
              Seleccione un rango de fechas para ver las estadisticas
            </p>
          )}
        </div>
      )}

      {/* Resumen del dia */}
      {resumenDia && !vistaEstadisticas && (
        <div className="bg-blue-700 rounded-xl p-6 text-white shadow-sm">
          <h2 className="text-xl font-bold mb-4">Resumen del Dia</h2>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
            <div className="bg-white/10 rounded-lg p-3 text-center">
              <p className="text-3xl font-bold">{resumenDia.totalRecorridos}</p>
              <p className="text-sm text-blue-100">Recorridos</p>
            </div>
            <div className="bg-white/10 rounded-lg p-3 text-center">
              <p className="text-3xl font-bold">{resumenDia.totalPedidos}</p>
              <p className="text-sm text-blue-100">Pedidos</p>
            </div>
            <div className="bg-white/10 rounded-lg p-3 text-center">
              <p className="text-3xl font-bold">{resumenDia.pedidosEntregados}</p>
              <p className="text-sm text-blue-100">Entregados</p>
            </div>
            <div className="bg-white/10 rounded-lg p-3 text-center">
              <p className="text-xl font-bold">{formatPrecio(resumenDia.totalFacturado)}</p>
              <p className="text-sm text-blue-100">Facturado</p>
            </div>
            <div className="bg-white/10 rounded-lg p-3 text-center">
              <p className="text-xl font-bold">{formatPrecio(resumenDia.totalCobrado + resumenDia.totalRedondeo)}</p>
              {resumenDia.totalRedondeo !== 0 && (
                <p className="text-xs text-blue-100">{textoRedondeo(resumenDia.totalRedondeo, formatPrecio)}</p>
              )}
              <p className="text-sm text-blue-100">Cobrado</p>
            </div>
          </div>
        </div>
      )}

      {/* Lista de recorridos */}
      {loading ? (
        <LoadingSpinner />
      ) : recorridos.length === 0 && error ? (
        <QueryErrorState onRetry={onRefresh} />
      ) : recorridos.length === 0 ? (
        <div className="text-center py-12 bg-white dark:bg-gray-800 rounded-xl border dark:border-gray-700">
          <Route className="w-16 h-16 mx-auto text-gray-300 dark:text-gray-600 mb-4" />
          <h3 className="text-xl font-semibold text-gray-600 dark:text-gray-400 mb-2">
            No hay recorridos
          </h3>
          <p className="text-gray-500 dark:text-gray-500">
            {esHoy
              ? 'No se han creado recorridos para hoy. Los recorridos se crean al optimizar rutas.'
              : 'No hay recorridos registrados para esta fecha.'
            }
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {recorridos.map((recorrido, index) => (
            <RecorridoCard
              key={recorrido.id || index}
              recorrido={recorrido as RecorridoConPedidos}
              defaultExpanded={recorridos.length === 1}
              onRecalcular={onRecalcular}
            />
          ))}
        </div>
      )}
    </div>
  );
}
