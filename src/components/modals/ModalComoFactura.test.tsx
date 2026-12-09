/**
 * «Cómo factura» (#1775, paquete 4): la lista de equivalencias de un proveedor y su alta,
 * corrección y baja por las dos RPC.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import ModalComoFactura from './ModalComoFactura'

const rpc = vi.fn()
const filas = [
  { id: 5, producto_id: 7, codigo_proveedor: 'AB1', descripcion_original: 'COLA 500 CJ', descripcion_normalizada: 'COLA 500 CJ',
    unidades_factura: 1, unidades_stock: 12, etiqueta: 'caja', veces_usada: 3, ultimo_uso: '2026-12-01T10:00:00Z' },
  { id: 6, producto_id: 8, codigo_proveedor: null, descripcion_original: null, descripcion_normalizada: 'LIMON 1L',
    unidades_factura: null, unidades_stock: null, etiqueta: null, veces_usada: 1, ultimo_uso: null },
  { id: 7, producto_id: 7, codigo_proveedor: 'AB2', descripcion_original: 'COLA 500 UN', descripcion_normalizada: 'COLA 500 UN',
    unidades_factura: 1, unidades_stock: 1, etiqueta: null, veces_usada: 0, ultimo_uso: null },
]

vi.mock('../../hooks/supabase/base', () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({ order: () => Promise.resolve({ data: filas, error: null }) }) }) }),
    rpc: (...a: unknown[]) => rpc(...a),
  },
}))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1 }) }))
const notify = { success: vi.fn(), error: vi.fn() }
vi.mock('../../contexts/NotificationContext', () => ({ useNotification: () => notify }))
vi.mock('../../hooks/queries', () => ({
  useProductosQuery: () => ({
    data: [
      { id: 7, nombre: 'GASEOSA COLA 500', codigo: 'C500' },
      { id: 8, nombre: 'GASEOSA LIMON 1L', codigo: null },
    ],
  }),
}))

function renderModal() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <ModalComoFactura proveedor={{ id: 3, nombre: 'Distri SA' }} onClose={vi.fn()} />
    </QueryClientProvider>,
  )
}

describe('ModalComoFactura (#1775)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    rpc.mockResolvedValue({ data: { success: true, id: 9 }, error: null })
  })

  it('lista producto, código, descripción y razón', async () => {
    renderModal()
    expect((await screen.findAllByText('GASEOSA COLA 500 (C500)')).length).toBe(2)
    expect(screen.getByText('AB1')).toBeTruthy()
    expect(screen.getByText('COLA 500 CJ')).toBeTruthy()
    expect(screen.getByText('1 caja = 12 de stock')).toBeTruthy()
    expect(screen.getByText('LIMON 1L')).toBeTruthy()
    // #1786: sin razón es «sin dato» (manda la ficha); 1 y 1 es 1 a 1
    expect(screen.getByText('Sin dato (la de la ficha)')).toBeTruthy()
    expect(screen.getByText('1 a 1')).toBeTruthy()
  })

  it('corrige una equivalencia por guardar_equivalencia_proveedor', async () => {
    renderModal()
    await userEvent.click(await screen.findByRole('button', { name: 'Corregir COLA 500 CJ' }))
    const f = screen.getByLabelText('Unidades de la factura')
    await userEvent.clear(f)
    await userEvent.type(f, '2')
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(rpc).toHaveBeenCalled())
    expect(rpc).toHaveBeenCalledWith('guardar_equivalencia_proveedor', {
      p_id: 5, p_proveedor_id: 3, p_producto_id: 7, p_codigo: 'AB1', p_descripcion: 'COLA 500 CJ',
      p_unidades_factura: 2, p_unidades_stock: 12, p_etiqueta: 'caja', p_sin_razon: false,
    })
  })

  it('#1786: guarda que el proveedor factura 1:1 con 1 y 1, y vacío es sin dato', async () => {
    renderModal()
    await userEvent.click(await screen.findByRole('button', { name: 'Corregir COLA 500 CJ' }))
    const s = screen.getByLabelText('Unidades de stock')
    await userEvent.clear(s)
    await userEvent.type(s, '1')
    // 1 a 1 no lleva rótulo
    expect(screen.getByText('1 a 1 no lleva rótulo: borralo')).toBeTruthy()
    await userEvent.clear(screen.getByLabelText(/Rótulo de la unidad/))
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(rpc).toHaveBeenCalled())
    expect(rpc).toHaveBeenLastCalledWith('guardar_equivalencia_proveedor', expect.objectContaining({
      p_id: 5, p_unidades_factura: 1, p_unidades_stock: 1, p_etiqueta: null, p_sin_razon: false,
    }))

    await userEvent.click(await screen.findByRole('button', { name: 'Corregir COLA 500 UN' }))
    expect((screen.getByLabelText('Unidades de la factura') as HTMLInputElement).value).toBe('1')
    await userEvent.clear(screen.getByLabelText('Unidades de la factura'))
    await userEvent.clear(screen.getByLabelText('Unidades de stock'))
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(2))
    expect(rpc).toHaveBeenLastCalledWith('guardar_equivalencia_proveedor', expect.objectContaining({
      p_id: 7, p_unidades_factura: null, p_unidades_stock: null, p_sin_razon: true,
    }))
  })

  it('da de alta una equivalencia a mano', async () => {
    renderModal()
    await userEvent.click(await screen.findByRole('button', { name: /Agregar equivalencia/ }))
    await userEvent.selectOptions(screen.getByLabelText('Producto'), '8')
    await userEvent.type(screen.getByLabelText(/Descripción en la factura/), 'Limon 1 lt')
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(rpc).toHaveBeenCalled())
    expect(rpc).toHaveBeenCalledWith('guardar_equivalencia_proveedor', expect.objectContaining({
      p_id: null, p_proveedor_id: 3, p_producto_id: 8, p_codigo: null, p_descripcion: 'Limon 1 lt',
      p_unidades_factura: null, p_unidades_stock: null, p_etiqueta: null, p_sin_razon: true,
    }))
  })

  it('una razón inválida va en rojo y no llama a la RPC', async () => {
    renderModal()
    await userEvent.click(await screen.findByRole('button', { name: /Agregar equivalencia/ }))
    await userEvent.selectOptions(screen.getByLabelText('Producto'), '8')
    await userEvent.type(screen.getByLabelText(/Descripción en la factura/), 'Limon')
    await userEvent.type(screen.getByLabelText('Unidades de la factura'), '12')
    expect(screen.getByText('Falta cuántos de stock')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Guardar' }) as HTMLButtonElement).disabled).toBe(true)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('muestra el motivo del server si rechaza', async () => {
    rpc.mockResolvedValue({ data: { success: false, error: 'Ese código o esa descripción ya tienen una equivalencia' }, error: null })
    renderModal()
    await userEvent.click(await screen.findByRole('button', { name: /Agregar equivalencia/ }))
    await userEvent.selectOptions(screen.getByLabelText('Producto'), '8')
    await userEvent.type(screen.getByLabelText(/Descripción en la factura/), 'Limon')
    await userEvent.click(screen.getByRole('button', { name: 'Guardar' }))
    await waitFor(() => expect(notify.error).toHaveBeenCalledWith('Ese código o esa descripción ya tienen una equivalencia'))
  })

  it('borra con confirmación por eliminar_equivalencia_proveedor', async () => {
    renderModal()
    await userEvent.click(await screen.findByRole('button', { name: 'Borrar COLA 500 CJ' }))
    expect(rpc).not.toHaveBeenCalled()
    const fila = screen.getByText('¿Borrar?').closest('tr') as HTMLElement
    await userEvent.click(within(fila).getByRole('button', { name: 'Sí' }))
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('eliminar_equivalencia_proveedor', { p_id: 5 }))
  })
})
