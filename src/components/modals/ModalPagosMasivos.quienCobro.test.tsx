/**
 * Pagos Masivos propone al chofer de lo tildado y dice en qué caja entra (decisión del dueño, 24/12):
 * antes arrancaba siempre en «Yo», y la plata del chofer quedaba en la caja de la oficina.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { fechaLocalISO, formatDate } from '../../utils/formatters'

const hoy = fechaLocalISO()
const boleta = (id: string, cliente: string, transportista_id: string | null) => ({
  id, estado: 'entregado', estado_pago: 'pendiente', total: 1000, monto_pagado: 0, fecha: hoy, transportista_id,
  cliente: { nombre_fantasia: cliente, direccion: 'Calle 1' },
})
const pedidos = [boleta('1', 'Kiosco Norte', 'c-raul'), boleta('2', 'Almacén Sur', 'c-raul'), boleta('3', 'Despensa Este', 'c-beto')]
const cerradas = vi.hoisted(() => ({ de: [] as string[] }))
vi.mock('../../hooks/queries', () => ({
  usePedidosNoPagadosQuery: () => ({ data: pedidos, isLoading: false }),
  useRendicionCerradaQuery: (_f: string, activa: boolean, de?: string | null) => ({ data: activa && cerradas.de.includes(de ?? '') }),
  useControlRendicionCerradoQuery: () => ({ data: false }),
}))

import ModalPagosMasivos from './ModalPagosMasivos'

const PERSONAS = [{ id: 'yo', nombre: 'Ana' }, { id: 'c-raul', nombre: 'Raúl' }, { id: 'c-beto', nombre: 'Beto' }]

function montar(admin = true) {
  const onConfirm = vi.fn().mockResolvedValue(undefined)
  render(<ModalPagosMasivos onConfirm={onConfirm} onClose={vi.fn()} guardando={false} isAdmin={admin} isEncargado={!admin}
    quienesCobran={PERSONAS} yoId="yo" />)
  fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'efectivo' } })
  return onConfirm
}
const tildar = (cliente: string) => fireEvent.click(screen.getByText(cliente))
const quien = () => screen.getByLabelText(/quién cobró/i) as HTMLSelectElement
const cobrar = () => screen.getByRole('button', { name: 'Marcar como Pagados' })

afterEach(() => { cleanup(); cerradas.de = [] })

describe('ModalPagosMasivos · quién cobró', () => {
  it('todo de Raúl: lo propone, la confirmación nombra su caja y el cobro va con él', async () => {
    const onConfirm = montar()
    tildar('Kiosco Norte')
    tildar('Almacén Sur')
    expect(quien().value).toBe('c-raul')
    fireEvent.click(cobrar())
    const confirmar = await screen.findByRole('button', { name: /Confirmar/ })
    expect(confirmar.closest('[role="dialog"]')).toHaveTextContent(`Entra en la caja de Raúl del ${formatDate(hoy)}`)
    fireEvent.click(confirmar)
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith('efectivo', ['1', '2'], hoy, 'c-raul'))
  })

  it('de dos choferes: no cobra hasta que se elige, y lo elegido no se pisa al tildar otra', () => {
    montar()
    tildar('Kiosco Norte')
    tildar('Despensa Este')
    expect(cobrar()).toBeDisabled()
    expect(screen.getAllByText(/elegí quién cobró/i).length).toBeGreaterThan(0)
    fireEvent.change(quien(), { target: { value: 'c-beto' } })
    expect(cobrar()).toBeEnabled()
    tildar('Almacén Sur')
    expect(quien().value).toBe('c-beto')
  })

  it('el encargado con la caja del chofer cerrada: lo dice, no cobra, y puede pasar a la suya', () => {
    cerradas.de = ['c-raul']
    montar(false)
    tildar('Kiosco Norte')
    expect(within(quien()).getAllByRole('option').map(o => (o as HTMLOptionElement).value)).toEqual(['', 'c-raul'])
    expect(cobrar()).toBeDisabled()
    expect(document.body).toHaveTextContent(/rendición.*(cerrada|confirmada)/i)
    fireEvent.change(quien(), { target: { value: '' } })
    expect(cobrar()).toBeEnabled()
  })
})
