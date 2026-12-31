import { describe, expect, it } from 'vitest'
import { frenoDelCierre } from './cierreConPendientes'

describe('qué frena el cierre y se puede confirmar igual', () => {
  it('lo que le falta a la caja, sin la parte para una app vieja', () => {
    const e = { message: 'A esta caja le falta: 2 paradas sin marcar. Resolvelo, o escribí por qué la cerrás igual. Si no ves dónde escribirlo, actualizá la app.', hint: null, details: null }
    expect(frenoDelCierre(e)).toEqual({ tipo: 'falta', texto: 'A esta caja le falta: 2 paradas sin marcar.', vistas: [] })
  })
  it('las correcciones, con cuáles son', () => {
    const e = { message: 'Esta caja tiene una corrección de plata sin resolver: x. Si no ves dónde confirmarlo, actualizá la app.', hint: 'correcciones_pendientes', details: '[{"id":31},{"id":"32"}]' }
    expect(frenoDelCierre(e)).toEqual({ tipo: 'correcciones', texto: 'Esta caja tiene una corrección de plata sin resolver: x.', vistas: [31, 32] })
  })
  it('sin saber cuáles son no se puede confirmar: es un error común', () => {
    for (const details of [null, 'x', '[]', '[{"otro":1}]']) expect(frenoDelCierre({ message: 'Esta caja tiene…', hint: 'correcciones_pendientes', details })).toBeNull()
  })
  it('cualquier otro rechazo no se confirma', () => {
    for (const e of [null, new Error('Sin conexión'), { message: 'Cambió lo cobrado', hint: '' }]) expect(frenoDelCierre(e)).toBeNull()
  })
})
