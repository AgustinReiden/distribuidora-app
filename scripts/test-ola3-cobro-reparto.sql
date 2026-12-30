-- Ensayo de la migración 570_ola3_cobro_reparto (ola 3, #1699): el cobro en el reparto.
--
-- Un único DO que arma sus propios datos (gente, clientes, productos, recorridos y boletas nuevas en la
-- sucursal 1) y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre
-- la base de CI sin datos. Sin la migración falla en A0; con ella, ENSAYO OK. Usa el día argentino
-- (`_tablero_hoy()`), nunca CURRENT_DATE. El margen de la sucursal 1 se fija en $ 70 (la semilla).
--
-- Gente: AD admin, E y E3 encargados (E3 desactivado), T y T2 choferes, P preventista, todos de la 1; E2s
-- encargado de la 2. T y T2 tienen su recorrido de hoy: cada boleta asignada de hoy va al de su chofer.
-- «La caja de T» es _rendicion_efectivo_a_entregar(1, T, hoy): lo que T tiene que entregar en efectivo.
--
--   A0 · Están las funciones y las columnas nuevas.
--   A1 · La contraboleta: T cobra $ 1.000 de la boleta anterior (de T2); la de hoy sigue debiendo.
--   A2 · Cobrar de más sin otra deuda: $ 700 sobre $ 500 dejan $ 200 a favor; la caja de T sube $ 700.
--   A3 · Redondeo de más: $ 3.580 sobre $ 3.571: monto 3.571, redondeo +9; la caja sube $ 3.580.
--   A4 · Redondeo de menos: $ 3.550 sobre $ 3.571: monto 3.571, redondeo −21; la caja sube $ 3.550.
--   A5 · Dos boletas y dos formas: la transferencia primero y entera, el efectivo con redondeo −21.
--   A6 · P7: el redondeo se aplica siempre (no hay firma con p_redondear).
--   A7 · Fuera del margen ($ 71) queda debiendo.   A8 · Sin efectivo no hay redondeo: $ 9 a favor.
--   A9 · P5/N3: lo de más paga la otra boleta cobrable (a cuenta) y el resto queda a favor.
--   A10 · Con margen 0 no hay redondeo.   A11 · $ 3.000 efectivo + $ 580 transferencia: ésta entera.
--   A12 · B5: lo de más paga la boleta de la parada (no elegida) y el server lo devuelve (por_fifo).
--   T1/T2 · M4: una sola transferencia por cobro; una de $ 3.000 por tres boletas es UNA a verificar.
--   S1 · El saldo que ve el chofer.   P1-P6 · Permisos, otra cliente, boleta paga, fecha, NaN, encargado.
--   P4b · P4: una boleta asignada con un recorrido de otro día no habilita a cobrar.
--   PA1/PA2 · Una pendiente no se cobra en el reparto ni la paga lo de más.
--   PB1 · De más con otra deuda cobrable: los $ 9 van a la vieja, sin redondeo.
--   PB2 · De menos con saldo a favor suelto: se redondea directo y el saldo queda como estaba.
--   O1 · P7: la oficina anula el cobro y lo recarga por lo que entró: la boleta queda debiendo $ 21.
--   M1 · PD: cancelar un cobro redondeado lo deja a favor por lo que entró ($ 3.550).
--   L1 · Revertir esa cancelación lo devuelve como estaba (monto 3.571, redondeo −21).
--   PN · pedido_nuevo: el cobro redondeado pasa a la boleta nueva con su redondeo.
--   PN2 · N1 en el excedente: con una boleta nueva más chica, el cobro que quedaría sin plata se mueve
--         entero a favor, por lo que entró.
--   K2a · La salvedad que borra el cobro guarda su redondeo y anularla lo repone.
--   K2b · N1: un recorte que deja el cobro sin plata lo borra entero (con monto y redondeo); anularla lo
--         repone; y un recorte a plata 0 seguido de una cancelación anda.
--   I1 · Idempotencia.   R1 · La foto guarda monto + redondeo.   R2 · El detalle de los redondeos.
--   R3 · N2: el detalle no cuesta una llamada a _rendicion_pagos por fila (bloques por fila de más).
--   K1 · Los CHECK.   K3 · B1: corregir a otra forma un efectivo con redondeo, con el motivo.
--   Q1-Q4 · PE: «Quitar redondeo»: −21 y +9, caja abierta y cerrada, el +9 queda a favor o paga otra
--         boleta, sin motivo, chofer, encargado de otra sucursal y desactivado.
--   Q5 · El +9 no paga una boleta pendiente (PA): queda a favor.
--   M0 · El margen.   CC · CC-A cierra, nada cobrado de más, ningún pago suelto o a cuenta con redondeo.
--
-- Mutantes (cada uno saca una pieza dentro de un bloque que se deshace, y el caso que la cubre deja de
-- dar lo que da con ella): MM1 margen, MM2 redondeo en la rendición, MM3 efectivo al final, MM4 el
-- chofer de hoy, MM5 boleta de otro cliente, MM6 _monto_de_cobro (23514), MM7 fecha futura, MM9
-- contenido de la solicitud, MM10 una transferencia, MM11 por_fifo, MM12 trigger de la forma, MM13
-- siempre se redondea, MM14 cobrable, MM15 día del recorrido, MM16 lo de más primero, MM18 el trigger
-- que suelta, MM19 anular repone, MM20 N1, MM21 la foto en el detalle, MM22 N3 a cuenta, ML1 revertir,
-- MPN pedido_nuevo, MPN2 N1 en el excedente, MN2 una llamada por fila, MQ1 rol, MQ2 el +9 a favor, MQ3
-- la caja cerrada, MQ4 el +9 y la pendiente.

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'R1699 ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_t      uuid := gen_random_uuid();
  v_t2     uuid := gen_random_uuid();
  v_e2s    uuid := gen_random_uuid();
  v_e3     uuid := gen_random_uuid();
  v_b5     bigint;
  v_b20    bigint;
  v_pago   bigint;
  v_b1     bigint;
  v_p      uuid := gen_random_uuid();
  v_c      bigint[] := '{}';
  v_ba     bigint;
  v_bh     bigint;
  v_b      bigint[] := '{}';
  v_bv     bigint;
  v_bx     bigint;
  v_bp     bigint;
  v_q1     bigint;
  v_q2     bigint;
  v_q3     bigint;
  v_caja   numeric;
  v_txt    text;
  v_j      jsonb;
  v_n      bigint;
  v_id     bigint;
  v_rc     bigint;
  v_prod   bigint;
  v_prod2  bigint;
  v_sal    bigint;
  v_clave  uuid := gen_random_uuid();
  v_margen numeric;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  -- ------------------------------------------------------------------ A0 ---
  IF to_regprocedure('public.cobrar_en_reparto(bigint,bigint[],jsonb,date,text,text,uuid,uuid)') IS NULL
     OR to_regprocedure('public.cobro_reparto_cliente(bigint)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.pagos'::regclass AND attname = 'redondeo')
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.politicas_comerciales'::regclass
                      AND attname = 'margen_redondeo_cobro') THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA',
      MESSAGE = 'ENSAYO FALLÓ · A0 · falta la migración del cobro en el reparto (#1699)';
  END IF;

  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'r1699-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_ad, 'admin', 'AD'), (v_e, 'encargado', 'E'), (v_t, 'transportista', 'T'),
                 (v_t2, 'transportista', 'T2'), (v_p, 'preventista', 'P'), (v_e3, 'encargado', 'E3')) AS u(id, rol, que);
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES (v_e2s, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'r1699-' || v_e2s || '@ensayo.invalid',
          '{"rol":"encargado","sucursal_id":2}', jsonb_build_object('nombre', v_tag || ' E2s'), now(), now());
  -- E3 desactivado (el sync con auth.users pide una columna que la base local no tiene).
  ALTER TABLE public.perfiles DISABLE TRIGGER trg_perfiles_sync_acceso_auth;
  UPDATE perfiles SET activo = false WHERE id = v_e3;
  ALTER TABLE public.perfiles ENABLE TRIGGER trg_perfiles_sync_acceso_auth;

  INSERT INTO politicas_comerciales (sucursal_id, margen_redondeo_cobro) VALUES (1, 70)
  ON CONFLICT (sucursal_id) DO UPDATE SET margen_redondeo_cobro = 70;
  -- P4: el recorrido de hoy de T y de T2 (las boletas asignadas de hoy van a él, pg_temp.boleta).
  INSERT INTO recorridos (transportista_id, fecha, estado, sucursal_id)
  VALUES (v_t, v_hoy, 'en_curso', 1), (v_t2, v_hoy, 'en_curso', 1);
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' prod', 100, 100000, 60, 1) RETURNING id INTO v_prod;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' prod2', 1, 100000, 1, 1) RETURNING id INTO v_prod2;

  -- Treinta y un clientes (C1..C31).
  FOR v_n IN 1 .. 31 LOOP
    INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
    VALUES (v_tag || ' C' || v_n, v_tag || ' C' || v_n, 'Calle R1699 ' || v_n, 1) RETURNING id INTO v_id;
    v_c := v_c || v_id;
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
  -- Corre p_sql como p_uid en la sucursal 1: 'PASA <resultado>' o '<sqlstate> <mensaje>'.
  CREATE OR REPLACE FUNCTION pg_temp.r(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    IF p_uid IS NOT NULL THEN
      PERFORM pg_temp.como(p_uid, 1);
    END IF;
    BEGIN
      EXECUTE p_sql INTO v;
      v := 'PASA ' || COALESCE(v, '');
    EXCEPTION WHEN OTHERS THEN
      v := SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL, NULL);
    RETURN v;
  END $f$;
  -- Como pg_temp.r, en la sucursal p_suc.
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
  -- Los bloques que lee p_sql (C8 de #1603: trabajo, no segundos), como p_uid en la sucursal 1.
  CREATE OR REPLACE FUNCTION pg_temp.bloques(p_uid uuid, p_sql text) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE b0 bigint; b1 bigint;
  BEGIN
    PERFORM pg_temp.como(p_uid, 1);
    SELECT sum(pg_stat_get_xact_blocks_fetched(oid)) INTO b0 FROM pg_class;
    EXECUTE p_sql;
    SELECT sum(pg_stat_get_xact_blocks_fetched(oid)) INTO b1 FROM pg_class;
    PERFORM pg_temp.como(NULL, NULL);
    RETURN b1 - b0;
  END $f$;
  -- La llamada al cobro en el reparto, con la fecha de hoy (o p_fecha).
  CREATE OR REPLACE FUNCTION pg_temp.cr(p_cli bigint, p_ids bigint[], p_metodos jsonb,
                                        p_clave uuid DEFAULT NULL, p_fecha date DEFAULT NULL) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.cobrar_en_reparto(%s, %L::bigint[], %L::jsonb, %s, NULL, NULL, %L::uuid)::text',
                  p_cli, p_ids, p_metodos,
                  CASE WHEN p_fecha IS NULL THEN 'public._tablero_hoy()' ELSE quote_literal(p_fecha) || '::date' END,
                  p_clave);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.ef(p_monto numeric) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_array(jsonb_build_object('monto', p_monto, 'forma_pago', 'efectivo'));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.falta(p_ped bigint) RETURNS numeric LANGUAGE sql AS $f$
    SELECT total - COALESCE(monto_pagado, 0) FROM public.pedidos WHERE id = p_ped;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.a_favor(p_cli bigint) RETURNS numeric LANGUAGE sql AS $f$
    SELECT COALESCE(sum(monto), 0) FROM public.pagos WHERE cliente_id = p_cli AND pedido_id IS NULL;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.caja(p_t uuid) RETURNS numeric LANGUAGE sql AS $f$
    SELECT public._rendicion_efectivo_a_entregar(1, p_t, public._tablero_hoy());
  $f$;
  -- Una boleta del cliente: p_dias atrás, por p_total, de p_t, en p_estado.
  CREATE OR REPLACE FUNCTION pg_temp.boleta(p_cli bigint, p_total numeric, p_t uuid, p_estado text, p_dias int,
                                            p_ad uuid) RETURNS bigint
  LANGUAGE plpgsql AS $f$
  DECLARE v_id bigint;
  BEGIN
    INSERT INTO public.pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id,
                                creado_por, sucursal_id, transportista_id, fecha_entrega)
    VALUES (p_cli, public._tablero_hoy() - p_dias, p_estado, p_total, 0, 'pendiente', 'app', p_ad, p_ad, 1, p_t,
            CASE WHEN p_estado = 'entregado' THEN now() - make_interval(days => p_dias) END)
    RETURNING id INTO v_id;
    -- P4: una asignada de hoy va al recorrido de hoy de su chofer.
    IF p_estado = 'asignado' AND p_dias = 0 AND p_t IS NOT NULL THEN
      INSERT INTO public.recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id)
      SELECT r.id, v_id, 1, 1 FROM public.recorridos r
       WHERE r.transportista_id = p_t AND r.fecha = public._tablero_hoy() ORDER BY r.id LIMIT 1;
    END IF;
    RETURN v_id;
  END $f$;
  -- Una boleta con renglones (p_cant × p_precio del producto), armada por el alta como el admin, asignada
  -- a p_t y en su recorrido de hoy (para las salvedades de M3).
  CREATE OR REPLACE FUNCTION pg_temp.boleta_items(p_ad uuid, p_cli bigint, p_prod bigint, p_cant int, p_precio numeric,
                                                  p_t uuid) RETURNS bigint
  LANGUAGE plpgsql AS $f$
  DECLARE v_j jsonb; v_id bigint;
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_ad, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', p_ad::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', '1')::text, true);
    PERFORM set_config('app.omitir_minimo_pedido', '1', true);
    v_j := public.crear_pedido_completo(p_cli, p_cant * p_precio, p_ad,
             jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'cantidad', p_cant, 'precio_unitario', p_precio)),
             'ensayo R1699');
    PERFORM set_config('app.omitir_minimo_pedido', '', true);
    PERFORM set_config('request.jwt.claims', '', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.headers', '', true);
    IF NOT COALESCE((v_j->>'success')::boolean, false) THEN
      RAISE EXCEPTION 'no se armó la boleta: %', v_j;
    END IF;
    v_id := (v_j->>'pedido_id')::bigint;
    UPDATE public.pedidos SET estado = 'asignado', transportista_id = p_t WHERE id = v_id;
    INSERT INTO public.recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id)
    SELECT r.id, v_id, 1, 1 FROM public.recorridos r
     WHERE r.transportista_id = p_t AND r.fecha = public._tablero_hoy() ORDER BY r.id LIMIT 1;
    RETURN v_id;
  END $f$;
  -- Reemplaza p_de por p_a en la definición vigente de p_f (p_veces ocurrencias exactas): si el
  -- texto cambió, el mutante falla en voz alta en vez de no mutar nada.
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

  -- --------------------------------------------------- A1 y S1 · contraboleta -
  v_ba := pg_temp.boleta(v_c[1], 1000, v_t2, 'entregado', 3, v_ad);
  v_bh := pg_temp.boleta(v_c[1], 500, v_t, 'asignado', 0, v_ad);
  v_txt := pg_temp.r(v_t, format('SELECT public.cobro_reparto_cliente(%s)::text', v_c[1]));
  v_j := CASE WHEN v_txt LIKE 'PASA %' THEN substr(v_txt, 6)::jsonb END;
  IF v_j IS NULL OR (v_j->>'debe')::numeric <> 1500 OR (v_j->>'a_favor')::numeric <> 0
     OR (v_j->>'margen_redondeo')::numeric <> 70 OR jsonb_array_length(v_j->'boletas') <> 2
     OR (v_j->'boletas'->0->>'id')::bigint <> v_ba OR (v_j->'boletas'->0->>'del_que_cobra')::boolean
     OR NOT (v_j->'boletas'->1->>'del_que_cobra')::boolean THEN
    v_fallas := v_fallas || ('S1 · el saldo antes de A1: ' || v_txt);
  END IF;
  v_caja := pg_temp.caja(v_t);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[1], ARRAY[v_ba], pg_temp.ef(1000)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_ba) <> 0 OR pg_temp.falta(v_bh) <> 500
     OR pg_temp.caja(v_t) <> v_caja + 1000
     OR EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_ba AND cobrado_por IS DISTINCT FROM v_t) THEN
    v_fallas := v_fallas || format('A1 · contraboleta: %s (BA %s, BH %s, caja %s→%s)', v_txt,
                                   pg_temp.falta(v_ba), pg_temp.falta(v_bh), v_caja, pg_temp.caja(v_t));
  END IF;
  v_txt := pg_temp.r(v_t, format('SELECT public.cobro_reparto_cliente(%s)::text', v_c[1]));
  v_j := CASE WHEN v_txt LIKE 'PASA %' THEN substr(v_txt, 6)::jsonb END;
  IF v_j IS NULL OR (v_j->>'debe')::numeric <> 500 OR jsonb_array_length(v_j->'boletas') <> 1 THEN
    v_fallas := v_fallas || ('S1 · el saldo después de A1: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------ P · permisos -
  v_txt := pg_temp.r(v_t2, format('SELECT public.cobro_reparto_cliente(%s)::text', v_c[1]));
  IF v_txt NOT LIKE '42501%' THEN v_fallas := v_fallas || ('P1 · T2 ve el saldo: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_t2, pg_temp.cr(v_c[1], ARRAY[v_bh], pg_temp.ef(500)));
  IF v_txt NOT LIKE '42501%' OR pg_temp.falta(v_bh) <> 500 THEN
    v_fallas := v_fallas || ('P1 · T2 cobra: ' || v_txt);
  END IF;
  -- MM4 · sin «lleva hoy una boleta del cliente», T2 cobra.
  BEGIN
    PERFORM pg_temp.mutar('public._cobro_reparto_quien(bigint,bigint)',
                          'WHEN public.es_transportista() AND EXISTS (', 'WHEN public.es_transportista() OR EXISTS (');
    v_txt := pg_temp.r(v_t2, format('SELECT public.cobro_reparto_cliente(%s)::text', v_c[1]));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('MM4 · P1 no muerde: ' || v_txt); END IF;

  v_txt := pg_temp.r(v_p, pg_temp.cr(v_c[1], ARRAY[v_bh], pg_temp.ef(500)));
  IF v_txt NOT LIKE '42501%' THEN v_fallas := v_fallas || ('P2 · el preventista cobra: ' || v_txt); END IF;

  v_bx := pg_temp.boleta(v_c[12], 400, v_t, 'asignado', 0, v_ad);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[1], ARRAY[v_bh, v_bx], pg_temp.ef(900)));
  IF v_txt !~ '^22023 La boleta #\d+ no es de este cliente' OR pg_temp.falta(v_bx) <> 400 OR pg_temp.falta(v_bh) <> 500 THEN
    v_fallas := v_fallas || ('P3 · otra cliente: ' || v_txt);
  END IF;
  -- MM5 · sin «la boleta es de este cliente», pasa.
  BEGIN
    PERFORM pg_temp.mutar('public._cobro_reparto_aplicar(bigint,bigint,bigint[],jsonb,date,text,text,uuid,uuid,date,boolean,bigint)',
                          'IF v_b.cliente_id IS DISTINCT FROM p_cliente_id THEN', 'IF false THEN');
    v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[1], ARRAY[v_bh, v_bx], pg_temp.ef(900)));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('MM5 · P3 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[1], ARRAY[v_ba], pg_temp.ef(100)));
  IF v_txt !~ '^22023 La boleta #\d+ ya está paga' THEN v_fallas := v_fallas || ('P3 · una boleta paga: ' || v_txt); END IF;

  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[1], ARRAY[v_bh], pg_temp.ef(500), NULL, v_hoy - 1));
  IF v_txt NOT LIKE '42501%' THEN v_fallas := v_fallas || ('P4 · el chofer con otra fecha: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.cr(v_c[1], ARRAY[v_bh], pg_temp.ef(500), NULL, v_hoy + 1));
  IF v_txt !~ '^22023 La fecha del pago .* no puede ser futura' THEN
    v_fallas := v_fallas || ('P4 · fecha futura: ' || v_txt);
  END IF;
  -- MM7 · sin el freno de la fecha futura, el admin cobra mañana.
  BEGIN
    PERFORM pg_temp.mutar('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)',
                          'IF p_fecha > v_hoy THEN', 'IF false THEN');
    v_txt := pg_temp.r(v_ad, pg_temp.cr(v_c[1], ARRAY[v_bh], pg_temp.ef(500), NULL, v_hoy + 1));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('MM7 · P4 no muerde: ' || v_txt); END IF;

  v_n := (SELECT count(*) FROM pagos WHERE cliente_id = v_c[1]);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[1], ARRAY[v_bh],
             jsonb_build_array(jsonb_build_object('monto', 'NaN', 'forma_pago', 'efectivo'))));
  IF v_txt !~ '^22023' THEN v_fallas := v_fallas || ('P5 · un NaN: ' || v_txt); END IF;
  -- MM6 · sin _monto_de_cobro, el NaN llega al CHECK de la tabla (23514), no al 22023.
  BEGIN
    PERFORM pg_temp.mutar('public._cobro_reparto_metodos(jsonb)',
                          'v_monto := public._monto_de_cobro(NULLIF(v_m.m->>''monto'', '''')::numeric);',
                          'v_monto := NULLIF(v_m.m->>''monto'', '''')::numeric;');
    v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[1], ARRAY[v_bh],
               jsonb_build_array(jsonb_build_object('monto', 'NaN', 'forma_pago', 'efectivo'))));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^23514' THEN v_fallas := v_fallas || ('MM6 · P5 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[1], ARRAY[v_bh], pg_temp.ef(0)));
  IF v_txt !~ '^22023' THEN v_fallas := v_fallas || ('P5 · un 0: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, pg_temp.cr(v_c[1], ARRAY[v_bh],
             jsonb_build_array(jsonb_build_object('monto', 500, 'forma_pago', 'adelanto_sueldo'))));
  IF v_txt !~ '^22023 Forma de pago invalida' THEN v_fallas := v_fallas || ('P5 · un adelanto: ' || v_txt); END IF;
  IF (SELECT count(*) FROM pagos WHERE cliente_id = v_c[1]) <> v_n THEN
    v_fallas := v_fallas || text 'P5 · entró un pago rechazado';
  END IF;

  -- --------------------------------------------------- A2 · cobrar de más ---
  v_b := v_b || pg_temp.boleta(v_c[2], 500, v_t, 'asignado', 0, v_ad);   -- v_b[1]
  v_caja := pg_temp.caja(v_t);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[2], ARRAY[v_b[1]], pg_temp.ef(700)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b[1]) <> 0 OR pg_temp.a_favor(v_c[2]) <> 200
     OR pg_temp.caja(v_t) <> v_caja + 700
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE cliente_id = v_c[2] AND pedido_id IS NULL AND a_cuenta
                      AND cobrado_por = v_t AND monto = 200) THEN
    v_fallas := v_fallas || format('A2 · cobrar de más: %s (falta %s, a favor %s, caja %s→%s)', v_txt,
                                   pg_temp.falta(v_b[1]), pg_temp.a_favor(v_c[2]), v_caja, pg_temp.caja(v_t));
  END IF;

  -- ------------------------------------------------ A3 · redondeo de más ---
  v_b := v_b || pg_temp.boleta(v_c[3], 3571, v_t, 'asignado', 0, v_ad);  -- v_b[2]
  v_caja := pg_temp.caja(v_t);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[3], ARRAY[v_b[2]], pg_temp.ef(3580)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b[2]) <> 0 OR pg_temp.a_favor(v_c[3]) <> 0
     OR pg_temp.caja(v_t) <> v_caja + 3580
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_b[2] AND monto = 3571 AND redondeo = 9) THEN
    v_fallas := v_fallas || format('A3 · redondeo de más: %s (falta %s, a favor %s, caja %s→%s)', v_txt,
                                   pg_temp.falta(v_b[2]), pg_temp.a_favor(v_c[3]), v_caja, pg_temp.caja(v_t));
  END IF;
  -- MM2 · sin el redondeo en _rendicion_pagos, la caja de T sube 3.571.
  BEGIN
    PERFORM pg_temp.mutar('public._rendicion_pagos(bigint,date,date,bigint)',
                          'pg.monto + pg.redondeo,', 'pg.monto,');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = (pg_temp.caja(v_t) - v_caja)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '3571.00' THEN v_fallas := v_fallas || ('MM2 · A3 no muerde: ' || v_txt); END IF;

  -- ----------------------------------------------- A4 · redondeo de menos ---
  v_b := v_b || pg_temp.boleta(v_c[4], 3571, v_t, 'asignado', 0, v_ad);  -- v_b[3]
  v_caja := pg_temp.caja(v_t);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[4], ARRAY[v_b[3]], pg_temp.ef(3550)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b[3]) <> 0 OR pg_temp.a_favor(v_c[4]) <> 0
     OR pg_temp.caja(v_t) <> v_caja + 3550
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_b[3] AND monto = 3571 AND redondeo = -21) THEN
    v_fallas := v_fallas || format('A4 · redondeo de menos: %s (falta %s, caja %s→%s)', v_txt,
                                   pg_temp.falta(v_b[3]), v_caja, pg_temp.caja(v_t));
  END IF;

  -- ------------------------------------- A5 · dos boletas y dos formas ---
  v_b := v_b || pg_temp.boleta(v_c[5], 1000, v_t2, 'entregado', 5, v_ad);  -- v_b[4]
  v_b := v_b || pg_temp.boleta(v_c[5], 2571, v_t, 'asignado', 0, v_ad);    -- v_b[5]
  v_caja := pg_temp.caja(v_t);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[5], ARRAY[v_b[5], v_b[4]],
             jsonb_build_array(jsonb_build_object('monto', 1550, 'forma_pago', 'efectivo'),
                               jsonb_build_object('monto', 2000, 'forma_pago', 'transferencia'))));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b[4]) <> 0 OR pg_temp.falta(v_b[5]) <> 0
     OR pg_temp.a_favor(v_c[5]) <> 0 OR pg_temp.caja(v_t) <> v_caja + 1550
     OR (SELECT sum(monto) FROM pagos WHERE cliente_id = v_c[5] AND forma_pago = 'transferencia') <> 2000
     OR (SELECT sum(monto) FROM pagos WHERE pedido_id = v_b[4] AND forma_pago = 'transferencia') <> 1000
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_b[5] AND forma_pago = 'efectivo'
                      AND monto = 1571 AND redondeo = -21)
     OR EXISTS (SELECT 1 FROM pagos WHERE cliente_id = v_c[5] AND forma_pago = 'transferencia' AND redondeo <> 0) THEN
    v_fallas := v_fallas || format('A5 · dos boletas y dos formas: %s (faltan %s y %s, caja %s→%s)', v_txt,
                                   pg_temp.falta(v_b[4]), pg_temp.falta(v_b[5]), v_caja, pg_temp.caja(v_t));
  END IF;

  -- ---------------------------------- A6 · P7: el redondeo se aplica siempre -
  -- No hay cómo apagarlo (la firma vieja, con p_redondear, no existe) y C6, que debe $ 3.571 y paga
  -- $ 3.550, queda saldado.
  v_b := v_b || pg_temp.boleta(v_c[6], 3571, v_t, 'asignado', 0, v_ad);  -- v_b[6]
  IF to_regprocedure('public.cobrar_en_reparto(bigint,bigint[],jsonb,date,boolean,text,text,uuid,uuid)') IS NOT NULL THEN
    v_fallas := v_fallas || text 'A6 · sigue la firma con p_redondear';
  END IF;
  -- MM13 · con el redondeo de menos apagado, C6 queda debiendo $ 21.
  BEGIN
    PERFORM pg_temp.mutar('public._cobro_reparto_aplicar(bigint,bigint,bigint[],jsonb,date,text,text,uuid,uuid,date,boolean,bigint)',
                          '    IF v_se_puede THEN', '    IF v_se_puede AND false THEN');
    v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[6], ARRAY[v_b[6]], pg_temp.ef(3550)));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.falta(v_b[6])::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '21.00' THEN v_fallas := v_fallas || ('MM13 · A6 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[6], ARRAY[v_b[6]], pg_temp.ef(3550)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b[6]) <> 0
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_b[6] AND redondeo = -21) THEN
    v_fallas := v_fallas || format('A6 · siempre se redondea: %s (falta %s)', v_txt, pg_temp.falta(v_b[6]));
  END IF;
  v_b := v_b || pg_temp.boleta(v_c[7], 3571, v_t, 'asignado', 0, v_ad);  -- v_b[7]
  -- MM1 · sin «dentro del margen», A7 redondea los $ 71.
  BEGIN
    PERFORM pg_temp.mutar('public._cobro_reparto_aplicar(bigint,bigint,bigint[],jsonb,date,text,text,uuid,uuid,date,boolean,bigint)',
                          'v_se_puede := v_corto <= v_margen;', 'v_se_puede := true;');
    v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[7], ARRAY[v_b[7]], pg_temp.ef(3500)));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.falta(v_b[7])::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '0.00' THEN v_fallas := v_fallas || ('MM1 · A7 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[7], ARRAY[v_b[7]], pg_temp.ef(3500)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b[7]) <> 71 THEN
    v_fallas := v_fallas || format('A7 · fuera del margen: %s (falta %s)', v_txt, pg_temp.falta(v_b[7]));
  END IF;

  -- --------------------------------------------- A8 · sin efectivo, a favor -
  v_b := v_b || pg_temp.boleta(v_c[8], 3571, v_t, 'asignado', 0, v_ad);  -- v_b[8]
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[8], ARRAY[v_b[8]],
             jsonb_build_array(jsonb_build_object('monto', 3580, 'forma_pago', 'transferencia'))));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b[8]) <> 0 OR pg_temp.a_favor(v_c[8]) <> 9 THEN
    v_fallas := v_fallas || format('A8 · sin efectivo: %s (a favor %s)', v_txt, pg_temp.a_favor(v_c[8]));
  END IF;

  -- ------------------------------------------ A9 · lo de más paga por FIFO -
  v_bv := pg_temp.boleta(v_c[9], 300, v_t2, 'entregado', 2, v_ad);
  v_b := v_b || pg_temp.boleta(v_c[9], 500, v_t, 'asignado', 0, v_ad);  -- v_b[9]
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[9], ARRAY[v_b[9]], pg_temp.ef(1000)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b[9]) <> 0 OR pg_temp.falta(v_bv) <> 0
     OR pg_temp.a_favor(v_c[9]) <> 200
     OR (substr(v_txt, 6)::jsonb->'por_fifo'->0->>'aplicado')::numeric <> 300 THEN
    v_fallas := v_fallas || format('A9 · FIFO de lo de más: %s (BV %s, a favor %s)', v_txt,
                                   pg_temp.falta(v_bv), pg_temp.a_favor(v_c[9]));
  END IF;
  -- N3: lo que pagó la boleta no elegida es crédito (a cuenta), y el de la elegida no.
  IF NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_bv AND a_cuenta)
     OR EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_b[9] AND a_cuenta) THEN
    v_fallas := v_fallas || text 'A9 · N3: lo de más no quedó a cuenta';
  END IF;
  -- MM22 · sin la marca, lo de más que paga la boleta no elegida es un cobro común.
  BEGIN
    PERFORM pg_temp.mutar('public._cobro_reparto_pagar_otras(bigint,bigint,bigint[],numeric,text,date,text,text,uuid,uuid,bigint,bigint,uuid,date)',
                          'p_sucursal_id, p_cobrador, true, p_origen, p_origen)',
                          'p_sucursal_id, p_cobrador, false, p_origen, p_origen)');
    v_q1 := pg_temp.boleta(v_c[21], 300, v_t2, 'entregado', 2, v_ad);
    v_q2 := pg_temp.boleta(v_c[21], 500, v_t, 'asignado', 0, v_ad);
    v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[21], ARRAY[v_q2], pg_temp.ef(800)));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU',
      MESSAGE = (SELECT bool_or(a_cuenta)::text FROM pagos WHERE pedido_id = v_q1);
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'false' THEN v_fallas := v_fallas || ('MM22 · A9 no muerde: ' || v_txt); END IF;

  -- ------------------------- T1 y T2 · una transferencia por cobro (M4) -
  -- C13: tres boletas de $ 1.000 (de T, de hoy).
  v_q1 := pg_temp.boleta(v_c[13], 1000, v_t, 'asignado', 0, v_ad);
  v_q2 := pg_temp.boleta(v_c[13], 1000, v_t, 'asignado', 0, v_ad);
  v_q3 := pg_temp.boleta(v_c[13], 1000, v_t, 'asignado', 0, v_ad);
  v_j := jsonb_build_array(jsonb_build_object('monto', 1500, 'forma_pago', 'transferencia'),
                           jsonb_build_object('monto', 1500, 'forma_pago', 'transferencia'));
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[13], ARRAY[v_q1, v_q2, v_q3], v_j));
  IF v_txt !~ '^22023 Una sola transferencia por cobro'
     OR EXISTS (SELECT 1 FROM pagos WHERE cliente_id = v_c[13]) THEN
    v_fallas := v_fallas || ('T1 · dos transferencias en un cobro: ' || v_txt);
  END IF;
  -- MM10 · sin el freno, el cobro pasa y la 566 arma una de $ 2.500 y otra de $ 500.
  BEGIN
    PERFORM pg_temp.mutar('public._cobro_reparto_metodos(jsonb)',
                          'IF v_transf > 1 THEN', 'IF v_transf > 9 THEN');
    v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[13], ARRAY[v_q1, v_q2, v_q3], v_j));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt || ' · ' ||
      (SELECT string_agg(monto::text, ',' ORDER BY monto DESC) FROM transferencias_verificacion WHERE cliente_id = v_c[13]);
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^PASA .* · 2500\.00,500\.00$' THEN v_fallas := v_fallas || ('MM10 · T1 no muerde: ' || v_txt); END IF;
  -- T2 · una sola transferencia de $ 3.000 por las tres boletas: UNA transferencia a verificar de $ 3.000.
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[13], ARRAY[v_q1, v_q2, v_q3],
             jsonb_build_array(jsonb_build_object('monto', 3000, 'forma_pago', 'transferencia'))));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_q1) + pg_temp.falta(v_q2) + pg_temp.falta(v_q3) <> 0
     OR (SELECT string_agg(monto::text, ',') FROM transferencias_verificacion WHERE cliente_id = v_c[13]) IS DISTINCT FROM '3000.00' THEN
    v_fallas := v_fallas || ('T2 · una transferencia por tres boletas: ' || v_txt);
  END IF;

  -- -------------------- A12 · lo de más paga la boleta de la parada (B5) -
  -- C14: la boleta de la parada BP ($ 500, de T) y una anterior BV ($ 800). T elige sólo BV y el cliente
  -- paga $ 1.300: los $ 500 de más pagan BP por FIFO, y el server lo dice (por_fifo, con lo que le queda).
  v_bv := pg_temp.boleta(v_c[14], 800, v_t2, 'entregado', 4, v_ad);
  v_bp := pg_temp.boleta(v_c[14], 500, v_t, 'asignado', 0, v_ad);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[14], ARRAY[v_bv], pg_temp.ef(1300)));
  v_j := CASE WHEN v_txt LIKE 'PASA %' THEN substr(v_txt, 6)::jsonb END;
  IF v_j IS NULL OR pg_temp.falta(v_bp) <> 0 OR pg_temp.falta(v_bv) <> 0
     OR (v_j->'por_fifo') IS DISTINCT FROM jsonb_build_array(jsonb_build_object('pedido_id', v_bp, 'aplicado', 500.00, 'queda', 0.00))
     OR (v_j->'boletas'->0->>'queda')::numeric <> 0 THEN
    v_fallas := v_fallas || ('A12 · lo de más pagó la boleta de la parada: ' || v_txt);
  END IF;
  -- MM11 · sin mirar los pagos de lo de más, por_fifo sale vacío.
  BEGIN
    PERFORM pg_temp.mutar('public._cobro_reparto_aplicar(bigint,bigint,bigint[],jsonb,date,text,text,uuid,uuid,date,boolean,bigint)',
                          'FROM unnest(o_b, o_monto) AS u(pb, pm)', 'FROM unnest(o_b, o_monto) AS u(pb, pm) WHERE false');
    v_bv := pg_temp.boleta(v_c[14], 800, v_t2, 'entregado', 4, v_ad);
    v_bp := pg_temp.boleta(v_c[14], 500, v_t, 'asignado', 0, v_ad);
    v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[14], ARRAY[v_bv], pg_temp.ef(1300)));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = COALESCE(substr(v_txt, 6)::jsonb->>'por_fifo', v_txt);
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '[]' THEN v_fallas := v_fallas || ('MM11 · A12 no muerde: ' || v_txt); END IF;

  -- ----------------------------------------------- A10 · margen 0 --------
  UPDATE politicas_comerciales SET margen_redondeo_cobro = 0 WHERE sucursal_id = 1;
  v_b := v_b || pg_temp.boleta(v_c[10], 3571, v_t, 'asignado', 0, v_ad);  -- v_b[10]
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[10], ARRAY[v_b[10]], pg_temp.ef(3580)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b[10]) <> 0 OR pg_temp.a_favor(v_c[10]) <> 9
     OR EXISTS (SELECT 1 FROM pagos WHERE cliente_id = v_c[10] AND redondeo <> 0) THEN
    v_fallas := v_fallas || format('A10 · margen 0: %s (a favor %s)', v_txt, pg_temp.a_favor(v_c[10]));
  END IF;
  UPDATE politicas_comerciales SET margen_redondeo_cobro = 70 WHERE sucursal_id = 1;

  -- ------------------------------------------ A11 · el efectivo al final --
  v_b := v_b || pg_temp.boleta(v_c[11], 3571, v_t, 'asignado', 0, v_ad);  -- v_b[11]
  v_j := jsonb_build_array(jsonb_build_object('monto', 3000, 'forma_pago', 'efectivo'),
                           jsonb_build_object('monto', 580, 'forma_pago', 'transferencia'));
  -- MM3 · sin el efectivo al final, la transferencia queda en $ 571.
  BEGIN
    PERFORM pg_temp.mutar('public._cobro_reparto_metodos(jsonb)',
                          'ORDER BY (trim(t.m->>''forma_pago'') = ''efectivo''), t.i', 'ORDER BY t.i');
    v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[11], ARRAY[v_b[11]], v_j));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU',
      MESSAGE = (SELECT COALESCE(sum(monto), 0) FROM pagos WHERE pedido_id = v_b[11] AND forma_pago = 'transferencia')::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '571.00' THEN v_fallas := v_fallas || ('MM3 · A11 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[11], ARRAY[v_b[11]], v_j));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b[11]) <> 0 OR pg_temp.a_favor(v_c[11]) <> 0
     OR (SELECT sum(monto) FROM pagos WHERE pedido_id = v_b[11] AND forma_pago = 'transferencia') <> 580
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_b[11] AND forma_pago = 'efectivo'
                      AND monto = 2991 AND redondeo = 9) THEN
    v_fallas := v_fallas || ('A11 · el efectivo al final: ' || v_txt);
  END IF;

  -- -------------------------------------------- P6 · el encargado cobra ---
  v_txt := pg_temp.r(v_e, pg_temp.cr(v_c[1], ARRAY[v_bh], pg_temp.ef(500)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_bh) <> 0
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_bh AND cobrado_por = v_e) THEN
    v_fallas := v_fallas || ('P6 · el encargado: ' || v_txt);
  END IF;

  -- -------------------------------------------------- I1 · idempotencia ---
  v_bx := pg_temp.boleta(v_c[12], 600, v_t, 'asignado', 0, v_ad);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[12], ARRAY[v_bx], pg_temp.ef(300), v_clave));
  v_n := (SELECT count(*) FROM pagos WHERE pedido_id = v_bx);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[12], ARRAY[v_bx], pg_temp.ef(300), v_clave));
  IF v_txt NOT LIKE 'PASA%' OR (substr(v_txt, 6)::jsonb->>'idempotent_replay') IS DISTINCT FROM 'true'
     OR (SELECT count(*) FROM pagos WHERE pedido_id = v_bx) <> v_n OR pg_temp.falta(v_bx) <> 300 THEN
    v_fallas := v_fallas || ('I1 · el reintento: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[12], ARRAY[v_bx],
             jsonb_build_array(jsonb_build_object('monto', 300, 'forma_pago', 'transferencia')), v_clave));
  IF v_txt !~ '^22023' OR pg_temp.falta(v_bx) <> 300 THEN
    v_fallas := v_fallas || ('I1 · la misma clave con otra forma: ' || v_txt);
  END IF;
  -- MM9 · sin las formas en el contenido, ese reintento se toma como el mismo cobro.
  BEGIN
    PERFORM pg_temp.mutar('public.cobrar_en_reparto(bigint,bigint[],jsonb,date,text,text,uuid,uuid)',
                          E',
      ''metodos'',    p_metodos)', ')');
    -- Una clave nueva la siembra el primer llamado (sin formas); el segundo, con otras formas, es replay.
    v_clave := gen_random_uuid();
    PERFORM pg_temp.r(v_t, pg_temp.cr(v_c[12], ARRAY[v_bx], pg_temp.ef(100), v_clave));
    v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[12], ARRAY[v_bx],
               jsonb_build_array(jsonb_build_object('monto', 100, 'forma_pago', 'transferencia')), v_clave));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ 'idempotent_replay' THEN v_fallas := v_fallas || ('MM9 · I1 no muerde: ' || v_txt); END IF;

  -- C24: T2 cobra $ 3.550 de $ 3.571 (redondeo −21), antes de que se le confirme la rendición (R1).
  v_bp := pg_temp.boleta(v_c[24], 3571, v_t2, 'asignado', 0, v_ad);
  v_txt := pg_temp.r(v_t2, pg_temp.cr(v_c[24], ARRAY[v_bp], pg_temp.ef(3550)));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('R1 · el cobro −21 de T2: ' || v_txt); END IF;
  -- --------------------------------------- R1 · la foto guarda la plata ---
  v_b := v_b || pg_temp.boleta(v_c[12], 3571, v_t2, 'asignado', 0, v_ad);  -- v_b[12]
  v_txt := pg_temp.r(v_t2, pg_temp.cr(v_c[12], ARRAY[v_b[12]], pg_temp.ef(3580)));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('R1 · el cobro de T2: ' || v_txt); END IF;
  INSERT INTO rendiciones_control (fecha, transportista_id, sucursal_id, estado, controlada_por, controlada_at)
  VALUES (v_hoy, v_t2, 1, 'confirmada', v_ad, now()) RETURNING id INTO v_rc;
  IF NOT EXISTS (SELECT 1 FROM rendicion_pagos_confirmados fo JOIN pagos pg ON pg.id = fo.pago_id
                  WHERE fo.rendicion_id = v_rc AND pg.pedido_id = v_b[12] AND fo.monto = 3580) THEN
    v_fallas := v_fallas || format('R1 · la foto no guardó $ 3.580: %s',
      (SELECT jsonb_agg(jsonb_build_object('pago', fo.pago_id, 'monto', fo.monto))
         FROM rendicion_pagos_confirmados fo WHERE fo.rendicion_id = v_rc));
  END IF;

  -- --------------------------------------------------- K · los CHECK -----
  v_txt := pg_temp.r(NULL, format('INSERT INTO public.pagos (cliente_id, pedido_id, monto, forma_pago, fecha, sucursal_id, redondeo, cobrado_por)
                                   VALUES (%s, %s, 10, ''transferencia'', public._tablero_hoy(), 1, 5, %L) RETURNING id::text', v_c[12], v_bx, v_t));
  IF v_txt NOT LIKE '23514%pagos_redondeo_solo_efectivo%' THEN v_fallas := v_fallas || ('K1 · transferencia: ' || v_txt); END IF;
  v_txt := pg_temp.r(NULL, format('INSERT INTO public.pagos (cliente_id, pedido_id, monto, forma_pago, fecha, sucursal_id, redondeo, cobrado_por)
                                   VALUES (%s, %s, 10, ''efectivo'', public._tablero_hoy(), 1, ''NaN'', %L) RETURNING id::text', v_c[12], v_bx, v_t));
  IF v_txt NOT LIKE '23514%pagos_redondeo_rango%' THEN v_fallas := v_fallas || ('K1 · NaN: ' || v_txt); END IF;
  v_txt := pg_temp.r(NULL, format('INSERT INTO public.pagos (cliente_id, pedido_id, monto, forma_pago, fecha, sucursal_id, redondeo, cobrado_por)
                                   VALUES (%s, %s, 10, ''efectivo'', public._tablero_hoy(), 1, -11, %L) RETURNING id::text', v_c[12], v_bx, v_t));
  IF v_txt NOT LIKE '23514%pagos_redondeo_plata_no_negativa%' THEN v_fallas := v_fallas || ('K1 · plata negativa: ' || v_txt); END IF;
  -- M1/M2: un pago suelto (saldo a favor) no lleva redondeo.
  v_txt := pg_temp.r(NULL, format('INSERT INTO public.pagos (cliente_id, pedido_id, monto, forma_pago, fecha, sucursal_id, redondeo, cobrado_por, a_cuenta)
                                   VALUES (%s, NULL, 10, ''efectivo'', public._tablero_hoy(), 1, 5, %L, true) RETURNING id::text', v_c[12], v_t));
  IF v_txt NOT LIKE '23514%pagos_redondeo_en_cobro%' THEN v_fallas := v_fallas || ('K1 · redondeo suelto: ' || v_txt); END IF;
  v_txt := pg_temp.r(NULL, 'UPDATE public.politicas_comerciales SET margen_redondeo_cobro = ''NaN'' WHERE sucursal_id = 1 RETURNING 1::text');
  IF v_txt NOT LIKE '23514%' THEN v_fallas := v_fallas || ('K1 · margen NaN: ' || v_txt); END IF;

  -- K3 · B1: corregir a transferencia el cobro de A3 (efectivo, monto 3.571, redondeo +9) se rechaza con
  -- el motivo, no con el 23514 del CHECK.
  v_id := (SELECT id FROM pagos WHERE pedido_id = v_b[2] AND redondeo = 9);
  v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''transferencia'')::text', v_id));
  IF v_txt !~ '^22023 Este cobro tiene redondeo: cancela \$ 3571\.00 pero entraron \$ 3580\.00 en efectivo'
     OR (SELECT forma_pago FROM pagos WHERE id = v_id) <> 'efectivo' THEN
    v_fallas := v_fallas || ('K3 · corregir la forma de un cobro con redondeo: ' || v_txt);
  END IF;
  -- MM12 · sin el trigger, el mismo cambio da el 23514 crudo del CHECK.
  BEGIN
    EXECUTE 'ALTER TABLE public.pagos DISABLE TRIGGER trg_pagos_redondeo_solo_efectivo';
    v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''transferencia'')::text', v_id));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^23514' THEN v_fallas := v_fallas || ('MM12 · K3 no muerde: ' || v_txt); END IF;

  -- ------------------------------------- PA · boletas que no salieron (dueño 02/12) -
  -- C15: una pendiente BPd ($ 800, no salió) y la de hoy BH ($ 500, en el recorrido de T).
  v_q1 := pg_temp.boleta(v_c[15], 800, NULL, 'pendiente', 1, v_ad);
  v_q2 := pg_temp.boleta(v_c[15], 500, v_t, 'asignado', 0, v_ad);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[15], ARRAY[v_q1], pg_temp.ef(800)));
  IF v_txt !~ '^22023 La boleta #\d+ no se cobra en el reparto' OR pg_temp.falta(v_q1) <> 800 THEN
    v_fallas := v_fallas || ('PA1 · cobró una pendiente: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_t, format('SELECT public.cobro_reparto_cliente(%s)::text', v_c[15]));
  v_j := CASE WHEN v_txt LIKE 'PASA %' THEN substr(v_txt, 6)::jsonb END;
  IF v_j IS NULL OR jsonb_array_length(v_j->'boletas') <> 1 OR (v_j->>'debe_no_cobrable')::numeric <> 800 THEN
    v_fallas := v_fallas || ('PA1 · el saldo ofrece la pendiente: ' || v_txt);
  END IF;
  -- MM14 · con toda boleta cobrable, T cobra la pendiente.
  BEGIN
    PERFORM pg_temp.mutar('public._cobro_reparto_cobrable(bigint,text,uuid,date)',
                          'SELECT p_estado = ''entregado''', 'SELECT true OR p_estado = ''entregado''');
    v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[15], ARRAY[v_q1], pg_temp.ef(800)));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('MM14 · PA1 no muerde: ' || v_txt); END IF;
  -- PA2 · lo de más no paga la pendiente: $ 1.000 sobre BH ($ 500) dejan $ 500 a favor y BPd sigue en $ 800.
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[15], ARRAY[v_q2], pg_temp.ef(1000)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_q2) <> 0 OR pg_temp.falta(v_q1) <> 800
     OR pg_temp.a_favor(v_c[15]) <> 500 THEN
    v_fallas := v_fallas || format('PA2 · lo de más pagó la pendiente: %s (BPd %s, a favor %s)', v_txt,
                                   pg_temp.falta(v_q1), pg_temp.a_favor(v_c[15]));
  END IF;

  -- ---------------------------------------- P4b · «lleva hoy» mira el día (dueño 02/12) -
  -- C16: una boleta asignada a T de hace 10 días, en un recorrido de ese día, y ninguna de hoy.
  v_q3 := pg_temp.boleta(v_c[16], 1000, v_t, 'asignado', 10, v_ad);
  INSERT INTO recorridos (transportista_id, fecha, estado, sucursal_id)
  VALUES (v_t, v_hoy - 10, 'en_curso', 1) RETURNING id INTO v_id;
  INSERT INTO recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id) VALUES (v_id, v_q3, 1, 1);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[16], ARRAY[v_q3], pg_temp.ef(1000)));
  IF v_txt NOT LIKE '42501%' OR pg_temp.falta(v_q3) <> 1000 THEN
    v_fallas := v_fallas || ('P4b · cobró con un recorrido viejo: ' || v_txt);
  END IF;
  -- MM15 · sin mirar el día del recorrido, T cobra.
  BEGIN
    PERFORM pg_temp.mutar('public._cobro_reparto_lleva_hoy(bigint)', 'AND r.fecha = public._tablero_hoy()', '');
    v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[16], ARRAY[v_q3], pg_temp.ef(1000)));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('MM15 · P4b no muerde: ' || v_txt); END IF;

  -- ------------------------------------------- PB · el redondeo es lo último (dueño 02/12) -
  -- PB1 (de más): C17 debe $ 3.571 de hoy y $ 2.000 de una vieja (entregada). Paga $ 3.580 eligiendo la
  -- de hoy: los $ 9 van a la vieja (queda debiendo $ 1.991) y no hay redondeo.
  v_q1 := pg_temp.boleta(v_c[17], 2000, v_t2, 'entregado', 6, v_ad);
  v_q2 := pg_temp.boleta(v_c[17], 3571, v_t, 'asignado', 0, v_ad);
  -- MM16 · sin pagar las otras cobrables con lo de más, los $ 9 se redondean.
  BEGIN
    PERFORM pg_temp.mutar('public._cobro_reparto_aplicar(bigint,bigint,bigint[],jsonb,date,text,text,uuid,uuid,date,boolean,bigint)',
                          'NULL), x_monto[j], x_forma[j],', 'NULL), 0, x_forma[j],');
    v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[17], ARRAY[v_q2], pg_temp.ef(3580)));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.falta(v_q1)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '2000.00' THEN v_fallas := v_fallas || ('MM16 · PB1 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[17], ARRAY[v_q2], pg_temp.ef(3580)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_q2) <> 0 OR pg_temp.falta(v_q1) <> 1991
     OR (substr(v_txt, 6)::jsonb->>'redondeo')::numeric <> 0
     OR EXISTS (SELECT 1 FROM pagos WHERE cliente_id = v_c[17] AND redondeo <> 0) THEN
    v_fallas := v_fallas || format('PB1 · de más con otra deuda: %s (vieja %s)', v_txt, pg_temp.falta(v_q1));
  END IF;
  -- PB2 (de menos, decisión del dueño 02/12): C18 debe $ 3.571, tiene $ 10 a favor sueltos y paga
  -- $ 3.550: se redondean los $ 21 directo y los $ 10 siguen a favor. La caja de T sube $ 3.550.
  v_q3 := pg_temp.boleta(v_c[18], 3571, v_t, 'asignado', 0, v_ad);
  INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, a_cuenta, cobrado_por)
  VALUES (v_c[18], NULL, 10, 'efectivo', v_hoy, v_ad, 1, true, v_e);
  v_caja := pg_temp.caja(v_t);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[18], ARRAY[v_q3], pg_temp.ef(3550)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_q3) <> 0 OR pg_temp.a_favor(v_c[18]) <> 10
     OR (substr(v_txt, 6)::jsonb->>'redondeo')::numeric <> -21
     OR pg_temp.caja(v_t) <> v_caja + 3550 THEN
    v_fallas := v_fallas || format('PB2 · de menos con saldo a favor: %s (a favor %s, caja %s→%s)', v_txt,
                                   pg_temp.a_favor(v_c[18]), v_caja, pg_temp.caja(v_t));
  END IF;

  -- -------------------------------------- O1 · P7: la oficina deshace un redondeo -
  -- El camino de hoy: el admin anula el cobro de A4 (monto 3.571, redondeo −21) y lo carga de nuevo por
  -- $ 3.550 a nombre de T. La boleta queda debiendo $ 21 y la caja de T no cambia.
  v_caja := pg_temp.caja(v_t);
  v_id := (SELECT id FROM pagos WHERE pedido_id = v_b[3] AND redondeo = -21);
  v_txt := pg_temp.r(v_ad, format('DELETE FROM public.pagos WHERE id = %s RETURNING id::text', v_id));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('O1 · el admin no anuló el cobro: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy(), NULL, NULL, NULL, %L::uuid)::text',
                                  v_b[3], pg_temp.ef(3550), v_t));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b[3]) <> 21 OR pg_temp.caja(v_t) <> v_caja
     OR EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_b[3] AND redondeo <> 0) THEN
    v_fallas := v_fallas || format('O1 · deshacer el redondeo: %s (falta %s, caja %s→%s)', v_txt,
                                   pg_temp.falta(v_b[3]), v_caja, pg_temp.caja(v_t));
  END IF;

  -- ------------------------------------------ M1 · PD: el cobro redondeado que queda suelto -
  -- C19: T cobra $ 3.550 de $ 3.571 (redondeo −21); el admin cancela la boleta: el cobro queda a favor
  -- por lo que entró ($ 3.550), sin redondeo, y la caja de T no cambia.
  v_q1 := pg_temp.boleta(v_c[19], 3571, v_t, 'asignado', 0, v_ad);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[19], ARRAY[v_q1], pg_temp.ef(3550)));
  v_caja := pg_temp.caja(v_t);
  -- MM18 · sin el trigger que suelta el redondeo, la cancelación choca con el CHECK.
  BEGIN
    EXECUTE 'ALTER TABLE public.pagos DISABLE TRIGGER trg_pagos_a_redondeo_al_soltar';
    v_txt := pg_temp.r(v_ad, format('SELECT public.cancelar_pedido_con_stock(%s, ''ensayo R1699'', %L::uuid)::text', v_q1, v_ad));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^23514.*pagos_redondeo_en_cobro' THEN v_fallas := v_fallas || ('MM18 · M1 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.cancelar_pedido_con_stock(%s, ''ensayo R1699'', %L::uuid)::text', v_q1, v_ad));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.a_favor(v_c[19]) <> 3550 OR pg_temp.caja(v_t) <> v_caja
     OR EXISTS (SELECT 1 FROM pagos WHERE cliente_id = v_c[19] AND redondeo <> 0) THEN
    v_fallas := v_fallas || format('M1 · cancelar un cobro redondeado: %s (a favor %s, caja %s→%s)', v_txt,
                                   pg_temp.a_favor(v_c[19]), v_caja, pg_temp.caja(v_t));
  END IF;

  -- L1 · revertir la cancelación de C19 devuelve el cobro con su redondeo: la boleta queda paga.
  -- ML1 · sin reponerlo, vuelve por lo que entró y la boleta queda debiendo $ 21.
  BEGIN
    PERFORM pg_temp.mutar('public.revertir_cancelacion_pedido(bigint,uuid)',
                          'v_red := CASE WHEN COALESCE', 'v_red := CASE WHEN false AND COALESCE');
    v_txt := pg_temp.r(v_ad, format('SELECT public.revertir_cancelacion_pedido(%s, %L::uuid)::text', v_q1, v_ad));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.falta(v_q1)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '21.00' THEN v_fallas := v_fallas || ('ML1 · L1 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.revertir_cancelacion_pedido(%s, %L::uuid)::text', v_q1, v_ad));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_q1) <> 0 OR pg_temp.a_favor(v_c[19]) <> 0
     OR pg_temp.caja(v_t) <> v_caja
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_q1 AND monto = 3571 AND redondeo = -21) THEN
    v_fallas := v_fallas || format('L1 · revertir la cancelación: %s (falta %s, a favor %s)', v_txt,
                                   pg_temp.falta(v_q1), pg_temp.a_favor(v_c[19]));
  END IF;

  -- PN · pedido_nuevo: C26 tiene una boleta de $ 1.000 (10 × $ 100) que T cobra con $ 990 (redondeo
  -- −10); el admin la pasa a C27 con «pedido_nuevo»: el cobro y su redondeo van a la boleta nueva, que
  -- queda paga, y la caja de T no cambia.
  v_q2 := pg_temp.boleta_items(v_ad, v_c[26], v_prod, 10, 100, v_t);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[26], ARRAY[v_q2], pg_temp.ef(990)));
  v_caja := pg_temp.caja(v_t);
  v_j := jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 10, 'precio_unitario', 100));
  -- MPN · con la regla de antes (soltar en todo cambio de boleta), el cobro llega por $ 990 y la boleta
  -- nueva queda debiendo $ 10.
  BEGIN
    EXECUTE 'DROP TRIGGER trg_pagos_a_redondeo_al_soltar ON public.pagos';
    EXECUTE 'CREATE TRIGGER trg_pagos_a_redondeo_al_soltar BEFORE UPDATE OF pedido_id ON public.pagos FOR EACH ROW
             WHEN (NEW.redondeo <> 0 AND OLD.pedido_id IS NOT NULL AND OLD.pedido_id IS DISTINCT FROM NEW.pedido_id)
             EXECUTE FUNCTION public.pagos_redondeo_al_soltar()';
    v_txt := pg_temp.r(v_ad, format('SELECT public.cambiar_cliente_pedido(%s, %s, %L::uuid, %L::jsonb, 1000, NULL, 0, ''ensayo R1699'', ''pedido_nuevo'')::text',
                                    v_q2, v_c[27], v_ad, v_j));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU',
      MESSAGE = COALESCE((SELECT pg_temp.falta(max(id))::text FROM pedidos WHERE cliente_id = v_c[27]), v_txt);
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '10.00' THEN v_fallas := v_fallas || ('MPN · PN no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.cambiar_cliente_pedido(%s, %s, %L::uuid, %L::jsonb, 1000, NULL, 0, ''ensayo R1699'', ''pedido_nuevo'')::text',
                                  v_q2, v_c[27], v_ad, v_j));
  v_id := (SELECT max(id) FROM pedidos WHERE cliente_id = v_c[27]);
  IF v_txt NOT LIKE 'PASA%' OR v_id IS NULL OR pg_temp.falta(v_id) <> 0 OR pg_temp.caja(v_t) <> v_caja
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_id AND monto = 1000 AND redondeo = -10) THEN
    v_fallas := v_fallas || format('PN · pedido_nuevo: %s (%s)', v_txt,
      (SELECT jsonb_agg(jsonb_build_object('pedido', p.pedido_id, 'monto', p.monto, 'redondeo', p.redondeo))
         FROM pagos p WHERE p.cliente_id IN (v_c[26], v_c[27])));
  END IF;

  -- PN2 · N1 en el excedente: C29 tiene una boleta de $ 1.000 (1.000 × $ 1) que T cobra con $ 990 (monto
  -- 1.000, redondeo −10); el admin la pasa a C30 con «pedido_nuevo» y la boleta nueva es de $ 5. Recortar
  -- el cobro a $ 5 lo dejaba sin plata (5 − 10): se mueve entero a favor de C30 por lo que entró ($ 990).
  -- Entre lo que C30 tiene a favor y lo que pagó de la nueva suman $ 990, ningún cobro vivo queda sin
  -- plata ni con redondeo, y la caja de T no cambia.
  v_q2 := pg_temp.boleta_items(v_ad, v_c[29], v_prod2, 1000, 1, v_t);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[29], ARRAY[v_q2], pg_temp.ef(990)));
  v_caja := pg_temp.caja(v_t);
  v_j := jsonb_build_array(jsonb_build_object('producto_id', v_prod2, 'cantidad', 5, 'precio_unitario', 1));
  -- MPN2 · sin N1 en el excedente, el recorte choca con pagos_redondeo_plata_no_negativa.
  BEGIN
    PERFORM pg_temp.mutar('public._pagos_excedente_a_favor(bigint)',
                          'IF v_mover < v_pago.monto - 0.005 AND (v_pago.monto - v_mover) + v_pago.redondeo <= 0.005 THEN',
                          'IF false THEN');
    v_txt := pg_temp.r(v_ad, format('SELECT public.cambiar_cliente_pedido(%s, %s, %L::uuid, %L::jsonb, 5, NULL, 0, ''ensayo R1699'', ''pedido_nuevo'')::text',
                                    v_q2, v_c[30], v_ad, v_j));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^23514.*pagos_redondeo_plata_no_negativa' THEN v_fallas := v_fallas || ('MPN2 · PN2 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.cambiar_cliente_pedido(%s, %s, %L::uuid, %L::jsonb, 5, NULL, 0, ''ensayo R1699'', ''pedido_nuevo'')::text',
                                  v_q2, v_c[30], v_ad, v_j));
  v_id := (SELECT max(id) FROM pedidos WHERE cliente_id = v_c[30]);
  IF v_txt NOT LIKE 'PASA%' OR v_id IS NULL OR pg_temp.caja(v_t) <> v_caja
     OR pg_temp.a_favor(v_c[30]) + (5 - pg_temp.falta(v_id)) <> 990
     OR EXISTS (SELECT 1 FROM pagos WHERE cliente_id IN (v_c[29], v_c[30]) AND monto + redondeo <= 0)
     OR EXISTS (SELECT 1 FROM pagos WHERE cliente_id IN (v_c[29], v_c[30]) AND redondeo <> 0) THEN
    v_fallas := v_fallas || format('PN2 · pedido_nuevo a una boleta más chica: %s (%s)', v_txt,
      (SELECT jsonb_agg(jsonb_build_object('pedido', p.pedido_id, 'monto', p.monto, 'redondeo', p.redondeo))
         FROM pagos p WHERE p.cliente_id IN (v_c[29], v_c[30])));
  END IF;

  -- ------------------------------------- M3 · la salvedad recorta y repone el redondeo -
  -- K2a (borrado entero): C20, una boleta de $ 1.000 (10 × $ 100) que T cobra con $ 990 (redondeo −10).
  -- Una salvedad de las 10 unidades borra el cobro; anularla lo repone con su redondeo: la caja de T
  -- vuelve a lo de antes (no queda pidiéndole $ 10 de más).
  v_q2 := pg_temp.boleta_items(v_ad, v_c[20], v_prod, 10, 100, v_t);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[20], ARRAY[v_q2], pg_temp.ef(990)));
  v_caja := pg_temp.caja(v_t);
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_salvedad(%s, %s, 10, ''cliente_rechaza'', ''ensayo R1699'')::text',
                                  v_q2, (SELECT min(id) FROM pedido_items WHERE pedido_id = v_q2)));
  v_sal := (SELECT max(id) FROM salvedades_items WHERE pedido_id = v_q2);
  IF v_txt NOT LIKE 'PASA%' OR v_sal IS NULL OR pg_temp.caja(v_t) <> v_caja - 990
     OR (SELECT (e->>'redondeo')::numeric FROM salvedades_items s, jsonb_array_elements(s.cobro_recortado) e
          WHERE s.id = v_sal) <> -10 THEN
    v_fallas := v_fallas || format('K2a · la salvedad que borra el cobro: %s (caja %s→%s)', v_txt, v_caja, pg_temp.caja(v_t));
  END IF;
  -- MM19 · sin reponer el redondeo, la caja de T queda $ 10 por encima.
  BEGIN
    PERFORM pg_temp.mutar('public.anular_salvedad_impl(bigint,text,text)',
                          'THEN GREATEST(COALESCE((r_rec.e->>''redondeo'')::numeric, 0), -v_rep)', 'THEN 0');
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo R1699'', NULL)::text', v_sal));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = (pg_temp.caja(v_t) - v_caja)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '10.00' THEN v_fallas := v_fallas || ('MM19 · K2a no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo R1699'', NULL)::text', v_sal));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.caja(v_t) <> v_caja OR pg_temp.falta(v_q2) <> 0
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_q2 AND monto = 1000 AND redondeo = -10) THEN
    v_fallas := v_fallas || format('K2a · anular repone el redondeo: %s (caja %s→%s, falta %s)', v_txt, v_caja,
                                   pg_temp.caja(v_t), pg_temp.falta(v_q2));
  END IF;
  -- K2b · N1: C20, otra boleta de $ 1.000 (1.000 × $ 1) cobrada con $ 990 (redondeo −10). Una salvedad
  -- de 995 unidades dejaría el cobro con menos plata que 0: se borra entero, con su monto y su redondeo
  -- (la caja de T baja $ 990 y la boleta, de $ 5, queda debiendo $ 5); anularla lo repone.
  v_q3 := pg_temp.boleta_items(v_ad, v_c[20], v_prod2, 1000, 1, v_t);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[20], ARRAY[v_q3], pg_temp.ef(990)));
  v_caja := pg_temp.caja(v_t);
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_salvedad(%s, %s, 995, ''cliente_rechaza'', ''ensayo R1699'')::text',
                                  v_q3, (SELECT min(id) FROM pedido_items WHERE pedido_id = v_q3)));
  v_sal := (SELECT max(id) FROM salvedades_items WHERE pedido_id = v_q3);
  IF v_txt NOT LIKE 'PASA%' OR EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_q3)
     OR pg_temp.caja(v_t) <> v_caja - 990 OR pg_temp.falta(v_q3) <> 5
     OR NOT EXISTS (SELECT 1 FROM salvedades_items s, jsonb_array_elements(s.cobro_recortado) e
                     WHERE s.id = v_sal AND (e->>'monto')::numeric = 1000 AND (e->>'redondeo')::numeric = -10) THEN
    v_fallas := v_fallas || format('K2b · N1, el recorte que deja el cobro sin plata: %s (%s)', v_txt,
      (SELECT cobro_recortado FROM salvedades_items WHERE id = v_sal));
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo R1699'', NULL)::text', v_sal));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.caja(v_t) <> v_caja
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_q3 AND monto = 1000 AND redondeo = -10) THEN
    v_fallas := v_fallas || format('K2b · anular repone el cobro: %s (%s)', v_txt,
      (SELECT jsonb_agg(to_jsonb(p) - 'notas') FROM pagos p WHERE p.pedido_id = v_q3));
  END IF;
  -- MM20 · sin N1, una salvedad de 990 deja un cobro vivo con plata 0 (monto 10, redondeo −10) y la
  -- cancelación después da 22023.
  BEGIN
    PERFORM pg_temp.mutar('public.desafectar_sobrepago_pedido(bigint)',
                          'AND (v_pago.monto - v_quitar) + v_pago.redondeo <= 0.005 THEN', 'AND false THEN');
    PERFORM pg_temp.r(v_ad, format('SELECT public.registrar_salvedad(%s, %s, 990, ''cliente_rechaza'', ''ensayo R1699'')::text',
                                   v_q3, (SELECT min(id) FROM pedido_items WHERE pedido_id = v_q3)));
    v_txt := pg_temp.r(v_ad, format('SELECT public.cancelar_pedido_con_stock(%s, ''ensayo R1699'', %L::uuid)::text', v_q3, v_ad));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^22023' THEN v_fallas := v_fallas || ('MM20 · N1 no muerde: ' || v_txt); END IF;
  -- K2b y después cancelar: una salvedad de 990 borra el cobro entero y la cancelación anda.
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_salvedad(%s, %s, 990, ''cliente_rechaza'', ''ensayo R1699'')::text',
                                  v_q3, (SELECT min(id) FROM pedido_items WHERE pedido_id = v_q3)));
  IF v_txt NOT LIKE 'PASA%' OR EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_q3 AND monto + redondeo <= 0) THEN
    v_fallas := v_fallas || ('K2b · N1, quedó un cobro vivo con plata 0: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.cancelar_pedido_con_stock(%s, ''ensayo R1699'', %L::uuid)::text', v_q3, v_ad));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('K2b · cancelar después del recorte: ' || v_txt); END IF;

  -- ---------------------------------- R2 · P1: el detalle de los redondeos en la rendición -
  -- La de T (abierta): los cobros con redondeo de hoy, con su total; la de T2 (confirmada en R1): de la
  -- foto, el de $ 3.580 sobre $ 3.571 (+9) y el de $ 3.550 (−21).
  v_txt := pg_temp.r(v_ad, format('SELECT redondeos::text FROM public.obtener_resumen_rendiciones(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)', v_t));
  v_j := CASE WHEN v_txt LIKE 'PASA %' THEN substr(v_txt, 6)::jsonb END;
  IF v_j IS NULL
     OR (v_j->>'total')::numeric IS DISTINCT FROM
        (SELECT sum(redondeo) FROM pagos WHERE cobrado_por = v_t AND fecha = v_hoy AND redondeo <> 0)
     OR NOT (v_j->'cobros' @> jsonb_build_array(jsonb_build_object('pedido_id', v_b[2], 'redondeo', 9))) THEN
    v_fallas := v_fallas || ('R2 · el detalle de la rendición de T: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT redondeos::text FROM public.obtener_resumen_rendiciones(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)', v_t2));
  v_j := CASE WHEN v_txt LIKE 'PASA %' THEN substr(v_txt, 6)::jsonb END;
  IF v_j IS NULL OR (v_j->>'total')::numeric <> -12
     OR NOT EXISTS (SELECT 1 FROM rendicion_pagos_confirmados WHERE rendicion_id = v_rc AND redondeo = 9)
     OR NOT EXISTS (SELECT 1 FROM rendicion_pagos_confirmados WHERE rendicion_id = v_rc AND redondeo = -21) THEN
    v_fallas := v_fallas || ('R2 · el detalle de la rendición confirmada de T2: ' || v_txt);
  END IF;
  -- MM21 · sin leer la foto, la rendición confirmada no muestra su redondeo.
  BEGIN
    PERFORM pg_temp.mutar('public.obtener_resumen_rendiciones(date,date,uuid)',
                          'WHERE fo.redondeo <> 0 AND rc.sucursal_id = v_sucursal_id', 'WHERE false AND rc.sucursal_id = v_sucursal_id');
    v_txt := pg_temp.r(v_ad, format('SELECT redondeos::text FROM public.obtener_resumen_rendiciones(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)', v_t2));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '"total": 0' THEN v_fallas := v_fallas || ('MM21 · R2 no muerde: ' || v_txt); END IF;


  -- ----------------------------- R3 · N2: el detalle no cuesta una llamada por fila -
  -- T tiene cobros en cada uno de los 20 días anteriores (C28). El resumen de 20 días tiene 15 filas más
  -- que el de 5: lo que cuesta cada fila de más (en bloques) tiene que ser menos que la mitad de lo que
  -- cuesta cada llamada de más a _rendicion_pagos de un día (antes costaba una de esas por fila). Las dos
  -- son costos marginales (16 llamadas menos una, sin lo fijo de planear la consulta), en caliente (la
  -- 2.ª vuelta) y con pagos analizado: el plan sale de las estadísticas, no del ensayo anterior.
  FOR v_n IN 1 .. 20 LOOP
    INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, a_cuenta, cobrado_por)
    VALUES (v_c[28], NULL, 100, 'efectivo', v_hoy - v_n, v_ad, 1, true, v_t);
  END LOOP;
  ANALYZE public.pagos;
  FOR v_n IN 1 .. 2 LOOP
    v_b5  := pg_temp.bloques(v_ad, format('SELECT count(*) FROM public.obtener_resumen_rendiciones(%L::date, %L::date, %L::uuid)', v_hoy - 5, v_hoy, v_t));
    v_b20 := pg_temp.bloques(v_ad, format('SELECT count(*) FROM public.obtener_resumen_rendiciones(%L::date, %L::date, %L::uuid)', v_hoy - 20, v_hoy, v_t));
    v_b1  := (pg_temp.bloques(NULL, format('SELECT count(*) FROM generate_series(1, 16) g, LATERAL public._rendicion_pagos(1, %L::date - g, %L::date - g)', v_hoy, v_hoy))
              - pg_temp.bloques(NULL, format('SELECT count(*) FROM generate_series(1, 1) g, LATERAL public._rendicion_pagos(1, %L::date - g, %L::date - g)', v_hoy, v_hoy))) / 15;
  END LOOP;
  IF (v_b20 - v_b5) / 15.0 >= v_b1 / 2.0 THEN
    v_fallas := v_fallas || format('R3 · N2: cada fila de más cuesta %s bloques (una llamada a _rendicion_pagos, %s)',
                                   round((v_b20 - v_b5) / 15.0, 1), v_b1);
  END IF;
  -- MN2 · con una llamada a _rendicion_pagos por fila (como antes), cada fila de más cuesta lo de una llamada.
  BEGIN
    PERFORM pg_temp.mutar('public.obtener_resumen_rendiciones(date,date,uuid)',
                          'jsonb_build_object(''total'', COALESCE(redondeos_agg.total, 0),',
                          'jsonb_build_object(''n'', (SELECT count(*) FROM public._rendicion_pagos(v_sucursal_id, fa.f, fa.f)), ''total'', COALESCE(redondeos_agg.total, 0),');
    FOR v_n IN 1 .. 2 LOOP
      v_b5  := pg_temp.bloques(v_ad, format('SELECT count(*) FROM public.obtener_resumen_rendiciones(%L::date, %L::date, %L::uuid)', v_hoy - 5, v_hoy, v_t));
      v_b20 := pg_temp.bloques(v_ad, format('SELECT count(*) FROM public.obtener_resumen_rendiciones(%L::date, %L::date, %L::uuid)', v_hoy - 20, v_hoy, v_t));
    END LOOP;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = ((v_b20 - v_b5) / 15.0 >= v_b1 / 2.0)::text
      || format(' (b5 %s, b20 %s, b1 %s)', v_b5, v_b20, v_b1);
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'true%' THEN v_fallas := v_fallas || ('MN2 · R3 no muerde: ' || v_txt); END IF;

  -- ------------------------------------------- Q · PE: «Quitar redondeo» (dueño 02/12) -
  -- Q1 (−21, caja abierta): C22, T cobra $ 3.550 de $ 3.571; E lo quita: la boleta vuelve a deber $ 21,
  -- la caja de T no cambia y audit_logs guarda el motivo y quién.
  v_q1 := pg_temp.boleta(v_c[22], 3571, v_t, 'asignado', 0, v_ad);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[22], ARRAY[v_q1], pg_temp.ef(3550)));
  v_pago := (SELECT id FROM pagos WHERE pedido_id = v_q1);
  v_caja := pg_temp.caja(v_t);
  v_txt := pg_temp.r(v_t, format('SELECT public.quitar_redondeo_cobro(%s, ''el cliente trae el resto'')::text', v_pago));
  IF v_txt NOT LIKE '42501%' THEN v_fallas := v_fallas || ('Q1 · el chofer quita un redondeo: ' || v_txt); END IF;
  -- MQ1 · sin el rol, el chofer lo quita.
  BEGIN
    PERFORM pg_temp.mutar('public.quitar_redondeo_cobro(bigint,text)',
                          'IF NOT public.es_encargado_o_admin() THEN', 'IF false THEN');
    v_txt := pg_temp.r(v_t, format('SELECT public.quitar_redondeo_cobro(%s, ''el cliente trae el resto'')::text', v_pago));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('MQ1 · Q1 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, format('SELECT public.quitar_redondeo_cobro(%s, '' '')::text', v_pago));
  IF v_txt NOT LIKE '22023%' THEN v_fallas := v_fallas || ('Q1 · sin motivo: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e3, format('SELECT public.quitar_redondeo_cobro(%s, ''el cliente trae el resto'')::text', v_pago));
  IF v_txt NOT LIKE '42501%' THEN v_fallas := v_fallas || ('Q1 · un encargado desactivado: ' || v_txt); END IF;
  v_txt := pg_temp.r_en(v_e2s, 2, format('SELECT public.quitar_redondeo_cobro(%s, ''el cliente trae el resto'')::text', v_pago));
  IF v_txt NOT LIKE 'P0002%' THEN v_fallas := v_fallas || ('Q1 · un encargado de otra sucursal: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, format('SELECT public.quitar_redondeo_cobro(%s, ''el cliente trae el resto'')::text', v_pago));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_q1) <> 21 OR pg_temp.caja(v_t) <> v_caja
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE id = v_pago AND monto = 3550 AND redondeo = 0)
     OR NOT EXISTS (SELECT 1 FROM audit_logs WHERE tabla = 'pagos' AND registro_id::text = v_pago::text
                      AND usuario_id = v_e AND new_data->>'notas' LIKE '%el cliente trae el resto%') THEN
    v_fallas := v_fallas || format('Q1 · quitar −21: %s (falta %s, caja %s→%s)', v_txt, pg_temp.falta(v_q1), v_caja, pg_temp.caja(v_t));
  END IF;
  v_txt := pg_temp.r(v_e, format('SELECT public.quitar_redondeo_cobro(%s, ''otra vez'')::text', v_pago));
  IF v_txt !~ '^22023 Este cobro no tiene redondeo' THEN v_fallas := v_fallas || ('Q1 · dos veces: ' || v_txt); END IF;

  -- Q2 (+9, caja abierta, el vuelto): C23 debía $ 3.571 y pagó $ 3.580; el admin lo quita: la boleta
  -- sigue saldada y los $ 9 quedan a favor (C23 no tiene otra boleta abierta). La caja no cambia.
  v_q2 := pg_temp.boleta(v_c[23], 3571, v_t, 'asignado', 0, v_ad);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[23], ARRAY[v_q2], pg_temp.ef(3580)));
  v_pago := (SELECT id FROM pagos WHERE pedido_id = v_q2);
  v_caja := pg_temp.caja(v_t);
  -- MQ2 · si el +9 se suma al cobro en vez de quedar a favor, la boleta queda cobrada de más.
  BEGIN
    PERFORM pg_temp.mutar('public.quitar_redondeo_cobro(bigint,text)',
                          E'       SET redondeo = 0, notas = trim(COALESCE(notas, \'\') || v_nota)\n     WHERE id = p_pago_id;\n    FOR v_o IN',
                          E'       SET monto = monto + redondeo, redondeo = 0\n     WHERE id = p_pago_id;\n    FOR v_o IN');
    v_txt := pg_temp.r(v_ad, format('SELECT public.quitar_redondeo_cobro(%s, ''pidió el vuelto'')::text', v_pago));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.falta(v_q2)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '-9.00' THEN v_fallas := v_fallas || ('MQ2 · Q2 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.quitar_redondeo_cobro(%s, ''pidió el vuelto'')::text', v_pago));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_q2) <> 0 OR pg_temp.a_favor(v_c[23]) <> 9 OR pg_temp.caja(v_t) <> v_caja
     OR EXISTS (SELECT 1 FROM pagos WHERE cliente_id = v_c[23] AND redondeo <> 0) THEN
    v_fallas := v_fallas || format('Q2 · el vuelto (+9): %s (falta %s, a favor %s, caja %s→%s)', v_txt,
                                   pg_temp.falta(v_q2), pg_temp.a_favor(v_c[23]), v_caja, pg_temp.caja(v_t));
  END IF;

  -- Q3 y Q4 (caja cerrada): la rendición de T2 está confirmada (R1). Quitar el −21 de C24 y el +9 de C12
  -- no mueve la caja de T2 (su foto); C24 vuelve a deber $ 21, y los $ 9 de C12 son el crédito que nace
  -- acá y pagan por FIFO otra boleta abierta de C12: la deuda de C12 baja $ 9.
  v_caja := pg_temp.caja(v_t2);
  -- MQ3 · sin dejar pasar la guarda de la caja (la plata no cambia), la caja cerrada lo frena.
  BEGIN
    PERFORM pg_temp.mutar('public.quitar_redondeo_cobro(bigint,text)',
                          E'  PERFORM set_config(\'app.reimputacion_pagos\', \'on\', true);\n  IF v_pago.redondeo < 0 THEN',
                          E'  IF v_pago.redondeo < 0 THEN');
    v_txt := pg_temp.r(v_ad, format('SELECT public.quitar_redondeo_cobro(%s, ''error de carga'')::text',
                                    (SELECT id FROM pagos WHERE pedido_id = v_bp)));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE '42501%' THEN v_fallas := v_fallas || ('MQ3 · Q3 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.quitar_redondeo_cobro(%s, ''error de carga'')::text',
                                  (SELECT id FROM pagos WHERE pedido_id = v_bp)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_bp) <> 21 OR pg_temp.caja(v_t2) <> v_caja
     OR NOT EXISTS (SELECT 1 FROM rendicion_pagos_confirmados WHERE rendicion_id = v_rc AND monto = 3550 AND redondeo = -21) THEN
    v_fallas := v_fallas || format('Q3 · quitar −21 con la caja cerrada: %s (falta %s, caja %s→%s)', v_txt,
                                   pg_temp.falta(v_bp), v_caja, pg_temp.caja(v_t2));
  END IF;
  v_n := (SELECT sum(total - COALESCE(monto_pagado, 0)) FROM pedidos WHERE cliente_id = v_c[12] AND estado <> 'cancelado');
  v_txt := pg_temp.r(v_ad, format('SELECT public.quitar_redondeo_cobro(%s, ''pidió el vuelto'')::text',
                                  (SELECT id FROM pagos WHERE pedido_id = v_b[12] AND redondeo = 9)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b[12]) <> 0 OR pg_temp.caja(v_t2) <> v_caja
     OR (substr(v_txt, 6)::jsonb->>'credito_aplicado')::numeric <> 9
     OR (SELECT sum(total - COALESCE(monto_pagado, 0)) FROM pedidos WHERE cliente_id = v_c[12] AND estado <> 'cancelado') <> v_n - 9 THEN
    v_fallas := v_fallas || format('Q4 · quitar +9 con la caja cerrada: %s (deuda de C12 antes %s, caja %s→%s)', v_txt,
                                   v_n, v_caja, pg_temp.caja(v_t2));
  END IF;

  -- Q5 · El +9 no paga una boleta que no salió (PA): C31 tiene una pendiente de $ 500 (anterior) y T le
  -- cobra $ 3.580 por la de hoy de $ 3.571 (redondeo +9: la pendiente no es cobrable). Quitarlo deja los
  -- $ 9 a favor y la pendiente sigue debiendo $ 500.
  v_q1 := pg_temp.boleta(v_c[31], 500, NULL, 'pendiente', 3, v_ad);
  v_q2 := pg_temp.boleta(v_c[31], 3571, v_t, 'asignado', 0, v_ad);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[31], ARRAY[v_q2], pg_temp.ef(3580)));
  v_pago := (SELECT id FROM pagos WHERE pedido_id = v_q2 AND redondeo = 9);
  IF v_txt NOT LIKE 'PASA%' OR v_pago IS NULL THEN
    v_fallas := v_fallas || ('Q5 · el cobro de C31: ' || v_txt);
  END IF;
  -- MQ4 · si lo de más no mira si la boleta es cobrable, el +9 paga la pendiente.
  BEGIN
    PERFORM pg_temp.mutar('public._cobro_reparto_pagar_otras(bigint,bigint,bigint[],numeric,text,date,text,text,uuid,uuid,bigint,bigint,uuid,date)',
                          'AND public._cobro_reparto_cobrable(pd.id, pd.estado, p_chofer, p_dia)', '');
    v_txt := pg_temp.r(v_ad, format('SELECT public.quitar_redondeo_cobro(%s, ''pidió el vuelto'')::text', v_pago));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.falta(v_q1)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '491.00' THEN v_fallas := v_fallas || ('MQ4 · Q5 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.quitar_redondeo_cobro(%s, ''pidió el vuelto'')::text', v_pago));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_q1) <> 500 OR pg_temp.falta(v_q2) <> 0
     OR pg_temp.a_favor(v_c[31]) <> 9
     OR (substr(v_txt, 6)::jsonb->>'credito_aplicado')::numeric <> 0 THEN
    v_fallas := v_fallas || format('Q5 · el +9 y la pendiente: %s (pendiente %s, a favor %s)', v_txt,
                                   pg_temp.falta(v_q1), pg_temp.a_favor(v_c[31]));
  END IF;

  -- ------------------------------------------------- M0 · el margen ------
  v_txt := pg_temp.r(v_e, 'SELECT public.actualizar_margen_redondeo_cobro(50)::text');
  IF v_txt NOT LIKE '42501%' THEN v_fallas := v_fallas || ('M0 · el encargado cambia el margen: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, 'SELECT public.actualizar_margen_redondeo_cobro(''NaN'')::text');
  IF v_txt NOT LIKE '22023%' THEN v_fallas := v_fallas || ('M0 · NaN: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, 'SELECT public.actualizar_margen_redondeo_cobro(10001)::text');
  IF v_txt NOT LIKE '22023%' THEN v_fallas := v_fallas || ('M0 · 10.001: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, 'SELECT public.actualizar_margen_redondeo_cobro(50.555)::text');
  v_margen := (SELECT margen_redondeo_cobro FROM politicas_comerciales WHERE sucursal_id = 1);
  IF v_txt <> 'PASA 50.56' OR v_margen <> 50.56 THEN
    v_fallas := v_fallas || format('M0 · el admin: %s (queda %s)', v_txt, v_margen);
  END IF;

  -- --------------------------------------------------------- CC · CC-A ---
  IF EXISTS (SELECT 1 FROM clientes c WHERE c.id = ANY (v_c)
               AND abs(COALESCE(c.saldo_cuenta, 0) - (
                     COALESCE((SELECT sum(p.total - COALESCE(p.monto_pagado, 0)) FROM pedidos p
                                WHERE p.cliente_id = c.id AND p.estado NOT IN ('cancelado', 'anulado')), 0)
                     - COALESCE((SELECT sum(pg.monto) FROM pagos pg WHERE pg.cliente_id = c.id AND pg.pedido_id IS NULL), 0)))
                   > 0.01) THEN
    v_fallas := v_fallas || text 'CC · CC-A no cierra para un cliente del ensayo';
  END IF;
  IF EXISTS (SELECT 1 FROM pedidos p WHERE p.cliente_id = ANY (v_c) AND COALESCE(p.monto_pagado, 0) > p.total + 0.005) THEN
    v_fallas := v_fallas || text 'CC · una boleta quedó cobrada de más';
  END IF;
  IF EXISTS (SELECT 1 FROM pagos WHERE redondeo <> 0 AND (pedido_id IS NULL OR a_cuenta)) THEN
    v_fallas := v_fallas || text 'CC · un pago suelto o a cuenta con redondeo';
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · A0-A12 T1 T2 S1 P1-P6 P4b PA1 PA2 PB1 PB2 O1 M1 L1 PN PN2 K2a K2b I1 R1-R3 K1 K3 Q1-Q5 M0 CC MM1-MM7 MM9-MM16 MM18-MM22 ML1 MPN MPN2 MN2 MQ1-MQ4 (hoy %s)', v_hoy);
 END;
END
$ensayo$;
