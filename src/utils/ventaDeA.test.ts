import { describe, expect, it } from 'vitest'
import {
  cantidadInicialDeA,
  errorDeVentaDeA,
  errorMinimoNoMultiplo,
  motivoVentaDeA,
  pasosDeProductos,
  restarDeA,
  sumarDeA,
} from './ventaDeA'

describe('venta de a N: el + y el − del carrito (#1774)', () => {
  it('de a 1 (sin paso) suma y resta de a uno, como siempre', () => {
    expect(sumarDeA(4, null)).toBe(5)
    expect(restarDeA(4, undefined, 1)).toBe(3)
    expect(restarDeA(1, null, 1)).toBe(1)
  })

  it('de a 3 suma y resta de a 3', () => {
    expect(sumarDeA(3, 3)).toBe(6)
    expect(restarDeA(9, 3, 3)).toBe(6)
  })

  it('desde una cantidad que no es múltiplo (un admin la tipeó) va al múltiplo de al lado, sin pasarse', () => {
    expect(sumarDeA(4, 3)).toBe(6)
    expect(restarDeA(5, 3, 3)).toBe(3)
  })

  it('el − no baja del piso (el mínimo de venta)', () => {
    expect(restarDeA(6, 3, 6)).toBe(6)
  })

  it('al agregar el producto entra con su mínimo o con un paso, lo que sea más', () => {
    expect(cantidadInicialDeA(null, null)).toBe(1)
    expect(cantidadInicialDeA(6, null)).toBe(6)
    expect(cantidadInicialDeA(null, 3)).toBe(3)
    expect(cantidadInicialDeA(6, 3)).toBe(6)
    expect(cantidadInicialDeA(2, 3)).toBe(3)
  })

  it('el motivo del rojo dice el paso', () => {
    expect(motivoVentaDeA(3)).toBe('Se vende de a 3')
  })
})

describe('venta de a N en la ficha (#1774)', () => {
  it('vacío, 0 y 1 son «de a 1»: no son error', () => {
    expect(errorDeVentaDeA(null)).toBeNull()
    expect(errorDeVentaDeA(0)).toBeNull()
    expect(errorDeVentaDeA(1)).toBeNull()
  })

  it('un entero de 2 a 99.999.999 se guarda; lo demás es error con su motivo', () => {
    expect(errorDeVentaDeA(12)).toBeNull()
    expect(errorDeVentaDeA(2.5)).toBe('La venta de a N es un número entero')
    expect(errorDeVentaDeA(-3)).toBe('La venta de a N no puede ser negativa')
    expect(errorDeVentaDeA(100_000_000)).toBe('La venta de a N va hasta 99.999.999')
  })

  it('D1: el mínimo tiene que ser múltiplo del paso', () => {
    expect(errorMinimoNoMultiplo(4, 3)).toBe('Se vende de a 3: el mínimo tiene que ser múltiplo de 3 (3, 6, 9…)')
    expect(errorMinimoNoMultiplo(6, 3)).toBeNull()
    expect(errorMinimoNoMultiplo(4, null)).toBeNull()
    expect(errorMinimoNoMultiplo(null, 3)).toBeNull()
    expect(errorMinimoNoMultiplo(0, 3)).toBeNull()
    expect(errorMinimoNoMultiplo(5, 1)).toBeNull()
  })

  it('el mapa de pasos sale de los productos, sólo con los que van de a más de 1', () => {
    const m = pasosDeProductos([
      { id: 1, venta_de_a: 3 },
      { id: '2', venta_de_a: null },
      { id: 3 },
      { id: 4, venta_de_a: 1 },
    ])
    expect([...m]).toEqual([['1', 3]])
  })
})
