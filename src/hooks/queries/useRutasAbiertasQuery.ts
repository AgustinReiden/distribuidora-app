/**
 * Las rutas de días anteriores que quedaron abiertas en la sucursal (admin y encargado).
 *
 * Una sola consulta para todas: rutas, paradas, boletas y clientes en el mismo select. La clave
 * cuelga de `pedidosKeys.all` para que marcar una entrega la refresque sin invalidarla aparte.
 */
import { useCallback } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { useSucursal } from '../../contexts/SucursalContext'
import { fechaLocalISO } from '../../utils/formatters'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { rutasQueQuedaronAbiertas, type FilaRutaEnCurso, type RutaAbierta } from '../../utils/rutaAbierta'
import { pedidosKeys } from './usePedidosQuery'
import { pedidosTrabadosKey } from './usePedidosTrabadosQuery'

/** Los embeds, como los pide `RECORRIDO_SELECT`: hay más de una relación con `perfiles`. */
export const RUTAS_ABIERTAS_SELECT = `id, fecha,
  transportista:perfiles!transportista_id(id, nombre),
  recorrido_pedidos(id, orden_entrega, estado_entrega,
    pedido:pedidos(id, cliente_id, estado, estado_pago, canal, tipo_factura, total, monto_pagado, transportista_id,
      cliente:clientes(nombre_fantasia, razon_social)))`

async function fetchRutasAbiertas(sucursalId: number): Promise<RutaAbierta[]> {
  const hoy = fechaLocalISO()
  const { data, error } = await supabase
    .from('recorridos')
    .select(RUTAS_ABIERTAS_SELECT)
    .eq('sucursal_id', sucursalId)
    .eq('estado', 'en_curso')
    .lt('fecha', hoy)

  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo revisar si quedó alguna ruta abierta.')

  return rutasQueQuedaronAbiertas((data ?? []) as unknown as FilaRutaEnCurso[], hoy)
}

const claveDe = (sucursalId: number | null) => [...pedidosKeys.all(sucursalId), 'rutas-abiertas'] as const

export function useRutasAbiertasQuery(enabled: boolean) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: claveDe(currentSucursalId),
    queryFn: () => fetchRutasAbiertas(currentSucursalId as number),
    enabled: enabled && currentSucursalId != null,
    // El chofer marca desde su teléfono: sin esto una pestaña abierta seguiría pidiendo lo ya marcado.
    refetchInterval: 5 * 60 * 1000,
    // El intervalo no corre con la pestaña atrás: al volver mostraría lo de hace horas.
    refetchOnWindowFocus: 'always',
  })
}

/**
 * Lee las rutas abiertas en el momento y deja el aviso al día. También los trabados: una boleta que
 * sale de su ruta deja de filtrarse ahí, y sin releerlos aparecería como trabada. Va directo a la base y no por el
 * `refetch` de la consulta: sin señal ése queda en pausa, y la ventana se abriría sola al volver.
 */
export function useReleerRutasAbiertas(): () => Promise<RutaAbierta[]> {
  const { currentSucursalId } = useSucursal()
  const queryClient = useQueryClient()
  return useCallback(async () => {
    const rutas = await fetchRutasAbiertas(currentSucursalId as number)
    queryClient.setQueryData(claveDe(currentSucursalId), rutas)
    void queryClient.invalidateQueries({ queryKey: pedidosTrabadosKey(currentSucursalId) })
    return rutas
  }, [currentSucursalId, queryClient])
}
