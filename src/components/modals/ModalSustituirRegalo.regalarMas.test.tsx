/**
 * Regalar más (o menos) que lo que da la promo, sin cambiar el producto. Pedido del dueño del
 * 30/12: la promo le da 5 botellas al cliente y el gerente quiere darle 10. El server ya lo
 * aceptaba del admin (`sustituir_regalo_pedido` con el mismo producto); la pantalla pedía un
 * producto distinto. Quien no es admin sigue sin poder dar más (decisión del dueño del 16/11).
 *
 * Fracción: 5 botellas de Cola 3L, fardo de 6; la barra de la promo está en 4.
 */
import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const PRODUCTOS = [
  { id: '1', nombre: 'Cola 3L', precio: 600, stock: 100, categoria_id: 'gaseosa', subcategoria_id: null, unidades_por_bulto: 6 },
  { id: '2', nombre: 'Naranja 3L', precio: 600, stock: 100, categoria_id: 'gaseosa', subcategoria_id: null, unidades_por_bulto: 6 },
  { id: '3', nombre: 'Papas', precio: 100, stock: 100, categoria_id: 'snack', subcategoria_id: null, unidades_por_bulto: 1 },
]

// Lo que cambia por prueba: el catálogo y la barra (`undefined`: todavía no se leyó).
const datos = vi.hoisted(() => ({
  catalogo: [] as Array<Record<string, unknown>>,
  barra: undefined as Record<string, unknown> | undefined,
}))
const sustituir = vi.fn()
const avisar = vi.fn()

vi.mock('../../hooks/queries', () => ({
  useProductosQuery: () => ({ data: datos.catalogo }),
  usePromoAcumuladorQuery: (_promo: unknown, producto: unknown) => ({
    data: String(producto) === '1' ? datos.barra : null,
  }),
}))
vi.mock('../../hooks/queries/useSustituirRegaloMutation', () => ({
  useSustituirRegaloMutation: () => ({ mutateAsync: sustituir, isPending: false }),
  useDividirRegaloMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCorteRegaloQuery: () => ({ data: 5 }),
  useRegaloReferenciaQuery: () => ({ data: null }),
}))
vi.mock('../../contexts/NotificationContext', () => ({
  useNotification: () => ({ success: avisar, error: vi.fn() }),
}))

import ModalSustituirRegalo from './ModalSustituirRegalo'
import type { ProductoDB } from '../../types'

const renderModal = (esAdmin: boolean, extra: Record<string, unknown> = {}) => render(
  <ModalSustituirRegalo
    pedidoItemId="77"
    productoOriginal={PRODUCTOS[0] as unknown as ProductoDB}
    cantidadOriginal={5}
    regaloMueveStock={false}
    promocionId="9"
    unidadesPorBloque={6}
    factorOriginal={6}
    ajusteProductoIdOriginal="1"
    puedeCambiarDeProducto={esAdmin}
    regaloPromo={PRODUCTOS[0] as unknown as ProductoDB}
    factorRegaloPromo={6}
    onClose={vi.fn()}
    {...extra}
  />,
)

const producto = () => screen.getByRole('combobox', { name: 'Producto 1' }) as HTMLInputElement
const cantidad = () => screen.getByLabelText('Cantidad 1') as HTMLInputElement
const poner = (n: number) => fireEvent.change(cantidad(), { target: { value: String(n) } })
const motivo = () => fireEvent.change(screen.getByPlaceholderText(/^Ej:/), { target: { value: 'cliente nuevo, 6+1' } })
const elegir = (nombre: string) => {
  fireEvent.focus(producto())
  const opcion = screen.getAllByRole('option').find(o => (o.textContent ?? '').startsWith(`${nombre} ·`))
  if (!opcion) throw new Error(`no hay opción para ${nombre}`)
  fireEvent.click(opcion)
}

describe('ModalSustituirRegalo — regalar más con el mismo producto', () => {
  beforeEach(() => {
    datos.catalogo = PRODUCTOS
    datos.barra = { producto_regalo_id: '1', ajuste_producto_id: '1', usos_pendientes: 4 }
    sustituir.mockReset().mockResolvedValue({ sustitucionId: '1', modo: 'B' })
    avisar.mockReset()
  })

  it('el admin arranca con el regalo de hoy puesto y sólo cambia la cantidad', async () => {
    renderModal(true)
    expect(producto().value).toBe('Cola 3L')
    expect(cantidad().value).toBe('5')
    motivo()
    // Sin cambiar nada no hay nada que guardar.
    expect(screen.getByRole('button', { name: /^(Cambiar regalo|Guardar cantidad)$/ })).toBeDisabled()

    poner(10)
    const guardar = screen.getByRole('button', { name: 'Guardar cantidad' })
    expect(guardar).toBeEnabled()
    fireEvent.click(guardar)
    await waitFor(() => expect(sustituir).toHaveBeenCalledTimes(1))
    expect(sustituir.mock.calls[0][0]).toMatchObject({
      pedidoItemId: '77', productoNuevoId: '1', cantidadNueva: 10, motivo: 'cliente nuevo, 6+1',
      ajusteProductoIdNuevo: null,
    })
    await waitFor(() => expect(avisar).toHaveBeenCalledWith('Ahora se regalan 10 de Cola 3L'))
  })

  it('dice cuánto da la promo y cuánto va de más, y qué pasa con el stock', () => {
    renderModal(true)
    expect(screen.queryByText(/de más/)).not.toBeInTheDocument()
    // Botellas, no fardos.
    expect(screen.getByText(/^Cantidad:/)).toHaveTextContent('Cantidad: 5 unidades sueltas (el fardo trae 6)')
    poner(10)
    expect(screen.getByText('Por la promo van 5. Vas a regalar 10: 5 de más (unidades sueltas, no fardos).')).toBeInTheDocument()
    // La barra va de 4 a 9: cierra un fardo y quedan 3.
    expect(screen.getByText(/pasa de/)).toHaveTextContent('El regalo de Cola 3L pasa de 5 a 10.')
    expect(screen.getByText(/Se descuenta/)).toHaveTextContent('Se descuenta 1 fardo de Cola 3L del stock ahora.')
    poner(20)
    // De 4 a 19: tres fardos.
    expect(screen.getByText(/Se descuentan/)).toHaveTextContent('Se descuentan 3 fardos de Cola 3L del stock ahora.')
  })

  it('regalar menos también entra, y no habla de más', () => {
    renderModal(true)
    motivo()
    poner(3)
    expect(screen.queryByText(/de más/)).not.toBeInTheDocument()
    expect(screen.getByText(/stock no cambia/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Guardar cantidad' })).toBeEnabled()
  })

  it('con otro sabor del mismo empaque conserva la cantidad ya puesta', () => {
    renderModal(true)
    motivo()
    poner(10)
    elegir('Naranja 3L')
    expect(cantidad().value).toBe('10')
    expect(screen.getByText('Por la promo van 5. Vas a regalar 10: 5 de más (unidades sueltas, no fardos).')).toBeInTheDocument()
    expect(screen.getByText(/Se descontar/)).toHaveTextContent('Se descontara 1 fardo de Naranja 3L')
    expect(screen.getByRole('button', { name: 'Cambiar regalo' })).toBeEnabled()
  })

  it('con otro empaque la cantidad se vuelve a sugerir por valor', () => {
    renderModal(true)
    poner(10)
    elegir('Papas')
    // 5 botellas de $100 = $500 → 5 paquetes de $100.
    expect(cantidad().value).toBe('5')
  })

  it('en una promo que mueve stock no deja pasarse del stock, contando lo que ya tenía', () => {
    renderModal(true, {
      regaloMueveStock: true, unidadesPorBloque: null, factorOriginal: 1, factorRegaloPromo: 1, ajusteProductoIdOriginal: null,
    })
    motivo()
    expect(screen.getByText(/^Cantidad:/)).toHaveTextContent(/^Cantidad: 5$/)
    poner(105)
    expect(screen.getByText(/pasa de/)).toHaveTextContent('El regalo de Cola 3L pasa de 5 a 105.')
    expect(screen.getByText(/Se descuentan/)).toHaveTextContent('Se descuentan 100 de Cola 3L del stock ahora.')
    expect(screen.getByRole('button', { name: 'Guardar cantidad' })).toBeEnabled()
    poner(106)
    expect(screen.getByRole('button', { name: 'Guardar cantidad' })).toBeDisabled()
    expect(screen.getByText(/No hay stock suficiente/)).toBeInTheDocument()
  })

  it('el encargado sigue igual: arranca sin producto y no puede elegir el mismo', () => {
    renderModal(false)
    expect(producto().value).toBe('')
    fireEvent.focus(producto())
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['Naranja 3L · stock 100'])
  })

  it('si el regalo está desactivado, el admin tiene que elegir otro, como antes', () => {
    // La línea del pedido no trae `activo`: lo dice el catálogo.
    datos.catalogo = [{ ...PRODUCTOS[0], activo: false }, ...PRODUCTOS.slice(1)]
    renderModal(true)
    expect(producto().value).toBe('')
    fireEvent.focus(producto())
    expect(screen.getAllByRole('option').map(o => o.textContent)).toEqual(['Naranja 3L · stock 100', 'Papas · stock 100'])
  })

  it('arrepentirse de repartir vuelve al regalo entero', () => {
    renderModal(true)
    motivo()
    fireEvent.click(screen.getByRole('button', { name: 'Repartir en otro sabor' }))
    poner(3)
    fireEvent.click(screen.getByRole('button', { name: 'Quitar fila 2' }))
    expect(cantidad().value).toBe('5')
    expect(screen.getByRole('button', { name: 'Guardar cantidad' })).toBeDisabled()
  })

  it('un regalo que ya se aumentó no ofrece repartirlo, que el server rechaza, y dice qué hacer', () => {
    renderModal(true, { cantidadOriginal: 10 })
    expect(screen.queryByRole('button', { name: 'Repartir en otro sabor' })).not.toBeInTheDocument()
    expect(screen.getByText(/primero volvelo a lo que da la promo/)).toBeInTheDocument()
  })

  it('nombra el producto del que sale el fardo, y sin la barra leída no inventa un número', () => {
    datos.barra = { producto_regalo_id: '1', ajuste_producto_id: '3', usos_pendientes: 4 }
    const { unmount } = renderModal(true)
    poner(10)
    expect(screen.getByText(/Se descuenta/)).toHaveTextContent('Se descuenta 1 fardo de Papas del stock ahora.')
    unmount()
    datos.barra = undefined
    renderModal(true)
    poner(10)
    expect(screen.queryByText(/Se descuenta/)).not.toBeInTheDocument()
    expect(screen.getByText(/El stock se acomoda solo/)).toBeInTheDocument()
  })
})
