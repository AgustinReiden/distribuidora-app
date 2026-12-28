/**
 * Entrega y Pago Masivos: lo que se entrega es de la caja del chofer elegido, y lo ya entregado que se
 * cobra en la misma operación, de quien diga «Quién cobró». La confirmación nombra las dos cajas.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { fechaLocalISO, formatDate, sumarDiasAFechaISO } from '../../utils/formatters'
import type { PerfilDB } from '../../types'

const pedidos = [
  { id: '1', estado: 'asignado', estado_pago: 'pendiente', total: 1000, monto_pagado: 0, transportista_id: 'c-raul', cliente: { nombre_fantasia: 'Kiosco Norte', direccion: 'Calle 1' } },
  { id: '2', estado: 'asignado', estado_pago: 'pagado', total: 700, monto_pagado: 700, transportista_id: 'c-raul', cliente: { nombre_fantasia: 'Almacén Sur', direccion: 'Calle 2' } },
  { id: '3', estado: 'entregado', estado_pago: 'pendiente', total: 400, monto_pagado: 0, transportista_id: 'c-beto', cliente: { nombre_fantasia: 'Despensa Este', direccion: 'Calle 3' } },
]
const controladas = vi.hoisted(() => ({ de: [] as string[] }))
// La fecha mínima de cada caja: el día siguiente al último que se le cerró.
const minimas = vi.hoisted(() => ({ de: {} as Record<string, string> }))
vi.mock('../../hooks/queries/useUltimaFechaCajaCerradaQuery', () => ({
  useFechaMinimaPago: (activa: boolean, de?: string | null) => (activa ? minimas.de[de ?? ''] : undefined),
}))
vi.mock('../../hooks/queries', () => ({
  usePedidosParaEntregaYPagoQuery: () => ({ data: pedidos, isLoading: false }),
  useRendicionCerradaQuery: () => ({ data: false }),
  useControlRendicionCerradoQuery: (de: string | null) => ({ data: controladas.de.includes(de ?? '') }),
}))

import ModalEntregaYPagoMasivos from './ModalEntregaYPagoMasivos'

const PERSONAS = [{ id: 'yo', nombre: 'Ana' }, { id: 'c-raul', nombre: 'Raúl' }, { id: 'c-beto', nombre: 'Beto' }]
const CHOFERES = PERSONAS.slice(1) as unknown as PerfilDB[]

function montar() {
  const onConfirm = vi.fn().mockResolvedValue(undefined)
  render(<ModalEntregaYPagoMasivos transportistas={CHOFERES} onConfirm={onConfirm} onClose={vi.fn()} guardando={false} isAdmin
    quienesCobran={PERSONAS} yoId="yo" />)
  const [chofer, forma] = screen.getAllByRole('combobox')
  fireEvent.change(chofer, { target: { value: 'c-raul' } })
  fireEvent.change(forma, { target: { value: 'efectivo' } })
  return onConfirm
}
const boton = () => screen.getByRole('button', { name: /Entregar y registrar pago/ })
const quien = () => screen.queryByLabelText(/quién cobró/i) as HTMLSelectElement | null

afterEach(() => { cleanup(); controladas.de = []; minimas.de = {} })

describe('ModalEntregaYPagoMasivos · quién cobró lo ya entregado', () => {
  it('sólo entregas: no pregunta quién cobró, es del chofer que entrega', () => {
    montar()
    fireEvent.click(screen.getByText('Kiosco Norte'))
    expect(quien()).toBeNull()
    expect(boton()).toBeEnabled()
  })

  it('entrega Raúl y la ya entregada es de Beto: hay que elegir, y la confirmación nombra las dos cajas', async () => {
    const onConfirm = montar()
    fireEvent.click(screen.getByText('Kiosco Norte'))
    fireEvent.click(screen.getByText('Despensa Este'))
    expect(boton()).toBeDisabled()
    fireEvent.change(quien() as HTMLSelectElement, { target: { value: 'c-beto' } })
    fireEvent.click(boton())
    const confirmar = await screen.findByRole('button', { name: /Confirmar/ })
    expect(document.body).toHaveTextContent(/caja de Raúl/)
    expect(document.body).toHaveTextContent(/caja de Beto/)
    fireEvent.click(confirmar)
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith(
      'c-raul', 'efectivo', { idsEntregar: ['1'], idsCobrar: ['3'] }, fechaLocalISO(), 'c-beto'))
  })
  describe('una fecha futura tipeada', () => {
    const manana = sumarDiasAFechaISO(fechaLocalISO(), 1)
    const fecha = (dia: string) => fireEvent.change(document.getElementById('fecha-entrega-y-pago') as HTMLInputElement, { target: { value: dia } })

    it('con sólo cobros va en rojo, no promete ninguna caja y no deja guardar', () => {
      montar()
      fireEvent.click(screen.getByText('Despensa Este'))
      expect(screen.getByText(/Entra en la caja de Beto del/)).toBeInTheDocument()
      fecha(manana)
      expect(screen.getByRole('alert')).toHaveTextContent(`La fecha del pago (${formatDate(manana)}) no puede ser posterior a hoy.`)
      expect(screen.queryByText(/Entra en/)).toBeNull()
      expect(boton()).toBeDisabled()
      expect(boton().parentElement?.parentElement).toHaveTextContent('Revisá la fecha')
      fecha(fechaLocalISO())
      expect(boton()).toBeEnabled()
    })

    it('con entregas tampoco promete la caja de ese día', () => {
      montar()
      fireEvent.click(screen.getByText('Kiosco Norte'))
      fireEvent.click(screen.getByText('Despensa Este'))
      fireEvent.change(quien() as HTMLSelectElement, { target: { value: 'c-beto' } })
      fecha(manana)
      expect(boton()).toBeDisabled()
      expect(screen.queryByText(/Entra en/)).toBeNull()
    })
  })

  describe('con la caja cerrada', () => {
    const hoy = fechaLocalISO()
    const ayer = sumarDiasAFechaISO(hoy, -1)
    const fecha = (dia: string) => fireEvent.change(document.getElementById('fecha-entrega-y-pago') as HTMLInputElement, { target: { value: dia } })

    it('la de quien cobró las ya entregadas: el admin tampoco entrega a medias, y puede pasarlo a otra persona', () => {
      minimas.de = { 'c-beto': sumarDiasAFechaISO(hoy, 1) }
      montar()
      fireEvent.click(screen.getByText('Kiosco Norte'))
      fireEvent.click(screen.getByText('Despensa Este'))
      fireEvent.change(quien() as HTMLSelectElement, { target: { value: 'c-beto' } })
      expect(boton()).toBeDisabled()
      expect(screen.getByRole('alert')).toHaveTextContent(`La caja de Beto está cerrada hasta el ${formatDate(hoy)}`)
      fireEvent.change(quien() as HTMLSelectElement, { target: { value: '' } })
      expect(boton()).toBeEnabled()
    })

    it('con sólo cobros el admin tampoco lo manda: no lo deja confirmar algo que se va a rechazar', () => {
      minimas.de = { 'c-beto': sumarDiasAFechaISO(hoy, 1) }
      montar()
      fireEvent.click(screen.getByText('Despensa Este'))
      expect(quien()?.value).toBe('c-beto')
      expect(boton()).toBeDisabled()
      expect(screen.getAllByRole('alert')).toHaveLength(1)
      expect(document.body.textContent?.match(/La caja de Beto está cerrada hasta/g)).toHaveLength(1)
      expect(boton().parentElement?.parentElement).toHaveTextContent('La caja de Beto está cerrada: el cobro se rechazaría')
      fireEvent.change(quien() as HTMLSelectElement, { target: { value: '' } })
      expect(boton()).toBeEnabled()
    })

    it('la del chofer que entrega, por un día posterior: su cobro se rechazaría y no se manda', () => {
      minimas.de = { 'c-raul': hoy }
      montar()
      fecha(sumarDiasAFechaISO(hoy, -3))
      fireEvent.click(screen.getByText('Kiosco Norte'))
      expect(boton()).toBeDisabled()
      expect(screen.getByRole('alert')).toHaveTextContent(`La caja de Raúl está cerrada hasta el ${formatDate(ayer)}`)
      fecha(hoy)
      expect(boton()).toBeEnabled()
    })

    it('una entrega sin nada que cobrar sólo mira el día de la entrega', () => {
      minimas.de = { 'c-raul': hoy }
      montar()
      fecha(sumarDiasAFechaISO(hoy, -3))
      fireEvent.click(screen.getByText('Almacén Sur'))
      expect(boton()).toBeEnabled()
      controladas.de = ['c-raul']
      fecha(sumarDiasAFechaISO(hoy, -2))
      expect(boton()).toBeDisabled()
      expect(screen.getByRole('alert')).toHaveTextContent(/esta entrega la reabriría/)
    })

    it('la del chofer, cerrada hasta hoy: un solo aviso, que no manda a cambiar quién cobró ni a una fecha que no existe', () => {
      minimas.de = { 'c-raul': sumarDiasAFechaISO(hoy, 1) }
      montar()
      fireEvent.click(screen.getByText('Kiosco Norte'))
      fireEvent.click(screen.getByText('Despensa Este'))
      for (const persona of ['c-raul', '']) {
        fireEvent.change(quien() as HTMLSelectElement, { target: { value: persona } })
        expect(boton()).toBeDisabled()
        const avisos = screen.getAllByRole('alert')
        expect(avisos).toHaveLength(1)
        expect(avisos[0]).toHaveTextContent(`La caja de Raúl está cerrada hasta el ${formatDate(hoy)}`)
        expect(avisos[0]).toHaveTextContent('Para marcar esa entrega hay que reabrir esa caja.')
        expect(avisos[0]).not.toHaveTextContent(/quién cobró|fecha posterior/i)
        // Al lado del botón, sin subir.
        expect(boton().parentElement?.parentElement).toHaveTextContent('La caja de Raúl está cerrada: no se puede marcar la entrega')
      }
    })

    it('con las entregas frenadas y quién cobró sin elegir, al lado del botón va lo que frena las entregas', () => {
      minimas.de = { 'c-raul': sumarDiasAFechaISO(hoy, 1) }
      montar()
      fireEvent.click(screen.getByText('Kiosco Norte'))
      fireEvent.click(screen.getByText('Despensa Este'))
      // Elegir quién cobró no destraba: no se lo manda a hacer eso.
      const pie = boton().parentElement?.parentElement
      expect(pie).toHaveTextContent('La caja de Raúl está cerrada: no se puede marcar la entrega')
      expect(pie).not.toHaveTextContent('Elegí quién cobró')
    })

    it('si la cerrada es la de quien cobró y es el chofer, «Quién cobró» no lo vuelve a contar', () => {
      minimas.de = { 'c-raul': sumarDiasAFechaISO(hoy, 1) }
      montar()
      fireEvent.click(screen.getByText('Kiosco Norte'))
      fireEvent.click(screen.getByText('Despensa Este'))
      fireEvent.change(quien() as HTMLSelectElement, { target: { value: 'c-raul' } })
      expect(document.body.textContent?.match(/La caja de Raúl está cerrada hasta/g)).toHaveLength(1)
    })
  })
})
