// Límites y costo de una nota de voz (H4 de #1801).
//
// La duración (`voice.duration` / `audio.duration`) la declara quien manda el
// mensaje: un cliente de Telegram que la deja en 1 s con una hora de audio
// adentro pasaba el tope de 5 minutos y se cobraba como 1 s. Desde #1801 la
// duración sólo sirve para rechazar temprano lo que ya se declara largo; lo que
// manda son los bytes, que cuenta el servidor de Telegram (`getFile`) y que se
// vuelven a contar al bajar el archivo.

import { costoTranscripcionUsd } from "../llm/modelo.ts";

/** Tope por duración declarada: sólo para avisar sin bajar nada. */
export const AUDIO_MAX_SEGUNDOS = 300;

/**
 * Tope en bytes: 5 minutos de Opus a 40 kbps (5 KB/s). Una nota de voz de
 * Telegram va a 16–32 kbps, así que 5 minutos reales entran holgados. Un audio
 * en MP3 (128 kbps) entra hasta ~1 minuto y medio.
 */
export const AUDIO_MAX_BYTES = AUDIO_MAX_SEGUNDOS * 5_000;

/**
 * Bytes por segundo con que se estiman los segundos de un audio cuando el
 * proveedor no dice cuánto cobró: 16 kbps, lo más bajo de una nota de voz
 * común. Estimar por abajo de la tasa real cobra de más, nunca de menos (el
 * mismo criterio que `PRECIO_DESCONOCIDO` en llm/modelo.ts).
 */
export const AUDIO_BYTES_POR_SEGUNDO_ESTIMADO = 2_000;

/**
 * Los segundos que se cobran: lo que dicen los bytes, o lo declarado si es más.
 * Declarar de más sólo le cuesta a quien lo declara.
 */
export function segundosACobrar(bytes: number, segundosDeclarados: number): number {
  const porBytes = Math.max(0, bytes) / AUDIO_BYTES_POR_SEGUNDO_ESTIMADO;
  const declarados = Number.isFinite(segundosDeclarados) ? Math.max(0, segundosDeclarados) : 0;
  return Math.max(porBytes, declarados);
}

/** Costo estimado de transcribir `bytes` con `proveedor`, sin el uso informado. */
export function costoEstimadoTranscripcionUsd(
  proveedor: string,
  bytes: number,
  segundosDeclarados: number,
): number {
  return costoTranscripcionUsd(proveedor, segundosACobrar(bytes, segundosDeclarados));
}

export function mensajeAudioPesado(): string {
  return `🎤 El audio es muy pesado (más de ${Math.round(AUDIO_MAX_BYTES / 1_000_000 * 10) / 10} MB). ` +
    "Mandá una nota de voz de hasta 5 minutos.";
}
