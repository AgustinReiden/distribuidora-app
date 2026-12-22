-- Ensayo de aceptación de «Transferencias a verificar», punto 04-3: la lista devuelve lo mismo que devolvía y su trabajo
-- no depende de cuántos pagos haya en la base.
--
-- Un único DO que arma sus propios datos en la sucursal 1 y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ):
-- no deja rastro. Cada caso imprime su línea: «pasa» o «NO PASA». Usa el día argentino (`_tablero_hoy()`).
--
-- LO MISMO QUE HOY. `ref_*` es la copia de las funciones de las migraciones 566 y 571 (con el OR; el redondeo pide los cobros una vez y
-- no una por pago, que sólo cambia lo que tarda). Lo que diga la función vigente se compara contra esa copia, transferencia por transferencia y clave por clave. La lista puede sumar claves
-- nuevas (quién deshizo un «Entró»); las que ya tenía dicen lo mismo.
--   L1 · Datos armados con la app: un FIFO de la ficha con crédito partido, una boleta nueva que absorbe el saldo a favor y un cobro del
--        reparto con redondeo.
--   L2 · 40 transferencias al azar (con semilla fija): varias raíces, pedazos en las dos formas, pedazos que además están vinculados,
--        cobros compartidos con un efectivo redondeado, un cobro que pasó a otro cliente, pagos borrados.
--   L3 · La lista entera, para el admin con las ya marcadas y para el encargado con las pendientes.
--   L4 · La comparación muerde: una versión sin los pedazos, una que los cuenta dos veces y una que no mira la forma dan otra cosa.
--
-- EL TRABAJO (C8 de #1603: bloques y llamadas, no segundos; con ANALYZE después de insertar).
--   T1 · Cada pendiente de más cuesta a lo sumo c_bloques bloques, de pagos y sus vínculos, con 9.000 pagos en la base (hoy, más de 400).
--   T2 · Con el doble de pagos en la base (y en la historia del mismo cliente), para cada pendiente se leen los mismos.
--        Cuenta pagos leídos y no bloques: el lugar vacío que dejó otra corrida no los cambia.
--   T3 · Cada pendiente de más llama a lo sumo c_llamadas veces a las funciones que leen esos pagos.

DO $ensayo$
DECLARE
  -- Lo que puede costar cada pendiente de más.
  c_bloques  constant numeric := 150;
  c_llamadas constant numeric := 6;
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'TL ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_t      uuid := gen_random_uuid();
  v_c      bigint[] := '{}';
  v_ped    bigint[] := '{}';
  v_prod   bigint;
  v_id     bigint;
  v_b1     bigint;
  v_b2     bigint;
  v_base   bigint;
  v_tv     bigint;
  v_raiz   bigint;
  v_cobro  bigint;
  v_cli    bigint;
  v_i      int;
  v_j      int;
  v_k      int;
  v_txt    text;
  v_n      bigint;
  v_m      bigint;
  v_est    text;
  v_x      numeric;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  SET LOCAL track_functions = 'all';
  PERFORM setseed(0.42);
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'tl-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1), jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_ad, 'admin', 'AD'), (v_e, 'encargado', 'E'), (v_t, 'transportista', 'T')) AS u(id, rol, que);
  INSERT INTO politicas_comerciales (sucursal_id, margen_redondeo_cobro) VALUES (1, 70)
  ON CONFLICT (sucursal_id) DO UPDATE SET margen_redondeo_cobro = 70;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' prod', 100, 100000, 1, 1) RETURNING id INTO v_prod;
  FOR v_i IN 1 .. 8 LOOP
    INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
    VALUES (v_tag || ' C' || v_i, v_tag || ' C' || v_i, 'Calle TL ' || v_i, 1) RETURNING id INTO v_id;
    v_c := v_c || v_id;
  END LOOP;

  -- ---------------------------------------------------------------- helpers -
  CREATE OR REPLACE FUNCTION pg_temp.como(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims', CASE WHEN p_uid IS NULL THEN ''
                         ELSE json_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
    PERFORM set_config('request.headers', CASE WHEN p_uid IS NULL THEN '' ELSE json_build_object('x-sucursal-id', '1')::text END, true);
    IF p_uid IS NULL THEN EXECUTE 'RESET ROLE'; ELSE EXECUTE 'SET LOCAL ROLE authenticated'; END IF;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.r(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM pg_temp.como(p_uid);
    BEGIN
      EXECUTE p_sql INTO v;
      v := 'PASA ' || COALESCE(v, '');
    EXCEPTION WHEN OTHERS THEN v := SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL);
    RETURN v;
  END $f$;
  -- Imprime el caso y, si no pasa, lo devuelve para sumarlo a las fallas.
  CREATE OR REPLACE FUNCTION pg_temp.caso(p_frase text, p_ok boolean, p_detalle text DEFAULT NULL) RETURNS text[] LANGUAGE plpgsql AS $f$
  BEGIN
    IF COALESCE(p_ok, false) THEN
      RAISE NOTICE '  pasa    · %', p_frase;
      RETURN '{}'::text[];
    END IF;
    RAISE NOTICE '  NO PASA · % ← %', p_frase, left(COALESCE(p_detalle, 'sin detalle'), 400);
    RETURN ARRAY[p_frase || ' ← ' || left(COALESCE(p_detalle, 'sin detalle'), 400)];
  END $f$;

  -- ------------------------------ la copia de las funciones de la 566 y la 571 -
  CREATE OR REPLACE FUNCTION pg_temp.ref_vivos(p_transferencia_id bigint)
  RETURNS TABLE(pago_id bigint, pedido_id bigint, monto numeric) LANGUAGE sql STABLE AS $f$
    SELECT p.id::bigint, p.pedido_id::bigint, p.monto
      FROM public.pagos p
     WHERE p.forma_pago = 'transferencia'
       AND (p.id IN (SELECT tp.pago_id FROM public.transferencia_pagos tp WHERE tp.transferencia_id = p_transferencia_id)
            OR p.pago_origen_id IN (SELECT tp.pago_id FROM public.transferencia_pagos tp WHERE tp.transferencia_id = p_transferencia_id));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.ref_cobros(p_transferencia_id bigint) RETURNS bigint[] LANGUAGE sql STABLE AS $f$
    SELECT COALESCE(array_agg(DISTINCT p.cobro_id ORDER BY p.cobro_id), '{}')
      FROM public.pagos p
     WHERE p.cobro_id IS NOT NULL
       AND (p.id IN (SELECT tp.pago_id FROM public.transferencia_pagos tp WHERE tp.transferencia_id = p_transferencia_id)
            OR p.id IN (SELECT v.pago_id FROM pg_temp.ref_vivos(p_transferencia_id) v));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.ref_redondeo(p_transferencia_id bigint) RETURNS numeric LANGUAGE sql STABLE AS $f$
    SELECT COALESCE(sum(p.redondeo), 0)
      FROM public.transferencias_verificacion t
      JOIN public.pagos p ON p.cliente_id = t.cliente_id AND p.sucursal_id = t.sucursal_id
     WHERE t.id = p_transferencia_id
       AND p.cobro_id IN (SELECT unnest(pg_temp.ref_cobros(p_transferencia_id)))
       AND p.redondeo <> 0;
  $f$;
  -- La lista de la 571, para p_uid (acá auth.uid() y los permisos no se leen de la sesión).
  CREATE OR REPLACE FUNCTION pg_temp.ref_lista(p_uid uuid, p_todas boolean) RETURNS jsonb LANGUAGE plpgsql STABLE AS $f$
  DECLARE
    v_sucursal_id bigint := 1;
    v_hoy         date := public._tablero_hoy();
    v_dias        integer;
    v_admins      uuid[];
  BEGIN
    v_admins := ARRAY(SELECT pe.id FROM public.perfiles pe WHERE pe.rol = 'admin');
    SELECT pc.dias_aviso_transferencia INTO v_dias FROM public.politicas_comerciales pc WHERE pc.sucursal_id = v_sucursal_id;
    v_dias := COALESCE(v_dias, 3);
    RETURN (
      WITH base AS (
        SELECT t.*, (v_hoy - t.fecha) AS dias,
               COALESCE((SELECT sum(v.monto) FROM pg_temp.ref_vivos(t.id) v), 0) AS vivo
          FROM public.transferencias_verificacion t
         WHERE t.sucursal_id = v_sucursal_id
           AND (t.estado = 'a_verificar' OR (t.estado = 'no_entro' AND t.decision IS NULL)
                OR (p_todas AND t.fecha >= v_hoy - 60))
      ),
      filas AS (
        SELECT b.*, ((b.estado = 'a_verificar' AND b.vivo > 0) OR (b.estado = 'no_entro' AND b.decision IS NULL)) AS pendiente
          FROM base b
      )
      SELECT jsonb_build_object(
        'hoy', v_hoy,
        'dias_aviso', v_dias,
        'vencidas', (SELECT count(*) FROM filas f WHERE f.pendiente AND f.dias >= v_dias),
        'items', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'id', f.id, 'fecha', f.fecha, 'dias', f.dias,
                   'vencida', f.pendiente AND f.dias >= v_dias,
                   'monto', f.monto, 'monto_vivo', f.vivo,
                   'redondeo_cobro', CASE WHEN f.estado = 'a_verificar' OR (f.estado = 'no_entro' AND f.decision IS NULL)
                                          THEN pg_temp.ref_redondeo(f.id) ELSE 0 END,
                   'redondeo_anulado', COALESCE((SELECT sum((r->>'redondeo')::numeric)
                                                   FROM jsonb_array_elements(f.redondeos_anulados) r), 0),
                   'pedidos', COALESCE((SELECT jsonb_agg(DISTINCT v.pedido_id) FROM pg_temp.ref_vivos(f.id) v
                                         WHERE v.pedido_id IS NOT NULL), '[]'::jsonb),
                   'referencia', f.referencia, 'estado', f.estado, 'decision', f.decision,
                   'decision_revertida', f.decision_revertida, 'cargo_sin_ajustar', f.cargo_sin_ajustar,
                   'observacion', f.observacion, 'cliente_id', f.cliente_id,
                   'cliente_nombre', (SELECT COALESCE(NULLIF(c.nombre_fantasia, ''), c.razon_social) FROM public.clientes c WHERE c.id = f.cliente_id),
                   'cobrado_por', COALESCE(f.cobrado_por, f.registrado_por),
                   'cobrado_por_nombre', (SELECT pe.nombre FROM public.perfiles pe WHERE pe.id = COALESCE(f.cobrado_por, f.registrado_por)),
                   'cobrado_por_admin', COALESCE(COALESCE(f.cobrado_por, f.registrado_por) = ANY (v_admins), false),
                   'cobrado_por_mi', COALESCE(f.cobrado_por, f.registrado_por) IS NOT DISTINCT FROM p_uid,
                   'marcada_por_nombre', (SELECT pe.nombre FROM public.perfiles pe
                                           WHERE pe.id = COALESCE(f.revertida_por, f.decidida_por, f.no_entro_por, f.verificada_por)),
                   'marcada_at', COALESCE(f.revertida_at, f.decidida_at, f.no_entro_at, f.verificada_at))
                 ORDER BY f.pendiente DESC, f.fecha, f.id)
            FROM filas f
           WHERE f.pendiente OR p_todas), '[]'::jsonb)));
  END $f$;

  -- Qué transferencias dan otra cosa que la copia (plata viva, cobros o redondeo), y cuántas se compararon.
  CREATE OR REPLACE FUNCTION pg_temp.distintas() RETURNS TABLE(comparadas bigint, distintas bigint, primera text) LANGUAGE sql VOLATILE AS $f$
    WITH x AS (
      SELECT t.id,
             (SELECT jsonb_agg(to_jsonb(v) ORDER BY v.pago_id, v.monto) FROM public._transferencia_pagos_vivos(t.id) v) AS hoy,
             (SELECT jsonb_agg(to_jsonb(v) ORDER BY v.pago_id, v.monto) FROM pg_temp.ref_vivos(t.id) v) AS antes,
             public._transferencia_cobros(t.id) AS c_hoy, pg_temp.ref_cobros(t.id) AS c_antes,
             public._transferencia_redondeo_cobro(t.id) AS r_hoy, pg_temp.ref_redondeo(t.id) AS r_antes
        FROM public.transferencias_verificacion t WHERE t.sucursal_id = 1
    ), d AS (
      SELECT x.*, (hoy IS DISTINCT FROM antes OR c_hoy IS DISTINCT FROM c_antes OR r_hoy IS DISTINCT FROM r_antes) AS otra FROM x
    )
    SELECT count(*), count(*) FILTER (WHERE otra),
           (SELECT format('#%s: %s en vez de %s; cobros %s / %s; redondeo %s / %s', id, hoy, antes, c_hoy, c_antes, r_hoy, r_antes)
              FROM d WHERE otra ORDER BY id LIMIT 1)
      FROM d;
  $f$;
  -- La lista vigente contra la copia, con las claves que la copia tiene: 'igual (<n> filas)' o qué cambió.
  CREATE OR REPLACE FUNCTION pg_temp.lista_igual(p_uid uuid, p_todas boolean) RETURNS text LANGUAGE plpgsql VOLATILE AS $f$
  DECLARE
    v_txt text := pg_temp.r(p_uid, format('SELECT public.transferencias_a_verificar(%L)::text', p_todas));
    v_h   jsonb;
    v_a   jsonb := pg_temp.ref_lista(p_uid, p_todas);
    v_dif text;
  BEGIN
    IF v_txt NOT LIKE 'PASA %' THEN RETURN v_txt; END IF;
    v_h := substr(v_txt, 6)::jsonb;
    IF (v_h - 'items') IS DISTINCT FROM ((v_h - 'items') || (v_a - 'items')) THEN
      RETURN format('cabecera %s en vez de %s', v_h - 'items', v_a - 'items');
    END IF;
    IF jsonb_array_length(v_h->'items') <> jsonb_array_length(v_a->'items') THEN
      RETURN format('%s filas en vez de %s', jsonb_array_length(v_h->'items'), jsonb_array_length(v_a->'items'));
    END IF;
    SELECT format('fila %s, %s: %s en vez de %s', a.n, k.key, h.fila->k.key, k.value) INTO v_dif
      FROM jsonb_array_elements(v_a->'items') WITH ORDINALITY a(fila, n)
      JOIN jsonb_array_elements(v_h->'items') WITH ORDINALITY h(fila, n) USING (n)
      CROSS JOIN LATERAL jsonb_each(a.fila) k
     WHERE h.fila->k.key IS DISTINCT FROM k.value
     ORDER BY a.n LIMIT 1;
    RETURN COALESCE(v_dif, format('igual (%s filas)', jsonb_array_length(v_a->'items')));
  END $f$;

  -- ------------------------------------------------------------------- L1 ---
  -- La base puede traer transferencias de otro ensayo que confirma: se compara lo que haya.
  -- C1 debe dos boletas de $ 1.000 y paga $ 2.500 por transferencia: dos cobros y $ 500 sueltos. Después compra $ 300: un pedazo.
  FOR v_i IN 1 .. 2 LOOP
    INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id, fecha_entrega)
    VALUES (v_c[1], v_hoy, 'entregado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_t, now()) RETURNING id INTO v_b1;
  END LOOP;
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pago_cliente_fifo(p_cliente_id => %s, p_monto => 2500, '
             || 'p_forma_pago => ''transferencia'', p_fecha => public._tablero_hoy(), p_referencia => ''op TL1'')::text', v_c[1]));
  PERFORM set_config('app.omitir_minimo_pedido', '1', true);
  v_txt := v_txt || ' · ' || pg_temp.r(v_ad, format('SELECT public.crear_pedido_completo(%s, 300, %L, %L::jsonb, ''ensayo TL'')::text', v_c[1], v_ad,
             jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 3, 'precio_unitario', 100))));
  PERFORM set_config('app.omitir_minimo_pedido', '', true);
  -- C2 debe $ 3.571; en el reparto paga $ 2.000 por transferencia y $ 1.550 en efectivo: se redondean $ 21.
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id, fecha_entrega)
  VALUES (v_c[2], v_hoy, 'entregado', 3571, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_t, now()) RETURNING id INTO v_b2;
  v_txt := v_txt || ' · ' || pg_temp.r(v_ad, format('SELECT public.cobrar_en_reparto(%s, ARRAY[%s]::bigint[], %L::jsonb, public._tablero_hoy(), NULL, NULL, gen_random_uuid())::text',
             v_c[2], v_b2, '[{"monto": 2000, "forma_pago": "transferencia"}, {"monto": 1550, "forma_pago": "efectivo"}]'));
  SELECT count(*) INTO v_n FROM pagos WHERE cliente_id = v_c[1] AND pago_origen_id IS NOT NULL AND forma_pago = 'transferencia';
  SELECT count(*) INTO v_m FROM pagos WHERE cliente_id = v_c[2] AND redondeo = -21 AND cobro_id IS NOT NULL;
  IF v_n = 0 OR v_m = 0 THEN
    RAISE EXCEPTION 'L1 no se armó: % pedazos, % redondeos (%)', v_n, v_m, v_txt;
  END IF;
  SELECT d.comparadas, d.distintas, d.primera INTO v_n, v_m, v_txt FROM pg_temp.distintas() d;
  v_fallas := v_fallas || pg_temp.caso('L1 · con un crédito partido, un saldo aplicado y un cobro del reparto, cada transferencia tiene los mismos pagos que hoy',
                                       v_n >= 2 AND v_m = 0, format('%s comparadas, %s distintas: %s', v_n, v_m, v_txt));

  -- ------------------------------------------------------------------- L2 ---
  ALTER TABLE pagos DISABLE TRIGGER USER;
  ALTER TABLE pedidos DISABLE TRIGGER USER;
  FOR v_i IN 1 .. 24 LOOP
    INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id)
    VALUES (v_c[1 + v_i % 6], v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1) RETURNING id INTO v_id;
    v_ped := v_ped || v_id;
  END LOOP;
  v_cobro := COALESCE((SELECT max(cobro_id) FROM pagos), 0) + 1000;
  FOR v_i IN 1 .. 40 LOOP
    v_cli := v_c[1 + v_i % 6];
    v_est := CASE WHEN v_i % 10 = 0 THEN 'entro' WHEN v_i % 10 = 5 THEN 'no_entro' ELSE 'a_verificar' END;
    INSERT INTO transferencias_verificacion (sucursal_id, cliente_id, cobrado_por, registrado_por, fecha, referencia, monto, txid, estado,
                                             verificada_por, verificada_at, no_entro_por, no_entro_at)
    VALUES (1, v_cli, CASE v_i % 4 WHEN 0 THEN v_ad WHEN 1 THEN v_e WHEN 2 THEN NULL ELSE v_t END, v_e, v_hoy - (v_i % 70), CASE WHEN v_i % 3 = 0 THEN 'ref ' || v_i END,
            1000, -v_i, v_est, CASE WHEN v_est = 'entro' THEN v_ad END, CASE WHEN v_est = 'entro' THEN now() END,
            CASE WHEN v_est = 'no_entro' THEN v_e END, CASE WHEN v_est = 'no_entro' THEN now() END)
    RETURNING id INTO v_tv;
    FOR v_j IN 1 .. 1 + floor(random() * 3)::int LOOP
      v_cobro := v_cobro + 1;
      INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, cobro_id)
      VALUES (v_cli, CASE WHEN random() < 0.7 THEN v_ped[1 + (v_i + 6 * v_j) % 24] END, 100 + floor(random() * 900), 
              CASE WHEN random() < 0.85 THEN 'transferencia' ELSE 'efectivo' END, v_hoy, v_e, 1, CASE WHEN random() < 0.5 THEN v_cobro END)
      RETURNING id INTO v_raiz;
      INSERT INTO transferencia_pagos (pago_id, transferencia_id) VALUES (v_raiz, v_tv);
      -- El efectivo redondeado del mismo cobro; cada tanto, de un cobro que pasó a otro cliente.
      IF random() < 0.5 THEN
        INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, cobro_id, redondeo)
        VALUES (CASE WHEN random() < 0.2 THEN v_c[7] ELSE v_cli END, v_ped[1 + v_i % 24], 500, 'efectivo', v_hoy, v_e, 1, v_cobro,
                CASE WHEN random() < 0.5 THEN -21 ELSE 9 END);
      END IF;
      FOR v_k IN 1 .. floor(random() * 4)::int LOOP
        INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, cobro_id, pago_origen_id, pago_padre_id, de_saldo_a_favor)
        VALUES (v_cli, CASE WHEN random() < 0.8 THEN v_ped[1 + (v_i + v_k) % 24] END, 50 + v_k,
                CASE WHEN random() < 0.8 THEN 'transferencia' ELSE 'efectivo' END, v_hoy, v_e, 1, CASE WHEN random() < 0.3 THEN v_cobro END, v_raiz, v_raiz, true)
        RETURNING id INTO v_id;
        -- Un pedazo que además está vinculado (una reposición): cuenta una sola vez.
        IF random() < 0.3 THEN INSERT INTO transferencia_pagos (pago_id, transferencia_id) VALUES (v_id, v_tv); END IF;
      END LOOP;
      -- La raíz que se borró: sus pedazos la siguen nombrando.
      IF random() < 0.15 THEN DELETE FROM pagos WHERE id = v_raiz; END IF;
    END LOOP;
  END LOOP;
  ALTER TABLE pagos ENABLE TRIGGER USER;
  ALTER TABLE pedidos ENABLE TRIGGER USER;
  SELECT d.comparadas, d.distintas, d.primera INTO v_n, v_m, v_txt FROM pg_temp.distintas() d;
  v_fallas := v_fallas || pg_temp.caso('L2 · con 40 transferencias mezcladas al azar, cada una tiene los mismos pagos, cobros y redondeo que hoy',
                                       v_n >= 42 AND v_m = 0, format('%s comparadas, %s distintas: %s', v_n, v_m, v_txt));

  -- ------------------------------------------------------------------- L3 ---
  v_txt := format('admin con todas %s; encargado %s', pg_temp.lista_igual(v_ad, true), pg_temp.lista_igual(v_e, false));
  v_fallas := v_fallas || pg_temp.caso('L3 · la lista dice las mismas filas, en el mismo orden y con los mismos datos que hoy, para el admin y para el encargado',
                                       v_txt ~ '^admin con todas igual \(\d+ filas\); encargado igual \(\d+ filas\)$', v_txt);

  -- ------------------------------------------------------------------- L4 ---
  -- Tres versiones mal hechas de la función: la comparación las tiene que ver.
  v_txt := '';
  FOR v_i IN 1 .. 3 LOOP
    BEGIN
      EXECUTE 'CREATE OR REPLACE FUNCTION public._transferencia_pagos_vivos(p_transferencia_id bigint) RETURNS TABLE(pago_id bigint, pedido_id bigint, monto numeric) '
        || 'LANGUAGE sql STABLE SET search_path TO ''public'', ''pg_temp'' AS $m$ '
        || 'SELECT p.id::bigint, p.pedido_id::bigint, p.monto FROM transferencia_pagos tp JOIN pagos p ON p.id = tp.pago_id WHERE tp.transferencia_id = p_transferencia_id'
        || CASE WHEN v_i = 3 THEN '' ELSE ' AND p.forma_pago = ''transferencia''' END
        || CASE WHEN v_i = 1 THEN '' ELSE CASE WHEN v_i = 2 THEN ' UNION ALL ' ELSE ' UNION ' END
             || 'SELECT p.id::bigint, p.pedido_id::bigint, p.monto FROM transferencia_pagos tp JOIN pagos p ON p.pago_origen_id = tp.pago_id WHERE tp.transferencia_id = p_transferencia_id'
             || CASE WHEN v_i = 3 THEN '' ELSE ' AND p.forma_pago = ''transferencia''' END END
        || ' $m$';
      SELECT count(*) INTO v_m FROM transferencias_verificacion t
       WHERE (SELECT jsonb_agg(to_jsonb(v) ORDER BY v.pago_id, v.monto) FROM public._transferencia_pagos_vivos(t.id) v)
             IS DISTINCT FROM (SELECT jsonb_agg(to_jsonb(v) ORDER BY v.pago_id, v.monto) FROM pg_temp.ref_vivos(t.id) v);
      RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_m::text;
    EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := v_txt || SQLERRM || ' ';
    END;
  END LOOP;
  v_fallas := v_fallas || pg_temp.caso('L4 · si la función nueva se olvidara de los pedazos, los contara dos veces o no mirara la forma de pago, esta comparación lo ve',
                                       v_txt ~ '^[1-9]\d* [1-9]\d* [1-9]\d* $', 'distintas con cada versión mal hecha: ' || v_txt);

  -- -------------------------------------------------------------------- T ---
  -- Sólo las transferencias de esta parte (una con un cobro de $ 700 y un pedazo de $ 300), repartidas entre 60 clientes.
  DELETE FROM transferencias_verificacion;
  CREATE TEMP TABLE tl_cli ON COMMIT DROP AS SELECT 0 AS n, 0::bigint AS id WHERE false;
  WITH i AS (INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
             SELECT v_tag || ' H' || g, v_tag || ' H' || g, 'Calle TLH ' || g, 1 FROM generate_series(1, 60) g RETURNING id)
  INSERT INTO tl_cli SELECT row_number() OVER (ORDER BY i.id) - 1, i.id FROM i;
  -- p_pagos cobros viejos: a cada cliente, su parte.
  CREATE OR REPLACE FUNCTION pg_temp.llenar(p_pagos int, p_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    INSERT INTO public.pagos (cliente_id, monto, forma_pago, fecha, usuario_id, sucursal_id, cobro_id)
    SELECT c.id, 100, CASE WHEN g % 5 = 0 THEN 'transferencia' ELSE 'efectivo' END,
           public._tablero_hoy() - (g % 300), p_uid, 1, CASE WHEN g % 3 = 0 THEN 50000000 + g END
      FROM generate_series(1, p_pagos) g JOIN tl_cli c ON c.n = g % 60;
    ANALYZE public.pagos;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.pendientes(p_n int, p_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
  DECLARE v_t bigint; v_p bigint; v_c bigint;
  BEGIN
    FOR i IN 1 .. p_n LOOP
      SELECT id INTO v_c FROM tl_cli WHERE n = i % 60;
      INSERT INTO public.transferencias_verificacion (sucursal_id, cliente_id, cobrado_por, registrado_por, fecha, monto, txid)
      VALUES (1, v_c, p_uid, p_uid, public._tablero_hoy(), 1000, -1) RETURNING id INTO v_t;
      INSERT INTO public.pagos (cliente_id, monto, forma_pago, fecha, usuario_id, sucursal_id, cobro_id)
      VALUES (v_c, 700, 'transferencia', public._tablero_hoy(), p_uid, 1, 90000000 + v_t) RETURNING id INTO v_p;
      INSERT INTO public.transferencia_pagos (pago_id, transferencia_id) VALUES (v_p, v_t);
      INSERT INTO public.pagos (cliente_id, monto, forma_pago, fecha, usuario_id, sucursal_id, pago_origen_id, pago_padre_id, de_saldo_a_favor)
      VALUES (v_c, 300, 'transferencia', public._tablero_hoy(), p_uid, 1, v_p, v_p, true);
    END LOOP;
    ANALYZE public.pagos;
    ANALYZE public.transferencia_pagos;
    ANALYZE public.transferencias_verificacion;
  END $f$;
  -- Lo que hace abrir la lista: bloques de pagos y de transferencia_pagos (con sus índices) y llamadas a las funciones que los leen.
  CREATE TEMP TABLE tl_rel ON COMMIT DROP AS
    SELECT x.o AS oid FROM (VALUES ('public.pagos'::regclass::oid), ('public.transferencia_pagos'::regclass::oid)) x(o)
    UNION SELECT i.indexrelid FROM pg_index i WHERE i.indrelid IN ('public.pagos'::regclass, 'public.transferencia_pagos'::regclass);
  -- Los pagos leídos: los recorridos de punta a punta más los buscados (los que se buscan por un índice se anotan en el índice).
  CREATE OR REPLACE FUNCTION pg_temp.pagos_leidos() RETURNS bigint LANGUAGE sql VOLATILE AS $f$
    SELECT pg_stat_get_xact_tuples_returned('public.pagos'::regclass) + pg_stat_get_xact_tuples_fetched('public.pagos'::regclass)
           + (SELECT COALESCE(sum(pg_stat_get_xact_tuples_fetched(i.indexrelid)), 0) FROM pg_index i WHERE i.indrelid = 'public.pagos'::regclass)::bigint;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.trabajo(p_uid uuid, OUT bloques bigint, OUT leidos bigint, OUT llamadas bigint, OUT filas int) LANGUAGE plpgsql AS $f$
  DECLARE b0 bigint; b1 bigint; f0 bigint; f1 bigint; l0 bigint; l1 bigint; j jsonb;
  BEGIN
    SELECT sum(pg_stat_get_xact_blocks_fetched(c.oid)) INTO b0 FROM tl_rel c;
    f0 := pg_temp.pagos_leidos();
    SELECT COALESCE(sum(pg_stat_get_xact_function_calls(p.oid)), 0) INTO l0 FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('_transferencia_pagos_vivos', '_transferencia_cobros', '_transferencia_redondeo_cobro');
    PERFORM pg_temp.como(p_uid);
    j := public.transferencias_a_verificar(false);
    PERFORM pg_temp.como(NULL);
    SELECT sum(pg_stat_get_xact_blocks_fetched(c.oid)) INTO b1 FROM tl_rel c;
    f1 := pg_temp.pagos_leidos();
    SELECT COALESCE(sum(pg_stat_get_xact_function_calls(p.oid)), 0) INTO l1 FROM pg_proc p
     WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('_transferencia_pagos_vivos', '_transferencia_cobros', '_transferencia_redondeo_cobro');
    bloques := b1 - b0; leidos := f1 - f0; llamadas := l1 - l0; filas := jsonb_array_length(j->'items');
  END $f$;
  CREATE TEMP TABLE tl_med (paso int PRIMARY KEY, bloques bigint, leidos bigint, llamadas bigint, filas int) ON COMMIT DROP;
  ALTER TABLE pagos DISABLE TRIGGER USER;
  PERFORM pg_temp.llenar(9000, v_e);
  PERFORM pg_temp.pendientes(5, v_t);
  INSERT INTO tl_med SELECT 1, w.* FROM pg_temp.trabajo(v_ad) w;
  PERFORM pg_temp.pendientes(10, v_t);
  INSERT INTO tl_med SELECT 2, w.* FROM pg_temp.trabajo(v_ad) w;
  PERFORM pg_temp.llenar(9000, v_e);
  INSERT INTO tl_med SELECT 3, w.* FROM pg_temp.trabajo(v_ad) w;
  PERFORM pg_temp.pendientes(10, v_t);
  INSERT INTO tl_med SELECT 4, w.* FROM pg_temp.trabajo(v_ad) w;
  ALTER TABLE pagos ENABLE TRIGGER USER;
  SELECT string_agg(format('%s pendientes: %s bloques, %s pagos leídos, %s llamadas', filas, bloques, leidos, llamadas), ' | ' ORDER BY paso) INTO v_txt FROM tl_med;
  RAISE NOTICE '  medido  · 9.000 pagos y después 18.000: %', v_txt;
  IF (SELECT array_agg(filas ORDER BY paso) FROM tl_med) IS DISTINCT FROM ARRAY[5, 15, 15, 25] THEN
    RAISE EXCEPTION 'T no se armó: %', v_txt;
  END IF;
  SELECT (b.bloques - a.bloques) / 10.0 INTO v_x FROM tl_med a, tl_med b WHERE a.paso = 1 AND b.paso = 2;
  SELECT (b.leidos - a.leidos) / 10.0, (d.leidos - c.leidos) / 10.0 INTO v_n, v_m
    FROM tl_med a, tl_med b, tl_med c, tl_med d WHERE a.paso = 1 AND b.paso = 2 AND c.paso = 3 AND d.paso = 4;
  v_fallas := v_fallas || pg_temp.caso(format('T1 · cada transferencia pendiente de más le cuesta a la lista %s bloques de pagos o menos', c_bloques),
                                       v_x BETWEEN 0 AND c_bloques, format('cuesta %s bloques', round(v_x)));
  v_fallas := v_fallas || pg_temp.caso('T2 · con el doble de pagos en la base, para cada pendiente se leen los mismos (hasta un quinto más)',
                                       v_m <= v_n * 1.2 + 5, format('pasa de leer %s pagos a leer %s', v_n, v_m));
  SELECT (d.llamadas - c.llamadas) / 10.0 INTO v_x FROM tl_med c, tl_med d WHERE c.paso = 3 AND d.paso = 4;
  v_fallas := v_fallas || pg_temp.caso(format('T3 · cada pendiente de más llama %s veces o menos a las funciones que buscan sus pagos', c_llamadas),
                                       v_x BETWEEN 0 AND c_llamadas, format('las llama %s veces', round(v_x)));

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK', MESSAGE = 'ENSAYO OK · L1 L2 L3 L4 T1 T2 T3';
 EXCEPTION
   WHEN SQLSTATE 'ZZ0OK' OR SQLSTATE 'ZZ0FA' THEN RAISE;
   WHEN OTHERS THEN
     RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ (error inesperado): ' || SQLERRM;
 END;
END
$ensayo$;
