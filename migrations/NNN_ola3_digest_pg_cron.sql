-- =========================================================================
-- NNN · OLA 3 · EL RESUMEN DE TELEGRAM SALE DESDE LA BASE, A LA HORA EXACTA (#1454, D5)
--
-- Se aplica en LF. Ensayo: scripts/test-ola3-digest-pg-cron.sql (sin esta migración falla en A0; con ella,
-- ENSAYO OK). Controles negativos del gate: scripts/ci/gates-muerden.sh («Resumen del bot: …»).
--
-- Decisión del dueño (03/12, D5): el resumen de las 7 lo dispara la base con pg_cron + pg_net y
-- `.github/workflows/telegram-digest.yml` queda de respaldo. Reabre a propósito la decisión de #661 (no
-- instalar pg_cron): el cron de GitHub corre unas cuatro veces por día y el resumen de las 7 llegaba al
-- mediodía. El respaldo no manda dos veces: `bot_digest_reservar` toma la marca en bot_digests_enviados
-- ANTES de mandar y sólo la vuelve a tomar si quedó en 'error', así que la corrida de GitHub que llega
-- después encuentra 'ok' / 'skipped' / 'enviando' y no manda nada. Los avisos de vencimientos y de
-- atrasados tienen su propia marca por día.
--
-- 1 · Las extensiones: pg_cron en pg_catalog (su schema `cron`) y pg_net en extensions (su schema `net`),
--     como las habilita el panel de Supabase. Sin `IF EXISTS` que las vuelva opcionales (el corolario de
--     #661): si no se pueden crear, la migración falla.
--     Después de crearlas se anota (NOTICE) qué privilegios de `net` tienen anon y authenticated: el event
--     trigger de Supabase `issue_pg_net_access` les da USAGE en `net` (y la extensión, EXECUTE de
--     http_post y SELECT de sus tablas). No se revocan acá: `net` no está expuesto en la API (PostgREST
--     contesta PGRST106 «Only the following schemas are exposed: public, graphql_public», medido el 03/12),
--     así que con la anon key o una sesión no se llega; sólo quien tiene SQL directo.
-- 2 · telegram_digest_disparos: una fila por disparo (el id de pg_net) y lo que contestó la edge function
--     (código HTTP, timeout, error de pg_net). Sólo de server: RLS sin policies y sin grants.
-- 3 · telegram_digest_disparar(): lee de Vault la URL (`telegram_digest_url`) y la clave
--     (`telegram_digest_key`, la misma TELEGRAM_DIGEST_KEY de la edge function y de GitHub) y hace el POST
--     con el header X-Digest-Key. Ni la clave ni la URL están en el repo: las carga el dueño en Vault (los
--     pasos, abajo). Sin alguna de las dos, o con una URL que no es exactamente
--     https://<ref>.supabase.co/functions/v1/telegram-digest (para que la clave no viaje a otro lado por un
--     error de tipeo), da excepción y la corrida de pg_cron queda 'failed' en cron.job_run_details. Antes de
--     disparar levanta las respuestas de los disparos anteriores de net._http_response (pg_net las borra a
--     las 6 horas) a su fila y las borra de ahí: el cuerpo de la respuesta nombra a los destinatarios.
--     También borra lo de más de 30 días (sus filas y el historial del job en cron.job_run_details).
--     INVOKER, sin EXECUTE para nadie (la corre pg_cron como postgres), search_path = public, pg_temp.
--     El timeout del POST es de 150 s: el límite de una edge function en el plan Free (en los pagos es
--     400 s), muy por encima de lo que tarda hoy (2,5 a 9,5 s en function_edge_logs del 30/11 y el 02/12;
--     el paso del workflow, de 7 a 13 s). Si pg_net corta, la función sigue hasta terminar o hasta que la
--     plataforma la mate, como con el curl de GitHub: no deja marcas 'enviando' nuevas. Una marca
--     'enviando' de una corrida que murió en el medio la retoma la corrida siguiente (punto 7).
-- 4 · El job `telegram-digest` de pg_cron: CADA HORA en punto ('0 * * * *', UTC). El horario lo elige cada
--     uno en el panel (`bot_digest_config.hora_local`, 7 por defecto) y la edge function pregunta en cada
--     corrida a quién le toca; los atrasados de los preventistas salen los lunes a las 8. Argentina es
--     UTC−3 todo el año (sin horario de verano): cada hora en punto UTC es una hora en punto argentina, y
--     las 7:00 son las 10:00 UTC. Una corrida sin pendientes no manda nada.
-- 5 · auditoria_digest_cron(): lo que mira el gate (scripts/check-bot.mjs, paso «Resumen diario del bot»
--     de integridad.yml, 11:00 UTC): el job existe y está activo, la clave y la URL están en Vault, ninguna
--     corrida falló DESPUÉS del último 2xx (así el gate se apaga apenas el disparo anda), ninguna respuesta
--     fue distinta de 2xx (un 500, un 403 por clave distinta, un timeout) y ninguna quedó sin respuesta,
--     todo en las últimas 24 horas. Sólo service_role, como auditoria_bot.
-- 6 · auditoria_bot(): la gracia del resumen faltante pasa de 2 horas a 70 minutos, pero SÓLO mientras el
--     disparo de pg_cron anda (algún 2xx en las últimas 26 horas). 70 y no menos: si la corrida de la hora
--     en punto falla, entra la siguiente antes de que el gate se ponga rojo. Entre la migración y la carga
--     de Vault, o si pg_cron se cae, siguen las 2 horas que necesita el respaldo de GitHub (y el gate ya
--     está rojo por el disparo). Devuelve además `gracia_minutos` (70 o 120). Nada más cambia.
-- 7 · #1759 (decisión del dueño, 03/12): una marca 'enviando' de hace más de 10 minutos se retoma y el
--     resumen se reintenta, como uno en 'error'. Es una corrida que murió entre la reserva y el registro
--     (la edge function no pasa de 150 s); antes quedaba colgada para siempre y ese resumen no salía. El
--     riesgo, raro y aceptado: si lo que murió fue sólo el registro, el resumen llega dos veces.
--     bot_digest_reservar la vuelve a tomar y bot_digest_pendientes la vuelve a ofrecer; nada más cambia.
--
-- Si pg_net o la edge function fallan: la corrida (cron.job_run_details) o la respuesta
-- (telegram_digest_disparos / net._http_response) quedan anotadas, el gate de las 8:00 se pone rojo (por
-- el disparo y, si el resumen no llegó, por el faltante) y el respaldo de GitHub lo manda en su próxima
-- corrida. Para mirar a mano:
--   SELECT * FROM cron.job_run_details WHERE jobid = (SELECT jobid FROM cron.job WHERE jobname = 'telegram-digest')
--    ORDER BY start_time DESC LIMIT 10;
--   SELECT request_id, disparado_at, status_code, timed_out, error_msg FROM public.telegram_digest_disparos
--    ORDER BY disparado_at DESC LIMIT 10;
--
-- ORDEN: (1) aplicar esta migración; (2) cargar Vault ANTES de la próxima hora en punto (si no, esa
-- corrida falla y queda anotada hasta el primer 2xx); (3) probar; (4) recién ahí mergear el PR. Si el PR
-- se mergea antes de aplicar, check-bot.mjs avisa que falta auditoria_digest_cron() y sigue.
--
-- PASOS DEL DUEÑO (una vez, después de aplicar):
--   a · La CLAVE, por la pantalla del panel, nunca por SQL (un SQL con la clave queda en el historial del
--       editor y en los logs): Integrations > Vault > Add secret, nombre `telegram_digest_key`, valor el
--       mismo que TELEGRAM_DIGEST_KEY en Edge Functions > telegram-digest > Secrets y en GitHub.
--   b · La URL (no es secreta), en el SQL editor como postgres:
--         SELECT vault.create_secret('https://<ref>.supabase.co/functions/v1/telegram-digest',
--                                    'telegram_digest_url', 'URL de la edge function del resumen (#1454)');
--   c · La prueba:
--         SELECT public.telegram_digest_disparar();   -- devuelve el id del pedido
--         -- a los pocos segundos, status_code 200:
--         SELECT id, status_code, timed_out, error_msg FROM net._http_response ORDER BY id DESC LIMIT 1;
-- Para cambiar la clave: en la misma pantalla de Vault (editar `telegram_digest_key`), y el mismo valor en
-- la edge function y en GitHub.
--
-- PREMISAS: pg_cron y pg_net disponibles y, si ya estuvieran, en pg_catalog y extensions; supabase_vault
-- instalado; ningún job `telegram-digest`; que lo nuevo no exista; auditoria_bot() con el cuerpo de prod del
-- 03/12 (md5 de prosrc 73f7fbf129626a1d25078fb69344ec28, el de la 444); bot_digest_reservar y
-- bot_digest_pendientes con los suyos de prod del 03/12 (4e098de6cf88db8ed2768666f8c44c24 y
-- bb3ff9bee7c93cec2ccf4bd7b327e797, los de la 444).
--
-- LOCKS: ninguno sobre tablas con tráfico (una tabla nueva y funciones).
--
-- Revertir: SELECT cron.unschedule('telegram-digest'); DROP FUNCTION telegram_digest_disparar(),
-- auditoria_digest_cron(); auditoria_bot() con el cuerpo de la premisa (antes del DROP TABLE, que lo usa);
-- DROP TABLE telegram_digest_disparos; bot_digest_reservar y bot_digest_pendientes con los cuerpos de sus
-- premisas; los secretos, desde la pantalla de Vault. Las extensiones se pueden
-- dejar (sin el job no hacen nada). El respaldo de GitHub sigue mandando solo.
-- =========================================================================

BEGIN;

DO $lf$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
END
$lf$;

DO $premisas$
DECLARE
  v text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_cron') THEN
    RAISE EXCEPTION 'mig NNN · pg_cron no está disponible en este Postgres';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_available_extensions WHERE name = 'pg_net') THEN
    RAISE EXCEPTION 'mig NNN · pg_net no está disponible en este Postgres';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron' AND extnamespace <> 'pg_catalog'::regnamespace) THEN
    RAISE EXCEPTION 'mig NNN · pg_cron ya está, pero no en pg_catalog: revisar antes de seguir';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net' AND extnamespace <> 'extensions'::regnamespace) THEN
    RAISE EXCEPTION 'mig NNN · pg_net ya está, pero no en extensions: revisar antes de seguir';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'supabase_vault') THEN
    RAISE EXCEPTION 'mig NNN · falta supabase_vault: la clave del resumen va en Vault';
  END IF;
  IF to_regclass('cron.job') IS NOT NULL THEN
    EXECUTE 'SELECT count(*)::text FROM cron.job WHERE jobname = ''telegram-digest''' INTO v;
    IF v <> '0' THEN
      RAISE EXCEPTION 'mig NNN · ya hay un job telegram-digest en pg_cron';
    END IF;
  END IF;
  IF to_regprocedure('public.telegram_digest_disparar()') IS NOT NULL
     OR to_regprocedure('public.auditoria_digest_cron()') IS NOT NULL
     OR to_regclass('public.telegram_digest_disparos') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · lo nuevo ya existe: rehacer sobre lo vigente';
  END IF;
  IF to_regprocedure('public.auditoria_bot()') IS NULL THEN
    RAISE EXCEPTION 'mig NNN · public.auditoria_bot() no existe: rehacer sobre lo vigente';
  END IF;
  SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = 'public.auditoria_bot()'::regprocedure;
  IF v IS DISTINCT FROM '73f7fbf129626a1d25078fb69344ec28' THEN
    RAISE EXCEPTION 'mig NNN · public.auditoria_bot() cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', v;
  END IF;
  IF to_regprocedure('public.bot_digest_reservar(uuid,bigint,date,bigint)') IS NULL
     OR to_regprocedure('public.bot_digest_pendientes(date,integer,integer)') IS NULL THEN
    RAISE EXCEPTION 'mig NNN · falta bot_digest_reservar o bot_digest_pendientes: rehacer sobre lo vigente';
  END IF;
  SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = 'public.bot_digest_reservar(uuid,bigint,date,bigint)'::regprocedure;
  IF v IS DISTINCT FROM '4e098de6cf88db8ed2768666f8c44c24' THEN
    RAISE EXCEPTION 'mig NNN · public.bot_digest_reservar cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', v;
  END IF;
  SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = 'public.bot_digest_pendientes(date,integer,integer)'::regprocedure;
  IF v IS DISTINCT FROM 'bb3ff9bee7c93cec2ccf4bd7b327e797' THEN
    RAISE EXCEPTION 'mig NNN · public.bot_digest_pendientes cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', v;
  END IF;
END
$premisas$;

-- 1 · Extensiones ----------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;

-- Qué le quedó a anon y authenticated sobre `net` (sólo se anota; ver el punto 1 de la cabecera).
DO $net$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT rol,
                  has_schema_privilege(rol, 'net', 'USAGE') AS usage_net,
                  has_function_privilege(rol, 'net.http_post(text,jsonb,jsonb,jsonb,integer)', 'EXECUTE') AS http_post,
                  has_table_privilege(rol, 'net.http_request_queue', 'SELECT') AS lee_cola,
                  has_table_privilege(rol, 'net._http_response', 'SELECT') AS lee_respuestas
             FROM unnest(ARRAY['anon', 'authenticated']) AS rol LOOP
    RAISE NOTICE 'net · %: USAGE %, EXECUTE http_post %, SELECT cola %, SELECT respuestas % (net no está expuesto en la API)',
      r.rol, r.usage_net, r.http_post, r.lee_cola, r.lee_respuestas;
  END LOOP;
END
$net$;

-- 2 · El rastro de cada disparo --------------------------------------------
CREATE TABLE public.telegram_digest_disparos (
  request_id    bigint PRIMARY KEY,
  disparado_at  timestamptz NOT NULL DEFAULT now(),
  respondido_at timestamptz,
  status_code   integer,
  timed_out     boolean,
  error_msg     text
);
COMMENT ON TABLE public.telegram_digest_disparos IS
  'Cada POST de pg_cron a la edge function telegram-digest (#1454): el id de pg_net y lo que contestó. '
  'Sólo de server. La llena telegram_digest_disparar() y la lee auditoria_digest_cron().';
ALTER TABLE public.telegram_digest_disparos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.telegram_digest_disparos FROM PUBLIC, anon, authenticated, service_role;

-- 3 · El disparo -----------------------------------------------------------
CREATE FUNCTION public.telegram_digest_disparar()
RETURNS bigint
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_url text;
  v_key text;
  v_id  bigint;
BEGIN
  -- Lo que contestaron los disparos anteriores: a su fila, y fuera de net._http_response (el cuerpo
  -- trae los ids de los destinatarios y pg_net lo guardaría 6 horas).
  UPDATE public.telegram_digest_disparos d
     SET respondido_at = r.created,
         status_code   = r.status_code,
         timed_out     = r.timed_out,
         error_msg     = left(r.error_msg, 300)
    FROM net._http_response r
   WHERE r.id = d.request_id
     AND d.respondido_at IS NULL;
  DELETE FROM net._http_response r
   USING public.telegram_digest_disparos d
   WHERE r.id = d.request_id
     AND d.respondido_at IS NOT NULL;
  DELETE FROM public.telegram_digest_disparos WHERE disparado_at < now() - interval '30 days';
  -- pg_cron no borra su historial: el de este job, 30 días.
  DELETE FROM cron.job_run_details x
   USING cron.job j
   WHERE j.jobname = 'telegram-digest' AND x.jobid = j.jobid
     AND x.start_time < now() - interval '30 days';

  -- Sin espacios, tabs ni saltos de línea en los bordes (lo que queda de un pegado en el panel).
  SELECT btrim(s.decrypted_secret, E' \t\r\n') INTO v_url FROM vault.decrypted_secrets s WHERE s.name = 'telegram_digest_url';
  SELECT btrim(s.decrypted_secret, E' \t\r\n') INTO v_key FROM vault.decrypted_secrets s WHERE s.name = 'telegram_digest_key';
  IF NULLIF(v_url, '') IS NULL THEN
    RAISE EXCEPTION 'telegram_digest_disparar: falta el secreto telegram_digest_url en Vault (pasos en la migración del #1454)';
  END IF;
  IF NULLIF(v_key, '') IS NULL THEN
    RAISE EXCEPTION 'telegram_digest_disparar: falta el secreto telegram_digest_key en Vault (pasos en la migración del #1454)';
  END IF;
  -- Exactamente la edge function de un proyecto de Supabase (el ref son 20 minúsculas y dígitos): la clave
  -- no sale para otro lado.
  IF v_url !~ '^https://[a-z0-9]{20}\.supabase\.co/functions/v1/telegram-digest$' THEN
    RAISE EXCEPTION 'telegram_digest_disparar: telegram_digest_url no es https://<ref>.supabase.co/functions/v1/telegram-digest';
  END IF;

  v_id := net.http_post(
    url                  := v_url,
    body                 := jsonb_build_object('source', 'pg_cron'),
    headers              := jsonb_build_object('Content-Type', 'application/json', 'X-Digest-Key', v_key),
    -- La edge function manda los resúmenes antes de contestar. Hoy tarda de 2,5 a 9,5 s; 150 s es su
    -- límite en el plan Free (400 s en los pagos).
    timeout_milliseconds := 150000
  );
  INSERT INTO public.telegram_digest_disparos (request_id) VALUES (v_id);
  RETURN v_id;
END;
$fn$;
COMMENT ON FUNCTION public.telegram_digest_disparar() IS
  'POST a la edge function telegram-digest con la clave de Vault (#1454). La corre el job telegram-digest '
  'de pg_cron cada hora; sin EXECUTE para nadie más.';
REVOKE ALL ON FUNCTION public.telegram_digest_disparar() FROM PUBLIC, anon, authenticated, service_role;

-- 4 · El job ---------------------------------------------------------------
SELECT cron.schedule('telegram-digest', '0 * * * *', 'SELECT public.telegram_digest_disparar()');

-- 5 · Lo que mira el gate --------------------------------------------------
CREATE FUNCTION public.auditoria_digest_cron()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_job       record;
  v_ultimo_ok timestamptz;
BEGIN
  SELECT j.jobid, j.schedule, j.command, j.active INTO v_job
    FROM cron.job j WHERE j.jobname = 'telegram-digest';
  SELECT max(d.disparado_at) INTO v_ultimo_ok
    FROM telegram_digest_disparos d
    LEFT JOIN net._http_response r ON r.id = d.request_id
   WHERE COALESCE(d.status_code, r.status_code) BETWEEN 200 AND 299;

  RETURN jsonb_build_object(
    'generado_at', now(),
    'job', jsonb_build_object(
      'existe',   v_job.jobid IS NOT NULL,
      'activo',   COALESCE(v_job.active, false),
      'schedule', v_job.schedule,
      'command',  v_job.command),
    -- Sólo si están, nunca el valor.
    'secretos_cargados', (SELECT count(DISTINCT s.name) = 2 FROM vault.secrets s
                           WHERE s.name IN ('telegram_digest_url', 'telegram_digest_key')),
    'corridas_fallidas', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('inicio', x.start_time, 'mensaje', left(x.return_message, 300))
                       ORDER BY x.start_time)
        FROM cron.job_run_details x
       WHERE x.jobid = v_job.jobid AND x.status = 'failed'
         AND x.start_time > now() - interval '24 hours'
         -- Sólo las de después del último 2xx: cuando el disparo vuelve a andar, el gate se apaga.
         AND x.start_time > COALESCE(v_ultimo_ok, '-infinity'::timestamptz)), '[]'::jsonb),
    'respuestas_malas', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'disparado_at', d.disparado_at,
               'status_code',  COALESCE(d.status_code, r.status_code),
               'timed_out',    COALESCE(d.timed_out, r.timed_out),
               'error',        left(COALESCE(d.error_msg, r.error_msg), 300))
             ORDER BY d.disparado_at)
        FROM telegram_digest_disparos d
        LEFT JOIN net._http_response r ON r.id = d.request_id
       WHERE d.disparado_at > now() - interval '24 hours'
         AND (d.respondido_at IS NOT NULL OR r.id IS NOT NULL)
         AND (COALESCE(d.status_code, r.status_code) IS NULL
              OR COALESCE(d.status_code, r.status_code) NOT BETWEEN 200 AND 299
              OR COALESCE(d.timed_out, r.timed_out, false)
              OR COALESCE(d.error_msg, r.error_msg) IS NOT NULL)), '[]'::jsonb),
    -- Sin respuesta después de 15 minutos (el timeout es de 150 s) y antes de que pg_net la hubiera
    -- borrado (6 horas): pg_net no la mandó o se perdió.
    'sin_respuesta', (
      SELECT count(*)
        FROM telegram_digest_disparos d
       WHERE d.respondido_at IS NULL
         AND d.disparado_at < now() - interval '15 minutes'
         AND d.disparado_at > now() - interval '5 hours'
         AND NOT EXISTS (SELECT 1 FROM net._http_response r WHERE r.id = d.request_id)),
    'ultimo_ok', v_ultimo_ok
  );
END;
$fn$;
COMMENT ON FUNCTION public.auditoria_digest_cron() IS
  'El disparo del resumen desde pg_cron (#1454): job, Vault, corridas y respuestas. Lo lee scripts/check-bot.mjs.';
REVOKE ALL ON FUNCTION public.auditoria_digest_cron() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auditoria_digest_cron() TO service_role;

-- 6 · El gate del resumen faltante: 70 minutos de gracia con pg_cron andando ---
CREATE OR REPLACE FUNCTION public.auditoria_bot()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH gracia AS (
    -- #1454: con el disparo de pg_cron andando (un 2xx en las últimas 26 horas), 70 minutos de gracia
    -- (entra un reintento de la hora siguiente); si no, las 2 horas que necesita el respaldo de GitHub.
    SELECT CASE WHEN EXISTS (
             SELECT 1 FROM telegram_digest_disparos d
               LEFT JOIN net._http_response r ON r.id = d.request_id
              WHERE d.disparado_at > now() - interval '26 hours'
                AND COALESCE(d.status_code, r.status_code) BETWEEN 200 AND 299)
           THEN 70 ELSE 120 END AS minutos
  ),
  dias AS (
    SELECT public._tablero_hoy() AS d
    UNION ALL
    SELECT public._tablero_hoy() - 1
    UNION ALL
    SELECT public._tablero_hoy() - 2
  ),
  esperados AS (
    SELECT s.perfil_id, s.nombre, s.sucursal_id, s.sucursal_nombre,
           d.d AS dia_envio, (d.d - 1) AS fecha_resumida,
           (d.d + make_interval(hours => s.hora_local)) AT TIME ZONE 'America/Argentina/Buenos_Aires' AS momento
      FROM bot_digest_suscripciones() s
      CROSS JOIN dias d
     WHERE array_length(s.secciones, 1) >= 1
       AND EXTRACT(ISODOW FROM d.d)::SMALLINT = ANY (s.dias_semana)
  ),
  faltantes AS (
    SELECT e.*,
           (SELECT x.status FROM bot_digests_enviados x
             WHERE x.admin_perfil_id = e.perfil_id AND x.fecha = e.fecha_resumida
               AND x.sucursal_id = e.sucursal_id) AS status
      FROM esperados e
     WHERE e.momento <= now() - make_interval(mins => (SELECT minutos FROM gracia))
       AND e.momento >  now() - interval '30 hours'
       AND NOT EXISTS (
         SELECT 1 FROM bot_digests_enviados x
          WHERE x.admin_perfil_id = e.perfil_id
            AND x.fecha = e.fecha_resumida
            AND x.sucursal_id = e.sucursal_id
            AND x.status IN ('ok', 'skipped')
       )
  )
  SELECT jsonb_build_object(
    'generado_at', now(),
    'gracia_minutos', (SELECT minutos FROM gracia),
    'suscripciones', (SELECT count(*) FROM bot_digest_suscripciones()),
    'digest_faltantes', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'perfil_id', f.perfil_id, 'nombre', f.nombre,
               'sucursal_id', f.sucursal_id, 'sucursal', f.sucursal_nombre,
               'fecha_resumida', f.fecha_resumida, 'momento', f.momento,
               'status', f.status
             ) ORDER BY f.momento, f.nombre, f.sucursal_id)
        FROM faltantes f), '[]'::jsonb),
    'sin_sucursal', COALESCE((
      SELECT jsonb_agg(DISTINCT jsonb_build_object('perfil_id', p.id, 'nombre', p.nombre))
        FROM bot_usuarios bu
        JOIN perfiles p ON p.id = bu.perfil_id
        LEFT JOIN bot_digest_config c ON c.perfil_id = bu.perfil_id
       WHERE bu.activo AND p.activo AND p.rol IN ('admin', 'preventista')
         AND COALESCE(c.activo, p.rol = 'admin')
         AND NOT EXISTS (SELECT 1 FROM usuario_sucursales us
                           JOIN sucursales s ON s.id = us.sucursal_id AND s.activa IS TRUE
                          WHERE us.usuario_id = bu.perfil_id)), '[]'::jsonb),
    'apagado', jsonb_build_object(
      'trigger_ok', EXISTS (
        SELECT 1 FROM pg_trigger t
         WHERE t.tgrelid = 'public.bot_usuarios'::regclass
           AND t.tgname = 'trg_bot_usuarios_respeta_apagado'
           AND t.tgenabled <> 'D'
           AND t.tgfoid = 'public.bot_usuarios_respeta_apagado()'::regprocedure),
      'chats_prendidos_con_marca', (
        SELECT count(*) FROM bot_usuarios bu
          JOIN bot_apagados_por_admin a ON a.perfil_id = bu.perfil_id
         WHERE bu.activo)
    )
  );
$function$;


-- 7 · #1759: una marca 'enviando' de hace más de 10 minutos se retoma -----------
CREATE OR REPLACE FUNCTION public.bot_digest_reservar(p_perfil_id uuid, p_sucursal_id bigint, p_fecha date, p_telegram_user_id bigint)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ok boolean;
BEGIN
  INSERT INTO bot_digests_enviados AS d
    (admin_perfil_id, fecha, sucursal_id, telegram_user_id, status, sent_at, error_meta)
  VALUES (p_perfil_id, p_fecha, p_sucursal_id, p_telegram_user_id, 'enviando', now(), NULL)
  ON CONFLICT (admin_perfil_id, fecha, sucursal_id) DO UPDATE
     SET status           = 'enviando',
         sent_at          = now(),
         telegram_user_id = EXCLUDED.telegram_user_id,
         error_meta       = NULL
   -- #1759 (decisión del dueño, 03/12): un 'enviando' de hace más de 10 minutos es una corrida que murió
   -- en el medio (la edge function no pasa de 150 s): se retoma, con el riesgo raro de mandar dos veces.
   WHERE d.status = 'error'
      OR (d.status = 'enviando' AND d.sent_at < now() - interval '10 minutes')
  RETURNING true INTO v_ok;
  RETURN COALESCE(v_ok, false);
END;
$function$;

CREATE OR REPLACE FUNCTION public.bot_digest_pendientes(p_fecha date, p_hora integer, p_dow integer)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH envios AS (
    SELECT p_fecha AS fecha, p_dow::SMALLINT AS dow, false AS atrasado
    UNION ALL
    -- #1387 (decisión del dueño 02/11): el de ayer, un día atrás y no más.
    SELECT p_fecha - 1, EXTRACT(ISODOW FROM p_fecha)::SMALLINT, true
  )
  SELECT COALESCE(
    json_agg(
      json_build_object(
        'telegram_user_id', t.telegram_user_id,
        'perfil_id',        t.perfil_id,
        'rol',              t.rol,
        'sucursal_id',      t.sucursal_id,
        'sucursal_nombre',  t.sucursal_nombre,
        'secciones',        t.secciones,
        'fecha',            e.fecha,
        'atrasado',         e.atrasado
      )
      -- El atrasado primero: la edge function lo manda antes que el de hoy.
      ORDER BY e.fecha, t.telegram_user_id, t.sucursal_id
    ),
    '[]'::json
  )
  FROM bot_digest_suscripciones() t
  CROSS JOIN envios e
  -- Desde su hora en adelante, también el atrasado: sale con el de hoy, no a la
  -- medianoche.
  WHERE t.hora_local <= p_hora::SMALLINT
    AND e.dow = ANY (t.dias_semana)
    -- Sin secciones no hay mensaje que mandar.
    AND array_length(t.secciones, 1) >= 1
    -- Un 'error' vuelve a salir, y un 'enviando' de hace más de 10 minutos (una corrida que murió en
    -- el medio, #1759) también; 'ok', 'skipped' y un 'enviando' reciente, no.
    AND NOT EXISTS (
      SELECT 1 FROM bot_digests_enviados d
       WHERE d.admin_perfil_id = t.perfil_id
         AND d.fecha = e.fecha
         AND d.sucursal_id = t.sucursal_id
         AND d.status <> 'error'
         AND NOT (d.status = 'enviando' AND d.sent_at < now() - interval '10 minutes')
    );
$function$;

COMMIT;
