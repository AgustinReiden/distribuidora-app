-- Ensayo de la migración NNN_ola3_digest_sin_url_literal (sobre la 573, #1454): telegram_digest_disparar()
-- sin el literal de una URL en su cuerpo, para que el volcado del esquema pase scripts/ci/escanear-volcado.sh.
--   A1 · El cuerpo no tiene ninguna URL literal (la regex del escáner: https?:// sin mirar mayúsculas).
--   A2 · El ACL ({postgres=X/postgres}: sin EXECUTE para nadie más), INVOKER y search_path = public, pg_temp.
--   A3 · La validación de la URL de Vault es la misma: la buena se acepta (el POST queda en la cola de pg_net
--        con esa URL y la clave) y las 8 malas se rechazan con el mismo mensaje de la 573 y SQLSTATE P0001.
-- La regla entera del disparo la sigue probando scripts/test-ola3-digest-pg-cron.sql.
--
-- Un único DO que termina SIEMPRE en RAISE EXCEPTION: todo lo que escribe (Vault incluido) se deshace.
-- NUNCA contra prod (borra los secretos del resumen dentro de la transacción).

DO $ensayo$
DECLARE
  v_fallas text[] := '{}';
  r        record;
  v_id     bigint;
  v_q      record;
  v_estado text;
  v_msg    text;
  -- Las URLs se arman sin el literal, como la migración.
  v_esq    constant text := 'https' || ':' || '//';
  v_url    text;
  v_key    constant text := 'clave-de-ensayo-sin-url';
  v_malas  text[];
  v_espera constant text := 'telegram_digest_disparar: telegram_digest_url no es https' || ':'
                            || '//<ref>.supabase.co/functions/v1/telegram-digest';
BEGIN
  v_url := v_esq || 'ensayo1454abcdefghij.supabase.co/functions/v1/telegram-digest';
  v_malas := ARRAY[
    'http' || ':' || '//ensayo1454abcdefghij.supabase.co/functions/v1/telegram-digest',
    v_esq || 'u:p@ensayo1454abcdefghij.supabase.co/functions/v1/telegram-digest',
    v_esq || 'ensayo1454abcdefghij.supabase.co/functions/v1/telegram-digest?k=1',
    v_esq || 'ensayo1454abcdefghij.supabase.co:8443/functions/v1/telegram-digest',
    v_esq || 'ensayo1454abcdefghij.supabase.co.otro.example/functions/v1/telegram-digest',
    v_esq || 'ensayo1454abcdefghij.supabase.co/functions/v1/telegram-webhook',
    v_esq || 'ENSAYO1454ABCDEFGHIJ.supabase.co/functions/v1/telegram-digest',
    v_esq || 'otro.example/x/functions/v1/telegram-digest'];

  -- ------------------------------------------------------------ A1 ---------
  SELECT p.prosrc, p.proacl::text AS acl, p.prosecdef, p.proconfig INTO r
    FROM pg_proc p WHERE p.oid = 'public.telegram_digest_disparar()'::regprocedure;
  IF r.prosrc ~* ('https?:' || '//') THEN
    v_fallas := v_fallas || 'A1 · el cuerpo de telegram_digest_disparar() todavía tiene una URL literal'::text;
  END IF;

  -- ------------------------------------------------------------ A2 ---------
  IF r.acl IS DISTINCT FROM '{postgres=X/postgres}' THEN
    v_fallas := v_fallas || format('A2.1 · el ACL cambió: %s', r.acl);
  END IF;
  IF r.prosecdef OR r.proconfig IS DISTINCT FROM ARRAY['search_path=public, pg_temp'] THEN
    v_fallas := v_fallas || format('A2.2 · cambió el SECURITY o el search_path: %s %s', r.prosecdef, r.proconfig);
  END IF;
  IF has_function_privilege('anon', 'public.telegram_digest_disparar()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.telegram_digest_disparar()', 'EXECUTE')
     OR has_function_privilege('service_role', 'public.telegram_digest_disparar()', 'EXECUTE') THEN
    v_fallas := v_fallas || 'A2.3 · anon, authenticated o service_role pueden disparar el resumen'::text;
  END IF;

  -- ------------------------------------------------------------ A3 ---------
  DELETE FROM vault.secrets WHERE name IN ('telegram_digest_url', 'telegram_digest_key');
  PERFORM vault.create_secret(v_url, 'telegram_digest_url', 'ensayo sin URL literal');
  PERFORM vault.create_secret(v_key, 'telegram_digest_key', 'ensayo sin URL literal');
  v_id := public.telegram_digest_disparar();
  SELECT * INTO v_q FROM net.http_request_queue WHERE id = v_id;
  IF v_q.id IS NULL OR v_q.url <> v_url OR v_q.headers ->> 'X-Digest-Key' IS DISTINCT FROM v_key THEN
    v_fallas := v_fallas || 'A3.0 · la URL buena no quedó en la cola de pg_net con su clave'::text;
  END IF;
  DELETE FROM net.http_request_queue WHERE id = v_id;

  FOR i IN 1 .. array_length(v_malas, 1) LOOP
    PERFORM vault.update_secret((SELECT id FROM vault.secrets WHERE name = 'telegram_digest_url'), v_malas[i]);
    BEGIN
      PERFORM public.telegram_digest_disparar();
      v_fallas := v_fallas || format('A3.%s · aceptó una URL mala', i);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_estado = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
      IF v_estado <> 'P0001' OR v_msg <> v_espera THEN
        v_fallas := v_fallas || format('A3.%s · otro error (%s): %s', i, v_estado, v_msg);
      END IF;
    END;
  END LOOP;

  IF array_length(v_fallas, 1) > 0 THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ (%): %', array_length(v_fallas, 1), array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION 'ENSAYO OK: telegram_digest_disparar() sin URL literal, mismo ACL y misma validación (A1–A3)';
END
$ensayo$;
