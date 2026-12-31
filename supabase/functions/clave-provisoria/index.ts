// Edge Function: clave-provisoria
//
// Un admin le pone una clave provisoria a alguien de sus sucursales que no sea otro admin. La inventa el
// servidor, se devuelve una sola vez y no se guarda en ningún lado. Hasta que la persona elija la suya no ve
// ni hace nada (perfiles.clave_provisoria, los helpers de rol).
//
// Request (POST): { usuario_id }          Response 200: { success: true, clave }
// Error: { success: false, error } con 4xx/5xx.
//
// Quién puede lo decide la base (clave_provisoria_preparar), con el id que Auth confirma del pase.
// Variables: APP_ORIGIN (obligatoria, ver _shared/cors.ts) y las SUPABASE_* automáticas.

import { serve } from "std/http/server.ts";
import { leerPreparacion, obtenerUsuarioDelPase } from "../_shared/claveProvisoria.ts";
import { crearCors, problemaDeCors } from "../_shared/cors.ts";
import { getServiceRoleClient } from "../_shared/supabase.ts";
import { crearHandler } from "./handler.ts";

const appOrigin = Deno.env.get("APP_ORIGIN");

serve(crearHandler({
  obtenerUsuario: obtenerUsuarioDelPase,
  preparar: async (p_admin, p_usuario) => {
    const { error } = await getServiceRoleClient().rpc("clave_provisoria_preparar", {
      p_admin,
      p_usuario,
    });
    return leerPreparacion(error);
  },
  fijarClave: async (p_usuario, clave, p_admin) => {
    const servidor = getServiceRoleClient();
    const { error } = await servidor.auth.admin.updateUserById(p_usuario, { password: clave });
    if (error) throw new Error("auth");
    // Por si otro cambio de clave se llevó la marca: sin esto, la que se muestra no sería provisoria.
    const { error: sinMarca } = await servidor.rpc("clave_provisoria_confirmar", {
      p_admin,
      p_usuario,
    });
    if (sinMarca) throw new Error("confirmar");
  },
  deshacer: async (p_admin, p_usuario) => {
    const { error } = await getServiceRoleClient().rpc("clave_provisoria_deshacer", {
      p_admin,
      p_usuario,
    });
    if (error) throw new Error("deshacer");
  },
  cors: crearCors(appOrigin),
  problemaCors: problemaDeCors(appOrigin),
}));
