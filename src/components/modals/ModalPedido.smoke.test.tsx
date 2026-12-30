/**
 * ModalPedido — smoke de caracterización del ALTA DE PEDIDO.
 *
 * Es el flujo más caro de romper de toda la app: lo usa el preventista parado en
 * el mostrador, con el cliente esperando. Tenía 1303 líneas y cero tests.
 *
 * Estos tests NO juzgan el comportamiento: lo FIJAN tal como está hoy, por rol
 * ARIA y por texto visible, para que un rediseño de la UI (el pase a bottom
 * sheet en mobile) se ponga rojo si mueve algo que importa. Por eso no hay una
 * sola aserción sobre clases de Tailwind: el acoplamiento a clases es
 * justamente lo que el rediseño viene a romper.
 *
 * Tres cosas que conviene saber antes de leerlos:
 *
 *  - `onGuardar` NO recibe payload: es `() => void`. El pedido que se persiste
 *    lo arma `PedidosContainer` con su propio `nuevoPedido`. Acá el harness
 *    reproduce ese estado con los mismos handlers del container y se lo pasa al
 *    spy, así que lo que se asevera es "qué estado quedó armado cuando el modal
 *    pidió guardar".
 *  - El cajón del carrito vive SIEMPRE en el DOM y se tapa con
 *    `aria-hidden={!carritoAbierto}`. Las queries por ROL lo respetan (las de
 *    texto no), así que "está en el carrito" se prueba abriendo el cajón — y eso
 *    es parte de lo que hay que conservar.
 *  - Los `<select>` del cajón (Forma de Pago, Estado de Pago, Preventista) NO
 *    tienen nombre accesible: su `<label>` es un hermano suelto, sin `htmlFor`
 *    ni anidado. Por eso se los busca por `getByDisplayValue` (la opción
 *    elegida), que sigue siendo comportamiento observable y no estructura. El
 *    único que sí tiene nombre es el toggle FC/ZZ del header.
 */
import { useState } from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { asentar, atras } from '../../test/atrasHelpers'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent, { PointerEventsCheckLevel } from '@testing-library/user-event'

// Fixtures mutables de los hooks mockeados. `vi.mock` se hoistea arriba de los
// imports, así que las factories no pueden capturar consts de este módulo.
const { estadoMock } = vi.hoisted(() => ({
  estadoMock: {
    /** Lo vencido que hay, por producto. */
    vencidos: undefined as undefined | Array<{ producto_id: number; vencidas: number; desde: string }>,
    /** Compra mínima de la sucursal (migs 204/205). 0 = sin política. */
    montoMinimoPedido: 0,
    /** #1656: modo y cargo de la compra mínima (por defecto: bloquear, sin envío). */
    modoMinimoPedido: 'bloquear' as 'bloquear' | 'cargo' | 'escalas',
    montoEnvioGratis: 0,
    cargoEnvioPedido: 0,
    /** #1656: clientes de más para los casos de excepciones. */
    clientesExtra: [] as Array<Record<string, unknown>>,
    /** Política `mostrarSinStock` (default true = lo de siempre). */
    mostrarSinStock: true,
    /** Días hacia atrás de la fecha del pedido (#1514). undefined = la política no lo trae. */
    diasAtrasFechaPedido: undefined as number | undefined,
    /** Productos extra sobre PRODUCTOS (ej. un desactivado). */
    productosExtra: [] as Array<Record<string, unknown>>,
    bonificaciones: [] as Array<{
      productoId: string
      promoId: string
      promoNombre: string
      cantidadBonificacion: number
      descripcionRegalo?: string
    }>,
    /** Mínimo de venta por producto (mig 147). Alimenta el badge, el piso al
     *  agregar y el `moqMap` del carrito. */
    minimosProducto: undefined as Map<string, number> | undefined,
    /** FRV-1 (#1559): lo que el hook REPORTA que falta cargar para preciar. Por defecto, nada. */
    datosPrecio: { cargando: [] as string[], fallaron: [] as string[], sinSenal: [] as string[] },
    reintentarDatosPrecio: vi.fn(),
    /** Las opciones con que el modal llamó al hook en el último render. */
    opcionesCombos: undefined as { promosFallanConDato?: boolean } | undefined,
    /** Lo que el hook REPORTA como incumplido. Ver el test de MOQ. */
    violacionesMOQ: [] as Array<{
      productoId: string
      cantidadActual: number
      cantidadMinima: number
    }>,
    faltantes: [] as Array<{
      grupoNombre: string
      faltante: number
      precioTier: number
      etiqueta?: string
    }>,
    faltantesBonificacion: [] as Array<{
      productoId: string
      promoNombre: string
      faltante: number
      bonificacion: number
    }>,
    hayDescuentoTotal: false,
    totalOriginal: 0,
    totalConDescuentoCliente: 0,
    /** Padrón del selector "Preventista asignado *" (solo admin). */
    preventistasAsignables: [] as Array<{ id: string; nombre: string }>,
    /** #1194: lo que el hook sugiere de combos. */
    sugerenciasCombos: [] as Array<{
      comboId: string
      nombre: string
      agregar: Array<{ productoId: string; cantidad: number }>
      ahorro: number
    }>,
    /** #1194: las opciones de sugerencia que el modal le pasó al hook en el último render. */
    opcionesSugerencia: undefined as undefined | {
      precioDe: (pid: string) => number
      puedeAgregar: (pid: string, agregar: number, total: number) => boolean
      descartados?: ReadonlySet<string>
    },
  },
}))

vi.mock('../../hooks/queries/usePoliticasComercialesQuery', () => ({
  usePoliticasComercialesQuery: () => ({
    politicas: {
      montoMinimoPedido: estadoMock.montoMinimoPedido,
      modoMinimoPedido: estadoMock.modoMinimoPedido,
      montoEnvioGratis: estadoMock.montoEnvioGratis,
      cargoEnvioPedido: estadoMock.cargoEnvioPedido,
      comisionPctPreventista: 2,
      comisionPctOtros: 0,
      diasAlertaVencimiento: 60,
      diasCriticoVencimiento: 15,
      mostrarSinStock: estadoMock.mostrarSinStock,
      diasAtrasFechaPedido: estadoMock.diasAtrasFechaPedido,
    },
  }),
}))

vi.mock('../../hooks/queries/useUsuariosQuery', () => ({
  usePreventistasAsignablesQuery: () => ({ data: estadoMock.preventistasAsignables }),
}))

// El alta rápida de cliente monta `AddressAutocomplete`, que carga la API de
// Google por script. Sin red ni API key el hook real haría un `setInterval` de
// 15s: se mockea en error, que es el modo degradado que el componente ya sabe
// mostrar ("Autocompletado no disponible. Escribí la dirección manualmente.").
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

// Las tres capas de precio (promo → mayorista → descuento del cliente) tienen
// sus propios tests; acá interesa la pantalla. Por defecto se devuelve una
// resolución neutra: sin promos ni escalas, el total que muestra el modal es la
// suma cruda de `precioUnitario * cantidad`.
vi.mock('../../hooks/queries/usePromocionesQuery', () => ({
  usePromoCuposQuery: () => ({ data: undefined }),
  usePromoAcumuladoresMapQuery: () => ({ data: new Map() }),
}))

vi.mock('../../hooks/usePromocionPedido', () => ({
  usePromocionPedido: (
    items: Array<{ productoId: string; cantidad: number; precioUnitario: number }>,
    _fecha?: unknown,
    _overrides?: unknown,
    _eliminadas?: unknown,
    _contexto?: unknown,
    opcionesCombos?: { sugerencias?: typeof estadoMock.opcionesSugerencia; promosFallanConDato?: boolean },
  ) => {
    estadoMock.opcionesSugerencia = opcionesCombos?.sugerencias
    estadoMock.opcionesCombos = opcionesCombos
    // Mismo cálculo que `construirMOQMap`: sólo los mínimos > 1 y sólo de lo que
    // ya está en el carrito. Es el que fija el piso de los controles -/+ y del
    // input de cantidad.
    const moqMap = new Map<string, number>()
    for (const item of items) {
      const moq = estadoMock.minimosProducto?.get(String(item.productoId))
      if (moq && moq > 1) moqMap.set(String(item.productoId), moq)
    }
    return {
      preciosResueltos: new Map(),
      faltantes: estadoMock.faltantes,
      promoResolucion: {
        bonificaciones: estadoMock.bonificaciones,
        productosConPromo: new Set<string>(),
      },
      faltantesBonificacion: estadoMock.faltantesBonificacion,
      itemsFinales: items,
      totalFinal: 0,
      totalOriginal: estadoMock.totalOriginal,
      ahorro: 0,
      hayDescuento: false,
      itemsConDescuentoCliente: items,
      totalConDescuentoCliente: estadoMock.totalConDescuentoCliente,
      // #1191: sin combos, las líneas y el total son los mismos.
      combos: [],
      combosAplicados: [],
      lineasConCombos: items,
      totalConCombos: estadoMock.totalConDescuentoCliente,
      ahorroCombos: 0,
      sugerenciasCombos: estadoMock.sugerenciasCombos,
      hayDescuentoCliente: false,
      hayDescuentoTotal: estadoMock.hayDescuentoTotal,
      descuentoClientePct: new Map<string, number>(),
      descuentoPorCategoria: new Set<string>(),
      isLoading: false,
      moqMap,
      minimosProducto: estadoMock.minimosProducto,
      violacionesMOQ: estadoMock.violacionesMOQ,
      datosPrecio: estadoMock.datosPrecio,
      entradasDatosPrecio: [],
      reintentarDatosPrecio: estadoMock.reintentarDatosPrecio,
    }
  },
}))

import ModalPedido, { type NuevoPedidoState } from './ModalPedido'
import { reiniciarAtrasModales } from '../../utils/atrasModales'
import type { PatchHorarioCliente } from '../ui/BloqueHorarioRequerido'
import { fechaLocalISO } from '../../utils/formatters'
import type { ClienteDB, ProductoDB } from '../../types'
import type { VeredictoDuplicadoRPC } from '../../utils/duplicadoCliente'
import { sumarDeA } from '../../utils/ventaDeA'

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const PRODUCTOS: ProductoDB[] = [
  { id: '1', nombre: 'Gaseosa Cola 2L', precio: 1250, stock: 40, categoria: 'Bebidas' },
  { id: '2', nombre: 'Galletitas Surtidas', precio: 800, stock: 3, categoria: 'Almacen' },
  // Agotado: se LISTA igual, deshabilitado y con el motivo (no se filtra).
  { id: '3', nombre: 'Agua sin Gas 500cc', precio: 900, stock: 0, categoria: 'Bebidas' },
]

const CLIENTES: ClienteDB[] = [
  {
    id: '10',
    nombre_fantasia: 'Kiosco El Sol',
    razon_social: 'El Sol SRL',
    direccion: 'San Martin 100',
    horarios_atencion: '08:00-18:00',
    // Preselecciona FC al elegirlo (mig 116). Ver el camino feliz.
    tipo_factura_default: 'FC',
  },
  {
    id: '11',
    nombre_fantasia: 'Almacen Dona Rosa',
    razon_social: 'Rosa SA',
    direccion: 'Belgrano 250',
    horarios_atencion: '09:00-13:00',
    // Deuda previa: sólo se avisa si el rol puede verla (`puedeVerDeuda`).
    saldo_cuenta: 12345,
  },
  {
    id: '12',
    nombre_fantasia: 'Feria La Banda',
    razon_social: 'Banda SRL',
    direccion: 'Ruta 9 Km 4',
    // Sin horario cargado (mig 157): bloquea el confirmar hasta resolverlo.
  },
  {
    id: '13',
    nombre_fantasia: 'Empresa Propia Interna',
    razon_social: 'Propia SRL',
    direccion: 'Avenida Interna 1',
    horarios_atencion: '08:00-17:00',
    // Habilitado para vale blanco: el pedido nace VB (consumo interno).
    tipo_factura_default: 'VB',
  },
  {
    id: '14',
    nombre_fantasia: 'Despensa Saldo Favor',
    razon_social: 'Despensa SRL',
    direccion: 'Mitre 400',
    horarios_atencion: '08:00-18:00',
    // #1503: $400 a favor. La boleta nueva los absorbe al crearse (#1469).
    saldo_cuenta: -400,
  },
]

const CATEGORIAS = ['Bebidas', 'Almacen']

/**
 * `formatPrecio` usa Intl es-AR: mete un espacio DURO (U+00A0) entre el signo y
 * el número. El normalizador de testing-library lo colapsa a un espacio común,
 * así que acá se escribe con espacio normal.
 */
const TOTAL_SEIS_UNIDADES = '$ 7.500,00'

interface HarnessProps {
  onGuardarSpy: (payload: NuevoPedidoState) => void
  onCloseSpy?: () => void
  /** D56: si viene, el modal muestra la oferta de la cola. */
  onGuardarEnColaSpy?: () => void
  onEliminarPromoSpy?: (promoId: string, promoNombre: string) => void
  onRestaurarPromoSpy?: (promoId: string) => void
  onActualizarPrecioSpy?: (productoId: string, precio: number) => void
  onCrearClienteSpy?: (cliente: Record<string, unknown>) => void
  onGuardarHorarioSpy?: (clienteId: string, patch: PatchHorarioCliente) => void
  onVerificarDuplicado?: (data: {
    direccion: string | null
    latitud: number | null
    longitud: number | null
  }) => Promise<VeredictoDuplicadoRPC>
  isAdmin?: boolean
  isEncargado?: boolean
  guardando?: boolean
  isOffline?: boolean
  puedeVerDeuda?: boolean
  promosEliminadas?: Array<{ promoId: string; promoNombre: string }>
}

/**
 * Reproduce el cableado real de `PedidosContainer` (líneas 2033-2140): el modal
 * no tiene el estado del pedido, sólo avisa cambios. Los handlers son copia de
 * los que el container le pasa hoy, incluidas las dos reglas que viven en el
 * container y no en el modal:
 *
 *  - `onClienteChange` preselecciona `tipoFactura` con el `tipo_factura_default`
 *    del cliente (mig 116), leyendo la lista de clientes del render actual —
 *    igual que el container, que todavía no refetcheó cuando el alta rápida
 *    acaba de crear uno.
 *  - `onEstadoPagoChange` resetea `montoPagado` al salir de "parcial".
 *  - `onAgregarItem` usa el `cantidad` que manda el modal (el mínimo de venta,
 *    mig 147) sólo la primera vez; si ya está en el carrito suma de a uno.
 *
 * La lista de clientes es estado del harness porque dos flujos la modifican:
 * el alta rápida (crea uno) y el bloque de horario (le parchea el horario).
 */
function Harness({
  onGuardarSpy,
  onCloseSpy,
  onGuardarEnColaSpy,
  onEliminarPromoSpy,
  onRestaurarPromoSpy,
  onActualizarPrecioSpy,
  onCrearClienteSpy,
  onGuardarHorarioSpy,
  onVerificarDuplicado,
  isAdmin,
  isEncargado,
  guardando,
  isOffline,
  puedeVerDeuda,
  promosEliminadas,
}: HarnessProps) {
  const [clientes, setClientes] = useState<ClienteDB[]>([...CLIENTES, ...(estadoMock.clientesExtra as unknown as ClienteDB[])])
  const [pedido, setPedido] = useState<NuevoPedidoState>({
    clienteId: '',
    items: [],
    notas: '',
    formaPago: 'efectivo',
    estadoPago: 'pendiente',
    montoPagado: 0,
    fecha: fechaLocalISO(),
    tipoFactura: 'ZZ',
  })

  return (
    <ModalPedido
      vencidos={estadoMock.vencidos}
      productos={[...PRODUCTOS, ...estadoMock.productosExtra] as ProductoDB[]}
      clientes={clientes}
      categorias={CATEGORIAS}
      nuevoPedido={pedido}
      guardando={guardando ?? false}
      isAdmin={isAdmin}
      isEncargado={isEncargado}
      isOffline={isOffline}
      puedeVerDeuda={puedeVerDeuda}
      currentUserId="u-1"
      promosEliminadas={promosEliminadas}
      onClose={() => onCloseSpy?.()}
      onGuardar={() => onGuardarSpy(pedido)}
      onGuardarEnCola={onGuardarEnColaSpy}
      onClienteChange={(clienteId) =>
        setPedido(prev => ({
          ...prev,
          clienteId,
          tipoFactura:
            clientes.find(c => String(c.id) === String(clienteId))?.tipo_factura_default ?? 'ZZ',
        }))
      }
      onAgregarItem={(productoId, cantidad = 1, precio) => {
        setPedido(prev => {
          const existe = prev.items.find(i => i.productoId === productoId)
          const todos = [...PRODUCTOS, ...estadoMock.productosExtra] as ProductoDB[]
          if (existe) {
            return {
              ...prev,
              items: prev.items.map(i =>
                i.productoId === productoId ? { ...i, cantidad: sumarDeA(i.cantidad, todos.find(p => p.id === productoId)?.venta_de_a as number | undefined) } : i,
              ),
            }
          }
          const producto = PRODUCTOS.find(p => p.id === productoId)
          return {
            ...prev,
            items: [
              ...prev.items,
              { productoId, cantidad, precioUnitario: precio ?? producto?.precio ?? 0 },
            ],
          }
        })
      }}
      onActualizarCantidad={(productoId, cantidad) => {
        setPedido(prev =>
          cantidad <= 0
            ? { ...prev, items: prev.items.filter(i => i.productoId !== productoId) }
            : {
                ...prev,
                items: prev.items.map(i =>
                  i.productoId === productoId ? { ...i, cantidad } : i,
                ),
              },
        )
      }}
      onActualizarPrecio={(productoId, precio) => {
        onActualizarPrecioSpy?.(productoId, precio)
        setPedido(prev => ({
          ...prev,
          items: prev.items.map(i =>
            i.productoId === productoId
              ? { ...i, precioUnitario: precio, precioOverride: true }
              : i,
          ),
        }))
      }}
      onCrearCliente={async (clienteData) => {
        onCrearClienteSpy?.(clienteData)
        const creado: ClienteDB = {
          id: '99',
          nombre_fantasia: String(clienteData.nombreFantasia ?? ''),
          razon_social: String(clienteData.razonSocial ?? ''),
          direccion: String(clienteData.direccion ?? ''),
          horarios_atencion: String(clienteData.horariosAtencion ?? ''),
        }
        setClientes(prev => [...prev, creado])
        return { id: '99' }
      }}
      onGuardarHorarioCliente={async (clienteId, patch) => {
        onGuardarHorarioSpy?.(clienteId, patch)
        setClientes(prev =>
          prev.map(c => (String(c.id) === clienteId ? { ...c, ...patch } : c)),
        )
      }}
      onVerificarDuplicado={onVerificarDuplicado}
      onNotasChange={(notas) => setPedido(prev => ({ ...prev, notas }))}
      onFechaChange={(fecha) => setPedido(prev => ({ ...prev, fecha }))}
      onFormaPagoChange={(formaPago) => setPedido(prev => ({ ...prev, formaPago }))}
      onEstadoPagoChange={(estadoPago) =>
        setPedido(prev => ({
          ...prev,
          estadoPago,
          // Al salir de "parcial" el monto tipeado deja de tener sentido:
          // si queda, se cobraría de más al confirmar.
          montoPagado: estadoPago === 'parcial' ? prev.montoPagado : 0,
        }))
      }
      onMontoPagadoChange={(montoPagado) => setPedido(prev => ({ ...prev, montoPagado }))}
      onTipoFacturaChange={(tipoFactura) => setPedido(prev => ({ ...prev, tipoFactura }))}
      onPreventistaChange={(preventistaId) => setPedido(prev => ({ ...prev, preventistaId }))}
      onExcepcionChange={(c) => setPedido(prev => ({
        ...prev,
        ...(c.minimo !== undefined ? { excepcionMinimo: c.minimo } : {}),
        ...(c.envio !== undefined ? { excepcionEnvio: c.envio } : {}),
        ...(c.motivo !== undefined ? { excepcionMotivo: c.motivo } : {}),
      }))}
      onEliminarPromoCreacion={onEliminarPromoSpy}
      onRestaurarPromoCreacion={onRestaurarPromoSpy}
    />
  )
}

interface OpcionesMontaje {
  /**
   * Apaga el chequeo de `pointer-events` de userEvent. Sólo para probar el
   * click AFUERA del modal: Radix le pone `pointer-events: none` al `body`
   * mientras el diálogo está abierto, así que sin esto userEvent se niega a
   * tocarlo y el guard de `onInteractOutside` queda sin probar.
   */
  permitirClickAfuera?: boolean
}

function montar(props: Partial<HarnessProps> = {}, opciones: OpcionesMontaje = {}) {
  const onGuardarSpy = vi.fn()
  const onCloseSpy = vi.fn()
  const onEliminarPromoSpy = vi.fn()
  const onRestaurarPromoSpy = vi.fn()
  const onActualizarPrecioSpy = vi.fn()
  const onCrearClienteSpy = vi.fn()
  const onGuardarHorarioSpy = vi.fn()
  const user = userEvent.setup(
    opciones.permitirClickAfuera
      ? { pointerEventsCheck: PointerEventsCheckLevel.Never }
      : {},
  )
  render(
    <Harness
      onGuardarSpy={onGuardarSpy}
      onCloseSpy={onCloseSpy}
      onEliminarPromoSpy={onEliminarPromoSpy}
      onRestaurarPromoSpy={onRestaurarPromoSpy}
      onActualizarPrecioSpy={onActualizarPrecioSpy}
      onCrearClienteSpy={onCrearClienteSpy}
      onGuardarHorarioSpy={onGuardarHorarioSpy}
      {...props}
    />,
  )
  return {
    user,
    onGuardarSpy,
    onCloseSpy,
    onEliminarPromoSpy,
    onRestaurarPromoSpy,
    onActualizarPrecioSpy,
    onCrearClienteSpy,
    onGuardarHorarioSpy,
  }
}

/** El botón inferior izquierdo: abre el cajón y cuenta lo cargado. */
const botonCarrito = () =>
  screen.getByRole('button', { name: /unidad|unidades|sin productos/i })

const botonConfirmar = () => screen.getByRole('button', { name: 'Confirmar' })

/** Elige el cliente por el buscador (mínimo 2 caracteres para que liste). */
async function elegirCliente(user: ReturnType<typeof userEvent.setup>, nombre: string) {
  await user.type(screen.getByPlaceholderText(/buscar por nombre/i), nombre)
  await user.click(await screen.findByRole('option', { name: new RegExp(nombre, 'i') }))
}

/** Filtra el catálogo y toca la fila del producto (el "+ Agregar" de la fila). */
async function agregarProducto(
  user: ReturnType<typeof userEvent.setup>,
  busqueda: string,
) {
  const buscador = screen.getByPlaceholderText(/buscar producto/i)
  await user.clear(buscador)
  await user.type(buscador, busqueda)
  await user.click(screen.getByText('+ Agregar'))
}

/**
 * Tab hasta que el foco cae en `destino`, como lo haría quien no usa el mouse.
 * El foco da la vuelta adentro del diálogo (trap de Radix), así que el tope
 * evita un bucle si el elemento no es alcanzable: en ese caso falla el expect.
 */
async function tabHasta(user: ReturnType<typeof userEvent.setup>, destino: HTMLElement) {
  for (let i = 0; i < 40 && document.activeElement !== destino; i++) {
    await user.tab()
  }
  expect(destino).toHaveFocus()
}

beforeEach(() => {
  estadoMock.vencidos = undefined
  estadoMock.montoMinimoPedido = 0
  estadoMock.modoMinimoPedido = 'bloquear'
  estadoMock.montoEnvioGratis = 0
  estadoMock.cargoEnvioPedido = 0
  estadoMock.clientesExtra = []
  estadoMock.mostrarSinStock = true
  estadoMock.diasAtrasFechaPedido = undefined
  estadoMock.productosExtra = []
  estadoMock.bonificaciones = []
  estadoMock.minimosProducto = undefined
  estadoMock.violacionesMOQ = []
  estadoMock.datosPrecio = { cargando: [], fallaron: [], sinSenal: [] }
  estadoMock.reintentarDatosPrecio.mockClear()
  estadoMock.faltantes = []
  estadoMock.faltantesBonificacion = []
  estadoMock.hayDescuentoTotal = false
  estadoMock.totalOriginal = 0
  estadoMock.totalConDescuentoCliente = 0
  estadoMock.preventistasAsignables = []
  estadoMock.sugerenciasCombos = []
  estadoMock.opcionesSugerencia = undefined
})

// ---------------------------------------------------------------------------

describe('ModalPedido — estado inicial', () => {
  it('abre con el catálogo cargado, el carrito vacío y el confirmar deshabilitado', () => {
    montar()

    expect(screen.getByRole('dialog', { name: 'Nuevo Pedido' })).toBeInTheDocument()
    expect(screen.getByText('Gaseosa Cola 2L')).toBeInTheDocument()
    expect(screen.getByText('Galletitas Surtidas')).toBeInTheDocument()
    expect(screen.queryByText('No se encontraron productos')).not.toBeInTheDocument()

    // Sin items: no hay carrito que abrir ni pedido que confirmar.
    expect(botonCarrito()).toHaveAccessibleName(/sin productos/i)
    expect(botonCarrito()).toBeDisabled()
    expect(botonConfirmar()).toBeDisabled()
  })

  it('lista el producto agotado con el motivo y no lo deja agregar', async () => {
    const { user } = montar()

    // Se ve —el vendedor tiene que poder distinguir "no existe" de "está
    // agotado"— pero la fila no agrega nada al tocarla.
    expect(screen.getByText('Agua sin Gas 500cc')).toBeInTheDocument()
    expect(screen.getByText('Sin stock')).toBeInTheDocument()
    expect(screen.getByText('No disponible')).toBeInTheDocument()

    await user.click(screen.getByText('Agua sin Gas 500cc'))

    expect(botonCarrito()).toHaveAccessibleName(/sin productos/i)
    expect(botonConfirmar()).toBeDisabled()
  })

  it('el carrusel de categorías filtra el catálogo y el buscador vacío lo dice', async () => {
    const { user } = montar()

    // Las flechas del carrusel sólo scrollean (no se pueden clickear en jsdom:
    // `Element.scrollBy` no existe), pero sus nombres accesibles son parte del
    // contrato: sin ellos el carrusel queda inoperable con teclado.
    expect(screen.getByRole('button', { name: 'Anterior categoría' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Siguiente categoría' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Bebidas' }))
    expect(screen.getByText('Gaseosa Cola 2L')).toBeInTheDocument()
    expect(screen.queryByText('Galletitas Surtidas')).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Todos' }))
    expect(screen.getByText('Galletitas Surtidas')).toBeInTheDocument()

    // Estado vacío en positivo: el cartel aparece, no se esconde el buscador.
    await user.type(screen.getByPlaceholderText(/buscar producto/i), 'zzz')
    expect(screen.getByText('No se encontraron productos')).toBeInTheDocument()
  })
})

describe('ModalPedido — catálogo con teclado (#853)', () => {
  it('Tab hasta la fila de un producto y Enter (o Espacio) lo agregan al carrito, sin mouse', async () => {
    const { user } = montar()

    // Cada fila es un botón, y su nombre accesible incluye el del producto.
    const cola = screen.getByRole('button', { name: /Gaseosa Cola 2L/ })
    expect(cola).toHaveAttribute('aria-disabled', 'false')
    await tabHasta(user, cola)
    await user.keyboard('{Enter}')

    expect(botonCarrito()).toHaveAccessibleName(/1 unidad/)
    expect(botonCarrito()).toBeEnabled()

    // Espacio también: la siguiente fila del catálogo.
    const galletitas = screen.getByRole('button', { name: /Galletitas Surtidas/ })
    await tabHasta(user, galletitas)
    await user.keyboard(' ')
    expect(botonCarrito()).toHaveAccessibleName(/2 unidades/)

    // Y están de verdad en el carrito.
    await user.click(botonCarrito())
    expect(screen.getByRole('heading', { name: 'Productos en el pedido (2)' })).toBeInTheDocument()
  })

  it('la fila sin stock se alcanza con Tab pero Enter y Espacio no la agregan', async () => {
    const { user } = montar()

    // Agotado: se sigue pudiendo enfocar (el lector de pantalla lee el motivo),
    // pero está marcado aria-disabled y no hace nada.
    const agotado = screen.getByRole('button', { name: /Agua sin Gas 500cc/ })
    expect(agotado).toHaveAttribute('aria-disabled', 'true')
    await tabHasta(user, agotado)
    await user.keyboard('{Enter}')
    await user.keyboard(' ')

    expect(botonCarrito()).toHaveAccessibleName(/sin productos/i)
    expect(botonCarrito()).toBeDisabled()
    expect(botonConfirmar()).toBeDisabled()
  })
})

describe('ModalPedido — camino feliz', () => {
  it('elige cliente, carga un producto, cambia la cantidad y confirma una sola vez', async () => {
    const { user, onGuardarSpy } = montar()

    await elegirCliente(user, 'Kiosco El Sol')
    // El cliente elegido reemplaza al buscador por su ficha.
    expect(screen.getByText('San Martin 100')).toBeInTheDocument()

    await agregarProducto(user, 'Gaseosa')
    expect(botonCarrito()).toHaveAccessibleName(/1 unidad/)
    expect(botonCarrito()).toBeEnabled()

    // El cajón del carrito: recién con él abierto se llega a la cantidad.
    await user.click(botonCarrito())
    expect(screen.getByRole('heading', { name: 'Productos en el pedido (1)' })).toBeInTheDocument()

    const cantidad = screen.getByRole('textbox', { name: 'Cantidad' })
    await user.clear(cantidad)
    await user.type(cantidad, '6')
    await user.keyboard('{Enter}')

    // El monto sale TRES veces a la vez y las tres tienen que seguir estando:
    // el subtotal de la línea, la fila "Total" del cajón y la barra de abajo,
    // que es la única que el preventista lee sin abrir el cajón.
    expect(botonCarrito()).toHaveAccessibleName(/6 unidades/)
    expect(screen.getAllByText(TOTAL_SEIS_UNIDADES)).toHaveLength(3)

    await user.click(botonConfirmar())

    expect(onGuardarSpy).toHaveBeenCalledTimes(1)
    expect(onGuardarSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        clienteId: '10',
        items: [
          expect.objectContaining({ productoId: '1', cantidad: 6, precioUnitario: 1250 }),
        ],
        // Lo ÚNICO que el modal produce además de cliente e items: el
        // `tipo_factura_default` del cliente elegido, preseleccionado al
        // elegirlo (mig 116). Kiosco El Sol es 'FC'; un cliente sin default
        // entra como 'ZZ'.
        tipoFactura: 'FC',
      }),
    )
  })

  it('el toggle FC/ZZ del header arranca en el default del cliente y se puede pisar', async () => {
    const { user, onGuardarSpy } = montar()

    const toggle = screen.getByRole('combobox', { name: 'Tipo de factura' })
    expect(toggle).toHaveValue('ZZ')

    await elegirCliente(user, 'Kiosco El Sol')
    expect(toggle).toHaveValue('FC')

    // Pisable por pedido: el default del cliente es una preselección, no una regla.
    await user.selectOptions(toggle, 'ZZ')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonConfirmar())

    expect(onGuardarSpy).toHaveBeenCalledWith(
      expect.objectContaining({ tipoFactura: 'ZZ' }),
    )
  })

  it('la forma y el estado de pago viajan en el pedido, y "parcial" pide el monto', async () => {
    const { user, onGuardarSpy } = montar()

    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())

    await user.selectOptions(screen.getByDisplayValue('Efectivo'), 'transferencia')
    await user.selectOptions(screen.getByDisplayValue('Pendiente'), 'parcial')

    // El bloque del monto parcial sólo existe con estadoPago === 'parcial'.
    expect(screen.getByText('Monto del pago parcial *')).toBeInTheDocument()
    await user.selectOptions(screen.getByDisplayValue('Parcial'), 'pagado')
    expect(screen.queryByText('Monto del pago parcial *')).not.toBeInTheDocument()

    await user.click(botonConfirmar())

    expect(onGuardarSpy).toHaveBeenCalledWith(
      expect.objectContaining({ formaPago: 'transferencia', estadoPago: 'pagado' }),
    )
  })

  it('el cajón del carrito se abre y se cierra desde el botón que cuenta las unidades', async () => {
    const { user } = montar()

    await agregarProducto(user, 'Gaseosa')
    expect(botonCarrito()).toHaveAttribute('aria-expanded', 'false')
    // Cerrado, el contenido del cajón queda tapado con aria-hidden: las queries
    // por rol no lo ven. Esto es lo que el rediseño a bottom sheet tiene que
    // seguir cumpliendo.
    expect(
      screen.queryByRole('heading', { name: /productos en el pedido/i }),
    ).not.toBeInTheDocument()

    await user.click(botonCarrito())
    expect(botonCarrito()).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('heading', { name: 'Productos en el pedido (1)' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Cantidad' })).toBeInTheDocument()

    await user.click(botonCarrito())
    expect(botonCarrito()).toHaveAttribute('aria-expanded', 'false')
    expect(
      screen.queryByRole('heading', { name: /productos en el pedido/i }),
    ).not.toBeInTheDocument()
  })

  it('los controles +, − y el tacho del item del carrito mueven la cantidad y lo borran', async () => {
    const { user } = montar()

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())

    // Con una sola unidad el − está apagado: el piso es 1 (o el mínimo de venta).
    expect(screen.getByRole('button', { name: '-' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: '+' }))
    expect(botonCarrito()).toHaveAccessibleName(/2 unidades/)
    expect(screen.getByRole('button', { name: '-' })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: '-' }))
    expect(botonCarrito()).toHaveAccessibleName(/1 unidad/)

    // El tacho saca el producto de una, sin pasar por cantidad 0.
    await user.click(screen.getByRole('button', { name: 'Eliminar producto' }))
    expect(screen.getByText('El carrito está vacío. Agregá productos arriba.')).toBeInTheDocument()
    expect(botonCarrito()).toHaveAccessibleName(/sin productos/i)
    expect(botonConfirmar()).toBeDisabled()
  })

  // Decisión 4 del dueño (#1603): con el pedido a medio armar, la X, Escape y el «atrás» preguntan
  // «Salir sin guardar»; sin tocar cierran de una (tests de abajo). Antes cerraban sin preguntar.
  it('cerrar con el pedido a medio armar pregunta; «Salir igual» avisa al padre y no guarda nada', async () => {
    const { user, onCloseSpy, onGuardarSpy } = montar()

    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(onCloseSpy).not.toHaveBeenCalled()
    await user.click(await screen.findByRole('button', { name: 'Salir igual' }))

    expect(onCloseSpy).toHaveBeenCalledTimes(1)
    expect(onGuardarSpy).not.toHaveBeenCalled()
  })

  it('«Seguir con el pedido» deja el pedido como estaba', async () => {
    const { user, onCloseSpy } = montar()

    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    await user.click(await screen.findByRole('button', { name: 'Seguir con el pedido' }))

    expect(onCloseSpy).not.toHaveBeenCalled()
    expect(botonCarrito()).toHaveAccessibleName(/1 unidad/)
  })

  it('Escape con el pedido a medio armar pregunta; «Salir igual» cierra el modal', async () => {
    const { user, onCloseSpy, onGuardarSpy } = montar()

    await agregarProducto(user, 'Gaseosa')
    await user.keyboard('{Escape}')
    expect(onCloseSpy).not.toHaveBeenCalled()
    await user.click(await screen.findByRole('button', { name: 'Salir igual' }))

    expect(onCloseSpy).toHaveBeenCalledTimes(1)
    expect(onGuardarSpy).not.toHaveBeenCalled()
  })

  it('un alta recién abierta, sin tocar, cierra de una con Escape y con la X', async () => {
    const { user, onCloseSpy } = montar()

    await user.keyboard('{Escape}')
    expect(onCloseSpy).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    expect(onCloseSpy).toHaveBeenCalledTimes(2)
  })

  // I1 de la revisión de B12a (decisión de pantalla a confirmar por el dueño):
  // con la oferta de la cola (D56) en pantalla, el pedido no se guardó en ningún
  // lado. Cerrar pide confirmación, dentro del modal.
  describe('cerrar con la oferta de la cola en pantalla (I1)', () => {
    it('la X pide confirmación y no cierra hasta confirmar', async () => {
      const onGuardarEnColaSpy = vi.fn()
      const { user, onCloseSpy } = montar({ onGuardarEnColaSpy })

      expect(screen.getByRole('button', { name: 'Guardar en el teléfono' })).toBeTruthy()
      await user.click(screen.getByRole('button', { name: 'Cerrar' }))

      expect(onCloseSpy).not.toHaveBeenCalled()
      expect(await screen.findByText('El pedido no se guardó. ¿Salir igual?')).toBeTruthy()
      await user.click(screen.getByRole('button', { name: 'Salir igual' }))
      expect(onCloseSpy).toHaveBeenCalledTimes(1)
    })

    it('«Seguir con el pedido» no cierra y la oferta sigue', async () => {
      const onGuardarEnColaSpy = vi.fn()
      const { user, onCloseSpy } = montar({ onGuardarEnColaSpy })

      await user.click(screen.getByRole('button', { name: 'Cerrar' }))
      await user.click(await screen.findByRole('button', { name: 'Seguir con el pedido' }))

      expect(onCloseSpy).not.toHaveBeenCalled()
      await user.click(screen.getByRole('button', { name: 'Guardar en el teléfono' }))
      expect(onGuardarEnColaSpy).toHaveBeenCalledTimes(1)
    })

    // El «atrás» del teléfono no está cubierto (N2): navega sin pasar por el modal.
    it('Escape también pide confirmación', async () => {
      const { user, onCloseSpy } = montar({ onGuardarEnColaSpy: vi.fn() })

      await user.keyboard('{Escape}')

      expect(onCloseSpy).not.toHaveBeenCalled()
      expect(await screen.findByText('El pedido no se guardó. ¿Salir igual?')).toBeTruthy()
    })
  })

  it('el click afuera NO cierra: el carrito armado no se tira por un toque al costado', async () => {
    const { user, onCloseSpy } = montar({}, { permitirClickAfuera: true })

    await agregarProducto(user, 'Gaseosa')

    // Un toque en el fondo, afuera del diálogo. Va contra un nodo propio y no
    // contra `document.body` porque userEvent cachea por ELEMENTO el chequeo de
    // `pointer-events` y nunca lo invalida: el body ya quedó marcado como
    // `none` por los tests anteriores de este archivo (Radix se lo pone
    // mientras el modal está abierto) y la caché se lee aunque el chequeo esté
    // apagado.
    const fondo = document.body.appendChild(document.createElement('div'))
    await user.click(fondo)
    fondo.remove()

    // `ModalBase` cancela las tres modalidades de cierre por interacción externa
    // (`onPointerDownOutside`, `onFocusOutside`, `onInteractOutside`). Un bottom
    // sheet que cierre al tocar afuera tira el pedido a medio armar.
    expect(onCloseSpy).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Nuevo Pedido' })).toBeInTheDocument()
    expect(botonCarrito()).toHaveAccessibleName(/1 unidad/)
  })
})

describe('ModalPedido — guardas del confirmar', () => {
  it('sin items no deja confirmar aunque haya cliente elegido', async () => {
    const { user, onGuardarSpy } = montar()

    await elegirCliente(user, 'Kiosco El Sol')

    expect(botonConfirmar()).toBeDisabled()
    expect(onGuardarSpy).not.toHaveBeenCalled()
  })

  // #732: el confirmar mira `clienteId`, como todas las demás guardas (mínimo,
  // MOQ, stock, horario, preventista, guardando). Antes quedaba habilitado con
  // el carrito cargado y sin cliente, y sólo lo frenaba el
  // `notify.warning('Seleccioná cliente y productos')` del container.
  it('sin cliente no deja confirmar, y elegirlo lo habilita', async () => {
    const { user, onGuardarSpy } = montar()

    await agregarProducto(user, 'Gaseosa')

    expect(botonConfirmar()).toBeDisabled()
    await user.click(botonConfirmar())
    expect(onGuardarSpy).not.toHaveBeenCalled()

    await elegirCliente(user, 'Kiosco El Sol')

    expect(botonConfirmar()).toBeEnabled()
    await user.click(botonConfirmar())
    expect(onGuardarSpy).toHaveBeenCalledTimes(1)
    expect(onGuardarSpy).toHaveBeenCalledWith(expect.objectContaining({ clienteId: '10' }))
  })

  it('con compra mínima sin alcanzar avisa cuánto falta y apaga el confirmar', async () => {
    estadoMock.montoMinimoPedido = 100000
    const { user, onGuardarSpy } = montar()

    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')

    // El motivo está DOS veces en el DOM —dentro del cajón y en la barra
    // inferior—, pero con el cajón cerrado sólo una es alcanzable: la otra
    // queda tapada por el `aria-hidden` del cajón, y las queries por rol lo
    // respetan.
    const aviso = screen.getByRole('alert')
    expect(aviso).toHaveTextContent(
      'El pedido no alcanza la compra mínima de $100.000,00. Faltan $98.750,00.',
    )
    expect(botonCarrito()).toHaveAccessibleName(/1 unidad/)
    expect(botonConfirmar()).toBeDisabled()
    expect(onGuardarSpy).not.toHaveBeenCalled()
  })

  it('sin stock suficiente lista el faltante y apaga el confirmar', async () => {
    const { user, onGuardarSpy } = montar()

    await elegirCliente(user, 'Kiosco El Sol')
    // Galletitas tiene stock 3.
    await agregarProducto(user, 'Galletitas')
    await user.click(botonCarrito())

    const cantidad = screen.getByRole('textbox', { name: 'Cantidad' })
    await user.clear(cantidad)
    await user.type(cantidad, '8')
    await user.keyboard('{Enter}')

    expect(screen.getByText('Galletitas Surtidas: disponible 3, cargaste 8')).toBeInTheDocument()
    expect(
      screen.getByText('1 producto sin stock suficiente — revisá el carrito.'),
    ).toBeInTheDocument()
    expect(botonConfirmar()).toBeDisabled()
    expect(onGuardarSpy).not.toHaveBeenCalled()
  })

  it('el mínimo de venta entra ya cargado y el − no deja bajar del piso', async () => {
    // Mínimo 3 para la Gaseosa (mig 147). Sale del catálogo completo, no del
    // carrito: un producto todavía no agregado también muestra el badge.
    estadoMock.minimosProducto = new Map([['1', 3]])
    const { user } = montar()

    expect(screen.getByText('Min: 3')).toBeInTheDocument()

    await agregarProducto(user, 'Gaseosa')
    // Entra con 3, no con 1: el sistema conoce el mínimo y no lo hace tipear.
    expect(botonCarrito()).toHaveAccessibleName(/3 unidades/)

    await user.click(botonCarrito())
    expect(screen.getByText('Min: 3 uds')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '-' })).toBeDisabled()
  })

  describe('venta de a N (#1774)', () => {
    const DE_A_3 = { id: '9', nombre: 'Agua Saborizada de a 3', precio: 500, stock: 40, categoria: 'Bebidas', venta_de_a: 3 }

    it('entra de a 3, el + y el − van de a 3 y el − no baja de 3', async () => {
      estadoMock.productosExtra = [DE_A_3]
      const { user } = montar()

      expect(screen.getByText('De a 3')).toBeInTheDocument()
      await agregarProducto(user, 'Agua Saborizada')
      expect(botonCarrito()).toHaveAccessibleName(/3 unidades/)
      // Tocar otra vez el producto suma un paso, no una unidad.
      await user.click(screen.getByText('3 en el pedido'))
      expect(botonCarrito()).toHaveAccessibleName(/6 unidades/)

      await user.click(botonCarrito())
      expect(screen.getByText('De a 3 uds')).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: '+' }))
      expect(screen.getByRole('textbox', { name: 'Cantidad' })).toHaveValue('9')
      await user.click(screen.getByRole('button', { name: '-' }))
      await user.click(screen.getByRole('button', { name: '-' }))
      expect(screen.getByRole('textbox', { name: 'Cantidad' })).toHaveValue('3')
      expect(screen.getByRole('button', { name: '-' })).toBeDisabled()
    })

    it('lo tipeado que no es múltiplo queda en rojo con su motivo y no deja confirmar', async () => {
      estadoMock.productosExtra = [DE_A_3]
      const { user, onGuardarSpy } = montar()
      await elegirCliente(user, 'Kiosco El Sol')
      await agregarProducto(user, 'Agua Saborizada')
      await user.click(botonCarrito())

      const cantidad = screen.getByRole('textbox', { name: 'Cantidad' })
      await user.clear(cantidad)
      await user.type(cantidad, '4')
      expect(screen.getByText('Se vende de a 3')).toBeInTheDocument()
      expect(botonConfirmar()).toBeDisabled()
      expect(onGuardarSpy).not.toHaveBeenCalled()
    })

    it('el admin está exento: 4 no va en rojo (D2)', async () => {
      estadoMock.productosExtra = [DE_A_3]
      const { user } = montar({ isAdmin: true })
      await agregarProducto(user, 'Agua Saborizada')
      await user.click(botonCarrito())

      const cantidad = screen.getByRole('textbox', { name: 'Cantidad' })
      await user.clear(cantidad)
      await user.type(cantidad, '4')
      expect(screen.queryByText('Se vende de a 3')).not.toBeInTheDocument()
      expect(screen.queryByText(/se venden de a varios/)).not.toBeInTheDocument()
    })
  })

  it('las violaciones de mínimo de venta listan el producto y apagan el confirmar', async () => {
    // Se inyecta la violación tal como la reporta `usePromocionPedido`, sin
    // `minimosProducto`, porque HOY NO HAY CAMINO DE UI QUE LA PRODUZCA: el
    // catálogo agrega ya con el mínimo, en el carrito el − no baja de ese piso, y
    // el input deja en rojo lo que queda debajo (B23). El cartel sólo se ve con estado que viene
    // de otro lado (un pedido armado sin señal, o un mínimo que subió después).
    estadoMock.violacionesMOQ = [{ productoId: '1', cantidadActual: 1, cantidadMinima: 3 }]
    const { user, onGuardarSpy } = montar()

    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())

    expect(
      screen.getByText('los siguientes productos no cumplen el mínimo de compra:'),
    ).toBeInTheDocument()
    expect(screen.getByText('Gaseosa Cola 2L: mínimo 3, cargaste 1')).toBeInTheDocument()
    expect(
      screen.getByText('1 producto no cumple el mínimo — revisá el carrito.'),
    ).toBeInTheDocument()
    expect(botonConfirmar()).toBeDisabled()
    expect(onGuardarSpy).not.toHaveBeenCalled()
  })

  it('el admin tiene que elegir a quién se le acredita la venta antes de confirmar', async () => {
    estadoMock.preventistasAsignables = [
      { id: 'u-1', nombre: 'Ana Admin' },
      { id: 'u-2', nombre: 'Beto Preventista' },
    ]
    const { user, onGuardarSpy } = montar({ isAdmin: true })

    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())

    // Sin default silencioso a su propio nombre: la venta se atribuye a
    // `pedidos.usuario_id` y elegir mal carga a un vendedor lo que vendió otro.
    const selector = screen.getByDisplayValue('— Elegí quién vende —')
    expect(screen.getByRole('option', { name: 'Ana Admin (vos)' })).toBeInTheDocument()
    // En el carrito, junto al selector (la barra de abajo repite la frase, 01-3).
    expect(
      within(document.getElementById('carrito-drawer')!)
        .getByText('Elegí a quién se le acredita la venta (a vos o al preventista que la hizo).'),
    ).toBeInTheDocument()
    expect(botonConfirmar()).toBeDisabled()

    await user.selectOptions(selector, 'u-2')

    expect(botonConfirmar()).toBeEnabled()
    await user.click(botonConfirmar())
    expect(onGuardarSpy).toHaveBeenCalledWith(
      expect.objectContaining({ preventistaId: 'u-2' }),
    )
  })

  it('un cliente sin horario bloquea el pedido hasta cargarlo, sin salir del modal', async () => {
    const { user, onGuardarHorarioSpy } = montar()

    await elegirCliente(user, 'Feria La Banda')
    await agregarProducto(user, 'Gaseosa')

    expect(screen.getByText('Falta el horario de Feria La Banda')).toBeInTheDocument()
    expect(
      screen.getByText('Falta cargar el horario del cliente — subí para completarlo.'),
    ).toBeInTheDocument()
    expect(botonConfirmar()).toBeDisabled()

    await user.selectOptions(screen.getByRole('combobox', { name: 'Hora de apertura' }), '08:00')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Hora de cierre' }), '18:00')
    await user.click(screen.getByRole('button', { name: 'Guardar horario' }))

    expect(onGuardarHorarioSpy).toHaveBeenCalledTimes(1)
    expect(onGuardarHorarioSpy).toHaveBeenCalledWith('12', {
      horarios_atencion: '08:00-18:00',
      dias_atencion: null,
    })
    // Guardado el horario, el bloque desaparece y el pedido se puede confirmar.
    expect(screen.queryByText('Falta el horario de Feria La Banda')).not.toBeInTheDocument()
    expect(botonConfirmar()).toBeEnabled()
  })

  it('mientras está guardando no se puede confirmar de nuevo', async () => {
    const { user, onGuardarSpy } = montar({ guardando: true })

    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')

    // Sin este término del `disabled`, dos toques seguidos dan de alta el mismo
    // pedido dos veces.
    expect(botonConfirmar()).toBeDisabled()
    await user.click(botonConfirmar())
    expect(onGuardarSpy).not.toHaveBeenCalled()
  })
})

// B23 de #1603 (decisión del dueño, 18/11): una cantidad bajo el mínimo de venta queda en rojo, con
// el mínimo en el motivo, y el pedido no se confirma. Antes el blur del toque en «Confirmar» la subía
// al mínimo (y el `Math.max` del `onChange` también): se tipeaba 2 y se guardaba 6.
describe('ModalPedido — la cantidad fuera de su límite (B23)', () => {
  it.each([
    ['2, con mínimo de venta 6', '2', 'El mínimo de venta es 6'],
    ['vacía', '', 'Poné una cantidad'],
  ])('%s: queda en rojo con su motivo y Confirmar no guarda', async (_caso, texto, motivo) => {
    estadoMock.minimosProducto = new Map([['1', 6]])
    const { user, onGuardarSpy } = montar()

    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    const cantidad = screen.getByRole('textbox', { name: 'Cantidad' })
    await user.clear(cantidad)
    if (texto) await user.type(cantidad, texto)
    await user.click(botonConfirmar())

    expect(onGuardarSpy).not.toHaveBeenCalled()
    expect(cantidad).toHaveValue(texto)
    expect(cantidad).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText(motivo)).toBeInTheDocument()
    expect(screen.getByText('Hay un campo en rojo para corregir')).toBeInTheDocument()
    expect(botonConfirmar()).toBeDisabled()
    // H7: el motivo va debajo de la fila, no entre el campo y el «+».
    expect(cantidad.nextElementSibling).toHaveTextContent('+')
    expect(screen.getByTestId('motivo-cantidad')).toHaveTextContent(motivo)
    expect(cantidad).toHaveAccessibleDescription(motivo)
  })

  it('sobre el mínimo confirma lo tipeado, sin salir antes del campo', async () => {
    estadoMock.minimosProducto = new Map([['1', 6]])
    const { user, onGuardarSpy } = montar()

    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    const cantidad = screen.getByRole('textbox', { name: 'Cantidad' })
    await user.clear(cantidad)
    await user.type(cantidad, '8')
    await user.click(botonConfirmar())

    expect(onGuardarSpy).toHaveBeenCalledWith(
      expect.objectContaining({ items: [expect.objectContaining({ productoId: '1', cantidad: 8 })] }),
    )
  })
})

describe('ModalPedido — sin conexión', () => {
  it('avisa que el pedido se encola y no deja declarar el cobro', async () => {
    const { user } = montar({ isOffline: true })

    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')

    expect(screen.getByRole('status')).toHaveTextContent(
      'Sin conexión — el pedido se guarda en el teléfono y se sincroniza solo cuando vuelva la señal.',
    )

    await user.click(botonCarrito())

    // Un "pagado" offline entraría impago igual (el replay no registra pagos) y
    // el chofer se lo cobraría de nuevo al cliente: se fuerza 'pendiente'.
    const estadoPago = screen.getByDisplayValue('Pendiente')
    expect(estadoPago).toBeDisabled()
    expect(
      screen.getByText('Sin conexión el cobro no se guarda con el pedido: cargalo a mano desde la ficha cuando vuelva la señal.'),
    ).toBeInTheDocument()
    // El pedido igual se puede confirmar: offline no bloquea el alta.
    expect(botonConfirmar()).toBeEnabled()
  })
})

describe('ModalPedido — deuda previa del cliente', () => {
  it('avisa la deuda al elegir el cliente y NO bloquea el confirmar', async () => {
    const { user, onGuardarSpy } = montar({ puedeVerDeuda: true })

    await elegirCliente(user, 'Almacen Dona Rosa')

    // Decisión explícita: quien vende decide si igual le carga el pedido.
    expect(screen.getByRole('status')).toHaveTextContent(
      'Este cliente tiene una deuda previa de $ 12.345,00.',
    )

    await agregarProducto(user, 'Gaseosa')
    expect(botonConfirmar()).toBeEnabled()
    await user.click(botonConfirmar())
    expect(onGuardarSpy).toHaveBeenCalledTimes(1)
  })

  it('sin permiso para verla, la deuda no se muestra', async () => {
    const { user } = montar()

    await elegirCliente(user, 'Almacen Dona Rosa')

    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.queryByText(/deuda previa/i)).not.toBeInTheDocument()
  })

  // #1503: la boleta nueva absorbe el saldo a favor al crearse. Quien cobra lo
  // tiene que ver ANTES de cobrar: sin eso cobraba el total y el sistema
  // registraba sólo lo que faltaba.
  it('avisa el saldo a favor al elegir el cliente y descuenta lo que se cobra', async () => {
    const { user } = montar({ puedeVerDeuda: true })

    await elegirCliente(user, 'Despensa Saldo Favor')
    expect(screen.getByRole('status')).toHaveTextContent(
      'Este cliente tiene $ 400,00 a favor: se descuenta de esta boleta al crearla.',
    )

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.selectOptions(screen.getByDisplayValue('Pendiente'), 'pagado')
    expect(screen.getByTestId('cobro-alta-saldo-favor')).toHaveTextContent(
      'El saldo a favor cubre $ 400,00: a cobrar $ 850,00.',
    )

    await user.selectOptions(screen.getByDisplayValue('Pagado'), 'parcial')
    const monto = screen.getByPlaceholderText('Ingrese el monto pagado')
    await user.type(monto, '500')
    expect(screen.getByText('Resta por pagar: $ 350,00')).toBeInTheDocument()
    expect(screen.queryByText(/Se registran sólo/)).not.toBeInTheDocument()

    await user.clear(monto)
    await user.type(monto, '1000')
    expect(screen.getByText('Resta por pagar: $ 0,00')).toBeInTheDocument()
    expect(screen.getByText('Se registran sólo $ 850,00: el resto ya lo cubre el saldo a favor.')).toBeInTheDocument()
  })

  // #1560: el monto del pago parcial es plata: «1.000,50» no puede quedar en 0 (el
  // `type="number"` lo dejaba vacío). D17 (cambió de regla): tipeado, el punto es la coma
  // decimal; pegado, «1.000,50» es mil y cincuenta centavos.
  it.each([
    ['1000,50', 'tipea'],
    ['1.000,50', 'pega'],
  ])('el pago parcial lee %j cuando se %s', async (texto, como) => {
    const { user } = montar({ puedeVerDeuda: true })

    await elegirCliente(user, 'Despensa Saldo Favor')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.selectOptions(screen.getByDisplayValue('Pendiente'), 'parcial')
    const monto = screen.getByPlaceholderText('Ingrese el monto pagado')
    await user.clear(monto)
    if (como === 'tipea') await user.type(monto, texto)
    else await user.paste(texto)
    expect(screen.getByText('Se registran sólo $ 850,00: el resto ya lo cubre el saldo a favor.')).toBeInTheDocument()
  })

  it('el pago parcial tipeado «1.000» se ve «1,000» y es un peso', async () => {
    const { user } = montar({ puedeVerDeuda: true })

    await elegirCliente(user, 'Despensa Saldo Favor')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.selectOptions(screen.getByDisplayValue('Pendiente'), 'parcial')
    const monto = screen.getByPlaceholderText('Ingrese el monto pagado')
    await user.clear(monto)
    await user.type(monto, '1.000')
    expect(monto).toHaveValue('1,000')
    expect(screen.getByText(/Resta por pagar: \$\s849,00/)).toBeInTheDocument()
  })

  it('sin permiso para ver el saldo, ni el aviso ni el descuento del cobro', async () => {
    const { user } = montar()

    await elegirCliente(user, 'Despensa Saldo Favor')
    expect(screen.queryByText(/a favor/i)).not.toBeInTheDocument()

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.selectOptions(screen.getByDisplayValue('Pendiente'), 'pagado')
    expect(screen.queryByTestId('cobro-alta-saldo-favor')).not.toBeInTheDocument()
  })
})

describe('ModalPedido — precio editado a mano (admin)', () => {
  it('el admin pisa el precio del item desde el propio carrito y queda marcado "Manual"', async () => {
    const { user, onActualizarPrecioSpy } = montar({ isAdmin: true })

    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())

    await user.click(screen.getByText(/1\.250,00 c\/u/))
    const input = screen.getByRole('textbox', { name: 'Editar precio unitario' })
    await user.clear(input)
    await user.type(input, '1000')
    await user.keyboard('{Enter}')

    expect(onActualizarPrecioSpy).toHaveBeenCalledTimes(1)
    expect(onActualizarPrecioSpy).toHaveBeenCalledWith('1', 1000)
    expect(screen.getByText('Manual')).toBeInTheDocument()
    expect(screen.getByText(/1\.000,00 c\/u/)).toBeInTheDocument()
  })

  // #853: Escape en el input de precio cancela SÓLO la edición. Antes el
  // keydown llegaba al listener de documento de Radix (que escucha en captura,
  // antes que el handler del input) y cerraba el modal ENTERO, con el carrito
  // armado adentro; y el único modo de salir de la edición sin perder el pedido
  // era un click afuera, que CONFIRMA el precio en vez de descartarlo.
  it('Escape mientras se edita el precio cancela sólo la edición y el alta sigue abierta', async () => {
    const { user, onCloseSpy, onActualizarPrecioSpy } = montar({ isAdmin: true })

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.click(screen.getByText(/1\.250,00 c\/u/))
    // Con otro valor tipeado: cancelar vuelve al anterior, no lo confirma.
    const input = screen.getByRole('textbox', { name: 'Editar precio unitario' })
    await user.clear(input)
    await user.type(input, '1')
    await user.keyboard('{Escape}')

    expect(onActualizarPrecioSpy).not.toHaveBeenCalled()
    expect(onCloseSpy).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: 'Nuevo Pedido' })).toBeInTheDocument()
    // Salió del modo edición y el precio sigue siendo el de antes.
    expect(screen.queryByRole('textbox', { name: 'Editar precio unitario' })).not.toBeInTheDocument()
    expect(screen.getByText(/1\.250,00 c\/u/)).toBeInTheDocument()
    expect(screen.queryByText('Manual')).not.toBeInTheDocument()
    expect(botonCarrito()).toHaveAccessibleName(/1 unidad/)
  })

  // Chrome dispara `blur` al sacar del DOM el input con foco, y el onBlur
  // guarda el precio. Se simula disparando el blur en el mismo tick que la
  // tecla, antes de que React saque el input: cancelar no tiene que guardar lo
  // tipeado, y Enter no tiene que guardar dos veces.
  it('si llega un blur después de Escape (Chrome), lo tipeado no se guarda', async () => {
    const { user, onActualizarPrecioSpy } = montar({ isAdmin: true })

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.click(screen.getByText(/1\.250,00 c\/u/))
    const input = screen.getByRole('textbox', { name: 'Editar precio unitario' })
    await user.clear(input)
    await user.type(input, '1')
    act(() => {
      fireEvent.keyDown(input, { key: 'Escape' })
      fireEvent.blur(input)
    })

    expect(onActualizarPrecioSpy).not.toHaveBeenCalled()
    expect(screen.queryByRole('textbox', { name: 'Editar precio unitario' })).not.toBeInTheDocument()
    expect(screen.getByText(/1\.250,00 c\/u/)).toBeInTheDocument()
  })

  it('si llega un blur después de Enter (Chrome), el precio se guarda una sola vez', async () => {
    const { user, onActualizarPrecioSpy } = montar({ isAdmin: true })

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.click(screen.getByText(/1\.250,00 c\/u/))
    const input = screen.getByRole('textbox', { name: 'Editar precio unitario' })
    await user.clear(input)
    await user.type(input, '1000')
    act(() => {
      fireEvent.keyDown(input, { key: 'Enter' })
      fireEvent.blur(input)
    })

    expect(onActualizarPrecioSpy).toHaveBeenCalledTimes(1)
    expect(onActualizarPrecioSpy).toHaveBeenCalledWith('1', 1000)
  })

  it('con la edición ya cancelada, Escape vuelve a cerrar el alta', async () => {
    const { user, onCloseSpy } = montar({ isAdmin: true })

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.click(screen.getByText(/1\.250,00 c\/u/))
    await user.keyboard('{Escape}')
    expect(onCloseSpy).not.toHaveBeenCalled()

    // Ya cancelada la edición, Escape vuelve a cerrar el alta: con el pedido a medio armar, preguntando.
    await user.keyboard('{Escape}')
    await user.click(await screen.findByRole('button', { name: 'Salir igual' }))
    expect(onCloseSpy).toHaveBeenCalledTimes(1)
  })

  // #1560: el campo era `type="number"`, que deja vacío «1.500,50»: el precio no cambiaba y
  // nadie avisaba. Ahora es texto y lo lee `parsePrecio`. D17: la tecla del punto es la coma
  // decimal (cambió de regla: «1.500» tipeado era mil quinientos y ahora es uno y medio, y se ve
  // «1,500»); pegado, «1.500,50» sigue siendo mil quinientos y cincuenta.
  it.each([
    ['1500,50', 'tipea', 1500.5],
    ['150000', 'tipea', 150000],
    ['1.500', 'tipea', 1.5],
    ['1250,5', 'tipea', 1250.5],
    ['1.500,50', 'pega', 1500.5],
    ['1.500', 'pega', 1500],
  ])('el admin %2$s %1$j y el precio queda en %3$d', async (texto, como, esperado) => {
    const { user, onActualizarPrecioSpy } = montar({ isAdmin: true })

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.click(screen.getByText(/1\.250,00 c\/u/))
    const input = screen.getByRole('textbox', { name: 'Editar precio unitario' })
    // El precio vigente se precarga con los miles que pone el campo (`numeroConMiles`).
    expect(input).toHaveValue('1.250')
    await user.clear(input)
    if (como === 'tipea') await user.type(input, texto)
    else await user.paste(texto)
    await user.keyboard('{Enter}')

    expect(onActualizarPrecioSpy).toHaveBeenCalledWith('1', esperado)
  })

  // #1560-b2: «1.500,50» tipeado queda «1,500,50», que no se entiende: el precio no cambia y el
  // campo sigue abierto, marcado, en vez de cerrarse como si nada.
  it('un precio que no se entiende queda a la vista y no se guarda', async () => {
    const { user, onActualizarPrecioSpy } = montar({ isAdmin: true })

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.click(screen.getByText(/1\.250,00 c\/u/))
    const input = screen.getByRole('textbox', { name: 'Editar precio unitario' })
    await user.clear(input)
    await user.type(input, '1.500,50')
    expect(input).toHaveValue('1,500,50')
    await user.keyboard('{Enter}')

    expect(onActualizarPrecioSpy).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: 'Editar precio unitario' })).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent('No se entiende el número')
  })

  // H6 de la lente de #1644: tocar afuera (lo normal en el celular) hace lo mismo que Enter: no
  // descarta en silencio lo que no se entiende.
  it('salir del precio con algo que no se entiende lo deja abierto, en rojo y con el motivo', async () => {
    const { user, onActualizarPrecioSpy } = montar({ isAdmin: true })

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.click(screen.getByText(/1\.250,00 c\/u/))
    const input = screen.getByRole('textbox', { name: 'Editar precio unitario' })
    await user.clear(input)
    await user.type(input, '1..5')
    await user.tab()

    expect(onActualizarPrecioSpy).not.toHaveBeenCalled()
    expect(screen.getByRole('textbox', { name: 'Editar precio unitario' })).toHaveValue('1,,5')
    expect(screen.getByRole('alert')).toHaveTextContent('No se entiende el número')
  })

  // N2 de la segunda pasada (el H5 de la edición, en el alta): con el precio abierto y en rojo,
  // Confirmar no guarda el pedido con el precio de antes.
  it.each(['1..5', '0'])('con el precio abierto en rojo («%s»), Confirmar no guarda el pedido', async tipeado => {
    const { user, onGuardarSpy, onActualizarPrecioSpy } = montar({ isAdmin: true })
    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.click(screen.getByText(/1\.250,00 c\/u/))
    const input = screen.getByRole('textbox', { name: 'Editar precio unitario' })
    await user.clear(input)
    await user.type(input, tipeado)
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(botonConfirmar()).toBeDisabled()
    await user.click(botonConfirmar())
    expect(onGuardarSpy).not.toHaveBeenCalled()
    expect(onActualizarPrecioSpy).not.toHaveBeenCalled()
  })

  // N3: «1.500» tipeado (que se escribe «1,500») se guarda $ 1,50 con el aviso amarillo.
  it('«1.500» tipeado en el precio sale con el aviso amarillo y guarda 1,5', async () => {
    const { user, onActualizarPrecioSpy } = montar({ isAdmin: true })
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.click(screen.getByText(/1\.250,00 c\/u/))
    const input = screen.getByRole('textbox', { name: 'Editar precio unitario' })
    await user.clear(input)
    await user.type(input, '1.500')
    expect(input).not.toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByText(/Se guarda \$\s1,50\. Para \$\s1\.500,00 escribí 1500\./)).toBeInTheDocument()
    await user.keyboard('{Enter}')
    expect(onActualizarPrecioSpy).toHaveBeenCalledWith('1', 1.5)
  })

  // Punto 8: en un teléfono no hay Escape. La X cancela la edición aunque lo tipeado esté en rojo.
  it('la X cancela el precio en rojo y deja el de antes', async () => {
    const { user, onGuardarSpy, onActualizarPrecioSpy } = montar({ isAdmin: true })
    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.click(screen.getByText(/1\.250,00 c\/u/))
    const input = screen.getByRole('textbox', { name: 'Editar precio unitario' })
    await user.clear(input)
    await user.type(input, '1..5')
    await user.click(screen.getByRole('button', { name: 'Cancelar precio' }))
    expect(screen.queryByRole('textbox', { name: 'Editar precio unitario' })).not.toBeInTheDocument()
    expect(onActualizarPrecioSpy).not.toHaveBeenCalled()
    expect(screen.getByText(/1\.250,00 c\/u/)).toBeInTheDocument()
    expect(botonConfirmar()).toBeEnabled()
    await user.click(botonConfirmar())
    expect(onGuardarSpy).toHaveBeenCalledTimes(1)
  })

  // N4: una cantidad en rojo con el carrito cerrado. Al lado de Confirmar se dice por qué está
  // frenado, y «Ir al campo» abre el carrito y lleva a la cantidad.
  it('con una cantidad en rojo y el carrito cerrado, el aviso dice por qué y lleva al campo', async () => {
    const { user, onGuardarSpy } = montar()
    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    const cantidad = screen.getByRole('textbox', { name: 'Cantidad' })
    await user.click(cantidad)
    await user.keyboard('1.200')
    await user.click(botonCarrito())
    expect(document.getElementById('carrito-drawer')).toHaveAttribute('aria-hidden', 'true')
    expect(botonConfirmar()).toBeDisabled()
    expect(screen.getByText('Hay un campo en rojo para corregir')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Ir al campo' }))
    expect(document.getElementById('carrito-drawer')).toHaveAttribute('aria-hidden', 'false')
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Cantidad' })).toHaveFocus())
    expect(onGuardarSpy).not.toHaveBeenCalled()
  })

  // T8 de la tercera pasada: la X cancela aunque el navegador le saque el foco al precio antes del
  // click (el onBlur guardaba lo tipeado si se entendía).
  it('la X cancela aunque el precio pierda el foco antes del click', async () => {
    const { user, onActualizarPrecioSpy } = montar({ isAdmin: true })
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.click(screen.getByText(/1\.250,00 c\/u/))
    const input = screen.getByRole('textbox', { name: 'Editar precio unitario' })
    await user.clear(input)
    await user.type(input, '1500')
    const x = screen.getByRole('button', { name: 'Cancelar precio' })
    fireEvent.pointerDown(x)
    fireEvent.blur(input)
    fireEvent.click(x)
    expect(onActualizarPrecioSpy).not.toHaveBeenCalled()
    expect(screen.queryByRole('textbox', { name: 'Editar precio unitario' })).not.toBeInTheDocument()
  })

  // T1 de la tercera pasada: con la oferta de la cola a la vista (alta en duda), un campo en rojo
  // también frena «Guardar en el teléfono»: si no, encolaba el pedido con el valor de antes.
  it.each([
    ['el precio', '1..5'],
    ['la cantidad', '1.200'],
  ])('con %s en rojo, «Guardar en el teléfono» no encola', async (que, tipeado) => {
    const onGuardarEnColaSpy = vi.fn()
    const { user } = montar({ isAdmin: true, onGuardarEnColaSpy })
    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    if (que === 'el precio') {
      await user.click(screen.getByText(/1\.250,00 c\/u/))
      const input = screen.getByRole('textbox', { name: 'Editar precio unitario' })
      await user.clear(input)
      await user.type(input, tipeado)
    } else {
      await user.click(screen.getByRole('textbox', { name: 'Cantidad' }))
      await user.keyboard(tipeado)
    }
    const enCola = screen.getByRole('button', { name: 'Guardar en el teléfono' })
    expect(enCola).toBeDisabled()
    await user.click(enCola)
    expect(onGuardarEnColaSpy).not.toHaveBeenCalled()
  })

  it('sin ser admin el precio no es editable', async () => {
    const { user } = montar()

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.click(screen.getByText(/1\.250,00 c\/u/))

    expect(screen.queryByRole('textbox', { name: 'Editar precio unitario' })).not.toBeInTheDocument()
  })
})

describe('ModalPedido — promociones del pedido', () => {
  it('quitar una promo pide confirmación dentro del modal y recién ahí avisa al padre', async () => {
    estadoMock.bonificaciones = [
      {
        productoId: '2',
        promoId: 'promo-1',
        promoNombre: 'Segunda unidad gratis',
        cantidadBonificacion: 1,
        descripcionRegalo: '1 paquete Galletitas Surtidas',
      },
    ]
    const { user, onEliminarPromoSpy } = montar({ isAdmin: true })

    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())

    expect(screen.getByText('1 paquete Galletitas Surtidas')).toBeInTheDocument()
    expect(screen.getByText('GRATIS')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Quitar promoción' }))

    // La confirmación se renderiza DENTRO del modal: como hermano quedaría
    // detrás del overlay de Radix y la quita fallaría en silencio.
    const confirmacion = screen.getByRole('dialog', { name: 'Quitar promoción' })
    expect(
      within(confirmacion).getByText(
        '¿Quitar la promoción "Segunda unidad gratis" de este pedido? El cliente no recibirá la bonificación.',
      ),
    ).toBeInTheDocument()
    expect(onEliminarPromoSpy).not.toHaveBeenCalled()

    await user.click(within(confirmacion).getByRole('button', { name: 'Confirmar' }))

    expect(onEliminarPromoSpy).toHaveBeenCalledTimes(1)
    expect(onEliminarPromoSpy).toHaveBeenCalledWith('promo-1', 'Segunda unidad gratis')
    expect(screen.queryByRole('dialog', { name: 'Quitar promoción' })).not.toBeInTheDocument()
  })

  it('la promo quitada queda listada con su botón de restaurar', async () => {
    const { user, onRestaurarPromoSpy } = montar({
      isAdmin: true,
      promosEliminadas: [{ promoId: 'promo-1', promoNombre: 'Segunda unidad gratis' }],
    })

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())

    expect(screen.getByText(/Promoción quitada:/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Restaurar' }))

    expect(onRestaurarPromoSpy).toHaveBeenCalledTimes(1)
    expect(onRestaurarPromoSpy).toHaveBeenCalledWith('promo-1')
  })
})

describe('ModalPedido — nudges y descuento del cliente', () => {
  it('muestra cuánto falta para el precio mayorista y para la bonificación', async () => {
    estadoMock.faltantes = [
      { grupoNombre: 'Gaseosas 2L', faltante: 4, precioTier: 1100, etiqueta: 'Mayorista' },
    ]
    estadoMock.faltantesBonificacion = [
      { productoId: '1', promoNombre: 'Lleve 6 pague 5', faltante: 2, bonificacion: 1 },
    ]
    const { user } = montar()

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())

    expect(screen.getByText(/Agrega 4 mas de/)).toBeInTheDocument()
    expect(screen.getByText(/para precio Mayorista/)).toBeInTheDocument()
    expect(screen.getByText(/y te llevas 1 gratis!/)).toBeInTheDocument()
  })

  it('con descuento del cliente el total va tachado y dice el ahorro', async () => {
    estadoMock.hayDescuentoTotal = true
    estadoMock.totalOriginal = 1250
    estadoMock.totalConDescuentoCliente = 1000
    const { user } = montar()

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())

    expect(screen.getByText('Ahorro: $ 250,00')).toBeInTheDocument()
    // El total con descuento es el que se muestra en la fila Total y en la
    // barra del carrito: es el número que el preventista le canta al cliente.
    expect(screen.getAllByText('$ 1.000,00')).toHaveLength(2)
    expect(botonCarrito()).toHaveAccessibleName(/1 unidad/)
  })
})

describe('ModalPedido — sugerencia de combos (#1194)', () => {
  const sugerencia = {
    comboId: '500',
    nombre: 'Cola + Galletitas',
    agregar: [{ productoId: '2', cantidad: 1 }],
    ahorro: 300,
  }

  it('muestra qué agregar y cuánto ahorra, y "Agregar" suma lo que falta al carrito', async () => {
    estadoMock.sugerenciasCombos = [sugerencia]
    const { user } = montar()

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())

    const linea = screen.getByTestId('sugerencia-combo-500')
    expect(linea).toHaveTextContent('Sumá 1 Galletitas Surtidas y armá el combo Cola + Galletitas: el cliente ahorra $ 300,00')
    await user.click(within(linea).getByRole('button', { name: /^Agregar 1 Galletitas Surtidas/ }))
    expect(botonCarrito()).toHaveAccessibleName(/2 unidades/)
  })

  it('si el producto ya está en el carrito, "Agregar" le suma la cantidad justa', async () => {
    estadoMock.sugerenciasCombos = [{ ...sugerencia, agregar: [{ productoId: '1', cantidad: 2 }] }]
    const { user } = montar()

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.click(within(screen.getByTestId('sugerencia-combo-500')).getByRole('button', { name: /^Agregar/ }))
    expect(botonCarrito()).toHaveAccessibleName(/3 unidades/)
  })

  it('descartar la sugerencia se la pasa al hook como descartada para este pedido', async () => {
    estadoMock.sugerenciasCombos = [sugerencia]
    const { user } = montar()

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    expect(estadoMock.opcionesSugerencia?.descartados?.has('500')).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Descartar la sugerencia del combo Cola + Galletitas' }))
    expect(estadoMock.opcionesSugerencia?.descartados?.has('500')).toBe(true)
  })

  it('sólo ofrece productos mostrables y con stock para el total que queda en el carrito', () => {
    montar()
    const op = estadoMock.opcionesSugerencia
    expect(op?.precioDe('2')).toBe(800)
    // Galletitas tiene stock 3.
    expect(op?.puedeAgregar('2', 1, 3)).toBe(true)
    expect(op?.puedeAgregar('2', 1, 4)).toBe(false)
    // Agua, agotada.
    expect(op?.puedeAgregar('3', 1, 1)).toBe(false)
    // Un producto que no está en el catálogo.
    expect(op?.puedeAgregar('99', 1, 1)).toBe(false)
  })

  it('no sugiere lo que dejaría el carrito trabado por la venta de a N, salvo al admin (#1774)', () => {
    estadoMock.productosExtra = [{ id: '9', nombre: 'Agua de a 6', precio: 500, stock: 40, categoria: 'Bebidas', venta_de_a: 6 }]
    montar()
    expect(estadoMock.opcionesSugerencia?.puedeAgregar('9', 1, 1)).toBe(false)
    expect(estadoMock.opcionesSugerencia?.puedeAgregar('9', 6, 6)).toBe(true)
  })

  it('al admin sí le sugiere aunque no sea múltiplo (D2)', () => {
    estadoMock.productosExtra = [{ id: '9', nombre: 'Agua de a 6', precio: 500, stock: 40, categoria: 'Bebidas', venta_de_a: 6 }]
    montar({ isAdmin: true })
    expect(estadoMock.opcionesSugerencia?.puedeAgregar('9', 1, 1)).toBe(true)
  })
})

describe('ModalPedido — alta rápida de cliente', () => {
  it('exige los campos obligatorios y al crearlo lo deja elegido en el pedido', async () => {
    const { user, onCrearClienteSpy } = montar({ isAdmin: true })

    await user.click(screen.getByRole('button', { name: '+ Nuevo' }))

    // Sin nada cargado: dice CUÁLES faltan, no un "campos incompletos" genérico.
    await user.click(screen.getByRole('button', { name: 'Crear y seleccionar' }))
    expect(
      screen.getByText('Completá: Nombre fantasía, Nombre completo, Dirección'),
    ).toBeInTheDocument()
    expect(onCrearClienteSpy).not.toHaveBeenCalled()

    await user.type(screen.getByPlaceholderText('Nombre fantasia *'), 'Despensa Nueva')
    await user.type(screen.getByPlaceholderText('Nombre completo *'), 'Nueva SRL')
    // Sin API key de Google el autocomplete degrada a un input común, y lo dice.
    expect(
      screen.getByText('Autocompletado no disponible. Escribí la dirección manualmente.'),
    ).toBeInTheDocument()
    await user.type(screen.getByPlaceholderText('Escribí la dirección...'), 'Avellaneda 55')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Hora de apertura' }), '09:00')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Hora de cierre' }), '13:00')

    await user.click(screen.getByRole('button', { name: 'Crear y seleccionar' }))

    expect(onCrearClienteSpy).toHaveBeenCalledTimes(1)
    expect(onCrearClienteSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        nombreFantasia: 'Despensa Nueva',
        nombre: 'Nueva SRL',
        // El "Nombre completo" se usa como razón social (la DB la exige).
        razonSocial: 'Nueva SRL',
        direccion: 'Avellaneda 55',
        horariosAtencion: '09:00-13:00',
      }),
    )
    // El formulario se cierra solo y el cliente recién creado queda elegido.
    // Pasa después del await de onCrearCliente, fuera del act() del clic: React
    // lo pinta en otra vuelta del event loop (#1006). Todo sale del mismo render.
    expect(await screen.findByRole('button', { name: '+ Nuevo' })).toBeInTheDocument()
    expect(screen.getByText('Despensa Nueva')).toBeInTheDocument()
    expect(screen.getByText('Avellaneda 55')).toBeInTheDocument()
  })
})

describe('ModalPedido — alta rápida de cliente, aviso de duplicado (#692)', () => {
  // Veredicto tal como lo devuelve `verificar_duplicado_cliente` (mig 250):
  // hay un vecino cerca, pero no es un bloqueo duro.
  const veredictoAvisa: VeredictoDuplicadoRPC = {
    bloquea: false,
    avisa: true,
    motivo: 'distancia',
    distancia_m: 15.6,
    cliente_visible: { id: 5, codigo: 5, nombre: 'Fulano', activo: true },
  }

  const veredictoBloquea: VeredictoDuplicadoRPC = {
    bloquea: true,
    avisa: false,
    motivo: 'punto',
    distancia_m: 0.5,
    cliente_visible: { id: 5, codigo: 5, nombre: 'Fulano', activo: true },
  }

  async function cargarClienteRapidoValido(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('button', { name: '+ Nuevo' }))
    await user.type(screen.getByPlaceholderText('Nombre fantasia *'), 'Despensa Nueva')
    await user.type(screen.getByPlaceholderText('Nombre completo *'), 'Nueva SRL')
    await user.type(screen.getByPlaceholderText('Escribí la dirección...'), 'Avellaneda 55')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Hora de apertura' }), '09:00')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Hora de cierre' }), '13:00')
  }

  it('con un veredicto que avisa, el primer intento muestra el aviso y no crea nada', async () => {
    const onVerificarDuplicado = vi.fn().mockResolvedValue(veredictoAvisa)
    const { user, onCrearClienteSpy } = montar({ onVerificarDuplicado, isAdmin: true })

    await cargarClienteRapidoValido(user)
    await user.click(screen.getByRole('button', { name: 'Crear y seleccionar' }))

    expect(await screen.findByText(/está a 15,6 m/)).toBeInTheDocument()
    expect(onCrearClienteSpy).not.toHaveBeenCalled()
  })

  it('con el aviso en pantalla aparece el botón de confirmar, y al tocarlo crea con duplicadoConfirmado y deja el cliente elegido', async () => {
    const onVerificarDuplicado = vi.fn().mockResolvedValue(veredictoAvisa)
    const { user, onCrearClienteSpy } = montar({ onVerificarDuplicado, isAdmin: true })

    await cargarClienteRapidoValido(user)
    await user.click(screen.getByRole('button', { name: 'Crear y seleccionar' }))
    await screen.findByText(/está a 15,6 m/)

    const botonConfirmarDuplicado = screen.getByRole('button', {
      name: 'Sí, es otro comercio: crear igual',
    })
    await user.click(botonConfirmarDuplicado)

    expect(onCrearClienteSpy).toHaveBeenCalledTimes(1)
    expect(onCrearClienteSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        nombreFantasia: 'Despensa Nueva',
        direccion: 'Avellaneda 55',
        duplicadoConfirmado: true,
      }),
    )
    // El formulario se cierra solo y el cliente recién creado queda elegido en el pedido.
    // Después del await de onCrearCliente: hay que esperar el render (#1006).
    expect(await screen.findByRole('button', { name: '+ Nuevo' })).toBeInTheDocument()
    expect(screen.getByText('Despensa Nueva')).toBeInTheDocument()
  })

  it('con un veredicto que bloquea, frena sin ofrecer botón de confirmar', async () => {
    const onVerificarDuplicado = vi.fn().mockResolvedValue(veredictoBloquea)
    const { user, onCrearClienteSpy } = montar({ onVerificarDuplicado, isAdmin: true })

    await cargarClienteRapidoValido(user)
    await user.click(screen.getByRole('button', { name: 'Crear y seleccionar' }))

    expect(await screen.findByText(/es la misma puerta/)).toBeInTheDocument()
    expect(
      screen.queryByRole('button', { name: 'Sí, es otro comercio: crear igual' }),
    ).not.toBeInTheDocument()
    expect(onCrearClienteSpy).not.toHaveBeenCalled()
  })
})

describe('ModalPedido — productos operativos y política mostrarSinStock', () => {
  it('con la política prendida el agotado se lista deshabilitado (como siempre)', () => {
    montar()
    const agotado = screen.getByRole('button', { name: /Agua sin Gas 500cc/ })
    expect(agotado).toHaveAttribute('aria-disabled', 'true')
  })

  it('con la política apagada el agotado NO se ofrece, y los que tienen stock sí', () => {
    estadoMock.mostrarSinStock = false
    montar()
    expect(screen.queryByText('Agua sin Gas 500cc')).not.toBeInTheDocument()
    expect(screen.getByText('Gaseosa Cola 2L')).toBeInTheDocument()
    expect(screen.getByText('Galletitas Surtidas')).toBeInTheDocument()
  })

  it('un producto desactivado con stock nunca se ofrece, con la política prendida o apagada', () => {
    estadoMock.productosExtra = [
      { id: '9', nombre: 'Producto Retirado', precio: 500, stock: 20, categoria: 'Bebidas', activo: false },
    ]
    montar()
    expect(screen.queryByText('Producto Retirado')).not.toBeInTheDocument()
    cleanup()

    estadoMock.mostrarSinStock = false
    montar()
    expect(screen.queryByText('Producto Retirado')).not.toBeInTheDocument()
  })

  it('un desactivado sin stock tampoco se ofrece aunque la política muestre los agotados', () => {
    estadoMock.productosExtra = [
      { id: '9', nombre: 'Producto Retirado', precio: 500, stock: 0, categoria: 'Bebidas', activo: false },
    ]
    montar()
    expect(screen.queryByText('Producto Retirado')).not.toBeInTheDocument()
    expect(screen.getByText('Agua sin Gas 500cc')).toBeInTheDocument()
  })
})

// ---------------------------------------------------------------------------
// Vale blanco (consumo interno): sin montos mientras se carga (el servidor lo
// precia a costo al guardar), sin forma ni estado de pago, sin promos, regalos
// ni mínimos. Sólo para un cliente habilitado.
// ---------------------------------------------------------------------------

describe('ModalPedido — vale blanco', () => {
  it('un cliente habilitado preselecciona VB; uno común no ofrece VB', async () => {
    const { user } = montar()
    const toggle = screen.getByRole('combobox', { name: 'Tipo de factura' })
    expect(within(toggle).queryByRole('option', { name: 'VB' })).not.toBeInTheDocument()

    await elegirCliente(user, 'Empresa Propia')
    expect(toggle).toHaveValue('VB')
    expect(within(toggle).getByRole('option', { name: 'VB' })).toBeInTheDocument()
  })

  it('oculta montos, forma y estado de pago, promos y mínimos, y deja confirmar', async () => {
    estadoMock.montoMinimoPedido = 100000
    estadoMock.bonificaciones = [
      { productoId: '2', promoId: 'promo-1', promoNombre: 'Segunda unidad gratis', cantidadBonificacion: 1 },
    ]
    estadoMock.violacionesMOQ = [{ productoId: '1', cantidadActual: 1, cantidadMinima: 6 }]
    const { user, onGuardarSpy } = montar()

    await elegirCliente(user, 'Empresa Propia')
    expect(screen.getAllByText(/Vale blanco a costo — el total se calcula al guardar/).length).toBeGreaterThan(0)
    // El catálogo no muestra precio de lista.
    expect(screen.queryByText('$ 1.250,00')).not.toBeInTheDocument()

    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())

    expect(screen.queryByText(/\$ 1\.250,00/)).not.toBeInTheDocument()
    expect(screen.getByText('A costo (se calcula al guardar)')).toBeInTheDocument()
    expect(screen.queryByDisplayValue('Efectivo')).not.toBeInTheDocument()
    expect(screen.queryByText('Estado de Pago')).not.toBeInTheDocument()
    expect(screen.queryByText('GRATIS')).not.toBeInTheDocument()
    expect(screen.queryByText(/compra mínima/)).not.toBeInTheDocument()
    expect(screen.queryByText(/no cumplen el mínimo/)).not.toBeInTheDocument()

    expect(botonConfirmar()).toBeEnabled()
    await user.click(botonConfirmar())
    expect(onGuardarSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        clienteId: '13',
        tipoFactura: 'VB',
        items: [expect.objectContaining({ productoId: '1', cantidad: 1 })],
      }),
    )
  })

  it('un producto sin precio de lista se puede cargar en un vale blanco', async () => {
    estadoMock.productosExtra = [{ id: '7', nombre: 'Insumo Interno', precio: 0, stock: 5, categoria: 'Almacen' }]
    const { user } = montar()

    await elegirCliente(user, 'Empresa Propia')
    const buscador = screen.getByPlaceholderText(/buscar producto/i)
    await user.type(buscador, 'Insumo')
    expect(screen.queryByText('Sin precio')).not.toBeInTheDocument()
    await user.click(screen.getByText('+ Agregar'))
    expect(botonCarrito()).toHaveAccessibleName(/1 unidad/)
  })

  it('volver a ZZ trae de vuelta la forma de pago y los montos', async () => {
    const { user } = montar()
    await elegirCliente(user, 'Empresa Propia')
    await agregarProducto(user, 'Gaseosa')
    await user.selectOptions(screen.getByRole('combobox', { name: 'Tipo de factura' }), 'ZZ')
    await user.click(botonCarrito())
    expect(screen.getByDisplayValue('Efectivo')).toBeInTheDocument()
    expect(screen.getAllByText('$ 1.250,00').length).toBeGreaterThan(0)
  })
})

describe('ModalPedido — aviso de stock bajo', () => {
  it('«quedarán», con tilde (el futuro de quedar)', async () => {
    estadoMock.productosExtra = [{ id: '8', nombre: 'Yerba Chica', precio: 700, stock: 6, stock_minimo: 5, categoria: 'Almacen' }]
    const { user } = montar()
    await elegirCliente(user, 'Empresa Propia')
    await agregarProducto(user, 'Yerba')
    await user.click(botonCarrito())
    expect(screen.getByText('Stock bajo: quedarán 5')).toBeInTheDocument()
  })
})

describe('ModalPedido — fecha del pedido (#1319)', () => {
  // Decisión del dueño: para quien no es admin la fecha del pedido no pasa de
  // hoy; lo futuro va en la fecha de entrega. El `max` del input no frena lo
  // tipeado, así que el modal tiene que bloquear el confirmar.
  const manana = () => {
    const d = new Date(fechaLocalISO() + 'T12:00:00')
    d.setDate(d.getDate() + 1)
    return fechaLocalISO(d)
  }
  const ayer = () => {
    const d = new Date(fechaLocalISO() + 'T12:00:00')
    d.setDate(d.getDate() - 1)
    return fechaLocalISO(d)
  }
  const inputFechaPedido = () => screen.getByDisplayValue(fechaLocalISO())

  it('quien no es admin no puede confirmar un pedido con fecha futura', async () => {
    const { user, onGuardarSpy } = montar()
    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    expect(botonConfirmar()).toBeEnabled()

    fireEvent.change(inputFechaPedido(), { target: { value: manana() } })

    expect(
      screen.getByText('La fecha del pedido no puede ser posterior a hoy. Si se entrega más adelante, elegí la fecha de entrega.'),
    ).toBeInTheDocument()
    expect(botonConfirmar()).toBeDisabled()
    expect(onGuardarSpy).not.toHaveBeenCalled()
  })

  it('una fecha pasada sigue entrando (la cola offline trae la de ayer)', async () => {
    const { user, onGuardarSpy } = montar()
    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')

    fireEvent.change(inputFechaPedido(), { target: { value: ayer() } })

    expect(screen.getByText('Fecha distinta a hoy')).toBeInTheDocument()
    expect(botonConfirmar()).toBeEnabled()
    await user.click(botonConfirmar())
    expect(onGuardarSpy).toHaveBeenCalledWith(expect.objectContaining({ fecha: ayer() }))
  })

  it('el admin sí puede cargar una fecha futura', async () => {
    const { user, onGuardarSpy } = montar({ isAdmin: true })
    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')

    fireEvent.change(inputFechaPedido(), { target: { value: manana() } })

    expect(screen.queryByText(/no puede ser posterior a hoy/)).not.toBeInTheDocument()
    expect(botonConfirmar()).toBeEnabled()
    await user.click(botonConfirmar())
    expect(onGuardarSpy).toHaveBeenCalledWith(expect.objectContaining({ fecha: manana() }))
  })
})

describe('ModalPedido — piso de la fecha del pedido (#1514)', () => {
  // Decisión del dueño (10/11): para quien no es admin la fecha va hasta los días
  // hacia atrás de la política, 7 por defecto. El `min` del input no frena lo
  // tipeado, así que el modal bloquea el confirmar; el server lo rechaza igual.
  const haceDias = (n: number) => {
    const d = new Date(fechaLocalISO() + 'T12:00:00')
    d.setDate(d.getDate() - n)
    return fechaLocalISO(d)
  }
  const inputFechaPedido = () => screen.getByDisplayValue(fechaLocalISO())

  it('el input de quien no es admin lleva el min del piso (7 días si la política no lo trae)', () => {
    montar()
    expect(inputFechaPedido()).toHaveAttribute('min', haceDias(7))
  })

  it('el admin no tiene min', () => {
    montar({ isAdmin: true })
    expect(inputFechaPedido()).not.toHaveAttribute('min')
  })

  it('quien no es admin no puede confirmar una fecha anterior al piso, y el mensaje dice cuál es', async () => {
    const { user, onGuardarSpy } = montar()
    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    expect(botonConfirmar()).toBeEnabled()

    fireEvent.change(inputFechaPedido(), { target: { value: haceDias(8) } })

    const [y, m, d] = haceDias(7).split('-')
    expect(
      screen.getByText(`La fecha del pedido no puede ser anterior al ${d}/${m}/${y}: hasta 7 días atrás. Si el pedido es de antes, lo carga un admin.`),
    ).toBeInTheDocument()
    expect(botonConfirmar()).toBeDisabled()
    expect(onGuardarSpy).not.toHaveBeenCalled()
  })

  it('el piso exacto entra', async () => {
    const { user, onGuardarSpy } = montar()
    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')

    fireEvent.change(inputFechaPedido(), { target: { value: haceDias(7) } })

    expect(botonConfirmar()).toBeEnabled()
    await user.click(botonConfirmar())
    expect(onGuardarSpy).toHaveBeenCalledWith(expect.objectContaining({ fecha: haceDias(7) }))
  })

  it('el piso sale de la política de la sucursal', async () => {
    estadoMock.diasAtrasFechaPedido = 2
    const { user } = montar()
    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    expect(inputFechaPedido()).toHaveAttribute('min', haceDias(2))

    fireEvent.change(inputFechaPedido(), { target: { value: haceDias(3) } })

    expect(screen.getByText(/hasta 2 días atrás/)).toBeInTheDocument()
    expect(botonConfirmar()).toBeDisabled()
  })

  it('el admin sí puede cargar una fecha anterior al piso', async () => {
    const { user, onGuardarSpy } = montar({ isAdmin: true })
    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')

    fireEvent.change(inputFechaPedido(), { target: { value: haceDias(30) } })

    expect(screen.queryByText(/no puede ser anterior/)).not.toBeInTheDocument()
    expect(botonConfirmar()).toBeEnabled()
    await user.click(botonConfirmar())
    expect(onGuardarSpy).toHaveBeenCalledWith(expect.objectContaining({ fecha: haceDias(30) }))
  })
})

describe('ModalPedido — no se confirma sin los datos que arman el precio (FRV-1, #1559)', () => {
  // Con la consulta de escalas caída, 12 unidades con una escala de $90 salían a $100 de
  // lista y el server lo aceptaba (el techo es la lista de hoy). Cargando o caída, Confirmar
  // queda bloqueado con su motivo, y lo que falló se puede volver a pedir.
  async function conPedidoListo(props: Partial<HarnessProps> = {}) {
    const m = montar(props)
    await elegirCliente(m.user, 'Kiosco El Sol')
    await agregarProducto(m.user, 'Gaseosa')
    return m
  }

  it.each([
    ['las escalas mayoristas'],
    ['las promociones'],
    ['los mínimos de venta'],
    ['los combos'],
  ])('con %s caídas, Confirmar queda bloqueado, dice cuáles y no manda el pedido', async (nombre) => {
    estadoMock.datosPrecio = { cargando: [], fallaron: [nombre], sinSenal: [] }
    const { user, onGuardarSpy } = await conPedidoListo()

    expect(botonConfirmar()).toBeDisabled()
    const aviso = screen.getByText(/No se puede confirmar:/).closest('[role="alert"]')
    expect(aviso).toHaveTextContent(`No se pudieron cargar ${nombre}`)
    await user.click(botonConfirmar())
    expect(onGuardarSpy).not.toHaveBeenCalled()
  })

  it('el alta pide que un error de promos con dato en memoria NO bloquee (decisión del dueño)', async () => {
    await conPedidoListo()
    expect(estadoMock.opcionesCombos?.promosFallanConDato).toBe(false)
  })

  it('"Reintentar" vuelve a pedir lo que falló', async () => {
    estadoMock.datosPrecio = { cargando: [], fallaron: ['las escalas mayoristas'], sinSenal: [] }
    const { user } = await conPedidoListo()

    await user.click(screen.getByRole('button', { name: 'Reintentar' }))
    expect(estadoMock.reintentarDatosPrecio).toHaveBeenCalledTimes(1)
  })

  it('mientras carga también bloquea, sin ofrecer Reintentar', async () => {
    estadoMock.datosPrecio = { cargando: ['las escalas mayoristas'], fallaron: [], sinSenal: [] }
    const { onGuardarSpy } = await conPedidoListo()

    expect(botonConfirmar()).toBeDisabled()
    expect(screen.getByText(/Todavía se están cargando las escalas mayoristas/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Reintentar' })).not.toBeInTheDocument()
    expect(onGuardarSpy).not.toHaveBeenCalled()
  })

  it('sin señal el alta se puede encolar: no bloquea por lo que no se pudo pedir', async () => {
    estadoMock.datosPrecio = { cargando: [], fallaron: [], sinSenal: ['las escalas mayoristas'] }
    const { user, onGuardarSpy } = await conPedidoListo()

    expect(botonConfirmar()).toBeEnabled()
    expect(screen.queryByText(/No se puede confirmar:/)).not.toBeInTheDocument()
    await user.click(botonConfirmar())
    expect(onGuardarSpy).toHaveBeenCalledTimes(1)
  })

  it('con todo cargado Confirmar sigue funcionando', async () => {
    const { user, onGuardarSpy } = await conPedidoListo()

    expect(botonConfirmar()).toBeEnabled()
    expect(screen.queryByText(/No se puede confirmar:/)).not.toBeInTheDocument()
    await user.click(botonConfirmar())
    expect(onGuardarSpy).toHaveBeenCalledTimes(1)
  })
})

// Decisión 4 del dueño (#1603): el «atrás» del teléfono cierra el alta por el mismo camino que la X y Escape:
// con el pedido a medio armar pregunta «Salir sin guardar»; sin tocar, cierra de una. Historial real de jsdom.
describe('ModalPedido (escritorio) — el «atrás» del teléfono', () => {

  beforeEach(() => {
    reiniciarAtrasModales()
    window.history.replaceState(null, '', '/')
  })

  it('con el pedido a medio armar pregunta; «Seguir con el pedido» lo deja y «Salir igual» cierra', async () => {
    const { user, onCloseSpy } = montar()
    await asentar()
    await agregarProducto(user, 'Gaseosa')

    await atras()
    expect(await screen.findByRole('button', { name: 'Salir igual' })).toBeInTheDocument()
    expect(onCloseSpy).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Seguir con el pedido' }))
    await asentar()
    expect(onCloseSpy).not.toHaveBeenCalled()
    expect(botonCarrito()).toHaveAccessibleName(/1 unidad/)

    await atras()
    await user.click(await screen.findByRole('button', { name: 'Salir igual' }))
    expect(onCloseSpy).toHaveBeenCalledTimes(1)
  })

  it('un alta recién abierta, sin tocar, cierra de una', async () => {
    const { onCloseSpy } = montar()
    await asentar()
    await atras()
    expect(onCloseSpy).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: 'Salir igual' })).not.toBeInTheDocument()
  })
})

// N1 y N3 de la revisión de C7 (decisión 4 del dueño, #1603).
describe('ModalPedido (escritorio) — comercio nuevo a medio cargar y guardado en vuelo', () => {
  beforeEach(() => {
    reiniciarAtrasModales()
    window.history.replaceState(null, '', '/')
  })

  // N1: el alta rápida del comercio vive en el estado local del modal, no en el pedido del container.
  it.each([
    ['el «atrás» del teléfono', async () => { await atras() }],
    ['la X', async () => { await userEvent.setup().click(screen.getByRole('button', { name: 'Cerrar' })) }],
  ])('con un comercio nuevo a medio tipear, %s pregunta «Salir sin guardar» y no cierra', async (_camino, accion) => {
    const { user, onCloseSpy } = montar({ isAdmin: true })
    await asentar()
    await user.click(screen.getByRole('button', { name: '+ Nuevo' }))
    await user.type(screen.getByPlaceholderText('Nombre fantasia *'), 'Despensa Nueva')

    await accion()

    expect(await screen.findByRole('button', { name: 'Salir igual' })).toBeInTheDocument()
    expect(onCloseSpy).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Seguir con el pedido' }))
    expect(screen.getByPlaceholderText('Nombre fantasia *')).toHaveValue('Despensa Nueva')
  })

  it('con el panel del comercio nuevo abierto pero sin tipear nada, cierra de una', async () => {
    const { user, onCloseSpy } = montar({ isAdmin: true })
    await asentar()
    await user.click(screen.getByRole('button', { name: '+ Nuevo' }))

    await atras()

    expect(onCloseSpy).toHaveBeenCalledTimes(1)
  })

  // N3: con el alta en vuelo va a entrar: «El pedido no se guardó» sería falso. El «atrás» se absorbe.
  it('con el alta guardándose, el «atrás» no pregunta «no se guardó» ni cierra', async () => {
    const { user, onCloseSpy } = montar({ guardando: true })
    await asentar()
    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')

    await atras()
    // Un solo «atrás»: con otro, la pregunta (si hubiera salido) se cerraría y el test no la vería.
    expect(screen.queryByRole('button', { name: 'Salir igual' })).not.toBeInTheDocument()
    expect(screen.queryByText(/El pedido no se guardó/)).not.toBeInTheDocument()
    expect(onCloseSpy).not.toHaveBeenCalled()
    expect(botonCarrito()).toHaveAccessibleName(/1 unidad/)

    // Y el siguiente «atrás» tampoco: la entrada se repone y sigue absorbiendo.
    await atras()
    expect(onCloseSpy).not.toHaveBeenCalled()
  })

  it('con el alta guardándose, la X y Escape tampoco cierran', async () => {
    const { user, onCloseSpy } = montar({ guardando: true })
    await asentar()
    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')

    await user.click(screen.getByRole('button', { name: 'Cerrar' }))
    await user.keyboard('{Escape}')

    expect(screen.queryByRole('button', { name: 'Salir igual' })).not.toBeInTheDocument()
    expect(onCloseSpy).not.toHaveBeenCalled()
  })
})

describe('ModalPedido — excepciones a la compra mínima y al envío (#1656, D4a)', () => {
  const CLIENTE_SIN_MINIMO = { id: '15', nombre_fantasia: 'Kiosco Sin Minimo', razon_social: 'SM SRL', direccion: 'Alsina 1', horarios_atencion: '08:00-18:00', sin_compra_minima: true }
  const CLIENTE_SIN_ENVIO = { id: '16', nombre_fantasia: 'Kiosco Sin Envio', razon_social: 'SE SRL', direccion: 'Alsina 2', horarios_atencion: '08:00-18:00', sin_cargo_envio: true }

  /** Modo «cargo»: bajo $ 15.000 paga $ 500 de envío. 1 Gaseosa ($ 1.250) queda bajo el mínimo. */
  function politicaConEnvio() {
    estadoMock.modoMinimoPedido = 'cargo'
    estadoMock.montoMinimoPedido = 15000
    estadoMock.cargoEnvioPedido = 500
    estadoMock.clientesExtra = [CLIENTE_SIN_MINIMO, CLIENTE_SIN_ENVIO]
  }

  it('el admin ve las dos casillas; el preventista y el encargado no (D4c)', async () => {
    politicaConEnvio()
    const admin = montar({ isAdmin: true })
    await elegirCliente(admin.user, 'Kiosco El Sol')
    await agregarProducto(admin.user, 'Gaseosa')
    await admin.user.click(botonCarrito())
    expect(screen.getByRole('checkbox', { name: /Sin compra mínima/ })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: /Sin cargo de envío/ })).toBeInTheDocument()
    cleanup()

    const prev = montar({ isAdmin: false })
    await elegirCliente(prev.user, 'Kiosco El Sol')
    await agregarProducto(prev.user, 'Gaseosa')
    await prev.user.click(botonCarrito())
    expect(screen.queryByRole('checkbox', { name: /Sin compra mínima/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /Sin cargo de envío/ })).not.toBeInTheDocument()
    cleanup()

    // D4c (decisión del dueño, 07/12): sólo el admin exceptúa una venta; el encargado no.
    const enc = montar({ isAdmin: false, isEncargado: true })
    await elegirCliente(enc.user, 'Kiosco El Sol')
    await agregarProducto(enc.user, 'Gaseosa')
    await enc.user.click(botonCarrito())
    expect(screen.queryByRole('checkbox', { name: /Sin compra mínima/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: /Sin cargo de envío/ })).not.toBeInTheDocument()
  })

  it('«sin envío»: el cargo mostrado baja a 0, pide el motivo en rojo y no deja confirmar sin él', async () => {
    politicaConEnvio()
    const { user, onGuardarSpy } = montar({ isAdmin: true })
    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())

    expect(screen.getAllByText(/Este pedido paga \$ 500,00 de envío/).length).toBeGreaterThan(0)

    await user.click(screen.getByRole('checkbox', { name: /Sin cargo de envío/ }))
    expect(screen.queryByText(/Este pedido paga/)).not.toBeInTheDocument()

    const motivo = screen.getByLabelText(/Motivo de la excepción/)
    expect(motivo).toHaveAttribute('aria-invalid', 'true')
    expect(botonConfirmar()).toBeDisabled()

    await user.type(motivo, 'Pedido de cortesía')
    expect(motivo).toHaveAttribute('aria-invalid', 'false')
    expect(botonConfirmar()).toBeEnabled()
    await user.click(botonConfirmar())
    expect(onGuardarSpy).toHaveBeenCalledWith(expect.objectContaining({
      excepcionEnvio: true, excepcionMotivo: 'Pedido de cortesía',
    }))
  })

  it('«sin envío» no saca el mínimo: en modo bloquear sigue sin dejar confirmar', async () => {
    estadoMock.montoMinimoPedido = 100000
    const { user } = montar({ isAdmin: true })
    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    await user.click(screen.getByRole('checkbox', { name: /Sin cargo de envío/ }))
    await user.type(screen.getByLabelText(/Motivo de la excepción/), 'x')
    expect(screen.getAllByText(/no alcanza la compra mínima/).length).toBeGreaterThan(0)
    expect(botonConfirmar()).toBeDisabled()

    // «Sin compra mínima» sí: ya no se rechaza.
    await user.click(screen.getByRole('checkbox', { name: /Sin compra mínima/ }))
    expect(screen.queryByText(/no alcanza la compra mínima/)).not.toBeInTheDocument()
    expect(botonConfirmar()).toBeEnabled()
  })

  it('un cliente sin cargo de envío: aviso para cualquier rol y sin cargo, sin pedir motivo', async () => {
    politicaConEnvio()
    const { user } = montar({ isAdmin: false })
    await elegirCliente(user, 'Kiosco Sin Envio')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    expect(screen.getByTestId('aviso-marcas-cliente')).toHaveTextContent('Este cliente no paga envío.')
    expect(screen.queryByText(/Este pedido paga/)).not.toBeInTheDocument()
    expect(botonConfirmar()).toBeEnabled()
  })

  it('un cliente sin compra mínima no se rechaza bajo el mínimo (modo bloquear)', async () => {
    estadoMock.montoMinimoPedido = 100000
    estadoMock.clientesExtra = [CLIENTE_SIN_MINIMO]
    const { user } = montar({ isAdmin: false })
    await elegirCliente(user, 'Kiosco Sin Minimo')
    await agregarProducto(user, 'Gaseosa')
    expect(screen.queryByText(/no alcanza la compra mínima/)).not.toBeInTheDocument()
    expect(botonConfirmar()).toBeEnabled()
  })

  it('el vale blanco no ofrece exceptuar nada', async () => {
    politicaConEnvio()
    const { user } = montar({ isAdmin: true })
    await elegirCliente(user, 'Empresa Propia')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    expect(screen.queryByRole('checkbox', { name: /Sin cargo de envío/ })).not.toBeInTheDocument()
  })
})

/** El renglón del buscador, por el nombre del producto. */
const enElBuscador = (nombre: RegExp) => screen.findByRole('button', { name: nombre })

describe('quien carga el pedido ve las vencidas', () => {
  beforeEach(() => { estadoMock.vencidos = [{ producto_id: 1, vencidas: 12, desde: '2026-12-17' }] })

  it('en el buscador: de 40, 12 vencidas y 28 buenas, y se puede agregar', async () => {
    const { user } = montar()
    await elegirCliente(user, 'Kiosco El Sol')
    await user.type(screen.getByPlaceholderText(/buscar producto/i), 'Gaseosa')
    const fila = await enElBuscador(/Gaseosa Cola 2L/)
    expect(fila).toHaveTextContent(/12 vencidas/i)
    expect(fila).toHaveTextContent(/28/)
    expect(fila).not.toHaveTextContent(/Stock: 40/)
    expect(fila).toHaveAttribute('aria-disabled', 'false')
  })

  it('en el pedido el aviso queda a la vista y se confirma igual, sin otro paso', async () => {
    const { user, onGuardarSpy } = montar()
    await elegirCliente(user, 'Kiosco El Sol')
    await agregarProducto(user, 'Gaseosa')
    await user.click(botonCarrito())
    expect(document.body.textContent).toMatch(/12 vencidas/i)
    await user.click(screen.getByRole('button', { name: 'Confirmar' }))
    await waitFor(() => expect(onGuardarSpy).toHaveBeenCalledTimes(1))
  })

  it('(cuidar) sin el dato (sin señal o un servidor de antes) se ve como siempre', async () => {
    estadoMock.vencidos = undefined
    const { user } = montar()
    await elegirCliente(user, 'Kiosco El Sol')
    await user.type(screen.getByPlaceholderText(/buscar producto/i), 'Gaseosa')
    const fila = await enElBuscador(/Gaseosa Cola 2L/)
    expect(fila).toHaveTextContent('Stock: 40')
    expect(fila).not.toHaveTextContent(/vencid/i)
  })

  it('(cuidar) un producto sin vencidas no dice nada', async () => {
    const { user } = montar()
    await elegirCliente(user, 'Kiosco El Sol')
    await user.type(screen.getByPlaceholderText(/buscar producto/i), 'Galletitas')
    expect(await enElBuscador(/Galletitas Surtidas/)).not.toHaveTextContent(/vencid/i)
  })
})
