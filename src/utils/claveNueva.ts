import { esFalloDeRed } from './falloDeRed'
import { MENSAJES_DE_INGRESO } from './mensajeDeIngresoFallido'

/** El mismo mínimo que tiene que decir el panel de Supabase (Authentication → Password). */
export const LARGO_MINIMO_CLAVE = 8

export interface FormularioClave {
  actual: string
  nueva: string
  repetida: string
}

export type ErroresClave = Partial<Record<keyof FormularioClave, string>>

export function erroresDeClave({ actual, nueva, repetida }: FormularioClave): ErroresClave {
  const errores: ErroresClave = {}
  if (!actual) errores.actual = 'Escribí la clave que usás hoy.'
  if (nueva.length < LARGO_MINIMO_CLAVE) errores.nueva = `Tiene que tener ${LARGO_MINIMO_CLAVE} caracteres o más.`
  else if (nueva === actual) errores.nueva = 'Elegí una distinta de la que usás hoy.'
  if (nueva !== repetida) errores.repetida = 'Las dos claves nuevas no coinciden.'
  return errores
}

/** Lo que contestó el inicio de sesión al cambiar la clave, dicho para la persona y en su campo. */
export function errorAlCambiarClave(err: unknown): { campo: keyof FormularioClave | null; mensaje: string } {
  const { code, status, name, message } = (err ?? {}) as { code?: unknown; status?: unknown; name?: unknown; message?: unknown }
  const texto = typeof message === 'string' ? message : ''
  if (name === 'AuthRetryableFetchError' || esFalloDeRed(err)) return { campo: null, mensaje: MENSAJES_DE_INGRESO.sinConexion }
  if (status === 429) return { campo: null, mensaje: MENSAJES_DE_INGRESO.demasiadosIntentos }
  if (code === 'invalid_credentials' || /invalid login credentials|current password/i.test(texto)) {
    return { campo: 'actual', mensaje: 'La clave actual no es esa.' }
  }
  if (code === 'same_password') return { campo: 'nueva', mensaje: 'Elegí una distinta de la que usás hoy.' }
  if (code === 'weak_password') return { campo: 'nueva', mensaje: 'Esa clave es fácil de adivinar: elegí otra más larga.' }
  return { campo: null, mensaje: 'No se pudo cambiar la clave. Probá de nuevo; si sigue, avisale al administrador.' }
}
