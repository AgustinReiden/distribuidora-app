-- Ensayo de «desde qué día cierra las cajas cada sucursal» y del aviso de las que quedaron sin cerrar.
--
-- Una sucursal con fecha (politicas_comerciales.cierra_cajas_desde) cuenta sus cajas sin cerrar desde ese
-- día y no las pierde a la semana; una sin fecha sigue con los últimos 7 días (#1455). En las dos se
-- esperan más de 2 días. La cuenta es una, _cajas_sin_cerrar: la leen la app (cajas_sin_cerrar) y el
-- resumen de Telegram (bot_metricas_admin_dia).
--
-- Un único DO que arma dos sucursales propias y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO
-- FALLÓ): no deja rastro. Corre sobre la base de CI y usa el día argentino (`_tablero_hoy()`). La semilla
-- de la migración (qué sucursal arranca y cuándo) no se mira acá: el admin la puede cambiar.
--
--   C1 · con fecha hace 20 días cuenta las de hace 12, 9, 8, 6 y 5 (entrega, cobro suelto, gasto, pago al
--        personal y entrega); no la de hace 25, ni las de hace 2 y 1, ni un pago al personal revertido.
--   C2 · la app da lo mismo que Telegram, a admin y a encargado; al preventista y al chofer, nada.
--   C3 · el JSON de Telegram trae el renglón de la sucursal con fecha, y no el de la otra; la Red suma las dos.
--   C4 · con la fecha por delante, 0; la caja del mismo día de la fecha cuenta.
--   C5 · cerrar una la saca y es la última cerrada; una en disconformidad sigue contando y no es la última
--        cerrada; resuelta, sale.
--   C6 · sin fecha, los últimos 7 días y sin renglón propio (regresión).
--   F1 · el admin la cambia y la quita, y vale sólo para su sucursal; el encargado la lee y no la cambia;
--        el preventista ni la lee ni la cambia; 'infinity' se rechaza, por la RPC y por la tabla.
--   F2 · por REST nadie la lee ni la escribe, y la cuenta de server no la llama un usuario.

DO $ensayo$
DECLARE
  v_hoy  date := public._tablero_hoy();
  v_tag  text := 'CCD ' || left(gen_random_uuid()::text, 8);
  v_ad   uuid := gen_random_uuid();
  v_en   uuid := gen_random_uuid();
  v_pr   uuid := gen_random_uuid();
  v_ch   uuid := gen_random_uuid();
  v_ch2  uuid := gen_random_uuid();
  v_s    bigint;  -- con fecha
  v_t    bigint;  -- sin fecha
  v_red  int;
  v_txt  text;
  v_fallas text[] := '{}';
  c_leer constant text := $q$SELECT COALESCE(cierra_cajas_desde::text, 'sin fecha') FROM public.politica_comercial_reservada()$q$;
  c_cierre constant jsonb := '{"vistos":[],"guardar":[],"quitar":[],"pagos_personal_visto":0,"efectivo_contado":0}';
BEGIN
  INSERT INTO sucursales (nombre, activa) VALUES (v_tag || ' S', true) RETURNING id INTO v_s;
  INSERT INTO sucursales (nombre, activa) VALUES (v_tag || ' T', true) RETURNING id INTO v_t;
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ccd-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', v_s), jsonb_build_object('nombre', v_tag || ' ' || u.rol), now(), now()
    FROM (VALUES (v_ad, 'admin'), (v_en, 'encargado'), (v_pr, 'preventista'), (v_ch, 'transportista'), (v_ch2, 'transportista')) AS u(id, rol);
  INSERT INTO usuario_sucursales (usuario_id, sucursal_id) VALUES (v_ad, v_t), (v_ch, v_t), (v_ch2, v_t);

  -- ---------------------------------------------------------------- helpers -
  CREATE FUNCTION pg_temp.soy(p_uid uuid, p_suc bigint) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
  END $f$;
  -- Una consulta de un valor como authenticated; el error, como texto.
  CREATE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM pg_temp.soy(p_uid, p_suc);
    BEGIN
      SET LOCAL ROLE authenticated;
      EXECUTE p_sql INTO v;
      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      v := 'ERROR ' || SQLSTATE || ': ' || SQLERRM;
    END;
    RETURN COALESCE(v, 'nada');
  END $f$;
  -- 'cuántas/días de la más vieja/última cerrada (en días atrás)', como lo ve la app.
  CREATE FUNCTION pg_temp.app(p_uid uuid, p_suc bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.como(p_uid, p_suc, $q$SELECT format('%s/%s/%s', cantidad, dias_mas_vieja,
      COALESCE((public._tablero_hoy() - ultima_cerrada)::text, 'nunca')) FROM public.cajas_sin_cerrar()$q$);
  $f$;
  -- El bloque de Telegram, pedido por el server.
  CREATE FUNCTION pg_temp.bot(p_suc bigint) RETURNS jsonb LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims', '', true), set_config('request.headers', '', true);
    RETURN public.bot_metricas_admin_dia(public._tablero_hoy() - 1, p_suc)::jsonb->'rendiciones_pendientes';
  END $f$;
  CREATE FUNCTION pg_temp.telegram(p_suc bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT format('%s/%s', j->>'count', j->>'dias_mas_vieja') FROM pg_temp.bot(p_suc) j;
  $f$;
  -- Una boleta entregada hace n días.
  CREATE FUNCTION pg_temp.entrega(p_suc bigint, p_ch uuid, p_uid uuid, p_n int) RETURNS void LANGUAGE sql AS $f$
    INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                         sucursal_id, transportista_id, fecha_entrega, tipo_factura)
    SELECT c.id, public._tablero_hoy() - p_n, 'entregado', 1000, 0, 'pendiente', 'app', p_uid, p_uid, p_suc, p_ch,
           (public._tablero_hoy() - p_n + time '11:00') AT TIME ZONE 'America/Argentina/Tucuman', 'ZZ'
      FROM clientes c WHERE c.sucursal_id = p_suc;
  $f$;
  CREATE FUNCTION pg_temp.cobro(p_suc bigint, p_ch uuid, p_n int) RETURNS void LANGUAGE sql AS $f$
    INSERT INTO pagos (cliente_id, monto, forma_pago, sucursal_id, fecha, usuario_id, cobrado_por, a_cuenta)
    SELECT c.id, 500, 'efectivo', p_suc, public._tablero_hoy() - p_n, p_ch, p_ch, true FROM clientes c WHERE c.sucursal_id = p_suc;
  $f$;

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag, v_tag, 'Calle CCD 1', v_s), (v_tag, v_tag, 'Calle CCD 2', v_t);
  v_red := (pg_temp.bot(NULL)->>'count')::int;

  -- ----------------------------------------------------------------- datos --
  PERFORM pg_temp.entrega(v_s, v_ch, v_ad, n) FROM unnest(ARRAY[25, 12, 5, 2, 1]) n;
  PERFORM pg_temp.cobro(v_s, v_ch2, 9);
  INSERT INTO gasto_rubros (nombre, grupo) VALUES (v_tag, 'otros');
  INSERT INTO gastos (sucursal_id, fecha, rubro_id, monto_total, comprobante, mes_imputado, origen_pago,
                      rendicion_transportista_id, rendicion_fecha, creado_por)
  SELECT v_s, v_hoy - 8, r.id, 100, 'ninguno', date_trunc('month', v_hoy - 8)::date, 'rendicion', v_ch2, v_hoy - 8, v_ad
    FROM gasto_rubros r WHERE r.nombre = v_tag;
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por) VALUES (v_s, v_tag, 'transportista', v_ad);
  INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, observacion, creado_por,
                                    rendicion_transportista_id, rendicion_fecha, rendicion_sucursal_id)
  SELECT e.id, v_hoy - n, 'pago', -100 * n, v_tag, v_ad, v_ch2, v_hoy - n, v_s
    FROM empleados e, unnest(ARRAY[10, 6]) n WHERE e.nombre = v_tag;
  INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, observacion, creado_por, revierte_id,
                                    rendicion_transportista_id, rendicion_fecha, rendicion_sucursal_id)
  SELECT m.empleado_id, m.fecha, m.tipo, -m.monto, m.observacion, m.creado_por, m.id,
         m.rendicion_transportista_id, m.rendicion_fecha, m.rendicion_sucursal_id
    FROM empleado_movimientos m WHERE m.observacion = v_tag AND m.fecha = v_hoy - 10;
  PERFORM pg_temp.entrega(v_t, v_ch, v_ad, n) FROM unnest(ARRAY[25, 12, 8, 7, 3, 2]) n;
  PERFORM pg_temp.cobro(v_t, v_ch2, 4);

  -- -------------------------------------------------------------------- F1 --
  v_txt := pg_temp.como(v_ad, v_s, format('SELECT public.actualizar_cierra_cajas_desde(%L::date)::text', v_hoy - 20));
  IF v_txt <> (v_hoy - 20)::text OR pg_temp.como(v_ad, v_s, c_leer) <> v_txt THEN
    v_fallas := v_fallas || format('F1 · el admin la puso hace 20 días: contestó «%s» y lee «%s»', v_txt, pg_temp.como(v_ad, v_s, c_leer));
  END IF;
  IF EXISTS (SELECT 1 FROM politicas_comerciales WHERE sucursal_id = v_t AND cierra_cajas_desde IS NOT NULL) THEN
    v_fallas := v_fallas || 'F1 · cambiar la de una sucursal le puso fecha a la otra'::text;
  END IF;
  IF pg_temp.como(v_en, v_s, c_leer) <> (v_hoy - 20)::text OR pg_temp.como(v_pr, v_s, c_leer) <> 'nada' THEN
    v_fallas := v_fallas || format('F1 · el encargado lee «%s» y el preventista «%s»; se esperaba la fecha y nada',
                                   pg_temp.como(v_en, v_s, c_leer), pg_temp.como(v_pr, v_s, c_leer));
  END IF;
  SELECT string_agg(x.r, ' | ') INTO v_txt
    FROM (SELECT pg_temp.como(u, v_s, 'SELECT public.actualizar_cierra_cajas_desde(NULL)::text') AS r
            FROM unnest(ARRAY[v_en, v_pr, v_ch]) u) x
   WHERE x.r NOT LIKE 'ERROR 42501: %admin%';
  IF v_txt IS NOT NULL THEN
    v_fallas := v_fallas || format('F1 · quien no es admin quiso quitarla y le contestó «%s»', v_txt);
  END IF;
  v_txt := pg_temp.como(v_ad, v_s, $q$SELECT public.actualizar_cierra_cajas_desde('infinity')::text$q$);
  IF v_txt NOT LIKE 'ERROR 22023:%' THEN
    v_fallas := v_fallas || format('F1 · una fecha infinita se guardó: «%s»', v_txt);
  END IF;
  BEGIN
    UPDATE politicas_comerciales SET cierra_cajas_desde = '-infinity' WHERE sucursal_id = v_s;
    v_fallas := v_fallas || 'F1 · la tabla acepta una fecha infinita'::text;
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- --------------------------------------------------------------- C1 a C3 --
  IF pg_temp.telegram(v_s) <> '5/12' THEN
    v_fallas := v_fallas || format('C1 · con fecha hace 20 días, Telegram cuenta %s; se esperaba 5/12', pg_temp.telegram(v_s));
  END IF;
  v_txt := concat_ws(' | ', pg_temp.app(v_ad, v_s), pg_temp.app(v_en, v_s), pg_temp.app(v_pr, v_s), pg_temp.app(v_ch, v_s));
  IF v_txt <> '5/12/nunca | 5/12/nunca | nada | nada' THEN
    v_fallas := v_fallas || format('C2 · admin, encargado, preventista y chofer ven «%s»; se esperaba 5/12/nunca los dos primeros y nada los otros', v_txt);
  END IF;
  v_txt := pg_temp.como(v_ad, v_s, $q$SELECT concat_ws('/', sucursal_id, sucursal, cierra_desde, mas_vieja) FROM public.cajas_sin_cerrar()$q$);
  IF v_txt <> concat_ws('/', v_s, v_tag || ' S', v_hoy - 20, v_hoy - 12) THEN
    v_fallas := v_fallas || format('C2 · la app recibe «%s»', v_txt);
  END IF;
  IF pg_temp.bot(v_s)->'sucursales' IS DISTINCT FROM jsonb_build_array(jsonb_build_object(
       'sucursal', v_tag || ' S', 'cantidad', 5, 'mas_vieja', v_hoy - 12, 'ultima_cerrada', NULL)) THEN
    v_fallas := v_fallas || format('C3 · el renglón de la sucursal en Telegram es %s', pg_temp.bot(v_s)->'sucursales');
  END IF;
  SELECT string_agg(x->>'sucursal', ' | ') INTO v_txt FROM jsonb_array_elements(pg_temp.bot(NULL)->'sucursales') x WHERE x->>'sucursal' LIKE v_tag || '%';
  IF v_txt IS DISTINCT FROM v_tag || ' S' OR (pg_temp.bot(NULL)->>'count')::int - v_red <> 8 THEN
    v_fallas := v_fallas || format('C3 · la Red nombra «%s» y suma %s; se esperaba sólo la que tiene fecha y 8 (5 + 3)', v_txt, (pg_temp.bot(NULL)->>'count')::int - v_red);
  END IF;

  -- -------------------------------------------------------------------- C6 --
  IF pg_temp.telegram(v_t) <> '3/7' OR pg_temp.bot(v_t)->'sucursales' <> '[]' OR pg_temp.app(v_ad, v_t) <> '3/7/nunca' THEN
    v_fallas := v_fallas || format('C6 · (regresión) sin fecha: Telegram %s con %s y la app %s; se esperaba 3/7 y ningún renglón',
                                   pg_temp.telegram(v_t), pg_temp.bot(v_t)->'sucursales', pg_temp.app(v_ad, v_t));
  END IF;

  -- -------------------------------------------------------------------- C4 --
  UPDATE politicas_comerciales SET cierra_cajas_desde = v_hoy + 10 WHERE sucursal_id = v_s;
  IF pg_temp.telegram(v_s) <> '0/0' OR pg_temp.bot(v_s)->'sucursales' <> '[]' OR pg_temp.app(v_ad, v_s) <> '0/0/nunca' THEN
    v_fallas := v_fallas || format('C4 · con la fecha en 10 días: Telegram %s y la app %s; se esperaba 0', pg_temp.telegram(v_s), pg_temp.app(v_ad, v_s));
  END IF;
  UPDATE politicas_comerciales SET cierra_cajas_desde = v_hoy - 12 WHERE sucursal_id = v_s;
  IF pg_temp.telegram(v_s) <> '5/12' THEN
    v_fallas := v_fallas || format('C4 · la caja del mismo día de la fecha: %s; se esperaba 5/12', pg_temp.telegram(v_s));
  END IF;
  UPDATE politicas_comerciales SET cierra_cajas_desde = v_hoy - 11 WHERE sucursal_id = v_s;
  IF pg_temp.telegram(v_s) <> '4/9' THEN
    v_fallas := v_fallas || format('C4 · con la fecha un día después de la más vieja: %s; se esperaba 4/9', pg_temp.telegram(v_s));
  END IF;
  UPDATE politicas_comerciales SET cierra_cajas_desde = v_hoy - 20 WHERE sucursal_id = v_s;

  -- -------------------------------------------------------------------- C5 --
  PERFORM pg_temp.soy(v_ad, v_s);
  PERFORM public.confirmar_rendicion(v_hoy - 12, v_ch, 'confirmada', c_cierre, NULL);
  IF pg_temp.app(v_ad, v_s) <> '4/9/12' THEN
    v_fallas := v_fallas || format('C5 · cerrada la de hace 12: la app da %s; se esperaba 4/9/12', pg_temp.app(v_ad, v_s));
  END IF;
  PERFORM pg_temp.soy(v_ad, v_s);
  PERFORM public.confirmar_rendicion(v_hoy - 5, v_ch, 'disconformidad', jsonb_set(c_cierre, '{efectivo_contado}', '100'), v_tag);
  IF pg_temp.app(v_ad, v_s) <> '4/9/12' THEN
    v_fallas := v_fallas || format('C5 · la de hace 5 en disconformidad: la app da %s; se esperaba 4/9/12', pg_temp.app(v_ad, v_s));
  END IF;
  UPDATE rendiciones_control SET estado = 'resuelta' WHERE sucursal_id = v_s AND estado = 'disconformidad';
  IF pg_temp.app(v_ad, v_s) <> '3/9/5' OR pg_temp.bot(v_s)#>>'{sucursales,0,ultima_cerrada}' IS DISTINCT FROM (v_hoy - 5)::text THEN
    v_fallas := v_fallas || format('C5 · resuelta: la app da %s y Telegram dice última cerrada %s; se esperaba 3/9/5',
                                   pg_temp.app(v_ad, v_s), pg_temp.bot(v_s)#>>'{sucursales,0,ultima_cerrada}');
  END IF;

  -- ---------------------------------------------------------------- F1, F2 --
  v_txt := pg_temp.como(v_ad, v_s, 'SELECT public.actualizar_cierra_cajas_desde(NULL)::text');
  IF v_txt <> 'nada' OR pg_temp.como(v_ad, v_s, c_leer) <> 'sin fecha' THEN
    v_fallas := v_fallas || format('F1 · el admin la quita: contestó «%s» y lee «%s»', v_txt, pg_temp.como(v_ad, v_s, c_leer));
  END IF;
  v_txt := concat_ws(' | ', pg_temp.como(v_ad, v_s, 'SELECT cierra_cajas_desde::text FROM public.politicas_comerciales'),
                     pg_temp.como(v_ad, v_s, 'UPDATE public.politicas_comerciales SET cierra_cajas_desde = NULL RETURNING ''escribió'''),
                     pg_temp.como(v_ad, v_s, format('SELECT cantidad::text FROM public._cajas_sin_cerrar(ARRAY[%s]::bigint[])', v_t)));
  IF v_txt NOT LIKE 'ERROR 42501:%| ERROR 42501:%| ERROR 42501:%' THEN
    v_fallas := v_fallas || format('F2 · leerla por REST, escribirla por REST y llamar a la cuenta de server dio «%s»; se esperaban tres rechazos', v_txt);
  END IF;
  IF has_function_privilege('anon', 'public.cajas_sin_cerrar()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.actualizar_cierra_cajas_desde(date)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.politica_comercial_reservada()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.bot_metricas_admin_dia(date,bigint)', 'EXECUTE') THEN
    v_fallas := v_fallas || 'F2 · hay una función alcanzable por quien no debe'::text;
  END IF;

  IF array_length(v_fallas, 1) IS NULL THEN
    RAISE EXCEPTION 'ENSAYO OK · desde qué día cierra las cajas cada sucursal';
  END IF;
  RAISE EXCEPTION E'ENSAYO FALLÓ (%):\n - %', array_length(v_fallas, 1), array_to_string(v_fallas, E'\n - ');
END $ensayo$;
