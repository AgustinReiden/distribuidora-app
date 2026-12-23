/**
 * ModalPedido — el «+ Nuevo» cliente del pedido (11-1 y 11-5 de la auditoría).
 *
 *  - La base sólo acepta el alta de un preventista con zonas si cae en una de las suyas (mig 359):
 *    la pantalla la pide, con una elegida de entrada cuando se puede proponer.
 *  - A admin y encargado no se les pide.
 *  - El teléfono se puede cargar ahí, y es opcional.
 */
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

const { gps } = vi.hoisted(() => ({
  gps: { resultado: null as null | { status: 'ok'; lat: number; lng: number; accuracy: number } },
}))

vi.mock('../../hooks/queries/usePoliticasComercialesQuery', () => ({
  usePoliticasComercialesQuery: () => ({
    politicas: {
      montoMinimoPedido: 0,
      comisionPctPreventista: 2,
      comisionPctOtros: 0,
      diasAlertaVencimiento: 60,
      diasCriticoVencimiento: 15,
      mostrarSinStock: true,
    },
  }),
}))
vi.mock('../../hooks/queries/useUsuariosQuery', () => ({
  usePreventistasAsignablesQuery: () => ({ data: [] }),
}))
const googleMapsCaido = {
  isLoaded: false,
  isLoading: false,
  error: 'Google Maps no se carga en tests',
  load: async (): Promise<void> => {},
}
vi.mock('../../hooks/useGoogleMaps', () => ({
  useGoogleMaps: () => googleMapsCaido,
  default: () => googleMapsCaido,
  loadGoogleMapsAPI: async (): Promise<void> => {},
}))
vi.mock('../../hooks/useGeolocationCapture', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useGeolocationCapture: () => async () => gps.resultado ?? { status: 'unavailable' },
}))
vi.mock('../../hooks/queries/usePromocionesQuery', () => ({
  usePromoCuposQuery: () => ({ data: undefined }),
  usePromoAcumuladoresMapQuery: () => ({ data: new Map() }),
}))
vi.mock('../../hooks/usePromocionPedido', () => ({
  usePromocionPedido: (items: Array<{ productoId: string; cantidad: number; precioUnitario: number }>) => ({
    preciosResueltos: new Map(),
    faltantes: [],
    promoResolucion: { bonificaciones: [], productosConPromo: new Set<string>() },
    faltantesBonificacion: [],
    itemsFinales: items,
    totalFinal: 0,
    totalOriginal: 0,
    ahorro: 0,
    hayDescuento: false,
    itemsConDescuentoCliente: items,
    totalConDescuentoCliente: 0,
    combos: [],
    combosAplicados: [],
    lineasConCombos: items,
    totalConCombos: 0,
    ahorroCombos: 0,
    hayDescuentoCliente: false,
    hayDescuentoTotal: false,
    descuentoClientePct: new Map<string, number>(),
    descuentoPorCategoria: new Set<string>(),
    isLoading: false,
    moqMap: new Map<string, number>(),
    minimosProducto: undefined,
    violacionesMOQ: [],
    datosPrecio: { cargando: [], fallaron: [], sinSenal: [] },
    entradasDatosPrecio: [],
    reintentarDatosPrecio: () => {},
  }),
}))

import ModalPedido, { type NuevoPedidoState, type ModalPedidoProps } from './ModalPedido'
import { fechaLocalISO } from '../../utils/formatters'
import type { ClienteDB } from '../../types'

const CENTRO = { id: '10', nombre: 'Zona Centro' }
const NORTE = { id: '11', nombre: 'Zona Norte' }

/** Tres clientes ubicados por zona: con menos no hay centroide. Coordenadas inventadas. */
const UBICADOS = [
  ...[0, 1, 2].map(i => ({ id: `c${i}`, nombre_fantasia: `C${i}`, razon_social: `C${i}`, direccion: 'x', zona_id: '10', latitud: -30 + i * 0.001, longitud: -60 })),
  ...[0, 1, 2].map(i => ({ id: `n${i}`, nombre_fantasia: `N${i}`, razon_social: `N${i}`, direccion: 'x', zona_id: '11', latitud: -31 + i * 0.001, longitud: -60 })),
] as unknown as ClienteDB[]

type Extra = Partial<Pick<ModalPedidoProps, 'zonasDelAlta' | 'isAdmin' | 'isPreventista' | 'isEncargado' | 'onVerificarDuplicado'>>

function montar(extra: Extra) {
  const onCrearCliente = vi.fn().mockResolvedValue({ id: '99' })
  const onClose = vi.fn()

  function Harness() {
    const [pedido] = useState<NuevoPedidoState>({
      clienteId: '', items: [], notas: '', formaPago: 'efectivo', estadoPago: 'pendiente',
      montoPagado: 0, fecha: fechaLocalISO(), tipoFactura: 'ZZ',
    })
    return (
      <ModalPedido
        productos={[]}
        clientes={UBICADOS}
        categorias={[]}
        nuevoPedido={pedido}
        guardando={false}
        onClose={onClose}
        onGuardar={() => {}}
        onClienteChange={() => {}}
        onAgregarItem={() => {}}
        onActualizarCantidad={() => {}}
        onCrearCliente={onCrearCliente}
        {...extra}
      />
    )
  }

  const user = userEvent.setup()
  render(<Harness />)
  return { user, onCrearCliente, onClose }
}

const preventista = (zonas: Array<{ id: string; nombre: string }>): Extra => ({ isPreventista: true, zonasDelAlta: zonas })

async function abrirAlta(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: '+ Nuevo' }))
}

async function completarObligatorios(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByPlaceholderText('Nombre fantasia *'), 'Despensa Nueva')
  await user.type(screen.getByPlaceholderText('Nombre completo *'), 'Persona de Prueba')
  await user.type(screen.getByPlaceholderText('Escribí la dirección...'), 'Calle Inventada 1')
}

const selectorZona = () => screen.getByRole('combobox', { name: 'Zona del cliente nuevo' }) as HTMLSelectElement
const opcionesZona = () => Array.from(selectorZona().options).map(o => o.textContent)
const crear = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('button', { name: 'Crear y seleccionar' }))

beforeEach(() => {
  gps.resultado = null
})

describe('11-1: la zona del alta desde el pedido', () => {
  it('con una sola zona, viene elegida y se manda', async () => {
    const { user, onCrearCliente } = montar(preventista([CENTRO]))
    await abrirAlta(user)

    expect(selectorZona().value).toBe('10')
    expect(opcionesZona()).toEqual(['Zona Centro'])

    await completarObligatorios(user)
    await crear(user)
    expect(onCrearCliente).toHaveBeenCalledWith(expect.objectContaining({ zona_id: '10' }))
  })

  it('con varias y sin ubicación, pide elegir y no crea hasta que elija', async () => {
    const { user, onCrearCliente } = montar(preventista([CENTRO, NORTE]))
    await abrirAlta(user)

    expect(selectorZona().value).toBe('')
    expect(opcionesZona()).toEqual(['Elegí una de tus zonas…', 'Zona Centro', 'Zona Norte'])

    await completarObligatorios(user)
    await crear(user)
    expect(onCrearCliente).not.toHaveBeenCalled()
    expect(screen.getByText('Completá: Zona')).toBeInTheDocument()
    expect(selectorZona()).toHaveAttribute('aria-invalid', 'true')

    await user.selectOptions(selectorZona(), '11')
    await crear(user)
    expect(onCrearCliente).toHaveBeenCalledWith(expect.objectContaining({ zona_id: '11' }))
  })

  it('con la ubicación, propone la más cercana y se puede cambiar a mano', async () => {
    gps.resultado = { status: 'ok', lat: -31, lng: -60, accuracy: 10 }
    const { user, onCrearCliente } = montar(preventista([CENTRO, NORTE]))
    await abrirAlta(user)
    await completarObligatorios(user)

    await user.click(screen.getByRole('button', { name: /usar mi ubicación actual/i }))
    expect(selectorZona().value).toBe('11')

    await user.selectOptions(selectorZona(), '10')
    await crear(user)
    expect(onCrearCliente).toHaveBeenCalledWith(expect.objectContaining({ zona_id: '10' }))
  })

  it('sin zonas propias no se muestra el selector ni se manda zona', async () => {
    const { user, onCrearCliente } = montar(preventista([]))
    await abrirAlta(user)

    expect(screen.queryByRole('combobox', { name: 'Zona del cliente nuevo' })).not.toBeInTheDocument()
    await completarObligatorios(user)
    await crear(user)
    expect(onCrearCliente.mock.calls[0][0].zona_id).toBeUndefined()
  })

  it.each([
    ['admin', { isAdmin: true }],
    ['encargado', { isEncargado: true }],
  ])('a %s no se le pide zona', async (_rol, extra) => {
    const { user, onCrearCliente } = montar(extra)
    await abrirAlta(user)

    expect(screen.queryByRole('combobox', { name: 'Zona del cliente nuevo' })).not.toBeInTheDocument()
    await completarObligatorios(user)
    await crear(user)
    expect(onCrearCliente).toHaveBeenCalledTimes(1)
    expect(onCrearCliente.mock.calls[0][0].zona_id).toBeUndefined()
  })

  it('la zona propuesta sola no cuenta como algo tipeado; la elegida a mano sí', async () => {
    const { user, onClose } = montar(preventista([CENTRO, NORTE]))
    await abrirAlta(user)
    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(onClose).toHaveBeenCalledTimes(1)

    await user.selectOptions(selectorZona(), '11')
    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(await screen.findByRole('button', { name: 'Salir igual' })).toBeInTheDocument()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('11-5: el teléfono del alta desde el pedido', () => {
  const telefono = () => screen.getByRole('textbox', { name: 'Teléfono' })

  it('se puede cargar y se manda', async () => {
    const { user, onCrearCliente } = montar({ isAdmin: true })
    await abrirAlta(user)
    await completarObligatorios(user)
    await user.type(telefono(), '381 555-0000')
    await crear(user)

    expect(onCrearCliente).toHaveBeenCalledWith(expect.objectContaining({ telefono: '381 555-0000' }))
  })

  it('es opcional', async () => {
    const { user, onCrearCliente } = montar({ isAdmin: true })
    await abrirAlta(user)
    await completarObligatorios(user)
    await crear(user)

    expect(onCrearCliente).toHaveBeenCalledTimes(1)
    expect(onCrearCliente.mock.calls[0][0].telefono).toBe('')
  })

  it('a medio tipear no se guarda (mismo mínimo que el formulario de Clientes)', async () => {
    const { user, onCrearCliente } = montar({ isAdmin: true })
    await abrirAlta(user)
    await completarObligatorios(user)
    await user.type(telefono(), '381')
    await crear(user)

    expect(onCrearCliente).not.toHaveBeenCalled()
    expect(screen.getByText('El teléfono debe tener al menos 8 dígitos')).toBeInTheDocument()
  })
})

describe('crear igual, con el aviso de posible duplicado a la vista', () => {
  const duplicado = async () => ({ bloquea: false, avisa: true, motivo: null, distancia_m: null, cliente_visible: null })

  it('vuelve a validar lo que se cambió después del aviso', async () => {
    const { user, onCrearCliente } = montar({ isAdmin: true, onVerificarDuplicado: duplicado })
    await abrirAlta(user)
    await completarObligatorios(user)
    await crear(user)
    const crearIgual = await screen.findByRole('button', { name: /crear igual/i })

    await user.type(screen.getByRole('textbox', { name: 'Teléfono' }), '3877')
    await user.click(crearIgual)

    expect(onCrearCliente).not.toHaveBeenCalled()
    expect(screen.getByText('El teléfono debe tener al menos 8 dígitos')).toBeInTheDocument()
  })

  it('con todo en orden, crea y marca el duplicado como confirmado', async () => {
    const { user, onCrearCliente } = montar({ isAdmin: true, onVerificarDuplicado: duplicado })
    await abrirAlta(user)
    await completarObligatorios(user)
    await crear(user)
    await user.click(await screen.findByRole('button', { name: /crear igual/i }))

    expect(onCrearCliente).toHaveBeenCalledWith(expect.objectContaining({ duplicadoConfirmado: true }))
  })
})
