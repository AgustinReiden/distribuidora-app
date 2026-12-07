/**
 * Tests del contrato de la anulacion de salvedades (mig 244, decision #621).
 *
 * EL BUG: habia dos caminos para "anular" y hacian cosas distintas.
 * `resolver_salvedad(id, 'anulada')` --lo que disparaba el picker-- sólo
 * escribia el estado: la linea del pedido seguia recortada, la plata seguia
 * sin cobrarse y la merma por dañado/vencido seguia viva. Y encima trababa al
 * `anular_salvedad` de verdad para siempre ("Ya anulada").
 *
 * Lo que fijan estos tests es la mitad del cliente: que la anulacion viaje por
 * su propia RPC y que una negativa de negocio --que el RPC devuelve con HTTP
 * 200 y `success: false`-- llegue como Error y no como exito silencioso. La
 * otra mitad --restituir la linea, recalcular totales, anular la merma-- vive
 * en la mig 244 y la verifica su propio ensayo contra la base.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = []
let rpcResult: { data: unknown; error: { message: string } | null } = {
  data: { success: true },
  error: null,
}

vi.mock('../supabase/base', () => ({
  supabase: {
    rpc: (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args })
      return Promise.resolve(rpcResult)
    },
    from: (tabla: string) => {
      throw new Error(`la anulacion no deberia tocar la tabla ${tabla}`)
    },
  },
}))

// El hook importa `mermasReporteKeys` para invalidar el reporte de mermas, y ese
// modulo crea el cliente real al importarse (necesita las env de Vite, que en la
// corrida sin `.env` no estan). Se mockea el cliente, no la clave.
vi.mock('../../lib/supabase', () => ({ supabase: {} }))

import {
  useAnularSalvedadMutation, useAnularSalvedadSoloMarcaMutation, AnularSalvedadPideDestino, AnularSalvedadPedidoEditado,
} from './useAnularSalvedadMutation'
import { salvedadesKeys } from './useSalvedadesQuery'

function makeWrapper(qc: QueryClient) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>
  }
}

function setup() {
  const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  return renderHook(() => useAnularSalvedadMutation(), { wrapper: makeWrapper(qc) })
}

describe('anular una salvedad — contrato con el servidor', () => {
  beforeEach(() => {
    rpcCalls.length = 0
    rpcResult = { data: { success: true }, error: null }
  })

  it('llama a anular_salvedad, no a resolver_salvedad', async () => {
    const { result } = setup()

    await result.current.mutateAsync({ salvedadId: '42', notas: 'se cargó por error' })

    await waitFor(() => expect(rpcCalls).toHaveLength(1))
    expect(rpcCalls[0].fn).toBe('anular_salvedad')
    expect(rpcCalls[0].args).toEqual({ p_salvedad_id: 42, p_notas: 'se cargó por error' })
  })

  it('devuelve lo que el server repuso y lo que no pudo reponer del cobro (COB-A)', async () => {
    rpcResult = {
      data: { success: true, cobro_repuesto: 300, cobro_sin_reponer: '120.5' },
      error: null,
    }
    const { result } = setup()

    const resultado = await result.current.mutateAsync({ salvedadId: '42', notas: 'se cargó por error' })

    expect(resultado).toEqual({ success: true, cobroRepuesto: 300, cobroSinReponer: 120.5 })
  })

  it('una respuesta sin esos campos (o con basura) da 0, no NaN', async () => {
    rpcResult = { data: { success: true, cobro_sin_reponer: 'NaN' }, error: null }
    const { result } = setup()

    const resultado = await result.current.mutateAsync({ salvedadId: '42', notas: 'se cargó por error' })

    expect(resultado).toEqual({ success: true, cobroRepuesto: 0, cobroSinReponer: 0 })
  })

  it('el id viaja como number: los ids son bigint y llegan como number en runtime', async () => {
    const { result } = setup()

    await result.current.mutateAsync({ salvedadId: '907', notas: 'llegó bien la mercadería' })

    expect(rpcCalls[0].args.p_salvedad_id).toBe(907)
  })

  it('una negativa de negocio (success:false con HTTP 200) sube como Error', async () => {
    rpcResult = {
      data: {
        success: false,
        error: 'Esta salvedad es sobre un regalo de promocion.',
        codigo: 'anulacion_toca_promociones',
      },
      error: null,
    }
    const { result } = setup()

    await expect(
      result.current.mutateAsync({ salvedadId: '42', notas: 'probando' }),
    ).rejects.toThrow('Esta salvedad es sobre un regalo de promocion.')
  })

  // T5 (decisión del dueño 28/11): con la caja de ese día cerrada, el server pide elegir a dónde va la
  // diferencia; el hook lo avisa con su error y manda lo que el admin eligió.
  it('con la caja cerrada sube un AnularSalvedadPideDestino, y manda el destino elegido', async () => {
    rpcResult = {
      data: { success: false, codigo: 'caja_cerrada', puede_elegir: true, error: 'La caja está cerrada. Elegí.' },
      error: null,
    }
    const { result } = setup()
    const fallo = await result.current.mutateAsync({ salvedadId: '42', notas: 'se cargó por error' }).catch(e => e)
    expect(fallo).toBeInstanceOf(AnularSalvedadPideDestino)
    expect(fallo.message).toBe('La caja está cerrada. Elegí.')

    rpcResult = { data: { success: true }, error: null }
    await result.current.mutateAsync({ salvedadId: '42', notas: 'se cargó por error', destinoCobro: 'cliente' })
    expect(rpcCalls[1].args).toEqual({ p_salvedad_id: 42, p_notas: 'se cargó por error', p_destino_cobro: 'cliente' })
  })

  it('un error de transporte tambien rechaza', async () => {
    rpcResult = { data: null, error: { message: 'network down' } }
    const { result } = setup()

    await expect(
      result.current.mutateAsync({ salvedadId: '42', notas: 'probando' }),
    ).rejects.toThrow('network down')
  })
})

describe('anular una salvedad — la lista de salvedades se entera', () => {
  beforeEach(() => {
    rpcCalls.length = 0
    rpcResult = { data: { success: true }, error: null }
  })

  // La lista y los KPIs viven en TanStack Query (useSalvedadesQuery): sin esta
  // invalidación la salvedad anulada seguiría viéndose como pendiente.
  it('invalida salvedadesKeys.all (lista y KPIs de todas las páginas)', async () => {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    const invalidar = vi.spyOn(qc, 'invalidateQueries')
    const { result } = renderHook(() => useAnularSalvedadMutation(), { wrapper: makeWrapper(qc) })

    await result.current.mutateAsync({ salvedadId: '42', notas: 'se cargó por error' })

    await waitFor(() => expect(invalidar).toHaveBeenCalledWith({ queryKey: salvedadesKeys.all }))
  })
})

describe('anular una salvedad — el saldo del cliente se entera (FRT-2)', () => {
  beforeEach(() => {
    rpcCalls.length = 0
    rpcResult = { data: { success: true }, error: null }
  })

  // Anular restituye la línea y sube el total de la boleta: el saldo cacheado del
  // cliente quedaba viejo hasta 5 minutos y el alta siguiente avisaba mal.
  it('invalida los clientes', async () => {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    const invalidar = vi.spyOn(qc, 'invalidateQueries')
    const { result } = renderHook(() => useAnularSalvedadMutation(), { wrapper: makeWrapper(qc) })

    await result.current.mutateAsync({ salvedadId: '42', notas: 'se cargó por error' })

    await waitFor(() => expect(invalidar).toHaveBeenCalledWith({ queryKey: ['clientes'] }))
  })
})

// #1760: una edición posterior del pedido ya corrigió todo; el admin puede anular sólo la marca.
describe('anular una salvedad — pedido editado después (#1760)', () => {
  beforeEach(() => {
    rpcCalls.length = 0
    rpcResult = { data: { success: true }, error: null }
  })

  it('codigo pedido_editado sube un AnularSalvedadPedidoEditado con el mensaje del server', async () => {
    rpcResult = {
      data: { success: false, codigo: 'pedido_editado', error: 'El pedido se editó después de la salvedad.' },
      error: null,
    }
    const { result } = setup()
    const fallo = await result.current.mutateAsync({ salvedadId: '42', notas: 'se cargó por error' }).catch(e => e)
    expect(fallo).toBeInstanceOf(AnularSalvedadPedidoEditado)
    expect(fallo.message).toBe('El pedido se editó después de la salvedad.')
  })

  it('anular sólo la marca llama a anular_salvedad_solo_marca con el id numérico y el motivo', async () => {
    rpcResult = { data: { success: true, solo_marca: true }, error: null }
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    const invalidar = vi.spyOn(qc, 'invalidateQueries')
    const { result } = renderHook(() => useAnularSalvedadSoloMarcaMutation(), { wrapper: makeWrapper(qc) })

    await result.current.mutateAsync({ salvedadId: '42', motivo: 'la edición ya lo corrigió' })

    expect(rpcCalls).toEqual([{ fn: 'anular_salvedad_solo_marca', args: { p_salvedad_id: 42, p_motivo: 'la edición ya lo corrigió' } }])
    await waitFor(() => expect(invalidar).toHaveBeenCalledWith({ queryKey: salvedadesKeys.all }))
    expect(invalidar).toHaveBeenCalledWith({ queryKey: ['pedidos'] })
  })

  it('un rechazo (salvedad_de_combo, rotura_propia…) sube con el mensaje tal cual', async () => {
    rpcResult = { data: { success: false, codigo: 'salvedad_de_combo', error: 'Esta salvedad es sobre un combo: corregir a mano.' }, error: null }
    const { result } = renderHook(() => useAnularSalvedadSoloMarcaMutation(), {
      wrapper: makeWrapper(new QueryClient({ defaultOptions: { mutations: { retry: false } } })),
    })
    await expect(result.current.mutateAsync({ salvedadId: '42', motivo: 'la edición ya lo corrigió' }))
      .rejects.toThrow('Esta salvedad es sobre un combo: corregir a mano.')
  })
})
