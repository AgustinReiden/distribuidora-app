/**
 * #1775 (D4) — la nota de crédito de compra en la medida de la compra: un renglón convertido se
 * carga en cajas (la factura), manda `compraItemId` y `cantidadFactura` con la cantidad de stock
 * que da la razón del renglón, y lo que no da entero o pasa lo que trajo queda en rojo. El renglón
 * 1:1 sigue como siempre. Datos sintéticos.
 */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ModalNotaCredito from './ModalNotaCredito'
import type { ModalNotaCreditoProps } from './ModalNotaCredito'
import type { NotaCreditoDB } from '../../types'

// Gaseosa: 2 cajas de 12 = 24 u a $ 1.000 la caja (83,3333 la u) · Soda 1:1: 5 u a $ 200
// Pack: factura en unidades, stock en packs de 6 (F = 6, S = 1): 12 u facturadas = 2 packs
const compra: ModalNotaCreditoProps['compra'] = {
  id: '500',
  tipo_factura: 'ZZ',
  items: [
    { id: '1', producto_id: '10', producto: { id: '10', nombre: 'Gaseosa' }, cantidad: 24, costo_unitario: 83.333333, unidades_factura: 1, unidades_stock: 12, etiqueta_factura: 'caja' },
    { id: '2', producto_id: '11', producto: { id: '11', nombre: 'Soda' }, cantidad: 5, costo_unitario: 200 },
    { id: '3', producto_id: '12', producto: { id: '12', nombre: 'Pack' }, cantidad: 2, costo_unitario: 600, unidades_factura: 6, unidades_stock: 1, etiqueta_factura: 'unidades' },
  ],
}

function renderModal(notas: NotaCreditoDB[] = []) {
  const onSave = vi.fn().mockResolvedValue(undefined)
  render(<ModalNotaCredito compra={compra} notasExistentes={notas} onSave={onSave} onClose={() => {}} />)
  return onSave
}
const guardar = () => screen.getByRole('button', { name: 'Guardar' })

describe('ModalNotaCredito — renglón convertido', () => {
  it('muestra la compra en cajas y carga en cajas: manda compraItemId, cantidadFactura y las u de stock', async () => {
    const onSave = renderModal()
    expect(screen.getByText('2 cajas = 24 u')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Cantidad a acreditar de Gaseosa en cajas'), { target: { value: '1' } })
    expect(screen.getByTestId('nc-equivalencia-1')).toHaveTextContent('= 12 u')
    fireEvent.click(guardar())
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    const data = onSave.mock.calls[0][0]
    expect(data.items).toEqual([
      expect.objectContaining({ productoId: '10', cantidad: 12, compraItemId: '1', cantidadFactura: 1 }),
    ])
    expect(data.subtotal).toBe(1000)
  })

  it('más cajas de las que trajo el renglón queda en rojo y no se guarda', async () => {
    const onSave = renderModal()
    const user = userEvent.setup()
    const input = screen.getByLabelText('Cantidad a acreditar de Gaseosa en cajas')
    await user.clear(input)
    await user.type(input, '3')
    await user.click(guardar())
    expect(onSave).not.toHaveBeenCalled()
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent('Quedan 2 cajas para devolver')
  })

  it('lo que no da unidades enteras de stock queda en rojo y no se guarda', async () => {
    const onSave = renderModal()
    const user = userEvent.setup()
    const input = screen.getByLabelText('Cantidad a acreditar de Pack en unidades')
    await user.clear(input)
    await user.type(input, '7')
    await user.click(guardar())
    expect(onSave).not.toHaveBeenCalled()
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent('va de a 6')
  })

  it('factura en unidades y stock en packs: 12 u son 2 packs', async () => {
    const onSave = renderModal()
    fireEvent.change(screen.getByLabelText('Cantidad a acreditar de Pack en unidades'), { target: { value: '12' } })
    fireEvent.click(guardar())
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0][0].items[0]).toMatchObject({ productoId: '12', cantidad: 2, compraItemId: '3', cantidadFactura: 12 })
  })

  it('lo ya acreditado de ese renglón (nota con compra_item_id) baja el tope en cajas', () => {
    const nota = {
      id: '9', compra_id: '500', tipo: 'devolucion', anulada: false,
      items: [{ id: '1', nota_credito_id: '9', producto_id: '10', cantidad: 12, compra_item_id: 1, cantidad_factura: 1 }],
    } as unknown as NotaCreditoDB
    renderModal([nota])
    expect(screen.getByLabelText('Cantidad a acreditar de Gaseosa en cajas')).toBeInTheDocument()
    expect(screen.getByText('max: 1 caja')).toBeInTheDocument()
  })

  it('el renglón 1:1 sigue en unidades de stock y no manda las claves de la factura', async () => {
    const onSave = renderModal()
    fireEvent.change(screen.getByLabelText('Cantidad a acreditar de Soda'), { target: { value: '2' } })
    fireEvent.click(guardar())
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    const it0 = onSave.mock.calls[0][0].items[0]
    expect(it0).toEqual({ productoId: '11', cantidad: 2, costoUnitario: 200, subtotal: 400 })
  })
})
