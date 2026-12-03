/**
 * #1699 (P1 del dueño, 02/12): la rendición muestra qué cobros tuvieron redondeo, de qué cliente y boleta,
 * cuánto de más o de menos, y el total.
 */
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import RedondeosDeRendicion from './RedondeosDeRendicion'

describe('RedondeosDeRendicion', () => {
  it('lista cada cobro redondeado con su cliente, su boleta y el total', () => {
    render(
      <RedondeosDeRendicion
        redondeos={{
          total: -12,
          cobros: [
            { pago_id: '1', pedido_id: '4625', cliente_id: '7', cliente: 'Kiosco Sur', redondeo: 9 },
            { pago_id: '2', pedido_id: '4630', cliente_id: '8', cliente: null, redondeo: -21 },
          ],
        }}
      />,
    )
    const caja = screen.getByTestId('redondeos-rendicion')
    expect(caja).toHaveTextContent(/Redondeos: 2 cobros, total −\$\s*12,00/)
    expect(caja).toHaveTextContent(/Kiosco Sur · boleta #4625: \+\$\s*9,00 de más/)
    expect(caja).toHaveTextContent(/Cliente #8 · boleta #4630: −\$\s*21,00 de menos/)
  })

  it('sin redondeos no muestra nada', () => {
    const { container } = render(<RedondeosDeRendicion redondeos={{ total: 0, cobros: [] }} />)
    expect(container).toBeEmptyDOMElement()
  })
})
