import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

const { rpcMock } = vi.hoisted(() => ({ rpcMock: vi.fn() }))
vi.mock('../../hooks/supabase/base', () => ({ supabase: { rpc: rpcMock } }))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1 }) }))
vi.mock('../../contexts/NotificationContext', () => ({ useNotification: () => ({ success: vi.fn(), error: vi.fn() }) }))

import TransferenciasAVerificar from './TransferenciasAVerificar'

const LISTA = {
  dias_aviso: 3,
  vencidas: 1,
  items: [{
    id: 7, fecha: '2026-11-28', dias: 3, vencida: true, monto: 20000, monto_vivo: 20000, pedidos: [11],
    referencia: null, estado: 'a_verificar', decision: null, observacion: null,
    cliente_nombre: 'Almacén Norte', cobrado_por_nombre: 'Chofer Uno', marcada_por_nombre: null,
  }],
}

function conQuery(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={qc}>{ui}</QueryClientProvider>
}

beforeEach(() => {
  rpcMock.mockReset()
  rpcMock.mockImplementation(async (fn: string) => (fn === 'transferencias_a_verificar'
    ? { data: LISTA, error: null }
    : { data: { id: 7 }, error: null }))
})

// Ola 3 (#1730, decisiones del dueño 30/11).
describe('TransferenciasAVerificar', () => {
  it('avisa cuando alguna lleva X días o más sin verificar', async () => {
    render(conQuery(<TransferenciasAVerificar esAdmin={false} />))
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Hay 1 transferencia con 3 días o más sin verificar'))
    expect(rpcMock).toHaveBeenCalledWith('transferencias_a_verificar', { p_todas: false })
  })

  it('«Entró» marca la transferencia', async () => {
    render(conQuery(<TransferenciasAVerificar esAdmin={false} />))
    fireEvent.click(await screen.findByRole('button', { name: /Transferencias a verificar/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Entró' }))
    await waitFor(() => expect(rpcMock).toHaveBeenCalledWith('marcar_transferencia',
      { p_id: 7, p_resultado: 'entro', p_decision: null, p_observacion: null }))
  })

  it('el encargado marca «No entró» sin elegir quién la debe', async () => {
    render(conQuery(<TransferenciasAVerificar esAdmin={false} />))
    fireEvent.click(await screen.findByRole('button', { name: /Transferencias a verificar/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'No entró' }))
    expect(await screen.findByText(/lo decide un admin/, undefined, { timeout: 5000 })).toBeInTheDocument()
    expect(screen.queryByRole('radio')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
    await waitFor(() => expect(rpcMock).toHaveBeenCalledWith('marcar_transferencia',
      { p_id: 7, p_resultado: 'no_entro', p_decision: null, p_observacion: null }))
  })

  it('el admin elige quién la debe antes de confirmar', async () => {
    render(conQuery(<TransferenciasAVerificar esAdmin />))
    fireEvent.click(await screen.findByRole('button', { name: /Transferencias a verificar/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'No entró' }))
    const confirmar = await screen.findByRole('button', { name: 'Confirmar' }, { timeout: 5000 })
    expect(confirmar).toBeDisabled()
    fireEvent.click(screen.getByRole('radio', { name: /La debe el cliente/ }))
    expect(screen.getByText(/la boleta vuelve a deber ese monto/)).toBeInTheDocument()
    fireEvent.click(confirmar)
    await waitFor(() => expect(rpcMock).toHaveBeenCalledWith('marcar_transferencia',
      { p_id: 7, p_resultado: 'no_entro', p_decision: 'cliente', p_observacion: null }))
  })
})
