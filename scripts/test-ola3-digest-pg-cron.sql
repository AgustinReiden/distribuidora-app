-- Ensayo del #1454 (migración NNN_ola3_digest_pg_cron): el resumen de Telegram sale desde la base.
--   A0 · Están el job, la función que dispara, su tabla y la auditoría.
--   A1 · Permisos: el disparo no lo ejecuta nadie más que postgres (pg_cron); la auditoría, sólo
--        service_role; las dos con search_path = public, pg_temp.
--   A2 · telegram_digest_disparos es sólo de server: RLS, sin policies y sin grants.
--   A3 · El job: cada hora en punto (UTC), activo, de postgres, en esta base.
--   A4 · Sin la URL o sin la clave en Vault el disparo falla (la corrida queda 'failed'). La clave no
--        aparece en la auditoría, ni en telegram_digest_disparos, ni en cron.job.
--   A5 · Una URL que no es https://<ref>.supabase.co/functions/v1/telegram-digest (http, con usuario,
--        con query, con puerto, otro dominio, otra función) se rechaza: la clave no viaja a otro lado.
--        La clave y la URL se usan sin espacios en los bordes.
--   A6 · Con las dos, el POST queda en la cola de pg_net con el X-Digest-Key de Vault, el cuerpo
--        {"source":"pg_cron"} y 150 s de timeout, y el disparo queda anotado. Nada sale: el ensayo
--        termina en excepción y pg_net sólo manda lo confirmado.
--   A7 · auditoria_digest_cron() ve un 500, un timeout, un disparo sin respuesta y una corrida fallida
--        posterior al último 2xx, y no ve un 200, ni una corrida fallida anterior al último 2xx, ni lo de
--        antes de las 24 horas.
--   A8 · El disparo siguiente pasa las respuestas a su fila y las borra de net._http_response (el
--        cuerpo nombra a los destinatarios), y la auditoría las sigue viendo; borra lo de más de 30 días.
--   A9 · El candado: lo que mandó pg_cron no lo vuelve a mandar el respaldo de GitHub que llega
--        después (bot_digest_reservar / bot_digest_pendientes); un 'error' sí se reintenta, y un
--        'enviando' de hace más de 10 minutos también (#1759); uno de hace 5 minutos, no.
--   A10 · auditoria_bot(): con el disparo de pg_cron andando (un 2xx en las últimas 26 horas) la gracia
--        es de 70 minutos; sin eso (nada, sólo un 500, o un 2xx de hace más de 26 horas), de 2 horas (el
--        respaldo de GitHub la necesita). Un resumen de hace entre 70 y 120 minutos que no salió es
--        faltante sólo con la gracia corta.
--
-- Un único DO que termina SIEMPRE en RAISE EXCEPTION: todo lo que escribe (Vault incluido) se deshace.
-- NUNCA contra prod (borra los secretos del resumen dentro de la transacción).
--   'ENSAYO OK …'    → todas las aserciones pasaron.
--   'ENSAYO FALLÓ …' → lista de lo que no se cumplió.

DO $ensayo$
DECLARE
  v_fallas text[] := '{}';
  v_job    record;
  v_q      record;
  v_id     bigint;
  v_jb     jsonb;
  v_n      int;
  v_txt    text;
  v_ok     boolean;
  v_admin  uuid := gen_random_uuid();
  v_tg     bigint := -991454001;
  v_ts     timestamp;
  v_hora   int;
  v_dia    date;
  v_url    constant text := 'https://ensayo1454abcdefghij.supabase.co/functions/v1/telegram-digest';
  v_key    constant text := 'clave-de-ensayo-1454';
  v_malas  text[] := ARRAY[
    'http://ensayo1454abcdefghij.supabase.co/functions/v1/telegram-digest',
    'https://u:p@ensayo1454abcdefghij.supabase.co/functions/v1/telegram-digest',
    'https://ensayo1454abcdefghij.supabase.co/functions/v1/telegram-digest?k=1',
    'https://ensayo1454abcdefghij.supabase.co:8443/functions/v1/telegram-digest',
    'https://ensayo1454abcdefghij.supabase.co.otro.example/functions/v1/telegram-digest',
    'https://ensayo1454abcdefghij.supabase.co/functions/v1/telegram-webhook',
    'https://ENSAYO1454ABCDEFGHIJ.supabase.co/functions/v1/telegram-digest',
    'https://otro.example/x/functions/v1/telegram-digest'];
  v_ts2    timestamp;
BEGIN
  -- ------------------------------------------------------------ A0 ---------
  IF to_regprocedure('public.telegram_digest_disparar()') IS NULL
     OR to_regprocedure('public.auditoria_digest_cron()') IS NULL
     OR to_regclass('public.telegram_digest_disparos') IS NULL
     OR to_regclass('cron.job') IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ: A0 · falta pg_cron, la función, la tabla o la auditoría del #1454';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'telegram-digest') THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ: A0 · falta el job telegram-digest';
  END IF;

  -- ------------------------------------------------------------ A1 ---------
  IF has_function_privilege('anon', 'public.telegram_digest_disparar()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.telegram_digest_disparar()', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.telegram_digest_disparar()', 'EXECUTE') THEN
    v_fallas := v_fallas || 'A1.1 · anon, authenticated o service_role pueden disparar el resumen'::text;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc p, aclexplode(p.proacl) a
              WHERE p.oid = 'public.telegram_digest_disparar()'::regprocedure AND a.grantee = 0) THEN
    v_fallas := v_fallas || 'A1.2 · PUBLIC tiene EXECUTE sobre el disparo'::text;
  END IF;
  IF has_function_privilege('anon', 'public.auditoria_digest_cron()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.auditoria_digest_cron()', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.auditoria_digest_cron()', 'EXECUTE') THEN
    v_fallas := v_fallas || 'A1.3 · la auditoría no es sólo de service_role'::text;
  END IF;
  SELECT count(*) INTO v_n FROM pg_proc
   WHERE oid IN ('public.telegram_digest_disparar()'::regprocedure, 'public.auditoria_digest_cron()'::regprocedure)
     AND 'search_path=public, pg_temp' = ANY (proconfig);
  IF v_n <> 2 THEN
    v_fallas := v_fallas || format('A1.4 · search_path sin public, pg_temp (%s de 2)', v_n);
  END IF;
  IF (SELECT prosecdef FROM pg_proc WHERE oid = 'public.telegram_digest_disparar()'::regprocedure) THEN
    v_fallas := v_fallas || 'A1.5 · el disparo es SECURITY DEFINER: no lo necesita (lo corre postgres)'::text;
  END IF;

  -- ------------------------------------------------------------ A2 ---------
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.telegram_digest_disparos'::regclass)
     OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'telegram_digest_disparos')
     OR has_table_privilege('anon', 'public.telegram_digest_disparos', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated', 'public.telegram_digest_disparos', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('service_role', 'public.telegram_digest_disparos', 'SELECT,INSERT,UPDATE,DELETE') THEN
    v_fallas := v_fallas || 'A2 · telegram_digest_disparos no es sólo de server'::text;
  END IF;

  -- ------------------------------------------------------------ A3 ---------
  SELECT * INTO v_job FROM cron.job WHERE jobname = 'telegram-digest';
  IF v_job.schedule <> '0 * * * *' OR v_job.command <> 'SELECT public.telegram_digest_disparar()'
     OR NOT v_job.active OR v_job.username <> 'postgres' OR v_job.database <> current_database() THEN
    v_fallas := v_fallas || format('A3 · el job no es el esperado (%s · %s · %s · %s · %s)',
                                   v_job.schedule, v_job.command, v_job.active, v_job.username, v_job.database);
  END IF;

  -- ------------------------------------------------------------ A4 ---------
  DELETE FROM vault.secrets WHERE name IN ('telegram_digest_url', 'telegram_digest_key');
  DELETE FROM public.telegram_digest_disparos;
  IF (public.auditoria_digest_cron() ->> 'secretos_cargados')::boolean THEN
    v_fallas := v_fallas || 'A4.0 · sin secretos, la auditoría dice que están cargados'::text;
  END IF;
  BEGIN
    PERFORM public.telegram_digest_disparar();
    v_fallas := v_fallas || 'A4.1 · sin la URL en Vault el disparo no falló'::text;
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%falta el secreto telegram_digest_url%' THEN
      v_fallas := v_fallas || format('A4.1 · otro error sin la URL: %s', SQLERRM);
    END IF;
  END;
  PERFORM vault.create_secret('  ' || v_url || E'\n', 'telegram_digest_url', 'ensayo #1454');
  BEGIN
    PERFORM public.telegram_digest_disparar();
    v_fallas := v_fallas || 'A4.2 · sin la clave en Vault el disparo no falló'::text;
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%falta el secreto telegram_digest_key%' THEN
      v_fallas := v_fallas || format('A4.2 · otro error sin la clave: %s', SQLERRM);
    END IF;
  END;
  PERFORM vault.create_secret(' ' || v_key || E' \n', 'telegram_digest_key', 'ensayo #1454');
  IF NOT (public.auditoria_digest_cron() ->> 'secretos_cargados')::boolean THEN
    v_fallas := v_fallas || 'A4.3 · con los dos secretos, la auditoría no los ve'::text;
  END IF;
  IF public.auditoria_digest_cron()::text LIKE '%' || v_key || '%' THEN
    v_fallas := v_fallas || 'A4.4 · la auditoría muestra la clave'::text;
  END IF;

  -- ------------------------------------------------------------ A5 ---------
  FOR i IN 1 .. array_length(v_malas, 1) LOOP
    PERFORM vault.update_secret((SELECT id FROM vault.secrets WHERE name = 'telegram_digest_url'), v_malas[i]);
    BEGIN
      PERFORM public.telegram_digest_disparar();
      v_fallas := v_fallas || format('A5.%s · aceptó la URL %s', i, v_malas[i]);
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM NOT LIKE '%no es https://<ref>.supabase.co/functions/v1/telegram-digest%' THEN
        v_fallas := v_fallas || format('A5.%s · otro error: %s', i, SQLERRM);
      END IF;
    END;
  END LOOP;
  PERFORM vault.update_secret((SELECT id FROM vault.secrets WHERE name = 'telegram_digest_url'), ' ' || v_url);
  SELECT count(*) INTO v_n FROM public.telegram_digest_disparos;
  IF v_n <> 0 THEN
    v_fallas := v_fallas || format('A5.9 · un disparo rechazado quedó anotado (%s)', v_n);
  END IF;

  -- ------------------------------------------------------------ A6 ---------
  v_id := public.telegram_digest_disparar();
  SELECT * INTO v_q FROM net.http_request_queue WHERE id = v_id;
  IF v_q.id IS NULL THEN
    v_fallas := v_fallas || 'A6.1 · el POST no quedó en la cola de pg_net'::text;
  ELSE
    IF v_q.method <> 'POST' OR v_q.url <> v_url THEN
      v_fallas := v_fallas || format('A6.2 · método o URL: %s %s', v_q.method, v_q.url);
    END IF;
    IF v_q.headers ->> 'X-Digest-Key' IS DISTINCT FROM v_key
       OR v_q.headers ->> 'Content-Type' IS DISTINCT FROM 'application/json' THEN
      v_fallas := v_fallas || 'A6.3 · los headers no llevan la clave de Vault o el Content-Type'::text;
    END IF;
    IF convert_from(v_q.body, 'UTF8')::jsonb IS DISTINCT FROM '{"source":"pg_cron"}'::jsonb THEN
      v_fallas := v_fallas || format('A6.4 · el cuerpo es %s', convert_from(v_q.body, 'UTF8'));
    END IF;
    IF v_q.timeout_milliseconds <> 150000 THEN
      v_fallas := v_fallas || format('A6.5 · timeout de %s ms', v_q.timeout_milliseconds);
    END IF;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.telegram_digest_disparos WHERE request_id = v_id AND respondido_at IS NULL) THEN
    v_fallas := v_fallas || 'A6.6 · el disparo no quedó anotado'::text;
  END IF;
  IF EXISTS (SELECT 1 FROM public.telegram_digest_disparos t WHERE t::text LIKE '%' || v_key || '%')
     OR EXISTS (SELECT 1 FROM cron.job j WHERE j::text LIKE '%' || v_key || '%') THEN
    v_fallas := v_fallas || 'A6.7 · la clave quedó en telegram_digest_disparos o en cron.job'::text;
  END IF;
  DELETE FROM net.http_request_queue WHERE id = v_id;
  DELETE FROM public.telegram_digest_disparos WHERE request_id = v_id;

  -- ------------------------------------------------------------ A7 ---------
  INSERT INTO public.telegram_digest_disparos (request_id, disparado_at) VALUES
    (-1001, now() - interval '1 hour'),     -- 500
    (-1002, now() - interval '2 hours'),    -- timeout
    (-1003, now() - interval '3 hours'),    -- 200
    (-1004, now() - interval '1 hour'),     -- sin respuesta
    (-1005, now() - interval '5 minutes'),  -- todavía puede llegar
    (-1007, now() - interval '31 days');    -- viejo
  INSERT INTO public.telegram_digest_disparos (request_id, disparado_at, respondido_at, status_code) VALUES
    (-1006, now() - interval '25 hours', now() - interval '25 hours', 500);  -- fuera de las 24 horas
  INSERT INTO net._http_response (id, status_code, content, timed_out, error_msg) VALUES
    (-1001, 500, '{"ok":false}', false, NULL),
    (-1002, NULL, NULL, true, 'Timeout of 150000 ms reached'),
    (-1003, 200, '{"ok":true}', false, NULL);
  INSERT INTO cron.job_run_details (jobid, runid, job_pid, database, username, command, status, return_message, start_time, end_time)
  VALUES (v_job.jobid, -1454001, 0, current_database(), 'postgres', v_job.command, 'failed',
          'ERROR: zz ensayo 1454 reciente', now() - interval '2 hours', now() - interval '2 hours'),
         (v_job.jobid, -1454004, 0, current_database(), 'postgres', v_job.command, 'failed',
          'ERROR: zz ensayo 1454 antes del 200', now() - interval '4 hours', now() - interval '4 hours'),
         (v_job.jobid, -1454002, 0, current_database(), 'postgres', v_job.command, 'failed',
          'ERROR: zz ensayo 1454 viejo', now() - interval '25 hours', now() - interval '25 hours'),
         (v_job.jobid, -1454003, 0, current_database(), 'postgres', v_job.command, 'failed',
          'ERROR: zz ensayo 1454 de hace un mes', now() - interval '31 days', now() - interval '31 days');

  v_jb := public.auditoria_digest_cron();
  IF NOT (v_jb -> 'job' ->> 'existe')::boolean OR NOT (v_jb -> 'job' ->> 'activo')::boolean THEN
    v_fallas := v_fallas || 'A7.1 · la auditoría no ve el job'::text;
  END IF;
  SELECT string_agg(COALESCE(e ->> 'status_code', 'null') || '/' || (e ->> 'timed_out'), ',' ORDER BY e ->> 'disparado_at')
    INTO v_txt FROM jsonb_array_elements(v_jb -> 'respuestas_malas') e;
  IF v_txt IS DISTINCT FROM 'null/true,500/false' THEN
    v_fallas := v_fallas || format('A7.2 · respuestas malas: %s (se esperaba el timeout y el 500)', v_txt);
  END IF;
  IF (v_jb ->> 'sin_respuesta')::int <> 1 THEN
    v_fallas := v_fallas || format('A7.3 · sin respuesta: %s (se esperaba 1)', v_jb ->> 'sin_respuesta');
  END IF;
  SELECT count(*) INTO v_n FROM jsonb_array_elements(v_jb -> 'corridas_fallidas') e
   WHERE e ->> 'mensaje' LIKE '%zz ensayo 1454%';
  IF v_n <> 1 OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_jb -> 'corridas_fallidas') e
                              WHERE e ->> 'mensaje' LIKE '%zz ensayo 1454 reciente%') THEN
    v_fallas := v_fallas || format('A7.4 · corridas fallidas de las últimas 24 h: %s (se esperaba la reciente)', v_n);
  END IF;
  IF (v_jb ->> 'ultimo_ok')::timestamptz IS DISTINCT FROM
     (SELECT disparado_at FROM public.telegram_digest_disparos WHERE request_id = -1003) THEN
    v_fallas := v_fallas || 'A7.5 · el último 200 no es el del ensayo'::text;
  END IF;

  -- ------------------------------------------------------------ A8 ---------
  v_id := public.telegram_digest_disparar();
  SELECT count(*) INTO v_n FROM net._http_response WHERE id IN (-1001, -1002, -1003);
  IF v_n <> 0 THEN
    v_fallas := v_fallas || format('A8.1 · quedaron %s respuestas en net._http_response', v_n);
  END IF;
  SELECT string_agg(request_id || ':' || COALESCE(status_code::text, 'null') || '/' || COALESCE(timed_out::text, 'null'),
                    ',' ORDER BY request_id)
    INTO v_txt FROM public.telegram_digest_disparos WHERE request_id IN (-1001, -1002, -1003) AND respondido_at IS NOT NULL;
  IF v_txt IS DISTINCT FROM '-1003:200/false,-1002:null/true,-1001:500/false' THEN
    v_fallas := v_fallas || format('A8.2 · lo que pasó a las filas: %s', v_txt);
  END IF;
  v_jb := public.auditoria_digest_cron();
  IF jsonb_array_length(v_jb -> 'respuestas_malas') <> 2 THEN
    v_fallas := v_fallas || format('A8.3 · después de levantarlas, respuestas malas: %s', v_jb -> 'respuestas_malas');
  END IF;
  IF EXISTS (SELECT 1 FROM public.telegram_digest_disparos WHERE request_id = -1007)
     OR NOT EXISTS (SELECT 1 FROM public.telegram_digest_disparos WHERE request_id = -1006) THEN
    v_fallas := v_fallas || 'A8.4 · la limpieza de 30 días borró de más o de menos'::text;
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job_run_details WHERE runid = -1454003)
     OR NOT EXISTS (SELECT 1 FROM cron.job_run_details WHERE runid = -1454002) THEN
    v_fallas := v_fallas || 'A8.5 · la limpieza del historial del job borró de más o de menos'::text;
  END IF;
  DELETE FROM net.http_request_queue WHERE id = v_id;

  -- ------------------------------------------------------------ A9 ---------
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES (v_admin, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          'ensayo-1454@ensayo.invalid',
          jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email'), 'rol', 'admin', 'sucursal_id', 1),
          '{"nombre":"Ensayo 1454"}', now(), now());
  INSERT INTO bot_usuarios (telegram_user_id, perfil_id, rol, sucursal_id, activo)
  VALUES (v_tg, v_admin, 'admin', 1, true);
  DELETE FROM usuario_sucursales WHERE usuario_id = v_admin AND sucursal_id <> 1;

  -- pg_cron reserva y manda; el respaldo de GitHub llega después.
  IF NOT public.bot_digest_reservar(v_admin, 1, public._tablero_hoy() - 1, v_tg) THEN
    v_fallas := v_fallas || 'A9.1 · la primera corrida no tomó la marca'::text;
  END IF;
  IF public.bot_digest_reservar(v_admin, 1, public._tablero_hoy() - 1, v_tg) THEN
    v_fallas := v_fallas || 'A9.2 · con la marca en enviando, el respaldo la volvió a tomar'::text;
  END IF;
  PERFORM public.bot_digest_registrar(v_admin, 1, public._tablero_hoy() - 1, 'ok');
  IF public.bot_digest_reservar(v_admin, 1, public._tablero_hoy() - 1, v_tg) THEN
    v_fallas := v_fallas || 'A9.3 · con ok, el respaldo la volvió a tomar'::text;
  END IF;
  SELECT count(*) INTO v_n
    FROM json_array_elements(public.bot_digest_pendientes(public._tablero_hoy() - 1, 23,
                                                         EXTRACT(ISODOW FROM public._tablero_hoy())::int)) e
   WHERE (e ->> 'perfil_id')::uuid = v_admin AND (e ->> 'fecha')::date = public._tablero_hoy() - 1;
  IF v_n <> 0 THEN
    v_fallas := v_fallas || format('A9.4 · ya enviado, sigue pendiente para el respaldo (%s)', v_n);
  END IF;
  UPDATE bot_digests_enviados SET status = 'error'
   WHERE admin_perfil_id = v_admin AND fecha = public._tablero_hoy() - 1 AND sucursal_id = 1;
  IF NOT public.bot_digest_reservar(v_admin, 1, public._tablero_hoy() - 1, v_tg) THEN
    v_fallas := v_fallas || 'A9.5 · un error de pg_cron no lo reintenta el respaldo'::text;
  END IF;
  -- #1759 (decisión del dueño, 03/12): un 'enviando' de hace más de 10 minutos es una corrida que murió
  -- en el medio y se retoma; uno de hace 5 minutos puede estar mandando, y no.
  UPDATE bot_digests_enviados SET status = 'enviando', sent_at = now() - interval '11 minutes'
   WHERE admin_perfil_id = v_admin AND fecha = public._tablero_hoy() - 1 AND sucursal_id = 1;
  SELECT count(*) INTO v_n
    FROM json_array_elements(public.bot_digest_pendientes(public._tablero_hoy() - 1, 23,
                                                         EXTRACT(ISODOW FROM public._tablero_hoy())::int)) e
   WHERE (e ->> 'perfil_id')::uuid = v_admin AND (e ->> 'fecha')::date = public._tablero_hoy() - 1
     AND (e ->> 'sucursal_id')::bigint = 1;
  IF v_n <> 1 THEN
    v_fallas := v_fallas || format('A9.6 · un enviando de hace 11 minutos no vuelve a estar pendiente (%s)', v_n);
  END IF;
  IF NOT public.bot_digest_reservar(v_admin, 1, public._tablero_hoy() - 1, v_tg) THEN
    v_fallas := v_fallas || 'A9.7 · un enviando de hace 11 minutos no se retoma'::text;
  END IF;
  UPDATE bot_digests_enviados SET status = 'enviando', sent_at = now() - interval '5 minutes'
   WHERE admin_perfil_id = v_admin AND fecha = public._tablero_hoy() - 1 AND sucursal_id = 1;
  SELECT count(*) INTO v_n
    FROM json_array_elements(public.bot_digest_pendientes(public._tablero_hoy() - 1, 23,
                                                         EXTRACT(ISODOW FROM public._tablero_hoy())::int)) e
   WHERE (e ->> 'perfil_id')::uuid = v_admin AND (e ->> 'fecha')::date = public._tablero_hoy() - 1
     AND (e ->> 'sucursal_id')::bigint = 1;
  IF v_n <> 0 THEN
    v_fallas := v_fallas || format('A9.8 · un enviando de hace 5 minutos vuelve a estar pendiente (%s)', v_n);
  END IF;
  IF public.bot_digest_reservar(v_admin, 1, public._tablero_hoy() - 1, v_tg) THEN
    v_fallas := v_fallas || 'A9.9 · un enviando de hace 5 minutos se retoma: puede estar mandando'::text;
  END IF;
  DELETE FROM bot_digests_enviados WHERE admin_perfil_id = v_admin;

  -- ------------------------------------------------------------ A10 --------
  -- Una hora en punto argentina de hace entre 70 y 120 minutos (si la hay: no la hay cuando el minuto de
  -- ahora está entre 1 y 10) y otra de hace más de 2 horas.
  v_ts  := date_trunc('hour', (now() - interval '70 minutes') AT TIME ZONE 'America/Argentina/Buenos_Aires');
  IF (now() AT TIME ZONE 'America/Argentina/Buenos_Aires') - v_ts > interval '120 minutes' THEN
    v_ts := NULL;
  END IF;
  v_ts2 := date_trunc('hour', (now() - interval '121 minutes') AT TIME ZONE 'America/Argentina/Buenos_Aires');

  -- La gracia, en cada caso. Sin ningún disparo:
  DELETE FROM public.telegram_digest_disparos;
  DELETE FROM net._http_response WHERE id IN (-1001, -1002, -1003);
  IF (public.auditoria_bot() ->> 'gracia_minutos')::int IS DISTINCT FROM 120 THEN
    v_fallas := v_fallas || format('A10.0 · sin disparos, gracia %s', public.auditoria_bot() ->> 'gracia_minutos');
  END IF;
  -- Sólo un 500 dentro de las 26 horas: pg_cron no anda, gracia larga.
  INSERT INTO public.telegram_digest_disparos (request_id, disparado_at, respondido_at, status_code)
  VALUES (-1013, now() - interval '2 hours', now() - interval '2 hours', 500);
  IF (public.auditoria_bot() ->> 'gracia_minutos')::int IS DISTINCT FROM 120 THEN
    v_fallas := v_fallas || 'A10.0b · con sólo un 500, la gracia no es la larga'::text;
  END IF;
  -- Un 2xx de hace más de 26 horas no cuenta.
  INSERT INTO public.telegram_digest_disparos (request_id, disparado_at, respondido_at, status_code)
  VALUES (-1012, now() - interval '27 hours', now() - interval '27 hours', 200);
  IF (public.auditoria_bot() ->> 'gracia_minutos')::int IS DISTINCT FROM 120 THEN
    v_fallas := v_fallas || 'A10.0c · un 2xx de hace más de 26 horas acorta la gracia'::text;
  END IF;
  -- Un 2xx que todavía está en net._http_response (el disparo siguiente no lo levantó) sí cuenta.
  INSERT INTO public.telegram_digest_disparos (request_id, disparado_at) VALUES (-1011, now() - interval '3 hours');
  INSERT INTO net._http_response (id, status_code, content, timed_out) VALUES (-1011, 204, '', false);
  IF (public.auditoria_bot() ->> 'gracia_minutos')::int IS DISTINCT FROM 70 THEN
    v_fallas := v_fallas || 'A10.0d · un 2xx que todavía está en net._http_response no cuenta'::text;
  END IF;
  DELETE FROM public.telegram_digest_disparos WHERE request_id IN (-1011, -1012, -1013);
  DELETE FROM net._http_response WHERE id = -1011;

  -- Lo que ve el gate, con un resumen de hace 70 a 120 minutos y otro de hace más de 2 horas.
  FOR i IN 1 .. 2 LOOP
    IF i = 1 THEN
      CONTINUE WHEN v_ts IS NULL;
      v_hora := EXTRACT(HOUR FROM v_ts)::int;
      v_dia  := v_ts::date;
    ELSE
      v_hora := EXTRACT(HOUR FROM v_ts2)::int;
      v_dia  := v_ts2::date;
    END IF;
    DELETE FROM bot_digests_enviados WHERE admin_perfil_id = v_admin;
    INSERT INTO bot_digest_config (perfil_id, activo, hora_local, dias_semana)
    VALUES (v_admin, true, v_hora, ARRAY[1,2,3,4,5,6,7]::smallint[])
    ON CONFLICT (perfil_id) DO UPDATE SET activo = true, hora_local = EXCLUDED.hora_local, dias_semana = EXCLUDED.dias_semana;

    -- Sin pg_cron andando (gracia de 2 horas).
    DELETE FROM public.telegram_digest_disparos;
    SELECT count(*) INTO v_n FROM jsonb_array_elements(public.auditoria_bot() -> 'digest_faltantes') f
     WHERE (f ->> 'perfil_id')::uuid = v_admin AND (f ->> 'sucursal_id')::bigint = 1
       AND (f ->> 'fecha_resumida')::date = v_dia - 1;
    IF v_n <> (CASE WHEN i = 1 THEN 0 ELSE 1 END) THEN
      v_fallas := v_fallas || format('A10.%s · gracia larga: el resumen de las %s es faltante %s veces', i, v_hora, v_n);
    END IF;

    -- Con pg_cron andando (gracia de 70 minutos).
    INSERT INTO public.telegram_digest_disparos (request_id, disparado_at, respondido_at, status_code)
    VALUES (-1010, now() - interval '20 hours', now() - interval '20 hours', 200);
    SELECT count(*) INTO v_n FROM jsonb_array_elements(public.auditoria_bot() -> 'digest_faltantes') f
     WHERE (f ->> 'perfil_id')::uuid = v_admin AND (f ->> 'sucursal_id')::bigint = 1
       AND (f ->> 'fecha_resumida')::date = v_dia - 1;
    IF v_n <> 1 THEN
      v_fallas := v_fallas || format('A10.%s · gracia corta: el resumen de las %s es faltante %s veces', i + 2, v_hora, v_n);
    END IF;

    -- Enviado, deja de ser faltante.
    v_ok := public.bot_digest_reservar(v_admin, 1, v_dia - 1, v_tg);
    PERFORM public.bot_digest_registrar(v_admin, 1, v_dia - 1, 'ok');
    SELECT count(*) INTO v_n FROM jsonb_array_elements(public.auditoria_bot() -> 'digest_faltantes') f
     WHERE (f ->> 'perfil_id')::uuid = v_admin AND (f ->> 'fecha_resumida')::date = v_dia - 1
       AND (f ->> 'sucursal_id')::bigint = 1;
    IF v_n <> 0 THEN
      v_fallas := v_fallas || format('A10.%s · enviado, sigue faltante (%s)', i + 4, v_n);
    END IF;
  END LOOP;
  IF v_ts IS NULL THEN
    RAISE NOTICE 'A10.1/A10.3/A10.5: el minuto de ahora no deja una hora en punto entre 70 y 120 minutos atrás; se probó sólo la de más de 2 horas y la gracia de cada caso';
  END IF;

  IF array_length(v_fallas, 1) > 0 THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ (%): %', array_length(v_fallas, 1), array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION 'ENSAYO OK: digest desde pg_cron (#1454), A0–A10';
END
$ensayo$;
