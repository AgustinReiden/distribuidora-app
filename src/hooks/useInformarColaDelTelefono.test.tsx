/** Cuándo el teléfono llama de verdad al servidor para informar su cola. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'

const m = vi.hoisted(() => ({ rpc: vi.fn(), sesion: 'juan', emitir: (_ops: unknown[]): void => {} }))
vi.mock('../lib/supabase', () => ({
  supabase: { rpc: m.rpc, auth: { getSession: () => Promise.resolve({ data: { session: { user: { id: m.sesion } } } }) } },
}))
vi.mock('../utils/logger', () => ({ logger: { warn: vi.fn() } }))
vi.mock('../lib/offlineDb', () => ({
  getPedidosEnElTelefono: vi.fn(),
  duenioDeLaOperacion: (op: { userId?: string }) => op.userId,
}))
vi.mock('dexie', () => ({
  liveQuery: () => ({ subscribe: ({ next }: { next: (ops: unknown[]) => void }) => { m.emitir = next; return { unsubscribe: vi.fn() } } }),
}))
import { useInformarColaDelTelefono } from './useInformarColaDelTelefono'

const op = (p: Record<string, unknown> = {}) => ({
  type: 'CREATE_PEDIDO', status: 'pending', retryCount: 0, maxRetries: 5, userId: 'juan', sucursalId: 1,
  createdAt: new Date('2026-12-29T13:15:00Z'), payload: { clienteNombre: 'Kiosco Luna', total: 12000, items: [] }, ...p,
})
const montar = (props: Partial<Parameters<typeof useInformarColaDelTelefono>[0]> = {}) =>
  renderHook(p => useInformarColaDelTelefono(p), { initialProps: { userId: 'juan', isOnline: true, ...props } })
const pasan = (segundos: number) => act(async () => { await vi.advanceTimersByTimeAsync(segundos * 1000) })
const informado = () => m.rpc.mock.calls.map(c => (c[1] as { p_colas: Array<{ sucursal_id: number; pedidos: unknown[] }> }).p_colas.map(x => [x.sucursal_id, x.pedidos.length]))

beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); m.sesion = 'juan'; m.rpc.mockReset().mockResolvedValue({ error: null }) })
afterEach(() => { vi.useRealTimers() })

describe('useInformarColaDelTelefono', () => {
  it('al volver la señal le da un minuto a la cola para mandarse sola', async () => {
    montar()
    m.emitir([op()])
    await pasan(59)
    expect(m.rpc).not.toHaveBeenCalled()
    m.emitir([])
    await pasan(10)
    expect(m.rpc).not.toHaveBeenCalled()
  })

  it('informa lo que sigue trabado, no repite lo mismo antes de media hora y avisa cuando ya no queda nada', async () => {
    montar()
    m.emitir([op(), op({ sucursalId: 2 })])
    await pasan(61)
    expect(m.rpc).toHaveBeenCalledWith('informar_cola_telefono', expect.objectContaining({ p_dispositivo: expect.stringMatching(/^[0-9a-f-]{36}$/) }))
    expect(informado()).toEqual([[[1, 1], [2, 1]]])
    await pasan(25 * 60)
    expect(m.rpc).toHaveBeenCalledTimes(1)
    await pasan(11 * 60)
    expect(m.rpc).toHaveBeenCalledTimes(2)
    m.emitir([])
    await pasan(0)
    expect(informado()[2]).toEqual([])
  })

  it('al reabrir la app se acuerda de que hay un aviso que apagar', async () => {
    const primera = montar()
    m.emitir([op()])
    await pasan(61)
    primera.unmount()
    expect(JSON.stringify({ ...localStorage })).not.toMatch(/Kiosco|12000/)
    montar()
    m.emitir([])
    await pasan(0)
    expect(informado()).toEqual([[[1, 1]], []])
  })

  it('lo que ya entró se dice en el acto, y un rechazado no espera el minuto', async () => {
    montar()
    m.emitir([op({ status: 'failed', retryCount: 5, lastError: 'El cliente está inactivo.' })])
    await pasan(6)
    expect(informado()).toEqual([[[1, 1]]])
    m.emitir([])
    await pasan(0)
    expect(informado()).toEqual([[[1, 1]], []])
  })

  it('no informa a nombre de otro si en otra pestaña cambió la sesión', async () => {
    montar()
    m.emitir([op()])
    m.sesion = 'otro'
    await pasan(61)
    expect(m.rpc).not.toHaveBeenCalled()
  })

  it('si el servidor dice que no, espera media hora; un renglón roto no tira la app', async () => {
    montar()
    m.emitir([op({ createdAt: 'x' })])
    await pasan(61)
    expect(m.rpc).not.toHaveBeenCalled()
    m.rpc.mockResolvedValue({ error: { code: '42501', message: 'Esa sucursal no es tuya' } })
    m.emitir([op()])
    await pasan(25 * 60)
    expect(m.rpc).toHaveBeenCalledTimes(1)
  })

  it('sin señal o sin sesión no llama; si falla, reintenta', async () => {
    montar({ isOnline: false })
    montar({ userId: null })
    await pasan(600)
    expect(m.rpc).not.toHaveBeenCalled()
    m.rpc.mockResolvedValueOnce({ error: { message: 'Failed to fetch' } })
    montar()
    m.emitir([op()])
    await pasan(61)
    await pasan(5 * 60 + 5)
    expect(informado()).toEqual([[[1, 1]], [[1, 1]]])
  })
})
