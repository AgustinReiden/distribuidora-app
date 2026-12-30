-- El encargado hace el circuito entero de una compra (decisión del dueño del 29/12): proveedor, compra,
-- vencimientos, lo que aprende el escáner y anular. Crear productos sigue siendo del admin, y un preventista
-- no carga compras. Arma sus datos en la sucursal 1 (la semilla de los ensayos) y deshace todo.
DO $e$
DECLARE
  v_hoy date := public._tablero_hoy();
  v_enc uuid := gen_random_uuid(); v_pre uuid := gen_random_uuid(); v_adm uuid := gen_random_uuid();
  v_r text[] := '{}'; v_j jsonb; v_prov bigint; v_a bigint; v_b bigint; v_c bigint; v_n int; v_t text; v_items jsonb; v_x text; v_x2 numeric; r record; v_ok boolean;
BEGIN
 BEGIN
  FOR r IN SELECT * FROM (VALUES (v_enc,'encargado'),(v_pre,'preventista'),(v_adm,'admin')) t(u,rol) LOOP
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (r.u,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','t3-'||r.u||'@ensayo.invalid',
            jsonb_build_object('rol',r.rol,'sucursal_id',1), jsonb_build_object('nombre','T3 '||r.rol), now(), now());
  END LOOP;
  INSERT INTO productos (nombre,precio,stock,costo_promedio,costo_real,costo_sin_iva,costo_con_iva,sucursal_id)
    VALUES ('T3 A '||v_enc,2000,10,800,800,800,968,1) RETURNING id INTO v_a;
  INSERT INTO productos (nombre,precio,stock,sucursal_id) VALUES ('T3 B '||v_enc,500,0,1) RETURNING id INTO v_b;
  PERFORM set_config('request.headers','{"x-sucursal-id":"1"}',true);
  PERFORM set_config('request.jwt.claims',json_build_object('sub',v_enc,'role','authenticated')::text,true);
  PERFORM set_config('request.jwt.claim.sub',v_enc::text,true);
  SET LOCAL ROLE authenticated;

  -- A-01 proveedor nuevo
  BEGIN
    INSERT INTO proveedores (nombre,activo,sucursal_id) VALUES ('T3 proveedor',true,1) RETURNING id INTO v_prov;
    v_r := v_r || format('%s · A-01 el encargado crea un proveedor', CASE WHEN v_prov IS NOT NULL THEN 'pasa' ELSE 'FALLA' END);
  EXCEPTION WHEN OTHERS THEN v_r := v_r || format('FALLA · A-01 crear proveedor: %s', SQLERRM); END;

  -- A-02 compra de dos renglones: 10 x 1.000 y 5 x 200, IVA 21 %
  v_items := jsonb_build_array(
    jsonb_build_object('producto_id',v_a,'cantidad',10,'costo_unitario',1000,'subtotal',10000,'bonificacion',0,'porcentaje_iva',21,'condicion_iva','gravado','impuestos_internos',0),
    jsonb_build_object('producto_id',v_b,'cantidad',5,'costo_unitario',200,'subtotal',1000,'bonificacion',0,'porcentaje_iva',21,'condicion_iva','gravado','impuestos_internos',0));
  BEGIN
    v_j := registrar_compra_completa(p_proveedor_id=>v_prov,p_proveedor_nombre=>NULL,p_numero_factura=>'T3-1',p_fecha_compra=>v_hoy,
      p_subtotal=>11000,p_iva=>2310,p_otros_impuestos=>0,p_total=>13310,p_forma_pago=>'efectivo',p_notas=>NULL,p_usuario_id=>v_enc,
      p_items=>v_items,p_tipo_factura=>'FC',p_letra_comprobante=>'A',p_clave=>gen_random_uuid());
    v_c := (v_j->>'compra_id')::bigint;
    v_r := v_r || format('%s · A-02 el encargado guarda la compra (13.310) %s', CASE WHEN (v_j->>'success')::boolean THEN 'pasa' ELSE 'FALLA' END, CASE WHEN (v_j->>'success')::boolean THEN '' ELSE v_j::text END);
  EXCEPTION WHEN OTHERS THEN v_r := v_r || format('FALLA · A-02 guardar: %s', SQLERRM); END;

  -- A-03 stock y costos
  SELECT format('A %s u. a %s; B %s u. a %s', max(p.stock) FILTER (WHERE p.id=v_a), max(round(c.costo_promedio,2)) FILTER (WHERE c.id=v_a),
                max(p.stock) FILTER (WHERE p.id=v_b), max(round(c.costo_promedio,2)) FILTER (WHERE c.id=v_b)) INTO v_t
    FROM productos p JOIN (SELECT to_jsonb(x) j, (to_jsonb(x)->>'costo_promedio')::numeric costo_promedio, COALESCE(to_jsonb(x)->>'id',to_jsonb(x)->>'producto_id')::bigint id FROM costos_productos(ARRAY[v_a,v_b]) x) c ON c.id=p.id;
  v_r := v_r || format('%s · A-03 stock y costo promedio, leídos por el encargado: %s', CASE WHEN v_t='A 20 u. a 900.00; B 5 u. a 200.00' THEN 'pasa' ELSE 'FALLA' END, v_t);

  -- A-04 lotes
  BEGIN
    v_j := sincronizar_lotes_compra(v_c, jsonb_build_array(
      jsonb_build_object('producto_id',v_a,'fecha_vencimiento',v_hoy+60,'cantidad',6),
      jsonb_build_object('producto_id',v_a,'fecha_vencimiento',v_hoy+90,'cantidad',4)));
    SELECT string_agg(cantidad_restante::text,'+' ORDER BY fecha_vencimiento) INTO v_t FROM producto_lotes WHERE compra_id=v_c;
    v_r := v_r || format('%s · A-04 carga los vencimientos (6 y 4): %s', CASE WHEN v_t='6+4' THEN 'pasa' ELSE 'FALLA' END, v_t);
  EXCEPTION WHEN OTHERS THEN v_r := v_r || format('FALLA · A-04 vencimientos: %s', SQLERRM); END;

  -- A-05 lo que aprende el escáner, concepto de cargo nuevo y medidas
  BEGIN
    v_j := registrar_equivalencias_proveedor(v_prov, jsonb_build_array(jsonb_build_object('producto_id',v_a,'codigo_proveedor','X1','descripcion','T3 COLA','unidades_factura',NULL,'unidades_stock',NULL)));
    PERFORM asegurar_cargo_concepto('T3 flete '||left(v_enc::text,8),1,'gravado',true,true,'monto',NULL);
    PERFORM guardar_producto_medidas('[]'::jsonb);
    v_r := v_r || 'pasa · A-05 guarda lo que aprendió el escáner y un cargo nuevo'::text;
  EXCEPTION WHEN OTHERS THEN v_r := v_r || format('FALLA · A-05 equivalencias, cargo o medidas: %s', SQLERRM); END;

  -- A-06 ve el detalle
  SELECT count(*) INTO v_n FROM compras c JOIN compra_items i ON i.compra_id=c.id WHERE c.id=v_c AND c.total=13310 AND c.usuario_id=v_enc;
  v_r := v_r || format('%s · A-06 ve la compra y sus renglones (%s de 2), a su nombre', CASE WHEN v_n=2 THEN 'pasa' ELSE 'FALLA' END, v_n);

  -- A-07 no crea productos
  BEGIN
    INSERT INTO productos (nombre,precio,stock,sucursal_id) VALUES ('T3 no',1,0,1);
    v_r := v_r || 'FALLA · A-07 el encargado pudo crear un producto'::text;
  EXCEPTION WHEN insufficient_privilege THEN v_r := v_r || 'pasa · A-07 crear un producto sigue siendo sólo del admin'::text; END;

  -- A-08 anula
  BEGIN
    v_j := anular_compra_atomica(v_c, v_enc);
    RESET ROLE;
    SELECT format('A %s u. a %s; B %s u.; lotes %s', (SELECT stock FROM productos WHERE id=v_a),(SELECT round(costo_promedio,2) FROM productos WHERE id=v_a),
                  (SELECT stock FROM productos WHERE id=v_b),(SELECT count(*) FROM producto_lotes WHERE compra_id=v_c)) INTO v_t;
    v_r := v_r || format('%s · A-08 el encargado anula y todo vuelve: %s', CASE WHEN v_t='A 10 u. a 800.00; B 0 u.; lotes 0' THEN 'pasa' ELSE 'FALLA' END, v_t);
  EXCEPTION WHEN OTHERS THEN RESET ROLE; v_r := v_r || format('FALLA · A-08 anular: %s', SQLERRM); END;

  -- A-09 un preventista no
  PERFORM set_config('request.jwt.claims',json_build_object('sub',v_pre,'role','authenticated')::text,true);
  PERFORM set_config('request.jwt.claim.sub',v_pre::text,true);
  SET LOCAL ROLE authenticated;
  BEGIN
    v_j := registrar_compra_completa(p_proveedor_id=>v_prov,p_proveedor_nombre=>NULL,p_numero_factura=>'T3-2',p_fecha_compra=>v_hoy,
      p_subtotal=>11000,p_iva=>2310,p_otros_impuestos=>0,p_total=>13310,p_forma_pago=>'efectivo',p_notas=>NULL,p_usuario_id=>v_pre,
      p_items=>v_items,p_tipo_factura=>'FC',p_letra_comprobante=>'A');
    v_ok := NOT COALESCE((v_j->>'success')::boolean,false);
  EXCEPTION WHEN OTHERS THEN v_ok := true; END;
  RESET ROLE;
  v_r := v_r || format('%s · A-09 un preventista no puede cargar una compra', CASE WHEN v_ok THEN 'pasa' ELSE 'FALLA' END);
  RAISE EXCEPTION USING ERRCODE='ZZ001';
 EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL; END;
 IF EXISTS (SELECT 1 FROM unnest(v_r) x WHERE x LIKE 'FALLA%') THEN
   RAISE EXCEPTION USING MESSAGE = E'ENSAYO FALLÓ\n'||array_to_string(v_r,E'\n');
 END IF;
 RAISE EXCEPTION USING MESSAGE = 'ENSAYO OK (' || cardinality(v_r) || E' casos)\n'||array_to_string(v_r,E'\n');
END $e$;
