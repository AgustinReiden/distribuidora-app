/**
 * La plata de un conteo de stock, en una línea: lo que falta y lo que sobra, los dos siempre a la vista
 * (decisión del dueño del 29/12), y cuántos productos no tienen costo para valuarlos.
 */
import { formatPrecio } from './formatters'

export function plataDelConteo({ faltante, sobrante, sin_costo }: { faltante: number; sobrante: number; sin_costo: number }): string {
  return [
    `Faltan ${formatPrecio(faltante)}`,
    `sobran ${formatPrecio(sobrante)}`,
    sin_costo > 0 && `${sin_costo} ${sin_costo === 1 ? 'producto sin costo' : 'productos sin costo'}`,
  ].filter(Boolean).join(' · ')
}
