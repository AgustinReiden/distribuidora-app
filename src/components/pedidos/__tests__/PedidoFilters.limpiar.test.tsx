/** 16-2: «Limpiar» a la vista en la barra de /pedidos, sólo cuando hay algo puesto. */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import PedidoFilters from '../PedidoFilters'
import type { FiltrosPedidosState } from '../../../types'

const FILTROS: FiltrosPedidosState = {
  fechaDesde: null, fechaHasta: null, estado: 'todos', estadoPago: 'todos',
  transportistaId: 'todos', usuarioId: 'todos', busqueda: '', conSalvedad: 'todos',
}
const props = { busqueda: '', filtros: FILTROS, isAdmin: true, onBusquedaChange: vi.fn(), onFiltrosChange: vi.fn() }

describe('PedidoFilters — «Limpiar» (16-2)', () => {
  it('sin nada puesto no está', () => {
    render(<PedidoFilters {...props} />)
    expect(screen.queryByRole('button', { name: 'Limpiar' })).not.toBeInTheDocument()
  })

  it('con algo puesto está fuera del panel y avisa', async () => {
    const onLimpiar = vi.fn()
    render(<PedidoFilters {...props} busqueda="Kiosco" onLimpiar={onLimpiar} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Limpiar' }))
    expect(onLimpiar).toHaveBeenCalledTimes(1)
  })
})
