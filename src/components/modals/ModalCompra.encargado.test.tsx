/** La carga real (ModalCompra) como encargado, y el escaneo sin guardar la foto. */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ProductoDB, ProveedorDBExtended } from '../../types'

const upload = vi.fn((_path: string, _file: File, _opts?: unknown) => Promise.resolve({ data: { path: _path }, error: null }))
const createSignedUrl = vi.fn((ruta: string, _segundos: number) =>
  Promise.resolve({ data: { signedUrl: `https://firmada.test/${ruta}?token=x` }, error: null }))
const invoke = vi.fn((_nombre: string, _opts: { body: unknown }) =>
  Promise.resolve({ data: null as unknown, error: null as unknown }))

vi.mock('../../lib/supabase', () => ({
  supabase: {
    storage: { from: vi.fn(() => ({ upload, createSignedUrl })) },
    functions: { invoke: (nombre: string, opts: { body: unknown }) => invoke(nombre, opts) },
    rpc: vi.fn(),
    from: vi.fn(),
    auth: {
      getSession: vi.fn(() => Promise.resolve({ data: { session: null } })),
      onAuthStateChange: vi.fn(() => ({ data: { subscription: { unsubscribe: vi.fn() } } })),
    },
  },
  setSucursalHeader: vi.fn(),
  getSucursalHeader: vi.fn(() => 3),
}))

vi.mock('../../hooks/queries/useComprasQuery', () => ({
  useCargosPlantillaProveedorQuery: () => ({ data: null, isLoading: false }),
  useCostosAnterioresQuery: () => ({ data: undefined }),
  useComprasMismaFacturaQuery: () => ({ data: [] }),
}))
vi.mock('../../hooks/queries/useCargosCatalogoQuery', () => {
  const conceptos: unknown[] = [], medidas: unknown[] = [], ficha = {}
  return {
    useCargoConceptosQuery: () => ({ data: conceptos }),
    useCargoMedidasQuery: () => ({ data: medidas }),
    useProductoMedidasQuery: () => ({ data: ficha }),
  }
})
// Escáner B (mig 292): la vista previa pide las equivalencias y lo ya comprado
// al proveedor. Acá, sin nada aprendido: el matcher trabaja con el catálogo solo.
vi.mock('../../hooks/queries/useEscaneoQuery', () => {
  const CANDIDATOS_VACIOS = { equivalencias: [], comprados: [] }
  return {
    CANDIDATOS_VACIOS,
    useCandidatosEscaneoQuery: () => ({ data: CANDIDATOS_VACIOS, isLoading: false }),
    useRegistrarEquivalenciasMutation: () => ({ mutateAsync: vi.fn(), isPending: false }),
    guardarEquivalenciasDeCompra: vi.fn().mockResolvedValue(null),
  }
})
vi.mock('../../hooks/queries/useImpuestosInternosQuery', () => ({
  useCatalogoIIQuery: () => ({ data: { encuadres: [], alicuotas: [] } }),
}))
vi.mock('../../components/modals/ModalProveedor', () => ({ default: () => null }))
vi.mock('../../components/modals/ModalImportarCompra', () => ({ default: () => null }))

import ModalCompra from '../../components/modals/ModalCompra'
import { AuthDataProvider, type AuthDataContextValue } from '../../contexts/AuthDataContext'

const PRODUCTOS = [
  { id: 'p1', nombre: 'Manaos Cola 3L', codigo: 'MC3000', stock: 12, costo_sin_iva: 900, impuestos_internos: 8.6956, porcentaje_iva: 21, condicion_iva: 'gravado' },
] as unknown as ProductoDB[]
const PROVEEDORES = [
  { id: 'prov-1', nombre: 'Refres Now SA', cuit: '30-71234567-1' },
] as unknown as ProveedorDBExtended[]

function respuestaOk() {
  return {
    success: true,
    modelo: 'gemini-test',
    advertencias: [
      { nivel: 'aviso', codigo: 'LINEA_ILEGIBLE', linea: 2, mensaje: 'La línea 2 no se leyó con claridad: comparala con el papel.' },
      { nivel: 'error', codigo: 'TOTAL_NO_CUADRA', mensaje: 'Neto + IVA da $12.045,25, pero el total leído es $13.045,25.' },
    ],
    data: {
      version: 2,
      tipoComprobante: 'A',
      tipoFactura: 'FC',
      puntoVenta: '0005',
      numero: '00455160',
      numeroCompleto: '0005-00455160',
      fechaEmision: '2026-09-30',
      proveedor: { nombre: 'Refres Now SA', cuit: '30-71234567-1' },
      condicionVenta: 'Contado',
      items: [
        { codigo: 'MC3000', descripcion: 'Manaos Cola 3L', cantidad: 10, unidad: 'bulto', unidadesPorBulto: 6, precioUnitarioNeto: 1000, bonificacionPct: 10, importeNeto: 9000, alicuotaIva: 21, impuestoInternoMonto: null, legible: true },
        { codigo: null, descripcion: 'PRODUCTO DESCONOCIDO', cantidad: 2, unidad: null, unidadesPorBulto: null, precioUnitarioNeto: 50, bonificacionPct: 0, importeNeto: 100, alicuotaIva: 21, impuestoInternoMonto: null, legible: false },
      ],
      pie: {
        netoGravado: 9100, noGravado: null, exento: null,
        iva: [{ alicuota: 21, monto: 1911 }],
        impuestosInternos: [], percepcionIva: null, percepcionIibb: null, otrosTributos: null,
        descuentosPie: [], total: 13045.25,
      },
      confianza: 0.9,
    },
  }
}

const AUTH = { isAdminOrEncargado: true } as AuthDataContextValue

function renderModal(
  auth: AuthDataContextValue | null = AUTH,
  { productos = PRODUCTOS, onSave = vi.fn(() => Promise.resolve()), extra = {} }: { productos?: ProductoDB[]; onSave?: (...args: unknown[]) => Promise<void>; extra?: Record<string, unknown> } = {},
) {
  const modal = (
    <ModalCompra productos={productos} proveedores={PROVEEDORES} onSave={onSave} onClose={vi.fn()} sucursalId={3} usuarioId="u1" {...extra} />
  )
  const r = render(auth ? <AuthDataProvider value={auth}>{modal}</AuthDataProvider> : modal)
  return Object.assign(userEvent.setup(), { cerrar: r.unmount })
}

function inputArchivo(): HTMLInputElement {
  const input = document.querySelector('input[type="file"]')
  if (!(input instanceof HTMLInputElement)) throw new Error('no hay input de archivo')
  return input
}

beforeEach(() => {
  upload.mockClear(); createSignedUrl.mockClear(); invoke.mockReset(); window.localStorage.clear()
  Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:local'), revokeObjectURL: vi.fn() })
})
const FOTO = () => new File(['foto'], 'foto.jpg', { type: 'image/jpeg' })
async function escanear(user: ReturnType<typeof renderModal>, archivo: File) {
  invoke.mockResolvedValueOnce({ data: respuestaOk(), error: null })
  await user.upload(inputArchivo(), archivo)
  await user.click(await screen.findByRole('button', { name: 'Aplicar datos' }))
  await screen.findByRole('table', { name: 'Líneas de la factura' })
}
const registrar = () => screen.getByRole('button', { name: /Registrar Compra/ })
const QUE_HACER = /ped[íi](le|selo)?.*admin/i

describe('A · el encargado y un producto que no existe', () => {
  it('A-16 al buscarlo, la pantalla dice que se lo pida a un admin, que lo cargado queda guardado, y deja volver a buscar', async () => {
    const onActualizarProductos = vi.fn()
    const user = renderModal(AUTH, { extra: { onActualizarProductos } })
    await user.type(screen.getByPlaceholderText(/Buscar producto por nombre/), 'zzz')
    const vacio = await screen.findByText(/No se encontraron productos/)
    const caja = vacio.parentElement!
    expect(caja).toHaveTextContent(QUE_HACER)
    expect(caja).toHaveTextContent(/guardad|borrador/i)
    await user.click(within(caja).getByRole('button', { name: /volver a buscar/i }))
    expect(onActualizarProductos).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/Crear producto r[aá]pido/i)).toBeNull()
  })
  it('A-17 el admin sigue viendo «Crear producto rápido» y no ese aviso', async () => {
    const user = renderModal(AUTH, { extra: { onCrearProductoRapido: vi.fn() } })
    await user.type(screen.getByPlaceholderText(/Buscar producto por nombre/), 'zzz')
    expect(await screen.findByText(/Crear producto r[aá]pido/i)).toBeInTheDocument()
    expect(screen.queryByText(QUE_HACER)).toBeNull()
  })
  it('A-18 escanea; en el renglón que falta no le dice «creá» y le dice que se lo pida a un admin', async () => {
    const user = renderModal()
    await escanear(user, FOTO())
    expect(screen.queryByRole('button', { name: /Crear producto nuevo/ })).toBeNull()
    const textos = screen.getAllByText(/Faltan resolver/).map(e => e.textContent ?? '')
    expect(textos.length).toBeGreaterThan(0)
    for (const t of textos) expect(t).not.toMatch(/cre[áa]/i)
    expect(document.body.textContent).toMatch(QUE_HACER)
  })
  it('A-19 con el renglón que falta omitido, registra la compra', async () => {
    const onSave = vi.fn((..._a: unknown[]) => Promise.resolve())
    const user = renderModal(AUTH, { onSave })
    await escanear(user, FOTO())
    expect(registrar()).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Omitir la línea 2' }))
    await user.click(registrar())
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1))
    expect(onSave.mock.calls[0][0]).toMatchObject({ items: [{ productoId: 'p1', cantidad: 10 }] })
  })
})

describe('C · la foto de la factura no se guarda', () => {
  it('C-01 escanear manda el archivo a leer y no sube nada al depósito de fotos', async () => {
    const user = renderModal(); const foto = FOTO()
    await escanear(user, foto)
    expect(upload).not.toHaveBeenCalled()
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith('escanear-factura', expect.objectContaining({ body: foto }))
  })
  it('C-02 si la lectura falla o se corta, tampoco quedó nada subido', async () => {
    const user = renderModal()
    invoke.mockResolvedValueOnce({ data: null, error: new Error('Failed to send a request to the Edge Function') })
    await user.upload(inputArchivo(), FOTO())
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1))
    expect(upload).not.toHaveBeenCalled()
  })
  it.each([['foto', () => FOTO()], ['PDF', () => new File(['%PDF-1.7'], 'f.pdf', { type: 'application/pdf' })]])(
    'C-03 «Ver factura» muestra el archivo recién elegido (%s), sin pedírselo al servidor', async (_n, hacer) => {
      const user = renderModal(); const archivo = hacer()
      await escanear(user, archivo)
      await user.click(screen.getByRole('button', { name: 'Ver factura' }))
      await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalledWith(archivo))
      const visor = archivo.type === 'application/pdf' ? await screen.findByTitle('Factura escaneada') : await screen.findByRole('img', { name: 'Factura escaneada' })
      expect(visor).toHaveAttribute('src', expect.stringMatching(/^blob:local/))
      expect(createSignedUrl).not.toHaveBeenCalled()
    })
  it('C-04 al retomar el borrador la lectura sigue, pero en lugar de «Ver factura» dice que la foto no se guarda', async () => {
    const user = renderModal()
    await escanear(user, FOTO())
    user.cerrar()
    const otra = renderModal()
    await otra.click(await screen.findByRole('button', { name: /Retomar borrador/ }))
    await screen.findByRole('table', { name: 'Líneas de la factura' })
    expect(screen.getByText('PRODUCTO DESCONOCIDO')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Ver factura' })).toBeNull()
    expect(screen.getByText(/foto no se guarda/i)).toBeInTheDocument()
  })
})
