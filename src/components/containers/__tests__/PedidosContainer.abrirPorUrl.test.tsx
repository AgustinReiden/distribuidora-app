/**
 * /pedidos?pedido=<número> abre ese pedido (auditoría 2026-12, punto 13-6): es a
 * donde lleva el aviso «Pedido no entregado» de la campanita.
 *
 * La lista arranca filtrada por los últimos días: un pedido más viejo no está en
 * ella, y el aviso no puede llevar a una lista donde no aparece.
 *
 * Se montan el container, la vista y las consultas reales. Lo único de mentira es
 * el servidor: un `from('pedidos')` que aplica de verdad los filtros que recibe,
 * para no atar la prueba a cómo se busca el pedido.
 */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, useLocation } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

type Fila = Record<string, unknown>

const { supabaseFalso, tablas } = vi.hoisted(() => {
  const tablas: Record<string, Array<Record<string, unknown>>> = {}
  /** Una consulta encadenable que filtra las filas de la tabla con eq/gte/lte/in; lo demás no filtra. */
  function consulta(tabla: string): unknown {
    let filas = [...(tablas[tabla] ?? [])]
    let una: 'single' | 'maybeSingle' | null = null
    const responder = () => {
      if (!una) return { data: filas, error: null, count: filas.length }
      if (filas.length > 0) return { data: filas[0], error: null }
      return una === 'maybeSingle'
        ? { data: null, error: null }
        : { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned', details: '', hint: '' } }
    }
    const proxy: unknown = new Proxy({}, {
      get(_t, prop) {
        if (prop === 'then') {
          return (ok: (v: unknown) => unknown, mal: (e: unknown) => unknown) => Promise.resolve(responder()).then(ok, mal)
        }
        return (col?: unknown, valor?: unknown) => {
          const c = String(col)
          if (prop === 'eq') filas = filas.filter(f => !(c in f) || String(f[c]) === String(valor))
          if (prop === 'gte') filas = filas.filter(f => !(c in f) || String(f[c]) >= String(valor))
          if (prop === 'lte') filas = filas.filter(f => !(c in f) || String(f[c]) <= String(valor))
          if (prop === 'in') filas = filas.filter(f => !(c in f) || (valor as unknown[]).map(String).includes(String(f[c])))
          if (prop === 'single' || prop === 'maybeSingle') una = prop
          return proxy
        }
      },
    })
    return proxy
  }
  return {
    tablas,
    supabaseFalso: {
      from: (tabla: string) => consulta(tabla),
      rpc: () => consulta('rpc'),
      auth: {
        getSession: () => Promise.resolve({ data: { session: null } }),
        onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
      },
    },
  }
})

vi.mock('../../../lib/supabase', () => ({
  supabase: supabaseFalso, setSucursalHeader: vi.fn(), getSucursalHeader: vi.fn(() => null),
}))
vi.mock('../../../hooks/supabase/base', () => ({
  supabase: supabaseFalso, setErrorNotifier: vi.fn(), notifyError: vi.fn(), handleSupabaseError: vi.fn(),
}))
vi.mock('../../../contexts/SucursalContext', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useSucursal: () => ({
    currentSucursalId: 1, currentSucursalNombre: 'Centro', sucursales: [{ id: 1, nombre: 'Centro' }],
    hasMultipleSucursales: false, loading: false, currentSucursalRolesExtra: [], switchSucursal: vi.fn(),
  }),
}))
vi.mock('../../../hooks/useOfflineSync', () => ({ useOfflineSync: () => ({ isOnline: true, pendingCount: 0 }) }))
vi.mock('../../../hooks/useResetOnSucursalChange', () => ({ useResetOnSucursalChange: () => undefined }))

import PedidosContainer from '../PedidosContainer'
import { AuthDataProvider } from '../../../contexts/AuthDataContext'
import { NotificationProvider } from '../../../contexts/NotificationContext'
import { authDataDeRol } from '../../../../dev/gallery/fixtures/auth'
import { fechaHaceDias } from '../../../utils/formatters'

// Radix los pide al montar.
class ObservadorStub {
  observe(): void { /* no-op */ }
  unobserve(): void { /* no-op */ }
  disconnect(): void { /* no-op */ }
  takeRecords(): [] { return [] }
}
globalThis.ResizeObserver ??= ObservadorStub as unknown as typeof ResizeObserver
globalThis.IntersectionObserver ??= ObservadorStub as unknown as typeof IntersectionObserver

function pedido(id: number, cliente: string, diasAtras: number): Fila {
  const fecha = fechaHaceDias(diasAtras)
  return {
    id, fecha, created_at: `${fecha}T15:00:00Z`, updated_at: `${fecha}T15:00:00Z`, estado: 'pendiente',
    estado_pago: 'pendiente', total: 1000, monto_pagado: 0, cargo_envio: 0, canal: 'app', tipo_factura: 'ZZ',
    cliente_id: id + 1, sucursal_id: 1, usuario_id: null, transportista_id: null, forma_pago: 'efectivo',
    cliente: { id: id + 1, nombre_fantasia: cliente, razon_social: cliente, direccion: 'Calle 1' },
    items: [], pagos: [],
  }
}

function Donde() {
  const { pathname, search } = useLocation()
  return <output aria-label="dirección">{pathname + search}</output>
}
const donde = () => screen.getByLabelText('dirección').textContent

function montar(url: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[url]}>
        <Link to="/pedidos?pedido=4001">El aviso</Link>
        <Donde />
        <NotificationProvider>
          <AuthDataProvider value={authDataDeRol('preventista')}>
            <PedidosContainer />
          </AuthDataProvider>
        </NotificationProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return userEvent.setup()
}

// Con el detalle abierto el nombre puede salir más de una vez.
const apareceEl = async (cliente: string) => { expect((await screen.findAllByText(cliente)).length).toBeGreaterThan(0) }

const VIEJO = 'Almacén del aviso'
const RECIENTE = 'Kiosco reciente'

// La vista es lazy: se precarga para que los `findBy` no dependan del primer import en frío.
beforeAll(async () => { await import('../../vistas/VistaPedidos') }, 60_000)

beforeEach(() => {
  tablas.pedidos = [pedido(4001, VIEJO, 120), pedido(4002, RECIENTE, 0)]
})

describe('Pedidos: abrir uno por la dirección', () => {
  it('/pedidos muestra los recientes con el detalle cerrado, como siempre', async () => {
    montar('/pedidos')
    await apareceEl(RECIENTE)
    expect(screen.queryByText(VIEJO)).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Ocultar detalle del pedido')).not.toBeInTheDocument()
  })

  it('/pedidos?pedido=4001 muestra ese pedido, aunque sea viejo, con el detalle abierto', async () => {
    montar('/pedidos?pedido=4001')
    await apareceEl(VIEJO)
    expect(screen.queryByText(RECIENTE)).not.toBeInTheDocument()
    expect(screen.getByLabelText('Ocultar detalle del pedido')).toBeInTheDocument()
  })

  it('si ya estaba en Pedidos, tocar el aviso también lo abre', async () => {
    const user = montar('/pedidos')
    await apareceEl(RECIENTE)
    await user.click(screen.getByText('El aviso'))
    await apareceEl(VIEJO)
    expect(screen.getByLabelText('Ocultar detalle del pedido')).toBeInTheDocument()
  })

  it('«Ver todos los pedidos» vuelve a la lista de siempre', async () => {
    const user = montar('/pedidos?pedido=4001')
    await user.click(await screen.findByText('Ver todos los pedidos'))
    await apareceEl(RECIENTE)
    await waitFor(() => expect(donde()).toBe('/pedidos'))
  })

  it('si ese pedido no existe o no lo puede ver, lo dice y deja volver a la lista', async () => {
    const user = montar('/pedidos?pedido=9999')
    expect(await screen.findByText(/no encontramos el pedido #9999/i)).toBeInTheDocument()
    await user.click(screen.getByText('Ver todos los pedidos'))
    await apareceEl(RECIENTE)
  })
})
