// Lo que comparten clave-provisoria y alta-usuario: inventar la clave, contestar sin que nadie la guarde,
// y saber quién llama.

import { createClient } from "@supabase/supabase-js";

// Sin O/0, I/l/1: se dicta por teléfono y se copia a mano. 57 caracteres: 12 dan unos 70 bits.
const LETRAS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const LARGO = 12;

/** Una clave al azar, en grupos de cuatro. Se descarta lo que sesgaría el resto de la división. */
export function inventarClave(): string {
  const tope = 256 - (256 % LETRAS.length);
  let clave = "";
  while (clave.length < LARGO) {
    for (const n of crypto.getRandomValues(new Uint8Array(LARGO * 2))) {
      if (n < tope && clave.length < LARGO) clave += LETRAS[n % LETRAS.length];
    }
  }
  // El panel de Auth puede exigir un número y las dos formas de letra: sin eso, una de cada seis no servía.
  if (![/\d/, /[a-z]/, /[A-Z]/].every((r) => r.test(clave))) return inventarClave();
  return clave.replace(/(.{4})(?=.)/g, "$1-");
}

export type Preparacion = { ok: true } | { ok: false; motivo: string; status?: number };

export interface DepsComunes {
  /** Usuario detrás del header Authorization crudo. null = inválido, vencido o con la sesión cerrada. */
  obtenerUsuario: (authHeader: string) => Promise<{ id: string } | null>;
  cors: (req: Request) => Record<string, string>;
  problemaCors: string | null;
}

export type Responder = (status: number, cuerpo: Record<string, unknown>) => Response;

/**
 * Lo común a las dos: CORS, método, sesión y JSON. Con todo bien llama a `seguir`; un error que se
 * escape contesta 500 sin decir nada de adentro (podría traer la clave).
 */
export function atender(
  nombre: string,
  deps: DepsComunes,
  seguir: (
    quien: string,
    cuerpo: Record<string, unknown>,
    responder: Responder,
  ) => Promise<Response>,
): (req: Request) => Promise<Response> {
  return async (req) => {
    const cors = deps.cors(req);
    const responder: Responder = (status, cuerpo) =>
      new Response(JSON.stringify(cuerpo), {
        status,
        headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
    const fallar = (status: number, error: string) => responder(status, { success: false, error });

    if (deps.problemaCors !== null) {
      console.error(`[${nombre}] ${deps.problemaCors}`);
      return fallar(500, "Esto todavía no está configurado en el servidor.");
    }
    if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
    if (req.method !== "POST") return fallar(405, "Método no permitido.");

    try {
      const authHeader = req.headers.get("Authorization");
      const usuario = authHeader ? await deps.obtenerUsuario(authHeader) : null;
      if (!usuario) return fallar(401, "La sesión venció. Volvé a iniciar sesión.");
      let cuerpo: unknown;
      try {
        cuerpo = await req.json();
      } catch {
        cuerpo = null;
      }
      if (typeof cuerpo !== "object" || cuerpo === null) {
        return fallar(400, "El pedido no es un JSON válido.");
      }
      return await seguir(usuario.id, cuerpo as Record<string, unknown>, responder);
    } catch {
      console.error(`[${nombre}] error inesperado`);
      return fallar(500, "Algo falló en el servidor. Probá de nuevo.");
    }
  };
}

/** Corre `deshacer` sin tapar el error que lo pidió: lo preparado vence solo a los minutos. */
export async function intentarDeshacer(
  nombre: string,
  deshacer: () => Promise<void>,
): Promise<void> {
  try {
    await deshacer();
  } catch {
    console.error(`[${nombre}] no se pudo deshacer: vence solo`);
  }
}

/** Quién llama, preguntándoselo a Auth: rechaza también el pase de una sesión que ya se cerró. */
export async function obtenerUsuarioDelPase(authHeader: string): Promise<{ id: string } | null> {
  const client = createClient(
    Deno.env.get("SUPABASE_URL") ?? "",
    Deno.env.get("SUPABASE_ANON_KEY") ?? "",
    {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: authHeader } },
    },
  );
  const { data, error } = await client.auth.getUser();
  return error || !data?.user ? null : { id: data.user.id };
}

// Los rechazos escritos para la persona: los RAISE de las RPC (42501 y 22023).
const RECHAZOS = new Set(["42501", "22023"]);

/** El resultado de una RPC de preparar: el rechazo con su motivo, o un error si falló otra cosa. */
export function leerPreparacion(error: { code?: string; message: string } | null): Preparacion {
  if (!error) return { ok: true };
  if (error.code && RECHAZOS.has(error.code)) {
    return { ok: false, motivo: error.message, status: error.code === "42501" ? 403 : 400 };
  }
  throw new Error(`rpc ${error.code ?? "sin código"}`);
}
