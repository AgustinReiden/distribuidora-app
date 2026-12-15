/**
 * Hook que integra Supabase Realtime con TanStack Query
 *
 * Cuando otro usuario modifica pedidos o productos, este hook
 * invalida los queries correspondientes para que TanStack Query
 * los re-fetche automáticamente.
 *
 * - pedidos y pedido_items, cualquier evento → invalida `pedidosKeys.all()` y la
 *   ruta del chofer (`recorrido-activo`, #1549): es lo que la oficina cambia
 *   (cancela, arma una parada, edita un total) y el chofer no se enteraba hasta
 *   su próxima acción
 * - productos UPDATE → invalida productos (coarse, es suficiente)
 * - al reconectar un canal → además de lo suyo, clientes y pagos (ver
 *   `invalidateTrasReconexion`). Nunca por eventos: ninguna tabla de esas dos
 *   tiene canal, y sumarlas a cada evento deshace lo de #1347.
 *
 * OJO (INF-1, tanda 6 de #1603): la publicación `supabase_realtime` de producción tiene UNA
 * sola tabla, `pedidos` (lo vigila `scripts/check-realtime.mjs`; `productos` y `pedido_items`
 * quedan afuera a propósito por el costo). Los canales de `pedido_items` y de `productos` de
 * acá abajo suscriben bien pero NUNCA reciben un evento: se dejan como están (sacarlos no
 * arregla nada y, si algún día se publican esas tablas, ya funcionan), pero no hay que
 * confiar en ellos para que el stock se refresque. Lo que sí lo refresca es
 * `PedidosContainer`: al abrir «Nuevo pedido» o la edición relee el catálogo si su copia tiene
 * más de un minuto (`catalogoDebeRelerse`).
 *
 * Usa debounce de 300ms para agrupar cambios rápidos (ej: batch de stock).
 *
 * Lo que ya se leyó después del commit de los eventos no se vuelve a pedir: el
 * eco de la mutación propia, que ya recargó la lista, no la recarga otra vez
 * (ver `ecoRealtimePedidos.ts`).
 */
import { useRef, useCallback, useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useRealtimeSubscription } from './useRealtimeSubscription'
import { useSucursal } from '../contexts/SucursalContext'
import { pedidosKeys } from './queries/usePedidosQuery'
import { productosKeys } from './queries/useProductosQuery'
import { clientesKeys } from './queries/useClientesQuery'
import { recorridoActivoKeys } from './queries/useRecorridoActivoQuery'
import { anotarLlegada, commitDe, yaVeElCommit } from '../lib/ecoRealtimePedidos'

interface UseRealtimeInvalidationOptions {
  /** Si está habilitado (desactivar cuando offline) */
  enabled?: boolean
  /** Delay de debounce en ms (default: 300) */
  debounceMs?: number
}

export function useRealtimeInvalidation({
  enabled = true,
  debounceMs = 300
}: UseRealtimeInvalidationOptions = {}) {
  const queryClient = useQueryClient()
  const { currentSucursalId } = useSucursal()

  const pedidosListTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const productosTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const reconexionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Invalida pedidosKeys.all(): pedidosKeys.lists() y .detail() son keys que
  // ninguna query lee (la pantalla usa `paginated` y `stats`, ambas hijas de
  // `.all()`), así que invalidarlas no refrescaba nada — el realtime de
  // pedidos no actualizaba la pantalla ante cambios de otro usuario (#524).
  //
  // Un timer para todo a propósito: como todo termina invalidando `.all()`, un
  // timer por pedido no agrupaba nada. Armar un reparto cambia decenas de
  // pedidos en un segundo, y eran decenas de recargas de todos los pedidos en
  // cada pantalla abierta (~180 consultas en 5 s, la lista a 5 s). El lote junta
  // el commit de cada evento (null: una reconexión o un evento sin commit, que
  // invalidan todo).
  const lotePedidosRef = useRef<(number | null)[]>([])

  const programarPedidos = useCallback((commit: number | null) => {
    if (!enabled) return
    lotePedidosRef.current.push(commit)
    if (pedidosListTimerRef.current) {
      clearTimeout(pedidosListTimerRef.current)
    }
    pedidosListTimerRef.current = setTimeout(() => {
      const lote = lotePedidosRef.current
      lotePedidosRef.current = []
      pedidosListTimerRef.current = null
      // La consulta que ya leyó después del commit más reciente del lote lo ve:
      // no se vuelve a pedir (el eco de la mutación propia). Con un evento sin
      // commit, todo.
      const commits = lote.filter((c): c is number => c !== null)
      const predicate = lote.length > 0 && commits.length === lote.length
        ? (q: Parameters<typeof yaVeElCommit>[0]) => !yaVeElCommit(q, Math.max(...commits))
        : undefined
      queryClient.invalidateQueries({
        queryKey: pedidosKeys.all(currentSucursalId),
        ...(predicate ? { predicate } : {}),
      })
      // La pantalla del chofer no lee de `pedidos` sino de su ruta (#1549). Sólo
      // se refetchea si está montada (es una query activa); si no, queda marcada
      // vieja. Mismo timer que la lista: una ráfaga sigue siendo una sola recarga.
      queryClient.invalidateQueries({
        queryKey: recorridoActivoKeys.sucursal(currentSucursalId),
        ...(predicate ? { predicate } : {}),
      })
    }, debounceMs)
  }, [queryClient, debounceMs, enabled, currentSucursalId])

  const invalidatePedidosList = useCallback(() => {
    programarPedidos(null)
  }, [programarPedidos])

  // Desde afuera no hay commit: invalida todo.
  const invalidatePedido = useCallback((_pedidoId: string) => {
    programarPedidos(null)
  }, [programarPedidos])

  // Un evento de realtime: su commit da una cota del desfase de los relojes y
  // entra al lote.
  const programarEvento = useCallback((payload: unknown) => {
    const commit = commitDe(payload)
    if (commit !== null) anotarLlegada(commit)
    programarPedidos(commit)
  }, [programarPedidos])

  const invalidateProductos = useCallback(() => {
    if (!enabled) return
    if (productosTimerRef.current) {
      clearTimeout(productosTimerRef.current)
    }
    productosTimerRef.current = setTimeout(() => {
      queryClient.invalidateQueries({
        queryKey: productosKeys.all(currentSucursalId)
      })
      productosTimerRef.current = null
    }, debounceMs)
  }, [queryClient, debounceMs, enabled, currentSucursalId])

  // Clientes y pagos no tienen canal: cuando un canal vuelve de un corte no hay
  // forma de saber qué cambió ahí, y con el staleTime de 5 minutos el saldo y
  // los cobros se seguían viendo como antes del corte (#1305). Es sólo para la
  // reconexión: los eventos de pedidos no pasan por acá. Timer propio y
  // compartido a propósito: los tres canales vuelven casi juntos, y una sola
  // invalidación alcanza (mismo criterio que `invalidatePedidosList`, #1347).
  // Lo que depende de los cobros y vive en TanStack es el saldo: los deudores en
  // mora (`['deudores-mora']`, el mismo prefijo que invalida
  // `useImputarCreditoMutation`). Ninguna consulta usa `['pagos']` (1563-b4).
  const invalidateTrasReconexion = useCallback(() => {
    if (!enabled) return
    if (reconexionTimerRef.current) {
      clearTimeout(reconexionTimerRef.current)
    }
    reconexionTimerRef.current = setTimeout(() => {
      queryClient.invalidateQueries({ queryKey: clientesKeys.all(currentSucursalId) })
      queryClient.invalidateQueries({ queryKey: ['deudores-mora'] })
      reconexionTimerRef.current = null
    }, debounceMs)
  }, [queryClient, debounceMs, enabled, currentSucursalId])

  const alReconectarPedidos = useCallback(() => {
    invalidatePedidosList()
    invalidateTrasReconexion()
  }, [invalidatePedidosList, invalidateTrasReconexion])

  const alReconectarProductos = useCallback(() => {
    invalidateProductos()
    invalidateTrasReconexion()
  }, [invalidateProductos, invalidateTrasReconexion])

  // Handler para eventos de pedidos y de pedido_items: cualquier evento cambia
  // la lista o un total. Un evento desconocido o sin commit invalida todo.
  const handlePedidosEvent = useCallback((payload: unknown) => {
    programarEvento(payload)
  }, [programarEvento])

  const handlePedidoItemsEvent = handlePedidosEvent

  // Handler para productos — granularidad coarse es suficiente
  const handleProductosEvent = useCallback(() => {
    invalidateProductos()
  }, [invalidateProductos])

  // Limpiar timers de debounce al desmontar para prevenir memory leaks
  useEffect(() => {
    return () => {
      if (pedidosListTimerRef.current) {
        clearTimeout(pedidosListTimerRef.current)
      }
      if (productosTimerRef.current) {
        clearTimeout(productosTimerRef.current)
      }
      if (reconexionTimerRef.current) {
        clearTimeout(reconexionTimerRef.current)
      }
    }
  }, [])

  // `onReconnect`: lo que cambió mientras el canal estuvo caído no llega como
  // evento (#1265). Con staleTime de 5 minutos, sin esto se seguía viendo el
  // stock y los pedidos de antes del corte.
  const { status: pedidosStatus } = useRealtimeSubscription({
    table: 'pedidos',
    event: '*',
    onEvent: handlePedidosEvent,
    onReconnect: alReconectarPedidos,
    enabled
  })

  const { status: pedidoItemsStatus } = useRealtimeSubscription({
    table: 'pedido_items',
    event: '*',
    onEvent: handlePedidoItemsEvent,
    onReconnect: alReconectarPedidos,
    enabled
  })

  const { status: productosStatus } = useRealtimeSubscription({
    table: 'productos',
    event: 'UPDATE',
    onEvent: handleProductosEvent,
    onReconnect: alReconectarProductos,
    enabled
  })

  return {
    pedidosStatus,
    pedidoItemsStatus,
    productosStatus,
    isConnected:
      pedidosStatus === 'SUBSCRIBED' &&
      pedidoItemsStatus === 'SUBSCRIBED' &&
      productosStatus === 'SUBSCRIBED',
    // Invalidadores granulares expuestos para uso externo / testing
    invalidatePedido,
    invalidatePedidosList,
    invalidateProductos,
  }
}
