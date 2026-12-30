-- Ensayo de los avisos: la ruta que quedó abierta (R), las transferencias sin verificar en el resumen de
-- Telegram (T) y los pedidos trabados en un teléfono (P). Son las pruebas de aceptación que aprobó el dueño el
-- 29/12/2026; las X las sumó la revisión de la migración.
--
-- Todo corre en una transacción que se deshace, con dos sucursales y personas propias, y con el día argentino.
-- Termina en «ENSAYO OK» o en «ENSAYO FALLÓ» con cada prueba que falló, lo que esperaba y lo que dio.
BEGIN;
-- Ayudas de los tres ensayos. Todo es pg_temp y corre adentro de una transacción que se deshace.
CREATE TEMP TABLE r (n serial, id text, que text, obtuvo text, espera text) ON COMMIT DROP;
CREATE TEMP TABLE k (clave text PRIMARY KEY, v text) ON COMMIT DROP;
CREATE FUNCTION pg_temp.v(p_id text, p_que text, p_obtuvo text, p_espera text) RETURNS void LANGUAGE sql AS
$f$ INSERT INTO r(id, que, obtuvo, espera) VALUES (p_id, p_que, COALESCE(p_obtuvo, 'nada'), p_espera) $f$;
CREATE FUNCTION pg_temp.g(p text) RETURNS text LANGUAGE sql AS $f$ SELECT v FROM k WHERE clave = p $f$;
CREATE FUNCTION pg_temp.dia(d date) RETURNS text LANGUAGE sql AS $f$ SELECT to_char(d, 'DD/MM') $f$;
-- Corre algo como el servidor; el error vuelve como texto y no corta el ensayo.
CREATE FUNCTION pg_temp.corre(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', '', true), set_config('request.headers', '', true);
  EXECUTE p_sql INTO v; RETURN v;
EXCEPTION WHEN OTHERS THEN RETURN 'ERROR ' || SQLSTATE || ': ' || split_part(SQLERRM, E'\n', 1);
END $f$;
-- Lo mismo como una persona, parada en una sucursal, con el rol de la app.
CREATE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true),
          set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
  BEGIN
    SET LOCAL ROLE authenticated;
    EXECUTE p_sql INTO v;
  EXCEPTION WHEN OTHERS THEN v := 'ERROR ' || SQLSTATE || ': ' || split_part(SQLERRM, E'\n', 1);
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true), set_config('request.headers', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.persona(p_nombre text, p_rol text, p_sucs bigint[]) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE u uuid := gen_random_uuid(); s bigint;
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES (u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'av-' || u || '@ensayo.invalid',
          jsonb_build_object('rol', p_rol, 'sucursal_id', p_sucs[1]), jsonb_build_object('nombre', p_nombre), now(), now());
  FOREACH s IN ARRAY p_sucs LOOP
    INSERT INTO usuario_sucursales (usuario_id, sucursal_id, es_default) VALUES (u, s, s = p_sucs[1]) ON CONFLICT DO NOTHING;
  END LOOP;
  INSERT INTO k VALUES (p_nombre, u::text);
  RETURN u;
END $f$;
-- Los avisos SIN LEER de un tipo que tiene cada persona: 'Ana 1 · Eva 1' (nadie = 'nadie').
CREATE FUNCTION pg_temp.suenan(p_tipo text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE((SELECT string_agg(nom || ' ' || c, ' · ' ORDER BY nom) FROM (
    SELECT k.clave AS nom, count(*) AS c FROM notificaciones n JOIN k ON k.v = n.usuario_id::text
     WHERE n.tipo = p_tipo AND NOT n.leida GROUP BY 1) x), 'nadie') $f$;
CREATE FUNCTION pg_temp.texto(p_tipo text) RETURNS text LANGUAGE sql AS $f$
  SELECT titulo || ' | ' || mensaje FROM notificaciones WHERE tipo = p_tipo AND NOT leida ORDER BY created_at DESC, id DESC LIMIT 1 $f$;
CREATE FUNCTION pg_temp.metricas(p_suc bigint, p_clave text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.corre(format('SELECT (public.bot_metricas_admin_dia(public._tablero_hoy() - 1, %s)::jsonb->%L)::text', COALESCE(p_suc::text, 'NULL::bigint'), p_clave)) $f$;
-- «Central» no tiene encargado; «Norte» sí (Eva). Ana y Beto son admins; Ana, de las dos.
DO $d$
DECLARE c bigint; n bigint;
BEGIN
  INSERT INTO sucursales (nombre) VALUES ('Central') RETURNING id INTO c;
  INSERT INTO sucursales (nombre) VALUES ('Norte') RETURNING id INTO n;
  INSERT INTO k VALUES ('central', c), ('norte', n);
  INSERT INTO politicas_comerciales (sucursal_id) VALUES (c), (n) ON CONFLICT DO NOTHING;
  PERFORM pg_temp.persona('Ana', 'admin', ARRAY[c, n]), pg_temp.persona('Beto', 'admin', ARRAY[c]),
          pg_temp.persona('Eva', 'encargado', ARRAY[n]), pg_temp.persona('Juan', 'preventista', ARRAY[c, n]),
          pg_temp.persona('Raúl', 'transportista', ARRAY[c, n]);
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES ('Kiosco Sol', 'Kiosco Sol', 'Calle 1', c), ('Kiosco Luna', 'Kiosco Luna', 'Calle 2', n);
END $d$;
-- La ruta de un día anterior con boletas sin marcar. Contrato: public.avisar_rutas_abiertas() (la llama el reloj de la
-- base a las 06:30), avisos de tipo 'ruta_abierta' sobre ('recorrido', id), y `rutas_abiertas` en bot_metricas_admin_dia.
CREATE FUNCTION pg_temp.ruta(p_nom text, p_suc text, p_dias int, p_boletas int) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE rid bigint; pid bigint; s bigint := pg_temp.g(p_suc);
BEGIN
  INSERT INTO recorridos (transportista_id, fecha, sucursal_id, total_pedidos) VALUES (pg_temp.g('Raúl')::uuid, public._tablero_hoy() - p_dias, s, p_boletas) RETURNING id INTO rid;
  FOR i IN 1..p_boletas LOOP
    INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id, tipo_factura)
    VALUES ((SELECT id FROM clientes WHERE sucursal_id = s), public._tablero_hoy() - p_dias, 'asignado', 1000, 0, 'pendiente', 'app',
            pg_temp.g('Juan')::uuid, pg_temp.g('Juan')::uuid, s, pg_temp.g('Raúl')::uuid, 'ZZ') RETURNING id INTO pid;
    INSERT INTO recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id) VALUES (rid, pid, i, s);
    INSERT INTO k VALUES (p_nom || i, pid);
  END LOOP;
  INSERT INTO k VALUES (p_nom, rid);
  RETURN rid;
END $f$;
CREATE FUNCTION pg_temp.manana(p_ruta text, p_dias int) RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  UPDATE recorridos SET fecha = public._tablero_hoy() - p_dias WHERE id = pg_temp.g(p_ruta)::bigint;
  RETURN pg_temp.corre('SELECT public.avisar_rutas_abiertas()::text');
END $f$;
CREATE FUNCTION pg_temp.leen_todos() RETURNS void LANGUAGE sql AS $f$ UPDATE notificaciones SET leida = true, leida_at = now() WHERE tipo = 'ruta_abierta' $f$;
CREATE FUNCTION pg_temp.marcar(p_boleta text, p_estado text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.corre(format('UPDATE pedidos SET estado = %L, motivo_cancelacion = CASE WHEN %L = ''cancelado'' THEN ''No lo quiso'' END, fecha_entrega = CASE WHEN %L = ''entregado'' THEN now() END, total = CASE WHEN %L = ''cancelado'' THEN 0 ELSE total END WHERE id = %s RETURNING estado', p_estado, p_estado, p_estado, p_estado, pg_temp.g(p_boleta))) $f$;
DO $e$
DECLARE h date := public._tablero_hoy(); x text;
BEGIN
  -- Lo que NO avisa: la de hoy, y una de ayer con todo marcado.
  PERFORM pg_temp.ruta('hoy', 'norte', 0, 1);
  x := pg_temp.corre('SELECT public.avisar_rutas_abiertas()::text');
  PERFORM pg_temp.v('R1', 'la ruta de hoy, con una boleta en camino, no avisa', CASE WHEN x LIKE 'ERROR%' THEN x ELSE pg_temp.suenan('ruta_abierta') END, 'nadie');
  UPDATE recorridos SET estado = 'completado' WHERE id = pg_temp.g('hoy')::bigint;

  -- Central (sin encargado): 2 boletas sin marcar de ayer.
  PERFORM pg_temp.ruta('c', 'central', 1, 2);
  x := pg_temp.manana('c', 1);
  PERFORM pg_temp.v('R2', 'a la mañana siguiente suena a los admins de Central, y a nadie de Norte', pg_temp.suenan('ruta_abierta'), 'Ana 1 · Beto 1');
  PERFORM pg_temp.v('R3', 'el texto del primer día', pg_temp.texto('ruta_abierta'),
    'La ruta de Raúl del ' || pg_temp.dia(h - 1) || ' quedó abierta | Quedaron 2 boletas sin marcar. Entrá a la ruta y marcá qué pasó con cada una.');
  PERFORM pg_temp.v('R4', 'el aviso apunta a la ruta', (SELECT DISTINCT entidad_tipo || ' ' || (entidad_id = pg_temp.g('c')::bigint) FROM notificaciones WHERE tipo = 'ruta_abierta'), 'recorrido true');
  x := pg_temp.manana('c', 1);
  PERFORM pg_temp.v('R5', 'si el reloj corre dos veces el mismo día no suena dos veces', pg_temp.suenan('ruta_abierta'), 'Ana 1 · Beto 1');
  PERFORM pg_temp.v('R6', 'en el resumen de Telegram, el primer día', pg_temp.metricas(pg_temp.g('central')::bigint, 'rutas_abiertas'),
    jsonb_build_array(jsonb_build_object('sucursal', 'Central', 'chofer', 'Raúl', 'fecha', h - 1, 'dias', 1, 'sin_marcar', 2))::text);

  -- Marcada una de las dos: el aviso dice lo que queda, sin volver a sonar para quien ya lo leyó.
  UPDATE notificaciones SET leida = true, leida_at = now() WHERE tipo = 'ruta_abierta' AND usuario_id = pg_temp.g('Beto')::uuid;
  x := pg_temp.marcar('c1', 'entregado');
  PERFORM pg_temp.v('R7', 'marcada una de las dos, el aviso sin leer dice lo que queda', pg_temp.suenan('ruta_abierta') || ' | ' || split_part(COALESCE(pg_temp.texto('ruta_abierta'), ''), ' | ', 2),
    'Ana 1 | Quedó 1 boleta sin marcar. Entrá a la ruta y marcá qué pasó.');
  -- Los días 2, 4, 5 y 6 calla; el 3 y el 7 vuelve.
  PERFORM pg_temp.leen_todos(); x := pg_temp.manana('c', 2);
  PERFORM pg_temp.v('R8', 'el segundo día, ya leído, no vuelve a sonar', CASE WHEN x LIKE 'ERROR%' THEN x ELSE pg_temp.suenan('ruta_abierta') END, 'nadie');
  PERFORM pg_temp.v('R9', 'el segundo día tampoco sale en el resumen', pg_temp.metricas(pg_temp.g('central')::bigint, 'rutas_abiertas'), '[]');
  x := pg_temp.manana('c', 3);
  PERFORM pg_temp.v('R10', 'al tercer día vuelve a sonar una vez, y dice que lleva 3 días', pg_temp.suenan('ruta_abierta') || ' | ' || COALESCE(pg_temp.texto('ruta_abierta'), ''),
    'Ana 1 · Beto 1 | La ruta de Raúl del ' || pg_temp.dia(h - 3) || ' sigue abierta | Hace 3 días que quedó 1 boleta sin marcar. Entrá a la ruta y marcá qué pasó.');
  PERFORM pg_temp.leen_todos(); x := pg_temp.manana('c', 5);
  PERFORM pg_temp.v('R11', 'el quinto día calla', CASE WHEN x LIKE 'ERROR%' THEN x ELSE pg_temp.suenan('ruta_abierta') END, 'nadie');
  x := pg_temp.manana('c', 7);
  PERFORM pg_temp.v('R12', 'a la semana vuelve', pg_temp.suenan('ruta_abierta'), 'Ana 1 · Beto 1');
  -- Se apaga sola.
  x := pg_temp.marcar('c2', 'cancelado');
  PERFORM pg_temp.v('R13', 'marcada la última, el aviso se apaga solo en el momento, y había sonado', pg_temp.suenan('ruta_abierta') || ' de ' || (SELECT count(*) FROM notificaciones WHERE tipo = 'ruta_abierta' AND entidad_id = pg_temp.g('c')::bigint), 'nadie de 2');

  -- Norte (con encargada): suena a Eva y a Ana. Un día que el reloj no corrió no se pierde.
  PERFORM pg_temp.ruta('n', 'norte', 2, 1);
  x := pg_temp.manana('n', 2);
  PERFORM pg_temp.v('R14', 'si el reloj no corrió el primer día, avisa el segundo; en Norte también a la encargada', pg_temp.suenan('ruta_abierta'), 'Ana 1 · Eva 1');
  UPDATE recorrido_pedidos SET estado_entrega = 'reasignado' WHERE pedido_id = pg_temp.g('n1')::bigint;
  PERFORM pg_temp.v('R15', 'si la boleta pasa a otra ruta, se apaga', pg_temp.suenan('ruta_abierta') || ' de ' || (SELECT count(*) FROM notificaciones WHERE tipo = 'ruta_abierta' AND entidad_id = pg_temp.g('n')::bigint), 'nadie de 2');
  x := pg_temp.como(pg_temp.g('Juan')::uuid, pg_temp.g('norte')::bigint, 'SELECT public.avisar_rutas_abiertas()::text');
  PERFORM pg_temp.v('R16', 'nadie la dispara desde la app: es sólo del servidor', CASE WHEN x LIKE 'ERROR 42501%' THEN 'rechazada' ELSE x END, 'rechazada');
  PERFORM pg_temp.v('R17', 'la llama el reloj de la base, antes del resumen de las 7', (SELECT string_agg(schedule, ',') FROM cron.job WHERE command ~ 'avisar_rutas_abiertas'), '30 9 * * *');
END $e$;

-- Transferencias sin verificar en el resumen. Contrato: `transferencias_sin_verificar` en bot_metricas_admin_dia:
-- [{sucursal, cantidad, monto, mas_vieja, dias}], y la sección 'transferencias' para el admin.
CREATE FUNCTION pg_temp.cobro(p_nom text, p_suc text, p_dias int, p_monto numeric) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE pid bigint; s bigint := pg_temp.g(p_suc); c bigint := (SELECT id FROM clientes WHERE sucursal_id = pg_temp.g(p_suc)::bigint);
BEGIN
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id, tipo_factura, fecha_entrega)
  VALUES (c, public._tablero_hoy() - p_dias, 'entregado', p_monto, 0, 'pendiente', 'app', pg_temp.g('Juan')::uuid, pg_temp.g('Juan')::uuid, s, pg_temp.g('Raúl')::uuid, 'ZZ', now()) RETURNING id INTO pid;
  INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, cobrado_por, sucursal_id, referencia)
  VALUES (c, pid, p_monto, 'transferencia', public._tablero_hoy() - p_dias, pg_temp.g('Raúl')::uuid, pg_temp.g('Raúl')::uuid, s, p_nom);
  INSERT INTO k SELECT p_nom, max(id) FROM transferencias_verificacion WHERE referencia = p_nom;
END $f$;
CREATE FUNCTION pg_temp.pantalla(p_suc text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(pg_temp.g('Ana')::uuid, pg_temp.g(p_suc)::bigint, $q$SELECT jsonb_array_length(j->'items') || ' por ' ||
    COALESCE((SELECT sum((i->>'monto_vivo')::numeric)::int FROM jsonb_array_elements(j->'items') i), 0) || ' desde ' || COALESCE((SELECT min(i->>'fecha') FROM jsonb_array_elements(j->'items') i), '-')
    FROM (SELECT public.transferencias_a_verificar() AS j) x$q$) $f$;
CREATE FUNCTION pg_temp.telegram(p_suc text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE m text := pg_temp.metricas(pg_temp.g(p_suc)::bigint, 'transferencias_sin_verificar');
BEGIN
  IF m IS NULL OR m LIKE 'ERROR%' THEN RETURN m; END IF;
  IF m = '[]' THEN RETURN '0 por 0 desde -'; END IF;
  RETURN format('%s por %s desde %s', m::jsonb->0->>'cantidad', (m::jsonb->0->>'monto')::numeric::int, m::jsonb->0->>'mas_vieja');
END $f$;
DO $e$
DECLARE h date := public._tablero_hoy(); a bigint := pg_temp.g('central'); n bigint := pg_temp.g('norte'); x text;
BEGIN
  PERFORM pg_temp.v('T1', 'sin ninguna, el resumen no dice nada', pg_temp.metricas(a, 'transferencias_sin_verificar'), '[]');
  PERFORM pg_temp.cobro('t1', 'central', 7, 20000), pg_temp.cobro('t2', 'central', 2, 15000), pg_temp.cobro('t3', 'central', 1, 10000), pg_temp.cobro('t4', 'norte', 1, 5000);
  PERFORM pg_temp.v('T2', '(cuidar) Rendiciones lista 3 de Central por $ 45.000 desde hace 7 días', pg_temp.pantalla('central'), '3 por 45000 desde ' || (h - 7));
  PERFORM pg_temp.v('T3', 'el resumen de Central dice lo mismo', pg_temp.telegram('central'), '3 por 45000 desde ' || (h - 7));
  PERFORM pg_temp.v('T4', 'el resumen de Norte cuenta sólo la suya', pg_temp.telegram('norte'), '1 por 5000 desde ' || (h - 1));
  x := pg_temp.como(pg_temp.g('Ana')::uuid, a, format('SELECT public.marcar_transferencia(%s, ''entro'')::text', pg_temp.g('t1')));
  PERFORM pg_temp.v('T5', 'marcada «Entró» la más vieja, sale de la cuenta en los dos lados', pg_temp.pantalla('central') || ' / ' || COALESCE(pg_temp.telegram('central'), 'nada'),
    '2 por 25000 desde ' || (h - 2) || ' / 2 por 25000 desde ' || (h - 2));
  x := pg_temp.como(pg_temp.g('Eva')::uuid, n, format('SELECT public.marcar_transferencia(%s, ''no_entro'')::text', pg_temp.g('t4')));
  PERFORM pg_temp.v('T6', '«No entró» sin decidir quién la debe sigue contando en los dos lados', pg_temp.pantalla('norte') || ' / ' || COALESCE(pg_temp.telegram('norte'), 'nada'),
    '1 por 5000 desde ' || (h - 1) || ' / 1 por 5000 desde ' || (h - 1));
  PERFORM pg_temp.v('T7', 'el admin puede prender y apagar las dos secciones nuevas', (SELECT string_agg(s, ',' ORDER BY s) FROM unnest(public.digest_secciones_del_rol('admin')) s WHERE s IN ('rutas_abiertas', 'transferencias')), 'rutas_abiertas,transferencias');
  PERFORM pg_temp.v('T8', 'quien no tocó nada las recibe prendidas', (SELECT string_agg(s, ',' ORDER BY s) FROM (SELECT unnest(m[1:]) s FROM (SELECT regexp_split_to_array(replace(replace(column_default, '''', ''), '::text', ''), '[\[\], ]+') m FROM information_schema.columns WHERE table_name = 'bot_digest_config' AND column_name = 'secciones') y) z WHERE s IN ('rutas_abiertas', 'transferencias')), 'rutas_abiertas,transferencias');
  PERFORM pg_temp.v('T9', '(cuidar) el preventista no recibe ninguna de las dos', (SELECT count(*)::text FROM unnest(public.digest_secciones_del_rol('preventista')) s WHERE s IN ('rutas_abiertas', 'transferencias')), '0');
END $e$;

-- Lo devuelto antes de verificar (Caja, 04-4): la transferencia espera por lo que el banco tiene que mostrar, lo vivo más lo
-- devuelto. Se arma por el camino real: cobro, salvedad y marca de la oficina.
CREATE FUNCTION pg_temp.cobro_devuelto(p_nom text, p_suc text, p_devuelve int) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE pid bigint; it bigint; pr bigint; s bigint := pg_temp.g(p_suc); c bigint := (SELECT id FROM clientes WHERE sucursal_id = pg_temp.g(p_suc)::bigint); x text;
BEGIN
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id) VALUES ('Devuelto ' || p_nom, 1000, 100, 1, s) RETURNING id INTO pr;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id, tipo_factura)
  VALUES (c, public._tablero_hoy(), 'asignado', 5000, 0, 'pendiente', 'app', pg_temp.g('Juan')::uuid, pg_temp.g('Juan')::uuid, s, pg_temp.g('Raúl')::uuid, 'ZZ') RETURNING id INTO pid;
  INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, sucursal_id) VALUES (pid, pr, 5, 1000, 5000, s) RETURNING id INTO it;
  INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, cobrado_por, sucursal_id, referencia)
  VALUES (c, pid, 5000, 'transferencia', public._tablero_hoy(), pg_temp.g('Raúl')::uuid, pg_temp.g('Raúl')::uuid, s, p_nom);
  INSERT INTO k SELECT p_nom, max(id) FROM transferencias_verificacion WHERE referencia = p_nom;
  x := pg_temp.como(pg_temp.g('Ana')::uuid, s, format('SELECT public.registrar_salvedad(%s, %s, %s, ''cliente_rechaza'')->>''success''', pid, it, p_devuelve));
  IF x IS DISTINCT FROM 'true' THEN RAISE EXCEPTION 'la devolución de % no se armó: %', p_nom, x; END IF;
END $f$;
-- Lo que muestra Rendiciones y lo que dice Telegram, con el importe que tiene que mostrar el banco.
CREATE FUNCTION pg_temp.los_dos(p_suc text) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(pg_temp.g('Ana')::uuid, pg_temp.g(p_suc)::bigint, $q$SELECT jsonb_array_length(j->'items') || ' por ' ||
    COALESCE((SELECT sum((i->>'monto_vivo')::numeric + (i->>'monto_devuelto')::numeric)::int FROM jsonb_array_elements(j->'items') i), 0)
    FROM (SELECT public.transferencias_a_verificar() AS j) x$q$) || ' / ' || split_part(pg_temp.telegram(p_suc), ' desde', 1) $f$;
DO $e$
DECLARE a bigint := pg_temp.g('central'); n bigint := pg_temp.g('norte'); x text;
BEGIN
  PERFORM pg_temp.cobro_devuelto('t5', 'norte', 5);
  PERFORM pg_temp.v('X14', 'devolvió toda la boleta antes de verificarla: los $ 5.000 siguen esperando en los dos lados', pg_temp.los_dos('norte'), '2 por 10000 / 2 por 10000');
  x := pg_temp.como(pg_temp.g('Eva')::uuid, n, format('SELECT public.marcar_transferencia(%s, ''no_entro'')::text', pg_temp.g('t5')));
  PERFORM pg_temp.v('X15', 'y si no entró, nadie debe nada: sale de los dos lados', CASE WHEN x LIKE 'ERROR%' THEN x ELSE pg_temp.los_dos('norte') END, '1 por 5000 / 1 por 5000');
  PERFORM pg_temp.cobro_devuelto('t6', 'central', 2);
  PERFORM pg_temp.v('X16', 'devolvió $ 2.000 de $ 5.000: el banco tiene que mostrar $ 5.000, y es lo que dicen los dos', pg_temp.los_dos('central'), '3 por 30000 / 3 por 30000');
  x := pg_temp.como(pg_temp.g('Ana')::uuid, a, format('SELECT public.marcar_transferencia(%s, ''no_entro'')::text', pg_temp.g('t6')));
  PERFORM pg_temp.v('X17', 'si ésa no entró, falta decidir quién debe lo que se quedó: sigue en los dos lados', CASE WHEN x LIKE 'ERROR%' THEN x ELSE pg_temp.los_dos('central') END, '3 por 30000 / 3 por 30000');
END $e$;

-- Pedidos trabados en un teléfono, con el detalle (decisión del dueño del 29/12). Contrato:
-- public.informar_cola_telefono(p_dispositivo uuid, p_colas jsonb) con TODO lo que esa persona tiene en ese teléfono:
-- [{sucursal_id, pedidos: [{cliente, total, creado, rechazado, motivo, productos: [{nombre, cantidad, regalo}]}]}]; [] = nada. Los conteos los saca el servidor.
-- Tabla telefonos_sin_enviar, public.pedidos_en_telefonos() para la oficina (nombre, sin_mandar, rechazados, pedidos, informado_at)
-- y public.revisar_telefonos_callados(), que llama el reloj de la base.
-- El que espera es de Kiosco Luna por 12.000; el rechazado, de Kiosco Sol por 8.000 (dos horas después, si hay de los dos).
CREATE FUNCTION pg_temp.informa(p_tel text, p_suc text, p_sin int, p_rech int, p_desde timestamptz, p_total text DEFAULT '8000', p_motivo text DEFAULT 'El cliente está inactivo.') RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.como(pg_temp.g('Juan')::uuid, pg_temp.g(p_suc)::bigint, format('SELECT COALESCE(public.informar_cola_telefono(%L::uuid, %L::jsonb)::text, ''ok'')', md5(p_tel)::uuid,
    CASE WHEN p_sin + p_rech = 0 THEN '[]'::jsonb ELSE jsonb_build_array(jsonb_build_object('sucursal_id', pg_temp.g(p_suc)::bigint, 'pedidos',
      CASE WHEN p_sin = 1 THEN jsonb_build_array(jsonb_build_object('cliente', 'Kiosco Luna', 'total', 12000, 'creado', p_desde, 'rechazado', false, 'motivo', NULL, 'productos', '[{"nombre": "Yerba", "cantidad": 10, "regalo": false}, {"nombre": "Azúcar", "cantidad": 1, "regalo": true}]'::jsonb)) ELSE '[]'::jsonb END ||
      CASE WHEN p_rech = 1 THEN jsonb_build_array(jsonb_build_object('cliente', 'Kiosco Sol', 'total', p_total, 'creado', p_desde + CASE WHEN p_sin = 1 THEN interval '2 hours' ELSE interval '0' END, 'rechazado', true, 'motivo', p_motivo)) ELSE '[]'::jsonb END)) END)) $f$;
CREATE FUNCTION pg_temp.callado(p_dias int) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE x text;
BEGIN
  x := pg_temp.corre(format('WITH u AS (UPDATE public.telefonos_sin_enviar SET informado_at = now() - interval ''%s days'' RETURNING 1) SELECT count(*)::text FROM u', p_dias));
  IF x LIKE 'ERROR%' THEN RETURN x; END IF;
  RETURN pg_temp.corre('SELECT COALESCE(public.revisar_telefonos_callados()::text, ''ok'')');
END $f$;
CREATE FUNCTION pg_temp.hora(t timestamptz) RETURNS text LANGUAGE sql AS $f$ SELECT to_char(t AT TIME ZONE 'America/Argentina/Tucuman', 'DD/MM" a las "HH24:MI') $f$;
DO $e$
DECLARE t0 timestamptz := now(); x text; c text := 'telefono_sin_enviar';
BEGIN
  x := pg_temp.informa('A', 'norte', 1, 0, t0 - interval '10 minutes');
  PERFORM pg_temp.v('P1', 'uno que espera hace 10 minutos no avisa: se manda solo', CASE WHEN x LIKE 'ERROR%' THEN x ELSE pg_temp.suenan(c) END, 'nadie');
  x := pg_temp.informa('A', 'norte', 1, 0, t0 - interval '3 hours');
  PERFORM pg_temp.v('P2', 'si lleva más de 2 horas suena a la encargada, y al admin no', pg_temp.suenan(c), 'Eva 1');
  PERFORM pg_temp.v('P3', 'el texto de uno que espera', pg_temp.texto(c), 'Juan tiene 1 pedido sin cargar en su teléfono | Kiosco Luna, $ 12.000, del ' || pg_temp.hora(t0 - interval '3 hours') || '. Está esperando para mandarse.');
  x := pg_temp.informa('A', 'norte', 1, 0, t0 - interval '3 hours');
  PERFORM pg_temp.v('P4', 'si el teléfono informa lo mismo no suena de nuevo', pg_temp.suenan(c), 'Eva 1');
  UPDATE notificaciones SET leida = true, leida_at = now() WHERE tipo = c;
  x := pg_temp.informa('A', 'norte', 1, 0, t0 - interval '3 hours');
  PERFORM pg_temp.v('P5', 'leído y sin cambios, calla', CASE WHEN x LIKE 'ERROR%' THEN x ELSE pg_temp.suenan(c) END, 'nadie');
  x := pg_temp.informa('A', 'norte', 1, 1, t0 - interval '3 hours');
  PERFORM pg_temp.v('P6', 'si se suma un rechazado vuelve a sonar, con los dos', pg_temp.suenan(c) || ' | ' || COALESCE(pg_temp.texto(c), ''),
    'Eva 1 | Juan tiene 2 pedidos sin cargar en su teléfono | 1 rechazado, que no se manda solo, y 1 esperando: Kiosco Luna $ 12.000 y Kiosco Sol $ 8.000. El más viejo es del ' || pg_temp.hora(t0 - interval '3 hours') || '.');
  x := pg_temp.como(pg_temp.g('Eva')::uuid, pg_temp.g('norte')::bigint, 'SELECT string_agg(format(''%s: %s sin mandar, %s rechazado: %s'', nombre, sin_mandar, rechazados, (SELECT string_agg(concat_ws('' '', p->>''cliente'', p->>''total'', p->>''motivo'', (SELECT string_agg(concat_ws('' '', r->>''cantidad'', r->>''nombre'', CASE WHEN (r->>''regalo'')::boolean THEN ''de regalo'' END), '', '') FROM jsonb_array_elements(p->''productos'') r)), '' / '') FROM jsonb_array_elements(pedidos) p)), '' · '') FROM public.pedidos_en_telefonos()');
  PERFORM pg_temp.v('P7', 'la encargada lo ve en Pedidos aunque haya leído el aviso, con cliente, importe, motivo y productos', x, 'Juan: 1 sin mandar, 1 rechazado: Kiosco Luna 12000 10 Yerba, 1 Azúcar de regalo / Kiosco Sol 8000 El cliente está inactivo.');
  x := pg_temp.como(pg_temp.g('Ana')::uuid, pg_temp.g('central')::bigint, 'SELECT count(*)::text FROM public.pedidos_en_telefonos()');
  PERFORM pg_temp.v('P8', 'en otra sucursal no aparece', x, '0');
  x := pg_temp.informa('A', 'norte', 0, 0, NULL);
  PERFORM pg_temp.v('P9', 'cuando el teléfono los mandó o los borró, el aviso se apaga solo', pg_temp.suenan(c) || ' de ' || (SELECT count(*) > 0 FROM notificaciones WHERE tipo = c), 'nadie de true');

  x := pg_temp.informa('B', 'central', 0, 1, t0 - interval '5 minutes');
  PERFORM pg_temp.v('P10', 'donde no hay encargado suena a los admins, y un rechazado avisa enseguida', pg_temp.suenan(c), 'Ana 1 · Beto 1');
  PERFORM pg_temp.v('P11', 'el texto de un rechazado', pg_temp.texto(c), 'Juan tiene 1 pedido sin cargar en su teléfono | Kiosco Sol, $ 8.000, del ' || pg_temp.hora(t0 - interval '5 minutes') || '. Fue rechazado y no se manda solo: El cliente está inactivo.');
  UPDATE notificaciones SET leida = true, leida_at = now() WHERE tipo = c;
  x := pg_temp.callado(2);
  PERFORM pg_temp.v('P12', 'dos días sin noticias del teléfono: todavía calla', CASE WHEN x LIKE 'ERROR%' THEN x ELSE pg_temp.suenan(c) END, 'nadie');
  x := pg_temp.callado(3);
  PERFORM pg_temp.v('P13', 'a los 3 días sin noticias avisa por última vez', pg_temp.suenan(c) || ' | ' || COALESCE(pg_temp.texto(c), ''),
    'Ana 1 · Beto 1 | El teléfono de Juan no se conecta desde el ' || pg_temp.dia((now() AT TIME ZONE 'America/Argentina/Tucuman')::date - 3) || ' | Tenía 1 pedido sin cargar: Kiosco Sol $ 8.000. Hablá con Juan: si el teléfono no vuelve, hay que cargarlo de nuevo.');
  x := pg_temp.callado(7);
  PERFORM pg_temp.v('P14', 'a los 7 días sin noticias se apaga y sale de la lista', CASE WHEN x LIKE 'ERROR%' THEN x ELSE pg_temp.suenan(c) || ' · ' || pg_temp.corre('SELECT count(*)::text FROM public.telefonos_sin_enviar') END, 'nadie · 0');
  PERFORM pg_temp.v('P18', 'pero el último aviso sigue en la campanita, con el pedido', (SELECT string_agg(DISTINCT 'está', '') FROM notificaciones WHERE tipo = c AND titulo LIKE 'El teléfono de Juan%' AND mensaje LIKE '%Kiosco Sol $ 8.000%'), 'está');

  x := pg_temp.informa('C', 'central', 0, 1, t0 + interval '400 days');
  PERFORM pg_temp.v('P15', 'un teléfono con la fecha adelantada no rompe: se toma la hora del servidor', split_part(COALESCE(pg_temp.texto(c), x), ' | ', 2), 'Kiosco Sol, $ 8.000, del ' || pg_temp.hora(t0) || '. Fue rechazado y no se manda solo: El cliente está inactivo.');
  x := pg_temp.informa('E', 'central', 0, 1, t0 - interval '5 minutes', 'NaN', repeat('x', 5000));
  PERFORM pg_temp.v('P19', 'un importe roto o un motivo larguísimo no pierden el aviso: sale sin importe y recortado', CASE WHEN x LIKE 'ERROR%' THEN x ELSE
    (SELECT string_agg(DISTINCT CASE WHEN mensaje LIKE 'Kiosco Sol, del %' AND length(mensaje) <= 500 THEN 'bien' ELSE left(mensaje, 80) END, ' ') FROM notificaciones WHERE tipo = c AND mensaje LIKE '%xxx%') END, 'bien');
  x := pg_temp.como(pg_temp.g('Eva')::uuid, pg_temp.g('norte')::bigint, format('SELECT COALESCE(public.informar_cola_telefono(%L::uuid, %L::jsonb)::text, ''ok'')', md5('D')::uuid,
        jsonb_build_array(jsonb_build_object('sucursal_id', pg_temp.g('central')::bigint, 'pedidos', jsonb_build_array(jsonb_build_object('cliente', 'X', 'total', 1, 'creado', now(), 'rechazado', true, 'motivo', 'x'))))));
  PERFORM pg_temp.v('P16', 'nadie informa pedidos en una sucursal que no es suya', CASE WHEN x LIKE 'ERROR 42501%' THEN 'rechazado' ELSE x END, 'rechazado');
  x := pg_temp.como(pg_temp.g('Juan')::uuid, pg_temp.g('norte')::bigint, format('SELECT COALESCE(public.informar_cola_telefono(%L::uuid, %L::jsonb)::text, ''ok'')', md5('F')::uuid,
        jsonb_build_array(jsonb_build_object('sucursal_id', pg_temp.g('norte')::bigint, 'pedidos', (SELECT jsonb_agg(jsonb_build_object('cliente', 'Kiosco ' || i, 'total', 1000, 'creado', t0 - interval '3 hours' + i * interval '1 minute', 'rechazado', false, 'motivo', NULL) ORDER BY i) FROM generate_series(1, 5) i)))));
  PERFORM pg_temp.v('P20', 'con muchos pedidos el aviso nombra tres y dice cuántos más', COALESCE(pg_temp.texto(c), x), 'Juan tiene 5 pedidos sin cargar en su teléfono | 5 esperando: Kiosco 1 $ 1.000, Kiosco 2 $ 1.000, Kiosco 3 $ 1.000 y 2 más. El más viejo es del ' || pg_temp.hora(t0 - interval '179 minutes') || '.');
  x := pg_temp.como(pg_temp.g('Juan')::uuid, pg_temp.g('central')::bigint, 'SELECT count(*)::text FROM public.pedidos_en_telefonos()');
  PERFORM pg_temp.v('P17', 'el preventista no ve los teléfonos de los demás', CASE WHEN x LIKE 'ERROR 42501%' THEN 'rechazado' ELSE x END, 'rechazado');
END $e$;

-- Lo que sumó la revisión de la migración (X). Va después de rutas y de telefonos: usa sus ayudas y a Raúl, Juan, Eva y Ana.
DO $e$
DECLARE t0 timestamptz := now(); h date := public._tablero_hoy(); x text; c text := 'telefono_sin_enviar'; norte bigint := pg_temp.g('norte'); central bigint := pg_temp.g('central');
BEGIN
  DELETE FROM telefonos_sin_enviar; DELETE FROM notificaciones WHERE tipo IN (c, 'ruta_abierta');

  -- Un reintento.
  x := pg_temp.informa('X', 'norte', 0, 1, t0 - interval '10 minutes');
  x := pg_temp.como(pg_temp.g('Juan')::uuid, norte, format('SELECT COALESCE(public.informar_cola_telefono(%L::uuid, %L::jsonb)::text, ''ok'')', md5('X')::uuid,
        jsonb_build_array(jsonb_build_object('sucursal_id', norte, 'pedidos', jsonb_build_array(jsonb_build_object('cliente', 'Kiosco Sol', 'total', 8000, 'creado', t0 - interval '10 minutes', 'rechazado', false))))));
  PERFORM pg_temp.v('X1', 'el que se está reintentando no apaga el aviso que nadie leyó: dice que espera', pg_temp.suenan(c) || ' | ' || COALESCE(pg_temp.texto(c), ''),
    'Eva 1 | Juan tiene 1 pedido sin cargar en su teléfono | Kiosco Sol, $ 8.000, del ' || pg_temp.hora(t0 - interval '10 minutes') || '. Está esperando para mandarse.');
  x := pg_temp.informa('X', 'norte', 0, 1, t0 - interval '10 minutes');
  PERFORM pg_temp.v('X2', 'y rechazado otra vez, sigue sin leer', pg_temp.suenan(c) || ' | ' || right(COALESCE(pg_temp.texto(c), ''), 22), 'Eva 1 | cliente está inactivo.');

  -- Quien dejó la oficina.
  UPDATE perfiles SET rol = 'preventista' WHERE id = pg_temp.g('Eva')::uuid;
  x := pg_temp.informa('X', 'norte', 1, 1, t0 - interval '3 hours');
  PERFORM pg_temp.v('X3', 'a quien dejó de ser encargada no se le escribe nada nuevo, y su aviso se apaga', pg_temp.suenan(c) || ' · ' ||
    (SELECT count(*) FROM notificaciones WHERE tipo = c AND usuario_id = pg_temp.g('Eva')::uuid AND mensaje LIKE '%Kiosco Luna%'), 'Ana 1 · 0');
  UPDATE perfiles SET rol = 'encargado' WHERE id = pg_temp.g('Eva')::uuid;
  PERFORM pg_temp.ruta('x', 'norte', 1, 3); x := pg_temp.manana('x', 1);
  UPDATE perfiles SET rol = 'preventista' WHERE id = pg_temp.g('Eva')::uuid;
  x := pg_temp.marcar('x1', 'entregado');
  PERFORM pg_temp.v('X4', 'lo mismo con el aviso de la ruta', pg_temp.suenan('ruta_abierta') || ' | ' || split_part(COALESCE(pg_temp.texto('ruta_abierta'), ''), '. ', 1) || ' · ' ||
    (SELECT count(*) FROM notificaciones WHERE tipo = 'ruta_abierta' AND usuario_id = pg_temp.g('Eva')::uuid AND mensaje LIKE 'Quedaron 3 %'),
    'Ana 1 | La ruta de Raúl del ' || pg_temp.dia(h - 1) || ' quedó abierta | Quedaron 2 boletas sin marcar · 1');
  UPDATE perfiles SET rol = 'encargado' WHERE id = pg_temp.g('Eva')::uuid;

  -- La ruta que se cierra y se reabre.
  x := pg_temp.manana('x', 3); x := pg_temp.marcar('x2', 'entregado'); x := pg_temp.marcar('x3', 'entregado');
  PERFORM pg_temp.v('X5', 'cerrada, se apaga', pg_temp.suenan('ruta_abierta'), 'nadie');
  UPDATE recorridos SET estado = 'en_curso' WHERE id = pg_temp.g('x')::bigint;
  UPDATE pedidos SET estado = 'asignado', fecha_entrega = NULL WHERE id = pg_temp.g('x3')::bigint;
  x := pg_temp.manana('x', 4);
  PERFORM pg_temp.v('X6', 'reabierta, vuelve a sonar a la mañana siguiente sin esperar al día 7', pg_temp.suenan('ruta_abierta'), 'Ana 1 · Eva 1');

  -- Una sucursal que ya no es suya.
  x := pg_temp.como(pg_temp.g('Juan')::uuid, norte, format('SELECT COALESCE(public.informar_cola_telefono(%L::uuid, %L::jsonb)::text, ''ok'')', md5('Y')::uuid, (SELECT jsonb_agg(jsonb_build_object('sucursal_id', s, 'pedidos', jsonb_build_array(jsonb_build_object('cliente', 'De antes', 'total', 100, 'creado', t0 - interval '3 hours', 'rechazado', false)))) FROM unnest(ARRAY[norte, central]) s)));
  DELETE FROM usuario_sucursales WHERE usuario_id = pg_temp.g('Juan')::uuid AND sucursal_id = central;
  UPDATE telefonos_sin_enviar SET informado_at = now() - interval '2 days' WHERE dispositivo = md5('Y')::uuid;
  x := pg_temp.como(pg_temp.g('Juan')::uuid, norte, format('SELECT COALESCE(public.informar_cola_telefono(%L::uuid, %L::jsonb)::text, ''ok'')', md5('Y')::uuid, (SELECT jsonb_agg(jsonb_build_object('sucursal_id', s, 'pedidos', jsonb_build_array(jsonb_build_object('cliente', 'De ahora', 'total', 100, 'creado', t0 - interval '3 hours', 'rechazado', false)))) FROM unnest(ARRAY[norte, central]) s)));
  PERFORM pg_temp.v('X7', 'si lo sacaron de una sucursal, lo de las dos se sigue informando', CASE WHEN x LIKE 'ERROR%' THEN x ELSE 'ok' END || ' · ' || (SELECT count(*) FROM telefonos_sin_enviar WHERE dispositivo = md5('Y')::uuid AND pedidos::text LIKE '%De ahora%' AND informado_at > now() - interval '1 day'), 'ok · 2');
  x := pg_temp.como(pg_temp.g('Juan')::uuid, norte, format('SELECT COALESCE(public.informar_cola_telefono(%L::uuid, %L::jsonb)::text, ''ok'')', md5('Z')::uuid, (SELECT jsonb_agg(jsonb_build_object('sucursal_id', s, 'pedidos', jsonb_build_array(jsonb_build_object('cliente', 'Nuevo', 'total', 3702.2999999999997, 'creado', t0 + interval '1 day', 'rechazado', false)))) FROM unnest(ARRAY[norte, central]) s)));
  PERFORM pg_temp.v('X8', 'con otro teléfono, la ajena se saltea y la propia entra, con el importe al centavo', CASE WHEN x LIKE 'ERROR%' THEN x ELSE 'ok' END || ' · ' || (SELECT string_agg((sucursal_id = norte) || ' ' || (pedidos -> 0 ->> 'total'), ', ') FROM telefonos_sin_enviar WHERE dispositivo = md5('Z')::uuid), 'ok · true 3702.3');

  -- El reloj adelantado: cuenta desde que se lo vio.
  UPDATE telefonos_sin_enviar SET vistos = (SELECT jsonb_object_agg(e.key, now() - interval '3 hours') FROM jsonb_each(vistos) e) WHERE dispositivo = md5('Z')::uuid;
  DELETE FROM notificaciones WHERE tipo = c;
  x := pg_temp.como(pg_temp.g('Juan')::uuid, norte, format('SELECT COALESCE(public.informar_cola_telefono(%L::uuid, %L::jsonb)::text, ''ok'')', md5('Z')::uuid, jsonb_build_array(jsonb_build_object('sucursal_id', norte, 'pedidos', jsonb_build_array(jsonb_build_object('cliente', 'Nuevo', 'total', 100, 'creado', t0 + interval '1 day', 'rechazado', false))))));
  PERFORM pg_temp.v('X9', 'uno que espera con el reloj adelantado suena a las 2 horas de haberlo visto', pg_temp.suenan(c) || ' | ' || split_part(COALESCE(pg_temp.texto(c), ''), ' | ', 2), 'Eva 1 | Nuevo, $ 100, del ' || pg_temp.hora(t0 - interval '3 hours') || '. Está esperando para mandarse.');

  -- Sin el reloj de la base.
  UPDATE telefonos_sin_enviar SET informado_at = now() - interval '7 days';
  PERFORM pg_temp.v('X10', 'a los 7 días no se muestra aunque el reloj no haya corrido', pg_temp.como(pg_temp.g('Ana')::uuid, norte, 'SELECT count(*)::text FROM public.pedidos_en_telefonos()'), '0');

  -- Un rechazado de hace horas que se reintenta.
  DELETE FROM telefonos_sin_enviar; DELETE FROM notificaciones WHERE tipo = c;
  x := pg_temp.informa('V', 'norte', 0, 1, t0 - interval '3 hours');
  UPDATE notificaciones SET leida = true, leida_at = now() WHERE tipo = c;
  x := pg_temp.como(pg_temp.g('Juan')::uuid, norte, format('SELECT COALESCE(public.informar_cola_telefono(%L::uuid, %L::jsonb)::text, ''ok'')', md5('V')::uuid,
        jsonb_build_array(jsonb_build_object('sucursal_id', norte, 'pedidos', jsonb_build_array(jsonb_build_object('cliente', 'Kiosco Sol', 'total', 8000, 'creado', t0 - interval '3 hours', 'rechazado', false))))));
  PERFORM pg_temp.v('X11', 'uno rechazado y ya leído no suena porque se lo reintente', CASE WHEN x LIKE 'ERROR%' THEN x ELSE pg_temp.suenan(c) END, 'nadie');
  -- La única encargada deja la oficina con el aviso sin leer.
  DELETE FROM telefonos_sin_enviar; DELETE FROM notificaciones WHERE tipo = c;
  x := pg_temp.informa('W', 'norte', 0, 1, t0 - interval '10 minutes');
  UPDATE perfiles SET rol = 'preventista' WHERE id = pg_temp.g('Eva')::uuid;
  x := pg_temp.informa('W', 'norte', 0, 1, t0 - interval '10 minutes');
  PERFORM pg_temp.v('X12', 'si la única encargada se va, el aviso pasa a los admins', pg_temp.suenan(c), 'Ana 1');
  x := pg_temp.informa('W', 'norte', 0, 1, t0 - interval '10 minutes');
  UPDATE notificaciones SET leida = true, leida_at = now() WHERE tipo = c;
  x := pg_temp.informa('W', 'norte', 0, 1, t0 - interval '10 minutes');
  PERFORM pg_temp.v('X13', 'y leído por ellos, calla', CASE WHEN x LIKE 'ERROR%' THEN x ELSE pg_temp.suenan(c) END, 'nadie');
END $e$;

DO $fin$
DECLARE v text := (SELECT string_agg(format('%s · %s · esperaba: %s · dio: %s', id, que, espera, obtuvo), E'\n' ORDER BY n) FROM r WHERE obtuvo IS DISTINCT FROM espera);
BEGIN
  IF v IS NOT NULL THEN RAISE EXCEPTION E'ENSAYO FALLÓ\n%', v; END IF;
  RAISE NOTICE 'ENSAYO OK · % pruebas', (SELECT count(*) FROM r);
END $fin$;
ROLLBACK;
