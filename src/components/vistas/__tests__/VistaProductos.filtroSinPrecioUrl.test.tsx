/**
 * El filtro «sin precio» de Productos se puede abrir por la dirección
 * (auditoría 2026-12, puntos 07-6, 08-6 y 13-6): es a donde lleva el aviso
 * «Producto sin precio de venta» de la campanita.
 *
 * Se montan el `ProductosContainer` y la `VistaProductos` reales; sólo se
 * mockean los datos. Andamiaje de `VistaProductos.porRol.test.tsx`.
 */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, useLocation } from 'react-router-dom'

vi.mock('../../../lib/supabase', () => ({
  supabase: { rpc: vi.fn(), from: vi.fn() },
  setSucursalHeader: vi.fn(),
  getSucursalHeader: vi.fn(),
}))

const datos = vi.hoisted(() => ({ productos: [] as unknown[] }))
const mutacion = vi.hoisted(() => () => ({ mutateAsync: vi.fn(), mutate: vi.fn(), isPending: false }))

vi.mock('../../../hooks/queries/useReposicionQuery', () => ({ useReposicionQuery: () => ({ data: undefined }) }))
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
vi.mock('../../../hooks/queries/useControlStockQuery', () => ({ useAplicarControlStockMutation: mutacion }))
vi.mock('../../../hooks/useResetOnSucursalChange', () => ({ useResetOnSucursalChange: () => undefined }))
vi.mock('../../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalNombre: 'Centro' }) }))

import ProductosContainer from '../../containers/ProductosContainer'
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

const CON_PRECIO = { id: '1', codigo: 'A-1', nombre: 'Agua con precio', precio: 500, stock: 50, stock_minimo: 10, categoria: 'Aguas' }
const INACTIVO = { id: '3', codigo: 'C-3', nombre: 'Soda discontinuada', precio: 0, stock: 0, stock_minimo: 10, categoria: 'Aguas', activo: false }
const SIN_PRECIO = { id: '2', codigo: 'B-2', nombre: 'Jugo pendiente', precio: 0, stock: 50, stock_minimo: 10, categoria: 'Jugos' }

function Donde() {
  const { pathname, search } = useLocation()
  return <output aria-label="dirección">{pathname + search}</output>
}
const donde = () => screen.getByRole('status', { name: 'dirección' }).textContent

async function montar(url: string) {
  render(
    <MemoryRouter initialEntries={[url]}>
      <Link to="/productos?filtro=sin-precio">El aviso</Link>
      {/* Como lo abre la campanita: con la marca de que se llega desde un aviso. */}
      <Link to="/productos?filtro=sin-precio" state={{ desdeAviso: true }}>El aviso de la campanita</Link>
      <Donde />
      <NotificationProvider>
        <AuthDataProvider value={authDataDeRol('admin')}>
          <ProductosContainer />
        </AuthDataProvider>
      </NotificationProvider>
    </MemoryRouter>,
  )
  // El buscador está haya o no productos que mostrar.
  await screen.findByRole('textbox', { name: 'Buscar productos' })
  return userEvent.setup()
}

/** Los nombres de la tabla (vacío si no hay tabla). */
function nombres(): string[] {
  const tabla = screen.queryByRole('table')
  if (!tabla) return []
  return [CON_PRECIO, SIN_PRECIO, INACTIVO].map(p => p.nombre).filter(n => within(tabla).queryByText(n))
}

// La vista es lazy: se precarga para que los `findBy` no dependan del primer import en frío.
beforeAll(async () => { await import('../VistaProductos') }, 60_000)

beforeEach(() => {
  datos.productos = [CON_PRECIO, SIN_PRECIO]
})

describe('Productos: el filtro «sin precio» por la dirección', () => {
  it('/productos?filtro=sin-precio abre la lista con sólo los que no tienen precio', async () => {
    await montar('/productos?filtro=sin-precio')
    expect(nombres()).toEqual(['Jugo pendiente'])
    expect(screen.getByRole('button', { name: 'Ver todos' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('/productos abre la lista entera, como siempre', async () => {
    await montar('/productos')
    expect(nombres()).toEqual(['Agua con precio', 'Jugo pendiente'])
    expect(screen.getByRole('button', { name: 'Ver cuáles' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('si ya estaba en Productos, tocar el aviso también pone el filtro', async () => {
    const user = await montar('/productos')
    await user.click(screen.getByRole('link', { name: 'El aviso' }))
    await waitFor(() => expect(nombres()).toEqual(['Jugo pendiente']))
  })

  it('«Ver todos» saca el filtro, también de la dirección: tocar otra vez el aviso lo vuelve a poner', async () => {
    const user = await montar('/productos?filtro=sin-precio')
    await user.click(screen.getByRole('button', { name: 'Ver todos' }))
    await waitFor(() => expect(nombres()).toEqual(['Agua con precio', 'Jugo pendiente']))
    expect(donde()).toBe('/productos')

    await user.click(screen.getByRole('link', { name: 'El aviso' }))
    await waitFor(() => expect(nombres()).toEqual(['Jugo pendiente']))
  })

  // El aviso puede ser de ayer y el precio ya estar puesto: sin salida, la pantalla
  // quedaba en una lista vacía, porque el cartel con «Ver todos» se va con el último.
  it('si ya no queda ninguno sin precio, lo dice y se puede volver a ver todos', async () => {
    datos.productos = [CON_PRECIO]
    const user = await montar('/productos?filtro=sin-precio')
    expect(screen.getByText(/no hay productos sin precio/i)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ver todos' }))
    await waitFor(() => expect(nombres()).toEqual(['Agua con precio']))
  })
})

describe('Productos: los otros filtros', () => {
  const buscador = () => screen.getByRole('textbox', { name: 'Buscar productos' })

  it('el aviso suelta la búsqueda y los inactivos: se ven los que cuenta', async () => {
    datos.productos = [CON_PRECIO, SIN_PRECIO, INACTIVO]
    const user = await montar('/productos')
    await user.click(screen.getByRole('button', { name: /ver inactivos/i }))
    await user.type(buscador(), 'agua')
    await user.click(screen.getByRole('link', { name: 'El aviso de la campanita' }))
    await waitFor(() => expect(nombres()).toEqual(['Jugo pendiente']))
    expect(buscador()).toHaveValue('')
  })

  it('con el filtro ya puesto, otro aviso también los suelta', async () => {
    const user = await montar('/productos?filtro=sin-precio')
    await user.type(buscador(), 'agua')
    await waitFor(() => expect(nombres()).toEqual([]))
    await user.click(screen.getByRole('link', { name: 'El aviso de la campanita' }))
    await waitFor(() => expect(nombres()).toEqual(['Jugo pendiente']))
    expect(buscador()).toHaveValue('')
  })

  // El cartel cuenta los inactivos sin precio y «Ver cuáles» decía que no había ninguno.
  it('con «Ver inactivos» prendido, «Ver cuáles» muestra los inactivos que contó', async () => {
    datos.productos = [CON_PRECIO, SIN_PRECIO, INACTIVO]
    const user = await montar('/productos')
    await user.click(screen.getByRole('button', { name: /ver inactivos/i }))
    await waitFor(() => expect(nombres()).toEqual(['Soda discontinuada']))
    await user.click(screen.getByRole('button', { name: 'Ver cuáles' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ver todos' })).toHaveAttribute('aria-pressed', 'true'))
    expect(nombres()).toEqual(['Soda discontinuada'])
  })
})
