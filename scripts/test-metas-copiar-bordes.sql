-- Bordes de copiar_metas_preventista que test-metas-copiar.sql no muerde: el mes destino permitido (con una
-- meta de origen que sí sirve para ese destino) y una meta de origen que cambió desde que se la leyó.
-- _tablero_hoy() se reemplaza DENTRO de la transacción: termina siempre en RAISE y no deja nada.

DO $ensayo$
DECLARE
  v_fallas text[] := '{}';
  v_suc    bigint := 1;
  v_admin  uuid;
  v_p      uuid;
  o_nov    bigint;  o_feb bigint;  o_dic bigint;
  v_ver    timestamptz;
  v_res    jsonb;
  v_err    text;
  r        record;
BEGIN
  EXECUTE $f$CREATE OR REPLACE FUNCTION public._tablero_hoy() RETURNS date LANGUAGE sql STABLE
             SET search_path TO 'public', 'pg_temp' AS $h$ SELECT date '2027-01-15' $h$ $f$;

  SELECT pf.id INTO v_admin FROM perfiles pf JOIN usuario_sucursales us ON us.usuario_id = pf.id
   WHERE pf.rol = 'admin' AND pf.activo AND us.sucursal_id = v_suc ORDER BY pf.id LIMIT 1;
  IF v_admin IS NULL THEN RAISE EXCEPTION 'ENSAYO FALLÓ: falta un admin en la sucursal 1'; END IF;
  v_p := gen_random_uuid();
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES (v_p, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          format('copiar-bordes-%s@ensayo.invalid', v_p),
          jsonb_build_object('rol', 'preventista', 'sucursal_id', v_suc),
          jsonb_build_object('nombre', 'Ensayo bordes'), now(), now());

  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo)
  VALUES (v_suc, v_p, '2026-11-01', '2026-11-30', 'facturacion', 100) RETURNING id INTO o_nov;
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo)
  VALUES (v_suc, v_p, '2027-02-01', '2027-02-28', 'facturacion', 100) RETURNING id INTO o_feb;
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo)
  VALUES (v_suc, v_p, '2026-12-01', '2026-12-31', 'cobertura', 20) RETURNING id, updated_at INTO o_dic, v_ver;

  PERFORM set_config('request.headers', json_build_object('x-sucursal-id', v_suc::text)::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- 1 · El mes: la meta de origen es la del mes anterior a ese destino, así que sólo frena la regla del mes.
  FOR r IN SELECT * FROM (VALUES
      ('1.1 copiar a un mes ya pasado', o_nov, date '2026-12-01'),
      ('1.2 copiar dos meses adelante', o_feb, date '2027-03-01')) AS t(caso, origen, destino)
  LOOP
    BEGIN
      EXECUTE 'SET LOCAL ROLE authenticated';
      PERFORM public.copiar_metas_preventista(v_suc, r.destino,
        jsonb_build_array(jsonb_build_object('origen_id', r.origen, 'valor_objetivo', 1)));
      EXECUTE 'RESET ROLE';
      v_fallas := v_fallas || (r.caso || ': se aceptó');
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
      IF v_err NOT LIKE '%mes en curso o al siguiente%' THEN
        v_fallas := v_fallas || (r.caso || ': lo rechazó otra cosa (' || v_err || ')');
      END IF;
    END;
  END LOOP;

  -- 2 · La versión: la que se leyó entra; una vieja no, y no queda nada.
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    PERFORM public.copiar_metas_preventista(v_suc, date '2027-01-01', jsonb_build_array(
      jsonb_build_object('origen_id', o_dic, 'valor_objetivo', 25, 'version', v_ver - interval '1 second')));
    EXECUTE 'RESET ROLE';
    v_fallas := v_fallas || '2.1 aceptó una versión vieja'::text;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    IF v_err NOT LIKE '%cambió mientras mirabas%' THEN
      v_fallas := v_fallas || ('2.1 lo rechazó otra cosa (' || v_err || ')');
    END IF;
  END;
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    -- Como la manda la app: el texto del timestamp, con sus microsegundos.
    v_res := public.copiar_metas_preventista(v_suc, date '2027-01-01', jsonb_build_array(
      jsonb_build_object('origen_id', o_dic, 'valor_objetivo', 25, 'version', to_jsonb(v_ver))));
    EXECUTE 'RESET ROLE';
    IF (v_res->>'creadas')::int <> 1 THEN v_fallas := v_fallas || ('2.2 con la versión actual vino ' || v_res::text); END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    v_fallas := v_fallas || ('2.2 con la versión actual falló: ' || v_err);
  END;

  IF cardinality(v_fallas) = 0 THEN
    RAISE EXCEPTION 'ENSAYO OK: copiar metas, bordes';
  END IF;
  RAISE EXCEPTION E'ENSAYO FALLÓ (%):\n  - %', cardinality(v_fallas), array_to_string(v_fallas, E'\n  - ');
END;
$ensayo$;
