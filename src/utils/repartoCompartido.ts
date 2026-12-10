/**
 * Reparto entre sucursales de un gasto compartido o del sueldo de un empleado «de las dos»
 * (decisión del dueño, 10/12): el % se FIJA al cargar y se guarda; nunca se recalcula con las
 * ventas. Por defecto, partes iguales; quien carga lo puede cambiar. Espejo de las reglas del
 * server: cada % de 0 a 100 con hasta 2 decimales y la suma exactamente 100.
 */

import { leerDecimalSinMiles } from './normalizarNumero'
import { numeroEditable } from './calculations'

export interface ParteReparto {
  sucursal_id: number
  porcentaje: number
}

/** Lo que tipea el usuario: `null` es un % que no se entiende (o vacío). */
export interface ParteRepartoTipeada {
  sucursal_id: number
  porcentaje: number | null
}

export interface ParteMonto {
  sucursal_id: number
  monto: number
}

/**
 * Partes iguales con 2 decimales. El resto del centavo de % va a la sucursal de MENOR id:
 * 3 sucursales → 33,34 / 33,33 / 33,33; 2 → 50 / 50. Salen ordenadas por id.
 */
export function repartoPorDefecto(sucursalIds: number[]): ParteReparto[] {
  const ids = [...new Set(sucursalIds)].sort((a, b) => a - b)
  if (ids.length === 0) return []
  const base = Math.floor(10000 / ids.length) // centésimas de %
  const resto = 10000 - base * ids.length
  return ids.map((sucursal_id, i) => ({
    sucursal_id,
    porcentaje: (i === 0 ? base + resto : base) / 100,
  }))
}

const EPS = 1e-7

/** Los centésimos de % de un número, o null si tiene más de 2 decimales. */
function enCentesimas(p: number): number | null {
  const c = p * 100
  const r = Math.round(c)
  return Math.abs(c - r) > EPS ? null : r
}

const fmt = (n: number): string => String(Math.round(n * 100) / 100).replace('.', ',')

/**
 * Por qué el reparto no sirve (en castellano), o null si sirve: algún % que no se entiende, fuera
 * de 0 a 100, con más de 2 decimales, o una suma distinta de 100 (dice cuánto suma).
 */
export function errorDeReparto(partes: ParteRepartoTipeada[]): string | null {
  if (partes.length === 0) return 'Falta el reparto entre sucursales'
  if (partes.some(p => p.porcentaje === null || !Number.isFinite(p.porcentaje))) {
    return 'Hay un porcentaje que no se entiende: escribilo como número, con coma para los decimales'
  }
  const valores = partes.map(p => p.porcentaje as number)
  if (valores.some(v => v < 0 || v > 100)) return 'Cada porcentaje va de 0 a 100'
  let suma = 0
  for (const v of valores) {
    const c = enCentesimas(v)
    if (c === null) return 'Los porcentajes llevan hasta 2 decimales'
    suma += c
  }
  if (suma !== 10000) return `Los porcentajes suman ${fmt(suma / 100)} y tienen que sumar 100`
  return null
}

/**
 * Cuánto le toca a cada sucursal de un monto. Cada parte es `round(monto × % / 100, 2)` y el
 * centavo que sobre o falte va a la sucursal de MENOR id entre las de % > 0 (regla del server:
 * la suma de las partes es siempre el monto al centavo). Salen ordenadas por id.
 */
export function partesDeMonto(monto: number, partes: ParteReparto[]): ParteMonto[] {
  const ordenadas = [...partes].sort((a, b) => a.sucursal_id - b.sucursal_id)
  const signo = monto < 0 ? -1 : 1
  const total = Math.round(Math.abs(monto) * 100) // centavos
  const cents = ordenadas.map(p => Math.round((total * p.porcentaje) / 100 + 1e-9))
  const diferencia = total - cents.reduce((s, c) => s + c, 0)
  if (diferencia !== 0) {
    const i = ordenadas.findIndex(p => p.porcentaje > 0)
    if (i >= 0) cents[i] += diferencia
  }
  return ordenadas.map((p, i) => ({ sucursal_id: p.sucursal_id, monto: (signo * cents[i]) / 100 + 0 }))
}

/**
 * Lo que tipeó el usuario → partes para `errorDeReparto`. Lee con `leerDecimalSinMiles`, el mismo
 * lector que decide el rojo de `CampoNumero sinMiles` (un solo lector por campo).
 */
export function partesTipeadas(
  sucursalIds: number[],
  textos: Record<number, string>,
): ParteRepartoTipeada[] {
  return [...sucursalIds]
    .sort((a, b) => a - b)
    .map(sucursal_id => ({ sucursal_id, porcentaje: leerDecimalSinMiles(textos[sucursal_id] ?? '') }))
}

/**
 * El reparto con que abre el formulario: el guardado si cubre exactamente a estas sucursales, y si
 * no (alta, o la lista de sucursales cambió), partes iguales. Va como texto para `CampoNumero`.
 */
export function textosDeReparto(
  sucursalIds: number[],
  guardado: ParteReparto[] | null | undefined,
): Record<number, string> {
  const ids = [...new Set(sucursalIds)]
  const coincide = !!guardado
    && guardado.length === ids.length
    && ids.every(id => guardado.some(g => g.sucursal_id === id))
  const partes = coincide ? guardado : repartoPorDefecto(ids)
  return Object.fromEntries(partes.map(p => [p.sucursal_id, numeroEditable(p.porcentaje)]))
}
