/**
 * Tests para usePagos hook
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import { usePagos } from './usePagos'

// Mock de Supabase
const mockSelect = vi.fn().mockReturnThis()
const mockInsert = vi.fn().mockReturnThis()
const mockDelete = vi.fn().mockReturnThis()
const mockEq = vi.fn().mockReturnThis()
const mockOrder = vi.fn().mockReturnThis()
// `fetchPagosCliente` se pagina, asi que su cadena termina en `.range()`: es
// esa la que resuelve a `{ data, error }`, no `.order()`.
const mockRange = vi.fn()
const mockSingle = vi.fn()
const mockIn = vi.fn()

vi.mock('./base', () => ({
  supabase: {
    from: vi.fn(() => ({
      select: mockSelect,
      insert: mockInsert,
      delete: mockDelete,
      eq: mockEq,
      order: mockOrder,
      range: mockRange,
      single: mockSingle,
      in: mockIn
    })),
    rpc: vi.fn()
  },
  notifyError: vi.fn()
}))

vi.mock('../../contexts/SucursalContext', () => ({
  useSucursal: () => ({ currentSucursalId: 1 })
}))

import { supabase, notifyError } from './base'
import { conAbortSignal, rpcConAbortSignal } from '../../test/conAbortSignal'

rpcConAbortSignal(vi.mocked(supabase.rpc))

describe('usePagos', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Reset chain returns
    mockSelect.mockReturnThis()
    mockInsert.mockReturnThis()
    mockDelete.mockReturnThis()
    mockEq.mockReturnThis()
    mockOrder.mockReturnThis()
    // Por defecto: una pagina vacia, que corta el paginado en la primera vuelta.
    mockRange.mockResolvedValue({ data: [], error: null })
  })

  describe('fetchPagosCliente', () => {
    it('debe cargar pagos de un cliente', async () => {
      const mockPagos = [
        { id: '1', cliente_id: 'c1', monto: 1000, usuario: { id: 'u1', nombre: 'Admin' } },
        { id: '2', cliente_id: 'c1', monto: 500, usuario: { id: 'u1', nombre: 'Admin' } }
      ]
      mockRange.mockResolvedValueOnce({ data: mockPagos, error: null })

      const { result } = renderHook(() => usePagos())

      let pagos: unknown[] | null
      await act(async () => {
        pagos = await result.current.fetchPagosCliente('c1')
      })

      expect(supabase.from).toHaveBeenCalledWith('pagos')
      expect(mockSelect).toHaveBeenCalledWith('*, usuario:perfiles(id, nombre)')
      expect(mockEq).toHaveBeenCalledWith('cliente_id', 'c1')
      expect(pagos!).toHaveLength(2)
      expect(result.current.pagos).toHaveLength(2)
      expect(result.current.loading).toBe(false)
    })

    it('debe manejar errores en fetchPagosCliente', async () => {
      mockRange.mockResolvedValueOnce({ data: null, error: { message: 'DB error' } })

      const { result } = renderHook(() => usePagos())

      let pagos: unknown
      await act(async () => {
        pagos = await result.current.fetchPagosCliente('c1')
      })

      // 1598-b6: un error no es «sin pagos»: devuelve null y deja la marca de error.
      expect(pagos).toBeNull()
      expect(result.current.errorPagos).toBe(true)
      expect(result.current.pagos).toEqual([])
      expect(notifyError).toHaveBeenCalledWith(expect.stringContaining('Error al cargar pagos'))
    })

    it('un cliente sin pagos devuelve [] y no marca error; una carga bien hecha limpia el error', async () => {
      mockRange.mockResolvedValueOnce({ data: null, error: { message: 'DB error' } })
      const { result } = renderHook(() => usePagos())
      await act(async () => { await result.current.fetchPagosCliente('c1') })
      expect(result.current.errorPagos).toBe(true)

      mockRange.mockResolvedValueOnce({ data: [], error: null })
      let pagos: unknown
      await act(async () => { pagos = await result.current.fetchPagosCliente('c1') })

      expect(pagos).toEqual([])
      expect(result.current.errorPagos).toBe(false)
    })
  })

  describe('registrarPago', () => {
    const rpcMock = () => supabase.rpc as ReturnType<typeof vi.fn>

    it('debe registrar un pago correctamente', async () => {
      const mockPago = { id: '1', cliente_id: 'c1', pedido_id: 'p1', monto: 1500, forma_pago: 'efectivo' }
      rpcMock().mockResolvedValueOnce({
        data: { success: true, pedido_id: 'p1', monto_total: 1500, pago_ids: [1], pagos: [mockPago] },
        error: null,
      })

      const { result } = renderHook(() => usePagos())

      let pago: unknown
      await act(async () => {
        pago = await result.current.registrarPago({
          clienteId: 'c1',
          pedidoId: 'p1',
          monto: 1500,
          formaPago: 'efectivo'
        })
      })

      expect(supabase.rpc).toHaveBeenCalledWith('registrar_pagos_pedido', expect.objectContaining({
        p_pedido_id: 'p1',
        p_metodos: [{ monto: 1500, forma_pago: 'efectivo' }],
        p_fecha: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
        p_client_request_id: null,
      }))
      // `pagos` ya no tiene INSERT REST.
      expect(mockInsert).not.toHaveBeenCalled()
      // Un cobro nuevo, no la respuesta a un reintento (#1410).
      expect(pago).toEqual({ ...mockPago, idempotentReplay: false })
      expect(result.current.pagos).toContainEqual(mockPago)
    })

    // El contrato es propagar SIN notificar: notifica quien tiene contexto. Con
    // el `notifyError` que estaba acá, el alta de pedido mostraba dos toasts a
    // la vez y el generico le tapaba al bueno —el que avisa que el pedido SI se
    // creo y no hay que recargarlo—. Si alguien vuelve a agregar el notify, este
    // test tiene que ponerse en rojo.
    it('debe lanzar error si falla el registro, sin notificar', async () => {
      rpcMock().mockResolvedValueOnce({ data: null, error: new Error('Insert failed') })

      const { result } = renderHook(() => usePagos())

      await expect(act(async () => {
        await result.current.registrarPago({ clienteId: 'c1', pedidoId: 'p1', monto: 100 })
      })).rejects.toThrow()

      expect(notifyError).not.toHaveBeenCalled()
    })

    it('sin pedidoId rechaza (es un pago a cuenta) sin llamar a la RPC', async () => {
      const { result } = renderHook(() => usePagos())

      await expect(act(async () => {
        await result.current.registrarPago({ clienteId: 'c1', pedidoId: null, monto: 100 } as never)
      })).rejects.toThrow(/pago a cuenta/i)

      expect(supabase.rpc).not.toHaveBeenCalled()
      expect(notifyError).not.toHaveBeenCalled()
    })
  })

  // Idempotencia (mig 167). El caso testigo es el pedido 3602: el mismo pago de
  // $111.280 entro 3 veces en 17 segundos porque el reintento del usuario no
  // tenia forma de identificarse como reintento.
  describe('registrarPago — idempotencia', () => {
    const REQUEST_ID = '11111111-2222-4333-8444-555555555555'
    const rpcMock = () => supabase.rpc as ReturnType<typeof vi.fn>

    it('manda p_client_request_id a la RPC cuando el caller lo provee', async () => {
      rpcMock().mockResolvedValueOnce({
        data: { success: true, pagos: [{ id: '1', monto: 111280 }] }, error: null,
      })

      const { result } = renderHook(() => usePagos())
      await act(async () => {
        await result.current.registrarPago({
          clienteId: 'c1', pedidoId: 'p1', monto: 111280, formaPago: 'efectivo', clientRequestId: REQUEST_ID,
        })
      })

      expect(supabase.rpc).toHaveBeenCalledWith('registrar_pagos_pedido', expect.objectContaining({
        p_client_request_id: REQUEST_ID,
      }))
    })

    it('manda p_client_request_id null si el caller no pasa UUID (comportamiento historico)', async () => {
      rpcMock().mockResolvedValueOnce({
        data: { success: true, pagos: [{ id: '1', monto: 100 }] }, error: null,
      })

      const { result } = renderHook(() => usePagos())
      await act(async () => {
        await result.current.registrarPago({ clienteId: 'c1', pedidoId: 'p1', monto: 100 })
      })

      expect(supabase.rpc).toHaveBeenCalledWith('registrar_pagos_pedido', expect.objectContaining({
        p_client_request_id: null,
      }))
    })

    it('ante un replay idempotente devuelve las filas del cobro original', async () => {
      const yaRegistrado = { id: '3280', cliente_id: 'c1', monto: 111280, forma_pago: 'efectivo' }
      rpcMock().mockResolvedValueOnce({
        data: { success: true, idempotent_replay: true, pago_ids: [3280], pagos: [yaRegistrado] },
        error: null,
      })

      const { result } = renderHook(() => usePagos())
      let pago: unknown
      await act(async () => {
        pago = await result.current.registrarPago({
          clienteId: 'c1', pedidoId: 'p1', monto: 111280, formaPago: 'efectivo', clientRequestId: REQUEST_ID,
        })
      })

      // Y dice que es la respuesta a un reintento, para que la pantalla lo avise (#1410).
      expect(pago).toEqual({ ...yaRegistrado, idempotentReplay: true })
      expect(result.current.pagos).toContainEqual(yaRegistrado)
      expect(notifyError).not.toHaveBeenCalled()
    })

    it('si la RPC no devuelve filas avisa que no se pudo confirmar', async () => {
      rpcMock().mockResolvedValueOnce({ data: { success: true, pagos: [] }, error: null })

      const { result } = renderHook(() => usePagos())
      await expect(act(async () => {
        await result.current.registrarPago({
          clienteId: 'c1', pedidoId: 'p1', monto: 100, clientRequestId: REQUEST_ID,
        })
      })).rejects.toThrow(/no se pudo confirmar/i)
    })
  })

  describe('registrarPagosBatch', () => {
    const rpcMock = () => supabase.rpc as ReturnType<typeof vi.fn>

    it('hace una sola llamada con las lineas de monto > 0 y la primera clave no vacia', async () => {
      rpcMock().mockResolvedValueOnce({
        data: { success: true, pagos: [{ id: '1', monto: 500 }] }, error: null,
      })

      const { result } = renderHook(() => usePagos())
      await act(async () => {
        await result.current.registrarPagosBatch({
          clienteId: 'c1',
          pedidoId: 'p1',
          fecha: '2026-08-05',
          pagos: [
            { formaPago: 'efectivo', monto: 0 },      // se filtra
            { formaPago: 'transferencia', monto: 500 },
            { formaPago: 'efectivo', monto: 200 },
          ],
          clientRequestIds: ['', 'uuid-linea-1', 'uuid-linea-2'],
        })
      })

      expect(supabase.rpc).toHaveBeenCalledTimes(1)
      expect(supabase.rpc).toHaveBeenCalledWith('registrar_pagos_pedido', expect.objectContaining({
        p_pedido_id: 'p1',
        p_fecha: '2026-08-05',
        p_metodos: [
          { monto: 500, forma_pago: 'transferencia' },
          { monto: 200, forma_pago: 'efectivo' },
        ],
        p_client_request_id: 'uuid-linea-1',
      }))
    })

    it('sin lineas con monto > 0 rechaza y no llama a la RPC', async () => {
      const { result } = renderHook(() => usePagos())
      await expect(act(async () => {
        await result.current.registrarPagosBatch({
          clienteId: 'c1', pedidoId: 'p1', fecha: '2026-08-05',
          pagos: [{ formaPago: 'efectivo', monto: 0 }],
        })
      })).rejects.toThrow(/No hay pagos validos/)

      expect(supabase.rpc).not.toHaveBeenCalled()
    })

    it('ante un replay idempotente devuelve las filas del intento anterior', async () => {
      const previos = [{ id: '10', monto: 300 }, { id: '11', monto: 200 }]
      rpcMock().mockResolvedValueOnce({
        data: { success: true, idempotent_replay: true, pagos: previos }, error: null,
      })

      const { result } = renderHook(() => usePagos())
      let pagos: unknown
      await act(async () => {
        pagos = await result.current.registrarPagosBatch({
          clienteId: 'c1',
          pedidoId: 'p1',
          fecha: '2026-08-05',
          pagos: [
            { formaPago: 'efectivo', monto: 300 },
            { formaPago: 'transferencia', monto: 200 },
          ],
          clientRequestIds: ['uuid-a', 'uuid-b'],
        })
      })

      // Y dice que es la respuesta a un reintento, para que la pantalla lo avise (#1410).
      expect(pagos).toEqual({ pagos: previos, idempotentReplay: true })
    })
  })

  describe('registrarPagosBatch — caja cerrada', () => {
    it('el aviso no dice «la caja de la sucursal», y el error sigue llegando entero', async () => {
      const rechazo = 'La caja de la sucursal esta cerrada hasta el 28/12/2026 para quien cobró (su rendicion esta controlada). '
        + 'No se puede registrar/editar un pago con fecha 27/12/2026. Reabri la rendicion de ese dia para hacer cambios.'
      ;(supabase.rpc as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ data: null, error: { message: rechazo, code: '42501' } })
      const { result } = renderHook(() => usePagos())

      let error: Error | null = null
      await act(async () => {
        await result.current.registrarPagosBatch({
          clienteId: 'c1', pedidoId: 'p1', fecha: '2026-12-27',
          pagos: [{ formaPago: 'efectivo', monto: 100 }], cobradoPor: 'u-chofer',
        }).catch((e: Error) => { error = e })
      })

      expect(notifyError).toHaveBeenCalledWith(
        'Error al registrar pagos: La caja de quien cobró está cerrada hasta el 28/12/2026: '
        + 'no se puede cargar un cobro con fecha 27/12/2026. Hay que reabrir esa rendición.')
      expect((error as Error | null)?.message).toBe(rechazo)
    })
  })

  describe('registrarPagoFIFO — idempotencia', () => {
    it('manda p_client_request_id y expone idempotent_replay', async () => {
      ;(supabase.rpc as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        data: {
          pago_ids: [3280], sobrante: 0, monto_total: 111280,
          aplicaciones: [], credito_aplicado: 0, idempotent_replay: true,
        },
        error: null,
      })

      const { result } = renderHook(() => usePagos())
      let res: { idempotentReplay?: boolean } | undefined
      await act(async () => {
        res = await result.current.registrarPagoFIFO({
          clienteId: 'c1', monto: 111280, formaPago: 'efectivo',
          clientRequestId: 'uuid-fifo',
        })
      })

      expect(supabase.rpc).toHaveBeenCalledWith(
        'registrar_pago_cliente_fifo',
        expect.objectContaining({ p_client_request_id: 'uuid-fifo' }),
      )
      expect(res!.idempotentReplay).toBe(true)
    })
  })

  // mig 230. Mandar `p_fecha: null` NO aplica el DEFAULT de la RPC: los defaults
  // de Postgres sólo valen cuando el argumento se OMITE. Llegaba p_fecha NULL y
  // el INSERT chocaba contra el NOT NULL de pagos.fecha.
  describe('registrarPagoFIFO / Combinado — p_fecha nunca viaja null', () => {
    const esFechaISO = expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/)

    it('sin fecha, manda la fecha local de Argentina en vez de null', async () => {
      ;(supabase.rpc as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        data: { pago_ids: [1], sobrante: 0, monto_total: 500, aplicaciones: [], credito_aplicado: 0 },
        error: null,
      })

      const { result } = renderHook(() => usePagos())
      await act(async () => {
        await result.current.registrarPagoFIFO({
          clienteId: 'c1', monto: 500, formaPago: 'efectivo',
        })
      })

      expect(supabase.rpc).toHaveBeenCalledWith(
        'registrar_pago_cliente_fifo',
        expect.objectContaining({ p_fecha: esFechaISO }),
      )
    })

    it('respeta la fecha elegida cuando viene', async () => {
      ;(supabase.rpc as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        data: { pago_ids: [1], sobrante: 0, monto_total: 500, aplicaciones: [], credito_aplicado: 0 },
        error: null,
      })

      const { result } = renderHook(() => usePagos())
      await act(async () => {
        await result.current.registrarPagoFIFO({
          clienteId: 'c1', monto: 500, formaPago: 'efectivo', fecha: '2026-03-01',
        })
      })

      expect(supabase.rpc).toHaveBeenCalledWith(
        'registrar_pago_cliente_fifo',
        expect.objectContaining({ p_fecha: '2026-03-01' }),
      )
    })

    it('el combinado tampoco manda null', async () => {
      ;(supabase.rpc as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        data: { pago_ids: [1], sobrante: 0, monto_total: 500, aplicaciones: [], credito_aplicado: 0 },
        error: null,
      })

      const { result } = renderHook(() => usePagos())
      await act(async () => {
        await result.current.registrarPagoCombinadoFIFO({
          clienteId: 'c1',
          metodos: [{ monto: 300, formaPago: 'efectivo' }, { monto: 200, formaPago: 'transferencia' }],
        })
      })

      expect(supabase.rpc).toHaveBeenCalledWith(
        'registrar_pago_combinado_cliente_fifo',
        expect.objectContaining({ p_fecha: esFechaISO }),
      )
    })
  })

  describe('eliminarPago', () => {
    it('debe eliminar un pago y actualizar estado local', async () => {
      // First load pagos
      const mockPagos = [
        { id: '1', monto: 1000 },
        { id: '2', monto: 500 }
      ]
      mockRange.mockResolvedValueOnce({ data: mockPagos, error: null })

      const { result } = renderHook(() => usePagos())

      await act(async () => {
        await result.current.fetchPagosCliente('c1')
      })

      // Now delete one
      mockEq.mockReturnValueOnce({ select: () => conAbortSignal({ data: [{ id: '1' }], error: null }) })

      await act(async () => {
        await result.current.eliminarPago('1')
      })

      expect(result.current.pagos).toHaveLength(1)
      expect(result.current.pagos[0].id).toBe('2')
    })

    it('debe lanzar error si falla la eliminación', async () => {
      mockEq.mockReturnValueOnce({ select: () => conAbortSignal({ data: null, error: new Error('Delete failed') }) })

      const { result } = renderHook(() => usePagos())

      await expect(act(async () => {
        await result.current.eliminarPago('1')
      })).rejects.toThrow()

      // 1544-b5: el hook relanza y el llamador avisa; si avisara también acá saldrían dos toasts.
      expect(notifyError).not.toHaveBeenCalled()
    })

    it('1559-b13: un DELETE que no borra ninguna fila NO es un pago anulado', async () => {
      mockRange.mockResolvedValueOnce({ data: [{ id: '1', monto: 1000 }], error: null })
      const { result } = renderHook(() => usePagos())
      await act(async () => { await result.current.fetchPagosCliente('c1') })

      mockEq.mockReturnValueOnce({ select: () => conAbortSignal({ data: [], error: null }) })

      await expect(act(async () => {
        await result.current.eliminarPago('1')
      })).rejects.toThrow(/no se anuló ningún pago/i)
      // Y no lo saca de la lista local: el pago sigue ahí.
      expect(result.current.pagos).toHaveLength(1)
    })
  })

  describe('desimputarPago (COB-2, mig 479)', () => {
    it('llama a la RPC desimputar_pago y devuelve lo que contesta', async () => {
      ;(supabase.rpc as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        data: { success: true, pago_id: 10, pedido_id: 5501, monto: 4000, ya_estaba_suelto: false, saldo_a_favor: '4000.00' },
        error: null,
      })
      const { result } = renderHook(() => usePagos())

      let r: { yaEstabaSuelto: boolean; saldoAFavor: number; adelantoDevuelto?: boolean } | undefined
      await act(async () => {
        r = await result.current.desimputarPago('10', '5501')
      })

      expect(supabase.rpc).toHaveBeenCalledWith('desimputar_pago', { p_pago_id: '10', p_pedido_id: '5501' })
      expect(r).toEqual({ yaEstabaSuelto: false, saldoAFavor: 4000, adelantoDevuelto: false })
    })

    // #1721: quitar un adelanto de la boleta se lo devuelve al empleado (no queda a favor).
    it('con un adelanto contesta adelantoDevuelto', async () => {
      ;(supabase.rpc as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        data: { success: true, pago_id: 11, pedido_id: 5501, monto: 600, ya_estaba_suelto: false, adelanto_devuelto: true, saldo_a_favor: 0 },
        error: null,
      })
      const { result } = renderHook(() => usePagos())

      let r: { yaEstabaSuelto: boolean; saldoAFavor: number; adelantoDevuelto?: boolean } | undefined
      await act(async () => {
        r = await result.current.desimputarPago('11', '5501')
      })

      expect(r).toEqual({ yaEstabaSuelto: false, saldoAFavor: 0, adelantoDevuelto: true })
    })

    it('con el pago ya suelto contesta yaEstabaSuelto', async () => {
      ;(supabase.rpc as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        data: { success: true, ya_estaba_suelto: true, saldo_a_favor: 0 },
        error: null,
      })
      const { result } = renderHook(() => usePagos())

      let r: { yaEstabaSuelto: boolean } | undefined
      await act(async () => {
        r = await result.current.desimputarPago('10', '5501')
      })

      expect(r?.yaEstabaSuelto).toBe(true)
    })

    it('propaga el error del server sin notificarlo (lo avisa quien llama)', async () => {
      ;(supabase.rpc as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        data: null,
        error: { message: 'solo admin', code: '42501' },
      })
      const { result } = renderHook(() => usePagos())

      await expect(act(async () => {
        await result.current.desimputarPago('10', '5501')
      })).rejects.toThrow()

      expect(notifyError).not.toHaveBeenCalled()
    })
  })

  describe('obtenerResumenCuenta', () => {
    it('debe obtener resumen via RPC', async () => {
      const mockResumen = { saldo_actual: 5000, total_pedidos: 10 }
      ;(supabase.rpc as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ data: mockResumen, error: null })

      const { result } = renderHook(() => usePagos())

      let resumen: unknown
      await act(async () => {
        resumen = await result.current.obtenerResumenCuenta('c1')
      })

      expect(supabase.rpc).toHaveBeenCalledWith('obtener_resumen_cuenta_cliente', { p_cliente_id: 'c1' })
      expect(resumen).toEqual(mockResumen)
    })

    it('si la RPC falla devuelve null ("no disponible") y NO recalcula el saldo (COB-F-6)', async () => {
      ;(supabase.rpc as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ data: null, error: new Error('RPC not found') })
      ;(supabase.from as ReturnType<typeof vi.fn>).mockClear()

      const { result } = renderHook(() => usePagos())

      let resumen: unknown = 'sin llamar'
      await act(async () => {
        resumen = await result.current.obtenerResumenCuenta('c1')
      })

      expect(resumen).toBeNull()
      // El respaldo contaba los vales blancos como deuda: no se lee pedidos/pagos/clientes.
      expect(supabase.from).not.toHaveBeenCalled()
    })

    it('debe retornar null si todo falla', async () => {
      ;(supabase.rpc as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('Fatal'))

      const { result } = renderHook(() => usePagos())

      let resumen: unknown
      await act(async () => {
        resumen = await result.current.obtenerResumenCuenta('c1')
      })

      expect(resumen).toBeNull()
    })
  })
})
