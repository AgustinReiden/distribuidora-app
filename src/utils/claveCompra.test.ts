import { describe, it, expect } from 'vitest'
import { huellaCompra, claveParaEnviar, sinDuda, leerClaves, type ClaveDeCompra } from './claveCompra'
import type { CompraFormInputExtended } from '../types'

const COMPRA = {
  proveedorId: '3', numeroFactura: '0001-00001234', total: 1210, usuarioId: 'u1',
  items: [{ productoId: '7', cantidad: 10, costoUnitario: 100, vencimientos: [{ fecha: '2027-03-01', cantidad: 10 }] }],
  cargos: [{ concepto: 'Flete', monto: 300, conceptoId: null, crearConcepto: true }],
  medidasFicha: [], equivalenciasEscaneo: [],
} as unknown as CompraFormInputExtended

const con = (over: object) => huellaCompra({ ...COMPRA, ...over } as CompraFormInputExtended)
const igual = huellaCompra(COMPRA)

describe('huellaCompra: qué hace que sea la misma compra', () => {
  it('lo que va después del alta no la cambia: vencimientos, pallets, equivalencias', () => {
    expect(con({ items: [{ ...COMPRA.items[0], vencimientos: [{ fecha: '2027-04-01', cantidad: 10 }] }] })).toBe(igual)
    expect(con({ medidasFicha: [{ x: 1 }], equivalenciasEscaneo: [{ x: 1 }], clave: 'k' })).toBe(igual)
  })

  it('el concepto que se creó en el primer intento no la cambia', () => {
    expect(con({ cargos: [{ concepto: 'Flete', monto: 300, conceptoId: '9' }] })).toBe(igual)
  })

  it.each([
    ['la cantidad', { items: [{ ...COMPRA.items[0], cantidad: 11 }] }],
    ['el monto de un cargo', { cargos: [{ concepto: 'Flete', monto: 301 }] }],
    ['las notas', { notas: 'llegó tarde' }],
    ['el número', { numeroFactura: '0001-00001235' }],
  ])('cambiar %s es otra compra', (_que, over) => {
    expect(con(over)).not.toBe(igual)
  })
})

describe('las claves de una compra', () => {
  it('el mismo contenido repite la clave y otro lleva otra; mandarla la deja en duda', () => {
    const a = claveParaEnviar([], 'A')
    const b = claveParaEnviar(a.claves, 'B')
    expect(b.id).not.toBe(a.id)
    const otraVez = claveParaEnviar(sinDuda(b.claves, 'A'), 'A')
    expect(otraVez.id).toBe(a.id)
    expect(otraVez.claves.map(c => [c.huella, c.enDuda])).toEqual([['B', true], ['A', true]])
  })

  it('un rechazo saca la duda sólo de esa, y conserva la clave', () => {
    const { claves } = claveParaEnviar(claveParaEnviar([], 'A').claves, 'B')
    expect(sinDuda(claves, 'B').map(c => c.enDuda)).toEqual([true, false])
    expect(sinDuda(claves, 'B').map(c => c.id)).toEqual(claves.map(c => c.id))
  })

  it('guarda las últimas cinco', () => {
    let claves: ClaveDeCompra[] = []
    for (const h of 'ABCDEFG') claves = claveParaEnviar(claves, h).claves
    expect(claves.map(c => c.huella).join('')).toBe('CDEFG')
  })

  it('lo ilegible de un borrador se ignora', () => {
    const buena = { id: 'x', huella: 'h', enDuda: true }
    expect(leerClaves(undefined)).toEqual([])
    expect(leerClaves([null, {}, { id: '' }, buena])).toEqual([buena])
  })
})
