/**
 * El precio con que se vendió un renglón no cambia solo al editar el pedido.
 *
 * Editar volvía a cotizar todo con la lista de HOY. Eso mezclaba lo que cambió por el PASO DEL TIEMPO (la
 * lista subió o bajó desde la venta), que nadie pidió, con lo que cambia por la EDICIÓN (sumar o sacar
 * unidades hace ganar o perder el precio por cantidad), que sí corresponde.
 *
 * Son dos piezas:
 *   1. `oraculoDeLaVenta`: cuánto vale una unidad suelta de lo que ya estaba. Contesta el precio de la venta,
 *      salvo que la edición le haya cambiado el precio por cantidad. De acá salen el renglón, el armado de los
 *      combos (que le preguntan lo mismo a su `OraculoPrecios`) y la sugerencia: una sola respuesta para todos.
 *   2. `cambiosDePrecio`: compara lo vendido con lo que se va a guardar. Todo renglón que cambia lo dice, sea
 *      cual sea el motivo: mira el resultado, no cómo se calculó, y es la red de la primera.
 *
 * Decisión del dueño (23/12/2026): «el problema no es la regla, el problema es el cambio silencioso». Pasar
 * todo a los precios de hoy es un botón.
 */
import type { OraculoPrecios } from './combos'
import { resolverPreciosMayorista, type PricingMap } from './precioMayorista'

/** Dos precios a menos de esto son el mismo (se guardan con dos decimales). */
const MISMO_PRECIO = 0.005
const esOtroPrecio = (a: number, b: number): boolean => Math.abs(a - b) > MISMO_PRECIO

/** Una línea de venta tal como está guardada. */
export interface LineaVendida {
  productoId: string
  cantidad: number
  /** El precio unitario con que se guardó, con sus descuentos. */
  precio: number
  comboId: string | null
  /** Lo que la unidad costaba sin el combo. NULL si no va en uno. */
  precioSinCombo: number | null
  /** La lista del día de la venta. NULL en lo anterior a que se guardara, o si el precio lo puso una persona. */
  lista: number | null
}

/** La lista del día de la venta de cada producto que el pedido ya tenía. */
export function listaDeLaVenta(vendidas: readonly LineaVendida[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const l of vendidas) if (l.lista !== null && l.lista > 0) m.set(l.productoId, l.lista)
  return m
}

type Cantidades = ReadonlyMap<string, number>

const sumar = (m: Map<string, number>, pid: string, q: number) => m.set(pid, (m.get(pid) ?? 0) + q)
const de = (m: Cantidades, pid: string) => m.get(pid) ?? 0

function menos(m: Cantidades, excluidas: Cantidades): Map<string, number> {
  return new Map([...m].map(([pid, q]) => [pid, q - de(excluidas, pid)]))
}

/** Un precio de lista más alto que cualquiera: así ninguna escala se descarta por no convenir. */
const SIN_TOPE = 1e12

/**
 * Qué precio por cantidad le toca hoy a cada producto con estas unidades, sin mirar su lista. Compararlo
 * entre lo vendido y lo que hay ahora dice si la edición le hizo ganar o perder la escala: el precio final no
 * lo dice, porque una escala de hoy que quedó por encima de la lista de la venta no se nota en él.
 */
function escalaPorCantidad(cantidades: Cantidades, conPromo: ReadonlySet<string>, pricingMap?: PricingMap | null): Map<string, number> {
  const m = new Map<string, number>()
  if (!pricingMap || pricingMap.size === 0) return m
  const items = [...cantidades]
    .filter(([pid, q]) => q > 0 && !conPromo.has(pid))
    .map(([productoId, cantidad]) => ({ productoId, cantidad, precioUnitario: SIN_TOPE }))
  for (const [pid, r] of resolverPreciosMayorista(items, pricingMap)) if (r.esMayorista) m.set(pid, r.precioResuelto)
  return m
}

/**
 * ¿La edición achicó alguna condición mayorista del producto? Es la condición con que el server deja de
 * aceptar el precio guardado por debajo de la lista (`precio_fuera_de_politica`): menos unidades, menos
 * productos distintos, o un producto con mínimo propio que bajó y ya no lo cumple.
 */
function achicoAlgunGrupo(pid: string, antes: Cantidades, ahora: Cantidades, pricingMap?: PricingMap | null): boolean {
  return (pricingMap?.get(pid) ?? []).some(grupo => {
    const ids = grupo.productoIds.map(String)
    const total = (m: Cantidades) => ids.reduce((s, id) => s + de(m, id), 0)
    const distintos = (m: Cantidades) => ids.filter(id => de(m, id) > 0).length
    if (total(ahora) < total(antes) || distintos(ahora) < distintos(antes)) return true
    return grupo.escalas.some(escala => [...escala.minimosPorProducto].some(([id, regla]) => {
      const q = de(ahora, String(id))
      return regla.cantidad > 0 && q < regla.cantidad && q < de(antes, String(id))
    }))
  })
}

export type MotivoCambioPrecio =
  /** Ganó o perdió el precio por cantidad. */
  | 'cantidad'
  /** Ahora entra en una promo de regalo, que no se suma al precio por cantidad. */
  | 'promo'
  /** Quien no es admin sumó unidades y hoy está más caro: el server no acepta el precio viejo. */
  | 'unidades_de_mas'
  /** Quien no es admin sacó productos de una condición mayorista y hoy está más caro. */
  | 'grupo_achicado'
  | 'a_mano'
  | 'entra_en_combo'
  | 'sale_del_combo'
  /** Sigue en su combo y al combo le cambió el reparto. */
  | 'combo'
  /** El botón «Actualizar a precios de hoy». */
  | 'hoy'

export interface EntradaOraculoDeLaVenta {
  vendidas: readonly LineaVendida[]
  /** Productos con el precio puesto a mano, antes o ahora: no se tocan. */
  aMano: ReadonlySet<string>
  /** Unidades de compra por producto que hay ahora en el pedido. */
  ahora: Cantidades
  /** Combos cuyas unidades cuentan para las escalas. Los demás las sacan de la cuenta. */
  combosAcumulables: ReadonlySet<string>
  /** Productos que reclamó una promo de regalo: no toman escala. */
  promoAntes: ReadonlySet<string>
  promoAhora: ReadonlySet<string>
  pricingMap?: PricingMap | null
  /** Lo que da cotizar el pedido con la lista de la venta (la de hoy para lo nuevo). */
  cotizado: OraculoPrecios
  /**
   * Lo que da cotizarlo con la lista de hoy, si quien edita no elige el precio: el server le pone un piso y un
   * techo (`precio_fuera_de_politica`). NULL para el admin.
   */
  limites: OraculoPrecios | null
}

export interface OraculoDeLaVenta extends OraculoPrecios {
  /** Por qué la unidad suelta no vale lo de la venta. NULL si vale lo mismo. */
  motivo(productoId: string, excluidas: Cantidades): MotivoCambioPrecio | null
}

/** Lo que se guardó de un producto el día de la venta. */
interface FotoPrecio {
  /** Lo que valía la unidad suelta, con su escala y sus descuentos. Falta si estaba todo en combos sin escala. */
  suelta?: number
  /** Lo que valía sin escala, en un combo que no las suma. */
  sinEscala?: number
  guardadas: { precio: number; cantidad: number }[]
}

interface Decision {
  suelta: number
  sinEscala: number
  motivo: MotivoCambioPrecio | null
}

const SIN_EXCLUIR: Cantidades = new Map()

export function oraculoDeLaVenta(e: EntradaOraculoDeLaVenta): OraculoDeLaVenta {
  const fotos = new Map<string, FotoPrecio>()
  const antes = new Map<string, number>()
  for (const l of e.vendidas) {
    const sinEscalas = l.comboId !== null && !e.combosAcumulables.has(l.comboId)
    if (!sinEscalas) sumar(antes, l.productoId, l.cantidad)
    const precio = l.comboId === null ? l.precio : l.precioSinCombo
    // Sin precio de venta (un renglón en 0) no hay nada que conservar.
    if (e.aMano.has(l.productoId) || precio === null || !(precio > 0)) continue
    const foto = fotos.get(l.productoId) ?? { guardadas: [] }
    if (sinEscalas) foto.sinEscala ??= precio
    else foto.suelta ??= precio
    foto.guardadas.push({ precio, cantidad: l.cantidad })
    fotos.set(l.productoId, foto)
  }
  const escalaAntes = escalaPorCantidad(antes, e.promoAntes, e.pricingMap)

  /** Los precios de la venta, movidos sólo por lo que la edición le hizo al precio por cantidad. */
  const deLaVenta = (pid: string, f: FotoPrecio, excluidas: Cantidades, escala: Cantidades): Decision => {
    const tenia = escalaAntes.get(pid) ?? Infinity
    const tiene = escala.get(pid) ?? Infinity
    // La unidad vendida sin escala ya dice cuánto valía sin ella; si no, la lista de ese día.
    const sinEscala = Math.max(
      f.suelta ?? 0,
      f.sinEscala ?? (tenia === Infinity ? 0 : e.cotizado.precioSinEscala(pid)),
    )
    const cotizada = tiene === Infinity ? sinEscala : Math.min(sinEscala, e.cotizado.precioLibre(pid, excluidas))
    if (f.suelta === undefined) return { suelta: cotizada, sinEscala, motivo: null }
    // Perder el precio por cantidad no abarata y ganarlo no encarece, aunque las escalas de hoy ya no sean las
    // de la venta.
    const suelta = tiene > tenia ? Math.max(f.suelta, cotizada)
      : tiene < tenia ? Math.min(f.suelta, cotizada)
      : f.suelta
    const motivo = e.promoAhora.has(pid) && !e.promoAntes.has(pid) ? 'promo' : 'cantidad'
    return { suelta, sinEscala, motivo: esOtroPrecio(suelta, f.suelta) ? motivo : null }
  }

  /**
   * Lo mismo con el piso y el techo del server: el precio guardado vale hasta la cantidad guardada y si ninguna
   * condición mayorista se achicó. Si no, va el de hoy cuando está más caro.
   */
  const conLimites = (pid: string, f: FotoPrecio, excluidas: Cantidades, cantidades: Cantidades, d: Decision, hoy: OraculoPrecios): Decision => {
    const guardadasHasta = (precio: number) =>
      f.guardadas.reduce((s, g) => (g.precio <= precio + MISMO_PRECIO ? s + g.cantidad : s), 0)
    const sumo = de(e.ahora, pid) > guardadasHasta(Infinity) || de(cantidades, pid) > guardadasHasta(d.suelta)
    const noVale = sumo || achicoAlgunGrupo(pid, antes, cantidades, e.pricingMap)
    const techo = Math.max(hoy.precioSinEscala(pid), ...f.guardadas.map(g => g.precio))
    const limitar = (precio: number, deHoy: number) => Math.min(noVale ? Math.max(precio, deHoy) : precio, techo)
    const suelta = limitar(d.suelta, hoy.precioLibre(pid, excluidas))
    const subio = suelta > d.suelta && esOtroPrecio(suelta, d.suelta)
    return {
      suelta,
      sinEscala: limitar(d.sinEscala, hoy.precioSinEscala(pid)),
      motivo: subio ? (sumo ? 'unidades_de_mas' : 'grupo_achicado') : d.motivo,
    }
  }

  // El armado de combos pregunta muchas veces lo mismo: se decide una vez por producto y unidades excluidas.
  const cache = new Map<string, { cantidades: Map<string, number>; escala: Map<string, number>; decisiones: Map<string, Decision> }>()
  const decidir = (pid: string, excluidas: Cantidades): Decision | null => {
    const f = fotos.get(pid)
    if (!f) return null
    const clave = [...excluidas].filter(([, q]) => q > 0).sort(([a], [b]) => (a < b ? -1 : 1)).map(([p, q]) => `${p}:${q}`).join(',')
    let r = cache.get(clave)
    if (!r) {
      const cantidades = menos(e.ahora, excluidas)
      cache.set(clave, r = { cantidades, escala: escalaPorCantidad(cantidades, e.promoAhora, e.pricingMap), decisiones: new Map() })
    }
    let d = r.decisiones.get(pid)
    if (!d) {
      d = deLaVenta(pid, f, excluidas, r.escala)
      if (e.limites) d = conLimites(pid, f, excluidas, r.cantidades, d, e.limites)
      r.decisiones.set(pid, d)
    }
    return d
  }

  return {
    precioLibre: (pid, excluidas) => decidir(pid, excluidas)?.suelta ?? e.cotizado.precioLibre(pid, excluidas),
    precioSinEscala: (pid, excluidas = SIN_EXCLUIR) => decidir(pid, excluidas)?.sinEscala ?? e.cotizado.precioSinEscala(pid),
    motivo: (pid, excluidas) => decidir(pid, excluidas)?.motivo ?? null,
  }
}

/** Una línea de compra tal como se va a guardar. */
export interface LineaAGuardar {
  productoId: string | number
  cantidad: number
  precioUnitario: number
  comboId?: string
  precioOverride?: boolean
  esBonificacion?: boolean
}

const SUELTA = ''

/** Por producto y destino (suelta, o cada combo): cuántas unidades y a qué precios. */
function porDestino(lineas: readonly { productoId: string | number; cantidad: number; precio: number; comboId: string | null }[]) {
  const m = new Map<string, Map<string, { cantidad: number; precios: number[] }>>()
  for (const l of lineas) {
    const pid = String(l.productoId)
    const destinos = m.get(pid) ?? new Map<string, { cantidad: number; precios: number[] }>()
    const d = destinos.get(l.comboId ?? SUELTA) ?? { cantidad: 0, precios: [] }
    d.cantidad += l.cantidad
    d.precios.push(l.precio)
    destinos.set(l.comboId ?? SUELTA, d)
    m.set(pid, destinos)
  }
  return m
}

/**
 * Cada producto que ya estaba y cambia de precio con este guardado: a cuánto se vendió y por qué cambia.
 * Mira lo que se guarda, no cómo se calculó: la suelta contra la suelta, cada combo contra el mismo combo, y
 * las unidades que pasan de un lado al otro.
 */
export function cambiosDePrecio(
  vendidas: readonly LineaVendida[],
  aGuardar: readonly LineaAGuardar[],
  motivoDe: (productoId: string) => MotivoCambioPrecio | null,
): Map<string, { vendido: number; motivo: MotivoCambioPrecio }> {
  const resultado = new Map<string, { vendido: number; motivo: MotivoCambioPrecio }>()
  const compra = aGuardar.filter(l => !l.esBonificacion)
  const aMano = new Set(compra.filter(l => l.precioOverride).map(l => String(l.productoId)))
  const antes = porDestino(vendidas)

  for (const [pid, ahora] of porDestino(compra.map(l => ({ ...l, precio: l.precioUnitario, comboId: l.comboId ?? null })))) {
    const vendidos = antes.get(pid)
    if (!vendidos) continue
    const decir = (vendido: number, motivo: MotivoCambioPrecio) =>
      resultado.set(pid, { vendido, motivo: aMano.has(pid) ? 'a_mano' : motivo })

    for (const [destino, va] of ahora) {
      const vendido = vendidos.get(destino)?.precios.find(p => va.precios.some(q => esOtroPrecio(p, q)))
      if (vendido !== undefined) decir(vendido, motivoDe(pid) ?? (destino === SUELTA ? 'hoy' : 'combo'))
    }
    if (resultado.has(pid)) continue

    const ganan = [...ahora].filter(([destino, va]) => va.cantidad > (vendidos.get(destino)?.cantidad ?? 0))
    for (const [destino, v] of vendidos) {
      if ((ahora.get(destino)?.cantidad ?? 0) >= v.cantidad) continue
      const gana = ganan.find(([, va]) => va.precios.some(q => esOtroPrecio(q, v.precios[0])))
      if (gana) decir(v.precios[0], gana[0] === SUELTA ? 'sale_del_combo' : 'entra_en_combo')
    }
  }
  return resultado
}

/**
 * Los productos que ya estaban y a precios de hoy costarían otra cosa, con lo que valdría la unidad. No van
 * los puestos a mano: el botón no los toca.
 */
export function distintosDeHoy(
  vendidas: readonly LineaVendida[],
  aGuardar: readonly LineaAGuardar[],
  deHoy: readonly LineaAGuardar[],
): Map<string, number> {
  const promedio = (lineas: readonly LineaAGuardar[], pid: string) => {
    const suyas = lineas.filter(l => !l.esBonificacion && String(l.productoId) === pid)
    const unidades = suyas.reduce((s, l) => s + l.cantidad, 0)
    return unidades > 0 ? suyas.reduce((s, l) => s + l.cantidad * l.precioUnitario, 0) / unidades : null
  }
  const aMano = new Set(aGuardar.filter(l => l.precioOverride).map(l => String(l.productoId)))
  const resultado = new Map<string, number>()
  for (const pid of new Set(vendidas.map(l => l.productoId))) {
    const hoy = promedio(deHoy, pid)
    const va = promedio(aGuardar, pid)
    if (hoy !== null && va !== null && !aMano.has(pid) && esOtroPrecio(hoy, va)) resultado.set(pid, hoy)
  }
  return resultado
}

/** Lo que dice el renglón cuando su precio no es el de la venta. */
export const TEXTO_MOTIVO: Record<MotivoCambioPrecio, string> = {
  cantidad: 'cambia el precio por cantidad',
  promo: 'con la promo de regalo no va el precio por cantidad',
  unidades_de_mas: 'para sumar unidades va el precio de hoy',
  grupo_achicado: 'al sacar productos va el precio de hoy',
  a_mano: 'precio puesto a mano',
  entra_en_combo: 'ahora va en un combo',
  sale_del_combo: 'sale del combo',
  combo: 'cambia el reparto del combo',
  hoy: 'va el precio de hoy',
}
