-- Ensayo de la migración 602_hardening_rpcs_sucursal (#1799, H2: las RPCs que cruzaban de
-- sucursal).
--
-- Un único DO que arma sus propios datos (usuarios de las sucursales 1 y 2, clientes, pedidos,
-- un encuadre y empleados) y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no
-- deja rastro. Corre sobre la base de CI sin datos (pide las sucursales 1 y 2 activas). Usa el
-- día argentino (`_tablero_hoy()`), nunca CURRENT_DATE.
--
-- [F] falla sin la migración y pasa con ella; [R] pasa antes y después (el que tiene que poder,
-- puede igual que antes).
--
-- verificar_duplicado_cliente. K es un cliente de la 1, asignado a P2, en un punto; la sonda va
-- a 5 m (avisa) o a su misma dirección (bloquea).
--   D1 · un chofer de la 1 que no lo reparte: 42501 (#1816, decisión del dueño del 19/12: la
--        usa sólo quien da de alta o edita clientes).
--   D2 · el depósito: 42501 (#1816).
--   D3 · [F] un preventista al que no está asignado: sin identidad (ya era así) y la distancia
--        fija (antes, la exacta).
--   D4 · [R] un preventista al que no está asignado, con la misma dirección: bloquea por
--        dirección, sin identidad; y en el mismo punto (con otra dirección): bloquea por punto,
--        distancia 0, sin identidad. (Era [F] con el depósito, que desde #1816 recibe 42501: ver
--        D4b.)
--   D4b · el depósito con la misma dirección: 42501 (#1816).
--   D5 · [R] el encargado: lo ve entero, con la distancia exacta.
--   D6 · [R] P2, que lo tiene asignado: lo ve, con la distancia exacta.
--   D7 · [R] un preventista con el extra de chofer que le reparte un pedido: lo ve (la regla de
--        reparto de _cliente_visible). (Era un chofer de rol base, que desde #1816 recibe 42501:
--        ver D7b.)
--   D7b · el chofer de rol base que le reparte un pedido: 42501 (#1816).
-- aplicar_orden_ruta y aplicar_ordenes_rutas, como el encargado de la 1.
--   R1 · [F] la ruta a nombre de un chofer de la 2: 42501 con «ese usuario», sin su nombre.
--   R2 · [R] la ruta a nombre de un preventista de la 1: 42501 con su nombre.
--   R3 · [F] el armado con el chofer de la 2: en `fallidas`, con `nombre` null y sin su nombre en
--        el mensaje.
--   R4 · [R] el armado con el preventista de la 1: en `fallidas` con su nombre.
--   R5 · [F] la ruta de un chofer de la 1 con un pedido de la 2: 22023 y no queda nada.
--   R6 · [F] el armado con un pedido de la 2: 22023 y no queda nada.
--   R7 · [R] la ruta del chofer de la 1 con dos pedidos de la 1: se arma con sus dos paradas.
--   R8 · [R] el armado con un pedido que ya no existe: no corta todo con el rechazo de otra
--        sucursal (sigue como antes; lo que haga queda deshecho).
-- Alícuotas de impuestos internos.
--   A1 · [F] un admin sólo de la 1 no cambia una alícuota (42501).
--   A2 · [F] ni cancela una programada (42501), y la alícuota sigue.
--   A3 · [R] un admin de todas las sucursales la cambia (programada a 10 días).
--   A4 · [R] y la cancela.
-- Auditorías globales.
--   AU1 · [F] auditoria_integridad() y auditoria_sucursal_cruzada() no tienen EXECUTE para
--         authenticated (ni anon), y un admin de todas las sucursales que las llama recibe 42501.
--   AU2 · [R] service_role las sigue ejecutando.
-- guardar_empleado, como un admin sólo de la 1.
--   E1 · [F] con un cliente de la 2 vinculado a un empleado de la 2: «El cliente tiene que ser de
--        la sucursal del empleado», no «ya está vinculada».
--   E2 · [F] con un usuario de la 2 vinculado a ese empleado: «Ese usuario no tiene asignada la
--        sucursal del empleado», no «ya está vinculado».
--   E3 · [R] con un cliente de la 1 vinculado a un empleado de la 1: «ya está vinculada».
--   E4 · [R] con un cliente de la 1 libre y su arreglo: da de alta al empleado.
--
--   psql "$DATABASE_URL" -1 -f scripts/test-rpcs-sucursal-1799.sql

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'RS ' || left(gen_random_uuid()::text, 8);
  v_dir    text := 'Pasaje Ensayo Hardening Dos 1799';
  v_lat    numeric := -10.1799;
  v_lng    numeric := -50.1799;
  v_lat5   numeric := -10.1799 + 5 / 111320.0;
  v_e1     uuid := gen_random_uuid();   -- encargado de la 1
  v_t1     uuid := gen_random_uuid();   -- chofer de la 1
  v_t1b    uuid := gen_random_uuid();   -- chofer de la 1 que le reparte a K
  v_pxt    uuid := gen_random_uuid();   -- preventista de la 1 con el extra de chofer, que le reparte a K
  v_dp     uuid := gen_random_uuid();   -- depósito de la 1
  v_p1     uuid := gen_random_uuid();   -- preventista de la 1
  v_p2     uuid := gen_random_uuid();   -- preventista de la 1, dueño de K
  v_x      uuid := gen_random_uuid();   -- chofer de la 2
  v_u2     uuid := gen_random_uuid();   -- preventista de la 2 (vinculado a un empleado de la 2)
  v_ad1    uuid := gen_random_uuid();   -- admin sólo de la 1
  v_adt    uuid := gen_random_uuid();   -- admin de todas las sucursales activas
  v_k      bigint;
  v_k_cod  integer;
  v_kr     bigint;
  v_k2     bigint;
  v_c1     bigint;
  v_c1b    bigint;
  v_p      bigint[] := '{}';
  v_q      bigint;
  v_id     bigint;
  v_enc    bigint;
  v_ali    bigint;
  v_rid    bigint;
  v_txt    text;
  v_j      jsonb;
  v_n      integer;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  IF (SELECT count(*) FROM sucursales WHERE id IN (1, 2) AND activa) <> 2 THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · sin fixtures: hacen falta las sucursales 1 y 2 activas';
  END IF;

  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'rs-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', u.suc),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_e1, 'encargado', 1, 'E1'), (v_t1, 'transportista', 1, 'T1'), (v_t1b, 'transportista', 1, 'T1b'),
                 (v_dp, 'deposito', 1, 'DP'), (v_p1, 'preventista', 1, 'P1'), (v_p2, 'preventista', 1, 'P2'),
                 (v_pxt, 'preventista', 1, 'PXT'),
                 (v_x, 'transportista', 2, 'X'), (v_u2, 'preventista', 2, 'U2'),
                 (v_ad1, 'admin', 1, 'AD1'), (v_adt, 'admin', 1, 'ADT')) AS u(id, rol, suc, que);
  INSERT INTO usuario_sucursales (usuario_id, sucursal_id, es_default)
  SELECT v_adt, s.id, false FROM sucursales s WHERE s.activa AND s.id <> 1;
  INSERT INTO perfil_roles (usuario_id, sucursal_id, rol) VALUES (v_pxt, 1, 'transportista');

  -- ------------------------------------------------------- clientes y pedidos ---
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id, latitud, longitud)
  VALUES (v_tag || ' K', v_tag || ' K', v_dir, 1, v_lat, v_lng) RETURNING id, codigo INTO v_k, v_k_cod;
  INSERT INTO cliente_preventistas (cliente_id, preventista_id) VALUES (v_k, v_p2);
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_k, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e1, v_e1, 1, v_t1b);
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_k, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e1, v_e1, 1, v_pxt);

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' KR', v_tag || ' KR', 'Calle RS 1', 1) RETURNING id INTO v_kr;
  FOR v_n IN 1..2 LOOP
    INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id)
    VALUES (v_kr, v_hoy, 'pendiente', 1000, 0, 'pendiente', 'app', v_e1, v_e1, 1) RETURNING id INTO v_id;
    v_p := v_p || v_id;
  END LOOP;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' K2', v_tag || ' K2', 'Calle RS 2', 2) RETURNING id INTO v_k2;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id)
  VALUES (v_k2, v_hoy, 'pendiente', 1000, 0, 'pendiente', 'app', v_x, v_x, 2) RETURNING id INTO v_q;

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
  -- El valor de p_sql como p_uid parado en p_suc, o 'ERR ' con el SQLSTATE y el mensaje (lo que
  -- escribió se deshace).
  CREATE OR REPLACE FUNCTION pg_temp.rv(p_uid uuid, p_suc bigint, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM pg_temp.como(p_uid, p_suc);
    BEGIN
      EXECUTE p_sql INTO v;
    EXCEPTION WHEN OTHERS THEN
      v := 'ERR ' || SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL, NULL);
    RETURN v;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.dup(p_lat numeric, p_lng numeric, p_dir text) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.verificar_duplicado_cliente(%s, %s, %L, NULL)::text',
                  COALESCE(p_lat::text, 'NULL'), COALESCE(p_lng::text, 'NULL'), p_dir);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.ruta(p_chofer uuid, p_pedidos bigint[], p_f date) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.aplicar_orden_ruta(%L::uuid, %L::jsonb, NULL, NULL, NULL, %L::date)::text',
                  p_chofer,
                  (SELECT jsonb_agg(jsonb_build_object('pedido_id', x.id, 'orden_entrega', x.n) ORDER BY x.n)
                     FROM unnest(p_pedidos) WITH ORDINALITY AS x(id, n)),
                  p_f);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.rutas(p_chofer uuid, p_pedidos bigint[], p_f date) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.aplicar_ordenes_rutas(%L::jsonb, %L::date, NULL)::text',
                  jsonb_build_array(jsonb_build_object(
                    'transportista_id', p_chofer,
                    'pedidos', (SELECT jsonb_agg(jsonb_build_object('pedido_id', x.id, 'orden_entrega', x.n) ORDER BY x.n)
                                  FROM unnest(p_pedidos) WITH ORDINALITY AS x(id, n)),
                    'distancia', 1000, 'duracion', 600, 'polylines', NULL)),
                  p_f);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.ruta_de(p_chofer uuid, p_f date) RETURNS bigint LANGUAGE sql AS $f$
    SELECT id FROM public.recorridos
     WHERE transportista_id = p_chofer AND fecha = p_f AND estado = 'en_curso'
     ORDER BY id DESC LIMIT 1;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.empleado(p_extra jsonb) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.guardar_empleado(%L::jsonb)::text',
                  jsonb_build_object('nombre', 'Empleado ensayo RS', 'puesto', 'otro', 'sucursal_id', 1,
                                     'arreglo', jsonb_build_object('vigente_desde', public._tablero_hoy(),
                                                                   'sueldo', 1000, 'frecuencia', 'mensual',
                                                                   'comisiona', false)) || p_extra);
  $f$;

  -- ------------------------------------------------------------------- D1 ---
  v_txt := pg_temp.rv(v_t1, 1, pg_temp.dup(v_lat5, v_lng, NULL));
  IF v_txt !~ '^ERR 42501 ' THEN
    v_fallas := v_fallas || ('D1 · el chofer que no lo ve no recibe 42501: ' || v_txt);
  END IF;
  -- ------------------------------------------------------------------- D2 ---
  v_txt := pg_temp.rv(v_dp, 1, pg_temp.dup(v_lat5, v_lng, NULL));
  IF v_txt !~ '^ERR 42501 ' THEN
    v_fallas := v_fallas || ('D2 · el depósito no recibe 42501: ' || v_txt);
  END IF;
  -- ------------------------------------------------------------------- D3 ---
  v_txt := pg_temp.rv(v_p1, 1, pg_temp.dup(v_lat5, v_lng, NULL));
  IF v_txt ~ '^ERR ' OR (v_txt::jsonb->>'avisa')::boolean IS NOT TRUE
     OR jsonb_typeof(v_txt::jsonb->'cliente_visible') IS DISTINCT FROM 'null'
     OR (v_txt::jsonb->>'distancia_m')::numeric IS DISTINCT FROM 30
     OR (v_txt::jsonb->>'aviso_admin')::boolean IS NOT TRUE THEN
    v_fallas := v_fallas || ('D3 · el preventista que no lo tiene: ' || v_txt);
  END IF;
  -- ------------------------------------------------------------------- D4 ---
  v_txt := pg_temp.rv(v_p1, 1, pg_temp.dup(NULL, NULL, v_dir));
  IF v_txt ~ '^ERR ' OR (v_txt::jsonb->>'bloquea')::boolean IS NOT TRUE
     OR v_txt::jsonb->>'motivo' IS DISTINCT FROM 'direccion'
     OR jsonb_typeof(v_txt::jsonb->'cliente_visible') IS DISTINCT FROM 'null' THEN
    v_fallas := v_fallas || ('D4 · el preventista que no lo tiene, con la misma dirección: ' || v_txt);
  END IF;
  v_txt := pg_temp.rv(v_p1, 1, pg_temp.dup(v_lat, v_lng, 'Otra Calle Ensayo 55'));
  IF v_txt ~ '^ERR ' OR (v_txt::jsonb->>'bloquea')::boolean IS NOT TRUE
     OR v_txt::jsonb->>'motivo' IS DISTINCT FROM 'punto'
     OR jsonb_typeof(v_txt::jsonb->'cliente_visible') IS DISTINCT FROM 'null'
     OR (v_txt::jsonb->>'distancia_m')::numeric IS DISTINCT FROM 0 THEN
    v_fallas := v_fallas || ('D4 · el preventista que no lo tiene, en el mismo punto: ' || v_txt);
  END IF;
  -- ------------------------------------------------------------------ D4b ---
  v_txt := pg_temp.rv(v_dp, 1, pg_temp.dup(NULL, NULL, v_dir));
  IF v_txt !~ '^ERR 42501 ' THEN
    v_fallas := v_fallas || ('D4b · el depósito con la misma dirección no recibe 42501: ' || v_txt);
  END IF;
  -- ------------------------------------------------------------------- D5 ---
  v_txt := pg_temp.rv(v_e1, 1, pg_temp.dup(v_lat5, v_lng, NULL));
  IF v_txt ~ '^ERR '
     OR (v_txt::jsonb->'cliente_visible'->>'id')::bigint IS DISTINCT FROM v_k
     OR (v_txt::jsonb->'cliente_visible'->>'codigo')::integer IS DISTINCT FROM v_k_cod
     OR v_txt::jsonb->'cliente_visible'->>'nombre' IS DISTINCT FROM (v_tag || ' K')
     OR (v_txt::jsonb->'cliente_visible'->>'activo')::boolean IS NOT TRUE
     OR (v_txt::jsonb->>'distancia_m')::numeric NOT BETWEEN 4.9 AND 5.1 THEN
    v_fallas := v_fallas || ('D5 · el encargado: ' || v_txt);
  END IF;
  -- ------------------------------------------------------------------- D6 ---
  v_txt := pg_temp.rv(v_p2, 1, pg_temp.dup(v_lat5, v_lng, NULL));
  IF v_txt ~ '^ERR '
     OR (v_txt::jsonb->'cliente_visible'->>'id')::bigint IS DISTINCT FROM v_k
     OR (v_txt::jsonb->>'distancia_m')::numeric NOT BETWEEN 4.9 AND 5.1
     OR (v_txt::jsonb->>'aviso_admin')::boolean IS NOT FALSE THEN
    v_fallas := v_fallas || ('D6 · el preventista dueño: ' || v_txt);
  END IF;
  -- ------------------------------------------------------------------- D7 ---
  v_txt := pg_temp.rv(v_pxt, 1, pg_temp.dup(v_lat5, v_lng, NULL));
  IF v_txt ~ '^ERR '
     OR (v_txt::jsonb->'cliente_visible'->>'id')::bigint IS DISTINCT FROM v_k
     OR (v_txt::jsonb->>'distancia_m')::numeric NOT BETWEEN 4.9 AND 5.1 THEN
    v_fallas := v_fallas || ('D7 · el preventista con el extra de chofer que le reparte: ' || v_txt);
  END IF;
  -- ------------------------------------------------------------------ D7b ---
  v_txt := pg_temp.rv(v_t1b, 1, pg_temp.dup(v_lat5, v_lng, NULL));
  IF v_txt !~ '^ERR 42501 ' THEN
    v_fallas := v_fallas || ('D7b · el chofer de rol base que le reparte no recibe 42501: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- R1 ---
  v_txt := pg_temp.rv(v_e1, 1, pg_temp.ruta(v_x, v_p[1:1], v_hoy));
  IF v_txt !~ '^ERR 42501 ' OR position('ese usuario' IN v_txt) = 0 OR position(v_tag || ' X' IN v_txt) > 0 THEN
    v_fallas := v_fallas || ('R1 · la ruta a nombre del chofer de la 2: ' || v_txt);
  END IF;
  -- ------------------------------------------------------------------- R2 ---
  v_txt := pg_temp.rv(v_e1, 1, pg_temp.ruta(v_p1, v_p[1:1], v_hoy));
  IF v_txt !~ '^ERR 42501 ' OR position(v_tag || ' P1' IN v_txt) = 0 THEN
    v_fallas := v_fallas || ('R2 · la ruta a nombre del preventista de la 1: ' || v_txt);
  END IF;
  -- ------------------------------------------------------------------- R3 ---
  v_txt := pg_temp.rv(v_e1, 1, pg_temp.rutas(v_x, v_p[1:1], v_hoy));
  IF v_txt ~ '^ERR '
     OR jsonb_array_length(v_txt::jsonb->'fallidas') <> 1
     OR jsonb_typeof(v_txt::jsonb->'fallidas'->0->'nombre') IS DISTINCT FROM 'null'
     OR position('ese usuario' IN v_txt::jsonb->'fallidas'->0->>'mensaje') = 0
     OR position(v_tag || ' X' IN v_txt) > 0 THEN
    v_fallas := v_fallas || ('R3 · el armado con el chofer de la 2: ' || v_txt);
  END IF;
  -- ------------------------------------------------------------------- R4 ---
  v_txt := pg_temp.rv(v_e1, 1, pg_temp.rutas(v_p1, v_p[1:1], v_hoy));
  IF v_txt ~ '^ERR '
     OR jsonb_array_length(v_txt::jsonb->'fallidas') <> 1
     OR v_txt::jsonb->'fallidas'->0->>'nombre' IS DISTINCT FROM (v_tag || ' P1') THEN
    v_fallas := v_fallas || ('R4 · el armado con el preventista de la 1: ' || v_txt);
  END IF;
  -- ------------------------------------------------------------------- R5 ---
  v_txt := pg_temp.rv(v_e1, 1, pg_temp.ruta(v_t1, ARRAY[v_p[1], v_q], v_hoy));
  IF v_txt !~ '^ERR 22023 '
     OR pg_temp.ruta_de(v_t1, v_hoy) IS NOT NULL
     OR (SELECT estado FROM pedidos WHERE id = v_p[1]) <> 'pendiente'
     OR (SELECT estado FROM pedidos WHERE id = v_q) <> 'pendiente' THEN
    v_fallas := v_fallas || format('R5 · la ruta con un pedido de la 2: %s (ruta %s)', v_txt, pg_temp.ruta_de(v_t1, v_hoy));
  END IF;
  -- ------------------------------------------------------------------- R6 ---
  v_txt := pg_temp.rv(v_e1, 1, pg_temp.rutas(v_t1, ARRAY[v_p[1], v_q], v_hoy));
  IF v_txt !~ '^ERR 22023 '
     OR pg_temp.ruta_de(v_t1, v_hoy) IS NOT NULL
     OR (SELECT estado FROM pedidos WHERE id = v_p[1]) <> 'pendiente' THEN
    v_fallas := v_fallas || format('R6 · el armado con un pedido de la 2: %s (ruta %s)', v_txt, pg_temp.ruta_de(v_t1, v_hoy));
  END IF;
  -- ------------------------------------------------------------------- R8 ---
  -- Lo que escriba se deshace con el ZZ0R8, así R7 arranca de cero.
  BEGIN
    v_txt := pg_temp.rv(v_e1, 1, pg_temp.rutas(v_t1,
               ARRAY[v_p[1], (SELECT COALESCE(max(id), 0) + 1000 FROM pedidos)], v_hoy));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0R8';
  EXCEPTION WHEN SQLSTATE 'ZZ0R8' THEN NULL;
  END;
  IF v_txt ~ 'no son de esta sucursal' THEN
    v_fallas := v_fallas || ('R8 · el armado con un pedido que no existe: ' || v_txt);
  END IF;
  -- ------------------------------------------------------------------- R7 ---
  v_txt := pg_temp.rv(v_e1, 1, pg_temp.ruta(v_t1, v_p, v_hoy));
  v_rid := pg_temp.ruta_de(v_t1, v_hoy);
  IF v_txt ~ '^ERR ' OR v_rid IS NULL OR v_txt IS DISTINCT FROM v_rid::text
     OR (SELECT count(*) FROM recorrido_pedidos WHERE recorrido_id = v_rid AND pedido_id = ANY(v_p)) <> 2
     OR EXISTS (SELECT 1 FROM pedidos WHERE id = ANY(v_p) AND (estado <> 'asignado' OR transportista_id IS DISTINCT FROM v_t1)) THEN
    v_fallas := v_fallas || format('R7 · la ruta del chofer de la 1: %s (ruta %s)', v_txt, v_rid);
  END IF;

  -- ------------------------------------------------------------------- A* ---
  INSERT INTO ii_encuadres (nombre) VALUES ('ZZ ensayo 1799 ' || v_tag) RETURNING id INTO v_enc;
  v_txt := pg_temp.rv(v_ad1, 1, format('SELECT public.cambiar_alicuota_ii(%s, 0.10, %L::date)::text', v_enc, v_hoy));
  IF v_txt !~ '^ERR 42501 ' OR EXISTS (SELECT 1 FROM ii_alicuotas WHERE encuadre_id = v_enc) THEN
    v_fallas := v_fallas || ('A1 · el admin de la 1 cambió una alícuota: ' || v_txt);
  END IF;
  v_txt := pg_temp.rv(v_adt, 1, format('SELECT public.cambiar_alicuota_ii(%s, 0.10, %L::date)::text', v_enc, v_hoy + 10));
  SELECT id INTO v_ali FROM ii_alicuotas WHERE encuadre_id = v_enc AND vigente_desde = v_hoy + 10;
  IF v_txt ~ '^ERR ' OR v_ali IS NULL OR v_txt IS DISTINCT FROM v_ali::text THEN
    v_fallas := v_fallas || ('A3 · el admin de todas no cambió la alícuota: ' || v_txt);
  ELSE
    v_txt := pg_temp.rv(v_ad1, 1, format('SELECT public.cancelar_alicuota_programada(%s)::text', v_ali));
    IF v_txt !~ '^ERR 42501 ' OR NOT EXISTS (SELECT 1 FROM ii_alicuotas WHERE id = v_ali) THEN
      v_fallas := v_fallas || ('A2 · el admin de la 1 canceló una alícuota programada: ' || v_txt);
    END IF;
    v_txt := pg_temp.rv(v_adt, 1, format('SELECT public.cancelar_alicuota_programada(%s)::text', v_ali));
    IF v_txt ~ '^ERR ' OR EXISTS (SELECT 1 FROM ii_alicuotas WHERE id = v_ali) THEN
      v_fallas := v_fallas || ('A4 · el admin de todas no canceló la alícuota programada: ' || v_txt);
    END IF;
  END IF;

  -- ------------------------------------------------------------------ AU* ---
  IF has_function_privilege('authenticated', 'public.auditoria_integridad()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.auditoria_sucursal_cruzada()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.auditoria_integridad()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.auditoria_sucursal_cruzada()', 'EXECUTE') THEN
    v_fallas := v_fallas || 'AU1 · las auditorías globales tienen EXECUTE para authenticated o anon'::text;
  END IF;
  v_txt := pg_temp.rv(v_adt, 1, 'SELECT count(*)::text FROM public.auditoria_sucursal_cruzada()');
  IF v_txt !~ '^ERR 42501 ' THEN
    v_fallas := v_fallas || ('AU1 · auditoria_sucursal_cruzada() como sesión: ' || v_txt);
  END IF;
  v_txt := pg_temp.rv(v_adt, 1, 'SELECT public.auditoria_integridad()::text');
  IF v_txt !~ '^ERR 42501 ' THEN
    v_fallas := v_fallas || ('AU1 · auditoria_integridad() como sesión: ' || left(v_txt, 200));
  END IF;
  IF NOT has_function_privilege('service_role', 'public.auditoria_integridad()', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.auditoria_sucursal_cruzada()', 'EXECUTE') THEN
    v_fallas := v_fallas || 'AU2 · service_role perdió las auditorías globales'::text;
  END IF;

  -- ------------------------------------------------------------------- E* ---
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' C2', v_tag || ' C2', 'Calle RS 3', 2) RETURNING id INTO v_id;
  INSERT INTO empleados (sucursal_id, nombre, puesto, cliente_id, usuario_id, creado_por)
  VALUES (2, v_tag || ' empleado de la 2', 'otro', v_id, v_u2, v_adt);
  v_txt := pg_temp.rv(v_ad1, 1, pg_temp.empleado(jsonb_build_object('cliente_id', v_id)));
  IF v_txt !~ '^ERR .*El cliente tiene que ser de la sucursal del empleado' THEN
    v_fallas := v_fallas || ('E1 · el cliente de la 2 vinculado: ' || v_txt);
  END IF;
  v_txt := pg_temp.rv(v_ad1, 1, pg_temp.empleado(jsonb_build_object('usuario_id', v_u2)));
  IF v_txt !~ '^ERR .*Ese usuario no tiene asignada la sucursal del empleado' THEN
    v_fallas := v_fallas || ('E2 · el usuario de la 2 vinculado: ' || v_txt);
  END IF;

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' C1', v_tag || ' C1', 'Calle RS 4', 1) RETURNING id INTO v_c1;
  INSERT INTO empleados (sucursal_id, nombre, puesto, cliente_id, creado_por)
  VALUES (1, v_tag || ' empleado de la 1', 'otro', v_c1, v_adt);
  v_txt := pg_temp.rv(v_ad1, 1, pg_temp.empleado(jsonb_build_object('cliente_id', v_c1)));
  IF v_txt !~ '^ERR .*Esa ficha de cliente ya está vinculada a otro empleado' THEN
    v_fallas := v_fallas || ('E3 · el cliente de la 1 vinculado: ' || v_txt);
  END IF;

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' C1b', v_tag || ' C1b', 'Calle RS 5', 1) RETURNING id INTO v_c1b;
  v_txt := pg_temp.rv(v_ad1, 1, pg_temp.empleado(jsonb_build_object('cliente_id', v_c1b)));
  IF v_txt ~ '^ERR '
     OR NOT EXISTS (SELECT 1 FROM empleados WHERE id = v_txt::bigint AND cliente_id = v_c1b AND sucursal_id = 1) THEN
    v_fallas := v_fallas || ('E4 · el alta con un cliente libre de la 1: ' || v_txt);
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · D1 D2 D3 D4 D4b D5 D6 D7 D7b R1 R2 R3 R4 R5 R6 R7 R8 A1 A2 A3 A4 AU1 AU2 E1 E2 E3 E4 (hoy %s; ruta %s)', v_hoy, v_rid);
 END;
END
$ensayo$;
