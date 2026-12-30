/**
 * Al cerrar la caja primero se cuenta y después se ve cuánto tenía que haber (decisión del dueño, 29/12/2026),
 * en la sucursal que lo prendió. Cobrado en efectivo $ 10.000, un gasto de $ 1.000: tiene que haber $ 9.000.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

vi.mock('../../hooks/queries/usePersonalQuery', () => ({ useEmpleadosParaElegirQuery: () => ({ data: [] }) }))
vi.mock('../../hooks/usePropsModalGasto', () => ({
  usePropsModalGasto: () => ({
    rubros: [{ id: 1, nombre: 'Combustible', grupo: 'vehiculos' }], vehiculos: [], sucursalActual: { id: 1, nombre: 'Centro' },
    sucursalesUsuario: [], sucursalesActivas: [], esAdmin: true, usuarioId: 'u-admin', tieneTodasLasSucursales: false, onCrearRubro: undefined,
  }),
}))
vi.mock('./ModalGasto', () => ({ default: () => null }))

import ModalCerrarRendicion, { type ModalCerrarRendicionProps } from './ModalCerrarRendicion'

const GASTO = {
  id: 7, sucursal_id: 1, compartido: false, fecha: '2026-12-28', rubro_id: 1, monto_total: 1000, comprobante: 'ticket', neto: 1000,
  costo: 1000, iva: 0, mes_imputado: '2026-12-01', repartir_meses: 1, mes_fin: '2026-12-01', origen_pago: 'rendicion',
  rendicion_transportista_id: 'tr-1', rendicion_fecha: '2026-12-28', creado_por: 'u-admin', anulado_at: null,
  created_at: '2026-12-28T10:00:00Z', updated_at: '2026-12-28T10:00:00Z', rubro: { id: 1, nombre: 'Combustible', grupo: 'vehiculos' }, vehiculo: null,
}

function montar(over: Record<string, unknown> = {}) {
  const onConfirmar = vi.fn().mockResolvedValue(undefined)
  const onContar = vi.fn((contado: number) => Promise.resolve({ contado, contado_primero: 8500, a_entregar: 9000 }))
  const props = {
    fecha: '2026-12-28', transportistaId: 'tr-1', transportistaNombre: 'Raúl', totalCobrado: 12000, totalEntregado: 12000,
    totalEntregas: 12000, totalCtasCte: 0, totalEfectivo: 10000, gastos: [GASTO], guardando: false, onConfirmar, onClose: vi.fn(),
    cobrosVistos: { efectivo: 10000, transferencia: 2000, cheque: 0, cuenta_corriente: 0, tarjeta: 0, otros: 0, entregas: 12000 },
    contarAntesDeVer: true, onContar, ...over,
  }
  render(<ModalCerrarRendicion {...(props as unknown as ModalCerrarRendicionProps)} />)
  return { onConfirmar, onContar, user: userEvent.setup() }
}
const pantalla = () => document.body.textContent ?? ''
/** Ninguna cifra de la que se saque cuánto tenía que haber: ni el resultado, ni el efectivo, ni el total. */
const sinCifras = () => { for (const cifra of [/9\.000/, /10\.000/, /12\.000/, /Faltan \$/, /Sobran \$/]) expect(pantalla()).not.toMatch(cifra) }
const contado = () => screen.getByLabelText(/Efectivo contado/)
const yaConte = () => screen.getByRole('button', { name: 'Ya conté' })

afterEach(cleanup)

describe('ModalCerrarRendicion — contar antes de ver', () => {
  it('al abrir no muestra cuánto tiene que haber, ni de dónde sacarlo, y no deja cerrar', () => {
    montar()
    sinCifras()
    expect(screen.queryByRole('button', { name: /Confirmar rendición|Marcar disconformidad/ })).toBeNull()
  })

  it('mientras se escribe tampoco', async () => {
    const { user, onContar } = montar()
    await user.type(contado(), '8500')
    sinCifras()
    expect(onContar).not.toHaveBeenCalled()
  })

  it('con «Ya conté» guarda lo contado y recién ahí muestra $ 9.000 y que faltan $ 500', async () => {
    const { user, onContar } = montar()
    await user.type(contado(), '8500')
    await user.click(yaConte())
    expect(onContar.mock.calls[0][0]).toBe(8500)
    await waitFor(() => expect(pantalla()).toMatch(/9\.000/))
    expect(pantalla()).toMatch(/Faltan \$\s?500/)
  })

  it('después de ver, lo contado no se cambia así nomás: «Volver a contar» pide el motivo y queda el primero', async () => {
    const { user, onContar } = montar()
    await user.type(contado(), '8500')
    await user.click(yaConte())
    await waitFor(() => expect(pantalla()).toMatch(/9\.000/))
    expect(contado()).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Volver a contar' }))
    await user.clear(contado())
    await user.type(contado(), '9000')
    expect(yaConte()).toBeDisabled()
    await user.type(screen.getByLabelText(/Por qué/), 'Había un billete doblado')
    await user.click(yaConte())
    expect(onContar).toHaveBeenLastCalledWith(9000, 'Había un billete doblado')
    await waitFor(() => expect(pantalla()).toMatch(/Primero se contaron \$\s?8\.500/))
  })

  it('si no se pudo guardar lo contado, no muestra nada', async () => {
    const { user } = montar({ onContar: vi.fn().mockRejectedValue(new Error('Sin conexión')) })
    await user.type(contado(), '8500')
    await user.click(yaConte())
    await waitFor(() => expect(pantalla()).toMatch(/Sin conexión/))
    sinCifras()
  })

  it('en la sucursal que no lo prendió, la ventana sigue como hoy', () => {
    montar({ contarAntesDeVer: false })
    expect(pantalla()).toMatch(/9\.000/)
    expect(screen.queryByRole('button', { name: 'Ya conté' })).toBeNull()
  })
})
