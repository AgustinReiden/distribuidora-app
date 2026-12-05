/**
 * #1656: el historial del pedido dice si no tuvo compra mínima o envío, y por qué.
 */
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import ModalHistorialPedido from './ModalHistorialPedido'
import type { PedidoDB } from '../../types'

const pedido = (extra: Record<string, unknown>) =>
  ({ id: 77, total: 1000, ...extra }) as unknown as PedidoDB

function montar(extra: Record<string, unknown>) {
  render(<ModalHistorialPedido pedido={pedido(extra)} historial={[]} onClose={() => {}} loading={false} />)
}

describe('ModalHistorialPedido — excepción de la compra mínima y del envío (#1656)', () => {
  it('un pedido común no muestra nada', () => {
    montar({})
    expect(screen.queryByTestId('excepcion-pedido')).toBeNull()
  })

  it('«Sin envío (cliente)» cuando lo exceptúa la marca del cliente', () => {
    montar({ excepcion_envio: 'cliente' })
    expect(screen.getByTestId('excepcion-pedido')).toHaveTextContent('Sin envío (cliente)')
  })

  it('la excepción de la venta dice que la puso el admin y el motivo', () => {
    montar({ excepcion_minimo: 'venta', excepcion_envio: 'venta', excepcion_motivo: 'Cortesía del dueño' })
    const caja = screen.getByTestId('excepcion-pedido')
    expect(caja).toHaveTextContent('Sin compra mínima: exceptuado por el admin — Cortesía del dueño')
    expect(caja).toHaveTextContent('Sin envío: exceptuado por el admin — Cortesía del dueño')
  })
})
