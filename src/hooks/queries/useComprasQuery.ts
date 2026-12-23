/**
 * TanStack Query hooks para Compras
 * Reemplaza el hook useCompras con mejor cache y gestión de estado
 */
import { useCallback } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { ErrorDeSupabase, errorDeSupabase } from '../../utils/errorDeSupabase'
import { useSucursal } from '../../contexts/SucursalContext'
import { aplanarVencimientos } from '../../utils/vencimientos'
import { fechaLocalISO } from '../../utils/formatters'
import { comprasMismaFactura, normalizarNumeroFactura, numeroFacturaChequeable } from '../../utils/facturaDuplicada'
import type { CriterioFacturaDuplicada, FilaCompraFactura } from '../../utils/facturaDuplicada'
import { elegirCostosAnteriores } from '../../utils/costoAnterior'
import { asegurarConceptosDeCargos, cargosCatalogoKeys, guardarMedidasDeFicha } from './useCargosCatalogoQuery'
import { escaneoKeys, guardarEquivalenciasDeCompra } from './useEscaneoQuery'
import { lotesKeys } from './useLotesQuery'
import type { CostoAnterior, FilaCostoAnterior, ReferenciaCostoAnterior } from '../../utils/costoAnterior'
import type { EquivalenciaARegistrar } from '../../utils/matchEscaneo'
import { alicuotaIvaCompra } from '../../utils/condicionIva'
import { compraPudoHaberEntrado, ErrorCompraYaEntro } from '../../utils/claveCompra'
import { papelParaRPC } from '../../utils/renglonUnidadCompra'
import type { PapelRPC, RazonCompra } from '../../utils/renglonUnidadCompra'
import { compraQueFijaCosto } from '../../utils/desgloseCostoCompra'
import type { FilaCompraDelProducto } from '../../utils/desgloseCostoCompra'
import type {
  BaseProrrateoCompra,
  CargoPlantillaCompra,
  CompraCargoInput,
  CompraDBExtended,
  CompraFormInputExtended,
  CondicionIva,
  PlantillaCargosProveedor,
  RegistrarCompraResult,
  WarningCostoReposicion
} from '../../types'
import { PRODUCTO_COLUMNAS } from '../../lib/productoColumnas'

// Query keys
export const comprasKeys = {
  all: (sucursalId: number | null) => ['compras', sucursalId] as const,
  lists: (sucursalId: number | null) => [...comprasKeys.all(sucursalId), 'list'] as const,
  list: (sucursalId: number | null, filters: Record<string, unknown>) => [...comprasKeys.lists(sucursalId), filters] as const,
  details: (sucursalId: number | null) => [...comprasKeys.all(sucursalId), 'detail'] as const,
  detail: (sucursalId: number | null, id: string) => [...comprasKeys.details(sucursalId), id] as const,
  byProveedor: (sucursalId: number | null, proveedorId: string) => [...comprasKeys.all(sucursalId), 'proveedor', proveedorId] as const,
  byProducto: (sucursalId: number | null, productoId: string) => [...comprasKeys.all(sucursalId), 'producto', productoId] as const,
  /** El aviso de «ya hay una compra con este número». */
  mismaFactura: (sucursalId: number | null) => [...comprasKeys.all(sucursalId), 'misma-factura'] as const,
  transferencias: (sucursalId: number | null) => [...comprasKeys.all(sucursalId), 'transferencias'] as const,
  /** Las líneas de compras anteriores de cada producto (variación de costo). */
  costosAnteriores: (sucursalId: number | null) => [...comprasKeys.all(sucursalId), 'costos-anteriores'] as const,
}

interface CompraItemRPC extends PapelRPC {
  producto_id: string
  cantidad: number
  costo_unitario: number
  subtotal: number
  bonificacion: number
  porcentaje_iva: number
  /** mig 177: el RPC normaliza lo que no reconozca a 'gravado' */
  condicion_iva: CondicionIva
  impuestos_internos: number
}

interface RPCResult {
  success: boolean
  compra_id: string
  error?: string
  /** La compra ya había entrado con esta clave: es la del primer intento. */
  replay?: boolean
  /** Con `success: false`: la compra entró, o pudo haber entrado, con esta clave. */
  ya_entro?: boolean
  /** Con `replay`: esa compra ya tiene vencimientos cargados. */
  con_lotes?: boolean
  /** Avisos blandos: la compra se guardó igual. Ver RegistrarCompraResult. */
  warning_descuadre?: string | null
  warning_ii_declarado?: string | null
  /** mig 236: la factura no es la última del producto, así que no pisó el costo de reposición. */
  warning_costo_reposicion?: WarningCostoReposicion[] | null
}

/**
 * Los cargos en el shape que espera la mig 194: snake_case y los pesos por
 * índice del array de items del mismo payload.
 *
 * La traducción de `lineaId` a índice ya vino hecha (`cargosParaRPC` del
 * reducer, en la carga y al editar): acá sólo se renombra.
 */
function serializarCargos(cargos: CompraCargoInput[]): Array<Record<string, unknown>> {
  return cargos.map(c => ({
    concepto: c.concepto,
    monto: c.monto,
    condicion_iva: c.condicionIva,
    en_factura: c.enFactura,
    prorratea_al_costo: c.prorrateaAlCosto,
    afecta_base_ii: c.afectaBaseII,
    base_prorrateo: c.baseProrrateo,
    pesos: c.pesos,
    // mig 278. Viajan dentro del elemento: la firma de las RPCs no cambia. La
    // RPC guarda NULL si el id no existe, así que nunca hacen fallar la compra.
    // bigint como número (ver cambiarProveedorCompra).
    concepto_id: c.conceptoId ? Number(c.conceptoId) : null,
    medida_id: c.baseProrrateo === 'medida' && c.medidaId ? Number(c.medidaId) : null,
    // mig 281. Sólo si el cargo trae factura de un tercero: ausente es "no", y
    // así el payload de un cargo común no cambia de forma.
    ...(c.comprobanteTercero
      ? {
          comprobante_tercero: true,
          iva_monto: c.ivaMonto ?? null,
          tercero_nombre: c.terceroNombre ?? null,
          tercero_comprobante: c.terceroComprobante ?? null,
        }
      : {}),
  }))
}

// Fetch functions
async function fetchCompras(): Promise<CompraDBExtended[]> {
  const { data, error } = await supabase
    .from('compras')
    .select(`
      *,
      proveedor:proveedores(*),
      items:compra_items(*, producto:productos(${PRODUCTO_COLUMNAS})),
      usuario:perfiles(id, nombre),
      cargos:compra_cargos(
        id, orden, concepto, monto, condicion_iva, en_factura,
        prorratea_al_costo, afecta_base_ii, base_prorrateo, concepto_id, medida_id,
        comprobante_tercero, iva_monto, tercero_nombre, tercero_comprobante,
        repartos:compra_cargo_repartos(compra_item_id, peso)
      )
    `)
    .order('created_at', { ascending: false })

  if (error) {
    if (error.message.includes('does not exist')) return []
    throw errorDeSupabase(error, 'Sin conexión: no se pudieron cargar las compras. Revisá la señal e intentá de nuevo.')
  }
  return (data || []) as CompraDBExtended[]
}

async function fetchCompraById(id: string): Promise<CompraDBExtended | null> {
  const { data, error } = await supabase
    .from('compras')
    .select(`
      *,
      proveedor:proveedores(*),
      items:compra_items(*, producto:productos(${PRODUCTO_COLUMNAS})),
      usuario:perfiles(id, nombre),
      cargos:compra_cargos(
        id, orden, concepto, monto, condicion_iva, en_factura,
        prorratea_al_costo, afecta_base_ii, base_prorrateo, concepto_id, medida_id,
        comprobante_tercero, iva_monto, tercero_nombre, tercero_comprobante,
        repartos:compra_cargo_repartos(compra_item_id, peso)
      )
    `)
    .eq('id', id)
    .single()

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar la compra. Revisá la señal e intentá de nuevo.')
  return data as CompraDBExtended
}

async function fetchComprasByProveedor(proveedorId: string): Promise<CompraDBExtended[]> {
  const { data, error } = await supabase
    .from('compras')
    .select(`
      *,
      proveedor:proveedores(*),
      items:compra_items(*, producto:productos(${PRODUCTO_COLUMNAS}))
    `)
    .eq('proveedor_id', proveedorId)
    .order('created_at', { ascending: false })

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudieron cargar las compras del proveedor. Revisá la señal e intentá de nuevo.')
  return (data || []) as CompraDBExtended[]
}

/** Las filas crudas que necesita la plantilla de cargos. */
interface FilaPlantillaCargos {
  id: string | number
  numero_factura: string | null
  fecha_compra: string | null
  items: Array<{ id: string | number; producto_id: string | number }> | null
  cargos: Array<{
    orden: number | null
    concepto: string
    condicion_iva: CondicionIva | null
    en_factura: boolean | null
    prorratea_al_costo: boolean | null
    afecta_base_ii: boolean | null
    base_prorrateo: BaseProrrateoCompra | null
    concepto_id: string | number | null
    medida_id: string | number | null
    repartos: Array<{ compra_item_id: string | number; peso: number | string | null }> | null
  }> | null
}

/**
 * Los cargos de la última compra no cancelada de un proveedor, para reusarlos
 * en la que se está cargando.
 *
 * El `!inner` del embed no es decoración: sin él "la última compra" es la última
 * a secas, y el botón se queda mudo apenas el proveedor mete una factura sin
 * flete. Lo que sirve de plantilla es la última compra que TIENE cargos.
 *
 * Los pesos se traducen de `compra_item_id` a `producto_id` acá y no en el
 * modal: el id de la línea vieja sólo se puede resolver contra los items de
 * ESTA query, y afuera no significa nada.
 *
 * Devuelve null cuando el proveedor no tiene ninguna compra con cargos. La RLS
 * de `compra_cargos` pide admin o depósito, así que para otro rol el `!inner`
 * deja la lista vacía y el botón simplemente no aparece.
 */
async function fetchCargosPlantillaProveedor(proveedorId: string): Promise<PlantillaCargosProveedor | null> {
  const { data, error } = await supabase
    .from('compras')
    .select(`
      id,
      numero_factura,
      fecha_compra,
      items:compra_items(id, producto_id),
      cargos:compra_cargos!inner(
        orden,
        concepto,
        condicion_iva,
        en_factura,
        prorratea_al_costo,
        afecta_base_ii,
        base_prorrateo,
        concepto_id,
        medida_id,
        repartos:compra_cargo_repartos(compra_item_id, peso)
      )
    `)
    .eq('proveedor_id', proveedorId)
    // En prod los estados son 'recibida' y 'cancelada'; no hay 'activa'.
    .neq('estado', 'cancelada')
    .order('fecha_compra', { ascending: false })
    .order('id', { ascending: false })
    .limit(1)

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudieron cargar los cargos de la última compra del proveedor. Revisá la señal e intentá de nuevo.')

  const compra = (data as FilaPlantillaCargos[] | null)?.[0]
  if (!compra) return null

  const productoPorItem = new Map<string, string>(
    (compra.items ?? []).map(i => [String(i.id), String(i.producto_id)])
  )

  // El orden de los cargos se ordena acá y no en la query: `orden` es una
  // columna de la tabla embebida y ordenar por ahí depende de la versión del
  // cliente. Son 6 cargos en la factura más grande.
  const cargos: CargoPlantillaCompra[] = [...(compra.cargos ?? [])]
    .sort((a, b) => (a.orden ?? 0) - (b.orden ?? 0))
    .map(c => {
      const pesosPorProducto: Record<string, number> = {}
      for (const r of c.repartos ?? []) {
        const productoId = productoPorItem.get(String(r.compra_item_id))
        if (productoId === undefined) continue
        // Dos líneas del mismo producto en la compra vieja: los pesos se suman.
        // En la compra nueva hay una sola línea por producto (AGREGAR_ITEM las
        // fusiona), así que lo que corresponde traer es el peso del producto
        // entero y no el de una de sus dos mitades.
        pesosPorProducto[productoId] = (pesosPorProducto[productoId] ?? 0) + Number(r.peso ?? 0)
      }
      return {
        concepto: c.concepto,
        condicionIva: c.condicion_iva ?? 'no_gravado',
        enFactura: c.en_factura ?? true,
        prorrateaAlCosto: c.prorratea_al_costo ?? true,
        afectaBaseII: c.afecta_base_ii ?? false,
        baseProrrateo: c.base_prorrateo ?? 'unidades',
        conceptoId: c.concepto_id == null ? null : String(c.concepto_id),
        medidaId: c.medida_id == null ? null : String(c.medida_id),
        pesosPorProducto,
      }
    })

  return {
    compraId: String(compra.id),
    numeroFactura: compra.numero_factura ?? null,
    fechaCompra: compra.fecha_compra ?? null,
    cargos,
  }
}

/** Una compra que ya tiene el mismo número de factura y proveedor. */
export interface CompraMismaFactura {
  id: string
  numeroFactura: string | null
  fechaCompra: string | null
  total: number
}

/**
 * Las compras no canceladas de la sucursal con la misma factura que la que se
 * está cargando (ver utils/facturaDuplicada).
 *
 * La comparación fina es en el cliente —el número se escribe de mil formas y
 * PostgREST no puede normalizarlo—, así que la query sólo achica: mismo
 * proveedor si hay id, y un `ilike` por el número sin ceros, que está adentro
 * de cualquier forma de escribirlo ("467758" en "A0005-00467758").
 *
 * La sucursal la filtra la RLS (`current_sucursal_id()`) y además el `eq`: una
 * factura partida entre dos sucursales es legal y no se avisa. Un rol que no
 * puede leer compras recibe una lista vacía y el aviso no aparece, que es lo
 * correcto: es una ayuda, no un control.
 */
async function fetchComprasMismaFactura(
  sucursalId: number | null,
  criterio: CriterioFacturaDuplicada,
): Promise<CompraMismaFactura[]> {
  const numero = normalizarNumeroFactura(criterio.numeroFactura)
  if (!numeroFacturaChequeable(numero)) return []

  let query = supabase
    .from('compras')
    .select('id, numero_factura, fecha_compra, total, estado, proveedor_id, proveedor_nombre, proveedor:proveedores(nombre)')
    .neq('estado', 'cancelada')
    .ilike('numero_factura', `%${numero.numero}%`)
  if (sucursalId !== null) query = query.eq('sucursal_id', sucursalId)
  if (criterio.proveedorId) query = query.eq('proveedor_id', criterio.proveedorId)

  const { data, error } = await query
    .order('fecha_compra', { ascending: false })
    .order('id', { ascending: false })
    .limit(50)

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo verificar si la factura ya está cargada. Revisá la señal e intentá de nuevo.')

  return comprasMismaFactura((data ?? []) as unknown as FilaCompraFactura[], criterio).map(f => ({
    id: String(f.id),
    numeroFactura: f.numero_factura,
    fechaCompra: f.fecha_compra,
    total: Number(f.total ?? 0),
  }))
}

/** Líneas que se piden por producto: sobra para saltear las dos o tres que se excluyen. */
const POR_PRODUCTO_COSTO_ANTERIOR = 25
/** Tope de consultas por producto en vuelo a la vez, cuando la ventana global se llena. */
const CONSULTAS_SIMULTANEAS_COSTO_ANTERIOR = 4

/**
 * Las líneas de compras anteriores de estos productos, para la variación de
 * costo (utils/costoAnterior elige cuál es "la anterior" de cada uno).
 *
 * Una sola consulta y ninguna función SQL nueva: `compra_items` con su compra
 * embebida. El embed es inequívoco —`compra_items` tiene UNA sola FK a
 * `compras`, la compuesta `(compra_id, sucursal_id)`— y el `!inner` hace que los
 * filtros sobre la compra recorten las líneas. El orden por la columna de la
 * compra (`compra(fecha_compra)`) es el soporte de PostgREST para ordenar por
 * un embed to-one: (fecha_compra, created_at, id), como en la reposición.
 *
 * El límite es por las dudas, no por el caso normal: con el orden por fecha
 * descendente la primera fila válida de cada producto es la respuesta, y las
 * exclusiones (misma factura, misma compra) son una o dos filas. Pero es global:
 * si se llena, un producto de mucho movimiento le saca el lugar a otro de compra
 * más vieja, y a ése se le pide su propia ventana (1599-b4).
 *
 * Igual que el aviso de duplicada: si la RLS no deja leer, vuelve vacío y no se
 * muestra ninguna variación.
 */
async function fetchCostosAnteriores(
  sucursalId: number | null,
  productoIds: string[],
  ref: ReferenciaCostoAnterior,
): Promise<FilaCostoAnterior[]> {
  if (productoIds.length === 0 || !ref.fechaCompra) return []

  const leer = async (ids: string[], limite: number): Promise<FilaCostoAnterior[]> => {
    let query = supabase
      .from('compra_items')
      .select('producto_id, compra_id, costo_real_unitario, costo_unitario, bonificacion, compra:compras!inner(id, fecha_compra, created_at, numero_factura, tipo_factura, letra_comprobante, estado)')
      .in('producto_id', ids)
      .not('costo_real_unitario', 'is', null)
      .neq('compra.estado', 'cancelada')
      .lte('compra.fecha_compra', ref.fechaCompra)
    if (sucursalId !== null) query = query.eq('sucursal_id', sucursalId)
    if (ref.compraId !== null) query = query.neq('compra_id', ref.compraId)

    const { data, error } = await query
      .order('compra(fecha_compra)', { ascending: false })
      .order('compra(created_at)', { ascending: false })
      .order('compra_id', { ascending: false })
      .limit(limite)

    if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudieron cargar los costos anteriores. Revisá la señal e intentá de nuevo.')
    return (data ?? []) as unknown as FilaCostoAnterior[]
  }

  const limite = Math.min(1000, POR_PRODUCTO_COSTO_ANTERIOR * productoIds.length)
  const filas = await leer(productoIds, limite)
  // La ventana alcanzó para todos: lo normal.
  if (filas.length < limite) return filas

  // 1599-b4: la ventana se llenó. Está ordenada por fecha, así que un producto
  // de mucho movimiento la ocupa entera y otro cuya última compra es más vieja
  // queda afuera sin «costo anterior». A los que la ventana no resolvió se les
  // pide su propia ventana; con una consulta por producto el límite ya no se
  // reparte con nadie.
  const resueltos = elegirCostosAnteriores(filas, ref)
  const sinResolver = productoIds.filter(id => !resueltos.has(String(id)))
  if (sinResolver.length === 0) return filas
  // De a pocas a la vez: una factura grande con muchos productos sin compra anterior
  // (los nuevos nunca se resuelven) no tiene que lanzar decenas de consultas juntas.
  const aparte: FilaCostoAnterior[][] = []
  for (let i = 0; i < sinResolver.length; i += CONSULTAS_SIMULTANEAS_COSTO_ANTERIOR) {
    const tanda = sinResolver.slice(i, i + CONSULTAS_SIMULTANEAS_COSTO_ANTERIOR)
    aparte.push(...await Promise.all(tanda.map(id => leer([id], POR_PRODUCTO_COSTO_ANTERIOR))))
  }
  return [...filas, ...aparte.flat()]
}

/**
 * La compra que fijó el costo de reposición de un producto, entera (líneas y
 * cargos con sus repartos), para el desglose de la ficha.
 *
 * Las candidatas van de la más nueva a la más vieja por (fecha_compra,
 * created_at, id), el orden de `_reposicion_desde_ultima_compra`: un clon de
 * `cambiar_proveedor_compra` tiene un id nuevo pero la hora del alta original, y
 * por id le ganaría a una compra posterior del mismo día (#1333). Cuál fija
 * costo lo decide utils/desgloseCostoCompra. El límite es por las dudas: la
 * primera candidata que no es un regalo es la respuesta.
 *
 * `created_at` va en el select aunque nadie lo lea: PostgREST ordena por lo que
 * el embed selecciona, y sin él la consulta entera da 42703.
 */
async function fetchCompraQueFijaCosto(productoId: string): Promise<CompraDBExtended | null> {
  const { data, error } = await supabase
    .from('compra_items')
    .select('compra_id, costo_unitario, bonificacion, compra:compras!inner(id, fecha_compra, created_at, estado)')
    .eq('producto_id', productoId)
    .neq('compra.estado', 'cancelada')
    .order('compra(fecha_compra)', { ascending: false })
    .order('compra(created_at)', { ascending: false })
    .order('compra_id', { ascending: false })
    .limit(20)

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar la última compra del producto. Revisá la señal e intentá de nuevo.')
  const compraId = compraQueFijaCosto((data ?? []) as unknown as FilaCompraDelProducto[])
  return compraId ? fetchCompraById(compraId) : null
}

// Mutation functions
/**
 * Manda los vencimientos de la compra, después de que la compra existe.
 *
 * Va en una segunda llamada y no adentro de `registrar_compra_completa` a
 * propósito: esa RPC, `actualizar_compra_items` y `anular_compra_atomica` son
 * las tres más parcheadas del repo, y cada parche nuevo sobre el cuerpo vivo es
 * una oportunidad más de revertir en silencio lo que hizo el anterior. Ver el
 * encabezado de la mig 224.
 *
 * NO propaga el error: la compra ya está registrada y no se va a deshacer por
 * esto. Que falle deja los vencimientos sin cargar, que es exactamente el mismo
 * estado que si el usuario los hubiera dejado en blanco — un estado soportado y
 * visible en la ficha del producto como "sin vencimiento cargado". Devuelve el
 * texto del aviso para que la pantalla lo muestre.
 */
async function sincronizarLotesDeCompra(
  compraId: string | number,
  items: { productoId: string; vencimientos?: { fecha: string; cantidad: number }[] }[],
): Promise<string | null> {
  // Es el ALTA: no hay lotes que borrar, así que sin vencimientos ni se llama.
  // La EDICIÓN no pasa por acá: manda los lotes con la edición (`p_lotes` de
  // `actualizar_compra_items`) y el server los sincroniza en su transacción (STK-13).
  const lotes = aplanarVencimientos(items)
  if (lotes.length === 0) return null

  try {
    return await llamarSincronizarLotes(compraId, lotes)
  } catch (e) {
    return `La compra se registró, pero los vencimientos no se pudieron guardar: ${
      e instanceof Error ? e.message : 'error desconocido'
    }. Se pueden cargar a mano desde la ficha del producto.`
  }
}

/** El aviso del reintento de una compra que ya tenía vencimientos, o null si el formulario no traía. */
function avisoDeLotesConservados(items: Parameters<typeof aplanarVencimientos>[0]): string | null {
  if (aplanarVencimientos(items).length === 0) return null
  return 'La compra ya tenía vencimientos cargados y quedaron como están en Compras. Si los de este formulario eran otros, revisalos ahí.'
}

/** Los lotes de una compra tal como los recibe `sincronizar_lotes_compra`. */
export type LotesDeCompra = ReturnType<typeof aplanarVencimientos>

/**
 * `sincronizar_lotes_compra` con la foto completa de los lotes de la compra.
 * Lanza si falla; devuelve el aviso de lo que la RPC tuvo que recortar, si hubo.
 */
async function llamarSincronizarLotes(compraId: string | number, lotes: LotesDeCompra): Promise<string | null> {
  const { data, error } = await supabase.rpc('sincronizar_lotes_compra', {
    p_compra_id: compraId,
    p_lotes: lotes,
  })
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar el guardado de los vencimientos.')

  return avisoDeRecorte((data as unknown as { warning_clamp?: RecorteDeLotes[] } | null)?.warning_clamp)
}

/** Lo que `sincronizar_lotes_compra` tuvo que recortar de un producto. */
interface RecorteDeLotes { producto_id: number; unidades: number }

/** El aviso de lo que se recortó de los vencimientos (porque no entraban en el stock), o null. */
function avisoDeRecorte(clamp: RecorteDeLotes[] | null | undefined): string | null {
  const recortes = clamp ?? []
  if (recortes.length === 0) return null
  const total = recortes.reduce((acc, c) => acc + c.unidades, 0)
  return `Se recortaron ${total} u. de vencimientos en ${recortes.length} producto(s): los lotes no entraban en el stock disponible.`
}

const ALTA_SIN_CONFIRMAR = 'Sin conexión: no se pudo confirmar si la compra quedó registrada. Volvé a apretar «Registrar Compra» sin cambiar nada: si ya había entrado, no se carga dos veces.'

async function registrarCompra(compraData: CompraFormInputExtended): Promise<RegistrarCompraResult> {
  const itemsParaRPC: CompraItemRPC[] = compraData.items.map(item => ({
    producto_id: item.productoId,
    cantidad: item.cantidad,
    costo_unitario: item.costoUnitario || 0,
    // `??` y no `||`: una línea bonificada al 100 % tiene subtotal 0, y la
    // cabecera la cuenta como 0. Con `||` viajaba el bruto y la RPC rechaza
    // la compra por subtotal ≠ Σ renglones (#1077).
    subtotal: item.subtotal ?? (item.cantidad * (item.costoUnitario || 0)),
    bonificacion: item.bonificacion || 0,
    porcentaje_iva: alicuotaIvaCompra(item.condicionIva, item.porcentajeIva),
    condicion_iva: item.condicionIva ?? 'gravado',
    impuestos_internos: item.impuestosInternos ?? 0,
    // #1775: el papel y la clave unidades_factura en todo renglón (null en un 1:1).
    ...papelParaRPC(item),
  }))

  // Los conceptos nuevos ("+ Crear 'X'") se dan de alta ANTES, para que la
  // compra ya guarde su id. Si fallan, la compra va igual sin el id.
  const conceptos = await asegurarConceptosDeCargos(compraData.cargos)

  const { data, error } = await supabase.rpc('registrar_compra_completa', {
    p_proveedor_id: compraData.proveedorId || null,
    p_proveedor_nombre: compraData.proveedorNombre || null,
    p_numero_factura: compraData.numeroFactura || null,
    p_fecha_compra: compraData.fechaCompra || fechaLocalISO(),
    p_subtotal: compraData.subtotal || 0,
    p_iva: compraData.iva || 0,
    p_otros_impuestos: compraData.otrosImpuestos || 0,
    p_total: compraData.total || 0,
    p_forma_pago: compraData.formaPago || 'efectivo',
    p_notas: compraData.notas || null,
    p_usuario_id: compraData.usuarioId || null,
    p_items: itemsParaRPC,
    p_tipo_factura: compraData.tipoFactura || 'FC',
    // mig 293. Sólo con factura: una ZZ con letra la rechaza la RPC.
    p_letra_comprobante: (compraData.tipoFactura || 'FC') === 'FC' ? (compraData.letraComprobante ?? 'A') : null,
    p_impuestos_internos: compraData.impuestosInternos || 0,
    p_percepcion_iva: compraData.percepcionIva || 0,
    p_percepcion_iibb: compraData.percepcionIibb || 0,
    p_no_gravado: compraData.noGravado || 0,
    // mig 195. Sin esto, una factura con bonificación general queda con el total
    // de cabecera por encima del papel (306.784,09 en la testigo) y COMPRA-A1
    // —severidad high— se pone rojo, que es lo que vuelve inútil al gate diario.
    p_bonificaciones: compraData.bonificaciones || 0,
    // mig 194. Sin estos dos la RPC no ejecuta una sola línea del camino nuevo
    // del costo: el flete no llega a ningún producto y el factor de ajuste del
    // impuesto interno se calcula en la vista previa y se tira a la basura.
    p_cargos: serializarCargos(conceptos.cargos ?? []),
    p_ii_declarado: compraData.iiDeclarado ?? {},
    // 07-4: la misma clave con lo mismo devuelve la compra ya guardada (`replay`).
    p_clave: compraData.clave ?? null
  })

  if (error) {
    const fallo = errorDeSupabase(error, ALTA_SIN_CONFIRMAR)
    // Sin código no contestó la base, aunque el texto del corte no sea uno conocido.
    throw fallo.code == null || fallo.code === '' ? new ErrorDeSupabase(ALTA_SIN_CONFIRMAR, error, true) : fallo
  }

  const result = data as RPCResult
  if (!result.success) {
    const motivo = result.error || 'Error al registrar compra'
    throw result.ya_entro ? new ErrorCompraYaEntro(motivo) : new Error(motivo)
  }

  // Los avisos suben tal como los redactó la RPC, sin reinterpretarlos. Son
  // blandos por diseño —la compra está registrada— y decían dos cosas que
  // nadie estaba leyendo: que el total calculado no coincide con el informado,
  // y que la apertura del impuesto interno por alícuota no cierra contra el
  // total (o declara una tasa que ninguna línea usa, con lo cual ese importe
  // no llega a ningún costo).
  // En un reintento, los que la compra ya tiene pudieron corregirse en el medio: no se pisan.
  const warningLotes = result.replay && result.con_lotes
    ? avisoDeLotesConservados(compraData.items)
    : await sincronizarLotesDeCompra(result.compra_id, compraData.items)
  // Las unidades por pallet que van a la ficha (mig 278): después, sin bloquear.
  const warningMedidas = await guardarMedidasDeFicha(compraData.medidasFicha)
  // Lo que el escáner aprendió de esta factura (mig 292): después, sin bloquear.
  // Sólo con proveedor existente: uno tipeado a mano no tiene id al que colgarlo.
  const warningEquivalencias = await guardarEquivalenciasDeCompra(compraData.proveedorId, compraData.equivalenciasEscaneo)

  return {
    success: true,
    compraId: result.compra_id,
    ...(result.replay ? { replay: true } : {}),
    warningDescuadre: result.warning_descuadre ?? null,
    warningIiDeclarado: result.warning_ii_declarado ?? null,
    warningLotes,
    warningConceptos: conceptos.warning,
    warningMedidas,
    warningEquivalencias,
    warningCostoReposicion: result.warning_costo_reposicion ?? [],
  }
}

/**
 * Anula una compra via RPC atómico (mig 115): reversa de stock con invariante
 * de no-negatividad + restauración del costo del producto desde la última
 * compra restante. Reemplaza el loop client-side no atómico que clampeaba el
 * stock en 0 (perdía reversa) y no restauraba costos.
 */
async function anularCompra(compraId: string): Promise<WarningCostoCompra[]> {
  const { data: { user } } = await supabase.auth.getUser()

  const { data, error } = await supabase.rpc('anular_compra_atomica', {
    p_compra_id: compraId,
    p_usuario_id: user?.id ?? null,
  })

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar la anulación de la compra. Revisá su estado antes de reintentar.')
  const result = data as { success: boolean; error?: string; warnings?: WarningCostoCompra[] | null }
  if (!result.success) {
    throw new Error(result.error || 'Error al anular la compra')
  }
  return result.warnings ?? []
}

/**
 * Producto cuyo costo no se pudo devolver al anular o editar una compra
 * (mig 407, #1251/#1252). Son dos causas y la pantalla las dice distinto:
 *
 * · `motivo: 'sin_cpp_previo'` — sólo al anular: la compra es anterior a la mig
 *   236 y no guardó el promedio previo, así que el promedio quedó como estaba.
 * · sin `motivo` — la compra era la que fijaba el costo de reposición y no
 *   queda otra compra que lo fije: quedó el de la compra anulada o editada.
 */
export interface WarningCostoCompra {
  producto_id: number
  motivo?: 'sin_cpp_previo'
  warning: string
}

/** Una fila de `compras_transferencias_netas` (mig YYY). */
interface FilaTransferenciaNeta {
  movimiento_id: number
  sucursal_id: number
  monto: number | string
}

/**
 * Neto de transferencias entre sucursales de la sucursal activa: + lo
 * recibido, − lo enviado. La regla (aceptados, costo c/IVA del origen, día ARG
 * de aceptación, desde el 05/10/2026) vive SOLO en la función SQL; acá se suma
 * lo que devuelve. Rango amplio porque la pantalla de Compras muestra todo.
 */
async function fetchTransferenciasNetas(sucursalId: number): Promise<number> {
  const { data, error } = await supabase.rpc('compras_transferencias_netas', {
    p_desde: '2000-01-01',
    p_hasta: '2999-12-31',
    p_sucursales: [sucursalId],
  })
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudieron cargar las transferencias entre sucursales. Revisá la señal e intentá de nuevo.')
  return ((data || []) as FilaTransferenciaNeta[])
    .filter(f => Number(f.sucursal_id) === sucursalId)
    .reduce((sum, f) => sum + Number(f.monto || 0), 0)
}

// Hooks

/**
 * Neto de transferencias entre sucursales que cuenta como compra (mig YYY).
 */
export function useComprasTransferenciasQuery() {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: comprasKeys.transferencias(currentSucursalId),
    queryFn: () => fetchTransferenciasNetas(currentSucursalId as number),
    enabled: currentSucursalId != null,
    staleTime: 5 * 60 * 1000,
  })
}

/**
 * Hook para obtener todas las compras
 */
export function useComprasQuery() {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: comprasKeys.lists(currentSucursalId),
    queryFn: fetchCompras,
    staleTime: 5 * 60 * 1000, // 5 minutos
  })
}

/**
 * Hook para obtener una compra por ID
 */
/**
 * La compra recién leída de la base, para abrirla a editar (FRG-4, #1557).
 * La de la lista puede tener hasta 5 minutos: editar desde ahí partía de una
 * copia vieja. Deja la lectura en la caché del detalle.
 */
export function useTraerCompraFresca() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()
  return useCallback((id: string | number) => queryClient.fetchQuery({
    queryKey: comprasKeys.detail(currentSucursalId, String(id)),
    queryFn: () => fetchCompraById(String(id)),
    staleTime: 0,
  }), [queryClient, currentSucursalId])
}

export function useCompraQuery(id: string) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: comprasKeys.detail(currentSucursalId, id),
    queryFn: () => fetchCompraById(id),
    enabled: !!id,
  })
}

/**
 * La compra que fijó el costo de un producto, para el desglose de la ficha.
 *
 * Sin staleTime: registrar o editar una compra invalida la lista, no esta key,
 * y la ficha tiene que mostrar la compra nueva la próxima vez que se abre.
 */
export function useCompraQueFijaCostoQuery(productoId: string, habilitada = true) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: [...comprasKeys.byProducto(currentSucursalId, productoId), 'fija-costo'] as const,
    queryFn: () => fetchCompraQueFijaCosto(productoId),
    enabled: habilitada && !!productoId,
    staleTime: 0,
    // Es una ayuda visual: si falla, no se reintenta ni se grita.
    retry: false,
  })
}

/**
 * Hook para obtener compras por proveedor
 */
export function useComprasByProveedorQuery(proveedorId: string) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: comprasKeys.byProveedor(currentSucursalId, proveedorId),
    queryFn: () => fetchComprasByProveedor(proveedorId),
    enabled: !!proveedorId,
    staleTime: 5 * 60 * 1000,
  })
}

/**
 * Cargos de la última compra con cargos de un proveedor, como plantilla.
 *
 * Se dispara al elegir el proveedor y no al apretar el botón: así el modal sabe
 * ANTES si hay algo para traer y puede decir cuántos cargos y de qué factura,
 * en vez de ofrecer un botón que a veces no hace nada.
 */
export function useCargosPlantillaProveedorQuery(proveedorId: string | null | undefined) {
  const { currentSucursalId } = useSucursal()
  const id = proveedorId ? String(proveedorId) : ''
  return useQuery({
    queryKey: [...comprasKeys.byProveedor(currentSucursalId, id), 'cargos-plantilla'] as const,
    queryFn: () => fetchCargosPlantillaProveedor(id),
    enabled: !!id,
    staleTime: 5 * 60 * 1000,
  })
}

/**
 * ¿Ya hay una compra con esta factura? Para el aviso del cabezal.
 *
 * Apagada hasta que haya proveedor y un número con dígitos suficientes. La key
 * va por lo NORMALIZADO, así "0005-467758" y "A0005-00467758" comparten caché.
 * Debouncear lo tipeado es cosa del que llama.
 */
export function useComprasMismaFacturaQuery(criterio: CriterioFacturaDuplicada) {
  const { currentSucursalId } = useSucursal()
  const numero = normalizarNumeroFactura(criterio.numeroFactura)
  const proveedor = criterio.proveedorId
    ? `id:${criterio.proveedorId}`
    : `nombre:${criterio.proveedorNombre.trim().toLowerCase()}`
  const habilitada = numeroFacturaChequeable(numero) &&
    (!!criterio.proveedorId || criterio.proveedorNombre.trim() !== '')
  return useQuery({
    queryKey: [
      ...comprasKeys.mismaFactura(currentSucursalId), proveedor,
      numero ? `${numero.puntoVenta ?? ''}-${numero.numero}` : '',
    ] as const,
    queryFn: () => fetchComprasMismaFactura(currentSucursalId, criterio),
    enabled: habilitada,
    // Sin staleTime: una compra recién registrada tiene que aparecer en el
    // aviso de la siguiente, y registrar no invalida esta key.
    // Es un aviso: si falla, no se reintenta ni se grita.
    retry: false,
  })
}

/**
 * La compra anterior de cada producto, para mostrar cuánto subió o bajó el
 * costo final de la línea. `ref.compraId` null = compra que se está cargando.
 *
 * La key va por los productos ORDENADOS: agregar una línea cambia la key, pero
 * reordenar o tocar una cantidad no vuelve a consultar. El número de factura no
 * está en la key: la exclusión por factura se aplica en el `select`, así que
 * tipearlo no vuelve a consultar.
 *
 * El `select` tiene que ser estable. TanStack sólo reusa el Map si recibe la
 * misma función; una inline arma un Map nuevo en cada render, y el modal lo
 * tiene de dependencia del efecto de la precarga (`usePrecargaBonificacion`):
 * render → Map nuevo → dispatch → render, hasta el "Maximum update depth"
 * (React #185) que clavó la carga de compras el 2026-10-20.
 */
export function useCostosAnterioresQuery(productoIds: string[], ref: ReferenciaCostoAnterior) {
  const { currentSucursalId } = useSucursal()
  const ids = [...new Set(productoIds.map(String))].sort()
  const { compraId, createdAt, fechaCompra, numeroFactura } = ref
  const select = useCallback(
    (filas: FilaCostoAnterior[]): Map<string, CostoAnterior> =>
      elegirCostosAnteriores(filas, { compraId, createdAt, fechaCompra, numeroFactura }),
    [compraId, createdAt, fechaCompra, numeroFactura],
  )
  return useQuery({
    queryKey: [
      ...comprasKeys.costosAnteriores(currentSucursalId),
      ids.join(','), ref.compraId ?? 'nueva', ref.fechaCompra,
    ] as const,
    queryFn: () => fetchCostosAnteriores(currentSucursalId, ids, ref),
    select,
    enabled: ids.length > 0 && !!ref.fechaCompra,
    staleTime: 5 * 60 * 1000,
    // Es una ayuda visual: si falla, no se reintenta ni se grita.
    retry: false,
  })
}

/**
 * Hook para registrar una compra
 */
/** Lo que se espera el refresco de abajo antes de devolverle el Guardar al usuario. */
const ESPERA_REFRESCO_EN_DUDA_MS = 8_000

/**
 * Un alta que se cortó pudo haber entrado (07-4). Se refresca lo que lo dice —la lista de Compras y
 * el aviso de misma factura— ANTES de devolver el error, que es lo que vuelve a habilitar el Guardar.
 * Con tope: sin señal el refresco tampoco contesta.
 */
async function refrescarTrasAltaEnDuda(queryClient: ReturnType<typeof useQueryClient>, sucursalId: number | null) {
  let reloj: ReturnType<typeof setTimeout> | undefined
  const tope = new Promise<void>(resolve => { reloj = setTimeout(resolve, ESPERA_REFRESCO_EN_DUDA_MS) })
  await Promise.race([
    Promise.all([
      queryClient.invalidateQueries({ queryKey: comprasKeys.lists(sucursalId) }),
      queryClient.invalidateQueries({ queryKey: comprasKeys.mismaFactura(sucursalId) }),
    ]).catch(() => undefined),
    tope,
  ])
  clearTimeout(reloj)
}

export function useRegistrarCompraMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: registrarCompra,
    // TanStack lo espera antes de rechazar `mutateAsync`.
    onError: async (error) => {
      if (compraPudoHaberEntrado(error)) await refrescarTrasAltaEnDuda(queryClient, currentSucursalId)
    },
    onSuccess: () => {
      // Invalidar compras y productos (stock actualizado)
      queryClient.invalidateQueries({ queryKey: comprasKeys.lists(currentSucursalId) })
      invalidarDetalleYCostosAnteriores(queryClient, currentSucursalId)
      queryClient.invalidateQueries({ queryKey: ['productos'] })
      invalidarCatalogoCargos(queryClient, currentSucursalId)
      invalidarLotes(queryClient, currentSucursalId)
      // Equivalencias nuevas y el último costo del proveedor (mig 292).
      queryClient.invalidateQueries({ queryKey: escaneoKeys.all(currentSucursalId) })
    },
  })
}

/**
 * Los lotes que pudo haber cambiado una compra (FRT-1, #1517): el alta y la
 * edición los cargan (`sincronizar_lotes_compra`), la edición a la baja los
 * achica (mig 482), la anulación los borra y el cambio de proveedor los
 * reapunta. Sin esto la ficha, Vencimientos y la precarga de la próxima
 * edición seguían con la foto de antes (las NC y los movimientos ya invalidaban).
 */
function invalidarLotes(queryClient: ReturnType<typeof useQueryClient>, sucursalId: number | null) {
  queryClient.invalidateQueries({ queryKey: lotesKeys.all(sucursalId) })
}

/**
 * Lo que una compra que cambió deja viejo además de la lista (1557-b8, 1599-b5):
 * su detalle (5 min de caché) y los costos anteriores de sus productos, que
 * salen de las líneas de las compras de la sucursal.
 */
function invalidarDetalleYCostosAnteriores(queryClient: ReturnType<typeof useQueryClient>, sucursalId: number | null) {
  queryClient.invalidateQueries({ queryKey: comprasKeys.details(sucursalId) })
  queryClient.invalidateQueries({ queryKey: comprasKeys.costosAnteriores(sucursalId) })
}

/** Una compra guardada puede haber creado conceptos y escrito medidas en la ficha. */
function invalidarCatalogoCargos(queryClient: ReturnType<typeof useQueryClient>, sucursalId: number | null) {
  queryClient.invalidateQueries({ queryKey: cargosCatalogoKeys.conceptos() })
  queryClient.invalidateQueries({ queryKey: cargosCatalogoKeys.productoMedidas(sucursalId) })
}

/**
 * Input para editar items de una compra (admin only, ventana 7 dias).
 * La cabecera de la compra (proveedor, fecha, factura, tipo_factura, forma_pago)
 * queda inmutable; solo se actualizan los items y los totales recalculados.
 */
export interface ActualizarCompraItemsInput {
  compraId: string
  usuarioId: string | null
  /**
   * La versión de la compra (FRG-4, #1557): los ids de los renglones que se
   * abrieron para editar. Cada edición borra y recrea las líneas, así que si
   * alguien la editó en el medio los ids ya no son los mismos y la RPC rechaza
   * con «alguien la cambió», en vez de pisar su edición con esta copia vieja.
   */
  renglonesVistos: Array<string | number>
  subtotal: number
  iva: number
  total: number
  /** Cabecera fiscal (mig 114). undefined = conservar el valor actual. */
  impuestosInternos?: number
  percepcionIva?: number
  percepcionIibb?: number
  noGravado?: number
  items: Array<{
    productoId: string
    cantidad: number
    costoUnitario: number
    subtotal: number
    bonificacion?: number
    porcentajeIva?: number
    condicionIva?: CondicionIva
    impuestosInternos?: number
    /** #1775: la unidad de la factura y el papel. Ausente = 1:1. */
    razon?: RazonCompra | null
    cantidadFactura?: number
    precioFactura?: number
    /** Vencimientos de la línea (migs 223/224). Ver CompraFormInputExtended. */
    vencimientos?: Array<{ fecha: string; cantidad: number }>
  }>
  /**
   * Los cargos de la compra (mig 194). Obligatorio y no opcional a propósito:
   * `actualizar_compra_items` borra y recrea las líneas en cada edición y el
   * CASCADE se lleva puesto el vector de pesos, así que un cliente que no los
   * reenvía deja los cargos vivos con el vector vacío y el flete deja de
   * repartirse en silencio. Que el tipo lo exija obliga a cada llamador a
   * decidir, en vez de olvidarse.
   *
   * `null` significa "no los conozco" y es lo único que activa el guard de la
   * RPC; `[]` significa "esta compra no tiene ninguno" y es un dato. Mandar `[]`
   * cuando no se leyeron los borra, que es justo lo que el guard impide.
   *
   * Los pesos van por índice de `items` (base 0), ya remapeados a las líneas
   * que sobreviven a esta edición.
   */
  cargos: CompraCargoInput[] | null
  /** El II declarado por alícuota, con la misma distinción null/{}: sin él el factor de ajuste se revierte solo. */
  iiDeclarado: Record<number, number> | null
  /** Σ de los cargos gravados en factura, con su signo (mig 195). null = no tocar. */
  bonificaciones?: number | null
  /** Unidades por medida que van a la ficha (mig 278). Después de guardar, sin bloquear. */
  medidasFicha?: Array<{ productoId: string; medidaId: string; unidadesPor: number }>
  /** El proveedor de la compra (no se edita): de quién son las equivalencias. */
  proveedorId?: string | number | null
  /** #1775: lo marcado «Recordar para este proveedor». Después de guardar, sin bloquear. */
  equivalenciasEscaneo?: EquivalenciaARegistrar[]
}

/**
 * Aviso de costo al editar la compra. Son dos causas distintas y la pantalla
 * las dice distinto (mig 236):
 *
 * · `no_es_la_ultima` — la compra editada no es la última de ese producto, así
 *   que su costo de REPOSICIÓN sigue siendo el de la compra más nueva. Trae el
 *   costo real viejo y el nuevo para poder juzgar si el cambio importa. Desde
 *   la mig 407 el promedio SÍ se recalcula: es de la cadena de compras, no de
 *   la fecha de la factura.
 * · `sin_cpp_previo` — la compra es anterior a la mig 236 y sus líneas no
 *   guardaron `costo_promedio_anterior`, así que no hay base de la cual
 *   arrancar. El costo de reposición sí se actualizó; el promedio quedó como
 *   estaba.
 *
 * `motivo` es opcional porque un bundle del PWA puede estar hablando con la
 * base de antes de la 236, donde el aviso venía sin él; en ese caso se trata
 * como `no_es_la_ultima`, que es lo único que existía.
 */
export interface WarningCostoPromedio {
  producto_id: number
  motivo?: 'no_es_la_ultima' | 'sin_cpp_previo'
  costo_real_anterior?: number
  costo_real_nuevo?: number
}

/**
 * Los parámetros de `actualizar_compra_items` para una edición. Separado de la
 * llamada para poder fijar en un test el payload EXACTO que sale del modal
 * (ModalCompra.editar.test.tsx): pesos por índice, costos, bonificaciones.
 */
export function paramsActualizarCompraItems(input: ActualizarCompraItemsInput): Record<string, unknown> {
  const itemsParaRPC: CompraItemRPC[] = input.items.map(item => ({
    producto_id: item.productoId,
    cantidad: item.cantidad,
    costo_unitario: item.costoUnitario,
    subtotal: item.subtotal,
    bonificacion: item.bonificacion ?? 0,
    porcentaje_iva: alicuotaIvaCompra(item.condicionIva, item.porcentajeIva),
    condicion_iva: item.condicionIva ?? 'gravado',
    impuestos_internos: item.impuestosInternos ?? 0,
    // #1775: el papel y, siempre, la clave unidades_factura (null en un 1:1). Sin ella, la
    // edición de una compra con renglones convertidos se rechaza: es la marca del PWA viejo.
    ...papelParaRPC(item),
  }))

  return {
    p_compra_id: input.compraId,
    p_items_nuevos: itemsParaRPC,
    p_subtotal: input.subtotal,
    p_iva: input.iva,
    p_total: input.total,
    p_usuario_id: input.usuarioId,
    p_impuestos_internos: input.impuestosInternos ?? null,
    p_percepcion_iva: input.percepcionIva ?? null,
    p_percepcion_iibb: input.percepcionIibb ?? null,
    p_no_gravado: input.noGravado ?? null,
    // mig 195. `null` = "no lo mandes", y la RPC deja lo que ya tenía: un
    // cliente viejo no puede borrar la bonificación de cabecera sin querer.
    p_bonificaciones: input.bonificaciones ?? null,
    // mig 194. `null` viaja como null a propósito: es lo que hace que la RPC
    // rechace la edición de una compra con cargos hecha por un cliente que no
    // los leyó, en vez de borrárselos en silencio.
    p_cargos: input.cargos === null ? null : serializarCargos(input.cargos),
    p_ii_declarado: input.iiDeclarado,
    // FRG-4 (#1557): sin él la RPC pide recargar la aplicación.
    p_renglones_vistos: input.renglonesVistos.map(Number),
    // STK-13 (#1542): la foto COMPLETA de los vencimientos de la compra, que el
    // server sincroniza en la misma transacción que la edición. Va siempre, aunque
    // ninguna línea traiga vencimientos: la lista vacía borra los que había (la
    // edición borra y recrea las líneas, y los lotes siguen a las líneas).
    p_lotes: aplanarVencimientos(input.items),
  }
}

async function actualizarCompraItems(
  input: ActualizarCompraItemsInput
): Promise<{
  compraId: string
  warningCostoPromedio: WarningCostoPromedio[]
  /** La reposición que se fue con una línea y no tiene otra compra que la fije (mig 407). */
  warningCostoCompra: WarningCostoCompra[]
  /** El total que llegó no es lo que suma la cabecera guardada (como el alta; CMP-b1, tanda 6 de #1603). */
  warningDescuadre: string | null
  warningIiDeclarado: string | null
  /** Lo que el server tuvo que recortar de los vencimientos (no entraban en el stock). */
  warningLotes: string | null
  warningConceptos: string | null
  warningMedidas: string | null
  warningEquivalencias: string | null
}> {
  // Conceptos nuevos antes (para que la compra guarde el id), como al registrar.
  const conceptos = await asegurarConceptosDeCargos(input.cargos)
  const { data, error } = await supabase.rpc(
    'actualizar_compra_items',
    paramsActualizarCompraItems({ ...input, cargos: conceptos.cargos ?? input.cargos }),
  )

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar la edición de la compra. Revisá la compra antes de reintentar.')
  const result = data as {
    success: boolean
    compra_id: string
    error?: string
    warning_costo_promedio?: WarningCostoPromedio[] | null
    warnings?: WarningCostoCompra[] | null
    warning_descuadre?: string | null
    warning_ii_declarado?: string | null
    warning_clamp?: RecorteDeLotes[] | null
  }
  // Un rechazo de los vencimientos (uno que no entra en la compra) llega acá: el
  // server deshizo la edición entera, así que no quedó nada a medias (STK-13).
  if (!result.success) {
    throw new Error(result.error || 'Error al actualizar compra')
  }
  // Los avisos blandos de `actualizar_compra_items`: el descuadre del total contra
  // lo que suma la cabecera guardada (como el alta, desde CMP-b1 de la tanda 6 de
  // #1603; un server de antes no lo manda y queda en null), el del II declarado y,
  // de los vencimientos que sincronizó, lo que tuvo que recortar.
  const warningLotes = avisoDeRecorte(result.warning_clamp)
  const warningMedidas = await guardarMedidasDeFicha(input.medidasFicha)
  const warningEquivalencias = await guardarEquivalenciasDeCompra(
    input.proveedorId, input.equivalenciasEscaneo, 'La compra se actualizó',
  )

  return {
    compraId: result.compra_id,
    warningCostoPromedio: result.warning_costo_promedio ?? [],
    warningCostoCompra: result.warnings ?? [],
    warningDescuadre: result.warning_descuadre ?? null,
    warningIiDeclarado: result.warning_ii_declarado ?? null,
    warningLotes,
    warningConceptos: conceptos.warning,
    warningMedidas,
    warningEquivalencias,
  }
}

/**
 * Hook para editar items de una compra existente (admin, 7 dias).
 * Solo modifica items y totales — cabecera queda intacta.
 */
export function useActualizarCompraMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: actualizarCompraItems,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: comprasKeys.lists(currentSucursalId) })
      invalidarDetalleYCostosAnteriores(queryClient, currentSucursalId)
      queryClient.invalidateQueries({ queryKey: ['productos'] })
      invalidarCatalogoCargos(queryClient, currentSucursalId)
      invalidarLotes(queryClient, currentSucursalId)
      queryClient.invalidateQueries({ queryKey: escaneoKeys.all(currentSucursalId) })
    },
  })
}

/**
 * Hook para anular una compra
 */
export function useAnularCompraMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: async (compraId: string) => {
      const warnings = await anularCompra(compraId)
      return { compraId, warnings }
    },
    // Optimistic update
    onMutate: async (compraId: string) => {
      await queryClient.cancelQueries({ queryKey: comprasKeys.lists(currentSucursalId) })

      const previousCompras = queryClient.getQueryData<CompraDBExtended[]>(comprasKeys.lists(currentSucursalId))

      // Marcar como cancelada optimistamente
      queryClient.setQueryData<CompraDBExtended[]>(comprasKeys.lists(currentSucursalId), (old) => {
        if (!old) return old
        return old.map(c => c.id === compraId ? { ...c, estado: 'cancelada' as const } : c)
      })

      return { previousCompras }
    },
    onError: (_, __, context) => {
      // Rollback on error
      if (context?.previousCompras) {
        queryClient.setQueryData(comprasKeys.lists(currentSucursalId), context.previousCompras)
      }
    },
    onSettled: () => {
      // Revalidar
      queryClient.invalidateQueries({ queryKey: comprasKeys.lists(currentSucursalId) })
      // El detalle también: el modal 'ver' sigue abierto después de anular y
      // tiene que pasar a mostrar la compra cancelada.
      invalidarDetalleYCostosAnteriores(queryClient, currentSucursalId)
      queryClient.invalidateQueries({ queryKey: ['productos'] })
      invalidarLotes(queryClient, currentSucursalId)
    },
  })
}

/**
 * Input para cambiar el proveedor de una compra (admin only).
 * En vez de reescribir la fila, el RPC anula la compra vieja y crea una nueva
 * idéntica (mismos items, importes, fecha, factura) con el proveedor nuevo, sin
 * tocar stock ni costos. Analogo a cambiar_cliente_pedido. Ver mig 125.
 */
export interface CambiarProveedorCompraInput {
  compraId: string
  /** id del proveedor existente elegido; null si se usa un nombre nuevo. */
  nuevoProveedorId: string | null
  /** nombre denormalizado si no hay id (fallback). */
  nuevoProveedorNombre: string | null
  usuarioId: string | null
  motivo?: string
}

async function cambiarProveedorCompra(input: CambiarProveedorCompraInput): Promise<{ nuevaCompraId: string }> {
  const { data, error } = await supabase.rpc('cambiar_proveedor_compra', {
    p_compra_id: input.compraId,
    p_usuario_id: input.usuarioId,
    // ids son bigint: mandar numero, no string (ver cambio "Invalid input")
    p_nuevo_proveedor_id: input.nuevoProveedorId ? Number(input.nuevoProveedorId) : null,
    p_nuevo_proveedor_nombre: input.nuevoProveedorNombre || null,
    ...(input.motivo ? { p_motivo: input.motivo } : {}),
  })

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar el cambio de proveedor. Revisá las compras antes de reintentar.')
  const result = data as { success: boolean; nueva_compra_id?: string | number; error?: string }
  if (!result.success) {
    throw new Error(result.error || 'Error al cambiar el proveedor')
  }
  return { nuevaCompraId: String(result.nueva_compra_id) }
}

/**
 * Hook para cambiar el proveedor de una compra: anula la vieja y crea una nueva
 * idéntica con el proveedor correcto, vía RPC atómico. No mueve stock/costos.
 */
export function useCambiarProveedorCompraMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: cambiarProveedorCompra,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: comprasKeys.lists(currentSucursalId) })
      invalidarDetalleYCostosAnteriores(queryClient, currentSucursalId)
      queryClient.invalidateQueries({ queryKey: ['productos'] })
      invalidarLotes(queryClient, currentSucursalId)
    },
  })
}
