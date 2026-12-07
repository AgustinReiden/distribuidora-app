import { describe, it, expect } from 'vitest'
import { barridasDe, barridasSinMarcar, rutasFallidas, avisoRutaFallida } from './rutasGuardado'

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

describe('rutasFallidas', () => {
  it.each([
    ['null', null],
    ['undefined', undefined],
    ['un string', 'x'],
    ['un número', 3],
  ])('da [] con %s', (_n, v) => {
    expect(rutasFallidas(v)).toEqual([])
  })

  it('da [] si falta `fallidas` o no es un array', () => {
    expect(rutasFallidas({})).toEqual([])
    expect(rutasFallidas({ fallidas: null })).toEqual([])
    expect(rutasFallidas({ fallidas: 'x' })).toEqual([])
    expect(rutasFallidas({ fallidas: {} })).toEqual([])
  })

  it('lee una entrada normal', () => {
    expect(rutasFallidas({
      fallidas: [{ transportista_id: 7, nombre: 'Juan', codigo: '22023', mensaje: 'ya no reparte' }],
    })).toEqual([{ transportistaId: '7', nombre: 'Juan', mensaje: 'ya no reparte' }])
  })

  it('un nombre null o en blanco queda en null, y sin mensaje queda \'\'', () => {
    expect(rutasFallidas({
      fallidas: [
        { transportista_id: 'a', nombre: null, mensaje: 'x' },
        { transportista_id: 'b', nombre: '   ' },
      ],
    })).toEqual([
      { transportistaId: 'a', nombre: null, mensaje: 'x' },
      { transportistaId: 'b', nombre: null, mensaje: '' },
    ])
  })

  it('ignora las entradas que no son objetos', () => {
    expect(rutasFallidas({ fallidas: [null, 'x', { transportista_id: 'a', nombre: 'Ana' }] }))
      .toEqual([{ transportistaId: 'a', nombre: 'Ana', mensaje: '' }])
  })
})

describe('avisoRutaFallida', () => {
  it('nombra al chofer de la respuesta y agrega el mensaje', () => {
    expect(avisoRutaFallida({ transportistaId: '1', nombre: 'Juan', mensaje: 'ya no reparte' }, 'Otro'))
      .toBe('La ruta de Juan no se guardó: queda como estaba antes de armarla. ya no reparte')
  })

  it('sin nombre en la respuesta usa el nombre conocido', () => {
    expect(avisoRutaFallida({ transportistaId: '1', nombre: null, mensaje: 'x' }, 'Ana'))
      .toBe('La ruta de Ana no se guardó: queda como estaba antes de armarla. x')
  })

  it('sin ninguno de los dos dice «un chofer»', () => {
    expect(avisoRutaFallida({ transportistaId: '1', nombre: null, mensaje: 'x' }))
      .toBe('La ruta de un chofer no se guardó: queda como estaba antes de armarla. x')
  })

  it('sin mensaje termina en punto', () => {
    expect(avisoRutaFallida({ transportistaId: '1', nombre: 'Juan', mensaje: '' }))
      .toBe('La ruta de Juan no se guardó: queda como estaba antes de armarla.')
  })
})
