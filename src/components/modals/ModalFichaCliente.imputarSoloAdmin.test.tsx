/**
 * #1728 (decisión del dueño 28/11): imputar a mano un saldo a favor a una boleta elegida es
 * sólo del admin; lo normal es que se impute solo (FIFO). El encargado, que sí registra pagos
 * desde la ficha, no ve «Imputar a pedido» ni en la pestaña Pagos ni en la de notas de crédito.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const { sesion } = vi.hoisted(() => ({ sesion: { rol: 'admin' } }))

vi.mock('../../hooks/supabase', () => ({
  useFichaCliente: () => ({ pedidosCliente: [], estadisticas: null, loading: false, refetch: vi.fn() }),
  usePagos: () => ({
    // Un pago a cuenta que quedó a favor (sin boleta).
    pagos: [{ id: 77, cliente_id: 303, pedido_id: null, monto: 500, forma_pago: 'efectivo', fecha: '2026-11-30' }],
    loading: false,
    errorPagos: false,
    fetchPagosCliente: vi.fn(),
    obtenerResumenCuenta: vi.fn().mockResolvedValue(null),
    eliminarPago: vi.fn(),
  }),
}))
vi.mock('../../lib/supabase', () => ({
  supabase: { rpc: vi.fn(), from: vi.fn(), auth: { getSession: vi.fn(), onAuthStateChange: vi.fn() } },
  setSucursalHeader: vi.fn(),
  getSucursalHeader: vi.fn(() => null),
}))
vi.mock('../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({ perfil: { id: 'u1', rol: sesion.rol } }),
}))
vi.mock('../../contexts/NotificationContext', () => ({
  useNotification: () => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}))
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}))
// La pestaña de NC, reducida a si la ficha le ofrece imputar.
vi.mock('./NotasCreditoVentaCliente', () => ({
  default: (props: { onImputar?: unknown }) => <p>{`NC imputar=${props.onImputar ? 'si' : 'no'}`}</p>,
}))

import ModalFichaCliente from './ModalFichaCliente'
import type { ClienteDB } from '../../types'

const CLIENTE = { id: '303', nombre_fantasia: 'CLIENTE CON SALDO', limite_credito: 0 } as unknown as ClienteDB

beforeEach(() => {
  vi.clearAllMocks()
  sesion.rol = 'admin'
})

describe('ModalFichaCliente — imputar a mano es del admin (#1728)', () => {
  it('el admin ve «Imputar a pedido» en el saldo a favor y en las notas de crédito', async () => {
    const user = userEvent.setup()
    render(<ModalFichaCliente cliente={CLIENTE} onClose={vi.fn()} onRegistrarPago={vi.fn()} />)
    await user.click(await screen.findByRole('button', { name: /Pagos/ }))
    expect(screen.getByRole('button', { name: 'Imputar a pedido' })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: /Notas de crédito/ }))
    expect(screen.getByText('NC imputar=si')).toBeTruthy()
  })

  it('el encargado no lo ve en ninguna de las dos', async () => {
    sesion.rol = 'encargado'
    const user = userEvent.setup()
    render(<ModalFichaCliente cliente={CLIENTE} onClose={vi.fn()} onRegistrarPago={vi.fn()} />)
    await user.click(await screen.findByRole('button', { name: /Pagos/ }))
    expect(screen.queryByRole('button', { name: 'Imputar a pedido' })).toBeNull()

    await user.click(screen.getByRole('button', { name: /Notas de crédito/ }))
    expect(screen.getByText('NC imputar=no')).toBeTruthy()
  })
})
