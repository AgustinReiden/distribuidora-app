/**
 * Con «primero se cuenta y después se ve» prendido (decisión del dueño, 29/12/2026), la pantalla de atrás de la
 * ventana de cierre tampoco dice cuánto tiene que haber en una caja sin cerrar; la cerrada se ve como siempre.
 * Y el botón de la deuda dice lo que muestra: «Entregado sin cobrar».
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { rpcMock, politica } = vi.hoisted(() => ({ rpcMock: vi.fn(), politica: { contarAntesDeVer: true } }))
vi.mock('../../../lib/supabase', () => ({ supabase: { rpc: rpcMock }, setSucursalHeader: vi.fn(), getSucursalHeader: () => null }))
vi.mock('../../../hooks/supabase/base', () => ({
  supabase: { rpc: rpcMock, from: () => ({ select: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) },
  setErrorNotifier: vi.fn(), notifyError: vi.fn(), handleSupabaseError: vi.fn(),
}))
vi.mock('../../../hooks/queries/usePoliticasComercialesQuery', async (original) => ({
  ...await original<Record<string, unknown>>(),
  usePoliticasComercialesQuery: () => ({ politicas: { cierraCajasDesde: null, ...politica }, isLoading: false }),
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

import VistaRendiciones from '../VistaRendiciones'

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

beforeEach(() => {
  politica.contarAntesDeVer = true
  filas = [PENDIENTE]
  rpcMock.mockReset().mockImplementation((n: string) => Promise.resolve({
    data: n === 'obtener_resumen_rendiciones' ? filas : n === 'obtener_detalle_rendicion' ? DETALLE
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

describe('VistaRendiciones — contar antes de ver', () => {
  it('la caja sin cerrar no muestra el efectivo ni de dónde sacarlo, ni en la tarjeta ni en los totales de arriba', async () => {
    await montar()
    for (const c of CIFRAS) expect(document.body.textContent).not.toMatch(c)
    expect(tarjeta()).toHaveTextContent(/Se ve después de contar/i)
  })

  it('tampoco al abrir el detalle', async () => {
    await montar()
    await userEvent.click(within(tarjeta()).getByRole('button', { name: /Detalle/ }))
    await waitFor(() => expect(tarjeta().textContent).toMatch(/Kiosco El Sol|después de contar.*después de contar/i))
    for (const c of CIFRAS) expect(tarjeta().textContent).not.toMatch(c)
  })

  it('la caja ya cerrada se ve como siempre', async () => {
    filas = [CERRADA]
    await montar()
    expect(tarjeta()).toHaveTextContent(/12\.000/)
    expect(tarjeta()).toHaveTextContent(/9\.000/)
  })

  it('en la sucursal que no lo prendió, la tarjeta sigue como hoy', async () => {
    politica.contarAntesDeVer = false
    await montar()
    expect(tarjeta()).toHaveTextContent(/9\.000/)
  })
})

describe('VistaRendiciones — «Entregado sin cobrar»', () => {
  it('el botón dice lo que muestra', async () => {
    await montar()
    expect(screen.getByRole('button', { name: 'Entregado sin cobrar' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Cta cte pendiente/ })).toBeNull()
  })
})
