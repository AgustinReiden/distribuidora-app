/**
 * Lo vencido, para quien carga el camión (la hoja de depósito) y para quien arma la ruta.
 */
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'

const { SIN_RUTA } = vi.hoisted(() => ({ SIN_RUTA: { data: null, isError: false, refetch: () => {} } }))
vi.mock('../../../hooks/queries', () => ({
  useDepositoCoords: () => ({ lat: -26.8, lng: -65.2 }), useDestinoCoords: () => null,
  useSetDepositoMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useSetDestinoMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useCambiarTransportistaRutaMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useRecorridoExistenteQuery: () => SIN_RUTA,
  useRutasEnCursoQuery: () => ({ data: [], isError: false, refetch: vi.fn() }),
  useRutasEnCursoMultiQuery: () => ({ data: [], isError: false, refetch: vi.fn() }),
}))
vi.mock('../../../hooks/useOptimizarRuta', () => ({ horarioParaRutear: () => null }))

import VistaPedidosDeposito from '../../vistas/VistaPedidosDeposito'
import ModalGestionRutas from '../../modals/ModalGestionRutas'
import { normalizarHojasDeRuta } from '../../../utils/hojasDeRutaDeposito'

const item = (id: number, nombre: string, cantidad: number, extra = {}) => ({
  id, producto_id: id, cantidad, es_bonificacion: false, descripcion_regalo: null, unidades_por_bloque_al_crear: null,
  producto: { id, nombre, codigo: String(id), categoria: 'GASEOSAS', subcategoria_id: null, unidades_de_venta_por_fardo: null, etiqueta_bulto: null },
  promocion: null, ...extra,
})
const parada = (id: number, cliente: string, items: unknown[], orden: number) => ({
  id, estado: 'asignado', canal: 'app', fecha: '2026-12-29', fecha_entrega_programada: null, created_at: '2026-12-29T12:00:00Z', notas: null,
  cliente: { id: id * 10, nombre_fantasia: cliente, razon_social: null, direccion: `Calle ${id}`, aclaracion_direccion: null, telefono: null, zona: null, horarios_atencion: null },
  items, cambio: null, orden_entrega: orden,
})
const hojas = (vencidas: object) => normalizarHojasDeRuta({
  fecha: '2026-12-30', sin_ruta: [], subrubros: {},
  rutas: [{ recorrido_id: 77, estado: 'en_curso', transportista: { id: 'u-1', nombre: 'Rober' },
    paradas: [parada(1, 'Kiosco Lola', [item(10, 'Yogur', 10, vencidas), item(11, 'Leche', 2)], 1), parada(2, 'Almacén Pepe', [item(10, 'Yogur', 5)], 2)] }],
})
const deposito = (datos: ReturnType<typeof hojas>) => render(
  <VistaPedidosDeposito datos={datos} cargando={false} error={null} onCambiarFecha={vi.fn()} onDescargarManifiesto={vi.fn()} onReintentar={vi.fn()} />)

describe('depósito, en la hoja de ruta', () => {
  it('en lo que hay que cargar, el Yogur dice que 10 salen de lo vencido; la Leche no dice nada', () => {
    deposito(hojas({ vencidas: 10 }))
    const carga = screen.getByRole('list', { name: /para cargar/i })
    expect(within(carga).getByText(/Yogur/).closest('li')).toHaveTextContent(/10[^0-9]*vencid/i)
    expect(within(carga).getByText(/Leche/).closest('li')).not.toHaveTextContent(/vencid/i)
  })
  it('(cuidar) sin vencidas no aparece la palabra, y las cantidades no cambian', () => {
    deposito(hojas({}))
    expect(document.body.textContent).not.toMatch(/vencid/i)
    expect(within(screen.getByRole('list', { name: /para cargar/i })).getByText('15x')).toBeInTheDocument()
  })
})

describe('quien arma la ruta', () => {
  const ruta = (vencidosPorPedido?: unknown) => {
    const onArmarRuta = vi.fn()
    const PEDIDO = { id: '1', estado: 'en_preparacion', total: 100, items: [], fecha: '2026-12-29', cliente: { id: 'c1', nombre_fantasia: 'Kiosco Lola', latitud: -27.8, longitud: -65.2 } }
    const props = {
      transportistas: [{ id: 't1', nombre: 'Rober' }], pedidos: [PEDIDO], onArmarRuta, onArmarRutaMulti: vi.fn(), onExportarPDF: vi.fn(), onExportarManifiesto: vi.fn(),
      onExportarHojaRutaYManifiesto: vi.fn(), onImprimirComandas: vi.fn(), onGuardarSinOptimizar: vi.fn(), onReintentarGuardado: vi.fn(), onClose: vi.fn(),
      loading: false, guardando: false, rutaOptimizada: null, error: null, vencidosPorPedido,
    }
    render(<ModalGestionRutas {...(props as unknown as Parameters<typeof ModalGestionRutas>[0])} />)
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 't1' } })
    return onArmarRuta
  }
  it('el pedido dice qué producto lleva vencido y cuánto, y la ruta se arma igual', () => {
    const onArmarRuta = ruta([{ pedido_id: 1, producto_id: 10, producto: 'Yogur', vencidas: 10 }])
    expect(document.body.textContent).toMatch(/Yogur[^.]*10[^.]*vencid|10[^.]*vencid[^.]*Yogur/i)
    fireEvent.click(screen.getByRole('checkbox', { name: /#1 - Kiosco Lola/ }))
    fireEvent.click(screen.getByRole('button', { name: /Armar ruta del día/ }))
    expect(onArmarRuta).toHaveBeenCalledTimes(1)
  })
  it('(cuidar) sin vencidas la ventana queda como está', () => {
    ruta(undefined)
    expect(document.body.textContent).not.toMatch(/vencid/i)
  })
})
