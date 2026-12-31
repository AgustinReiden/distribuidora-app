/**
 * Caracterización de `VistaRendiciones` (resumen auto-calculado + cierre +
 * resolución de disconformidad).
 *
 * Fija, por rol ARIA y por texto, lo que hace hoy la pantalla: qué RPC sale al
 * montar y con qué argumentos, el filtro de transportista, qué acción ofrece
 * cada tarjeta según su estado, y el detalle que se pide al expandir.
 *
 * Hasta #724 la vista no leía banderas de rol: sólo la abrían admin y
 * encargado. Desde #724 también entra el transportista, a ver sólo su fila y
 * sin acciones de control, así que `useAuthData` se mockea: por defecto como
 * admin (lo que la caracterización de abajo fija), y como transportista en su
 * bloque al final. Se mockean el cliente supabase, `useNotification`, las
 * consultas de transportistas/clientes y los tres modales lazy (se afirma qué
 * props reciben, no cómo se dibujan). `useRendiciones` es el hook real.
 */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { olvidarFiltrosRecordados } from '../../../hooks/useFiltrosRecordados'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { rpcMock, notifyMock } = vi.hoisted(() => ({
  rpcMock: vi.fn(),
  notifyMock: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))

// La política de la sucursal se guarda también en el teléfono (Dexie) y se muestra hasta que contesta el
// server. Acá no se guarda nada: la fecha de arranque de una prueba se veía en la siguiente.
vi.mock('../../../lib/offlineDb', async (original) => ({
  ...await original<typeof import('../../../lib/offlineDb')>(),
  cacheData: () => Promise.resolve(),
  getCachedData: () => Promise.resolve(null),
}))

// El barrel de hooks/supabase arrastra SucursalContext, que importa lib/supabase
// y crea el cliente real (sin .env: "supabaseUrl is required").
vi.mock('../../../lib/supabase', () => ({
  supabase: { rpc: rpcMock },
  setSucursalHeader: vi.fn(),
  getSucursalHeader: vi.fn(() => null),
}))

vi.mock('../../../hooks/supabase/base', () => ({
  supabase: {
    rpc: rpcMock,
    // La política comercial (desde qué día se cierran las cajas) lee su fila además de la RPC.
    from: () => ({ select: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }),
  },
  setErrorNotifier: vi.fn(),
  notifyError: vi.fn(),
  handleSupabaseError: vi.fn(),
}))

vi.mock('../../../contexts/NotificationContext', () => ({
  useNotification: () => notifyMock,
}))

const roles = vi.hoisted(() => ({
  isAdmin: true,
  isEncargado: false,
  isPreventista: false,
  isTransportista: false,
  user: null as { id: string } | null,
}))

vi.mock('../../../contexts/AuthDataContext', () => ({
  useAuthData: () => roles,
}))

const RESOLUCION = vi.hoisted(() => ({
  lineas: [{ causal: 'robo_perdida', monto: 1000, observacion: null }],
  vistos: [{ id: 7, updated_at: '2026-10-28T13:05:22.123456+00:00' }],
  pagos_personal_visto: 0,
}))

const TRANSPORTISTAS = [
  { id: 'tr-1', nombre: 'Tito Transportista' },
  { id: 'tr-2', nombre: 'Pedro Chofer' },
]

// La vista no suma queries, pero importa las keys del barrel (invalida los gastos al cerrar).
// La ficha se resuelve por id contra la base (#1315): el cliente 7 está dado de
// baja, así que en la lista de clientes (sólo activos) no estaría.
const { useClienteQueryMock } = vi.hoisted(() => ({
  useClienteQueryMock: vi.fn((id: string) => ({
    data: id === '7' ? { id: 7, nombre_fantasia: 'Kiosco El Sol', activo: false } : undefined,
  })),
}))
vi.mock('../../../hooks/queries', () => ({
  useTransportistasQuery: () => ({ data: TRANSPORTISTAS }),
  useUsuariosQuery: () => ({ data: [] }),
  useClienteQuery: useClienteQueryMock,
  gastosKeys: { todas: () => ['gastos'] },
  personalKeys: { all: (sucursalId: number | null) => ['personal', sucursalId] },
}))

// La vista invalida lo de Personal de la sucursal activa al resolver o deshacer.
vi.mock('../../../contexts/SucursalContext', () => ({
  useSucursal: () => ({ currentSucursalId: 1 }),
}))

// Stubs de los modales lazy: dejan ver las props y disparar el callback.
vi.mock('../../modals/ModalCerrarRendicion', () => ({
  default: (props: {
    fecha: string
    transportistaNombre: string
    transportistaId: string
    totalEfectivo: number
    gastos: Array<{ id: number }>
    totalCobrado: number
    totalEntregado: number
    totalPagosPersonal?: number
    cobrosVistos?: unknown
    observacionesPrevias?: string | null
    corregirDisconformidad?: boolean
    onConfirmar: (e: 'confirmada' | 'disconformidad', o: string | null, g: unknown) => void
    onClose: () => void
  }) => (
    <div role="dialog" aria-label="Cerrar rendición">
      <p>{props.corregirDisconformidad ? 'modo: corregir disconformidad' : 'modo: cierre'}</p>
      <p>pagos personal {props.totalPagosPersonal}</p>
      <p>cobros {JSON.stringify(props.cobrosVistos)}</p>
      <p>cerrar {props.fecha} {props.transportistaNombre}</p>
      <p>previas: {props.observacionesPrevias ?? '-'}</p>
      <p>props: {props.transportistaId} efectivo {props.totalEfectivo} gastos [{props.gastos.map(g => g.id).join(',')}]</p>
      <button onClick={() => props.onConfirmar('confirmada', 'todo ok', { vistos: [], guardar: [], quitar: [], pagos_personal_visto: 0 })}>stub-confirmar</button>
      <button onClick={() => props.onConfirmar('disconformidad', 'falta plata', { vistos: [], guardar: [], quitar: [], pagos_personal_visto: 0 })}>stub-disconformidad</button>
      <button onClick={props.onClose}>stub-cerrar-modal</button>
    </div>
  ),
}))
vi.mock('../../modals/ModalResolverRendicion', () => ({
  default: (props: {
    fecha: string
    transportistaId: string
    transportistaNombre: string
    observacionesPrevias?: string | null
    aEntregar: number
    gastos: Array<{ id: number }>
    totalPagosPersonal: number
    onResolver: (o: string, r: unknown) => void
    onClose: () => void
  }) => (
    <div role="dialog" aria-label="Resolver rendición">
      <p>resolver {props.fecha} {props.transportistaNombre}</p>
      <p>previas: {props.observacionesPrevias ?? '-'}</p>
      <p>props: {props.transportistaId} entregar {props.aEntregar} gastos [{props.gastos.map(g => g.id).join(',')}] pagos {props.totalPagosPersonal}</p>
      <button onClick={() => props.onResolver('se devolvió la diferencia', RESOLUCION)}>stub-resolver</button>
      <button onClick={props.onClose}>stub-cerrar-modal</button>
    </div>
  ),
}))
vi.mock('../../modals/ModalDeshacerResolucion', () => ({
  default: (props: {
    fecha: string
    transportistaNombre: string
    faltantes: Array<{ id: number }>
    onDeshacer: (motivo: string) => void
    onClose: () => void
  }) => (
    <div role="dialog" aria-label="Deshacer resolución">
      <p>deshacer {props.fecha} {props.transportistaNombre}</p>
      <p>faltantes [{props.faltantes.map(f => f.id).join(',')}]</p>
      <button onClick={() => props.onDeshacer('me equivoqué')}>stub-deshacer</button>
      <button onClick={props.onClose}>stub-cerrar-modal</button>
    </div>
  ),
}))
vi.mock('../../modals/ModalCtaCtePendiente', () => ({
  default: (props: { fechaDesde: string; fechaHasta: string; transportistaId: string; onClose: () => void }) => (
    <div role="dialog" aria-label="Entregado sin cobrar">
      <p>ctacte {props.fechaDesde} {props.fechaHasta} [{props.transportistaId}]</p>
    </div>
  ),
}))
vi.mock('../../modals/ModalFichaCliente', () => ({
  default: () => <div role="dialog" aria-label="Ficha cliente" />,
}))

import VistaRendiciones from '../VistaRendiciones'
import { rendicionCerradaKeys } from '../../../hooks/queries/useRendicionCerradaQuery'
import { ultimaFechaCajaCerradaKeys } from '../../../hooks/queries/useUltimaFechaCajaCerradaQuery'
import { diaArgentino, fechaHaceDias, fechaLocalISO, formatDateTime, formatPrecio } from '../../../utils/formatters'

function fila(overrides: Record<string, unknown>) {
  return {
    fecha: '2026-10-05',
    transportista_id: 'tr-1',
    transportista_nombre: 'Tito Transportista',
    total_efectivo: 50000,
    total_transferencia: 20000,
    total_cheque: 0,
    total_cuenta_corriente: 0,
    total_tarjeta: 0,
    total_otros: 0,
    total_adelanto_sueldo: 0,
    total_general: 70000,
    total_entregas: 60000,
    total_ctascte: 10000,
    cantidad_pedidos: 3,
    total_entregado: 65000,
    total_gastos: 0,
    cantidad_gastos: 0,
    total_pagos_personal: 0,
    total_faltantes_empleados: 0,
    estado: 'pendiente',
    observaciones: null,
    controlada: false,
    controlada_at: null,
    controlada_por_nombre: null,
    resuelta_at: null,
    resuelta_por_nombre: null,
    ...overrides,
  }
}

const PENDIENTE = fila({})
const CONFIRMADA = fila({
  fecha: '2026-10-04',
  transportista_id: 'tr-2',
  transportista_nombre: 'Pedro Chofer',
  estado: 'confirmada',
  controlada: true,
  controlada_at: '2026-10-05T12:00:00Z',
  controlada_por_nombre: 'Ana Admin',
})
const DISCONFORME = fila({
  fecha: '2026-10-03',
  transportista_id: 'tr-1',
  estado: 'disconformidad',
  controlada: true,
  controlada_at: '2026-10-04T12:00:00Z',
  controlada_por_nombre: 'Ana Admin',
  observaciones: 'Faltan 5000',
})
const RESUELTA = fila({
  fecha: '2026-10-02',
  transportista_id: 'tr-2',
  transportista_nombre: 'Pedro Chofer',
  estado: 'resuelta',
  resuelta_at: '2026-10-03T12:00:00Z',
  resuelta_por_nombre: 'Ana Admin',
})

const DETALLE = [
  {
    cliente_id: 7,
    cliente_nombre: 'Kiosco El Sol',
    cobrado_por_id: 'tr-1',
    cobrado_por: 'Tito Transportista',
    total: 70000,
    total_entregas: 60000,
    total_ctascte: 10000,
    efectivo: 50000,
    transferencia: 20000,
    cheque: 0,
    tarjeta: 0,
    otros: 0,
    cantidad_pagos: 2,
  },
]

let resumenes: unknown[] = []
let gastosRendicion: unknown[] = []
let faltantesRendicion: unknown[] = []

const COMBUSTIBLE = {
  id: 7, rendicion_transportista_id: 'tr-1', rendicion_fecha: '2026-10-05', monto_total: 8000,
  rubro: { id: 1, nombre: 'Combustible', grupo: 'vehiculos' },
  vehiculo: { id: 3, patente: 'AC456EF', descripcion: 'Partner' }, km_tablero: null,
}

function llamadas(nombre: string) {
  return rpcMock.mock.calls.filter(([n]) => n === nombre)
}

/** Raíz de la tarjeta de un resumen: el contenedor con el borde de estado. */
function tarjeta(nombre: string, fecha: string): HTMLElement {
  const [y, m, d] = fecha.split('-')
  const fechaCorta = `${d}/${m}/${y}`
  const candidatas = screen
    .getAllByText(nombre, { selector: 'span' })
    .map(el => el.closest('[data-tarjeta-rendicion]') as HTMLElement | null)
    .filter((el): el is HTMLElement => el !== null)
  const t = candidatas.find(el => within(el).queryByText(fechaCorta))
  if (!t) throw new Error(`No hay tarjeta de ${nombre} del ${fechaCorta}`)
  return t
}

// Los <label> de los filtros no están asociados a su control (sin htmlFor), así
// que getByLabelText no los encuentra: se llega por las opciones que cada uno tiene.
const filtroTransportista = () => screen.getByRole('option', { name: 'Todos' }).closest('select') as HTMLSelectElement
const filtroEstado = () => screen.getByRole('option', { name: 'Todas' }).closest('select') as HTMLSelectElement

async function renderVista(titulo = 'Rendiciones Diarias') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <VistaRendiciones />
    </QueryClientProvider>,
  )
  await screen.findByRole('heading', { name: titulo })
  await waitFor(() => expect(llamadas('obtener_resumen_rendiciones').length).toBeGreaterThan(0))
  return queryClient
}

beforeEach(() => {
  vi.clearAllMocks()
  roles.isAdmin = true
  roles.isEncargado = false
  roles.isPreventista = false
  roles.isTransportista = false
  roles.user = null
  resumenes = [PENDIENTE, CONFIRMADA, DISCONFORME, RESUELTA]
  gastosRendicion = []
  faltantesRendicion = []
  rpcMock.mockReset()
  rpcMock.mockImplementation((nombre: string) => {
    if (nombre === 'obtener_resumen_rendiciones') return Promise.resolve({ data: resumenes, error: null })
    if (nombre === 'obtener_gastos_rendiciones') return Promise.resolve({ data: gastosRendicion, error: null })
    if (nombre === 'obtener_faltantes_rendiciones') return Promise.resolve({ data: faltantesRendicion, error: null })
    if (nombre === 'obtener_detalle_rendicion') return Promise.resolve({ data: DETALLE, error: null })
    return Promise.resolve({ data: null, error: null })
  })
})

describe('VistaRendiciones — carga inicial', () => {
  it('al montar pide el resumen de la última semana, sin filtrar transportista', async () => {
    await renderVista()

    const resumen = llamadas('obtener_resumen_rendiciones')
    expect(resumen).toHaveLength(1)
    const args = resumen[0][1] as { p_fecha_desde: string; p_fecha_hasta: string; p_transportista_id: string | null }
    expect(Object.keys(args).sort()).toEqual(['p_fecha_desde', 'p_fecha_hasta', 'p_transportista_id'])
    expect(args.p_transportista_id).toBeNull()
    expect(args.p_fecha_hasta).toBe(fechaLocalISO())
    const dias = (Date.parse(args.p_fecha_hasta) - Date.parse(args.p_fecha_desde)) / 86_400_000
    expect(dias).toBe(7)
  })

  it('muestra título, descripción y los inputs de fecha con ese rango', async () => {
    await renderVista()
    await screen.findAllByText('Tito Transportista', { selector: 'span' })

    expect(screen.getByRole('heading', { level: 1, name: 'Rendiciones Diarias' })).toBeInTheDocument()
    expect(screen.getByText(/Resumen auto-calculado por transportista y día/)).toBeInTheDocument()
    const args = llamadas('obtener_resumen_rendiciones')[0][1] as { p_fecha_desde: string; p_fecha_hasta: string }
    const [desde, hasta] = Array.from(document.querySelectorAll('input[type="date"]'))
    expect(desde).toHaveValue(args.p_fecha_desde)
    expect(hasta).toHaveValue(args.p_fecha_hasta)
  })

  it('dibuja una tarjeta por resumen con su estado y los contadores', async () => {
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })

    expect(tarjeta('Tito Transportista', '2026-10-05')).toHaveTextContent('Pendiente')
    expect(tarjeta('Pedro Chofer', '2026-10-04')).toHaveTextContent('Confirmada')
    expect(tarjeta('Tito Transportista', '2026-10-03')).toHaveTextContent('Disconformidad')
    expect(tarjeta('Pedro Chofer', '2026-10-02')).toHaveTextContent('Resuelta')

    // "Disconformidad" también es el texto de una tarjeta: el contador es el <p> con número al lado.
    const stat = (label: string) => screen
      .getAllByText(label, { selector: 'p' })
      .find(el => el.nextElementSibling?.tagName === 'P' && el.parentElement?.className.includes('shadow-sm'))
      ?.parentElement as HTMLElement
    expect(within(stat('Total')).getByText('4')).toBeInTheDocument()
    expect(within(stat('Confirmadas')).getByText('1')).toBeInTheDocument()
    expect(within(stat('Pendientes')).getByText('1')).toBeInTheDocument()
    expect(within(stat('Disconformidad')).getByText('1')).toBeInTheDocument()
  })

  it('sin resultados muestra el vacío', async () => {
    resumenes = []
    await renderVista()
    expect(await screen.findByText('No hay rendiciones en el rango seleccionado')).toBeInTheDocument()
  })

  // Antes decía «no hay rendiciones» (el error se veía como lista vacía); ahora lo dice y deja
  // reintentar (Fr-B4, más abajo).
  it('si la RPC falla no rompe: muestra el error, no el vacío', async () => {
    rpcMock.mockImplementation((nombre: string) =>
      nombre === 'obtener_resumen_rendiciones'
        ? Promise.resolve({ data: null, error: { message: 'boom', code: 'XX000' } })
        : Promise.resolve({ data: null, error: null }),
    )
    await renderVista()
    expect(await screen.findByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
    expect(screen.queryByText('No hay rendiciones en el rango seleccionado')).toBeNull()
  })
})

describe('VistaRendiciones — filtros', () => {
  it('tiene el filtro de transportista con "Todos" y los transportistas', async () => {
    await renderVista()

    const select = filtroTransportista()
    expect(select).toHaveValue('')
    expect(within(select).getAllByRole('option').map(o => o.textContent)).toEqual([
      'Todos',
      'Tito Transportista',
      'Pedro Chofer',
    ])
  })

  it('elegir un transportista vuelve a pedir el resumen con su id', async () => {
    const user = userEvent.setup()
    await renderVista()

    await user.selectOptions(filtroTransportista(), 'tr-2')

    await waitFor(() => expect(llamadas('obtener_resumen_rendiciones')).toHaveLength(2))
    expect(llamadas('obtener_resumen_rendiciones')[1][1]).toMatchObject({ p_transportista_id: 'tr-2' })
  })

  it('el filtro de estado es local: no vuelve a llamar a la RPC', async () => {
    const user = userEvent.setup()
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })

    await user.selectOptions(filtroEstado(), 'disconformidad')

    expect(screen.getAllByRole('button', { name: 'Resolver' })).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Cerrar rendición' })).toBeNull()
    expect(llamadas('obtener_resumen_rendiciones')).toHaveLength(1)
  })
})

// T5 (decisión del dueño 28/11): toda rendición cerrada dice quién la cerró; una pendiente, no.
describe('VistaRendiciones — quién la cerró', () => {
  it('la confirmada, la disconforme y la resuelta llevan «Cerró: …»; la pendiente no', async () => {
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })

    expect(within(tarjeta('Pedro Chofer', '2026-10-04')).getByText('Cerró: Ana Admin')).toBeInTheDocument()
    expect(within(tarjeta('Tito Transportista', '2026-10-03')).getByText('Cerró: Ana Admin')).toBeInTheDocument()
    expect(within(tarjeta('Pedro Chofer', '2026-10-02')).getByText('Cerró: Ana Admin')).toBeInTheDocument()
    expect(within(tarjeta('Tito Transportista', '2026-10-05')).queryByText(/^Cerró:/)).toBeNull()
  })
})

describe('VistaRendiciones — acciones por estado', () => {
  // Ola 3 (#1730, decisión del dueño 01/12): una confirmada no se corrige por abajo: sólo «Reabrir control».
  it('pendiente: "Cerrar rendición"; confirmada: "Reabrir control" y no "Editar cierre"; disconformidad: "Resolver"; resuelta: ninguno (#1547)', async () => {
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })

    expect(within(tarjeta('Tito Transportista', '2026-10-05')).getByRole('button', { name: 'Cerrar rendición' })).toBeInTheDocument()
    expect(within(tarjeta('Pedro Chofer', '2026-10-04')).queryByRole('button', { name: 'Editar cierre' })).toBeNull()
    expect(within(tarjeta('Pedro Chofer', '2026-10-04')).getByRole('button', { name: 'Reabrir control' })).toBeInTheDocument()
    expect(within(tarjeta('Pedro Chofer', '2026-10-02')).queryByRole('button', { name: 'Editar cierre' })).toBeNull()
    expect(within(tarjeta('Tito Transportista', '2026-10-03')).getByRole('button', { name: 'Resolver' })).toBeInTheDocument()
  })

  // T5 (decisión del dueño 28/11): el admin corrige el cierre de una disconformidad sin reabrirla.
  it('una disconformidad no ofrece cerrar, al admin le ofrece "Editar cierre" (modo corregir), y las demás NO ofrecen "Resolver"', async () => {
    const user = userEvent.setup()
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })

    const disc = tarjeta('Tito Transportista', '2026-10-03')
    expect(within(disc).queryByRole('button', { name: 'Cerrar rendición' })).toBeNull()
    await user.click(within(disc).getByRole('button', { name: 'Editar cierre' }))
    expect(await screen.findByRole('dialog', { name: 'Cerrar rendición' })).toHaveTextContent('modo: corregir disconformidad')
    for (const [n, f] of [['Tito Transportista', '2026-10-05'], ['Pedro Chofer', '2026-10-04'], ['Pedro Chofer', '2026-10-02']]) {
      expect(within(tarjeta(n, f)).queryByRole('button', { name: 'Resolver' })).toBeNull()
    }
  })

  it('"Cerrar rendición" abre el modal de cierre de esa tarjeta; confirmar llama a confirmar_rendicion y refresca', async () => {
    const user = userEvent.setup()
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })

    await user.click(within(tarjeta('Tito Transportista', '2026-10-05')).getByRole('button', { name: 'Cerrar rendición' }))
    const modal = await screen.findByRole('dialog', { name: 'Cerrar rendición' })
    expect(modal).toHaveTextContent('cerrar 2026-10-05 Tito Transportista')

    await user.click(within(modal).getByRole('button', { name: 'stub-confirmar' }))

    await waitFor(() => expect(llamadas('confirmar_rendicion')).toHaveLength(1))
    expect(llamadas('confirmar_rendicion')[0][1]).toEqual({
      p_fecha: '2026-10-05',
      p_transportista_id: 'tr-1',
      p_estado: 'confirmada',
      p_observaciones: 'todo ok',
      // T5: con la clave del cierre (el reintento de lo mismo no se vuelve a guardar).
      p_gastos_rendicion: { vistos: [], guardar: [], quitar: [], pagos_personal_visto: 0, correcciones_vistas: [], clave: expect.any(String) },
    })
    expect(llamadas('confirmar_rendicion')[0][1]).not.toHaveProperty('p_gastos')
    await waitFor(() => expect(notifyMock.success).toHaveBeenCalledWith('Rendición confirmada'))
    // Después de cerrar se vuelve a pedir el resumen y el modal se va.
    await waitFor(() => expect(llamadas('obtener_resumen_rendiciones')).toHaveLength(2))
    // El modal se cierra después del await de confirmar_rendicion, fuera del
    // act() del clic: hay que esperar el render (#1006).
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Cerrar rendición' })).toBeNull())
  })

  it('cerrar con disconformidad notifica "Disconformidad registrada"', async () => {
    const user = userEvent.setup()
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })

    await user.click(within(tarjeta('Tito Transportista', '2026-10-05')).getByRole('button', { name: 'Cerrar rendición' }))
    await user.click(await screen.findByRole('button', { name: 'stub-disconformidad' }))

    await waitFor(() => expect(llamadas('confirmar_rendicion')).toHaveLength(1))
    expect(llamadas('confirmar_rendicion')[0][1]).toMatchObject({ p_estado: 'disconformidad', p_observaciones: 'falta plata' })
    await waitFor(() => expect(notifyMock.success).toHaveBeenCalledWith('Disconformidad registrada'))
  })

  it('"Cerrar rendición" abre el modal de cierre con las observaciones previas', async () => {
    const user = userEvent.setup()
    resumenes = [{ ...CONFIRMADA, estado: 'pendiente', controlada: false, observaciones: 'ya estaba cerrada' }]
    await renderVista()
    await screen.findByText('Pedro Chofer', { selector: 'span' })

    await user.click(screen.getByRole('button', { name: 'Cerrar rendición' }))
    const modal = await screen.findByRole('dialog', { name: 'Cerrar rendición' })
    expect(modal).toHaveTextContent('cerrar 2026-10-04 Pedro Chofer')
    expect(modal).toHaveTextContent('previas: ya estaba cerrada')
  })

  it('"Resolver" abre el modal de resolución; resolver llama a resolver_rendicion y refresca', async () => {
    const user = userEvent.setup()
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })

    await user.click(within(tarjeta('Tito Transportista', '2026-10-03')).getByRole('button', { name: 'Resolver' }))
    const modal = await screen.findByRole('dialog', { name: 'Resolver rendición' })
    expect(modal).toHaveTextContent('resolver 2026-10-03 Tito Transportista')
    expect(modal).toHaveTextContent('previas: Faltan 5000')

    await user.click(within(modal).getByRole('button', { name: 'stub-resolver' }))

    await waitFor(() => expect(llamadas('resolver_rendicion')).toHaveLength(1))
    expect(llamadas('resolver_rendicion')[0][1]).toEqual({
      p_fecha: '2026-10-03',
      p_transportista_id: 'tr-1',
      p_observaciones: 'se devolvió la diferencia',
      p_resolucion: { ...RESOLUCION, clave: expect.any(String) },
    })
    await waitFor(() => expect(notifyMock.success).toHaveBeenCalledWith('Disconformidad resuelta'))
    await waitFor(() => expect(llamadas('obtener_resumen_rendiciones')).toHaveLength(2))
  })
})

// #1342: reabrir un día controlado es a propósito, y éste es el único camino. Una
// entrega, una edición o una masiva que lo reabrirían se rechazan en el server.
describe('VistaRendiciones — reabrir el control (#1342)', () => {
  it('la confirmada ofrece "Reabrir control"; la pendiente y la resuelta (#1547) no; la disconforme, sólo al admin (#1736)', async () => {
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })

    expect(within(tarjeta('Pedro Chofer', '2026-10-04')).getByRole('button', { name: 'Reabrir control' })).toBeInTheDocument()
    expect(within(tarjeta('Pedro Chofer', '2026-10-02')).queryByRole('button', { name: 'Reabrir control' })).toBeNull()
    expect(within(tarjeta('Tito Transportista', '2026-10-05')).queryByRole('button', { name: 'Reabrir control' })).toBeNull()
    // #1736 (decisión del dueño 02/12): el admin reabre una disconformidad, con motivo.
    expect(within(tarjeta('Tito Transportista', '2026-10-03')).getByRole('button', { name: 'Reabrir control' })).toBeInTheDocument()
  })

  it('el encargado no ve "Reabrir control" en una disconformidad (#1736)', async () => {
    roles.isAdmin = false
    roles.isEncargado = true
    roles.user = { id: 'u-enc' }
    resumenes = [DISCONFORME]
    await renderVista()
    await screen.findAllByText('Tito Transportista', { selector: 'span' })
    expect(within(tarjeta('Tito Transportista', '2026-10-03')).queryByRole('button', { name: 'Reabrir control' })).toBeNull()
  })

  it('el admin reabre una disconformidad con motivo (#1736)', async () => {
    const user = userEvent.setup()
    resumenes = [DISCONFORME]
    await renderVista()
    await screen.findAllByText('Tito Transportista', { selector: 'span' })
    await user.click(within(tarjeta('Tito Transportista', '2026-10-03')).getByRole('button', { name: 'Reabrir control' }))
    const motivo = await screen.findByLabelText(/¿Por qué se reabre\?/)
    // Radix pone `pointer-events: none` en el body apenas monta el diálogo y habilita el contenido en
    // el render siguiente (dismissable-layer 1.2): bajo carga, el campo existe un momento sin poder
    // recibir el puntero y user-event lo rechaza. Se espera a que el diálogo esté habilitado.
    await waitFor(() => expect(screen.getByRole('dialog')).toHaveStyle({ pointerEvents: 'auto' }))
    await user.type(motivo, 'una entrega era de otro día')
    await user.click(screen.getByRole('button', { name: 'Reabrir' }))
    await waitFor(() => expect(llamadas('desmarcar_rendicion_controlada')).toHaveLength(1))
    expect(llamadas('desmarcar_rendicion_controlada')[0][1]).toEqual({
      p_fecha: '2026-10-03', p_transportista_id: 'tr-1', p_motivo: 'una entrega era de otro día',
    })
  })

  it('pide confirmar, llama a desmarcar_rendicion_controlada con su día y chofer y refresca', async () => {
    const user = userEvent.setup()
    const queryClient = await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })
    // Lo que las ventanas de cobro y de entrega ya habían preguntado por esa caja.
    const deLaCaja = [
      rendicionCerradaKeys.forDate(1, '2026-10-04', 'tr-2'),
      [...rendicionCerradaKeys.all, 'control', 1, 'tr-2', '2026-10-04'],
      ultimaFechaCajaCerradaKeys.forSucursal(1, 'tr-2'),
    ]
    for (const key of deLaCaja) queryClient.setQueryData(key, true)

    await user.click(within(tarjeta('Pedro Chofer', '2026-10-04')).getByRole('button', { name: 'Reabrir control' }))
    expect(await screen.findByText(/¿Reabrir el control del 04\/10\/2026 de Pedro Chofer\?/)).toBeInTheDocument()
    expect(llamadas('desmarcar_rendicion_controlada')).toHaveLength(0)

    // Ola 3 (#1730, decisión del dueño 01/12): sin motivo no se reabre.
    expect(screen.getByRole('button', { name: 'Reabrir' })).toBeDisabled()
    await user.type(screen.getByLabelText(/¿Por qué se reabre\?/), 'un cobro era transferencia')
    const vencidas = () => deLaCaja.map(key => queryClient.getQueryState(key)?.isInvalidated)
    expect(vencidas()).toEqual([false, false, false])
    await user.click(screen.getByRole('button', { name: 'Reabrir' }))
    await waitFor(() => expect(llamadas('desmarcar_rendicion_controlada')).toHaveLength(1))
    expect(llamadas('desmarcar_rendicion_controlada')[0][1]).toEqual({
      p_fecha: '2026-10-04', p_transportista_id: 'tr-2', p_motivo: 'un cobro era transferencia',
    })
    await waitFor(() => expect(notifyMock.success).toHaveBeenCalledWith('Control reabierto: la rendición vuelve a estar pendiente'))
    await waitFor(() => expect(llamadas('obtener_resumen_rendiciones')).toHaveLength(2))
    await waitFor(() => expect(screen.queryByText(/¿Reabrir el control/)).toBeNull())
    await waitFor(() => expect(vencidas()).toEqual([true, true, true]))
  })

  it('cancelar no reabre nada', async () => {
    const user = userEvent.setup()
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })

    await user.click(within(tarjeta('Pedro Chofer', '2026-10-04')).getByRole('button', { name: 'Reabrir control' }))
    await user.click(await screen.findByRole('button', { name: 'Cancelar' }))
    await waitFor(() => expect(screen.queryByText(/¿Reabrir el control/)).toBeNull())
    expect(llamadas('desmarcar_rendicion_controlada')).toHaveLength(0)
  })

  it('el encargado no reabre la suya, y sí la de otro (#1328)', async () => {
    roles.isAdmin = false
    roles.isEncargado = true
    roles.user = { id: 'tr-2' }
    const hace = (n: number): string => {
      const d = new Date(`${diaArgentino(new Date().toISOString())}T12:00:00Z`)
      d.setUTCDate(d.getUTCDate() - n)
      return d.toISOString().slice(0, 10)
    }
    resumenes = [CONFIRMADA,
      fila({ ...CONFIRMADA, transportista_id: 'tr-1', transportista_nombre: 'Tito Transportista', fecha: '2026-10-01', controlada_por_id: 'tr-2' }),
      // Ola 3 (#1730): la que cerró él, de hace 7 días, se reabre; la de hace 8, no.
      fila({ ...CONFIRMADA, transportista_id: 'tr-1', transportista_nombre: 'Tito Transportista', fecha: hace(7), controlada_por_id: 'tr-2' }),
      fila({ ...CONFIRMADA, transportista_id: 'tr-1', transportista_nombre: 'Tito Transportista', fecha: hace(8), controlada_por_id: 'tr-2' }),
      fila({ ...CONFIRMADA, transportista_id: 'tr-1', transportista_nombre: 'Tito Transportista', fecha: '2026-09-30', controlada_por_id: 'u-admin', controlada_por_nombre: 'Ana Admin' })]
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })

    expect(within(tarjeta('Pedro Chofer', '2026-10-04')).queryByRole('button', { name: 'Reabrir control' })).toBeNull()
    // Ola 3 (#1730, decisión del dueño 01/12): el encargado reabre sólo la que cerró él.
    expect(within(tarjeta('Tito Transportista', hace(7))).getByRole('button', { name: 'Reabrir control' })).toBeInTheDocument()
    // Ola 3 (#1730): pasados los 7 días, ni la que cerró él.
    expect(within(tarjeta('Tito Transportista', hace(8))).queryByRole('button', { name: 'Reabrir control' })).toBeNull()
    expect(within(tarjeta('Tito Transportista', hace(8))).getByText('Pasaron más de 7 días: la reabre un admin')).toBeInTheDocument()
    expect(within(tarjeta('Tito Transportista', '2026-10-01')).queryByRole('button', { name: 'Reabrir control' })).toBeNull()
    const deOtro = tarjeta('Tito Transportista', '2026-09-30')
    expect(within(deOtro).queryByRole('button', { name: 'Reabrir control' })).toBeNull()
    expect(within(deOtro).getByText('La reabre Ana Admin o un admin')).toBeInTheDocument()
  })

  it('el transportista no ve el botón', async () => {
    roles.isAdmin = false
    roles.isTransportista = true
    roles.user = { id: 'tr-2' }
    resumenes = [CONFIRMADA]
    await renderVista('Mis cobros')
    await screen.findByText('Pedro Chofer', { selector: 'span' })
    expect(screen.queryByRole('button', { name: 'Reabrir control' })).toBeNull()
  })
})

// #1547 (REN-4): reabrir o editar el cierre de una resuelta dejaba el faltante cargado al empleado.
// Una resolución se deshace toda junta, y sólo el admin («Deshacer resolución»).
describe('VistaRendiciones — una rendición con la diferencia resuelta (#1547)', () => {
  const LINEA_VIVA = {
    id: 1, transportista_id: 'tr-2', fecha: '2026-10-04', causal: 'empleado', monto: 1000, observacion: null,
    empleado: { id: 9, nombre: 'Pedro Chofer' }, gasto_id: null, rubro_nombre: null,
    creado_por_nombre: 'Ana Admin', created_at: '2026-10-05T12:00:00Z',
  }

  it('el admin no tiene «Reabrir control» ni «Editar cierre» en una resuelta: tiene «Deshacer resolución»', async () => {
    resumenes = [RESUELTA]
    await renderVista()
    await screen.findByText('Pedro Chofer', { selector: 'span' })

    const t = tarjeta('Pedro Chofer', '2026-10-02')
    expect(within(t).queryByRole('button', { name: 'Reabrir control' })).toBeNull()
    expect(within(t).queryByRole('button', { name: 'Editar cierre' })).toBeNull()
    expect(within(t).getByRole('button', { name: 'Deshacer resolución' })).toBeInTheDocument()
  })

  it('el encargado tampoco, y la tarjeta le dice que la deshace un admin', async () => {
    roles.isAdmin = false
    roles.isEncargado = true
    roles.user = { id: 'u-encargado' }
    resumenes = [RESUELTA]
    await renderVista()
    await screen.findByText('Pedro Chofer', { selector: 'span' })

    const t = tarjeta('Pedro Chofer', '2026-10-02')
    expect(within(t).queryByRole('button', { name: 'Reabrir control' })).toBeNull()
    expect(within(t).queryByRole('button', { name: 'Editar cierre' })).toBeNull()
    expect(within(t).queryByRole('button', { name: 'Deshacer resolución' })).toBeNull()
    expect(within(t).getByText('Para reabrirla, un admin tiene que deshacer la resolución')).toBeInTheDocument()
  })

  it('una confirmada que todavía tiene líneas vivas de una resolución tampoco se reabre ni se edita', async () => {
    roles.isAdmin = false
    roles.isEncargado = true
    roles.user = { id: 'u-encargado' }
    resumenes = [CONFIRMADA]
    faltantesRendicion = [LINEA_VIVA]
    await renderVista()
    await screen.findByText('Pedro Chofer', { selector: 'span' })

    const t = tarjeta('Pedro Chofer', '2026-10-04')
    expect(within(t).queryByRole('button', { name: 'Reabrir control' })).toBeNull()
    expect(within(t).queryByRole('button', { name: 'Editar cierre' })).toBeNull()
    expect(within(t).getByText('Para reabrirla, un admin tiene que deshacer la resolución')).toBeInTheDocument()
  })
})

describe('VistaRendiciones — encabezado', () => {
  it('tiene los botones "Entregado sin cobrar" y "Refrescar"', async () => {
    await renderVista()
    expect(screen.getByRole('button', { name: /Entregado sin cobrar/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Refrescar/ })).toBeInTheDocument()
  })

  it('"Refrescar" vuelve a pedir el resumen con el mismo rango', async () => {
    const user = userEvent.setup()
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })
    const primero = llamadas('obtener_resumen_rendiciones')[0][1]

    await user.click(screen.getByRole('button', { name: /Refrescar/ }))

    await waitFor(() => expect(llamadas('obtener_resumen_rendiciones')).toHaveLength(2))
    expect(llamadas('obtener_resumen_rendiciones')[1][1]).toEqual(primero)
  })

  it('"Refrescar" también trae lo que el reparto dejó para revisar', async () => {
    const user = userEvent.setup()
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })
    await waitFor(() => expect(llamadas('vuelta_del_reparto_pendientes')).toHaveLength(1))

    await user.click(screen.getByRole('button', { name: /Refrescar/ }))

    await waitFor(() => expect(llamadas('vuelta_del_reparto_pendientes')).toHaveLength(2))
  })

  it('"Entregado sin cobrar" abre el modal con el mismo rango y el transportista elegido', async () => {
    const user = userEvent.setup()
    await renderVista()
    await user.selectOptions(filtroTransportista(), 'tr-1')
    await waitFor(() => expect(llamadas('obtener_resumen_rendiciones')).toHaveLength(2))
    const { p_fecha_desde, p_fecha_hasta } = llamadas('obtener_resumen_rendiciones')[1][1] as {
      p_fecha_desde: string
      p_fecha_hasta: string
    }

    await user.click(screen.getByRole('button', { name: /Entregado sin cobrar/ }))

    const modal = await screen.findByRole('dialog', { name: 'Entregado sin cobrar' })
    expect(modal).toHaveTextContent(`ctacte ${p_fecha_desde} ${p_fecha_hasta} [tr-1]`)
  })
})

describe('VistaRendiciones — detalle de una tarjeta', () => {
  it('no pide el detalle hasta que se expande', async () => {
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })
    expect(llamadas('obtener_detalle_rendicion')).toHaveLength(0)
  })

  it('expandir pide obtener_detalle_rendicion con { p_fecha, p_transportista_id } y lista los clientes', async () => {
    const user = userEvent.setup()
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })

    await user.click(within(tarjeta('Pedro Chofer', '2026-10-04')).getByRole('button', { name: /Detalle/ }))

    await waitFor(() => expect(llamadas('obtener_detalle_rendicion')).toHaveLength(1))
    expect(llamadas('obtener_detalle_rendicion')[0][1]).toEqual({
      p_fecha: '2026-10-04',
      p_transportista_id: 'tr-2',
    })
    expect(await screen.findByText('Kiosco El Sol')).toBeInTheDocument()
    expect(screen.getByText(/Detalle por cliente/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Exportar Excel/ })).toBeEnabled()
  })

  // El vale blanco dejó de ser forma de pago (pasó a comprobante VB, consumo interno):
  // ya no hay bucket "Vale Blanco" ni columna. La RPC puede seguir devolviendo
  // `total_vale_blanco` / `vale_blanco` un tiempo (hasta que se recree sin la columna) o no
  // devolverlos: la vista funciona con las dos y no muestra la columna.
  it('no muestra ningún bucket "Vale Blanco" (la RPC ya no trae la columna)', async () => {
    const user = userEvent.setup()
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })

    await user.click(within(tarjeta('Pedro Chofer', '2026-10-04')).getByRole('button', { name: /Detalle/ }))
    await screen.findByText('Kiosco El Sol')

    expect(screen.queryByText(/vale blanco/i)).not.toBeInTheDocument()
    expect(screen.getByText('Otros:')).toBeInTheDocument()
  })

  it('si la RPC todavía devuelve total_vale_blanco, no lo muestra y lo pliega a "Otros" para que el desglose cierre', async () => {
    const user = userEvent.setup()
    resumenes = [fila({ total_vale_blanco: 4000, total_otros: 1000, total_efectivo: 50000, total_transferencia: 15000, total_general: 70000 })]
    rpcMock.mockImplementation((nombre: string) => {
      if (nombre === 'obtener_resumen_rendiciones') return Promise.resolve({ data: resumenes, error: null })
      if (nombre === 'obtener_detalle_rendicion') {
        return Promise.resolve({ data: [{ ...DETALLE[0], otros: 1000, vale_blanco: 4000 }], error: null })
      }
      return Promise.resolve({ data: null, error: null })
    })
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    await user.click(screen.getByRole('button', { name: /Detalle/ }))
    await screen.findByText('Kiosco El Sol')

    expect(screen.queryByText(/vale blanco/i)).not.toBeInTheDocument()
    expect(screen.getByText('Otros:').parentElement).toHaveTextContent(/5\.000/)
  })

  it('si el detalle falla lo dice, no lo disfraza de "sin datos"', async () => {
    const user = userEvent.setup()
    rpcMock.mockImplementation((nombre: string) => {
      if (nombre === 'obtener_resumen_rendiciones') return Promise.resolve({ data: [PENDIENTE], error: null })
      if (nombre === 'obtener_detalle_rendicion') return Promise.resolve({ data: null, error: { message: 'tipo mal declarado' } })
      return Promise.resolve({ data: null, error: null })
    })
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    await user.click(screen.getByRole('button', { name: /Detalle/ }))

    expect(await screen.findByText(/No se pudo cargar el detalle: tipo mal declarado/)).toBeInTheDocument()
  })
})

// =============================================================================
// #724 — EL TRANSPORTISTA VE SUS COBROS
// =============================================================================

describe('VistaRendiciones — gastos pagados con la plata de la rendición', () => {
  const CON_GASTO = fila({ total_efectivo: 50000, total_gastos: 8000, cantidad_gastos: 1 })

  it('fetchResumen pide obtener_gastos_rendiciones con el mismo rango y transportista', async () => {
    await renderVista()
    await waitFor(() => expect(llamadas('obtener_gastos_rendiciones')).toHaveLength(1))

    expect(llamadas('obtener_gastos_rendiciones')[0][1]).toEqual(llamadas('obtener_resumen_rendiciones')[0][1])
  })

  it('la tarjeta muestra el efectivo a entregar, la cuenta y el gasto', async () => {
    resumenes = [CON_GASTO]
    gastosRendicion = [COMBUSTIBLE]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    const t = tarjeta('Tito Transportista', '2026-10-05')
    expect(within(t).getByText('Efectivo a entregar')).toBeInTheDocument()
    expect(within(t).getByText('Efectivo a entregar').parentElement).toHaveTextContent(/42\.000,00/)
    expect(within(t).getByText(/de 1 gasto pagado con esa plata/)).toBeInTheDocument()
    expect(within(t).getByText(/Combustible · Partner AC456EF/)).toBeInTheDocument()
    expect(within(t).queryByText(/Los gastos superan/)).toBeNull()
  })

  it('con dos gastos dice "gastos pagados" en plural', async () => {
    resumenes = [fila({ total_efectivo: 50000, total_gastos: 10000, cantidad_gastos: 2 })]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    expect(screen.getByText(/de 2 gastos pagados con esa plata/)).toBeInTheDocument()
  })

  it('negativo: efectivo 0 y gastos 5000 avisa que los gastos superan el efectivo', async () => {
    resumenes = [fila({ total_efectivo: 0, total_gastos: 5000, cantidad_gastos: 1 })]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    expect(screen.getByText('Los gastos superan el efectivo cobrado.')).toBeInTheDocument()
    expect(screen.getByText('Efectivo a entregar').parentElement!.querySelector('p.text-red-600')).not.toBeNull()
  })

  it('sin efectivo ni gastos no hay bloque', async () => {
    resumenes = [fila({ total_efectivo: 0, total_gastos: 0, cantidad_gastos: 0 })]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    expect(screen.queryByText('Efectivo a entregar')).toBeNull()
  })

  it('el cierre recibe transportistaId, totalEfectivo y los gastos de su tarjeta', async () => {
    const user = userEvent.setup()
    resumenes = [CON_GASTO]
    gastosRendicion = [COMBUSTIBLE]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    await user.click(screen.getByRole('button', { name: 'Cerrar rendición' }))
    const modal = await screen.findByRole('dialog', { name: 'Cerrar rendición' })

    expect(modal).toHaveTextContent('props: tr-1 efectivo 50000 gastos [7]')
  })

  it('el cierre recibe lo cobrado de su tarjeta por forma de pago, para mandarlo como visto (#1547)', async () => {
    const user = userEvent.setup()
    resumenes = [fila({ total_cheque: 1000, total_tarjeta: 3000, total_otros: 400, total_adelanto_sueldo: 9999 })]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    await user.click(screen.getByRole('button', { name: 'Cerrar rendición' }))
    const modal = await screen.findByRole('dialog', { name: 'Cerrar rendición' })

    expect(modal).toHaveTextContent('cobros ' + JSON.stringify({
      efectivo: 50000, transferencia: 20000, cheque: 1000, cuenta_corriente: 0, tarjeta: 3000, otros: 400, entregas: 60000,
    }))
  })

  it('el transportista ve su efectivo a entregar en Mis cobros', async () => {
    roles.isAdmin = false
    roles.isTransportista = true
    resumenes = [CON_GASTO]
    gastosRendicion = [COMBUSTIBLE]
    await renderVista('Mis cobros')
    await screen.findByText('Tito Transportista', { selector: 'span' })

    const t = tarjeta('Tito Transportista', '2026-10-05')
    expect(within(t).getByText('Efectivo a entregar').parentElement).toHaveTextContent(/42\.000,00/)
    expect(within(t).getByText(/Combustible · Partner AC456EF/)).toBeInTheDocument()
  })
})

describe('VistaRendiciones — ficha del cliente (#1315)', () => {
  it('"Ver ficha del cliente" abre la ficha de un cliente dado de baja, resuelto por id', async () => {
    const pagos = [{
      pago_id: 91, created_at: '2026-10-05T15:00:00Z', monto: 50000, forma_pago: 'efectivo',
      referencia: null, notas: null, pedido_id: 501, pedido_fecha: '2026-10-04',
      pedido_estado: 'entregado', pedido_total: 50000, cobrado_por: 'Tito Transportista',
      es_entrega_del_dia: true,
    }]
    rpcMock.mockImplementation((nombre: string) => {
      if (nombre === 'obtener_resumen_rendiciones') return Promise.resolve({ data: resumenes, error: null })
      if (nombre === 'obtener_gastos_rendiciones') return Promise.resolve({ data: gastosRendicion, error: null })
      if (nombre === 'obtener_detalle_rendicion') return Promise.resolve({ data: DETALLE, error: null })
      if (nombre === 'obtener_pagos_rendicion_cliente') return Promise.resolve({ data: pagos, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    const user = userEvent.setup()
    await renderVista()
    await screen.findAllByText('Tito Transportista', { selector: 'span' })

    await user.click(within(tarjeta('Tito Transportista', '2026-10-05')).getByRole('button', { name: /Detalle/ }))
    await user.click(await screen.findByText('Kiosco El Sol'))
    expect(screen.queryByRole('dialog', { name: 'Ficha cliente' })).toBeNull()

    await user.click(await screen.findByRole('button', { name: /Ver ficha del cliente/ }))
    expect(await screen.findByRole('dialog', { name: 'Ficha cliente' })).toBeInTheDocument()
    expect(useClienteQueryMock).toHaveBeenLastCalledWith('7')
  })

  it('el pedido de cada pago lleva a ese pedido (16-6)', async () => {
    const pago = {
      pago_id: 91, created_at: '2026-10-05T15:00:00Z', monto: 50000, forma_pago: 'efectivo',
      pedido_id: 501, pedido_fecha: '2026-10-04', cobrado_por: 'Tito Transportista', es_entrega_del_dia: true,
    }
    const base = rpcMock.getMockImplementation()!
    rpcMock.mockImplementation((nombre: string) =>
      nombre === 'obtener_pagos_rendicion_cliente' ? Promise.resolve({ data: [pago], error: null }) : base(nombre))
    const user = userEvent.setup()
    await renderVista()
    await screen.findAllByText('Tito Transportista', { selector: 'span' })

    await user.click(within(tarjeta('Tito Transportista', '2026-10-05')).getByRole('button', { name: /Detalle/ }))
    await user.click(await screen.findByText('Kiosco El Sol'))
    expect(await screen.findByRole('link', { name: 'Pedido #501' })).toHaveAttribute('href', '/pedidos?pedido=501')
  })
})

describe('VistaRendiciones — transportista (#724)', () => {
  const PAGOS = [
    {
      pago_id: 91, created_at: '2026-10-05T15:00:00Z', monto: 50000, forma_pago: 'efectivo',
      referencia: null, notas: null, pedido_id: 501, pedido_fecha: '2026-10-04',
      pedido_estado: 'entregado', pedido_total: 50000, cobrado_por: 'Tito Transportista',
      es_entrega_del_dia: true,
    },
  ]

  beforeEach(() => {
    roles.isAdmin = false
    roles.isTransportista = true
    // La RPC ya le devuelve sólo lo suyo (rama de #724): acá, dos días de tr-1.
    resumenes = [PENDIENTE, DISCONFORME]
    rpcMock.mockImplementation((nombre: string) => {
      if (nombre === 'obtener_resumen_rendiciones') return Promise.resolve({ data: resumenes, error: null })
      if (nombre === 'obtener_gastos_rendiciones') return Promise.resolve({ data: gastosRendicion, error: null })
      if (nombre === 'obtener_detalle_rendicion') return Promise.resolve({ data: DETALLE, error: null })
      if (nombre === 'obtener_pagos_rendicion_cliente') return Promise.resolve({ data: PAGOS, error: null })
      return Promise.resolve({ data: null, error: null })
    })
  })

  it('pide el resumen sin transportista (null = él: el servidor recorta a su fila)', async () => {
    await renderVista('Mis cobros')
    const args = llamadas('obtener_resumen_rendiciones')[0][1] as Record<string, unknown>
    expect(args.p_transportista_id).toBeNull()
  })

  it('el título es "Mis cobros" y no tiene filtro de transportista ni "Entregado sin cobrar"', async () => {
    await renderVista('Mis cobros')
    await screen.findAllByText('Tito Transportista', { selector: 'span' })

    expect(screen.queryByRole('heading', { name: 'Rendiciones Diarias' })).toBeNull()
    expect(screen.queryByRole('option', { name: 'Todos' })).toBeNull()
    expect(screen.queryByRole('option', { name: 'Pedro Chofer' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Entregado sin cobrar/ })).toBeNull()
    // Lo que sí tiene: el rango, el filtro de estado y refrescar.
    expect(document.querySelectorAll('input[type="date"]')).toHaveLength(2)
    expect(filtroEstado()).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Refrescar/ })).toBeInTheDocument()
  })

  it('ve el estado de cada día pero ninguna acción de control', async () => {
    await renderVista('Mis cobros')
    await screen.findAllByText('Tito Transportista', { selector: 'span' })

    expect(tarjeta('Tito Transportista', '2026-10-05')).toHaveTextContent('Pendiente')
    expect(tarjeta('Tito Transportista', '2026-10-03')).toHaveTextContent('Disconformidad')
    expect(screen.queryByRole('button', { name: 'Cerrar rendición' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Editar cierre' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Resolver' })).toBeNull()
  })

  it('el pedido de un pago es texto, no un enlace (16-6)', async () => {
    const user = userEvent.setup()
    await renderVista('Mis cobros')
    await screen.findAllByText('Tito Transportista', { selector: 'span' })

    await user.click(within(tarjeta('Tito Transportista', '2026-10-05')).getByRole('button', { name: /Detalle/ }))
    await user.click(await screen.findByText('Kiosco El Sol'))
    expect(await screen.findByText(/Pedido #501/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /501/ })).not.toBeInTheDocument()
  })

  it('abre el detalle de su día con su id, y los pagos de un cliente, sin "Ver ficha del cliente"', async () => {
    const user = userEvent.setup()
    await renderVista('Mis cobros')
    await screen.findAllByText('Tito Transportista', { selector: 'span' })

    await user.click(within(tarjeta('Tito Transportista', '2026-10-05')).getByRole('button', { name: /Detalle/ }))
    await waitFor(() => expect(llamadas('obtener_detalle_rendicion')).toHaveLength(1))
    expect(llamadas('obtener_detalle_rendicion')[0][1]).toEqual({ p_fecha: '2026-10-05', p_transportista_id: 'tr-1' })

    await user.click(await screen.findByText('Kiosco El Sol'))
    await waitFor(() => expect(llamadas('obtener_pagos_rendicion_cliente')).toHaveLength(1))
    expect(llamadas('obtener_pagos_rendicion_cliente')[0][1]).toEqual({
      p_fecha: '2026-10-05', p_transportista_id: 'tr-1', p_cliente_id: 7,
    })
    expect(await screen.findByText(/Pedido #501/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Ver ficha del cliente/ })).toBeNull()
  })

  it('el preventista que también reparte ve lo mismo que el transportista', async () => {
    roles.isPreventista = true
    await renderVista('Mis cobros')
    await screen.findAllByText('Tito Transportista', { selector: 'span' })
    expect(screen.queryByRole('button', { name: 'Cerrar rendición' })).toBeNull()
    expect(screen.queryByRole('option', { name: 'Todos' })).toBeNull()
  })
})

describe('VistaRendiciones — el encargado sigue viendo la de oficina (#724)', () => {
  it('con título, filtro de transportista y acciones', async () => {
    roles.isAdmin = false
    roles.isEncargado = true
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })
    expect(filtroTransportista()).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cerrar rendición' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Entregado sin cobrar/ })).toBeInTheDocument()
  })

  it('el encargado que además tiene rol de transportista sigue en la de oficina', async () => {
    roles.isAdmin = false
    roles.isEncargado = true
    roles.isTransportista = true
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })
    expect(filtroTransportista()).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Cerrar rendición' })).toBeInTheDocument()
  })

  it('no cierra ni resuelve la suya, y sí la de otro (#1328)', async () => {
    roles.isAdmin = false
    roles.isEncargado = true
    roles.user = { id: 'tr-1' }
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })
    // tr-1 tiene la pendiente y la disconforme; tr-2, la confirmada y la resuelta.
    expect(screen.getAllByText('Tu rendición la confirma otro encargado o un admin')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: 'Cerrar rendición' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Resolver' })).toBeNull()
    // La de otro, confirmada por otro: no la reabre el encargado (ola 3, #1730): la reabre quien la cerró o un admin.
    expect(screen.queryByRole('button', { name: 'Reabrir control' })).toBeNull()
    expect(screen.getAllByText(/^La reabre .*un admin$/).length).toBeGreaterThan(0)
  })

  it('el admin sigue cerrando la suya (#1328)', async () => {
    roles.user = { id: 'tr-1' }
    await renderVista()
    expect(await screen.findByRole('button', { name: 'Cerrar rendición' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Resolver' })).toBeInTheDocument()
  })
})

// =============================================================================
// #1011 — EL ERROR DEL DETALLE SE NORMALIZA
// =============================================================================

describe('VistaRendiciones — errores del detalle normalizados (#1011)', () => {
  // Las dos formas reales de supabase-js (ver errorDeSupabase.test.ts).
  const ERROR_DE_RED = { message: 'TypeError: Failed to fetch', details: '', hint: '', code: '' }
  const ERROR_DE_SERVIDOR = { message: 'Acceso denegado: se requiere rol admin', details: '', hint: '', code: '42501' }

  function detalleFalla(error: unknown) {
    rpcMock.mockImplementation((nombre: string) => {
      if (nombre === 'obtener_resumen_rendiciones') return Promise.resolve({ data: [PENDIENTE], error: null })
      if (nombre === 'obtener_detalle_rendicion') return Promise.resolve({ data: null, error })
      return Promise.resolve({ data: null, error: null })
    })
  }

  async function expandir() {
    const user = userEvent.setup()
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })
    await user.click(screen.getByRole('button', { name: /Detalle/ }))
  }

  it('un fallo de red dice que no hay conexión, sin "Failed to fetch"', async () => {
    detalleFalla(ERROR_DE_RED)
    await expandir()

    expect(await screen.findByText(/No se pudo cargar el detalle: Sin conexión/)).toBeInTheDocument()
    expect(screen.queryByText(/failed to fetch/i)).toBeNull()
  })

  it('un error del servidor conserva su mensaje', async () => {
    detalleFalla(ERROR_DE_SERVIDOR)
    await expandir()

    expect(await screen.findByText(/No se pudo cargar el detalle: Acceso denegado: se requiere rol admin/)).toBeInTheDocument()
  })

  it('un fallo de red al traer los pagos de un cliente también se traduce', async () => {
    const user = userEvent.setup()
    rpcMock.mockImplementation((nombre: string) => {
      if (nombre === 'obtener_resumen_rendiciones') return Promise.resolve({ data: [PENDIENTE], error: null })
      if (nombre === 'obtener_detalle_rendicion') return Promise.resolve({ data: DETALLE, error: null })
      if (nombre === 'obtener_pagos_rendicion_cliente') return Promise.resolve({ data: null, error: ERROR_DE_RED })
      return Promise.resolve({ data: null, error: null })
    })
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })
    await user.click(screen.getByRole('button', { name: /Detalle/ }))
    await user.click(await screen.findByText('Kiosco El Sol'))

    expect(await screen.findByText(/No se pudo cargar el detalle: Sin conexión/)).toBeInTheDocument()
    expect(screen.queryByText(/failed to fetch/i)).toBeNull()
  })
})

describe('VistaRendiciones — pagos al personal con la plata de la rendición', () => {
  const norm = (t: string): string => t.replace(/\s/g, ' ')
  const CON_PAGO = fila({
    total_efectivo: 500000, total_gastos: 50000, cantidad_gastos: 1, total_pagos_personal: 100000,
  })

  it('resta los pagos y lo dice en la línea', async () => {
    resumenes = [CON_PAGO]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    const t = tarjeta('Tito Transportista', '2026-10-05')
    expect(within(t).getByText('Efectivo a entregar').parentElement).toHaveTextContent(/350\.000,00/)
    expect(within(t).getByText(/pagados al personal con esa plata/)).toHaveTextContent(norm(
      `${formatPrecio(500000)} cobrados en efectivo − ${formatPrecio(50000)} de 1 gasto pagado con esa plata − ${formatPrecio(100000)} pagados al personal con esa plata`,
    ))
  })

  it('sin gastos, la línea sólo trae el efectivo y los pagos', async () => {
    resumenes = [fila({ total_efectivo: 500000, total_pagos_personal: 100000 })]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    expect(screen.getByText(/pagados al personal con esa plata/)).toHaveTextContent(norm(
      `${formatPrecio(500000)} cobrados en efectivo − ${formatPrecio(100000)} pagados al personal con esa plata`,
    ))
  })

  it('sin pagos, el texto es el de hoy', async () => {
    resumenes = [fila({ total_efectivo: 50000, total_gastos: 8000, cantidad_gastos: 1 })]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    expect(screen.getByText(/de 1 gasto pagado con esa plata$/)).toBeInTheDocument()
    expect(screen.queryByText(/personal/)).toBeNull()
  })

  it('un día con sólo un pago muestra el bloque y avisa que superan el efectivo', async () => {
    resumenes = [fila({ total_efectivo: 0, total_pagos_personal: 100000 })]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    expect(screen.getByText('Efectivo a entregar')).toBeInTheDocument()
    expect(screen.getByText('Los gastos y los pagos al personal superan el efectivo cobrado.')).toBeInTheDocument()
    expect(screen.queryByText('Los gastos superan el efectivo cobrado.')).toBeNull()
  })

  it('con el efectivo negativo y sólo gastos, sigue el aviso de siempre', async () => {
    resumenes = [fila({ total_efectivo: 0, total_gastos: 5000, cantidad_gastos: 1 })]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    expect(screen.getByText('Los gastos superan el efectivo cobrado.')).toBeInTheDocument()
  })

  it('no hay ningún nombre de empleado, aunque el resumen traiga uno de más', async () => {
    resumenes = [{ ...CON_PAGO, empleado_nombre: 'Lucía Herrera' } as unknown as ReturnType<typeof fila>]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    expect(screen.queryByText(/Lucía|Herrera/)).toBeNull()
  })

  it('el cierre recibe el total pagado al personal', async () => {
    const user = userEvent.setup()
    resumenes = [CON_PAGO]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    await user.click(screen.getByRole('button', { name: 'Cerrar rendición' }))
    expect(await screen.findByText('pagos personal 100000')).toBeInTheDocument()
  })
})


// =============================================================================
// GASTOS 6 — FALTANTES DE RENDICIÓN: quién resuelve, deshacer y lo imputado
// =============================================================================

describe('VistaRendiciones — faltantes de la rendición (gastos 6)', () => {
  const norm = (t: string): string => t.replace(/\s/g, ' ')
  const FALTANTE_EMPLEADO = {
    id: 3, transportista_id: 'tr-1', fecha: '2026-10-05', causal: 'empleado', monto: 5000, observacion: 'Faltó en la caja',
    empleado: { id: 9, nombre: 'Marcos Delgado' }, gasto_id: null, rubro_nombre: null,
    creado_por_nombre: 'Ana Admin', created_at: '2026-11-03T12:00:00Z',
  }
  const FALTANTE_ROBO = {
    id: 4, transportista_id: 'tr-1', fecha: '2026-10-05', causal: 'robo_perdida', monto: 8000, observacion: null,
    empleado: null, gasto_id: 7, rubro_nombre: 'Faltantes de caja',
    creado_por_nombre: 'Ana Admin', created_at: '2026-11-03T12:00:00Z',
  }

  it('el encargado ve "La resuelve un admin" y no el botón', async () => {
    roles.isAdmin = false
    roles.isEncargado = true
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })

    const disc = tarjeta('Tito Transportista', '2026-10-03')
    expect(within(disc).getByText('La resuelve un admin')).toBeInTheDocument()
    expect(within(disc).queryByRole('button', { name: 'Resolver' })).toBeNull()
    // T5: el cierre de una disconformidad lo corrige sólo un admin.
    expect(within(disc).queryByRole('button', { name: 'Editar cierre' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Deshacer resolución' })).toBeNull()
  })

  it('el admin ve Resolver y le pasa al modal a entregar, gastos y pagos', async () => {
    resumenes = [fila({
      fecha: '2026-10-05', estado: 'disconformidad', observaciones: 'Faltan 5000',
      total_efectivo: 50000, total_gastos: 8000, cantidad_gastos: 1, total_pagos_personal: 10000,
    })]
    gastosRendicion = [COMBUSTIBLE]
    const user = userEvent.setup()
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    await user.click(screen.getByRole('button', { name: 'Resolver' }))
    const modal = await screen.findByRole('dialog', { name: 'Resolver rendición' })

    expect(modal).toHaveTextContent('props: tr-1 entregar 32000 gastos [7] pagos 10000')
  })

  it('el admin ve Deshacer en una resuelta y en una con faltantes, y en ninguna otra', async () => {
    resumenes = [
      fila({ fecha: '2026-10-05', estado: 'pendiente' }),
      fila({ fecha: '2026-10-04', estado: 'disconformidad' }),
      fila({ fecha: '2026-10-03', estado: 'resuelta' }),
      fila({ fecha: '2026-10-02', estado: 'pendiente', total_faltantes_empleados: 5000 }),
    ]
    faltantesRendicion = [{ ...FALTANTE_EMPLEADO, fecha: '2026-10-02' }]
    await renderVista()
    await screen.findAllByText('Tito Transportista', { selector: 'span' })

    const conBoton = (fecha: string) =>
      within(tarjeta('Tito Transportista', fecha)).queryByRole('button', { name: 'Deshacer resolución' })
    expect(conBoton('2026-10-05')).toBeNull()
    expect(conBoton('2026-10-04')).toBeNull()
    expect(conBoton('2026-10-03')).toBeInTheDocument()
    expect(conBoton('2026-10-02')).toBeInTheDocument()
  })

  it('el encargado no ve Deshacer ni en una resuelta', async () => {
    roles.isAdmin = false
    roles.isEncargado = true
    await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })

    expect(screen.queryByRole('button', { name: 'Deshacer resolución' })).toBeNull()
  })

  it('deshacer manda el motivo, refresca, avisa e invalida gastos y personal', async () => {
    const user = userEvent.setup()
    const queryClient = await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })
    const invalidar = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(within(tarjeta('Pedro Chofer', '2026-10-02')).getByRole('button', { name: 'Deshacer resolución' }))
    const modal = await screen.findByRole('dialog', { name: 'Deshacer resolución' })
    expect(modal).toHaveTextContent('deshacer 2026-10-02 Pedro Chofer')
    await user.click(within(modal).getByRole('button', { name: 'stub-deshacer' }))

    await waitFor(() => expect(llamadas('deshacer_resolucion_rendicion')).toHaveLength(1))
    expect(llamadas('deshacer_resolucion_rendicion')[0][1]).toEqual({
      p_fecha: '2026-10-02', p_transportista_id: 'tr-2', p_motivo: 'me equivoqué',
    })
    await waitFor(() => expect(notifyMock.success).toHaveBeenCalledWith('Resolución deshecha'))
    await waitFor(() => expect(llamadas('obtener_resumen_rendiciones')).toHaveLength(2))
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ['gastos'] })
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ['personal', 1] })
    expect(screen.queryByRole('dialog', { name: 'Deshacer resolución' })).toBeNull()
  })

  it('el modal de deshacer recibe las mismas líneas que la tarjeta', async () => {
    resumenes = [fila({ estado: 'resuelta', total_efectivo: 50000, total_faltantes_empleados: 5000 })]
    faltantesRendicion = [FALTANTE_EMPLEADO, FALTANTE_ROBO]
    const user = userEvent.setup()
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    await user.click(screen.getByRole('button', { name: 'Deshacer resolución' }))

    expect(await screen.findByRole('dialog', { name: 'Deshacer resolución' })).toHaveTextContent('faltantes [3,4]')
  })

  it('resolver también invalida gastos y personal', async () => {
    const user = userEvent.setup()
    const queryClient = await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })
    const invalidar = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(within(tarjeta('Tito Transportista', '2026-10-03')).getByRole('button', { name: 'Resolver' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Resolver rendición' })).getByRole('button', { name: 'stub-resolver' }))

    await waitFor(() => expect(notifyMock.success).toHaveBeenCalledWith('Disconformidad resuelta'))
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ['gastos'] })
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ['personal', 1] })
  })

  it('si deshacer falla, el modal sigue abierto y igual se invalida (pudo haber llegado)', async () => {
    const user = userEvent.setup()
    const queryClient = await renderVista()
    await screen.findAllByText('Pedro Chofer', { selector: 'span' })
    rpcMock.mockImplementation((nombre: string) => {
      if (nombre === 'deshacer_resolucion_rendicion') {
        return Promise.resolve({ data: null, error: { message: 'La resolución cambió mientras la deshacías: volvé a intentar', code: 'P0001' } })
      }
      if (nombre === 'obtener_resumen_rendiciones') return Promise.resolve({ data: resumenes, error: null })
      return Promise.resolve({ data: null, error: null })
    })
    const invalidar = vi.spyOn(queryClient, 'invalidateQueries')

    await user.click(within(tarjeta('Pedro Chofer', '2026-10-02')).getByRole('button', { name: 'Deshacer resolución' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Deshacer resolución' })).getByRole('button', { name: 'stub-deshacer' }))

    await waitFor(() => expect(invalidar).toHaveBeenCalledWith({ queryKey: ['personal', 1] }))
    expect(notifyMock.success).not.toHaveBeenCalledWith('Resolución deshecha')
    expect(screen.getByRole('dialog', { name: 'Deshacer resolución' })).toBeInTheDocument()
  })

  it('el efectivo resta los faltantes y lo dice en la línea', async () => {
    resumenes = [fila({ total_efectivo: 500000, total_gastos: 50000, cantidad_gastos: 1, total_faltantes_empleados: 20000 })]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    const t = tarjeta('Tito Transportista', '2026-10-05')
    expect(within(t).getByText('Efectivo a entregar').parentElement).toHaveTextContent(/430\.000,00/)
    expect(within(t).getByText(/de faltantes a cargo de empleados/)).toHaveTextContent(norm(
      `${formatPrecio(500000)} cobrados en efectivo − ${formatPrecio(50000)} de 1 gasto pagado con esa plata − ${formatPrecio(20000)} de faltantes a cargo de empleados`,
    ))
  })

  it('con sólo faltantes también aparece el bloque del efectivo', async () => {
    resumenes = [fila({ total_efectivo: 0, total_faltantes_empleados: 5000 })]
    faltantesRendicion = [FALTANTE_EMPLEADO]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    expect(within(tarjeta('Tito Transportista', '2026-10-05')).getByText('Efectivo a entregar')).toBeInTheDocument()
  })

  it('la lista de la diferencia imputada sale en la tarjeta, una línea por faltante', async () => {
    resumenes = [fila({ total_efectivo: 50000, total_gastos: 8000, cantidad_gastos: 1, total_faltantes_empleados: 5000 })]
    gastosRendicion = [COMBUSTIBLE]
    faltantesRendicion = [FALTANTE_EMPLEADO, FALTANTE_ROBO]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    const t = tarjeta('Tito Transportista', '2026-10-05')
    expect(within(t).getByText('Diferencia imputada')).toBeInTheDocument()
    expect(within(t).getByText(norm(`A cargo de Marcos Delgado · ${formatPrecio(5000)} · Faltó en la caja`))).toBeInTheDocument()
    expect(within(t).getByText(norm(`Robo o pérdida · ${formatPrecio(8000)}`))).toBeInTheDocument()
  })

  // Ola 3 (#1730): el sobrante de caja va con su rótulo, no bajo «Diferencia imputada», y no se cobra.
  it('el sobrante de caja va con su rótulo, aparte de la diferencia imputada', async () => {
    resumenes = [fila({ estado: 'resuelta', total_efectivo: 100000, efectivo_contado: 100500 })]
    faltantesRendicion = [{ ...FALTANTE_ROBO, id: 9, causal: 'sobrante', monto: 500, gasto_id: null, rubro_nombre: null,
                            observacion: 'vuelto de más' }]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    const t = tarjeta('Tito Transportista', '2026-10-05')
    expect(within(t).getByText('Sobrante de caja')).toBeInTheDocument()
    expect(within(t).queryByText('Diferencia imputada')).toBeNull()
    expect(within(t).getByText(norm(`Sobrante de caja · ${formatPrecio(500)} · vuelto de más`))).toBeInTheDocument()
    expect(within(t).queryByRole('button', { name: 'Lo pagó el cliente' })).toBeNull()
    expect(within(t).getByText(norm(`Contado al cerrar: ${formatPrecio(100500)} · sobran ${formatPrecio(500)}`))).toBeInTheDocument()
  })

  // Decisión del dueño 01/12: el chofer ve lo contado, la diferencia y la corrección del admin con su motivo.
  it('el chofer ve lo contado, la diferencia y que se corrigió, con el motivo', async () => {
    roles.isAdmin = false
    roles.isTransportista = true
    resumenes = [fila({ estado: 'disconformidad', total_efectivo: 100000, efectivo_contado: 95000,
                        efectivo_contado_original: 90000, contado_corregido_motivo: 'se volvió a contar' })]
    await renderVista('Mis cobros')
    await screen.findByText('Tito Transportista', { selector: 'span' })

    const t = tarjeta('Tito Transportista', '2026-10-05')
    expect(within(t).getByText(norm(`Contado al cerrar: ${formatPrecio(95000)} · faltan ${formatPrecio(5000)}`))).toBeInTheDocument()
    expect(within(t).getByText(norm(`Corregido: se habían contado ${formatPrecio(90000)} · se volvió a contar`))).toBeInTheDocument()
  })

  // #1736 (decisión del dueño 02/12): al reabrir una disconformidad queda la nota del desacuerdo, y se ve.
  it('muestra cada reapertura, y de una disconformidad la nota del desacuerdo', async () => {
    resumenes = [fila({ estado: 'pendiente', total_efectivo: 1000, reaperturas: [
      { reabierta_at: '2026-10-06T15:00:00Z', motivo: 'una entrega era de otro día', estado_anterior: 'disconformidad',
        efectivo_contado: 900, disconformidad_observaciones: 'faltan 100', disconformidad_at: '2026-10-05T23:00:00Z' },
      { reabierta_at: '2026-10-07T15:00:00Z', motivo: 'faltaba un cobro', estado_anterior: 'confirmada',
        efectivo_contado: 1000, disconformidad_observaciones: null, disconformidad_at: null },
    ] })]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    const t = tarjeta('Tito Transportista', '2026-10-05')
    expect(within(t).getByText(norm(`Reabierta ${formatDateTime('2026-10-06T15:00:00Z')}: una entrega era de otro día`
      + ` · se habían contado ${formatPrecio(900)} · estaba en disconformidad desde ${formatDateTime('2026-10-05T23:00:00Z')}: «faltan 100»`)))
      .toBeInTheDocument()
    expect(within(t).getByText(norm(`Reabierta ${formatDateTime('2026-10-07T15:00:00Z')}: faltaba un cobro · se habían contado ${formatPrecio(1000)}`)))
      .toBeInTheDocument()
  })

  it('un gasto de la resolución lleva su marca, y uno común no', async () => {
    resumenes = [fila({ total_efectivo: 50000, total_gastos: 9000, cantidad_gastos: 2 })]
    gastosRendicion = [COMBUSTIBLE, { ...COMBUSTIBLE, id: 8, monto_total: 1000, rubro: { id: 2, nombre: 'Peajes', grupo: 'vehiculos' } }]
    faltantesRendicion = [FALTANTE_ROBO] // gasto_id 7
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    const marcas = within(tarjeta('Tito Transportista', '2026-10-05')).getAllByText('De la resolución de la diferencia')
    expect(marcas).toHaveLength(1)
    expect(marcas[0].parentElement).toHaveTextContent('Combustible')
  })

  it('"Mis cobros" muestra la lista de la diferencia, sin acciones', async () => {
    roles.isAdmin = false
    roles.isTransportista = true
    resumenes = [fila({ estado: 'resuelta', total_efectivo: 50000, total_faltantes_empleados: 5000 })]
    faltantesRendicion = [FALTANTE_EMPLEADO]
    await renderVista('Mis cobros')
    await screen.findByText('Tito Transportista', { selector: 'span' })

    const t = tarjeta('Tito Transportista', '2026-10-05')
    expect(within(t).getByText('Diferencia imputada')).toBeInTheDocument()
    expect(within(t).getByText(/A cargo de Marcos Delgado/)).toBeInTheDocument()
    expect(within(t).queryByRole('button', { name: 'Deshacer resolución' })).toBeNull()
    expect(within(t).queryByRole('button', { name: 'Editar cierre' })).toBeNull()
  })

  it('sin faltantes, la tarjeta queda como hoy', async () => {
    resumenes = [fila({ total_efectivo: 500000, total_gastos: 50000, cantidad_gastos: 1 })]
    gastosRendicion = [COMBUSTIBLE]
    await renderVista()
    await screen.findByText('Tito Transportista', { selector: 'span' })

    const t = tarjeta('Tito Transportista', '2026-10-05')
    expect(within(t).queryByText('Diferencia imputada')).toBeNull()
    expect(within(t).queryByText(/faltantes a cargo de empleados/)).toBeNull()
    expect(within(t).queryByText('De la resolución de la diferencia')).toBeNull()
    expect(within(t).getByText('Efectivo a entregar').parentElement).toHaveTextContent(/450\.000,00/)
  })
})

describe('VistaRendiciones — un error de carga no es «no hay rendiciones» (Fr-B4)', () => {
  const ERROR_DE_RED = { message: 'TypeError: Failed to fetch', details: '', hint: '', code: '' }

  it('si el resumen no carga, muestra el error con «Reintentar» y no el aviso de lista vacía', async () => {
    rpcMock.mockImplementation((nombre: string) => {
      if (nombre === 'obtener_resumen_rendiciones') return Promise.resolve({ data: null, error: ERROR_DE_RED })
      return Promise.resolve({ data: [], error: null })
    })
    await renderVista()

    expect(await screen.findByRole('button', { name: 'Reintentar' })).toBeInTheDocument()
    expect(screen.queryByText(/No hay rendiciones en el rango seleccionado/)).toBeNull()
  })

  it('«Reintentar» vuelve a pedir el mismo rango y, si sale bien, muestra la lista', async () => {
    let falla = true
    rpcMock.mockImplementation((nombre: string) => {
      if (nombre === 'obtener_resumen_rendiciones') {
        return Promise.resolve(falla ? { data: null, error: ERROR_DE_RED } : { data: [PENDIENTE], error: null })
      }
      return Promise.resolve({ data: [], error: null })
    })
    const user = userEvent.setup()
    await renderVista()
    const reintentar = await screen.findByRole('button', { name: 'Reintentar' })

    falla = false
    await user.click(reintentar)

    await screen.findByText('Tito Transportista', { selector: 'span' })
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull()
    const [primera, segunda] = llamadas('obtener_resumen_rendiciones').map(c => c[1])
    expect(segunda).toEqual(primera)
  })

  it('un rango sin rendiciones sigue diciendo que no hay, sin error', async () => {
    resumenes = []
    await renderVista()

    expect(await screen.findByText(/No hay rendiciones en el rango seleccionado/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reintentar' })).toBeNull()
  })
})

// Ola 3 (#1730, decisión del dueño 01/12): el resumen del mes de las diferencias de caja, sólo para la oficina.
describe('VistaRendiciones — diferencias de caja del mes', () => {
  it('la oficina ve «Faltantes sin imputar / Sobrante de caja» del mes de «Hasta»', async () => {
    const base = rpcMock.getMockImplementation()!
    rpcMock.mockImplementation((nombre: string, args: unknown) => nombre === 'diferencias_caja_mes'
      ? Promise.resolve({ data: { faltantes_sin_imputar: 2100, sobrante_caja: 5500 }, error: null })
      : base(nombre, args))
    await renderVista()
    await waitFor(() => expect(screen.getByText(/Faltantes sin imputar:/)).toBeInTheDocument())
    expect(llamadas('diferencias_caja_mes')[0][1]).toEqual({ p_mes: `${fechaLocalISO().slice(0, 7)}-01` })
  })

  it('el chofer no lo ve ni lo pide', async () => {
    roles.isAdmin = false
    roles.isTransportista = true
    await renderVista('Mis cobros')
    await screen.findAllByText('Tito Transportista', { selector: 'span' })
    expect(llamadas('diferencias_caja_mes')).toHaveLength(0)
    expect(screen.queryByText(/Faltantes sin imputar:/)).toBeNull()
  })
})

// 16-2: volver a la pantalla y encontrar los filtros como estaban.
describe('VistaRendiciones — los filtros al volver', () => {
  const ultimoResumen = () => llamadas('obtener_resumen_rendiciones').slice(-1)[0][1] as
    { p_fecha_desde: string; p_fecha_hasta: string; p_transportista_id: string | null }

  beforeEach(() => {
    olvidarFiltrosRecordados()
    roles.user = { id: 'u-oficina' }
  })

  it('siguen puestos, la primera consulta ya va con ellos y «Limpiar» los devuelve a fábrica', async () => {
    const user = userEvent.setup()
    await renderVista()
    const fabrica = ultimoResumen()
    expect(screen.queryByRole('button', { name: 'Limpiar' })).toBeNull()
    await user.selectOptions(filtroTransportista(), 'tr-2')
    await user.selectOptions(filtroEstado(), 'pendientes')
    cleanup()
    rpcMock.mockClear()

    await renderVista()
    expect(filtroTransportista()).toHaveValue('tr-2')
    expect(filtroEstado()).toHaveValue('pendientes')
    expect((llamadas('obtener_resumen_rendiciones')[0][1] as { p_transportista_id: string }).p_transportista_id).toBe('tr-2')

    await user.click(screen.getByRole('button', { name: 'Limpiar' }))
    expect(filtroEstado()).toHaveValue('todas')
    await waitFor(() => expect(ultimoResumen()).toEqual(fabrica))
    expect(screen.queryByRole('button', { name: 'Limpiar' })).toBeNull()
  })
})

describe('VistaRendiciones — desde qué día se cierran las cajas', () => {
  const conFecha = (cierra: string | null) => {
    rpcMock.mockImplementation((nombre: string) => Promise.resolve({
      error: null,
      data: nombre === 'obtener_resumen_rendiciones' ? [PENDIENTE, fila({ fecha: '2026-10-01', transportista_id: 'tr-2', transportista_nombre: 'Pedro Chofer' }), DISCONFORME]
        : nombre === 'politica_comercial_reservada' ? [{ cierra_cajas_desde: cierra }]
        : nombre === 'cajas_sin_cerrar' ? [{ sucursal: 'Tucumán', cierra_desde: cierra, cantidad: cierra ? 1 : 0, mas_vieja: cierra, ultima_cerrada: null }]
        : null,
    }))
  }
  const cifraPendientes = () => screen.getByText('Pendientes', { selector: 'p' }).nextElementSibling?.textContent

  it('lo anterior queda «Sin controlar», fuera de «Pendientes», y se puede cerrar igual; una diferencia vieja no se esconde', async () => {
    conFecha('2026-10-05')
    await renderVista()
    await waitFor(() => expect(tarjeta('Pedro Chofer', '2026-10-01')).toHaveTextContent('Sin controlar'))
    expect(tarjeta('Pedro Chofer', '2026-10-01')).not.toHaveTextContent('Pendiente')
    expect(within(tarjeta('Pedro Chofer', '2026-10-01')).getByRole('button', { name: 'Cerrar rendición' })).toBeEnabled()
    expect(cifraPendientes()).toBe('1')
    expect(screen.getByText('Pendiente de control')).toBeInTheDocument()
    expect(screen.getAllByText('Disconformidad', { selector: 'span' })).toHaveLength(1)
    expect(await screen.findByText('Tucumán: 1 caja sin cerrar desde el 05/10/2026 · última cerrada: nunca')).toBeInTheDocument()
  })

  it('sin fecha de arranque, todo como siempre', async () => {
    conFecha(null)
    await renderVista()
    await waitFor(() => expect(cifraPendientes()).toBe('2'))
    expect(screen.queryByText(/sin controlar/i)).toBeNull()
    expect(screen.queryByText(/sin cerrar/)).toBeNull()
    expect(screen.queryByRole('option', { name: 'Sin cerrar' })).toBeNull()
  })
})

describe('VistaRendiciones — «Verlas» del aviso de cajas sin cerrar', () => {
  const conAviso = (filas: unknown[]) => {
    olvidarFiltrosRecordados()
    rpcMock.mockImplementation((nombre: string) => Promise.resolve({
      error: null,
      data: nombre === 'cajas_sin_cerrar'
        ? [{ sucursal: 'Tucumán', cierra_desde: '2026-01-05', cantidad: 1, mas_vieja: '2026-10-03', ultima_cerrada: null }]
        : nombre === 'politica_comercial_reservada' ? [{ cierra_cajas_desde: '2026-01-05' }]
          : nombre === 'obtener_resumen_rendiciones' ? filas : [],
    }))
  }

  it('con sólo una caja en disconformidad, la muestra: el aviso la cuenta', async () => {
    conAviso([DISCONFORME, CONFIRMADA, RESUELTA])
    const user = userEvent.setup()
    await renderVista()

    await user.click(await screen.findByRole('button', { name: 'Verlas' }))

    await waitFor(() => expect(screen.getByDisplayValue('Sin cerrar')).toBeInTheDocument())
    expect(tarjeta('Tito Transportista', '2026-10-03')).toHaveTextContent('Disconformidad')
    expect(screen.queryByText('No hay rendiciones en el rango seleccionado')).toBeNull()
    expect(screen.queryByText('Pedro Chofer', { selector: 'span' })).toBeNull()
  })

  it('pone las sin cerrar desde que la sucursal cierra hasta hace 3 días (lo que cuenta el aviso), de todos los transportistas', async () => {
    conAviso(resumenes)
    const user = userEvent.setup()
    await renderVista()
    await user.selectOptions(filtroTransportista(), 'tr-1')

    await user.click(await screen.findByRole('button', { name: 'Verlas' }))

    await waitFor(() => expect(llamadas('obtener_resumen_rendiciones').slice(-1)[0]?.[1]).toEqual(
      { p_fecha_desde: '2026-01-05', p_fecha_hasta: fechaHaceDias(3), p_transportista_id: null }))
    expect(filtroTransportista()).toHaveValue('')
    expect(screen.getByDisplayValue('Sin cerrar')).toBeInTheDocument()
  })
})
