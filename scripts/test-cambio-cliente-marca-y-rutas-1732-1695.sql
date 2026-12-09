-- Ensayo de la migración 586_cambio_cliente_marca_y_cierre_de_rutas (#1732 y casilla 2 de #1695).
--
-- Un único DO que arma sus propios datos (un admin y un encargado de la sucursal 1, dos choferes, un cliente,
-- tres pedidos y dos rutas) y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja
-- rastro. Corre sobre la base de CI sin datos. Usa el día argentino (`_tablero_hoy()`).
-- Sin la migración falla (M2, M4, R1 y R2); con ella, ENSAYO OK.
--
--   M1 · COB-b5 sigue: cancelar_pedido_con_stock con 'cambio_de_cliente' por llamada directa, sin
--        la marca, se rechaza con el mensaje de siempre y el pedido no se cancela.
--   M2 · Con la marca del cambio de cliente para ESE pedido (lo que pone cambiar_cliente_pedido),
--        pasa: el pedido queda cancelado con el tipo 'cambio_de_cliente'.
--   M3 · La marca de OTRO pedido no sirve: se rechaza.
--   M4 · La marca se consume: después de M2 queda vacía, y una segunda llamada directa con el mismo
--        pedido se rechaza.
--   R1 · Un encargado de la sucursal 1 llama a cerrar_recorridos_vencidos(NULL): cierra la ruta
--        vencida de la 1 y no la de la 2.
--   R2 · Con la sucursal 2, que no es suya: 42501, y la ruta de la 2 sigue en curso.
--   R3 · El server (sin sesión) con la sucursal 2: la cierra.

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := '1732 ' || left(gen_random_uuid()::text, 8);
  v_e      uuid := gen_random_uuid();
  v_ad     uuid := gen_random_uuid();
  v_t1     uuid := gen_random_uuid();
  v_t2     uuid := gen_random_uuid();
  v_cli    bigint;
  v_p1     bigint;
  v_p2     bigint;
  v_p3     bigint;
  v_r1     bigint;
  v_r2     bigint;
  v_j      jsonb;
  v_txt    text;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'e1732-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', u.suc),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_e, 'encargado', 1, 'E'), (v_ad, 'admin', 1, 'AD'), (v_t1, 'transportista', 1, 'T1'),
                 (v_t2, 'transportista', 2, 'T2')) AS u(id, rol, suc, que);

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag, v_tag, 'Calle 1732', 1) RETURNING id INTO v_cli;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id)
  VALUES (v_cli, v_hoy, 'pendiente', 0, 0, 'pendiente', 'app', v_e, v_e, 1) RETURNING id INTO v_p1;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id)
  VALUES (v_cli, v_hoy, 'pendiente', 0, 0, 'pendiente', 'app', v_e, v_e, 1) RETURNING id INTO v_p2;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id)
  VALUES (v_cli, v_hoy, 'pendiente', 0, 0, 'pendiente', 'app', v_e, v_e, 1) RETURNING id INTO v_p3;

  -- La cancelación es del admin de la sucursal 1 (como la llama cambiar_cliente_pedido).
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_ad, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_ad::text, true);
  PERFORM set_config('request.headers', json_build_object('x-sucursal-id', '1')::text, true);

  -- ------------------------------------------------------------------- M1 ---
  PERFORM set_config('app.cancelacion_cambio_cliente', '', true);
  v_j := public.cancelar_pedido_con_stock(v_p1, 'ensayo 1732', v_ad, 'cambio_de_cliente');
  IF COALESCE((v_j->>'success')::boolean, false) OR v_j->>'error' NOT LIKE '%lo pone el cambio de cliente%'
     OR (SELECT estado FROM pedidos WHERE id = v_p1) <> 'pendiente' THEN
    v_fallas := v_fallas || ('M1 · por llamada directa no se rechazó: ' || v_j::text);
  END IF;

  -- ------------------------------------------------------------------- M3 ---
  PERFORM set_config('app.cancelacion_cambio_cliente', v_p2::text, true);
  v_j := public.cancelar_pedido_con_stock(v_p3, 'ensayo 1732', v_ad, 'cambio_de_cliente');
  IF COALESCE((v_j->>'success')::boolean, false) OR (SELECT estado FROM pedidos WHERE id = v_p3) <> 'pendiente' THEN
    v_fallas := v_fallas || ('M3 · la marca de otro pedido sirvió: ' || v_j::text);
  END IF;

  -- ------------------------------------------------------------------- M2 ---
  PERFORM set_config('app.cancelacion_cambio_cliente', v_p1::text, true);
  BEGIN
    v_j := public.cancelar_pedido_con_stock(v_p1, 'ensayo 1732', v_ad, 'cambio_de_cliente');
  EXCEPTION WHEN OTHERS THEN
    v_j := jsonb_build_object('success', false, 'error', SQLSTATE || ' ' || SQLERRM);
  END;
  IF NOT COALESCE((v_j->>'success')::boolean, false)
     OR (SELECT estado || '/' || COALESCE(motivo_cancelacion_tipo, '-') FROM pedidos WHERE id = v_p1) <> 'cancelado/cambio_de_cliente' THEN
    v_fallas := v_fallas || ('M2 · con la marca del pedido no se canceló: ' || v_j::text);
  END IF;

  -- ------------------------------------------------------------------- M4 ---
  IF COALESCE(current_setting('app.cancelacion_cambio_cliente', true), '') <> '' THEN
    v_fallas := v_fallas || ('M4 · la marca no se consumió: ' || current_setting('app.cancelacion_cambio_cliente', true));
  END IF;
  v_j := public.cancelar_pedido_con_stock(v_p2, 'ensayo 1732', v_ad, 'cambio_de_cliente');
  IF COALESCE((v_j->>'success')::boolean, false) OR (SELECT estado FROM pedidos WHERE id = v_p2) <> 'pendiente' THEN
    v_fallas := v_fallas || ('M4 · una segunda llamada directa pasó: ' || v_j::text);
  END IF;
  PERFORM set_config('app.cancelacion_cambio_cliente', '', true);

  -- ------------------------------------------------------------------- R1 ---
  INSERT INTO recorridos (transportista_id, fecha, estado, sucursal_id)
  VALUES (v_t1, v_hoy - 1, 'en_curso', 1) RETURNING id INTO v_r1;
  INSERT INTO recorridos (transportista_id, fecha, estado, sucursal_id)
  VALUES (v_t2, v_hoy - 1, 'en_curso', 2) RETURNING id INTO v_r2;

  -- La función es del server (EXECUTE sólo para service_role): se llama como postgres con la
  -- sesión del encargado, que es lo que vería si alguien se la concediera a authenticated.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_e, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_e::text, true);
  PERFORM set_config('request.headers', json_build_object('x-sucursal-id', '1')::text, true);
  BEGIN
    PERFORM public.cerrar_recorridos_vencidos(NULL);
    v_txt := 'PASA';
  EXCEPTION WHEN OTHERS THEN
    v_txt := SQLSTATE || ' ' || SQLERRM;
  END;
  IF v_txt <> 'PASA' OR (SELECT estado FROM recorridos WHERE id = v_r1) <> 'completado'
     OR (SELECT estado FROM recorridos WHERE id = v_r2) <> 'en_curso' THEN
    v_fallas := v_fallas || format('R1 · el encargado de la 1 (%s): la ruta de la 1 quedó %s y la de la 2 %s',
                                   v_txt, (SELECT estado FROM recorridos WHERE id = v_r1),
                                   (SELECT estado FROM recorridos WHERE id = v_r2));
  END IF;

  -- ------------------------------------------------------------------- R2 ---
  BEGIN
    PERFORM public.cerrar_recorridos_vencidos(2);
    v_txt := 'PASA';
  EXCEPTION WHEN OTHERS THEN
    v_txt := SQLSTATE || ' ' || SQLERRM;
  END;
  IF v_txt NOT LIKE '42501 %' OR (SELECT estado FROM recorridos WHERE id = v_r2) <> 'en_curso' THEN
    v_fallas := v_fallas || format('R2 · el encargado de la 1 con la sucursal 2 (%s): la ruta de la 2 quedó %s',
                                   v_txt, (SELECT estado FROM recorridos WHERE id = v_r2));
  END IF;

  -- ------------------------------------------------------------------- R3 ---
  PERFORM set_config('request.jwt.claims', '', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.headers', '', true);
  PERFORM public.cerrar_recorridos_vencidos(2);
  IF (SELECT estado FROM recorridos WHERE id = v_r2) <> 'completado' THEN
    v_fallas := v_fallas || ('R3 · el server no cerró la ruta de la 2: ' || (SELECT estado FROM recorridos WHERE id = v_r2));
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK', MESSAGE = format('ENSAYO OK · M1 M2 M3 M4 R1 R2 R3 (hoy %s)', v_hoy);
 END;
END
$ensayo$;
