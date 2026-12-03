/**
 * #1699 (PE, decisión del dueño 02/12): en la ficha, al lado de un cobro con redondeo, admin y encargado
 * ven «Quitar redondeo», que abre el modal del motivo. El preventista no lo ve.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const { sesion } = vi.hoisted(() => ({ sesion: { rol: 'admin' } }))

vi.mock('../../hooks/supabase', () => ({
  useFichaCliente: () => ({ pedidosCliente: [], estadisticas: null, loading: false, refetch: vi.fn() }),
  usePagos: () => ({
    // Un cobro del reparto: cancela $ 3.571 de la boleta y entraron $ 3.550 (redondeo −21).
    pagos: [{ id: 77, cliente_id: 303, pedido_id: 4625, monto: 3571, redondeo: -21, forma_pago: 'efectivo', fecha: '2026-12-02' }],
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
vi.mock('./ModalQuitarRedondeo', () => ({
  default: (props: { pagoId: string; redondeo: number }) => <p>{`modal quitar ${props.pagoId} ${props.redondeo}`}</p>,
}))

import ModalFichaCliente from './ModalFichaCliente'
import type { ClienteDB } from '../../types'

const CLIENTE = { id: '303', nombre_fantasia: 'CLIENTE', limite_credito: 0 } as unknown as ClienteDB

beforeEach(() => {
  vi.clearAllMocks()
  sesion.rol = 'admin'
})

describe('ModalFichaCliente — «Quitar redondeo» (#1699, PE)', () => {
  it('el encargado lo ve junto al cobro redondeado y abre el modal del motivo', async () => {
    sesion.rol = 'encargado'
    const user = userEvent.setup()
    render(<ModalFichaCliente cliente={CLIENTE} onClose={vi.fn()} onRegistrarPago={vi.fn()} />)
    await user.click(await screen.findByRole('button', { name: /Pagos/ }))
    expect(screen.getByText(/Redondeo: entró \$\s*3\.550,00/)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Quitar redondeo' }))
    expect(await screen.findByText('modal quitar 77 -21')).toBeTruthy()
  })

  it('el preventista no lo ve', async () => {
    sesion.rol = 'preventista'
    const user = userEvent.setup()
    render(<ModalFichaCliente cliente={CLIENTE} onClose={vi.fn()} onRegistrarPago={vi.fn()} />)
    await user.click(await screen.findByRole('button', { name: /Pagos/ }))
    expect(screen.queryByRole('button', { name: 'Quitar redondeo' })).toBeNull()
  })
})
