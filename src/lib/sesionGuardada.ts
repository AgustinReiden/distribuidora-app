/**
 * La sesión que supabase-js deja guardada en el teléfono.
 *
 * Con el token vencido y sin señal, `getSession()` devuelve `session: null`: la librería no
 * puede renovarla, pero no la descarta (sólo la borra cuando el servidor la rechaza). Que siga
 * acá es lo que distingue «no se pudo renovar todavía» de «no hay sesión».
 */
import type { User } from '@supabase/supabase-js'

/** `storageKey` del cliente (ver `lib/supabase.ts`). */
export const CLAVE_SESION = 'distribuidora_v2'

interface SesionGuardada {
  user: User
}

export function leerSesionGuardada(): SesionGuardada | null {
  try {
    const sesion = JSON.parse(localStorage.getItem(CLAVE_SESION) ?? 'null') as SesionGuardada | null
    return sesion?.user?.id ? sesion : null
  } catch {
    return null
  }
}
