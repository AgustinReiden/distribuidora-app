-- Ensayo: regalar más que lo que da la promo, sin cambiar el producto (pedido del dueño del
-- 30/12). Sin migración: la pantalla empezó a usar `sustituir_regalo_pedido` con el MISMO
-- producto y otra cantidad, y este ensayo fija lo que el server ya hacía.
--
-- F · promo de fracción (cada 2 V, 1 botella de R; fardo de 6): pedido V×10 + R×5.
--   F1 · el encargado no puede subirlo a 10 (decisión del dueño del 16/11), y no cambia nada.
--   F2 · el admin sí: R×10 con corte 5, y la barra mueve sólo la diferencia (5 → 10: un fardo).
--   F3 · el que edita después sin tocar la venta lo conserva: el admin y el encargado.
--   F4 · el admin sube la venta a V×12: el regalo acompaña (R×12, corte 6).
--   F5 · el regalo ya aumentado no se reparte en sabores: se rechaza con el motivo. Vuelto a lo
--     que da la promo, sí.
--   F6 · cancelar devuelve todo: el stock y las barras quedan como antes del pedido.
-- R · el camino que sí: R×5 se reparte en R×3 + O×2 y después se sube cada parte (R×6 + O×4). La
--     edición sin tocar la venta las conserva, y cancelar devuelve todo.
-- C · un regalo ya cambiado (R→O) se aumenta igual, y volver a R tampoco se pierde al editar.
-- S · promo que mueve stock: V×10 + R×5 → R×10 baja 5 más de R; más que el stock se rechaza;
--     cancelar lo devuelve.
-- A1 · ningún check de auditoria_integridad() suma violaciones.
--
-- Corre contra una base con el schema de prod SIN dejar rastro (salvo valores de secuencia): un
-- único DO que termina SIEMPRE en una excepción. Veredicto: 'ENSAYO OK' o 'ENSAYO FALLÓ …'.
DO $ensayo$
DECLARE
  v_suc bigint; v_adm uuid; v_enc uuid := gen_random_uuid(); v_cli bigint;
  vv bigint; r bigint; o bigint; v_promo bigint; v_x bigint;
  v_res text; v_antes jsonb; v_checks jsonb; k text; v_fallas text[] := '{}';
BEGIN
  SET LOCAL lock_timeout = '5s';
  SELECT us.sucursal_id, us.usuario_id INTO v_suc, v_adm
    FROM usuario_sucursales us
    JOIN perfiles pf ON pf.id = us.usuario_id AND pf.activo AND pf.rol = 'admin'
    JOIN sucursales su ON su.id = us.sucursal_id AND su.activa
   ORDER BY us.sucursal_id, us.usuario_id LIMIT 1;
  IF v_adm IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · sin fixtures: hace falta un admin activo de una sucursal activa';
  END IF;
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES (v_enc, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
          'demas-' || v_enc || '@ensayo.invalid', jsonb_build_object('rol', 'encargado', 'sucursal_id', v_suc),
          jsonb_build_object('nombre', 'ZZ ensayo de más'), now(), now());
  PERFORM set_config('zdemas.suc', v_suc::text, true);
  PERFORM set_config('app.omitir_minimo_pedido', '1', true);
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES ('ZZ ensayo de más', 'ZZ ensayo de más', 'calle 1', v_suc) RETURNING id INTO v_cli;
  SELECT jsonb_object_agg(x->>'id', (x->>'violaciones')::bigint) INTO v_antes
    FROM jsonb_array_elements(public.auditoria_integridad()->'checks') x;

  CREATE FUNCTION pg_temp.como(p uuid) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', current_setting('zdemas.suc'))::text, true);
  END $f$;
  CREATE FUNCTION pg_temp.limpiar() RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('app.stock_origen', '', true), set_config('app.stock_ref_tipo', '', true),
            set_config('app.stock_ref_id', '', true), set_config('app.stock_user_id', '', true),
            set_config('app.stock_pedido_item_id', '', true);
  END $f$;
  CREATE FUNCTION pg_temp.prod() RETURNS bigint LANGUAGE sql AS $f$
    INSERT INTO productos (nombre, precio, stock, costo_promedio, costo_real, costo_sin_iva, costo_con_iva,
                           sucursal_id, categoria, unidades_por_bulto)
    VALUES ('ZZ ensayo de más ' || gen_random_uuid(), 100, 200, 60, 60, 60, 60,
            current_setting('zdemas.suc')::bigint, 'ZZ ensayo de más', 6) RETURNING id;
  $f$;
  CREATE FUNCTION pg_temp.items(vv bigint, nv int, r bigint, nr int, pr bigint) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_array(
      jsonb_build_object('producto_id', vv, 'cantidad', nv, 'precio_unitario', 100),
      jsonb_build_object('producto_id', r, 'cantidad', nr, 'precio_unitario', 0, 'es_bonificacion', true,
                         'promocion_id', pr, 'descripcion_regalo', '1 botella de ensayo'));
  $f$;
  CREATE FUNCTION pg_temp.editar(p bigint, u uuid, p_items jsonb) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v jsonb;
  BEGIN
    PERFORM pg_temp.como(u);
    v := public.actualizar_pedido_items(p, p_items, u, NULL, NULL);
    PERFORM pg_temp.limpiar();
    RETURN CASE WHEN COALESCE((v->>'success')::boolean, false) THEN 'ok' ELSE v::text END;
  END $f$;
  CREATE FUNCTION pg_temp.regalar(p bigint, u uuid, prod bigint, n int) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v jsonb;
  BEGIN
    PERFORM pg_temp.como(u);
    v := public.sustituir_regalo_pedido((SELECT id FROM pedido_items WHERE pedido_id = p AND es_bonificacion
                                          ORDER BY producto_id = prod DESC LIMIT 1),
                                        prod, n, 'cliente nuevo', NULL, gen_random_uuid());
    PERFORM pg_temp.limpiar();
    RETURN CASE WHEN COALESCE((v->>'success')::boolean, false) THEN 'ok' ELSE v->>'error' END;
  END $f$;
  CREATE FUNCTION pg_temp.repartir(p bigint, u uuid, partes jsonb) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v jsonb;
  BEGIN
    PERFORM pg_temp.como(u);
    v := public.dividir_regalo_pedido((SELECT id FROM pedido_items WHERE pedido_id = p AND es_bonificacion),
                                      partes, 'dos sabores', gen_random_uuid());
    PERFORM pg_temp.limpiar();
    RETURN CASE WHEN COALESCE((v->>'success')::boolean, false) THEN 'ok' ELSE v->>'error' END;
  END $f$;
  -- 'R×cant/corte… | stock de R, barra de R'
  -- Función VOLATILE a propósito: una subconsulta suelta en el mismo comando que cambia el pedido
  -- ve lo de antes de cambiarlo.
  CREATE FUNCTION pg_temp.foto(p bigint, pr bigint, r bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT (SELECT string_agg(format('%s×%s/%s', CASE WHEN producto_id = r THEN 'R' ELSE 'O' END, cantidad, regalo_corte), ' ' ORDER BY id)
              FROM pedido_items WHERE pedido_id = p AND es_bonificacion)
        || format(' | stock %s barra %s', (SELECT stock FROM productos WHERE id = r),
                  (SELECT usos_pendientes::int FROM promociones WHERE id = pr));
  $f$;
  CREATE FUNCTION pg_temp.es(p_caso text, p_dio text, p_va text) RETURNS text[] LANGUAGE sql AS $f$
    SELECT CASE WHEN p_dio IS NOT DISTINCT FROM p_va THEN '{}'::text[]
                ELSE ARRAY[format('%s: dio «%s» y va «%s»', p_caso, left(p_dio, 260), p_va)] END;
  $f$;

  -- ===================================================================== F ===
  vv := pg_temp.prod(); r := pg_temp.prod(); o := pg_temp.prod();
  INSERT INTO promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id,
                           ajuste_automatico, ajuste_producto_id, unidades_por_bloque, stock_por_bloque, descripcion_regalo)
  VALUES ('ZZ ensayo de más F', 'bonificacion', public._tablero_hoy() - 1, v_suc, false, r, true, r, 6, 1, '1 botella de ensayo')
  RETURNING id INTO v_promo;
  INSERT INTO promocion_reglas (promocion_id, clave, valor, sucursal_id)
  VALUES (v_promo, 'cantidad_compra', 2, v_suc), (v_promo, 'cantidad_bonificacion', 1, v_suc);
  INSERT INTO promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_promo, vv, v_suc);
  PERFORM pg_temp.como(v_adm);
  v_x := (public.crear_pedido_completo(v_cli, 1000, v_adm, pg_temp.items(vv, 10, r, 5, v_promo), 'ensayo')->>'pedido_id')::bigint;
  PERFORM pg_temp.limpiar();
  v_fallas := v_fallas || pg_temp.es('F0', pg_temp.foto(v_x, v_promo, r), 'R×5/5 | stock 200 barra 5');

  v_res := pg_temp.regalar(v_x, v_enc, r, 10);
  IF v_res NOT LIKE '%Para dar más, lo tiene que cambiar un admin.' THEN
    v_fallas := v_fallas || format('F1 el encargado: %s', v_res);
  END IF;
  v_fallas := v_fallas || pg_temp.es('F1', pg_temp.foto(v_x, v_promo, r), 'R×5/5 | stock 200 barra 5');

  v_fallas := v_fallas || pg_temp.es('F2', pg_temp.regalar(v_x, v_adm, r, 10), 'ok')
                       || pg_temp.es('F2', pg_temp.foto(v_x, v_promo, r), 'R×10/5 | stock 199 barra 4');
  v_fallas := v_fallas || pg_temp.es('F3 admin', pg_temp.editar(v_x, v_adm, pg_temp.items(vv, 10, r, 5, v_promo)), 'ok')
                       || pg_temp.es('F3 admin', pg_temp.foto(v_x, v_promo, r), 'R×10/5 | stock 199 barra 4');
  v_fallas := v_fallas || pg_temp.es('F3 encargado', pg_temp.editar(v_x, v_enc, pg_temp.items(vv, 10, r, 5, v_promo)), 'ok')
                       || pg_temp.es('F3 encargado', pg_temp.foto(v_x, v_promo, r), 'R×10/5 | stock 199 barra 4');
  v_fallas := v_fallas || pg_temp.es('F4', pg_temp.editar(v_x, v_adm, pg_temp.items(vv, 12, r, 6, v_promo)), 'ok')
                       || pg_temp.es('F4', pg_temp.foto(v_x, v_promo, r), 'R×12/6 | stock 198 barra 0');

  v_res := pg_temp.repartir(v_x, v_adm, jsonb_build_array(jsonb_build_object('producto_id', r, 'cantidad', 7),
                                                          jsonb_build_object('producto_id', o, 'cantidad', 5)));
  IF v_res NOT LIKE '%repartilo antes de cambiarlo%' THEN v_fallas := v_fallas || format('F5: %s', v_res); END IF;
  -- Es lo que la pantalla le dice que haga: volver a lo que da la promo y repartir.
  v_fallas := v_fallas || pg_temp.es('F5 vuelve', pg_temp.regalar(v_x, v_adm, r, 6), 'ok')
    || pg_temp.es('F5 reparte', pg_temp.repartir(v_x, v_adm, jsonb_build_array(jsonb_build_object('producto_id', r, 'cantidad', 4),
                                                                              jsonb_build_object('producto_id', o, 'cantidad', 2))), 'ok')
    || pg_temp.es('F5 quedó', pg_temp.foto(v_x, v_promo, r), 'R×4/4 O×2/2 | stock 200 barra 4');

  PERFORM pg_temp.como(v_adm);
  PERFORM public.cancelar_pedido_con_stock(v_x, 'ensayo', v_adm);
  PERFORM pg_temp.limpiar();
  IF (SELECT stock FROM productos WHERE id = r) <> 200 OR (SELECT stock FROM productos WHERE id = o) <> 200
     OR (SELECT stock FROM productos WHERE id = vv) <> 200
     OR (SELECT usos_pendientes FROM promociones WHERE id = v_promo) <> 0
     OR EXISTS (SELECT 1 FROM promo_acumuladores WHERE promocion_id = v_promo AND usos_pendientes <> 0) THEN
    v_fallas := v_fallas || format('F6 cancelar dejó %s', pg_temp.foto(v_x, v_promo, r));
  END IF;

  -- ===================================================================== R ===
  PERFORM pg_temp.como(v_adm);
  v_x := (public.crear_pedido_completo(v_cli, 1000, v_adm, pg_temp.items(vv, 10, r, 5, v_promo), 'ensayo')->>'pedido_id')::bigint;
  PERFORM pg_temp.limpiar();
  v_fallas := v_fallas
    || pg_temp.es('R reparte', pg_temp.repartir(v_x, v_adm, jsonb_build_array(
         jsonb_build_object('producto_id', r, 'cantidad', 3), jsonb_build_object('producto_id', o, 'cantidad', 2))), 'ok')
    || pg_temp.es('R sube R', pg_temp.regalar(v_x, v_adm, r, 6), 'ok')
    || pg_temp.es('R sube O', pg_temp.regalar(v_x, v_adm, o, 4), 'ok')
    || pg_temp.es('R', pg_temp.foto(v_x, v_promo, r), 'R×6/3 O×4/2 | stock 199 barra 0');
  -- La pantalla manda cada parte en la unidad de la promo (`cantidadBaseDeLinea`): R×3 y O×2.
  v_res := pg_temp.editar(v_x, v_adm, pg_temp.items(vv, 10, r, 3, v_promo)
             || jsonb_build_array(pg_temp.items(vv, 10, o, 2, v_promo)->1));
  v_fallas := v_fallas || pg_temp.es('R edita', v_res, 'ok')
                       || pg_temp.es('R edita', pg_temp.foto(v_x, v_promo, r), 'R×6/3 O×4/2 | stock 199 barra 0');
  PERFORM pg_temp.como(v_adm);
  PERFORM public.cancelar_pedido_con_stock(v_x, 'ensayo', v_adm);
  PERFORM pg_temp.limpiar();
  IF (SELECT stock FROM productos WHERE id = r) <> 200 OR (SELECT stock FROM productos WHERE id = o) <> 200
     OR (SELECT usos_pendientes FROM promociones WHERE id = v_promo) <> 0
     OR EXISTS (SELECT 1 FROM promo_acumuladores WHERE promocion_id = v_promo AND usos_pendientes <> 0) THEN
    v_fallas := v_fallas || format('R cancelar dejó %s', pg_temp.foto(v_x, v_promo, r));
  END IF;

  -- ===================================================================== C ===
  PERFORM pg_temp.como(v_adm);
  v_x := (public.crear_pedido_completo(v_cli, 1000, v_adm, pg_temp.items(vv, 10, r, 5, v_promo), 'ensayo')->>'pedido_id')::bigint;
  PERFORM pg_temp.limpiar();
  v_fallas := v_fallas || pg_temp.es('C cambia', pg_temp.regalar(v_x, v_adm, o, 5), 'ok')
                       || pg_temp.es('C sube', pg_temp.regalar(v_x, v_adm, o, 10), 'ok')
                       || pg_temp.es('C edita', pg_temp.editar(v_x, v_adm, pg_temp.items(vv, 10, r, 5, v_promo)), 'ok')
                       || pg_temp.es('C', pg_temp.foto(v_x, v_promo, r), 'O×10/5 | stock 200 barra 0');
  -- Y de nuevo a R: la edición viaja con la raíz (R) y no deshace el último cambio.
  v_fallas := v_fallas || pg_temp.es('C vuelve a R', pg_temp.regalar(v_x, v_adm, r, 10), 'ok')
                       || pg_temp.es('C edita R', pg_temp.editar(v_x, v_adm, pg_temp.items(vv, 10, r, 5, v_promo)), 'ok')
                       || pg_temp.es('C R', pg_temp.foto(v_x, v_promo, r), 'R×10/5 | stock 199 barra 4');
  PERFORM pg_temp.como(v_adm);
  PERFORM public.cancelar_pedido_con_stock(v_x, 'ensayo', v_adm);
  PERFORM pg_temp.limpiar();
  IF (SELECT stock FROM productos WHERE id = r) <> 200 OR (SELECT stock FROM productos WHERE id = o) <> 200
     OR (SELECT usos_pendientes FROM promociones WHERE id = v_promo) <> 0
     OR EXISTS (SELECT 1 FROM promo_acumuladores WHERE promocion_id = v_promo AND usos_pendientes <> 0) THEN
    v_fallas := v_fallas || format('C cancelar dejó %s', pg_temp.foto(v_x, v_promo, r));
  END IF;

  -- ===================================================================== S ===
  vv := pg_temp.prod(); r := pg_temp.prod();
  INSERT INTO promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id)
  VALUES ('ZZ ensayo de más S', 'bonificacion', public._tablero_hoy() - 1, v_suc, true, r) RETURNING id INTO v_promo;
  INSERT INTO promocion_reglas (promocion_id, clave, valor, sucursal_id)
  VALUES (v_promo, 'cantidad_compra', 2, v_suc), (v_promo, 'cantidad_bonificacion', 1, v_suc);
  INSERT INTO promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (v_promo, vv, v_suc);
  PERFORM pg_temp.como(v_adm);
  v_x := (public.crear_pedido_completo(v_cli, 1000, v_adm, pg_temp.items(vv, 10, r, 5, v_promo), 'ensayo')->>'pedido_id')::bigint;
  PERFORM pg_temp.limpiar();
  v_res := pg_temp.regalar(v_x, v_adm, r, 201);
  IF v_res NOT LIKE 'Stock insuficiente%(200 disponible)' THEN
    v_fallas := v_fallas || format('S pasarse del stock: %s', v_res);
  END IF;
  v_fallas := v_fallas || pg_temp.es('S', pg_temp.regalar(v_x, v_adm, r, 10), 'ok')
                       || pg_temp.es('S', pg_temp.foto(v_x, v_promo, r), 'R×10/5 | stock 190 barra 10');
  PERFORM pg_temp.como(v_adm);
  PERFORM public.cancelar_pedido_con_stock(v_x, 'ensayo', v_adm);
  PERFORM pg_temp.limpiar();
  IF (SELECT stock FROM productos WHERE id = r) <> 200 OR (SELECT usos_pendientes FROM promociones WHERE id = v_promo) <> 0 THEN
    v_fallas := v_fallas || format('S cancelar dejó %s', pg_temp.foto(v_x, v_promo, r));
  END IF;

  -- ==================================================================== A1 ===
  PERFORM set_config('request.jwt.claims', '', true);
  SELECT jsonb_object_agg(x->>'id', (x->>'violaciones')::bigint) INTO v_checks
    FROM jsonb_array_elements(public.auditoria_integridad()->'checks') x;
  FOR k IN SELECT jsonb_object_keys(v_checks) LOOP
    IF (v_checks->>k)::bigint > COALESCE((v_antes->>k)::bigint, 0) THEN
      v_fallas := v_fallas || format('A1 %s pasó de %s a %s', k, v_antes->>k, v_checks->>k);
    END IF;
  END LOOP;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · %', array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION 'ENSAYO OK';
END $ensayo$;
