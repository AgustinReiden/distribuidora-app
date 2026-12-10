/**
 * #1775, paquete 6: el Excel viene en la medida de la factura (decisión 2 del dueño). La razón es la
 * del paquete 3 (equivalencia del proveedor, si no la ficha, si no 1:1), o la de la columna
 * «Unidades por bulto». Lo que no da unidades enteras de stock va en rojo y no se importa.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import type { ProductoDB } from '../../types'
import type { CompraItemForm } from './ModalCompra.reducer'
import type { RazonCompra } from '../../utils/renglonUnidadCompra'
import { razonPorDefecto } from '../../utils/renglonUnidadCompra'

const filas = vi.hoisted(() => ({ actual: [] as Record<string, unknown>[] }))

vi.mock('../../utils/excel', () => ({
  readExcelFile: () => Promise.resolve(filas.actual),
}))

import ModalImportarCompra from './ModalImportarCompra'

const producto = (id: string, codigo: string, f: number | null = null, s: number | null = null, etiqueta: string | null = null) =>
  ({
    id, nombre: `Producto ${codigo}`, codigo, stock: 0, condicion_iva: 'gravado', porcentaje_iva: 21,
    compra_unidades_factura: f, compra_unidades_stock: s, compra_etiqueta: etiqueta,
  } as unknown as ProductoDB)

const PRODUCTOS = [
  producto('1', 'CAJA', 1, 12, 'caja'), // factura en cajas de 12, stock en unidades
  producto('2', 'SUELTA', 12, 1, 'unidad'), // factura en unidades, stock en cajas de 12
  producto('3', 'COMUN'),
]

async function subir(opciones: Partial<ComponentProps<typeof ModalImportarCompra>> = {}) {
  const onImportar = vi.fn<(items: CompraItemForm[]) => void>()
  const user = userEvent.setup()
  const vista = render(<ModalImportarCompra productos={PRODUCTOS} onImportar={onImportar} onClose={vi.fn()} {...opciones} />)
  const archivo = new File(['x'.repeat(200)], 'compra.xlsx', {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
  await user.upload(vista.container.querySelector('input[type="file"]') as HTMLInputElement, archivo)
  return { onImportar, user, ...vista }
}

async function importar(user: ReturnType<typeof userEvent.setup>, onImportar: ReturnType<typeof vi.fn>) {
  await user.click(await screen.findByRole('button', { name: /Importar \d+ items/ }))
  await waitFor(() => expect(onImportar).toHaveBeenCalledTimes(1))
  return onImportar.mock.calls[0][0] as CompraItemForm[]
}

describe('ModalImportarCompra · la unidad de la factura (#1775)', () => {
  beforeEach(() => { filas.actual = [] })

  it('un renglón 1:12: la cantidad y el precio son del papel y el stock sale convertido', async () => {
    filas.actual = [{ Codigo: 'CAJA', Cantidad: 2, Costo: 1000, Vencimiento: '01/10/2027' }]
    const { onImportar, user } = await subir()

    expect(await screen.findByText(/= 24 u de stock a/)).toBeInTheDocument()
    expect(screen.getByText(/2 cajas/)).toBeInTheDocument()

    const [item] = await importar(user, onImportar)
    expect(item).toMatchObject({
      razon: { unidadesFactura: 1, unidadesStock: 12, etiqueta: 'caja' },
      cantidadFactura: 2,
      precioFactura: 1000,
      cantidad: 24,
      costoUnitario: 83.333333,
    })
    // Los vencimientos van en unidades de stock.
    expect(item.vencimientos).toEqual([{ fecha: '2027-10-01', cantidad: 24 }])
  })

  it('un renglón 12:1: 24 unidades de la factura son 2 de stock', async () => {
    filas.actual = [{ Codigo: 'SUELTA', Cantidad: 24, Costo: '100,1234' }]
    const { onImportar, user } = await subir()

    const [item] = await importar(user, onImportar)
    expect(item).toMatchObject({
      razon: { unidadesFactura: 12, unidadesStock: 1, etiqueta: 'unidad' },
      cantidadFactura: 24,
      precioFactura: 100.1234,
      cantidad: 2,
      costoUnitario: 1201.4808,
    })
  })

  it('lo que no da unidades enteras va en rojo con su motivo y no se importa', async () => {
    filas.actual = [
      { Codigo: 'SUELTA', Cantidad: 13, Costo: 100 },
      { Codigo: 'COMUN', Cantidad: 3, Costo: 100 },
    ]
    const { onImportar, user } = await subir()

    const motivo = await screen.findByRole('alert')
    expect(motivo).toHaveTextContent(/Fila 2 \(SUELTA\): 13 unidades no dan unidades enteras de stock/)
    expect(motivo).toHaveTextContent(/Con 12 da 1 u/)
    expect(screen.getByRole('button', { name: /Importar 1 items/ })).toBeInTheDocument()

    const items = await importar(user, onImportar)
    expect(items.map(i => i.productoCodigo)).toEqual(['COMUN'])
    expect(items[0]).toMatchObject({ cantidad: 3, costoUnitario: 100 })
    expect(items[0].razon ?? null).toBeNull()
  })

  it('si ninguna fila da entero no hay nada que importar', async () => {
    filas.actual = [{ Codigo: 'SUELTA', Cantidad: 5, Costo: 100 }]
    await subir()
    expect(await screen.findByRole('alert')).toHaveTextContent(/Va de a 12/)
    expect(screen.queryByRole('button', { name: /Importar \d+ items/ })).not.toBeInTheDocument()
  })

  it('la equivalencia del proveedor pisa a la ficha', async () => {
    const delProveedor: RazonCompra = { unidadesFactura: 1, unidadesStock: 6, etiqueta: 'pack' }
    filas.actual = [{ Codigo: 'CAJA', Cantidad: 2, Costo: 600 }]
    const { onImportar, user } = await subir({
      razonInicial: p => razonPorDefecto([{ productoId: '1', razon: delProveedor }], p).razon,
    })

    const [item] = await importar(user, onImportar)
    expect(item).toMatchObject({ razon: delProveedor, cantidad: 12, costoUnitario: 100 })
  })

  it('#1786: un proveedor que dice 1:1 pisa la ficha de 1 caja = 12; uno sin dato, no', async () => {
    filas.actual = [{ Codigo: 'CAJA', Cantidad: 5, Costo: 100 }]
    const { onImportar, user } = await subir({
      razonInicial: p => razonPorDefecto([{ productoId: '1', razon: null, unoAUno: true }], p).razon,
    })
    const [item] = await importar(user, onImportar)
    expect(item).toMatchObject({ cantidad: 5, costoUnitario: 100 })
    expect(item.razon ?? null).toBeNull()

    cleanup()
    const otra = await subir({
      razonInicial: p => razonPorDefecto([{ productoId: '1', razon: null }], p).razon,
    })
    const [conFicha] = await importar(otra.user, otra.onImportar)
    expect(conFicha).toMatchObject({ cantidad: 60, cantidadFactura: 5, razon: { unidadesFactura: 1, unidadesStock: 12 } })
  })

  it('la columna «Unidades por bulto» pisa a las dos, también para decir 1:1, y no se toma como cantidad', async () => {
    filas.actual = [
      { Codigo: 'CAJA', 'Unidades por bulto': 24, Cantidad: 1, Costo: 2400 },
      { Codigo: 'SUELTA', 'Unidades por bulto': 1, Cantidad: 13, Costo: 100 },
      { Codigo: 'COMUN', 'Unidades por bulto': '', Cantidad: '', Costo: 100 },
    ]
    const { onImportar, user } = await subir()

    expect(await screen.findByText(/Fila 4 \(COMUN\): Cantidad vacia o invalida/)).toBeInTheDocument()
    const items = await importar(user, onImportar)
    expect(items.map(i => [i.productoCodigo, i.cantidad, i.costoUnitario, i.razon?.unidadesStock ?? null])).toEqual([
      ['CAJA', 24, 100, 24],
      ['SUELTA', 13, 100, null],
    ])
  })

  it('unas «Unidades por bulto» que no son un entero rechazan la fila', async () => {
    filas.actual = [
      { Codigo: 'CAJA', Cantidad: 1, Costo: 100, 'Unidades por bulto': '2,5' },
      { Codigo: 'COMUN', Cantidad: 1, Costo: 100, 'Unidades por bulto': 0 },
    ]
    await subir()
    expect(await screen.findByText(/Fila 2 \(CAJA\): las unidades por bulto «2,5»/)).toBeInTheDocument()
    expect(screen.getByText(/Fila 3 \(COMUN\): las unidades por bulto «0»/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Importar \d+ items/ })).not.toBeInTheDocument()
  })

  it('no deja importar mientras se buscan las unidades del proveedor', async () => {
    filas.actual = [{ Codigo: 'CAJA', Cantidad: 1, Costo: 100 }]
    await subir({ cargandoUnidades: true })
    expect(await screen.findByRole('button', { name: /Buscando unidades del proveedor/ })).toBeDisabled()
  })
})
