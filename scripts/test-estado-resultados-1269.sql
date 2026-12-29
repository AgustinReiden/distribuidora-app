-- Ensayo de la migración 594_estado_resultados_1269 (#1269): el estado de resultados mensual.
--
-- Corre sobre la base local de CI SIN dejar rastro: un único DO que termina SIEMPRE en RAISE
-- EXCEPTION, así que todo lo que escribe se deshace.
--
--   'ENSAYO OK …'    -> todas las aserciones pasaron.
--   'ENSAYO FALLÓ …' -> lista de lo que no se cumplió.
--
-- Antes de la migración FALLA (estado_resultados no existe); después, pasa.
--
-- Arma sus datos en un mes viejo (junio de 2021, y mayo como mes anterior) para no mezclarse con
-- nada: dos ventas (Tucumán 10.000 y Taco Pozo 5.000, a costo 60 %), gastos propios y compartidos,
-- el pago real de ingresos brutos de Taco Pozo, y liquidaciones con sueldo y comisión. Las RPCs
-- se llaman como el front (pg_temp.como, un admin de las dos sucursales).
--
--   E1  la contribución es la del gerencial: margen_neto − mermas − comisión de calcular_comisiones,
--       en cada sucursal, en la Red y en los dos meses; y el margen cierra con sus renglones
--   E2  la venta de cada sucursal es la del gerencial (_eerr_venta_sucursales), y la Red la suma
--   E3  lo compartido va con el reparto GUARDADO (decisión del dueño del 10/12), no con la venta:
--       el del gasto (1.000,01 al 70/30 → 700,01 y 300,00; la cuota de 100 al 33,33/66,67) y el
--       del empleado de las dos vigente en el mes (50/50 desde siempre, 80/20 desde junio: mayo
--       15.000/15.000 y junio 24.000/6.000). Cada renglón suma sus partes al centavo (10,01 en
--       iguales → 5,00 y 5,01: la diferencia la absorbe la de menor id), las dos sucursales suman
--       la Red, y lo cargado antes de la migración quedó en partes iguales. Las RPCs:
--       guardar_gasto guarda el reparto (iguales si no viene, conserva el suyo en una edición, lo
--       borra al dejar de ser compartido, rechaza lo que no suma 100 o trae NaN); guardar_empleado
--       cambia el % desde el mes en curso sin tocar los anteriores y no pisa una ficha que otro
--       guardó (updated_at_esperado); y las tablas no aceptan un compartido sin reparto
--   E4  Personal es sólo el sueldo: la comisión liquidada no entra, y el sueldo de «las dos» va a
--       lo compartido
--   E5  ingresos brutos: alícuota × venta, y 0 en la sucursal que cargó el pago real
--   E6  el resultado y la ganancia cierran con sus renglones (con el IVA de las compras y el consumo
--       interno, que se prueban en test-estado-resultados-iva-y-consumo.sql), y la Red es la suma
--   E7  el aviso: el rubro con gasto el mes anterior y no en éste, y el empleado sin sueldo
--   E8  permisos: sólo admin, sólo sus sucursales, ni un mes futuro; nadie ve la venta de la otra
--       sucursal en lo compartido, y el admin de una sola no ve el nombre del empleado de las dos;
--       la alícuota es reservada y la cambia sólo el admin, sin NaN ni fuera de rango

DO $ensayo$
DECLARE
  v_fallas text[] := '{}';
  v_m      date := DATE '2021-06-01';
  v_a      date := DATE '2021-05-01';
  v_ad     uuid;   -- admin de las dos
  v_a1     uuid;   -- admin sólo de Tucumán
  v_en     uuid;   -- encargado de Tucumán
  v_pr1    uuid;
  v_pr2    uuid;
  c1 bigint; c2 bigint; p1 bigint; p2 bigint;
  v_ped    bigint;
  v_r_iibb bigint;
  v_r_alq  bigint;
  v_r_luz  bigint;
  v_r_hon  bigint;
  v_e1     bigint;
  v_e2     bigint;
  v_liq    bigint;
  r1 jsonb; r2 jsonb; rr jsonb; x jsonb;
  v_suc    text;
  v_per    text;
  v_g      jsonb;
  v_com    jsonb;
  v_j      jsonb;
  v_n      numeric;
  v_act    bigint[];
  v_max_g  bigint;   -- lo cargado antes del ensayo: quedó en partes iguales
  v_max_e  bigint;
  v_e3     bigint;
  v_gid    bigint;
  v_upd    timestamptz;
  v_mes_hoy date := date_trunc('month', public._tablero_hoy()::timestamp)::date;
BEGIN
  IF to_regprocedure('public.estado_resultados(bigint,date)') IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · no existe estado_resultados (falta la migración 594_estado_resultados_1269)';
  END IF;

  -- -------------------------------------------------------------------------
  -- Ayudantes
  -- -------------------------------------------------------------------------
  CREATE FUNCTION pg_temp.como(p_user uuid, p_suc bigint, p_sql text)
  RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
    SET LOCAL ROLE authenticated;
    EXECUTE p_sql INTO v;
    RESET ROLE;
    RETURN v;
  END $f$;

  CREATE FUNCTION pg_temp.estado(p_user uuid, p_suc bigint, p_sql text)
  RETURNS text LANGUAGE plpgsql AS $f$
  BEGIN
    BEGIN
      PERFORM pg_temp.como(p_user, p_suc, p_sql);
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      RETURN SQLSTATE;
    END;
    RETURN 'OK';
  END $f$;

  -- Los triggers diferidos del reparto, como al COMMIT de una llamada de la app: con el rol
  -- authenticated (el COMMIT corre con el rol de la sesión, no con el de la RPC).
  CREATE FUNCTION pg_temp.confirmar(p_user uuid, p_suc bigint)
  RETURNS text LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', p_suc::text)::text, true);
    SET LOCAL ROLE authenticated;
    BEGIN
      SET CONSTRAINTS ALL IMMEDIATE;
      SET CONSTRAINTS ALL DEFERRED;
    EXCEPTION WHEN OTHERS THEN
      RESET ROLE;
      SET CONSTRAINTS ALL DEFERRED;
      RETURN SQLERRM;
    END;
    RESET ROLE;
    RETURN 'OK';
  END $f$;

  CREATE FUNCTION pg_temp.chk(p_ok boolean, p_que text)
  RETURNS text[] LANGUAGE sql AS $f$
    SELECT CASE WHEN p_ok IS TRUE THEN '{}'::text[] ELSE ARRAY[p_que] END;
  $f$;

  CREATE FUNCTION pg_temp.er(p_user uuid, p_suc bigint, p_mes date)
  RETURNS jsonb LANGUAGE sql AS $f$
    SELECT pg_temp.como(p_user, COALESCE(p_suc, 1),
             format('SELECT public.estado_resultados(%s, %L::date)::text', COALESCE(p_suc::text, 'NULL'), p_mes))::jsonb;
  $f$;

  CREATE FUNCTION pg_temp.u(p_rol text, p_suc bigint)
  RETURNS uuid LANGUAGE plpgsql AS $f$
  DECLARE v uuid := gen_random_uuid();
  BEGIN
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'eerr-' || v || '@ensayo.invalid',
            jsonb_build_object('rol', p_rol, 'sucursal_id', p_suc), '{}', now(), now());
    RETURN v;
  END $f$;

  -- Un pedido de p_monto (p_monto/100 u. a $ 100, costo 60), entregado ese día.
  CREATE FUNCTION pg_temp.ped(p_usr uuid, p_cli bigint, p_prod bigint, p_dia date, p_monto numeric)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v_suc bigint; v_id bigint;
  BEGIN
    SELECT sucursal_id INTO v_suc FROM clientes WHERE id = p_cli;
    INSERT INTO pedidos (cliente_id, sucursal_id, fecha, total, usuario_id, creado_por)
    VALUES (p_cli, v_suc, p_dia, 0, p_usr, p_usr) RETURNING id INTO v_id;
    INSERT INTO pedido_items (pedido_id, sucursal_id, producto_id, cantidad, precio_unitario, subtotal, costo_unitario_al_crear)
    VALUES (v_id, v_suc, p_prod, (p_monto / 100)::int, 100, p_monto, 60);
    UPDATE pedidos SET total = total + p_monto WHERE id = v_id;
    UPDATE pedidos SET estado = 'entregado', retiro_deposito = true,
                       fecha_entrega = (p_dia + time '12:00') AT TIME ZONE 'America/Argentina/Buenos_Aires'
     WHERE id = v_id;
    RETURN v_id;
  END $f$;

  -- Un gasto como lo deja _guardar_gasto (ninguno: el costo es el total; neto, costo y mes_fin son
  -- generados). En un mes viejo: la RPC no acepta una fecha de hace más de 60 días. El compartido
  -- lleva su reparto (p_reparto, o partes iguales entre las activas, como el alta sin reparto).
  CREATE FUNCTION pg_temp.gasto(p_suc bigint, p_comp boolean, p_rubro bigint, p_mes date, p_monto numeric,
                                p_meses int DEFAULT 1, p_obs text DEFAULT NULL, p_reparto jsonb DEFAULT NULL)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v_id bigint;
  BEGIN
    INSERT INTO gastos (sucursal_id, compartido, fecha, rubro_id, monto_total, comprobante,
                        mes_imputado, repartir_meses, origen_pago, observacion, creado_por)
    VALUES (p_suc, p_comp, p_mes + 9, p_rubro, p_monto, 'ninguno',
            p_mes, p_meses, 'oficina',
            COALESCE(p_obs, 'ensayo 1269'), current_setting('eerr.ad')::uuid)
    RETURNING id INTO v_id;
    -- El compartido nace en iguales (trg_gastos_reparto_sembrar); con p_reparto, se cambia como
    -- lo deja _guardar_gasto al editarlo.
    IF p_comp AND p_reparto IS NOT NULL THEN
      DELETE FROM gasto_repartos WHERE gasto_id = v_id;
      INSERT INTO gasto_repartos (gasto_id, sucursal_id, porcentaje)
      SELECT v_id, (x->>'sucursal_id')::bigint, (x->>'porcentaje')::numeric FROM jsonb_array_elements(p_reparto) x;
    END IF;
    RETURN v_id;
  END $f$;

  CREATE FUNCTION pg_temp.rep(p_pct1 numeric, p_pct2 numeric)
  RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_array(jsonb_build_object('sucursal_id', 1, 'porcentaje', p_pct1),
                             jsonb_build_object('sucursal_id', 2, 'porcentaje', p_pct2));
  $f$;

  -- Un empleado; el de las dos nace con su reparto en partes iguales desde siempre
  -- (trg_empleados_reparto_sembrar).
  CREATE FUNCTION pg_temp.empleado(p_suc bigint, p_dos boolean)
  RETURNS bigint LANGUAGE sql AS $f$
    INSERT INTO empleados (sucursal_id, de_las_dos, nombre, puesto, creado_por)
    VALUES (p_suc, p_dos, 'ZZ eerr ' || gen_random_uuid(), 'preventista', current_setting('eerr.ad')::uuid)
    RETURNING id;
  $f$;

  -- Una liquidación de p_desde a p_hasta con su sueldo.
  CREATE FUNCTION pg_temp.liq(p_emp bigint, p_desde date, p_hasta date, p_sueldo numeric)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v_id bigint; v_suc bigint; v_dos boolean;
  BEGIN
    SELECT sucursal_id, de_las_dos INTO v_suc, v_dos FROM empleados WHERE id = p_emp;
    INSERT INTO empleado_liquidaciones (empleado_id, desde, hasta, frecuencia, sucursal_al_liquidar, de_las_dos,
                                        saldo_anterior, a_pagar, pagado, fecha_pago, creado_por)
    VALUES (p_emp, p_desde, p_hasta, 'mensual', v_suc, v_dos, 0, p_sueldo, 0, p_hasta,
            current_setting('eerr.ad')::uuid)
    RETURNING id INTO v_id;
    INSERT INTO empleado_liquidacion_conceptos (liquidacion_id, concepto, monto) VALUES (v_id, 'sueldo', p_sueldo);
    RETURN v_id;
  END $f$;

  -- -------------------------------------------------------------------------
  -- Datos
  -- -------------------------------------------------------------------------
  SELECT COALESCE(max(id), 0) INTO v_max_g FROM gastos;
  SELECT COALESCE(max(id), 0) INTO v_max_e FROM empleados;
  SELECT p.id INTO v_ad FROM perfiles p
   WHERE p.rol = 'admin' AND p.activo
     AND (SELECT array_agg(us.sucursal_id ORDER BY us.sucursal_id) FROM usuario_sucursales us WHERE us.usuario_id = p.id)
         @> ARRAY[1, 2]::bigint[]
   LIMIT 1;
  IF v_ad IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · no hay un admin activo de las sucursales 1 y 2 (la semilla de docker-local)';
  END IF;
  PERFORM set_config('eerr.ad', v_ad::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_ad, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.headers', json_build_object('x-sucursal-id', '1')::text, true);

  v_a1  := pg_temp.u('admin', 1);
  v_en  := pg_temp.u('encargado', 1);
  v_pr1 := pg_temp.u('preventista', 1);
  v_pr2 := pg_temp.u('preventista', 2);

  SELECT id INTO c1 FROM clientes WHERE sucursal_id = 1 AND activo ORDER BY id LIMIT 1;
  SELECT id INTO c2 FROM clientes WHERE sucursal_id = 2 AND activo ORDER BY id LIMIT 1;
  SELECT id INTO p1 FROM productos WHERE sucursal_id = 1 ORDER BY id LIMIT 1;
  SELECT id INTO p2 FROM productos WHERE sucursal_id = 2 ORDER BY id LIMIT 1;
  IF c1 IS NULL OR c2 IS NULL OR p1 IS NULL OR p2 IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · faltan clientes o productos de las sucursales 1 y 2 (semilla de ensayos)';
  END IF;
  -- El producto con stock de sobra para la venta (el ensayo no mira el stock).
  UPDATE productos SET stock = stock + 1000 WHERE id IN (p1, p2);

  v_ped := pg_temp.ped(v_pr1, c1, p1, v_m + 4, 10000);
  v_ped := pg_temp.ped(v_pr2, c2, p2, v_m + 6, 5000);
  -- El mes anterior también vende (Tucumán), para que la comparación tenga algo.
  v_ped := pg_temp.ped(v_pr1, c1, p1, v_a + 10, 4000);

  -- El rubro de ingresos brutos con su clave (la base de CI nace sin datos: la semilla lo crea
  -- después de las migraciones, sin clave).
  UPDATE gasto_rubros SET clave = 'ingresos_brutos'
   WHERE lower(btrim(nombre)) = 'ingresos brutos' AND clave IS NULL
     AND NOT EXISTS (SELECT 1 FROM gasto_rubros WHERE clave = 'ingresos_brutos');
  SELECT id INTO v_r_iibb FROM gasto_rubros WHERE clave = 'ingresos_brutos';
  IF v_r_iibb IS NULL THEN
    INSERT INTO gasto_rubros (nombre, grupo, clave) VALUES ('Ingresos brutos', 'impuestos', 'ingresos_brutos')
    RETURNING id INTO v_r_iibb;
  END IF;
  INSERT INTO gasto_rubros (nombre, grupo) VALUES ('ZZ eerr alquiler ' || gen_random_uuid(), 'inmueble') RETURNING id INTO v_r_alq;
  INSERT INTO gasto_rubros (nombre, grupo) VALUES ('ZZ eerr luz ' || gen_random_uuid(), 'inmueble') RETURNING id INTO v_r_luz;
  INSERT INTO gasto_rubros (nombre, grupo) VALUES ('ZZ eerr contador ' || gen_random_uuid(), 'administracion') RETURNING id INTO v_r_hon;

  PERFORM pg_temp.gasto(1, false, v_r_alq, v_a, 3000);
  PERFORM pg_temp.gasto(1, false, v_r_alq, v_m, 3000);
  PERFORM pg_temp.gasto(1, false, v_r_luz, v_a, 800, 1, 'la luz de mayo');      -- en junio no se cargó: aviso
  PERFORM pg_temp.gasto(1, true,  v_r_hon, v_m, 1000.01, 1, NULL, pg_temp.rep(70, 30));  -- compartido al 70/30
  PERFORM pg_temp.gasto(2, true,  v_r_alq, (v_m - interval '2 months')::date, 1200, 12,   -- en 12 cuotas de 100
                        NULL, pg_temp.rep(33.33, 66.67));
  PERFORM pg_temp.gasto(2, false, v_r_iibb, v_m, 250);                        -- el pago real de junio de Taco Pozo
  -- Abril: un compartido sin reparto elegido, en partes iguales, con el centavo impar.
  PERFORM pg_temp.gasto(1, true,  v_r_hon, (v_a - interval '1 month')::date, 10.01);

  -- La alícuota de las dos sucursales (como postgres: E8 prueba la RPC).
  UPDATE politicas_comerciales SET alicuota_iibb_pct = 3.5 WHERE sucursal_id IN (1, 2);

  -- Personal: uno de Tucumán con sueldo y comisión liquidada, y uno de «las dos».
  v_e1 := pg_temp.empleado(1, false);
  v_liq := pg_temp.liq(v_e1, v_m, (v_m + interval '1 month')::date - 1, 50000);
  INSERT INTO empleado_liquidacion_lineas (liquidacion_id, empleado_id, pedido_id, usuario_id, clave, pct, base, comision,
                                           tipo, entregado_el, vigente)
  SELECT v_liq, v_e1, p.id, v_pr1, 'ensayo', 2, 10000, 200, 'inicial',
         (v_m + 4 + time '12:00') AT TIME ZONE 'America/Argentina/Buenos_Aires', true
    FROM pedidos p WHERE p.usuario_id = v_pr1 AND p.fecha = v_m + 4;
  PERFORM pg_temp.liq(v_e1, v_a, (v_a + interval '1 month')::date - 1, 48000);
  v_e2 := pg_temp.empleado(1, true);
  PERFORM pg_temp.liq(v_e2, v_m, (v_m + interval '1 month')::date - 1, 30000);
  PERFORM pg_temp.liq(v_e2, v_a, (v_a + interval '1 month')::date - 1, 30000);
  -- A mitad de año el de las dos pasa a 80/20 desde junio (como lo deja guardar_empleado al
  -- cambiarlo en junio): mayo sigue en 50/50.
  INSERT INTO empleado_repartos (empleado_id, vigente_desde, sucursal_id, porcentaje)
  VALUES (v_e2, v_m, 1, 80), (v_e2, v_m, 2, 20);
  v_e3 := v_e2;
  -- Uno con sueldo en mayo y sin liquidar junio: aviso.
  v_e2 := pg_temp.empleado(1, false);
  PERFORM pg_temp.liq(v_e2, v_a, (v_a + interval '1 month')::date - 1, 20000);

  r1 := pg_temp.er(v_ad, 1, v_m);
  r2 := pg_temp.er(v_ad, 2, v_m);
  rr := pg_temp.er(v_ad, NULL, v_m);
  SELECT array_agg(id ORDER BY id) INTO v_act FROM sucursales WHERE activa;

  -- -------------------------------------------------------------------------
  -- E1 · La contribución es la del gerencial.
  -- -------------------------------------------------------------------------
  FOREACH v_suc IN ARRAY ARRAY['1', '2', 'NULL'] LOOP
    FOREACH v_per IN ARRAY ARRAY['actual', 'anterior'] LOOP
      x := CASE v_suc WHEN '1' THEN r1 WHEN '2' THEN r2 ELSE rr END -> v_per;
      v_g := pg_temp.como(v_ad, 1, format('SELECT public.reporte_gerencial(%s, %L::date, %L::date, false, false)::text',
                                          v_suc, x->>'desde', x->>'hasta'))::jsonb;
      v_com := pg_temp.como(v_ad, 1, format('SELECT public.calcular_comisiones(%L::date, %L::date, %s)::text',
                                            x->>'desde', x->>'hasta',
                                            CASE WHEN v_suc = 'NULL' THEN 'NULL' ELSE format('ARRAY[%s]::bigint[]', v_suc) END))::jsonb;
      v_n := (v_g->'kpis'->>'margen_neto')::numeric - (v_g->'kpis'->>'mermas')::numeric
             - (v_com->'totales'->>'comision')::numeric;
      v_fallas := v_fallas || pg_temp.chk((x->'contribucion'->>'total')::numeric = v_n,
        format('E1 suc %s %s: contribución %s y el gerencial da %s', v_suc, v_per, x->'contribucion'->>'total', v_n));
      v_fallas := v_fallas || pg_temp.chk(
        (x->'ingresos'->>'venta')::numeric - (x->'margen_bruto'->>'sin_costo')::numeric - (x->'margen_bruto'->>'cmv')::numeric
          - (x->'margen_bruto'->>'bonificaciones')::numeric + (x->'margen_bruto'->>'descuentos_proveedores')::numeric
          = (x->'margen_bruto'->>'total')::numeric
        AND (x->'ingresos'->>'venta_bruta')::numeric - (x->'ingresos'->>'notas_credito')::numeric = (x->'ingresos'->>'venta')::numeric
        AND (x->'margen_bruto'->>'total')::numeric - (x->'contribucion'->>'mermas')::numeric
            - (x->'contribucion'->>'comisiones')::numeric = (x->'contribucion'->>'total')::numeric,
        format('E1 suc %s %s: los renglones no cierran con sus totales: %s', v_suc, v_per, x));
    END LOOP;
  END LOOP;
  v_fallas := v_fallas || pg_temp.chk((r1->'actual'->'ingresos'->>'venta')::numeric = 10000
                                      AND (r1->'actual'->'margen_bruto'->>'cmv')::numeric = 6000
                                      AND (r1->'anterior'->'ingresos'->>'venta')::numeric = 4000,
    format('E1: Tucumán vendió 10.000 a costo 6.000 en junio y 4.000 en mayo; dice %s / %s / %s',
           r1->'actual'->'ingresos'->>'venta', r1->'actual'->'margen_bruto'->>'cmv', r1->'anterior'->'ingresos'->>'venta'));
  v_fallas := v_fallas || pg_temp.chk((r1->'actual'->'contribucion'->>'comisiones')::numeric > 0,
    'E1: la venta de un preventista no comisionó (el ensayo no prueba la resta de la comisión)');

  -- -------------------------------------------------------------------------
  -- E2 · La venta de cada sucursal es la del gerencial, y la Red la suma.
  -- -------------------------------------------------------------------------
  v_fallas := v_fallas || pg_temp.chk(
    (SELECT venta FROM _eerr_venta_sucursales(v_m, (v_m + interval '1 month')::date - 1) WHERE sucursal_id = 1)
      = (r1->'actual'->'ingresos'->>'venta')::numeric
    AND (SELECT venta FROM _eerr_venta_sucursales(v_m, (v_m + interval '1 month')::date - 1) WHERE sucursal_id = 2)
      = (r2->'actual'->'ingresos'->>'venta')::numeric,
    'E2: _eerr_venta_sucursales no da la venta del gerencial');
  IF v_act = ARRAY[1, 2]::bigint[] THEN
    v_fallas := v_fallas || pg_temp.chk((rr->'actual'->'ingresos'->>'venta')::numeric
                                        = (r1->'actual'->'ingresos'->>'venta')::numeric + (r2->'actual'->'ingresos'->>'venta')::numeric,
      'E2: la venta de la Red no es la suma de las dos');
  END IF;

  -- -------------------------------------------------------------------------
  -- E3 · Lo compartido, con el reparto guardado.
  -- -------------------------------------------------------------------------
  FOREACH x IN ARRAY ARRAY[rr->'actual', rr->'anterior', r1->'actual', r2->'actual'] LOOP
    FOR v_j IN SELECT jsonb_array_elements(x->'compartidos'->'items') LOOP
      v_fallas := v_fallas || pg_temp.chk(
        (SELECT SUM((e->>'parte')::numeric) FROM jsonb_array_elements(v_j->'reparto') e) = (v_j->>'monto')::numeric
        AND (SELECT SUM((e->>'porcentaje')::numeric) FROM jsonb_array_elements(v_j->'reparto') e) = 100,
        format('E3: las partes de un renglón no suman el renglón (o el %% no suma 100): %s', v_j));
    END LOOP;
    v_fallas := v_fallas || pg_temp.chk(NOT (x->'compartidos' ? 'pesos')
                                        AND NOT jsonb_path_exists(x->'compartidos', 'strict $.**.venta'),
      format('E3: lo compartido todavía trae la venta: %s', x->'compartidos'));
  END LOOP;
  v_fallas := v_fallas || pg_temp.chk(
    (r1->'actual'->'compartidos'->>'total')::numeric = (rr->'actual'->'compartidos'->>'total')::numeric
    AND (r2->'actual'->'compartidos'->>'total')::numeric = (rr->'actual'->'compartidos'->>'total')::numeric,
    'E3: el total de lo compartido cambia según desde dónde se mira');
  IF v_act = ARRAY[1, 2]::bigint[] THEN
    v_fallas := v_fallas || pg_temp.chk(
      (r1->'actual'->'compartidos'->>'parte')::numeric + (r2->'actual'->'compartidos'->>'parte')::numeric
        = (rr->'actual'->'compartidos'->>'total')::numeric
      AND (rr->'actual'->'compartidos'->>'parte')::numeric = (rr->'actual'->'compartidos'->>'total')::numeric,
      format('E3: las partes (%s + %s) no suman el total de la Red (%s, parte %s)',
             r1->'actual'->'compartidos'->>'parte', r2->'actual'->'compartidos'->>'parte',
             rr->'actual'->'compartidos'->>'total', rr->'actual'->'compartidos'->>'parte'));
    -- Junio: 1.000,01 al 70/30 (700,01 y 300,00) + la cuota de 100 al 33,33/66,67 (33,33 y 66,67)
    -- + el sueldo de 30.000 al 80/20 (24.000 y 6.000). Con la venta (2/3 y 1/3) daría otra cosa.
    v_fallas := v_fallas || pg_temp.chk((r1->'actual'->'compartidos'->>'parte')::numeric = 24733.34
                                        AND (r2->'actual'->'compartidos'->>'parte')::numeric = 6366.67
                                        AND (rr->'actual'->'compartidos'->>'total')::numeric = 31100.01,
      format('E3: junio tenía que dar 24.733,34 y 6.366,67 de 31.100,01; dice %s y %s de %s',
             r1->'actual'->'compartidos'->>'parte', r2->'actual'->'compartidos'->>'parte',
             rr->'actual'->'compartidos'->>'total'));
    SELECT e INTO x FROM jsonb_array_elements(rr->'actual'->'compartidos'->'items') e WHERE (e->>'rubro_id')::bigint = v_r_hon;
    v_fallas := v_fallas || pg_temp.chk(x->'reparto' @> '[{"sucursal_id": 1, "porcentaje": 70, "parte": 700.01},
                                                         {"sucursal_id": 2, "porcentaje": 30, "parte": 300.00}]',
      format('E3: 1.000,01 al 70/30 tenía que dar 700,01 y 300,00: %s', x->'reparto'));
    -- El cambio a mitad de año: mayo sigue en 50/50 y junio va al 80/20.
    SELECT e INTO x FROM jsonb_array_elements(rr->'actual'->'compartidos'->'items') e
     WHERE e->>'tipo' = 'sueldo' AND (e->>'ref_id')::bigint = v_e3;
    v_fallas := v_fallas || pg_temp.chk(x->'reparto' @> '[{"sucursal_id": 1, "porcentaje": 80, "parte": 24000},
                                                         {"sucursal_id": 2, "porcentaje": 20, "parte": 6000}]',
      format('E3: el sueldo de junio del de las dos va al 80/20 (24.000 y 6.000): %s', x));
    SELECT e INTO x FROM jsonb_array_elements(rr->'anterior'->'compartidos'->'items') e
     WHERE e->>'tipo' = 'sueldo' AND (e->>'ref_id')::bigint = v_e3;
    v_fallas := v_fallas || pg_temp.chk(x->'reparto' @> '[{"sucursal_id": 1, "porcentaje": 50, "parte": 15000},
                                                         {"sucursal_id": 2, "porcentaje": 50, "parte": 15000}]',
      format('E3: el cambio de junio no va hacia atrás: mayo sigue en 50/50 (15.000 y 15.000): %s', x));
    -- Sin reparto elegido, partes iguales: 10,01 da 5,00 y 5,01 (la diferencia del redondeo la
    -- absorbe la de menor id), no 5,01 y 5,01.
    SELECT e INTO x FROM jsonb_array_elements(pg_temp.er(v_ad, NULL, (v_a - interval '1 month')::date)->'actual'->'compartidos'->'items') e
     WHERE (e->>'rubro_id')::bigint = v_r_hon;
    v_fallas := v_fallas || pg_temp.chk((x->>'monto')::numeric = 10.01 AND (x->>'parte')::numeric = 10.01
                                        AND x->'reparto' @> '[{"sucursal_id": 1, "porcentaje": 50, "parte": 5.00},
                                                              {"sucursal_id": 2, "porcentaje": 50, "parte": 5.01}]',
      format('E3: 10,01 en partes iguales tenía que dar 5,00 y 5,01: %s', x));
  END IF;
  -- Lo cargado antes de la migración quedó en partes iguales entre las activas (en una base sin
  -- datos no hay nada que mirar; sobre una copia de prod, sí).
  v_fallas := v_fallas || pg_temp.chk(NOT EXISTS (
      SELECT 1 FROM gastos g WHERE g.compartido AND g.id <= v_max_g
         AND public._gasto_reparto(g.id) IS DISTINCT FROM public._reparto_iguales(v_act))
    AND NOT EXISTS (
      SELECT 1 FROM empleados e WHERE e.de_las_dos AND e.id <= v_max_e
         AND public._empleado_reparto(e.id, DATE '2000-01-01') IS DISTINCT FROM public._reparto_iguales(v_act)),
    'E3: un gasto compartido o un empleado de las dos de antes de la migración no quedó en partes iguales');
  v_fallas := v_fallas || pg_temp.chk(public._reparto_iguales(ARRAY[1, 2]::bigint[])
                                        = '[{"sucursal_id": 1, "porcentaje": 50}, {"sucursal_id": 2, "porcentaje": 50}]'
                                      AND public._reparto_iguales(ARRAY[3, 1, 2]::bigint[])
                                        = '[{"sucursal_id": 1, "porcentaje": 33.34}, {"sucursal_id": 2, "porcentaje": 33.33}, {"sucursal_id": 3, "porcentaje": 33.33}]',
    'E3: _reparto_iguales no da 50/50 con dos sucursales o 33,34/33,33/33,33 con tres');

  -- guardar_gasto: un compartido de hoy (la RPC no acepta fechas de hace más de 60 días).
  v_gid := pg_temp.como(v_ad, 1, format('SELECT public.guardar_gasto(%L::jsonb)::text', jsonb_build_object(
             'compartido', true, 'fecha', public._tablero_hoy(), 'rubro_id', v_r_hon, 'monto_total', 500,
             'comprobante', 'ninguno', 'observacion', 'ensayo 1269 rpc')))::bigint;
  v_fallas := v_fallas || pg_temp.chk(public._gasto_reparto(v_gid) = public._reparto_iguales(v_act),
    format('E3: el alta compartida sin reparto no quedó en partes iguales: %s', public._gasto_reparto(v_gid)));
  v_fallas := v_fallas || pg_temp.chk(pg_temp.confirmar(v_ad, 1) = 'OK',
    format('E3: el alta de un gasto compartido no confirma como authenticated: %s', pg_temp.confirmar(v_ad, 1)));
  -- El admin de una sola sucursal carga compartidos, pero no le pasa sus gastos a la otra.
  v_fallas := v_fallas || pg_temp.chk(pg_temp.estado(v_a1, 1, format('SELECT public.guardar_gasto(%L::jsonb)::text', jsonb_build_object(
                'compartido', true, 'fecha', public._tablero_hoy(), 'rubro_id', v_r_hon, 'monto_total', 100000,
                'comprobante', 'ninguno', 'reparto', pg_temp.rep(0, 100)))) = '42501',
    'E3: el admin de una sola sucursal le cargó un compartido entero a la otra');
  v_fallas := v_fallas || pg_temp.chk(pg_temp.estado(v_a1, 1, format('SELECT public.guardar_gasto(%L::jsonb)::text', jsonb_build_object(
                'compartido', true, 'fecha', public._tablero_hoy(), 'rubro_id', v_r_hon, 'monto_total', 100,
                'comprobante', 'ninguno', 'reparto', public._reparto_iguales(v_act)))) = 'OK',
    'E3: el admin de una sola sucursal no puede cargar un compartido en partes iguales');
  SELECT updated_at INTO v_upd FROM gastos WHERE id = v_gid;
  PERFORM pg_temp.como(v_ad, 1, format('SELECT public.guardar_gasto(%L::jsonb)::text', jsonb_build_object(
             'id', v_gid, 'compartido', true, 'fecha', public._tablero_hoy(), 'rubro_id', v_r_hon, 'monto_total', 500,
             'comprobante', 'ninguno', 'updated_at_esperado', v_upd, 'reparto', pg_temp.rep(62.5, 37.5))));
  v_fallas := v_fallas || pg_temp.chk(public._gasto_reparto(v_gid) = pg_temp.rep(62.5, 37.5),
    format('E3: la edición no guardó el 62,5/37,5: %s', public._gasto_reparto(v_gid)));
  SELECT updated_at INTO v_upd FROM gastos WHERE id = v_gid;
  PERFORM pg_temp.como(v_ad, 1, format('SELECT public.guardar_gasto(%L::jsonb)::text', jsonb_build_object(
             'id', v_gid, 'compartido', true, 'fecha', public._tablero_hoy(), 'rubro_id', v_r_hon, 'monto_total', 600,
             'comprobante', 'ninguno', 'updated_at_esperado', v_upd)));
  v_fallas := v_fallas || pg_temp.chk(public._gasto_reparto(v_gid) = pg_temp.rep(62.5, 37.5),
    format('E3: una edición sin reparto (un PWA de antes) no conservó el que tenía: %s', public._gasto_reparto(v_gid)));
  SELECT updated_at INTO v_upd FROM gastos WHERE id = v_gid;
  FOREACH v_j IN ARRAY ARRAY[pg_temp.rep(70, 31), pg_temp.rep(70.001, 29.999), '[{"sucursal_id": 1, "porcentaje": "NaN"}]'::jsonb,
                             jsonb_build_array(jsonb_build_object('sucursal_id', 1, 'porcentaje', 50),
                                               jsonb_build_object('sucursal_id', 1, 'porcentaje', 50)),
                             pg_temp.rep(110, -10), '[{"sucursal_id": 999999, "porcentaje": 100}]'::jsonb, '[]'::jsonb] LOOP
    v_fallas := v_fallas || pg_temp.chk(pg_temp.estado(v_ad, 1, format('SELECT public.guardar_gasto(%L::jsonb)::text', jsonb_build_object(
                  'id', v_gid, 'compartido', true, 'fecha', public._tablero_hoy(), 'rubro_id', v_r_hon, 'monto_total', 600,
                  'comprobante', 'ninguno', 'updated_at_esperado', v_upd, 'reparto', v_j))) <> 'OK',
      format('E3: guardar_gasto aceptó el reparto %s', v_j));
  END LOOP;
  v_fallas := v_fallas || pg_temp.chk(public._gasto_reparto(v_gid) = pg_temp.rep(62.5, 37.5),
    'E3: un reparto rechazado cambió el guardado');
  PERFORM pg_temp.como(v_ad, 1, format('SELECT public.guardar_gasto(%L::jsonb)::text', jsonb_build_object(
             'id', v_gid, 'compartido', false, 'sucursal_id', 1, 'fecha', public._tablero_hoy(), 'rubro_id', v_r_hon,
             'monto_total', 600, 'comprobante', 'ninguno', 'updated_at_esperado', v_upd)));
  v_fallas := v_fallas || pg_temp.chk(public._gasto_reparto(v_gid) IS NULL,
    'E3: el gasto dejó de ser compartido y conservó el reparto');

  -- guardar_empleado: el empleado nace en 50/50 desde siempre. Sin sueldos cobrados, un cambio
  -- reemplaza el reparto entero; con un sueldo cobrado el mes pasado, rige desde el mes en curso y
  -- el mes anterior queda como estaba.
  v_e3 := pg_temp.empleado(1, true);
  v_fallas := v_fallas || pg_temp.chk(public._empleado_reparto(v_e3, DATE '2000-01-01') = pg_temp.rep(50, 50),
    'E3: un empleado de las dos no nació en partes iguales');
  SELECT updated_at INTO v_upd FROM empleados WHERE id = v_e3;
  PERFORM pg_temp.como(v_ad, 1, format('SELECT public.guardar_empleado(%L::jsonb)::text', jsonb_build_object(
             'id', v_e3, 'nombre', 'ZZ eerr rpc', 'puesto', 'preventista', 'reparto', pg_temp.rep(55, 45), 'updated_at_esperado', v_upd)));
  v_fallas := v_fallas || pg_temp.chk(
    (SELECT array_agg(DISTINCT vigente_desde) FROM empleado_repartos WHERE empleado_id = v_e3) = ARRAY[DATE '2000-01-01']
    AND public._empleado_reparto(v_e3, DATE '2000-01-01') = pg_temp.rep(55, 45),
    format('E3: sin sueldos cobrados, el reparto no se reemplazó entero: %s',
           (SELECT jsonb_agg(to_jsonb(r)) FROM empleado_repartos r WHERE r.empleado_id = v_e3)));
  PERFORM pg_temp.liq(v_e3, (v_mes_hoy - interval '1 month')::date, v_mes_hoy - 1, 1000);
  UPDATE empleado_repartos SET porcentaje = 50 WHERE empleado_id = v_e3;
  SELECT updated_at INTO v_upd FROM empleados WHERE id = v_e3;
  v_fallas := v_fallas || pg_temp.chk(pg_temp.estado(v_ad, 1, format('SELECT public.guardar_empleado(%L::jsonb)::text', jsonb_build_object(
                'id', v_e3, 'nombre', 'ZZ eerr rpc', 'puesto', 'preventista', 'reparto', pg_temp.rep(60, 40), 'updated_at_esperado', v_upd - interval '1 second'))) <> 'OK',
    'E3: guardar_empleado pisó una ficha que otro guardó en el medio (updated_at_esperado)');
  PERFORM pg_temp.como(v_ad, 1, format('SELECT public.guardar_empleado(%L::jsonb)::text', jsonb_build_object(
             'id', v_e3, 'nombre', 'ZZ eerr rpc', 'puesto', 'preventista', 'reparto', pg_temp.rep(60, 40), 'updated_at_esperado', v_upd)));
  v_fallas := v_fallas || pg_temp.chk(pg_temp.confirmar(v_ad, 1) = 'OK',
    format('E3: guardar un empleado no confirma como authenticated: %s', pg_temp.confirmar(v_ad, 1)));
  v_fallas := v_fallas || pg_temp.chk(
    public._empleado_reparto(v_e3, v_mes_hoy) = pg_temp.rep(60, 40)
    AND public._empleado_reparto(v_e3, (v_mes_hoy - interval '1 month')::date) = pg_temp.rep(50, 50)
    -- (el 50/50 de siempre, que el ensayo volvió a poner antes del sueldo del mes pasado)
    AND (SELECT array_agg(DISTINCT vigente_desde ORDER BY vigente_desde) FROM empleado_repartos WHERE empleado_id = v_e3)
        = ARRAY[DATE '2000-01-01', v_mes_hoy],
    format('E3: el cambio de %% del empleado no rige desde el mes en curso o tocó los anteriores: %s',
           (SELECT jsonb_agg(to_jsonb(r)) FROM empleado_repartos r WHERE r.empleado_id = v_e3)));
  v_j := pg_temp.como(v_ad, 1, 'SELECT public.listar_personal()::text')::jsonb;
  SELECT e INTO x FROM jsonb_array_elements(v_j) e WHERE (e->>'id')::bigint = v_e3;
  v_fallas := v_fallas || pg_temp.chk(x->'reparto' = pg_temp.rep(60, 40) AND (x->>'reparto_desde')::date = v_mes_hoy
                                      AND x->>'updated_at' IS NOT NULL,
    format('E3: la ficha no trae el reparto vigente, desde cuándo rige o su versión: %s', x));
  v_fallas := v_fallas || pg_temp.chk(pg_temp.estado(v_ad, 1, format('SELECT public.guardar_empleado(%L::jsonb)::text', jsonb_build_object(
                'id', v_e3, 'nombre', 'ZZ eerr rpc', 'puesto', 'preventista', 'reparto', pg_temp.rep(60, 41)))) <> 'OK',
    'E3: guardar_empleado aceptó un reparto que no suma 100');
  v_fallas := v_fallas || pg_temp.chk(pg_temp.estado(v_a1, 1, format('SELECT public.guardar_empleado(%L::jsonb)::text', jsonb_build_object(
                'id', v_e3, 'nombre', 'ZZ eerr rpc', 'puesto', 'preventista', 'reparto', pg_temp.rep(90, 10)))) <> 'OK'
                                      AND public._empleado_reparto(v_e3, v_mes_hoy) = pg_temp.rep(60, 40),
    'E3: el admin de una sola sucursal cambió el reparto de un empleado de las dos');

  -- Uno que cobró como de las dos (antes de que hubiera reparto guardado) y hoy no lo es: al
  -- volver a ser de las dos con 70/30, los meses que ya cobró siguen en partes iguales.
  v_gid := pg_temp.empleado(1, false);
  PERFORM pg_temp.liq(v_gid, v_a, (v_a + interval '1 month')::date - 1, 1000);
  UPDATE empleado_liquidaciones SET de_las_dos = true WHERE empleado_id = v_gid;
  PERFORM pg_temp.como(v_ad, 1, format('SELECT public.guardar_empleado(%L::jsonb)::text', jsonb_build_object(
             'id', v_gid, 'nombre', 'ZZ eerr vuelve', 'puesto', 'preventista', 'de_las_dos', true,
             'reparto', pg_temp.rep(70, 30))));
  v_fallas := v_fallas || pg_temp.chk(
    public._empleado_reparto(v_gid, v_a) = pg_temp.rep(50, 50)
    AND public._empleado_reparto(v_gid, v_mes_hoy) = pg_temp.rep(70, 30),
    format('E3: volver a ser de las dos cambió los meses que ya cobró como de las dos: %s',
           (SELECT jsonb_agg(to_jsonb(r)) FROM empleado_repartos r WHERE r.empleado_id = v_gid)));

  -- Las tablas no aceptan un compartido sin reparto ni un reparto que no suma 100.
  -- Un compartido que entra por cualquier camino (acá, un INSERT directo) nace en iguales, y
  -- pierde el reparto al dejar de serlo.
  v_gid := pg_temp.gasto(1, false, v_r_hon, v_m, 1);
  UPDATE gastos SET compartido = true WHERE id = v_gid;
  v_fallas := v_fallas || pg_temp.chk(public._gasto_reparto(v_gid) = public._reparto_iguales(v_act),
    'E3: un gasto que pasó a compartido sin reparto no quedó en partes iguales');
  UPDATE gastos SET compartido = false WHERE id = v_gid;
  v_fallas := v_fallas || pg_temp.chk(public._gasto_reparto(v_gid) IS NULL,
    'E3: un gasto que dejó de ser compartido conservó el reparto');
  UPDATE gastos SET compartido = true WHERE id = v_gid;
  BEGIN
    DELETE FROM gasto_repartos WHERE gasto_id = v_gid;
    SET CONSTRAINTS ALL IMMEDIATE;
    v_fallas := v_fallas || 'E3: un gasto compartido sin reparto pasó'::text;
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  SET CONSTRAINTS ALL DEFERRED;
  BEGIN
    UPDATE gasto_repartos SET porcentaje = porcentaje + 1
     WHERE gasto_id = (SELECT min(gasto_id) FROM gasto_repartos) AND sucursal_id = 1;
    SET CONSTRAINTS ALL IMMEDIATE;
    v_fallas := v_fallas || 'E3: un reparto de gasto que no suma 100 pasó'::text;
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  SET CONSTRAINTS ALL DEFERRED;
  BEGIN
    UPDATE empleado_repartos SET porcentaje = 99.99 WHERE empleado_id = v_e3 AND vigente_desde = v_mes_hoy AND sucursal_id = 1;
    SET CONSTRAINTS ALL IMMEDIATE;
    v_fallas := v_fallas || 'E3: un reparto de empleado que no suma 100 pasó'::text;
  EXCEPTION WHEN raise_exception THEN NULL;
  END;
  SET CONSTRAINTS ALL DEFERRED;
  BEGIN
    INSERT INTO gasto_repartos (gasto_id, sucursal_id, porcentaje)
    VALUES ((SELECT min(gasto_id) FROM gasto_repartos), 99, 'NaN');
    v_fallas := v_fallas || 'E3: gasto_repartos aceptó un NaN'::text;
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  v_fallas := v_fallas || pg_temp.chk(NOT has_table_privilege('authenticated', 'public.gasto_repartos', 'INSERT')
                                      AND NOT has_table_privilege('authenticated', 'public.gasto_repartos', 'UPDATE')
                                      AND NOT has_table_privilege('authenticated', 'public.empleado_repartos', 'SELECT'),
    'E3: las tablas del reparto se escriben por REST, o el de los empleados se lee');

  -- -------------------------------------------------------------------------
  -- E4 · Personal es sólo el sueldo.
  -- -------------------------------------------------------------------------
  v_fallas := v_fallas || pg_temp.chk(
    EXISTS (SELECT 1 FROM personal_por_mes(v_m, v_m, ARRAY[1]::bigint[]) WHERE empleado_id = v_e1 - 0 AND concepto = 'comision'),
    'E4: personal_por_mes no trae la comisión liquidada (el ensayo no prueba que se la saca)');
  v_fallas := v_fallas || pg_temp.chk((r1->'actual'->'personal'->>'total')::numeric = 50000,
    format('E4: Personal de Tucumán en junio es el sueldo, 50.000, sin los 200 de comisión ni los 30.000 de «las dos»; dice %s',
           r1->'actual'->'personal'->>'total'));
  v_fallas := v_fallas || pg_temp.chk(
    (r1->'actual'->'personal'->>'total')::numeric
      = (SELECT SUM(monto) FROM personal_por_mes(v_m, v_m, ARRAY[1]::bigint[]) WHERE concepto = 'sueldo' AND NOT compartido),
    'E4: Personal no es la suma de los sueldos de personal_por_mes');
  v_fallas := v_fallas || pg_temp.chk((r2->'actual'->'personal'->>'total')::numeric = 0,
    'E4: el sueldo de «las dos» cayó en el personal de Taco Pozo en vez de en lo compartido');

  -- -------------------------------------------------------------------------
  -- E5 · Ingresos brutos.
  -- -------------------------------------------------------------------------
  v_fallas := v_fallas || pg_temp.chk((r1->'actual'->'ingresos_brutos'->>'total')::numeric = 350,
    format('E5: Tucumán, 3,5 %% de 10.000 = 350; dice %s', r1->'actual'->'ingresos_brutos'->>'total'));
  v_fallas := v_fallas || pg_temp.chk((r2->'actual'->'ingresos_brutos'->>'total')::numeric = 0
                                      AND (r2->'actual'->'ingresos_brutos'->'sucursales'->0->>'pago_real_cargado')::boolean,
    format('E5: Taco Pozo cargó el pago real: no se estima; dice %s', r2->'actual'->'ingresos_brutos'));
  v_fallas := v_fallas || pg_temp.chk((r2->'anterior'->'ingresos_brutos'->>'total')::numeric = 0
                                      AND (r1->'anterior'->'ingresos_brutos'->>'total')::numeric = 140,
    format('E5: mayo: Tucumán 3,5 %% de 4.000 = 140 y Taco Pozo sin venta 0; dice %s y %s',
           r1->'anterior'->'ingresos_brutos'->>'total', r2->'anterior'->'ingresos_brutos'->>'total'));
  v_fallas := v_fallas || pg_temp.chk((rr->'actual'->'ingresos_brutos'->>'total')::numeric = 350,
    format('E5: la Red estima sólo Tucumán, 350; dice %s', rr->'actual'->'ingresos_brutos'->>'total'));
  v_fallas := v_fallas || pg_temp.chk((r2->'actual'->'gastos'->>'total')::numeric = 250,
    format('E5: el pago real resta como gasto de Taco Pozo (250); dice %s', r2->'actual'->'gastos'->>'total'));

  -- -------------------------------------------------------------------------
  -- E6 · El resultado y la ganancia cierran, y la Red es la suma.
  -- -------------------------------------------------------------------------
  FOREACH x IN ARRAY ARRAY[r1->'actual', r2->'actual', rr->'actual', r1->'anterior', rr->'anterior'] LOOP
    v_fallas := v_fallas || pg_temp.chk(
      (x->'contribucion'->>'total')::numeric + (x->>'envios')::numeric - (x->'ingresos_brutos'->>'total')::numeric
        - (x->'gastos'->>'total')::numeric - (x->'personal'->>'total')::numeric
        - (x->'iva_compras'->>'total')::numeric - (x->'consumo_interno'->>'total')::numeric = (x->>'resultado_sucursal')::numeric
      AND (x->>'resultado_sucursal')::numeric - (x->'compartidos'->>'parte')::numeric = (x->>'ganancia')::numeric,
      format('E6: el resultado o la ganancia no cierran: %s', x));
  END LOOP;
  v_fallas := v_fallas || pg_temp.chk((r1->'actual'->'gastos'->>'total')::numeric = 3000,
    format('E6: los gastos propios de Tucumán en junio son el alquiler, 3.000; dice %s', r1->'actual'->'gastos'->>'total'));
  IF v_act = ARRAY[1, 2]::bigint[] THEN
    v_fallas := v_fallas || pg_temp.chk(
      (rr->'actual'->>'ganancia')::numeric = (r1->'actual'->>'ganancia')::numeric + (r2->'actual'->>'ganancia')::numeric,
      format('E6: la ganancia de la Red (%s) no es la suma de las dos (%s + %s)',
             rr->'actual'->>'ganancia', r1->'actual'->>'ganancia', r2->'actual'->>'ganancia'));
  END IF;

  -- -------------------------------------------------------------------------
  -- E7 · El aviso «Antes de confiar en el número».
  -- -------------------------------------------------------------------------
  v_fallas := v_fallas || pg_temp.chk(
    EXISTS (SELECT 1 FROM jsonb_array_elements(r1->'aviso'->'gastos') e
             WHERE (e->>'rubro_id')::bigint = v_r_luz AND (e->>'monto_anterior')::numeric = 800)
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r1->'aviso'->'gastos') e WHERE (e->>'rubro_id')::bigint = v_r_alq),
    format('E7: el aviso tiene que traer la luz (cargada en mayo, no en junio) y no el alquiler: %s', r1->'aviso'));
  v_fallas := v_fallas || pg_temp.chk(
    EXISTS (SELECT 1 FROM jsonb_array_elements(r1->'aviso'->'personal') e WHERE (e->>'empleado_id')::bigint = v_e2)
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r1->'aviso'->'personal') e WHERE (e->>'empleado_id')::bigint = v_e1),
    format('E7: el aviso tiene que traer al empleado sin sueldo de junio y no al que lo tiene: %s', r1->'aviso'->'personal'));
  v_fallas := v_fallas || pg_temp.chk(
    NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r2->'aviso'->'gastos') e WHERE (e->>'rubro_id')::bigint = v_r_luz),
    'E7: la luz de Tucumán no es un aviso de Taco Pozo');

  -- -------------------------------------------------------------------------
  -- E8 · Permisos.
  -- -------------------------------------------------------------------------
  v_fallas := v_fallas || pg_temp.chk(pg_temp.estado(v_en, 1, format('SELECT public.estado_resultados(1, %L::date)::text', v_m)) = '42501',
    'E8: el encargado ve el estado de resultados');
  v_fallas := v_fallas || pg_temp.chk(pg_temp.estado(v_pr1, 1, format('SELECT public.estado_resultados(1, %L::date)::text', v_m)) = '42501',
    'E8: un preventista ve el estado de resultados');
  v_fallas := v_fallas || pg_temp.chk(pg_temp.estado(v_a1, 1, format('SELECT public.estado_resultados(2, %L::date)::text', v_m)) = '42501',
    'E8: el admin de Tucumán ve Taco Pozo');
  v_j := pg_temp.er(v_a1, 1, v_m);
  v_fallas := v_fallas || pg_temp.chk(NOT jsonb_path_exists(v_j->'actual'->'compartidos', 'strict $.**.venta')
                                      AND NOT (v_j->'actual'->'compartidos' ? 'pesos'),
    'E8: el admin de Tucumán ve en lo compartido lo que vendió Taco Pozo');
  v_fallas := v_fallas || pg_temp.chk(
    EXISTS (SELECT 1 FROM jsonb_array_elements(v_j->'actual'->'compartidos'->'items') e WHERE e->>'tipo' = 'sueldo')
    AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j->'actual'->'compartidos'->'items') e
                     WHERE e->>'tipo' = 'sueldo' AND (e->>'ref_id' IS NOT NULL OR e->>'concepto' LIKE 'ZZ eerr%')),
    format('E8: el admin de Tucumán ve el nombre del empleado de las dos, cuya ficha no ve: %s', v_j->'actual'->'compartidos'->'items'));
  v_fallas := v_fallas || pg_temp.chk(pg_temp.estado(v_ad, 1, format('SELECT public.estado_resultados(1, %L::date)::text',
                                                                     (public._tablero_hoy() + interval '1 month')::date)) = '22023',
    'E8: un mes que no empezó no se rechaza');
  v_fallas := v_fallas || pg_temp.chk(NOT has_function_privilege('anon', 'public.estado_resultados(bigint,date)', 'EXECUTE')
                                      AND NOT has_function_privilege('authenticated', 'public._eerr_periodo(bigint,bigint[],date)', 'EXECUTE')
                                      AND NOT has_function_privilege('authenticated', 'public._eerr_venta_sucursales(date,date)', 'EXECUTE'),
    'E8: una función del estado de resultados quedó alcanzable de más');
  v_fallas := v_fallas || pg_temp.chk(NOT has_column_privilege('authenticated', 'public.politicas_comerciales', 'alicuota_iibb_pct', 'SELECT'),
    'E8: la alícuota de ingresos brutos se lee por REST');
  v_fallas := v_fallas || pg_temp.chk(pg_temp.estado(v_en, 1, 'SELECT public.actualizar_alicuota_iibb(2)::text') = '42501',
    'E8: el encargado cambia la alícuota');
  v_fallas := v_fallas || pg_temp.chk(pg_temp.estado(v_ad, 1, 'SELECT public.actualizar_alicuota_iibb(''NaN''::numeric)::text') = '22023'
                                      AND pg_temp.estado(v_ad, 1, 'SELECT public.actualizar_alicuota_iibb(100.01)::text') = '22023'
                                      AND pg_temp.estado(v_ad, 1, 'SELECT public.actualizar_alicuota_iibb(-1)::text') = '22023',
    'E8: la alícuota acepta NaN o algo fuera de 0 a 100');
  v_fallas := v_fallas || pg_temp.chk(pg_temp.como(v_ad, 1, 'SELECT public.actualizar_alicuota_iibb(4.25)::text')::numeric = 4.25
    AND pg_temp.como(v_en, 1, 'SELECT (SELECT alicuota_iibb_pct FROM public.politica_comercial_reservada())::text')::numeric = 4.25,
    'E8: el admin no cambió la alícuota, o el encargado no la lee por la RPC');
  BEGIN
    UPDATE politicas_comerciales SET alicuota_iibb_pct = 'NaN' WHERE sucursal_id = 1;
    v_fallas := v_fallas || 'E8: la columna acepta NaN'::text;
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · %', array_to_string(v_fallas, E'\n  · ');
  END IF;
  RAISE EXCEPTION 'ENSAYO OK · estado de resultados (#1269): contribución igual al gerencial, lo compartido con el reparto guardado suma la Red y Personal es sólo el sueldo';
END
$ensayo$;
