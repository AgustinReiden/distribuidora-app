/**
 * El tablero avisa a la oficina que la sucursal lleva cajas sin cerrar, y a nadie más. Con la vista de
 * verdad: el aviso es un prop que se puede perder en el camino.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const m = vi.hoisted(() => {
  const rpc = vi.fn((nombre: string) => Promise.resolve({
    error: null,
    data: nombre === 'cajas_sin_cerrar'
      ? [{ sucursal: 'Tucumán', cierra_desde: '2027-01-04', cantidad: 4, mas_vieja: '2027-01-04', ultima_cerrada: null }]
      : nombre === 'politica_comercial_reservada' ? [{ cierra_cajas_desde: '2027-01-04' }] : null,
  }))
  const supabase = { rpc, from: () => ({ select: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) }
  return { rol: 'admin', rpc, supabase }
})
vi.mock('../../lib/supabase', () => ({ supabase: m.supabase, setSucursalHeader: vi.fn(), getSucursalHeader: () => 1 }))
vi.mock('../../hooks/supabase/base', () => ({
  supabase: m.supabase, setErrorNotifier: vi.fn(), notifyError: vi.fn(), handleSupabaseError: vi.fn(), getSucursalHeader: () => 1,
}))
vi.mock('../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useMetricasQuery: () => ({ data: undefined, isLoading: false, isError: false, refetch: vi.fn() }),
  useAvanceMetasQuery: () => ({ data: undefined }),
  useProductosQuery: () => ({ data: [] }),
  useClientesOperativosQuery: () => ({ data: [] }),
}))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1, currentSucursalNombre: 'Tucumán' }) }))
vi.mock('../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({
    user: { id: 'u1' }, perfil: { id: 'u1', rol: m.rol }, authReady: true,
    isAdmin: m.rol === 'admin', isEncargado: m.rol === 'encargado', isPreventista: m.rol === 'preventista',
    isTransportista: false, isDeposito: false,
  }),
}))
vi.mock('../../contexts/NotificationContext', () => ({ useNotification: () => ({ error: vi.fn(), success: vi.fn() }) }))

import DashboardContainer from './DashboardContainer'

const AVISO = 'Tucumán: 4 cajas sin cerrar desde el 04/01/2027 · última cerrada: nunca'

async function abrir(rol: string) {
  m.rol = rol
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><DashboardContainer /></MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByRole('heading', { level: 1 }, { timeout: 15000 })
}

beforeEach(() => { m.rpc.mockClear() })

describe('DashboardContainer › cajas sin cerrar', () => {
  it.each(['admin', 'encargado'])('el %s ve cuántas, desde cuándo y la última cerrada', async rol => {
    await abrir(rol)
    expect(await screen.findByText(AVISO)).toBeInTheDocument()
  })

  it('el preventista no lo ve, ni se le pide la cuenta al server', async () => {
    await abrir('preventista')
    await waitFor(() => expect(screen.queryByText(/cajas sin cerrar/)).toBeNull())
    expect(m.rpc).not.toHaveBeenCalledWith('cajas_sin_cerrar')
  })
})
