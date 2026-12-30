/**
 * Con qué fecha puede cargar un cobro cada uno. Es el espejo de `_fecha_cobro_fuera_de_rango` en el server, que
 * rige los seis caminos que cobran (decisión del dueño, 29/12):
 *   · el admin, cualquiera que no sea futura;
 *   · el encargado, de hoy hasta `politicas_comerciales.dias_atras_cobro_encargado` días atrás (3 por defecto);
 *   · el chofer y el preventista, sólo hoy.
 * Que la caja de ese día esté cerrada es otra regla (`useCajaDelCobro`).
 */
import { errorDeFechaDePago } from './fechaPago'
import { fechaLocalISO, formatDate, sumarDiasAFechaISO } from './formatters'

/** Mismo rango que el CHECK de la columna y la RPC del admin. */
export const DIAS_ATRAS_COBRO_MAXIMO = 30
export const DIAS_ATRAS_COBRO_POR_DEFECTO = 3

/** Por qué ese número de días no se puede guardar, o `null`. */
export function errorDeDiasAtrasCobro(dias: number | null): string | null {
  if (dias === null || !Number.isFinite(dias)) return 'Escribí cuántos días'
  if (!Number.isInteger(dias)) return 'Va en días enteros'
  if (dias < 0) return 'El mínimo es 0: sólo hoy'
  return dias > DIAS_ATRAS_COBRO_MAXIMO ? `El máximo es ${DIAS_ATRAS_COBRO_MAXIMO}` : null
}

export interface ReglaFechaCobro {
  esAdmin: boolean
  esEncargado: boolean
  /** El número de la sucursal. Sin él, el encargado cobra sólo con hoy. */
  diasAtras?: number | null
  hoy?: string
}

/** Cuántos días atrás; `null` = sin tope. */
function diasDe({ esAdmin, esEncargado, diasAtras }: ReglaFechaCobro): number | null {
  if (esAdmin) return null
  return esEncargado && diasAtras ? diasAtras : 0
}

/** ¿Puede elegir la fecha, o cobra siempre con hoy? */
export function eligeFechaCobro(regla: ReglaFechaCobro): boolean {
  return diasDe(regla) !== 0
}

/** Los límites del calendario. Sin `min`, no hay tope. */
export function rangoFechaCobro(regla: ReglaFechaCobro): { min?: string; max: string } {
  const max = regla.hoy ?? fechaLocalISO()
  const dias = diasDe(regla)
  return dias === null ? { max } : { min: sumarDiasAFechaISO(max, -dias), max }
}

/** Por qué esa fecha no entra, o `null`. Una vacía no se juzga. */
export function errorDeFechaCobro({ fecha, ...regla }: ReglaFechaCobro & { fecha: string }): string | null {
  const { min, max } = rangoFechaCobro(regla)
  const futura = errorDeFechaDePago(fecha, max)
  if (futura || !fecha || !min || fecha >= min) return futura
  const dias = diasDe(regla)
  return dias
    ? `Podés cargar cobros de hasta ${dias} ${dias === 1 ? 'día' : 'días'} atrás (desde el ${formatDate(min)}). Uno de antes lo carga un admin.`
    : 'Sólo podés cobrar con la fecha de hoy. Un cobro de antes lo carga un admin.'
}
