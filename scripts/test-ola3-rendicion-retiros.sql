-- Ensayo de la migración NNN_ola3_rendicion_retiros (Rend-B10 y VTA-11, parte de #1522): un retiro en
-- depósito entra en la rendición de quien lo marcó entregado (pedidos.entregado_por), y revertirlo con esa
-- rendición cerrada se rechaza, por REST y por el server, como la entrega de un chofer.
--
-- Un único DO que arma sus propios datos (gente, un cliente habilitado para vale blanco, un producto y
-- pedidos nuevos en la sucursal 1) y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja
-- rastro. Corre sobre la base de CI sin datos. Sin la migración falla (R1 a R6 y R8); con ella,
-- ENSAYO OK. Usa el día argentino (`_tablero_hoy()`).
--
-- Gente: E encargado y AD admin de la 1; A chofer de la 1.
--   R7 · Una entrega del chofer A sigue en la rendición de A (no cambia nada para un chofer).
--   R9 · Un pedido asignado al chofer A que marca entregado E sigue en la rendición de A, no en la de E
--        (decisión del dueño: la rendición del encargado es sólo para lo que no tiene transportista).
--   R5 · Un retiro de AD (r3, nace entregado): cuenta en su rendición. Si queda en rendicion_retiros_fuera con su
--        entregado_at (un retiro de antes de la NNN que no entra) no cuenta; con otro entregado_at (se
--        volvió a entregar), sí.
--   R6 · AD pasa r3 a vale blanco: cambiar_tipo_factura_pedido toma la rendición de AD (#1744).
--   R1 · E marca un retiro (r1) por REST: queda entregado_por = E y cuenta $ 1.000 en la rendición de E.
--   R2 · AD cierra la rendición de hoy de E, que sólo tiene ese retiro: entra (sin la NNN, «nada que
--        rendir») y la foto congela $ 1.000.
--   R3 · VTA-11: E revierte r1 por REST con la rendición cerrada: 42501, y r1 sigue entregado. Por el server
--        (sin sesión), lo mismo: lo frena el AFTER.
--   R4 · E marca otro retiro (r2) hoy, con su rendición cerrada: 42501.
--   R8 · Ponerle la marca de retiro a una entrega vieja sin chofer que marcó E (p8), con la rendición de E
--        cerrada: 42501 por REST y por el server (el trigger de la entrega mira también la marca).

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'RR ' || left(gen_random_uuid()::text, 8);
  v_e      uuid := gen_random_uuid();
  v_ad     uuid := gen_random_uuid();
  v_a      uuid := gen_random_uuid();
  v_cli    bigint;
  v_prod   bigint;
  v_r1     bigint;
  v_r2     bigint;
  v_r3     bigint;
  v_pa     bigint;
  v_p8     bigint;
  v_p9     bigint;
  v_at     timestamptz;
  v_txt    text;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'rr-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_e, 'encargado', 'E'), (v_ad, 'admin', 'AD'), (v_a, 'transportista', 'A')) AS u(id, rol, que);

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id, tipo_factura_default)
  VALUES (v_tag, v_tag, 'Calle RR 1', 1, 'VB') RETURNING id INTO v_cli;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' producto', 100, 1000, 60, 1) RETURNING id INTO v_prod;

  -- r1, r2 y r3 pendientes sin chofer (se entregan como retiro en el ensayo); pa del chofer A, nace entregado.
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id)
  VALUES (v_cli, v_hoy, 'pendiente', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1) RETURNING id INTO v_r1;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id)
  VALUES (v_cli, v_hoy, 'pendiente', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1) RETURNING id INTO v_r2;
  -- r3 nace retiro entregado (un INSERT no dispara el trigger de la entrega, así que nada toma la rendición
  -- de AD antes de R6; entregado_por sale de usuario_id, sin sesión).
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, retiro_deposito, fecha_entrega)
  VALUES (v_cli, v_hoy, 'entregado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1, true,
          (v_hoy::text || 'T12:00:00-03:00')::timestamptz) RETURNING id INTO v_r3;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id, fecha_entrega)
  VALUES (v_cli, v_hoy, 'entregado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_a, now()) RETURNING id INTO v_pa;
  -- p9: asignado al chofer A, lo entrega E (R9).
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_a) RETURNING id INTO v_p9;
  -- p8: una entrega vieja sin chofer y sin marca de retiro, que marcó E hoy (como las de antes del retiro en
  -- depósito). Hoy no se puede crear así: se inserta sin triggers, con su entregado_por.
  SET LOCAL session_replication_role = replica;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, fecha_entrega, entregado_por, entregado_at)
  VALUES (v_cli, v_hoy, 'entregado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1,
          (v_hoy::text || 'T12:00:00-03:00')::timestamptz, v_e, now()) RETURNING id INTO v_p8;
  SET LOCAL session_replication_role = origin;
  INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, sucursal_id)
  SELECT x.p, v_prod, 10, 100, 1000, 1 FROM unnest(ARRAY[v_r1, v_r2, v_r3, v_pa, v_p8, v_p9]) AS x(p);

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
  -- Como p_uid (NULL: el server, sin sesión): PASA <resultado> o el SQLSTATE y el mensaje.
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
  -- La entrega de un retiro como la hace el front (usePedidosQuery: estado, fecha_entrega a mediodía, retiro).
  CREATE OR REPLACE FUNCTION pg_temp.retiro(p_ped bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT format('UPDATE pedidos SET estado = ''entregado'', retiro_deposito = true, fecha_entrega = %L::timestamptz
                    WHERE id = %s RETURNING id::text',
                  public._tablero_hoy()::text || 'T12:00:00-03:00', p_ped);
  $f$;
  -- «Revertir entrega» de un pedido sin chofer (PedidosContainer: a pendiente, sin fecha de entrega).
  CREATE OR REPLACE FUNCTION pg_temp.revertir(p_ped bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT format('UPDATE pedidos SET estado = ''pendiente'', fecha_entrega = NULL WHERE id = %s RETURNING id::text', p_ped);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.entregado(p_t uuid) RETURNS numeric LANGUAGE sql AS $f$
    SELECT COALESCE(sum(tot_entregado), 0) FROM public._rendicion_entregas(1, public._tablero_hoy(), public._tablero_hoy())
     WHERE t_id = p_t;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.tomada(p_t uuid) RETURNS boolean LANGUAGE sql AS $f$
    SELECT EXISTS (SELECT 1 FROM pg_locks l
                    WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.mode = 'ShareLock' AND l.granted
                      AND ((l.classid::bigint << 32) | l.objid::bigint)
                          = public._rendicion_clave(p_t, public._tablero_hoy(), 1));
  $f$;

  -- ------------------------------------------------------------------- R7 ---
  IF pg_temp.entregado(v_a) <> 1000 THEN
    v_fallas := v_fallas || format('R7 · la entrega del chofer A no cuenta $ 1.000 en su rendición (%s)', pg_temp.entregado(v_a));
  END IF;

  -- ------------------------------------------------------------------- R9 ---
  -- Regla del dueño: «La rendición del encargado es sólo para lo que no tiene transportista asignado». Un
  -- pedido con chofer que entrega E sigue en la rendición del chofer, no en la de E.
  v_txt := pg_temp.r(v_e, format('UPDATE pedidos SET estado = ''entregado'', fecha_entrega = %L::timestamptz WHERE id = %s RETURNING id::text',
                                 v_hoy::text || 'T12:00:00-03:00', v_p9));
  IF v_txt NOT LIKE 'PASA%' OR (SELECT entregado_por FROM pedidos WHERE id = v_p9) IS DISTINCT FROM v_e
     OR pg_temp.entregado(v_a) <> 2000 OR pg_temp.entregado(v_e) <> 0 THEN
    v_fallas := v_fallas || format('R9 · el pedido del chofer A que entregó E no quedó en la rendición de A (%s; A %s, E %s)',
                                   v_txt, pg_temp.entregado(v_a), pg_temp.entregado(v_e));
  END IF;

  -- ------------------------------------------------------------------- R5 ---
  SELECT entregado_at INTO v_at FROM pedidos WHERE id = v_r3;
  IF (SELECT entregado_por FROM pedidos WHERE id = v_r3) IS DISTINCT FROM v_ad OR pg_temp.entregado(v_ad) <> 1000 THEN
    v_fallas := v_fallas || format('R5 · el retiro de AD no cuenta en su rendición (entregado %s)', pg_temp.entregado(v_ad));
  END IF;
  IF pg_temp.tomada(v_ad) THEN
    v_fallas := v_fallas || 'R5 · la rendición de AD ya estaba tomada antes de R6: R6 no mediría nada'::text;
  END IF;
  IF to_regclass('public.rendicion_retiros_fuera') IS NULL THEN
    v_fallas := v_fallas || 'R5 · no existe rendicion_retiros_fuera'::text;
  ELSE
    EXECUTE 'INSERT INTO public.rendicion_retiros_fuera (pedido_id, entregado_at) VALUES ($1, $2)' USING v_r3, v_at;
    IF pg_temp.entregado(v_ad) <> 0 THEN
      v_fallas := v_fallas || format('R5 · un retiro de antes que quedó afuera sigue contando (%s)', pg_temp.entregado(v_ad));
    END IF;
    EXECUTE 'UPDATE public.rendicion_retiros_fuera SET entregado_at = $2 - interval ''1 day'' WHERE pedido_id = $1' USING v_r3, v_at;
    IF pg_temp.entregado(v_ad) <> 1000 THEN
      v_fallas := v_fallas || format('R5 · un retiro que se volvió a entregar (otro entregado_at) no cuenta (%s)', pg_temp.entregado(v_ad));
    END IF;
  END IF;

  -- ------------------------------------------------------------------- R6 ---
  -- Antes de cerrar nada: con una rendición de hoy cerrada en la sucursal, la guarda de caja del vale blanco
  -- rechazaría el cambio.
  v_txt := pg_temp.r(v_ad, format('SELECT public.cambiar_tipo_factura_pedido(%s, ''VB'', %L::uuid)::text', v_r3, v_ad));
  IF v_txt NOT LIKE 'PASA%"success": true%' OR NOT pg_temp.tomada(v_ad) THEN
    v_fallas := v_fallas || format('R6 · pasar a vale blanco el retiro de AD no tomó su rendición (%s; tomada %s)',
                                   v_txt, pg_temp.tomada(v_ad));
  END IF;

  -- ------------------------------------------------------------------- R1 ---
  v_txt := pg_temp.r(v_e, pg_temp.retiro(v_r1));
  IF v_txt NOT LIKE 'PASA%' OR (SELECT entregado_por FROM pedidos WHERE id = v_r1) IS DISTINCT FROM v_e
     OR pg_temp.entregado(v_e) <> 1000 THEN
    v_fallas := v_fallas || format('R1 · el retiro que marcó E no cuenta $ 1.000 en la rendición de E (%s; entregado %s)',
                                   v_txt, pg_temp.entregado(v_e));
  END IF;

  -- ------------------------------------------------------------------- R2 ---
  v_txt := pg_temp.r(v_ad, format('SELECT public.confirmar_rendicion(public._tablero_hoy(), %L::uuid, ''confirmada'', %L::jsonb, ''ensayo RR'')::text',
                                  v_e, jsonb_build_object('vistos', '[]'::jsonb, 'efectivo_contado', 0)));
  IF v_txt NOT LIKE 'PASA%' OR NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_e AND sucursal_id = 1
                                              AND fecha = v_hoy AND estado = 'confirmada'
                                              AND total_entregado_confirmado = 1000 AND cantidad_pedidos_confirmada = 1) THEN
    v_fallas := v_fallas || ('R2 · no se pudo cerrar la rendición de E con el retiro ($ 1.000, 1 pedido): ' || v_txt);
  ELSE
    -- ----------------------------------------------------------------- R3 ---
    v_txt := pg_temp.r(v_e, pg_temp.revertir(v_r1));
    IF v_txt NOT LIKE '42501%ya fue controlada%' OR (SELECT estado FROM pedidos WHERE id = v_r1) <> 'entregado' THEN
      v_fallas := v_fallas || format('R3 · E revirtió por REST el retiro con su rendición cerrada (%s)', v_txt);
    END IF;
    v_txt := pg_temp.r(NULL, pg_temp.revertir(v_r1));
    IF v_txt NOT LIKE '42501%ya fue controlada%' OR (SELECT estado FROM pedidos WHERE id = v_r1) <> 'entregado' THEN
      v_fallas := v_fallas || format('R3 · el server revirtió el retiro con la rendición de E cerrada (%s)', v_txt);
    END IF;

    -- ----------------------------------------------------------------- R4 ---
    v_txt := pg_temp.r(v_e, pg_temp.retiro(v_r2));
    IF v_txt NOT LIKE '42501%ya fue controlada%' OR (SELECT estado FROM pedidos WHERE id = v_r2) <> 'pendiente' THEN
      v_fallas := v_fallas || format('R4 · E marcó otro retiro hoy con su rendición cerrada (%s)', v_txt);
    END IF;
    -- --------------------------------------------------------------- R8 ---
    -- Ponerle la marca de retiro a una entrega vieja de E (p8) la pasaría a su rendición cerrada.
    v_txt := pg_temp.r(v_e, format('UPDATE pedidos SET retiro_deposito = true WHERE id = %s RETURNING id::text', v_p8));
    IF v_txt NOT LIKE '42501%ya fue controlada%' OR (SELECT retiro_deposito FROM pedidos WHERE id = v_p8) THEN
      v_fallas := v_fallas || format('R8 · E marcó como retiro una entrega vieja con su rendición cerrada (%s)', v_txt);
    END IF;
    v_txt := pg_temp.r(NULL, format('UPDATE pedidos SET retiro_deposito = true WHERE id = %s RETURNING id::text', v_p8));
    IF v_txt NOT LIKE '42501%ya fue controlada%' OR (SELECT retiro_deposito FROM pedidos WHERE id = v_p8) THEN
      v_fallas := v_fallas || format('R8 · el server marcó como retiro una entrega vieja de E con su rendición cerrada (%s)', v_txt);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_e AND sucursal_id = 1
                      AND fecha = v_hoy AND estado = 'confirmada' AND total_entregado_confirmado = 1000)
       OR pg_temp.entregado(v_e) <> 1000 THEN
      v_fallas := v_fallas || format('R3/R4/R8 · la rendición cerrada de E cambió (vivo %s)', pg_temp.entregado(v_e));
    END IF;
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK', MESSAGE = format('ENSAYO OK · R1 R2 R3 R4 R5 R6 R7 R8 R9 (hoy %s)', v_hoy);
 EXCEPTION
   WHEN SQLSTATE 'ZZ0OK' OR SQLSTATE 'ZZ0FA' THEN RAISE;
   WHEN OTHERS THEN
     RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ (error inesperado): ' || SQLERRM;
 END;
END
$ensayo$;
