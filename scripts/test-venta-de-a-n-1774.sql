-- Ensayo de las migraciones 588 y 589 (#1774): vender un producto de a N.
--
--   P1 · Alta de un encargado con 6 de A (de a 3): pasa.
--   P2 · Alta de un encargado con 4 de A: se rechaza al confirmar con el motivo
--        '"ZZ ensayo 1774 A" se vende de a 3 unidades (se cargaron 4)'.
--   P3 · Combo A×2 + B×1 y 4 de A sueltas: A suma 6 y pasa (cada línea sola no es múltiplo).
--   P4 · Vale blanco de un encargado con 4 de A: pasa (D2).
--   P5 · Alta de un admin con 4 de A: pasa (D2).
--   P6 · Edición no retroactiva: un pedido con 6 de A, y A pasa a ser de a 4. Editarlo sumando
--        otro producto sin tocar A pasa; llevar A a 7 se rechaza; a 8 pasa.
--   P7 · Salvedad de 1 de A sobre 6: A queda en 5 y pasa (app.omitir_minimo_venta).
--   D1 · Un mínimo de 4 con paso 3 lo rechaza el CHECK productos_minimo_multiplo_del_paso;
--        mínimo 6 con paso 3 entra; paso 1 o 0 no entra (de a 1 es NULL).
--   X1 · actualizar_venta_de_a_masivo: con un producto del rubro de mínimo 4, paso 3 no aplica
--        nada y nombra el producto; paso 2 aplica a los dos; 0 lo quita.
--   X2 · actualizar_minimo_venta_masivo: mínimo 4 en un rubro con un producto de a 3 no aplica
--        nada y lo nombra; mínimo 6 aplica.
--   T1 · El trigger es un constraint trigger diferido con su WHEN de bonificación, su función es
--        DEFINER, termina el search_path en pg_temp y no tiene EXECUTE para anon ni authenticated;
--        la RPC masiva la ejecuta authenticated y no anon.
--
-- Un único DO que termina siempre en una excepción (no deja rastro salvo secuencias). Cada alta o
-- edición se confirma en su propio bloque (SET CONSTRAINTS ALL IMMEDIATE): si un trigger diferido la
-- rechaza, el bloque la deshace entera, como el COMMIT real. Sin las migraciones da ENSAYO FALLÓ.
--
-- Fixtures: una sucursal activa con un admin y un encargado activos (la semilla de CI los tiene).

CREATE OR REPLACE FUNCTION pg_temp.ola2_estado_pedido(p_ped bigint, p_estado text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER AS $ola2$
DECLARE
  v_prev   text;
  v_claims text := current_setting('request.jwt.claims', true);
BEGIN
  SELECT estado INTO v_prev FROM public.pedidos WHERE id = p_ped;
  IF v_prev IS DISTINCT FROM p_estado THEN
    PERFORM set_config('request.jwt.claims', '', true);
    UPDATE public.pedidos SET estado = p_estado WHERE id = p_ped;
    PERFORM set_config('request.jwt.claims', COALESCE(v_claims, ''), true);
  END IF;
  RETURN v_prev;
END
$ola2$;

CREATE OR REPLACE FUNCTION pg_temp.t_como(p_uid uuid, p_suc bigint)
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.t_producto(p_suc bigint, p_nombre text)
RETURNS bigint LANGUAGE sql AS $fn$
  INSERT INTO public.productos (nombre, precio, stock, costo_promedio, condicion_iva, porcentaje_iva, sucursal_id)
  VALUES (p_nombre, 2000, 500, 1200, 'gravado', 21, p_suc)
  RETURNING id;
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.t_reset()
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  PERFORM set_config('app.stock_origen', '', true);
  PERFORM set_config('app.stock_ref_tipo', '', true);
  PERFORM set_config('app.stock_ref_id', '', true);
  PERFORM set_config('app.stock_user_id', '', true);
  PERFORM set_config('app.stock_pedido_item_id', '', true);
  PERFORM set_config('app.omitir_minimo_venta', '', true);
  PERFORM set_config('app.minimo_venta_previo', '', true);
END
$fn$;

-- Lo que haría el COMMIT con los triggers diferidos.
CREATE OR REPLACE FUNCTION pg_temp.t_confirmar()
RETURNS void LANGUAGE plpgsql AS $fn$
BEGIN
  SET CONSTRAINTS ALL IMMEDIATE;
  SET CONSTRAINTS ALL DEFERRED;
END
$fn$;

-- El alta, confirmada, como p_uid. 'ok:<id>', 'rechazo:<json>' o 'error:<mensaje>'.
CREATE OR REPLACE FUNCTION pg_temp.t_alta(p_cli bigint, p_uid uuid, p_suc bigint, p_items jsonb, p_tipo text DEFAULT 'ZZ')
RETURNS text LANGUAGE plpgsql AS $fn$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM pg_temp.t_como(p_uid, p_suc);
  v_res := public.crear_pedido_completo(
    p_cli,
    (SELECT sum((e->>'cantidad')::numeric * (e->>'precio_unitario')::numeric) FROM jsonb_array_elements(p_items) e),
    p_uid, p_items, 'ensayo 1774', 'efectivo', 'pendiente', NULL, p_tipo);
  IF NOT COALESCE((v_res->>'success')::boolean, false) THEN
    PERFORM pg_temp.t_reset();
    RETURN 'rechazo:' || v_res::text;
  END IF;
  PERFORM pg_temp.t_confirmar();
  PERFORM pg_temp.t_reset();
  RETURN 'ok:' || (v_res->>'pedido_id');
EXCEPTION WHEN OTHERS THEN
  PERFORM pg_temp.t_reset();
  RETURN 'error:' || SQLERRM;
END
$fn$;

-- La edición, confirmada, como p_uid. Mismo formato, con 'ok' a secas.
CREATE OR REPLACE FUNCTION pg_temp.t_editar(p_ped bigint, p_uid uuid, p_suc bigint, p_items jsonb)
RETURNS text LANGUAGE plpgsql AS $fn$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM pg_temp.t_como(p_uid, p_suc);
  v_res := public.actualizar_pedido_items(p_ped, p_items, p_uid, NULL, NULL);
  IF NOT COALESCE((v_res->>'success')::boolean, false) THEN
    PERFORM pg_temp.t_reset();
    RETURN 'rechazo:' || v_res::text;
  END IF;
  PERFORM pg_temp.t_confirmar();
  PERFORM pg_temp.t_reset();
  RETURN 'ok';
EXCEPTION WHEN OTHERS THEN
  PERFORM pg_temp.t_reset();
  RETURN 'error:' || SQLERRM;
END
$fn$;

-- Una RPC cualquiera, como p_uid: 'ok:<json>' o 'error:<mensaje>'.
CREATE OR REPLACE FUNCTION pg_temp.t_rpc(p_uid uuid, p_suc bigint, p_sql text)
RETURNS text LANGUAGE plpgsql AS $fn$
DECLARE
  v_res jsonb;
BEGIN
  PERFORM pg_temp.t_como(p_uid, p_suc);
  EXECUTE p_sql INTO v_res;
  RETURN 'ok:' || v_res::text;
EXCEPTION WHEN OTHERS THEN
  RETURN 'error:' || SQLERRM;
END
$fn$;

CREATE OR REPLACE FUNCTION pg_temp.t_linea(p_prod bigint, p_cant int)
RETURNS jsonb LANGUAGE sql AS $fn$
  SELECT jsonb_build_object('producto_id', p_prod, 'cantidad', p_cant, 'precio_unitario', 2000);
$fn$;

DO $ensayo$
DECLARE
  v_suc    bigint;
  v_adm    uuid;
  v_enc    uuid;
  v_a      bigint;
  v_b      bigint;
  v_c      bigint;
  v_d      bigint;
  v_combo  bigint;
  v_cli    bigint;
  v_cli_vb bigint;
  v_cat    uuid;
  v_ped    bigint;
  v_r      text;
  v_j      jsonb;
  v_txt    text;
  v_fallas text[] := '{}';
  v_motivo text := 'error:"ZZ ensayo 1774 A" se vende de a 3 unidades (se cargaron 4)';
BEGIN
  SELECT s.id, adm.usuario_id, enc.usuario_id INTO v_suc, v_adm, v_enc
    FROM sucursales s
    JOIN LATERAL (SELECT us.usuario_id FROM usuario_sucursales us JOIN perfiles pf ON pf.id = us.usuario_id
                   WHERE us.sucursal_id = s.id AND pf.activo AND pf.rol = 'admin'
                   ORDER BY us.usuario_id LIMIT 1) adm ON true
    JOIN LATERAL (SELECT us.usuario_id FROM usuario_sucursales us JOIN perfiles pf ON pf.id = us.usuario_id
                   WHERE us.sucursal_id = s.id AND pf.activo AND pf.rol = 'encargado'
                   ORDER BY us.usuario_id LIMIT 1) enc ON true
   WHERE s.activa
   ORDER BY s.id
   LIMIT 1;
  IF v_suc IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · sin fixtures: ninguna sucursal activa con un admin y un encargado';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'productos' AND column_name = 'venta_de_a') THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · no existe productos.venta_de_a (falta la 588)';
  END IF;

  PERFORM pg_temp.t_como(v_adm, v_suc);
  v_a := pg_temp.t_producto(v_suc, 'ZZ ensayo 1774 A');
  v_b := pg_temp.t_producto(v_suc, 'ZZ ensayo 1774 B');
  v_c := pg_temp.t_producto(v_suc, 'ZZ ensayo 1774 C');
  v_d := pg_temp.t_producto(v_suc, 'ZZ ensayo 1774 D');
  EXECUTE 'UPDATE public.productos SET venta_de_a = 3 WHERE id = $1' USING v_a;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES ('ZZ ensayo 1774', 'ZZ ensayo 1774', 'Ensayo 1774', v_suc) RETURNING id INTO v_cli;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id, tipo_factura_default)
  VALUES ('ZZ ensayo 1774 VB', 'ZZ ensayo 1774 VB', 'Ensayo 1774', v_suc, 'VB') RETURNING id INTO v_cli_vb;
  v_j := public.guardar_combo(jsonb_build_object(
    'nombre', 'ZZ ensayo 1774', 'precio', 4500, 'fecha_inicio', public._tablero_hoy() - 1,
    'componentes', jsonb_build_array(
      jsonb_build_object('cantidad', 2, 'productos', jsonb_build_array(v_a)),
      jsonb_build_object('cantidad', 1, 'productos', jsonb_build_array(v_b)))));
  IF NOT COALESCE((v_j->>'success')::boolean, false) THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · sin fixtures: no se pudo crear el combo: %', v_j;
  END IF;
  v_combo := (v_j->>'id')::bigint;

  -- P1 · 6 de A, encargado
  v_r := pg_temp.t_alta(v_cli, v_enc, v_suc, jsonb_build_array(pg_temp.t_linea(v_a, 6), pg_temp.t_linea(v_c, 30)));
  IF v_r NOT LIKE 'ok:%' THEN
    v_fallas := v_fallas || ('P1 el alta de 6 de A dio ' || v_r);
  END IF;

  -- P2 · 4 de A, encargado
  v_r := pg_temp.t_alta(v_cli, v_enc, v_suc, jsonb_build_array(pg_temp.t_linea(v_a, 4), pg_temp.t_linea(v_c, 30)));
  IF v_r IS DISTINCT FROM v_motivo THEN
    v_fallas := v_fallas || ('P2 el alta de 4 de A dio ' || v_r);
  END IF;

  -- P3 · combo (2 de A) y 4 sueltas: A suma 6
  v_r := pg_temp.t_alta(v_cli, v_enc, v_suc, jsonb_build_array(
    jsonb_build_object('producto_id', v_a, 'cantidad', 2, 'precio_unitario', 1500,
                       'precio_sin_combo_unitario', 2000, 'combo_id', v_combo),
    jsonb_build_object('producto_id', v_b, 'cantidad', 1, 'precio_unitario', 1500,
                       'precio_sin_combo_unitario', 2000, 'combo_id', v_combo),
    pg_temp.t_linea(v_a, 4), pg_temp.t_linea(v_c, 30)));
  IF v_r NOT LIKE 'ok:%' THEN
    v_fallas := v_fallas || ('P3 el alta con combo (A suma 6) dio ' || v_r);
  ELSE
    v_txt := (SELECT string_agg(cantidad || CASE WHEN combo_id IS NULL THEN 's' ELSE 'c' END, ',' ORDER BY combo_id NULLS LAST)
                FROM pedido_items WHERE pedido_id = substr(v_r, 4)::bigint AND producto_id = v_a);
    IF v_txt IS DISTINCT FROM '2c,4s' THEN
      v_fallas := v_fallas || ('P3 las líneas de A quedaron ' || COALESCE(v_txt, '(ninguna)'));
    END IF;
  END IF;

  -- P4 · vale blanco de un encargado con 4 de A
  v_r := pg_temp.t_alta(v_cli_vb, v_enc, v_suc, jsonb_build_array(
    jsonb_build_object('producto_id', v_a, 'cantidad', 4, 'precio_unitario', 0)), 'VB');
  IF v_r NOT LIKE 'ok:%' THEN
    v_fallas := v_fallas || ('P4 el VB con 4 de A dio ' || v_r);
  END IF;

  -- P5 · el admin con 4 de A
  v_r := pg_temp.t_alta(v_cli, v_adm, v_suc, jsonb_build_array(pg_temp.t_linea(v_a, 4), pg_temp.t_linea(v_c, 30)));
  IF v_r NOT LIKE 'ok:%' THEN
    v_fallas := v_fallas || ('P5 el alta del admin con 4 de A dio ' || v_r);
  END IF;

  -- P6 · edición no retroactiva
  v_r := pg_temp.t_alta(v_cli, v_enc, v_suc, jsonb_build_array(pg_temp.t_linea(v_a, 6), pg_temp.t_linea(v_c, 30)));
  IF v_r NOT LIKE 'ok:%' THEN
    v_fallas := v_fallas || ('P6 no se pudo crear el pedido de 6 de A: ' || v_r);
  ELSE
    v_ped := substr(v_r, 4)::bigint;
    EXECUTE 'UPDATE public.productos SET venta_de_a = 4 WHERE id = $1' USING v_a;
    v_r := pg_temp.t_editar(v_ped, v_enc, v_suc, jsonb_build_array(
      pg_temp.t_linea(v_a, 6), pg_temp.t_linea(v_c, 30), pg_temp.t_linea(v_d, 2)));
    IF v_r IS DISTINCT FROM 'ok' THEN
      v_fallas := v_fallas || ('P6 editar sin tocar A (6, ahora de a 4) dio ' || v_r);
    END IF;
    v_r := pg_temp.t_editar(v_ped, v_enc, v_suc, jsonb_build_array(
      pg_temp.t_linea(v_a, 7), pg_temp.t_linea(v_c, 30), pg_temp.t_linea(v_d, 2)));
    IF v_r IS DISTINCT FROM 'error:"ZZ ensayo 1774 A" se vende de a 4 unidades (se cargaron 7)' THEN
      v_fallas := v_fallas || ('P6 editar A a 7 (de a 4) dio ' || v_r);
    END IF;
    v_r := pg_temp.t_editar(v_ped, v_enc, v_suc, jsonb_build_array(
      pg_temp.t_linea(v_a, 8), pg_temp.t_linea(v_c, 30), pg_temp.t_linea(v_d, 2)));
    IF v_r IS DISTINCT FROM 'ok' THEN
      v_fallas := v_fallas || ('P6 editar A a 8 (de a 4) dio ' || v_r);
    END IF;
    EXECUTE 'UPDATE public.productos SET venta_de_a = 3 WHERE id = $1' USING v_a;
  END IF;

  -- P7 · salvedad de 1 de A sobre 6
  v_r := pg_temp.t_alta(v_cli, v_enc, v_suc, jsonb_build_array(pg_temp.t_linea(v_a, 6), pg_temp.t_linea(v_c, 30)));
  IF v_r NOT LIKE 'ok:%' THEN
    v_fallas := v_fallas || ('P7 no se pudo crear el pedido de 6 de A: ' || v_r);
  ELSE
    v_ped := substr(v_r, 4)::bigint;
    BEGIN
      PERFORM pg_temp.ola2_estado_pedido(v_ped, 'asignado');
      PERFORM pg_temp.t_como(v_enc, v_suc);
      v_j := public.registrar_salvedad(v_ped, (SELECT id FROM pedido_items WHERE pedido_id = v_ped AND producto_id = v_a),
                                       1, 'cliente_rechaza', 'ensayo 1774', NULL, true, NULL);
      PERFORM pg_temp.t_confirmar();
      PERFORM pg_temp.t_reset();
      v_txt := format('ok=%s A=%s', v_j->>'success',
                      (SELECT sum(cantidad) FROM pedido_items WHERE pedido_id = v_ped AND producto_id = v_a));
    EXCEPTION WHEN OTHERS THEN
      PERFORM pg_temp.t_reset();
      v_txt := 'error:' || SQLERRM;
    END;
    IF v_txt IS DISTINCT FROM 'ok=true A=5' THEN
      v_fallas := v_fallas || ('P7 la salvedad dio ' || v_txt);
    END IF;
  END IF;

  -- D1 · el mínimo es múltiplo del paso
  PERFORM pg_temp.t_como(v_adm, v_suc);
  BEGIN
    EXECUTE 'UPDATE public.productos SET cantidad_minima_venta = 4 WHERE id = $1' USING v_a;
    v_fallas := v_fallas || 'D1 un mínimo de 4 con paso 3 se guardó'::text;
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS v_txt = CONSTRAINT_NAME;
    IF v_txt IS DISTINCT FROM 'productos_minimo_multiplo_del_paso' THEN
      v_fallas := v_fallas || ('D1 el mínimo de 4 lo frenó ' || COALESCE(v_txt, '(sin nombre)'));
    END IF;
  END;
  BEGIN
    EXECUTE 'UPDATE public.productos SET cantidad_minima_venta = 6 WHERE id = $1' USING v_a;
    EXECUTE 'UPDATE public.productos SET cantidad_minima_venta = NULL WHERE id = $1' USING v_a;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('D1 un mínimo de 6 con paso 3 dio ' || SQLERRM);
  END;
  BEGIN
    EXECUTE 'UPDATE public.productos SET venta_de_a = 1 WHERE id = $1' USING v_b;
    v_fallas := v_fallas || 'D1 venta_de_a = 1 se guardó (de a 1 es NULL)'::text;
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    EXECUTE 'UPDATE public.productos SET venta_de_a = 0 WHERE id = $1' USING v_b;
    v_fallas := v_fallas || 'D1 venta_de_a = 0 se guardó'::text;
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- X1 · la carga masiva del paso por rubro
  INSERT INTO categorias (nombre, sucursal_id) VALUES ('ZZ ensayo 1774 rubro', v_suc) RETURNING id INTO v_cat;
  UPDATE productos SET categoria_id = v_cat WHERE id IN (v_b, v_c);
  UPDATE productos SET cantidad_minima_venta = 4 WHERE id = v_b;
  v_r := pg_temp.t_rpc(v_enc, v_suc, format('SELECT public.actualizar_venta_de_a_masivo(%L::uuid, 3)', v_cat));
  IF v_r NOT LIKE 'error:El mínimo de venta tiene que ser múltiplo de 3%ZZ ensayo 1774 B (mínimo 4)%'
     OR EXISTS (SELECT 1 FROM productos WHERE id IN (v_b, v_c) AND venta_de_a IS NOT NULL) THEN
    v_fallas := v_fallas || ('X1 el paso 3 con un mínimo 4 en el rubro dio ' || v_r);
  END IF;
  v_r := pg_temp.t_rpc(v_enc, v_suc, format('SELECT public.actualizar_venta_de_a_masivo(%L::uuid, 2)', v_cat));
  IF v_r IS DISTINCT FROM 'ok:{"success": true, "actualizados": 2}'
     OR (SELECT count(*) FROM productos WHERE id IN (v_b, v_c) AND venta_de_a = 2) <> 2 THEN
    v_fallas := v_fallas || ('X1 el paso 2 dio ' || v_r);
  END IF;

  -- X2 · la carga masiva del mínimo respeta el paso (el rubro está de a 2)
  v_r := pg_temp.t_rpc(v_enc, v_suc, format('SELECT public.actualizar_minimo_venta_masivo(%L::uuid, 3)', v_cat));
  IF v_r NOT LIKE 'error:El mínimo de venta tiene que ser múltiplo de la venta de a N, y 3 no es múltiplo para 2 productos del rubro%ZZ ensayo 1774 B (de a 2)%'
     OR (SELECT cantidad_minima_venta FROM productos WHERE id = v_c) IS NOT NULL THEN
    v_fallas := v_fallas || ('X2 el mínimo 3 con el rubro de a 2 dio ' || v_r);
  END IF;
  v_r := pg_temp.t_rpc(v_enc, v_suc, format('SELECT public.actualizar_minimo_venta_masivo(%L::uuid, 6)', v_cat));
  IF v_r IS DISTINCT FROM 'ok:{"success": true, "actualizados": 2}' THEN
    v_fallas := v_fallas || ('X2 el mínimo 6 con el rubro de a 2 dio ' || v_r);
  END IF;
  v_r := pg_temp.t_rpc(v_enc, v_suc, format('SELECT public.actualizar_venta_de_a_masivo(%L::uuid, 0)', v_cat));
  IF v_r IS DISTINCT FROM 'ok:{"success": true, "actualizados": 2}'
     OR EXISTS (SELECT 1 FROM productos WHERE id IN (v_b, v_c) AND venta_de_a IS NOT NULL) THEN
    v_fallas := v_fallas || ('X1 el paso 0 (quitarlo) dio ' || v_r);
  END IF;

  -- T1 · el trigger, su función y la RPC
  IF NOT EXISTS (SELECT 1 FROM pg_trigger t
                  WHERE t.tgrelid = 'public.pedido_items'::regclass AND t.tgname = 'trg_validar_venta_de_a_item'
                    AND t.tgconstraint <> 0 AND t.tgdeferrable AND t.tginitdeferred
                    AND pg_get_triggerdef(t.oid) LIKE '%WHEN ((NOT COALESCE(new.es_bonificacion, false)))%') THEN
    v_fallas := v_fallas || 'T1 trg_validar_venta_de_a_item no es un constraint trigger diferido con su WHEN'::text;
  END IF;
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.validar_venta_de_a_item()'::regprocedure)
     OR NOT (SELECT 'search_path=public, pg_temp' = ANY (proconfig) FROM pg_proc WHERE oid = 'public.validar_venta_de_a_item()'::regprocedure)
     OR has_function_privilege('authenticated', 'public.validar_venta_de_a_item()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.validar_venta_de_a_item()', 'EXECUTE') THEN
    v_fallas := v_fallas || 'T1 validar_venta_de_a_item tiene que ser DEFINER, con pg_temp y sin EXECUTE para anon ni authenticated'::text;
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.actualizar_venta_de_a_masivo(uuid,integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.actualizar_venta_de_a_masivo(uuid,integer)', 'EXECUTE') THEN
    v_fallas := v_fallas || 'T1 actualizar_venta_de_a_masivo: EXECUTE para authenticated y no para anon'::text;
  END IF;
  IF NOT has_column_privilege('authenticated', 'public.productos', 'venta_de_a', 'SELECT')
     OR has_column_privilege('anon', 'public.productos', 'venta_de_a', 'SELECT') THEN
    v_fallas := v_fallas || 'T1 productos.venta_de_a: SELECT para authenticated y no para anon'::text;
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · %', array_to_string(v_fallas, ' || ');
  END IF;
  RAISE EXCEPTION 'ENSAYO OK · P1 P2 P3 P4 P5 P6 P7 D1 X1 X2 T1';
END
$ensayo$;
