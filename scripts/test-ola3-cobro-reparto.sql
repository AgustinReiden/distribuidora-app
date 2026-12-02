-- Ensayo de la migración NNN_ola3_cobro_reparto (ola 3, #1699): el cobro en el reparto.
--
-- Un único DO que arma sus propios datos (gente, clientes y boletas nuevas en la sucursal 1) y
-- termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre la base de
-- CI sin datos. Sin la migración falla en A0; con ella, ENSAYO OK. Usa el día argentino
-- (`_tablero_hoy()`), nunca CURRENT_DATE. El margen de la sucursal 1 se fija en $ 70 (la semilla).
--
-- Gente (todos de la 1): AD admin, E encargado, T y T2 choferes, P preventista. «La caja de T» es
-- _rendicion_efectivo_a_entregar(1, T, hoy): lo que T tiene que entregar en efectivo.
--
--   A0 · Están cobrar_en_reparto, cobro_reparto_cliente, pagos.redondeo y el margen.
--   A1 · La contraboleta (el ejemplo del dueño): C1 tiene BA ($ 1.000, de hace 3 días, entregada por
--        T2) y BH ($ 500, hoy, asignada a T). T cobra $ 1.000 en efectivo de BA: BA queda paga, BH
--        sigue debiendo $ 500, el pago es de la caja de T y la caja de T sube $ 1.000.
--   A2 · Cobrar de más (el ejemplo): C2 debe $ 500 (BH2, de T) y paga $ 700. BH2 paga, $ 200 a favor
--        de C2 (a cuenta, de la caja de T) y la caja de T sube $ 700.
--   A3 · Redondeo de más (el ejemplo): C3 debe $ 3.571 y paga $ 3.580. Un pago de monto 3.571 y
--        redondeo +9: la boleta paga, nada a favor, la caja de T sube $ 3.580.
--   A4 · Redondeo de menos: C4 debe $ 3.571 y paga $ 3.550. Monto 3.571, redondeo −21: la boleta paga,
--        la caja de T sube $ 3.550.
--   A5 · Dos boletas y dos formas: C5 debe $ 1.000 (vieja) + $ 2.571 (hoy, de T); paga $ 1.550 en
--        efectivo (primero en la lista) y $ 2.000 por transferencia. La transferencia va primero:
--        $ 1.000 a la vieja y $ 1.000 a la de hoy; el efectivo, $ 1.571 con redondeo −21. Las dos
--        pagas, la transferencia entera en transferencia (sin redondeo) y la caja de T sube $ 1.550.
--   A6 · Sin redondear (p_redondear false): C6 debe $ 3.571 y paga $ 3.550: queda debiendo $ 21.
--   A7 · Fuera del margen: C7 debe $ 3.571 y paga $ 3.500: queda debiendo $ 71.
--   A8 · Sin efectivo no hay redondeo: C8 debe $ 3.571 y transfiere $ 3.580: $ 9 a favor.
--   A9 · Lo de más paga las otras boletas por FIFO: C9 tiene BV ($ 300, de otro chofer) y BH9 ($ 500,
--        de T); T cobra $ 1.000 eligiendo sólo BH9: BH9 paga, BV paga con el crédito y $ 200 a favor.
--   A10 · Con margen 0 no hay redondeo: C10 debe $ 3.571 y paga $ 3.580: $ 9 a favor.
--   T1 · M4: dos transferencias en un cobro se rechazan (la 566 las mezclaría: tres boletas de $ 1.000
--        y dos de $ 1.500 quedaban en una de $ 2.500 y otra de $ 500), y no entra nada.
--   T2 · Una transferencia de $ 3.000 por las tres boletas: UNA transferencia a verificar de $ 3.000.
--   A12 · B5: T elige sólo la boleta anterior ($ 800) y el cliente paga $ 1.300: los $ 500 de más pagan la
--        boleta de la parada por FIFO, y el server lo devuelve (por_fifo, con lo que le queda: 0).
--   A11 · $ 3.000 en efectivo y $ 580 por transferencia sobre $ 3.571: la transferencia queda en $ 580
--        (entera, va primero) y el efectivo en $ 2.991 con redondeo +9.
--   S1 · El saldo que ve el chofer: cobro_reparto_cliente de C1 a T da debe $ 500, a favor 0, la boleta
--        BH y el margen 70; antes de A1 daba BA y BH (también la de otro chofer).
--   P1 · T2 no lleva hoy ninguna boleta de C1: ni ve el saldo ni cobra (42501).
--   P2 · P, el preventista, no cobra en el reparto (42501).
--   P3 · T no cobra una boleta de otro cliente con el cliente C1 (22023) ni una ya paga (22023).
--   P4 · T no cobra con otra fecha que hoy (42501); nadie con fecha futura (22023).
--   P5 · Un NaN, un 0 y un adelanto de sueldo se rechazan (22023), y no entra ningún pago.
--   P6 · E (encargado) cobra en el reparto de cualquier cliente: a su caja.
--   I1 · El reintento con la misma clave y lo mismo no cobra de nuevo (idempotent_replay); con otras
--        formas, 22023.
--   R1 · La foto de la rendición confirmada guarda monto + redondeo: la de T2 (un cobro de $ 3.580 sobre
--        $ 3.571) queda en $ 3.580.
--   K1 · Los CHECK: el redondeo en una transferencia, un NaN y la plata negativa se rechazan.
--   K3 · B1: corregir a transferencia un efectivo con redondeo se rechaza con el motivo (22023).
--   K2 · Una baja de total que recorta un pago con redondeo −21 a $ 10: el redondeo se acota a −10.
--   M0 · El margen lo cambia sólo el admin, de 0 a 10.000, sin NaN.
--   CC · CC-A cierra para todos los clientes del ensayo, y ninguna boleta quedó cobrada de más.
--
-- Mutantes (cada freno muerde): cada uno cambia una pieza dentro de un bloque que se deshace, y el
-- caso que la cubre deja de dar lo que da con ella.
--   MM1 · sin «dentro del margen», A7 redondea.
--   MM2 · sin el redondeo en _rendicion_pagos, la caja de T de A3 sube $ 3.571.
--   MM3 · sin el efectivo al final, A11 deja la transferencia en $ 571.
--   MM4 · sin «lleva hoy una boleta del cliente», T2 cobra (P1).
--   MM5 · sin «la boleta es de este cliente», P3 pasa.
--   MM6 · sin _monto_de_cobro, el NaN de P5 llega al CHECK de la tabla (23514).
--   MM7 · sin el freno de la fecha futura, P4 pasa.
--   MM8 · sin el trigger que acota, K2 rompe el CHECK.
--   MM9 · sin las formas en el contenido de la solicitud, el reintento con otras formas de I1 se
--         toma como el mismo cobro.
--   MM10 · sin «una transferencia por cobro», T1 pasa y la 566 arma $ 2.500 y $ 500.
--   MM11 · sin mirar los pagos de lo de más, por_fifo de A12 sale vacío.
--   MM12 · sin trg_pagos_redondeo_solo_efectivo, K3 da el 23514 crudo.

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'R1699 ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_t      uuid := gen_random_uuid();
  v_t2     uuid := gen_random_uuid();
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
                 (v_t2, 'transportista', 'T2'), (v_p, 'preventista', 'P')) AS u(id, rol, que);

  INSERT INTO politicas_comerciales (sucursal_id, margen_redondeo_cobro) VALUES (1, 70)
  ON CONFLICT (sucursal_id) DO UPDATE SET margen_redondeo_cobro = 70;
  -- P4: el recorrido de hoy de T y de T2 (las boletas asignadas de hoy van a él, pg_temp.boleta).
  INSERT INTO recorridos (transportista_id, fecha, estado, sucursal_id)
  VALUES (v_t, v_hoy, 'en_curso', 1), (v_t2, v_hoy, 'en_curso', 1);
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' prod', 100, 100000, 60, 1) RETURNING id INTO v_prod;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' prod2', 1, 100000, 1, 1) RETURNING id INTO v_prod2;

  -- Veinte clientes (C1..C20).
  FOR v_n IN 1 .. 20 LOOP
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
    PERFORM pg_temp.mutar('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)',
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
    PERFORM pg_temp.mutar('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)',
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
    PERFORM pg_temp.mutar('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)',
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
    PERFORM pg_temp.mutar('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)',
                          'v_resto <= v_margen', 'true');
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
    PERFORM pg_temp.mutar('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)',
                          'WHERE f = ''transferencia'') > 1 THEN', 'WHERE f = ''transferencia'') > 9 THEN');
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
    PERFORM pg_temp.mutar('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)',
                          'WHERE u.pb <> ALL (b_id[1:v_n_eleg])', 'WHERE false');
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
    PERFORM pg_temp.mutar('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)',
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
    PERFORM pg_temp.mutar('public._cobro_reparto_cobrable(bigint,text)',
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
    PERFORM pg_temp.mutar('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)',
                          E'AND public._cobro_reparto_cobrable(id, estado)\n     ORDER BY fecha, id',
                          E'AND false\n     ORDER BY fecha, id');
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
  -- PB2 (de menos): C18 debe $ 3.571, tiene $ 10 a favor y paga $ 3.550: se usan los $ 10 y se
  -- redondean $ 11. La caja de T sube $ 3.550.
  v_q3 := pg_temp.boleta(v_c[18], 3571, v_t, 'asignado', 0, v_ad);
  INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, a_cuenta, cobrado_por)
  VALUES (v_c[18], NULL, 10, 'efectivo', v_hoy, v_ad, 1, true, v_e);
  -- MM17 · sin usar el saldo a favor, se redondean los $ 21 y quedan $ 10 a favor.
  BEGIN
    PERFORM pg_temp.mutar('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)',
                          'v_usar := LEAST(v_credito_disp, v_corto);', 'v_usar := 0;');
    v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[18], ARRAY[v_q3], pg_temp.ef(3550)));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.a_favor(v_c[18])::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '10.00' THEN v_fallas := v_fallas || ('MM17 · PB2 no muerde: ' || v_txt); END IF;
  v_caja := pg_temp.caja(v_t);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[18], ARRAY[v_q3], pg_temp.ef(3550)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_q3) <> 0 OR pg_temp.a_favor(v_c[18]) <> 0
     OR (substr(v_txt, 6)::jsonb->>'redondeo')::numeric <> -11
     OR (substr(v_txt, 6)::jsonb->>'credito_usado')::numeric <> 10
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
    PERFORM pg_temp.mutar('public.anular_salvedad(bigint,text,text)',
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
  -- K2b (recorte parcial por debajo de lo redondeado): C20, otra boleta de $ 1.000 (1.000 × $ 1) cobrada
  -- con $ 990. Una salvedad de 995 unidades deja el cobro en $ 5 con redondeo −5 (plata 0); anularla
  -- devuelve el cobro a $ 1.000 con redondeo −10 (plata 990).
  v_q3 := pg_temp.boleta_items(v_ad, v_c[20], v_prod2, 1000, 1, v_t);
  v_txt := pg_temp.r(v_t, pg_temp.cr(v_c[20], ARRAY[v_q3], pg_temp.ef(990)));
  v_id := (SELECT id FROM pagos WHERE pedido_id = v_q3);
  -- MM20 · sin acotar el redondeo en el recorte, la salvedad choca con el CHECK de la plata.
  BEGIN
    PERFORM pg_temp.mutar('public.desafectar_sobrepago_pedido(bigint)',
                          'ELSIF (v_pago.monto - v_quitar) + v_pago.redondeo < 0 THEN', 'ELSIF false THEN');
    v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_salvedad(%s, %s, 995, ''cliente_rechaza'', ''ensayo R1699'')::text',
                                    v_q3, (SELECT min(id) FROM pedido_items WHERE pedido_id = v_q3)));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ 'pagos_redondeo_plata_no_negativa' THEN v_fallas := v_fallas || ('MM20 · K2b no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_salvedad(%s, %s, 995, ''cliente_rechaza'', ''ensayo R1699'')::text',
                                  v_q3, (SELECT min(id) FROM pedido_items WHERE pedido_id = v_q3)));
  v_sal := (SELECT max(id) FROM salvedades_items WHERE pedido_id = v_q3);
  IF v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE id = v_id AND monto = 5 AND redondeo = -5) THEN
    v_fallas := v_fallas || format('K2b · el recorte parcial: %s (%s)', v_txt,
      (SELECT jsonb_agg(to_jsonb(p) - 'notas') FROM pagos p WHERE p.pedido_id = v_q3));
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo R1699'', NULL)::text', v_sal));
  IF v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE id = v_id AND monto = 1000 AND redondeo = -10) THEN
    v_fallas := v_fallas || format('K2b · anular repone el redondeo: %s (%s)', v_txt,
      (SELECT jsonb_agg(to_jsonb(p) - 'notas') FROM pagos p WHERE p.pedido_id = v_q3));
  END IF;

  -- ---------------------------------- R2 · P1: el detalle de los redondeos en la rendición -
  -- La de T (abierta): los cobros con redondeo de hoy, con su total; la de T2 (confirmada en R1): de la
  -- foto, el de $ 3.580 sobre $ 3.571 (+9).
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
  IF v_j IS NULL OR (v_j->>'total')::numeric <> 9
     OR NOT EXISTS (SELECT 1 FROM rendicion_pagos_confirmados WHERE rendicion_id = v_rc AND redondeo = 9) THEN
    v_fallas := v_fallas || ('R2 · el detalle de la rendición confirmada de T2: ' || v_txt);
  END IF;
  -- MM21 · sin leer la foto, la rendición confirmada no muestra su redondeo.
  BEGIN
    PERFORM pg_temp.mutar('public._rendicion_redondeos(bigint,uuid,date)', 'AND fo.redondeo <> 0', 'AND false');
    v_txt := pg_temp.r(v_ad, format('SELECT redondeos::text FROM public.obtener_resumen_rendiciones(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)', v_t2));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '"total": 0' THEN v_fallas := v_fallas || ('MM21 · R2 no muerde: ' || v_txt); END IF;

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
    MESSAGE = format('ENSAYO OK · A0-A12 T1 T2 S1 P1-P6 P4b PA1 PA2 PB1 PB2 O1 M1 K2a K2b I1 R1 R2 K1 K3 M0 CC MM1-MM7 MM9-MM21 (hoy %s)', v_hoy);
 END;
END
$ensayo$;
