/**
 * 01-1 (auditoría del 22/12/2026): lo que llega tarde de un pedido no se muestra en otro.
 *
 * La carga de los pagos previos (`refreshPagosPedido`) y la del historial (`handleVerHistorial`)
 * guardaban lo que llegara, sin mirar qué pedido estaba abierto. Con señal lenta: se abre el 42, se
 * cierra, se abre el 43 y llega lo del 42. El cobro del 43 pasaba a decir «Ya pagado $ 800» y a
 * proponer $ 200 de $ 1.000. De la respuesta vieja se descarta todo: los pagos, el «cargando» y el
 * «falló»; si no, el 43 se da por cargado antes de tiempo o pierde su propio aviso de error.
 *
 * El andamiaje de mocks es copia del de `PedidosContainer.pagosPreviosFallaron.test.tsx`. Cada
 * consulta queda en espera hasta que el test la contesta, así el orden de llegada lo decide él.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { PedidoDB } from '../../../types'

// `vi.mock` se hoistea arriba de todo: las factories no pueden capturar consts
// de este módulo, así que los spies viven en `vi.hoisted`.
const { supabaseStub, cambiarEstado, completarCambioParada, notifyMock, fetchPagosPedido, eliminarPago, PEDIDO_A, PEDIDO_B, CHOFERES } = vi.hoisted(() => {
  const impago = (id: number) => ({
    id, cliente_id: '9', estado: 'asignado', estado_pago: 'pendiente', canal: 'app', total: 1000, items: [],
    transportista_id: 't-1',
    cliente: { id: '9', nombre_fantasia: 'Kiosco Sur' },
  })
  return {
    supabaseStub: {
      rpc: vi.fn(),
      from: vi.fn(),
      auth: {
        getSession: vi.fn(() => Promise.resolve({ data: { session: null } })),
        onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
      },
    },
    cambiarEstado: { mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false },
    completarCambioParada: { mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false },
    notifyMock: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
    fetchPagosPedido: vi.fn(),
    eliminarPago: vi.fn(),
    PEDIDO_A: impago(42),
    PEDIDO_B: impago(43),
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
    data: { pedidos: [PEDIDO_A, PEDIDO_B], total: 2, totalPages: 1 }, isLoading: false, isFetching: false,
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

vi.mock('../../../hooks/queries/useUltimaFechaCajaCerradaQuery', () => ({
  useFechaMinimaPago: () => undefined,
  useFechasMinimasPorCobrador: () => new Map(),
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
  usePagos: () => ({ registrarPago: vi.fn(), fetchPagosPedido, eliminarPago }),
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

// La vista: los botones que abren el cobro («Marcar Entregado» y «Registrar Pago») y el historial.
vi.mock('../../vistas/VistaPedidos', () => ({
  default: (p: Record<'onMarcarEntregado' | 'onAbrirPagoPedido' | 'onVerHistorial', (p: PedidoDB) => void>) => (
    <>
      {[PEDIDO_A, PEDIDO_B].map(pedido => (
        <div key={pedido.id}>
          <button type="button" onClick={() => p.onMarcarEntregado(pedido as unknown as PedidoDB)}>Entregar {pedido.id}</button>
          <button type="button" onClick={() => p.onAbrirPagoPedido(pedido as unknown as PedidoDB)}>Registrar pago {pedido.id}</button>
          <button type="button" onClick={() => p.onVerHistorial(pedido as unknown as PedidoDB)}>Historial {pedido.id}</button>
        </div>
      ))}
    </>
  ),
}))

import PedidosContainer from '../PedidosContainer'

// Los modales son lazy: el import en frío puede pasar los 5 s de setup.js con la máquina cargada.
const ESPERA = { timeout: 20000 }

/** Una consulta en espera: `clave` dice de qué pedido es y `contestar` la resuelve. */
interface EnEspera { clave: string; contestar: (v: unknown) => void; cortar: (e: unknown) => void }
let pagosEnEspera: EnEspera[] = []
let historialEnEspera: EnEspera[] = []
let nombresEnEspera: EnEspera[] = []

function enEspera(cola: EnEspera[], clave: string): Promise<unknown> {
  return new Promise((contestar, cortar) => { cola.push({ clave, contestar, cortar }) })
}
/** Contesta (o corta) una consulta y deja que la pantalla se pinte. */
async function llega(consulta: EnEspera, valor: unknown): Promise<void> {
  await act(async () => { consulta.contestar(valor); await new Promise(r => setTimeout(r, 0)) })
}
async function seCorta(consulta: EnEspera): Promise<void> {
  await act(async () => { consulta.cortar(new TypeError('Failed to fetch')); await new Promise(r => setTimeout(r, 0)) })
}

function renderContainer() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter><PedidosContainer /></MemoryRouter>
    </QueryClientProvider>,
  )
}
/** Toca un botón de la lista y espera la ventana de ese pedido y su consulta. */
async function abrir(boton: string, cola: () => EnEspera[]): Promise<EnEspera> {
  const antes = cola().length
  fireEvent.click(await screen.findByRole('button', { name: boton }, ESPERA))
  await screen.findByRole('dialog', { name: new RegExp(`#${boton.split(' ').pop()}\\b`) }, ESPERA)
  await waitFor(() => expect(cola().length).toBe(antes + 1), ESPERA)
  return cola()[antes]
}
async function cerrar(): Promise<void> {
  // El historial tiene dos: la X y el botón de abajo. Los dos cierran.
  fireEvent.click(screen.getAllByRole('button', { name: 'Cerrar' })[0])
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument(), ESPERA)
}
const ventana = (): HTMLElement => screen.getByRole('dialog')

beforeEach(() => {
  vi.clearAllMocks()
  pagosEnEspera = []
  historialEnEspera = []
  nombresEnEspera = []
  fetchPagosPedido.mockImplementation((id: string) => enEspera(pagosEnEspera, String(id)))
  eliminarPago.mockReset()
  supabaseStub.rpc.mockImplementation(() => Promise.resolve({ data: { success: true }, error: null }))
  supabaseStub.from.mockImplementation((tabla: string) => {
    let clave = ''
    const q: Record<string, unknown> = {}
    q.select = () => q
    q.order = () => q
    q.eq = (_columna: string, valor: unknown) => { clave = String(valor); return q }
    q.in = (_columna: string, valores: unknown[]) => { clave = valores.join(','); return q }
    q.then = (ok: (v: unknown) => unknown, mal: (e: unknown) => unknown) => {
      const respuesta = tabla === 'pedido_historial' ? enEspera(historialEnEspera, clave)
        : tabla === 'perfiles' ? enEspera(nombresEnEspera, clave)
          : Promise.resolve({ data: [], error: null })
      return respuesta.then(ok, mal)
    }
    return q
  })
})

// ---------------------------------------------------------------------------------------------
// El cobro
// ---------------------------------------------------------------------------------------------

const CARGANDO = 'Cargando pagos previos...'
const AVISO_FALLO = /No se pudieron cargar los pagos de esta boleta/
const pago = (id: string, pedido_id: string, monto: number) => ({
  id, pedido_id, cliente_id: '9', monto, forma_pago: 'efectivo', fecha: '2026-12-22',
  created_at: '2026-12-22T12:00:00Z', cobrado_por: 'u1',
})
const pagos = () => pagosEnEspera
const montoPropuesto = (): string => (screen.getAllByPlaceholderText('0.00')[0] as HTMLInputElement).value

/** El 43 está cargado, sin pagos: debe $ 1.000 y propone cobrar $ 1.000. */
function esperar43SinPagos(): void {
  expect(screen.queryByText(CARGANDO)).not.toBeInTheDocument()
  expect(screen.queryByText(AVISO_FALLO)).not.toBeInTheDocument()
  expect(screen.queryByText(/Pagos previos \(/)).not.toBeInTheDocument()
  expect(screen.getByText('Ya pagado').parentElement).toHaveTextContent(/\$\s*0,00/)
  expect(screen.getByText('Saldo pendiente').parentElement).toHaveTextContent(/\$\s*1\.000,00/)
  expect(montoPropuesto()).toMatch(/^1\.?000([.,]00)?$/)
}

describe('Cobro · los pagos de otro pedido no aparecen (01-1)', () => {
  describe.each([
    ['Entregar', 'Entregar'],
    ['Entregar', 'Registrar pago'],
    ['Registrar pago', 'Entregar'],
    ['Registrar pago', 'Registrar pago'],
  ])('«%s» el 42, cerrar, «%s» el 43', (primero, segundo) => {
    it('lo del 42 llega cuando el 43 ya cargó: el 43 no cambia', async () => {
      renderContainer()
      const del42 = await abrir(`${primero} 42`, pagos)
      await cerrar()
      const del43 = await abrir(`${segundo} 43`, pagos)
      await llega(del43, [])
      esperar43SinPagos()
      await llega(del42, [pago('p-42', '42', 800)])
      esperar43SinPagos()
    })

    it('lo del 42 llega mientras el 43 carga: el 43 sigue cargando y después muestra lo suyo', async () => {
      renderContainer()
      const del42 = await abrir(`${primero} 42`, pagos)
      await cerrar()
      const del43 = await abrir(`${segundo} 43`, pagos)
      await llega(del42, [pago('p-42', '42', 800)])
      expect(screen.getByText(CARGANDO)).toBeInTheDocument()
      expect(screen.queryByText(/Pagos previos \(/)).not.toBeInTheDocument()
      await llega(del43, [])
      esperar43SinPagos()
    })
  })

  it('si la carga del 42 falla tarde, el 43 no muestra el aviso ni frena el cobro', async () => {
    renderContainer()
    const del42 = await abrir('Registrar pago 42', pagos)
    await cerrar()
    const del43 = await abrir('Registrar pago 43', pagos)
    await llega(del43, [])
    await llega(del42, null)
    esperar43SinPagos()
  })

  it('si falló la carga del 43, lo que llega del 42 no le borra el aviso', async () => {
    renderContainer()
    const del42 = await abrir('Registrar pago 42', pagos)
    await cerrar()
    const del43 = await abrir('Registrar pago 43', pagos)
    await llega(del43, null)
    expect(screen.getByText(AVISO_FALLO)).toBeInTheDocument()
    await llega(del42, [pago('p-42', '42', 800)])
    expect(screen.getByText(AVISO_FALLO)).toBeInTheDocument()
    expect(screen.queryByText(/Pagos previos \(/)).not.toBeInTheDocument()
  })

  it('anular un pago del 42 y pasar al 43 antes de que termine: el 43 no se toca', async () => {
    let terminarAnulacion: () => void = () => {}
    eliminarPago.mockReturnValue(new Promise<void>(r => { terminarAnulacion = () => r() }))
    renderContainer()
    await llega(await abrir('Registrar pago 42', pagos), [pago('p-1', '42', 500), pago('p-2', '42', 300)])
    fireEvent.click(screen.getAllByRole('button', { name: 'Anular pago' })[0])
    expect(eliminarPago).toHaveBeenCalledWith('p-1')
    await cerrar()
    await llega(await abrir('Registrar pago 43', pagos), [])
    esperar43SinPagos()

    // Recién ahora termina la anulación y se recargan los pagos del 42.
    await act(async () => { terminarAnulacion(); await new Promise(r => setTimeout(r, 0)) })
    esperar43SinPagos()
    for (const recarga of pagosEnEspera.slice(2)) await llega(recarga, [pago('p-2', '42', 300)])
    esperar43SinPagos()
  })

  it('la misma boleta cerrada y vuelta a abrir: vale la última consulta, no la primera', async () => {
    renderContainer()
    const primera = await abrir('Registrar pago 42', pagos)
    await cerrar()
    const segunda = await abrir('Registrar pago 42', pagos)
    await llega(segunda, [pago('p-1', '42', 800)])
    await llega(primera, [])
    expect(screen.getByText(/Pagos previos \(1\)/)).toBeInTheDocument()
    expect(screen.getByText('Saldo pendiente').parentElement).toHaveTextContent(/\$\s*200,00/)
  })
})

describe('Cobro · lo que hoy anda (01-1)', () => {
  it.each(['Entregar', 'Registrar pago'])('«%s»: muestra los pagos de ese pedido y propone lo que falta', async (boton) => {
    renderContainer()
    const del42 = await abrir(`${boton} 42`, pagos)
    expect(screen.getByText(CARGANDO)).toBeInTheDocument()
    await llega(del42, [pago('p-1', '42', 800)])
    expect(screen.queryByText(CARGANDO)).not.toBeInTheDocument()
    expect(screen.getByText(/Pagos previos \(1\)/)).toBeInTheDocument()
    expect(montoPropuesto()).toMatch(/^200([.,]00)?$/)
  })

  it.each(['Entregar', 'Registrar pago'])('«%s»: lo del 42 llega con la ventana cerrada y el 43 no queda cargando', async (boton) => {
    renderContainer()
    const del42 = await abrir(`${boton} 42`, pagos)
    await cerrar()
    await llega(del42, [pago('p-42', '42', 800)])
    await llega(await abrir(`${boton} 43`, pagos), [])
    esperar43SinPagos()
  })

  it.each(['Entregar', 'Registrar pago'])('«%s»: lo del 42 no llega nunca y el 43 carga igual', async (boton) => {
    renderContainer()
    await abrir(`${boton} 42`, pagos)
    await cerrar()
    await llega(await abrir(`${boton} 43`, pagos), [])
    esperar43SinPagos()
  })

  it('tras un fallo, «Volver a cargar los pagos» los trae y saca el aviso', async () => {
    renderContainer()
    await llega(await abrir('Registrar pago 43', pagos), null)
    fireEvent.click(screen.getByRole('button', { name: 'Volver a cargar los pagos' }))
    await waitFor(() => expect(pagosEnEspera).toHaveLength(2))
    expect(pagosEnEspera[1].clave).toBe('43')
    await llega(pagosEnEspera[1], [])
    esperar43SinPagos()
  })

  it('anular un pago recarga los de esa boleta', async () => {
    eliminarPago.mockResolvedValue(undefined)
    renderContainer()
    await llega(await abrir('Registrar pago 42', pagos), [pago('p-1', '42', 800)])
    fireEvent.click(screen.getByRole('button', { name: 'Anular pago' }))
    await waitFor(() => expect(pagosEnEspera).toHaveLength(2))
    expect(pagosEnEspera[1].clave).toBe('42')
    await llega(pagosEnEspera[1], [])
    expect(screen.queryByText(/Pagos previos \(/)).not.toBeInTheDocument()
    expect(screen.queryByText(CARGANDO)).not.toBeInTheDocument()
    expect(screen.getByText('Saldo pendiente').parentElement).toHaveTextContent(/\$\s*1\.000,00/)
  })
})

// ---------------------------------------------------------------------------------------------
// El historial
// ---------------------------------------------------------------------------------------------

const historial = () => historialEnEspera
const cambios = (pedido: string, usuario_id: string | null = null) => ({
  data: [{
    id: Number(pedido), campo_modificado: 'notas', valor_anterior: '(sin notas)', valor_nuevo: `nota del ${pedido}`,
    created_at: '2026-12-22T12:00:00Z', usuario_id,
  }],
  error: null,
})
const FALLO = { data: null, error: { message: 'TypeError: Failed to fetch', details: '', hint: '', code: '' } }
const SIN_CAMBIOS = 'No hay cambios registrados para este pedido'
/** Sin lista, sin error y sin «no hay cambios»: la ventana está cargando. */
function esperarHistorialCargando(): void {
  expect(ventana()).not.toHaveTextContent(/nota del/)
  expect(ventana()).not.toHaveTextContent(SIN_CAMBIOS)
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
}

describe('Historial · los cambios de otro pedido no aparecen (01-1)', () => {
  /** Historial del 42, cerrar, historial del 43: las dos consultas quedan en espera. */
  async function abrirLosDos(): Promise<[EnEspera, EnEspera]> {
    renderContainer()
    const del42 = await abrir('Historial 42', historial)
    await cerrar()
    return [del42, await abrir('Historial 43', historial)]
  }

  it('lo del 42 llega cuando el 43 ya cargó: el 43 no cambia', async () => {
    const [del42, del43] = await abrirLosDos()
    await llega(del43, cambios('43'))
    expect(ventana()).toHaveTextContent('nota del 43')
    await llega(del42, cambios('42'))
    expect(ventana()).toHaveTextContent('nota del 43')
    expect(ventana()).not.toHaveTextContent('nota del 42')
  })

  it('lo del 42 llega mientras el 43 carga: el 43 sigue cargando y después muestra lo suyo', async () => {
    const [del42, del43] = await abrirLosDos()
    await llega(del42, cambios('42'))
    esperarHistorialCargando()
    await llega(del43, cambios('43'))
    expect(ventana()).toHaveTextContent('nota del 43')
  })

  it('lo del 42 se demora buscando los nombres de los usuarios: tampoco pisa al 43', async () => {
    renderContainer()
    await llega(await abrir('Historial 42', historial), cambios('42', 'u-42'))
    await waitFor(() => expect(nombresEnEspera).toHaveLength(1))
    await cerrar()
    await llega(await abrir('Historial 43', historial), cambios('43'))
    await llega(nombresEnEspera[0], { data: [{ id: 'u-42', nombre: 'Marta' }], error: null })
    expect(ventana()).toHaveTextContent('nota del 43')
    expect(ventana()).not.toHaveTextContent('nota del 42')
  })

  it.each([
    ['contesta con error', (c: EnEspera) => llega(c, FALLO)],
    ['se corta', seCorta],
  ])('si lo del 42 %s tarde, el 43 sigue mostrando sus cambios', async (_caso, falla) => {
    const [del42, del43] = await abrirLosDos()
    await llega(del43, cambios('43'))
    await falla(del42)
    expect(ventana()).toHaveTextContent('nota del 43')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('si lo del 42 falla mientras el 43 carga, el 43 no muestra el error', async () => {
    const [del42] = await abrirLosDos()
    await llega(del42, FALLO)
    esperarHistorialCargando()
  })
})

describe('Historial · lo que hoy anda (01-1)', () => {
  it('muestra los cambios con el nombre de quien los hizo', async () => {
    renderContainer()
    await llega(await abrir('Historial 42', historial), cambios('42', 'u-42'))
    await waitFor(() => expect(nombresEnEspera).toHaveLength(1))
    await llega(nombresEnEspera[0], { data: [{ id: 'u-42', nombre: 'Marta' }], error: null })
    expect(ventana()).toHaveTextContent('nota del 42')
    expect(ventana()).toHaveTextContent('Marta')
  })

  it('un pedido sin cambios lo dice', async () => {
    renderContainer()
    await llega(await abrir('Historial 42', historial), { data: [], error: null })
    expect(ventana()).toHaveTextContent(SIN_CAMBIOS)
  })

  it('tras un fallo, «Reintentar» trae los cambios de ese pedido', async () => {
    renderContainer()
    await llega(await abrir('Historial 43', historial), FALLO)
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }))
    await waitFor(() => expect(historialEnEspera).toHaveLength(2))
    expect(historialEnEspera[1].clave).toBe('43')
    await llega(historialEnEspera[1], cambios('43'))
    expect(ventana()).toHaveTextContent('nota del 43')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('lo del 42 no llega nunca y el 43 carga igual', async () => {
    renderContainer()
    await abrir('Historial 42', historial)
    await cerrar()
    await llega(await abrir('Historial 43', historial), cambios('43'))
    expect(ventana()).toHaveTextContent('nota del 43')
  })
})
