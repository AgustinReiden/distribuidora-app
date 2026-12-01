-- Ensayo de la migración NNN_ola3_transferencias_a_verificar (parte «transferencias» de #1730, ola 3
-- de #1690): todo cobro por transferencia nace a verificar, la oficina marca «Entró» / «No entró» y el
-- admin decide quién debe la que no entró.
--
-- Un único DO que arma sus propios datos (gente, clientes y boletas nuevas en la sucursal 1) y termina
-- SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre la base de CI sin
-- datos. Sin la migración falla (NA: no hay transferencias a verificar); con ella, ENSAYO OK. Usa el día
-- argentino (`_tablero_hoy()`), nunca CURRENT_DATE.
--
-- Gente: A chofer con ficha de empleado; B chofer sin ficha; E encargado; AD admin; AD2 admin sólo de la
-- sucursal 2; PV preventista.
--
--   NA · A cobra la boleta p1 ($ 20.000) por transferencia y p2 ($ 1.000) en efectivo: nace UNA
--        transferencia a verificar de $ 20.000 con su pago, y el efectivo no.
--   GR · Una transferencia que el FIFO de la ficha parte en varios pagos es una sola: AD cobra $ 2.500
--        por transferencia al cliente 2 (dos boletas de $ 1.000 y $ 500 a favor): una fila de $ 2.500
--        con tres pagos.
--   RC · La rendición de A cierra igual (decisión 2): con $ 1.000 contados queda confirmada; las
--        transferencias no están en su efectivo a entregar.
--   LI · La lista: E la ve, con días y sin vencer; A (chofer) y PV no (42501); AD2 en la 2 no ve lo de
--        la 1.
--   AV · El aviso a los X días: un cobro de hace 3 días está vencido con X = 3 y no con X = 5. X lo
--        cambia el admin (E no: 42501; 0 y 61 se rechazan); politica_comercial_reservada() lo da a la
--        oficina.
--   EN · E marca «Entró» la de p1: queda entró y sale de las pendientes; repetirlo no cambia nada;
--        marcarla «No entró» después se rechaza.
--   NE · «No entró» (decisión 5): E marca la del FIFO «No entró» sin elegir: queda pendiente de que
--        decida un admin. E eligiendo «el cliente» se rechaza (42501). AD elige «el cliente»: se borran
--        los tres pagos, las dos boletas vuelven a deber y el saldo a favor se va; la foto queda.
--   CH · AD marca «No entró · la debe quien cobró» una de A ($ 7.000, p3, con su rendición ya confirmada,
--        R3): a la cuenta de A va un ajuste de −$ 7.000 con la nota, la boleta sigue cobrada y el
--        efectivo a entregar de la rendición no cambia. Con B (sin ficha) se rechaza diciendo que hay
--        que darlo de alta en Personal.
--   CR · AD marca «No entró · la debe el cliente» otra de A (p4, $ 3.000) con su rendición confirmada:
--        la boleta vuelve a deber y la foto de la rendición no cambia.
--   FP · Corregir la forma: un cobro de B en efectivo pasado a transferencia nace a verificar; vuelto a
--        efectivo, sale de la lista.
--   AUD· PAGO-*, REND-*, FALT-* y CC-* de auditoria_integridad() como estaban antes del ensayo.
--
-- Mutantes (cada freno muerde): cada uno cambia una pieza dentro de un bloque que se deshace.
--   M1 · sin agrupar por transacción, el FIFO deja más de una transferencia (GR).
--   M2 · sin el freno del admin, E decide quién debe la que no entró (NE).
--   M3 · sin el borrado, «la debe el cliente» deja la boleta cobrada (NE).
--   M4 · con «>» en vez de «>=», el cobro de hace 3 días no vence con X = 3 (AV).
--   M5 · sin mirar la forma, un cobro en efectivo nace a verificar (NA).

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'TV ' || left(gen_random_uuid()::text, 8);
  v_a      uuid := gen_random_uuid();
  v_b      uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_ad     uuid := gen_random_uuid();
  v_ad2    uuid := gen_random_uuid();
  v_pv     uuid := gen_random_uuid();
  v_emp_a  bigint;
  v_cli    bigint;
  v_cli2   bigint;
  v_p      bigint[] := '{}';
  v_id     bigint;
  v_i      int;
  v_t1     bigint;
  v_tf     bigint;
  v_tv     bigint;
  v_t3     bigint;
  v_t4     bigint;
  v_tb     bigint;
  v_pago   bigint;
  v_foto   bigint;
  v_aent   numeric;
  v_txt    text;
  v_j      jsonb;
  v_aud0   text;
  v_saldo0 numeric;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'tv-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', u.suc),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_a, 'transportista', 'A', 1), (v_b, 'transportista', 'B', 1), (v_e, 'encargado', 'E', 1),
                 (v_ad, 'admin', 'AD', 1), (v_ad2, 'admin', 'AD2', 2), (v_pv, 'preventista', 'PV', 1)) AS u(id, rol, que, suc);

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag, v_tag, 'Calle TV 1', 1) RETURNING id INTO v_cli;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' 2', v_tag || ' 2', 'Calle TV 2', 1) RETURNING id INTO v_cli2;
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id)
  VALUES (1, v_tag || ' A', 'transportista', v_ad, v_a) RETURNING id INTO v_emp_a;

  -- p1 $ 20.000, p2 $ 1.000, p3 $ 7.000, p4 $ 3.000 de A; p5 $ 1.000 de B; p6 $ 1.000 de AD (cliente 1);
  -- p7, p8 $ 1.000 del cliente 2 (para el FIFO); p9 $ 1.000 de B (FP).
  FOR v_i IN 1..9 LOOP
    INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                         sucursal_id, transportista_id)
    VALUES (CASE WHEN v_i >= 7 THEN v_cli2 ELSE v_cli END, v_hoy, 'asignado',
            CASE v_i WHEN 1 THEN 20000 WHEN 3 THEN 7000 WHEN 4 THEN 3000 ELSE 1000 END,
            0, 'pendiente', 'app', v_e, v_e, 1,
            CASE WHEN v_i <= 4 THEN v_a WHEN v_i IN (5, 9) THEN v_b ELSE NULL END)
    RETURNING id INTO v_id;
    v_p := v_p || v_id;
  END LOOP;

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
  CREATE OR REPLACE FUNCTION pg_temp.r_en(p_uid uuid, p_suc bigint, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM pg_temp.como(p_uid, p_suc);
    BEGIN
      EXECUTE p_sql INTO v;
      v := 'PASA ' || COALESCE(v, '');
    EXCEPTION WHEN OTHERS THEN
      v := SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL, NULL);
    RETURN v;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.r(p_uid uuid, p_sql text) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r_en(p_uid, 1, p_sql);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.cobro(p_ped bigint, p_monto numeric, p_forma text, p_fecha date DEFAULT NULL) RETURNS text
  LANGUAGE sql AS $f$
    -- Con su referencia: el ensayo es UNA transacción, y dos cobros de la misma transacción, cliente,
    -- quien cobró, fecha y referencia son una transferencia (en la app, cada cobro es su transacción).
    SELECT format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, %s, NULL, %L)::text',
                  p_ped, jsonb_build_array(jsonb_build_object('monto', p_monto, 'forma_pago', p_forma)),
                  COALESCE(quote_literal(p_fecha) || '::date', 'public._tablero_hoy()'), 'ref ' || p_ped);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.marcar(p_id bigint, p_res text, p_dec text DEFAULT NULL) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.marcar_transferencia(%s, %L, %L, ''ensayo TV'')::text', p_id, p_res, p_dec);
  $f$;
  -- La transferencia de un pago.
  CREATE OR REPLACE FUNCTION pg_temp.tr_de(p_ped bigint) RETURNS bigint LANGUAGE sql AS $f$
    SELECT tp.transferencia_id FROM transferencia_pagos tp JOIN pagos p ON p.id = tp.pago_id
     WHERE p.pedido_id = p_ped ORDER BY tp.transferencia_id DESC LIMIT 1;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.pagado(p_ped bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT monto_pagado::numeric(14,2) || '/' || estado_pago FROM pedidos WHERE id = p_ped;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.mutar(p_f text, p_de text, p_a text, p_veces int DEFAULT 1) RETURNS void
  LANGUAGE plpgsql AS $f$
  DECLARE
    v_def text := pg_get_functiondef(p_f::regprocedure);
    v_n   int := (length(v_def) - length(replace(v_def, p_de, ''))) / length(p_de);
  BEGIN
    IF v_n <> p_veces THEN
      RAISE EXCEPTION 'mutar: «%» aparece % veces en % (esperaba %)', p_de, v_n, p_f, p_veces;
    END IF;
    EXECUTE replace(v_def, p_de, p_a);
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.aud() RETURNS text LANGUAGE sql AS $f$
    SELECT string_agg(format('%s=%s', e->>'id', e->>'violaciones'), ', ' ORDER BY e->>'id')
      FROM jsonb_array_elements(public.auditoria_integridad()->'checks') e
     WHERE (e->>'id' LIKE 'FALT-%' OR e->>'id' LIKE 'REND-%' OR e->>'id' LIKE 'PAGO-%' OR e->>'id' LIKE 'CC-%')
       AND (e->>'violaciones')::bigint <> 0;
  $f$;
  v_aud0 := pg_temp.aud();

  -- ------------------------------------------------------------------- NA ---
  v_txt := pg_temp.r(v_a, pg_temp.cobro(v_p[1], 20000, 'transferencia'));
  IF v_txt NOT LIKE 'PASA%' THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · NA · el cobro por transferencia no entró: ' || v_txt;
  END IF;
  -- M5 · sin mirar la forma, el efectivo nace a verificar.
  BEGIN
    PERFORM pg_temp.mutar('public._transferencia_a_verificar()',
                          'IF NEW.forma_pago IS DISTINCT FROM ''transferencia''', 'IF false');
    v_txt := pg_temp.r(v_a, pg_temp.cobro(v_p[2], 1000, 'efectivo'));
    v_txt := CASE WHEN pg_temp.tr_de(v_p[2]) IS NOT NULL THEN 'muerde' ELSE 'PASA igual: ' || v_txt END;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M5 · NA no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_a, pg_temp.cobro(v_p[2], 1000, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · NA · el cobro en efectivo no entró: ' || v_txt;
  END IF;
  v_t1 := pg_temp.tr_de(v_p[1]);
  IF v_t1 IS NULL
     OR NOT EXISTS (SELECT 1 FROM transferencias_verificacion WHERE id = v_t1 AND estado = 'a_verificar' AND monto = 20000
                     AND cobrado_por = v_a AND fecha = v_hoy AND cliente_id = v_cli)
     OR (SELECT count(*) FROM transferencia_pagos WHERE transferencia_id = v_t1) <> 1 THEN
    v_fallas := v_fallas || ('NA · la transferencia de p1 no nació a verificar: ' || COALESCE(v_t1::text, 'sin fila'));
  END IF;
  IF pg_temp.tr_de(v_p[2]) IS NOT NULL THEN
    v_fallas := v_fallas || 'NA · el cobro en efectivo nació a verificar'::text;
  END IF;

  -- Los otros cobros de A, antes de cerrar su rendición.
  v_txt := pg_temp.r(v_a, pg_temp.cobro(v_p[3], 7000, 'transferencia'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('CH · el cobro de p3: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_a, pg_temp.cobro(v_p[4], 3000, 'transferencia'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('CR · el cobro de p4: ' || v_txt); END IF;
  v_t3 := pg_temp.tr_de(v_p[3]);
  v_t4 := pg_temp.tr_de(v_p[4]);
  IF v_t3 IS NULL OR v_t4 IS NULL OR v_t3 = v_t4 OR v_t3 = v_t1 THEN
    v_fallas := v_fallas || format('NA · dos cobros separados de A no son dos transferencias (%s, %s)', v_t3, v_t4);
  END IF;

  -- ------------------------------------------------------------------- GR ---
  SELECT saldo_cuenta INTO v_saldo0 FROM clientes WHERE id = v_cli2;
  v_txt := format('SELECT public.registrar_pago_cliente_fifo(p_cliente_id => %s, p_monto => 2500, p_forma_pago => ''transferencia'', '
                  || 'p_fecha => public._tablero_hoy(), p_referencia => ''op 123'')::text', v_cli2);
  -- M1 · sin agrupar por transacción, el FIFO deja más de una.
  BEGIN
    PERFORM pg_temp.mutar('public._transferencia_a_verificar()',
                          'WHERE t.txid = txid_current() AND', 'WHERE false AND');
    PERFORM pg_temp.r(v_ad, v_txt);
    v_i := (SELECT count(DISTINCT tp.transferencia_id) FROM transferencia_pagos tp JOIN pagos p ON p.id = tp.pago_id
             WHERE p.cliente_id = v_cli2);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = CASE WHEN v_i > 1 THEN 'muerde' ELSE 'PASA igual: ' || v_i END;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M1 · GR no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pago_cliente_fifo(p_cliente_id => %s, p_monto => 2500, '
                                  || 'p_forma_pago => ''transferencia'', p_fecha => public._tablero_hoy(), p_referencia => ''op 123'')::text', v_cli2));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('GR · el FIFO no entró: ' || v_txt); END IF;
  SELECT min(tp.transferencia_id), count(DISTINCT tp.transferencia_id) INTO v_tf, v_i
    FROM transferencia_pagos tp JOIN pagos p ON p.id = tp.pago_id WHERE p.cliente_id = v_cli2;
  IF v_i <> 1 OR (SELECT monto FROM transferencias_verificacion WHERE id = v_tf) IS DISTINCT FROM 2500.00
     OR (SELECT count(*) FROM transferencia_pagos WHERE transferencia_id = v_tf) <> 3
     OR (SELECT referencia FROM transferencias_verificacion WHERE id = v_tf) IS DISTINCT FROM 'op 123'
     OR pg_temp.pagado(v_p[7]) <> '1000.00/pagado' THEN
    v_fallas := v_fallas || format('GR · el FIFO no es una transferencia de $ 2.500 con 3 pagos (%s filas; %s)', v_i, pg_temp.pagado(v_p[7]));
  END IF;

  -- ------------------------------------------------------------------- RC ---
  v_txt := pg_temp.r(v_e, format('SELECT public.confirmar_rendicion(public._tablero_hoy(), %L::uuid, ''confirmada'', %L::jsonb, ''ensayo TV'')::text',
                                 v_a, '{"vistos": [], "efectivo_contado": 1000}'));
  IF v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_a AND fecha = v_hoy AND estado = 'confirmada') THEN
    v_fallas := v_fallas || ('RC · la rendición de A no cerró confirmada con $ 1.000 contados: ' || v_txt);
  END IF;
  v_aent := public._rendicion_efectivo_a_entregar(1, v_a, v_hoy);
  SELECT count(*) INTO v_foto FROM rendicion_pagos_confirmados f JOIN rendiciones_control rc ON rc.id = f.rendicion_id
   WHERE rc.transportista_id = v_a AND rc.fecha = v_hoy;
  IF v_aent IS DISTINCT FROM 1000.00 OR v_foto <> 4 THEN
    v_fallas := v_fallas || format('RC · a entregar %s (esperaba 1000) y foto de %s pagos (esperaba 4)', v_aent, v_foto);
  END IF;

  -- ------------------------------------------------------------------- LI ---
  v_txt := pg_temp.r(v_e, 'SELECT public.transferencias_a_verificar()::text');
  v_j := CASE WHEN v_txt LIKE 'PASA%' THEN substr(v_txt, 6)::jsonb END;
  IF v_j IS NULL
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j->'items') i
                     WHERE (i->>'id')::bigint = v_t1 AND (i->>'dias')::int = 0 AND NOT (i->>'vencida')::boolean
                       AND (i->>'monto_vivo')::numeric = 20000 AND i->>'cobrado_por_nombre' = v_tag || ' A'
                       AND i->>'cliente_nombre' = v_tag AND i->'pedidos' = jsonb_build_array(v_p[1])) THEN
    v_fallas := v_fallas || ('LI · E no ve la transferencia de p1 como corresponde: ' || left(v_txt, 400));
  END IF;
  v_txt := pg_temp.r(v_a, 'SELECT public.transferencias_a_verificar()::text');
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('LI · el chofer ve la lista: ' || left(v_txt, 120)); END IF;
  v_txt := pg_temp.r(v_pv, 'SELECT public.transferencias_a_verificar()::text');
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('LI · el preventista ve la lista: ' || left(v_txt, 120)); END IF;
  v_txt := pg_temp.r_en(v_ad2, 2, 'SELECT public.transferencias_a_verificar(true)::text');
  IF v_txt NOT LIKE 'PASA%' OR v_txt LIKE '%"id": ' || v_t1 || ',%' THEN
    v_fallas := v_fallas || ('LI · el admin de la 2 ve lo de la 1: ' || left(v_txt, 200));
  END IF;
  v_txt := pg_temp.r(v_ad2, pg_temp.marcar(v_t1, 'entro'));
  IF v_txt LIKE 'PASA%' THEN v_fallas := v_fallas || ('LI · el admin de la 2 marca una de la 1: ' || v_txt); END IF;

  -- ------------------------------------------------------------------- AV ---
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_p[6], 1000, 'transferencia', v_hoy - 3));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('AV · el cobro de hace 3 días: ' || v_txt); END IF;
  v_tv := pg_temp.tr_de(v_p[6]);
  v_txt := pg_temp.r(v_ad, 'SELECT public.actualizar_dias_aviso_transferencia(3)::text');
  IF v_txt <> 'PASA 3' THEN v_fallas := v_fallas || ('AV · AD no fija X = 3: ' || v_txt); END IF;
  v_txt := 'SELECT (i->>''vencida'') || ''/'' || (l->>''dias_aviso'') FROM (SELECT public.transferencias_a_verificar() l) x, '
           || format('jsonb_array_elements(l->''items'') i WHERE (i->>''id'')::bigint = %s', v_tv);
  IF pg_temp.r(v_e, v_txt) IS DISTINCT FROM 'PASA true/3' THEN
    v_fallas := v_fallas || ('AV · con X = 3 el cobro de hace 3 días no vence: ' || pg_temp.r(v_e, v_txt));
  END IF;
  -- M4 · con «>» no vence.
  BEGIN
    PERFORM pg_temp.mutar('public.transferencias_a_verificar(boolean)', 'f.dias >= v_dias', 'f.dias > v_dias', 2);
    v_j := to_jsonb(pg_temp.r(v_e, v_txt));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = CASE WHEN v_j #>> '{}' = 'PASA false/3' THEN 'muerde' ELSE 'PASA igual: ' || (v_j #>> '{}') END;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_j := to_jsonb(SQLERRM);
            WHEN OTHERS THEN v_j := to_jsonb('el mutante no se armó: ' || SQLERRM);
  END;
  IF v_j #>> '{}' <> 'muerde' THEN v_fallas := v_fallas || ('M4 · AV no muerde: ' || (v_j #>> '{}')); END IF;
  v_txt := pg_temp.r(v_e, 'SELECT public.actualizar_dias_aviso_transferencia(5)::text');
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('AV · el encargado cambia X: ' || v_txt); END IF;
  FOR v_i IN SELECT unnest(ARRAY[0, 61]) LOOP
    v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_dias_aviso_transferencia(%s)::text', v_i));
    IF v_txt !~ '^22023 Los días del aviso' THEN v_fallas := v_fallas || format('AV · X = %s: %s', v_i, v_txt); END IF;
  END LOOP;
  v_txt := pg_temp.r(v_ad, 'SELECT public.actualizar_dias_aviso_transferencia(5)::text');
  v_txt := 'SELECT (i->>''vencida'') || ''/'' || (l->>''dias_aviso'') FROM (SELECT public.transferencias_a_verificar() l) x, '
           || format('jsonb_array_elements(l->''items'') i WHERE (i->>''id'')::bigint = %s', v_tv);
  IF pg_temp.r(v_e, v_txt) IS DISTINCT FROM 'PASA false/5' THEN
    v_fallas := v_fallas || ('AV · con X = 5 el cobro de hace 3 días vence: ' || pg_temp.r(v_e, v_txt));
  END IF;
  v_txt := pg_temp.r(v_e, 'SELECT dias_aviso_transferencia::text FROM public.politica_comercial_reservada()');
  IF v_txt <> 'PASA 5' THEN v_fallas := v_fallas || ('AV · la política reservada no da X a la oficina: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_pv, 'SELECT count(*)::text FROM public.politica_comercial_reservada()');
  IF v_txt <> 'PASA 0' THEN v_fallas := v_fallas || ('AV · el preventista lee la política reservada: ' || v_txt); END IF;

  -- ------------------------------------------------------------------- EN ---
  v_txt := pg_temp.r(v_e, pg_temp.marcar(v_t1, 'entro'));
  IF v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM transferencias_verificacion WHERE id = v_t1 AND estado = 'entro' AND verificada_por = v_e) THEN
    v_fallas := v_fallas || ('EN · E no marcó «Entró»: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.marcar(v_t1, 'entro'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('EN · repetir «Entró» falla: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_t1, 'no_entro', 'cliente'));
  IF v_txt !~ '^22023 Esta transferencia ya se marcó «Entró»' THEN
    v_fallas := v_fallas || ('EN · una que entró se marca «No entró»: ' || v_txt);
  END IF;
  IF pg_temp.r(v_e, format('SELECT count(*)::text FROM jsonb_array_elements(public.transferencias_a_verificar()->''items'') i '
                           || 'WHERE (i->>''id'')::bigint = %s', v_t1)) <> 'PASA 0' THEN
    v_fallas := v_fallas || 'EN · la que entró sigue entre las pendientes'::text;
  END IF;

  -- ------------------------------------------------------------------- NE ---
  v_txt := pg_temp.r(v_e, pg_temp.marcar(v_tf, 'no_entro'));
  IF v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM transferencias_verificacion WHERE id = v_tf AND estado = 'no_entro' AND decision IS NULL AND no_entro_por = v_e) THEN
    v_fallas := v_fallas || ('NE · E no marcó «No entró» sin elegir: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.marcar(v_tf, 'no_entro', 'cliente'));
  IF v_txt !~ '^42501 Quién debe una transferencia que no entró lo decide un admin' THEN
    v_fallas := v_fallas || ('NE · E decide quién la debe: ' || v_txt);
  END IF;
  -- M2 · sin el freno del admin, E decide.
  BEGIN
    PERFORM pg_temp.mutar('public.marcar_transferencia(bigint,text,text,text)',
                          'IF p_decision IS NOT NULL AND NOT public.es_admin() THEN', 'IF false THEN');
    v_txt := pg_temp.r(v_e, pg_temp.marcar(v_tf, 'no_entro', 'cliente'));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = CASE WHEN v_txt LIKE 'PASA%' THEN 'muerde' ELSE 'no pasa: ' || v_txt END;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M2 · NE no muerde: ' || v_txt); END IF;
  -- M3 · sin el borrado, la boleta sigue cobrada.
  BEGIN
    PERFORM pg_temp.mutar('public.marcar_transferencia(bigint,text,text,text)',
                          'DELETE FROM pagos p WHERE p.id = ANY', 'PERFORM 1 FROM pagos p WHERE p.id = ANY');
    v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_tf, 'no_entro', 'cliente'));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = CASE WHEN pg_temp.pagado(v_p[7]) = '1000.00/pagado' THEN 'muerde' ELSE 'PASA igual: ' || v_txt END;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M3 · NE no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_tf, 'no_entro', 'cliente'));
  IF v_txt NOT LIKE 'PASA%'
     OR pg_temp.pagado(v_p[7]) <> '0.00/pendiente' OR pg_temp.pagado(v_p[8]) <> '0.00/pendiente'
     OR EXISTS (SELECT 1 FROM pagos WHERE cliente_id = v_cli2)
     OR (SELECT jsonb_array_length(pagos_anulados) FROM transferencias_verificacion WHERE id = v_tf AND decision = 'cliente'
           AND decidida_por = v_ad) IS DISTINCT FROM 3
     OR (SELECT saldo_cuenta FROM clientes WHERE id = v_cli2) IS DISTINCT FROM v_saldo0 THEN
    v_fallas := v_fallas || format('NE · «la debe el cliente» no devolvió la deuda (%s; %s / %s; saldo %s)', v_txt,
                                   pg_temp.pagado(v_p[7]), pg_temp.pagado(v_p[8]), (SELECT saldo_cuenta FROM clientes WHERE id = v_cli2));
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_tf, 'no_entro', 'chofer'));
  IF v_txt !~ '^22023 Ya se decidió' THEN v_fallas := v_fallas || ('NE · se decide dos veces: ' || v_txt); END IF;

  -- ------------------------------------------------------------------- CH ---
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_t3, 'no_entro', 'chofer'));
  IF v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM transferencias_verificacion t JOIN empleado_movimientos m ON m.id = t.movimiento_id
                     WHERE t.id = v_t3 AND t.decision = 'chofer' AND m.empleado_id = v_emp_a AND m.tipo = 'ajuste'
                       AND m.monto = -7000 AND m.observacion LIKE 'Transferencia que no entró: $ 7.000,00%')
     OR pg_temp.pagado(v_p[3]) <> '7000.00/pagado'
     OR public._rendicion_efectivo_a_entregar(1, v_a, v_hoy) IS DISTINCT FROM v_aent THEN
    v_fallas := v_fallas || format('CH · «la debe quien cobró» (%s; %s; a entregar %s)', v_txt, pg_temp.pagado(v_p[3]),
                                   public._rendicion_efectivo_a_entregar(1, v_a, v_hoy));
  END IF;
  v_txt := pg_temp.r(v_b, pg_temp.cobro(v_p[5], 1000, 'transferencia'));
  v_tb := pg_temp.tr_de(v_p[5]);
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_tb, 'no_entro', 'chofer'));
  IF v_txt !~ '^22023 Quien cobró \(.*\) no tiene ficha de empleado activa: dalo de alta en Personal'
     OR NOT EXISTS (SELECT 1 FROM transferencias_verificacion WHERE id = v_tb AND estado = 'a_verificar') THEN
    v_fallas := v_fallas || ('CH · a B sin ficha se le carga: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- CR ---
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_t4, 'no_entro', 'cliente'));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.pagado(v_p[4]) <> '0.00/pendiente'
     OR (SELECT count(*) FROM rendicion_pagos_confirmados f JOIN rendiciones_control rc ON rc.id = f.rendicion_id
          WHERE rc.transportista_id = v_a AND rc.fecha = v_hoy) <> v_foto
     OR public._rendicion_efectivo_a_entregar(1, v_a, v_hoy) IS DISTINCT FROM v_aent THEN
    v_fallas := v_fallas || format('CR · «la debe el cliente» con la rendición confirmada (%s; %s)', v_txt, pg_temp.pagado(v_p[4]));
  END IF;

  -- ------------------------------------------------------------------- FP ---
  v_txt := pg_temp.r(v_b, pg_temp.cobro(v_p[9], 1000, 'efectivo'));
  SELECT id INTO v_pago FROM pagos WHERE pedido_id = v_p[9] AND forma_pago = 'efectivo';
  v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''transferencia'')::text', v_pago));
  IF v_txt NOT LIKE 'PASA%' OR NOT EXISTS (SELECT 1 FROM transferencia_pagos tp JOIN transferencias_verificacion t ON t.id = tp.transferencia_id
                                             WHERE tp.pago_id = v_pago AND t.estado = 'a_verificar' AND t.monto = 1000) THEN
    v_fallas := v_fallas || ('FP · el cobro pasado a transferencia no nació a verificar: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''efectivo'')::text', v_pago));
  IF v_txt NOT LIKE 'PASA%' OR EXISTS (SELECT 1 FROM transferencia_pagos WHERE pago_id = v_pago) THEN
    v_fallas := v_fallas || ('FP · el cobro vuelto a efectivo sigue a verificar: ' || v_txt);
  END IF;

  v_txt := pg_temp.aud();
  IF v_txt IS DISTINCT FROM v_aud0 THEN
    v_fallas := v_fallas || format('AUD · al final: %s (antes %s)', v_txt, v_aud0);
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · NA GR RC LI AV EN NE CH CR FP AUD M1 M2 M3 M4 M5 (hoy %s)', v_hoy);
 EXCEPTION
   WHEN SQLSTATE 'ZZ0OK' OR SQLSTATE 'ZZ0FA' THEN RAISE;
   WHEN OTHERS THEN
     RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ (error inesperado): ' || SQLERRM;
 END;
END
$ensayo$;
