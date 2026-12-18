// Interface común para los transcriptores de audio. Permite swappear el
// provider (Gemini / OpenAI / Groq) sin tocar el handler — la elección
// vive en una env var (BOT_TRANSCRIPTION_MODEL).

export interface Transcriber {
  /** Nombre del provider. Útil para audit log + diagnóstico. */
  readonly name: string;
  /**
   * Devuelve el texto transcripto del audio.
   * @param audio Bytes crudos del archivo (típicamente Ogg Opus de Telegram).
   * @param mimeType MIME type. Default "audio/ogg" si Telegram no lo manda.
   *
   * Lanza si la red falla o el provider rechaza. El caller decide si
   * reintentar o degradar a "no pude transcribir".
   */
  transcribe(audio: Uint8Array, mimeType: string, opciones?: OpcionesTranscripcion): Promise<string>;
}

/** Bot-B13: la transcripción corre dentro del plazo del update. */
export interface OpcionesTranscripcion {
  /** El plazo del update, absoluto (ms de Date.now()). Sin él, el de cada proveedor. */
  vence?: number;
  /**
   * H4 de #1801: el proveedor contestó y dijo cuánto usó (Gemini,
   * `usageMetadata`). Se llama antes de devolver o de lanzar por una respuesta
   * vacía, que también se cobra. Un proveedor que no informa el uso no la
   * llama, y el que llama estima por los bytes (limites.ts).
   */
  alConocerCosto?: (usd: number) => void;
}
