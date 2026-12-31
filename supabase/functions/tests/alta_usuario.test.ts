// F · La función del servidor que da de alta, sin red.
// Contrato: supabase/functions/alta-usuario/handler.ts, crearHandler({obtenerUsuario, preparar, crear, deshacer, cors, problemaCors}).
//   POST {nombre, email, rol, sucursal_id} → 200 {success:true, clave}; si no, {success:false, error} sin la clave.
import * as handler from "../alta-usuario/handler.ts";

// deno-lint-ignore no-explicit-any
const mod: any = handler;
function cierto(x: unknown, que: string) {
  if (!x) throw new Error(que);
}
const DATOS = { nombre: "Nadia", email: " Nadia@Ensayo.invalid ", rol: "deposito", sucursal_id: 2 };

async function correr(
  o: {
    sesion?: null;
    rechazo?: string;
    falla?: string;
    cuerpo?: unknown;
    sinCabecera?: boolean;
    metodo?: string;
  } = {},
) {
  cierto(mod?.crearHandler, "no existe supabase/functions/alta-usuario/handler.ts");
  const pasos: string[] = [], log: string[] = [], claves: string[] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
  for (const k of Object.keys(orig) as (keyof typeof orig)[]) {
    console[k] = (...a: unknown[]) => {
      log.push(a.map((x) => x instanceof Error ? x.stack : JSON.stringify(x)).join(" "));
    };
  }
  try {
    const h = mod.crearHandler({
      obtenerUsuario: () => Promise.resolve(o.sesion === null ? null : { id: "beto" }),
      // deno-lint-ignore no-explicit-any
      preparar: (admin: string, d: any) => {
        pasos.push(`preparar ${admin} ${d.email} ${d.rol} ${d.sucursal_id}`);
        return Promise.resolve(o.rechazo ? { ok: false, motivo: o.rechazo } : { ok: true });
      },
      crear: (_: unknown, clave: string) => {
        pasos.push("crear");
        claves.push(clave);
        return o.falla
          ? Promise.reject(Object.assign(new Error(`falló con ${clave}`), { code: o.falla }))
          : Promise.resolve();
      },
      deshacer: () => {
        pasos.push("deshacer");
        return Promise.resolve();
      },
      cors: () => ({}),
      problemaCors: null,
    });
    const metodo = o.metodo ?? "POST";
    const r: Response = await h(
      new Request("https://fn.local/alta-usuario", {
        method: metodo,
        headers: o.sinCabecera ? {} : { Authorization: "Bearer x" },
        ...(metodo === "POST" ? { body: JSON.stringify(o.cuerpo ?? DATOS) } : {}),
      }),
    );
    const texto = await r.text();
    return {
      s: r.status,
      texto,
      j: texto.startsWith("{") ? JSON.parse(texto) : null,
      pasos,
      log: log.join("\n"),
      claves,
      cache: r.headers.get("Cache-Control") ?? "",
    };
  } finally {
    Object.assign(console, orig);
  }
}
Deno.test("FF1 · valida, crea y devuelve la clave una vez; el correo va sin espacios y en minúsculas", async () => {
  const a = await correr({ cuerpo: { ...DATOS, clave: "elegida-123" } });
  cierto(
    a.s === 200 && a.pasos.join("|") === "preparar beto nadia@ensayo.invalid deposito 2|crear",
    `${a.s} ${a.pasos}`,
  );
  cierto(
    a.j.clave === a.claves[0] && a.j.clave.length >= 10 && a.j.clave !== "elegida-123",
    "la clave la inventa el servidor",
  );
  cierto(/no-store/.test(a.cache), "Cache-Control: no-store");
  cierto(!a.log.includes(a.claves[0]), "la clave quedó en el registro");
});
Deno.test("FF2 · rechazado por la base: 403 con el motivo y no crea nada", async () => {
  const a = await correr({ rechazo: "No sos admin de esa sucursal." });
  cierto(
    a.s === 403 && !a.pasos.includes("crear") && /esa sucursal/.test(a.j.error),
    `${a.s} ${a.texto}`,
  );
});
Deno.test("FF3 · si el correo ya está o algo falla, deshace, lo dice y no muestra la clave", async () => {
  const a = await correr({ falla: "email_exists" }), b = await correr({ falla: "otra" });
  cierto(a.s === 409 && /correo/i.test(a.j.error), `${a.s} ${a.texto}`);
  cierto(b.s >= 500, `${b.s}`);
  for (const x of [a, b]) {
    cierto(
      x.pasos.at(-1) === "deshacer" && !x.log.includes(x.claves[0]) &&
        !x.texto.includes(x.claves[0]),
      "no deshizo, o mostró la clave",
    );
  }
});
Deno.test("FF4 · sin sesión, otro método o datos incompletos: no hace nada", async () => {
  const c = [
    await correr({ sinCabecera: true }),
    await correr({ sesion: null }),
    await correr({ metodo: "GET" }),
    await correr({ cuerpo: { ...DATOS, email: "nadia" } }),
    await correr({ cuerpo: { ...DATOS, nombre: " " } }),
    await correr({ cuerpo: { ...DATOS, sucursal_id: undefined } }),
  ];
  cierto(
    c.map((x) => x.s).join() === "401,401,405,400,400,400" && c.every((x) => !x.pasos.length),
    c.map((x) => x.s).join(),
  );
});
