/**
 * La devolución de un lote lleva la fecha del papel: el contenedor le pasa a la vista el tope del encargado
 * (el admin no tiene) y la fecha de la compra, y manda la fecha al guardar.
 */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const m = vi.hoisted(() => ({ isAdmin: false, devolver: vi.fn(), fechaCompra: vi.fn() }))

vi.mock('../../../hooks/queries/useLotesQuery', () => ({
  useVencimientosQuery: () => ({
    data: [{
      lote_id: 7, producto_id: 107, producto_nombre: 'Agua', producto_codigo: null,
      fecha_vencimiento: '2030-12-31', cantidad: 10, cantidad_restante: 10, dias_restantes: 0,
      origen: 'compra', compra_id: 55, stock_producto: 40, bolsa_producto: 0,
    }],
    isLoading: false, isFetching: false, isError: false, refetch: vi.fn(),
  }),
  useDarDeBajaLoteMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRegistrarNotaCreditoLoteMutation: () => ({ mutateAsync: m.devolver, isPending: false }),
}))
vi.mock('../../../hooks/queries/useNotasCreditoQuery', () => ({
  useRestanteDevolucionCompraQuery: () => ({ data: null }),
  useRazonDevolucionLoteQuery: () => ({ data: null }),
  useFechaCompraDevolucionQuery: (compraId: number | null) => m.fechaCompra(compraId),
}))
vi.mock('../../../hooks/queries/usePoliticasComercialesQuery', () => ({
  useParametrosVencimientoQuery: () => ({ diasAlertaVencimiento: 30, diasCriticoVencimiento: 15 }),
  usePoliticasComercialesQuery: () => ({ politicas: { diasNotaCompraMesAnterior: 3 } }),
}))
vi.mock('../../../hooks/supabase/useAuth', () => ({ useAuth: () => ({ isAdmin: m.isAdmin, isAdminOrEncargado: true }) }))
vi.mock('../../../contexts/NotificationContext', () => ({ useNotification: () => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }) }))
vi.mock('../../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalNombre: 'Tucumán' }) }))

import VencimientosContainer from '../VencimientosContainer'

// La vista se trae aparte (lazy): se carga antes para no medir la demora de la PC.
beforeAll(async () => { await import('../../vistas/VistaVencimientos') })
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 11, 4, 12, 0, 0))
  m.devolver.mockReset().mockResolvedValue({ warningLotes: null })
  m.fechaCompra.mockReset().mockImplementation((id: number | null) => ({ data: id === 55 ? { compraId: 55, fecha: '2026-11-20' } : null }))
})
afterEach(() => { vi.useRealTimers() })

async function devolverCon(fecha: string) {
  render(<VencimientosContainer />)
  fireEvent.click(await screen.findByRole('button', { name: /Devolver al proveedor/ }, { timeout: 5000 }))
  fireEvent.change(screen.getByLabelText('Número de la nota de crédito'), { target: { value: 'NC-1' } })
  fireEvent.change(screen.getByLabelText('Fecha de la nota'), { target: { value: fecha } })
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar la devolución al proveedor' }))
}

describe('VencimientosContainer: la fecha de la nota', () => {
  it('el encargado, el 4/12, no carga una del 30/11', async () => {
    m.isAdmin = false
    await devolverCon('2026-11-30')
    expect(screen.getByRole('alert')).toHaveTextContent(/hasta el día 3/)
    expect(m.devolver).not.toHaveBeenCalled()
  })
  it('el admin sí, y la fecha viaja', async () => {
    m.isAdmin = true
    await devolverCon('2026-11-30')
    await waitFor(() => expect(m.devolver).toHaveBeenCalledWith(expect.objectContaining({ loteId: 7, fecha: '2026-11-30' })))
  })
  it('una anterior a la compra del lote se frena en la pantalla', async () => {
    m.isAdmin = true
    await devolverCon('2026-11-19')
    expect(screen.getByRole('alert')).toHaveTextContent('anterior a la de la compra (20/11/2026)')
    expect(m.devolver).not.toHaveBeenCalled()
  })
})
