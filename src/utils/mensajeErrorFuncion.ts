/**
 * El mensaje que se muestra cuando falla una edge function.
 *
 * Con un 4xx o 5xx supabase-js tira un error con texto propio en inglés («Edge Function returned
 * a non-2xx status code») y deja la respuesta en `error.context`: el `mensaje` en castellano que
 * mandó la función está en ese cuerpo. Un gateway contesta HTML, y sin red no hay respuesta: en
 * esos casos va el texto que pone quien llama, nunca el de la librería.
 */
export async function mensajeErrorFuncion(
  error: unknown,
  textos: { sinRespuesta: string; generico: string },
): Promise<string> {
  const contexto = (error as { context?: unknown } | null | undefined)?.context
  if (contexto instanceof Response) {
    try {
      const cuerpo = await contexto.clone().json() as { mensaje?: unknown; error?: unknown }
      if (typeof cuerpo?.mensaje === 'string' && cuerpo.mensaje.trim() !== '') return cuerpo.mensaje
      if (typeof cuerpo?.error === 'string' && cuerpo.error.trim() !== '') return cuerpo.error
    } catch {
      // Un cuerpo que no es JSON (el HTML de un gateway): el genérico.
    }
    return textos.generico
  }
  return (error as { name?: unknown } | null | undefined)?.name === 'FunctionsFetchError'
    ? textos.sinRespuesta
    : textos.generico
}
