/**
 * Volver a /pedidos y encontrar la búsqueda y los filtros como estaban (16-2): el cableado del
 * container. El andamiaje de mocks es copia del de `PedidosContainer.statsFiltros.test.tsx`.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { FiltrosPedidosState } from '../../../types'

// `vi.mock` se hoistea arriba de todo: las factories no pueden capturar consts
// de este módulo, así que los spies viven en `vi.hoisted`.
const { invalidateQueries, rpc, supabaseStub, usePedidoStatsQuery, usePedidosPaginatedQuery, SUMMARY } = vi.hoisted(() => {
  const rpcFn = vi.fn()
  const PEDIDO_LISTA = { id: 42, cliente_id: '9', estado: 'pendiente', total: 1000, items: [], cliente: { id: '9', nombre_fantasia: 'Kiosco Sur' } }
  return {
    invalidateQueries: vi.fn(),
    rpc: rpcFn,
    supabaseStub: {
      rpc: rpcFn,
      from: vi.fn(() => ({ select: vi.fn(() => ({ data: [], error: null })) })),
      auth: {
        getSession: vi.fn(() => Promise.resolve({ data: { session: null } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      },
    },
    usePedidoStatsQuery: vi.fn((..._args: unknown[]) => ({ data: undefined, isLoading: false })),
    usePedidosPaginatedQuery: vi.fn((..._args: unknown[]) => ({
      data: { pedidos: [PEDIDO_LISTA], total: 1, totalPages: 1 }, isLoading: false, isFetching: false,
    })),
    SUMMARY: {
      pendientes: { count: 3, monto: 1000 },
      enPreparacion: { count: 4, monto: 2000 },
      enCamino: { count: 5, monto: 3000 },
      entregados: { count: 6, monto: 4000 },
      impagos: { count: 7, monto: 5000 },
      total: { count: 18, monto: 15000 },
      aproximado: false,
    },
  }
})

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return { ...actual, useQueryClient: () => ({ invalidateQueries, setQueryData: vi.fn(), getQueryData: vi.fn() }) }
})

vi.mock('../../../lib/supabase', () => ({
  supabase: supabaseStub,
  setSucursalHeader: vi.fn(),
  getSucursalHeader: vi.fn(() => null),
}))
vi.mock('../../../hooks/supabase/base', () => ({
  supabase: supabaseStub,
  setErrorNotifier: vi.fn(),
  notifyError: vi.fn(),
  handleSupabaseError: vi.fn(),
}))

const emptyQuery = { data: [], isLoading: false, isFetching: false, refetch: vi.fn() }
const emptyMutation = { mutateAsync: vi.fn().mockResolvedValue({}), mutate: vi.fn(), isPending: false }

// Se parte del barrel real y se pisan sólo los hooks que el container usa: así
// un hook nuevo no rompe este test con "No export is defined on the mock".
vi.mock('../../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePedidosPaginatedQuery,
  usePedidoStatsQuery,
  EMPTY_PEDIDO_STATS_SUMMARY: {},
  useCrearPedidoMutation: () => emptyMutation,
  useCambiarEstadoMutation: () => emptyMutation,
  useAsignarTransportistaMutation: () => emptyMutation,
  useQuitarPedidoDeRecorridosMutation: () => emptyMutation,
  useVolverPedidoAPendienteMutation: () => emptyMutation,
  useEntregasMasivasMutation: () => emptyMutation,
  useCancelarPedidoMutation: () => emptyMutation,
  useRevertirCancelacionMutation: () => emptyMutation,
  useCambiarClientePedidoMutation: () => emptyMutation,
  usePagosMasivosMutation: () => emptyMutation,
  useEntregaYPagoMasivosMutation: () => emptyMutation,
  usePedidosAsignadosQuery: () => emptyQuery,
  useClientesQuery: () => emptyQuery,
  useProductosQuery: () => emptyQuery,
  useTransportistasQuery: () => ({ ...emptyQuery, data: sesion.transportistas }),
  useUsuariosQuery: () => emptyQuery,
  useCrearClienteMutation: () => emptyMutation,
  useActualizarClienteMutation: () => emptyMutation,
  useDepositoCoords: () => ({ data: null }),
  useDestinoCoords: () => ({ data: null }),
  useCrearPedidoCambioEnRutaMutation: () => emptyMutation,
  useCompletarCambioParadaMutation: () => emptyMutation,
  useZonasEstandarizadasQuery: () => emptyQuery,
}))

vi.mock('../../../hooks/queries/useRecorridoActivoQuery', () => ({
  useRecorridoActivoQuery: () => ({ data: null }),
}))

// El rol se puede cambiar por test (WP-31, #717): admin por defecto, depósito
// para ver que el container le pasa isDeposito a la vista.
const auth = vi.hoisted(() => ({ deposito: false }))
const sesion = vi.hoisted(() => ({ sucursal: 1, transportistas: [] as Array<{ id: string; nombre: string }> }))
vi.mock('../../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({
    isAdmin: !auth.deposito, isEncargado: false, isPreventista: false, isTransportista: false, isDeposito: auth.deposito,
    user: { id: 'u1' }, perfil: { id: 'u1', rol: auth.deposito ? 'deposito' : 'admin' },
  }),
}))

vi.mock('../../../contexts/NotificationContext', () => ({
  useNotification: () => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}))

vi.mock('../../../contexts/SucursalContext', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSucursal: () => ({ currentSucursalId: sesion.sucursal, sucursales: [], loading: false }),
}))
// La exportación la carga antes de consultar: en frío, la librería entera no entraba en la espera del test.
vi.mock('../../../utils/excel', () => ({ createMultiSheetExcel: vi.fn(() => Promise.resolve()) }))
vi.mock('../../../hooks/useOfflineSync', () => ({ useOfflineSync: () => ({ isOnline: true, pendingCount: 0 }) }))
vi.mock('../../../hooks/useResetOnSucursalChange', () => ({ useResetOnSucursalChange: () => undefined }))
vi.mock('../../../hooks/useOptimizarRuta', () => ({
  useOptimizarRuta: () => ({ optimizar: vi.fn(), optimizando: false }),
  horarioParaRutear: () => null,
}))
vi.mock('../../../hooks/useRegistrarGeolocalizacionPedido', () => ({
  useRegistrarGeolocalizacionPedido: () => ({ registrar: vi.fn() }),
}))
vi.mock('../../../hooks/supabase/usePagos', () => ({
  usePagos: () => ({ registrarPago: vi.fn(), anularPago: vi.fn(), obtenerPagosPedido: vi.fn() }),
}))
vi.mock('../../../hooks/usePromocionPedido', () => ({
  usePromocionPedido: () => ({
    datosPrecio: { cargando: [], fallaron: [], sinSenal: [] }, entradasDatosPrecio: [], reintentarDatosPrecio: () => {},
    preciosResueltos: new Map(), faltantes: [], faltantesBonificacion: [],
    promoResolucion: { bonificaciones: [], productosConPromo: new Set() },
    itemsFinales: [], totalFinal: 0, totalOriginal: 0, ahorro: 0, hayDescuento: false,
    isLoading: false, moqMap: new Map(), minimosProducto: new Map(), violacionesMOQ: [],
  }),
}))

vi.mock('../../vistas/VistaPedidos', () => ({
  default: ({ busqueda, paginaActual, onFiltrosChange, onBusquedaChange, onPageChange, onLimpiarFiltros }: {
    busqueda: string
    paginaActual: number
    onFiltrosChange: (cambios: Partial<FiltrosPedidosState>) => void
    onBusquedaChange: (busqueda: string) => void
    onPageChange: (pagina: number) => void
    onLimpiarFiltros?: () => void
  }) => (
    <>
      <input aria-label="Buscar pedido" value={busqueda} onChange={(e) => onBusquedaChange(e.target.value)} />
      <p data-testid="pagina">{paginaActual}</p>
      <button type="button" onClick={() => onFiltrosChange({ estado: 'pendiente' })}>Sólo pendientes</button>
      <button type="button" onClick={() => onFiltrosChange({ transportistaId: '7' })}>Chofer 7</button>
      <button type="button" onClick={() => onPageChange(3)}>Página 3</button>
      {onLimpiarFiltros && <button type="button" onClick={onLimpiarFiltros}>Limpiar</button>}
    </>
  ),
}))

import PedidosContainer from '../PedidosContainer'
import { olvidarFiltrosRecordados } from '../../../hooks/useFiltrosRecordados'

function renderContainer(url = '/pedidos') {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const arbol = () => (
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[url]}><PedidosContainer /></MemoryRouter>
    </QueryClientProvider>
  )
  const r = render(arbol())
  return { ...r, repintar: () => r.rerender(arbol()) }
}

const ultima = () => {
  const [pagina, , filtros, busqueda] = usePedidosPaginatedQuery.mock.lastCall as unknown as [number, number, FiltrosPedidosState, string]
  return { pagina, filtros, busqueda }
}

beforeAll(async () => {
  await import('../../vistas/VistaPedidos')
}, 60_000)

beforeEach(() => {
  vi.clearAllMocks()
  olvidarFiltrosRecordados()
  auth.deposito = false
  sesion.sucursal = 1
  sesion.transportistas = []
  rpc.mockResolvedValue({ data: { success: true }, error: null })
})

/** Deja puestos un estado y una búsqueda, y se va de la pantalla. */
async function ponerFiltrosYSalir(user: ReturnType<typeof userEvent.setup>) {
  const vista = renderContainer()
  await user.click(await screen.findByRole('button', { name: 'Sólo pendientes' }))
  await user.type(screen.getByRole('textbox', { name: 'Buscar pedido' }), 'Kiosco')
  await waitFor(() => expect(ultima().busqueda).toBe('Kiosco'), { timeout: 5000 })
  vista.unmount()
  usePedidosPaginatedQuery.mockClear()
}

describe('PedidosContainer — la búsqueda y los filtros al volver (16-2)', () => {
  it('la primera consulta ya va con lo que había, sin pedir antes la lista entera', async () => {
    const user = userEvent.setup()
    await ponerFiltrosYSalir(user)

    renderContainer()
    expect(await screen.findByRole('textbox', { name: 'Buscar pedido' })).toHaveValue('Kiosco')
    const [, , filtros, busqueda] = usePedidosPaginatedQuery.mock.calls[0] as unknown as [number, number, FiltrosPedidosState, string]
    expect(filtros.estado).toBe('pendiente')
    expect(busqueda).toBe('Kiosco')
  })

  it('el pedido puntual manda sobre lo guardado y no lo cambia', async () => {
    const user = userEvent.setup()
    await ponerFiltrosYSalir(user)

    const puntual = renderContainer('/pedidos?pedido=42')
    await screen.findByRole('textbox', { name: 'Buscar pedido' })
    expect(ultima().filtros).toMatchObject({ pedidoId: '42', estado: 'todos', fechaDesde: null })
    expect(ultima().busqueda).toBe('')
    puntual.unmount()

    renderContainer()
    await screen.findByRole('textbox', { name: 'Buscar pedido' })
    expect(ultima().filtros.estado).toBe('pendiente')
    expect(ultima().busqueda).toBe('Kiosco')
  })

  it('«Limpiar» aparece cuando hay algo puesto y devuelve búsqueda y filtros a fábrica', async () => {
    const user = userEvent.setup()
    renderContainer()
    await screen.findByRole('textbox', { name: 'Buscar pedido' })
    expect(screen.queryByRole('button', { name: 'Limpiar' })).not.toBeInTheDocument()
    const fechaDesde = ultima().filtros.fechaDesde

    await user.type(screen.getByRole('textbox', { name: 'Buscar pedido' }), 'Kiosco')
    await user.click(screen.getByRole('button', { name: 'Sólo pendientes' }))
    await user.click(screen.getByRole('button', { name: 'Limpiar' }))

    expect(screen.getByRole('textbox', { name: 'Buscar pedido' })).toHaveValue('')
    await waitFor(() => expect(ultima().busqueda).toBe(''), { timeout: 5000 })
    expect(ultima().filtros).toMatchObject({ estado: 'todos', fechaDesde })
    expect(screen.queryByRole('button', { name: 'Limpiar' })).not.toBeInTheDocument()
  })

  it('«Limpiar» consulta ya limpio: nunca la búsqueda vieja sin filtros', async () => {
    const user = userEvent.setup()
    renderContainer()
    await user.click(await screen.findByRole('button', { name: 'Sólo pendientes' }))
    await user.type(screen.getByRole('textbox', { name: 'Buscar pedido' }), 'Kiosco')
    await waitFor(() => expect(ultima().busqueda).toBe('Kiosco'), { timeout: 5000 })
    usePedidosPaginatedQuery.mockClear()
    usePedidoStatsQuery.mockClear()

    await user.click(screen.getByRole('button', { name: 'Limpiar' }))

    expect(usePedidosPaginatedQuery.mock.calls.map(c => c[3])).not.toContain('Kiosco')
    expect(usePedidoStatsQuery.mock.calls.map(c => c[1])).not.toContain('Kiosco')
    // Lo que se tipea enseguida no resucita la búsqueda de antes.
    await user.type(screen.getByRole('textbox', { name: 'Buscar pedido' }), 'S')
    expect(usePedidosPaginatedQuery.mock.calls.map(c => c[3])).not.toContain('Kiosco')
  })

  it('al cambiar de sucursal vuelve a fábrica, a la página 1, y olvida lo guardado', async () => {
    const user = userEvent.setup()
    const vista = renderContainer()
    await user.click(await screen.findByRole('button', { name: 'Sólo pendientes' }))
    await user.click(screen.getByRole('button', { name: 'Página 3' }))

    sesion.sucursal = 2
    vista.repintar()
    await waitFor(() => expect(ultima().filtros.estado).toBe('todos'))
    expect(screen.getByTestId('pagina')).toHaveTextContent('1')
    vista.unmount()

    sesion.sucursal = 1
    renderContainer()
    await screen.findByRole('textbox', { name: 'Buscar pedido' })
    expect(ultima().filtros.estado).toBe('todos')
  })

  it('un chofer guardado que ya no está en la lista se suelta', async () => {
    const user = userEvent.setup()
    sesion.transportistas = [{ id: '7', nombre: 'Chofer Siete' }]
    const primera = renderContainer()
    await user.click(await screen.findByRole('button', { name: 'Chofer 7' }))
    expect(ultima().filtros.transportistaId).toBe('7')
    primera.unmount()

    sesion.transportistas = [{ id: '8', nombre: 'Chofer Ocho' }]
    renderContainer()
    await screen.findByRole('textbox', { name: 'Buscar pedido' })
    await waitFor(() => expect(ultima().filtros.transportistaId).toBe('todos'))
  })
})
