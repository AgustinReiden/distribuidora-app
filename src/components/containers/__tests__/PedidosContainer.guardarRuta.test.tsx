/**
 * «Ruta guardada» sólo cuando se guardó, y una salida cuando el optimizador falla (03-2 y 03-5
 * de la auditoría de punta a punta, 22/12).
 *
 * El resultado aparecía apenas contestaba el optimizador, antes de guardar: con la señal cortada
 * al guardar, la ventana quedaba en verde, con los botones de imprimir, y la ruta no existía. Y si
 * el optimizador fallaba no había forma de armar la ruta.
 *
 * El hook es el de verdad: lo simulado es la edge function (`invoke`) y la RPC que guarda.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { rpc, invoke, supabaseStub, invalidar, notify } = vi.hoisted(() => {
  const rpcFn = vi.fn()
  const invokeFn = vi.fn()
  return {
    rpc: rpcFn,
    invalidar: vi.fn(),
    notify: { error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() },
    invoke: invokeFn,
    supabaseStub: {
      rpc: rpcFn,
      functions: { invoke: invokeFn },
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

// El cliente tiene que ser estable: el container lo mete en las deps de sus handlers.
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  const cliente = { invalidateQueries: invalidar, setQueryData: vi.fn(), getQueryData: vi.fn() }
  return { ...actual, useQueryClient: () => cliente }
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

const emptyQuery = { data: [], isLoading: false, isFetching: false, refetch: vi.fn() }
const emptyMutation = { mutateAsync: vi.fn().mockResolvedValue({}), mutate: vi.fn(), isPending: false }

vi.mock('../../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePedidosPaginatedQuery: () => ({ data: { pedidos: [PEDIDO], total: 1, totalPages: 1 }, isLoading: false, isFetching: false }),
  usePedidoStatsQuery: () => ({ data: undefined, isLoading: false }),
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

vi.mock('../../../hooks/queries/useRecorridoActivoQuery', () => ({
  useRecorridoActivoQuery: () => ({ data: null }),
}))

vi.mock('../../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({
    isAdmin: true, isEncargado: false, isPreventista: false, isTransportista: false, isDeposito: false,
    user: { id: 'u1' }, perfil: { id: 'u1', rol: 'admin' },
  }),
}))

// El objeto tiene que ser estable: el container lo mete en las deps de sus handlers.
vi.mock('../../../contexts/NotificationContext', () => ({ useNotification: () => notify }))

vi.mock('../../../contexts/SucursalContext', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSucursal: () => ({ currentSucursalId: 1, sucursales: [], loading: false }),
}))
vi.mock('../../../hooks/useOfflineSync', () => ({ useOfflineSync: () => ({ isOnline: true, pendingCount: 0 }) }))
const { alCambiarSucursal } = vi.hoisted(() => ({ alCambiarSucursal: { actual: () => {} } }))
vi.mock('../../../hooks/useResetOnSucursalChange', () => ({
  useResetOnSucursalChange: (reset: () => void) => { alCambiarSucursal.actual = reset },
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
  default: ({ onOptimizarRuta }: { onOptimizarRuta?: () => void }) => (
    <button type="button" onClick={() => onOptimizarRuta?.()}>Armar ruta</button>
  ),
}))

type Resultado = {
  duracion_formato?: string; distancia_formato?: string; sin_optimizar?: boolean
  orden_optimizado?: Array<{ pedido_id: string; hora_estimada?: string }>
  transportista_id?: string; fecha?: string; pedidos?: Array<{ id: string }>
} | null
const escenario: { pedidos: unknown[] } = { pedidos: [] }

vi.mock('../../modals/ModalGestionRutas', () => ({
  default: ({ onArmarRuta, onArmarRutaMulti, rutaMulti, onGuardarSinOptimizar, onReintentarGuardado, onClose, rutaOptimizada, guardadoFallido, guardando, error, rutaSaleMismoDia }: {
    onArmarRuta: (...a: unknown[]) => void
    onArmarRutaMulti?: (...a: unknown[]) => void
    rutaMulti?: { recorridos: unknown[] } | null
    onGuardarSinOptimizar?: (...a: unknown[]) => void
    onReintentarGuardado?: () => void
    onClose: () => void
    rutaOptimizada: Resultado
    guardadoFallido?: { mensaje: string; transportistaId: string; fecha: string; pedidoIds: string[]; horaInicio?: string; horaFin?: string } | null
    guardando: boolean
    error: string | null
    rutaSaleMismoDia?: boolean
  }) => (
    <div>
      <button type="button" onClick={() => onArmarRuta('t1', escenario.pedidos, '2026-11-13', '08:00', '18:00')}>Armar</button>
      <button type="button" onClick={() => onGuardarSinOptimizar?.('t1', escenario.pedidos, '2026-11-13')}>Sin optimizar</button>
      <button type="button" onClick={() => onArmarRutaMulti?.([{ transportista_id: 't2' }], escenario.pedidos, '2026-11-13', '08:00', '18:00')}>Dividir</button>
      <button type="button" onClick={() => onReintentarGuardado?.()}>De nuevo</button>
      <button type="button" onClick={onClose}>Cerrar</button>
      <p data-testid="resultado">{rutaOptimizada
        ? [
            rutaOptimizada.duracion_formato, rutaOptimizada.distancia_formato,
            rutaOptimizada.sin_optimizar ? 'sin optimizar' : 'optimizada',
            rutaOptimizada.orden_optimizado?.map(o => `${o.pedido_id}@${o.hora_estimada ?? '-'}`).join(','),
          ].join(' | ')
        : 'sin resultado'}</p>
      <p data-testid="fallido">{guardadoFallido ? `${guardadoFallido.mensaje} [${guardadoFallido.transportistaId} ${guardadoFallido.fecha} ${guardadoFallido.pedidoIds.join(',')}]` : 'nada'}</p>
      <p data-testid="horas">{guardadoFallido ? `${guardadoFallido.horaInicio ?? '-'} a ${guardadoFallido.horaFin ?? '-'}` : 'nada'}</p>
      <p data-testid="de-quien">{rutaOptimizada ? `${rutaOptimizada.transportista_id} ${rutaOptimizada.fecha} ${rutaOptimizada.pedidos?.map(p => p.id).join(',')}` : 'nada'}</p>
      <p data-testid="dividida">{rutaMulti ? String(rutaMulti.recorridos.length) : 'nada'}</p>
      <p data-testid="guardando">{String(guardando)}</p>
      <p data-testid="error">{error ?? 'nada'}</p>
      <p data-testid="mismo-dia">{String(rutaSaleMismoDia)}</p>
    </div>
  ),
}))

import PedidosContainer from '../PedidosContainer'

const pedido = (id: string, horario?: string, conPunto = true) => ({
  id, cliente_id: `c${id}`, estado: 'en_preparacion', total: 100, items: [],
  cliente: {
    id: `c${id}`, nombre_fantasia: `Cliente ${id}`, horarios_atencion: horario ?? null,
    ...(conPunto ? { latitud: -26.8 - Number(id), longitud: -65.2 } : {}),
  },
})

const RUTA = {
  success: true, total_pedidos: 2, distancia_total: 1500, duracion_total: 5400.4,
  distancia_formato: '1.5 km', duracion_formato: '1h 30m', polylines: ['abc'],
  orden_optimizado: [
    { pedido_id: '2', orden: 1, hora_estimada: '08:20' },
    { pedido_id: '1', orden: 2, hora_estimada: '09:10' },
  ],
}
const GUARDADA = { data: { recorridos: [{ transportista_id: 't1' }], fallidas: [], barridas_ok: true }, error: null }
const SIN_RED = { data: null, error: { message: 'TypeError: Failed to fetch', details: '', hint: '', code: '' } }

type Guardado = { p_rutas: Array<{ transportista_id: string; distancia: number | null; duracion: number | null; polylines: unknown; pedidos: Array<{ pedido_id: string; orden_entrega: number }> }>; p_fecha: string; p_barridas: unknown[] }
const guardados = () => rpc.mock.calls.filter(([n]) => n === 'aplicar_ordenes_rutas').map(([, a]) => a as Guardado)
const texto = (id: string) => screen.getByTestId(id).textContent ?? ''
const clavesInvalidadas = () => invalidar.mock.calls.map(([f]) => String((f as { queryKey: unknown[] }).queryKey[0]))

/** Una respuesta que se destraba a mano: así se ve lo que hay en pantalla mientras tanto. */
function pendiente<T>() {
  let resolver!: (v: T) => void
  const promesa = new Promise<T>(r => { resolver = r })
  return { promesa, resolver }
}

let guardar: (args: Guardado) => unknown = () => GUARDADA

async function abrir() {
  const user = userEvent.setup()
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><PedidosContainer /></MemoryRouter>
    </QueryClientProvider>,
  )
  await user.click(await screen.findByRole('button', { name: 'Armar ruta' }))
  await screen.findByRole('button', { name: 'Armar' })
  return user
}
const tocar = (user: ReturnType<typeof userEvent.setup>, name: string) => user.click(screen.getByRole('button', { name }))

beforeEach(() => {
  vi.clearAllMocks()
  invalidar.mockResolvedValue(undefined)
  escenario.pedidos = [pedido('1'), pedido('2')]
  invoke.mockResolvedValue({ data: RUTA, error: null })
  guardar = () => GUARDADA
  rpc.mockImplementation(async (nombre: string, args: Guardado) =>
    nombre === 'aplicar_ordenes_rutas' ? guardar(args) : { data: null, error: null })
})

describe('PedidosContainer — la fecha que propone «Armar ruta»', () => {
  it('le llega a la ventana si la sucursal reparte el mismo día', async () => {
    const paraVender = { select: vi.fn(() => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) })) }
    supabaseStub.from.mockImplementation(() => paraVender as never)
    rpc.mockImplementation(async (nombre: string) => ({
      data: nombre === 'politica_comercial_reservada' ? [{ ruta_sale_mismo_dia: true }] : null, error: null,
    }))
    await abrir()
    await waitFor(() => expect(texto('mismo-dia')).toBe('true'))
  })
})

describe('PedidosContainer — «Ruta guardada» sólo cuando se guardó (03-2)', () => {
  it('mientras guarda no hay resultado; al guardarse aparece, con la duración y la distancia de la respuesta', async () => {
    const enCurso = pendiente<unknown>()
    guardar = () => enCurso.promesa
    const user = await abrir()
    await tocar(user, 'Armar')

    await waitFor(() => expect(guardados()).toHaveLength(1))
    expect(texto('guardando')).toBe('true')
    expect(texto('resultado')).toBe('sin resultado')

    enCurso.resolver(GUARDADA)
    await waitFor(() => expect(texto('resultado')).toBe('1h 30m | 1.5 km | optimizada | 2@08:20,1@09:10'))
    expect(texto('fallido')).toBe('nada')
    expect(texto('de-quien')).toBe('t1 2026-11-13 1,2')
  })

  it('si el servidor dice que no, el error queda fijo y no hay resultado', async () => {
    guardar = () => ({ data: null, error: { message: 'Acceso denegado', details: '', hint: '', code: '42501' } })
    const user = await abrir()
    await tocar(user, 'Armar')

    await waitFor(() => expect(texto('fallido')).toBe('La ruta no se guardó: Acceso denegado [t1 2026-11-13 2,1]'))
    expect(texto('horas')).toBe('08:00 a 18:00')
    expect(texto('resultado')).toBe('sin resultado')
    expect(texto('guardando')).toBe('false')
  })

  it('si se cortó la respuesta dice que no se pudo confirmar, no que no se guardó, y refresca por si entró', async () => {
    guardar = () => SIN_RED
    const user = await abrir()
    await tocar(user, 'Armar')

    await waitFor(() => expect(texto('fallido')).toMatch(/no se pudo confirmar/))
    expect(texto('fallido')).toMatch(/puede haber quedado guardada/)
    expect(texto('fallido')).not.toMatch(/no se guardó/)
    expect(texto('resultado')).toBe('sin resultado')
    expect(clavesInvalidadas()).toEqual(expect.arrayContaining(['pedidos', 'recorrido-existente', 'recorrido-activo', 'recorridos-hoja-ruta']))
  })

  it('si el servidor rechaza la ruta (fallidas), tampoco hay resultado', async () => {
    guardar = () => ({ data: { recorridos: [], fallidas: [{ transportista_id: 't1', nombre: 'Chofer Uno', mensaje: 'Ya no reparte.' }], barridas_ok: true }, error: null })
    const user = await abrir()
    await tocar(user, 'Armar')

    await waitFor(() => expect(texto('fallido')).toMatch(/^La ruta de Chofer Uno no se guardó.*Ya no reparte\. \[/))
    expect(texto('resultado')).toBe('sin resultado')
  })

  it('«Guardar de nuevo» manda el mismo orden sin volver a optimizar, y recién ahí muestra el resultado', async () => {
    guardar = () => SIN_RED
    const user = await abrir()
    await tocar(user, 'Armar')
    await waitFor(() => expect(texto('fallido')).not.toBe('nada'))

    guardar = () => GUARDADA
    await tocar(user, 'De nuevo')

    await waitFor(() => expect(texto('resultado')).toBe('1h 30m | 1.5 km | optimizada | 2@08:20,1@09:10'))
    expect(texto('fallido')).toBe('nada')
    expect(invoke).toHaveBeenCalledTimes(1)
    const [primero, segundo] = guardados()
    expect(segundo).toEqual(primero)
    expect(primero.p_rutas[0]).toMatchObject({ distancia: 1500, duracion: 5400, polylines: ['abc'] })
  })

  it('rearmar una ruta ya guardada saca el resultado anterior: si falla no queda en verde', async () => {
    const user = await abrir()
    await tocar(user, 'Armar')
    await waitFor(() => expect(texto('resultado')).not.toBe('sin resultado'))

    guardar = () => SIN_RED
    await tocar(user, 'Armar')
    await waitFor(() => expect(texto('fallido')).not.toBe('nada'))
    expect(texto('resultado')).toBe('sin resultado')
  })

  it('si cerró la ventana mientras guardaba, al volver a abrirla no aparece esa ruta', async () => {
    const enCurso = pendiente<unknown>()
    guardar = () => enCurso.promesa
    const user = await abrir()
    await tocar(user, 'Armar')
    await waitFor(() => expect(guardados()).toHaveLength(1))
    await tocar(user, 'Cerrar')
    enCurso.resolver(GUARDADA)
    await waitFor(() => expect(notify.success).toHaveBeenCalled())

    await user.click(screen.getByRole('button', { name: 'Armar ruta' }))
    await screen.findByRole('button', { name: 'Armar' })
    expect(texto('resultado')).toBe('sin resultado')
  })
})

describe('PedidosContainer — dividir y un solo chofer no se mezclan (03-2)', () => {
  const DIVIDIDA = { success: true, skipped: [], recorridos: [{ transportista_id: 't2', orden_optimizado: RUTA.orden_optimizado }] }

  it('dividir saca el error de la ruta que no se había guardado: su botón pisaría el orden nuevo', async () => {
    guardar = () => SIN_RED
    const user = await abrir()
    await tocar(user, 'Armar')
    await waitFor(() => expect(texto('fallido')).not.toBe('nada'))

    guardar = () => GUARDADA
    invoke.mockResolvedValue({ data: DIVIDIDA, error: null })
    await tocar(user, 'Dividir')
    await waitFor(() => expect(texto('dividida')).toBe('1'))
    expect(texto('fallido')).toBe('nada')
    await tocar(user, 'De nuevo')
    expect(guardados()).toHaveLength(2)
  })

  it('armar la de un chofer después de dividir muestra ésa, no la división anterior', async () => {
    invoke.mockResolvedValue({ data: DIVIDIDA, error: null })
    const user = await abrir()
    await tocar(user, 'Dividir')
    await waitFor(() => expect(texto('dividida')).toBe('1'))

    invoke.mockResolvedValue({ data: RUTA, error: null })
    await tocar(user, 'Armar')
    await waitFor(() => expect(texto('resultado')).not.toBe('sin resultado'))
    expect(texto('dividida')).toBe('nada')
  })
})

describe('PedidosContainer — la ruta de otra sucursal (03-2)', () => {
  it('al cambiar de sucursal y volver a abrir la ventana no queda la ruta de la anterior', async () => {
    const user = await abrir()
    await tocar(user, 'Armar')
    await waitFor(() => expect(texto('resultado')).not.toBe('sin resultado'))
    act(() => alCambiarSucursal.actual())
    await waitFor(() => expect(screen.queryByTestId('resultado')).not.toBeInTheDocument())

    await user.click(screen.getByRole('button', { name: 'Armar ruta' }))
    await screen.findByRole('button', { name: 'Armar' })
    expect(texto('resultado')).toBe('sin resultado')
  })
})

describe('PedidosContainer — guardar sin optimizar (03-5)', () => {
  it('guarda por franja horaria, en el orden de la lista, sin llamar al optimizador ni inventar horas', async () => {
    // El 3 no tiene ubicación; el 2 cierra al mediodía: su franja va primero.
    escenario.pedidos = [pedido('1', '18:00-23:00'), pedido('2', '08:00-12:00'), pedido('3', '18:00-23:00', false)]
    const user = await abrir()
    await tocar(user, 'Sin optimizar')

    await waitFor(() => expect(texto('resultado')).toMatch(/sin optimizar \| 2@-,1@-,3@-$/))
    expect(invoke).not.toHaveBeenCalled()
    const [g] = guardados()
    expect(g.p_fecha).toBe('2026-11-13')
    expect(g.p_rutas[0]).toEqual({
      transportista_id: 't1', distancia: null, duracion: null, polylines: null,
      pedidos: [
        { pedido_id: '2', orden_entrega: 1 },
        { pedido_id: '1', orden_entrega: 2 },
        { pedido_id: '3', orden_entrega: 3 },
      ],
    })
    expect(g.p_barridas).toHaveLength(3)
  })

  it('después de un error del optimizador, guardar sin optimizar limpia el error', async () => {
    invoke.mockResolvedValue({ data: { success: false, error: 'x', mensaje: 'El servicio de mapas no pudo.' }, error: null })
    const user = await abrir()
    await tocar(user, 'Armar')
    await waitFor(() => expect(texto('error')).toBe('El servicio de mapas no pudo.'))
    expect(guardados()).toHaveLength(0)

    await tocar(user, 'Sin optimizar')
    await waitFor(() => expect(texto('resultado')).toMatch(/sin optimizar/))
    expect(texto('error')).toBe('nada')
  })

  it('si falla al guardar, se puede guardar de nuevo', async () => {
    guardar = () => SIN_RED
    const user = await abrir()
    await tocar(user, 'Sin optimizar')
    await waitFor(() => expect(texto('fallido')).toMatch(/no se pudo confirmar/))
    expect(texto('horas')).toBe('- a -') // no depende de la hora
    guardar = () => GUARDADA
    await tocar(user, 'De nuevo')
    await waitFor(() => expect(texto('resultado')).toMatch(/sin optimizar/))
    expect(guardados()[1]).toEqual(guardados()[0])
  })
})
