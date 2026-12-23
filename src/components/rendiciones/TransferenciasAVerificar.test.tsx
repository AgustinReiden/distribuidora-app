import { describe, expect, it, vi, beforeAll, beforeEach } from 'vitest'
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

// Las ventanas se cargan en diferido: con la máquina ocupada, la primera carga pasa los 5 segundos que espera un `findBy`.
beforeAll(async () => {
  await import('../modals/ModalTransferenciaNoEntro')
  await import('../modals/ModalTransferenciaAparecio')
}, 60_000)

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

  it('el encargado no marca lo que cobró él (R9)', async () => {
    rpcMock.mockImplementation(async () => ({ data: { ...LISTA, items: [{ ...LISTA.items[0], cobrado_por_mi: true }] }, error: null }))
    render(conQuery(<TransferenciasAVerificar esAdmin={false} />))
    fireEvent.click(await screen.findByRole('button', { name: /Transferencias a verificar/ }))
    expect(await screen.findByText(/La cobraste vos/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Entró' })).toBeNull()
  })

  it('lo que cobró un admin sólo lo puede deber el cliente (R8)', async () => {
    rpcMock.mockImplementation(async () => ({ data: { ...LISTA, items: [{ ...LISTA.items[0], cobrado_por_admin: true }] }, error: null }))
    render(conQuery(<TransferenciasAVerificar esAdmin />))
    fireEvent.click(await screen.findByRole('button', { name: /Transferencias a verificar/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'No entró' }))
    expect(await screen.findByRole('radio', { name: /La debe el cliente/ }, { timeout: 5000 })).toBeInTheDocument()
    expect(screen.queryByRole('radio', { name: /La debe quien cobró/ })).toBeNull()
  })

  it('el admin deshace un «No entró» decidido con motivo (R7)', async () => {
    rpcMock.mockImplementation(async (fn: string) => (fn === 'transferencias_a_verificar'
      ? { data: { ...LISTA, items: [{ ...LISTA.items[0], estado: 'no_entro', decision: 'chofer' }] }, error: null }
      : { data: { id: 7 }, error: null }))
    render(conQuery(<TransferenciasAVerificar esAdmin />))
    fireEvent.click(await screen.findByRole('button', { name: /Transferencias a verificar/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Apareció la plata' }))
    const pasar = await screen.findByRole('button', { name: 'Pasar a «Entró»' }, { timeout: 5000 })
    expect(pasar).toBeDisabled()
    fireEvent.change(screen.getByLabelText(/Por qué/), { target: { value: 'apareció en el banco' } })
    fireEvent.click(pasar)
    await waitFor(() => expect(rpcMock).toHaveBeenCalledWith('deshacer_no_entro_transferencia', { p_id: 7, p_motivo: 'apareció en el banco' }))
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

  // #1750 (decisión del dueño 02/12): debe $ 3.571, paga $ 2.000 por transferencia y $ 1.550 en efectivo, se
  // redondean $ 21. Antes de confirmar, el admin lee que la boleta vuelve a deber $ 2.021.
  it('si la debe el cliente, avisa que se anula también el redondeo del cobro', async () => {
    rpcMock.mockImplementation(async (fn: string) => (fn === 'transferencias_a_verificar'
      ? { data: { ...LISTA, items: [{ ...LISTA.items[0], monto: 2000, monto_vivo: 2000, redondeo_cobro: -21 }] }, error: null }
      : { data: { id: 7, redondeo_anulado: -21 }, error: null }))
    render(conQuery(<TransferenciasAVerificar esAdmin />))
    fireEvent.click(await screen.findByRole('button', { name: /Transferencias a verificar/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'No entró' }))
    fireEvent.click(await screen.findByRole('radio', { name: /La debe el cliente/ }, { timeout: 5000 }))
    expect(screen.getByText(/también el redondeo de \D*21,00 de ese cobro: la boleta vuelve a deber \D*2\.021,00\./)).toBeInTheDocument()
  })

  it('en la lista dice el redondeo que se anuló', async () => {
    rpcMock.mockImplementation(async () => ({
      data: { ...LISTA, items: [{ ...LISTA.items[0], estado: 'no_entro', decision: 'cliente', redondeo_anulado: -21 }] }, error: null }))
    render(conQuery(<TransferenciasAVerificar esAdmin />))
    fireEvent.click(await screen.findByRole('button', { name: /Transferencias a verificar/ }))
    expect(await screen.findByText(/También se anuló el redondeo de \D*21,00\./)).toBeInTheDocument()
  })
})
