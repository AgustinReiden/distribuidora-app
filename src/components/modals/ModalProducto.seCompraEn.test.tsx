/**
 * La ficha de producto, sección «Se compra en…» (#1775, paquete 4): la razón (F de la factura son S
 * de stock) y el rótulo. Lo inválido va en rojo con su motivo y no se guarda; vacío es 1 a 1 (null).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ModalProducto from './ModalProducto'
import type { ProductoDB } from '../../types'

vi.mock('../../hooks/queries', () => ({
  useMarcasQuery: () => ({ data: [] }),
  useCatalogoIIQuery: () => ({ data: { encuadres: [], alicuotas: [] } }),
}))
vi.mock('../productos/ProductoCondicionesMayoristas', () => ({ default: () => null }))
vi.mock('../productos/ProductoLotes', () => ({ default: () => null }))
vi.mock('../productos/ProductoMedidas', () => ({ default: () => null }))
vi.mock('../productos/ProductoUltimaCompra', () => ({ default: () => null }))

const BASE = {
  id: '7',
  nombre: 'GASEOSA COLA 500',
  precio: 1000,
  stock: 10,
  stock_minimo: 10,
  categoria: 'GASEOSAS',
  porcentaje_iva: 21,
  condicion_iva: 'gravado',
}

function renderFicha(extra: Record<string, unknown> = {}) {
  const onSave = vi.fn()
  render(
    <ModalProducto
      producto={{ ...BASE, ...extra } as unknown as ProductoDB}
      categorias={['GASEOSAS']}
      proveedores={[]}
      onSave={onSave}
      onClose={vi.fn()}
      guardando={false}
      esAdmin
    />,
  )
  return { onSave }
}

const factura = () => screen.getByLabelText('Unidades de la factura') as HTMLInputElement
const stock = () => screen.getByLabelText('Unidades de stock') as HTMLInputElement
const rotulo = () => screen.getByLabelText(/Rótulo de la unidad de la factura/) as HTMLInputElement
const guardar = () => userEvent.click(screen.getByRole('button', { name: /Guardar/ }))

describe('ModalProducto — «Se compra en…» (#1775)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    Element.prototype.scrollIntoView = vi.fn()
  })

  it('sin tocarlo no viaja', async () => {
    const { onSave } = renderFicha()
    await guardar()
    const guardado = onSave.mock.calls[0][0]
    expect(guardado.compra_unidades_factura).toBeUndefined()
    expect(guardado.compra_unidades_stock).toBeUndefined()
    expect(guardado.compra_etiqueta).toBeUndefined()
  })

  it('precarga la razón guardada', () => {
    renderFicha({ compra_unidades_factura: 1, compra_unidades_stock: 12, compra_etiqueta: 'caja' })
    expect(factura().value).toBe('1')
    expect(stock().value).toBe('12')
    expect(rotulo().value).toBe('caja')
  })

  it('guarda la razón y el rótulo', async () => {
    const { onSave } = renderFicha()
    await userEvent.type(factura(), '1')
    await userEvent.type(stock(), '12')
    await userEvent.type(rotulo(), 'caja')
    await guardar()
    const guardado = onSave.mock.calls[0][0]
    expect(guardado.compra_unidades_factura).toBe(1)
    expect(guardado.compra_unidades_stock).toBe(12)
    expect(guardado.compra_etiqueta).toBe('caja')
  })

  it('vaciar la razón guardada la borra (null, no «no tocar»)', async () => {
    const { onSave } = renderFicha({ compra_unidades_factura: 1, compra_unidades_stock: 12, compra_etiqueta: 'caja' })
    await userEvent.clear(factura())
    await userEvent.clear(stock())
    await userEvent.clear(rotulo())
    await guardar()
    const guardado = onSave.mock.calls[0][0]
    expect(guardado.compra_unidades_factura).toBeNull()
    expect(guardado.compra_unidades_stock).toBeNull()
    expect(guardado.compra_etiqueta).toBeNull()
  })

  it('iguales: rojo con su motivo y no guarda', async () => {
    const { onSave } = renderFicha()
    await userEvent.type(factura(), '12')
    await userEvent.type(stock(), '12')
    expect(screen.getByText(/es 1 a 1, dejá los dos vacíos/)).toBeTruthy()
    await guardar()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('con sólo un lado cargado: rojo y no guarda', async () => {
    const { onSave } = renderFicha()
    await userEvent.type(factura(), '1')
    expect(screen.getByText('Falta cuántos de stock')).toBeTruthy()
    await guardar()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('fuera de rango: rojo y no guarda', async () => {
    const { onSave } = renderFicha()
    await userEvent.type(factura(), '1')
    await userEvent.type(stock(), '10000')
    expect(screen.getAllByText(/entero de 1 a 9\.999/).length).toBeGreaterThan(0)
    await guardar()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('una coma no es una cantidad: rojo y no guarda', async () => {
    const { onSave } = renderFicha()
    await userEvent.type(factura(), '1')
    await userEvent.type(stock(), '1,5')
    await guardar()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('el rótulo sin razón: rojo y no guarda', async () => {
    const { onSave } = renderFicha()
    await userEvent.type(rotulo(), 'caja')
    expect(screen.getByText(/El rótulo va con una equivalencia/)).toBeTruthy()
    await guardar()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('un rótulo de más de 30 letras: rojo y no guarda', async () => {
    const { onSave } = renderFicha()
    await userEvent.type(factura(), '1')
    await userEvent.type(stock(), '12')
    await userEvent.type(rotulo(), 'x'.repeat(31))
    expect(screen.getByText('Hasta 30 letras')).toBeTruthy()
    await guardar()
    expect(onSave).not.toHaveBeenCalled()
  })
})
