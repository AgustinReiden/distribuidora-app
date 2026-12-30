/** Espejo de la regla del server: la fecha de un cobro según el rol (decisión del dueño, 29/12/2026). */
import { describe, expect, it } from 'vitest'
import { errorDeFechaCobro, rangoFechaCobro } from './fechaCobro'

const hoy = '2026-12-31'
const encargado = { esAdmin: false, esEncargado: true, diasAtras: 3, hoy }

describe('la fecha de un cobro', () => {
  it.each([
    ['2026-12-31', true], ['2026-12-30', true], ['2026-12-28', true], // hoy, ayer, 3 días atrás
    ['2026-12-27', false], // 4 días atrás
    ['2027-01-01', false], // mañana
  ])('encargado, %s: %s', (fecha, entra) => {
    expect(errorDeFechaCobro({ ...encargado, fecha }) === null).toBe(entra)
  })

  it('el rechazo dice hasta cuántos días atrás', () => {
    expect(errorDeFechaCobro({ ...encargado, fecha: '2026-12-27' })).toMatch(/hasta 3 días atrás/)
  })

  it('con el número en 0 el encargado cobra sólo con hoy', () => {
    expect(errorDeFechaCobro({ ...encargado, diasAtras: 0, fecha: '2026-12-31' })).toBeNull()
    expect(errorDeFechaCobro({ ...encargado, diasAtras: 0, fecha: '2026-12-30' })).not.toBeNull()
  })

  it('el chofer y el preventista, sólo hoy, diga lo que diga el número', () => {
    const chofer = { ...encargado, esEncargado: false }
    expect(errorDeFechaCobro({ ...chofer, fecha: '2026-12-31' })).toBeNull()
    expect(errorDeFechaCobro({ ...chofer, fecha: '2026-12-30' })).not.toBeNull()
  })

  it('el admin, cualquiera que no sea futura', () => {
    const admin = { ...encargado, esAdmin: true, esEncargado: false }
    expect(errorDeFechaCobro({ ...admin, fecha: '2026-10-01' })).toBeNull()
    expect(errorDeFechaCobro({ ...admin, fecha: '2027-01-01' })).not.toBeNull()
  })

  it('los límites del calendario del encargado cruzan el mes', () => {
    expect(rangoFechaCobro({ ...encargado, hoy: '2027-01-02' })).toEqual({ min: '2026-12-30', max: '2027-01-02' })
  })
})
