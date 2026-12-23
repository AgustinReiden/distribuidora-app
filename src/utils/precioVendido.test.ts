/** Las reglas de `precioVendido.ts`, caso por caso (el cableado va en ModalEditarPedido.precioVendido.test.tsx). */
import { describe, it, expect } from 'vitest'
import { crearOraculoPrecios } from './combosPedido'
import { orquestarPrecios } from './orquestacionPrecios'
import {
  TEXTO_MOTIVO, cambiosDePrecio, distintosDeHoy, listaDeLaVenta, oraculoDeLaVenta,
  type LineaAGuardar, type LineaVendida,
} from './precioVendido'
import type { PricingMap } from './precioMayorista'

const grupo = (productoIds: string[], precioUnitario = 80, minimos: [string, number][] = []): PricingMap => {
  const g = {
    grupoId: 'g',
    grupoNombre: 'Surtido',
    productoIds,
    escalas: [{
      cantidadMinima: 10, precioUnitario, etiqueta: null, minProductosDistintos: 1,
      minimosPorProducto: new Map(minimos.map(([id, cantidad]) => [id, { cantidad }])),
    }],
  }
  return new Map(productoIds.map(id => [id, [g]]))
}

const vendida = (productoId: string, cantidad: number, precio: number, extra: Partial<LineaVendida> = {}): LineaVendida =>
  ({ productoId, cantidad, precio, comboId: null, precioSinCombo: null, lista: precio, ...extra })

/** Vendido en un combo: `precioSinCombo` es lo que la unidad valía suelta. */
const enCombo = (cantidad: number, precio: number, precioSinCombo: number, lista = precioSinCombo) =>
  vendida('1', cantidad, precio, { comboId: '5', precioSinCombo, lista })

interface Caso {
  vendidas: LineaVendida[]
  /** Unidades de ahora: un número es del producto 1. */
  ahora: number | [string, number][]
  /** Lista de hoy del producto 1 (los demás, igual que el día de la venta). */
  hoy: number
  escalas?: PricingMap
  acumulable?: boolean
  excluidas?: [string, number][]
  promoAntes?: string[]
  promoAhora?: string[]
  encargado?: boolean
}

function decidir(c: Caso) {
  const lista = listaDeLaVenta(c.vendidas)
  const ahora: [string, number][] = typeof c.ahora === 'number' ? [['1', c.ahora]] : c.ahora
  const productosConPromo = new Set(c.promoAhora)
  const cotizar = (precioDe: (pid: string) => number) => {
    const itemsBase = ahora.map(([productoId, cantidad]) => ({ productoId, cantidad, precioUnitario: precioDe(productoId) }))
    const sinPromo = itemsBase.filter(i => !productosConPromo.has(i.productoId))
    const lineas = [...orquestarPrecios({ items: sinPromo, pricingMap: c.escalas }).items, ...itemsBase.filter(i => productosConPromo.has(i.productoId))]
    return crearOraculoPrecios({ itemsBase, lineas, productosConPromo, pricingMap: c.escalas })
  }
  const precioDeHoy = (pid: string) => (pid === '1' ? c.hoy : lista.get(pid) ?? c.hoy)
  const o = oraculoDeLaVenta({
    vendidas: c.vendidas,
    aMano: new Set(),
    ahora: new Map(ahora),
    combosAcumulables: new Set(c.acumulable ? ['5'] : []),
    promoAntes: new Set(c.promoAntes),
    promoAhora: productosConPromo,
    pricingMap: c.escalas,
    cotizado: cotizar(pid => lista.get(pid) ?? precioDeHoy(pid)),
    limites: c.encargado ? cotizar(precioDeHoy) : null,
  })
  const excluidas = new Map(c.excluidas)
  return { suelta: o.precioLibre('1', excluidas), sinEscala: o.precioSinEscala('1', excluidas), motivo: o.motivo('1', excluidas) }
}

describe('oraculoDeLaVenta', () => {
  const escalas = grupo(['1'])

  it('la edición no lo movió: conserva el de la venta, suba o baje la lista', () => {
    expect(decidir({ vendidas: [vendida('1', 2, 149)], ahora: 2, hoy: 139 })).toEqual({ suelta: 149, sinEscala: 149, motivo: null })
    expect(decidir({ vendidas: [vendida('1', 2, 120)], ahora: 3, hoy: 139 })).toEqual({ suelta: 120, sinEscala: 120, motivo: null })
  })

  it('tampoco lo mueve que hayan cambiado las escalas o el descuento desde la venta', () => {
    // Vendido a 75 por cantidad; la escala de hoy es 80. Nadie tocó la cantidad.
    expect(decidir({ vendidas: [vendida('1', 12, 75, { lista: 100 })], ahora: 12, hoy: 100, escalas })).toEqual({ suelta: 75, sinEscala: 100, motivo: null })
    // Vendido a 90 (lista 100 menos un 10 % que el cliente ya no tiene): sin escala valía 90, no 100.
    expect(decidir({ vendidas: [vendida('1', 2, 90, { lista: 100 })], ahora: 2, hoy: 100, escalas })).toEqual({ suelta: 90, sinEscala: 90, motivo: null })
  })

  it('gana el precio por cantidad, pero nunca queda más caro que lo vendido', () => {
    expect(decidir({ vendidas: [vendida('1', 5, 100)], ahora: 12, hoy: 100, escalas })).toMatchObject({ suelta: 80, motivo: 'cantidad' })
    expect(decidir({ vendidas: [vendida('1', 5, 70)], ahora: 12, hoy: 100, escalas })).toMatchObject({ suelta: 70, motivo: null })
  })

  it('pierde el precio por cantidad: va la lista de la venta, no la de hoy, y nunca más barato que lo vendido', () => {
    expect(decidir({ vendidas: [vendida('1', 12, 50, { lista: 60 })], ahora: 9, hoy: 100, escalas })).toMatchObject({ suelta: 60, motivo: 'cantidad' })
    expect(decidir({ vendidas: [vendida('1', 12, 110, { lista: 100 })], ahora: 9, hoy: 100, escalas })).toMatchObject({ suelta: 110, motivo: null })
  })

  it('lo pierde aunque la escala de hoy haya quedado por encima de la lista de la venta', () => {
    expect(decidir({ vendidas: [vendida('1', 10, 80, { lista: 100 })], ahora: 2, hoy: 140, escalas: grupo(['1'], 112) })).toMatchObject({ suelta: 100, motivo: 'cantidad' })
    // Y si sigue llegando, no se mueve.
    expect(decidir({ vendidas: [vendida('1', 10, 80, { lista: 100 })], ahora: 11, hoy: 140, escalas: grupo(['1'], 112) })).toMatchObject({ suelta: 80, motivo: null })
  })

  it('una promo de regalo no se suma al precio por cantidad', () => {
    const c = { hoy: 100, escalas }
    expect(decidir({ ...c, vendidas: [vendida('1', 10, 80, { lista: 100 })], ahora: 12, promoAhora: ['1'] })).toMatchObject({ suelta: 100, motivo: 'promo' })
    expect(decidir({ ...c, vendidas: [vendida('1', 12, 100)], ahora: 10, promoAntes: ['1'] })).toMatchObject({ suelta: 80, motivo: 'cantidad' })
  })

  describe('vendido en un combo', () => {
    it('que suma escalas: lo que valía suelta es la referencia guardada', () => {
      const c = { vendidas: [enCombo(12, 70, 80, 100)], acumulable: true }
      expect(decidir({ ...c, ahora: 12, hoy: 140, escalas: grupo(['1'], 112) })).toEqual({ suelta: 80, sinEscala: 100, motivo: null })
      expect(decidir({ ...c, ahora: 12, hoy: 100, escalas: grupo(['1'], 85) })).toEqual({ suelta: 80, sinEscala: 100, motivo: null })
      expect(decidir({ ...c, ahora: 8, hoy: 100, escalas })).toEqual({ suelta: 100, sinEscala: 100, motivo: 'cantidad' })
    })

    it('que no las suma: la unidad que sale vale lo de ese día, con la escala que le toque', () => {
      const vendidas = [enCombo(2, 125, 130)]
      expect(decidir({ vendidas, ahora: 3, hoy: 139, excluidas: [['1', 2]] })).toMatchObject({ suelta: 130, sinEscala: 130 })
      expect(decidir({ vendidas, ahora: 14, hoy: 139, escalas, excluidas: [['1', 2]] })).toMatchObject({ suelta: 80, sinEscala: 130 })
    })
  })

  describe('quien no es admin', () => {
    const encargado = true

    it('no suma unidades al precio viejo si hoy está más caro', () => {
      const vendidas = [vendida('1', 2, 120)]
      expect(decidir({ vendidas, ahora: 3, hoy: 139, encargado })).toEqual({ suelta: 139, sinEscala: 139, motivo: 'unidades_de_mas' })
      expect(decidir({ vendidas, ahora: 2, hoy: 139, encargado })).toEqual({ suelta: 120, sinEscala: 120, motivo: null })
      expect(decidir({ vendidas, ahora: 1, hoy: 139, encargado })).toEqual({ suelta: 120, sinEscala: 120, motivo: null })
      // Si hoy está más barato, el de la venta se acepta.
      expect(decidir({ vendidas: [vendida('1', 2, 149)], ahora: 3, hoy: 139, encargado })).toMatchObject({ suelta: 149, motivo: null })
    })

    it('tampoco adentro de un combo: la referencia pasa a la de hoy', () => {
      const c = { vendidas: [enCombo(2, 125, 130)], hoy: 139 }
      expect(decidir({ ...c, ahora: 4, excluidas: [['1', 4]], encargado }).sinEscala).toBe(139)
      expect(decidir({ ...c, ahora: 2, excluidas: [['1', 2]], encargado }).sinEscala).toBe(130)
      expect(decidir({ ...c, ahora: 4, excluidas: [['1', 4]] }).sinEscala).toBe(130)
    })

    it('achicar una condición mayorista lleva al de hoy si está más caro; al admin no', () => {
      const c = { vendidas: [vendida('1', 5, 120)], ahora: 3, hoy: 139, escalas }
      expect(decidir({ ...c, encargado })).toMatchObject({ suelta: 139, motivo: 'grupo_achicado' })
      expect(decidir(c)).toMatchObject({ suelta: 120, motivo: null })
      // Meter unidades en un combo que no suma escalas también las saca del grupo.
      expect(decidir({ ...c, ahora: 5, excluidas: [['1', 2]], encargado })).toMatchObject({ suelta: 139, sinEscala: 139 })
    })

    it('un producto con mínimo propio que deja de cumplirlo, aunque el total del grupo no baje', () => {
      expect(decidir({
        vendidas: [vendida('1', 10, 120), vendida('2', 10, 120)], ahora: [['1', 1], ['2', 19]], hoy: 139,
        escalas: grupo(['1', '2'], 130, [['1', 10]]), encargado,
      })).toMatchObject({ suelta: 139, motivo: 'grupo_achicado' })
    })

    it('al perder la escala no pasa el techo del server (la lista de hoy)', () => {
      const c = { vendidas: [vendida('1', 12, 80, { lista: 110 })], ahora: 9, hoy: 100, escalas }
      expect(decidir({ ...c, encargado }).suelta).toBe(100)
      expect(decidir(c)).toMatchObject({ suelta: 110, motivo: 'cantidad' })
    })
  })

  it('un renglón en 0 y un producto nuevo salen de la cotización', () => {
    expect(decidir({ vendidas: [vendida('1', 1, 0, { lista: 100 })], ahora: 1, hoy: 75 })).toEqual({ suelta: 100, sinEscala: 100, motivo: null })
    expect(decidir({ vendidas: [], ahora: 1, hoy: 75 })).toEqual({ suelta: 75, sinEscala: 75, motivo: null })
  })
})

describe('cambiosDePrecio: mira lo que se guarda, no cómo se calculó', () => {
  const linea = (productoId: string | number, cantidad: number, precioUnitario: number, extra: Partial<LineaAGuardar> = {}): LineaAGuardar =>
    ({ productoId, cantidad, precioUnitario, ...extra })
  const sinMotivos = () => null

  it('nada cambió, o el producto es nuevo o un regalo: no dice nada', () => {
    expect(cambiosDePrecio([vendida('1', 2, 100)], [linea(1, 5, 100), linea(2, 1, 50), linea(1, 1, 0, { esBonificacion: true })], sinMotivos).size).toBe(0)
  })

  it('otro precio sin motivo conocido igual se dice', () => {
    expect(cambiosDePrecio([vendida('1', 2, 100)], [linea(1, 2, 90)], sinMotivos).get('1')).toEqual({ vendido: 100, motivo: 'hoy' })
    expect(cambiosDePrecio([vendida('1', 2, 100)], [linea(1, 2, 90, { precioOverride: true })], sinMotivos).get('1')).toEqual({ vendido: 100, motivo: 'a_mano' })
  })

  it('unidades que entran en un combo o salen de uno', () => {
    const suelta = [vendida('1', 2, 120)]
    const delCombo = [enCombo(2, 125, 130)]
    expect(cambiosDePrecio(suelta, [linea(1, 2, 125, { comboId: '5' })], sinMotivos).get('1')).toEqual({ vendido: 120, motivo: 'entra_en_combo' })
    expect(cambiosDePrecio(delCombo, [linea(1, 1, 139)], sinMotivos).get('1')).toEqual({ vendido: 125, motivo: 'sale_del_combo' })
    // Sumar una suelta al combo que ya estaba no le cambia el precio a nada.
    expect(cambiosDePrecio(delCombo, [linea(1, 2, 125, { comboId: '5' }), linea(1, 1, 139)], sinMotivos).size).toBe(0)
  })

  it('las que siguen en el mismo combo y ahí valen otra cosa', () => {
    const r = cambiosDePrecio([enCombo(2, 125, 130)], [linea(1, 2, 127, { comboId: '5' })], sinMotivos)
    expect(r.get('1')).toEqual({ vendido: 125, motivo: 'combo' })
    expect(cambiosDePrecio([enCombo(12, 70, 80)], [linea(1, 8, 90, { comboId: '5' })], () => 'cantidad').get('1')).toEqual({ vendido: 70, motivo: 'cantidad' })
  })

  it('cada motivo se dice distinto', () => {
    const textos = Object.values(TEXTO_MOTIVO)
    expect(new Set(textos).size).toBe(textos.length)
  })
})

describe('distintosDeHoy y listaDeLaVenta', () => {
  it('sólo lo que ya estaba, no es a mano y hoy costaría otra cosa', () => {
    const l = (productoId: string, precioUnitario: number, extra: Partial<LineaAGuardar> = {}): LineaAGuardar => ({ productoId, cantidad: 2, precioUnitario, ...extra })
    const r = distintosDeHoy(
      [vendida('1', 2, 149), vendida('2', 2, 87), vendida('3', 2, 80)],
      [l('1', 149), l('2', 87), l('3', 80, { precioOverride: true }), l('4', 30)],
      [l('1', 139), l('2', 87), l('3', 87), l('4', 31)],
    )
    expect([...r]).toEqual([['1', 139]])
  })

  it('la lista de la venta sale de la línea guardada; sin dato, no está', () => {
    expect([...listaDeLaVenta([vendida('1', 2, 90, { lista: 100 }), vendida('2', 1, 50, { lista: null }), vendida('3', 1, 50, { lista: 0 })])]).toEqual([['1', 100]])
  })
})
