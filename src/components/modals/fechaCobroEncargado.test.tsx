/**
 * El encargado carga cobros de hasta 3 días atrás (decisión del dueño, 29/12/2026): las cuatro ventanas de
 * cobro con la misma regla. El número es de la sucursal (`diasAtrasCobro`); sin él, sólo hoy, como el
 * chofer y el preventista. El admin elige cualquier fecha, como siempre.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentProps, ReactElement } from 'react'
import { fechaLocalISO, sumarDiasAFechaISO } from '../../utils/formatters'

// A mitad de mes: «Pagos masivos» abre desde el 1°, y la boleta de hace 3 días no se veía los días 1, 2 y 3.
vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-15T15:00:00Z') })

const hoy = fechaLocalISO()
const atras = (n: number) => sumarDiasAFechaISO(hoy, -n)
const boleta = {
  id: '1', cliente_id: '303', estado: 'entregado', estado_pago: 'pendiente', total: 1000, monto_pagado: 0, fecha: atras(3),
  transportista_id: 'c-raul', cliente: { nombre_fantasia: 'Kiosco Norte', direccion: 'Calle 1' },
}
vi.mock('../../lib/supabase', () => ({ supabase: {}, setSucursalHeader: vi.fn(), getSucursalHeader: () => 1 }))
vi.mock('../../hooks/useCajaDelCobro', () => {
  const abierta = { estado: 'abierta', cerradaHasta: null, controladaEseDia: false }
  return { useCajaDelCobro: () => abierta }
})
vi.mock('../../hooks/queries/useUltimaFechaCajaCerradaQuery', () => ({
  useFechaMinimaPago: () => undefined,
  useFechasMinimasPorCobrador: () => new Map(),
}))
vi.mock('../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  usePedidosNoPagadosQuery: () => ({ data: [boleta], isLoading: false }),
  usePedidosParaEntregaYPagoQuery: () => ({ data: [boleta], isLoading: false }),
  useRendicionCerradaQuery: () => ({ data: false }),
  useControlRendicionCerradoQuery: () => ({ data: false }),
}))

import ModalPagoPedido from './ModalPagoPedido'
import ModalRegistrarPago from './ModalRegistrarPago'
import ModalPagosMasivos from './ModalPagosMasivos'
import ModalEntregaYPagoMasivos from './ModalEntregaYPagoMasivos'
import { fijarUsuarioRequestIds } from '../../utils/requestIdPersistente'

const PERSONAS = [{ id: 'yo', nombre: 'Ana' }, { id: 'c-raul', nombre: 'Raúl' }]

/** Quién mira la ventana: el encargado (con el número de la sucursal), quien no es de la oficina, o el admin. */
type Rol = { isAdmin?: boolean; isEncargado?: boolean; diasAtrasCobro?: number }
const ENCARGADO: Rol = { isAdmin: false, isEncargado: true, diasAtrasCobro: 3 }

type Ventana = {
  nombre: string
  abrir: (rol: Rol, confirmar: ReturnType<typeof vi.fn>) => ReactElement
  cobrar: () => Promise<void>
}
const texto = (re: RegExp | string) => screen.getByRole('button', { name: re })
const confirmar = async () => fireEvent.click(await screen.findByRole('button', { name: /^(Sí, )?Confirmar/ }))
const props = <T,>(p: Record<string, unknown>) => p as T

const VENTANAS: Ventana[] = [
  {
    nombre: 'Registrar pago de una boleta',
    abrir: ({ isAdmin, diasAtrasCobro }, onConfirmar) => <ModalPagoPedido {...props<ComponentProps<typeof ModalPagoPedido>>({
      pedido: boleta, pagosPrevios: [], onConfirmar, onClose: vi.fn(), guardando: false,
      quienesCobran: PERSONAS, yoId: 'yo', isAdmin, diasAtrasCobro,
    })} />,
    cobrar: async () => { fireEvent.click(texto('Registrar pago')) },
  },
  {
    nombre: 'Registrar pago desde la ficha',
    abrir: ({ isAdmin, diasAtrasCobro }, onConfirmar) => <ModalRegistrarPago {...props<ComponentProps<typeof ModalRegistrarPago>>({
      cliente: { id: '303', nombre_fantasia: 'Kiosco Norte' }, saldoPendiente: 1000, pedidos: [boleta],
      onClose: vi.fn(), onConfirmar, quienesCobran: PERSONAS, yoId: 'yo', isAdmin, diasAtrasCobro,
    })} />,
    cobrar: async () => {
      const selects = screen.getAllByRole('combobox')
      const deLaBoleta = selects.find(s => s.querySelector('option[value="1"]')) as HTMLElement
      fireEvent.change(deLaBoleta, { target: { value: '1' } })
      fireEvent.change(screen.getByPlaceholderText(/0[.,]00/), { target: { value: '1000' } })
      fireEvent.click(texto('Registrar'))
    },
  },
  {
    nombre: 'Pagos masivos',
    abrir: ({ isAdmin, isEncargado, diasAtrasCobro }, onConfirm) => <ModalPagosMasivos {...props<ComponentProps<typeof ModalPagosMasivos>>({
      onConfirm, onClose: vi.fn(), guardando: false, isAdmin, isEncargado, diasAtrasCobro, quienesCobran: PERSONAS, yoId: 'yo',
    })} />,
    cobrar: async () => {
      fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: 'efectivo' } })
      fireEvent.click(screen.getByText('Kiosco Norte'))
      fireEvent.click(texto('Marcar como Pagados'))
      await confirmar()
    },
  },
  {
    nombre: 'Entrega y pago masivos',
    abrir: ({ isAdmin, isEncargado, diasAtrasCobro }, onConfirm) => <ModalEntregaYPagoMasivos {...props<ComponentProps<typeof ModalEntregaYPagoMasivos>>({
      transportistas: [PERSONAS[1]], onConfirm, onClose: vi.fn(), guardando: false,
      isAdmin, isEncargado, diasAtrasCobro, quienesCobran: PERSONAS, yoId: 'yo',
    })} />,
    cobrar: async () => {
      const [chofer, forma] = screen.getAllByRole('combobox')
      fireEvent.change(chofer, { target: { value: 'c-raul' } })
      fireEvent.change(forma, { target: { value: 'efectivo' } })
      fireEvent.click(screen.getByText('Kiosco Norte'))
      fireEvent.click(texto(/Entregar y registrar pago|Registrar pago/))
      await confirmar()
    },
  },
]
const campo = () => {
  const campos = [...document.querySelectorAll<HTMLInputElement>('input[type="date"]')]
  return campos.find(c => /fecha.*pago|pago.*fecha/i.test(`${c.id} ${c.labels?.[0]?.textContent ?? ''}`)) ?? campos[0]
}

beforeEach(() => { fijarUsuarioRequestIds('yo') })
afterEach(() => { cleanup(); window.localStorage.clear() })

describe.each(VENTANAS)('$nombre · la fecha del cobro', ({ abrir, cobrar }) => {
  it('el encargado elige de hoy a 3 días atrás, y el cobro va con esa fecha', async () => {
    const onConfirmar = vi.fn().mockResolvedValue({})
    render(abrir(ENCARGADO, onConfirmar))
    expect(campo()).toBeEnabled()
    expect(campo().value).toBe(hoy)
    expect(campo().min).toBe(atras(3))
    expect(campo().max).toBe(hoy)
    fireEvent.change(campo(), { target: { value: atras(3) } })
    await cobrar()
    await waitFor(() => expect(onConfirmar).toHaveBeenCalledTimes(1))
    expect(JSON.stringify(onConfirmar.mock.calls[0])).toContain(atras(3))
  })

  it('4 días atrás va en rojo, dice hasta cuántos puede y no cobra', () => {
    const onConfirmar = vi.fn()
    render(abrir(ENCARGADO, onConfirmar))
    fireEvent.change(campo(), { target: { value: atras(4) } })
    expect(campo()).toHaveAttribute('aria-invalid', 'true')
    expect(document.body).toHaveTextContent(/hasta 3 días atrás/i)
    expect(onConfirmar).not.toHaveBeenCalled()
  })

  it('quien no es de la oficina sigue cobrando sólo con la fecha de hoy', () => {
    render(abrir({ isAdmin: false, isEncargado: true, diasAtrasCobro: 0 }, vi.fn()))
    expect(campo()).toBeDisabled()
    expect(campo().value).toBe(hoy)
  })

  it('el admin sigue sin ese tope', () => {
    render(abrir({ isAdmin: true, diasAtrasCobro: 3 }, vi.fn()))
    fireEvent.change(campo(), { target: { value: atras(20) } })
    expect(campo()).toBeEnabled()
    expect(document.body).not.toHaveTextContent(/hasta 3 días atrás/i)
  })
})
