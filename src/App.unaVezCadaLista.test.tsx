/**
 * 02-9 (= 14-1) de la auditoría del 22/12/2026: al abrir, la app pedía todo dos veces.
 *
 * Las pantallas se montaban antes de saber la sucursal: cada lista salía sin sucursal,
 * y otra vez cuando se sabía. Con datos móviles es el doble de espera en el peor momento.
 *
 * Acá todo es de verdad, también la pantalla de Pedidos: es la única forma de que una
 * consulta nueva que se escape quede a la vista. Con el reloj real.
 */
import { it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { dejarSesionEnElTelefono, esperar, instalarRed, limpiarRed, ok, type Red } from './test/redDeSupabase'

// Las otras pantallas de todos los días se precargan en segundo plano y no se montan.
vi.mock('./components/containers/ClientesContainer', () => ({ default: () => null }))
vi.mock('./components/containers/ComprasContainer', () => ({ default: () => null }))
vi.mock('./components/containers/VencimientosContainer', () => ({ default: () => null }))
vi.mock('./components/containers/DashboardContainer', () => ({ default: () => null }))
vi.mock('./components/containers/ProductosContainer', () => ({ default: () => null }))
vi.mock('./components/containers/ProveedoresContainer', () => ({ default: () => null }))
vi.mock('./components/containers/RevisionHorariosContainer', () => ({ default: () => null }))
vi.mock('./components/containers/UsuariosContainer', () => ({ default: () => null }))
vi.mock('./components/containers/ConfiguracionContainer', () => ({ default: () => null }))

let red: Red

// Cargar la App y la pantalla de Pedidos lleva mucho más que el test.
beforeAll(async () => {
  instalarRed()
  await import('./App')
  await import('./components/containers/PedidosContainer')
  limpiarRed()
}, 300_000)

beforeEach(() => {
  localStorage.clear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  red = instalarRed()
  dejarSesionEnElTelefono('ana', 1800)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  limpiarRed()
})

/** Lo que hace falta para saber quién es, si su sesión sigue abierta y en qué sucursal está: sale antes de saberla. */
const PARA_SABER_LA_SUCURSAL = ['perfiles', 'usuario_sucursales', 'perfil_roles', 'mi_sesion_abierta']

it('al abrir en Pedidos, ninguna lista se pide sin sucursal y ninguna se pide dos veces', async () => {
  red.respuestas.usuario_sucursales = async () => {
    await esperar(1500)
    return ok([{ id: 1, usuario_id: 'ana', sucursal_id: 2, es_default: true, sucursal: { id: 2, nombre: 'Norte' } }])
  }
  window.history.pushState({}, '', '/pedidos')
  const { queryClient } = await import('./lib/queryClient')
  const { default: App } = await import('./App')
  render(<QueryClientProvider client={queryClient}><App /></QueryClientProvider>)

  // Hasta que pasen 4 segundos seguidos sin pedidos nuevos, ya con la sucursal puesta.
  let quietos = 0
  for (let i = 0; i < 60 && quietos < 4; i++) {
    const antes = red.pedidos.length
    await act(async () => { await esperar(1000) })
    quietos = red.pedidos.length === antes && red.pedidos.some(p => p.sucursal === '2') ? quietos + 1 : 0
  }

  const listas = red.pedidos.filter(p => !p.recurso.startsWith('auth/') && !PARA_SABER_LA_SUCURSAL.includes(p.recurso))
  expect(listas.filter(p => p.sucursal === '2').length).toBeGreaterThan(5)
  expect(listas.filter(p => p.sucursal === null).map(p => p.recurso)).toEqual([])
  const consultas = listas.map(p => p.consulta)
  expect(consultas.filter((c, i) => consultas.indexOf(c) !== i)).toEqual([])
}, 120_000)
