/**
 * #1760: un pedido con una salvedad vigente no se revierte ni se edita desde el front (avisa y no abre
 * nada), y el admin anula la salvedad desde el detalle del pedido (se abre el modal de anulación).
 *
 * Molde: `PedidosContainer.salvedadesOficina.test.tsx` (#1700), recortado.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { supabaseStub, notify } = vi.hoisted(() => {
  const rpcFn = vi.fn()
  return {

    // El objeto tiene que ser estable: el container lo mete en las deps de sus handlers.
    notify: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
    supabaseStub: {
      rpc: rpcFn,
      from: vi.fn(() => ({
        select: vi.fn(() => ({ data: [], error: null })),
        update: vi.fn(() => ({ eq: vi.fn(() => Promise.resolve({ error: null })) })),
      })),
      auth: {
        getSession: vi.fn(() => Promise.resolve({ data: { session: null } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      },
    },
  }
})

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return { ...actual, useQueryClient: () => ({ invalidateQueries: vi.fn(), setQueryData: vi.fn(), getQueryData: vi.fn() }) }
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

const PEDIDO = {
  id: 42,
  cliente_id: '9',
  estado: 'en_preparacion',
  total: 1000,
  items: [],
  cliente: { id: '9', nombre_fantasia: 'Kiosco Sur' },
}
const SALVEDAD_VIGENTE = { id: '7', motivo: 'producto_danado', cantidad_afectada: 2, monto_afectado: 200, estado_resolucion: 'pendiente', producto_id: '5' }
const SALVEDAD_ANULADA = { ...SALVEDAD_VIGENTE, id: '8', estado_resolucion: 'anulada' }

const emptyQuery = { data: [], isLoading: false, isFetching: false, refetch: vi.fn() }
const emptyMutation = { mutateAsync: vi.fn().mockResolvedValue({}), mutate: vi.fn(), isPending: false }
// Aparte, para poder hacer fallar una entrega.
const cambiarEstadoMutation = { mutateAsync: vi.fn().mockResolvedValue({}), mutate: vi.fn(), isPending: false }

vi.mock('../../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePedidosPaginatedQuery: () => ({ data: { pedidos: [PEDIDO], total: 1, totalPages: 1 }, isLoading: false, isFetching: false }),
  usePedidoStatsQuery: () => ({ data: undefined, isLoading: false }),
  EMPTY_PEDIDO_STATS_SUMMARY: {},
  useCrearPedidoMutation: () => emptyMutation,
  useCambiarEstadoMutation: () => cambiarEstadoMutation,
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
  useTransportistasQuery: () => emptyQuery,
  useUsuariosQuery: () => emptyQuery,
  useCrearClienteMutation: () => emptyMutation,
  useActualizarClienteMutation: () => emptyMutation,
  useDepositoCoords: () => ({ data: null }),
  useDestinoCoords: () => ({ data: null }),
  useCrearPedidoCambioEnRutaMutation: () => emptyMutation,
  useAplicarCambioParadaMutation: () => emptyMutation,
  useZonasEstandarizadasQuery: () => emptyQuery,
}))

vi.mock('../../../hooks/queries/useRecorridoActivoQuery', () => ({
  useRecorridoActivoQuery: () => ({ data: null }),
}))

vi.mock('../../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({
    isAdmin: true, isEncargado: false, isPreventista: false, isTransportista: false, isDeposito: false,
    user: { id: 'u1' }, perfil: { id: 'u1', rol: 'admin' },
  }),
}))

vi.mock('../../../contexts/NotificationContext', () => ({ useNotification: () => notify }))

vi.mock('../../../contexts/SucursalContext', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSucursal: () => ({ currentSucursalId: 1, sucursales: [], loading: false }),
}))
vi.mock('../../../hooks/useOfflineSync', () => ({ useOfflineSync: () => ({ isOnline: true, pendingCount: 0 }) }))
vi.mock('../../../hooks/useResetOnSucursalChange', () => ({ useResetOnSucursalChange: () => undefined }))
vi.mock('../../../hooks/useOptimizarRuta', () => ({
  useOptimizarRuta: () => ({
    loading: false, rutaOptimizada: null, error: null,
    optimizarRuta: vi.fn(), optimizarRutaMulti: vi.fn(), setRutaOptimizada: vi.fn(), limpiarRuta: vi.fn(),
  }),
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
  default: function VistaFalsa({ onDesmarcarEntregado, onEditarPedido, onAnularSalvedad }: {
    onDesmarcarEntregado?: (pedido: unknown) => void
    onEditarPedido?: (pedido: unknown) => void
    onAnularSalvedad?: (pedido: unknown, salvedad: unknown) => void
  }) {
    const conVigente = { ...PEDIDO, estado: 'entregado', salvedades: [SALVEDAD_ANULADA, SALVEDAD_VIGENTE] }
    const soloAnulada = { ...PEDIDO, estado: 'entregado', salvedades: [SALVEDAD_ANULADA] }
    return (
      <div>
        <button type="button" onClick={() => onDesmarcarEntregado?.(conVigente)}>Revertir con vigente</button>
        <button type="button" onClick={() => onEditarPedido?.(conVigente)}>Editar con vigente</button>
        <button type="button" onClick={() => onDesmarcarEntregado?.(soloAnulada)}>Revertir sólo anulada</button>
        <button type="button" onClick={() => onAnularSalvedad?.(conVigente, SALVEDAD_VIGENTE)}>Anular desde el pedido</button>
        <p>{onAnularSalvedad ? 'con anular' : 'sin anular'}</p>
      </div>
    )
  },
}))

import PedidosContainer from '../PedidosContainer'

function montar() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><PedidosContainer /></MemoryRouter>
    </QueryClientProvider>,
  )
}

const AVISO = 'Este pedido tiene 1 salvedad vigente: anulala primero desde el detalle del pedido o desde Salvedades.'

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('PedidosContainer — salvedades vigentes (#1760)', () => {
  it('revertir la entrega con una salvedad vigente avisa y no abre la confirmación', async () => {
    montar()
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Revertir con vigente' }))
    expect(notify.warning).toHaveBeenCalledWith(AVISO)
    expect(screen.queryByText('Revertir entrega')).not.toBeInTheDocument()
  })

  it('con sólo una anulada sí abre la confirmación de revertir', async () => {
    montar()
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Revertir sólo anulada' }))
    expect(notify.warning).not.toHaveBeenCalled()
    expect(await screen.findByText('Revertir entrega')).toBeInTheDocument()
  })

  it('editar con una salvedad vigente avisa y no abre la edición', async () => {
    montar()
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Editar con vigente' }))
    expect(notify.warning).toHaveBeenCalledWith(AVISO)
  })

  it('el admin anula la salvedad desde el pedido: se abre el modal de anulación', async () => {
    montar()
    expect(await screen.findByText('con anular')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Anular desde el pedido' }))
    expect(await screen.findByRole('heading', { name: 'Anular salvedad' })).toBeInTheDocument()
    expect(screen.getByText(/Cliente: Kiosco Sur/)).toBeInTheDocument()
  })
})
