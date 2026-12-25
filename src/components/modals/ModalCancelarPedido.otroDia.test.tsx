/**
 * `ModalCancelarPedido` — «Estaba cerrado» casi nunca es para cancelar: la ventana ofrece dejar la
 * boleta para otro día, con el error adentro y sin que entren las dos salidas a la vez.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import ModalCancelarPedido from './ModalCancelarPedido'
import type { PedidoDB } from '../../types'

const boleta = (extra: Record<string, unknown> = {}) =>
  ({ id: '42', total: 100, estado: 'asignado', cliente: { nombre_fantasia: 'Kiosco de prueba' }, items: [], ...extra }) as unknown as PedidoDB

function montar(pedido: PedidoDB, onDejarParaOtroDia = vi.fn().mockResolvedValue(undefined)) {
  const onConfirm = vi.fn().mockResolvedValue(undefined)
  render(
    <ModalCancelarPedido
      pedido={pedido}
      onConfirm={onConfirm}
      onClose={vi.fn()}
      guardando={false}
      onDejarParaOtroDia={onDejarParaOtroDia}
    />,
  )
  return { onConfirm, onDejarParaOtroDia }
}

const elegir = (valor: string) =>
  fireEvent.change(screen.getByLabelText(/motivo de cancelación/i), { target: { value: valor } })
const otroDia = () => screen.queryByRole('button', { name: /dejarlo para otro día/i })

beforeEach(() => {
  // 22:30 del 15/12 en Argentina: en UTC ya es 16.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-16T01:30:00Z') })
})
afterEach(() => { vi.useRealTimers() })

describe('ModalCancelarPedido — dejarlo para otro día', () => {
  it('dice que la entrega pasa a mañana, contado sobre el día argentino', () => {
    montar(boleta({ fecha_entrega_programada: '2026-12-15' }))
    elegir('cerrado')

    expect(screen.getByRole('dialog')).toHaveTextContent('la entrega pasa a mañana, 16/12')
  })

  it('con la entrega programada más adelante, dice que sigue para ese día', () => {
    montar(boleta({ fecha_entrega_programada: '2026-12-20' }))
    elegir('cerrado')

    expect(screen.getByRole('dialog')).toHaveTextContent('la entrega sigue para el 20/12')
    expect(screen.getByRole('dialog')).not.toHaveTextContent('mañana')
  })

  it.each([
    ['otro motivo', {}, 'sin_dinero'],
    ['una boleta que no salió', { estado: 'pendiente' }, 'cerrado'],
  ])('no se ofrece con %s', (_caso, extra, motivo) => {
    montar(boleta(extra))
    elegir(motivo)

    expect(otroDia()).not.toBeInTheDocument()
  })

  it('manda la aclaración y, mientras guarda, no entra ni otro toque ni la cancelación', async () => {
    let soltar: () => void = () => {}
    const { onConfirm, onDejarParaOtroDia } = montar(
      boleta(), vi.fn(() => new Promise<void>(resolve => { soltar = resolve })),
    )
    elegir('cerrado')
    fireEvent.change(screen.getByLabelText(/aclaración/i), { target: { value: ' vuelve a las 17 ' } })

    fireEvent.click(otroDia()!)
    fireEvent.click(otroDia()!)
    fireEvent.click(screen.getByRole('button', { name: /cancelar pedido/i }))

    expect(onDejarParaOtroDia).toHaveBeenCalledTimes(1)
    expect(onDejarParaOtroDia).toHaveBeenCalledWith('vuelve a las 17')
    expect(onConfirm).not.toHaveBeenCalled()
    soltar()
    await waitFor(() => expect(otroDia()).toBeEnabled())
  })

  it('si el server lo rechaza, dice por qué adentro de la ventana', async () => {
    montar(boleta(), vi.fn().mockRejectedValue(new Error('No es una parada de ninguna ruta en curso')))
    elegir('cerrado')
    fireEvent.click(otroDia()!)

    expect(await screen.findByRole('alert')).toHaveTextContent('No es una parada de ninguna ruta en curso')
    expect(screen.getByRole('dialog')).toContainElement(screen.getByRole('alert'))
  })
})
