/**
 * Lo que no tiene que sobrevivir al cierre de una sesión en el teléfono.
 *
 * Vivía dentro de `useAuth`, así que sólo el logout y el SIGNED_OUT lo corrían:
 * `signOutLocal` (refresh fallido, perfil que falta, error del arranque) y el
 * «Iniciar sesión» del `ErrorBoundary` dejaban en el teléfono las rutas, los
 * cobros sin confirmar y el caché de lo que se vio en pantalla (1600-b7, #1600).
 * Ahora lo corren todos los caminos que sacan al usuario; los forzados conservan
 * las claves de reintento (L1, #1603).
 */
import { queryClient } from './queryClient'
import { olvidarRuta, olvidarTodasLasRutas } from './rutaOfflineCache'
import { limpiarCachesDeLectura, limpiarRastroDeSesion } from './offlineDb'
import { SUCURSAL_STORAGE_KEY, SUCURSALES_CACHEADAS_STORAGE_KEY } from './sucursalStorageKey'
import { olvidarRequestIdsDe } from '../utils/requestIdPersistente'
import { olvidarNotificacionesGuardadas } from '../utils/notificacionesGuardadas'
import { logger } from '../utils/logger'

function leerSucursalActiva(): number | null {
  try {
    const raw = localStorage.getItem(SUCURSAL_STORAGE_KEY)
    if (!raw) return null
    const id = Number(raw)
    return Number.isFinite(id) ? id : null
  } catch {
    return null
  }
}

export interface OpcionesDeLimpieza {
  /**
   * Un cierre forzado (`signOutLocal`, el «Iniciar sesión» del `ErrorBoundary`)
   * casi siempre es del mismo usuario con mala señal, que vuelve a entrar
   * enseguida: si se le borran la clave del alta en duda (INF-6) y los cobros
   * sin confirmar (#1410), recargar el pedido o el cobro viaja con otra clave y
   * se duplica. Las claves ya van por usuario, así que otro no las ve.
   */
  conservarClavesDeReintento?: boolean
}

/**
 * Borra del dispositivo lo que no tiene que sobrevivir al logout: la ruta
 * del chofer (nombres, direcciones, teléfonos y montos a cobrar en
 * localStorage), el cache de TanStack Query (todo lo que se vio en pantalla:
 * clientes, saldos, pedidos), los caches de lectura de Dexie, las claves de
 * reintento de sus cobros (salvo en un cierre forzado, ver
 * `conservarClavesDeReintento`) y las notificaciones que hubieran quedado guardadas.
 *
 * Las sucursales cacheadas para arrancar sin red (`SUCURSALES_CACHEADAS_STORAGE_KEY`) se
 * borran con el cierre por cuenta propia o el cambio de usuario, cuando se sabe quién sale; un cierre forzado las
 * conserva, porque casi siempre el mismo usuario vuelve a entrar con mala señal.
 * Las operaciones ya sincronizadas del usuario que se va y el log de eventos de la
 * cola también se borran (`limpiarRastroDeSesion`).
 *
 * `usuarioId` puede ser null (el `ErrorBoundary` no sabe quién era): se barren
 * igual las rutas de todos y las notificaciones, y se limpia el caché.
 *
 * NO toca las operaciones de `pendingOperations` que todavía tienen que subir
 * (pendientes, en proceso, fallidas): FE-1 decidió que sobreviven al logout y se
 * ocultan por usuario en la UI, no se descartan acá.
 */
export function limpiarDatosSensiblesLocales(
  usuarioId: string | null,
  { conservarClavesDeReintento = false }: OpcionesDeLimpieza = {},
): void {
  if (usuarioId) {
    olvidarRuta(leerSucursalActiva(), usuarioId)
  }
  // Barrido por si quedó la ruta de otro chofer en un dispositivo compartido.
  olvidarTodasLasRutas()

  queryClient.clear()

  // Las claves de reintento de sus cobros y los cobros sin confirmar (#1410),
  // sólo cuando sale por su cuenta o entra otro (INF-3).
  if (!conservarClavesDeReintento) {
    olvidarRequestIdsDe(usuarioId)
    // Sólo cuando se sabe quién sale: el SIGNED_OUT que dispara un cierre forzado
    // llega con el usuario ya en null y no puede borrar lo que el forzado conservó.
    // El logout explícito la borra en su primera llamada, que lleva el id.
    if (usuarioId) {
      try {
        localStorage.removeItem(SUCURSALES_CACHEADAS_STORAGE_KEY)
      } catch {
        // Sin storage no hay nada que olvidar.
      }
    }
  }

  // Las notificaciones guardadas llevan montos y nombres de clientes (INF-5).
  olvidarNotificacionesGuardadas()

  limpiarCachesDeLectura().catch(err => {
    logger.warn('[useAuth] No se pudo limpiar el cache offline:', err)
  })

  limpiarRastroDeSesion(usuarioId).catch(err => {
    logger.warn('[useAuth] No se pudo limpiar el rastro de la cola offline:', err)
  })
}
