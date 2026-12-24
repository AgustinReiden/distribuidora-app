/**
 * El buscador de productos de la compra (07-7): encuentra sin tildes y con las palabras en cualquier
 * orden, dice cuántos quedaron afuera del tope y Enter agrega el primero y lleva a su cantidad, sin
 * guardar nunca la compra.
 *
 * Datos sintéticos.
 */
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ProductoDB, ProveedorDBExtended } from '../../types'

vi.mock('../../lib/supabase', () => ({
  supabase: { storage: { from: vi.fn() }, rpc: vi.fn(), from: vi.fn() },
  setSucursalHeader: vi.fn(),
  getSucursalHeader: vi.fn(() => null),
}))
vi.mock('../../hooks/queries/useComprasQuery', () => ({
  useCargosPlantillaProveedorQuery: () => ({ data: null, isSuccess: true }),
  useCostosAnterioresQuery: () => ({ data: undefined }),
  useComprasMismaFacturaQuery: () => ({ data: [] }),
}))
vi.mock('../../hooks/queries/useCargosCatalogoQuery', () => {
  const medidas: unknown[] = [], ficha = {}, conceptos: unknown[] = []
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

type OnSave = NonNullable<ModalCompraProps['onSave']>
type Usuario = ReturnType<typeof userEvent.setup>

const base = { stock: 0, costo_sin_iva: 100, impuestos_internos: 0, porcentaje_iva: 21, condicion_iva: 'gravado' }
const PRODUCTOS = [
  { ...base, id: 'p1', nombre: 'Azúcar Ledesma 1kg', codigo: 'AZ1' },
  { ...base, id: 'p2', nombre: 'Manaos Cola 3L', codigo: 'MC3000' },
  // 1:12: la factura dice cajas y el stock son unidades.
  { ...base, id: 'p3', nombre: 'Agua de prueba', codigo: 'AG1', compra_unidades_factura: 1, compra_unidades_stock: 12, compra_etiqueta: 'caja' },
] as unknown as ProductoDB[]
const MUCHOS = Array.from({ length: 13 }, (_, i) => ({ ...base, id: `g${i}`, nombre: `Galletita ${i + 1}`, codigo: `GA${i}` })) as unknown as ProductoDB[]
const PROVEEDORES = [{ id: 'prov-1', nombre: 'Proveedor de prueba', cuit: null }] as unknown as ProveedorDBExtended[]

function renderModal(productos: ProductoDB[] = PRODUCTOS) {
  const onSave: Mock<OnSave> = vi.fn<OnSave>(() => Promise.resolve())
  render(<ModalCompra productos={productos} proveedores={PROVEEDORES} onSave={onSave} onClose={vi.fn()} />)
  return { onSave, user: userEvent.setup() }
}

const buscador = (): HTMLElement => screen.getByPlaceholderText('Buscar producto por nombre o codigo...')
/** Los resultados de la lista: cada botón dice el stock del producto. */
const resultados = (): HTMLElement[] => screen.queryAllByRole('button', { name: /Stock: / })
const cantidades = (nombre: string): HTMLInputElement[] =>
  screen.queryAllByLabelText(new RegExp(`^Cantidad de ${nombre}`)) as HTMLInputElement[]

async function elegirProveedor(user: Usuario) {
  const combo = screen.getByRole('combobox', { name: 'Proveedor de la factura' })
  await user.click(combo)
  await user.type(combo, 'Proveedor')
  await user.click(within(screen.getByRole('listbox', { name: 'Proveedor de la factura' })).getByRole('option', { name: /Proveedor de prueba/ }))
}

beforeEach(() => localStorage.clear())

describe('ModalCompra — qué encuentra el buscador (07-7)', () => {
  it.each([
    ['Manaos Cola', 'Manaos Cola 3L'],
    ['cola manaos', 'Manaos Cola 3L'],
    ['manaos 3l', 'Manaos Cola 3L'],
    ['azucar', 'Azúcar Ledesma 1kg'],
    ['azúcar', 'Azúcar Ledesma 1kg'],
    ['MC3000', 'Manaos Cola 3L'],
  ])('«%s»', async (consulta, nombre) => {
    const { user } = renderModal()
    await user.type(buscador(), consulta)

    expect(resultados()).toHaveLength(1)
    expect(resultados()[0]).toHaveTextContent(nombre)
  })

  it('con más de diez coincidencias muestra diez y dice cuántas quedaron afuera', async () => {
    const { user } = renderModal(MUCHOS)
    await user.type(buscador(), 'galletita')

    expect(resultados()).toHaveLength(10)
    expect(screen.getByText('Hay 3 más, seguí escribiendo')).toBeInTheDocument()
  })

  it('el aviso se ve sin bajar la lista y se anuncia', async () => {
    const { user } = renderModal(MUCHOS)
    await user.type(buscador(), 'galletita')

    const aviso = screen.getByText('Hay 3 más, seguí escribiendo')
    expect(aviso).toHaveAttribute('aria-live', 'polite')
    // Fuera de la caja que se desplaza: ahí adentro quedaba al fondo, debajo de diez resultados.
    expect(resultados()[0].parentElement).not.toContainElement(aviso)
  })

  it('con la búsqueda vacía muestra los diez primeros sin aviso', async () => {
    const { user } = renderModal(MUCHOS)
    await user.click(buscador())

    expect(resultados()).toHaveLength(10)
    expect(screen.queryByText(/seguí escribiendo/)).toBeNull()
  })
})

describe('ModalCompra — Enter en el buscador (07-7)', () => {
  it('agrega el primero, lleva a su cantidad seleccionada y no guarda la compra', async () => {
    const { onSave, user } = renderModal()
    await elegirProveedor(user)
    await user.type(buscador(), 'cola manaos{Enter}')

    const [campo] = cantidades('Manaos Cola 3L')
    expect(campo).toHaveFocus()
    expect([campo.selectionStart, campo.selectionEnd]).toEqual([0, campo.value.length])
    expect(buscador()).toHaveValue('')

    await user.keyboard('12{Enter}')
    expect(campo).toHaveValue('12')
    expect(onSave).not.toHaveBeenCalled()
  })

  // Enter agrega sin preguntar: el primero tiene que ser el del tamaño que se escribió.
  const conNombres = (...nombres: Array<[string, string]>) =>
    nombres.map(([nombre, codigo], i) => ({ ...base, id: `n${i}`, nombre, codigo })) as unknown as ProductoDB[]

  it.each([
    ['cola 2.5', conNombres(['COCA COLA 2.25 LT X 6', 'A'], ['COCA COLA 2.5 LT X 6', 'B']), 'COCA COLA 2.5 LT X 6'],
    ['arroz 12', conNombres(['Arroz 1 kg x 2', 'A'], ['Arroz 500 g x 12', 'B']), 'Arroz 500 g x 12'],
    ['manaos 1.5', conNombres(['Manaos Cola 3L', '7791500000'], ['Manaos Cola 1.5 L', 'B']), 'Manaos Cola 1.5 L'],
    ['soda 2.25', conNombres(['Soda 2,25 L', 'A']), 'Soda 2,25 L'],
  ])('«%s» + Enter agrega el que lo dice', async (consulta, productos, nombre) => {
    const { user } = renderModal(productos)
    await user.type(buscador(), `${consulta}{Enter}`)

    expect(cantidades(nombre)[0]).toHaveFocus()
    // Un renglón solo, el de ése.
    expect(new Set(cantidades('').map(c => c.getAttribute('aria-label'))).size).toBe(1)
  })

  it('si sólo hay otro tamaño, no lo ofrece y Enter no agrega nada', async () => {
    const { user } = renderModal(conNombres(['COCA COLA 2.25 LT X 6', 'A']))
    await user.type(buscador(), 'cola 2.5{Enter}')

    expect(resultados()).toHaveLength(0)
    expect(screen.getByText('No hay productos agregados')).toBeInTheDocument()
  })

  it('si ya estaba, suma como el clic y el foco va a la cantidad de ese renglón', async () => {
    const { user } = renderModal()
    await user.type(buscador(), 'manaos{Enter}')
    await user.type(buscador(), 'azucar{Enter}')
    expect(cantidades('Azúcar Ledesma 1kg')[0]).toHaveFocus()

    await user.type(buscador(), 'manaos{Enter}')

    expect(cantidades('Manaos Cola 3L')[0]).toHaveFocus()
    expect(cantidades('Manaos Cola 3L')[0]).toHaveValue('2')
    expect(cantidades('Azúcar Ledesma 1kg')[0]).toHaveValue('1')
  })

  it('un renglón en la unidad de la factura: el foco va a la cantidad de la factura', async () => {
    const { user } = renderModal()
    await user.type(buscador(), 'agua{Enter}')

    const [campo] = cantidades('Agua de prueba')
    expect(campo).toHaveAccessibleName('Cantidad de Agua de prueba en la factura')
    expect(campo).toHaveFocus()
  })

  it.each([
    ['sin resultados', 'zzqq', {}],
    ['con la búsqueda vacía', '', {}],
    ['con sólo espacios', '   ', {}],
    ['componiendo texto', 'manaos', { isComposing: true }],
  ])('%s no agrega nada y el Enter no sigue al formulario', async (_caso, consulta, extra) => {
    const { onSave, user } = renderModal()
    await elegirProveedor(user)
    await user.click(buscador())
    if (consulta) await user.type(buscador(), consulta)

    const siguio = fireEvent.keyDown(buscador(), { key: 'Enter', ...extra })

    expect(siguio).toBe(false)
    expect(cantidades('')).toHaveLength(0)
    expect(screen.getByText('No hay productos agregados')).toBeInTheDocument()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('con la lista cerrada (Escape) no agrega lo que no se ve', async () => {
    const { user } = renderModal()
    await user.type(buscador(), 'manaos{Escape}{Enter}')

    expect(resultados()).toHaveLength(0)
    expect(screen.getByText('No hay productos agregados')).toBeInTheDocument()
  })
})
