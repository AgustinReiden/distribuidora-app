-- =========================================================================
-- NNN · OLA 3 · telegram_digest_disparar SIN EL LITERAL DE UNA URL (sobre la 573, #1454)
--
-- Se aplica en LF, sobre la 573. Ensayo: scripts/test-ola3-digest-sin-url-literal.sql (sin esta migración
-- falla en A1; con ella, ENSAYO OK).
--
-- Desde la 573, «Esquema base» (.github/workflows/esquema-base.yml) falla siempre: scripts/ci/escanear-volcado.sh
-- encuentra «2 línea(s) con una URL» en el volcado y no guarda la foto (es pública). Son dos líneas del cuerpo de
-- telegram_digest_disparar(): la regex que valida la URL de Vault y el mensaje de su RAISE, las dos con el
-- literal de un «https» seguido de dos puntos y dos barras. Sin foto nueva, «SQL local» queda rojo en todos los
-- PR cuando vence la vigente. Decisión del dueño (04/12): reescribir esas dos líneas sin el literal, sin darle
-- una excepción al escáner.
--
-- Qué cambia: sólo esas dos líneas.
--   · La regex pone el ':' como clase de caracteres ([:]): acepta y rechaza exactamente lo mismo.
--   · El RAISE arma el mismo mensaje concatenando 'https' || ':' || '//…': mismo texto, mismo SQLSTATE (P0001).
-- Todo lo demás es el cuerpo de la 573 tal cual: INVOKER, search_path = public, pg_temp, el timeout, el
-- levantado de respuestas, la limpieza de 30 días. CREATE OR REPLACE conserva el ACL ({postgres=X/postgres}:
-- sin EXECUTE para nadie más); el REVOKE de abajo lo repite por si acaso y no cambia nada. Ningún otro objeto
-- de la 573 tiene una URL en el volcado (medido el 04/12 sobre prod: cuerpos de funciones y comentarios).
--
-- PREMISAS: telegram_digest_disparar() con el cuerpo de prod del 04/12 (md5 de prosrc
-- 5931abd3f0568b4302736651ce9d2d4a, el de la 573) y su ACL {postgres=X/postgres}.
--
-- LOCKS: ninguno (una función que sólo corre pg_cron).
--
-- Revertir: CREATE OR REPLACE con el cuerpo de la 573 (vuelve a romper la foto del esquema).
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
  IF to_regprocedure('public.telegram_digest_disparar()') IS NULL THEN
    RAISE EXCEPTION 'mig NNN · public.telegram_digest_disparar() no existe: falta la 573';
  END IF;
  SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = 'public.telegram_digest_disparar()'::regprocedure;
  IF v IS DISTINCT FROM '5931abd3f0568b4302736651ce9d2d4a' THEN
    RAISE EXCEPTION 'mig NNN · public.telegram_digest_disparar() cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', v;
  END IF;
  SELECT proacl::text INTO v FROM pg_proc WHERE oid = 'public.telegram_digest_disparar()'::regprocedure;
  IF v IS DISTINCT FROM '{postgres=X/postgres}' THEN
    RAISE EXCEPTION 'mig NNN · el ACL de telegram_digest_disparar() no es el de la 573: %', v;
  END IF;
END
$premisas$;

CREATE OR REPLACE FUNCTION public.telegram_digest_disparar()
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
  -- El ':' va como clase de caracteres ([:]) para que el volcado del esquema no traiga el literal
  -- de una URL (scripts/ci/escanear-volcado.sh, que corre antes de guardar la foto): acepta lo mismo.
  IF v_url !~ '^https[:]//[a-z0-9]{20}\.supabase\.co/functions/v1/telegram-digest$' THEN
    -- El mismo mensaje de antes, armado sin el literal (ver arriba).
    RAISE EXCEPTION '%', 'telegram_digest_disparar: telegram_digest_url no es https' || ':' || '//<ref>.supabase.co/functions/v1/telegram-digest';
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
REVOKE ALL ON FUNCTION public.telegram_digest_disparar() FROM PUBLIC, anon, authenticated, service_role;

-- Lo que queda: sin URL literal en el cuerpo, el mismo ACL y lo demás igual.
DO $despues$
DECLARE
  r record;
BEGIN
  SELECT prosrc, proacl::text AS acl, prosecdef, proconfig INTO r
    FROM pg_proc WHERE oid = 'public.telegram_digest_disparar()'::regprocedure;
  IF r.prosrc ~* ('https?:' || '//') THEN
    RAISE EXCEPTION 'mig NNN · el cuerpo sigue teniendo una URL literal';
  END IF;
  IF r.acl IS DISTINCT FROM '{postgres=X/postgres}' OR r.prosecdef
     OR r.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp'] THEN
    RAISE EXCEPTION 'mig NNN · cambió el ACL, el SECURITY o el search_path: % % %', r.acl, r.prosecdef, r.proconfig;
  END IF;
END
$despues$;

COMMIT;
