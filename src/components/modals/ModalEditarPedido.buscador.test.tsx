/**
 * El buscador de «Agregar» en la edición de un pedido (01-4): encuentra por código, sin tildes y con las
 * palabras en cualquier orden, no ofrece lo que ya está en el pedido y dice cuántos quedaron afuera.
 *
 * Datos sintéticos.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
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

const base = { precio: 100, stock: 50, categoria: 'Almacén' }
const productos = [
  { ...base, id: '1', nombre: 'Yerba de prueba', codigo: 'Y1' },
  { ...base, id: '2', nombre: 'Azúcar Ledesma 1KG', codigo: '7790150' },
  { ...base, id: '3', nombre: 'Manaos Cola 3L', codigo: 'MC3000' },
  ...Array.from({ length: 12 }, (_, i) => ({ ...base, id: `g${i}`, nombre: `Galletita ${i + 1}`, codigo: `GA${i}` })),
] as any[]

const pedido = {
  id: 701,
  notas: '',
  estado: 'en_preparacion',
  total: 100,
  cliente: { id: '9', nombre_fantasia: 'Kiosco de prueba', direccion: 'Calle 1' },
  items: [{ producto_id: '1', cantidad: 1, precio_unitario: 100, origen_precio: 'lista', producto: { nombre: 'Yerba de prueba' } }],
} as any

async function buscar(consulta: string) {
  const user = userEvent.setup()
  render(
    <ModalEditarPedido productos={productos} pedido={pedido} isAdmin={false} canEditItems
      onSave={vi.fn()} onSaveItems={vi.fn()} onClose={vi.fn()} guardando={false} />,
  )
  await waitFor(() => expect(screen.getByRole('button', { name: /^Agregar$/ })).toBeInTheDocument())
  await user.click(screen.getByRole('button', { name: /^Agregar$/ }))
  await user.type(screen.getByPlaceholderText('Buscar producto por nombre o código...'), consulta)
}

const resultados = (): HTMLElement[] => screen.queryAllByRole('button', { name: /- Stock: / })

describe('ModalEditarPedido — el buscador de productos (01-4)', () => {
  it.each([
    ['cola manaos', 'Manaos Cola 3L'],
    ['manaos 3l', 'Manaos Cola 3L'],
    ['mc3000', 'Manaos Cola 3L'],
    ['azucar', 'Azúcar Ledesma 1KG'],
    ['ledesma azúcar', 'Azúcar Ledesma 1KG'],
    ['7790150', 'Azúcar Ledesma 1KG'],
  ])('«%s»', async (consulta, nombre) => {
    await buscar(consulta)

    expect(resultados()).toHaveLength(1)
    expect(resultados()[0]).toHaveTextContent(nombre)
  })

  it('no ofrece lo que ya está en el pedido', async () => {
    await buscar('yerba')
    expect(resultados()).toHaveLength(0)
  })

  it('con más de diez coincidencias muestra diez y dice cuántas quedaron afuera', async () => {
    await buscar('galletita')

    expect(resultados()).toHaveLength(10)
    const aviso = screen.getByText('Hay 2 más, seguí escribiendo')
    expect(aviso).toHaveAttribute('aria-live', 'polite')
    // Fuera de la caja que se desplaza.
    expect(resultados()[0].parentElement).not.toContainElement(aviso)
  })
})
