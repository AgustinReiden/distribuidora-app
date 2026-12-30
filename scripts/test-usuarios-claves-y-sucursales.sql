-- Ensayo de la clave provisoria, el alta desde la app y el cambio de sucursales (sin la migración falla).
--
-- Un único DO que arma dos sucursales propias y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ):
-- no deja rastro. Lo que hace GoTrue se imita: cambiar encrypted_password es cambiar la clave, e insertar en
-- auth.users sin app_metadata es como nace un usuario del alta.
--
--   U1 · quién le puede poner una provisoria a quién: un admin de TODAS las sucursales de la persona, activo, y
--        nunca a otro admin, a sí mismo ni a un desactivado. Desde afuera, nadie llama a las del server.
--   U2 · con una provisoria sin cambiar no se ve ni se hace nada: los helpers dan false y NULL, y toda tabla que
--        lee authenticated da lo mismo que a un desactivado (menos lo propio).
--   U3 · la marca no la mueve nadie por REST (ni la persona, ni un admin), y se va cuando la persona elige la suya.
--   U4 · el registro dice quién la puso, y no guarda nada de la clave; el cambio propio también queda.
--   U5 · una provisoria que no se llegó a poner no traba a nadie, y una vencida no marca el cambio propio.
--   U6 · el alta nace en la sucursal del admin, con su rol y una provisoria; no nace un admin, ni en una sucursal
--        ajena o cerrada; lo que escribe quien se registra solo no le da nada.
--   U7 · las sucursales cambian en un paso: suelta zona, clientes y permiso extra; simular no cambia nada; no lo
--        hace un admin de una sola, ni sobre sí mismo, ni deja a nadie sin ninguna; ni suma una cerrada, ni saca
--        de su sucursal a un chofer con entregas sin terminar.
--   U8 · con la sesión cerrada, el pase que quedó vivo no sirve (sólo donde la base tiene auth.sessions).
--   U9 · toda función que lee si quien llama está activo mira también la provisoria y la sesión, y toda DEFINER que
--        llama la app pasa por una que lo mira.
--   U10 · a otro admin tampoco bajándolo de rol un rato.

DO $ensayo$
DECLARE
  v_tag text := 'USU ' || left(gen_random_uuid()::text, 8);
  a1 uuid := gen_random_uuid();  -- admin de S
  a2 uuid := gen_random_uuid();  -- admin de T
  a0 uuid := gen_random_uuid();  -- admin de S y T
  en uuid := gen_random_uuid();
  p1 uuid := gen_random_uuid();  -- preventista de S
  p2 uuid := gen_random_uuid();  -- preventista de S y T
  ba uuid := gen_random_uuid();  -- preventista de S dado de baja
  nu uuid := gen_random_uuid();  -- el que nace por el alta
  so uuid := gen_random_uuid();  -- el que se registra solo
  ses uuid := gen_random_uuid();
  s bigint; t bigint; c bigint; cli bigint; zon bigint;
  v_txt text; v_mal text; v_n bigint; r record;
  f text[] := '{}';
BEGIN
  IF to_regprocedure('public.clave_provisoria_preparar(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · no existe clave_provisoria_preparar: falta la migración';
  END IF;

  INSERT INTO sucursales (nombre, activa) VALUES (v_tag || ' S', true) RETURNING id INTO s;
  INSERT INTO sucursales (nombre, activa) VALUES (v_tag || ' T', true) RETURNING id INTO t;
  INSERT INTO sucursales (nombre, activa) VALUES (v_tag || ' cerrada', false) RETURNING id INTO c;
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT x.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'usu-' || x.id || '@ensayo.invalid', 'hash-0',
         jsonb_build_object('rol', x.rol, 'sucursal_id', x.suc), jsonb_build_object('nombre', v_tag || ' ' || x.nom), now(), now()
    FROM (VALUES (a1, 'admin', s, 'Ana'), (a2, 'admin', t, 'Beto'), (a0, 'admin', s, 'Rita'), (en, 'encargado', s, 'Ema'),
                 (p1, 'preventista', s, 'Pepe'), (p2, 'preventista', s, 'Paco'), (ba, 'preventista', s, 'Dino')) AS x(id, rol, suc, nom);
  INSERT INTO usuario_sucursales (usuario_id, sucursal_id, es_default) VALUES (a0, t, false), (p2, t, false);
  -- La base de CI no tiene auth.users.banned_until, que escribe el trigger del ban (ver test-historial-y-rastro).
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'auth.users'::regclass AND attname = 'banned_until') THEN
    ALTER TABLE public.perfiles DISABLE TRIGGER trg_perfiles_sync_acceso_auth;
    UPDATE perfiles SET activo = false WHERE id = ba;
    ALTER TABLE public.perfiles ENABLE TRIGGER trg_perfiles_sync_acceso_auth;
  ELSE
    UPDATE perfiles SET activo = false WHERE id = ba;
  END IF;
  INSERT INTO clientes (nombre_fantasia, razon_social, direccion, sucursal_id) VALUES (v_tag || ' Kiosco', 'K', 'x', s) RETURNING id INTO cli;
  INSERT INTO zonas (nombre, sucursal_id) VALUES (v_tag || ' Norte', s) RETURNING id INTO zon;

  -- Una consulta de un valor con la sesión de alguien; el error, como texto. p_ses: el session_id del pase.
  CREATE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint, p_sql text, p_ses uuid DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('sub', p_uid, 'role', 'authenticated', 'session_id', p_ses))::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
    BEGIN
      SET LOCAL ROLE authenticated;
      EXECUTE p_sql INTO v;
      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      v := 'ERROR ' || SQLSTATE || ': ' || SQLERRM;
    END;
    PERFORM set_config('request.jwt.claims', '', true), set_config('request.headers', '', true);
    RETURN COALESCE(v, 'nada');
  END $f$;
  -- Lo mismo como el server.
  CREATE FUNCTION pg_temp.server(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    BEGIN
      SET LOCAL ROLE service_role;
      EXECUTE p_sql INTO v;
      RESET ROLE;
    EXCEPTION WHEN OTHERS THEN
      v := 'ERROR ' || SQLSTATE || ': ' || SQLERRM;
    END;
    PERFORM set_config('request.jwt.claims', '', true), set_config('request.jwt.claim.sub', '', true), set_config('request.headers', '', true);
    RETURN COALESCE(v, 'ok');
  END $f$;
  CREATE FUNCTION pg_temp.sucs(p_uid uuid) RETURNS text LANGUAGE sql AS $f$
    SELECT string_agg(us.sucursal_id || CASE WHEN us.es_default THEN '*' ELSE '' END, ',' ORDER BY us.sucursal_id) FROM public.usuario_sucursales us WHERE us.usuario_id = p_uid
  $f$;

  -- -------------------------------------------------------------------- U1 --
  FOR r IN SELECT * FROM (VALUES (en, p1, 'un encargado'), (p1, en, 'un preventista'), (a1, p2, 'un admin de S a alguien de S y T'), (a2, p1, 'un admin de otra sucursal'),
      (a0, a1, 'a otro admin'), (a1, a1, 'a sí mismo'), (a1, ba, 'a un desactivado'), (NULL, p1, 'nadie'), (a1, gen_random_uuid(), 'a uno que no existe')) x(quien, aquien, txt) LOOP
    v_txt := pg_temp.server(format('SELECT clave_provisoria_preparar(%L, %L)::text', r.quien, r.aquien));
    IF v_txt !~ '^ERROR (42501|22023)' THEN f := f || format('U1 · %s: %s', r.txt, v_txt); END IF;
  END LOOP;
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_mal FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('clave_provisoria_preparar', 'clave_provisoria_confirmar', 'clave_provisoria_deshacer', 'alta_usuario_preparar', 'alta_usuario_confirmar',
                       'alta_usuario_deshacer', '_actuar_como', '_volver_a_ser', '_clave_anotar', '_sesion_abierta', 'auth_users_clave_cambiada')
     AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE'));
  IF v_mal IS NOT NULL THEN f := f || ('U1 · se llaman desde afuera: ' || v_mal); END IF;
  IF has_table_privilege('authenticated', 'claves_en_curso', 'SELECT') OR has_table_privilege('authenticated', 'altas_en_curso', 'SELECT') THEN f := f || 'U1 · lo pedido se lee desde afuera'::text; END IF;

  -- -------------------------------------------------------------------- U2 --
  INSERT INTO notificaciones (usuario_id, tipo, titulo, sucursal_id) VALUES (p1, 'info', v_tag, s);
  IF pg_temp.como(p1, s, 'SELECT count(*)::text FROM notificaciones') = '0' THEN f := f || 'U2 · el control: Pepe no ve su aviso'::text; END IF;
  IF pg_temp.como(p1, s, 'SELECT count(*)::text FROM clientes') = '0' THEN f := f || 'U2 · el control: Pepe no ve clientes ni con la suya'::text; END IF;
  v_txt := pg_temp.server(format('SELECT clave_provisoria_preparar(%L, %L)::text', a1, p1));
  UPDATE auth.users SET encrypted_password = 'hash-1' WHERE id = p1;
  v_txt := v_txt || pg_temp.server(format('SELECT clave_provisoria_confirmar(%L, %L)::text', a1, p1));
  IF v_txt <> 'okok' AND v_txt <> '' THEN f := f || ('U2 · no se pudo poner la provisoria: ' || v_txt); END IF;
  v_txt := pg_temp.como(p1, s, 'SELECT concat_ws(''|'', es_admin(), es_encargado_o_admin(), es_preventista(), es_transportista(), COALESCE(current_sucursal_id()::text, ''-''), (SELECT clave_provisoria FROM perfiles WHERE id = auth.uid()))');
  IF v_txt <> 'f|f|f|f|-|t' THEN f := f || ('U2 · con una provisoria los helpers dan ' || v_txt); END IF;
  v_mal := '';
  FOR r IN SELECT k.relname FROM pg_class k WHERE k.relnamespace = 'public'::regnamespace AND k.relkind IN ('r', 'v') AND has_table_privilege('authenticated', k.oid, 'SELECT')
              AND k.relname NOT IN ('perfiles', 'usuario_sucursales', 'perfil_roles') LOOP
    v_txt := pg_temp.como(p1, s, format('SELECT count(*)::text FROM (SELECT 1 FROM public.%I LIMIT 3) x', r.relname));
    IF v_txt <> '0' AND v_txt NOT LIKE 'ERROR%' AND v_txt <> pg_temp.como(ba, s, format('SELECT count(*)::text FROM (SELECT 1 FROM public.%I LIMIT 3) x', r.relname)) THEN v_mal := v_mal || r.relname || ' '; END IF;
  END LOOP;
  IF v_mal <> '' THEN f := f || ('U2 · con una provisoria lee: ' || v_mal); END IF;

  -- -------------------------------------------------------------------- U3 --
  v_txt := pg_temp.como(p1, s, 'WITH x AS (UPDATE perfiles SET clave_provisoria = false WHERE id = auth.uid() RETURNING 1) SELECT count(*)::text FROM x')
        || ' / ' || pg_temp.como(a1, s, format('WITH x AS (UPDATE perfiles SET clave_provisoria = false WHERE id = %L RETURNING 1) SELECT count(*)::text FROM x', p1))
        || ' / ' || pg_temp.como(a1, s, format('SELECT guardar_usuario(jsonb_build_object(''id'', %L, ''campos'', jsonb_build_object(''clave_provisoria'', false)))::text', p1));
  IF v_txt NOT LIKE 'ERROR 42501%/ ERROR 42501%/ ERROR 22023%' OR NOT (SELECT clave_provisoria FROM perfiles WHERE id = p1) THEN f := f || ('U3 · la marca se apaga desde afuera: ' || v_txt); END IF;
  UPDATE auth.users SET encrypted_password = 'hash-1' WHERE id = p1;  -- la misma: no es un cambio
  IF NOT (SELECT clave_provisoria FROM perfiles WHERE id = p1) THEN f := f || 'U3 · volver a escribir la misma clave sacó la marca'::text; END IF;

  -- -------------------------------------------------------------------- U4 --
  UPDATE auth.users SET encrypted_password = 'hash-2' WHERE id = p1;
  v_txt := pg_temp.como(p1, s, 'SELECT concat_ws(''|'', es_preventista(), current_sucursal_id(), (SELECT count(*) > 0 FROM clientes))');
  IF v_txt <> 't|' || s || '|t' THEN f := f || ('U3 · eligió la suya y sigue sin poder: ' || v_txt); END IF;
  SELECT string_agg(concat_ws(' ', CASE a.usuario_id WHEN a1 THEN 'Ana' WHEN p1 THEN 'Pepe' ELSE 'otro' END, a.new_data->>'clave_provisoria', a.sucursal_id = s), ' ; ' ORDER BY a.new_data->>'clave_provisoria' DESC),
         string_agg(a.old_data::text || a.new_data::text, ' ') INTO v_txt, v_mal
    FROM audit_logs a WHERE a.tabla = 'perfiles' AND a.registro_id = p1::text AND a.new_data ? 'clave_provisoria' AND a.accion = 'UPDATE';
  IF v_txt IS DISTINCT FROM 'Ana true t ; Pepe false t' OR v_mal LIKE '%hash%' THEN f := f || ('U4 · el registro dice: ' || COALESCE(v_txt, 'nada') || ' ' || COALESCE(v_mal, '')); END IF;
  UPDATE auth.users SET encrypted_password = 'hash-1' WHERE id = en;
  SELECT count(*) INTO v_n FROM audit_logs a WHERE a.tabla = 'perfiles' AND a.registro_id = en::text AND a.new_data ? 'clave' AND a.usuario_id = en;
  IF v_n <> 1 OR (SELECT clave_provisoria FROM perfiles WHERE id = en) THEN f := f || format('U4 · el cambio propio de Ema dejó %s filas', v_n); END IF;

  -- -------------------------------------------------------------------- U5 --
  PERFORM pg_temp.server(format('SELECT clave_provisoria_preparar(%L, %L)::text', a1, p1)), pg_temp.server(format('SELECT clave_provisoria_deshacer(%L, %L)::text', a1, p1));
  UPDATE auth.users SET encrypted_password = 'hash-3' WHERE id = p1;
  IF (SELECT clave_provisoria FROM perfiles WHERE id = p1) THEN f := f || 'U5 · una que se deshizo marcó el cambio propio'::text; END IF;
  PERFORM pg_temp.server(format('SELECT clave_provisoria_preparar(%L, %L)::text', a1, p1));
  UPDATE claves_en_curso SET vence = now() - interval '1 second' WHERE usuario_id = p1;
  UPDATE auth.users SET encrypted_password = 'hash-4' WHERE id = p1;
  IF (SELECT clave_provisoria FROM perfiles WHERE id = p1) THEN f := f || 'U5 · una vencida marcó el cambio propio'::text; END IF;

  -- ------------------------------------------------------------------- U10 --
  v_txt := pg_temp.como(a1, s, format('SELECT guardar_usuario(jsonb_build_object(''id'', %L, ''campos'', jsonb_build_object(''rol'', ''admin'')))->>''success''', p1))
        || pg_temp.como(a1, s, format('SELECT guardar_usuario(jsonb_build_object(''id'', %L, ''campos'', jsonb_build_object(''rol'', ''preventista'')))->>''success''', p1))
        || ' ' || pg_temp.server(format('SELECT clave_provisoria_preparar(%L, %L)::text', a1, p1));
  IF v_txt !~ '^truetrue ERROR 42501.*administrador en los' THEN f := f || ('U10 · bajado de rol un rato: ' || v_txt); END IF;

  -- -------------------------------------------------------------------- U6 --
  FOR r IN SELECT * FROM (VALUES (a1, 'admin', s, 'un admin'), (a1, 'preventista', t, 'en una ajena'), (en, 'preventista', s, 'un encargado'), (p1, 'deposito', s, 'un preventista'),
      (a1, 'jefe', s, 'un rol inventado'), (a1, 'preventista', c, 'en una cerrada'), (a1, 'preventista', NULL, 'sin sucursal')) x(quien, rol, suc, txt) LOOP
    v_txt := pg_temp.server(format('SELECT alta_usuario_preparar(%L, %L, ''Nadia'', %L, %L)::text', r.quien, 'nadia-' || nu || '@ensayo.invalid', r.rol, r.suc));
    IF v_txt !~ '^ERROR (42501|22023)' THEN f := f || format('U6 · %s: %s', r.txt, v_txt); END IF;
  END LOOP;
  v_txt := pg_temp.server(format('SELECT alta_usuario_preparar(%L, %L, ''Nadia'', ''deposito'', %s)::text', a2, 'Nadia-' || nu || '@Ensayo.invalid', t));
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES (nu, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'nadia-' || nu || '@ensayo.invalid', 'hash-0', '{"provider": "email"}', '{}', now(), now()),
         (so, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'solo-' || so || '@ensayo.invalid', 'hash-0', '{"provider": "email"}', jsonb_build_object('rol', 'admin', 'sucursal_id', t), now(), now());
  v_txt := concat_ws('|', v_txt, (SELECT concat_ws('|', p.nombre, p.rol, p.activo, p.clave_provisoria) FROM perfiles p WHERE p.id = nu), pg_temp.sucs(nu), pg_temp.server(format('SELECT alta_usuario_confirmar(%L, %L, %L)::text', a2, 'nadia-' || nu || '@ensayo.invalid', nu)));
  IF replace(v_txt, 'ok|', '|') NOT IN ('|Nadia|deposito|t|t|' || t || '*|true', '||Nadia|deposito|t|t|' || t || '*|true') THEN f := f || ('U6 · nació: ' || v_txt); END IF;
  IF (SELECT concat_ws('|', p.rol, p.clave_provisoria) FROM perfiles p WHERE p.id = so) <> 'preventista|f' THEN f := f || 'U6 · quien se registró solo eligió su rol'::text; END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_logs a WHERE a.tabla = 'perfiles' AND a.accion = 'INSERT' AND a.registro_id = nu::text AND a.usuario_id = a2) THEN f := f || 'U6 · no quedó quién la dio de alta'::text; END IF;

  -- -------------------------------------------------------------------- U7 --
  v_txt := pg_temp.como(a1, s, format('SELECT asignar_preventista_zona(%s, %L)::text', zon, p1)) || pg_temp.como(a1, s, format('SELECT guardar_roles_extra(%L, ''{transportista}'')::text', p1));
  IF v_txt LIKE '%ERROR%' THEN f := f || ('U7 · la preparación falló: ' || v_txt); END IF;
  -- Rita está en la cerrada: lo que la frena es que esté cerrada, y no que no sea suya.
  INSERT INTO usuario_sucursales (usuario_id, sucursal_id, es_default) VALUES (a0, c, false);
  v_txt := pg_temp.como(a0, s, format('SELECT cambiar_sucursales_usuario(%L, ARRAY[%s, %s]::bigint[])::text', p1, s, c));
  IF v_txt NOT LIKE '%está cerrada%' THEN f := f || ('U7 · sumarle una cerrada: ' || v_txt); END IF;
  INSERT INTO pedidos (cliente_id, usuario_id, transportista_id, estado, total, sucursal_id) VALUES (cli, a1, p1, 'asignado', 0, s) RETURNING id INTO v_n;
  v_txt := pg_temp.como(a0, s, format('SELECT cambiar_sucursales_usuario(%L, ARRAY[%s]::bigint[])::text', p1, t));
  IF v_txt NOT LIKE '%entregas sin terminar%' THEN f := f || ('U7 · con una entrega sin terminar: ' || v_txt); END IF;
  UPDATE pedidos SET transportista_id = NULL WHERE id = v_n;
  FOR r IN SELECT * FROM (VALUES (a1, s, p1, ARRAY[t], 'un admin de S lo manda a T'), (a2, t, p1, ARRAY[t], 'un admin de T se lo trae'), (en, s, p1, ARRAY[t], 'un encargado'), (a0, s, a0, ARRAY[s], 'a sí mismo'),
      (a0, s, p1, '{}'::bigint[], 'sin ninguna'), (a0, s, p1, ARRAY[c], 'a una cerrada')) x(quien, suc, aquien, lista, txt) LOOP
    v_txt := pg_temp.como(r.quien, r.suc, format('SELECT cambiar_sucursales_usuario(%L, %L)::text', r.aquien, r.lista));
    IF v_txt !~ '^ERROR (42501|22023)' THEN f := f || format('U7 · %s: %s', r.txt, v_txt); END IF;
  END LOOP;
  v_txt := pg_temp.como(a0, s, format('SELECT cambiar_sucursales_usuario(%L, ARRAY[%s]::bigint[], NULL, true)::text', p1, t));
  IF v_txt::jsonb IS DISTINCT FROM jsonb_build_object('zonas', jsonb_build_array(v_tag || ' Norte'), 'clientes', 0, 'metas', 0) OR pg_temp.sucs(p1) <> s || '*' OR NOT EXISTS (SELECT 1 FROM preventista_zonas WHERE perfil_id = p1) THEN
    f := f || ('U7 · simular dice «' || v_txt || '» y deja ' || pg_temp.sucs(p1));
  END IF;
  v_txt := pg_temp.como(a0, s, format('SELECT guardar_usuario(jsonb_build_object(''id'', %L, ''campos'', jsonb_build_object(''zona'', ''x''), ''sucursales'', jsonb_build_object(''ids'', jsonb_build_array(%s))))->>''success''', p1, t));
  SELECT concat_ws('|', v_txt, pg_temp.sucs(p1), (SELECT count(*) FROM preventista_zonas WHERE perfil_id = p1), (SELECT count(*) FROM perfil_roles WHERE usuario_id = p1), (SELECT zona FROM perfiles WHERE id = p1)) INTO v_txt;
  IF v_txt <> 'true|' || t || '*|0|0|x' THEN f := f || ('U7 · de S a T en un paso quedó: ' || v_txt); END IF;

  -- -------------------------------------------------------------------- U8 --
  IF to_regclass('auth.sessions') IS NULL THEN
    RAISE NOTICE 'U8 no se prueba: esta base no tiene auth.sessions';
  ELSE
    EXECUTE 'INSERT INTO auth.sessions (id, user_id, created_at, updated_at) VALUES ($1, $2, now(), now())' USING ses, en;
    v_txt := pg_temp.como(en, s, 'SELECT concat_ws(''|'', es_encargado_o_admin(), current_sucursal_id(), mi_sesion_abierta())', ses);
    EXECUTE 'DELETE FROM auth.sessions WHERE id = $1' USING ses;
    v_txt := v_txt || ' / ' || pg_temp.como(en, s, 'SELECT concat_ws(''|'', es_encargado_o_admin(), COALESCE(current_sucursal_id()::text, ''-''), (SELECT count(*) FROM clientes), mi_sesion_abierta())', ses);
    IF v_txt <> 't|' || s || '|t / f|-|0|f' THEN f := f || ('U8 · con la sesión abierta y después cerrada: ' || v_txt); END IF;
  END IF;

  -- -------------------------------------------------------------------- U9 --
  -- Las que piden current_sucursal_id() ya se frenan ahí: da NULL.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_mal FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
   WHERE p.pronamespace = 'public'::regnamespace AND l.lanname IN ('sql', 'plpgsql') AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
     AND _sql_sin_comentarios(p.prosrc) ~ 'id\s*=\s*auth\.uid\(\)[^;]{0,80}activo'
     AND _sql_sin_comentarios(p.prosrc) !~ 'clave_provisoria AND public\._sesion_abierta\(\)|current_sucursal_id\(\)';
  IF v_mal IS NOT NULL THEN f := f || ('U9 · miran activo y no la provisoria ni la sesión: ' || v_mal); END IF;
  -- Y toda DEFINER que llama la app pasa, directa o por otra, por una que lo mira. Las dos de los avisos sólo
  -- marcan como leídos los propios, y mi_sesion_abierta, que es la que le dice a la app que la sesión se cerró.
  WITH RECURSIVE fn AS (
    SELECT p.oid, p.proname, _sql_sin_comentarios(p.prosrc) AS src, p.prosecdef FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
     WHERE p.pronamespace = 'public'::regnamespace AND l.lanname IN ('sql', 'plpgsql')
  ), mira AS (
    SELECT fn.proname FROM fn WHERE fn.src ~ 'clave_provisoria AND public\._sesion_abierta\(\)'
    UNION
    SELECT fn.proname FROM fn JOIN mira ON fn.src ~ ('\m' || mira.proname || '\s*\(')
  )
  SELECT string_agg(fn.oid::regprocedure::text, ', ') INTO v_mal FROM fn
   WHERE fn.prosecdef AND has_function_privilege('authenticated', fn.oid, 'EXECUTE') AND fn.proname NOT IN (SELECT mira.proname FROM mira)
     AND fn.proname NOT IN ('marcar_notificacion_leida', 'marcar_todas_notificaciones_leidas', 'mi_sesion_abierta');
  IF v_mal IS NOT NULL THEN f := f || ('U9 · se llaman desde la app sin mirar si se puede operar: ' || v_mal); END IF;

  IF cardinality(f) > 0 THEN
    RAISE EXCEPTION E'ENSAYO FALLÓ · %', array_to_string(f, E'\n');
  END IF;
  RAISE EXCEPTION 'ENSAYO OK · claves, alta y sucursales (U1 a U10)';
END
$ensayo$;
