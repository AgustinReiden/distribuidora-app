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
 * Tasa de las notas de voz más pesadas que llegaron al bot: 176 kbps (22 KB/s).
 * Medido en `bot_audit_log` en diciembre de 2026: según el teléfono, una nota
 * de voz va de unos 32 a 176 kbps. A 40 kbps el tope cortaba una nota de un
 * minuto y le pedía «hasta 5 minutos».
 */
export const AUDIO_BYTES_POR_SEGUNDO_MAXIMO = 22_000;

/**
 * Tope en bytes: 5 minutos a la tasa más alta medida (6,6 MB), debajo de los
 * 20 MB que deja bajar Telegram. No afloja el costo: lo cobrado sale del uso
 * que informa el proveedor, no de este tope.
 */
export const AUDIO_MAX_BYTES = AUDIO_MAX_SEGUNDOS * AUDIO_BYTES_POR_SEGUNDO_MAXIMO;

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

/** «6,6»: los MB con coma decimal y a lo sumo un decimal. */
function megabytes(bytes: number): string {
  return String(Math.round(bytes / 100_000) / 10).replace(".", ",");
}

export function mensajeAudioPesado(): string {
  return `🎤 El audio es muy pesado (más de ${megabytes(AUDIO_MAX_BYTES)} MB). ` +
    `Mandá una nota de voz de hasta ${AUDIO_MAX_SEGUNDOS / 60} minutos.`;
}
