-- Ensayo de aceptación: el encargado carga cobros de hasta N días atrás (12-M1) y ve la deuda de su sucursal (16-4).
--
-- Un único DO que arma sus propios datos y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro.
-- Cada caso imprime su línea: «pasa» o «NO PASA». Usa el día argentino (`_tablero_hoy()`), nunca CURRENT_DATE.
--
-- Lo que pide:
--   politicas_comerciales.dias_atras_cobro_encargado: entero de 0 a 30, 3 por defecto, uno por sucursal.
--   actualizar_dias_atras_cobro(p_dias integer): lo cambia, sólo un admin.
--   Una sola regla para los seis caminos que cobran. El chofer y el preventista siguen sólo con hoy; el admin, sin tope.
--
--   FC1..FC17 · la fecha del cobro.    CC1..CC4 · Cuentas por Cobrar.
DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'CJ ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_ad2    uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_e2     uuid := gen_random_uuid();
  v_t      uuid := gen_random_uuid();
  v_pv     uuid := gen_random_uuid();
  v_dp     uuid := gen_random_uuid();
  v_prod   bigint;
  v_fallas text[] := '{}';
  v_camino text;
  v_caminos text[] := ARRAY['cobro de una boleta', 'cobro en el reparto', 'entregar y cobrar varias', 'cobrar varias', 'pago a cuenta', 'pago a cuenta combinado'];
  v_txt    text;
  v_txt2   text;
  v_ok     boolean;
  v_b      bigint;
  v_c      bigint;
  v_n      numeric;
  v_i      int;
  v_key    uuid := gen_random_uuid();
BEGIN
 BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cj-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', u.suc), jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_ad, 'admin', 'AD', 1), (v_ad2, 'admin', 'AD2', 2), (v_e, 'encargado', 'E', 1), (v_e2, 'encargado', 'E2', 2),
                 (v_t, 'transportista', 'T', 1), (v_pv, 'preventista', 'PV', 1), (v_dp, 'deposito', 'DP', 1)) AS u(id, rol, que, suc);
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' prod', 1000, 100000, 1, 1) RETURNING id INTO v_prod;

  -- ---------------------------------------------------------------- helpers -
  CREATE OR REPLACE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint DEFAULT 1) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims', CASE WHEN p_uid IS NULL THEN ''
                         ELSE json_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
    PERFORM set_config('request.headers', CASE WHEN p_uid IS NULL THEN '' ELSE json_build_object('x-sucursal-id', p_suc::text)::text END, true);
    IF p_uid IS NULL THEN EXECUTE 'RESET ROLE'; ELSE EXECUTE 'SET LOCAL ROLE authenticated'; END IF;
  END $f$;
  -- Corre p_sql como p_uid: 'PASA <resultado>' o '<sqlstate> <mensaje>'.
  CREATE OR REPLACE FUNCTION pg_temp.r(p_uid uuid, p_sql text, p_suc bigint DEFAULT 1) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM pg_temp.como(p_uid, p_suc);
    BEGIN
      EXECUTE p_sql INTO v;
      v := 'PASA ' || COALESCE(v, '');
    EXCEPTION WHEN OTHERS THEN v := SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL);
    RETURN v;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.caso(p_frase text, p_ok boolean, p_detalle text DEFAULT NULL) RETURNS text[] LANGUAGE plpgsql AS $f$
  BEGIN
    IF COALESCE(p_ok, false) THEN
      RAISE NOTICE '  pasa    · %', p_frase;
      RETURN '{}'::text[];
    END IF;
    RAISE NOTICE '  NO PASA · % ← %', p_frase, left(COALESCE(p_detalle, 'sin detalle'), 420);
    RETURN ARRAY[p_frase || ' ← ' || left(COALESCE(p_detalle, 'sin detalle'), 200)];
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.cliente(p_que text) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v bigint;
  BEGIN
    INSERT INTO public.clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
    VALUES ('CJ ' || p_que, 'CJ ' || p_que, 'Calle CJ', 1) RETURNING id INTO v;
    RETURN v;
  END $f$;
  -- Una boleta de $ 1.000 de hace 10 días, que repartió T.
  CREATE OR REPLACE FUNCTION pg_temp.boleta(p_cli bigint, p_ad uuid, p_t uuid, p_estado text) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v_id bigint;
  BEGIN
    INSERT INTO public.pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id, fecha_entrega)
    VALUES (p_cli, public._tablero_hoy() - 10, p_estado, 1000, 0, 'pendiente', 'app', p_ad, p_ad, 1, p_t,
            CASE WHEN p_estado = 'entregado' THEN now() END) RETURNING id INTO v_id;
    RETURN v_id;
  END $f$;
  -- Cobra $ 1.000 en efectivo por un camino, con fecha de hace p_dias días. «ok» si entró un pago de $ 1.000 con esa fecha.
  CREATE OR REPLACE FUNCTION pg_temp.cobro(p_uid uuid, p_camino text, p_dias int, p_duenio uuid, p_t uuid, p_quien uuid DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE
    c bigint := pg_temp.cliente(p_camino);
    b bigint := pg_temp.boleta(c, p_duenio, p_t, CASE p_camino WHEN 'entregar y cobrar varias' THEN 'asignado' ELSE 'entregado' END);
    f date := public._tablero_hoy() - p_dias;
    v text;
  BEGIN
    v := pg_temp.r(p_uid, CASE p_camino
      WHEN 'cobro de una boleta' THEN format('SELECT public.registrar_pagos_pedido(p_pedido_id => %s, p_metodos => ''[{"monto":1000,"forma_pago":"efectivo"}]'', p_fecha => %L, p_cobrado_por => %L)::text', b, f, p_quien)
      WHEN 'cobro en el reparto' THEN format('SELECT public.cobrar_en_reparto(p_cliente_id => %s, p_pedido_ids => ARRAY[%s]::bigint[], p_metodos => ''[{"monto":1000,"forma_pago":"efectivo"}]'', p_fecha => %L, p_cobrado_por => %L)::text', c, b, f, p_quien)
      WHEN 'entregar y cobrar varias' THEN format('SELECT public.marcar_entrega_y_pago_masivo(ARRAY[%s]::bigint[], %L, ''efectivo'', %L)::text', b, p_t, f)
      WHEN 'cobrar varias' THEN format('SELECT public.marcar_pagos_masivo(p_pedido_ids => ARRAY[%s]::bigint[], p_forma_pago => ''efectivo'', p_fecha => %L, p_cobrado_por => %L)::text', b, f, p_quien)
      WHEN 'pago a cuenta' THEN format('SELECT public.registrar_pago_cliente_fifo(p_cliente_id => %s, p_monto => 1000, p_forma_pago => ''efectivo'', p_fecha => %L)::text', c, f)
      ELSE format('SELECT public.registrar_pago_combinado_cliente_fifo(p_cliente_id => %s, p_metodos => ''[{"monto":1000,"forma_pago":"efectivo"}]'', p_fecha => %L)::text', c, f) END);
    IF v LIKE 'PASA %' THEN
      RETURN CASE WHEN (SELECT count(*) FILTER (WHERE fecha = f AND monto = 1000) = 1 AND count(*) = 1 FROM public.pagos WHERE cliente_id = c)
                  THEN 'ok' ELSE 'entró, pero no con esa fecha: ' || v END;
    END IF;
    RETURN CASE WHEN EXISTS (SELECT 1 FROM public.pagos WHERE cliente_id = c) THEN 'rechazó y dejó un pago: ' ELSE '' END || v;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.tope(p_uid uuid, p_dias text, p_suc bigint DEFAULT 1) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_uid, format('SELECT public.actualizar_dias_atras_cobro(p_dias => %s)::text', p_dias), p_suc);
  $f$;
  -- El dueño lo puede haber cambiado: el ensayo lo pone en 3 (y así prueba que un admin puede).
  v_txt := pg_temp.tope(v_ad, '3');
  v_txt2 := pg_temp.tope(v_ad2, '3', 2);
  v_fallas := v_fallas || pg_temp.caso('FC1 · el número arranca en 3 y un admin lo puede cambiar', v_txt LIKE 'PASA %' AND v_txt2 LIKE 'PASA %'
     AND EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'politicas_comerciales'
                  AND column_name = 'dias_atras_cobro_encargado' AND column_default = '3' AND is_nullable = 'NO'), v_txt);

  FOREACH v_camino IN ARRAY v_caminos LOOP
    v_txt := pg_temp.cobro(v_e, v_camino, 3, v_ad, v_t);
    v_fallas := v_fallas || pg_temp.caso(format('FC2 · %s: el encargado carga uno de hace 3 días y queda con esa fecha', v_camino), v_txt = 'ok', v_txt);
  END LOOP;
  FOREACH v_camino IN ARRAY v_caminos LOOP
    v_txt := pg_temp.cobro(v_e, v_camino, 4, v_ad, v_t);
    v_fallas := v_fallas || pg_temp.caso(format('FC3 · %s: uno de hace 4 días se rechaza y dice hasta cuántos días atrás se puede', v_camino), v_txt ~ '^(42501|22023) .*3 días', v_txt);
  END LOOP;
  v_txt := '';
  FOREACH v_camino IN ARRAY v_caminos LOOP v_txt := v_txt || pg_temp.cobro(v_e, v_camino, 0, v_ad, v_t) || ';'; END LOOP;
  v_fallas := v_fallas || pg_temp.caso('FC4 · con la fecha de hoy el encargado sigue cobrando por los seis caminos', v_txt = repeat('ok;', 6), v_txt);
  v_txt := ''; v_ok := true;
  FOREACH v_camino IN ARRAY v_caminos LOOP
    v_txt2 := pg_temp.cobro(v_e, v_camino, -1, v_ad, v_t); v_ok := v_ok AND v_txt2 ~ '^(42501|22023) '; v_txt := v_txt || v_txt2 || ';';
    v_txt2 := pg_temp.cobro(v_ad, v_camino, -1, v_ad, v_t); v_ok := v_ok AND v_txt2 ~ '^(42501|22023) '; v_txt := v_txt || v_txt2 || ';';
  END LOOP;
  v_fallas := v_fallas || pg_temp.caso('FC5 · con fecha de mañana se rechaza por los seis caminos, también al admin', v_ok, v_txt);
  v_txt := '';
  FOREACH v_camino IN ARRAY v_caminos LOOP v_txt := v_txt || pg_temp.cobro(v_ad, v_camino, 30, v_ad, v_t) || ';'; END LOOP;
  v_fallas := v_fallas || pg_temp.caso('FC6 · el admin sigue cargando uno de hace 30 días por los seis caminos', v_txt = repeat('ok;', 6), v_txt);
  v_txt := pg_temp.cobro(v_t, 'cobro de una boleta', 0, v_ad, v_t) || ';' || pg_temp.cobro(v_t, 'cobro en el reparto', 0, v_ad, v_t) || ';'
           || pg_temp.cobro(v_pv, 'cobro de una boleta', 0, v_pv, v_t);
  v_txt2 := pg_temp.cobro(v_t, 'cobro de una boleta', 1, v_ad, v_t) || ' ; ' || pg_temp.cobro(v_t, 'cobro en el reparto', 1, v_ad, v_t) || ' ; '
           || pg_temp.cobro(v_pv, 'cobro de una boleta', 1, v_pv, v_t);
  v_fallas := v_fallas || pg_temp.caso('FC7 · el chofer y el preventista siguen cobrando sólo con la fecha de hoy', v_txt = 'ok;ok;ok' AND v_txt2 ~ '^42501 [^;]* ; 42501 [^;]* ; 42501 ', v_txt || ' | ayer: ' || v_txt2);

  -- La plata va a la caja del día que se eligió, la de quien cobró.
  v_n := public._rendicion_efectivo_a_entregar(1, v_e, v_hoy - 2);
  v_txt := pg_temp.cobro(v_e, 'cobro de una boleta', 2, v_ad, v_t);
  v_fallas := v_fallas || pg_temp.caso('FC8 · uno de $ 1.000 de hace 2 días suma $ 1.000 a la caja de ese día y nada a la de hoy',
     v_txt = 'ok' AND public._rendicion_efectivo_a_entregar(1, v_e, v_hoy - 2) = v_n + 1000, v_txt);
  v_txt := pg_temp.cobro(v_e, 'cobro de una boleta', 2, v_ad, v_t, v_t) || ';' || pg_temp.cobro(v_e, 'cobro en el reparto', 2, v_ad, v_t, v_t) || ';' || pg_temp.cobro(v_e, 'cobrar varias', 2, v_ad, v_t, v_t);
  v_fallas := v_fallas || pg_temp.caso('FC9 · también a nombre del chofer que repartió la boleta', v_txt = 'ok;ok;ok', v_txt);

  -- Una transferencia de hace 2 días queda para verificar con esa fecha.
  v_c := pg_temp.cliente('transferencia'); v_b := pg_temp.boleta(v_c, v_ad, v_t, 'entregado');
  v_txt := pg_temp.r(v_e, format('SELECT public.registrar_pagos_pedido(%s, ''[{"monto":1000,"forma_pago":"transferencia"}]'', %L)::text', v_b, v_hoy - 2));
  v_fallas := v_fallas || pg_temp.caso('FC10 · una transferencia de hace 2 días queda para verificar con esa fecha',
     v_txt LIKE 'PASA %' AND (SELECT count(*) = 1 AND min(fecha) = v_hoy - 2 AND min(estado) = 'a_verificar' FROM transferencias_verificacion WHERE cliente_id = v_c), v_txt);

  -- El mismo cobro mandado dos veces (se cortó la señal): una sola vez.
  v_c := pg_temp.cliente('dos veces'); v_b := pg_temp.boleta(v_c, v_ad, v_t, 'entregado');
  v_txt := '';
  FOR v_i IN 1 .. 2 LOOP
    v_txt := v_txt || pg_temp.r(v_e, format('SELECT public.registrar_pagos_pedido(p_pedido_id => %s, p_metodos => ''[{"monto":600,"forma_pago":"efectivo"}]'', p_fecha => %L, p_client_request_id => %L)::text', v_b, v_hoy - 1, v_key)) || ' ; ';
  END LOOP;
  v_fallas := v_fallas || pg_temp.caso('FC11 · si el mismo cobro de ayer se manda dos veces porque se cortó la señal, entra una sola', (SELECT count(*) = 1 AND sum(monto) = 600 FROM pagos WHERE pedido_id = v_b), v_txt);

  -- La caja cerrada. T cobró hace 2 días y su caja de ese día se cerró.
  v_txt := pg_temp.cobro(v_ad, 'cobro de una boleta', 2, v_ad, v_t, v_t);
  v_n := public._rendicion_efectivo_a_entregar(1, v_t, v_hoy - 2);
  v_txt := pg_temp.r(v_ad, format('SELECT public.confirmar_rendicion(%L, %L, ''confirmada'', jsonb_build_object(''efectivo_contado'', %s))::text', v_hoy - 2, v_t, v_n));
  -- Con la opción de contar antes prendida (su propio ensayo), primero se cuenta.
  IF v_txt NOT LIKE 'PASA %' THEN
    v_txt := pg_temp.r(v_ad, format('SELECT public.contar_caja(%L, %L, %s)::text', v_hoy - 2, v_t, v_n))
             || pg_temp.r(v_ad, format('SELECT public.confirmar_rendicion(%L, %L, ''confirmada'', jsonb_build_object(''efectivo_contado'', %s))::text', v_hoy - 2, v_t, v_n));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_t AND fecha = v_hoy - 2 AND estado = 'confirmada') THEN RAISE EXCEPTION 'FC12 no se armó: %', v_txt; END IF;
  v_txt := ''; v_ok := true;
  FOREACH v_camino IN ARRAY v_caminos[1:4] LOOP
    FOR v_i IN 2 .. 3 LOOP
      v_txt2 := pg_temp.cobro(v_e, v_camino, v_i, v_ad, v_t, v_t);
      v_ok := v_ok AND v_txt2 ~* '^[0-9A-Z]{5} .*(cerrada|controlada)'; v_txt := v_txt || v_txt2 || ' ; ';
    END LOOP;
  END LOOP;
  v_fallas := v_fallas || pg_temp.caso('FC12 · si la caja del chofer está cerrada hasta hace 2 días, el encargado no le carga nada de ese día ni de antes, y el motivo dice que está cerrada', v_ok, v_txt);
  v_txt := pg_temp.cobro(v_e, 'cobro de una boleta', 1, v_ad, v_t, v_t) || ';' || pg_temp.cobro(v_e, 'cobro de una boleta', 3, v_ad, v_t);
  v_fallas := v_fallas || pg_temp.caso('FC13 · del día siguiente sí, y a su propio nombre también (su caja no se cerró)', v_txt = 'ok;ok', v_txt);

  -- El número.
  v_txt := '';
  FOREACH v_txt2 IN ARRAY ARRAY[v_e, v_t, v_pv, v_dp]::text[] LOOP v_txt := v_txt || pg_temp.tope(v_txt2::uuid, '9') || ' ; '; END LOOP;
  v_ok := v_txt ~ '^(42501 (?!permission denied)[^;]* ; ){4}$';
  v_txt2 := pg_temp.tope(v_ad, '-1') || ' ; ' || pg_temp.tope(v_ad, '31') || ' ; ' || pg_temp.tope(v_ad, 'NULL');
  v_fallas := v_fallas || pg_temp.caso('FC14 · el número lo cambia sólo un admin, y va de 0 a 30', v_ok AND v_txt2 ~ '^(22023|23514) [^;]* ; (22023|23514) [^;]* ; (22023|23514|23502) ', v_txt || v_txt2);
  v_txt := pg_temp.tope(v_ad, '5') || ' ; ' || pg_temp.cobro(v_e, 'pago a cuenta', 5, v_ad, v_t) || ' ; ' || pg_temp.cobro(v_e, 'pago a cuenta', 6, v_ad, v_t);
  v_txt2 := pg_temp.tope(v_ad, '0') || ' ; ' || pg_temp.cobro(v_e, 'pago a cuenta', 0, v_ad, v_t) || ' ; ' || pg_temp.cobro(v_e, 'pago a cuenta', 1, v_ad, v_t);
  v_ok := v_txt ~ '^PASA [^;]* ; ok ; (42501|22023) ' AND v_txt2 ~ '^PASA [^;]* ; ok ; (42501|22023) ';
  v_fallas := v_fallas || pg_temp.caso('FC15 · si el admin pone 5, el encargado llega hasta 5 días atrás; si pone 0, sólo hoy', v_ok, v_txt || ' | ' || v_txt2);
  EXECUTE CASE WHEN EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'politicas_comerciales' AND column_name = 'dias_atras_cobro_encargado')
               THEN 'SELECT string_agg(sucursal_id || ''='' || dias_atras_cobro_encargado, '','' ORDER BY sucursal_id) FROM public.politicas_comerciales WHERE sucursal_id IN (1, 2)'
               ELSE 'SELECT ''no existe''' END INTO v_txt;
  v_fallas := v_fallas || pg_temp.caso('FC16 · cada sucursal tiene el suyo: cambiar el de una no toca el de la otra', v_txt = '1=0,2=3', v_txt);

  -- Un cobro ya cargado no cambia de fecha: se anula y se carga de nuevo, y anular es del admin.
  SELECT id INTO v_b FROM pagos WHERE usuario_id = v_e ORDER BY id DESC LIMIT 1;
  v_txt := pg_temp.r(v_e, format('UPDATE public.pagos SET fecha = %L WHERE id = %s RETURNING id::text', v_hoy - 1, v_b)) || ' ; '
           || pg_temp.r(v_ad, format('UPDATE public.pagos SET fecha = %L WHERE id = %s RETURNING id::text', v_hoy - 1, v_b));
  v_txt2 := pg_temp.r(v_e, format('WITH d AS (DELETE FROM public.pagos WHERE id = %s RETURNING id) SELECT count(*)::text FROM d', v_b));
  v_fallas := v_fallas || pg_temp.caso('FC17 · a un cobro ya cargado nadie le cambia la fecha, y el encargado no lo anula', v_txt ~ '^42501 .* ; 42501 ' AND (v_txt2 = 'PASA 0' OR v_txt2 LIKE '42501%'), v_txt || ' | ' || v_txt2);

  -- ======================================================== Cuentas por Cobrar ===
  v_txt  := pg_temp.r(v_e, 'SELECT public.reporte_cuentas_por_cobrar(1)::text');
  v_txt2 := pg_temp.r(v_ad, 'SELECT public.reporte_cuentas_por_cobrar(1)::text');
  v_fallas := v_fallas || pg_temp.caso('CC1 · el encargado ve toda la deuda de su sucursal, la misma que ve el admin', v_txt LIKE 'PASA {%' AND v_txt = v_txt2, left(v_txt, 200));
  v_txt := pg_temp.r(v_e, 'SELECT public.reporte_cuentas_por_cobrar(2)::text');
  v_fallas := v_fallas || pg_temp.caso('CC2 · la de la otra sucursal no', v_txt LIKE '42501 %', v_txt);
  v_txt := pg_temp.r(v_e, 'SELECT public.reporte_cuentas_por_cobrar()::text');
  v_fallas := v_fallas || pg_temp.caso('CC3 · y si no elige sucursal, le da sólo la suya', v_txt = v_txt2, left(v_txt, 200));
  v_txt := pg_temp.r(v_t, 'SELECT public.reporte_cuentas_por_cobrar(1)::text') || ' ; ' || pg_temp.r(v_pv, 'SELECT public.reporte_cuentas_por_cobrar(1)::text') || ' ; ' || pg_temp.r(v_dp, 'SELECT public.reporte_cuentas_por_cobrar(1)::text');
  v_fallas := v_fallas || pg_temp.caso('CC4 · el chofer, el preventista y el depósito no la ven', v_txt !~ 'PASA', v_txt);

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = format('ENSAYO FALLÓ · %s casos: ', cardinality(v_fallas)) || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK', MESSAGE = 'ENSAYO OK · FC1-FC17 CC1-CC4';
 EXCEPTION
   WHEN SQLSTATE 'ZZ0OK' OR SQLSTATE 'ZZ0FA' THEN RAISE;
   WHEN OTHERS THEN
     RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ (error inesperado): ' || SQLERRM;
 END;
END
$ensayo$;
