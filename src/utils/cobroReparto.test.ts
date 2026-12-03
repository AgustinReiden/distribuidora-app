/**
 * El espejo de `cobrar_en_reparto_impl` (#1699). Los casos son los del ensayo
 * `scripts/test-ola3-cobro-reparto.sql`: si cambia la regla del server, cambia acá.
 */
import { describe, it, expect } from 'vitest'
import { planCobroReparto } from './cobroReparto'

const ef = (monto: number) => ({ formaPago: 'efectivo', monto })
const tr = (monto: number) => ({ formaPago: 'transferencia', monto })

describe('planCobroReparto — el cobro en el reparto (#1699)', () => {
  it('A1 · contraboleta: $ 1.000 pagan la boleta anterior y la de hoy sigue debiendo', () => {
    const p = planCobroReparto([{ id: 'BA', falta: 1000 }], [{ id: 'HOY', falta: 500 }], [ef(1000)], 70)
    expect(p.quedaPorBoleta).toEqual({ BA: 0, HOY: 500 })
    expect(p.aFavor).toBe(0)
    expect(p.redondeo).toBe(0)
  })

  it('A2 · cobrar de más sin otra deuda: $ 700 sobre $ 500 dejan $ 200 a favor', () => {
    const p = planCobroReparto([{ id: 'B', falta: 500 }], [], [ef(700)], 70)
    expect(p.aFavor).toBe(200)
    expect(p.sobra).toEqual([{ formaPago: 'efectivo', monto: 200 }])
  })

  it('A3 · redondeo de más: $ 3.580 sobre $ 3.571 no dejan saldo', () => {
    const p = planCobroReparto([{ id: 'B', falta: 3571 }], [], [ef(3580)], 70)
    expect(p.pedazos).toEqual([{ boletaId: 'B', formaPago: 'efectivo', monto: 3571, redondeo: 9 }])
    expect(p.redondeo).toBe(9)
    expect(p.aFavor).toBe(0)
  })

  it('A4 y A6 · redondeo de menos, siempre (P7): $ 3.550 sobre $ 3.571 no dejan saldo', () => {
    const p = planCobroReparto([{ id: 'B', falta: 3571 }], [], [ef(3550)], 70)
    expect(p.pedazos).toEqual([{ boletaId: 'B', formaPago: 'efectivo', monto: 3571, redondeo: -21 }])
    expect(p.quedaDebiendo).toBe(0)
  })

  it('A5 · dos boletas y dos formas: la transferencia va primero y entera', () => {
    const p = planCobroReparto([{ id: 'VIEJA', falta: 1000 }, { id: 'HOY', falta: 2571 }], [], [ef(1550), tr(2000)], 70)
    expect(p.pedazos).toEqual([
      { boletaId: 'VIEJA', formaPago: 'transferencia', monto: 1000, redondeo: 0 },
      { boletaId: 'HOY', formaPago: 'transferencia', monto: 1000, redondeo: 0 },
      { boletaId: 'HOY', formaPago: 'efectivo', monto: 1571, redondeo: -21 },
    ])
  })

  it('A7 · fuera del margen queda debiendo', () => {
    expect(planCobroReparto([{ id: 'B', falta: 3571 }], [], [ef(3500)], 70).quedaDebiendo).toBe(71)
  })

  it('A8 · sin efectivo no hay redondeo: lo de más queda a favor y se avisa', () => {
    const p = planCobroReparto([{ id: 'B', falta: 3571 }], [], [tr(3580)], 70)
    expect(p.aFavor).toBe(9)
    expect(p.redondeoSinEfectivo).toBe(true)
  })

  it('A9 / P5 · lo de más paga por fecha las otras cobrables y el resto queda a favor', () => {
    const p = planCobroReparto([{ id: 'HOY', falta: 500 }], [{ id: 'VIEJA', falta: 300 }], [ef(1000)], 70)
    expect(p.quedaPorBoleta).toEqual({ HOY: 0, VIEJA: 0 })
    expect(p.aFavor).toBe(200)
  })

  it('A10 · con margen 0 no hay redondeo', () => {
    expect(planCobroReparto([{ id: 'B', falta: 3571 }], [], [ef(3580)], 0).aFavor).toBe(9)
  })

  it('A11 · $ 3.000 en efectivo y $ 580 por transferencia: la transferencia entera', () => {
    const p = planCobroReparto([{ id: 'B', falta: 3571 }], [], [ef(3000), tr(580)], 70)
    expect(p.pedazos).toEqual([
      { boletaId: 'B', formaPago: 'transferencia', monto: 580, redondeo: 0 },
      { boletaId: 'B', formaPago: 'efectivo', monto: 2991, redondeo: 9 },
    ])
  })

  it('A12 / B5 · el chofer no eligió la boleta de la parada y lo de más la paga', () => {
    const p = planCobroReparto([{ id: 'BV', falta: 800 }], [{ id: 'PARADA', falta: 500 }], [ef(1300)], 70)
    expect(p.quedaPorBoleta.PARADA).toBe(0)
  })

  it('PB1 · de más con otra deuda cobrable: los $ 9 van a la vieja y no hay redondeo', () => {
    const p = planCobroReparto([{ id: 'HOY', falta: 3571 }], [{ id: 'VIEJA', falta: 2000 }], [ef(3580)], 70)
    expect(p.redondeo).toBe(0)
    expect(p.quedaPorBoleta).toEqual({ HOY: 0, VIEJA: 1991 })
  })

  it('PB2 · de menos se redondea directo: el saldo a favor suelto no entra en la cuenta', () => {
    const p = planCobroReparto([{ id: 'B', falta: 3571 }], [], [ef(3550)], 70)
    expect(p.redondeo).toBe(-21)
    expect(p.pedazos).toEqual([{ boletaId: 'B', formaPago: 'efectivo', monto: 3571, redondeo: -21 }])
  })

  it('N3 · el redondeo de más va sobre el efectivo de una elegida; si el efectivo pagó sólo otras, queda a favor', () => {
    const p = planCobroReparto([{ id: 'HOY', falta: 500 }], [{ id: 'VIEJA', falta: 300 }], [tr(500), ef(309)], 70)
    expect(p.redondeo).toBe(0)
    expect(p.aFavor).toBe(9)
    expect(p.redondeoSinEfectivo).toBe(true)
  })

  it('de menos con una boleta sin efectivo en este cobro: no se redondea', () => {
    const p = planCobroReparto([{ id: 'A', falta: 3566 }, { id: 'B', falta: 5 }], [], [ef(3550)], 70)
    expect(p.redondeo).toBe(0)
    expect(p.quedaDebiendo).toBe(21)
    expect(p.redondeoSinEfectivo).toBe(true)
  })

  it('los centavos no se pierden', () => {
    const p = planCobroReparto([{ id: 'B', falta: 100.1 }], [], [ef(100.2)], 70)
    expect(p.pedazos[0]).toEqual({ boletaId: 'B', formaPago: 'efectivo', monto: 100.1, redondeo: 0.1 })
  })
})
