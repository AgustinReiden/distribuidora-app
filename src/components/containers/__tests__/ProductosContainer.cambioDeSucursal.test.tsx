/**
 * Cambiar de sucursal estando en Productos.
 *
 * Tocar en la campanita un aviso de otra sucursal cambia de sucursal y abre su
 * pantalla. Productos, al cambiar de sucursal, vuelve a su primera pestaña
 * reescribiendo la dirección: si ya estaba en ella, ese reescribir no cambiaba nada
 * y pisaba la pantalla que abría el aviso (13-6).
 */
import '@testing-library/jest-dom/vitest'
import { useContext, useState } from 'react'
import { describe, it, expect, vi, beforeAll } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'

vi.mock('../../../lib/supabase', () => ({
  supabase: { rpc: vi.fn(), from: vi.fn() },
  setSucursalHeader: vi.fn(),
  getSucursalHeader: vi.fn(),
}))

const { Activa } = await vi.hoisted(async () => {
  const { createContext } = await import('react')
  return { Activa: createContext({ currentSucursalId: 1, currentSucursalNombre: 'Centro' }) }
})
const datos = vi.hoisted(() => ({ productos: [] as unknown[] }))
const mutacion = vi.hoisted(() => () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false }))

vi.mock('../../../hooks/queries', () => ({
  useProductosQuery: () => ({ data: datos.productos, isLoading: false, isError: false, refetch: vi.fn() }),
  useCatalogoDepositoQuery: () => ({ data: undefined, isLoading: false, isError: false, refetch: vi.fn() }),
  useCrearProductoMutation: mutacion,
  useActualizarProductoMutation: mutacion,
  useEliminarProductoMutation: mutacion,
  useRegistrarMermaMutation: mutacion,
  useProveedoresActivosQuery: () => ({ data: [] }),
  useClientesQuery: () => ({ data: [] }),
  useRegistrarCambioProductoMutation: mutacion,
  useCategoriasQuery: () => ({ data: [] }),
  useSubcategoriasQuery: () => ({ data: [] }),
  useAsegurarCatalogo: () => ({ asegurar: vi.fn(), creando: false }),
  useCrearGrupoPrecioMutation: mutacion,
  useGruposPrecioQuery: () => ({ data: [] }),
  usePromocionesListQuery: () => ({ data: [] }),
}))
vi.mock('../../../hooks/queries/useReposicionQuery', () => ({ useReposicionQuery: () => ({ data: undefined }) }))
vi.mock('../../../hooks/queries/useControlStockQuery', () => ({ useAplicarControlStockMutation: mutacion }))
vi.mock('../../../contexts/SucursalContext', () => ({ useSucursal: () => useContext(Activa) }))

import ProductosContainer from '../ProductosContainer'
import { AuthDataProvider } from '../../../contexts/AuthDataContext'
import { NotificationProvider } from '../../../contexts/NotificationContext'
import { authDataDeRol } from '../../../../dev/gallery/fixtures/auth'

// Radix (menús del toolbar del admin) los pide al montar.
class ObservadorStub {
  observe(): void { /* no-op */ }
  unobserve(): void { /* no-op */ }
  disconnect(): void { /* no-op */ }
  takeRecords(): [] { return [] }
}
globalThis.ResizeObserver ??= ObservadorStub as unknown as typeof ResizeObserver
globalThis.IntersectionObserver ??= ObservadorStub as unknown as typeof IntersectionObserver

function App() {
  const [id, setId] = useState(1)
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  return (
    <Activa.Provider value={{ currentSucursalId: id, currentSucursalNombre: `Sucursal ${id}` }}>
      <button onClick={() => { setId(2); navigate('/pedidos?pedido=4001') }}>El aviso de la otra</button>
      <button onClick={() => setId(2)}>Cambiar de sucursal</button>
      <output aria-label="dirección">{pathname + search}</output>
      <Routes>
        <Route path="/productos" element={<ProductosContainer />} />
        <Route path="*" element={null} />
      </Routes>
    </Activa.Provider>
  )
}
const donde = () => screen.getByRole('status', { name: 'dirección' }).textContent

async function montar(url: string) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <NotificationProvider>
        <AuthDataProvider value={authDataDeRol('admin')}><App /></AuthDataProvider>
      </NotificationProvider>
    </MemoryRouter>,
  )
  await screen.findByRole('tab', { name: /productos/i })
  return userEvent.setup()
}

beforeAll(async () => { await import('../../vistas/VistaProductos') }, 60_000)

describe('Productos: cambiar de sucursal', () => {
  it('no pisa la pantalla que abre el aviso de otra sucursal', async () => {
    const user = await montar('/productos')
    await user.click(screen.getByRole('button', { name: 'El aviso de la otra' }))
    await waitFor(() => expect(donde()).not.toBe('/productos'))
    expect(donde()).toBe('/pedidos?pedido=4001')
  })

  it('desde las condiciones vuelve a la lista, como siempre', async () => {
    const user = await montar('/productos?vista=condiciones')
    await user.click(screen.getByRole('button', { name: 'Cambiar de sucursal' }))
    await waitFor(() => expect(donde()).toBe('/productos'))
  })
})
