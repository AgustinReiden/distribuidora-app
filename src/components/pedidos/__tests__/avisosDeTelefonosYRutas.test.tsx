/** Dónde lleva cada aviso de la campanita, y lo que se lee en Pedidos y en el panel del bot. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'

const estado = vi.hoisted(() => ({ notificaciones: [] as unknown[], marcarLeida: vi.fn(), switchSucursal: vi.fn() }))
vi.mock('../../../hooks/queries/useNotificacionesQuery', () => ({
  useNotificacionesQuery: () => ({ data: estado.notificaciones, isLoading: false, isError: false, refetch: vi.fn() }),
  useMarcarNotificacionLeidaMutation: () => ({ mutate: estado.marcarLeida }),
  useMarcarTodasNotificacionesLeidasMutation: () => ({ mutate: vi.fn() }),
}))
vi.mock('../../../contexts/SucursalContext', () => ({
  useSucursal: () => ({ currentSucursalId: 1, sucursales: [{ id: 1, nombre: 'Tucumán' }, { id: 2, nombre: 'Taco Pozo' }], hasMultipleSucursales: true, switchSucursal: estado.switchSucursal }),
}))
import DbNotificationBell from '../../../components/layout/DbNotificationBell'
import { resumenAvisosPedidos } from '../../../utils/resumenAvisosPedidos'
import { textoTelefono, textoPedido, textoProducto, NOTA_TELEFONOS } from '../../../utils/telefonosSinEnviar'
import { SECCIONES_DIGEST } from '../../../utils/digestSecciones'

function Donde() { const { pathname, search } = useLocation(); return <output aria-label="dirección">{pathname + search}</output> }
async function tocar(parcial: Record<string, unknown>) {
  estado.notificaciones = [{ id: 10, usuario_id: 'u', sucursal_id: 1, mensaje: 'x', entidad_tipo: null, entidad_id: null, payload: {}, leida: false, created_at: '2026-12-29T09:30:00Z', leida_at: null, ...parcial }]
  render(<MemoryRouter initialEntries={['/hoy']}><DbNotificationBell /><Donde /></MemoryRouter>)
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Notificaciones' }))
  const boton = screen.getByRole('button', { name: new RegExp(String(parcial.titulo)) })
  const texto = boton.textContent
  await user.click(boton)
  return texto
}
const RUTA = { tipo: 'ruta_abierta', titulo: 'La ruta de Raúl del 28/12 quedó abierta', entidad_tipo: 'recorrido', entidad_id: 77 }
beforeEach(() => { estado.marcarLeida.mockReset(); estado.switchSucursal.mockReset().mockResolvedValue('ok') })

describe('campanita', () => {
  it('C1 · tocar el aviso de la ruta abierta lleva a Recorridos', async () => {
    await tocar(RUTA)
    await waitFor(() => expect(screen.getByRole('status', { name: 'dirección' })).toHaveTextContent('/recorridos'))
  })
  it('C2 · tocar el aviso de un teléfono lleva a Pedidos', async () => {
    await tocar({ tipo: 'telefono_sin_enviar', titulo: 'Juan tiene 1 pedido sin cargar en su teléfono' })
    await waitFor(() => expect(screen.getByRole('status', { name: 'dirección' })).toHaveTextContent('/pedidos'))
  })
  it('C3 · cada aviso dice de qué sucursal es, y si es de otra se cambia a ésa', async () => {
    expect(await tocar({ ...RUTA, sucursal_id: 2 })).toContain('Taco Pozo')
    await waitFor(() => expect(estado.switchSucursal).toHaveBeenCalledWith(2))
  })
})

describe('Pedidos y panel del bot', () => {
  it('C4 · la línea de avisos de Pedidos cuenta los teléfonos', () => {
    const con = (telefonos: number) => resumenAvisosPedidos({ trabados: 0, noEntregados: 0, telefonos })?.partes
    expect(con(1)).toEqual(['1 teléfono con pedidos sin cargar'])
    expect(con(2)).toEqual(['2 teléfonos con pedidos sin cargar'])
  })
  it('C5 · al abrirla dice de quién, cada pedido con su cliente, importe, motivo y productos, y que sin señal no puede avisar', () => {
    const luna = { cliente: 'Kiosco Luna', total: 12000, creado: '2026-12-29T13:15:00Z', rechazado: false, motivo: null, productos: [{ nombre: 'Yerba', cantidad: 10, regalo: false }, { nombre: 'Azúcar', cantidad: 1, regalo: true }] }
    const sol = { cliente: 'Kiosco Sol', total: 8000, creado: '2026-12-29T15:15:00Z', rechazado: true, motivo: 'El cliente está inactivo.', productos: [] }
    const f = { nombre: 'Juan', sin_mandar: 1, rechazados: 1, pedidos: [luna, sol], informado_at: '2026-12-29T17:20:00Z' }
    const plano = (t: string) => t.replace(/\s/g, ' ')
    expect(textoTelefono(f, new Date('2026-12-29T17:30:00Z'))).toBe('Juan: 1 rechazado y 1 esperando. El teléfono avisó hace 10 minutos.')
    expect(plano(textoPedido(luna))).toBe('Kiosco Luna · $ 12.000 · 29/12 a las 10:15 · Esperando para mandarse')
    expect(plano(textoPedido(sol))).toBe('Kiosco Sol · $ 8.000 · 29/12 a las 12:15 · Rechazado: El cliente está inactivo.')
    expect(plano(textoPedido({ ...luna, total: null }))).toBe('Kiosco Luna · sin importe · 29/12 a las 10:15 · Esperando para mandarse')
    expect(luna.productos.map(textoProducto)).toEqual(['10 × Yerba', '1 × Azúcar (regalo)'])
    expect(NOTA_TELEFONOS).toBe('Un teléfono sin señal no puede avisar: aparece acá cuando vuelve a conectarse.')
  })
  it('C6 · en el panel del bot se pueden prender y apagar las dos secciones nuevas', () => {
    const s = Object.fromEntries(SECCIONES_DIGEST.map(x => [x.key, [x.label, x.detalle, ...x.roles]]))
    expect(s).toMatchObject({
      rutas_abiertas: ['Rutas que quedaron abiertas', 'De días anteriores, con boletas sin marcar', 'admin'],
      transferencias: ['Transferencias sin verificar', 'Cuántas son, cuánta plata y la más vieja', 'admin'],
    })
  })
})
