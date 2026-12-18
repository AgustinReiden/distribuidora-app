/**
 * Ventas por zona geográfica (la zona de la ficha del cliente).
 *
 * Lee el MISMO hook que "Por Cliente" con los mismos parámetros: React Query
 * comparte la entrada de cache, así que cambiar de pestaña no dispara otro
 * viaje. Antes esta pestaña agregaba en el navegador y arrastraba los mismos
 * dos bugs que la de clientes (contaba cancelados y se cortaba en 1.000 filas).
 */
import React, { useState } from 'react';
import { MapPin, Download } from 'lucide-react';
import LoadingSpinner from '../../layout/LoadingSpinner';
import { Button } from '../../ui/Button';
import { useVentasPorClienteQuery } from '../../../hooks/queries/useVentasPorClienteQuery';
import { claveZona, etiquetaZona } from '../../../utils/zonasReporte';

export interface ReporteVentasZonasProps {
  desde: string;
  hasta: string;
  preventistaId: string | null;
  formatPrecio: (precio: number) => string;
  /** #1727: sin la venta a empleados (por defecto la incluye). */
  sinEmpleados?: boolean;
}

export function ReporteVentasZonas({
  desde,
  hasta,
  preventistaId,
  formatPrecio,
  sinEmpleados = false,
}: ReporteVentasZonasProps): React.ReactElement {
  const { data, isLoading, error } = useVentasPorClienteQuery(desde, hasta, preventistaId, sinEmpleados);
  const [exportando, setExportando] = useState(false);

  // Mismo contenido que la hoja "Por zona" del export de "Por Cliente": es el
  // mismo hook y la misma cache. Se repite acá porque quien está mirando esta
  // pestaña no tiene por qué saber que el otro reporte se lo lleva de regalo.
  const exportar = async (): Promise<void> => {
    if (!data) return;
    setExportando(true);
    try {
      const porZona = data.zonas.map((z) => ({
        Zona: etiquetaZona(z, data.zonas),
        Clientes: z.clientes,
        Pedidos: z.pedidos,
        Total: z.total,
        '% del total': data.totales.total ? z.total / data.totales.total : 0,
        'Ticket promedio': z.ticket_promedio,
      }));

      const { createMultiSheetExcel } = await import('../../../utils/excel');
      await createMultiSheetExcel(
        [{
          name: 'Por zona',
          data: porZona,
          columnWidths: [24, 10, 10, 15, 12, 15],
          formatos: { Clientes: 'entero', Pedidos: 'entero', Total: 'moneda', '% del total': 'porcentaje', 'Ticket promedio': 'moneda' }
        }],
        `ventas-por-zona-${data.meta.preventista_nombre}-${desde}_${hasta}`.replace(/\s+/g, '_'),
        { recurso: 'reporte.ventas_zonas', filtros: { desde, hasta, preventista_id: preventistaId, sin_empleados: sinEmpleados } }
      );
    } finally {
      setExportando(false);
    }
  };

  if (isLoading) return <LoadingSpinner />;

  if (error) {
    return (
      <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4 text-red-700 dark:text-red-300 text-sm">
        No se pudo cargar el reporte: {(error as Error).message}
      </div>
    );
  }

  if (!data || data.zonas.length === 0) {
    return (
      <div className="text-center py-12 text-gray-500 bg-white dark:bg-gray-800 rounded-lg">
        <MapPin className="w-12 h-12 mx-auto mb-3 opacity-50" />
        <p>No hay ventas entregadas en el período elegido</p>
      </div>
    );
  }

  const { totales, zonas } = data;

  return (
    <div className="space-y-3">
      <div className="flex justify-end">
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

      <div className="bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg overflow-x-auto">
      <table className="w-full">
        <thead className="bg-gray-50 dark:bg-gray-700/50">
          <tr>
            <th className="px-4 py-3 text-left text-sm font-medium">Zona (ficha)</th>
            <th className="px-4 py-3 text-right text-sm font-medium">Clientes</th>
            <th className="px-4 py-3 text-right text-sm font-medium">Pedidos</th>
            <th className="px-4 py-3 text-right text-sm font-medium">Total</th>
            <th className="px-4 py-3 text-right text-sm font-medium">Ticket Prom.</th>
            <th className="px-4 py-3 text-right text-sm font-medium">% Total</th>
          </tr>
        </thead>
        <tbody className="divide-y dark:divide-gray-700">
          {zonas.map((z) => (
            <tr key={claveZona(z)} className="hover:bg-gray-50 dark:hover:bg-gray-700/50">
              <td
                className={`px-4 py-3 font-medium ${
                  z.zona === 'SIN ZONA' ? 'text-amber-600 dark:text-amber-400' : ''
                }`}
              >
                {etiquetaZona(z, zonas)}
              </td>
              <td className="px-4 py-3 text-right">{z.clientes}</td>
              <td className="px-4 py-3 text-right">{z.pedidos}</td>
              <td className="px-4 py-3 text-right font-bold text-blue-600 dark:text-blue-400">
                {formatPrecio(z.total)}
              </td>
              <td className="px-4 py-3 text-right text-gray-600 dark:text-gray-300">
                {formatPrecio(z.ticket_promedio)}
              </td>
              <td className="px-4 py-3 text-right">
                <div className="flex items-center justify-end gap-2">
                  <div className="w-16 bg-gray-200 dark:bg-gray-600 rounded-full h-2">
                    <div
                      className="bg-blue-600 h-2 rounded-full"
                      style={{
                        width: `${totales.total ? (z.total / totales.total) * 100 : 0}%`,
                      }}
                    />
                  </div>
                  <span className="text-sm">
                    {totales.total ? ((z.total / totales.total) * 100).toFixed(1) : '0.0'}%
                  </span>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot className="bg-gray-50 dark:bg-gray-700/50 font-bold">
          <tr>
            <td className="px-4 py-3">TOTAL</td>
            <td className="px-4 py-3 text-right">{totales.clientes}</td>
            <td className="px-4 py-3 text-right">{totales.pedidos}</td>
            <td className="px-4 py-3 text-right text-blue-600 dark:text-blue-400">
              {formatPrecio(totales.total)}
            </td>
            <td className="px-4 py-3 text-right">
              {formatPrecio(totales.total / Math.max(1, totales.pedidos))}
            </td>
            <td className="px-4 py-3 text-right">100%</td>
          </tr>
        </tfoot>
      </table>
      </div>
    </div>
  );
}
