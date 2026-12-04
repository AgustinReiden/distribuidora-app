// Plazos propios de las llamadas de afuera del bot (Bot-B13, ola 3).
//
// Sin un plazo propio, una llamada colgada a Telegram o al modelo la corta la
// plataforma (el límite de la función), a mitad del turno: el update ya quedó
// marcado por el dedup (no se reprocesa), el usuario no recibe nada y el costo
// del turno no entra al techo del mes (`cerrarCosto` no corre). Con un plazo
// propio, más corto que el de la plataforma, la llamada falla como cualquier
// error: el turno suma lo gastado y el usuario recibe el mensaje de error.
//
// Son constantes técnicas, no política comercial.

/** Una llamada a la Bot API de Telegram (mandar un mensaje, contestar un botón). */
export const TELEGRAM_TIMEOUT_MS = 15_000;

/** Bajar un archivo de Telegram (una nota de voz de hasta 5 minutos). */
export const TELEGRAM_ARCHIVO_TIMEOUT_MS = 30_000;

/** Un intento de una llamada al modelo, si quien llama no pide otro. */
export const LLM_TIMEOUT_MS = 60_000;

/**
 * Un turno entero del agente (todas las vueltas modelo → herramientas). Por
 * debajo de los 150 s del límite de una edge function, con margen para
 * guardar la conversación, auditar y mandar la respuesta.
 */
export const TURNO_AGENTE_MS = 100_000;

/** Lo mínimo que tiene que quedar del turno para arrancar otra vuelta del modelo. */
export const TURNO_MINIMO_VUELTA_MS = 5_000;

/** Por debajo de esto no vale la pena arrancar una llamada al modelo ni un reintento. */
export const LLAMADA_MINIMA_MS = 2_000;

/**
 * El plazo de una llamada dentro del plazo del update: lo que pide la llamada
 * (`maxMs`), pero nunca más de lo que le queda al update (`vence`, absoluto,
 * en ms de Date.now()). Sin `vence`, `maxMs`.
 */
export function plazoDentroDe(vence: number | undefined, maxMs: number): number {
  if (vence === undefined) return maxMs;
  return Math.max(1, Math.min(maxMs, vence - Date.now()));
}

/** ¿Queda tiempo para otra llamada (o un reintento tras `esperaMs`)? */
export function quedaTiempo(vence: number | undefined, esperaMs = 0): boolean {
  return vence === undefined || vence - Date.now() - esperaMs >= LLAMADA_MINIMA_MS;
}

/**
 * Un error de plazo vencido. Lleva `name = "TimeoutError"` aunque lo envuelva
 * otro mensaje (el de Telegram reemplaza el token): quien decide qué hacer con
 * un envío que quizás salió (no soltar una reserva, B12/B13) lo distingue así.
 */
export function errorDePlazo(mensaje: string): Error {
  const e = new Error(mensaje);
  e.name = "TimeoutError";
  return e;
}

/** ¿El error es el de un plazo vencido (AbortSignal.timeout)? */
export function esPlazoVencido(err: unknown): boolean {
  return err instanceof DOMException
    ? err.name === "TimeoutError" || err.name === "AbortError"
    : err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
}
