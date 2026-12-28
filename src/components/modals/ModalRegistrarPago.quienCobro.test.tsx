/**
 * El cobro desde la ficha: con una boleta elegida propone a su chofer; a cuenta es de quien lo carga.
 * Cambiarle la caja a un cobro cortado no lo hace otro (misma clave), y un adelanto de sueldo no es plata
 * de ninguna caja.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('../../lib/supabase', () => ({ supabase: {}, setSucursalHeader: vi.fn(), getSucursalHeader: () => 1 }))
// La fecha mínima de cada caja: el día siguiente al último que se le cerró.
const minimas = vi.hoisted(() => ({ de: {} as Record<string, string> }))
vi.mock('../../hooks/queries/useUltimaFechaCajaCerradaQuery', () => ({
  useFechaMinimaPago: (activa: boolean, de?: string | null) => (activa ? minimas.de[de ?? ''] : undefined),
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
import { fechaLocalISO, formatDate, sumarDiasAFechaISO } from '../../utils/formatters'

const CLIENTE = { id: '303', nombre_fantasia: 'Kiosco Norte' } as unknown as ClienteDB
const BOLETA = { id: '7001', cliente_id: '303', total: 5000, monto_pagado: 0, estado_pago: 'pendiente', transportista_id: 'c-raul' } as unknown as Pedido
const PERSONAS = [{ id: 'yo', nombre: 'Ana' }, { id: 'c-raul', nombre: 'Raúl' }, { id: 'c-beto', nombre: 'Beto' }]

function montar(props: Partial<ModalRegistrarPagoProps> = {}) {
  render(<ModalRegistrarPago cliente={CLIENTE} saldoPendiente={5000} pedidos={[BOLETA]} onClose={vi.fn()}
    onConfirmar={vi.fn()} isAdmin quienesCobran={PERSONAS} yoId="yo" {...props} />)
}
const quien = () => screen.getByLabelText(/quién cobró/i) as HTMLSelectElement
const boleta = () => screen.getAllByRole('combobox').find(c => c !== quien()) as HTMLSelectElement

beforeEach(() => { minimas.de = {}; window.localStorage.clear(); fijarUsuarioRequestIds('yo') })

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

  it('repetir un cobro cortado cambiando quién cobró lleva la misma clave: si había entrado, el server lo rechaza', async () => {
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
    expect(otro.clientRequestId).toBe(uno.clientRequestId)
  })

  it('una fecha futura tipeada va en rojo, no promete ninguna caja y no deja guardar', () => {
    const manana = sumarDiasAFechaISO(fechaLocalISO(), 1)
    const fecha = (dia: string) => fireEvent.change(document.querySelector('input[type="date"]') as HTMLInputElement, { target: { value: dia } })
    montar()
    fireEvent.change(boleta(), { target: { value: '7001' } })
    fireEvent.change(screen.getByPlaceholderText(/0[.,]00/), { target: { value: '5000' } })
    fecha(manana)
    expect(screen.getByText(`La fecha del pago (${formatDate(manana)}) no puede ser posterior a hoy.`)).toBeInTheDocument()
    expect(screen.queryByText(/^Entra en/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Registrar' })).toBeDisabled()
    fecha(fechaLocalISO())
    expect(screen.getByRole('button', { name: 'Registrar' })).toBeEnabled()
  })

  it('un adelanto de sueldo no se le pone al chofer ni lo frena su caja: va a nombre de quien lo carga', async () => {
    minimas.de = { 'c-raul': '2099-01-02' }
    const onConfirmar = vi.fn().mockResolvedValue({ id: 'p-1', monto: 5000 })
    montar({ onConfirmar, permitirAdelantoSueldo: true, clienteEsEmpleado: true })
    fireEvent.change(boleta(), { target: { value: '7001' } })
    expect(quien().value).toBe('c-raul')
    fireEvent.click(screen.getByText('Adelanto de sueldo'))
    expect(screen.queryByLabelText(/quién cobró/i)).toBeNull()
    expect(screen.getByText(/no es plata de ninguna caja/)).toBeInTheDocument()
    expect((document.querySelector('input[type="date"]') as HTMLInputElement).min).toBe('')
    fireEvent.change(screen.getByPlaceholderText(/0[.,]00/), { target: { value: '5000' } })
    fireEvent.click(screen.getByRole('button', { name: 'Registrar' }))
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(onConfirmar.mock.calls[0][0]).toMatchObject({ formaPago: 'adelanto_sueldo', cobradoPor: null })
  })
})
