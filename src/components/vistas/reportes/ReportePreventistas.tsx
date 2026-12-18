/**
 * Componente para mostrar el reporte de ventas por preventista
 */
import React, { useState } from 'react';
import { TrendingUp, Download } from 'lucide-react';
import LoadingSpinner from '../../layout/LoadingSpinner';
import { Button } from '../../ui/Button';
import QueryErrorState from '../../layout/QueryErrorState';
import type { ReportePreventista } from '../../../types';
import { SelectorEmpleados } from './SelectorEmpleados';
import {
  AYUDA_FILTRO_EMPLEADOS,
  FILTRO_EMPLEADOS_DEFAULT,
  filasPreventistasSegunEmpleados,
  sacaEmpleados,
  type FiltroEmpleados,
} from '../../../utils/ventaEmpleados';

/** REP-5: el criterio de las columnas, en pantalla y en el Excel. */
const NOTA_CRITERIO =
  'Ventas es de productos; Pagado y Pendiente son lo que hay que cobrar, con el envío: pueden sumar más que Ventas. Pagado es la plata que entró; el Redondeo (+ entró de más, − de menos) es la diferencia con lo que canceló.';

export interface ReportePreventistasProps {
  reportePreventistas: ReportePreventista[];
  loading: boolean;
  /** REP-A (#1544): la consulta falló. Se muestra el error, no «No hay datos para mostrar». */
  error?: boolean;
  onReintentar?: () => void;
  formatPrecio: (precio: number) => string;
  /** Sólo para el nombre del archivo: '' = sin filtro de fecha. */
  desde?: string;
  hasta?: string;
  /** #1727: la venta a empleados. Es el mismo estado que el de «Por Cliente» y «Por Zona». */
  empleados?: FiltroEmpleados;
  /** Sin él, el filtro no se muestra y la venta la incluye. */
  onEmpleados?: (value: FiltroEmpleados) => void;
}

export function ReportePreventistas({
  reportePreventistas: filasDelServer,
  loading,
  error = false,
  onReintentar,
  formatPrecio,
  desde = '',
  hasta = '',
  empleados = FILTRO_EMPLEADOS_DEFAULT,
  onEmpleados
}: ReportePreventistasProps): React.ReactElement {
  const [exportando, setExportando] = useState(false);
  const reportePreventistas = filasPreventistasSegunEmpleados(filasDelServer, empleados);

  const totales = {
    ventas: reportePreventistas.reduce((s, p) => s + p.totalVentas, 0),
    pedidos: reportePreventistas.reduce((s, p) => s + p.cantidadPedidos, 0),
    pagado: reportePreventistas.reduce((s, p) => s + p.totalPagado, 0),
    pendiente: reportePreventistas.reduce((s, p) => s + p.totalPendiente, 0),
    redondeo: reportePreventistas.reduce((s, p) => s + (p.totalRedondeo ?? 0), 0)
  };
  // #1747: Pagado es la plata que entró; la columna Redondeo (+ de más, − de menos) sólo sale si algún vendedor lo tiene.
  const conRedondeo = reportePreventistas.some((p) => (p.totalRedondeo ?? 0) !== 0);

  // Sin filtro de fecha el reporte es de todo el histórico, y el archivo tiene
  // que decirlo: 'todo' y no un rango inventado.
  const periodo = desde || hasta ? `${desde || 'inicio'}_${hasta || 'hoy'}` : 'todo';

  const exportar = async (): Promise<void> => {
    if (reportePreventistas.length === 0) return;
    setExportando(true);
    try {
      const filas = reportePreventistas.map((p) => ({
        Preventista: p.nombre,
        Email: p.email ?? '',
        'Total ventas': p.totalVentas,
        Pedidos: p.cantidadPedidos,
        Pagado: p.totalPagado,
        ...(conRedondeo ? { Redondeo: p.totalRedondeo ?? 0 } : {}),
        Pendiente: p.totalPendiente
      }));
      // La fila TOTAL viaja en el Excel porque está en la pantalla: un archivo
      // que no la trae obliga a rehacer la suma para confirmar que es el mismo
      // reporte.
      filas.push({
        Preventista: 'TOTAL',
        Email: '',
        'Total ventas': totales.ventas,
        Pedidos: totales.pedidos,
        Pagado: totales.pagado,
        ...(conRedondeo ? { Redondeo: totales.redondeo } : {}),
        Pendiente: totales.pendiente
      });

      const { createMultiSheetExcel } = await import('../../../utils/excel');
      await createMultiSheetExcel(
        [
          {
            name: 'Por preventista',
            data: filas,
            columnWidths: conRedondeo ? [28, 30, 16, 10, 16, 14, 16] : [28, 30, 16, 10, 16, 16],
            formatos: { 'Total ventas': 'moneda', Pedidos: 'entero', Pagado: 'moneda', Redondeo: 'moneda', Pendiente: 'moneda' }
          },
          {
            name: 'Criterio',
            data: [
              { Nota: NOTA_CRITERIO },
              { Nota: sacaEmpleados(empleados) ? 'Sin la venta a empleados (#1727).' : 'Incluye la venta a empleados (#1727).' }
            ],
            columnWidths: [110]
          }
        ],
        `ventas-por-preventista-${periodo}${sacaEmpleados(empleados) ? '-sin-empleados' : ''}`,
        {
          recurso: 'reporte.ventas_preventistas',
          filtros: { desde: desde || null, hasta: hasta || null, sin_empleados: sacaEmpleados(empleados) },
        }
      );
    } finally {
      setExportando(false);
    }
  };

  if (loading) return <LoadingSpinner />;

  if (error && reportePreventistas.length === 0) return <QueryErrorState onRetry={onReintentar} />;

  if (filasDelServer.length === 0) {
    return (
      <div className="text-center py-12 text-gray-500 dark:text-gray-400 bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg shadow-sm">
        <TrendingUp className="w-12 h-12 mx-auto mb-3 opacity-50" />
        <p className="font-semibold">No hay datos para mostrar</p>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        {onEmpleados ? <SelectorEmpleados id="preventistas-empleados" value={empleados} onChange={onEmpleados} /> : <span />}
        <Button
          onClick={exportar}
          disabled={exportando}
          loading={exportando}
          variant="success"
          size="md"
        >
          {!exportando && <Download className="w-4 h-4" />}
          Exportar a Excel
        </Button>
      </div>

      <div className="bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg shadow-sm overflow-x-auto">
      <table className="w-full">
        <thead className="bg-gray-50 dark:bg-gray-700/50">
          <tr>
            <th className="px-4 py-3 text-left text-sm font-medium text-gray-700 dark:text-gray-300">
              Preventista
            </th>
            <th className="px-4 py-3 text-right text-sm font-medium text-gray-700 dark:text-gray-300">
              Total Ventas
            </th>
            <th className="px-4 py-3 text-right text-sm font-medium text-gray-700 dark:text-gray-300">
              Pedidos
            </th>
            <th className="px-4 py-3 text-right text-sm font-medium text-gray-700 dark:text-gray-300">
              Pagado
            </th>
            {conRedondeo && (
              <th className="px-4 py-3 text-right text-sm font-medium text-gray-700 dark:text-gray-300">
                Redondeo
              </th>
            )}
            <th className="px-4 py-3 text-right text-sm font-medium text-gray-700 dark:text-gray-300">
              Pendiente
            </th>
          </tr>
        </thead>
        <tbody className="divide-y dark:divide-gray-700">
          {reportePreventistas.map((p, i) => (
            <tr key={p.id || i} className="hover:bg-gray-50 dark:hover:bg-gray-700/50">
              <td className="px-4 py-3">
                <p className="font-medium text-gray-800 dark:text-white">{p.nombre}</p>
                <p className="text-sm text-gray-500">{p.email}</p>
              </td>
              <td className="px-4 py-3 text-right font-bold text-blue-600">
                {formatPrecio(p.totalVentas)}
              </td>
              <td className="px-4 py-3 text-right">{p.cantidadPedidos}</td>
              <td className="px-4 py-3 text-right text-green-600">{formatPrecio(p.totalPagado)}</td>
              {conRedondeo && <td className="px-4 py-3 text-right text-gray-600 dark:text-gray-300">{formatPrecio(p.totalRedondeo ?? 0)}</td>}
              <td className="px-4 py-3 text-right text-red-600">{formatPrecio(p.totalPendiente)}</td>
            </tr>
          ))}
        </tbody>
        <tfoot className="bg-gray-50 dark:bg-gray-700/50 font-bold">
          <tr>
            <td className="px-4 py-3">TOTAL</td>
            <td className="px-4 py-3 text-right text-blue-600">{formatPrecio(totales.ventas)}</td>
            <td className="px-4 py-3 text-right">{totales.pedidos}</td>
            <td className="px-4 py-3 text-right text-green-600">{formatPrecio(totales.pagado)}</td>
            {conRedondeo && <td className="px-4 py-3 text-right text-gray-600 dark:text-gray-300">{formatPrecio(totales.redondeo)}</td>}
            <td className="px-4 py-3 text-right text-red-600">{formatPrecio(totales.pendiente)}</td>
          </tr>
        </tfoot>
      </table>
      </div>
      <p className="text-xs text-gray-500 dark:text-gray-400">{NOTA_CRITERIO}</p>
      {onEmpleados && <p className="text-xs text-gray-500 dark:text-gray-400">{AYUDA_FILTRO_EMPLEADOS}</p>}
    </div>
  );
}
