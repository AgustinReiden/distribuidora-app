import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { rpcMock } = vi.hoisted(() => ({ rpcMock: vi.fn() }))
vi.mock('../../hooks/supabase/base', () => ({ supabase: { rpc: rpcMock } }))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1 }) }))
vi.mock('../../contexts/NotificationContext', () => ({ useNotification: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }) }))

import TransferenciasAVerificar from './TransferenciasAVerificar'

const item = (id: number, vivo: number, devuelto: number) => ({
  id, fecha: '2026-11-28', dias: 3, vencida: false, monto: 5000, monto_vivo: vivo, monto_devuelto: devuelto, pedidos: [id],
  referencia: null, estado: 'a_verificar', decision: null, observacion: null,
  cliente_nombre: `Cliente ${id}`, cobrado_por_nombre: 'Chofer Uno', marcada_por_nombre: null,
})
let items: ReturnType<typeof item>[] = []
let bloqueos = 0

beforeAll(async () => {
  await import('../modals/ModalTransferenciaNoEntro')
}, 60_000)

beforeEach(() => {
  bloqueos = 0
  rpcMock.mockReset()
  rpcMock.mockImplementation(async (fn: string) => {
    if (fn === 'transferencias_a_verificar') return { data: { dias_aviso: 3, vencidas: 0, items }, error: null }
    if (fn === 'marcar_transferencias_entro' && bloqueos-- > 0) return { data: null, error: { code: '40P01', message: 'deadlock detected' } }
    if (fn === 'marcar_transferencias_entro') return { data: { marcadas: items.map(i => i.id), ya_estaban: [], no_marcadas: [] }, error: null }
    return { data: { id: 7 }, error: null }
  })
})

async function abrir() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TransferenciasAVerificar esAdmin /></QueryClientProvider>)
  fireEvent.click(await screen.findByRole('button', { name: /Transferencias a verificar/ }))
}

describe('lo devuelto de una transferencia sin verificar (#1826)', () => {
  it('el renglón dice cuánto se devolvió y qué pasa si entró', async () => {
    items = [item(7, 4000, 1000)]
    await abrir()
    expect(await screen.findByText(/Devolvió \$\s?1\.000,00: si entró, queda a su favor/)).toBeInTheDocument()
  })

  it('devuelta entera, el admin marca «No entró» sin que le pregunte quién la debe', async () => {
    items = [item(7, 0, 5000)]
    await abrir()
    fireEvent.click(await screen.findByRole('button', { name: 'No entró' }))
    expect(await screen.findByText(/nadie la debe/)).toBeInTheDocument()
    expect(screen.queryByText('¿Quién la debe?')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
    await waitFor(() => expect(rpcMock).toHaveBeenCalledWith('marcar_transferencia',
      { p_id: 7, p_resultado: 'no_entro', p_decision: null, p_observacion: null }))
  })

  it('si la marca en bloque se cruza con otra operación, se repite sola', async () => {
    items = [item(7, 5000, 0), item(8, 5000, 0)]
    bloqueos = 1
    await abrir()
    for (const c of await screen.findAllByRole('checkbox', { name: /Elegir la transferencia/ })) fireEvent.click(c)
    fireEvent.click(screen.getByRole('button', { name: /Marcar 2 como/ }))
    await waitFor(() => expect(rpcMock.mock.calls.filter(c => c[0] === 'marcar_transferencias_entro')).toHaveLength(2))
  })
})
