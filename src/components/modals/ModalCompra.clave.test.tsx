/**
 * 07-4: la misma compra no se guarda dos veces. La compra viaja con la clave del formulario
 * (`clave`), que depende de lo cargado y vive en el teléfono junto con el borrador: reintentar lo
 * mismo —con el modal abierto, después de cerrarlo o después de recargar la página— lleva la misma
 * clave, y el server devuelve la compra ya guardada. Otro contenido es otra compra, con otra clave.
 *
 * El `onSave` de acá hace de red: cuando «se corta», no se sabe si la compra entró.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ProductoDB, ProveedorDBExtended } from '../../types'

vi.mock('../../lib/supabase', () => ({
  supabase: {
    storage: { from: vi.fn() },
    rpc: vi.fn(),
    from: vi.fn(),
    auth: {
      getSession: vi.fn(() => Promise.resolve({ data: { session: null } })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
  },
  setSucursalHeader: vi.fn(),
  getSucursalHeader: vi.fn(() => null),
}))

const mismaFactura = vi.fn((_criterio: { proveedorId: string | null; numeroFactura: string }) => ({ data: [] as unknown[] }))

/** La compra anterior de cada producto: `undefined` mientras la consulta no contesta (o si falló). */
let costosAnteriores: Map<string, unknown> | undefined
/** Los cargos de la última compra del proveedor; `undefined` mientras la consulta no contesta. */
let plantilla: { cargos: unknown[] } | undefined
/** Las unidades por pallet de cada producto: la ficha de la sucursal. */
let ficha: Record<string, Record<string, number>> = {}

vi.mock('../../hooks/queries/useComprasQuery', () => ({
  useCargosPlantillaProveedorQuery: () => ({ data: plantilla ?? null, isLoading: false, isSuccess: plantilla !== undefined }),
  useCostosAnterioresQuery: () => ({ data: costosAnteriores }),
  useComprasMismaFacturaQuery: (criterio: { proveedorId: string | null; numeroFactura: string }) => mismaFactura(criterio),
}))
vi.mock('../../hooks/queries/useCargosCatalogoQuery', () => {
  const conceptos: unknown[] = [], medidas = [{ id: 'pallet', nombre: 'Pallet', medidaBaseId: null, activo: true }]
  return {
    useCargoConceptosQuery: () => ({ data: conceptos }),
    useCargoMedidasQuery: () => ({ data: medidas }),
    useProductoMedidasQuery: () => ({ data: ficha }),
  }
})
vi.mock('../../hooks/queries/useImpuestosInternosQuery', () => ({
  useCatalogoIIQuery: () => ({ data: { encuadres: [], alicuotas: [] } }),
}))
vi.mock('./ModalProveedor', () => ({ default: () => null }))
vi.mock('./ModalImportarCompra', () => ({ default: () => null }))
vi.mock('../../hooks/queries/useEscaneoQuery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../hooks/queries/useEscaneoQuery')>()),
  useCandidatosEscaneoQuery: () => ({ data: undefined, isLoading: false }),
}))

import ModalCompra, { type ModalCompraProps } from './ModalCompra'
import { claveBorradorCompra, serializarBorrador } from '../../utils/borradorCompra'
import { compraReducer, initialState } from './ModalCompra.reducer'
import { ErrorDeSupabase } from '../../utils/errorDeSupabase'
import { ErrorCompraYaEntro } from '../../utils/claveCompra'

const PRODUCTOS = [
  { id: 'p1', nombre: 'Aceite Girasol 900ml', codigo: 'ACE900', stock: 12, costo_sin_iva: 100, impuestos_internos: 0, porcentaje_iva: 21, condicion_iva: 'gravado' },
] as unknown as ProductoDB[]
const PROVEEDORES = [{ id: 'prov-1', nombre: 'Proveedor Uno', cuit: '30-11111111-1' }] as unknown as ProveedorDBExtended[]

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CORTE = 'Sin conexión: no se pudo confirmar el registro de la compra.'
const SIN_SESION = 'Tu sesión venció: volvé a entrar.'
const YA_ENTRO = 'Esta compra ya había quedado cargada: ahora es la #300.'
const RECHAZO = 'El subtotal no coincide con la suma de los renglones.'
const BORRADOR = claveBorradorCompra(1, 'u1')

type OnSave = NonNullable<ModalCompraProps['onSave']>
type User = ReturnType<typeof userEvent.setup>

/** Las claves con las que viajó cada intento, en orden. */
let claves: unknown[] = []
/** Lo que había en el teléfono en el momento de cada envío: lo que queda si la página se cae ahí. */
let telefonoAlEnviar: Array<Record<string, string>> = []

function telefono(): Record<string, string> {
  const ls = window.localStorage
  return Object.fromEntries(Array.from({ length: ls.length }, (_, i) => ls.key(i) as string).map(k => [k, ls.getItem(k) as string]))
}

/** Abre el modal. `red` dice cómo termina cada intento, en orden; sin más, sale bien. */
function abrir(...red: Array<'corte' | 'colgado' | 'rechazo' | 'sesion' | 'yaEntro'>) {
  const onSave = vi.fn<OnSave>((compra) => {
    claves.push((compra as unknown as { clave?: unknown }).clave)
    telefonoAlEnviar.push(telefono())
    const como = red.shift()
    if (como === 'corte') return Promise.reject(new ErrorDeSupabase(CORTE, null, true))
    if (como === 'sesion') return Promise.reject(new ErrorDeSupabase(SIN_SESION, null, false))
    if (como === 'yaEntro') return Promise.reject(new ErrorCompraYaEntro(YA_ENTRO))
    if (como === 'rechazo') return Promise.reject(new Error(RECHAZO))
    if (como === 'colgado') return new Promise<void>(() => {})
    return Promise.resolve()
  })
  const onClose = vi.fn()
  const utils = render(
    <ModalCompra
      productos={PRODUCTOS} proveedores={PROVEEDORES} onSave={onSave} onClose={onClose}
      onCrearProveedor={vi.fn()} sucursalId={1} usuarioId="u1"
    />,
  )
  return { ...utils, onSave, onClose, user: userEvent.setup({ advanceTimers: vi.advanceTimersByTime }) }
}

function ponerNumero(valor: string) {
  const campo = screen.getByPlaceholderText('Ej: 0001-00012345')
  fireEvent.change(campo, { target: { value: valor } })
  fireEvent.blur(campo)
  expect(campo).toHaveValue(valor)
}
const botonRegistrar = () => screen.getByRole('button', { name: /registrar compra/i })

async function cargarCompra(user: User) {
  await user.type(screen.getByRole('combobox', { name: 'Proveedor de la factura' }), 'uno{Enter}')
  ponerNumero('0001-00001234')
  await user.click(screen.getByPlaceholderText('Buscar producto por nombre o codigo...'))
  await user.click(screen.getByRole('button', { name: /Aceite Girasol 900ml/ }))
  // El borrador se guarda solo a los 800 ms.
  act(() => { vi.advanceTimersByTime(1000) })
}

/** Aprieta Registrar y espera a que termine el intento cortado. */
async function registrarYSeCorta(user: User) {
  const antes = claves.length
  await user.click(botonRegistrar())
  await waitFor(() => expect(claves).toHaveLength(antes + 1))
  await screen.findByText(CORTE)
  await waitFor(() => expect(botonRegistrar()).toBeEnabled())
}

async function registrarBien(user: User, onClose: ReturnType<typeof vi.fn>) {
  await user.click(botonRegistrar())
  await waitFor(() => expect(onClose).toHaveBeenCalled())
}

/** Vuelve a dibujar el modal, como cuando contesta una consulta, sin que cambie lo cargado. */
function redibujar() {
  ponerNumero('0001-00001235')
  ponerNumero('0001-00001234')
}

const retomar = (user: User) => user.click(screen.getByRole('button', { name: /Retomar borrador/ }))

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  window.localStorage.clear()
  claves = []
  telefonoAlEnviar = []
  mismaFactura.mockImplementation(() => ({ data: [] }))
  costosAnteriores = undefined
  plantilla = undefined
  ficha = {}
})
afterEach(() => { vi.useRealTimers() })

describe('la clave de la compra, con el modal abierto', () => {
  it('la compra viaja con una clave', async () => {
    const { user, onClose } = abrir()
    await cargarCompra(user)
    await registrarBien(user, onClose)
    expect(claves).toEqual([expect.stringMatching(UUID)])
  })

  it('se corta y se reintenta lo mismo: la misma clave', async () => {
    const { user, onClose } = abrir('corte')
    await cargarCompra(user)
    await registrarYSeCorta(user)
    await registrarBien(user, onClose)
    expect(claves).toEqual([expect.stringMatching(UUID), claves[0]])
  })

  it('se corta y se cambia algo de la compra: otra clave', async () => {
    const { user, onClose } = abrir('corte')
    await cargarCompra(user)
    await registrarYSeCorta(user)
    ponerNumero('0001-00001235')
    await registrarBien(user, onClose)
    expect(claves).toEqual([expect.stringMatching(UUID), expect.stringMatching(UUID)])
    expect(claves[1]).not.toBe(claves[0])
  })

  it('se corta, se cambia algo y se vuelve a dejar como estaba: la clave del primer intento', async () => {
    const { user, onClose } = abrir('corte')
    await cargarCompra(user)
    await registrarYSeCorta(user)
    ponerNumero('0001-00001235')
    ponerNumero('0001-00001234')
    await registrarBien(user, onClose)
    expect(claves).toEqual([expect.stringMatching(UUID), claves[0]])
  })
})

describe('la clave vive con el borrador', () => {
  it('la página se cae mientras se guarda: al volver y retomar, la misma clave', async () => {
    const antes = abrir('colgado')
    await cargarCompra(antes.user)
    await antes.user.click(botonRegistrar())
    await waitFor(() => expect(claves).toHaveLength(1))
    antes.unmount()
    // Vuelve a abrir la app: el teléfono tiene lo que había al apretar Registrar, nada de después.
    window.localStorage.clear()
    Object.entries(telefonoAlEnviar[0]).forEach(([k, v]) => window.localStorage.setItem(k, v))

    const { user, onClose } = abrir()
    await retomar(user)
    await registrarBien(user, onClose)
    expect(claves).toEqual([expect.stringMatching(UUID), claves[0]])
  })

  it('se corta, se cierra el modal y se retoma: la misma clave', async () => {
    const antes = abrir('corte')
    await cargarCompra(antes.user)
    await registrarYSeCorta(antes.user)
    antes.unmount()

    const { user, onClose } = abrir()
    await retomar(user)
    await registrarBien(user, onClose)
    expect(claves).toEqual([expect.stringMatching(UUID), claves[0]])
  })

  it('se retoma y se cambia algo: otra clave', async () => {
    const antes = abrir('corte')
    await cargarCompra(antes.user)
    await registrarYSeCorta(antes.user)
    antes.unmount()

    const { user, onClose } = abrir()
    await retomar(user)
    ponerNumero('0001-00001235')
    await registrarBien(user, onClose)
    expect(claves).toEqual([expect.stringMatching(UUID), expect.stringMatching(UUID)])
    expect(claves[1]).not.toBe(claves[0])
  })

  it('un borrador de la versión de hoy, sin clave, se retoma y se registra', async () => {
    const estado = [
      { type: 'SET_PROVEEDOR_ID', payload: 'prov-1' },
      { type: 'SET_NUMERO_FACTURA', payload: '0001-00001234' },
      { type: 'AGREGAR_ITEM', payload: PRODUCTOS[0] },
    ].reduce((s, a) => compraReducer(s, a as Parameters<typeof compraReducer>[1]), initialState)
    const guardado = JSON.parse(serializarBorrador(estado, new Date(2026, 9, 3, 14, 20))) as { version: number; estado: Record<string, unknown> }
    // La versión va escrita acá: es la de los borradores que ya están en los teléfonos.
    guardado.version = 3
    window.localStorage.setItem(BORRADOR, JSON.stringify(guardado))

    const { user, onSave, onClose } = abrir()
    await retomar(user)
    await registrarBien(user, onClose)
    expect(onSave.mock.calls[0][0]).toMatchObject({ proveedorId: 'prov-1', numeroFactura: '0001-00001234', items: [{ productoId: 'p1' }] })
  })
})

describe('dos compras iguales a propósito', () => {
  it('la segunda lleva otra clave, avisa que el número ya está cargado y se registra igual', async () => {
    const primera = abrir()
    await cargarCompra(primera.user)
    await registrarBien(primera.user, primera.onClose)
    primera.unmount()

    mismaFactura.mockImplementation(({ numeroFactura }) => ({
      data: numeroFactura === '0001-00001234'
        ? [{ id: '304', numeroFactura: '0001-00001234', fechaCompra: '2026-10-01', total: 121 }]
        : [],
    }))
    const segunda = abrir()
    await cargarCompra(segunda.user)
    expect(screen.getByText(/Ya hay una compra con este número/)).toBeInTheDocument()
    await registrarBien(segunda.user, segunda.onClose)

    expect(claves).toEqual([expect.stringMatching(UUID), expect.stringMatching(UUID)])
    expect(claves[1]).not.toBe(claves[0])
  })
})

describe('mientras se guarda', () => {
  it('Registrar queda apagado hasta que el intento termina', async () => {
    const { user, onSave } = abrir('colgado')
    await cargarCompra(user)
    await user.click(botonRegistrar())
    const boton = await screen.findByRole('button', { name: /registrando/i })
    expect(boton).toBeDisabled()
    await user.click(boton)
    expect(onSave).toHaveBeenCalledTimes(1)
  })
})

// Decisión del dueño (22/12): si se corta y se cambia algo antes de reintentar, avisa y no frena.
describe('el aviso de que el intento anterior pudo haber entrado', () => {
  const aviso = () => screen.queryByText(/El intento anterior pudo haber entrado/)

  it('se corta y se cambia algo: avisa, no frena, y se va si se deja como estaba', async () => {
    const { user, onClose } = abrir('corte')
    await cargarCompra(user)
    expect(aviso()).toBeNull()
    await registrarYSeCorta(user)
    expect(aviso()).toBeNull()
    ponerNumero('0001-00001235')
    expect(aviso()).toBeInTheDocument()
    ponerNumero('0001-00001234')
    expect(aviso()).toBeNull()
    ponerNumero('0001-00001235')
    await registrarBien(user, onClose)
    expect(claves).toHaveLength(2)
  })

  it('la página se cae mientras guarda, se retoma y se cambia algo: avisa', async () => {
    const antes = abrir('colgado')
    await cargarCompra(antes.user)
    await antes.user.click(botonRegistrar())
    await waitFor(() => expect(claves).toHaveLength(1))
    antes.unmount()

    const { user } = abrir()
    await retomar(user)
    expect(aviso()).toBeNull()
    ponerNumero('0001-00001235')
    expect(aviso()).toBeInTheDocument()
  })

  it('se corta, y el reintento no llega a la compra (sesión vencida): sigue en duda, y avisa', async () => {
    const { user } = abrir('corte', 'sesion')
    await cargarCompra(user)
    await registrarYSeCorta(user)
    await user.click(botonRegistrar())
    await screen.findByText(SIN_SESION)
    ponerNumero('0001-00001235')
    expect(aviso()).toBeInTheDocument()
  })

  it('la base dice que ya había entrado (con otro proveedor) y se cambia algo: avisa', async () => {
    const { user } = abrir('corte', 'yaEntro')
    await cargarCompra(user)
    await registrarYSeCorta(user)
    await user.click(botonRegistrar())
    await screen.findByText(YA_ENTRO)
    ponerNumero('0001-00001235')
    expect(aviso()).toBeInTheDocument()
  })

  it('la base la rechazó (no entró) y se corrige: no avisa', async () => {
    const { user } = abrir('rechazo')
    await cargarCompra(user)
    await user.click(botonRegistrar())
    await screen.findByText(RECHAZO)
    ponerNumero('0001-00001235')
    expect(aviso()).toBeNull()
  })
})

// La compra anterior del producto tenía el 10 % de bonificación: el renglón, que nació en 100 sin
// bonificar, pasa a 111,11 con el 10 % cuando la consulta contesta. Es el mismo costo y otra huella.
describe('la bonificación de la compra anterior, que llega tarde', () => {
  const llega = () => {
    costosAnteriores = new Map([['p1', {
      compraId: '90', fechaCompra: '2026-09-01', costoRealUnitario: 100, tipoFactura: 'FC', costoUnitario: 111.11, bonificacion: 10,
    }]])
  }
  const renglon = (onSave: ReturnType<typeof abrir>['onSave'], intento: number) => {
    const { costoUnitario, bonificacion } = onSave.mock.calls[intento][0].items[0]
    return { costoUnitario, bonificacion }
  }
  it('sin ningún intento, se aplica', async () => {
    const { user, onSave, onClose } = abrir()
    await cargarCompra(user)
    llega()
    redibujar()
    await registrarBien(user, onClose)
    expect(renglon(onSave, 0)).toEqual({ costoUnitario: 111.11, bonificacion: 10 })
  })

  it('después de un corte no cambia el renglón: el reintento lleva la misma clave', async () => {
    const { user, onSave, onClose } = abrir('corte')
    await cargarCompra(user)
    await registrarYSeCorta(user)
    llega()
    redibujar()
    await registrarBien(user, onClose)
    expect(renglon(onSave, 1)).toEqual({ costoUnitario: 100, bonificacion: 0 })
    expect(claves).toEqual([expect.stringMatching(UUID), claves[0]])
  })

  it('al retomar el borrador de un intento cortado, tampoco: la misma clave', async () => {
    const antes = abrir('corte')
    await cargarCompra(antes.user)
    await registrarYSeCorta(antes.user)
    antes.unmount()

    const { user, onSave, onClose } = abrir()
    await retomar(user)
    llega()
    redibujar()
    await registrarBien(user, onClose)
    expect(renglon(onSave, 0)).toEqual({ costoUnitario: 100, bonificacion: 0 })
    expect(claves).toEqual([expect.stringMatching(UUID), claves[0]])
  })

  it('llega mientras se guarda y el intento se rechaza: recién ahí se aplica', async () => {
    const { user, onSave, onClose } = abrir('rechazo')
    await cargarCompra(user)
    llega()
    await user.click(botonRegistrar())
    await screen.findByText(RECHAZO)
    await registrarBien(user, onClose)
    expect(renglon(onSave, 1)).toEqual({ costoUnitario: 111.11, bonificacion: 10 })
  })
})

// Un flete que se reparte por pallet pesa según las unidades por pallet de la ficha: si la ficha
// cambia, cambia el reparto, que es parte de la compra.
describe('la ficha de medidas que cambia después de un intento', () => {
  /** Deja en el teléfono una compra con un flete por pallet, armada con la ficha de ahora. */
  const dejarBorradorConFlete = () => {
    const estado = [
      { type: 'SET_MEDIDAS_REFERENCIA', payload: { bases: { pallet: null }, ficha } },
      { type: 'SET_PROVEEDOR_ID', payload: 'prov-1' },
      { type: 'SET_NUMERO_FACTURA', payload: '0001-00001234' },
      { type: 'AGREGAR_ITEM', payload: PRODUCTOS[0] },
      { type: 'AGREGAR_CARGO' },
      { type: 'ACTUALIZAR_CARGO', payload: { id: 1, cambios: { concepto: 'Flete', monto: 300, baseProrrateo: 'medida', medidaId: 'pallet' } } },
    ].reduce((s, a) => compraReducer(s, a as Parameters<typeof compraReducer>[1]), initialState)
    window.localStorage.setItem(BORRADOR, serializarBorrador(estado, new Date(2026, 9, 3, 14, 20)))
  }
  const peso = (onSave: ReturnType<typeof abrir>['onSave'], intento: number) =>
    Object.values(onSave.mock.calls[intento][0].cargos?.[0].pesos ?? {})

  beforeEach(() => {
    ficha = { p1: { pallet: 120 } }
    dejarBorradorConFlete()
  })

  it('sin ningún intento, el reparto sigue a la ficha', async () => {
    const { user, onSave, onClose } = abrir()
    await retomar(user)
    ficha = { p1: { pallet: 100 } }
    redibujar()
    await registrarBien(user, onClose)
    expect(peso(onSave, 0)).toEqual([expect.closeTo(1 / 100, 4)])
  })

  it('después de un corte, con el formulario abierto: el mismo reparto y la misma clave', async () => {
    const { user, onSave, onClose } = abrir('corte')
    await retomar(user)
    await registrarYSeCorta(user)
    ficha = { p1: { pallet: 100 } }
    redibujar()
    await registrarBien(user, onClose)
    expect(peso(onSave, 1)).toEqual([expect.closeTo(1 / 120, 4)])
    expect(claves).toEqual([expect.stringMatching(UUID), claves[0]])
  })

  it('al retomar el borrador de un intento cortado: el mismo reparto y la misma clave', async () => {
    const antes = abrir('corte')
    await retomar(antes.user)
    await registrarYSeCorta(antes.user)
    antes.unmount()

    ficha = { p1: { pallet: 100 } }
    const { user, onSave, onClose } = abrir()
    await retomar(user)
    redibujar()
    await registrarBien(user, onClose)
    expect(peso(onSave, 0)).toEqual([expect.closeTo(1 / 120, 4)])
    expect(claves).toEqual([expect.stringMatching(UUID), claves[0]])
  })
})

describe('los cargos de la última compra del proveedor, que llegan tarde', () => {
  const llega = () => {
    plantilla = { cargos: [{
      concepto: 'Flete habitual', condicionIva: 'gravado', enFactura: true, prorrateaAlCosto: true, afectaBaseII: false,
      baseProrrateo: 'unidades', conceptoId: null, medidaId: null, pesosPorProducto: { p1: 1 },
    }] }
  }
  const preguntaSinMonto = () => screen.queryByText(/Flete habitual sin monto: ¿quitar\?/)

  it('sin ningún intento, se agregan y se pregunta por el que quedó sin monto', async () => {
    const { user, onSave } = abrir()
    await cargarCompra(user)
    llega()
    redibujar()
    await user.click(botonRegistrar())
    expect(preguntaSinMonto()).toBeInTheDocument()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('después de un corte no aparecen: ni aviso, ni pregunta, y la misma clave', async () => {
    const { user, onSave, onClose } = abrir('corte')
    await cargarCompra(user)
    await registrarYSeCorta(user)
    llega()
    redibujar()
    expect(screen.queryByText(/El intento anterior pudo haber entrado/)).toBeNull()
    await user.click(botonRegistrar())
    expect(preguntaSinMonto()).toBeNull()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(onSave.mock.calls[1][0].cargos).toEqual([])
    expect(claves).toEqual([expect.stringMatching(UUID), claves[0]])
  })
})

describe('Cancelar mientras se guarda', () => {
  it('queda apagado mientras no se sabe cómo terminó', async () => {
    const { user } = abrir('colgado')
    await cargarCompra(user)
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeEnabled()
    await user.click(botonRegistrar())
    await waitFor(() => expect(claves).toHaveLength(1))
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
  })

  it('si el intento se cortó, Cancelar vuelve', async () => {
    const { user } = abrir('corte')
    await cargarCompra(user)
    await registrarYSeCorta(user)
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeEnabled()
  })
})
