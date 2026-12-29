import { describe, it, expect } from 'vitest'
import { diaMes, rutasQueQuedaronAbiertas, sinLasDeRutasAbiertas, type FilaRutaEnCurso } from './rutaAbierta'
import type { PedidoDB } from '../types'

const HOY = '2026-12-16'

const boleta = (id: number, estado: string, cliente: string | null = `Cliente ${id}`) =>
  ({ id, estado, cliente: cliente ? { nombre_fantasia: cliente } : null }) as unknown as PedidoDB

const parada = (orden: number, estado_entrega: string, pedido: PedidoDB | null) =>
  ({ orden_entrega: orden, estado_entrega, pedido })

const ruta = (id: number, fecha: string, paradas: FilaRutaEnCurso['recorrido_pedidos'], chofer = 'Chofer Uno') =>
  ({ id, fecha, transportista: { nombre: chofer }, recorrido_pedidos: paradas })

describe('rutasQueQuedaronAbiertas', () => {
  it('nombra sólo las boletas que siguen en camino, en el orden de la ruta', () => {
    const [abierta] = rutasQueQuedaronAbiertas([ruta(1, '2026-12-15', [
      parada(3, 'pendiente', boleta(30, 'asignado')),
      parada(1, 'pendiente', boleta(10, 'asignado')),
      parada(2, 'entregado', boleta(20, 'entregado')),
      parada(4, 'no_entregado', boleta(40, 'pendiente')),
    ])], HOY)

    expect(abierta.boletas.map(b => b.cliente)).toEqual(['Cliente 10', 'Cliente 30'])
    expect(abierta).toMatchObject({ id: '1', fecha: '2026-12-15', chofer: 'Chofer Uno' })
  })

  it('una parada «reasignado» no la deja abierta; una «no entregado» que volvió a quedar en camino, sí', () => {
    const rutas = rutasQueQuedaronAbiertas([
      ruta(1, '2026-12-15', [parada(1, 'reasignado', boleta(10, 'asignado'))]),
      ruta(2, '2026-12-15', [parada(1, 'no_entregado', boleta(20, 'asignado'))]),
    ], HOY)

    expect(rutas.map(r => r.id)).toEqual(['2'])
  })

  it('la de hoy todavía no quedó abierta', () => {
    expect(rutasQueQuedaronAbiertas([
      ruta(1, HOY, [parada(1, 'pendiente', boleta(10, 'asignado'))]),
    ], HOY)).toEqual([])
  })

  it('la más vieja va primero', () => {
    const rutas = rutasQueQuedaronAbiertas([
      ruta(1, '2026-12-15', [parada(1, 'pendiente', boleta(10, 'asignado'))]),
      ruta(2, '2026-12-11', [parada(1, 'pendiente', boleta(20, 'asignado'))]),
    ], HOY)

    expect(rutas.map(r => r.id)).toEqual(['2', '1'])
  })

  it('sin chofer o sin nombre de cliente, igual se puede nombrar', () => {
    const [abierta] = rutasQueQuedaronAbiertas([{
      id: 1, fecha: '2026-12-15', transportista: null,
      recorrido_pedidos: [parada(1, 'pendiente', boleta(10, 'asignado', null)), parada(2, 'pendiente', null)],
    }], HOY)

    expect(abierta.chofer).toBe('Sin chofer')
    expect(abierta.boletas.map(b => b.cliente)).toEqual(['Pedido #10'])
  })

  it('diaMes', () => {
    expect(diaMes('2026-12-05')).toBe('05/12')
  })
})

describe('sinLasDeRutasAbiertas', () => {
  // La consulta de trabados da el id como texto y la de las rutas como número.
  it('saca las que nombra alguna ruta, venga el id como venga', () => {
    const rutas = rutasQueQuedaronAbiertas([
      ruta(1, '2026-12-15', [parada(1, 'pendiente', boleta(10, 'asignado'))]),
      ruta(2, '2026-12-11', [parada(1, 'pendiente', boleta(20, 'asignado'))]),
    ], HOY)

    expect(sinLasDeRutasAbiertas([{ id: '10' }, { id: '20' }, { id: '30' }], rutas)).toEqual([{ id: '30' }])
  })
})
