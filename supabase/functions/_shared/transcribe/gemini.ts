// Transcriptor Gemini. Reusa el callGemini wrapper existente y manda el
// audio inline (base64) en una `inlineData` part. No requiere API key
// extra — usa GEMINI_API_KEY que ya está configurada para el LLM.
//
// Cost: el audio de entrada se cobra y entra en el techo del mes (#1311). Desde
// H4 de #1801 se cobra lo que Gemini dice que usó (`usageMetadata`), no la
// duración que declara quien manda el audio. Latencia ~1-2s.

import { callGemini, modeloGeminiPorDefecto } from "../gemini/client.ts";
import { isTextPart } from "../gemini/types.ts";
import type { GeminiUsageMetadata } from "../gemini/types.ts";
import { precioDe } from "../llm/modelo.ts";
import type { OpcionesTranscripcion, Transcriber } from "./types.ts";

/**
 * USD por millón de tokens de audio de entrada: el de 2.5 Flash, el más caro de
 * los modelos de la tabla (Flash-Lite cobra 0,30). Todo el prompt se cobra a
 * este precio: el texto del pedido son unas decenas de tokens.
 */
export const PRECIO_AUDIO_ENTRADA_USD_M = 1.0;

/** Lo que costó una transcripción según el uso que informó Gemini. */
export function costoTranscripcionGeminiUsd(modelo: string, uso: GeminiUsageMetadata): number {
  const { precio } = precioDe(modelo);
  const entrada = Math.max(0, uso.promptTokenCount ?? 0);
  const salida = Math.max(0, (uso.candidatesTokenCount ?? 0) + (uso.thoughtsTokenCount ?? 0));
  return (entrada * Math.max(PRECIO_AUDIO_ENTRADA_USD_M, precio.entrada) + salida * precio.salida) /
    1_000_000;
}

const PROMPT = "Transcribí literalmente el audio. Devolvé solo el texto " +
  "transcripto, sin explicaciones, sin comillas, sin prefijos. Si el audio " +
  "no se entiende o está vacío, devolvé un string vacío.";

export class GeminiTranscriber implements Transcriber {
  readonly name = "gemini";

  async transcribe(audio: Uint8Array, mimeType: string, opciones: OpcionesTranscripcion = {}): Promise<string> {
    const base64 = bytesToBase64(audio);
    const modelo = modeloGeminiPorDefecto();

    const response = await callGemini({
      contents: [{
        role: "user",
        parts: [
          { text: PROMPT },
          { inlineData: { mimeType, data: base64 } },
        ],
      }],
      generationConfig: { temperature: 0.0, maxOutputTokens: 1024 },
      // Bot-B13: dentro del plazo del update (sin reintentos si no queda tiempo).
    }, { model: modelo, vence: opciones.vence });

    // H4 de #1801: lo que Gemini dice que usó, antes de mirar la respuesta (una
    // vacía o bloqueada también se cobra).
    if (response.usageMetadata) {
      opciones.alConocerCosto?.(costoTranscripcionGeminiUsd(modelo, response.usageMetadata));
    }

    const candidate = response.candidates?.[0];
    if (!candidate) {
      const reason = response.promptFeedback?.blockReason ?? "no_candidate";
      throw new Error(`Gemini transcribe: blocked or empty (${reason})`);
    }
    const parts = candidate.content?.parts ?? [];
    const text = parts.filter(isTextPart).map((p) => p.text).join("").trim();
    if (!text) {
      throw new Error("Gemini transcribe: empty result");
    }
    return text;
  }
}

/**
 * Encode Uint8Array a base64. btoa() solo acepta strings con char codes
 * <= 255 — convertimos byte-by-byte primero. Para audios grandes esto
 * crea un string intermedio largo pero es O(n) y suficientemente rápido
 * en el Edge Runtime.
 */
function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}
