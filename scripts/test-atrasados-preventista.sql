-- Ensayo de los pedidos «atrasados» del cartel de /pedidos (auditoría 2026-12, punto 15-6).
--
-- El cartel contaba todo lo que no estaba entregado ni cancelado, también lo que sale mañana. Decisión
-- del dueño: un pedido para hoy recién es atrasado mañana, o en el momento en que el chofer lo marca «no
-- entregado». Cada pedido de `jornada_preventista_detalle(NULL)` dice en `atrasado` (true/false) si lo es.
--
-- La lista entera no se achica: «Mis entregas» usa la misma rama para mostrar los que siguen sin
-- resolver, con el total que da `jornadas_preventista`. El cartel cuenta sólo los `atrasado`.
--
-- Un único DO que arma sus propios datos y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ):
-- no deja rastro. Corre sobre la base de CI sin datos y usa el día argentino (`_tablero_hoy()`). Las
-- rutas y los «no entregado» van por sus RPC (aplicar_orden_ruta, marcar_no_entregado).
--
--   A1 · con entrega para mañana: no es atrasado.
--   A2 · con entrega para hoy (en espera o ya en camino): no es atrasado.
--   A3 · con entrega para ayer (en espera o todavía en camino): es atrasado.
--   A4 · sin fecha de entrega se usa la del pedido: el de ayer es atrasado; el de hoy está en la lista y no lo es.
--   N1 · para hoy y marcado «no entregado» («cerrado», que lo pasa a mañana): es atrasado en el acto.
--   N2 · igual con «cliente_rechaza», que no lo pasa a mañana, y con uno que ya era para dentro de 3 días.
--   N3 · el marcado que sale de nuevo, con otro chofer o en la misma ruta, sigue atrasado.
--   N4 · al entregarlo sale de la lista.
--   L1 · la lista trae los mismos pedidos que antes, y su cantidad es la de «Mis entregas» (regresión).
--   L2 · ni el entregado, ni el cancelado, ni el canje, ni el de otra persona (regresión). Un vale blanco
--        nace entregado (pedidos_vb_coherente): no puede estar atrasado.
--   D1 · la rama con día sigue trayendo lo que se resolvió ese día (regresión).
--   P1 · la función no la ejecuta `anon` (regresión).

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'P10A ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_pv     uuid := gen_random_uuid();
  v_pv2    uuid := gen_random_uuid();
  v_c1     uuid := gen_random_uuid();
  v_c2     uuid := gen_random_uuid();
  v_cli    bigint;
  v_id     bigint;
  v_txt    text;
  v_n      int;
  r        record;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p10a-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_ad, 'admin', 'AD'), (v_pv, 'preventista', 'PV'), (v_pv2, 'preventista', 'PV2'),
                 (v_c1, 'transportista', 'C1'), (v_c2, 'transportista', 'C2')) AS u(id, rol, que);
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag, v_tag, 'Calle P10 3', 1) RETURNING id INTO v_cli;

  -- ---------------------------------------------------------------- helpers -
  CREATE OR REPLACE FUNCTION pg_temp.como(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', p_uid::text, true);
    PERFORM set_config('request.headers', '{"x-sucursal-id":"1"}', true);
    SET LOCAL ROLE authenticated;
    EXECUTE p_sql INTO v;
    RESET ROLE;
    PERFORM set_config('request.jwt.claims', '', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.headers', '', true);
    RETURN v;
  END $f$;
  CREATE TEMP TABLE p10a_ped (que text PRIMARY KEY, id bigint, en_lista boolean, atrasado boolean) ON COMMIT DROP;
  -- Un pedido con nombre, y lo que se espera de él.
  CREATE OR REPLACE FUNCTION pg_temp.ped(p_que text, p_cli bigint, p_uid uuid, p_fecha date, p_prog date, p_estado text,
                                         p_ch uuid, p_atrasado boolean, p_tipo text DEFAULT 'ZZ', p_canal text DEFAULT 'app')
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v bigint;
  BEGIN
    INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                         sucursal_id, transportista_id, fecha_entrega_programada, fecha_entrega, tipo_factura, motivo_cancelacion)
    VALUES (p_cli, p_fecha, p_estado, CASE WHEN p_estado = 'cancelado' OR p_canal = 'cambio' THEN 0 ELSE 1000 END,
            CASE WHEN p_tipo = 'VB' THEN 1000 ELSE 0 END, CASE WHEN p_tipo = 'VB' THEN 'pagado' ELSE 'pendiente' END,
            p_canal, p_uid, p_uid, 1, p_ch, p_prog, CASE WHEN p_estado = 'entregado' THEN now() END, p_tipo,
            CASE WHEN p_estado = 'cancelado' THEN 'no lo quiso' END)
    RETURNING id INTO v;
    INSERT INTO p10a_ped VALUES (p_que, v, p_atrasado IS NOT NULL, p_atrasado);
    RETURN v;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.ruta(p_chofer uuid, p_que text[]) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.aplicar_orden_ruta(%L::uuid, %L::jsonb, NULL, NULL, NULL, %L::date)::text', p_chofer,
                  (SELECT jsonb_agg(jsonb_build_object('pedido_id', p.id, 'orden_entrega', x.n) ORDER BY x.n)
                     FROM unnest(p_que) WITH ORDINALITY AS x(que, n) JOIN p10a_ped p ON p.que = x.que),
                  public._tablero_hoy());
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.ne(p_que text, p_motivo text) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.marcar_no_entregado(%s, %L, NULL)::text', (SELECT id FROM p10a_ped WHERE que = p_que), p_motivo);
  $f$;
  -- Lo que dice la lista de un pedido: 'true', 'false', 'sin el dato' o 'no está'.
  CREATE OR REPLACE FUNCTION pg_temp.dice(p_uid uuid, p_que text) RETURNS text LANGUAGE sql AS $f$
    SELECT COALESCE((SELECT COALESCE(e->>'atrasado', 'sin el dato')
                       FROM jsonb_array_elements(pg_temp.como(p_uid, 'SELECT public.jornada_preventista_detalle(NULL)::text')::jsonb) e
                      WHERE (e->>'pedido_id')::bigint = (SELECT id FROM p10a_ped WHERE que = p_que)), 'no está');
  $f$;

  -- ------------------------------------------------------------- los pedidos -
  PERFORM pg_temp.ped('A1 para mañana',                       v_cli, v_pv, v_hoy,     v_hoy + 1, 'pendiente', NULL, false);
  PERFORM pg_temp.ped('A2 para hoy, en espera',               v_cli, v_pv, v_hoy - 1, v_hoy,     'pendiente', NULL, false);
  PERFORM pg_temp.ped('A2 para hoy, en camino',               v_cli, v_pv, v_hoy - 1, v_hoy,     'pendiente', NULL, false);
  PERFORM pg_temp.ped('A3 para ayer, en espera',              v_cli, v_pv, v_hoy - 2, v_hoy - 1, 'pendiente', NULL, true);
  PERFORM pg_temp.ped('A3 para ayer, en camino',              v_cli, v_pv, v_hoy - 2, v_hoy - 1, 'asignado',  v_c1, true);
  PERFORM pg_temp.ped('A4 sin fecha de entrega, de ayer',     v_cli, v_pv, v_hoy - 1, NULL,      'pendiente', NULL, true);
  PERFORM pg_temp.ped('A4 sin fecha de entrega, de hoy',      v_cli, v_pv, v_hoy,     NULL,      'pendiente', NULL, false);
  PERFORM pg_temp.ped('N1 para hoy, marcado «cerrado»',       v_cli, v_pv, v_hoy - 1, v_hoy,     'pendiente', NULL, true);
  PERFORM pg_temp.ped('N2 para hoy, marcado «cliente_rechaza»', v_cli, v_pv, v_hoy - 1, v_hoy,   'pendiente', NULL, true);
  PERFORM pg_temp.ped('N2 para dentro de 3 días, marcado hoy', v_cli, v_pv, v_hoy - 1, v_hoy + 3, 'pendiente', NULL, true);
  PERFORM pg_temp.ped('N3 marcado, sale con otro chofer',     v_cli, v_pv, v_hoy - 1, v_hoy,     'pendiente', NULL, true);
  PERFORM pg_temp.ped('N3 rechazado, sale en la misma ruta',  v_cli, v_pv, v_hoy - 1, v_hoy,     'pendiente', NULL, true);
  -- Los que no van en la lista (se espera NULL: que no estén).
  PERFORM pg_temp.ped('L2 entregado hoy',                     v_cli, v_pv, v_hoy - 2, v_hoy - 1, 'entregado', v_c1, NULL);
  PERFORM pg_temp.ped('L2 cancelado',                         v_cli, v_pv, v_hoy - 2, v_hoy - 1, 'cancelado', NULL, NULL);
  PERFORM pg_temp.ped('L2 canje de ayer',                     v_cli, v_pv, v_hoy - 2, v_hoy - 1, 'pendiente', NULL, NULL, 'ZZ', 'cambio');
  PERFORM pg_temp.ped('L2 de otra persona',                   v_cli, v_pv2, v_hoy - 2, v_hoy - 1, 'pendiente', NULL, NULL);

  -- La ruta de hoy de C1, sus «no entregado», y las dos segundas salidas.
  PERFORM pg_temp.como(v_ad, pg_temp.ruta(v_c1, ARRAY['A2 para hoy, en camino', 'N1 para hoy, marcado «cerrado»',
    'N2 para hoy, marcado «cliente_rechaza»', 'N2 para dentro de 3 días, marcado hoy', 'N3 marcado, sale con otro chofer',
    'N3 rechazado, sale en la misma ruta']));
  PERFORM pg_temp.como(v_c1, pg_temp.ne('N1 para hoy, marcado «cerrado»', 'cerrado'));
  PERFORM pg_temp.como(v_c1, pg_temp.ne('N2 para hoy, marcado «cliente_rechaza»', 'cliente_rechaza'));
  PERFORM pg_temp.como(v_c1, pg_temp.ne('N2 para dentro de 3 días, marcado hoy', 'sin_dinero'));
  PERFORM pg_temp.como(v_c1, pg_temp.ne('N3 marcado, sale con otro chofer', 'ausente'));
  PERFORM pg_temp.como(v_c1, pg_temp.ne('N3 rechazado, sale en la misma ruta', 'cliente_rechaza'));
  PERFORM pg_temp.como(v_ad, pg_temp.ruta(v_c2, ARRAY['N3 marcado, sale con otro chofer']));
  PERFORM pg_temp.como(v_ad, pg_temp.ruta(v_c1, ARRAY['A2 para hoy, en camino', 'N3 rechazado, sale en la misma ruta']));
  -- El armado de la prueba: los que tienen que estar en camino, lo están.
  SELECT string_agg(p.que || ' = ' || pe.estado, ', ') INTO v_txt
    FROM p10a_ped p JOIN pedidos pe ON pe.id = p.id
   WHERE p.que IN ('A2 para hoy, en camino', 'N3 marcado, sale con otro chofer', 'N3 rechazado, sale en la misma ruta')
     AND pe.estado <> 'asignado';
  IF v_txt IS NOT NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ: no se pudo armar la segunda salida (%)', v_txt;
  END IF;

  -- ------------------------------------------------- A, N y L2: uno por uno --
  FOR r IN SELECT * FROM p10a_ped ORDER BY id LOOP
    v_txt := pg_temp.dice(v_pv, r.que);
    IF v_txt IS DISTINCT FROM (CASE WHEN r.en_lista THEN r.atrasado::text ELSE 'no está' END) THEN
      v_fallas := v_fallas || format('%s · atrasado: «%s»; se esperaba «%s»', r.que, v_txt,
                                     CASE WHEN r.en_lista THEN r.atrasado::text ELSE 'no está' END);
    END IF;
  END LOOP;

  -- -------------------------------------------------------------------- L1 --
  v_n := jsonb_array_length(pg_temp.como(v_pv, 'SELECT public.jornada_preventista_detalle(NULL)::text')::jsonb);
  v_txt := pg_temp.como(v_pv, format('SELECT public.jornadas_preventista(%L::date, %L::date)->''pendientes''->>''total''', v_hoy - 13, v_hoy));
  IF v_n <> 12 OR v_txt IS DISTINCT FROM '12' THEN
    v_fallas := v_fallas || format('L1 · (regresión) la lista trae %s y «Mis entregas» dice %s; se esperaban los 12 sin resolver en las dos', v_n, v_txt);
  END IF;

  -- -------------------------------------------------------------------- N4 --
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now()
   WHERE id = (SELECT id FROM p10a_ped WHERE que = 'N3 marcado, sale con otro chofer');
  v_txt := pg_temp.dice(v_pv, 'N3 marcado, sale con otro chofer');
  IF v_txt <> 'no está' THEN
    v_fallas := v_fallas || format('N4 · (regresión) el marcado que después se entregó sigue en la lista (%s)', v_txt);
  END IF;

  -- -------------------------------------------------------------------- D1 --
  SELECT string_agg(p.que || ' = ' || (e->>'desenlace'), ', ' ORDER BY p.que) INTO v_txt
    FROM jsonb_array_elements(pg_temp.como(v_pv, format('SELECT public.jornada_preventista_detalle(%L::date)::text', v_hoy))::jsonb) e
    JOIN p10a_ped p ON p.id = (e->>'pedido_id')::bigint
   WHERE e->>'desenlace' = 'entregado';
  IF v_txt IS DISTINCT FROM 'L2 entregado hoy = entregado, N3 marcado, sale con otro chofer = entregado' THEN
    v_fallas := v_fallas || format('D1 · (regresión) el detalle de hoy trae como entregados: %s', COALESCE(v_txt, 'ninguno'));
  END IF;

  -- -------------------------------------------------------------------- P1 --
  IF has_function_privilege('anon', 'public.jornada_preventista_detalle(date, uuid)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.jornada_preventista_detalle(date, uuid)', 'EXECUTE') THEN
    v_fallas := v_fallas || 'P1 · (regresión) jornada_preventista_detalle la ejecuta authenticated y no anon';
  END IF;

  IF array_length(v_fallas, 1) IS NULL THEN
    RAISE EXCEPTION 'ENSAYO OK · atrasado es el que ya venció o el que el chofer marcó «no entregado»';
  END IF;
  RAISE EXCEPTION E'ENSAYO FALLÓ (%):\n - %', array_length(v_fallas, 1), array_to_string(v_fallas, E'\n - ');
 END;
END $ensayo$;
