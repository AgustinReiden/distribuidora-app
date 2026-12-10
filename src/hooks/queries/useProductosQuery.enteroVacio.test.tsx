/**
 * Un entero vacío de la ficha no viaja como `""` (Sentry TYPESCRIPT-REACT-12).
 *
 * El 30/11 un alta de producto murió con «invalid input syntax for type integer: ""»: un campo
 * entero llegó como texto vacío, el `?? null` lo dejó pasar (un `""` no es null) y PostgREST se lo
 * dio a la base. Vacío es null; en el alta, el stock vacío es 0 y el mínimo vacío es 10, como el
 * campo y el default de siempre.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ProductoFormInput } from '../../types'

const insert = vi.fn()
const update = vi.fn()

vi.mock('../supabase/base', () => ({
  supabase: {
    from: () => ({
      select: () => ({
        ilike: () => ({ limit: () => Promise.resolve({ data: [], error: null }) }),
      }),
      insert: (...args: unknown[]) => {
        insert(...args)
        return { select: () => ({ single: () => Promise.resolve({ data: { id: 1 }, error: null }) }) }
      },
      update: (...args: unknown[]) => {
        update(...args)
        return { eq: () => ({ select: () => ({ maybeSingle: () => Promise.resolve({ data: { id: 1 }, error: null }) }) }) }
      },
    }),
    rpc: () => Promise.resolve({ data: [], error: null }),
  },
}))

vi.mock('../../contexts/SucursalContext', () => ({
  useSucursal: () => ({ currentSucursalId: 1 }),
}))

import { useCrearProductoMutation, useActualizarProductoMutation } from './useProductosQuery'

function wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>
}

const vacios = {
  stock: '',
  stock_minimo: '',
  cantidad_minima_venta: '',
  venta_de_a: ' ',
  compra_unidades_factura: '',
  compra_unidades_stock: '',
  unidades_por_bulto: '',
} as unknown as Partial<ProductoFormInput>

describe('un entero vacío de la ficha', () => {
  beforeEach(() => vi.clearAllMocks())

  it('en el alta se guarda vacío, el stock en 0 y el mínimo de stock en 10', async () => {
    const { result } = renderHook(() => useCrearProductoMutation(), { wrapper })

    await result.current.mutateAsync({ nombre: 'MANI', precio: 100, ...vacios } as ProductoFormInput)

    const fila = insert.mock.calls[0][0][0]
    expect(fila).toMatchObject({
      stock: 0,
      stock_minimo: 10,
      cantidad_minima_venta: null,
      venta_de_a: null,
      compra_unidades_factura: null,
      compra_unidades_stock: null,
      unidades_por_bulto: null,
    })
    expect(Object.values(fila)).not.toContain('')
  })

  it('en la edición se guarda vacío', async () => {
    const { stock: _stock, ...sinStock } = vacios as Record<string, unknown>
    const { result } = renderHook(() => useActualizarProductoMutation(), { wrapper })

    await result.current.mutateAsync({ id: '7', data: sinStock as Partial<ProductoFormInput> })

    expect(update.mock.calls[0][0]).toEqual({
      stock_minimo: null,
      cantidad_minima_venta: null,
      venta_de_a: null,
      compra_unidades_factura: null,
      compra_unidades_stock: null,
      unidades_por_bulto: null,
    })
  })

  it('un número viaja como vino, también el 0', async () => {
    const { result } = renderHook(() => useCrearProductoMutation(), { wrapper })

    await result.current.mutateAsync({ nombre: 'MANI', precio: 100, stock: 0, stock_minimo: 0, unidades_por_bulto: 12 })

    expect(insert.mock.calls[0][0][0]).toMatchObject({ stock: 0, stock_minimo: 0, unidades_por_bulto: 12 })
  })
})
