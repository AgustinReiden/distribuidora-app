-- Ensayo de la migración 598_hardening_cupo_escanear_factura (H4 de #1801).
--
-- Un único DO que termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro.
-- No necesita datos (los usuarios son uuids nuevos: la tabla del cupo no tiene FK). Sin la
-- migración falla; con ella, ENSAYO OK. Usa el día argentino (`_tablero_hoy()`), nunca
-- CURRENT_DATE.
--
--   P1 · escanear_factura_consumir_cupo es sólo de server: sin EXECUTE para anon ni
--        authenticated, con EXECUTE para service_role; INVOKER y con search_path en pg_temp.
--   P2 · su tabla tiene RLS, ninguna policy y ningún grant para anon ni authenticated.
--   P3 · como authenticated, llamarla da 42501 (no puede gastar ni mirar el cupo de nadie).
--   C1 · como service_role, con tope 2 por minuto, la tercera llamada del usuario U dice
--        por_minuto; la primera de otro usuario V, en el mismo minuto, pasa (el cupo es por
--        usuario).
--   C2 · con tope 1 por día, la segunda llamada de W dice por_dia.
--   C3 · la fila de W con el día de ayer: la llamada siguiente arranca el día en 1 y pasa.
--   C4 · un tope en 0 o un usuario NULL dan 22023, sin escribir.

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  f        text := 'public.escanear_factura_consumir_cupo(uuid,integer,integer)';
  v_u      uuid := gen_random_uuid();
  v_v      uuid := gen_random_uuid();
  v_w      uuid := gen_random_uuid();
  v_j      jsonb;
  v_n      integer;
  v_fallas text[] := ARRAY[]::text[];
BEGIN
  IF to_regprocedure(f) IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA',
      MESSAGE = 'ENSAYO FALLÓ · no existe escanear_factura_consumir_cupo (el cupo de escanear-factura)';
  END IF;

  -- -------------------------------------------------------------------- P1 ---
  IF has_function_privilege('anon', f, 'EXECUTE')
     OR has_function_privilege('authenticated', f, 'EXECUTE')
     OR NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
    v_fallas := v_fallas || 'P1 · la RPC no es sólo de service_role'::text;
  END IF;
  IF (SELECT prosecdef FROM pg_proc WHERE oid = f::regprocedure)
     OR (SELECT proconfig FROM pg_proc WHERE oid = f::regprocedure) IS DISTINCT FROM ARRAY['search_path=public, pg_temp'] THEN
    v_fallas := v_fallas || 'P1 · la RPC no es INVOKER o su search_path no termina en pg_temp'::text;
  END IF;

  -- -------------------------------------------------------------------- P2 ---
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.escanear_factura_cupo_uso'::regclass)
     OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'escanear_factura_cupo_uso')
     OR has_table_privilege('anon', 'public.escanear_factura_cupo_uso', 'SELECT')
     OR has_table_privilege('authenticated', 'public.escanear_factura_cupo_uso', 'SELECT')
     OR has_table_privilege('authenticated', 'public.escanear_factura_cupo_uso', 'INSERT')
     OR has_table_privilege('authenticated', 'public.escanear_factura_cupo_uso', 'UPDATE') THEN
    v_fallas := v_fallas || 'P2 · la tabla del cupo no es sólo de server'::text;
  END IF;

  -- -------------------------------------------------------------------- P3 ---
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM public.escanear_factura_consumir_cupo(v_u, 10, 100);
    EXECUTE 'RESET ROLE';
    v_fallas := v_fallas || 'P3 · authenticated pudo llamar la RPC'::text;
  EXCEPTION WHEN insufficient_privilege THEN
    EXECUTE 'RESET ROLE';
  END;

  -- -------------------------------------------------------------------- C1 ---
  EXECUTE 'SET LOCAL ROLE service_role';
  FOR v_n IN 1..3 LOOP
    v_j := public.escanear_factura_consumir_cupo(v_u, 2, 100);
  END LOOP;
  IF COALESCE((v_j->>'ok')::boolean, true) OR v_j->>'motivo' IS DISTINCT FROM 'por_minuto' THEN
    v_fallas := v_fallas || ('C1 · la tercera llamada con tope 2 por minuto no se frenó: ' || COALESCE(v_j::text, 'NULL'));
  END IF;
  v_j := public.escanear_factura_consumir_cupo(v_v, 2, 100);
  IF NOT COALESCE((v_j->>'ok')::boolean, false) THEN
    v_fallas := v_fallas || ('C1 · otro usuario quedó frenado por el cupo de U: ' || v_j::text);
  END IF;

  -- -------------------------------------------------------------------- C2 ---
  v_j := public.escanear_factura_consumir_cupo(v_w, 10, 1);
  IF NOT COALESCE((v_j->>'ok')::boolean, false) THEN
    v_fallas := v_fallas || ('C2 · la primera del día no pasó: ' || v_j::text);
  END IF;
  v_j := public.escanear_factura_consumir_cupo(v_w, 10, 1);
  IF COALESCE((v_j->>'ok')::boolean, true) OR v_j->>'motivo' IS DISTINCT FROM 'por_dia' THEN
    v_fallas := v_fallas || ('C2 · la segunda con tope 1 por día no se frenó: ' || v_j::text);
  END IF;

  -- -------------------------------------------------------------------- C3 ---
  UPDATE public.escanear_factura_cupo_uso SET dia = v_hoy - 1 WHERE usuario_id = v_w;
  v_j := public.escanear_factura_consumir_cupo(v_w, 10, 1);
  IF NOT COALESCE((v_j->>'ok')::boolean, false) OR (v_j->>'conteo_dia')::integer IS DISTINCT FROM 1 THEN
    v_fallas := v_fallas || ('C3 · el día nuevo no arrancó de 1: ' || v_j::text);
  END IF;

  -- -------------------------------------------------------------------- C4 ---
  BEGIN
    PERFORM public.escanear_factura_consumir_cupo(v_u, 0, 100);
    v_fallas := v_fallas || 'C4 · un tope en 0 pasó'::text;
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  BEGIN
    PERFORM public.escanear_factura_consumir_cupo(NULL, 10, 100);
    v_fallas := v_fallas || 'C4 · un usuario NULL pasó'::text;
  EXCEPTION WHEN SQLSTATE '22023' THEN NULL;
  END;
  EXECUTE 'RESET ROLE';

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · P1 P2 P3 C1 C2 C3 C4 (hoy %s)', v_hoy);
END
$ensayo$;
