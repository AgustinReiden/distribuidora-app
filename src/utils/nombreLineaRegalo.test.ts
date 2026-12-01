import { describe, it, expect } from 'vitest'
import { nombreDeLaLinea, unidadDelRegalo, nombreSinConteo } from './nombreLineaRegalo'

describe('nombreDeLaLinea', () => {
  it('un regalo lleva el producto real (el sabor) con la unidad de la promo', () => {
    expect(nombreDeLaLinea({
      es_bonificacion: true,
      descripcion_regalo: '2 botellas Placer 1,5L',
      producto: { nombre: 'PLACER MULTIFRUTA 1,5 LT' },
    })).toBe('botellas PLACER MULTIFRUTA 1,5 LT')
  })
  it('un regalo sustituido nombra al sustituto, sin la marca', () => {
    expect(nombreDeLaLinea({
      es_bonificacion: true,
      descripcion_regalo: '1 Botellas Manaos Cola 3LT [Sustituido por: X]',
      producto: { nombre: 'MANAOS NARANJA 3 LT' },
    })).toBe('Botellas MANAOS NARANJA 3 LT')
  })
  it('sin unidad en la promo, el producto pelado', () => {
    expect(nombreDeLaLinea({ es_bonificacion: true, descripcion_regalo: '2 Granadina', producto: { nombre: 'GRANADINA' } })).toBe('GRANADINA')
  })
  it('sin producto cae a la descripción sin conteo', () => {
    expect(nombreDeLaLinea({ es_bonificacion: true, descripcion_regalo: '2 Botellas Placer', producto: null })).toBe('Botellas Placer')
  })
  it('una línea de venta es el nombre del producto', () => {
    expect(nombreDeLaLinea({ es_bonificacion: false, descripcion_regalo: 'x', producto: { nombre: 'Aceite' } })).toBe('Aceite')
    expect(nombreDeLaLinea({})).toBe('Producto')
  })
  it('helpers', () => {
    expect(nombreSinConteo('2 Botellas X')).toBe('Botellas X')
    expect(unidadDelRegalo('2 Botellas X [Sustituido por: Y]')).toBe('Botellas')
  })
})
