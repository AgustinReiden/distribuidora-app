-- Ensayo de #1693: lo que LIQ-A..C y FALT-A..C no veían. Migración: 584_checks_liquidaciones_faltantes.
--
-- Un único DO con datos propios que termina SIEMPRE en una excepción: no deja rastro (salvo valores de
-- secuencia). Veredicto: 'ENSAYO OK' o 'ENSAYO FALLÓ' con la lista. Sin la migración falla en el caso 0:
-- los seis checks no existen (y la columna de la foto tampoco).
--
--   0 · LIQ-D, LIQ-E, LIQ-F, FALT-D, FALT-E y FALT-F existen, una vez cada uno, son `high` y, antes de
--       armar nada, dan 0.
--   1 · LIQ-D · una liquidación anulada con: el sueldo compensado (no), la comisión sin compensar (sí),
--       el ajuste con una compensación por otro monto (sí), un pago de una rendición confirmada sin
--       compensar (no: anular_liquidacion la saltea), uno de una rendición abierta (sí), uno de una
--       rendición que se reabrió después de la anulación (no: estaba cerrada al anular) y uno de una
--       que se reabrió antes (sí), y uno de una rendición que se cerró después de la anulación y sigue
--       cerrada (sí: estaba abierta al anular). Y una liquidación vigente con su sueldo sin compensar
--       (no). Ve 5.
--   2 · LIQ-E · cinco liquidaciones: una cuya comisión es la suma redondeada de sus líneas iniciales
--       (10,005 + 20 = 30,01; no), una con un ajuste en las líneas y sin el concepto (sí), una con el
--       concepto de comisión y sin líneas (sí), una anulada con sus líneas no vigentes que cruzan (no)
--       y una con una línea nueva y su concepto de ajuste (no). Ve 2.
--   3 · LIQ-F · la foto: una confirmada guarda la suma de sus pagos al personal (−100), y pasarla a
--       disconformidad la borra. Después: una confirmada con un pago cambiado de monto (sí), una
--       confirmada sin cambios (no), una resuelta con un pago movido a otro día (sí), una confirmada sin
--       foto (cerrada antes de la 584) con un pago borrado (no) y una en disconformidad con un pago
--       borrado (no). Ve 2.
--   4 · FALT-D · líneas vivas: de una rendición resuelta (no), de una en disconformidad (sí) y de un
--       día sin rendición (sí); y una anulada de un día sin rendición (no). Ve 2.
--   5 · FALT-E · compensaciones de un faltante: el espejo (no); con tipo ajuste (sí), por otro monto
--       (sí), de otro empleado (sí), de otra rendición (sí) y la que compensa a una compensación (sí). Ve 5.
--   6 · FALT-F · líneas de robo o pérdida: con un gasto de «Faltantes de caja» (no) y con uno de otro
--       rubro (sí); y un gasto no cargado de otro rubro (no). Ve 1.
--
-- Arma todo como postgres, directo en las tablas: lo que se prueba es que el check ve lo que las RPCs no
-- dejan armar. Las líneas de comisión van con session_replication_role = replica (apuntan a pedidos que
-- no existen). Si la base no tiene el rubro faltantes_caja (la del CI es la foto del esquema, sin datos),
-- el ensayo lo crea.
--
--   docker exec -i <contenedor> psql -U postgres -h localhost -d postgres -f - < scripts/test-checks-liquidaciones-faltantes-1693.sql

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_adm    uuid;
  v_tra    uuid;
  v_pre    uuid;
  v_e      bigint;
  v_e2     bigint;
  v_rf     bigint;
  v_rotro  bigint;
  v_l      bigint;
  v_m      bigint;
  v_m2     bigint;
  v_g      bigint;
  v_n      numeric;
  v_aud    jsonb;
  v_id     text;
  v_esp    jsonb := '{"LIQ-D": 5, "LIQ-E": 2, "LIQ-F": 2, "FALT-D": 2, "FALT-E": 5, "FALT-F": 1}';
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  SET LOCAL lock_timeout = '5s';

  CREATE FUNCTION pg_temp.u(p_rol text, p_suc bigint) RETURNS uuid LANGUAGE plpgsql AS $f$
  DECLARE v uuid := gen_random_uuid();
  BEGIN
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'c1693-' || v || '@ensayo.invalid',
            jsonb_build_object('rol', p_rol, 'sucursal_id', p_suc), jsonb_build_object('nombre', 'C1693 ' || p_rol), now(), now());
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.check_de(p_aud jsonb, p_id text) RETURNS bigint LANGUAGE sql AS $f$
    SELECT (c->>'violaciones')::bigint FROM jsonb_array_elements(p_aud->'checks') c WHERE c->>'id' = p_id
  $f$;
  -- Un movimiento a mano. p_dias: la rendición de hace p_dias días (NULL: sin rendición).
  CREATE FUNCTION pg_temp.mov(p_e bigint, p_tipo text, p_monto numeric, p_tra uuid, p_dias int,
                              p_revierte bigint, p_liq bigint, p_por uuid)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v bigint;
  BEGIN
    INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, observacion, revierte_id, liquidacion_id, creado_por,
                                      rendicion_transportista_id, rendicion_fecha, rendicion_sucursal_id)
    VALUES (p_e, public._tablero_hoy(), p_tipo, p_monto, 'C1693 ensayo', p_revierte, p_liq, p_por,
            CASE WHEN p_dias IS NOT NULL THEN p_tra END,
            CASE WHEN p_dias IS NOT NULL THEN public._tablero_hoy() - p_dias END,
            CASE WHEN p_dias IS NOT NULL THEN 1 END)
    RETURNING id INTO v;
    RETURN v;
  END $f$;
  -- Una rendición de hace p_dias días (la foto la toma el trigger al insertarla cerrada).
  CREATE FUNCTION pg_temp.rend(p_tra uuid, p_dias int, p_estado text, p_por uuid) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v bigint;
  BEGIN
    INSERT INTO rendiciones_control (fecha, transportista_id, sucursal_id, estado, controlada_at, controlada_por,
                                     resuelta_at, resuelta_por)
    VALUES (public._tablero_hoy() - p_dias, p_tra, 1, p_estado, now() - interval '5 hours', p_por,
            CASE WHEN p_estado = 'resuelta' THEN now() - interval '4 hours' END,
            CASE WHEN p_estado = 'resuelta' THEN p_por END)
    RETURNING id INTO v;
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.liq(p_e bigint, p_dias int, p_anulada timestamptz, p_por uuid) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v bigint;
  BEGIN
    INSERT INTO empleado_liquidaciones (empleado_id, desde, hasta, frecuencia, sucursal_al_liquidar, de_las_dos,
                                        saldo_anterior, a_pagar, pagado, fecha_pago, creado_por,
                                        anulada_at, anulada_por, motivo_anulacion)
    VALUES (p_e, public._tablero_hoy() - p_dias - 6, public._tablero_hoy() - p_dias, 'semanal', 1, false, 0, 0, 0,
            public._tablero_hoy() - p_dias, p_por, p_anulada,
            CASE WHEN p_anulada IS NOT NULL THEN p_por END, CASE WHEN p_anulada IS NOT NULL THEN 'C1693 ensayo' END)
    RETURNING id INTO v;
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.gasto(p_tra uuid, p_dias int, p_monto numeric, p_rubro bigint, p_por uuid)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v bigint;
  BEGIN
    INSERT INTO gastos (sucursal_id, fecha, rubro_id, monto_total, comprobante, mes_imputado, origen_pago,
                        rendicion_transportista_id, rendicion_fecha, creado_por)
    VALUES (1, public._tablero_hoy() - p_dias, p_rubro, p_monto, 'ninguno',
            date_trunc('month', public._tablero_hoy() - p_dias)::date, 'rendicion', p_tra, public._tablero_hoy() - p_dias, p_por)
    RETURNING id INTO v;
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.linea(p_tra uuid, p_dias int, p_causal text, p_monto numeric, p_e bigint, p_mov bigint,
                                p_gasto bigint, p_anulada boolean, p_por uuid)
  RETURNS void LANGUAGE sql AS $f$
    INSERT INTO rendicion_faltantes (rendicion_transportista_id, rendicion_fecha, rendicion_sucursal_id, causal, monto,
                                     empleado_id, movimiento_id, gasto_id, observacion, creado_por,
                                     anulada_at, anulada_por, motivo_anulacion)
    VALUES (p_tra, public._tablero_hoy() - p_dias, 1, p_causal, p_monto, p_e, p_mov, p_gasto, 'C1693 ensayo', p_por,
            CASE WHEN p_anulada THEN now() END, CASE WHEN p_anulada THEN p_por END,
            CASE WHEN p_anulada THEN 'C1693 ensayo' END)
  $f$;

  -- ----------------------------------------------------------------- caso 0 -
  v_aud := public.auditoria_integridad();
  FOR v_id IN SELECT jsonb_object_keys(v_esp) LOOP
    IF pg_temp.check_de(v_aud, v_id) IS NULL THEN
      v_fallas := v_fallas || format('0 · %s no está en auditoria_integridad()', v_id);
    ELSE
      IF (SELECT count(*) FROM jsonb_array_elements(v_aud->'checks') c WHERE c->>'id' = v_id) <> 1 THEN
        v_fallas := v_fallas || format('0 · %s aparece más de una vez', v_id);
      END IF;
      IF (SELECT c->>'severidad' FROM jsonb_array_elements(v_aud->'checks') c WHERE c->>'id' = v_id LIMIT 1) <> 'high' THEN
        v_fallas := v_fallas || format('0 · %s no es high', v_id);
      END IF;
      IF pg_temp.check_de(v_aud, v_id) <> 0 THEN
        v_fallas := v_fallas || format('0 · %s da %s antes de armar nada (esperado 0)', v_id, pg_temp.check_de(v_aud, v_id));
      END IF;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM jsonb_array_elements(v_aud->'checks') c)
     <> (SELECT count(DISTINCT c->>'id') FROM jsonb_array_elements(v_aud->'checks') c) THEN
    v_fallas := v_fallas || '0 · auditoria_integridad() tiene ids repetidos'::text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'rendiciones_control'
                    AND column_name = 'total_pagos_personal_confirmado') THEN
    v_fallas := v_fallas || '0 · rendiciones_control no tiene total_pagos_personal_confirmado'::text;
  END IF;
  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ (%):%', cardinality(v_fallas), E'\n  ' || array_to_string(v_fallas, E'\n  ')
      USING ERRCODE = 'P0001';
  END IF;

  -- --------------------------------------------------------------- fixtures -
  v_adm := pg_temp.u('admin', 1);
  v_tra := pg_temp.u('transportista', 1);
  v_pre := pg_temp.u('preventista', 1);
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por)
  VALUES (1, 'C1693 empleado', 'transportista', v_adm) RETURNING id INTO v_e;
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por)
  VALUES (1, 'C1693 otro empleado', 'transportista', v_adm) RETURNING id INTO v_e2;
  SELECT id INTO v_rf FROM gasto_rubros WHERE clave = 'faltantes_caja';
  IF v_rf IS NULL THEN
    INSERT INTO gasto_rubros (nombre, grupo, clave) VALUES ('C1693 Faltantes de caja', 'otros', 'faltantes_caja')
    RETURNING id INTO v_rf;
  END IF;
  INSERT INTO gasto_rubros (nombre, grupo) VALUES ('C1693 otro rubro', 'otros') RETURNING id INTO v_rotro;

  -- ----------------------------------------------------------------- caso 1 -
  -- La rendición cerrada va después de sus pagos, así su foto los incluye y LIQ-F no la cuenta.
  v_l := pg_temp.liq(v_e, 40, now() - interval '2 hours', v_adm);
  v_m := pg_temp.mov(v_e, 'sueldo', 1000, NULL, NULL, NULL, v_l, v_adm);
  PERFORM pg_temp.mov(v_e, 'sueldo', -1000, NULL, NULL, v_m, v_l, v_adm);                -- compensado: no
  PERFORM pg_temp.mov(v_e, 'comision', 50, NULL, NULL, NULL, v_l, v_adm);                -- sí
  v_m := pg_temp.mov(v_e, 'ajuste_comision', 30, NULL, NULL, NULL, v_l, v_adm);
  PERFORM pg_temp.mov(v_e, 'ajuste_comision', -20, NULL, NULL, v_m, v_l, v_adm);         -- otro monto: sí
  PERFORM pg_temp.mov(v_e, 'pago', -400, v_tra, 41, NULL, v_l, v_adm);                   -- rendición confirmada: no
  PERFORM pg_temp.rend(v_tra, 41, 'confirmada', v_adm);
  PERFORM pg_temp.mov(v_e, 'pago', -300, v_tra, 42, NULL, v_l, v_adm);                   -- rendición abierta: sí
  PERFORM pg_temp.mov(v_e, 'pago', -200, v_tra, 43, NULL, v_l, v_adm);                   -- reabierta después: no
  INSERT INTO rendicion_reaperturas (sucursal_id, transportista_id, fecha, estado_anterior, reabierta_por, reabierta_at, motivo)
  VALUES (1, v_tra, v_hoy - 43, 'confirmada', v_adm, now() - interval '1 hour', 'C1693 ensayo');
  PERFORM pg_temp.mov(v_e, 'pago', -250, v_tra, 44, NULL, v_l, v_adm);                   -- reabierta antes: sí
  INSERT INTO rendicion_reaperturas (sucursal_id, transportista_id, fecha, estado_anterior, reabierta_por, reabierta_at, motivo)
  VALUES (1, v_tra, v_hoy - 44, 'confirmada', v_adm, now() - interval '3 hours', 'C1693 ensayo');
  PERFORM pg_temp.mov(v_e, 'pago', -150, v_tra, 45, NULL, v_l, v_adm);                   -- cerrada después: sí
  v_m := pg_temp.rend(v_tra, 45, 'confirmada', v_adm);
  UPDATE rendiciones_control SET controlada_at = now() - interval '1 hour' WHERE id = v_m;
  v_l := pg_temp.liq(v_e, 50, NULL, v_adm);
  PERFORM pg_temp.mov(v_e, 'sueldo', 700, NULL, NULL, NULL, v_l, v_adm);                 -- vigente: no

  -- ----------------------------------------------------------------- caso 2 -
  SET LOCAL session_replication_role = replica;
  v_l := pg_temp.liq(v_e2, 60, NULL, v_adm);                                              -- cruza: no
  INSERT INTO empleado_liquidacion_conceptos (liquidacion_id, concepto, monto, detalle) VALUES (v_l, 'comision', 30.01, '{}');
  INSERT INTO empleado_liquidacion_lineas (liquidacion_id, empleado_id, pedido_id, usuario_id, clave, pct, base, comision,
                                           tipo, motivo, entregado_el, vigente)
  VALUES (v_l, v_e2, -11, v_pre, 'C1693|a', 5, 200.1, 10.005, 'inicial', NULL, v_hoy - 61, true),
         (v_l, v_e2, -12, v_pre, 'C1693|a', 5, 400,   20,     'inicial', NULL, v_hoy - 61, true);
  v_l := pg_temp.liq(v_e2, 70, NULL, v_adm);                                              -- ajuste sin concepto: sí
  INSERT INTO empleado_liquidacion_conceptos (liquidacion_id, concepto, monto, detalle) VALUES (v_l, 'comision', 50, '{}');
  INSERT INTO empleado_liquidacion_lineas (liquidacion_id, empleado_id, pedido_id, usuario_id, clave, pct, base, comision,
                                           tipo, motivo, entregado_el, vigente)
  VALUES (v_l, v_e2, -13, v_pre, 'C1693|a', 5, 1000, 50, 'inicial', NULL,           v_hoy - 71, true),
         (v_l, v_e2, -14, v_pre, 'C1693|a', 5, -100, -5, 'ajuste',  'C1693 ensayo', v_hoy - 71, true);
  v_l := pg_temp.liq(v_e2, 80, NULL, v_adm);                                              -- concepto sin líneas: sí
  INSERT INTO empleado_liquidacion_conceptos (liquidacion_id, concepto, monto, detalle) VALUES (v_l, 'comision', 40, '{}');
  v_l := pg_temp.liq(v_e2, 90, now(), v_adm);                                             -- anulada que cruza: no
  INSERT INTO empleado_liquidacion_conceptos (liquidacion_id, concepto, monto, detalle) VALUES (v_l, 'comision', 10, '{}');
  INSERT INTO empleado_liquidacion_lineas (liquidacion_id, empleado_id, pedido_id, usuario_id, clave, pct, base, comision,
                                           tipo, motivo, entregado_el, vigente)
  VALUES (v_l, v_e2, -15, v_pre, 'C1693|a', 5, 200, 10, 'inicial', NULL, v_hoy - 91, false);
  v_l := pg_temp.liq(v_e2, 100, NULL, v_adm);                                             -- línea nueva y su ajuste: no
  INSERT INTO empleado_liquidacion_conceptos (liquidacion_id, concepto, monto, detalle) VALUES (v_l, 'ajuste_comision', 7, '{}');
  INSERT INTO empleado_liquidacion_lineas (liquidacion_id, empleado_id, pedido_id, usuario_id, clave, pct, base, comision,
                                           tipo, motivo, entregado_el, vigente)
  VALUES (v_l, v_e2, -16, v_pre, 'C1693|a', 5, 140, 7, 'linea_nueva', 'C1693 ensayo', v_hoy - 101, true);
  SET LOCAL session_replication_role = origin;

  -- ----------------------------------------------------------------- caso 3 -
  v_m := pg_temp.mov(v_e, 'pago', -100, v_tra, 21, NULL, NULL, v_adm);
  v_l := pg_temp.rend(v_tra, 21, 'confirmada', v_adm);
  v_n := (SELECT total_pagos_personal_confirmado FROM rendiciones_control WHERE id = v_l);
  IF v_n IS DISTINCT FROM -100 THEN
    v_fallas := v_fallas || format('3 · la foto de una confirmada guarda %s de pagos al personal (esperado -100)', v_n);
  END IF;
  UPDATE rendiciones_control SET estado = 'disconformidad' WHERE id = v_l;
  v_n := (SELECT total_pagos_personal_confirmado FROM rendiciones_control WHERE id = v_l);
  IF v_n IS NOT NULL THEN
    v_fallas := v_fallas || format('3 · reabrirla deja la foto de pagos al personal en %s (esperado NULL)', v_n);
  END IF;
  DELETE FROM empleado_movimientos WHERE id = v_m;                                        -- en disconformidad: no
  v_m := pg_temp.mov(v_e, 'pago', -100, v_tra, 22, NULL, NULL, v_adm);
  PERFORM pg_temp.rend(v_tra, 22, 'confirmada', v_adm);
  UPDATE empleado_movimientos SET monto = -90 WHERE id = v_m;                             -- cambiado de monto: sí
  PERFORM pg_temp.mov(v_e, 'pago', -80, v_tra, 23, NULL, NULL, v_adm);
  PERFORM pg_temp.rend(v_tra, 23, 'confirmada', v_adm);                                   -- sin cambios: no
  v_m := pg_temp.mov(v_e, 'pago', -50, v_tra, 24, NULL, NULL, v_adm);
  PERFORM pg_temp.rend(v_tra, 24, 'resuelta', v_adm);
  UPDATE empleado_movimientos SET rendicion_fecha = v_hoy - 25 WHERE id = v_m;            -- movido de día: sí
  v_m := pg_temp.mov(v_e, 'pago', -60, v_tra, 26, NULL, NULL, v_adm);
  v_l := pg_temp.rend(v_tra, 26, 'confirmada', v_adm);
  UPDATE rendiciones_control SET total_pagos_personal_confirmado = NULL WHERE id = v_l;   -- sin foto: no
  DELETE FROM empleado_movimientos WHERE id = v_m;

  -- ----------------------------------------------------------------- caso 6 -
  -- (antes de cerrar la rendición de hace 31 días: un gasto no entra en una rendición cerrada)
  v_g := pg_temp.gasto(v_tra, 31, 15, v_rf, v_adm);
  PERFORM pg_temp.linea(v_tra, 31, 'robo_perdida', 15, NULL, NULL, v_g, false, v_adm);    -- faltantes de caja: no
  v_g := pg_temp.gasto(v_tra, 31, 16, v_rotro, v_adm);
  PERFORM pg_temp.linea(v_tra, 31, 'robo_perdida', 16, NULL, NULL, v_g, false, v_adm);    -- otro rubro: sí
  v_g := pg_temp.gasto(v_tra, 31, 17, v_rotro, v_adm);
  PERFORM pg_temp.linea(v_tra, 31, 'gasto_no_cargado', 17, NULL, NULL, v_g, false, v_adm); -- no es robo: no

  -- ----------------------------------------------------------------- caso 4 -
  PERFORM pg_temp.rend(v_tra, 31, 'resuelta', v_adm);
  PERFORM pg_temp.rend(v_tra, 32, 'disconformidad', v_adm);
  v_m := pg_temp.mov(v_e, 'faltante', -10, v_tra, 31, NULL, NULL, v_adm);
  PERFORM pg_temp.linea(v_tra, 31, 'empleado', 10, v_e, v_m, NULL, false, v_adm);         -- resuelta: no
  v_m := pg_temp.mov(v_e, 'faltante', -11, v_tra, 32, NULL, NULL, v_adm);
  PERFORM pg_temp.linea(v_tra, 32, 'empleado', 11, v_e, v_m, NULL, false, v_adm);         -- disconformidad: sí
  v_m := pg_temp.mov(v_e, 'faltante', -12, v_tra, 33, NULL, NULL, v_adm);
  PERFORM pg_temp.linea(v_tra, 33, 'empleado', 12, v_e, v_m, NULL, false, v_adm);         -- sin rendición: sí
  v_m := pg_temp.mov(v_e, 'faltante', -13, v_tra, 33, NULL, NULL, v_adm);
  PERFORM pg_temp.mov(v_e, 'faltante', 13, v_tra, 33, v_m, NULL, v_adm);
  PERFORM pg_temp.linea(v_tra, 33, 'empleado', 13, v_e, v_m, NULL, true, v_adm);          -- anulada: no

  -- ----------------------------------------------------------------- caso 5 -
  -- (el espejo del caso 4, el de la anulada, ya está; los de abajo sin línea, que FALT-B cuenta aparte)
  v_m := pg_temp.mov(v_e, 'faltante', -20, v_tra, 34, NULL, NULL, v_adm);
  INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, observacion, revierte_id, creado_por)
  VALUES (v_e, v_hoy, 'ajuste', 20, 'C1693 ensayo', v_m, v_adm);                         -- tipo ajuste: sí
  v_m := pg_temp.mov(v_e, 'faltante', -21, v_tra, 34, NULL, NULL, v_adm);
  PERFORM pg_temp.mov(v_e, 'faltante', 19, v_tra, 34, v_m, NULL, v_adm);                  -- otro monto: sí
  v_m := pg_temp.mov(v_e, 'faltante', -22, v_tra, 34, NULL, NULL, v_adm);
  PERFORM pg_temp.mov(v_e2, 'faltante', 22, v_tra, 34, v_m, NULL, v_adm);                 -- otro empleado: sí
  v_m := pg_temp.mov(v_e, 'faltante', -23, v_tra, 34, NULL, NULL, v_adm);
  PERFORM pg_temp.mov(v_e, 'faltante', 23, v_tra, 35, v_m, NULL, v_adm);                  -- otra rendición: sí
  v_m := pg_temp.mov(v_e, 'faltante', -24, v_tra, 34, NULL, NULL, v_adm);
  v_m2 := pg_temp.mov(v_e, 'faltante', 24, v_tra, 34, v_m, NULL, v_adm);                  -- espejo: no
  PERFORM pg_temp.mov(v_e, 'faltante', -24, v_tra, 34, v_m2, NULL, v_adm);                -- compensa una compensación: sí

  -- -------------------------------------------------------------- veredicto -
  v_aud := public.auditoria_integridad();
  FOR v_id IN SELECT jsonb_object_keys(v_esp) LOOP
    IF pg_temp.check_de(v_aud, v_id) IS DISTINCT FROM (v_esp->>v_id)::bigint THEN
      v_fallas := v_fallas || format('%s · ve %s (esperado %s)', v_id, pg_temp.check_de(v_aud, v_id), v_esp->>v_id);
    END IF;
  END LOOP;

  IF cardinality(v_fallas) = 0 THEN
    RAISE EXCEPTION 'ENSAYO OK · LIQ-D %, LIQ-E %, LIQ-F %, FALT-D %, FALT-E %, FALT-F % (hoy %)',
      pg_temp.check_de(v_aud, 'LIQ-D'), pg_temp.check_de(v_aud, 'LIQ-E'), pg_temp.check_de(v_aud, 'LIQ-F'),
      pg_temp.check_de(v_aud, 'FALT-D'), pg_temp.check_de(v_aud, 'FALT-E'), pg_temp.check_de(v_aud, 'FALT-F'), v_hoy
      USING ERRCODE = 'P0001';
  END IF;
  RAISE EXCEPTION 'ENSAYO FALLÓ (%):%', cardinality(v_fallas), E'\n  ' || array_to_string(v_fallas, E'\n  ')
    USING ERRCODE = 'P0001';
 END;
END
$ensayo$;
