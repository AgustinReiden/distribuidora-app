-- Ensayo de #1816 (F6): verificar_duplicado_cliente sólo para quien da de alta o edita clientes,
-- con un tope de consultas por hora, y el aviso a administración por quien llama.
--
-- Decisión del dueño del 19/12 («Roles + tope por hora»):
--   (a) La usa sólo quien puede dar de alta o editar clientes: es_preventista() (preventista,
--       encargado y admin; la policy de alta y la de edición de clientes piden lo mismo). El resto
--       (chofer, depósito) recibe 42501.
--   (b) Un no-admin (el encargado incluido) tiene un tope de 60 consultas por hora (ventana
--       corrida de 60 minutos), y cuentan todas las que contestaron, encuentren o no un vecino;
--       las rechazadas por el tope no cuentan (pasada la hora vuelve a andar). Pasado el tope, la llamada no
--       contesta nada del vecino: vuelve {bloquea: true, motivo: 'tope', mensaje: '…hora…'} sin
--       distancia ni cliente (no es un error, para que quede registrada: un RAISE la desharía).
--       Cada llamada queda en `verificar_duplicado_consultas` (usuario_id, sucursal_id,
--       created_at, rechazada), tabla sólo de server: RLS, sin privilegios para authenticated ni
--       anon; las rechazadas, hasta 2 × tope filas por hora. Lo de más de 7 días se borra solo
--       (en la misma RPC o en purgar_retencion()).
--   (c) El aviso a administración sale para todo no-admin que toca un cliente que no puede operar,
--       y se deduplica por quien llama + cliente + día argentino (antes, por cliente y 24 horas:
--       el segundo preventista que chocaba con el mismo cliente no quedaba anotado).
--
-- Un único DO que arma sus propios datos (usuarios de la sucursal 1 y un cliente K asignado a P2)
-- y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre la
-- base de CI sin datos (pide las sucursales 1 y 2 activas). Usa el día argentino
-- (`_tablero_hoy()`), nunca CURRENT_DATE.
--
-- [F] falla sin la migración y pasa con ella; [R] pasa antes y después.
--
-- Roles (a). La sonda va a 5 m de K (avisa).
--   G1 · [F] un chofer: 42501.
--   G2 · [F] el depósito: 42501.
--   G3 · [R] un preventista: contesta (avisa).
--   G4 · [R] el encargado y el admin: contestan, con K entero.
-- Aviso (c). AV(u) = avisos 'cliente_duplicado_oculto' de K disparados por u (payload usuario_id
-- o preventista_id).
--   V1 · [R] P1 (no tiene a K): aviso_admin true y AV(P1) > 0.
--   V2 · [R] P1 otra vez el mismo día: AV(P1) no crece.
--   V3 · [F] P3, otro preventista sin K, el mismo día: aviso_admin true y AV(P3) > 0.
--   V4 · [F] P4 tenía un aviso de K de AYER (día argentino, hace menos de 24 h): hoy avisa otra vez.
--   V5 · [R] P2, que tiene a K: aviso_admin false y AV(P2) = 0.
--   V6 · [R] el encargado: aviso_admin false y AV(E1) = 0.
-- Tope (b). La sonda va a un punto sin clientes (vuelve temprano: igual cuenta).
--   T1 · [F] P5 hace 60 llamadas: todas contestan normal; la 61 vuelve bloquea, motivo 'tope' y un
--        mensaje que dice «hora», sin distancia ni cliente.
--   T1e · [F] lo mismo con E2, un encargado: el tope le rige igual (no lo exime ser encargado).
--   T2 · [F] queda registrado: P5 tiene 61 filas en verificar_duplicado_consultas y una rechazada.
--   T2b · [F] P5 insiste 100 veces más: todas vuelven por tope y sus filas de la hora no pasan de
--        120 (2 × tope), 60 de ellas rechazadas.
--   T6 · [F] pasada la hora vuelve a andar aunque haya rechazadas en el medio: las 60 que
--        contestaron se corren a hace 61 minutos y quedan las 60 rechazadas de la hora; la
--        llamada siguiente contesta normal.
--   T3 · [R] el admin hace 61 llamadas: todas contestan normal (sin tope).
--   T4 · [F] la tabla es de server: RLS activa, sin SELECT/INSERT/UPDATE/DELETE para authenticated
--        ni anon.
--   T5 · [F] se acota sola: una fila de P5 de hace 8 días ya no está después de una llamada (o de
--        purgar_retencion()).
--
-- En la fase 2 hay que actualizar D1, D2, D4 y D7 de scripts/test-rpcs-sucursal-1799.sql (el chofer
-- y el depósito pasan a 42501), C3 de test-cartera-chofer-y-asignacion-1182-1183.sql (el chofer
-- que reparte) y A2 de test-aviso-admin-1189.sql si mira la dedupe por cliente.
--
--   psql "$DATABASE_URL" -1 -f scripts/test-duplicado-roles-tope-1816.sql

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'DT ' || left(gen_random_uuid()::text, 8);
  v_lat    numeric := -10.1816;
  v_lng    numeric := -50.1816;
  v_lat5   numeric := -10.1816 + 5 / 111320.0;
  v_lejos  numeric := -11.1816;                 -- sin clientes: la RPC vuelve temprano
  v_e1     uuid := gen_random_uuid();   -- encargado de la 1
  v_t1     uuid := gen_random_uuid();   -- chofer de la 1
  v_dp     uuid := gen_random_uuid();   -- depósito de la 1
  v_p1     uuid := gen_random_uuid();   -- preventista sin K
  v_p2     uuid := gen_random_uuid();   -- preventista dueño de K
  v_p3     uuid := gen_random_uuid();   -- otro preventista sin K
  v_p4     uuid := gen_random_uuid();   -- preventista con un aviso de ayer
  v_p5     uuid := gen_random_uuid();   -- preventista del tope
  v_ad     uuid := gen_random_uuid();   -- admin de la 1
  v_e2     uuid := gen_random_uuid();   -- encargado del tope
  v_k      bigint;
  v_txt    text;
  v_j      jsonb;
  v_n      integer;
  v_m      integer;
  v_i      integer;
  v_malas  text[];
  v_tabla  regclass;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  IF (SELECT count(*) FROM sucursales WHERE id IN (1, 2) AND activa) <> 2 THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · sin fixtures: hacen falta las sucursales 1 y 2 activas';
  END IF;

  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'dt-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_e1, 'encargado', 'E1'), (v_t1, 'transportista', 'T1'), (v_dp, 'deposito', 'DP'),
                 (v_p1, 'preventista', 'P1'), (v_p2, 'preventista', 'P2'), (v_p3, 'preventista', 'P3'),
                 (v_p4, 'preventista', 'P4'), (v_p5, 'preventista', 'P5'), (v_ad, 'admin', 'AD'),
                 (v_e2, 'encargado', 'E2')) AS u(id, rol, que);

  -- ------------------------------------------------------------- cliente K ---
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id, latitud, longitud)
  VALUES (v_tag || ' K', v_tag || ' K', 'Pasaje Ensayo Tope 1816', 1, v_lat, v_lng) RETURNING id INTO v_k;
  INSERT INTO cliente_preventistas (cliente_id, preventista_id) VALUES (v_k, v_p2);

  -- ---------------------------------------------------------------- helpers -
  CREATE OR REPLACE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims',
                       CASE WHEN p_uid IS NULL THEN ''
                            ELSE json_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
    PERFORM set_config('request.headers',
                       CASE WHEN p_suc IS NULL THEN '' ELSE json_build_object('x-sucursal-id', p_suc::text)::text END, true);
    IF p_uid IS NULL THEN
      EXECUTE 'RESET ROLE';
    ELSE
      EXECUTE 'SET LOCAL ROLE authenticated';
    END IF;
  END $f$;
  -- La respuesta de verificar_duplicado_cliente como p_uid parado en la 1, o 'ERR ' con el
  -- SQLSTATE y el mensaje.
  CREATE OR REPLACE FUNCTION pg_temp.dup(p_uid uuid, p_lat numeric, p_lng numeric) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM pg_temp.como(p_uid, 1);
    BEGIN
      EXECUTE format('SELECT public.verificar_duplicado_cliente(%s, %s, NULL, NULL)::text', p_lat, p_lng) INTO v;
    EXCEPTION WHEN OTHERS THEN
      v := 'ERR ' || SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL, NULL);
    RETURN v;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.av(p_uid uuid, p_cli bigint) RETURNS integer LANGUAGE sql AS $f$
    SELECT count(*)::integer FROM public.notificaciones n
     WHERE n.tipo = 'cliente_duplicado_oculto' AND n.entidad_id = p_cli
       AND COALESCE(n.payload->>'usuario_id', n.payload->>'preventista_id') = p_uid::text;
  $f$;
  -- Una respuesta normal del guard (no un error ni un rechazo por tope).
  CREATE OR REPLACE FUNCTION pg_temp.normal(p_txt text) RETURNS boolean LANGUAGE sql AS $f$
    SELECT CASE WHEN p_txt IS NULL OR p_txt ~ '^ERR ' THEN false
                ELSE (p_txt::jsonb->>'motivo') IS DISTINCT FROM 'tope'
                     AND (p_txt::jsonb ? 'bloquea') AND (p_txt::jsonb ? 'avisa') END;
  $f$;

  -- ------------------------------------------------------------------- G1 ---
  v_txt := pg_temp.dup(v_t1, v_lat5, v_lng);
  IF v_txt !~ '^ERR 42501 ' THEN
    v_fallas := v_fallas || ('G1 · el chofer no recibe 42501: ' || v_txt);
  END IF;
  -- ------------------------------------------------------------------- G2 ---
  v_txt := pg_temp.dup(v_dp, v_lat5, v_lng);
  IF v_txt !~ '^ERR 42501 ' THEN
    v_fallas := v_fallas || ('G2 · el depósito no recibe 42501: ' || v_txt);
  END IF;
  -- ------------------------------------------------------------------- G4 ---
  v_txt := pg_temp.dup(v_e1, v_lat5, v_lng);
  IF NOT pg_temp.normal(v_txt) OR (v_txt::jsonb->'cliente_visible'->>'id')::bigint IS DISTINCT FROM v_k THEN
    v_fallas := v_fallas || ('G4 · el encargado: ' || v_txt);
  END IF;
  v_txt := pg_temp.dup(v_ad, v_lat5, v_lng);
  IF NOT pg_temp.normal(v_txt) OR (v_txt::jsonb->'cliente_visible'->>'id')::bigint IS DISTINCT FROM v_k THEN
    v_fallas := v_fallas || ('G4 · el admin: ' || v_txt);
  END IF;

  -- -------------------------------------------------------------- G3 y V1 ---
  v_txt := pg_temp.dup(v_p1, v_lat5, v_lng);
  IF NOT pg_temp.normal(v_txt) OR (v_txt::jsonb->>'avisa')::boolean IS NOT TRUE THEN
    v_fallas := v_fallas || ('G3 · el preventista: ' || v_txt);
  END IF;
  v_n := pg_temp.av(v_p1, v_k);
  IF NOT pg_temp.normal(v_txt) OR (v_txt::jsonb->>'aviso_admin')::boolean IS NOT TRUE OR v_n = 0 THEN
    v_fallas := v_fallas || format('V1 · P1 sin K: aviso_admin y %s avisos: %s', v_n, v_txt);
  END IF;
  -- ------------------------------------------------------------------- V2 ---
  v_txt := pg_temp.dup(v_p1, v_lat5, v_lng);
  v_m := pg_temp.av(v_p1, v_k);
  IF NOT pg_temp.normal(v_txt) OR (v_txt::jsonb->>'aviso_admin')::boolean IS NOT TRUE OR v_m <> v_n THEN
    v_fallas := v_fallas || format('V2 · P1 otra vez el mismo día: %s avisos antes, %s después: %s', v_n, v_m, v_txt);
  END IF;
  -- ------------------------------------------------------------------- V3 ---
  v_txt := pg_temp.dup(v_p3, v_lat5, v_lng);
  v_n := pg_temp.av(v_p3, v_k);
  IF NOT pg_temp.normal(v_txt) OR (v_txt::jsonb->>'aviso_admin')::boolean IS NOT TRUE OR v_n = 0 THEN
    v_fallas := v_fallas || format('V3 · P3, otro preventista sin K, el mismo día: %s avisos suyos: %s', v_n, v_txt);
  END IF;
  -- ------------------------------------------------------------------- V4 ---
  -- Un aviso de P4 sobre K del último segundo de AYER (día argentino): a menos de 24 horas salvo en
  -- el último segundo del día. Con las dos claves de quien llama, la de antes y la nueva.
  INSERT INTO notificaciones (usuario_id, sucursal_id, tipo, titulo, mensaje, entidad_tipo, entidad_id, payload, created_at)
  VALUES (v_e1, 1, 'cliente_duplicado_oculto', 'ensayo 1816', 'ensayo 1816', 'cliente', v_k,
          jsonb_build_object('preventista_id', v_p4, 'usuario_id', v_p4),
          (v_hoy::timestamp AT TIME ZONE 'America/Argentina/Tucuman') - interval '1 second');
  v_n := pg_temp.av(v_p4, v_k);
  v_txt := pg_temp.dup(v_p4, v_lat5, v_lng);
  v_m := pg_temp.av(v_p4, v_k);
  IF NOT pg_temp.normal(v_txt) OR v_m <= v_n THEN
    v_fallas := v_fallas || format('V4 · P4 con un aviso de ayer: %s avisos antes, %s después: %s', v_n, v_m, v_txt);
  END IF;
  -- ------------------------------------------------------------------- V5 ---
  v_txt := pg_temp.dup(v_p2, v_lat5, v_lng);
  v_n := pg_temp.av(v_p2, v_k);
  IF NOT pg_temp.normal(v_txt) OR (v_txt::jsonb->>'aviso_admin')::boolean IS NOT FALSE OR v_n <> 0 THEN
    v_fallas := v_fallas || format('V5 · P2, dueño de K: %s avisos: %s', v_n, v_txt);
  END IF;
  -- ------------------------------------------------------------------- V6 ---
  v_txt := pg_temp.dup(v_e1, v_lat5, v_lng);
  v_n := pg_temp.av(v_e1, v_k);
  IF NOT pg_temp.normal(v_txt) OR (v_txt::jsonb->>'aviso_admin')::boolean IS NOT FALSE OR v_n <> 0 THEN
    v_fallas := v_fallas || format('V6 · el encargado: %s avisos: %s', v_n, v_txt);
  END IF;

  -- ------------------------------------------------------------------- T1 ---
  v_malas := '{}';
  FOR v_i IN 1..60 LOOP
    v_txt := pg_temp.dup(v_p5, v_lejos, v_lng);
    IF NOT pg_temp.normal(v_txt) THEN
      v_malas := v_malas || format('#%s %s', v_i, left(v_txt, 120));
    END IF;
  END LOOP;
  IF cardinality(v_malas) > 0 THEN
    v_fallas := v_fallas || ('T1 · P5 dentro del tope: ' || array_to_string(v_malas[1:3], ' / '));
  END IF;
  v_txt := pg_temp.dup(v_p5, v_lejos, v_lng);
  IF v_txt ~ '^ERR ' THEN
    v_fallas := v_fallas || ('T1 · la llamada 61 de P5 da error (no quedaría registrada): ' || v_txt);
  ELSE
    v_j := v_txt::jsonb;
    IF (v_j->>'bloquea')::boolean IS NOT TRUE OR v_j->>'motivo' IS DISTINCT FROM 'tope'
       OR COALESCE(v_j->>'mensaje', '') !~* 'hora'
       OR jsonb_typeof(v_j->'cliente_visible') IS DISTINCT FROM 'null' AND v_j ? 'cliente_visible'
       OR jsonb_typeof(v_j->'distancia_m') IS DISTINCT FROM 'null' AND v_j ? 'distancia_m' THEN
      v_fallas := v_fallas || ('T1 · la llamada 61 de P5 no es el rechazo por tope: ' || v_txt);
    END IF;
  END IF;

  -- ------------------------------------------------------------------ T1e ---
  v_malas := '{}';
  FOR v_i IN 1..60 LOOP
    v_txt := pg_temp.dup(v_e2, v_lejos, v_lng);
    IF NOT pg_temp.normal(v_txt) THEN
      v_malas := v_malas || format('#%s %s', v_i, left(v_txt, 120));
    END IF;
  END LOOP;
  IF cardinality(v_malas) > 0 THEN
    v_fallas := v_fallas || ('T1e · E2 dentro del tope: ' || array_to_string(v_malas[1:3], ' / '));
  END IF;
  v_txt := pg_temp.dup(v_e2, v_lejos, v_lng);
  IF (CASE WHEN v_txt IS NULL OR v_txt ~ '^ERR ' THEN true
           ELSE (v_txt::jsonb->>'bloquea')::boolean IS NOT TRUE OR v_txt::jsonb->>'motivo' IS DISTINCT FROM 'tope' END) THEN
    v_fallas := v_fallas || ('T1e · la llamada 61 del encargado no es el rechazo por tope: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- T2 ---
  v_tabla := to_regclass('public.verificar_duplicado_consultas');
  IF v_tabla IS NULL THEN
    v_fallas := v_fallas || 'T2 · no existe public.verificar_duplicado_consultas'::text;
  ELSE
    EXECUTE 'SELECT count(*), count(*) FILTER (WHERE rechazada) FROM public.verificar_duplicado_consultas WHERE usuario_id = $1'
      INTO v_n, v_m USING v_p5;
    IF v_n <> 61 OR v_m <> 1 THEN
      v_fallas := v_fallas || format('T2 · P5 tiene %s consultas registradas y %s rechazadas (se esperaban 61 y 1)', v_n, v_m);
    END IF;
  END IF;

  -- ------------------------------------------------------------------ T2b ---
  v_malas := '{}';
  FOR v_i IN 1..100 LOOP
    v_txt := pg_temp.dup(v_p5, v_lejos, v_lng);
    IF (CASE WHEN v_txt IS NULL OR v_txt ~ '^ERR ' THEN true
             ELSE v_txt::jsonb->>'motivo' IS DISTINCT FROM 'tope' END) THEN
      v_malas := v_malas || format('#%s %s', v_i, left(v_txt, 120));
    END IF;
  END LOOP;
  IF cardinality(v_malas) > 0 THEN
    v_fallas := v_fallas || ('T2b · P5 insistiendo no vuelve por tope: ' || array_to_string(v_malas[1:3], ' / '));
  END IF;
  IF v_tabla IS NOT NULL THEN
    EXECUTE 'SELECT count(*), count(*) FILTER (WHERE rechazada) FROM public.verificar_duplicado_consultas
              WHERE usuario_id = $1 AND created_at > now() - interval ''1 hour'''
      INTO v_n, v_m USING v_p5;
    IF v_n <> 120 OR v_m <> 60 THEN
      v_fallas := v_fallas || format('T2b · P5 tiene %s filas en la hora y %s rechazadas (se esperaban 120 y 60)', v_n, v_m);
    END IF;
  END IF;

  -- ------------------------------------------------------------------- T6 ---
  IF v_tabla IS NOT NULL THEN
    EXECUTE 'UPDATE public.verificar_duplicado_consultas SET created_at = now() - interval ''61 minutes''
              WHERE usuario_id = $1 AND NOT rechazada' USING v_p5;
    v_txt := pg_temp.dup(v_p5, v_lejos, v_lng);
    IF NOT pg_temp.normal(v_txt) THEN
      v_fallas := v_fallas || ('T6 · pasada la hora, con 60 rechazadas en el medio, P5 sigue trabado: ' || v_txt);
    END IF;
  ELSE
    v_fallas := v_fallas || 'T6 · sin tabla que mirar'::text;
  END IF;

  -- ------------------------------------------------------------------- T3 ---
  v_malas := '{}';
  FOR v_i IN 1..61 LOOP
    v_txt := pg_temp.dup(v_ad, v_lejos, v_lng);
    IF NOT pg_temp.normal(v_txt) THEN
      v_malas := v_malas || format('#%s %s', v_i, left(v_txt, 120));
    END IF;
  END LOOP;
  IF cardinality(v_malas) > 0 THEN
    v_fallas := v_fallas || ('T3 · el admin tiene tope: ' || array_to_string(v_malas[1:3], ' / '));
  END IF;

  -- ------------------------------------------------------------------- T4 ---
  IF v_tabla IS NOT NULL THEN
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = v_tabla) THEN
      v_fallas := v_fallas || 'T4 · verificar_duplicado_consultas sin RLS'::text;
    END IF;
    SELECT array_agg(r || ' ' || p) INTO v_malas
      FROM unnest(ARRAY['authenticated', 'anon']) r, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
     WHERE has_table_privilege(r, v_tabla, p);
    IF v_malas IS NOT NULL THEN
      v_fallas := v_fallas || ('T4 · verificar_duplicado_consultas con privilegios REST: ' || array_to_string(v_malas, ', '));
    END IF;
  ELSE
    v_fallas := v_fallas || 'T4 · sin tabla que mirar'::text;
  END IF;

  -- ------------------------------------------------------------------- T5 ---
  IF v_tabla IS NOT NULL THEN
    EXECUTE 'INSERT INTO public.verificar_duplicado_consultas (usuario_id, sucursal_id, created_at, rechazada)
             VALUES ($1, 1, now() - interval ''8 days'', false)' USING v_p5;
    v_txt := pg_temp.dup(v_p5, v_lejos, v_lng);
    EXECUTE 'SELECT count(*) FROM public.verificar_duplicado_consultas WHERE usuario_id = $1 AND created_at < now() - interval ''7 days'''
      INTO v_n USING v_p5;
    IF v_n > 0 THEN
      BEGIN
        PERFORM public.purgar_retencion();
      EXCEPTION WHEN OTHERS THEN
        NULL;   -- si no purga por ahí, el conteo de abajo lo dice
      END;
      EXECUTE 'SELECT count(*) FROM public.verificar_duplicado_consultas WHERE usuario_id = $1 AND created_at < now() - interval ''7 days'''
        INTO v_n USING v_p5;
    END IF;
    IF v_n > 0 THEN
      v_fallas := v_fallas || 'T5 · la consulta de hace 8 días sigue (ni la RPC ni purgar_retencion la borran)'::text;
    END IF;
  ELSE
    v_fallas := v_fallas || 'T5 · sin tabla que mirar'::text;
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · G1 G2 G3 G4 V1 V2 V3 V4 V5 V6 T1 T1e T2 T2b T6 T3 T4 T5 (hoy %s)', v_hoy);
 END;
END
$ensayo$;
