/** El aviso de cajas sin cerrar tolera una base de antes de la migración: sin la función, no hay aviso. */
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, renderHook, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../supabase/base', () => ({ supabase: { rpc } }))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1 }) }))

import { useCajasSinCerrarQuery } from './useCajasSinCerrarQuery'
import AvisoCajasSinCerrar from '../../components/rendiciones/AvisoCajasSinCerrar'

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>
}

beforeEach(() => { rpc.mockReset() })

describe('useCajasSinCerrarQuery y su aviso', () => {
  it('sin la función en la base no es un error: no hay nada que avisar', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } })
    const { result } = renderHook(() => useCajasSinCerrarQuery(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.data).toBeNull()
  })

  it('con cajas sin cerrar, lo dice', async () => {
    rpc.mockResolvedValue({
      data: [{ sucursal: 'Tucumán', cierra_desde: '2027-01-04', cantidad: 2, mas_vieja: '2027-01-05', ultima_cerrada: '2027-01-04' }],
      error: null,
    })
    render(<AvisoCajasSinCerrar />, { wrapper })
    expect(await screen.findByRole('status'))
      .toHaveTextContent('Tucumán: 2 cajas sin cerrar desde el 05/01/2027 · última cerrada: 04/01/2027')
    expect(rpc).toHaveBeenCalledWith('cajas_sin_cerrar')
  })

  it('si no se pudo contar, no avisa', async () => {
    rpc.mockResolvedValue({ data: null, error: { code: '42501', message: 'permission denied' } })
    const { container } = render(<AvisoCajasSinCerrar />, { wrapper })
    await waitFor(() => expect(rpc).toHaveBeenCalled())
    expect(container).toBeEmptyDOMElement()
  })
})
