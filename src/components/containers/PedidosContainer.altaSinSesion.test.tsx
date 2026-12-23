/**
 * 02-3 de la auditoría del 22/12/2026: el alta en el minuto en que la sesión venció y
 * todavía no se renovó.
 *
 * El pedido salía sin token, el servidor contestaba «sin permiso» y, como eso es un NO
 * del servidor, la pantalla mostraba el error y no ofrecía guardarlo en el teléfono:
 * el pedido cargado delante del cliente se perdía. Acá el alta, la cola de IndexedDB y
 * el cliente de Supabase son los reales; se simula el servidor.
 *
 * El andamiaje de mocks es el de `PedidosContainer.altaEnDuda.test.tsx`.
 */
import { it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { dejarSesionEnElTelefono, instalarRed, limpiarRed, ponerNavegador, type Red } from '../../test/redDeSupabase'

const { notify } = vi.hoisted(() => ({
  notify: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

const emptyQuery = { data: [], isLoading: false, isFetching: false, refetch: vi.fn() }
const emptyMutation = { mutateAsync: vi.fn().mockResolvedValue({}), mutate: vi.fn(), isPending: false }

// `useCrearPedidoMutation` queda la real: es el alta que se prueba.
vi.mock('../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePedidosPaginatedQuery: () => ({ data: { pedidos: [], total: 0, totalPages: 1 }, isLoading: false, isFetching: false }),
  usePedidoStatsQuery: () => ({ data: undefined, isLoading: false }),
  EMPTY_PEDIDO_STATS_SUMMARY: {},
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
  useClientesOperativosQuery: () => emptyQuery,
  useProductosQuery: () => emptyQuery,
  useTransportistasQuery: () => emptyQuery,
  useUsuariosQuery: () => emptyQuery,
  useCrearClienteMutation: () => emptyMutation,
  useActualizarClienteMutation: () => emptyMutation,
  useDepositoCoords: () => ({ data: null }),
  useDestinoCoords: () => ({ data: null }),
  useCrearPedidoCambioEnRutaMutation: () => emptyMutation,
  useCompletarCambioParadaMutation: () => emptyMutation,
  useZonasEstandarizadasQuery: () => emptyQuery,
}))
vi.mock('../../hooks/queries/useRecorridoActivoQuery', () => ({ useRecorridoActivoQuery: () => ({ data: null }) }))
vi.mock('../../hooks/queries/usePoliticasComercialesQuery', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePoliticasComercialesQuery: () => ({
    politicas: { montoMinimoPedido: 0, modoMinimoPedido: 'cargo', montoEnvioGratis: 0, cargoEnvioPedido: 0 },
  }),
}))
vi.mock('../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({
    isAdmin: true, isEncargado: false, isPreventista: false, isTransportista: false, isDeposito: false,
    isOnline: true, authReady: true,
    user: { id: 'ana' }, perfil: { id: 'ana', rol: 'admin' },
  }),
}))
vi.mock('../../contexts/NotificationContext', () => ({ useNotification: () => notify }))
vi.mock('../../contexts/SucursalContext', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSucursal: () => ({ userId: 'ana', currentSucursalId: 1, sucursales: [], loading: false }),
}))
vi.mock('../../hooks/useResetOnSucursalChange', () => ({ useResetOnSucursalChange: () => undefined }))
vi.mock('../../hooks/useOptimizarRuta', () => ({
  useOptimizarRuta: () => ({ optimizar: vi.fn(), optimizando: false }),
  horarioParaRutear: () => null,
}))
vi.mock('../../hooks/useRegistrarGeolocalizacionPedido', () => ({
  useRegistrarGeolocalizacionPedido: () => ({ registrar: vi.fn() }),
}))
vi.mock('../../hooks/supabase/usePagos', () => ({
  usePagos: () => ({ registrarPago: vi.fn(), anularPago: vi.fn(), obtenerPagosPedido: vi.fn() }),
}))
vi.mock('../../hooks/usePromocionPedido', () => ({
  usePromocionPedido: () => ({
    datosPrecio: { cargando: [], fallaron: [], sinSenal: [] }, entradasDatosPrecio: [], reintentarDatosPrecio: () => {},
    preciosResueltos: new Map(), faltantes: [], faltantesBonificacion: [],
    promoResolucion: { bonificaciones: [], productosConPromo: new Set() },
    itemsFinales: [{ productoId: '7', cantidad: 10, precioUnitario: 1000 }],
    totalFinal: 10000, totalOriginal: 10000, ahorro: 0, hayDescuento: false,
    itemsConDescuentoCliente: [], totalConDescuentoCliente: 10000,
    combos: [], combosAplicados: [],
    lineasConCombos: [{ productoId: '7', cantidad: 10, precioUnitario: 1000 }],
    totalConCombos: 10000, ahorroCombos: 0,
    isLoading: false, moqMap: new Map(), minimosProducto: new Map(), violacionesMOQ: [],
  }),
}))
vi.mock('../vistas/VistaPedidos', () => ({
  default: ({ onNuevoPedido }: { onNuevoPedido?: () => void }) => (
    <button type="button" onClick={() => onNuevoPedido?.()}>Nuevo pedido</button>
  ),
}))
vi.mock('../modals/ModalPedido', () => ({
  default: (p: {
    onClienteChange: (id: string) => void
    onAgregarItem: (id: string, cantidad?: number, precio?: number) => void
    onGuardar: () => void
    onGuardarEnCola?: () => void
  }) => (
    <>
      {p.onGuardarEnCola && <button type="button" onClick={() => p.onGuardarEnCola?.()}>Guardar en el teléfono</button>}
      <button type="button" onClick={() => { p.onClienteChange('9'); p.onAgregarItem('7', 10, 1000) }}>Armar</button>
      <button type="button" onClick={() => p.onGuardar()}>Confirmar</button>
    </>
  ),
}))

let red: Red

// Cargar la pantalla la primera vez lleva mucho más que el test.
beforeAll(async () => {
  instalarRed()
  await import('./PedidosContainer')
  limpiarRed()
}, 300_000)

beforeEach(() => {
  vi.clearAllMocks()
  vi.resetModules()
  localStorage.clear()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  vi.setSystemTime(new Date('2026-12-22T10:00:00-03:00'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  red = instalarRed()
  ponerNavegador(true)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  limpiarRed()
})

async function pasar(segundos: number): Promise<void> {
  for (let i = 0; i < segundos; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000)
      await new Promise(resolve => { globalThis.setImmediate(resolve) })
    })
  }
}

/** Corre el reloj hasta que se cumpla, o hasta `segundos`. */
async function hasta(listo: () => boolean, segundos: number): Promise<void> {
  for (let i = 0; i < segundos && !listo(); i++) await pasar(1)
}

async function boton(nombre: string): Promise<HTMLElement> {
  await hasta(() => screen.queryByText(nombre) !== null, 10)
  return screen.getByText(nombre)
}

it('con la sesión vencida y sin renovar, el alta que no entra ofrece guardarse en el teléfono, y queda en la cola', async () => {
  dejarSesionEnElTelefono('ana', -3600)
  // La renovación no llega, lo demás sí: es la señal que va y viene.
  red.senalDeSesion = false
  const { supabase } = await import('../../lib/supabase')

  const { fijarUsuarioRequestIds } = await import('../../utils/requestIdPersistente')
  fijarUsuarioRequestIds('ana')
  const { clearAllData, getPendingOperations } = await import('../../lib/offlineDb')
  await clearAllData()
  const { default: PedidosContainer } = await import('./PedidosContainer')
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><PedidosContainer /></MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.click(await boton('Nuevo pedido'))
  fireEvent.click(await boton('Armar'))
  const confirmar = await boton('Confirmar')
  // La librería reintenta la renovación unos 25 segundos, se rinde y por un rato contesta
  // que no hay sesión sin volver a probar. Se confirma en ese rato, que es el del caso:
  // antes, el pedido espera a la renovación.
  let sinSesion = false
  void supabase.auth.getSession().then(({ data }) => { sinSesion = data.session === null })
  await hasta(() => sinSesion, 60)
  expect(sinSesion).toBe(true)
  fireEvent.click(confirmar)

  await hasta(() => notify.error.mock.calls.length > 0 || screen.queryByText('Guardar en el teléfono') !== null, 45)
  expect(notify.error.mock.calls).toEqual([])
  const guardar = await boton('Guardar en el teléfono')
  expect(red.de('crear_pedido_idempotente').filter(p => p.quien === 'ANONIMO')).toEqual([])

  fireEvent.click(guardar)
  await pasar(5)
  const cola = await getPendingOperations(10, 'ana', 1)
  expect(cola.map(op => op.payload)).toEqual([expect.objectContaining({ clienteId: '9', total: 10000 })])
}, 120_000)
