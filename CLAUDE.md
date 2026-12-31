# CLAUDE.md

App de gestión para una distribuidora de alimentos. React 19 + Vite en el front,
Supabase (Postgres + Auth + RLS) en el back, edge functions en Deno.

## Correr y verificar

En un worktree, `npm ci` primero (ver Trampas). Antes de dar algo por terminado corré las
cuatro: `typecheck`, `lint`, `test:run`, `build`.
El pre-commit ya corre `check-secrets.sh`, `lint-staged` y los tests relacionados con lo que cambió (`npm run test:commit`, `scripts/tests-del-commit.sh`: `vitest related` más los tests que leen el árbol desde el disco). Lo que no termina bien se repite solo **una** vez, y si pasa el commit sigue y queda anotado en `<git común>/tests-repetidos.log` (decisión del dueño del 23/12: con la máquina cargada se caía por tiempo un test distinto en cada commit); el CI no repite. La suite entera corre en el CI (`ci.yml`, job `test`); el pre-commit sólo la corre si cambia la config, el setup de los tests o una dependencia.

E2E: `npm run test:e2e` (Playwright, chromium).

`npm run check:migrations` **no corre localmente**: necesita `SUPABASE_URL` y
`SUPABASE_SERVICE_ROLE_KEY`, que no están en `.env`. Es un gate de CI
(`.github/workflows/integridad.yml`), no un comando de desarrollo.

Los gates de SQL y los ensayos `scripts/test-*.sql` corren **en cada PR que toca SQL**
(`.github/workflows/sql-local.yml`, #1601; qué es SQL lo dice `scripts/ci/toca-sql.sh`, y si no hay
nada el job termina bien enseguida, porque es un control exigido): sobre una base local de Docker armada con
la foto del esquema de prod (`esquema-base.yml`, sin datos; sin foto, o con más de 48 horas, el job
falla: se dispara a mano) más las migraciones que la foto no tiene (las numeradas que se aplicaron
después de tomarla y las `NNN_*.sql` del PR). El PR tiene que estar al día con main.
El cron de `integridad.yml` queda para lo que sólo se ve con los datos de prod. Un gate o un
ensayo nuevo corre ahí sin secrets; si encuentra algo que hoy está así a propósito, va a su lista
de excepciones (`scripts/*-permitidas.json`, `ensayos-sql-excepciones.json`) con su motivo, y la
lista **sólo se achica**. Localmente: `GATE_DB_CONTENEDOR=<contenedor> bash scripts/ci/gates-locales.sh`
(la base se arma con `scripts/concurrencia/docker-local.mjs` y la semilla de `scripts/ci/`; esa semilla
y ese criterio de «ensayo OK» son los del CI).
**Un ensayo que vigila rendimiento cuenta trabajo, no segundos** (C8 de #1603): bloques tocados
(`pg_stat_get_xact_blocks_fetched`), WAL y llamadas por fila, y la forma (los últimos lotes no cuestan
más que los primeros); el tiempo, sólo contra una referencia medida en el mismo runner. Y analiza lo
que inserta (`ANALYZE`): el plan de un ensayo sale de lo que el autovacuum dejó después del ensayo
anterior, y un plan que elige el índice equivocado tarda 10 veces más sin que el código haya cambiado
(`test-precios-masivo-30000-1561.sql`; los controles negativos están en `scripts/ci/gates-muerden.sh`).

Después de una carga masiva de datos (una importación, la base inicial de un comercio nuevo) se corre
`ANALYZE`: con estadísticas viejas el planner cree que `pedidos` y `pedido_items` están casi vacías, arma
nested loops, y el gerencial, `tablero_categorias`, el bot y Rendimiento pasan el timeout de 8 s (N8 de
#1603). Se mide con `scripts/tiempos-ventas-estadisticas-viejas-ola2-1603.sql`.

Deploy: push a `main` → webhook de Coolify. La config de nginx de producción **vive en el
panel de Coolify**, no en el `nginx.conf` del repo — editar el repo no cambia nada.
Verificá siempre con `curl -I`, nunca leyendo el archivo.

## Dónde va cada cosa

Cada hecho vive en **un** solo lugar, elegido por quién lo verifica:

| Quién lo verifica | Dónde vive |
|---|---|
| Un script o CI | un test o un check |
| Regla que aplica siempre | este archivo |
| Algo por hacer | **issue de GitHub** |
| Por qué este código es así | comentario al lado del código |
| Hecho externo, no está en el repo | memoria |

Si no entra claro en una caja, probablemente no hace falta escribirlo.

## Estructura

- `src/components/containers/` — donde viven de verdad los handlers y los modales
- `src/hooks/queries/` — capa de datos (TanStack Query). Es la que se usa.

La política comercial configurable no vive en el código: está en la tabla
`politicas_comerciales` (una fila por sucursal) y se edita en `/configuracion`. Un
parámetro de negocio que cambia va ahí, no en una constante, una env var ni una columna
suelta en `sucursales`.

## Convenciones

- **Nada de refactors de paso.** Un bug que no es el que viniste a arreglar → issue.
- Lógica de negocio en `src/utils/` con tests, no adentro de los componentes.
- **Antes de escribir o aplicar SQL que toque stock, lotes, costos, compras, regalos o
  combos, leé `migrations/CLAUDE.md`**: ahí viven sus reglas completas, aunque no abras
  esa carpeta (una migración aplicada por MCP no la abre).
- Los schemas Zod de un modal lazy van **co-locados en el modal**, no importados de un
  chunk compartido: si no, un bundle viejo del PWA valida contra un schema desincronizado
  y tira "Invalid input" sin ningún error de chunk.
- El cuerpo de un PR cierra issues con `Closes #N` (en inglés): GitHub no reconoce
  `Cierra #N`, y un issue resuelto que queda abierto es un pendiente fantasma. Pasó con
  el #640.
- **Toda función nueva** de `public` nace con `EXECUTE` para `PUBLIC` — sea `SECURITY
  DEFINER` o no — y Supabase además se lo concede a `anon` por separado. Hay que
  **revocar las dos mitades en la misma migración** (`REVOKE ... FROM PUBLIC, anon`);
  `GRANT TO authenticated` no lo revierte. El gate de CI (`scripts/check-permisos.mjs`)
  falla ante **cualquier** función alcanzable con la anon key, no solo las definer.
  Una función de **trigger** no necesita `EXECUTE` para nadie: la invoca el executor como
  parte del DML, no el caller. Dejala en `postgres` + `service_role`, como
  `completar_origen_precio_item` (148) o `validar_precio_item_pedido`. Desde la 405 (#1245)
  `check-permisos.mjs` falla si una función `RETURNS trigger` tiene EXECUTE para `anon` o
  `authenticated`.
  Y una función que **sólo corre desde el server** —una edge function, un cron— se revoca a
  las **tres**: `REVOKE ... FROM PUBLIC, anon, authenticated`. La receta de dos mitades de
  arriba es para las RPCs que el frontend sí llama; aplicada a una función de server deja el
  `GRANT` default a `authenticated` en pie, y el gate **no lo ve** —`check-permisos.mjs`
  falla ante lo alcanzable con la **anon key**, no con una sesión—. Pasó con
  `bot_digest_destinatarios` (261, corregida en la 262): devolvía los `telegram_user_id` de
  todos los admins y cualquier preventista logueado podía enumerarlos.
- **El search_path termina en `pg_temp`** (mig 531, B15 de #1603), en dos mitades: toda `SECURITY DEFINER`
  nueva o reemplazada fija `SET search_path = public, pg_temp`; y **toda función que fije
  search_path, definer o no**, lo termina en `pg_temp` (`public, pg_temp`, o el suyo con `pg_temp`
  al final). Sin `pg_temp` escrito, Postgres busca primero en las tablas temporales de la sesión:
  una `perfiles` temporal del que llama hacía que `es_admin()` le diera true, y una INVOKER con su
  propio `SET search_path = public` que llama una definer corre como postgres y hace lo mismo. Una
  INVOKER que no fija search_path está bien (hereda el de quien la llama; una SQL sin `SET` se
  inlinea, como `_cliente_visible`). Un `CREATE OR REPLACE` sin el `SET` lo pierde, y copiar el
  `SET search_path TO 'public'` de una función vieja lo vuelve a abrir. Lo vigila
  `scripts/check-search-path.mjs`, sin lista de permitidas.
- **El alta de un usuario no le cree al usuario, y el admin gestiona a los de sus sucursales**
  (migs 403b y 404, #1243 y #1244). `handle_new_user()` toma el rol y la sucursal de
  `raw_app_meta_data`, que por la admin API no llega: GoTrue inserta la fila y lo escribe después. Por eso
  el alta desde la app (`alta-usuario`) deja antes lo pedido en `altas_en_curso`, ya validado, y el trigger
  lo toma por el correo. Nunca los toma de `raw_user_meta_data`, que escribe el que se registra; de ahí sólo
  sale el nombre. Sin app_metadata (el alta del panel) nace preventista activo de la primera
  sucursal activa, nunca de una sucursal fija (1596-b5, decisión del dueño). El
  signup queda cerrado en el panel, y `scripts/check-auth.mjs` falla si se abre o si un trigger
  de `auth.users` lee el metadata del usuario para algo más. Para **ver** a un usuario, el admin
  tiene que compartir una sucursal con él (`admin_comparte_sucursal_con`). Para **cambiarle**
  el rol, el activo, el bot o sus sucursales (`asignar_usuario_sucursal`, #1291) tiene que estar
  en **todas** sus sucursales (`admin_abarca_sucursales_de`), porque el rol y el activo valen
  para todas (decisión del dueño). Nadie queda sin sucursal: un usuario sin ninguna no es de
  ningún admin. Y quien tiene sucursales tiene una default: asignar sin default la que ya lo era
  la conserva, y desasignar la default pasa la marca a otra (1596-b4, 1561-b3). Toda rama admin de una policy mira la sucursal, y `scripts/check-rama-admin.mjs`
  lo vigila; sus excepciones van con su huella y su motivo. Una RPC SECURITY DEFINER no pasa por
  RLS: la que reciba un usuario o una sucursal lo acota, y `scripts/check-rpcs-definer.mjs` falla
  ante una que no esté en `scripts/rpcs-definer-permitidas.json`, que sólo se achica.
- **Un desactivado no tiene ningún rol, aunque su token siga vivo** (#1474). El ban de Auth no
  invalida un access token ya emitido, así que `es_admin`, `es_encargado_o_admin`,
  `es_preventista`, `es_transportista` dan false y `current_sucursal_id` da NULL para
  `perfiles.activo = false`. Un helper de rol nuevo mira `activo` igual, y una RPC que decide por
  el rol de quien llama usa esos helpers o mira `activo` (#1490): `scripts/check-rol-sin-activo.mjs`
  falla ante una lectura de `perfiles.rol` de `auth.uid()` (o de un alias) sin `activo`, salvo las
  de `scripts/rol-sin-activo-permitidas.json`, que sólo se achica. Una **policy** tampoco lee el rol
  sin `activo` (1564-b11 de #1603): usa los helpers o suma `COALESCE(activo, true)` a la subconsulta
  sobre `perfiles` (el depósito no tiene helper), y el mismo gate falla ante cualquiera, sin lista
  de permitidas. Nadie edita su propio
  perfil ni sus propios roles extra, tampoco un admin (decisión del dueño): `perfiles` se escribe por
  `perfiles_update_admin` (un admin que abarca las sucursales del otro), y `trg_perfiles_nadie_se_edita`
  y `trg_perfil_roles_nadie_se_asigna` rechazan con el motivo la fila propia de quien escribe como
  `authenticated` (el REST y las RPC INVOKER; el server y las definer no pasan por ahí). Al único admin
  lo corrige el server. Y ningún
  `UPDATE` ni `DELETE` de `perfiles` deja la base sin un admin activo (`perfiles_guard_desactivacion`).
- **Con una clave provisoria sin cambiar, o con la sesión cerrada, tampoco hay rol ni sucursal** (decisión del
  dueño del 29/12). Los helpers miran, al lado de `activo`, `NOT clave_provisoria AND public._sesion_abierta()`:
  un pase ya emitido vive cerca de una hora y seguía leyendo después de cambiarle la clave a un teléfono robado.
  Una función nueva que lea `activo` de `auth.uid()` lleva las dos cosas (la U9 de
  `test-usuarios-claves-y-sucursales.sql` lo vigila). La marca la ponen y la sacan sólo la clave
  (`trg_auth_users_clave`) y el alta; `perfiles` se escribe por REST columna por columna para que nadie la apague.
  Un admin no le pone una provisoria a otro admin (tampoco a quien lo fue en los últimos 7 días: bajándolo de rol
  un rato se salteaba) ni da de alta a uno (decisión del dueño).
  Una sesión cerrada no da error, da listas vacías: la app pregunta `mi_sesion_abierta()` al abrir y al revalidar el
  perfil (`useAuth`), y manda al ingreso con el motivo.
- **El rol es uno solo en toda sucursal: `perfiles.rol`** (mig 486, #1519). Lo que cambia por
  sucursal son los extra de `perfil_roles`. `usuario_sucursales` ya no tiene columna `rol`
  (#1525): nombrarla en un `select` rompe la consulta entera. `_rol_en_sucursal(uid, suc)` da
  `perfiles.rol` si el usuario es de esa sucursal.
- **El path de un bucket privado empieza por la sucursal** (`<sucursal_id>/…`, #1474). Sus
  policies comparan `(storage.foldername(name))[1]` con la sucursal ACTIVA,
  `current_sucursal_id()::text` (decisión del dueño D51, 1564-b7): un usuario de dos sucursales ve
  sólo las facturas de la sucursal en la que está trabajando; nunca sólo el rol. Anda porque el front
  manda el header `X-Sucursal-ID` también a Storage y storage-api lo pasa a `request.headers`. Lo
  vigila `scripts/check-storage.mjs`, que además falla ante un bucket público.
- **Lo reservado de la política comercial se lee por RPC** (decisión del dueño, 1564-b6 de #1603).
  Las comisiones, las alertas de combos y la ventana del precio anterior las da
  `politica_comercial_reservada()` a admin y encargado; el front lee por REST sólo lo de vender
  (`POLITICA_COLUMNAS_PARA_VENDER`). Una columna nueva de `politicas_comerciales` elige: si la
  necesita quien vende, va a esa lista; si no, a la RPC. Desde los cierres de la tarjeta C6
  `authenticated` lee la tabla columna por columna (las de vender y `sucursal_id`): una columna nueva
  nace invisible, y la que es de vender lleva su `GRANT SELECT (col)` y va a la lista.
- **El email de otro usuario lo leen sólo admin y encargado** (decisión del dueño D53, 1601-b5). Lo
  da `emails_de_usuarios(ids)`; `perfiles` se lee por REST columna por columna, sin `email`
  (`PERFIL_COLUMNAS`, `src/lib/perfilColumnas.ts`, y su test), y el propio sale de la sesión. Una
  columna nueva de `perfiles` nace invisible: su migración la concede y se suma a la lista.
- **Una `auditoria_*` que lee código limpia el cuerpo con `_sql_sin_comentarios` o
  `_sql_sin_comentarios_ni_literales`** (#1541): una sola pasada que entiende las comillas (también
  la `\'` de un `E'…'`, C5 de #1603). Sacar
  primero los `--` y después los literales rompe la paridad con un literal `' -- '` y esconde lo
  que sigue. Espejo en `scripts/lib/locks.mjs`.
- **El resumen de Telegram lo dispara la base, con `pg_cron` + `pg_net`; el workflow de GitHub es el
  respaldo** (#1454, decisión del dueño D5, que reabre la de #661). El job `telegram-digest` corre cada
  hora en punto (UTC; Argentina no tiene horario de verano, las 7 son las 10 UTC) y llama a
  `telegram_digest_disparar()`, que hace el POST a la edge function con la URL y la clave de **Vault**
  (`telegram_digest_url`, `telegram_digest_key`: la misma `TELEGRAM_DIGEST_KEY` de la edge function y de
  GitHub). Nunca van en una migración ni en el repo, y la clave se carga por la pantalla de Vault del
  panel, nunca por SQL (queda en el historial del editor). `telegram-digest.yml` sigue cada hora y no manda dos
  veces: la marca de `bot_digest_reservar` se toma antes de mandar, y sólo se retoma en `'error'` o en un
  `'enviando'` de hace más de 10 minutos (una corrida que murió; #1759, decisión del dueño: el riesgo raro
  de mandarlo dos veces se acepta). El rastro de cada disparo queda en
  `cron.job_run_details` y `telegram_digest_disparos` (lo que contestó, que el disparo siguiente saca de
  `net._http_response`), y `check-bot.mjs` lo mira con `auditoria_digest_cron()`. La gracia del resumen
  faltante es de 70 minutos mientras el disparo anda (un 2xx en 26 horas) y de 2 horas si no. Los otros
  crons (`purgar-retencion`, `cerrar-recorridos`, `refrescar-ii`) siguen en GitHub: pasarlos a `pg_cron`
  es otra decisión. En `pg_cron` corren además `avisar-rutas-abiertas` y `revisar-telefonos-callados`; un job
  nuevo se suma a `JOBS_DE_PROD` de `scripts/concurrencia/docker-local.mjs`, porque la foto del CI no los trae.
- **Los pedidos que quedaron en un teléfono son datos de clientes** (decisión del dueño del 29/12). El teléfono
  informa sólo el cliente, el importe, el motivo y los productos con su cantidad (`colaDelTelefono.ts`): ni notas,
  ni precios, ni domicilios. `telefonos_sin_enviar` se lee sólo por `pedidos_en_telefonos()`, para la oficina de la
  sucursal activa; los productos van en la lista de Pedidos y nunca en la campanita, que se guarda 90 días.
- **Los avisos se guardan 90 días y `audit_logs` 24 meses** (1561-b10 y 1596-b10, decisión del
  dueño). Los borra `purgar_retencion()`, sólo de `service_role`, que corre
  `.github/workflows/purgar-retencion.yml`: nada más borra `audit_logs`, que es evidencia. La baja
  de stock por venta (`pedido_creado`, `pedido_creado_bot` y `pedido_editado` para abajo) no se
  audita en `productos` porque ya está en `stock_historico`: la filtra el `WHEN` de
  `audit_productos_update`. Un origen de venta nuevo que baje stock se suma ahí.
  **Renombrar o eliminar un rubro anota UNA fila, en el rubro, no una por producto** (1596-b9,
  decisión del dueño del 19/11): `renombrar_rubro` y `eliminar_rubro` (DEFINER) escriben en
  `audit_logs` la fila de `categorias` con el nombre viejo y el nuevo (o la baja), cuántos productos
  alcanzó y, en `old_data.productos`, el antes de cada uno agrupado con sus ids. Su UPDATE de
  productos lleva la marca `app.rubro_masivo` (`set_config(…, true)`, que borran apenas termina), y el
  mismo `WHEN` saltea la fila sólo si lo único que cambió es el rubro (`categoria`, `categoria_id`,
  `subcategoria_id`, `updated_at`): con la marca, otro cambio se audita entero, y el rubro de un
  producto desde la ficha se audita como siempre. Van **en tandas** (`p_lote`; el front de a 5.000,
  `rubroEnTandas.ts`): la fila de auditoría queda «en_curso» hasta la última, repetir la misma
  operación retoma, y otra sobre el mismo rubro por id primero termina la que quedó a medias; ningún
  rubro queda trabado (`rubros_a_medias()` y el botón «Terminar» de Categorías). Por el camino de
  texto, lo que falta de un renombre a medias no se elimina ni se renombra a otra cosa, un rubro
  nuevo con ese nombre viejo (o con el de un rubro de texto a medias de eliminar) se rechaza, y la
  fila de un rubro con un renombre a medias no se borra por REST. Sin `p_lote` (un bundle viejo),
  todo va en la misma llamada, también terminar lo que quedó a medias.
- **Lo que cambia quién ve, cobra o vende deja rastro, y se ve en Historial** (decisión del dueño del 29/12).
  Una tabla de configuración, permisos o precios que se guarda en bloque usa `audit_cambios_en_bloque` (una fila
  por guardado, no una por renglón); una columna nueva que se quiera leer ahí va a `_historial_datos` (la de
  `politicas_comerciales`, siempre: el H13 de `test-historial-y-rastro.sql` falla si falta). Qué filas se
  muestran lo decide `_historial_familia`, que es el predicado del índice `audit_logs_historial`: la migración que
  la cambie hace `REINDEX` de ese índice. Quién lee cada fila es una sola regla, `_audit_fila_visible`.
- **Toda tabla nueva** de `public` nace sin escritura REST y sin nada para `anon` (los
  defaults de la migración del barrido, #1135). Si el front la escribe por REST, o la escribe
  un trigger INVOKER como `authenticated`, la migración concede **el privilegio exacto** (por
  columna si alcanza) y lo suma a `scripts/grants-rest.json` en el mismo PR; nunca un `GRANT`
  a `anon`. Una RPC que escribe una tabla sin grant de escritura para `authenticated` es
  `SECURITY DEFINER` y valida el rol adentro; la excepción son los triggers de stock (STK-D),
  que usan el patrón policy + `pg_trigger_depth()` de `stock_historico` y `pedido_historial`.
  Y **un `REVOKE` de tabla borra también los grants por columna del mismo privilegio**: nunca
  "revocar todo y volver a conceder la lista", que ensancha a tabla entera lo que estaba por
  columna. Lo vigilan `src/test/grantsRest.contract.test.ts` y `scripts/check-grants-tablas.mjs`.
  Desde la 372 (#1151) hay dos obligaciones más, y el gate se pone rojo con cada una.
  **La lectura**: una tabla nueva con RLS nace con SELECT para `authenticated` (el default de
  postgres para tablas lo sigue dando). Si ninguna policy de SELECT le aplica, su misma migración
  le crea una `FOR SELECT TO authenticated` o le hace `REVOKE SELECT ... FROM authenticated`; si
  no, `select_sin_policy` queda rojo. Una tabla sólo de server va sin policy y sin SELECT, como
  `pedido_promo_reglas`. **Las secuencias**: el default ya no le da nada a `authenticated`. Una
  tabla con INSERT REST, o escrita por un trigger INVOKER, concede `GRANT USAGE ON SEQUENCE
  public.<t>_id_seq TO authenticated` (sólo USAGE, nunca UPDATE/`setval`) y la suma a
  `secuencias` de `grants-rest.json`; sin eso el INSERT da 42501 en runtime. Ninguna policy va
  `TO public`. Y `pedidos.UPDATE` y `recorridos.UPDATE` son por columna: una escritura REST
  nueva de esas tablas suma su columna al `GRANT UPDATE (...)` y al JSON.
- Los ids son `bigint` y llegan como `number` en runtime: usá `z.coerce.string()`, no
  `z.string()`.
- **Un número escrito a mano se lee con `leerNumero`** (`src/utils/normalizarNumero.ts`, #1560;
  decisión del dueño D17): lo que se muestra lleva el punto de miles y la coma decimal. Al tipear,
  el punto y la coma son decimales (la tecla del punto se ve como coma) y el punto de miles lo pone
  el campo: para 150.000 se escribe «150000» y se ve «150.000»; «150.000» tipeado es 150. Un campo
  lo hace con `NumberInput` (valor número), `CampoNumero` (valor texto: entero, `sinMiles`,
  `negativo`, `motivo`) o `InputMonto` (gastos y personal, lo lee `parseMonto`), y precarga con
  `numeroConMiles`; lo pegado se lee como se muestra («1.250,50» es 1250,5).
  Los `sinMiles` (porcentajes, litros, coordenadas) no llevan miles. **Un solo lector por campo:**
  el formulario usa el número del componente, o lee el texto con el MISMO lector que decide el rojo
  (entero → `leerEntero`; sin miles → `leerDecimalSinMiles`; plata → `leerNumero`/`parsePrecio`/
  `parseMonto`), nunca con otro (`replace(/\./g, '')`, `parseInt`, `parseFloat`, `Number` sobre lo
  tipeado: «185,000» se guardaba 185 km). Lo vigila `src/test/lectoresNumero.contract.test.ts` en
  `components`, `hooks` y `utils`, con su lista de permitidos que sólo se achica; un lector bueno en
  el campo equivocado (`leerNumero` en un entero) no lo ve, y eso lo cubre un test que tipee en el
  formulario. **Lo que se ve es lo que se guarda:** un formulario nuevo no topea, no pone un piso
  ni un default callado sobre lo tipeado (los meses de un gasto guardaban 2 con «1» a la vista); lo
  que no vale va en rojo con su motivo (`motivo` de `CampoNumero`). **Fuera del límite, también en
  rojo** (B23, decisión del dueño del 18/11: «Que quede en rojo y no guarde»): el `min` y el `max` de
  `NumberInput` no recortan; lo que queda afuera va en rojo con el dato del límite (`motivoMin`,
  `motivoMax`: «El mínimo de venta es 6», «Hay 100 en stock»), y un `min` mayor que 0 sin
  `emptyValue` es obligatorio (vacío en rojo, `motivoVacio`). Con `emptyValue` es opcional y vacío
  vale eso, que el campo muestra en gris. El formulario no recorta en su `onChange`
  (`numeroFueraDeLimite.contract.test.tsx`). **Lo que está en rojo
  no se guarda:** ni el valor de antes, ni un pedazo, ni 0, ni `null`. Los tres campos se anotan
  solos en el registro del formulario (`useRegistroIlegibles`): el formulario pone el `Provider`
  alrededor de sus campos, frena con `ilegibles.hay` TODO botón que guarda o encola (no sólo el
  Guardar: la oferta «Guardar en el teléfono» del alta encolaba con el valor de antes) y pone
  `AvisoCamposEnRojo` al lado, que dice cuántos hay y lleva al primero (abre un `<details>` cerrado,
  y una sección que se cierra, como el carrito del alta, dice cómo abrirse con
  `AbrirSeccionContext`). Lo vigila `src/test/avisoCamposEnRojo.contract.test.ts`. Un subformulario
  con su propio guardar (los lotes, la escala mayorista, el alta rápida de una compra) pone su
  propio registro (`RegistroPropio`). Una lista de renglones que se agregan y se quitan usa claves
  estables (`useClavesDeRenglones`), no `key={index}`. Con `commitOnChange`, mientras lo tipeado no se entiende el padre vuelve
  al valor de antes de tipear (vacío, si estaba vacío). Sin registro alrededor, al salir el campo
  vuelve a su valor con un aviso. **En la plata, más de dos decimales tipeados no son un error**
  (decisión del dueño, 17/11: «Que guarde 1,50 pero salga un aviso en amarillo no grande sobre el
  campo»): se guarda al centavo y un aviso ámbar (`role="status"`) arriba del campo dice qué se
  guarda, y cómo se escribe lo otro si parece la costumbre de los miles (`avisoPlataDecimalesDeMas`);
  no sale con lo pegado (lo dice el evento, `esPegado`) ni con lo precargado. En un campo sin miles,
  lo insertado de una vez (pegado, el chip del portapapeles, el dictado) entra tal cual para que el
  lector lo marque; sólo la tecla se filtra. Un «$» va con `prefijo`, no puesto por el formulario. Nada de `type="number"`. La tabla de casos es `numeroTipeado.tabla.test.ts`. Y `redondear` redondea medio
  hacia afuera, como `round(numeric, n)`: da lo mismo que el server para un número leído de un
  texto, pero no es espejo de una cuenta con división o de un costo a 4 decimales, donde el double
  ya puede haber perdido el medio.
- **Un NaN pasa toda guarda de piso** (#1468, #1520). `'NaN'::numeric` es mayor que todo número:
  pasa `x < 0`, `x <= 0` y todo CHECK `x >= 0` o `x > 0`, y `LEAST('NaN', x)` da `x`. Llega
  cuando un cliente manda el string `'NaN'`. Toda columna numeric con un CHECK de piso suma
  `x <> 'NaN'` o un techo (`x <= tope`, que también lo deja afuera), y si es numeric sin
  precisión excluye además `'Infinity'`. El freno va en la columna, porque así cubre la RPC, el
  REST y los triggers. Un monto de cobro pasa además por `_monto_de_cobro`. La cuarta batería
  de `check-integridad.mjs` (`auditoria_nan()`) pone rojo cualquier fila en NaN o infinito.
  **Una columna numeric nueva nace con su freno**, aunque hoy sólo la escriba una RPC que valida:
  sin CHECK, la RPC de mañana o un admin la llenan de NaN (#1565: la edición del admin, la compra y
  el catálogo lo dejaban entrar). Lo que viene del usuario lleva además su rango (un precio o un
  total `>= 0`, una alícuota entre 0 y 100, `dias_credito` hasta 365). Un número **calculado** que
  puede salir negativo legítimamente —`costo_real` y `costo_promedio` con un cargo negativo, la
  bonificación de una compra, que se guarda en negativo— va sólo con `<> 'NaN'`: su piso lo pone la
  RPC que lo calcula.
- **La baja de un pedido es `'cancelado'`, y nada más** (#1520, decisión del dueño). `'anulado'`
  ya no es un estado (`pedidos_estado_check`, mig 487). Los `IN ('cancelado', 'anulado')` que
  quedan en funciones y CHECK son código muerto: se limpian cuando alguien toca esa función, no
  de paso. Lo nuevo no lo nombra: en el front, `src/utils/pedidoDeBaja.test.ts` falla si vuelve a
  aparecer.
- **Las RPCs de pago son wrappers**: la lógica vive en `<nombre>_impl` (mig 167, por la
  idempotencia). Si editás la RPC y no el `_impl`, no cambia nada y no falla nada. Son las
  cuatro de la 167, `registrar_pagos_pedido` (405b) y `cobrar_en_reparto` (#1699). El replay es de la misma solicitud:
  `pago_solicitud_abrir` rechaza (22023) una clave guardada por otra operación o por otro
  usuario (#1440), así que un wrapper nuevo le pasa su propio nombre. Y la misma solicitud es
  el mismo cobro (1559-b14): el wrapper le pasa en `p_contenido` el destino, los montos y las
  formas (los ids de un lote, ordenados), y un replay con otro contenido da 22023. La fecha, las
  notas y la referencia no entran: el reintento puede cambiarlas sin ser otro cobro.
- **Todo cobro pasa por una RPC** (#1246, migs 404b, 405b, 406 y 424).
  `pagos` no tiene INSERT REST: el cobro de una boleta va por `registrar_pagos_pedido` y el
  pago a cuenta por el FIFO de la ficha, que es sólo de admin y encargado. Lo que valida `registrar_pagos_pedido_impl`:
  - el rol y la cartera: el transportista cobra lo que tiene asignado y el preventista lo
    que vendió;
  - cada monto > 0 (además `CHECK pagos_monto_positivo`), y nunca más de lo que falta;
  - cada monto es un número y va al centavo antes de compararlo: `'NaN'::numeric > 0` es
    verdadero y `LEAST('NaN', x)` da `x`, así que un NaN pasa toda guarda `<= 0` (#1468).
    Todo monto que mande el cliente pasa por `_monto_de_cobro`, y `CHECK pagos_monto_no_nan`
    lo cierra en la tabla;
  - el cliente es el de la boleta, no un parámetro;
  - la fecha nunca es futura; el encargado la pone hasta `politicas_comerciales.dias_atras_cobro_encargado` días
    atrás (3, de 0 a 30; reservada, la cambia sólo el admin), el admin cualquiera y el resto sólo hoy. La regla es una,
    `_fecha_cobro_fuera_de_rango`, con espejo en `src/utils/fechaCobro.ts`: un cobro nuevo que tome la fecha la llama.
  **El cobro en el reparto** (`cobrar_en_reparto`, #1699; decisiones del dueño del 02/12) es el otro
  camino de quien reparte: el que lleva hoy una boleta del cliente en su recorrido del día argentino (o
  se la entregó hoy), y la oficina, cobran de una vez boletas del cliente aunque sean de otro reparto,
  pero sólo entregadas o que salieron hoy: una pendiente o en preparación no se cobra ahí ni la alcanza
  lo de más (`_aplicar_credito_pagos` no mira el estado, y por eso este cobro no lo usa). Lo de más
  paga por fecha las otras boletas cobrables, como crédito (`a_cuenta`), y el resto queda a favor (a
  cuenta, de su caja). Lleva a
  lo sumo una transferencia por cobro: la 566 junta en una transferencia a verificar los pagos por
  transferencia de la misma transacción, y dos se mezclarían.
  **El redondeo vive en el cobro, `pagos.redondeo`**: lo que entró de más (+) o de menos (−) respecto de
  `monto`, sólo en efectivo y hasta `politicas_comerciales.margen_redondeo_cobro` (lo cambia el admin;
  semilla $ 70). Se aplica siempre que entra en el margen y es lo último: de más, sólo si no queda
  deuda cobrable y sobre el efectivo de una boleta elegida; de menos, directo (el cobro no usa el saldo a
  favor suelto del cliente: si quedó suelto, lo imputa el admin). El saldo del cliente,
  `monto_pagado` y CC-A usan `monto`; la caja de quien cobró es `monto + redondeo`, la suma
  `_rendicion_pagos`, la foto la guarda y la rendición muestra el detalle (`_rendicion_redondeos`). Un
  lector nuevo de la plata de una caja sale de `_rendicion_pagos`, nunca de `pagos.monto` pelado. Los
  reportes de lo cobrado (la cobranza del gerencial, Ventas por preventista, el histórico de pagos del bot)
  dicen la plata que entró, `monto + redondeo`, y el redondeo aparte, con el signo de `pagos.redondeo`:
  plata − redondeo es lo cancelado (#1747, decisión del dueño del 04/12). Un reporte nuevo de lo cobrado
  hace lo mismo; uno de saldo o de cuenta corriente sigue con `monto`. Sólo
  un cobro de boleta en efectivo que no es a cuenta lleva redondeo (CHECK). Pasarlo a otra forma se
  rechaza con el motivo (`trg_pagos_redondeo_solo_efectivo`): se anula y se carga de nuevo (#1747,
  decisión del dueño del 04/12). Un cobro redondeado que queda suelto
  (cancelación, desimputar, cambio de cliente con «cliente_original») pasa a valer lo que entró, `monto +
  redondeo` (`trg_pagos_a_redondeo_al_soltar`); con «pedido_nuevo» viaja con su redondeo, y revertir la
  cancelación lo devuelve como estaba. Una baja de total le recorta el monto al cobro y le deja su
  redondeo (#1747, decisión del dueño del 04/12: es lo que se arregló en la puerta; $ 3.571 cobrados
  con $ 3.550 y bajada a $ 571 quedan en 571 con −21, la caja en $ 550). Guarda en `cobro_recortado`
  el monto y el redondeo del cobro que recorta y `anular_salvedad` lo repone; un recorte que dejaría el cobro sin
  plata lo borra entero (nunca queda un cobro vivo con plata 0). Un camino nuevo que recorte, suelte o
  reponga un cobro hace lo mismo. Para quitar un redondeo está `quitar_redondeo_cobro` (admin y
  encargado, con motivo; la caja no se mueve): de menos, la boleta vuelve a deber; de más, lo redondeado
  queda a favor del cliente y paga por FIFO sus otras boletas.
  **Los pagos de un cobro del reparto comparten `pagos.cobro_id`** (#1750): si su transferencia se marca
  «No entró · la debe el cliente», `marcar_transferencia` anula también el redondeo del cobro con la
  regla de «Quitar redondeo», y «Apareció la plata» lo repone (decisión del dueño). Un camino nuevo que
  cree pagos de ese cobro les pone su `cobro_id`.
  Un camino nuevo que inserte pagos lockea la boleta (`FOR UPDATE`) antes de mirar cuánto
  falta, y `recalcular_monto_pagado_pedido` también la lockea antes de sumar (#1247): en
  READ COMMITTED el subselect del `SET` no ve el pago de la transacción que esperó. **Las
  formas de pago son una sola lista**: `formas_pago()` (#1249). La usan el CHECK
  `pagos_forma_pago_valida`, las RPCs (por `_forma_pago_de_cobro`) y, con gate de espejo, el
  front (`src/constants/formasPago.espejo.json`). Una forma nueva cambia la función y el JSON
  en el mismo PR, nunca una lista suelta en una RPC. Al **partir** un pago (aplicar o imputar
  un crédito en parte, devolver un excedente), el pedazo lleva
  `pago_origen_id = COALESCE(pago_origen_id, id)` (la raíz) y `pago_padre_id = id` (de qué pago
  salió: un pedazo de un pedazo se mide contra él, #1359; un CHECK pide los dos o ninguno), y el
  pago que se parte se bloquea
  `FOR UPDATE` **antes** de insertar el pedazo: la foto de una rendición se fía de eso para
  saber si un pedazo nació antes o después de ella (`ultimo_pago_id`, #1292). El linaje (`pago_padre_id`,
  `pago_origen_id`) NO tiene FK, a propósito (1601-b9): el padre se puede borrar y el pedazo lo sigue
  nombrando (la baja de total con un crédito de NC, el borrado del admin, el cobro que repone
  `anular_salvedad`). Lo cuida `trg_pagos_linaje_de_su_sucursal` (si el padre o la raíz existen, son
  de la misma sucursal) y PAGO-A/PAGO-B de `auditoria_integridad()`. **La rendición confirmada se congela**
  (#1248): al cerrarla, `trg_rendiciones_control_foto` guarda sus pagos en
  `rendicion_pagos_confirmados`, y un día cerrado se lee de esa foto. Reabrirla la descarta.
  Por eso reimputar ya no mueve la plata de una rendición cerrada a otro chofer.
  Un cambio de entrega que toca una rendición cerrada se rechaza por todo camino, también el del server: se
  reabre antes con «Reabrir control» y su motivo; una en disconformidad la reabre sólo un admin, y una
  resuelta, deshecha la resolución (#1736, `_rendicion_frenar_cambio_entrega`). Una RPC
  nueva que lea los pagos de una rendición sale de `_rendicion_pagos`, no de `pagos` directo,
  o vuelve a leer lo vivo. Un pago vivo que cae en un día cerrado de su chofer va al día
  siguiente al último que cerró ese chofer, como cuenta corriente (#1328): el día se calcula
  al leer, y `pagos.fecha` no se toca. El encargado no confirma su propia rendición, y el admin
  sí (decisión del dueño). Resolver una disconformidad es sólo del admin desde la 446
  (`resolver_rendicion`): el encargado no resuelve ninguna. Y `cambiar_cliente_pedido` recibe `p_destino_pagos`:
  `'pedido_nuevo'` (error de carga: el cobro viaja y lo que sobre queda a favor del cliente
  nuevo) o `'cliente_original'` (no tomó el pedido: lo que pagó le queda a favor). Con
  los dos, lo que la boleta trajo del saldo a favor del cliente (`de_saldo_a_favor`) o de un
  FIFO de su ficha (`a_cuenta`) no viaja: vuelve a ser crédito suelto del cliente original
  (#1489). Un camino nuevo que mude pagos entre clientes mira esas dos marcas.
  Si baja el total de una boleta cobrada, `desafectar_sobrepago_pedido` recorta el cobro de
  boleta (165-168), pero un FIFO o un crédito imputado (`pagos.a_cuenta`, desde la 429) o un
  pedazo es plata que entró: queda a favor del cliente, sin mover la caja (#1329). Un camino
  nuevo que cargue un pago a cuenta lo marca.
  **Anular una salvedad repone el cobro que recortó** (#1559 COB-1; decisión del dueño): la
  salvedad guarda en `salvedades_items.cobro_recortado` qué cobro de boleta recortó y cuánto (lo
  anota `desafectar_sobrepago_pedido` mientras `registrar_salvedad` baja el total), y
  `anular_salvedad` se lo devuelve, con tope en lo que la boleta debe. Si el recorte lo borró, o
  el cobro ya está en una rendición confirmada o en un día con la caja cerrada, vuelve como un
  cobro nuevo con sus datos (con la fecha de hoy si la suya está cerrada), y la foto no cambia.
  Ese cobro nuevo lleva las marcas del recortado (`a_cuenta`, `pago_origen_id` y `pago_padre_id`;
  1595-b2): un adelanto de sueldo del FIFO de la ficha sigue a cuenta y `desimputar_pago` lo acepta.
  Reponer un adelanto a un empleado dado de baja se rechaza siempre: raíz, pedazo o sumado al pago
  vivo, mirando la ficha de hoy y los movimientos de esa familia de pagos (a quien el trigger de la
  cuenta carga), y sólo si hay algo que reponer (H4 de la revisión de C1).
  Lo que quedó a favor, o un cobro que alguien borró o movió después, no se repone.
  **La línea que la salvedad borró vuelve con su foto** (VTA-1, #1595): al borrarla,
  `registrar_salvedad` guarda su costo, su lista, su origen, su descuento y su escala en
  `salvedad_linea_foto` (sólo de server: lleva el costo), y `anular_salvedad` la reinserta con
  eso. Sin foto (las anteriores), el costo de hoy. Vuelve aunque hoy el producto no tenga lista:
  es la misma línea, no una venta nueva (la marca de la edición, D20; venta-B3). Un camino nuevo que borre la línea de una
  salvedad guarda la foto igual (como `_combo_trasladar` al fusionar las dos líneas de un
  combo), y uno que repunte escalas repunta también la de la foto.
  Anular una salvedad que devuelve el derecho a un regalo se rechaza si **cualquier** salvedad
  del pedido, viva o anulada, recortó un regalo de esa promo (1592-b5 y su revisión): mirar
  sólo la propia hacía que el resultado dependiera del orden en que se anulan. Una salvedad sobre
  el propio regalo (baja esa línea, no la venta) no es un recorte y no cuenta: como no se puede
  anular, el resultado sigue sin depender del orden (1592-b5 residual).
  **La boleta nueva absorbe el saldo a favor al crearse** (mig 463c, #1469; decisión del dueño):
  FIFO, por `aplicar_credito_cliente`, en `crear_pedido_completo` y el bot. Un camino nuevo que
  cree una boleta hace lo mismo con `_alta_bloquea_boletas_credito` (antes de los productos),
  `_alta_bloquea_creditos` (después de las promos) y `_alta_aplicar_saldo_a_favor`, y el cobro
  del alta descuenta lo absorbido. El pago que llega a una boleta desde un crédito queda en
  `pagos.de_saldo_a_favor`, que pone un trigger y nadie escribe a mano: es lo que muestra
  "Saldo a favor aplicado".
  **La cancelación y la NC también aplican el crédito que dejan** (mig 479, #1512; decisión del
  dueño): la NC baja primero su boleta, si sigue impaga, y lo que sobra va FIFO; la cancelación,
  FIFO (en un cambio de cliente lo aplica `cambiar_cliente_pedido`). Antes del primer lock toman
  por id las boletas que ese crédito alcanza (`_credito_bloquea_boletas`), y después las rutas y
  los créditos (`_credito_bloquea_rutas_y_creditos`). Un camino nuevo que deje plata a favor de
  un cliente con boletas abiertas hace lo mismo. Las boletas que alcanza un crédito las calcula
  una sola función, `_credito_ventana(cliente, sucursal, plata, sin, creditos)`: `_aplicar_credito_pagos`
  y las seis pre-tomas (`_credito_bloquea_boletas`, `_alta_bloquea_boletas_credito`,
  `_edicion_bloquea_boletas`, `pedidos_reconciliar_pagos` y las dos de `cambiar_cliente_pedido`).
  Sólo pesa 0 en la cola la boleta de una NC vigente cuyo crédito está en `creditos` (COB-b2): para
  un crédito común es la fórmula de siempre. Una pre-toma le pasa al menos la plata y los créditos
  que se aplican después, así toma al menos lo que `_aplicar_credito_pagos` toma después; un camino
  nuevo hace lo mismo (lo prueba P1 de `test-cobros-credito-ola2-1603.sql`). La cancelación y la
  NC miden otra vez, con la boleta tomada y sólo con su plata, antes de los productos (COB-b1). El
  crédito no tiene tope de boletas (1595-b1).
  `cancelar_pedido_con_stock` con `'cambio_de_cliente'` sólo la llama `cambiar_cliente_pedido`
  (COB-b5): por llamada directa se rechaza. **Cada operación aplica sólo el crédito que nace
  en ella** (mig 489, #1538; decisión del dueño): la cancelación, los pagos que desimputa; la NC,
  el suyo; el cambio de cliente, lo que le vuelve al original y el excedente del nuevo; la baja de
  total de una boleta (`pedidos_reconciliar_pagos`), el excedente que suelta. Una boleta que sube
  de total ya no absorbe sola el crédito suelto: lo absorbe el próximo pedido o una imputación a
  mano. El FIFO es uno, `_aplicar_credito_pagos(cliente, sucursal, pagos)`, y
  `aplicar_credito_cliente` lo llama con todos: sólo barren todo el alta y el FIFO de la ficha. Un
  camino nuevo que deje plata a favor pasa la lista de sus pagos. El crédito que se aplica a una
  boleta pierde sus marcas de saldo a favor en las notas por `_notas_sin_saldo_a_favor` (las tres:
  la común, la de cancelación y la de cambio de cliente; COB-b6). **El saldo a favor aplicado a
  una boleta no se borra:** un pago con `de_saldo_a_favor`, `a_cuenta`, `pago_origen_id` o
  `nota_credito_id` se quita con `desimputar_pago` y vuelve suelto, sin reaplicarse solo (decisión
  del dueño); el `DELETE` REST lo rechaza `trg_pagos_guard_credito_aplicado`. Anular una NC
  desimputa lo que ya aplicó. En una boleta, el crédito de una NC se rotula "Nota de crédito
  aplicada", nunca "Saldo a favor aplicado" (`saldoAFavor.ts`). Imputar a mano un saldo a favor a
  una boleta elegida (`imputar_credito_a_pedido`) es sólo del admin (#1728, decisión del dueño); el
  pago a cuenta con plata nueva (FIFO de la ficha) sigue siendo de admin y encargado.
  **Un adelanto de sueldo va siempre contra una boleta y nunca queda a favor** (#1721, decisión del
  dueño): se carga por `registrar_pagos_pedido` (admin y encargado, con el tope de lo que falta) y
  el FIFO de la ficha lo rechaza. El camino que lo saca de su boleta (la baja de total, la
  cancelación, el cambio de cliente con los dos destinos, el excedente, `desimputar_pago` y
  eliminar la boleta, cuya FK a pagos es SET NULL) se lo devuelve al empleado con
  `_adelanto_devolver_a_cuenta`: lo borra y la cuenta deja de deberlo; revertir la cancelación no lo
  vuelve a poner. La nota de crédito de venta paga primero lo que la boleta debe y, por lo que
  excede esa deuda, devuelve el adelanto de la boleta (`_adelanto_devolver_hasta`, del más nuevo al
  más viejo, recortado si alcanza menos); su crédito paga lo que la boleta vuelve a deber y lo
  devuelto queda en `notas_credito_venta.adelanto_devuelto`. Anular la nota no repone el adelanto
  (decisiones del dueño 30/11). Devolver un adelanto no convierte la boleta en venta del vendedor
  (T7): `pedidos.tuvo_adelanto_sueldo` no se borra y `_metas_logrado` la deja afuera para siempre,
  y `_comision_lineas` (y la base de comisión de `reporte_gerencial`, que copia su regla) cuenta como
  adelanto lo devuelto por todas las notas de la boleta, también las anuladas: anular la nota no la
  hace comisionar nunca (decisión del dueño 30/11, «Nunca comisiona»). Nadie se devuelve uno de su propia ficha, y la caja cerrada de quien lo cobró lo
  frena. Esos caminos toman antes el empleado de la ficha (`_adelanto_tomar_empleado`, GTO-E). Un
  camino nuevo que suelte pagos de una boleta hace lo mismo con sus adelantos; si no, lo frenan el
  CHECK `pagos_adelanto_con_boleta` y su trigger.
- **La parada del chofer llega en un solo envío, y lo que no coincide lo decide una persona** (decisión del dueño del
  30/12; migraciones chofer 1 a 5). `terminar_parada` recibe la entrega, lo que no se entregó y el cobro, todo o nada, y
  una parada tiene una sola fila vigente en `paradas_terminadas`: el mismo envío no entrega ni cobra dos veces. El
  teléfono devuelve en `visto` lo que le dio `mi_reparto`; si el cobro no coincide con lo que hay hoy, queda **entero** en
  `cobros_para_revisar`. Eso **no es plata**: no va a `pagos`, a la caja ni al saldo, y ningún reporte lo suma. Un
  administrador lo acepta (entra al día del cobro o, si esa caja cerró, a la de hoy) o lo descarta, con su motivo. La
  entrega se marca igual aunque el cobro quede afuera; si no se puede, queda `sin_aplicar` y la oficina la ve en
  `vuelta_del_reparto_pendientes`. Un camino nuevo que decida sobre esa lista manda la `huella` de lo que se vio.
  El mismo envío es el mismo `contenido` con la misma `terminada_at`: con otra hora es otra vez que pasó. Si el pedido
  volvió a quedar sin entregar (`_parada_volvio`), la parada se termina de nuevo y la de antes queda `superada_at`: ya no
  cuenta como terminada, pero lo que se cobró en ella sigue. Una entrega que se revirtió tampoco se corrige, aunque hoy
  figure entregada: la hizo otra parada o la marcó la oficina, y la corrección se la desharía. Una lectura nueva de «la parada
  vigente» filtra `anulada_at IS NULL AND superada_at IS NULL`; una de su plata, sólo `anulada_at`.
  **Todo cambio de la plata de una caja toma su rendición** (`pagos_en_caja`, trigger de `pagos`): compartida y sin
  esperar, 40001 «volvé a intentar» si se está cerrando. Un camino nuevo de cobro no hace nada; uno que sólo mueve
  plata ya cobrada entre boletas prende `app.reimputacion_pagos`.
  **Un cobro del reparto se anula entero** (`anular_cobro`, sólo un administrador, con motivo): todos los pagos de su
  `cobro_id`, con lo que fue a otras boletas o a favor, y la foto en `cobros_anulados`. Un camino que reponga un pago no
  repone el de un cobro anulado (COBRO-ANULADO de `auditoria_integridad()`).
  **Corregir una parada terminada** (`pedir_correccion_parada` y `resolver_correccion_parada`) la deshace y la vuelve a
  aplicar en la misma fila: queda como si se hubiera cargado bien, con su hora y su caja, y el saldo a favor vuelve a la
  boleta que pagaba. Si mueve plata la acepta sólo un administrador (`mueve_plata` de `_correccion_mirar`: también cuando
  deshacer un rechazo le devuelve a la boleta un cobro o un saldo), y nunca quien hizo la parada. Cómo se anula una salvedad vive en
  `anular_salvedad_impl` (`anular_salvedad` sólo mira quién): los cambios van ahí.
  **La caja de quien usó la pantalla nueva ese día** no se cierra con paradas sin marcar o sin mandar, cobros para revisar
  o cobros en la hoja sin cargar (`_caja_falta`), salvo con `motivo_incompleta`. Con una corrección de plata sin
  resolver avisa y se cierra igual confirmando las que se vieron (`correcciones_vistas`; si llegó otra, vuelve a avisar), y
  queda en `correcciones_avisadas`. Quien toma varias de estas filas usa `_parada_tomar`, que tiene el orden de los locks.
  **La pantalla del chofer** (`src/components/chofer/`) la ve sólo quien está en `politicas_comerciales.choferes_pantalla_nueva`
  (reservada, la cambia sólo el admin); los demás siguen con la de siempre. Lo que termina se guarda en el teléfono
  (`colaReparto`) antes de decirle que quedó, y sale por `envioReparto` desde cualquier pantalla, con su clave y su sucursal.
  Sólo es un rechazo lo que contestó la base con un motivo: la falta de red, la sesión vencida o el servidor ocupado se
  vuelven a probar solos (con la sesión cerrada en otro equipo la base dice que no es chofer: ante un 42501, `llamar`
  pregunta `mi_sesion_abierta()` antes de darla por rechazada). Ninguna pantalla descarta una parada sin mandar. Y `confirmar_rendicion` recibe siempre
  `correcciones_vistas`, aunque vaya vacía: la pone `useRendiciones`, así ningún cierre se la olvida.
  **La parada que la base no acepta** no se pierde ni se carga sola (decisión del dueño del 31/12): el teléfono avisa cuál es
  y por qué (`reparto_contacto`, `p_rechazadas`), la oficina la ve en «Para revisar» (`paradas_rechazadas`) y sólo un
  administrador la da por resuelta, con su motivo (`resolver_parada_rechazada`). No es plata ni una entrega: no mueve nada y
  ningún reporte la suma. Resuelta, deja de contar para cerrar la caja, el chofer lee el motivo y `terminar_parada` ya no la
  deja entrar. `_caja_falta` las cuenta una por una: `reparto_contactos.sin_mandar` es lo último que dijo un teléfono y baja
  cuando entra otra, así que solo no alcanza para saber si falta algo. La que entró tiene su clave en `pagos_solicitudes`: una lectura de las que faltan resolver la excluye.
- **La diferencia de un canje es informativa** (#1329). `_aplicar_cambio_producto` mueve el
  stock y guarda `cambios_productos.diferencia_monto`, pero no toca `saldo_cuenta`: sin boleta
  ni pago detrás rompe CC-A y no se puede cobrar. Si hay que cobrarla, se hace un pedido.
- **Una salvedad va sólo sobre un pedido en camino o entregado** (1595-b5, decisión del dueño
  D23). `registrar_salvedad` rechaza uno pendiente o en preparación (`pedido_sin_salir`): lo que
  no va se saca editándolo. Un ensayo que registre salvedades pone antes el pedido en `asignado`
  o `entregado`.
- Una confirmación disparada desde un modal Radix tiene que renderizarse **dentro** del
  modal. Como hermano en el container queda detrás del overlay y falla en silencio.
- **Toda lectura nueva de `clientes` decide qué hace con los inactivos.** Un cliente con
  pedidos no se puede borrar (la FK es RESTRICT desde la mig 200), así que desactivarlo es la
  única salida y siempre va a haber inactivos. `fetchClientes` filtra `activo = true` por
  defecto (`includeInactivos` para el panel, que es desde donde se reactiva). Lo operativo
  —selectores, rutas, recorridos— los oculta; el historial —reportes, cuenta corriente y los
  embeds `cliente:clientes(*)`— **tiene** que seguir viéndolos, que es de lo que se trata la
  baja lógica. Una consulta que no elige está eligiendo mal por omisión.
- **El documento de un cliente no es obligatorio, y su tipo sale del valor** (B17, #1561). Cuando
  era obligatorio se inventaba un número corto, y el campo lo rellenaba con ceros
  (`00-00000123-4`): no hagas obligatorio un dato que el cliente no siempre tiene. Un DNI de 7 u 8
  cifras se guarda en `clientes.cuit` como `00-XXXXXXXX-0` con `tipo_documento = 'DNI'`, y ningún
  CUIT empieza con 00. Lo pone `trg_clientes_tipo_documento_del_valor` (sólo ceros, o sin ningún dígito, queda NULL) y lo
  cierra el CHECK `clientes_documento_con_su_tipo`, que rechaza un número corto rellenado; espejo en
  `documentoParaGuardar` (`src/utils/documentoCliente.ts`). Un camino nuevo que escriba el
  documento no manda el tipo. Un CUIT nuevo o cambiado tiene 11 dígitos y el verificador bien (D37):
  lo rechaza el mismo trigger, también por REST; uno que ya estaba mal no traba la edición mientras
  sus dígitos no cambien, como `errorDeCuit` (catalogo-B1, tanda 6 de #1603).
- **Una promo con uso no se borra: se desactiva** (1556-b1, decisión del dueño). Sus FKs no son
  RESTRICT (el regalo de un pedido quedaba sin promo y no volvía al stock al cancelarlo), así que
  lo frena `trg_promocion_no_se_borra_con_uso`: líneas de pedido de cualquier estado, ajustes de
  stock o salvedades. El front cuenta lo mismo antes de ofrecer "Eliminar"
  (`promocionesEliminacion.ts`): si cambia la regla de un lado, cambia del otro.
- **Un guardado que escribe varias filas o tablas va en UNA RPC, y el front no compensa** (C4b de
  #1603): la condición mayorista entera (`guardar_condicion_mayorista`), el alta de una promo
  (`crear_promocion`), los roles extra (`guardar_roles_extra`) y los descuentos por categoría
  (`guardar_descuentos_categoria`). Validan adentro lo de la policy, las restricciones y el
  formulario, y un rechazo es un RAISE (un `{success:false}` después de escribir confirma lo
  escrito). Un alta que un reintento duplicaría lleva la clave del formulario (`altas_por_clave`,
  sólo de server). La edición de un combo o de una promo manda la versión que abrió
  (`updated_at_esperado`, y en un combo las `versiones` del orden que reescribe): si otro guardó, no
  se pisa y el formulario queda abierto con lo tipeado. La versión de una promo no la mueve la barra
  (`usos_pendientes`), ni la de un cliente su saldo (`clientes.updated_at`, `trg_clientes_zz_version`).
  Un cambio sólo en las hijas (los productos o reglas de una promo, los descuentos o preventistas de
  un cliente) la mueve la RPC que lo hace (el trigger respeta ese movimiento si viene del server, y
  en un alta de `authenticated` la pone él): una RPC nueva que escriba las hijas hace lo mismo.
  Estas RPC toman la fila padre `FOR NO KEY UPDATE`, nunca `FOR UPDATE`, que choca con el `KEY
  SHARE` de la FK de una venta y da deadlock; y antes de insertar hijas que apuntan a productos, los
  toman `FOR KEY SHARE` por id (las filas toman el `KEY SHARE` de la FK en el orden del JSON, y la
  venta toma los productos `FOR UPDATE` por id). Lo prueba `scripts/concurrencia/c4b-combo-y-venta.sh`.
  Nadie se edita a sí mismo por estas RPC.
  El alta y la edición de un cliente (`guardar_cliente`) y el guardado de un usuario (`guardar_usuario`)
  corren como quien llama (INVOKER), a propósito: los triggers de `clientes` y `perfiles` se eximen
  cuando `current_user` no es 'authenticated', y una definer los salteaba. Mientras sean INVOKER
  necesitan los grants REST de esas tablas: revocarlos obliga a pasarlas a definer con esas guardas.
- **El stock por lote lo lleva un trigger, no las RPCs** (y cómo devolver, etiquetar y lockear) → `migrations/CLAUDE.md`.
- **"Venta por vendedor" tiene UNA definición y se escribe siempre igual** (migs 241 y 318, #568):
  `estado = 'entregado'` · `canal <> 'cambio'` · `tipo_factura IS DISTINCT FROM 'VB'` · por
  `pedidos.fecha` · atribuida a `pedidos.usuario_id` · monto =
  **`GREATEST(total - cargo_envio, 0)`** (mig NNN cargo_4: el envío no es venta). Las seis partes importan. La venta se
  reconoce con la **entrega**, no con la carga: un pedido tomado y todavía no entregado no es
  venta ni comisiona. El canal se filtra **en negativo** —el dominio es `('app','cambio','bot')`
  y `'cambio'` es la comanda de un canje, con `total = 0` por `CAMBIO-01`—: escrito
  `canal = 'app'` hay que acordarse de agregar cada canal nuevo en cada lugar, que es
  exactamente cómo nacieron las cuatro definiciones que había. El vale blanco (`'VB'`) es
  consumo interno a costo, no venta: va aparte, como "consumo interno". `IS DISTINCT FROM` y
  no `<>` porque `tipo_factura` es nullable y un NULL es un comprobante común, no un vale. Y
  `created_at` no es fecha de venta: es fecha de carga, y encima corta el día en UTC. Todo
  reporte, RPC del bot o cálculo nuevo que conteste "cuánto vendió Fulano" copia esta línea;
  ya son **~25 funciones** de `public` (buscalas con `pg_get_functiondef ~ 'canal <> ''cambio'''`
  y con su otra forma, `COALESCE(pe.canal, 'app') <> 'cambio'`, como `_tablero_ventas`),
  y si la cambiás, el `DO $ensayo$` de la 241 (o el antes/después de la 318) es el molde para
  verificar que todas sigan dando el mismo número. `posicion_fiscal` también filtra
  `canal <> 'cambio'` (desde la 252: la venta del bot se factura igual), pero pregunta qué se
  facturó, no quién vendió: parte por `tipo_factura` y el VB va aparte, informativo (`vb_*`).
  En `auditoria_integridad()` el filtro VB va sólo en los checks que son de venta.
  **La venta de los rankings es neta de notas de crédito de venta** (REP-D, #1545; decisión del
  dueño): el gerencial, Ventas por cliente, por zona y por preventista, los rubros y el tablero le
  restan `_ventas_nc`, que es la séptima parte: la nota vigente cuya boleta es venta, por la fecha
  **de la nota**, al cliente de la nota y al vendedor de la boleta. Resta plata, no pedidos ni
  clientes, y resta toda nota, sea cual sea su motivo: es la venta de la empresa; si la nota devolvió
  mercadería (reingresó o fue a merma: `cantidad_mercaderia` de `_ventas_nc`), el gerencial, los rubros
  del tablero y el bot le restan además sus unidades, y el gerencial su costo, al costo con que la venta
  lo contó (B22, decisiones del dueño del 18/11: con 10 fardos a $ 1.000 de costo $ 700 y 2 devueltos,
  8 unidades en los tres, CMV $ 5.600 y margen $ 2.400). Un descuento, un motivo que no mueve nada y una
  nota anterior a B22 no restan unidades ni costo. Un reporte nuevo que muestre unidades de venta resta
  `cantidad_mercaderia` igual. El bot también (`bot_ventas_periodo`, `bot_mis_ventas` y el resumen del preventista); las jornadas
  y Rentabilidad siguen por boleta. Lo que le toca al VENDEDOR resta sólo las notas cuyo motivo le
  descuenta (ver «Los motivos de una nota de crédito de venta»): la comisión, las metas y Rendimiento,
  cada uno con su foto. Un ranking nuevo de venta resta `_ventas_nc` igual.
  **La venta a empleados es venta y se cuenta por defecto** (#1727, decisiones del dueño del 28/11 y
  del 02/12). Es toda boleta cuya fecha cae en un período en que su cliente estaba vinculado a una
  ficha de empleado (también de baja), se haya pagado como se haya pagado: `_es_venta_a_empleado(cliente,
  fecha)`. Lo de antes de vincular y lo de después de desvincular es venta a clientes: la historia está
  en `empleado_cliente_vinculos`, que mantiene un trigger sobre `empleados.cliente_id` (D1). «Por Preventista»,
  «Por Cliente», «Por Zona» (un solo estado, `filtrosVentas.empleados`) y «Equipo comercial» del
  gerencial tienen el filtro «Venta a empleados: Sacarla», que quita la boleta ENTERA con sus notas; en
  el gerencial bajan juntos la venta, el CMV y el margen (`src/utils/ventaEmpleados.ts`). El filtro no
  cambia la comisión. Un reporte de venta por vendedor que quiera el filtro sale de esa función.
  **La venta a empleados no cuenta para las metas** (decisión del dueño del 02/12), se haya pagado como
  se haya pagado, salvo que la sucursal lo cambie (`politicas_comerciales.venta_empleados_cuenta_metas`,
  reservada, sólo el admin, desde /configuracion); lo pagado con adelanto no cuenta nunca (Com-B7). Lo
  decide `_metas_logrado`, meta por meta, y nada va hacia atrás: una meta cerrada o ya cumplida guarda la
  regla con que se midió (`meta_venta_empleados_foto`, que llena `actualizar_venta_empleados_cuenta_metas`
  antes de cambiar el valor). Un camino nuevo que cambie esa configuración pasa por esa RPC.
  **El Dashboard y la ficha del cliente también son netos** (REP-1, tanda 6; decisión del dueño del
  24/11): «Venta entregada», los clientes más activos y el «Total comprado» restan las notas vigentes de
  boletas que son venta (`src/utils/notasCreditoVentaMetrica.ts`, mismo corte que `_ventas_nc`; la plata es
  `total` de la nota). Las notas las lee por REST sólo admin y encargado (`mt_notas_credito_venta_select`);
  el preventista, por `notas_credito_venta_del_vendedor` (tanda 6 bis; decisión del dueño del 24/11: «que
  vea $ 700, neto»), que le da sólo la fecha, el cliente y el total de las notas que restan de boletas que
  ÉL vendió, en la sucursal activa, y a admin y encargado nada: el front suma las dos fuentes sin repetir.
  Su «Total comprado» cuenta sólo las boletas que él vendió (`pedidos.usuario_id`, `pedidosDelVendedor`) y resta
  sólo esas notas: la RLS de `pedidos` le muestra además las que reparte con el extra de chofer (H-4, tanda 6 bis).
  El mismo corte vale para el ticket, la cantidad, «días sin comprar», la frecuencia y «Pagado» (de sus
  boletas; un pago suelto a cuenta no es de ninguna), y lo recibe quien actúa como preventista por su rol
  o por un extra, sin ser admin ni encargado (`vendedorDeLaFicha`, #1773).
  El «Pagado» de la ficha cuenta sólo plata cobrada: lo único que va aparte, con su rótulo, es lo que no
  es plata (la nota de crédito y el adelanto de sueldo); un pago a cuenta que después una boleta absorbe
  desde saldo a favor sigue en «Pagado» (`separarPagosFicha`, frv-B3).
  **La nota de crédito de venta se imputa al día de su boleta** (B16, #1545; decisión del dueño):
  `notas_credito_venta.fecha` es la de imputación, la de `pedidos.fecha`, y es la que cuenta para los
  reportes y la posición fiscal; cuándo se emitió es `created_at`, y su crédito (los pagos) es plata
  de ese día. La pone `trg_notas_credito_venta_fecha_de_boleta`, mande lo que mande quien escribe, y
  cambiar la fecha de la boleta arrastra sus notas (`trg_pedidos_fecha_arrastra_notas_credito`). Una
  nota sobre una boleta de un mes cerrado cambia ese mes. Un camino nuevo que cree notas no manda la
  fecha. La NC de compra no: su fecha es la del comprobante del proveedor.
  **Los motivos de una nota de crédito de venta deciden qué le descuenta al vendedor, y nada va
  hacia atrás** (B16 v3, decisión del dueño del 17/11). La lista es una, `nc_venta_motivos()` (el
  CHECK, la RPC y la foto), con espejo en `src/constants/motivosNCVenta.espejo.json` (su test y
  `scripts/espejo-motivos-nc-venta.mjs`): descuentan `cliente_rechaza` y `error_pedido` (plata y
  unidades) y `descuento_comercial` (sólo plata); `error_entrega`, `producto_vencido`,
  `producto_danado` y `otro`, no. Su `mercaderia` (reingresa / merma / nada) la aplica la nota (B22,
  ver abajo). Qué resta se decide AL CREAR la nota
  (`trg_notas_credito_venta_foto_vendedor`) y queda anotado: `resta_comision` si la comisión de la
  boleta no estaba liquidada para su vendedor, una fila en `nota_credito_venta_metas` por cada meta
  del vendedor que estaba en su mes y sin cumplir (`_metas_logrado`, la misma cuenta de
  `avance_metas_preventista`, de una pasada para todas las metas) y `resta_rendimiento` si la nota se
  emite dentro del mes de su boleta (decisión del dueño del 18/11: una nota de octubre sobre una boleta
  de septiembre no cambia el Rendimiento de septiembre). En Rendimiento, una nota que devolvió
  mercadería resta también su costo del margen (B22 v3, decisión del dueño del 18/11), con la misma
  foto; sus unidades siguen siendo las del motivo. Anular la nota devuelve sólo lo que no quedó
  congelado: lo liquidado, la meta cumplida o fuera de su mes y el Rendimiento de un mes cerrado
  siguen restando aunque la nota esté anulada (decisión del dueño del 18/11). Anular una liquidación
  (`anular_liquidacion`) deja cada nota de las boletas que dejan de estar liquidadas como si se hubiera
  creado sin liquidar: la anulada que había quedado congelada deja de restar, y la vigente que no restaba
  por estar liquidada pasa a restar si su motivo descuenta (decisión del dueño del 18/11: «Sí, vuelve a
  descontar»); las metas y Rendimiento no cambian. Una nota no cambia de motivo ni vuelve a estar vigente
  (lo rechaza la tabla).
  Una meta creada después de la nota no la ve; si la boleta cambia de vendedor, la comisión sigue a la
  boleta y las metas del anterior dejan de contarla. Un camino nuevo que lea lo del vendedor sale de
  `_nc_resta_comision` (comisión), `_metas_logrado` (metas) o `_nc_rendimiento` (desempeño), no de
  `_ventas_nc` pelado. Y un camino nuevo que congele o descongele comisiones toma antes, `FOR KEY SHARE`
  y por id, las boletas que toca, como `liquidar_empleado` y `anular_liquidacion` (si no, una nota
  emitida o anulada en el medio no se ve y deja un ajuste). Lo prueba
  `scripts/concurrencia/b16-nota-y-liquidacion.sh`.
  **La nota de crédito de venta mueve la mercadería según su motivo, y anularla lo deshace** (B22,
  decisión del dueño del 17/11): `reingresa` vuelve al lote de la huella de su línea, `merma` devuelve y
  merma en el mismo movimiento (una fila de `mermas_stock`, al costo con que la venta lo contó y con
  procedencia `nota_credito_venta`), `nada` no toca el stock; la línea y el total de la boleta no
  cambian. **Sólo la mueve el renglón que lo pide** (`"mercaderia": true` en `p_items`, que entra en el
  contenido de la solicitud): un PWA anterior a B22 no lo manda y su nota es sólo plata, como dice su
  pantalla. La marca con un motivo que no mueve, en un renglón por monto o que no es sí/no se rechaza. El
  modal no trae motivo elegido y, antes de emitir, dice qué pasa («Vuelven al stock 2 u.»). Lo que hizo queda en `nota_credito_venta_items.lotes_devueltos` y `merma_id`
  (NULL: no movió nada) y lo deshace `_nc_venta_deshacer_mercaderia`, que rechaza la anulación si lo que
  reingresó ya no está en stock. Las reglas de lotes son las de la salvedad (`migrations/CLAUDE.md`).
  Un camino que decide por «la boleta tiene una nota vigente» (la salvedad, su anulación, la edición, la
  cancelación, el cambio de factura) lo mira **con la boleta tomada**: mirarlo antes del `FOR UPDATE` deja
  pasar una nota que se está emitiendo (lo prueba `scripts/concurrencia/b22-nota-con-mercaderia.sh`, V3).
  **El descuento comercial va por monto, sin unidades** (B22, decisión del dueño del 18/11): un renglón
  con `cantidad = 0` es plata (`subtotal`) imputada a una línea; sobre toda la boleta se reparte con
  `_nc_venta_repartir` por lo que le queda a cada línea (subtotal menos sus notas vigentes), al centavo,
  por restos mayores y con tope: ninguna parte pasa lo que le queda a su línea, y todo lo que queda entra.
  Su espejo es `repartirDescuentoNC` (`repartoDescuentoNC.espejo.json`, con su test y
  `scripts/espejo-reparto-descuento-nc.mjs`). Su neto e IVA salen de la foto de la línea
  (`_nc_venta_desglose`). Toda nota tiene tope en lo vendido en la boleta
  (sus líneas de venta, sin el envío) menos las vigentes, y las unidades de una línea con un descuento
  acreditan lo que le queda por unidad, nunca más que su precio; si el descuento se llevó toda la plata
  de la línea, devolver la mercadería pide anular antes ese descuento. Un lector nuevo de `nota_credito_venta_items` toma la plata de
  `subtotal`, nunca de `cantidad × precio`.
  **El envío vive en `pedidos.cargo_envio`, dentro de `total`** (migs 389 y NNN cargo_1–4), y su
  desglose (`cargo_envio_desglose`) dentro de `total_neto`/`total_iva`, no de `total_real`. La plata
  a cobrar (saldo, cobranza, deuda, recorridos, rendiciones, transportista) usa `total`; la venta, la
  sexta parte, y su neto resta el desglose del envío efectivo (`total - GREATEST(total - cargo_envio, 0)`:
  0 sin productos). `posicion_fiscal` no: el IVA del envío se declara.
- **La comisión de un pedido es una: `_comision_lineas`** (gastos 5). La usan
  `calcular_comisiones` y la liquidación; un cálculo nuevo por pedido sale de ahí, no de una copia.
  Una línea congelada se identifica por producto + combo + origen (`clave`), nunca por
  `pedido_items.id`: `actualizar_pedido_items` borra y reinserta las líneas. Lo pagado es la foto
  (`empleado_liquidacion_lineas`, un libro de deltas, con el vendedor de cada línea: si cambia
  `pedidos.usuario_id`, al anterior le sale como ajuste). Desde la migración de la T9 (ola 3), el
  vendedor de un pedido entregado no se cambia (`actualizar_preventista_pedido` sólo acepta pendiente,
  en preparación y asignado): el camino es revertir la entrega, cambiar el vendedor y volver a
  entregar. `calcular_comisiones` es un cálculo y va
  por `pedidos.fecha`, así que su total puede no coincidir con lo liquidado.
  **La nota de crédito que le descuenta al vendedor resta de la comisión** (B16, #1545; decisiones
  del dueño del 16/11 y del 17/11): `_comision_lineas` baja cada clave por lo que acreditan las notas
  con `resta_comision` de la boleta (`_nc_resta_comision`, con tope en lo que la clave vende; sin
  renglón, en la del mismo producto o, si la boleta no lo tiene, en la de su renglón de mayor venta).
  La foto se decide al crear la nota y la liquidación toma las boletas antes de calcular, así que una
  nota no produce ajustes en el libro: lo ya liquidado no se mueve (salvo que se anule esa
  liquidación). El factor del adelanto de sueldo va sobre la venta neta de esas notas (sin nota que
  descuente, sobre el total). La base del gerencial (`nc`) resta lo mismo.
  El efectivo a entregar resta también los pagos al personal de esa rendición
  (`total_pagos_personal`), que el encargado ve sólo como un total. `confirmar_rendicion` rechaza
  si esa suma cambió desde que se abrió el cierre (`pagos_personal_visto`), como con los gastos.
- **La fecha de un gasto, de un movimiento de empleado y del pago de una liquidación tiene piso**
  (#1545, decisión del dueño): hasta 60 días antes de hoy, para todos, admin incluido. La regla es
  una, `_fecha_carga_validar_piso`, con espejo en `errorDeFechaVieja` (`src/utils/personal.ts`).
  Rige para la fecha que se tipea: al cargar y al cambiarla (un gasto viejo se corrige sin
  tocarla). La que sale de una rendición —el gasto fechado en el día de su rendición, el pago que
  sale de una— no tiene piso **si esa rendición existe** (#1562): ese chofer tiene, ese día y en
  esa sucursal, cobros o entregas, contados como los cuentan `_rendicion_pagos` y
  `_rendicion_entregas`. Una fila en `rendiciones_control` no alcanza, porque `confirmar_rendicion`
  la crea para cualquier día (decisión del dueño). La regla es `_fecha_rendicion_validar_piso`; el
  front exime sólo el día de la rendición que se está cerrando. Un camino nuevo que tome una fecha tipeada de gastos o de personal llama a
  `_fecha_carga_validar_piso`, y uno que tome el día de una rendición, a la de la rendición.
- **Un faltante de rendición se imputa al resolverla** (gastos 6): `rendicion_faltantes`, una
  línea por causal, atada a la clave de la rendición y no a `rendiciones_control.id`. La deuda es
  un movimiento `faltante` con las `rendicion_*`; los gastos son de la rendición, y un trigger no
  deja tocar uno con una línea viva. El efectivo a entregar resta los dos.
  `total_pagos_personal` es sólo `tipo = 'pago'`: una suma nueva de movimientos por rendición
  elige sus tipos. Se deshace todo junto (`deshacer_resolucion_rendicion`), nunca un pedazo.
  **El efectivo se cuenta al cerrar** (#1730, decisiones del dueño 01/12): `confirmar_rendicion` pide
  `efectivo_contado` en `p_gastos_rendicion` (sin él: «Actualizá la app») y lo guarda en
  `rendiciones_control`; el estado sale de la diferencia (`_rendicion_efectivo_a_entregar` − contado),
  no de quien cierra. Con el a entregar negativo no se cierra (lo pagado de su bolsillo va como gasto
  de «Un empleado»). Una confirmada no se edita: se reabre, siempre con motivo; un admin, cualquiera; un
  encargado, sólo la que cerró él y hasta 7 días después. Lo contado no se pierde (`rendicion_reaperturas`)
  y al volver a cerrarla con otro número queda como `efectivo_contado_original`.
  Lo contado de una disconformidad lo cambia sólo el admin, con motivo y hasta 7 días después del día de
  la rendición (queda `efectivo_contado_original`, el motivo, quién y cuándo). Con el número, `resolver_rendicion`
  reparte **exactamente** la diferencia: si falta, empleados, gastos no cargados y lo no imputado
  (`robo_perdida`, gasto de «Faltantes de caja» con nota); si sobra, una línea `sobrante` con nota, sin
  gasto. El sobrante es informativo (no es ingreso, no entra al gerencial; decisión del dueño 01/12): los
  dos se ven en el resumen del mes de Rendiciones (`diferencias_caja_mes`, admin y encargado). Una
  disconformidad sin número (de antes) se
  resuelve como siempre.
  **Contar antes de ver** (`politicas_comerciales.contar_antes_de_ver`, apagado por defecto, lo cambia sólo el admin):
  se cuenta con `contar_caja` y recién ahí se muestra cuánto tenía que haber; volver a contar pide motivo y guarda lo
  primero (`caja_conteos`). Una pantalla nueva que muestre la plata de una caja sin cerrar la tapa hasta que se cuente.
- **Lo que cobra la oficina se propone a la caja del chofer** (decisión del dueño del 24/12, que cambia el
  valor propuesto del #1710; quién puede poner a quién sigue igual y lo valida el server). Lo decide una
  función, `quienCobroDe` (`src/utils/quienCobro.ts`): si todo es de una sola persona, se la propone; si
  es de más de una, hay que elegir, y una boleta sin chofer cuenta como «Yo». El encargado elige entre
  «Yo» y el chofer de esas boletas. Una pantalla de cobro nueva usa esa función y `CampoQuienCobro`, dice
  en qué caja entra antes de cobrar (`useCajaDelCobro`: cerrada es hasta el último día que se le cerró a esa
  persona, no sólo ese día), y no pone quién cobró en la huella del cobro de una boleta o de la ficha: un
  cobro cortado que se repite cambiándole la caja lleva la misma clave, y si había entrado el server lo
  rechaza en vez de cobrar dos veces. Las masivas sí lo ponen, porque cobran sólo lo que cada boleta debe. Un
  adelanto de sueldo no es de ninguna caja: va a nombre de quien lo carga.
- **Cada sucursal tiene la fecha desde la que cierra sus cajas**, `politicas_comerciales.cierra_cajas_desde`
  (decisión del dueño del 24/12; reservada, la cambia sólo el admin). Con fecha, las cajas sin cerrar se
  cuentan desde ese día y no dejan de avisarse a la semana (cambia el #1455 sólo para esas sucursales), y
  una pendiente anterior es «Sin controlar» (`quedaSinControlar`): no se pide ni se cuenta, pero se puede
  cerrar. En NULL siguen los últimos 7 días, sin aviso en la app. En las dos se esperan más de 2 días. La
  cuenta es una, `_cajas_sin_cerrar` (sólo de server): la usan `cajas_sin_cerrar()`, para admin y
  encargado, y `bot_metricas_admin_dia`. Un aviso nuevo sale de ahí.
- **Un cobro por transferencia nace «a verificar»** (ola 3, #1730; decisiones del dueño del 30/11 al
  02/12). Lo pone `trg_pagos_transferencia_a_verificar` en `transferencias_verificacion` (sólo de server),
  sólo para pagos posteriores a la migración (`_transferencias_corte_pago_id`): los pagos raíz de una
  misma transacción, cliente, quien cobró, fecha y referencia son UNA transferencia, salvo dos de la misma
  boleta, y sus pedazos van con ella. Un camino nuevo de cobro no hace nada: lo cubre el trigger; uno que
  REPONGA un cobro por transferencia (como `anular_salvedad`) fija `app.transferencia_repone` con el pago
  de antes, para volver a su transferencia y no nacer como otra, y no repone el de una «la debe el
  cliente» (decisión del dueño 02/12). La rendición del efectivo no la espera.
  La oficina marca «Entró» / «No entró» (`marcar_transferencia`; un encargado no marca lo que cobró
  él), y si no entró **el admin** decide cada vez quién la debe: `'cliente'` borra sus pagos vivos (la
  boleta vuelve a deber; foto en `pagos_anulados`) y `'chofer'` le carga a quien cobró (con ficha
  activa) un `ajuste` negativo en Personal, no un faltante de la rendición, que ya cerró y cuadra exacto. «Quien cobró» es `pagos.cobrado_por` tal como
  se cargó (la caja del cobro: el chofer que cargó la oficina, o la oficina si se puso a sí misma; nunca el
  transportista de la boleta), y si es un admin sólo la debe el cliente.
  Ese cargo sigue a lo vivo al confirmar (`trg_pagos_zz_transferencia_cargo` marca `cargo_revisar` y un
  constraint trigger diferido de la transferencia ajusta lo que cambió; nada a un dado de baja, queda en
  `cargo_sin_ajustar`), Personal no revierte esos
  movimientos, y el ajuste pide el empleado NOWAIT (con una liquidación en curso, 40001 y reintento). Si
  aparece la plata, el admin lo deshace con motivo (`deshacer_no_entro_transferencia`): vuelve la
  transferencia entera (lo vivo más lo que recortaron las salvedades, nada más), con su linaje, y lo que
  sobra va por FIFO; anular después una salvedad no la repone otra vez y aplica lo suelto por FIFO. El aviso es a los `politicas_comerciales.dias_aviso_transferencia` días (reservado).
  **Un «Entró» lo deshace sólo un admin, con motivo** (`deshacer_entro_transferencia`, decisión del dueño del
  22/12): vuelve a «a verificar» sin mover plata y queda quién y por qué; el que vino de «Apareció la plata» no
  se deshace, porque ya devolvió el cobro. Mientras está en «Entró», su pago (o un pedazo) no pasa a otra forma:
  lo frena el trigger de `pagos`, por todo camino. Corregir un pago a transferencia lo pone a verificar aunque
  venga de un saldo a favor; en el INSERT no, porque cada pedazo de un crédito sería otra transferencia. Varias
  juntas se marcan con `marcar_transferencias_entro`, que llama a `marcar_transferencia` por cada una, por id: las
  que no se pueden quedan como estaban y vuelven con su motivo. En la pantalla nada cambia de lugar al marcar
  (`enSuLugar`): si los renglones suben, el toque siguiente cae en la de al lado.
  **Lo que se devuelve de una transferencia queda a favor si la plata entró**, se devuelva antes o después de
  marcarla (decisión del dueño, #1826). En «Entró» se suelta al bajar el total; antes, el cobro se recorta y queda en
  `transferencia_devoluciones`, que «Entró» acredita. Un camino nuevo que recorte, borre o reponga un cobro por
  transferencia sin verificar mantiene esa tabla (`pago_vivo_id`, `acreditado_pago_id`), y uno que marque «Entró» toma
  antes las boletas con `_transferencias_tomar`.
- **En el personal, el empleado se toma antes que la rendición y que el gasto** (GTO-E, ola 2 de
  #1603): los empleados por id, después la rendición, después la fila. Así lo hacen
  `registrar_movimiento_empleado`, `liquidar_empleado`, `resolver_rendicion`, `_guardar_gasto` y
  `_anular_gasto`; un camino nuevo que escriba la cuenta de un empleado lo toma primero, no confía
  en el FOR KEY SHARE de la FK. Los rubros de gasto son de toda la empresa: los cambia sólo un admin
  de todas las sucursales (decisión del dueño). La edición de un gasto manda `updated_at_esperado` y
  el server rechaza si otro lo cambió (decisión del dueño), y el tope del IVA es el 27 % del neto más
  un centavo por renglón de la factura (`gastos.renglones_factura`, de 1 a 99; decisión del dueño).
  `_rubro_es_sueldo` frena «sac» y «vacaciones» como palabra en cualquier parte del nombre, y
  «comisiones» salvo la de un medio de cobro (decisión del dueño). También «premios», salvo los de
  clientes, los sorteos y el del seguro: el aguinaldo y los premios son movimientos de la cuenta del empleado, no van
  sumados al sueldo ni como gasto, y restan enteros en el mes de su fecha (decisiones del dueño del 29/12).
  El alta de un gasto y la de un empleado llevan `clave` en el JSON (`altas_por_clave`, la pone el
  hook con `useRequestIdEstable` por contenido): la misma clave con lo mismo devuelve el del primer
  intento; sin clave (un PWA de antes), como siempre (reportes-R3). La edición de un empleado
  conserva lo que el JSON no trae, y un null explícito lo borra (reportes-R2). Un movimiento a mano
  y una liquidación llevan `p_clave` (el mismo patrón; Com-B3, ola 3). Un pago al personal que sale
  de una rendición, suelto o de una liquidación, tiene tope en `_rendicion_efectivo_a_entregar`
  (#1534). Un empleado con comisión sin liquidar no cambia de sucursal (decisión del dueño del 25/11:
  cada sucursal paga lo que se vendió en ella), ni se le saca o se le cambia el usuario (26/11: lo
  pendiente quedaría sin ficha que lo liquide): un camino nuevo que mueva la ficha o su usuario mira
  `_empleado_comision_sin_liquidar`.
- **Anular una liquidación pagada pregunta si la plata ya se entregó** (decisión del dueño, 29/12/2026: «Sí,
  conservarlo»), con el «sí» marcado. Con el sí el pago queda y la próxima liquidación lo descuenta: ya lo
  hace `_liquidacion_json` con el pago de una anulada que no tiene reversa. Si volvió, se revierte. El de una
  rendición cerrada queda siempre. `anular_liquidacion` sin la respuesta (`p_conservar_pago` NULL) se rechaza
  si hay un pago por decidir, para que una app de antes no lo borre callada. El conservado queda marcado en
  `empleado_liquidaciones.pago_conservado`, que es lo que LIQ-D no cuenta: un camino nuevo que deje sin
  reversa un movimiento de una anulada lo marca igual, o LIQ-D se pone rojo.
- **El IVA de lo comprado con factura es costo sólo en el estado de resultados** (decisión del dueño del
  24/12). Ahí restan, después de la contribución: el IVA de la mercadería que SALIÓ en el mes
  (`_eerr_iva_compras`: en promedio con lo que había en el depósito cuando la línea tomó su costo, no el de
  las facturas del mes), el de
  los gastos con factura A o M (`_eerr_gastos_por_mes`) y el consumo interno, el mismo monto del gerencial.
  El margen y la contribución siguen siendo los del gerencial, y el costo de los productos, `gastos.costo`,
  `gastos_por_mes` y la posición fiscal van sin ese IVA. Las percepciones, de compras y de gastos, quedan
  afuera. Una pantalla que diga cuánto va al resultado de un gasto usa `montoAlResultado` o
  `cuotaAlResultado` (`src/utils/gastos.ts`), nunca `costo`. Una compra, una devolución al proveedor o una
  anulación de hoy no cambian un mes cerrado; editar la compra sí. El último renglón dice «Ganancia» sólo
  si el mes ya restó gastos y sueldos (`rotuloUltimoRenglon`); en la Red, los de cada
  sucursal que vendió en el mes (decisiones del dueño del 28/12): con una sin gastos dice «Antes de gastos»,
  con una sin sueldos «Antes de sueldos», y abajo a cuál le falta. El aviso de arriba sale de
  `aviso.sucursales`.
- **Un vale blanco está saldado por naturaleza** (migs 317/318): `tipo_factura = 'VB'` ⇒
  `monto_pagado = total`, `estado_pago = 'pagado'` y **cero** filas en `pagos` (lo fuerza
  `actualizar_estado_pago_pedido` y el CHECK `pedidos_vb_coherente`). No es deuda, no se
  cobra, no comisiona (tampoco lo cobrado con `adelanto_sueldo`) y no cuenta para metas. Todo
  `UPDATE` que cambie `tipo_factura` —o el total de un VB— **nombra `total` y `monto_pagado`
  en el `SET`**, aunque un trigger BEFORE ya los ajuste: los AFTER `OF total, monto_pagado`
  (saldo, recorrido) disparan por la lista del `SET`, no por lo que cambió el BEFORE.
  Y `'vale_blanco'` **ya no es forma de pago**: un trigger lo rechaza al escribirlo en `pagos`
  y en `pedidos` (317), y los CHECK `pagos_sin_vale_blanco` y `pedidos_sin_vale_blanco` (320)
  lo cierran. No lo agregues a ninguna lista de formas de pago: el consumo interno es el
  comprobante VB, que nace por `crear_pedido_completo` o `cambiar_tipo_factura_pedido`.
- **El precio de venta lo decide el admin.** Para el resto, las RPCs que insertan líneas de
  venta llaman a `precio_fuera_de_politica`, que pone **piso y techo** (migs 363 y 369). Piso:
  lista o escala aplicable menos el descuento del cliente. Techo: la lista de hoy, sin escalas
  ni descuentos (sólo bajan el precio). Para el replay valen, en los dos, sólo el precio
  inmediatamente anterior, > 0, vigente al menos 15 minutos y dentro de
  `politicas_comerciales.ventana_precio_anterior_horas`; en la edición, el piso conserva el
  precio guardado si ningún grupo se achica ni un producto con mínimo por producto en una
  escala del grupo baja y queda por debajo de ese mínimo (venta-B1), y el techo conserva siempre
  el máximo guardado.
  La ventana la edita **sólo el admin**, desde /configuracion
  (`actualizar_ventana_precio_anterior`, mig 368): afloja el piso y el techo del encargado, y
  la puede usar también quien está online (tras una suba, el precio viejo más barato; tras una
  baja, el viejo más caro). El check **PRECIO-A** de `auditoria_integridad()` se pone rojo si
  una función nueva inserta `pedido_items` sin llamarlo, y el piso tiene espejo con gate
  (`pisoPrecio.espejo.json`); el techo no, porque no depende de las escalas. El regalo va a
  precio 0 por CHECK (`pedido_items_regalo_a_precio_cero`). Al editar, la línea de venta que
  vuelve con el mismo producto, combo y precio conserva `origen_precio`, `precio_lista_al_crear`,
  `descuento_pct` y la escala con que se vendió; la que cambia de precio los toma de hoy, salvo la
  suelta que queda en la lista del día de la venta, que conserva esa lista (origen 'lista').
- **Editar un pedido no le cambia el precio, en silencio, a lo que ya estaba vendido** (decisión del dueño
  del 23/12: «el problema no es la regla, el problema es el cambio silencioso»). El renglón que ya estaba
  conserva el precio con que se vendió, haya subido o bajado la lista; pasar a los de hoy es el botón
  «Actualizar a precios de hoy». Lo que ya estaba se cotiza con la lista del día de la venta
  (`pedido_items.precio_lista_al_crear`) y lo nuevo con la de hoy. Lo que la edición sí mueve (gana o pierde
  el precio por cantidad, entra o sale de un combo, o el server no le acepta el precio viejo a quien no es
  admin) lo dice el renglón antes de guardar: `cambiosDePrecio` compara lo vendido con lo que se va a guardar,
  no con cómo se calculó. La regla vive en `src/utils/precioVendido.ts`. Una pantalla nueva que vuelva a
  cotizar algo ya vendido hace lo mismo, o muestra el antes y el después (como `ModalCambiarCliente`).
- **El IVA de una venta sale de `condicion_iva`, nunca de `COALESCE(porcentaje_iva, 21)`**
  (#1258). La regla es `_alicuota_iva_venta(condicion, porcentaje)` —exento o no gravado → 0;
  gravado → su porcentaje, 21 si no tiene— y su espejo en el front, `alicuotaIvaVenta`. Un
  camino nuevo que inserte líneas de venta además normaliza el JSON al entrar con
  `_items_precio_redondeado`: `precio_unitario` es `numeric(10,2)`, y con el precio crudo el
  subtotal y el desglose no cierran contra el precio guardado. Lo que ya existe usa la **foto**
  de la línea (`pedido_items.porcentaje_iva`), no el IVA de hoy del producto
  (`cambiar_tipo_factura_pedido`). Una foto 0 en una línea de venta es ambigua —miles de líneas
  anteriores a julio 2026 la tienen por default— y cae al producto. La NC de venta guarda su
  `neto` e `iva` (la foto de lo que acredita) y `posicion_fiscal` los resta por la fecha de la
  nota (#1257), que es la de su boleta (B16). Por eso el ZZ↔FC exige que no haya NC vigente.
- **El techo del impuesto interno es 99 % nominal** (CAT-9 de #1596, decisión del dueño).
  `productos.impuestos_internos` y `compra_items.impuestos_internos` son la tasa **efectiva**
  sobre el neto, `100·n/(1−n)`: van de 0 a 9900, no de 0 a 100. El nominal lo frenan
  `cambiar_alicuota_ii` y `ii_alicuotas_tasa_rango`, con espejo en `II_NOMINAL_MAXIMO`
  (`src/utils/impuestosInternos.ts`).
- **Lo que falta en un conteo resta del resultado del mes; lo que sobra se muestra y no suma** (decisiones
  del dueño del 29/12). Cada producto va por su lado: el sobrante de uno no tapa el faltante de otro.
  → `migrations/CLAUDE.md`.
- **Lo vencido avisa y no frena**: quien vende lo ve por `vencidos_para_vender`, y quien arma o carga el
  reparto por la huella de lotes del pedido, medido al día en que sale el camión. Lo que vence hoy no está vencido.
- **El conteo de stock se mide contra lo que TIENE QUE HABER en el depósito, no contra el stock** (`planilla_control_stock`,
  `_vendido_en_deposito`; en el front, `src/utils/controlStockDeposito.ts`) → `migrations/CLAUDE.md`.
- **El criterio de merma y la cascada de costo viven en una función** (`mermas_valorizadas`, `costo_valuacion`) → `migrations/CLAUDE.md`.
- **`productos.costo_promedio` no puede ser base de sí mismo** (foto del alta, `_cpp_linea`) → `migrations/CLAUDE.md`.
- **Cancelar una compra le borra los lotes**: decidí antes qué hacer con ellos → `migrations/CLAUDE.md`.
- **La compra guarda el nombre de su proveedor** (#1557, decisión del dueño). Lo pone
  `trg_compras_guarda_proveedor_nombre` en cada alta o cambio de proveedor, y `eliminar_proveedor` lo
  deja vigente antes del DELETE: la FK pone `compras.proveedor_id` en NULL y la compra se sigue leyendo
  por `proveedor_nombre`. Un camino nuevo que escriba compras no manda el nombre: lo pone el trigger.
  Eliminar un proveedor además borra sus equivalencias y deja sus productos sin proveedor.
  Agrupar por proveedor va por `proveedor_id` (con el nombre de hoy), y por el nombre guardado sólo
  la compra sin id: el guardado es el de la fecha de la compra (`bot_compras_periodo`, #1565).
- **El total de una ZZ incluye sus cargos en factura** (#1593, decisión del dueño): es lo pagado,
  10 × 100 con un flete de 300 dan 1.300. La ZZ guarda `bonificaciones` y `no_gravado` en 0: el
  cuadre del alta y COMPRA-A1 suman los cargos `en_factura` de `compra_cargos`, y el front los
  lleva en `cargosEnFactura`. En una FC no cambia: el cargo gravado va a `bonificaciones`, y el no
  gravado o exento a `no_gravado`, con su signo: un descuento sobre renglones exentos o no gravados lo
  deja negativo, hasta lo que suman esos descuentos (#1590, tarjeta C3 de #1603). Un descuento no
  gravado no pasa de lo que suman los renglones no gravados, ni uno exento de los exentos
  (`_compra_descuento_fuera_de_tope`): sobre renglones gravados va como bonificación gravada.
- **Una NC de compra no pasa lo que le queda a la compra** (su total menos sus notas vigentes): el ajuste
  siempre, y la devolución si la compra tiene un ajuste (#1557, #1565; decisión del dueño). La devolución
  se valúa neta de la bonificación y de los descuentos de cabecera (`_compra_factor_neto`, #1590 D16):
  un descuento con reparto le baja el neto sólo a sus renglones, y el resto va parejo. En una FC el neto
  baja con todo descuento en factura y el IVA sólo con los gravados (`_compra_factor_iva`): uno no gravado
  no le bajó el IVA a la factura (H5 de #1590). Devolver todo nunca acredita más que lo pagado. Un camino
  nuevo de NC hace igual.
- **Una NC de compra se anula, no se borra** (`anular_nota_credito_compra`, #1590 D15): queda
  `anulada` con su motivo, y deshace el stock, los lotes que tomó (`notas_credito.lotes_tomados`), el
  promedio y la reposición. Una devolución anterior a la 483 (10/11/2026) no se anula: no corrigió el
  promedio ni sus lotes. Toda suma de las notas de una compra filtra `NOT anulada`; un camino nuevo
  que baje lotes por una nota los anota ahí. También la posición fiscal, el gerencial, el bot y el
  front (`esNotaVigente`, B18 de #1603): la anulada no resta en ningún período. Y sólo una nota
  vigente deja la compra sin editar, anular ni cambiar de proveedor; la anulada ya devolvió lo suyo.
  El detalle de la compra (historial) la sigue mostrando, marcada, con quién, cuándo y por qué.
- **La nota de crédito de compra resta en el mes de su fecha, la del papel** (decisión del dueño del 29/12).
  Nunca futura ni anterior a la compra; quien no es admin carga las del mes en curso y, hasta el día
  `politicas_comerciales.dias_nota_compra_mes_anterior` (reservada, 3), las del anterior. La regla es
  `_fecha_nota_compra_fuera_de_rango`, con espejo en `src/utils/fechaNotaCompra.ts`: un camino nuevo que
  cree notas de compra la llama.
- **La foto de una factura escaneada no se guarda** (decisión del dueño del 29/12): va en el pedido a
  `escanear-factura` y se descarta. Nada nuevo sube al bucket `facturas`; la función borra lo que suba una
  app sin actualizar.
- **Un envío a un producto desactivado lo reactiva sólo con la confirmación** (#1558 D7): el renglón
  trae `"reactivar": true`; sin la marca, `aceptar_movimiento_sucursal` rechaza.
- **El total de una ZZ lo pone el server** (#1603): el subtotal, los otros impuestos y los cargos
  `en_factura`, en el alta y en la edición, mande lo que mande el front (un PWA de antes de la 506
  manda el subtotal). Un descuento en factura que lo deja negativo se rechaza con su motivo. Un camino
  nuevo que escriba `compras.total` de una ZZ lo calcula igual.
- **`productos` se concede columna por columna y los costos no se leen por REST** (#974).
  `authenticated` y `anon` no tienen `SELECT` sobre la tabla sino sobre una lista de columnas
  sin `costo_real`/`costo_promedio`/`costo_sin_iva`/`costo_con_iva`; esos los da la RPC
  `costos_productos()` sólo a admin y encargado. Tres corolarios: (1) **un `*` sobre productos
  por PostgREST** —`select('*')`, un `.select()` pelado tras insert/update, `productos(*)` en un
  embed— **falla la consulta entera, para todos los roles**: se pide `PRODUCTO_COLUMNAS`
  (`src/lib/productoColumnas.ts`), y lo vigila su test; (2) **una columna nueva de productos nace
  invisible**: su migración la concede (`GRANT SELECT (col) ... TO authenticated`, sin `anon`) y se suma
  a `PRODUCTO_COLUMNAS`; (3) `REVOKE SELECT (col)` sobre un `GRANT` de tabla vigente no hace nada
  —por eso se revocó la tabla—. El depósito tampoco lee `compra_items` ni `nota_credito_items`
  (mig 405, #1245): cada línea es un costo, y sus policies de SELECT son de admin y encargado. Desde
  #1557 (CMP-6, decisión del dueño) tampoco las cabeceras: `compras`, `notas_credito`, `compra_cargos`
  y `compra_cargo_repartos`.
- **Un producto con stock, con lotes (aun agotados) o que es el regalo de una promo no se borra: se
  desactiva** (1561-b2, decisión del dueño). Lo frena `productos_rechazar_borrado_con_historial`,
  junto con el historial; sin nada de eso se borra y su `stock_historico` se va con él. Tampoco uno que
  está en una meta (`trg_productos_rechazar_borrado_en_meta`, 1601-b9), y cada id de
  `metas_preventista.producto_ids` es un producto de la sucursal de la meta (su trigger, la FK que un
  array no puede tener, y META-A de `auditoria_integridad()`).
- **El código de un producto es único por sucursal, sin mirar mayúsculas ni los espacios de los
  bordes** (1561-b1, decisión del dueño D31), como los rubros: índice
  `productos_codigo_unico_por_sucursal` sobre `upper(btrim(codigo))`, sin los vacíos (un producto
  sin código no choca con nadie), y `trg_productos_codigo_unico` da el mensaje con el producto que
  ya lo tiene, sólo a quien pasa la policy de escritura (el server, o un admin en su sucursal
  activa): corre antes que la RLS, y a cualquier otro le devuelve la fila para que la RLS dé su 42501
  (el depósito no lee productos y no puede sondearlos por código). El encargado que acepta un envío
  recibe el 23505 del índice, que el front traduce (`mensajeAlAceptarEnvio`). Busca por el índice
  (DEFINER, sin `ORDER BY` y con `plan_cache_mode = force_custom_plan`): un trigger por fila cuyo
  plan guardado recorre la sucursal hace cuadrática un alta masiva en una base nueva. Espejo en `src/utils/codigoProducto.ts`. Un camino nuevo que escriba
  `productos.codigo` no lo valida aparte: lo frena la base.
- **Un stock mínimo de 0 es «sin alerta», y vacío es 10** (CAT-13, decisión del dueño): con alerta,
  está bajo cuando `stock <= mínimo`. Es una regla en tres lugares: `stockBajo`
  (`src/utils/stockMinimo.ts`), su copia del bot (`supabase/functions/_shared/utils/stockMinimo.ts`)
  y `bot_metricas_admin_dia`. Una pantalla o un reporte nuevo de stock bajo usa una de ellas.
- **La compra mínima del pedido la cambia sólo el admin, hasta $ 99.999.999** (1561-b9 y 1596-b3,
  decisiones del dueño), y el mínimo de venta, hasta 99.999.999 u. Los rubros son únicos sin mirar
  mayúsculas ni espacios de los bordes (`upper(btrim(nombre))`, por sucursal y rubro padre), y las
  zonas y las patentes de los vehículos también, por sucursal (D13 y Var-B6; espejo de zonas en
  `src/utils/nombreZona.ts`).
- **La cadena de sustituciones de un regalo es de la LÍNEA, no de la promo** → `migrations/CLAUDE.md`.
- **La asignación de un cliente tiene TRES estados, no dos**: sin asignar / asignado a X /
  `reservado_admin` (mig 214). Son excluyentes. Cuidado con que "sin asignar" significa
  **visible para todos los preventistas** (mig 028), o sea lo contrario de reservado. Y
  `reservado_admin` **no** es "solo lo ve admin": lo ven también el encargado, el que le reparte un
  pedido y el preventista que ya le vendió —esa excepción es la que evita que sus pedidos
  viejos pierdan el cliente y desaparezcan por los `!inner` de `usePedidosQuery`—. Quién ve un
  cliente es **una sola regla, `_cliente_visible`** (1564-b12 de #1603, decisión del dueño), que
  usan `mt_clientes_select` y `obtener_resumen_cuenta_cliente`: admin y encargado ven todos; quien
  actúa como preventista, los libres y los suyos; cualquiera, el que le vendió y el de un pedido
  que reparte (también el depósito con el extra de chofer); el depósito, nada más; un rol nuevo no
  hereda nada. `verificar_duplicado_cliente` queda afuera a propósito (avisa de un duplicado entre
  todos), y el bot va aparte. Una lectura nueva de clientes con permisos de server usa esa función,
  como `EXISTS (SELECT 1 FROM _cliente_visible(...))`: es `SETOF` para que la policy la inlinee (una
  función SQL escalar con subconsultas se llama fila por fila). Una tabla hija de clientes que
  lee el preventista (los descuentos por rubro, `cdc_select`) suma un `EXISTS` sobre `clientes`, que
  pasa por esa RLS: no repite la regla (SEG-1, tanda 6 de #1603). Todo
  camino nuevo que ofrezca clientes *para operar* lo excluye; todo camino de *historial* lo
  sigue mostrando.
  Desde la 358 esa excepción de historial vale para **cualquier** cliente, no sólo el
  reservado: el preventista ve todo cliente al que ya le vendió aunque hoy lo atienda otro.
  O sea que `useClientesQuery` le devuelve clientes con los que **no** puede operar. Un
  listado, selector o contador nuevo usa `useClientesOperativosQuery` (o
  `esClienteOperable`); `useClientesQuery` queda para resolver por id.
  Ver no es editar: `mt_clientes_update` le pide al preventista la misma rama de operar.
  **El cliente que da de alta un preventista queda asignado a él**, por /clientes y por el alta rápida del
  pedido (FRV-2, tanda 6; decisión del dueño): la regla es una, `preventistaIdsDelAlta`.
  Desde la 378 (#1182/#1183), el que reparte un pedido (sin VB) ve su cliente sin poder
  operarlo, y sólo quien actúa como preventista en la sucursal (`_actua_como_preventista`) puede
  tener clientes asignados: el trigger de `cliente_preventistas` frena al transportista y al
  encargado; el admin y el server no pasan por ahí. El admin sí tiene que elegir a quien actúa como
  preventista activo en la sucursal del cliente (#1374 y D12, la regla de ASG-B:
  `_preventista_activo_de_sucursal`), por REST y por `guardar_cliente`; el server y la reasignación
  por zona, no.
- **La zona manda la asignación** (mig 359). Cada zona tiene a lo sumo **un** preventista
  (`preventista_zonas`, UNIQUE por zona) y sus clientes son de él. Linkear la zona o cambiar
  el dueño pasa **todos** sus clientes al dueño (`asignar_preventista_zona`). Cambiarle la
  zona a un cliente lo pasa al dueño de la nueva (`trg_clientes_zona_asigna_duenio`). Quitar
  el link no toca a nadie. El reservado nunca recibe preventista. `preventista_zonas` **no se
  escribe a mano**: sin la RPC no se reasignan los clientes, y por eso no tiene policies de
  escritura. Un camino nuevo que cambie `clientes.zona_id` no tiene que reasignar: lo hace
  el trigger. Uno que asigne preventistas **en bloque** pasa por `_asignar_clientes_a`. Lo vigilan
  **ASG-A** (el dueño de la zona y nadie más) y **ASG-B** (la cartera es de quien actúa como
  preventista activo en la sucursal del cliente).
- **Un regalo se mide contra la promo con la que se armó** (`promos_del_pedido`) → `migrations/CLAUDE.md`.
- **Un combo son líneas comunes, y un producto puede ir en DOS líneas de venta** → `migrations/CLAUDE.md`.
- **La promo de un pedido se mide en `LEAST(fecha del pedido, hoy)`**, en el alta y en la
  edición, en el front y en el server (#1152). En el front lo calcula `fechaReferenciaPromo`
  (`src/utils/fechaReferenciaPromo.ts`): para hoy o una fecha futura devuelve `undefined`, que
  usa el cache de hoy. En el server, el `v_d` de `regalo_fuera_de_promo` y el de
  `combo_fuera_de_regla` (#1260), que aceptan además "o en hoy" a propósito, para no ser nunca
  más estricto que el front. Un camino nuevo que resuelva las promos o los combos de un pedido
  usa esa función, no `pedido.fecha` pelado ni `undefined` (`ModalCambiarCliente` usaba
  `pedido.fecha`). En el alta son dos llamadores (`ModalPedido` muestra, `PedidosContainer`
  guarda y encola), y tienen que pedir la misma fecha.
- **La fecha de un pedido tiene piso y techo para quien no es admin** (#1514, mig 481; decisión
  del dueño). Va de hoy hasta `politicas_comerciales.dias_atras_fecha_pedido` días atrás (7 por
  defecto, de 0 a 30), y ese número lo cambia sólo el admin. Sin piso, una fecha atrasada medía la
  promo en una vigencia vencida (el `LEAST` de arriba) y llevaba la venta a otro mes. La regla es
  una, `_fecha_pedido_fuera_de_rango`, con espejo en `src/utils/fechaPedido.ts`, y la política la lee
  `_dias_atras_fecha_pedido` (DEFINER, #1603): por RLS el depósito con el extra de chofer, o quien
  está parado en otra sucursal, no ve la fila y le regía el 7. Una regla nueva que lea
  `politicas_comerciales` corriendo como el usuario hace lo mismo. La llaman el alta
  (`crear_pedido_completo`) y, para el encargado, `pedidos_proteger_columnas`: así la edición la
  cumple por `actualizar_fechas_y_notas_pedido` y por un PATCH directo, y sólo si la fecha cambia
  (un pedido viejo se sigue editando). Un camino nuevo que tome la fecha de un pedido del usuario la
  llama; el admin y el server (DEFINER) no tienen ni piso ni techo. Un encolado más viejo que el
  piso falla al sincronizar con el motivo y queda en la cola: no se pierde, y lo carga un admin.
- **La fecha de una entrega también tiene piso y techo** (#1597, mig 505; decisión del dueño): de
  hoy hasta los mismos `dias_atras_fecha_pedido` para quien no es admin, y hasta 60 días atrás para
  el admin; nadie con fecha futura. Sin piso, una entrega vieja fabricaba la rendición que exime a
  un gasto de su piso. La regla es una, `_fecha_entrega_fuera_de_rango`, con espejo en
  `src/utils/fechaEntrega.ts`. La llaman las dos masivas y `pedidos_proteger_columnas` (el PATCH
  del chofer, el de admin y encargado y `actualizar_fechas_y_notas_pedido`), ésta sólo si el día
  cambia. Un camino nuevo que fije `pedidos.fecha_entrega` con una fecha del usuario la llama. Un
  ensayo que entrega con una fecha de 2099 para no cruzarse con prod ya no entra: usa una fecha
  dentro del rango.
- **La entrega programada va de hoy a 60 días adelante** (1559-b6, decisión del dueño). La regla
  es `_fecha_entrega_programada_fuera_de_rango`, con el techo espejado en
  `src/utils/fechaEntregaProgramada.ts`; el piso es la fecha del pedido si es anterior a hoy (la
  cola, el admin), y en la edición rige sólo si cambia (`pedidos_proteger_columnas`).
- **El alta no acepta un regalo sin promoción ni una sucursal inactiva** (1558-b2 y 1561-b4,
  decisiones del dueño). Un regalo sin promoción no bajaba stock y nada lo devuelve: no nace, y la
  edición sólo conserva el que el pedido ya tenía. La sucursal inactiva se mira en el alta, no en
  `current_sucursal_id()`. El cambio de cliente (`app.cambio_cliente_desde`) recrea y pasa.
- **El alta en duda no se encola sola ni con otra clave** (D56 y M5 de #1603). Si el alta falla
  por la red, su clave (`pedidos.offline_id`) queda en duda y la pantalla ofrece la cola con esa
  MISMA clave: si había entrado, `crear_pedido_idempotente` devuelve ese pedido. Antes de acuñar
  otra se le pregunta al servidor, y un «no entró» dentro de los 30 s del último intento no vale
  (`verificacionConfiable`): el intento puede seguir corriendo y su fila sin COMMIT no se ve. Un
  camino nuevo que pregunte por una clave de alta pasa por ahí.
- **La versión de un pedido (`updated_at`) la pone el server** (1595-b6): un UPDATE de
  `authenticated` que cambia algo la mueve a `now()` en `pedidos_proteger_columnas`, y uno que no
  cambia nada la deja. Lo que mande el cliente en esa columna no cuenta, y desde los cierres de la
  tarjeta C6 un PATCH que la nombra da 42501: no está en el `GRANT UPDATE` de `authenticated`. Una
  RPC que la mueve devuelve `updated_at_anterior` y `updated_at` (la edición adopta con
  `versionTrasCambioPropio`).
- **El límite de usos de una promo cuenta el corte, no la línea, y lo hace cumplir un trigger**
  (`trg_limite_usos_promo`, #1300) → `migrations/CLAUDE.md`. Al editar o cambiar el cliente, el
  regalo de una promo que se apagó se conserva (`promosConRegalo`): la política rige el alta. Se
  conserva pero NO CRECE (promos-B6, decisión del dueño del 24/11): V×10 + R×4 con la promo apagada,
  editado a V×20, sigue con R×4; bajar la venta lo recorta como siempre. Lo mide
  `regalo_fuera_de_promo` en cortes, con espejo en `regaloQueNoCrece` (`src/utils/regaloPromoApagada.ts`);
  el admin no tiene ese tope.
- **El día es el argentino, no el del servidor** (#1250). La base corre en UTC: entre las 21 y
  las 24 de Argentina `CURRENT_DATE` ya es mañana, y la mora, las alertas y las metas corrían un
  día de noche sin que fallara nada. En una función va `_tablero_hoy()`; en un default de
  columna, `((now() AT TIME ZONE 'America/Argentina/Tucuman'))::date` inline (un default se
  evalúa con los permisos de quien inserta). `::date` sobre un timestamptz también corta en UTC:
  `(x AT TIME ZONE 'America/Argentina/Buenos_Aires')::date`. Lo vigila
  `scripts/check-fechas-utc.mjs` contra `scripts/fechas-utc-permitidas.json`, que sólo se achica.
  Desde #1298 mira también vistas, policies y CHECKs, y `CAST`, `date_trunc`, `to_char` y
  `extract` sobre `now()` o una columna timestamptz; las funciones van por **firma**, así que
  cambiarle los parámetros a una de la lista obliga a actualizarla en el mismo PR. Los ensayos
  `scripts/test-*.sql` también usan el día argentino (`public._tablero_hoy()`), no `CURRENT_DATE`:
  de noche el job de CI les mandaba una fecha futura (B13d). Lo vigila
  `src/test/ensayosDiaArgentino.contract.test.ts`, y un ensayo se prueba con el día corrido con
  `node scripts/ci/ensayos-sql.mjs --tz Pacific/Kiritimati --solo <ensayo>`.
- **Un reporte cierra contra su propio total** (#1262, mig 410). Toda lectura de `pedido_items`
  para un reporte va con **LEFT JOIN a `productos`**: hay líneas de productos borrados
  (`producto_id` NULL, de antes de que la FK pasara a RESTRICT) y con JOIN se caen de la venta
  pero no de `pedidos.total`. Sin producto, `costo_valuacion` da el costo congelado o NULL, que
  es "sin costo". Lo mismo con `perfiles`: un pedido sin `usuario_id` va como "(sin vendedor)".
  Y "Red" (`p_sucursal_id` NULL) es **`_sucursales_red()`**: las activas que el usuario tiene
  asignadas, o todas las activas para el servidor. No una copia: con dos definiciones, dos
  números de la Red no cerraban entre sí. Lo vigilan **REPORTE-A** (un JOIN interno a productos,
  al vendedor o a zonas en `reporte_*` y `tablero_*`) y los cruces de `check-integridad.mjs`.
  Una línea sin costo queda **fuera del margen** y se muestra aparte, y el % del margen va sobre
  la venta con costo (`margenSobreConCosto`) (#1562, decisión del dueño),
  y el rubro de un producto se rotula con **`_rubro_rotulo`** (el de `categoria_id`, el texto, o
  «Sin rubro»), igual en todos los reportes. «Compras del período» es neta de las notas de
  crédito de compra, con las notas aparte (`compras_notas_credito`, #1557).

## Trampas

**1. Corré los tests sin `.env`.** Tener `.env` local enmascara fallos de import que CI sí
detecta. La corrida sin `.env` es la que vale.

**2. Los worktrees nacen sin `.env` y sin `node_modules`.** La pantalla en blanco y la
pila de errores de typecheck en un worktree recién creado son **ambientales**, no del
código. Corré `npm ci` antes de diagnosticar nada.

**3. `migrations/` es una vista curada, no un espejo de producción.** La fuente de verdad
es el ledger de prod (`supabase_migrations.schema_migrations`). Y el número de una
migración **se reserva aplicándola, no escribiendo el archivo**: elegí el número al final,
justo antes de aplicar. Tres fuentes distintas pueden ocupar el mismo número —
`origin/main`, el ledger, y las ramas abiertas de otras sesiones— y a la tercera no se la
puede consultar. Ya falló tres veces. Detalle en `migrations/MANIFEST.md`.
Con sesiones en paralelo, el número **se pide y se espera confirmado** por quien coordina antes
de aplicar: avisarlo no lo reserva. El 06/11 cuatro sesiones avisaron una 463 y la aplicaron en
dos minutos (el ledger tiene cuatro `463_*` entre las 11:59 y las 12:01 UTC).
Si tocás el MANIFEST §D, tocá también el mapa `CONSOLIDACIONES` de
`scripts/check-migrations.mjs`: son espejo, y desalinearlos deja el gate rojo para siempre.

**4. `es_preventista()` NO significa "es preventista".** Devuelve `true` también para
`admin` y `encargado` (y para quien tenga el rol extra en `perfil_roles`). Ídem
`es_transportista()`, que incluye a `admin`. Un `CREATE OR REPLACE` descuidado de esos
helpers revierte el multi-rol en silencio.
Para preguntar por un uuid que no es `auth.uid()` (un trigger sobre `NEW`, el bot con
service_role) está `_actua_como_preventista(uuid, sucursal)` (mig 377, #1179): rol base
preventista o el extra de esa sucursal, sin admin ni encargado. Es de server, sin EXECUTE
para authenticated.

**5. Un embed ambiguo de PostgREST rompe la consulta entera.** Dos FKs a la misma tabla ⇒
`PGRST201`, y falla **toda** la query, no sólo el embed. El `select` es un string: no lo
ven ni `tsc` ni eslint ni los tests. Probá todo embed nuevo antes de mergear. Ya rompió
"Armar ruta" en producción. Desde #1135 `anon` no lee nada, así que con `curl` + anon key una
query bien formada da `42501`: sirve sólo para ver `PGRST200`/`PGRST201`, que PostgREST
resuelve antes de ir a la base (un `42501` quiere decir que el embed resolvió). El caso
positivo se prueba con el JWT de una sesión, o en SQL con `SET LOCAL ROLE authenticated` +
`request.jwt.claims`.

Y al revés: **una FK nueva entre dos tablas que ya tienen otra rompe los embeds que ya
existían**, también en los bundles viejos del PWA, que un deploy no arregla. Antes de aplicar
una migración que suma una FK, buscá en `src/` los embeds entre esas dos tablas; el que quede
pide su relación explícita (`perfiles!notas_credito_usuario_id_fkey(...)`). Pasó con la 523
(`notas_credito.anulada_por → perfiles`: el detalle de una compra dejó de cargar sus notas de
crédito); la 524 sacó esa FK.

Pariente de la misma familia: **dos sobrecargas SQL con rangos `[obligatorios, total]`
superpuestos** hacen que PostgREST no sepa cuál llamar y tire `PGRST203`, también en
runtime y también invisible para `tsc` y para los tests. Al cambiarle la firma a una
función, **dropeá la vieja** — no dejes las dos conviviendo "por compatibilidad".

Y el tercero de la familia: **los parámetros de una función que se llama por PostgREST van
en `INTEGER`, nunca en `SMALLINT`.** Todo lo que entra por ahí es un número de JSON, o sea
`integer`, y Postgres **no** hace el downcast implícito al resolver una función:
`bot_digest_destinatarios(7, 1)` contra una firma `(SMALLINT, SMALLINT)` da `42883 function
does not exist`. El tipo de la **columna** y el del **parámetro** son decisiones separadas —
la columna puede seguir en `SMALLINT` y el cast va adentro, en el `INSERT`—. Pasó en la 261,
corregida en la 263: ni `tsc`, ni los tests (que mockean la RPC), ni `deno task check` lo ven,
y el digest se habría quedado mudo sin que fallara nada.

Y el cuarto: **nada de columnas computadas ni de `*` sobre una tabla que `authenticated` lee
columna por columna** (hoy `pedido_items`, `productos`, `perfiles` y `politicas_comerciales`). A una columna computada —una función
`f(tabla)` que se pide en el `select`— PostgREST le pasa la fila entera, y la fila pide SELECT
sobre **todas** las columnas: la consulta entera da `42501` para todos los roles, aunque la
función tenga `EXECUTE`. Así cayó la lista de Pedidos con `regalo_mueve_stock_foto(pedido_items)`
(#1416). Un dato derivado de esas tablas va por RPC o por columna real, como
`pedido_items.regalo_mueve_stock_foto` (#1417). Lo vigilan `scripts/check-funciones-fila.mjs`,
que falla ante toda función de un argumento del tipo fila de esas tablas, y `check-embeds.mjs`,
que en `integridad.yml` vuelve a correr cada select de `src/` con un token de `authenticated`
(firmado con el JWT secret): ahí un `42501` es rojo. El job de los PRs no tiene ese secret, así
que un select nuevo se prueba antes del merge corriendo integridad sobre la rama
(`gh workflow run integridad.yml --ref <rama>`), o en SQL como `authenticated` (el `A7` de
`scripts/test-modo-foto-regalo-1417.sql` es el molde).

**6. Antes de una migración de datos, fijate qué más depende de esa columna.** Dos cosas
que ya mordieron en la misma migración:
- `trigger_actualizar_saldo_pedido` es `AFTER UPDATE **OF total, monto_pagado**`. Esa
  lista de columnas hace que mover `cliente_id` **no** lo dispare: la reatribución se
  veía hecha y los saldos quedaban sin actualizar. Si tocás una columna, chequeá
  `pg_get_triggerdef` — un `UPDATE OF` no cubre lo que no nombra.
- Las FKs del aislamiento por sucursal son **compuestas** (`pedidos_cliente_id_fkey` es
  `(cliente_id, sucursal_id) → clientes(id, sucursal_id)`). Al recrear una, preservá las
  dos columnas: dejarla simple rompe el aislamiento y no falla nada visible.

**7. Nunca `npm audit fix --force`.** Degrada `exceljs` a 3.4.0 y rompe todos los exports
a Excel. El gate de CI es `--audit-level=high --omit=dev`; los `moderate` conviven a
propósito. Para arreglar un high: `npm audit fix --package-lock-only`.

**8. Un mínimo de pedido no puede ser un CHECK sobre `pedidos.total`.** Parece el lugar
obvio para la compra mínima (mig 204/205), y rompe la cancelación: `cancelar_pedido` pone
`total = 0` (mig 175) y el invariante `VENTA-I` de `auditoria_integridad()` **exige** que un
pedido cancelado tenga total 0 (mig 105). Las dos reglas se contradicen y ningún código lo
dice. Por eso se valida **al crear** —dentro de `crear_pedido_completo` y de
`crear_pedido_completo_bot`— y nunca como constraint ni como trigger sobre el `UPDATE` del
total. Corolario: la política rige el alta, no retroactivamente. Cuando el mínimo sube, los
pedidos viejos por debajo eran legales cuando se crearon y tienen que seguir siéndolo.

## Subagentes: calidad igual, costo mínimo

Al lanzar un subagente (Agent o un `agent()` dentro de un Workflow), el modelo y el esfuerzo se
eligen **por tarea**. Nunca todo en Opus por defecto. No se sacrifica calidad, pero no se paga
Opus por lo que Sonnet hace igual de bien.

- **Sonnet** es el default. Sirve para explorar y relevar, para lotes mecánicos y para escribir o
  revisar tests de caracterización. También para correcciones dirigidas (cuando los hallazgos ya
  dicen qué arreglar), para las lentes de revisión que chequean contra una lista (tests
  debilitados, compuertas, lint, contraste, z-index, archivos fuera de la lista) y para correr
  comandos y reportar.
- **Opus** queda para implementar un paquete estructural o lógica sutil (permisos, dinero,
  estado, varios archivos acoplados), para la lente adversarial de comportamiento y para
  diagnosticar lo que no se entiende o un panel que no converge.
- **Esfuerzo:** `low`/`medium` para lo mecánico, `high` para implementar y revisar, y más sólo si
  el caso lo justifica.
- Si una tarea en Sonnet sale floja, se repite **esa** tarea con Opus; no se sube el modelo de
  todo el flujo.

## Los pendientes van a issues

No crear `PENDIENTES.md` ni "estado del proyecto.md", y no anotar pendientes en memoria
ni en `docs/`. Ninguno de esos lugares tiene un "cerrar", así que nada se da de baja nunca
y terminan contradiciéndose. Un pendiente sin issue es un pendiente perdido.
