import { describe, expect, it } from 'vitest'
import { efectivoDeBoleta, redondeoDeBoleta, redondeoDeRecorrido, textoRedondeo } from './redondeoCobrado'

const cobro = (monto: number, redondeo: number, extra: Record<string, unknown> = {}) => ({
  forma_pago: 'efectivo', monto, redondeo, de_saldo_a_favor: false, nota_credito_id: null, ...extra,
})

describe('redondeo del cobro (#1769)', () => {
  it('suma el redondeo de los cobros, con el signo de pagos.redondeo', () => {
    expect(redondeoDeBoleta([cobro(3571, -21), cobro(100, 9)])).toBe(-12)
    expect(redondeoDeBoleta(undefined)).toBe(0)
  })

  it('el efectivo de la boleta es la plata que entró (monto + redondeo), sin otras formas', () => {
    expect(efectivoDeBoleta([cobro(3571, -21), cobro(500, 0, { forma_pago: 'transferencia' })])).toBe(3550)
  })

  it('no cuenta el saldo a favor ni la nota de crédito aplicados', () => {
    const pagos = [cobro(10, -1, { de_saldo_a_favor: true }), cobro(10, -2, { nota_credito_id: 4 })]
    expect(redondeoDeBoleta(pagos)).toBe(0)
    expect(efectivoDeBoleta(pagos)).toBe(0)
  })

  it('de la ruta, con el mismo corte que total_cobrado: parada viva, pedido entregado y sin VB', () => {
    const pedido = (estado: string, tipo = 'ZZ') => ({ estado, tipo_factura: tipo, pagos: [cobro(100, -5)] })
    expect(redondeoDeRecorrido([
      { estado_entrega: 'entregado', pedido: pedido('entregado') },
      { estado_entrega: 'no_entregado', pedido: pedido('entregado') },
      { estado_entrega: 'pendiente', pedido: pedido('asignado') },
      { estado_entrega: 'entregado', pedido: pedido('entregado', 'VB') },
    ])).toBe(-5)
  })

  it('el texto suma lo que falta para llegar a lo cancelado', () => {
    expect(textoRedondeo(-21, (n) => `$${n}`)).toBe('+ Redondeo $21')
    expect(textoRedondeo(9, (n) => `$${n}`)).toBe('− Redondeo $9')
  })
})
