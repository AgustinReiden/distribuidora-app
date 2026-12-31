/**
 * Regalo sustituido por valor al EDITAR un pedido (#965).
 *
 * Una promo (10 del producto 1 → 6 del regalo A) fue sustituida por el admin:
 * A (81) → Placer 500 (125), cantidad_original 6, cantidad_sustituta 19. La línea
 * guardada es `125 ×19`. El server (trigger) aplica la sustitución cuando recibe
 * el regalo con el producto ORIGINAL y la cantidad de la promo (en unidades del
 * original); si la cantidad cambió, escala por sustituta/original.
 *
 * Contrato esperado:
 *  - el modal MUESTRA (y compara contra la DB) el producto final y su cantidad
 *    convertida;
 *  - el modal ENVÍA el regalo como lo calcula la promo: producto RAÍZ de la
 *    cadena de sustituciones y cantidad de la promo (6 o 12).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PromoMap, PromocionActiva } from '../../utils/promociones'

const estado = vi.hoisted(() => ({
  sustituciones: [] as Array<Record<string, unknown>>,
  traerRegalos: vi.fn(),
}))

// Compra 10 del producto 1, lleva 6 del regalo 81 (lineal: 20 → 12).
const { promoMap } = vi.hoisted(() => {
  const promo: PromocionActiva = {
    id: '13',
    nombre: 'Promo 10 + 6',
    tipo: 'bonificacion',
    productoIds: ['1'],
    reglas: { cantidad_compra: 10, cantidad_bonificacion: 6 },
    productoRegaloId: '81',
  }
  const map: PromoMap = new Map([['1', [promo]]])
  return { promoMap: map }
})

// #1191: los combos tienen su propia query (y su sucursal): acá no hay combos.
vi.mock('../../hooks/queries/useCombosQuery', () => ({
  useCombosVigentesQuery: () => ({ data: [], isLoading: false }),
  useFotosCombosPedidoQuery: () => ({ data: [] }),
  useNombresCombosQuery: () => ({ data: new Map() }),
}))

// El cambio de regalo tiene sus pruebas: acá sólo avisa que se guardó.
vi.mock('./ModalSustituirRegalo', () => ({
  default: ({ cantidadOriginal, onSustituido, onClose }: { cantidadOriginal: number; onSustituido?: (v?: unknown) => void; onClose: () => void }) => (
    <button type="button" onClick={() => { onSustituido?.({ anterior: 'a', nueva: 'b' }); onClose() }}>
      {`Regalar de más (hoy ${cantidadOriginal})`}
    </button>
  ),
}))
vi.mock('../../hooks/queries/regalosDelPedido', () => ({
  traerRegalosDelPedido: (id: unknown) => estado.traerRegalos(id),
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
vi.mock('../../hooks/queries/useGruposPrecioQuery', () => ({
  usePricingMapQuery: () => ({ data: new Map(), isLoading: false }),
}))
vi.mock('../../hooks/queries/usePromocionesQuery', () => ({
  usePromoCuposQuery: () => ({ data: undefined }),
  usePromoMapQuery: () => ({ data: promoMap, isLoading: false }),
  usePromocionesListQuery: () => ({ data: [], isLoading: false }),
  usePedidoSustitucionesQuery: () => ({
    data: estado.sustituciones,
    isLoading: false,
    isFetching: false,
  }),
}))
vi.mock('../../hooks/queries/useProductosQuery', () => ({
  useMinimosVentaQuery: () => ({ data: new Map(), isLoading: false }),
}))
vi.mock('../../hooks/queries/usePoliticasComercialesQuery', () => ({
  usePoliticasComercialesQuery: () => ({ politicas: { mostrarSinStock: true } }),
}))

import ModalEditarPedido from './ModalEditarPedido'

const productos = [
  { id: '1', nombre: 'Producto 1', codigo: 'P001', precio: 250, stock: 100, categoria: 'Snacks' },
  { id: '81', nombre: 'Manaos 3L', codigo: 'P081', precio: 1000, stock: 500, categoria: 'Bebidas' },
  { id: '125', nombre: 'Placer 500', codigo: 'P125', precio: 7000, stock: 500, categoria: 'PLACER' },
  { id: '126', nombre: 'Placer 1L', codigo: 'P126', precio: 9000, stock: 500, categoria: 'PLACER' },
  { id: '90', nombre: 'Manaos Uva 3L', codigo: 'P090', precio: 1000, stock: 500, categoria: 'Bebidas' },
] as any[]

const itemVenta = {
  producto_id: '1', cantidad: 10, precio_unitario: 250, origen_precio: 'lista',
  producto: { nombre: 'Producto 1' },
}

const pedidoConRegalo = (regalo: Record<string, unknown>) => ({
  id: 601,
  notas: '',
  estado: 'en_preparacion',
  total: 2500,
  cliente: { id: '9', nombre_fantasia: 'Kiosco Sur', direccion: 'Calle 1' },
  items: [itemVenta, { id: '77', precio_unitario: 0, es_bonificacion: true, promocion_id: '13', ...regalo }],
}) as any

const CADENA = '11111111-1111-4111-8111-111111111111'

// Regalo guardado: Placer 500 ×19 (sustituto de A por valor).
const pedidoSustituido = () => pedidoConRegalo({
  producto_id: '125', cantidad: 19,
  descripcion_regalo: '2 Botellas [Sustituido por: Placer 500]',
  regalo_cadena_id: CADENA,
  producto: { nombre: 'Placer 500' },
})

const sustA_P = {
  id: 1, promocion_id: '13', producto_original_id: '81', producto_sustituto_id: '125',
  cantidad_original: 6, cantidad_sustituta: 19, reparto_id: null, cadena_id: CADENA,
  created_at: '2026-10-01T10:00:00Z',
}

const props = {
  productos,
  isAdmin: true,
  onSave: vi.fn().mockResolvedValue(undefined),
  onClose: vi.fn(),
  guardando: false,
}

/**
 * Lo que dice la fila del regalo sobre cuánto se regala, p. ej. "REGALO x19 · Promo 10 + 6".
 * Se busca por el texto "REGALO" y no por el nombre: si el modal muestra otro producto,
 * la aserción falla con el valor real en vez de no encontrar la fila.
 */
const textoRegalo = (): string => {
  const filas = screen.getAllByText(/^REGALO x/)
  expect(filas).toHaveLength(1)
  return filas[0].textContent ?? ''
}
/** Nombre del producto que muestra la fila del regalo. */
const nombreRegalo = (): string => {
  const fila = screen.getAllByText(/^REGALO x/)[0].closest('.p-3') as HTMLElement
  return fila.querySelector('p.font-medium')?.textContent ?? ''
}

/** Sube la venta del producto 1 a `n` con el input de cantidad. */
const cambiarVentaA = (n: number): void => {
  const fila = screen.getByText('Producto 1').closest('.p-3') as HTMLElement
  const input = within(fila).getByLabelText('Cantidad')
  fireEvent.change(input, { target: { value: String(n) } })
  fireEvent.blur(input)
}

beforeEach(() => {
  vi.clearAllMocks()
  estado.sustituciones = []
})

describe('ModalEditarPedido — regalar más con el mismo producto', () => {
  // La promo da 6 de Manaos 3L y el admin lo llevó a 10: la línea es 81 ×10, con su cadena.
  const deMas = () => pedidoConRegalo({
    producto_id: '81', cantidad: 10, descripcion_regalo: '2 Botellas',
    regalo_cadena_id: CADENA, producto: { nombre: 'Manaos 3L' },
  })
  const sustA_A = { ...sustA_P, producto_sustituto_id: '81', cantidad_sustituta: 10 }

  it('la edición conserva lo que se regaló de más y no marca nada modificado', async () => {
    estado.sustituciones = [sustA_A]
    const user = userEvent.setup()
    const onSaveItems = vi.fn().mockResolvedValue(undefined)
    render(<ModalEditarPedido {...props} pedido={deMas()} onSaveItems={onSaveItems} />)
    await waitFor(() => expect(screen.getByText('Producto 1')).toBeInTheDocument())
    expect(textoRegalo()).toMatch(/^REGALO x10/)
    expect(screen.queryByText('Modificado')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Guardar/ }))
    await waitFor(() => expect(props.onSave).toHaveBeenCalledTimes(1))
    expect(onSaveItems).not.toHaveBeenCalled()
  })

  /** Cambia el regalo con la edición abierta. El server ya lo guardó: la relectura contesta después. */
  const cambiarRegalo = async (user: ReturnType<typeof userEvent.setup>, hoy: number) => {
    await user.click(screen.getByRole('button', { name: 'Cambiar o regalar más' }))
    await user.click(await screen.findByRole('button', { name: `Regalar de más (hoy ${hoy})` }))
  }
  const enRegalos = () => screen.getByRole('button', { name: 'Cambiar o regalar más' }).closest('.p-3')?.textContent
  const permisos = { canEditItems: true, canSustituirRegalo: true, canCambiarRegaloDeProducto: true }
  const regalosDe = (p: { items: Array<Record<string, unknown>> }) => p.items.filter(i => i.es_bonificacion)

  it('después de regalar más, la edición abierta muestra la cantidad nueva y no pierde lo que se estaba editando', async () => {
    const user = userEvent.setup()
    const antes = { ...deMas(), items: [itemVenta, { ...deMas().items[1], cantidad: 6, regalo_cadena_id: null }] }
    const onRegaloCambiado = vi.fn()
    estado.traerRegalos.mockResolvedValue({ lineas: regalosDe(deMas()), sustituciones: [sustA_A] })
    render(<ModalEditarPedido {...props} {...permisos} pedido={antes} onRegaloCambiado={onRegaloCambiado} />)
    await waitFor(() => expect(enRegalos()).toMatch(/REGALO x6/))
    cambiarVentaA(9)

    await cambiarRegalo(user, 6)
    expect(onRegaloCambiado).toHaveBeenCalledWith({ anterior: 'a', nueva: 'b' })
    expect(estado.traerRegalos).toHaveBeenCalledWith(601)
    await waitFor(() => expect(enRegalos()).toMatch(/REGALO x10/))
    const venta = screen.getByText('Producto 1').closest('.p-3') as HTMLElement
    expect(within(venta).getByLabelText('Cantidad')).toHaveValue('9')
    // Un segundo cambio parte de lo que quedó guardado.
    await user.click(screen.getByRole('button', { name: 'Cambiar o regalar más' }))
    expect(await screen.findByRole('button', { name: 'Regalar de más (hoy 10)' })).toBeInTheDocument()
  })

  describe('un regalo ya cambiado que se vuelve a cambiar (A→P→Q)', () => {
    const sustP_Q = { ...sustA_P, id: 2, producto_original_id: '125', producto_sustituto_id: '126', cantidad_original: 19, cantidad_sustituta: 19 }
    const pedidoQ = () => pedidoConRegalo({
      producto_id: '126', cantidad: 19, regalo_cadena_id: CADENA, producto: { nombre: 'Placer 1L' },
    })
    const abrir = async () => {
      const user = userEvent.setup()
      const onSaveItems = vi.fn().mockResolvedValue(undefined)
      estado.sustituciones = [sustA_P]
      let contestar!: (v: unknown) => void
      let fallar!: (e: Error) => void
      estado.traerRegalos.mockImplementation(() => new Promise((ok, mal) => { contestar = ok; fallar = mal }))
      const p = pedidoSustituido()
      const ui = (extra = {}) => <ModalEditarPedido {...props} {...permisos} pedido={p} onSaveItems={onSaveItems} {...extra} />
      const { rerender } = render(ui())
      await waitFor(() => expect(enRegalos()).toMatch(/Placer 500/))
      await cambiarRegalo(user, 19)
      // Los cambios se vuelven a pedir solos y llegan antes que la línea nueva.
      estado.sustituciones = [sustP_Q, sustA_P]
      rerender(ui({ guardando: false, clientes: [] }))
      return { user, onSaveItems, contestar: (v: unknown) => contestar(v), fallar: () => fallar(new Error('sin señal')) }
    }
    const viajaLaRaiz = async (user: ReturnType<typeof userEvent.setup>, onSaveItems: ReturnType<typeof vi.fn>) => {
      cambiarVentaA(20)
      const guardar = await screen.findByRole('button', { name: 'Guardar Todo' })
      await waitFor(() => expect(guardar).toBeEnabled())
      await user.click(guardar)
      await waitFor(() => expect(onSaveItems).toHaveBeenCalledTimes(1))
      const regalos = (onSaveItems.mock.calls[0][0] as Array<Record<string, unknown>>).filter(i => i.esBonificacion)
      expect(regalos).toEqual([expect.objectContaining({ productoId: '81', cantidad: 12, promocionId: '13' })])
    }

    it('mientras se vuelve a leer no deja guardar ni marca nada modificado', async () => {
      const { user, onSaveItems, contestar } = await abrir()
      expect(screen.queryByText('Modificado')).not.toBeInTheDocument()
      expect(screen.getByRole('button', { name: /^Guardar/ })).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Cambiar o regalar más' })).toBeDisabled()
      contestar({ lineas: regalosDe(pedidoQ()), sustituciones: [sustP_Q, sustA_P] })
      await waitFor(() => expect(enRegalos()).toMatch(/Placer 1L/))
      expect(screen.queryByText('Modificado')).not.toBeInTheDocument()
      await viajaLaRaiz(user, onSaveItems)
    })

    it('si no se pudo volver a leer lo avisa, y guardar no deshace el último cambio', async () => {
      const { user, onSaveItems, fallar } = await abrir()
      fallar()
      expect(await screen.findByText(/quedó guardado, pero acá se ve el de antes/)).toBeInTheDocument()
      expect(screen.queryByText('Modificado')).not.toBeInTheDocument()
      // Con los cambios nuevos y la línea vieja viajaba Placer 500 (el del medio) y el server lo guardaba.
      await viajaLaRaiz(user, onSaveItems)
    })

    it('«Reintentar» lo vuelve a leer', async () => {
      const { user, fallar } = await abrir()
      fallar()
      const reintentar = await screen.findByRole('button', { name: 'Reintentar' })
      estado.traerRegalos.mockResolvedValue({ lineas: regalosDe(pedidoQ()), sustituciones: [sustP_Q, sustA_P] })
      await user.click(reintentar)
      await waitFor(() => expect(enRegalos()).toMatch(/Placer 1L/))
      expect(screen.queryByText(/acá se ve el de antes/)).not.toBeInTheDocument()
    })
  })

  it('el botón dice que se puede regalar más sólo a quien puede', async () => {
    estado.sustituciones = [sustA_A]
    const { unmount } = render(<ModalEditarPedido {...props} pedido={deMas()} canSustituirRegalo canCambiarRegaloDeProducto />)
    expect(await screen.findByRole('button', { name: 'Cambiar o regalar más' })).toBeInTheDocument()
    unmount()
    render(<ModalEditarPedido {...props} isAdmin={false} pedido={deMas()} canSustituirRegalo />)
    expect(await screen.findByRole('button', { name: 'Cambiar regalo' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cambiar o regalar más' })).not.toBeInTheDocument()
  })
})

describe('ModalEditarPedido — regalo sustituido por valor (#965)', () => {
  it('un regalo cambiado por valor se muestra con su cantidad y no se marca modificado', async () => {
    estado.sustituciones = [sustA_P]
    const user = userEvent.setup()
    const onSaveItems = vi.fn().mockResolvedValue(undefined)
    render(<ModalEditarPedido {...props} pedido={pedidoSustituido()} onSaveItems={onSaveItems} />)
    await waitFor(() => expect(screen.getByText('Producto 1')).toBeInTheDocument())

    // La fila del regalo muestra 19 de Placer 500, no 6.
    expect.soft(nombreRegalo()).toBe('Placer 500')
    expect.soft(textoRegalo()).toMatch(/^REGALO x19/)

    // Sin tocar nada no hay nada que guardar en items.
    expect.soft(screen.queryByText('Modificado')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Guardar/ }))
    await waitFor(() => expect(props.onSave).toHaveBeenCalledTimes(1))
    expect(onSaveItems).not.toHaveBeenCalled()
  })

  it('al cambiar la venta, el regalo sustituido acompaña a la promo y viaja con el producto original', async () => {
    estado.sustituciones = [sustA_P]
    const user = userEvent.setup()
    const onSaveItems = vi.fn().mockResolvedValue(undefined)
    render(<ModalEditarPedido {...props} pedido={pedidoSustituido()} onSaveItems={onSaveItems} />)
    await waitFor(() => expect(screen.getByText('Producto 1')).toBeInTheDocument())

    cambiarVentaA(20)

    // 12 * 19 / 6 = 38 de Placer 500 en pantalla.
    expect.soft(nombreRegalo()).toBe('Placer 500')
    expect.soft(textoRegalo()).toMatch(/^REGALO x38/)

    await user.click(await screen.findByRole('button', { name: 'Guardar Todo' }))
    await waitFor(() => expect(onSaveItems).toHaveBeenCalledTimes(1))

    const enviados = onSaveItems.mock.calls[0][0] as Array<Record<string, unknown>>
    const bonifs = enviados.filter(i => i.esBonificacion)
    expect(bonifs).toHaveLength(1)
    expect(bonifs[0]).toEqual(expect.objectContaining({
      productoId: '81', cantidad: 12, esBonificacion: true, promocionId: '13',
    }))
    expect(bonifs.some(i => i.productoId === '125')).toBe(false)
  })

  it('una cadena A→P→Q viaja con la raíz', async () => {
    // Orden DESC por id (#1051): la más nueva primero.
    estado.sustituciones = [
      {
        id: 2, promocion_id: '13', producto_original_id: '125', producto_sustituto_id: '126',
        cantidad_original: 19, cantidad_sustituta: 19, reparto_id: null, cadena_id: CADENA,
        created_at: '2026-10-02T10:00:00Z',
      },
      sustA_P,
    ]
    const pedido = pedidoConRegalo({
      producto_id: '126', cantidad: 19,
      descripcion_regalo: '2 Botellas [Sustituido por: Placer 1L]',
      regalo_cadena_id: CADENA,
      producto: { nombre: 'Placer 1L' },
    })
    const user = userEvent.setup()
    const onSaveItems = vi.fn().mockResolvedValue(undefined)
    render(<ModalEditarPedido {...props} pedido={pedido} onSaveItems={onSaveItems} />)
    await waitFor(() => expect(screen.getByText('Producto 1')).toBeInTheDocument())

    cambiarVentaA(20)

    expect.soft(nombreRegalo()).toBe('Placer 1L')
    expect.soft(textoRegalo()).toMatch(/^REGALO x38/)

    await user.click(await screen.findByRole('button', { name: 'Guardar Todo' }))
    await waitFor(() => expect(onSaveItems).toHaveBeenCalledTimes(1))

    const enviados = onSaveItems.mock.calls[0][0] as Array<Record<string, unknown>>
    const bonifs = enviados.filter(i => i.esBonificacion)
    expect(bonifs).toHaveLength(1)
    expect(bonifs[0]).toEqual(expect.objectContaining({
      productoId: '81', cantidad: 12, esBonificacion: true, promocionId: '13',
    }))
    expect(bonifs.some(i => i.productoId === '125' || i.productoId === '126')).toBe(false)
  })

  it('guarda de regresión: un regalo elegido al crear (sin sustituciones) conserva el producto y sigue la cantidad de la promo', async () => {
    estado.sustituciones = []
    const pedido = pedidoConRegalo({
      producto_id: '90', cantidad: 6,
      descripcion_regalo: null,
      producto: { nombre: 'Manaos Uva 3L' },
    })
    const user = userEvent.setup()
    const onSaveItems = vi.fn().mockResolvedValue(undefined)
    render(<ModalEditarPedido {...props} pedido={pedido} onSaveItems={onSaveItems} />)
    await waitFor(() => expect(screen.getByText('Producto 1')).toBeInTheDocument())

    cambiarVentaA(20)

    expect(nombreRegalo()).toBe('Manaos Uva 3L')
    expect(textoRegalo()).toMatch(/^REGALO x12/)

    await user.click(await screen.findByRole('button', { name: 'Guardar Todo' }))
    await waitFor(() => expect(onSaveItems).toHaveBeenCalledTimes(1))

    const enviados = onSaveItems.mock.calls[0][0] as Array<Record<string, unknown>>
    const bonifs = enviados.filter(i => i.esBonificacion)
    expect(bonifs).toHaveLength(1)
    expect(bonifs[0]).toEqual(expect.objectContaining({
      productoId: '90', cantidad: 12, esBonificacion: true, promocionId: '13',
    }))
  })
})
