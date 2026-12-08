import { describe, expect, it } from 'vitest'
import {
  cantidadInicialDeA,
  chocanConMinimo,
  chocanConPaso,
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

  it('el − no baja del piso (el mínimo de venta), y con paso el piso es un múltiplo', () => {
    expect(restarDeA(6, 3, 6)).toBe(6)
    expect(restarDeA(3, 3, 1)).toBe(3)
    expect(restarDeA(6, 3, 1)).toBe(3)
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

describe('venta de a N en la carga masiva por rubro (D1 y D3)', () => {
  const rubro = [
    { id: 1, nombre: 'A', cantidad_minima_venta: 4, venta_de_a: null },
    { id: 2, nombre: 'B', cantidad_minima_venta: 6, venta_de_a: 2 },
    { id: 3, nombre: 'C', cantidad_minima_venta: null, venta_de_a: 4 },
  ]

  it('un paso nuevo choca con los mínimos que no son múltiplos', () => {
    expect(chocanConPaso(rubro, 3).map(p => p.nombre)).toEqual(['A'])
    expect(chocanConPaso(rubro, 2).map(p => p.nombre)).toEqual([])
    expect(chocanConPaso(rubro, null)).toEqual([])
    expect(chocanConPaso(rubro, 1)).toEqual([])
  })

  it('un mínimo nuevo choca con los pasos que no lo dividen', () => {
    expect(chocanConMinimo(rubro, 6).map(p => p.nombre)).toEqual(['C'])
    expect(chocanConMinimo(rubro, 8).map(p => p.nombre)).toEqual([])
    expect(chocanConMinimo(rubro, 0)).toEqual([])
    expect(chocanConMinimo(rubro, null)).toEqual([])
  })
})
