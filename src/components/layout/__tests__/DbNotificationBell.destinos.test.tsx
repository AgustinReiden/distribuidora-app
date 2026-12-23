/**
 * A dónde lleva cada aviso de la campanita y de qué sucursal es (auditoría
 * 2026-12, puntos 07-6, 08-6 y 13-6).
 *
 * Tocar «Producto sin precio» o «Pedido no entregado» sólo cerraba la campanita:
 * no llevaba a ningún lado. Y con dos sucursales, no decía de cuál era.
 */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, useLocation } from 'react-router-dom'
import type { NotificacionDB } from '../../../hooks/queries/useNotificacionesQuery'

const estado = vi.hoisted(() => ({
  notificaciones: [] as unknown[],
  marcarLeida: vi.fn(),
  switchSucursal: vi.fn(),
  sucursales: [] as Array<{ id: number; nombre: string }>,
}))

vi.mock('../../../hooks/queries/useNotificacionesQuery', () => ({
  useNotificacionesQuery: () => ({ data: estado.notificaciones, isLoading: false, isError: false, refetch: vi.fn() }),
  useMarcarNotificacionLeidaMutation: () => ({ mutate: estado.marcarLeida }),
  useMarcarTodasNotificacionesLeidasMutation: () => ({ mutate: vi.fn() }),
}))

vi.mock('../../../contexts/SucursalContext', () => ({
  useSucursal: () => ({
    currentSucursalId: 1,
    sucursales: estado.sucursales,
    hasMultipleSucursales: estado.sucursales.length > 1,
    switchSucursal: estado.switchSucursal,
  }),
}))

import DbNotificationBell from '../DbNotificationBell'

const CENTRO = { id: 1, nombre: 'Centro' }
const NORTE = { id: 2, nombre: 'Norte' }

function aviso(parcial: Partial<NotificacionDB>): NotificacionDB {
  return {
    id: 10, usuario_id: 'u-1', sucursal_id: 1, tipo: 'otro', titulo: 'Aviso', mensaje: 'Un mensaje.',
    entidad_tipo: null, entidad_id: null, payload: {}, leida: false,
    created_at: '2026-12-01T12:00:00Z', leida_at: null, ...parcial,
  }
}

const SIN_PRECIO = aviso({
  tipo: 'producto_sin_precio', titulo: 'Producto sin precio de venta',
  entidad_tipo: 'producto', entidad_id: 501, payload: { producto_id: 501, nombre: 'Galletitas X' },
})
// El de varios productos no apunta a ninguno (entidad_tipo NULL): se reconoce por el tipo.
const VARIOS_SIN_PRECIO = aviso({
  tipo: 'producto_sin_precio', titulo: 'Productos sin precio de venta',
  payload: { cantidad: 3, primeros_ids: [501, 502, 503], primeros_nombres: ['A', 'B', 'C'] },
})
const NO_ENTREGADO = aviso({
  tipo: 'pedido_no_entregado', titulo: 'Pedido no entregado', entidad_tipo: 'pedido', entidad_id: 4001,
})

function Donde() {
  const { pathname, search } = useLocation()
  return <output aria-label="dirección">{pathname + search}</output>
}
const donde = () => screen.getByRole('status', { name: 'dirección' }).textContent

async function abrirCon(...avisos: NotificacionDB[]) {
  estado.notificaciones = avisos
  render(
    <MemoryRouter initialEntries={['/hoy']}>
      <DbNotificationBell />
      <Link to="/pedidos">Otra pantalla</Link>
      <Link to="/hoy?dia=ayer">La misma pantalla</Link>
      <Donde />
    </MemoryRouter>,
  )
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Notificaciones' }))
  return user
}

beforeEach(() => {
  estado.marcarLeida.mockReset()
  estado.switchSucursal.mockReset().mockResolvedValue('ok')
  estado.sucursales = [CENTRO]
})

describe('DbNotificationBell: a dónde lleva cada aviso', () => {
  it.each([
    ['Producto sin precio', SIN_PRECIO, '/productos?filtro=sin-precio'],
    ['varios productos sin precio', VARIOS_SIN_PRECIO, '/productos?filtro=sin-precio'],
    ['Pedido no entregado', NO_ENTREGADO, '/pedidos?pedido=4001'],
  ])('«%s» abre su pantalla y queda leído', async (_nombre, n, ruta) => {
    const user = await abrirCon(n)
    await user.click(screen.getByRole('button', { name: new RegExp(n.titulo) }))

    await waitFor(() => expect(donde()).toBe(ruta))
    expect(estado.marcarLeida).toHaveBeenCalledWith(n.id)
    expect(estado.switchSucursal).not.toHaveBeenCalled()
  })

  it.each([
    ['un envío entre sucursales', aviso({ titulo: 'Envío pendiente', entidad_tipo: 'movimiento_sucursal', entidad_id: 7 }), '/transferencias'],
    ['un alta de cliente duplicada', aviso({ titulo: 'Cliente duplicado', entidad_tipo: 'cliente', entidad_id: 8 }), '/clientes'],
    ['uno sin pantalla propia', aviso({ titulo: 'Aviso general' }), '/hoy'],
  ])('%s sigue llevando a donde llevaba', async (_nombre, n, ruta) => {
    const user = await abrirCon(n)
    await user.click(screen.getByRole('button', { name: new RegExp(n.titulo) }))
    await waitFor(() => expect(donde()).toBe(ruta))
  })
})

describe('DbNotificationBell: de qué sucursal es', () => {
  it('con más de una sucursal, cada aviso dice la suya', async () => {
    estado.sucursales = [CENTRO, NORTE]
    await abrirCon({ ...SIN_PRECIO, id: 1, sucursal_id: 1 }, { ...NO_ENTREGADO, id: 2, sucursal_id: 2 })

    const producto = screen.getByRole('button', { name: /Producto sin precio/ })
    const pedido = screen.getByRole('button', { name: /Pedido no entregado/ })
    expect(producto).toHaveTextContent('Centro')
    expect(producto).not.toHaveTextContent('Norte')
    expect(pedido).toHaveTextContent('Norte')
    expect(pedido).not.toHaveTextContent('Centro')
  })

  it('con una sola sucursal no la nombra', async () => {
    await abrirCon(SIN_PRECIO)
    expect(screen.getByRole('button', { name: /Producto sin precio/ })).not.toHaveTextContent('Centro')
  })

  // Sin esto, el aviso de Norte abriría los productos o el pedido de Centro.
  it('tocar el de otra sucursal pasa a esa sucursal y después abre su pantalla', async () => {
    estado.sucursales = [CENTRO, NORTE]
    const user = await abrirCon({ ...NO_ENTREGADO, sucursal_id: 2 })
    await user.click(screen.getByRole('button', { name: /Pedido no entregado/ }))

    await waitFor(() => expect(donde()).toBe('/pedidos?pedido=4001'))
    expect(estado.switchSucursal).toHaveBeenCalledWith(2)
  })

  it('si no se pudo pasar a esa sucursal, no abre la pantalla de la otra', async () => {
    estado.sucursales = [CENTRO, NORTE]
    estado.switchSucursal.mockResolvedValue('fallo')
    const user = await abrirCon({ ...NO_ENTREGADO, sucursal_id: 2 })
    await user.click(screen.getByRole('button', { name: /Pedido no entregado/ }))

    await waitFor(() => expect(estado.switchSucursal).toHaveBeenCalledWith(2))
    expect(donde()).toBe('/hoy')
  })
})

// El cambio recarga todo y puede tardar: si mientras tanto la persona siguió con otra cosa
// (un pedido a medio cargar), abrirle la pantalla del aviso la sacaba de ahí.
describe('DbNotificationBell: mientras cambia de sucursal', () => {
  async function tocarElDeNorte() {
    let terminar: (r: string) => void = () => undefined
    estado.sucursales = [CENTRO, NORTE]
    estado.switchSucursal.mockReturnValue(new Promise(resolve => { terminar = resolve }))
    const user = await abrirCon({ ...NO_ENTREGADO, sucursal_id: 2 })
    await user.click(screen.getByRole('button', { name: /Pedido no entregado/ }))
    expect(await screen.findByText(/Cambiando de sucursal/)).toBeInTheDocument()
    return { user, terminar: () => act(async () => { terminar('ok') }) }
  }

  it('si espera con el panel abierto, abre la pantalla al terminar', async () => {
    const { terminar } = await tocarElDeNorte()
    expect(donde()).toBe('/hoy')
    await terminar()
    await waitFor(() => expect(donde()).toBe('/pedidos?pedido=4001'))
  })

  it('si cerró el panel, no la mueve de donde está', async () => {
    const { user, terminar } = await tocarElDeNorte()
    await user.click(screen.getByRole('button', { name: 'Notificaciones' }))
    await terminar()
    expect(donde()).toBe('/hoy')
  })

  it('si lo cerró y lo volvió a abrir, tampoco', async () => {
    const { user, terminar } = await tocarElDeNorte()
    await user.click(screen.getByRole('button', { name: 'Notificaciones' }))
    await user.click(screen.getByRole('button', { name: 'Notificaciones' }))
    await terminar()
    expect(donde()).toBe('/hoy')
  })

  it('si cambió de pantalla, se queda en la que abrió', async () => {
    const { user, terminar } = await tocarElDeNorte()
    await user.click(screen.getByRole('link', { name: 'Otra pantalla' }))
    await terminar()
    expect(donde()).toBe('/pedidos')
  })

  // Al cambiar de sucursal una pantalla puede reescribir sus filtros en la dirección (Productos
  // sale de Condiciones): no es la persona yéndose.
  it('si la misma pantalla sólo reescribió sus filtros, abre igual la del aviso', async () => {
    const { user, terminar } = await tocarElDeNorte()
    await user.click(screen.getByRole('link', { name: 'La misma pantalla' }))
    await terminar()
    await waitFor(() => expect(donde()).toBe('/pedidos?pedido=4001'))
  })
})
