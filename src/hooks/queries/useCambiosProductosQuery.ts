/**
 * TanStack Query hooks para Cambios de Productos cliente↔depósito
 *
 * Llama a la RPC atómica registrar_cambio_producto que:
 *   - Suma stock al producto devuelto
 *   - Resta stock al producto entregado
 *   - Guarda la diferencia de precio, que es informativa: no toca saldo_cuenta
 *   - Inserta el registro en cambios_productos
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { useSucursal } from '../../contexts/SucursalContext'
import { productosKeys } from './useProductosQuery'
import { clientesKeys } from './useClientesQuery'
import { useRequestIdEstable } from '../useRequestIdEstable'

export const cambiosProductosKeys = {
  all: (sucursalId: number | null) => ['cambios_productos', sucursalId] as const,
  lists: (sucursalId: number | null) => [...cambiosProductosKeys.all(sucursalId), 'list'] as const,
  // Debajo de `lists`: las mutaciones que ya la invalidan refrescan también la ficha.
  byCliente: (sucursalId: number | null, clienteId: string) =>
    [...cambiosProductosKeys.lists(sucursalId), 'cliente', clienteId] as const,
}

// ============================================================================
// Canjes de un cliente, para su ficha (#1370)
// ============================================================================

// Dos FKs a productos (lo devuelto y lo entregado): cada embed va con su hint, o
// PGRST201 rompe la consulta entera (CLAUDE.md, trampa 5). De productos, sólo el
// nombre: un `*` sobre productos falla para todos (#974).
const CAMBIOS_CLIENTE_SELECT = 'id, created_at, motivo, observaciones, '
  + 'cantidad_devuelta, precio_devuelto, cantidad_entregada, precio_entregado, diferencia_monto, '
  + 'producto_devuelto:productos!cambios_productos_producto_devuelto_id_fkey(nombre), '
  + 'producto_entregado:productos!cambios_productos_producto_entregado_id_fkey(nombre)'

export interface CambioProductoCliente {
  id: number
  created_at: string
  motivo: string | null
  observaciones: string | null
  cantidad_devuelta: number
  precio_devuelto: number
  cantidad_entregada: number
  precio_entregado: number
  /** Entregado menos devuelto. Informativa: no toca saldo_cuenta (#1329). */
  diferencia_monto: number
  producto_devuelto: { nombre: string } | null
  producto_entregado: { nombre: string } | null
}

async function fetchCambiosCliente(clienteId: string): Promise<CambioProductoCliente[]> {
  const { data, error } = await supabase
    .from('cambios_productos')
    .select(CAMBIOS_CLIENTE_SELECT)
    .eq('cliente_id', clienteId)
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudieron cargar los canjes. Revisá la señal e intentá de nuevo.')
  return (data || []) as unknown as CambioProductoCliente[]
}

/** Canjes del cliente. RLS: sólo admin y encargado de la sucursal los leen. */
export function useCambiosProductosClienteQuery(clienteId: string | undefined, enabled = true) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: cambiosProductosKeys.byCliente(currentSucursalId, clienteId || ''),
    queryFn: () => fetchCambiosCliente(clienteId!),
    enabled: !!clienteId && enabled,
    staleTime: 60 * 1000,
  })
}

export interface RegistrarCambioInput {
  clienteId: string
  productoDevueltoId: string
  cantidadDevuelta: number
  productoEntregadoId: string
  cantidadEntregada: number
  observaciones?: string
  /** Motivo del cambio (vencimiento/rotura/mal_estado → no reingresa el devuelto). */
  motivo?: 'vencimiento' | 'rotura' | 'mal_estado' | 'erroneo' | 'otro'
}

async function registrarCambio(input: RegistrarCambioInput, clave: string): Promise<number> {
  const { data, error } = await supabase.rpc('registrar_cambio_producto', {
    p_cliente_id: Number(input.clienteId),
    p_producto_devuelto_id: Number(input.productoDevueltoId),
    p_cantidad_devuelta: input.cantidadDevuelta,
    p_producto_entregado_id: Number(input.productoEntregadoId),
    p_cantidad_entregada: input.cantidadEntregada,
    p_observaciones: input.observaciones || null,
    p_motivo: input.motivo || 'erroneo',
    p_clave: clave,
  })

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar el cambio de productos. Revisá el stock antes de reintentar.')
  return data as number
}

/**
 * Hook para registrar un cambio de productos.
 * Invalida cache de productos (stock) y clientes.
 */
export function useRegistrarCambioProductoMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()
  // Rut-B8 (ola 3, T3 de #1677): el canje lleva una clave estable por contenido
  // (altas_por_clave en el server). Un doble toque, o reintentar lo mismo tras perder la
  // respuesta, devuelve el canje del primer intento en vez de mover el stock otra vez.
  const claveCanje = useRequestIdEstable()

  return useMutation({
    mutationFn: async (input: RegistrarCambioInput): Promise<number> => {
      // La sucursal entra en la huella: la clave del server es de la sucursal del canje.
      const huella = `${currentSucursalId ?? ''}|${JSON.stringify(input)}`
      const id = await registrarCambio(input, claveCanje(huella))
      // Salió bien: el próximo canje igual (el mismo cliente que vuelve a devolver lo mismo
      // otro día) es otro canje, con otra clave. Tras un error la clave sobrevive para el
      // reintento.
      claveCanje.olvidar([huella])
      return id
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: productosKeys.lists(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: clientesKeys.listsPrefix(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: cambiosProductosKeys.lists(currentSucursalId) })
    },
  })
}

// ============================================================================
// Cambio como PARADA del recorrido (mig 089)
// ============================================================================

/**
 * Crea un pedido especial canal='cambio' (total 0) + su detalle en
 * recorrido_cambios para sumarlo como parada del recorrido. NO ajusta
 * stock/saldo todavía (eso ocurre al completar la parada). Devuelve el
 * pedido_id creado.
 */
async function crearPedidoCambioEnRuta(input: RegistrarCambioInput, clave: string): Promise<number> {
  const { data, error } = await supabase.rpc('crear_pedido_cambio_en_ruta', {
    p_cliente_id: Number(input.clienteId),
    p_producto_devuelto_id: Number(input.productoDevueltoId),
    p_cantidad_devuelta: input.cantidadDevuelta,
    p_producto_entregado_id: Number(input.productoEntregadoId),
    p_cantidad_entregada: input.cantidadEntregada,
    p_observaciones: input.observaciones || null,
    p_motivo: input.motivo || 'erroneo',
    p_clave: clave,
  })

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar la parada de cambio. Revisá el recorrido antes de reintentar.')
  return data as number
}

/**
 * Hook para crear una parada de cambio. Solo invalida pedidos (la parada
 * aparece en el pool rutable); stock/saldo no se tocan hasta completarla.
 *
 * #1677: lleva la clave del formulario, como el canje inmediato (Rut-B8): un doble
 * toque, o reintentar lo mismo tras perder la respuesta, devuelve la comanda del
 * primer intento en vez de crear otra.
 */
export function useCrearPedidoCambioEnRutaMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()
  const claveComanda = useRequestIdEstable()

  return useMutation({
    mutationFn: async (input: RegistrarCambioInput): Promise<number> => {
      const huella = `${currentSucursalId ?? ''}|${JSON.stringify(input)}`
      const id = await crearPedidoCambioEnRuta(input, claveComanda(huella))
      claveComanda.olvidar([huella])
      return id
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['pedidos'] })
    },
  })
}

export interface CompletarCambioParadaInput {
  pedidoId: string
  /**
   * El chofer de la entrega: el del pedido, o el que se elige al confirmar si el pedido no
   * tiene. Su rendición de `fecha` se mira (#1343). Con el elegido, la entrega sale a su nombre.
   */
  transportistaId: string | null
  /** La entrega se retira en el depósito (sin chofer). */
  retiroDeposito?: boolean
  /** El día de la entrega, `YYYY-MM-DD`. */
  fecha: string
}

/**
 * Completa la parada de un canje: aplica el cambio (suma el devuelto, resta el
 * entregado, inserta cambios_productos) y marca el pedido entregado, en UNA llamada
 * (#1677). Antes eran dos (aplicar_cambio_de_parada y el PATCH de la entrega) y si la
 * segunda no llegaba el canje quedaba aplicado sin entregar. Idempotente en el
 * backend: reintentar no vuelve a mover el stock. Devuelve el cambio_producto_id.
 *
 * #1343: el server rechaza si la rendición de ese chofer y día ya fue controlada
 * (42501) o se está confirmando (40001), sin mover el stock.
 */
async function completarCambioDeParada(input: CompletarCambioParadaInput): Promise<number | null> {
  const { data, error } = await supabase.rpc('completar_cambio_de_parada', {
    p_pedido_id: Number(input.pedidoId),
    p_transportista_id: input.retiroDeposito ? null : input.transportistaId,
    p_fecha: input.fecha,
    p_retiro_deposito: input.retiroDeposito ?? false,
  })

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo confirmar el cambio de la parada. Revisá el stock antes de reintentar.')
  return (data as number | null) ?? null
}

/**
 * Hook para completar el canje de una parada. Invalida productos (stock),
 * clientes, canjes, la ruta activa del chofer, la hoja de ruta y pedidos.
 */
export function useCompletarCambioParadaMutation() {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  return useMutation({
    mutationFn: completarCambioDeParada,
    // onSettled y no onSuccess: con la respuesta perdida el canje puede haber quedado
    // hecho, y la pantalla tiene que mostrarlo.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: productosKeys.lists(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: clientesKeys.listsPrefix(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: cambiosProductosKeys.lists(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: ['recorrido-activo'] })
      queryClient.invalidateQueries({ queryKey: ['recorridos-hoja-ruta'] })
      queryClient.invalidateQueries({ queryKey: ['pedidos'] })
    },
  })
}
