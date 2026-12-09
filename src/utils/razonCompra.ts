/**
 * La razón «F de la factura son S de stock» tal como se tipea en la ficha del producto y en la
 * pantalla «Cómo factura» (#1775, paquete 4). Valida lo mismo que los CHECK de la base
 * (`productos_compra_*`, `producto_equivalencias_razon` y `_etiqueta`): dos enteros de 1 a 9.999,
 * distintos entre sí (iguales es 1:1 y se deja vacío), los dos o ninguno, y el rótulo sólo con razón
 * y de hasta 30 letras. La cuenta del renglón vive en `unidadCompra.ts`; acá sólo el formulario.
 *
 * En «Cómo factura» (#1786) vacío es otra cosa: «sin dato», manda la ficha. Ahí 1 y 1 se puede
 * escribir y es «este proveedor lo factura 1:1», que pisa la ficha (`unoAUnoVale`).
 */
import { leerEntero } from './normalizarNumero'

export const RAZON_COMPRA_MAXIMA = 9999
export const ETIQUETA_COMPRA_MAXIMA = 30

export interface RazonTipeada {
  unidadesFactura: string
  unidadesStock: string
  etiqueta: string
}

export interface RazonLeida {
  unidadesFactura: number | null
  unidadesStock: number | null
  /** null = sin rótulo. */
  etiqueta: string | null
}

export interface ErroresRazon {
  unidadesFactura?: string
  unidadesStock?: string
  etiqueta?: string
}

const MOTIVO_RANGO = `Un entero de 1 a ${RAZON_COMPRA_MAXIMA.toLocaleString('es-AR')}`

/**
 * Los errores de lo tipeado, campo por campo. Vacío = todo bien. `unoAUnoVale` (la equivalencia de
 * un proveedor, #1786): dos iguales son 1:1 y valen, sin rótulo.
 */
export function erroresRazon(t: RazonTipeada, { unoAUnoVale = false }: { unoAUnoVale?: boolean } = {}): ErroresRazon {
  const errores: ErroresRazon = {}
  const f = t.unidadesFactura.trim()
  const s = t.unidadesStock.trim()
  const nf = f === '' ? null : leerEntero(f)
  const ns = s === '' ? null : leerEntero(s)
  if (f !== '' && (nf === null || nf < 1 || nf > RAZON_COMPRA_MAXIMA)) errores.unidadesFactura = MOTIVO_RANGO
  if (s !== '' && (ns === null || ns < 1 || ns > RAZON_COMPRA_MAXIMA)) errores.unidadesStock = MOTIVO_RANGO
  if (f === '' && s !== '' && !errores.unidadesStock) errores.unidadesFactura = 'Falta cuántos de la factura'
  if (s === '' && f !== '' && !errores.unidadesFactura) errores.unidadesStock = 'Falta cuántos de stock'
  const iguales = nf !== null && ns !== null && nf === ns && !errores.unidadesFactura && !errores.unidadesStock
  if (iguales && !unoAUnoVale) {
    errores.unidadesStock = 'Son iguales: es 1 a 1, dejá los dos vacíos'
  }
  const et = t.etiqueta.trim()
  if (et.length > ETIQUETA_COMPRA_MAXIMA) errores.etiqueta = `Hasta ${ETIQUETA_COMPRA_MAXIMA} letras`
  else if (et !== '' && f === '' && s === '') errores.etiqueta = 'El rótulo va con una equivalencia: cargá la razón o borralo'
  else if (et !== '' && iguales && unoAUnoVale) errores.etiqueta = '1 a 1 no lleva rótulo: borralo'
  return errores
}

export function hayErroresRazon(e: ErroresRazon): boolean {
  return !!(e.unidadesFactura || e.unidadesStock || e.etiqueta)
}

/** Lo que se guarda. Sólo vale si `erroresRazon` no dio nada. */
export function leerRazon(t: RazonTipeada): RazonLeida {
  const nf = t.unidadesFactura.trim() === '' ? null : leerEntero(t.unidadesFactura)
  const ns = t.unidadesStock.trim() === '' ? null : leerEntero(t.unidadesStock)
  if (nf === null || ns === null) return { unidadesFactura: null, unidadesStock: null, etiqueta: null }
  const et = t.etiqueta.trim()
  return { unidadesFactura: nf, unidadesStock: ns, etiqueta: et === '' ? null : et }
}

/** La razón guardada, como texto para precargar el campo. */
export function razonATexto(
  f: number | null | undefined,
  s: number | null | undefined,
  etiqueta: string | null | undefined,
): RazonTipeada {
  return {
    unidadesFactura: f != null ? String(f) : '',
    unidadesStock: s != null ? String(s) : '',
    etiqueta: etiqueta ?? '',
  }
}

/** «1 caja = 12 u» para mostrar una razón guardada; «1 a 1» si no hay. */
export function describirRazon(f: number | null, s: number | null, etiqueta: string | null): string {
  if (f == null || s == null) return '1 a 1'
  return `${f} ${etiqueta?.trim() || 'de la factura'} = ${s} de stock`
}

export const SIN_DATO_EQUIVALENCIA = 'Sin dato (la de la ficha)'

/**
 * La razón de una equivalencia del proveedor (#1786): vacía es «sin dato» (manda la ficha del
 * producto), 1 y 1 es «1 a 1» (el proveedor factura de a uno), y si no, la razón.
 */
export function describirRazonEquivalencia(f: number | null, s: number | null, etiqueta: string | null): string {
  if (f == null || s == null) return SIN_DATO_EQUIVALENCIA
  if (f === s) return '1 a 1'
  return describirRazon(f, s, etiqueta)
}
