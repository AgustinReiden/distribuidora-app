/**
 * Al cambiar de sucursal, cada consulta sale con el encabezado de SU sucursal. Las que estaban en pantalla se
 * volvían a pedir antes de que la app se redibujara: iban con el encabezado de la nueva y la respuesta quedaba
 * a nombre de la vieja, también en el teléfono (la configuración y los combos). Al volver, sin señal, se
 * trabajaba con el mínimo de compra de la otra.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'

const m = vi.hoisted(() => ({ encabezado: null as number | null, pedidos: [] as string[], guardado: {} as Record<string, unknown> }))
const tras = <T,>(valor: T) => new Promise<T>(r => setTimeout(() => r(valor), 15))
const FILAS = [1, 2].map(id => ({ sucursal_id: id, es_default: id === 1, sucursal: { id, nombre: `Sucursal ${id}` } }))

vi.mock('../lib/supabase', () => ({
  supabase: {
    from: (tabla: string) => ({ select: () => ({ eq: () => Promise.resolve({ data: tabla === 'usuario_sucursales' ? FILAS : [], error: null }) }) }),
    rpc: () => tras({ data: { success: true }, error: null }),
  },
  setSucursalHeader: (id: number | null) => { m.encabezado = id },
}))
vi.mock('../hooks/supabase/base', () => ({ notifyError: vi.fn() }))

import { SucursalProvider, useSucursal } from './SucursalContext'

/** Una pantalla como las de la app: la clave lleva la sucursal, y lo que llega se guarda en el teléfono. */
function Pantalla() {
  const { currentSucursalId, switchSucursal } = useSucursal()
  const { data } = useQuery({
    queryKey: ['minimo', currentSucursalId],
    enabled: currentSucursalId != null,
    queryFn: async () => {
      const respuesta = `lo de la ${m.encabezado}`
      m.pedidos.push(`clave ${currentSucursalId}, encabezado ${m.encabezado}`)
      await tras(null)
      m.guardado[String(currentSucursalId)] = respuesta
      return respuesta
    },
  })
  return (
    <>
      <p data-testid="ve">{`${currentSucursalId}: ${data ?? 'nada'}`}</p>
      <button type="button" onClick={() => { void switchSucursal(currentSucursalId === 1 ? 2 : 1) }}>Cambiar</button>
    </>
  )
}
const ve = (texto: string) => waitFor(() => expect(screen.getByTestId('ve')).toHaveTextContent(texto))

describe('SucursalContext — al cambiar de sucursal', () => {
  const entorno = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  beforeEach(() => { m.encabezado = null; m.pedidos = []; m.guardado = {}; localStorage.clear() })
  afterEach(() => { entorno.IS_REACT_ACT_ENVIRONMENT = true })

  it('ninguna consulta sale con el encabezado de otra, y lo guardado de cada una es lo suyo', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 300_000 } } })}>
        <SucursalProvider userId="u1" globalRol="admin"><Pantalla /></SucursalProvider>
      </QueryClientProvider>,
    )
    await ve('1: lo de la 1')
    // Como en el navegador: con `act`, React redibuja en otro momento y el cruce no se ve.
    entorno.IS_REACT_ACT_ENVIRONMENT = false
    screen.getByText('Cambiar').click()
    await ve('2: lo de la 2')
    await tras(null); await tras(null)

    expect(m.pedidos.filter(p => !/clave (\d), encabezado \1/.test(p))).toEqual([])
    expect(m.guardado).toEqual({ 1: 'lo de la 1', 2: 'lo de la 2' })

    screen.getByText('Cambiar').click()
    await ve('1: lo de la 1')
    await tras(null); await tras(null)
    // Al volver se pide de nuevo (lo de antes pudo cambiar), y otra vez con su encabezado.
    expect(m.pedidos.filter(p => p === 'clave 1, encabezado 1').length).toBeGreaterThan(1)
    expect(m.pedidos.filter(p => !/clave (\d), encabezado \1/.test(p))).toEqual([])
    expect(m.guardado).toEqual({ 1: 'lo de la 1', 2: 'lo de la 2' })
  })
})
