import { describe, expect, it } from 'vitest'
import { avisoMesDeLaNota, motivoFechaNotaCompra, pisoFechaNotaCompra } from './fechaNotaCompra'

describe('pisoFechaNotaCompra', () => {
  it.each([
    [3, '2026-12-03', '2026-11-01'],
    [3, '2026-12-04', '2026-12-01'],
    [3, '2027-01-02', '2026-12-01'],
    [0, '2026-12-01', '2026-12-01'],
    [30, '2027-03-30', '2027-02-01'],
    [30, '2027-03-31', '2027-03-01'],
  ])('con %i, el %s: desde el %s', (dias, hoy, piso) => {
    expect(pisoFechaNotaCompra(dias, hoy)).toBe(piso)
  })
})

describe('motivoFechaNotaCompra', () => {
  const encargado = { fechaCompra: '2026-10-05', diasMesAnterior: 3 }
  it.each([
    ['2026-12-10', '2026-12-20', null],
    ['2026-11-01', '2026-12-03', null],
    ['2026-11-30', '2026-12-04', /anterior al 01\/12\/2026.*hasta el día 3.*admin/],
    ['2026-10-31', '2026-12-03', /anterior al 01\/11\/2026/],
    ['2026-12-21', '2026-12-20', /posterior a hoy/],
    ['2026-10-04', '2026-12-20', /anterior a la de la compra \(05\/10\/2026\)/],
    ['', '2026-12-20', /Cargá la fecha/],
  ])('el encargado carga una del «%s» el %s', (fecha, hoy, esperado) => {
    const motivo = motivoFechaNotaCompra(fecha, encargado, hoy)
    if (esperado === null) expect(motivo).toBeNull()
    else expect(motivo).toMatch(esperado)
  })
  it('el admin, desde la fecha de la compra', () => {
    expect(motivoFechaNotaCompra('2026-10-05', { fechaCompra: '2026-10-05', diasMesAnterior: null }, '2026-12-20')).toBeNull()
  })
  it('la de hoy entra siempre, también si la compra tiene fecha de mañana (como en el server)', () => {
    expect(motivoFechaNotaCompra('2026-12-20', { fechaCompra: '2026-12-21', diasMesAnterior: 3 }, '2026-12-20')).toBeNull()
  })
  it('con 0 dice que sólo las de este mes', () => {
    expect(motivoFechaNotaCompra('2026-11-30', { diasMesAnterior: 0 }, '2026-12-01')).toMatch(/sólo se cargan las de este mes.*admin/)
  })
})

describe('avisoMesDeLaNota', () => {
  it('dice en qué mes resta, y el año si es otro', () => {
    expect(avisoMesDeLaNota('2026-11-28', '2026-12-03')).toBe('Esta nota resta en noviembre, no en este mes.')
    expect(avisoMesDeLaNota('2026-12-28', '2027-01-03')).toBe('Esta nota resta en diciembre de 2026, no en este mes.')
    expect(avisoMesDeLaNota('2026-12-01', '2026-12-03')).toBeNull()
  })
})
