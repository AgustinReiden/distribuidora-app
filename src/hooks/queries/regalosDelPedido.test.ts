/**
 * Los regalos y sus cambios se leen juntos: o vienen los dos, o falla la lectura entera. Con los
 * cambios nuevos y la línea vieja, guardar la edición deshacía el último cambio (30/12).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const respuestas: Record<string, { data: unknown; error: unknown } | null> = {}
const pedidos: Array<{ tabla: string; select: string; filtros: unknown[][] }> = []
vi.mock('../supabase/base', () => ({
  supabase: {
    from: (tabla: string) => {
      const p = { tabla, select: '', filtros: [] as unknown[][] }
      pedidos.push(p)
      const q = {
        select: (s: string) => { p.select = s; return q },
        eq: (...a: unknown[]) => { p.filtros.push(a); return q },
        order: (...a: unknown[]) => { p.filtros.push(['order', ...a]); return q },
        abortSignal: () => respuestas[tabla] ? Promise.resolve(respuestas[tabla]) : new Promise(() => {}),
      }
      return q
    },
  },
}))

import { traerRegalosDelPedido } from './regalosDelPedido'

beforeEach(() => {
  pedidos.length = 0
  respuestas.pedido_items = { data: [{ id: 77, producto_id: 81, cantidad: 10 }], error: null }
  respuestas.pedido_item_sustituciones = { data: [{ id: 2 }, { id: 1 }], error: null }
})

describe('traerRegalosDelPedido', () => {
  afterEach(() => { vi.useRealTimers() })

  it('con la red colgada falla a los 15 segundos, y la edición se puede seguir usando', async () => {
    vi.useFakeTimers()
    respuestas.pedido_items = null
    const lectura = expect(traerRegalosDelPedido(601)).rejects.toThrow(/Sin respuesta del servidor/)
    await vi.advanceTimersByTimeAsync(15_000)
    await lectura
  })

  it('trae las líneas de regalo de ese pedido y sus cambios, del último al primero', async () => {
    await expect(traerRegalosDelPedido('601')).resolves.toEqual({
      lineas: [{ id: 77, producto_id: 81, cantidad: 10 }],
      sustituciones: [{ id: 2 }, { id: 1 }],
    })
    const lineas = pedidos.find(p => p.tabla === 'pedido_items')
    expect(lineas?.filtros).toEqual([['pedido_id', 601], ['es_bonificacion', true], ['order', 'id']])
    // Lo que la edición necesita de la línea: la cadena, la foto y el embed del producto.
    expect(lineas?.select).toMatch(/regalo_cadena_id/)
    expect(lineas?.select).toMatch(/producto:productos\(id, nombre/)
    expect(lineas?.select).not.toMatch(/\*/)
    expect(pedidos.find(p => p.tabla === 'pedido_item_sustituciones')?.filtros)
      .toEqual([['pedido_id', 601], ['order', 'id', { ascending: false }]])
  })

  it.each(['pedido_items', 'pedido_item_sustituciones'])('si falla %s no hay medio resultado', async tabla => {
    respuestas[tabla] = { data: null, error: { message: 'boom', code: '42501' } }
    await expect(traerRegalosDelPedido(601)).rejects.toBeTruthy()
  })
})
