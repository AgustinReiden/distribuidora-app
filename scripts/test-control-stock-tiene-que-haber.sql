-- Ensayo del control de stock contra «lo que tiene que haber» (auditoría 2026-12, puntos 06-1, 06-2, 06-3 y 08-3).
--
-- El stock baja al cargar el pedido y los fardos salen cuando se va el camión: en el medio están vendidos y en
-- el piso, y el conteo los ve (decisión del dueño: «cuentan todo lo que ven»). La planilla dice lo que tiene que
-- haber (stock + vendido que sigue en el depósito) y lo contado se mide contra eso, no contra el stock libre.
--
-- Un DO que arma sus propios datos y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja
-- rastro. Falla sin la migración (no existe planilla_control_stock). Usa el día argentino (_tablero_hoy()).
-- La venta que entra a la vez que la planilla pide dos conexiones: scripts/concurrencia/conteo-y-venta.sh.
--
--   T · qué dice la planilla según cómo está el pedido, y contar lo que tiene que haber no mueve el stock.
--       «Hoy» va aparte (en_camiones_de_hoy). Una boleta en dos rutas cuenta una vez. Combo, línea suelta y
--       regalo del mismo producto se suman; el regalo, sólo si bajó stock.
--   D · lo que falta o sobra se ajusta sobre el stock de ahora, y uno que quedaría negativo no se aplica.
--   M · lo que se movió desde la descarga: una venta, su edición o su cancelación no piden recontar; una compra,
--       una rotura o el camión sí ('se_movio'), sólo ese producto, y también si lo contado coincide con la planilla.
--   K · p_camiones_salieron: false suma lo de hoy; true, NULL y no mandarlo valen «ya salieron».
--   R · más de los camiones de hoy: una boleta que vuelve sin entregar, la que se entrega en el medio, el regalo que
--       baja stock, y la ruta de mañana cuando la planilla se sube al otro día (la app ya no manda «todavía no»).
--   N · de noche en el servidor ya es otro día: manda el argentino.
--   A · sin tiene_que_haber (la app de antes) no se aplica nada ni queda sesión; roto, tampoco; una lista vacía pasa.
--   L · lo que falta sale de los sueltos y después del lote, lo que sobra va sin vencimiento, y la venta conserva su lote.
--   H · el ajuste deja un movimiento con quién y en qué control, y no toca el costo promedio ni crea una merma;
--       también en un producto dado de baja que todavía tiene fardos.
--   P · quién descarga la planilla, de qué sucursal, sin costos; aplicarla es sólo del admin, en su sucursal; la función de adentro es sólo de server; una sola firma.
--   B · 500 renglones leen los pedidos lo mismo que 20 (una pasada, no una consulta por producto). Cuenta bloques, no tiempo.

DO $ensayo$
DECLARE
  v_suc    bigint := 1;
  v_tag    text := 'ZZ conteo ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_en     uuid := gen_random_uuid();
  v_pv     uuid := gen_random_uuid();
  v_c1     uuid := gen_random_uuid();
  v_c2     uuid := gen_random_uuid();
  v_de     uuid := gen_random_uuid();
  v_ad2    uuid := gen_random_uuid();
  v_tz     text := current_setting('timezone');
  v_cli    bigint;
  v_p      bigint;
  v_o      bigint;
  v_ped    bigint;
  v_ped2   bigint;
  v_promo  bigint;
  v_combo  bigint;
  v_pl     jsonb;
  v_res    jsonb;
  v_txt    text;
  v_err    text;
  v_n      int;
  v_b20    bigint;
  v_b500   bigint;
  v_antes  bigint;
  v_tablas regclass[] := ARRAY['pedidos','pedido_items','recorridos','recorrido_pedidos'];
  v_ids    bigint[];
  c        record;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'conteo-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', u.suc),
         jsonb_build_object('nombre', v_tag || ' ' || u.rol), now(), now()
    FROM (VALUES (v_ad, 'admin', 1), (v_en, 'encargado', 1), (v_pv, 'preventista', 1), (v_c1, 'transportista', 1),
                 (v_c2, 'transportista', 1), (v_de, 'deposito', 1), (v_ad2, 'admin', 2)) AS u(id, rol, suc);
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag, v_tag, 'Calle conteo 1', v_suc) RETURNING id INTO v_cli;

  -- ---------------------------------------------------------------- helpers -
  CREATE TEMP TABLE conteo_ctx ON COMMIT DROP AS SELECT v_ad AS admin, v_cli AS cliente, v_suc AS suc, v_tag AS tag;
  CREATE OR REPLACE FUNCTION pg_temp.soy(p_uid uuid, p_suc bigint) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
  END $f$;
  -- Una llamada de la app, como authenticated. Las etiquetas del stock son por transacción: se limpian acá,
  -- que es donde en la app termina la transacción.
  CREATE OR REPLACE FUNCTION pg_temp.app(p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
  DECLARE v jsonb;
  BEGIN
    SET LOCAL ROLE authenticated;
    EXECUTE p_sql INTO v;
    RESET ROLE;
    PERFORM set_config(k, '', true)
       FROM unnest(ARRAY['app.stock_origen','app.stock_ref_tipo','app.stock_ref_id','app.stock_user_id','app.stock_pedido_item_id']) k;
    RETURN v;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.prod(p_nombre text, p_stock int) RETURNS bigint LANGUAGE sql AS $f$
    INSERT INTO productos (nombre, codigo, precio, stock, costo_promedio, costo_real, sucursal_id, categoria)
    SELECT tag || ' ' || p_nombre, 'ZZC-' || gen_random_uuid(), 1500, p_stock, 1000, 1000, suc, tag FROM conteo_ctx RETURNING id $f$;
  CREATE OR REPLACE FUNCTION pg_temp.linea(p_prod bigint, p_cant int) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_object('producto_id', p_prod, 'cantidad', p_cant, 'precio_unitario', 1500) $f$;
  CREATE OR REPLACE FUNCTION pg_temp.vender_lineas(p_items jsonb) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v jsonb;
  BEGIN
    SELECT pg_temp.app(format('SELECT public.crear_pedido_completo(%s, %s, %L::uuid, %L::jsonb, ''ensayo conteo'')', x.cliente,
             (SELECT sum((e->>'cantidad')::int * (e->>'precio_unitario')::numeric) FROM jsonb_array_elements(p_items) e), x.admin, p_items))
      INTO v FROM conteo_ctx x;
    IF NOT COALESCE((v->>'success')::boolean, false) THEN RAISE EXCEPTION 'el pedido no entró: %', v; END IF;
    RETURN (v->>'pedido_id')::bigint;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.vender(p_prod bigint, p_cant int) RETURNS bigint LANGUAGE sql AS $f$
    SELECT pg_temp.vender_lineas(jsonb_build_array(pg_temp.linea(p_prod, p_cant))) $f$;
  CREATE OR REPLACE FUNCTION pg_temp.cancelar(p_ped bigint) RETURNS void LANGUAGE sql AS $f$
    SELECT pg_temp.app(format('SELECT public.cancelar_pedido_con_stock(%s, ''ensayo'', %L::uuid)', p_ped, admin)) FROM conteo_ctx $f$;
  -- La ruta del pedido para hoy + p_dias. aplicar_orden_ruta no deja armar una vieja: ésa se arma hoy y se le corre la fecha.
  CREATE OR REPLACE FUNCTION pg_temp.ruta(p_ped bigint, p_dias int, p_chofer uuid) RETURNS void LANGUAGE plpgsql AS $f$
  DECLARE v_ruta bigint;
  BEGIN
    v_ruta := pg_temp.app(format('SELECT to_jsonb(public.aplicar_orden_ruta(%L::uuid, %L::jsonb, NULL, NULL, NULL, public._tablero_hoy() + %s))',
      p_chofer, jsonb_build_array(jsonb_build_object('pedido_id', p_ped, 'orden_entrega', 1)), GREATEST(p_dias, 0)))::text::bigint;
    IF p_dias < 0 THEN UPDATE recorridos SET fecha = public._tablero_hoy() + p_dias WHERE id = v_ruta; END IF;
    IF (SELECT estado FROM pedidos WHERE id = p_ped) <> 'asignado' THEN RAISE EXCEPTION 'la ruta no quedó armada'; END IF;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.planilla(p_prod bigint) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT e FROM jsonb_array_elements(pg_temp.app('SELECT public.planilla_control_stock()')->'productos') e
     WHERE (e->>'producto_id')::bigint = p_prod $f$;
  -- «stock+vendido=tiene que haber, camiones de hoy», como lo dice la planilla.
  CREATE OR REPLACE FUNCTION pg_temp.dice(p_pl jsonb) RETURNS text LANGUAGE sql AS $f$
    SELECT format('%s+%s=%s, hoy %s', p_pl->>'stock', p_pl->>'vendido_en_deposito', p_pl->>'tiene_que_haber', p_pl->>'en_camiones_de_hoy') $f$;
  CREATE OR REPLACE FUNCTION pg_temp.renglon(p_pl jsonb, p_contado int, p_con_hoy boolean DEFAULT false) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_object('producto_id', p_pl->>'producto_id', 'stock_real', p_contado, 'stock_planilla', (p_pl->>'stock')::int,
      'tiene_que_haber', (p_pl->>'tiene_que_haber')::int + CASE WHEN p_con_hoy THEN (p_pl->>'en_camiones_de_hoy')::int ELSE 0 END) $f$;
  CREATE OR REPLACE FUNCTION pg_temp.aplicar(p_renglones jsonb) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT pg_temp.app(format('SELECT public.aplicar_control_stock(%L::jsonb, ''ensayo conteo'', gen_random_uuid())', p_renglones)) $f$;
  CREATE OR REPLACE FUNCTION pg_temp.st(p_prod bigint) RETURNS int LANGUAGE sql AS $f$ SELECT stock FROM productos WHERE id = p_prod $f$;
  CREATE OR REPLACE FUNCTION pg_temp.lote(p_prod bigint) RETURNS int LANGUAGE sql AS $f$
    SELECT COALESCE(sum(cantidad_restante), 0)::int FROM producto_lotes WHERE producto_id = p_prod $f$;
  CREATE OR REPLACE FUNCTION pg_temp.motivo(p_res jsonb, p_prod bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT COALESCE((SELECT e->>'motivo' FROM jsonb_array_elements(p_res->'rechazados') e WHERE (e->>'producto_id')::bigint = p_prod), 'aplicado') $f$;

  PERFORM pg_temp.soy(v_ad, v_suc);

  -- ------------------------------------------------------ T · qué está en el piso -
  -- 100 fardos, 40 vendidos: el stock queda en 60.
  FOR c IN SELECT * FROM (VALUES
      ('T1 pendiente',                                                    '60+40=100, hoy 0'),
      ('T2 en preparación',                                               '60+40=100, hoy 0'),
      ('T3 en camino, ruta de mañana',                                    '60+40=100, hoy 0'),
      ('T4 en camino, ruta de hoy: va aparte',                            '60+0=60, hoy 40'),
      ('T5 en camino, ruta de ayer sin marcar: ya salió',                 '60+0=60, hoy 0'),
      ('T6 en camino sin ruta: ya salió',                                 '60+0=60, hoy 0'),
      ('T7 en camino, ruta de mañana cancelada',                          '60+0=60, hoy 0'),
      ('T8 entregado',                                                    '60+0=60, hoy 0'),
      ('T9 cancelado: volvió al stock',                                   '100+0=100, hoy 0'),
      ('T10 ayer no se entregó: volvió',                                  '60+40=100, hoy 0'),
      ('T11 ayer no se entregó y ya está en la ruta de mañana: una vez',  '60+40=100, hoy 0'),
      ('T12 parada viva en la ruta de hoy y en la de mañana: una vez',    '60+40=100, hoy 0'),
      ('T13 parada viva en dos rutas de hoy: una vez',                    '60+0=60, hoy 40'),
      ('T15 en la ruta de hoy, y de la de mañana ya se la sacaron',       '60+0=60, hoy 40')
    ) t(caso, espera)
  LOOP
    BEGIN
      v_p := pg_temp.prod('T', 100);
      v_ped := pg_temp.vender(v_p, 40);
      v_txt := split_part(c.caso, ' ', 1);
      IF v_txt = 'T2' THEN UPDATE pedidos SET estado = 'en_preparacion' WHERE id = v_ped;
      ELSIF v_txt IN ('T3', 'T7', 'T12') THEN PERFORM pg_temp.ruta(v_ped, 1, v_c1);
      ELSIF v_txt IN ('T4', 'T8', 'T13', 'T15') THEN PERFORM pg_temp.ruta(v_ped, 0, v_c1);
      ELSIF v_txt IN ('T5', 'T10', 'T11') THEN PERFORM pg_temp.ruta(v_ped, -1, v_c1);
      ELSIF v_txt = 'T6' THEN UPDATE pedidos SET estado = 'asignado', transportista_id = v_c1 WHERE id = v_ped;
      ELSIF v_txt = 'T9' THEN PERFORM pg_temp.cancelar(v_ped);
      END IF;
      IF v_txt = 'T7' THEN
        UPDATE recorridos SET estado = 'cancelado' WHERE id = (SELECT recorrido_id FROM recorrido_pedidos WHERE pedido_id = v_ped);
      ELSIF v_txt = 'T8' THEN
        PERFORM pg_temp.app(format('SELECT to_jsonb(public.marcar_entregas_masivo(ARRAY[%s]::bigint[], %L::uuid))', v_ped, v_c1));
      ELSIF v_txt IN ('T10', 'T11') THEN
        PERFORM pg_temp.app(format('SELECT public.marcar_no_entregado(%s, ''cerrado'')', v_ped));
        UPDATE recorridos SET estado = 'completado', completed_at = now()
         WHERE id = (SELECT recorrido_id FROM recorrido_pedidos WHERE pedido_id = v_ped);
        IF v_txt = 'T11' THEN PERFORM pg_temp.ruta(v_ped, 1, v_c1); END IF;
      ELSIF v_txt IN ('T12', 'T13', 'T15') THEN
        -- Otra parada del mismo pedido, en la ruta de otro chofer. Dos vivas no se pueden armar desde #1313, pero hay datos de antes.
        WITH r AS (INSERT INTO recorridos (transportista_id, fecha, total_pedidos, estado, sucursal_id)
                   VALUES (v_c2, public._tablero_hoy() + CASE WHEN v_txt = 'T15' THEN 1 ELSE 0 END, 1, 'en_curso', v_suc) RETURNING id)
        INSERT INTO recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id, estado_entrega)
        SELECT id, v_ped, 1, v_suc, CASE WHEN v_txt = 'T15' THEN 'reasignado' ELSE 'pendiente' END FROM r;
      END IF;
      v_pl := pg_temp.planilla(v_p);
      IF pg_temp.dice(v_pl) <> c.espera THEN
        v_fallas := v_fallas || format('%s · la planilla dice «%s» y tiene que decir «%s»', c.caso, pg_temp.dice(v_pl), c.espera);
      END IF;
      v_n := pg_temp.st(v_p);
      v_res := pg_temp.aplicar(jsonb_build_array(pg_temp.renglon(v_pl, (v_pl->>'tiene_que_haber')::int)));
      IF pg_temp.st(v_p) <> v_n OR pg_temp.motivo(v_res, v_p) <> 'aplicado' OR (v_res->>'total_items')::int <> 0 THEN
        v_fallas := v_fallas || format('%s · se contó lo que tenía que haber y el stock pasó de %s a %s (%s)', c.caso, v_n, pg_temp.st(v_p), v_res);
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
      WHEN OTHERS THEN v_fallas := v_fallas || format('%s · error: %s', c.caso, SQLERRM);
    END;
  END LOOP;

  -- T14 · un pedido con el producto en dos líneas de venta (suelto y en un combo) y de regalo.
  FOR c IN SELECT * FROM (VALUES ('T14a el regalo baja stock', true, '83+17=100, hoy 0'),
                                 ('T14b el regalo no baja stock', false, '85+15=100, hoy 0')) t(caso, mueve, espera)
  LOOP
    BEGIN
      v_p := pg_temp.prod('T14', 100);
      INSERT INTO promociones (nombre, tipo, activo, fecha_inicio, producto_regalo_id, sucursal_id, regalo_mueve_stock)
      VALUES (v_tag, 'bonificacion', true, public._tablero_hoy() - 1, v_p, v_suc, c.mueve) RETURNING id INTO v_promo;
      INSERT INTO promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_promo, v_p, v_suc);
      INSERT INTO promocion_reglas (promocion_id, clave, valor, sucursal_id)
      VALUES (v_promo, 'cantidad_compra', 10, v_suc), (v_promo, 'cantidad_bonificacion', 2, v_suc);
      v_ped := pg_temp.vender_lineas(jsonb_build_array(pg_temp.linea(v_p, 10),
        jsonb_build_object('producto_id', v_p, 'cantidad', 2, 'precio_unitario', 0, 'es_bonificacion', true, 'promocion_id', v_promo)));
      -- La línea del combo, con el stock que baja: acá importa que son dos líneas, no cómo se arma el combo.
      INSERT INTO combos (sucursal_id, nombre, fecha_inicio, precio) VALUES (v_suc, v_tag, public._tablero_hoy(), 7000) RETURNING id INTO v_combo;
      INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, sucursal_id, combo_id, precio_sin_combo_unitario)
      VALUES (v_ped, v_p, 5, 1400, 7000, v_suc, v_combo, 1500);
      PERFORM set_config('app.stock_origen', 'ajuste_manual', true);
      UPDATE productos SET stock = stock - 5 WHERE id = v_p;
      PERFORM set_config('app.stock_origen', '', true);
      v_pl := pg_temp.planilla(v_p);
      IF pg_temp.dice(v_pl) <> c.espera THEN
        v_fallas := v_fallas || format('%s · la planilla dice «%s» y tiene que decir «%s»', c.caso, pg_temp.dice(v_pl), c.espera);
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
      WHEN OTHERS THEN v_fallas := v_fallas || format('%s · error: %s', c.caso, SQLERRM);
    END;
  END LOOP;

  -- -------------------------------------- D y M · la diferencia, y lo que se movió en el medio -
  -- 100 fardos, 40 vendidos y pendientes: la planilla dice 100. En la misma planilla va otro producto,
  -- quieto, al que le faltan 2: ése se aplica siempre.
  FOR c IN SELECT * FROM (VALUES
      ('D1 faltan 3',                                              'nada',          97,  57,  'aplicado'),
      ('D2 sobran 5',                                              'nada',          105, 65,  'aplicado'),
      ('D3 hay menos que lo vendido',                              'nada',          30,  60,  'quedaria_negativo'),
      ('M1 venta de 20 en el medio',                               'venta',         97,  37,  'aplicado'),
      ('M2 el pedido baja de 40 a 25 en el medio',                 'edición',       97,  72,  'aplicado'),
      ('M3 se cancela en el medio',                                'cancelación',   97,  97,  'aplicado'),
      ('M4 se arma la ruta de mañana en el medio',                 'ruta mañana',   97,  57,  'aplicado'),
      ('M5 compra de 50, y se cuentan 150',                        'compra',        150, 110, 'se_movio'),
      ('M6 compra de 50, y lo contado coincide con la planilla',   'compra',        100, 110, 'se_movio'),
      ('M7 compra de 50 y venta de 50: el stock vuelve a 60',      'compra y venta', 150, 60, 'se_movio'),
      ('M8 rotura de 5',                                           'rotura',        95,  55,  'se_movio'),
      ('M9 sale el camión',                                        'ruta hoy',      60,  60,  'se_movio')
    ) t(caso, que, contado, espera, motivo)
  LOOP
    BEGIN
      v_p := pg_temp.prod('M', 100);
      v_o := pg_temp.prod('M quieto', 30);
      v_ped := pg_temp.vender(v_p, 40);
      v_pl := pg_temp.planilla(v_p);
      v_res := pg_temp.planilla(v_o);
      v_res := jsonb_build_array(pg_temp.renglon(v_pl, c.contado), pg_temp.renglon(v_res, 28));
      IF c.que LIKE 'compra%' THEN
        v_pl := pg_temp.app(format('SELECT public.registrar_compra_completa(p_proveedor_id => NULL, p_proveedor_nombre => %L, p_numero_factura => NULL,
            p_fecha_compra => public._tablero_hoy(), p_subtotal => 50000, p_iva => 0, p_otros_impuestos => 0, p_total => 50000, p_forma_pago => ''efectivo'',
            p_notas => NULL, p_usuario_id => %L::uuid, p_items => %L::jsonb, p_tipo_factura => ''ZZ'')', v_tag, v_ad,
          jsonb_build_array(jsonb_build_object('producto_id', v_p, 'cantidad', 50, 'costo_unitario', 1000, 'subtotal', 50000))));
        IF NOT (v_pl->>'success')::boolean THEN RAISE EXCEPTION 'la compra no entró: %', v_pl; END IF;
      END IF;
      IF c.que = 'venta' THEN PERFORM pg_temp.vender(v_p, 20);
      ELSIF c.que = 'compra y venta' THEN PERFORM pg_temp.vender(v_p, 50);
      ELSIF c.que = 'edición' THEN
        v_pl := pg_temp.app(format('SELECT public.actualizar_pedido_items(%s, %L::jsonb, %L::uuid)', v_ped,
                  jsonb_build_array(pg_temp.linea(v_p, 25)), v_ad));
        IF NOT (v_pl->>'success')::boolean THEN RAISE EXCEPTION 'la edición no entró: %', v_pl; END IF;
      ELSIF c.que = 'cancelación' THEN PERFORM pg_temp.cancelar(v_ped);
      ELSIF c.que = 'ruta mañana' THEN PERFORM pg_temp.ruta(v_ped, 1, v_c1);
      ELSIF c.que = 'ruta hoy' THEN PERFORM pg_temp.ruta(v_ped, 0, v_c1);
      ELSIF c.que = 'rotura' THEN PERFORM pg_temp.app(format('SELECT public.registrar_merma_manual(%s, 5, ''rotura'', ''ensayo'', %s)', v_p, v_suc));
      END IF;
      v_res := pg_temp.aplicar(v_res);
      IF pg_temp.st(v_p) <> c.espera OR pg_temp.motivo(v_res, v_p) <> c.motivo THEN
        v_fallas := v_fallas || format('%s · quedó en %s (%s) y tiene que quedar en %s (%s)', c.caso, pg_temp.st(v_p), pg_temp.motivo(v_res, v_p), c.espera, c.motivo);
      END IF;
      IF pg_temp.st(v_o) <> 28 THEN
        v_fallas := v_fallas || format('%s · el otro producto de la planilla quedó en %s y no en 28', c.caso, pg_temp.st(v_o));
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
      WHEN OTHERS THEN v_fallas := v_fallas || format('%s · error: %s', c.caso, SQLERRM);
    END;
  END LOOP;

  -- ------------------------------------------------------- K y N · los camiones de hoy -
  -- De 100: 10 pendientes, 20 para mañana y 30 en el camión de hoy. Libres, 40.
  FOR c IN SELECT * FROM (VALUES
      ('K1 no salieron: se cuentan los 100',            'false', false, 100, 40, 'aplicado'),
      ('K2 no salieron y faltan 3',                     'false', false, 97,  37, 'aplicado'),
      ('K3 ya salieron: se cuentan 70',                 'true',  false, 70,  40, 'aplicado'),
      ('K4 NULL vale «ya salieron»',                    'NULL',  false, 69,  39, 'aplicado'),
      ('K5 bajada con «no» y aplicada con «sí»',        'mezcla', false, 100, 40, 'se_movio'),
      ('K6 no salieron, y se subió al otro día',        'ayer',  false, 100, 40, 'se_movio'),
      ('N1 no salieron, de noche',                      'false', true,  100, 40, 'aplicado'),
      ('N2 ya salieron, de noche',                      'true',  true,  70,  40, 'aplicado')
    ) t(caso, dice, noche, contado, espera, motivo)
  LOOP
    BEGIN
      v_p := pg_temp.prod('K', 100);
      PERFORM pg_temp.vender(v_p, 10);
      PERFORM pg_temp.ruta(pg_temp.vender(v_p, 20), 1, v_c1);
      v_ped := pg_temp.vender(v_p, 30);
      PERFORM pg_temp.ruta(v_ped, 0, v_c2);
      IF c.noche THEN
        -- Una zona donde ahora es otro día que en Argentina: Kiritimati va 17 horas adelante (desde las 7 ya es
        -- mañana) y Pago Pago, 8 atrás (hasta las 8 todavía es ayer).
        PERFORM set_config('timezone', CASE WHEN extract(hour FROM now() AT TIME ZONE 'America/Argentina/Tucuman') >= 7
                                            THEN 'Pacific/Kiritimati' ELSE 'Pacific/Pago_Pago' END, true);
      END IF;
      v_pl := pg_temp.planilla(v_p);
      IF pg_temp.dice(v_pl) <> '40+30=70, hoy 30' THEN
        v_fallas := v_fallas || format('%s · la planilla dice «%s» y tiene que decir «40+30=70, hoy 30»', c.caso, pg_temp.dice(v_pl));
      END IF;
      IF c.dice = 'ayer' THEN
        UPDATE recorridos SET fecha = fecha - 1 WHERE id = (SELECT recorrido_id FROM recorrido_pedidos WHERE pedido_id = v_ped);
      END IF;
      v_res := pg_temp.app(format('SELECT public.aplicar_control_stock(%L::jsonb, NULL, gen_random_uuid(), %s)',
        jsonb_build_array(pg_temp.renglon(v_pl, c.contado, c.dice IN ('false', 'mezcla', 'ayer'))),
        CASE c.dice WHEN 'mezcla' THEN 'true' WHEN 'ayer' THEN 'false' ELSE c.dice END));
      IF pg_temp.st(v_p) <> c.espera OR pg_temp.motivo(v_res, v_p) <> c.motivo THEN
        v_fallas := v_fallas || format('%s · quedó en %s (%s) y tiene que quedar en %s (%s)', c.caso, pg_temp.st(v_p), pg_temp.motivo(v_res, v_p), c.espera, c.motivo);
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
      WHEN OTHERS THEN v_fallas := v_fallas || format('%s · error: %s', c.caso, SQLERRM);
    END;
    PERFORM set_config('timezone', v_tz, true);
  END LOOP;

  -- 100 en el piso y la planilla bajada con «todavía no».
  FOR c IN SELECT * FROM (VALUES
      ('R1 una de las dos de hoy vuelve sin entregar: cuenta una vez, como pendiente', '50+10=60, hoy 40', false, 100, 50, 'aplicado'),
      ('R2 se entrega la de hoy en el medio',                                          '60+0=60, hoy 40',  false, 60,  60, 'se_movio'),
      ('R3 el regalo que baja stock va en el camión de hoy',                           '88+0=88, hoy 12',  false, 100, 88, 'aplicado'),
      ('R4 la ruta era de mañana y se sube al otro día',                               '80+20=100, hoy 0', true,  80,  80, 'se_movio')
    ) t(caso, dice, salieron, contado, espera, motivo)
  LOOP
    BEGIN
      v_p := pg_temp.prod('R', 100);
      v_txt := split_part(c.caso, ' ', 1);
      IF v_txt = 'R1' THEN
        PERFORM pg_temp.ruta(pg_temp.vender(v_p, 40), 0, v_c1);
        v_ped := pg_temp.vender(v_p, 10);
        PERFORM pg_temp.ruta(v_ped, 0, v_c2);
        PERFORM pg_temp.app(format('SELECT public.marcar_no_entregado(%s, ''cerrado'')', v_ped));
      ELSIF v_txt = 'R3' THEN
        INSERT INTO promociones (nombre, tipo, activo, fecha_inicio, producto_regalo_id, sucursal_id, regalo_mueve_stock)
        VALUES (v_tag, 'bonificacion', true, public._tablero_hoy() - 1, v_p, v_suc, true) RETURNING id INTO v_promo;
        INSERT INTO promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_promo, v_p, v_suc);
        INSERT INTO promocion_reglas (promocion_id, clave, valor, sucursal_id)
        VALUES (v_promo, 'cantidad_compra', 10, v_suc), (v_promo, 'cantidad_bonificacion', 2, v_suc);
        PERFORM pg_temp.ruta(pg_temp.vender_lineas(jsonb_build_array(pg_temp.linea(v_p, 10),
          jsonb_build_object('producto_id', v_p, 'cantidad', 2, 'precio_unitario', 0, 'es_bonificacion', true, 'promocion_id', v_promo))), 0, v_c1);
      ELSE
        v_ped := pg_temp.vender(v_p, CASE v_txt WHEN 'R2' THEN 40 ELSE 20 END);
        PERFORM pg_temp.ruta(v_ped, CASE v_txt WHEN 'R2' THEN 0 ELSE 1 END, v_c1);
      END IF;
      v_pl := pg_temp.planilla(v_p);
      IF pg_temp.dice(v_pl) <> c.dice THEN
        v_fallas := v_fallas || format('%s · la planilla dice «%s» y tiene que decir «%s»', c.caso, pg_temp.dice(v_pl), c.dice);
      END IF;
      IF v_txt = 'R2' THEN
        PERFORM pg_temp.app(format('SELECT to_jsonb(public.marcar_entregas_masivo(ARRAY[%s]::bigint[], %L::uuid))', v_ped, v_c1));
      ELSIF v_txt = 'R4' THEN
        UPDATE recorridos SET fecha = fecha - 1 WHERE id = (SELECT recorrido_id FROM recorrido_pedidos WHERE pedido_id = v_ped);
      END IF;
      v_res := pg_temp.app(format('SELECT public.aplicar_control_stock(%L::jsonb, NULL, gen_random_uuid(), %L::boolean)',
        jsonb_build_array(pg_temp.renglon(v_pl, c.contado, true)), c.salieron));
      IF pg_temp.st(v_p) <> c.espera OR pg_temp.motivo(v_res, v_p) <> c.motivo THEN
        v_fallas := v_fallas || format('%s · quedó en %s (%s) y tiene que quedar en %s (%s)', c.caso, pg_temp.st(v_p), pg_temp.motivo(v_res, v_p), c.espera, c.motivo);
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
      WHEN OTHERS THEN v_fallas := v_fallas || format('%s · error: %s', c.caso, SQLERRM);
    END;
  END LOOP;

  -- ------------------------------------------------- A · la app de antes y lo que viene roto -
  FOR c IN SELECT * FROM (VALUES
      ('A1 sin tiene_que_haber (la app de antes)', '{}'::jsonb,                          'Actualizá la app, descargá una planilla nueva'),
      ('A2 vacío',                                 '{"tiene_que_haber": null}'::jsonb,   'planilla nueva'),
      ('A3 el texto NaN',                          '{"tiene_que_haber": "NaN"}'::jsonb,  'planilla nueva'),
      ('A4 un número como texto',                  '{"tiene_que_haber": "100"}'::jsonb,  'planilla nueva'),
      ('A5 con decimales',                         '{"tiene_que_haber": 99.5}'::jsonb,   'mayor o igual a 0'),
      ('A6 negativo',                              '{"tiene_que_haber": -1}'::jsonb,     'mayor o igual a 0')
    ) t(caso, haber, espera)
  LOOP
    BEGIN
      v_p := pg_temp.prod('A', 100);
      v_o := pg_temp.prod('A bien', 30);
      SELECT count(*) INTO v_n FROM control_stock_sesiones;
      v_err := NULL;
      BEGIN
        PERFORM pg_temp.aplicar(jsonb_build_array(pg_temp.renglon(pg_temp.planilla(v_o), 28),
          jsonb_build_object('producto_id', v_p::text, 'stock_real', 90, 'stock_planilla', 100) || c.haber));
      EXCEPTION WHEN OTHERS THEN v_err := SQLERRM;
      END;
      IF v_err IS NULL OR position(c.espera IN v_err) = 0 THEN
        v_fallas := v_fallas || format('%s · tenía que rechazar con «%s» y dio: %s', c.caso, c.espera, COALESCE(v_err, 'OK'));
      END IF;
      IF pg_temp.st(v_p) <> 100 OR pg_temp.st(v_o) <> 30 OR (SELECT count(*) FROM control_stock_sesiones) <> v_n THEN
        v_fallas := v_fallas || format('%s · se movió el stock o quedó una sesión', c.caso);
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
      WHEN OTHERS THEN v_fallas := v_fallas || format('%s · error: %s', c.caso, SQLERRM);
    END;
  END LOOP;
  BEGIN
    v_res := pg_temp.aplicar('[]');
    IF (v_res->>'total_items')::int IS DISTINCT FROM 0 THEN v_fallas := v_fallas || format('A7 una lista vacía dio %s', v_res); END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    WHEN OTHERS THEN v_fallas := v_fallas || format('A7 una lista vacía se rechazó: %s', SQLERRM);
  END;

  -- ------------------------------------------------------------- L · vencimientos -
  -- 100 en un lote y p_sueltos sin vencimiento, 40 vendidos. Al final se cancela: lo vendido vuelve a su lote.
  FOR c IN SELECT * FROM (VALUES
      ('L1 se cuenta todo',                          0,  0,  60,  60,  100, 100),
      ('L2 faltan 3 y no hay sueltos: del lote',     0,  -3, 57,  57,  97,  97),
      ('L3 sobran 5: sin vencimiento',               0,  5,  65,  60,  105, 100),
      ('L4 faltan 3 y quedan sueltos: de los sueltos', 50, -3, 107, 100, 147, 100)
    ) t(caso, sueltos, dif, stock, lote, stock_canc, lote_canc)
  LOOP
    BEGIN
      v_p := pg_temp.prod('L', 100 + c.sueltos);
      PERFORM pg_temp.app(format('SELECT public.crear_lote_manual(%s, public._tablero_hoy() + 30, 100)', v_p));
      v_ped := pg_temp.vender(v_p, 40);
      v_pl := pg_temp.planilla(v_p);
      PERFORM pg_temp.aplicar(jsonb_build_array(pg_temp.renglon(v_pl, (v_pl->>'tiene_que_haber')::int + c.dif)));
      IF pg_temp.st(v_p) <> c.stock OR pg_temp.lote(v_p) <> c.lote THEN
        v_fallas := v_fallas || format('%s · stock %s y lote %s; tiene que ser %s y %s', c.caso, pg_temp.st(v_p), pg_temp.lote(v_p), c.stock, c.lote);
      END IF;
      PERFORM pg_temp.cancelar(v_ped);
      IF pg_temp.st(v_p) <> c.stock_canc OR pg_temp.lote(v_p) <> c.lote_canc THEN
        v_fallas := v_fallas || format('%s · al cancelar, stock %s y lote %s; tiene que ser %s y %s', c.caso, pg_temp.st(v_p), pg_temp.lote(v_p), c.stock_canc, c.lote_canc);
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
      WHEN OTHERS THEN v_fallas := v_fallas || format('%s · error: %s', c.caso, SQLERRM);
    END;
  END LOOP;

  -- ---------------------------------------------- H · qué deja escrito el ajuste -
  FOR c IN SELECT * FROM (VALUES ('H1 faltan 10', true), ('H2 faltan 10 y está dado de baja', false)) t(caso, activo) LOOP
    BEGIN
      v_p := pg_temp.prod('H', 100);
      UPDATE productos SET activo = c.activo WHERE id = v_p;
      SELECT COALESCE(max(id), 0) INTO v_antes FROM stock_historico WHERE producto_id = v_p;
      v_res := pg_temp.aplicar(jsonb_build_array(pg_temp.renglon(pg_temp.planilla(v_p), 90)));
      SELECT string_agg(format('%s %s de %s en %s', h.origen, h.diferencia, h.usuario_id, h.referencia_id), ' | ') INTO v_txt
        FROM stock_historico h WHERE h.producto_id = v_p AND h.id > v_antes;
      IF pg_temp.st(v_p) <> 90 OR v_txt IS DISTINCT FROM format('control_stock -10 de %s en %s', v_ad, v_res->>'sesion_id') THEN
        v_fallas := v_fallas || format('%s · quedó en %s y el historial dice «%s»', c.caso, pg_temp.st(v_p), v_txt);
      END IF;
      IF (SELECT (costo_promedio, costo_real) IS DISTINCT FROM (1000::numeric, 1000::numeric) FROM productos WHERE id = v_p)
         OR EXISTS (SELECT 1 FROM mermas_stock WHERE producto_id = v_p) THEN
        v_fallas := v_fallas || format('%s · cambió un costo o se creó una merma', c.caso);
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZZ001';
    EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
      WHEN OTHERS THEN v_fallas := v_fallas || format('%s · error: %s', c.caso, SQLERRM);
    END;
  END LOOP;

  -- ------------------------------------------------------------------ P · quién -
  BEGIN
    v_p := pg_temp.prod('P aplicar', 100);
    v_pl := jsonb_build_array(pg_temp.renglon(pg_temp.planilla(v_p), 90));
    FOR c IN SELECT * FROM (VALUES ('el encargado', v_en), ('un preventista', v_pv), ('un chofer', v_c1), ('el depósito', v_de)) t(quien, uid) LOOP
      PERFORM pg_temp.soy(c.uid, v_suc);
      v_err := NULL;
      BEGIN PERFORM pg_temp.aplicar(v_pl); EXCEPTION WHEN OTHERS THEN v_err := SQLERRM; END;
      IF v_err IS NULL OR position('Solo un administrador' IN v_err) = 0 THEN
        v_fallas := v_fallas || format('P · aplicar la planilla como %s dio: %s', c.quien, COALESCE(v_err, 'OK'));
      END IF;
    END LOOP;
    PERFORM pg_temp.soy(v_ad2, 2);
    v_res := pg_temp.aplicar(v_pl);
    IF pg_temp.st(v_p) <> 100 OR (v_res->>'total_items')::int <> 0 THEN
      v_fallas := v_fallas || format('P · el admin de la sucursal 2 movió un producto de la 1: %s', v_res);
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    WHEN OTHERS THEN v_fallas := v_fallas || format('P · aplicar, error: %s', SQLERRM);
  END;
  PERFORM pg_temp.soy(v_ad, v_suc);
  BEGIN
    v_p := pg_temp.prod('P', 100);
    UPDATE productos SET activo = false WHERE id = v_p;
    INSERT INTO productos (nombre, codigo, precio, stock, sucursal_id) VALUES (v_tag || ' de la 2', v_tag, 1500, 7, 2) RETURNING id INTO v_o;
    FOR c IN SELECT * FROM (VALUES ('el encargado', v_en, 1, v_p, v_o), ('el admin de la sucursal 2', v_ad2, 2, v_o, v_p)) t(quien, uid, suc, suyo, ajeno) LOOP
      PERFORM pg_temp.soy(c.uid, c.suc);
      v_res := pg_temp.app('SELECT public.planilla_control_stock()');
      IF (v_res->>'sucursal_id')::int <> c.suc OR v_res->>'sucursal' IS DISTINCT FROM (SELECT nombre FROM sucursales WHERE id = c.suc)
         OR (v_res->>'leida_at')::timestamptz IS NULL THEN
        v_fallas := v_fallas || format('P · a %s la planilla no le dice bien la sucursal o la hora', c.quien);
      END IF;
      IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_res->'productos') y WHERE (y->>'producto_id')::bigint = c.suyo)
         OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_res->'productos') y WHERE (y->>'producto_id')::bigint = c.ajeno) THEN
        v_fallas := v_fallas || format('P · a %s no le da sus productos (también los dados de baja), o le da los de la otra sucursal', c.quien);
      END IF;
      IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_res->'productos') y, jsonb_object_keys(y) k WHERE k ~* 'cost|precio') THEN
        v_fallas := v_fallas || 'P · la planilla trae costos o precios'::text;
      END IF;
    END LOOP;
    -- El preventista reparte también, y el encargado queda desactivado con el token vivo.
    INSERT INTO perfil_roles (usuario_id, sucursal_id, rol) VALUES (v_pv, v_suc, 'transportista');
    PERFORM set_config('request.jwt.claims', '{}', true);
    -- La base de CI no tiene auth.users.banned_until, que escribe el trigger del ban al desactivar: ahí se apaga
    -- para este UPDATE (el ban de Auth no es lo que se prueba). Se deshace con el resto.
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'auth.users'::regclass AND attname = 'banned_until') THEN
      ALTER TABLE public.perfiles DISABLE TRIGGER trg_perfiles_sync_acceso_auth;
      UPDATE perfiles SET activo = false WHERE id = v_en;
      ALTER TABLE public.perfiles ENABLE TRIGGER trg_perfiles_sync_acceso_auth;
    ELSE
      UPDATE perfiles SET activo = false WHERE id = v_en;
    END IF;
    FOR c IN SELECT * FROM (VALUES ('un preventista que reparte', v_pv), ('un chofer', v_c1), ('el depósito', v_de), ('un encargado desactivado', v_en)) t(quien, uid) LOOP
      PERFORM pg_temp.soy(c.uid, v_suc);
      v_err := NULL;
      BEGIN PERFORM pg_temp.app('SELECT public.planilla_control_stock()'); EXCEPTION WHEN insufficient_privilege THEN v_err := SQLERRM; END;
      IF v_err IS NULL THEN v_fallas := v_fallas || format('P · la planilla se la da a %s', c.quien); END IF;
    END LOOP;
    RAISE EXCEPTION USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    WHEN OTHERS THEN v_fallas := v_fallas || format('P · error: %s', SQLERRM);
  END;
  PERFORM pg_temp.soy(v_ad, v_suc);
  FOR c IN SELECT * FROM (VALUES ('aplicar_control_stock', true), ('planilla_control_stock', true), ('_vendido_en_deposito', false)) t(f, app) LOOP
    SELECT count(*) INTO v_n FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = c.f;
    IF v_n <> 1 THEN
      v_fallas := v_fallas || format('P · hay %s %s y tiene que haber una', v_n, c.f);
    ELSIF EXISTS (SELECT 1 FROM pg_proc f WHERE f.pronamespace = 'public'::regnamespace AND f.proname = c.f
                     AND (has_function_privilege('anon', f.oid, 'EXECUTE') OR has_function_privilege('authenticated', f.oid, 'EXECUTE') <> c.app)) THEN
      v_fallas := v_fallas || format('P · los permisos de %s no son los que tienen que ser', c.f);
    END IF;
  END LOOP;

  -- ----------------------------------------------------- B · una pasada por los pedidos -
  BEGIN
    INSERT INTO productos (nombre, codigo, precio, stock, sucursal_id, categoria)
    SELECT v_tag || ' B' || g, v_tag || '-B' || g, 1500, 100, v_suc, v_tag FROM generate_series(1, 500) g;
    SELECT array_agg(id ORDER BY id) INTO v_ids FROM productos WHERE codigo LIKE v_tag || '-B%';
    FOR i IN 1..20 LOOP
      PERFORM pg_temp.vender_lineas((SELECT jsonb_agg(pg_temp.linea(v_ids[(i * 25 + k * 7) % 500 + 1], 2)) FROM generate_series(1, 5) k));
    END LOOP;
    FOR c IN SELECT * FROM (VALUES (20), (500)) t(n) LOOP
      SELECT jsonb_agg(pg_temp.renglon(e, (e->>'tiene_que_haber')::int - 1)) INTO v_pl
        FROM jsonb_array_elements(pg_temp.app('SELECT public.planilla_control_stock()')->'productos') e
       WHERE (e->>'producto_id')::bigint = ANY (v_ids[1:c.n]);
      SELECT sum(pg_stat_get_xact_blocks_fetched(o)) INTO v_antes FROM unnest(v_tablas) o;
      v_res := pg_temp.aplicar(v_pl);
      SELECT sum(pg_stat_get_xact_blocks_fetched(o)) - v_antes INTO v_antes FROM unnest(v_tablas) o;
      IF c.n = 20 THEN v_b20 := v_antes; ELSE v_b500 := v_antes; END IF;
      IF (v_res->>'total_items')::int <> c.n THEN
        v_fallas := v_fallas || format('B · de %s renglones se aplicaron %s', c.n, v_res->>'total_items');
      END IF;
    END LOOP;
    IF v_b20 = 0 OR v_b500 > v_b20 * 1.5 + 50 THEN
      v_fallas := v_fallas || format('B · con 500 renglones lee %s bloques de los pedidos y con 20 lee %s: tiene que ser una pasada', v_b500, v_b20);
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ001';
  EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
    WHEN OTHERS THEN v_fallas := v_fallas || format('B · error: %s', SQLERRM);
  END;

  IF cardinality(v_fallas) = 0 THEN
    RAISE EXCEPTION 'ENSAYO OK · el conteo se mide contra lo que tiene que haber en el piso';
  END IF;
  RAISE EXCEPTION E'ENSAYO FALLÓ (%):\n - %', cardinality(v_fallas), array_to_string(v_fallas, E'\n - ');
 END;
END $ensayo$;
