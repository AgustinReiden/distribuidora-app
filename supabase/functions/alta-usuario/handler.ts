// El alta de un usuario desde la app, sin red (deps inyectadas), para probarla con `deno test`.

import {
  atender,
  type DepsComunes,
  intentarDeshacer,
  inventarClave,
  type Preparacion,
} from "../_shared/claveProvisoria.ts";

export interface DatosAlta {
  nombre: string;
  email: string;
  rol: string;
  sucursal_id: number;
}

export interface AltaUsuarioDeps extends DepsComunes {
  /** La base valida los datos y si ese admin puede en esa sucursal, y deja el alta esperando a ese correo. */
  preparar: (adminId: string, datos: DatosAlta) => Promise<Preparacion>;
  /** Lo crea en Auth. Rechaza con `code: 'email_exists'` si el correo ya está. */
  crear: (datos: DatosAlta, clave: string, adminId: string) => Promise<void>;
  deshacer: (adminId: string, datos: DatosAlta) => Promise<void>;
}

const NOMBRE = "alta-usuario";
const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function leerDatos(c: Record<string, unknown>): DatosAlta | string {
  const nombre = typeof c.nombre === "string" ? c.nombre.trim() : "";
  const email = typeof c.email === "string" ? c.email.trim().toLowerCase() : "";
  const sucursal = c.sucursal_id;
  if (!nombre) return "Escribí el nombre.";
  if (!CORREO.test(email)) return "Ese correo no es válido.";
  if (typeof c.rol !== "string" || !c.rol) return "Elegí el rol.";
  if (typeof sucursal !== "number" || !Number.isSafeInteger(sucursal)) return "Elegí la sucursal.";
  return { nombre, email, rol: c.rol, sucursal_id: sucursal };
}

export function crearHandler(deps: AltaUsuarioDeps): (req: Request) => Promise<Response> {
  return atender(NOMBRE, deps, async (adminId, cuerpo, responder) => {
    const datos = leerDatos(cuerpo);
    if (typeof datos === "string") return responder(400, { success: false, error: datos });

    const permiso = await deps.preparar(adminId, datos);
    if (!permiso.ok) {
      return responder(permiso.status ?? 403, { success: false, error: permiso.motivo });
    }

    const clave = inventarClave();
    try {
      await deps.crear(datos, clave, adminId);
    } catch (e) {
      await intentarDeshacer(NOMBRE, () => deps.deshacer(adminId, datos));
      if ((e as { code?: unknown } | null)?.code === "email_exists") {
        return responder(409, { success: false, error: "Ya hay un usuario con ese correo." });
      }
      // Sin el detalle: el error de Auth podría traer la clave.
      console.error(`[${NOMBRE}] no se pudo crear el usuario`);
      return responder(502, { success: false, error: "No se pudo dar de alta. Probá de nuevo." });
    }
    return responder(200, { success: true, clave });
  });
}
