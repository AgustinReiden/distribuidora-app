/**
 * Pagos Masivos propone al chofer de lo tildado y dice en qué caja entra (decisión del dueño, 24/12):
 * antes arrancaba siempre en «Yo», y la plata del chofer quedaba en la caja de la oficina.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { fechaLocalISO, formatDate, sumarDiasAFechaISO } from '../../utils/formatters'

const hoy = fechaLocalISO()
const boleta = (id: string, cliente: string, transportista_id: string | null) => ({
  id, estado: 'entregado', estado_pago: 'pendiente', total: 1000, monto_pagado: 0, fecha: hoy, transportista_id,
  cliente: { nombre_fantasia: cliente, direccion: 'Calle 1' },
})
const pedidos = [boleta('1', 'Kiosco Norte', 'c-raul'), boleta('2', 'Almacén Sur', 'c-raul'), boleta('3', 'Despensa Este', 'c-beto')]
const cerradas = vi.hoisted(() => ({ de: [] as string[] }))
// La fecha mínima de cada caja: el día siguiente al último que se le cerró.
const minimas = vi.hoisted(() => ({ de: {} as Record<string, string> }))
vi.mock('../../hooks/queries/useUltimaFechaCajaCerradaQuery', () => ({
  useFechaMinimaPago: (activa: boolean, de?: string | null) => (activa ? minimas.de[de ?? ''] : undefined),
}))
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

afterEach(() => { cleanup(); cerradas.de = []; minimas.de = {} })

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

  it('con la caja cerrada lo cuenta un solo aviso, y el motivo está al lado del botón', () => {
    cerradas.de = ['c-raul']
    montar(false)
    tildar('Kiosco Norte')
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(document.getElementById('quien-cobro-masivo-ayuda')).not.toHaveTextContent(/cerrada/)
    expect(cobrar().parentElement?.parentElement).toHaveTextContent('La caja de Raúl está cerrada: el cobro se rechazaría')
  })

  it('ese día quedó abierto pero se cerró uno posterior: no promete que entra, y dice hasta qué día está cerrada', () => {
    minimas.de = { 'c-raul': hoy }
    montar()
    tildar('Kiosco Norte')
    const antes = sumarDiasAFechaISO(hoy, -3)
    fireEvent.change(document.querySelector('input[type="date"]:not([aria-label])') as HTMLInputElement, { target: { value: antes } })
    expect(screen.getByRole('alert')).toHaveTextContent(`La caja de Raúl está cerrada hasta el ${formatDate(sumarDiasAFechaISO(hoy, -1))}`)
    expect(screen.queryByText(/^Entra en/)).toBeNull()
    fireEvent.change(quien(), { target: { value: '' } })
    expect(screen.getByText(`Entra en tu caja del ${formatDate(antes)}`)).toBeInTheDocument()
  })
})

describe('ModalPagosMasivos · el admin con la caja de quien cobró cerrada', () => {
  it('no puede confirmar un cobro que se va a rechazar: un solo aviso y el motivo al lado del botón', () => {
    minimas.de = { 'c-raul': sumarDiasAFechaISO(hoy, 1) }
    montar()
    tildar('Kiosco Norte')
    expect(cobrar()).toBeDisabled()
    fireEvent.click(cobrar())
    expect(screen.queryByRole('button', { name: /^Confirmar$/ })).toBeNull()
    expect(document.body.textContent?.match(/La caja de Raúl está cerrada hasta/g)).toHaveLength(1)
    expect(screen.getByRole('alert')).toHaveTextContent('Cambiá «Quién cobró» si la plata la recibió otra persona o reabrí esa caja.')
    expect(cobrar().parentElement?.parentElement).toHaveTextContent('La caja de Raúl está cerrada: el cobro se rechazaría')
    fireEvent.change(quien(), { target: { value: '' } })
    expect(cobrar()).toBeEnabled()
  })

  it('sin nada tildado no dice nada de su caja: todavía no se sabe de quién es el cobro', () => {
    minimas.de = { yo: sumarDiasAFechaISO(hoy, 1) }
    montar()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('ModalPagosMasivos · fecha del pago', () => {
  const campo = () => screen.getByLabelText('Fecha del pago') as HTMLInputElement

  it('una fecha futura va en rojo, no promete ninguna caja y no deja guardar', () => {
    montar()
    tildar('Kiosco Norte')
    expect(campo().max).toBe(hoy)
    fireEvent.change(campo(), { target: { value: sumarDiasAFechaISO(hoy, 1) } })
    expect(screen.getByRole('alert')).toHaveTextContent(
      `La fecha del pago (${formatDate(sumarDiasAFechaISO(hoy, 1))}) no puede ser posterior a hoy.`)
    expect(campo()).toHaveAttribute('aria-invalid', 'true')
    expect(screen.queryByText(/^Entra en/)).toBeNull()
    expect(cobrar()).toBeDisabled()
    expect(cobrar().parentElement?.parentElement).toHaveTextContent('Revisá la fecha del pago')
    fireEvent.change(campo(), { target: { value: hoy } })
    expect(cobrar()).toBeEnabled()
  })

  it('con una boleta confirma en singular y dice cuál es la fecha de la boleta y cuál la del pago', async () => {
    montar()
    tildar('Kiosco Norte')
    const antes = sumarDiasAFechaISO(hoy, -3)
    fireEvent.change(campo(), { target: { value: antes } })
    fireEvent.click(cobrar())
    const dialogo = (await screen.findByRole('button', { name: /Confirmar/ })).closest('[role="dialog"]')
    expect(dialogo).toHaveTextContent('Se va a registrar 1 pago por')
    expect(dialogo).toHaveTextContent(`Fecha de la boleta: ${formatDate(hoy)}.`)
    expect(dialogo).toHaveTextContent(`Fecha del pago: ${formatDate(antes)}.`)
  })

  it('con dos, en plural', async () => {
    montar()
    tildar('Kiosco Norte')
    tildar('Almacén Sur')
    fireEvent.click(cobrar())
    const dialogo = (await screen.findByRole('button', { name: /Confirmar/ })).closest('[role="dialog"]')
    expect(dialogo).toHaveTextContent('Se van a registrar 2 pagos por')
    expect(dialogo).toHaveTextContent(`Fecha de las boletas: ${formatDate(hoy)}.`)
  })
})
