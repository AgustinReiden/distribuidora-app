/**
 * Venta de a N en la edición (#1774). La Yerba y el Té se venden hoy de a 3; la Yerba se cargó con 4
 * cuando no tenía paso. Como el mínimo, la regla no es retroactiva (un renglón que no cambia no traba)
 * y el admin y el vale blanco están exentos (D2). El + y el − van de a 3 para todos.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../../hooks/queries/useCombosQuery', () => ({
  useCombosVigentesQuery: () => ({ data: [], isLoading: false }),
  useFotosCombosPedidoQuery: () => ({ data: [] }),
  useNombresCombosQuery: () => ({ data: new Map() }),
}))
vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: vi.fn(() => ({ select: vi.fn(() => ({ data: [], error: null })) })),
    auth: {
      getSession: vi.fn(() => Promise.resolve({ data: { session: null } })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
  },
}))
vi.mock('../../hooks/queries/useGruposPrecioQuery', () => ({
  usePricingMapQuery: () => ({ data: new Map(), isLoading: false }),
}))
vi.mock('../../hooks/queries/usePromocionesQuery', () => ({
  usePromoCuposQuery: () => ({ data: undefined }),
  usePromoMapQuery: () => ({ data: new Map(), isLoading: false }),
  usePromocionesListQuery: () => ({ data: [], isLoading: false }),
  usePedidoSustitucionesQuery: () => ({ data: [], isLoading: false }),
}))
vi.mock('../../hooks/queries/useProductosQuery', () => ({
  useMinimosVentaQuery: () => ({ data: new Map(), isLoading: false }),
}))
vi.mock('../../hooks/queries/usePoliticasComercialesQuery', () => ({
  usePoliticasComercialesQuery: () => ({ politicas: { mostrarSinStock: true } }),
}))

import ModalEditarPedido from './ModalEditarPedido'

const productos = [
  { id: '1', nombre: 'Yerba de prueba', codigo: 'Y1', precio: 100, stock: 50, categoria: 'Almacén', venta_de_a: 3 },
  { id: '2', nombre: 'Azúcar de prueba', codigo: 'A1', precio: 80, stock: 50, categoria: 'Almacén' },
  { id: '3', nombre: 'Té de prueba', codigo: 'T1', precio: 60, stock: 50, categoria: 'Almacén', venta_de_a: 3 },
] as any[]

const pedidoBase = {
  id: 701,
  notas: '',
  estado: 'en_preparacion',
  total: 1200,
  cliente: { id: '9', nombre_fantasia: 'Kiosco de prueba', direccion: 'Calle 1' },
  items: [
    { producto_id: '1', cantidad: 4, precio_unitario: 100, origen_precio: 'lista', producto: { nombre: 'Yerba de prueba' } },
    { producto_id: '2', cantidad: 10, precio_unitario: 80, origen_precio: 'lista', producto: { nombre: 'Azúcar de prueba' } },
  ],
} as any

const onSaveItems = vi.fn()

async function abrir({ isAdmin = false, tipoFactura }: { isAdmin?: boolean; tipoFactura?: string } = {}) {
  const user = userEvent.setup()
  render(
    <ModalEditarPedido productos={productos} pedido={{ ...pedidoBase, tipo_factura: tipoFactura }} isAdmin={isAdmin} canEditItems
      onSave={vi.fn().mockResolvedValue(undefined)} onSaveItems={onSaveItems} onClose={vi.fn()} guardando={false} />,
  )
  await waitFor(() => expect(fila('Yerba de prueba')).toBeTruthy())
  return user
}

const fila = (nombre: string): HTMLElement => {
  const p = screen.getByText((_, el) => el?.tagName === 'P' && !!el.textContent?.startsWith(nombre))
  return p.closest('div.p-3') as HTMLElement
}
const cantidadDe = (nombre: string): HTMLElement => within(fila(nombre)).getByLabelText('Cantidad')
const guardar = (): HTMLElement => screen.getByRole('button', { name: /^Guardar( Todo)?$/ })
const cantidadesGuardadas = (): string => JSON.stringify(onSaveItems.mock.calls[0])
const tocarAzucar = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.clear(cantidadDe('Azúcar de prueba'))
  await user.type(cantidadDe('Azúcar de prueba'), '12')
}

beforeEach(() => {
  vi.clearAllMocks()
  onSaveItems.mockResolvedValue(undefined)
})

describe('ModalEditarPedido — venta de a N (#1774)', () => {
  it('la Yerba con los 4 que tenía no traba: se guarda un cambio en otro renglón', async () => {
    const user = await abrir()
    expect(within(fila('Yerba de prueba')).getByText('De a 3')).toBeInTheDocument()
    await tocarAzucar(user)
    await user.click(guardar())

    await waitFor(() => expect(onSaveItems).toHaveBeenCalledTimes(1))
    expect(cantidadesGuardadas()).toContain('"cantidad":4')
    expect(cantidadesGuardadas()).toContain('"cantidad":12')
  })

  it('la Yerba con 5 queda en rojo con su motivo y no se guarda', async () => {
    const user = await abrir()
    const input = cantidadDe('Yerba de prueba')
    await user.clear(input)
    await user.type(input, '5')
    await user.click(guardar())

    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('Se vende de a 3')).toBeInTheDocument()
    expect(guardar()).toBeDisabled()
    expect(onSaveItems).not.toHaveBeenCalled()
  })

  it('el + y el − van de a 3, y el − no baja de 3', async () => {
    const user = await abrir()
    const input = cantidadDe('Yerba de prueba')
    const botones = within(fila('Yerba de prueba')).getAllByRole('button')
    const menos = botones.find(b => b.classList.contains('rounded-l-lg'))!
    const mas = botones.find(b => b.classList.contains('rounded-r-lg') && !b.classList.contains('rounded-l-lg'))!

    await user.click(mas)
    expect(input).toHaveValue('6')
    await user.click(mas)
    expect(input).toHaveValue('9')
    await user.click(menos)
    await user.click(menos)
    expect(input).toHaveValue('3')
    expect(menos).toBeDisabled()
  })

  it('un renglón nuevo de a 3 entra con 3', async () => {
    const user = await abrir()
    await user.click(screen.getByText('Agregar'))
    await user.type(screen.getByPlaceholderText(/buscar producto/i), 'Té')
    await user.click(screen.getByText('Té de prueba'))
    await waitFor(() => expect(screen.queryByPlaceholderText(/buscar producto/i)).not.toBeInTheDocument())
    expect(cantidadDe('Té de prueba')).toHaveValue('3')
  })

  it.each([
    ['el admin', { isAdmin: true }],
    ['el vale blanco', { tipoFactura: 'VB' }],
  ])('%s está exento: la Yerba con 5 se guarda (D2)', async (_, opciones) => {
    const user = await abrir(opciones)
    const input = cantidadDe('Yerba de prueba')
    await user.clear(input)
    await user.type(input, '5')
    await user.click(guardar())

    expect(input).not.toHaveAttribute('aria-invalid', 'true')
    await waitFor(() => expect(onSaveItems).toHaveBeenCalledTimes(1))
    expect(cantidadesGuardadas()).toContain('"cantidad":5')
  })
})
