/**
 * Hook para consultar si la rendicion de un dia/sucursal ya esta cerrada
 * (confirmada o resuelta). Lo usa ModalPagosMasivos para bloquear al
 * encargado cuando intenta registrar pagos a una fecha cuya rendicion
 * ya fue confirmada.
 *
 * El RPC `rendicion_dia_cerrada` se define en migracion 039.
 *
 * D6 (T5, decisión del dueño 26/11): con `cobradoPor`, la rendición de quien cobra (confirmar la de un
 * chofer no traba los cobros de los demás). Sin él, la de cualquiera de la sucursal, como antes.
 */
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { useSucursal } from '../../contexts/SucursalContext'

export const rendicionCerradaKeys = {
  all: ['rendicion_dia_cerrada'] as const,
  forDate: (sucursalId: number | null, fecha: string, cobradoPor: string | null = null) =>
    [...rendicionCerradaKeys.all, sucursalId, fecha, cobradoPor] as const,
}

async function fetchRendicionCerrada(fecha: string, sucursalId: number | null, cobradoPor: string | null): Promise<boolean> {
  if (!fecha || sucursalId == null) return false
  const { data, error } = await supabase.rpc('rendicion_dia_cerrada', {
    p_fecha: fecha,
    p_sucursal_id: sucursalId,
    ...(cobradoPor ? { p_cobrado_por: cobradoPor } : {}),
  })
  if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo verificar si la rendición está cerrada. Revisá la señal e intentá de nuevo.')
  // Sólo un `true` cierra: con otra cosa no se frena un cobro que el server puede aceptar.
  return data === true
}

/**
 * D8 (T5): si el control de ese chofer ese día ya está cerrado: confirmado, resuelto o en
 * disconformidad (`control_rendicion_cerrado`, lo que mira el server antes de una entrega). Una
 * entrega a ese día se rechaza: el modal lo avisa antes.
 */
export function useControlRendicionCerradoQuery(
  transportistaId: string | null | undefined,
  fecha: string | null | undefined,
  enabled = true,
) {
  const { currentSucursalId } = useSucursal()
  return useQuery({
    queryKey: [...rendicionCerradaKeys.all, 'control', currentSucursalId, transportistaId ?? null, fecha ?? ''] as const,
    queryFn: async (): Promise<boolean> => {
      const { data, error } = await supabase.rpc('control_rendicion_cerrado', {
        p_transportista_id: transportistaId,
        p_sucursal_id: currentSucursalId,
        p_fecha: fecha,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo verificar si la rendición de ese chofer está cerrada. Revisá la señal e intentá de nuevo.')
      return data === true
    },
    enabled: enabled && !!transportistaId && !!fecha && currentSucursalId != null,
    staleTime: 30 * 1000,
    // Reabrir o cerrar esa caja en otra pantalla (o en otra PC) tiene que verse al abrir la ventana.
    refetchOnMount: 'always',
  })
}

export function useRendicionCerradaQuery(fecha: string | null | undefined, enabled = true, cobradoPor?: string | null) {
  const { currentSucursalId } = useSucursal()
  const fechaSafe = fecha || ''
  const quien = cobradoPor || null
  return useQuery({
    queryKey: rendicionCerradaKeys.forDate(currentSucursalId, fechaSafe, quien),
    queryFn: () => fetchRendicionCerrada(fechaSafe, currentSucursalId, quien),
    enabled: enabled && !!fechaSafe && currentSucursalId != null,
    staleTime: 30 * 1000,
    // Reabrir o cerrar esa caja en otra pantalla (o en otra PC) tiene que verse al abrir la ventana.
    refetchOnMount: 'always',
  })
}
