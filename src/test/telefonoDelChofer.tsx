/**
 * El teléfono del chofer, para las pruebas: abre la app en su ruta (la pantalla de Pedidos de quien reparte),
 * toca botones, corta y devuelve la señal, y se apaga y se vuelve a prender.
 *
 * Entra por `VistaPedidos` y no por la pantalla nueva: así cada prueba también dice que se llega a ella.
 */
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { vi } from 'vitest'
import type { ServidorDelReparto } from './servidorDelReparto'

export interface EstadoDelTelefono { servidor: ServidorDelReparto; usuario: string; sucursal: number }
export const telefono = (): EstadoDelTelefono => (globalThis as unknown as { __telefono: EstadoDelTelefono }).__telefono
export function ponerTelefono(estado: EstadoDelTelefono): void { (globalThis as unknown as { __telefono: EstadoDelTelefono }).__telefono = estado }

/** Lunes 4/1/2027, 10:42 en Argentina. */
export const LUNES = new Date('2027-01-04T10:42:00-03:00')

export async function prepararTelefono(servidor: ServidorDelReparto, cuando = LUNES): Promise<void> {
  vi.useFakeTimers({ toFake: ['Date', 'performance'] })
  vi.setSystemTime(cuando)
  localStorage.clear()
  sessionStorage.clear()
  for (const b of await indexedDB.databases()) if (b.name) await new Promise<void>(listo => {
    const p = indexedDB.deleteDatabase(b.name!)
    p.onsuccess = p.onerror = p.onblocked = () => listo()
  })
  ponerTelefono({ servidor, usuario: servidor.chofer, sucursal: servidor.sucursal })
  navegador(true)
}

function navegador(conSenal: boolean): void {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: conSenal })
}
/** Se queda sin señal. */
export async function cortarSenal(): Promise<void> {
  telefono().servidor.senal = false
  navegador(false)
  await act(async () => { window.dispatchEvent(new Event('offline')) })
}
export async function volverSenal(): Promise<void> {
  telefono().servidor.senal = true
  navegador(true)
  await act(async () => { window.dispatchEvent(new Event('online')) })
}
/** Hay rayitas pero no pasa nada: el teléfono cree que tiene señal. */
export function senalMala(): void { telefono().servidor.senal = false }

/** Abre la app en la ruta del día. */
export async function abrirRuta(): Promise<void> {
  const { default: VistaPedidos } = await import('../components/vistas/VistaPedidos')
  const nada = (): void => {}
  const { usuario } = telefono()
  const props = {
    pedidos: [], totalCount: 0, paginaActual: 1, totalPaginas: 1, busqueda: '', filtros: {}, loading: false, exportando: false,
    isAdmin: false, isPreventista: false, isTransportista: true, isEncargado: false, userId: usuario,
    onBusquedaChange: nada, onFiltrosChange: nada, onPageChange: nada, onNuevoPedido: nada, onOptimizarRuta: nada, onExportarPDF: nada,
    onExportarExcel: nada, onVerHistorial: nada, onEditarPedido: nada, onMarcarEnPreparacion: nada, onVolverAPendiente: nada,
    onMarcarEntregado: vi.fn(), onDesmarcarEntregado: nada, onRegistrarPago: vi.fn(), onEntregarSinCobrar: vi.fn(),
  } as unknown as Parameters<typeof VistaPedidos>[0]
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><VistaPedidos {...props} /></MemoryRouter>
    </QueryClientProvider>,
  )
}
/** Apaga y prende: queda sólo lo que el teléfono guardó. */
export async function apagarYPrender(): Promise<void> {
  cleanup()
  vi.resetModules()
  await abrirRuta()
}

const user = userEvent.setup()
/** Toca un botón, con la pausa de una persona entre toque y toque. */
export async function tocar(nombre: string | RegExp, dentro?: HTMLElement): Promise<void> {
  const b = await (dentro ? within(dentro) : screen).findByRole('button', { name: nombre })
  vi.advanceTimersByTime(700)
  await user.click(b)
}
export async function escribir(campo: string | RegExp, texto: string): Promise<void> {
  const c = await screen.findByLabelText(campo)
  await user.clear(c)
  await user.type(c, texto)
  await user.tab()
}
/** $ 54.000 o $ 54.000,00, con el espacio que sea. */
export const plata = (n: number): RegExp => new RegExp(`\\$\\s?${n.toLocaleString('es-AR').replace(/\./g, '\\.')}(,00)?(?![\\d.])`)
export const texto = (): string => document.body.textContent ?? ''
export const parada = (nombre: string): Promise<HTMLElement> => screen.findByRole('heading', { name: nombre })
/** Termina la que está en pantalla con el botón grande y la confirmación. */
export async function terminarEnEfectivo(): Promise<void> {
  await tocar(/me pagó/)
  await tocar('Terminar parada')
}
export async function terminarConHoja(): Promise<void> {
  await tocar(/anoto en la hoja/)
  await tocar('Terminar parada')
}
/** El renglón de un cliente en «Todas las paradas». */
export async function enLaLista(cliente: string): Promise<HTMLElement> {
  await screen.findByRole('heading', { name: 'Todas las paradas' })
  return screen.findByRole('button', { name: new RegExp(cliente) })
}
