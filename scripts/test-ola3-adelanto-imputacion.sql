-- Ensayo de la migración 564_ola3_adelanto_e_imputacion (ola 3, #1690; #1721 y #1728).
--
-- Un único DO que arma sus propios datos (gente, clientes, un producto y boletas nuevas en la
-- sucursal 1) y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre
-- sobre la base de CI sin datos. Sin la migración falla (F1: el FIFO toma el adelanto); con ella,
-- ENSAYO OK. Usa el día argentino (`_tablero_hoy()`), nunca CURRENT_DATE.
--
-- Gente: AD y AD2 admins, E y E2 encargados (E2 desactivado), T chofer y P preventista, todos de la
-- 1. CE es la ficha de cliente de un empleado (EMP); CF, la de AD2 (EMP2); CL y CL2 son clientes
-- comunes. «Debe» es lo que EMP debe en su cuenta por los adelantos.
--
--   F1 · #1721: AD carga un adelanto de $ 300 a cuenta (FIFO de la ficha) a CE, que tiene una
--        boleta abierta: se rechaza («no va a cuenta») y no entra ningún pago.
--   F2 · Lo mismo E por el pago combinado ($ 200 en efectivo y $ 100 de adelanto): se rechaza entero.
--   F3 · El pago a cuenta con plata nueva sigue siendo de admin y encargado: E carga $ 200 en
--        efectivo a CL2, que no tiene boletas: quedan $ 200 a favor.
--   B1 · El adelanto va contra la boleta elegida: AD carga $ 600 de adelanto a B1 ($ 1.000). EMP
--        debe $ 600.
--   B2 · E carga $ 400 de adelanto a B1: entra (B1 pagada, EMP debe $ 1.000).
--   B3 · Nunca por más de lo que falta: E carga $ 100 más a B1: se rechaza.
--   B4 · Sólo admin y encargado: T, el chofer de B2, no carga un adelanto a B2 (forma inválida).
--   B5 · Sólo la ficha de un empleado: AD no carga un adelanto a la boleta B4 de CL2.
--   B6 · P, el preventista que vendió BP (de CE), no le carga un adelanto (forma inválida).
--   B7 · E2, encargado desactivado con el token vivo, no carga un adelanto (y no entra nada).
--   B8 · La misma clave con otra forma no es un reintento: AD cobra $ 100 en efectivo de BR con la
--        clave K; otra vez K con $ 100 de adelanto se rechaza (22023) y BR sigue sin adelanto.
--   C1 · La cancelación se lo devuelve al empleado (decisión del dueño 30/11, el ejemplo): EMP
--        compra $ 1.000 (BC) con un adelanto de $ 1.000 y debe $ 1.000 más; AD cancela BC: el
--        adelanto desaparece, EMP vuelve a deber lo de antes, CE no queda con saldo a favor (ninguna
--        boleta futura lo absorbe). Revertir la cancelación no lo vuelve a poner: BC vuelve
--        debiendo $ 1.000 y EMP sigue sin deberlo.
--   C2 · El cambio de cliente con «cliente_original»: BX ($ 1.000, un producto) con $ 600 de
--        adelanto pasa a CL: el adelanto se devuelve (EMP debe $ 600 menos), CE no queda con saldo
--        a favor y la boleta nueva de CL no tiene adelanto.
--   C3 · Con «pedido_nuevo»: BY con $ 400 de adelanto pasa a CL: el adelanto no viaja, se devuelve
--        (EMP debe $ 400 menos), la boleta nueva de CL queda debiendo $ 1.000 y nada queda a favor.
--   C4 · El excedente de una boleta menor (_pagos_excedente_a_favor): BZ ($ 1.000) con adelantos
--        de $ 200 y $ 800; el total baja a $ 100 sin pasar por la reconciliación: el de $ 800 se
--        devuelve entero y el de $ 200 se recorta a $ 100. EMP debe $ 900 menos, nada a favor, y la
--        función no cuenta nada como movido a favor.
--   C5 · Quitarlo de la boleta (desimputar_pago) se lo devuelve: un adelanto de antes cargado por
--        el FIFO (a_cuenta, $ 200 en B2) y el de $ 600 de B1, sin marcas. Las dos boletas vuelven a
--        deberlo, EMP debe $ 800 menos y nada queda a favor.
--   R1 · El reintento de quitar el de B2 (el pago ya no existe) contesta lo mismo, no «Pago no
--        encontrado».
--   C6 · Eliminar la boleta (eliminar_pedido_completo) se lo devuelve: BE ($ 1.000) con $ 1.000 de
--        adelanto; AD la elimina: EMP debe $ 1.000 menos y nada queda a favor (la FK es SET NULL).
--   N1 · La nota de crédito devuelve el adelanto (decisión del dueño 30/11, el ejemplo): BN1 ($ 1.000)
--        pagada con $ 1.000 de adelanto, entregada; una NC de toda la boleta: EMP deja de deber los
--        $ 1.000, el crédito paga la boleta y nada queda a favor.
--   N2 · NC parcial: BN2 ($ 1.000) con $ 1.000 de adelanto; una NC de $ 400 recorta el adelanto a
--        $ 600 (EMP debe $ 400 menos) y el crédito paga lo que la boleta vuelve a deber.
--   N3 · NC mayor que el adelanto: BN3 ($ 1.000) con $ 400 de adelanto y $ 600 en efectivo; una NC
--        de $ 700 devuelve los $ 400 enteros y aplica $ 400 a la boleta; los $ 300 que sobran siguen
--        el camino de siempre.
--   N4 · Anular la NC de N1 no repone el adelanto: la boleta vuelve a deber $ 1.000 y EMP sigue sin
--        deberlo.
--   N5 · La NC pasa por el freno de la propia ficha, también en el recorte: BN5 (de CF) pagada con
--        $ 300 de adelanto y $ 700 en efectivo; AD2 no emite una NC de $ 200 (42501); AD sí, y el
--        adelanto queda en $ 100 (EMP2 debe $ 200 menos).
--   N6 · Del más nuevo al más viejo: BN6 con $ 300 de adelanto, después $ 400 de adelanto y $ 300
--        en efectivo; una NC de $ 300 recorta el de $ 400 a $ 100 y deja el de $ 300.
--   N7 · Primero la deuda (I2, el ejemplo del dueño): BN7 de $ 1.000 con $ 500 de adelanto y $ 500
--        impagos; una NC de $ 500 paga la deuda, la boleta queda saldada y EMP sigue debiendo.
--   N8 · Una NC de $ 700 sobre el mismo armado: $ 500 a la deuda y $ 200 de adelanto devuelto (queda
--        en $ 300).
--   K2 · M1: con la caja de quien cobró el adelanto cerrada, la NC se rechaza con su propio mensaje.
--   CM1 · Comisión (T7): BC, vendida por P, pagada con $ 1.000 de adelanto, con una NC «otro» de toda
--        la boleta: _comision_lineas no la comisiona (lo devuelto sigue contando como adelanto).
--   CM4 · reporte_gerencial copia la regla: con la NC de CM1, la base de comisión de P (base_nc) es 0
--        y la suma de las base_nc de los vendedores cierra contra kpis.base_comision.
--   CM2 · Anulada esa NC, la boleta vuelve a deber pero nunca comisiona (decisión del dueño 30/11): ni
--        _comision_lineas ni el gerencial la cuentan, y la liquidación de P congelada con la NC
--        vigente no tiene ajuste después de anularla (_liquidacion_lineas no trae nada de BC).
--   CM3 · Metas (T7): BD, vendida por P, con $ 1.000 de adelanto que se quita de la boleta y se cobra
--        en efectivo: tiene la marca tuvo_adelanto_sueldo, y la facturación de P (BC y BD) es 0.
--   P1 · Nadie se devuelve un adelanto de su propia ficha: AD le carga $ 300 de adelanto a BF (de
--        CF); AD2 no lo quita de la boleta (42501) y EMP2 sigue debiéndolo; AD sí.
--   K1 · Con la caja de quien lo cobró cerrada no se devuelve: AD cobró $ 200 de adelanto en BK y se
--        le confirma la rendición de hoy; quitarlo se rechaza (42501) y sigue en BK.
--   S3 · Detrás de todo: un UPDATE del server que suelta un adelanto se rechaza con el motivo.
--   S4 · La baja de total no cambia: B1 (con $ 400 de E) baja a $ 100 y el adelanto se recorta a
--        $ 100 (EMP debe $ 300 menos). Nada queda suelto.
--   I1 · #1728: E no imputa a mano los $ 200 a favor de CL2 a B4 (42501); AD sí.
--   END · Ningún adelanto quedó sin boleta.
--
-- Mutantes (cada freno muerde): cada uno saca una pieza dentro de un bloque que se deshace, y el
-- caso que la cubre deja de dar lo que da con ella.
--   M1 · sin el freno del FIFO simple, F1 pasa.
--   M2 · sin el freno del FIFO combinado, F2 pasa.
--   M3 · con el adelanto para todos en registrar_pagos_pedido_impl, B4 (T) pasa.
--   M4 · sin el «sólo admin» de imputar_credito_a_pedido_impl, I1 de E pasa.
--   MC1 · sin la devolución en la cancelación, cancelar una boleta con adelanto no lo devuelve.
--   MC2 · la misma pieza, por la rama «cliente_original» del cambio de cliente: C2 no lo devuelve.
--   MC3 · sin la devolución del cambio con «pedido_nuevo», el adelanto no se devuelve.
--   MC4 · sin la rama del adelanto en el excedente, el excedente no se devuelve al empleado.
--   MC5 · sin la rama del adelanto en desimputar_pago, quitarlo no lo devuelve.
--   MR1 · sin mirar audit_logs, el reintento de R1 da «Pago no encontrado».
--   MC6 · sin la devolución en eliminar_pedido_completo, eliminar BE no lo devuelve.
--   MP1 · sin el freno de la propia ficha, AD2 se lo quita.
--   MK1 · sin el UPDATE monto = monto, la caja cerrada no frena K1.
--   MN1 · sin la devolución en la NC, N1 deja el crédito a favor y EMP sigue debiendo.
--   MN2 · sin el recorte de _adelanto_devolver_hasta, N2 no baja la cuenta de EMP.
--   MN3 · sin «primero la deuda», N7 devuelve los $ 500 del adelanto.
--   MN4 · con el orden al revés (ASC), N6 recorta el adelanto viejo.
--   MP2 · sin el freno en el recorte, AD2 emite la NC de N5.
--   MCM1 · sin lo devuelto por las notas en _comision_lineas, CM1 comisiona.
--   MME1 · sin la marca en _metas_logrado, CM3 cuenta en las metas.
--   MRG1 · sin lo devuelto por las notas en reporte_gerencial, la base_nc de P en CM4 no es 0.
--   MCM2 · contando sólo las notas vigentes, CM2 comisiona y la liquidación trae un ajuste.
--   M5 · sin el trigger, S3 lo frena el CHECK pagos_adelanto_con_boleta (otro mensaje).
--   M6 · sin el trigger y sin el CHECK, S3 pasa y el adelanto queda suelto.

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'ADL ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_e2     uuid := gen_random_uuid();
  v_ad2    uuid := gen_random_uuid();
  v_p      uuid := gen_random_uuid();
  v_cf     bigint;
  v_emp2   bigint;
  v_bp     bigint;
  v_br     bigint;
  v_be     bigint;
  v_bf     bigint;
  v_bk     bigint;
  v_bn     bigint;
  v_nc     bigint;
  v_bkn    bigint;
  v_bcm    bigint;
  v_bd     bigint;
  v_meta   bigint;
  v_ep     bigint;
  v_liq    bigint;
  v_n2     numeric;
  v_clave  uuid := gen_random_uuid();
  v_t      uuid := gen_random_uuid();
  v_ce     bigint;
  v_cl     bigint;
  v_cl2    bigint;
  v_emp    bigint;
  v_prod   bigint;
  v_b1     bigint;
  v_b2     bigint;
  v_b4     bigint;
  v_bc     bigint;
  v_bx     bigint;
  v_by     bigint;
  v_bz     bigint;
  v_bx2    bigint;
  v_nuevo  bigint;
  v_pv     bigint;
  v_cred   bigint;
  v_debe   numeric;
  v_txt    text;
  v_j      jsonb;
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
    FROM (VALUES (v_ad, 'admin', 'AD'), (v_e, 'encargado', 'E'), (v_t, 'transportista', 'T'),
                 (v_e2, 'encargado', 'E2'), (v_ad2, 'admin', 'AD2'), (v_p, 'preventista', 'P')) AS u(id, rol, que);
  -- E2 desactivado (el sync con auth.users pide una columna que la base local no tiene).
  ALTER TABLE public.perfiles DISABLE TRIGGER trg_perfiles_sync_acceso_auth;
  UPDATE perfiles SET activo = false WHERE id = v_e2;
  ALTER TABLE public.perfiles ENABLE TRIGGER trg_perfiles_sync_acceso_auth;

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' CE', v_tag || ' CE', 'Calle ADL 1', 1) RETURNING id INTO v_ce;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' CL', v_tag || ' CL', 'Calle ADL 2', 1) RETURNING id INTO v_cl;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' CL2', v_tag || ' CL2', 'Calle ADL 3', 1) RETURNING id INTO v_cl2;
  INSERT INTO empleados (sucursal_id, nombre, puesto, cliente_id, creado_por)
  VALUES (1, v_tag || ' EMP', 'otro', v_ce, v_ad) RETURNING id INTO v_emp;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' CF', v_tag || ' CF', 'Calle ADL 4', 1) RETURNING id INTO v_cf;
  INSERT INTO empleados (sucursal_id, nombre, puesto, cliente_id, usuario_id, creado_por)
  VALUES (1, v_tag || ' EMP2', 'otro', v_cf, v_ad2, v_ad) RETURNING id INTO v_emp2;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' prod', 100, 1000, 60, 1) RETURNING id INTO v_prod;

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
  -- Como p_uid pero como el dueño (las RPC sin EXECUTE para authenticated, como eliminar_pedido_completo).
  CREATE OR REPLACE FUNCTION pg_temp.r_srv(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM pg_temp.como(p_uid, 1);
    EXECUTE 'RESET ROLE';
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
  CREATE OR REPLACE FUNCTION pg_temp.a_favor(p_cli bigint) RETURNS numeric LANGUAGE sql AS $f$
    SELECT COALESCE(sum(monto), 0) FROM public.pagos WHERE cliente_id = p_cli AND pedido_id IS NULL;
  $f$;
  -- Una boleta de CE de $ 1.000 (10 del producto), asignada a T, armada por el alta.
  CREATE OR REPLACE FUNCTION pg_temp.boleta(p_ad uuid, p_cli bigint, p_prod bigint, p_t uuid) RETURNS bigint
  LANGUAGE plpgsql AS $f$
  DECLARE v_j jsonb; v_id bigint;
  BEGIN
    PERFORM pg_temp.como(p_ad, 1);
    EXECUTE 'RESET ROLE';
    PERFORM set_config('app.omitir_minimo_pedido', '1', true);
    v_j := public.crear_pedido_completo(p_cli, 1000, p_ad,
             jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'cantidad', 10, 'precio_unitario', 100)),
             'ensayo ADL');
    PERFORM set_config('app.omitir_minimo_pedido', '', true);
    PERFORM pg_temp.como(NULL, NULL);
    IF NOT COALESCE((v_j->>'success')::boolean, false) THEN
      RAISE EXCEPTION 'no se armó la boleta: %', v_j;
    END IF;
    v_id := (v_j->>'pedido_id')::bigint;
    UPDATE pedidos SET estado = 'asignado', transportista_id = p_t WHERE id = v_id;
    RETURN v_id;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.nc(p_ped bigint, p_cant int) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.crear_nota_credito_venta(%s, %s, %L::jsonb, ''otro'', ''ensayo ADL'', %L::uuid)::text',
                  p_ped, (SELECT cliente_id FROM public.pedidos WHERE id = p_ped),
                  jsonb_build_array(jsonb_build_object(
                    'pedido_item_id', (SELECT min(pi.id) FROM public.pedido_items pi WHERE pi.pedido_id = p_ped),
                    'cantidad', p_cant)),
                  gen_random_uuid());
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.cambiar(p_ad uuid, p_ped bigint, p_cli bigint, p_prod bigint, p_destino text) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.cambiar_cliente_pedido(%s, %s, %L::uuid, %L::jsonb, 1000, NULL, 0, ''ensayo ADL'', %L)::text',
                  p_ped, p_cli, p_ad,
                  jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'cantidad', 10, 'precio_unitario', 100)),
                  p_destino);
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
  -- M1 · sin el freno del FIFO simple, $ 300 de adelanto entran (en B1, sin sobrante).
  BEGIN
    PERFORM pg_temp.mutar('public.registrar_pago_cliente_fifo_impl(bigint,numeric,text,date,text,text,uuid)',
                          'IF v_forma = ''adelanto_sueldo'' THEN', 'IF false THEN');
    v_txt := pg_temp.r(v_ad, pg_temp.fifo(v_ce, 300, 'adelanto_sueldo'));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('M1 · F1 no muerde: ' || v_txt); END IF;
  -- M2 · sin el freno del FIFO combinado.
  BEGIN
    PERFORM pg_temp.mutar('public.registrar_pago_combinado_cliente_fifo_impl(bigint,jsonb,date,text,text,uuid)',
                          '''forma_pago'', false) = ''adelanto_sueldo'' THEN', '''forma_pago'', false) = ''nunca'' THEN');
    v_txt := pg_temp.r(v_e, pg_temp.fifo_comb(v_ce));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('M2 · F2 no muerde: ' || v_txt); END IF;

  v_txt := pg_temp.r(v_e, pg_temp.fifo(v_cl2, 200, 'efectivo'));
  SELECT id INTO v_cred FROM pagos WHERE cliente_id = v_cl2 AND pedido_id IS NULL AND monto = 200;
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
  -- M3 · el adelanto para todos en la boleta: el chofer lo carga.
  BEGIN
    PERFORM pg_temp.mutar('public.registrar_pagos_pedido_impl(bigint,jsonb,date,text,text,uuid)',
                          'AND public.es_encargado_o_admin())', ')', 2);
    v_txt := pg_temp.r(v_t, pg_temp.cobro(v_b2, 100, 'adelanto_sueldo'));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('M3 · B4 no muerde: ' || v_txt); END IF;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cl2, v_hoy, 'asignado', 300, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_t) RETURNING id INTO v_b4;
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_b4, 100, 'adelanto_sueldo'));
  IF v_txt !~ 'sólo para la ficha de cliente de un empleado' THEN
    v_fallas := v_fallas || ('B5 · un adelanto a un cliente que no es un empleado: ' || v_txt);
  END IF;

  -- B6 · el preventista que vendió la boleta.
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_ce, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_p, v_p, 1, v_t) RETURNING id INTO v_bp;
  v_txt := pg_temp.r(v_p, pg_temp.cobro(v_bp, 100, 'adelanto_sueldo'));
  IF v_txt !~ '^22023 Forma de pago invalida: adelanto_sueldo' OR EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_bp) THEN
    v_fallas := v_fallas || ('B6 · el preventista cargó un adelanto: ' || v_txt);
  END IF;
  -- B7 · el encargado desactivado.
  v_txt := pg_temp.r(v_e2, pg_temp.cobro(v_bp, 100, 'adelanto_sueldo'));
  IF v_txt LIKE 'PASA%' OR EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_bp) THEN
    v_fallas := v_fallas || ('B7 · el encargado desactivado cargó un adelanto: ' || v_txt);
  END IF;
  -- B8 · la misma clave con otra forma.
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_ce, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_t) RETURNING id INTO v_br;
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy(), NULL, NULL, %L::uuid)::text',
             v_br, '[{"monto": 100, "forma_pago": "efectivo"}]', v_clave));
  v_txt := v_txt || ' / ' || pg_temp.r(v_ad, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy(), NULL, NULL, %L::uuid)::text',
             v_br, '[{"monto": 100, "forma_pago": "adelanto_sueldo"}]', v_clave));
  IF v_txt !~ '^PASA .* / 22023 ' OR pg_temp.en_boleta(v_br) <> 0
     OR (SELECT count(*) FROM pagos WHERE pedido_id = v_br) <> 1 THEN
    v_fallas := v_fallas || ('B8 · la misma clave con otra forma: ' || v_txt);
  END IF;

  -- ---------------------------------------- C1 · la cancelación lo devuelve -
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_ce, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_t) RETURNING id INTO v_bc;
  v_debe := pg_temp.debe(v_emp);
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_bc, 1000, 'adelanto_sueldo'));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.debe(v_emp) <> v_debe + 1000 THEN
    v_fallas := v_fallas || ('C1 · no se armó el adelanto de BC: ' || v_txt);
  END IF;
  -- MC1 · sin la devolución, la cancelación no lo devuelve (lo frena la red de abajo).
  BEGIN
    PERFORM pg_temp.mutar('public.cancelar_pedido_con_stock(bigint,text,uuid,text)',
                          'AND forma_pago = ''adelanto_sueldo''', 'AND false');
    v_txt := pg_temp.r(v_ad, format('SELECT public.cancelar_pedido_con_stock(%s, ''ensayo ADL'')::text', v_bc));
    IF pg_temp.debe(v_emp) = v_debe AND pg_temp.en_boleta(v_bc) = 0 THEN
      v_txt := 'PASA igual: ' || v_txt;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('MC1 · C1 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.cancelar_pedido_con_stock(%s, ''ensayo ADL'')::text', v_bc));
  IF v_txt NOT LIKE 'PASA%' OR (v_txt::text !~ '"success": true')
     OR EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_bc)
     OR pg_temp.debe(v_emp) <> v_debe OR pg_temp.a_favor(v_ce) <> 0 THEN
    v_fallas := v_fallas || format('C1 · la cancelación no devolvió el adelanto: %s (debe %s, antes %s; a favor %s)',
                                   v_txt, pg_temp.debe(v_emp), v_debe, pg_temp.a_favor(v_ce));
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.revertir_cancelacion_pedido(%s, NULL)::text', v_bc));
  IF v_txt !~ '"success": true' OR pg_temp.en_boleta(v_bc) <> 0
     OR (SELECT total - COALESCE(monto_pagado, 0) FROM pedidos WHERE id = v_bc) <> 1000
     OR pg_temp.debe(v_emp) <> v_debe THEN
    v_fallas := v_fallas || format('C1 · revertir la cancelación volvió a poner el adelanto o no revirtió: %s (en BC %s, debe %s)',
                                   v_txt, pg_temp.en_boleta(v_bc), pg_temp.debe(v_emp));
  END IF;

  -- ------------------------------------ C2/C3 · el cambio de cliente lo devuelve -
  v_bx := pg_temp.boleta(v_ad, v_ce, v_prod, v_t);
  v_by := pg_temp.boleta(v_ad, v_ce, v_prod, v_t);
  v_bx2 := pg_temp.boleta(v_ad, v_ce, v_prod, v_t);
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_bx2, 500, 'adelanto_sueldo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('MC2 · no se armó el adelanto de BX2: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_bx, 600, 'adelanto_sueldo'))
        || pg_temp.r(v_ad, pg_temp.cobro(v_by, 400, 'adelanto_sueldo'));
  IF v_txt !~ '^PASA.*PASA' THEN v_fallas := v_fallas || ('C2/C3 · no se armaron los adelantos: ' || v_txt); END IF;
  v_debe := pg_temp.debe(v_emp);
  v_txt := pg_temp.r(v_ad, pg_temp.cambiar(v_ad, v_bx, v_cl, v_prod, 'cliente_original'));
  v_nuevo := (NULLIF(substr(v_txt, 6), '')::jsonb->>'nuevo_pedido_id')::bigint;
  IF v_txt !~ '"success": true' OR EXISTS (SELECT 1 FROM pagos WHERE pedido_id IN (v_bx, v_nuevo) AND forma_pago = 'adelanto_sueldo')
     OR pg_temp.debe(v_emp) <> v_debe - 600 OR pg_temp.a_favor(v_ce) <> 0 THEN
    v_fallas := v_fallas || format('C2 · el cambio a «cliente_original» no devolvió el adelanto: %s (debe %s, antes %s; a favor %s)',
                                   v_txt, pg_temp.debe(v_emp), v_debe, pg_temp.a_favor(v_ce));
  END IF;
  v_debe := pg_temp.debe(v_emp);
  -- MC3 · sin la devolución del cambio con «pedido_nuevo», el adelanto viaja y lo frena el trigger
  -- de la cuenta (CL no es un empleado): el cambio no se hace.
  BEGIN
    PERFORM pg_temp.mutar('public.cambiar_cliente_pedido(bigint,bigint,uuid,jsonb,numeric,numeric,numeric,text,text)',
                          'IF p_destino_pagos = ''pedido_nuevo'' THEN
    PERFORM public._adelanto_devolver_a_cuenta(', 'IF false THEN
    PERFORM public._adelanto_devolver_a_cuenta(');
    v_txt := pg_temp.r(v_ad, pg_temp.cambiar(v_ad, v_by, v_cl, v_prod, 'pedido_nuevo'));
    IF v_txt ~ '"success": true' AND pg_temp.debe(v_emp) = v_debe - 400 THEN
      v_txt := 'PASA igual: ' || v_txt;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('MC3 · C3 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.cambiar(v_ad, v_by, v_cl, v_prod, 'pedido_nuevo'));
  v_nuevo := (NULLIF(substr(v_txt, 6), '')::jsonb->>'nuevo_pedido_id')::bigint;
  IF v_txt !~ '"success": true' OR EXISTS (SELECT 1 FROM pagos WHERE pedido_id IN (v_by, v_nuevo) AND forma_pago = 'adelanto_sueldo')
     OR pg_temp.debe(v_emp) <> v_debe - 400 OR pg_temp.a_favor(v_ce) <> 0
     OR (SELECT total - COALESCE(monto_pagado, 0) FROM pedidos WHERE id = v_nuevo) <> 1000 THEN
    v_fallas := v_fallas || format('C3 · el cambio a «pedido_nuevo» no devolvió el adelanto: %s (debe %s, antes %s; a favor %s)',
                                   v_txt, pg_temp.debe(v_emp), v_debe, pg_temp.a_favor(v_ce));
  END IF;

  -- MC2 · sin la devolución de la cancelación, la rama «cliente_original» no lo devuelve. Va después de
  -- los cambios de cliente de verdad: el plan de cambiar_cliente_pedido que llamó al mutante no se reusa.
  v_debe := pg_temp.debe(v_emp);
  BEGIN
    PERFORM pg_temp.mutar('public.cancelar_pedido_con_stock(bigint,text,uuid,text)',
                          'AND forma_pago = ''adelanto_sueldo''', 'AND false');
    v_txt := pg_temp.r(v_ad, pg_temp.cambiar(v_ad, v_bx2, v_cl, v_prod, 'cliente_original'));
    IF v_txt ~ '"success": true' AND pg_temp.debe(v_emp) = v_debe - 500 THEN
      v_txt := 'PASA igual: ' || v_txt;
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  -- Sin la pieza, la red de abajo frena la rama: el adelanto no se suelta, pero tampoco se devuelve.
  IF v_txt !~ 'es un adelanto de sueldo: va siempre contra una boleta' THEN v_fallas := v_fallas || ('MC2 · C2 no muerde: ' || v_txt); END IF;

  -- ----------------------------------------------- C4 · el excedente lo devuelve -
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_ce, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_t) RETURNING id INTO v_bz;
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_bz, 200, 'adelanto_sueldo'))
        || pg_temp.r(v_ad, pg_temp.cobro(v_bz, 800, 'adelanto_sueldo'));
  IF v_txt !~ '^PASA.*PASA' THEN v_fallas := v_fallas || ('C4 · no se armaron los adelantos: ' || v_txt); END IF;
  v_debe := pg_temp.debe(v_emp);
  -- El total baja sin la reconciliación (la saltea el mismo GUC que usan las reimputaciones).
  PERFORM set_config('app.reimputacion_pagos', 'on', true);
  UPDATE pedidos SET total = 100 WHERE id = v_bz;
  PERFORM set_config('app.reimputacion_pagos', 'off', true);
  -- MC4 · sin la rama del adelanto, el excedente no se devuelve (lo frena la red de abajo).
  BEGIN
    PERFORM pg_temp.mutar('public._pagos_excedente_a_favor(bigint)',
                          'IF v_pago.forma_pago = ''adelanto_sueldo'' THEN', 'IF false THEN');
    v_txt := pg_temp.r(NULL, format('SELECT public._pagos_excedente_a_favor(%s)::text', v_bz));
    IF pg_temp.debe(v_emp) = v_debe - 900 THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('MC4 · C4 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(NULL, format('SELECT public._pagos_excedente_a_favor(%s)::text', v_bz));
  IF v_txt <> 'PASA 0' OR pg_temp.en_boleta(v_bz) <> 100
     OR (SELECT count(*) FROM pagos WHERE pedido_id = v_bz) <> 1
     OR pg_temp.debe(v_emp) <> v_debe - 900 OR pg_temp.a_favor(v_ce) <> 0 THEN
    v_fallas := v_fallas || format('C4 · el excedente no devolvió el adelanto: %s (en BZ %s, debe %s, antes %s; a favor %s)',
                                   v_txt, pg_temp.en_boleta(v_bz), pg_temp.debe(v_emp), v_debe, pg_temp.a_favor(v_ce));
  END IF;

  -- ------------------------------------------------- C5 · desimputar lo devuelve -
  -- Un adelanto de antes, cargado por el FIFO de la ficha (marca a_cuenta).
  INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, a_cuenta)
  VALUES (v_ce, v_b2, 200, 'adelanto_sueldo', v_hoy, v_ad, 1, true) RETURNING id INTO v_pv;
  v_debe := pg_temp.debe(v_emp);
  -- MC5 · sin la rama del adelanto, quitarlo no lo devuelve (lo frena la red de abajo).
  BEGIN
    PERFORM pg_temp.mutar('public.desimputar_pago(bigint,bigint)',
                          'IF v_pago.forma_pago = ''adelanto_sueldo'' THEN', 'IF false THEN');
    v_txt := pg_temp.r(v_ad, format('SELECT public.desimputar_pago(%s, %s)::text', v_pv, v_b2));
    IF pg_temp.debe(v_emp) = v_debe - 200 THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('MC5 · C5 no muerde: ' || v_txt); END IF;

  -- ----------------------------------------------------- S · la red de abajo -
  v_txt := pg_temp.r(NULL, format('UPDATE public.pagos SET pedido_id = NULL WHERE id = %s RETURNING id::text', v_pv));
  IF v_txt !~ '^23514 .*es un adelanto de sueldo: va siempre contra una boleta' THEN
    v_fallas := v_fallas || ('S3 · el server soltó el adelanto: ' || v_txt);
  END IF;
  -- M5 · sin el trigger, lo frena el CHECK.
  BEGIN
    ALTER TABLE public.pagos DISABLE TRIGGER trg_pagos_adelanto_con_boleta;
    v_txt := pg_temp.r(NULL, format('UPDATE public.pagos SET pedido_id = NULL WHERE id = %s RETURNING id::text', v_pv));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^23514 .*pagos_adelanto_con_boleta' THEN v_fallas := v_fallas || ('M5 · el CHECK no muerde: ' || v_txt); END IF;
  -- M6 · sin el trigger ni el CHECK, el adelanto queda suelto.
  BEGIN
    ALTER TABLE public.pagos DISABLE TRIGGER trg_pagos_adelanto_con_boleta;
    ALTER TABLE public.pagos DROP CONSTRAINT pagos_adelanto_con_boleta;
    v_txt := pg_temp.r(NULL, format('UPDATE public.pagos SET pedido_id = NULL WHERE id = %s RETURNING id::text', v_pv));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('M6 · S3 no muerde: ' || v_txt); END IF;
  -- Los mutantes se deshicieron: el freno sigue.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pagos_adelanto_con_boleta')
     OR (SELECT tgenabled FROM pg_trigger WHERE tgname = 'trg_pagos_adelanto_con_boleta') <> 'O' THEN
    v_fallas := v_fallas || text 'M · un mutante no se deshizo';
  END IF;

  -- C5 de verdad: el a_cuenta de B2 y el de $ 600 de B1 (sin marcas).
  v_txt := pg_temp.r(v_ad, format('SELECT public.desimputar_pago(%s, %s)::text', v_pv, v_b2))
        || pg_temp.r(v_ad, format('SELECT public.desimputar_pago(%s, %s)::text', (SELECT min(id) FROM pagos WHERE pedido_id = v_b1), v_b1));
  IF v_txt !~ '^PASA .*"adelanto_devuelto": true.*PASA .*"adelanto_devuelto": true'
     OR EXISTS (SELECT 1 FROM pagos WHERE id = v_pv)
     OR pg_temp.en_boleta(v_b2) <> 0 OR pg_temp.en_boleta(v_b1) <> 400
     OR pg_temp.debe(v_emp) <> v_debe - 800 OR pg_temp.a_favor(v_ce) <> 0 THEN
    v_fallas := v_fallas || format('C5 · quitarlo de la boleta no lo devolvió: %s (en B1 %s, en B2 %s, debe %s, antes %s; a favor %s)',
                                   v_txt, pg_temp.en_boleta(v_b1), pg_temp.en_boleta(v_b2), pg_temp.debe(v_emp), v_debe,
                                   pg_temp.a_favor(v_ce));
  END IF;

  -- R1 · el reintento de quitar el de B2, que ya no existe.
  v_txt := pg_temp.r(v_ad, format('SELECT public.desimputar_pago(%s, %s)::text', v_pv, v_b2));
  IF v_txt !~ '^PASA .*"ya_devuelto": true' THEN
    v_fallas := v_fallas || ('R1 · el reintento de quitar un adelanto ya devuelto: ' || v_txt);
  END IF;
  -- MR1 · sin mirar audit_logs, el reintento da «Pago no encontrado».
  BEGIN
    PERFORM pg_temp.mutar('public.desimputar_pago(bigint,bigint)',
                          'IF EXISTS (SELECT 1 FROM audit_logs a', 'IF false AND EXISTS (SELECT 1 FROM audit_logs a');
    v_txt := pg_temp.r(v_ad, format('SELECT public.desimputar_pago(%s, %s)::text', v_pv, v_b2));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^P0002 Pago no encontrado' THEN v_fallas := v_fallas || ('MR1 · R1 no muerde: ' || v_txt); END IF;

  -- C6 · eliminar la boleta lo devuelve.
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_ce, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_t) RETURNING id INTO v_be;
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_be, 1000, 'adelanto_sueldo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('C6 · no se armó el adelanto de BE: ' || v_txt); END IF;
  v_debe := pg_temp.debe(v_emp);
  -- MC6 · sin la devolución, eliminar la boleta no lo devuelve (lo frena la red de abajo).
  BEGIN
    PERFORM pg_temp.mutar('public.eliminar_pedido_completo(bigint,uuid,text,boolean)',
                          'AND forma_pago = ''adelanto_sueldo''', 'AND false');
    v_txt := pg_temp.r_srv(v_ad, format('SELECT public.eliminar_pedido_completo(%s, %L::uuid, ''ensayo ADL'')::text', v_be, v_ad));
    IF pg_temp.debe(v_emp) = v_debe - 1000 THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('MC6 · C6 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r_srv(v_ad, format('SELECT public.eliminar_pedido_completo(%s, %L::uuid, ''ensayo ADL'')::text', v_be, v_ad));
  IF v_txt !~ '"success": true' OR EXISTS (SELECT 1 FROM pedidos WHERE id = v_be)
     OR pg_temp.debe(v_emp) <> v_debe - 1000 OR pg_temp.a_favor(v_ce) <> 0 THEN
    v_fallas := v_fallas || format('C6 · eliminar la boleta no devolvió el adelanto: %s (debe %s, antes %s; a favor %s)',
                                   v_txt, pg_temp.debe(v_emp), v_debe, pg_temp.a_favor(v_ce));
  END IF;

  -- N1 · la NC de toda la boleta devuelve el adelanto entero.
  v_bn := pg_temp.boleta(v_ad, v_ce, v_prod, v_t);
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_bn, 1000, 'adelanto_sueldo'));
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_bn;
  v_debe := pg_temp.debe(v_emp);
  -- MN1 · sin la devolución en la NC, el crédito queda a favor y EMP sigue debiendo.
  BEGIN
    PERFORM pg_temp.mutar('public.crear_nota_credito_venta_impl(bigint,bigint,jsonb,text,text)',
                          '_adelanto_devolver_hasta(p_pedido_id, GREATEST(v_total - v_falta_adl, 0),',
                          '_adelanto_devolver_hasta(p_pedido_id, 0,');
    v_txt := pg_temp.r(v_ad, pg_temp.nc(v_bn, 10));
    IF v_txt LIKE 'PASA%' AND pg_temp.debe(v_emp) = v_debe - 1000 THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('MN1 · N1 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.nc(v_bn, 10));
  v_nc := (NULLIF(substr(v_txt, 6), '')::jsonb->>'nota_credito_id')::bigint;
  IF v_txt !~ '"adelanto_devuelto": 1000' OR pg_temp.en_boleta(v_bn) <> 0
     OR pg_temp.debe(v_emp) <> v_debe - 1000 OR pg_temp.a_favor(v_ce) <> 0
     OR (SELECT total - COALESCE(monto_pagado, 0) FROM pedidos WHERE id = v_bn) <> 0 THEN
    v_fallas := v_fallas || format('N1 · la NC no devolvió el adelanto: %s (debe %s, antes %s; a favor %s)',
                                   v_txt, pg_temp.debe(v_emp), v_debe, pg_temp.a_favor(v_ce));
  END IF;
  -- N4 · anular la NC no repone el adelanto.
  v_debe := pg_temp.debe(v_emp);
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_nota_credito_venta(%s, ''ensayo ADL'')::text', v_nc));
  IF v_txt !~ '"success": true' OR pg_temp.en_boleta(v_bn) <> 0 OR pg_temp.debe(v_emp) <> v_debe
     OR (SELECT total - COALESCE(monto_pagado, 0) FROM pedidos WHERE id = v_bn) <> 1000 THEN
    v_fallas := v_fallas || format('N4 · anular la NC: %s (debe %s, antes %s)', v_txt, pg_temp.debe(v_emp), v_debe);
  END IF;

  -- N2 · NC parcial: recorta el adelanto.
  v_bn := pg_temp.boleta(v_ad, v_ce, v_prod, v_t);
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_bn, 1000, 'adelanto_sueldo'));
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_bn;
  v_debe := pg_temp.debe(v_emp);
  -- MN2 · sin el recorte, la cuenta de EMP no baja.
  BEGIN
    PERFORM pg_temp.mutar('public._adelanto_devolver_hasta(bigint,numeric,text)',
                          'SET monto = monto - v_quitar,', 'SET monto = monto,');
    v_txt := pg_temp.r(v_ad, pg_temp.nc(v_bn, 4));
    IF v_txt LIKE 'PASA%' AND pg_temp.debe(v_emp) = v_debe - 400 THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('MN2 · N2 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.nc(v_bn, 4));
  IF v_txt !~ '"adelanto_devuelto": 400' OR pg_temp.en_boleta(v_bn) <> 600
     OR pg_temp.debe(v_emp) <> v_debe - 400 OR pg_temp.a_favor(v_ce) <> 0
     OR (SELECT total - COALESCE(monto_pagado, 0) FROM pedidos WHERE id = v_bn) <> 0 THEN
    v_fallas := v_fallas || format('N2 · la NC parcial: %s (en BN2 %s, debe %s, antes %s)',
                                   v_txt, pg_temp.en_boleta(v_bn), pg_temp.debe(v_emp), v_debe);
  END IF;

  -- N3 · NC mayor que el adelanto, con otra parte cobrada en efectivo.
  v_bn := pg_temp.boleta(v_ad, v_ce, v_prod, v_t);
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_bn, 400, 'adelanto_sueldo'))
        || pg_temp.r(v_ad, pg_temp.cobro(v_bn, 600, 'efectivo'));
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_bn;
  v_debe := pg_temp.debe(v_emp);
  v_txt := pg_temp.r(v_ad, pg_temp.nc(v_bn, 7));
  IF v_txt !~ '"adelanto_devuelto": 400' OR v_txt !~ '"credito_aplicado_pedido": 400'
     OR pg_temp.en_boleta(v_bn) <> 0 OR pg_temp.debe(v_emp) <> v_debe - 400
     OR (SELECT total - COALESCE(monto_pagado, 0) FROM pedidos WHERE id = v_bn) <> 0 THEN
    v_fallas := v_fallas || format('N3 · la NC mayor que el adelanto: %s (debe %s, antes %s)', v_txt, pg_temp.debe(v_emp), v_debe);
  END IF;

  -- N5 · la NC pasa por el freno de la propia ficha, también en el recorte.
  v_bn := pg_temp.boleta(v_ad, v_cf, v_prod, v_t);
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_bn, 300, 'adelanto_sueldo'))
        || pg_temp.r(v_ad, pg_temp.cobro(v_bn, 700, 'efectivo'));
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_bn;
  v_debe := pg_temp.debe(v_emp2);
  v_txt := pg_temp.r(v_ad2, pg_temp.nc(v_bn, 2));
  IF v_txt !~ '^42501 Un adelanto de sueldo de tu propia ficha' OR pg_temp.en_boleta(v_bn) <> 300 THEN
    v_fallas := v_fallas || ('N5 · AD2 emitió una NC que le devolvía su propio adelanto: ' || v_txt);
  END IF;
  -- MP2 · sin el freno en la rama del recorte, AD2 la emite.
  BEGIN
    PERFORM pg_temp.mutar('public._adelanto_devolver_hasta(bigint,numeric,text)',
                          'PERFORM public._adelanto_frenar_propia_ficha(r.id, r.cliente_id);', 'NULL;');
    v_txt := pg_temp.r(v_ad2, pg_temp.nc(v_bn, 2));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('MP2 · N5 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.nc(v_bn, 2));
  IF v_txt !~ '"adelanto_devuelto": 200' OR pg_temp.en_boleta(v_bn) <> 100 OR pg_temp.debe(v_emp2) <> v_debe - 200 THEN
    v_fallas := v_fallas || format('N5 · la NC de AD: %s (EMP2 debe %s, antes %s)', v_txt, pg_temp.debe(v_emp2), v_debe);
  END IF;

  -- N6 · del más nuevo al más viejo.
  v_bn := pg_temp.boleta(v_ad, v_ce, v_prod, v_t);
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_bn, 300, 'adelanto_sueldo'))
        || pg_temp.r(v_ad, pg_temp.cobro(v_bn, 400, 'adelanto_sueldo'))
        || pg_temp.r(v_ad, pg_temp.cobro(v_bn, 300, 'efectivo'));
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_bn;
  -- MN4 · con el orden al revés, recorta el viejo.
  BEGIN
    PERFORM pg_temp.mutar('public._adelanto_devolver_hasta(bigint,numeric,text)',
                          'ORDER BY fecha DESC, id DESC', 'ORDER BY fecha ASC, id ASC');
    v_txt := pg_temp.r(v_ad, pg_temp.nc(v_bn, 3));
    v_txt := (SELECT string_agg(monto::text, ',' ORDER BY id) FROM pagos WHERE pedido_id = v_bn AND forma_pago = 'adelanto_sueldo');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = COALESCE(v_txt, '');
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt = '300.00,100.00' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('MN4 · N6 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.nc(v_bn, 3));
  IF v_txt !~ '"adelanto_devuelto": 300'
     OR (SELECT string_agg(monto::text, ',' ORDER BY id) FROM pagos WHERE pedido_id = v_bn AND forma_pago = 'adelanto_sueldo')
        IS DISTINCT FROM '300.00,100.00' THEN
    v_fallas := v_fallas || format('N6 · el orden de la devolución: %s (adelantos %s)', v_txt,
                                   (SELECT string_agg(monto::text, ',' ORDER BY id) FROM pagos WHERE pedido_id = v_bn AND forma_pago = 'adelanto_sueldo'));
  END IF;

  -- N7 · primero la deuda.
  v_bn := pg_temp.boleta(v_ad, v_ce, v_prod, v_t);
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_bn, 500, 'adelanto_sueldo'));
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_bn;
  v_debe := pg_temp.debe(v_emp);
  -- MN3 · sin «primero la deuda», devuelve el adelanto.
  BEGIN
    PERFORM pg_temp.mutar('public.crear_nota_credito_venta_impl(bigint,bigint,jsonb,text,text)',
                          'GREATEST(v_total - v_falta_adl, 0)', 'v_total');
    v_txt := pg_temp.r(v_ad, pg_temp.nc(v_bn, 5));
    IF v_txt LIKE 'PASA%' AND pg_temp.debe(v_emp) = v_debe THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('MN3 · N7 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.nc(v_bn, 5));
  IF v_txt !~ '"adelanto_devuelto": 0' OR pg_temp.en_boleta(v_bn) <> 500 OR pg_temp.debe(v_emp) <> v_debe
     OR (SELECT total - COALESCE(monto_pagado, 0) FROM pedidos WHERE id = v_bn) <> 0 THEN
    v_fallas := v_fallas || format('N7 · primero la deuda: %s (en BN7 %s, debe %s, antes %s)',
                                   v_txt, pg_temp.en_boleta(v_bn), pg_temp.debe(v_emp), v_debe);
  END IF;

  -- N8 · la NC supera la deuda: el resto devuelve adelanto.
  v_bn := pg_temp.boleta(v_ad, v_ce, v_prod, v_t);
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_bn, 500, 'adelanto_sueldo'));
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_bn;
  v_debe := pg_temp.debe(v_emp);
  v_txt := pg_temp.r(v_ad, pg_temp.nc(v_bn, 7));
  IF v_txt !~ '"adelanto_devuelto": 200' OR pg_temp.en_boleta(v_bn) <> 300 OR pg_temp.debe(v_emp) <> v_debe - 200
     OR (SELECT total - COALESCE(monto_pagado, 0) FROM pedidos WHERE id = v_bn) <> 0 THEN
    v_fallas := v_fallas || format('N8 · la NC mayor que la deuda: %s (en BN8 %s, debe %s, antes %s)',
                                   v_txt, pg_temp.en_boleta(v_bn), pg_temp.debe(v_emp), v_debe);
  END IF;

  -- CM1/CM2/CM3 · comisión y metas de P.
  INSERT INTO metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo, usuario_id)
  VALUES (1, v_p, date_trunc('month', v_hoy)::date, (date_trunc('month', v_hoy) + interval '1 month - 1 day')::date,
          'facturacion', 100000, v_ad) RETURNING id INTO v_meta;
  v_bcm := pg_temp.boleta(v_ad, v_ce, v_prod, v_t);
  UPDATE pedidos SET usuario_id = v_p WHERE id = v_bcm;
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_bcm, 1000, 'adelanto_sueldo'));
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_bcm;
  v_txt := pg_temp.r(v_ad, pg_temp.nc(v_bcm, 10));
  v_nc := (NULLIF(substr(v_txt, 6), '')::jsonb->>'nota_credito_id')::bigint;
  IF v_txt !~ '"adelanto_devuelto": 1000'
     OR (SELECT adelanto_devuelto FROM notas_credito_venta WHERE id = v_nc) <> 1000
     OR EXISTS (SELECT 1 FROM public._comision_lineas(ARRAY[v_bcm]) c WHERE c.base > 0) THEN
    v_fallas := v_fallas || format('CM1 · la NC «otro» hizo comisionar la boleta del adelanto: %s (%s)', v_txt,
                                   (SELECT jsonb_agg(to_jsonb(c)) FROM public._comision_lineas(ARRAY[v_bcm]) c));
  END IF;
  -- MCM1 · sin lo devuelto por las notas, comisiona.
  BEGIN
    PERFORM pg_temp.mutar('public._comision_lineas(bigint[])', 'SUM(n.adelanto_devuelto)', '0 * SUM(n.adelanto_devuelto)');
    v_n2 := (SELECT count(*) FROM public._comision_lineas(ARRAY[v_bcm]) c WHERE c.base > 0);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_n2::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^[1-9]' THEN v_fallas := v_fallas || ('MCM1 · CM1 no muerde: ' || v_txt); END IF;
  -- CM4 · el gerencial: la base de P es 0 y las base_nc cierran contra base_comision.
  v_txt := pg_temp.r(v_ad, format('SELECT public.reporte_gerencial(1, %L::date, %L::date)::text', v_hoy, v_hoy));
  IF v_txt NOT LIKE 'PASA%'
     OR COALESCE((SELECT (x->>'base_nc')::numeric FROM jsonb_array_elements(substr(v_txt, 6)::jsonb->'vendedores') x
                   WHERE x->>'id' = v_p::text), 0) <> 0
     OR (SELECT COALESCE(sum((x->>'base_nc')::numeric), 0) FROM jsonb_array_elements(substr(v_txt, 6)::jsonb->'vendedores') x)
        <> (substr(v_txt, 6)::jsonb->'kpis'->>'base_comision')::numeric THEN
    v_fallas := v_fallas || ('CM4 · el gerencial no cierra con la NC del adelanto: ' || left(v_txt, 300));
  END IF;
  -- MRG1 · sin lo devuelto por las notas, la base de P no es 0.
  BEGIN
    PERFORM pg_temp.mutar('public.reporte_gerencial(bigint,date,date,boolean,boolean)',
                          'SUM(n.adelanto_devuelto)', '0 * SUM(n.adelanto_devuelto)');
    v_txt := pg_temp.r(v_ad, format('SELECT public.reporte_gerencial(1, %L::date, %L::date)::text', v_hoy, v_hoy));
    v_txt := COALESCE((SELECT x->>'base_nc' FROM jsonb_array_elements(substr(v_txt, 6)::jsonb->'vendedores') x
                        WHERE x->>'id' = v_p::text), '0');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^[1-9]' THEN v_fallas := v_fallas || ('MRG1 · CM4 no muerde: ' || v_txt); END IF;
  -- CM2 · anulada la NC, nunca comisiona y la liquidación no tiene ajuste. La ficha de P y su
  -- liquidación congelada con la NC vigente (como liquidar_empleado: las líneas de
  -- _liquidacion_lineas, de las que no sale nada de BC).
  INSERT INTO empleados (sucursal_id, nombre, puesto, usuario_id, creado_por)
  VALUES (1, v_tag || ' EP', 'preventista', v_p, v_ad) RETURNING id INTO v_ep;
  INSERT INTO empleado_arreglos (empleado_id, vigente_desde, sueldo, frecuencia, comisiona, creado_por)
  VALUES (v_ep, v_hoy - 30, 0, 'mensual', true, v_ad);
  INSERT INTO empleado_liquidaciones (empleado_id, desde, hasta, frecuencia, sucursal_al_liquidar, de_las_dos,
                                      saldo_anterior, a_pagar, pagado, fecha_pago, creado_por, created_at)
  VALUES (v_ep, date_trunc('month', v_hoy)::date, v_hoy, 'mensual', 1, false, 0, 0, 0, v_hoy, v_ad, now())
  RETURNING id INTO v_liq;
  INSERT INTO empleado_liquidacion_lineas (liquidacion_id, empleado_id, pedido_id, usuario_id, clave, producto_id,
                                           combo_id, origen_precio, regla_id, pct, base, comision, tipo, motivo, entregado_el)
  SELECT v_liq, v_ep, l.pedido_id, l.usuario_id, l.clave, l.producto_id, l.combo_id, l.origen_precio, l.regla_id,
         l.pct, l.base, l.comision, l.tipo, l.motivo, l.entregado_el
    FROM public._liquidacion_lineas((SELECT e FROM empleados e WHERE e.id = v_ep), v_hoy) l;
  IF EXISTS (SELECT 1 FROM empleado_liquidacion_lineas WHERE liquidacion_id = v_liq AND pedido_id = v_bcm) THEN
    v_fallas := v_fallas || text 'CM2 · con la NC vigente la liquidación ya traía una línea de BC';
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_nota_credito_venta(%s, ''ensayo ADL'')::text', v_nc));
  IF v_txt !~ '"success": true'
     OR EXISTS (SELECT 1 FROM public._comision_lineas(ARRAY[v_bcm]) c WHERE c.base > 0)
     OR EXISTS (SELECT 1 FROM public._liquidacion_lineas((SELECT e FROM empleados e WHERE e.id = v_ep), v_hoy) l
                 WHERE l.pedido_id = v_bcm) THEN
    v_fallas := v_fallas || ('CM2 · anulada la NC, la boleta comisiona o la liquidación tiene un ajuste: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.reporte_gerencial(1, %L::date, %L::date)::text', v_hoy, v_hoy));
  IF COALESCE((SELECT (x->>'base_nc')::numeric FROM jsonb_array_elements(substr(v_txt, 6)::jsonb->'vendedores') x
                WHERE x->>'id' = v_p::text), 0) <> 0 THEN
    v_fallas := v_fallas || ('CM2 · anulada la NC, el gerencial le cuenta la base a P: ' || left(v_txt, 300));
  END IF;
  -- MCM2 · contando sólo las notas vigentes, comisiona y la liquidación trae un ajuste.
  BEGIN
    PERFORM pg_temp.mutar('public._comision_lineas(bigint[])',
                          'WHERE n.pedido_id = p.id), 0)', 'WHERE n.pedido_id = p.id AND NOT n.anulada), 0)');
    v_txt := (SELECT count(*) FROM public._comision_lineas(ARRAY[v_bcm]) c WHERE c.base > 0)::text || '/'
          || (SELECT count(*) FROM public._liquidacion_lineas((SELECT e FROM empleados e WHERE e.id = v_ep), v_hoy) l
               WHERE l.pedido_id = v_bcm)::text;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^[1-9][0-9]*/[1-9]' THEN v_fallas := v_fallas || ('MCM2 · CM2 no muerde: ' || v_txt); END IF;
  -- CM3 · metas: desimputar, cobrar en efectivo, y sigue afuera.
  -- #1727: CE es un empleado, y su venta ya no cuenta para las metas por defecto; con la venta a
  -- empleados contando, lo que la deja afuera es la marca del adelanto (lo que mira MME1). La pone el
  -- admin del ensayo por la RPC, en la sucursal del ensayo (la de pg_temp.r).
  v_txt := pg_temp.r(v_ad, 'SELECT public.actualizar_venta_empleados_cuenta_metas(p_cuenta => true)::text');
  IF v_txt <> 'PASA true' THEN
    v_fallas := v_fallas || ('CM3 · no se pudo poner la venta a empleados contando para las metas: ' || v_txt);
  END IF;
  v_bd := pg_temp.boleta(v_ad, v_ce, v_prod, v_t);
  UPDATE pedidos SET usuario_id = v_p WHERE id = v_bd;
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_bd, 1000, 'adelanto_sueldo'));
  v_txt := pg_temp.r(v_ad, format('SELECT public.desimputar_pago(%s, %s)::text',
                                  (SELECT id FROM pagos WHERE pedido_id = v_bd AND forma_pago = 'adelanto_sueldo'), v_bd));
  v_txt := v_txt || ' / ' || pg_temp.r(v_ad, pg_temp.cobro(v_bd, 1000, 'efectivo'));
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_bd;
  v_n2 := (SELECT logrado FROM public._metas_logrado(ARRAY[v_meta]));
  IF v_txt !~ '^PASA .* / PASA' OR NOT (SELECT tuvo_adelanto_sueldo FROM pedidos WHERE id = v_bd)
     OR COALESCE(v_n2, 0) <> 0 THEN
    v_fallas := v_fallas || format('CM3 · la boleta que tuvo adelanto cuenta para las metas: %s (logrado %s)', v_txt, v_n2);
  END IF;
  -- MME1 · sin la marca, cuenta.
  BEGIN
    PERFORM pg_temp.mutar('public._metas_logrado(bigint[])',
                          'SELECT tp.id FROM pedidos tp WHERE tp.tuvo_adelanto_sueldo',
                          'SELECT tp.id FROM pedidos tp WHERE false');
    v_n2 := (SELECT logrado FROM public._metas_logrado(ARRAY[v_meta]));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = COALESCE(v_n2, 0)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt !~ '^[1-9]' THEN v_fallas := v_fallas || ('MME1 · CM3 no muerde: ' || v_txt); END IF;

  -- P1 · nadie se devuelve un adelanto de su propia ficha.
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cf, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_t) RETURNING id INTO v_bf;
  v_debe := pg_temp.debe(v_emp2);
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_bf, 300, 'adelanto_sueldo'));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.debe(v_emp2) <> v_debe + 300 THEN
    v_fallas := v_fallas || format('P1 · no se armó el adelanto de BF: %s (EMP2 debe %s)', v_txt, pg_temp.debe(v_emp2));
  END IF;
  v_pv := (SELECT id FROM pagos WHERE pedido_id = v_bf AND forma_pago = 'adelanto_sueldo');
  v_txt := pg_temp.r(v_ad2, format('SELECT public.desimputar_pago(%s, %s)::text', v_pv, v_bf));
  IF v_txt !~ '^42501 Un adelanto de sueldo de tu propia ficha' OR pg_temp.en_boleta(v_bf) <> 300 OR pg_temp.debe(v_emp2) <> v_debe + 300 THEN
    v_fallas := v_fallas || ('P1 · AD2 se quitó un adelanto de su propia ficha: ' || v_txt);
  END IF;
  -- MP1 · sin el freno, AD2 se lo quita.
  BEGIN
    PERFORM pg_temp.mutar('public._adelanto_frenar_propia_ficha(bigint,bigint)',
                          'IF auth.uid() IS NOT NULL', 'IF false');
    v_txt := pg_temp.r(v_ad2, format('SELECT public.desimputar_pago(%s, %s)::text', v_pv, v_bf));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('MP1 · P1 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.desimputar_pago(%s, %s)::text', v_pv, v_bf));
  IF v_txt !~ '"adelanto_devuelto": true' OR pg_temp.debe(v_emp2) <> v_debe THEN
    v_fallas := v_fallas || format('P1 · AD no le quitó el adelanto a AD2: %s (EMP2 debe %s)', v_txt, pg_temp.debe(v_emp2));
  END IF;

  -- K1 · con la caja de quien lo cobró cerrada no se devuelve. Se deshace al salir del bloque (la caja
  -- de AD cerrada hoy frenaría los cobros de abajo).
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_ce, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_t) RETURNING id INTO v_bk;
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_bk, 200, 'adelanto_sueldo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('K1 · no se armó el adelanto de BK: ' || v_txt); END IF;
  v_pv := (SELECT id FROM pagos WHERE pedido_id = v_bk AND forma_pago = 'adelanto_sueldo');
  -- K2 · la boleta de la NC, con el adelanto cobrado por AD antes de cerrar la caja.
  v_bkn := pg_temp.boleta(v_ad, v_ce, v_prod, v_t);
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_bkn, 1000, 'adelanto_sueldo'));
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_bkn;
  BEGIN
    INSERT INTO rendiciones_control (fecha, transportista_id, sucursal_id, estado)
    VALUES (v_hoy, (SELECT cobrado_por FROM pagos WHERE id = v_pv), 1, 'confirmada');
    v_txt := pg_temp.r(v_ad, pg_temp.nc(v_bkn, 10));
    IF v_txt !~ ('^42501 No se puede emitir la nota: el adelanto de esta boleta está en una caja ya cerrada \(hasta el '
                 || to_char(v_hoy, 'DD/MM/YYYY') || '\)$')
       OR pg_temp.en_boleta(v_bkn) <> 1000 THEN
      v_fallas := v_fallas || ('K2 · la NC con la caja del adelanto cerrada: ' || v_txt);
    END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.desimputar_pago(%s, %s)::text', v_pv, v_bk));
    IF v_txt !~ '^42501 .*cerrada' OR pg_temp.en_boleta(v_bk) <> 200 THEN
      v_fallas := v_fallas || ('K1 · la caja cerrada no frenó la devolución: ' || v_txt);
    END IF;
    -- MK1 · sin el UPDATE monto = monto, la caja cerrada no la frena.
    BEGIN
      PERFORM pg_temp.mutar('public._adelanto_devolver_a_cuenta(bigint[],text)',
                            'SET monto = monto,
           notas', 'SET notas');
      v_txt := pg_temp.r(v_ad, format('SELECT public.desimputar_pago(%s, %s)::text', v_pv, v_bk));
      RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
    EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
              WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
    END;
    IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('MK1 · K1 no muerde: ' || v_txt); END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0K1';
  EXCEPTION WHEN SQLSTATE 'ZZ0K1' THEN NULL;
  END;

  -- La baja de total: el adelanto de E ($ 400) que quedó en B1 se recorta a $ 100.
  v_debe := pg_temp.debe(v_emp);
  v_txt := pg_temp.r(NULL, format('UPDATE public.pedidos SET total = 100 WHERE id = %s RETURNING id::text', v_b1));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.en_boleta(v_b1) <> 100 OR pg_temp.debe(v_emp) <> v_debe - 300
     OR pg_temp.a_favor(v_ce) <> 0 THEN
    v_fallas := v_fallas || format('S4 · la baja de total: %s (en B1 %s, debe %s, antes %s)', v_txt,
                                   pg_temp.en_boleta(v_b1), pg_temp.debe(v_emp), v_debe);
  END IF;

  -- ------------------------------------------------- I · imputar a mano (#1728) -
  v_txt := pg_temp.r(v_e, format('SELECT public.imputar_credito_a_pedido(%s, %s)::text', v_cred, v_b4));
  IF v_txt !~ '^42501 Sólo un admin imputa a mano' OR (SELECT pedido_id FROM pagos WHERE id = v_cred) IS NOT NULL THEN
    v_fallas := v_fallas || ('I1 · el encargado imputó a mano: ' || v_txt);
  END IF;
  -- M4 · sin el «sólo admin», el encargado imputa a mano.
  BEGIN
    PERFORM pg_temp.mutar('public.imputar_credito_a_pedido_impl(bigint,bigint,numeric)',
                          'IF NOT public.es_admin() THEN', 'IF false THEN');
    v_txt := pg_temp.r(v_e, format('SELECT public.imputar_credito_a_pedido(%s, %s)::text', v_cred, v_b4));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('M4 · I1 no muerde: ' || v_txt); END IF;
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
    MESSAGE = format('ENSAYO OK · F1 F2 F3 B1-B8 C1-C6 R1 N1-N8 CM1-CM4 P1 K1 K2 S3 S4 I1 M1 M2 M3 M4 MC1-MC6 MR1 MN1-MN4 MP1 MP2 MCM1 MCM2 MME1 MRG1 MK1 M5 M6 END (hoy %s)', v_hoy);
 END;
END
$ensayo$;
