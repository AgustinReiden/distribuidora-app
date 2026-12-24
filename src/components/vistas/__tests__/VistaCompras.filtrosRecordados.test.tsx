/** 16-2: volver a Compras y encontrar la búsqueda, los filtros y las fechas como estaban. */
import '@testing-library/jest-dom/vitest'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import VistaCompras from '../VistaCompras'
import { olvidarFiltrosRecordados } from '../../../hooks/useFiltrosRecordados'
import type { CompraDBExtended, ProveedorDBExtended } from '../../../types'

const compra = {
  id: 10, proveedor_id: 1, proveedor: { id: 1, nombre: 'Bebidas Testigo SA' }, proveedor_nombre: null,
  numero_factura: 'FAC-1', estado: 'recibida', total: 1000, fecha_compra: '2026-10-01',
  created_at: '2026-10-01T13:00:00Z', items: [],
} as unknown as CompraDBExtended

function montar(proveedores = [{ id: 1, nombre: 'Bebidas Testigo SA' }]) {
  return render(
    <VistaCompras
      compras={[compra]} proveedores={proveedores as unknown as ProveedorDBExtended[]} loading={false}
      isAdmin isEncargado={false} onNuevaCompra={vi.fn()} onVerDetalle={vi.fn()} onAnularCompra={vi.fn()}
      ncResumen={[]} ambito={{ usuarioId: 'u1', sucursalId: 1 }}
    />,
  )
}

const busqueda = () => screen.getByPlaceholderText('Buscar por factura o proveedor...')
const proveedor = () => screen.getByRole('option', { name: 'Todos proveedores' }).closest('select')!

beforeEach(() => olvidarFiltrosRecordados())

describe('Compras › búsqueda y filtros al volver (16-2)', () => {
  it('siguen puestos, y «Limpiar filtros» los deja de fábrica también para la próxima', () => {
    const primera = montar()
    fireEvent.change(busqueda(), { target: { value: 'FAC' } })
    fireEvent.change(proveedor(), { target: { value: '1' } })
    primera.unmount()

    const segunda = montar()
    expect(busqueda()).toHaveValue('FAC')
    expect(proveedor()).toHaveValue('1')
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }))
    expect(busqueda()).toHaveValue('')
    segunda.unmount()

    montar()
    expect(busqueda()).toHaveValue('')
    expect(proveedor()).toHaveValue('')
  })

  it('un proveedor guardado que ya no está en la lista se suelta', () => {
    const primera = montar()
    fireEvent.change(proveedor(), { target: { value: '1' } })
    primera.unmount()

    montar([{ id: 2, nombre: 'Otro Testigo SRL' }])
    expect(screen.queryByText(/Mostrando/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Limpiar filtros' })).not.toBeInTheDocument()
  })
})
