// El pedido de una clave provisoria, sin red (deps inyectadas), para probarlo con `deno test`.

import {
  atender,
  type DepsComunes,
  intentarDeshacer,
  inventarClave,
  type Preparacion,
} from "../_shared/claveProvisoria.ts";

export interface ClaveProvisoriaDeps extends DepsComunes {
  /** La base decide si ese admin puede con ese usuario, y deja anotado que la clave que viene es provisoria. */
  preparar: (adminId: string, usuarioId: string) => Promise<Preparacion>;
  /** Cambia la clave en Auth, que además le cierra las sesiones. */
  fijarClave: (usuarioId: string, clave: string, adminId: string) => Promise<void>;
  deshacer: (adminId: string, usuarioId: string) => Promise<void>;
}

const NOMBRE = "clave-provisoria";
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function crearHandler(deps: ClaveProvisoriaDeps): (req: Request) => Promise<Response> {
  return atender(NOMBRE, deps, async (adminId, cuerpo, responder) => {
    const usuarioId = cuerpo.usuario_id;
    if (typeof usuarioId !== "string" || !UUID.test(usuarioId)) {
      return responder(400, { success: false, error: "Falta decir a qué usuario." });
    }
    const permiso = await deps.preparar(adminId, usuarioId);
    if (!permiso.ok) {
      return responder(permiso.status ?? 403, { success: false, error: permiso.motivo });
    }

    const clave = inventarClave();
    try {
      await deps.fijarClave(usuarioId, clave, adminId);
    } catch {
      // Sin el detalle: el error de Auth podría traer la clave.
      console.error(`[${NOMBRE}] no se pudo cambiar la clave`);
      await intentarDeshacer(NOMBRE, () => deps.deshacer(adminId, usuarioId));
      return responder(502, {
        success: false,
        error: "No se pudo poner la clave. Probá de nuevo.",
      });
    }
    return responder(200, { success: true, clave });
  });
}
