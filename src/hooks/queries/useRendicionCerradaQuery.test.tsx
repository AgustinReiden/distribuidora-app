/** Las dos consultas de «¿la caja está cerrada?» sólo dicen que sí cuando el server contesta `true`. */
import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { respuesta } = vi.hoisted(() => ({ respuesta: { data: null as unknown } }))

vi.mock('../supabase/base', () => ({ supabase: { rpc: () => Promise.resolve({ data: respuesta.data, error: null }) } }))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 3 }) }))

import { useControlRendicionCerradoQuery, useRendicionCerradaQuery } from './useRendicionCerradaQuery'

function montar() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return renderHook(() => ({
    cerrada: useRendicionCerradaQuery('2026-12-15'),
    control: useControlRendicionCerradoQuery('chofer-1', '2026-12-15'),
  }), { wrapper })
}

describe('la caja cerrada', () => {
  it.each([
    [true, true],
    [false, false],
    [null, false],
    [{ success: true }, false],
  ])('con %j contesta %s', async (data, cerrada) => {
    respuesta.data = data
    const { result } = montar()
    await waitFor(() => expect(result.current.cerrada.isSuccess && result.current.control.isSuccess).toBe(true))
    expect(result.current.cerrada.data).toBe(cerrada)
    expect(result.current.control.data).toBe(cerrada)
  })
})
