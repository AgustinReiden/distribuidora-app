/**
 * Componente para mostrar el reporte de cuentas por cobrar con aging
 */
import React, { useState } from 'react';
import { DollarSign, Download } from 'lucide-react';
import LoadingSpinner from '../../layout/LoadingSpinner';
import Paginacion from '../../layout/Paginacion';
import { usePaginado } from '../../../hooks/state/usePaginado';
import { Button } from '../../ui/Button';
import QueryErrorState from '../../layout/QueryErrorState';
import { fechaLocalISO } from '../../../utils/formatters';
import { textoRedondeo } from '../../../utils/redondeoCobrado';
import type { ClienteDB, ReporteCuentaPorCobrar } from '../../../types';

export interface ReporteCuentasPorCobrarProps {
  reporte: ReporteCuentaPorCobrar[];
  loading: boolean;
  /** REP-A (#1544): la carga falló. Se muestra el error, no «No hay cuentas pendientes». */
  error?: boolean;
  onReintentar?: () => void;
  formatPrecio: (precio: number) => string;
  onVerCliente?: (cliente: ClienteDB) => void;
}

export function ReporteCuentasPorCobrar({
  reporte,
  loading,
  error = false,
  onReintentar,
  formatPrecio,
  onVerCliente
}: ReporteCuentasPorCobrarProps): React.ReactElement {
  const [exportando, setExportando] = useState(false);
  const { visibles: reportePagina, pagina, totalPaginas, setPagina } = usePaginado(reporte);

  // Totales por aging
  const totalCorriente = reporte.reduce((s, r) => s + r.aging.corriente, 0);
  const total30 = reporte.reduce((s, r) => s + r.aging.vencido30, 0);
  const total60 = reporte.reduce((s, r) => s + r.aging.vencido60, 0);
  const total90 = reporte.reduce((s, r) => s + r.aging.vencido90, 0);
  const totalGeneral = reporte.reduce((s, r) => s + r.saldoPendiente, 0);
  // #1769: la columna Redondeo del Excel sólo sale si algún cliente lo tiene.
  const hayRedondeo = reporte.some((r) => (r.totalRedondeo ?? 0) !== 0);

  const exportar = async (): Promise<void> => {
    if (reporte.length === 0) return;
    setExportando(true);
    try {
      // `cliente` y `aging` vienen anidados: el Excel es plano, así que se
      // aplanan a columnas. El aging va en columnas y no en filas porque la
      // lectura del informe es "quién me debe y de cuándo", por cliente.
      const detalle = reporte.map((r) => ({
        Cliente: r.cliente.nombre_fantasia ?? '',
        'Razón social': r.cliente.razon_social ?? '',
        Zona: r.cliente.zona || 'Sin zona',
        CUIT: r.cliente.cuit ?? '',
        Teléfono: r.cliente.telefono ?? '',
        Activo: r.cliente.activo === false ? 'No' : 'Sí',
        // Los tres son del MISMO conjunto de pedidos: los que todavía tienen
        // saldo. "Pagado" NO es el histórico del cliente — mezclarlos era el
        // bug de #521, que hacía desaparecer deudores de la lista.
        'Total facturado (pedidos con saldo)': r.totalDeuda,
        // #1769: la plata que entró; el Redondeo (signo de `pagos.redondeo`) es la diferencia
        // con lo que canceló.
        'Pagado a cuenta de esos pedidos': r.totalPagado + (r.totalRedondeo ?? 0),
        ...(hayRedondeo ? { Redondeo: r.totalRedondeo ?? 0 } : {}),
        // COB-4: el saldo y el aging ya vienen descontados de este crédito.
        'Saldo a favor aplicado': r.creditoAplicado ?? 0,
        Saldo: r.saldoPendiente,
        Corriente: r.aging.corriente,
        '1-30 días': r.aging.vencido30,
        '31-60 días': r.aging.vencido60,
        '+60 días': r.aging.vencido90,
        'Límite de crédito': r.limiteCredito,
        'Crédito disponible': r.creditoDisponible,
        'Pedidos pendientes': r.pedidosPendientes,
      }));

      const resumen = [
        { Tramo: 'Corriente', Monto: totalCorriente, Clientes: reporte.filter((r) => r.aging.corriente > 0).length },
        { Tramo: '1-30 días', Monto: total30, Clientes: reporte.filter((r) => r.aging.vencido30 > 0).length },
        { Tramo: '31-60 días', Monto: total60, Clientes: reporte.filter((r) => r.aging.vencido60 > 0).length },
        { Tramo: '+60 días', Monto: total90, Clientes: reporte.filter((r) => r.aging.vencido90 > 0).length },
        { Tramo: 'TOTAL', Monto: totalGeneral, Clientes: reporte.length },
      ];

      const { createMultiSheetExcel } = await import('../../../utils/excel');
      await createMultiSheetExcel(
        [
          {
            name: 'Resumen aging',
            data: resumen,
            columnWidths: [16, 18, 11],
            formatos: { Monto: 'moneda', Clientes: 'entero' }
          },
          {
            name: 'Por cliente',
            data: detalle,
            columnWidths: [34, 34, 20, 15, 16, 8, 17, 15, ...(hayRedondeo ? [14] : []), 18, 15, 14, 13, 13, 13, 18, 19, 12],
            formatos: {
              'Total facturado (pedidos con saldo)': 'moneda',
              'Pagado a cuenta de esos pedidos': 'moneda',
              Redondeo: 'moneda',
              'Saldo a favor aplicado': 'moneda',
              Saldo: 'moneda',
              Corriente: 'moneda',
              '1-30 días': 'moneda',
              '31-60 días': 'moneda',
              '+60 días': 'moneda',
              'Límite de crédito': 'moneda',
              'Crédito disponible': 'moneda',
              'Pedidos pendientes': 'entero'
            }
          },
        ],
        // Sin período: la cuenta corriente es una foto de HOY, no de un rango. El día es el
        // argentino, no el del dispositivo (#1544, 1544-b9): a la noche el reloj UTC ya es mañana.
        `cuentas-por-cobrar-${fechaLocalISO()}`,
        { recurso: 'reporte.cuentas_por_cobrar' }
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
          disabled={exportando || reporte.length === 0}
          loading={exportando}
          variant="success"
          size="md"
        >
          {!exportando && <Download className="w-4 h-4" />}
          Exportar a Excel
        </Button>
      </div>

      {/* Resumen Aging */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
        <div className="bg-green-50 dark:bg-green-900/20 p-4 rounded-lg">
          <p className="text-sm text-green-600 dark:text-green-400">Corriente</p>
          <p className="text-xl font-bold text-green-700 dark:text-green-300">
            {formatPrecio(totalCorriente)}
          </p>
        </div>
        <div className="bg-yellow-50 dark:bg-yellow-900/20 p-4 rounded-lg">
          <p className="text-sm text-yellow-600 dark:text-yellow-400">1-30 días</p>
          <p className="text-xl font-bold text-yellow-700 dark:text-yellow-300">
            {formatPrecio(total30)}
          </p>
        </div>
        <div className="bg-orange-50 dark:bg-orange-900/20 p-4 rounded-lg">
          <p className="text-sm text-orange-600 dark:text-orange-400">31-60 días</p>
          <p className="text-xl font-bold text-orange-700 dark:text-orange-300">
            {formatPrecio(total60)}
          </p>
        </div>
        <div className="bg-red-50 dark:bg-red-900/20 p-4 rounded-lg">
          <p className="text-sm text-red-600 dark:text-red-400">+60 días</p>
          <p className="text-xl font-bold text-red-700 dark:text-red-300">{formatPrecio(total90)}</p>
        </div>
        <div className="bg-gray-100 dark:bg-gray-700 p-4 rounded-lg">
          <p className="text-sm text-gray-600 dark:text-gray-400">Total</p>
          <p className="text-xl font-bold text-gray-900 dark:text-white">
            {formatPrecio(totalGeneral)}
          </p>
        </div>
      </div>

      {reporte.length === 0 ? (
        <div className="text-center py-12 text-gray-500 bg-white dark:bg-gray-800 rounded-lg">
          <DollarSign className="w-12 h-12 mx-auto mb-3 opacity-50" />
          <p>No hay cuentas pendientes de cobro</p>
        </div>
      ) : (
        <div className="bg-white dark:bg-gray-800 border dark:border-gray-700 rounded-lg overflow-x-auto">
          <table className="w-full">
            <thead className="bg-gray-50 dark:bg-gray-700/50">
              <tr>
                <th className="px-4 py-3 text-left text-sm font-medium">Cliente</th>
                <th className="px-4 py-3 text-right text-sm font-medium">Saldo</th>
                <th className="px-4 py-3 text-right text-sm font-medium">Corriente</th>
                <th className="px-4 py-3 text-right text-sm font-medium">1-30</th>
                <th className="px-4 py-3 text-right text-sm font-medium">31-60</th>
                <th className="px-4 py-3 text-right text-sm font-medium">+60</th>
                <th className="px-4 py-3 text-center text-sm font-medium">Acciones</th>
              </tr>
            </thead>
            <tbody className="divide-y dark:divide-gray-700">
              {reportePagina.map((r, i) => (
                <tr key={i} className="hover:bg-gray-50 dark:hover:bg-gray-700/50">
                  <td className="px-4 py-3">
                    <p className="font-medium">{r.cliente.nombre_fantasia}</p>
                    <p className="text-sm text-gray-500">{r.cliente.zona || 'Sin zona'}</p>
                    {!!r.totalRedondeo && (
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        {`Pagado ${formatPrecio(r.totalPagado + r.totalRedondeo)} ${textoRedondeo(r.totalRedondeo, formatPrecio)}`}
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right font-bold text-red-600">
                    {formatPrecio(r.saldoPendiente)}
                  </td>
                  <td className="px-4 py-3 text-right text-green-600">
                    {r.aging.corriente > 0 ? formatPrecio(r.aging.corriente) : '-'}
                  </td>
                  <td className="px-4 py-3 text-right text-yellow-600">
                    {r.aging.vencido30 > 0 ? formatPrecio(r.aging.vencido30) : '-'}
                  </td>
                  <td className="px-4 py-3 text-right text-orange-600">
                    {r.aging.vencido60 > 0 ? formatPrecio(r.aging.vencido60) : '-'}
                  </td>
                  <td className="px-4 py-3 text-right text-red-600">
                    {r.aging.vencido90 > 0 ? formatPrecio(r.aging.vencido90) : '-'}
                  </td>
                  <td className="px-4 py-3 text-center">
                    <button
                      onClick={() => onVerCliente?.(r.cliente)}
                      className="text-blue-600 hover:text-blue-700 text-sm"
                    >
                      Ver ficha
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Paginacion
        paginaActual={pagina}
        totalPaginas={totalPaginas}
        onPageChange={setPagina}
        totalItems={reporte.length}
        itemsLabel="clientes"
      />
    </div>
  );
}
