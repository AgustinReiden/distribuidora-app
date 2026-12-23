/**
 * «Rechazó un producto» no da por rechazada la línea entera (03-7 de la auditoría de punta a
 * punta, 22/12): la cantidad arrancaba en el total y un Guardar apurado rechazaba todo.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const { promos } = vi.hoisted(() => ({ promos: { actual: [] as unknown[] } }))
vi.mock('../../hooks/queries', () => ({
  useSimularSalvedadPromoImpactoQuery: (_p: unknown, _i: unknown, cantidad: number) => ({ data: cantidad > 0 ? promos.actual : [] }),
  useSimularSalvedadesComboImpactoQuery: () => ({ data: [] }),
}))

import ModalSalvedadItem from './ModalSalvedadItem'
import type { PedidoItemDB } from '../../types'

const ITEM = {
  id: 'item-1', pedido_id: 'pedido-1', producto_id: 'prod-1', cantidad: 5, precio_unitario: 1000,
  producto: { id: 'prod-1', nombre: 'Yerba de prueba', codigo: 'Y1' },
} as unknown as PedidoItemDB

function abrir() {
  const onSave = vi.fn(() => Promise.resolve({ success: true }))
  render(<ModalSalvedadItem pedidoId="pedido-1" item={ITEM} onSave={onSave} onClose={vi.fn()} />)
  return { onSave, user: userEvent.setup() }
}
const cantidad = (): HTMLElement => screen.getByLabelText('Cantidad con problema')
const boton = (name: string | RegExp): HTMLElement => screen.getByRole('button', { name })
const registrar = (): HTMLElement => boton(/registrar salvedad/i)
beforeEach(() => { promos.actual = [] })

describe('ModalSalvedadItem — la cantidad la dice quien reparte (03-7)', () => {
  it('arranca vacía, sin rojo, y no se puede registrar hasta ponerla', async () => {
    const { onSave, user } = abrir()
    expect(cantidad()).toHaveValue('')
    expect(cantidad()).not.toHaveAttribute('aria-invalid', 'true')

    await user.click(screen.getByText('Cliente Rechaza'))
    expect(registrar()).toBeDisabled()
    await user.click(registrar())
    expect(onSave).not.toHaveBeenCalled()
  })

  it('«Todo (5)» pone la línea entera', async () => {
    const { onSave, user } = abrir()
    await user.click(screen.getByText('Cliente Rechaza'))
    await user.click(boton('Todo (5)'))
    expect(cantidad()).toHaveValue('5')
    await user.click(registrar())
    expect(onSave.mock.calls[0]).toEqual([expect.objectContaining({ cantidadAfectada: 5 })])
  })

  it('«Sumar uno» arranca en 1', async () => {
    const { user } = abrir()
    expect(boton('Restar uno')).toBeDisabled()
    await user.click(boton('Sumar uno'))
    expect(cantidad()).toHaveValue('1')
  })

  it.each([
    ['borrado después de «Todo»', ''],
    ['pasado del total', '50'],
  ])('con el campo en rojo (%s), «Todo» lo arregla', async (_caso, texto) => {
    const { user } = abrir()
    await user.click(boton('Todo (5)'))
    await user.clear(cantidad())
    if (texto) await user.type(cantidad(), texto)
    expect(cantidad()).toHaveAttribute('aria-invalid', 'true')

    await user.click(boton('Todo (5)'))
    expect(cantidad()).toHaveValue('5')
    expect(cantidad()).not.toHaveAttribute('aria-invalid', 'true')
  })

  it('con el campo en rojo no calcula con un pedazo de lo tipeado', async () => {
    const { user } = abrir()
    await user.type(cantidad(), '12') // pasó por «1»
    expect(cantidad()).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText('$0')).toBeInTheDocument()
    await user.click(boton('Sumar uno'))
    expect(cantidad()).toHaveValue('1')
    expect(cantidad()).not.toHaveAttribute('aria-invalid', 'true')
  })

  it('con el motivo elegido y sin cantidad dice qué falta, y lleva al campo', async () => {
    const { user } = abrir()
    expect(screen.queryByRole('button', { name: /Falta la cantidad/ })).not.toBeInTheDocument()
    await user.click(screen.getByText('Cliente Rechaza'))

    const falta = boton('Falta la cantidad (o tocá «Todo»)')
    // En el pie fijo, con el botón apagado: arriba no se ve.
    expect(falta.parentElement).toContainElement(registrar())
    await user.click(falta)
    expect(cantidad()).toHaveFocus()

    await user.type(cantidad(), '2')
    expect(screen.queryByRole('button', { name: /Falta la cantidad/ })).not.toBeInTheDocument()
    expect(registrar()).toBeEnabled()
  })

  it('en rojo la explicación es la del campo, no las dos', async () => {
    const { user } = abrir()
    await user.click(screen.getByText('Cliente Rechaza'))
    await user.type(cantidad(), '50')
    expect(screen.queryByRole('button', { name: /Falta la cantidad/ })).not.toBeInTheDocument()
  })

  it('la merma y la promo que se pierde se ven en el pie, arriba de los botones', async () => {
    promos.actual = [{ promocion_id: '1', promo_nombre: 'Promo', sera_eliminada: true, bonif_actual: 1, bonif_esperada: 0, descripcion_regalo: 'uno' }]
    const { user } = abrir()
    await user.click(screen.getByText('Cliente Rechaza'))
    expect(screen.queryByTestId('avisos-pie')).not.toBeInTheDocument()
    await user.click(boton('Todo (5)'))
    const pie = screen.getByTestId('avisos-pie')
    expect(pie).toHaveTextContent('Se pierde el regalo de una promoción')
    expect(pie).not.toHaveTextContent(/merma/)
    expect(pie.parentElement).toContainElement(boton('Cancelar'))

    promos.actual = []
    await user.click(screen.getByText('Producto Dañado'))
    expect(screen.getByTestId('avisos-pie')).toHaveTextContent('No vuelve al stock: queda como merma')
  })

  it('sin nada que avisar, el pie no suma una línea', async () => {
    const { user } = abrir()
    await user.click(screen.getByText('Cliente Rechaza'))
    await user.click(boton('Todo (5)'))
    expect(screen.queryByTestId('avisos-pie')).not.toBeInTheDocument()
  })

  it('los rótulos llevan tilde', () => {
    abrir()
    expect(screen.getByText('Código: Y1')).toBeInTheDocument()
    expect(screen.getByText(/^Descripción/)).toBeInTheDocument()
  })
})
