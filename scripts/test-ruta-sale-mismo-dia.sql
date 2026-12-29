-- Ensayo de «la ruta que se arma sale el mismo día» (politicas_comerciales.ruta_sale_mismo_dia).
--
-- Es lo que propone «Armar ruta» en cada sucursal: el día siguiente (por defecto) o el mismo día. Un único
-- DO que arma dos sucursales propias y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja
-- rastro. La semilla de la migración (qué sucursal arranca prendida) no se mira acá: el admin la cambia.
--
--   R1 · el admin la prende y la apaga, y vale sólo para su sucursal activa; una sucursal sin tocar da «no».
--   R2 · el encargado la lee y no la cambia; el preventista y el chofer ni la leen ni la cambian.
--   R3 · un valor vacío se rechaza, por la RPC y por la tabla.
--   R4 · por REST nadie la lee ni la escribe; sin sesión no se llega a la RPC.
--   R5 · cambiarla no toca nada más de la política de la sucursal.

DO $ensayo$
DECLARE
  v_tag  text := 'RMD ' || left(gen_random_uuid()::text, 8);
  v_ad   uuid := gen_random_uuid();
  v_en   uuid := gen_random_uuid();
  v_pr   uuid := gen_random_uuid();
  v_ch   uuid := gen_random_uuid();
  v_s    bigint;
  v_t    bigint;
  v_antes jsonb;
  v_txt  text;
  v_fallas text[] := '{}';
  c_leer constant text := 'SELECT ruta_sale_mismo_dia::text FROM public.politica_comercial_reservada()';
  c_si   constant text := 'SELECT public.actualizar_ruta_sale_mismo_dia(true)::text';
  c_no   constant text := 'SELECT public.actualizar_ruta_sale_mismo_dia(false)::text';
BEGIN
  IF to_regprocedure('public.actualizar_ruta_sale_mismo_dia(boolean)') IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · no existe actualizar_ruta_sale_mismo_dia(boolean): falta la migración';
  END IF;

  INSERT INTO sucursales (nombre, activa) VALUES (v_tag || ' S', true) RETURNING id INTO v_s;
  INSERT INTO sucursales (nombre, activa) VALUES (v_tag || ' T', true) RETURNING id INTO v_t;
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rmd-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', v_s), jsonb_build_object('nombre', v_tag || ' ' || u.rol), now(), now()
    FROM (VALUES (v_ad, 'admin'), (v_en, 'encargado'), (v_pr, 'preventista'), (v_ch, 'transportista')) AS u(id, rol);
  INSERT INTO usuario_sucursales (usuario_id, sucursal_id) VALUES (v_ad, v_t);
  INSERT INTO politicas_comerciales (sucursal_id) VALUES (v_s), (v_t) ON CONFLICT (sucursal_id) DO NOTHING;

  -- Una consulta de un valor como authenticated; el error, como texto.
  CREATE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
    BEGIN
      SET LOCAL ROLE authenticated;
      EXECUTE p_sql INTO v;
      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      v := 'ERROR ' || SQLSTATE || ': ' || SQLERRM;
    END;
    RETURN COALESCE(v, 'nada');
  END $f$;

  -- -------------------------------------------------------------------- R1 --
  IF pg_temp.como(v_ad, v_s, c_leer) <> 'false' THEN
    v_fallas := v_fallas || format('R1 · sin tocar nada el admin lee «%s»; se esperaba false', pg_temp.como(v_ad, v_s, c_leer));
  END IF;
  SELECT to_jsonb(p) - 'ruta_sale_mismo_dia' - 'actualizado_por' - 'actualizado_en' INTO v_antes
    FROM politicas_comerciales p WHERE p.sucursal_id = v_s;
  v_txt := concat_ws(' | ', pg_temp.como(v_ad, v_s, c_si), pg_temp.como(v_ad, v_s, c_leer), pg_temp.como(v_ad, v_t, c_leer));
  IF v_txt <> 'true | true | false' THEN
    v_fallas := v_fallas || format('R1 · prenderla en una sucursal, leerla ahí y en la otra: «%s»; se esperaba true | true | false', v_txt);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM politicas_comerciales WHERE sucursal_id = v_s AND actualizado_por = v_ad) THEN
    v_fallas := v_fallas || 'R1 · no queda quién la cambió'::text;
  END IF;

  -- -------------------------------------------------------------------- R2 --
  v_txt := concat_ws(' | ', pg_temp.como(v_en, v_s, c_leer), pg_temp.como(v_pr, v_s, c_leer), pg_temp.como(v_ch, v_s, c_leer));
  IF v_txt <> 'true | nada | nada' THEN
    v_fallas := v_fallas || format('R2 · encargado, preventista y chofer leen «%s»; se esperaba true | nada | nada', v_txt);
  END IF;
  SELECT string_agg(x.r, ' | ') INTO v_txt
    FROM (SELECT pg_temp.como(u, v_s, c_no) AS r FROM unnest(ARRAY[v_en, v_pr, v_ch]) u) x
   WHERE x.r NOT LIKE 'ERROR 42501: %admin%';
  IF v_txt IS NOT NULL OR pg_temp.como(v_ad, v_s, c_leer) <> 'true' THEN
    v_fallas := v_fallas || format('R2 · quien no es admin quiso apagarla: «%s» y quedó en %s', v_txt, pg_temp.como(v_ad, v_s, c_leer));
  END IF;

  -- -------------------------------------------------------------------- R3 --
  v_txt := pg_temp.como(v_ad, v_s, 'SELECT public.actualizar_ruta_sale_mismo_dia(NULL)::text');
  IF v_txt NOT LIKE 'ERROR 22023:%' THEN
    v_fallas := v_fallas || format('R3 · vacía por la RPC contestó «%s»; se esperaba un rechazo con su motivo', v_txt);
  END IF;
  BEGIN
    UPDATE politicas_comerciales SET ruta_sale_mismo_dia = NULL WHERE sucursal_id = v_s;
    v_fallas := v_fallas || 'R3 · la tabla la acepta vacía'::text;
  EXCEPTION WHEN not_null_violation THEN NULL;
  END;

  -- -------------------------------------------------------------------- R4 --
  v_txt := concat_ws(' | ', pg_temp.como(v_ad, v_s, 'SELECT ruta_sale_mismo_dia::text FROM public.politicas_comerciales'),
                     pg_temp.como(v_ad, v_s, 'UPDATE public.politicas_comerciales SET ruta_sale_mismo_dia = false RETURNING ''escribió'''));
  IF v_txt NOT LIKE 'ERROR 42501:%| ERROR 42501:%' THEN
    v_fallas := v_fallas || format('R4 · leerla y escribirla por REST dio «%s»; se esperaban dos rechazos', v_txt);
  END IF;
  IF has_function_privilege('anon', 'public.actualizar_ruta_sale_mismo_dia(boolean)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.politica_comercial_reservada()', 'EXECUTE') THEN
    v_fallas := v_fallas || 'R4 · hay una función alcanzable sin sesión'::text;
  END IF;

  -- ---------------------------------------------------------------- R1, R5 --
  v_txt := concat_ws(' | ', pg_temp.como(v_ad, v_s, c_no), pg_temp.como(v_ad, v_s, c_leer));
  IF v_txt <> 'false | false' THEN
    v_fallas := v_fallas || format('R1 · apagarla: «%s»; se esperaba false | false', v_txt);
  END IF;
  IF (SELECT to_jsonb(p) - 'ruta_sale_mismo_dia' - 'actualizado_por' - 'actualizado_en'
        FROM politicas_comerciales p WHERE p.sucursal_id = v_s) IS DISTINCT FROM v_antes THEN
    v_fallas := v_fallas || 'R5 · cambiarla tocó otra parte de la política'::text;
  END IF;

  IF array_length(v_fallas, 1) IS NULL THEN
    RAISE EXCEPTION 'ENSAYO OK · la ruta que se arma sale el mismo día';
  END IF;
  RAISE EXCEPTION E'ENSAYO FALLÓ (%):\n - %', array_length(v_fallas, 1), array_to_string(v_fallas, E'\n - ');
END $ensayo$;
