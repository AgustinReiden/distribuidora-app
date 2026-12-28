/**
 * Cada ruta del aviso se pliega: con muchas boletas arranca cerrada, y lo que la persona abrió o
 * plegó no cambia solo. Cada renglón dice además cuánto es la boleta y qué falta cobrar. Se monta
 * como en Recorridos, con las ventanas afuera.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PedidoDB } from '../../../types'
import type { RutaAbierta } from '../../../utils/rutaAbierta'

const { enPantalla, releer } = vi.hoisted(() => ({
  enPantalla: { rutas: [] as unknown[] },
  releer: vi.fn(),
}))

vi.mock('../../../hooks/queries/useRutasAbiertasQuery', () => ({
  useRutasAbiertasQuery: () => ({ data: enPantalla.rutas }),
  useReleerRutasAbiertas: () => releer,
}))
vi.mock('../../../hooks/useResetOnSucursalChange', () => ({ useResetOnSucursalChange: () => undefined }))
vi.mock('../../../contexts/NotificationContext', () => ({ useNotification: () => ({ warning: vi.fn(), error: vi.fn() }) }))
vi.mock('../../pedidos/EntregaDeBoleta', () => ({ default: () => null }))
vi.mock('../../pedidos/NoEntregaDeOficina', () => ({
  default: ({ onCerrar }: { onCerrar: () => void }) => <button type="button" onClick={onCerrar}>Cerrar la ventana</button>,
}))

import RutasAbiertasEnRecorridos from '../RutasAbiertasEnRecorridos'

const boleta = (id: number, extra: Partial<PedidoDB> = {}) => ({
  pedido: { id: String(id), total: 1000, monto_pagado: 0, estado_pago: 'pendiente', canal: 'app', ...extra } as unknown as PedidoDB,
  cliente: `Cliente ${id}`,
})
const boletas = (cuantas: number) => Array.from({ length: cuantas }, (_, i) => boleta(i + 1))
const ruta = (cuantas: number, id = '7'): RutaAbierta => ({ id, fecha: '2026-12-15', chofer: 'Chofer Uno', boletas: boletas(cuantas) })

const encabezado = () => screen.getByRole('button', { name: /La ruta de Chofer Uno del 15\/12 quedó abierta/ })
const renglonVisible = (id: number) => screen.queryByRole('button', { name: `No se entregó: Cliente ${id}` })

function montar(rutas: RutaAbierta[]) {
  enPantalla.rutas = rutas
  releer.mockImplementation(async () => enPantalla.rutas)
  const vista = () => <RutasAbiertasEnRecorridos enabled onCerrar={() => undefined} />
  const { rerender } = render(vista())
  /** La ruta se volvió a leer con otra cosa. */
  const llega = (nuevas: RutaAbierta[]) => { enPantalla.rutas = nuevas; rerender(vista()) }
  return { user: userEvent.setup(), llega }
}

beforeEach(() => vi.clearAllMocks())

describe('AvisoRutasAbiertas · plegado', () => {
  it.each([
    [1, '1 boleta sin marcar', 'true'],
    [5, '5 boletas sin marcar', 'true'],
    [6, '6 boletas sin marcar', 'false'],
    [27, '27 boletas sin marcar', 'false'],
  ])('con %i boletas dice «%s» y arranca abierta = %s', (cuantas, texto, abierta) => {
    montar([ruta(cuantas)])

    expect(encabezado()).toHaveTextContent(texto)
    expect(encabezado()).toHaveAttribute('aria-expanded', abierta)
    expect(encabezado()).toHaveClass('min-h-11')
    // El botón hereda el radio de su padre: el <h2> lo tiene que pasar.
    expect(encabezado().parentElement).toHaveClass('rounded-[inherit]')
    expect(renglonVisible(1) !== null).toBe(abierta === 'true')
  })

  it('el encabezado abre y pliega, dice qué controla y se queda con el foco', async () => {
    const { user } = montar([ruta(6)])

    await user.click(encabezado())
    expect(encabezado()).toHaveAttribute('aria-expanded', 'true')
    expect(encabezado()).toHaveFocus()
    const cuerpo = document.getElementById(encabezado().getAttribute('aria-controls') ?? '')
    expect(cuerpo).toContainElement(renglonVisible(6))

    await user.keyboard('{Enter}')
    expect(encabezado()).toHaveAttribute('aria-expanded', 'false')
    expect(renglonVisible(6)).not.toBeInTheDocument()
  })

  it('cada ruta se pliega sola', async () => {
    const { user } = montar([ruta(6), { ...ruta(2, '8'), chofer: 'Chofer Dos' }])
    const otra = screen.getByRole('button', { name: /La ruta de Chofer Dos/ })

    await user.click(encabezado())

    expect(encabezado()).toHaveAttribute('aria-expanded', 'true')
    expect(otra).toHaveAttribute('aria-expanded', 'true')
    await user.click(otra)
    expect(encabezado()).toHaveAttribute('aria-expanded', 'true')
    expect(otra).toHaveAttribute('aria-expanded', 'false')
  })

  it('la que abrió sigue abierta aunque queden 5 o menos', async () => {
    const { user, llega } = montar([ruta(6)])
    await user.click(encabezado())

    llega([ruta(5)])
    expect(encabezado()).toHaveAttribute('aria-expanded', 'true')
    llega([ruta(8)])
    expect(encabezado()).toHaveAttribute('aria-expanded', 'true')
  })

  it('la que plegó sigue plegada al releer, y la que arrancó plegada no se abre sola', async () => {
    const { user, llega } = montar([ruta(3), { ...ruta(6, '8'), chofer: 'Chofer Dos' }])
    await user.click(encabezado())

    llega([ruta(2), { ...ruta(4, '8'), chofer: 'Chofer Dos' }])

    expect(encabezado()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByRole('button', { name: /La ruta de Chofer Dos/ })).toHaveAttribute('aria-expanded', 'false')
  })

  it('abrir y cerrar una ventana no la pliega', async () => {
    const { user, llega } = montar([ruta(6)])
    await user.click(encabezado())

    await user.click(screen.getByRole('button', { name: 'No se entregó: Cliente 1' }))
    llega([ruta(5)])
    await user.click(await screen.findByRole('button', { name: 'Cerrar la ventana' }))

    expect(encabezado()).toHaveAttribute('aria-expanded', 'true')
    expect(renglonVisible(1)).toBeInTheDocument()
  })

  it('si no queda ninguna y vuelve a aparecer, se acuerda de cómo la dejó', async () => {
    const { user, llega } = montar([ruta(6)])
    await user.click(encabezado())

    llega([])
    llega([ruta(6)])

    expect(encabezado()).toHaveAttribute('aria-expanded', 'true')
  })
})

describe('AvisoRutasAbiertas · la plata de cada boleta', () => {
  it.each<[string, Partial<PedidoDB>, string]>([
    ['sin pagar', {}, 'Pedido #9 · $ 1.000,00 · Debe $ 1.000,00'],
    ['pagada en parte', { estado_pago: 'parcial', monto_pagado: 250 }, 'Pedido #9 · $ 1.000,00 · Debe $ 750,00'],
    ['pagada', { estado_pago: 'pagado', monto_pagado: 1000 }, 'Pedido #9 · $ 1.000,00 · Pagada'],
    ['un vale blanco', { tipo_factura: 'VB' }, 'Pedido #9 · $ 1.000,00 · Consumo interno'],
    ['un canje', { canal: 'cambio', total: 0 }, 'Pedido #9 · Cambio/devolución'],
  ])('%s', (_caso, extra, esperado) => {
    montar([{ ...ruta(0), boletas: [boleta(9, extra)] }])

    const linea = screen.getByText(/^Pedido #9/)
    expect(linea.textContent?.replace(/\s/g, ' ')).toBe(esperado)
  })
})
