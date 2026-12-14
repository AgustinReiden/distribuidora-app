/**
 * Componente de estadísticas/resumen de clientes
 *
 * Cálculos in-memory sobre el array completo de clientes (no paginado), que
 * ya está cargado en RAM. Diseño editorial cálido — gemelo a PedidoStats.
 */
import React, { memo, useMemo } from 'react';
import { formatPrecio } from '../../utils/formatters';
import type { ClienteDB } from '../../types';

export interface ClienteStatsProps {
  clientes: ClienteDB[];
}

interface StatItem {
  key: string;
  label: string;
  count: number;
  detail?: string;
  /** Punto de 6 px del tono (antes, una franja a la izquierda). */
  punto: string;
  accentText: string;
}

function ClienteStats({ clientes }: ClienteStatsProps): React.ReactElement {
  const summary = useMemo(() => {
    let conDeuda = 0;
    let alDia = 0;
    let saldoTotal = 0;
    let geo = 0;
    const rubrosSet = new Set<string>();

    for (const c of clientes) {
      const saldo = c.saldo_cuenta ?? 0;
      if (saldo > 0) {
        conDeuda += 1;
        saldoTotal += saldo;
      } else {
        alDia += 1;
      }
      if (c.latitud != null && c.longitud != null) geo += 1;
      if (c.rubro) rubrosSet.add(c.rubro);
    }

    return {
      total: clientes.length,
      conDeuda,
      alDia,
      saldoTotal,
      geo,
      rubros: rubrosSet.size,
    };
  }, [clientes]);

  const items: StatItem[] = [
    {
      key: 'total',
      label: 'Total clientes',
      count: summary.total,
      punto: 'bg-stone-400 dark:bg-stone-500',
      accentText: 'text-stone-800 dark:text-stone-200',
    },
    {
      key: 'conDeuda',
      label: 'Con deuda',
      count: summary.conDeuda,
      punto: 'bg-rose-500',
      accentText: 'text-rose-700 dark:text-rose-300',
    },
    {
      key: 'alDia',
      label: 'Al día',
      count: summary.alDia,
      punto: 'bg-emerald-500',
      accentText: 'text-emerald-700 dark:text-emerald-300',
    },
    {
      key: 'saldoAdeudado',
      label: 'Saldo adeudado',
      count: summary.conDeuda,
      detail: formatPrecio(summary.saldoTotal),
      punto: 'bg-amber-500',
      accentText: 'text-amber-700 dark:text-amber-300',
    },
    {
      key: 'geo',
      label: 'Geolocalizados',
      count: summary.geo,
      punto: 'bg-blue-500',
      accentText: 'text-blue-700 dark:text-blue-300',
    },
    {
      key: 'rubros',
      label: 'Rubros',
      count: summary.rubros,
      punto: 'bg-orange-500',
      accentText: 'text-orange-700 dark:text-orange-300',
    },
  ];

  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
      {items.map((item) => {
        // Para la card "Saldo adeudado" mostramos el monto como cifra principal
        // y el count de clientes como detalle.
        const showMontoAsMain = item.key === 'saldoAdeudado';
        // «Punto y cifra» (estetica de cash-flow): sin franja, sin degradado y
        // sin animacion de entrada.
        return (
          <div
            key={item.key}
            className="bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-xl px-3.5 pt-2.5 pb-3 shadow-xs"
          >
            <p className="flex items-center gap-1.5 text-[12.5px] text-stone-600 dark:text-stone-300 leading-tight">
              <span className={`inline-block w-1.5 h-1.5 rounded-full flex-shrink-0 ${item.punto}`} aria-hidden="true" />
              <span className="truncate">{item.label}</span>
            </p>
            {showMontoAsMain ? (
              <>
                <p className={`font-titulo text-[19px] tabular-nums leading-tight mt-1 truncate ${item.accentText}`}>
                  {item.detail}
                </p>
                <p className="text-[11.5px] tabular-nums text-stone-500 dark:text-stone-400 mt-0.5 truncate">
                  {item.count} {item.count === 1 ? 'cliente' : 'clientes'}
                </p>
              </>
            ) : (
              <p className={`font-titulo text-[19px] tabular-nums leading-tight mt-1 ${item.accentText}`}>
                {item.count.toLocaleString('es-AR')}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

export default memo(ClienteStats);
