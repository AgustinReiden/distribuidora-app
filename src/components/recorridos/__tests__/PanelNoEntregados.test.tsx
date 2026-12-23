/**
 * El panel de no entregados no da por entregado lo que nadie marcó (03-9 de la auditoría de punta
 * a punta, 22/12): sin marcas decía en verde «Todo lo que salió se entregó», y lo que no se entrega
 * casi siempre se cancela con un motivo, no se marca.
 */
import type { ReactNode } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

type Respuesta = { data: unknown; error: unknown }
const { respuestas, filtros } = vi.hoisted(() => ({
  respuestas: {} as Record<string, { data: unknown; error: unknown }>,
  filtros: [] as Array<[string, string, ...unknown[]]>,
}))
vi.mock('../../../hooks/supabase/base', () => ({
  supabase: {
    from: (tabla: string) => {
      const b: unknown = new Proxy({}, {
        get: (_t, metodo: string) => metodo === 'then'
          ? (ok: (r: Respuesta) => unknown, mal: (e: unknown) => unknown) => Promise.resolve(respuestas[tabla]).then(ok, mal)
          : (...args: unknown[]) => { filtros.push([tabla, metodo, ...args]); return b },
      })
      return b
    },
  },
}))
vi.mock('../../../contexts/SucursalContext', () => ({ useSucursal: () => ({ currentSucursalId: 2 }) }))
vi.mock('../../../hooks/queries', async () => await import('../../../hooks/queries/useNoEntregadosQuery'))

import PanelNoEntregados from '../PanelNoEntregados'

const cancelado = (motivo: string | null, canal = 'app') => ({ estado: 'cancelado', canal, motivo_cancelacion_tipo: motivo })

function montar() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const Envoltorio = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  render(<PanelNoEntregados desde="2026-12-01" hasta="2026-12-07" />, { wrapper: Envoltorio })
}

beforeEach(() => {
  filtros.length = 0
  respuestas.recorrido_pedidos = { data: [], error: null }
  respuestas.pedidos = { data: [], error: null }
})

describe('PanelNoEntregados — sin marcas (03-9)', () => {
  it('dice que nadie marcó, y al lado cuántos se cancelaron por un motivo de reparto', async () => {
    respuestas.pedidos = {
      data: [cancelado('cerrado'), cancelado('cliente_rechaza'), cancelado('error_de_carga'), cancelado('cerrado', 'cambio')],
      error: null,
    }
    montar()
    expect(await screen.findByText(/Nadie marcó no entregados/)).toBeInTheDocument()
    expect(await screen.findByText(/2 pedidos tomados en esas fechas se cancelaron por un motivo de reparto/)).toBeInTheDocument()
    expect(screen.queryByText(/Todo lo que salió se entregó/)).not.toBeInTheDocument()
    expect(filtros).toEqual(expect.arrayContaining([
      ['pedidos', 'eq', 'estado', 'cancelado'],
      ['pedidos', 'gte', 'fecha', '2026-12-01'],
      ['pedidos', 'lte', 'fecha', '2026-12-07'],
    ]))
  })

  it('uno solo, en singular', async () => {
    respuestas.pedidos = { data: [cancelado('cerrado')], error: null }
    montar()
    expect(await screen.findByText(/1 pedido tomado en esas fechas se canceló por un motivo de reparto/)).toBeInTheDocument()
  })

  it('ninguno cancelado', async () => {
    montar()
    expect(await screen.findByText(/Ningún pedido tomado en esas fechas se canceló por un motivo de reparto/)).toBeInTheDocument()
  })

  it('si no se pudieron contar los cancelados, no dice que no hubo', async () => {
    respuestas.pedidos = { data: null, error: { message: 'x', details: '', hint: '', code: 'P0001' } }
    montar()
    expect(await screen.findByText(/No se pudieron contar los pedidos cancelados/)).toBeInTheDocument()
    expect(screen.queryByText(/Ningún pedido/)).not.toBeInTheDocument()
  })

  it('si no cargaron los no entregados, no dice que nadie marcó', async () => {
    respuestas.recorrido_pedidos = { data: null, error: { message: 'x', details: '', hint: '', code: 'P0001' } }
    montar()
    expect(await screen.findByText(/No se pudieron cargar los no entregados/)).toBeInTheDocument()
    expect(screen.queryByText(/Nadie marcó/)).not.toBeInTheDocument()
  })

  it('con marcas muestra el total, como antes', async () => {
    respuestas.recorrido_pedidos = { data: [{ motivo_no_entrega: 'cerrado', barrida: 1 }], error: null }
    montar()
    await waitFor(() => expect(screen.queryByText(/Cargando/)).not.toBeInTheDocument())
    expect(await screen.findByText(/vuelven al pool/)).toBeInTheDocument()
    expect(screen.queryByText(/Nadie marcó/)).not.toBeInTheDocument()
  })
})
