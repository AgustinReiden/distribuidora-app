-- Ensayo de la migración NNN_restos_nucleo_1773 (#1773: los restos bajos del núcleo que quedaron
-- de la ola 3). Copia los ayudantes del ensayo de la 547 (scripts/test-edicion-lotes-tanda6bis-1603.sql).
--
-- No deja rastro (salvo valores de secuencia): un único DO que termina SIEMPRE en una excepción.
-- Antes de aplicar la migración tiene que FALLAR en K1a, K1b, K2, K3 y K4; después, dar
-- 'ENSAYO OK'. K1c y K5 son controles (pasan antes y después). Corre en una base local con la
-- semilla mínima (un admin activo de las sucursales 1 y 2) o en una copia de prod. Usa el día
-- argentino (_tablero_hoy()); las altas y las ediciones las hace un ENCARGADO.
--
-- K1 · El armado de un combo y la salvedad (_guardar_combos_pedido, _combo_estado).
--   K1a · el alta arma el combo con la hora en que lo guarda (clock_timestamp()), posterior al
--         now() de la transacción (antes: now()).
--   K1b · un rechazo del cliente con la misma hora que el armado no cuenta como posterior: ya
--         está en las líneas que se armaron (antes: >=, contaba).
--   K1c · control: el rechazo un minuto después del armado cuenta.
-- K2 · El helper de lotes de la edición (547, LOTE-A) con una bolsa que ya venía negativa. Se
--   arma el estado que deja el rehacer (C con la bolsa en −4 después de devolverle 4 al lote,
--   y un bloque nuevo de 4 desde la bolsa) con la bolsa de antes de la edición en −2: el helper
--   devuelve sólo 2 (la bolsa vuelve a −2, el lote a 22 y el bloque dice 2 de la bolsa y 2 del
--   lote). Antes: la llevaba a 0 (lote 20, el bloque entero en el lote).
-- K3 · El texto del rechazo del tope de la cadena (547) no dice «ahora»: «…que «R» × 2, lo que da
--   la promo «P» con el regalo que tenía cuando se armó el pedido». El caso de J4 de la 547.
-- K4 · El regalo de la promo de cuando nació el pedido se borró. Promo «5 V dan 2 X» que no mueve
--   stock; alta V×10 + X×4; el admin cambia el regalo de la promo a Y, edita el pedido a
--   V×10 + Y×4 y cambia Y×4 por Z×4 (otro rubro, $ 50); X ya no tiene historial y se borra. El
--   encargado baja a V×5 + Z×2: Z×2 ($ 100) no pasa de X×2 ($ 200), entra (antes: el precio de X
--   salía NULL, el tope daba 0 y se rechazaba).
-- K5 · Control: sustituir_regalo_pedido, dividir_regalo_pedido y cambiar_cliente_pedido también
--   rehacen la huella (_rehacer_huella_lineas) y no tienen el defecto que arregló la 547: el
--   contenedor C (un lote, bolsa 0) con una línea de venta con huella y un bloque de la barra.
--   K5a · cambio de cliente de A×10 + S×2 + C×1: C stock 3, lote 3, bolsa 0, huella 1; cancelar el
--         pedido nuevo: C 5 en el lote.
--   K5b · sustituir S×2 por S2×2 (la misma barra): C igual; cancelar: C 5 en el lote.
--   K5c · repartir S×4 en S×2 + S2×2 (A×20 + S×4 + C×1): C 2, lote 2, bolsa 0, huella 1; cancelar:
--         C 5 en el lote.
--   K5d · el regalo que mueve stock es el mismo contenedor de la barra (R, lote de 5): pedido
--         V×5 + R×2 (M) + A×10 + S×2 (P, el bloque sale de R). Sustituir R×2 por W×2 deja R 4 en
--         el lote, bolsa 0, sin huella; cancelar: R 5 en el lote.
--   K5e · lo mismo repartiendo R×2 en R×1 + W×1: R 3 en el lote, bolsa 0, huella 1; cancelar: 5.
--
-- Veredicto: 'ENSAYO OK' o 'ENSAYO FALLÓ …' con la lista de fallas, siempre como excepción.
--
--   docker exec -i <contenedor> psql -U postgres -d postgres -f - < scripts/test-restos-nucleo-1773.sql

DO $ensayo$
DECLARE
  v_adm    uuid;
  v_enc    uuid := gen_random_uuid();
  v_cli    bigint;
  v_cli2   bigint;
  v_j      jsonb;
  v_t      text;
  v_a      bigint;
  v_b      bigint;
  v_c      bigint;
  v_s      bigint;
  v_s2     bigint;
  v_r      bigint;
  v_v      bigint;
  v_w      bigint;
  v_x      bigint;
  v_y      bigint;
  v_z      bigint;
  v_promo  bigint;
  v_promo2 bigint;
  v_combo  bigint;
  v_ped    bigint;
  v_item   bigint;
  v_lote   bigint;
  v_items  jsonb;
  v_ts     timestamptz;
  v_fallas text[] := '{}';
BEGIN
  SET LOCAL lock_timeout = '5s';

  -- ------------------------------------------------------------- personas ---
  SELECT p.id INTO v_adm
    FROM perfiles p
   WHERE p.rol = 'admin' AND p.activo
     AND EXISTS (SELECT 1 FROM usuario_sucursales us WHERE us.usuario_id = p.id AND us.sucursal_id = 1)
   ORDER BY p.id LIMIT 1;
  IF v_adm IS NULL OR NOT EXISTS (SELECT 1 FROM sucursales WHERE id = 1 AND activa) THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · sin fixtures: hace falta un admin activo de la sucursal 1, activa';
  END IF;
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES (v_enc, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'k1773-' || v_enc || '@ensayo.invalid',
          jsonb_build_object('rol', 'encargado', 'sucursal_id', 1), '{}', now(), now());
  PERFORM set_config('ek1773.adm', v_adm::text, true);

  -- ---------------------------------------------------------------- helpers -
  CREATE FUNCTION pg_temp.limpiar() RETURNS void LANGUAGE sql AS $f$
    SELECT set_config('app.stock_origen', '', true), set_config('app.stock_ref_tipo', '', true),
           set_config('app.stock_ref_id', '', true), set_config('app.stock_user_id', '', true),
           set_config('app.stock_pedido_item_id', '', true), set_config('app.omitir_minimo_venta', '', true),
           set_config('app.regalo_corte_manual', '', true), set_config('app.cambio_cliente_desde', '', true);
  $f$;
  -- Una RPC como el front: rol authenticated, como p_uid (el admin si es NULL), parado en la sucursal 1.
  CREATE FUNCTION pg_temp.como(p_sql text, p_uid uuid DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE
    v text;
  BEGIN
    PERFORM set_config('request.jwt.claims',
      json_build_object('sub', COALESCE(p_uid, current_setting('ek1773.adm')::uuid), 'role', 'authenticated')::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', '1')::text, true);
    SET LOCAL ROLE authenticated;
    EXECUTE p_sql INTO v;
    RESET ROLE;
    PERFORM pg_temp.limpiar();
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.chk(p_ok boolean, p_que text) RETURNS text[] LANGUAGE sql AS $f$
    SELECT CASE WHEN p_ok IS TRUE THEN '{}'::text[] ELSE ARRAY[p_que] END;
  $f$;
  CREATE FUNCTION pg_temp.it(p_prod bigint, p_cant int, p_precio numeric DEFAULT 100) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_object('producto_id', p_prod, 'cantidad', p_cant, 'precio_unitario', p_precio);
  $f$;
  CREATE FUNCTION pg_temp.reg(p_prod bigint, p_cant int, p_promo bigint) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_object('producto_id', p_prod, 'cantidad', p_cant, 'precio_unitario', 0,
                              'es_bonificacion', true, 'promocion_id', p_promo);
  $f$;
  -- Producto con p_bolsa sin lote y un lote de 100 por cada restante de p_lotes (a 10, 30, … días).
  CREATE FUNCTION pg_temp.prod(p_precio numeric, p_bolsa int, p_lotes int[] DEFAULT '{}', p_cat text DEFAULT NULL)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE
    v bigint;
    i int;
  BEGIN
    INSERT INTO public.productos (nombre, precio, stock, costo_promedio, costo_real, costo_sin_iva, costo_con_iva, sucursal_id, categoria)
    VALUES ('ZZ k1773 ' || gen_random_uuid(), p_precio,
            p_bolsa + COALESCE((SELECT sum(x) FROM unnest(p_lotes) x), 0), 50, 50, 50, 50, 1, p_cat)
    RETURNING id INTO v;
    FOR i IN 1 .. COALESCE(cardinality(p_lotes), 0) LOOP
      INSERT INTO public.producto_lotes (producto_id, sucursal_id, fecha_vencimiento, cantidad, cantidad_restante, origen)
      VALUES (v, 1, public._tablero_hoy() + 10 + 20 * (i - 1), 100, p_lotes[i], 'manual');
    END LOOP;
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.cli() RETURNS bigint LANGUAGE sql AS $f$
    INSERT INTO public.clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
    VALUES ('ZZ k1773', 'ZZ k1773 ' || gen_random_uuid(), 'calle 1', 1) RETURNING id;
  $f$;
  CREATE FUNCTION pg_temp.alta(p_uid uuid, p_cli bigint, p_items jsonb) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE
    v jsonb;
  BEGIN
    v := pg_temp.como(format('SELECT public.crear_pedido_completo(p_cliente_id => %s, p_total => %s, p_usuario_id => %L, p_items => %L::jsonb)::text',
                             p_cli,
                             (SELECT COALESCE(sum((x->>'cantidad')::numeric * (x->>'precio_unitario')::numeric), 0)
                                FROM jsonb_array_elements(p_items) x),
                             p_uid, p_items), p_uid)::jsonb;
    IF NOT COALESCE((v->>'success')::boolean, false) THEN
      RAISE EXCEPTION 'ENSAYO FALLÓ · el alta de fixture no entró: %', v;
    END IF;
    RETURN (v->>'pedido_id')::bigint;
  END $f$;
  -- La edición como el front: el jsonb de la respuesta, o {"excepcion": "..."} si la RPC tiró.
  CREATE FUNCTION pg_temp.edit(p_uid uuid, p_ped bigint, p_items jsonb) RETURNS jsonb LANGUAGE plpgsql AS $f$
  BEGIN
    RETURN pg_temp.como(format('SELECT public.actualizar_pedido_items(%s, %L::jsonb, %L)::text', p_ped, p_items, p_uid), p_uid)::jsonb;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    PERFORM pg_temp.limpiar();
    RETURN jsonb_build_object('excepcion', SQLSTATE || ': ' || SQLERRM);
  END $f$;
  CREATE FUNCTION pg_temp.ok(p jsonb) RETURNS boolean LANGUAGE sql AS $f$
    SELECT COALESCE((p->>'success')::boolean, false);
  $f$;
  -- La cancelación la hace el admin: NULL si entró, si no el motivo.
  CREATE FUNCTION pg_temp.cancelar(p_ped bigint) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE
    v jsonb;
  BEGIN
    v := pg_temp.como(format('SELECT public.cancelar_pedido_con_stock(%s, %L, %L, NULL)::text',
                             p_ped, 'ensayo k1773', current_setting('ek1773.adm')))::jsonb;
    RETURN CASE WHEN pg_temp.ok(v) THEN NULL ELSE v::text END;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    PERFORM pg_temp.limpiar();
    RETURN SQLSTATE || ': ' || SQLERRM;
  END $f$;
  -- La foto de un producto: stock, lotes (restante, por vencimiento), bolsa, huella de sus
  -- líneas (suma) y si el ledger cierra.
  CREATE FUNCTION pg_temp.foto(p_prod bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT format('stock=%s lotes=[%s] bolsa=%s huella=%s%s', p.stock,
      COALESCE((SELECT string_agg(cantidad_restante::text, ',' ORDER BY fecha_vencimiento, id)
                  FROM public.producto_lotes WHERE producto_id = p_prod), ''),
      p.stock - COALESCE((SELECT sum(cantidad_restante) FROM public.producto_lotes WHERE producto_id = p_prod), 0),
      COALESCE((SELECT sum(pil.cantidad) FROM public.pedido_item_lotes pil
                  JOIN public.producto_lotes l ON l.id = pil.lote_id
                 WHERE l.producto_id = p_prod), 0),
      CASE WHEN (SELECT stock_nuevo FROM public.stock_historico WHERE producto_id = p_prod ORDER BY id DESC LIMIT 1)
                IS DISTINCT FROM p.stock THEN ' LEDGER≠STOCK' ELSE '' END)
      FROM public.productos p WHERE p.id = p_prod;
  $f$;
  CREATE FUNCTION pg_temp.vivos(p_promo bigint) RETURNS int LANGUAGE sql AS $f$
    SELECT COALESCE(sum(bloques_vivos), 0)::int FROM public.promo_ajustes WHERE promocion_id = p_promo AND bloques_vivos > 0;
  $f$;
  -- Los lotes de donde salió el último bloque de la promo, como «posición del lote:cantidad»
  -- (bolsa = 0), en el orden en que lo anota el motor.
  CREATE FUNCTION pg_temp.ultimo_bloque(p_promo bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT COALESCE(string_agg(
             COALESCE((SELECT x.rn::text FROM (SELECT id, row_number() OVER (ORDER BY fecha_vencimiento, id) rn
                                                 FROM public.producto_lotes WHERE producto_id = pa.producto_id) x
                        WHERE x.id = (el->>'lote_id')::bigint), '0') || ':' || (el->>'cantidad'), ',' ORDER BY o), '-')
      FROM (SELECT * FROM public.promo_ajustes WHERE promocion_id = p_promo ORDER BY id DESC LIMIT 1) pa
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(pa.lotes_pendientes, '[]'::jsonb)) WITH ORDINALITY AS t(el, o);
  $f$;
  -- La promo de fracción «10 A dan 2 S» con contenedor C (2 S y 1 C por bloque, o p_k).
  CREATE FUNCTION pg_temp.barra(a bigint, s bigint, c bigint, p_k int DEFAULT 1) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE
    p bigint;
  BEGIN
    INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id,
                                    ajuste_automatico, ajuste_producto_id, unidades_por_bloque, stock_por_bloque,
                                    descripcion_regalo)
    VALUES ('ZZ k1773 barra', 'bonificacion', public._tablero_hoy() - 1, 1, false, s, true, c, 2, p_k, '1 unidad de ensayo')
    RETURNING id INTO p;
    INSERT INTO public.promocion_reglas (promocion_id, clave, valor, sucursal_id)
    VALUES (p, 'cantidad_compra', 10, 1), (p, 'cantidad_bonificacion', 2, 1);
    INSERT INTO public.promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (p, a, 1);
    RETURN p;
  END $f$;

  -- Una RPC de regalo o de cambio de cliente como el admin: el jsonb, o {"excepcion": "..."}.
  CREATE FUNCTION pg_temp.rpc(p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
  BEGIN
    RETURN pg_temp.como(p_sql)::jsonb;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    PERFORM pg_temp.limpiar();
    RETURN jsonb_build_object('excepcion', SQLSTATE || ': ' || SQLERRM);
  END $f$;
  -- k combos de 1 A + 1 B a $ 1.000, repartidos como el server.
  CREATE FUNCTION pg_temp.combo_items(p_combo bigint, p_k int, a bigint, b bigint) RETURNS jsonb LANGUAGE plpgsql AS $f$
  DECLARE
    v_pr jsonb := public._combo_prorrateo(1000 * p_k, jsonb_build_array(
                    jsonb_build_object('producto_id', a, 'cantidad', p_k, 'ref', 800),
                    jsonb_build_object('producto_id', b, 'cantidad', p_k, 'ref', 400)));
  BEGIN
    RETURN jsonb_build_array(
      jsonb_build_object('producto_id', a, 'cantidad', p_k, 'precio_unitario', (v_pr->>a::text)::numeric,
                         'combo_id', p_combo, 'precio_sin_combo_unitario', 800),
      jsonb_build_object('producto_id', b, 'cantidad', p_k, 'precio_unitario', (v_pr->>b::text)::numeric,
                         'combo_id', p_combo, 'precio_sin_combo_unitario', 400));
  END $f$;
  -- Los rechazos que _combo_estado cuenta como posteriores al armado, «producto:cantidad».
  CREATE FUNCTION pg_temp.rechazos(p_ped bigint, p_combo bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT COALESCE(string_agg((x->>'producto_id') || ':' || (x->>'cantidad'), ',' ORDER BY x->>'producto_id'), '-')
      FROM jsonb_array_elements(public._combo_estado(p_ped, 1, p_combo, NULL)->'rechazos') x;
  $f$;

  v_cli := pg_temp.cli();
  v_cli2 := pg_temp.cli();

  -- ============================================================ K1 · combos ===
  v_a := pg_temp.prod(800, 500, '{}', 'ZZ k1773 combos');
  v_b := pg_temp.prod(400, 500, '{}', 'ZZ k1773 combos');
  v_j := pg_temp.como(format('SELECT public.guardar_combo(%L::jsonb)::text', jsonb_build_object(
           'nombre', 'ZZ k1773 combo', 'precio', 1000, 'fecha_inicio', public._tablero_hoy() - 1, 'combina_escalas', false,
           'componentes', jsonb_build_array(jsonb_build_object('cantidad', 1, 'productos', jsonb_build_array(v_a)),
                                            jsonb_build_object('cantidad', 1, 'productos', jsonb_build_array(v_b))))))::jsonb;
  IF NOT pg_temp.ok(v_j) THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · fixture K1: el combo no se creó: %', v_j;
  END IF;
  v_combo := (v_j->>'id')::bigint;
  v_ped := pg_temp.alta(v_enc, v_cli, pg_temp.combo_items(v_combo, 2, v_a, v_b));
  SELECT armado_at INTO v_ts FROM pedido_combos WHERE pedido_id = v_ped AND combo_id = v_combo;
  v_fallas := v_fallas || pg_temp.chk(v_ts > now(),
    format('K1a · el armado tenía que llevar la hora en que se guarda (posterior al now() %s): %s', now(), v_ts));
  -- La salvedad va sobre un pedido en camino (1595-b5), y en la app es otra llamada: el armado fue antes.
  UPDATE pedidos SET estado = 'asignado' WHERE id = v_ped;
  UPDATE pedido_combos SET armado_at = now() - interval '2 minutes' WHERE pedido_id = v_ped;
  SELECT id INTO v_item FROM pedido_items WHERE pedido_id = v_ped AND producto_id = v_b AND combo_id IS NOT NULL;
  v_j := pg_temp.como(format('SELECT public.registrar_salvedad(%s, %s, 1, %L, %L, NULL, true, NULL)::text',
                             v_ped, v_item, 'cliente_rechaza', 'ensayo k1773'), v_enc)::jsonb;
  IF NOT pg_temp.ok(v_j) THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · fixture K1: la salvedad no entró: %', v_j;
  END IF;
  UPDATE salvedades_items SET created_at = now() - interval '1 minute' WHERE pedido_id = v_ped;
  v_fallas := v_fallas || pg_temp.chk(pg_temp.rechazos(v_ped, v_combo) = v_b || ':1',
    'K1c · el rechazo posterior al armado tenía que contar: ' || pg_temp.rechazos(v_ped, v_combo));
  UPDATE salvedades_items SET created_at = (SELECT armado_at FROM pedido_combos WHERE pedido_id = v_ped AND combo_id = v_combo)
   WHERE pedido_id = v_ped;
  v_fallas := v_fallas || pg_temp.chk(pg_temp.rechazos(v_ped, v_combo) = '-',
    'K1b · el rechazo con la misma hora que el armado no tenía que contar como posterior: ' || pg_temp.rechazos(v_ped, v_combo));

  -- ======================================================= K2 · la bolsa negativa ===
  v_a := pg_temp.prod(100, 1000); v_s := pg_temp.prod(100, 100); v_c := pg_temp.prod(100, 4, ARRAY[20]);
  v_promo := pg_temp.barra(v_a, v_s, v_c, 4);
  v_ped := pg_temp.alta(v_enc, v_cli, jsonb_build_array(pg_temp.it(v_a, 10), pg_temp.reg(v_s, 2, v_promo)));
  IF pg_temp.foto(v_c) <> 'stock=20 lotes=[20] bolsa=0 huella=0' OR pg_temp.ultimo_bloque(v_promo) <> '0:4' THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · fixture K2: el bloque tenía que salir entero de la bolsa: % bloque %',
      pg_temp.foto(v_c), pg_temp.ultimo_bloque(v_promo);
  END IF;
  SELECT id INTO v_lote FROM producto_lotes WHERE producto_id = v_c;
  -- Lo que deja el rehacer de la huella: le devolvió 4 al lote (20 → 24) y la bolsa queda en −4.
  UPDATE producto_lotes SET cantidad_restante = 24 WHERE id = v_lote;
  IF to_regprocedure('public._bloques_heredan_lotes_devueltos(bigint,bigint[],bigint,jsonb,jsonb)') IS NOT NULL THEN
    EXECUTE 'SELECT public._bloques_heredan_lotes_devueltos(1, $1, 0, $2, $3)'
      USING ARRAY[v_promo], jsonb_build_object(v_lote::text, 20), jsonb_build_object(v_c::text, -2);
  ELSE
    EXECUTE 'SELECT public._bloques_heredan_lotes_devueltos(1, $1, 0, $2)'
      USING ARRAY[v_promo], jsonb_build_object(v_lote::text, 20);
  END IF;
  v_fallas := v_fallas || pg_temp.chk(pg_temp.foto(v_c) = 'stock=20 lotes=[22] bolsa=-2 huella=0'
                                      AND pg_temp.ultimo_bloque(v_promo) = '0:2,1:2',
    'K2 · con la bolsa en −2 antes de la edición, el helper tenía que devolver sólo 2 (lote 22, bolsa −2, el bloque 2 y 2): '
      || pg_temp.foto(v_c) || ' bloque ' || pg_temp.ultimo_bloque(v_promo));

  -- ======================================================= K3 · el texto ===
  v_v := pg_temp.prod(100, 500, '{}', 'ZZ k1773 venta');
  v_r := pg_temp.prod(100, 500, '{}', 'ZZ k1773 rubro D');
  v_w := pg_temp.prod(50, 500, '{}', 'ZZ k1773 rubro D');
  v_z := pg_temp.prod(5000, 500, '{}', 'ZZ k1773 perfumes');
  INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id)
  VALUES ('ZZ k1773 promo K3', 'bonificacion', public._tablero_hoy() - 1, 1, true, v_r) RETURNING id INTO v_promo;
  INSERT INTO public.promocion_reglas (promocion_id, clave, valor, sucursal_id)
  VALUES (v_promo, 'cantidad_compra', 5, 1), (v_promo, 'cantidad_bonificacion', 2, 1);
  INSERT INTO public.promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_promo, v_v, 1);
  v_ped := pg_temp.alta(v_enc, v_cli, jsonb_build_array(pg_temp.it(v_v, 10), pg_temp.reg(v_w, 4, v_promo)));
  SELECT id INTO v_item FROM pedido_items WHERE pedido_id = v_ped AND es_bonificacion;
  v_j := pg_temp.rpc(format('SELECT public.sustituir_regalo_pedido(%s, %s, 4, %L, NULL, NULL)::text', v_item, v_z, 'ensayo k1773'));
  IF NOT pg_temp.ok(v_j) THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · fixture K3: el admin tenía que poder cambiar W×4 por Z×4: %', v_j;
  END IF;
  v_j := pg_temp.edit(v_enc, v_ped, jsonb_build_array(pg_temp.it(v_v, 5),
           pg_temp.reg(v_w, 2, v_promo) || jsonb_build_object('_cadena',
             (SELECT regalo_cadena_id FROM pedido_items WHERE pedido_id = v_ped AND es_bonificacion))));
  v_fallas := v_fallas || pg_temp.chk(NOT pg_temp.ok(v_j) AND v_j->>'codigo' = 'regalo_sustituto_sobre_tope'
      AND v_j->'errores'->>0 LIKE '%que «' || (SELECT nombre FROM productos WHERE id = v_r)
                                  || '» × 2, lo que da la promo «ZZ k1773 promo K3» con el regalo que tenía cuando se armó el pedido%'
      AND v_j->'errores'->>0 NOT LIKE '%ahora%',
    'K3 · el rechazo no tenía que decir «ahora» y sí el regalo de cuando se armó el pedido: ' || v_j::text);

  -- ================================================ K4 · el regalo borrado ===
  v_v := pg_temp.prod(100, 500, '{}', 'ZZ k1773 venta K4');
  v_x := pg_temp.prod(100, 0, '{}', 'ZZ k1773 rubro X');
  v_y := pg_temp.prod(100, 0, '{}', 'ZZ k1773 rubro Y');
  v_z := pg_temp.prod(50, 0, '{}', 'ZZ k1773 perfumes K4');
  -- Un regalo que no mueve stock cuenta en sueltas: el sustituto de otro rubro dice su bulto (promos-B1).
  UPDATE productos SET unidades_por_bulto = 1 WHERE id IN (v_x, v_y, v_z);
  INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id)
  VALUES ('ZZ k1773 promo K4', 'bonificacion', public._tablero_hoy() - 1, 1, false, v_x) RETURNING id INTO v_promo;
  INSERT INTO public.promocion_reglas (promocion_id, clave, valor, sucursal_id)
  VALUES (v_promo, 'cantidad_compra', 5, 1), (v_promo, 'cantidad_bonificacion', 2, 1);
  INSERT INTO public.promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_promo, v_v, 1);
  v_ped := pg_temp.alta(v_enc, v_cli, jsonb_build_array(pg_temp.it(v_v, 10), pg_temp.reg(v_x, 4, v_promo)));
  UPDATE promociones SET producto_regalo_id = v_y WHERE id = v_promo;
  v_j := pg_temp.edit(v_adm, v_ped, jsonb_build_array(pg_temp.it(v_v, 10), pg_temp.reg(v_y, 4, v_promo)));
  IF NOT pg_temp.ok(v_j) THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · fixture K4: el admin tenía que poder pasar el regalo a Y×4: %', v_j;
  END IF;
  SELECT id INTO v_item FROM pedido_items WHERE pedido_id = v_ped AND es_bonificacion;
  v_j := pg_temp.rpc(format('SELECT public.sustituir_regalo_pedido(%s, %s, 4, %L, NULL, NULL)::text', v_item, v_z, 'ensayo k1773'));
  IF NOT pg_temp.ok(v_j) THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · fixture K4: el admin tenía que poder cambiar Y×4 por Z×4: %', v_j;
  END IF;
  BEGIN
    DELETE FROM productos WHERE id = v_x;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · fixture K4: X tenía que poder borrarse (sin historial): %', SQLERRM;
  END;
  v_j := pg_temp.edit(v_enc, v_ped, jsonb_build_array(pg_temp.it(v_v, 5),
           pg_temp.reg(v_y, 2, v_promo) || jsonb_build_object('_cadena',
             (SELECT regalo_cadena_id FROM pedido_items WHERE pedido_id = v_ped AND es_bonificacion))));
  v_fallas := v_fallas || pg_temp.chk(pg_temp.ok(v_j)
      AND (SELECT string_agg(producto_id || ':' || cantidad, ',') FROM pedido_items WHERE pedido_id = v_ped AND es_bonificacion)
          = v_z || ':2',
    'K4 · con el regalo de la promo borrado, Z×2 ($ 100) no pasa de X×2 ($ 200) y tenía que entrar: ' || v_j::text);

  -- ============================================== K5 · los otros que rehacen la huella ===
  -- K5a · el cambio de cliente.
  v_a := pg_temp.prod(100, 1000); v_s := pg_temp.prod(100, 100); v_c := pg_temp.prod(100, 0, ARRAY[5]);
  v_promo := pg_temp.barra(v_a, v_s, v_c);
  v_items := jsonb_build_array(pg_temp.it(v_a, 10), pg_temp.reg(v_s, 2, v_promo), pg_temp.it(v_c, 1));
  v_ped := pg_temp.alta(v_enc, v_cli, v_items);
  IF pg_temp.foto(v_c) <> 'stock=3 lotes=[3] bolsa=0 huella=1' THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · fixture K5a: %', pg_temp.foto(v_c);
  END IF;
  v_j := pg_temp.rpc(format('SELECT public.cambiar_cliente_pedido(%s, %s, %L, %L::jsonb, %s)::text',
                            v_ped, v_cli2, current_setting('ek1773.adm'), v_items, 1100));
  v_fallas := v_fallas || pg_temp.chk(pg_temp.ok(v_j) AND pg_temp.foto(v_c) = 'stock=3 lotes=[3] bolsa=0 huella=1'
                                      AND pg_temp.vivos(v_promo) = 1,
    'K5a · el cambio de cliente tenía que dejar C 3, lote 3, bolsa 0, huella 1: ' || v_j::text || ' ' || pg_temp.foto(v_c));
  v_t := pg_temp.cancelar((v_j->>'nuevo_pedido_id')::bigint);
  v_fallas := v_fallas || pg_temp.chk(v_t IS NULL AND pg_temp.foto(v_c) = 'stock=5 lotes=[5] bolsa=0 huella=0' AND pg_temp.vivos(v_promo) = 0,
    'K5a · cancelar el pedido nuevo tenía que dejar C 5 en el lote: ' || COALESCE(v_t, '') || ' ' || pg_temp.foto(v_c));

  -- K5b · la sustitución por otro sabor de la misma barra.
  v_a := pg_temp.prod(100, 1000); v_s := pg_temp.prod(100, 100); v_s2 := pg_temp.prod(100, 100); v_c := pg_temp.prod(100, 0, ARRAY[5]);
  v_promo := pg_temp.barra(v_a, v_s, v_c);
  -- La barra de S2 descuenta del mismo contenedor C (como R1 del ensayo de B19).
  INSERT INTO promo_acumuladores (promocion_id, producto_regalo_id, ajuste_producto_id, usos_pendientes, sucursal_id)
  VALUES (v_promo, v_s2, v_c, 0, 1);
  -- El sustituto que nombra el contenedor de su barra cuenta con el bulto de ese contenedor (promos-B1).
  UPDATE productos SET unidades_por_bulto = 2 WHERE id = v_c;
  v_ped := pg_temp.alta(v_enc, v_cli, jsonb_build_array(pg_temp.it(v_a, 10), pg_temp.reg(v_s, 2, v_promo), pg_temp.it(v_c, 1)));
  SELECT id INTO v_item FROM pedido_items WHERE pedido_id = v_ped AND es_bonificacion;
  v_j := pg_temp.rpc(format('SELECT public.sustituir_regalo_pedido(%s, %s, 2, %L, %s, NULL)::text', v_item, v_s2, 'ensayo k1773', v_c));
  v_fallas := v_fallas || pg_temp.chk(pg_temp.ok(v_j) AND pg_temp.foto(v_c) = 'stock=3 lotes=[3] bolsa=0 huella=1'
                                      AND pg_temp.vivos(v_promo) = 1,
    'K5b · sustituir S×2 por S2×2 tenía que dejar C 3, lote 3, bolsa 0, huella 1: ' || v_j::text || ' ' || pg_temp.foto(v_c));
  v_t := pg_temp.cancelar(v_ped);
  v_fallas := v_fallas || pg_temp.chk(v_t IS NULL AND pg_temp.foto(v_c) = 'stock=5 lotes=[5] bolsa=0 huella=0' AND pg_temp.vivos(v_promo) = 0,
    'K5b · cancelar tenía que dejar C 5 en el lote: ' || COALESCE(v_t, '') || ' ' || pg_temp.foto(v_c));

  -- K5c · el reparto en dos sabores.
  v_a := pg_temp.prod(100, 1000); v_s := pg_temp.prod(100, 100); v_s2 := pg_temp.prod(100, 100); v_c := pg_temp.prod(100, 0, ARRAY[5]);
  v_promo := pg_temp.barra(v_a, v_s, v_c);
  -- La barra de S2 descuenta del mismo contenedor C (como R1 del ensayo de B19).
  INSERT INTO promo_acumuladores (promocion_id, producto_regalo_id, ajuste_producto_id, usos_pendientes, sucursal_id)
  VALUES (v_promo, v_s2, v_c, 0, 1);
  v_ped := pg_temp.alta(v_enc, v_cli, jsonb_build_array(pg_temp.it(v_a, 20), pg_temp.reg(v_s, 4, v_promo), pg_temp.it(v_c, 1)));
  IF pg_temp.foto(v_c) <> 'stock=2 lotes=[2] bolsa=0 huella=1' THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · fixture K5c: %', pg_temp.foto(v_c);
  END IF;
  SELECT id INTO v_item FROM pedido_items WHERE pedido_id = v_ped AND es_bonificacion;
  v_j := pg_temp.rpc(format('SELECT public.dividir_regalo_pedido(%s, %L::jsonb, %L, NULL)::text', v_item,
           jsonb_build_array(jsonb_build_object('producto_id', v_s, 'cantidad', 2), jsonb_build_object('producto_id', v_s2, 'cantidad', 2)),
           'ensayo k1773'));
  v_fallas := v_fallas || pg_temp.chk(pg_temp.ok(v_j) AND pg_temp.foto(v_c) = 'stock=2 lotes=[2] bolsa=0 huella=1'
                                      AND pg_temp.vivos(v_promo) = 2,
    'K5c · repartir S×4 en S×2 + S2×2 tenía que dejar C 2, lote 2, bolsa 0, huella 1: ' || v_j::text || ' ' || pg_temp.foto(v_c));
  v_t := pg_temp.cancelar(v_ped);
  v_fallas := v_fallas || pg_temp.chk(v_t IS NULL AND pg_temp.foto(v_c) = 'stock=5 lotes=[5] bolsa=0 huella=0' AND pg_temp.vivos(v_promo) = 0,
    'K5c · cancelar tenía que dejar C 5 en el lote: ' || COALESCE(v_t, '') || ' ' || pg_temp.foto(v_c));

  -- K5d y K5e · el regalo que mueve stock (R) es el contenedor de la barra de otra promo.
  FOR v_t IN SELECT unnest(ARRAY['K5d', 'K5e']) LOOP
    v_a := pg_temp.prod(100, 1000); v_s := pg_temp.prod(100, 100); v_v := pg_temp.prod(100, 1000);
    v_w := pg_temp.prod(100, 100, '{}', 'ZZ k1773 rubro R'); v_r := pg_temp.prod(100, 0, ARRAY[5], 'ZZ k1773 rubro R');
    v_promo := pg_temp.barra(v_a, v_s, v_r);
    INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id)
    VALUES ('ZZ k1773 promo M', 'bonificacion', public._tablero_hoy() - 1, 1, true, v_r) RETURNING id INTO v_promo2;
    INSERT INTO public.promocion_reglas (promocion_id, clave, valor, sucursal_id)
    VALUES (v_promo2, 'cantidad_compra', 5, 1), (v_promo2, 'cantidad_bonificacion', 2, 1);
    INSERT INTO public.promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_promo2, v_v, 1);
    v_ped := pg_temp.alta(v_enc, v_cli, jsonb_build_array(pg_temp.it(v_v, 5), pg_temp.reg(v_r, 2, v_promo2),
                                                          pg_temp.it(v_a, 10), pg_temp.reg(v_s, 2, v_promo)));
    IF pg_temp.foto(v_r) <> 'stock=2 lotes=[2] bolsa=0 huella=2' THEN
      RAISE EXCEPTION 'ENSAYO FALLÓ · fixture %: %', v_t, pg_temp.foto(v_r);
    END IF;
    SELECT id INTO v_item FROM pedido_items WHERE pedido_id = v_ped AND es_bonificacion AND promocion_id = v_promo2;
    IF v_t = 'K5d' THEN
      v_j := pg_temp.rpc(format('SELECT public.sustituir_regalo_pedido(%s, %s, 2, %L, NULL, NULL)::text', v_item, v_w, 'ensayo k1773'));
      v_fallas := v_fallas || pg_temp.chk(pg_temp.ok(v_j) AND pg_temp.foto(v_r) = 'stock=4 lotes=[4] bolsa=0 huella=0'
                                          AND pg_temp.vivos(v_promo) = 1,
        'K5d · sustituir R×2 por W×2 tenía que dejar R 4 en el lote, bolsa 0: ' || v_j::text || ' ' || pg_temp.foto(v_r));
    ELSE
      v_j := pg_temp.rpc(format('SELECT public.dividir_regalo_pedido(%s, %L::jsonb, %L, NULL)::text', v_item,
               jsonb_build_array(jsonb_build_object('producto_id', v_r, 'cantidad', 1), jsonb_build_object('producto_id', v_w, 'cantidad', 1)),
               'ensayo k1773'));
      v_fallas := v_fallas || pg_temp.chk(pg_temp.ok(v_j) AND pg_temp.foto(v_r) = 'stock=3 lotes=[3] bolsa=0 huella=1'
                                          AND pg_temp.vivos(v_promo) = 1,
        'K5e · repartir R×2 en R×1 + W×1 tenía que dejar R 3 en el lote, bolsa 0, huella 1: ' || v_j::text || ' ' || pg_temp.foto(v_r));
    END IF;
    v_j := to_jsonb(pg_temp.cancelar(v_ped));
    v_fallas := v_fallas || pg_temp.chk(v_j IS NULL AND pg_temp.foto(v_r) = 'stock=5 lotes=[5] bolsa=0 huella=0'
                                        AND pg_temp.vivos(v_promo) = 0,
      v_t || ' · cancelar tenía que dejar R 5 en el lote: ' || COALESCE(v_j::text, '') || ' ' || pg_temp.foto(v_r));
  END LOOP;

  -- ------------------------------------------------------------- veredicto ---
  SET CONSTRAINTS ALL IMMEDIATE;
  IF cardinality(v_fallas) = 0 THEN
    RAISE EXCEPTION 'ENSAYO OK · restos del núcleo #1773 (K1a K1b K1c K2 K3 K4 K5a K5b K5c K5d K5e)';
  END IF;
  RAISE EXCEPTION E'ENSAYO FALLÓ · %', array_to_string(v_fallas, E'\n  · ');
END
$ensayo$;
