/**
 * T4 (#1710): cada cobro va a la caja de quien lo cobró. En «Entregar y registrar pago» la oficina
 * carga la entrega a nombre del chofer: el cobro es del chofer, y el admin puede elegir otro. En el
 * cobro de una boleta desde la oficina también se propone a su chofer (decisión del dueño, 24/12); sin
 * chofer, es de quien lo carga.
 */
import React from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react'

vi.mock('../../hooks/queries/useUltimaFechaCajaCerradaQuery', () => ({
  useFechaMinimaPago: () => undefined,
  useFechasMinimasPorCobrador: () => new Map(),
}))

const caja = vi.hoisted(() => ({ cerrada: false, controlada: false }))
vi.mock('../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRendicionCerradaQuery: () => ({ data: caja.cerrada }),
  useControlRendicionCerradoQuery: () => ({ data: caja.controlada }),
}))
vi.mock('../../lib/supabase', () => ({ supabase: {}, setSucursalHeader: vi.fn(), getSucursalHeader: () => 1 }))

import ModalPagoPedido, { type ModalPagoPedidoProps } from './ModalPagoPedido'
import type { PedidoDB } from '../../types'
import { fijarUsuarioRequestIds, guardarCobroSinConfirmar } from '../../utils/requestIdPersistente'
import { fechaLocalISO, formatDate } from '../../utils/formatters'

const pedido = { id: '4625', cliente_id: '1', total: 10000, transportista_id: 'chofer-a' } as unknown as PedidoDB
const personas = [
  { id: 'admin-1', nombre: 'Admin' },
  { id: 'chofer-a', nombre: 'Chofer A' },
  { id: 'encargada', nombre: 'Encargada' },
]

function renderModal(extra: Partial<ModalPagoPedidoProps> = {}) {
  return render(
    <ModalPagoPedido
      pedido={pedido}
      pagosPrevios={[]}
      onConfirmar={vi.fn().mockResolvedValue(undefined)}
      onClose={vi.fn()}
      guardando={false}
      {...extra}
    />,
  )
}
const inputMonto = (): HTMLInputElement => screen.getAllByPlaceholderText(/0[.,]00/i)[0] as HTMLInputElement

afterEach(() => { cleanup(); caja.cerrada = false; caja.controlada = false; window.localStorage.clear() })

describe('ModalPagoPedido — quién cobró (T4)', () => {
  it('sin la lista (no es admin) no hay selector ni se manda quién cobró', async () => {
    const onConfirmar = vi.fn().mockResolvedValue(undefined)
    renderModal({ onConfirmar, modoEntregaTransportista: true, onEntregarSinPago: vi.fn() })
    expect(screen.queryByLabelText(/quién cobró/i)).toBeNull()
    await waitFor(() => expect(inputMonto().value).toBe('10.000'))
    fireEvent.click(screen.getByRole('button', { name: /^entregar y registrar pago$/i }))
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0]).not.toHaveProperty('cobradoPor')
  })

  it('el admin, al entregar con pago, arranca en el chofer de la boleta: $ 10.000 a la caja de Chofer A', async () => {
    const onConfirmar = vi.fn().mockResolvedValue(undefined)
    renderModal({ onConfirmar, isAdmin: true, quienesCobran: personas, yoId: 'admin-1',
                  modoEntregaTransportista: true, onEntregarSinPago: vi.fn() })
    const select = screen.getByLabelText(/quién cobró/i) as HTMLSelectElement
    expect(select.value).toBe('chofer-a')
    await waitFor(() => expect(inputMonto().value).toBe('10.000'))
    fireEvent.click(screen.getByRole('button', { name: /^entregar y registrar pago$/i }))
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0].cobradoPor).toBe('chofer-a')
  })

  it('el admin elige que lo cobró la encargada', async () => {
    const onConfirmar = vi.fn().mockResolvedValue(undefined)
    renderModal({ onConfirmar, isAdmin: true, quienesCobran: personas, yoId: 'admin-1',
                  modoEntregaTransportista: true, onEntregarSinPago: vi.fn() })
    fireEvent.change(screen.getByLabelText(/quién cobró/i), { target: { value: 'encargada' } })
    await waitFor(() => expect(inputMonto().value).toBe('10.000'))
    fireEvent.click(screen.getByRole('button', { name: /^entregar y registrar pago$/i }))
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0].cobradoPor).toBe('encargada')
  })

  it('en el cobro de una boleta desde la oficina también propone a su chofer, y dice en qué caja entra', async () => {
    const onConfirmar = vi.fn().mockResolvedValue(undefined)
    renderModal({ onConfirmar, isAdmin: true, quienesCobran: personas, yoId: 'admin-1' })
    expect((screen.getByLabelText(/quién cobró/i) as HTMLSelectElement).value).toBe('chofer-a')
    expect(screen.getByText(`Entra en la caja de Chofer A del ${formatDate(fechaLocalISO())}`)).toBeInTheDocument()
    await waitFor(() => expect(inputMonto().value).toBe('10.000'))
    fireEvent.click(screen.getByRole('button', { name: /registrar pago/i }))
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0].cobradoPor).toBe('chofer-a')
  })

  it('el encargado elige entre él y el chofer de la boleta', () => {
    renderModal({ quienesCobran: personas, yoId: 'encargada' })
    const select = screen.getByLabelText(/quién cobró/i) as HTMLSelectElement
    expect(Array.from(select.options).map(o => o.value)).toEqual(['', 'chofer-a'])
    fireEvent.change(select, { target: { value: '' } })
    expect(screen.getByText(/^Entra en tu caja del /)).toBeInTheDocument()
  })

  it('con la caja del chofer ya controlada no promete que entra en ésa', () => {
    caja.controlada = true
    renderModal({ isAdmin: true, quienesCobran: personas, yoId: 'admin-1' })
    expect(screen.getByText(/caja de Chofer A .* ya se controló: este cobro entra en la siguiente/)).toBeInTheDocument()
    expect(screen.queryByText(/^Entra en/)).toBeNull()
  })

  it('un cobro sin confirmar que viajó sin nadie vuelve en «Yo» y con su clave; a la caja del chofer es otro', async () => {
    fijarUsuarioRequestIds('admin-1')
    guardarCobroSinConfirmar({
      pedidoId: '4625', fechaPago: fechaLocalISO(), observaciones: '', pagos: [{ formaPago: 'efectivo', monto: 10000 }],
      clientRequestId: 'clave-1', pagadoAntes: 0,
    })
    const onConfirmar = vi.fn().mockRejectedValue(new Error('Sin conexión'))
    renderModal({ onConfirmar, isAdmin: true, quienesCobran: personas, yoId: 'admin-1' })
    const select = screen.getByLabelText(/quién cobró/i) as HTMLSelectElement
    expect(select.value).toBe('')
    const cobrar = async (veces: number) => {
      fireEvent.click(screen.getByRole('button', { name: /registrar pago/i }))
      await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(veces))
      return onConfirmar.mock.calls[veces - 1][0]
    }
    await waitFor(() => expect(inputMonto().value).toBe('10.000'))
    expect(await cobrar(1)).toMatchObject({ cobradoPor: null, clientRequestIds: ['clave-1'] })
    fireEvent.change(select, { target: { value: 'chofer-a' } })
    const otro = await cobrar(2)
    expect(otro.cobradoPor).toBe('chofer-a')
    expect(otro.clientRequestIds[0]).not.toBe('clave-1')
  })

  it('una boleta sin chofer, desde la oficina, arranca en «Yo» (null)', async () => {
    const onConfirmar = vi.fn().mockResolvedValue(undefined)
    renderModal({ onConfirmar, isAdmin: true, quienesCobran: personas, yoId: 'admin-1',
                  pedido: { ...pedido, transportista_id: null } as unknown as PedidoDB })
    const select = screen.getByLabelText(/quién cobró/i) as HTMLSelectElement
    expect(select.value).toBe('')
    // «Yo» no se repite en la lista.
    expect(Array.from(select.options).map(o => o.value)).toEqual(['', 'chofer-a', 'encargada'])
    await waitFor(() => expect(inputMonto().value).toBe('10.000'))
    fireEvent.click(screen.getByRole('button', { name: /registrar pago/i }))
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0].cobradoPor).toBeNull()
  })
})
