/**
 * #1775, paquete 3: el renglón de la carga de una compra en la unidad de la factura. Un producto
 * que se factura por caja de 12 (1:12) y uno que se factura por unidad y se stockea por caja de 12
 * (12:1): lo tipeado es el papel, el stock y el costo salen de la razón, lo que no da entero va en
 * rojo y no se registra (decisión 1), y «Recordar para este proveedor» nace sin marcar (decisión 3).
 *
 * Datos sintéticos.
 */
import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { CompraDBExtended, ProductoDB, ProveedorDBExtended } from '../../types'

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
// Las equivalencias del proveedor: la Gaseosa la factura por pack de 6 (manda sobre la ficha).
vi.mock('../../hooks/queries/useEscaneoQuery', async (importOriginal) => {
  const candidatos = {
    equivalencias: [
      { productoId: 'p3', codigoProveedor: null, descripcionNormalizada: 'gaseosa pack', razon: { unidadesFactura: 1, unidadesStock: 6, etiqueta: 'pack' } },
      // #1786: el Jugo lo factura por unidad (1 y 1 en la base) aunque la ficha diga caja de 12; el Vino
      // tiene una equivalencia «sin dato» (aprendida por el escaneo), que no opina.
      { productoId: 'p5', codigoProveedor: null, descripcionNormalizada: 'jugo unidad', razon: null, unoAUno: true },
      { productoId: 'p6', codigoProveedor: null, descripcionNormalizada: 'vino', razon: null },
    ],
    comprados: [],
  }
  return {
    ...(await importOriginal<typeof import('../../hooks/queries/useEscaneoQuery')>()),
    useCandidatosEscaneoQuery: (id: string | null) => ({ data: id ? candidatos : undefined, isLoading: false, isSuccess: !!id }),
  }
})

import ModalCompra, { type ModalCompraProps } from './ModalCompra'

type OnSave = NonNullable<ModalCompraProps['onSave']>
type OnGuardarEdicion = NonNullable<ModalCompraProps['onGuardarEdicion']>
type Usuario = ReturnType<typeof userEvent.setup>

const PRODUCTOS = [
  // 1:12: la factura dice cajas, el stock son unidades. Costo de la ficha: $ 100 la unidad.
  { id: 'p1', nombre: 'Agua', codigo: 'A1', stock: 0, costo_sin_iva: 100, impuestos_internos: 0, porcentaje_iva: 21, condicion_iva: 'gravado',
    compra_unidades_factura: 1, compra_unidades_stock: 12, compra_etiqueta: 'caja' },
  // 12:1: la factura dice unidades, el stock son cajas de 12. Costo de la ficha: $ 1.200 la caja.
  { id: 'p2', nombre: 'Fernet', codigo: 'F1', stock: 0, costo_sin_iva: 1200, impuestos_internos: 0, porcentaje_iva: 21, condicion_iva: 'gravado',
    compra_unidades_factura: 12, compra_unidades_stock: 1, compra_etiqueta: 'unidad' },
  { id: 'p3', nombre: 'Gaseosa', codigo: 'G1', stock: 0, costo_sin_iva: 50, impuestos_internos: 0, porcentaje_iva: 21, condicion_iva: 'gravado',
    compra_unidades_factura: 1, compra_unidades_stock: 12, compra_etiqueta: 'caja' },
  { id: 'p4', nombre: 'Soda', codigo: 'S1', stock: 0, costo_sin_iva: 10, impuestos_internos: 0, porcentaje_iva: 21, condicion_iva: 'gravado' },
  { id: 'p5', nombre: 'Jugo', codigo: 'J1', stock: 0, costo_sin_iva: 20, impuestos_internos: 0, porcentaje_iva: 21, condicion_iva: 'gravado',
    compra_unidades_factura: 1, compra_unidades_stock: 12, compra_etiqueta: 'caja' },
  { id: 'p6', nombre: 'Vino', codigo: 'V1', stock: 0, costo_sin_iva: 30, impuestos_internos: 0, porcentaje_iva: 21, condicion_iva: 'gravado',
    compra_unidades_factura: 1, compra_unidades_stock: 12, compra_etiqueta: 'caja' },
] as unknown as ProductoDB[]
const PROVEEDORES = [{ id: 'prov-1', nombre: 'Proveedor de prueba', cuit: null }] as unknown as ProveedorDBExtended[]

function renderModal() {
  const onSave: Mock<OnSave> = vi.fn<OnSave>(() => Promise.resolve())
  render(<ModalCompra productos={PRODUCTOS} proveedores={PROVEEDORES} onSave={onSave} onClose={vi.fn()} />)
  return { onSave, user: userEvent.setup() }
}

async function elegirProveedor(user: Usuario) {
  const combo = screen.getByRole('combobox', { name: 'Proveedor de la factura' })
  await user.click(combo)
  await user.type(combo, 'Proveedor')
  await user.click(within(screen.getByRole('listbox', { name: 'Proveedor de la factura' })).getByRole('option', { name: /Proveedor de prueba/ }))
}

async function agregar(user: Usuario, nombre: string) {
  await user.click(screen.getByPlaceholderText('Buscar producto por nombre o codigo...'))
  await user.click(screen.getByRole('button', { name: new RegExp(`^${nombre}`) }))
}

async function tipear(user: Usuario, label: string, texto: string) {
  const input = screen.getAllByLabelText(label)[0]
  await user.clear(input)
  await user.type(input, texto)
  return input
}

const registrar = (): HTMLElement => screen.getByRole('button', { name: /registrar compra/i })

beforeEach(() => localStorage.clear())

describe('ModalCompra — el renglón en la unidad de la factura (#1775)', () => {
  it('1:12: se tipean cajas y su precio; el stock son 24 u a $ 100 y viaja el papel', async () => {
    const { onSave, user } = renderModal()
    await elegirProveedor(user)
    await agregar(user, 'Agua')

    expect(screen.getAllByText('Cant. (cajas)').length).toBeGreaterThan(0)
    expect(screen.getByLabelText('Unidad de la factura de Agua')).toHaveDisplayValue(/1 caja = 12 u de stock · de la ficha/)
    // El costo de la ficha ($ 100 la unidad) se precarga como precio de la caja.
    expect(screen.getAllByLabelText('Precio de Agua en la factura')[0]).toHaveValue('1.200')
    await tipear(user, 'Cantidad de Agua en la factura', '2')
    expect(screen.getByText(/= 24 u de stock a/)).toBeInTheDocument()
    // «Recordar para este proveedor» nace sin marcar.
    expect(screen.getByLabelText('Recordar la unidad de Agua para este proveedor')).not.toBeChecked()

    await user.click(registrar())
    expect(onSave).toHaveBeenCalledTimes(1)
    const payload = onSave.mock.calls[0][0]
    expect(payload.items[0]).toMatchObject({
      productoId: 'p1', cantidad: 24, costoUnitario: 100, subtotal: 2400,
      cantidadFactura: 2, precioFactura: 1200, razon: { unidadesFactura: 1, unidadesStock: 12, etiqueta: 'caja' },
    })
    // Sin marcar, la unidad no se le enseña al proveedor.
    expect(payload.equivalenciasEscaneo).toEqual([])
  })

  it('12:1: nace en 12 unidades (1 caja); 13 queda en rojo y no se registra; 24 son 2 cajas a $ 1.200', async () => {
    const { onSave, user } = renderModal()
    await elegirProveedor(user)
    await agregar(user, 'Fernet')

    expect(screen.getAllByLabelText('Cantidad de Fernet en la factura')[0]).toHaveValue('12')
    expect(screen.getAllByLabelText('Precio de Fernet en la factura')[0]).toHaveValue('100')
    const cantidad = await tipear(user, 'Cantidad de Fernet en la factura', '13')
    await user.click(registrar())

    expect(onSave).not.toHaveBeenCalled()
    expect(cantidad).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getAllByRole('alert').map(a => a.textContent).join(' ')).toMatch(/Va de a 12/)

    await tipear(user, 'Cantidad de Fernet en la factura', '24')
    await user.click(registrar())
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave.mock.calls[0][0].items[0]).toMatchObject({
      productoId: 'p2', cantidad: 2, costoUnitario: 1200, subtotal: 2400, cantidadFactura: 24, precioFactura: 100,
    })
  })

  it('la equivalencia del proveedor manda sobre la ficha, y «Recordar» la manda a aprender', async () => {
    const { onSave, user } = renderModal()
    await elegirProveedor(user)
    await agregar(user, 'Gaseosa')

    expect(screen.getByLabelText('Unidad de la factura de Gaseosa')).toHaveDisplayValue(/1 pack = 6 u de stock · como factura este proveedor/)
    await user.click(screen.getByLabelText('Recordar la unidad de Gaseosa para este proveedor'))
    await user.click(registrar())

    expect(onSave).toHaveBeenCalledTimes(1)
    const payload = onSave.mock.calls[0][0]
    expect(payload.items[0]).toMatchObject({ cantidad: 6, cantidadFactura: 1 })
    expect(payload.equivalenciasEscaneo).toEqual([
      expect.objectContaining({ producto_id: 'p3', descripcion: 'gaseosa pack', unidades_factura: 1, unidades_stock: 6, etiqueta: 'pack' }),
    ])
  })

  it('#1786: el proveedor que factura 1:1 pisa la ficha; uno sin dato no, y «Recordar» guarda el 1:1 como 1 y 1', async () => {
    const { onSave, user } = renderModal()
    await elegirProveedor(user)
    await agregar(user, 'Jugo')
    await agregar(user, 'Vino')

    expect(screen.getByLabelText('Unidad de la factura de Jugo')).toHaveDisplayValue(/1:1 \(igual que el stock\) · como factura este proveedor/)
    expect(screen.getByLabelText('Unidad de la factura de Vino')).toHaveDisplayValue(/1 caja = 12 u de stock · de la ficha/)

    // El Vino también viene por unidad en esta factura: se elige 1:1 y se manda a recordar.
    const selVino = screen.getByLabelText('Unidad de la factura de Vino') as HTMLSelectElement
    const unoAUno = Array.from(selVino.options).find(o => /^1:1/.test(o.text)) as HTMLOptionElement
    await user.selectOptions(selVino, unoAUno)
    await user.click(screen.getByLabelText('Recordar la unidad de Vino para este proveedor'))
    await user.click(registrar())

    expect(onSave).toHaveBeenCalledTimes(1)
    const payload = onSave.mock.calls[0][0]
    expect(payload.items.map(i => [i.productoId, i.cantidad, i.cantidadFactura ?? null])).toEqual([['p5', 1, null], ['p6', 1, null]])
    expect(payload.equivalenciasEscaneo).toEqual([
      expect.objectContaining({ producto_id: 'p6', descripcion: 'vino', unidades_factura: 1, unidades_stock: 1, etiqueta: null }),
    ])
  })

  it('cambiar la unidad a una que no da entero lo deja en rojo con el motivo y no registra (decisión 1)', async () => {
    const { onSave, user } = renderModal()
    await elegirProveedor(user)
    await agregar(user, 'Soda')
    await tipear(user, 'Cantidad de Soda', '13')

    await user.selectOptions(screen.getByLabelText('Unidad de la factura de Soda'), 'Otra…')
    await tipear(user, 'Cuántos de la factura', '12')
    await tipear(user, 'Unidad de la factura (caja, pack, unidad)', 'unidad')
    await user.click(screen.getByRole('button', { name: 'Usar' }))

    const motivo = screen.getAllByRole('alert').map(a => a.textContent).join(' ')
    expect(motivo).toContain('13 unidades no dan unidades enteras de stock')
    expect(motivo).toContain('cargá 1 unidad aparte')
    await user.click(registrar())
    expect(onSave).not.toHaveBeenCalled()

    // De vuelta a 1:1 los 13 vuelven a ser la cantidad, y se registra.
    await user.selectOptions(screen.getByLabelText('Unidad de la factura de Soda'), '1:1 (igual que el stock)')
    await user.click(registrar())
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave.mock.calls[0][0].items[0]).toMatchObject({ productoId: 'p4', cantidad: 13, costoUnitario: 10, razon: null })
  })
})

describe('ModalCompra editar — «Recordar para este proveedor» (una compra que se corrige a cajas)', () => {
  // Una compra guardada: el Agua, 2 cajas de 12 a $ 1.200.
  const compraGuardada = (over: Partial<CompraDBExtended> = {}) => ({
    id: '900', proveedor_id: 'prov-1', proveedor: PROVEEDORES[0], numero_factura: 'A0001-00000001',
    fecha_compra: '2026-12-01', created_at: '2026-12-01T12:00:00Z', tipo_factura: 'ZZ', forma_pago: 'efectivo',
    estado: 'recibida', notas: null, subtotal: 2400, iva: 0, impuestos_internos: 0, percepcion_iva: 0,
    percepcion_iibb: 0, no_gravado: 0, bonificaciones: 0, otros_impuestos: 0, total: 2400, ii_declarado: null,
    cargos: [],
    items: [{
      id: '1', compra_id: '900', producto_id: 'p1', producto: { id: 'p1', nombre: 'Agua', codigo: 'A1' },
      cantidad: 24, costo_unitario: 100, bonificacion: 0, subtotal: 2400, porcentaje_iva: 0,
      condicion_iva: 'gravado', impuestos_internos: 0, stock_anterior: 0, stock_nuevo: 24,
      cantidad_factura: 2, precio_factura: 1200, unidades_factura: 1, unidades_stock: 12, etiqueta_factura: 'caja',
    }],
    ...over,
  }) as unknown as CompraDBExtended

  function renderEditar(compra = compraGuardada()) {
    const onGuardarEdicion = vi.fn<OnGuardarEdicion>(() => Promise.resolve())
    render(<ModalCompra modo="editar" compra={compra} productos={PRODUCTOS} proveedores={PROVEEDORES}
      onClose={vi.fn()} onGuardarEdicion={onGuardarEdicion} usuarioId="u1" lotes={[]} />)
    return { onGuardarEdicion, user: userEvent.setup() }
  }
  const casilla = () => screen.queryByLabelText('Recordar la unidad de Agua para este proveedor')
  const guardar = (user: Usuario) => user.click(screen.getByRole('button', { name: /Guardar cambios/ }))

  it('nace sin marcar, y sin marcarla no se le enseña nada al proveedor', async () => {
    const { user, onGuardarEdicion } = renderEditar()
    expect(casilla()).not.toBeChecked()
    await guardar(user)
    expect(onGuardarEdicion).toHaveBeenCalledTimes(1)
    expect(onGuardarEdicion.mock.calls[0][0].equivalenciasEscaneo).toEqual([])
  })

  it('marcada, la edición lleva la unidad de la factura y el proveedor de la compra', async () => {
    const { user, onGuardarEdicion } = renderEditar()
    await user.click(screen.getByLabelText('Recordar la unidad de Agua para este proveedor'))
    await guardar(user)
    expect(onGuardarEdicion).toHaveBeenCalledTimes(1)
    const input = onGuardarEdicion.mock.calls[0][0]
    expect(input.proveedorId).toBe('prov-1')
    expect(input.equivalenciasEscaneo).toEqual([
      expect.objectContaining({ producto_id: 'p1', descripcion: 'Agua', unidades_factura: 1, unidades_stock: 12, etiqueta: 'caja' }),
    ])
  })

  it('marcarla es un cambio sin guardar: cerrar con Escape pregunta antes de perderlo', async () => {
    const { user } = renderEditar()
    await user.click(screen.getByLabelText('Recordar la unidad de Agua para este proveedor'))
    await user.keyboard('{Escape}')
    expect(screen.getByText(/Salir sin guardar/)).toBeInTheDocument()
  })

  it('una compra sin proveedor cargado (nombre suelto) no la ofrece', () => {
    renderEditar(compraGuardada({ proveedor_id: null, proveedor: null, proveedor_nombre: 'Suelto' } as never))
    expect(screen.getByLabelText('Unidad de la factura de Agua')).toBeInTheDocument()
    expect(casilla()).not.toBeInTheDocument()
  })
})
