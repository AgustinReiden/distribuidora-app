/**
 * #1775, paquete 3: el renglón de una compra en la unidad de la factura. La tabla de casos de la
 * razón (1:12, 12:1, 2:3), lo que no da entero, la razón por defecto y lo que viaja a la RPC.
 */
import { describe, it, expect } from 'vitest'
import {
  aplicarPapel, conRazon, crearRazon, motivoConversion, montoRenglon, multiploFactura, papelDesdeFila,
  papelParaRPC, precioFacturaDesdeCostoStock, razonDeEquivalencia, razonesDelProveedor, razonParaEquivalencia, razonPorDefecto,
  textoRazon, toleranciaControl,
} from './renglonUnidadCompra'
import type { RazonCompra, RenglonConPapel } from './renglonUnidadCompra'
import { equivalenciasParaRecordar } from './matchEscaneo'

const rz = (f: number, s: number, etiqueta: string | null = null): RazonCompra => ({ unidadesFactura: f, unidadesStock: s, etiqueta })
const renglon = (razon: RazonCompra | null, cantidadFactura: number, precioFactura: number, bonificacion = 0): RenglonConPapel =>
  aplicarPapel({ cantidad: 0, costoUnitario: 0, bonificacion, razon, cantidadFactura, precioFactura })

describe('crearRazon', () => {
  it('dos enteros de 1 a 9.999 y distintos; igual es 1:1 (null)', () => {
    expect(crearRazon(1, 12, ' caja ')).toEqual(rz(1, 12, 'caja'))
    expect(crearRazon('12', '1', '')).toEqual(rz(12, 1))
    expect(crearRazon(6, 6)).toBeNull()
    expect(crearRazon(0, 12)).toBeNull()
    expect(crearRazon(1.5, 12)).toBeNull()
    expect(crearRazon(1, 10000)).toBeNull()
    expect(crearRazon(null, 12)).toBeNull()
    expect(crearRazon('', 12)).toBeNull()
  })
})

describe('tabla de casos: la cantidad y el costo de stock salen del papel', () => {
  const casos: Array<[string, RazonCompra, number, number, number, number, number]> = [
    // nombre, razón, cant. factura, precio factura, → cantidad stock, costo stock, plata
    ['1 caja = 12 u: 2 cajas a 1.200', rz(1, 12, 'caja'), 2, 1200, 24, 100, 2400],
    ['12 u = 1 de stock: 24 u a 100', rz(12, 1, 'unidad'), 24, 100, 2, 1200, 2400],
    ['2 de la factura = 3 de stock: 4 a 90', rz(2, 3), 4, 90, 6, 60, 360],
    ['1 bulto = 7 u: el costo a 6 decimales', rz(1, 7), 2, 1200, 14, 171.428571, 2400],
    ['1 bulto = 2.400: 4,166667 y no 4,17', rz(1, 2400), 1, 10000, 2400, 4.166667, 10000],
  ]
  it.each(casos)('%s', (_n, razon, cf, pf, cantidad, costo, plata) => {
    const r = renglon(razon, cf, pf)
    expect(r.cantidad).toBe(cantidad)
    expect(r.costoUnitario).toBe(costo)
    expect(montoRenglon(r)).toBe(plata)
    expect(motivoConversion(r)).toBeNull()
  })

  it('la bonificación baja la plata del papel', () => {
    expect(montoRenglon(renglon(rz(1, 12), 2, 1200, 10))).toBe(2160)
  })
})

describe('lo que no da entero va en rojo con su motivo (decisión 1)', () => {
  it('12 u = 1 de stock: 13 u no cierran; con 12 da 1, y la 1 va aparte', () => {
    const r = renglon(rz(12, 1, 'unidad'), 13, 100)
    const motivo = motivoConversion(r)
    expect(motivo).toContain('13 unidades no dan unidades enteras de stock')
    expect(motivo).toContain('Con 12 da 1 u')
    expect(motivo).toContain('cargá 1 unidad aparte')
    // No se redondea: la cantidad queda con la fracción, y el guardado lo frena el motivo.
    expect(r.cantidad).not.toBe(Math.round(r.cantidad))
  })

  it('menos que el múltiplo: va de a N, en su producto suelto', () => {
    expect(motivoConversion(renglon(rz(12, 1, 'unidad'), 5, 100))).toContain('Va de a 12')
  })

  it('2 = 3: va de a 2 (el múltiplo es F / mcd)', () => {
    expect(multiploFactura(rz(2, 3))).toBe(2)
    expect(multiploFactura(rz(4, 6))).toBe(2)
    expect(multiploFactura(rz(1, 12))).toBe(1)
    expect(multiploFactura(null)).toBe(1)
    expect(motivoConversion(renglon(rz(2, 3), 3, 90))).toContain('Con 2 da 3 u')
  })

  it('una cantidad no entera de la factura pide una entera', () => {
    expect(motivoConversion(renglon(rz(1, 12), 1.5, 100))).toBe('Poné una cantidad entera de la factura')
  })

  it('1:1 no tiene motivo', () => {
    expect(motivoConversion({ cantidad: 3, costoUnitario: 10 })).toBeNull()
  })
})

describe('conRazon: cambiar la unidad deja los números del papel', () => {
  it('de 1:1 a 1:12: los 2 tipeados son 2 cajas y su precio el de la caja', () => {
    const r = conRazon({ cantidad: 2, costoUnitario: 1200 }, rz(1, 12, 'caja'))
    expect(r).toMatchObject({ cantidadFactura: 2, precioFactura: 1200, cantidad: 24, costoUnitario: 100 })
  })
  it('de vuelta a 1:1: el papel vuelve a ser la cantidad y el costo, al centavo', () => {
    const r = conRazon(renglon(rz(1, 12), 2, 1200.555), null)
    expect(r).toMatchObject({ cantidad: 2, costoUnitario: 1200.56 })
    expect('razon' in r).toBe(false)
    expect('cantidadFactura' in r).toBe(false)
  })
})

describe('textoRazon y la precarga del costo', () => {
  it('rotula la razón', () => {
    expect(textoRazon(rz(1, 12, 'caja'))).toBe('1 caja = 12 u de stock')
    expect(textoRazon(rz(12, 1, 'unidad'))).toBe('12 unidades = 1 u de stock')
    expect(textoRazon(rz(2, 3))).toBe('2 de la factura = 3 u de stock')
    expect(textoRazon(null)).toBe('1:1')
  })
  it('el costo de la ficha se lleva al precio de la factura a 4 decimales', () => {
    expect(precioFacturaDesdeCostoStock(100, rz(1, 12))).toBe(1200)
    expect(precioFacturaDesdeCostoStock(1200, rz(12, 1))).toBe(100)
    expect(precioFacturaDesdeCostoStock(10, rz(3, 1))).toBe(3.3333)
  })
})

describe('razonPorDefecto (D2): proveedor → producto → 1:1', () => {
  const producto = { id: '7', compra_unidades_factura: 1, compra_unidades_stock: 6, compra_etiqueta: 'pack' }
  it('una sola razón del proveedor manda', () => {
    expect(razonPorDefecto([{ productoId: '7', razon: rz(1, 12) }, { productoId: '8', razon: rz(1, 2) }], producto))
      .toEqual({ razon: rz(1, 12), origen: 'proveedor' })
  })
  // H1 de la revisión: en la base, una equivalencia sin razón es «nunca se dijo» (o 1:1, que se
  // guarda igual): no opina y no pisa la ficha.
  it('una equivalencia sin razón no opina: manda la ficha', () => {
    expect(razonPorDefecto([{ productoId: '7', razon: null }], producto)).toEqual({ razon: rz(1, 6, 'pack'), origen: 'producto' })
    expect(razonPorDefecto([{ productoId: '7', razon: rz(1, 12) }, { productoId: '7', razon: null }], producto))
      .toEqual({ razon: rz(1, 12), origen: 'proveedor' })
  })
  it('dos razones distintas del proveedor: la del producto', () => {
    expect(razonPorDefecto([{ productoId: '7', razon: rz(1, 12) }, { productoId: '7', razon: rz(1, 24) }], producto))
      .toEqual({ razon: rz(1, 6, 'pack'), origen: 'producto' })
  })
  it('sin nada: 1:1', () => {
    expect(razonPorDefecto([], { id: '7' })).toEqual({ razon: null, origen: 'ninguna' })
  })
  // #1786: el proveedor que factura por unidad sobre una ficha de 1 pack = 6
  it('una equivalencia que dice 1:1 sí opina y pisa la ficha; con «sin dato» al lado, igual', () => {
    expect(razonPorDefecto([{ productoId: '7', razon: null, unoAUno: true }], producto)).toEqual({ razon: null, origen: 'proveedor' })
    expect(razonPorDefecto([{ productoId: '7', razon: null, unoAUno: true }, { productoId: '7', razon: null }], producto))
      .toEqual({ razon: null, origen: 'proveedor' })
  })
  it('1:1 y una razón del mismo proveedor son dos: manda la ficha', () => {
    expect(razonPorDefecto([{ productoId: '7', razon: null, unoAUno: true }, { productoId: '7', razon: rz(1, 12) }], producto))
      .toEqual({ razon: rz(1, 6, 'pack'), origen: 'producto' })
    expect(razonesDelProveedor([{ productoId: '7', razon: null, unoAUno: true }, { productoId: '7', razon: rz(1, 12) }, { productoId: '7', razon: null }], '7'))
      .toEqual([null, rz(1, 12)])
  })
})

describe('#1786: la razón de una equivalencia, de la base y a la base', () => {
  it('1 y 1 (o k y k) es 1:1 dicho; null las dos es sin dato', () => {
    expect(razonDeEquivalencia(1, 1)).toEqual({ razon: null, unoAUno: true })
    expect(razonDeEquivalencia('4', '4')).toEqual({ razon: null, unoAUno: true })
    expect(razonDeEquivalencia(null, null)).toEqual({ razon: null })
    expect(razonDeEquivalencia(1, 12, 'caja')).toEqual({ razon: rz(1, 12, 'caja') })
    expect(razonDeEquivalencia(0, 0)).toEqual({ razon: null })
  })
  it('a la base, 1:1 va 1 y 1 y nunca null', () => {
    expect(razonParaEquivalencia(null)).toEqual({ unidades_factura: 1, unidades_stock: 1, etiqueta: null })
    expect(razonParaEquivalencia(rz(1, 12, 'caja'))).toEqual({ unidades_factura: 1, unidades_stock: 12, etiqueta: 'caja' })
  })
})

describe('papelParaRPC: el papel y la clave unidades_factura en todo renglón', () => {
  it('1:1 manda las cinco claves en null', () => {
    const p = papelParaRPC({})
    expect(p).toEqual({ cantidad_factura: null, precio_factura: null, unidades_factura: null, unidades_stock: null, etiqueta_factura: null })
    expect('unidades_factura' in p).toBe(true)
  })
  it('con razón manda el papel, y el precio como número a 4 decimales', () => {
    const p = papelParaRPC({ razon: rz(12, 1, 'unidad'), cantidadFactura: 24, precioFactura: 100.123456 })
    expect(p).toEqual({ cantidad_factura: 24, precio_factura: 100.1235, unidades_factura: 12, unidades_stock: 1, etiqueta_factura: 'unidad' })
    expect(typeof p.precio_factura).toBe('number')
  })
  it('ida y vuelta con la fila guardada (numeric llega como string)', () => {
    expect(papelDesdeFila({ cantidad_factura: '24', precio_factura: '100.0000', unidades_factura: 12, unidades_stock: 1, etiqueta_factura: 'unidad' }))
      .toEqual({ razon: rz(12, 1, 'unidad'), cantidadFactura: 24, precioFactura: 100 })
    expect(papelDesdeFila({ cantidad_factura: null, precio_factura: null, unidades_factura: null, unidades_stock: null })).toEqual({})
  })
})

describe('control contra factura (D3)', () => {
  it('± $ 1 más $ 0,50 por renglón convertido', () => {
    expect(toleranciaControl([{ cantidad: 1, costoUnitario: 1 }])).toBe(1)
    expect(toleranciaControl([renglon(rz(1, 12), 1, 1), renglon(rz(12, 1), 12, 1), { cantidad: 1, costoUnitario: 1 }])).toBe(2)
  })
})

describe('equivalenciasParaRecordar (decisión 3): sólo lo marcado, nunca solo', () => {
  it('manda la razón de los renglones marcados, no los del escaneo ni los sin marcar', () => {
    const r = equivalenciasParaRecordar([
      { productoId: '1', productoNombre: 'Agua', codigo: 'A1', razon: rz(1, 12, 'caja'), recordarRazon: true },
      { productoId: '2', productoNombre: 'Cola', razon: rz(1, 6), recordarRazon: false },
      { productoId: '3', productoNombre: 'Jugo', razon: rz(1, 6), recordarRazon: true, origenesEscaneo: [{ codigo: 'J', descripcion: 'JUGO' }] },
    ] as never, [])
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ producto_id: '1', unidades_factura: 1, unidades_stock: 12, etiqueta: 'caja' })
  })
  it('#1786: un renglón 1:1 marcado recuerda 1:1 como 1 y 1 (null en la base es «sin dato»)', () => {
    const [r] = equivalenciasParaRecordar([
      { productoId: '1', productoNombre: 'Agua', razon: null, recordarRazon: true },
    ] as never, [])
    expect(r).toMatchObject({ producto_id: '1', descripcion: 'Agua', unidades_factura: 1, unidades_stock: 1, etiqueta: null })
  })
})
