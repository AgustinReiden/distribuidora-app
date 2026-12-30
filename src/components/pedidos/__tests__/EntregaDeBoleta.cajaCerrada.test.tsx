/**
 * #1853: entregar una boleta que ya está pagada con la rendición de ese día cerrada se avisa antes de tocar. Y la
 * ventana de cobro recibe hasta cuántos días atrás cobra el encargado (el chofer, sólo hoy).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { fechaLocalISO, sumarDiasAFechaISO } from '../../../utils/formatters'
import type { PedidoDB } from '../../../types'

const hoy = fechaLocalISO()
const ayer = sumarDiasAFechaISO(hoy, -1)
const est = vi.hoisted(() => ({ cerrado: '', encargado: true, cambiarEstado: vi.fn(), completar: vi.fn() }))
vi.mock('@tanstack/react-query', async (o) => ({ ...(await o<Record<string, unknown>>()), useQueryClient: () => ({ invalidateQueries: vi.fn() }) }))
vi.mock('../../../hooks/queries', () => ({
  useCambiarEstadoMutation: () => ({ mutateAsync: est.cambiarEstado }),
  useCompletarCambioParadaMutation: () => ({ mutateAsync: est.completar }),
  useTransportistasQuery: () => ({ data: [{ id: 't-1', nombre: 'Raúl' }] }),
  useUsuariosQuery: () => ({ data: [] }),
  // «chofer|día» con la rendición controlada.
  useControlRendicionCerradoQuery: (de: string | null, dia: string) => ({ data: `${de}|${dia}` === est.cerrado }),
  useRendicionCerradaQuery: (dia: string, activa: boolean, de?: string | null) => ({ data: activa && `${de}|${dia}` === est.cerrado }),
}))
vi.mock('../../../hooks/queries/usePoliticasComercialesQuery', () => ({
  usePoliticasComercialesQuery: () => ({ politicas: { diasAtrasFechaPedido: 7, diasAtrasCobroEncargado: 3 } }),
}))
vi.mock('../../../hooks/queries/useUltimaFechaCajaCerradaQuery', () => ({ useFechaMinimaPago: () => undefined, useFechasMinimasPorCobrador: () => new Map() }))
vi.mock('../../../hooks/supabase/usePagos', () => ({ usePagos: () => ({ registrarPagosBatch: vi.fn(), fetchPagosPedido: vi.fn().mockResolvedValue([]) }) }))
vi.mock('../../../contexts/AuthDataContext', () => ({
  useAuthData: () => ({ user: { id: 'yo' }, isAdmin: false, isEncargado: est.encargado, isTransportista: !est.encargado }),
}))
vi.mock('../../../contexts/NotificationContext', () => ({ useNotification: () => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn() }) }))

import EntregaDeBoleta from '../EntregaDeBoleta'

const abrir = (extra: Record<string, unknown>) => render(<EntregaDeBoleta onCerrar={vi.fn()} pedido={{
  id: 42, cliente_id: '9', estado: 'asignado', estado_pago: 'pagado', canal: 'app', total: 500, transportista_id: 't-1',
  cliente: { nombre_fantasia: 'Kiosco' }, ...extra,
} as unknown as PedidoDB} />)
const confirmar = () => screen.findByRole('button', { name: 'Confirmar' })

beforeAll(async () => {
  await Promise.all([import('../../modals/ModalConfirmacion'), import('../../modals/ModalPagoPedido'), import('../../modals/ModalQuienRepartio')])
}, 90_000)
beforeEach(() => { est.cerrado = ''; est.encargado = true })
afterEach(cleanup)

describe('EntregaDeBoleta · boleta ya pagada con la rendición cerrada (#1853)', () => {
  it('avisa y no deja confirmar; con un día abierto, sí', async () => {
    est.cerrado = `t-1|${hoy}`
    abrir({})
    expect(await confirmar()).toBeDisabled()
    expect(document.body).toHaveTextContent(/La rendición de Raúl del .* ya fue controlada/)
    fireEvent.change(screen.getByLabelText('Fecha de entrega'), { target: { value: ayer } })
    expect(await confirmar()).toBeEnabled()
  })

  it('sin chofer: avisa al elegir a quien tiene la rendición cerrada', async () => {
    est.cerrado = `t-1|${hoy}`
    abrir({ transportista_id: null })
    fireEvent.change(await screen.findByLabelText('¿Quién lo repartió?'), { target: { value: 't-1' } })
    expect(await confirmar()).toBeDisabled()
    expect(document.body).toHaveTextContent(/La rendición de Raúl del .* ya fue controlada/)
  })

  it('con la rendición abierta se entrega como siempre', async () => {
    abrir({})
    expect(await confirmar()).toBeEnabled()
  })
})

describe('EntregaDeBoleta · la fecha del cobro', () => {
  it('el encargado la elige hasta 3 días atrás', async () => {
    abrir({ estado_pago: 'pendiente' })
    const campo = await screen.findByLabelText<HTMLInputElement>('Fecha del cobro')
    expect(campo).toBeEnabled()
    expect(campo.min).toBe(sumarDiasAFechaISO(hoy, -3))
  })
  it('el chofer cobra sólo con la de hoy', async () => {
    est.encargado = false
    abrir({ estado_pago: 'pendiente' })
    expect(await screen.findByLabelText('Fecha del cobro')).toBeDisabled()
  })
})
