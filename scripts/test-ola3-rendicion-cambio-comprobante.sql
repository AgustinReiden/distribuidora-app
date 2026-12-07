-- Ensayo de la migración 575_ola3_rendicion_cambio_comprobante (#1744, parte de #1690): cambiar el
-- comprobante de una boleta entregada con chofer (cambiar_tipo_factura_pedido) toma la rendición de ese
-- día, compartida, como el trigger de la entrega desde la 567. La carrera en sí (40001 con un cierre en
-- curso, y el cierre que espera al cambio) pide dos sesiones: la mide
-- scripts/concurrencia/r1744-comprobante-y-cierre.sh.
--
-- Un único DO que arma sus propios datos (gente, un cliente habilitado para vale blanco, un producto y
-- boletas nuevas en la sucursal 1) y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja
-- rastro. Corre sobre la base de CI sin datos. Sin la migración falla (K1 y K2: el cambio entra sin tomar
-- la rendición); con ella, ENSAYO OK. Usa el día argentino (`_tablero_hoy()`).
--
-- Gente: A, B, D y M choferes de la 1; AD admin.
--   K1 · AD pasa a vale blanco una boleta ZZ que A entregó hoy: entra y la rendición de hoy de A queda
--        tomada, compartida, por esta sesión. Lo entregado de A baja a 0 (el vale no cuenta).
--   K2 · AD saca de vale blanco uno que B entregó hoy (pasa a ZZ): entra y la de B queda tomada.
--   K3 · AD pasa a vale blanco una boleta pendiente con D como chofer: nace entregada y sin chofer, no es
--        de ninguna rendición, y la de D no se toma.
--   K4 · Con la rendición de hoy de A confirmada, la guarda de caja de siempre sigue: pasar a vale blanco
--        otra boleta que A entregó hoy se rechaza («la caja está cerrada»), y la rendición queda igual.
--   M1 · Mutante: sin la toma, el cambio de una boleta de M entra y la rendición de M no queda tomada.

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'CC ' || left(gen_random_uuid()::text, 8);
  v_a      uuid := gen_random_uuid();
  v_b      uuid := gen_random_uuid();
  v_d      uuid := gen_random_uuid();
  v_m      uuid := gen_random_uuid();
  v_ad     uuid := gen_random_uuid();
  v_cli    bigint;
  v_prod   bigint;
  v_p1     bigint;
  v_p2     bigint;
  v_p3     bigint;
  v_p4     bigint;
  v_pm     bigint;
  v_txt    text;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'cc-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_a, 'transportista', 'A'), (v_b, 'transportista', 'B'), (v_d, 'transportista', 'D'),
                 (v_m, 'transportista', 'M'), (v_ad, 'admin', 'AD')) AS u(id, rol, que);

  -- Un cliente habilitado para vale blanco y un producto con precio de lista ($ 100) y costo ($ 60).
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id, tipo_factura_default)
  VALUES (v_tag, v_tag, 'Calle CC 1', 1, 'VB') RETURNING id INTO v_cli;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' producto', 100, 1000, 60, 1) RETURNING id INTO v_prod;

  -- p1 de A, pm de M (ZZ, $ 1.000, entregadas hoy), p3 de D (ZZ, pendiente), p4 de A (ZZ, entregada hoy) y
  -- p2 de B (vale blanco entregado hoy, $ 600 a costo, saldado). Cada una con su línea de 10 u. Las entregadas
  -- nacen entregadas: entregarlas con un UPDATE ya tomaría la rendición de su chofer (el trigger de la entrega,
  -- desde la 567), y K1, K2 y M1 no medirían nada. Un INSERT no dispara ese trigger.
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id, fecha_entrega)
  VALUES (v_cli, v_hoy, 'entregado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_a, now()) RETURNING id INTO v_p1;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id, fecha_entrega)
  VALUES (v_cli, v_hoy, 'entregado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_m, now()) RETURNING id INTO v_pm;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'pendiente', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_d) RETURNING id INTO v_p3;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id, fecha_entrega)
  VALUES (v_cli, v_hoy, 'entregado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_a, now()) RETURNING id INTO v_p4;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id, tipo_factura, fecha_entrega)
  VALUES (v_cli, v_hoy, 'entregado', 600, 600, 'pagado', 'app', v_ad, v_ad, 1, v_b, 'VB', now()) RETURNING id INTO v_p2;
  INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, sucursal_id)
  SELECT x.p, v_prod, 10, CASE WHEN x.p = v_p2 THEN 60 ELSE 100 END, CASE WHEN x.p = v_p2 THEN 600 ELSE 1000 END, 1
    FROM unnest(ARRAY[v_p1, v_pm, v_p3, v_p4, v_p2]) AS x(p);

  -- ---------------------------------------------------------------- helpers -
  CREATE OR REPLACE FUNCTION pg_temp.como(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims',
                       CASE WHEN p_uid IS NULL THEN ''
                            ELSE json_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
    PERFORM set_config('request.headers',
                       CASE WHEN p_uid IS NULL THEN '' ELSE json_build_object('x-sucursal-id', '1')::text END, true);
    IF p_uid IS NULL THEN
      EXECUTE 'RESET ROLE';
    ELSE
      EXECUTE 'SET LOCAL ROLE authenticated';
    END IF;
  END $f$;
  -- Como p_uid: PASA <resultado> o el SQLSTATE y el mensaje.
  CREATE OR REPLACE FUNCTION pg_temp.r(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM pg_temp.como(p_uid);
    BEGIN
      EXECUTE p_sql INTO v;
      v := 'PASA ' || COALESCE(v, '');
    EXCEPTION WHEN OTHERS THEN
      v := SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL);
    RETURN v;
  END $f$;
  -- cambiar_tipo_factura_pedido como lo llama el front.
  CREATE OR REPLACE FUNCTION pg_temp.cambio(p_ped bigint, p_tipo text, p_uid uuid) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.cambiar_tipo_factura_pedido(%s, %L, %L::uuid)::text', p_ped, p_tipo, p_uid);
  $f$;
  -- La rendición de hoy de p_t tomada compartida por esta sesión (_rendicion_clave en pg_locks).
  CREATE OR REPLACE FUNCTION pg_temp.tomada(p_t uuid) RETURNS boolean LANGUAGE sql AS $f$
    SELECT EXISTS (SELECT 1 FROM pg_locks l
                    WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.mode = 'ShareLock' AND l.granted
                      AND ((l.classid::bigint << 32) | l.objid::bigint)
                          = public._rendicion_clave(p_t, public._tablero_hoy(), 1));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.entregado(p_t uuid) RETURNS numeric LANGUAGE sql AS $f$
    SELECT COALESCE(sum(tot_entregado), 0) FROM public._rendicion_entregas(1, public._tablero_hoy(), public._tablero_hoy())
     WHERE t_id = p_t;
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

  -- ------------------------------------------------------------------- M1 ---
  -- Primero, sobre M (cada caso usa un chofer propio: lo tomado dura toda la transacción).
  BEGIN
    PERFORM pg_temp.mutar('public.cambiar_tipo_factura_pedido(bigint,character varying,uuid)',
                          '     AND NOT pg_try_advisory_xact_lock_shared(public._rendicion_clave(',
                          '     AND false AND NOT pg_try_advisory_xact_lock_shared(public._rendicion_clave(', 1);
    v_txt := pg_temp.r(v_ad, pg_temp.cambio(v_pm, 'VB', v_ad));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = CASE WHEN v_txt LIKE 'PASA%"success": true%' AND NOT pg_temp.tomada(v_m)
                                                            THEN 'muerde' ELSE 'no muerde: ' || v_txt END;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M1 · ' || v_txt); END IF;

  -- ------------------------------------------------------------------- K1 ---
  IF pg_temp.tomada(v_a) OR pg_temp.entregado(v_a) <> 2000 THEN
    v_fallas := v_fallas || format('K1 · antes del cambio, la de A ya estaba tomada o lo entregado no es $ 2.000 (%s)',
                                   pg_temp.entregado(v_a));
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.cambio(v_p1, 'VB', v_ad));
  IF v_txt NOT LIKE 'PASA%"success": true%' OR NOT pg_temp.tomada(v_a)
     OR (SELECT tipo_factura FROM pedidos WHERE id = v_p1) IS DISTINCT FROM 'VB' OR pg_temp.entregado(v_a) <> 1000 THEN
    v_fallas := v_fallas || format('K1 · pasar a vale blanco la boleta de A no tomó su rendición (%s; tomada %s; entregado %s)',
                                   v_txt, pg_temp.tomada(v_a), pg_temp.entregado(v_a));
  END IF;

  -- ------------------------------------------------------------------- K2 ---
  v_txt := pg_temp.r(v_ad, pg_temp.cambio(v_p2, 'ZZ', v_ad));
  IF v_txt NOT LIKE 'PASA%"success": true%' OR NOT pg_temp.tomada(v_b)
     OR COALESCE((SELECT tipo_factura FROM pedidos WHERE id = v_p2), 'ZZ') <> 'ZZ' OR pg_temp.entregado(v_b) <> 1000 THEN
    v_fallas := v_fallas || format('K2 · sacar de vale blanco el de B no tomó su rendición (%s; tomada %s; entregado %s)',
                                   v_txt, pg_temp.tomada(v_b), pg_temp.entregado(v_b));
  END IF;

  -- ------------------------------------------------------------------- K3 ---
  v_txt := pg_temp.r(v_ad, pg_temp.cambio(v_p3, 'VB', v_ad));
  IF v_txt NOT LIKE 'PASA%"success": true%' OR pg_temp.tomada(v_d)
     OR (SELECT transportista_id FROM pedidos WHERE id = v_p3) IS NOT NULL THEN
    v_fallas := v_fallas || format('K3 · la boleta pendiente de D tomó una rendición o quedó con chofer (%s; tomada %s)',
                                   v_txt, pg_temp.tomada(v_d));
  END IF;

  -- ------------------------------------------------------------------- K4 ---
  v_txt := pg_temp.r(v_ad, format('SELECT public.confirmar_rendicion(public._tablero_hoy(), %L::uuid, ''confirmada'', %L::jsonb, ''ensayo CC'')::text',
                                  v_a, jsonb_build_object('vistos', '[]'::jsonb, 'efectivo_contado', 0)));
  IF v_txt NOT LIKE 'PASA%' OR NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_a AND sucursal_id = 1
                                              AND fecha = v_hoy AND estado = 'confirmada' AND total_entregado_confirmado = 1000) THEN
    v_fallas := v_fallas || ('K4 · no se pudo cerrar la de A con $ 1.000 entregados: ' || v_txt);
  ELSE
    v_txt := pg_temp.r(v_ad, pg_temp.cambio(v_p4, 'VB', v_ad));
    IF v_txt NOT LIKE '%la caja está cerrada%' OR COALESCE((SELECT tipo_factura FROM pedidos WHERE id = v_p4), 'ZZ') <> 'ZZ'
       OR pg_temp.entregado(v_a) <> 1000 THEN
      v_fallas := v_fallas || format('K4 · con la de A cerrada, pasar a vale blanco otra boleta suya no se rechazó (%s)', v_txt);
    END IF;
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK', MESSAGE = format('ENSAYO OK · M1 K1 K2 K3 K4 (hoy %s)', v_hoy);
 EXCEPTION
   WHEN SQLSTATE 'ZZ0OK' OR SQLSTATE 'ZZ0FA' THEN RAISE;
   WHEN OTHERS THEN
     RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ (error inesperado): ' || SQLERRM;
 END;
END
$ensayo$;
