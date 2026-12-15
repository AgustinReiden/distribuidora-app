import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'

vi.mock('../lib/supabase', () => ({
  supabase: { channel: vi.fn(), removeChannel: vi.fn(), from: vi.fn(), rpc: vi.fn() },
  setSucursalHeader: vi.fn(),
}))
vi.mock('./supabase/base', () => ({
  supabase: { channel: vi.fn(), removeChannel: vi.fn(), from: vi.fn(), rpc: vi.fn() },
}))

const onEvent: Record<string, (payload: unknown) => void> = {}
vi.mock('./useRealtimeSubscription', () => ({
  useRealtimeSubscription: ({ table, onEvent: cb }: { table: string; onEvent: (p: unknown) => void }) => {
    onEvent[table] = cb
    return { status: 'SUBSCRIBED' as const, unsubscribe: vi.fn() }
  },
}))
vi.mock('../contexts/SucursalContext', () => ({
  useSucursal: () => ({ currentSucursalId: 1 }),
}))

import { useRealtimeInvalidation } from './useRealtimeInvalidation'
import { pedidosKeys } from './queries/usePedidosQuery'
import { seguirLecturas, _reiniciarEcoRealtime } from '../lib/ecoRealtimePedidos'

/**
 * El eco de la mutación propia (ver `ecoRealtimePedidos.ts`): cada entrega,
 * cobro o edición recargaba la lista dos veces, una por la mutación y otra por
 * el evento de realtime de esa misma fila. Lo que se fija acá: la consulta que
 * ya leyó después del commit del evento no se vuelve a pedir, y todo lo demás
 * se recarga como antes.
 *
 * El reloj del server va 10 s adelantado al del teléfono, y los eventos llegan
 * 50 ms después del commit.
 */
const SERVER_ADELANTE = 10_000
const LATENCIA = 50

describe('useRealtimeInvalidation: lo ya leído después del commit', () => {
  let qc: QueryClient
  let dejar: () => void
  let lecturasPagina: number
  let lecturasStats: number
  let fallarPagina = false

  const iso = (ms: number) => new Date(ms).toISOString()
  const horaServer = () => Date.now() + SERVER_ADELANTE

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'))
    _reiniciarEcoRealtime()
    qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    dejar = seguirLecturas(qc.getQueryCache())
    lecturasPagina = 0
    lecturasStats = 0
    fallarPagina = false
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={qc}>{children}</QueryClientProvider>
    )
    renderHook(() => {
      useRealtimeInvalidation({ debounceMs: 300 })
      useQuery({
        queryKey: [...pedidosKeys.all(1), 'paginated'],
        queryFn: async () => {
          ++lecturasPagina
          if (fallarPagina) throw new Error('sin señal')
          return lecturasPagina
        },
      })
      useQuery({ queryKey: [...pedidosKeys.all(1), 'stats'], queryFn: async () => ++lecturasStats })
    }, { wrapper })
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect([lecturasPagina, lecturasStats]).toEqual([1, 1])
  })

  afterEach(() => {
    dejar()
    vi.useRealTimers()
  })

  /** Un commit en el server, ahora. */
  async function commit(): Promise<number> {
    const ms = horaServer()
    await act(async () => { await vi.advanceTimersByTimeAsync(1) })
    return ms
  }

  /** El evento de ese commit llega LATENCIA ms después; el debounce vence a los 300. */
  async function evento(commitMs: number | null) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(LATENCIA)
      onEvent.pedidos?.({ eventType: 'UPDATE', new: { id: 7 }, ...(commitMs === null ? {} : { commit_timestamp: iso(commitMs) }) })
      await vi.advanceTimersByTimeAsync(300)
    })
  }

  /** Lo que hace la mutación propia al volver del server: recarga la página. */
  async function mutacionRecargaPagina() {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100) // vuelve la respuesta de la RPC
      await qc.invalidateQueries({ queryKey: [...pedidosKeys.all(1), 'paginated'] })
    })
  }

  it('el eco no recarga la consulta que la mutación ya recargó; la otra sí', async () => {
    // Una primera ronda para que haya una cota del desfase de los relojes.
    await evento(await commit())
    expect([lecturasPagina, lecturasStats]).toEqual([2, 2])

    const c = await commit()
    await mutacionRecargaPagina()
    expect([lecturasPagina, lecturasStats]).toEqual([3, 2])

    await evento(c)

    expect([lecturasPagina, lecturasStats]).toEqual([3, 3])
  })

  // Lo que encontró la revisión: el alta y después el cobro del alta, que va
  // por su cuenta y no recarga. La lectura del alta salió antes del cobro.
  it('el cobro que viene después de la mutación recarga', async () => {
    await evento(await commit())
    const alta = await commit()
    await mutacionRecargaPagina()
    await evento(alta)
    expect(lecturasPagina).toBe(4 - 1) // la página no se pidió por el eco

    const cobro = await commit()
    await evento(cobro)

    expect(lecturasPagina).toBe(4)
  })

  it('el primer evento, sin cota todavía, recarga todo', async () => {
    const c = await commit()
    await mutacionRecargaPagina()
    await evento(c)
    expect([lecturasPagina, lecturasStats]).toEqual([3, 2])
  })

  it('un evento sin commit_timestamp recarga todo', async () => {
    await evento(await commit())
    await mutacionRecargaPagina()
    await evento(null)
    expect([lecturasPagina, lecturasStats]).toEqual([4, 3])
  })

  it('si la lectura de la mutación falló, el eco recarga', async () => {
    await evento(await commit())
    const c = await commit()
    fallarPagina = true
    await mutacionRecargaPagina()
    fallarPagina = false
    expect(lecturasPagina).toBe(3)

    await evento(c)

    expect(lecturasPagina).toBe(4)
  })
})
