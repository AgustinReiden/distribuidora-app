/** «Cuentas por Cobrar» del encargado: el mismo reporte del admin, de la sucursal activa (decisión del dueño, 29/12/2026). */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const { rpc, sucursal } = vi.hoisted(() => ({ rpc: vi.fn(), sucursal: { id: 1 } }))
vi.mock('../../../hooks/supabase/base', () => ({
  supabase: { rpc, from: () => { throw new Error('sin tablas') } }, notifyError: vi.fn(), setErrorNotifier: vi.fn(),
}))
vi.mock('../../../utils/paginacion', () => ({ traerTodo: () => Promise.resolve([]) }))
vi.mock('../../../hooks/queries', () => ({ useClienteQuery: () => ({ data: undefined }) }))
vi.mock('../../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: sucursal.id }) }))

import CuentasPorCobrarContainer from '../CuentasPorCobrarContainer'

const cliente = (id: number, nombre: string) => ({
  cliente: { id, nombre_fantasia: nombre, zona: 'Norte' }, totalDeuda: 1000, totalPagado: 0, saldoPendiente: 1000, limiteCredito: 0,
  creditoDisponible: 0, pedidosPendientes: 1, aging: { corriente: 1000, vencido30: 0, vencido60: 0, vencido90: 0 },
})

beforeEach(() => {
  sucursal.id = 1
  rpc.mockReset().mockResolvedValue({ data: { clientes: [cliente(1, 'Uno'), cliente(2, 'Dos'), cliente(3, 'Tres')] }, error: null })
})

describe('CuentasPorCobrarContainer', () => {
  it('tres clientes que deben $ 1.000 cada uno: $ 3.000, de la sucursal activa', async () => {
    render(<CuentasPorCobrarContainer />)
    expect(await screen.findByText('Dos')).toBeInTheDocument()
    expect(document.body.textContent).toMatch(/3\.000/)
    expect(rpc).toHaveBeenCalledWith('reporte_cuentas_por_cobrar', { p_sucursal_id: 1 })
  })

  it('si falla no dice que no hay deuda, y se puede reintentar', async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: 'boom' } })
    render(<CuentasPorCobrarContainer />)
    const reintentar = await screen.findByRole('button', { name: /Reintentar/ })
    expect(screen.queryByText(/No hay cuentas pendientes/)).toBeNull()
    await userEvent.click(reintentar)
    expect(await screen.findByText('Uno')).toBeInTheDocument()
  })

  it('al cambiar de sucursal no queda lo de la anterior', async () => {
    const { rerender } = render(<CuentasPorCobrarContainer />)
    await screen.findByText('Uno')
    rpc.mockResolvedValue({ data: { clientes: [cliente(9, 'Otra')] }, error: null })
    sucursal.id = 2
    rerender(<CuentasPorCobrarContainer />)
    expect(screen.queryByText('Uno')).toBeNull()
    expect(await screen.findByText('Otra')).toBeInTheDocument()
  })
})
