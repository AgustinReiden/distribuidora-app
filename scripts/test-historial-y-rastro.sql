-- Ensayo del Historial: lo que cambia deja rastro, y cada admin ve lo suyo (sin la migración falla).
--
-- Un único DO que arma dos sucursales propias y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ):
-- no deja rastro. Todo corre en una transacción, así que todas las filas llevan la misma hora: los renglones
-- se distinguen por quién los hizo y de qué son.
--
--   H1 · configuración, permiso extra, sucursal de un usuario, condición mayorista, descuento de un cliente,
--        proveedor, zona y dueño de una zona dejan rastro, con el antes, el después, quién y de qué sucursal.
--   H2 · guardar sin cambiar nada no deja rastro; elegir en qué sucursal se trabaja tampoco.
--   H3 · 1.500 renglones de una vez son 2 filas (de a 1.000) y están todos.
--   H4 · un admin ve sólo su sucursal; el de las dos, las dos; el resto de los roles y un desactivado, nada.
--   H5 · el cambio a una persona lo ve el admin de la sucursal de ESA persona, no el de donde se hizo; igual
--        por REST y por la pantalla.
--   H6 · sueldos y personal, y lo que no es de ninguna sucursal, sólo el admin de todas.
--   H7 · un reemplazo (borrar y agregar) es un solo cambio, con su antes y su después.
--   H9 · lo que se sacó se distingue de lo que se borró entero; los mínimos por producto de una escala dicen de
--        qué producto son, y no pierden su condición aunque la escala ya no exista.
--   H10 · un reemplazo grande cuenta y muestra las dos mitades; `cantidad` cuenta clientes, no renglones.
--   H11 · una fila de antes de la 055 (con la fila entera) no se muestra como un cambio de precio que no fue, y
--         un cobro corregido que después se borró sigue diciendo de quién era.
--   H12 · un UPDATE de varias filas dice cuáles fueron.
--   H13 · toda columna de politicas_comerciales tiene su nombre en _historial_datos, y su cambio se ve. Una columna
--         nueva sin nombre pone esto en rojo: se guardaba el cambio y la pantalla no decía cuál.
--   H8 · pedir la sucursal de otro, un tipo que no existe o sin sesión, se rechaza.

DO $ensayo$
DECLARE
  v_tag  text := 'HIS ' || left(gen_random_uuid()::text, 8);
  a1 uuid := gen_random_uuid();  -- admin de S
  a2 uuid := gen_random_uuid();  -- admin de T
  a0 uuid := gen_random_uuid();  -- admin de todas
  en uuid := gen_random_uuid();
  p1 uuid := gen_random_uuid();  -- preventista de S
  p2 uuid := gen_random_uuid();  -- preventista de T
  ch uuid := gen_random_uuid();
  de uuid := gen_random_uuid();
  ba uuid := gen_random_uuid();  -- admin de S dado de baja
  x1 uuid := gen_random_uuid(); x2 uuid := gen_random_uuid(); x3 uuid := gen_random_uuid(); x4 uuid := gen_random_uuid(); x5 uuid := gen_random_uuid();
  s bigint; t bigint; cli bigint; zon bigint; pro bigint; prv bigint; emp bigint; con bigint; pr2 bigint;
  v_txt text; v_n bigint; r record; u uuid;
  f text[] := '{}';
BEGIN
  IF to_regprocedure('public.historial_cambios(date,date,text,uuid,bigint,timestamptz,integer)') IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · no existe historial_cambios: falta la migración';
  END IF;

  INSERT INTO sucursales (nombre, activa) VALUES (v_tag || ' S', true) RETURNING id INTO s;
  INSERT INTO sucursales (nombre, activa) VALUES (v_tag || ' T', true) RETURNING id INTO t;
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT x.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'his-' || x.id || '@ensayo.invalid',
         jsonb_build_object('rol', x.rol, 'sucursal_id', x.suc), jsonb_build_object('nombre', v_tag || ' ' || x.nom), now(), now()
    FROM (VALUES (a1, 'admin', s, 'Ana'), (a2, 'admin', t, 'Beto'), (a0, 'admin', s, 'Rita'), (en, 'encargado', s, 'Ema'),
                 (p1, 'preventista', s, 'Pepe'), (p2, 'preventista', t, 'Pia'), (ch, 'transportista', s, 'Caco'),
                 (de, 'deposito', s, 'Dora'), (ba, 'admin', s, 'Dino')) AS x(id, rol, suc, nom);
  INSERT INTO usuario_sucursales (usuario_id, sucursal_id, es_default)
  SELECT a0, x.id, false FROM sucursales x WHERE x.activa ON CONFLICT (usuario_id, sucursal_id) DO NOTHING;
  -- La base de CI no tiene auth.users.banned_until, que escribe el trigger del ban: ahí se apaga para este
  -- UPDATE (el ban de Auth no es lo que se prueba). Se deshace con el resto del ensayo.
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'auth.users'::regclass AND attname = 'banned_until') THEN
    ALTER TABLE public.perfiles DISABLE TRIGGER trg_perfiles_sync_acceso_auth;
    UPDATE perfiles SET activo = false WHERE id = ba;
    ALTER TABLE public.perfiles ENABLE TRIGGER trg_perfiles_sync_acceso_auth;
  ELSE
    UPDATE perfiles SET activo = false WHERE id = ba;
  END IF;
  INSERT INTO politicas_comerciales (sucursal_id) VALUES (s), (t) ON CONFLICT (sucursal_id) DO NOTHING;
  INSERT INTO clientes (nombre_fantasia, razon_social, direccion, sucursal_id) VALUES (v_tag || ' Kiosco', 'K', 'x', s) RETURNING id INTO cli;
  INSERT INTO productos (nombre, codigo, precio, stock, sucursal_id) VALUES (v_tag || ' Harina', left(v_tag, 40), 1000, 0, s) RETURNING id INTO pro;
  INSERT INTO zonas (nombre, sucursal_id) VALUES (v_tag || ' Norte', s) RETURNING id INTO zon;
  INSERT INTO proveedores (nombre, telefono, sucursal_id) VALUES (v_tag || ' Molino', '111', s) RETURNING id INTO prv;
  INSERT INTO empleados (nombre, puesto, sucursal_id, creado_por) VALUES (v_tag || ' Sueldito', 'otro', s, a0) RETURNING id INTO emp;

  -- Una consulta de un valor con la sesión de alguien; el error, como texto.
  CREATE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
    BEGIN
      SET LOCAL ROLE authenticated;
      EXECUTE p_sql INTO v;
      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      v := 'ERROR ' || SQLSTATE || ': ' || SQLERRM;
    END;
    RETURN COALESCE(v, 'nada');
  END $f$;
  -- El rastro de una tabla, sólo del ensayo: «INSERT|quién|sucursal|antes|después».
  CREATE FUNCTION pg_temp.rastro(p_tabla text, p_reg text) RETURNS text LANGUAGE sql AS $f$
    SELECT COALESCE(string_agg(concat_ws('|', a.accion, a.usuario_id, a.sucursal_id, COALESCE(a.old_data::text, '-'), COALESCE(a.new_data::text, '-')), ' ; ' ORDER BY a.accion), 'nada')
      FROM public.audit_logs a WHERE a.tabla = p_tabla AND a.registro_id = p_reg AND a.usuario_id IS NOT NULL
  $f$;
  -- El historial como lo lee la pantalla.
  CREATE FUNCTION pg_temp.historial(p_uid uuid, p_suc bigint, p_args text DEFAULT '') RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.como(p_uid, p_suc, format('SELECT string_agg(h.que || '' ['' || h.cambios::text || '']'', E''\n'') FROM public.historial_cambios(%s) h', p_args))
  $f$;

  -- -------------------------------------------------------------------- H1 --
  v_txt := concat_ws(' ', pg_temp.como(a1, s, 'SELECT actualizar_margen_redondeo_cobro(123)::text'),
    pg_temp.como(a1, s, format('SELECT guardar_roles_extra(%L, ''{transportista}'')::text', p1)),
    pg_temp.como(a0, s, format('SELECT asignar_usuario_sucursal(%L, %s, false)::text', p1, t)),
    pg_temp.como(a1, s, format('SELECT guardar_descuentos_categoria(%s, ''[{"categoria":"Bebidas","descuento_porcentaje":5}]'')::text', cli)),
    pg_temp.como(a1, s, format('WITH x AS (UPDATE proveedores SET telefono = ''222'' WHERE id = %s RETURNING 1) SELECT count(*)::text FROM x', prv)),
    pg_temp.como(a1, s, format('WITH x AS (UPDATE zonas SET nombre = %L WHERE id = %s RETURNING 1) SELECT count(*)::text FROM x', v_tag || ' Sur', zon)),
    pg_temp.como(a1, s, format('SELECT asignar_preventista_zona(%s, %L)::text', zon, p1)));
  IF v_txt LIKE '%ERROR%' THEN f := f || ('H1 · un guardado falló con el rastro puesto: ' || v_txt); END IF;
  v_txt := pg_temp.como(a1, s, format('SELECT guardar_condicion_mayorista(jsonb_build_object(''clave'', gen_random_uuid(), ''nombre'', %L, ''producto_ids'', jsonb_build_array(%s), ''escalas'', jsonb_build_array(jsonb_build_object(''cantidad_minima'', 10, ''precio_unitario'', 900))))->>''id''', v_tag || ' Mayorista', pro));
  IF v_txt !~ '^\d+$' THEN f := f || ('H1 · la condición mayorista no se guardó: ' || v_txt); ELSE con := v_txt::bigint; END IF;
  FOR r IN SELECT * FROM (VALUES
      ('politicas_comerciales', s::text, a1, s, '%"margen_redondeo_cobro": 123%'),
      ('perfil_roles', p1::text, a1, s, 'INSERT%transportista%'),
      ('usuario_sucursales', p1::text, a0, t, 'INSERT%"sucursal_id": ' || t || '%'),
      ('cliente_descuentos_categoria', cli::text, a1, s, 'INSERT%Bebidas%'),
      ('proveedores', prv::text, a1, s, 'UPDATE%111%222%'),
      ('zonas', zon::text, a1, s, 'UPDATE%Norte%Sur%'),
      ('preventista_zonas', zon::text, a1, s, 'INSERT%' || p1 || '%'),
      ('grupos_precio', con::text, a1, s, 'INSERT%Mayorista%'),
      ('grupo_precio_productos', con::text, a1, s, 'INSERT%"producto_id": ' || pro || '%')) x(tabla, reg, quien, suc, pat) LOOP
    v_txt := pg_temp.rastro(r.tabla, r.reg);
    IF v_txt NOT LIKE r.pat OR v_txt NOT LIKE '%|' || r.quien || '|' || r.suc || '|%' OR v_txt LIKE '% ; %' THEN
      f := f || format('H1 · el rastro de %s es «%s»', r.tabla, left(v_txt, 300));
    END IF;
  END LOOP;

  -- -------------------------------------------------------------------- H2 --
  SELECT count(*) INTO v_n FROM audit_logs;
  PERFORM pg_temp.como(a1, s, 'SELECT actualizar_margen_redondeo_cobro(123)::text'),
          pg_temp.como(a1, s, format('WITH x AS (UPDATE proveedores SET nombre = nombre WHERE id = %s RETURNING 1) SELECT count(*)::text FROM x', prv)),
          pg_temp.como(a0, s, format('SELECT cambiar_sucursal(%s)::text', t));
  SELECT count(*) - v_n INTO v_n FROM audit_logs;
  IF v_n <> 0 THEN f := f || format('H2 · guardar sin cambiar nada dejó %s filas', v_n); END IF;

  -- -------------------------------------------------------------------- H3 --
  PERFORM set_config('request.jwt.claims', '', true), set_config('request.headers', '', true);
  INSERT INTO proveedores (nombre, sucursal_id) SELECT v_tag || ' masivo ' || i, t FROM generate_series(1, 1500) i;
  SELECT count(*) || ' filas, ' || sum(jsonb_array_length(a.new_data->'renglones')) INTO v_txt FROM audit_logs a WHERE a.tabla = 'proveedores' AND a.sucursal_id = t;
  IF v_txt <> '2 filas, 1500' THEN f := f || ('H3 · 1.500 proveedores de una vez dejaron ' || v_txt); END IF;

  -- -------------------------------------------------------------------- H5 --
  -- Rita, parada en S, le cambia el rol a Pia, que es de T.
  PERFORM pg_temp.como(a0, s, format('SELECT guardar_usuario(jsonb_build_object(''id'', %L, ''campos'', jsonb_build_object(''rol'', ''encargado'')))::text', p2));
  FOR r IN SELECT * FROM (VALUES (a1, s, 'nada', '0'), (a2, t, 've', '1'), (a0, s, 've', '1')) x(quien, suc, espera, filas) LOOP
    v_txt := pg_temp.historial(r.quien, r.suc, 'p_tipo => ''permisos''');
    IF (v_txt LIKE '%' || v_tag || ' Pia%"Preventista", "despues": "Encargado"%') <> (r.espera = 've') THEN
      f := f || format('H5 · el cambio de rol de Pia, en la pantalla de %s: «%s»', r.quien, left(v_txt, 300));
    END IF;
    v_txt := pg_temp.como(r.quien, r.suc, format('SELECT count(*)::text FROM audit_logs WHERE tabla = ''perfiles'' AND registro_id = %L AND usuario_id IS NOT NULL', p2));
    IF v_txt <> r.filas THEN f := f || format('H5 · por REST %s lee «%s» filas de Pia; se esperaba %s', r.quien, v_txt, r.filas); END IF;
  END LOOP;

  -- ---------------------------------------------------------------- H4, H6 --
  PERFORM pg_temp.como(a2, t, 'SELECT actualizar_margen_redondeo_cobro(77)::text');
  PERFORM set_config('request.jwt.claims', '', true), set_config('request.headers', '', true);
  UPDATE empleados SET nombre = v_tag || ' Sueldote' WHERE id = emp;
  UPDATE perfiles SET zona = 'de afuera' WHERE id = p1;  -- desde el panel, sin nadie identificado
  v_txt := pg_temp.historial(a1, s);
  IF v_txt NOT LIKE '%$ 123%' OR v_txt LIKE '%$ 77"%' OR v_txt LIKE '%Sueldo%' OR v_txt LIKE '%de afuera%' THEN f := f || ('H4 · el admin de S ve: ' || left(v_txt, 600)); END IF;
  v_txt := pg_temp.historial(a2, t);
  IF v_txt LIKE '%$ 123%' OR v_txt NOT LIKE '%$ 77"%' OR v_txt LIKE '%Sueldo%' THEN f := f || ('H4 · el admin de T ve: ' || left(v_txt, 600)); END IF;
  v_txt := pg_temp.historial(a0, s);
  IF v_txt NOT LIKE '%$ 123%' OR v_txt NOT LIKE '%$ 77"%' OR v_txt NOT LIKE '%Sueldito%Sueldote%' OR v_txt NOT LIKE '%de afuera%' THEN f := f || ('H6 · el admin de todas ve: ' || left(v_txt, 900)); END IF;
  v_txt := pg_temp.como(a1, s, 'SELECT count(*)::text FROM audit_logs WHERE tabla LIKE ''empleado%'' OR sucursal_id IS NULL OR sucursal_id <> ' || s);
  IF v_txt <> '0' THEN f := f || ('H6 · por REST el admin de S lee de sueldos, de nadie o de otra sucursal: ' || v_txt); END IF;
  FOREACH u IN ARRAY ARRAY[en, p1, ch, de, ba] LOOP
    v_txt := pg_temp.historial(u, s) || ' / ' || pg_temp.como(u, s, 'SELECT count(*)::text FROM audit_logs');
    IF v_txt NOT LIKE 'ERROR 42501%/ 0' THEN f := f || format('H4 · %s (no es admin activo) lee: %s', u, left(v_txt, 200)); END IF;
  END LOOP;

  -- -------------------------------------------------------------------- H7 --
  -- El otro admin de S cambia el descuento de 5 a 10: se borra y se agrega.
  PERFORM pg_temp.como(a0, s, format('SELECT guardar_descuentos_categoria(%s, ''[{"categoria":"Bebidas","descuento_porcentaje":10}]'')::text', cli));
  v_txt := pg_temp.historial(a1, s, format('p_tipo => ''precios'', p_usuario => %L', a0));
  IF v_txt <> format('Descuentos de «%s Kiosco» [[{"dato": "Bebidas", "antes": "5 %%", "despues": "10 %%"}]]', v_tag) THEN f := f || ('H7 · el descuento de 5 a 10 se ve: ' || left(v_txt, 400)); END IF;

  -- -------------------------------------------------------------------- H9 --
  -- Cada paso, con un autor distinto: en una transacción todos llevan la misma hora.
  FOREACH u IN ARRAY ARRAY[x1, x2, x3, x4, x5] LOOP
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'his-' || u || '@ensayo.invalid',
            jsonb_build_object('rol', 'admin', 'sucursal_id', s), jsonb_build_object('nombre', v_tag || ' extra'), now(), now());
  END LOOP;
  PERFORM pg_temp.como(x1, s, format('SELECT guardar_descuentos_categoria(%s, ''[]'')::text', cli));
  v_txt := pg_temp.como(a1, s, format('SELECT string_agg(concat_ws(''|'', h.es_baja, h.cambios), '';'') FROM public.historial_cambios(p_tipo => ''precios'', p_usuario => %L) h', x1));
  IF v_txt <> 'f|[{"dato": "Bebidas", "antes": "10 %", "despues": null}]' THEN f := f || ('H9 · sacar un descuento se ve: ' || left(v_txt, 300)); END IF;
  INSERT INTO productos (nombre, codigo, precio, stock, sucursal_id) VALUES (v_tag || ' Yerba', left(v_tag, 38) || 'Y', 1000, 0, s) RETURNING id INTO pr2;
  FOR r IN SELECT * FROM (VALUES (x2, 10), (x3, 12)) x(quien, desde) LOOP
    v_txt := pg_temp.como(r.quien, s, format('SELECT guardar_condicion_mayorista(jsonb_build_object(''id'', %s, ''nombre'', %L, ''producto_ids'', jsonb_build_array(%s, %s), ''escalas'', jsonb_build_array(jsonb_build_object(''cantidad_minima'', %s, ''precio_unitario'', 900, ''minimos'', jsonb_build_array(jsonb_build_object(''producto_id'', %s, ''cantidad'', 3, ''precio_override'', 850), jsonb_build_object(''producto_id'', %s, ''cantidad'', 5, ''precio_override'', 700))))))->>''id''', con, v_tag || ' Mayorista', pro, pr2, r.desde, pro, pr2));
    IF v_txt !~ '^\d+$' THEN f := f || ('H9 · la condición con mínimos no se guardó: ' || v_txt); END IF;
  END LOOP;
  v_txt := pg_temp.historial(a1, s, format('p_usuario => %L', x2));
  IF v_txt NOT LIKE '%Harina: mínimo", "antes": null, "despues": "3"%' OR v_txt NOT LIKE '%Harina: precio", "antes": null, "despues": "$ 850"%'
     OR v_txt NOT LIKE '%Yerba: mínimo", "antes": null, "despues": "5"%' OR v_txt NOT LIKE '%Yerba: precio", "antes": null, "despues": "$ 700"%' THEN
    f := f || ('H9 · los mínimos por producto se ven: ' || left(v_txt, 900));
  END IF;
  v_txt := pg_temp.historial(a1, s, format('p_usuario => %L', x3));
  IF v_txt NOT LIKE 'Condición mayorista «' || v_tag || ' Mayorista» [%' OR v_txt NOT LIKE '%Desde 10 u. · ' || v_tag || ' Harina: mínimo", "antes": "3", "despues": null%' OR v_txt LIKE '%sin nombre%' THEN
    f := f || ('H9 · los mínimos de una escala que se reemplazó se ven: ' || left(v_txt, 900));
  END IF;

  -- ------------------------------------------------------------------- H10 --
  PERFORM set_config('request.jwt.claims', json_build_object('sub', x4)::text, true);
  INSERT INTO productos (nombre, codigo, precio, stock, sucursal_id) SELECT v_tag || ' G' || i, left(v_tag, 30) || 'G' || i, 10, 0, s FROM generate_series(1, 1200) i;
  INSERT INTO grupo_precio_productos (grupo_precio_id, producto_id, sucursal_id) SELECT con, p.id, s FROM productos p WHERE p.sucursal_id = s AND p.nombre LIKE v_tag || ' G%' AND right(p.nombre, 1) IN ('0', '1', '2', '3', '4');
  PERFORM set_config('request.jwt.claims', json_build_object('sub', x5)::text, true);
  DELETE FROM grupo_precio_productos WHERE grupo_precio_id = con AND producto_id NOT IN (pro, pr2);
  INSERT INTO grupo_precio_productos (grupo_precio_id, producto_id, sucursal_id) SELECT con, p.id, s FROM productos p WHERE p.sucursal_id = s AND p.nombre LIKE v_tag || ' G%' AND right(p.nombre, 1) IN ('5', '6', '7', '8', '9');
  INSERT INTO clientes (nombre_fantasia, razon_social, direccion, sucursal_id) SELECT v_tag || ' C' || i, 'K', 'x', s FROM generate_series(1, 30) i;
  INSERT INTO cliente_descuentos_categoria (cliente_id, categoria, descuento_porcentaje) SELECT c.id, 'R' || i, 5 FROM clientes c, generate_series(1, 6) i WHERE c.sucursal_id = s AND c.nombre_fantasia LIKE v_tag || ' C%';
  PERFORM set_config('request.jwt.claims', '', true);
  v_txt := pg_temp.como(a1, s, format($q$SELECT string_agg(concat_ws('|', h.que, h.cantidad, h.renglones, h.recortado, h.cambios->0->>'despues',
      (SELECT count(*) FILTER (WHERE c->>'antes' IS NULL) || '+' || count(*) FILTER (WHERE c->>'despues' IS NULL) FROM jsonb_array_elements(h.cambios) c)), E'\n' ORDER BY h.que)
    FROM public.historial_cambios(p_tipo => 'precios', p_usuario => %L) h$q$, x5));
  IF v_txt <> format(E'30 clientes con descuentos cambiados|30|180|f|5 %%|180+0\nCondición mayorista «%s Mayorista»|1|1200|t|600 agregados y 600 sacados|501+500', v_tag) THEN
    f := f || ('H10 · los guardados grandes se ven: ' || left(v_txt, 600));
  END IF;

  -- ------------------------------------------------------------------- H11 --
  INSERT INTO audit_logs (tabla, registro_id, accion, old_data, new_data, campos_modificados, usuario_id, sucursal_id)
  VALUES ('productos', pro::text, 'UPDATE', '{"id": 1, "precio": 10, "stock": 5}', '{"id": 1, "precio": 10, "stock": 4}', '{stock}', a2, s),
         ('pagos', '2147483000', 'UPDATE', '{"forma_pago": "efectivo"}', '{"forma_pago": "transferencia"}', '{forma_pago}', a2, s),
         ('pagos', '2147483000', 'DELETE', jsonb_build_object('id', 2147483000, 'cliente_id', cli, 'monto', 3000, 'forma_pago', 'transferencia', 'pedido_id', 50, 'redondeo', 0), NULL, NULL, x4, s);
  v_txt := pg_temp.historial(a1, s, format('p_usuario => %L', a2));
  IF v_txt NOT LIKE format('%%Cobro corregido de «%s Kiosco»: $ 3.000 en transferencia, boleta 50 [%%', v_tag) AND v_txt NOT LIKE format('%%Cobro corregido de %s Kiosco: $ 3.000 en transferencia, boleta 50 [%%', v_tag)
     OR v_txt LIKE '%Precio de%' THEN f := f || ('H11 · se ve: ' || left(v_txt, 500)); END IF;

  -- ------------------------------------------------------------------- H12 --
  PERFORM set_config('request.jwt.claims', json_build_object('sub', x1)::text, true);
  UPDATE proveedores SET activo = false WHERE sucursal_id = s;
  UPDATE proveedores SET activo = false WHERE sucursal_id = t AND nombre LIKE v_tag || ' masivo 100_';
  PERFORM set_config('request.jwt.claims', '', true);
  v_txt := pg_temp.historial(a2, t, format('p_usuario => %L', x1));
  IF v_txt NOT LIKE '10 proveedores [%masivo 1000» · Activo", "antes": "Sí", "despues": "No"%masivo 1009» · Activo"%' THEN f := f || ('H12 · desactivar 10 proveedores se ve: ' || left(v_txt, 500)); END IF;

  -- ------------------------------------------------------------------- H13 --
  SELECT string_agg(a.attname, ', ' ORDER BY a.attnum) INTO v_txt FROM pg_attribute a
   WHERE a.attrelid = 'public.politicas_comerciales'::regclass AND a.attnum > 0 AND NOT a.attisdropped
     AND a.attname <> 'sucursal_id' AND a.attname NOT LIKE 'actualizado\_%'
     AND NOT EXISTS (SELECT 1 FROM public._historial_datos('politicas_comerciales') d WHERE d.campo = a.attname);
  IF v_txt IS NOT NULL THEN f := f || ('H13 · columnas de politicas_comerciales sin nombre en _historial_datos: ' || v_txt); END IF;
  -- El tipo del nombre es el de la columna: un sí/no no se muestra como «true».
  SELECT string_agg(d.campo || ' ' || d.formato, ', ') INTO v_txt
    FROM public._historial_datos('politicas_comerciales') d
    JOIN pg_attribute a ON a.attrelid = 'public.politicas_comerciales'::regclass AND a.attname = d.campo AND NOT a.attisdropped
   WHERE (a.atttypid = 'boolean'::regtype) <> (d.formato = 'si_no') OR (a.atttypid = 'date'::regtype) <> (d.formato = 'fecha');
  IF v_txt IS NOT NULL THEN f := f || ('H13 · el formato no es el de la columna: ' || v_txt); END IF;
  SELECT string_agg(d.etiqueta, ', ') INTO v_txt
    FROM public._historial_datos('politicas_comerciales') d
   WHERE d.formato = 'si_no' AND NOT EXISTS (SELECT 1 FROM public._historial_detalle('politicas_comerciales', '1', jsonb_build_object(d.campo, false), jsonb_build_object(d.campo, true), '1') x
                                              WHERE x.dato = d.etiqueta AND x.antes = 'No' AND x.despues = 'Sí');
  IF v_txt IS NOT NULL THEN f := f || ('H13 · el cambio no se ve: ' || v_txt); END IF;

  -- -------------------------------------------------------------------- H8 --
  v_txt := concat_ws(' / ', left(pg_temp.historial(a1, s, 'p_sucursal => ' || t), 11), left(pg_temp.historial(a1, t), 11), left(pg_temp.historial(a1, s, 'p_tipo => ''x'''), 11));
  IF v_txt <> 'ERROR 42501 / ERROR 42501 / ERROR 22023' THEN f := f || ('H8 · la sucursal de otro, pararse en ella y un tipo inventado: ' || v_txt); END IF;
  IF has_function_privilege('anon', 'public.historial_cambios(date,date,text,uuid,bigint,timestamptz,integer)', 'EXECUTE') THEN f := f || 'H8 · anon llega a la RPC'::text; END IF;

  IF cardinality(f) > 0 THEN
    RAISE EXCEPTION E'ENSAYO FALLÓ · %', array_to_string(f, E'\n');
  END IF;
  RAISE EXCEPTION 'ENSAYO OK · historial y rastro (H1 a H13)';
END
$ensayo$;
