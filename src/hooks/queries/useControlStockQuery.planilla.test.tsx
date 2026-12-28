/**
 * El contrato con la base del control de stock: de dónde salen los números de la planilla y qué se
 * manda al aplicar. La base rechaza un renglón sin `tiene_que_haber` y sin `p_camiones_salieron`
 * supone que los camiones ya salieron.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../supabase/base', () => ({ supabase: { rpc } }))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 3 }) }))

import { leerPlanillaControlStock, useAplicarControlStockMutation } from './useControlStockQuery'

beforeEach(() => rpc.mockReset())

describe('leerPlanillaControlStock', () => {
  it('va al servidor cada vez: nada de caché', async () => {
    const planilla = { sucursal_id: 3, sucursal: 'Central', leida_at: '2026-12-22T13:05:00Z', productos: [] }
    rpc.mockResolvedValue({ data: planilla, error: null })
    expect(await leerPlanillaControlStock()).toEqual(planilla)
    await leerPlanillaControlStock()
    expect(rpc.mock.calls).toEqual([['planilla_control_stock'], ['planilla_control_stock']])
  })

  it('sin señal falla con un motivo que se entiende', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'TypeError: Failed to fetch', details: '', hint: '', code: '' } })
    await expect(leerPlanillaControlStock()).rejects.toThrow(/^Sin conexión/)
  })

  it('un rechazo del servidor llega con su mensaje', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'No autorizado', code: '42501' } })
    await expect(leerPlanillaControlStock()).rejects.toThrow('No autorizado')
  })
})

describe('useAplicarControlStockMutation', () => {
  it.each([true, false])('manda lo que tenía que haber y si los camiones habían salido (%s)', async (camionesSalieron) => {
    rpc.mockResolvedValue({ data: {}, error: null })
    const qc = new QueryClient()
    const { result } = renderHook(() => useAplicarControlStockMutation(), {
      wrapper: ({ children }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>,
    })
    const ajustes = [{ producto_id: '1', stock_real: 97, stock_planilla: 60, tiene_que_haber: 100 }]
    await result.current.mutateAsync({ planillaId: 'P-1', ajustes, camionesSalieron })
    expect(rpc).toHaveBeenCalledWith('aplicar_control_stock', {
      p_ajustes: ajustes, p_observaciones: null, p_planilla_id: 'P-1', p_camiones_salieron: camionesSalieron,
    })
  })
})
