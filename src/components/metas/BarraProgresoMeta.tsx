import { memo } from 'react';
import { formatPrecio } from '../../utils/formatters';
import type { AvanceMeta } from '../../hooks/queries';
import { etiquetaMeta } from '../../utils/copiaMetas';

export interface BarraProgresoMetaProps {
  meta: AvanceMeta;
  /** Compacta la fila (para las tablas del admin). */
  densa?: boolean;
}

/** Formatea un valor según la unidad de la meta. */
function formatValorMeta(valor: number, unidad: string): string {
  if (unidad === '$') return formatPrecio(valor);
  const n = Math.round(valor * 100) / 100;
  return unidad === 'u' ? `${n} u` : `${n}`;
}

const COLOR_BARRA: Record<string, string> = {
  cumplida: 'bg-green-600',
  adelantado: 'bg-blue-600',
  en_curso: 'bg-amber-500',
  en_riesgo: 'bg-rose-500',
};

const COLOR_TEXTO: Record<string, string> = {
  cumplida: 'text-green-700 dark:text-green-400',
  adelantado: 'text-blue-700 dark:text-blue-400',
  en_curso: 'text-amber-700 dark:text-amber-400',
  en_riesgo: 'text-rose-700 dark:text-rose-400',
};

const LABEL_ESTADO: Record<string, string> = {
  cumplida: 'Cumplida',
  adelantado: 'Adelantado',
  // "En progreso" y no "Atrasado": arrancando el período el prorrateo es ruido.
  // El RPC ya sólo marca en_riesgo pasado el 25% del período (mig 164).
  en_curso: 'En progreso',
  en_riesgo: 'Atrasado',
};

/** "01/08 al 15/08" para los períodos que no son un mes completo. */
function rangoCorto(desde?: string, hasta?: string): string | null {
  if (!desde || !hasta) return null;
  const dm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
  return `${dm(desde)} al ${dm(hasta)}`;
}

/**
 * Barra de avance de un objetivo, con el marcador del ritmo esperado.
 *
 * La marca gris es `objetivo_prorrateado`: lo que habría que llevar a esta
 * altura del mes. Sin ella un 40% al día 10 y un 40% al día 28 se ven igual, y
 * son cosas opuestas. El valor lo calcula el RPC, no este componente: si lo
 * recalculara acá, el semáforo del preventista y el del gerente podrían
 * discrepar por un redondeo.
 */
const BarraProgresoMeta = memo(function BarraProgresoMeta({ meta, densa = false }: BarraProgresoMetaProps) {
  // Un mes que todavía no arrancó (el siguiente, preparado antes): el RPC lo da como «adelantado»
  // —0 de logrado contra 0 de ritmo—, que se lee como que va bien.
  const sinEmpezar = meta.dias_transcurridos === 0;
  const colorTexto = sinEmpezar ? 'text-gray-600 dark:text-gray-400' : COLOR_TEXTO[meta.estado];
  const pctBarra = Math.min(100, Math.max(0, meta.pct));
  const pctRitmo = meta.objetivo > 0
    ? Math.min(100, Math.max(0, (meta.objetivo_prorrateado / meta.objetivo) * 100))
    : 0;

  return (
    <div className={densa ? 'py-1' : 'py-2'}>
      <div className="flex items-baseline justify-between gap-2 mb-1">
        <span
          className={`font-medium truncate dark:text-white ${densa ? 'text-sm' : ''}`}
          // Con varios productos la etiqueta dice "N productos"; el detalle va
          // en el tooltip, porque la lista entera no entra en una barra.
          title={meta.alcance.productos?.length
            ? meta.alcance.productos.map(p => p.nombre).join('\n')
            : undefined}
        >
          {etiquetaMeta(meta.tipo_meta, meta.alcance.nombre)}
          {/* Sólo cuando NO es el mes completo: si no, es ruido en todas las filas. */}
          {meta.periodo_personalizado && (
            <span className="ml-1.5 text-xs font-normal px-1.5 py-0.5 rounded-full bg-violet-100 dark:bg-violet-900/40 text-violet-700 dark:text-violet-300">
              {rangoCorto(meta.desde, meta.hasta)}
            </span>
          )}
        </span>
        <span className={`shrink-0 text-sm font-semibold tabular-nums ${colorTexto}`}>
          {Math.round(meta.pct)}%
        </span>
      </div>

      <div className="relative h-2.5 rounded-full bg-gray-200 dark:bg-gray-700 overflow-hidden">
        <div
          className={`h-full rounded-full transition-all ${COLOR_BARRA[meta.estado]}`}
          style={{ width: `${pctBarra}%` }}
        />
        {/* Ritmo esperado a esta altura del mes. */}
        {pctRitmo > 0 && pctRitmo < 100 && (
          <div
            className="absolute top-0 h-full w-0.5 bg-gray-500 dark:bg-gray-300"
            style={{ left: `${pctRitmo}%` }}
            title="Ritmo esperado a esta altura del mes"
          />
        )}
      </div>

      <div className="flex items-baseline justify-between gap-2 mt-1 text-xs text-gray-600 dark:text-gray-400">
        <span className="tabular-nums">
          {formatValorMeta(meta.logrado, meta.unidad)} de {formatValorMeta(meta.objetivo, meta.unidad)}
        </span>
        <span className={colorTexto}>{sinEmpezar ? 'Todavía no empezó' : LABEL_ESTADO[meta.estado]}</span>
      </div>
    </div>
  );
});

export default BarraProgresoMeta;
