/** Contar antes de ver, en la lista: la caja que ya se contó se ve, y los totales de arriba no la delatan. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { rpcMock, politica, lectura } = vi.hoisted(() => ({
  rpcMock: vi.fn(), politica: { contarAntesDeVer: true },
  lectura: { isError: false, refetch: vi.fn() },
}))
vi.mock('../../../lib/supabase', () => ({ supabase: { rpc: rpcMock }, setSucursalHeader: vi.fn(), getSucursalHeader: () => null }))
vi.mock('../../../hooks/supabase/base', () => ({
  supabase: { rpc: rpcMock, from: () => ({ select: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) },
  setErrorNotifier: vi.fn(), notifyError: vi.fn(), handleSupabaseError: vi.fn(),
}))
vi.mock('../../../hooks/queries/usePoliticasComercialesQuery', async (original) => ({
  ...await original<Record<string, unknown>>(),
  usePoliticasComercialesQuery: () => ({ politicas: { cierraCajasDesde: null, ...politica }, isLoading: false, ...lectura }),
}))
vi.mock('../../../contexts/NotificationContext', () => ({ useNotification: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() }) }))
vi.mock('../../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({ isAdmin: false, isEncargado: true, isPreventista: false, isTransportista: false, user: { id: 'u-ana' } }),
}))
vi.mock('../../../hooks/queries', () => ({
  useTransportistasQuery: () => ({ data: [{ id: 'tr-1', nombre: 'Tito' }] }),
  useUsuariosQuery: () => ({ data: [] }),
  useClienteQuery: () => ({ data: undefined }),
  gastosKeys: { todas: () => ['gastos'] },
  personalKeys: { all: () => ['personal'] },
}))
vi.mock('../../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1 }) }))

// Lo que la ventana de cierre le pide a la base para cargar un gasto.
vi.mock('../../../hooks/queries/usePersonalQuery', () => ({ useEmpleadosParaElegirQuery: () => ({ data: [] }) }))
vi.mock('../../../hooks/usePropsModalGasto', () => ({
  usePropsModalGasto: () => ({
    rubros: [], vehiculos: [], sucursalActual: { id: 1, nombre: 'Centro' }, sucursalesUsuario: [], sucursalesActivas: [],
    esAdmin: false, usuarioId: 'u-ana', tieneTodasLasSucursales: false, onCrearRubro: undefined,
  }),
}))

import VistaRendiciones from '../VistaRendiciones'
// La vista la carga recién al abrirla: ya cargada, la espera del test no depende de cuánto tarde.
import '../../modals/ModalCerrarRendicion'

// Efectivo $ 10.000 + transferencia $ 2.000; de entregas $ 9.500 y de cuenta corriente $ 2.500; un gasto de $ 1.000.
const fila = (extra: Record<string, unknown>) => ({
  fecha: '2026-12-28', transportista_id: 'tr-1', transportista_nombre: 'Tito', total_efectivo: 10000, total_transferencia: 2000,
  total_cheque: 0, total_cuenta_corriente: 0, total_tarjeta: 0, total_otros: 0, total_adelanto_sueldo: 0, total_general: 12000,
  total_entregas: 9500, total_ctascte: 2500, cantidad_pedidos: 3, total_entregado: 11000, total_gastos: 1000, cantidad_gastos: 1,
  total_pagos_personal: 0, total_faltantes_empleados: 0, estado: 'pendiente', observaciones: null, controlada: false, controlada_at: null,
  controlada_por_nombre: null, resuelta_at: null, resuelta_por_nombre: null, ...extra,
})
const PENDIENTE = fila({})
const CERRADA = fila({ fecha: '2026-12-27', estado: 'confirmada', controlada: true, controlada_at: '2026-12-28T12:00:00Z', controlada_por_nombre: 'Ana' })
const DETALLE = [{
  cliente_id: 7, cliente_nombre: 'Kiosco El Sol', cobrado_por_id: 'tr-1', cobrado_por: 'Tito', total: 12000, total_entregas: 9500,
  total_ctascte: 2500, efectivo: 10000, transferencia: 2000, cheque: 0, tarjeta: 0, otros: 0, cantidad_pagos: 2,
}]
let filas: unknown[]
let conteos: unknown[]

beforeEach(() => {
  politica.contarAntesDeVer = true
  lectura.isError = false
  lectura.refetch.mockReset()
  filas = [PENDIENTE]
  conteos = []
  rpcMock.mockReset().mockImplementation((n: string) => Promise.resolve({
    data: n === 'obtener_resumen_rendiciones' ? filas : n === 'conteos_de_caja' ? conteos : n === 'obtener_detalle_rendicion' ? DETALLE
      : /^obtener_(gastos|faltantes)_rendiciones$/.test(n) ? [] : null,
    error: null,
  }))
})
async function montar() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><VistaRendiciones /></QueryClientProvider>)
  await screen.findAllByText('Tito', { selector: 'span' })
}
const tarjeta = () => document.querySelector('[data-tarjeta-rendicion]') as HTMLElement
/** El efectivo, lo que queda después de los gastos y los totales de los que se despeja. */
const CIFRAS = [/10\.000/, /9\.000/, /12\.000/, /9\.500/]

describe('VistaRendiciones — cajas contadas y sin contar', () => {
  it('la que ya se contó se ve, aunque la haya contado otro', async () => {
    conteos = [{ fecha: '2026-12-28', transportista_id: 'tr-1', contado: 9000, contado_primero: 9000 }]
    await montar()
    await waitFor(() => expect(tarjeta().textContent).toMatch(/9\.000/))
  })

  it('con una cerrada y otra sin contar, los totales suman sólo la cerrada y lo dicen', async () => {
    filas = [CERRADA, { ...PENDIENTE, total_general: 31000, total_entregado: 30000 }]
    await montar()
    expect(document.body.textContent).toMatch(/Sin la caja sin contar/)
    for (const c of [/43\.000/, /41\.000/, /31\.000/, /30\.000/]) expect(document.body.textContent).not.toMatch(c)
  })

  it('abre la ventana de cierre ya contada, sin pedirlo de nuevo', async () => {
    conteos = [{ fecha: '2026-12-28', transportista_id: 'tr-1', contado: 9000, contado_primero: 9000 }]
    await montar()
    await waitFor(() => expect(tarjeta().textContent).toMatch(/9\.000/))
    await userEvent.click(within(tarjeta()).getByRole('button', { name: /Cerrar rendición/ }))
    expect(await screen.findByLabelText(/Efectivo contado/)).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Ya conté' })).toBeNull()
  })

  it('si no se pudo leer cómo es la sucursal, no muestra ninguna cifra y deja reintentar', async () => {
    politica.contarAntesDeVer = false
    lectura.isError = true
    render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><VistaRendiciones /></QueryClientProvider>)
    const reintentar = await screen.findByRole('button', { name: /[Rr]eintentar/ })
    await waitFor(() => expect(rpcMock).toHaveBeenCalledWith('obtener_resumen_rendiciones', expect.anything()))
    for (const cifra of CIFRAS) expect(document.body.textContent).not.toMatch(cifra)
    await userEvent.click(reintentar)
    expect(lectura.refetch).toHaveBeenCalled()
  })

  it('en su propia caja, el encargado lee quién la cuenta y no que toque un botón que no tiene', async () => {
    filas = [{ ...PENDIENTE, transportista_id: 'u-ana', transportista_nombre: 'Tito' }]
    await montar()
    await userEvent.click(within(tarjeta()).getAllByRole('button').find(b => /detalle/i.test(b.textContent ?? '') || b.hasAttribute('aria-expanded'))!)
    expect(tarjeta().textContent).toMatch(/cuando la cuente otro encargado o un admin/)
    expect(tarjeta().textContent).not.toMatch(/tocá «Cerrar rendición»/)
  })
})
