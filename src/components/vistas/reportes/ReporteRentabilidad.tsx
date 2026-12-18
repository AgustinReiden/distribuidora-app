/**
 * Componente para mostrar el reporte de rentabilidad por producto
 */
import React, { useState } from 'react';
import { AlertTriangle, Package, Download } from 'lucide-react';
import LoadingSpinner from '../../layout/LoadingSpinner';
import { Button } from '../../ui/Button';
import QueryErrorState from '../../layout/QueryErrorState';
import type { ReporteRentabilidad } from '../../../types';

export interface ReporteRentabilidadProps {
  reporte: ReporteRentabilidad;
  loading: boolean;
  /** REP-A (#1544): la carga falló. Se muestra el error, no $0. */
  error?: boolean;
  onReintentar?: () => void;
  formatPrecio: (precio: number) => string;
  /** Sólo para el nombre del archivo: '' = sin filtro de fecha. */
  desde?: string;
  hasta?: string;
  /** Filtro de combos aplicado (#1193): va en el nombre del archivo y en un aviso. */
  combos?: 'incluir' | 'excluir' | 'solo';
}

/** Lo que la tabla muestra en pantalla. El Excel se lleva TODOS. */
const PRODUCTOS_EN_PANTALLA = 20;

/** Conceptos del Resumen del Excel que son conteos, no plata. */
const CONCEPTOS_ENTEROS = ['Productos sin costo', 'Pedidos', 'Productos en el reporte'];

/** Bloques de regalo: un fraccionado da fracciones de bloque (392 botellas = 65,33 fardos). */
const formatBloques = (n: number): string => n.toLocaleString('es-AR', { maximumFractionDigits: 2 });

/** El margen de una parte se muestra si la parte tiene algo: el regalo no suma
 *  cantidad (#1363), pero su costo sí entra al margen. */
const tieneParte = (m: { cantidad?: number; ingresos?: number; costos?: number } | undefined): boolean =>
  (m?.cantidad ?? 0) > 0 || (m?.ingresos ?? 0) !== 0 || (m?.costos ?? 0) !== 0;

export function ReporteRentabilidadSection({
  reporte,
  loading,
  error = false,
  onReintentar,
  formatPrecio,
  desde = '',
  hasta = '',
  combos = 'incluir'
}: ReporteRentabilidadProps): React.ReactElement {
  const [exportando, setExportando] = useState(false);
  const { productos, totales } = reporte;
  const periodo = desde || hasta ? `${desde || 'inicio'}_${hasta || 'hoy'}` : 'todo';
  // #1289: la línea sin costo entra al margen a costo 0, y puede estar fuera de
  // los 20 de la tabla: el aviso de arriba cuenta todos los productos.
  const ingresosSinCosto = totales.ingresosSinCosto ?? 0;
  const productosSinCosto = productos.filter((p) => p.sinCosto).length;
  const pctSinCosto = (totales.ingresosTotales || 0) > 0 ? (ingresosSinCosto / totales.ingresosTotales) * 100 : 0;
  const productosEnPantalla = productos.slice(0, PRODUCTOS_EN_PANTALLA);

  const exportar = async (): Promise<void> => {
    if (productos.length === 0) return;
    setExportando(true);
    try {
      // TODOS los productos, no los 20 de la pantalla. El nombre de la hoja lo
      // dice para que nadie crea que el archivo no coincide con lo que ve.
      const filas = productos.map((p, i) => ({
        '#': i + 1,
        Producto: p.nombre,
        Código: p.codigo ?? '',
        Vendido: p.cantidadVendida ?? 0,
        'Regalado (bloques)': p.cantidadRegalada ?? 0,
        Ingresos: p.ingresos ?? 0,
        Costos: p.costos ?? 0,
        Margen: p.margen ?? 0,
        '% margen': (p.margenPorcentaje ?? 0) / 100,
        'Margen fuera de combo': p.fueraDeCombo?.margen ?? 0,
        'Margen dentro de combo': p.dentroDeCombo?.margen ?? 0,
        'Sin costo': p.sinCosto ? 'Sí' : ''
      }));

      // El desglose fiscal está en la pantalla y no en la tabla: sin esta hoja
      // el Excel perdería el IVA y los impuestos internos, que es lo que separa
      // la venta bruta del ingreso real.
      const resumen = [
        { Concepto: 'Ventas brutas', Monto: totales.ventasBrutas ?? 0 },
        { Concepto: 'IVA discriminado', Monto: totales.ivaDiscriminado ?? 0 },
        { Concepto: 'Impuestos internos', Monto: totales.impuestosInternos ?? 0 },
        // REP-2: un solo neto (el ingreso sobre el que se mide el margen).
        { Concepto: 'Ventas netas', Monto: totales.ventasNetas ?? 0 },
        { Concepto: 'Costos', Monto: totales.costosTotales ?? 0 },
        { Concepto: 'Margen', Monto: totales.margenTotal ?? 0 },
        { Concepto: '% margen', Monto: (totales.margenPorcentaje ?? 0) / 100 },
        { Concepto: 'Ingresos sin costo', Monto: ingresosSinCosto },
        { Concepto: 'Productos sin costo', Monto: productosSinCosto },
        { Concepto: 'Pedidos', Monto: totales.cantidadPedidos ?? 0 },
        { Concepto: 'Unidades vendidas (sin regalos)', Monto: totales.unidadesVendidas ?? 0 },
        { Concepto: 'Regalos (en bloques)', Monto: totales.unidadesRegaladas ?? 0 },
        { Concepto: 'Productos en el reporte', Monto: productos.length }
      ];

      const { createMultiSheetExcel } = await import('../../../utils/excel');
      await createMultiSheetExcel(
        [
          {
            name: 'Resumen',
            data: resumen,
            columnWidths: [32, 18],
            // La columna Monto mezcla plata, un % y conteos: el formato va por fila.
            formatoCelda: (fila, columna) => {
              if (columna !== 'Monto') return undefined;
              const c = String(fila.Concepto ?? '');
              if (c === '% margen') return 'porcentaje';
              if (CONCEPTOS_ENTEROS.includes(c)) return 'entero';
              return 'moneda';
            }
          },
          {
            name: `Productos (todos, ${productos.length})`,
            data: filas,
            columnWidths: [5, 40, 14, 10, 18, 16, 16, 16, 11, 22, 22, 10],
            formatos: {
              '#': 'entero',
              Vendido: 'entero',
              'Regalado (bloques)': 'moneda',
              Ingresos: 'moneda',
              Costos: 'moneda',
              Margen: 'moneda',
              '% margen': 'porcentaje',
              'Margen fuera de combo': 'moneda',
              'Margen dentro de combo': 'moneda'
            }
          }
        ],
        `rentabilidad-${periodo}${combos === 'incluir' ? '' : `-${combos === 'solo' ? 'solo-combos' : 'sin-combos'}`}`,
        { recurso: 'reporte.rentabilidad', filtros: { desde: desde || null, hasta: hasta || null, combos } }
      );
    } finally {
      setExportando(false);
    }
  };

  if (loading) return <LoadingSpinner />;

  if (error) return <QueryErrorState onRetry={onReintentar} />;

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button
          onClick={exportar}
          disabled={exportando || productos.length === 0}
          loading={exportando}
          variant="success"
          size="md"
        >
          {!exportando && <Download className="w-4 h-4" />}
          Exportar a Excel
        </Button>
      </div>

      {combos !== 'incluir' && (
        <p className="text-sm text-amber-700 dark:text-amber-300">
          {combos === 'solo'
            ? 'Mostrando sólo las líneas vendidas dentro de un combo (precio prorrateado).'
            : 'Mostrando sin las líneas vendidas dentro de un combo.'}
        </p>
      )}

      {/* Desglose Ventas: Brutas − IVA − Imp. internos = Netas, que es el ingreso del margen (REP-2). */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-indigo-50 dark:bg-indigo-900/20 p-4 rounded-lg">
          <p className="text-sm text-indigo-600 dark:text-indigo-400">Ventas Brutas</p>
          <p className="text-xl font-bold text-indigo-700 dark:text-indigo-300">
            {formatPrecio(totales.ventasBrutas || 0)}
          </p>
        </div>
        <div className="bg-orange-50 dark:bg-orange-900/20 p-4 rounded-lg">
          <p className="text-sm text-orange-600 dark:text-orange-400">IVA Discriminado</p>
          <p className="text-xl font-bold text-orange-700 dark:text-orange-300">
            {formatPrecio(totales.ivaDiscriminado || 0)}
          </p>
        </div>
        <div className="bg-amber-50 dark:bg-amber-900/20 p-4 rounded-lg">
          <p className="text-sm text-amber-600 dark:text-amber-400">Imp. Internos</p>
          <p className="text-xl font-bold text-amber-700 dark:text-amber-300">
            {formatPrecio(totales.impuestosInternos || 0)}
          </p>
        </div>
        <div className="bg-blue-50 dark:bg-blue-900/20 p-4 rounded-lg">
          <p className="text-sm text-blue-600 dark:text-blue-400">Ventas Netas</p>
          <p className="text-xl font-bold text-blue-700 dark:text-blue-300">
            {formatPrecio(totales.ventasNetas || 0)}
          </p>
        </div>
      </div>

      <p className="text-xs text-gray-500 dark:text-gray-400">
        Ventas netas = ventas brutas − IVA discriminado − impuestos internos; es el ingreso sobre el que se mide el margen.
        En ZZ no se discrimina IVA: la venta neta es el precio final.
      </p>

      {/* Resumen Rentabilidad: el ingreso del margen es la venta neta de arriba. */}
      <div className="grid grid-cols-2 md:grid-cols-3 gap-4">
        <div className="bg-red-50 dark:bg-red-900/20 p-4 rounded-lg">
          <p className="text-sm text-red-600 dark:text-red-400">Costos</p>
          <p className="text-xl font-bold text-red-700 dark:text-red-300">
            {formatPrecio(totales.costosTotales || 0)}
          </p>
        </div>
        <div className="bg-green-50 dark:bg-green-900/20 p-4 rounded-lg">
          <p className="text-sm text-green-600 dark:text-green-400">Margen</p>
          <p className="text-xl font-bold text-green-700 dark:text-green-300">
            {formatPrecio(totales.margenTotal || 0)}
          </p>
        </div>
        <div className="bg-purple-50 dark:bg-purple-900/20 p-4 rounded-lg">
          <p className="text-sm text-purple-600 dark:text-purple-400">% Margen</p>
          <p className="text-xl font-bold text-purple-700 dark:text-purple-300">
            {(totales.margenPorcentaje || 0).toFixed(1)}%
          </p>
        </div>
      </div>

      {ingresosSinCosto > 0 && (
        <div className="flex items-start gap-2.5 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg px-4 py-3">
          <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <p className="text-sm text-amber-800 dark:text-amber-200">
            <b>Ingresos sin costo:</b> el {pctSinCosto.toFixed(1)}% de los ingresos ({formatPrecio(ingresosSinCosto)}) proviene de{' '}
            {productosSinCosto === 1 ? 'un producto' : `${productosSinCosto} productos`} sin costo cargado, y queda fuera del margen.
            Conviene completar el maestro de costos.
          </p>
        </div>
      )}

      {productos.length === 0 ? (
        <div className="text-center py-12 text-gray-500 bg-white dark:bg-gray-800 rounded-lg">
          <Package className="w-12 h-12 mx-auto mb-3 opacity-50" />
          <p>No hay datos de rentabilidad</p>
          <p className="text-sm mt-1">Asegúrate de tener costos cargados en los productos</p>
        </div>
      ) : (
        <div className="bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg overflow-x-auto">
          <table className="w-full">
            <thead className="bg-gray-50 dark:bg-gray-700/50">
              <tr>
                <th className="px-4 py-3 text-left text-sm font-medium">Producto</th>
                <th className="px-4 py-3 text-right text-sm font-medium" title="Unidades vendidas, sin los regalos">Vendido</th>
                <th className="px-4 py-3 text-right text-sm font-medium" title="Regalos, en bloques (un regalo fraccionado ya pasado a bloques). Su costo está en Costos.">Regalado</th>
                <th className="px-4 py-3 text-right text-sm font-medium">Ingresos</th>
                <th className="px-4 py-3 text-right text-sm font-medium">Costos</th>
                <th className="px-4 py-3 text-right text-sm font-medium">Margen</th>
                <th className="px-4 py-3 text-right text-sm font-medium">%</th>
                <th className="px-4 py-3 text-right text-sm font-medium" title="Margen de las unidades vendidas fuera de un combo">Mg fuera de combo</th>
                <th className="px-4 py-3 text-right text-sm font-medium" title="Margen de las unidades vendidas dentro de un combo (precio prorrateado)">Mg en combo</th>
              </tr>
            </thead>
            <tbody className="divide-y dark:divide-gray-700">
              {productosEnPantalla.map((p, i) => (
                <tr key={i} className="hover:bg-gray-50 dark:hover:bg-gray-700/50">
                  <td className="px-4 py-3">
                    <p className={`font-medium${p.id === null ? ' italic' : ''}`}>
                      {p.sinCosto && <span className="text-amber-500" title="Tiene líneas sin costo cargado: quedan fuera del margen">△ </span>}
                      {p.nombre}
                    </p>
                    {/* Sin id no hay ficha: la fila queda porque es venta y el total cierra con ella. */}
                    {p.id === null && <p className="text-sm text-gray-500">Líneas de productos que ya no están en el catálogo</p>}
                    {p.codigo && <p className="text-sm text-gray-500">{p.codigo}</p>}
                  </td>
                  <td className="px-4 py-3 text-right">{p.cantidadVendida ?? 0}</td>
                  <td className="px-4 py-3 text-right text-gray-500">
                    {(p.cantidadRegalada ?? 0) > 0 ? formatBloques(p.cantidadRegalada ?? 0) : '—'}
                  </td>
                  <td className="px-4 py-3 text-right">{formatPrecio(p.ingresos ?? 0)}</td>
                  <td className="px-4 py-3 text-right text-red-600">{formatPrecio(p.costos ?? 0)}</td>
                  <td className="px-4 py-3 text-right font-bold text-green-600">
                    {formatPrecio(p.margen ?? 0)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <span
                      className={`px-2 py-1 rounded text-sm ${
                        (p.margenPorcentaje ?? 0) >= 20
                          ? 'bg-green-100 text-green-700'
                          : (p.margenPorcentaje ?? 0) >= 10
                            ? 'bg-yellow-100 text-yellow-700'
                            : 'bg-red-100 text-red-700'
                      }`}
                    >
                      {(p.margenPorcentaje ?? 0).toFixed(1)}%
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    {tieneParte(p.fueraDeCombo) ? formatPrecio(p.fueraDeCombo?.margen ?? 0) : '—'}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {tieneParte(p.dentroDeCombo) ? formatPrecio(p.dentroDeCombo?.margen ?? 0) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {productosEnPantalla.some((p) => p.sinCosto) && (
            <p className="px-4 py-3 text-sm text-gray-500 border-t dark:border-gray-700">
              △ = tiene ventas sin costo, que quedan fuera del margen.
            </p>
          )}
          {productos.length > PRODUCTOS_EN_PANTALLA && (
            <p className="px-4 py-3 text-sm text-gray-500 border-t dark:border-gray-700">
              Se muestran los {PRODUCTOS_EN_PANTALLA} de mayor margen. El Excel lleva los{' '}
              {productos.length}.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
