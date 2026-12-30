/**
 * 07-4: si la compra ya había entrado con el intento anterior, la pantalla lo dice («ya estaba
 * guardada») en vez de festejar una compra nueva. La primera vez, «Compra registrada», como siempre.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const registrar = vi.fn()
const exito = vi.fn()

vi.mock('../../hooks/queries', () => {
  const mutacion = () => ({ mutateAsync: vi.fn(), isPending: false })
  return {
    useComprasQuery: () => ({ data: [], isLoading: false }),
    useComprasTransferenciasQuery: () => ({ data: null }),
    usePoliticasComercialesQuery: () => ({ politicas: { diasNotaCompraMesAnterior: 3 } }),
    useCompraQuery: () => ({ data: undefined }),
    useTraerCompraFresca: () => vi.fn(),
    useProveedoresQuery: () => ({ data: [] }),
    useProductosQuery: () => ({ data: [] }),
    useNotasCreditoByCompraQuery: () => ({ data: [] }),
    useNotasCreditoResumenQuery: () => ({ data: {} }),
    useRegistrarCompraMutation: () => ({ mutateAsync: registrar, isPending: false }),
    useActualizarCompraMutation: mutacion,
    useAnularCompraMutation: mutacion,
    useCambiarProveedorCompraMutation: mutacion,
    useCrearProductoMutation: mutacion,
    useCrearProveedorMutation: mutacion,
    useRegistrarNotaCreditoMutation: mutacion,
    useAnularNotaCreditoCompraMutation: mutacion,
    useActualizarProductoMutation: mutacion,
    useCategoriasQuery: () => ({ data: [] }),
    useMarcasQuery: () => ({ data: [] }),
    useAsegurarCatalogo: () => ({ asegurar: vi.fn(), creando: false }),
  }
})
vi.mock('../../hooks/queries/useLotesQuery', () => ({ useLotesCompraQuery: () => ({ data: [] }) }))
vi.mock('../../contexts/AuthDataContext', () => ({ useAuthData: () => ({ isAdmin: true, user: { id: 'u1' } }) }))
vi.mock('../../contexts/NotificationContext', () => ({
  useNotification: () => ({ error: vi.fn(), success: exito, warning: vi.fn() }),
}))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1 }) }))
vi.mock('../../hooks/useResetOnSucursalChange', () => ({ useResetOnSucursalChange: () => undefined }))
vi.mock('../vistas/VistaCompras', () => ({
  default: ({ onNuevaCompra }: { onNuevaCompra?: () => void }) => <button type="button" onClick={onNuevaCompra}>Nueva</button>,
}))
vi.mock('../modals/ModalCompra', () => ({
  default: ({ onSave }: { onSave?: (c: unknown) => Promise<void> }) => (
    <button type="button" onClick={() => void onSave?.({ clave: 'k-1', items: [] })}>Registrar</button>
  ),
}))

import ComprasContainer from './ComprasContainer'

async function registrarUna() {
  const user = userEvent.setup()
  render(<ComprasContainer />)
  await user.click(await screen.findByText('Nueva'))
  await user.click(await screen.findByText('Registrar'))
  await waitFor(() => expect(exito).toHaveBeenCalledTimes(1))
}

beforeEach(() => vi.clearAllMocks())

describe('lo que dice la pantalla al registrar una compra', () => {
  it('la primera vez: «Compra registrada», y la clave del formulario llega al alta', async () => {
    registrar.mockResolvedValue({ success: true, compraId: 226 })
    await registrarUna()
    expect(exito).toHaveBeenCalledWith('Compra registrada')
    expect(registrar).toHaveBeenCalledWith(expect.objectContaining({ clave: 'k-1', usuarioId: 'u1' }))
  })

  it('el reintento de una que ya había entrado: «ya estaba guardada»', async () => {
    registrar.mockResolvedValue({ success: true, compraId: 226, replay: true })
    await registrarUna()
    expect(exito).toHaveBeenCalledWith(expect.stringMatching(/ya estaba guardada/i))
  })

  it('y manda a revisar el detalle, porque los avisos del primer intento no se vieron', async () => {
    registrar.mockResolvedValue({ success: true, compraId: 226, replay: true })
    await registrarUna()
    expect(exito).toHaveBeenCalledWith(expect.stringMatching(/revisá el detalle en Compras/i))
  })
})
