/** Cómo se le dice a la oficina qué fue una parada. */
import { describe, expect, it } from 'vitest'
import { boletaHoy, noDejado, paradaEnTexto, type CorreccionParaResolver } from './vueltaDelReparto'

const PRODUCTOS = { 11: 'Cola 2,25 L', 12: 'Agua 1,5 L' }
const parada = (no_entregado: CorreccionParaResolver['antes']['no_entregado']): CorreccionParaResolver['antes'] =>
  ({ resultado: 'entregado', motivo: null, no_entregado, cobro: { tipo: 'pago', metodos: [{ forma_pago: 'efectivo', monto: 36000 }] } })

it('cómo está hoy la boleta de la que no entró', () => {
  const hoy = (estado: string, debe: number): string => boletaHoy({ estado, total: 1000, debe }).replace('\u00a0', ' ')
  expect(hoy('asignado', 1000)).toBe('sin entregar y debe $ 1.000')
  expect(hoy('entregado', 400)).toBe('entregada y debe $ 400')
  expect(hoy('entregado', 0)).toBe('entregada y paga')
  expect(hoy('cancelado', 0)).toBe('cancelada')
})

describe('lo que no dejó', () => {
  it('dice qué producto y por qué: cambiar uno por otro no se lee igual', () => {
    expect(paradaEnTexto(parada([{ pedido_item_id: 11, cantidad: 2, motivo: 'rechazo' }]), PRODUCTOS)).toBe('Se entregó, menos 2 de Cola 2,25 L (no lo quiso): $ 36.000 en efectivo'.replace('$ ', '$\u00a0'))
    expect(noDejado([{ pedido_item_id: 12, cantidad: 2, motivo: 'roto' }], PRODUCTOS)).toBe('2 de Agua 1,5 L (roto)')
    expect(noDejado([{ pedido_item_id: 11, cantidad: 2, motivo: 'vencido' }, { pedido_item_id: 12, cantidad: 1, motivo: 'falto' }], PRODUCTOS)).toBe('2 de Cola 2,25 L (vencido) y 1 de Agua 1,5 L (faltó)')
  })
  it('si no dejó de dejar nada, no lo menciona; sin el nombre, lo dice igual', () => {
    expect(paradaEnTexto(parada([]), PRODUCTOS)).not.toMatch(/menos/)
    expect(noDejado([{ pedido_item_id: 99, cantidad: 3, motivo: 'rechazo' }], undefined)).toBe('3 de un producto (no lo quiso)')
  })
})
