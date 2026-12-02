/**
 * El filtro «Lo pagado con adelanto de sueldo» de los reportes de venta por vendedor (#1727).
 * Por defecto se incluye (decisión del dueño 28/11); la regla vive en `utils/ventaSinAdelantos`.
 */
import React from 'react';
import {
  AYUDA_FILTRO_ADELANTOS,
  FILTROS_ADELANTOS,
  filtroAdelantosDe,
  type FiltroAdelantos,
} from '../../../utils/ventaSinAdelantos';

export interface SelectorAdelantosProps {
  id: string;
  value: FiltroAdelantos;
  onChange: (value: FiltroAdelantos) => void;
  className?: string;
}

export function SelectorAdelantos({ id, value, onChange, className = '' }: SelectorAdelantosProps): React.ReactElement {
  return (
    <div className={className}>
      <label htmlFor={id} className="block text-xs font-medium mb-1 text-gray-600 dark:text-gray-400">
        Lo pagado con adelanto de sueldo
      </label>
      <select
        id={id}
        value={value}
        title={AYUDA_FILTRO_ADELANTOS}
        onChange={(e) => onChange(filtroAdelantosDe(e.target.value))}
        className="px-3 py-2 border dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-sm text-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500"
      >
        {FILTROS_ADELANTOS.map((f) => (
          <option key={f.id} value={f.id}>{f.label}</option>
        ))}
      </select>
    </div>
  );
}
