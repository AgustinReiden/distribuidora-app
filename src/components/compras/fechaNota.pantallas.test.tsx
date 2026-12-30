/** «Fecha de la nota» en la nota de crédito de compra y en la devolución de un lote. */
import '@testing-library/jest-dom/vitest'
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, renderHook } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('../../hooks/supabase/base', () => ({ supabase: { rpc } }))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 3 }) }))
import ModalNotaCredito from '../../components/modals/ModalNotaCredito'
import VistaVencimientos, { type VistaVencimientosProps } from '../../components/vistas/VistaVencimientos'
import { useRegistrarNotaCreditoMutation } from '../../hooks/queries/useNotasCreditoQuery'
import { useRegistrarNotaCreditoLoteMutation } from '../../hooks/queries/useLotesQuery'

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(2026, 11, 3, 12, 0, 0)); rpc.mockReset() })
afterEach(() => { vi.useRealTimers() })

const compra = { id: '313', numero_factura: 'A-1', tipo_factura: 'FC', fecha_compra: '2026-11-20', total: 12100,
  items: [{ id: '1', producto_id: '10', producto: { id: '10', nombre: 'Agua' }, cantidad: 10, costo_unitario: 1000, subtotal: 10000, porcentaje_iva: 21, condicion_iva: 'gravado' }] }
type Modo = 'devolución' | 'ajuste'
// diasMesAnterior: hasta qué día del mes entra una del mes anterior, para quien no es admin. Sin valor (admin) no hay tope.
function abrir(modo: Modo, diasMesAnterior?: number) {
  const onSave = vi.fn().mockResolvedValue(undefined)
  render(<ModalNotaCredito {...({ compra, notasExistentes: [], onSave, onClose: () => {}, diasMesAnterior } as unknown as React.ComponentProps<typeof ModalNotaCredito>)} />)
  if (modo === 'devolución') fireEvent.change(screen.getByLabelText('Cantidad a acreditar de Agua'), { target: { value: '10' } })
  else {
    fireEvent.click(screen.getByRole('button', { name: 'Ajuste sin mercadería' }))
    fireEvent.change(screen.getByLabelText(/^Neto/), { target: { value: '1000' } })
    fireEvent.change(screen.getByLabelText(/^IVA/), { target: { value: '210' } })
    fireEvent.change(screen.getByLabelText(/Motivo/), { target: { value: 'descuento' } })
  }
  return onSave
}
const campo = () => screen.queryByLabelText(/Fecha de la nota/i) as HTMLInputElement | null
const guardar = () => fireEvent.click(screen.getByRole('button', { name: 'Guardar' }))

describe.each<Modo>(['devolución', 'ajuste'])('B · nota de crédito de compra (%s)', (modo) => {
  it('B-20 trae «Fecha de la nota» con la de hoy y la manda', async () => {
    const onSave = abrir(modo)
    expect(campo()).toHaveValue('2026-12-03')
    guardar(); await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0][0]).toMatchObject({ fecha: '2026-12-03' })
  })
  it('B-21 con 28/11 avisa que resta en noviembre y manda esa fecha', async () => {
    const onSave = abrir(modo)
    expect(campo()).toBeInTheDocument()
    fireEvent.change(campo()!, { target: { value: '2026-11-28' } })
    expect(document.body.textContent).toMatch(/resta en noviembre/i)
    guardar(); await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0][0]).toMatchObject({ fecha: '2026-11-28' })
  })
  it.each([['de mañana', '2026-12-04'], ['anterior a la compra', '2026-11-19'], ['vacía', '']])('B-22 una fecha %s no se guarda y dice por qué', async (_n, f) => {
    const onSave = abrir(modo)
    expect(campo()).toBeInTheDocument()
    fireEvent.change(campo()!, { target: { value: f } }); guardar()
    await Promise.resolve()
    expect(onSave).not.toHaveBeenCalled()
    expect(screen.getAllByRole('alert').map(e => e.textContent).join(' ')).toMatch(/fecha/i)
  })
  it.each([['2026-11-30'], ['2026-11-20']])('B-28 el encargado, el 3/12, carga una del %s y avisa que resta en noviembre', async (f) => {
    const onSave = abrir(modo, 3)
    expect(campo()).toBeInTheDocument()
    fireEvent.change(campo()!, { target: { value: f } })
    expect(document.body.textContent).toMatch(/resta en noviembre/i)
    guardar(); await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0][0]).toMatchObject({ fecha: f })
  })
  it('B-29 el 4/12 ya no carga una del 30/11, y la pantalla dice hasta cuándo se podía y que la carga un admin', async () => {
    vi.setSystemTime(new Date(2026, 11, 4, 12, 0, 0))
    const onSave = abrir(modo, 3)
    expect(campo()).toBeInTheDocument()
    fireEvent.change(campo()!, { target: { value: '2026-11-30' } }); guardar()
    await Promise.resolve()
    expect(onSave).not.toHaveBeenCalled()
    const t = screen.getAllByRole('alert').map(e => e.textContent).join(' ')
    expect(t).toMatch(/hasta el día 3/i); expect(t).toMatch(/admin/i)
  })
  it('B-29 el 20/12 carga una del 1/12, sin aviso de otro mes', async () => {
    vi.setSystemTime(new Date(2026, 11, 20, 12, 0, 0))
    const onSave = abrir(modo, 3)
    expect(campo()).toBeInTheDocument()
    fireEvent.change(campo()!, { target: { value: '2026-12-01' } })
    expect(document.body.textContent).not.toMatch(/resta en/i)
    guardar(); await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0][0]).toMatchObject({ fecha: '2026-12-01' })
  })
})

describe('B · devolución de un lote desde Vencimientos', () => {
  const lote = { lote_id: 7, producto_id: 107, producto_nombre: 'Agua', producto_codigo: null, fecha_vencimiento: '2026-12-20', cantidad: 10, cantidad_restante: 10,
    dias_restantes: 17, origen: 'compra', compra_id: 55, stock_producto: 40, bolsa_producto: 0 }
  function abrirLote(diasMesAnteriorNota?: number) {
    const onDevolverAlProveedor = vi.fn().mockResolvedValue(undefined)
    render(<VistaVencimientos {...({ lotes: [lote], cargando: false, refrescando: false, diasAlerta: 30, diasCritico: 15, puedeDarDeBaja: true, darDeBajaPendiente: false,
      devolucionPendiente: false, onRefrescar: vi.fn(), onDarDeBaja: vi.fn(), onDevolverAlProveedor, nombreSucursal: 'X', diasMesAnteriorNota } as unknown as VistaVencimientosProps)} />)
    fireEvent.click(screen.getByRole('button', { name: /Devolver al proveedor/ }))
    fireEvent.change(screen.getByLabelText('Unidades a devolver al proveedor'), { target: { value: '10' } })
    fireEvent.change(screen.getByLabelText('Número de la nota de crédito'), { target: { value: 'NC-1' } })
    return onDevolverAlProveedor
  }
  const ok = () => fireEvent.click(screen.getByRole('button', { name: 'Confirmar la devolución al proveedor' }))
  it('B-23 trae la fecha de hoy, se cambia por la del papel, avisa el mes y la manda', async () => {
    const f = abrirLote()
    expect(campo()).toHaveValue('2026-12-03')
    fireEvent.change(campo()!, { target: { value: '2026-11-28' } })
    expect(document.body.textContent).toMatch(/resta en noviembre/i); ok()
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1))
    expect(f.mock.calls[0]).toContain('2026-11-28')
  })
  it('B-24 una fecha de mañana no se guarda y dice por qué', async () => {
    const f = abrirLote()
    expect(campo()).toBeInTheDocument()
    fireEvent.change(campo()!, { target: { value: '2026-12-04' } }); ok()
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/fecha/i))
    expect(f).not.toHaveBeenCalled()
  })
  it('B-28 el encargado, el 3/12, carga una del 30/11', async () => {
    const f = abrirLote(3)
    expect(campo()).toBeInTheDocument()
    fireEvent.change(campo()!, { target: { value: '2026-11-30' } }); ok()
    await waitFor(() => expect(f).toHaveBeenCalledTimes(1))
    expect(f.mock.calls[0]).toContain('2026-11-30')
  })
  it('B-29 el 4/12 ya no carga una del 30/11 y dice por qué', async () => {
    vi.setSystemTime(new Date(2026, 11, 4, 12, 0, 0))
    const f = abrirLote(3)
    expect(campo()).toBeInTheDocument()
    fireEvent.change(campo()!, { target: { value: '2026-11-30' } }); ok()
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/hasta el día 3.*admin/i))
    expect(f).not.toHaveBeenCalled()
  })
})

describe('B · lo que se le manda a la base y lo que se refresca', () => {
  function hook<T>(usar: () => T) {
    const qc = new QueryClient(); const invalidar = vi.spyOn(qc, 'invalidateQueries')
    const { result } = renderHook(usar, { wrapper: ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider> })
    return { result, claves: () => invalidar.mock.calls.map(c => String((c[0] as { queryKey: unknown[] }).queryKey[0])) }
  }
  const REPORTES = ['reporte-gerencial', 'posicion-fiscal', 'estado-resultados']
  it('B-25 la nota viaja con su fecha', async () => {
    rpc.mockResolvedValue({ data: { success: true, nota_credito_id: 9 }, error: null })
    const { result } = hook(() => useRegistrarNotaCreditoMutation())
    await result.current.mutateAsync({ compraId: '12', numeroNota: 'N', motivo: 'm', subtotal: 1, iva: 0, total: 1, items: [], fecha: '2026-11-28' } as never)
    expect(rpc).toHaveBeenCalledWith('registrar_nota_credito', expect.objectContaining({ p_fecha: '2026-11-28' }))
  })
  it('B-26 la del lote también', async () => {
    rpc.mockResolvedValue({ data: { ok: true }, error: null })
    const { result } = hook(() => useRegistrarNotaCreditoLoteMutation())
    await result.current.mutateAsync({ loteId: 7, cantidad: 10, numeroNota: 'N', fecha: '2026-11-28' } as never)
    expect(rpc).toHaveBeenCalledWith('registrar_nota_credito_lote', expect.objectContaining({ p_fecha: '2026-11-28' }))
  })
  it('B-27 al guardar cualquiera de las dos, los reportes abiertos se actualizan', async () => {
    rpc.mockResolvedValue({ data: { success: true, ok: true, nota_credito_id: 9 }, error: null })
    const n = hook(() => useRegistrarNotaCreditoMutation())
    await n.result.current.mutateAsync({ compraId: '12', subtotal: 1, iva: 0, total: 1, items: [] } as never)
    const l = hook(() => useRegistrarNotaCreditoLoteMutation())
    await l.result.current.mutateAsync({ loteId: 7, cantidad: 10, numeroNota: 'N' })
    expect({ nota: n.claves().filter(k => REPORTES.includes(k)).sort(), lote: l.claves().filter(k => REPORTES.includes(k)).sort() })
      .toEqual({ nota: [...REPORTES].sort(), lote: [...REPORTES].sort() })
  })
})
