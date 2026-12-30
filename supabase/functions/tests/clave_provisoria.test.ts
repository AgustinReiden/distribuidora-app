// C · La función del servidor que pone la clave provisoria, sin red (deps inyectadas, como escanear-factura).
// Contrato: supabase/functions/clave-provisoria/handler.ts exporta crearHandler(deps).
//   POST {usuario_id} → 200 {success:true, clave}; si no, {success:false, error} sin la clave.
import * as handler from "../clave-provisoria/handler.ts";

// deno-lint-ignore no-explicit-any
const mod: any = handler;

function igual(a: unknown, b: unknown, que: string) {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new Error(`${que}: ${JSON.stringify(a)} en vez de ${JSON.stringify(b)}`);
  }
}
function cierto(x: unknown, que: string) {
  if (!x) throw new Error(que);
}
const OTRO = "0b7c1d2e-3f40-4a5b-8c6d-7e8f9a0b1c2d";

async function correr(
  opts: {
    sesion?: string | null;
    rechazo?: string;
    fallaAuth?: boolean;
    cuerpo?: unknown;
    cabeceras?: Record<string, string>;
    metodo?: string;
  } = {},
) {
  cierto(mod?.crearHandler, "no existe supabase/functions/clave-provisoria/handler.ts");
  const pasos: string[] = [];
  const log: string[] = [];
  const claves: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig) as (keyof typeof orig)[]) {
    console[k] = (...a: unknown[]) => {
      log.push(
        a.map((x) => x instanceof Error ? x.stack : typeof x === "string" ? x : JSON.stringify(x))
          .join(" "),
      );
    };
  }
  try {
    const h = mod.crearHandler({
      obtenerUsuario: (_: string) =>
        Promise.resolve(opts.sesion === null ? null : { id: opts.sesion ?? "adm" }),
      preparar: (admin: string, usuario: string) => {
        pasos.push(`preparar ${admin} ${usuario}`);
        return Promise.resolve(opts.rechazo ? { ok: false, motivo: opts.rechazo } : { ok: true });
      },
      fijarClave: (_: string, clave: string) => {
        pasos.push("fijar");
        claves.push(clave);
        return opts.fallaAuth
          ? Promise.reject(new Error(`auth caído con ${clave}`))
          : Promise.resolve();
      },
      deshacer: () => {
        pasos.push("deshacer");
        return Promise.resolve();
      },
      cors: () => ({ "Access-Control-Allow-Origin": "https://app.test" }),
      problemaCors: null,
    });
    const metodo = opts.metodo ?? "POST";
    const r: Response = await h(
      new Request("https://fn.local/clave-provisoria", {
        method: metodo,
        headers: opts.cabeceras ?? { Authorization: "Bearer x" },
        ...(metodo === "POST" ? { body: JSON.stringify(opts.cuerpo ?? { usuario_id: OTRO }) } : {}),
      }),
    );
    const texto = await r.text();
    return {
      status: r.status,
      texto,
      json: texto.startsWith("{") ? JSON.parse(texto) : null,
      pasos,
      log: log.join("\n"),
      claves,
      cache: r.headers.get("Cache-Control"),
    };
  } finally {
    Object.assign(console, orig);
  }
}

Deno.test("CF1 · la clave la inventa el servidor, larga y distinta cada vez, y vuelve una vez", async () => {
  const a = await correr(), b = await correr();
  igual(a.status, 200, "estado");
  igual(a.pasos, [`preparar adm ${OTRO}`, "fijar"], "pasos");
  igual(a.json.clave, a.claves[0], "la que muestra es la que puso");
  cierto(a.json.clave.length >= 10, "10 caracteres o más");
  cierto(!/[O0Il1]/.test(a.json.clave), "sin letras que se confunden (O/0, I/l/1)");
  cierto(a.json.clave !== b.json.clave, "dos iguales");
  cierto(/no-store/.test(a.cache ?? ""), "que el navegador no la guarde (Cache-Control: no-store)");
});
Deno.test("CF2 · no se puede elegir la clave desde afuera", async () => {
  const elegida = crypto.randomUUID();
  const a = await correr({ cuerpo: { usuario_id: OTRO, clave: elegida, password: elegida } });
  cierto(a.claves[0] !== elegida, "usó la clave que mandaron");
});
Deno.test("CF3 · la clave no queda en ningún registro, tampoco si algo falla", async () => {
  const a = await correr();
  cierto(!a.log.includes(a.claves[0]), "la clave quedó en el registro");
  const b = await correr({ fallaAuth: true });
  cierto(
    !b.log.includes(b.claves[0]) && !b.texto.includes(b.claves[0]),
    "la clave quedó en el registro o en la respuesta del error",
  );
});
Deno.test("CF4 · si no se pudo cambiar, se deshace y lo dice", async () => {
  const a = await correr({ fallaAuth: true });
  cierto(a.status >= 500, `estado ${a.status}`);
  igual(a.pasos.at(-1), "deshacer", "último paso");
  igual(a.json.success, false, "success");
});
Deno.test("CF5 · rechazado por la base: 403 con el motivo y sin tocar la clave", async () => {
  const a = await correr({ rechazo: "A otro administrador no se le puede poner la clave." });
  igual(a.status, 403, "estado");
  igual(a.pasos.includes("fijar"), false, "tocó la clave");
  cierto(/otro administrador/.test(a.json.error), "sin motivo");
});
Deno.test("CF6 · sin sesión, con la sesión vencida, otro método o un usuario mal escrito: no hace nada", async () => {
  const casos = [
    await correr({ cabeceras: {} }),
    await correr({ sesion: null }),
    await correr({ metodo: "GET" }),
    await correr({ cuerpo: { usuario_id: "x' or 1=1" } }),
    await correr({ cuerpo: {} }),
  ];
  igual(casos.map((c) => c.status), [401, 401, 405, 400, 400], "estados");
  igual(casos.flatMap((c) => c.pasos), [], "pasos");
});
