/**
 * «Se entregó» de una ruta que quedó abierta: la misma entrega de siempre, proponiendo el día de la
 * ruta. Las ventanas son las reales; lo mockeado es la base.
 */
import React from 'react'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PedidoDB } from '../../../types'
import { motivosDeTrabajoEnCurso } from '../../../utils/trabajoEnCurso'

const { cambiarEstado, completarCambio, cobrar, quien, caja, notify } = vi.hoisted(() => ({
  cambiarEstado: vi.fn(),
  completarCambio: vi.fn(),
  cobrar: vi.fn(),
  quien: { admin: true },
  /** El último día que se le cerró la caja al chofer, y desde cuándo se le puede cobrar. */
  caja: { cerrada: undefined as string | undefined, desde: undefined as string | undefined },
  notify: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}))
vi.mock('../../../hooks/queries', () => ({
  useCambiarEstadoMutation: () => ({ mutateAsync: cambiarEstado }),
  useCompletarCambioParadaMutation: () => ({ mutateAsync: completarCambio }),
  useTransportistasQuery: () => ({ data: [] }),
  useUsuariosQuery: () => ({ data: [] }),
  useControlRendicionCerradoQuery: () => ({ data: undefined }),
  useRendicionCerradaQuery: (fecha: string) => ({ data: fecha === caja.cerrada }),
}))
vi.mock('../../../hooks/queries/usePoliticasComercialesQuery', () => ({
  usePoliticasComercialesQuery: () => ({ politicas: { diasAtrasFechaPedido: 7 } }),
}))
vi.mock('../../../hooks/queries/useUltimaFechaCajaCerradaQuery', () => ({
  useFechaMinimaPago: () => caja.desde,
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

/**
 * Radix pone `pointer-events: none` en el body apenas monta el diálogo y habilita el contenido en el
 * dibujo siguiente: quien toca en el medio falla, y en el CI pasó. Se espera a que el botón reciba el puntero.
 */
const botonListo = async (nombre: string) => {
  const boton = await screen.findByRole('button', { name: nombre })
  await waitFor(() => expect(getComputedStyle(boton).pointerEvents).not.toBe('none'))
  return boton
}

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
  caja.cerrada = undefined
  caja.desde = undefined
  completarCambio.mockResolvedValue(1)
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
    await user.click(await botonListo('Confirmar'))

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

  it('si la caja de ese día ya está cerrada, dice el motivo del server', async () => {
    cambiarEstado.mockRejectedValue(new Error('La rendición de ese día ya está cerrada'))
    const user = userEvent.setup()
    render(<EntregaDeBoleta pedido={boleta({ estado_pago: 'pagado' })} fechaInicial="2026-12-15" onCerrar={vi.fn()} />)

    await user.click(await botonListo('Confirmar'))

    await waitFor(() => expect(notify.error).toHaveBeenCalledWith('La rendición de ese día ya está cerrada'))
    expect(notify.success).not.toHaveBeenCalled()
  })

  it('un canje se completa con la fecha de la ruta', async () => {
    const user = userEvent.setup()
    render(<EntregaDeBoleta pedido={boleta({ canal: 'cambio', total: 0 })} fechaInicial="2026-12-15" onCerrar={vi.fn()} />)

    await user.click(await botonListo('Confirmar'))

    await waitFor(() => expect(completarCambio).toHaveBeenCalledWith({
      pedidoId: '42', transportistaId: 't-1', fecha: '2026-12-15',
    }))
  })

  it('con la caja de hoy ya cerrada, el cobro queda en hoy y lo dice: nunca una fecha futura', async () => {
    caja.cerrada = '2026-12-16'
    caja.desde = '2026-12-17'
    render(<EntregaDeBoleta pedido={boleta()} fechaInicial="2026-12-15" onCerrar={vi.fn()} />)

    const entrega = await screen.findByLabelText('Fecha de la entrega')
    expect(screen.getByLabelText('Fecha del cobro')).toHaveValue('2026-12-16')
    // Lo dice el recuadro de la caja cerrada, y el botón que cobra queda apagado.
    expect(await screen.findByRole('alert')).toHaveTextContent('está cerrada hasta el 16/12/2026: su cobro se rechazaría')
    expect(screen.getByRole('button', { name: 'Entregar y registrar pago' })).toBeDisabled()

    fireEvent.change(entrega, { target: { value: '2026-12-14' } })
    expect(entrega).toHaveValue('2026-12-14')
    expect(screen.getByLabelText('Fecha del cobro')).toHaveValue('2026-12-16')
  })
})

describe('EntregaDeBoleta abierta un rato largo', () => {
  it('pasada la medianoche, la fecha elegida a mano queda como estaba', async () => {
    const ventana = () => <EntregaDeBoleta pedido={boleta({ estado_pago: 'pagado' })} onCerrar={vi.fn()} />
    const { rerender } = render(ventana())
    const fecha = await screen.findByLabelText('Fecha de entrega')
    fireEvent.change(fecha, { target: { value: '2026-12-14' } })

    // 00:02 del 17/12 en Argentina.
    vi.setSystemTime(new Date('2026-12-17T03:02:00Z'))
    rerender(ventana())

    expect(screen.getByLabelText('Fecha de entrega')).toHaveValue('2026-12-14')
  })

  it('mientras guarda la entrega y el cobro no se cierra, y la app sabe que hay un cobro en curso', async () => {
    let entregar: (v: unknown) => void = () => {}
    cambiarEstado.mockReturnValue(new Promise(ok => { entregar = ok }))
    const onCerrar = vi.fn()
    const user = userEvent.setup()
    render(<EntregaDeBoleta pedido={boleta()} onCerrar={onCerrar} />)

    const guardar = await botonListo('Entregar y registrar pago')
    await waitFor(() => expect(guardar).toBeEnabled())
    await user.click(guardar)
    await waitFor(() => expect(cambiarEstado).toHaveBeenCalled())
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(onCerrar).not.toHaveBeenCalled()
    expect(motivosDeTrabajoEnCurso()).toContain('alta o cobro en curso')

    entregar({})
    await waitFor(() => expect(onCerrar).toHaveBeenCalledTimes(1))
    expect(cobrar).toHaveBeenCalledTimes(1)
  })
})
