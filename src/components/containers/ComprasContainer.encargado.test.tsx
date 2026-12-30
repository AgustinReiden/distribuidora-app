/** El encargado carga compras desde la pantalla. Contenedor y lista reales. */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager } from '@tanstack/react-query'

const estado = vi.hoisted(() => ({ rol: 'encargado' as 'admin' | 'encargado' | 'preventista', compras: [] as unknown[], refetchProductos: vi.fn(() => Promise.resolve({ isError: false })), avisoError: vi.fn() }))
const mut = vi.hoisted(() => () => ({ mutateAsync: vi.fn(), isPending: false }))
vi.mock('../../hooks/queries', () => ({
  useComprasQuery: () => ({ data: estado.compras, isLoading: false }),
  useComprasTransferenciasQuery: () => ({ data: null }),
  useCompraQuery: () => ({ data: undefined }),
  useTraerCompraFresca: () => vi.fn(),
  useProveedoresQuery: () => ({ data: [] }),
  useProductosQuery: () => ({ data: [], refetch: estado.refetchProductos }),
  useNotasCreditoByCompraQuery: () => ({ data: [] }),
  useNotasCreditoResumenQuery: () => ({ data: [], isError: false }),
  useRegistrarCompraMutation: mut, useActualizarCompraMutation: mut, useAnularCompraMutation: mut, useCambiarProveedorCompraMutation: mut,
  useCrearProductoMutation: mut, useCrearProveedorMutation: mut, useRegistrarNotaCreditoMutation: mut, useAnularNotaCreditoCompraMutation: mut,
  useActualizarProductoMutation: mut,
  usePoliticasComercialesQuery: () => ({ politicas: { diasNotaCompraMesAnterior: 3 } }),
  useCategoriasQuery: () => ({ data: [] }), useMarcasQuery: () => ({ data: [] }),
  useAsegurarCatalogo: () => ({ asegurar: vi.fn(), creando: false }),
}))
vi.mock('../../hooks/queries/useLotesQuery', () => ({ useLotesCompraQuery: () => ({ data: [] }) }))
vi.mock('../../contexts/AuthDataContext', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useAuthData: () => ({ isAdmin: estado.rol === 'admin', isEncargado: estado.rol === 'encargado', isAdminOrEncargado: estado.rol !== 'preventista', user: { id: 'u1' } }),
}))
vi.mock('../../contexts/NotificationContext', () => ({ useNotification: () => ({ error: estado.avisoError, success: vi.fn(), warning: vi.fn() }) }))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1 }) }))
vi.mock('../../hooks/useResetOnSucursalChange', () => ({ useResetOnSucursalChange: () => undefined }))
vi.mock('../../components/modals/ModalCompra', () => ({
  default: ({ onCrearProductoRapido, onCrearProveedor, onActualizarProductos }: Record<string, (() => void) | undefined>) => (
    <div role="dialog" aria-label="Nueva Compra">
      {onCrearProductoRapido ? 'crea productos' : 'no crea productos'} · {onCrearProveedor ? 'crea proveedores' : 'no crea proveedores'}
      {onActualizarProductos && <button type="button" onClick={onActualizarProductos}>volver a buscar</button>}
    </div>
  ),
}))
vi.mock('../../hooks/queries/usePoliticasComercialesQuery', async (orig) => ({
  ...(await orig<Record<string, unknown>>()), usePoliticasComercialesQuery: () => ({ politicas: { diasNotaCompraMesAnterior: 3 } }) }))
vi.mock('../../components/modals/ModalNotaCredito', () => ({
  default: ({ diasMesAnterior }: { diasMesAnterior?: number | null }) => <div role="dialog" aria-label="Nota">{diasMesAnterior == null ? 'sin tope' : `tope ${diasMesAnterior}`}</div> }))
import ComprasContainer from '../../components/containers/ComprasContainer'

const COMPRA = { id: '1', proveedor_id: '1', proveedor: { id: '1', nombre: 'Prov' }, proveedor_nombre: 'Prov', numero_factura: 'A-1', estado: 'recibida', total: 1000,
  fecha_compra: '2026-12-20', created_at: '2026-12-20T10:00:00Z', items: [] }
// La lista y la carga se traen aparte (lazy): se cargan antes para no medir la demora de la PC.
beforeAll(async () => { await import('../../components/vistas/VistaCompras'); await import('../../components/modals/ModalCompra') })
beforeEach(() => { estado.rol = 'encargado'; estado.compras = [COMPRA]; estado.refetchProductos.mockClear(); localStorage.clear(); sessionStorage.clear() })
const nueva = () => screen.queryByRole('button', { name: /Nueva Compra/i })
const lista = () => screen.findAllByText(/Prov/)

describe('A · pantalla de Compras', () => {
  it('A-10 el encargado ve «Nueva Compra» arriba y se le abre la carga', async () => {
    render(<ComprasContainer />); await lista()
    expect(nueva()).toBeInTheDocument()
    await userEvent.setup().click(nueva()!)
    expect(await screen.findByRole('dialog', { name: 'Nueva Compra' })).toHaveTextContent('no crea productos · crea proveedores')
  })
  it('A-11 con la lista vacía el encargado ve «Registrar primera compra» y se le abre la carga', async () => {
    estado.compras = []; render(<ComprasContainer />)
    await screen.findByText(/No hay compras/i)
    const b = screen.queryByRole('button', { name: /Registrar primera compra/i })
    expect(b).toBeInTheDocument()
    await userEvent.setup().click(b!)
    expect(await screen.findByRole('dialog', { name: 'Nueva Compra' })).toBeInTheDocument()
  })
  it('A-12 el admin sigue igual: botón, y crea productos', async () => {
    estado.rol = 'admin'; render(<ComprasContainer />); await lista()
    await userEvent.setup().click(nueva()!)
    expect(await screen.findByRole('dialog', { name: 'Nueva Compra' })).toHaveTextContent('crea productos · crea proveedores')
  })
  it('A-13 quien no es admin ni encargado no ve ninguno de los dos botones', async () => {
    estado.rol = 'preventista'; const { unmount } = render(<ComprasContainer />); await lista()
    expect(nueva()).toBeNull(); unmount()
    estado.compras = []; render(<ComprasContainer />); await screen.findByText(/No hay compras/i)
    expect(screen.queryByRole('button', { name: /Registrar primera compra/i })).toBeNull()
  })
  it('A-14 el encargado anula y carga notas, pero no edita la compra', async () => {
    render(<ComprasContainer />); await lista()
    const user = userEvent.setup()
    await user.click(screen.getAllByRole('button', { name: /^Más acciones de la compra/ })[0])
    expect(screen.getByRole('menuitem', { name: 'Anular compra' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: /Nota de Cr[eé]dito/i })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: /Editar/i })).toBeNull()
  })
  it('A-15 la carga puede volver a pedir los productos sin cerrarse (el admin acaba de crear uno)', async () => {
    render(<ComprasContainer />); await lista()
    const user = userEvent.setup()
    expect(nueva()).toBeInTheDocument()
    await user.click(nueva()!)
    await user.click(await screen.findByRole('button', { name: 'volver a buscar' }))
    expect(estado.refetchProductos).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('dialog', { name: 'Nueva Compra' })).toBeInTheDocument()
  })
  it('sin señal, «Volver a buscar» avisa y no deja el pedido colgado', async () => {
    render(<ComprasContainer />); await lista()
    const user = userEvent.setup()
    await user.click(nueva()!)
    onlineManager.setOnline(false)
    try {
      await user.click(await screen.findByRole('button', { name: 'volver a buscar' }))
      expect(estado.avisoError).toHaveBeenCalledWith(expect.stringMatching(/Revisá la conexión/))
      expect(estado.refetchProductos).not.toHaveBeenCalled()
    } finally { onlineManager.setOnline(true) }
  })
  it.each([['encargado', 'tope 3'], ['admin', 'sin tope']] as const)('B-30 a la nota de crédito, el %s entra con: %s', async (rol, texto) => {
    estado.rol = rol; render(<ComprasContainer />); await lista()
    const user = userEvent.setup()
    await user.click(screen.getAllByRole('button', { name: /^Más acciones de la compra/ })[0])
    await user.click(screen.getByRole('menuitem', { name: /Nota de Cr[eé]dito/i }))
    expect(await screen.findByRole('dialog', { name: 'Nota' })).toHaveTextContent(texto)
  })
})
