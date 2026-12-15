/**
 * Encabezado de vista, único.
 *
 * Estructura visual (editorial cálido):
 *
 *   OPERACIONES  ·  MARTES 21 DE ABRIL  ·  649 RESULTADOS
 *
 *   Pedidos del día                         [acciones]
 *   ───
 *
 * Es el primitivo que reemplaza a los cuatro headers de vista copiados
 * (PedidosViewHeader, ClientesViewHeader, ProductosViewHeader,
 * DashboardViewHeader). Acá NO se migra ninguno: eso es WP-19.
 *
 * Contrato que los tests de caracterización de esos cuatro fijan y que este
 * componente respeta:
 *  - el nombre accesible del `<h1>` es "titulo periodo" (el período va en un
 *    `<em>` hermano, separado por un espacio de texto real);
 *  - con `loading`, el ÚLTIMO crumb —y sólo ése— se reemplaza por
 *    "ACTUALIZANDO…" y late con `animate-pulse`;
 *  - sin período no hay `<em>`.
 *
 * El `key={periodo}` del `<em>` es deliberado: fuerza el re-mount cuando el
 * período cambia, que es lo que dispara `animate-[fadeSlideIn_300ms_ease-out]`.
 * Sin él la animación corre una sola vez, al montar.
 */
import React from 'react';
import { cn } from '../../lib/utils';
import CrumbDot from '../ui/CrumbDot';

export interface PageHeaderProps {
  /** Verbo del título, en el `<h1>`. Ej: "Pedidos", "Clientes", "Resumen". */
  titulo: string;
  /** Sufijo en cursiva liviana. Ej: "del día", "con deuda". Opcional. */
  periodo?: string | null;
  /** Items del crumb, en orden. El último es el que tapa `loading`. */
  crumbs: React.ReactNode[];
  /** Slot derecha (típicamente una toolbar). */
  acciones?: React.ReactNode;
  /** Mientras carga, el último crumb dice "ACTUALIZANDO…". */
  loading?: boolean;
  /** Clases extra para el `<header>`. */
  className?: string;
}

const CRUMB_CARGANDO = 'ACTUALIZANDO…';

export default function PageHeader({
  titulo,
  periodo,
  crumbs,
  acciones,
  loading = false,
  className,
}: PageHeaderProps): React.ReactElement {
  // Con `loading`, el último crumb (el conteo / el período) no se sabe todavía.
  // Los de antes —sección y fecha— no dependen de la consulta y se quedan.
  const items: React.ReactNode[] = loading
    ? [...crumbs.slice(0, -1), CRUMB_CARGANDO]
    : crumbs;
  const ultimo = items.length - 1;

  return (
    <header
      className={cn(
        'flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 pb-1',
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        {/* Crumb: rótulo chico en tinta secundaria, en minúscula de oración
            (estetica de cash-flow: nada de mayúsculas espaciadas ni mono). */}
        <p className="text-[12.5px] text-stone-500 dark:text-stone-400 flex items-center flex-wrap">
          {items.map((item, i) => (
            <React.Fragment key={i}>
              {i > 0 && <CrumbDot />}
              <span className={loading && i === ultimo ? 'animate-pulse' : undefined}>
                {item}
              </span>
            </React.Fragment>
          ))}
        </p>

        {/* Título editorial con período en cursiva. El espacio entre el verbo y
            el `<em>` es un nodo de texto real: es lo que hace que el nombre
            accesible del h1 sea "titulo periodo" y no "tituloperiodo". */}
        <h1 className="mt-1 font-titulo text-[30px] text-stone-900 dark:text-white leading-[1.1]">
          <span>{titulo}</span>
          {periodo && (
            <>
              {' '}
              <em
                key={periodo}
                className="not-italic font-normal text-stone-500 dark:text-stone-400 inline-block animate-[fadeSlideIn_300ms_ease-out]"
              >
                {periodo}
              </em>
            </>
          )}
        </h1>
      </div>

      {acciones && (
        <div className="flex-shrink-0 sm:max-w-[62%]">
          {acciones}
        </div>
      )}
    </header>
  );
}
