/**
 * El cobro desde la ficha: con una boleta elegida propone a su chofer; a cuenta es de quien lo carga.
 * Con otra caja es otro cobro (otra clave), y un adelanto de sueldo no es plata de ninguna caja.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('../../lib/supabase', () => ({ supabase: {}, setSucursalHeader: vi.fn(), getSucursalHeader: () => 1 }))
vi.mock('../../hooks/queries/useUltimaFechaCajaCerradaQuery', () => ({
  useFechaMinimaPago: () => undefined,
  useFechasMinimasPorCobrador: () => new Map(),
}))
vi.mock('../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRendicionCerradaQuery: () => ({ data: false }),
  useControlRendicionCerradoQuery: () => ({ data: false }),
}))

import ModalRegistrarPago, { type ModalRegistrarPagoProps } from './ModalRegistrarPago'
import type { ClienteDB, Pedido } from '../../types'
import { fijarUsuarioRequestIds } from '../../utils/requestIdPersistente'

const CLIENTE = { id: '303', nombre_fantasia: 'Kiosco Norte' } as unknown as ClienteDB
const BOLETA = { id: '7001', cliente_id: '303', total: 5000, monto_pagado: 0, estado_pago: 'pendiente', transportista_id: 'c-raul' } as unknown as Pedido
const PERSONAS = [{ id: 'yo', nombre: 'Ana' }, { id: 'c-raul', nombre: 'Raúl' }, { id: 'c-beto', nombre: 'Beto' }]

function montar(props: Partial<ModalRegistrarPagoProps> = {}) {
  render(<ModalRegistrarPago cliente={CLIENTE} saldoPendiente={5000} pedidos={[BOLETA]} onClose={vi.fn()}
    onConfirmar={vi.fn()} isAdmin quienesCobran={PERSONAS} yoId="yo" {...props} />)
}
const quien = () => screen.getByLabelText(/quién cobró/i) as HTMLSelectElement
const boleta = () => screen.getAllByRole('combobox').find(c => c !== quien()) as HTMLSelectElement

beforeEach(() => { window.localStorage.clear(); fijarUsuarioRequestIds('yo') })

describe('ModalRegistrarPago · quién cobró', () => {
  it('con la boleta propone a su chofer; al sacarla vuelve a «Yo»', () => {
    montar()
    expect(quien().value).toBe('')
    fireEvent.change(boleta(), { target: { value: '7001' } })
    expect(quien().value).toBe('c-raul')
    expect(screen.getByText(/^Entra en la caja de Raúl del /)).toBeInTheDocument()
    fireEvent.change(boleta(), { target: { value: '' } })
    expect(quien().value).toBe('')
    expect(screen.getByText(/^Entra en tu caja del /)).toBeInTheDocument()
  })

  it('el encargado también lo ve: él o el chofer de la boleta', () => {
    montar({ isAdmin: false })
    fireEvent.change(boleta(), { target: { value: '7001' } })
    expect(Array.from(quien().options).map(o => o.value)).toEqual(['', 'c-raul'])
  })

  it('el mismo pago a la caja de otro lleva otra clave', async () => {
    const onConfirmar = vi.fn().mockRejectedValue(new Error('Sin conexión'))
    montar({ onConfirmar })
    fireEvent.change(boleta(), { target: { value: '7001' } })
    fireEvent.change(screen.getByPlaceholderText(/0[.,]00/), { target: { value: '5000' } })
    const cobrar = async (veces: number) => {
      fireEvent.click(screen.getByRole('button', { name: 'Registrar' }))
      await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(veces))
      return onConfirmar.mock.calls[veces - 1][0]
    }
    const uno = await cobrar(1)
    const reintento = await cobrar(2)
    fireEvent.change(quien(), { target: { value: '' } })
    const otro = await cobrar(3)
    expect(uno.cobradoPor).toBe('c-raul')
    expect(reintento.clientRequestId).toBe(uno.clientRequestId)
    expect(otro.cobradoPor).toBeNull()
    expect(otro.clientRequestId).not.toBe(uno.clientRequestId)
  })
})
