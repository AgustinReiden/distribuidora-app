/**
 * ModalCobroReparto (#1699): el chofer ve el saldo del cliente, elige las boletas (también las
 * anteriores), ve qué va a pasar (el redondeo, el saldo a favor que se usa, lo que queda a favor), confirma
 * si la boleta de hoy queda en cuenta corriente (P6) y cobra en UNA llamada a `cobrar_en_reparto`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { supabaseStub, estado } = vi.hoisted(() => ({
  supabaseStub: { rpc: vi.fn() },
  estado: { saldo: {} as Record<string, unknown> },
}))
vi.mock('../../hooks/supabase/base', () => ({
  supabase: supabaseStub,
  setErrorNotifier: vi.fn(),
  notifyError: vi.fn(),
  handleSupabaseError: vi.fn(),
}))

import ModalCobroReparto, { formasDeLaLinea } from './ModalCobroReparto'
import { leerResultadoCobroReparto } from '../../hooks/queries/useCobroRepartoQuery'

const ANTERIOR = { id: 100, fecha: '2026-11-28', estado: 'entregado', total: 1000, pagado: 0, falta: 1000, del_que_cobra: false }
const DE_HOY = { id: 4625, fecha: '2026-12-02', estado: 'asignado', total: 3571, pagado: 0, falta: 3571, del_que_cobra: true }
const saldo = (boletas: unknown[], extra: Record<string, unknown> = {}) => ({
  cliente_id: 1, margen_redondeo: 70, debe: 4571, debe_no_cobrable: 0, a_favor: 0, a_favor_usable: 0, boletas, ...extra,
})

function montar(faltaPedido = 3571) {
  const onCobrado = vi.fn()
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
        onEntregarSinCobrar={vi.fn().mockResolvedValue(undefined)}
      />
    </QueryClientProvider>,
  )
  return { onCobrado }
}

const llamadasCobro = () => supabaseStub.rpc.mock.calls.filter(c => c[0] === 'cobrar_en_reparto')

beforeEach(() => {
  estado.saldo = saldo([ANTERIOR, DE_HOY])
  supabaseStub.rpc.mockReset()
  supabaseStub.rpc.mockImplementation((nombre: string) => {
    if (nombre === 'cobro_reparto_cliente') return Promise.resolve({ data: estado.saldo, error: null })
    if (nombre === 'cobrar_en_reparto') {
      return Promise.resolve({
        data: { success: true, cobrado: 3580, debe: 3571, redondeo: 9, a_favor: 0, credito_usado: 0,
                boletas: [{ pedido_id: 4625, falta_antes: 3571, cancelado: 3571, queda: 0 }], por_fifo: [] },
        error: null,
      })
    }
    return Promise.resolve({ data: null, error: null })
  })
})

describe('ModalCobroReparto (#1699)', () => {
  it('muestra lo que debe el cliente y sus boletas, con la de esta entrega elegida', async () => {
    estado.saldo = saldo([ANTERIOR, DE_HOY], { debe: 5371, debe_no_cobrable: 800 })
    montar()
    const caja = await screen.findByTestId('saldo-cliente-reparto')
    expect(caja).toHaveTextContent(/Debe\s*\$\s*5\.371,00/)
    expect(screen.getByText(/\$\s*800,00 son de boletas que todavía no salieron/)).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /#100/ })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: /#4625/ })).toBeChecked()
  })

  it('P7: no hay casilla de redondeo; $ 3.580 sobre $ 3.571 sin otra deuda no deja saldo, en una sola llamada', async () => {
    estado.saldo = saldo([DE_HOY], { debe: 3571 })
    const { onCobrado } = montar(3580)
    const plan = await screen.findByTestId('plan-cobro-reparto')
    expect(screen.queryByRole('checkbox', { name: /Redondear/ })).toBeNull()
    expect(plan).toHaveTextContent(/No queda saldo: \$\s*9,00 de más por redondeo/)
    expect(plan).toHaveTextContent(/En efectivo rendís \$\s*3\.580,00/)
    fireEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await waitFor(() => expect(onCobrado).toHaveBeenCalledTimes(1))
    const [, args] = llamadasCobro()[0]
    expect(args).toMatchObject({ p_cliente_id: 1, p_pedido_ids: [4625], p_metodos: [{ forma_pago: 'efectivo', monto: 3580 }] })
    expect(args).not.toHaveProperty('p_redondear')
    expect(typeof args.p_client_request_id).toBe('string')
  })

  it('PB1: con otra deuda cobrable, lo de más la paga y no hay redondeo', async () => {
    montar(3580)
    const plan = await screen.findByTestId('plan-cobro-reparto')
    expect(plan).toHaveTextContent('Lo de más paga otras boletas del cliente')
    expect(plan).not.toHaveTextContent(/redondeo/)
  })

  it('PB2: de menos, primero el saldo a favor y después el redondeo', async () => {
    estado.saldo = saldo([DE_HOY], { debe: 3571, a_favor: 10, a_favor_usable: 10 })
    montar(3550)
    const plan = await screen.findByTestId('plan-cobro-reparto')
    expect(plan).toHaveTextContent(/Se usan \$\s*10,00 del saldo a favor/)
    expect(plan).toHaveTextContent(/se redondean \$\s*11,00/)
  })

  it('P6: si la boleta de hoy queda en cuenta corriente, avisa y pide confirmar antes de cobrar', async () => {
    montar(1000)
    fireEvent.click(await screen.findByRole('checkbox', { name: /#100/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /#4625/ }))
    fireEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    expect(await screen.findByTestId('aviso-cuenta-corriente'))
      .toHaveTextContent(/La boleta de hoy \(#4625, \$\s*3\.571,00\) queda en cuenta corriente/)
    expect(llamadasCobro()).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: /Confirmar y cobrar/ }))
    await waitFor(() => expect(llamadasCobro()).toHaveLength(1))
    expect(llamadasCobro()[0][1].p_pedido_ids).toEqual([100])
  })

  it('P6 con B5: si lo de más salda la boleta de hoy, no hay aviso', async () => {
    montar(4571)
    fireEvent.click(await screen.findByRole('checkbox', { name: /#100/ }))
    fireEvent.click(screen.getByRole('checkbox', { name: /#4625/ }))
    fireEvent.click(screen.getByRole('button', { name: /Cobrar/ }))
    await waitFor(() => expect(llamadasCobro()).toHaveLength(1))
    expect(screen.queryByTestId('aviso-cuenta-corriente')).toBeNull()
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
    expect(selects[1]).toHaveValue('transferencia')
    expect([...(selects[0] as HTMLSelectElement).options].map(o => o.value)).not.toContain('transferencia')
    expect(formasDeLaLinea([{ formaPago: 'transferencia' }], 0).map(f => f.value)).toContain('transferencia')
  })

  it('B5: lo que le queda a cada boleta sale de las elegidas y de las que pagó lo de más', () => {
    const r = leerResultadoCobroReparto({
      boletas: [{ pedido_id: 100, cancelado: 800, queda: 0 }],
      por_fifo: [{ pedido_id: 4625, aplicado: 500, queda: 0 }],
    })
    expect(r.quedaPorBoleta).toEqual({ '100': 0, '4625': 0 })
  })
})
