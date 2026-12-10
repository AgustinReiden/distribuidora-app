import { describe, it, expect } from 'vitest'
import { describirRazon, describirRazonEquivalencia, erroresRazon, hayErroresRazon, leerRazon } from './razonCompra'

const t = (unidadesFactura: string, unidadesStock: string, etiqueta = '') => ({ unidadesFactura, unidadesStock, etiqueta })

describe('razonCompra (#1775)', () => {
  it('vacío es 1 a 1', () => {
    expect(hayErroresRazon(erroresRazon(t('', '')))).toBe(false)
    expect(leerRazon(t('', ''))).toEqual({ unidadesFactura: null, unidadesStock: null, etiqueta: null })
  })
  it('lee la razón y el rótulo', () => {
    expect(leerRazon(t('1', '12', ' caja '))).toEqual({ unidadesFactura: 1, unidadesStock: 12, etiqueta: 'caja' })
    expect(leerRazon(t('1.000', '1'))).toEqual({ unidadesFactura: 1000, unidadesStock: 1, etiqueta: null })
  })
  it('lo que la base rechaza va en rojo', () => {
    expect(erroresRazon(t('12', '12')).unidadesStock).toBeTruthy()
    expect(erroresRazon(t('0', '5')).unidadesFactura).toBeTruthy()
    expect(erroresRazon(t('1', '10000')).unidadesStock).toBeTruthy()
    expect(erroresRazon(t('1,5', '3')).unidadesFactura).toBeTruthy()
    expect(erroresRazon(t('1', '')).unidadesStock).toBeTruthy()
    expect(erroresRazon(t('', '3')).unidadesFactura).toBeTruthy()
    expect(erroresRazon(t('', '', 'caja')).etiqueta).toBeTruthy()
    expect(erroresRazon(t('1', '2', 'x'.repeat(31))).etiqueta).toBeTruthy()
    expect(hayErroresRazon(erroresRazon(t('9999', '1', 'x'.repeat(30))))).toBe(false)
  })
  it('describe la razón', () => {
    expect(describirRazon(null, null, null)).toBe('1 a 1')
    expect(describirRazon(1, 12, 'caja')).toBe('1 caja = 12 de stock')
    expect(describirRazon(12, 1, null)).toBe('12 de la factura = 1 de stock')
  })
  it('#1786: en una equivalencia del proveedor 1 y 1 vale (sin rótulo) y vacío es sin dato', () => {
    expect(hayErroresRazon(erroresRazon(t('1', '1'), { unoAUnoVale: true }))).toBe(false)
    expect(hayErroresRazon(erroresRazon(t('3', '3'), { unoAUnoVale: true }))).toBe(false)
    expect(erroresRazon(t('1', '1', 'unidad'), { unoAUnoVale: true }).etiqueta).toBe('1 a 1 no lleva rótulo: borralo')
    expect(erroresRazon(t('1', '1')).unidadesStock).toBeTruthy() // la ficha no cambia
    expect(leerRazon(t('1', '1'))).toEqual({ unidadesFactura: 1, unidadesStock: 1, etiqueta: null })
    expect(describirRazonEquivalencia(null, null, null)).toBe('Sin dato (la de la ficha)')
    expect(describirRazonEquivalencia(1, 1, null)).toBe('1 a 1')
    expect(describirRazonEquivalencia(1, 12, 'caja')).toBe('1 caja = 12 de stock')
  })
})
