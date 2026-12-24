/**
 * El alta de pedido en el celular (auditoría 15-1, 15-3, 15-17 y 01-3): buscador de productos, cantidad en
 * la fila, «atrás» con el carrito abierto y por qué «Confirmar» está apagado.
 */
import { useState } from 'react'
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import userEvent, { PointerEventsCheckLevel } from '@testing-library/user-event'
import { asentar, atras } from '../../test/atrasHelpers'
import { reiniciarAtrasModales } from '../../utils/atrasModales'
import type { ClienteDB, ProductoDB } from '../../types'

const { estado } = vi.hoisted(() => ({
  estado: {
    preventistas: [] as Array<{ id: string; nombre: string }>,
    /** Con esto la promo regala el producto 2, de otra barra y sin unidades por bulto cargadas. */
    regaloSinBulto: false,
  },
}))

vi.mock('../../hooks/queries/usePoliticasComercialesQuery', () => ({
  usePoliticasComercialesQuery: () => ({ politicas: { mostrarSinStock: true, montoMinimoPedido: 0 } }),
}))
vi.mock('../../hooks/queries/useUsuariosQuery', () => ({
  usePreventistasAsignablesQuery: () => ({ data: estado.preventistas }),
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
vi.mock('../../utils/regaloOtroEmpaque', async importOriginal => ({
  ...(await importOriginal<typeof import('../../utils/regaloOtroEmpaque')>()),
  regaloSinBulto: () => estado.regaloSinBulto,
}))
vi.mock('../../hooks/usePromocionPedido', () => ({
  usePromocionPedido: (items: unknown[]) => ({
    preciosResueltos: new Map(), faltantes: [], faltantesBonificacion: [],
    promoResolucion: {
      bonificaciones: estado.regaloSinBulto && items.length > 0
        ? [{ promoId: '7', promoNombre: 'Promo de prueba', productoId: '2', cantidadBonificacion: 1 }]
        : [],
      productosConPromo: new Set<string>(),
    },
    promoMap: new Map([['1', [{ id: '7', productoRegaloId: '2' }]]]),
    totalOriginal: 0, moqMap: new Map(), violacionesMOQ: [], hayDescuentoTotal: false,
    combosAplicados: [], lineasConCombos: items, totalConCombos: 0, sugerenciasCombos: [],
    datosPrecio: { cargando: [], fallaron: [], sinSenal: [] }, reintentarDatosPrecio: () => {},
  }),
}))

import ModalPedido, { type NuevoPedidoState } from './ModalPedido'

const PRODUCTOS = [
  { id: '1', nombre: 'Gaseosa de prueba 2L', precio: 100, stock: 40, categoria: 'Bebidas' },
  { id: '2', nombre: 'Galletitas de prueba', precio: 100, stock: 40, categoria: 'Almacen' },
] as unknown as ProductoDB[]
const CLIENTES = [
  { id: '10', nombre_fantasia: 'Kiosco de prueba', direccion: 'Calle 1', horarios_atencion: '08:00-18:00' },
] as unknown as ClienteDB[]

function Harness({ isAdmin, items, onClose }: { isAdmin?: boolean; items: NuevoPedidoState['items']; onClose: () => void }) {
  const [pedido, setPedido] = useState<NuevoPedidoState>({ clienteId: '10', items, notas: '' })
  return (
    <ModalPedido
      productos={PRODUCTOS}
      clientes={CLIENTES}
      categorias={['Bebidas', 'Almacen']}
      nuevoPedido={pedido}
      guardando={false}
      isAdmin={isAdmin}
      isEncargado={!isAdmin}
      onClose={onClose}
      onGuardar={() => {}}
      onClienteChange={() => {}}
      onActualizarCantidad={() => {}}
      onCrearCliente={async () => ({ id: '1' })}
      onPreventistaChange={id => setPedido(p => ({ ...p, preventistaId: id }))}
      onAgregarItem={productoId =>
        setPedido(p => ({
          ...p,
          items: p.items.some(i => i.productoId === productoId)
            ? p.items.map(i => (i.productoId === productoId ? { ...i, cantidad: i.cantidad + 1 } : i))
            : [...p.items, { productoId, cantidad: 1, precioUnitario: 100 }],
        }))
      }
    />
  )
}

function montar({ isAdmin = false, items = [] as NuevoPedidoState['items'] } = {}) {
  const user = userEvent.setup({ pointerEventsCheck: PointerEventsCheckLevel.Never })
  const onClose = vi.fn()
  render(<Harness isAdmin={isAdmin} items={items} onClose={onClose} />)
  return { user, onClose }
}

const buscador = () => screen.getByPlaceholderText(/buscar producto/i)
const limpiar = () => screen.queryByRole('button', { name: 'Limpiar la búsqueda de productos' })
const fila = (nombre: RegExp) =>
  screen.getAllByRole('button', { name: nombre }).find(b => b.hasAttribute('aria-disabled'))!
// Por `aria-controls`: el texto del regalo sin bulto también dice «unidades».
const botonCarrito = () => document.querySelector('[aria-controls="carrito-drawer"]')!
const confirmar = () => screen.getByRole('button', { name: 'Confirmar' })
const UNO = [{ productoId: '1', cantidad: 2, precioUnitario: 100 }]

beforeEach(() => {
  estado.preventistas = []
  estado.regaloSinBulto = false
  reiniciarAtrasModales()
  window.history.replaceState(null, '', '/')
})
afterEach(async () => {
  await asentar()
  reiniciarAtrasModales()
})

describe('el buscador de productos', () => {
  it('es el único que se alinea arriba cuando sale el teclado', () => {
    montar()
    expect(buscador()).toHaveAttribute('data-alinear-arriba')
    const marcados = document.querySelectorAll('[data-alinear-arriba]')
    expect(marcados).toHaveLength(1)
  })

  it('la X aparece con algo escrito, lo borra y deja el foco en el campo', async () => {
    const { user } = montar()
    expect(limpiar()).not.toBeInTheDocument()

    await user.type(buscador(), 'gall')
    expect(screen.queryByText('Gaseosa de prueba 2L')).not.toBeInTheDocument()
    await user.click(limpiar()!)

    expect(buscador()).toHaveValue('')
    expect(buscador()).toHaveFocus()
    expect(screen.getByText('Gaseosa de prueba 2L')).toBeInTheDocument()
    expect(limpiar()).not.toBeInTheDocument()
  })
})

describe('la fila de un producto que ya está en el pedido', () => {
  it('dice cuántos van, en la fila y para el lector de pantalla', async () => {
    const { user } = montar()
    expect(within(fila(/Gaseosa/)).getByText('+ Agregar')).toBeInTheDocument()

    await user.click(fila(/Gaseosa/))
    await user.click(fila(/Gaseosa/))
    await user.click(fila(/Gaseosa/))

    expect(within(fila(/Gaseosa/)).getByText('3 en el pedido')).toBeInTheDocument()
    expect(within(fila(/Galletitas/)).getByText('+ Agregar')).toBeInTheDocument()
    const vivo = screen.getByText('Gaseosa de prueba 2L: 3 en el pedido')
    expect(vivo).toHaveAttribute('aria-live', 'polite')
  })
})

describe('«atrás» con el carrito abierto', () => {
  it('cierra el carrito sin preguntar; el siguiente «atrás» ya es el del alta', async () => {
    const { user, onClose } = montar({ items: UNO })
    await user.click(botonCarrito())
    await asentar()

    await atras()
    expect(botonCarrito()).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: 'Salir igual' })).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()

    await atras()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('por qué «Confirmar» está apagado', () => {
  const VENDE = 'Elegí a quién se le acredita la venta (a vos o al preventista que la hizo).'
  const enLaBarra = (texto: RegExp) => screen.queryByRole('button', { name: texto })

  it('falta quién vende: la barra lo dice, y al tocarlo abre el carrito en el selector', async () => {
    estado.preventistas = [{ id: 'u-1', nombre: 'Vendedor de prueba' }]
    const { user } = montar({ isAdmin: true, items: UNO })
    expect(confirmar()).toBeDisabled()

    await user.click(enLaBarra(/se le acredita la venta/)!)

    expect(enLaBarra(/se le acredita la venta/)).toHaveTextContent(VENDE)
    expect(botonCarrito()).toHaveAttribute('aria-expanded', 'true')
    const selector = screen.getByRole('combobox', { name: /preventista asignado/i })
    expect(selector).toHaveFocus()

    await user.selectOptions(selector, 'u-1')
    expect(enLaBarra(/se le acredita la venta/)).not.toBeInTheDocument()
    expect(confirmar()).toBeEnabled()
  })

  it('con el teclado abierto no le saca alto al catálogo; al cerrarlo vuelve', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'visualViewport')
    const vv = Object.assign(new EventTarget(), { height: window.innerHeight, offsetTop: 0, scale: 1 })
    Object.defineProperty(window, 'visualViewport', { configurable: true, value: vv })
    const teclado = (alto: number) => act(() => {
      vv.height = window.innerHeight - alto
      vv.dispatchEvent(new Event('resize'))
    })
    try {
      estado.preventistas = [{ id: 'u-1', nombre: 'Vendedor de prueba' }]
      montar({ isAdmin: true, items: UNO })

      teclado(300)
      expect(enLaBarra(/se le acredita la venta/)).not.toBeInTheDocument()

      teclado(0)
      expect(enLaBarra(/se le acredita la venta/)).toBeInTheDocument()
    } finally {
      if (descriptor) Object.defineProperty(window, 'visualViewport', descriptor)
      else delete (window as { visualViewport?: unknown }).visualViewport
    }
  })

  it('sin productos, o sin nada que falte, no suma ningún renglón', () => {
    estado.preventistas = [{ id: 'u-1', nombre: 'Vendedor de prueba' }]
    montar({ isAdmin: true })
    expect(enLaBarra(/se le acredita la venta/)).not.toBeInTheDocument()
  })

  it.each([['admin', true], ['encargado', false]])(
    'regalo sin bulto (%s): la barra lo dice y al tocarlo lleva a su aviso',
    async (_rol, isAdmin) => {
      estado.regaloSinBulto = true
      const { user } = montar({ isAdmin, items: UNO })
      expect(confirmar()).toBeDisabled()

      await user.click(enLaBarra(/Para regalar Galletitas de prueba hay que cargar/)!)

      expect(botonCarrito()).toHaveAttribute('aria-expanded', 'true')
      expect(document.activeElement).toHaveTextContent(/Para regalar Galletitas de prueba/)
      expect(document.getElementById('carrito-drawer')).toContainElement(document.activeElement as HTMLElement)
    },
  )
})
