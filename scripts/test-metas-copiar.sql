-- Ensayo de «copiar las metas del mes anterior» (10-6 y 10-M2).
--
-- La función que prueba: copiar_metas_preventista(p_sucursal_id bigint, p_periodo date, p_metas jsonb)
--   p_periodo = el mes DESTINO (día 1); p_metas = [{"origen_id": <meta del mes anterior>, "valor_objetivo": n}]
--   devuelve {"creadas": n, "ya_estaban": n}. Guarda todo junto o nada.
--
-- Para que las fechas sean siempre las mismas, _tablero_hoy() se reemplaza por el 15/01/2027 (y después por
-- otras) DENTRO de la transacción: el ensayo termina siempre en RAISE EXCEPTION y no deja nada. Sólo sobre
-- una base local.
--
--   'ENSAYO OK …'    → todo pasó.
--   'ENSAYO FALLÓ …' → la lista de lo que no se cumplió.
-- Antes de la migración falla todo menos el control de la preparación.

DO $ensayo$
DECLARE
  v_fallas  text[] := '{}';
  v_suc     bigint := 1;
  v_otra    bigint := 2;
  v_admin   uuid;
  v_enc     uuid;
  v_p       uuid[];   -- 1 y 2 normales, 3 desactivado, 4 que ya no está en la sucursal
  v_marca   uuid;  v_marca_off uuid;  v_cat_off uuid;
  v_prod    bigint[];
  -- metas de diciembre/enero (origen)
  o_fact    bigint;  o_marca bigint;  o_cob bigint;  o_nuevos bigint;  o_marca_off bigint;  o_cat_off bigint;
  o_prod_parcial bigint;  o_prod_todos bigint;  o_quincena bigint;  o_desact bigint;  o_mudado bigint;
  o_otra_suc bigint;  o_vieja bigint;  o_baja bigint;
  v_res     jsonb;
  v_n       int;
  v_err     text;
  r         record;

  c_origen  constant date := date '2027-01-01';
  c_destino constant date := date '2027-02-01';
BEGIN
  EXECUTE $f$CREATE OR REPLACE FUNCTION public._tablero_hoy() RETURNS date LANGUAGE sql STABLE
             SET search_path TO 'public', 'pg_temp' AS $h$ SELECT date '2027-01-15' $h$ $f$;

  -- ------------------------------------------------------------- preparación ---
  SELECT pf.id INTO v_admin FROM perfiles pf JOIN usuario_sucursales us ON us.usuario_id = pf.id
   WHERE pf.rol = 'admin' AND pf.activo AND us.sucursal_id = v_suc ORDER BY pf.id LIMIT 1;
  SELECT pf.id INTO v_enc FROM perfiles pf JOIN usuario_sucursales us ON us.usuario_id = pf.id
   WHERE pf.rol = 'encargado' AND pf.activo AND us.sucursal_id = v_suc ORDER BY pf.id LIMIT 1;
  -- Cuatro preventistas propios del ensayo, en las sucursales 1 y 2 (se deshacen con todo lo demás).
  v_p := ARRAY[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  FOR v_n IN 1..4 LOOP
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (v_p[v_n], '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
            format('copiar-metas-%s@ensayo.invalid', v_p[v_n]),
            jsonb_build_object('rol', 'preventista', 'sucursal_id', v_suc),
            jsonb_build_object('nombre', format('Ensayo copiar %s', v_n)), now(), now());
    INSERT INTO usuario_sucursales (usuario_id, sucursal_id) VALUES (v_p[v_n], v_otra)
    ON CONFLICT DO NOTHING;
  END LOOP;
  SELECT array_agg(id) INTO v_prod FROM (
    SELECT id FROM productos WHERE sucursal_id = v_suc ORDER BY id LIMIT 4) x;
  IF v_admin IS NULL OR v_enc IS NULL OR coalesce(cardinality(v_p), 0) < 4 OR coalesce(cardinality(v_prod), 0) < 4 THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ: faltan datos en la base (admin, encargado, 4 preventistas y 4 productos en la sucursal 1)';
  END IF;

  INSERT INTO marcas (sucursal_id, nombre, activa) VALUES (v_suc, 'ENSAYO copiar A', true) RETURNING id INTO v_marca;
  INSERT INTO marcas (sucursal_id, nombre, activa) VALUES (v_suc, 'ENSAYO copiar B', false) RETURNING id INTO v_marca_off;
  INSERT INTO categorias (sucursal_id, nombre, activa) VALUES (v_suc, 'ENSAYO copiar rubro', false) RETURNING id INTO v_cat_off;

  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo)
  VALUES (v_suc, v_p[1], c_origen, '2027-01-31', 'facturacion', 100) RETURNING id INTO o_fact;
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, marca_id, valor_objetivo)
  VALUES (v_suc, v_p[1], c_origen, '2027-01-31', 'unidades', v_marca, 50) RETURNING id INTO o_marca;
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo)
  VALUES (v_suc, v_p[2], c_origen, '2027-01-31', 'cobertura', 30) RETURNING id INTO o_cob;
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo)
  VALUES (v_suc, v_p[2], c_origen, '2027-01-31', 'clientes_nuevos', 10) RETURNING id INTO o_nuevos;
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, marca_id, valor_objetivo)
  VALUES (v_suc, v_p[2], c_origen, '2027-01-31', 'unidades', v_marca_off, 20) RETURNING id INTO o_marca_off;
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, categoria_id, valor_objetivo)
  VALUES (v_suc, v_p[2], c_origen, '2027-01-31', 'facturacion', v_cat_off, 200) RETURNING id INTO o_cat_off;
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, producto_ids, valor_objetivo)
  VALUES (v_suc, v_p[1], c_origen, '2027-01-31', 'unidades', ARRAY[v_prod[1], v_prod[2]], 40) RETURNING id INTO o_prod_parcial;
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, producto_ids, valor_objetivo)
  VALUES (v_suc, v_p[2], c_origen, '2027-01-31', 'unidades', ARRAY[v_prod[3]], 60) RETURNING id INTO o_prod_todos;
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo)
  VALUES (v_suc, v_p[1], c_origen, '2027-01-15', 'cobertura', 15) RETURNING id INTO o_quincena;
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo)
  VALUES (v_suc, v_p[3], c_origen, '2027-01-31', 'facturacion', 300) RETURNING id INTO o_desact;
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo)
  VALUES (v_suc, v_p[4], c_origen, '2027-01-31', 'facturacion', 400) RETURNING id INTO o_mudado;
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo)
  VALUES (v_otra, v_p[1], c_origen, '2027-01-31', 'facturacion', 500) RETURNING id INTO o_otra_suc;
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo)
  VALUES (v_suc, v_p[1], '2026-12-01', '2026-12-31', 'clientes_nuevos', 7) RETURNING id INTO o_vieja;
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo, activo)
  VALUES (v_suc, v_p[2], c_origen, '2027-01-31', 'facturacion', 600, false) RETURNING id INTO o_baja;

  UPDATE productos SET activo = false WHERE id IN (v_prod[2], v_prod[3]);
  -- La base de CI no tiene auth.users.banned_until, que escribe el trigger del ban al desactivar: ahí se
  -- apaga para este UPDATE (el ban de Auth no es lo que se prueba). Se deshace con el resto del ensayo.
  IF NOT EXISTS (SELECT 1 FROM pg_attribute
                  WHERE attrelid = 'auth.users'::regclass AND attname = 'banned_until' AND NOT attisdropped) THEN
    ALTER TABLE public.perfiles DISABLE TRIGGER trg_perfiles_sync_acceso_auth;
    UPDATE perfiles SET activo = false WHERE id = v_p[3];
    ALTER TABLE public.perfiles ENABLE TRIGGER trg_perfiles_sync_acceso_auth;
  ELSE
    UPDATE perfiles SET activo = false WHERE id = v_p[3];
  END IF;
  DELETE FROM usuario_sucursales WHERE usuario_id = v_p[4] AND sucursal_id = v_suc;

  -- --------------------------------------------------------------- llamadas ---
  PERFORM set_config('request.headers', json_build_object('x-sucursal-id', v_suc::text)::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- 1 · Los rechazos van primero, con el destino vacío: cada lista trae una meta buena y una mala, y no
  --     tiene que quedar NINGUNA (todo o nada).
  FOR r IN
    SELECT * FROM (VALUES
      ('1.1 preventista desactivado',           o_desact,     300::text, c_destino),
      ('1.2 preventista que ya no está en la sucursal', o_mudado, '400', c_destino),
      ('1.3 marca desactivada',                 o_marca_off,  '20',      c_destino),
      ('1.4 rubro desactivado',                 o_cat_off,    '200',     c_destino),
      ('1.5 todos los productos desactivados',  o_prod_todos, '60',      c_destino),
      ('1.6 meta de quincena',                  o_quincena,   '15',      c_destino),
      ('1.7 meta de otra sucursal',             o_otra_suc,   '500',     c_destino),
      ('1.8 meta de dos meses atrás',           o_vieja,      '7',       c_destino),
      ('1.9 meta que estaba borrada en el mes origen', o_baja, '600',    c_destino),
      ('1.10 número en cero',                   o_cob,        '0',       c_destino),
      ('1.11 número NaN',                       o_cob,        'NaN',     c_destino),
      ('1.12 copiar a un mes ya pasado',        o_vieja,      '7',       date '2026-12-01' + 0),
      ('1.13 copiar dos meses adelante',        o_fact,       '100',     date '2027-03-01')
    ) AS t(caso, origen, valor, destino)
  LOOP
    BEGIN
      EXECUTE 'SET LOCAL ROLE authenticated';
      EXECUTE 'SELECT public.copiar_metas_preventista($1, $2, $3)'
        USING v_suc, r.destino, jsonb_build_array(
          jsonb_build_object('origen_id', o_fact, 'valor_objetivo', 100),
          jsonb_build_object('origen_id', r.origen, 'valor_objetivo', r.valor));
      EXECUTE 'RESET ROLE';
      v_fallas := v_fallas || (r.caso || ': se aceptó');
      -- deshacer lo que haya entrado, para no ensuciar el caso siguiente
      DELETE FROM metas_preventista WHERE sucursal_id = v_suc AND periodo >= c_destino;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
      IF to_regprocedure('public.copiar_metas_preventista(bigint,date,jsonb)') IS NULL THEN
        v_fallas := v_fallas || (r.caso || ': la función no existe');
      END IF;
    END;
    SELECT count(*) INTO v_n FROM metas_preventista WHERE sucursal_id = v_suc AND periodo = c_destino;
    IF v_n <> 0 THEN
      v_fallas := v_fallas || (r.caso || ': quedó medio mes copiado (' || v_n || ')');
      DELETE FROM metas_preventista WHERE sucursal_id = v_suc AND periodo = c_destino;
    END IF;
  END LOOP;

  -- 2 · En febrero ya hay una meta cargada a mano: copiar no la pisa. Se copian las otras, con el número
  --     que mandó la ventana, y el mes entero (01/02 al 28/02).
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo)
  VALUES (v_suc, v_p[2], c_destino, '2027-02-28', 'cobertura', 99);
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    EXECUTE 'SELECT public.copiar_metas_preventista($1, $2, $3)' INTO v_res
      USING v_suc, c_destino, jsonb_build_array(
        jsonb_build_object('origen_id', o_fact,         'valor_objetivo', 120),
        jsonb_build_object('origen_id', o_marca,        'valor_objetivo', 50),
        jsonb_build_object('origen_id', o_cob,          'valor_objetivo', 30),
        jsonb_build_object('origen_id', o_prod_parcial, 'valor_objetivo', 40));
    EXECUTE 'RESET ROLE';
    IF (v_res->>'creadas')::int IS DISTINCT FROM 3 OR (v_res->>'ya_estaban')::int IS DISTINCT FROM 1 THEN
      v_fallas := v_fallas || ('2.1 esperaba 3 creadas y 1 que ya estaba, vino ' || v_res::text);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    v_fallas := v_fallas || ('2.1 no copió: ' || v_err);
  END;

  SELECT count(*) INTO v_n FROM metas_preventista
   WHERE sucursal_id = v_suc AND activo AND periodo = c_destino AND periodo_fin = date '2027-02-28';
  IF v_n <> 4 THEN v_fallas := v_fallas || ('2.2 febrero tiene ' || v_n || ' metas de 01/02 a 28/02 (esperaba 4)'); END IF;
  IF NOT EXISTS (SELECT 1 FROM metas_preventista WHERE sucursal_id = v_suc AND preventista_id = v_p[1]
                    AND periodo = c_destino AND tipo_meta = 'facturacion' AND valor_objetivo = 120) THEN
    v_fallas := v_fallas || '2.3 la facturación no quedó con el número corregido (120)'::text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM metas_preventista WHERE sucursal_id = v_suc AND preventista_id = v_p[2]
                    AND periodo = c_destino AND tipo_meta = 'cobertura' AND valor_objetivo = 99) THEN
    v_fallas := v_fallas || '2.4 pisó la meta que ya estaba en febrero (99)'::text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM metas_preventista WHERE sucursal_id = v_suc AND preventista_id = v_p[1]
                    AND periodo = c_destino AND producto_ids = ARRAY[v_prod[1], v_prod[2]]) THEN
    v_fallas := v_fallas || '2.5 la meta por productos no conservó los dos productos'::text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM metas_preventista WHERE id = o_fact AND valor_objetivo = 100 AND periodo = c_origen) THEN
    v_fallas := v_fallas || '2.6 cambió la meta de enero'::text;
  END IF;

  -- 3 · La misma llamada otra vez (doble toque, o reintento de un guardado cortado): no duplica ni cambia.
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    EXECUTE 'SELECT public.copiar_metas_preventista($1, $2, $3)' INTO v_res
      USING v_suc, c_destino, jsonb_build_array(
        jsonb_build_object('origen_id', o_fact,  'valor_objetivo', 777),
        jsonb_build_object('origen_id', o_marca, 'valor_objetivo', 50));
    EXECUTE 'RESET ROLE';
    IF (v_res->>'creadas')::int IS DISTINCT FROM 0 OR (v_res->>'ya_estaban')::int IS DISTINCT FROM 2 THEN
      v_fallas := v_fallas || ('3.1 la segunda vez esperaba 0 creadas y 2 que ya estaban, vino ' || v_res::text);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    v_fallas := v_fallas || ('3.1 la segunda vez falló: ' || v_err);
  END;
  SELECT count(*) INTO v_n FROM metas_preventista WHERE sucursal_id = v_suc AND periodo = c_destino;
  IF v_n <> 4 THEN v_fallas := v_fallas || ('3.2 después de repetir hay ' || v_n || ' metas en febrero (esperaba 4)'); END IF;
  IF EXISTS (SELECT 1 FROM metas_preventista WHERE sucursal_id = v_suc AND periodo = c_destino AND valor_objetivo = 777) THEN
    v_fallas := v_fallas || '3.3 repetir pisó un número ya guardado'::text;
  END IF;

  -- 4 · Una meta borrada en el destino se puede volver a copiar (queda activa, con el número de ahora).
  UPDATE metas_preventista SET activo = false
   WHERE sucursal_id = v_suc AND periodo = c_destino AND preventista_id = v_p[1] AND tipo_meta = 'facturacion';
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    EXECUTE 'SELECT public.copiar_metas_preventista($1, $2, $3)' INTO v_res
      USING v_suc, c_destino, jsonb_build_array(jsonb_build_object('origen_id', o_fact, 'valor_objetivo', 130));
    EXECUTE 'RESET ROLE';
    IF NOT EXISTS (SELECT 1 FROM metas_preventista WHERE sucursal_id = v_suc AND periodo = c_destino
                      AND preventista_id = v_p[1] AND tipo_meta = 'facturacion' AND activo AND valor_objetivo = 130) THEN
      v_fallas := v_fallas || '4.1 la meta borrada en febrero no volvió con 130'::text;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    v_fallas := v_fallas || ('4.1 no copió sobre una meta borrada: ' || v_err);
  END;

  -- 5 · Meses de distinto largo: de febrero (28 días) a marzo, la meta sale del 01/03 al 31/03.
  EXECUTE $f$CREATE OR REPLACE FUNCTION public._tablero_hoy() RETURNS date LANGUAGE sql STABLE
             SET search_path TO 'public', 'pg_temp' AS $h$ SELECT date '2027-02-20' $h$ $f$;
  BEGIN
    EXECUTE 'SET LOCAL ROLE authenticated';
    EXECUTE 'SELECT public.copiar_metas_preventista($1, $2, $3)' INTO v_res
      USING v_suc, date '2027-03-01', (
        SELECT jsonb_agg(jsonb_build_object('origen_id', id, 'valor_objetivo', valor_objetivo))
          FROM public.metas_preventista WHERE sucursal_id = v_suc AND periodo = c_destino AND activo);
    EXECUTE 'RESET ROLE';
    SELECT count(*) INTO v_n FROM metas_preventista
     WHERE sucursal_id = v_suc AND periodo = date '2027-03-01' AND periodo_fin = date '2027-03-31';
    IF v_n <> 4 THEN v_fallas := v_fallas || ('5.1 marzo tiene ' || v_n || ' metas de 01/03 a 31/03 (esperaba 4)'); END IF;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
    v_fallas := v_fallas || ('5.1 no copió de febrero a marzo: ' || v_err);
  END;

  -- 6 · Sólo el admin, y sólo en sus sucursales.
  FOR r IN SELECT * FROM (VALUES ('6.1 encargado', v_enc), ('6.2 preventista', v_p[1])) AS t(caso, uid)
  LOOP
    BEGIN
      PERFORM set_config('request.jwt.claims', json_build_object('sub', r.uid, 'role', 'authenticated')::text, true);
      EXECUTE 'SET LOCAL ROLE authenticated';
      EXECUTE 'SELECT public.copiar_metas_preventista($1, $2, $3)'
        USING v_suc, date '2027-03-01', jsonb_build_array(jsonb_build_object('origen_id', o_fact, 'valor_objetivo', 1));
      EXECUTE 'RESET ROLE';
      v_fallas := v_fallas || (r.caso || ': pudo copiar');
    EXCEPTION WHEN insufficient_privilege THEN NULL;
      WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_err = MESSAGE_TEXT;
        v_fallas := v_fallas || (r.caso || ': no lo rechazó por permiso (' || v_err || ')');
    END;
  END LOOP;

  -- 7 · La función nace cerrada.
  IF to_regprocedure('public.copiar_metas_preventista(bigint,date,jsonb)') IS NULL THEN
    v_fallas := v_fallas || '7.1 la función no existe'::text;
  ELSE
    IF has_function_privilege('anon', 'public.copiar_metas_preventista(bigint,date,jsonb)', 'EXECUTE') THEN
      v_fallas := v_fallas || '7.1 anon puede ejecutarla'::text;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'public.copiar_metas_preventista(bigint,date,jsonb)'::regprocedure
                      AND array_to_string(proconfig, ';') ~ 'search_path=public, pg_temp') THEN
      v_fallas := v_fallas || '7.2 el search_path no termina en pg_temp'::text;
    END IF;
  END IF;

  IF cardinality(v_fallas) = 0 THEN
    RAISE EXCEPTION 'ENSAYO OK: copiar metas';
  END IF;
  RAISE EXCEPTION E'ENSAYO FALLÓ (%):\n  - %', cardinality(v_fallas), array_to_string(v_fallas, E'\n  - ');
END
$ensayo$;
