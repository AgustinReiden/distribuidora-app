-- Ensayo de la migración NNN_ola3_adelanto_e_imputacion (ola 3, #1690; #1721 y #1728).
--
-- Un único DO que arma sus propios datos (gente, clientes y boletas nuevas en la sucursal 1) y
-- termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre la base
-- de CI sin datos. Sin la migración falla (F1: el FIFO toma el adelanto); con ella, ENSAYO OK. Usa
-- el día argentino (`_tablero_hoy()`), nunca CURRENT_DATE.
--
-- Gente: AD admin, E encargado, T chofer, todos de la 1. CE es la ficha de cliente de un empleado
-- (EMP); CL es un cliente común. Boletas de CE: B1 $ 1.000 y B2 $ 500, de T, vendidas por AD.
--
--   F1 · #1721: AD carga un adelanto de $ 300 a cuenta (FIFO de la ficha) a CE: se rechaza («no va
--        a cuenta») y no entra ningún pago.
--   F2 · Lo mismo E por el pago combinado ($ 200 en efectivo y $ 100 de adelanto): se rechaza entero.
--   F3 · El pago a cuenta con plata sigue siendo de admin y encargado: E carga $ 200 en efectivo a
--        CL, que no tiene boletas: quedan $ 200 a favor.
--   B1 · El adelanto va contra la boleta elegida: AD carga $ 600 de adelanto a B1. La cuenta de EMP
--        debe $ 600.
--   B2 · E carga $ 400 de adelanto a B1: entra (B1 pagada, EMP debe $ 1.000).
--   B3 · Nunca por más de lo que falta: E carga $ 100 más a B1: se rechaza.
--   B4 · Sólo admin y encargado: T, el chofer de B2, no carga un adelanto a B2 (forma inválida).
--   B5 · Sólo la ficha de un empleado: AD no carga un adelanto a la boleta B4 de CL.
--   S1 · Ningún camino lo deja suelto: AD cancela B1 y se rechaza con el motivo; los $ 1.000 siguen
--        en B1.
--   S2 · Un adelanto de antes, cargado por el FIFO (a_cuenta, $ 200 en B2): AD no lo quita de la
--        boleta (desimputar_pago); sigue en B2.
--   S3 · Ni a mano: un UPDATE del server que lo suelta se rechaza con el motivo.
--   S4 · La baja de total no cambia: B1 baja a $ 700, el adelanto más nuevo (el de E) se recorta a
--        $ 100 y la cuenta de EMP lo devuelve (debe $ 900, con los $ 200 de B2). Nada queda suelto.
--   I1 · #1728: E no imputa a mano los $ 200 a favor de CL a B4 (42501); AD sí.
--   END · Ningún adelanto quedó sin boleta.
--
-- Mutantes (cada freno muerde): cada uno saca una pieza dentro de un bloque que se deshace, y el
-- caso que la cubre tiene que dejar de rechazar.
--   M1 · sin el freno del FIFO simple, F1 ($ 300 de adelanto que entran en B2) pasa.
--   M2 · sin el freno del FIFO combinado, F2 pasa.
--   M3 · con el adelanto para todos en registrar_pagos_pedido_impl, B4 (T) pasa.
--   M4 · sin el «sólo admin» de imputar_credito_a_pedido_impl, I1 de E pasa.
--   M5 · sin el trigger, S3 lo frena el CHECK pagos_adelanto_con_boleta (otro mensaje).
--   M6 · sin el trigger y sin el CHECK, S2 (desimputar) pasa y el adelanto queda suelto.

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'ADL ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_t      uuid := gen_random_uuid();
  v_ce     bigint;
  v_cl     bigint;
  v_emp    bigint;
  v_b1     bigint;
  v_b2     bigint;
  v_b4     bigint;
  v_pv     bigint;
  v_cred   bigint;
  v_txt    text;
  v_n      bigint;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'adl-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_ad, 'admin', 'AD'), (v_e, 'encargado', 'E'), (v_t, 'transportista', 'T')) AS u(id, rol, que);

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' CE', v_tag || ' CE', 'Calle ADL 1', 1) RETURNING id INTO v_ce;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' CL', v_tag || ' CL', 'Calle ADL 2', 1) RETURNING id INTO v_cl;
  INSERT INTO empleados (sucursal_id, nombre, puesto, cliente_id, creado_por)
  VALUES (1, v_tag || ' EMP', 'otro', v_ce, v_ad) RETURNING id INTO v_emp;

  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_ce, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_t) RETURNING id INTO v_b1;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_ce, v_hoy, 'asignado', 500, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_t) RETURNING id INTO v_b2;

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
  -- Corre p_sql como p_uid en la sucursal 1: 'PASA <resultado>' o '<sqlstate> <mensaje>'. Sin
  -- usuario, como el server.
  CREATE OR REPLACE FUNCTION pg_temp.r(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    IF p_uid IS NOT NULL THEN
      PERFORM pg_temp.como(p_uid, 1);
    END IF;
    BEGIN
      EXECUTE p_sql INTO v;
      v := 'PASA ' || COALESCE(v, '');
    EXCEPTION WHEN OTHERS THEN
      v := SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL, NULL);
    RETURN v;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.cobro(p_ped bigint, p_monto numeric, p_forma text) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy())::text',
                  p_ped, jsonb_build_array(jsonb_build_object('monto', p_monto, 'forma_pago', p_forma)));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.fifo(p_cli bigint, p_monto numeric, p_forma text) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.registrar_pago_cliente_fifo(%s, %s, %L, public._tablero_hoy())::text',
                  p_cli, p_monto, p_forma);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.fifo_comb(p_cli bigint) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.registrar_pago_combinado_cliente_fifo(%s, %L::jsonb, public._tablero_hoy())::text',
                  p_cli, jsonb_build_array(jsonb_build_object('monto', 200, 'forma_pago', 'efectivo'),
                                           jsonb_build_object('monto', 100, 'forma_pago', 'adelanto_sueldo')));
  $f$;
  -- Reemplaza p_de por p_a en la definición vigente de p_f (p_veces ocurrencias exactas): si el
  -- texto cambió, el mutante falla en voz alta en vez de no mutar nada.
  CREATE OR REPLACE FUNCTION pg_temp.mutar(p_f text, p_de text, p_a text, p_veces int DEFAULT 1) RETURNS void
  LANGUAGE plpgsql AS $f$
  DECLARE
    v_def text := pg_get_functiondef(p_f::regprocedure);
    v_n   int := (length(v_def) - length(replace(v_def, p_de, ''))) / length(p_de);
  BEGIN
    IF v_n <> p_veces THEN
      RAISE EXCEPTION 'mutar: «%» aparece % veces en % (esperaba %)', p_de, v_n, p_f, p_veces;
    END IF;
    EXECUTE replace(v_def, p_de, p_a);
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.debe(p_emp bigint) RETURNS numeric LANGUAGE sql AS $f$
    SELECT -COALESCE(sum(monto), 0) FROM public.empleado_movimientos WHERE empleado_id = p_emp;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.en_boleta(p_ped bigint) RETURNS numeric LANGUAGE sql AS $f$
    SELECT COALESCE(sum(monto), 0) FROM public.pagos WHERE pedido_id = p_ped AND forma_pago = 'adelanto_sueldo';
  $f$;

  -- ------------------------------------------------------------ F · el FIFO -
  v_n := (SELECT count(*) FROM pagos WHERE cliente_id = v_ce);
  v_txt := pg_temp.r(v_ad, pg_temp.fifo(v_ce, 300, 'adelanto_sueldo'));
  IF v_txt !~ '^22023 El adelanto de sueldo no va a cuenta' THEN
    v_fallas := v_fallas || ('F1 · el FIFO tomó el adelanto: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.fifo_comb(v_ce));
  IF v_txt !~ '^22023 El adelanto de sueldo no va a cuenta' THEN
    v_fallas := v_fallas || ('F2 · el FIFO combinado tomó el adelanto: ' || v_txt);
  END IF;
  IF (SELECT count(*) FROM pagos WHERE cliente_id = v_ce) <> v_n THEN
    v_fallas := v_fallas || text 'F1/F2 · entró algún pago a CE';
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.fifo(v_cl, 200, 'efectivo'));
  SELECT id INTO v_cred FROM pagos WHERE cliente_id = v_cl AND pedido_id IS NULL AND monto = 200;
  IF v_txt NOT LIKE 'PASA%' OR v_cred IS NULL THEN
    v_fallas := v_fallas || ('F3 · el pago a cuenta con plata del encargado no quedó a favor: ' || v_txt);
  END IF;

  -- ---------------------------------------------------- B · contra la boleta -
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_b1, 600, 'adelanto_sueldo'));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.en_boleta(v_b1) <> 600 OR pg_temp.debe(v_emp) <> 600 THEN
    v_fallas := v_fallas || format('B1 · el adelanto del admin a la boleta: %s (en B1 %s, debe %s)',
                                   v_txt, pg_temp.en_boleta(v_b1), pg_temp.debe(v_emp));
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.cobro(v_b1, 400, 'adelanto_sueldo'));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.en_boleta(v_b1) <> 1000 OR pg_temp.debe(v_emp) <> 1000
     OR (SELECT estado_pago FROM pedidos WHERE id = v_b1) <> 'pagado' THEN
    v_fallas := v_fallas || format('B2 · el adelanto del encargado a la boleta: %s (en B1 %s, debe %s)',
                                   v_txt, pg_temp.en_boleta(v_b1), pg_temp.debe(v_emp));
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.cobro(v_b1, 100, 'adelanto_sueldo'));
  IF v_txt !~ '^22023 El pago \(100\.00\) supera lo que falta' THEN
    v_fallas := v_fallas || ('B3 · un adelanto pasó lo que falta de la boleta: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_t, pg_temp.cobro(v_b2, 100, 'adelanto_sueldo'));
  IF v_txt !~ '^22023 Forma de pago invalida: adelanto_sueldo' THEN
    v_fallas := v_fallas || ('B4 · el chofer cargó un adelanto: ' || v_txt);
  END IF;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cl, v_hoy, 'asignado', 300, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_t) RETURNING id INTO v_b4;
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_b4, 100, 'adelanto_sueldo'));
  IF v_txt !~ 'sólo para la ficha de cliente de un empleado' THEN
    v_fallas := v_fallas || ('B5 · un adelanto a un cliente que no es un empleado: ' || v_txt);
  END IF;

  -- --------------------------------------------------- S · nunca queda suelto -
  v_txt := pg_temp.r(v_ad, format('SELECT public.cancelar_pedido_con_stock(%s, ''ensayo ADL'')::text', v_b1));
  IF v_txt !~ 'es un adelanto de sueldo: va siempre contra una boleta' OR pg_temp.en_boleta(v_b1) <> 1000
     OR (SELECT estado FROM pedidos WHERE id = v_b1) = 'cancelado' THEN
    v_fallas := v_fallas || ('S1 · la cancelación soltó el adelanto o no dijo por qué: ' || v_txt);
  END IF;
  -- Un adelanto de antes, cargado por el FIFO de la ficha (marca a_cuenta).
  INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, a_cuenta)
  VALUES (v_ce, v_b2, 200, 'adelanto_sueldo', v_hoy, v_ad, 1, true) RETURNING id INTO v_pv;
  v_txt := pg_temp.r(v_ad, format('SELECT public.desimputar_pago(%s, %s)::text', v_pv, v_b2));
  IF v_txt !~ '^23514 .*es un adelanto de sueldo: va siempre contra una boleta'
     OR (SELECT pedido_id FROM pagos WHERE id = v_pv) IS DISTINCT FROM v_b2 THEN
    v_fallas := v_fallas || ('S2 · quitar el adelanto de la boleta lo dejó suelto: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(NULL, format('UPDATE public.pagos SET pedido_id = NULL WHERE id = %s RETURNING id::text', v_pv));
  IF v_txt !~ '^23514 .*es un adelanto de sueldo: va siempre contra una boleta' THEN
    v_fallas := v_fallas || ('S3 · el server soltó el adelanto: ' || v_txt);
  END IF;
  IF pg_temp.debe(v_emp) <> 1200 THEN
    v_fallas := v_fallas || format('S2 · la cuenta del empleado no es 1200: %s', pg_temp.debe(v_emp));
  END IF;
  -- La baja de total: el adelanto más nuevo (el de E, $ 400) se recorta a $ 100.
  v_txt := pg_temp.r(NULL, format('UPDATE public.pedidos SET total = 700 WHERE id = %s RETURNING id::text', v_b1));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.en_boleta(v_b1) <> 700 OR pg_temp.debe(v_emp) <> 900
     OR EXISTS (SELECT 1 FROM pagos WHERE cliente_id = v_ce AND pedido_id IS NULL) THEN
    v_fallas := v_fallas || format('S4 · la baja de total: %s (en B1 %s, debe %s)', v_txt,
                                   pg_temp.en_boleta(v_b1), pg_temp.debe(v_emp));
  END IF;

  -- ------------------------------------------------- I · imputar a mano (#1728) -
  v_txt := pg_temp.r(v_e, format('SELECT public.imputar_credito_a_pedido(%s, %s)::text', v_cred, v_b4));
  IF v_txt !~ '^42501 Sólo un admin imputa a mano' OR (SELECT pedido_id FROM pagos WHERE id = v_cred) IS NOT NULL THEN
    v_fallas := v_fallas || ('I1 · el encargado imputó a mano: ' || v_txt);
  END IF;

  -- -------------------------------------------------------------- mutantes ---
  -- M1 · sin el freno del FIFO simple, $ 300 de adelanto entran en B2 (sin sobrante).
  BEGIN
    PERFORM pg_temp.mutar('public.registrar_pago_cliente_fifo_impl(bigint,numeric,text,date,text,text,uuid)',
                          'IF v_forma = ''adelanto_sueldo'' THEN', 'IF false THEN');
    v_txt := pg_temp.r(v_ad, pg_temp.fifo(v_ce, 300, 'adelanto_sueldo'));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN
    v_txt := SQLERRM;
  WHEN OTHERS THEN
    v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('M1 · F1 no muerde: ' || v_txt); END IF;
  -- M2 · sin el freno del FIFO combinado.
  BEGIN
    PERFORM pg_temp.mutar('public.registrar_pago_combinado_cliente_fifo_impl(bigint,jsonb,date,text,text,uuid)',
                          '''forma_pago'', false) = ''adelanto_sueldo'' THEN', '''forma_pago'', false) = ''nunca'' THEN');
    v_txt := pg_temp.r(v_e, pg_temp.fifo_comb(v_ce));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN
    v_txt := SQLERRM;
  WHEN OTHERS THEN
    v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('M2 · F2 no muerde: ' || v_txt); END IF;
  -- M3 · el adelanto para todos en la boleta: el chofer lo carga.
  BEGIN
    PERFORM pg_temp.mutar('public.registrar_pagos_pedido_impl(bigint,jsonb,date,text,text,uuid)',
                          'NOT public.es_encargado_o_admin())', 'false)', 2);
    v_txt := pg_temp.r(v_t, pg_temp.cobro(v_b2, 100, 'adelanto_sueldo'));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN
    v_txt := SQLERRM;
  WHEN OTHERS THEN
    v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('M3 · B4 no muerde: ' || v_txt); END IF;
  -- M4 · sin el «sólo admin», el encargado imputa a mano.
  BEGIN
    PERFORM pg_temp.mutar('public.imputar_credito_a_pedido_impl(bigint,bigint,numeric)',
                          'IF NOT public.es_admin() THEN', 'IF false THEN');
    v_txt := pg_temp.r(v_e, format('SELECT public.imputar_credito_a_pedido(%s, %s)::text', v_cred, v_b4));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN
    v_txt := SQLERRM;
  WHEN OTHERS THEN
    v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('M4 · I1 no muerde: ' || v_txt); END IF;
  -- M5 · sin el trigger, lo frena el CHECK.
  BEGIN
    ALTER TABLE public.pagos DISABLE TRIGGER trg_pagos_adelanto_con_boleta;
    v_txt := pg_temp.r(NULL, format('UPDATE public.pagos SET pedido_id = NULL WHERE id = %s RETURNING id::text', v_pv));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN
    v_txt := SQLERRM;
  WHEN OTHERS THEN
    v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^23514 .*pagos_adelanto_con_boleta' THEN v_fallas := v_fallas || ('M5 · el CHECK no muerde: ' || v_txt); END IF;
  -- M6 · sin el trigger ni el CHECK, quitarlo de la boleta lo deja suelto.
  BEGIN
    ALTER TABLE public.pagos DISABLE TRIGGER trg_pagos_adelanto_con_boleta;
    ALTER TABLE public.pagos DROP CONSTRAINT pagos_adelanto_con_boleta;
    v_txt := pg_temp.r(v_ad, format('SELECT public.desimputar_pago(%s, %s)::text', v_pv, v_b2));
    IF v_txt LIKE 'PASA%' AND (SELECT pedido_id FROM pagos WHERE id = v_pv) IS NOT NULL THEN
      v_txt := 'el adelanto no quedó suelto: ' || v_txt;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN
    v_txt := SQLERRM;
  WHEN OTHERS THEN
    v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('M6 · S2 no muerde: ' || v_txt); END IF;

  -- Los mutantes se deshicieron: el freno sigue.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pagos_adelanto_con_boleta')
     OR (SELECT tgenabled FROM pg_trigger WHERE tgname = 'trg_pagos_adelanto_con_boleta') <> 'O' THEN
    v_fallas := v_fallas || text 'M · un mutante no se deshizo';
  END IF;

  -- I1 · el admin sí imputa a mano.
  v_txt := pg_temp.r(v_ad, format('SELECT public.imputar_credito_a_pedido(%s, %s)::text', v_cred, v_b4));
  IF v_txt NOT LIKE 'PASA%' OR (SELECT pedido_id FROM pagos WHERE id = v_cred) IS DISTINCT FROM v_b4 THEN
    v_fallas := v_fallas || ('I1 · el admin no imputó a mano: ' || v_txt);
  END IF;

  IF EXISTS (SELECT 1 FROM pagos WHERE forma_pago = 'adelanto_sueldo' AND pedido_id IS NULL) THEN
    v_fallas := v_fallas || text 'END · quedó un adelanto sin boleta';
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · F1 F2 F3 B1 B2 B3 B4 B5 S1 S2 S3 S4 I1 M1 M2 M3 M4 M5 M6 END (hoy %s)', v_hoy);
 END;
END
$ensayo$;
