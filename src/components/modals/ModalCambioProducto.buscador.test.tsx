/**
 * Los buscadores del cambio de producto (auditoría 01-4 y 11-4): los mismos datos y la misma comparación
 * que en el pedido. Tipeando en la pantalla, con datos inventados.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CLIENTES_BUSCADOR, TABLA_BUSCADOR_CLIENTES, muchosClientes } from '../../test/clientesBuscador.fixtures'
import ModalCambioProducto from './ModalCambioProducto'
import type { ClienteDB, ProductoDB } from '../../types'

const PRODUCTOS = [
  { id: 1, nombre: 'Azúcar Ledesma 1KG', codigo: '7790150', precio: 100, stock: 20, activo: true },
  { id: 2, nombre: 'Manaos Cola 3L', codigo: 'MC3000', precio: 100, stock: 8, activo: true },
  { id: 3, nombre: 'Jugo retirado', codigo: 'JR1', precio: 100, stock: 8, activo: false },
] as unknown as ProductoDB[]

function montar(clientes: ClienteDB[] = CLIENTES_BUSCADOR) {
  const user = userEvent.setup()
  render(<ModalCambioProducto clientes={clientes} productos={PRODUCTOS} onSave={vi.fn()} onClose={vi.fn()} />)
  const [devuelto, entregado] = screen.getAllByPlaceholderText('Buscar por nombre o código...')
  return { user, devuelto, entregado }
}

const campoCliente = () => screen.getByPlaceholderText(/buscar por nombre, /i)
const nombresDe = (lista: Array<{ nombre_fantasia?: string | null }>) =>
  lista.map(c => c.nombre_fantasia!).filter(n => screen.queryByRole('button', { name: new RegExp(n) }) !== null)
const productosListados = () =>
  PRODUCTOS.map(p => p.nombre).filter(n => screen.queryByRole('button', { name: new RegExp(n) }) !== null)

describe('cambio de producto › buscar cliente', () => {
  it.each(TABLA_BUSCADOR_CLIENTES)('«%s»', async (consulta, esperado) => {
    const { user } = montar()
    await user.type(campoCliente(), consulta)
    expect(nombresDe(CLIENTES_BUSCADOR)).toEqual([esperado])
  })

  it('el tope sigue en 8, y con una letra o sólo espacios no hay lista', async () => {
    const muchos = muchosClientes(11)
    const { user } = montar(muchos)
    await user.type(campoCliente(), 'a')
    expect(nombresDe(muchos)).toEqual([])
    await user.clear(campoCliente())
    await user.type(campoCliente(), '   ')
    expect(nombresDe(muchos)).toEqual([])
    await user.clear(campoCliente())
    await user.type(campoCliente(), 'almacen')
    expect(nombresDe(muchos)).toHaveLength(8)
  })
})

describe('cambio de producto › buscar producto', () => {
  it.each([
    ['azucar', 'Azúcar Ledesma 1KG'],
    ['cola manaos', 'Manaos Cola 3L'],
    ['mc3000', 'Manaos Cola 3L'],
  ])('«%s», en el que devuelve y en el que se entrega', async (consulta, nombre) => {
    const { user, devuelto, entregado } = montar()
    await user.type(devuelto, consulta)
    expect(productosListados()).toEqual([nombre])
    await user.click(screen.getByRole('button', { name: new RegExp(nombre) }))
    await user.clear(devuelto)
    await user.type(entregado, consulta)
    expect(screen.getAllByRole('button', { name: new RegExp(nombre) })).not.toHaveLength(0)
  })

  it('el desactivado se puede devolver y no se ofrece para entregar', async () => {
    const { user, devuelto, entregado } = montar()
    await user.type(entregado, 'jugo')
    expect(productosListados()).toEqual([])
    await user.type(devuelto, 'jugo')
    expect(productosListados()).toEqual(['Jugo retirado'])
  })
})
