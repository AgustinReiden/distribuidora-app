/**
 * `ModalSalvedadItem` — idempotencia del submit (mig 174).
 *
 * El modal de salvedad del chofer en la ruta activa no mandaba
 * `clientRequestId`: cada reintento acuñaba un UUID nuevo y `registrar_salvedad`
 * (que dedupe por `client_request_id`) aplicaba la salvedad de nuevo. El total
 * bajaba dos veces, el stock volvía dos veces y el pago cobrado se recortaba dos
 * veces (mig 167). La regla que importa: mientras la huella (pedido + item +
 * cantidad + motivo) no cambie, dos submits mandan el MISMO UUID.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

vi.mock('../../hooks/queries', () => ({
  useSimularSalvedadPromoImpactoQuery: () => ({ data: [] }),
  useSimularSalvedadesComboImpactoQuery: () => ({ data: [] }),
}))

import ModalSalvedadItem from './ModalSalvedadItem'
import { fijarUsuarioRequestIds } from '../../utils/requestIdPersistente'
import type { PedidoItemDB } from '../../types'

const ITEM = {
  id: 'item-1',
  pedido_id: 'pedido-1',
  producto_id: 'prod-1',
  cantidad: 5,
  precio_unitario: 1000,
  producto: { id: 'prod-1', nombre: 'Yerba', codigo: 'Y1' },
} as unknown as PedidoItemDB

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

describe('ModalSalvedadItem — clientRequestId', () => {
  beforeEach(() => {
    localStorage.clear()
    fijarUsuarioRequestIds('u-ana')
  })

  it('dos submits con los mismos datos mandan el mismo clientRequestId', async () => {
    const onSave = vi.fn().mockResolvedValue({ success: false, error: 'Sin conexion, reintentá' })

    render(
      <ModalSalvedadItem pedidoId="pedido-1" item={ITEM} onSave={onSave} onClose={vi.fn()} />,
    )

    fireEvent.click(screen.getByRole('button', { name: /^Todo/ }))
    fireEvent.click(screen.getByText('Cliente Rechaza'))
    fireEvent.click(screen.getByRole('button', { name: /registrar salvedad/i }))

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    const primerId = onSave.mock.calls[0][0].clientRequestId as string
    expect(primerId).toMatch(UUID_RE)
    // El reintento viene después de ver el fallo: el error y el botón otra vez
    // habilitado llegan en el mismo render, después del await de onSave (#1006).
    expect(await screen.findByText('Sin conexion, reintentá')).toBeInTheDocument()

    // Reintento: mismos datos (cantidad y motivo no cambiaron).
    fireEvent.click(screen.getByRole('button', { name: /registrar salvedad/i }))

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2))
    const segundoId = onSave.mock.calls[1][0].clientRequestId as string
    expect(segundoId).toBe(primerId)
  })

  it('si cambia la cantidad (otra huella) el clientRequestId es distinto', async () => {
    const onSave = vi.fn().mockResolvedValue({ success: false, error: 'Sin conexion, reintentá' })

    render(
      <ModalSalvedadItem pedidoId="pedido-1" item={ITEM} onSave={onSave} onClose={vi.fn()} />,
    )

    fireEvent.click(screen.getByRole('button', { name: /^Todo/ }))
    fireEvent.click(screen.getByText('Cliente Rechaza'))
    fireEvent.click(screen.getByRole('button', { name: /registrar salvedad/i }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    const primerId = onSave.mock.calls[0][0].clientRequestId as string

    // Con «Todo» la cantidad es item.cantidad (tope del spinner): restar una
    // unidad cambia la huella, es otra salvedad, no un reintento.
    fireEvent.click(screen.getByRole('button', { name: /restar uno/i }))
    fireEvent.click(screen.getByRole('button', { name: /registrar salvedad/i }))

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2))
    const segundoId = onSave.mock.calls[1][0].clientRequestId as string
    expect(segundoId).not.toBe(primerId)
  })

  // #1435: la clave vivía en un useRef del modal. Si la salvedad quedaba sin
  // respuesta y el chofer cerraba el modal y la volvía a cargar, viajaba con otra
  // clave y, si la primera había entrado, se registraba dos veces.
  it('cerrar el modal y volver a cargar la misma salvedad reusa el clientRequestId (#1435)', async () => {
    const onSave = vi.fn().mockResolvedValue({ success: false, error: 'Sin conexion, reintentá' })

    const primero = render(
      <ModalSalvedadItem pedidoId="pedido-1" item={ITEM} onSave={onSave} onClose={vi.fn()} />,
    )
    fireEvent.click(screen.getByRole('button', { name: /^Todo/ }))
    fireEvent.click(screen.getByText('Cliente Rechaza'))
    fireEvent.click(screen.getByRole('button', { name: /registrar salvedad/i }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    const primerId = onSave.mock.calls[0][0].clientRequestId as string
    primero.unmount()

    render(<ModalSalvedadItem pedidoId="pedido-1" item={ITEM} onSave={onSave} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /^Todo/ }))
    fireEvent.click(screen.getByText('Cliente Rechaza'))
    fireEvent.click(screen.getByRole('button', { name: /registrar salvedad/i }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2))

    expect(onSave.mock.calls[1][0].clientRequestId).toBe(primerId)
  })

  // #1508: el reintento de una salvedad que entró y un admin anuló contesta
  // 'salvedad_anulada'. Con la misma clave, cada "Registrar" volvía a dar lo
  // mismo durante las 2 h que dura la clave, aunque el server diga "confirmá de
  // nuevo y se registra como una nueva".
  it('si el server contesta salvedad_anulada, el reintento va con otra clave (#1508)', async () => {
    const onSave = vi.fn()
      .mockResolvedValueOnce({
        success: false,
        codigo: 'salvedad_anulada',
        error: 'Esta salvedad ya se había registrado y un admin la anuló.',
      })
      .mockResolvedValueOnce({ success: true })

    render(<ModalSalvedadItem pedidoId="pedido-1" item={ITEM} onSave={onSave} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /^Todo/ }))
    fireEvent.click(screen.getByText('Cliente Rechaza'))
    fireEvent.click(screen.getByRole('button', { name: /registrar salvedad/i }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    const primerId = onSave.mock.calls[0][0].clientRequestId as string
    expect(await screen.findByText(/un admin la anuló/)).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /registrar salvedad/i }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2))

    const segundoId = onSave.mock.calls[1][0].clientRequestId as string
    expect(segundoId).toMatch(UUID_RE)
    expect(segundoId).not.toBe(primerId)
  })

  it('una salvedad que entró deja de tener clave: la igual de después es otra (#1435)', async () => {
    const onSave = vi.fn().mockResolvedValue({ success: true })

    const primero = render(
      <ModalSalvedadItem pedidoId="pedido-1" item={ITEM} onSave={onSave} onClose={vi.fn()} />,
    )
    fireEvent.click(screen.getByRole('button', { name: /^Todo/ }))
    fireEvent.click(screen.getByText('Cliente Rechaza'))
    fireEvent.click(screen.getByRole('button', { name: /registrar salvedad/i }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    const primerId = onSave.mock.calls[0][0].clientRequestId as string
    primero.unmount()

    render(<ModalSalvedadItem pedidoId="pedido-1" item={ITEM} onSave={onSave} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: /^Todo/ }))
    fireEvent.click(screen.getByText('Cliente Rechaza'))
    fireEvent.click(screen.getByRole('button', { name: /registrar salvedad/i }))
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(2))

    expect(onSave.mock.calls[1][0].clientRequestId).not.toBe(primerId)
  })
})
