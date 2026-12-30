/**
 * Políticas `mostrarSinStock` y `ventanaPrecioAnteriorHoras` (#1157): default,
 * mapeo, caché viejo de Dexie y la mutación de la ventana.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'

const m = vi.hoisted(() => ({
  fila: null as Record<string, unknown> | null,
  cache: null as Record<string, unknown> | null,
  colgar: false,
  rpc: vi.fn(),
  // Lo que devuelve politica_comercial_reservada() (1564-b6): null = sin fila (no es admin ni encargado).
  reservada: { data: null, error: null } as { data: unknown; error: unknown },
  selects: [] as string[],
}))

vi.mock('../supabase/base', () => ({
  supabase: {
    from: () => ({
      select: (columnas: string) => {
        m.selects.push(columnas)
        return { maybeSingle: () => (m.colgar ? new Promise(() => {}) : Promise.resolve({ data: m.fila, error: null })) }
      },
    }),
    rpc: (nombre: string, ...args: unknown[]) =>
      nombre === 'politica_comercial_reservada' ? Promise.resolve(m.reservada) : m.rpc(nombre, ...args),
  },
}))
vi.mock('../../contexts/SucursalContext', () => ({
  useSucursal: () => ({ currentSucursalId: 1 }),
}))
vi.mock('../../lib/offlineDb', () => ({
  cacheData: vi.fn(() => Promise.resolve()),
  getCachedData: vi.fn(() => Promise.resolve(m.cache)),
}))

import {
  usePoliticasComercialesQuery,
  useActualizarVentanaPrecioAnteriorMutation,
  useActualizarAlertasCombosMutation,
  useActualizarDiasAtrasFechaPedidoMutation,
  useActualizarComisionPctSimulacionMutation,
  useActualizarRutaSaleMismoDiaMutation,
  useActualizarDiasNotaCompraMesAnteriorMutation,
  POLITICAS_POR_DEFECTO,
  POLITICA_COLUMNAS_PARA_VENDER,
  POLITICA_COLUMNAS_RESERVADAS,
} from './usePoliticasComercialesQuery'
import { cacheData } from '../../lib/offlineDb'

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>
}

beforeEach(() => {
  m.fila = null
  m.cache = null
  m.colgar = false
  m.reservada = { data: null, error: null }
  m.selects = []
  m.rpc.mockReset()
  vi.mocked(cacheData).mockClear()
})

describe('usePoliticasComercialesQuery — lo reservado va por RPC (1564-b6, plan #1603)', () => {
  it('el select de REST pide sólo lo de vender: ni comisiones, ni alertas de combos, ni la ventana', async () => {
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(m.selects).toEqual([POLITICA_COLUMNAS_PARA_VENDER])
    for (const reservada of POLITICA_COLUMNAS_RESERVADAS.split(', ')) {
      expect(POLITICA_COLUMNAS_PARA_VENDER).not.toContain(reservada)
    }
    expect(POLITICA_COLUMNAS_PARA_VENDER).not.toContain('*')
  })

  it('admin o encargado: lo reservado sale de la RPC y se mergea con lo de vender', async () => {
    m.fila = { monto_minimo_pedido: 5000 }
    m.reservada = { data: [{ comision_pct_otros: 3, combo_margen_minimo_pct: 12, ventana_precio_anterior_horas: 48 }], error: null }
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.politicas.montoMinimoPedido).toBe(5000)
    expect(result.current.politicas.comisionPctOtros).toBe(3)
    expect(result.current.politicas.comboMargenMinimoPct).toBe(12)
    expect(result.current.politicas.ventanaPrecioAnteriorHoras).toBe(48)
  })

  it('preventista o chofer: la RPC no da fila y quedan los defaults, sin error', async () => {
    m.fila = { monto_minimo_pedido: 5000 }
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.politicas.montoMinimoPedido).toBe(5000)
    expect(result.current.politicas.comisionPctOtros).toBe(POLITICAS_POR_DEFECTO.comisionPctOtros)
  })

  it('la fecha de arranque del cierre de cajas sale de la RPC; una base sin la columna queda sin fecha', async () => {
    m.reservada = { data: [{ cierra_cajas_desde: '2027-01-04' }], error: null }
    const con = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(con.result.current.politicas.cierraCajasDesde).toBe('2027-01-04'))
    m.reservada = { data: [{ comision_pct_otros: 3 }], error: null }
    const sin = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(sin.result.current.isSuccess).toBe(true))
    expect(sin.result.current.politicas.cierraCajasDesde).toBeNull()
  })

  it('si la ruta sale el mismo día sale de la RPC; una base sin la columna queda en «al día siguiente»', async () => {
    expect(POLITICA_COLUMNAS_RESERVADAS.split(', ')).toContain('ruta_sale_mismo_dia')
    m.reservada = { data: [{ ruta_sale_mismo_dia: true }], error: null }
    const con = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(con.result.current.politicas.rutaSaleMismoDia).toBe(true))
    m.reservada = { data: [{ comision_pct_otros: 3 }], error: null }
    const sin = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(sin.result.current.isSuccess).toBe(true))
    expect(sin.result.current.politicas.rutaSaleMismoDia).toBe(false)
  })

  it('hasta qué día entra una nota de compra del mes anterior sale de la RPC (0 vale) y se cambia por la suya', async () => {
    expect(POLITICA_COLUMNAS_RESERVADAS.split(', ')).toContain('dias_nota_compra_mes_anterior')
    m.reservada = { data: [{ dias_nota_compra_mes_anterior: 0 }], error: null }
    const con = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(con.result.current.politicas.diasNotaCompraMesAnterior).toBe(0))
    m.rpc.mockResolvedValue({ data: 5, error: null })
    const { result } = renderHook(() => useActualizarDiasNotaCompraMesAnteriorMutation(), { wrapper })
    await act(async () => { await result.current.mutateAsync(5) })
    expect(m.rpc).toHaveBeenCalledWith('actualizar_dias_nota_compra_mes_anterior', { p_dias: 5 })
  })

  it('cambiar si la ruta sale el mismo día va por su RPC, y el rechazo llega con su motivo', async () => {
    m.rpc.mockResolvedValue({ data: true, error: null })
    const { result } = renderHook(() => useActualizarRutaSaleMismoDiaMutation(), { wrapper })
    await act(async () => { await result.current.mutateAsync(true) })
    expect(m.rpc).toHaveBeenCalledWith('actualizar_ruta_sale_mismo_dia', { p_mismo_dia: true })
    m.rpc.mockResolvedValue({ data: null, error: { message: 'Sólo un admin puede cambiar qué fecha propone «Armar ruta»', code: '42501' } })
    await act(async () => {
      await expect(result.current.mutateAsync(false)).rejects.toThrow('Sólo un admin')
    })
  })

  it('nunca pide lo reservado por REST: si la RPC falla (también PGRST202) es un error de la carga y manda el caché', async () => {
    m.reservada = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }
    m.cache = { montoMinimoPedido: 7000 }
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(m.selects).toEqual([POLITICA_COLUMNAS_PARA_VENDER])
    expect(result.current.politicas.montoMinimoPedido).toBe(7000)
  })

  it('otro error de la RPC es un error de la carga (manda el caché)', async () => {
    m.reservada = { data: null, error: { code: '42501', message: 'permission denied' } }
    m.cache = { montoMinimoPedido: 7000 }
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isError).toBe(true))
    expect(result.current.politicas.montoMinimoPedido).toBe(7000)
  })
})

describe('usePoliticasComercialesQuery — mostrarSinStock', () => {
  it('el default es true (lo que hacía la app antes de la política)', () => {
    expect(POLITICAS_POR_DEFECTO.mostrarSinStock).toBe(true)
  })

  it('sin fila del servidor queda en true', async () => {
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.politicas.mostrarSinStock).toBe(true)
  })

  it('false configurado se respeta (?? y no ||)', async () => {
    m.fila = { monto_minimo_pedido: 0, mostrar_sin_stock: false }
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.politicas.mostrarSinStock).toBe(false)
  })

  it('true del servidor se mapea', async () => {
    m.fila = { mostrar_sin_stock: true }
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.politicas.mostrarSinStock).toBe(true)
  })

  it('un caché de Dexie viejo, sin el campo, se mergea con los defaults', async () => {
    // Sin respuesta del servidor (offline): manda el caché, que no trae el campo.
    m.colgar = true
    m.cache = { montoMinimoPedido: 5000, comisionPctPreventista: 3 }
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.politicas.montoMinimoPedido).toBe(5000))
    expect(result.current.politicas.mostrarSinStock).toBe(true)
    expect(result.current.politicas.diasAlertaVencimiento).toBe(60)
  })
})

describe('usePoliticasComercialesQuery — ventanaPrecioAnteriorHoras (#1157)', () => {
  it('el default es 24 (el DEFAULT de la columna, mig 363)', () => {
    expect(POLITICAS_POR_DEFECTO.ventanaPrecioAnteriorHoras).toBe(24)
  })

  it('sin fila del servidor queda en 24', async () => {
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.politicas.ventanaPrecioAnteriorHoras).toBe(24)
  })

  it('un 0 configurado se respeta (?? y no ||): es "sin tolerancia"', async () => {
    m.fila = { ventana_precio_anterior_horas: 0 }
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.politicas.ventanaPrecioAnteriorHoras).toBe(0)
  })

  it('un 48 del servidor se mapea', async () => {
    m.fila = { ventana_precio_anterior_horas: 48 }
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.politicas.ventanaPrecioAnteriorHoras).toBe(48)
  })

  it('un caché de Dexie viejo, sin el campo, se mergea en 24', async () => {
    m.colgar = true
    m.cache = { montoMinimoPedido: 5000, mostrarSinStock: false }
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.politicas.montoMinimoPedido).toBe(5000))
    expect(result.current.politicas.ventanaPrecioAnteriorHoras).toBe(24)
    expect(result.current.politicas.mostrarSinStock).toBe(false)
  })

  it('la mutación llama la RPC con p_horas y guarda el caché con el campo, sin perder los demás', async () => {
    m.rpc.mockResolvedValue({ data: 48, error: null })
    m.cache = { ...POLITICAS_POR_DEFECTO, montoMinimoPedido: 5000, mostrarSinStock: false }
    const { result } = renderHook(() => useActualizarVentanaPrecioAnteriorMutation(), { wrapper })
    let devuelto: number | undefined
    await act(async () => { devuelto = await result.current.mutateAsync(48) })
    expect(m.rpc).toHaveBeenCalledWith('actualizar_ventana_precio_anterior', { p_horas: 48 })
    expect(devuelto).toBe(48)
    expect(cacheData).toHaveBeenCalledWith(
      'politicas_comerciales',
      expect.objectContaining({ ventanaPrecioAnteriorHoras: 48, montoMinimoPedido: 5000, mostrarSinStock: false }),
      undefined,
      1,
    )
  })

  it('si la RPC falla, la mutación rechaza y no toca el caché', async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: 'Acceso denegado: se requiere rol admin', code: 'P0001' } })
    const { result } = renderHook(() => useActualizarVentanaPrecioAnteriorMutation(), { wrapper })
    await act(async () => {
      await expect(result.current.mutateAsync(48)).rejects.toThrow('Acceso denegado: se requiere rol admin')
    })
    expect(cacheData).not.toHaveBeenCalled()
  })
})

describe('usePoliticasComercialesQuery — el % de la simulación del gerencial (D11, T7)', () => {
  it('sale de la RPC reservada; sin dato es 2 y un 0 configurado se respeta', async () => {
    expect(POLITICAS_POR_DEFECTO.comisionPctSimulacion).toBe(2)
    expect(POLITICA_COLUMNAS_RESERVADAS.split(', ')).toContain('comision_pct_simulacion')
    m.reservada = { data: [{ comision_pct_simulacion: '0.00' }], error: null }
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.politicas.comisionPctSimulacion).toBe(0)
  })

  it('la mutación llama la RPC con p_pct y guarda el caché con el campo, sin perder los demás', async () => {
    m.rpc.mockResolvedValue({ data: 3.5, error: null })
    m.cache = { ...POLITICAS_POR_DEFECTO, montoMinimoPedido: 5000 }
    const { result } = renderHook(() => useActualizarComisionPctSimulacionMutation(), { wrapper })
    let devuelto: number | undefined
    await act(async () => { devuelto = await result.current.mutateAsync(3.5) })
    expect(m.rpc).toHaveBeenCalledWith('actualizar_comision_pct_simulacion', { p_pct: 3.5 })
    expect(devuelto).toBe(3.5)
    expect(cacheData).toHaveBeenCalledWith(
      'politicas_comerciales',
      expect.objectContaining({ comisionPctSimulacion: 3.5, montoMinimoPedido: 5000 }),
      undefined,
      1,
    )
  })

  it('si la RPC rechaza (no es admin), la mutación rechaza y no toca el caché', async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: 'Sólo un admin puede cambiar el porcentaje de la simulación de comisiones', code: '42501' } })
    const { result } = renderHook(() => useActualizarComisionPctSimulacionMutation(), { wrapper })
    await act(async () => {
      await expect(result.current.mutateAsync(9)).rejects.toThrow('Sólo un admin')
    })
    expect(cacheData).not.toHaveBeenCalled()
  })
})

describe('usePoliticasComercialesQuery — alertas de combos (#1194)', () => {
  it('sin fila usa los defaults, y un 0 configurado se respeta', async () => {
    expect(POLITICAS_POR_DEFECTO.comboMargenMinimoPct).toBe(10)
    expect(POLITICAS_POR_DEFECTO.comboDescuentoMaximoPct).toBe(30)
    m.fila = { combo_margen_minimo_pct: 0, combo_descuento_maximo_pct: '25.5' }
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.politicas.comboMargenMinimoPct).toBe(0)
    expect(result.current.politicas.comboDescuentoMaximoPct).toBe(25.5)
  })

  it('la mutación manda los dos topes juntos y actualiza el caché sin pisar el resto', async () => {
    m.cache = { ...POLITICAS_POR_DEFECTO, montoMinimoPedido: 5000 }
    m.rpc.mockResolvedValue({ data: null, error: null })
    const { result } = renderHook(() => useActualizarAlertasCombosMutation(), { wrapper })
    await act(async () => { await result.current.mutateAsync({ margenMinimoPct: 12, descuentoMaximoPct: 40 }) })
    expect(m.rpc).toHaveBeenCalledWith('actualizar_alertas_combos', { p_margen_minimo_pct: 12, p_descuento_maximo_pct: 40 })
    expect(cacheData).toHaveBeenCalledWith(
      'politicas_comerciales',
      expect.objectContaining({ comboMargenMinimoPct: 12, comboDescuentoMaximoPct: 40, montoMinimoPedido: 5000 }),
      undefined,
      1,
    )
  })
})

describe('usePoliticasComercialesQuery — días hacia atrás de la fecha del pedido (#1514)', () => {
  it('el default es 7 (el DEFAULT de la columna, mig 481), sin fila y con un caché viejo', async () => {
    expect(POLITICAS_POR_DEFECTO.diasAtrasFechaPedido).toBe(7)
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.politicas.diasAtrasFechaPedido).toBe(7)
  })

  it('un caché de Dexie escrito antes del campo se mergea en 7', async () => {
    m.colgar = true
    m.cache = { montoMinimoPedido: 5000 }
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.politicas.montoMinimoPedido).toBe(5000))
    expect(result.current.politicas.diasAtrasFechaPedido).toBe(7)
  })

  it('un 0 configurado se respeta (?? y no ||): sólo la fecha de hoy', async () => {
    m.fila = { dias_atras_fecha_pedido: 0 }
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.politicas.diasAtrasFechaPedido).toBe(0)
  })

  it('M10-2: manda lo que dice dias_atras_fecha_pedido(), aunque la RLS oculte la fila', async () => {
    m.fila = null
    m.rpc.mockImplementation((fn: string) => Promise.resolve(
      fn === 'dias_atras_fecha_pedido' ? { data: 2, error: null } : { data: null, error: null }))
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(m.rpc).toHaveBeenCalledWith('dias_atras_fecha_pedido')
    expect(result.current.politicas.diasAtrasFechaPedido).toBe(2)
  })

  it('M10-2: si la RPC falla (un server de antes), queda lo de la tabla', async () => {
    m.fila = { dias_atras_fecha_pedido: 4 }
    m.rpc.mockResolvedValue({ data: null, error: { message: 'Could not find the function', code: 'PGRST202' } })
    const { result } = renderHook(() => usePoliticasComercialesQuery(), { wrapper })
    await waitFor(() => expect(result.current.isSuccess).toBe(true))
    expect(result.current.politicas.diasAtrasFechaPedido).toBe(4)
  })

  it('la mutación llama la RPC con p_dias y guarda el caché con el campo, sin perder los demás', async () => {
    m.rpc.mockResolvedValue({ data: 3, error: null })
    m.cache = { ...POLITICAS_POR_DEFECTO, montoMinimoPedido: 5000 }
    const { result } = renderHook(() => useActualizarDiasAtrasFechaPedidoMutation(), { wrapper })
    let devuelto: number | undefined
    await act(async () => { devuelto = await result.current.mutateAsync(3) })
    expect(m.rpc).toHaveBeenCalledWith('actualizar_dias_atras_fecha_pedido', { p_dias: 3 })
    expect(devuelto).toBe(3)
    expect(cacheData).toHaveBeenCalledWith(
      'politicas_comerciales',
      expect.objectContaining({ diasAtrasFechaPedido: 3, montoMinimoPedido: 5000 }),
      undefined,
      1,
    )
  })

  it('si la RPC falla, la mutación rechaza y no toca el caché', async () => {
    m.rpc.mockResolvedValue({ data: null, error: { message: 'Acceso denegado: se requiere rol admin', code: 'P0001' } })
    const { result } = renderHook(() => useActualizarDiasAtrasFechaPedidoMutation(), { wrapper })
    await act(async () => {
      await expect(result.current.mutateAsync(3)).rejects.toThrow('Acceso denegado: se requiere rol admin')
    })
    expect(cacheData).not.toHaveBeenCalled()
  })
})
