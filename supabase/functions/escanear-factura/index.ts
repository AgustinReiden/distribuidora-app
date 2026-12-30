// Edge Function: escanear-factura
//
// Lee una factura de proveedor (foto o PDF) con Gemini y devuelve los datos
// estructurados (schema v2) más advertencias de cuadre. Reemplaza al workflow
// de n8n, que era público, sin auth y con la key en el workflow.
//
// Request (POST): el archivo en el cuerpo, con su Content-Type (image/*, application/pdf u
//   octet-stream). No pasa por Storage: la foto no se guarda en ningún lado.
//   Una app sin actualizar manda { path }, el objeto del bucket `facturas` que acaba de subir,
//   con la forma `<sucursal_id>/<uuid>.<ext>` (ver ruta.ts): se baja, se borra y se lee.
// Response 200: { success: true, data: FacturaV2, advertencias, modelo }
// Error:        { success: false, error } con 4xx/5xx (mensajes para el usuario).
//
// Variables de entorno:
//   - GEMINI_API_KEY        (secret, ya existe — la usa también el bot)
//   - FACTURA_GEMINI_MODEL  (opcional) — default en extraccion.ts
//   - APP_ORIGIN            (obligatorio desde H4 de #1801) — origen(es) del front para
//                           CORS. Sin él (o con "*") la función contesta 500 y no atiende.
//   - SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY (auto)
//
// Autorización: JWT + rol admin/encargado en la sucursal activa (auth.ts),
// ANTES de descargar nada o de llamar a Gemini. Después, una unidad del cupo del
// usuario (cupo.ts, mig 598), y el costo de cada escaneo entra en el techo del
// mes del asistente (H4 de #1801).

import { serve } from "std/http/server.ts";
import { callGemini } from "../_shared/gemini/client.ts";
import { getServiceRoleClient } from "../_shared/supabase.ts";
import { autorizarEscaneo, crearDepsAutorizacionEscaneo } from "./auth.ts";
import { crearCors, crearHandler, problemaDeCors } from "./handler.ts";
import { consumirCupoFactura } from "./cupo.ts";
import { registrarCosto } from "../_shared/llm/presupuesto.ts";
import { modeloFactura } from "./extraccion.ts";
import { BUCKET_FACTURAS } from "./ruta.ts";

const depsAuth = crearDepsAutorizacionEscaneo();
const modelo = modeloFactura((k) => Deno.env.get(k));
const appOrigin = Deno.env.get("APP_ORIGIN");

const handler = crearHandler({
  autorizar: (req) => autorizarEscaneo(req, depsAuth),
  descargar: async (objeto) => {
    const { data, error } = await getServiceRoleClient().storage.from(BUCKET_FACTURAS).download(objeto);
    if (error || !data) return null;
    return new Uint8Array(await data.arrayBuffer());
  },
  borrar: async (objeto) => {
    const { error } = await getServiceRoleClient().storage.from(BUCKET_FACTURAS).remove([objeto]);
    if (error) throw error;
  },
  generar: (pedido) => callGemini(pedido, { model: modelo }),
  geminiConfigurado: !!Deno.env.get("GEMINI_API_KEY"),
  modelo,
  cors: crearCors(appOrigin),
  problemaCors: problemaDeCors(appOrigin),
  // Con service_role: la RPC es sólo de server (mig 598), y el usuario ya se resolvió del JWT.
  consumirCupo: (usuarioId) =>
    consumirCupoFactura(async (id, maxPorMinuto, maxPorDia) => {
      const { data, error } = await getServiceRoleClient().rpc("escanear_factura_consumir_cupo", {
        p_usuario_id: id,
        p_max_por_minuto: maxPorMinuto,
        p_max_por_dia: maxPorDia,
      });
      return { data, error: error ? { message: error.message } : null };
    }, usuarioId),
  // Sin chat: suma al total del mes, no a la parte de un chat del bot.
  registrarCosto: (usd) => registrarCosto(getServiceRoleClient(), usd, 1),
});

serve(handler);
