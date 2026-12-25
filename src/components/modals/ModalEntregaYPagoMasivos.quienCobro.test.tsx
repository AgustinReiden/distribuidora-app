/**
 * Entrega y Pago Masivos: lo que se entrega es de la caja del chofer elegido, y lo ya entregado que se
 * cobra en la misma operación, de quien diga «Quién cobró». La confirmación nombra las dos cajas.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { fechaLocalISO } from '../../utils/formatters'
import type { PerfilDB } from '../../types'

const pedidos = [
  { id: '1', estado: 'asignado', estado_pago: 'pendiente', total: 1000, monto_pagado: 0, transportista_id: 'c-raul', cliente: { nombre_fantasia: 'Kiosco Norte', direccion: 'Calle 1' } },
  { id: '3', estado: 'entregado', estado_pago: 'pendiente', total: 400, monto_pagado: 0, transportista_id: 'c-beto', cliente: { nombre_fantasia: 'Despensa Este', direccion: 'Calle 3' } },
]
vi.mock('../../hooks/queries', () => ({
  usePedidosParaEntregaYPagoQuery: () => ({ data: pedidos, isLoading: false }),
  useRendicionCerradaQuery: () => ({ data: false }),
  useControlRendicionCerradoQuery: () => ({ data: false }),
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

afterEach(cleanup)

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
})
