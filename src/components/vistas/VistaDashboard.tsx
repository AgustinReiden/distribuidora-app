import React, { useState, useMemo, memo } from 'react';
import type { LucideIcon } from 'lucide-react';
import {
  DollarSign, ShoppingCart, Clock, Truck, Check,
  TrendingUp, TrendingDown, Minus, Target, Users, AlertTriangle,
} from 'lucide-react';
import { formatPrecio } from '../../utils/formatters';
import CargandoContenido from '../ui/CargandoContenido';
import { SkeletonDashboard } from '../ui/Skeleton';
import DashboardViewHeader from '../dashboard/DashboardViewHeader';
import PanelMisMetas from '../dashboard/PanelMisMetas';
import type { AvanceMetasResultado } from '../../hooks/queries';
import DashboardToolbar from '../dashboard/DashboardToolbar';
import { Button } from '../ui/Button';
import { PeriodPicker } from '../ui/PeriodPicker';
import { cn } from '../../lib/utils';
import { calcularTasaEntrega } from '../../utils/tasaEntrega';
import type {
  ProductoDB,
  DashboardMetricasExtended,
  FiltroPeriodo,
} from '../../types';

// =============================================================================
// INTERFACES DE PROPS
// =============================================================================

interface TendenciaIndicatorProps {
  valor: number;
  comparacion?: number | null;
  invertido?: boolean;
}

interface MetricaSemantica {
  /** Color del ícono chico del rótulo (decisión del dueño, dic-2026: el ícono en vez del punto) */
  tonoIcono: string;
  /** Color de la cifra */
  accentText: string;
}

interface MetricaCardProps {
  icono: LucideIcon;
  titulo: string;
  valor: string | number;
  subtitulo?: string;
  semantica: MetricaSemantica;
  tendencia?: React.ReactNode;
  /** Dos columnas desde 375 px (preventista puro): debajo de `sm` la tarjeta mide ~165 px y un
   *  monto de 28 px no entra (la tarjeta lo recorta con overflow-hidden). Achica relleno y monto
   *  sólo entre 375 px y `sm`, donde hay dos columnas; fuera de esa franja es la tarjeta de siempre. */
  compacta?: boolean;
}

interface EstadoSemantica {
  tonoIcono: string;
  accentText: string;
}

interface EstadoCardProps {
  icono: LucideIcon;
  titulo: string;
  valor: number;
  semantica: EstadoSemantica;
  onClick?: () => void;
}

interface BarraProgresoProps {
  dia: string;
  ventas: number;
  maxVenta: number;
  index: number;
}

export interface VistaDashboardProps {
  metricas: DashboardMetricasExtended;
  loading: boolean;
  filtroPeriodo: string;
  onCambiarPeriodo: (periodo: FiltroPeriodo | string, fechaDesde?: string | null, fechaHasta?: string | null) => void;
  onRefetch: () => void;
  onDescargarBackup: (tipo: string) => Promise<void>;
  exportando: boolean;
  productosStockBajo?: ProductoDB[];
  /** El aviso de cajas sin cerrar, sólo para admin y encargado. */
  avisoCajas?: React.ReactNode;
  totalClientes?: number;
  /**
   * Avance de los objetivos del mes (migs 159-161). Si no hay metas cargadas,
   * el dashboard queda exactamente como antes.
   */
  avanceMetas?: AvanceMetasResultado;
  /** El preventista sin metas en el mes lo lee en el panel. */
  avisarSinMetas?: boolean;
  isAdmin?: boolean;
  isPreventista?: boolean;
  isEncargado?: boolean;
}

interface MetricasCalculadas {
  ticketPromedio: number;
  tasaEntrega: number;
}

const periodoLabels: Record<string, string> = {
  hoy: 'Hoy',
  semana: 'Última semana',
  mes: 'Este mes',
  anio: 'Este año',
  historico: 'Histórico',
  personalizado: 'Personalizado',
};

// Los presets del selector, en el orden de `periodoLabels`.
const PRESETS_PERIODO = Object.entries(periodoLabels).map(([id, label]) => ({ id, label }));

// =============================================================================
// SUB-COMPONENTES
// =============================================================================

const TendenciaIndicator = memo(function TendenciaIndicator({ valor, comparacion, invertido = false }: TendenciaIndicatorProps) {
  if (!comparacion || comparacion === 0) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-stone-400 dark:text-stone-500">
        <Minus className="w-3 h-3" />
        Sin datos previos
      </span>
    );
  }

  const porcentaje = ((valor - comparacion) / comparacion) * 100;
  const esPositivo = invertido ? porcentaje < 0 : porcentaje > 0;
  const esNeutro = Math.abs(porcentaje) < 1;

  if (esNeutro) {
    return (
      <span className="inline-flex items-center gap-1 text-[11px] text-stone-400 dark:text-stone-500">
        <Minus className="w-3 h-3" />
        Sin cambios
      </span>
    );
  }

  return (
    <span className={cn(
      'inline-flex items-center gap-1 text-[11px] font-medium tabular-nums px-1.5 py-0.5 rounded-md',
      esPositivo
        ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/20 dark:text-emerald-300'
        : 'bg-rose-50 text-rose-700 dark:bg-rose-900/20 dark:text-rose-300',
    )}>
      {esPositivo ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
      {Math.abs(porcentaje).toFixed(1)}%
    </span>
  );
});

/* «Punto y cifra» (estetica de cash-flow): superficie con borde fino y sombra
   minima; el tono lo dicen el ícono chico del rótulo y la cifra (el ícono en vez
   del punto: decisión del dueño, dic-2026). Sin franja lateral, sin degradado,
   sin salto al pasar y sin rotulos en mayusculas. */
const MetricaCard = memo(function MetricaCard({ icono: Icono, titulo, valor, subtitulo, semantica, tendencia, compacta = false }: MetricaCardProps) {
  return (
    <div
      className={cn(
        'bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-xl pt-3 pb-3.5 shadow-xs',
        compacta ? 'px-4 min-[375px]:px-3.5 sm:px-4' : 'px-4',
      )}
    >
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-1.5 min-w-0 text-[12.5px] text-stone-600 dark:text-stone-300">
          <Icono className={cn('w-3.5 h-3.5 flex-shrink-0', semantica.tonoIcono)} aria-hidden="true" />
          <span className="truncate">{titulo}</span>
        </p>
        {tendencia && <div className="flex-shrink-0">{tendencia}</div>}
      </div>
      <p
        className={cn(
          compacta ? 'text-[24px] min-[375px]:text-[clamp(1rem,4.5vw,1.5rem)] sm:text-[24px]' : 'text-[24px]',
          'font-titulo tabular-nums leading-tight mt-1.5',
          semantica.accentText,
        )}
      >
        {valor}
      </p>
      {subtitulo && (
        <p className="text-[11.5px] text-stone-500 dark:text-stone-400 mt-0.5">{subtitulo}</p>
      )}
    </div>
  );
});

const EstadoCard = memo(function EstadoCard({ icono: Icono, titulo, valor, semantica, onClick }: EstadoCardProps) {
  const Container: React.ElementType = onClick ? 'button' : 'div';
  return (
    <Container
      onClick={onClick}
      className={cn(
        'text-left bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-xl px-3.5 pt-2.5 pb-3 shadow-xs w-full',
        onClick && 'cursor-pointer transition-shadow duration-150 hover:shadow-md',
      )}
    >
      <span className="flex items-center gap-1.5 text-[12.5px] text-stone-600 dark:text-stone-300 leading-tight">
        <Icono className={cn('w-3.5 h-3.5 flex-shrink-0', semantica.tonoIcono)} aria-hidden="true" />
        {titulo}
      </span>
      <p className={cn('font-titulo text-[19px] tabular-nums leading-tight mt-1', semantica.accentText)}>
        {valor.toLocaleString('es-AR')}
      </p>
    </Container>
  );
});

const BarraProgreso = memo(function BarraProgreso({ dia, ventas, maxVenta, index }: BarraProgresoProps) {
  const porcentaje = maxVenta > 0 ? (ventas / maxVenta) * 100 : 0;
  const esHoy = index === 6;

  return (
    <div className="flex items-center gap-3 group">
      <span className={cn(
        'w-12 text-sm tabular-nums',
        esHoy ? 'font-bold text-blue-700 dark:text-blue-300' : 'text-stone-500 dark:text-stone-400',
      )}>
        {dia}
      </span>
      <div className="flex-1 bg-stone-100 dark:bg-gray-700 rounded-full h-7 overflow-hidden">
        <div
          className={cn(
            'h-7 rounded-full flex items-center justify-end pr-3 transition-all duration-500',
            esHoy ? 'bg-blue-600' : 'bg-blue-500/75',
          )}
          style={{
            width: `${Math.max(porcentaje, 14)}%`,
            animationDelay: `${index * 100}ms`,
          }}
        >
          <span className="text-xs text-white font-semibold tabular-nums truncate">
            {formatPrecio(ventas)}
          </span>
        </div>
      </div>
      <div className="w-12 text-right opacity-0 group-hover:opacity-100 transition-opacity">
        <span className="text-xs text-stone-500 dark:text-stone-400 tabular-nums">{porcentaje.toFixed(0)}%</span>
      </div>
    </div>
  );
});

// Mapping de semánticas (consistente con KPI cards de Pedidos)
const METRICAS_SEMANTICA: Record<'ventas' | 'pedidos' | 'ticket' | 'clientes', MetricaSemantica> = {
  ventas: {
    tonoIcono: 'text-emerald-600 dark:text-emerald-400',
    accentText: 'text-emerald-700 dark:text-emerald-300',
  },
  pedidos: {
    tonoIcono: 'text-blue-600 dark:text-blue-400',
    accentText: 'text-blue-700 dark:text-blue-300',
  },
  ticket: {
    tonoIcono: 'text-purple-600 dark:text-purple-400',
    accentText: 'text-purple-700 dark:text-purple-300',
  },
  clientes: {
    tonoIcono: 'text-indigo-600 dark:text-indigo-400',
    accentText: 'text-indigo-700 dark:text-indigo-300',
  },
};

const ESTADOS_SEMANTICA: Record<'pendiente' | 'camino' | 'entregado', EstadoSemantica> = {
  pendiente: {
    tonoIcono: 'text-amber-600 dark:text-amber-400',
    accentText: 'text-amber-700 dark:text-amber-300',
  },
  camino: {
    tonoIcono: 'text-blue-600 dark:text-blue-400',
    accentText: 'text-blue-700 dark:text-blue-300',
  },
  entregado: {
    tonoIcono: 'text-emerald-600 dark:text-emerald-400',
    accentText: 'text-emerald-700 dark:text-emerald-300',
  },
};

// =============================================================================
// VISTA PRINCIPAL
// =============================================================================

export default function VistaDashboard({
  metricas,
  loading,
  filtroPeriodo,
  onCambiarPeriodo,
  onRefetch,
  onDescargarBackup,
  exportando,
  productosStockBajo = [],
  avisoCajas = null,
  totalClientes = 0,
  avanceMetas,
  avisarSinMetas = false,
  isAdmin = false,
  isPreventista = false,
  isEncargado = false,
}: VistaDashboardProps) {
  // Visibilidad por rol:
  //  - admin: ve todo
  //  - encargado: solo "Ventas ultimos 7 dias" + estados de pedido (sin facturacion total ni agregados)
  //  - preventista: ve montos pero filtrados a sus propias ventas
  const verMontosAgregados = isAdmin || isPreventista
  const verTopProductos = !isEncargado || isAdmin // encargado no ve agregados de productos
  const verEstadoPedidos = true
  // Preventista puro: sin rol de admin ni de encargado. Decisión del dueño del 26/09:
  // la Tasa de entrega mide el trabajo del transportista y no el del preventista.
  const esPreventistaPuro = isPreventista && !isAdmin && !isEncargado
  const [fechaDesdeLocal, setFechaDesdeLocal] = useState<string>('');
  const [fechaHastaLocal, setFechaHastaLocal] = useState<string>('');
  const [mostrarFechasPersonalizadas, setMostrarFechasPersonalizadas] = useState<boolean>(false);

  const metricasCalculadas = useMemo((): MetricasCalculadas | null => {
    if (!metricas) return null;

    const ticketPromedio = metricas.pedidosEntregados > 0
      ? metricas.ventasPeriodo / metricas.pedidosEntregados
      : 0;

    // Los rechazos totales entran en el denominador (#1197).
    const tasaEntrega = metricas.pedidosPorEstado
      ? calcularTasaEntrega({ ...metricas.pedidosPorEstado, entregado: metricas.tomadosEntregados }, metricas.pedidosRechazados)
      : 0;

    return { ticketPromedio, tasaEntrega };
  }, [metricas]);

  const handlePeriodoChange = (periodo: string): void => {
    if (periodo === 'personalizado') {
      setMostrarFechasPersonalizadas(true);
    } else {
      setMostrarFechasPersonalizadas(false);
      onCambiarPeriodo(periodo);
    }
  };

  const aplicarFechasPersonalizadas = (): void => {
    if (fechaDesdeLocal || fechaHastaLocal) {
      onCambiarPeriodo('personalizado', fechaDesdeLocal || null, fechaHastaLocal || null);
    }
  };

  if (loading) return <CargandoContenido><SkeletonDashboard preventistaPuro={esPreventistaPuro} /></CargandoContenido>;

  const verbo = (isPreventista && !isAdmin) ? 'Mis métricas' : 'Resumen';

  return (
    <div className="space-y-5">
      {/* Header editorial con toolbar */}
      <DashboardViewHeader
        filtroPeriodo={filtroPeriodo}
        fechaDesde={mostrarFechasPersonalizadas ? fechaDesdeLocal || null : null}
        fechaHasta={mostrarFechasPersonalizadas ? fechaHastaLocal || null : null}
        verbo={verbo}
        periodoLabel={periodoLabels[filtroPeriodo] || filtroPeriodo}
        loading={loading}
        actions={
          <DashboardToolbar
            loading={loading}
            exportando={exportando}
            isAdmin={isAdmin}
            onRefetch={onRefetch}
            onDescargarBackup={onDescargarBackup}
          />
        }
      />

      {/* Objetivos del mes. Va arriba de todo porque es lo que el preventista
          tiene que mirar primero; si no hay metas cargadas no se renderiza. */}
      {avanceMetas && (avanceMetas.metas.length > 0 || avisarSinMetas) && (
        <PanelMisMetas
          // Sin metas va sólo el aviso: mostrar acá la venta a empleados es otro pendiente (#1863).
          avance={avanceMetas.metas.length > 0 ? avanceMetas : { ...avanceMetas, venta_mes: undefined }}
          avisarSinMetas={avisarSinMetas}
        />
      )}

      {avisoCajas}

      {/* Alerta de stock bajo: chip compacto (no banner) */}
      {productosStockBajo.length > 0 && (
        <div className="inline-flex max-w-full items-start gap-2.5 bg-amber-50 dark:bg-amber-900/15 border border-amber-200 dark:border-amber-800/40 rounded-lg px-3.5 py-2.5 text-sm">
          <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5" aria-hidden="true" />
          <div className="min-w-0">
            <p className="font-medium text-amber-800 dark:text-amber-200">
              {productosStockBajo.length} producto{productosStockBajo.length === 1 ? '' : 's'} con stock bajo
            </p>
            <p className="text-xs text-amber-700/80 dark:text-amber-300/80 mt-0.5 break-words">
              {productosStockBajo.slice(0, 3).map(p => p.nombre).join(' · ')}
              {productosStockBajo.length > 3 && ` · +${productosStockBajo.length - 3} más`}
            </p>
          </div>
        </div>
      )}

      {/* Filtro de período (#880): `PeriodPicker`. El picker no dispara nada: «Aplicar»
          queda afuera, junto a las fechas, y es lo único que avisa al padre. El rótulo
          visible es `aria-hidden` porque el grupo de presets ya se anuncia «Período». */}
      <div className="bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-xl shadow-warm p-4">
        <span aria-hidden="true" className="block text-[12.5px] font-semibold text-stone-600 dark:text-stone-300 mb-2">
          Período
        </span>
        <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
          <PeriodPicker
            presets={PRESETS_PERIODO}
            activePresetId={filtroPeriodo}
            onSelectPreset={handlePeriodoChange}
            desde={fechaDesdeLocal}
            hasta={fechaHastaLocal}
            onDesdeChange={setFechaDesdeLocal}
            onHastaChange={setFechaHastaLocal}
            mostrarFechas={mostrarFechasPersonalizadas}
            etiqueta="Período"
          />
          {mostrarFechasPersonalizadas && (
            <Button
              type="button"
              variant="primary"
              size="md"
              onClick={aplicarFechasPersonalizadas}
              className="font-semibold"
            >
              Aplicar
            </Button>
          )}
        </div>
      </div>

      {/* Métricas principales */}
      <div className={esPreventistaPuro
        ? 'grid grid-cols-1 min-[375px]:grid-cols-2 lg:grid-cols-4 gap-3'
        : 'grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3'}>
        {verMontosAgregados && (
          <MetricaCard
            icono={DollarSign}
            titulo="Venta entregada"
            valor={formatPrecio(metricas.ventasPeriodo)}
            subtitulo={metricas.ventasEnCurso > 0
              ? `+${formatPrecio(metricas.ventasEnCurso)} en curso (${metricas.pedidosEnCurso})`
              : periodoLabels[filtroPeriodo]}
            semantica={METRICAS_SEMANTICA.ventas}
            compacta={esPreventistaPuro}
            tendencia={<TendenciaIndicator valor={metricas.ventasPeriodo} comparacion={metricas.ventasPeriodoAnterior} />}
          />
        )}
        <MetricaCard
          icono={ShoppingCart}
          titulo="Pedidos"
          valor={metricas.pedidosPeriodo.toLocaleString('es-AR')}
          subtitulo={periodoLabels[filtroPeriodo]}
          semantica={METRICAS_SEMANTICA.pedidos}
          compacta={esPreventistaPuro}
          tendencia={<TendenciaIndicator valor={metricas.pedidosPeriodo} comparacion={metricas.pedidosPeriodoAnterior} />}
        />
        {verMontosAgregados && (
          <MetricaCard
            icono={Target}
            titulo="Ticket promedio"
            valor={formatPrecio(metricasCalculadas?.ticketPromedio || 0)}
            subtitulo="Por pedido entregado"
            semantica={METRICAS_SEMANTICA.ticket}
            compacta={esPreventistaPuro}
          />
        )}
        <MetricaCard
          icono={Users}
          titulo="Clientes"
          valor={totalClientes.toLocaleString('es-AR')}
          subtitulo="Registrados"
          semantica={METRICAS_SEMANTICA.clientes}
          compacta={esPreventistaPuro}
        />
      </div>

      {/* Estados de pedidos */}
      <div>
        <h3 className="text-[12.5px] font-semibold text-stone-600 dark:text-stone-300 mb-2.5">
          Estado de pedidos
        </h3>
        <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
          <EstadoCard icono={Clock} titulo="Pendientes" valor={metricas.pedidosPorEstado.pendiente} semantica={ESTADOS_SEMANTICA.pendiente} />
          <EstadoCard icono={Truck} titulo="En camino" valor={metricas.pedidosPorEstado.asignado} semantica={ESTADOS_SEMANTICA.camino} />
          <EstadoCard icono={Check} titulo="Entregados" valor={metricas.pedidosPorEstado.entregado} semantica={ESTADOS_SEMANTICA.entregado} />
        </div>
      </div>

      {/* Gráficos */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Ventas últimos 7 días */}
        <div className="bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-xl shadow-warm p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-base font-semibold text-stone-900 dark:text-white">Ventas últimos 7 días</h3>
            {verMontosAgregados && (
              <span className="text-xs text-stone-500 dark:text-stone-400 tabular-nums">
                Total: <span className="font-semibold text-stone-700 dark:text-stone-200">{formatPrecio(metricas.ventasPorDia.reduce((sum, d) => sum + d.ventas, 0))}</span>
              </span>
            )}
          </div>
          <p className="-mt-2 mb-3 text-xs text-stone-500 dark:text-stone-400">
            Lo entregado, en el día de la entrega. Lo que falta entregar, en el día del pedido.
          </p>
          <div className="space-y-2.5">
            {metricas.ventasPorDia.map((d, i) => {
              const maxVenta = Math.max(...metricas.ventasPorDia.map(x => x.ventas)) || 1;
              return (
                <BarraProgreso
                  key={i}
                  dia={d.dia}
                  ventas={d.ventas}
                  maxVenta={maxVenta}
                  index={i}
                />
              );
            })}
          </div>
        </div>

        {/* Top 5 productos */}
        {verTopProductos && (
        <div className="bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-xl shadow-warm p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-base font-semibold text-stone-900 dark:text-white">
              Top 5 productos
            </h3>
            <span className="text-xs text-stone-500 dark:text-stone-400">
              {periodoLabels[filtroPeriodo]}
            </span>
          </div>
          <div className="space-y-3.5">
            {metricas.productosMasVendidos.length === 0 ? (
              <p className="text-stone-500 dark:text-stone-400 text-center py-8 text-sm">
                Sin datos en este período
              </p>
            ) : metricas.productosMasVendidos.map((p, i) => {
              const maxCantidad = metricas.productosMasVendidos[0]?.cantidad || 1;
              const porcentaje = (p.cantidad / maxCantidad) * 100;
              const rankClass =
                i === 0 ? 'bg-amber-400 text-amber-900' :
                i === 1 ? 'bg-stone-300 text-stone-800' :
                i === 2 ? 'bg-orange-400 text-orange-900' :
                'bg-stone-100 dark:bg-gray-700 text-stone-600 dark:text-stone-300';
              const barColor =
                i === 0 ? 'bg-amber-500' :
                i === 1 ? 'bg-stone-400' :
                i === 2 ? 'bg-orange-500' :
                'bg-blue-500';
              return (
                <div key={p.id} className="flex items-center gap-3">
                  <span className={cn(
                    'w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold shadow-warm flex-shrink-0',
                    rankClass,
                  )}>
                    {i + 1}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between mb-1.5 gap-2">
                      <span className="font-medium text-sm text-stone-800 dark:text-white truncate">{p.nombre}</span>
                      <span className="text-xs text-stone-600 dark:text-stone-300 tabular-nums flex-shrink-0">
                        {p.cantidad.toLocaleString('es-AR')} <span className="text-stone-400">unid.</span>
                      </span>
                    </div>
                    <div className="w-full bg-stone-100 dark:bg-gray-700 rounded-full h-1.5 overflow-hidden">
                      <div
                        className={cn('h-1.5 rounded-full transition-all duration-500', barColor)}
                        style={{ width: `${porcentaje}%` }}
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
        )}
      </div>

      {/* Tasa de entrega */}
      {metricasCalculadas && verEstadoPedidos && !esPreventistaPuro && (
        <div className="bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-xl shadow-warm p-5">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-base font-semibold text-stone-900 dark:text-white">Tasa de entrega</h3>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-0.5">De los pedidos tomados en el período, cuántos se entregaron</p>
            </div>
            <span
              className="text-3xl text-emerald-700 dark:text-emerald-300 tabular-nums"
              style={{ fontWeight: 800, letterSpacing: '-0.025em' }}
            >
              {metricasCalculadas.tasaEntrega.toFixed(1)}%
            </span>
          </div>
          <div className="w-full bg-stone-100 dark:bg-gray-700 rounded-full h-3 overflow-hidden">
            <div
              className="bg-emerald-500 h-3 rounded-full transition-all duration-500"
              style={{ width: `${metricasCalculadas.tasaEntrega}%` }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
