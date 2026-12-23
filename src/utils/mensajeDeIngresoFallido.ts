/**
 * Qué se le dice a quien no pudo ingresar.
 *
 * Todo decía «Email o contraseña incorrectos», también sin señal: el preventista probaba claves
 * o llamaba a la oficina por un problema de conexión. Ese texto queda sólo para cuando el
 * servidor dice que las credenciales están mal (y no distingue cuál de las dos, a propósito).
 */
import { esFalloDeRed } from './falloDeRed'
import { getErrorMessage } from './errorHandling'

export const MENSAJES_DE_INGRESO = {
  credenciales: 'Email o contraseña incorrectos',
  sinConexion: 'No se pudo conectar con el sistema. Revisá la señal y probá de nuevo.',
  demasiadosIntentos: 'Hubo demasiados intentos seguidos. Esperá unos minutos y probá de nuevo.',
  desactivado: 'Tu usuario está desactivado. Consultá con el administrador.',
  otro: 'No se pudo ingresar. Probá de nuevo; si sigue, avisale al administrador.',
} as const

export function mensajeDeIngresoFallido(err: unknown): string {
  const { code, status, name } = (err ?? {}) as { code?: unknown; status?: unknown; name?: unknown }
  const mensaje = getErrorMessage(err)

  if (code === 'invalid_credentials' || /invalid login credentials/i.test(mensaje)) return MENSAJES_DE_INGRESO.credenciales
  if (code === 'user_banned') return MENSAJES_DE_INGRESO.desactivado
  if (status === 429) return MENSAJES_DE_INGRESO.demasiadosIntentos
  // Los de `useAuth` sobre el perfil ya vienen escritos para el usuario.
  if (err instanceof Error && mensaje.includes('perfil')) return mensaje
  // El gateway caído llega como `AuthRetryableFetchError`, sin código: `esFalloDeRed` no lo ve.
  if (name === 'AuthRetryableFetchError' || esFalloDeRed(err)) return MENSAJES_DE_INGRESO.sinConexion
  return MENSAJES_DE_INGRESO.otro
}
