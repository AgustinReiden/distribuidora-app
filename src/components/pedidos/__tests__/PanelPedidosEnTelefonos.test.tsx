import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import PanelPedidosEnTelefonos from '../PanelPedidosEnTelefonos'
import type { PedidoEnTelefono } from '../../../utils/telefonosSinEnviar'

const pedido = (n: number, p: Partial<PedidoEnTelefono> = {}): PedidoEnTelefono => ({
  cliente: `Kiosco ${n}`, total: 1000, creado: '2026-12-29T13:15:00Z', rechazado: false, motivo: null, productos: [], ...p,
})
const telefono = (pedidos: PedidoEnTelefono[]) => ({ id: 1, nombre: 'Juan', sin_mandar: pedidos.length, rechazados: 0, pedidos, informado_at: new Date().toISOString() })

describe('PanelPedidosEnTelefonos', () => {
  it('cada pedido va con sus productos, y dice que sin señal no puede avisar', () => {
    render(<PanelPedidosEnTelefonos telefonos={[telefono([pedido(1, { productos: [{ nombre: 'Yerba', cantidad: 10, regalo: false }, { nombre: 'Azúcar', cantidad: null, regalo: true }] })])]} />)
    expect(screen.getByText(/^Juan: 1 esperando\. El teléfono avisó recién\.$/)).toBeInTheDocument()
    expect(screen.getByText('10 × Yerba')).toBeInTheDocument()
    expect(screen.getByText('¿? × Azúcar (regalo)')).toBeInTheDocument()
    expect(screen.getByText(/sin señal no puede avisar/)).toBeInTheDocument()
  })

  it('con más de tres muestra tres y se abre', async () => {
    render(<PanelPedidosEnTelefonos telefonos={[telefono([1, 2, 3, 4, 5].map(n => pedido(n)))]} />)
    expect(screen.queryByText(/Kiosco 4/)).toBeNull()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Ver 2 más' }))
    expect(screen.getByText(/Kiosco 5/)).toBeInTheDocument()
  })

  it('sin ninguno no dibuja nada', () => {
    const { container } = render(<PanelPedidosEnTelefonos telefonos={[]} />)
    expect(container).toBeEmptyDOMElement()
  })
})
