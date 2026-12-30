/** Qué informa el teléfono a la oficina, y cuándo. */
import { describe, it, expect } from 'vitest'
import { colasParaInformar, tocaInformar } from './colaDelTelefono'
import type { PendingOperation } from '../lib/offlineDb'

const op = (p: Record<string, unknown>) => ({ id: 1, type: 'CREATE_PEDIDO', status: 'pending', retryCount: 0, maxRetries: 5, payload: { clienteId: 7, clienteNombre: 'Kiosco Luna', total: 12000, notas: 'timbre roto', items: [{ productoId: 1, nombre: 'Yerba', cantidad: 10 }] }, hash: 'x', userId: 'juan', sucursalId: 1, createdAt: new Date('2026-12-29T13:15:00Z'), updatedAt: new Date(), ...p }) as PendingOperation
const AHORA = new Date('2026-12-29T17:30:00Z')

describe('lo que el teléfono informa', () => {
  it('N1 · un rechazado con su motivo y uno que espera, del más viejo al más nuevo', () => {
    const rechazado = op({ status: 'failed', retryCount: 5, lastError: 'El cliente está inactivo.', createdAt: new Date('2026-12-29T14:00:00Z'), payload: { clienteNombre: 'Kiosco Sol', total: 8000, items: [{ productoId: 2, nombre: 'Azúcar', cantidad: 4 }, { productoId: 2, nombre: 'Azúcar', cantidad: 1, esBonificacion: true }, { productoId: 9, cantidad: 3 }] } })
    expect(colasParaInformar([rechazado, op({ lastError: 'Failed to fetch' })], 'juan')).toEqual([{ sucursal_id: 1, pedidos: [
      { cliente: 'Kiosco Luna', total: 12000, creado: '2026-12-29T13:15:00.000Z', rechazado: false, motivo: null, productos: [{ nombre: 'Yerba', cantidad: 10, regalo: false }] },
      { cliente: 'Kiosco Sol', total: 8000, creado: '2026-12-29T14:00:00.000Z', rechazado: true, motivo: 'El cliente está inactivo.', productos: [{ nombre: 'Azúcar', cantidad: 4, regalo: false }, { nombre: 'Azúcar', cantidad: 1, regalo: true }, { nombre: 'Producto #9', cantidad: 3, regalo: false }] },
    ] }])
  })
  it('N2 · los de otra sucursal van aparte; los ya mandados, lo que no es un pedido nuevo y los de otra persona no van', () => {
    const colas = colasParaInformar([op({}), op({ sucursalId: 2 }), op({ status: 'completed' }), op({ type: 'UPDATE_CLIENTE' }), op({ userId: 'otro' })], 'juan')
    expect(colas.map(c => [c.sucursal_id, c.pedidos.length])).toEqual([[1, 1], [2, 1]])
  })
  it('N3 · viajan el cliente, el importe, el motivo y los productos con su cantidad, y nada más; un vale blanco va sin importe', () => {
    const [{ pedidos: [normal, vale] }] = colasParaInformar([op({}), op({ payload: { clienteNombre: 'Kiosco Sol', total: 0, tipoFactura: 'VB' }, createdAt: new Date('2026-12-29T14:00:00Z') })], 'juan')
    expect(Object.keys(normal).sort()).toEqual(['cliente', 'creado', 'motivo', 'productos', 'rechazado', 'total'])
    expect(Object.keys(normal.productos[0]).sort()).toEqual(['cantidad', 'nombre', 'regalo'])
    expect(vale.total).toBeNull()
  })
  it('N4 · un teléfono sin nada trabado no llama al servidor', () => {
    expect(tocaInformar(null, [], AHORA)).toBe(false)
    expect(tocaInformar({ colas: [], informadoAt: new Date(0) }, [], AHORA)).toBe(false)
  })
  it('N5 · informa apenas cambia (también cuando queda en cero), y si no cambia, cada media hora', () => {
    const pedido = { cliente: 'Kiosco Sol', total: 8000, creado: '2026-12-29T13:15:00.000Z', rechazado: true, motivo: 'El cliente está inactivo.', productos: [{ nombre: 'Yerba', cantidad: 10, regalo: false }] }
    const colas = [{ sucursal_id: 1, pedidos: [pedido] }]
    const hace = (min: number) => ({ colas, informadoAt: new Date(AHORA.getTime() - min * 60_000) })
    expect(tocaInformar(null, colas, AHORA)).toBe(true)
    expect(tocaInformar(hace(1), [{ sucursal_id: 1, pedidos: [pedido, pedido] }], AHORA)).toBe(true)
    expect(tocaInformar(hace(1), [{ sucursal_id: 1, pedidos: [{ ...pedido, motivo: 'Falta stock.' }] }], AHORA)).toBe(true)
    expect(tocaInformar(hace(1), [], AHORA)).toBe(true)
    expect(tocaInformar(hace(29), colas, AHORA)).toBe(false)
    expect(tocaInformar(hace(30), colas, AHORA)).toBe(true)
  })
})
