-- Ensayo de la migración 585_jornadas_sin_ventana_con_piso (#1725).
--
-- Un único DO que arma sus propios datos (un admin, un preventista V y un chofer T de la sucursal 1,
-- un cliente y cinco boletas) y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no
-- deja rastro. Corre sobre la base de CI sin datos. Usa el día argentino (`_tablero_hoy()`).
-- Sin la migración falla (V1, V2, VD y T3); con ella, ENSAYO OK.
--
-- Boletas (todas de V como vendedor y de T como chofer):
--   E1 · tomada hace 120 días, entregada hoy: $ 7.000 con $ 500 de envío.
--   C1 · tomada hace 200 días, cancelada hoy (el historial lo dice): total 0, total_real $ 3.000,
--        y la foto de la cancelación $ 5.000 con $ 500 de envío.
--   C3 · con fecha dentro de 3 días (un admin no tiene techo), cancelada hoy: foto $ 2.000.
--   E2 · tomada hace 2 días y entregada anteayer.
--   C2 · tomada hace 200 días, cancelada hace 3 días.
--
--   V1 · La jornada de hoy de V: 1 entregado de $ 6.500 (la venta: sin el envío) y 2 rechazados
--        de $ 4.500 + $ 2.000 (la foto, sin el envío; no total_real).
--   V2 · La de los últimos 5 días: las cinco, E2 y C2 en sus días.
--   VD · El detalle de hoy de V: E1 6.500, C1 4.500 y C3 2.000; ni E2 ni C2.
--   T1 · La jornada de hoy de T: 1 entregado de $ 7.000 (el chofer cobra el envío) y 2 rechazados
--        de $ 5.000 + $ 2.000.
--   T3 · El detalle de hoy de T trae C3 (antes, un cancelado con fecha posterior al día se perdía).

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := '1725 ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_v      uuid := gen_random_uuid();
  v_t      uuid := gen_random_uuid();
  v_cli    bigint;
  v_e1     bigint;
  v_c1     bigint;
  v_c3     bigint;
  v_e2     bigint;
  v_c2     bigint;
  v_txt    text;
  v_j      jsonb;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'e1725-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_ad, 'admin', 'AD'), (v_v, 'preventista', 'V'), (v_t, 'transportista', 'T')) AS u(id, rol, que);

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag, v_tag, 'Calle 1725', 1) RETURNING id INTO v_cli;

  INSERT INTO pedidos (cliente_id, fecha, estado, total, cargo_envio, cargo_envio_estado, monto_pagado, estado_pago, canal,
                       usuario_id, creado_por, sucursal_id, transportista_id, fecha_entrega)
  VALUES (v_cli, v_hoy - 120, 'entregado', 7000, 500, 'cobrado', 0, 'pendiente', 'app', v_v, v_ad, 1, v_t, now())
  RETURNING id INTO v_e1;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, cargo_envio, monto_pagado, estado_pago, canal, usuario_id,
                       creado_por, sucursal_id, transportista_id, fecha_entrega)
  VALUES (v_cli, v_hoy - 2, 'entregado', 1000, 0, 0, 'pendiente', 'app', v_v, v_ad, 1, v_t, now() - interval '2 days')
  RETURNING id INTO v_e2;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, total_real, monto_pagado, estado_pago, canal, usuario_id,
                       creado_por, sucursal_id, transportista_id, motivo_cancelacion)
  VALUES (v_cli, v_hoy - 200, 'cancelado', 0, 3000, 0, 'pendiente', 'app', v_v, v_ad, 1, v_t, 'no lo quiso')
  RETURNING id INTO v_c1;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id,
                       creado_por, sucursal_id, transportista_id, motivo_cancelacion)
  VALUES (v_cli, v_hoy + 3, 'cancelado', 0, 0, 'pendiente', 'app', v_v, v_ad, 1, v_t, 'no lo quiso')
  RETURNING id INTO v_c3;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id,
                       creado_por, sucursal_id, transportista_id, motivo_cancelacion)
  VALUES (v_cli, v_hoy - 200, 'cancelado', 0, 0, 'pendiente', 'app', v_v, v_ad, 1, v_t, 'no lo quiso')
  RETURNING id INTO v_c2;

  INSERT INTO pedido_cancelacion_foto (pedido_id, sucursal_id, estado_anterior, total, cargo_envio)
  VALUES (v_c1, 1, 'asignado', 5000, 500), (v_c3, 1, 'asignado', 2000, 0), (v_c2, 1, 'asignado', 900, 0);

  INSERT INTO pedido_historial (pedido_id, usuario_id, campo_modificado, valor_anterior, valor_nuevo, created_at, sucursal_id)
  VALUES (v_c1, v_ad, 'estado', 'asignado', 'cancelado', now(), 1),
         (v_c3, v_ad, 'estado', 'asignado', 'cancelado', now(), 1),
         (v_c2, v_ad, 'estado', 'asignado', 'cancelado', now() - interval '3 days', 1);

  CREATE OR REPLACE FUNCTION pg_temp.r(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', p_uid::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', '1')::text, true);
    EXECUTE 'SET LOCAL ROLE authenticated';
    BEGIN
      EXECUTE p_sql INTO v;
      v := 'PASA ' || COALESCE(v, '');
    EXCEPTION WHEN OTHERS THEN
      v := SQLSTATE || ' ' || SQLERRM;
    END;
    EXECUTE 'RESET ROLE';
    PERFORM set_config('request.jwt.claims', '', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.headers', '', true);
    RETURN v;
  END $f$;

  -- ------------------------------------------------------------------- V1 ---
  v_txt := pg_temp.r(v_ad, format('SELECT public.jornadas_preventista(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)::text', v_v));
  v_j := CASE WHEN v_txt LIKE 'PASA%' THEN NULLIF(substr(v_txt, 6), '')::jsonb END;
  IF v_j IS NULL OR jsonb_array_length(v_j->'dias') <> 1
     OR (v_j->'dias'->0->>'entregados')::int IS DISTINCT FROM 1
     OR (v_j->'dias'->0->>'rechazados')::int IS DISTINCT FROM 2
     OR (v_j->'dias'->0->>'monto_entregado')::numeric IS DISTINCT FROM 6500
     OR (v_j->'dias'->0->>'monto_rechazado')::numeric IS DISTINCT FROM 6500 THEN
    v_fallas := v_fallas || ('V1 · la jornada de hoy de V (1 entregado de 6500, 2 rechazados de 4500 + 2000): ' || left(v_txt, 400));
  END IF;

  -- ------------------------------------------------------------------- V2 ---
  v_txt := pg_temp.r(v_ad, format('SELECT public.jornadas_preventista(public._tablero_hoy() - 5, public._tablero_hoy(), %L::uuid)::text', v_v));
  v_j := CASE WHEN v_txt LIKE 'PASA%' THEN NULLIF(substr(v_txt, 6), '')::jsonb END;
  IF v_j IS NULL
     OR (SELECT sum((d->>'total')::int) FROM jsonb_array_elements(v_j->'dias') d) IS DISTINCT FROM 5
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j->'dias') d
                     WHERE (d->>'dia')::date = v_hoy - 2 AND (d->>'entregados')::int = 1)
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j->'dias') d
                     WHERE (d->>'dia')::date = ((now() - interval '3 days') AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                       AND (d->>'rechazados')::int = 1) THEN
    v_fallas := v_fallas || ('V2 · los últimos 5 días de V (5 boletas, E2 anteayer, C2 hace 3 días): ' || left(v_txt, 400));
  END IF;

  -- ------------------------------------------------------------------- VD ---
  v_txt := pg_temp.r(v_ad, format('SELECT public.jornada_preventista_detalle(public._tablero_hoy(), %L::uuid)::text', v_v));
  v_j := CASE WHEN v_txt LIKE 'PASA%' THEN NULLIF(substr(v_txt, 6), '')::jsonb END;
  IF v_j IS NULL OR jsonb_array_length(v_j) <> 3
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j) e WHERE (e->>'pedido_id')::bigint = v_e1 AND (e->>'monto')::numeric = 6500)
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j) e WHERE (e->>'pedido_id')::bigint = v_c1 AND (e->>'monto')::numeric = 4500)
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j) e WHERE (e->>'pedido_id')::bigint = v_c3 AND (e->>'monto')::numeric = 2000) THEN
    v_fallas := v_fallas || ('VD · el detalle de hoy de V (E1 6500, C1 4500, C3 2000): ' || left(v_txt, 400));
  END IF;

  -- ------------------------------------------------------------------- T1 ---
  v_txt := pg_temp.r(v_ad, format('SELECT public.jornadas_transportista(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)::text', v_t));
  v_j := CASE WHEN v_txt LIKE 'PASA%' THEN NULLIF(substr(v_txt, 6), '')::jsonb END;
  IF v_j IS NULL OR jsonb_array_length(v_j->'dias') <> 1
     OR (v_j->'dias'->0->>'entregados')::int IS DISTINCT FROM 1
     OR (v_j->'dias'->0->>'rechazados')::int IS DISTINCT FROM 2
     OR (v_j->'dias'->0->>'monto_entregado')::numeric IS DISTINCT FROM 7000
     OR (v_j->'dias'->0->>'monto_rechazado')::numeric IS DISTINCT FROM 7000 THEN
    v_fallas := v_fallas || ('T1 · la jornada de hoy de T (1 entregado de 7000, 2 rechazados de 5000 + 2000): ' || left(v_txt, 400));
  END IF;

  -- ------------------------------------------------------------------- T3 ---
  v_txt := pg_temp.r(v_ad, format('SELECT public.jornada_transportista_detalle(public._tablero_hoy(), %L::uuid)::text', v_t));
  v_j := CASE WHEN v_txt LIKE 'PASA%' THEN NULLIF(substr(v_txt, 6), '')::jsonb END;
  IF v_j IS NULL OR jsonb_array_length(v_j) <> 3
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j) e WHERE (e->>'pedido_id')::bigint = v_c3 AND (e->>'monto')::numeric = 2000)
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_j) e WHERE (e->>'pedido_id')::bigint IN (v_e2, v_c2)) THEN
    v_fallas := v_fallas || ('T3 · el detalle de hoy de T (E1, C1 y C3; ni E2 ni C2): ' || left(v_txt, 400));
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK', MESSAGE = format('ENSAYO OK · V1 V2 VD T1 T3 (hoy %s)', v_hoy);
 END;
END
$ensayo$;
