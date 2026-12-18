/**
 * Los casos vienen migrados de `ModalHistorialMermas.test.tsx`, que se borró
 * cuando el historial pasó a ser una pestaña de /reportes.
 *
 * Cambia la naturaleza de los fixtures: antes eran filas crudas de
 * `mermas_stock` y el componente hacía la aritmética; ahora son la respuesta
 * del RPC `reporte_mermas` (mig 226), que agrega en la base. Lo que se fija acá
 * es que la pantalla NO re-derive ni contradiga esos números.
 *
 * El caso del final es nuevo y es la razón de ser del rediseño: truncar la
 * lista ya no mueve los totales.
 *
 * Desde #1146 la página y la búsqueda del detalle las resuelve el servidor: el
 * hook recibe `{ pagina, busqueda }` y la pantalla muestra `data.detalle` tal
 * cual, sin filtrar ni cortar en el cliente.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const mockCrearExcel = vi.fn()
const mockUseReporte = vi.fn()
const mockFetchCompleto = vi.fn()
const mockEnabled = vi.fn()
const mockOpciones = vi.fn()

const TUCUMAN = { id: 1, nombre: 'Tucumán' }
const TACO_POZO = { id: 2, nombre: 'Taco Pozo' }
// Contexto de sucursal mutable: la activa es la que manda por defecto (#1052).
let mockCtx: Record<string, unknown> = {}
function ctxUnaSucursal() {
  mockCtx = { sucursales: [TUCUMAN], hasMultipleSucursales: false, currentSucursalId: 1 }
}
ctxUnaSucursal()

vi.mock('../../../../utils/excel', () => ({
  createMultiSheetExcel: (hojas: unknown[], filename: string, auditoria?: unknown) => mockCrearExcel(hojas, filename, auditoria),
}))

vi.mock('../../../../hooks/queries/useMermasReporteQuery', () => ({
  useMermasReporteQuery: (
    suc: unknown, desde: string, hasta: string, motivo: unknown, enabled?: boolean, opciones?: unknown,
  ) => {
    mockEnabled(enabled)
    mockOpciones(opciones)
    return mockUseReporte(suc, desde, hasta, motivo)
  },
  fetchReporteMermasCompleto: (...args: unknown[]) => mockFetchCompleto(...args),
  MERMAS_PAGE_SIZE: 20,
}))

vi.mock('../../../../contexts/SucursalContext', () => ({
  useSucursal: () => mockCtx,
}))

// Período fijo: si no, el nombre del archivo depende del día en que corran.
vi.mock('../../../../utils/periodosReporte', () => ({
  presetsVentas: () => [
    { id: 'anio-2026', label: 'Año 2026', desde: '2026-01-01', hasta: '2026-09-07' },
    { id: 'mes-2026-09', label: 'Septiembre 2026 (en curso)', desde: '2026-09-01', hasta: '2026-09-07' },
  ],
}))

import { ReporteMermas } from '../ReporteMermas'

const formatPrecio = (v: number): string => `$${Math.round(v).toLocaleString('es-AR')}`

const detalle = [
  {
    id: 'm1', created_at: '2026-08-15T14:00:00Z', cantidad: 2, motivo: 'rotura', clasificacion: 'perdida',
    costo_unitario: 900, costo_total: 1800, precio_unitario: 3000, precio_total: 6000,
    origen_costo: 'congelado', producto_id: 'p1', producto_nombre: 'Coca 2L', producto_codigo: 'C2L',
    producto_categoria: 'Gaseosas', stock_anterior: 10, stock_nuevo: 8,
    usuario_id: 'u1', usuario_nombre: 'Jony', sucursal_id: '1', sucursal_nombre: 'Tucumán',
    observaciones: 'Se cayó el pallet',
  },
  {
    id: 'm2', created_at: '2026-05-10T14:00:00Z', cantidad: 5, motivo: 'vencimiento', clasificacion: 'perdida',
    costo_unitario: 300, costo_total: 1500, precio_unitario: 800, precio_total: 4000,
    origen_costo: 'estimado', producto_id: 'p2', producto_nombre: 'Agua 500', producto_codigo: 'A500',
    producto_categoria: 'Aguas', stock_anterior: 50, stock_nuevo: 45,
    usuario_id: null, usuario_nombre: null, sucursal_id: '1', sucursal_nombre: 'Tucumán',
    observaciones: null,
  },
  {
    id: 'm3', created_at: '2026-08-20T14:00:00Z', cantidad: 1, motivo: 'otro', clasificacion: 'ajuste',
    costo_unitario: null, costo_total: null, precio_unitario: 100, precio_total: 100,
    origen_costo: 'sin_costo', producto_id: 'p3', producto_nombre: 'Sin costo', producto_codigo: 'SC',
    producto_categoria: null, stock_anterior: 5, stock_nuevo: 4,
    usuario_id: 'u1', usuario_nombre: 'Jony', sucursal_id: '1', sucursal_nombre: 'Tucumán',
    observaciones: null,
  },
  // Reversión de promoción: cantidad NEGATIVA y fuera del total.
  {
    id: 'm5', created_at: '2026-08-22T14:00:00Z', cantidad: -3, motivo: 'promociones_reversion',
    clasificacion: 'promocion', costo_unitario: 900, costo_total: -2700,
    precio_unitario: 3000, precio_total: -9000, origen_costo: 'congelado',
    producto_id: 'p1', producto_nombre: 'Coca 2L', producto_codigo: 'C2L', producto_categoria: 'Gaseosas',
    stock_anterior: 90, stock_nuevo: 93, usuario_id: 'u1', usuario_nombre: 'Jony',
    sucursal_id: '1', sucursal_nombre: 'Tucumán', observaciones: null,
  },
]

const por_motivo = [
  { motivo: 'rotura', clasificacion: 'perdida', registros: 1, unidades: 2, costo: 1800, precio: 6000, filas_costo_estimado: 0, filas_sin_costo: 0 },
  { motivo: 'vencimiento', clasificacion: 'perdida', registros: 1, unidades: 5, costo: 1500, precio: 4000, filas_costo_estimado: 1, filas_sin_costo: 0 },
  { motivo: 'otro', clasificacion: 'ajuste', registros: 1, unidades: 1, costo: 0, precio: 100, filas_costo_estimado: 0, filas_sin_costo: 1 },
  { motivo: 'promociones_reversion', clasificacion: 'promocion', registros: 1, unidades: -3, costo: -2700, precio: -9000, filas_costo_estimado: 0, filas_sin_costo: 0 },
]

const totales = {
  registros: 3, unidades: 8, costo: 3300, precio: 10100,
  costo_perdida: 3300, costo_ajuste: 0, costo_muestra: 0,
  registros_ajuste_promocion: 1, unidades_ajuste_promocion: -3, costo_ajuste_promocion: -2700,
  filas_costo_estimado: 1, filas_sin_costo: 1,
}

function reporte(over: Record<string, unknown> = {}) {
  return {
    meta: {
      sucursal_id: 1, sucursal_nombre: 'Tucumán', desde: '2026-01-01', hasta: '2026-09-07',
      generado_at: '2026-09-09T12:00:00Z', filtro_motivo: null,
      criterio: 'Mermas por dia argentino de carga…',
    },
    totales, por_motivo, detalle,
    detalle_total: detalle.length, detalle_filtrado: detalle.length,
    detalle_limite: 20, detalle_offset: 0, detalle_truncado: false,
    ...over,
  }
}

/** El KPI "Pérdida a costo". El mismo número aparece en la fila TOTAL de la
 *  tabla —tienen que coincidir—, así que hay que aseverar acotado. */
function kpiPerdida(): HTMLElement {
  return screen.getByText('Pérdida a costo').parentElement as HTMLElement
}

const onRango = vi.fn()

function respuesta(data: unknown) {
  return { data, isLoading: false, error: null, isSuccess: true, isPlaceholderData: false }
}

function renderTab(data: unknown = reporte(), props: Record<string, unknown> = {}) {
  mockUseReporte.mockReturnValue(respuesta(data))
  // El Excel baja el período completo: por defecto, lo mismo que se ve.
  mockFetchCompleto.mockImplementation(async () => ({ ...(data as object), detalle_truncado: false }))
  return render(<ReporteMermas formatPrecio={formatPrecio} onRango={onRango} {...props} />)
}

describe('ReporteMermas', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ctxUnaSucursal()
  })

  // #1052: la sucursal activa es el default, como en el resto de la app. La red
  // sigue siendo una opción del selector y una URL que la pide manda.
  describe('sucursal por defecto', () => {
    function ctxDosSucursales(activa: number | null) {
      mockCtx = { sucursales: [TUCUMAN, TACO_POZO], hasMultipleSucursales: true, currentSucursalId: activa }
    }

    it('con varias sucursales y sin sucursal en la URL, arranca en la activa y no en la red', () => {
      ctxDosSucursales(2)
      renderTab()
      expect(mockUseReporte).toHaveBeenLastCalledWith(2, '2026-01-01', '2026-09-07', null)
      expect(mockUseReporte).not.toHaveBeenCalledWith(null, expect.anything(), expect.anything(), expect.anything())
    })

    it('con la URL en red (suc=red) sigue mostrando la red', () => {
      ctxDosSucursales(2)
      renderTab(reporte(), { sucursalUrl: null })
      expect(mockUseReporte).toHaveBeenLastCalledWith(null, '2026-01-01', '2026-09-07', null)
    })

    it('con una sucursal en la URL, esa manda sobre la activa', () => {
      ctxDosSucursales(2)
      renderTab(reporte(), { sucursalUrl: 1 })
      expect(mockUseReporte).toHaveBeenLastCalledWith(1, '2026-01-01', '2026-09-07', null)
    })

    it('una sucursal ajena en la URL cae a la activa, no a la red', () => {
      ctxDosSucursales(2)
      renderTab(reporte(), { sucursalUrl: 99 })
      expect(mockUseReporte).toHaveBeenLastCalledWith(2, '2026-01-01', '2026-09-07', null)
    })

    it('la red sigue siendo elegible en el selector', async () => {
      ctxDosSucursales(2)
      renderTab()
      await userEvent.selectOptions(screen.getByLabelText(/Sucursal/i), 'red')
      expect(mockUseReporte).toHaveBeenLastCalledWith(null, '2026-01-01', '2026-09-07', null)
    })

    it('mientras la activa no está resuelta no consulta (null sería la red)', () => {
      ctxDosSucursales(null)
      renderTab()
      expect(mockEnabled).toHaveBeenLastCalledWith(false)
    })

    it('con la activa resuelta consulta', () => {
      ctxDosSucursales(2)
      renderTab()
      expect(mockEnabled).toHaveBeenLastCalledWith(true)
    })
  })

  describe('el filtro de fecha va al servidor', () => {
    it('le pasa el rango del preset al hook, no filtra en el cliente', () => {
      renderTab()
      expect(mockUseReporte).toHaveBeenCalledWith(1, '2026-01-01', '2026-09-07', null)
    })

    it('cambiar de período escribe el rango en el contexto compartido', async () => {
      // El período es controlado: la pestaña no se lo guarda para sí, lo sube a
      // la URL para que el link siga siendo compartible y el gerencial pueda
      // mandar a alguien exactamente al mismo recorte.
      renderTab()
      await userEvent.selectOptions(screen.getByLabelText(/Período/i), 'mes-2026-09')
      expect(onRango).toHaveBeenCalledWith('2026-09-01', '2026-09-07')
    })

    it('el rango que llega por la URL manda sobre el default de la pestaña', () => {
      renderTab(reporte(), { desde: '2026-03-01', hasta: '2026-03-31' })
      expect(mockUseReporte).toHaveBeenCalledWith(1, '2026-03-01', '2026-03-31', null)
    })

    describe('período personalizado (#1205)', () => {
      it('elegir "Personalizado…" muestra las fechas aunque el rango sea el de un preset', async () => {
        // El selector se deducía del rango: elegir "Personalizado…" no cambia el
        // rango, así que el select volvía al preset y las fechas no aparecían nunca.
        renderTab()
        expect(screen.queryByLabelText('Desde')).not.toBeInTheDocument()
        await userEvent.selectOptions(screen.getByLabelText(/Período/i), 'custom')
        expect(screen.getByLabelText(/Período/i)).toHaveValue('custom')
        expect(screen.getByLabelText('Desde')).toHaveValue('2026-01-01')
        expect(screen.getByLabelText('Hasta')).toHaveValue('2026-09-07')
      })

      it('cambiar una fecha escribe el rango nuevo', async () => {
        renderTab()
        await userEvent.selectOptions(screen.getByLabelText(/Período/i), 'custom')
        fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-02-01' } })
        expect(onRango).toHaveBeenLastCalledWith('2026-02-01', '2026-09-07')
      })

      it('una fecha borrada no se escribe (el RPC exige rango)', async () => {
        renderTab()
        await userEvent.selectOptions(screen.getByLabelText(/Período/i), 'custom')
        fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '' } })
        expect(onRango).not.toHaveBeenCalled()
      })

      it('volver a un preset sale de personalizado', async () => {
        renderTab()
        await userEvent.selectOptions(screen.getByLabelText(/Período/i), 'custom')
        await userEvent.selectOptions(screen.getByLabelText(/Período/i), 'mes-2026-09')
        expect(onRango).toHaveBeenLastCalledWith('2026-09-01', '2026-09-07')
        expect(screen.queryByLabelText('Desde')).not.toBeInTheDocument()
      })
    })

    it('el filtro de motivo también va al servidor: mueve los totales', async () => {
      renderTab()
      await userEvent.selectOptions(screen.getByLabelText(/^Motivo/i), 'rotura')
      expect(mockUseReporte).toHaveBeenLastCalledWith(1, '2026-01-01', '2026-09-07', 'rotura')
    })
  })

  describe('los ajustes de promoción quedan fuera del total', () => {
    it('la pérdida a costo es la del RPC, sin los ajustes de promoción', () => {
      renderTab()
      // 1800 + 1500 = 3300; el -2700 de la reversión no entra.
      expect(within(kpiPerdida()).getByText('$3.300')).toBeInTheDocument()
    })

    it('lo explica en pantalla en vez de esconderlos', () => {
      renderTab()
      expect(screen.getByText(/contrapartida en stock de un regalo/i)).toBeInTheDocument()
      // Y la tabla reconcilia: el total dice explícitamente qué deja afuera.
      expect(screen.getByText(/TOTAL PÉRDIDA \(sin ajustes de promoción\)/i)).toBeInTheDocument()
    })

    it('la fila de promoción se marca como fuera del total', () => {
      renderTab()
      expect(screen.getAllByText(/fuera del total/i).length).toBeGreaterThan(0)
    })

    // Filtrado por un motivo de promoción, el total de pérdida es 0 por definición:
    // las tarjetas tienen que mostrar el número del motivo, no cuatro ceros.
    describe('filtrado por un motivo de promoción', () => {
      const promo = { motivo: 'promociones', clasificacion: 'promocion', registros: 72, unidades: 106, costo: 706567.99, precio: 1176600, filas_costo_estimado: 0, filas_sin_costo: 0 }
      const filtrado = reporte({
        totales: {
          ...totales, registros: 0, unidades: 0, costo: 0, precio: 0, costo_perdida: 0,
          registros_ajuste_promocion: 72, unidades_ajuste_promocion: 106, costo_ajuste_promocion: 706567.99,
          filas_costo_estimado: 0, filas_sin_costo: 0,
        },
        por_motivo: [promo],
      })

      async function elegirPromociones(props: Record<string, unknown> = {}) {
        renderTab(filtrado, props)
        await userEvent.selectOptions(screen.getByLabelText(/^Motivo/i), 'promociones')
      }

      it('las tarjetas muestran el costo, las unidades y el precio del motivo', async () => {
        await elegirPromociones()
        const kpis = screen.getByTestId('kpis-promocion')
        expect(within(kpis).getByText('$706.568')).toBeInTheDocument()
        expect(within(kpis).getByText('106')).toBeInTheDocument()
        expect(within(kpis).getByText('72 registros')).toBeInTheDocument()
        expect(within(kpis).getByText('$1.176.600')).toBeInTheDocument()
        expect(within(kpis).getByText(/no es pérdida/i)).toBeInTheDocument()
        expect(screen.queryByText('Pérdida a costo')).not.toBeInTheDocument()
      })

      it('lleva a Bonificaciones', async () => {
        const onVerBonificaciones = vi.fn()
        await elegirPromociones({ onVerBonificaciones })
        await userEvent.click(screen.getByRole('button', { name: 'Ver Bonificaciones' }))
        expect(onVerBonificaciones).toHaveBeenCalled()
      })

      it('con un motivo que sí suma, las tarjetas siguen siendo las de pérdida', async () => {
        renderTab()
        await userEvent.selectOptions(screen.getByLabelText(/^Motivo/i), 'rotura')
        expect(screen.queryByTestId('kpis-promocion')).not.toBeInTheDocument()
        expect(screen.getByText('Pérdida a costo')).toBeInTheDocument()
      })
    })
  })

  describe('las marcas de calidad del dato', () => {
    it('avisa de las filas valuadas al costo de hoy por no tener snapshot', () => {
      renderTab()
      expect(screen.getByText(/anteriores a que se guardara el costo del momento/i)).toBeInTheDocument()
      expect(screen.getAllByText(/costo estimado/i).length).toBeGreaterThan(0)
    })

    it('marca el producto sin costo cargado: $0 no es "no vale nada"', () => {
      renderTab()
      expect(screen.getByText(/no es que valgan \$0/i)).toBeInTheDocument()
      expect(screen.getAllByText(/sin costo/i).length).toBeGreaterThan(0)
    })

    it('aclara que el precio de venta es el de hoy', () => {
      renderTab()
      expect(screen.getByText(/el precio de venta es el de/i)).toBeInTheDocument()
    })
  })

  describe('los defectos de render que traía el modal', () => {
    it('una cantidad negativa no imprime el doble signo', () => {
      renderTab()
      expect(screen.getByText('+3')).toBeInTheDocument()
      expect(screen.queryByText('--3')).not.toBeInTheDocument()
    })

    it('promociones_reversion tiene etiqueta, no sale el string crudo', () => {
      renderTab()
      expect(screen.getAllByText('Reversión de promoción').length).toBeGreaterThan(0)
      expect(screen.queryByText('promociones_reversion')).not.toBeInTheDocument()
    })

    it('muestra quién registró la merma', () => {
      renderTab()
      expect(screen.getAllByText('Jony').length).toBeGreaterThan(0)
    })

    it('una merma sin usuario dice que no está registrado, no que es desconocido', () => {
      renderTab()
      expect(screen.getByText('Sin registrar')).toBeInTheDocument()
    })
  })

  describe('la búsqueda sólo achica la lista, no los totales', () => {
    it('va al servidor (tras el debounce) y deja la pérdida a costo intacta', async () => {
      renderTab()
      expect(mockOpciones).toHaveBeenLastCalledWith({ pagina: 1, busqueda: '' })
      await userEvent.type(screen.getByLabelText(/Buscar en el detalle/i), '  Agua ')
      await waitFor(() => expect(mockOpciones).toHaveBeenLastCalledWith({ pagina: 1, busqueda: 'Agua' }))
      // Período, sucursal y motivo no cambian: la búsqueda es otra cosa.
      expect(mockUseReporte).toHaveBeenLastCalledWith(1, '2026-01-01', '2026-09-07', null)
      // La lista NO se filtra en el cliente: se muestra lo que devolvió el servidor.
      expect(screen.getAllByText('Coca 2L').length).toBeGreaterThan(0)
      // El total sigue siendo el del período completo.
      expect(within(kpiPerdida()).getByText('$3.300')).toBeInTheDocument()
    })

    it('con búsqueda dice cuántos coinciden y de cuántos del período', async () => {
      renderTab()
      mockUseReporte.mockReturnValue(respuesta(reporte({ detalle: [detalle[1]], detalle_filtrado: 1 })))
      await userEvent.type(screen.getByLabelText(/Buscar en el detalle/i), 'Agua')
      expect(
        await screen.findByText(/Mostrando 1–1 de 1 registros que coinciden con la búsqueda \(de 4 del período\)/i),
      ).toBeInTheDocument()
      expect(within(kpiPerdida()).getByText('$3.300')).toBeInTheDocument()
    })

    it('sin coincidencias muestra el estado vacío, y el Excel sigue disponible', () => {
      renderTab(reporte({ detalle: [], detalle_filtrado: 0 }))
      expect(screen.getByText(/No hay mermas que coincidan/i)).toBeInTheDocument()
      expect(screen.getByRole('button', { name: /Exportar a Excel/i })).not.toBeDisabled()
    })
  })

  describe('export a Excel', () => {
    it('baja tres hojas y la primera es Info', async () => {
      renderTab()
      await userEvent.click(screen.getByRole('button', { name: /Exportar a Excel/i }))
      const [hojas, filename] = mockCrearExcel.mock.calls[0]
      expect(mockCrearExcel.mock.calls[0][2]).toEqual(expect.objectContaining({ recurso: 'reporte.mermas' }))
      expect(hojas.map((h: { name: string }) => h.name)).toEqual(['Info', 'Resumen por motivo', 'Detalle'])
      expect(filename).toBe('mermas-Tucumán-2026-01-01_2026-09-07')
    })

    it('Info lleva el criterio del RPC, no uno reescrito en el front', async () => {
      renderTab()
      await userEvent.click(screen.getByRole('button', { name: /Exportar a Excel/i }))
      const [hojas] = mockCrearExcel.mock.calls[0]
      const info = hojas[0].data as { Campo: string; Valor: unknown }[]
      expect(info.find((r) => r.Campo === 'Criterio')?.Valor).toBe('Mermas por dia argentino de carga…')
    })

    it('el detalle lleva el costo, el precio y de dónde salió cada costo', async () => {
      renderTab()
      await userEvent.click(screen.getByRole('button', { name: /Exportar a Excel/i }))
      const [hojas] = mockCrearExcel.mock.calls[0]
      const fila = (hojas[2].data as Record<string, unknown>[])[0]
      expect(fila).toMatchObject({
        Producto: 'Coca 2L',
        Motivo: 'Rotura',
        'Costo total': 1800,
        'Origen del costo': 'congelado',
      })
    })

    it('el resumen cierra con el total de pérdida y los ajustes aparte', async () => {
      renderTab()
      await userEvent.click(screen.getByRole('button', { name: /Exportar a Excel/i }))
      const [hojas] = mockCrearExcel.mock.calls[0]
      const filas = hojas[1].data as Record<string, unknown>[]
      const total = filas.find((f) => String(f.Motivo).startsWith('TOTAL PÉRDIDA'))
      const promo = filas.find((f) => String(f.Motivo).startsWith('Ajustes de promoción'))
      expect(total?.Costo).toBe(3300)
      expect(promo?.Costo).toBe(-2700)
    })

    it('no se puede exportar un período sin registros', () => {
      renderTab(reporte({ detalle: [], por_motivo: [], detalle_total: 0 }))
      expect(screen.getByRole('button', { name: /Exportar a Excel/i })).toBeDisabled()
    })

    it('el Excel baja siempre el período completo, aunque la lista entre entera', async () => {
      renderTab()
      await userEvent.click(screen.getByRole('button', { name: /Exportar a Excel/i }))
      expect(mockFetchCompleto).toHaveBeenCalledWith(1, '2026-01-01', '2026-09-07', null)
    })

    it('con la lista paginada, el Excel lleva todas las filas del período', async () => {
      // Un Excel truncado en silencio es justo lo que este reporte vino a arreglar.
      renderTab(reporte({ detalle_total: 900, detalle_filtrado: 900, detalle_truncado: true }))
      const todas = Array.from({ length: 900 }, (_, i) => ({ ...detalle[0], id: `t${i}` }))
      mockFetchCompleto.mockResolvedValue(reporte({ detalle: todas, detalle_total: 900, detalle_truncado: false }))
      await userEvent.click(screen.getByRole('button', { name: /Exportar a Excel/i }))
      expect(mockFetchCompleto).toHaveBeenCalledWith(1, '2026-01-01', '2026-09-07', null)
      const [hojas] = mockCrearExcel.mock.calls[0]
      expect((hojas[2].data as unknown[]).length).toBe(900)
      const info = hojas[0].data as { Campo: string; Valor: unknown }[]
      expect(info.find((r) => r.Campo === 'Registros en el período')?.Valor).toBe(900)
      expect(info.find((r) => r.Campo === 'Registros en este archivo')?.Valor).toBe(900)
      expect(info.find((r) => r.Campo === 'Detalle recortado')?.Valor).toBe('No')
    })
  })

  describe('truncamiento', () => {
    it('ya no hay aviso de lista recortada: se pagina hasta el final', () => {
      renderTab(reporte({ detalle_total: 900, detalle_filtrado: 900, detalle_truncado: true }))
      expect(screen.queryByText(/se listan los/i)).not.toBeInTheDocument()
    })

    it('truncar la lista NO mueve los totales: son del período completo', () => {
      // Es la diferencia de fondo con el modal, donde el corte de 1.000 filas
      // de PostgREST alimentaba la suma y truncar cambiaba el número.
      renderTab(reporte({ detalle_total: 900, detalle_filtrado: 900, detalle_truncado: true }))
      expect(within(kpiPerdida()).getByText('$3.300')).toBeInTheDocument()
      expect(screen.getByText(/Mostrando 1–4 de 900 registros del período/i)).toBeInTheDocument()
    })
  })

  describe('procedencia: el faltante de la entrega no se mezcla con los ajustes (#847)', () => {
    const faltante = {
      ...detalle[0], id: 'm6', motivo: 'error_inventario', clasificacion: 'ajuste',
      producto_nombre: 'Fanta 2L', observaciones: 'Salvedad pedido #99: faltante_stock',
      procedencia: 'entrega_salvedad', costo_total: 700,
    }
    const cancelacion = {
      ...detalle[0], id: 'm7', motivo: 'error_inventario', clasificacion: 'ajuste',
      producto_nombre: 'Sprite 2L', observaciones: 'Cancelacion por falta de stock, pedido #98',
      procedencia: 'cancelacion_falta_stock', costo_total: 400,
    }
    const por_procedencia = [
      { procedencia: 'entrega_salvedad', motivo: 'error_inventario', clasificacion: 'ajuste', registros: 1, unidades: 2, costo: 700, precio: 900 },
      { procedencia: 'cancelacion_falta_stock', motivo: 'error_inventario', clasificacion: 'ajuste', registros: 1, unidades: 1, costo: 400, precio: 500 },
      { procedencia: 'carga_directa', motivo: 'rotura', clasificacion: 'perdida', registros: 1, unidades: 2, costo: 1800, precio: 6000 },
      { procedencia: 'promocion', motivo: 'promociones_reversion', clasificacion: 'promocion', registros: 1, unidades: -3, costo: -2700, precio: -9000 },
    ]
    const conProcedencia = () => reporte({
      detalle: [faltante, cancelacion, ...detalle],
      detalle_total: detalle.length + 2,
      detalle_filtrado: detalle.length + 2,
      por_procedencia,
    })

    it('muestra el corte por procedencia con el faltante en su propio renglón', () => {
      renderTab(conProcedencia())
      const tabla = screen.getByRole('table', { name: /por procedencia/i })
      const fila = within(tabla).getByText('Faltante en la entrega').closest('tr') as HTMLElement
      expect(within(fila).getByText('$700')).toBeInTheDocument()
      expect(within(tabla).getByText('Cancelación por falta de stock · Error inventario')).toBeInTheDocument()
      // La promoción sigue marcada como fuera del total, igual que en el corte por motivo.
      const promo = within(tabla).getByText('Promoción · Reversión de promoción').closest('tr') as HTMLElement
      expect(within(promo).getByText(/fuera del total/i)).toBeInTheDocument()
    })

    it('cada fila del detalle dice de dónde viene', () => {
      renderTab(conProcedencia())
      const fila = screen.getByText('Fanta 2L').closest('tr') as HTMLElement
      expect(within(fila).getByText(/faltante en la entrega/i)).toBeInTheDocument()
      const fila2 = screen.getByText('Sprite 2L').closest('tr') as HTMLElement
      expect(within(fila2).getByText(/cancelación por falta de stock/i)).toBeInTheDocument()
    })

    it('un RPC viejo sin por_procedencia no rompe la pantalla', () => {
      renderTab()
      expect(screen.queryByRole('table', { name: /por procedencia/i })).not.toBeInTheDocument()
      expect(within(kpiPerdida()).getByText('$3.300')).toBeInTheDocument()
    })

    it('el Excel lleva la procedencia en el detalle y el corte en Info', async () => {
      renderTab(conProcedencia())
      await userEvent.click(screen.getByRole('button', { name: /Exportar a Excel/i }))
      const [hojas] = mockCrearExcel.mock.calls[0]
      const fila = (hojas[2].data as Record<string, unknown>[])[0]
      expect(fila).toMatchObject({ Producto: 'Fanta 2L', Procedencia: 'Faltante en la entrega' })
      const info = hojas[0].data as { Campo: string; Valor: unknown }[]
      expect(info.find((r) => r.Campo === 'Por procedencia · Faltante en la entrega')?.Valor).toBe(700)
    })
  })

  describe('paginación del detalle (en el servidor, #1146)', () => {
    const muchas = Array.from({ length: 45 }, (_, i) => ({
      ...detalle[0], id: `x${i + 1}`, producto_nombre: `Producto ${i + 1}`,
    }))
    const paginaPedida = (): number => (mockOpciones.mock.lastCall?.[0] as { pagina: number }).pagina

    /** El servidor: responde la página que pidió el hook, de una lista de `total`. */
    function renderServidor(total: number) {
      mockUseReporte.mockImplementation(() => {
        const pagina = paginaPedida()
        const offset = (pagina - 1) * 20
        return respuesta(reporte({
          detalle: muchas.slice(offset, Math.min(offset + 20, total)),
          detalle_total: total, detalle_filtrado: total, detalle_offset: offset,
          detalle_truncado: offset + 20 < total,
        }))
      })
      mockFetchCompleto.mockResolvedValue(reporte())
      return render(<ReporteMermas formatPrecio={formatPrecio} onRango={onRango} />)
    }

    it('muestra la página que manda el servidor y se llega a todas', async () => {
      renderServidor(45)
      expect(screen.getByText('Producto 20')).toBeInTheDocument()
      expect(screen.queryByText('Producto 21')).not.toBeInTheDocument()
      expect(screen.getByText(/Mostrando 1–20 de 45 registros del período/i)).toBeInTheDocument()

      await userEvent.click(screen.getByRole('button', { name: 'Página 3' }))
      expect(mockOpciones).toHaveBeenLastCalledWith({ pagina: 3, busqueda: '' })
      expect(screen.getByText('Producto 45')).toBeInTheDocument()
      expect(screen.queryByText('Producto 20')).not.toBeInTheDocument()
      expect(screen.getByText(/Mostrando 41–45 de 45/i)).toBeInTheDocument()
    })

    it('la tabla muestra lo que vino, sin cortar en el cliente', () => {
      // La pantalla ya no pagina por su cuenta: si vinieran 45 filas, se ven las 45.
      renderTab(reporte({ detalle: muchas, detalle_total: 45, detalle_filtrado: 45 }))
      expect(screen.getByText('Producto 45')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Página 3' })).toBeInTheDocument()
    })

    it('al buscar vuelve a la página 1', async () => {
      renderServidor(45)
      await userEvent.click(screen.getByRole('button', { name: 'Página 2' }))
      expect(mockOpciones).toHaveBeenLastCalledWith({ pagina: 2, busqueda: '' })
      await userEvent.type(screen.getByLabelText(/Buscar en el detalle/i), 'Producto')
      await waitFor(() => expect(mockOpciones).toHaveBeenLastCalledWith({ pagina: 1, busqueda: 'Producto' }))
      expect(screen.getByRole('button', { name: 'Página 1' })).toHaveAttribute('aria-current', 'page')
    })

    it('cambiar el motivo también vuelve a la página 1', async () => {
      renderServidor(45)
      await userEvent.click(screen.getByRole('button', { name: 'Página 2' }))
      await userEvent.selectOptions(screen.getByLabelText(/^Motivo/i), 'rotura')
      expect(mockOpciones).toHaveBeenLastCalledWith({ pagina: 1, busqueda: '' })
    })

    it('una página que ya no existe retrocede a la última', async () => {
      // La lista dice 45 hasta que se pide la página 3; ahí el servidor contesta
      // que se achicó a 30 (2 páginas) y la página viene vacía.
      renderServidor(45)
      mockUseReporte.mockImplementation(() => {
        const pagina = paginaPedida()
        const offset = (pagina - 1) * 20
        return respuesta(reporte({
          detalle: pagina >= 3 ? [] : muchas.slice(offset, Math.min(offset + 20, 30)),
          detalle_total: 30, detalle_filtrado: 30, detalle_offset: offset,
        }))
      })
      await userEvent.click(screen.getByRole('button', { name: 'Página 3' }))
      await waitFor(() => expect(mockOpciones).toHaveBeenLastCalledWith({ pagina: 2, busqueda: '' }))
      expect(screen.getByRole('button', { name: 'Página 2' })).toHaveAttribute('aria-current', 'page')
    })

    it('mientras llega la página nueva, la anterior se atenúa', () => {
      mockUseReporte.mockReturnValue({ ...respuesta(reporte()), isPlaceholderData: true })
      render(<ReporteMermas formatPrecio={formatPrecio} onRango={onRango} />)
      const tabla = screen.getAllByText('Coca 2L')[0].closest('div[aria-busy]') as HTMLElement
      expect(tabla).toHaveClass('opacity-60')
    })
  })
})
