/** «No se pudo entregar» en el menú: admin y encargado, sólo sobre una boleta en camino. */
import { describe, it, expect, vi } from 'vitest'
import { construirAccionesPedido, type ContextoAccionesPedido } from './accionPrincipalPedido'
import type { PedidoDB } from '../types'

const pedido = (estado: string, extra: Partial<PedidoDB> = {}) =>
  ({ id: '1', estado, transportista_id: 'chofer', items: [], ...extra }) as unknown as PedidoDB

const ofrecida = (p: PedidoDB, quien: ContextoAccionesPedido) =>
  construirAccionesPedido(p, quien, { onNoEntregado: vi.fn() }).some(a => a.id === 'no_entregado')

describe('construirAccionesPedido — no se pudo entregar', () => {
  it.each([{ isAdmin: true }, { isEncargado: true }])('la oficina la ve en una boleta en camino (%o)', quien => {
    expect(ofrecida(pedido('asignado'), quien)).toBe(true)
  })

  it.each(['pendiente', 'en_preparacion', 'entregado', 'cancelado'])('no en una boleta «%s»', estado => {
    expect(ofrecida(pedido(estado), { isAdmin: true })).toBe(false)
  })

  it('ni la preventista, ni el chofer (él lo marca en su ruta), ni en un vale blanco', () => {
    expect(ofrecida(pedido('asignado'), { isPreventista: true })).toBe(false)
    expect(ofrecida(pedido('asignado'), { isTransportista: true, currentUserId: 'chofer' })).toBe(false)
    expect(ofrecida(pedido('asignado', { tipo_factura: 'VB' }), { isAdmin: true })).toBe(false)
  })

  it('llama al handler con la boleta', () => {
    const onNoEntregado = vi.fn()
    const boleta = pedido('asignado')
    construirAccionesPedido(boleta, { isAdmin: true }, { onNoEntregado })
      .find(a => a.id === 'no_entregado')?.onClick()
    expect(onNoEntregado).toHaveBeenCalledWith(boleta)
  })
})
