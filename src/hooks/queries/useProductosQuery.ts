/**
 * TanStack Query hooks para Productos
 * Reemplaza el hook useProductos con mejor cache y gestión de estado
 */
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { mensajeErrorPreciosMasivo, mensajeEscalasSinCambiar, type ProductoTrabado } from '../../utils/precios'
import { armarLotesPreciosMasivo, esErrorDeEscala, TOPE_LOTE_SERVIDOR, type EscalaDeCondicion } from '../../utils/preciosMasivoLotes'
import type { ProductoDB, ProductoFormInput } from '../../types'
import { useSucursal } from '../../contexts/SucursalContext'
import { PRODUCTO_COLUMNAS } from '../../lib/productoColumnas'
import { conCostos, usePuedeVerCostos } from './costosProductos'
import { traerTodo } from '../../utils/paginacion'
import {
  codigoParaGuardar,
  errorCodigoDuplicado,
  esCodigoDuplicadoDeBase,
  mismoCodigoProducto,
  patronCodigoProducto,
} from '../../utils/codigoProducto'

// Query keys
export const productosKeys = {
  all: (sucursalId: number | null) => ['productos', sucursalId] as const,
  lists: (sucursalId: number | null) => [...productosKeys.all(sucursalId), 'list'] as const,
  list: (sucursalId: number | null, filters: Record<string, unknown>) => [...productosKeys.lists(sucursalId), filters] as const,
  details: (sucursalId: number | null) => [...productosKeys.all(sucursalId), 'detail'] as const,
  detail: (sucursalId: number | null, id: string) => [...productosKeys.details(sucursalId), id] as const,
  minimosVenta: (sucursalId: number | null) => [...productosKeys.all(sucursalId), 'minimosVenta'] as const,
}

// Fetch functions

// Sin `*`: los costos no se leen por REST (#974) y llegan por `conCostos`, que
// sólo los trae para admin y encargado. Ver productoColumnas.ts.
// PostgREST corta en 1.000 filas sin avisar: el catálogo de un súper tiene miles
// de productos (#1561). Paginado, con un orden único (`id` de desempate).
async function fetchProductos(puedeVerCostos = true): Promise<ProductoDB[]> {
  const data = await traerTodo<ProductoDB>(
    () => supabase.from('productos').select(PRODUCTO_COLUMNAS).order('nombre').order('id') as never,
    { etiqueta: 'los productos', sinConexion: 'Sin conexión: no se pudo cargar los productos. Revisá la señal e intentá de nuevo.' },
  )
  return conCostos(data, { puedeVerCostos })
}

async function fetchProductoById(id: string, puedeVerCostos = true): Promise<ProductoDB | null> {
  const { data, error } = await supabase
    .from('productos')
    .select(PRODUCTO_COLUMNAS)
    .eq('id', id)
    .single()

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo cargar el producto. Revisá la señal e intentá de nuevo.')
  const [conCosto] = await conCostos([data as unknown as ProductoDB], { puedeVerCostos })
  return conCosto
}

/**
 * Mínimos de venta por producto (mig 147), como mapa productoId → mínimo.
 *
 * Query propia y no derivada de `useProductosQuery` porque la consumen los
 * hooks de precios (`usePrecioMayorista`, `usePromocionPedido`), que corren en
 * pantallas donde la lista completa de productos puede no estar cargada. Trae
 * solo las filas que tienen mínimo — en prod son unas decenas.
 */
async function fetchMinimosVenta(): Promise<Map<string, number>> {
  const data = await traerTodo<{ id: string; cantidad_minima_venta: number }>(
    () => supabase.from('productos').select('id, cantidad_minima_venta')
      .not('cantidad_minima_venta', 'is', null).order('id') as never,
    { etiqueta: 'los mínimos de venta', sinConexion: 'Sin conexión: no se pudo cargar los mínimos de venta. Revisá la señal e intentá de nuevo.' },
  )
  const map = new Map<string, number>()
  for (const row of data) {
    if (row.cantidad_minima_venta > 0) map.set(String(row.id), row.cantidad_minima_venta)
  }
  return map
}

/**
 * Error de regla de negocio, marcado como conflicto (409).
 *
 * El `retry` global de mutations (main.tsx) reintenta 3 veces con backoff todo
 * lo que no sea un 4xx, y un `new Error(...)` pelado no lo es: un código
 * duplicado —que nunca va a dejar de estar duplicado— se reintentaba durante 3
 * segundos antes de fallar igual. Con el status puesto falla en el acto.
 */
function errorDeConflicto(mensaje: string): Error {
  const error = new Error(mensaje)
  ;(error as Error & { status?: number }).status = 409
  return error
}

// Mutation functions
/**
 * Valida que ningún otro producto tenga ese código. El código es único por sucursal
 * (decisión D31 de #1561), sin mirar mayúsculas ni los espacios de los bordes: lo frena el
 * server (índice `productos_codigo_unico_por_sucursal` y el trigger que nombra el producto),
 * y esto es su espejo (`codigoProducto.ts`), que avisa antes de escribir. La RLS acota la
 * consulta a la sucursal activa. La base achica los candidatos con `ilike` y decide
 * `mismoCodigoProducto`. En la edición se excluye el propio producto (`excluirId`): guardar
 * la ficha con su mismo código no es un duplicado (#1561, 1561-b1).
 */
async function verificarCodigoLibre(codigo: string | null | undefined, excluirId?: string): Promise<void> {
  const patron = patronCodigoProducto(codigo)
  if (patron === null) return
  let consulta = supabase
    .from('productos')
    .select('id, nombre, codigo')
    .ilike('codigo', patron)
  if (excluirId !== undefined) consulta = consulta.neq('id', excluirId)
  const { data: candidatos, error } = await consulta.limit(50)
  // Si la lectura falla no se puede decir que el código está libre: se corta (H8).
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo verificar que el código no esté repetido. Revisá la señal e intentá de nuevo.')
  const existente = ((candidatos ?? []) as Array<{ nombre: string; codigo: string | null }>)
    .find(p => mismoCodigoProducto(p.codigo, codigo))
  if (existente) throw errorCodigoDuplicado(codigoParaGuardar(codigo), existente.nombre, excluirId !== undefined)
}

/**
 * Un entero de la ficha que llega como texto vacío es «vacío» (null), nunca `""`: PostgREST lo
 * pasa tal cual y la base rechaza el alta entera con «invalid input syntax for type integer: ""»
 * (Sentry TYPESCRIPT-REACT-12, alta de producto del 30/11). El `??` de abajo no lo frenaba: un
 * `""` no es null. Sólo traduce el vacío; cualquier otro valor viaja como vino.
 */
function enteroOVacio<T>(valor: T | '' | null | undefined): T | null | undefined {
  if (typeof valor === 'string' && valor.trim() === '') return null
  return valor as T | null | undefined
}

async function createProducto(producto: ProductoFormInput, sucursalId: number | null): Promise<ProductoDB> {
  // La RLS multi-tenant requiere sucursal_id = current_sucursal_id() y la
  // columna es NOT NULL. Sin esto el INSERT falla.
  if (sucursalId == null) {
    throw new Error('No hay sucursal activa. Recargá la página e intentá de nuevo.')
  }

  await verificarCodigoLibre(producto.codigo)

  const { data, error } = await supabase
    .from('productos')
    .insert([{
      nombre: producto.nombre,
      codigo: codigoParaGuardar(producto.codigo),
      precio: producto.precio,
      // El alta sí fija el saldo inicial (en la edición `stock` es opcional).
      stock: enteroOVacio(producto.stock) ?? 0,
      stock_minimo: enteroOVacio(producto.stock_minimo) ?? 10,
      // Mínimo de venta (mig 147): distinto de stock_minimo. null = sin mínimo.
      cantidad_minima_venta: enteroOVacio(producto.cantidad_minima_venta) ?? null,
      // Venta de a N (#1774). null = de a 1.
      venta_de_a: enteroOVacio(producto.venta_de_a) ?? null,
      // «Se compra en…» (mig 591, #1775). null las tres = 1:1.
      compra_unidades_factura: enteroOVacio(producto.compra_unidades_factura) ?? null,
      compra_unidades_stock: enteroOVacio(producto.compra_unidades_stock) ?? null,
      compra_etiqueta: producto.compra_etiqueta ?? null,
      categoria: producto.categoria || null,
      // Subrubro (mig 270): un trigger valida que sea hijo del rubro.
      subcategoria_id: producto.subcategoria_id || null,
      // Marca (mig 158): FK, '' no es válido.
      marca_id: producto.marca_id || null,
      proveedor_id: producto.proveedor_id || null,
      costo_sin_iva: producto.costo_sin_iva ? parseFloat(String(producto.costo_sin_iva)) : null,
      costo_con_iva: producto.costo_con_iva ? parseFloat(String(producto.costo_con_iva)) : null,
      impuestos_internos: producto.impuestos_internos ? parseFloat(String(producto.impuestos_internos)) : null,
      // Encuadre (mig 277): la base deriva impuestos_internos de acá.
      ii_encuadre_id: producto.ii_encuadre_id || null,
      precio_sin_iva: producto.precio_sin_iva ? parseFloat(String(producto.precio_sin_iva)) : null,
      // mig 177: condición y alícuota viajan juntas (CHECK cruzado en la BD).
      condicion_iva: producto.condicion_iva ?? 'gravado',
      porcentaje_iva: (producto.condicion_iva ?? 'gravado') === 'gravado'
        ? (producto.porcentaje_iva ?? 21)
        : 0,
      costo_real: producto.costo_real ?? null,
      // CPP (mig 127): un producto creado a mano arranca con CPP = costo real;
      // las compras posteriores lo van ponderando.
      costo_promedio: producto.costo_promedio ?? producto.costo_real ?? null,
      // Bulto/fardo (migración 031): 0 es válido, sólo usamos null cuando viene undefined
      unidades_de_venta_por_fardo: producto.unidades_de_venta_por_fardo == null ? null : producto.unidades_de_venta_por_fardo,
      etiqueta_bulto: producto.etiqueta_bulto || null,
      // Unidades sueltas por unidad de stock (mig XXX, #950). null = no cargado.
      unidades_por_bulto: enteroOVacio(producto.unidades_por_bulto) ?? null,
      sucursal_id: sucursalId
    }])
    .select(PRODUCTO_COLUMNAS)
    .single()

  // El índice único del server cubre la carrera que la verificación de arriba no ve.
  if (error && esCodigoDuplicadoDeBase(error)) throw errorCodigoDuplicado(codigoParaGuardar(producto.codigo))
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que el producto se haya creado. Revisá antes de reintentar.')
  // Va a la caché de la lista tal cual: sin los costos, el admin vería el
  // producto recién creado sin costo hasta el próximo refetch.
  const [conCosto] = await conCostos([data as unknown as ProductoDB])
  return conCosto
}

async function updateProducto({ id, data: producto }: { id: string; data: Partial<ProductoFormInput> }): Promise<ProductoDB> {
  // Cambiar el código a uno que ya tiene otro producto: se rechaza antes de escribir. Sólo si
  // el código CAMBIÓ (sin mirar mayúsculas ni bordes, como el índice del server): la ficha
  // manda el formulario entero, y guardar con el mismo código no es un duplicado.
  if (codigoParaGuardar(producto.codigo) !== null) {
    const { data: guardado, error: errorLeer } = await supabase
      .from('productos')
      .select('codigo')
      .eq('id', id)
      .maybeSingle()
    if (errorLeer) throw errorDeSupabase(errorLeer, 'Sin conexión: no se pudo verificar el código del producto. Revisá la señal e intentá de nuevo.')
    if (!mismoCodigoProducto(guardado?.codigo, producto.codigo)) await verificarCodigoLibre(producto.codigo, id)
  }

  const updateData: Record<string, unknown> = {}
  if (producto.nombre !== undefined) updateData.nombre = producto.nombre
  if (producto.codigo !== undefined) updateData.codigo = codigoParaGuardar(producto.codigo)
  if (producto.precio !== undefined) updateData.precio = producto.precio
  if (producto.stock !== undefined) updateData.stock = producto.stock
  if (producto.stock_minimo !== undefined) updateData.stock_minimo = enteroOVacio(producto.stock_minimo)
  if (producto.cantidad_minima_venta !== undefined) updateData.cantidad_minima_venta = enteroOVacio(producto.cantidad_minima_venta)
  if (producto.venta_de_a !== undefined) updateData.venta_de_a = enteroOVacio(producto.venta_de_a)
  // La razón de compra viaja entera (los CHECK piden los dos números y el rótulo juntos): null = 1:1.
  if (producto.compra_unidades_factura !== undefined) updateData.compra_unidades_factura = enteroOVacio(producto.compra_unidades_factura)
  if (producto.compra_unidades_stock !== undefined) updateData.compra_unidades_stock = enteroOVacio(producto.compra_unidades_stock)
  if (producto.compra_etiqueta !== undefined) updateData.compra_etiqueta = producto.compra_etiqueta
  if (producto.categoria !== undefined) updateData.categoria = producto.categoria || null
  if (producto.subcategoria_id !== undefined) updateData.subcategoria_id = producto.subcategoria_id || null
  if (producto.marca_id !== undefined) updateData.marca_id = producto.marca_id || null
  if (producto.proveedor_id !== undefined) updateData.proveedor_id = producto.proveedor_id || null
  if (producto.costo_sin_iva !== undefined) updateData.costo_sin_iva = producto.costo_sin_iva ? parseFloat(String(producto.costo_sin_iva)) : null
  if (producto.costo_con_iva !== undefined) updateData.costo_con_iva = producto.costo_con_iva ? parseFloat(String(producto.costo_con_iva)) : null
  if (producto.impuestos_internos !== undefined) updateData.impuestos_internos = producto.impuestos_internos ? parseFloat(String(producto.impuestos_internos)) : null
  if (producto.ii_encuadre_id !== undefined) updateData.ii_encuadre_id = producto.ii_encuadre_id || null
  if (producto.precio_sin_iva !== undefined) updateData.precio_sin_iva = producto.precio_sin_iva ? parseFloat(String(producto.precio_sin_iva)) : null
  // mig 177: la condición y la alícuota tienen que llegar coherentes o el CHECK
  // cruzado rechaza el update. Si la condición viene, ella manda.
  if (producto.condicion_iva !== undefined) {
    updateData.condicion_iva = producto.condicion_iva
    updateData.porcentaje_iva = producto.condicion_iva === 'gravado'
      ? (producto.porcentaje_iva ?? 21)
      : 0
  } else if (producto.porcentaje_iva !== undefined) {
    updateData.porcentaje_iva = producto.porcentaje_iva
  }
  if (producto.costo_real !== undefined) updateData.costo_real = producto.costo_real
  // CPP (mig 127): solo llega definido cuando el admin lo corrige a mano en la ficha
  if (producto.costo_promedio !== undefined) updateData.costo_promedio = producto.costo_promedio
  // Bulto/fardo (migración 031): tratá undefined como "no tocar", null como "limpiar"
  if (producto.unidades_de_venta_por_fardo !== undefined) {
    updateData.unidades_de_venta_por_fardo = producto.unidades_de_venta_por_fardo
  }
  if (producto.etiqueta_bulto !== undefined) {
    updateData.etiqueta_bulto = producto.etiqueta_bulto || null
  }
  // Unidades sueltas por unidad de stock (mig XXX, #950): undefined = no tocar,
  // null = limpiar. Si una barra de regalo abierta quedaría con un bulto
  // completo sin descontar, la base rechaza el cambio con un mensaje que lo dice.
  if (producto.unidades_por_bulto !== undefined) {
    updateData.unidades_por_bulto = enteroOVacio(producto.unidades_por_bulto)
  }
  // Baja lógica: sólo admin (lo hace cumplir un trigger en la base).
  if (producto.activo !== undefined) updateData.activo = producto.activo

  // La ficha manda sólo lo que cambió (#1561, FRG-5): guardarla sin cambios no
  // escribe nada, y un PATCH vacío no es un update. Se devuelve el producto como está.
  if (Object.keys(updateData).length === 0) {
    const actual = await fetchProductoById(id)
    if (!actual) throw new Error('No se pudo actualizar el producto: no existe o no tenés permiso.')
    return actual
  }

  let query = supabase
    .from('productos')
    .update(updateData)
    .eq('id', id)

  // Compare-and-swap sobre el stock. El saldo NO es un campo del form: lo
  // mueven los pedidos del preventista y las compras mientras la ficha está
  // abierta. Sin esta guarda, guardar la ficha lo reescribía con el valor que
  // tenía al abrirla y borraba las ventas del medio — pasó en prod (Taco Pozo,
  // 19/08: 20 unidades vendidas a los ONE BLOCK reaparecieron en stock 29
  // segundos después). Si el saldo ya no es el esperado, el update no matchea
  // ninguna fila y abortamos con un mensaje, en vez de pisar en silencio.
  const conCas = producto.stock !== undefined && producto.stock_esperado !== undefined
  if (conCas) {
    query = query.eq('stock', producto.stock_esperado as number)
  }

  const { data, error } = await query.select(PRODUCTO_COLUMNAS).maybeSingle()

  // Ponerle a un producto el código de otro en una carrera: lo frena el índice único del server.
  if (error && esCodigoDuplicadoDeBase(error)) throw errorCodigoDuplicado(codigoParaGuardar(producto.codigo), null, true)
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que el producto se haya guardado. Revisá antes de reintentar.')
  if (!data) {
    if (conCas) {
      const { data: actual } = await supabase
        .from('productos')
        .select('stock')
        .eq('id', id)
        .maybeSingle()
      if (actual) {
        throw new Error(
          `El stock cambió mientras editabas: ahora hay ${actual.stock} y la ficha ` +
          `tenía ${producto.stock_esperado}. Cerrá la ficha, abrila de nuevo y ` +
          `volvé a cargar el ajuste. No se guardó nada.`
        )
      }
    }
    throw new Error('No se pudo actualizar el producto: no existe o no tenés permiso.')
  }
  const [conCosto] = await conCostos([data as unknown as ProductoDB])
  return conCosto
}

async function deleteProducto(id: string): Promise<void> {
  const { error } = await supabase
    .from('productos')
    .delete()
    .eq('id', id)

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que el producto se haya eliminado. Revisá antes de reintentar.')
}

// Hooks

/**
 * Hook para obtener todos los productos
 */
export function useProductosQuery(opts?: { enabled?: boolean }) {
  const { currentSucursalId } = useSucursal()
  const puedeVerCostos = usePuedeVerCostos()
  return useQuery({
    queryKey: productosKeys.lists(currentSucursalId),
    queryFn: () => fetchProductos(puedeVerCostos),
    enabled: opts?.enabled ?? true,
    staleTime: 10 * 60 * 1000, // 10 minutos - productos cambian poco
  })
}

/**
 * Hook para obtener un producto por ID
 */
export function useProductoQuery(id: string) {
  const { currentSucursalId } = useSucursal()
  const puedeVerCostos = usePuedeVerCostos()
  return useQuery({
    queryKey: productosKeys.detail(currentSucursalId, id),
    queryFn: () => fetchProductoById(id, puedeVerCostos),
    enabled: !!id,
  })
}

/**
 * Hook con los mínimos de venta por producto (mig 147).
 *
 * Devuelve el `MinimosProducto` que consumen `obtenerMOQ`/`validarMOQPedido`.
 * Cambian muy poco, así que comparte el staleTime largo de productos.
 */
export function useMinimosVentaQuery() {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: productosKeys.minimosVenta(currentSucursalId),
    queryFn: fetchMinimosVenta,
    staleTime: 10 * 60 * 1000,
  })
}

/**
 * Hook para crear un producto
 */
export function useCrearProductoMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: (producto: ProductoFormInput) => createProducto(producto, currentSucursalId),
    onSuccess: (newProducto) => {
      // Actualizar cache de lista
      // Sin lista en caché (la consulta había fallado) no se siembra una de una sola fila:
      // quedaba «fresca» 10 minutos y el selector de la compra mostraba un solo producto
      // (gestion-B3): se invalida y se vuelve a leer entera.
      if (queryClient.getQueryData(productosKeys.lists(currentSucursalId)) === undefined) {
        queryClient.invalidateQueries({ queryKey: productosKeys.lists(currentSucursalId) })
      } else {
        queryClient.setQueryData<ProductoDB[]>(productosKeys.lists(currentSucursalId), (old) => {
          if (!old) return old
          return [...old, newProducto].sort((a, b) => a.nombre.localeCompare(b.nombre))
        })
      }
      // Invalidar queries relacionadas
      queryClient.invalidateQueries({ queryKey: productosKeys.minimosVenta(currentSucursalId) })
    },
  })
}

/**
 * Hook para actualizar un producto (con optimistic update)
 */
export function useActualizarProductoMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: updateProducto,
    // Optimistic update
    onMutate: async ({ id, data: producto }) => {
      await queryClient.cancelQueries({ queryKey: productosKeys.lists(currentSucursalId) })

      const previousProductos = queryClient.getQueryData<ProductoDB[]>(productosKeys.lists(currentSucursalId))

      // Aplicar cambios optimistamente. Se filtran las claves `undefined`
      // ("no tocar") para no blanquear el campo en el cache — el caso vivo es
      // `stock`, que la ficha omite cuando el admin no lo editó. Y
      // `stock_esperado` es del protocolo del update, no una columna.
      const cambios = Object.fromEntries(
        Object.entries(producto).filter(([k, v]) => v !== undefined && k !== 'stock_esperado')
      )
      queryClient.setQueryData<ProductoDB[]>(productosKeys.lists(currentSucursalId), (old) => {
        if (!old) return old
        return old.map(p => p.id === id ? { ...p, ...cambios } as ProductoDB : p)
      })

      return { previousProductos }
    },
    onError: (_, __, context) => {
      // Rollback on error
      if (context?.previousProductos) {
        queryClient.setQueryData(productosKeys.lists(currentSucursalId), context.previousProductos)
      }
    },
    onSuccess: (updatedProducto) => {
      // Actualizar cache de detalle con datos reales del servidor
      queryClient.setQueryData(productosKeys.detail(currentSucursalId, updatedProducto.id), updatedProducto)
    },
    onSettled: () => {
      // Revalidar para asegurar consistencia
      queryClient.invalidateQueries({ queryKey: productosKeys.lists(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: productosKeys.minimosVenta(currentSucursalId) })
    },
  })
}

/**
 * Hook para eliminar un producto
 */
export function useEliminarProductoMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: deleteProducto,
    onSuccess: (_, deletedId) => {
      // Remover de cache de detalle
      queryClient.removeQueries({ queryKey: productosKeys.detail(currentSucursalId, deletedId) })
      // Actualizar cache de lista
      queryClient.setQueryData<ProductoDB[]>(productosKeys.lists(currentSucursalId), (old) => {
        if (!old) return []
        return old.filter(p => p.id !== deletedId)
      })
    },
  })
}

// ===========================================================================
// Actualización masiva de precios
// ===========================================================================

export interface ActualizarPreciosMasivoItem {
  producto_id: string
  precio_neto: number | null
  imp_internos: number | null
  precio_final: number | null
}

export interface ActualizarPreciosMasivoResult {
  success: boolean
  actualizados: number
  /** Escalas mayoristas que cambiaron con los productos (#1561, CAT-7). */
  escalas_actualizadas?: number
  errores: string[]
  /** Los que otra operación tenía tomados: se saltearon sin cambiar (#1473). */
  trabados?: ProductoTrabado[]
  /**
   * Las escalas que no se cambiaron aunque entraron todos los productos (#1561): la corrida
   * está hecha y el modal avisa cuáles. Sólo viene si hay alguna.
   */
  escalas_sin_cambiar?: string[]
}

/**
 * El error de una actualización que dejó productos sin cambiar: lleva los trabados
 * para reintentar sólo esos, y los de los lotes que no se llegaron a mandar.
 * `sinConfirmar` son los del lote que falló sin respuesta: pudieron haber cambiado,
 * así que no se vuelven a mandar solos. `actualizados`, los que sí cambiaron: con
 * alguno, el modal saca de la selección todo lo que no sea para reintentar
 * (`seleccionTrasErrorMasivo`).
 */
export type ErrorPreciosMasivo = Error & {
  status?: number
  trabados?: ProductoTrabado[]
  pendientes?: string[]
  sinConfirmar?: string[]
  actualizados?: number
}

/** Lo que recibe el hook: los productos y, si se eligió, las escalas de sus condiciones. */
export interface ActualizarPreciosMasivoInput {
  items: ActualizarPreciosMasivoItem[]
  escalas?: EscalaDeCondicion[]
}

/**
 * Hook que actualiza precios de múltiples productos vía RPC.
 *
 * El RPC `actualizar_precios_masivo` valida `es_admin()` y usa COALESCE
 * para mantener el valor previo si un campo entra `null` en el payload.
 * Sólo toca los productos de la sucursal activa (#1438): el de otra vuelve
 * como error, igual que el que no existe.
 *
 * Desde #1561 (CAT-6) va de a lotes (`armarLotesPreciosMasivo`): uno solo con
 * 30.000 productos se cortaba contra el statement_timeout. Cada lote es su
 * transacción, así que la mutación NO se reintenta sola (`retry: false`):
 * volver a mandar los lotes que ya entraron les aplicaría el porcentaje dos
 * veces. Si un lote falla sin respuesta, se corta ahí y el error dice cuáles no
 * se mandaron (para volver a aplicar sólo esos) y cuáles quedaron sin confirmar.
 */
export function useActualizarPreciosMasivoMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    retry: false,
    mutationFn: async (entrada: ActualizarPreciosMasivoItem[] | ActualizarPreciosMasivoInput): Promise<ActualizarPreciosMasivoResult> => {
      const { items, escalas = [] } = Array.isArray(entrada) ? { items: entrada } : entrada
      const { lotes, descartadas } = armarLotesPreciosMasivo(items, escalas)
      if (lotes.length === 0) lotes.push({ items: [], escalas: [] })
      const total: Required<Omit<ActualizarPreciosMasivoResult, 'escalas_sin_cambiar'>> = {
        success: true, actualizados: 0, escalas_actualizadas: 0, errores: [], trabados: [],
      }
      // Las escalas que no se cambiaron van aparte de los productos (#1561): si todos los
      // productos entraron, la corrida está hecha aunque alguna escala no se haya cambiado.
      const escalasSinCambiar: string[] = descartadas.map(d =>
        `La escala de ${d.cantidadMinima} u. de «${d.grupo}» no se cambió: la condición tiene más de ${TOPE_LOTE_SERVIDOR} productos`)
      // Los de una tanda que respondió sin cuerpo: no se sabe si cambiaron.
      const sinRespuesta: string[] = []
      const conEscalas = (texto: string) => {
        const escalasTexto = mensajeEscalasSinCambiar(escalasSinCambiar)
        return escalasTexto ? `${texto} Además, ${escalasTexto}` : texto
      }

      for (let i = 0; i < lotes.length; i++) {
        const lote = lotes[i]
        const { data, error } = await supabase.rpc('actualizar_precios_masivo', {
          p_productos: lote.items,
          ...(lote.escalas.length > 0 ? { p_escalas: lote.escalas } : {}),
        })
        if (error) {
          const pendientes = lotes.slice(i + 1).flatMap(l => l.items.map(it => String(it.producto_id)))
          const sinConfirmar = [...sinRespuesta, ...lote.items.map(it => String(it.producto_id))]
          if (i === 0) {
            const e = errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que los precios se hayan actualizado. Revisá antes de reintentar.')
            // Si el servidor contestó con un error, la tanda se deshizo entera y no cambió
            // nada: la selección queda como estaba. Sin respuesta (o con un 5xx del gateway)
            // la tanda pudo haber entrado: sale de la selección como la de más abajo, y
            // quedan sólo las que no se mandaron.
            const enDuda = e.sinServidor || /^HTTP_5/.test(String(e.code ?? ''))
            if (enDuda && pendientes.length > 0) e.message += ` Quedaron seleccionados los ${pendientes.length} que no se llegaron a mandar.`
            throw Object.assign(e, enDuda ? { trabados: [], pendientes, sinConfirmar, actualizados: 0 } : {}) as ErrorPreciosMasivo
          }
          throw Object.assign(
            errorDeConflicto(conEscalas(
              `Se actualizaron ${total.actualizados} producto(s) en ${i} de ${lotes.length} tandas. `
              + `La tanda ${i + 1} (${lote.items.length} productos) no se pudo confirmar: revisá esos precios antes de volver a aplicarles el porcentaje.`
              + (pendientes.length > 0 ? ` Quedaron seleccionados los ${pendientes.length} que no se llegaron a mandar.` : '')
            )),
            { trabados: total.trabados, pendientes, sinConfirmar, actualizados: total.actualizados },
          ) as ErrorPreciosMasivo
        }
        const result = data as ActualizarPreciosMasivoResult | null
        if (!result) {
          total.success = false
          total.errores.push('Error actualizando precios')
          sinRespuesta.push(...lote.items.map(it => String(it.producto_id)))
          continue
        }
        const errores = (result.errores ?? []).filter((e): e is string => !!e)
        const deEscala = errores.filter(esErrorDeEscala)
        // El `success` del server es «sin ningún error», también de escala: un lote cuyos
        // únicos errores son de escalas entró entero.
        if (result.success === false && errores.length === 0) total.success = false
        total.actualizados += result.actualizados ?? 0
        total.escalas_actualizadas += result.escalas_actualizadas ?? 0
        total.errores.push(...errores.filter(e => !esErrorDeEscala(e)))
        escalasSinCambiar.push(...deEscala)
        total.trabados.push(...(result.trabados ?? []))
      }

      if (!total.success || total.errores.length > 0) {
        // El servidor ya respondió: reintentar da los mismos errores. Un trabado sí se
        // puede reintentar, pero sólo él: el resto ya cambió, y volver a mandar el
        // lote aplicaría el porcentaje dos veces. Por eso viaja en el error.
        throw Object.assign(
          errorDeConflicto(mensajeErrorPreciosMasivo({ ...total, escalas: escalasSinCambiar })),
          total.trabados.length ? { trabados: total.trabados } : {},
          { actualizados: total.actualizados },
          sinRespuesta.length ? { sinConfirmar: sinRespuesta } : {},
        ) as ErrorPreciosMasivo
      }
      return escalasSinCambiar.length > 0 ? { ...total, escalas_sin_cambiar: escalasSinCambiar } : total
    },
    // También con errores: el RPC no es todo o nada, y los que pudo ya cambiaron.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: productosKeys.lists(currentSucursalId) })
      // Las escalas son de las condiciones mayoristas (CAT-7).
      queryClient.invalidateQueries({ queryKey: ['grupos_precio', currentSucursalId] })
    },
  })
}

// ===========================================================================
// Carga masiva del mínimo de venta por categoría (mig 147)
// ===========================================================================

export interface ActualizarVentaDeAMasivoInput {
  /** Categoría destino (`categorias.id`). */
  categoriaId: string
  /** El paso (2 o más), o null para volver a «de a una». */
  paso: number | null
}

/**
 * Carga la venta de a N a todos los productos de una categoría (#1774, D3) vía el RPC
 * `actualizar_venta_de_a_masivo` (admin/encargado, sucursal activa). Si algún mínimo no quedaría
 * múltiplo del paso (D1), la base no aplica nada y dice cuáles.
 */
export function useActualizarVentaDeAMasivoMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: async ({ categoriaId, paso }: ActualizarVentaDeAMasivoInput): Promise<ActualizarMinimoVentaMasivoResult> => {
      const { data, error } = await supabase.rpc('actualizar_venta_de_a_masivo', {
        p_categoria_id: categoriaId,
        p_paso: paso ?? 0,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que la venta de a N se haya aplicado. Revisá antes de reintentar.')
      const result = data as ActualizarMinimoVentaMasivoResult | null
      if (!result || result.success === false) {
        throw new Error('No se pudo aplicar la venta de a N')
      }
      return result
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: productosKeys.lists(currentSucursalId) })
    },
  })
}

export interface ActualizarMinimoVentaMasivoInput {
  /** Categoría destino (`categorias.id`). */
  categoriaId: string
  /** Mínimo a aplicar, o null para quitarlo. */
  cantidad: number | null
}

export interface ActualizarMinimoVentaMasivoResult {
  success: boolean
  actualizados: number
}

/**
 * Aplica un mínimo de venta a todos los productos de una categoría vía el RPC
 * `actualizar_minimo_venta_masivo` (admin/encargado; la DB revalida el rol y
 * acota a la sucursal activa).
 */
export function useActualizarMinimoVentaMasivoMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: async ({ categoriaId, cantidad }: ActualizarMinimoVentaMasivoInput): Promise<ActualizarMinimoVentaMasivoResult> => {
      const { data, error } = await supabase.rpc('actualizar_minimo_venta_masivo', {
        p_categoria_id: categoriaId,
        p_cantidad: cantidad,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar que el mínimo de venta se haya aplicado. Revisá antes de reintentar.')
      const result = data as ActualizarMinimoVentaMasivoResult | null
      if (!result || result.success === false) {
        throw new Error('No se pudo aplicar el mínimo de venta')
      }
      return result
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: productosKeys.lists(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: productosKeys.minimosVenta(currentSucursalId) })
    },
  })
}
