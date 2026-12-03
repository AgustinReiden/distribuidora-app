// Transcriptor de OpenAI. Multipart form upload del audio.
// Endpoint: https://api.openai.com/v1/audio/transcriptions
// Modelo: gpt-4o-mini-transcribe (USD 0,003 por minuto, la mitad que
// whisper-1; elegido en el plan del bot, #979). BOT_TRANSCRIPTION_OPENAI_MODEL
// lo cambia.
//
// Requiere OPENAI_API_KEY como secret de Supabase Edge Functions. La factory
// (transcribe/index.ts) lo elige con BOT_TRANSCRIPTION_MODEL=openai o, sin esa
// variable, cuando el agente usa un modelo de OpenAI.

import type { OpcionesTranscripcion, Transcriber } from "./types.ts";
import { esPlazoVencido, errorDePlazo, LLM_TIMEOUT_MS, plazoDentroDe, quedaTiempo } from "../plazos.ts";

const ENDPOINT = "https://api.openai.com/v1/audio/transcriptions";
const MODEL_DEFAULT = "gpt-4o-mini-transcribe";

export class OpenAITranscriber implements Transcriber {
  readonly name = "openai";

  async transcribe(audio: Uint8Array, mimeType: string, opciones: OpcionesTranscripcion = {}): Promise<string> {
    const apiKey = Deno.env.get("OPENAI_API_KEY");
    if (!apiKey) {
      throw new Error(
        "OPENAI_API_KEY no está seteada. Configurala como secret de Supabase " +
          "Edge Functions o cambiá BOT_TRANSCRIPTION_MODEL.",
      );
    }

    const form = new FormData();
    // Uint8Array<ArrayBufferLike> no encaja con BlobPart por una generic
    // discrepancy en la lib de Deno; el cast es seguro (Uint8Array implementa
    // ArrayBufferView, que sí es BlobPart en runtime).
    form.append("file", new Blob([audio as BlobPart], { type: mimeType }), "audio.ogg");
    form.append("model", Deno.env.get("BOT_TRANSCRIPTION_OPENAI_MODEL")?.trim() || MODEL_DEFAULT);
    form.append("response_format", "text");

    // Bot-B13: dentro del plazo del update.
    if (!quedaTiempo(opciones.vence)) throw errorDePlazo("OpenAI transcribe: no queda tiempo en el plazo del mensaje");
    let res: Response;
    try {
      res = await fetch(ENDPOINT, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal: AbortSignal.timeout(plazoDentroDe(opciones.vence, LLM_TIMEOUT_MS)),
      });
    } catch (err) {
      if (esPlazoVencido(err)) throw errorDePlazo("OpenAI transcribe: no contestó a tiempo (plazo vencido)");
      throw err;
    }

    if (!res.ok) {
      throw new Error(
        `OpenAI transcribe failed (status ${res.status}): ${
          await res.text().catch(() => "<no body>")
        }`,
      );
    }
    // response_format=text → la API devuelve el texto plano directamente.
    const text = (await res.text()).trim();
    if (!text) {
      throw new Error("OpenAI transcribe: empty result");
    }
    return text;
  }
}
