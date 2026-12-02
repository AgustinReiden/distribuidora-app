/**
 * ModalCobroReparto (#1699): el chofer ve el saldo del cliente, elige las boletas (también las
 * anteriores), ve qué va a pasar (el redondeo, lo que queda a favor) y cobra en UNA llamada a
 * `cobrar_en_reparto` con su clave.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { supabaseStub } = vi.hoisted(() => ({
  supabaseStub: { rpc: vi.fn() },
}))
vi.mock('../../hooks/supabase/base', () => ({
  supabase: supabaseStub,
  setErrorNotifier: vi.fn(),
  notifyError: vi.fn(),
  handleSupabaseError: vi.fn(),
}))

import ModalCobroReparto, { formasDeLaLinea } from './ModalCobroReparto'
import { leerResultadoCobroReparto } from '../../hooks/queries/useCobroRepartoQuery'

const SALDO = {
  cliente_id: 1,
  margen_redondeo: 70,
  debe: 4571,
  a_favor: 0,
  boletas: [
    { id: 100, fecha: '2026-11-28', estado: 'entregado', total: 1000, pagado: 0, falta: 1000, del_que_cobra: false },
    { id: 4625, fecha: '2026-12-02', estado: 'asignado', total: 3571, pagado: 0, falta: 3571, del_que_cobra: true },
  ],
}

function montar(faltaPedido = 3571) {
  const onCobrado = vi.fn()
  const onEntregarSinCobrar = vi.fn().mockResolvedValue(undefined)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <ModalCobroReparto
        clienteId="1"
        clienteNombre="Kiosco Sur"
        pedidoId="4625"
        faltaPedido={faltaPedido}
        onClose={vi.fn()}
        onCobrado={onCobrado}
        onEntregarSinCobrar={onEntregarSinCobrar}
      />
    </QueryClientProvider>,
  )
  return { onCobrado, onEntregarSinCobrar }
}

beforeEach(() => {
  supabaseStub.rpc.mockReset()
  supabaseStub.rpc.mockImplementation((nombre: string) => {
    if (nombre === 'cobro_reparto_cliente') return Promise.resolve({ data: SALDO, error: null })
    if (nombre === 'cobrar_en_reparto') {
      return Promise.resolve({
        data: { success: true, cobrado: 3580, debe: 3571, redondeo: 9, a_favor: 0, credito_aplicado: 0,
                boletas: [{ pedido_id: 4625, falta_antes: 3571, cancelado: 3571, queda: 0 }] },
        error: null,
      })
    }
    return Promise.resolve({ data: null, error: null })
  })
})

describe('ModalCobroReparto (#1699)', () => {
  it('muestra lo que debe el cliente y sus boletas, con la de esta entrega elegida', async () => {
    montar()
    const saldo = await screen.findByTestId('saldo-cliente-reparto')
    expect(saldo).toHaveTextContent(/Debe\s*\$\s*4\.571,00/)
    expect(saldo).toHaveTextContent(/A favor\s*\$\s*0,00/)
    const anterior = screen.getByRole('checkbox', { name: /#100/ })
    const deHoy = screen.getByRole('checkbox', { name: /#4625/ })
    expect(anterior).not.toBeChecked()
    expect(deHoy).toBeChecked()
    expect(screen.getByText(/#100 .* anterior/)).toBeInTheDocument()
  })

  it('el redondeo de más: $ 3.580 sobre $ 3.571 dice que no queda saldo, y cobra con una sola llamada', async () => {
    const { onCobrado } = montar(3580)
    const plan = await screen.findByTestId('plan-cobro-reparto')
    expect(plan).toHaveTextContent(/No queda saldo: \$\s*9,00 de más por redondeo/)
    expect(plan).toHaveTextContent(/En efectivo rendís \$\s*3\.580,00/)

    fireEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await waitFor(() => expect(onCobrado).toHaveBeenCalledTimes(1))
    const llamada = supabaseStub.rpc.mock.calls.find(c => c[0] === 'cobrar_en_reparto')!
    expect(llamada[1]).toMatchObject({
      p_cliente_id: 1,
      p_pedido_ids: [4625],
      p_metodos: [{ forma_pago: 'efectivo', monto: 3580 }],
      p_redondear: true,
    })
    expect(typeof llamada[1].p_client_request_id).toBe('string')
    expect(onCobrado.mock.calls[0][0].canceladoPorBoleta).toEqual({ '4625': 3571 })
  })

  it('la contraboleta: cobra la boleta anterior y deja la de hoy', async () => {
    montar(1000)
    fireEvent.click(await screen.findByRole('checkbox', { name: /#100/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /#4625/ }))
    expect(screen.getByTestId('plan-cobro-reparto')).toHaveTextContent('Quedan pagas las boletas elegidas.')
    fireEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await waitFor(() => expect(supabaseStub.rpc.mock.calls.some(c => c[0] === 'cobrar_en_reparto')).toBe(true))
    const llamada = supabaseStub.rpc.mock.calls.find(c => c[0] === 'cobrar_en_reparto')!
    expect(llamada[1].p_pedido_ids).toEqual([100])
  })

  it('sin redondear, lo de menos queda debiendo', async () => {
    montar(3550)
    expect(await screen.findByTestId('plan-cobro-reparto')).toHaveTextContent(/se redondean \$\s*21,00/)
    fireEvent.click(screen.getByRole('checkbox', { name: /Redondear/ }))
    expect(screen.getByTestId('plan-cobro-reparto')).toHaveTextContent(/Queda debiendo \$\s*21,00/)
  })

  it('sin boletas elegidas no se cobra', async () => {
    montar()
    fireEvent.click(await screen.findByRole('checkbox', { name: /#4625/ }))
    expect(screen.getByRole('button', { name: /Cobrar/ })).toBeDisabled()
  })

  it('M4: una sola transferencia por cobro: la segunda línea no la ofrece', async () => {
    montar()
    await screen.findByTestId('saldo-cliente-reparto')
    fireEvent.click(screen.getByRole('button', { name: /Otra forma de pago/ }))
    const selects = screen.getAllByRole('combobox', { name: 'Forma de pago' })
    expect(selects).toHaveLength(2)
    expect(selects[1]).toHaveValue('transferencia')
    // La primera (efectivo) ya no puede pasar a transferencia.
    expect([...(selects[0] as HTMLSelectElement).options].map(o => o.value)).not.toContain('transferencia')
    expect(formasDeLaLinea([{ formaPago: 'transferencia' }, { formaPago: 'efectivo' }], 1).map(f => f.value)).not.toContain('transferencia')
    expect(formasDeLaLinea([{ formaPago: 'transferencia' }], 0).map(f => f.value)).toContain('transferencia')
  })

  it('B5: lo que le queda a cada boleta sale de las elegidas y de las que pagó lo de más por FIFO', () => {
    const r = leerResultadoCobroReparto({
      boletas: [{ pedido_id: 100, cancelado: 800, queda: 0 }],
      por_fifo: [{ pedido_id: 4625, aplicado: 500, queda: 0 }],
    })
    expect(r.quedaPorBoleta).toEqual({ '100': 0, '4625': 0 })
  })
})
