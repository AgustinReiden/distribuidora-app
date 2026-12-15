/**
 * Componente de estadisticas/resumen de pedidos
 *
 * Recibe los totales ya calculados sobre todos los pedidos filtrados (no sólo
 * la página visible) para que las cards reflejen el estado completo.
 *
 * Diseño editorial cálido:
 *  - Fondo blanco con leve gradient hacia el color semántico (8% opacity).
 *  - Borde sutil stone-200 + franja izquierda con el color del estado.
 *  - Icono dentro de un badge circular (bg-color-100) con el icono color-600.
 *  - Hover: leve lift y sombra cálida más profunda.
 *  - Número grande con tabular-nums y peso 800 para que se sienta "editorial"
 *    en vez de "dato sin alma".
 *
 * Con `filtros` + `onFiltrosChange` cada tile es un botón que filtra la lista
 * (#715, WP-24): toggle con `aria-pressed`, tocar el activo lo deselecciona, y
 * "Total filtrado" limpia estado y pago. Qué filtra cada uno vive en
 * `utils/kpiFiltroPedidos`. Sin esas dos props los tiles siguen siendo sólo
 * lectura (la galería y cualquier otro consumidor no cambian).
 *
 * El contenido del tile va en `<span>` y no en `<div>`/`<p>`: dentro de un
 * `<button>` sólo vale contenido de frase.
 */
import React, { memo } from 'react';
import { Clock, Package, Truck, Check, DollarSign, ShoppingCart, Filter, Building2, type LucideIcon } from 'lucide-react';
import { formatPrecio } from '../../utils/formatters';
import type { PedidoStatsSummary } from '../../hooks/queries';
import type { FiltrosPedidosState } from '../../types';
import { mostrarMontosEnStats, type PedidoStatKey } from '../../lib/permisos';
import { hayFiltroQueLimpiar, kpiEstaActivo, togglearKpi, type FiltrosKpi } from '../../utils/kpiFiltroPedidos';

// =============================================================================
// PROPS INTERFACES
// =============================================================================

export interface PedidoStatsProps {
  summary: PedidoStatsSummary;
  isEncargado?: boolean;
  /** Depósito ve los conteos y ningún monto (#717). */
  isDeposito?: boolean;
  /**
   * Filtros actuales de la lista: marcan qué tile está activo. Hace falta junto
   * con `onFiltrosChange` para que los tiles sean botones.
   */
  filtros?: FiltrosKpi;
  /** Recibe el cambio de filtros que aplica (o quita) el tile tocado. */
  onFiltrosChange?: (cambios: Partial<FiltrosPedidosState>) => void;
  /**
   * Los totales todavía se están calculando (FRT-3): los tiles muestran "—" y no el
   * 0 del resumen vacío, que se lee como dato ("0 pedidos · $0").
   */
  cargando?: boolean;
  /**
   * La consulta de totales falló y no hay nada que mostrar (FRT-3): "—" y un aviso
   * con "Reintentar", en vez de ceros que parecen datos.
   */
  error?: boolean;
  /** Se llama al tocar "Reintentar" del aviso de error. */
  onReintentar?: () => void;
  /** Período que cuentan los totales, en palabras («Noviembre · del 1 al 27»). */
  periodoRotulo?: string;
}

interface StatItem {
  key: PedidoStatKey;
  label: string;
  count: number;
  total: number;
  /** Ícono chico del rótulo, en el tono del estado (decisión del dueño, dic-2026: el ícono en vez del punto). */
  icon: LucideIcon;
  tonoIcono: string;
  /** Color del número grande */
  accentText: string;
  /**
   * Anillo del tile activo cuando filtra la lista. `ring-2` sin offset se pinta
   * AFUERA del borde del tile, sobre el fondo de la página, no sobre el blanco
   * del tile: en claro eso es `bg-gray-100` de App (stone-100, #f5f5f4), y ahí
   * se midió el 3:1 (WCAG 1.4.11). Ámbar, naranja y verde van en -700 (4,60,
   * 4,75 y 4,60): el -600 queda en 2,92, 3,26 y 3,02, y contra el borde
   * stone-200 ni eso. Rojo alcanza con -600 (4,43). En oscuro, -500 contra
   * stone-900 (4,65 a 8,14). "Total" no lo lleva: es el botón de limpiar y
   * nunca queda activo.
   */
  ringActivo?: string;
}

// =============================================================================
// COMPONENT
// =============================================================================

function PedidoStats({ summary, isEncargado, isDeposito = false, filtros, onFiltrosChange, cargando = false, error = false, onReintentar, periodoRotulo }: PedidoStatsProps): React.ReactElement {
  // Sin datos reales (cargando o fallida) un 0 sería una mentira: se ve "—".
  const sinDatos = cargando || error;
  // El rol determina qué montos se muestran: el encargado solo ve los impagos y
  // depósito ninguno. El resto cae en 'admin', que para mostrarMontosEnStats es
  // lo mismo que preventista o transportista: ven todos.
  const rol = isEncargado ? 'encargado' : isDeposito ? 'deposito' : 'admin';
  // Un tile que no sabe si está activo no puede ser un toggle: hacen falta las dos.
  const interactivo = filtros !== undefined && onFiltrosChange !== undefined;
  // "Consumo interno" (vales blancos, N11) sólo se pinta si hay VB en lo
  // filtrado, o si su filtro está puesto (para poder sacarlo tocándolo). Casi
  // nadie tiene clientes VB: un séptimo tile siempre en 0 sería ruido.
  const consumoInterno = summary.consumoInterno ?? { count: 0, monto: 0 };
  const mostrarConsumoInterno = consumoInterno.count > 0
    || (interactivo && kpiEstaActivo('consumoInterno', filtros));
  const items: StatItem[] = [
    {
      key: 'pendientes',
      label: 'Pendientes',
      icon: Clock,
      count: summary.pendientes.count,
      total: summary.pendientes.monto,
      tonoIcono: 'text-amber-600 dark:text-amber-400',
      accentText: 'text-amber-700 dark:text-amber-300',
      ringActivo: 'ring-amber-700 dark:ring-amber-500',
    },
    {
      key: 'enPreparacion',
      label: 'En preparación',
      icon: Package,
      count: summary.enPreparacion.count,
      total: summary.enPreparacion.monto,
      tonoIcono: 'text-orange-600 dark:text-orange-400',
      accentText: 'text-orange-700 dark:text-orange-300',
      ringActivo: 'ring-orange-700 dark:ring-orange-500',
    },
    {
      key: 'enCamino',
      label: 'En camino',
      icon: Truck,
      count: summary.enCamino.count,
      total: summary.enCamino.monto,
      tonoIcono: 'text-blue-600 dark:text-blue-400',
      accentText: 'text-blue-700 dark:text-blue-300',
      // No el -500/-600: el anillo de foco es brand-500, que es ese mismo azul,
      // y "presionado" no se distinguiría de "con el foco".
      ringActivo: 'ring-blue-700 dark:ring-blue-300',
    },
    {
      key: 'entregados',
      label: 'Entregados',
      icon: Check,
      count: summary.entregados.count,
      total: summary.entregados.monto,
      tonoIcono: 'text-emerald-600 dark:text-emerald-400',
      accentText: 'text-emerald-700 dark:text-emerald-300',
      ringActivo: 'ring-emerald-700 dark:ring-emerald-500',
    },
    {
      key: 'impagos',
      label: 'Impagos',
      icon: DollarSign,
      count: summary.impagos.count,
      total: summary.impagos.monto,
      tonoIcono: 'text-rose-600 dark:text-rose-400',
      accentText: 'text-rose-700 dark:text-rose-300',
      ringActivo: 'ring-rose-600 dark:ring-rose-500',
    },
    ...(mostrarConsumoInterno ? [{
      key: 'consumoInterno' as const,
      label: 'Consumo interno',
      icon: Building2,
      count: consumoInterno.count,
      total: consumoInterno.monto,
      tonoIcono: 'text-violet-600 dark:text-violet-400',
      accentText: 'text-violet-700 dark:text-violet-300',
      // violet-700 sobre stone-100: 6,5; violet-500 sobre stone-900: 4,1.
      ringActivo: 'ring-violet-700 dark:ring-violet-500',
    }] : []),
    {
      key: 'total',
      label: 'Total filtrado',
      icon: ShoppingCart,
      count: summary.total.count,
      total: summary.total.monto,
      tonoIcono: 'text-stone-500 dark:text-stone-400',
      accentText: 'text-stone-800 dark:text-stone-200',
    },
  ];

  return (
    <div className="flex flex-col gap-2">
      {periodoRotulo && (
        <p className="text-xs font-medium text-stone-600 dark:text-stone-300" data-testid="periodo-totales">
          {periodoRotulo}
        </p>
      )}
      {error && (
        <p className="text-xs text-red-700 dark:text-red-300" role="alert">
          No se pudieron calcular los totales.
          {onReintentar && (
            <>
              {' '}
              <button type="button" onClick={onReintentar} className="underline hover:no-underline">
                Reintentar
              </button>
            </>
          )}
        </p>
      )}
      {!sinDatos && summary.aproximado && (
        <p className="text-xs text-amber-700 dark:text-amber-300" role="status">
          Totales aproximados: hay más pedidos filtrados de los que se pudieron sumar.
        </p>
      )}
      <div
        className={`grid grid-cols-2 sm:grid-cols-3 ${mostrarConsumoInterno ? 'xl:grid-cols-7' : 'xl:grid-cols-6'} gap-3`}
        role={interactivo ? 'group' : undefined}
        aria-label={interactivo ? 'Filtrar pedidos por estado o pago' : undefined}
      >
      {items.map((item, indice) => {
        const Icono = item.icon;
        const showMonto = mostrarMontosEnStats(rol, item.key);
        // «Punto y cifra» (estetica de cash-flow): superficie, borde fino y
        // sombra minima; el estado lo dicen el ícono, la cifra en su tono y la
        // palabra. Sin franja, sin degradado y sin animacion de entrada.
        // La primera cifra va en petróleo lleno (propuesta C de color, decisión
        // del dueño): es la principal de la fila. brand-600 en claro y en
        // oscuro, con blanco y brand-100 encima.
        const destacado = indice === 0;
        const claseTile = `relative ${destacado ? 'bg-brand-600 border-brand-600' : 'bg-white dark:bg-gray-800 border-stone-200 dark:border-gray-700'} border rounded-xl px-3.5 pt-2.5 pb-3 shadow-xs hover:shadow-md transition-shadow duration-150`;
        const activo = interactivo && kpiEstaActivo(item.key, filtros);
        const contenido = (
          <span className="block min-w-0">
            <span className="flex items-center gap-1.5">
              <Icono className={`w-3.5 h-3.5 flex-shrink-0 ${destacado ? 'text-white' : item.tonoIcono}`} aria-hidden="true" />
              <span className={`text-[12.5px] ${destacado ? 'text-brand-100' : 'text-stone-600 dark:text-stone-300'} leading-tight truncate`}>
                {item.label}
              </span>
              {/* Marca visible del tile activo además del anillo: el modo alto
                  contraste apaga todo box-shadow (y con él el ring), el ícono no. */}
              {activo && (
                <Filter className={`ml-auto w-3.5 h-3.5 flex-shrink-0 ${destacado ? 'text-brand-100' : 'text-stone-500 dark:text-stone-400'}`} aria-hidden="true" />
              )}
            </span>
            <span className={`block font-titulo text-[19px] tabular-nums leading-tight mt-1 ${destacado ? 'text-white' : item.accentText}`}>
              {sinDatos ? '—' : item.count.toLocaleString('es-AR')}
            </span>
            {showMonto && (
              <span className={`block text-[11.5px] tabular-nums ${destacado ? 'text-brand-100' : 'text-stone-500 dark:text-stone-400'} mt-0.5 truncate`}>
                {sinDatos ? '—' : formatPrecio(item.total)}
              </span>
            )}
          </span>
        );

        if (!interactivo) {
          return (
            <div key={item.key} className={claseTile} >
              {contenido}
            </div>
          );
        }

        const esLimpiar = item.key === 'total';
        return (
          <button
            key={item.key}
            type="button"
            // "Total" no es un toggle: es el botón de limpiar, nunca queda
            // apretado. Anunciarlo como "no presionado" sería mentir.
            aria-pressed={esLimpiar ? undefined : activo}
            onClick={() => {
              // Sin estado ni pago elegidos "Total" no tiene nada que limpiar:
              // no dispara un cambio que sólo resetearía la página.
              if (esLimpiar && !hayFiltroQueLimpiar(filtros)) return;
              onFiltrosChange(togglearKpi(item.key, filtros));
            }}
            // `flex flex-col`: un <button> centra su contenido en vertical y la
            // grilla estira cada tile al alto de su fila, así que un tile sin
            // monto al lado de uno con monto quedaba con el texto corrido para
            // abajo. En columna flex el contenido vuelve arriba, como en el <div>.
            // `dark:focus-visible:ring-brand-500` repite el color del foco para
            // el modo oscuro: `dark:ring-*` del tile presionado tiene la misma
            // especificidad que `focus-visible:ring-brand-500` y Tailwind la
            // emite después, así que un tile presionado Y con foco mostraba su
            // anillo de estado en vez del de foco. La variante apilada suma
            // especificidad y le gana en los dos temas.
            className={`${claseTile} flex flex-col w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 dark:focus-visible:ring-brand-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-gray-900 ${activo ? `ring-2 ${item.ringActivo ?? ''}` : ''}`}
          >
            {contenido}
            {/* Lo que hace "Total" no se ve en el tile (no tiene estado
                presionado): se lo dice al lector de pantalla. */}
            {esLimpiar && <span className="sr-only">, quita los filtros de estado y pago</span>}
          </button>
        );
      })}
      </div>
    </div>
  );
}

export default memo(PedidoStats);
