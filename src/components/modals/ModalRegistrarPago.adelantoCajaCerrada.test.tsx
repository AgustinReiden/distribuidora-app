/** #1853: un adelanto de sueldo con la caja de quien lo carga cerrada ese día se avisa antes de tocar, no al rechazarlo el server. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { fechaLocalISO, sumarDiasAFechaISO } from '../../utils/formatters'

const hoy = fechaLocalISO()
/** De quién está cerrada la caja de hoy. */
const cerrada = vi.hoisted(() => ({ de: '' }))
vi.mock('../../lib/supabase', () => ({ supabase: {}, setSucursalHeader: vi.fn(), getSucursalHeader: () => 1 }))
vi.mock('../../hooks/queries/useUltimaFechaCajaCerradaQuery', () => ({
  useFechaMinimaPago: (activa: boolean, de?: string | null) => (activa && de && de === cerrada.de ? sumarDiasAFechaISO(hoy, 1) : undefined),
  useFechasMinimasPorCobrador: () => new Map(),
}))
vi.mock('../../hooks/queries', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useRendicionCerradaQuery: (_f: string, activa: boolean, de?: string | null) => ({ data: activa && !!de && de === cerrada.de }),
  useControlRendicionCerradoQuery: () => ({ data: false }),
}))

import ModalRegistrarPago, { type ModalRegistrarPagoProps } from './ModalRegistrarPago'
import { fijarUsuarioRequestIds } from '../../utils/requestIdPersistente'

function montarConAdelanto() {
  const props = {
    cliente: { id: '1', nombre_fantasia: 'Empleado' }, saldoPendiente: 1000, onClose: vi.fn(), onConfirmar: vi.fn(),
    pedidos: [{ id: '5', cliente_id: '1', estado_pago: 'pendiente', total: 1000, monto_pagado: 0, transportista_id: 'c-raul' }],
    permitirAdelantoSueldo: true, clienteEsEmpleado: true, isAdmin: true, yoId: 'yo',
    quienesCobran: [{ id: 'yo', nombre: 'Ana' }, { id: 'c-raul', nombre: 'Raúl' }],
  }
  render(<ModalRegistrarPago {...(props as unknown as ModalRegistrarPagoProps)} />)
  const deLaBoleta = screen.getAllByRole('combobox').find(s => s.querySelector('option[value="5"]')) as HTMLElement
  fireEvent.change(deLaBoleta, { target: { value: '5' } })
  fireEvent.click(screen.getByText('Adelanto de sueldo'))
  fireEvent.change(screen.getByPlaceholderText(/0[.,]00/), { target: { value: '1000' } })
}
const registrar = () => screen.getByRole('button', { name: 'Registrar' })

beforeEach(() => { fijarUsuarioRequestIds('yo') })
afterEach(() => { cleanup(); cerrada.de = ''; window.localStorage.clear() })

describe('ModalRegistrarPago · adelanto de sueldo con la caja cerrada (#1853)', () => {
  it('con la caja propia cerrada lo dice y no deja registrar', () => {
    cerrada.de = 'yo'
    montarConAdelanto()
    expect(registrar()).toBeDisabled()
    expect(document.body).toHaveTextContent(/Tu caja está cerrada/)
  })
  it('la caja cerrada del chofer no lo frena: el adelanto no es de su caja', () => {
    cerrada.de = 'c-raul'
    montarConAdelanto()
    expect(registrar()).toBeEnabled()
  })
  it('con la caja abierta se registra como siempre', () => {
    montarConAdelanto()
    expect(registrar()).toBeEnabled()
  })
})
