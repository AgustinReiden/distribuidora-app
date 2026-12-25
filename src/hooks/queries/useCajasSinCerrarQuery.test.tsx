/**
 * El aviso de cajas sin cerrar tolera una base de antes de la migración: sin la función, no hay aviso. Y no
 * hace contar al server en una sucursal que todavía no cierra.
 */
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, renderHook, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }))
vi.mock('../supabase/base', () => ({
  // La política comercial lee su fila además de la RPC de lo reservado.
  supabase: { rpc, from: () => ({ select: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) },
}))
// Sin el caché del teléfono: la política de un test no pasa al siguiente.
vi.mock('../../lib/offlineDb', () => ({ cacheData: () => Promise.resolve(), getCachedData: () => Promise.resolve(null) }))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1 }) }))

import { useCajasSinCerrarQuery } from './useCajasSinCerrarQuery'
import AvisoCajasSinCerrar from '../../components/rendiciones/AvisoCajasSinCerrar'

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>
}

/** Desde qué día cierra la sucursal, y lo que contesta la cuenta. */
function responde(cierra: string | null, cuenta: unknown) {
  rpc.mockImplementation((nombre: string) => Promise.resolve(
    nombre === 'politica_comercial_reservada' ? { data: [{ cierra_cajas_desde: cierra }], error: null } : cuenta))
}
const DOS = {
  data: [{ sucursal: 'Tucumán', cierra_desde: '2027-01-04', cantidad: 2, mas_vieja: '2027-01-05', ultima_cerrada: '2027-01-04' }],
  error: null,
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
    responde('2027-01-04', DOS)
    render(<AvisoCajasSinCerrar />, { wrapper })
    expect(await screen.findByRole('status'))
      .toHaveTextContent('Tucumán: 2 cajas sin cerrar desde el 05/01/2027 · última cerrada: 04/01/2027')
    expect(rpc).toHaveBeenCalledWith('cajas_sin_cerrar')
  })

  it('si no se pudo contar, no avisa', async () => {
    responde('2027-01-04', { data: null, error: { code: '42501', message: 'permission denied' } })
    const { container } = render(<AvisoCajasSinCerrar />, { wrapper })
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('cajas_sin_cerrar'))
    expect(container).toBeEmptyDOMElement()
  })

  it('una sucursal que todavía no cierra no hace contar al server', async () => {
    responde(null, DOS)
    const { container } = render(<AvisoCajasSinCerrar />, { wrapper })
    await waitFor(() => expect(rpc).toHaveBeenCalledWith('politica_comercial_reservada'))
    await new Promise(listo => setTimeout(listo, 50))
    expect(rpc).not.toHaveBeenCalledWith('cajas_sin_cerrar')
    expect(container).toBeEmptyDOMElement()
  })
})
