/**
 * El cartel de arriba de /pedidos cuenta sólo los pedidos atrasados (auditoría
 * 2026-12, punto 15-6). Contaba todo lo que no estaba entregado ni cancelado:
 * guardar uno para mañana lo hacía subir, y al estar siempre prendido el día que
 * uno fallaba de verdad no se notaba.
 *
 * Qué es «atrasado» lo decide la base (`atrasado` en cada pedido de
 * `jornada_preventista_detalle(NULL)`, `scripts/test-atrasados-preventista.sql`).
 * Acá se fija que el cartel usa ese dato, y que «Mis entregas», que lee la misma
 * lista, sigue mostrando todos los que están sin resolver.
 */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('../../../hooks/supabase/base', () => ({
  supabase: { rpc }, setErrorNotifier: vi.fn(), notifyError: vi.fn(), handleSupabaseError: vi.fn(),
}))
vi.mock('../../../lib/supabase', () => ({
  supabase: { rpc }, setSucursalHeader: vi.fn(), getSucursalHeader: vi.fn(() => null),
}))
vi.mock('../../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1 }) }))
vi.mock('../../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({ isAdmin: false, isEncargado: false, isPreventista: true, isTransportista: false }),
}))
// Los archivos de queries van directos: el índice arrastra toda la capa de datos.
vi.mock('../../../hooks/queries', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('../../../hooks/queries/useNoEntregadosQuery')),
  ...(await vi.importActual<Record<string, unknown>>('../../../hooks/queries/useJornadasPreventistaQuery')),
  useUsuariosByRolQuery: () => ({ data: [] }),
}))
vi.mock('../../../hooks/queries/usePedidosTrabadosQuery', () => ({
  usePedidosTrabadosQuery: () => ({ data: [], isLoading: false }),
}))

import AvisosPedidos from '../AvisosPedidos'
import VistaMisEntregas from '../../vistas/VistaMisEntregas'

const fila = (pedido_id: number, cliente: string, atrasado?: boolean) => ({
  pedido_id, cliente, monto: 1000, desenlace: 'pendiente', estado: 'pendiente', fecha_pedido: '2026-12-01',
  motivo_tipo: null, motivo_nota: null, transportista: null, salvedades: [],
  ...(atrasado === undefined ? {} : { atrasado }),
})

function responder(pendientes: unknown[]) {
  rpc.mockImplementation((nombre: string, args: { p_dia?: string | null }) => {
    if (nombre === 'jornada_preventista_detalle') return Promise.resolve({ data: args.p_dia == null ? pendientes : [], error: null })
    if (nombre === 'jornadas_preventista') {
      return Promise.resolve({
        data: {
          nombre: 'Vendedor de prueba', desde: '2026-12-01', hasta: '2026-12-14', dias: [],
          totales: { entregados: 0, rechazados: 0, pct_rechazo: 0, monto_rechazado: 0 },
          pendientes: { total: pendientes.length, monto: 1000 * pendientes.length, mas_viejo: '2026-12-01' },
        },
        error: null,
      })
    }
    return Promise.resolve({ data: null, error: null })
  })
}

function montar(ui: ReactNode) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
  return userEvent.setup()
}

beforeEach(() => { rpc.mockReset() })
afterEach(() => { vi.useRealTimers() })

describe('el cartel de atrasados', () => {
  it('de tres sin resolver, cuenta y muestra sólo los dos atrasados', async () => {
    responder([fila(1, 'Cliente vencido', true), fila(2, 'Cliente de mañana', false), fila(3, 'Cliente cerrado', true)])
    const user = montar(<AvisosPedidos enabled={false} onVolverAPendiente={vi.fn()} onSeEntrego={vi.fn()} onNoSeEntrego={vi.fn()} />)

    await user.click(await screen.findByRole('button', { name: '1 aviso: 2 atrasados' }))

    expect(screen.getByText('2 pedidos tuyos están atrasados')).toBeInTheDocument()
    expect(screen.getByText('Cliente vencido')).toBeInTheDocument()
    expect(screen.getByText('Cliente cerrado')).toBeInTheDocument()
    expect(screen.queryByText('Cliente de mañana')).not.toBeInTheDocument()
  })

  it('si ninguno está atrasado, no hay cartel', async () => {
    responder([fila(2, 'Cliente de mañana', false)])
    montar(<><AvisosPedidos enabled={false} onVolverAPendiente={vi.fn()} onSeEntrego={vi.fn()} onNoSeEntrego={vi.fn()} /><VistaMisEntregas /></>)

    // «Mis entregas» al lado prueba que la lista ya llegó: el cartel no está por falta de datos.
    expect(await screen.findByText('Cliente de mañana')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /aviso/ })).not.toBeInTheDocument()
  })

  // La pantalla puede publicarse antes que la migración: hasta que la base diga cuáles
  // están atrasados, se muestran todos, como hoy, en vez de callarse.
  it('si la base todavía no dice cuáles están atrasados, los muestra todos', async () => {
    responder([fila(1, 'Cliente vencido'), fila(2, 'Cliente de mañana')])
    montar(<AvisosPedidos enabled={false} onVolverAPendiente={vi.fn()} onSeEntrego={vi.fn()} onNoSeEntrego={vi.fn()} />)
    expect(await screen.findByRole('button', { name: '1 aviso: 2 atrasados' })).toBeInTheDocument()
  })

  // Un pedido pasa a estar atrasado sólo porque cambió el día: nadie toca nada que lo refresque.
  it('con la pantalla abierta de un día para el otro, el atrasado aparece solo', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    responder([fila(1, 'Cliente de hoy', false)])
    montar(<AvisosPedidos enabled={false} onVolverAPendiente={vi.fn()} onSeEntrego={vi.fn()} onNoSeEntrego={vi.fn()} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(1000) })
    expect(screen.queryByRole('button', { name: /aviso/ })).not.toBeInTheDocument()

    responder([fila(1, 'Cliente de hoy', true)])
    await act(async () => { await vi.advanceTimersByTimeAsync(15 * 60 * 1000) })
    expect(screen.getByRole('button', { name: '1 aviso: 1 atrasado' })).toBeInTheDocument()
  })
})

describe('«Mis entregas»', () => {
  it('sigue mostrando todos los que están sin resolver, atrasados o no', async () => {
    responder([fila(1, 'Cliente vencido', true), fila(2, 'Cliente de mañana', false)])
    montar(<VistaMisEntregas />)

    expect(await screen.findByText('2 pedidos siguen sin resolver')).toBeInTheDocument()
    expect(await screen.findByText('Cliente vencido')).toBeInTheDocument()
    expect(screen.getByText('Cliente de mañana')).toBeInTheDocument()
  })
})
