// Handler HTTP de escanear-factura, con todas las dependencias inyectadas
// (auth, storage, Gemini) para testearlo sin red. index.ts arma las de
// producción.

import type {
  GeminiGenerateContentRequest,
  GeminiGenerateContentResponse,
} from "../_shared/gemini/types.ts";
import type { AutorizacionEscaneo } from "./auth.ts";
import { detectarMime, MAX_BYTES_FACTURA, validarRutaFactura } from "./ruta.ts";
import { aBase64, construirPedidoGemini, leerRespuestaGemini } from "./extraccion.ts";
import { normalizarFactura } from "./validacion.ts";
import { mensajeCupoFacturaAgotado, type ResultadoCupoFactura } from "./cupo.ts";
import { costoUsd } from "../_shared/llm/modelo.ts";

export interface EscanearDeps {
  autorizar: (req: Request) => Promise<AutorizacionEscaneo>;
  /** Bytes del objeto en el bucket `facturas`, o null si no existe. */
  descargar: (objeto: string) => Promise<Uint8Array | null>;
  /** Saca el objeto del bucket: la foto no se guarda. */
  borrar: (objeto: string) => Promise<void>;
  generar: (pedido: GeminiGenerateContentRequest) => Promise<GeminiGenerateContentResponse>;
  /** false si falta GEMINI_API_KEY: se corta antes de descargar nada. */
  geminiConfigurado: boolean;
  modelo: string;
  /** Headers CORS para el origen de este request. */
  cors: (req: Request) => Record<string, string>;
  /**
   * C18 de H4 (#1801): qué le falta a APP_ORIGIN (`problemaDeCors`), o null. Con algo, la
   * función no atiende: contesta 500 sin CORS y lo dice en el log.
   */
  problemaCors: string | null;
  /** H4 de #1801: una unidad del cupo del usuario (cupo.ts). Deja pasar si la base no contesta. */
  consumirCupo: (usuarioId: string) => Promise<ResultadoCupoFactura>;
  /**
   * H4 de #1801: suma lo que costó el escaneo al techo del mes del asistente
   * (bot_costo_llm_sumar), con el uso que informó Gemini. Nunca lanza.
   */
  registrarCosto: (usd: number) => Promise<void>;
}

/**
 * Orígenes permitidos: `APP_ORIGIN`, uno o varios separados por coma (prod +
 * staging). Si el origen del request está en la lista se le devuelve ese; si
 * no, el primero (el navegador lo bloquea). Sin `APP_ORIGIN` (o con "*"),
 * ninguno: falla cerrada desde C18 de H4 (#1801). La función vive en
 * _shared/cors.ts desde Rut-B14 (ola 3): la usa también optimizar-ruta.
 */
export { crearCors, problemaDeCors } from "../_shared/cors.ts";

/** El archivo viene en el cuerpo (la app de hoy) y no como `{ path }` en JSON (una app sin actualizar). */
function traeElArchivo(req: Request): boolean {
  const tipo = (req.headers.get("Content-Type") ?? "").toLowerCase();
  return tipo.startsWith("image/") || tipo.startsWith("application/pdf") || tipo.startsWith("application/octet-stream");
}

/** Por qué ese archivo no se puede leer, o null. */
function problemaDeArchivo(bytes: Uint8Array): { status: number; mensaje: string } | null {
  if (bytes.length === 0) return { status: 400, mensaje: "El archivo está vacío." };
  if (bytes.length > MAX_BYTES_FACTURA) return { status: 413, mensaje: "El archivo es demasiado grande (máximo 8 MB)." };
  if (!detectarMime(bytes)) {
    return { status: 415, mensaje: "El archivo no es una imagen (JPG, PNG, WEBP, HEIC) ni un PDF." };
  }
  return null;
}

export function crearHandler(deps: EscanearDeps): (req: Request) => Promise<Response> {
  return async (req: Request): Promise<Response> => {
    const cors = deps.cors(req);
    const responder = (body: Record<string, unknown>, status: number) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { ...cors, "Content-Type": "application/json" },
      });
    const fallar = (status: number, error: string) => responder({ success: false, error }, status);

    if (deps.problemaCors !== null) {
      console.error(`[escanear-factura] ${deps.problemaCors}`);
      return fallar(500, "El escáner de facturas no está configurado en el servidor. Avisale al administrador.");
    }
    if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
    if (req.method !== "POST") return fallar(405, "Método no permitido.");

    const auth = await deps.autorizar(req);
    if (!auth.ok) return fallar(auth.status, auth.mensaje);

    let bytes: Uint8Array | null = null;
    let objeto: string | null = null;
    if (traeElArchivo(req)) {
      // Por el largo declarado, antes de cargarlo entero en memoria; el real se mira abajo.
      if (Number(req.headers.get("Content-Length") ?? 0) > MAX_BYTES_FACTURA) {
        return fallar(413, "El archivo es demasiado grande (máximo 8 MB).");
      }
      try {
        bytes = new Uint8Array(await req.arrayBuffer());
      } catch {
        return fallar(400, "El archivo no llegó completo. Probá de nuevo.");
      }
      const problema = problemaDeArchivo(bytes);
      if (problema) return fallar(problema.status, problema.mensaje);
    } else {
      let body: unknown;
      try {
        body = await req.json();
      } catch {
        return fallar(400, "El pedido no es un JSON válido.");
      }
      const path = typeof body === "object" && body !== null ? (body as { path?: unknown }).path : undefined;
      const ruta = validarRutaFactura(path, auth.sucursalId);
      if (!ruta.ok) return fallar(ruta.status, ruta.mensaje);
      objeto = ruta.objeto;
    }

    try {
      if (!deps.geminiConfigurado) {
        console.error("[escanear-factura] falta GEMINI_API_KEY");
        return fallar(503, "El escáner de facturas no está configurado en el servidor. Avisale al administrador.");
      }

      // H4 de #1801: el cupo por usuario, antes de bajar el archivo y de llamar a Gemini.
      const cupo = await deps.consumirCupo(auth.userId);
      if (!cupo.ok) return fallar(429, mensajeCupoFacturaAgotado(cupo.motivo));

      if (objeto !== null) {
        try {
          bytes = await deps.descargar(objeto);
        } catch (err) {
          console.error("[escanear-factura] error al descargar:", err instanceof Error ? err.message : err);
          return fallar(502, "No se pudo leer el archivo subido. Probá de nuevo.");
        }
      }
    } finally {
      // La foto no se guarda: la que subió una app sin actualizar se borra siempre, apenas se
      // bajó o apenas se sabe que no se va a leer. Que no se pueda borrar no frena la lectura.
      if (objeto !== null) {
        try {
          await deps.borrar(objeto);
        } catch (err) {
          console.error("[escanear-factura] no se pudo borrar la foto:", err instanceof Error ? err.message : err);
        }
      }
    }
    if (!bytes) return fallar(404, "No se encontró el archivo subido. Volvé a escanear la factura.");
    const problema = problemaDeArchivo(bytes);
    const mime = detectarMime(bytes);
    if (problema || !mime) {
      return fallar(problema?.status ?? 415, problema?.mensaje ?? "El archivo no se puede leer.");
    }

    let respuesta: GeminiGenerateContentResponse;
    try {
      respuesta = await deps.generar(construirPedidoGemini(aBase64(bytes), mime));
    } catch (err) {
      // El detalle (status y cuerpo de Google) va al log, nunca al cliente.
      console.error("[escanear-factura] Gemini falló:", err instanceof Error ? err.message : err);
      return fallar(502, "El servicio que lee las facturas no respondió. Probá de nuevo en un rato.");
    }

    // H4 de #1801: lo que Gemini dice que usó entra en el techo del mes, también si la
    // respuesta después no sirve (cortada, vacía): se cobró igual.
    const uso = respuesta.usageMetadata;
    if (uso) {
      await deps.registrarCosto(costoUsd(deps.modelo, {
        entrada: uso.promptTokenCount ?? 0,
        entradaCacheada: uso.cachedContentTokenCount ?? 0,
        salida: (uso.candidatesTokenCount ?? 0) + (uso.thoughtsTokenCount ?? 0),
      }));
    }

    const lectura = leerRespuestaGemini(respuesta);
    if (!lectura.ok) {
      console.error(`[escanear-factura] respuesta inutilizable: ${lectura.motivo} (${lectura.detalle})`);
      const mensaje = lectura.motivo === "cortada"
        ? "La factura es demasiado larga para leerla de una vez. Probá escaneándola por partes."
        : "No se pudo leer la factura. Probá con una foto más nítida.";
      return fallar(502, mensaje);
    }

    const { data, advertencias } = normalizarFactura(lectura.json);
    if (data.items.length === 0 && data.pie.total == null) {
      return fallar(422, "No se reconoció una factura en el archivo. Probá con una foto más nítida y completa.");
    }

    return responder({ success: true, data, advertencias, modelo: deps.modelo }, 200);
  };
}
