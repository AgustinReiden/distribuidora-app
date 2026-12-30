-- Ensayo: anular una liquidación ya pagada pregunta si la plata se entregó, y si se entregó conserva
-- el pago (decisión del dueño, 29/12/2026: «Sí, conservarlo»).
--
-- No deja rastro (salvo valores de secuencia): un único DO que termina SIEMPRE en una excepción.
-- Antes de la migración tiene que FALLAR en 0, 1, 1b, 4a, 6a, 7, 8, 9 y 11; los casos 2, 3, 4b, 5, 6b y
-- 10 describen lo que ya anda y no tiene que cambiar. Después, 'ENSAYO OK'. Corre en una base local con
-- la semilla de los ensayos o en una copia de prod.
--
-- El contrato: anular_liquidacion(p_liquidacion_id, p_motivo, p_conservar_pago).
--   p_conservar_pago true   la plata ya se entregó: el pago queda y la liquidación nueva lo descuenta.
--   p_conservar_pago false  la plata volvió: el pago se revierte, como hasta ahora.
--   sin respuesta (NULL)    sólo si no hay nada que preguntar: la liquidación no tiene pago, o salió de
--                           una rendición cerrada (queda siempre). Con un pago por decidir se rechaza: es
--                           una app de antes, que no avisa que el pago también se anula.
--
-- El ayudante `an` usa la respuesta si la función ya la acepta y, si no, llama a la firma de hoy: así,
-- antes de la migración, cada caso muestra qué pasa hoy y no sólo que falta el parámetro.
--
-- Personas: un admin activo de todas las sucursales activas (sale de la base). El ensayo crea en
-- auth.users los preventistas y los choferes. Los empleados, los movimientos, las liquidaciones, sus
-- anulaciones y la nota de crédito van por las RPC reales, como el front; los pedidos entregados, los
-- cobros y el cierre de una rendición se arman como postgres sobre las tablas.
-- L es el lunes de hace dos semanas; S1 = [L, L+6].
--
-- 0 · La firma: una sola anular_liquidacion, con la respuesta; authenticated sí, anon y PUBLIC no.
-- 1 · Pago de la oficina, conservado. Sueldo 500.000 + comisión 20.000 − adelanto 100.000 = 420.000
--     pagados. Al anular: el sueldo y la comisión se revierten, el pago no; la cuenta queda en
--     −520.000 (el adelanto y el pago); la propuesta muestra el pago, trae otra vez la comisión y pide
--     0. Al volver a liquidar, el empleado queda en 0 con 420.000 pagados una sola vez.
-- 1b · Lo mismo, corrigiendo el sueldo para abajo: pagó 70.000 y eran 60.000, queda debiendo 10.000.
-- 2 · Pago de la oficina que volvió: se revierte como hoy y la propuesta vuelve a pedir todo.
-- 3 · Pago de una rendición cerrada: queda, como hoy, se conteste lo que se conteste o nada.
-- 4 · Pago de una rendición abierta. 4a conservado: sigue saliendo de esa rendición y la propuesta lo
--     descuenta. 4b volvió: se revierte y el efectivo vuelve a la rendición, como hoy.
-- 5 · Liquidación sin pago: se anula con y sin respuesta, como hoy, y no aparece ningún pago.
-- 6 · El reintento, con la misma respuesta o con la otra: «ya está anulada», y no se mueve nada.
--     6a después de conservar; 6b después de revertir.
-- 7 · Una app de antes, sin la respuesta, con un pago por decidir: se rechaza y no cambia nada.
-- 8 · Dos anulaciones seguidas: la primera pagó 70.000 (conservado); la segunda, con el sueldo en
--     80.000, pagó la diferencia. Conservando, la propuesta descuenta los dos pagos; si volvió, se
--     revierte sólo el de la segunda y el primero sigue conservado.
-- 9 · Se conservó y al final la plata volvió: «Revertir» en la cuenta anda y la propuesta pide todo.
-- 10 · Conservar el pago no cambia lo que la anulación hace con una nota de crédito: la vigente que no
--      restaba por estar liquidada la boleta pasa a restar de la comisión.
-- 12 · Conservar el pago conserva sólo el pago: con un ajuste de comisión (la boleta ya liquidada bajó de
--      100.000 a 50.000), el ajuste de −1.000 se revierte y vuelve a la propuesta. (Agregado con la revisión.)
-- 13 · Contestar no le da permiso a nadie: quien no es admin no anula. (Agregado con la revisión.)
-- 11 · auditoria_integridad (corre al final): un pago conservado no pone en rojo LIQ-D ni ningún critical/high; y LIQ-D
--      sigue viendo lo que tiene que ver: un pago que volvió sin su reversa, y un sueldo sin su reversa
--      en una liquidación que conservó el pago.
--
-- Veredicto: 'ENSAYO OK' o 'ENSAYO FALLÓ …' con la lista de fallas, siempre como excepción.
--
--   docker exec -i <contenedor> psql -U postgres -d postgres -f - < scripts/test-anular-liquidacion-conserva-pago.sql

DO $ensayo$
DECLARE
  v_s1     bigint;
  v_ua     uuid;
  v_hoy    date := public._tablero_hoy();
  v_l      date := date_trunc('week', public._tablero_hoy()::timestamp)::date - 14;
  v_c1     bigint;
  v_prod   bigint;
  v_caja   bigint;
  v_u      uuid;
  v_tc     uuid;
  v_ta     uuid;
  e        bigint;
  v_ped    bigint;
  v_liq    bigint;
  v_liq2   bigint;
  v_nc     bigint;
  v_pago   bigint;
  v_liq1   bigint;   -- la del caso 1, para el control negativo del 11
  v_liqv   bigint;   -- la del caso 2, para el control negativo del 11
  v_j      jsonb;
  v_x      jsonb;
  v_r      text;
  v_n      int;
  v_d0     int;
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
  IF v_ua IS NULL THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · sin fixtures: hace falta un admin activo de todas las sucursales activas';
  END IF;
  -- La ficha de empleado de un admin real no se cruza con las del ensayo (nadie anula la propia).
  UPDATE empleados SET usuario_id = NULL WHERE usuario_id = v_ua;
  PERFORM set_config('acp.ua', v_ua::text, true);
  PERFORM set_config('acp.s1', v_s1::text, true);

  -- ---------------------------------------------------------------- helpers -
  CREATE FUNCTION pg_temp.claims() RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims',
                       json_build_object('sub', current_setting('acp.ua'), 'role', 'authenticated')::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', current_setting('acp.s1'))::text, true);
  END $f$;

  -- Una RPC como el front: el admin, con el rol authenticated.
  CREATE FUNCTION pg_temp.como(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE
    v text;
  BEGIN
    PERFORM pg_temp.claims();
    SET LOCAL ROLE authenticated;
    EXECUTE p_sql INTO v;
    RESET ROLE;
    RETURN v;
  END $f$;

  -- El mensaje con que falla la RPC, o '' si anda (y entonces lo hecho queda hecho).
  CREATE FUNCTION pg_temp.error(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM pg_temp.como(p_sql);
    RETURN '';
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    RETURN SQLERRM;
  END $f$;

  CREATE FUNCTION pg_temp.chk(p_ok boolean, p_que text) RETURNS text[] LANGUAGE sql AS $f$
    SELECT CASE WHEN p_ok IS TRUE THEN '{}'::text[] ELSE ARRAY[p_que] END;
  $f$;

  CREATE FUNCTION pg_temp.u(p_rol text) RETURNS uuid LANGUAGE plpgsql AS $f$
  DECLARE
    v uuid := gen_random_uuid();
  BEGIN
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'acp-' || v || '@ensayo.invalid',
            jsonb_build_object('rol', p_rol, 'sucursal_id', current_setting('acp.s1')::bigint),
            jsonb_build_object('nombre', 'ZZ acp ' || p_rol), now(), now());
    RETURN v;
  END $f$;

  -- El alta como ModalEmpleado: cobra por semana desde L.
  CREATE FUNCTION pg_temp.alta(p_sueldo numeric, p_usuario uuid DEFAULT NULL) RETURNS bigint LANGUAGE sql AS $f$
    SELECT pg_temp.como(format('SELECT public.guardar_empleado(p_empleado => %L::jsonb)', jsonb_build_object(
      'nombre', 'ZZ acp ' || gen_random_uuid(), 'puesto', 'preventista', 'sucursal_id', current_setting('acp.s1')::bigint,
      'de_las_dos', false, 'cuil', NULL, 'fecha_ingreso', NULL, 'telefono', NULL, 'usuario_id', p_usuario,
      'cliente_id', NULL, 'vehiculo_id', NULL, 'saldo_inicial', NULL,
      'arreglo', jsonb_build_object('vigente_desde', date_trunc('week', public._tablero_hoy()::timestamp)::date - 14,
                                    'sueldo', p_sueldo, 'frecuencia', 'semanal', 'comisiona', p_usuario IS NOT NULL))))::bigint;
  $f$;

  CREATE FUNCTION pg_temp.mov(p_emp bigint, p jsonb) RETURNS bigint LANGUAGE sql AS $f$
    SELECT pg_temp.como(format('SELECT public.registrar_movimiento_empleado(p_empleado_id => %s, p_movimiento => %L::jsonb)',
                               p_emp, p))::bigint;
  $f$;

  CREATE FUNCTION pg_temp.plata(p_t uuid, p_d date) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_object('origen_pago', 'rendicion', 'rendicion_transportista_id', p_t, 'rendicion_fecha', p_d);
  $f$;

  -- La propuesta de la próxima liquidación, como la ve la pantalla.
  CREATE FUNCTION pg_temp.pv(p_emp bigint) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT pg_temp.como(format('SELECT public.previsualizar_liquidacion(p_empleado_id => %s)', p_emp))::jsonb;
  $f$;
  CREATE FUNCTION pg_temp.a_pagar(p_emp bigint) RETURNS numeric LANGUAGE sql AS $f$
    SELECT (pg_temp.pv(p_emp)->>'a_pagar')::numeric;
  $f$;

  -- Liquida lo próximo como ModalLiquidar: paga p_pago, con el sueldo p_sueldo si se corrige.
  CREATE FUNCTION pg_temp.lq(p_emp bigint, p_pago numeric, p_plata jsonb DEFAULT '{}', p_sueldo numeric DEFAULT NULL)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE
    v     jsonb := pg_temp.pv(p_emp);
    v_pro numeric := (v#>>'{sueldo,propuesto}')::numeric;
    v_sue numeric := COALESCE(p_sueldo, v_pro);
  BEGIN
    RETURN pg_temp.como(format('SELECT public.liquidar_empleado(p_empleado_id => %s, p_liquidacion => %L::jsonb)', p_emp,
      jsonb_build_object('desde', v#>>'{periodo,desde}', 'hasta', v#>>'{periodo,hasta}', 'sueldo', v_sue,
                         'motivo_sueldo', CASE WHEN v_sue <> v_pro THEN 'Ensayo: sueldo corregido' END, 'pago', p_pago,
                         'fecha_pago', public._tablero_hoy(),
                         'a_pagar_esperado', (v->>'a_pagar')::numeric + v_sue - v_pro) || p_plata))::bigint;
  END $f$;

  -- Anular contestando si la plata ya se entregó. Si la función todavía no acepta la respuesta, la de hoy.
  CREATE FUNCTION pg_temp.an(p_liq bigint, p_conservar boolean) RETURNS text LANGUAGE sql AS $f$
    SELECT CASE WHEN to_regprocedure('public.anular_liquidacion(bigint,text,boolean)') IS NOT NULL
                THEN format('SELECT public.anular_liquidacion(p_liquidacion_id => %s, p_motivo => %L, p_conservar_pago => %s)',
                            p_liq, 'Ensayo acp', COALESCE(p_conservar::text, 'NULL::boolean'))
                ELSE format('SELECT public.anular_liquidacion(p_liquidacion_id => %s, p_motivo => %L)', p_liq, 'Ensayo acp') END;
  $f$;
  -- La llamada de una app de antes: sin la respuesta.
  CREATE FUNCTION pg_temp.an_vieja(p_liq bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.anular_liquidacion(p_liquidacion_id => %s, p_motivo => %L)', p_liq, 'Ensayo acp');
  $f$;

  CREATE FUNCTION pg_temp.saldo(p_emp bigint) RETURNS numeric LANGUAGE sql AS $f$
    SELECT COALESCE(sum(monto), 0) FROM public.empleado_movimientos WHERE empleado_id = p_emp;
  $f$;
  -- La plata que figura entregada al empleado: los pagos menos los que se revirtieron.
  CREATE FUNCTION pg_temp.pagado(p_emp bigint) RETURNS numeric LANGUAGE sql AS $f$
    SELECT -COALESCE(sum(monto), 0) FROM public.empleado_movimientos WHERE empleado_id = p_emp AND tipo = 'pago';
  $f$;
  -- El movimiento del pago de una liquidación (el original, no una reversa).
  CREATE FUNCTION pg_temp.pago_de(p_liq bigint) RETURNS bigint LANGUAGE sql AS $f$
    SELECT id FROM public.empleado_movimientos WHERE liquidacion_id = p_liq AND tipo = 'pago' AND revierte_id IS NULL;
  $f$;
  CREATE FUNCTION pg_temp.revertido(p_mov bigint) RETURNS boolean LANGUAGE sql AS $f$
    SELECT EXISTS (SELECT 1 FROM public.empleado_movimientos WHERE revierte_id = p_mov);
  $f$;
  CREATE FUNCTION pg_temp.anulada(p_liq bigint) RETURNS boolean LANGUAGE sql AS $f$
    SELECT anulada_at IS NOT NULL FROM public.empleado_liquidaciones WHERE id = p_liq;
  $f$;
  -- La cuenta entera del empleado: para ver que algo no movió nada.
  CREATE FUNCTION pg_temp.foto(p_emp bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT md5(COALESCE((SELECT string_agg(m::text, '|' ORDER BY m.id) FROM public.empleado_movimientos m WHERE m.empleado_id = p_emp), '')
            || COALESCE((SELECT string_agg(l::text, '|' ORDER BY l.id) FROM public.empleado_liquidaciones l WHERE l.empleado_id = p_emp), '')
            || COALESCE((SELECT string_agg(x::text, '|' ORDER BY x.id) FROM public.empleado_liquidacion_lineas x WHERE x.empleado_id = p_emp), ''));
  $f$;

  -- Un pedido entregado de p_usr el día p_dia, por p_total.
  CREATE FUNCTION pg_temp.pedido(p_usr uuid, p_dia date, p_total numeric) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE
    v bigint;
  BEGIN
    PERFORM pg_temp.claims();
    INSERT INTO pedidos (cliente_id, sucursal_id, fecha, total, usuario_id, creado_por)
    VALUES (current_setting('acp.c1')::bigint, current_setting('acp.s1')::bigint, p_dia, 0, p_usr, p_usr) RETURNING id INTO v;
    INSERT INTO pedido_items (pedido_id, sucursal_id, producto_id, cantidad, precio_unitario, subtotal, costo_unitario_al_crear)
    VALUES (v, current_setting('acp.s1')::bigint, current_setting('acp.prod')::bigint, p_total / 100, 100, p_total, 60);
    UPDATE pedidos SET total = p_total WHERE id = v;
    UPDATE pedidos SET estado = 'entregado', retiro_deposito = true,
                       fecha_entrega = (p_dia + time '12:00') AT TIME ZONE 'America/Argentina/Buenos_Aires'
     WHERE id = v;
    RETURN v;
  END $f$;

  -- Un cobro en efectivo del chofer ese día (sobre la boleta grande del ensayo).
  CREATE FUNCTION pg_temp.cobro(p_t uuid, p_d date, p_monto numeric) RETURNS void LANGUAGE sql AS $f$
    SELECT pg_temp.claims();
    INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id)
    VALUES (current_setting('acp.c1')::bigint, current_setting('acp.caja')::bigint, p_monto, 'efectivo', p_d, p_t,
            current_setting('acp.s1')::bigint);
  $f$;
  CREATE FUNCTION pg_temp.a_entregar(p_t uuid, p_d date) RETURNS numeric LANGUAGE sql AS $f$
    SELECT public._rendicion_efectivo_a_entregar(current_setting('acp.s1')::bigint, p_t, p_d);
  $f$;

  CREATE FUNCTION pg_temp.rojos() RETURNS int LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM pg_temp.claims();
    RETURN (public.auditoria_integridad()->>'critical_high_en_rojo')::int;
  END $f$;
  CREATE FUNCTION pg_temp.liqd() RETURNS int LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM pg_temp.claims();
    RETURN (SELECT (c->>'violaciones')::int FROM jsonb_array_elements(public.auditoria_integridad()->'checks') c
             WHERE c->>'id' = 'LIQ-D');
  END $f$;

  IF pg_temp.como('SELECT current_user || '' '' || auth.uid() || '' '' || public.current_sucursal_id()')
       IS DISTINCT FROM format('authenticated %s %s', v_ua, v_s1)
     OR pg_temp.error('SELECT 1/0') = '' OR pg_temp.error('SELECT 1') <> ''
     OR cardinality(pg_temp.chk(NULL, 'x')) <> 1
     OR current_user = 'authenticated' THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · los ayudantes del ensayo no hacen lo que dicen';
  END IF;

  v_ch0 := pg_temp.rojos();
  v_d0  := pg_temp.liqd();

  -- ---------------------------------------------------------------- datos ---
  PERFORM pg_temp.claims();
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES ('ZZ acp C1', 'ZZ acp C1', 'Ensayo acp 1', v_s1) RETURNING id INTO v_c1;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES ('ZZ acp A', 100, 1000000, 60, v_s1) RETURNING id INTO v_prod;
  PERFORM set_config('acp.c1', v_c1::text, true);
  PERFORM set_config('acp.prod', v_prod::text, true);
  v_caja := pg_temp.pedido(v_ua, v_hoy - 10, 1000000);
  PERFORM set_config('acp.caja', v_caja::text, true);

  -- ================================================================= 0 · la firma ===
  v_fallas := v_fallas || pg_temp.chk(
    (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'anular_liquidacion') = 1
    AND to_regprocedure('public.anular_liquidacion(bigint,text,boolean)') IS NOT NULL,
    format('0 anular_liquidacion no recibe si la plata ya se entregó, o hay dos: %s',
           (SELECT string_agg(oid::regprocedure::text, ', ') FROM pg_proc
             WHERE pronamespace = 'public'::regnamespace AND proname = 'anular_liquidacion')));
  v_fallas := v_fallas || pg_temp.chk(
    (SELECT bool_and(has_function_privilege('authenticated', oid, 'EXECUTE') AND NOT has_function_privilege('anon', oid, 'EXECUTE')
                     AND NOT EXISTS (SELECT 1 FROM aclexplode(proacl) a WHERE a.grantee = 0))
       FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'anular_liquidacion'),
    '0 los permisos: authenticated sí, anon y PUBLIC no');

  -- ========================================= 1 · pago de la oficina, conservado ===
  BEGIN
    v_u := pg_temp.u('preventista');
    e := pg_temp.alta(500000, v_u);
    v_ped := pg_temp.pedido(v_u, v_l + 2, 1000000);
    PERFORM pg_temp.mov(e, '{"tipo":"adelanto","monto":100000}');
    v_j := pg_temp.pv(e);
    IF (v_j->>'a_pagar')::numeric <> 420000 OR (v_j#>>'{comisiones,total}')::numeric <> 20000 THEN
      RAISE EXCEPTION 'los datos no arrancan como dice el caso: %', v_j;
    END IF;
    v_liq := pg_temp.lq(e, 420000);
    v_liq1 := v_liq;
    v_pago := pg_temp.pago_de(v_liq);
    PERFORM pg_temp.como(pg_temp.an(v_liq, true));
    v_fallas := v_fallas || pg_temp.chk(NOT pg_temp.revertido(v_pago) AND pg_temp.pagado(e) = 420000,
      format('1 le entregaste $ 420.000 y, al anular, la cuenta dice que recibió $ %s: el pago se revirtió', pg_temp.pagado(e)));
    v_fallas := v_fallas || pg_temp.chk(
      (SELECT bool_and(pg_temp.revertido(m.id)) FROM empleado_movimientos m
        WHERE m.liquidacion_id = v_liq AND m.revierte_id IS NULL AND m.tipo <> 'pago')
      AND pg_temp.anulada(v_liq),
      '1 el sueldo y la comisión de la liquidación anulada se tienen que revertir');
    v_fallas := v_fallas || pg_temp.chk(pg_temp.saldo(e) = -520000,
      format('1 la cuenta tiene que quedar en −520.000 (el adelanto y el pago) y quedó en %s', pg_temp.saldo(e)));
    v_j := pg_temp.pv(e);
    v_fallas := v_fallas || pg_temp.chk((v_j->>'a_pagar')::numeric = 0,
      format('1 la propuesta nueva pide pagarle $ %s (esperado 0: ya los recibió)', v_j->>'a_pagar'));
    v_fallas := v_fallas || pg_temp.chk(
      (SELECT (x->>'monto')::numeric FROM jsonb_array_elements(v_j->'movimientos') x WHERE (x->>'id')::bigint = v_pago) = -420000,
      '1 la propuesta nueva no muestra el pago que descuenta');
    v_fallas := v_fallas || pg_temp.chk((v_j#>>'{comisiones,total}')::numeric = 20000,
      format('1 la comisión tiene que volver a la propuesta: %s', v_j#>>'{comisiones,total}'));
    -- Volver a liquidar pagando lo que pide: queda al día y con la plata entregada una sola vez.
    v_liq2 := pg_temp.lq(e, GREATEST(pg_temp.a_pagar(e), 0));
    v_fallas := v_fallas || pg_temp.chk(pg_temp.saldo(e) = 0 AND pg_temp.pagado(e) = 420000,
      format('1 al volver a liquidar queda con saldo %s y $ %s pagados en total además de los 420.000 que ya tenía en la mano (esperado saldo 0 y 420.000 una sola vez)',
             pg_temp.saldo(e), pg_temp.pagado(e)));
  EXCEPTION WHEN OTHERS THEN RESET ROLE; v_fallas := v_fallas || format('1 · error: %s', SQLERRM);
  END;

  -- ============================== 1b · conservado, y el sueldo corregido para abajo ===
  BEGIN
    e := pg_temp.alta(70000);
    v_liq := pg_temp.lq(e, 70000);
    PERFORM pg_temp.como(pg_temp.an(v_liq, true));
    PERFORM pg_temp.lq(e, 0, '{}', 60000);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.saldo(e) = -10000,
      format('1b recibió 70.000 y le tocaban 60.000: tiene que quedar debiendo 10.000 y la cuenta queda en %s', pg_temp.saldo(e)));
  EXCEPTION WHEN OTHERS THEN RESET ROLE; v_fallas := v_fallas || format('1b · error: %s', SQLERRM);
  END;

  -- ========================================= 2 · pago de la oficina que volvió ===
  BEGIN
    e := pg_temp.alta(70000);
    v_liq := pg_temp.lq(e, 70000);
    v_liqv := v_liq;
    v_pago := pg_temp.pago_de(v_liq);
    PERFORM pg_temp.como(pg_temp.an(v_liq, false));
    v_fallas := v_fallas || pg_temp.chk(
      (SELECT count(*) FROM empleado_movimientos r WHERE r.revierte_id = v_pago AND r.tipo = 'pago' AND r.monto = 70000) = 1
      AND pg_temp.saldo(e) = 0 AND pg_temp.pagado(e) = 0 AND pg_temp.a_pagar(e) = 70000,
      format('2 si la plata volvió, el pago se revierte y la propuesta pide todo: saldo %s, pagado %s, propuesta %s',
             pg_temp.saldo(e), pg_temp.pagado(e), pg_temp.a_pagar(e)));
  EXCEPTION WHEN OTHERS THEN RESET ROLE; v_fallas := v_fallas || format('2 · error: %s', SQLERRM);
  END;

  -- ========================================== 3 · pago de una rendición cerrada ===
  FOR v_n IN 1..3 LOOP
    BEGIN
      v_tc := pg_temp.u('transportista');
      PERFORM pg_temp.cobro(v_tc, v_hoy - 3, 70000);
      e := pg_temp.alta(70000);
      v_liq := pg_temp.lq(e, 70000, pg_temp.plata(v_tc, v_hoy - 3));
      v_pago := pg_temp.pago_de(v_liq);
      INSERT INTO rendiciones_control (fecha, transportista_id, sucursal_id, estado, controlada_por)
      VALUES (v_hoy - 3, v_tc, v_s1, 'confirmada', v_ua);
      PERFORM pg_temp.como(CASE v_n WHEN 1 THEN pg_temp.an(v_liq, true) WHEN 2 THEN pg_temp.an(v_liq, false)
                                    ELSE pg_temp.an_vieja(v_liq) END);
      v_fallas := v_fallas || pg_temp.chk(
        pg_temp.anulada(v_liq) AND NOT pg_temp.revertido(v_pago) AND pg_temp.a_entregar(v_tc, v_hoy - 3) = 0
        AND pg_temp.saldo(e) = -70000 AND pg_temp.a_pagar(e) = 0,
        format('3 (%s) el pago de una rendición cerrada queda siempre: revertido %s, a entregar %s, saldo %s, propuesta %s',
               (ARRAY['conservar', 'volvió', 'sin respuesta'])[v_n], pg_temp.revertido(v_pago),
               pg_temp.a_entregar(v_tc, v_hoy - 3), pg_temp.saldo(e), pg_temp.a_pagar(e)));
    EXCEPTION WHEN OTHERS THEN RESET ROLE; v_fallas := v_fallas || format('3 (%s) · error: %s', v_n, SQLERRM);
    END;
  END LOOP;

  -- ========================================== 4 · pago de una rendición abierta ===
  BEGIN
    v_ta := pg_temp.u('transportista');
    PERFORM pg_temp.cobro(v_ta, v_hoy - 1, 70000);
    e := pg_temp.alta(70000);
    v_liq := pg_temp.lq(e, 70000, pg_temp.plata(v_ta, v_hoy - 1));
    v_pago := pg_temp.pago_de(v_liq);
    PERFORM pg_temp.como(pg_temp.an(v_liq, true));
    v_fallas := v_fallas || pg_temp.chk(
      NOT pg_temp.revertido(v_pago) AND pg_temp.a_entregar(v_ta, v_hoy - 1) = 0 AND pg_temp.a_pagar(e) = 0,
      format('4a la plata salió de una rendición todavía abierta: revertido %s, el chofer tiene que entregar %s (esperado 0) y la propuesta pide %s (esperado 0)',
             pg_temp.revertido(v_pago), pg_temp.a_entregar(v_ta, v_hoy - 1), pg_temp.a_pagar(e)));
  EXCEPTION WHEN OTHERS THEN RESET ROLE; v_fallas := v_fallas || format('4a · error: %s', SQLERRM);
  END;
  BEGIN
    v_ta := pg_temp.u('transportista');
    PERFORM pg_temp.cobro(v_ta, v_hoy - 1, 70000);
    e := pg_temp.alta(70000);
    v_liq := pg_temp.lq(e, 70000, pg_temp.plata(v_ta, v_hoy - 1));
    PERFORM pg_temp.como(pg_temp.an(v_liq, false));
    v_fallas := v_fallas || pg_temp.chk(
      pg_temp.saldo(e) = 0 AND pg_temp.a_entregar(v_ta, v_hoy - 1) = 70000 AND pg_temp.a_pagar(e) = 70000,
      format('4b si volvió, el efectivo vuelve a la rendición: saldo %s, a entregar %s, propuesta %s',
             pg_temp.saldo(e), pg_temp.a_entregar(v_ta, v_hoy - 1), pg_temp.a_pagar(e)));
  EXCEPTION WHEN OTHERS THEN RESET ROLE; v_fallas := v_fallas || format('4b · error: %s', SQLERRM);
  END;

  -- ================================================== 5 · liquidación sin pago ===
  FOR v_n IN 1..3 LOOP
    BEGIN
      e := pg_temp.alta(70000);
      v_liq := pg_temp.lq(e, 0);
      PERFORM pg_temp.como(CASE v_n WHEN 1 THEN pg_temp.an_vieja(v_liq) ELSE pg_temp.an(v_liq, v_n = 2) END);
      v_fallas := v_fallas || pg_temp.chk(
        pg_temp.anulada(v_liq) AND pg_temp.saldo(e) = 0 AND pg_temp.a_pagar(e) = 70000
        AND NOT EXISTS (SELECT 1 FROM empleado_movimientos WHERE empleado_id = e AND tipo = 'pago'),
        format('5 (%s) una liquidación sin pago se anula como hoy: saldo %s, propuesta %s', v_n, pg_temp.saldo(e), pg_temp.a_pagar(e)));
    EXCEPTION WHEN OTHERS THEN RESET ROLE; v_fallas := v_fallas || format('5 (%s) · error: %s', v_n, SQLERRM);
    END;
  END LOOP;

  -- ============================================== 6 · el reintento de la anulación ===
  FOR v_n IN 1..2 LOOP
    BEGIN
      e := pg_temp.alta(70000);
      v_liq := pg_temp.lq(e, 70000);
      v_pago := pg_temp.pago_de(v_liq);
      PERFORM pg_temp.como(pg_temp.an(v_liq, v_n = 1));
      v_r := pg_temp.foto(e);
      v_fallas := v_fallas || pg_temp.chk(
        position('ya está anulada' IN pg_temp.error(pg_temp.an(v_liq, true))) > 0
        AND position('ya está anulada' IN pg_temp.error(pg_temp.an(v_liq, false))) > 0
        AND position('ya está anulada' IN pg_temp.error(pg_temp.an_vieja(v_liq))) > 0
        AND pg_temp.foto(e) = v_r,
        format('6%s el reintento tiene que decir «ya está anulada» y no mover nada', (ARRAY['a', 'b'])[v_n]));
      v_fallas := v_fallas || pg_temp.chk(
        pg_temp.pagado(e) = CASE v_n WHEN 1 THEN 70000 ELSE 0 END AND pg_temp.revertido(v_pago) = (v_n = 2),
        format('6%s después de los reintentos, lo pagado es %s (esperado %s)', (ARRAY['a', 'b'])[v_n], pg_temp.pagado(e),
               CASE v_n WHEN 1 THEN 70000 ELSE 0 END));
    EXCEPTION WHEN OTHERS THEN RESET ROLE; v_fallas := v_fallas || format('6 (%s) · error: %s', v_n, SQLERRM);
    END;
  END LOOP;

  -- ================================ 7 · una app de antes, con un pago por decidir ===
  BEGIN
    e := pg_temp.alta(70000);
    v_liq := pg_temp.lq(e, 70000);
    v_x := to_jsonb(pg_temp.foto(e));
    v_r := pg_temp.error(pg_temp.an_vieja(v_liq));
    v_fallas := v_fallas || pg_temp.chk(position('Actualizá la app' IN v_r) > 0 AND to_jsonb(pg_temp.foto(e)) = v_x,
      format('7 sin decir si la plata se entregó, la oficina: contestó «%s» y lo pagado quedó en %s (esperado: rechazo con «Actualizá la app» y sin tocar nada)',
             v_r, pg_temp.pagado(e)));
    -- El de una rendición abierta también se decide.
    v_ta := pg_temp.u('transportista');
    PERFORM pg_temp.cobro(v_ta, v_hoy - 1, 70000);
    e := pg_temp.alta(70000);
    v_liq := pg_temp.lq(e, 70000, pg_temp.plata(v_ta, v_hoy - 1));
    v_x := to_jsonb(pg_temp.foto(e));
    v_r := pg_temp.error(pg_temp.an_vieja(v_liq));
    v_fallas := v_fallas || pg_temp.chk(position('Actualizá la app' IN v_r) > 0 AND to_jsonb(pg_temp.foto(e)) = v_x,
      format('7 sin decir si la plata se entregó, la rendición abierta: contestó «%s» y lo pagado quedó en %s', v_r, pg_temp.pagado(e)));
  EXCEPTION WHEN OTHERS THEN RESET ROLE; v_fallas := v_fallas || format('7 · error: %s', SQLERRM);
  END;

  -- ================================================ 8 · dos anulaciones seguidas ===
  FOR v_n IN 1..2 LOOP
    BEGIN
      e := pg_temp.alta(70000);
      v_liq := pg_temp.lq(e, 70000);
      PERFORM pg_temp.como(pg_temp.an(v_liq, true));
      -- Le tocaban 80.000: se le paga lo que pide la propuesta con ese sueldo.
      v_liq2 := pg_temp.lq(e, pg_temp.a_pagar(e) + 10000, '{}', 80000);
      v_fallas := v_fallas || pg_temp.chk(pg_temp.pagado(e) = 80000 AND -(SELECT monto FROM empleado_movimientos WHERE id = pg_temp.pago_de(v_liq2)) = 10000,
        format('8 (%s) con 70.000 ya entregados, la segunda paga sólo los 10.000 que faltan: pagó %s', v_n,
               -(SELECT monto FROM empleado_movimientos WHERE id = pg_temp.pago_de(v_liq2))));
      PERFORM pg_temp.como(pg_temp.an(v_liq2, v_n = 1));
      v_fallas := v_fallas || pg_temp.chk(
        NOT pg_temp.revertido(pg_temp.pago_de(v_liq)) AND pg_temp.revertido(pg_temp.pago_de(v_liq2)) = (v_n = 2)
        AND pg_temp.pagado(e) = CASE v_n WHEN 1 THEN 80000 ELSE 70000 END
        AND pg_temp.a_pagar(e) = CASE v_n WHEN 1 THEN -10000 ELSE 0 END,
        format('8 (%s) anulada la segunda: pagado %s (esperado %s), propuesta con el sueldo de 70.000 %s (esperado %s)',
               (ARRAY['conservando', 'la segunda volvió'])[v_n], pg_temp.pagado(e), CASE v_n WHEN 1 THEN 80000 ELSE 70000 END,
               pg_temp.a_pagar(e), CASE v_n WHEN 1 THEN -10000 ELSE 0 END));
    EXCEPTION WHEN OTHERS THEN RESET ROLE; v_fallas := v_fallas || format('8 (%s) · error: %s', v_n, SQLERRM);
    END;
  END LOOP;

  -- ============================= 9 · se conservó y después la plata sí volvió ===
  BEGIN
    e := pg_temp.alta(70000);
    v_liq := pg_temp.lq(e, 70000);
    v_pago := pg_temp.pago_de(v_liq);
    PERFORM pg_temp.como(pg_temp.an(v_liq, true));
    v_r := pg_temp.error(format('SELECT public.revertir_movimiento_empleado(p_movimiento_id => %s, p_motivo => %L)', v_pago, 'Ensayo acp'));
    v_fallas := v_fallas || pg_temp.chk(v_r = '' AND pg_temp.pagado(e) = 0 AND pg_temp.a_pagar(e) = 70000,
      format('9 revertir a mano el pago conservado: contestó «%s», pagado %s, propuesta %s (esperado sin error, 0 y 70.000)',
             v_r, pg_temp.pagado(e), pg_temp.a_pagar(e)));
  EXCEPTION WHEN OTHERS THEN RESET ROLE; v_fallas := v_fallas || format('9 · error: %s', SQLERRM);
  END;

  -- ======================= 10 · la nota de crédito, igual aunque se conserve el pago ===
  BEGIN
    v_u := pg_temp.u('preventista');
    e := pg_temp.alta(0, v_u);
    v_ped := pg_temp.pedido(v_u, v_l + 2, 100000);
    v_liq := pg_temp.lq(e, 2000);
    v_x := pg_temp.como(format('SELECT public.crear_nota_credito_venta(%s, %s, %L::jsonb, %L, %L, %L::uuid)::text',
      v_ped, v_c1, jsonb_build_array(jsonb_build_object('pedido_item_id', (SELECT min(id) FROM pedido_items WHERE pedido_id = v_ped),
                                                        'cantidad', 200)),
      'cliente_rechaza', 'ensayo acp', gen_random_uuid()))::jsonb;
    v_nc := (v_x->>'nota_credito_id')::bigint;
    IF (SELECT resta_comision FROM notas_credito_venta WHERE id = v_nc) IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'la nota sobre una boleta liquidada no tenía que restar: %', v_x;
    END IF;
    PERFORM pg_temp.como(pg_temp.an(v_liq, true));
    v_j := pg_temp.pv(e);
    v_fallas := v_fallas || pg_temp.chk(
      (SELECT resta_comision FROM notas_credito_venta WHERE id = v_nc) AND (v_j#>>'{comisiones,total}')::numeric = 1600
      AND NOT EXISTS (SELECT 1 FROM empleado_liquidacion_lineas WHERE liquidacion_id = v_liq AND vigente),
      format('10 anulada, la nota de 20.000 sobre 100.000 vuelve a restar: resta %s, comisión %s (esperado 1.600)',
             (SELECT resta_comision FROM notas_credito_venta WHERE id = v_nc), v_j#>>'{comisiones,total}'));
  EXCEPTION WHEN OTHERS THEN RESET ROLE; v_fallas := v_fallas || format('10 · error: %s', SQLERRM);
  END;

  -- ================================ 12 · con un ajuste, se conserva sólo el pago ===
  BEGIN
    v_u := pg_temp.u('preventista');
    e := pg_temp.alta(70000, v_u);
    v_ped := pg_temp.pedido(v_u, v_l + 2, 100000);
    v_liq := pg_temp.lq(e, 72000);
    UPDATE pedido_items SET cantidad = 500, subtotal = 50000 WHERE pedido_id = v_ped;
    UPDATE pedidos SET total = 50000 WHERE id = v_ped;
    v_j := pg_temp.pv(e);
    IF (v_j#>>'{ajustes,total}')::numeric IS DISTINCT FROM -1000 OR (v_j->>'a_pagar')::numeric <> 69000 THEN
      RAISE EXCEPTION 'los datos no arrancan como dice el caso: %', v_j;
    END IF;
    v_liq2 := pg_temp.lq(e, 69000);
    PERFORM pg_temp.como(pg_temp.an(v_liq2, true));
    v_j := pg_temp.pv(e);
    v_fallas := v_fallas || pg_temp.chk(
      (SELECT array_agg(m.tipo ORDER BY m.tipo) FROM empleado_movimientos m
        WHERE m.liquidacion_id = v_liq2 AND m.revierte_id IS NULL AND NOT pg_temp.revertido(m.id)) = ARRAY['pago']
      AND pg_temp.saldo(e) = -69000 AND (v_j#>>'{ajustes,total}')::numeric = -1000 AND (v_j->>'a_pagar')::numeric = 0,
      format('12 con un ajuste de −1.000 se conserva sólo el pago: saldo %s (esperado −69.000), ajuste %s (esperado −1.000), propuesta %s (esperado 0)',
             pg_temp.saldo(e), v_j#>>'{ajustes,total}', v_j->>'a_pagar'));
  EXCEPTION WHEN OTHERS THEN RESET ROLE; v_fallas := v_fallas || format('12 · error: %s', SQLERRM);
  END;

  -- ================================================== 13 · quien no es admin no anula ===
  BEGIN
    v_u := pg_temp.u('preventista');
    e := pg_temp.alta(70000);
    v_liq := pg_temp.lq(e, 70000);
    v_x := to_jsonb(pg_temp.foto(e));
    PERFORM set_config('acp.ua', v_u::text, true);
    v_r := pg_temp.error(pg_temp.an(v_liq, true));
    PERFORM set_config('acp.ua', v_ua::text, true);
    v_fallas := v_fallas || pg_temp.chk(position('Sólo un admin' IN v_r) > 0 AND to_jsonb(pg_temp.foto(e)) = v_x,
      format('13 un preventista intenta anular: contestó «%s»', v_r));
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    PERFORM set_config('acp.ua', v_ua::text, true);
    v_fallas := v_fallas || format('13 · error: %s', SQLERRM);
  END;

  -- ================================================ 11 · auditoria_integridad() ===
  BEGIN
    v_fallas := v_fallas || pg_temp.chk(pg_temp.liqd() = v_d0 AND pg_temp.rojos() <= v_ch0,
      format('11 LIQ-D pasó de %s a %s y los critical/high en rojo de %s a %s', v_d0, pg_temp.liqd(), v_ch0, pg_temp.rojos()));
    -- Los controles negativos: sólo se perdona el pago, y sólo el que se conservó.
    v_n := pg_temp.liqd();
    DELETE FROM empleado_movimientos WHERE revierte_id = pg_temp.pago_de(v_liqv);
    v_fallas := v_fallas || pg_temp.chk(pg_temp.liqd() = v_n + 1,
      format('11 un pago que volvió y perdió su reversa: LIQ-D ve %s (esperado %s)', pg_temp.liqd() - v_n, 1));
    DELETE FROM empleado_movimientos r USING empleado_movimientos m
     WHERE r.revierte_id = m.id AND m.liquidacion_id = v_liq1 AND m.tipo = 'sueldo';
    v_fallas := v_fallas || pg_temp.chk(pg_temp.liqd() = v_n + 2,
      format('11 un sueldo sin reversa en una liquidación que conservó el pago: LIQ-D ve %s en total (esperado %s)', pg_temp.liqd() - v_n, 2));
    -- «Conservó» tiene que haber pasado de verdad, o lo de arriba no prueba nada.
    v_fallas := v_fallas || pg_temp.chk(NOT pg_temp.revertido(pg_temp.pago_de(v_liq1)),
      '11 ningún pago quedó conservado: LIQ-D no se probó con uno');
  EXCEPTION WHEN OTHERS THEN RESET ROLE; v_fallas := v_fallas || format('11 · error: %s', SQLERRM);
  END;

  IF cardinality(v_fallas) = 0 THEN
    RAISE EXCEPTION 'ENSAYO OK · anular una liquidación pagada: 0 a 13, con 1b';
  END IF;
  RAISE EXCEPTION 'ENSAYO FALLÓ (%):%', cardinality(v_fallas), E'\n  ' || array_to_string(v_fallas, E'\n  ');
END
$ensayo$;
