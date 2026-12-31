/** Las piezas de la pantalla del chofer: botones grandes para el pulgar, avisos y renglones. */
import type { ButtonHTMLAttributes, ReactElement, ReactNode } from 'react'
import type { Linea } from '../../utils/paradaReparto'
import { claseBoton, type TipoDeBoton } from './claseBoton'

interface BotonProps extends ButtonHTMLAttributes<HTMLButtonElement> { tipo?: TipoDeBoton; detalle?: ReactNode; apretado?: boolean }
/** Un botón del pie. `detalle`: el segundo renglón, más chico. */
export function Boton({ tipo = 'comun', detalle, apretado, children, className = '', ...resto }: BotonProps): ReactElement {
  const marcado = apretado ? '!border-brand-600 !bg-brand-600 !text-white' : ''
  return (
    <button type="button" aria-pressed={apretado} className={claseBoton(tipo, `${marcado} ${className}`)} {...resto}>
      {children}
      {detalle != null && <span className="block text-[14.5px] font-medium">{' '}{detalle}</span>}
    </button>
  )
}
export const EnDos = ({ children }: { children: ReactNode }): ReactElement => <div className="grid grid-cols-2 gap-2">{children}</div>

const TONOS = {
  amarilla: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  celeste: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200',
  verde: 'bg-green-100 text-green-900 dark:bg-green-950 dark:text-green-200',
  roja: 'bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200',
} as const
export type Tono = keyof typeof TONOS
export function Nota({ tono = 'amarilla', children, avisa = false }: { tono?: Tono; children: ReactNode; avisa?: boolean }): ReactElement {
  return <div role={avisa ? 'alert' : undefined} className={`my-2.5 rounded-xl px-3 py-2.5 text-[15.5px] leading-snug ${TONOS[tono]}`}>{children}</div>
}

export const Titulo = ({ children, enfocar }: { children: ReactNode; enfocar?: (e: HTMLElement | null) => void }): ReactElement =>
  <h2 ref={enfocar} tabIndex={-1} className="text-[25px] font-bold leading-tight text-stone-900 ![box-shadow:none] dark:text-stone-50">{children}</h2>
export const Bajada = ({ children, chica = false }: { children: ReactNode; chica?: boolean }): ReactElement =>
  <p className={`mt-1 ${chica ? 'text-[15px] text-stone-600 dark:text-stone-300' : 'text-[17px]'}`}>{children}</p>

/** Cantidad grande y producto. */
export function Renglones({ items, nombre }: { items: ReadonlyArray<{ clave: string | number; cantidad: ReactNode; que: ReactNode }>; nombre?: string }): ReactElement {
  return (
    <ul aria-label={nombre} className="mt-1.5">
      {items.map(x => (
        <li key={x.clave} className="flex items-baseline gap-3 border-t border-stone-200 py-2 text-[17px] dark:border-stone-700">
          <b className="min-w-[34px] text-right text-[22px]">{x.cantidad}</b><span>{' '}{x.que}</span>
        </li>
      ))}
    </ul>
  )
}
export function Total({ rotulo, children }: { rotulo: ReactNode; children?: ReactNode }): ReactElement {
  return (
    <div className="mt-0.5 flex items-baseline justify-between gap-3 border-t-2 border-stone-900 pt-2.5 text-[17px] font-semibold dark:border-stone-200">
      <span>{rotulo}</span>{children != null && <b className="text-[27px] leading-tight">{' '}{children}</b>}
    </div>
  )
}
/** «Vas a anotar» y cómo quedó una parada. */
export function Lineas({ lineas }: { lineas: readonly Linea[] }): ReactElement {
  return (
    <ul className="mt-3">
      {lineas.map((l, i) => (
        <li key={`${i}-${l.titulo}`} className="border-t border-stone-200 py-3 text-[17px] dark:border-stone-700">
          {l.titulo}{' '}
          <b className={`block text-[22px] leading-tight ${l.tono === 'mal' ? 'text-red-700 dark:text-red-300' : l.tono === 'aviso' ? 'text-amber-800 dark:text-amber-300' : ''}`}>{l.dato}</b>
        </li>
      ))}
    </ul>
  )
}
