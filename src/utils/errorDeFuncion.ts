import { esFalloDeRed } from './falloDeRed'

/**
 * El motivo por el que falló una función del servidor (`functions.invoke`). Con un 4xx/5xx supabase-js
 * tira un error genérico y la respuesta va en `context`: el texto para la persona viene en el cuerpo,
 * `{ success: false, error }`. Sin respuesta es un fallo de red.
 */
export async function motivoDeErrorDeFuncion(error: unknown, generico: string): Promise<string> {
  const { context, name } = (error ?? {}) as { context?: unknown; name?: unknown }
  if (context instanceof Response) {
    try {
      const cuerpo = (await context.clone().json()) as { error?: unknown }
      if (typeof cuerpo?.error === 'string' && cuerpo.error) return cuerpo.error
    } catch {
      // El cuerpo no es JSON (un 502 del gateway): va el genérico.
    }
    return generico
  }
  if (name === 'FunctionsFetchError' || esFalloDeRed(error)) return `Sin conexión: ${generico.charAt(0).toLowerCase()}${generico.slice(1)}`
  return generico
}
