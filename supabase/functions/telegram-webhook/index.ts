// Edge Function: telegram-webhook
//
// Endpoint que Telegram llama vía setWebhook. El flujo entero vive en
// `request.ts` (handleWebhookRequest) para poder testearlo sin levantar un
// servidor; acá sólo queda el binding HTTP.
//
// ORDEN DE DEPLOY: la migración NNN_ola3_bot (#1690) se aplica ANTES de
// desplegar esta versión. Sin ella el dedup falla abierto: ver dedup.ts.
//
// Variables de entorno requeridas (set en Supabase Dashboard):
//   - SUPABASE_URL                  (auto-inyectada por Supabase)
//   - SUPABASE_SERVICE_ROLE_KEY     (auto-inyectada por Supabase)
//   - TELEGRAM_BOT_TOKEN            (BotFather)
//   - TELEGRAM_WEBHOOK_SECRET       (string random, único por proyecto)

import { serve } from "std/http/server.ts";
import { handleWebhookRequest } from "./request.ts";

serve((req: Request) => handleWebhookRequest(req));
