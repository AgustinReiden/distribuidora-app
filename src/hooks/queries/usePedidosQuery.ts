/**
 * TanStack Query hooks para Pedidos
 * Reemplaza el hook usePedidos con mejor cache y gestión de estado
 */
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { useSucursal } from '../../contexts/SucursalContext'
import type { PedidoDB, PedidoItemDB, PerfilDB, FiltrosPedidosState, PedidoSalvedadResumen, TipoComprobanteVenta } from '../../types'
import { productosKeys } from './useProductosQuery'
import { clientesKeys } from './useClientesQuery'
import { promocionesKeys } from './usePromocionesQuery'
import { invalidarCuposPromo } from './cuposPromoCache'
import { fechaLocalISO } from '../../utils/formatters'
import { argQuienCobro } from '../../utils/quienCobro'
import { nuevoRequestId, type VerificacionDeAlta } from '../../utils/idempotencia'
import { isTransientNetworkError, conPlazoDeRed } from '../../utils/retryWithBackoff'
import { RechazoDeNegocioError } from '../../utils/rechazoDeNegocio'
import type { OrigenPrecioItem } from '../../utils/origenPrecio'
import {
  construirFiltrosPedidos,
  aplicarFiltroConSalvedad,
  EMBED_CON_SALVEDAD,
  conSalvedadVigente,
  EMBED_SIN_SALVEDAD,
  sinEmbedSalvedad,
} from '../../utils/construirFiltrosPedidos'
import { traerTodo } from '../../utils/paginacion'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { PEDIDO_ITEM_COLUMNAS } from '../../lib/pedidoItemColumnas'
import { camposComboRPC, type CamposCombo } from '../../utils/combosPedido'
import { mismoTotalDelAlta } from '../../utils/totalDelAlta'
import type { ExcepcionVentaPayload } from '../../utils/montoMinimo'
import { invalidarMora, invalidarNotasCreditoYMora } from './invalidacionesDeuda'
import type { ResultadoRevertirCancelacion } from '../../utils/revertirCancelacion'

// Query keys
export const pedidosKeys = {
  all: (sucursalId: number | null) => ['pedidos', sucursalId] as const,
  lists: (sucursalId: number | null) => [...pedidosKeys.all(sucursalId), 'list'] as const,
  list: (sucursalId: number | null, filters: Partial<FiltrosPedidosState>) => [...pedidosKeys.lists(sucursalId), filters] as const,
  details: (sucursalId: number | null) => [...pedidosKeys.all(sucursalId), 'detail'] as const,
  detail: (sucursalId: number | null, id: string) => [...pedidosKeys.details(sucursalId), id] as const,
  byTransportista: (sucursalId: number | null, transportistaId: string) => [...pedidosKeys.all(sucursalId), 'transportista', transportistaId] as const,
  byCliente: (sucursalId: number | null, clienteId: string) => [...pedidosKeys.all(sucursalId), 'cliente', clienteId] as const,
  historial: (sucursalId: number | null, pedidoId: string) => [...pedidosKeys.all(sucursalId), 'historial', pedidoId] as const,
  eliminados: (sucursalId: number | null) => [...pedidosKeys.all(sucursalId), 'eliminados'] as const,
  paginated: (sucursalId: number | null, page: number, pageSize: number, filters: Partial<FiltrosPedidosState>) =>
    [...pedidosKeys.all(sucursalId), 'paginated', page, pageSize, filters] as const,
  noEntregados: (sucursalId: number | null) => [...pedidosKeys.all(sucursalId), 'no-entregados'] as const,
  noPagados: (sucursalId: number | null) => [...pedidosKeys.all(sucursalId), 'no-pagados'] as const,
  paraEntregaYPago: (sucursalId: number | null) => [...pedidosKeys.all(sucursalId), 'para-entrega-y-pago'] as const,
  asignados: (sucursalId: number | null) => [...pedidosKeys.all(sucursalId), 'asignados'] as const,
}

// Types
interface PedidoItemInput extends CamposCombo {
  productoId?: string
  producto_id?: string
  cantidad: number
  precioUnitario?: number
  precio_unitario?: number
  esBonificacion?: boolean
  promocionId?: string
  neto_unitario?: number
  iva_unitario?: number
  impuestos_internos_unitario?: number
  porcentaje_iva?: number
}

interface CrearPedidoInput {
  clienteId: string
  items: PedidoItemInput[]
  total: number
  usuarioId: string | null
  notas?: string
  formaPago?: string
  estadoPago?: string
  montoPagado?: number
  fecha?: string
  /**
   * 'VB' = vale blanco: el SERVIDOR lo precia a costo e ignora total, neto,
   * IVA, forma y estado de pago que mande el front (el front no ve costos).
   */
  tipoFactura?: TipoComprobanteVenta
  totalNeto?: number
  totalIva?: number
  fechaEntregaProgramada?: string
  // Preventista al que se asigna el pedido. Si se omite/iguala a usuarioId,
  // el RPC usa auth.uid() (comportamiento histórico). Si difiere, el RPC
  // exige que el actor sea admin (mig 060).
  preventistaId?: string | null
  /**
   * #1656 (D4a): la excepción de LA VENTA a la compra mínima y/o al envío, sólo de un admin y
   * con motivo (`p_excepcion`). Las marcas del cliente no se mandan: las lee el server.
   */
  excepcion?: ExcepcionVentaPayload
  /**
   * Clave de idempotencia del alta (mig 071, columna `pedidos.offline_id` con
   * índice único parcial). Sin esto, el alta NO es idempotente: las mutations de
   * react-query reintentan ante error de red, y si la RPC commiteó pero la
   * respuesta se perdió —señal débil, no caída: con 3G malo `navigator.onLine`
   * sigue en true— el pedido se crea dos o tres veces, descontando stock cada
   * vez. Los pagos tienen `client_request_id` desde la mig 167; el alta se había
   * quedado atrás, con la protección existiendo y sin usarse en el camino online.
   *
   * Tiene que ser estable por INTENCIÓN de alta: el mismo valor en todo reintento
   * del mismo pedido, y distinto para un pedido nuevo aunque tenga el mismo
   * contenido (un cliente puede repetir el pedido en el día).
   */
  offlineId?: string
  /**
   * Por qué se cobró cada precio (mig 148/149). Se registra en un segundo paso,
   * después de crear el pedido: es metadato analítico y no justifica tocar
   * `crear_pedido_completo`. Si falta o falla, los ítems quedan en
   * 'desconocido' y el reporte de comisiones los cuenta como sin desglose.
   */
  origenes?: OrigenPrecioItem[]
  /** Corta los requests del alta. La pasa el replay de la cola con su plazo (#1303). */
  signal?: AbortSignal
  /**
   * La sucursal de los requests del alta. La pasa el replay de la cola: la de la
   * operación encolada, sin tocar el header global (INF-2, #1563). Sin ella, el
   * header global (la sucursal activa).
   */
  sucursalId?: number | null
}

interface CambiarClienteInput {
  pedidoId: string
  nuevoClienteId: string
  usuarioId: string | null
  // Items YA recalculados para el cliente nuevo (mayorista/promo/descuento +
  // desglose fiscal). Mismo shape que CrearPedidoInput.items.
  items: PedidoItemInput[]
  total: number
  totalNeto?: number
  totalIva?: number
  motivo?: string
  // #1248: a dónde van los pagos (ver ModalCambiarCliente). Sin valor, el
  // server usa 'pedido_nuevo'.
  destinoPagos?: 'pedido_nuevo' | 'cliente_original'
}

interface ActualizarEstadoInput {
  pedidoId: string
  nuevoEstado: string
  /**
   * Fecha (YYYY-MM-DD) a la que pertenece la entrega. Sin esto se estampa HOY,
   * que es incorrecto cuando la entrega se marca al día siguiente: la rendición
   * del día del reparto queda vacía y la del día que se cargó, inflada. Cuando
   * la entrega sale de una ruta, la fecha correcta es la del recorrido.
   */
  fechaEntrega?: string
  /**
   * Quién lo repartió, cuando el pedido no tenía chofer (#1204). Sólo cuenta al
   * marcar 'entregado': el server rechaza un entregado sin chofer ni retiro.
   */
  transportistaId?: string | null
  /** El cliente lo retiró en el depósito: entregado sin chofer (#1204). */
  retiroDeposito?: boolean
}

// SELECT shape compartido por las consultas de pedidos con cliente + items.
// Se usan template literals con `as const` para que `.select()` conserve la
// inferencia de PostgREST: un string sin literal-type degradaria el resultado
// a GenericStringError. Mantener sincronizado con el tipo PedidoDB.
const PEDIDO_PRODUCT_COLS = 'id, nombre, codigo, categoria, subcategoria_id, unidades_de_venta_por_fardo, etiqueta_bulto' as const
// `descuento_porcentaje` + `descuentos_categoria` viajan porque ModalEditarPedido
// re-resuelve los precios al editar: sin ellos un producto agregado en la edición
// entraba a precio de lista y el cliente con descuento lo pagaba de más. El embed
// va aliasado para que el shape coincida con ClienteDB (que ya usa
// `descuentos_categoria`), igual que lo aplana `flattenClienteRow`.
// `cdc_select` se acotó dos veces: por sucursal en la mig 228 y por rol en la
// 243 (`es_encargado_o_admin() OR es_preventista()`). Para el transportista el
// embed viene `[]` — no pasa nada, porque la comanda y la hoja de ruta imprimen
// los precios guardados en `pedido_items` y no los recotizan. Quien SÍ recotiza
// (ModalPedido, ModalEditarPedido, ModalCambiarCliente) es siempre preventista,
// encargado o admin, que son justo los que la policy deja pasar.
// `tipo_factura_default`: la tarjeta lo necesita para saber si el cliente está
// habilitado para vale blanco (menú de conversión de comprobante, N10). Es una
// columna, no un embed: no suma ambigüedad de FKs.
const PEDIDO_CLIENT_COLS = 'id, nombre_fantasia, razon_social, cuit, direccion, aclaracion_direccion, telefono, contacto, latitud, longitud, horarios_atencion, dias_atencion, horario_entrega, zona_id, descuento_porcentaje, tipo_factura_default, descuentos_categoria:cliente_descuentos_categoria(categoria, descuento_porcentaje)' as const
// pagos(forma_pago, monto): permite a la card derivar la forma de pago real
// (incluido "Combinado") sin queries extra. `de_saldo_a_favor` (#1469): el pago
// llegó desde un crédito del cliente; la card y la boleta impresa muestran
// "Saldo a favor aplicado". Los pagos combinados se guardan
// como N filas en `pagos` (una por forma_pago); pedidos.forma_pago es el
// valor original al crear el pedido y queda desactualizado tras un combinado.
// Exportado para reutilizar la MISMA forma de pedido en queries que embeben
// pedidos (p. ej. las paradas de un recorrido en useRecorridoExistenteQuery),
// garantizando paridad con el pool de la ruta para optimizar y generar el PDF.
// `deuda_previa` y `deuda_previa_detalle` son computed columns de PostgREST
// (migs 215 y 218): cuanto debia el cliente ANTES de este pedido, y que boletas.
// No salen de `clientes.saldo_cuenta` — ese es un escalar del presente e incluye
// los pedidos POSTERIORES, que fue el bug del PR #530.
//
// Van en el select COMPARTIDO y no solo en la lista porque las comandas se
// imprimen desde tres lugares distintos —la card, la hoja de ruta
// (useRecorridosHojaRutaQuery) y la ruta recien armada
// (useRecorridoExistenteQuery)— y las tres tienen que llevar la deuda al papel
// del transportista. Medido: 21 ms las dos juntas sobre 53 pedidos.
// El modo de la foto del regalo (`regalo_mueve_stock_foto`, #1376) viaja en
// PEDIDO_ITEM_COLUMNAS: es una columna real de pedido_items (#1417). Fue una
// columna computada, y una computada recibe la fila entera: pasarla exige SELECT
// sobre todas las columnas, incluida `costo_unitario_al_crear`, que no se lee
// por REST (mig 327), y la consulta entera daba 403 para todos los roles (#1416).
// `promocion.regalo_mueve_stock` queda como fallback de un cache viejo.
export const PEDIDO_SELECT = `*, deuda_previa, deuda_previa_detalle, cliente:clientes(${PEDIDO_CLIENT_COLS}), items:pedido_items(${PEDIDO_ITEM_COLUMNAS}, producto:productos(${PEDIDO_PRODUCT_COLS}), promocion:promociones(unidades_por_bloque, regalo_mueve_stock)), pagos(forma_pago, monto, de_saldo_a_favor, a_cuenta)` as const
const PEDIDO_SELECT_CLIENTE_INNER = `*, deuda_previa, deuda_previa_detalle, cliente:clientes!inner(${PEDIDO_CLIENT_COLS}), items:pedido_items(${PEDIDO_ITEM_COLUMNAS}, producto:productos(${PEDIDO_PRODUCT_COLS}), promocion:promociones(unidades_por_bloque, regalo_mueve_stock)), pagos(forma_pago, monto, de_saldo_a_favor, a_cuenta)` as const


// Helper: cargar salvedades para un conjunto de pedidos
async function enrichWithSalvedades(pedidos: Record<string, unknown>[]): Promise<Record<string, PedidoSalvedadResumen[]>> {
  const pedidosEntregadosIds = pedidos
    .filter(p => p.estado === 'entregado')
    .map(p => p.id)

  if (pedidosEntregadosIds.length === 0) return {}

  const { data: salvedades, error } = await supabase
    .from('salvedades_items')
    .select('id, pedido_id, motivo, cantidad_afectada, monto_afectado, estado_resolucion, producto_id, recargo_combo')
    .in('pedido_id', pedidosEntregadosIds)
  // FRT-8: antes el error se tragaba y la lista salía igual, sin ninguna salvedad:
  // un pedido con faltante se veía como entregado completo. Que falle la lista
  // (con su "Reintentar") es mejor que una lista que miente.
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudieron cargar las salvedades de los pedidos. Revisá la señal e intentá de nuevo.')

  const salvedadesMap: Record<string, PedidoSalvedadResumen[]> = {}
  if (salvedades) {
    for (const s of salvedades) {
      const pedidoId = String(s.pedido_id)
      if (!salvedadesMap[pedidoId]) salvedadesMap[pedidoId] = []
      salvedadesMap[pedidoId].push({
        id: String(s.id),
        motivo: s.motivo,
        cantidad_afectada: s.cantidad_afectada,
        monto_afectado: Number(s.monto_afectado),
        estado_resolucion: s.estado_resolucion,
        producto_id: String(s.producto_id),
        // #1192: el recargo por combo roto, aparte de lo rechazado.
        recargo_combo: s.recargo_combo == null ? null : Number(s.recargo_combo),
      })
    }
  }
  return salvedadesMap
}

// Fetch functions

async function fetchPedidoById(id: string): Promise<PedidoDB | null> {
  const { data, error } = await supabase
    .from('pedidos')
    .select(PEDIDO_SELECT)
    .eq('id', id)
    .single()

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar el pedido. Revisá la señal e intentá de nuevo.')
  return data as PedidoDB
}

async function fetchPedidosByTransportista(transportistaId: string): Promise<PedidoDB[]> {
  const { data, error } = await supabase
    .from('pedidos')
    .select(PEDIDO_SELECT)
    .eq('transportista_id', transportistaId)
    .in('estado', ['asignado'])
    .order('orden_entrega', { ascending: true, nullsFirst: false })

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar los pedidos del transportista. Revisá la señal e intentá de nuevo.')
  return (data || []) as PedidoDB[]
}

async function fetchPedidosByCliente(clienteId: string): Promise<PedidoDB[]> {
  const { data, error } = await supabase
    .from('pedidos')
    .select(`*, items:pedido_items(${PEDIDO_ITEM_COLUMNAS}, producto:productos(${PEDIDO_PRODUCT_COLS}), promocion:promociones(unidades_por_bloque, regalo_mueve_stock)), pagos(forma_pago, monto, de_saldo_a_favor, a_cuenta)` as const)
    .eq('cliente_id', clienteId)
    .order('created_at', { ascending: false })
    .limit(50)

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar los pedidos del cliente. Revisá la señal e intentá de nuevo.')
  return (data || []) as PedidoDB[]
}

// Pedidos "rutables" (sin paginar) para el modal de gestión de rutas: el pool
// disponible para armar/editar la ruta del día son los pedidos en 'pendiente' o
// 'en_preparacion' de la sucursal (aún sin transportista ni ruta). La
// asignación del transportista + marca "en camino" ahora la hace "Armar ruta
// del día" (RPC aplicar_orden_ruta, mig 088), no una acción aparte. Se trae sin
// paginar porque la optimización necesita TODOS, no la página visible (15).
// Las paradas de una ruta ya armada se cargan aparte (useRecorridoExistenteQuery).
export async function fetchPedidosAsignados(sucursalId: number | null): Promise<PedidoDB[]> {
  const construirQuery = () => {
    let query = supabase
      .from('pedidos')
      .select(PEDIDO_SELECT)
      .in('estado', ['pendiente', 'en_preparacion'])

    if (sucursalId != null) {
      query = query.eq('sucursal_id', sucursalId)
    }

    return query.order('fecha', { ascending: true, nullsFirst: false }).order('id', { ascending: true })
  }

  return traerTodo<PedidoDB>(construirQuery, { etiqueta: 'los pedidos asignados' })
}

// Paginated fetch
export interface PaginatedResult<T> {
  data: T[]
  totalCount: number
}

/** Lo que la lista paginada lee de cada fila de `pedidos` (el resto viaja tal cual a `PedidoDB`). */
type FilaListaPedidos = Record<string, unknown> & {
  id: number
  estado?: string | null
  usuario_id?: string | null
  transportista_id?: string | null
  entregado_por?: string | null
}

async function fetchPedidosPaginated(
  page: number,
  pageSize: number,
  filters?: Partial<FiltrosPedidosState>,
  search?: string
): Promise<PaginatedResult<PedidoDB>> {
  const from = (page - 1) * pageSize
  const to = from + pageSize - 1

  const hasSearch = search && search.trim().length > 0

  // Use !inner join when searching so PostgREST filters parent rows by client fields
  const selectStr = hasSearch ? PEDIDO_SELECT_CLIENTE_INNER : PEDIDO_SELECT
  // 1598-b4: el filtro con/sin salvedad es un embed (ver aplicarFiltroConSalvedad).
  const conSalvedad = conSalvedadVigente(filters, search)

  // `created_at` solo no es único (un alta masiva o el replay de la cola comparten
  // timestamp): sin desempate, `range()` puede repetir un pedido entre dos páginas
  // y saltar otro. El `id` lo fija.
  // El select con el embed ya no es un literal: el tipo de la fila se dice a mano (lo que se lee acá).
  let query = supabase
    .from('pedidos')
    .select<string, FilaListaPedidos>(selectStr + (conSalvedad === 'con_salvedad' ? EMBED_CON_SALVEDAD : conSalvedad === 'sin_salvedad' ? EMBED_SIN_SALVEDAD : ''), { count: 'exact' })
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })

  query = construirFiltrosPedidos(query, filters, search)
  query = aplicarFiltroConSalvedad(query, conSalvedad)
  query = query.range(from, to)

  const { data: filas, error, count } = await query
  const data = filas?.map(sinEmbedSalvedad)

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar los pedidos. Revisá la señal e intentá de nuevo.')

  // Enrich with perfiles
  const perfilIds = new Set<string>()
  for (const pedido of (data || [])) {
    if (pedido.usuario_id) perfilIds.add(pedido.usuario_id as string)
    if (pedido.transportista_id) perfilIds.add(pedido.transportista_id as string)
    // Quien marcó la entrega (trigger del servidor): va en la misma consulta de perfiles.
    if (pedido.entregado_por) perfilIds.add(pedido.entregado_por as string)
  }

  let perfilesMap: Record<string, PerfilDB> = {}
  if (perfilIds.size > 0) {
    const { data: perfiles, error: errorPerfiles } = await supabase
      .from('perfiles')
      .select('id, nombre')
      .in('id', Array.from(perfilIds))
    // FRT-8: sin perfiles la lista salía con el vendedor y el chofer en blanco, sin aviso.
    if (errorPerfiles) throw errorDeSupabase(errorPerfiles, 'Sin conexión: no se pudo cargar quién cargó y quién reparte cada pedido. Revisá la señal e intentá de nuevo.')

    if (perfiles) {
      perfilesMap = Object.fromEntries(
        (perfiles as PerfilDB[]).map(p => [p.id, p])
      )
    }
  }

  // Enrich with salvedades
  const salvedadesMap = await enrichWithSalvedades(data || [])

  const enrichedPedidos = (data || []).map(pedido => ({
    ...pedido,
    usuario: pedido.usuario_id ? perfilesMap[pedido.usuario_id] : null,
    transportista: pedido.transportista_id ? perfilesMap[pedido.transportista_id] : null,
    entregado_por_perfil: pedido.entregado_por ? (perfilesMap[pedido.entregado_por as string] ?? null) : null,
    salvedades: salvedadesMap[String(pedido.id)] || [],
  }))

  return { data: enrichedPedidos as unknown as PedidoDB[], totalCount: count ?? 0 }
}

// Mutation functions
/**
 * Lo que devuelve el alta. `idempotente` dice que el servidor NO creó nada:
 * ya tenía un pedido con ese `offline_id` y devolvió aquel. Va acompañado del
 * cliente y el total de ESE pedido para que quien reintenta pueda verificar que
 * es el suyo antes de darlo por sincronizado (ver `verificarRespuestaIdempotente`
 * en useOfflineSync). Vienen en null si el pedido no se pudo leer.
 */
export interface CrearPedidoResult {
  id: string
  idempotente?: boolean
  clienteId?: string | null
  /**
   * Total del pedido según el servidor. En un vale blanco es el único total
   * que existe (lo calcula la RPC a costo); en el resto puede venir vacío.
   */
  total?: number | null
  /**
   * Cargo de envío que el servidor le puso al pedido (0 si no lleva). `total` ya
   * lo incluye. Ausente en una respuesta que no lo trae; null si el pedido
   * existente no se pudo leer.
   */
  cargoEnvio?: number | null
  /**
   * #1469: saldo a favor del cliente que la boleta nueva absorbió al crearse
   * (FIFO), y el que fue a boletas más viejas impagas. Ausentes si no se aplicó
   * nada. En la rama idempotente viene sólo `saldoAFavorAplicado` (#1492): lo que
   * la boleta tiene cobrado desde un crédito; lo que fue a otras boletas no se
   * guarda y no se repite.
   */
  saldoAFavorAplicado?: number
  saldoAFavorOtras?: number
}

/** Lo que un intento del alta le pone a cada uno de sus requests. */
interface Intento {
  signal?: AbortSignal
  sucursalId?: number | null
}

/**
 * Le pone a un request de PostgREST la señal y la sucursal del intento, si las hay.
 *
 * La sucursal va en el request y no en el header global (`setSucursalHeader`): el
 * replay de la cola manda cada pedido con la sucursal en la que se encoló, y si la
 * fijaba en el global, la pantalla —que en ese momento podía estar en otra
 * sucursal— consultaba y cacheaba con la del pedido (INF-2, #1563). El wrapper de
 * `fetch` no pisa un `X-Sucursal-ID` que ya trae el request.
 */
function delIntento<B extends { abortSignal(signal: AbortSignal): B; setHeader(name: string, value: string): B }>(
  builder: B,
  intento: Intento = {},
): B {
  let b = builder
  if (intento.sucursalId != null) b = b.setHeader('X-Sucursal-ID', String(intento.sucursalId))
  if (intento.signal) b = b.abortSignal(intento.signal)
  return b
}

/**
 * Cliente, total y cargo de envío del pedido que el servidor reconoció como ya
 * existente.
 *
 * Sin esta lectura, "ya existía" es indistinguible de "existe uno de otro con
 * la misma clave": la RPC devuelve solo el id. Si la fila no se puede leer
 * —RLS, o la red se cortó justo acá— devuelve null y el llamador decide; nunca
 * tira, porque el pedido propio ya está creado y hacer fallar el alta por una
 * verificación sería el peor intercambio.
 */
async function leerPedidoExistente(
  pedidoId: string,
  intento?: Intento,
): Promise<{ clienteId: string | null; total: number | null; cargoEnvio: number | null } | null> {
  try {
    const { data, error } = await delIntento(
      supabase
        .from('pedidos')
        .select('cliente_id, total, cargo_envio')
        .eq('id', pedidoId),
      intento,
    ).maybeSingle()
    if (error || !data) return null
    const fila = data as {
      cliente_id: string | number | null
      total: number | null
      cargo_envio: number | null
    }
    return {
      clienteId: fila.cliente_id != null ? String(fila.cliente_id) : null,
      total: fila.total != null ? Number(fila.total) : null,
      cargoEnvio: fila.cargo_envio != null ? Number(fila.cargo_envio) : null,
    }
  } catch {
    return null
  }
}

/** Lo que se espera la respuesta de `verificarClaveDeAlta` antes de darla por perdida. */
const PLAZO_VERIFICAR_ALTA_MS = 10_000

/**
 * ¿Entró el alta con esta clave? (#1543). Se pregunta antes de acuñar otra clave
 * cuando la anterior quedó en duda (ver `pasoDeAlta`). Sólo `id`: la RLS deja ver
 * al usuario sus propios pedidos, y la clave es única en toda la tabla.
 *
 * Nunca tira. Sólo una respuesta limpia sin fila es `no_entro`: un error —también
 * uno con código— o el plazo vencido son `sin_respuesta`, porque con ellos no se
 * puede afirmar que el pedido no existe.
 */
export async function verificarClaveDeAlta(offlineId: string): Promise<VerificacionDeAlta> {
  try {
    const { data, error } = await conPlazoDeRed(
      async (signal) => await supabase
        .from('pedidos')
        .select('id')
        .eq('offline_id', offlineId)
        .abortSignal(signal)
        .maybeSingle(),
      PLAZO_VERIFICAR_ALTA_MS,
    )
    if (error) return { resultado: 'sin_respuesta' }
    if (data == null) return { resultado: 'no_entro' }
    const id = (data as { id?: string | number | null }).id
    return id != null ? { resultado: 'entro', pedidoId: String(id) } : { resultado: 'sin_respuesta' }
  } catch {
    return { resultado: 'sin_respuesta' }
  }
}

async function crearPedido(input: CrearPedidoInput): Promise<CrearPedidoResult> {
  const itemsParaRPC = input.items.map(item => ({
    producto_id: item.productoId || item.producto_id,
    cantidad: item.cantidad,
    precio_unitario: item.precioUnitario ?? item.precio_unitario ?? 0,
    ...(item.esBonificacion ? { es_bonificacion: true } : {}),
    ...(item.promocionId ? { promocion_id: item.promocionId } : {}),
    ...(item.neto_unitario != null ? { neto_unitario: item.neto_unitario } : {}),
    ...(item.iva_unitario != null ? { iva_unitario: item.iva_unitario } : {}),
    ...(item.impuestos_internos_unitario != null ? { impuestos_internos_unitario: item.impuestos_internos_unitario } : {}),
    ...(item.porcentaje_iva != null ? { porcentaje_iva: item.porcentaje_iva } : {}),
    // #1191: la línea de un combo (la valida el server).
    ...camposComboRPC(item),
  }))

  // `crear_pedido_idempotente` (mig 071) envuelve a `crear_pedido_completo`: si
  // ya vio ese `p_offline_id` devuelve el pedido que creó la primera vez en vez
  // de crear otro. Existía desde abril y sólo la usaba el replay offline; el
  // camino online llamaba a la RPC cruda y quedaba expuesto al reintento
  // automático de react-query. Sin `offlineId` se comporta igual que antes.
  const { data, error } = await delIntento(supabase.rpc('crear_pedido_idempotente', {
    p_offline_id: input.offlineId ?? null,
    p_cliente_id: input.clienteId,
    p_total: input.total,
    p_usuario_id: input.usuarioId,
    p_items: itemsParaRPC,
    p_notas: input.notas || null,
    p_forma_pago: input.formaPago || 'efectivo',
    p_estado_pago: input.estadoPago || 'pendiente',
    ...(input.fecha ? { p_fecha: input.fecha } : {}),
    p_tipo_factura: input.tipoFactura || 'ZZ',
    p_total_neto: input.totalNeto ?? input.total,
    p_total_iva: input.totalIva ?? 0,
    ...(input.fechaEntregaProgramada ? { p_fecha_entrega_programada: input.fechaEntregaProgramada } : {}),
    p_preventista_id: input.preventistaId && input.preventistaId !== input.usuarioId
      ? input.preventistaId
      : null,
    // Sin excepción no se manda: un server anterior a #1656 no conoce el parámetro.
    ...(input.excepcion ? { p_excepcion: input.excepcion } : {}),
  }), input)

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar el alta del pedido. Revisá si quedó hecho antes de reintentar.')

  const result = data as {
    success: boolean
    pedido_id?: string
    errores?: string[]
    idempotente?: boolean
    total?: number | string | null
    /** El cargo de envío que decidió el servidor; `total` ya lo incluye. */
    cargo_envio?: number | string | null
    /** #1153: 'regalo_fuera_de_promo' en el rechazo de un regalo que no es legal. */
    codigo?: string
    /** #1469: lo que la boleta absorbió del saldo a favor, y lo que fue a boletas más viejas. */
    saldo_a_favor_aplicado?: number | string | null
    saldo_a_favor_otras?: number | string | null
  }
  if (!result.success) {
    throw new RechazoDeNegocioError(result.errores?.join(', ') || 'Error al crear pedido', result.codigo)
  }
  // Un vale blanco lo precia el servidor: el total del front no es comparable
  // (no ve costos) y los orígenes de precio los escribe la RPC ('costo_interno').
  const esVB = input.tipoFactura === 'VB'

  const totalServidor = result.total != null && result.total !== '' ? Number(result.total) : null
  const cargoServidor = result.cargo_envio != null && result.cargo_envio !== '' ? Number(result.cargo_envio) : null
  const totalRpc = totalServidor != null && Number.isFinite(totalServidor) ? totalServidor : null
  const cargoRpc = cargoServidor != null && Number.isFinite(cargoServidor) ? cargoServidor : null
  const numeroPositivo = (v: number | string | null | undefined): number | null => {
    const n = v != null && v !== '' ? Number(v) : NaN
    return Number.isFinite(n) && n > 0 ? n : null
  }
  const saldoAplicado = numeroPositivo(result.saldo_a_favor_aplicado)

  if (result.idempotente) {
    // El servidor no creó nada: devolvió el pedido que ya tenía con esta clave.
    // Se lee para saber si es el nuestro, y NO se le registran los orígenes
    // hasta saberlo: escribirle metadatos al pedido de otro fue exactamente lo
    // que pasó cuando la clave de idempotencia era `op_<autoincrement>`.
    const existente = await leerPedidoExistente(result.pedido_id!, input)
    const esNuestro =
      existente?.clienteId != null &&
      existente.clienteId === String(input.clienteId) &&
      existente.total != null &&
      // `input.total` es el de productos y el servidor guarda productos + cargo:
      // se compara sin el cargo, o un pedido con envío nunca sería el propio.
      // Con la tolerancia del centavo del alta, en centavos enteros (1559-b1 guarda la suma).
      (esVB || mismoTotalDelAlta(existente.total - (existente.cargoEnvio ?? 0), input.total))

    if (esNuestro && !esVB) {
      await registrarOrigenPrecio(result.pedido_id!, input.origenes, input)
    }

    return {
      id: result.pedido_id!,
      idempotente: true,
      clienteId: existente?.clienteId ?? null,
      // Si la fila no se pudo leer, el total y el cargo que la rama idempotente
      // de la RPC devuelve del pedido existente (cargo_1_base): sin eso, el
      // reintento de un alta "pagada" registraría el pago sin el envío.
      total: existente?.total ?? totalRpc,
      cargoEnvio: existente?.cargoEnvio ?? cargoRpc,
      // #1492 (mig 473): lo que la boleta absorbió de saldo a favor. Sin esto el
      // reintento de un alta "pagada" cobraba el total entero y el servidor lo
      // rechazaba por pasarse de lo que falta.
      ...(saldoAplicado != null ? { saldoAFavorAplicado: saldoAplicado } : {}),
    }
  }

  if (!esVB) await registrarOrigenPrecio(result.pedido_id!, input.origenes, input)

  const saldoOtras = numeroPositivo(result.saldo_a_favor_otras)

  return {
    id: result.pedido_id!,
    ...(totalRpc != null ? { total: totalRpc } : {}),
    ...(cargoRpc != null ? { cargoEnvio: cargoRpc } : {}),
    ...(saldoAplicado != null ? { saldoAFavorAplicado: saldoAplicado } : {}),
    ...(saldoOtras != null ? { saldoAFavorOtras: saldoOtras } : {}),
  }
}

/**
 * Registra por qué se cobró cada precio (mig 149).
 *
 * Deliberadamente NO propaga el error: el pedido ya está creado y cobrado. Si
 * esta llamada falla, lo que se pierde es resolución en el reporte de
 * comisiones —los ítems quedan 'desconocido' y el RPC los reporta como sin
 * desglose—, no plata. Hacer fallar la creación del pedido por un metadato
 * sería el peor intercambio posible.
 */
async function registrarOrigenPrecio(
  pedidoId: string,
  origenes: OrigenPrecioItem[] | undefined,
  intento?: Intento,
): Promise<void> {
  if (!pedidoId || !origenes || origenes.length === 0) return
  try {
    const { error } = await delIntento(supabase.rpc('registrar_origen_precio_items', {
      p_pedido_id: pedidoId,
      p_origenes: origenes,
    }), intento)
    if (error) throw error
  } catch (e) {
    console.warn('No se pudo registrar el origen del precio de los items:', e)
  }
}

async function actualizarEstado(input: ActualizarEstadoInput): Promise<PedidoDB> {
  // Al marcar 'entregado' hay que estampar fecha_entrega (mediodia AR, igual que
  // las RPC masivas marcar_entregas_masivo / marcar_entrega_y_pago_masivo) para
  // que las rendiciones clasifiquen el cobro como "Entrega del dia". Sin esto el
  // pedido queda entregado con fecha_entrega NULL y el cobro cae en "Ctas Ctes"
  // (bug sistemico: ~38% de las entregas quedaron sin fecha desde abr-2026).
  // Al pasar a cualquier otro estado (desmarcar/reasignar) se limpia.
  //
  // `input.fechaEntrega` manda cuando el caller sabe a qué día pertenece la
  // entrega (la fecha del recorrido). Sin eso se cae en hoy, que es lo que hacía
  // siempre: marcar el martes las entregas del lunes las contabilizaba el martes.
  const fechaDeEntrega = input.fechaEntrega || fechaLocalISO()
  // Sin `updated_at`: la versión del pedido la pone el server (pedidos_proteger_columnas,
  // 1595-b6). La hora del teléfono no es una versión.
  const updateData: Record<string, unknown> = {
    estado: input.nuevoEstado,
    fecha_entrega: input.nuevoEstado === 'entregado' ? `${fechaDeEntrega}T12:00:00-03:00` : null,
  }
  if (input.nuevoEstado === 'entregado') {
    if (input.retiroDeposito) updateData.retiro_deposito = true
    else if (input.transportistaId) updateData.transportista_id = input.transportistaId
  }

  const { data, error } = await supabase
    .from('pedidos')
    .update(updateData)
    .eq('id', input.pedidoId)
    .select()
    .single()

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar el cambio del pedido. Revisá si quedó hecho antes de reintentar.')
  return data as PedidoDB
}

async function asignarTransportista(pedidoId: string, transportistaId: string | null): Promise<PedidoDB> {
  const updateData: Record<string, unknown> = {
    transportista_id: transportistaId,
    estado: transportistaId ? 'asignado' : 'pendiente'
  }

  const { data, error } = await supabase
    .from('pedidos')
    .update(updateData)
    .eq('id', pedidoId)
    .select()
    .single()

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar el cambio del pedido. Revisá si quedó hecho antes de reintentar.')
  return data as PedidoDB
}

// Hooks

/**
 * Hook para obtener un pedido por ID
 */
export function usePedidoQuery(id: string) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: pedidosKeys.detail(currentSucursalId, id),
    queryFn: () => fetchPedidoById(id),
    enabled: !!id,
  })
}

/**
 * Hook para obtener pedidos de un transportista
 */
export function usePedidosByTransportistaQuery(transportistaId: string) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: pedidosKeys.byTransportista(currentSucursalId, transportistaId),
    queryFn: () => fetchPedidosByTransportista(transportistaId),
    enabled: !!transportistaId,
    staleTime: 1 * 60 * 1000, // 1 minuto
  })
}

/**
 * Hook para obtener pedidos de un cliente
 */
export function usePedidosByClienteQuery(clienteId: string) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: pedidosKeys.byCliente(currentSucursalId, clienteId),
    queryFn: () => fetchPedidosByCliente(clienteId),
    enabled: !!clienteId,
    staleTime: 2 * 60 * 1000,
  })
}

/**
 * Hook para obtener pedidos paginados con filtros server-side
 */
export function usePedidosPaginatedQuery(
  page: number,
  pageSize: number,
  filters?: Partial<FiltrosPedidosState>,
  search?: string,
  enabled = true
) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: pedidosKeys.paginated(currentSucursalId, page, pageSize, { ...filters, busqueda: search } as Partial<FiltrosPedidosState>),
    queryFn: () => fetchPedidosPaginated(page, pageSize, filters, search),
    staleTime: 2 * 60 * 1000,
    // Cambiar de página o de filtro conserva lo que había mientras carga lo nuevo (sin
    // parpadeo); cambiar de SUCURSAL no (1600-b3): la clave empieza `['pedidos', sucursalId,
    // ...]`, y con `keepPreviousData` a secas se veían unos segundos los pedidos de la
    // sucursal anterior, con sus botones habilitados, hasta que llegaba la lista nueva.
    // Tampoco al abrir un pedido puntual ni al volver de él: es otra pantalla, no otra página.
    placeholderData: (previousData, previousQuery) =>
      previousQuery?.queryKey[1] === currentSucursalId
        && (previousQuery.queryKey[5] as Partial<FiltrosPedidosState> | undefined)?.pedidoId === filters?.pedidoId
        ? previousData : undefined,
    enabled,
  })
}

/**
 * Hook para obtener todos los pedidos asignados (sin paginación).
 * Se habilita solo cuando enabled=true (modal de gestión de rutas abierto).
 */
export function usePedidosAsignadosQuery(enabled = false) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: pedidosKeys.asignados(currentSucursalId),
    queryFn: () => fetchPedidosAsignados(currentSucursalId),
    enabled: enabled && !!currentSucursalId,
    staleTime: 30 * 1000, // 30 segundos
  })
}

/**
 * Invalida todas las queries de pedidos de la sucursal activa.
 *
 * Existe para que quien solo necesita "refrescar pedidos" no tenga que montar
 * un hook que ademas trae datos. Es lo que reemplazo al `refetch` de
 * `usePedidos()` en el arranque de la app, que hacia un fetch completo del
 * historico para tirarlo a la basura.
 */
export function useInvalidatePedidos() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return () => {
    queryClient.invalidateQueries({ queryKey: pedidosKeys.all(currentSucursalId) })
  }
}

/**
 * Hook para crear un pedido
 */
export function useCrearPedidoMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: crearPedido,
    // `crear_pedido_idempotente` es idempotente por `p_offline_id` (mig 071):
    // un reintento no duplica el pedido. Pero sólo vale la pena reintentar un
    // blip de red — un error de negocio (stock insuficiente, etc.) va a fallar
    // igual la segunda vez, y retrasarlo 1-2s no ayuda a nadie.
    retry: (failureCount, error) => failureCount < 2 && isTransientNetworkError(error),
    retryDelay: (attemptIndex) => Math.min(1000 * Math.pow(2, attemptIndex), 10000),
    onSuccess: () => {
      // Invalidar todas las queries de pedidos (list + paginated)
      queryClient.invalidateQueries({ queryKey: pedidosKeys.all(currentSucursalId) })
      // Invalidar productos (por cambio de stock)
      queryClient.invalidateQueries({ queryKey: productosKeys.lists(currentSucursalId) })
      // El pedido nuevo mueve `saldo_cuenta` del cliente (#1265). El replay de
      // la cola offline pasa por acá también (App.tsx), así que lo cubre.
      queryClient.invalidateQueries({ queryKey: clientesKeys.all(currentSucursalId) })
      // El regalo del pedido nuevo gasta cupo de su promo (#1283): sin esto el
      // siguiente pedido ofrecía un regalo agotado hasta que vencía el staleTime
      // (30 s) y el servidor lo rechazaba recién al guardar.
      queryClient.invalidateQueries({ queryKey: [...promocionesKeys.all(currentSucursalId), 'cupos'] })
    },
  })
}

/**
 * Hook para cambiar el tipo de factura (FC ↔ ZZ) de un pedido (mig 118).
 * El total NO cambia: solo se redistribuye neto/IVA/II. Admin siempre;
 * encargado solo antes de la entrega (lo valida el RPC).
 */
export function useCambiarTipoFacturaMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: async ({ pedidoId, tipo }: { pedidoId: string; tipo: TipoComprobanteVenta }) => {
      const { data: { user } } = await supabase.auth.getUser()
      const { data, error } = await supabase.rpc('cambiar_tipo_factura_pedido', {
        p_pedido_id: pedidoId,
        p_tipo: tipo,
        p_usuario_id: user?.id ?? null,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar el cambio del tipo de factura. Revisá si quedó hecho antes de reintentar.')
      const result = data as { success: boolean; error?: string }
      if (!result.success) throw new Error(result.error || 'No se pudo cambiar el tipo de factura')
      return result
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: pedidosKeys.all(currentSucursalId) })
      // FRT-2: el cambio de comprobante puede mover la deuda del cliente (el VB
      // es saldado por naturaleza); el saldo cacheado quedaba viejo 5 minutos.
      queryClient.invalidateQueries({ queryKey: clientesKeys.all(currentSucursalId) })
    },
  })
}

/**
 * Hook para cambiar estado de un pedido
 */
export function useCambiarEstadoMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: actualizarEstado,
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: pedidosKeys.all(currentSucursalId) })
      // La ruta del día del transportista lee pedido.estado vía el recorrido;
      // al marcar entregado hay que refrescarla para que avance la parada.
      queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] })
      queryClient.invalidateQueries({ queryKey: ['recorridos-hoja-ruta'] })
    },
  })
}

/**
 * Hook para asignar transportista
 */
export function useAsignarTransportistaMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: ({ pedidoId, transportistaId }: { pedidoId: string; transportistaId: string | null }) =>
      asignarTransportista(pedidoId, transportistaId),
    onSuccess: (_, { transportistaId }) => {
      queryClient.invalidateQueries({ queryKey: pedidosKeys.all(currentSucursalId) })
      if (transportistaId) {
        queryClient.invalidateQueries({ queryKey: pedidosKeys.byTransportista(currentSucursalId, transportistaId) })
      }
    },
  })
}

/**
 * Quita un pedido de las rutas (recorridos) en curso a las que pertenece.
 * Se usa al "Volver a pendiente" un pedido ya asignado para que no quede como
 * parada fantasma en la ruta activa. Va por RPC SECURITY DEFINER (mig 093)
 * porque recorrido_pedidos no tiene policy de DELETE para el cliente.
 */
async function quitarPedidoDeRecorridos(pedidoId: string): Promise<void> {
  const { data, error } = await supabase.rpc('quitar_pedido_de_recorridos_activos', {
    p_pedido_id: Number(pedidoId),
  })
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que el pedido salió de la ruta. Revisá si quedó hecho antes de reintentar.')
  if (data && typeof data === 'object' && 'success' in data && !(data as { success: boolean }).success) {
    throw new Error((data as { error?: string }).error || 'No se pudo quitar el pedido de la ruta')
  }
}

export function useQuitarPedidoDeRecorridosMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: ({ pedidoId }: { pedidoId: string }) => quitarPedidoDeRecorridos(pedidoId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: pedidosKeys.all(currentSucursalId) })
      // La ruta activa perdió una parada: refrescar recorridos.
      queryClient.invalidateQueries({ queryKey: ['recorrido-existente'] })
    },
  })
}

/**
 * "Volver a pendiente" en una sola RPC atómica (#1313): suelta el chofer, deja
 * el pedido en 'pendiente' y lo saca de las rutas en curso. Antes eran tres
 * llamadas sueltas (chofer por REST, estado por REST y la RPC de arriba) y un
 * corte de red a mitad dejaba el pedido a medio volver.
 */
async function volverPedidoAPendiente(pedidoId: string): Promise<void> {
  const { error } = await supabase.rpc('volver_pedido_a_pendiente', {
    p_pedido_id: Number(pedidoId),
  })
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que el pedido volvió a pendiente. Revisá si quedó hecho antes de reintentar.')
}

export function useVolverPedidoAPendienteMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: ({ pedidoId }: { pedidoId: string }) => volverPedidoAPendiente(pedidoId),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: pedidosKeys.all(currentSucursalId) })
      // La ruta perdió una parada y el chofer un pedido.
      queryClient.invalidateQueries({ queryKey: ['recorrido-existente'] })
      queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] })
      queryClient.invalidateQueries({ queryKey: ['recorridos-hoja-ruta'] })
    },
  })
}

// =========================================================================
// Entregas Masivas
// =========================================================================

export async function fetchPedidosNoEntregados(sucursalId: number | null): Promise<PedidoDB[]> {
  const construirQuery = () => {
    let query = supabase
      .from('pedidos')
      .select('*, cliente:clientes(id, nombre_fantasia, direccion)')
      .not('estado', 'in', '("entregado","cancelado")')

    if (sucursalId != null) {
      query = query.eq('sucursal_id', sucursalId)
    }

    return query.order('created_at', { ascending: false }).order('id', { ascending: false })
  }

  // #1318: la comanda de un canje (canal 'cambio') se entrega desde el pedido,
  // que aplica el cambio antes de cerrarla; la RPC masiva la saltea.
  const data = (await traerTodo<Record<string, unknown>>(construirQuery, { etiqueta: 'los pedidos no entregados' }))
    .filter(pedido => pedido.canal !== 'cambio')

  // Enrich with transportista names
  const transportistaIds = new Set<string>()
  for (const pedido of data) {
    if (pedido.transportista_id) transportistaIds.add(pedido.transportista_id as string)
  }

  let perfilesMap: Record<string, PerfilDB> = {}
  if (transportistaIds.size > 0) {
    const { data: perfiles, error: errorPerfiles } = await supabase
      .from('perfiles')
      .select('id, nombre')
      .in('id', Array.from(transportistaIds))
    // 1598-b7: sin perfiles el chofer salía en blanco, sin aviso.
    if (errorPerfiles) throw errorDeSupabase(errorPerfiles, 'Sin conexión: no se pudo cargar quién reparte cada pedido. Revisá la señal e intentá de nuevo.')

    if (perfiles) {
      perfilesMap = Object.fromEntries(
        (perfiles as PerfilDB[]).map(p => [p.id, p])
      )
    }
  }

  return data.map(pedido => ({
    ...pedido,
    transportista: pedido.transportista_id ? perfilesMap[pedido.transportista_id as string] : null,
  })) as PedidoDB[]
}

/**
 * Hook para obtener todos los pedidos no entregados/cancelados (sin paginacion)
 * Se habilita solo cuando enabled=true (modal abierto)
 */
export function usePedidosNoEntregadosQuery(enabled = false) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: pedidosKeys.noEntregados(currentSucursalId),
    queryFn: () => fetchPedidosNoEntregados(currentSucursalId),
    enabled: enabled && !!currentSucursalId,
    staleTime: 30 * 1000, // 30 segundos
  })
}

// Universo del modal "Entrega y Pago Masivos": pedidos que todavia requieren
// alguna accion, es decir NO cancelados y NO (entregado Y pagado). A diferencia
// de fetchPedidosNoEntregados, este SI incluye los ya entregados que siguen con
// saldo (p.ej. una "entrega con salvedad" que quedo impaga): en ese caso solo se
// cobran, sin re-entregar. Preserva los prepagos-no-entregados (siguen necesitando
// la entrega).
export async function fetchPedidosParaEntregaYPago(sucursalId: number | null): Promise<PedidoDB[]> {
  const construirQuery = () => {
    let query = supabase
      .from('pedidos')
      .select('*, cliente:clientes(id, nombre_fantasia, direccion)')
      // marcar_entrega_y_pago_masivo_impl rechaza un pedido cancelado.
      .neq('estado', 'cancelado')
      .or('estado.neq.entregado,estado_pago.neq.pagado')

    if (sucursalId != null) {
      query = query.eq('sucursal_id', sucursalId)
    }

    return query.order('created_at', { ascending: false }).order('id', { ascending: false })
  }

  // #1318: la comanda de un canje (canal 'cambio') se entrega desde el pedido,
  // que aplica el cambio antes de cerrarla; la RPC masiva la saltea.
  const data = (await traerTodo<Record<string, unknown>>(construirQuery, { etiqueta: 'los pedidos para entrega y pago' }))
    .filter(pedido => pedido.canal !== 'cambio')

  // El nombre del chofer lo pone la ventana con su lista (04-2): no se lo pide a `perfiles` (H2 de la revisión de
  // C7: un fallo de esa consulta no tiene por qué tirar la lista de lo que hay que cobrar o entregar).
  return data as unknown as PedidoDB[]
}

/**
 * Hook para el universo del modal "Entrega y Pago Masivos" (sin paginacion).
 * Incluye no-entregados y entregados-impagos; excluye cancelados y entregado+pagado.
 * Se habilita solo cuando enabled=true (modal abierto).
 */
export function usePedidosParaEntregaYPagoQuery(enabled = false) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: pedidosKeys.paraEntregaYPago(currentSucursalId),
    queryFn: () => fetchPedidosParaEntregaYPago(currentSucursalId),
    enabled: enabled && !!currentSucursalId,
    staleTime: 30 * 1000, // 30 segundos
  })
}

async function entregarPedidosMasivo(
  pedidoIds: string[],
  transportistaId: string,
  fecha?: string | null
): Promise<number> {
  // Usa la RPC marcar_entregas_masivo que acepta fecha opcional y ancla al
  // mediodia AR para evitar corrimientos de timezone.
  const rpcArgs: Record<string, unknown> = {
    p_pedido_ids: pedidoIds.map(id => Number(id)),
    p_transportista_id: transportistaId
  }
  if (fecha) rpcArgs.p_fecha = fecha

  const { data, error } = await supabase.rpc('marcar_entregas_masivo', rpcArgs)
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar la entrega de los pedidos. Revisá si quedó hecho antes de reintentar.')

  // El historial NO se escribe desde acá. Había un insert manual a
  // `pedido_historial` cerrado con `.then(() => {})`, y ese insert nunca
  // funcionó: mandaba `accion`, `descripcion` y `fecha`, tres columnas que la
  // tabla no tiene, y omitía `campo_modificado` y `sucursal_id`, que son NOT
  // NULL. Fallaba el 100% de las veces y el `.then` vacío se comía el error.
  //
  // No hace falta reemplazarlo: el trigger `registrar_cambio_pedido` ya
  // registra el cambio de `estado` con su `usuario_id` (auth.uid()), y es de
  // ahí que salen las 9.757 filas reales de historial de estado.

  // #1318: la RPC saltea lo ya entregado, lo dado de baja, los VB y los canjes,
  // y devuelve cuántos entregó de verdad. Contar los ids mandados decía
  // "entregados" de más.
  return Number(data ?? 0)
}

/**
 * Hook para marcar multiples pedidos como entregados (con fecha opcional)
 */
export function useEntregasMasivasMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: ({ pedidoIds, transportistaId, fecha }: {
      pedidoIds: string[];
      transportistaId: string;
      fecha?: string | null
    }) => entregarPedidosMasivo(pedidoIds, transportistaId, fecha),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: pedidosKeys.all(currentSucursalId) })
      // Entregar cierra paradas de la ruta del chofer y puede cerrar el recorrido: sin
      // esto la pantalla del chofer, Recorridos y el modal de armar ruta seguían con la
      // foto de antes (#1549).
      queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] })
      queryClient.invalidateQueries({ queryKey: ['recorridos-hoja-ruta'] })
      queryClient.invalidateQueries({ queryKey: ['rutas-en-curso'] })
    },
  })
}

// =========================================================================
// Cancelar Pedido
// =========================================================================

async function cancelarPedido(
  pedidoId: string,
  motivo: string,
  usuarioId?: string,
  tipo?: string,
): Promise<void> {
  // El motivo tipificado (mig 143) viaja dentro del RPC desde la mig 175.
  // Antes se guardaba con un UPDATE aparte, despues de cancelar: iba por
  // PostgREST sobre un pedido que ya estaba cancelado y su unico manejo de
  // error era un console.error, asi que cuando fallaba el pedido quedaba sin
  // motivo y nadie se enteraba.
  const { data, error } = await supabase.rpc('cancelar_pedido_con_stock', {
    p_pedido_id: pedidoId,
    p_motivo: motivo,
    p_usuario_id: usuarioId || null,
    p_tipo: tipo || null,
  })

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar la cancelación del pedido. Revisá si quedó hecho antes de reintentar.')

  const result = data as { success: boolean; error?: string }
  if (!result.success) {
    throw new Error(result.error || 'Error al cancelar pedido')
  }
}

/**
 * Hook para cancelar un pedido con motivo. Restaura el stock, salvo con
 * `tipo = 'falta_stock'` (mig 269): ahi la mercaderia se merma.
 */
export function useCancelarPedidoMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: ({ pedidoId, motivo, usuarioId, tipo }: { pedidoId: string; motivo: string; usuarioId?: string; tipo?: string }) =>
      cancelarPedido(pedidoId, motivo, usuarioId, tipo),
    onSuccess: (_data, { tipo }) => {
      queryClient.invalidateQueries({ queryKey: pedidosKeys.all(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: productosKeys.all(currentSucursalId) })
      // Cancelar libera el cupo de las promos del pedido (1543-b4).
      void invalidarCuposPromo(queryClient)
      // STK-15: cancelar devuelve las unidades a sus lotes (trigger de stock);
      // Vencimientos y la ficha seguían con los contadores de antes. Literal,
      // como `['mermas']` abajo: no se importa `useLotesQuery` a este módulo.
      queryClient.invalidateQueries({ queryKey: ['lotes', currentSucursalId] })
      // FRT-2: cancelar saca la boleta de la deuda y deja lo cobrado como saldo a
      // favor; el saldo cacheado del cliente quedaba viejo hasta 5 minutos.
      queryClient.invalidateQueries({ queryKey: clientesKeys.all(currentSucursalId) })
      invalidarNotasCreditoYMora(queryClient) // 1544-b1: la cancelación aplica el crédito que deja y baja la deuda
      // #827 (mig 269): cancelar por falta de stock deja una merma por producto.
      if (tipo === 'falta_stock') {
        queryClient.invalidateQueries({ queryKey: ['mermas'] })
        // La pestaña Mermas de /reportes lee de otra familia: es
        // `mermasReporteKeys.all`, escrito literal a proposito. Importarlo de
        // useMermasReporteQuery arrastra `lib/supabase` a este modulo, que sin
        // `.env` revienta en "supabaseUrl is required" en todo test que importe
        // usePedidosQuery mockeando solo `../supabase/base`.
        queryClient.invalidateQueries({ queryKey: ['reporte-mermas'] })
      }
      // La pantalla del chofer NO lee de ['pedidos'], lee de ['recorrido-activo']
      // (useRecorridoActivoQuery), y las familias de recorridos son
      // independientes. Sin esto, cancelar un pedido ya ruteado le dejaba la
      // parada en el mapa: manejaba hasta la puerta de un cliente sin pedido.
      // Mismo conjunto que invalidan la edición (invalidarTrasEdicion) y aplicarOrden.
      queryClient.invalidateQueries({ queryKey: ['recorridos-hoja-ruta'] })
      queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] })
      queryClient.invalidateQueries({ queryKey: ['recorrido-existente'] })
    },
  })
}

// =========================================================================
// Revertir la cancelación (mig 559_revertir_cancelacion)
// =========================================================================

async function revertirCancelacionPedido(
  pedidoId: string,
  usuarioId?: string,
): Promise<ResultadoRevertirCancelacion> {
  const { data, error } = await supabase.rpc('revertir_cancelacion_pedido', {
    p_pedido_id: pedidoId,
    p_usuario_id: usuarioId || null,
  })

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar si se revirtió la cancelación. Revisá el pedido antes de reintentar.')

  const result = data as ResultadoRevertirCancelacion | { success: false; error?: string }
  if (!result.success) {
    throw new Error(result.error || 'No se pudo revertir la cancelación')
  }
  return result
}

/**
 * Hook para que el admin revierta la cancelación de un pedido: vuelve a
 * pendiente, vuelve a descontar el stock, anula las mermas de la falta de stock,
 * puede sacar un regalo sin cupo y le devuelve los cobros que siguen sueltos.
 * Invalida lo mismo que cancelar.
 */
export function useRevertirCancelacionMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: ({ pedidoId, usuarioId }: { pedidoId: string; usuarioId?: string }) =>
      revertirCancelacionPedido(pedidoId, usuarioId),
    onSuccess: (resultado) => {
      queryClient.invalidateQueries({ queryKey: pedidosKeys.all(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: productosKeys.all(currentSucursalId) })
      // El regalo vuelve a ocupar su cupo (o se saca si no lo hay).
      void invalidarCuposPromo(queryClient)
      // La bajada vuelve a consumir de los lotes (trigger de stock).
      queryClient.invalidateQueries({ queryKey: ['lotes', currentSucursalId] })
      // La boleta vuelve a la deuda y lo suelto vuelve a ella.
      queryClient.invalidateQueries({ queryKey: clientesKeys.all(currentSucursalId) })
      invalidarNotasCreditoYMora(queryClient)
      if (Number(resultado.mermas_anuladas ?? 0) > 0) {
        // Literales, como en la cancelación: ver el comentario de useCancelarPedidoMutation.
        queryClient.invalidateQueries({ queryKey: ['mermas'] })
        queryClient.invalidateQueries({ queryKey: ['reporte-mermas'] })
      }
    },
  })
}

// =========================================================================
// Cambiar cliente del pedido (cancela el viejo + crea uno nuevo)
// =========================================================================

/**
 * Cambia el cliente de un pedido cargado al cliente equivocado. La RPC cancela
 * el pedido actual y crea uno nuevo idéntico para el cliente correcto, con los
 * precios ya recalculados en el front y transfiriendo los pagos. Atómico.
 */
async function cambiarClientePedido(input: CambiarClienteInput): Promise<{ nuevoPedidoId: string }> {
  const itemsParaRPC = input.items.map(item => ({
    producto_id: item.productoId || item.producto_id,
    cantidad: item.cantidad,
    precio_unitario: item.precioUnitario ?? item.precio_unitario ?? 0,
    ...(item.esBonificacion ? { es_bonificacion: true } : {}),
    ...(item.promocionId ? { promocion_id: item.promocionId } : {}),
    ...(item.neto_unitario != null ? { neto_unitario: item.neto_unitario } : {}),
    ...(item.iva_unitario != null ? { iva_unitario: item.iva_unitario } : {}),
    ...(item.impuestos_internos_unitario != null ? { impuestos_internos_unitario: item.impuestos_internos_unitario } : {}),
    ...(item.porcentaje_iva != null ? { porcentaje_iva: item.porcentaje_iva } : {}),
    // #1191: la línea de un combo (el server valida su estructura).
    ...camposComboRPC(item),
  }))

  const { data, error } = await supabase.rpc('cambiar_cliente_pedido', {
    p_pedido_id: input.pedidoId,
    p_nuevo_cliente_id: input.nuevoClienteId,
    p_usuario_id: input.usuarioId,
    p_items: itemsParaRPC,
    p_total: input.total,
    p_total_neto: input.totalNeto ?? input.total,
    p_total_iva: input.totalIva ?? 0,
    ...(input.motivo ? { p_motivo: input.motivo } : {}),
    ...(input.destinoPagos ? { p_destino_pagos: input.destinoPagos } : {}),
  })

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar el cambio de cliente del pedido. Revisá si quedó hecho antes de reintentar.')

  const result = data as { success: boolean; nuevo_pedido_id?: string; error?: string; errores?: string[] }
  if (!result.success) {
    throw new Error(result.error || result.errores?.join(', ') || 'Error al cambiar el cliente del pedido')
  }

  return { nuevoPedidoId: String(result.nuevo_pedido_id) }
}

/**
 * Hook para cambiar el cliente de un pedido. Invalida pedidos, productos (stock),
 * recorridos (pudo salir de una ruta) y clientes (saldo de ambos clientes).
 */
export function useCambiarClientePedidoMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: cambiarClientePedido,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: pedidosKeys.all(currentSucursalId) })
      // Cancela el pedido viejo y crea el nuevo: libera y consume cupo (1543-b4).
      void invalidarCuposPromo(queryClient)
      queryClient.invalidateQueries({ queryKey: productosKeys.all(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: clientesKeys.all(currentSucursalId) })
      invalidarNotasCreditoYMora(queryClient) // 1544-b1: la deuda y el crédito de los dos clientes cambian
      queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] })
      queryClient.invalidateQueries({ queryKey: ['recorrido-existente'] })
      queryClient.invalidateQueries({ queryKey: ['recorridos-hoja-ruta'] })
    },
  })
}

// =========================================================================
// Pagos Masivos
// =========================================================================

export async function fetchPedidosNoPagados(sucursalId: number | null): Promise<PedidoDB[]> {
  const construirQuery = () => {
    let query = supabase
      .from('pedidos')
      .select('*, cliente:clientes(id, nombre_fantasia, direccion)')
      .neq('estado_pago', 'pagado')
      // marcar_pagos_masivo_impl rechaza un pedido cancelado.
      .neq('estado', 'cancelado')

    if (sucursalId != null) {
      query = query.eq('sucursal_id', sucursalId)
    }

    return query.order('created_at', { ascending: false }).order('id', { ascending: false })
  }

  const data = await traerTodo<Record<string, unknown>>(construirQuery, { etiqueta: 'los pedidos no pagados' })

  // Esta pantalla no muestra el chofer de cada pedido: no se lo pide a `perfiles` (H2 de la revisión de
  // C7: un fallo de esa consulta no tiene por qué tirar la lista de lo que hay que cobrar o entregar).
  return data as unknown as PedidoDB[]
}

/**
 * Hook para obtener todos los pedidos no pagados (sin paginacion)
 * Se habilita solo cuando enabled=true (modal abierto)
 */
export function usePedidosNoPagadosQuery(enabled = false) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: pedidosKeys.noPagados(currentSucursalId),
    queryFn: () => fetchPedidosNoPagados(currentSucursalId),
    enabled: enabled && !!currentSucursalId,
    staleTime: 30 * 1000,
  })
}

async function marcarPagosMasivo(
  pedidoIds: string[],
  formaPago: string,
  fecha?: string | null,
  clientRequestId?: string,
  cobradoPor?: string | null
): Promise<number> {
  const rpcArgs: Record<string, unknown> = {
    p_pedido_ids: pedidoIds.map(id => Number(id)),
    p_forma_pago: formaPago,
    // T4 (#1710): de qué caja es el cobro, sólo si lo eligió el admin.
    ...argQuienCobro(cobradoPor),
  }
  if (fecha) rpcArgs.p_fecha = fecha
  // Idempotencia (mig 167): un reintento con el mismo UUID devuelve el
  // resultado de la primera llamada sin volver a cobrar.
  rpcArgs.p_client_request_id = clientRequestId ?? nuevoRequestId()

  const { data, error } = await supabase.rpc('marcar_pagos_masivo', rpcArgs)
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar el cobro de los pedidos. Revisá si quedó hecho antes de reintentar.')
  // 1559-b12 (#1559): cuántas boletas cobró (las cobradas, de baja o VB se saltean).
  return Number(data ?? 0)
}

/**
 * Hook para marcar multiples pedidos como pagados (con fecha opcional)
 */
export function usePagosMasivosMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: (variables: {
      pedidoIds: string[];
      formaPago: string;
      fecha?: string | null;
      clientRequestId?: string;
      cobradoPor?: string | null
    }) => {
      // Mismo UUID en todo reintento automático: react-query re-ejecuta este
      // `mutationFn` con el MISMO objeto `variables` (no uno nuevo por
      // intento), así que fijarlo acá si falta -en vez de dejar que
      // `marcarPagosMasivo` genere uno nuevo cada vez con `??`- es lo que hace
      // que el reintento dedupee en vez de cobrar dos veces.
      variables.clientRequestId ??= nuevoRequestId()
      return marcarPagosMasivo(variables.pedidoIds, variables.formaPago, variables.fecha, variables.clientRequestId,
        variables.cobradoPor)
    },
    // `marcar_pagos_masivo` es idempotente por `p_client_request_id` (mig 167),
    // pero sólo vale la pena reintentar un blip de red.
    retry: (failureCount, error) => failureCount < 2 && isTransientNetworkError(error),
    retryDelay: (attemptIndex) => Math.min(1000 * Math.pow(2, attemptIndex), 10000),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: pedidosKeys.all(currentSucursalId) })
      // FRT-2: el cobro masivo baja el saldo de cada cliente cobrado.
      queryClient.invalidateQueries({ queryKey: clientesKeys.all(currentSucursalId) })
      invalidarMora(queryClient) // 1544-b1: y saca a esos clientes de la lista de mora
    },
  })
}

// =========================================================================
// Entrega y Pago Masivos (combinado: entregar + cobrar en un solo paso)
// =========================================================================

async function marcarEntregaYPagoMasivo(
  pedidoIds: string[],
  transportistaId: string,
  formaPago: string,
  fecha?: string | null,
  clientRequestId?: string
): Promise<number> {
  // RPC combinada: entrega (asigna transportista + fecha) y registra el pago
  // por el saldo pendiente de cada pedido, en una transacción atómica.
  const rpcArgs: Record<string, unknown> = {
    p_pedido_ids: pedidoIds.map(id => Number(id)),
    p_transportista_id: transportistaId,
    p_forma_pago: formaPago,
  }
  if (fecha) rpcArgs.p_fecha = fecha
  rpcArgs.p_client_request_id = clientRequestId ?? nuevoRequestId()

  const { data, error } = await supabase.rpc('marcar_entrega_y_pago_masivo', rpcArgs)
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar la entrega y el cobro de los pedidos. Revisá si quedó hecho antes de reintentar.')

  // El historial NO se escribe desde acá — misma historia que en
  // `entregarPedidosMasivo` (ver el comentario allá arriba): había un insert
  // "best-effort" a `pedido_historial` cerrado con `.then(() => {})` que mandaba
  // `accion`, `descripcion` y `fecha` —tres columnas que la tabla no tiene— y
  // omitía `campo_modificado` y `sucursal_id`, que son NOT NULL. Fallaba el 100%
  // de las veces y el `.then` vacío se comía el error.
  //
  // Ya no se puede reescribir: desde la mig 233 la policy de INSERT exige
  // `pg_trigger_depth() > 0`, o sea que esta tabla la escriben SOLO los triggers
  // de auditoría de `pedidos` (`registrar_cambio_pedido`), que es de donde salen
  // las filas reales. No hace falta reemplazarlo por nada.

  // #1318: cuántos entregó de verdad (ver entregarPedidosMasivo).
  return Number(data ?? 0)
}

export interface ResultadoEntregaYPagoMasivo {
  /**
   * Cuántos pedidos entregó de verdad la RPC marcar_entrega_y_pago_masivo: saltea
   * lo que ya estaba entregado, lo dado de baja, los VB y los canjes (#1318).
   */
  entregados: number;
  /** Cuántos pedidos se cobraron con éxito (RPC marcar_pagos_masivo). */
  cobrados: number;
  /**
   * Presente sólo si un paso falló. `paso` dice cuál RPC fue, para que el
   * caller sepa qué SÍ entró y qué no — nunca "no se sabe qué pasó".
   */
  error?: { paso: 'entregar' | 'cobrar'; mensaje: string };
}

/**
 * Hook para entregar + cobrar multiples pedidos en un solo paso (con fecha opcional).
 * Invalida pedidos, clientes (cambia el saldo) y recorridos (la entrega puede
 * cerrar paradas de una ruta activa).
 */
export function useEntregaYPagoMasivosMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: async ({
      idsEntregar, idsCobrar, transportistaId, formaPago, fecha,
      cobradoPor, clientRequestIdCobrar, clientRequestIdEntregar,
    }: {
      idsEntregar: string[];
      idsCobrar: string[];
      transportistaId: string;
      formaPago: string;
      fecha?: string | null;
      /** Quién cobró las `idsCobrar` (`null` = quien carga). Las que se entregan son del transportista. */
      cobradoPor?: string | null;
      /** UUIDs de idempotencia (mig 167). Son dos RPCs distintas, un UUID cada una. */
      clientRequestIdCobrar?: string;
      clientRequestIdEntregar?: string;
    }): Promise<ResultadoEntregaYPagoMasivo> => {
      // Entregar primero: es el paso que puede rechazar por el gate de
      // rendición cerrada. Si se cobrara antes, un rechazo de la entrega
      // dejaría esos cobros ya aplicados sin ninguna entrega — plata cobrada
      // que el toast de error no mencionaría.
      let entregados = 0
      let cobrados = 0
      if (idsEntregar.length) {
        try {
          entregados = await marcarEntregaYPagoMasivo(idsEntregar, transportistaId, formaPago, fecha, clientRequestIdEntregar)
        } catch (e) {
          return { entregados: 0, cobrados: 0, error: { paso: 'entregar', mensaje: (e as Error).message } }
        }
      }
      // Pedidos YA entregados (p.ej. entrega con salvedad impaga): solo se cobran,
      // sin re-entregar. marcar_pagos_masivo registra el pago real en `pagos` y no
      // toca estado / transportista_id / fecha_entrega.
      if (idsCobrar.length) {
        try {
          cobrados = await marcarPagosMasivo(idsCobrar, formaPago, fecha, clientRequestIdCobrar, cobradoPor)
        } catch (e) {
          return { entregados, cobrados: 0, error: { paso: 'cobrar', mensaje: (e as Error).message } }
        }
      }
      // 1559-b12 (#1559): lo que cobró el server, no los ids enviados.
      return { entregados, cobrados }
    },
    // Sin `retry`: el `mutationFn` nunca rechaza (atrapa el error de cada paso
    // y lo devuelve como dato — ver el comentario de la interfaz arriba), así
    // que un retry acá no tendría nada que reintentar. Los dos pasos que
    // llama SÍ son idempotentes (`p_client_request_id`, mig 167); eso importa
    // para un reintento manual del usuario, no para éste.
    onSuccess: () => {
      // Corre siempre, incluso con resultado parcial: lo que sí entró tiene
      // que reflejarse (saldo, stock, la parada cerrada en la ruta activa).
      queryClient.invalidateQueries({ queryKey: pedidosKeys.all(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: clientesKeys.all(currentSucursalId) })
      invalidarMora(queryClient) // 1544-b1: lo cobrado en el paso baja la deuda
      queryClient.invalidateQueries({ queryKey: ['recorridos-hoja-ruta'] })
      // La parada que se cierra está en la ruta del chofer (#1549).
      queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] })
      queryClient.invalidateQueries({ queryKey: ['rutas-en-curso'] })
    },
  })
}
