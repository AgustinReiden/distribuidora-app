/**
 * «Quitar redondeo» (#1699, PE del dueño 02/12): dice qué pasa según el signo del redondeo, pide motivo y
 * llama a `quitar_redondeo_cobro`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { supabaseStub } = vi.hoisted(() => ({ supabaseStub: { rpc: vi.fn() } }))
vi.mock('../../hooks/supabase/base', () => ({
  supabase: supabaseStub,
  setErrorNotifier: vi.fn(),
  notifyError: vi.fn(),
  handleSupabaseError: vi.fn(),
}))

import ModalQuitarRedondeo from './ModalQuitarRedondeo'

function montar(redondeo: number) {
  const onHecho = vi.fn()
  const onClose = vi.fn()
  const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ModalQuitarRedondeo pagoId="77" pedidoId="4625" redondeo={redondeo} onClose={onClose} onHecho={onHecho} />
    </QueryClientProvider>,
  )
  return { onHecho, onClose }
}

beforeEach(() => {
  supabaseStub.rpc.mockReset()
  supabaseStub.rpc.mockResolvedValue({ data: { success: true }, error: null })
})

describe('ModalQuitarRedondeo', () => {
  it('de menos: la boleta vuelve a deber lo redondeado', () => {
    montar(-21)
    expect(screen.getByTestId('efecto-quitar-redondeo')).toHaveTextContent(/La boleta #4625 vuelve a deber \$\s*21,00/)
  })

  it('de más (el vuelto): la boleta sigue saldada y lo redondeado queda a favor', () => {
    montar(9)
    expect(screen.getByTestId('efecto-quitar-redondeo')).toHaveTextContent(/sigue saldada y los \$\s*9,00 quedan a favor del cliente/)
  })

  it('sin motivo no se quita; con motivo llama a la RPC una vez', async () => {
    const { onHecho } = montar(-21)
    const boton = screen.getByRole('button', { name: 'Quitar redondeo' })
    expect(boton).toBeDisabled()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'el cliente trae el resto' } })
    fireEvent.click(boton)
    await waitFor(() => expect(onHecho).toHaveBeenCalledTimes(1))
    expect(supabaseStub.rpc).toHaveBeenCalledWith('quitar_redondeo_cobro', { p_pago_id: 77, p_motivo: 'el cliente trae el resto' })
  })
})
