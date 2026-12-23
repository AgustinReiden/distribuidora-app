/**
 * El hook del optimizador no publica nada por su cuenta y los errores salen en castellano
 * (03-2 y 03-5 de la auditoría de punta a punta, 22/12).
 *
 * `rutaOptimizada` es lo que prende «Ruta guardada» y los botones de imprimir: el hook la ponía
 * apenas contestaba el optimizador, antes de guardar. Y con un 4xx/5xx la pantalla mostraba el
 * texto en inglés de supabase-js, aunque la función manda un `mensaje` en castellano.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js'
import type { PedidoDB } from '../types'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('./supabase/base', () => ({ supabase: { functions: { invoke } } }))

import { useOptimizarRuta } from './useOptimizarRuta'

const pedido = (id: string, conPunto = true) => ({
  id, cliente_id: `c${id}`,
  cliente: { id: `c${id}`, nombre_fantasia: `Cliente ${id}`, ...(conPunto ? { latitud: -26.8, longitud: -65.2 } : {}) },
}) as unknown as PedidoDB

const RUTA = {
  success: true, total_pedidos: 1, distancia_total: 1000, duracion_total: 600,
  distancia_formato: '1 km', duracion_formato: '10 minutos',
  orden_optimizado: [{ pedido_id: '1', orden: 1 }],
}

beforeEach(() => { invoke.mockReset() })

async function optimizar(pedidos = [pedido('1')]) {
  const { result } = renderHook(() => useOptimizarRuta())
  let devuelto: unknown
  await act(async () => { devuelto = await result.current.optimizarRuta('t1', pedidos) })
  return { result, devuelto }
}

describe('useOptimizarRuta: la ruta la publica quien la guarda (03-2)', () => {
  it('devuelve la ruta calculada, con la distancia y la duración, y no la publica', async () => {
    invoke.mockResolvedValue({ data: RUTA, error: null })
    const { result, devuelto } = await optimizar()
    expect(devuelto).toEqual(RUTA)
    expect(result.current.rutaOptimizada).toBeNull()
  })

  it('sin ningún cliente con ubicación tampoco publica: esa ruta todavía no se guardó', async () => {
    const { result, devuelto } = await optimizar([pedido('1', false)])
    expect(devuelto).toMatchObject({ success: true })
    expect(result.current.rutaOptimizada).toBeNull()
    expect(invoke).not.toHaveBeenCalled()
  })
})

describe('useOptimizarRuta: el error sale en castellano (03-5)', () => {
  const conStatus = (status: number, cuerpo: string) => ({
    data: null, error: new FunctionsHttpError(new Response(cuerpo, { status })),
  })
  const enIngles = /edge function|non-2xx|failed|request|signal|abort/i

  it('un 429 muestra el mensaje que manda la función', async () => {
    invoke.mockResolvedValue(conStatus(429, JSON.stringify({ success: false, error: 'Demasiadas consultas', mensaje: 'Esperá un minuto y volvé a intentar.' })))
    const { result, devuelto } = await optimizar()
    expect(devuelto).toBeNull()
    expect(result.current.error).toBe('Esperá un minuto y volvé a intentar.')
  })

  it('un 200 con error muestra el mensaje, y el error si no hay mensaje', async () => {
    invoke.mockResolvedValue({ data: { success: false, error: 'Error al optimizar la ruta', mensaje: 'El servicio de mapas no pudo.' }, error: null })
    expect((await optimizar()).result.current.error).toBe('El servicio de mapas no pudo.')
    invoke.mockResolvedValue({ data: { success: false, error: 'Error al optimizar la ruta' }, error: null })
    expect((await optimizar()).result.current.error).toBe('Error al optimizar la ruta')
  })

  it.each([
    ['un 504 de la plataforma, sin JSON', conStatus(504, '<html>gateway</html>')],
    ['sin red', { data: null, error: new FunctionsFetchError(new TypeError('Failed to fetch')) }],
    ['una respuesta vacía', { data: null, error: null }],
  ])('%s: castellano, nunca el texto de la librería', async (_caso, respuesta) => {
    invoke.mockResolvedValue(respuesta)
    const { result } = await optimizar()
    expect(result.current.error).toBeTruthy()
    expect(result.current.error).not.toMatch(enIngles)
  })

  it('si la respuesta no llega nunca, la llamada tiene un límite por encima del corte de la plataforma', async () => {
    invoke.mockResolvedValue({ data: RUTA, error: null })
    await optimizar()
    const { timeout } = invoke.mock.calls[0][1] as { timeout?: number }
    expect(timeout).toBeGreaterThan(150_000)
    expect(timeout).toBeLessThanOrEqual(180_000)
  })

  it('dividir entre choferes: también en castellano', async () => {
    invoke.mockResolvedValue(conStatus(429, JSON.stringify({ mensaje: 'Esperá un minuto y volvé a intentar.' })))
    const { result } = renderHook(() => useOptimizarRuta())
    await act(async () => { await result.current.optimizarRutaMulti([{ transportista_id: 't1' }], [pedido('1')]) })
    expect(result.current.error).toBe('Esperá un minuto y volvé a intentar.')
  })
})
