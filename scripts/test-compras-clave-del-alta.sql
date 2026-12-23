-- Ensayo de «la misma compra no se guarda dos veces» (07-4): `registrar_compra_completa` recibe la clave
-- del formulario (`p_clave`, el patrón de altas_por_clave de gastos y personal) y el reintento devuelve la
-- compra ya guardada.
--
-- Un único DO con datos propios que termina SIEMPRE en una excepción: no deja rastro (salvo valores de
-- secuencia). Imprime una línea por prueba (PASA / FALLA) y el veredicto: 'ENSAYO OK' o 'ENSAYO FALLÓ'.
--
-- Sin la migración, la función no recibe la clave y el ensayo llama como llama la app de hoy (sin ella):
-- las pruebas marcadas [F] fallan por lo que pasa de verdad (la compra entra dos veces), no por una
-- función que no existe. Las marcadas [P] pasan antes y después.
--
--   FIRMA-1 [F] la función recibe `p_clave`, un uuid optativo.
--   FIRMA-2 [P] hay una sola versión de la función (dos darían PGRST203).
--   FIRMA-3 [P] la ejecuta quien inició sesión; sin sesión (anon) no, ni PUBLIC.
--   FC-1    [F] una compra con factura y flete, mandada dos veces con la misma clave: la segunda respuesta
--               es la compra ya guardada (mismo número, `replay`).
--   FC-2    [F] y no movió nada: stock, costos, movimientos, renglones y cargos quedan como los dejó la primera.
--   ZZ-1    [F] lo mismo con una sin factura y sin número (del encargado): la misma compra.
--   ZZ-2    [F] y no movió nada.
--   CLA-1   [F] la misma clave con otro contenido: rechaza con el motivo y no carga nada.
--   CLA-2   [F] la clave que usó otro usuario: rechaza y no carga nada.
--   CLA-3   [F] la clave que se usó para otra operación: rechaza y no carga nada.
--   CLA-4   [F] la clave de la misma persona en otra sucursal: rechaza y no carga nada.
--   CLA-5   [P] un intento rechazado no gasta la clave: corregido, entra con la misma.
--   CLA-6   [F] la compra se anuló antes del reintento: no se carga de nuevo, ni dice que quedó guardada.
--   CLA-7   [F] el flete con un concepto nuevo que no se pudo crear en el primer intento y sí en el segundo
--               (viaja con otro `concepto_id`) sigue siendo la misma compra.
--   IGU-1   [P] dos compras iguales a propósito, con claves distintas y el mismo número: entran las dos.
--   PWA-1   [P] la app de antes, sin clave: cada llamada guarda una compra, como hoy.
--   LOT-1   [P] repetir los vencimientos de la compra, con parte ya vendida, no cambia los lotes ni el stock.
--   LOT-2   [F] el encargado repite los mismos vencimientos: no da error ni cambia nada.
--   LOT-3   [P] el encargado sigue sin poder cambiar los vencimientos ya cargados.
--   CLO-1   [F] el reintento de una compra sin vencimientos lo dice (`con_lotes: false`): la app los manda.
--   CLO-2   [F] si después del primer intento se le cargaron vencimientos, el reintento lo dice (`con_lotes: true`),
--               para que la app no los pise, y no los toca.
--   CLO-3   [F] un lote que quedó sólo para la traza no es un vencimiento de la compra: `con_lotes: false`.
--   PRO-1   [F] a la compra le cambiaron el proveedor (quedó cancelada y la reemplaza otra): el reintento no carga
--               nada y dice cuál es ahora, no que se anuló.
--   PRO-2   [F] se lo cambiaron dos veces: dice la última.
--   PRO-3   [F] se lo cambiaron y después se anuló la que quedó: dice que se anuló.
--   YAE-1   [F] otro contenido con la misma clave: el rechazo dice que la compra ya entró (`ya_entro`), para que
--               la app no la dé por no cargada.
--   YAE-2   [F] a la compra le cambiaron el proveedor: también.
--   YAE-3   [F] la compra del primer intento no se encuentra: también, y no carga nada.
--   YAE-4   [P] anulada, de otra operación o rechazada por el alta: no lo dicen.
--   EQU-1   [P] repetir lo que aprendió el escáner deja una sola equivalencia, igual.
--   MED-1   [P] repetir las unidades por pallet deja una sola medida, igual.
--
--   docker exec -i <contenedor> psql -U postgres -h localhost -d postgres -f - < scripts/test-compras-clave-del-alta.sql

DO $ensayo$
DECLARE
  v_adm    uuid;
  v_enc    uuid;
  v_hoy    date := public._tablero_hoy();
  v_prov   bigint;
  v_prov2  bigint;
  v_p      bigint;
  v_a      jsonb;
  v_b      jsonb;
  v_f1     jsonb;
  v_f2     jsonb;
  v_j      jsonb;
  v_k      uuid;
  v_id     bigint;
  v_n      integer;
  v_t      text;
BEGIN
  CREATE TEMP TABLE _r (n serial, cod text, ok boolean, detalle text) ON COMMIT DROP;
 BEGIN
  SET LOCAL lock_timeout = '5s';

  -- ---------------------------------------------------------------- helpers -
  CREATE FUNCTION pg_temp.u(p_rol text, p_suc bigint) RETURNS uuid LANGUAGE plpgsql AS $f$
  DECLARE v uuid := gen_random_uuid();
  BEGIN
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cc-' || v || '@ensayo.invalid',
            jsonb_build_object('rol', p_rol, 'sucursal_id', p_suc), jsonb_build_object('nombre', 'CC ' || p_rol), now(), now());
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.limpiar() RETURNS void LANGUAGE sql AS $f$
    SELECT set_config('app.stock_origen', '', true), set_config('app.stock_ref_tipo', '', true),
           set_config('app.stock_ref_id', '', true), set_config('app.stock_user_id', '', true),
           set_config('app.stock_pedido_item_id', '', true);
  $f$;
  CREATE FUNCTION pg_temp.producto(p_suc bigint, p_stock int, p_costo numeric) RETURNS bigint LANGUAGE sql AS $f$
    INSERT INTO public.productos (nombre, precio, stock, costo_promedio, costo_real, costo_sin_iva, costo_con_iva,
                                  porcentaje_iva, condicion_iva, sucursal_id)
    VALUES ('CC ' || gen_random_uuid(), 1000, p_stock, p_costo, p_costo, p_costo, p_costo, 21, 'gravado', p_suc) RETURNING id;
  $f$;
  -- Corre una sentencia como esa persona en esa sucursal, con el rol de la app. Un error vuelve como la
  -- app lo ve: {success:false, error}.
  CREATE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint, p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
  DECLARE v jsonb;
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true),
            set_config('request.jwt.claim.sub', p_uid::text, true),
            set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
    BEGIN
      SET LOCAL ROLE authenticated;
      EXECUTE p_sql INTO v;
      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      v := jsonb_build_object('success', false, 'error', SQLERRM, 'sqlstate', SQLSTATE);
    END;
    RESET ROLE;
    PERFORM pg_temp.limpiar();
    RETURN v;
  END $f$;
  -- El alta, con los 21 parámetros que manda la app de hoy. La clave viaja si la función la recibe; si no,
  -- la llamada es la de hoy.
  CREATE FUNCTION pg_temp.alta(p_uid uuid, p_suc bigint, p_clave uuid, c jsonb) RETURNS jsonb LANGUAGE plpgsql AS $f$
  DECLARE v_recibe boolean := EXISTS (SELECT 1 FROM pg_proc WHERE oid = ANY (ARRAY(
              SELECT oid FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'registrar_compra_completa'))
              AND 'p_clave' = ANY (proargnames));
  BEGIN
    RETURN pg_temp.como(p_uid, p_suc, format(
      'SELECT public.registrar_compra_completa(p_proveedor_id => %L::bigint, p_proveedor_nombre => %L, p_numero_factura => %L,
         p_fecha_compra => %L::date, p_subtotal => %L::numeric, p_iva => %L::numeric, p_otros_impuestos => 0, p_total => %L::numeric,
         p_forma_pago => ''efectivo'', p_notas => %L, p_usuario_id => %L::uuid, p_items => %L::jsonb, p_tipo_factura => %L,
         p_letra_comprobante => %L, p_impuestos_internos => 0, p_percepcion_iva => %L::numeric, p_percepcion_iibb => %L::numeric,
         p_no_gravado => 0, p_bonificaciones => %L::numeric, p_cargos => %L::jsonb, p_ii_declarado => ''{}''::jsonb%s)',
      c->>'proveedor_id', c->>'proveedor_nombre', c->>'numero', public._tablero_hoy(), c->>'subtotal', COALESCE(c->>'iva', '0'),
      c->>'total', c->>'notas', p_uid, c->'items', c->>'tipo', c->>'letra', COALESCE(c->>'perc_iva', '0'),
      COALESCE(c->>'perc_iibb', '0'), COALESCE(c->>'bonificaciones', '0'), COALESCE(c->'cargos', '[]'::jsonb),
      CASE WHEN v_recibe AND p_clave IS NOT NULL THEN format(', p_clave => %L::uuid', p_clave) ELSE '' END));
  END $f$;
  -- Con factura A: 10 u. a $ 200, IVA, dos percepciones y un flete de $ 300 en la factura: $ 2.883.
  CREATE FUNCTION pg_temp.fc(p_prov bigint, p_prod bigint, p_numero text, p_concepto bigint DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_object('proveedor_id', p_prov, 'proveedor_nombre', NULL, 'numero', p_numero, 'tipo', 'FC', 'letra', 'A',
      'subtotal', 2000, 'iva', 483, 'perc_iva', 60, 'perc_iibb', 40, 'bonificaciones', 300, 'total', 2883, 'notas', NULL,
      'items', jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'cantidad', 10, 'costo_unitario', 200, 'subtotal', 2000,
                 'bonificacion', 0, 'porcentaje_iva', 21, 'condicion_iva', 'gravado', 'impuestos_internos', 0)),
      'cargos', jsonb_build_array(jsonb_build_object('concepto', 'CC flete', 'monto', 300, 'condicion_iva', 'gravado', 'en_factura', true,
                 'prorratea_al_costo', true, 'afecta_base_ii', false, 'base_prorrateo', 'unidades', 'pesos', jsonb_build_object('0', 10),
                 'concepto_id', p_concepto, 'medida_id', NULL)));
  $f$;
  -- Sin factura y sin número, con el proveedor escrito a mano: p_cant u. a $ 50.
  CREATE FUNCTION pg_temp.zz(p_prod bigint, p_cant int DEFAULT 12) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_object('proveedor_id', NULL, 'proveedor_nombre', 'CC proveedor a mano', 'numero', NULL, 'tipo', 'ZZ', 'letra', NULL,
      'subtotal', p_cant * 50, 'total', p_cant * 50, 'notas', NULL,
      'items', jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'cantidad', p_cant, 'costo_unitario', 50, 'subtotal', p_cant * 50,
                 'bonificacion', 0, 'porcentaje_iva', 0, 'condicion_iva', 'gravado', 'impuestos_internos', 0)));
  $f$;
  -- Todo lo que una compra mueve de un producto.
  CREATE FUNCTION pg_temp.foto(p_prod bigint) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_object(
      'stock', p.stock, 'promedio', p.costo_promedio, 'real', p.costo_real, 'neto', p.costo_sin_iva, 'con_iva', p.costo_con_iva,
      'compras', (SELECT count(DISTINCT i.compra_id) FROM public.compra_items i WHERE i.producto_id = p.id),
      'plata', (SELECT COALESCE(sum(c.total), 0) FROM public.compras c WHERE c.id IN (SELECT i.compra_id FROM public.compra_items i WHERE i.producto_id = p.id)),
      'renglones', (SELECT count(*) FROM public.compra_items i WHERE i.producto_id = p.id),
      'cargos', (SELECT count(*) FROM public.compra_cargos g WHERE g.compra_id IN (SELECT i.compra_id FROM public.compra_items i WHERE i.producto_id = p.id)),
      'movimientos', (SELECT count(*) FROM public.stock_historico h WHERE h.producto_id = p.id AND h.origen = 'compra'),
      'lotes', (SELECT COALESCE(jsonb_agg(jsonb_build_array(l.id, l.fecha_vencimiento, l.cantidad, l.cantidad_restante) ORDER BY l.id), '[]')
                  FROM public.producto_lotes l WHERE l.producto_id = p.id))
      FROM public.productos p WHERE p.id = p_prod;
  $f$;
  CREATE FUNCTION pg_temp.anota(p_cod text, p_ok boolean, p_detalle text) RETURNS void LANGUAGE sql AS $f$
    INSERT INTO _r (cod, ok, detalle) VALUES (p_cod, COALESCE(p_ok, false), p_detalle);
  $f$;
  CREATE FUNCTION pg_temp.corto(p jsonb) RETURNS text LANGUAGE sql AS $f$
    SELECT CASE WHEN (p->>'success')::boolean THEN 'guardada la ' || (p->>'compra_id') || CASE WHEN p->>'replay' = 'true' THEN ' (replay)' ELSE '' END
                ELSE 'rechazada: ' || COALESCE(p->>'error', p::text) END;
  $f$;

  -- ---------------------------------------------------------------- datos ---
  v_adm := pg_temp.u('admin', 1);
  v_enc := pg_temp.u('encargado', 1);
  INSERT INTO public.usuario_sucursales (usuario_id, sucursal_id, es_default) VALUES (v_adm, 2, false) ON CONFLICT DO NOTHING;
  INSERT INTO public.proveedores (nombre, sucursal_id) VALUES ('CC proveedor ' || gen_random_uuid(), 1) RETURNING id INTO v_prov;
  INSERT INTO public.proveedores (nombre, sucursal_id) VALUES ('CC proveedor ' || gen_random_uuid(), 2) RETURNING id INTO v_prov2;

  -- ------------------------------------------------------------------ FIRMA -
  PERFORM pg_temp.anota('FIRMA-1', EXISTS (
      SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'registrar_compra_completa'
         AND pg_get_function_arguments(p.oid) ~ 'p_clave uuid DEFAULT NULL'), 'p_clave uuid DEFAULT NULL en la firma');
  SELECT count(*) INTO v_n FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'registrar_compra_completa';
  PERFORM pg_temp.anota('FIRMA-2', v_n = 1, format('hay %s versión(es)', v_n));
  PERFORM pg_temp.anota('FIRMA-3', bool_and(has_function_privilege('authenticated', p.oid, 'EXECUTE')
                                            AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')), 'permisos')
     FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'registrar_compra_completa';

  -- --------------------------------------------------------------------- FC -
  v_p := pg_temp.producto(1, 10, 100);
  v_k := gen_random_uuid();
  v_j := pg_temp.fc(v_prov, v_p, '0001-00001234');
  v_a := pg_temp.alta(v_adm, 1, v_k, v_j);
  v_f1 := pg_temp.foto(v_p);
  -- 10 u. a 100 y 10 a 230 (200 y el flete): 165.
  IF NOT COALESCE((v_a->>'success')::boolean, false) OR (v_f1->>'stock')::int <> 20 OR (v_f1->>'promedio')::numeric <> 165
     OR (v_f1->>'plata')::numeric <> 2883 THEN
    RAISE EXCEPTION 'la primera compra con factura no quedó como se esperaba: % %', v_a, v_f1;
  END IF;
  v_b := pg_temp.alta(v_adm, 1, v_k, v_j);
  v_f2 := pg_temp.foto(v_p);
  PERFORM pg_temp.anota('FC-1', (v_b->>'success')::boolean AND v_b->>'compra_id' = v_a->>'compra_id'
                                AND v_b->>'replay' = 'true' AND COALESCE(v_a->>'replay', 'false') = 'false',
                        format('primera: %s · segunda: %s', pg_temp.corto(v_a), pg_temp.corto(v_b)));
  PERFORM pg_temp.anota('FC-2', v_f1 = v_f2, format('stock %s → %s, promedio %s → %s, plata %s → %s, movimientos %s → %s',
      v_f1->>'stock', v_f2->>'stock', round((v_f1->>'promedio')::numeric, 2), round((v_f2->>'promedio')::numeric, 2),
      v_f1->>'plata', v_f2->>'plata', v_f1->>'movimientos', v_f2->>'movimientos'));

  -- --------------------------------------------------------------------- ZZ -
  v_p := pg_temp.producto(1, 0, 0);
  v_k := gen_random_uuid();
  v_j := pg_temp.zz(v_p);
  v_a := pg_temp.alta(v_enc, 1, v_k, v_j);
  v_f1 := pg_temp.foto(v_p);
  IF NOT COALESCE((v_a->>'success')::boolean, false) OR (v_f1->>'stock')::int <> 12 OR (v_f1->>'plata')::numeric <> 600 THEN
    RAISE EXCEPTION 'la primera compra sin factura no quedó como se esperaba: % %', v_a, v_f1;
  END IF;
  v_b := pg_temp.alta(v_enc, 1, v_k, v_j);
  v_f2 := pg_temp.foto(v_p);
  PERFORM pg_temp.anota('ZZ-1', (v_b->>'success')::boolean AND v_b->>'compra_id' = v_a->>'compra_id' AND v_b->>'replay' = 'true',
                        format('primera: %s · segunda: %s', pg_temp.corto(v_a), pg_temp.corto(v_b)));
  PERFORM pg_temp.anota('ZZ-2', v_f1 = v_f2, format('stock %s → %s, plata %s → %s, movimientos %s → %s',
      v_f1->>'stock', v_f2->>'stock', v_f1->>'plata', v_f2->>'plata', v_f1->>'movimientos', v_f2->>'movimientos'));

  -- -------------------------------------------------------------------- CLA -
  v_p := pg_temp.producto(1, 0, 0);
  v_k := gen_random_uuid();
  v_a := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p));
  v_f1 := pg_temp.foto(v_p);
  v_b := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p, 15));
  PERFORM pg_temp.anota('CLA-1', (v_a->>'success')::boolean AND NOT (v_b->>'success')::boolean AND v_b->>'error' ~ 'intento anterior' AND pg_temp.foto(v_p) = v_f1,
                        format('12 u. y después 15 con la misma clave: %s · stock %s', pg_temp.corto(v_b), pg_temp.foto(v_p)->>'stock'));

  v_f1 := pg_temp.foto(v_p);
  v_b := pg_temp.alta(v_enc, 1, v_k, pg_temp.zz(v_p));
  PERFORM pg_temp.anota('CLA-2', NOT (v_b->>'success')::boolean AND v_b->>'error' ~ 'ya se usó para otra operación' AND pg_temp.foto(v_p) = v_f1,
                        format('la clave del admin, mandada por el encargado: %s', pg_temp.corto(v_b)));

  v_f1 := pg_temp.foto(v_p);
  v_k := gen_random_uuid();
  INSERT INTO public.altas_por_clave (clave, operacion, usuario_id, sucursal_id, contenido, entidad_id)
  VALUES (v_k, 'gasto', v_adm, 1, md5('CC'), 1);
  v_b := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p));
  PERFORM pg_temp.anota('CLA-3', NOT (v_b->>'success')::boolean AND v_b->>'error' ~ 'ya se usó para otra operación' AND pg_temp.foto(v_p) = v_f1,
                        format('la clave de un gasto: %s', pg_temp.corto(v_b)));

  v_k := gen_random_uuid();
  v_a := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p));
  v_p := pg_temp.producto(2, 0, 0);
  v_f1 := pg_temp.foto(v_p);
  v_b := pg_temp.alta(v_adm, 2, v_k, pg_temp.zz(v_p));
  PERFORM pg_temp.anota('CLA-4', (v_a->>'success')::boolean AND NOT (v_b->>'success')::boolean
                                 AND v_b->>'error' ~ 'ya se usó para otra operación|intento anterior' AND pg_temp.foto(v_p) = v_f1,
                        format('la clave de la sucursal 1, en la 2: %s', pg_temp.corto(v_b)));

  -- Los dos caminos del rechazo: el que devuelve el motivo antes de escribir (el subtotal que no cierra) y el
  -- que se deshace después de haber insertado la compra (el flete sin nombre).
  v_p := pg_temp.producto(1, 0, 0);
  v_k := gen_random_uuid();
  v_a := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p) || '{"subtotal": 900, "total": 900}');
  v_b := pg_temp.alta(v_adm, 1, v_k, jsonb_set(pg_temp.fc(v_prov, v_p, '0001-00004321'), '{cargos,0,concepto}', '""'));
  v_n := (pg_temp.foto(v_p)->>'compras')::int;
  v_t := format('%s · %s', pg_temp.corto(v_a), pg_temp.corto(v_b));
  IF (v_a->>'success')::boolean OR (v_b->>'success')::boolean OR v_n <> 0 THEN
    RAISE EXCEPTION 'CLA-5: los dos primeros intentos tenían que rechazarse: %', v_t;
  END IF;
  v_b := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p));
  PERFORM pg_temp.anota('CLA-5', (v_b->>'success')::boolean AND (pg_temp.foto(v_p)->>'stock')::int = 12,
                        format('después de dos rechazos, corregida: %s', pg_temp.corto(v_b)));

  v_p := pg_temp.producto(1, 0, 0);
  v_k := gen_random_uuid();
  v_a := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p));
  v_b := pg_temp.como(v_adm, 1, format('SELECT public.anular_compra_atomica(%s, %L::uuid)', v_a->>'compra_id', v_adm));
  IF NOT COALESCE((v_b->>'success')::boolean, false) THEN RAISE EXCEPTION 'CLA-6: no se pudo anular: %', v_b; END IF;
  v_f1 := pg_temp.foto(v_p);
  v_b := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p));
  PERFORM pg_temp.anota('CLA-6', NOT (v_b->>'success')::boolean AND v_b->>'error' ~* 'anul' AND pg_temp.foto(v_p) = v_f1,
                        format('reintento de una compra ya anulada: %s · stock %s', pg_temp.corto(v_b), pg_temp.foto(v_p)->>'stock'));

  v_p := pg_temp.producto(1, 0, 0);
  v_k := gen_random_uuid();
  INSERT INTO public.cargo_conceptos (nombre, signo, condicion_iva, en_factura, prorratea_al_costo, base_prorrateo)
  VALUES ('CC flete', 1, 'gravado', true, true, 'unidades') RETURNING id INTO v_id;
  v_a := pg_temp.alta(v_adm, 1, v_k, pg_temp.fc(v_prov, v_p, '0001-00005678', NULL));
  v_f1 := pg_temp.foto(v_p);
  v_b := pg_temp.alta(v_adm, 1, v_k, pg_temp.fc(v_prov, v_p, '0001-00005678', v_id));
  PERFORM pg_temp.anota('CLA-7', (v_a->>'success')::boolean AND (v_b->>'success')::boolean AND v_b->>'compra_id' = v_a->>'compra_id' AND pg_temp.foto(v_p) = v_f1,
                        format('primera: %s · segunda, con el concepto ya creado: %s', pg_temp.corto(v_a), pg_temp.corto(v_b)));

  -- -------------------------------------------------------------- IGU y PWA -
  v_p := pg_temp.producto(1, 0, 0);
  v_j := pg_temp.fc(v_prov, v_p, '0001-00007777');
  v_a := pg_temp.alta(v_adm, 1, gen_random_uuid(), v_j);
  v_b := pg_temp.alta(v_adm, 1, gen_random_uuid(), v_j);
  PERFORM pg_temp.anota('IGU-1', (v_a->>'success')::boolean AND (v_b->>'success')::boolean AND v_a->>'compra_id' <> v_b->>'compra_id'
                                 AND (pg_temp.foto(v_p)->>'stock')::int = 20,
                        format('%s y %s, stock %s', pg_temp.corto(v_a), pg_temp.corto(v_b), pg_temp.foto(v_p)->>'stock'));

  v_p := pg_temp.producto(1, 0, 0);
  v_a := pg_temp.alta(v_enc, 1, NULL, pg_temp.zz(v_p));
  v_b := pg_temp.alta(v_enc, 1, NULL, pg_temp.zz(v_p));
  PERFORM pg_temp.anota('PWA-1', (v_a->>'success')::boolean AND (v_b->>'success')::boolean AND v_a->>'compra_id' <> v_b->>'compra_id'
                                 AND (pg_temp.foto(v_p)->>'stock')::int = 24,
                        format('%s y %s, stock %s', pg_temp.corto(v_a), pg_temp.corto(v_b), pg_temp.foto(v_p)->>'stock'));

  -- -------------------------------------------------------------------- LOT -
  -- Admin: 12 u. en dos vencimientos, se venden 5 (del que vence primero) y se repite la llamada.
  v_p := pg_temp.producto(1, 0, 0);
  v_a := pg_temp.alta(v_adm, 1, NULL, pg_temp.zz(v_p));
  v_t := format('SELECT public.sincronizar_lotes_compra(%s, %L::jsonb)', v_a->>'compra_id', jsonb_build_array(
           jsonb_build_object('producto_id', v_p, 'fecha_vencimiento', v_hoy + 60, 'cantidad', 8),
           jsonb_build_object('producto_id', v_p, 'fecha_vencimiento', v_hoy + 90, 'cantidad', 4)));
  v_b := pg_temp.como(v_adm, 1, v_t);
  PERFORM set_config('app.stock_origen', 'ajuste_manual', true);
  UPDATE public.productos SET stock = stock - 5 WHERE id = v_p;
  PERFORM pg_temp.limpiar();
  v_f1 := pg_temp.foto(v_p);
  IF v_b ? 'error' OR jsonb_array_length(v_f1->'lotes') <> 2 OR (v_f1#>>'{lotes,0,3}')::int <> 3 THEN
    RAISE EXCEPTION 'LOT-1: los lotes de partida no quedaron como se esperaba: % %', v_b, v_f1;
  END IF;
  v_b := pg_temp.como(v_adm, 1, v_t);
  v_f2 := pg_temp.foto(v_p);
  PERFORM pg_temp.anota('LOT-1', NOT (v_b ? 'error') AND v_f1 = v_f2, format('lotes %s → %s', v_f1->'lotes', v_f2->'lotes'));

  -- Encargado: carga los vencimientos de su compra y la app repite la misma llamada.
  v_p := pg_temp.producto(1, 0, 0);
  v_a := pg_temp.alta(v_enc, 1, NULL, pg_temp.zz(v_p));
  v_j := jsonb_build_array(jsonb_build_object('producto_id', v_p, 'fecha_vencimiento', v_hoy + 60, 'cantidad', 8),
                           jsonb_build_object('producto_id', v_p, 'fecha_vencimiento', v_hoy + 90, 'cantidad', 4));
  v_b := pg_temp.como(v_enc, 1, format('SELECT public.sincronizar_lotes_compra(%s, %L::jsonb)', v_a->>'compra_id', v_j));
  v_f1 := pg_temp.foto(v_p);
  IF v_b ? 'error' OR jsonb_array_length(v_f1->'lotes') <> 2 THEN
    RAISE EXCEPTION 'LOT-2: el encargado no pudo cargar los vencimientos la primera vez: % %', v_b, v_f1;
  END IF;
  v_b := pg_temp.como(v_enc, 1, format('SELECT public.sincronizar_lotes_compra(%s, %L::jsonb)', v_a->>'compra_id', v_j));
  PERFORM pg_temp.anota('LOT-2', NOT (v_b ? 'error') AND pg_temp.foto(v_p) = v_f1,
                        format('la segunda vez: %s', COALESCE(v_b->>'error', 'sin error')));
  v_b := pg_temp.como(v_enc, 1, format('SELECT public.sincronizar_lotes_compra(%s, %L::jsonb)', v_a->>'compra_id',
                                       jsonb_set(v_j, '{0,cantidad}', '7')));
  PERFORM pg_temp.anota('LOT-3', v_b->>'error' ~ 'eso lo hace un admin' AND pg_temp.foto(v_p) = v_f1,
                        format('con 7 en vez de 8: %s', COALESCE(v_b->>'error', 'sin error')));

  -- -------------------------------------------------------------------- CLO -
  -- La compra entra sin vencimientos porque se corta la respuesta; el admin se los carga desde Compras (6 y 4)
  -- y después retoma el borrador, que tenía las 10 u. en otra fecha.
  v_p := pg_temp.producto(1, 0, 0);
  v_k := gen_random_uuid();
  v_a := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p, 10));
  v_b := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p, 10));
  PERFORM pg_temp.anota('CLO-1', v_b->>'compra_id' = v_a->>'compra_id' AND v_b->>'con_lotes' = 'false',
                        format('%s, con_lotes %s', pg_temp.corto(v_b), COALESCE(v_b->>'con_lotes', 'no viene')));
  v_j := pg_temp.como(v_adm, 1, format('SELECT public.sincronizar_lotes_compra(%s, %L::jsonb)', v_a->>'compra_id', jsonb_build_array(
           jsonb_build_object('producto_id', v_p, 'fecha_vencimiento', v_hoy + 60, 'cantidad', 6),
           jsonb_build_object('producto_id', v_p, 'fecha_vencimiento', v_hoy + 90, 'cantidad', 4))));
  v_f1 := pg_temp.foto(v_p);
  IF v_j ? 'error' OR jsonb_array_length(v_f1->'lotes') <> 2 THEN
    RAISE EXCEPTION 'CLO-2: los lotes de partida no quedaron como se esperaba: % %', v_j, v_f1;
  END IF;
  v_b := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p, 10));
  PERFORM pg_temp.anota('CLO-2', v_b->>'compra_id' = v_a->>'compra_id' AND v_b->>'con_lotes' = 'true' AND pg_temp.foto(v_p) = v_f1,
                        format('%s, con_lotes %s', pg_temp.corto(v_b), COALESCE(v_b->>'con_lotes', 'no viene')));
  UPDATE public.producto_lotes SET cantidad_restante = 0, solo_traza = true WHERE compra_id = (v_a->>'compra_id')::bigint;
  v_b := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p, 10));
  PERFORM pg_temp.anota('CLO-3', v_b->>'compra_id' = v_a->>'compra_id' AND v_b->>'con_lotes' = 'false',
                        format('%s, con_lotes %s', pg_temp.corto(v_b), COALESCE(v_b->>'con_lotes', 'no viene')));

  -- -------------------------------------------------------------------- PRO -
  v_p := pg_temp.producto(1, 0, 0);
  v_k := gen_random_uuid();
  v_a := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p));
  v_j := pg_temp.como(v_adm, 1, format('SELECT public.cambiar_proveedor_compra(%s, %L::uuid, %s)', v_a->>'compra_id', v_adm, v_prov));
  IF NOT COALESCE((v_j->>'success')::boolean, false) THEN RAISE EXCEPTION 'PRO-1: no se pudo cambiar el proveedor: %', v_j; END IF;
  v_id := (v_j->>'nueva_compra_id')::bigint;
  v_f1 := pg_temp.foto(v_p);
  v_b := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p));
  PERFORM pg_temp.anota('PRO-1', NOT (v_b->>'success')::boolean AND v_b->>'error' ~ ('ahora es la #' || v_id || '\M') AND v_b->>'error' !~* 'anul'
                                 AND pg_temp.foto(v_p) = v_f1,
                        format('la %s pasó a ser la %s: %s', v_a->>'compra_id', v_id, pg_temp.corto(v_b)));

  v_j := pg_temp.como(v_adm, 1, format('SELECT public.cambiar_proveedor_compra(%s, %L::uuid, NULL, %L)', v_id, v_adm, 'CC otro a mano'));
  IF NOT COALESCE((v_j->>'success')::boolean, false) THEN RAISE EXCEPTION 'PRO-2: no se pudo cambiar el proveedor: %', v_j; END IF;
  v_id := (v_j->>'nueva_compra_id')::bigint;
  v_f1 := pg_temp.foto(v_p);
  v_b := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p));
  PERFORM pg_temp.anota('PRO-2', NOT (v_b->>'success')::boolean AND v_b->>'error' ~ ('ahora es la #' || v_id || '\M') AND pg_temp.foto(v_p) = v_f1,
                        format('la última es la %s: %s', v_id, pg_temp.corto(v_b)));

  v_j := pg_temp.como(v_adm, 1, format('SELECT public.anular_compra_atomica(%s, %L::uuid)', v_id, v_adm));
  IF NOT COALESCE((v_j->>'success')::boolean, false) THEN RAISE EXCEPTION 'PRO-3: no se pudo anular: %', v_j; END IF;
  v_f1 := pg_temp.foto(v_p);
  v_b := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p));
  PERFORM pg_temp.anota('PRO-3', NOT (v_b->>'success')::boolean AND v_b->>'error' ~ ('#' || v_id || '\M.*anul') AND pg_temp.foto(v_p) = v_f1,
                        format('la %s se anuló: %s', v_id, pg_temp.corto(v_b)));

  -- -------------------------------------------------------------------- YAE -
  v_p := pg_temp.producto(1, 0, 0);
  v_k := gen_random_uuid();
  v_a := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p));
  v_b := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p, 15));
  PERFORM pg_temp.anota('YAE-1', NOT (v_b->>'success')::boolean AND v_b->>'ya_entro' = 'true',
                        format('%s, ya_entro %s', pg_temp.corto(v_b), COALESCE(v_b->>'ya_entro', 'no viene')));

  v_j := pg_temp.como(v_adm, 1, format('SELECT public.cambiar_proveedor_compra(%s, %L::uuid, %s)', v_a->>'compra_id', v_adm, v_prov));
  IF NOT COALESCE((v_j->>'success')::boolean, false) THEN RAISE EXCEPTION 'YAE-2: no se pudo cambiar el proveedor: %', v_j; END IF;
  v_b := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p));
  PERFORM pg_temp.anota('YAE-2', NOT (v_b->>'success')::boolean AND v_b->>'ya_entro' = 'true',
                        format('%s, ya_entro %s', pg_temp.corto(v_b), COALESCE(v_b->>'ya_entro', 'no viene')));

  v_j := pg_temp.como(v_adm, 1, format('SELECT public.anular_compra_atomica(%s, %L::uuid)', v_j->>'nueva_compra_id', v_adm));
  IF NOT COALESCE((v_j->>'success')::boolean, false) THEN RAISE EXCEPTION 'YAE-4: no se pudo anular: %', v_j; END IF;
  v_b := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p));
  v_f2 := pg_temp.alta(v_enc, 1, v_k, pg_temp.zz(v_p));
  v_j := pg_temp.alta(v_adm, 1, gen_random_uuid(), pg_temp.zz(v_p) || '{"subtotal": 900, "total": 900}');
  PERFORM pg_temp.anota('YAE-4', NOT ((v_b->>'success')::boolean OR (v_f2->>'success')::boolean OR (v_j->>'success')::boolean)
                                 AND NOT (v_b ? 'ya_entro' OR v_f2 ? 'ya_entro' OR v_j ? 'ya_entro'),
                        format('anulada: %s · de otra persona: %s · rechazada: %s', pg_temp.corto(v_b), pg_temp.corto(v_f2), pg_temp.corto(v_j)));

  v_p := pg_temp.producto(1, 0, 0);
  v_k := gen_random_uuid();
  v_a := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p));
  UPDATE public.altas_por_clave SET entidad_id = 999999999999 WHERE clave = v_k;
  v_f1 := pg_temp.foto(v_p);
  v_b := pg_temp.alta(v_adm, 1, v_k, pg_temp.zz(v_p));
  PERFORM pg_temp.anota('YAE-3', NOT (v_b->>'success')::boolean AND v_b->>'error' ~ 'no se encuentra' AND v_b->>'ya_entro' = 'true'
                                 AND pg_temp.foto(v_p) = v_f1,
                        format('%s, ya_entro %s', pg_temp.corto(v_b), COALESCE(v_b->>'ya_entro', 'no viene')));

  -- -------------------------------------------------------------- EQU y MED -
  v_p := pg_temp.producto(1, 0, 0);
  v_t := format('SELECT public.registrar_equivalencias_proveedor(%s, %L::jsonb)', v_prov, jsonb_build_array(jsonb_build_object(
           'producto_id', v_p, 'codigo_proveedor', 'CC-77', 'descripcion', 'CC GALLETA X12', 'unidades_factura', 1, 'unidades_stock', 12)));
  v_a := pg_temp.como(v_enc, 1, v_t);
  v_b := pg_temp.como(v_enc, 1, v_t);
  SELECT count(*) INTO v_n FROM public.producto_equivalencias_proveedor
   WHERE proveedor_id = v_prov AND producto_id = v_p AND codigo_proveedor = 'CC-77' AND unidades_factura = 1 AND unidades_stock = 12;
  PERFORM pg_temp.anota('EQU-1', NOT (v_a ? 'error') AND NOT (v_b ? 'error') AND v_n = 1
                                 AND (SELECT count(*) FROM public.producto_equivalencias_proveedor WHERE proveedor_id = v_prov) = 1,
                        format('%s equivalencia(s) %s', v_n, COALESCE(v_b->>'error', '')));

  INSERT INTO public.cargo_medidas (nombre, unidad_singular) VALUES ('CC pallets', 'CC pallet') RETURNING id INTO v_id;
  v_t := format('SELECT to_jsonb(1) FROM (SELECT public.guardar_producto_medidas(%L::jsonb)) x', jsonb_build_array(jsonb_build_object(
           'producto_id', v_p, 'medida_id', v_id, 'unidades_por', 84)));
  v_a := pg_temp.como(v_enc, 1, v_t);
  v_b := pg_temp.como(v_enc, 1, v_t);
  SELECT count(*) INTO v_n FROM public.producto_medidas WHERE producto_id = v_p AND medida_id = v_id AND unidades_por = 84;
  PERFORM pg_temp.anota('MED-1', jsonb_typeof(v_a) = 'number' AND jsonb_typeof(v_b) = 'number' AND v_n = 1,
                        format('%s medida(s) %s', v_n, CASE WHEN jsonb_typeof(v_b) = 'object' THEN v_b->>'error' ELSE '' END));

  RAISE EXCEPTION USING ERRCODE = 'P0C01', MESSAGE = (SELECT COALESCE(jsonb_agg(jsonb_build_array(cod, ok, detalle) ORDER BY n), '[]')::text FROM _r);
 EXCEPTION
  WHEN SQLSTATE 'P0C01' THEN v_j := SQLERRM::jsonb;
  WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_t = PG_EXCEPTION_CONTEXT;
    RAISE EXCEPTION 'ENSAYO FALLÓ (error inesperado, no es una prueba): % · %', SQLERRM, v_t;
 END;

  FOR v_a IN SELECT value FROM jsonb_array_elements(v_j) LOOP
    RAISE NOTICE '% % · %', CASE WHEN (v_a->>1)::boolean THEN 'PASA ' ELSE 'FALLA' END, rpad(v_a->>0, 7), v_a->>2;
  END LOOP;
  SELECT count(*), string_agg(value->>0, ', ') INTO v_n, v_t FROM jsonb_array_elements(v_j) WHERE NOT (value->>1)::boolean;
  IF jsonb_array_length(v_j) <> 31 THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ: corrieron % pruebas y son 31', jsonb_array_length(v_j);
  END IF;
  IF v_n > 0 THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ: % de 31 pruebas (%)', v_n, v_t;
  END IF;
  RAISE EXCEPTION 'ENSAYO OK: 31 pruebas; todo se deshizo';
END
$ensayo$;
