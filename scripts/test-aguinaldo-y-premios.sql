-- Ensayo: el aguinaldo y los premios van en renglón propio (decisión del dueño, 29/12/2026).
--
-- No deja rastro (salvo valores de secuencia): un único DO que termina SIEMPRE en una excepción.
-- Corre en una base local con la semilla de los ensayos o en una copia de prod. Necesita la migración
-- de «anular una liquidación conserva el pago» (anular_liquidacion con p_conservar_pago).
--
-- El contrato:
--   registrar_movimiento_empleado acepta tipo 'aguinaldo' y 'premio': suman a la cuenta, siempre a favor;
--     el premio lleva su porqué. Se revierten como un ajuste.
--   estado_resultados trae `aguinaldo_premios` {total, empleados: [{empleado_id, empleado, puesto,
--     sucursal_id, aguinaldo, premio, monto}]}, aparte de `personal` (que sigue siendo sólo el sueldo), en
--     el mes de la fecha del movimiento y en la sucursal que el empleado tenía al cargarlo. El de las dos
--     sucursales va a lo compartido, con tipo 'aguinaldo' o 'premio' y el reparto de su ficha.
--
-- El ayudante `extra` carga el tipo nuevo y, si el server todavía no lo acepta, un ajuste a favor con ese
-- nombre, que es lo que hoy se puede hacer: así cada caso muestra qué pasa hoy.
--
-- M es el mes pasado, F su último día y H el mes en curso. Sueldo 1.000 por mes, aguinaldo 500, premio 100.
--
-- 1 · Se cargan aparte: quedan en la cuenta con su tipo.
-- 2 · Se pagan solos: el aguinaldo cargado y pagado no cambia lo que pide la liquidación del sueldo.
-- 3 · Se pagan junto con el sueldo: la propuesta dice sueldo 1.000, aguinaldo 500, premio 100, a pagar
--     1.600; el concepto «sueldo» queda en 1.000 y sin motivo.
-- 4 · Estado de resultados: Personal 1.000 y Aguinaldo y premios 600, en el mes de su fecha aunque se pague
--     después; el resultado y la ganancia bajan 1.600.
-- 5 · No es sueldo: 5a no tapa que falta liquidar el sueldo; 5b el que cobra sólo comisión no pasa a «con
--     sueldo»; 5c al mes siguiente no se lo reclama como faltante ni infla el sueldo del mes anterior.
-- 6 · Anular la liquidación deja el aguinaldo y el premio en la cuenta y en el estado de resultados.
--     6a con la plata entregada la propuesta da 0; 6b si la plata volvió, pide otra vez 1.600.
-- 7 · Uno mal cargado se revierte y sale del mes en que estaba, sin restar en el mes en que se revierte.
-- 8 · Sucursales: 8a si el empleado se pasa de sucursal, su aguinaldo queda donde estaba; 8b el de las dos
--     va a lo compartido con el reparto de su ficha, aparte de su sueldo; 8c el admin de una sola sucursal
--     no ve de quién es; 8d el que después pasa a ser de las dos no reparte lo ya cargado.
-- 9 · Las reglas de la carga: monto, porqué, fechas, quién; el reintento no lo duplica; el dado de baja
--     puede cobrarlo.
-- 10 · Lo ya cargado sumado al sueldo no se toca solo, y se separa anulando y volviendo a liquidar.
-- 11 · Los rubros de gasto: aguinaldo y SAC siguen frenados, los premios al personal también, los premios
--      a clientes no, y el rechazo dice dónde se cargan.
-- 12 · auditoria_integridad no se pone en rojo por esto.
-- 13 · Lo que sumó la revisión: 13a cada mes resta sólo lo suyo; 13b un premio también se revierte; 13c el
--      premio de uno de las dos va a lo compartido, y quien no ve la ficha tampoco ve el puesto; 13d cambiar
--      el reparto no cambia un mes con el aguinaldo ya cargado, aunque no haya ningún sueldo liquidado; 13e
--      la Red es la suma de las sucursales.
--
-- Veredicto: 'ENSAYO OK' o 'ENSAYO FALLÓ …' con la lista de fallas, siempre como excepción.
--
--   docker exec -i <contenedor> psql -U postgres -d postgres -f - < scripts/test-aguinaldo-y-premios.sql

DO $ensayo$
DECLARE
  v_s1     bigint;
  v_s2     bigint;
  v_ua     uuid;
  v_hoy    date := public._tablero_hoy();
  v_h      date := date_trunc('month', public._tablero_hoy()::timestamp)::date;
  v_m      date := (date_trunc('month', public._tablero_hoy()::timestamp) - interval '1 month')::date;
  v_f      date := date_trunc('month', public._tablero_hoy()::timestamp)::date - 1;
  v_ua1    uuid;
  v_enc    uuid;
  v_prop   uuid;
  v_eprop  bigint;
  e        bigint;
  v_mov    bigint;
  v_mov2   bigint;
  v_liq    bigint;
  v_clave  uuid;
  v_j      jsonb;
  v_x      jsonb;
  a        jsonb;   -- el estado de resultados antes
  b        jsonb;   -- y después
  v_red    jsonb;
  v_r      text;
  v_que    text;
  v_rub    text;
  v_n      int;
  v_ch0    int;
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
  SELECT s.id INTO v_s2 FROM sucursales s WHERE s.activa AND s.id <> v_s1 ORDER BY s.id LIMIT 1;
  IF v_ua IS NULL OR v_s2 IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · sin fixtures: hacen falta dos sucursales activas y un admin activo de todas';
  END IF;
  IF to_regprocedure('public.anular_liquidacion(bigint,text,boolean)') IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · falta la migración de «anular una liquidación conserva el pago»';
  END IF;
  -- La ficha de empleado de un admin real no se cruza con las del ensayo (nadie toca la propia).
  UPDATE empleados SET usuario_id = NULL WHERE usuario_id = v_ua;
  PERFORM set_config('agp.ua', v_ua::text, true);
  PERFORM set_config('agp.s1', v_s1::text, true);

  -- ---------------------------------------------------------------- helpers -
  -- Una RPC como el front, con el rol authenticated. Por defecto, el admin de todas las sucursales.
  CREATE FUNCTION pg_temp.como(p_sql text, p_uid uuid DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE
    v text;
  BEGIN
    PERFORM set_config('request.jwt.claims',
                       json_build_object('sub', COALESCE(p_uid::text, current_setting('agp.ua')), 'role', 'authenticated')::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', current_setting('agp.s1'))::text, true);
    SET LOCAL ROLE authenticated;
    EXECUTE p_sql INTO v;
    RESET ROLE;
    RETURN v;
  END $f$;

  -- El mensaje con que falla la RPC, o '' si anda. Lo que hizo se deshace siempre: sólo se mira el rechazo.
  CREATE FUNCTION pg_temp.error(p_sql text, p_uid uuid DEFAULT NULL) RETURNS text LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM pg_temp.como(p_sql, p_uid);
    RAISE EXCEPTION 'agp-anduvo';
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RETURN CASE WHEN SQLERRM = 'agp-anduvo' THEN '' ELSE SQLERRM END;
  END $f$;

  CREATE FUNCTION pg_temp.chk(p_ok boolean, p_que text) RETURNS text[] LANGUAGE sql AS $f$
    SELECT CASE WHEN p_ok IS TRUE THEN '{}'::text[] ELSE ARRAY[p_que] END;
  $f$;

  CREATE FUNCTION pg_temp.u(p_rol text) RETURNS uuid LANGUAGE plpgsql AS $f$
  DECLARE
    v uuid := gen_random_uuid();
  BEGIN
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'agp-' || v || '@ensayo.invalid',
            jsonb_build_object('rol', p_rol, 'sucursal_id', current_setting('agp.s1')::bigint),
            jsonb_build_object('nombre', 'ZZ agp ' || p_rol), now(), now());
    RETURN v;
  END $f$;

  -- El alta como ModalEmpleado: cobra por mes desde M. `p` pisa lo que haga falta.
  CREATE FUNCTION pg_temp.alta(p_sueldo numeric, p jsonb DEFAULT '{}') RETURNS bigint LANGUAGE sql AS $f$
    SELECT pg_temp.como(format('SELECT public.guardar_empleado(p_empleado => %L::jsonb)', jsonb_build_object(
      'nombre', 'ZZ agp ' || gen_random_uuid(), 'puesto', 'deposito', 'sucursal_id', current_setting('agp.s1')::bigint,
      'de_las_dos', false, 'cuil', NULL, 'fecha_ingreso', NULL, 'telefono', NULL, 'usuario_id', NULL,
      'cliente_id', NULL, 'vehiculo_id', NULL, 'saldo_inicial', NULL,
      'arreglo', jsonb_build_object('vigente_desde', (date_trunc('month', public._tablero_hoy()::timestamp) - interval '1 month')::date,
                                    'sueldo', p_sueldo, 'frecuencia', 'mensual', 'comisiona', p_sueldo = 0)) || p))::bigint;
  $f$;

  CREATE FUNCTION pg_temp.mov_sql(p_emp bigint, p jsonb) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.registrar_movimiento_empleado(p_empleado_id => %s, p_movimiento => %L::jsonb)', p_emp, p);
  $f$;
  CREATE FUNCTION pg_temp.mov(p_emp bigint, p jsonb) RETURNS bigint LANGUAGE sql AS $f$
    SELECT pg_temp.como(pg_temp.mov_sql(p_emp, p))::bigint;
  $f$;

  -- ¿El server ya acepta los tipos nuevos? Un aguinaldo cualquiera, que se deshace.
  CREATE FUNCTION pg_temp.hay_tipo() RETURNS boolean LANGUAGE sql AS $f$
    SELECT current_setting('agp.hay')::boolean;
  $f$;
  -- El aguinaldo o el premio; si todavía no existe el tipo, el ajuste a favor de hoy.
  CREATE FUNCTION pg_temp.extra(p_emp bigint, p_tipo text, p_monto numeric, p_fecha date) RETURNS bigint LANGUAGE sql AS $f$
    SELECT pg_temp.mov(p_emp, jsonb_build_object('tipo', CASE WHEN pg_temp.hay_tipo() THEN p_tipo ELSE 'ajuste' END,
      'monto', p_monto, 'fecha', p_fecha, 'observacion', CASE WHEN p_tipo = 'premio' THEN 'Premio del ensayo'
                                                              WHEN NOT pg_temp.hay_tipo() THEN 'Aguinaldo' END));
  $f$;

  -- La propuesta de la próxima liquidación, como la ve la pantalla.
  CREATE FUNCTION pg_temp.pv(p_emp bigint) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT pg_temp.como(format('SELECT public.previsualizar_liquidacion(p_empleado_id => %s)', p_emp))::jsonb;
  $f$;
  -- Liquida lo próximo como ModalLiquidar: paga p_pago, con el sueldo p_sueldo y su motivo si se corrige.
  CREATE FUNCTION pg_temp.lq(p_emp bigint, p_pago numeric, p_sueldo numeric DEFAULT NULL, p_motivo text DEFAULT NULL)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE
    v     jsonb := pg_temp.pv(p_emp);
    v_pro numeric := (v#>>'{sueldo,propuesto}')::numeric;
    v_sue numeric := COALESCE(p_sueldo, v_pro);
  BEGIN
    RETURN pg_temp.como(format('SELECT public.liquidar_empleado(p_empleado_id => %s, p_liquidacion => %L::jsonb)', p_emp,
      jsonb_build_object('desde', v#>>'{periodo,desde}', 'hasta', v#>>'{periodo,hasta}', 'sueldo', v_sue,
                         'motivo_sueldo', p_motivo, 'pago', p_pago, 'fecha_pago', public._tablero_hoy(),
                         'a_pagar_esperado', (v->>'a_pagar')::numeric + v_sue - v_pro)))::bigint;
  END $f$;
  CREATE FUNCTION pg_temp.an(p_liq bigint, p_conservar boolean) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM pg_temp.como(format('SELECT public.anular_liquidacion(p_liquidacion_id => %s, p_motivo => %L, p_conservar_pago => %L)',
                                p_liq, 'Ensayo agp', p_conservar));
  END $f$;

  CREATE FUNCTION pg_temp.saldo(p_emp bigint) RETURNS numeric LANGUAGE sql AS $f$
    SELECT COALESCE(sum(monto), 0) FROM public.empleado_movimientos WHERE empleado_id = p_emp;
  $f$;
  CREATE FUNCTION pg_temp.pagado(p_emp bigint) RETURNS numeric LANGUAGE sql AS $f$
    SELECT -COALESCE(sum(monto), 0) FROM public.empleado_movimientos WHERE empleado_id = p_emp AND tipo = 'pago';
  $f$;

  -- El estado de resultados de un mes (p_suc NULL: la Red), resumido a lo que mira el ensayo.
  CREATE FUNCTION pg_temp.er(p_mes date, p_suc bigint, p_uid uuid DEFAULT NULL) RETURNS jsonb LANGUAGE plpgsql AS $f$
  DECLARE
    v jsonb := pg_temp.como(format('SELECT public.estado_resultados(p_sucursal_id => %s, p_mes => %L)',
                                   COALESCE(p_suc::text, 'NULL::bigint'), p_mes), p_uid)::jsonb;
  BEGIN
    RETURN jsonb_build_object(
      'personal', (v#>>'{actual,personal,total}')::numeric,
      'extras', COALESCE((v#>>'{actual,aguinaldo_premios,total}')::numeric, 0),
      'resultado', (v#>>'{actual,resultado_sucursal}')::numeric,
      'ganancia', (v#>>'{actual,ganancia}')::numeric,
      'sueldos', v#>'{actual,personal,empleados}',
      'renglones', COALESCE(v#>'{actual,aguinaldo_premios,empleados}', '[]'::jsonb),
      'items', v#>'{actual,compartidos,items}',
      'con_sueldo', (v#>>'{aviso,empleados,con_sueldo}')::int,
      'sin_liquidar', (v#>>'{aviso,empleados,sin_liquidar}')::int,
      'faltan', v#>'{aviso,personal}');
  END $f$;
  -- Cuánto cambió un número entre dos fotos.
  CREATE FUNCTION pg_temp.d(p_a jsonb, p_b jsonb, p_k text) RETURNS numeric LANGUAGE sql AS $f$
    SELECT (p_b->>p_k)::numeric - (p_a->>p_k)::numeric;
  $f$;
  -- El renglón de un empleado en una lista (NULL si no está).
  CREATE FUNCTION pg_temp.de(p_lista jsonb, p_emp bigint) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT x FROM jsonb_array_elements(p_lista) x WHERE (x->>'empleado_id')::bigint = p_emp;
  $f$;

  PERFORM set_config('agp.hay', 'false', true);
  IF pg_temp.como('SELECT current_user || '' '' || auth.uid() || '' '' || public.current_sucursal_id()')
       IS DISTINCT FROM format('authenticated %s %s', v_ua, v_s1)
     OR pg_temp.error('SELECT 1/0') = '' OR pg_temp.error('SELECT 1') <> ''
     OR cardinality(pg_temp.chk(NULL, 'x')) <> 1
     OR current_user = 'authenticated' THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · los ayudantes del ensayo no hacen lo que dicen';
  END IF;
  PERFORM pg_temp.como('SELECT 1');
  v_ch0 := (public.auditoria_integridad()->>'critical_high_en_rojo')::int;

  -- ============================================= 1 · se cargan aparte, con su tipo ===
  e := pg_temp.alta(1000);
  v_r := pg_temp.error(pg_temp.mov_sql(e, jsonb_build_object('tipo', 'aguinaldo', 'monto', 500, 'fecha', v_f)));
  PERFORM set_config('agp.hay', (v_r = '')::text, true);
  v_fallas := v_fallas || pg_temp.chk(v_r = '', format('1 el aguinaldo no se puede cargar aparte: «%s»', v_r));
  v_r := pg_temp.error(pg_temp.mov_sql(e, jsonb_build_object('tipo', 'premio', 'monto', 100, 'fecha', v_f, 'observacion', 'Cumplió la meta')));
  v_fallas := v_fallas || pg_temp.chk(v_r = '', format('1 el premio no se puede cargar aparte: «%s»', v_r));

  -- ================================================================ 2 · se pagan solos ===
  BEGIN
    e := pg_temp.alta(1000);
    v_mov := pg_temp.extra(e, 'aguinaldo', 500, v_f);
    v_fallas := v_fallas || pg_temp.chk((SELECT tipo FROM empleado_movimientos WHERE id = v_mov) = 'aguinaldo' AND pg_temp.saldo(e) = 500,
      format('2 el aguinaldo queda en la cuenta como «%s»', (SELECT tipo FROM empleado_movimientos WHERE id = v_mov)));
    PERFORM pg_temp.mov(e, jsonb_build_object('tipo', 'pago', 'monto', 500, 'fecha', v_f));
    v_fallas := v_fallas || pg_temp.chk(pg_temp.saldo(e) = 0,
      format('2 cargado y pagado, la cuenta tiene que quedar en 0 y quedó en %s', pg_temp.saldo(e)));
    v_j := pg_temp.pv(e);
    v_fallas := v_fallas || pg_temp.chk((v_j->>'a_pagar')::numeric = 1000,
      format('2 con el aguinaldo ya pagado la liquidación tiene que pedir sólo el sueldo, 1.000, y pide %s', v_j->>'a_pagar'));
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    v_fallas := v_fallas || format('2 no se pudo probar: %s', SQLERRM);
  END;

  -- ================================== 3 y 4 · junto con el sueldo, y el estado de resultados ===
  BEGIN
    a := pg_temp.er(v_m, v_s1);
    e := pg_temp.alta(1000);
    PERFORM pg_temp.extra(e, 'aguinaldo', 500, v_f);
    PERFORM pg_temp.extra(e, 'premio', 100, v_f);
    v_j := pg_temp.pv(e);
    v_fallas := v_fallas || pg_temp.chk((v_j#>>'{sueldo,propuesto}')::numeric = 1000 AND (v_j->>'a_pagar')::numeric = 1600,
      format('3 la propuesta tiene que decir sueldo 1.000 y a pagar 1.600, y dice %s y %s', v_j#>>'{sueldo,propuesto}', v_j->>'a_pagar'));
    v_fallas := v_fallas || pg_temp.chk(
      (SELECT jsonb_object_agg(x->>'tipo', (x->>'monto')::numeric) FROM jsonb_array_elements(v_j->'movimientos') x)
        = '{"aguinaldo": 500.00, "premio": 100.00}'::jsonb,
      format('3 la propuesta tiene que traer un renglón de aguinaldo y uno de premio, y trae: %s',
             (SELECT string_agg(format('%s %s', x->>'tipo', x->>'monto'), ', ') FROM jsonb_array_elements(v_j->'movimientos') x)));
    v_liq := pg_temp.lq(e, 1600);
    v_fallas := v_fallas || pg_temp.chk(
      (SELECT c.monto = 1000 AND c.detalle->>'motivo' IS NULL FROM empleado_liquidacion_conceptos c
        WHERE c.liquidacion_id = v_liq AND c.concepto = 'sueldo') AND pg_temp.saldo(e) = 0,
      '3 al liquidar, el sueldo queda en 1.000 sin motivo y la cuenta en 0');

    b := pg_temp.er(v_m, v_s1);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.d(a, b, 'personal') = 1000,
      format('4 Personal (sueldos) tiene que sumar 1.000 y suma %s', pg_temp.d(a, b, 'personal')));
    v_fallas := v_fallas || pg_temp.chk(pg_temp.d(a, b, 'extras') = 600,
      format('4 el estado de resultados tiene que mostrar 600 de aguinaldo y premios, y muestra %s', pg_temp.d(a, b, 'extras')));
    v_x := pg_temp.de(b->'renglones', e);
    v_fallas := v_fallas || pg_temp.chk((v_x->>'aguinaldo')::numeric = 500 AND (v_x->>'premio')::numeric = 100 AND (v_x->>'monto')::numeric = 600,
      format('4 al abrirlo tiene que decir aguinaldo 500 y premio 100 de ese empleado, y dice %s', COALESCE(v_x::text, 'nada')));
    v_fallas := v_fallas || pg_temp.chk(pg_temp.d(a, b, 'resultado') = -1600 AND pg_temp.d(a, b, 'ganancia') = -1600,
      format('4 el resultado y la ganancia tienen que bajar 1.600 y bajan %s y %s', -pg_temp.d(a, b, 'resultado'), -pg_temp.d(a, b, 'ganancia')));

    -- 5c · el mes siguiente: del mes anterior se le reclama el sueldo, no el sueldo más el aguinaldo.
    v_x := pg_temp.de(pg_temp.er(v_h, v_s1)->'faltan', e);
    v_fallas := v_fallas || pg_temp.chk((v_x->>'monto_anterior')::numeric = 1000,
      format('5c al mes siguiente, lo que falta de este empleado es su sueldo, 1.000, y dice %s', COALESCE(v_x->>'monto_anterior', 'nada')));

    -- 6a · anular con la plata ya entregada.
    PERFORM pg_temp.an(v_liq, true);
    b := pg_temp.er(v_m, v_s1);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.d(a, b, 'personal') = 0 AND pg_temp.d(a, b, 'extras') = 600,
      format('6a anulado el sueldo, Personal tiene que volver a 0 y aguinaldo y premios quedar en 600: quedan %s y %s',
             pg_temp.d(a, b, 'personal'), pg_temp.d(a, b, 'extras')));
    v_j := pg_temp.pv(e);
    v_fallas := v_fallas || pg_temp.chk((v_j->>'a_pagar')::numeric = 0,
      format('6a con la plata ya entregada la propuesta tiene que dar 0 y pide %s', v_j->>'a_pagar'));
    PERFORM pg_temp.lq(e, 0);
    b := pg_temp.er(v_m, v_s1);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.saldo(e) = 0 AND pg_temp.pagado(e) = 1600 AND pg_temp.d(a, b, 'personal') = 1000
                                        AND pg_temp.d(a, b, 'extras') = 600,
      format('6a liquidado otra vez: cuenta 0, pagado 1.600 una sola vez, 1.000 y 600; dio cuenta %s, pagado %s, %s y %s',
             pg_temp.saldo(e), pg_temp.pagado(e), pg_temp.d(a, b, 'personal'), pg_temp.d(a, b, 'extras')));
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    v_fallas := v_fallas || format('3, 4, 5c y 6a no se pudieron terminar: %s', SQLERRM);
  END;

  -- ================================================================= 5 · no es sueldo ===
  BEGIN
    a := pg_temp.er(v_m, v_s1);
    e := pg_temp.alta(1000);
    PERFORM pg_temp.extra(e, 'aguinaldo', 500, v_f);
    b := pg_temp.er(v_m, v_s1);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.d(a, b, 'con_sueldo') = 1 AND pg_temp.d(a, b, 'sin_liquidar') = 1
                                        AND pg_temp.d(a, b, 'personal') = 0 AND pg_temp.d(a, b, 'extras') = 500,
      format('5a con el aguinaldo cargado y el sueldo sin liquidar: 1 con sueldo, 1 sin liquidar, Personal 0 y aguinaldo 500; dio %s, %s, %s y %s',
             pg_temp.d(a, b, 'con_sueldo'), pg_temp.d(a, b, 'sin_liquidar'), pg_temp.d(a, b, 'personal'), pg_temp.d(a, b, 'extras')));

    a := b;
    e := pg_temp.alta(0);
    PERFORM pg_temp.extra(e, 'aguinaldo', 500, v_f);
    b := pg_temp.er(v_m, v_s1);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.d(a, b, 'con_sueldo') = 0 AND pg_temp.d(a, b, 'sin_liquidar') = 0 AND pg_temp.d(a, b, 'extras') = 500,
      format('5b el que cobra sólo comisión, con aguinaldo: 0 con sueldo, 0 sin liquidar y aguinaldo 500; dio %s, %s y %s',
             pg_temp.d(a, b, 'con_sueldo'), pg_temp.d(a, b, 'sin_liquidar'), pg_temp.d(a, b, 'extras')));
    v_fallas := v_fallas || pg_temp.chk(pg_temp.de(pg_temp.er(v_h, v_s1)->'faltan', e) IS NULL,
      '5c al mes siguiente se reclama como faltante el aguinaldo del mes anterior');
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    v_fallas := v_fallas || format('5 no se pudo probar: %s', SQLERRM);
  END;

  -- ==================================================== 6b · anular, y la plata volvió ===
  BEGIN
    a := pg_temp.er(v_m, v_s1);
    e := pg_temp.alta(1000);
    PERFORM pg_temp.extra(e, 'aguinaldo', 500, v_f);
    PERFORM pg_temp.extra(e, 'premio', 100, v_f);
    v_liq := pg_temp.lq(e, 1600);
    PERFORM pg_temp.an(v_liq, false);
    v_j := pg_temp.pv(e);
    b := pg_temp.er(v_m, v_s1);
    v_fallas := v_fallas || pg_temp.chk((v_j->>'a_pagar')::numeric = 1600 AND pg_temp.saldo(e) = 600 AND pg_temp.d(a, b, 'extras') = 600,
      format('6b si la plata volvió: la propuesta pide 1.600, la cuenta queda en 600 y el mes sigue con 600; dio %s, %s y %s',
             v_j->>'a_pagar', pg_temp.saldo(e), pg_temp.d(a, b, 'extras')));
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    v_fallas := v_fallas || format('6b no se pudo probar: %s', SQLERRM);
  END;

  -- ======================================================== 7 · uno mal cargado se revierte ===
  BEGIN
    a := pg_temp.er(v_m, v_s1);
    v_x := pg_temp.er(v_h, v_s1);
    e := pg_temp.alta(1000);
    v_mov := pg_temp.extra(e, 'aguinaldo', 500, v_f);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.d(a, pg_temp.er(v_m, v_s1), 'extras') = 500,
      '7 antes de revertirlo, el aguinaldo tiene que estar en el mes (si no, esto no prueba nada)');
    PERFORM pg_temp.como(format('SELECT public.revertir_movimiento_empleado(p_movimiento_id => %s, p_motivo => %L)', v_mov, 'Cargado dos veces'));
    b := pg_temp.er(v_m, v_s1);
    v_j := pg_temp.er(v_h, v_s1);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.saldo(e) = 0 AND pg_temp.d(a, b, 'extras') = 0 AND pg_temp.d(v_x, v_j, 'extras') = 0
                                        AND pg_temp.d(v_x, v_j, 'ganancia') = 0,
      format('7 revertido: cuenta 0, y 0 en su mes y en el mes en que se revirtió; dio cuenta %s, %s y %s',
             pg_temp.saldo(e), pg_temp.d(a, b, 'extras'), pg_temp.d(v_x, v_j, 'extras')));
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    v_fallas := v_fallas || format('7 no se pudo probar: %s', SQLERRM);
  END;

  -- ================================================================ 8 · las sucursales ===
  BEGIN
    a := pg_temp.er(v_m, v_s1);
    v_x := pg_temp.er(v_m, v_s2);
    e := pg_temp.alta(1000);
    PERFORM pg_temp.extra(e, 'aguinaldo', 500, v_f);
    PERFORM pg_temp.lq(e, 0);
    PERFORM pg_temp.como(format('SELECT public.guardar_empleado(p_empleado => %L::jsonb)',
                                (SELECT jsonb_build_object('id', x.id, 'nombre', x.nombre, 'puesto', x.puesto, 'sucursal_id', v_s2, 'de_las_dos', false)
                                   FROM empleados x WHERE x.id = e)));
    IF (SELECT sucursal_id FROM empleados WHERE id = e) <> v_s2 THEN
      RAISE EXCEPTION 'el empleado no se pasó de sucursal';
    END IF;
    b := pg_temp.er(v_m, v_s1);
    v_j := pg_temp.er(v_m, v_s2);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.d(a, b, 'extras') = 500 AND pg_temp.d(v_x, v_j, 'extras') = 0,
      format('8a si después se pasa de sucursal, los 500 quedan en la de antes; dio %s en la de antes y %s en la nueva',
             pg_temp.d(a, b, 'extras'), pg_temp.d(v_x, v_j, 'extras')));

    -- 8d · lo mismo si después pasa a ser de las dos: lo ya cargado no se reparte.
    a := b;
    e := pg_temp.alta(1000);
    PERFORM pg_temp.extra(e, 'aguinaldo', 500, v_f);
    PERFORM pg_temp.lq(e, 0);
    PERFORM pg_temp.como(format('SELECT public.guardar_empleado(p_empleado => %L::jsonb)',
                                (SELECT jsonb_build_object('id', x.id, 'nombre', x.nombre, 'puesto', x.puesto, 'sucursal_id', v_s1, 'de_las_dos', true,
                                          'reparto', jsonb_build_array(jsonb_build_object('sucursal_id', v_s1, 'porcentaje', 80),
                                                                       jsonb_build_object('sucursal_id', v_s2, 'porcentaje', 20)))
                                   FROM empleados x WHERE x.id = e)));
    IF NOT (SELECT de_las_dos FROM empleados WHERE id = e) THEN
      RAISE EXCEPTION 'el empleado no pasó a ser de las dos';
    END IF;
    b := pg_temp.er(v_m, v_s1);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.d(a, b, 'extras') = 500 AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(b->'items') x WHERE x->>'tipo' = 'aguinaldo' AND (x->>'ref_id')::bigint = e),
      format('8d si después pasa a ser de las dos, los 500 quedan enteros en su sucursal; quedaron %s', pg_temp.d(a, b, 'extras')));

    e := pg_temp.alta(1000, jsonb_build_object('de_las_dos', true, 'reparto', jsonb_build_array(
           jsonb_build_object('sucursal_id', v_s1, 'porcentaje', 80), jsonb_build_object('sucursal_id', v_s2, 'porcentaje', 20))));
    PERFORM pg_temp.lq(e, 0);
    a := pg_temp.er(v_m, v_s1);
    v_x := pg_temp.er(v_m, v_s2);
    PERFORM pg_temp.extra(e, 'aguinaldo', 500, v_f);
    b := pg_temp.er(v_m, v_s1);
    v_j := pg_temp.er(v_m, v_s2);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.d(a, b, 'ganancia') = -400 AND pg_temp.d(v_x, v_j, 'ganancia') = -100
                                        AND pg_temp.d(a, b, 'extras') = 0,
      format('8b el de las dos (80/20): 400 a una y 100 a la otra, en lo compartido; bajó %s y %s',
             -pg_temp.d(a, b, 'ganancia'), -pg_temp.d(v_x, v_j, 'ganancia')));
    v_fallas := v_fallas || pg_temp.chk(
      (SELECT jsonb_object_agg(x->>'tipo', (x->>'monto')::numeric) FROM jsonb_array_elements(b->'items') x WHERE (x->>'ref_id')::bigint = e AND x->>'tipo' <> 'gasto')
        = '{"sueldo": 1000.00, "aguinaldo": 500.00}'::jsonb,
      format('8b en lo compartido van el sueldo 1.000 y, aparte, el aguinaldo 500; dice %s',
             (SELECT string_agg(format('%s %s', x->>'tipo', x->>'monto'), ', ') FROM jsonb_array_elements(b->'items') x WHERE (x->>'ref_id')::bigint = e AND x->>'tipo' <> 'gasto')));

    -- 8c · un admin sólo de la primera sucursal ve el monto, no de quién es.
    v_ua1 := pg_temp.u('admin');
    b := pg_temp.er(v_m, v_s1, v_ua1);
    v_fallas := v_fallas || pg_temp.chk(
      EXISTS (SELECT 1 FROM jsonb_array_elements(b->'items') x WHERE x->>'tipo' = 'aguinaldo' AND (x->>'monto')::numeric = 500)
      AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(b->'items') x
                       WHERE x->>'tipo' IN ('aguinaldo', 'premio') AND (x->>'ref_id' IS NOT NULL OR x::text LIKE '%ZZ agp%')),
      format('8c el admin de una sola sucursal ve el aguinaldo del de las dos sin su nombre; ve %s',
             COALESCE((SELECT string_agg(x->>'concepto', ', ') FROM jsonb_array_elements(b->'items') x WHERE x->>'tipo' IN ('aguinaldo', 'premio')), 'nada')));
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    v_fallas := v_fallas || format('8 no se pudo probar: %s', SQLERRM);
  END;

  -- ========================================================== 9 · las reglas de la carga ===
  BEGIN
    e := pg_temp.alta(1000);
    v_enc := pg_temp.u('encargado');
    v_prop := pg_temp.u('admin');
    v_eprop := pg_temp.alta(1000, jsonb_build_object('usuario_id', v_prop));
    FOR v_que, v_r, v_rub IN
      SELECT x.que, pg_temp.error(pg_temp.mov_sql(COALESCE(x.emp, e), x.m), x.uid), x.espera
        FROM (VALUES
          ('aguinaldo en 0', NULL::bigint, NULL::uuid, jsonb_build_object('tipo', 'aguinaldo', 'monto', 0, 'fecha', v_f), 'mayor a cero'),
          ('aguinaldo negativo', NULL, NULL, jsonb_build_object('tipo', 'aguinaldo', 'monto', -500, 'fecha', v_f), 'mayor a cero'),
          ('premio negativo', NULL, NULL, jsonb_build_object('tipo', 'premio', 'monto', -100, 'fecha', v_f, 'observacion', 'x'), 'mayor a cero'),
          ('aguinaldo NaN', NULL, NULL, jsonb_build_object('tipo', 'aguinaldo', 'monto', 'NaN', 'fecha', v_f), 'formato inválido'),
          ('premio sin por qué', NULL, NULL, jsonb_build_object('tipo', 'premio', 'monto', 100, 'fecha', v_f), 'por qué'),
          ('aguinaldo de mañana', NULL, NULL, jsonb_build_object('tipo', 'aguinaldo', 'monto', 500, 'fecha', v_hoy + 1), 'no puede ser futura'),
          ('aguinaldo de hace 61 días', NULL, NULL, jsonb_build_object('tipo', 'aguinaldo', 'monto', 500, 'fecha', v_hoy - 61), '60 días'),
          ('lo carga un encargado', NULL, v_enc, jsonb_build_object('tipo', 'aguinaldo', 'monto', 500, 'fecha', v_f), 'Sólo un admin'),
          ('un admin se lo carga a sí mismo', v_eprop, v_prop, jsonb_build_object('tipo', 'aguinaldo', 'monto', 500, 'fecha', v_f), 'Tu propia cuenta')
        ) x(que, emp, uid, m, espera)
    LOOP
      v_fallas := v_fallas || pg_temp.chk(position(v_rub IN v_r) > 0, format('9 %s: se esperaba «%s» y dice «%s»', v_que, v_rub, v_r));
    END LOOP;

    -- El reintento con la misma clave: uno solo.
    v_clave := gen_random_uuid();
    v_r := format('SELECT public.registrar_movimiento_empleado(p_empleado_id => %s, p_movimiento => %L::jsonb, p_clave => %L)', e,
                  jsonb_build_object('tipo', CASE WHEN pg_temp.hay_tipo() THEN 'aguinaldo' ELSE 'ajuste' END, 'monto', 500, 'fecha', v_f,
                                     'observacion', 'Aguinaldo'), v_clave);
    v_mov := pg_temp.como(v_r)::bigint;
    v_mov2 := pg_temp.como(v_r)::bigint;
    v_fallas := v_fallas || pg_temp.chk(v_mov = v_mov2 AND pg_temp.saldo(e) = 500,
      format('9 el reintento lo cargó dos veces: la cuenta quedó en %s', pg_temp.saldo(e)));

    -- El que se fue cobra su aguinaldo proporcional.
    a := pg_temp.er(v_m, v_s1);
    e := pg_temp.alta(1000);
    UPDATE empleados SET activo = false, fecha_baja = v_m + 14 WHERE id = e;
    PERFORM pg_temp.extra(e, 'aguinaldo', 250, v_f);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.saldo(e) = 250 AND pg_temp.d(a, pg_temp.er(v_m, v_s1), 'extras') = 250,
      format('9 al dado de baja se le carga el proporcional, 250, y resta en el mes; restó %s', pg_temp.d(a, pg_temp.er(v_m, v_s1), 'extras')));
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    v_fallas := v_fallas || format('9 no se pudo terminar: %s', SQLERRM);
  END;

  -- ================================================= 10 · lo ya cargado sumado al sueldo ===
  BEGIN
    a := pg_temp.er(v_m, v_s1);
    e := pg_temp.alta(1000);
    v_liq := pg_temp.lq(e, 1500, 1500, 'Sueldo más aguinaldo');
    b := pg_temp.er(v_m, v_s1);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.d(a, b, 'personal') = 1500 AND pg_temp.d(a, b, 'extras') = 0,
      format('10 lo sumado al sueldo no se separa solo: Personal 1.500 y aguinaldo 0; dio %s y %s',
             pg_temp.d(a, b, 'personal'), pg_temp.d(a, b, 'extras')));
    PERFORM pg_temp.an(v_liq, true);
    PERFORM pg_temp.extra(e, 'aguinaldo', 500, v_f);
    v_j := pg_temp.pv(e);
    PERFORM pg_temp.lq(e, 0);
    v_x := pg_temp.er(v_m, v_s1);
    v_fallas := v_fallas || pg_temp.chk((v_j->>'a_pagar')::numeric = 0 AND pg_temp.saldo(e) = 0 AND pg_temp.pagado(e) = 1500
                                        AND pg_temp.d(a, v_x, 'personal') = 1000 AND pg_temp.d(a, v_x, 'extras') = 500
                                        AND pg_temp.d(b, v_x, 'ganancia') = 0,
      format('10 para separarlo: anular dejando el pago, cargar el aguinaldo y liquidar. Tiene que dar 1.000 y 500, sin pagar de nuevo ni cambiar la ganancia; dio %s y %s, propuesta %s, y la ganancia cambió %s',
             pg_temp.d(a, v_x, 'personal'), pg_temp.d(a, v_x, 'extras'), v_j->>'a_pagar', pg_temp.d(b, v_x, 'ganancia')));
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    v_fallas := v_fallas || format('10 no se pudo probar: %s', SQLERRM);
  END;

  -- ============================================================ 11 · los rubros de gasto ===
  FOREACH v_rub IN ARRAY ARRAY['Aguinaldo', 'SAC', 'S.A.C.', 'Pago de SAC', 'Aguinaldos junio', 'Premios', 'Premio', 'Premios al personal',
                               'Premio por presentismo', 'Premios vendedores'] LOOP
    v_r := pg_temp.error(format('SELECT public.guardar_rubro_gasto(p_rubro => %L::jsonb)', jsonb_build_object('nombre', v_rub, 'grupo', 'otros')));
    v_fallas := v_fallas || pg_temp.chk(v_r LIKE '%no son un gasto%', format('11 «%s» se puede crear como rubro de gasto: se contaría dos veces%s', v_rub,
                                                                              CASE WHEN v_r <> '' THEN ' (' || v_r || ')' ELSE '' END));
    IF v_r LIKE '%no son un gasto%' THEN
      v_fallas := v_fallas || pg_temp.chk(v_r LIKE '%cuenta del empleado%',
        format('11 «%s» se frena sin decir dónde se carga: «%s»', v_rub, v_r));
    END IF;
  END LOOP;
  FOREACH v_rub IN ARRAY ARRAY['ZZ Premios a clientes', 'ZZ Premios para sorteos', 'ZZ Premio del seguro del camión', 'ZZ Cargas sociales', 'ZZ Saco y embalajes'] LOOP
    v_r := pg_temp.error(format('SELECT public.guardar_rubro_gasto(p_rubro => %L::jsonb)', jsonb_build_object('nombre', v_rub, 'grupo', 'otros')));
    v_fallas := v_fallas || pg_temp.chk(v_r = '', format('11 «%s» es un gasto y no se puede crear: %s', v_rub, v_r));
  END LOOP;

  -- ================================================================ 13 · la revisión ===
  BEGIN
    -- 13a · el del mes pasado no resta en éste, ni al revés.
    a := pg_temp.er(v_m, v_s1);
    v_x := pg_temp.er(v_h, v_s1);
    e := pg_temp.alta(1000);
    PERFORM pg_temp.extra(e, 'aguinaldo', 500, v_f);
    v_mov := pg_temp.extra(e, 'premio', 100, v_h);
    b := pg_temp.er(v_m, v_s1);
    v_j := pg_temp.er(v_h, v_s1);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.d(a, b, 'extras') = 500 AND pg_temp.d(v_x, v_j, 'extras') = 100,
      format('13a 500 el mes pasado y 100 en éste; dio %s y %s', pg_temp.d(a, b, 'extras'), pg_temp.d(v_x, v_j, 'extras')));
    -- 13b
    PERFORM pg_temp.como(format('SELECT public.revertir_movimiento_empleado(p_movimiento_id => %s, p_motivo => %L)', v_mov, 'No correspondía'));
    v_fallas := v_fallas || pg_temp.chk(pg_temp.saldo(e) = 500 AND pg_temp.d(v_x, pg_temp.er(v_h, v_s1), 'extras') = 0,
      format('13b revertido el premio, la cuenta queda en 500 y el mes en 0; dio %s y %s', pg_temp.saldo(e),
             pg_temp.d(v_x, pg_temp.er(v_h, v_s1), 'extras')));

    -- 13c, 13d y 13e · uno de las dos, 80/20, sin ningún sueldo liquidado.
    a := pg_temp.er(v_m, v_s1);
    v_x := pg_temp.er(v_m, v_s2);
    v_red := pg_temp.er(v_m, NULL);
    e := pg_temp.alta(1000, jsonb_build_object('de_las_dos', true, 'reparto', jsonb_build_array(
           jsonb_build_object('sucursal_id', v_s1, 'porcentaje', 80), jsonb_build_object('sucursal_id', v_s2, 'porcentaje', 20))));
    PERFORM pg_temp.extra(e, 'aguinaldo', 500, v_f);
    PERFORM pg_temp.extra(e, 'premio', 100, v_f);
    b := pg_temp.er(v_m, v_s1);
    v_j := pg_temp.er(v_m, v_s2);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.d(a, b, 'ganancia') = -480 AND pg_temp.d(v_x, v_j, 'ganancia') = -120,
      format('13c aguinaldo 500 y premio 100 al 80/20: 480 y 120; bajó %s y %s', -pg_temp.d(a, b, 'ganancia'), -pg_temp.d(v_x, v_j, 'ganancia')));
    v_fallas := v_fallas || pg_temp.chk(
      (SELECT count(*) FROM jsonb_array_elements(pg_temp.er(v_m, v_s1, v_ua1)->'items') x
        WHERE x->>'tipo' = 'premio' AND (x->>'monto')::numeric = 100 AND x->>'detalle' IS NULL AND x->>'ref_id' IS NULL
          AND x->>'concepto' = 'Premio de un empleado de las dos sucursales') = 1,
      '13c el admin de una sola sucursal ve el premio sin el puesto ni de quién es');
    v_fallas := v_fallas || pg_temp.chk(pg_temp.d(v_red, pg_temp.er(v_m, NULL), 'ganancia') = -600,
      format('13e la Red tiene que bajar 600, la suma de las dos; bajó %s', -pg_temp.d(v_red, pg_temp.er(v_m, NULL), 'ganancia')));

    PERFORM pg_temp.como(format('SELECT public.guardar_empleado(p_empleado => %L::jsonb)',
                                (SELECT jsonb_build_object('id', x.id, 'nombre', x.nombre, 'puesto', x.puesto, 'sucursal_id', v_s1, 'de_las_dos', true,
                                          'reparto', jsonb_build_array(jsonb_build_object('sucursal_id', v_s1, 'porcentaje', 50),
                                                                       jsonb_build_object('sucursal_id', v_s2, 'porcentaje', 50)))
                                   FROM empleados x WHERE x.id = e)));
    b := pg_temp.er(v_m, v_s1);
    v_j := pg_temp.er(v_m, v_s2);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.d(a, b, 'ganancia') = -480 AND pg_temp.d(v_x, v_j, 'ganancia') = -120,
      format('13d pasarlo hoy a 50/50 no cambia el mes pasado, 480 y 120; quedó en %s y %s', -pg_temp.d(a, b, 'ganancia'), -pg_temp.d(v_x, v_j, 'ganancia')));
    a := pg_temp.er(v_h, v_s2);
    PERFORM pg_temp.extra(e, 'aguinaldo', 500, v_h);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.d(a, pg_temp.er(v_h, v_s2), 'ganancia') = -250,
      format('13d y desde este mes va por mitades, 250; bajó %s', -pg_temp.d(a, pg_temp.er(v_h, v_s2), 'ganancia')));
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    v_fallas := v_fallas || format('13 no se pudo probar: %s', SQLERRM);
  END;

  -- ======================================================================= 12 · los checks ===
  PERFORM pg_temp.como('SELECT 1');
  v_n := (public.auditoria_integridad()->>'critical_high_en_rojo')::int;
  v_fallas := v_fallas || pg_temp.chk(v_n = v_ch0, format('12 los checks de integridad en rojo pasaron de %s a %s', v_ch0, v_n));

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION E'ENSAYO FALLÓ (%)\n  %', cardinality(v_fallas), array_to_string(v_fallas, E'\n  ');
  END IF;
  RAISE EXCEPTION 'ENSAYO OK · aguinaldo y premios en renglón propio: 1 a 13';
END
$ensayo$;
