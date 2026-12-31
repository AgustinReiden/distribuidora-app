-- La nota de crédito de compra lleva la fecha del papel y resta en ese mes (decisiones del dueño del 29/12;
-- migraciones nota_compra_1 y nota_compra_2). Sólo para una base local: cambia _tablero_hoy() adentro de la
-- transacción que se deshace, para simular el día 3, el 4 y el 20. Compra del día 20 del mes pasado,
-- 10 x 1.000 + IVA 21 % = 12.100; nota por todo, con fecha 28 del mes pasado, cargada hoy. Todo revertido.
-- Contrato: registrar_nota_credito(..., p_fecha date DEFAULT NULL) y registrar_nota_credito_lote(..., p_fecha date DEFAULT NULL).
DO $e$
DECLARE
  v_hoy date := public._tablero_hoy();
  v_m0 date := date_trunc('month', public._tablero_hoy())::date;
  v_a0 date := (date_trunc('month', public._tablero_hoy()) - interval '1 month')::date;
  v_a1 date := date_trunc('month', public._tablero_hoy())::date - 1;
  v_fc date := v_a0 + 19; v_fn date := v_a0 + 27;
  v_enc uuid; v_adm uuid; v_r text[] := '{}'; v_j jsonb; v_c bigint; v_c2 bigint; v_p bigint; v_p2 bigint; v_l bigint; v_nota bigint;
  a jsonb; h jsonb; a2 jsonb; h2 jsonb; ea jsonb; ea2 jsonb; v_t text; v_t2 text; v_t3 text; v_n int; v_modo text; v_d date; v_caso record; v_ok boolean;
BEGIN
 BEGIN
  CREATE FUNCTION pg_temp.u(p_rol text) RETURNS uuid LANGUAGE plpgsql AS $f$
  DECLARE v uuid := gen_random_uuid(); BEGIN
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (v,'00000000-0000-0000-0000-000000000000','authenticated','authenticated','t3-'||v||'@ensayo.invalid',
            jsonb_build_object('rol',p_rol,'sucursal_id',1), jsonb_build_object('nombre','T3 '||p_rol), now(), now()); RETURN v; END $f$;
  CREATE FUNCTION pg_temp.como(p uuid) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN
    PERFORM set_config('request.jwt.claims', CASE WHEN p IS NULL THEN '' ELSE json_build_object('sub',p,'role','authenticated')::text END, true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p::text,''), true);
    PERFORM set_config('request.headers', CASE WHEN p IS NULL THEN '' ELSE '{"x-sucursal-id":"1"}' END, true); END $f$;
  CREATE FUNCTION pg_temp.hoy(p date) RETURNS void LANGUAGE plpgsql AS $f$ BEGIN
    EXECUTE format('CREATE OR REPLACE FUNCTION public._tablero_hoy() RETURNS date LANGUAGE sql STABLE SET search_path TO ''public'', ''pg_temp'' AS $q$ SELECT %L::date $q$', p); END $f$;
  CREATE FUNCTION pg_temp.prod() RETURNS bigint LANGUAGE sql AS $f$
    INSERT INTO public.productos (nombre,precio,stock,costo_promedio,costo_real,costo_sin_iva,costo_con_iva,sucursal_id)
    VALUES ('T3 '||gen_random_uuid(),2000,10,800,800,800,968,1) RETURNING id $f$;
  CREATE FUNCTION pg_temp.compra(p_u uuid, p_p bigint, p_f date) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v jsonb; BEGIN PERFORM pg_temp.como(p_u);
    v := public.registrar_compra_completa(p_proveedor_id=>NULL,p_proveedor_nombre=>'T3',p_numero_factura=>'T3-'||left(gen_random_uuid()::text,8),p_fecha_compra=>p_f,
      p_subtotal=>10000,p_iva=>2100,p_otros_impuestos=>0,p_total=>12100,p_forma_pago=>'efectivo',p_notas=>NULL,p_usuario_id=>p_u,
      p_items=>jsonb_build_array(jsonb_build_object('producto_id',p_p,'cantidad',10,'costo_unitario',1000,'subtotal',10000,'bonificacion',0,'porcentaje_iva',21,'condicion_iva','gravado','impuestos_internos',0)),
      p_tipo_factura=>'FC',p_letra_comprobante=>'A');
    IF NOT (v->>'success')::boolean THEN RAISE EXCEPTION 'compra: %', v; END IF; RETURN (v->>'compra_id')::bigint; END $f$;
  -- modo: devolucion | ajuste | lote. p_con: manda la fecha. Devuelve {success, id, error}. No lanza.
  CREATE FUNCTION pg_temp.nota(p_u uuid, p_modo text, p_ref bigint, p_p bigint, p_con boolean, p_f date, p_n integer DEFAULT 10) RETURNS jsonb LANGUAGE plpgsql AS $f$
  DECLARE v jsonb; q text; f text := CASE WHEN p_con THEN format(', p_fecha => %L::date', p_f) ELSE '' END; BEGIN PERFORM pg_temp.como(p_u);
    BEGIN
      IF p_modo = 'lote' THEN
        q := format('SELECT public.registrar_nota_credito_lote(p_lote_id=>%s,p_cantidad=>%s,p_numero_nota=>%L,p_motivo=>%L%s)', p_ref,p_n,'T3-N','t3',f);
      ELSE
        q := format('SELECT public.registrar_nota_credito(p_compra_id=>%s,p_numero_nota=>%L,p_motivo=>%L,p_subtotal=>%s,p_iva=>%s,p_total=>%s,p_usuario_id=>%L::uuid,p_items=>%L::jsonb,p_impuestos_internos=>%s%s)',
          p_ref,'T3-N','t3', CASE p_modo WHEN 'ajuste' THEN 1000 ELSE p_n*1000 END, CASE p_modo WHEN 'ajuste' THEN 210 ELSE p_n*210 END, CASE p_modo WHEN 'ajuste' THEN 1210 ELSE p_n*1210 END, p_u,
          CASE p_modo WHEN 'ajuste' THEN '[]' ELSE jsonb_build_array(jsonb_build_object('producto_id',p_p,'cantidad',p_n,'costo_unitario',1000,'subtotal',p_n*1000))::text END,
          CASE p_modo WHEN 'ajuste' THEN '0' ELSE 'NULL' END, f);
      END IF;
      EXECUTE q INTO v;
      RETURN jsonb_build_object('success', COALESCE((v->>'success')::boolean,(v->>'ok')::boolean,false), 'id', v->>'nota_credito_id', 'error', v->>'error');
    EXCEPTION WHEN undefined_function THEN RETURN jsonb_build_object('success',false,'sin_parametro',true,'error','la base no recibe la fecha de la nota');
      WHEN OTHERS THEN RETURN jsonb_build_object('success',false,'error',SQLERRM); END; END $f$;
  CREATE FUNCTION pg_temp.mes(d date, h date) RETURNS jsonb LANGUAGE plpgsql AS $f$
  DECLARE p jsonb; g jsonb; m jsonb; b numeric; BEGIN PERFORM pg_temp.como(NULL);
    p := public.posicion_fiscal(1,d,h)->'compras'; g := public.reporte_gerencial(1,d,h);
    SELECT e INTO m FROM jsonb_array_elements(g->'mensual') e WHERE e->>'mes'=to_char(d,'YYYY-MM');
    b := (public.bot_compras_periodo(d,h,1)->>'compras_notas_credito')::numeric;
    RETURN jsonb_build_object('iva',(p->>'iva_credito')::numeric,'compras',(g->'kpis'->>'compras')::numeric,'mensual',(m->>'compras')::numeric,
      'desc',(g->'kpis'->>'descuentos_proveedores')::numeric,'bot',b); END $f$;
  CREATE FUNCTION pg_temp.dif(x jsonb, y jsonb) RETURNS text LANGUAGE sql AS $f$
    SELECT format('compras %s · mensual %s · IVA a favor %s · descuentos %s · bot %s', round((y->>'compras')::numeric-(x->>'compras')::numeric),round((y->>'mensual')::numeric-(x->>'mensual')::numeric),
      round((y->>'iva')::numeric-(x->>'iva')::numeric),round((y->>'desc')::numeric-(x->>'desc')::numeric),round((y->>'bot')::numeric-(x->>'bot')::numeric)) $f$;
  CREATE FUNCTION pg_temp.v(ok boolean, id text, txt text) RETURNS text LANGUAGE sql AS $f$ SELECT CASE WHEN ok THEN 'pasa' ELSE 'FALLA' END||' · '||id||' '||txt $f$;
  v_enc := pg_temp.u('encargado'); v_adm := pg_temp.u('admin');
  -- El tope de fábrica, tenga lo que tenga esta base.
  EXECUTE 'UPDATE public.politicas_comerciales SET dias_nota_compra_mes_anterior = DEFAULT';

  -- B-01..B-04: devolución, ajuste y lote con la fecha del papel, cargados hoy por un admin (el encargado tiene tope: B-14)
  FOREACH v_modo IN ARRAY ARRAY['devolucion','ajuste','lote'] LOOP
    v_p := pg_temp.prod(); v_c := pg_temp.compra(v_enc, v_p, v_fc); v_l := v_c;
    IF v_modo='lote' THEN
      PERFORM public.sincronizar_lotes_compra(v_c, jsonb_build_array(jsonb_build_object('producto_id',v_p,'fecha_vencimiento',v_hoy+60,'cantidad',10)));
      SELECT id INTO v_l FROM public.producto_lotes WHERE compra_id=v_c; END IF;
    a := pg_temp.mes(v_a0,v_a1); h := pg_temp.mes(v_m0,v_hoy);
    v_j := pg_temp.nota(v_adm,v_modo,v_l,v_p,true,v_fn);
    IF NOT (v_j->>'success')::boolean THEN
      v_r := v_r || pg_temp.v(false,'B-01 '||v_modo,'con la fecha del mes pasado: '||(v_j->>'error'));
      v_r := v_r || pg_temp.v(false,'B-09 '||v_modo,'anularla la saca del mes pasado: no se pudo cargar con esa fecha');
    ELSE
      v_nota := (v_j->>'id')::bigint; a2 := pg_temp.mes(v_a0,v_a1); h2 := pg_temp.mes(v_m0,v_hoy);
      v_t := pg_temp.dif(a,a2); v_t2 := pg_temp.dif(h,h2);
      v_r := v_r || pg_temp.v(v_t = CASE v_modo WHEN 'ajuste' THEN 'compras -1210 · mensual -1210 · IVA a favor -210 · descuentos 1000 · bot 1210'
          ELSE 'compras -12100 · mensual -12100 · IVA a favor -2100 · descuentos 0 · bot 12100' END
        AND v_t2='compras 0 · mensual 0 · IVA a favor 0 · descuentos 0 · bot 0', 'B-01 '||v_modo, format('mes pasado: %s | este mes: %s', v_t, v_t2));
      PERFORM pg_temp.como(v_enc);
      v_j := public.anular_nota_credito_compra(v_nota,'t3');
      v_r := v_r || pg_temp.v((v_j->>'success')::boolean AND pg_temp.mes(v_a0,v_a1)=a AND pg_temp.mes(v_m0,v_hoy)=h,'B-09 '||v_modo,'anulada, los dos meses vuelven a como estaban');
    END IF;
  END LOOP;

  -- B-05/B-06 fechas que no van; B-07 el mismo día de la compra sí
  FOREACH v_modo IN ARRAY ARRAY['devolucion','ajuste','lote'] LOOP
    v_p := pg_temp.prod(); v_c := pg_temp.compra(v_enc, v_p, v_fc); v_l := v_c;
    IF v_modo='lote' THEN
      PERFORM public.sincronizar_lotes_compra(v_c, jsonb_build_array(jsonb_build_object('producto_id',v_p,'fecha_vencimiento',v_hoy+60,'cantidad',10)));
      SELECT id INTO v_l FROM public.producto_lotes WHERE compra_id=v_c; END IF;
    v_j := pg_temp.nota(v_enc,v_modo,v_l,v_p,true,v_hoy+1);
    v_r := v_r || pg_temp.v(NOT (v_j->>'success')::boolean AND NOT v_j ? 'sin_parametro' AND v_j->>'error' ~* 'fecha','B-05 '||v_modo,'fecha de mañana, rechazada con su motivo: '||COALESCE(v_j->>'error','entró'));
    v_j := pg_temp.nota(v_adm,v_modo,v_l,v_p,true,v_hoy+1);
    v_r := v_r || pg_temp.v(NOT (v_j->>'success')::boolean AND NOT v_j ? 'sin_parametro' AND v_j->>'error' ~* 'fecha','B-05 '||v_modo||' admin','tampoco para un admin: '||COALESCE(v_j->>'error','entró'));
    v_j := pg_temp.nota(v_adm,v_modo,v_l,v_p,true,v_fc-1);
    v_r := v_r || pg_temp.v(NOT (v_j->>'success')::boolean AND NOT v_j ? 'sin_parametro' AND v_j->>'error' ~* 'fecha','B-06 '||v_modo,'fecha anterior a la compra, rechazada con su motivo: '||COALESCE(v_j->>'error','entró'));
    SELECT count(*) INTO v_n FROM public.notas_credito WHERE compra_id=v_c;
    v_j := pg_temp.nota(v_adm,v_modo,v_l,v_p,true,v_fc);
    SELECT max(fecha) INTO v_d FROM public.notas_credito WHERE compra_id=v_c;
    v_r := v_r || pg_temp.v((v_j->>'success')::boolean AND v_n=0 AND v_d=v_fc,'B-07 '||v_modo,'el mismo día de la compra entra: '||COALESCE(v_j->>'error','ok'));
  END LOOP;

  -- B-08 sin fecha (app sin actualizar): hoy, como siempre. B-10: stock, lote y promedio no dependen de la fecha. B-11: estado de resultados.
  FOREACH v_modo IN ARRAY ARRAY['devolucion','lote'] LOOP
    v_p := pg_temp.prod(); v_c := pg_temp.compra(v_enc,v_p,v_fc); v_p2 := pg_temp.prod(); v_c2 := pg_temp.compra(v_enc,v_p2,v_fc);
    PERFORM public.sincronizar_lotes_compra(v_c, jsonb_build_array(jsonb_build_object('producto_id',v_p,'fecha_vencimiento',v_hoy+60,'cantidad',10)));
    PERFORM public.sincronizar_lotes_compra(v_c2, jsonb_build_array(jsonb_build_object('producto_id',v_p2,'fecha_vencimiento',v_hoy+60,'cantidad',10)));
    v_l := CASE v_modo WHEN 'lote' THEN (SELECT id FROM public.producto_lotes WHERE compra_id=v_c) ELSE v_c END;
    v_j := pg_temp.nota(v_enc,v_modo,v_l,v_p,false,NULL);
    SELECT max(fecha) INTO v_d FROM public.notas_credito WHERE compra_id=v_c;
    v_r := v_r || pg_temp.v((v_j->>'success')::boolean AND v_d=v_hoy,'B-08 '||v_modo,'sin mandar la fecha queda con la de hoy (app sin actualizar)');
    PERFORM pg_temp.como(v_adm); ea := public.estado_resultados(1,v_a0)->'actual';
    v_l := CASE v_modo WHEN 'lote' THEN (SELECT id FROM public.producto_lotes WHERE compra_id=v_c2) ELSE v_c2 END;
    v_j := pg_temp.nota(v_adm,v_modo,v_l,v_p2,true,v_fn);
    PERFORM pg_temp.como(v_adm); ea2 := public.estado_resultados(1,v_a0)->'actual';
    SELECT string_agg(DISTINCT x.t, ' <> ') INTO v_t3 FROM (SELECT string_agg(i.desde::text||'='||round(i.iva,4),';' ORDER BY i.orden) t FROM public._eerr_iva_unitario(v_a0::timestamptz, now()+interval '1 day') i WHERE i.producto_id IN (v_p,v_p2) GROUP BY i.producto_id) x;
    SELECT string_agg(format('stock %s, promedio %s, en lote %s', p.stock, round(p.costo_promedio,2),(SELECT sum(cantidad_restante) FROM public.producto_lotes WHERE producto_id=p.id)),' | ' ORDER BY p.id), count(DISTINCT (p.stock,round(p.costo_promedio,4)))
      INTO v_t, v_n FROM public.productos p WHERE p.id IN (v_p,v_p2);
    v_r := v_r || pg_temp.v((v_j->>'success')::boolean AND v_n=1,'B-10 '||v_modo,'con fecha vieja deja lo mismo que sin fecha: '||COALESCE(v_j->>'error',v_t));
    v_r := v_r || pg_temp.v((v_j->>'success')::boolean AND ea=ea2 AND v_t3 NOT LIKE '%<>%','B-11 '||v_modo,'el estado de resultados del mes pasado no cambia por una devolución: '||COALESCE(v_j->>'error',v_t3));
  END LOOP;
  -- B-11 parcial: devolviendo 4 de 10 queda IVA de compra en lo que está en el depósito (con todo devuelto da 0 siempre). Se suma en la fase 2.
  v_p := pg_temp.prod(); v_c := pg_temp.compra(v_enc,v_p,v_fc); v_p2 := pg_temp.prod(); v_c2 := pg_temp.compra(v_enc,v_p2,v_fc);
  PERFORM pg_temp.nota(v_enc,'devolucion',v_c,v_p,false,NULL,4);
  v_j := pg_temp.nota(v_adm,'devolucion',v_c2,v_p2,true,v_fn,4);
  SELECT string_agg(DISTINCT x.t, ' <> '), max(x.m) > 0 INTO v_t3, v_ok FROM (SELECT string_agg(i.desde::text||'='||round(i.iva,4),';' ORDER BY i.orden) t, max(i.iva) m FROM public._eerr_iva_unitario(v_a0::timestamptz, now()+interval '1 day') i WHERE i.producto_id IN (v_p,v_p2) GROUP BY i.producto_id) x;
  v_r := v_r || pg_temp.v((v_j->>'success')::boolean AND v_ok AND v_t3 NOT LIKE '%<>%','B-11 parcial','devolviendo 4 de 10, el IVA de lo vendido es el mismo con una fecha o con otra: '||COALESCE(v_j->>'error',v_t3));
  -- B-12 el descuento sin mercadería sí entra en el resultado de su mes
  v_p := pg_temp.prod(); v_c := pg_temp.compra(v_enc,v_p,v_fc);
  PERFORM pg_temp.como(v_adm); ea := public.estado_resultados(1,v_a0)->'actual'->'margen_bruto';
  v_j := pg_temp.nota(v_adm,'ajuste',v_c,v_p,true,v_fn);
  PERFORM pg_temp.como(v_adm); ea2 := public.estado_resultados(1,v_a0)->'actual'->'margen_bruto';
  v_r := v_r || pg_temp.v((v_j->>'success')::boolean AND (ea2->>'descuentos_proveedores')::numeric-(ea->>'descuentos_proveedores')::numeric=1000,'B-12','un descuento de 1.000 con fecha del mes pasado mejora 1.000 el resultado de ese mes: '||COALESCE(v_j->>'error','ok'));
  -- B-14 el encargado: cualquier fecha del mes en curso y, hasta el día 3 inclusive, también del mes anterior (decisión del dueño
  -- del 29/12). «Hoy» se simula cambiando _tablero_hoy() dentro de esta transacción, que se deshace.
  -- B-15 el número es de la sucursal y lo cambia sólo un admin: politicas_comerciales.dias_nota_compra_mes_anterior.
  FOREACH v_modo IN ARRAY ARRAY['devolucion','ajuste','lote'] LOOP
    FOR v_caso IN SELECT * FROM (VALUES
        ( 3, v_a0,     true,  'el día 3, una del 1 del mes anterior'),
        ( 3, v_a1,     true,  'el día 3, una del último día del mes anterior'),
        ( 3, v_a0 - 1, false, 'el día 3, una de dos meses atrás'),
        ( 4, v_a1,     false, 'el día 4, una del último día del mes anterior'),
        ( 4, v_m0,     true,  'el día 4, una del 1 de este mes'),
        (20, v_m0 + 9, true,  'el día 20, una del día 10 de este mes')) AS t(dia, fecha, entra, txt) LOOP
      PERFORM pg_temp.hoy(v_m0 + v_caso.dia - 1);
      v_p := pg_temp.prod(); v_c := pg_temp.compra(v_enc, v_p, v_a0 - 20); v_l := v_c;
      IF v_modo='lote' THEN
        PERFORM public.sincronizar_lotes_compra(v_c, jsonb_build_array(jsonb_build_object('producto_id',v_p,'fecha_vencimiento',v_m0+90,'cantidad',10)));
        SELECT id INTO v_l FROM public.producto_lotes WHERE compra_id=v_c; END IF;
      v_j := pg_temp.nota(v_enc,v_modo,v_l,v_p,true,v_caso.fecha);
      SELECT count(*), max(fecha) INTO v_n, v_d FROM public.notas_credito WHERE compra_id=v_c;
      v_r := v_r || pg_temp.v(CASE WHEN v_caso.entra THEN (v_j->>'success')::boolean AND v_d=v_caso.fecha
          ELSE NOT (v_j->>'success')::boolean AND v_n=0 AND v_j->>'error' ~* 'hasta el día 3' AND v_j->>'error' ~* 'admin' END,
        'B-14 '||v_modo, v_caso.txt||CASE WHEN v_caso.entra THEN ', entra: ' ELSE ', no, y dice hasta cuándo y quién puede: ' END||COALESCE(v_j->>'error','ok'));
    END LOOP;
    -- lo mismo que el día 4 no carga el encargado, sí un admin
    PERFORM pg_temp.hoy(v_m0 + 3);
    v_p := pg_temp.prod(); v_c := pg_temp.compra(v_enc, v_p, v_a0 - 20); v_l := v_c;
    IF v_modo='lote' THEN
      PERFORM public.sincronizar_lotes_compra(v_c, jsonb_build_array(jsonb_build_object('producto_id',v_p,'fecha_vencimiento',v_m0+90,'cantidad',10)));
      SELECT id INTO v_l FROM public.producto_lotes WHERE compra_id=v_c; END IF;
    v_j := pg_temp.nota(v_adm,v_modo,v_l,v_p,true,v_a0-1);
    v_r := v_r || pg_temp.v((v_j->>'success')::boolean,'B-14 '||v_modo||' admin','el día 4, un admin carga una de dos meses atrás: '||COALESCE(v_j->>'error','ok'));
  END LOOP;
  BEGIN
    EXECUTE 'SELECT string_agg(DISTINCT dias_nota_compra_mes_anterior::text, '','') FROM public.politicas_comerciales' INTO v_t;
    PERFORM pg_temp.como(v_enc);
    BEGIN EXECUTE 'SELECT public.actualizar_dias_nota_compra_mes_anterior(5)'; v_t2 := 'entró'; EXCEPTION WHEN undefined_function THEN RAISE; WHEN OTHERS THEN v_t2 := 'rechazado'; END;
    PERFORM pg_temp.como(v_adm); EXECUTE 'SELECT public.actualizar_dias_nota_compra_mes_anterior(5)';
    BEGIN EXECUTE 'SELECT public.actualizar_dias_nota_compra_mes_anterior(31)'; v_t3 := 'entró'; EXCEPTION WHEN undefined_function THEN RAISE; WHEN OTHERS THEN v_t3 := 'rechazado'; END;
    PERFORM pg_temp.hoy(v_m0 + 4);
    v_p := pg_temp.prod(); v_c := pg_temp.compra(v_enc, v_p, v_fc); v_j := pg_temp.nota(v_enc,'ajuste',v_c,v_p,true,v_a1);
    EXECUTE 'SELECT count(*) FROM public.politicas_comerciales WHERE sucursal_id<>1 AND dias_nota_compra_mes_anterior<>3' INTO v_n;
    v_r := v_r || pg_temp.v(v_t='3' AND v_t2='rechazado' AND v_t3='rechazado' AND (v_j->>'success')::boolean AND v_n=0,'B-15',
      format('arranca en 3 (%s); el encargado no lo cambia (%s); hasta 30 (31: %s); con 5, el día 5 entra una del mes anterior (%s); la otra sucursal no se mueve', v_t, v_t2, v_t3, COALESCE(v_j->>'error','ok')));
    PERFORM pg_temp.como(v_adm); EXECUTE 'SELECT public.actualizar_dias_nota_compra_mes_anterior(0)';
    PERFORM pg_temp.hoy(v_m0);
    v_p := pg_temp.prod(); v_c := pg_temp.compra(v_enc, v_p, v_fc); v_j := pg_temp.nota(v_enc,'ajuste',v_c,v_p,true,v_a1);
    v_r := v_r || pg_temp.v(NOT (v_j->>'success')::boolean AND v_j->>'error' ~* 'admin','B-15 con 0','con 0, ni el día 1 entra una del mes anterior: '||COALESCE(v_j->>'error','entró'));
  EXCEPTION WHEN undefined_column OR undefined_function THEN v_r := v_r || pg_temp.v(false,'B-15','el número no existe todavía'); END;
  -- B-13 una sola función de cada una y sin permiso para anon
  SELECT count(*), string_agg(DISTINCT has_function_privilege('anon',oid,'EXECUTE')::text,',') INTO v_n, v_t FROM pg_proc WHERE proname IN ('registrar_nota_credito','registrar_nota_credito_lote') AND pronamespace='public'::regnamespace;
  v_r := v_r || pg_temp.v(v_n=2 AND v_t='false','B-13','una sola versión de cada función y ninguna abierta sin sesión');
  RAISE EXCEPTION USING ERRCODE='ZZ001';
 EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL; END;
 IF EXISTS (SELECT 1 FROM unnest(v_r) x WHERE x LIKE 'FALLA%') THEN
   RAISE EXCEPTION USING MESSAGE = E'ENSAYO FALLÓ\n'||array_to_string(v_r,E'\n');
 END IF;
 RAISE EXCEPTION USING MESSAGE = 'ENSAYO OK (' || cardinality(v_r) || E' casos)\n'||array_to_string(v_r,E'\n');
END $e$;
