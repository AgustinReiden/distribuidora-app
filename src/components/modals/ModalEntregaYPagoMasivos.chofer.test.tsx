/**
 * 04-2 (auditoría del 22/12/2026): «Entrega y Pago Masivos» dice de qué chofer es cada boleta.
 *
 * La lista mezcla las boletas de todos los choferes y las que no salieron, y al confirmar pasan
 * todas al chofer elegido (`marcar_entrega_y_pago_masivo` les pone ese transportista). Cada renglón
 * muestra quién la lleva y la confirmación dice cuántas cambian de chofer. Avisa, no frena.
 *
 * El nombre sale de la lista de choferes que la ventana ya recibe por props: pedirlo a `perfiles`
 * junto con las boletas haría que un fallo de esa consulta tire la lista de cobro (H2 de C7).
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { fechaLocalISO } from '../../utils/formatters'
import type { PerfilDB } from '../../types'

const m = vi.hoisted(() => ({ pedidos: [] as unknown[] }))
vi.mock('../../hooks/queries/useUltimaFechaCajaCerradaQuery', () => ({ useFechaMinimaPago: () => undefined }))
vi.mock('../../hooks/queries', () => ({
  usePedidosParaEntregaYPagoQuery: () => ({ data: m.pedidos, isLoading: false }),
  useRendicionCerradaQuery: () => ({ data: false }),
  useControlRendicionCerradoQuery: () => ({ data: false }),
}))

import ModalEntregaYPagoMasivos from './ModalEntregaYPagoMasivos'

const CHOFERES = [
  { id: 'c-raul', nombre: 'Raúl' },
  { id: 'c-carlos', nombre: 'Carlos' },
  { id: 'c-ana', nombre: 'Ana' },
] as unknown as PerfilDB[]

const boleta = (id: string, transportista_id: string | null, extra: Record<string, unknown> = {}) => ({
  id, transportista_id, estado: 'asignado', estado_pago: 'pendiente', total: 1000, monto_pagado: 0,
  cliente: { nombre_fantasia: `Kiosco ${id}`, direccion: `Calle ${id}` }, ...extra,
})

function montar(pedidos: unknown[], { transportistas = CHOFERES, chofer = 'c-raul' } = {}) {
  m.pedidos = pedidos
  const onConfirm = vi.fn().mockResolvedValue(undefined)
  render(
    <ModalEntregaYPagoMasivos transportistas={transportistas} onConfirm={onConfirm} onClose={vi.fn()} guardando={false} isAdmin />,
  )
  const [selectorChofer, forma] = screen.getAllByRole('combobox')
  if (chofer) fireEvent.change(selectorChofer, { target: { value: chofer } })
  fireEvent.change(forma, { target: { value: 'efectivo' } })
  return onConfirm
}

const renglon = (id: string): HTMLElement => screen.getByText(`#${id}`).closest('label') as HTMLElement
const tildarTodas = () => fireEvent.click(screen.getByLabelText(/Seleccionar todos/))
/** El texto de la confirmación, ya abierta. */
async function confirmacion(): Promise<string> {
  fireEvent.click(screen.getByRole('button', { name: /Entregar y registrar pago/ }))
  return (await screen.findByText(/Se va a /)).parentElement?.textContent ?? ''
}

beforeEach(() => { m.pedidos = [] })

describe('Entrega y Pago Masivos · el chofer en cada renglón (04-2)', () => {
  it('el renglón dice qué chofer lleva la boleta', () => {
    montar([boleta('101', 'c-carlos'), boleta('102', 'c-ana')])
    expect(renglon('101')).toHaveTextContent('Carlos')
    expect(renglon('102')).toHaveTextContent('Ana')
    expect(renglon('101')).not.toHaveTextContent('Ana')
  })

  it('la boleta que no lleva nadie dice «Sin chofer»', () => {
    montar([boleta('103', null, { estado: 'pendiente' }), boleta('101', 'c-carlos')])
    expect(renglon('103')).toHaveTextContent('Sin chofer')
    expect(renglon('101')).not.toHaveTextContent('Sin chofer')
  })

  it('la boleta ya entregada, que sólo se cobra, también dice quién la llevó', () => {
    montar([boleta('104', 'c-carlos', { estado: 'entregado' })])
    expect(renglon('104')).toHaveTextContent('Carlos')
  })

  it('si el chofer no está en la lista (dado de baja), dice «Otro chofer» y no «Sin chofer»', () => {
    montar([boleta('105', 'c-de-baja')])
    expect(renglon('105')).toHaveTextContent('Otro chofer')
    expect(renglon('105')).not.toHaveTextContent('Sin chofer')
  })

  it('sin la lista de choferes, las boletas se siguen viendo', () => {
    montar([boleta('101', 'c-carlos'), boleta('103', null)], { transportistas: [], chofer: '' })
    expect(renglon('101')).toHaveTextContent('Kiosco 101')
    expect(renglon('103')).toHaveTextContent('Kiosco 103')
    expect(screen.getByLabelText(/Seleccionar todos/)).toBeInTheDocument()
  })
})

describe('Entrega y Pago Masivos · la confirmación dice cuáles cambian de chofer (04-2)', () => {
  it('«2 boletas eran de Carlos y pasan a Raúl»', async () => {
    montar([boleta('101', 'c-carlos'), boleta('102', 'c-carlos'), boleta('106', 'c-raul')])
    tildarTodas()
    expect(await confirmacion()).toContain('2 boletas eran de Carlos y pasan a Raúl')
  })

  it('una sola va en singular: «1 boleta era de Carlos y pasa a Raúl»', async () => {
    montar([boleta('101', 'c-carlos'), boleta('106', 'c-raul')])
    tildarTodas()
    expect(await confirmacion()).toContain('1 boleta era de Carlos y pasa a Raúl')
  })

  it('con boletas de dos choferes, dice cuántas eran de cada uno', async () => {
    montar([boleta('101', 'c-carlos'), boleta('102', 'c-carlos'), boleta('107', 'c-ana')])
    tildarTodas()
    const texto = await confirmacion()
    expect(texto).toContain('2 boletas eran de Carlos y pasan a Raúl')
    expect(texto).toContain('1 boleta era de Ana y pasa a Raúl')
  })

  it('la de un chofer que no está en la lista también se avisa: «era de otro chofer»', async () => {
    montar([boleta('105', 'c-de-baja')])
    tildarTodas()
    expect(await confirmacion()).toContain('1 boleta era de otro chofer y pasa a Raúl')
  })

  it('no cuenta las que no tenían chofer ni las que ya eran del elegido', async () => {
    montar([boleta('103', null, { estado: 'pendiente' }), boleta('106', 'c-raul'), boleta('101', 'c-carlos')])
    tildarTodas()
    const texto = await confirmacion()
    expect(texto).toContain('1 boleta era de Carlos y pasa a Raúl')
    expect(texto.match(/pasan? a Raúl/g)).toHaveLength(1)
  })

  it('no cuenta la ya entregada: sólo se cobra y sigue siendo de quien la entregó', async () => {
    montar([boleta('101', 'c-carlos'), boleta('104', 'c-carlos', { estado: 'entregado' })])
    tildarTodas()
    expect(await confirmacion()).toContain('1 boleta era de Carlos y pasa a Raúl')
  })

  it('no cuenta el vale blanco: la entrega masiva lo saltea y sigue siendo de su chofer', async () => {
    montar([
      boleta('101', 'c-carlos'),
      boleta('108', 'c-carlos', { tipo_factura: 'VB', estado_pago: 'pagado', monto_pagado: 1000 }),
      boleta('109', 'c-ana', { tipo_factura: 'VB', estado_pago: 'pagado', monto_pagado: 1000 }),
    ])
    tildarTodas()
    const texto = await confirmacion()
    expect(texto).toContain('1 boleta era de Carlos y pasa a Raúl')
    expect(texto).not.toContain('Ana')
  })

  it('no cuenta la que quedó escondida por el buscador', async () => {
    montar([boleta('101', 'c-carlos'), boleta('107', 'c-ana')])
    tildarTodas()
    fireEvent.change(screen.getByPlaceholderText(/Buscar por cliente/), { target: { value: 'kiosco 101' } })
    const texto = await confirmacion()
    expect(texto).toContain('1 boleta era de Carlos y pasa a Raúl')
    expect(texto).not.toContain('Ana')
  })

  it('si ninguna cambia de chofer, no dice nada de más', async () => {
    montar([boleta('103', null, { estado: 'pendiente' }), boleta('106', 'c-raul')])
    tildarTodas()
    const texto = await confirmacion()
    expect(texto).toContain('entregar 2 pedidos por Raúl')
    expect(texto).not.toMatch(/pasan? a|eran? de/)
  })

  it('avisa y no frena: al confirmar van todas, con el chofer elegido', async () => {
    const onConfirm = montar([
      boleta('101', 'c-carlos'), boleta('103', null, { estado: 'pendiente' }),
      boleta('106', 'c-raul'), boleta('104', 'c-carlos', { estado: 'entregado' }),
    ])
    tildarTodas()
    await confirmacion()
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar' }))
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1))
    expect(onConfirm).toHaveBeenCalledWith(
      'c-raul', 'efectivo', { idsEntregar: ['101', '103', '106'], idsCobrar: ['104'] }, fechaLocalISO(),
    )
  })
})
