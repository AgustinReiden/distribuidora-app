/**
 * Las cajas que ya se contaron y todavía no se cerraron (`conteos_de_caja`): con «primero se cuenta y después
 * se ve», son las sin cerrar que se pueden ver, y reabrir la ventana de cierre no pide contar de nuevo.
 */
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { claveRendicion } from '../../utils/rendicionGastos'
import type { ConteoDeCaja } from '../../types'

export const conteosDeCajaKeys = {
  all: (sucursalId: number | null) => ['conteos-de-caja', sucursalId] as const,
}

/** Por `claveRendicion`. Mientras no contesta, o si falla, ninguna está contada: no se muestra de más. */
export function useConteosDeCajaQuery(sucursalId: number | null, desde: string, hasta: string, activa: boolean): ReadonlyMap<string, ConteoDeCaja> {
  const { data } = useQuery({
    queryKey: [...conteosDeCajaKeys.all(sucursalId), desde, hasta] as const,
    enabled: activa && !!desde && !!hasta,
    queryFn: async () => {
      const { data: filas, error } = await supabase.rpc('conteos_de_caja', { p_desde: desde, p_hasta: hasta })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo saber qué cajas ya se contaron. Revisá la señal e intentá de nuevo.')
      return new Map(((filas ?? []) as Record<string, unknown>[]).map(f => [
        claveRendicion(String(f.transportista_id), String(f.fecha)),
        { contado: Number(f.contado), contado_primero: Number(f.contado_primero) },
      ] as const))
    },
  })
  return data ?? SIN_CONTEOS
}

const SIN_CONTEOS: ReadonlyMap<string, ConteoDeCaja> = new Map()
