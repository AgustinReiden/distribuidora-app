-- Ensayo de la migración NNN_estado_resultados_1269 (#1269): el estado de resultados mensual.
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
--   E3  lo compartido: cada renglón suma sus partes, las partes de las dos sucursales suman el
--       total de la Red, y el reparto es por la venta (1.000,01 → 666,67 y 333,34); sin ventas,
--       en partes iguales y el centavo impar a una sola (10,01 → 5,01 y 5,00)
--   E4  Personal es sólo el sueldo: la comisión liquidada no entra, y el sueldo de «las dos» va a
--       lo compartido
--   E5  ingresos brutos: alícuota × venta, y 0 en la sucursal que cargó el pago real
--   E6  el resultado y la ganancia cierran con sus renglones, y la Red es la suma de las dos
--   E7  el aviso: el rubro con gasto el mes anterior y no en éste, y el empleado sin sueldo
--   E8  permisos: sólo admin, sólo sus sucursales, ni un mes futuro; la alícuota es reservada y la
--       cambia sólo el admin, sin NaN ni fuera de rango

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
BEGIN
  IF to_regprocedure('public.estado_resultados(bigint,date)') IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · no existe estado_resultados (falta la migración NNN_estado_resultados_1269)';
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

  -- Un gasto como lo deja _guardar_gasto (ninguno: el costo es el total; neto, costo y mes_fin son generados).
  CREATE FUNCTION pg_temp.gasto(p_suc bigint, p_comp boolean, p_rubro bigint, p_mes date, p_monto numeric,
                                p_meses int DEFAULT 1, p_obs text DEFAULT NULL)
  RETURNS bigint LANGUAGE sql AS $f$
    INSERT INTO gastos (sucursal_id, compartido, fecha, rubro_id, monto_total, comprobante,
                        mes_imputado, repartir_meses, origen_pago, observacion, creado_por)
    VALUES (p_suc, p_comp, p_mes + 9, p_rubro, p_monto, 'ninguno',
            p_mes, p_meses, 'oficina',
            COALESCE(p_obs, 'ensayo 1269'), current_setting('eerr.ad')::uuid)
    RETURNING id;
  $f$;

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
  PERFORM pg_temp.gasto(1, true,  v_r_hon, v_m, 1000.01);                      -- compartido, con un centavo impar
  PERFORM pg_temp.gasto(2, true,  v_r_alq, (v_m - interval '2 months')::date, 1200, 12); -- compartido en 12 cuotas: 100
  PERFORM pg_temp.gasto(2, false, v_r_iibb, v_m, 250);                        -- el pago real de junio de Taco Pozo
  -- Abril de 2021 no tiene ventas: lo compartido va en partes iguales, y el centavo impar a uno solo.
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
  -- E3 · Lo compartido.
  -- -------------------------------------------------------------------------
  FOR x IN SELECT jsonb_array_elements(rr->'actual'->'compartidos'->'items') LOOP
    v_fallas := v_fallas || pg_temp.chk(
      (SELECT SUM(value::numeric) FROM jsonb_each_text(x->'partes')) = (x->>'monto')::numeric,
      format('E3: las partes de un renglón no suman el renglón: %s', x));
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
    -- 1.000,01 por la venta (2/3 y 1/3): 666,67 y 333,34 (el centavo al resto mayor).
    SELECT e INTO x FROM jsonb_array_elements(rr->'actual'->'compartidos'->'items') e WHERE (e->>'rubro_id')::bigint = v_r_hon;
    v_fallas := v_fallas || pg_temp.chk((x->'partes'->>'1')::numeric = 666.67 AND (x->'partes'->>'2')::numeric = 333.34,
      format('E3: 1.000,01 repartido 2/3 y 1/3 tenía que dar 666,67 y 333,34: %s', x->'partes'));
    -- Sin ventas, partes iguales: 10,01 da 5,01 y 5,00 (el centavo, a la de id menor), no 5,01 y 5,01.
    SELECT e INTO x FROM jsonb_array_elements(pg_temp.er(v_ad, NULL, (v_a - interval '1 month')::date)->'actual'->'compartidos'->'items') e
     WHERE (e->>'rubro_id')::bigint = v_r_hon;
    v_fallas := v_fallas || pg_temp.chk((x->>'monto')::numeric = 10.01 AND (x->>'parte')::numeric = 10.01
                                        AND (x->'partes'->>'1')::numeric = 5.01
                                        AND (x->'partes'->>'2')::numeric = 5.00,
      format('E3: 10,01 en partes iguales tenía que dar 5,01 y 5,00: %s', x));
    -- Total: 1.000,01 + la cuota de 100 + el sueldo de «las dos», 30.000.
    v_fallas := v_fallas || pg_temp.chk((rr->'actual'->'compartidos'->>'total')::numeric = 31100.01,
      format('E3: lo compartido de junio es 31.100,01; dice %s', rr->'actual'->'compartidos'->>'total'));
  END IF;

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
        - (x->'gastos'->>'total')::numeric - (x->'personal'->>'total')::numeric = (x->>'resultado_sucursal')::numeric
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
  v_fallas := v_fallas || pg_temp.chk(
    (SELECT bool_and(CASE WHEN (w->>'sucursal_id')::bigint = 1 THEN w->>'venta' IS NOT NULL ELSE w->>'venta' IS NULL END)
       FROM jsonb_array_elements(v_j->'actual'->'compartidos'->'pesos') w),
    'E8: el admin de Tucumán ve en el reparto lo que vendió Taco Pozo');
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
  RAISE EXCEPTION 'ENSAYO OK · estado de resultados (#1269): contribución igual al gerencial, lo compartido suma la Red y Personal es sólo el sueldo';
END
$ensayo$;
