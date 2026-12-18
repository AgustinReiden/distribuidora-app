// CORS de las edge functions que llama el front (escanear-factura, optimizar-ruta).
//
// `APP_ORIGIN` acepta uno o varios orígenes separados por coma (prod + staging). Si el origen
// del request está en la lista se le devuelve ese, con `Vary: Origin`; si no, el primero (el
// navegador lo bloquea). Se mudó acá desde escanear-factura/handler.ts (Rut-B14, ola 3) para que
// la usen las dos.
//
// Falla cerrada (C18 de H4, #1801): sin `APP_ORIGIN`, o con "*" en la lista, no se le da permiso
// de CORS a ningún origen (sin `Access-Control-Allow-Origin`). Antes caía a "*": cualquier
// página podía llamar a escanear-factura desde el navegador de un admin logueado, y cada llamada
// es una consulta facturable a Gemini. `problemaDeCors` dice qué falta, para que la función
// conteste 500 y lo diga en el log, como optimizar-ruta (optimizar-ruta/cors.ts).

const HEADERS_SIN_ORIGEN = {
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-sucursal-id",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

/** Los orígenes de `APP_ORIGIN`, sin espacios ni vacíos. */
export function origenesPermitidos(appOrigin: string | undefined | null): string[] {
  return (appOrigin ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

/** Qué le falta a `APP_ORIGIN` para abrir el CORS, o null si sirve. */
export function problemaDeCors(appOrigin: string | undefined | null): string | null {
  const origenes = origenesPermitidos(appOrigin);
  if (origenes.includes("*")) {
    return 'APP_ORIGIN tiene "*": no se abre el CORS a cualquier origen. Cargá el origen exacto del front (o la lista separada por comas).';
  }
  if (origenes.length === 0) {
    return "Falta el secret APP_ORIGIN (el origen exacto del front, o la lista separada por comas).";
  }
  return null;
}

export function crearCors(appOrigin: string | undefined): (req: Request) => Record<string, string> {
  const origenes = origenesPermitidos(appOrigin);
  if (problemaDeCors(appOrigin) !== null) return () => ({ ...HEADERS_SIN_ORIGEN });
  return (req) => {
    const origen = req.headers.get("Origin") ?? "";
    const permitido = origenes.includes(origen) ? origen : origenes[0];
    return {
      "Access-Control-Allow-Origin": permitido,
      ...HEADERS_SIN_ORIGEN,
      "Vary": "Origin",
    };
  };
}
