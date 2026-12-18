-- Ensayo de la migración 600_hardening_segregacion_cobros_comisiones (H3, #1800).
--
-- Un único DO que arma sus propios datos (gente, un cliente y boletas nuevas en la sucursal 1) y
-- termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre la base
-- de CI sin datos. Sin la migración falla en F6 y en F17. Usa el día argentino (`_tablero_hoy()`),
-- nunca CURRENT_DATE. «Caja» es lo que _rendicion_pagos le da a cada uno, por forma.
--
-- Gente de la sucursal 1: A chofer; E y E2 encargados; AD y AD2 admins sin ficha que comisione;
-- AC admin con ficha que comisiona; AN admin con ficha que no comisiona; AF admin con ficha que
-- comisiona desde dentro de 10 días; P preventista; PX preventista que vende hoy y pasa a admin sin
-- ficha.
--
--   F6 · actualizar_forma_pago_pago (la regla de corregir_cobro_rendicion, 558):
--     F6a · A cobra $ 10.000 en efectivo: E le cambia la forma a cheque y la vuelve a efectivo
--           (la rendición de otro chofer: pasa).
--     F6b · E cobra $ 3.000 en la oficina (su rendición): E no le cambia la forma (42501) y su caja
--           sigue en $ 3.000 de efectivo.
--     F6c · E2 cobra $ 1.000 (la rendición de otro encargado): E no le cambia la forma (42501).
--     F6d · AD cobra $ 2.000 (la rendición de un admin): E no le cambia la forma (42501).
--     F6e · AD le cambia la forma al cobro de E (pasa: el admin corrige).
--     F6f · un cobro que _rendicion_pagos no da (entró después del corte de una disconformidad de su
--           dueño: va al día siguiente) y sin cobrado_por: su dueño sale de la fórmula de
--           _rendicion_pagos (la boleta de E2): E no le cambia la forma (42501).
--     F6g · lo mismo con la boleta de A (chofer): E sí.
--   F17 · reglas generales y el % del resto:
--     K1 · AD2 carga una regla general de la sucursal 1 (pasa: el camino de siempre).
--     K2 · AC no carga una regla general de la sucursal 1 (42501), ni edita la de AD2 (42501), ni
--          la da de baja (42501).
--     K3 · AC carga una regla con el nombre de P (pasa: no le llega) y no con el suyo (42501, COM-1).
--     K4 · AN (ficha sin la casilla) carga una regla general (pasa) y AD2 da de baja la de K1 (pasa).
--     K5 · AF (la casilla desde dentro de 10 días) no carga una regla general (42501).
--     K6 · actualizar_comisiones_default: AC no cambia el % del resto (42501); con el mismo % del
--          resto, cambia el de preventista (pasa); AD2 cambia el % del resto (pasa).
--     K7 · general a nominada y al revés: AC no pasa la regla general de AN al nombre de PX (42501;
--          P ya tiene la suya de K3 con la misma clave); AD2 sí; AC no la vuelve general (42501).
--     K8 · Red (sucursal NULL), con AC y AD2 asignados a todas: AC no la carga (42501); AD2 sí.
--     K9 · COM-2: PX vendió hoy como preventista y pasa a admin sin ficha: no carga una regla
--          general (42501), ni cambia el % de preventista (42501) ni el del resto (42501).
--     K10 · PY vendió como preventista pero el pedido está cancelado, y pasa a admin sin ficha: no
--          lo traba; carga una regla general y cambia el % de preventista (pasan).
--     K11 · PZ vendió hoy como encargado y pasa a admin sin ficha: el % del resto no (42501); el de
--          preventista sí, porque no vendió como preventista (pasa).

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'H3 ' || left(gen_random_uuid()::text, 8);
  v_a      uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_e2     uuid := gen_random_uuid();
  v_ad     uuid := gen_random_uuid();
  v_ad2    uuid := gen_random_uuid();
  v_ac     uuid := gen_random_uuid();
  v_an     uuid := gen_random_uuid();
  v_af     uuid := gen_random_uuid();
  v_pv     uuid := gen_random_uuid();
  v_px     uuid := gen_random_uuid();
  v_py     uuid := gen_random_uuid();
  v_pz     uuid := gen_random_uuid();
  v_regla2 bigint;
  v_pf     bigint;
  v_cli    bigint;
  v_p      bigint[] := '{}';
  v_id     bigint;
  v_emp    bigint;
  v_pago   bigint;
  v_regla  bigint;
  v_n      int;
  v_txt    text;
  v_otros  numeric;
  v_prev   numeric;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'h3-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_a, 'transportista', 'A'), (v_e, 'encargado', 'E'), (v_e2, 'encargado', 'E2'),
                 (v_ad, 'admin', 'AD'), (v_ad2, 'admin', 'AD2'), (v_ac, 'admin', 'AC'),
                 (v_an, 'admin', 'AN'), (v_af, 'admin', 'AF'), (v_pv, 'preventista', 'P'),
                 (v_px, 'preventista', 'PX'), (v_py, 'preventista', 'PY'),
                 (v_pz, 'encargado', 'PZ')) AS u(id, rol, que);

  -- Fichas de Personal: AC comisiona desde hace 40 días; AN no; AF desde dentro de 10 días.
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id)
  VALUES (1, v_tag || ' AC', 'administracion', v_ad, v_ac) RETURNING id INTO v_emp;
  INSERT INTO empleado_arreglos (empleado_id, vigente_desde, sueldo, frecuencia, comisiona, creado_por)
  VALUES (v_emp, v_hoy - 40, 0, 'mensual', true, v_ad);
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id)
  VALUES (1, v_tag || ' AN', 'administracion', v_ad, v_an) RETURNING id INTO v_emp;
  INSERT INTO empleado_arreglos (empleado_id, vigente_desde, sueldo, frecuencia, comisiona, creado_por)
  VALUES (v_emp, v_hoy - 40, 100000, 'mensual', false, v_ad);
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id)
  VALUES (1, v_tag || ' AF', 'administracion', v_ad, v_af) RETURNING id INTO v_emp;
  INSERT INTO empleado_arreglos (empleado_id, vigente_desde, sueldo, frecuencia, comisiona, creado_por)
  VALUES (v_emp, v_hoy - 40, 100000, 'mensual', false, v_ad),
         (v_emp, v_hoy + 10, 0, 'mensual', true, v_ad);

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag, v_tag, 'Calle H3 1', 1) RETURNING id INTO v_cli;

  -- Boletas de hoy, asignadas a A: p[1] $ 10.000, p[2] $ 3.000, p[3] $ 1.000, p[4] $ 2.000.
  FOR v_n IN 1..4 LOOP
    INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                         sucursal_id, transportista_id)
    VALUES (v_cli, v_hoy, 'asignado', CASE v_n WHEN 1 THEN 10000 WHEN 2 THEN 3000 WHEN 3 THEN 1000 ELSE 2000 END,
            0, 'pendiente', 'app', v_e, v_e, 1, v_a)
    RETURNING id INTO v_id;
    v_p := v_p || v_id;
  END LOOP;

  -- ---------------------------------------------------------------- helpers -
  CREATE OR REPLACE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims',
                       CASE WHEN p_uid IS NULL THEN ''
                            ELSE json_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
    PERFORM set_config('request.headers',
                       CASE WHEN p_suc IS NULL THEN '' ELSE json_build_object('x-sucursal-id', p_suc::text)::text END, true);
    IF p_uid IS NULL THEN
      EXECUTE 'RESET ROLE';
    ELSE
      EXECUTE 'SET LOCAL ROLE authenticated';
    END IF;
  END $f$;
  -- Corre p_sql como p_uid en la sucursal 1: 'PASA <resultado>' o '<SQLSTATE> <mensaje>'.
  CREATE OR REPLACE FUNCTION pg_temp.r(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM pg_temp.como(p_uid, 1);
    BEGIN
      EXECUTE p_sql INTO v;
      v := 'PASA ' || COALESCE(v, '');
    EXCEPTION WHEN OTHERS THEN
      v := SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL, NULL);
    RETURN v;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.cobro(p_ped bigint, p_monto numeric) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy(), NULL, NULL, NULL, NULL::uuid)::text',
                  p_ped, jsonb_build_array(jsonb_build_object('monto', p_monto, 'forma_pago', 'efectivo')));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.forma(p_pago bigint, p_forma text) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.actualizar_forma_pago_pago(%s, %L)::text', p_pago, p_forma);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.caja(p_t uuid, p_forma text) RETURNS numeric
  LANGUAGE sql AS $f$
    SELECT COALESCE(sum(x.monto), 0) FROM public._rendicion_pagos(1, public._tablero_hoy(), public._tablero_hoy()) x
     WHERE x.t_id = p_t AND x.forma_pago = p_forma;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.regla(p_id bigint, p_prev uuid, p_suc bigint DEFAULT 1) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.guardar_comision_regla(p_id => %s, p_sucursal_id => %s, p_preventista_id => %L::uuid, '
                  'p_origen_precio => NULL, p_porcentaje => 7.5, p_vigente_desde => public._tablero_hoy())::text',
                  COALESCE(p_id::text, 'NULL'), COALESCE(p_suc::text, 'NULL'), p_prev);
  $f$;

  -- ------------------------------------------------------------------- F6 ---
  -- F6a · la rendición de otro chofer: el encargado corrige.
  v_txt := pg_temp.r(v_a, pg_temp.cobro(v_p[1], 10000));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('F6a · A no cobró: ' || v_txt); END IF;
  SELECT id INTO v_pago FROM pagos WHERE pedido_id = v_p[1];
  v_txt := pg_temp.r(v_e, pg_temp.forma(v_pago, 'cheque'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('F6a · E no corrigió la rendición de A: ' || v_txt); END IF;
  IF pg_temp.caja(v_a, 'efectivo') <> 0 OR pg_temp.caja(v_a, 'cheque') <> 10000 THEN
    v_fallas := v_fallas || format('F6a · caja de A: efectivo %s (0), cheque %s (10000)',
                                   pg_temp.caja(v_a, 'efectivo'), pg_temp.caja(v_a, 'cheque'));
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.forma(v_pago, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('F6a · E no la volvió a efectivo: ' || v_txt); END IF;

  -- F6b · su propia rendición, no.
  v_txt := pg_temp.r(v_e, pg_temp.cobro(v_p[2], 3000));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('F6b · E no cobró: ' || v_txt); END IF;
  SELECT id INTO v_pago FROM pagos WHERE pedido_id = v_p[2];
  v_txt := pg_temp.r(v_e, pg_temp.forma(v_pago, 'cheque'));
  IF v_txt !~ '^42501 .*corrige un admin' THEN
    v_fallas := v_fallas || ('F6b · E cambió la forma en su propia rendición: ' || v_txt);
  END IF;
  IF pg_temp.caja(v_e, 'efectivo') <> 3000 OR pg_temp.caja(v_e, 'cheque') <> 0 THEN
    v_fallas := v_fallas || format('F6b · caja de E: efectivo %s (3000), cheque %s (0)',
                                   pg_temp.caja(v_e, 'efectivo'), pg_temp.caja(v_e, 'cheque'));
  END IF;

  -- F6c · la de otro encargado, tampoco.
  v_txt := pg_temp.r(v_e2, pg_temp.cobro(v_p[3], 1000));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('F6c · E2 no cobró: ' || v_txt); END IF;
  SELECT id INTO v_id FROM pagos WHERE pedido_id = v_p[3];
  v_txt := pg_temp.r(v_e, pg_temp.forma(v_id, 'cheque'));
  IF v_txt !~ '^42501 .*corrige un admin' THEN
    v_fallas := v_fallas || ('F6c · E cambió la forma en la rendición de otro encargado: ' || v_txt);
  END IF;

  -- F6d · la de un admin, tampoco.
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_p[4], 2000));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('F6d · AD no cobró: ' || v_txt); END IF;
  SELECT id INTO v_id FROM pagos WHERE pedido_id = v_p[4];
  v_txt := pg_temp.r(v_e, pg_temp.forma(v_id, 'cheque'));
  IF v_txt !~ '^42501 .*corrige un admin' THEN
    v_fallas := v_fallas || ('F6d · E cambió la forma en la rendición de un admin: ' || v_txt);
  END IF;

  -- F6e · el admin sí corrige la del encargado.
  v_txt := pg_temp.r(v_ad, pg_temp.forma(v_pago, 'cheque'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('F6e · AD no corrigió la rendición de E: ' || v_txt); END IF;
  IF pg_temp.caja(v_e, 'efectivo') <> 0 OR pg_temp.caja(v_e, 'cheque') <> 3000 THEN
    v_fallas := v_fallas || format('F6e · caja de E: efectivo %s (0), cheque %s (3000)',
                                   pg_temp.caja(v_e, 'efectivo'), pg_temp.caja(v_e, 'cheque'));
  END IF;

  -- F6f · un cobro que no está en ninguna rendición y sin cobrado_por (hay en prod): su dueño es el
  -- de la fórmula de _rendicion_pagos, la boleta (E2 en el reparto). E2 tiene hoy
  -- una disconformidad cuyo corte es anterior al cobro, así que _rendicion_pagos lo pasa a mañana.
  -- Fuera de authenticated, pagos_cobrado_por deja poner cobrado_por en NULL; el chofer de la boleta
  -- se cambia con los triggers de pedidos apagados (un dato armado, no un camino de la app).
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 500, 0, 'pendiente', 'app', v_e, v_e, 1, v_a)
  RETURNING id INTO v_id;
  v_txt := pg_temp.r(v_e2, pg_temp.cobro(v_id, 500));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('F6f · E2 no cobró: ' || v_txt); END IF;
  SELECT id INTO v_pf FROM pagos WHERE pedido_id = v_id;
  UPDATE pagos SET cobrado_por = NULL WHERE id = v_pf;
  ALTER TABLE public.pedidos DISABLE TRIGGER USER;
  UPDATE pedidos SET transportista_id = v_e2 WHERE id = v_id;
  ALTER TABLE public.pedidos ENABLE TRIGGER USER;
  -- rendicion_control_disconformidad_at conserva el corte que se le pasa.
  INSERT INTO rendiciones_control (fecha, transportista_id, sucursal_id, estado, disconformidad_at)
  VALUES (v_hoy, v_e2, 1, 'disconformidad', now() - interval '1 minute'),
         (v_hoy, v_a, 1, 'disconformidad', now() - interval '1 minute');
  IF (SELECT cobrado_por FROM pagos WHERE id = v_pf) IS NOT NULL THEN
    v_fallas := v_fallas || 'F6f · el cobro quedó con cobrado_por: el caso no prueba el fallback'::text;
  END IF;
  IF EXISTS (SELECT 1 FROM public._rendicion_pagos(1, v_hoy, v_hoy) x WHERE x.pago_id = v_pf) THEN
    v_fallas := v_fallas || 'F6f · el cobro sigue en una rendición de hoy: el caso no prueba el fallback'::text;
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.forma(v_pf, 'cheque'));
  IF v_txt !~ '^42501 La rendición de un encargado' THEN
    v_fallas := v_fallas || ('F6f · E cambió la forma de un cobro sin rendición de un encargado: ' || v_txt);
  END IF;

  -- F6g · el mismo cobro con la boleta de A (chofer, también con su disconformidad): E sí.
  ALTER TABLE public.pedidos DISABLE TRIGGER USER;
  UPDATE pedidos SET transportista_id = v_a WHERE id = v_id;
  ALTER TABLE public.pedidos ENABLE TRIGGER USER;
  IF EXISTS (SELECT 1 FROM public._rendicion_pagos(1, v_hoy, v_hoy) x WHERE x.pago_id = v_pf) THEN
    v_fallas := v_fallas || 'F6g · el cobro sigue en una rendición de hoy: el caso no prueba el fallback'::text;
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.forma(v_pf, 'cheque'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('F6g · E no corrigió un cobro sin rendición de un chofer: ' || v_txt); END IF;
  IF (SELECT forma_pago FROM pagos WHERE id = v_pf) IS DISTINCT FROM 'cheque' THEN
    v_fallas := v_fallas || 'F6g · el cobro no quedó en cheque'::text;
  END IF;

  -- ------------------------------------------------------------------ F17 ---
  -- K1 · otro admin carga la regla general.
  v_txt := pg_temp.r(v_ad2, pg_temp.regla(NULL, NULL));
  IF v_txt NOT LIKE 'PASA%' THEN
    v_fallas := v_fallas || ('K1 · AD2 no cargó la regla general: ' || v_txt);
  ELSE
    v_regla := substr(v_txt, 6)::bigint;
  END IF;

  -- K2 · el admin con la casilla, no: ni cargarla, ni editarla, ni darla de baja.
  v_txt := pg_temp.r(v_ac, pg_temp.regla(NULL, NULL));
  IF v_txt !~ '^42501 .*otro admin' THEN v_fallas := v_fallas || ('K2 · AC cargó una regla general: ' || v_txt); END IF;
  IF v_regla IS NOT NULL THEN
    v_txt := pg_temp.r(v_ac, pg_temp.regla(v_regla, NULL));
    IF v_txt !~ '^42501 .*otro admin' THEN v_fallas := v_fallas || ('K2 · AC editó la regla general: ' || v_txt); END IF;
    v_txt := pg_temp.r(v_ac, format('SELECT public.desactivar_comision_regla(%s)::text', v_regla));
    IF v_txt !~ '^42501 .*otro admin' THEN v_fallas := v_fallas || ('K2 · AC dio de baja la regla general: ' || v_txt); END IF;
    IF NOT EXISTS (SELECT 1 FROM comision_reglas WHERE id = v_regla AND activo AND baja_desde IS NULL AND porcentaje = 7.5) THEN
      v_fallas := v_fallas || 'K2 · la regla general de AD2 no quedó como estaba'::text;
    END IF;
  END IF;

  -- K3 · la regla con el nombre de otro, sí; la suya, no (COM-1).
  v_txt := pg_temp.r(v_ac, pg_temp.regla(NULL, v_pv));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('K3 · AC no cargó la regla de P: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ac, pg_temp.regla(NULL, v_ac));
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('K3 · AC cargó su propia regla: ' || v_txt); END IF;

  -- K4 · el admin con ficha sin la casilla, sí; y el otro admin da de baja la suya.
  IF v_regla IS NOT NULL THEN
    v_txt := pg_temp.r(v_ad2, format('SELECT public.desactivar_comision_regla(%s)::text', v_regla));
    IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('K4 · AD2 no dio de baja la regla general: ' || v_txt); END IF;
  END IF;
  v_txt := pg_temp.r(v_an, pg_temp.regla(NULL, NULL));
  IF v_txt NOT LIKE 'PASA%' THEN
    v_fallas := v_fallas || ('K4 · AN (sin la casilla) no cargó la regla general: ' || v_txt);
  ELSE
    v_regla2 := substr(v_txt, 6)::bigint;
  END IF;

  -- K5 · la casilla desde dentro de 10 días también cuenta: la regla le llegaría.
  v_txt := pg_temp.r(v_af, pg_temp.regla(NULL, NULL));
  IF v_txt !~ '^42501 .*otro admin' THEN v_fallas := v_fallas || ('K5 · AF cargó una regla general: ' || v_txt); END IF;

  -- K6 · el % del resto.
  SELECT COALESCE((SELECT cv.pct_otros FROM comision_pct_vigencias cv
                    WHERE cv.sucursal_id = 1 AND cv.vigente_desde <= date_trunc('month', v_hoy)::date
                    ORDER BY cv.vigente_desde DESC LIMIT 1), 0),
         COALESCE((SELECT cv.pct_preventista FROM comision_pct_vigencias cv
                    WHERE cv.sucursal_id = 1 AND cv.vigente_desde <= date_trunc('month', v_hoy)::date
                    ORDER BY cv.vigente_desde DESC LIMIT 1), 2)
    INTO v_otros, v_prev;
  v_txt := pg_temp.r(v_ac, format('SELECT public.actualizar_comisiones_default(%s, %s)::text', v_prev, v_otros + 1));
  IF v_txt !~ '^42501 .*otro admin' THEN v_fallas := v_fallas || ('K6 · AC cambió el % del resto: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ac, format('SELECT public.actualizar_comisiones_default(%s, %s)::text',
                                  CASE WHEN v_prev >= 99 THEN v_prev - 1 ELSE v_prev + 1 END, v_otros));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('K6 · AC no cambió el % de preventista: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad2, format('SELECT public.actualizar_comisiones_default(%s, %s)::text', v_prev, v_otros + 1));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('K6 · AD2 no cambió el % del resto: ' || v_txt); END IF;

  -- K7 · general a nominada (la general alcanza a AC) y nominada a general.
  IF v_regla2 IS NOT NULL THEN
    v_txt := pg_temp.r(v_ac, pg_temp.regla(v_regla2, v_px));
    IF v_txt !~ '^42501 .*otro admin' THEN v_fallas := v_fallas || ('K7 · AC pasó la regla general a PX: ' || v_txt); END IF;
    IF NOT EXISTS (SELECT 1 FROM comision_reglas WHERE id = v_regla2 AND preventista_id IS NULL) THEN
      v_fallas := v_fallas || 'K7 · la regla general de AN no quedó general'::text;
    END IF;
    v_txt := pg_temp.r(v_ad2, pg_temp.regla(v_regla2, v_px));
    IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('K7 · AD2 no pasó la regla general a PX: ' || v_txt); END IF;
    v_txt := pg_temp.r(v_ac, pg_temp.regla(v_regla2, NULL));
    IF v_txt !~ '^42501 .*otro admin' THEN v_fallas := v_fallas || ('K7 · AC volvió general la regla de PX: ' || v_txt); END IF;
    IF NOT EXISTS (SELECT 1 FROM comision_reglas WHERE id = v_regla2 AND preventista_id = v_px) THEN
      v_fallas := v_fallas || 'K7 · la regla de PX no quedó con su nombre'::text;
    END IF;
  END IF;

  -- K8 · una regla de la Red: AC y AD2 asignados a todas las sucursales activas.
  INSERT INTO usuario_sucursales (usuario_id, sucursal_id)
  SELECT u.id, s.id
    FROM sucursales s CROSS JOIN unnest(ARRAY[v_ac, v_ad2]) AS u(id)
   WHERE s.activa
     AND NOT EXISTS (SELECT 1 FROM usuario_sucursales us WHERE us.usuario_id = u.id AND us.sucursal_id = s.id);
  v_txt := pg_temp.r(v_ac, pg_temp.regla(NULL, NULL, NULL));
  IF v_txt !~ '^42501 .*otro admin' THEN v_fallas := v_fallas || ('K8 · AC cargó una regla de la Red: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad2, pg_temp.regla(NULL, NULL, NULL));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('K8 · AD2 no cargó la regla de la Red: ' || v_txt); END IF;

  -- K9 · COM-2: PX vende hoy como preventista (un segundo antes del cambio) y pasa a admin, sin ficha.
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id, created_at)
  VALUES (v_cli, v_hoy, 'asignado', 700, 0, 'pendiente', 'app', v_px, v_px, 1, v_a, now() - interval '1 second')
  RETURNING id INTO v_id;
  -- El momento de la venta es created_at (vendido_at queda NULL en el alta): se fija aparte, por si
  -- un trigger de alta lo pisara.
  ALTER TABLE public.pedidos DISABLE TRIGGER USER;
  UPDATE pedidos SET created_at = now() - interval '1 second' WHERE id = v_id;
  ALTER TABLE public.pedidos ENABLE TRIGGER USER;
  UPDATE perfiles SET rol = 'admin' WHERE id = v_px;
  IF NOT public._comision_vendio_con_otro_rol(v_px, 1::bigint, true) THEN
    v_fallas := v_fallas || 'K9 · _comision_vendio_con_otro_rol no ve la venta de PX como preventista'::text;
  END IF;
  v_txt := pg_temp.r(v_px, pg_temp.regla(NULL, NULL));
  IF v_txt !~ '^42501 .*otro admin' THEN v_fallas := v_fallas || ('K9 · PX cargó una regla general: ' || v_txt); END IF;
  SELECT COALESCE((SELECT cv.pct_otros FROM comision_pct_vigencias cv
                    WHERE cv.sucursal_id = 1 AND cv.vigente_desde <= date_trunc('month', v_hoy)::date
                    ORDER BY cv.vigente_desde DESC LIMIT 1), 0),
         COALESCE((SELECT cv.pct_preventista FROM comision_pct_vigencias cv
                    WHERE cv.sucursal_id = 1 AND cv.vigente_desde <= date_trunc('month', v_hoy)::date
                    ORDER BY cv.vigente_desde DESC LIMIT 1), 2)
    INTO v_otros, v_prev;
  v_txt := pg_temp.r(v_px, format('SELECT public.actualizar_comisiones_default(%s, %s)::text',
                                  CASE WHEN v_prev >= 99 THEN v_prev - 1 ELSE v_prev + 1 END, v_otros));
  IF v_txt !~ '^42501 .*otro admin' THEN v_fallas := v_fallas || ('K9 · PX cambió el % de preventista: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_px, format('SELECT public.actualizar_comisiones_default(%s, %s)::text',
                                  v_prev, CASE WHEN v_otros >= 99 THEN v_otros - 1 ELSE v_otros + 1 END));
  IF v_txt !~ '^42501 .*otro admin' THEN v_fallas := v_fallas || ('K9 · PX cambió el % del resto: ' || v_txt); END IF;

  -- K10 · PY vende hoy como preventista, el pedido se cancela y PY pasa a admin, sin ficha.
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 800, 0, 'pendiente', 'app', v_py, v_py, 1, v_a)
  RETURNING id INTO v_id;
  ALTER TABLE public.pedidos DISABLE TRIGGER USER;
  UPDATE pedidos SET created_at = now() - interval '1 second', estado = 'cancelado', total = 0,
         motivo_cancelacion = 'Ensayo H3', motivo_cancelacion_tipo = 'prueba' WHERE id = v_id;
  ALTER TABLE public.pedidos ENABLE TRIGGER USER;
  UPDATE perfiles SET rol = 'admin' WHERE id = v_py;
  IF public._comision_vendio_con_otro_rol(v_py, 1::bigint, false) OR public._comision_vendio_con_otro_rol(v_py, 1::bigint, true) THEN
    v_fallas := v_fallas || 'K10 · el pedido cancelado de PY cuenta como venta con otro rol'::text;
  END IF;
  v_txt := pg_temp.r(v_py, pg_temp.regla(NULL, NULL));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('K10 · PY no cargó una regla general: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_py, format('SELECT public.actualizar_comisiones_default(%s, %s)::text',
                                  CASE WHEN v_prev >= 99 THEN v_prev - 1 ELSE v_prev + 1 END, v_otros));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('K10 · PY no cambió el % de preventista: ' || v_txt); END IF;

  -- K11 · PZ vende hoy como encargado y pasa a admin, sin ficha.
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 900, 0, 'pendiente', 'app', v_pz, v_pz, 1, v_a)
  RETURNING id INTO v_id;
  ALTER TABLE public.pedidos DISABLE TRIGGER USER;
  UPDATE pedidos SET created_at = now() - interval '1 second' WHERE id = v_id;
  ALTER TABLE public.pedidos ENABLE TRIGGER USER;
  UPDATE perfiles SET rol = 'admin' WHERE id = v_pz;
  IF NOT public._comision_vendio_con_otro_rol(v_pz, 1::bigint, false) THEN
    v_fallas := v_fallas || 'K11 · no ve la venta de PZ como encargado'::text;
  END IF;
  IF public._comision_vendio_con_otro_rol(v_pz, 1::bigint, true) THEN
    v_fallas := v_fallas || 'K11 · la venta de PZ como encargado cuenta como de preventista'::text;
  END IF;
  SELECT COALESCE((SELECT cv.pct_otros FROM comision_pct_vigencias cv
                    WHERE cv.sucursal_id = 1 AND cv.vigente_desde <= date_trunc('month', v_hoy)::date
                    ORDER BY cv.vigente_desde DESC LIMIT 1), 0),
         COALESCE((SELECT cv.pct_preventista FROM comision_pct_vigencias cv
                    WHERE cv.sucursal_id = 1 AND cv.vigente_desde <= date_trunc('month', v_hoy)::date
                    ORDER BY cv.vigente_desde DESC LIMIT 1), 2)
    INTO v_otros, v_prev;
  v_txt := pg_temp.r(v_pz, format('SELECT public.actualizar_comisiones_default(%s, %s)::text',
                                  v_prev, CASE WHEN v_otros >= 99 THEN v_otros - 1 ELSE v_otros + 1 END));
  IF v_txt !~ '^42501 .*otro admin' THEN v_fallas := v_fallas || ('K11 · PZ cambió el % del resto: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_pz, format('SELECT public.actualizar_comisiones_default(%s, %s)::text',
                                  CASE WHEN v_prev >= 99 THEN v_prev - 1 ELSE v_prev + 1 END, v_otros));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('K11 · PZ no cambió el % de preventista: ' || v_txt); END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · F6a F6b F6c F6d F6e F6f F6g K1 K2 K3 K4 K5 K6 K7 K8 K9 K10 K11 (hoy %s)', v_hoy);
 END;
END
$ensayo$;
