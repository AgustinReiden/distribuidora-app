/**
 * El aviso de las rutas que quedaron abiertas, en Recorridos: a la vista aunque la pantalla esté en
 * otro día, y cada botón mira de nuevo la ruta antes de abrir su ventana (el aviso puede ser viejo:
 * otro usuario pudo marcar esa boleta y ponerla en la ruta de hoy).
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PedidoDB } from '../../../types'
import type { RutaAbierta } from '../../../utils/rutaAbierta'

const { rol, enPantalla, releer, recargar, recorridos, notify } = vi.hoisted(() => ({
  rol: { isAdmin: false, isEncargado: true },
  enPantalla: { rutas: [] as unknown[] },
  releer: vi.fn(),
  recargar: vi.fn(),
  // Estables, como en el hook real: con funciones nuevas en cada render, el container recarga sin parar.
  recorridos: { fetchRecorridosPorFecha: vi.fn(), getEstadisticasRecorridos: vi.fn() },
  notify: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

vi.mock('../../../lib/supabase', () => ({ supabase: { rpc: vi.fn() }, setSucursalHeader: vi.fn(), getSucursalHeader: vi.fn(() => null) }))
vi.mock('../../../hooks/supabase', () => ({
  useRecorridos: () => ({
    recorridos: [], loading: false, fetchRecorridosHoy: recargar, ...recorridos,
  }),
}))
vi.mock('../../../hooks/queries/useRutasAbiertasQuery', () => ({
  useRutasAbiertasQuery: (enabled: boolean) => ({ data: enabled ? enPantalla.rutas : undefined }),
  useReleerRutasAbiertas: () => releer,
}))
vi.mock('../../../hooks/useResetOnSucursalChange', () => ({ useResetOnSucursalChange: () => undefined }))
vi.mock('../../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({ ...rol, user: { id: 'u1' }, currentSucursalId: 1 }),
}))
vi.mock('../../../contexts/NotificationContext', () => ({ useNotification: () => notify }))
vi.mock('../../vistas/VistaRecorridos', () => ({ default: () => <p>Los recorridos del día</p> }))
vi.mock('../../pedidos/EntregaDeBoleta', () => ({
  default: ({ pedido, fechaInicial, onCerrar }: { pedido: PedidoDB; fechaInicial?: string; onCerrar: () => void }) => (
    <button type="button" onClick={onCerrar}>{`entrega ${pedido.id} ${pedido.estado_pago} ${fechaInicial}`}</button>
  ),
}))
vi.mock('../../pedidos/NoEntregaDeOficina', () => ({
  default: ({ pedido, onCerrar }: { pedido: PedidoDB; onCerrar: () => void }) => (
    <button type="button" onClick={onCerrar}>{`no entrega ${pedido.id}`}</button>
  ),
}))

import RecorridosContainer from '../RecorridosContainer'

const ruta = (id: string, estado_pago = 'pendiente'): RutaAbierta => ({
  id, fecha: '2026-12-15', chofer: 'Chofer Uno',
  boletas: [{ pedido: { id: '42', estado_pago } as unknown as PedidoDB, cliente: 'Kiosco de prueba' }],
})
const AVISO = 'La ruta de Chofer Uno del 15/12 quedó abierta 1 boleta sin marcar'
const SE = 'Se entregó: Kiosco de prueba'
const NO = 'No se entregó: Kiosco de prueba'

beforeEach(() => {
  vi.clearAllMocks()
  Object.assign(rol, { isAdmin: false, isEncargado: true })
  enPantalla.rutas = [ruta('7')]
  releer.mockResolvedValue([ruta('7')])
  recargar.mockResolvedValue(undefined)
  recorridos.fetchRecorridosPorFecha.mockResolvedValue(undefined)
  recorridos.getEstadisticasRecorridos.mockResolvedValue(null)
})

describe('RecorridosContainer · rutas que quedaron abiertas', () => {
  it('se ve, abre cada ventana con su boleta y al cerrar recarga los recorridos', async () => {
    const user = userEvent.setup()
    render(<RecorridosContainer />)
    expect(await screen.findByRole('heading', { name: AVISO })).toBeInTheDocument()
    await waitFor(() => expect(recargar).toHaveBeenCalled())
    recargar.mockClear()

    await user.click(screen.getByRole('button', { name: NO }))
    await user.click(await screen.findByRole('button', { name: 'no entrega 42' }))
    await waitFor(() => expect(recargar).toHaveBeenCalledTimes(1))

    await user.click(screen.getByRole('button', { name: SE }))
    await user.click(await screen.findByRole('button', { name: 'entrega 42 pendiente 2026-12-15' }))
    await waitFor(() => expect(recargar).toHaveBeenCalledTimes(2))
  })

  it('quien no es de la oficina no lo ve', async () => {
    Object.assign(rol, { isEncargado: false })
    render(<RecorridosContainer />)
    expect(await screen.findByText('Los recorridos del día')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: AVISO })).not.toBeInTheDocument()
  })

  it.each([
    ['ya no está en ninguna ruta vieja', []],
    ['está en otra ruta', [ruta('8')]],
  ])('si la boleta cambió (%s), no abre nada y lo dice', async (_caso, ahora) => {
    releer.mockResolvedValue(ahora)
    const user = userEvent.setup()
    render(<RecorridosContainer />)

    for (const nombre of [SE, NO]) {
      notify.warning.mockClear()
      await user.click(await screen.findByRole('button', { name: nombre }))
      await waitFor(() => expect(notify.warning).toHaveBeenCalledWith(expect.stringContaining('ya cambió')))
    }
    expect(screen.queryByRole('button', { name: /^(no )?entrega 42/ })).not.toBeInTheDocument()
  })

  it('si mientras tanto la cobraron, abre con la boleta como está ahora', async () => {
    releer.mockResolvedValue([ruta('7', 'pagado')])
    const user = userEvent.setup()
    render(<RecorridosContainer />)
    await user.click(await screen.findByRole('button', { name: SE }))
    expect(await screen.findByRole('button', { name: 'entrega 42 pagado 2026-12-15' })).toBeInTheDocument()
  })

  it('si no se pudo revisar, no abre nada y dice por qué', async () => {
    releer.mockRejectedValue(new Error('Sin conexión: probá de nuevo'))
    const user = userEvent.setup()
    render(<RecorridosContainer />)
    await user.click(await screen.findByRole('button', { name: NO }))
    await waitFor(() => expect(notify.error).toHaveBeenCalledWith('Sin conexión: probá de nuevo'))
    expect(screen.queryByRole('button', { name: 'no entrega 42' })).not.toBeInTheDocument()
  })
})
