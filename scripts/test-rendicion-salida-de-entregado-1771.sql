-- Ensayo de la migración 582_rendicion_salida_de_entregado (#1771, parte de #1522): sacar un pedido de
-- «entregado» a otro estado sin tocar la fecha de entrega ni el chofer (un PATCH estado = 'asignado'),
-- o volverlo a «entregado» con la fecha ya puesta, frena la rendición cerrada por todo camino, como el
-- resto de los cambios de entrega (#1736).
--
-- Un único DO que arma sus propios datos (gente y boletas nuevas en la sucursal 1) y termina SIEMPRE
-- en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre la base de CI sin datos.
-- Sin la migración falla en C1, C2 y C4 (el pedido sale de la rendición cerrada, o entra); con ella,
-- ENSAYO OK. Usa el día argentino (`_tablero_hoy()`), nunca CURRENT_DATE.
--
-- Gente: A y B choferes de la 1; E encargado. «Server» es una consulta como postgres, sin sesión: lo
-- mismo que ve el trigger cuando el cambio lo hace una RPC DEFINER.
--
--   C0 · A entregó hoy p1 y p2 ($ 1.000 cada una). p3 de A sigue asignada, pero con fecha de entrega
--        puesta (como la deja el PATCH del issue). E cierra la de A con $ 0 contados (sin cobros):
--        confirmada, con $ 2.000 entregados en la foto.
--   C0b· Sin rendición cerrada nada cambia: E, por REST, vuelve a «asignado» la boleta entregada de B.
--   C1 · E, por REST, vuelve p1 a «asignado» sin tocar la fecha: se rechaza con el mensaje de REST
--        («ya fue controlada … reabrirla primero»). p1 sigue entregada y la rendición de A confirmada,
--        con lo vivo igual a la foto ($ 2.000). Antes pasaba y lo vivo quedaba en $ 1.000.
--   C2 · El server pasa p2 a «pendiente» sin tocar la fecha: se rechaza con el motivo de la confirmada
--        («la cerró un encargado»), con la rendición tomada.
--   C4 · Entrar: el server marca entregada p3 (que ya tenía la fecha): se rechaza igual. Y E por REST,
--        con el mensaje de REST. p3 sigue asignada.
--   C6 · El camino bueno: E reabre la de A con motivo y recién ahí vuelve p1 a «asignado».
--   AUD· REND-* de auditoria_integridad() como estaban antes del ensayo.
--
-- Mutantes (cada mitad del arreglo muerde): cada uno cambia una función dentro de un bloque que se deshace.
--   M1 · sin la salida a cualquier estado en el AFTER, el server saca p2 de la rendición (C2).
--   M2 · sin la entrada desde otro estado en el AFTER, el server entrega p3 en la rendición cerrada (C4).
--   M3 · sin la salida en pedidos_proteger_columnas, REST ya no da su mensaje temprano (C1).
--   M4 · sin la entrada en pedidos_proteger_columnas, lo mismo al entregar p3 por REST (C4).

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'SE ' || left(gen_random_uuid()::text, 8);
  v_a      uuid := gen_random_uuid();
  v_b      uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_cli    bigint;
  v_p1     bigint;
  v_p2     bigint;
  v_p3     bigint;
  v_p8     bigint;
  v_sql    text;
  v_txt    text;
  v_aud0   text;
  v_dia    text := to_char(public._tablero_hoy(), 'DD/MM/YYYY');
  v_rx_rest text;
  v_rx_srv  text;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  v_rx_rest := '^42501 La rendición del ' || v_dia || ' de ese transportista ya fue controlada: este cambio la '
               || 'reabriría\. Un encargado o administrador tiene que reabrirla primero desde Rendiciones\.$';
  v_rx_srv  := '^42501 La rendición del ' || v_dia || ' de ese transportista ya fue controlada \(la cerró un encargado\): ';

  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'se-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_a, 'transportista', 'A'), (v_b, 'transportista', 'B'), (v_e, 'encargado', 'E')) AS u(id, rol, que);

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag, v_tag, 'Calle SE 1', 1) RETURNING id INTO v_cli;

  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, v_a) RETURNING id INTO v_p1;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, v_a) RETURNING id INTO v_p2;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, v_a) RETURNING id INTO v_p3;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, v_b) RETURNING id INTO v_p8;
  -- Entregadas hoy, por el server (todavía no hay rendición cerrada). p3 queda asignada con fecha de
  -- entrega: lo que deja el PATCH del issue.
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id IN (v_p1, v_p2, v_p8);
  UPDATE pedidos SET fecha_entrega = now() WHERE id = v_p3;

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
  -- Como p_uid por REST (o como el server, con NULL): PASA <resultado> o el SQLSTATE y el mensaje.
  CREATE OR REPLACE FUNCTION pg_temp.r(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM pg_temp.como(p_uid, CASE WHEN p_uid IS NULL THEN NULL ELSE 1 END);
    BEGIN
      EXECUTE p_sql INTO v;
      v := 'PASA ' || COALESCE(v, '');
    EXCEPTION WHEN OTHERS THEN
      v := SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL, NULL);
    RETURN v;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.estado_pedido(p_ped bigint, p_estado text) RETURNS text LANGUAGE sql AS $f$
    SELECT format('UPDATE pedidos SET estado = %L WHERE id = %s RETURNING id::text', p_estado, p_ped);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.estado(p_t uuid) RETURNS text LANGUAGE sql AS $f$
    SELECT estado || '/' || COALESCE(total_entregado_confirmado::text, 'sin foto')
      FROM rendiciones_control WHERE transportista_id = p_t AND fecha = public._tablero_hoy() AND sucursal_id = 1;
  $f$;
  -- Lo que la rendición de hoy de p_t cuenta como entregado, vivo.
  CREATE OR REPLACE FUNCTION pg_temp.vivo(p_t uuid) RETURNS numeric LANGUAGE sql AS $f$
    SELECT COALESCE((SELECT e.tot_entregado FROM public._rendicion_entregas(1, public._tablero_hoy(), public._tablero_hoy()) e
                      WHERE e.t_id = p_t), 0);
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
  -- Un mutante: arma la mutación, corre p_sql como p_uid (NULL: el server) y dice si muerde: con el
  -- arreglo el resultado cumple p_ok_rx; si el mutante da lo mismo, no muerde. El bloque se deshace siempre.
  CREATE OR REPLACE FUNCTION pg_temp.mutante(p_f text, p_de text, p_a text, p_veces int, p_uid uuid, p_sql text,
                                             p_ok_rx text) RETURNS text
  LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    BEGIN
      PERFORM pg_temp.mutar(p_f, p_de, p_a, p_veces);
      v := pg_temp.r(p_uid, p_sql);
      RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v;
    EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v := SQLERRM;
              WHEN OTHERS THEN RETURN 'el mutante no se armó: ' || SQLERRM;
    END;
    RETURN CASE WHEN v ~ p_ok_rx THEN 'no muerde: ' || v ELSE 'muerde' END;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.aud() RETURNS text LANGUAGE sql AS $f$
    SELECT string_agg(format('%s=%s', e->>'id', e->>'violaciones'), ', ')
      FROM jsonb_array_elements(public.auditoria_integridad()->'checks') e
     WHERE e->>'id' LIKE 'REND-%' AND (e->>'violaciones')::bigint <> 0;
  $f$;
  v_aud0 := pg_temp.aud();

  -- ------------------------------------------------------------------- C0 ---
  v_txt := pg_temp.r(v_e, format('SELECT public.confirmar_rendicion(public._tablero_hoy(), %L::uuid, %L, %L::jsonb, ''ensayo SE'')::text',
                                 v_a, 'confirmada', jsonb_build_object('vistos', '[]'::jsonb, 'efectivo_contado', 0)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_a) IS DISTINCT FROM 'confirmada/2000.00' OR pg_temp.vivo(v_a) <> 2000 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA',
      MESSAGE = format('ENSAYO FALLÓ · C0 · la de A no quedó confirmada con $ 2.000 (%s; %s; vivo %s)',
                       v_txt, pg_temp.estado(v_a), pg_temp.vivo(v_a));
  END IF;

  -- ------------------------------------------------------------------ C0b ---
  v_txt := pg_temp.r(v_e, pg_temp.estado_pedido(v_p8, 'asignado'));
  IF v_txt NOT LIKE 'PASA%' OR (SELECT estado FROM pedidos WHERE id = v_p8) <> 'asignado' THEN
    v_fallas := v_fallas || ('C0b · sin rendición cerrada, volver a asignado la boleta de B no pasó: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- C1 ---
  v_sql := pg_temp.estado_pedido(v_p1, 'asignado');
  v_txt := pg_temp.r(v_e, v_sql);
  IF v_txt !~ v_rx_rest THEN
    v_fallas := v_fallas || ('C1 · por REST p1 salió de entregado con la rendición cerrada, o el mensaje no es el de REST: ' || v_txt);
  END IF;
  IF (SELECT estado FROM pedidos WHERE id = v_p1) <> 'entregado'
     OR pg_temp.estado(v_a) IS DISTINCT FROM 'confirmada/2000.00' OR pg_temp.vivo(v_a) <> 2000 THEN
    v_fallas := v_fallas || format('C1 · la rendición de A quedó distinta de lo vivo (p1 %s; %s; vivo %s)',
                                   (SELECT estado FROM pedidos WHERE id = v_p1), pg_temp.estado(v_a), pg_temp.vivo(v_a));
  END IF;
  v_txt := pg_temp.mutante('public.pedidos_proteger_columnas()',
                           E'            OR NEW.estado IS DISTINCT FROM ''entregado''\n', '', 1, v_e, v_sql, v_rx_rest);
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M3 · C1 ' || v_txt); END IF;

  -- ------------------------------------------------------------------- C2 ---
  v_sql := pg_temp.estado_pedido(v_p2, 'pendiente');
  v_txt := pg_temp.r(NULL, v_sql);
  IF v_txt !~ v_rx_srv THEN
    v_fallas := v_fallas || ('C2 · el server sacó p2 de entregado con la rendición cerrada, o el motivo no es el de la confirmada: ' || v_txt);
  END IF;
  IF (SELECT estado FROM pedidos WHERE id = v_p2) <> 'entregado'
     OR pg_temp.estado(v_a) IS DISTINCT FROM 'confirmada/2000.00' OR pg_temp.vivo(v_a) <> 2000 THEN
    v_fallas := v_fallas || format('C2 · la rendición de A cambió (p2 %s; %s; vivo %s)',
                                   (SELECT estado FROM pedidos WHERE id = v_p2), pg_temp.estado(v_a), pg_temp.vivo(v_a));
  END IF;
  v_txt := pg_temp.mutante('public.anular_control_por_cambio_fecha_entrega()',
                           E'       OR NEW.estado IS DISTINCT FROM ''entregado''\n', '', 1, NULL, v_sql, '^42501 ');
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M1 · C2 ' || v_txt); END IF;

  -- ------------------------------------------------------------------- C4 ---
  v_sql := pg_temp.estado_pedido(v_p3, 'entregado');
  v_txt := pg_temp.r(NULL, v_sql);
  IF v_txt !~ v_rx_srv THEN
    v_fallas := v_fallas || ('C4 · el server entregó p3 (con la fecha ya puesta) en la rendición cerrada: ' || v_txt);
  END IF;
  v_txt := pg_temp.mutante('public.anular_control_por_cambio_fecha_entrega()',
                           E'       OR OLD.estado IS DISTINCT FROM ''entregado''\n', '', 1, NULL, v_sql, '^42501 ');
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M2 · C4 ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, v_sql);
  IF v_txt !~ v_rx_rest THEN
    v_fallas := v_fallas || ('C4 · por REST p3 entró en la rendición cerrada, o el mensaje no es el de REST: ' || v_txt);
  END IF;
  v_txt := pg_temp.mutante('public.pedidos_proteger_columnas()',
                           E'            OR OLD.estado IS DISTINCT FROM ''entregado''\n', '', 1, v_e, v_sql, v_rx_rest);
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M4 · C4 ' || v_txt); END IF;
  IF (SELECT estado FROM pedidos WHERE id = v_p3) <> 'asignado'
     OR pg_temp.estado(v_a) IS DISTINCT FROM 'confirmada/2000.00' OR pg_temp.vivo(v_a) <> 2000 THEN
    v_fallas := v_fallas || format('C4 · la rendición de A cambió (p3 %s; %s; vivo %s)',
                                   (SELECT estado FROM pedidos WHERE id = v_p3), pg_temp.estado(v_a), pg_temp.vivo(v_a));
  END IF;

  -- ------------------------------------------------------------------- C6 ---
  v_txt := pg_temp.r(v_e, format('SELECT public.desmarcar_rendicion_controlada(public._tablero_hoy(), %L::uuid, ''volver p1 a asignado'')::text', v_a));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_a) IS NOT NULL THEN
    v_fallas := v_fallas || format('C6 · E no reabrió la de A (%s; %s)', v_txt, pg_temp.estado(v_a));
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.estado_pedido(v_p1, 'asignado'));
  IF v_txt NOT LIKE 'PASA%' OR (SELECT estado FROM pedidos WHERE id = v_p1) <> 'asignado' OR pg_temp.vivo(v_a) <> 1000 THEN
    v_fallas := v_fallas || format('C6 · con la rendición reabierta, p1 no volvió a asignado (%s; vivo %s)', v_txt, pg_temp.vivo(v_a));
  END IF;

  v_txt := pg_temp.aud();
  IF v_txt IS DISTINCT FROM v_aud0 THEN
    v_fallas := v_fallas || format('AUD · al final: %s (antes %s)', v_txt, v_aud0);
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · C0 C0b C1 C2 C4 C6 AUD M1 M2 M3 M4 (hoy %s)', v_hoy);
 EXCEPTION
   WHEN SQLSTATE 'ZZ0OK' OR SQLSTATE 'ZZ0FA' THEN RAISE;
   WHEN OTHERS THEN
     RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ (error inesperado): ' || SQLERRM;
 END;
END
$ensayo$;
