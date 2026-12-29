/**
 * Lo guardado en el teléfono es de cada sucursal: al cambiar de una a otra, hasta que contesta el server
 * no se usa lo de la anterior. Con lo de Tucumán, «Armar ruta» proponía mal en Taco Pozo, y al revés.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

const m = vi.hoisted(() => ({
  sucursal: 1,
  guardado: {} as Record<number, Record<string, unknown> | null>,
}))
vi.mock('../supabase/base', () => ({
  // Sin señal: el server no contesta y manda lo guardado.
  supabase: {
    rpc: () => new Promise(() => {}),
    from: () => ({ select: () => ({ maybeSingle: () => new Promise(() => {}) }) }),
  },
}))
vi.mock('../../lib/offlineDb', () => ({
  cacheData: vi.fn(() => Promise.resolve()),
  getCachedData: vi.fn((_clave: string, sucursal: number) => Promise.resolve(m.guardado[sucursal] ?? null)),
}))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: m.sucursal }) }))

import { POLITICAS_POR_DEFECTO, usePoliticasComercialesQuery } from './usePoliticasComercialesQuery'

function montar() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={cliente}>{children}</QueryClientProvider>
  return renderHook(() => usePoliticasComercialesQuery().politicas.montoMinimoPedido, { wrapper })
}

describe('usePoliticasComercialesQuery — al cambiar de sucursal', () => {
  beforeEach(() => { m.sucursal = 1; m.guardado = { 1: { montoMinimoPedido: 5000 }, 2: { montoMinimoPedido: 900 } } })

  it('pasa a lo guardado de la nueva, sin mostrar nunca lo de la anterior', async () => {
    const { result, rerender } = montar()
    await waitFor(() => expect(result.current).toBe(5000))
    m.sucursal = 2
    rerender()
    expect(result.current).toBe(POLITICAS_POR_DEFECTO.montoMinimoPedido)
    await waitFor(() => expect(result.current).toBe(900))
  })

  it('si de la nueva no hay nada guardado, no se queda con lo de la anterior', async () => {
    m.guardado = { 1: { montoMinimoPedido: 5000 } }
    const { result, rerender } = montar()
    await waitFor(() => expect(result.current).toBe(5000))
    m.sucursal = 2
    rerender()
    await act(async () => { await new Promise(r => setTimeout(r, 50)) })
    expect(result.current).toBe(POLITICAS_POR_DEFECTO.montoMinimoPedido)
  })
})
