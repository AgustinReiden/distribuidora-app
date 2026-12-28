/** Qué rutas pide el aviso de las que quedaron abiertas, y cuándo se entera de que algo cambió. */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'

const { filtros, respuesta } = vi.hoisted(() => ({
  filtros: [] as unknown[][],
  respuesta: { data: [] as unknown[], error: null as { message: string; code: string } | null },
}))

vi.mock('../supabase/base', () => {
  const consulta: Record<string, unknown> = {
    then: (ok: (v: unknown) => unknown) => Promise.resolve({ ...respuesta }).then(ok),
  }
  for (const m of ['select', 'eq', 'lt']) {
    consulta[m] = (...args: unknown[]) => { if (m !== 'select') filtros.push([m, ...args]); return consulta }
  }
  return { supabase: { from: (tabla: string) => { filtros.push(['from', tabla]); return consulta } } }
})
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 3 }) }))

import { useReleerRutasAbiertas, useRutasAbiertasQuery } from './useRutasAbiertasQuery'

const ruta = (pedidoId: number) => ({
  id: 7, fecha: '2026-12-15', transportista: { nombre: 'Chofer Uno' },
  recorrido_pedidos: [{ orden_entrega: 1, estado_entrega: 'pendiente', pedido: { id: pedidoId, estado: 'asignado' } }],
})

/** La misma configuración que la app: sin refetch al volver a la ventana. */
function montar(enabled = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000, refetchOnWindowFocus: false } },
  })
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return {
    client,
    ...renderHook(() => ({ query: useRutasAbiertasQuery(enabled), releer: useReleerRutasAbiertas() }), { wrapper }),
  }
}

beforeEach(() => {
  filtros.length = 0
  respuesta.data = [ruta(42)]
  respuesta.error = null
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-16T13:00:00Z') })
})
afterEach(() => {
  focusManager.setFocused(undefined)
  vi.useRealTimers()
})

describe('useRutasAbiertasQuery', () => {
  it.each([
    ['a las 22:30 la de hoy todavía no cuenta', '2026-12-17T01:30:00Z', '2026-12-16'],
    ['pasada la medianoche, sí', '2026-12-17T03:05:00Z', '2026-12-17'],
  ])('las que siguen en curso, de la sucursal activa y anteriores al día argentino: %s', async (_caso, ahora, dia) => {
    vi.setSystemTime(new Date(ahora))
    const { result } = montar()

    await waitFor(() => expect(result.current.query.isSuccess).toBe(true))
    expect(filtros).toEqual([
      ['from', 'recorridos'], ['eq', 'sucursal_id', 3], ['eq', 'estado', 'en_curso'], ['lt', 'fecha', dia],
    ])
  })

  it('sin permiso no pregunta nada', () => {
    montar(false)
    expect(filtros).toEqual([])
  })

  it('al volver a la pestaña se vuelve a leer, aunque se haya leído recién', async () => {
    const { result } = montar()
    await waitFor(() => expect(result.current.query.data).toHaveLength(1))

    respuesta.data = []
    act(() => { focusManager.setFocused(false) })
    act(() => { focusManager.setFocused(true) })

    await waitFor(() => expect(result.current.query.data).toEqual([]))
  })

  it('releer también vence los trabados: una boleta que salió de su ruta no puede quedar contada ahí', async () => {
    const { result, client } = montar()
    await waitFor(() => expect(result.current.query.data).toHaveLength(1))
    client.setQueryData(['pedidos', 3, 'trabados'], [])

    await act(async () => { await result.current.releer() })

    expect(client.getQueryState(['pedidos', 3, 'trabados'])?.isInvalidated).toBe(true)
  })

  it('releer da lo que hay ahora y deja el aviso al día; si falla, lo dice y no toca el aviso', async () => {
    const { result } = montar()
    await waitFor(() => expect(result.current.query.data).toHaveLength(1))

    respuesta.data = [ruta(43)]
    await act(async () => { expect((await result.current.releer())[0].boletas[0].pedido.id).toBe(43) })
    await waitFor(() => expect(result.current.query.data?.[0].boletas[0].pedido.id).toBe(43))

    respuesta.error = { message: 'TypeError: Failed to fetch', code: '' }
    await act(async () => { await expect(result.current.releer()).rejects.toThrow(/^Sin conexión/) })
    expect(result.current.query.data?.[0].boletas[0].pedido.id).toBe(43)
  })
})
