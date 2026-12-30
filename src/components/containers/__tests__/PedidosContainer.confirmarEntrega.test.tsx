/**
 * «Confirmar entrega» y «Confirmar cambio/devolución» llevan campo de fecha (#804).
 *
 * LO QUE SE PROTEGE
 * -----------------
 * `handleMarcarEntregado` arma la confirmación con `campoFecha` porque lo
 * habitual es marcar hoy las entregas de ayer: con la fecha fija en hoy, la
 * rendición del día del reparto quedaba vacía y la del día que se cargó,
 * inflada. Pero el objeto que el container le pasa a `ModalConfirmacion` se
 * arma copiando campo por campo, y durante un tiempo se comió `campoFecha`: el
 * input no aparecía y la entrega quedaba siempre con la fecha de hoy.
 * `ModalConfirmacion` tiene sus propios tests del campo; lo que acá se fija es
 * que el CONTAINER se lo pase y que la fecha elegida llegue a `cambiarEstado`.
 *
 * El andamiaje de mocks es copia del de `PedidosContainer.statsFiltros.test.tsx`.
 * La vista se reemplaza por dos botones que disparan `onMarcarEntregado` con un
 * pedido pagado y con una parada de cambio; la confirmación es la real.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PedidoDB } from '../../../types'
import { fechaLocalISO } from '../../../utils/formatters'

// `vi.mock` se hoistea arriba de todo: las factories no pueden capturar consts
// de este módulo, así que los spies viven en `vi.hoisted`.
const { supabaseStub, cambiarEstado, completarCambioParada, notifyMock, PEDIDO_PAGADO, PEDIDO_CAMBIO, PEDIDO_CAMBIO_SIN_CHOFER, PEDIDO_SIN_CHOFER, PEDIDO_IMPAGO_SIN_CHOFER, CHOFERES } = vi.hoisted(() => {
  const rpcFn = vi.fn()
  return {
    supabaseStub: {
      rpc: rpcFn,
      from: vi.fn(() => ({ select: vi.fn(() => ({ data: [], error: null })) })),
      auth: {
        getSession: vi.fn(() => Promise.resolve({ data: { session: null } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      },
    },
    cambiarEstado: { mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false },
    completarCambioParada: { mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false },
    notifyMock: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
    PEDIDO_PAGADO: {
      id: 42, cliente_id: '9', estado: 'asignado', estado_pago: 'pagado', canal: 'app', total: 1000, items: [],
      transportista_id: 't-1',
      cliente: { id: '9', nombre_fantasia: 'Kiosco Sur' },
    },
    PEDIDO_CAMBIO: {
      id: 77, cliente_id: '9', estado: 'asignado', estado_pago: 'pagado', canal: 'cambio', total: 0, items: [],
      transportista_id: 't-1',
      cliente: { id: '9', nombre_fantasia: 'Kiosco Sur' },
    },
    // #1342: una parada de cambio sin chofer: el chofer sale de la confirmación.
    PEDIDO_CAMBIO_SIN_CHOFER: {
      id: 78, cliente_id: '9', estado: 'pendiente', estado_pago: 'pagado', canal: 'cambio', total: 0, items: [],
      transportista_id: null,
      cliente: { id: '9', nombre_fantasia: 'Kiosco Sur' },
    },
    // #1204: pendiente y sin chofer, como los que se entregaban desde la oficina.
    PEDIDO_SIN_CHOFER: {
      id: 55, cliente_id: '9', estado: 'pendiente', estado_pago: 'pagado', canal: 'app', total: 500, items: [],
      transportista_id: null,
      cliente: { id: '9', nombre_fantasia: 'Kiosco Sur' },
    },
    PEDIDO_IMPAGO_SIN_CHOFER: {
      id: 56, cliente_id: '9', estado: 'pendiente', estado_pago: 'pendiente', canal: 'app', total: 500, items: [],
      transportista_id: null,
      cliente: { id: '9', nombre_fantasia: 'Kiosco Sur' },
    },
    CHOFERES: [{ id: 't-1', nombre: 'Chofer Uno', rol: 'transportista' }],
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
  getSucursalHeader: vi.fn(() => 1),
}))

const emptyQuery = { data: [], isLoading: false, isFetching: false, refetch: vi.fn() }
const emptyMutation = { mutateAsync: vi.fn().mockResolvedValue({}), mutate: vi.fn(), isPending: false }

// Se parte del barrel real y se pisan sólo los hooks que el container usa: así
// un hook nuevo no rompe este test con "No export is defined on the mock".
vi.mock('../../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePedidosPaginatedQuery: () => ({
    data: { pedidos: [PEDIDO_PAGADO, PEDIDO_CAMBIO], total: 2, totalPages: 1 }, isLoading: false, isFetching: false,
  }),
  usePedidoStatsQuery: () => ({ data: undefined, isLoading: false }),
  EMPTY_PEDIDO_STATS_SUMMARY: {},
  useCrearPedidoMutation: () => emptyMutation,
  useCambiarEstadoMutation: () => cambiarEstado,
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
  useTransportistasQuery: () => ({ ...emptyQuery, data: CHOFERES }),
  useUsuariosQuery: () => emptyQuery,
  useCrearClienteMutation: () => emptyMutation,
  useActualizarClienteMutation: () => emptyMutation,
  useDepositoCoords: () => ({ data: null }),
  useDestinoCoords: () => ({ data: null }),
  useCrearPedidoCambioEnRutaMutation: () => emptyMutation,
  useCompletarCambioParadaMutation: () => completarCambioParada,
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

vi.mock('../../../contexts/NotificationContext', () => ({
  useNotification: () => notifyMock,
}))

vi.mock('../../../contexts/SucursalContext', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSucursal: () => ({ currentSucursalId: 1, sucursales: [], loading: false }),
}))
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
  usePagos: () => ({ registrarPago: vi.fn(), anularPago: vi.fn(), obtenerPagosPedido: vi.fn(), fetchPagosPedido: vi.fn().mockResolvedValue([]) }),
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

// La vista: botones que hacen lo que hacen los ítems «Marcar Entregado» y
// «Marcar en Preparacion» del ⋮.
vi.mock('../../vistas/VistaPedidos', () => ({
  default: ({ onMarcarEntregado, onMarcarEnPreparacion }: {
    onMarcarEntregado: (p: PedidoDB) => void
    onMarcarEnPreparacion: (p: PedidoDB) => void
  }) => (
    <>
      <button type="button" onClick={() => onMarcarEntregado(PEDIDO_PAGADO as unknown as PedidoDB)}>
        Entregar el pagado
      </button>
      <button type="button" onClick={() => onMarcarEntregado(PEDIDO_CAMBIO as unknown as PedidoDB)}>
        Entregar el cambio
      </button>
      <button type="button" onClick={() => onMarcarEntregado(PEDIDO_CAMBIO_SIN_CHOFER as unknown as PedidoDB)}>
        Entregar el cambio sin chofer
      </button>
      <button type="button" onClick={() => onMarcarEntregado(PEDIDO_SIN_CHOFER as unknown as PedidoDB)}>
        Entregar el sin chofer
      </button>
      <button type="button" onClick={() => onMarcarEntregado(PEDIDO_IMPAGO_SIN_CHOFER as unknown as PedidoDB)}>
        Entregar el impago sin chofer
      </button>
      <button type="button" onClick={() => onMarcarEnPreparacion(PEDIDO_PAGADO as unknown as PedidoDB)}>
        Preparar el pagado
      </button>
    </>
  ),
}))

import PedidosContainer from '../PedidosContainer'

function renderContainer() {
  // Provider real para los `useQuery` sueltos que quedan sin mockear;
  // `useQueryClient` sigue devolviendo el spy (ver el mock de arriba).
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><PedidosContainer /></MemoryRouter>
    </QueryClientProvider>,
  )
}

// Un día anterior a hoy y dentro del rango de la entrega (1598: el campo ya no acepta cualquier
// fecha vieja: el admin llega hasta 60 días atrás).
const AYER_DEL_REPARTO = (() => {
  const [y, m, d] = fechaLocalISO().split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d - 3)).toISOString().slice(0, 10)
})()

// La confirmación es lazy: la primera vez que se abre en la corrida, el import
// en frío se come casi todo el segundo por defecto de `findBy*`.
const ESPERA_MODAL = { timeout: 5000 }

beforeEach(() => {
  vi.clearAllMocks()
  cambiarEstado.mutateAsync.mockResolvedValue({})
  completarCambioParada.mutateAsync.mockResolvedValue({})
  supabaseStub.rpc.mockImplementation((fn: string) => Promise.resolve({ data: fn === 'ultima_fecha_caja_cerrada' ? null : { success: true }, error: null }))
})

describe('PedidosContainer — «Confirmar entrega» de un pedido pagado (#804)', () => {
  it('la confirmación muestra el campo de fecha, arrancando en hoy', async () => {
    const user = userEvent.setup()
    renderContainer()

    await user.click(await screen.findByRole('button', { name: 'Entregar el pagado' }))

    expect(await screen.findByRole('dialog', { name: 'Confirmar entrega' }, ESPERA_MODAL)).toBeInTheDocument()
    const fecha = screen.getByLabelText('Fecha de entrega')
    expect(fecha).toHaveValue(fechaLocalISO())
    expect(fecha).toHaveAttribute('max', fechaLocalISO())
    // 1598: y con el piso de la regla de la entrega (el admin de este test: 60 días atrás).
    const [y, m, d] = fechaLocalISO().split('-').map(Number)
    expect(fecha).toHaveAttribute('min', new Date(Date.UTC(y, m - 1, d - 60)).toISOString().slice(0, 10))
  })

  it('sin tocar la fecha, a cambiarEstado le llega la de hoy', async () => {
    const user = userEvent.setup()
    renderContainer()

    await user.click(await screen.findByRole('button', { name: 'Entregar el pagado' }))
    await screen.findByLabelText('Fecha de entrega', {}, ESPERA_MODAL)
    await user.click(screen.getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(cambiarEstado.mutateAsync).toHaveBeenCalledTimes(1))
    expect(cambiarEstado.mutateAsync).toHaveBeenCalledWith({
      pedidoId: 42, nuevoEstado: 'entregado', fechaEntrega: fechaLocalISO(),
    })
  })

  it('la fecha elegida llega a cambiarEstado', async () => {
    const user = userEvent.setup()
    renderContainer()

    await user.click(await screen.findByRole('button', { name: 'Entregar el pagado' }))
    const fecha = await screen.findByLabelText('Fecha de entrega', {}, ESPERA_MODAL)
    await user.clear(fecha)
    await user.type(fecha, AYER_DEL_REPARTO)
    await user.click(screen.getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(cambiarEstado.mutateAsync).toHaveBeenCalledTimes(1))
    expect(cambiarEstado.mutateAsync).toHaveBeenCalledWith({
      pedidoId: 42, nuevoEstado: 'entregado', fechaEntrega: AYER_DEL_REPARTO,
    })
  })
})

describe('PedidosContainer — «Confirmar cambio/devolución» de una parada de cambio (#804)', () => {
  it('la confirmación muestra el campo de fecha y la fecha elegida llega a la RPC del canje', async () => {
    const user = userEvent.setup()
    renderContainer()

    await user.click(await screen.findByRole('button', { name: 'Entregar el cambio' }))

    expect(await screen.findByRole('dialog', { name: 'Confirmar cambio/devolución' }, ESPERA_MODAL)).toBeInTheDocument()
    const fecha = screen.getByLabelText('Fecha de entrega')
    expect(fecha).toHaveValue(fechaLocalISO())
    await user.clear(fecha)
    await user.type(fecha, AYER_DEL_REPARTO)
    await user.click(screen.getByRole('button', { name: 'Confirmar' }))

    // #1677: el ajuste de stock y saldo y la entrega son UNA llamada (completar_cambio_de_parada);
    // ya no hay un cambiarEstado aparte para el canje.
    await waitFor(() => expect(completarCambioParada.mutateAsync).toHaveBeenCalledTimes(1))
    expect(completarCambioParada.mutateAsync).toHaveBeenCalledWith({
      pedidoId: '77', transportistaId: 't-1', fecha: AYER_DEL_REPARTO,
    })
    expect(cambiarEstado.mutateAsync).not.toHaveBeenCalled()
  })
})

describe('PedidosContainer — las otras confirmaciones siguen sin fecha (#804)', () => {
  it('«Marcar en preparación», abierta después de cancelar una entrega, no hereda el campo', async () => {
    const user = userEvent.setup()
    renderContainer()

    await user.click(await screen.findByRole('button', { name: 'Entregar el pagado' }))
    await screen.findByLabelText('Fecha de entrega', {}, ESPERA_MODAL)
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: 'Preparar el pagado' }))
    expect(await screen.findByRole('dialog', { name: 'Marcar en preparación' }, ESPERA_MODAL)).toBeInTheDocument()
    expect(screen.queryByLabelText('Fecha de entrega')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(cambiarEstado.mutateAsync).toHaveBeenCalledTimes(1))
    expect(cambiarEstado.mutateAsync).toHaveBeenCalledWith({ pedidoId: 42, nuevoEstado: 'en_preparacion' })
  })
})

describe('PedidosContainer — un pedido sin chofer pregunta quién lo repartió (#1204)', () => {
  // Ya pagado: no pasa por el cobro, así que la confirmación misma trae el
  // chofer y la fecha. Un solo paso.
  it('la confirmación trae el chofer y la fecha, y el chofer llega a cambiarEstado', async () => {
    const user = userEvent.setup()
    renderContainer()

    await user.click(await screen.findByRole('button', { name: 'Entregar el sin chofer' }))
    await screen.findByRole('dialog', { name: 'Confirmar entrega' }, ESPERA_MODAL)
    // Sin elegir, no hay entrega.
    expect(screen.getByRole('button', { name: 'Confirmar' })).toBeDisabled()
    await user.selectOptions(screen.getByLabelText('¿Quién lo repartió?'), 't-1')
    const fecha = screen.getByLabelText('Fecha de entrega')
    await user.clear(fecha)
    await user.type(fecha, AYER_DEL_REPARTO)
    await user.click(screen.getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(cambiarEstado.mutateAsync).toHaveBeenCalledTimes(1))
    expect(cambiarEstado.mutateAsync).toHaveBeenCalledWith({
      pedidoId: 55, nuevoEstado: 'entregado', fechaEntrega: AYER_DEL_REPARTO, transportistaId: 't-1',
    })
  })

  it('el retiro en depósito va sin chofer', async () => {
    const user = userEvent.setup()
    renderContainer()

    await user.click(await screen.findByRole('button', { name: 'Entregar el sin chofer' }))
    await screen.findByRole('dialog', { name: 'Confirmar entrega' }, ESPERA_MODAL)
    await user.selectOptions(screen.getByLabelText('¿Quién lo repartió?'), 'Retiró en depósito (sin chofer)')
    await user.click(screen.getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(cambiarEstado.mutateAsync).toHaveBeenCalledTimes(1))
    expect(cambiarEstado.mutateAsync).toHaveBeenCalledWith({
      pedidoId: 55, nuevoEstado: 'entregado', fechaEntrega: fechaLocalISO(), retiroDeposito: true,
    })
  })

  it('cancelar no entrega nada', async () => {
    const user = userEvent.setup()
    renderContainer()

    await user.click(await screen.findByRole('button', { name: 'Entregar el sin chofer' }))
    await screen.findByRole('dialog', { name: 'Confirmar entrega' }, ESPERA_MODAL)
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(cambiarEstado.mutateAsync).not.toHaveBeenCalled()
  })

  // Con saldo: el chofer se elige en la misma pantalla de cobro.
  it('con saldo, el modal de entrega pide el chofer en la misma pantalla', async () => {
    const user = userEvent.setup()
    renderContainer()

    await user.click(await screen.findByRole('button', { name: 'Entregar el impago sin chofer' }))
    await screen.findByRole('dialog', { name: 'Entregar Pedido #56' }, ESPERA_MODAL)
    expect(screen.getByLabelText('¿Quién lo repartió?')).toBeInTheDocument()
  })
})

// #1343: el canje se aplica (stock) antes de entregarse, y la RPC mira la rendición del
// chofer y el día de esa entrega: si ya fue controlada, no aplica nada (42501) y la
// entrega no se intenta. El chofer es el del pedido o el que se elige al confirmar.
describe('PedidosContainer — el cambio del canje mira la rendición de la entrega (#1343)', () => {
  const CONTROLADA = 'La rendición del 15/01/2026 de ese transportista ya fue controlada: no se aplicó el cambio. Un encargado o administrador tiene que reabrirla primero desde Rendiciones.'

  it('con chofer: si el server rechaza el cambio por el día controlado, no se entrega y se ve su mensaje', async () => {
    const { errorDeSupabase } = await import('../../../utils/errorDeSupabase')
    completarCambioParada.mutateAsync.mockRejectedValue(
      errorDeSupabase({ code: '42501', message: CONTROLADA, details: null, hint: null }, 'Sin conexión'))
    const user = userEvent.setup()
    renderContainer()

    await user.click(await screen.findByRole('button', { name: 'Entregar el cambio' }))
    const fecha = await screen.findByLabelText('Fecha de entrega', {}, ESPERA_MODAL)
    await user.clear(fecha)
    await user.type(fecha, AYER_DEL_REPARTO)
    await user.click(screen.getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(notifyMock.error).toHaveBeenCalledWith(expect.stringMatching(/15\/01\/2026.*no se aplicó el cambio/)))
    expect(completarCambioParada.mutateAsync).toHaveBeenCalledWith({
      pedidoId: '77', transportistaId: 't-1', fecha: AYER_DEL_REPARTO,
    })
    expect(cambiarEstado.mutateAsync).not.toHaveBeenCalled()
  })

  it('sin chofer: la RPC recibe el chofer elegido y el día, y con el día libre se entrega', async () => {
    const user = userEvent.setup()
    renderContainer()

    await user.click(await screen.findByRole('button', { name: 'Entregar el cambio sin chofer' }))
    await screen.findByRole('dialog', {}, ESPERA_MODAL)
    await user.selectOptions(screen.getByLabelText('¿Quién lo repartió?'), 't-1')
    await user.click(screen.getByRole('button', { name: 'Confirmar' }))

    // #1677: una sola llamada con el chofer elegido y el día; no hay cambiarEstado para el canje.
    await waitFor(() => expect(completarCambioParada.mutateAsync).toHaveBeenCalledTimes(1))
    expect(completarCambioParada.mutateAsync).toHaveBeenCalledWith({
      pedidoId: '78', transportistaId: 't-1', retiroDeposito: false, fecha: fechaLocalISO(),
    })
    expect(cambiarEstado.mutateAsync).not.toHaveBeenCalled()
    expect(notifyMock.error).not.toHaveBeenCalled()
  })

  it('sin chofer, con «retiró en depósito»: la RPC va con retiroDeposito y sin chofer', async () => {
    const user = userEvent.setup()
    renderContainer()

    await user.click(await screen.findByRole('button', { name: 'Entregar el cambio sin chofer' }))
    await screen.findByRole('dialog', {}, ESPERA_MODAL)
    await user.selectOptions(screen.getByLabelText('¿Quién lo repartió?'), 'Retiró en depósito (sin chofer)')
    await user.click(screen.getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(completarCambioParada.mutateAsync).toHaveBeenCalledTimes(1))
    expect(completarCambioParada.mutateAsync).toHaveBeenCalledWith({
      pedidoId: '78', transportistaId: null, retiroDeposito: true, fecha: fechaLocalISO(),
    })
    expect(cambiarEstado.mutateAsync).not.toHaveBeenCalled()
  })

  it('sin chofer: si el server rechaza el cambio, no se entrega', async () => {
    const { errorDeSupabase } = await import('../../../utils/errorDeSupabase')
    completarCambioParada.mutateAsync.mockRejectedValue(
      errorDeSupabase({ code: '42501', message: CONTROLADA, details: null, hint: null }, 'Sin conexión'))
    const user = userEvent.setup()
    renderContainer()

    await user.click(await screen.findByRole('button', { name: 'Entregar el cambio sin chofer' }))
    await screen.findByRole('dialog', {}, ESPERA_MODAL)
    await user.selectOptions(screen.getByLabelText('¿Quién lo repartió?'), 't-1')
    await user.click(screen.getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(notifyMock.error).toHaveBeenCalledWith(expect.stringMatching(/no se aplicó el cambio/)))
    expect(cambiarEstado.mutateAsync).not.toHaveBeenCalled()
  })
})

// #1342: si la entrega se cruza con la confirmación de esa rendición, el server la
// rechaza con 40001 para que se reintente. Lo que se ve es su mensaje, no un error crudo.
describe('PedidosContainer — la entrega que se cruza con una confirmación (#1342)', () => {
  it('muestra el mensaje del server: la rendición se está controlando, volvé a intentar', async () => {
    const { errorDeSupabase } = await import('../../../utils/errorDeSupabase')
    const MENSAJE = 'La rendición del 03/11/2026 de ese transportista se está controlando o editando en este momento: volvé a intentar en unos segundos.'
    cambiarEstado.mutateAsync.mockRejectedValue(
      errorDeSupabase({ code: '40001', message: MENSAJE, details: null, hint: null }, 'Sin conexión'))
    const user = userEvent.setup()
    renderContainer()

    await user.click(await screen.findByRole('button', { name: 'Entregar el pagado' }))
    await screen.findByLabelText('Fecha de entrega', {}, ESPERA_MODAL)
    await user.click(screen.getByRole('button', { name: 'Confirmar' }))

    await waitFor(() => expect(notifyMock.error).toHaveBeenCalledWith(MENSAJE))
  })
})
