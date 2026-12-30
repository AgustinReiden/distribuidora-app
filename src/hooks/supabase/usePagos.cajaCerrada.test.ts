/** #1853: el rechazo por caja cerrada no dice «la caja de la sucursal», que no es la que está cerrada, en ningún cobro. */
import { describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'

vi.mock('./base', () => ({ supabase: { from: vi.fn(), rpc: vi.fn() }, notifyError: vi.fn() }))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1 }) }))

import { usePagos } from './usePagos'
import { notifyError, supabase } from './base'

const RECHAZO = 'La caja de la sucursal esta cerrada hasta el 28/12/2026 para quien cobró (su rendicion esta controlada). '
  + 'No se puede registrar/editar un pago con fecha 27/12/2026. Reabri la rendicion de ese dia para hacer cambios.'

type Pagos = ReturnType<typeof usePagos>
const COBROS: Array<[string, (p: Pagos) => Promise<unknown>]> = [
  ['pago a cuenta desde la ficha', p => p.registrarPagoFIFO({ clienteId: 'c1', monto: 100, formaPago: 'efectivo', fecha: '2026-12-27' })],
  ['pago combinado desde la ficha', p => p.registrarPagoCombinadoFIFO({
    clienteId: 'c1', fecha: '2026-12-27', metodos: [{ formaPago: 'efectivo', monto: 60 }, { formaPago: 'transferencia', monto: 40 }],
  } as never)],
  ['corregir la forma de un pago', p => p.actualizarFormaPagoDePago('10', 'transferencia')],
]

describe('usePagos · caja cerrada', () => {
  it.each(COBROS)('%s', async (_que, cobrar) => {
    const respuesta = { data: null, error: { message: RECHAZO, code: '42501' } }
    vi.mocked(supabase.rpc).mockReturnValue(Object.assign(Promise.resolve(respuesta), { abortSignal: () => Promise.resolve(respuesta) }) as never)
    const { result } = renderHook(() => usePagos())
    await act(async () => { await cobrar(result.current).catch(() => {}) })
    const aviso = vi.mocked(notifyError).mock.lastCall?.[0]
    expect(aviso).toMatch(/caja .*está cerrada hasta el 28\/12\/2026/)
    expect(aviso).not.toMatch(/de la sucursal/)
  })
})
