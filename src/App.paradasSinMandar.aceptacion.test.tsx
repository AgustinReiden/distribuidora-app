/**
 * Pruebas de aceptación de la pantalla del chofer (paso 2): lo que falta mandar, con la app entera.
 *
 * Es la App de verdad, con sesión, sucursal y menú, y el servidor simulado. Lo pendiente no depende de estar mirando la
 * ruta: sale desde cualquier pantalla, y al cerrar sesión se avisa. Son el pedido: no se cambian para que pasen.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClientProvider } from '@tanstack/react-query'
import { dejarSesionEnElTelefono, instalarRed, limpiarRed, ok, perfilDe, ponerNavegador, type Red } from './test/redDeSupabase'
import { FOGON, ROSA, ServidorDelReparto } from './test/servidorDelReparto'

vi.mock('./components/vistas/VistaRendiciones', () => ({ default: () => <p>Pantalla de cobros</p> }))
vi.mock('./components/containers/ClientesContainer', () => ({ default: () => null }))
vi.mock('./components/containers/ComprasContainer', () => ({ default: () => null }))
vi.mock('./components/containers/VencimientosContainer', () => ({ default: () => null }))
vi.mock('./components/containers/DashboardContainer', () => ({ default: () => null }))
vi.mock('./components/containers/ProductosContainer', () => ({ default: () => null }))
vi.mock('./components/containers/ProveedoresContainer', () => ({ default: () => null }))
vi.mock('./components/containers/RevisionHorariosContainer', () => ({ default: () => null }))
vi.mock('./components/containers/UsuariosContainer', () => ({ default: () => null }))
vi.mock('./components/containers/ConfiguracionContainer', () => ({ default: () => null }))
vi.mock('./components/rutaActiva/MapaRutaGoogle', () => ({ default: () => <div>Mapa de la pantalla de hoy</div> }))
// La pantalla de Pedidos de quien reparte, sin el resto del container.
const pantallaDePedidos = async (): Promise<{ default: () => ReactElement }> => {
  const { default: VistaPedidos } = await import('./components/vistas/VistaPedidos')
  const nada = (): void => {}
  const props = {
    pedidos: [], totalCount: 0, paginaActual: 1, totalPaginas: 1, busqueda: '', filtros: {}, loading: false, exportando: false,
    isAdmin: false, isPreventista: false, isTransportista: true, isEncargado: false, userId: 'raul',
    onBusquedaChange: nada, onFiltrosChange: nada, onPageChange: nada, onNuevoPedido: nada, onOptimizarRuta: nada, onExportarPDF: nada,
    onExportarExcel: nada, onVerHistorial: nada, onEditarPedido: nada, onMarcarEnPreparacion: nada, onVolverAPendiente: nada,
    onMarcarEntregado: nada, onDesmarcarEntregado: nada, onRegistrarPago: nada, onEntregarSinCobrar: nada,
  } as unknown as Parameters<typeof VistaPedidos>[0]
  return { default: () => <VistaPedidos {...props} /> }
}

let red: Red
let s: ServidorDelReparto

beforeAll(async () => {
  instalarRed()
  await import('./App')
  limpiarRed()
}, 300_000)

beforeEach(async () => {
  vi.resetModules()
  // Se arma de nuevo en cada prueba: si no, la segunda recibe la pantalla de la primera, atada a la app que ya se cerró.
  vi.doMock('./components/containers/PedidosContainer', pantallaDePedidos)
  localStorage.clear()
  sessionStorage.clear()
  for (const b of await indexedDB.databases()) if (b.name) indexedDB.deleteDatabase(b.name)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] })
  vi.setSystemTime(new Date('2027-01-04T10:42:00-03:00'))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  red = instalarRed()
  ponerNavegador(true)
  const perfil = perfilDe('raul', { rol: 'transportista' })
  red.perfiles.raul = perfil
  dejarSesionEnElTelefono('raul', 86_400, perfil)
  red.respuestas.usuario_sucursales = () => ok([{ id: 1, usuario_id: 'raul', sucursal_id: 1, es_default: true, sucursal: { id: 1, nombre: 'Centro' } }])
  s = new ServidorDelReparto()
  s.chofer = 'raul'
  s.encendidos.add('raul')
  s.pedidos = structuredClone([ROSA, FOGON])
  for (const fn of ['mi_reparto', 'terminar_parada', 'reparto_contacto']) {
    red.respuestas[fn] = async () => {
      const { consulta, sucursal } = red.pedidos[red.pedidos.length - 1]
      const cuerpo = consulta.indexOf('{')
      const { data, error } = await s.atender(fn, cuerpo < 0 ? {} : JSON.parse(consulta.slice(cuerpo)) as Record<string, unknown>, sucursal)
      return error ? { status: 400, body: error } : ok(data)
    }
  }
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  limpiarRed()
})

async function pasar(segundos: number): Promise<void> {
  for (let i = 0; i < segundos * 2; i++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
      await new Promise(resolve => { globalThis.setImmediate(resolve) })
    })
  }
}
async function abrirLaApp(ruta: string): Promise<void> {
  window.history.pushState({}, '', ruta)
  const { queryClient } = await import('./lib/queryClient')
  const { default: App } = await import('./App')
  await import('./components/containers/PedidosContainer')
  await import('./components/vistas/VistaRendiciones')
  render(<QueryClientProvider client={queryClient}><App /></QueryClientProvider>)
}
async function tocar(nombre: string | RegExp): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: nombre }))
  await pasar(1)
}
/** Sale a repartir, se queda sin señal y termina la primera parada. */
async function terminarUnaSinSenal(): Promise<void> {
  await abrirLaApp('/pedidos')
  await pasar(5)
  await tocar('Preparar salida')
  await tocar('Ir a la primera parada')
  red.senal = false
  await act(async () => { ponerNavegador(false) })
  await pasar(1)
  await tocar(/anoto en la hoja/)
  await tocar('Terminar parada')
  await pasar(1)
  expect(s.terminadas).toHaveLength(0)
}

describe('6 · Sin señal, con la app entera', () => {
  it('6.20 lo que quedó sin mandar sale solo aunque abra la app en otra pantalla', async () => {
    await terminarUnaSinSenal()
    cleanup()
    vi.resetModules()
    red.senal = true
    await act(async () => { ponerNavegador(true) })
    await abrirLaApp('/rendiciones')
    await pasar(15)
    expect(screen.queryByText('Pantalla de cobros')).not.toBeNull()
    expect(s.terminadas).toHaveLength(1)
  })

  it('6.21 al cerrar sesión con una parada sin mandar, avisa que queda guardada y que sale cuando vuelva a entrar', async () => {
    await terminarUnaSinSenal()
    fireEvent.click(screen.getByRole('button', { name: /menu de usuario/i }))
    fireEvent.click(screen.getByRole('button', { name: /cerrar sesi[oó]n/i }))
    await pasar(2)
    expect(document.body.textContent).toMatch(/1 parada[^.]*sin (mandar|enviar)/)
    expect(document.body.textContent).toMatch(/cuando vuelvas a entrar/)
  })
})
