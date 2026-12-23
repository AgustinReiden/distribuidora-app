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

/**
 * `useAuth` lo dispara en `window` cuando la sesión se renueva: lo que se resolvió sin servidor
 * mientras tanto (las sucursales) vuelve a preguntar.
 */
export const EVENTO_SESION_RENOVADA = 'sesion:renovada'

/** Con menos que esto por delante, la librería la renueva antes de usarla (su `EXPIRY_MARGIN_MS`). */
const MARGEN_DE_RENOVACION_MS = 90_000

interface SesionGuardada {
  user: User
  /** En segundos, como la guarda la librería. */
  expires_at?: number
  refresh_token?: string
}

export function leerSesionGuardada(): SesionGuardada | null {
  try {
    const sesion = JSON.parse(localStorage.getItem(CLAVE_SESION) ?? 'null') as SesionGuardada | null
    return sesion?.user?.id ? sesion : null
  } catch {
    return null
  }
}

/**
 * Saca del teléfono la sesión que está para renovar, y dice si había una. La usa el cierre de
 * sesión (ver `cerrarSesionDeSupabase` en `useAuth`). La vigente no la toca: la librería la
 * borra enseguida y la necesita para avisarle al servidor.
 */
export function olvidarSesionPorRenovar(): boolean {
  const sesion = leerSesionGuardada()
  if (!sesion || (sesion.expires_at ?? 0) * 1000 - Date.now() > MARGEN_DE_RENOVACION_MS) return false
  try {
    localStorage.removeItem(CLAVE_SESION)
    return true
  } catch {
    // Sin storage no hay nada que olvidar.
    return false
  }
}
