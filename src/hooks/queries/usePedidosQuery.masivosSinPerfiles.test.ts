/**
 * 04-2 (auditoría del 22/12/2026): la lista de «Entrega y Pago Masivos» trae el id del chofer de
 * cada boleta y no le pide nada a `perfiles`. El nombre lo pone la ventana con los choferes que ya
 * tiene: con una consulta más, su fallo dejaría sin lista de lo que hay que cobrar (H2 de C7).
 */
import { describe, it, expect, vi, afterEach } from 'vitest'

const FILAS = [
  { id: 1, canal: 'app', estado: 'asignado', estado_pago: 'pendiente', transportista_id: 'c-carlos', cliente: null },
  { id: 2, canal: 'app', estado: 'pendiente', estado_pago: 'pendiente', transportista_id: null, cliente: null },
]

afterEach(() => {
  vi.doUnmock('../supabase/base')
  vi.doUnmock('../../contexts/SucursalContext')
})

describe('fetchPedidosParaEntregaYPago', () => {
  it('con la consulta de perfiles caída trae igual las boletas, con el id de su chofer', async () => {
    const selects: string[] = []
    const pedidos: Record<string, unknown> = {}
    for (const metodo of ['eq', 'neq', 'or', 'order']) pedidos[metodo] = () => pedidos
    pedidos.select = (columnas: string) => { selects.push(columnas); return pedidos }
    pedidos.range = (desde: number, hasta: number) =>
      Promise.resolve({ data: FILAS.slice(desde, hasta + 1), error: null })
    const caida = { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } }
    const otra: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve(caida).then(ok) }
    for (const metodo of ['select', 'eq', 'in', 'order']) otra[metodo] = () => otra
    const from = vi.fn((tabla: string) => (tabla === 'pedidos' ? pedidos : otra))

    vi.resetModules()
    vi.doMock('../supabase/base', () => ({ supabase: { from } }))
    vi.doMock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1 }) }))
    const { fetchPedidosParaEntregaYPago } = await import('./usePedidosQuery')
    const resultado = await fetchPedidosParaEntregaYPago(1)

    expect(resultado.map(p => p.transportista_id)).toEqual(['c-carlos', null])
    expect(new Set(from.mock.calls.map(([tabla]) => tabla))).toEqual(new Set(['pedidos']))
    // Tampoco como embed: rompería la consulta entera.
    expect(selects.join(' ')).not.toMatch(/perfiles|transportista:/)
  })
})
