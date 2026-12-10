import { describe, expect, it } from 'vitest'
import { errorDeReparto, partesDeMonto, partesTipeadas, repartoPorDefecto, textosDeReparto } from './repartoCompartido'

describe('repartoPorDefecto', () => {
  it('dos sucursales: 50 y 50', () => {
    expect(repartoPorDefecto([2, 1])).toEqual([
      { sucursal_id: 1, porcentaje: 50 },
      { sucursal_id: 2, porcentaje: 50 },
    ])
  })
  it('tres: el resto va a la de menor id', () => {
    expect(repartoPorDefecto([3, 1, 2]).map(p => p.porcentaje)).toEqual([33.34, 33.33, 33.33])
  })
  it('una sola: 100; ninguna: vacío', () => {
    expect(repartoPorDefecto([5])).toEqual([{ sucursal_id: 5, porcentaje: 100 }])
    expect(repartoPorDefecto([])).toEqual([])
  })
  it('siempre suma 100', () => {
    for (let n = 1; n <= 9; n++) {
      const ids = Array.from({ length: n }, (_, i) => i + 1)
      expect(errorDeReparto(repartoPorDefecto(ids))).toBeNull()
    }
  })
})

describe('errorDeReparto', () => {
  it('60/40 sirve', () => {
    expect(errorDeReparto([{ sucursal_id: 1, porcentaje: 60 }, { sucursal_id: 2, porcentaje: 40 }])).toBeNull()
  })
  it('33,34 + 33,33 + 33,33 sirve (sin errores de coma flotante)', () => {
    expect(errorDeReparto([33.34, 33.33, 33.33].map((porcentaje, i) => ({ sucursal_id: i, porcentaje })))).toBeNull()
  })
  it('una suma de 90 dice cuánto suma', () => {
    expect(errorDeReparto([{ sucursal_id: 1, porcentaje: 50 }, { sucursal_id: 2, porcentaje: 40 }]))
      .toBe('Los porcentajes suman 90 y tienen que sumar 100')
  })
  it('un % ilegible', () => {
    expect(errorDeReparto([{ sucursal_id: 1, porcentaje: null }, { sucursal_id: 2, porcentaje: 50 }])).toMatch(/no se entiende/)
  })
  it('fuera de 0 a 100', () => {
    expect(errorDeReparto([{ sucursal_id: 1, porcentaje: 120 }, { sucursal_id: 2, porcentaje: -20 }])).toBe('Cada porcentaje va de 0 a 100')
  })
  it('más de 2 decimales', () => {
    expect(errorDeReparto([{ sucursal_id: 1, porcentaje: 50.005 }, { sucursal_id: 2, porcentaje: 49.995 }])).toBe('Los porcentajes llevan hasta 2 decimales')
  })
  it('sin partes', () => {
    expect(errorDeReparto([])).not.toBeNull()
  })
})

describe('partesDeMonto', () => {
  it('50/50 de 1000', () => {
    expect(partesDeMonto(1000, repartoPorDefecto([1, 2])).map(p => p.monto)).toEqual([500, 500])
  })
  it('el centavo que sobra va a la de menor id con % > 0', () => {
    // 100,01 al 50/50: 50,005 y 50,005 → 50,01 y 50,01 por redondeo = 100,02; sobra un centavo que se resta
    const r = partesDeMonto(100.01, repartoPorDefecto([1, 2]))
    expect(r.reduce((s, p) => s + Math.round(p.monto * 100), 0)).toBe(10001)
    expect(r[0].monto).toBe(50)
    expect(r[1].monto).toBe(50.01)
  })
  it('tres partes de 100: 33,34 / 33,33 / 33,33', () => {
    expect(partesDeMonto(100, repartoPorDefecto([1, 2, 3])).map(p => p.monto)).toEqual([33.34, 33.33, 33.33])
  })
  it('una sucursal con 0 % no recibe el centavo', () => {
    const r = partesDeMonto(0.01, [
      { sucursal_id: 1, porcentaje: 0 },
      { sucursal_id: 2, porcentaje: 50 },
      { sucursal_id: 3, porcentaje: 50 },
    ])
    expect(r.map(p => p.monto)).toEqual([0, 0, 0.01])
  })
})

describe('partesTipeadas y textosDeReparto', () => {
  it('lee la coma decimal y marca lo ilegible como null', () => {
    expect(partesTipeadas([2, 1], { 1: '33,34', 2: 'abc' })).toEqual([
      { sucursal_id: 1, porcentaje: 33.34 },
      { sucursal_id: 2, porcentaje: null },
    ])
  })
  it('sin lo guardado: iguales; con lo guardado que coincide: eso', () => {
    expect(textosDeReparto([1, 2], null)).toEqual({ 1: '50', 2: '50' })
    expect(textosDeReparto([1, 2], [{ sucursal_id: 1, porcentaje: 60.5 }, { sucursal_id: 2, porcentaje: 39.5 }]))
      .toEqual({ 1: '60,5', 2: '39,5' })
  })
  it('lo guardado de otras sucursales no se usa', () => {
    expect(textosDeReparto([1, 2], [{ sucursal_id: 1, porcentaje: 100 }])).toEqual({ 1: '50', 2: '50' })
  })
})
