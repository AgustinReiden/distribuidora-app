/**
 * Desde qué día una sucursal cierra sus cajas (`politicas_comerciales.cierra_cajas_desde`): lo de antes
 * queda «Sin controlar» y no se pide; lo de después, sin cerrar, se avisa en el tablero y en Rendiciones.
 */
import { fechaHaceDias, formatDate } from './formatters'

/** Lo que da `cajas_sin_cerrar()` de la sucursal activa, sólo a admin y encargado. */
export interface CajasSinCerrar {
  sucursal: string
  /** Sin fecha la sucursal todavía no cierra: no hay aviso. */
  cierraDesde: string | null
  cantidad: number
  masVieja: string | null
  ultimaCerrada: string | null
}

const dia = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v.slice(0, 10) : null)

/** La fila de la RPC; `null` si no dio ninguna (no es de la oficina, o una base sin la función). */
export function leerCajasSinCerrar(data: unknown): CajasSinCerrar | null {
  const fila = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null | undefined
  if (!fila) return null
  return {
    sucursal: String(fila.sucursal ?? ''),
    cierraDesde: dia(fila.cierra_desde),
    cantidad: Number(fila.cantidad ?? 0) || 0,
    masVieja: dia(fila.mas_vieja),
    ultimaCerrada: dia(fila.ultima_cerrada),
  }
}

/** «Tucumán: 4 cajas sin cerrar desde el 04/01/2027 · última cerrada: nunca». `null`: nada que avisar. */
export function textoCajasSinCerrar(c: CajasSinCerrar | null | undefined): string | null {
  if (!c || !c.cierraDesde || !c.masVieja || c.cantidad <= 0) return null
  return `${c.sucursal}: ${c.cantidad} ${c.cantidad === 1 ? 'caja' : 'cajas'} sin cerrar desde el ${formatDate(c.masVieja)}`
    + ` · última cerrada: ${c.ultimaCerrada ? formatDate(c.ultimaCerrada) : 'nunca'}`
}

/**
 * Los filtros de Rendiciones con los que «Verlas» muestra las del aviso, ni una más: el mismo rango que
 * cuenta el server (`_cajas_sin_cerrar`: desde la fecha de arranque hasta hoy − 3, día argentino).
 */
export function filtrosDeCajasSinCerrar(cierraDesde: string) {
  return { fechaDesde: cierraDesde, fechaHasta: fechaHaceDias(3), transportistaFiltro: '', estadoFiltro: 'sin_cerrar' as const }
}

/**
 * Una caja pendiente de antes de que la sucursal empezara a cerrar: no se pide ni se cuenta. Una con
 * diferencia no entra: se sigue viendo hasta que se resuelva.
 */
export function quedaSinControlar(caja: { estado: string; fecha: string }, cierraDesde: string | null | undefined): boolean {
  return !!cierraDesde && caja.estado === 'pendiente' && caja.fecha < cierraDesde
}

/** Lo que cuenta el aviso: las pendientes que sí se piden y las que están en disconformidad. */
export function quedaSinCerrar(caja: { estado: string; fecha: string }, cierraDesde: string | null | undefined): boolean {
  return caja.estado === 'disconformidad' || (caja.estado === 'pendiente' && !quedaSinControlar(caja, cierraDesde))
}
