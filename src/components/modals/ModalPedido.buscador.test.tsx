/**
 * Los dos buscadores del alta de pedido (auditoría 01-4, 11-4, 15-11 y 14-4), tipeando en la pantalla.
 */
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import userEvent, { PointerEventsCheckLevel } from '@testing-library/user-event'
import { CLIENTES_BUSCADOR, TABLA_BUSCADOR_CLIENTES, muchosClientes } from '../../test/clientesBuscador.fixtures'
import type { ClienteDB, ProductoDB } from '../../types'

/** Cuántas veces se dibujó el alta: el hook de precios corre una vez por dibujo. */
const { dibujos } = vi.hoisted(() => ({ dibujos: { n: 0 } }))

vi.mock('../../hooks/queries/usePoliticasComercialesQuery', () => ({
  usePoliticasComercialesQuery: () => ({ politicas: { mostrarSinStock: true, montoMinimoPedido: 0 } }),
}))
vi.mock('../../hooks/queries/useUsuariosQuery', () => ({
  usePreventistasAsignablesQuery: () => ({ data: [] }),
}))
vi.mock('../../hooks/queries/usePromocionesQuery', () => ({
  usePromoCuposQuery: () => ({ data: undefined }),
  usePromoAcumuladoresMapQuery: () => ({ data: new Map() }),
}))
const googleMapsCaido = { isLoaded: false, isLoading: false, error: 'sin mapas', load: async () => {} }
vi.mock('../../hooks/useGoogleMaps', () => ({
  useGoogleMaps: () => googleMapsCaido,
  default: () => googleMapsCaido,
  loadGoogleMapsAPI: async () => {},
}))
vi.mock('../../hooks/usePromocionPedido', () => ({
  usePromocionPedido: (items: unknown[]) => {
    dibujos.n++
    return {
      preciosResueltos: new Map(), faltantes: [], faltantesBonificacion: [],
      promoResolucion: { bonificaciones: [], productosConPromo: new Set<string>() },
      totalOriginal: 0, moqMap: new Map(), violacionesMOQ: [], hayDescuentoTotal: false,
      combosAplicados: [], lineasConCombos: items, totalConCombos: 0, sugerenciasCombos: [],
      datosPrecio: { cargando: [], fallaron: [], sinSenal: [] }, reintentarDatosPrecio: () => {},
    }
  },
}))

import ModalPedido, { type ModalPedidoProps } from './ModalPedido'

const PRODUCTOS = [
  { id: '1', nombre: 'Azúcar Ledesma 1KG', codigo: '7790150', precio: 100, stock: 5, categoria: 'Almacen' },
  { id: '2', nombre: 'Manaos Cola 3L', codigo: 'MC3000', precio: 100, stock: 5, categoria: 'Bebidas' },
  { id: '3', nombre: 'Yerba suave', codigo: null, precio: 100, stock: 0, categoria: 'Almacen' },
] as unknown as ProductoDB[]

function Harness({ clientes = CLIENTES_BUSCADOR, onElegir = () => {}, ...extra }: Partial<ModalPedidoProps> & { onElegir?: (id: string) => void }) {
  const [clienteId, setClienteId] = useState('')
  return (
    <ModalPedido
      productos={PRODUCTOS}
      categorias={['Almacen', 'Bebidas']}
      nuevoPedido={{ clienteId, items: [], notas: '' }}
      onClose={() => {}}
      onAgregarItem={() => {}}
      onActualizarCantidad={() => {}}
      onCrearCliente={async () => ({ id: '1' })}
      onGuardar={() => {}}
      guardando={false}
      isEncargado
      {...extra}
      clientes={clientes}
      onClienteChange={id => { setClienteId(id); onElegir(id) }}
    />
  )
}

const montar = (props: Parameters<typeof Harness>[0] = {}) => {
  const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never })
  render(<Harness {...props} />)
  return user
}

const campoCliente = () => screen.getByPlaceholderText(/buscar por nombre/i)
const campoProducto = () => screen.getByPlaceholderText(/buscar producto/i)
const lista = () => screen.queryByRole('listbox', { name: 'Resultados de clientes' })
const clientesListados = () => {
  const l = lista()
  return l ? within(l).getAllByRole('option').map(o => o.querySelector('p')?.textContent) : []
}
const productosListados = () =>
  PRODUCTOS.map(p => p.nombre).filter(nombre => screen.queryByText(nombre) !== null)

beforeEach(() => { dibujos.n = 0 })

describe('alta de pedido › buscar producto (01-4)', () => {
  it.each([
    ['Azúcar', ['Azúcar Ledesma 1KG']],
    ['azucar', ['Azúcar Ledesma 1KG']],
    ['ledesma azúcar', ['Azúcar Ledesma 1KG']],
    ['7790150', ['Azúcar Ledesma 1KG']],
    ['cola manaos', ['Manaos Cola 3L']],
    ['mc3000', ['Manaos Cola 3L']],
    ['zzqq', []],
  ])('«%s»', async (consulta, esperado) => {
    const user = montar()
    await user.type(campoProducto(), consulta)
    expect(productosListados()).toEqual(esperado)
  })

  it('sin búsqueda están todos, en el orden de siempre, también el agotado', () => {
    montar()
    const nombres = screen.getAllByText(/Ledesma|Manaos|Yerba/).map(e => e.textContent)
    expect(nombres).toEqual(['Azúcar Ledesma 1KG', 'Manaos Cola 3L', 'Yerba suave'])
  })

  it('la categoría elegida sigue filtrando junto con la búsqueda', async () => {
    const user = montar()
    await user.click(screen.getByRole('button', { name: 'Bebidas' }))
    await user.type(campoProducto(), 'azucar')
    expect(screen.getByText('No se encontraron productos')).toBeInTheDocument()
  })
})

describe('alta de pedido › buscar cliente (01-4 y 11-4)', () => {
  it.each(TABLA_BUSCADOR_CLIENTES)('«%s»', async (consulta, esperado) => {
    const user = montar()
    await user.type(campoCliente(), consulta)
    expect(clientesListados()).toEqual([esperado])
  })

  it('el campo dice por qué datos se busca, con un texto que entra en el teléfono', () => {
    montar()
    for (const dato of [/nombre/i, /dirección/i, /CUIT/, /teléfono/i, /código/i]) {
      expect(campoCliente().getAttribute('aria-label')).toMatch(dato)
    }
    const visible = campoCliente().getAttribute('placeholder') ?? ''
    expect(visible).toMatch(/tel\..*código/i)
    expect(visible.length).toBeLessThanOrEqual(32)
  })

  it('con una letra, o sólo espacios, no hay lista ni mensaje', async () => {
    const user = montar()
    await user.type(campoCliente(), 'z')
    expect(screen.queryByText(/No hay clientes/)).not.toBeInTheDocument()
    await user.clear(campoCliente())
    await user.type(campoCliente(), '   ')
    expect(lista()).not.toBeInTheDocument()
    expect(screen.queryByText(/No hay clientes/)).not.toBeInTheDocument()
  })

  it('con más de 8 muestra 8 y dice cuántos quedaron afuera', async () => {
    const user = montar({ clientes: muchosClientes(11) })
    await user.type(campoCliente(), 'almacen')
    expect(clientesListados()).toHaveLength(8)
    expect(screen.getByText('Hay 3 más, seguí escribiendo')).toBeInTheDocument()
  })

  it('con 8 justos no dice que hay más', async () => {
    const user = montar({ clientes: muchosClientes(8) })
    await user.type(campoCliente(), 'almacen')
    expect(clientesListados()).toHaveLength(8)
    expect(screen.queryByText(/seguí escribiendo/)).not.toBeInTheDocument()
  })

  it('sin coincidencias lo dice, con lo escrito (15-11)', async () => {
    const user = montar()
    await user.type(campoCliente(), 'cardon ')
    expect(screen.getByText('No hay clientes con «cardon»')).toBeInTheDocument()
    expect(lista()).not.toBeInTheDocument()
  })

  it('los avisos van en una región viva que ya estaba antes de tener texto, para que se anuncien', async () => {
    const user = montar({ clientes: [...muchosClientes(11), ...CLIENTES_BUSCADOR] })
    const region = campoCliente().closest('div')!.parentElement!.querySelector('[aria-live="polite"]')!
    expect(region).toBeInTheDocument()
    expect(region).toHaveTextContent('')

    await user.type(campoCliente(), 'almacen')
    expect(region).toHaveTextContent('Hay 3 más, seguí escribiendo')
    await user.clear(campoCliente())
    await user.type(campoCliente(), 'cardon')
    expect(region).toHaveTextContent('No hay clientes con «cardon»')
    await user.clear(campoCliente())
    expect(region).toHaveTextContent('')
  })

  it('con la lista de clientes vacía (cargando o caída) no dice que no existe', async () => {
    const user = montar({ clientes: [] as ClienteDB[] })
    await user.type(campoCliente(), 'cardon')
    expect(screen.queryByText(/No hay clientes/)).not.toBeInTheDocument()
  })

  it('elegir avisa el id, y al quitar el cliente el campo vuelve vacío', async () => {
    const onElegir = vi.fn()
    const user = montar({ onElegir })
    await user.type(campoCliente(), 'canon')
    await user.click(within(lista()!).getByRole('option', { name: /El Cañón/ }))
    expect(onElegir).toHaveBeenCalledWith('2')
    await user.click(screen.getByRole('button', { name: 'Quitar cliente' }))
    expect(campoCliente()).toHaveValue('')
    expect(lista()).not.toBeInTheDocument()
  })

  it('abrir «+ Nuevo» y cancelar no borra lo escrito', async () => {
    const user = montar()
    await user.type(campoCliente(), 'canon')
    await user.click(screen.getByRole('button', { name: '+ Nuevo' }))
    expect(screen.queryByPlaceholderText(/buscar por nombre/i)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(campoCliente()).toHaveValue('canon')
    expect(clientesListados()).toEqual(['El Cañón'])
  })

  it('escribir el cliente no vuelve a dibujar el alta ni la lista de productos (14-4)', async () => {
    const user = montar()
    // Al abrir hay un dibujo más que no depende de tocar nada: se espera antes de contar.
    await act(() => new Promise(resolve => setTimeout(resolve, 500)))
    await user.click(campoCliente())
    const antes = dibujos.n
    await user.keyboard('rotiser')
    expect(campoCliente()).toHaveValue('rotiser')
    expect(dibujos.n).toBe(antes)
  })
})
