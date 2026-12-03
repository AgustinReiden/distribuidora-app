/**
 * El filtro «Venta a empleados: Incluirla / Sacarla» de los reportes de venta por vendedor (#1727).
 * Por defecto, Incluirla (decisión del dueño). La regla vive en `utils/ventaEmpleados`.
 */
import React from 'react';
import {
  AYUDA_FILTRO_EMPLEADOS,
  FILTROS_EMPLEADOS,
  filtroEmpleadosDe,
  type FiltroEmpleados,
} from '../../../utils/ventaEmpleados';

export interface SelectorEmpleadosProps {
  id: string;
  value: FiltroEmpleados;
  onChange: (value: FiltroEmpleados) => void;
  className?: string;
}

export function SelectorEmpleados({ id, value, onChange, className = '' }: SelectorEmpleadosProps): React.ReactElement {
  return (
    <div className={className}>
      <label htmlFor={id} className="block text-xs font-medium mb-1 text-gray-600 dark:text-gray-400">
        Venta a empleados
      </label>
      <select
        id={id}
        value={value}
        title={AYUDA_FILTRO_EMPLEADOS}
        onChange={(e) => onChange(filtroEmpleadosDe(e.target.value))}
        className="px-3 py-2 border dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-sm text-gray-900 dark:text-white focus:ring-2 focus:ring-blue-500"
      >
        {FILTROS_EMPLEADOS.map((f) => (
          <option key={f.id} value={f.id}>{f.label}</option>
        ))}
      </select>
    </div>
  );
}
