-- Ensayo de la migración NNN_ola3_redondeo_no_entro (#1750, PC de #1699): si la transferencia de un cobro del
-- reparto no entra y la debe el cliente, se anula también el redondeo de ese cobro; «Apareció la plata» lo repone.
--
-- Un único DO que arma sus propios datos (gente, clientes, recorridos y boletas nuevas en la sucursal 1) y termina
-- SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre la base de CI sin datos. Sin la
-- migración falla en A0; con ella, ENSAYO OK. Usa el día argentino (`_tablero_hoy()`), nunca CURRENT_DATE. El margen
-- de redondeo de la sucursal 1 se fija en $ 70.
--
-- Gente: AD admin, E encargado, T y T2 choferes, todos de la 1, con su recorrido de hoy. Cada cliente debe $ 3.571
-- (salvo C4) en una boleta de hoy que lleva T (o T2) y le paga $ 2.000 por transferencia y el resto en efectivo.
-- «La caja de T» es _rendicion_efectivo_a_entregar(1, T, hoy).
--
--   A0 · Están la columna y las funciones nuevas.
--   A1 · El cobro marca todos sus pagos con el mismo cobro_id (también lo de más por FIFO y lo suelto a favor).
--   C1 · −21 ($ 2.000 + $ 1.550): la lista dice el redondeo; «No entró · la debe el cliente» deja la boleta
--        debiendo $ 2.021, el efectivo cancela $ 1.550 y la caja no se mueve. «Apareció la plata» repone el −21:
--        la boleta queda paga, el efectivo vuelve a cancelar $ 3.571 con −21, la caja igual.
--   C2 · +9 ($ 2.000 + $ 1.580): «No entró» deja los $ 9 como crédito, que paga la boleta: debe $ 1.991, nada a
--        favor, el cobro sin redondeo, un pedazo a cuenta de $ 9 hijo del cobro; la caja igual. «Apareció la plata»
--        borra el pedazo y repone el +9: la boleta paga y nada a favor.
--   C2b· +9 con una boleta más vieja del cliente: los $ 9 pagan primero la más vieja (FIFO).
--   C3 · Caja cerrada: la rendición de T2 está confirmada; el «No entró» anula el −21 igual, la foto y la caja no
--        cambian; «Apareció la plata» lo repone.
--   C4 · Un cobro sin redondeo ($ 2.000 + $ 1.550 exactos): no cambia nada más que antes (redondeos_anulados NULL).
--   C5 · Una transferencia vieja (sus pagos sin cobro_id): el redondeo queda, la boleta debe sólo la transferencia.
--   C6 · Reponer con tope: después del «No entró» el cliente paga los $ 2.021 en la oficina; «Apareció la plata»
--        no le perdona los $ 21 (no repone) y la transferencia queda a favor.
--   C7 · El encargado marca «No entró» sin decidir: el redondeo sigue; lo anula el admin al decidir.
--   C8 · El «No entró · la debe quien cobró» no toca el redondeo.
--   CC · CC-A cierra, nada cobrado de más, ningún pago suelto o a cuenta con redondeo.
--
-- Mutantes (cada uno saca una pieza dentro de un bloque que se deshace, y el caso que la cubre deja de dar lo que
-- da con ella): MA1 sin anular, MA2 el +9 sin FIFO, MA3 sin dejar pasar la caja cerrada, MA4 sin reponer, MA5 sin
-- el tope de lo que la boleta debe, MA6 el cobro sin cobro_id, MA7 reponer el +9 sin borrar el pedazo, MA8 los
-- redondeos de cualquier cobro del cliente.

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'R1750 ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_t      uuid := gen_random_uuid();
  v_t2     uuid := gen_random_uuid();
  v_c      bigint[] := '{}';
  v_b      bigint;
  v_b2     bigint;
  v_tv     bigint;
  v_ef     bigint;
  v_rc     bigint;
  v_emp    bigint;
  v_caja   numeric;
  v_txt    text;
  v_j      jsonb;
  v_n      bigint;
  v_id     bigint;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  -- ------------------------------------------------------------------ A0 ---
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.pagos'::regclass AND attname = 'cobro_id')
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.transferencias_verificacion'::regclass
                      AND attname = 'redondeos_anulados')
     OR to_regprocedure('public._transferencia_redondeo_cobro(bigint)') IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA',
      MESSAGE = 'ENSAYO FALLÓ · A0 · falta la migración del redondeo de una transferencia que no entró (#1750)';
  END IF;

  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'r1750-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_ad, 'admin', 'AD'), (v_e, 'encargado', 'E'), (v_t, 'transportista', 'T'),
                 (v_t2, 'transportista', 'T2')) AS u(id, rol, que);
  INSERT INTO politicas_comerciales (sucursal_id, margen_redondeo_cobro) VALUES (1, 70)
  ON CONFLICT (sucursal_id) DO UPDATE SET margen_redondeo_cobro = 70;
  INSERT INTO recorridos (transportista_id, fecha, estado, sucursal_id)
  VALUES (v_t, v_hoy, 'en_curso', 1), (v_t2, v_hoy, 'en_curso', 1);
  -- C8: la ficha de Personal de T (para «la debe quien cobró»).
  INSERT INTO empleados (nombre, puesto, sucursal_id, usuario_id, activo, creado_por)
  VALUES (v_tag || ' T', 'transportista', 1, v_t, true, v_ad) RETURNING id INTO v_emp;

  FOR v_n IN 1 .. 30 LOOP
    INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
    VALUES (v_tag || ' C' || v_n, v_tag || ' C' || v_n, 'Calle R1750 ' || v_n, 1) RETURNING id INTO v_id;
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
  CREATE OR REPLACE FUNCTION pg_temp.falta(p_ped bigint) RETURNS numeric LANGUAGE sql AS $f$
    SELECT total - COALESCE(monto_pagado, 0) FROM public.pedidos WHERE id = p_ped;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.a_favor(p_cli bigint) RETURNS numeric LANGUAGE sql AS $f$
    SELECT COALESCE(sum(monto), 0) FROM public.pagos WHERE cliente_id = p_cli AND pedido_id IS NULL;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.caja(p_t uuid) RETURNS numeric LANGUAGE sql AS $f$
    SELECT public._rendicion_efectivo_a_entregar(1, p_t, public._tablero_hoy());
  $f$;
  -- Una boleta del cliente por p_total, de p_t, asignada hoy y en su recorrido (p_dias atrás: fecha del pedido).
  CREATE OR REPLACE FUNCTION pg_temp.boleta(p_cli bigint, p_total numeric, p_t uuid, p_ad uuid, p_dias int DEFAULT 0)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v_id bigint;
  BEGIN
    INSERT INTO public.pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id,
                                creado_por, sucursal_id, transportista_id)
    VALUES (p_cli, public._tablero_hoy() - p_dias, 'asignado', p_total, 0, 'pendiente', 'app', p_ad, p_ad, 1, p_t)
    RETURNING id INTO v_id;
    INSERT INTO public.recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id)
    SELECT r.id, v_id, 1, 1 FROM public.recorridos r
     WHERE r.transportista_id = p_t AND r.fecha = public._tablero_hoy() ORDER BY r.id LIMIT 1;
    RETURN v_id;
  END $f$;
  -- El cobro en el reparto de p_t: $ 2.000 por transferencia y p_ef en efectivo, de las boletas p_ids.
  CREATE OR REPLACE FUNCTION pg_temp.cobro(p_t uuid, p_cli bigint, p_ids bigint[], p_ef numeric) RETURNS text
  LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_t, format('SELECT public.cobrar_en_reparto(%s, %L::bigint[], %L::jsonb, public._tablero_hoy(), NULL, NULL, gen_random_uuid())::text',
                                 p_cli, p_ids,
                                 jsonb_build_array(jsonb_build_object('monto', 2000, 'forma_pago', 'transferencia'),
                                                   jsonb_build_object('monto', p_ef, 'forma_pago', 'efectivo'))));
  $f$;
  -- La transferencia a verificar de una boleta, y su pago en efectivo.
  CREATE OR REPLACE FUNCTION pg_temp.tv(p_ped bigint) RETURNS bigint LANGUAGE sql AS $f$
    SELECT tp.transferencia_id FROM public.transferencia_pagos tp JOIN public.pagos p ON p.id = tp.pago_id
     WHERE p.pedido_id = p_ped ORDER BY tp.transferencia_id LIMIT 1;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.ef(p_ped bigint) RETURNS bigint LANGUAGE sql AS $f$
    SELECT id FROM public.pagos WHERE pedido_id = p_ped AND forma_pago = 'efectivo' AND NOT a_cuenta ORDER BY id LIMIT 1;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.no_entro(p_uid uuid, p_tv bigint, p_dec text DEFAULT 'cliente') RETURNS text
  LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_uid, format('SELECT public.marcar_transferencia(%s, ''no_entro'', %L, ''ensayo R1750'')::text', p_tv, p_dec));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.aparecio(p_uid uuid, p_tv bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_uid, format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció en el banco'')::text', p_tv));
  $f$;
  -- Reemplaza p_de por p_a en la definición vigente de p_f (p_veces ocurrencias exactas): si el texto cambió, el
  -- mutante falla en voz alta en vez de no mutar nada.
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

  -- ---------------------------------------------------------- A1 · cobro_id -
  -- C10: debe $ 1.000 hoy y $ 500 de antes (de T2, entregada); paga $ 2.000 por transferencia: $ 1.000 a la de
  -- hoy, $ 500 a la vieja por FIFO y $ 500 a favor. Todos con el mismo cobro_id.
  v_b2 := pg_temp.boleta(v_c[10], 500, v_t2, v_ad, 3);
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() - interval '3 days' WHERE id = v_b2;
  v_b := pg_temp.boleta(v_c[10], 1000, v_t, v_ad);
  v_txt := pg_temp.r(v_t, format('SELECT public.cobrar_en_reparto(%s, ARRAY[%s]::bigint[], %L::jsonb, public._tablero_hoy(), NULL, NULL, gen_random_uuid())::text',
                                 v_c[10], v_b, '[{"monto": 2000, "forma_pago": "transferencia"}]'));
  v_j := CASE WHEN v_txt LIKE 'PASA %' THEN substr(v_txt, 6)::jsonb END;
  IF v_j IS NULL OR (SELECT count(*) FROM pagos WHERE cliente_id = v_c[10]) <> 3
     OR (SELECT count(DISTINCT cobro_id) FROM pagos WHERE cliente_id = v_c[10]) <> 1
     OR EXISTS (SELECT 1 FROM pagos WHERE cliente_id = v_c[10] AND cobro_id IS DISTINCT FROM (v_j->>'cobro_id')::bigint) THEN
    v_fallas := v_fallas || format('A1 · el cobro_id: %s (%s)', v_txt,
      (SELECT jsonb_agg(jsonb_build_object('id', id, 'ped', pedido_id, 'cobro', cobro_id)) FROM pagos WHERE cliente_id = v_c[10]));
  END IF;
  -- MA6 · sin el cobro_id en los pagos de las boletas, el «No entró» no encuentra el redondeo.
  BEGIN
    PERFORM pg_temp.mutar('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)',
                          'v_usuario, v_sucursal_id, v_cobrador, p_red[j], v_cobro_id)',
                          'v_usuario, v_sucursal_id, v_cobrador, p_red[j], NULL)');
    v_b := pg_temp.boleta(v_c[11], 3571, v_t, v_ad);
    PERFORM pg_temp.cobro(v_t, v_c[11], ARRAY[v_b], 1550);
    PERFORM pg_temp.no_entro(v_ad, pg_temp.tv(v_b));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.falta(v_b)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '2000.00' THEN v_fallas := v_fallas || ('MA6 · C1 no muerde: ' || v_txt); END IF;

  -- ---------------------------------------------------------------- C1 · −21 -
  v_b := pg_temp.boleta(v_c[1], 3571, v_t, v_ad);
  v_txt := pg_temp.cobro(v_t, v_c[1], ARRAY[v_b], 1550);
  v_ef := pg_temp.ef(v_b);
  v_tv := pg_temp.tv(v_b);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 0 OR v_tv IS NULL
     OR (SELECT redondeo FROM pagos WHERE id = v_ef) <> -21 THEN
    v_fallas := v_fallas || ('C1 · el cobro −21: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, 'SELECT public.transferencias_a_verificar(false)::text');
  IF v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(substr(v_txt, 6)::jsonb->'items') i
                     WHERE (i->>'id')::bigint = v_tv AND (i->>'redondeo_cobro')::numeric = -21
                       AND (i->>'redondeo_anulado')::numeric = 0) THEN
    v_fallas := v_fallas || ('C1 · la lista no dice el −21: ' || left(v_txt, 300));
  END IF;
  -- MA1 · sin anular el redondeo, la boleta vuelve a deber sólo la transferencia.
  BEGIN
    PERFORM pg_temp.mutar('public.marcar_transferencia(bigint,text,text,text)',
                          E'    IF v_red_hay THEN\n      v_guc', E'    IF false THEN\n      v_guc');
    PERFORM pg_temp.no_entro(v_ad, v_tv);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.falta(v_b)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '2000.00' THEN v_fallas := v_fallas || ('MA1 · C1 no muerde: ' || v_txt); END IF;
  v_caja := pg_temp.caja(v_t);
  v_txt := pg_temp.no_entro(v_ad, v_tv);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 2021 OR pg_temp.caja(v_t) <> v_caja
     OR (substr(v_txt, 6)::jsonb->>'redondeo_anulado')::numeric <> -21
     OR (SELECT monto::text || '/' || redondeo::text FROM pagos WHERE id = v_ef) <> '1550.00/0.00'
     OR (SELECT jsonb_array_length(redondeos_anulados) FROM transferencias_verificacion WHERE id = v_tv) <> 1
     OR pg_temp.a_favor(v_c[1]) <> 0 THEN
    v_fallas := v_fallas || format('C1 · «No entró» con −21: %s (falta %s, caja %s→%s, efectivo %s)', v_txt,
      pg_temp.falta(v_b), v_caja, pg_temp.caja(v_t), (SELECT monto || '/' || redondeo FROM pagos WHERE id = v_ef));
  END IF;
  -- MA4 · sin reponer el redondeo, la boleta queda debiendo los $ 21 aunque apareció la plata.
  BEGIN
    PERFORM pg_temp.mutar('public.deshacer_no_entro_transferencia(bigint,text)',
                          E'  IF v_t.redondeos_anulados IS NOT NULL THEN\n    v_red_guc', E'  IF false THEN\n    v_red_guc');
    PERFORM pg_temp.aparecio(v_ad, v_tv);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.falta(v_b)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '21.00' THEN v_fallas := v_fallas || ('MA4 · C1 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.aparecio(v_ad, v_tv);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 0 OR pg_temp.caja(v_t) <> v_caja OR pg_temp.a_favor(v_c[1]) <> 0
     OR (substr(v_txt, 6)::jsonb->>'redondeo_repuesto')::numeric <> -21
     OR (SELECT monto::text || '/' || redondeo::text FROM pagos WHERE id = v_ef) <> '1571.00/-21.00'
     OR (SELECT sum(monto) FROM pagos WHERE pedido_id = v_b AND forma_pago = 'transferencia') <> 2000 THEN
    v_fallas := v_fallas || format('C1 · «Apareció la plata» con −21: %s (falta %s, caja %s→%s, efectivo %s)', v_txt,
      pg_temp.falta(v_b), v_caja, pg_temp.caja(v_t), (SELECT monto || '/' || redondeo FROM pagos WHERE id = v_ef));
  END IF;

  -- ----------------------------------------------------------------- C2 · +9 -
  v_b := pg_temp.boleta(v_c[2], 3571, v_t, v_ad);
  v_txt := pg_temp.cobro(v_t, v_c[2], ARRAY[v_b], 1580);
  v_ef := pg_temp.ef(v_b);
  v_tv := pg_temp.tv(v_b);
  IF v_txt NOT LIKE 'PASA%' OR (SELECT redondeo FROM pagos WHERE id = v_ef) <> 9 THEN
    v_fallas := v_fallas || ('C2 · el cobro +9: ' || v_txt);
  END IF;
  -- MA2 · sin el FIFO, los $ 9 quedan a favor y la boleta debe los $ 2.000.
  BEGIN
    PERFORM pg_temp.mutar('public.marcar_transferencia(bigint,text,text,text)',
                          E'v_rp.redondeo, v_rp.forma_pago, v_rp.fecha,', E'0, v_rp.forma_pago, v_rp.fecha,');
    PERFORM pg_temp.no_entro(v_ad, v_tv);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.falta(v_b)::text || '/' || pg_temp.a_favor(v_c[2])::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '2000.00/9.00' THEN v_fallas := v_fallas || ('MA2 · C2 no muerde: ' || v_txt); END IF;
  v_caja := pg_temp.caja(v_t);
  v_txt := pg_temp.no_entro(v_ad, v_tv);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 1991 OR pg_temp.a_favor(v_c[2]) <> 0 OR pg_temp.caja(v_t) <> v_caja
     OR (substr(v_txt, 6)::jsonb->>'redondeo_anulado')::numeric <> 9
     OR (SELECT monto::text || '/' || redondeo::text FROM pagos WHERE id = v_ef) <> '1571.00/0.00'
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_b AND monto = 9 AND a_cuenta AND pago_origen_id = v_ef
                      AND pago_padre_id = v_ef AND cobrado_por = v_t AND forma_pago = 'efectivo') THEN
    v_fallas := v_fallas || format('C2 · «No entró» con +9: %s (falta %s, a favor %s, caja %s→%s)', v_txt,
      pg_temp.falta(v_b), pg_temp.a_favor(v_c[2]), v_caja, pg_temp.caja(v_t));
  END IF;
  -- MA7 · reponer el +9 sin borrar su pedazo: el cliente lo tendría dos veces (el pedazo y el redondeo).
  BEGIN
    PERFORM pg_temp.mutar('public.deshacer_no_entro_transferencia(bigint,text)',
                          E'            DELETE FROM pagos pg\n             WHERE pg.id',
                          E'            DELETE FROM pagos pg\n             WHERE false AND pg.id');
    PERFORM pg_temp.mutar('public.deshacer_no_entro_transferencia(bigint,text)',
                          'v_red_rep := v_red_rep + COALESCE(v_red_m, 0);',
                          'v_red_rep := v_red_rep + COALESCE(v_red_m, (v_pz->>''monto'')::numeric);');
    v_txt := pg_temp.aparecio(v_ad, v_tv);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU',
      MESSAGE = (SELECT count(*) FROM pagos WHERE pedido_id = v_b AND monto = 9 AND a_cuenta)::text || ' ' || v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE '1 %' THEN v_fallas := v_fallas || ('MA7 · C2 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.aparecio(v_ad, v_tv);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 0 OR pg_temp.a_favor(v_c[2]) <> 0 OR pg_temp.caja(v_t) <> v_caja
     OR (SELECT monto::text || '/' || redondeo::text FROM pagos WHERE id = v_ef) <> '1571.00/9.00'
     OR EXISTS (SELECT 1 FROM pagos WHERE cliente_id = v_c[2] AND a_cuenta) THEN
    v_fallas := v_fallas || format('C2 · «Apareció la plata» con +9: %s (falta %s, a favor %s, caja %s→%s)', v_txt,
      pg_temp.falta(v_b), pg_temp.a_favor(v_c[2]), v_caja, pg_temp.caja(v_t));
  END IF;

  -- C2b · +9 con una boleta más vieja que la transferencia deja debiendo, después del cobro (PB: si existiera al
  -- cobrar, lo de más la habría pagado): los $ 9 pagan primero la más vieja.
  v_b := pg_temp.boleta(v_c[3], 3571, v_t, v_ad);
  v_txt := pg_temp.cobro(v_t, v_c[3], ARRAY[v_b], 1580);
  v_b2 := pg_temp.boleta(v_c[3], 100, v_t2, v_ad, 5);
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() - interval '5 days' WHERE id = v_b2;
  v_txt := pg_temp.no_entro(v_ad, pg_temp.tv(v_b));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b2) <> 91 OR pg_temp.falta(v_b) <> 2000 OR pg_temp.a_favor(v_c[3]) <> 0 THEN
    v_fallas := v_fallas || format('C2b · el +9 por FIFO: %s (vieja %s, la del cobro %s)', v_txt, pg_temp.falta(v_b2), pg_temp.falta(v_b));
  END IF;

  -- ---------------------------------------------------------- C3 · caja cerrada -
  v_b := pg_temp.boleta(v_c[4], 3571, v_t2, v_ad);
  v_txt := pg_temp.cobro(v_t2, v_c[4], ARRAY[v_b], 1550);
  v_ef := pg_temp.ef(v_b);
  v_tv := pg_temp.tv(v_b);
  INSERT INTO rendiciones_control (fecha, transportista_id, sucursal_id, estado, controlada_por, controlada_at)
  VALUES (v_hoy, v_t2, 1, 'confirmada', v_ad, now()) RETURNING id INTO v_rc;
  v_caja := pg_temp.caja(v_t2);
  -- MA3 · sin dejar pasar la guarda de la caja (la plata no cambia), la caja cerrada frena el «No entró».
  BEGIN
    PERFORM pg_temp.mutar('public.marcar_transferencia(bigint,text,text,text)',
                          E'      PERFORM set_config(''app.reimputacion_pagos'', ''on'', true);\n', '');
    v_txt := pg_temp.no_entro(v_ad, v_tv);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE '42501%' THEN v_fallas := v_fallas || ('MA3 · C3 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.no_entro(v_ad, v_tv);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 2021 OR pg_temp.caja(v_t2) <> v_caja
     OR NOT EXISTS (SELECT 1 FROM rendicion_pagos_confirmados WHERE rendicion_id = v_rc AND pago_id = v_ef
                      AND monto = 1550 AND redondeo = -21) THEN
    v_fallas := v_fallas || format('C3 · «No entró» con la caja cerrada: %s (falta %s, caja %s→%s)', v_txt,
      pg_temp.falta(v_b), v_caja, pg_temp.caja(v_t2));
  END IF;
  v_txt := pg_temp.aparecio(v_ad, v_tv);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 0 OR pg_temp.caja(v_t2) <> v_caja
     OR (SELECT monto::text || '/' || redondeo::text FROM pagos WHERE id = v_ef) <> '1571.00/-21.00' THEN
    v_fallas := v_fallas || format('C3 · «Apareció la plata» con la caja cerrada: %s (falta %s, caja %s→%s)', v_txt,
      pg_temp.falta(v_b), v_caja, pg_temp.caja(v_t2));
  END IF;

  -- -------------------------------------------------------- C4 · sin redondeo -
  v_b := pg_temp.boleta(v_c[5], 3550, v_t, v_ad);
  v_txt := pg_temp.cobro(v_t, v_c[5], ARRAY[v_b], 1550);
  v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.no_entro(v_ad, v_tv);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 2000
     OR (substr(v_txt, 6)::jsonb->>'redondeo_anulado')::numeric <> 0
     OR (SELECT redondeos_anulados FROM transferencias_verificacion WHERE id = v_tv) IS NOT NULL
     OR (SELECT monto FROM pagos WHERE id = pg_temp.ef(v_b)) <> 1550 THEN
    v_fallas := v_fallas || format('C4 · sin redondeo: %s (falta %s)', v_txt, pg_temp.falta(v_b));
  END IF;
  v_txt := pg_temp.aparecio(v_ad, v_tv);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 0
     OR (SELECT redondeos_repuestos FROM transferencias_verificacion WHERE id = v_tv) IS NOT NULL THEN
    v_fallas := v_fallas || format('C4 · sin redondeo, apareció: %s (falta %s)', v_txt, pg_temp.falta(v_b));
  END IF;

  -- --------------------------------------------- C5 · transferencia vieja ---
  -- Un cobro de antes de la marca: sus pagos sin cobro_id.
  v_b := pg_temp.boleta(v_c[6], 3571, v_t, v_ad);
  v_txt := pg_temp.cobro(v_t, v_c[6], ARRAY[v_b], 1550);
  UPDATE pagos SET cobro_id = NULL WHERE cliente_id = v_c[6];
  v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.r(v_ad, 'SELECT public.transferencias_a_verificar(false)::text');
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(substr(v_txt, 6)::jsonb->'items') i
                  WHERE (i->>'id')::bigint = v_tv AND (i->>'redondeo_cobro')::numeric = 0) THEN
    v_fallas := v_fallas || text 'C5 · la lista de una transferencia vieja dice un redondeo';
  END IF;
  v_txt := pg_temp.no_entro(v_ad, v_tv);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 2000
     OR (SELECT redondeo FROM pagos WHERE id = pg_temp.ef(v_b)) <> -21 THEN
    v_fallas := v_fallas || format('C5 · transferencia vieja: %s (falta %s)', v_txt, pg_temp.falta(v_b));
  END IF;

  -- ------------------------------------------------- C6 · reponer con tope ---
  v_b := pg_temp.boleta(v_c[7], 3571, v_t, v_ad);
  v_txt := pg_temp.cobro(v_t, v_c[7], ARRAY[v_b], 1550);
  v_ef := pg_temp.ef(v_b);
  v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.no_entro(v_ad, v_tv);
  -- El cliente paga en la oficina los $ 2.021 que volvió a deber.
  INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, cobrado_por)
  VALUES (v_c[7], v_b, 2021, 'efectivo', v_hoy, v_ad, 1, v_ad);
  -- MA5 · sin el tope, «Apareció la plata» le perdona los $ 21 que ya pagó: la boleta queda cobrada de más.
  BEGIN
    PERFORM pg_temp.mutar('public.deshacer_no_entro_transferencia(bigint,text)',
                          'COALESCE(v_red_falta, 0)', '1000000');
    PERFORM pg_temp.aparecio(v_ad, v_tv);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.falta(v_b)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '-21.00' THEN v_fallas := v_fallas || ('MA5 · C6 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.aparecio(v_ad, v_tv);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 0 OR pg_temp.a_favor(v_c[7]) <> 2000
     OR (substr(v_txt, 6)::jsonb->>'redondeo_repuesto')::numeric <> 0
     OR (SELECT redondeo FROM pagos WHERE id = v_ef) <> 0 THEN
    v_fallas := v_fallas || format('C6 · reponer con tope: %s (falta %s, a favor %s)', v_txt, pg_temp.falta(v_b), pg_temp.a_favor(v_c[7]));
  END IF;

  -- -------------------------------------- C7 · el encargado, sin decidir ---
  v_b := pg_temp.boleta(v_c[8], 3571, v_t, v_ad);
  v_txt := pg_temp.cobro(v_t, v_c[8], ARRAY[v_b], 1550);
  v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.r(v_e, format('SELECT public.marcar_transferencia(%s, ''no_entro'', NULL, ''ensayo R1750'')::text', v_tv));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 0 OR (SELECT redondeo FROM pagos WHERE id = pg_temp.ef(v_b)) <> -21 THEN
    v_fallas := v_fallas || format('C7 · el encargado sin decidir: %s (falta %s)', v_txt, pg_temp.falta(v_b));
  END IF;
  v_txt := pg_temp.no_entro(v_ad, v_tv);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 2021 THEN
    v_fallas := v_fallas || format('C7 · el admin decide después: %s (falta %s)', v_txt, pg_temp.falta(v_b));
  END IF;

  -- -------------------------------------------- C8 · la debe quien cobró ---
  v_b := pg_temp.boleta(v_c[9], 3571, v_t, v_ad);
  v_txt := pg_temp.cobro(v_t, v_c[9], ARRAY[v_b], 1550);
  v_txt := pg_temp.no_entro(v_ad, pg_temp.tv(v_b), 'chofer');
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 0 OR (SELECT redondeo FROM pagos WHERE id = pg_temp.ef(v_b)) <> -21 THEN
    v_fallas := v_fallas || format('C8 · la debe quien cobró: %s (falta %s)', v_txt, pg_temp.falta(v_b));
  END IF;

  -- MA8 · los redondeos de cualquier cobro del cliente (no sólo el de la transferencia): C12 tiene dos cobros, uno
  -- con transferencia y −21 y otro en efectivo con −21; el «No entró» anula sólo el primero.
  v_b := pg_temp.boleta(v_c[12], 3571, v_t, v_ad);
  v_txt := pg_temp.cobro(v_t, v_c[12], ARRAY[v_b], 1550);
  v_b2 := pg_temp.boleta(v_c[12], 3571, v_t, v_ad);
  v_txt := pg_temp.r(v_t, format('SELECT public.cobrar_en_reparto(%s, ARRAY[%s]::bigint[], %L::jsonb, public._tablero_hoy(), NULL, NULL, gen_random_uuid())::text',
                                 v_c[12], v_b2, '[{"monto": 3550, "forma_pago": "efectivo"}]'));
  BEGIN
    PERFORM pg_temp.mutar('public._transferencia_cobros(bigint)',
                          E'     AND (p.id IN',
                          E'     AND p.cliente_id = (SELECT t.cliente_id FROM transferencias_verificacion t WHERE t.id = p_transferencia_id)
     AND (true OR p.id IN');
    PERFORM pg_temp.no_entro(v_ad, pg_temp.tv(v_b));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.falta(v_b2)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '21.00' THEN v_fallas := v_fallas || ('MA8 · C12 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.no_entro(v_ad, pg_temp.tv(v_b));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 2021 OR pg_temp.falta(v_b2) <> 0 THEN
    v_fallas := v_fallas || format('C12 · sólo el cobro de la transferencia: %s (%s, %s)', v_txt, pg_temp.falta(v_b), pg_temp.falta(v_b2));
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
    MESSAGE = format('ENSAYO OK · A0 A1 C1 C2 C2b C3 C4 C5 C6 C7 C8 C12 CC MA1-MA8 (hoy %s)', v_hoy);
 END;
END
$ensayo$;
