/**
 * 07-4: la compra viaja al server con la clave del formulario (`p_clave`), y un corte de red no
 * devuelve el Guardar hasta refrescar lo que dice si la compra entró: la lista de Compras y el
 * aviso de misma factura. El reintento de una compra que ya había entrado (`replay`) termina igual
 * lo que va después del alta: los vencimientos, las unidades por pallet y lo que aprendió el escáner.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const rpc = vi.fn()

/** Las compras que hay en la «base», y cuántas veces se leyó cada consulta. */
let enLaBase: Array<Record<string, unknown>> = []
let lecturas = { lista: 0, mismaFactura: 0 }
/** Si está, las lecturas esperan esto antes de contestar. */
let demora: Promise<void> | null = null

/** `supabase.from('compras')`: la de misma factura es la única que filtra con `ilike`. */
function consulta() {
  let cual: keyof typeof lecturas = 'lista'
  const q: Record<string, unknown> = {}
  for (const m of ['select', 'neq', 'eq', 'order', 'limit', 'is', 'in', 'gte', 'lte']) q[m] = () => q
  q.ilike = () => { cual = 'mismaFactura'; return q }
  q.then = (ok: (v: unknown) => unknown, mal: (e: unknown) => unknown) => {
    lecturas[cual]++
    return (demora ?? Promise.resolve()).then(() => ({ data: [...enLaBase], error: null })).then(ok, mal)
  }
  return q
}

vi.mock('../supabase/base', () => ({
  supabase: {
    rpc: (...args: unknown[]) => rpc(...args),
    from: () => consulta(),
    auth: { getUser: () => Promise.resolve({ data: { user: { id: 'admin-1' } } }) },
  },
}))
vi.mock('../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 1 }) }))

import { useRegistrarCompraMutation, useComprasQuery, useComprasMismaFacturaQuery } from './useComprasQuery'
import { diceQueNoEntro } from '../../utils/claveCompra'
import type { CompraFormInputExtended } from '../../types'

const CLAVE = '3f0c2a52-7f0b-4a59-9d0c-2b8f0f5a1c11'
const COMPRA = {
  clave: CLAVE,
  proveedorId: '3',
  proveedorNombre: null,
  numeroFactura: '0001-00001234',
  fechaCompra: '2026-12-01',
  subtotal: 1000,
  iva: 210,
  total: 1210,
  formaPago: 'efectivo',
  notas: null,
  tipoFactura: 'FC',
  usuarioId: 'user-1',
  items: [{ productoId: '7', cantidad: 10, costoUnitario: 100, subtotal: 1000, vencimientos: [{ fecha: '2027-03-01', cantidad: 10 }] }],
  cargos: [],
  iiDeclarado: {},
  medidasFicha: [{ producto_id: '7', medida_id: '1', unidades_por: 84 }],
  equivalenciasEscaneo: [{ producto_id: '7', codigo_proveedor: 'A-7', descripcion: 'PRODUCTO SIETE' }],
} as unknown as CompraFormInputExtended

const GUARDADA = {
  id: 226, numero_factura: '0001-00001234', fecha_compra: '2026-12-01', total: 1210, estado: 'recibida',
  proveedor_id: 3, proveedor_nombre: null, proveedor: { nombre: 'Proveedor' }, items: [],
}
const CORTE = { data: null, error: { message: 'TypeError: Failed to fetch', details: '', hint: '', code: '' } }

/** La pantalla de Compras con el modal abierto: la lista, el aviso de misma factura y el alta. */
async function pantalla() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const { result } = renderHook(() => ({
    lista: useComprasQuery(),
    misma: useComprasMismaFacturaQuery({ proveedorId: '3', proveedorNombre: '', numeroFactura: '0001-00001234' }),
    registrar: useRegistrarCompraMutation(),
  }), { wrapper: ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider> })
  await waitFor(() => { expect(result.current.lista.data).toEqual([]); expect(result.current.misma.data).toEqual([]) })
  expect(lecturas).toEqual({ lista: 1, mismaFactura: 1 })
  return result
}

/** El server guardó la compra y la respuesta se perdió. */
const entraYSeCorta = () => rpc.mockImplementation((fn: string) => {
  if (fn !== 'registrar_compra_completa') return Promise.resolve({ data: null, error: null })
  enLaBase = [GUARDADA]
  return Promise.resolve(CORTE)
})
const responde = (r: Record<string, unknown>) => rpc.mockImplementation((fn: string) =>
  Promise.resolve({ data: fn === 'registrar_compra_completa' ? { success: true, compra_id: 226, ...r } : null, error: null }))
const llamadas = (fn: string) => rpc.mock.calls.filter(c => c[0] === fn).map(c => c[1] as Record<string, unknown>)

beforeEach(() => {
  rpc.mockReset()
  enLaBase = []
  lecturas = { lista: 0, mismaFactura: 0 }
  demora = null
})
afterEach(() => { vi.useRealTimers() })

describe('la clave de la compra', () => {
  it('viaja como p_clave', async () => {
    responde({})
    const p = await pantalla()
    await act(async () => { await p.current.registrar.mutateAsync(COMPRA) })
    expect(llamadas('registrar_compra_completa')).toEqual([expect.objectContaining({ p_clave: CLAVE })])
  })
})

describe('se corta la red al guardar', () => {
  it('cuando vuelve el error, la lista y el aviso de misma factura ya muestran la compra que entró', async () => {
    entraYSeCorta()
    const p = await pantalla()
    await act(async () => { await expect(p.current.registrar.mutateAsync(COMPRA)).rejects.toThrow(/Sin conexión/) })
    expect(lecturas).toEqual({ lista: 2, mismaFactura: 2 })
    await waitFor(() => {
      expect(p.current.lista.data).toHaveLength(1)
      expect(p.current.misma.data).toEqual([expect.objectContaining({ id: '226' })])
    })
  })

  it('el Guardar no vuelve hasta que ese refresco contesta', async () => {
    entraYSeCorta()
    const p = await pantalla()
    let contesta = () => {}
    demora = new Promise<void>(r => { contesta = r })
    let termino = false
    let intento: Promise<unknown> = Promise.resolve()
    await act(async () => {
      intento = p.current.registrar.mutateAsync(COMPRA).catch((e: unknown) => e).finally(() => { termino = true })
      await new Promise(r => setTimeout(r, 100))
    })
    expect(termino).toBe(false)
    await act(async () => { contesta(); await intento })
    expect(termino).toBe(true)
  })

  it('si el refresco tampoco contesta (sigue sin señal), el Guardar vuelve igual en 10 segundos o menos', async () => {
    entraYSeCorta()
    const p = await pantalla()
    demora = new Promise<void>(() => {})
    vi.useFakeTimers()
    let termino = false
    await act(async () => {
      void p.current.registrar.mutateAsync(COMPRA).catch(() => {}).finally(() => { termino = true })
      await vi.advanceTimersByTimeAsync(10_000)
    })
    expect(termino).toBe(true)
  })

  it('el mensaje dice que reintentar lo mismo no la carga dos veces', async () => {
    entraYSeCorta()
    const p = await pantalla()
    await act(async () => { await expect(p.current.registrar.mutateAsync(COMPRA)).rejects.toThrow(/no se carga dos veces/i) })
  })
})

describe('un corte con un texto que no se reconoce', () => {
  it('muestra el mensaje de sin conexión, refresca y deja el intento en duda', async () => {
    rpc.mockImplementation((fn: string) => {
      if (fn !== 'registrar_compra_completa') return Promise.resolve({ data: null, error: null })
      enLaBase = [GUARDADA]
      return Promise.resolve({ data: null, error: { message: 'TypeError: network error', details: '', hint: '', code: '' } })
    })
    const p = await pantalla()
    let error: unknown
    await act(async () => { error = await p.current.registrar.mutateAsync(COMPRA).catch((e: unknown) => e) })
    expect((error as Error).message).toMatch(/Sin conexión.*no se carga dos veces/i)
    expect(diceQueNoEntro(error, false)).toBe(false)
    expect(lecturas).toEqual({ lista: 2, mismaFactura: 2 })
  })
})

describe('el server rechaza porque la compra ya había entrado', () => {
  const rechaza = (r: Record<string, unknown>) => rpc.mockImplementation((fn: string) =>
    Promise.resolve({ data: fn === 'registrar_compra_completa' ? { success: false, ...r } : null, error: null }))

  it('con ya_entro, muestra el motivo, deja el intento en duda y refresca la lista', async () => {
    rechaza({ error: 'Ahora es la #300.', ya_entro: true })
    const p = await pantalla()
    let error: unknown
    await act(async () => { error = await p.current.registrar.mutateAsync(COMPRA).catch((e: unknown) => e) })
    expect((error as Error).message).toBe('Ahora es la #300.')
    expect(diceQueNoEntro(error, false)).toBe(false)
    expect(lecturas).toEqual({ lista: 2, mismaFactura: 2 })
  })

  it('sin ya_entro es un rechazo común: no entró, y no refresca', async () => {
    rechaza({ error: 'El subtotal no coincide.' })
    const p = await pantalla()
    let error: unknown
    await act(async () => { error = await p.current.registrar.mutateAsync(COMPRA).catch((e: unknown) => e) })
    expect(diceQueNoEntro(error, true)).toBe(true)
    expect(lecturas).toEqual({ lista: 1, mismaFactura: 1 })
  })
})

describe('el reintento de una compra que ya había entrado', () => {
  it('devuelve la compra guardada y avisa que es un reintento', async () => {
    responde({ replay: true })
    const p = await pantalla()
    let r: unknown
    await act(async () => { r = await p.current.registrar.mutateAsync(COMPRA) })
    expect(r).toMatchObject({ success: true, compraId: 226, replay: true })
  })

  it('termina los vencimientos, las medidas y las equivalencias sobre esa compra', async () => {
    responde({ replay: true })
    const p = await pantalla()
    await act(async () => { await p.current.registrar.mutateAsync(COMPRA) })
    expect(llamadas('sincronizar_lotes_compra')).toEqual([
      { p_compra_id: 226, p_lotes: [expect.objectContaining({ producto_id: 7, fecha_vencimiento: '2027-03-01', cantidad: 10 })] },
    ])
    expect(llamadas('guardar_producto_medidas')).toHaveLength(1)
    expect(llamadas('registrar_equivalencias_proveedor')).toEqual([expect.objectContaining({ p_proveedor_id: '3' })])
  })

  it('si la compra ya tiene vencimientos, no los pisa y avisa que quedaron como están', async () => {
    responde({ replay: true, con_lotes: true })
    const p = await pantalla()
    let r: { warningLotes?: string | null } = {}
    await act(async () => { r = await p.current.registrar.mutateAsync(COMPRA) })
    expect(llamadas('sincronizar_lotes_compra')).toEqual([])
    expect(r.warningLotes).toMatch(/vencimientos.*quedaron como están en Compras/i)
    expect(llamadas('guardar_producto_medidas')).toHaveLength(1)
  })

  it('si la compra ya tiene vencimientos y el formulario no traía ninguno, no avisa', async () => {
    responde({ replay: true, con_lotes: true })
    const p = await pantalla()
    let r: { warningLotes?: string | null } = {}
    await act(async () => { r = await p.current.registrar.mutateAsync({ ...COMPRA, items: COMPRA.items.map(i => ({ ...i, vencimientos: [] })) }) })
    expect(r.warningLotes).toBeNull()
  })

  it('si la compra no tiene vencimientos, los manda', async () => {
    responde({ replay: true, con_lotes: false })
    const p = await pantalla()
    await act(async () => { await p.current.registrar.mutateAsync(COMPRA) })
    expect(llamadas('sincronizar_lotes_compra')).toHaveLength(1)
  })
})
