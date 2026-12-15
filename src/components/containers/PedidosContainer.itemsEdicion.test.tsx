/**
 * Editar los items de un pedido mueve stock y saldo: las dos cachés tienen que
 * caerse con él.
 *
 * EL HUECO
 * --------
 * `handleGuardarItemsEdicion` invalidaba `pedidos` y la familia `recorridos*`,
 * pero no `productos` ni `clientes`. `useProductosQuery` tiene `staleTime` de
 * 10 minutos, así que después de sacarle 20 unidades a un pedido el catálogo
 * seguía mostrando el stock de antes: el alta siguiente calculaba
 * `violacionesStock` contra ese número y bloqueaba de más —o, al revés, dejaba
 * pasar un pedido que no había stock para cubrir—. Lo mismo con el saldo del
 * cliente cuando el total cambia.
 *
 * Se monta el container con la vista y el modal stubbeados: lo que se prueba es
 * el cableado del handler, no la pantalla.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

// `vi.mock` se hoistea arriba de todo: las factories no pueden capturar consts
// de este módulo, así que los spies viven en `vi.hoisted`.
const { invalidateQueries, rpc, supabaseStub, guardado, propsModal } = vi.hoisted(() => {
  const rpcFn = vi.fn()
  return {
    // La promesa del último onSaveItems, para ver con qué se rechaza.
    guardado: { promesa: null as Promise<void> | null },
    // Las props con que el container monta el modal.
    propsModal: { valor: null as Record<string, unknown> | null },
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
  }
})

vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return { ...actual, useQueryClient: () => ({ invalidateQueries, setQueryData: vi.fn(), getQueryData: vi.fn() }) }
})

vi.mock('../../lib/supabase', () => ({
  supabase: supabaseStub,
  setSucursalHeader: vi.fn(),
  getSucursalHeader: vi.fn(() => null),
}))
vi.mock('../../hooks/supabase/base', () => ({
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

// Se parte del barrel real y se pisan sólo los hooks que el container usa: así
// un hook nuevo no rompe este test con "No export is defined on the mock".
vi.mock('../../hooks/queries', async (importOriginal) => ({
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

vi.mock('../../hooks/queries/useRecorridoActivoQuery', () => ({
  useRecorridoActivoQuery: () => ({ data: null }),
}))

vi.mock('../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({
    isAdmin: true, isEncargado: false, isPreventista: false, isTransportista: false, isDeposito: false,
    user: { id: 'u1' }, perfil: { id: 'u1', rol: 'admin' },
  }),
}))

vi.mock('../../contexts/NotificationContext', () => ({
  useNotification: () => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() }),
}))

vi.mock('../../contexts/SucursalContext', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSucursal: () => ({ currentSucursalId: 1, sucursales: [], loading: false }),
}))
vi.mock('../../hooks/useOfflineSync', () => ({ useOfflineSync: () => ({ isOnline: true, pendingCount: 0 }) }))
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
    itemsFinales: [], totalFinal: 0, totalOriginal: 0, ahorro: 0, hayDescuento: false,
    isLoading: false, moqMap: new Map(), minimosProducto: new Map(), violacionesMOQ: [],
  }),
}))

// La vista sólo tiene que poder abrir la edición del pedido.
vi.mock('../vistas/VistaPedidos', () => ({
  default: ({ onEditarPedido }: { onEditarPedido?: (p: unknown) => void }) => (
    <button type="button" onClick={() => onEditarPedido?.(PEDIDO)}>Editar pedido</button>
  ),
}))

// El modal real no es lo que se prueba: alcanza con disparar el guardado de
// items como lo hace él, con su payload de items + orígenes.
vi.mock('../modals/ModalEditarPedido', () => ({
  default: (props: {
    onSaveItems?: (items: unknown[], origenes: unknown[], decision?: string) => Promise<void>
    onSave?: (data: { notas: string }) => Promise<void>
  }) => {
    propsModal.valor = props as Record<string, unknown>
    const items = [{ productoId: '1', nombre: 'Producto 1', cantidad: 5, precioUnitario: 200, cantidadOriginal: 12 }]
    const origenes = [{ producto_id: '1', es_bonificacion: false, origen_precio: 'mayorista', grupo_precio_escala_id: 'esc-1' }]
    const disparar = (decision?: string) => {
      guardado.promesa = (decision ? props.onSaveItems?.(items, origenes, decision) : props.onSaveItems?.(items, origenes)) ?? null
      guardado.promesa?.catch(() => undefined)
    }
    return (
      <>
        <button type="button" onClick={() => disparar()}>Guardar items</button>
        <button type="button" onClick={() => disparar('cobrar')}>Guardar items cobrando</button>
        {/* Como el modal: los renglones y después, siempre, fechas y notas. */}
        <button
          type="button"
          onClick={() => {
            guardado.promesa = (async () => {
              await props.onSaveItems?.(items, origenes)
              await props.onSave?.({ notas: '' })
            })()
            guardado.promesa.catch(() => undefined)
          }}
        >
          Guardar todo
        </button>
      </>
    )
  },
}))

import PedidosContainer from './PedidosContainer'
import { CODIGO_PEDIDO_EDITADO_POR_OTRO, esRechazoDeEnvio, type RechazoDeNegocioError } from '../../utils/rechazoDeNegocio'

beforeEach(() => {
  vi.clearAllMocks()
  guardado.promesa = null
  propsModal.valor = null
  rpc.mockResolvedValue({ data: { success: true }, error: null })
})

describe('PedidosContainer — guardar items de la edición', () => {
  const claves = () => invalidateQueries.mock.calls.map(([arg]) => (arg as { queryKey: string[] }).queryKey[0])
  const veces = (clave: string) => claves().filter(k => k === clave).length

  function montarContainer() {
    // Provider real para los `useQuery` sueltos que quedan sin mockear;
    // `useQueryClient` sigue devolviendo el spy (ver el mock de arriba).
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter><PedidosContainer /></MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it('el paso de los renglones invalida productos y clientes, no la lista', async () => {
    const user = userEvent.setup()
    montarContainer()

    await user.click(await screen.findByRole('button', { name: 'Editar pedido' }))
    await user.click(await screen.findByRole('button', { name: 'Guardar items' }))

    await waitFor(() => expect(rpc).toHaveBeenCalledWith('actualizar_pedido_items', expect.anything()))

    // Sin esto el catálogo sirve stock de hasta 10 minutos atrás y la cuenta
    // corriente, el saldo anterior al cambio de total.
    expect(claves()).toContain('productos')
    expect(claves()).toContain('clientes')
    // La lista y la ruta las recarga el paso de fechas y notas, que el modal
    // llama siempre después: recargarlas acá era leerlas dos veces.
    expect(claves()).not.toContain('pedidos')
    expect(claves()).not.toContain('recorridos-hoja-ruta')
  })

  it('guardar la edición entera recarga la lista y la ruta una sola vez', async () => {
    const user = userEvent.setup()
    montarContainer()

    await user.click(await screen.findByRole('button', { name: 'Editar pedido' }))
    await user.click(await screen.findByRole('button', { name: 'Guardar todo' }))
    await waitFor(() => expect(guardado.promesa).not.toBeNull())
    await guardado.promesa
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('actualizar_fechas_y_notas_pedido', expect.anything()))

    expect(veces('pedidos')).toBe(1)
    expect(veces('recorridos-hoja-ruta')).toBe(1)
    expect(veces('recorrido-activo')).toBe(1)
    expect(veces('recorrido-existente')).toBe(1)
  })

  it('si falla el paso de fechas y notas, la lista igual se recarga con los renglones guardados', async () => {
    rpc.mockImplementation(async (fn: string) => fn === 'actualizar_fechas_y_notas_pedido'
      ? { data: { success: false, errores: ['La fecha no vale'] }, error: null }
      : { data: { success: true }, error: null })
    const user = userEvent.setup()
    montarContainer()

    await user.click(await screen.findByRole('button', { name: 'Editar pedido' }))
    await user.click(await screen.findByRole('button', { name: 'Guardar todo' }))
    await waitFor(() => expect(guardado.promesa).not.toBeNull())
    await guardado.promesa
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('actualizar_fechas_y_notas_pedido', expect.anything()))

    await waitFor(() => expect(veces('pedidos')).toBe(1))
    expect(veces('recorrido-activo')).toBe(1)
  })

  // 1543-b4: editar las líneas mueve el cupo de las promos; sólo crear lo invalidaba.
  it('invalida los cupos de promo (y sólo ellos, no el resto de promociones)', async () => {
    const user = userEvent.setup()
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter><PedidosContainer /></MemoryRouter>
      </QueryClientProvider>,
    )

    await user.click(await screen.findByRole('button', { name: 'Editar pedido' }))
    await user.click(await screen.findByRole('button', { name: 'Guardar items' }))
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('actualizar_pedido_items', expect.anything()))

    const filtros = invalidateQueries.mock.calls
      .map(([arg]) => arg as { queryKey?: string[]; predicate?: (q: { queryKey: unknown[] }) => boolean })
      .filter(a => a.queryKey?.[0] === 'promociones')
    expect(filtros).toHaveLength(1)
    expect(filtros[0].predicate?.({ queryKey: ['promociones', 1, 'cupos', null] })).toBe(true)
    expect(filtros[0].predicate?.({ queryKey: ['promociones', 1, 'list'] })).toBe(false)
  })
})

// cargo_2_edicion: la decisión del envío viaja como p_decision_envio, y sólo
// cuando hay una. Sin decisión la llamada es la de siempre, de tres argumentos:
// así el front nuevo funciona igual contra la base antes de la migración.
describe('PedidosContainer — decisión del envío al guardar items', () => {
  function montar() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter><PedidosContainer /></MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it('el modal sabe si quien edita decide el envío (admin: no es preventista)', async () => {
    const user = userEvent.setup()
    montar()
    await user.click(await screen.findByRole('button', { name: 'Editar pedido' }))
    await screen.findByRole('button', { name: 'Guardar items' })
    expect(propsModal.valor?.esPreventista).toBe(false)
  })

  it('sin decisión no manda p_decision_envio', async () => {
    const user = userEvent.setup()
    montar()
    await user.click(await screen.findByRole('button', { name: 'Editar pedido' }))
    await user.click(await screen.findByRole('button', { name: 'Guardar items' }))
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('actualizar_pedido_items', expect.anything()))
    const args = rpc.mock.calls.find(([n]) => n === 'actualizar_pedido_items')![1] as Record<string, unknown>
    expect(Object.keys(args).sort()).toEqual(['p_items_nuevos', 'p_pedido_id', 'p_usuario_id'])
  })

  it('con decisión la manda como p_decision_envio', async () => {
    const user = userEvent.setup()
    montar()
    await user.click(await screen.findByRole('button', { name: 'Editar pedido' }))
    await user.click(await screen.findByRole('button', { name: 'Guardar items cobrando' }))
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('actualizar_pedido_items',
      expect.objectContaining({ p_pedido_id: 42, p_decision_envio: 'cobrar' })))
  })

  it('el rechazo requiere_decision_envio llega como RechazoDeNegocioError con su código y su detalle', async () => {
    rpc.mockResolvedValue({
      data: {
        success: false,
        errores: ['El pedido quedó en $14.000,00. ¿Agregar envío de $500,00?'],
        codigo: 'requiere_decision_envio',
        cargo: 500,
        franja: 'debajo',
        total_productos: 14000,
      },
      error: null,
    })
    const user = userEvent.setup()
    montar()
    await user.click(await screen.findByRole('button', { name: 'Editar pedido' }))
    await user.click(await screen.findByRole('button', { name: 'Guardar items' }))
    await waitFor(() => expect(guardado.promesa).not.toBeNull())
    const error = await guardado.promesa!.then(() => null, (e: unknown) => e)
    expect(esRechazoDeEnvio(error)).toBe(true)
    const rechazo = error as RechazoDeNegocioError
    expect(rechazo.message).toBe('El pedido quedó en $14.000,00. ¿Agregar envío de $500,00?')
    expect(rechazo.detalle).toEqual({ cargo: 500, franja: 'debajo', total_productos: 14000 })
    // No se registró el origen del precio de una edición que no se guardó.
    expect(rpc).not.toHaveBeenCalledWith('registrar_origen_precio_items', expect.anything())
  })
})

// #1323: la edición guarda contra el `updated_at` que leyó, tal como vino del
// server, y si otro guardó en el medio el server no toca nada.
describe('PedidosContainer — concurrencia de la edición', () => {
  const LEIDO = '2026-11-02T12:00:00.123456+00:00'
  const pedido = PEDIDO as unknown as { updated_at?: string; canal?: string }

  function montar() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter><PedidosContainer /></MemoryRouter>
      </QueryClientProvider>,
    )
  }

  const argsDe = (n: number) =>
    rpc.mock.calls.filter(([f]) => f === 'actualizar_pedido_items')[n][1] as Record<string, unknown>

  beforeEach(() => { pedido.updated_at = LEIDO })
  afterEach(() => { delete pedido.updated_at; delete pedido.canal })

  it('manda el updated_at que leyó, sin reformatear', async () => {
    const user = userEvent.setup()
    montar()
    await user.click(await screen.findByRole('button', { name: 'Editar pedido' }))
    await user.click(await screen.findByRole('button', { name: 'Guardar items' }))
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('actualizar_pedido_items', expect.anything()))
    expect(argsDe(0).p_updated_at_esperado).toBe(LEIDO)
  })

  it('un segundo guardado sin cerrar va contra lo que dejó el primero', async () => {
    rpc.mockResolvedValue({ data: { success: true, updated_at: '2026-11-02T12:05:00+00:00' }, error: null })
    const user = userEvent.setup()
    montar()
    await user.click(await screen.findByRole('button', { name: 'Editar pedido' }))
    await user.click(await screen.findByRole('button', { name: 'Guardar items' }))
    await waitFor(() => expect(guardado.promesa).not.toBeNull())
    await guardado.promesa
    await user.click(screen.getByRole('button', { name: 'Guardar items' }))
    await waitFor(() => expect(rpc.mock.calls.filter(([f]) => f === 'actualizar_pedido_items')).toHaveLength(2))
    expect(argsDe(1).p_updated_at_esperado).toBe('2026-11-02T12:05:00+00:00')
  })

  it('cambiar el preventista desde el modal mueve el updated_at: no se compara contra el viejo', async () => {
    const user = userEvent.setup()
    montar()
    await user.click(await screen.findByRole('button', { name: 'Editar pedido' }))
    await screen.findByRole('button', { name: 'Guardar items' })
    await (propsModal.valor!.onCambiarPreventista as (id: string) => Promise<void>)('u-2')
    await user.click(screen.getByRole('button', { name: 'Guardar items' }))
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('actualizar_pedido_items', expect.anything()))
    expect(argsDe(0)).not.toHaveProperty('p_updated_at_esperado')
  })

  it('si otro guardó, llega el rechazo con su código y la lista se refresca', async () => {
    rpc.mockResolvedValue({
      data: { success: false, errores: ['Otro usuario modificó este pedido'], codigo: CODIGO_PEDIDO_EDITADO_POR_OTRO },
      error: null,
    })
    const user = userEvent.setup()
    montar()
    await user.click(await screen.findByRole('button', { name: 'Editar pedido' }))
    await user.click(await screen.findByRole('button', { name: 'Guardar items' }))
    await waitFor(() => expect(guardado.promesa).not.toBeNull())
    const error = await guardado.promesa!.then(() => null, (e: unknown) => e) as RechazoDeNegocioError
    expect(error.codigo).toBe(CODIGO_PEDIDO_EDITADO_POR_OTRO)
    expect(invalidateQueries.mock.calls.map(([arg]) => (arg as { queryKey: string[] }).queryKey[0])).toContain('pedidos')
  })

  it('la comanda de un canje abre sin poder editar los items', async () => {
    pedido.canal = 'cambio'
    const user = userEvent.setup()
    montar()
    await user.click(await screen.findByRole('button', { name: 'Editar pedido' }))
    await screen.findByRole('button', { name: 'Guardar items' })
    expect(propsModal.valor!.canEditItems).toBe(false)
  })
})
