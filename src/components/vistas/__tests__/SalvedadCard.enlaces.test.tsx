/** 16-6: en la tarjeta de una salvedad, el cliente abre su ficha y el pedido lleva a ese pedido. */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { SalvedadItemDBExtended } from '../../../types'

vi.mock('../../../lib/supabase', () => ({ supabase: {} }))

import { SalvedadCard } from '../VistaSalvedades'

const SALVEDAD = {
  id: '1', pedido_id: '1301', producto_nombre: 'Producto Inventado', cliente_nombre: 'Kiosco Inventado',
  motivo: 'faltante_stock', estado_resolucion: 'pendiente',
  cantidad_original: 3, cantidad_afectada: 1, cantidad_entregada: 2, monto_afectado: 100,
} as unknown as SalvedadItemDBExtended

const montar = (enlaces: boolean) => render(
  <SalvedadCard salvedad={SALVEDAD} onResolver={vi.fn()} onAnular={vi.fn()} puedeAnular={false} puedeResolver={false} enlaces={enlaces} />,
)

describe('SalvedadCard — enlaces (16-6)', () => {
  it('ofrece la ficha y el pedido, y tocar el pedido no despliega la tarjeta', async () => {
    const user = userEvent.setup()
    montar(true)
    expect(screen.getByRole('button', { name: 'Kiosco Inventado' })).toBeInTheDocument()
    const pedido = screen.getByRole('link', { name: 'Pedido #1301' })
    expect(pedido).toHaveAttribute('href', '/pedidos?pedido=1301')
    pedido.addEventListener('click', e => e.preventDefault())
    await user.click(pedido)
    expect(screen.queryByText('Original')).not.toBeInTheDocument()
  })

  it('sin permiso, los dos son texto', () => {
    montar(false)
    expect(screen.getByText('Kiosco Inventado')).toBeInTheDocument()
    expect(screen.getByText('Pedido #1301')).toBeInTheDocument()
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Kiosco Inventado' })).not.toBeInTheDocument()
  })
})
