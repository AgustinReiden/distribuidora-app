-- Ensayo de los avisos «Producto sin precio» que se apagan solos (auditoría 2026-12, puntos 07-6, 08-6 y 13-6).
--
-- Al ponerle precio a un producto, su aviso queda leído para todos los que lo recibieron. Un aviso que
-- agrupa varios productos, sólo cuando todos tienen precio. La marca va por sentencia, no por fila, y una
-- actualización de precios de productos que ya tenían no toca la tabla de avisos.
--
-- Un único DO que arma sus propios datos y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no
-- deja rastro. Corre sobre la base de CI sin datos. Cuenta trabajo (bloques tocados), no segundos.
--
--   P1 · el precio se pone desde la ficha: el aviso queda leído, con su hora, para todos.
--   P2 · se pone con la actualización masiva (`actualizar_precios_masivo`): igual.
--   P3 · mientras no tenga precio, nadie lo apaga: cambiarle el nombre o el stock lo deja prendido (regresión).
--   G1 · un aviso de 3 productos sigue prendido con 2 precios puestos y se apaga con el tercero.
--   G2 · uno de 52 no se apaga con los primeros 50, y sí con los 52.
--   G3 · un producto borrado o desactivado no deja prendido el aviso que lo agrupaba.
--   G4 · igual si eso es lo último que pasa: dos ya tienen precio y el tercero se desactiva o se borra.
--   I1 · el de un producto inactivo también se apaga al ponerle precio o al borrarlo, y no antes.
--   O1 · no toca el aviso de otro producto ni uno de otra cosa con el mismo número (regresión).
--   O2 · el que alguien ya había leído conserva la hora en que lo leyó (regresión).
--   O3 · si el precio vuelve a 0 avisa de nuevo, y ese aviso también se apaga al ponerle precio.
--   T1 · subir de 100 a 110 el precio de 400 productos, o cambiarles el stock, no lee ni una vez la tabla de
--        avisos: ni en una sentencia ni con la actualización masiva (regresión: hoy tampoco).
--   T2 · cargarles precio a 400 de una vez cuesta por producto lo mismo que a 100; con la actualización
--        masiva, los últimos 100 cuestan lo mismo que los primeros 100. Y los dos avisos quedan leídos.
--   T4 · después de un cambio de un solo producto, cargarles precio a 2.000 de una vez le cuesta lo mismo al
--        trigger que si fuera lo primero de la sesión (su plan queda guardado con el tamaño de la primera
--        sentencia). Las tablas de transición no tocan bloques: va el tiempo propio de la función contra
--        esa referencia, en la misma corrida.
--   T3 · la marca va por sentencia: ningún trigger por fila de `productos` escribe `leida`.
--   S1 · ninguna función de trigger de `productos` ni de `notificaciones` la ejecutan anon ni authenticated.

DO $ensayo$
DECLARE
  v_tag    text := 'P10S ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_ad2    uuid := gen_random_uuid();
  v_en     uuid := gen_random_uuid();
  v_dest   int;
  v_p      bigint;
  v_q      bigint;
  v_ids    bigint[];
  v_antes  bigint;
  v_t100   numeric;
  v_t400   numeric;
  v_tr     numeric[] := '{}';
  v_t0     numeric;
  v_ref    numeric;
  v_t      numeric;
  v_leida  timestamptz := '2026-01-02 10:00:00+00';
  v_txt    text;
  v_n      int;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'p10s-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_ad, 'admin', 'AD'), (v_ad2, 'admin', 'AD2'), (v_en, 'encargado', 'EN')) AS u(id, rol, que);

  -- ---------------------------------------------------------------- helpers -
  -- Corre algo como una persona de la sucursal 1.
  CREATE OR REPLACE FUNCTION pg_temp.como(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', p_uid::text, true);
    PERFORM set_config('request.headers', '{"x-sucursal-id":"1"}', true);
    SET LOCAL ROLE authenticated;
    EXECUTE p_sql INTO v;
    RESET ROLE;
    PERFORM set_config('request.jwt.claims', '', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.headers', '', true);
    RETURN v;
  END $f$;
  -- Alta de n productos en una sola operación, con un precio (0 = sin precio).
  CREATE OR REPLACE FUNCTION pg_temp.alta(p_uid uuid, p_nombre text, p_n int, p_precio numeric) RETURNS bigint[] LANGUAGE sql AS $f$
    SELECT pg_temp.como(p_uid, format(
      'WITH x AS (INSERT INTO productos (nombre, precio, sucursal_id) SELECT %L || g, %s, 1 FROM generate_series(1, %s) g RETURNING id)
       SELECT array_agg(id ORDER BY id)::text FROM x', p_nombre || ' ', p_precio, p_n))::bigint[];
  $f$;
  -- Poner un precio: en una sentencia (la ficha), o con la actualización masiva.
  CREATE OR REPLACE FUNCTION pg_temp.precio(p_uid uuid, p_ids bigint[], p_precio numeric) RETURNS int LANGUAGE sql AS $f$
    SELECT pg_temp.como(p_uid, format(
      'WITH x AS (UPDATE productos SET precio = %s WHERE id = ANY(%L::bigint[]) RETURNING id) SELECT count(*)::text FROM x',
      p_precio, p_ids))::int;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.masivo(p_uid uuid, p_ids bigint[], p_precio numeric) RETURNS int LANGUAGE sql AS $f$
    SELECT pg_temp.como(p_uid, format('SELECT public.actualizar_precios_masivo(%L::jsonb, NULL)->>''actualizados''',
      (SELECT jsonb_agg(jsonb_build_object('producto_id', i, 'precio_final', p_precio)) FROM unnest(p_ids) i)))::int;
  $f$;
  -- Los avisos sin precio de un producto, o los agrupados que lo nombran: 'leídos/total'.
  CREATE OR REPLACE FUNCTION pg_temp.avisos(p_id bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT count(*) FILTER (WHERE leida AND leida_at IS NOT NULL) || '/' || count(*)
      FROM notificaciones
     WHERE tipo = 'producto_sin_precio'
       AND ((entidad_tipo = 'producto' AND entidad_id = p_id) OR payload->'primeros_ids' @> to_jsonb(p_id));
  $f$;
  -- Bloques tocados en esta transacción, de una o más tablas y sus índices.
  CREATE OR REPLACE FUNCTION pg_temp.bloques(VARIADIC p_tablas text[]) RETURNS bigint LANGUAGE sql VOLATILE AS $f$
    SELECT COALESCE(sum(pg_stat_get_xact_blocks_fetched(c.oid)), 0)::bigint
      FROM pg_class c
     WHERE c.oid = ANY (SELECT ('public.' || t)::regclass::oid FROM unnest(p_tablas) t)
        OR c.oid IN (SELECT i.indexrelid FROM pg_index i WHERE i.indrelid = ANY (SELECT ('public.' || t)::regclass::oid FROM unnest(p_tablas) t));
  $f$;

  -- Tiempo propio del trigger en esta transacción (0 si todavía no existe).
  CREATE OR REPLACE FUNCTION pg_temp.ms_del_trigger() RETURNS numeric LANGUAGE sql VOLATILE AS $f$
    SELECT COALESCE(round(pg_stat_get_xact_function_self_time(to_regprocedure('public.productos_apagar_avisos_sin_precio()'))::numeric, 1), 0);
  $f$;

  SELECT count(DISTINCT us.usuario_id) INTO v_dest
    FROM usuario_sucursales us JOIN perfiles p ON p.id = us.usuario_id
   WHERE us.sucursal_id = 1 AND p.rol IN ('admin', 'encargado') AND p.activo IS NOT FALSE;

  -- -------------------------------------------------------------------- P1 --
  v_p := (pg_temp.alta(v_ad, v_tag || ' P1', 1, 0))[1];
  IF v_dest < 3 OR pg_temp.avisos(v_p) <> '0/' || v_dest THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ: el alta sin precio tenía que avisar a % personas (más de 2) y dejó %', v_dest, pg_temp.avisos(v_p);
  END IF;
  -- -------------------------------------------------------------------- P3 --
  PERFORM pg_temp.como(v_ad, format('UPDATE productos SET nombre = nombre || '' bis'', stock_minimo = 3 WHERE id = %s RETURNING id::text', v_p));
  IF pg_temp.avisos(v_p) <> '0/' || v_dest THEN
    v_fallas := v_fallas || format('P3 · (regresión) cambiarle el nombre sin ponerle precio dejó leídos %s', pg_temp.avisos(v_p));
  END IF;
  -- O1: el de otro producto, y uno de otra cosa con el mismo número.
  v_q := (pg_temp.alta(v_ad, v_tag || ' O1', 1, 0))[1];
  INSERT INTO notificaciones (usuario_id, sucursal_id, tipo, titulo, entidad_tipo, entidad_id)
  VALUES (v_ad2, 1, 'pedido_no_entregado', v_tag, 'pedido', v_p);
  -- O2: alguien ya lo había leído.
  UPDATE notificaciones SET leida = true, leida_at = v_leida
   WHERE tipo = 'producto_sin_precio' AND entidad_id = v_p AND usuario_id = v_en;

  PERFORM pg_temp.precio(v_ad, ARRAY[v_p], 150);
  IF pg_temp.avisos(v_p) <> v_dest || '/' || v_dest THEN
    v_fallas := v_fallas || format('P1 · con el precio puesto desde la ficha quedaron leídos %s avisos; se esperaban todos (%s)', pg_temp.avisos(v_p), v_dest);
  END IF;
  IF pg_temp.avisos(v_q) <> '0/' || v_dest
     OR EXISTS (SELECT 1 FROM notificaciones WHERE titulo = v_tag AND leida) THEN
    v_fallas := v_fallas || format('O1 · (regresión) se apagó el aviso de otro producto (%s) o el de un pedido con el mismo número', pg_temp.avisos(v_q));
  END IF;
  IF (SELECT leida_at FROM notificaciones WHERE tipo = 'producto_sin_precio' AND entidad_id = v_p AND usuario_id = v_en) IS DISTINCT FROM v_leida THEN
    v_fallas := v_fallas || 'O2 · (regresión) cambió la hora del que ya estaba leído'::text;
  END IF;

  -- -------------------------------------------------------------------- P2 --
  PERFORM pg_temp.masivo(v_ad, ARRAY[v_q], 200);
  IF (SELECT precio FROM productos WHERE id = v_q) <> 200 THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ: la actualización masiva no puso el precio';
  END IF;
  IF pg_temp.avisos(v_q) <> v_dest || '/' || v_dest THEN
    v_fallas := v_fallas || format('P2 · con la actualización masiva quedaron leídos %s avisos; se esperaban todos (%s)', pg_temp.avisos(v_q), v_dest);
  END IF;

  -- -------------------------------------------------------------------- O3 --
  PERFORM pg_temp.precio(v_ad, ARRAY[v_q], 0);
  SELECT count(*) INTO v_n FROM notificaciones WHERE tipo = 'producto_sin_precio' AND entidad_id = v_q AND NOT leida;
  IF v_n < v_dest THEN
    v_fallas := v_fallas || format('O3 · (regresión) el precio que volvió a 0 dejó %s avisos sin leer; se esperaban al menos %s', v_n, v_dest);
  END IF;
  PERFORM pg_temp.precio(v_ad, ARRAY[v_q], 210);
  SELECT count(*) INTO v_n FROM notificaciones WHERE tipo = 'producto_sin_precio' AND entidad_id = v_q AND NOT leida;
  IF v_n <> 0 THEN
    v_fallas := v_fallas || format('O3 · volvió a 0 y se le puso precio otra vez: quedan %s avisos sin leer', v_n);
  END IF;

  -- -------------------------------------------------------------------- I1 --
  FOR i IN 1..2 LOOP
    v_ids[i] := pg_temp.como(v_ad, format(
      'INSERT INTO productos (nombre, precio, activo, sucursal_id) VALUES (%L, 0, false, 1) RETURNING id::text', v_tag || ' I1 ' || i))::bigint;
  END LOOP;
  PERFORM pg_temp.como(v_ad, format('UPDATE productos SET nombre = nombre || '' bis'' WHERE id = %s RETURNING id::text', v_ids[1]));
  IF pg_temp.avisos(v_ids[1]) <> '0/' || v_dest OR pg_temp.avisos(v_ids[2]) <> '0/' || v_dest THEN
    v_fallas := v_fallas || format('I1 · (regresión) el alta de un inactivo sin precio dejó leídos %s y %s avisos; se esperaban 0 de %s', pg_temp.avisos(v_ids[1]), pg_temp.avisos(v_ids[2]), v_dest);
  END IF;
  PERFORM pg_temp.precio(v_ad, v_ids[1:1], 100);
  PERFORM pg_temp.como(v_ad, format('DELETE FROM productos WHERE id = %s RETURNING id::text', v_ids[2]));
  IF pg_temp.avisos(v_ids[1]) <> v_dest || '/' || v_dest THEN
    v_fallas := v_fallas || format('I1 · un inactivo con el precio puesto dejó leídos %s avisos; se esperaban todos (%s)', pg_temp.avisos(v_ids[1]), v_dest);
  END IF;
  IF pg_temp.avisos(v_ids[2]) <> v_dest || '/' || v_dest THEN
    v_fallas := v_fallas || format('I1 · un inactivo sin precio borrado dejó leídos %s avisos; se esperaban todos (%s)', pg_temp.avisos(v_ids[2]), v_dest);
  END IF;

  -- -------------------------------------------------------------------- G1 --
  v_ids := pg_temp.alta(v_ad, v_tag || ' G1', 3, 0);
  IF pg_temp.avisos(v_ids[3]) <> '0/' || v_dest THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ: el alta de 3 sin precio tenía que dejar un aviso por persona y dejó %', pg_temp.avisos(v_ids[3]);
  END IF;
  PERFORM pg_temp.precio(v_ad, v_ids[1:2], 100);
  IF pg_temp.avisos(v_ids[1]) <> '0/' || v_dest THEN
    v_fallas := v_fallas || format('G1 · (regresión) con 2 de 3 precios puestos, el aviso agrupado quedó leído para %s', pg_temp.avisos(v_ids[1]));
  END IF;
  PERFORM pg_temp.precio(v_ad, v_ids[3:3], 100);
  IF pg_temp.avisos(v_ids[1]) <> v_dest || '/' || v_dest THEN
    v_fallas := v_fallas || format('G1 · con los 3 precios puestos quedaron leídos %s avisos agrupados; se esperaban todos (%s)', pg_temp.avisos(v_ids[1]), v_dest);
  END IF;

  -- -------------------------------------------------------------------- G2 --
  v_ids := pg_temp.alta(v_ad, v_tag || ' G2', 52, 0);
  PERFORM pg_temp.precio(v_ad, v_ids[1:50], 100);
  IF pg_temp.avisos(v_ids[1]) <> '0/' || v_dest THEN
    v_fallas := v_fallas || format('G2 · (regresión) con 50 de 52 precios puestos, el aviso agrupado quedó leído para %s', pg_temp.avisos(v_ids[1]));
  END IF;
  PERFORM pg_temp.precio(v_ad, v_ids[51:52], 100);
  IF pg_temp.avisos(v_ids[1]) <> v_dest || '/' || v_dest THEN
    v_fallas := v_fallas || format('G2 · con los 52 precios puestos quedaron leídos %s avisos agrupados; se esperaban todos (%s)', pg_temp.avisos(v_ids[1]), v_dest);
  END IF;

  -- -------------------------------------------------------------------- G3 --
  v_ids := pg_temp.alta(v_ad, v_tag || ' G3', 3, 0);
  PERFORM pg_temp.como(v_ad, format('DELETE FROM productos WHERE id = %s RETURNING id::text', v_ids[1]));
  PERFORM pg_temp.como(v_ad, format('UPDATE productos SET activo = false WHERE id = %s RETURNING id::text', v_ids[2]));
  IF (SELECT count(*) FROM productos WHERE id = ANY(v_ids[1:2]) AND activo) <> 0 THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ: no se pudo borrar uno y desactivar otro';
  END IF;
  PERFORM pg_temp.precio(v_ad, v_ids[3:3], 100);
  IF pg_temp.avisos(v_ids[3]) <> v_dest || '/' || v_dest THEN
    v_fallas := v_fallas || format('G3 · uno borrado, uno desactivado y el tercero con precio: quedaron leídos %s avisos; se esperaban todos (%s)', pg_temp.avisos(v_ids[3]), v_dest);
  END IF;

  -- -------------------------------------------------------------------- G4 --
  v_ids := pg_temp.alta(v_ad, v_tag || ' G4a', 3, 0);
  PERFORM pg_temp.precio(v_ad, v_ids[1:2], 100);
  PERFORM pg_temp.como(v_ad, format('UPDATE productos SET activo = false WHERE id = %s RETURNING id::text', v_ids[3]));
  v_txt := pg_temp.avisos(v_ids[1]);
  v_ids := pg_temp.alta(v_ad, v_tag || ' G4b', 3, 0);
  PERFORM pg_temp.precio(v_ad, v_ids[1:2], 100);
  PERFORM pg_temp.como(v_ad, format('DELETE FROM productos WHERE id = %s RETURNING id::text', v_ids[3]));
  IF v_txt <> v_dest || '/' || v_dest OR pg_temp.avisos(v_ids[1]) <> v_dest || '/' || v_dest THEN
    v_fallas := v_fallas || format('G4 · dos con precio y el último desactivado o borrado: quedaron leídos %s y %s avisos; se esperaban todos (%s)', v_txt, pg_temp.avisos(v_ids[1]), v_dest);
  END IF;

  -- -------------------------------------------------------------------- T1 --
  v_ids := pg_temp.alta(v_ad, v_tag || ' T1', 400, 100);
  ANALYZE productos; ANALYZE notificaciones;
  v_antes := pg_temp.bloques('notificaciones');
  v_n := pg_temp.precio(v_ad, v_ids, 110);
  IF v_n <> 400 OR pg_temp.bloques('notificaciones') <> v_antes THEN
    v_fallas := v_fallas || format('T1 · (regresión) subir de 100 a 110 (%s productos, una sentencia) leyó %s bloques de avisos; se esperaba 0', v_n, pg_temp.bloques('notificaciones') - v_antes);
  END IF;
  v_antes := pg_temp.bloques('notificaciones');
  v_n := pg_temp.masivo(v_ad, v_ids, 121);
  IF v_n <> 400 OR pg_temp.bloques('notificaciones') <> v_antes THEN
    v_fallas := v_fallas || format('T1 · (regresión) subir de 110 a 121 (%s productos, actualización masiva) leyó %s bloques de avisos; se esperaba 0', v_n, pg_temp.bloques('notificaciones') - v_antes);
  END IF;
  v_antes := pg_temp.bloques('notificaciones');
  UPDATE productos SET stock = stock + 5 WHERE id = ANY(v_ids);
  IF pg_temp.bloques('notificaciones') <> v_antes THEN
    v_fallas := v_fallas || format('T1 · (regresión) mover el stock de 400 leyó %s bloques de avisos; se esperaba 0', pg_temp.bloques('notificaciones') - v_antes);
  END IF;

  -- -------------------------------------------------------------------- T2 --
  -- En una sentencia: 100 y 400.
  v_ids := pg_temp.alta(v_ad, v_tag || ' T2a', 100, 0);
  ANALYZE productos; ANALYZE notificaciones;
  v_antes := pg_temp.bloques('productos', 'notificaciones');
  PERFORM pg_temp.precio(v_ad, v_ids, 100);
  v_t100 := (pg_temp.bloques('productos', 'notificaciones') - v_antes) / 100.0;
  v_txt := pg_temp.avisos(v_ids[1]);
  v_ids := pg_temp.alta(v_ad, v_tag || ' T2b', 400, 0);
  ANALYZE productos; ANALYZE notificaciones;
  v_antes := pg_temp.bloques('productos', 'notificaciones');
  PERFORM pg_temp.precio(v_ad, v_ids, 100);
  v_t400 := (pg_temp.bloques('productos', 'notificaciones') - v_antes) / 400.0;
  IF v_txt <> v_dest || '/' || v_dest OR pg_temp.avisos(v_ids[1]) <> v_dest || '/' || v_dest THEN
    v_fallas := v_fallas || format('T2 · cargar precio a 100 y a 400 de una vez dejó leídos %s y %s avisos; se esperaban todos (%s)', v_txt, pg_temp.avisos(v_ids[1]), v_dest);
  END IF;
  IF v_t400 > v_t100 * 1.5 THEN
    v_fallas := v_fallas || format('T2 · en una sentencia, por producto: %s bloques con 100 y %s con 400; no tiene que crecer', round(v_t100, 1), round(v_t400, 1));
  END IF;
  -- Con la actualización masiva: 400 de a 100.
  v_ids := pg_temp.alta(v_ad, v_tag || ' T2c', 400, 0);
  ANALYZE productos; ANALYZE notificaciones;
  FOR i IN 0..3 LOOP
    v_antes := pg_temp.bloques('productos', 'notificaciones');
    PERFORM pg_temp.masivo(v_ad, v_ids[i * 100 + 1 : i * 100 + 100], 100);
    v_tr := v_tr || (pg_temp.bloques('productos', 'notificaciones') - v_antes) / 100.0;
  END LOOP;
  IF pg_temp.avisos(v_ids[1]) <> v_dest || '/' || v_dest THEN
    v_fallas := v_fallas || format('T2 · cargar precio a 400 con la actualización masiva dejó leídos %s avisos; se esperaban todos (%s)', pg_temp.avisos(v_ids[1]), v_dest);
  END IF;
  IF v_tr[4] > v_tr[1] * 1.5 THEN
    v_fallas := v_fallas || format('T2 · con la actualización masiva, por producto: %s bloques en los primeros 100 y %s en los últimos; no tiene que crecer', round(v_tr[1], 1), round(v_tr[4], 1));
  END IF;
  RAISE NOTICE 'bloques por producto: una sentencia % (100) y % (400); masiva %', round(v_t100, 1), round(v_t400, 1), v_tr;

  -- -------------------------------------------------------------------- T4 --
  -- El ANALYZE tira el plan guardado: en la primera vuelta la carga grande es lo primero que ve el
  -- trigger (la referencia); en la segunda, viene después de un cambio de un producto.
  SET LOCAL track_functions = 'pl';
  FOR i IN 1..2 LOOP
    v_ids := pg_temp.alta(v_ad, v_tag || ' T4 ' || i, 2001, 0);
    ANALYZE productos; ANALYZE notificaciones;
    IF i = 2 THEN
      UPDATE productos SET stock = stock + 1 WHERE id = v_ids[2001];
    END IF;
    v_t0 := pg_temp.ms_del_trigger();
    PERFORM pg_temp.precio(v_ad, v_ids[1:2000], 100);
    v_t := pg_temp.ms_del_trigger() - v_t0;
    IF i = 1 THEN v_ref := v_t; END IF;
  END LOOP;
  IF v_ref <= 0 OR v_t > v_ref * 5 THEN
    v_fallas := v_fallas || format('T4 · con 2.000 precios de una vez el trigger tardó %s ms después de un cambio de un producto y %s ms sin él; tiene que ser parecido', v_t, v_ref);
  END IF;
  RAISE NOTICE 'el trigger con 2.000 precios en una sentencia: % ms como primera, % ms después de una de 1', v_ref, v_t;

  -- -------------------------------------------------------------------- T3 --
  SELECT string_agg(t.tgname, ', ') INTO v_txt
    FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
   WHERE t.tgrelid = 'public.productos'::regclass AND NOT t.tgisinternal AND (t.tgtype & 1) = 1
     AND public._sql_sin_comentarios_ni_literales(p.prosrc) ~* '\mleida\M';
  IF v_txt IS NOT NULL THEN
    v_fallas := v_fallas || format('T3 · (regresión) marca avisos como leídos por fila: %s', v_txt);
  END IF;

  -- -------------------------------------------------------------------- S1 --
  SELECT string_agg(DISTINCT p.oid::regprocedure::text, ', ') INTO v_txt
    FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
   WHERE t.tgrelid IN ('public.productos'::regclass, 'public.notificaciones'::regclass) AND NOT t.tgisinternal
     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v_txt IS NOT NULL THEN
    v_fallas := v_fallas || format('S1 · (regresión) funciones de trigger que puede ejecutar anon o authenticated: %s', v_txt);
  END IF;

  IF array_length(v_fallas, 1) IS NULL THEN
    RAISE EXCEPTION 'ENSAYO OK · el aviso «sin precio» se apaga al ponerle precio';
  END IF;
  RAISE EXCEPTION E'ENSAYO FALLÓ (%):\n - %', array_length(v_fallas, 1), array_to_string(v_fallas, E'\n - ');
 END;
END $ensayo$;
