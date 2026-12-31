/**
 * Lo que un admin hace con otro usuario además de editar su ficha: ponerle una clave provisoria, darlo de alta
 * y ver en qué sucursales trabaja.
 *
 * La clave vuelve por el valor de la función y no por una mutación de TanStack Query, que la dejaría en su
 * caché después de cerrar el diálogo.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { supabase } from '../supabase/base'
import { errorDeSupabase } from '../../utils/errorDeSupabase'
import { motivoDeErrorDeFuncion } from '../../utils/errorDeFuncion'

async function pedirClave(funcion: string, body: Record<string, unknown>, siFalla: string): Promise<string> {
  const { data, error } = await supabase.functions.invoke(funcion, { body })
  if (error) throw new Error(await motivoDeErrorDeFuncion(error, siFalla))
  const { clave } = (data ?? {}) as { clave?: unknown }
  if (typeof clave !== 'string' || !clave) throw new Error(siFalla)
  return clave
}

export function ponerClaveProvisoria(usuarioId: string): Promise<string> {
  return pedirClave('clave-provisoria', { usuario_id: usuarioId },
    'No se pudo confirmar si la clave cambió. Volvé a ponerla: vale la última.')
}

/** Después de un alta o de una clave: la lista y los selectores que salen de los usuarios. */
export function useReleerUsuarios(): () => void {
  const queryClient = useQueryClient()
  return () => { void queryClient.invalidateQueries({ queryKey: ['usuarios'] }) }
}

export interface AltaUsuario {
  nombre: string
  email: string
  rol: string
  sucursal_id: number
}

export function darDeAltaUsuario(datos: AltaUsuario): Promise<string> {
  return pedirClave('alta-usuario', { ...datos },
    'No se pudo confirmar el alta. Fijate si ya está en la lista: si está, ponele una clave provisoria; si no, probá de nuevo.')
}

export interface SucursalesDeUsuario {
  ids: number[]
  porDefecto: number | null
}

export function useSucursalesDeUsuarioQuery(usuarioId: string) {
  return useQuery({
    // Sin la sucursal activa en la clave: son las de la persona, las mire quien las mire.
    queryKey: ['usuarios', 'sucursales-de', usuarioId] as const,
    queryFn: async (): Promise<SucursalesDeUsuario> => {
      const { data, error } = await supabase
        .from('usuario_sucursales')
        .select('sucursal_id, es_default')
        .eq('usuario_id', usuarioId)
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo ver en qué sucursales trabaja.')
      const filas = (data ?? []) as { sucursal_id: number; es_default: boolean }[]
      return { ids: filas.map(f => Number(f.sucursal_id)), porDefecto: filas.find(f => f.es_default)?.sucursal_id ?? null }
    },
    // Se abre para cambiarlas: siempre las de ahora.
    staleTime: 0,
    gcTime: 0,
  })
}

/** Lo que la persona suelta si deja de trabajar en una sucursal (`cambiar_sucursales_usuario`). */
export interface LoQueSuelta {
  zonas: string[]
  clientes: number
  metas: number
}

export function useLoQueSueltaQuery(usuarioId: string, sucursales: number[], habilitada: boolean) {
  return useQuery({
    queryKey: ['usuarios', 'suelta', usuarioId, sucursales] as const,
    queryFn: async (): Promise<LoQueSuelta> => {
      const { data, error } = await supabase.rpc('cambiar_sucursales_usuario', {
        p_usuario_id: usuarioId, p_sucursales: sucursales, p_simular: true,
      })
      if (error) throw errorDeSupabase(error, 'Sin conexión: no se pudo ver qué suelta al dejar esa sucursal.')
      return data as LoQueSuelta
    },
    enabled: habilitada,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
}
