/**
 * El buscador de «Cambiar cliente» (auditoría 01-4 y 11-4), tipeando en la pantalla.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { CLIENTES_BUSCADOR, TABLA_BUSCADOR_CLIENTES, muchosClientes } from '../../test/clientesBuscador.fixtures'
import type { ClienteDB, PedidoDB } from '../../types'

vi.mock('../../hooks/usePromocionPedido', () => ({
  usePromocionPedido: (items: unknown[]) => ({
    itemsFinales: items,
    isLoading: false,
    promoResolucion: { bonificaciones: [], productosConPromo: new Set<string>() },
    pricingMap: undefined,
    combos: [],
    entradasDatosPrecio: [],
    reintentarDatosPrecio: () => {},
  }),
}))
vi.mock('../../hooks/queries/useCombosQuery', () => ({ useFotosCombosPedidoQuery: () => ({ data: [] }) }))
vi.mock('../../hooks/queries/usePromocionesQuery', () => ({ usePromoMapQuery: () => ({ data: new Map(), isLoading: false }) }))

import ModalCambiarCliente from './ModalCambiarCliente'

const ACTUAL = { id: '99', nombre_fantasia: 'Kiosco Actual', direccion: 'Ruta 9', telefono: '381 444-5566' } as unknown as ClienteDB
const pedido = { id: 123, cliente_id: '99', total: 0, tipo_factura: 'ZZ', items: [] } as unknown as PedidoDB

function montar(clientes: ClienteDB[] = [ACTUAL, ...CLIENTES_BUSCADOR]) {
  const user = userEvent.setup()
  render(
    <ModalCambiarCliente pedido={pedido} productos={[]} clientes={clientes}
      guardando={false} onConfirmar={vi.fn()} onClose={vi.fn()} />,
  )
  return user
}

const campo = () => screen.getByPlaceholderText(/buscar por nombre/i)
const listados = () => {
  const l = screen.queryByRole('listbox', { name: 'Resultados de clientes' })
  return l ? within(l).getAllByRole('option').map(o => o.querySelector('p')?.textContent) : []
}

describe('cambiar cliente › buscador (01-4 y 11-4)', () => {
  // El actual comparte teléfono y «Kiosco» con uno de la tabla: nunca se ofrece.
  it.each(TABLA_BUSCADOR_CLIENTES)('«%s»', async (consulta, esperado) => {
    const user = montar()
    await user.type(campo(), consulta)
    expect(listados()).toEqual([esperado])
  })

  it('con más de 8 muestra 8 y dice cuántos quedaron afuera', async () => {
    const user = montar([ACTUAL, ...muchosClientes(10)])
    await user.type(campo(), 'almacen')
    expect(listados()).toHaveLength(8)
    expect(screen.getByText('Hay 2 más, seguí escribiendo')).toBeInTheDocument()
  })

  it('sin coincidencias lo dice; con la lista vacía, no', async () => {
    const user = montar()
    await user.type(campo(), 'cardon')
    expect(screen.getByText('No hay clientes con «cardon»')).toBeInTheDocument()
  })

  it('con la lista de clientes vacía no dice que no existe', async () => {
    const user = montar([])
    await user.type(campo(), 'cardon')
    expect(screen.queryByText(/No hay clientes/)).not.toBeInTheDocument()
  })

  it.each(['kiosco actual', 'ruta 9'])('«%s» es el que ya tiene el pedido: lo dice, no dice que no existe', async (consulta) => {
    const user = montar()
    await user.type(campo(), consulta)
    expect(screen.getByText('Es el cliente que ya tiene el pedido')).toBeInTheDocument()
    expect(screen.queryByText(/No hay clientes/)).not.toBeInTheDocument()
    expect(listados()).toEqual([])
  })

  it('si además coincide con otros, se listan y no hace falta el aviso', async () => {
    const user = montar()
    await user.type(campo(), 'kiosco')
    expect(listados()).toEqual(['Kiosco El Sol'])
    expect(screen.queryByText('Es el cliente que ya tiene el pedido')).not.toBeInTheDocument()
  })

  it('elegir, quitar y volver a buscar: el campo vuelve vacío', async () => {
    const user = montar()
    await user.type(campo(), 'canon')
    await user.click(screen.getByRole('option', { name: /El Cañón/ }))
    await user.click(screen.getByRole('button', { name: 'Quitar cliente seleccionado' }))
    expect(campo()).toHaveValue('')
    expect(listados()).toEqual([])
  })
})
