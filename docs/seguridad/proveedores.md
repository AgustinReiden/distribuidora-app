# Proveedores que reciben datos

Armado desde `supabase/functions`, `src/lib/sentry.ts` y `scripts/backup` el 2026-12-17. Región, DPA y plan no
se pueden saber desde el repo: quedan `a confirmar por el dueño`. Cuando se confirmen, se anota la fecha y
dónde está el documento (no se sube al repo público).

| Proveedor | Qué recibe | De dónde sale | Región | DPA / cláusulas | Plan y retención |
|---|---|---|---|---|---|
| **Supabase** | Toda la base, archivos de facturas, usuarios y sesiones; secretos de funciones y Vault | Es la plataforma | `sa-east-1` según `restore-runbook.md`; `a confirmar por el dueño` | `a confirmar por el dueño` | `a confirmar por el dueño` |
| **Coolify** (self-hosted o nube: `a confirmar por el dueño`) | Sólo el front compilado; sin datos de clientes | Deploy | `a confirmar por el dueño` | `a confirmar por el dueño` | — |
| **GitHub** | El código (público), logs de Actions, secretos de Actions | Repo | `a confirmar por el dueño` | `a confirmar por el dueño` | Retención de logs: `a confirmar por el dueño` |
| **Sentry** | Errores, trazas (20 % en prod) y replay (10 % de sesiones, 100 % de las que fallan) del front, con id, email y nombre del usuario conectado; texto e inputs enmascarados y datos redactados antes de enviar (`redactSensitiveData`) | `src/lib/sentry.ts` | `a confirmar por el dueño` | `a confirmar por el dueño` | `a confirmar por el dueño` |
| **Telegram** | Mensajes y audios de los usuarios con el bot; las respuestas del bot y el resumen diario (importes y datos de negocio, nombres de clientes en las consultas); `telegram_user_id` y username | `_shared/telegram.ts`, `telegram-webhook`, `telegram-digest` | Servidores propios de Telegram; sin región elegible | Términos de Telegram; no hay DPA firmable: `a confirmar por el dueño` | Lo que el usuario guarde en su chat |
| **Google Gemini** (AI Studio, API) | Texto del usuario, resultados de las herramientas del bot (datos de clientes, pedidos, saldos según la consulta), audios a transcribir, imágenes de facturas | `_shared/gemini`, `_shared/transcribe/gemini.ts`, `escanear-factura` | `a confirmar por el dueño` | `a confirmar por el dueño`: si la clave es de AI Studio gratuito o de pago cambia si Google usa los datos para entrenar | `a confirmar por el dueño` |
| **OpenAI** | Igual que Gemini, si el modelo o la transcripción se configuran con OpenAI | `_shared/llm/openai.ts`, `_shared/transcribe/openai.ts` | `a confirmar por el dueño` | `a confirmar por el dueño`; `a confirmar por el dueño` si está en uso | `a confirmar por el dueño` |
| **Groq** | Audios a transcribir, si se configura | `_shared/transcribe/groq.ts` | `a confirmar por el dueño` | `a confirmar por el dueño`; `a confirmar por el dueño` si está en uso | `a confirmar por el dueño` |
| **Google Maps Platform** | Texto que se escribe en el autocompletado de dirección (front); direcciones y coordenadas de clientes y puntos de visita (Routes API y Route Optimization desde `optimizar-ruta`) | `AddressAutocomplete`, `optimizar-ruta` | `a confirmar por el dueño` | `a confirmar por el dueño` | — |
| **Google Drive** (copia mensual) | Copia cifrada de la base | `.github/workflows/backup.yml` (rclone) | `a confirmar por el dueño` | `a confirmar por el dueño`; el contenido va cifrado con una passphrase que Google no tiene | Retención según `scripts/backup/retention.sh` |
| **Hostinger** (dominio) | Ninguno; sólo la titularidad del dominio | — | — | — | — |
| **n8n** | Nada desde el código actual; queda el proxy `N8N_UPSTREAM` en el Dockerfile | `Dockerfile` | `a confirmar por el dueño` | Si se apaga, se tacha de la lista | — |

## Lo que se pide a cada proveedor

1. **DPA** (o términos equivalentes) y su fecha, guardado fuera del repo.
2. **Región** donde se guardan los datos y si hay transferencia fuera de Argentina. La Ley 25.326 (art. 12)
   exige nivel adecuado de protección o garantías para transferir datos a otros países: `a confirmar por el
   dueño` con el asesor legal.
3. **Uso para entrenar modelos** (Gemini, OpenAI, Groq): confirmar que está desactivado o que no aplica al plan.
4. **Subencargados** y aviso de brechas: cuánto tardan en avisar.

## Alta de un proveedor nuevo

Antes de mandarle datos personales: agregar la fila acá, la entrada en
[inventario-de-activos.md](inventario-de-activos.md) y, si cambia un tratamiento,
[registro-de-tratamientos.md](registro-de-tratamientos.md); pedir el DPA. Todo en el mismo PR que mande el primer dato.
