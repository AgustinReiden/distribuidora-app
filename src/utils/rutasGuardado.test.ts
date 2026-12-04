import { describe, it, expect } from 'vitest'
import { barridasDe, barridasSinMarcar } from './rutasGuardado'

describe('barridasDe', () => {
  it('deja sólo las paradas que tienen barrida y conserva pedido_id y barrida', () => {
    const r = barridasDe([
      { pedido_id: '1', barrida: 1 },
      { pedido_id: '2' },
      { pedido_id: 3, barrida: 4 },
      { pedido_id: '4', barrida: null },
    ])
    expect(r).toEqual([
      { pedido_id: '1', barrida: 1 },
      { pedido_id: 3, barrida: 4 },
    ])
  })

  it('no arrastra los otros campos de la parada', () => {
    const r = barridasDe([{ pedido_id: '1', barrida: 2, orden: 5, hora_estimada: '10:00' } as never])
    expect(r).toEqual([{ pedido_id: '1', barrida: 2 }])
  })

  it('sin paradas, o sin barridas, da una lista vacía', () => {
    expect(barridasDe([])).toEqual([])
    expect(barridasDe([{ pedido_id: '1' }])).toEqual([])
  })
})

describe('barridasSinMarcar', () => {
  it('es true sólo con { barridas_ok: false }', () => {
    expect(barridasSinMarcar({ barridas_ok: false, recorridos: [] })).toBe(true)
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['{}', {}],
    ['barridas_ok true', { barridas_ok: true }],
    ['un string', 'false'],
    ['barridas_ok como string', { barridas_ok: 'false' }],
  ])('es false con %s', (_n, v) => {
    expect(barridasSinMarcar(v)).toBe(false)
  })
})
