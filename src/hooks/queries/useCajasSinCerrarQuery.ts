/**
 * Cuántas cajas lleva sin cerrar la sucursal activa, desde el día en que empezó a cerrarlas. La cuenta la
 * hace el server (`cajas_sin_cerrar`), que sólo la da a admin y encargado.
 */
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { useSucursal } from '../../contexts/SucursalContext'
import { leerCajasSinCerrar, type CajasSinCerrar } from '../../utils/cajasSinCerrar'

/** PostgREST: la función no existe (una base de antes de la migración). Sin aviso, y sin reintentar. */
const FUNCION_INEXISTENTE = 'PGRST202'

export const cajasSinCerrarKeys = {
  all: (sucursalId: number | null) => ['cajas-sin-cerrar', sucursalId] as const,
}

/**
 * Con `activa` en false no pregunta: la cuenta recorre toda la historia de cobros de la sucursal, y sin
 * fecha de arranque el resultado es siempre «nada que avisar».
 */
export function useCajasSinCerrarQuery(activa = true) {
  const { currentSucursalId } = useSucursal()
  return useQuery<CajasSinCerrar | null>({
    queryKey: cajasSinCerrarKeys.all(currentSucursalId),
    enabled: activa && currentSucursalId != null,
    // Es un aviso de más: si no se pudo contar, no avisa, y tampoco molesta con un error.
    meta: { silentError: true },
    queryFn: async () => {
      const { data, error } = await supabase.rpc('cajas_sin_cerrar')
      if (error?.code === FUNCION_INEXISTENTE) return null
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo ver si hay cajas sin cerrar.')
      return leerCajasSinCerrar(data)
    },
  })
}
