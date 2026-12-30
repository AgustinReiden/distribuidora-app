# Inventario de activos

Armado desde el repo el 2026-12-17. Dueño de cada activo: `a confirmar por el dueño` salvo donde el repo lo
dice. Mientras no se confirme, el responsable de todos es el dueño (ver [política](politica-de-seguridad.md)).
Sin valores de secretos ni URLs privadas.

**Criticidad:** Alta = sin esto no se vende o se pierden datos; Media = degrada una función; Baja = comodidad.

## Plataforma y código

| Activo | Para qué | Datos que toca | Dueño | Criticidad |
|---|---|---|---|---|
| Proyecto Supabase de producción (Postgres, Auth, Storage, Vault) | Base de datos, usuarios, archivos de facturas, secretos del digest | Todos los datos de la app | `a confirmar por el dueño` | **Alta** |
| Edge functions (`telegram-webhook`, `telegram-digest`, `escanear-factura`, `optimizar-ruta`, `clave-provisoria`, `alta-usuario`) | Bot de Telegram, resumen diario, lectura de facturas con IA, optimización de rutas, claves provisorias y alta de usuarios | Datos de negocio y de clientes en tránsito | Desarrollo | Alta (bot y digest: Media) |
| Coolify + dominio de producción | Hospeda el front (Docker + Nginx); deploy por push a `main`. La config real de Nginx vive en el panel | Ninguno guardado; sirve la app | `a confirmar por el dueño` | **Alta** |
| Registrador del dominio (Hostinger, según `docs/DEPLOY_GUIDE.md`) | Dominio de producción | Ninguno | `a confirmar por el dueño` | Alta |
| Repositorio GitHub (público) y GitHub Actions | Código, CI, gates diarios contra prod, backup mensual, purga de retención, digest de respaldo | Secretos de Actions (service role, DB URL, JWT secret, rclone, passphrase de backup, claves del digest); sin datos de clientes | Desarrollo | **Alta** |
| Supabase CLI / migraciones (`migrations/`) | Cambios de esquema | Ninguno | Desarrollo | Alta |

## Respaldos

| Activo | Para qué | Datos que toca | Dueño | Criticidad |
|---|---|---|---|---|
| Servidor Windows de backup (tarea diaria 03:00, ver `scripts/backup/windows/`) | Backup diario cifrado de la base | Copia completa cifrada; en el mismo servidor, el archivo con la passphrase | `a confirmar por el dueño` | **Alta** |
| Carpeta de red del backup diario | Destino del diario | Copia completa cifrada | `a confirmar por el dueño` | Alta |
| Google Drive (copia mensual, vía rclone desde Actions) | Copia fuera del local | Copia completa cifrada | `a confirmar por el dueño` | Alta |
| Gestor de contraseñas (passphrase del backup) | Custodia de la clave | La passphrase | `a confirmar por el dueño` | **Alta** |

## Terceros que reciben datos

El detalle de qué reciben, región y DPA está en [proveedores.md](proveedores.md).

| Activo | Para qué | Dueño | Criticidad |
|---|---|---|---|
| Sentry (SaaS) | Errores, rendimiento y replay de sesión del front | `a confirmar por el dueño` | Media |
| Bot de Telegram (Telegram) | Canal del bot y del resumen diario para admins y personal vinculado | `a confirmar por el dueño` | Media |
| Google Gemini (AI Studio) | Agente del bot, transcripción de audio, lectura de facturas | `a confirmar por el dueño` | Media |
| OpenAI | Modelo alternativo del bot y transcripción de audio (`_shared/llm`, `_shared/transcribe`) | `a confirmar por el dueño` | Baja (alternativo) |
| Groq | Transcripción de audio alternativa (`_shared/transcribe/groq.ts`) | `a confirmar por el dueño` | Baja (alternativo) |
| Google Maps Platform (front: `VITE_GOOGLE_API_KEY`; Routes y Route Optimization desde `optimizar-ruta`) | Mapas, autocompletado de dirección, rutas | `a confirmar por el dueño` | Media |
| n8n (proxy `N8N_UPSTREAM` en el Dockerfile) | **El código ya no lo usa** para facturas ni rutas (`.env.example`); queda el proxy en la imagen. `a confirmar por el dueño`: si la instancia sigue encendida; si no, apagarla y sacar el proxy | `a confirmar por el dueño` | Baja |

## Dispositivos y cuentas

| Activo | Nota |
|---|---|
| PC del desarrollador | Disco cifrado: `a confirmar por el dueño`. Tiene tokens de CLI y acceso a paneles. |
| PWA instalada en los teléfonos del personal | Guarda sesión y una cola local; se limpia al cerrar sesión. Teléfonos propios o de la empresa: `a confirmar por el dueño`. |
| Cuentas de paneles (Supabase, GitHub, Coolify, Sentry, Google, Telegram) | Una persona por cuenta; MFA: `a confirmar por el dueño`. Ver [accesos-y-secretos.md](accesos-y-secretos.md). |

## Mantenimiento

Se revisa en la revisión anual y cada vez que se suma o se quita un proveedor o un servicio. Quien lo agrega
actualiza este inventario, [proveedores.md](proveedores.md) y, si toca datos personales,
[registro-de-tratamientos.md](registro-de-tratamientos.md), en el mismo PR.
