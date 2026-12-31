# Accesos y secretos

Sin valores de secretos ni credenciales: dónde viven, quién los toca, cuándo se rotan.

## 1. Alta de un usuario de la app

Las reglas técnicas están en `CLAUDE.md`; acá el procedimiento.

1. El dueño o un admin pide el alta: quién, rol, sucursal. Se anota quién lo aprobó.
2. **El signup está cerrado.** El alta es desde la app, en Usuarios → «Nuevo usuario»: un admin elige el rol y una
   sucursal suya, y la app muestra una sola vez la clave provisoria para dictársela. La persona elige la propia al
   entrar. Un administrador no se crea desde la app. Uno creado desde el panel de Supabase nace preventista activo
   de la primera sucursal activa, y después un admin le cambia el rol y la sucursal desde Usuarios.
3. Un admin sólo gestiona usuarios que comparten sucursal con él, y sólo cambia el rol, el activo, el bot o las
   sucursales de quien está en **todas** sus sucursales. Nadie se edita a sí mismo, tampoco un admin.
4. Un usuario con sucursales tiene una por defecto; nadie queda sin sucursal.
5. Si alguien se olvida la clave, un admin de todas sus sucursales le pone una provisoria desde Usuarios: se cierran
   sus sesiones y tiene que elegir otra al entrar. A un admin se la cambia el dueño, en el panel de Supabase.
6. MFA y contraseña: lo configura el dueño en el panel de Supabase Auth. Estado actual: `a confirmar por el dueño`.
7. Si usa el bot, se le genera un código de vinculación (10 minutos, de un solo uso).

## 2. Baja de un usuario

1. **Desactivarlo** en la app (`perfiles.activo = false`) **el mismo día** que se va. Un desactivado no tiene
   ningún rol aunque su token siga vivo, pero el token sigue sirviendo hasta vencer: cerrar sus sesiones desde
   el panel de Supabase Auth.
2. **No se borra**: figura en el historial (pedidos, cobros, auditoría).
3. Desvincular su Telegram (`bot_usuarios.activo = false`).
4. Si es empleado: dar de baja la ficha (`fecha_baja`) tras liquidar; un empleado con comisión sin liquidar no
   cambia de sucursal ni de usuario.
5. Si tenía acceso a paneles (Supabase, GitHub, Coolify, Sentry, Google, Telegram): quitarlo de cada uno y rotar
   lo que conociera (sección 5).
6. Anotar fecha y quién lo hizo.
7. Un usuario que se desactiva no puede quedar sin que la base tenga un admin activo (lo frena un trigger).

## 3. Revisión trimestral de accesos

Cada trimestre (marzo, junio, septiembre y diciembre), el dueño con quien desarrolla. Dura una hora.

**Lista de control:**

- [ ] Usuarios de la app: listar `perfiles` activos con rol y sucursal. ¿Sigue trabajando cada uno? ¿El rol es el mínimo?
- [ ] Admins: ¿cuántos hay? ¿Cada uno es de las sucursales que corresponde?
- [ ] Roles extra (`perfil_roles`) y sucursales extra (`usuario_sucursales`): ¿siguen vigentes?
- [ ] Vinculaciones de Telegram activas (`bot_usuarios`): ¿corresponden a un usuario activo?
- [ ] Empleados dados de baja con usuario activo.
- [ ] Cuentas de paneles: Supabase, GitHub (colaboradores y claves), Coolify, Sentry, Google (Maps y Drive), Telegram (dueño del bot), servidor de backup. ¿Alguien que ya no corresponde?
- [ ] Llaves y tokens personales activos (GitHub PAT, tokens de CLI): ¿siguen en uso?
- [ ] MFA activado en cada cuenta de panel y en admin y encargado de la app (`a confirmar por el dueño`).
- [ ] Acceso a la carpeta de backups y a Drive.

**Registro** (una fila por revisión, fuera del repo si lleva nombres; acá sólo el resultado):

| Fecha | Revisó | Altas/bajas corregidas | Observaciones |
|---|---|---|---|
| — | — | — | Primera revisión pendiente: `a confirmar por el dueño` |

## 4. Dónde viven los secretos (sin valores)

| Secreto | Dónde vive | Quién lo usa |
|---|---|---|
| Claves de la API de Supabase (anon, service role), JWT secret, contraseña de la base | Panel de Supabase | La app (anon), edge functions (service role) |
| Secrets de edge functions (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `GEMINI_API_KEY`, `TELEGRAM_DIGEST_KEY`, claves de OpenAI y Groq si se usan, credenciales de Google) | Secrets de Supabase Functions | Edge functions |
| URL y clave del digest | **Supabase Vault** (`telegram_digest_url`, `telegram_digest_key`), cargados por la pantalla de Vault del panel, nunca por SQL | `telegram_digest_disparar()` |
| Secretos de GitHub Actions (`SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_DB_URL`, `SUPABASE_JWT_SECRET`, `SUPABASE_ACCESS_TOKEN`, `RCLONE_CONFIG_BASE64`, `BACKUP_PASSPHRASE`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BACKUP_CHAT_ID`, `TELEGRAM_DIGEST_KEY`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `BACKUP_LATIDO_API_KEY`, `BACKUP_LATIDO_CHECK_ID`; sólo los nombres) | Secrets del repo en GitHub | Workflows de CI, backup, gates y purga |
| Passphrase del backup | Gestor de contraseñas (copia en un segundo lugar) y el archivo de configuración del servidor de backup | Backup diario y restauración |
| Token del bot de Telegram | Secrets de Supabase y BotFather | Edge functions |
| Variables del front (`VITE_*`: URL y anon key de Supabase, DSN de Sentry, clave de Google Maps) | Variables de Coolify; son públicas por diseño; la clave de Maps se restringe por dominio en Google | Build del front |

Reglas:
- Ningún valor en el repo, issues, PR ni logs. El pre-commit y el CI escanean secretos
  (`scripts/check-secrets.sh`).
- Un valor por entorno: nada de reusar el de producción en pruebas.
- Una clave del front es pública; no se le da poder.
- La clave de un servicio de IA o de Maps lleva tope de gasto y restricción de uso en el panel del proveedor.

## 5. Rotación

| Secreto | Cuándo | Cómo |
|---|---|---|
| Cualquier secreto | Al instante si se expuso, o si se fue quien lo conocía | Generar nuevo, cargarlo en todos los lugares de la sección 4, revocar el viejo, verificar con el workflow o la función que lo usa |
| `TELEGRAM_BOT_TOKEN` | Ante sospecha | BotFather → revocar; actualizar el secret en Supabase; volver a registrar el webhook |
| `TELEGRAM_WEBHOOK_SECRET` y `TELEGRAM_DIGEST_KEY` | Una vez al año y cuando se va quien los conocía | El digest lleva el **mismo valor** en Supabase (secret y Vault) y en GitHub: cambiar los tres juntos y probar con una corrida manual de `telegram-digest.yml` |
| Claves de Supabase (service role, JWT secret) | Una vez al año y ante sospecha | Panel de Supabase; actualizar GitHub Actions, edge functions y quien más las tenga; efecto: los tokens vigentes dejan de servir |
| Contraseña de la base | Una vez al año | Panel; actualizar el secret de la URL de `pg_dump` en Actions y la config del backup |
| Claves de Gemini, OpenAI, Groq, Google | Una vez al año | Panel del proveedor; actualizar secrets de Supabase |
| `RCLONE_CONFIG_BASE64` | Si cambia la cuenta de Drive o ante sospecha | Regenerar la config de rclone ([setup.md](../../scripts/backup/setup.md), paso 3) |
| **Passphrase del backup** | Ver abajo | Ver abajo |

### Passphrase del backup

Sin ella los respaldos no se pueden recuperar; con ella, quien tenga el archivo lee todo.

- Custodia: gestor de contraseñas con el nombre exacto `BACKUP_PASSPHRASE distribuidora-app` y una copia
  separada (`a confirmar por el dueño`: dónde). Un solo lugar es un riesgo.
- En el servidor está en un archivo de texto. Pedir al dueño: permisos del archivo sólo para la cuenta que
  corre la tarea y disco cifrado (`a confirmar por el dueño`).
- Rotarla implica que los respaldos viejos siguen con la clave vieja: **guardar las dos** hasta que los viejos
  salgan por rotación, y anotar la fecha del cambio. Rotación: anual, o al irse alguien que la conocía
  (`a confirmar por el dueño`).
- Después de rotar, probar un restore con [restore-runbook.md](../../scripts/backup/restore-runbook.md) y
  anotar el resultado en [drill-log.md](../../scripts/backup/drill-log.md).

### Secretos de GitHub Actions

Los de alto poder (service role, URL de la base, JWT secret) están a nivel del repo. Pendiente del dueño:
ponerlos en un Environment con aprobadores y sacar el JWT secret si el CI no lo necesita. Hasta entonces,
la protección es que `main` exige PR con checks y que las acciones están fijadas por SHA.
