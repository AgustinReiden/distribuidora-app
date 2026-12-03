-- Ensayo de las migraciones NNN_a_ola3_venta_empleados_base y NNN_b_ola3_venta_empleados_funciones (#1727, parte de #1690): los reportes de venta
-- por vendedor, con o sin la venta a empleados.
--
-- No deja rastro (salvo valores de secuencia): un único DO que termina SIEMPRE en una excepción.
-- Antes de aplicar la migración tiene que FALLAR; después, dar 'ENSAYO OK'. Corre en una base local
-- con la semilla mínima (un admin activo de las sucursales 1 y 2) o en una copia de prod: arma sus
-- propias personas, clientes, fichas, zona y boletas, hace 3 días (el día argentino, _tablero_hoy()).
-- Las boletas se arman como postgres sobre las tablas (como test-ola3-t7-comisiones-metas.sql); la nota
-- de crédito, sin triggers (importa lo que leen los reportes). Los reportes se leen como el admin.
--
-- Decisiones del dueño (02/12): venta a empleados es toda boleta a un cliente vinculado a una ficha de
-- empleado (también de baja), se haya pagado como se haya pagado. Por defecto se cuenta; «Sacarla»
-- quita la boleta entera, con sus notas. En el gerencial bajan también el CMV y el margen.
--
-- Las boletas (renglones a $ 100 la unidad, costo $ 60):
--   P1 · B1 $ 100.000 a C1 (cliente común) · B2 $ 10.000 a E1 (ficha activa) · B3 $ 1.000 a E1 con una
--        NC vigente de $ 300 · B5 $ 500 a E1 sin entregar (asignado).
--   P2 · B4 $ 2.000 a E2 (ficha de baja): sólo le vendió a empleados.
--   P3 · B6 $ 700 a E3, en la otra sucursal (la Red).
-- 1 · Por Preventista, sucursal 1: P1 $ 110.700 (3 pedidos), ventasEmpleados $ 10.700 (2); P2 $ 2.000
--     (1), ventasEmpleados $ 2.000 (1). En la Red, P3 $ 700 y ventasEmpleados $ 700.
-- 2 · El gerencial, sucursal 1: P1 venta $ 110.700 y margen $ 44.100; de empleados $ 10.700, CMV
--     $ 6.600 y margen $ 4.100, así que «Sacarla» deja $ 100.000 y $ 40.000 (cierra: 100.000 − 60.000).
--     P2 $ 2.000, todo de empleados. kpis.empleados cierra contra los vendedores. Con «Todos» (v_estados)
--     P1 suma B5: $ 11.200 y 3 boletas de empleados.
-- 3 · Por Cliente, por defecto: E1 $ 10.700 (2), E2 $ 2.000, zona Z $ 112.700, 3 clientes, 4 pedidos;
--     con p_sin_empleados => false, lo mismo que sin el parámetro. En la Red, E3 $ 700.
-- 4 · Por Cliente, «Sacarla»: E1 y E2 no aparecen, ningún cliente queda en negativo (la NC de B3 sale
--     con su boleta), C1 $ 100.000, zona Z $ 100.000 con 1 cliente y 1 pedido, P1 $ 100.000 (1) y P2
--     no aparece; con p_preventista_id = P1, el total es $ 100.000; en la Red, E3 no aparece;
--     meta.sin_empleados.
-- 5 · _es_venta_a_empleado es de server (service_role sí; authenticated y anon no) y tiene comentario; reporte_ventas_por_cliente no tiene la firma vieja (PGRST203), y
--     la nueva tiene sus grants (authenticated y service_role, no anon) y su comentario.
-- M · Mutantes (tienen que hacer fallar 1 a 4): la venta a empleados no se reconoce nunca; el gerencial sin la nota
--     de la boleta; el gerencial sólo con entregadas; el margen de empleados sin el CMV; Por Cliente
--     con las notas de las boletas a empleados; Por Cliente sin sacar las boletas; Por Preventista sin
--     neto de notas.
--
-- Veredicto: 'ENSAYO OK' o 'ENSAYO FALLÓ …' con la lista de fallas, siempre como excepción.
--
--   docker exec -i <contenedor> psql -U postgres -d postgres -f - < scripts/test-ola3-reportes-adelanto.sql

DO $ensayo$
DECLARE
  v_s1    bigint;
  v_s2    bigint;
  v_ua    uuid;
  v_hoy   date := public._tablero_hoy();
  v_dia   date := public._tablero_hoy() - 3;
  v_p1    uuid;
  v_p2    uuid;
  v_p3    uuid;
  v_c1    bigint;
  v_e1    bigint;
  v_e2    bigint;
  v_e3    bigint;
  v_z     bigint;
  v_prod  bigint;
  v_prod2 bigint;
  v_b3    bigint;
  v_nc    bigint;
  r       record;
  v_def   text;
  v_fallas text[] := '{}';
BEGIN
  SET LOCAL lock_timeout = '5s';

  -- ------------------------------------------------------------- personas ---
  SELECT us.sucursal_id, us.usuario_id INTO v_s1, v_ua
    FROM usuario_sucursales us
    JOIN perfiles p   ON p.id = us.usuario_id AND p.activo AND p.rol = 'admin'
    JOIN sucursales s ON s.id = us.sucursal_id AND s.activa
   WHERE NOT EXISTS (SELECT 1 FROM sucursales s2
                      WHERE s2.activa
                        AND NOT EXISTS (SELECT 1 FROM usuario_sucursales u2
                                         WHERE u2.usuario_id = us.usuario_id AND u2.sucursal_id = s2.id))
   ORDER BY us.sucursal_id, us.usuario_id
   LIMIT 1;
  SELECT s.id INTO v_s2 FROM sucursales s
   WHERE s.activa AND s.id <> v_s1
     AND EXISTS (SELECT 1 FROM usuario_sucursales u WHERE u.usuario_id = v_ua AND u.sucursal_id = s.id)
   ORDER BY s.id LIMIT 1;
  IF v_ua IS NULL OR v_s2 IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · sin fixtures: hacen falta un admin activo de todas las sucursales activas y dos sucursales activas';
  END IF;
  PERFORM set_config('ra.ua', v_ua::text, true);
  PERFORM set_config('ra.s1', v_s1::text, true);
  PERFORM set_config('ra.desde', (v_hoy - 10)::text, true);
  PERFORM set_config('ra.hasta', v_hoy::text, true);

  -- ---------------------------------------------------------------- helpers -
  CREATE FUNCTION pg_temp.claims(p_uid uuid, p_suc bigint) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
  END $f$;

  -- Una consulta como el admin (authenticated), parado en la sucursal 1.
  CREATE FUNCTION pg_temp.como(p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
  DECLARE
    v jsonb;
  BEGIN
    PERFORM pg_temp.claims(current_setting('ra.ua')::uuid, current_setting('ra.s1')::bigint);
    SET LOCAL ROLE authenticated;
    EXECUTE p_sql INTO v;
    RESET ROLE;
    RETURN v;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END $f$;

  CREATE FUNCTION pg_temp.chk(p_ok boolean, p_que text) RETURNS text[] LANGUAGE sql AS $f$
    SELECT CASE WHEN p_ok IS TRUE THEN '{}'::text[] ELSE ARRAY[p_que] END;
  $f$;

  CREATE FUNCTION pg_temp.u(p_rol text, p_suc bigint) RETURNS uuid LANGUAGE plpgsql AS $f$
  DECLARE
    v uuid := gen_random_uuid();
  BEGIN
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ra-' || v || '@ensayo.invalid',
            jsonb_build_object('rol', p_rol, 'sucursal_id', p_suc), jsonb_build_object('nombre', 'ZZ ra ' || p_rol), now(), now());
    RETURN v;
  END $f$;

  -- Una boleta de p_usr a p_cli en p_suc: p_venta de productos (un renglón a $ 100, costo $ 60).
  CREATE FUNCTION pg_temp.boleta(p_usr uuid, p_cli bigint, p_venta numeric, p_suc bigint, p_prod bigint,
                                 p_estado text DEFAULT 'entregado')
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE
    v bigint;
    v_dia date := public._tablero_hoy() - 3;
  BEGIN
    PERFORM pg_temp.claims(current_setting('ra.ua')::uuid, p_suc);
    INSERT INTO pedidos (cliente_id, sucursal_id, fecha, total, usuario_id, creado_por)
    VALUES (p_cli, p_suc, v_dia, 0, p_usr, p_usr) RETURNING id INTO v;
    INSERT INTO pedido_items (pedido_id, sucursal_id, producto_id, cantidad, precio_unitario, subtotal, costo_unitario_al_crear)
    VALUES (v, p_suc, p_prod, p_venta / 100, 100, p_venta, 60);
    UPDATE pedidos SET total = p_venta WHERE id = v;
    IF p_estado = 'entregado' THEN
      UPDATE pedidos SET estado = 'entregado', retiro_deposito = true,
                         fecha_entrega = (v_dia + time '12:00') AT TIME ZONE 'America/Argentina/Buenos_Aires'
       WHERE id = v;
    ELSE
      UPDATE pedidos SET estado = p_estado WHERE id = v;
    END IF;
    RETURN v;
  END $f$;

  -- Todo lo que se mira (1 a 4), como lista de fallas: lo corren la migración y los mutantes.
  CREATE FUNCTION pg_temp.revisar() RETURNS text[] LANGUAGE plpgsql AS $f$
  DECLARE
    f      text[] := '{}';
    v_p1   text := current_setting('ra.p1');
    v_p2   text := current_setting('ra.p2');
    v_p3   text := current_setting('ra.p3');
    v_d    text := current_setting('ra.desde');
    v_h    text := current_setting('ra.hasta');
    v_s    text := current_setting('ra.s1');
    j      jsonb;
    j2     jsonb;
    r1     jsonb;
    r2     jsonb;
  BEGIN
    -- 1 · Ventas por preventista
    j := pg_temp.como(format('SELECT public.reporte_ventas_por_preventista(%L::date, %L::date, %s)', v_d, v_h, v_s));
    SELECT x INTO r1 FROM jsonb_array_elements(j) x WHERE x->>'id' = v_p1;
    SELECT x INTO r2 FROM jsonb_array_elements(j) x WHERE x->>'id' = v_p2;
    f := f || pg_temp.chk((r1->>'totalVentas')::numeric = 110700 AND (r1->>'cantidadPedidos')::int = 3
                          AND (r2->>'totalVentas')::numeric = 2000 AND (r2->>'cantidadPedidos')::int = 1,
           format('1 la venta por defecto cambió: P1 %s (%s), P2 %s (%s)', r1->>'totalVentas', r1->>'cantidadPedidos',
                  r2->>'totalVentas', r2->>'cantidadPedidos'));
    f := f || pg_temp.chk((r1->>'ventasEmpleados')::numeric = 10700 AND (r1->>'pedidosEmpleados')::int = 2
                          AND (r2->>'ventasEmpleados')::numeric = 2000 AND (r2->>'pedidosEmpleados')::int = 1,
           format('1 la venta a empleados: P1 %s (%s), P2 %s (%s); esperaba 10700 (2) y 2000 (1)',
                  r1->>'ventasEmpleados', r1->>'pedidosEmpleados', r2->>'ventasEmpleados', r2->>'pedidosEmpleados'));
    j := pg_temp.como(format('SELECT public.reporte_ventas_por_preventista(%L::date, %L::date, NULL)', v_d, v_h));
    SELECT x INTO r1 FROM jsonb_array_elements(j) x WHERE x->>'id' = v_p3;
    f := f || pg_temp.chk((r1->>'totalVentas')::numeric = 700 AND (r1->>'ventasEmpleados')::numeric = 700
                          AND (r1->>'pedidosEmpleados')::int = 1,
           format('1 en la Red, P3: %s', r1));

    -- 2 · el gerencial
    j := pg_temp.como(format('SELECT public.reporte_gerencial(%s, %L::date, %L::date, false, false)', v_s, v_d, v_h));
    SELECT x INTO r1 FROM jsonb_array_elements(j->'vendedores') x WHERE x->>'id' = v_p1;
    SELECT x INTO r2 FROM jsonb_array_elements(j->'vendedores') x WHERE x->>'id' = v_p2;
    f := f || pg_temp.chk((r1->>'venta')::numeric = 110700 AND (r1->>'margen_comercial')::numeric = 44100
                          AND (r2->>'venta')::numeric = 2000,
           format('2 el gerencial por defecto cambió: P1 %s / %s, P2 %s', r1->>'venta', r1->>'margen_comercial', r2->>'venta'));
    f := f || pg_temp.chk((r1->>'venta_empleados')::numeric = 10700 AND (r1->>'pedidos_empleados')::int = 2
                          AND (r1->>'cmv_empleados')::numeric = 6600 AND (r1->>'margen_comercial_empleados')::numeric = 4100
                          AND (r2->>'venta_empleados')::numeric = 2000 AND (r2->>'margen_comercial_empleados')::numeric = 800,
           format('2 el gerencial, lo de empleados: P1 %s %s %s %s, P2 %s %s', r1->>'venta_empleados', r1->>'pedidos_empleados',
                  r1->>'cmv_empleados', r1->>'margen_comercial_empleados', r2->>'venta_empleados', r2->>'margen_comercial_empleados'));
    f := f || pg_temp.chk((r1->>'venta')::numeric - (r1->>'venta_empleados')::numeric = 100000
                          AND (r1->>'margen_comercial')::numeric - (r1->>'margen_comercial_empleados')::numeric = 40000,
           '2 el gerencial sin empleados: P1 no da $ 100.000 de venta y $ 40.000 de margen');
    f := f || pg_temp.chk(
           (j->'kpis'->'empleados'->>'venta')::numeric = (SELECT sum((x->>'venta_empleados')::numeric) FROM jsonb_array_elements(j->'vendedores') x)
           AND (j->'kpis'->'empleados'->>'margen_comercial')::numeric
                 = (SELECT sum((x->>'margen_comercial_empleados')::numeric) FROM jsonb_array_elements(j->'vendedores') x)
           AND (j->'kpis'->'empleados'->>'cmv')::numeric
                 = (SELECT sum((x->>'cmv_empleados')::numeric) FROM jsonb_array_elements(j->'vendedores') x),
           format('2 kpis.empleados no cierra contra los vendedores: %s', j->'kpis'->'empleados'));
    j := pg_temp.como(format('SELECT public.reporte_gerencial(%s, %L::date, %L::date, true, false)', v_s, v_d, v_h));
    SELECT x INTO r1 FROM jsonb_array_elements(j->'vendedores') x WHERE x->>'id' = v_p1;
    f := f || pg_temp.chk((r1->>'venta_empleados')::numeric = 11200 AND (r1->>'pedidos_empleados')::int = 3,
           format('2 con «Todos», P1 de empleados: %s (%s); esperaba 11200 (3)', r1->>'venta_empleados', r1->>'pedidos_empleados'));

    -- 3 · Ventas por cliente, por defecto
    j := pg_temp.como(format('SELECT public.reporte_ventas_por_cliente(%L::date, %L::date, NULL, %s)', v_d, v_h, v_s));
    f := f || pg_temp.chk(
           (SELECT (x->>'total')::numeric = 10700 AND (x->>'pedidos')::int = 2 FROM jsonb_array_elements(j->'clientes') x
             WHERE x->>'cliente_id' = current_setting('ra.e1'))
           AND (SELECT (x->>'total')::numeric = 2000 FROM jsonb_array_elements(j->'clientes') x
                 WHERE x->>'cliente_id' = current_setting('ra.e2')),
           '3 por defecto, E1 no da 10.700 (2) o E2 no da 2.000');
    SELECT x INTO r1 FROM jsonb_array_elements(j->'zonas') x WHERE x->>'zona_id' = current_setting('ra.z');
    f := f || pg_temp.chk((r1->>'total')::numeric = 112700 AND (r1->>'clientes')::int = 3 AND (r1->>'pedidos')::int = 4,
           format('3 por defecto, la zona: %s', r1));
    j2 := pg_temp.como(format('SELECT public.reporte_ventas_por_cliente(%L::date, %L::date, NULL, %s, false)', v_d, v_h, v_s));
    f := f || pg_temp.chk((j - 'meta') = (j2 - 'meta'), '3 con p_sin_empleados => false no da lo mismo que sin el parámetro');
    j := pg_temp.como(format('SELECT public.reporte_ventas_por_cliente(%L::date, %L::date, NULL, NULL)', v_d, v_h));
    f := f || pg_temp.chk(EXISTS (SELECT 1 FROM jsonb_array_elements(j->'clientes') x
                                   WHERE x->>'cliente_id' = current_setting('ra.e3') AND (x->>'total')::numeric = 700),
           '3 en la Red, por defecto, E3 no da 700');

    -- 4 · Ventas por cliente, sin la venta a empleados
    j := pg_temp.como(format('SELECT public.reporte_ventas_por_cliente(%L::date, %L::date, NULL, %s, true)', v_d, v_h, v_s));
    f := f || pg_temp.chk(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(j->'clientes') x
                                       WHERE x->>'cliente_id' IN (current_setting('ra.e1'), current_setting('ra.e2'))),
           '4 sin empleados, E1 o E2 siguen en la lista');
    f := f || pg_temp.chk(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(j->'clientes') x WHERE (x->>'total')::numeric < 0),
           '4 sin empleados, queda un cliente en negativo (la nota se resta sin su boleta)');
    f := f || pg_temp.chk(EXISTS (SELECT 1 FROM jsonb_array_elements(j->'clientes') x
                                   WHERE x->>'cliente_id' = current_setting('ra.c1') AND (x->>'total')::numeric = 100000),
           '4 sin empleados, C1 no da 100.000');
    SELECT x INTO r1 FROM jsonb_array_elements(j->'zonas') x WHERE x->>'zona_id' = current_setting('ra.z');
    f := f || pg_temp.chk((r1->>'total')::numeric = 100000 AND (r1->>'clientes')::int = 1 AND (r1->>'pedidos')::int = 1,
           format('4 sin empleados, la zona: %s', r1));
    SELECT x INTO r1 FROM jsonb_array_elements(j->'vendedores') x WHERE x->>'id' = v_p1;
    f := f || pg_temp.chk((r1->>'total')::numeric = 100000 AND (r1->>'pedidos')::int = 1
                          AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(j->'vendedores') x WHERE x->>'id' = v_p2),
           format('4 sin empleados, los vendedores: P1 %s; P2 (sólo a empleados) no tiene que estar', r1));
    f := f || pg_temp.chk((j->'meta'->>'sin_empleados')::boolean, '4 meta.sin_empleados no dice true');
    j := pg_temp.como(format('SELECT public.reporte_ventas_por_cliente(%L::date, %L::date, %L::uuid, %s, true)', v_d, v_h, v_p1, v_s));
    f := f || pg_temp.chk((j->'totales'->>'total')::numeric = 100000,
           format('4 sin empleados y con el vendedor P1, el total es %s y no 100.000', j->'totales'->>'total'));
    j := pg_temp.como(format('SELECT public.reporte_ventas_por_cliente(%L::date, %L::date, NULL, NULL, true)', v_d, v_h));
    f := f || pg_temp.chk(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(j->'clientes') x WHERE x->>'cliente_id' = current_setting('ra.e3')),
           '4 en la Red, sin empleados, E3 sigue en la lista');
    RETURN f;
  EXCEPTION WHEN OTHERS THEN
    RETURN f || format('error al revisar: %s', SQLERRM);
  END $f$;

  -- ---------------------------------------------------------------- datos ---
  PERFORM pg_temp.claims(v_ua, v_s1);
  v_p1 := pg_temp.u('preventista', v_s1);
  v_p2 := pg_temp.u('preventista', v_s1);
  v_p3 := pg_temp.u('preventista', v_s2);
  PERFORM set_config('ra.p1', v_p1::text, true);
  PERFORM set_config('ra.p2', v_p2::text, true);
  PERFORM set_config('ra.p3', v_p3::text, true);
  INSERT INTO zonas (nombre, sucursal_id) VALUES ('ZZ ra zona', v_s1) RETURNING id INTO v_z;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id, zona_id) VALUES
    ('ZZ ra C1', 'ZZ ra C1', 'Ensayo ra 1', v_s1, v_z) RETURNING id INTO v_c1;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id, zona_id) VALUES
    ('ZZ ra E1', 'ZZ ra E1', 'Ensayo ra e1', v_s1, v_z) RETURNING id INTO v_e1;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id, zona_id) VALUES
    ('ZZ ra E2', 'ZZ ra E2', 'Ensayo ra e2', v_s1, v_z) RETURNING id INTO v_e2;
  PERFORM pg_temp.claims(v_ua, v_s2);
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES
    ('ZZ ra E3', 'ZZ ra E3', 'Ensayo ra e3', v_s2) RETURNING id INTO v_e3;
  PERFORM pg_temp.claims(v_ua, v_s1);
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES ('ZZ ra producto', 100, 100000, 60, v_s1) RETURNING id INTO v_prod;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES ('ZZ ra producto 2', 100, 100000, 60, v_s2) RETURNING id INTO v_prod2;
  PERFORM set_config('ra.c1', v_c1::text, true);
  PERFORM set_config('ra.e1', v_e1::text, true);
  PERFORM set_config('ra.e2', v_e2::text, true);
  PERFORM set_config('ra.e3', v_e3::text, true);
  PERFORM set_config('ra.z', v_z::text, true);
  -- Las fichas: E1 activa, E2 de baja (la venta fue interna igual), E3 en la otra sucursal.
  INSERT INTO empleados (sucursal_id, nombre, puesto, cliente_id, creado_por) VALUES
    (v_s1, 'ZZ ra empleado 1', 'deposito', v_e1, v_ua),
    (v_s2, 'ZZ ra empleado 3', 'deposito', v_e3, v_ua);
  INSERT INTO empleados (sucursal_id, nombre, puesto, cliente_id, creado_por, activo, fecha_baja) VALUES
    (v_s1, 'ZZ ra empleado 2', 'deposito', v_e2, v_ua, false, v_hoy - 1);
  -- D1: el trigger los vincula desde hoy; las boletas son de hace 3 días, así que el vínculo arranca antes.
  UPDATE empleado_cliente_vinculos SET desde = v_hoy - 30 WHERE cliente_id IN (v_e1, v_e2, v_e3);

  PERFORM pg_temp.boleta(v_p1, v_c1, 100000, v_s1, v_prod);                 -- B1
  PERFORM pg_temp.boleta(v_p1, v_e1, 10000, v_s1, v_prod);                  -- B2
  v_b3 := pg_temp.boleta(v_p1, v_e1, 1000, v_s1, v_prod);                   -- B3
  PERFORM pg_temp.boleta(v_p2, v_e2, 2000, v_s1, v_prod);                   -- B4
  PERFORM pg_temp.boleta(v_p1, v_e1, 500, v_s1, v_prod, 'asignado');        -- B5
  PERFORM pg_temp.boleta(v_p3, v_e3, 700, v_s2, v_prod2);                   -- B6

  -- B3: una nota de crédito vigente de $ 300, sin mover mercadería.
  SET LOCAL session_replication_role = replica;
  INSERT INTO notas_credito_venta (sucursal_id, cliente_id, pedido_id, fecha, motivo, total, neto, iva, usuario_id)
  VALUES (v_s1, v_e1, v_b3, v_dia, 'otro', 300, 300, 0, v_ua) RETURNING id INTO v_nc;
  INSERT INTO nota_credito_venta_items (nota_credito_id, sucursal_id, producto_id, cantidad, precio_unitario, subtotal)
  VALUES (v_nc, v_s1, v_prod, 3, 100, 300);
  SET LOCAL session_replication_role = origin;

  -- ============================================================ 1 a 4 ===
  v_fallas := v_fallas || pg_temp.revisar();

  -- ================================================== 5 · permisos ===
  BEGIN
    v_fallas := v_fallas || pg_temp.chk(
      NOT has_function_privilege('authenticated', 'public._es_venta_a_empleado(bigint,date)', 'EXECUTE')
      AND NOT has_function_privilege('anon', 'public._es_venta_a_empleado(bigint,date)', 'EXECUTE')
      AND has_function_privilege('service_role', 'public._es_venta_a_empleado(bigint,date)', 'EXECUTE'),
      '5 _es_venta_a_empleado: authenticated o anon la ejecutan, o service_role no');
    v_fallas := v_fallas || pg_temp.chk(
      obj_description('public._es_venta_a_empleado(bigint,date)'::regprocedure, 'pg_proc') LIKE '#1727%',
      '5 _es_venta_a_empleado no tiene comentario');
    v_fallas := v_fallas || pg_temp.chk(
      to_regprocedure('public.reporte_ventas_por_cliente(date,date,uuid,bigint)') IS NULL
      AND has_function_privilege('authenticated', 'public.reporte_ventas_por_cliente(date,date,uuid,bigint,boolean)', 'EXECUTE')
      AND has_function_privilege('service_role', 'public.reporte_ventas_por_cliente(date,date,uuid,bigint,boolean)', 'EXECUTE')
      AND NOT has_function_privilege('anon', 'public.reporte_ventas_por_cliente(date,date,uuid,bigint,boolean)', 'EXECUTE')
      AND obj_description('public.reporte_ventas_por_cliente(date,date,uuid,bigint,boolean)'::regprocedure, 'pg_proc') LIKE 'Ventas por cliente%p_sin_empleados%',
      '5 reporte_ventas_por_cliente: quedó la firma vieja (PGRST203), o los grants o el comentario no son los de siempre');
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('5 · error: %s', SQLERRM);
  END;

  -- ============================================================ M · mutantes ===
  IF cardinality(v_fallas) = 0 THEN
    FOR r IN SELECT * FROM (VALUES
      ('la venta a empleados no se reconoce nunca', 'public._es_venta_a_empleado(bigint,date)',
       $m$SELECT EXISTS$m$, $m$SELECT false AND EXISTS$m$),
      ('el gerencial, sin la nota de la boleta', 'public.reporte_gerencial(bigint,date,date,boolean,boolean)',
       $m$n.sucursal_id, n.pedido_id$m$, $m$n.sucursal_id, NULL::bigint$m$),
      ('el gerencial, sólo con entregadas', 'public.reporte_gerencial(bigint,date,date,boolean,boolean)',
       $m$emp AS (SELECT ped.id AS pedido_id FROM ped WHERE$m$,
       $m$emp AS (SELECT ped.id AS pedido_id FROM ped JOIN pedidos px ON px.id = ped.id AND px.estado = 'entregado' WHERE$m$),
      ('el margen de empleados, sin el CMV', 'public.reporte_gerencial(bigint,date,date,boolean,boolean)',
       $m$- COALESCE(SUM(cantidad*costo_unit) FILTER (WHERE NOT es_bonificacion),0) AS margen_comercial_empleados$m$,
       $m$AS margen_comercial_empleados$m$),
      ('Por Cliente, con las notas de las boletas a empleados', 'public.reporte_ventas_por_cliente(date,date,uuid,bigint,boolean)',
       $m$AND n.pedido_id IN (SELECT pe2.id$m$, $m$AND false AND n.pedido_id IN (SELECT pe2.id$m$),
      ('Por Cliente, sin sacar las boletas', 'public.reporte_ventas_por_cliente(date,date,uuid,bigint,boolean)',
       $m$AND NOT (p_sin_empleados AND public._es_venta_a_empleado(pe.cliente_id$m$, $m$AND NOT (false AND public._es_venta_a_empleado(pe.cliente_id$m$),
      ('Por Preventista, sin neto de notas', 'public.reporte_ventas_por_preventista(date,date,bigint)',
       $m$THEN -n.monto ELSE 0 END, 0$m$, $m$THEN 0 ELSE 0 END, 0$m$)
    ) AS m(que, fn, viejo, nuevo)
    LOOP
      v_def := pg_get_functiondef(r.fn::regprocedure);
      IF position(r.viejo IN v_def) = 0 THEN
        v_fallas := v_fallas || format('M «%s»: el ancla no está en %s', r.que, r.fn);
        CONTINUE;
      END IF;
      EXECUTE replace(v_def, r.viejo, r.nuevo);
      IF cardinality(pg_temp.revisar()) = 0 THEN
        v_fallas := v_fallas || format('M el mutante «%s» pasa: el ensayo no muerde', r.que);
      END IF;
      EXECUTE v_def;
    END LOOP;
    IF cardinality(pg_temp.revisar()) <> 0 THEN
      v_fallas := v_fallas || 'M después de los mutantes, las funciones no volvieron a las originales'::text;
    END IF;
  END IF;

  IF cardinality(v_fallas) = 0 THEN
    RAISE EXCEPTION 'ENSAYO OK · reportes y venta a empleados (#1727): 1 a 5 y 7 mutantes que muerden';
  END IF;
  RAISE EXCEPTION 'ENSAYO FALLÓ · %', array_to_string(v_fallas, ' | ');
END
$ensayo$;
