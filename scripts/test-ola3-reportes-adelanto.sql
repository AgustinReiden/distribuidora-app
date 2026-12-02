-- Ensayo de la migración NNN_ola3_reportes_adelanto (#1727, parte de #1690): los reportes de venta
-- por vendedor, con o sin lo pagado con adelanto de sueldo.
--
-- No deja rastro (salvo valores de secuencia): un único DO que termina SIEMPRE en una excepción.
-- Antes de aplicar la migración tiene que FALLAR; después, dar 'ENSAYO OK'. Corre en una base local
-- con la semilla mínima (un admin activo de las sucursales 1 y 2) o en una copia de prod: arma sus
-- propias personas, clientes, zona y boletas, hace 3 días (el día argentino, _tablero_hoy()). Las
-- boletas y los pagos se arman como postgres sobre las tablas (como test-ola3-t7-comisiones-metas.sql),
-- con sus triggers (la marca tuvo_adelanto_sueldo la pone el de pagos); lo que hicieron las notas de
-- crédito (el adelanto que devolvieron, la anulada), sin triggers. Los reportes se leen como el admin.
--
-- Las boletas (decisión del dueño 28/11: por defecto la venta las cuenta; «sin adelantos», no):
--   P1 · B1 $ 100.000 a C1 (efectivo) · B2 $ 10.000 a E1 pagada entera con adelanto · B3 $ 1.000 a E1
--        con $ 400 de adelanto · B8 $ 500 a E2 pagada con adelanto, con una NC de $ 500 que devolvió
--        el adelanto y después se anuló (como la comisión: sigue siendo consumo del empleado).
--   P2 · B4 $ 1.000 a E1 pagada con adelanto, con una NC vigente de $ 300 que devolvió $ 300 de
--        adelanto (queda $ 700 de venta, toda con adelanto) · B5 $ 1.800 de productos + $ 200 de envío
--        a C2, con $ 1.000 de adelanto (la mitad del total: $ 900 de la venta).
-- 1 · Ventas por preventista: por defecto P1 $ 111.500 (4 pedidos) y P2 $ 2.500 (2); aparte,
--     ventasAdelanto P1 $ 10.900 (B2 10.000 + B3 400 + B8 500) y P2 $ 1.600 (700 + 900);
--     pedidosSoloAdelanto P1 2 (B2, B8) y P2 1 (B4).
-- 2 · El gerencial: vendedores[] con venta_adelanto y pedidos_solo_adelanto iguales a 1, la venta de
--     siempre, y kpis.adelantos.venta = Σ vendedores.venta_adelanto.
-- 3 · Ventas por cliente, por defecto: E1 $ 11.700 (3 pedidos), E2 $ 500 (1), C2 $ 1.800, zona Z
--     $ 114.000, 4 clientes, 6 pedidos; con p_sin_adelantos => false, lo mismo que sin el parámetro.
-- 4 · Ventas por cliente, sin adelantos: E1 $ 600 (1 pedido), E2 no aparece, C2 $ 900, C1 $ 100.000;
--     zona Z $ 101.500, 3 clientes, 3 pedidos; vendedores P1 $ 100.600 (2) y P2 $ 900 (1); el mes de
--     E1, $ 600; meta.sin_adelantos.
-- 5 · _ventas_adelanto es de server (ni authenticated ni anon la ejecutan) y fija search_path con pg_temp.
-- M · Mutantes de _ventas_adelanto que tienen que hacer fallar 1 a 4: la boleta entera (como las metas),
--     sin lo devuelto por las notas, sin restar las notas vigentes, con el envío dentro de la venta y
--     sin marcar la boleta pagada entera (el pedido no se descuenta).
--
-- Veredicto: 'ENSAYO OK' o 'ENSAYO FALLÓ …' con la lista de fallas, siempre como excepción.
--
--   docker exec -i <contenedor> psql -U postgres -d postgres -f - < scripts/test-ola3-reportes-adelanto.sql

DO $ensayo$
DECLARE
  v_s1    bigint;
  v_ua    uuid;
  v_hoy   date := public._tablero_hoy();
  v_dia   date := public._tablero_hoy() - 3;
  v_p1    uuid;
  v_p2    uuid;
  v_c1    bigint;
  v_c2    bigint;
  v_e1    bigint;
  v_e2    bigint;
  v_z     bigint;
  v_prod  bigint;
  v_b4    bigint;
  v_b8    bigint;
  v_nc    bigint;
  v_def   text;
  v_mut   text;
  v_f     text[];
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
  IF v_ua IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · sin fixtures: hace falta un admin activo de todas las sucursales activas';
  END IF;
  UPDATE empleados SET usuario_id = NULL WHERE usuario_id = v_ua;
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

  -- Una consulta como el admin (authenticated), con su sucursal.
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

  -- La ficha de un empleado activo, atada a un cliente: el adelanto sale de su cuenta.
  CREATE FUNCTION pg_temp.empleado(p_cli bigint) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM pg_temp.como(format('SELECT to_jsonb(public.guardar_empleado(p_empleado => %L::jsonb))', jsonb_build_object(
      'nombre', 'ZZ ra ' || gen_random_uuid(), 'puesto', 'preventista', 'sucursal_id', current_setting('ra.s1')::bigint,
      'de_las_dos', false, 'cuil', NULL, 'fecha_ingreso', NULL, 'telefono', NULL, 'usuario_id', NULL, 'cliente_id', p_cli,
      'vehiculo_id', NULL, 'saldo_inicial', NULL,
      'arreglo', jsonb_build_object('vigente_desde', public._tablero_hoy() - 40,
                                    'sueldo', 0, 'frecuencia', 'mensual', 'comisiona', true))));
  END $f$;

  -- Una boleta entregada de p_usr a p_cli: p_venta de productos (un renglón) y p_envio de envío.
  CREATE FUNCTION pg_temp.boleta(p_usr uuid, p_cli bigint, p_venta numeric, p_envio numeric DEFAULT 0)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE
    v bigint;
    v_suc bigint := current_setting('ra.s1')::bigint;
    v_dia date := public._tablero_hoy() - 3;
  BEGIN
    PERFORM pg_temp.claims(current_setting('ra.ua')::uuid, v_suc);
    INSERT INTO pedidos (cliente_id, sucursal_id, fecha, total, usuario_id, creado_por)
    VALUES (p_cli, v_suc, v_dia, 0, p_usr, p_usr) RETURNING id INTO v;
    INSERT INTO pedido_items (pedido_id, sucursal_id, producto_id, cantidad, precio_unitario, subtotal, costo_unitario_al_crear)
    VALUES (v, v_suc, current_setting('ra.prod')::bigint, p_venta / 100, 100, p_venta, 60);
    UPDATE pedidos SET total = p_venta + p_envio, cargo_envio = p_envio,
                       cargo_envio_estado = CASE WHEN p_envio > 0 THEN 'cobrado' ELSE cargo_envio_estado END
     WHERE id = v;
    UPDATE pedidos SET estado = 'entregado', retiro_deposito = true,
                       fecha_entrega = (v_dia + time '12:00') AT TIME ZONE 'America/Argentina/Buenos_Aires'
     WHERE id = v;
    RETURN v;
  END $f$;

  CREATE FUNCTION pg_temp.adelanto(p_ped bigint, p_monto numeric) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM pg_temp.claims(current_setting('ra.ua')::uuid, current_setting('ra.s1')::bigint);
    INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id)
    SELECT p.cliente_id, p.id, p_monto, 'adelanto_sueldo', p.fecha, current_setting('ra.ua')::uuid, p.sucursal_id
      FROM pedidos p WHERE p.id = p_ped;
  END $f$;

  -- Todo lo que se mira (1 a 4), como lista de fallas: lo corren la migración y los mutantes.
  CREATE FUNCTION pg_temp.revisar() RETURNS text[] LANGUAGE plpgsql AS $f$
  DECLARE
    f      text[] := '{}';
    v_p1   text := current_setting('ra.p1');
    v_p2   text := current_setting('ra.p2');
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
    f := f || pg_temp.chk((r1->>'totalVentas')::numeric = 111500 AND (r1->>'cantidadPedidos')::int = 4
                          AND (r2->>'totalVentas')::numeric = 2500 AND (r2->>'cantidadPedidos')::int = 2,
           format('1 la venta por defecto cambió: P1 %s (%s), P2 %s (%s)', r1->>'totalVentas', r1->>'cantidadPedidos',
                  r2->>'totalVentas', r2->>'cantidadPedidos'));
    f := f || pg_temp.chk((r1->>'ventasAdelanto')::numeric = 10900 AND (r2->>'ventasAdelanto')::numeric = 1600,
           format('1 ventasAdelanto: P1 %s y P2 %s (esperaba 10900 y 1600)', r1->>'ventasAdelanto', r2->>'ventasAdelanto'));
    f := f || pg_temp.chk((r1->>'pedidosSoloAdelanto')::int = 2 AND (r2->>'pedidosSoloAdelanto')::int = 1,
           format('1 pedidosSoloAdelanto: P1 %s y P2 %s (esperaba 2 y 1)', r1->>'pedidosSoloAdelanto', r2->>'pedidosSoloAdelanto'));

    -- 2 · el gerencial
    j := pg_temp.como(format('SELECT public.reporte_gerencial(%s, %L::date, %L::date, false, false)', v_s, v_d, v_h));
    SELECT x INTO r1 FROM jsonb_array_elements(j->'vendedores') x WHERE x->>'id' = v_p1;
    SELECT x INTO r2 FROM jsonb_array_elements(j->'vendedores') x WHERE x->>'id' = v_p2;
    f := f || pg_temp.chk((r1->>'venta')::numeric = 111500 AND (r2->>'venta')::numeric = 2500,
           format('2 la venta de los vendedores del gerencial cambió: P1 %s, P2 %s', r1->>'venta', r2->>'venta'));
    f := f || pg_temp.chk((r1->>'venta_adelanto')::numeric = 10900 AND (r1->>'pedidos_solo_adelanto')::int = 2
                          AND (r2->>'venta_adelanto')::numeric = 1600 AND (r2->>'pedidos_solo_adelanto')::int = 1,
           format('2 el gerencial: P1 %s/%s, P2 %s/%s', r1->>'venta_adelanto', r1->>'pedidos_solo_adelanto',
                  r2->>'venta_adelanto', r2->>'pedidos_solo_adelanto'));
    f := f || pg_temp.chk((j->'kpis'->'adelantos'->>'venta')::numeric
                            = (SELECT sum((x->>'venta_adelanto')::numeric) FROM jsonb_array_elements(j->'vendedores') x),
           format('2 kpis.adelantos.venta (%s) no cierra contra los vendedores', j->'kpis'->'adelantos'->>'venta'));

    -- 3 · Ventas por cliente, por defecto
    j := pg_temp.como(format('SELECT public.reporte_ventas_por_cliente(%L::date, %L::date, NULL, %s)', v_d, v_h, v_s));
    f := f || pg_temp.chk(
           (SELECT (x->>'total')::numeric = 11700 AND (x->>'pedidos')::int = 3 FROM jsonb_array_elements(j->'clientes') x
             WHERE x->>'cliente_id' = current_setting('ra.e1'))
           AND (SELECT (x->>'total')::numeric = 500 FROM jsonb_array_elements(j->'clientes') x
                 WHERE x->>'cliente_id' = current_setting('ra.e2'))
           AND (SELECT (x->>'total')::numeric = 1800 FROM jsonb_array_elements(j->'clientes') x
                 WHERE x->>'cliente_id' = current_setting('ra.c2')),
           '3 por defecto, los clientes no dan 11.700, 500 y 1.800');
    SELECT x INTO r1 FROM jsonb_array_elements(j->'zonas') x WHERE x->>'zona_id' = current_setting('ra.z');
    f := f || pg_temp.chk((r1->>'total')::numeric = 114000 AND (r1->>'clientes')::int = 4 AND (r1->>'pedidos')::int = 6,
           format('3 por defecto, la zona: %s', r1));
    j2 := pg_temp.como(format('SELECT public.reporte_ventas_por_cliente(%L::date, %L::date, NULL, %s, false)', v_d, v_h, v_s));
    f := f || pg_temp.chk((j - 'meta') = (j2 - 'meta'), '3 con p_sin_adelantos => false no da lo mismo que sin el parámetro');

    -- 4 · Ventas por cliente, sin adelantos
    j := pg_temp.como(format('SELECT public.reporte_ventas_por_cliente(%L::date, %L::date, NULL, %s, true)', v_d, v_h, v_s));
    SELECT x INTO r1 FROM jsonb_array_elements(j->'clientes') x WHERE x->>'cliente_id' = current_setting('ra.e1');
    f := f || pg_temp.chk((r1->>'total')::numeric = 600 AND (r1->>'pedidos')::int = 1
                          AND (r1->'por_mes'->>to_char(public._tablero_hoy() - 3, 'YYYY-MM'))::numeric = 600,
           format('4 sin adelantos, E1: %s', r1));
    f := f || pg_temp.chk(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(j->'clientes') x WHERE x->>'cliente_id' = current_setting('ra.e2')),
           '4 sin adelantos, E2 (que sólo compró con adelanto) sigue en la lista');
    f := f || pg_temp.chk(
           (SELECT (x->>'total')::numeric = 900 FROM jsonb_array_elements(j->'clientes') x WHERE x->>'cliente_id' = current_setting('ra.c2'))
           AND (SELECT (x->>'total')::numeric = 100000 FROM jsonb_array_elements(j->'clientes') x WHERE x->>'cliente_id' = current_setting('ra.c1')),
           '4 sin adelantos, C2 no da 900 o C1 no da 100.000');
    SELECT x INTO r1 FROM jsonb_array_elements(j->'zonas') x WHERE x->>'zona_id' = current_setting('ra.z');
    f := f || pg_temp.chk((r1->>'total')::numeric = 101500 AND (r1->>'clientes')::int = 3 AND (r1->>'pedidos')::int = 3,
           format('4 sin adelantos, la zona: %s', r1));
    SELECT x INTO r1 FROM jsonb_array_elements(j->'vendedores') x WHERE x->>'id' = v_p1;
    SELECT x INTO r2 FROM jsonb_array_elements(j->'vendedores') x WHERE x->>'id' = v_p2;
    f := f || pg_temp.chk((r1->>'total')::numeric = 100600 AND (r1->>'pedidos')::int = 2
                          AND (r2->>'total')::numeric = 900 AND (r2->>'pedidos')::int = 1,
           format('4 sin adelantos, los vendedores: P1 %s, P2 %s', r1, r2));
    f := f || pg_temp.chk((j->'meta'->>'sin_adelantos')::boolean, '4 meta.sin_adelantos no dice true');
    RETURN f;
  EXCEPTION WHEN OTHERS THEN
    RETURN f || format('error al revisar: %s', SQLERRM);
  END $f$;

  -- ---------------------------------------------------------------- datos ---
  PERFORM pg_temp.claims(v_ua, v_s1);
  v_p1 := pg_temp.u('preventista', v_s1);
  v_p2 := pg_temp.u('preventista', v_s1);
  PERFORM set_config('ra.p1', v_p1::text, true);
  PERFORM set_config('ra.p2', v_p2::text, true);
  INSERT INTO zonas (nombre, sucursal_id) VALUES ('ZZ ra zona', v_s1) RETURNING id INTO v_z;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id, zona_id) VALUES
    ('ZZ ra C1', 'ZZ ra C1', 'Ensayo ra 1', v_s1, v_z) RETURNING id INTO v_c1;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id, zona_id) VALUES
    ('ZZ ra C2', 'ZZ ra C2', 'Ensayo ra 2', v_s1, v_z) RETURNING id INTO v_c2;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id, zona_id) VALUES
    ('ZZ ra E1', 'ZZ ra E1', 'Ensayo ra e1', v_s1, v_z) RETURNING id INTO v_e1;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id, zona_id) VALUES
    ('ZZ ra E2', 'ZZ ra E2', 'Ensayo ra e2', v_s1, v_z) RETURNING id INTO v_e2;
  -- La zona manda la asignación (mig 359): sin dueño, los clientes quedan libres.
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES ('ZZ ra producto', 100, 100000, 60, v_s1) RETURNING id INTO v_prod;
  PERFORM set_config('ra.prod', v_prod::text, true);
  PERFORM set_config('ra.c1', v_c1::text, true);
  PERFORM set_config('ra.c2', v_c2::text, true);
  PERFORM set_config('ra.e1', v_e1::text, true);
  PERFORM set_config('ra.e2', v_e2::text, true);
  PERFORM set_config('ra.z', v_z::text, true);
  PERFORM pg_temp.empleado(v_e1);
  PERFORM pg_temp.empleado(v_e2);
  -- C2 paga con adelanto la mitad de una boleta: también tiene ficha (un empleado que compra para sí).
  PERFORM pg_temp.empleado(v_c2);

  PERFORM pg_temp.boleta(v_p1, v_c1, 100000);                                   -- B1
  PERFORM pg_temp.adelanto(pg_temp.boleta(v_p1, v_e1, 10000), 10000);            -- B2
  PERFORM pg_temp.adelanto(pg_temp.boleta(v_p1, v_e1, 1000), 400);               -- B3
  v_b8 := pg_temp.boleta(v_p1, v_e2, 500);                                      -- B8
  PERFORM pg_temp.adelanto(v_b8, 500);
  v_b4 := pg_temp.boleta(v_p2, v_e1, 1000);                                     -- B4
  PERFORM pg_temp.adelanto(v_b4, 1000);
  PERFORM pg_temp.adelanto(pg_temp.boleta(v_p2, v_c2, 1800, 200), 1000);        -- B5

  -- Lo que hicieron las notas de crédito, sin triggers (importa lo que leen los reportes).
  SET LOCAL session_replication_role = replica;
  -- B4: NC vigente de $ 300 que devolvió $ 300 del adelanto.
  UPDATE pagos SET monto = 700 WHERE pedido_id = v_b4 AND forma_pago = 'adelanto_sueldo';
  INSERT INTO notas_credito_venta (sucursal_id, cliente_id, pedido_id, fecha, motivo, total, neto, iva, usuario_id, adelanto_devuelto)
  VALUES (v_s1, v_e1, v_b4, v_dia, 'otro', 300, 300, 0, v_ua, 300) RETURNING id INTO v_nc;
  INSERT INTO nota_credito_venta_items (nota_credito_id, sucursal_id, producto_id, cantidad, precio_unitario, subtotal)
  VALUES (v_nc, v_s1, v_prod, 3, 100, 300);
  -- B8: NC de $ 500 que devolvió todo el adelanto, anulada después.
  DELETE FROM pagos WHERE pedido_id = v_b8 AND forma_pago = 'adelanto_sueldo';
  INSERT INTO notas_credito_venta (sucursal_id, cliente_id, pedido_id, fecha, motivo, total, neto, iva, usuario_id,
                                   adelanto_devuelto, anulada, anulada_at)
  VALUES (v_s1, v_e2, v_b8, v_dia, 'otro', 500, 500, 0, v_ua, 500, true, now()) RETURNING id INTO v_nc;
  INSERT INTO nota_credito_venta_items (nota_credito_id, sucursal_id, producto_id, cantidad, precio_unitario, subtotal)
  VALUES (v_nc, v_s1, v_prod, 5, 100, 500);
  SET LOCAL session_replication_role = origin;

  IF NOT (SELECT bool_and(tuvo_adelanto_sueldo) FROM pedidos WHERE id IN (v_b4, v_b8)) THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · el trigger de pagos no marcó tuvo_adelanto_sueldo: el ensayo no prueba lo que dice';
  END IF;

  -- ============================================================ 1 a 4 ===
  v_fallas := v_fallas || pg_temp.revisar();

  -- ================================================== 5 · de server ===
  BEGIN
    v_fallas := v_fallas || pg_temp.chk(
      NOT has_function_privilege('authenticated', 'public._ventas_adelanto(bigint[],date,date,text[])', 'EXECUTE')
      AND NOT has_function_privilege('anon', 'public._ventas_adelanto(bigint[],date,date,text[])', 'EXECUTE'),
      '5 _ventas_adelanto se puede ejecutar como authenticated o anon');
    v_fallas := v_fallas || pg_temp.chk(
      (SELECT array_to_string(proconfig, ',') FROM pg_proc WHERE oid = 'public._ventas_adelanto(bigint[],date,date,text[])'::regprocedure)
        = 'search_path=public, pg_temp',
      '5 _ventas_adelanto no fija search_path = public, pg_temp');
    v_fallas := v_fallas || pg_temp.chk(
      to_regprocedure('public.reporte_ventas_por_cliente(date,date,uuid,bigint)') IS NULL
      AND has_function_privilege('authenticated', 'public.reporte_ventas_por_cliente(date,date,uuid,bigint,boolean)', 'EXECUTE')
      AND NOT has_function_privilege('anon', 'public.reporte_ventas_por_cliente(date,date,uuid,bigint,boolean)', 'EXECUTE'),
      '5 reporte_ventas_por_cliente: quedó la firma vieja (PGRST203) o los grants no son los de siempre');
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('5 · error: %s', SQLERRM);
  END;

  -- ============================================================ M · mutantes ===
  IF cardinality(v_fallas) = 0 THEN
    v_def := pg_get_functiondef('public._ventas_adelanto(bigint[],date,date,text[])'::regprocedure);
    FOR v_mut, v_f IN
      SELECT m.que, ARRAY[m.viejo, m.nuevo] FROM (VALUES
        ('la boleta entera (como las metas)',
         'THEN LEAST(ad.monto, pe.total - COALESCE(nc.monto, 0)) / (pe.total - COALESCE(nc.monto, 0))', 'THEN 1'),
        ('sin lo devuelto por las notas',
         E'+ COALESCE((SELECT SUM(n.adelanto_devuelto) FROM notas_credito_venta n\n                          WHERE n.pedido_id = pe.id), 0)', '+ 0'),
        ('sin restar las notas vigentes',
         'WHERE n.pedido_id = pe.id AND NOT n.anulada AND n.total > 0', 'WHERE false'),
        ('con el envío dentro de la venta',
         'GREATEST(pe.total - pe.cargo_envio, 0)', 'pe.total'),
        ('sin la marca de pagada entera',
         'x.parte >= 1', 'false')
      ) AS m(que, viejo, nuevo)
    LOOP
      IF position(v_f[1] IN v_def) = 0 THEN
        v_fallas := v_fallas || format('M «%s»: el ancla no está en _ventas_adelanto', v_mut);
        CONTINUE;
      END IF;
      EXECUTE replace(v_def, v_f[1], v_f[2]);
      IF cardinality(pg_temp.revisar()) = 0 THEN
        v_fallas := v_fallas || format('M el mutante «%s» pasa: el ensayo no muerde', v_mut);
      END IF;
      EXECUTE v_def;
    END LOOP;
    IF cardinality(pg_temp.revisar()) <> 0 THEN
      v_fallas := v_fallas || 'M después de los mutantes, _ventas_adelanto no volvió a la original'::text;
    END IF;
  END IF;

  IF cardinality(v_fallas) = 0 THEN
    RAISE EXCEPTION 'ENSAYO OK · reportes y adelanto de sueldo (#1727): 1 a 5 y 5 mutantes que muerden';
  END IF;
  RAISE EXCEPTION 'ENSAYO FALLÓ · %', array_to_string(v_fallas, ' | ');
END
$ensayo$;
