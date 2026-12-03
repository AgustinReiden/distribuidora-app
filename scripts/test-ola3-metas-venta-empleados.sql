-- Ensayo de las migraciones NNN_a_ola3_venta_empleados_base y NNN_b_ola3_venta_empleados_funciones, parte de las metas (#1727, parte de #1690): la
-- venta a empleados y las metas.
--
-- No deja rastro (salvo valores de secuencia): un único DO que termina SIEMPRE en una excepción.
-- Antes de aplicar la migración tiene que FALLAR; después, dar 'ENSAYO OK'. Corre en una base local
-- con la semilla mínima (un admin activo de las sucursales 1 y 2) o en una copia de prod: arma sus
-- propias personas, clientes, fichas y boletas en el mes de hoy (el día argentino, _tablero_hoy()).
-- Las boletas y los pagos se arman como postgres sobre las tablas, con sus triggers; la nota de
-- crédito, sin triggers. La configuración se cambia por la RPC, como el admin.
--
-- Decisiones del dueño (02/12): la venta a empleados (cliente de una ficha) no cuenta para las metas,
-- se haya pagado como se haya pagado; es configurable (politicas_comerciales.venta_empleados_cuenta_metas,
-- por defecto no); nada va hacia atrás (una meta cerrada o cumplida guarda su regla); la comisión no cambia.
--
-- Ana vende hoy: B1 $ 1.000 (10 u.) a C1 · B2 $ 500 (5 u.) a E1, empleado, en efectivo, con una NC de
-- $ 100 que resta de su meta de facturación · B3 $ 300 a E2, empleado, pagada con adelanto. Y el mes
-- pasado, B0 $ 200 a E3, otro empleado (meta cerrada M_old, objetivo $ 100).
-- Metas del mes: facturación $ 100.000, unidades del producto 1.000, cobertura 10, clientes nuevos 10,
-- M_c (facturación $ 1.000) y M_c2 (facturación $ 1.200).
-- 1 · Con la configuración en «no» (el default): facturación $ 1.000 (la NC de B2 sale con su boleta),
--     unidades 10, cobertura 1, nuevos 1; M_old $ 0; M_c $ 1.000 (cumplida); M_c2 $ 1.000.
-- 2 · El admin la pone en «sí»: facturación $ 1.400 (B3, con adelanto, sigue afuera), unidades 15,
--     cobertura 2, nuevos 2; M_old sigue en $ 0 y M_c en $ 1.000 (cerrada y cumplida: guardaron «no»);
--     M_c2 $ 1.500 (cumplida; la NC de B2 resta sólo de la meta de su foto).
-- 3 · La vuelve a «no»: facturación $ 1.000; M_c2 sigue en $ 1.500 (no se descumple).
-- 4 · La comisión no cambia: B1 + B2 comisionan $ 1.500 de base, B3 (adelanto) $ 0, con «no» y con «sí».
-- 5 · Lo que ve Ana: avance_metas_preventista.venta_mes = clientes $ 1.000, empleados $ 800, y
--     empleados_cuenta_metas sigue la configuración; Rendimiento (el admin): venta_empleados $ 800.
-- 7 · La foto inicial (NNN_a, _metas_congelar_venta_empleados): una meta que terminó ayer y no está
--     cumplida guarda la regla; una que termina hoy, no (sigue abierta).
-- 8 · M3: Bea, preventista sin metas en el mes, vende $ 400 a E1: su avance trae venta_mes igual.
-- 9 · M4: en la Red, con la sucursal 1 en «no» y otra en «sí», Rendimiento no dice ni «sí» ni «no»
--     (NULL: el front muestra «según la configuración de cada sucursal»).
-- 10 · D1: la venta a empleados es por la fecha de la boleta y el vínculo de ese día:
--     10a · E4, vinculado hace 5 días: una boleta de hace 8 días es a clientes; una de hace 3, a empleados.
--     10b · desvincular a E5 cierra el período hoy: hoy ya es a clientes, ayer era a empleados.
--     10c · cambiar el cliente de la ficha de E6 a E7: E6 hasta ayer, E7 desde hoy, un solo período abierto.
--     10e · borrar la ficha de E8 cierra hoy su período, que queda sin ficha.
--     10d · una meta cerrada de Cora (el mes pasado, $ 300 a X) no cambia cuando X se vincula hoy.
-- 6 · Permisos: la RPC es sólo del admin (el encargado y la preventista, 42501; NULL, 22023); la
--     columna no se lee por REST; politica_comercial_reservada la da al admin; la foto es de server.
-- M · Mutantes de _metas_logrado, de la RPC, de la foto inicial y del avance que tienen que hacer fallar
--     1 a 5 y 7 a 9.
--
-- Veredicto: 'ENSAYO OK' o 'ENSAYO FALLÓ …' con la lista de fallas, siempre como excepción.
--
--   docker exec -i <contenedor> psql -U postgres -d postgres -f - < scripts/test-ola3-metas-venta-empleados.sql

DO $ensayo$
DECLARE
  v_s1    bigint;
  v_ua    uuid;
  v_hoy   date := public._tablero_hoy();
  v_mes   date := date_trunc('month', public._tablero_hoy())::date;
  v_fin   date := (date_trunc('month', public._tablero_hoy()) + interval '1 month - 1 day')::date;
  v_ana   uuid;
  v_bea   uuid;
  v_enc   uuid;
  v_c1    bigint;
  v_e1    bigint;
  v_e2    bigint;
  v_e3    bigint;
  v_e4    bigint;
  v_e5    bigint;
  v_e6    bigint;
  v_e7    bigint;
  v_e8    bigint;
  v_x     bigint;
  v_cora  uuid;
  v_prod  bigint;
  v_b1    bigint;
  v_b2    bigint;
  v_b3    bigint;
  v_nc    bigint;
  v_m     bigint;
  r       record;
  v_def   text;
  v_f     text[];
  v_fallas text[] := '{}';
BEGIN
  SET LOCAL lock_timeout = '5s';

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
  PERFORM set_config('me.ua', v_ua::text, true);
  PERFORM set_config('me.s1', v_s1::text, true);

  -- ---------------------------------------------------------------- helpers -
  CREATE FUNCTION pg_temp.claims(p_uid uuid, p_suc bigint) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
  END $f$;

  CREATE FUNCTION pg_temp.como(p_sql text, p_uid uuid DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE
    v text;
  BEGIN
    PERFORM pg_temp.claims(COALESCE(p_uid, current_setting('me.ua')::uuid), current_setting('me.s1')::bigint);
    SET LOCAL ROLE authenticated;
    EXECUTE p_sql INTO v;
    RESET ROLE;
    RETURN v;
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RAISE;
  END $f$;

  CREATE FUNCTION pg_temp.falla(p_que text, p_sql text, p_espera text, p_uid uuid DEFAULT NULL) RETURNS text[] LANGUAGE plpgsql AS $f$
  BEGIN
    BEGIN
      PERFORM pg_temp.como(p_sql, p_uid);
    EXCEPTION WHEN OTHERS THEN
      IF position(p_espera IN SQLERRM) > 0 OR p_espera = SQLSTATE THEN
        RETURN '{}';
      END IF;
      RETURN ARRAY[format('%s: falló con otro mensaje: %s [%s] (esperado: %s)', p_que, SQLERRM, SQLSTATE, p_espera)];
    END;
    RETURN ARRAY[format('%s: anduvo y tenía que fallar', p_que)];
  END $f$;

  CREATE FUNCTION pg_temp.chk(p_ok boolean, p_que text) RETURNS text[] LANGUAGE sql AS $f$
    SELECT CASE WHEN p_ok IS TRUE THEN '{}'::text[] ELSE ARRAY[p_que] END;
  $f$;

  CREATE FUNCTION pg_temp.u(p_rol text, p_suc bigint) RETURNS uuid LANGUAGE plpgsql AS $f$
  DECLARE
    v uuid := gen_random_uuid();
  BEGIN
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'me-' || v || '@ensayo.invalid',
            jsonb_build_object('rol', p_rol, 'sucursal_id', p_suc), jsonb_build_object('nombre', 'ZZ me ' || p_rol), now(), now());
    RETURN v;
  END $f$;

  CREATE FUNCTION pg_temp.boleta(p_usr uuid, p_cli bigint, p_venta numeric, p_dia date) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE
    v bigint;
    v_suc bigint := current_setting('me.s1')::bigint;
  BEGIN
    PERFORM pg_temp.claims(current_setting('me.ua')::uuid, v_suc);
    INSERT INTO pedidos (cliente_id, sucursal_id, fecha, total, usuario_id, creado_por)
    VALUES (p_cli, v_suc, p_dia, 0, p_usr, p_usr) RETURNING id INTO v;
    INSERT INTO pedido_items (pedido_id, sucursal_id, producto_id, cantidad, precio_unitario, subtotal, costo_unitario_al_crear)
    VALUES (v, v_suc, current_setting('me.prod')::bigint, p_venta / 100, 100, p_venta, 60);
    UPDATE pedidos SET total = p_venta WHERE id = v;
    UPDATE pedidos SET estado = 'entregado', retiro_deposito = true,
                       fecha_entrega = (p_dia + time '12:00') AT TIME ZONE 'America/Argentina/Buenos_Aires'
     WHERE id = v;
    RETURN v;
  END $f$;

  CREATE FUNCTION pg_temp.logrado(p_meta text) RETURNS numeric LANGUAGE sql AS $f$
    SELECT logrado FROM public._metas_logrado(ARRAY[current_setting('me.' || p_meta)::bigint]);
  $f$;

  CREATE FUNCTION pg_temp.config(p_cuenta boolean) RETURNS void LANGUAGE sql AS $f$
    SELECT pg_temp.como(format('SELECT public.actualizar_venta_empleados_cuenta_metas(p_cuenta => %L)::text', p_cuenta))::void;
  $f$;

  CREATE FUNCTION pg_temp.comision() RETURNS numeric LANGUAGE sql AS $f$
    SELECT COALESCE(sum(l.base), 0) FROM public._comision_lineas(string_to_array(current_setting('me.boletas'), ',')::bigint[]) l;
  $f$;

  -- 1 a 5, de punta a punta (cambia la configuración): lo corre la migración y cada mutante, adentro
  -- de un bloque que se deshace.
  CREATE FUNCTION pg_temp.escenario() RETURNS text[] LANGUAGE plpgsql AS $f$
  DECLARE
    f   text[] := '{}';
    j   jsonb;
    x   jsonb;
    v_c numeric;
  BEGIN
    -- 7 · la foto inicial: lo que hace NNN_a, en un bloque que se deshace (las metas quedan sin foto).
    BEGIN
      PERFORM public._metas_congelar_venta_empleados(current_setting('me.s1')::bigint, true);
      f := f || pg_temp.chk(EXISTS (SELECT 1 FROM public.meta_venta_empleados_foto WHERE meta_id = current_setting('me.ayer')::bigint),
             '7 la meta que terminó ayer no guardó la regla');
      f := f || pg_temp.chk(NOT EXISTS (SELECT 1 FROM public.meta_venta_empleados_foto WHERE meta_id = current_setting('me.hoy')::bigint),
             '7 la meta que termina hoy (abierta, sin cumplir) guardó la regla');
      f := f || pg_temp.chk((SELECT cuenta FROM public.meta_venta_empleados_foto WHERE meta_id = current_setting('me.c')::bigint),
             '7 la meta cumplida no guardó la regla de antes («sí»)');
      RAISE EXCEPTION USING ERRCODE = 'P0097';
    EXCEPTION WHEN SQLSTATE 'P0097' THEN NULL;
    END;

    -- 10 · D1
    f := f || pg_temp.chk(NOT public._es_venta_a_empleado(current_setting('me.e4')::bigint, public._tablero_hoy() - 8)
                          AND public._es_venta_a_empleado(current_setting('me.e4')::bigint, public._tablero_hoy() - 3),
           '10a una boleta de antes de vincular es a empleados, o una de cuando estaba vinculado no');
    UPDATE empleados SET cliente_id = NULL WHERE cliente_id = current_setting('me.e5')::bigint;
    f := f || pg_temp.chk(NOT public._es_venta_a_empleado(current_setting('me.e5')::bigint, public._tablero_hoy())
                          AND public._es_venta_a_empleado(current_setting('me.e5')::bigint, public._tablero_hoy() - 1),
           '10b desvincular no cierra el período hoy');
    UPDATE empleados SET cliente_id = current_setting('me.e7')::bigint WHERE cliente_id = current_setting('me.e6')::bigint;
    f := f || pg_temp.chk(NOT public._es_venta_a_empleado(current_setting('me.e6')::bigint, public._tablero_hoy())
                          AND public._es_venta_a_empleado(current_setting('me.e6')::bigint, public._tablero_hoy() - 1)
                          AND public._es_venta_a_empleado(current_setting('me.e7')::bigint, public._tablero_hoy())
                          AND NOT public._es_venta_a_empleado(current_setting('me.e7')::bigint, public._tablero_hoy() - 1)
                          AND (SELECT count(*) FROM empleado_cliente_vinculos v
                                WHERE v.hasta IS NULL AND v.cliente_id IN (current_setting('me.e6')::bigint, current_setting('me.e7')::bigint)) = 1,
           '10c el cambio de cliente de la ficha no cierra el viejo hoy y abre el nuevo hoy');
    DELETE FROM empleados WHERE cliente_id = current_setting('me.e8')::bigint;
    f := f || pg_temp.chk(NOT public._es_venta_a_empleado(current_setting('me.e8')::bigint, public._tablero_hoy())
                          AND public._es_venta_a_empleado(current_setting('me.e8')::bigint, public._tablero_hoy() - 1)
                          AND EXISTS (SELECT 1 FROM empleado_cliente_vinculos v WHERE v.cliente_id = current_setting('me.e8')::bigint
                                         AND v.empleado_id IS NULL AND v.hasta = public._tablero_hoy()),
           '10e borrar la ficha no cerró hoy su período, o el período se fue con la ficha');
    f := f || pg_temp.chk(pg_temp.logrado('cora') = 300, format('10d la meta de Cora antes de vincular a X: %s y no 300', pg_temp.logrado('cora')));
    UPDATE empleados SET cliente_id = current_setting('me.x')::bigint WHERE nombre = 'ZZ me empleado X';
    f := f || pg_temp.chk(pg_temp.logrado('cora') = 300,
           format('10d la meta cerrada de Cora cambió al vincular a X hoy: %s y no 300', pg_temp.logrado('cora')));

    -- 8 · M3: sin metas en el mes, el avance trae la venta igual.
    j := pg_temp.como('SELECT public.avance_metas_preventista()::text', current_setting('me.bea')::uuid)::jsonb;
    f := f || pg_temp.chk(jsonb_array_length(j->'metas') = 0 AND (j->'venta_mes'->>'empleados')::numeric = 400
                          AND (j->'venta_mes'->>'clientes')::numeric = 0,
           format('8 el avance de Bea, sin metas: %s', j->'venta_mes'));

    -- 9 · M4: la Red con dos configuraciones distintas.
    INSERT INTO politicas_comerciales (sucursal_id, venta_empleados_cuenta_metas)
    SELECT s.id, true FROM sucursales s WHERE s.activa AND s.id <> current_setting('me.s1')::bigint
    ON CONFLICT (sucursal_id) DO UPDATE SET venta_empleados_cuenta_metas = true;
    j := pg_temp.como('SELECT public.rendimiento_preventistas(NULL, NULL)::text')::jsonb;
    f := f || pg_temp.chk(j ? 'venta_empleados_cuenta_metas' AND j->'venta_empleados_cuenta_metas' = 'null'::jsonb,
           format('9 en la Red con configuraciones distintas, Rendimiento dice %s y no null', j->'venta_empleados_cuenta_metas'));
    UPDATE politicas_comerciales SET venta_empleados_cuenta_metas = false
     WHERE sucursal_id <> current_setting('me.s1')::bigint;

    -- 1 · «no» (el default)
    f := f || pg_temp.chk(pg_temp.logrado('fac') = 1000, format('1 facturación con «no»: %s y no 1000', pg_temp.logrado('fac')));
    f := f || pg_temp.chk(pg_temp.logrado('uni') = 10, format('1 unidades con «no»: %s y no 10', pg_temp.logrado('uni')));
    f := f || pg_temp.chk(pg_temp.logrado('cob') = 1, format('1 cobertura con «no»: %s y no 1', pg_temp.logrado('cob')));
    f := f || pg_temp.chk(pg_temp.logrado('nue') = 1, format('1 clientes nuevos con «no»: %s y no 1', pg_temp.logrado('nue')));
    f := f || pg_temp.chk(pg_temp.logrado('old') = 0, format('1 la meta del mes pasado con «no»: %s y no 0', pg_temp.logrado('old')));
    f := f || pg_temp.chk(pg_temp.logrado('c') = 1000 AND pg_temp.logrado('c2') = 1000,
           format('1 M_c y M_c2 con «no»: %s y %s, no 1000 y 1000', pg_temp.logrado('c'), pg_temp.logrado('c2')));
    v_c := pg_temp.comision();
    f := f || pg_temp.chk(v_c = 1500, format('4 la base de comisión con «no» es %s y no 1500', v_c));
    j := pg_temp.como('SELECT public.avance_metas_preventista()::text', current_setting('me.ana')::uuid)::jsonb;
    f := f || pg_temp.chk((j->'venta_mes'->>'clientes')::numeric = 1000 AND (j->'venta_mes'->>'empleados')::numeric = 800
                          AND (j->'venta_mes'->>'empleados_cuenta_metas')::boolean = false,
           format('5 el avance de Ana con «no»: %s', j->'venta_mes'));
    j := pg_temp.como(format('SELECT public.rendimiento_preventistas(%s, NULL)::text', current_setting('me.s1')))::jsonb;
    SELECT e INTO x FROM jsonb_array_elements(j->'preventistas') e WHERE e->>'preventista_id' = current_setting('me.ana');
    f := f || pg_temp.chk((x->>'venta')::numeric = 1800 AND (x->>'venta_empleados')::numeric = 800
                          AND (j->>'venta_empleados_cuenta_metas')::boolean = false,
           format('5 Rendimiento de Ana con «no»: venta %s, empleados %s, cuenta %s', x->>'venta', x->>'venta_empleados',
                  j->>'venta_empleados_cuenta_metas'));

    -- 2 · «sí»
    PERFORM pg_temp.config(true);
    f := f || pg_temp.chk(pg_temp.logrado('fac') = 1400, format('2 facturación con «sí»: %s y no 1400', pg_temp.logrado('fac')));
    f := f || pg_temp.chk(pg_temp.logrado('uni') = 15, format('2 unidades con «sí»: %s y no 15', pg_temp.logrado('uni')));
    f := f || pg_temp.chk(pg_temp.logrado('cob') = 2, format('2 cobertura con «sí»: %s y no 2', pg_temp.logrado('cob')));
    f := f || pg_temp.chk(pg_temp.logrado('nue') = 2, format('2 clientes nuevos con «sí»: %s y no 2', pg_temp.logrado('nue')));
    f := f || pg_temp.chk(pg_temp.logrado('old') = 0, format('2 la meta cerrada con «sí»: %s y no 0 (fue hacia atrás)', pg_temp.logrado('old')));
    f := f || pg_temp.chk(pg_temp.logrado('c') = 1000, format('2 la meta cumplida con «sí»: %s y no 1000 (fue hacia atrás)', pg_temp.logrado('c')));
    f := f || pg_temp.chk(pg_temp.logrado('c2') = 1500, format('2 M_c2 con «sí»: %s y no 1500', pg_temp.logrado('c2')));
    v_c := pg_temp.comision();
    f := f || pg_temp.chk(v_c = 1500, format('4 la base de comisión con «sí» es %s y no 1500', v_c));
    j := pg_temp.como('SELECT public.avance_metas_preventista()::text', current_setting('me.ana')::uuid)::jsonb;
    f := f || pg_temp.chk((j->'venta_mes'->>'empleados_cuenta_metas')::boolean = true,
           format('5 el avance de Ana con «sí» no lo dice: %s', j->'venta_mes'));

    -- 3 · otra vez «no»
    PERFORM pg_temp.config(false);
    f := f || pg_temp.chk(pg_temp.logrado('fac') = 1000, format('3 facturación otra vez con «no»: %s y no 1000', pg_temp.logrado('fac')));
    f := f || pg_temp.chk(pg_temp.logrado('c2') = 1500, format('3 M_c2, cumplida con «sí», con «no» da %s y no 1500 (se descumplió)', pg_temp.logrado('c2')));
    RETURN f;
  EXCEPTION WHEN OTHERS THEN
    RETURN f || format('error en el escenario: %s', SQLERRM);
  END $f$;

  -- El escenario sin dejar rastro: los cambios de configuración y las fotos se deshacen.
  CREATE FUNCTION pg_temp.correr() RETURNS text[] LANGUAGE plpgsql AS $f$
  DECLARE
    f text[];
  BEGIN
    BEGIN
      f := pg_temp.escenario();
      RAISE EXCEPTION USING ERRCODE = 'P0099';
    EXCEPTION WHEN SQLSTATE 'P0099' THEN
      NULL;
    END;
    RETURN f;
  END $f$;

  -- ---------------------------------------------------------------- datos ---
  PERFORM pg_temp.claims(v_ua, v_s1);
  v_ana := pg_temp.u('preventista', v_s1);
  v_bea := pg_temp.u('preventista', v_s1);
  v_cora := pg_temp.u('preventista', v_s1);
  PERFORM set_config('me.bea', v_bea::text, true);
  v_enc := pg_temp.u('encargado', v_s1);
  PERFORM set_config('me.ana', v_ana::text, true);
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES
    ('ZZ me C1', 'ZZ me C1', 'Ensayo me 1', v_s1) RETURNING id INTO v_c1;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES
    ('ZZ me E1', 'ZZ me E1', 'Ensayo me e1', v_s1) RETURNING id INTO v_e1;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES
    ('ZZ me E2', 'ZZ me E2', 'Ensayo me e2', v_s1) RETURNING id INTO v_e2;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES
    ('ZZ me E3', 'ZZ me E3', 'Ensayo me e3', v_s1) RETURNING id INTO v_e3;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES ('ZZ me producto', 100, 100000, 60, v_s1) RETURNING id INTO v_prod;
  PERFORM set_config('me.prod', v_prod::text, true);
  INSERT INTO empleados (sucursal_id, nombre, puesto, cliente_id, creado_por) VALUES
    (v_s1, 'ZZ me empleado 1', 'deposito', v_e1, v_ua),
    (v_s1, 'ZZ me empleado 2', 'deposito', v_e2, v_ua),
    (v_s1, 'ZZ me empleado 3', 'deposito', v_e3, v_ua);
  -- D1: el trigger los vincula desde hoy; B0 es del mes pasado, así que el vínculo arranca antes.
  UPDATE empleado_cliente_vinculos SET desde = v_mes - 40 WHERE cliente_id IN (v_e1, v_e2, v_e3);
  -- 10 · D1: más clientes y fichas.
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES
    ('ZZ me E4', 'ZZ me E4', 'Ensayo me e4', v_s1) RETURNING id INTO v_e4;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES
    ('ZZ me E5', 'ZZ me E5', 'Ensayo me e5', v_s1) RETURNING id INTO v_e5;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES
    ('ZZ me E6', 'ZZ me E6', 'Ensayo me e6', v_s1) RETURNING id INTO v_e6;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES
    ('ZZ me E7', 'ZZ me E7', 'Ensayo me e7', v_s1) RETURNING id INTO v_e7;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES
    ('ZZ me X', 'ZZ me X', 'Ensayo me x', v_s1) RETURNING id INTO v_x;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES
    ('ZZ me E8', 'ZZ me E8', 'Ensayo me e8', v_s1) RETURNING id INTO v_e8;
  INSERT INTO empleados (sucursal_id, nombre, puesto, cliente_id, creado_por) VALUES
    (v_s1, 'ZZ me empleado 4', 'deposito', v_e4, v_ua),
    (v_s1, 'ZZ me empleado 5', 'deposito', v_e5, v_ua),
    (v_s1, 'ZZ me empleado 6', 'deposito', v_e6, v_ua),
    (v_s1, 'ZZ me empleado 8', 'deposito', v_e8, v_ua);
  INSERT INTO empleados (sucursal_id, nombre, puesto, cliente_id, creado_por) VALUES
    (v_s1, 'ZZ me empleado X', 'deposito', NULL, v_ua);
  UPDATE empleado_cliente_vinculos SET desde = v_hoy - 5 WHERE cliente_id = v_e4;
  UPDATE empleado_cliente_vinculos SET desde = v_hoy - 30 WHERE cliente_id IN (v_e5, v_e6, v_e8);
  PERFORM set_config('me.e8', v_e8::text, true);
  PERFORM set_config('me.e4', v_e4::text, true);
  PERFORM set_config('me.e5', v_e5::text, true);
  PERFORM set_config('me.e6', v_e6::text, true);
  PERFORM set_config('me.e7', v_e7::text, true);
  PERFORM set_config('me.x', v_x::text, true);
  -- La política de la sucursal en el default («no»), aunque la base traiga otra cosa.
  UPDATE politicas_comerciales SET venta_empleados_cuenta_metas = false WHERE sucursal_id = v_s1;

  -- Las metas de Ana: las del mes, dos más con otro período que incluye hoy (una por período y tipo) y
  -- una del mes pasado, cerrada.
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo, usuario_id)
  VALUES (v_s1, v_ana, v_mes, v_fin, 'facturacion', 100000, v_ua) RETURNING id INTO v_m;
  PERFORM set_config('me.fac', v_m::text, true);
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo, usuario_id, producto_ids)
  VALUES (v_s1, v_ana, v_mes, v_fin, 'unidades', 1000, v_ua, ARRAY[v_prod]) RETURNING id INTO v_m;
  PERFORM set_config('me.uni', v_m::text, true);
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo, usuario_id)
  VALUES (v_s1, v_ana, v_mes, v_fin, 'cobertura', 10, v_ua) RETURNING id INTO v_m;
  PERFORM set_config('me.cob', v_m::text, true);
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo, usuario_id)
  VALUES (v_s1, v_ana, v_mes, v_fin, 'clientes_nuevos', 10, v_ua) RETURNING id INTO v_m;
  PERFORM set_config('me.nue', v_m::text, true);
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo, usuario_id)
  VALUES (v_s1, v_ana, v_mes - 1, v_fin, 'facturacion', 1000, v_ua) RETURNING id INTO v_m;
  PERFORM set_config('me.c', v_m::text, true);
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo, usuario_id)
  VALUES (v_s1, v_ana, v_mes - 2, v_fin, 'facturacion', 1200, v_ua) RETURNING id INTO v_m;
  PERFORM set_config('me.c2', v_m::text, true);
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo, usuario_id)
  VALUES (v_s1, v_ana, (v_mes - interval '1 month')::date, v_mes - 1, 'facturacion', 100, v_ua) RETURNING id INTO v_m;
  PERFORM set_config('me.old', v_m::text, true);
  -- 10d · la meta cerrada de Cora.
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo, usuario_id)
  VALUES (v_s1, v_cora, (v_mes - interval '1 month')::date, v_mes - 1, 'facturacion', 100, v_ua) RETURNING id INTO v_m;
  PERFORM set_config('me.cora', v_m::text, true);
  -- Para la foto inicial (7): una que terminó ayer y una que termina hoy, lejos de cumplirse.
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo, usuario_id)
  VALUES (v_s1, v_ana, v_hoy - 10, v_hoy - 1, 'facturacion', 1000000, v_ua) RETURNING id INTO v_m;
  PERFORM set_config('me.ayer', v_m::text, true);
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo, usuario_id)
  VALUES (v_s1, v_ana, v_hoy - 10, v_hoy, 'facturacion', 1000000, v_ua) RETURNING id INTO v_m;
  PERFORM set_config('me.hoy', v_m::text, true);

  PERFORM pg_temp.boleta(v_ana, v_e3, 200, v_mes - 5);                          -- B0, el mes pasado
  v_b1 := pg_temp.boleta(v_ana, v_c1, 1000, v_hoy);                              -- B1
  v_b2 := pg_temp.boleta(v_ana, v_e1, 500, v_hoy);                               -- B2, efectivo
  v_b3 := pg_temp.boleta(v_ana, v_e2, 300, v_hoy);                               -- B3, con adelanto
  PERFORM pg_temp.boleta(v_bea, v_e1, 400, v_hoy);                               -- Bea, sin metas
  PERFORM pg_temp.boleta(v_cora, v_x, 300, v_mes - 5);                           -- Cora, el mes pasado, a X
  PERFORM set_config('me.boletas', format('%s,%s,%s', v_b1, v_b2, v_b3), true);
  PERFORM pg_temp.claims(v_ua, v_s1);
  INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id)
  VALUES (v_e2, v_b3, 300, 'adelanto_sueldo', v_hoy, v_ua, v_s1);
  -- B2: una NC de $ 100 que resta de la meta de facturación (su foto).
  SET LOCAL session_replication_role = replica;
  INSERT INTO notas_credito_venta (sucursal_id, cliente_id, pedido_id, fecha, motivo, total, neto, iva, usuario_id)
  VALUES (v_s1, v_e1, v_b2, v_hoy, 'otro', 100, 100, 0, v_ua) RETURNING id INTO v_nc;
  INSERT INTO nota_credito_venta_items (nota_credito_id, sucursal_id, producto_id, cantidad, precio_unitario, subtotal)
  VALUES (v_nc, v_s1, v_prod, 1, 100, 100);
  INSERT INTO nota_credito_venta_metas (nota_credito_id, meta_id) VALUES (v_nc, current_setting('me.fac')::bigint);
  SET LOCAL session_replication_role = origin;

  -- ============================================================ 1 a 5 ===
  v_fallas := v_fallas || pg_temp.correr();

  -- ================================================== 6 · permisos ===
  BEGIN
    v_fallas := v_fallas || pg_temp.falla('6 el encargado cambia la configuración',
                  'SELECT public.actualizar_venta_empleados_cuenta_metas(p_cuenta => true)::text', '42501', v_enc);
    v_fallas := v_fallas || pg_temp.falla('6 la preventista cambia la configuración',
                  'SELECT public.actualizar_venta_empleados_cuenta_metas(p_cuenta => true)::text', '42501', v_ana);
    v_fallas := v_fallas || pg_temp.falla('6 la configuración en NULL',
                  'SELECT public.actualizar_venta_empleados_cuenta_metas(p_cuenta => NULL)::text', '22023');
    v_fallas := v_fallas || pg_temp.chk(
      NOT has_column_privilege('authenticated', 'public.politicas_comerciales', 'venta_empleados_cuenta_metas', 'SELECT')
      AND NOT has_column_privilege('anon', 'public.politicas_comerciales', 'venta_empleados_cuenta_metas', 'SELECT'),
      '6 venta_empleados_cuenta_metas se lee por REST (es reservada)');
    v_fallas := v_fallas || pg_temp.chk(
      pg_temp.como('SELECT venta_empleados_cuenta_metas::text FROM public.politica_comercial_reservada()') = 'false',
      '6 politica_comercial_reservada no le da la configuración al admin');
    v_fallas := v_fallas || pg_temp.chk(
      NOT has_table_privilege('authenticated', 'public.meta_venta_empleados_foto', 'SELECT')
      AND NOT has_table_privilege('authenticated', 'public.meta_venta_empleados_foto', 'INSERT')
      AND NOT has_function_privilege('authenticated', 'public._metas_congelar_venta_empleados(bigint,boolean)', 'EXECUTE')
      AND NOT has_function_privilege('authenticated', 'public._venta_empleados_cuenta_metas(bigint[])', 'EXECUTE')
      AND NOT has_function_privilege('anon', 'public.actualizar_venta_empleados_cuenta_metas(boolean)', 'EXECUTE'),
      '6 la foto o sus funciones de server son alcanzables por la API');
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('6 · error: %s', SQLERRM);
  END;

  -- ============================================================ M · mutantes ===
  IF cardinality(v_fallas) = 0 THEN
    FOR r IN SELECT * FROM (VALUES
      ('las metas cuentan siempre la venta a empleados', 'public._metas_logrado(bigint[])',
       $m$AND (m.cuenta_empleados OR NOT it.interno)$m$, $m$AND true$m$),
      ('la NC de una boleta a un empleado resta sin su boleta', 'public._metas_logrado(bigint[])',
       $m$AND (m.cuenta_empleados OR NOT public._es_venta_a_empleado(bol.cliente_id$m$, $m$AND (true OR NOT public._es_venta_a_empleado(bol.cliente_id$m$),
      ('la cobertura cuenta a los empleados', 'public._metas_logrado(bigint[])',
       $m$AND (m.cuenta_empleados OR NOT ped.interno)$m$, $m$AND true$m$),
      ('un empleado es cliente nuevo', 'public._metas_logrado(bigint[])',
       $m$AND (m.cuenta_empleados OR NOT public._es_venta_a_empleado(pp.cliente_id$m$, $m$AND (true OR NOT public._es_venta_a_empleado(pp.cliente_id$m$),
      ('la foto no cuenta', 'public._metas_logrado(bigint[])',
       $m$COALESCE(f.cuenta, pc.venta_empleados_cuenta_metas, false)$m$, $m$COALESCE(pc.venta_empleados_cuenta_metas, false)$m$),
      ('lo pagado con adelanto cuenta con «sí»', 'public._metas_logrado(bigint[])',
       E'       AND p.id NOT IN (SELECT con_adelanto.pedido_id FROM con_adelanto)\n  ),\n  -- Los renglones',
       E'  ),\n  -- Los renglones'),
      ('cambiar la configuración no guarda la foto', 'public.actualizar_venta_empleados_cuenta_metas(boolean)',
       $m$PERFORM public._metas_congelar_venta_empleados(v_sucursal, NOT p_cuenta);$m$, $m$NULL;$m$),
      ('la venta del avance no separa a los empleados', 'public.avance_metas_preventista(uuid,date)',
       $m$'empleados', COALESCE(SUM(x.monto) FILTER (WHERE x.interno), 0)$m$, $m$'empleados', 0::numeric$m$),
      ('la boleta de antes de vincular es a empleados', 'public._es_venta_a_empleado(bigint,date)',
       $m$AND p_fecha >= v.desde$m$, $m$AND true$m$),
      ('lo de después de desvincular es a empleados', 'public._es_venta_a_empleado(bigint,date)',
       $m$AND (v.hasta IS NULL OR p_fecha < v.hasta)$m$, $m$AND true$m$),
      ('desvincular no cierra el período', 'public._empleados_vinculo_cliente()',
       $m$SET hasta = GREATEST(desde, v_hoy)$m$, $m$SET hasta = NULL$m$),
      ('borrar la ficha no cierra el período', 'public._empleados_vinculo_cliente()',
       $m$SET hasta = GREATEST(desde, v_hoy)  -- se borra la ficha$m$, $m$SET hasta = hasta$m$),
      ('la foto inicial congela la meta que termina hoy', 'public._metas_congelar_venta_empleados(bigint,boolean)',
       $m$m.periodo_fin < public._tablero_hoy()$m$, $m$m.periodo_fin <= public._tablero_hoy()$m$),
      ('el avance sin metas no trae la venta', 'public.avance_metas_preventista(uuid,date)',
       E'RETURN jsonb_build_object(\n      ''venta_mes'', v_venta_mes,', E'RETURN jsonb_build_object('),
      ('la Red usa bool_and', 'public._venta_empleados_cuenta_metas(bigint[])',
       $m$WHEN count(DISTINCT COALESCE(pc.venta_empleados_cuenta_metas, false)) > 1 THEN NULL$m$, $m$WHEN false THEN NULL$m$)
    ) AS m(que, fn, viejo, nuevo)
    LOOP
      v_def := pg_get_functiondef(r.fn::regprocedure);
      IF position(r.viejo IN v_def) = 0 THEN
        v_fallas := v_fallas || format('M «%s»: el ancla no está en %s', r.que, r.fn);
        CONTINUE;
      END IF;
      EXECUTE replace(v_def, r.viejo, r.nuevo);
      v_f := pg_temp.correr();
      IF cardinality(v_f) = 0 THEN
        v_fallas := v_fallas || format('M el mutante «%s» pasa: el ensayo no muerde', r.que);
      END IF;
      EXECUTE v_def;
    END LOOP;
    IF cardinality(pg_temp.correr()) <> 0 THEN
      v_fallas := v_fallas || 'M después de los mutantes, las funciones no volvieron a las originales'::text;
    END IF;
  END IF;

  IF cardinality(v_fallas) = 0 THEN
    RAISE EXCEPTION 'ENSAYO OK · metas y venta a empleados (#1727): 1 a 10 y 15 mutantes que muerden';
  END IF;
  RAISE EXCEPTION 'ENSAYO FALLÓ · %', array_to_string(v_fallas, ' | ');
END
$ensayo$;
