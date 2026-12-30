// Edge Function: alta-usuario
//
// Un admin da de alta a alguien en una de sus sucursales, con cualquier rol menos administrador. Nace con una
// clave provisoria que inventa el servidor y que se devuelve una sola vez.
//
// Request (POST): { nombre, email, rol, sucursal_id }     Response 200: { success: true, clave }
// Error: { success: false, error } con 4xx/5xx (409: el correo ya está).
//
// El rol y la sucursal no viajan en app_metadata: Auth inserta el usuario antes de guardarlo y
// handle_new_user() no lo vería. Los toma de altas_en_curso, que llena alta_usuario_preparar().
// Variables: APP_ORIGIN (obligatoria, ver _shared/cors.ts) y las SUPABASE_* automáticas.

import { serve } from "std/http/server.ts";
import { leerPreparacion, obtenerUsuarioDelPase } from "../_shared/claveProvisoria.ts";
import { crearCors, problemaDeCors } from "../_shared/cors.ts";
import { getServiceRoleClient } from "../_shared/supabase.ts";
import { crearHandler } from "./handler.ts";

const appOrigin = Deno.env.get("APP_ORIGIN");

serve(crearHandler({
  obtenerUsuario: obtenerUsuarioDelPase,
  preparar: async (p_admin, d) => {
    const { error } = await getServiceRoleClient().rpc("alta_usuario_preparar", {
      p_admin,
      p_email: d.email,
      p_nombre: d.nombre,
      p_rol: d.rol,
      p_sucursal: d.sucursal_id,
    });
    return leerPreparacion(error);
  },
  crear: async (d, clave, p_admin) => {
    const servidor = getServiceRoleClient();
    const { data, error } = await servidor.auth.admin.createUser({
      email: d.email,
      password: clave,
      email_confirm: true,
    });
    if (error || !data?.user) throw Object.assign(new Error("auth"), { code: error?.code });
    const { data: nacioBien, error: sinConfirmar } = await servidor.rpc("alta_usuario_confirmar", {
      p_admin,
      p_email: d.email,
      p_usuario: data.user.id,
    });
    // Nació sin el alta (venció en el medio): tendría la sucursal y el rol del panel. No se deja.
    if (sinConfirmar || nacioBien !== true) {
      const { error: sinBorrar } = await servidor.auth.admin.deleteUser(data.user.id);
      if (sinBorrar) console.error(`[alta-usuario] quedó sin borrar el usuario ${data.user.id}`);
      throw new Error("confirmar");
    }
  },
  deshacer: async (p_admin, d) => {
    const { error } = await getServiceRoleClient().rpc("alta_usuario_deshacer", {
      p_admin,
      p_email: d.email,
    });
    if (error) throw new Error("deshacer");
  },
  cors: crearCors(appOrigin),
  problemaCors: problemaDeCors(appOrigin),
}));
