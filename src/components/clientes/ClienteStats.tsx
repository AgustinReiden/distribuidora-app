/**
 * Componente de estadísticas/resumen de clientes
 *
 * Cálculos in-memory sobre el array completo de clientes (no paginado), que
 * ya está cargado en RAM. Diseño editorial cálido — gemelo a PedidoStats.
 */
import React, { memo, useMemo } from 'react';
import { Users, AlertTriangle, Check, DollarSign, MapPin, Tag, type LucideIcon } from 'lucide-react';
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
  /** Ícono chico del rótulo, en el tono (decisión del dueño, dic-2026: el ícono en vez del punto). */
  icon: LucideIcon;
  tonoIcono: string;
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
      icon: Users,
      count: summary.total,
      tonoIcono: 'text-stone-500 dark:text-stone-400',
      accentText: 'text-stone-800 dark:text-stone-200',
    },
    {
      key: 'conDeuda',
      label: 'Con deuda',
      icon: AlertTriangle,
      count: summary.conDeuda,
      tonoIcono: 'text-rose-600 dark:text-rose-400',
      accentText: 'text-rose-700 dark:text-rose-300',
    },
    {
      key: 'alDia',
      label: 'Al día',
      icon: Check,
      count: summary.alDia,
      tonoIcono: 'text-emerald-600 dark:text-emerald-400',
      accentText: 'text-emerald-700 dark:text-emerald-300',
    },
    {
      key: 'saldoAdeudado',
      label: 'Saldo adeudado',
      icon: DollarSign,
      count: summary.conDeuda,
      detail: formatPrecio(summary.saldoTotal),
      tonoIcono: 'text-amber-600 dark:text-amber-400',
      accentText: 'text-amber-700 dark:text-amber-300',
    },
    {
      key: 'geo',
      label: 'Geolocalizados',
      icon: MapPin,
      count: summary.geo,
      tonoIcono: 'text-blue-600 dark:text-blue-400',
      accentText: 'text-blue-700 dark:text-blue-300',
    },
    {
      key: 'rubros',
      label: 'Rubros',
      icon: Tag,
      count: summary.rubros,
      tonoIcono: 'text-orange-600 dark:text-orange-400',
      accentText: 'text-orange-700 dark:text-orange-300',
    },
  ];

  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
      {items.map((item) => {
        // Para la card "Saldo adeudado" mostramos el monto como cifra principal
        // y el count de clientes como detalle.
        const showMontoAsMain = item.key === 'saldoAdeudado';
        const Icono = item.icon;
        // «Ícono y cifra» (estetica de cash-flow): sin franja, sin degradado y
        // sin animacion de entrada.
        return (
          <div
            key={item.key}
            className="bg-white dark:bg-gray-800 border border-stone-200 dark:border-gray-700 rounded-xl px-3.5 pt-2.5 pb-3 shadow-xs"
          >
            <p className="flex items-center gap-1.5 text-[12.5px] text-stone-600 dark:text-stone-300 leading-tight">
              <Icono className={`w-3.5 h-3.5 flex-shrink-0 ${item.tonoIcono}`} aria-hidden="true" />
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
