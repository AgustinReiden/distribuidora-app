/**
 * Contar antes de ver, bordes: la caja que ya se contó y se vuelve a abrir, la que contó otro mientras tanto y la
 * que cambió mientras se contaba.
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
const sinCifras = () => { for (const cifra of [/9\.000/, /10\.000/, /12\.000/, /Faltan \$/, /Sobran \$/]) expect(pantalla()).not.toMatch(cifra) }
const contado = () => screen.getByLabelText(/Efectivo contado/)
const yaConte = () => screen.getByRole('button', { name: 'Ya conté' })

afterEach(cleanup)

describe('ModalCerrarRendicion — la caja ya contada', () => {
  it('al volver a abrirla se ve, con lo contado puesto y trabado, y se puede cerrar', async () => {
    const { user, onConfirmar } = montar({ conteoPrevio: { contado: 9000, contado_primero: 8500 } })
    expect(pantalla()).toMatch(/9\.000/)
    expect(contado()).toBeDisabled()
    expect(pantalla()).toMatch(/Primero se contaron \$\s?8\.500/)
    await user.click(screen.getByRole('button', { name: 'Confirmar rendición' }))
    expect(onConfirmar).toHaveBeenCalled()
  })

  it('si la contó otro con la ventana abierta, pide el motivo y no muestra nada hasta guardarlo', async () => {
    const onContar = vi.fn()
      .mockRejectedValueOnce(new Error('Ya se habían contado $ 8.000,00: para cambiarlo, escribí el motivo'))
      .mockResolvedValueOnce({ contado: 8500, contado_primero: 8000, a_entregar: 9000 })
    const { user } = montar({ onContar })
    await user.type(contado(), '8500')
    await user.click(yaConte())
    await waitFor(() => expect(screen.getByLabelText(/Por qué/)).toBeInTheDocument())
    sinCifras()
    expect(yaConte()).toBeDisabled()
    await user.type(screen.getByLabelText(/Por qué/), 'Conté de nuevo')
    await user.click(yaConte())
    expect(onContar).toHaveBeenLastCalledWith(8500, 'Conté de nuevo')
    await waitFor(() => expect(pantalla()).toMatch(/Faltan \$\s?500/))
  })

  it('volviendo a contar no se puede cerrar con el número de antes, y «Dejarlo como estaba» lo repone', async () => {
    const { user } = montar({ conteoPrevio: { contado: 9000, contado_primero: 9000 } })
    await user.click(screen.getByRole('button', { name: 'Volver a contar' }))
    await user.clear(contado())
    await user.type(contado(), '1')
    expect(screen.getByRole('button', { name: /Confirmar rendición|Marcar disconformidad/ })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Dejarlo como estaba' }))
    expect(contado()).toHaveValue('9.000')
    expect(screen.getByRole('button', { name: 'Confirmar rendición' })).toBeEnabled()
  })

  it('si entró un cobro mientras se contaba, avisa que los números a la vista son de antes', async () => {
    const { user } = montar({ onContar: vi.fn().mockResolvedValue({ contado: 9000, contado_primero: 9000, a_entregar: 9700 }) })
    await user.type(contado(), '9000')
    await user.click(yaConte())
    await waitFor(() => expect(pantalla()).toMatch(/cambiaron mientras contabas/))
  })
})
