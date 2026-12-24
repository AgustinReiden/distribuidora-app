/**
 * «Editar pedido» en el celular (auditoría 15-17): con el teclado abierto la ventana se achica y se centra
 * en lo que queda a la vista, para que «Guardar» no quede tapado. jsdom no mide: se fija lo que el modal
 * le pasa a la ventana.
 */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'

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
vi.mock('../../hooks/queries/useGruposPrecioQuery', () => ({ usePricingMapQuery: () => ({ data: new Map(), isLoading: false }) }))
vi.mock('../../hooks/queries/usePromocionesQuery', () => ({
  usePromoCuposQuery: () => ({ data: undefined }),
  usePromoMapQuery: () => ({ data: new Map(), isLoading: false }),
  usePromocionesListQuery: () => ({ data: [], isLoading: false }),
  usePedidoSustitucionesQuery: () => ({ data: [], isLoading: false }),
}))
vi.mock('../../hooks/queries/useProductosQuery', () => ({ useMinimosVentaQuery: () => ({ data: new Map(), isLoading: false }) }))
vi.mock('../../hooks/queries/usePoliticasComercialesQuery', () => ({ usePoliticasComercialesQuery: () => ({ politicas: { mostrarSinStock: true } }) }))

import ModalEditarPedido from './ModalEditarPedido'

const productos = [{ id: '1', nombre: 'Producto de prueba', codigo: 'P001', precio: 250, stock: 20 }] as never[]
const pedido = {
  id: 601, notas: '', estado: 'en_preparacion', total: 2500,
  cliente: { id: '9', nombre_fantasia: 'Kiosco de prueba', direccion: 'Calle 1' },
  items: [{ producto_id: '1', cantidad: 10, precio_unitario: 250, origen_precio: 'lista', producto: { nombre: 'Producto de prueba' } }],
} as never

const descriptor = Object.getOwnPropertyDescriptor(window, 'visualViewport')
const altoOriginal = window.innerHeight
afterEach(() => {
  if (descriptor) Object.defineProperty(window, 'visualViewport', descriptor)
  else delete (window as { visualViewport?: unknown }).visualViewport
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: altoOriginal })
})

describe('ModalEditarPedido · teclado del celular', () => {
  it('la ventana se achica y se centra en lo visible, y vuelve al cerrarlo', async () => {
    const vv = Object.assign(new EventTarget(), { height: 800, offsetTop: 0, scale: 1 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
    const teclado = (alto: number) => act(() => {
      vv.height = 800 - alto
      vv.dispatchEvent(new Event('resize'))
    })

    render(<ModalEditarPedido productos={productos} pedido={pedido} isAdmin onSave={vi.fn()} onSaveItems={vi.fn()} onClose={vi.fn()} guardando={false} />)
    await waitFor(() => screen.getByText('Producto de prueba'))
    const ventana = screen.getByRole('dialog')
    expect(ventana.style.getPropertyValue('--alto-visible')).toBe('')

    teclado(300)
    // 500 px a la vista, menos 8 de aire; el centro, en la mitad de lo visible.
    expect(ventana.style.getPropertyValue('--alto-visible')).toBe('492px')
    expect(ventana.style.getPropertyValue('--centro-visible')).toBe('250px')

    teclado(0)
    expect(ventana.style.getPropertyValue('--alto-visible')).toBe('')
    expect(ventana.style.getPropertyValue('--centro-visible')).toBe('')
  })
})
