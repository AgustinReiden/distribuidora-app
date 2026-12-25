/**
 * «Se entregó» de una ruta que quedó abierta: la misma entrega de siempre, proponiendo el día de la
 * ruta. Las ventanas son las reales; lo mockeado es la base.
 */
import React from 'react'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PedidoDB } from '../../../types'

const { cambiarEstado, cobrar, quien, notify } = vi.hoisted(() => ({
  cambiarEstado: vi.fn(),
  cobrar: vi.fn(),
  quien: { admin: true },
  notify: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}))
vi.mock('../../../hooks/queries', () => ({
  useCambiarEstadoMutation: () => ({ mutateAsync: cambiarEstado }),
  useCompletarCambioParadaMutation: () => ({ mutateAsync: vi.fn() }),
  useTransportistasQuery: () => ({ data: [] }),
  useUsuariosQuery: () => ({ data: [] }),
  useControlRendicionCerradoQuery: () => ({ data: undefined }),
  useRendicionCerradaQuery: () => ({ data: undefined }),
}))
vi.mock('../../../hooks/queries/usePoliticasComercialesQuery', () => ({
  usePoliticasComercialesQuery: () => ({ politicas: { diasAtrasFechaPedido: 7 } }),
}))
vi.mock('../../../hooks/queries/useUltimaFechaCajaCerradaQuery', () => ({
  useFechaMinimaPago: () => undefined,
  useFechasMinimasPorCobrador: () => new Map(),
}))
vi.mock('../../../hooks/supabase/usePagos', () => ({
  usePagos: () => ({ registrarPagosBatch: cobrar, fetchPagosPedido: vi.fn().mockResolvedValue([]) }),
}))
vi.mock('../../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({ user: { id: 'yo' }, isAdmin: quien.admin, isEncargado: !quien.admin }),
}))
vi.mock('../../../contexts/NotificationContext', () => ({ useNotification: () => notify }))

import EntregaDeBoleta from '../EntregaDeBoleta'

// 10:00 del 16/12 en Argentina.
const AHORA = new Date('2026-12-16T13:00:00Z')

const boleta = (extra: Record<string, unknown> = {}) => ({
  id: 42, cliente_id: '9', estado: 'asignado', estado_pago: 'pendiente', canal: 'app', total: 500,
  transportista_id: 't-1', cliente: { nombre_fantasia: 'Kiosco de prueba' }, ...extra,
}) as unknown as PedidoDB

// Las ventanas se cargan diferidas: en frío tardan más que la espera de un test.
beforeAll(async () => {
  await Promise.all([
    import('../../modals/ModalConfirmacion'),
    import('../../modals/ModalPagoPedido'),
    import('../../modals/ModalQuienRepartio'),
  ])
}, 60_000)

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  vi.useFakeTimers({ toFake: ['Date'], now: AHORA })
  quien.admin = true
  cambiarEstado.mockResolvedValue({})
  cobrar.mockResolvedValue({ idempotentReplay: false })
})
afterEach(() => { vi.useRealTimers() })

describe('EntregaDeBoleta con la fecha de la ruta', () => {
  it('ya pagada: la propone, entrega ese día y avisa que terminó', async () => {
    const onCerrar = vi.fn()
    const user = userEvent.setup()
    render(<EntregaDeBoleta pedido={boleta({ estado_pago: 'pagado' })} fechaInicial="2026-12-15" onCerrar={onCerrar} />)

    expect(await screen.findByLabelText('Fecha de entrega')).toHaveValue('2026-12-15')
    await user.click(screen.getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(onCerrar).toHaveBeenCalled())
    expect(cambiarEstado).toHaveBeenCalledWith({ pedidoId: 42, nuevoEstado: 'entregado', fechaEntrega: '2026-12-15' })
  })

  it.each([
    [true, '2026-12-15'],
    [false, '2026-12-16'],
  ])('con saldo (admin: %s): entrega el día de la ruta y cobra con %s', async (admin, fechaCobro) => {
    quien.admin = admin
    render(<EntregaDeBoleta pedido={boleta()} fechaInicial="2026-12-15" onCerrar={vi.fn()} />)

    expect(await screen.findByLabelText('Fecha de la entrega')).toHaveValue('2026-12-15')
    expect(screen.getByLabelText('Fecha del cobro')).toHaveValue(fechaCobro)
  })

  it('sin chofer y ya pagada: la confirmación también propone el día de la ruta', async () => {
    render(
      <EntregaDeBoleta
        pedido={boleta({ estado_pago: 'pagado', transportista_id: null })}
        fechaInicial="2026-12-15"
        onCerrar={vi.fn()}
      />,
    )

    expect(await screen.findByLabelText('Fecha de entrega')).toHaveValue('2026-12-15')
  })

  it.each([
    ['ya pagada', { estado_pago: 'pagado' }, 'Fecha de entrega'],
    ['con saldo', {}, 'Fecha de la entrega'],
  ])('ruta más vieja que los días de la encargada (%s): no la cambia sola y lo dice', async (_caso, extra, campo) => {
    quien.admin = false
    render(<EntregaDeBoleta pedido={boleta(extra)} fechaInicial="2026-12-04" onCerrar={vi.fn()} />)

    expect(await screen.findByLabelText(campo)).toHaveValue('2026-12-04')
    expect(screen.getByRole('alert')).toHaveTextContent('la carga un admin')
  })

  it('sin fecha propuesta es hoy, como «Marcar Entregado»', async () => {
    render(<EntregaDeBoleta pedido={boleta({ estado_pago: 'pagado' })} onCerrar={vi.fn()} />)

    expect(await screen.findByLabelText('Fecha de entrega')).toHaveValue('2026-12-16')
  })
})
