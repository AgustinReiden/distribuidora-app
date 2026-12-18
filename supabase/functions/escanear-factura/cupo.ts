// Cupo por usuario de escanear-factura (H4 de #1801).
//
// Cada escaneo es una llamada facturable a Gemini, con la misma GEMINI_API_KEY del bot. La
// autorización ya exige sesión y rol admin o encargado (auth.ts), pero no había tope de
// cantidad: un usuario con rol, o un script con su sesión, podía escanear el mismo archivo sin
// límite. Ahora cada escaneo consume una unidad de su cupo por minuto y por día argentino, con
// el mecanismo de optimizar-ruta (optimizar-ruta/cupo.ts, mig 550): la RPC
// escanear_factura_consumir_cupo cuenta en escanear_factura_cupo_uso (sólo de server, mig 598).
// A diferencia de la de rutas, la llama el server con service_role y el usuario que ya resolvió
// del JWT: la RPC no tiene EXECUTE para la API.
//
// Se consume después de autorizar y de validar la ruta del archivo, y antes de bajarlo y de
// llamar a Gemini: un pedido mal armado no gasta cupo, uno bien armado sí, salga como salga.
//
// Los topes son constantes técnicas, no política comercial: un encargado que carga las
// facturas del día (decenas) y vuelve a escanear las que salieron mal.
//
// Si la RPC falla, deja pasar y lo dice en el log, como el cupo del bot y el de rutas: el cupo
// protege el costo, no la seguridad (el rol ya se verificó), y un deploy de la función antes que
// la migración no deja a nadie sin escanear.

export const CUPO_FACTURA_POR_MINUTO = 10;
export const CUPO_FACTURA_POR_DIA = 100;

export type ResultadoCupoFactura =
  | { ok: true }
  | { ok: false; motivo: "por_minuto" | "por_dia" };

/** Lo que contesta la RPC (o su error) para un usuario. */
export type LlamarCupoFactura = (
  usuarioId: string,
  maxPorMinuto: number,
  maxPorDia: number,
) => Promise<{ data: unknown; error: { message: string } | null }>;

/** Consume una unidad del cupo del usuario. Sin respuesta de la base, deja pasar. */
export async function consumirCupoFactura(
  llamar: LlamarCupoFactura,
  usuarioId: string,
): Promise<ResultadoCupoFactura> {
  let r: { data: unknown; error: { message: string } | null };
  try {
    r = await llamar(usuarioId, CUPO_FACTURA_POR_MINUTO, CUPO_FACTURA_POR_DIA);
  } catch (e) {
    console.error(
      "[escanear-factura] el cupo no respondió, se deja pasar:",
      (e as Error)?.message ?? e,
    );
    return { ok: true };
  }
  if (r.error) {
    console.error(
      "[escanear-factura] escanear_factura_consumir_cupo falló, se deja pasar:",
      r.error.message,
    );
    return { ok: true };
  }
  const d = (r.data ?? {}) as { ok?: unknown; motivo?: unknown };
  if (d.ok === false) {
    return { ok: false, motivo: d.motivo === "por_dia" ? "por_dia" : "por_minuto" };
  }
  return { ok: true };
}

export function mensajeCupoFacturaAgotado(motivo: "por_minuto" | "por_dia"): string {
  return motivo === "por_dia"
    ? `Llegaste al máximo de ${CUPO_FACTURA_POR_DIA} facturas escaneadas por hoy. Mañana se renueva.`
    : "Demasiadas facturas escaneadas seguidas: esperá un minuto y volvé a intentar.";
}
