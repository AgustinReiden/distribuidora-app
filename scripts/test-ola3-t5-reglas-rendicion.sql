-- Ensayo de las migraciones 562_ola3_t5_reglas_rendicion_parte1 y 563_ola3_t5_reglas_rendicion_parte2 (tarjeta T5 de la ola 3,
-- #1690; D6 a D9 y las decisiones del 28/11: «Editar cierre» de una disconformidad, del admin, y los
-- gastos del admin que repartió en su propia rendición).
--
-- Un único DO que arma sus propios datos (gente, clientes y boletas nuevas en la sucursal 1, y un
-- chofer de la 2) y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro.
-- Corre sobre la base de CI sin datos. Sin la migración falla (D6 ya en el primer cobro); con
-- ella, ENSAYO OK. Usa el día argentino (`_tablero_hoy()`), nunca CURRENT_DATE. «Caja» es lo que
-- _rendicion_pagos le da a cada uno.
--
-- Gente: A, B, C, D, F, G, H, K, L, M choferes de la 1; X2 chofer de la 2; IN chofer de la 1
-- desactivado; E y E2 encargados de la 1; AD admin de la 1. N tiene ficha de empleado (y M, la suya).
--
--   D6 · A cobra $ 10.000 y AD le confirma la rendición de hoy. Después B cobra $ 30.000: entran
--        (B 30.000; A sigue en 10.000). A no puede cobrar $ 500 más (42501). E cobra $ 2.000 en la
--        oficina por el FIFO de la ficha y $ 1.000 con el pago masivo, a su nombre: entran (E 3.000).
--        E entrega y cobra en masivo una boleta de B ($ 700, B 30.700). AD le cambia la forma a un
--        cobro de B y anula otro ($ 100), pero no a uno de A (42501). E no puede cobrar en masivo a
--        nombre de A (42501). La caja de A cierra hoy; la de B, nunca;
--        la de la sucursal, hoy.
--   B1 · marcar_rendicion_controlada ya no existe.
--   D8 · D cobra $ 10.000; E la marca en disconformidad. control_rendicion_cerrado da true, y un
--        gasto de $ 300 cargado desde Gastos a esa rendición se rechaza («ya está cerrada»), como un
--        pago al personal de $ 2.000 con su plata. El server cancela una boleta de $ 2.000 que D
--        entregó hoy (como un vale blanco): se rechaza y la disconformidad sigue.
--   CQ · corregir_cobro_rendicion: Q tiene confirmado ayer; un cobro de E2 de hace 3 días no se le
--        pasa a Q (su caja está cerrada hasta ayer, 42501).
--   B2 · consultar_control_rendicion: la disconformidad de D está controlada; una fila «pendiente»
--        de C, no.
--   P2 · 1601-b2: IN (desactivado) no consulta control_rendicion_cerrado, ultima_fecha_caja_cerrada
--        ni rendicion_dia_cerrada (42501).
--   B6 · F: un pedido de hace 120 días entregado hoy ($ 7.000) cuenta en la jornada de hoy, y un
--        cancelado de hoy vale lo que tenía al cancelarse ($ 5.000, la foto), no su total_real
--        ($ 3.000). El detalle del día trae los dos.
--   B3 · 1564-b3: las jornadas de X2 (otra sucursal) no traen su nombre; las de F, sí.
--   B7 · G tiene un pago al personal de $ 100 de su rendición. Se revierte y se carga otro de
--        $ 100 (la suma sigue en 100): confirmar con la huella de antes se rechaza («pagos al
--        personal cambiaron»); con la nueva, pasa. obtener_resumen_rendiciones da las huellas.
--   M1 · H cobró $ 8.000 en efectivo; E la marca en disconformidad y AD corrige el cobro a
--        transferencia. Resolver con lo cobrado de antes (efectivo 8.000) se rechaza («los cobros
--        cambiaron»); con lo de ahora, pasa.
--   GC · GTO-C: M cobró $ 1.000; resolver con $ 1.500 imputados se rechaza («supera»).
--   S2 · SEG-2: M resuelta con $ 300 a cargo de N, $ 200 a cargo de M y $ 100 de robo o pérdida.
--        M ve las tres líneas sin quién las cargó ni el rubro, y la observación sólo de la suya; la
--        de N, «a cargo de otra persona» con su monto y sin el id ni el nombre de N. AD las ve enteras.
--   DS · Lo que se cargó al resolver se corrige sólo deshaciendo la resolución entera (decisión del
--        dueño 28/11): ni el faltante de $ 300 a cargo de N se revierte suelto, ni el gasto del robo
--        de $ 100 se anula suelto (los dos con su motivo).
--   G7 · GTO-7 / D9: E cobró en la oficina (D6). E no carga un gasto a su propia rendición (42501),
--        E2 tampoco a la de E (es de un encargado), AD sí ($ 400). AD no se carga uno a la suya
--        desde Gastos (42501), E sí a la de B ($ 250: B entrega 30.450).
--   D7 · AD cobra $ 5.000 en la oficina, marca su propia rendición en disconformidad y la resuelve
--        con $ 1.000 de robo o pérdida: pasa (el gasto del robo es de su rendición).
--   G9 · D9 al anular: E no anula un gasto de su propia rendición (42501), ni E2 uno de la de E.
--   CL · La clave del cierre: AD confirma la de K con un gasto de $ 300 y una clave; el mismo
--        cierre otra vez devuelve el mismo control, sin otro gasto (K tiene 1). Otro cierre con la
--        misma clave, 22023. La de K2 se cierra con una clave, se reabre y se vuelve a cerrar con lo
--        mismo: entra (la clave se liberó).
--   RL · La clave de la resolución: AD resuelve la de L con una clave; otra vez, el mismo control.
--        Se deshace: la disconformidad sigue cerrada (un gasto no entra) y resolverla otra vez con
--        lo mismo entra.
--   EC · «Editar cierre» de una disconformidad: Z rindió $ 50.000 en efectivo y E le cargó $ 3.000 de
--        combustible al marcarla en disconformidad; el combustible era $ 2.000. E no lo corrige
--        (42501, la corrige un admin), Z tampoco; AD sí, sin reabrirla: sigue en disconformidad, el
--        efectivo a entregar pasa de 47.000 a 48.000 y audit_logs guarda que lo cambió AD.
--   AA · El admin que repartió (AD2) carga $ 5.000 de combustible al cerrar su propia rendición:
--        entra (le quedan 1.000 a entregar). E sigue sin confirmar la suya (42501).
--   SV · Anular una salvedad repone en la caja de quien cobró (decisión del dueño 28/11): J cobró
--        $ 10.000 ayer; la salvedad de $ 2.000 recorta su cobro a $ 8.000; J rinde $ 8.000 y se le
--        confirma ayer. AD anula sin elegir: pide elegir (el recorte es de una caja cerrada). Con
--        «cobrador»: los $ 2.000 vuelven a J, en su rendición de hoy (con la caja de la sucursal
--        cerrada hoy por la de A, que no es de J), y no a la caja de AD.
--   IM · El crédito aplicado no cambia de caja: Q cobró $ 500 a cuenta hoy; AD imputa $ 300 a una
--        boleta: el pedazo sigue siendo de Q (la caja de Q sigue en 500).
--   AN · Un cobro de una rendición cerrada no se anula (el server, no sólo el botón): el de Q de
--        ayer, con la de Q de ayer confirmada, 42501; y el de anteayer, que no tiene control propio
--        pero la caja de Q está cerrada hasta ayer, tampoco.
--   SC · Anular una salvedad con la caja de ese día cerrada (decisión del dueño 28/11): J2 entregó y
--        cobró ayer dos boletas ($ 10.000 y $ 5.000); las salvedades las bajaron a $ 8.000 y $ 4.000 y
--        J2 rindió y cerró ayer. E no la anula (sólo un admin). AD sin elegir: se rechaza y pide
--        elegir. AD con «cobrador»: $ 2.000 vuelven a J2 en su rendición de hoy y la boleta queda
--        saldada. AD con «cliente»: la boleta vuelve a $ 5.000 y debe $ 1.000; J2 no tiene nada nuevo.
--   DA · Un cobro de una rendición en disconformidad no se anula (está cerrada, decisión del dueño
--        28/11): el de D, 42501.
--   RS · Toda diferencia se resuelve (decisión del dueño 28/11): R rindió con $ 1.000 de menos y E la
--        marcó en disconformidad. AD no la confirma sin resolverla (42501). Resolverla sin imputar a
--        nadie y con la nota en blanco se rechaza; con «el chofer trae la plata el lunes», queda
--        resuelta y dice quién la cerró (AD).
--   CK · El reintento del cierre con la misma clave: E marca la de R en disconformidad con una clave;
--        el mismo pedido otra vez (la respuesta se perdió) devuelve el mismo control, no un 42501.
--   DM · Una disconformidad está cerrada y sale sólo resolviéndola (decisión del dueño 28/11): ni E
--        ni AD la reabren con «Reabrir control» (42501), y sigue en disconformidad con su
--        disconformidad_at.
--   CE · «Editar cierre» no cambia quién la cerró: AD corrige el cierre de la disconformidad de R y
--        controlada_por sigue siendo E.
--   SD · Anular una salvedad con el día de quien cobró en disconformidad (D8): K3 entregó y cobró
--        ayer $ 10.000, la salvedad lo recortó a $ 8.000 y E marcó en disconformidad la de K3 de
--        ayer. AD sin elegir: pide elegir y el cobro sigue en 8.000 (antes pasaba a 10.000). Con
--        «cobrador»: $ 2.000 vuelven como un cobro nuevo de hoy de K3; el de ayer sigue en 8.000.
--   SO · La caja es la del dueño del pago vivo: J3 cobró ayer $ 10.000, la salvedad lo recortó a
--        $ 8.000, el cobro se le pasó a M3 (corregir_cobro_rendicion) y se confirmó la de M3 de
--        ayer. AD anula: los $ 2.000 vuelven hoy a M3 (no a J3) y sin la excepción del guard.
--   SH · La caja cerrada es la de HOY: T4 cobró hoy dos boletas de $ 10.000, las salvedades las
--        recortaron a $ 8.000 y E marcó hoy la de T4 en disconformidad. AD sin elegir: pide elegir.
--        Con «cliente», la primera queda debiendo $ 2.000 y no hay cobro nuevo. Con «cobrador», la
--        segunda: $ 2.000 vuelven a T4 en su próximo día abierto (mañana).
--   MX · La elección es sólo del recorte con la caja cerrada: X4 cobró ayer $ 9.000 y Y4 hoy $ 1.000
--        de la misma boleta; la salvedad de $ 2.000 borra el de Y4 y recorta el de X4 a $ 8.000, y se
--        confirma la de X4 de ayer. AD con «cliente»: los $ 1.000 de X4 quedan como deuda y los
--        $ 1.000 de Y4 vuelven a Y4 hoy.
--   SE · El día de la entrega cerrado pide elegir aunque el cobro sea de una caja abierta: C5 y C6
--        entregaron ayer y cobraron hoy; la de C5 de ayer se confirma y la de C6 queda en
--        disconformidad. AD sin elegir: las dos piden elegir. Con «cobrador», el cobro de hoy de C5
--        vuelve a $ 10.000 (su caja de hoy está abierta).
--   SP · La caja que pide elegir es la de quien cobró o entregó, no la de la sucursal: P3 entregó y
--        cobró ayer (su día abierto) y otros choferes cerraron ayer. AD anula sin elegir y el cobro
--        de P3 vuelve a 10.000.
--   FD · La forma de pago de un cobro de una disconformidad se corrige (decisión del dueño 29/11): V3
--        cobró $ 100.000 en efectivo y los cargó como transferencia; E la marcó en disconformidad
--        (le faltan $ 100.000 de efectivo). E no la corrige (ni por la rendición ni por el pago);
--        AD no le cambia quién cobró; AD pasa la forma a efectivo: el efectivo a entregar da
--        $ 100.000 (el faltante, 0), el monto y quién cobró no cambian, sigue en disconformidad, y
--        se resuelve sin imputar, con la nota.
--   AUD· FALT-*, REND-* y PAGO-* de auditoria_integridad() como estaban antes del ensayo.

-- Ola 3 (#1730): el cierre de la rendición lleva el efectivo contado (sin él: «Actualizá la app»). Este
-- ensayo es de antes del número: cierra por pg_temp.ec_cierre, que le pone lo que va a quedar a entregar
-- (o otro número si pide disconformidad) y deja sus disconformidades «de antes» (sin el contado), que se
-- resuelven como siempre. Lo nuevo lo prueba scripts/test-ola3-efectivo-contado.sql.
CREATE TEMP TABLE IF NOT EXISTS ec_contado_por_clave (clave text PRIMARY KEY, contado numeric);
CREATE OR REPLACE FUNCTION pg_temp.ec_contado(p_suc bigint, p_t uuid, p_f date, p_estado text, p_cierre jsonb)
RETURNS numeric LANGUAGE plpgsql SECURITY DEFINER AS $ecf$
DECLARE v numeric;
BEGIN
  SELECT c.contado INTO v FROM pg_temp.ec_contado_por_clave c WHERE c.clave = p_cierre->>'clave';
  IF FOUND THEN RETURN v; END IF;
  v := public._rendicion_efectivo_a_entregar(p_suc, p_t, p_f)
       - COALESCE((SELECT sum((e->>'monto_total')::numeric - COALESCE(g.monto_total, 0))
                     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_cierre->'guardar') = 'array'
                                                    THEN p_cierre->'guardar' ELSE '[]'::jsonb END) e
                     LEFT JOIN public.gastos g ON g.id = (e->>'id')::bigint), 0)
       + COALESCE((SELECT sum(g.monto_total) FROM public.gastos g
                    WHERE g.id IN (SELECT (x #>> '{}')::bigint
                                     FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_cierre->'quitar') = 'array'
                                                                    THEN p_cierre->'quitar' ELSE '[]'::jsonb END) x)), 0);
  v := CASE WHEN p_estado = 'confirmada' THEN GREATEST(v, 0) ELSE GREATEST(v, 0) + 1 END;
  IF p_cierre->>'clave' IS NOT NULL THEN
    INSERT INTO pg_temp.ec_contado_por_clave VALUES (p_cierre->>'clave', v) ON CONFLICT DO NOTHING;
  END IF;
  RETURN v;
END $ecf$;
CREATE OR REPLACE FUNCTION pg_temp.ec_de_antes(p_suc bigint, p_t uuid, p_f date) RETURNS void
LANGUAGE sql SECURITY DEFINER AS $ecf$
  UPDATE public.rendiciones_control SET efectivo_contado = NULL
   WHERE sucursal_id = p_suc AND transportista_id = p_t AND fecha = p_f AND estado = 'disconformidad';
$ecf$;
CREATE OR REPLACE FUNCTION pg_temp.ec_cierre(p_fecha date, p_transportista_id uuid, p_estado text,
                                             p_gastos_rendicion jsonb, p_observaciones text DEFAULT NULL)
RETURNS bigint LANGUAGE plpgsql AS $ecf$
DECLARE
  v_suc bigint := public.current_sucursal_id();
  v_id  bigint;
BEGIN
  v_id := public.confirmar_rendicion(p_fecha, p_transportista_id, p_estado,
            CASE WHEN jsonb_typeof(p_gastos_rendicion) = 'object' AND NOT p_gastos_rendicion ? 'efectivo_contado'
                 THEN p_gastos_rendicion || jsonb_build_object('efectivo_contado',
                        pg_temp.ec_contado(v_suc, p_transportista_id, p_fecha, p_estado, p_gastos_rendicion))
                 ELSE p_gastos_rendicion END,
            p_observaciones);
  PERFORM pg_temp.ec_de_antes(v_suc, p_transportista_id, p_fecha);
  RETURN v_id;
END $ecf$;

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'T5 ' || left(gen_random_uuid()::text, 8);
  v_a      uuid := gen_random_uuid();
  v_b      uuid := gen_random_uuid();
  v_c      uuid := gen_random_uuid();
  v_d      uuid := gen_random_uuid();
  v_f      uuid := gen_random_uuid();
  v_g      uuid := gen_random_uuid();
  v_h      uuid := gen_random_uuid();
  v_k      uuid := gen_random_uuid();
  v_l      uuid := gen_random_uuid();
  v_m      uuid := gen_random_uuid();
  v_n      uuid := gen_random_uuid();
  v_k2     uuid := gen_random_uuid();
  v_z      uuid := gen_random_uuid();
  v_jj     uuid := gen_random_uuid();
  v_j2     uuid := gen_random_uuid();
  v_rr     uuid := gen_random_uuid();
  v_pa     bigint;
  v_pb     bigint;
  v_sa     bigint;
  v_sb     bigint;
  v_prod   bigint;
  v_salv   bigint;
  v_num    numeric;
  v_ad2    uuid := gen_random_uuid();
  v_comb   bigint;
  v_q      uuid := gen_random_uuid();
  v_emp_w  bigint;
  v_clave3 uuid := gen_random_uuid();
  v_x2     uuid := gen_random_uuid();
  v_in     uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_e2     uuid := gen_random_uuid();
  v_ad     uuid := gen_random_uuid();
  v_k3     uuid := gen_random_uuid();
  v_j3     uuid := gen_random_uuid();
  v_m3     uuid := gen_random_uuid();
  v_p3     uuid := gen_random_uuid();
  v_v3     uuid := gen_random_uuid();
  v_t4     uuid := gen_random_uuid();
  v_x4     uuid := gen_random_uuid();
  v_y4     uuid := gen_random_uuid();
  v_c5     uuid := gen_random_uuid();
  v_c6     uuid := gen_random_uuid();
  v_clave4 uuid := gen_random_uuid();
  v_cli    bigint;
  v_cli2   bigint;
  v_p      bigint[] := '{}';
  v_id     bigint;
  v_id2    bigint;
  v_pago   bigint;
  v_emp_n  bigint;
  v_emp_m  bigint;
  v_emp_g  bigint;
  v_mov    bigint;
  v_i      int;
  v_txt    text;
  v_j      jsonb;
  v_h1     text;
  v_h2     text;
  v_clave  uuid := gen_random_uuid();
  v_clave2 uuid := gen_random_uuid();
  v_aud0   text;
  v_gasto  jsonb;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         't5-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', u.suc),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_a, 'transportista', 1, 'A'), (v_b, 'transportista', 1, 'B'),
                 (v_c, 'transportista', 1, 'C'), (v_d, 'transportista', 1, 'D'),
                 (v_f, 'transportista', 1, 'F'), (v_g, 'transportista', 1, 'G'),
                 (v_h, 'transportista', 1, 'H'), (v_k, 'transportista', 1, 'K'),
                 (v_l, 'transportista', 1, 'L'), (v_m, 'transportista', 1, 'M'),
                 (v_n, 'transportista', 1, 'N'), (v_in, 'transportista', 1, 'IN'),
                 (v_k2, 'transportista', 1, 'K2'), (v_q, 'transportista', 1, 'Q'),
                 (v_z, 'transportista', 1, 'Z'), (v_ad2, 'admin', 1, 'AD2'), (v_jj, 'transportista', 1, 'J'),
                 (v_j2, 'transportista', 1, 'J2'), (v_rr, 'transportista', 1, 'R'),
                 (v_x2, 'transportista', 2, 'X2'), (v_e, 'encargado', 1, 'E'),
                 (v_e2, 'encargado', 1, 'E2'), (v_ad, 'admin', 1, 'AD'),
                 (v_k3, 'transportista', 1, 'K3'), (v_j3, 'transportista', 1, 'J3'),
                 (v_m3, 'transportista', 1, 'M3'), (v_p3, 'transportista', 1, 'P3'),
                 (v_v3, 'transportista', 1, 'V3'), (v_t4, 'transportista', 1, 'T4'),
                 (v_x4, 'transportista', 1, 'X4'), (v_y4, 'transportista', 1, 'Y4'),
                 (v_c5, 'transportista', 1, 'C5'), (v_c6, 'transportista', 1, 'C6')) AS u(id, rol, suc, que);
  -- El sync con auth.users (el ban) pide una columna que la base local no tiene: se apaga para esto.
  ALTER TABLE public.perfiles DISABLE TRIGGER trg_perfiles_sync_acceso_auth;
  UPDATE perfiles SET activo = false WHERE id = v_in;
  ALTER TABLE public.perfiles ENABLE TRIGGER trg_perfiles_sync_acceso_auth;

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag, v_tag, 'Calle T5 1', 1) RETURNING id INTO v_cli;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' b', v_tag || ' b', 'Calle T5 2', 1) RETURNING id INTO v_cli2;
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id)
  VALUES (1, v_tag || ' N', 'transportista', v_ad, v_n) RETURNING id INTO v_emp_n;
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id)
  VALUES (1, v_tag || ' M', 'transportista', v_ad, v_m) RETURNING id INTO v_emp_m;
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id)
  VALUES (1, v_tag || ' Gp', 'otro', v_ad, NULL) RETURNING id INTO v_emp_g;
  -- W: se le deben $ 5.000 (para pagarle desde una rendición).
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id)
  VALUES (1, v_tag || ' W', 'otro', v_ad, NULL) RETURNING id INTO v_emp_w;
  INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, observacion, creado_por)
  VALUES (v_emp_w, v_hoy, 'ajuste', 5000, 'ensayo T5', v_ad);

  -- Boletas asignadas, de hoy (cliente 1 salvo p[5] y p[6]). p[1], p[2]: de A; p[3]: de B; p[4]: de D;
  -- p[5], p[6]: del cliente 2, de A (el FIFO y el masivo de E); p[7]: de H; p[8]: de M; p[9]: de K;
  -- p[10]: de L; p[11]: de A (la oficina de AD); p[12]: de B (la entrega masiva de E); p[13]: de B (el
  -- cobro que AD anula); p[14]: de K2; p[15]: de Z ($ 50.000); p[16]: de A, que cobra AD2 en la oficina;
  -- p[17]: del cliente 2, de A (la imputación de IM); p[18]: de R ($ 1.000).
  FOR v_i IN 1..18 LOOP
    INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                         sucursal_id, transportista_id)
    VALUES (CASE WHEN v_i IN (5, 6, 17) THEN v_cli2 ELSE v_cli END, v_hoy, 'asignado',
            CASE v_i WHEN 1 THEN 10000 WHEN 2 THEN 500 WHEN 3 THEN 30000 WHEN 4 THEN 10000 WHEN 5 THEN 2000
                     WHEN 6 THEN 1000 WHEN 7 THEN 8000 WHEN 8 THEN 1000 WHEN 11 THEN 5000 WHEN 12 THEN 700 WHEN 13 THEN 100 WHEN 15 THEN 50000 WHEN 16 THEN 6000 ELSE 1000 END,
            0, 'pendiente', 'app', v_e, v_e, 1,
            CASE WHEN v_i IN (1, 2, 5, 6, 11, 16, 17) THEN v_a WHEN v_i IN (3, 12, 13) THEN v_b WHEN v_i = 4 THEN v_d
                 WHEN v_i = 7 THEN v_h WHEN v_i = 8 THEN v_m WHEN v_i = 9 THEN v_k WHEN v_i = 14 THEN v_k2 WHEN v_i = 15 THEN v_z WHEN v_i = 18 THEN v_rr ELSE v_l END)
    RETURNING id INTO v_id;
    v_p := v_p || v_id;
  END LOOP;

  -- Los rubros de los gastos del ensayo, por su nombre (el id cambia de una base a otra).
  IF NOT EXISTS (SELECT 1 FROM public.gasto_rubros r WHERE r.nombre = 'Peajes y estacionamiento' AND r.activo) THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · falta el rubro «Peajes y estacionamiento» activo';
  END IF;
  SELECT r.id INTO v_comb FROM public.gasto_rubros r WHERE r.nombre = 'Combustible' AND r.activo;
  IF v_comb IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · falta el rubro «Combustible» activo';
  END IF;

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
  CREATE OR REPLACE FUNCTION pg_temp.cobro(p_ped bigint, p_monto numeric, p_forma text) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy())::text',
                  p_ped, jsonb_build_array(jsonb_build_object('monto', p_monto, 'forma_pago', p_forma)));
  $f$;
  -- Una boleta de $ 10.000 del chofer p_t (entregada ayer si p_entregada), cobrada por él hace
  -- p_dias días (ayer, salvo otro), con una salvedad de $ 2.000 que recorta el cobro a $ 8.000.
  -- Devuelve [pedido, salvedad, pago].
  CREATE OR REPLACE FUNCTION pg_temp.boleta_salvedad(p_ad uuid, p_cli bigint, p_t uuid, p_tag text, p_entregada boolean,
                                                     p_dias int DEFAULT 1)
  RETURNS bigint[] LANGUAGE plpgsql AS $f$
  DECLARE v_prod bigint; v_j jsonb; v_id bigint; v_txt text; v_salv bigint;
  BEGIN
    INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
    VALUES (p_tag, 1000, 100, 600, 1) RETURNING id INTO v_prod;
    PERFORM pg_temp.como(p_ad, 1);
    EXECUTE 'RESET ROLE';
    PERFORM set_config('app.omitir_minimo_pedido', '1', true);
    v_j := public.crear_pedido_completo(p_cli, 10000, p_ad,
             jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 10, 'precio_unitario', 1000)),
             'ensayo T5');
    PERFORM set_config('app.omitir_minimo_pedido', '', true);
    PERFORM pg_temp.como(NULL, NULL);
    IF NOT COALESCE((v_j->>'success')::boolean, false) THEN
      RAISE EXCEPTION 'no se armó la boleta de %: %', p_tag, v_j;
    END IF;
    v_id := (v_j->>'pedido_id')::bigint;
    UPDATE pedidos SET estado = 'asignado', transportista_id = p_t WHERE id = v_id;
    v_txt := pg_temp.r(p_ad, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy() - %s, NULL, NULL, NULL, %L::uuid)::text',
               v_id, jsonb_build_array(jsonb_build_object('monto', 10000, 'forma_pago', 'efectivo')), p_dias, p_t));
    IF v_txt NOT LIKE 'PASA%' THEN RAISE EXCEPTION 'el cobro de %: %', p_tag, v_txt; END IF;
    v_txt := pg_temp.r(p_ad, format('SELECT public.registrar_salvedad(%s, %s, 2, ''cliente_rechaza'', ''ensayo T5'', NULL, true, NULL)::text',
               v_id, (SELECT min(pi.id) FROM pedido_items pi WHERE pi.pedido_id = v_id)));
    v_salv := (NULLIF(substr(v_txt, 6), '')::jsonb->>'salvedad_id')::bigint;
    IF v_salv IS NULL OR (SELECT sum(monto) FROM pagos WHERE pedido_id = v_id) <> 8000 THEN
      RAISE EXCEPTION 'la salvedad de % no recortó el cobro a 8000: %', p_tag, v_txt;
    END IF;
    -- Entregada ayer después de la salvedad (con la caja de la sucursal cerrada ayer por otros, la
    -- salvedad sobre un día cerrado se rechaza: _pedido_en_caja_cerrada).
    IF p_entregada THEN
      UPDATE pedidos SET estado = 'entregado', fecha = public._tablero_hoy() - 1,
                         fecha_entrega = ((public._tablero_hoy() - 1)::text || ' 12:00:00 America/Argentina/Buenos_Aires')::timestamptz
       WHERE id = v_id;
    END IF;
    RETURN ARRAY[v_id, v_salv, (SELECT min(id) FROM pagos WHERE pedido_id = v_id)];
  END
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.caja(p_t uuid, p_d date) RETURNS numeric
  LANGUAGE sql AS $f$
    SELECT COALESCE(sum(x.monto), 0) FROM public._rendicion_pagos(1, p_d, p_d) x WHERE x.t_id = p_t;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.confirmar(p_t uuid, p_estado text, p_cierre jsonb) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT pg_temp.ec_cierre(public._tablero_hoy(), %L::uuid, %L, %L::jsonb, ''T5'')::text',
                  p_t, p_estado, p_cierre);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.resolver(p_t uuid, p_res jsonb) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.resolver_rendicion(public._tablero_hoy(), %L::uuid, ''Resuelta T5'', %L::jsonb)::text',
                  p_t, p_res);
  $f$;
  -- Un gasto de $ p_monto de la rendición de hoy de p_t, cargado desde Gastos.
  CREATE OR REPLACE FUNCTION pg_temp.gasto(p_t uuid, p_monto numeric) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.guardar_gasto(%L::jsonb)::text',
                  jsonb_build_object('fecha', public._tablero_hoy(), 'rubro_id', (SELECT r.id FROM public.gasto_rubros r WHERE r.nombre = 'Peajes y estacionamiento' AND r.activo), 'monto_total', p_monto,
                                     'comprobante', 'ninguno', 'origen_pago', 'rendicion',
                                     'rendicion_transportista_id', p_t, 'rendicion_fecha', public._tablero_hoy()));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.cobros(c jsonb) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_object('efectivo', 0, 'transferencia', 0, 'cheque', 0, 'cuenta_corriente', 0,
                              'tarjeta', 0, 'otros', 0, 'entregas', 0) || c;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.aud() RETURNS text LANGUAGE sql AS $f$
    SELECT string_agg(format('%s=%s', e->>'id', e->>'violaciones'), ', ')
      FROM jsonb_array_elements(public.auditoria_integridad()->'checks') e
     WHERE (e->>'id' LIKE 'FALT-%' OR e->>'id' LIKE 'REND-%' OR e->>'id' LIKE 'PAGO-%')
       AND (e->>'violaciones')::bigint <> 0;
  $f$;
  v_aud0 := pg_temp.aud();

  -- --------------------------------------------------- SC · el armado (ayer) ---
  -- Antes de que nadie cierre: con la caja de ayer abierta entran las entregas, los cobros y las
  -- salvedades de ayer.
  BEGIN
    INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
    VALUES (v_tag || ' prod SC', 1000, 100, 600, 1) RETURNING id INTO v_prod;
    PERFORM pg_temp.como(v_ad, 1);
    EXECUTE 'RESET ROLE';
    PERFORM set_config('app.omitir_minimo_pedido', '1', true);
    v_j := public.crear_pedido_completo(v_cli, 10000, v_ad,
             jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 10, 'precio_unitario', 1000)), 'ensayo T5 SC a');
    v_pa := (v_j->>'pedido_id')::bigint;
    v_j := public.crear_pedido_completo(v_cli, 5000, v_ad,
             jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 5, 'precio_unitario', 1000)), 'ensayo T5 SC b');
    v_pb := (v_j->>'pedido_id')::bigint;
    PERFORM set_config('app.omitir_minimo_pedido', '', true);
    PERFORM pg_temp.como(NULL, NULL);
    UPDATE pedidos SET estado = 'entregado', transportista_id = v_j2, fecha_entrega = now() - interval '1 day'
     WHERE id IN (v_pa, v_pb);
    v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy() - 1, NULL, NULL, NULL, %L::uuid)::text',
               v_pa, jsonb_build_array(jsonb_build_object('monto', 10000, 'forma_pago', 'efectivo')), v_j2));
    v_txt := v_txt || pg_temp.r(v_ad, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy() - 1, NULL, NULL, NULL, %L::uuid)::text',
               v_pb, jsonb_build_array(jsonb_build_object('monto', 5000, 'forma_pago', 'efectivo')), v_j2));
    v_h1 := pg_temp.r(v_ad, format('SELECT public.registrar_salvedad(%s, %s, 2, ''cliente_rechaza'', ''ensayo T5'', NULL, true, NULL)::text',
               v_pa, (SELECT min(pi.id) FROM pedido_items pi WHERE pi.pedido_id = v_pa)));
    v_sa := (NULLIF(substr(v_h1, 6), '')::jsonb->>'salvedad_id')::bigint;
    v_h2 := pg_temp.r(v_ad, format('SELECT public.registrar_salvedad(%s, %s, 1, ''cliente_rechaza'', ''ensayo T5'', NULL, true, NULL)::text',
               v_pb, (SELECT min(pi.id) FROM pedido_items pi WHERE pi.pedido_id = v_pb)));
    v_sb := (NULLIF(substr(v_h2, 6), '')::jsonb->>'salvedad_id')::bigint;
    IF v_sa IS NULL OR v_sb IS NULL
       OR (SELECT sum(monto) FROM pagos WHERE pedido_id = v_pa) <> 8000
       OR (SELECT sum(monto) FROM pagos WHERE pedido_id = v_pb) <> 4000 THEN
      v_fallas := v_fallas || format('SC · el armado (%s / %s / %s)', left(v_txt, 120), left(v_h1, 120), left(v_h2, 120));
    END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT pg_temp.ec_cierre(public._tablero_hoy() - 1, %L::uuid, ''confirmada'', ''{}''::jsonb, ''T5'')::text', v_j2));
    IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('SC · no se confirmó la de J2 de ayer: ' || v_txt); END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('SC · error en el armado: ' || SQLERRM);
  END;

  -- ------------------------------------------------------------------- D6 ---
  v_txt := pg_temp.r(v_a, pg_temp.cobro(v_p[1], 10000, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('D6 · A no cobró: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.confirmar(v_a, 'confirmada', '{}'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('D6 · AD no confirmó la de A: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_b, pg_temp.cobro(v_p[3], 30000, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('D6 · B no pudo cobrar con la de A confirmada: ' || v_txt); END IF;
  IF pg_temp.caja(v_b, v_hoy) <> 30000 OR pg_temp.caja(v_a, v_hoy) <> 10000 THEN
    v_fallas := v_fallas || format('D6 · B %s (30000), A %s (10000)', pg_temp.caja(v_b, v_hoy), pg_temp.caja(v_a, v_hoy));
  END IF;
  v_txt := pg_temp.r(v_a, pg_temp.cobro(v_p[2], 500, 'efectivo'));
  IF v_txt !~ '^42501 .*cerrada' THEN v_fallas := v_fallas || ('D6 · A cobró con su rendición confirmada: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, format('SELECT public.registrar_pago_cliente_fifo(%s, 2000, ''efectivo'', public._tablero_hoy())::text', v_cli2));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('D6 · E no pudo cobrar por el FIFO: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, format('SELECT public.marcar_pagos_masivo(ARRAY[%s]::bigint[], ''efectivo'', public._tablero_hoy())::text', v_p[6]));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('D6 · E no pudo cobrar en masivo: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, format('SELECT public.marcar_entrega_y_pago_masivo(ARRAY[%s]::bigint[], %L::uuid, ''efectivo'', public._tablero_hoy())::text',
                                 v_p[12], v_b));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.caja(v_b, v_hoy) <> 30700 THEN
    v_fallas := v_fallas || format('D6 · E no entregó y cobró en masivo la de B (B %s, 30700): %s', pg_temp.caja(v_b, v_hoy), v_txt);
  END IF;
  IF pg_temp.caja(v_e, v_hoy) <> 3000 THEN
    v_fallas := v_fallas || format('D6 · caja de E %s (3000)', pg_temp.caja(v_e, v_hoy));
  END IF;
  v_txt := pg_temp.r(v_e, format('SELECT public.marcar_pagos_masivo(ARRAY[%s]::bigint[], ''efectivo'', public._tablero_hoy(), NULL, %L::uuid)::text',
                                 v_p[2], v_a));
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('D6 · E cobró en masivo a nombre de A (confirmada): ' || v_txt); END IF;
  -- Corregir la forma y anular miran la misma caja (#1329): un cobro de B sí, uno de A no.
  SELECT id INTO v_pago FROM pagos WHERE pedido_id = v_p[3];
  v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''transferencia'')::text', v_pago));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('D6 · AD no cambió la forma de un cobro de B: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''efectivo'')::text', v_pago));
  SELECT id INTO v_pago FROM pagos WHERE pedido_id = v_p[1];
  v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''transferencia'')::text', v_pago));
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('D6 · AD cambió la forma de un cobro de A (confirmada): ' || v_txt); END IF;
  v_txt := pg_temp.r(v_b, pg_temp.cobro(v_p[13], 100, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('D6 · B no cobró los 100: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('WITH b AS (DELETE FROM public.pagos WHERE pedido_id = %s RETURNING 1) SELECT count(*)::text FROM b', v_p[13]));
  IF v_txt IS DISTINCT FROM 'PASA 1' THEN v_fallas := v_fallas || ('D6 · AD no anuló un cobro de B: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('WITH b AS (DELETE FROM public.pagos WHERE pedido_id = %s RETURNING 1) SELECT count(*)::text FROM b', v_p[1]));
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('D6 · AD anuló un cobro de A (confirmada): ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, format('SELECT concat_ws(''/'', COALESCE(public.ultima_fecha_caja_cerrada(1, %L::uuid)::text, ''-''), COALESCE(public.ultima_fecha_caja_cerrada(1, %L::uuid)::text, ''-''), public.ultima_fecha_caja_cerrada(1), public.rendicion_dia_cerrada(public._tablero_hoy(), 1, %L::uuid)::text, public.rendicion_dia_cerrada(public._tablero_hoy(), 1, %L::uuid)::text)',
                                 v_a, v_b, v_a, v_b));
  IF v_txt IS DISTINCT FROM format('PASA %s/-/%s/true/false', v_hoy, v_hoy) THEN
    v_fallas := v_fallas || ('D6 · las cajas (A/B/sucursal, el día de A y de B): ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- B1 ---
  IF to_regprocedure('public.marcar_rendicion_controlada(date,uuid)') IS NOT NULL THEN
    v_fallas := v_fallas || 'B1 · marcar_rendicion_controlada sigue'::text;
  END IF;

  -- ------------------------------------------------------------------- D8 ---
  v_txt := pg_temp.r(v_d, pg_temp.cobro(v_p[4], 10000, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('D8 · D no cobró: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, pg_temp.confirmar(v_d, 'disconformidad', '{}'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('D8 · disconformidad de D: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, format('SELECT public.control_rendicion_cerrado(%L::uuid, 1, public._tablero_hoy())::text', v_d));
  IF v_txt IS DISTINCT FROM 'PASA true' THEN v_fallas := v_fallas || ('D8 · la disconformidad no cuenta como cerrada: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, pg_temp.gasto(v_d, 300));
  IF v_txt !~ 'ya está cerrada' THEN v_fallas := v_fallas || ('D8 · un gasto entró en la disconformidad: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_movimiento_empleado(%s, %L::jsonb)::text', v_emp_w,
             jsonb_build_object('tipo', 'pago', 'monto', 2000, 'origen_pago', 'rendicion',
                                'rendicion_transportista_id', v_d, 'rendicion_fecha', v_hoy)));
  IF v_txt !~ 'ya está cerrada' THEN v_fallas := v_fallas || ('D8 · un pago al personal salió de la disconformidad: ' || v_txt); END IF;
  -- Una boleta que D entregó hoy. El server (una DEFINER, como la cancelación de un vale blanco, que
  -- mira sólo la caja confirmada) la cancela: el trigger del control no borra la disconformidad.
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id, fecha_entrega)
  VALUES (v_cli, v_hoy, 'entregado', 2000, 0, 'pendiente', 'app', v_e, v_e, 1, v_d, now())
  RETURNING id INTO v_id;
  BEGIN
    UPDATE pedidos SET estado = 'cancelado', total = 0, motivo_cancelacion = 'ensayo T5' WHERE id = v_id;
    v_txt := 'PASA';
  EXCEPTION WHEN OTHERS THEN
    v_txt := SQLSTATE || ' ' || SQLERRM;
  END;
  IF v_txt !~ '^42501 .*disconformidad'
     OR NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_d AND fecha = v_hoy
                     AND sucursal_id = 1 AND estado = 'disconformidad') THEN
    v_fallas := v_fallas || ('D8 · cancelar una entrega del día borró la disconformidad: ' || v_txt);
  END IF;
  -- Y una entrega de ayer de D que el server pasa a hoy: tampoco.
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id, fecha_entrega)
  VALUES (v_cli, v_hoy - 1, 'entregado', 1500, 0, 'pendiente', 'app', v_e, v_e, 1, v_d, now() - interval '1 day')
  RETURNING id INTO v_id;
  BEGIN
    UPDATE pedidos SET fecha_entrega = now() WHERE id = v_id;
    v_txt := 'PASA';
  EXCEPTION WHEN OTHERS THEN
    v_txt := SQLSTATE || ' ' || SQLERRM;
  END;
  IF v_txt !~ '^42501 .*disconformidad'
     OR NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_d AND fecha = v_hoy
                     AND sucursal_id = 1 AND estado = 'disconformidad') THEN
    v_fallas := v_fallas || ('D8 · pasar una entrega al día de la disconformidad la borró: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- B2 ---
  INSERT INTO rendiciones_control (fecha, transportista_id, sucursal_id, controlada_por)
  VALUES (v_hoy, v_c, 1, v_e);
  v_txt := pg_temp.r(v_e, format('SELECT concat_ws(''/'', (SELECT controlada::text FROM public.consultar_control_rendicion(%L::uuid, public._tablero_hoy())), (SELECT controlada::text FROM public.consultar_control_rendicion(%L::uuid, public._tablero_hoy())), (SELECT controlada::text FROM public.consultar_control_rendicion(%L::uuid, public._tablero_hoy())))',
                                 v_d, v_c, v_b));
  IF v_txt IS DISTINCT FROM 'PASA true/false/false' THEN
    v_fallas := v_fallas || ('B2 · controlada (D en disconformidad / C pendiente / B sin fila): ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- P2 ---
  v_txt := pg_temp.r(v_in, format('SELECT public.control_rendicion_cerrado(%L::uuid, 1, public._tablero_hoy())::text', v_in));
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('P2 · un desactivado consultó control_rendicion_cerrado: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_in, 'SELECT public.ultima_fecha_caja_cerrada(1)::text');
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('P2 · un desactivado consultó ultima_fecha_caja_cerrada: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_in, 'SELECT public.rendicion_dia_cerrada(public._tablero_hoy(), 1)::text');
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('P2 · un desactivado consultó rendicion_dia_cerrada: ' || v_txt); END IF;

  -- ------------------------------------------------------------------- B6 ---
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id, fecha_entrega)
  VALUES (v_cli, v_hoy - 120, 'entregado', 7000, 0, 'pendiente', 'app', v_e, v_e, 1, v_f, now())
  RETURNING id INTO v_id;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, total_real, monto_pagado, estado_pago, canal, usuario_id,
                       creado_por, sucursal_id, transportista_id, motivo_cancelacion)
  VALUES (v_cli, v_hoy, 'cancelado', 0, 3000, 0, 'pendiente', 'app', v_e, v_e, 1, v_f, 'no lo quiso')
  RETURNING id INTO v_id2;
  INSERT INTO pedido_cancelacion_foto (pedido_id, sucursal_id, estado_anterior, total)
  VALUES (v_id2, 1, 'asignado', 5000);
  v_txt := pg_temp.r(v_ad, format('SELECT public.jornadas_transportista(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)::text', v_f));
  v_j := NULLIF(substr(v_txt, 6), '')::jsonb;
  IF v_txt NOT LIKE 'PASA%' OR (v_j->'dias'->0->>'entregados')::int IS DISTINCT FROM 1
     OR (v_j->'dias'->0->>'monto_entregado')::numeric IS DISTINCT FROM 7000
     OR (v_j->'dias'->0->>'monto_rechazado')::numeric IS DISTINCT FROM 5000 THEN
    v_fallas := v_fallas || ('B6 · la jornada de F (1 entregado de 7000, rechazado 5000): ' || left(v_txt, 300));
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.jornada_transportista_detalle(public._tablero_hoy(), %L::uuid)::text', v_f));
  v_j := NULLIF(substr(v_txt, 6), '')::jsonb;
  IF v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j) e WHERE (e->>'pedido_id')::bigint = v_id AND (e->>'monto')::numeric = 7000)
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j) e WHERE (e->>'pedido_id')::bigint = v_id2 AND (e->>'monto')::numeric = 5000) THEN
    v_fallas := v_fallas || ('B6 · el detalle de F (el viejo de 7000 y el cancelado de 5000): ' || left(v_txt, 300));
  END IF;

  -- ------------------------------------------------------------------- B3 ---
  v_txt := pg_temp.r(v_ad, format('SELECT concat_ws(''/'', COALESCE(public.jornadas_transportista(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)->>''nombre'', ''-''), COALESCE(public.jornadas_preventista(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)->>''nombre'', ''-''), COALESCE(public.jornadas_transportista(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)->>''nombre'', ''-''))',
                                  v_x2, v_x2, v_f));
  IF v_txt IS DISTINCT FROM format('PASA -/-/%s F', v_tag) THEN
    v_fallas := v_fallas || ('B3 · el nombre (X2 de la otra sucursal / X2 / F): ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- B7 ---
  -- Ola 3 (#1730, decisión del dueño 01/12): con el efectivo a entregar negativo no se cierra, así que G
  -- cobra $ 1.000 en efectivo antes (los pagos al personal salen de esa plata).
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, v_g) RETURNING id INTO v_id;
  v_txt := pg_temp.r(v_g, pg_temp.cobro(v_id, 1000, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('B7 · G no cobró: ' || v_txt); END IF;
  INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, creado_por,
                                    rendicion_transportista_id, rendicion_fecha, rendicion_sucursal_id)
  VALUES (v_emp_g, v_hoy, 'pago', -100, v_ad, v_g, v_hoy, 1) RETURNING id INTO v_mov;
  v_txt := pg_temp.r(v_ad, format('SELECT huella_pagos_personal FROM public.obtener_resumen_rendiciones(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)', v_g));
  v_h1 := substr(v_txt, 6);
  IF v_txt NOT LIKE 'PASA%' OR length(v_h1) <> 32 THEN
    v_fallas := v_fallas || ('B7 · el resumen no da la huella: ' || v_txt);
  END IF;
  INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, creado_por, revierte_id,
                                    rendicion_transportista_id, rendicion_fecha, rendicion_sucursal_id)
  VALUES (v_emp_g, v_hoy, 'pago', 100, v_ad, v_mov, v_g, v_hoy, 1);
  INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, creado_por,
                                    rendicion_transportista_id, rendicion_fecha, rendicion_sucursal_id)
  VALUES (v_emp_g, v_hoy, 'pago', -100, v_ad, v_g, v_hoy, 1);
  v_txt := pg_temp.r(v_ad, pg_temp.confirmar(v_g, 'confirmada',
             jsonb_build_object('pagos_personal_visto', 100, 'huella_pagos_personal', v_h1)));
  IF v_txt !~ 'pagos al personal de esta rendición cambiaron' THEN
    v_fallas := v_fallas || ('B7 · confirmó con los pagos al personal cambiados (misma suma): ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT huella_pagos_personal FROM public.obtener_resumen_rendiciones(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)', v_g));
  v_h2 := substr(v_txt, 6);
  v_txt := pg_temp.r(v_ad, pg_temp.confirmar(v_g, 'confirmada',
             jsonb_build_object('pagos_personal_visto', 100, 'huella_pagos_personal', v_h2)));
  IF v_txt NOT LIKE 'PASA%' OR v_h1 = v_h2 THEN
    v_fallas := v_fallas || ('B7 · con la huella nueva no confirmó: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- M1 ---
  v_txt := pg_temp.r(v_h, pg_temp.cobro(v_p[7], 8000, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('M1 · H no cobró: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, pg_temp.confirmar(v_h, 'disconformidad', '{}'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('M1 · disconformidad de H: ' || v_txt); END IF;
  SELECT id INTO v_pago FROM pagos WHERE pedido_id = v_p[7];
  v_txt := pg_temp.r(v_ad, format('SELECT public.corregir_cobro_rendicion(%s, ''transferencia'', NULL, ''Era transferencia'')::text', v_pago));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('M1 · AD no corrigió: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_h, jsonb_build_object('lineas', '[]'::jsonb, 'vistos', '[]'::jsonb,
             'pagos_personal_visto', 0, 'cobros_visto', pg_temp.cobros('{"efectivo": 8000}'))));
  IF v_txt !~ 'cobros de esta rendición cambiaron' THEN
    v_fallas := v_fallas || ('M1 · resolvió con lo cobrado de antes: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_h, jsonb_build_object('lineas', '[]'::jsonb, 'vistos', '[]'::jsonb,
             'pagos_personal_visto', 0, 'cobros_visto', pg_temp.cobros('{"transferencia": 8000}'))));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('M1 · no resolvió con lo cobrado de ahora: ' || v_txt); END IF;

  -- ------------------------------------------------------------------- GC ---
  v_txt := pg_temp.r(v_m, pg_temp.cobro(v_p[8], 1000, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('GC · M no cobró: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, pg_temp.confirmar(v_m, 'disconformidad', '{}'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('GC · disconformidad de M: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_m, jsonb_build_object('lineas', jsonb_build_array(
             jsonb_build_object('causal', 'empleado', 'monto', 1500, 'empleado_id', v_emp_n)),
             'vistos', '[]'::jsonb, 'pagos_personal_visto', 0)));
  IF v_txt !~ 'supera' THEN v_fallas := v_fallas || ('GC · imputó más que el efectivo a entregar: ' || v_txt); END IF;

  -- ------------------------------------------------------------------- S2 ---
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_m, jsonb_build_object('lineas', jsonb_build_array(
             jsonb_build_object('causal', 'empleado', 'monto', 300, 'empleado_id', v_emp_n, 'observacion', 'se lo lleva N'),
             jsonb_build_object('causal', 'empleado', 'monto', 200, 'empleado_id', v_emp_m, 'observacion', 'es de M'),
             jsonb_build_object('causal', 'robo_perdida', 'monto', 100, 'observacion', 'se perdió')),
             'vistos', '[]'::jsonb, 'pagos_personal_visto', 0)));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('S2 · no resolvió la de M: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_m, 'SELECT public.obtener_faltantes_rendiciones(public._tablero_hoy(), public._tablero_hoy())::text');
  v_j := NULLIF(substr(v_txt, 6), '')::jsonb;
  IF v_txt NOT LIKE 'PASA%' OR jsonb_array_length(v_j) <> 3
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_j) e
                 WHERE e->>'creado_por_nombre' IS NOT NULL OR e->>'rubro_nombre' IS NOT NULL
                    OR (e->>'monto')::numeric IN (300, 100) AND e->>'observacion' IS NOT NULL
                    OR (e->>'monto')::numeric = 200 AND e->>'observacion' IS DISTINCT FROM 'es de M') THEN
    v_fallas := v_fallas || ('S2 · lo que ve M de sus faltantes: ' || left(v_txt, 400));
  END IF;
  -- SEG-2 (decisión del dueño 28/11): la de $ 300 de N la ve «a cargo de otra persona», con su monto
  -- y sin el id ni el nombre de N en ningún lado; la suya, con su monto y su nombre.
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j) e
                  WHERE (e->>'monto')::numeric = 300 AND e->>'a_cargo' = 'otro' AND e->'empleado' = 'null'::jsonb)
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j) e
                     WHERE (e->>'monto')::numeric = 200 AND e->>'a_cargo' = 'propio'
                       AND (e->'empleado'->>'id')::bigint = v_emp_m)
     OR position(v_tag || ' N' IN v_txt) > 0
     OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_j) e, jsonb_each_text(e) kv
                 WHERE kv.key <> 'id' AND kv.value = v_emp_n::text) THEN
    v_fallas := v_fallas || ('S2 · M ve el id o el nombre de N, o no ve que es de otra persona: ' || left(v_txt, 400));
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.obtener_faltantes_rendiciones(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)::text', v_m));
  v_j := NULLIF(substr(v_txt, 6), '')::jsonb;
  IF v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j) e
                     WHERE e->>'observacion' = 'se lo lleva N' AND e->>'creado_por_nombre' = v_tag || ' AD')
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j) e
                     WHERE e->>'causal' = 'robo_perdida' AND e->>'rubro_nombre' IS NOT NULL) THEN
    v_fallas := v_fallas || ('S2 · lo que ve AD de los faltantes de M: ' || left(v_txt, 400));
  END IF;

  -- ------------------------------------------------------------------- DS ---
  SELECT f.movimiento_id INTO v_mov FROM rendicion_faltantes f
   WHERE f.rendicion_transportista_id = v_m AND f.anulada_at IS NULL AND f.empleado_id = v_emp_n;
  v_txt := pg_temp.r(v_ad, format('SELECT public.revertir_movimiento_empleado(%s, ''ensayo'')::text', v_mov));
  IF v_txt !~ 'Deshacer resolución' THEN v_fallas := v_fallas || ('DS · se revirtió suelto un faltante de la resolución: ' || v_txt); END IF;
  SELECT f.gasto_id INTO v_id FROM rendicion_faltantes f
   WHERE f.rendicion_transportista_id = v_m AND f.anulada_at IS NULL AND f.causal = 'robo_perdida';
  -- Desde Gastos lo frena antes la rendición cerrada; por cualquier otro camino (también el del
  -- server), la guarda del gasto de la resolución.
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_gasto(%s, ''ensayo'')::text', v_id));
  IF v_txt !~ 'cerrada|Deshacer resolución' THEN v_fallas := v_fallas || ('DS · se anuló desde Gastos el gasto de la resolución: ' || v_txt); END IF;
  BEGIN
    UPDATE gastos SET anulado_at = now(), anulado_por = v_ad, motivo_anulacion = 'ensayo' WHERE id = v_id;
    v_txt := 'PASA';
  EXCEPTION WHEN OTHERS THEN
    v_txt := SQLSTATE || ' ' || SQLERRM;
  END;
  IF v_txt !~ 'Deshacer resolución' OR (SELECT anulado_at FROM gastos WHERE id = v_id) IS NOT NULL THEN
    v_fallas := v_fallas || ('DS · se anuló suelto el gasto de la resolución: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- G7 ---
  v_txt := pg_temp.r(v_e, pg_temp.gasto(v_e, 400));
  IF v_txt !~ '^42501 .*propia rendición' THEN v_fallas := v_fallas || ('G7 · E se cargó un gasto: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e2, pg_temp.gasto(v_e, 400));
  IF v_txt !~ '^42501 .*encargado' THEN v_fallas := v_fallas || ('G7 · E2 cargó un gasto a la de E: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.gasto(v_e, 400));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('G7 · AD no cargó el gasto de E: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_p[11], 5000, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('G7 · AD no cobró en la oficina: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.gasto(v_ad, 100));
  IF v_txt !~ '^42501 .*propia rendición' THEN v_fallas := v_fallas || ('G7 · AD se cargó un gasto desde Gastos: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, pg_temp.gasto(v_b, 250));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('G7 · E no cargó el gasto de B: ' || v_txt); END IF;
  IF public._rendicion_efectivo_a_entregar(1, v_e, v_hoy) <> 2600 OR public._rendicion_efectivo_a_entregar(1, v_b, v_hoy) <> 30450 THEN
    v_fallas := v_fallas || format('G7 · a entregar E %s (2600), B %s (30450)',
                                   public._rendicion_efectivo_a_entregar(1, v_e, v_hoy), public._rendicion_efectivo_a_entregar(1, v_b, v_hoy));
  END IF;

  -- ------------------------------------------------------------------- G9 ---
  SELECT id INTO v_id FROM gastos WHERE rendicion_transportista_id = v_e AND anulado_at IS NULL;
  UPDATE gastos SET creado_por = v_e WHERE id = v_id;
  v_txt := pg_temp.r(v_e, format('SELECT public.anular_gasto(%s, ''ensayo'')::text', v_id));
  IF v_txt !~ '^42501 .*propia rendición' THEN v_fallas := v_fallas || ('G9 · E anuló un gasto de su rendición: ' || v_txt); END IF;
  UPDATE gastos SET creado_por = v_e2 WHERE id = v_id;
  v_txt := pg_temp.r(v_e2, format('SELECT public.anular_gasto(%s, ''ensayo'')::text', v_id));
  IF v_txt !~ '^42501 .*encargado' THEN v_fallas := v_fallas || ('G9 · E2 anuló un gasto de la rendición de E: ' || v_txt); END IF;
  UPDATE gastos SET creado_por = v_ad WHERE id = v_id;

  -- ------------------------------------------------------------------- CQ ---
  BEGIN
    INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, cobrado_por)
    VALUES (v_cli, NULL, 100, 'efectivo', v_hoy - 1, v_q, 1, v_q);
    -- Uno de anteayer, un día sin control propio de Q (AN: lo traba la caja de Q cerrada hasta ayer).
    INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
    VALUES (v_tag || ' d', v_tag || ' d', 'Calle T5 4', 1) RETURNING id INTO v_id;
    INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, cobrado_por)
    VALUES (v_id, NULL, 70, 'efectivo', v_hoy - 2, v_q, 1, v_q);
    v_txt := pg_temp.r(v_ad, format('SELECT pg_temp.ec_cierre(public._tablero_hoy() - 1, %L::uuid, ''confirmada'', ''{}''::jsonb, ''T5'')::text', v_q));
    IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('CQ · no se confirmó la de Q de ayer: ' || v_txt); END IF;
    INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, cobrado_por)
    VALUES (v_cli, NULL, 300, 'efectivo', v_hoy - 3, v_e2, 1, v_e2) RETURNING id INTO v_pago;
    v_txt := pg_temp.r(v_ad, format('SELECT public.corregir_cobro_rendicion(%s, NULL, %L::uuid, ''era de Q'')::text', v_pago, v_q));
    IF v_txt !~ '^42501 .*cerrada' OR (SELECT cobrado_por FROM pagos WHERE id = v_pago) IS DISTINCT FROM v_e2 THEN
      v_fallas := v_fallas || ('CQ · se le pasó un cobro a quien tiene la caja cerrada hasta después: ' || v_txt);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('CQ · error: ' || SQLERRM);
  END;

  -- ------------------------------------------------------------------- D7 ---
  v_txt := pg_temp.r(v_ad, pg_temp.confirmar(v_ad, 'disconformidad', '{}'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('D7 · AD no marcó la suya en disconformidad: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_ad, jsonb_build_object('lineas', jsonb_build_array(
             jsonb_build_object('causal', 'robo_perdida', 'monto', 1000)),
             'vistos', '[]'::jsonb, 'pagos_personal_visto', 0)));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('D7 · AD no resolvió la suya: ' || v_txt); END IF;
  IF public._rendicion_efectivo_a_entregar(1, v_ad, v_hoy) <> 4000 THEN
    v_fallas := v_fallas || format('D7 · a entregar de AD %s (4000)', public._rendicion_efectivo_a_entregar(1, v_ad, v_hoy));
  END IF;

  -- ------------------------------------------------------------------- CL ---
  v_txt := pg_temp.r(v_k, pg_temp.cobro(v_p[9], 1000, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('CL · K no cobró: ' || v_txt); END IF;
  v_gasto := jsonb_build_object('vistos', '[]'::jsonb, 'clave', v_clave,
               'guardar', jsonb_build_array(jsonb_build_object('fecha', v_hoy, 'rubro_id', (SELECT r.id FROM public.gasto_rubros r WHERE r.nombre = 'Peajes y estacionamiento' AND r.activo), 'monto_total', 300,
                                                               'comprobante', 'ninguno')));
  v_txt := pg_temp.r(v_e, pg_temp.confirmar(v_k, 'confirmada', v_gasto));
  v_h1 := v_txt;
  v_txt := pg_temp.r(v_e, pg_temp.confirmar(v_k, 'confirmada', v_gasto));
  IF v_h1 NOT LIKE 'PASA%' OR v_txt IS DISTINCT FROM v_h1 THEN
    v_fallas := v_fallas || format('CL · el reintento del cierre: %s, después %s', v_h1, v_txt);
  END IF;
  IF (SELECT count(*) FROM gastos WHERE rendicion_transportista_id = v_k AND anulado_at IS NULL) <> 1 THEN
    v_fallas := v_fallas || format('CL · K tiene %s gastos (1)',
                                   (SELECT count(*) FROM gastos WHERE rendicion_transportista_id = v_k AND anulado_at IS NULL));
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.confirmar(v_k, 'disconformidad', v_gasto));
  IF v_txt !~ '^22023 .*distinto' THEN v_fallas := v_fallas || ('CL · otro cierre con la misma clave: ' || v_txt); END IF;
  -- Cerrar, reabrir y volver a cerrar con lo mismo (la respuesta del primero se perdió).
  v_txt := pg_temp.r(v_k2, pg_temp.cobro(v_p[14], 1000, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('CL · K2 no cobró: ' || v_txt); END IF;
  v_gasto := jsonb_build_object('vistos', '[]'::jsonb, 'clave', v_clave3);
  v_h1 := pg_temp.r(v_ad, pg_temp.confirmar(v_k2, 'confirmada', v_gasto));
  v_txt := pg_temp.r(v_ad, format('SELECT public.desmarcar_rendicion_controlada(public._tablero_hoy(), %L::uuid, ''ensayo'')::text', v_k2));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('CL · no se reabrió la de K2: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.confirmar(v_k2, 'confirmada', v_gasto));
  IF v_h1 NOT LIKE 'PASA%' OR v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_k2 AND fecha = v_hoy AND estado = 'confirmada') THEN
    v_fallas := v_fallas || format('CL · volver a cerrar con la misma clave tras reabrir: %s, después %s', v_h1, v_txt);
  END IF;

  -- ------------------------------------------------------------------- RL ---
  v_txt := pg_temp.r(v_l, pg_temp.cobro(v_p[10], 1000, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('RL · L no cobró: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, pg_temp.confirmar(v_l, 'disconformidad', '{}'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('RL · disconformidad de L: ' || v_txt); END IF;
  v_j := jsonb_build_object('lineas', '[]'::jsonb, 'vistos', '[]'::jsonb, 'pagos_personal_visto', 0, 'clave', v_clave2);
  v_h1 := pg_temp.r(v_ad, pg_temp.resolver(v_l, v_j));
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_l, v_j));
  IF v_h1 NOT LIKE 'PASA%' OR v_txt IS DISTINCT FROM v_h1 THEN
    v_fallas := v_fallas || format('RL · el reintento de la resolución: %s, después %s', v_h1, v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.deshacer_resolucion_rendicion(public._tablero_hoy(), %L::uuid, ''ensayo T5'')::text', v_l));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('RL · no se deshizo: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, format('SELECT public.control_rendicion_cerrado(%L::uuid, 1, public._tablero_hoy())::text', v_l));
  IF v_txt IS DISTINCT FROM 'PASA true' THEN v_fallas := v_fallas || ('RL · deshecha, la disconformidad no cuenta como cerrada: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, pg_temp.gasto(v_l, 50));
  IF v_txt !~ 'ya está cerrada' THEN v_fallas := v_fallas || ('RL · deshecha, un gasto entró: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_l, v_j));
  IF v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_l AND fecha = v_hoy AND estado = 'resuelta') THEN
    v_fallas := v_fallas || ('RL · resolverla otra vez con la misma clave tras deshacer: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- EC ---
  v_txt := pg_temp.r(v_z, pg_temp.cobro(v_p[15], 50000, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('EC · Z no cobró: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, pg_temp.confirmar(v_z, 'disconformidad', jsonb_build_object('vistos', '[]'::jsonb,
             'guardar', jsonb_build_array(jsonb_build_object('fecha', v_hoy, 'rubro_id', v_comb, 'monto_total', 3000,
                                                             'comprobante', 'ninguno')))));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('EC · E no marcó la de Z con el combustible: ' || v_txt); END IF;
  SELECT id INTO v_id FROM gastos WHERE rendicion_transportista_id = v_z AND anulado_at IS NULL;
  IF public._rendicion_efectivo_a_entregar(1, v_z, v_hoy) <> 47000 THEN
    v_fallas := v_fallas || format('EC · a entregar de Z antes %s (47000)', public._rendicion_efectivo_a_entregar(1, v_z, v_hoy));
  END IF;
  -- Corregir el cierre: el gasto que vio, a $ 2.000.
  v_gasto := jsonb_build_object(
    'vistos', (SELECT jsonb_agg(jsonb_build_object('id', g.id, 'updated_at', g.updated_at)) FROM gastos g WHERE g.id = v_id),
    'guardar', jsonb_build_array(jsonb_build_object('id', v_id, 'fecha', v_hoy, 'rubro_id', v_comb, 'monto_total', 2000,
                                                    'comprobante', 'ninguno',
                                                    'updated_at_esperado', (SELECT g.updated_at FROM gastos g WHERE g.id = v_id))));
  v_txt := pg_temp.r(v_e, pg_temp.confirmar(v_z, 'disconformidad', v_gasto));
  IF v_txt !~ '^42501 .*la corrige un admin' THEN v_fallas := v_fallas || ('EC · E corrigió el cierre de una disconformidad: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_z, pg_temp.confirmar(v_z, 'disconformidad', v_gasto));
  IF v_txt NOT LIKE 'P0001 No autorizado%' AND v_txt !~ '^42501 ' THEN
    v_fallas := v_fallas || ('EC · el chofer corrigió el cierre: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.confirmar(v_z, 'disconformidad', v_gasto));
  IF v_txt NOT LIKE 'PASA%'
     OR (SELECT monto_total FROM gastos WHERE id = v_id) <> 2000
     OR NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_z AND fecha = v_hoy AND estado = 'disconformidad')
     OR public._rendicion_efectivo_a_entregar(1, v_z, v_hoy) <> 48000 THEN
    v_fallas := v_fallas || format('EC · AD no corrigió el combustible sin reabrir (%s, gasto %s, a entregar %s, 48000)', v_txt,
                                   (SELECT monto_total FROM gastos WHERE id = v_id), public._rendicion_efectivo_a_entregar(1, v_z, v_hoy));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM audit_logs a
                  WHERE a.tabla = 'gastos' AND a.registro_id = v_id::text AND a.accion = 'UPDATE'
                    AND a.usuario_id = v_ad AND (a.new_data->>'monto_total')::numeric = 2000) THEN
    v_fallas := v_fallas || 'EC · audit_logs no guarda que AD cambió el gasto'::text;
  END IF;

  -- ------------------------------------------------------------------- AA ---
  v_txt := pg_temp.r(v_ad2, pg_temp.cobro(v_p[16], 6000, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('AA · AD2 no cobró en la oficina: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad2, pg_temp.confirmar(v_ad2, 'confirmada', jsonb_build_object('vistos', '[]'::jsonb,
             'guardar', jsonb_build_array(jsonb_build_object('fecha', v_hoy, 'rubro_id', v_comb, 'monto_total', 5000,
                                                             'comprobante', 'ninguno')))));
  IF v_txt NOT LIKE 'PASA%' OR public._rendicion_efectivo_a_entregar(1, v_ad2, v_hoy) <> 1000 THEN
    v_fallas := v_fallas || format('AA · el admin no cargó el combustible de su rendición al cerrarla (%s, a entregar %s, 1000)',
                                   v_txt, public._rendicion_efectivo_a_entregar(1, v_ad2, v_hoy));
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.confirmar(v_e, 'confirmada', '{}'));
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('AA · el encargado confirmó la suya: ' || v_txt); END IF;

  -- ------------------------------------------------------------------- SV ---
  BEGIN
    INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
    VALUES (v_tag || ' prod', 1000, 100, 600, 1) RETURNING id INTO v_prod;
    PERFORM pg_temp.como(v_ad, 1);
    EXECUTE 'RESET ROLE';
    PERFORM set_config('app.omitir_minimo_pedido', '1', true);
    v_j := public.crear_pedido_completo(v_cli, 10000, v_ad,
             jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 10, 'precio_unitario', 1000)),
             'ensayo T5');
    PERFORM set_config('app.omitir_minimo_pedido', '', true);
    PERFORM pg_temp.como(NULL, NULL);
    IF NOT COALESCE((v_j->>'success')::boolean, false) THEN
      RAISE EXCEPTION 'no se armó la boleta de J: %', v_j;
    END IF;
    v_id := (v_j->>'pedido_id')::bigint;
    UPDATE pedidos SET estado = 'asignado', transportista_id = v_jj WHERE id = v_id;
    v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy() - 1, NULL, NULL, NULL, %L::uuid)::text',
               v_id, jsonb_build_array(jsonb_build_object('monto', 10000, 'forma_pago', 'efectivo')), v_jj));
    IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('SV · el cobro de J: ' || v_txt); END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_salvedad(%s, %s, 2, ''cliente_rechaza'', ''ensayo T5'', NULL, true, NULL)::text',
               v_id, (SELECT min(pi.id) FROM pedido_items pi WHERE pi.pedido_id = v_id)));
    v_salv := (NULLIF(substr(v_txt, 6), '')::jsonb->>'salvedad_id')::bigint;
    IF v_salv IS NULL OR (SELECT sum(monto) FROM pagos WHERE pedido_id = v_id) <> 8000 THEN
      v_fallas := v_fallas || ('SV · la salvedad no recortó el cobro de J a 8000: ' || v_txt);
    END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT pg_temp.ec_cierre(public._tablero_hoy() - 1, %L::uuid, ''confirmada'', ''{}''::jsonb, ''T5'')::text', v_jj));
    IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('SV · no se confirmó la de J de ayer: ' || v_txt); END IF;
    v_num := pg_temp.caja(v_ad, v_hoy);
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo T5'')::text', v_salv));
    IF v_txt NOT LIKE 'PASA%' OR NULLIF(substr(v_txt, 6), '')::jsonb->>'codigo' IS DISTINCT FROM 'caja_cerrada'
       OR NOT COALESCE((NULLIF(substr(v_txt, 6), '')::jsonb->>'puede_elegir')::boolean, false)
       OR (SELECT sum(monto) FROM pagos WHERE pedido_id = v_id) <> 8000 THEN
      v_fallas := v_fallas || ('SV · sin elegir no pidió elegir: ' || left(v_txt, 200));
    END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo T5'', ''cobrador'')::text', v_salv));
    IF v_txt NOT LIKE 'PASA%' OR NOT COALESCE((NULLIF(substr(v_txt, 6), '')::jsonb->>'success')::boolean, false)
       OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_id AND monto = 2000 AND cobrado_por = v_jj AND fecha = v_hoy)
       OR pg_temp.caja(v_jj, v_hoy) <> 2000 OR pg_temp.caja(v_jj, v_hoy - 1) <> 8000
       OR pg_temp.caja(v_ad, v_hoy) <> v_num THEN
      v_fallas := v_fallas || format('SV · el repuesto no fue a la rendición de hoy de J (%s; J hoy %s, ayer %s; AD %s, antes %s)',
                                     left(v_txt, 200), pg_temp.caja(v_jj, v_hoy), pg_temp.caja(v_jj, v_hoy - 1),
                                     pg_temp.caja(v_ad, v_hoy), v_num);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('SV · error: ' || SQLERRM);
  END;

  -- ------------------------------------------------------------------- IM ---
  BEGIN
    INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, cobrado_por)
    VALUES (v_cli2, NULL, 500, 'efectivo', v_hoy, v_q, 1, v_q) RETURNING id INTO v_pago;
    v_num := pg_temp.caja(v_q, v_hoy);
    v_txt := pg_temp.r(v_ad, format('SELECT public.imputar_credito_a_pedido(%s, %s, 300)::text', v_pago, v_p[17]));
    IF v_txt NOT LIKE 'PASA%'
       OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_p[17] AND monto = 300 AND cobrado_por = v_q)
       OR pg_temp.caja(v_q, v_hoy) <> v_num OR v_num <> 500 THEN
      v_fallas := v_fallas || format('IM · el crédito aplicado cambió de caja (%s; Q %s, antes %s)', left(v_txt, 200),
                                     pg_temp.caja(v_q, v_hoy), v_num);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('IM · error: ' || SQLERRM);
  END;

  -- ------------------------------------------------------------------- AN ---
  v_txt := pg_temp.r(v_ad, format('WITH b AS (DELETE FROM public.pagos WHERE cobrado_por = %L::uuid AND fecha = public._tablero_hoy() - 1 RETURNING 1) SELECT count(*)::text FROM b', v_q));
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('AN · se anuló un cobro de una rendición confirmada: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('WITH b AS (DELETE FROM public.pagos WHERE cobrado_por = %L::uuid AND fecha = public._tablero_hoy() - 2 RETURNING 1) SELECT count(*)::text FROM b', v_q));
  IF v_txt !~ '^42501 .*cerrada hasta' THEN v_fallas := v_fallas || ('AN · se anuló un cobro de un día con la caja de quien cobró cerrada: ' || v_txt); END IF;

  -- ------------------------------------------------------------------- SC ---
  v_txt := pg_temp.r(v_e, format('SELECT public.anular_salvedad(%s, ''ensayo T5'', ''cobrador'')::text', v_sa));
  IF v_txt LIKE 'PASA%' AND COALESCE((NULLIF(substr(v_txt, 6), '')::jsonb->>'success')::boolean, false) THEN
    v_fallas := v_fallas || ('SC · un encargado anuló la salvedad: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo T5'')::text', v_sa));
  v_j := NULLIF(substr(v_txt, 6), '')::jsonb;
  IF v_txt NOT LIKE 'PASA%' OR COALESCE((v_j->>'success')::boolean, true) OR v_j->>'codigo' IS DISTINCT FROM 'caja_cerrada'
     OR NOT COALESCE((v_j->>'puede_elegir')::boolean, false) THEN
    v_fallas := v_fallas || ('SC · sin elegir no pidió elegir: ' || v_txt);
  END IF;
  v_num := pg_temp.caja(v_ad, v_hoy);
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo T5'', ''cobrador'')::text', v_sa));
  IF v_txt NOT LIKE 'PASA%' OR NOT COALESCE((NULLIF(substr(v_txt, 6), '')::jsonb->>'success')::boolean, false)
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_pa AND monto = 2000 AND cobrado_por = v_j2 AND fecha = v_hoy)
     OR (SELECT total - monto_pagado FROM pedidos WHERE id = v_pa) <> 0
     OR pg_temp.caja(v_j2, v_hoy) <> 2000 OR pg_temp.caja(v_j2, v_hoy - 1) <> 12000
     OR pg_temp.caja(v_ad, v_hoy) <> v_num THEN
    v_fallas := v_fallas || format('SC · «cobrador»: %s (J2 hoy %s, ayer %s; debe %s; AD %s, antes %s)', left(v_txt, 200),
                                   pg_temp.caja(v_j2, v_hoy), pg_temp.caja(v_j2, v_hoy - 1),
                                   (SELECT total - monto_pagado FROM pedidos WHERE id = v_pa), pg_temp.caja(v_ad, v_hoy), v_num);
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo T5'', ''cliente'')::text', v_sb));
  IF v_txt NOT LIKE 'PASA%' OR NOT COALESCE((NULLIF(substr(v_txt, 6), '')::jsonb->>'success')::boolean, false)
     OR (SELECT total FROM pedidos WHERE id = v_pb) <> 5000
     OR (SELECT total - monto_pagado FROM pedidos WHERE id = v_pb) <> 1000
     OR (SELECT count(*) FROM pagos WHERE pedido_id = v_pb) <> 1
     OR pg_temp.caja(v_j2, v_hoy) <> 2000 THEN
    v_fallas := v_fallas || format('SC · «cliente»: %s (total %s, debe %s, cobros %s, J2 hoy %s)', left(v_txt, 200),
                                   (SELECT total FROM pedidos WHERE id = v_pb), (SELECT total - monto_pagado FROM pedidos WHERE id = v_pb),
                                   (SELECT count(*) FROM pagos WHERE pedido_id = v_pb), pg_temp.caja(v_j2, v_hoy));
  END IF;

  -- ------------------------------------------------------------------- SD ---
  BEGIN
    v_p := v_p || pg_temp.boleta_salvedad(v_ad, v_cli, v_k3, v_tag || ' SD', true);   -- p[19..21]
    v_txt := pg_temp.r(v_e, format('SELECT pg_temp.ec_cierre(public._tablero_hoy() - 1, %L::uuid, ''disconformidad'', ''{}''::jsonb, ''faltan 2000'')::text', v_k3));
    IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('SD · disconformidad de K3: ' || v_txt); END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo T5'')::text', v_p[20]));
    v_j := NULLIF(substr(v_txt, 6), '')::jsonb;
    IF v_txt NOT LIKE 'PASA%' OR COALESCE((v_j->>'success')::boolean, true) OR v_j->>'codigo' IS DISTINCT FROM 'caja_cerrada'
       OR NOT COALESCE((v_j->>'puede_elegir')::boolean, false)
       OR (SELECT monto FROM pagos WHERE id = v_p[21]) <> 8000 THEN
      v_fallas := v_fallas || format('SD · sin elegir no pidió elegir (%s; cobro de ayer %s)', left(v_txt, 200),
                                     (SELECT monto FROM pagos WHERE id = v_p[21]));
    END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo T5'', ''cobrador'')::text', v_p[20]));
    IF v_txt NOT LIKE 'PASA%' OR NOT COALESCE((NULLIF(substr(v_txt, 6), '')::jsonb->>'success')::boolean, false)
       OR (SELECT monto FROM pagos WHERE id = v_p[21]) <> 8000
       OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_p[19] AND monto = 2000 AND cobrado_por = v_k3 AND fecha = v_hoy) THEN
      v_fallas := v_fallas || format('SD · «cobrador» no repuso un cobro nuevo de hoy de K3 (%s; cobro de ayer %s; cobros %s)', left(v_txt, 200),
                                     (SELECT monto FROM pagos WHERE id = v_p[21]),
                                     (SELECT string_agg(monto || '@' || fecha, ', ' ORDER BY id) FROM pagos WHERE pedido_id = v_p[19]));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('SD · error: ' || SQLERRM);
  END;

  -- ------------------------------------------------------------------- SO ---
  BEGIN
    v_p := v_p || pg_temp.boleta_salvedad(v_ad, v_cli, v_j3, v_tag || ' SO', false);  -- p[22..24]
    v_txt := pg_temp.r(v_ad, format('SELECT public.corregir_cobro_rendicion(%s, NULL, %L::uuid, ''ensayo T5'')::text', v_p[24], v_m3));
    IF v_txt NOT LIKE 'PASA%' OR (SELECT cobrado_por FROM pagos WHERE id = v_p[24]) IS DISTINCT FROM v_m3 THEN
      v_fallas := v_fallas || ('SO · el cobro no pasó a M3: ' || v_txt);
    END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT pg_temp.ec_cierre(public._tablero_hoy() - 1, %L::uuid, ''confirmada'', ''{}''::jsonb, ''T5'')::text', v_m3));
    IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('SO · no se confirmó la de M3 de ayer: ' || v_txt); END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo T5'', ''cobrador'')::text', v_p[23]));
    IF v_txt NOT LIKE 'PASA%' OR NOT COALESCE((NULLIF(substr(v_txt, 6), '')::jsonb->>'success')::boolean, false)
       OR (SELECT monto FROM pagos WHERE id = v_p[24]) <> 8000
       OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_p[22] AND monto = 2000 AND cobrado_por = v_m3 AND fecha = v_hoy)
       OR pg_temp.caja(v_j3, v_hoy) <> 0 THEN
      v_fallas := v_fallas || format('SO · los 2000 no volvieron hoy a M3 (%s; cobros %s; J3 hoy %s)', left(v_txt, 200),
                                     (SELECT string_agg(monto || '@' || fecha || ' ' || cobrado_por, ', ' ORDER BY id) FROM pagos WHERE pedido_id = v_p[22]),
                                     pg_temp.caja(v_j3, v_hoy));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('SO · error: ' || SQLERRM);
  END;

  -- ------------------------------------------------------------------- SH ---
  BEGIN
    v_p := v_p || pg_temp.boleta_salvedad(v_ad, v_cli, v_t4, v_tag || ' SH1', false, 0);   -- p[25..27]
    v_p := v_p || pg_temp.boleta_salvedad(v_ad, v_cli, v_t4, v_tag || ' SH2', false, 0);   -- p[28..30]
    v_txt := pg_temp.r(v_e, format('SELECT pg_temp.ec_cierre(public._tablero_hoy(), %L::uuid, ''disconformidad'', ''{}''::jsonb, ''faltan 4000'')::text', v_t4));
    IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('SH · disconformidad de T4: ' || v_txt); END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo T5'')::text', v_p[26]));
    v_j := NULLIF(substr(v_txt, 6), '')::jsonb;
    IF v_txt NOT LIKE 'PASA%' OR v_j->>'codigo' IS DISTINCT FROM 'caja_cerrada' OR NOT COALESCE((v_j->>'puede_elegir')::boolean, false)
       OR v_j->>'error' ~ 'reabr' THEN
      v_fallas := v_fallas || ('SH · sin elegir no pidió elegir (o mandó a reabrir): ' || left(v_txt, 250));
    END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo T5'', ''cliente'')::text', v_p[26]));
    IF v_txt NOT LIKE 'PASA%' OR NOT COALESCE((NULLIF(substr(v_txt, 6), '')::jsonb->>'success')::boolean, false)
       OR (SELECT count(*) FROM pagos WHERE pedido_id = v_p[25]) <> 1 OR (SELECT monto FROM pagos WHERE id = v_p[27]) <> 8000
       OR (SELECT total - monto_pagado FROM pedidos WHERE id = v_p[25]) <> 2000 THEN
      v_fallas := v_fallas || format('SH · «cliente» (%s; cobros %s; debe %s)', left(v_txt, 200),
                                     (SELECT string_agg(monto || '@' || fecha, ', ' ORDER BY id) FROM pagos WHERE pedido_id = v_p[25]),
                                     (SELECT total - monto_pagado FROM pedidos WHERE id = v_p[25]));
    END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo T5'', ''cobrador'')::text', v_p[29]));
    IF v_txt NOT LIKE 'PASA%' OR NOT COALESCE((NULLIF(substr(v_txt, 6), '')::jsonb->>'success')::boolean, false)
       OR (SELECT monto FROM pagos WHERE id = v_p[30]) <> 8000
       OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_p[28] AND monto = 2000 AND cobrado_por = v_t4 AND fecha = v_hoy + 1)
       OR pg_temp.caja(v_t4, v_hoy + 1) <> 2000 THEN
      v_fallas := v_fallas || format('SH · «cobrador» no repuso en el próximo día abierto de T4 (%s; cobros %s; T4 mañana %s)', left(v_txt, 200),
                                     (SELECT string_agg(monto || '@' || fecha, ', ' ORDER BY id) FROM pagos WHERE pedido_id = v_p[28]),
                                     pg_temp.caja(v_t4, v_hoy + 1));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('SH · error: ' || SQLERRM);
  END;

  -- ------------------------------------------------------------------- MX ---
  BEGIN
    INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
    VALUES (v_tag || ' MX', 1000, 100, 600, 1) RETURNING id INTO v_prod;
    PERFORM pg_temp.como(v_ad, 1);
    EXECUTE 'RESET ROLE';
    PERFORM set_config('app.omitir_minimo_pedido', '1', true);
    v_j := public.crear_pedido_completo(v_cli, 10000, v_ad,
             jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 10, 'precio_unitario', 1000)),
             'ensayo T5');
    PERFORM set_config('app.omitir_minimo_pedido', '', true);
    PERFORM pg_temp.como(NULL, NULL);
    v_id := (v_j->>'pedido_id')::bigint;
    UPDATE pedidos SET estado = 'asignado', transportista_id = v_x4 WHERE id = v_id;
    v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy() - 1, NULL, NULL, NULL, %L::uuid)::text',
               v_id, jsonb_build_array(jsonb_build_object('monto', 9000, 'forma_pago', 'efectivo')), v_x4));
    IF v_txt NOT LIKE 'PASA%' THEN RAISE EXCEPTION 'el cobro de X4: %', v_txt; END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy(), NULL, NULL, NULL, %L::uuid)::text',
               v_id, jsonb_build_array(jsonb_build_object('monto', 1000, 'forma_pago', 'efectivo')), v_y4));
    IF v_txt NOT LIKE 'PASA%' THEN RAISE EXCEPTION 'el cobro de Y4: %', v_txt; END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_salvedad(%s, %s, 2, ''cliente_rechaza'', ''ensayo T5'', NULL, true, NULL)::text',
               v_id, (SELECT min(pi.id) FROM pedido_items pi WHERE pi.pedido_id = v_id)));
    v_salv := (NULLIF(substr(v_txt, 6), '')::jsonb->>'salvedad_id')::bigint;
    IF v_salv IS NULL OR (SELECT string_agg(monto || ' ' || cobrado_por, ', ' ORDER BY id) FROM pagos WHERE pedido_id = v_id)
                         IS DISTINCT FROM '8000.00 ' || v_x4 THEN
      RAISE EXCEPTION 'la salvedad no recortó 1000 de cada uno: % (%)', v_txt,
        (SELECT string_agg(monto || ' ' || cobrado_por, ', ' ORDER BY id) FROM pagos WHERE pedido_id = v_id);
    END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT pg_temp.ec_cierre(public._tablero_hoy() - 1, %L::uuid, ''confirmada'', ''{}''::jsonb, ''T5'')::text', v_x4));
    IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('MX · no se confirmó la de X4 de ayer: ' || v_txt); END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo T5'', ''cliente'')::text', v_salv));
    IF v_txt NOT LIKE 'PASA%' OR NOT COALESCE((NULLIF(substr(v_txt, 6), '')::jsonb->>'success')::boolean, false)
       OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_id AND monto = 1000 AND cobrado_por = v_y4 AND fecha = v_hoy)
       OR (SELECT sum(monto) FROM pagos WHERE pedido_id = v_id AND cobrado_por = v_x4) <> 8000
       OR (SELECT total - monto_pagado FROM pedidos WHERE id = v_id) <> 1000 THEN
      v_fallas := v_fallas || format('MX · «cliente» no separó los recortes (%s; cobros %s; debe %s)', left(v_txt, 200),
                                     (SELECT string_agg(monto || '@' || fecha || ' ' || cobrado_por, ', ' ORDER BY id) FROM pagos WHERE pedido_id = v_id),
                                     (SELECT total - monto_pagado FROM pedidos WHERE id = v_id));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('MX · error: ' || SQLERRM);
  END;

  -- ------------------------------------------------------------------- SE ---
  BEGIN
    v_p := v_p || pg_temp.boleta_salvedad(v_ad, v_cli, v_c5, v_tag || ' SE5', true, 0);   -- p[31..33]
    v_p := v_p || pg_temp.boleta_salvedad(v_ad, v_cli, v_c6, v_tag || ' SE6', true, 0);   -- p[34..36]
    v_txt := pg_temp.r(v_ad, format('SELECT pg_temp.ec_cierre(public._tablero_hoy() - 1, %L::uuid, ''confirmada'', ''{}''::jsonb, ''T5'')::text', v_c5));
    IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('SE · no se confirmó la de C5 de ayer: ' || v_txt); END IF;
    v_txt := pg_temp.r(v_e, format('SELECT pg_temp.ec_cierre(public._tablero_hoy() - 1, %L::uuid, ''disconformidad'', ''{}''::jsonb, ''T5'')::text', v_c6));
    IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('SE · disconformidad de C6 de ayer: ' || v_txt); END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo T5'')::text', v_p[32]));
    v_j := NULLIF(substr(v_txt, 6), '')::jsonb;
    IF v_txt NOT LIKE 'PASA%' OR v_j->>'codigo' IS DISTINCT FROM 'caja_cerrada' OR NOT COALESCE((v_j->>'puede_elegir')::boolean, false) THEN
      v_fallas := v_fallas || ('SE · con la entrega de C5 en un día confirmado no pidió elegir: ' || left(v_txt, 200));
    END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo T5'')::text', v_p[35]));
    v_j := NULLIF(substr(v_txt, 6), '')::jsonb;
    IF v_txt NOT LIKE 'PASA%' OR v_j->>'codigo' IS DISTINCT FROM 'caja_cerrada' OR NOT COALESCE((v_j->>'puede_elegir')::boolean, false) THEN
      v_fallas := v_fallas || ('SE · con la entrega de C6 en disconformidad no pidió elegir: ' || left(v_txt, 200));
    END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo T5'', ''cobrador'')::text', v_p[32]));
    IF v_txt NOT LIKE 'PASA%' OR NOT COALESCE((NULLIF(substr(v_txt, 6), '')::jsonb->>'success')::boolean, false)
       OR (SELECT monto FROM pagos WHERE id = v_p[33]) <> 10000 THEN
      v_fallas := v_fallas || format('SE · «cobrador» no devolvió el cobro de hoy de C5 (%s; cobro %s)', left(v_txt, 200),
                                     (SELECT monto FROM pagos WHERE id = v_p[33]));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('SE · error: ' || SQLERRM);
  END;

  -- ------------------------------------------------------------------- SP ---
  BEGIN
    v_p := v_p || pg_temp.boleta_salvedad(v_ad, v_cli, v_p3, v_tag || ' SP', true);   -- p[37..39]
    IF NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE sucursal_id = 1 AND fecha = v_hoy - 1
                      AND estado IN ('confirmada', 'resuelta') AND transportista_id <> v_p3) THEN
      v_fallas := v_fallas || text 'SP · fixture: nadie cerró ayer';
    END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo T5'')::text', v_p[38]));
    IF v_txt NOT LIKE 'PASA%' OR NOT COALESCE((NULLIF(substr(v_txt, 6), '')::jsonb->>'success')::boolean, false)
       OR (SELECT monto FROM pagos WHERE id = v_p[39]) <> 10000 THEN
      v_fallas := v_fallas || format('SP · la caja de otro chofer frenó la anulación (%s; cobro %s)', left(v_txt, 200),
                                     (SELECT monto FROM pagos WHERE id = v_p[39]));
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('SP · error: ' || SQLERRM);
  END;

  -- ------------------------------------------------------------------- FD ---
  BEGIN
    INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                         sucursal_id, transportista_id)
    VALUES (v_cli, v_hoy, 'asignado', 100000, 0, 'pendiente', 'app', v_e, v_e, 1, v_v3)
    RETURNING id INTO v_id;
    v_txt := pg_temp.r(v_v3, pg_temp.cobro(v_id, 100000, 'transferencia'));
    IF v_txt NOT LIKE 'PASA%' THEN RAISE EXCEPTION 'el cobro de V3: %', v_txt; END IF;
    SELECT id INTO v_pago FROM pagos WHERE pedido_id = v_id;
    v_txt := pg_temp.r(v_e, format('SELECT pg_temp.ec_cierre(public._tablero_hoy(), %L::uuid, ''disconformidad'', ''{}''::jsonb, ''faltan 100000 de efectivo'')::text', v_v3));
    IF v_txt NOT LIKE 'PASA%' OR public._rendicion_efectivo_a_entregar(1, v_v3, v_hoy) <> 0 THEN
      v_fallas := v_fallas || format('FD · la disconformidad de V3 (%s; efectivo %s)', v_txt, public._rendicion_efectivo_a_entregar(1, v_v3, v_hoy));
    END IF;
    v_txt := pg_temp.r(v_e, format('SELECT public.corregir_cobro_rendicion(%s, ''efectivo'', NULL, ''era efectivo'')::text', v_pago));
    IF v_txt !~ '^42501 .*la corrige un admin' THEN v_fallas := v_fallas || ('FD · E corrigió la forma en la rendición: ' || v_txt); END IF;
    v_txt := pg_temp.r(v_e, format('SELECT public.actualizar_forma_pago_pago(%s, ''efectivo'')::text', v_pago));
    IF v_txt !~ '^42501 .*la corrige un admin' THEN v_fallas := v_fallas || ('FD · E corrigió la forma del pago: ' || v_txt); END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.corregir_cobro_rendicion(%s, NULL, %L::uuid, ''lo cobró otro'')::text', v_pago, v_q));
    IF v_txt !~ '^42501 .*sólo se corrige la forma de pago' THEN v_fallas := v_fallas || ('FD · AD cambió quién cobró: ' || v_txt); END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.corregir_cobro_rendicion(%s, ''efectivo'', NULL, ''era efectivo'')::text', v_pago));
    IF v_txt NOT LIKE 'PASA%'
       OR (SELECT forma_pago || ' ' || monto || ' ' || cobrado_por FROM pagos WHERE id = v_pago)
          IS DISTINCT FROM 'efectivo 100000.00 ' || v_v3
       OR public._rendicion_efectivo_a_entregar(1, v_v3, v_hoy) <> 100000
       OR NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_v3 AND fecha = v_hoy AND sucursal_id = 1
                         AND estado = 'disconformidad' AND controlada_por = v_e) THEN
      v_fallas := v_fallas || format('FD · AD no corrigió sólo la forma (%s; pago %s; efectivo %s)', left(v_txt, 200),
                                     (SELECT forma_pago || ' ' || monto || ' ' || cobrado_por FROM pagos WHERE id = v_pago),
                                     public._rendicion_efectivo_a_entregar(1, v_v3, v_hoy));
    END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.resolver_rendicion(public._tablero_hoy(), %L::uuid, ''era efectivo: no falta nada'', %L::jsonb)::text', v_v3,
               jsonb_build_object('lineas', '[]'::jsonb, 'vistos', '[]'::jsonb, 'pagos_personal_visto', 0)));
    IF v_txt NOT LIKE 'PASA%'
       OR NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_v3 AND fecha = v_hoy AND sucursal_id = 1 AND estado = 'resuelta') THEN
      v_fallas := v_fallas || ('FD · no se resolvió sin imputar: ' || v_txt);
    END IF;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('FD · error: ' || SQLERRM);
  END;

  -- ------------------------------------------------------------------- DA ---
  v_txt := pg_temp.r(v_ad, format('WITH b AS (DELETE FROM public.pagos WHERE pedido_id = %s RETURNING 1) SELECT count(*)::text FROM b', v_p[4]));
  IF v_txt !~ '^42501 .*cerrada' THEN v_fallas := v_fallas || ('DA · se anuló un cobro de una disconformidad: ' || v_txt); END IF;

  -- ------------------------------------------------------------------- RS ---
  v_txt := pg_temp.r(v_rr, pg_temp.cobro(v_p[18], 1000, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('RS · R no cobró: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, format('SELECT pg_temp.ec_cierre(public._tablero_hoy(), %L::uuid, ''disconformidad'', %L::jsonb, ''rindió 1000 de menos'')::text',
             v_rr, jsonb_build_object('clave', v_clave4)));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('RS · disconformidad de R: ' || v_txt); END IF;
  v_h1 := v_txt;
  -- CK: el reintento de E con la misma clave devuelve el mismo control (antes, 42501 de la guarda
  -- «la corrige un admin», que iba antes de la clave).
  v_txt := pg_temp.r(v_e, format('SELECT pg_temp.ec_cierre(public._tablero_hoy(), %L::uuid, ''disconformidad'', %L::jsonb, ''rindió 1000 de menos'')::text',
             v_rr, jsonb_build_object('clave', v_clave4)));
  IF v_txt IS DISTINCT FROM v_h1 THEN
    v_fallas := v_fallas || format('CK · el reintento de E no devolvió el control que entró (%s; el primero %s)', v_txt, v_h1);
  END IF;
  -- DM: «Reabrir control» no reabre una disconformidad, ni para E ni para AD.
  v_txt := pg_temp.r(v_e, format('SELECT public.desmarcar_rendicion_controlada(public._tablero_hoy(), %L::uuid, ''ensayo'')::text', v_rr));
  IF v_txt !~ '^42501 .*no se reabre: se cierra resolviéndola' THEN v_fallas := v_fallas || ('DM · E reabrió una disconformidad: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.desmarcar_rendicion_controlada(public._tablero_hoy(), %L::uuid, ''ensayo'')::text', v_rr));
  IF v_txt !~ '^42501 .*no se reabre: se cierra resolviéndola' THEN v_fallas := v_fallas || ('DM · AD reabrió una disconformidad: ' || v_txt); END IF;
  IF NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_rr AND fecha = v_hoy AND sucursal_id = 1
                    AND estado = 'disconformidad' AND disconformidad_at IS NOT NULL) THEN
    v_fallas := v_fallas || text 'DM · la de R dejó de estar en disconformidad o perdió disconformidad_at';
  END IF;
  -- CE: «Editar cierre» de AD sobre la disconformidad no cambia quién la cerró (E).
  v_txt := pg_temp.r(v_ad, pg_temp.confirmar(v_rr, 'disconformidad', '{}'));
  IF v_txt NOT LIKE 'PASA%'
     OR (SELECT controlada_por FROM rendiciones_control WHERE transportista_id = v_rr AND fecha = v_hoy AND sucursal_id = 1)
        IS DISTINCT FROM v_e THEN
    v_fallas := v_fallas || format('CE · «Editar cierre» cambió quién la cerró (%s; controlada_por %s)', v_txt,
                                   (SELECT controlada_por FROM rendiciones_control WHERE transportista_id = v_rr AND fecha = v_hoy AND sucursal_id = 1));
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.confirmar(v_rr, 'confirmada', '{}'));
  IF v_txt !~ '^42501 .*se cierra resolviéndola' THEN v_fallas := v_fallas || ('RS · se confirmó una disconformidad sin resolverla: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.resolver_rendicion(public._tablero_hoy(), %L::uuid, ''   '', %L::jsonb)::text', v_rr,
             jsonb_build_object('lineas', '[]'::jsonb, 'vistos', '[]'::jsonb, 'pagos_personal_visto', 0)));
  IF v_txt LIKE 'PASA%' THEN v_fallas := v_fallas || ('RS · se resolvió sin imputar y sin nota: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.resolver_rendicion(public._tablero_hoy(), %L::uuid, ''el chofer trae la plata el lunes'', %L::jsonb)::text', v_rr,
             jsonb_build_object('lineas', '[]'::jsonb, 'vistos', '[]'::jsonb, 'pagos_personal_visto', 0)));
  IF v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_rr AND fecha = v_hoy AND estado = 'resuelta'
                     AND resuelta_por = v_ad AND observaciones LIKE '%el chofer trae la plata el lunes%') THEN
    v_fallas := v_fallas || ('RS · con la nota no quedó resuelta, con quién la cerró: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT resuelta_por_nombre FROM public.obtener_resumen_rendiciones(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)', v_rr));
  IF v_txt IS DISTINCT FROM 'PASA ' || v_tag || ' AD' THEN v_fallas := v_fallas || ('RS · el resumen no dice quién la cerró: ' || v_txt); END IF;

  v_txt := pg_temp.aud();
  IF v_txt IS DISTINCT FROM v_aud0 THEN
    v_fallas := v_fallas || format('AUD · al final: %s (antes %s)', v_txt, v_aud0);
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · D6 B1 D8 B2 P2 B6 B3 B7 M1 GC S2 DS G7 G9 CQ D7 CL RL EC AA SV IM AN SC SD SO SH MX SE SP FD DA RS CK DM CE AUD (hoy %s)', v_hoy);
 END;
END
$ensayo$;
