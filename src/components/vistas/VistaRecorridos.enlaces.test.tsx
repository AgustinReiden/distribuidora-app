/** 16-6: en el detalle de un recorrido, el cliente abre su ficha y el pedido lleva a ese pedido. */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('../../hooks/queries', () => ({ useDepositoCoords: () => null }))
vi.mock('../recorridos/PanelNoEntregados', () => ({ default: () => null }))
vi.mock('../MapaRuta', () => ({ default: () => null }))

import VistaRecorridos from './VistaRecorridos'

const RECORRIDO = {
  id: 'r1', estado: 'en_curso', total_pedidos: 1, pedidos_entregados: 0, total_facturado: 100, total_cobrado: 0,
  transportista: { nombre: 'Juan Reparto' },
  pedidos: [{ pedido_id: '1301', orden_entrega: 1, pedido: { id: 1301, estado: 'asignado', total: 100, cliente: { nombre_fantasia: 'Kiosco Inventado' } } }],
}

describe('VistaRecorridos — enlaces (16-6)', () => {
  it('ofrece la ficha y el pedido de cada parada', () => {
    render(
      <VistaRecorridos
        recorridos={[RECORRIDO] as never} loading={false} fechaSeleccionada="2020-01-01" estadisticas={null}
        onFechaChange={vi.fn()} onRefresh={vi.fn()}
      />,
    )
    expect(screen.getByRole('button', { name: 'Kiosco Inventado' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Pedido #1301' })).toHaveAttribute('href', '/pedidos?pedido=1301')
  })
})
