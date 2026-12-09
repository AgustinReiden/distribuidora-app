/**
 * #1769: Recorridos dice la plata que entró y el redondeo aparte. Boleta de $ 3.571 cobrada
 * con $ 3.550 en efectivo (redondeo −21): «Efectivo $ 3.550 + Redondeo $ 21».
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('../../hooks/queries', () => ({ useDepositoCoords: () => null }))
vi.mock('../recorridos/PanelNoEntregados', () => ({ default: () => null }))
vi.mock('../MapaRuta', () => ({ default: () => null }))

import VistaRecorridos from './VistaRecorridos'
import { formatPrecio } from '../../utils/formatters'

const recorridos = [{
  id: '7',
  transportista_id: 't1',
  fecha: '2026-12-08',
  estado: 'completado',
  total_pedidos: 1,
  pedidos_entregados: 1,
  total_facturado: 3571,
  total_cobrado: 3571,
  transportista: { id: 't1', nombre: 'Rulo' },
  pedidos: [{
    orden_entrega: 1,
    estado_entrega: 'entregado',
    pedido: {
      id: '90', estado: 'entregado', estado_pago: 'pagado', total: 3571, monto_pagado: 3571,
      pagos: [{ forma_pago: 'efectivo', monto: 3571, redondeo: -21, de_saldo_a_favor: false, nota_credito_id: null }],
    },
  }],
}]

const plano = (t: string): string => t.replace(/\s+/g, ' ')
const texto = (): string => plano(document.body.textContent ?? '')

describe('VistaRecorridos — redondeo del cobro', () => {
  it('«Cobrado» es la plata que entró, con el redondeo aparte, y la parada lo detalla', () => {
    render(
      <VistaRecorridos
        recorridos={recorridos as never}
        onRefresh={vi.fn()}
        onFechaChange={vi.fn()}
        fechaSeleccionada="2026-12-08"
      />
    )
    expect(texto()).toContain(plano(`Efectivo ${formatPrecio(3550)} + Redondeo ${formatPrecio(21)}`))
    // Tarjeta de la ruta y resumen del día.
    expect(screen.getAllByText((_, el) => el?.tagName === 'P' && plano(el.textContent ?? '') === plano(formatPrecio(3550)))).toHaveLength(2)
    expect(screen.getAllByText((_, el) => el?.tagName === 'P' && plano(el.textContent ?? '') === plano(`+ Redondeo ${formatPrecio(21)}`))).toHaveLength(2)
  })

  it('las estadísticas por transportista también', async () => {
    const { default: userEvent } = await import('@testing-library/user-event')
    render(
      <VistaRecorridos
        recorridos={[]}
        onRefresh={vi.fn()}
        onFechaChange={vi.fn()}
        fechaSeleccionada="2026-12-08"
        estadisticas={{
          total: 1,
          porTransportista: [{
            transportista: { id: 't1', nombre: 'Rulo' }, recorridos: 1, pedidosTotales: 1, pedidosEntregados: 1,
            totalFacturado: 3571, totalCobrado: 3571, totalRedondeo: -21, distanciaTotal: 0,
          }],
        }}
      />
    )
    await userEvent.click(screen.getByRole('button', { name: /estadisticas/i }))
    expect(texto()).toContain(plano(`Cobrado: ${formatPrecio(3550)} + Redondeo ${formatPrecio(21)}`))
    expect(texto()).toContain(plano(`${formatPrecio(3550)}+ Redondeo ${formatPrecio(21)}Total cobrado`))
  })
})
