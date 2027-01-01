-- Ensayo: el día de entrega de una venta propia ya entregada lo corrige la oficina (#1891, decisión del dueño del
-- 01/01/2027).
--
-- Desde #1891 el día de entrega decide en qué mes cuenta la venta. Pato es preventista y además reparte: con su
-- permiso de chofer podía correr el de sus propias ventas. Lo que entrega de otros lo sigue corrigiendo, y marcar
-- una entrega suya no cambia.
--
-- Corre en una transacción que se deshace, con una sucursal, personas y pedidos inventados. Termina en «ENSAYO OK»
-- o en «ENSAYO FALLÓ». Sin la migración fallan las 'cambia'.
BEGIN;
CREATE TEMP TABLE r (n serial, id text, tipo text, que text, obtuvo text, espera text) ON COMMIT DROP;
CREATE TEMP TABLE k (clave text PRIMARY KEY, v text) ON COMMIT DROP;
-- tipo 'cambia' = falla sin la migración; 'queda' = andaba antes y no se puede romper.
CREATE FUNCTION pg_temp.v(p_id text, p_tipo text, p_que text, p_obtuvo text, p_espera text) RETURNS void LANGUAGE sql AS
$f$ INSERT INTO r(id, tipo, que, obtuvo, espera) VALUES (p_id, p_tipo, p_que, COALESCE(p_obtuvo, 'nada'), p_espera) $f$;
CREATE FUNCTION pg_temp.g(p text) RETURNS text LANGUAGE sql AS $f$ SELECT v FROM k WHERE clave = p $f$;
CREATE FUNCTION pg_temp.b(p text) RETURNS bigint LANGUAGE sql AS $f$ SELECT v::bigint FROM k WHERE clave = p $f$;
-- Corre algo como una persona parada en una sucursal; el error vuelve como texto.
CREATE FUNCTION pg_temp.como(p_quien text, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', pg_temp.g(p_quien), 'role', 'authenticated')::text, true),
          set_config('request.headers', json_build_object('x-sucursal-id', pg_temp.g('suc'))::text, true);
  BEGIN
    SET LOCAL ROLE authenticated;
    EXECUTE p_sql INTO v;
  EXCEPTION WHEN OTHERS THEN v := 'ERROR ' || SQLSTATE || ': ' || split_part(SQLERRM, E'\n', 1);
  END;
  RESET ROLE;
  PERFORM set_config('request.jwt.claims', '', true), set_config('request.headers', '', true);
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.persona(p_nombre text, p_rol text) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE u uuid := gen_random_uuid(); s bigint := pg_temp.b('suc');
BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES (u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'en-' || u || '@ensayo.invalid',
          jsonb_build_object('rol', p_rol, 'sucursal_id', s), jsonb_build_object('nombre', p_nombre), now(), now());
  INSERT INTO usuario_sucursales (usuario_id, sucursal_id, es_default) VALUES (u, s, true) ON CONFLICT DO NOTHING;
  INSERT INTO k VALUES (p_nombre, u::text);
  RETURN u;
END $f$;
CREATE FUNCTION pg_temp.h(p int) RETURNS date LANGUAGE sql AS $f$ SELECT public._tablero_hoy() - p $f$;
-- Un pedido de p_ven que lleva Pato. p_dias: hace cuántos días se entregó (NULL: todavía no).
CREATE FUNCTION pg_temp.ped(p_clave text, p_ven text, p_dias int) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE i bigint;
BEGIN
  INSERT INTO pedidos (cliente_id, sucursal_id, usuario_id, transportista_id, total, estado, fecha, fecha_entrega, canal, tipo_factura)
  VALUES (pg_temp.b('sol'), pg_temp.b('suc'), pg_temp.g(p_ven)::uuid, pg_temp.g('Pato')::uuid, 1000,
          CASE WHEN p_dias IS NULL THEN 'asignado' ELSE 'entregado' END, pg_temp.h(5),
          (pg_temp.h(p_dias) + TIME '12:00') AT TIME ZONE 'America/Argentina/Buenos_Aires', 'app', 'ZZ') RETURNING id INTO i;
  INSERT INTO k VALUES (p_clave, i);
END $f$;
-- p_quien entrega el pedido (o le corrige el día), como lo manda la app. Da «hace N» según cómo quedó, o el rechazo.
CREATE FUNCTION pg_temp.entrega(p_quien text, p_clave text, p_dias int, p_hora time DEFAULT '12:00') RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  v := pg_temp.como(p_quien, format('WITH x AS (UPDATE pedidos SET estado = ''entregado'', fecha_entrega = %L WHERE id = %s RETURNING 1) SELECT count(*)::text FROM x',
         (pg_temp.h(p_dias) + p_hora) AT TIME ZONE 'America/Argentina/Buenos_Aires', pg_temp.b(p_clave)));
  RETURN CASE WHEN v = '1' THEN '' ELSE replace(v, '#' || pg_temp.b(p_clave), '#N') || ' · ' END || pg_temp.quedo(p_clave);
END $f$;
CREATE FUNCTION pg_temp.quedo(p_clave text) RETURNS text LANGUAGE sql AS $f$
  SELECT 'hace ' || COALESCE((public._tablero_hoy() - (fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date)::text, '-') FROM pedidos WHERE id = pg_temp.b(p_clave) $f$;

DO $d$
DECLARE s bigint; i bigint;
BEGIN
  INSERT INTO sucursales (nombre) VALUES ('Ensayo propia ' || gen_random_uuid()) RETURNING id INTO s;
  INSERT INTO k VALUES ('suc', s);
  INSERT INTO politicas_comerciales (sucursal_id) VALUES (s) ON CONFLICT DO NOTHING;
  PERFORM pg_temp.persona('Ana', 'admin'), pg_temp.persona('Eva', 'encargado'), pg_temp.persona('Vera', 'preventista'), pg_temp.persona('Pato', 'preventista');
  INSERT INTO perfil_roles (usuario_id, rol, sucursal_id) VALUES (pg_temp.g('Pato')::uuid, 'transportista', s);
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES ('Kiosco Sol', 'Kiosco Sol', 'Calle 1', s) RETURNING id INTO i;
  INSERT INTO k VALUES ('sol', i);
END $d$;
SELECT pg_temp.ped('propio', 'Pato', 1), pg_temp.ped('ajeno', 'Vera', 1), pg_temp.ped('porentregar', 'Pato', NULL), pg_temp.ped('deana', 'Ana', 1);

CREATE FUNCTION pg_temp.motivo() RETURNS text LANGUAGE sql AS $f$ SELECT 'ERROR 42501: El pedido #N es una venta tuya y ya está entregado: el día de entrega lo corrige un encargado o administrador.' $f$;
SELECT pg_temp.v('P1','cambia','Pato no corre el día de entrega de su propia venta', pg_temp.entrega('Pato','propio',3), pg_temp.motivo() || ' · hace 1');
SELECT pg_temp.v('P2','cambia','Tampoco volviendo a marcarla entregada hoy', pg_temp.entrega('Pato','propio',0), pg_temp.motivo() || ' · hace 1');
SELECT pg_temp.v('P3','cambia','Tampoco desde la edición del pedido',
  replace(pg_temp.como('Pato', format('SELECT public.actualizar_fechas_y_notas_pedido(p_pedido_id => %s, p_notas => ''llegó tarde'', p_fecha_entrega => %L)::text', pg_temp.b('propio'),
    (pg_temp.h(2) + TIME '12:00') AT TIME ZONE 'America/Argentina/Buenos_Aires')), '#' || pg_temp.b('propio'), '#N') || ' · ' || pg_temp.quedo('propio'), pg_temp.motivo() || ' · hace 1');
SELECT pg_temp.v('P4','queda','Repetir la misma entrega (un reintento, a las 21:30, cuando en Londres ya es mañana) no se rechaza', pg_temp.entrega('Pato','propio',1,'21:30'), 'hace 1');
SELECT pg_temp.v('P5','queda','Pato entrega su propio pedido', pg_temp.entrega('Pato','porentregar',0), 'hace 0');
SELECT pg_temp.v('P6','queda','Pato corrige el día de lo que le entregó a Vera', pg_temp.entrega('Pato','ajeno',2), 'hace 2');
SELECT pg_temp.v('P7','queda','Un encargado corrige la venta de Pato', pg_temp.entrega('Eva','propio',2), 'hace 2');
SELECT pg_temp.v('P8','queda','El admin corrige la de Pato y una suya', pg_temp.entrega('Ana','propio',3) || ' / ' || pg_temp.entrega('Ana','deana',3), 'hace 3 / hace 3');
-- Los caminos que corren con permisos del servidor y fijan la fecha de entrega no pasan por ese control: los frena su rol.
SELECT pg_temp.v('P9','queda','Ni por las entregas masivas ni por el cambio de comprobante',
  (SELECT string_agg(COALESCE(substring(pg_temp.como('Pato', q) FROM 'ERROR 42501|No autorizado: solo admin o encargado'), 'pasó'), ' / ' ORDER BY n) FROM (VALUES
    (1, format('SELECT public.marcar_entregas_masivo(ARRAY[%s]::bigint[], %L::uuid, %L::date)::text', pg_temp.b('propio'), pg_temp.g('Pato'), pg_temp.h(1))),
    (2, format('SELECT public.marcar_entrega_y_pago_masivo(p_pedido_ids => ARRAY[%s]::bigint[], p_transportista_id => %L::uuid, p_forma_pago => ''efectivo'', p_fecha => %L::date)::text', pg_temp.b('propio'), pg_temp.g('Pato'), pg_temp.h(1))),
    (3, format('SELECT public.cambiar_tipo_factura_pedido(%s, ''VB'', %L::uuid)::text', pg_temp.b('propio'), pg_temp.g('Pato')))) x(n, q)) || ' · ' || pg_temp.quedo('propio'),
  'ERROR 42501 / ERROR 42501 / No autorizado: solo admin o encargado · hace 3');

DO $d$
DECLARE v_mal text; v_n int;
BEGIN
  SELECT count(*), string_agg(id || ' · ' || que || ' | esperaba: ' || espera || ' | dio: ' || obtuvo, E'\n' ORDER BY n) FILTER (WHERE obtuvo IS DISTINCT FROM espera)
    INTO v_n, v_mal FROM r;
  IF v_mal IS NOT NULL THEN RAISE EXCEPTION E'ENSAYO FALLÓ\n%', v_mal; END IF;
  RAISE NOTICE 'ENSAYO OK: % pruebas del día de entrega de una venta propia', v_n;
END $d$;
ROLLBACK;
