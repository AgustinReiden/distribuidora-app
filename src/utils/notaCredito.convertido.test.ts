import { describe, it, expect } from 'vitest'
import {
  facturaAStock, maxEnFactura, multiploFactura, razonDeRenglon, repartirAcreditadoPorLinea, textoEnMedidaFactura,
  calcularTotalesNotaCredito, razonComunDeRenglones,
} from './notaCredito'

const caja = { unidadesFactura: 1, unidadesStock: 12, etiqueta: 'caja' }
const packs = { unidadesFactura: 6, unidadesStock: 1, etiqueta: 'u' }

describe('nota de crédito en la medida de la compra (#1775, D4)', () => {
  it('razón: 1:1 o sin papel es null', () => {
    expect(razonDeRenglon({ id: '1', producto_id: '1', cantidad: 1, costo_unitario: 1 })).toBeNull()
    expect(razonDeRenglon({ id: '1', producto_id: '1', cantidad: 1, costo_unitario: 1, unidades_factura: 3, unidades_stock: 3 })).toBeNull()
    expect(razonDeRenglon({ id: '1', producto_id: '1', cantidad: 1, costo_unitario: 1, unidades_factura: 1, unidades_stock: 12, etiqueta_factura: 'caja' })).toEqual(caja)
  })
  it('la razón del lote: sólo si todos los renglones del producto la comparten', () => {
    const r = { unidades_factura: 1, unidades_stock: 12, etiqueta_factura: 'caja' }
    expect(razonComunDeRenglones([r, r])).toEqual(caja)
    expect(razonComunDeRenglones([r, {}])).toBeNull()
    expect(razonComunDeRenglones([{}, r])).toBeNull()
    expect(razonComunDeRenglones([r, { ...r, unidades_stock: 6 }])).toBeNull()
    expect(razonComunDeRenglones([])).toBeNull()
  })
  it('conversión exacta: nunca redondea', () => {
    expect(facturaAStock(2, caja)).toBe(24)
    expect(facturaAStock(12, packs)).toBe(2)
    expect(facturaAStock(7, packs)).toBeNull()
    expect(multiploFactura(packs)).toBe(6)
    expect(multiploFactura(caja)).toBe(1)
  })
  it('máximo en la medida de la factura', () => {
    expect(maxEnFactura(24, caja)).toBe(2)
    expect(maxEnFactura(5, caja)).toBe(0)
    expect(maxEnFactura(5, packs)).toBe(30)
  })
  it('texto de equivalencia', () => {
    expect(textoEnMedidaFactura(24, caja)).toBe('2 cajas = 24 u')
    expect(textoEnMedidaFactura(12, caja)).toBe('1 caja = 12 u')
    expect(textoEnMedidaFactura(5, caja)).toBe('5 u (no dan cajas enteras)')
  })
  it('lo acreditado de un renglón (compra_item_id) no se lo come otro del mismo producto', () => {
    const items = [
      { id: '1', producto_id: '10', cantidad: 12 },
      { id: '2', producto_id: '10', cantidad: 12 },
    ]
    const r = repartirAcreditadoPorLinea(items, [
      { items: [{ producto_id: 10, cantidad: 12, compra_item_id: 2 }] },
    ])
    expect(r.max).toEqual({ '1': 12, '2': 0 })
    // sin renglón (nota vieja): en orden, como siempre
    expect(repartirAcreditadoPorLinea(items, [{ items: [{ producto_id: 10, cantidad: 12 }] }]).max).toEqual({ '1': 0, '2': 12 })
  })
  it('el subtotal por renglón suma el del producto', () => {
    const items = [
      { id: '1', producto_id: '10', cantidad: 24, costo_unitario: 83.333333, unidades_factura: 1, unidades_stock: 12 },
      { id: '2', producto_id: '10', cantidad: 10, costo_unitario: 90 },
    ]
    const t = calcularTotalesNotaCredito(items, { '1': 1, '2': 3 })
    expect(t.itemsConCantidad.map(i => i.cantidad)).toEqual([12, 3])
    expect(t.itemsConCantidad.reduce((s, i) => s + i.subtotal, 0)).toBeCloseTo(t.subtotal, 2)
    expect(t.itemsConCantidad[0]).toMatchObject({ compraItemId: '1', cantidadFactura: 1 })
    expect(t.itemsConCantidad[1].compraItemId).toBeUndefined()
  })
})
