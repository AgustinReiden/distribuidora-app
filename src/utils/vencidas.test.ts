import { describe, expect, it } from 'vitest'
import { avisoVencidas, textoStock, vencidasPorPedido, vencidasPorProducto } from './vencidas'

const v = (vencidas: number) => ({ producto_id: 1, vencidas, desde: '2026-12-17' })

describe('vencidas', () => {
  it('el buscador separa lo bueno de lo vencido', () => {
    expect(textoStock(40, v(12))).toBe('Stock: 28 y 12 vencidas')
    expect(textoStock(12, v(12))).toBe('Stock: sólo 12 vencidas')
    expect(textoStock(40, undefined)).toBe('Stock: 40')
    expect(textoStock(0, v(12))).toBe('Stock: 0')
  })
  it('el aviso del renglón, en singular y en plural', () => {
    expect(avisoVencidas(v(1))).toMatch(/^Hay 1 vencida en el depósito \(desde el 17\/12\/2026\)$/)
    expect(avisoVencidas(v(12))).toMatch(/^Hay 12 vencidas en el depósito/)
  })
  it('un producto con 0 no avisa', () => {
    expect(vencidasPorProducto([v(0)]).size).toBe(0)
  })
  it('junta los productos de un mismo pedido', () => {
    const m = vencidasPorPedido([
      { pedido_id: 1, producto_id: 10, producto: 'Yogur', vencidas: 10 },
      { pedido_id: 1, producto_id: 11, producto: 'Leche', vencidas: 1 },
    ])
    expect(m.get('1')).toBe('Yogur: 10 vencidas · Leche: 1 vencida')
  })
})
