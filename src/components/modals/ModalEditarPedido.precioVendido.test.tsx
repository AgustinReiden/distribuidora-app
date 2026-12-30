/**
 * Editar un pedido no le cambia el precio, en silencio, a lo que ya estaba vendido.
 *
 * EL HUECO
 * --------
 * El modal volvía a cotizar con la lista de HOY todo renglón que no tuviera el precio puesto a mano.
 * Con un producto que cambió de precio después de la venta, agregar OTRO producto le cambiaba el precio
 * al que ya estaba, sin decir nada: el total no subía lo que valía lo agregado.
 *
 * LA REGLA (decisión del dueño, 23/12/2026)
 * -----------------------------------------
 * «El problema no es la regla, el problema es el cambio silencioso»: no se recalcula solo, y el modal
 * tiene un botón para pasar a los precios de hoy. Lo que sí cambia por la edición (gana o pierde el
 * precio por cantidad) sigue cambiando, pero el renglón lo dice.
 *
 * El modal se monta con los permisos que le pasa PedidosContainer (`canEditItems` / `canEditPrices`), no con
 * `isAdmin`, que en producción no llega.
 *
 * Los ids van como number, como llegan de PostgREST.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// Sin combos, salvo en el último bloque.
const combosVigentes = vi.hoisted(() => ({ data: [] as unknown[] }))
vi.mock('../../hooks/queries/useCombosQuery', () => ({
  useCombosVigentesQuery: () => ({ data: combosVigentes.data, isLoading: false }),
  useFotosCombosPedidoQuery: () => ({ data: [] }),
  useNombresCombosQuery: () => ({ data: new Map() }),
}))

vi.mock('../../lib/supabase', () => ({
  supabase: {
    from: vi.fn(() => ({ select: vi.fn(() => ({ data: [], error: null })) })),
    auth: {
      getSession: vi.fn(() => Promise.resolve({ data: { session: null } })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
  },
}))

// Precio por cantidad del producto 7: desde 10 unidades, $ 800 (lista de hoy $ 1.000).
const conEscala = (precioUnitario: number) => new Map([
  ['7', [{
    grupoId: 'g7',
    grupoNombre: 'Fideos',
    productoIds: ['7'],
    escalas: [{
      escalaId: 'esc-7',
      cantidadMinima: 10,
      precioUnitario,
      etiqueta: 'Bulto',
      minProductosDistintos: 1,
      minimosPorProducto: new Map(),
    }],
  }]],
])
const escalas = { data: conEscala(800) }
const promos = { data: new Map<string, unknown[]>() }
vi.mock('../../hooks/queries/useGruposPrecioQuery', () => ({
  usePricingMapQuery: () => ({ data: escalas.data, isLoading: false }),
}))
// Sin promos, salvo en su bloque.
vi.mock('../../hooks/queries/usePromocionesQuery', () => ({
  usePromoCuposQuery: () => ({ data: undefined }),
  usePromoMapQuery: () => ({ data: promos.data, isLoading: false }),
  usePromocionesListQuery: () => ({ data: [], isLoading: false }),
  usePedidoSustitucionesQuery: () => ({ data: [], isLoading: false }),
}))
vi.mock('../../hooks/queries/useProductosQuery', () => ({
  useMinimosVentaQuery: () => ({ data: new Map(), isLoading: false }),
}))
vi.mock('../../hooks/queries/usePoliticasComercialesQuery', () => ({
  usePoliticasComercialesQuery: () => ({ politicas: { mostrarSinStock: true } }),
}))
vi.mock('../../utils/formatters', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/formatters')>()
  return { ...actual, formatPrecio: (v: number) => `$${Number(v).toFixed(2)}` }
})

import ModalEditarPedido from './ModalEditarPedido'

// La lista de HOY. Lo vendido está en cada pedido.
const productos = [
  { id: 101, nombre: 'Papas 1 kg', codigo: 'P101', precio: 13900, stock: 100, categoria: 'Snacks' },
  { id: 160, nombre: 'Galletas', codigo: 'P160', precio: 8700, stock: 100, categoria: 'Snacks' },
  { id: 668, nombre: 'Rollo de cocina', codigo: 'P668', precio: 3000, stock: 50, categoria: 'Limpieza' },
  { id: 7, nombre: 'Fideos', codigo: 'P7', precio: 1000, stock: 500, categoria: 'Almacén' },
] as any[]

const linea = (producto_id: number, cantidad: number, precio_unitario: number, extra: object = {}) => ({
  producto_id,
  cantidad,
  precio_unitario,
  // La lista del día de la venta: sin escala ni descuento es el mismo precio.
  precio_lista_al_crear: precio_unitario,
  origen_precio: 'lista',
  producto: { nombre: productos.find(p => p.id === producto_id)?.nombre },
  ...extra,
})

/** La lista de HOY de un producto, cambiada. */
const conLista = (id: number, precio: number) => ({ productos: productos.map(p => (p.id === id ? { ...p, precio } : p)) })

const armarPedido = (items: ReturnType<typeof linea>[], extra: object = {}) => ({
  id: 900,
  notas: '',
  estado: 'pendiente',
  total: items.reduce((s, i) => s + i.cantidad * i.precio_unitario, 0),
  cliente: { id: 9, nombre_fantasia: 'Kiosco Sur', direccion: 'Calle 1' },
  items,
  ...extra,
}) as any

const abrir = async (pedido: any, props: object = {}) => {
  const user = userEvent.setup()
  const onSaveItems = vi.fn().mockResolvedValue(undefined)
  render(
    <ModalEditarPedido
      productos={productos}
      pedido={pedido}
      canEditItems
      canEditPrices
      onSave={vi.fn().mockResolvedValue(undefined)}
      onSaveItems={onSaveItems}
      onClose={vi.fn()}
      guardando={false}
      {...props}
    />,
  )
  await waitFor(() => expect(screen.getByText(pedido.items[0].producto.nombre)).toBeInTheDocument())
  return { user, onSaveItems }
}

const fila = (nombre: string) => screen.getByText(nombre).closest('.p-3') as HTMLElement

const agregar = async (user: ReturnType<typeof userEvent.setup>, nombre: string, stock: string) => {
  await user.click(screen.getAllByText('Agregar')[0]) // el del encabezado; el otro es el de los combos sugeridos
  await user.type(screen.getByPlaceholderText(/buscar producto/i), nombre)
  await user.click(await screen.findByText(stock))
}

const ponerCantidad = async (user: ReturnType<typeof userEvent.setup>, nombre: string, cantidad: number) => {
  const campo = within(fila(nombre)).getByLabelText('Cantidad')
  await user.clear(campo)
  await user.type(campo, String(cantidad))
  await user.tab()
}

const guardar = async (user: ReturnType<typeof userEvent.setup>, onSaveItems: ReturnType<typeof vi.fn>) => {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Guardar Todo' })).toBeEnabled())
  await user.click(screen.getByRole('button', { name: 'Guardar Todo' }))
  await waitFor(() => expect(onSaveItems).toHaveBeenCalled())
  const items = onSaveItems.mock.calls[0][0] as { productoId: string; cantidad: number; precioUnitario: number }[]
  return {
    precio: (id: number) => items.find(i => String(i.productoId) === String(id))?.precioUnitario,
    total: items.reduce((s, i) => s + i.cantidad * i.precioUnitario, 0),
  }
}

const BOTON_HOY = /actualizar a precios de hoy/i
const BOTON_VENTA = /volver a los precios de la venta/i

beforeEach(() => {
  vi.clearAllMocks()
  combosVigentes.data = []
  escalas.data = conEscala(800)
  promos.data = new Map()
})

describe('ModalEditarPedido — lo vendido no cambia de precio solo', () => {
  // Dos productos vendidos, uno bajó de lista después (total 47.200); se suma uno nuevo de 3.000.
  const bajoDePrecio = () => armarPedido([linea(101, 2, 14900), linea(160, 2, 8700)])

  it('agregar un producto suma sólo ese producto, aunque otro haya BAJADO de precio', async () => {
    const { user, onSaveItems } = await abrir(bajoDePrecio())
    await agregar(user, 'Rollo', 'P668 - Stock: 50')
    expect(await screen.findByText('$50200.00')).toBeInTheDocument()

    const g = await guardar(user, onSaveItems)
    expect(g.precio(101)).toBe(14900)
    expect(g.precio(668)).toBe(3000)
    expect(g.total).toBe(50200)
  })

  it('tampoco cambia si el otro SUBIÓ de precio', async () => {
    const { user, onSaveItems } = await abrir(armarPedido([linea(101, 2, 12000), linea(160, 2, 8700)]))
    await agregar(user, 'Rollo', 'P668 - Stock: 50')
    const g = await guardar(user, onSaveItems)
    expect(g.precio(101)).toBe(12000)
    expect(g.total).toBe(12000 * 2 + 8700 * 2 + 3000)
  })

  it('al abrir, los renglones suman lo mismo que el total del pedido', async () => {
    await abrir(bajoDePrecio())
    expect(within(fila('Papas 1 kg')).getByText('$14900.00 c/u')).toBeInTheDocument()
    expect(within(fila('Papas 1 kg')).getByText('$29800.00')).toBeInTheDocument()
    // Y no es un precio «puesto a mano».
    expect(within(fila('Papas 1 kg')).queryByText('Manual')).not.toBeInTheDocument()
  })

  it('bajar la cantidad deja el precio de la venta', async () => {
    const { user, onSaveItems } = await abrir(armarPedido([linea(101, 3, 14900), linea(160, 2, 8700)]))
    await ponerCantidad(user, 'Papas 1 kg', 2)
    expect((await guardar(user, onSaveItems)).precio(101)).toBe(14900)
  })

  it('sacar otro producto deja el precio de la venta', async () => {
    const { user, onSaveItems } = await abrir(bajoDePrecio())
    await user.click(within(fila('Galletas')).getAllByRole('button').slice(-1)[0])
    const g = await guardar(user, onSaveItems)
    expect(g.precio(101)).toBe(14900)
    expect(g.total).toBe(29800)
  })

  it('el descuento del cliente no se vuelve a aplicar sobre la lista de hoy', async () => {
    // Vendido a 15.000 − 10 % = 13.500; la lista de hoy (13.900) con 10 % daría 12.510.
    const pedido = armarPedido([linea(101, 2, 13500, { origen_precio: 'desc_cliente', precio_lista_al_crear: 15000 })], {
      cliente: { id: 9, nombre_fantasia: 'Kiosco Sur', direccion: 'Calle 1', descuento_porcentaje: 10 },
    })
    const { user, onSaveItems } = await abrir(pedido)
    await agregar(user, 'Rollo', 'P668 - Stock: 50')
    const g = await guardar(user, onSaveItems)
    expect(g.precio(101)).toBe(13500)
    // Lo nuevo sí lleva el descuento de hoy.
    expect(g.precio(668)).toBe(2700)
  })
})

describe('ModalEditarPedido — «Actualizar a precios de hoy»', () => {
  const pedido = () => armarPedido([linea(101, 2, 14900), linea(160, 2, 8700)])

  it('avisa que hoy vale distinto y el botón lo pasa al precio de hoy, a la vista', async () => {
    const { user, onSaveItems } = await abrir(pedido())
    expect(within(fila('Papas 1 kg')).getByText(/hoy vale \$13900\.00/i)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: BOTON_HOY }))
    expect(within(fila('Papas 1 kg')).getByText('$13900.00 c/u')).toBeInTheDocument()
    expect(within(fila('Papas 1 kg')).getByText(/se vendió a \$14900\.00/i)).toBeInTheDocument()

    // Alcanza con el botón: no hace falta tocar un renglón para guardar.
    const g = await guardar(user, onSaveItems)
    expect(g.precio(101)).toBe(13900)
    expect(g.total).toBe(13900 * 2 + 8700 * 2)
  })

  it('se puede volver a los precios de la venta', async () => {
    const { user } = await abrir(pedido())
    await user.click(screen.getByRole('button', { name: BOTON_HOY }))
    await user.click(screen.getByRole('button', { name: BOTON_VENTA }))
    expect(within(fila('Papas 1 kg')).getByText('$14900.00 c/u')).toBeInTheDocument()
    expect(screen.queryByText(/se vendió a/i)).not.toBeInTheDocument()
  })

  it('no aparece si nada cambió de precio', async () => {
    await abrir(armarPedido([linea(101, 2, 13900), linea(160, 2, 8700)]))
    expect(screen.queryByRole('button', { name: BOTON_HOY })).not.toBeInTheDocument()
    expect(screen.queryByText(/hoy vale/i)).not.toBeInTheDocument()
  })

  it('siempre se puede volver, aunque a precios de hoy quede igual que lo vendido', async () => {
    // 10 a 800 por cantidad (lista 1.000); hoy la lista es 800. Con 2 unidades va a 1.000, y a precios de hoy, a 800.
    const pedidoFideos = armarPedido([linea(7, 10, 800, { origen_precio: 'mayorista', precio_lista_al_crear: 1000 })])
    const { user } = await abrir(pedidoFideos, conLista(7, 800))
    await ponerCantidad(user, 'Fideos', 2)
    await user.click(screen.getByRole('button', { name: BOTON_HOY }))
    expect(within(fila('Fideos')).getByText('$800.00 c/u')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: BOTON_VENTA }))
    expect(within(fila('Fideos')).getByText('$1000.00 c/u')).toBeInTheDocument()
  })

  it('no toca un precio puesto a mano', async () => {
    const { user, onSaveItems } = await abrir(armarPedido([
      linea(101, 2, 14900), linea(160, 2, 8000, { origen_precio: 'manual' }),
    ]))
    await user.click(screen.getByRole('button', { name: BOTON_HOY }))
    const g = await guardar(user, onSaveItems)
    expect(g.precio(101)).toBe(13900)
    expect(g.precio(160)).toBe(8000)
  })
})

describe('ModalEditarPedido — el precio por cantidad sigue andando, y avisa', () => {
  it('perder el precio por cantidad cambia el renglón y lo dice', async () => {
    const { user, onSaveItems } = await abrir(armarPedido([linea(7, 12, 800, { origen_precio: 'mayorista', precio_lista_al_crear: 950 })]))
    expect(screen.queryByText(/se vendió a/i)).not.toBeInTheDocument()
    await ponerCantidad(user, 'Fideos', 9)
    expect(await within(fila('Fideos')).findByText(/se vendió a \$800\.00.*cantidad/i)).toBeInTheDocument()
    // Va la lista del día de la venta (950), no la de hoy (1.000).
    expect((await guardar(user, onSaveItems)).precio(7)).toBe(950)
  })

  it('ganar el precio por cantidad cambia el renglón y lo dice', async () => {
    const { user, onSaveItems } = await abrir(armarPedido([linea(7, 5, 1000)]))
    await ponerCantidad(user, 'Fideos', 12)
    expect(await within(fila('Fideos')).findByText(/se vendió a \$1000\.00.*cantidad/i)).toBeInTheDocument()
    expect((await guardar(user, onSaveItems)).precio(7)).toBe(800)
  })
})

describe('ModalEditarPedido — escalas y promos que cambiaron desde la venta', () => {
  const porCantidad = (cantidad: number) => linea(7, cantidad, 800, { origen_precio: 'mayorista', precio_lista_al_crear: 1000 })
  // Comprando 12 fideos, una galleta de regalo.
  const promo = {
    id: '70', nombre: '12 fideos + 1 galleta', tipo: 'bonificacion', productoIds: ['7'], productoRegaloId: '160',
    reglas: { cantidad_compra: 12, cantidad_bonificacion: 1 }, prioridad: 0, regaloMueveStock: true, modoExclusion: 'acumulable',
  }
  const regalo = linea(160, 1, 0, { es_bonificacion: true, promocion_id: 70, origen_precio: 'bonificacion' })

  it('pierde el precio por cantidad aunque la escala de hoy esté por encima de la lista de la venta', async () => {
    escalas.data = conEscala(1120)
    const { user, onSaveItems } = await abrir(armarPedido([porCantidad(10)]), conLista(7, 1400))
    await ponerCantidad(user, 'Fideos', 2)
    expect(await within(fila('Fideos')).findByText(/se vendió a \$800\.00.*cantidad/i)).toBeInTheDocument()
    expect((await guardar(user, onSaveItems)).precio(7)).toBe(1000)
  })

  it('al entrar en una promo de regalo pierde el precio por cantidad, y lo dice', async () => {
    promos.data = new Map([['7', [promo]]])
    const { user, onSaveItems } = await abrir(armarPedido([porCantidad(10)]))
    await ponerCantidad(user, 'Fideos', 12)
    expect(await screen.findByText(/se vendió a \$800\.00.*promo/i)).toBeInTheDocument()
    const g = await guardar(user, onSaveItems)
    expect(g.precio(7)).toBe(1000)
    expect(g.total).toBe(12000)
  })

  it('al salir de la promo toma el precio por cantidad, y lo dice', async () => {
    promos.data = new Map([['7', [promo]]])
    const { user, onSaveItems } = await abrir(armarPedido([linea(7, 12, 1000), regalo]))
    expect(screen.queryByText(/se vendió a/i)).not.toBeInTheDocument()
    await ponerCantidad(user, 'Fideos', 10)
    expect(await screen.findByText(/se vendió a \$1000\.00.*cantidad/i)).toBeInTheDocument()
    const g = await guardar(user, onSaveItems)
    expect(g.precio(7)).toBe(800)
    expect(g.total).toBe(8000)
  })

  it('guardado a medias sin la promo: lo que sigue se mide contra lo guardado', async () => {
    // Se quita la promo (los 12 toman el precio por cantidad), se guardan los renglones y fallan las notas.
    promos.data = new Map([['7', [promo]]])
    const { user, onSaveItems } = await abrir(armarPedido([linea(7, 12, 1000), regalo]), {
      canEliminarPromo: true, onSave: vi.fn().mockRejectedValue(new Error('sin conexión')),
    })
    await user.click(screen.getByRole('button', { name: 'Quitar promoción' }))
    await user.click(within(await screen.findByRole('dialog', { name: 'Quitar promoción' })).getByRole('button', { name: 'Confirmar' }))
    expect((await guardar(user, onSaveItems)).precio(7)).toBe(800)
    expect(await screen.findByText(/sin conexión/)).toBeInTheDocument()

    await ponerCantidad(user, 'Fideos', 2)
    expect(await within(fila('Fideos')).findByText(/se vendió a \$800\.00.*cantidad/i)).toBeInTheDocument()
    expect(within(fila('Fideos')).getByText('$1000.00 c/u')).toBeInTheDocument()
  })
})

describe('ModalEditarPedido — quien no es admin', () => {
  // El server no le deja sumar unidades al precio viejo si hoy está más caro («hasta la cantidad
  // guardada», 19/12): el renglón va al precio de hoy, y se lo dice antes de guardar.
  const encargado = { canEditItems: true, canEditPrices: false }

  it('sumar unidades de algo que subió va al precio de hoy, con aviso', async () => {
    const { user, onSaveItems } = await abrir(armarPedido([linea(101, 2, 12000), linea(160, 2, 8700)]), encargado)
    await ponerCantidad(user, 'Papas 1 kg', 3)
    expect(await within(fila('Papas 1 kg')).findByText(/se vendió a \$12000\.00.*precio de hoy/i)).toBeInTheDocument()
    expect((await guardar(user, onSaveItems)).precio(101)).toBe(13900)
  })

  it('sumar otro producto no le cambia el precio a lo vendido', async () => {
    const { user, onSaveItems } = await abrir(armarPedido([linea(101, 2, 12000), linea(160, 2, 8700)]), encargado)
    await agregar(user, 'Rollo', 'P668 - Stock: 50')
    expect((await guardar(user, onSaveItems)).precio(101)).toBe(12000)
  })

  it('el admin sí puede sumar unidades al precio de la venta', async () => {
    const { user, onSaveItems } = await abrir(armarPedido([linea(101, 2, 12000), linea(160, 2, 8700)]))
    await ponerCantidad(user, 'Papas 1 kg', 3)
    expect((await guardar(user, onSaveItems)).precio(101)).toBe(12000)
  })
})

describe('ModalEditarPedido — lo que se guarda después de actualizar', () => {
  it('un refresco del catálogo no deshace el botón, y un segundo guardado parte de lo guardado', async () => {
    const pedido = armarPedido([linea(101, 2, 14900), linea(160, 2, 8700)])
    const user = userEvent.setup()
    const onSaveItems = vi.fn().mockResolvedValue(undefined)
    // Las notas fallan: el modal queda abierto con los renglones ya guardados.
    const onSave = vi.fn().mockRejectedValue(new Error('sin conexión'))
    const modal = (lista: any[]) => (
      <ModalEditarPedido productos={lista} pedido={pedido} canEditItems canEditPrices onSave={onSave}
        onSaveItems={onSaveItems} onClose={vi.fn()} guardando={false} />
    )
    const { rerender } = render(modal(productos))
    await user.click(await screen.findByRole('button', { name: BOTON_HOY }))
    rerender(modal(productos.map(p => ({ ...p }))))
    expect(within(fila('Papas 1 kg')).getByText('$13900.00 c/u')).toBeInTheDocument()

    expect((await guardar(user, onSaveItems)).precio(101)).toBe(13900)
    expect(await screen.findByText(/sin conexión/)).toBeInTheDocument()
    // Lo guardado ya es lo vendido: sin carteles viejos.
    expect(within(fila('Papas 1 kg')).getByText('$13900.00 c/u')).toBeInTheDocument()
    expect(screen.queryByText(/se vendió a|hoy vale/i)).not.toBeInTheDocument()
  })

  it('un producto que ya no está en el catálogo conserva su precio y no promete otro', async () => {
    const pedido = armarPedido([linea(999, 2, 13500, { origen_precio: 'desc_cliente', precio_lista_al_crear: 15000, producto: { nombre: 'Viejo' } })], {
      cliente: { id: 9, nombre_fantasia: 'Kiosco Sur', direccion: 'Calle 1', descuento_porcentaje: 10 },
    })
    await abrir(pedido)
    expect(within(fila('Viejo')).getByText('$13500.00 c/u')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: BOTON_HOY })).not.toBeInTheDocument()
  })

  it('quitar un renglón y volver a agregarlo lo trae al precio de la venta', async () => {
    const { user, onSaveItems } = await abrir(armarPedido([linea(101, 2, 14900), linea(160, 2, 8700)]))
    await user.click(within(fila('Papas 1 kg')).getAllByRole('button').slice(-1)[0])
    await agregar(user, 'Papas', 'P101 - Stock: 100')
    expect((await guardar(user, onSaveItems)).precio(101)).toBe(14900)
  })
})

describe('ModalEditarPedido — con combos', () => {
  // Combo: 2 Papas por $ 25.000.
  const combo = {
    id: '5', nombre: 'Dos papas', precio: 25000, combinaEscalas: false, prioridad: 0, topeRestante: null,
    componentes: [{ componente: 1, cantidad: 2, productos: ['101'] }],
  }
  const enCombo = (cantidad: number, sinCombo: number) => linea(101, cantidad, 12500, {
    origen_precio: 'combo', combo_id: 5, precio_sin_combo_unitario: sinCombo, precio_lista_al_crear: sinCombo,
  })

  it('la unidad suelta conserva el precio de la venta; las del combo, el del combo', async () => {
    combosVigentes.data = [combo]
    const { user, onSaveItems } = await abrir(armarPedido([enCombo(2, 14900), linea(101, 1, 14900)]))
    await agregar(user, 'Rollo', 'P668 - Stock: 50')
    expect((await guardar(user, onSaveItems)).total).toBe(25000 + 14900 + 3000)
  })

  it('que la lista baje no desarma el combo vendido', async () => {
    combosVigentes.data = [combo]
    const { user, onSaveItems } = await abrir(armarPedido([enCombo(2, 14900)]), conLista(101, 12000))
    await agregar(user, 'Rollo', 'P668 - Stock: 50')
    expect((await guardar(user, onSaveItems)).total).toBe(25000 + 3000)
  })

  it('que la lista suba no arma un combo que encarece lo vendido', async () => {
    combosVigentes.data = [combo]
    const { user, onSaveItems } = await abrir(armarPedido([linea(101, 2, 12000)]))
    await agregar(user, 'Rollo', 'P668 - Stock: 50')
    expect((await guardar(user, onSaveItems)).total).toBe(24000 + 3000)
  })

  it('sacar una unidad del combo le cambia el precio a la otra, y lo dice', async () => {
    combosVigentes.data = [combo]
    const { user } = await abrir(armarPedido([enCombo(2, 13900)]))
    await ponerCantidad(user, 'Papas 1 kg', 1)
    expect(await within(fila('Papas 1 kg')).findByText(/se vendió a \$12500\.00.*sale del combo/i)).toBeInTheDocument()
  })

  it('un encargado puede sumar combos aunque la lista haya subido', async () => {
    combosVigentes.data = [combo]
    const { user, onSaveItems } = await abrir(armarPedido([enCombo(2, 13000)]), { canEditPrices: false })
    await ponerCantidad(user, 'Papas 1 kg', 4)
    const g = await guardar(user, onSaveItems)
    expect(g.total).toBe(50000)
    // El server pide la lista de hoy (13.900) como referencia de las unidades sumadas.
    expect(onSaveItems.mock.calls[0][0][0]).toMatchObject({ cantidad: 4, comboId: '5', precioSinCombo: 13900 })
  })

  it('no se arma solo un combo que encarece lo vendido porque el cliente perdió su descuento', async () => {
    // Vendido a 900 (lista 1.000 menos 10 %); el cliente de hoy no tiene descuento. Combo: 2 por 1.900.
    combosVigentes.data = [{ ...combo, id: '8', precio: 1900, componentes: [{ componente: 1, cantidad: 2, productos: ['7'] }] }]
    const { user, onSaveItems } = await abrir(armarPedido([linea(7, 2, 900, { origen_precio: 'desc_cliente', precio_lista_al_crear: 1000 })]))
    await agregar(user, 'Rollo', 'P668 - Stock: 50')
    expect((await guardar(user, onSaveItems)).total).toBe(1800 + 3000)
  })

  describe('un combo que suma el precio por cantidad', () => {
    // 2 fideos por 1.800 sobre la lista de 1.000: 100 menos por unidad, encima de la escala. 12 u. a 800 − 100 = 700.
    const acumulable = { ...combo, id: '9', nombre: 'Dos fideos', precio: 1800, combinaEscalas: true, componentes: [{ componente: 1, cantidad: 2, productos: ['7'] }] }
    const doce = () => armarPedido([linea(7, 12, 700, {
      origen_precio: 'combo', combo_id: 9, precio_sin_combo_unitario: 800, precio_lista_al_crear: 1000,
    })])

    it('la lista y la escala subieron: agregar otro producto no lo toca', async () => {
      combosVigentes.data = [acumulable]
      escalas.data = conEscala(1120)
      const { user, onSaveItems } = await abrir(doce(), conLista(7, 1400))
      await agregar(user, 'Rollo', 'P668 - Stock: 50')
      expect(screen.queryByText(/se vendió a/i)).not.toBeInTheDocument()
      expect((await guardar(user, onSaveItems)).total).toBe(700 * 12 + 3000)
    })

    it('sólo subió la escala: tampoco', async () => {
      combosVigentes.data = [acumulable]
      escalas.data = conEscala(850)
      const { user, onSaveItems } = await abrir(doce())
      await agregar(user, 'Rollo', 'P668 - Stock: 50')
      expect((await guardar(user, onSaveItems)).total).toBe(700 * 12 + 3000)
    })

    it('baja de la escala: cambia, y lo dice', async () => {
      combosVigentes.data = [acumulable]
      const { user, onSaveItems } = await abrir(doce())
      expect(within(fila('Fideos')).getByText(/12 en Dos fideos a \$700\.00/)).toBeInTheDocument()
      await ponerCantidad(user, 'Fideos', 8)
      expect(await within(fila('Fideos')).findByText(/se vendió a \$700\.00.*cantidad/i)).toBeInTheDocument()
      expect((await guardar(user, onSaveItems)).total).toBe(900 * 8)
    })
  })

  it('un combo que no deja contar sus unidades para la escala no inventa un «hoy vale»', async () => {
    // 12 fideos: 3 en el combo ($ 300) y 9 sueltos a 1.000, que sin las del combo no llegan a la escala de 10.
    combosVigentes.data = [{ ...combo, id: '6', nombre: 'Tres fideos', precio: 300, componentes: [{ componente: 1, cantidad: 3, productos: ['7'] }], topeRestante: 1 }]
    await abrir(armarPedido([
      linea(7, 3, 100, { origen_precio: 'combo', combo_id: 6, precio_sin_combo_unitario: 1000, precio_lista_al_crear: 1000 }),
      linea(7, 9, 1000),
    ]))
    expect(within(fila('Fideos')).getByText('$1000.00 c/u')).toBeInTheDocument()
    expect(screen.queryByText(/hoy vale/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: BOTON_HOY })).not.toBeInTheDocument()
  })
})

describe('quien edita el pedido ve las vencidas', () => {
  const vencidos = [{ producto_id: 101, vencidas: 12, desde: '2026-12-17' }, { producto_id: 668, vencidas: 5, desde: '2026-12-01' }]

  it('en el renglón que ya estaba: 12 vencidas', async () => {
    await abrir(armarPedido([linea(101, 2, 13900), linea(160, 1, 8700)]), { vencidos })
    expect(screen.getByText('Papas 1 kg').closest('.p-3')).toHaveTextContent(/12 vencidas/i)
    expect(screen.getByText('Galletas').closest('.p-3')).not.toHaveTextContent(/vencid/i)
  })

  it('al agregar otro, el buscador dice 5 vencidas y 45 buenas; se agrega y se guarda', async () => {
    const { user, onSaveItems } = await abrir(armarPedido([linea(160, 1, 8700)]), { vencidos })
    await user.click(screen.getAllByText('Agregar')[0])
    await user.type(screen.getByPlaceholderText(/buscar producto/i), 'Rollo')
    const fila = await screen.findByRole('button', { name: /Rollo de cocina/ })
    expect(fila).toHaveTextContent(/5 vencidas/i)
    expect(fila).toHaveTextContent(/45/)
    await user.click(fila)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Guardar Todo' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'Guardar Todo' }))
    await waitFor(() => expect(onSaveItems).toHaveBeenCalled())
  })

  it('(cuidar) sin el dato se ve como siempre', async () => {
    await abrir(armarPedido([linea(101, 2, 13900)]))
    expect(document.body.textContent).not.toMatch(/vencid/i)
  })
})
