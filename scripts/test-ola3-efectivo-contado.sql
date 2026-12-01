-- Ensayo de la migración 565_ola3_efectivo_contado (parte «efectivo» de #1730, ola 3 de #1690):
-- el efectivo se cuenta al cerrar, la diferencia sale sola y se reparte exactamente al resolver.
--
-- Un único DO que arma sus propios datos (gente y boletas nuevas en la sucursal 1) y termina SIEMPRE
-- en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre la base de CI sin datos.
-- Sin la migración falla (SN: el cierre sin número entra); con ella, ENSAYO OK. Usa el día
-- argentino (`_tablero_hoy()`), nunca CURRENT_DATE.
--
-- Gente: A, B, C, D, F, G, H, K, L, M, P choferes de la 1; N chofer con ficha de empleado; E encargado; AD admin.
--
--   SN · Cierre sin número (decisión del dueño 01/12, punto 3): A cobró $ 10.000 en efectivo (dos de
--        $ 5.000). E cierra sin efectivo_contado (un PWA de antes): «Actualizá la app para cerrar la
--        rendición»; con null, igual. Con un texto, negativo o con medio centavo, se rechaza.
--   C0 · Diferencia 0: E cierra la de A con $ 10.000 contados. Pidiendo «disconformidad» se rechaza
--        (con ese número queda confirmada); con «confirmada», entra y guarda el contado.
--   CF · Cerrada no se corrige por abajo (punto 2): «Editar cierre» de la confirmada (42501), un gasto
--        de $ 300 cargado desde Gastos y pasar un cobro de $ 5.000 a transferencia se rechazan. E la
--        reabre, AD pasa el cobro a transferencia (a entregar $ 5.000) y E la vuelve a cerrar con
--        $ 10.000 contados: confirmada se rechaza, queda en disconformidad con un sobrante de $ 5.000
--        y AD lo asienta como sobrante de caja.
--   FI · Faltante (punto 5): B cobró $ 100.000; E cierra con $ 95.000 contados → disconformidad. AD
--        imputa $ 8.000 a N: se rechaza (hay que repartir exactamente $ 5.000). $ 3.000 a N y
--        $ 2.000 sin imputar sin nota: se rechaza (la nota es obligatoria). Un sobrante: se rechaza
--        (faltan). Con la nota: resuelta; N debe $ 3.000, hay un gasto de «Faltantes de caja» de
--        $ 2.000 y el efectivo a entregar queda en $ 95.000 (lo contado).
--   TP · El tope exacto: C cobró $ 1.000 y se contaron $ 900. $ 100,01 y $ 99,99 se rechazan;
--        $ 100,00 entra.
--   SO · Sobrante (punto 1): D cobró $ 100.000 y se contaron $ 100.500. Imputarle $ 500 a N se
--        rechaza (sobran); el sobrante sin nota también; con la nota, una línea «sobrante» de $ 500
--        sin gasto ni movimiento. La suma del mes del sobrante (A y D) da $ 5.500.
--   DH · Deshacer (punto 4 del pedido): la de D vuelve a disconformidad con la línea anulada y el
--        contado guardado; la de B también, con la deuda compensada y el gasto anulado. La de D se
--        vuelve a resolver igual.
--   EC · «Editar cierre» de una disconformidad: F cobró $ 50.000 y se contaron $ 48.000. AD carga el
--        gasto de $ 2.000 que faltaba: sigue en disconformidad (la diferencia ya es 0). Pasarla a
--        confirmada se rechaza; repartir $ 100 se rechaza (no hay diferencia); sin líneas y con la
--        nota, resuelta.
--   OL · Disconformidades de antes, sin número (punto 4): G ($ 1.000) se resuelve como siempre con
--        $ 300 a N (menos que la diferencia). H ($ 1.000): $ 1.500 supera lo que había, un sobrante
--        se rechaza (no hay número) y sin líneas, con la nota, entra.
--   NG · A entregar negativo (decisión del dueño 01/12): K cobró $ 1.000 y E le carga $ 1.500 de
--        combustible al cerrar: se rechaza diciendo que sobran $ 500 de gastos («Un empleado»).
--   NP · Si el negativo viene de un pago al personal, el motivo dice que se revierta; N tiene ficha.
--   RO · Reabrir (decisión del dueño 01/12): sin motivo no se reabre; E reabre la que cerró él de hace 7
--        días, no la de hace 8 (con la fecha límite); AD reabre una de hace 30. Lo contado queda en
--        rendicion_reaperturas, y al volver a cerrar R con otro número queda como lo contado original, con
--        el motivo de la reapertura, y lo ve el chofer.
--   RO · Reabrir (decisión del dueño 01/12): sin motivo no se reabre; E reabre la que cerró él de hace 7
--        días, no la de hace 8 (con la fecha límite); AD reabre una de hace 30. Lo contado queda en
--        rendicion_reaperturas, y al volver a cerrar R con otro número queda como lo contado original, con
--        el motivo de la reapertura, y lo ve el chofer.
--   RA · Quién reabre una confirmada (decisión del dueño 01/12): la de R la cerró AD; E no la reabre
--        («La cerró un admin»), AD sí. La de A la cerró E y E la reabre (CF).
--   CO · Corregir un cobro con el número: L cobró dos de $ 5.000 y se contaron $ 9.000 (faltan $ 1.000).
--        AD pasa uno a transferencia: a entregar $ 5.000, así que ahora sobran $ 4.000. Repartir el
--        faltante de antes se rechaza; el sobrante de $ 4.000 entra.
--   RC · El reintento de la resolución con su misma clave devuelve el mismo control, sin otra línea.
--   EV · «Editar cierre» de una disconformidad de antes (sin número): M cobró $ 1.000; AD le carga $ 800
--        contados, sigue en disconformidad y se resuelve con las reglas nuevas ($ 200 exactos).
--   NS · Un sobrante mayor que el a entregar: P cobró $ 1.000 y se cuentan $ 2.500: sobran $ 1.500 y se
--        asientan (el tope viejo, «no más que lo que había para entregar», no rige con el número).
--   DM · El resumen del mes (decisión del dueño 01/12; el sobrante es informativo): durante el ensayo
--        «Faltantes sin imputar» sube $ 300 (C $ 100 y M $ 200; el de B se deshizo) y «Sobrante de caja»
--        $ 11.000 (A $ 5.000, D $ 500, L $ 4.000 y P $ 1.500). Lo ve E; el chofer A y el preventista PV,
--        no (42501); un admin desactivado, tampoco; el admin de la sucursal 2 no ve lo de la 1.
--   CC · Corregir lo contado (decisión del dueño 01/12): Q cobró $ 1.000 y E contó $ 900. E no lo corrige
--        (42501); AD sin motivo, tampoco; AD con motivo pasa a $ 1.000, guarda los $ 900 originales, el
--        motivo y quién, sigue en disconformidad y se resuelve sin líneas. De una rendición de hace 8 días
--        no se corrige (con la fecha); de hace 7, sí.
--   RS · obtener_resumen_rendiciones da el contado (B: $ 95.000; G: nada).
--   AUD· FALT-*, REND-* y PAGO-* de auditoria_integridad() como estaban antes del ensayo.
--
-- Mutantes (cada freno muerde): cada uno saca una pieza dentro de un bloque que se deshace, y el
-- caso que la cubre deja de dar lo que da con ella.
--   M1 · sin el «Actualizá la app», el cierre sin número no dice eso (SN).
--   M2 · con el tope «no más que la diferencia» en vez de «exactamente», $ 99,99 entra (TP).
--   M3 · con «confirmada» siempre, el cierre con $ 95.000 contados no queda en disconformidad (FI).
--   M4 · sin el freno de la confirmada, «Editar cierre» la corrige por abajo (CF).
--   M5 · deshacer con el ELSE de antes no deshace el sobrante (DH).
--   M6 · FALT-A sin la excepción del sobrante se pone rojo con una línea viva (SO).
--   M7 · sin la nota obligatoria, lo no imputado entra sin nota (FI).
--   M8 · con el tope viejo también con el número, el sobrante de P no entra (NS).
--   M12 · sin el rechazo del a entregar negativo, el cierre de K entra (NG).
--   M13 · sin el freno del encargado, E reabre la que cerró AD (RA).
--   M14 · sin el motivo obligatorio para reabrir, el rechazo ya no dice que falta el motivo (RO).
--   M15 · con 8 días de margen para el encargado, E reabre la de hace 8 (RO).
--   M14 · sin el motivo obligatorio para reabrir, el rechazo ya no dice que falta el motivo (RO).
--   M15 · con 8 días de margen para el encargado, E reabre la de hace 8 (RO).
--   M10 · sin el motivo obligatorio, AD corrige lo contado sin motivo (CC).
--   M11 · con 8 días de margen en vez de 7, la de hace 8 días se corrige (CC).
--   M9 · sin el rechazo de una línea que no es sobrante cuando sobra, imputarle el sobrante a N entra (SO).

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'EC ' || left(gen_random_uuid()::text, 8);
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
  v_pp     uuid := gen_random_uuid();
  v_clave  uuid := gen_random_uuid();
  v_sql    text;
  v_dm0    jsonb;
  v_q      uuid := gen_random_uuid();
  v_q7     uuid := gen_random_uuid();
  v_q8     uuid := gen_random_uuid();
  v_ra     uuid := gen_random_uuid();
  v_ad2    uuid := gen_random_uuid();
  v_des    uuid := gen_random_uuid();
  v_pv     uuid := gen_random_uuid();
  v_dm2    text;
  v_n      uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_ad     uuid := gen_random_uuid();
  v_emp_n  bigint;
  v_cli    bigint;
  v_comb   bigint;
  v_p      bigint[] := '{}';
  v_id     bigint;
  v_i      int;
  v_txt    text;
  v_j      jsonb;
  v_aud0   text;
  v_num    numeric;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'ec-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_a, 'transportista', 'A'), (v_b, 'transportista', 'B'), (v_c, 'transportista', 'C'),
                 (v_d, 'transportista', 'D'), (v_f, 'transportista', 'F'), (v_g, 'transportista', 'G'),
                 (v_h, 'transportista', 'H'), (v_k, 'transportista', 'K'), (v_l, 'transportista', 'L'),
                 (v_m, 'transportista', 'M'), (v_pp, 'transportista', 'P'),
                 (v_q, 'transportista', 'Q'), (v_q7, 'transportista', 'Q7'), (v_q8, 'transportista', 'Q8'),
                 (v_ra, 'transportista', 'R'), (v_des, 'admin', 'DES'), (v_pv, 'preventista', 'PV'), (v_n, 'transportista', 'N'), (v_e, 'encargado', 'E'),
                 (v_ad, 'admin', 'AD')) AS u(id, rol, que);

  -- AD2: admin sólo de la sucursal 2.
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES (v_ad2, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ec-' || v_ad2 || '@ensayo.invalid',
          jsonb_build_object('rol', 'admin', 'sucursal_id', 2), jsonb_build_object('nombre', v_tag || ' AD2'), now(), now());
  -- DES: admin de la 1, desactivado (el sync con auth.users pide una columna que la base local no tiene).
  ALTER TABLE public.perfiles DISABLE TRIGGER trg_perfiles_sync_acceso_auth;
  UPDATE perfiles SET activo = false WHERE id = v_des;
  ALTER TABLE public.perfiles ENABLE TRIGGER trg_perfiles_sync_acceso_auth;

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag, v_tag, 'Calle EC 1', 1) RETURNING id INTO v_cli;
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id)
  VALUES (1, v_tag || ' N', 'transportista', v_ad, v_n) RETURNING id INTO v_emp_n;

  -- Boletas asignadas, de hoy: p[1], p[2] de A ($ 5.000 c/u); p[3] de B ($ 100.000); p[4] de C
  -- ($ 1.000); p[5] de D ($ 100.000); p[6] de F ($ 50.000); p[7] de G, p[8] de H y p[9] de K ($ 1.000);
  -- p[10], p[11] de L ($ 5.000 c/u); p[12] de M, p[13] de P, p[14] de Q y p[15] de R ($ 1.000).
  FOR v_i IN 1..15 LOOP
    INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                         sucursal_id, transportista_id)
    VALUES (v_cli, v_hoy, 'asignado',
            CASE v_i WHEN 1 THEN 5000 WHEN 2 THEN 5000 WHEN 3 THEN 100000 WHEN 5 THEN 100000 WHEN 6 THEN 50000
                     WHEN 10 THEN 5000 WHEN 11 THEN 5000 ELSE 1000 END,
            0, 'pendiente', 'app', v_e, v_e, 1,
            CASE v_i WHEN 1 THEN v_a WHEN 2 THEN v_a WHEN 3 THEN v_b WHEN 4 THEN v_c WHEN 5 THEN v_d
                     WHEN 6 THEN v_f WHEN 7 THEN v_g WHEN 8 THEN v_h WHEN 9 THEN v_k
                     WHEN 10 THEN v_l WHEN 11 THEN v_l WHEN 12 THEN v_m WHEN 13 THEN v_pp WHEN 14 THEN v_q ELSE v_ra END)
    RETURNING id INTO v_id;
    v_p := v_p || v_id;
  END LOOP;

  SELECT r.id INTO v_comb FROM public.gasto_rubros r WHERE r.nombre = 'Combustible' AND r.activo;
  IF v_comb IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.gasto_rubros r WHERE r.nombre = 'Peajes y estacionamiento' AND r.activo)
     OR NOT EXISTS (SELECT 1 FROM public.gasto_rubros r WHERE r.clave = 'faltantes_caja' AND r.activo) THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · faltan los rubros Combustible, Peajes o Faltantes de caja';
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
  CREATE OR REPLACE FUNCTION pg_temp.r_en(p_uid uuid, p_suc bigint, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM pg_temp.como(p_uid, p_suc);
    BEGIN
      EXECUTE p_sql INTO v;
      v := 'PASA ' || COALESCE(v, '');
    EXCEPTION WHEN OTHERS THEN
      v := SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL, NULL);
    RETURN v;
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
  CREATE OR REPLACE FUNCTION pg_temp.cobro(p_ped bigint, p_monto numeric) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy())::text',
                  p_ped, jsonb_build_array(jsonb_build_object('monto', p_monto, 'forma_pago', 'efectivo')));
  $f$;
  -- El cierre de hoy de p_t: p_cierre es el JSON de p_gastos_rendicion tal cual.
  CREATE OR REPLACE FUNCTION pg_temp.cerrar(p_t uuid, p_estado text, p_cierre jsonb) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.confirmar_rendicion(public._tablero_hoy(), %L::uuid, %L, %L::jsonb, ''ensayo EC'')::text',
                  p_t, p_estado, p_cierre);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.contado(p_monto numeric) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_object('vistos', '[]'::jsonb, 'efectivo_contado', p_monto);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.resolver(p_t uuid, p_lineas jsonb) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.resolver_rendicion(public._tablero_hoy(), %L::uuid, ''Resuelta EC'', %L::jsonb)::text',
                  p_t, jsonb_build_object('lineas', p_lineas,
                                          'vistos', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', g.id, 'updated_at', g.updated_at))
                                                                FROM gastos g
                                                               WHERE g.origen_pago = 'rendicion' AND g.anulado_at IS NULL
                                                                 AND g.sucursal_id = 1 AND g.rendicion_transportista_id = p_t
                                                                 AND g.rendicion_fecha = public._tablero_hoy()), '[]'::jsonb),
                                          'pagos_personal_visto', 0));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.resolver_clave(p_t uuid, p_lineas jsonb, p_clave uuid) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.resolver_rendicion(public._tablero_hoy(), %L::uuid, ''Resuelta EC'', %L::jsonb)::text',
                  p_t, jsonb_build_object('lineas', p_lineas, 'vistos', '[]'::jsonb, 'pagos_personal_visto', 0,
                                          'clave', p_clave));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.foto(p_t uuid) RETURNS bigint LANGUAGE sql AS $f$
    SELECT count(*) FROM rendicion_pagos_confirmados f JOIN rendiciones_control rc ON rc.id = f.rendicion_id
     WHERE rc.transportista_id = p_t AND rc.fecha = public._tablero_hoy() AND rc.sucursal_id = 1;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.estado(p_t uuid) RETURNS text LANGUAGE sql AS $f$
    SELECT estado || '/' || COALESCE(efectivo_contado::text, 'sin número')
      FROM rendiciones_control WHERE transportista_id = p_t AND fecha = public._tablero_hoy() AND sucursal_id = 1;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.a_entregar(p_t uuid) RETURNS numeric LANGUAGE sql AS $f$
    SELECT public._rendicion_efectivo_a_entregar(1, p_t, public._tablero_hoy());
  $f$;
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
  CREATE OR REPLACE FUNCTION pg_temp.aud() RETURNS text LANGUAGE sql AS $f$
    SELECT string_agg(format('%s=%s', e->>'id', e->>'violaciones'), ', ')
      FROM jsonb_array_elements(public.auditoria_integridad()->'checks') e
     WHERE (e->>'id' LIKE 'FALT-%' OR e->>'id' LIKE 'REND-%' OR e->>'id' LIKE 'PAGO-%')
       AND (e->>'violaciones')::bigint <> 0;
  $f$;
  v_aud0 := pg_temp.aud();
  v_txt := pg_temp.r(v_ad, 'SELECT public.diferencias_caja_mes()::text');
  IF v_txt NOT LIKE 'PASA%' THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · DM · el resumen del mes al empezar: ' || v_txt;
  END IF;
  v_dm0 := substr(v_txt, 6)::jsonb;
  v_dm2 := pg_temp.r_en(v_ad2, 2, 'SELECT public.diferencias_caja_mes()::text');
  IF v_dm2 NOT LIKE 'PASA%' THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · DM · el resumen de la sucursal 2 al empezar: ' || v_dm2;
  END IF;

  -- Los cobros, cada chofer el suyo.
  FOR v_i IN 1..15 LOOP
    v_txt := pg_temp.r(CASE v_i WHEN 1 THEN v_a WHEN 2 THEN v_a WHEN 3 THEN v_b WHEN 4 THEN v_c WHEN 5 THEN v_d
                                WHEN 6 THEN v_f WHEN 7 THEN v_g WHEN 8 THEN v_h WHEN 9 THEN v_k
                                WHEN 10 THEN v_l WHEN 11 THEN v_l WHEN 12 THEN v_m WHEN 13 THEN v_pp WHEN 14 THEN v_q ELSE v_ra END,
                       pg_temp.cobro(v_p[v_i], (SELECT total FROM pedidos WHERE id = v_p[v_i])));
    IF v_txt NOT LIKE 'PASA%' THEN
      RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = format('ENSAYO FALLÓ · el cobro %s no entró: %s', v_i, v_txt);
    END IF;
  END LOOP;

  -- ------------------------------------------------------------------- SN ---
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_a, 'confirmada', '{"vistos": []}'));
  IF v_txt !~ '^22023 Actualizá la app para cerrar la rendición' THEN
    v_fallas := v_fallas || ('SN · el cierre sin número no pide actualizar: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_a, 'confirmada', '{"vistos": [], "efectivo_contado": null}'));
  IF v_txt !~ '^22023 Actualizá la app para cerrar la rendición' THEN
    v_fallas := v_fallas || ('SN · el cierre con el número en null no pide actualizar: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_a, 'confirmada', '{"vistos": [], "efectivo_contado": "10000"}'));
  IF v_txt !~ '^22023 El efectivo contado viene con un formato' THEN
    v_fallas := v_fallas || ('SN · el número como texto: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_a, 'confirmada', pg_temp.contado(-1)));
  IF v_txt !~ '^22023 El efectivo contado no puede ser negativo' THEN
    v_fallas := v_fallas || ('SN · el número negativo: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_a, 'confirmada', pg_temp.contado(10000.005)));
  IF v_txt !~ '^22023 El efectivo contado va al centavo' THEN
    v_fallas := v_fallas || ('SN · el medio centavo: ' || v_txt);
  END IF;
  IF EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_a) THEN
    v_fallas := v_fallas || text 'SN · un cierre rechazado dejó la fila de control';
  END IF;
  -- M1 · sin el «Actualizá la app», el cierre sin número dice otra cosa (o entra).
  BEGIN
    PERFORM pg_temp.mutar('public.confirmar_rendicion(date,uuid,text,jsonb,text)',
                          'IF jsonb_typeof(COALESCE(p_gastos_rendicion->''efectivo_contado'', ''null'')) = ''null'' THEN',
                          'IF false THEN');
    v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_a, 'confirmada', '{"vistos": []}'));
    IF v_txt ~ '^22023 Actualizá la app para cerrar la rendición' THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('M1 · SN no muerde: ' || v_txt); END IF;

  -- ------------------------------------------------------------------- C0 ---
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_a, 'disconformidad', pg_temp.contado(10000)));
  IF v_txt !~ '^22023 Con \$ 10\.000,00 contados y \$ 10\.000,00 a entregar la rendición queda confirmada' THEN
    v_fallas := v_fallas || ('C0 · una disconformidad sin diferencia entró: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_a, 'confirmada', pg_temp.contado(10000)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_a) IS DISTINCT FROM 'confirmada/10000.00' THEN
    v_fallas := v_fallas || format('C0 · la de A no quedó confirmada con lo contado (%s; %s)', v_txt, pg_temp.estado(v_a));
  END IF;

  -- ------------------------------------------------------------------- CF ---
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_a, 'confirmada', pg_temp.contado(10000)));
  IF v_txt !~ '^42501 Esta rendición ya está confirmada: para corregirla, reabrila' THEN
    v_fallas := v_fallas || ('CF · «Editar cierre» corrigió una confirmada: ' || v_txt);
  END IF;
  -- M4 · sin el freno de la confirmada, «Editar cierre» la corrige.
  BEGIN
    PERFORM pg_temp.mutar('public.confirmar_rendicion(date,uuid,text,jsonb,text)',
                          'AND rc.sucursal_id = v_sucursal_id AND rc.estado = ''confirmada'') THEN',
                          'AND false) THEN');
    v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_a, 'confirmada', pg_temp.contado(10000)));
    IF v_txt ~ '^42501 Esta rendición ya está confirmada' THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('M4 · CF no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.guardar_gasto(%L::jsonb)::text',
             jsonb_build_object('fecha', v_hoy, 'rubro_id', (SELECT r.id FROM public.gasto_rubros r WHERE r.nombre = 'Peajes y estacionamiento' AND r.activo),
                                'monto_total', 300, 'comprobante', 'ninguno', 'origen_pago', 'rendicion',
                                'rendicion_transportista_id', v_a, 'rendicion_fecha', v_hoy)));
  IF v_txt LIKE 'PASA%' THEN v_fallas := v_fallas || ('CF · un gasto entró en una rendición confirmada: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''transferencia'')::text',
             (SELECT min(id) FROM pagos WHERE pedido_id = v_p[2])));
  IF v_txt LIKE 'PASA%' THEN v_fallas := v_fallas || ('CF · se cambió la forma de un cobro de una confirmada: ' || v_txt); END IF;
  IF pg_temp.a_entregar(v_a) <> 10000 THEN
    v_fallas := v_fallas || format('CF · el efectivo a entregar de la confirmada se movió: %s', pg_temp.a_entregar(v_a));
  END IF;
  -- Se reabre, se corrige y se vuelve a cerrar con lo contado.
  v_txt := pg_temp.r(v_e, format('SELECT public.desmarcar_rendicion_controlada(public._tablero_hoy(), %L::uuid, ''ensayo'')::text', v_a));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('CF · E no reabrió la de A: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''transferencia'')::text',
             (SELECT min(id) FROM pagos WHERE pedido_id = v_p[2])));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.a_entregar(v_a) <> 5000 THEN
    v_fallas := v_fallas || format('CF · reabierta, AD no pasó el cobro a transferencia (%s; a entregar %s)', v_txt, pg_temp.a_entregar(v_a));
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_a, 'confirmada', pg_temp.contado(10000)));
  IF v_txt !~ '^22023 Con \$ 10\.000,00 contados y \$ 5\.000,00 a entregar la rendición queda en disconformidad' THEN
    v_fallas := v_fallas || ('CF · con un sobrante se confirmó: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_a, 'disconformidad', pg_temp.contado(10000)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_a) IS DISTINCT FROM 'disconformidad/10000.00' THEN
    v_fallas := v_fallas || format('CF · la de A no quedó en disconformidad (%s; %s)', v_txt, pg_temp.estado(v_a));
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_a, jsonb_build_array(
             jsonb_build_object('causal', 'sobrante', 'monto', 5000, 'observacion', 'era transferencia'))));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_a) IS DISTINCT FROM 'resuelta/10000.00' THEN
    v_fallas := v_fallas || format('CF · el sobrante de A no se asentó (%s; %s)', v_txt, pg_temp.estado(v_a));
  END IF;

  -- ------------------------------------------------------------------- FI ---
  -- M3 · con «confirmada» siempre, lo contado de menos no deja la rendición en disconformidad.
  BEGIN
    PERFORM pg_temp.mutar('public.confirmar_rendicion(date,uuid,text,jsonb,text)',
                          '    WHEN v_dif = 0 THEN ''confirmada''', '    WHEN true THEN ''confirmada''');
    v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_b, 'disconformidad', pg_temp.contado(95000)));
    IF v_txt LIKE 'PASA%' THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('M3 · FI no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_b, 'confirmada', pg_temp.contado(95000)));
  IF v_txt !~ '^22023 Con \$ 95\.000,00 contados y \$ 100\.000,00 a entregar la rendición queda en disconformidad' THEN
    v_fallas := v_fallas || ('FI · se confirmó con un faltante: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_b, 'disconformidad', pg_temp.contado(95000)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_b) IS DISTINCT FROM 'disconformidad/95000.00' THEN
    v_fallas := v_fallas || format('FI · la de B no quedó en disconformidad con lo contado (%s; %s)', v_txt, pg_temp.estado(v_b));
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_b, jsonb_build_array(
             jsonb_build_object('causal', 'empleado', 'monto', 8000, 'empleado_id', v_emp_n, 'observacion', NULL))));
  IF v_txt !~ '^22023 Hay que repartir exactamente \$ 5\.000,00 \(a entregar \$ 100\.000,00, contado \$ 95\.000,00\) y lo cargado suma \$ 8\.000,00' THEN
    v_fallas := v_fallas || ('FI · imputar 8000 de una diferencia de 5000: ' || v_txt);
  END IF;
  v_j := jsonb_build_array(
           jsonb_build_object('causal', 'empleado', 'monto', 3000, 'empleado_id', v_emp_n, 'observacion', NULL),
           jsonb_build_object('causal', 'robo_perdida', 'monto', 2000, 'observacion', '  '));
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_b, v_j));
  IF v_txt !~ '^22023 Lo que no se imputa a nadie' THEN
    v_fallas := v_fallas || ('FI · lo no imputado sin nota: ' || v_txt);
  END IF;
  -- M7 · sin la nota obligatoria, lo no imputado entra sin nota.
  BEGIN
    PERFORM pg_temp.mutar('public.resolver_rendicion(date,uuid,text,jsonb)',
                          'WHERE l->>''causal'' IN (''robo_perdida'', ''sobrante'')',
                          'WHERE false AND l->>''causal'' IN (''robo_perdida'', ''sobrante'')');
    v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_b, v_j));
    IF v_txt !~ '^PASA' THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('M7 · FI no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_b, jsonb_build_array(
             jsonb_build_object('causal', 'sobrante', 'monto', 5000, 'observacion', 'no'))));
  IF v_txt !~ '^22023 Faltan \$ 5\.000,00: no hay sobrante' THEN
    v_fallas := v_fallas || ('FI · un sobrante cuando falta plata: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_b, jsonb_build_array(
             jsonb_build_object('causal', 'empleado', 'monto', 3000, 'empleado_id', v_emp_n, 'observacion', NULL),
             jsonb_build_object('causal', 'robo_perdida', 'monto', 2000, 'observacion', 'no apareció'))));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_b) IS DISTINCT FROM 'resuelta/95000.00' THEN
    v_fallas := v_fallas || format('FI · no se resolvió la de B (%s; %s)', v_txt, pg_temp.estado(v_b));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM empleado_movimientos m
                  WHERE m.empleado_id = v_emp_n AND m.tipo = 'faltante' AND m.monto = -3000
                    AND m.rendicion_transportista_id = v_b AND m.rendicion_fecha = v_hoy)
     OR NOT EXISTS (SELECT 1 FROM rendicion_faltantes f JOIN gastos g ON g.id = f.gasto_id
                     JOIN gasto_rubros r ON r.id = g.rubro_id
                     WHERE f.rendicion_transportista_id = v_b AND f.causal = 'robo_perdida' AND f.anulada_at IS NULL
                       AND g.monto_total = 2000 AND g.anulado_at IS NULL AND r.clave = 'faltantes_caja'
                       AND f.observacion = 'no apareció')
     OR pg_temp.a_entregar(v_b) <> 95000 THEN
    v_fallas := v_fallas || format('FI · la deuda de N, el gasto de «Faltantes de caja» o el a entregar (%s, 95000)', pg_temp.a_entregar(v_b));
  END IF;

  -- ------------------------------------------------------------------- TP ---
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_c, 'disconformidad', pg_temp.contado(900)));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('TP · la de C no quedó en disconformidad: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_c, jsonb_build_array(
             jsonb_build_object('causal', 'robo_perdida', 'monto', 100.01, 'observacion', 'tope'))));
  IF v_txt !~ '^22023 Hay que repartir exactamente \$ 100,00 .* suma \$ 100,01' THEN
    v_fallas := v_fallas || ('TP · un centavo de más: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_c, jsonb_build_array(
             jsonb_build_object('causal', 'robo_perdida', 'monto', 99.99, 'observacion', 'tope'))));
  IF v_txt !~ '^22023 Hay que repartir exactamente \$ 100,00 .* suma \$ 99,99' THEN
    v_fallas := v_fallas || ('TP · un centavo de menos: ' || v_txt);
  END IF;
  -- M2 · con «no más que la diferencia», un centavo de menos entra.
  BEGIN
    PERFORM pg_temp.mutar('public.resolver_rendicion(date,uuid,text,jsonb)',
                          '    IF v_suma <> abs(v_dif) THEN', '    IF v_suma > abs(v_dif) THEN');
    v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_c, jsonb_build_array(
               jsonb_build_object('causal', 'robo_perdida', 'monto', 99.99, 'observacion', 'tope'))));
    IF v_txt !~ '^PASA' THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('M2 · TP no muerde: ' || v_txt); END IF;
  v_sql := pg_temp.resolver_clave(v_c, jsonb_build_array(
             jsonb_build_object('causal', 'robo_perdida', 'monto', 100, 'observacion', 'tope')), v_clave);
  v_txt := pg_temp.r(v_ad, v_sql);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_c) IS DISTINCT FROM 'resuelta/900.00' THEN
    v_fallas := v_fallas || format('TP · la diferencia exacta no entró (%s; %s)', v_txt, pg_temp.estado(v_c));
  END IF;
  -- RC · el mismo pedido otra vez (la respuesta se perdió): el mismo control, sin otra línea.
  IF pg_temp.r(v_ad, v_sql) IS DISTINCT FROM v_txt
     OR (SELECT count(*) FROM rendicion_faltantes WHERE rendicion_transportista_id = v_c AND anulada_at IS NULL) <> 1 THEN
    v_fallas := v_fallas || format('RC · el reintento con la misma clave no devolvió el mismo control (%s; líneas %s)',
                                   pg_temp.r(v_ad, v_sql),
                                   (SELECT count(*) FROM rendicion_faltantes WHERE rendicion_transportista_id = v_c AND anulada_at IS NULL));
  END IF;

  -- ------------------------------------------------------------------- SO ---
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_d, 'disconformidad', pg_temp.contado(100500)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_d) IS DISTINCT FROM 'disconformidad/100500.00' THEN
    v_fallas := v_fallas || format('SO · la de D no quedó en disconformidad (%s; %s)', v_txt, pg_temp.estado(v_d));
  END IF;
  -- M9 · sin el rechazo de una línea que no es sobrante cuando sobra, el sobrante se le imputa a N.
  BEGIN
    PERFORM pg_temp.mutar('public.resolver_rendicion(date,uuid,text,jsonb)',
                          '    IF v_dif < 0 AND EXISTS', '    IF false AND EXISTS');
    v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_d, jsonb_build_array(
               jsonb_build_object('causal', 'empleado', 'monto', 500, 'empleado_id', v_emp_n, 'observacion', NULL))));
    IF v_txt !~ '^PASA' THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('M9 · SO no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_d, jsonb_build_array(
             jsonb_build_object('causal', 'empleado', 'monto', 500, 'empleado_id', v_emp_n, 'observacion', NULL))));
  IF v_txt !~ '^22023 Sobran \$ 500,00: no hay faltante que imputar' THEN
    v_fallas := v_fallas || ('SO · un sobrante imputado a una persona: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_d, jsonb_build_array(
             jsonb_build_object('causal', 'sobrante', 'monto', 500, 'observacion', NULL))));
  IF v_txt !~ '^22023 Lo que no se imputa a nadie' THEN
    v_fallas := v_fallas || ('SO · el sobrante sin nota: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_d, jsonb_build_array(
             jsonb_build_object('causal', 'sobrante', 'monto', 500, 'observacion', 'apareció de más'))));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_d) IS DISTINCT FROM 'resuelta/100500.00'
     OR NOT EXISTS (SELECT 1 FROM rendicion_faltantes f
                     WHERE f.rendicion_transportista_id = v_d AND f.causal = 'sobrante' AND f.monto = 500
                       AND f.gasto_id IS NULL AND f.movimiento_id IS NULL AND f.empleado_id IS NULL
                       AND f.observacion = 'apareció de más' AND f.anulada_at IS NULL)
     OR pg_temp.a_entregar(v_d) <> 100000 THEN
    v_fallas := v_fallas || format('SO · el sobrante de D no se asentó como tal (%s; %s; a entregar %s)', v_txt,
                                   pg_temp.estado(v_d), pg_temp.a_entregar(v_d));
  END IF;
  -- Sumable por mes: el sobrante de A ($ 5.000) y el de D ($ 500); lo no imputado, B ($ 2.000) y C ($ 100).
  SELECT sum(f.monto) INTO v_num FROM rendicion_faltantes f
   WHERE f.causal = 'sobrante' AND f.anulada_at IS NULL
     AND f.rendicion_transportista_id IN (v_a, v_b, v_c, v_d, v_f, v_g, v_h)
     AND date_trunc('month', f.rendicion_fecha) = date_trunc('month', v_hoy);
  IF v_num IS DISTINCT FROM 5500 THEN v_fallas := v_fallas || format('SO · el sobrante del mes da %s (5500)', v_num); END IF;
  SELECT sum(f.monto) INTO v_num FROM rendicion_faltantes f
   WHERE f.causal = 'robo_perdida' AND f.anulada_at IS NULL
     AND f.rendicion_transportista_id IN (v_a, v_b, v_c, v_d, v_f, v_g, v_h)
     AND date_trunc('month', f.rendicion_fecha) = date_trunc('month', v_hoy);
  IF v_num IS DISTINCT FROM 2100 THEN v_fallas := v_fallas || format('SO · lo no imputado del mes da %s (2100)', v_num); END IF;
  v_txt := pg_temp.aud();
  IF v_txt IS DISTINCT FROM v_aud0 THEN
    v_fallas := v_fallas || format('SO · la auditoría con el sobrante vivo: %s (antes %s)', v_txt, v_aud0);
  END IF;
  -- M6 · FALT-A sin la excepción del sobrante ve la línea viva sin gasto.
  BEGIN
    PERFORM pg_temp.mutar('public.auditoria_integridad()', 'AND f.causal <> ''sobrante''', 'AND true', 2);
    v_txt := pg_temp.aud();
    IF v_txt IS NOT DISTINCT FROM v_aud0 THEN v_txt := 'PASA igual: ' || COALESCE(v_txt, '(sin violaciones)'); END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = COALESCE(v_txt, '(sin violaciones)');
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('M6 · SO no muerde: ' || v_txt); END IF;

  -- ------------------------------------------------------------------- DH ---
  -- M5 · con el ELSE de antes, deshacer el sobrante no anda (no tiene gasto que anular).
  BEGIN
    PERFORM pg_temp.mutar('public.deshacer_resolucion_rendicion(date,uuid,text)',
                          '    ELSIF v_f.gasto_id IS NOT NULL THEN', '    ELSE');
    v_txt := pg_temp.r(v_ad, format('SELECT public.deshacer_resolucion_rendicion(public._tablero_hoy(), %L::uuid, ''mutante'')::text', v_d));
    IF v_txt LIKE 'PASA%' THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('M5 · DH no muerde: ' || v_txt); END IF;
  IF pg_temp.foto(v_d) = 0 THEN v_fallas := v_fallas || text 'DH · la resuelta de D no tiene foto'; END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.deshacer_resolucion_rendicion(public._tablero_hoy(), %L::uuid, ''se contó mal'')::text', v_d));
  IF pg_temp.foto(v_d) <> 0
     OR (SELECT total_entregado_confirmado FROM rendiciones_control
          WHERE transportista_id = v_d AND fecha = v_hoy AND sucursal_id = 1) IS NOT NULL THEN
    v_fallas := v_fallas || format('DH · deshacer no soltó la foto de D (%s pagos en la foto)', pg_temp.foto(v_d));
  END IF;
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_d) IS DISTINCT FROM 'disconformidad/100500.00'
     OR EXISTS (SELECT 1 FROM rendicion_faltantes WHERE rendicion_transportista_id = v_d AND anulada_at IS NULL)
     OR NOT EXISTS (SELECT 1 FROM rendicion_faltantes WHERE rendicion_transportista_id = v_d AND causal = 'sobrante'
                     AND motivo_anulacion = 'se contó mal') THEN
    v_fallas := v_fallas || format('DH · deshacer el sobrante de D (%s; %s)', v_txt, pg_temp.estado(v_d));
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.deshacer_resolucion_rendicion(public._tablero_hoy(), %L::uuid, ''se imputó mal'')::text', v_b));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_b) IS DISTINCT FROM 'disconformidad/95000.00'
     OR EXISTS (SELECT 1 FROM rendicion_faltantes WHERE rendicion_transportista_id = v_b AND anulada_at IS NULL)
     OR EXISTS (SELECT 1 FROM gastos g JOIN rendicion_faltantes f ON f.gasto_id = g.id
                 WHERE f.rendicion_transportista_id = v_b AND g.anulado_at IS NULL)
     OR COALESCE((SELECT sum(m.monto) FROM empleado_movimientos m
                   WHERE m.empleado_id = v_emp_n AND m.rendicion_transportista_id = v_b), 0) <> 0
     OR pg_temp.a_entregar(v_b) <> 100000 THEN
    v_fallas := v_fallas || format('DH · deshacer lo de B (%s; %s; a entregar %s)', v_txt, pg_temp.estado(v_b), pg_temp.a_entregar(v_b));
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_d, jsonb_build_array(
             jsonb_build_object('causal', 'sobrante', 'monto', 500, 'observacion', 'apareció de más'))));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_d) IS DISTINCT FROM 'resuelta/100500.00' OR pg_temp.foto(v_d) = 0 THEN
    v_fallas := v_fallas || format('DH · la de D no se volvió a resolver con su foto (%s; %s; foto %s)', v_txt,
                                   pg_temp.estado(v_d), pg_temp.foto(v_d));
  END IF;

  -- ------------------------------------------------------------------- EC ---
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_f, 'disconformidad', pg_temp.contado(48000)));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('EC · la de F no quedó en disconformidad: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.cerrar(v_f, 'disconformidad', jsonb_build_object('vistos', '[]'::jsonb,
             'efectivo_contado', 48000,
             'guardar', jsonb_build_array(jsonb_build_object('fecha', v_hoy, 'rubro_id', v_comb, 'monto_total', 2000,
                                                             'comprobante', 'ninguno')))));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_f) IS DISTINCT FROM 'disconformidad/48000.00'
     OR pg_temp.a_entregar(v_f) <> 48000 THEN
    v_fallas := v_fallas || format('EC · «Editar cierre» de AD con el gasto (%s; %s; a entregar %s)', v_txt,
                                   pg_temp.estado(v_f), pg_temp.a_entregar(v_f));
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.cerrar(v_f, 'confirmada', pg_temp.contado(48000)));
  IF v_txt !~ '^42501 .*se cierra resolviéndola' THEN
    v_fallas := v_fallas || ('EC · una disconformidad pasó a confirmada desde el cierre: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_f, jsonb_build_array(
             jsonb_build_object('causal', 'robo_perdida', 'monto', 100, 'observacion', 'nada'))));
  IF v_txt !~ '^22023 Hay que repartir exactamente \$ 0,00' THEN
    v_fallas := v_fallas || ('EC · se repartió una diferencia que no hay: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_f, '[]'::jsonb));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_f) IS DISTINCT FROM 'resuelta/48000.00' THEN
    v_fallas := v_fallas || format('EC · sin diferencia no se resolvió con la nota (%s; %s)', v_txt, pg_temp.estado(v_f));
  END IF;

  -- ------------------------------------------------------------------- OL ---
  -- Disconformidades de antes de la migración: la fila sin el número.
  INSERT INTO rendiciones_control (fecha, transportista_id, sucursal_id, estado, observaciones, controlada_at, controlada_por)
  VALUES (v_hoy, v_g, 1, 'disconformidad', 'de antes', now(), v_e), (v_hoy, v_h, 1, 'disconformidad', 'de antes', now(), v_e);
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_g, jsonb_build_array(
             jsonb_build_object('causal', 'empleado', 'monto', 300, 'empleado_id', v_emp_n, 'observacion', NULL))));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_g) IS DISTINCT FROM 'resuelta/sin número' THEN
    v_fallas := v_fallas || format('OL · la de G no se resolvió como siempre (%s; %s)', v_txt, pg_temp.estado(v_g));
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_h, jsonb_build_array(
             jsonb_build_object('causal', 'robo_perdida', 'monto', 1500, 'observacion', 'mucho'))));
  IF v_txt !~ 'supera lo que había para entregar' THEN
    v_fallas := v_fallas || ('OL · el tope de siempre: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_h, jsonb_build_array(
             jsonb_build_object('causal', 'sobrante', 'monto', 100, 'observacion', 'sin número'))));
  IF v_txt !~ '^22023 El sobrante de caja se asienta en una rendición cerrada con el efectivo contado' THEN
    v_fallas := v_fallas || ('OL · un sobrante sin número: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_h, '[]'::jsonb));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_h) IS DISTINCT FROM 'resuelta/sin número' THEN
    v_fallas := v_fallas || format('OL · la de H no se resolvió con la nota (%s; %s)', v_txt, pg_temp.estado(v_h));
  END IF;

  -- ------------------------------------------------------------------- NG ---
  v_sql := pg_temp.cerrar(v_k, 'disconformidad', jsonb_build_object('vistos', '[]'::jsonb,
             'efectivo_contado', 0,
             'guardar', jsonb_build_array(jsonb_build_object('fecha', v_hoy, 'rubro_id', v_comb, 'monto_total', 1500,
                                                             'comprobante', 'ninguno'))));
  v_txt := pg_temp.r(v_e, v_sql);
  IF v_txt !~ '^22023 Los gastos y los pagos de esta rendición superan en \$ 500,00 lo cobrado en efectivo: no se puede cerrar así\. Lo que el chofer pagó de su bolsillo se carga como gasto de «Un empleado»: antes hay que darlo de alta en Personal'
     OR EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_k)
     OR EXISTS (SELECT 1 FROM gastos WHERE rendicion_transportista_id = v_k) THEN
    v_fallas := v_fallas || ('NG · se cerró con el efectivo a entregar negativo: ' || v_txt);
  END IF;
  -- M12 · sin el rechazo del negativo, el cierre entra (en disconformidad).
  BEGIN
    PERFORM pg_temp.mutar('public.confirmar_rendicion(date,uuid,text,jsonb,text)',
                          '  IF v_a_entregar < 0 THEN', '  IF false THEN');
    v_txt := pg_temp.r(v_e, v_sql);
    IF v_txt !~ '^PASA' THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('M12 · NG no muerde: ' || v_txt); END IF;

  -- NP · si es por un pago al personal: revertirlo; y N, que tiene ficha, el gasto de «Un empleado».
  INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, creado_por,
                                    rendicion_transportista_id, rendicion_fecha, rendicion_sucursal_id)
  VALUES (v_emp_n, v_hoy, 'pago', -1500, v_ad, v_n, v_hoy, 1);
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_n, 'disconformidad', pg_temp.contado(0) || '{"pagos_personal_visto": 1500}'));
  IF v_txt !~ '^22023 Los gastos y los pagos de esta rendición superan en \$ 1\.500,00 .*Si es por un pago al personal \(\$ 1\.500,00\), revertilo en Personal y pagalo desde la oficina\. Lo que el chofer pagó de su bolsillo se carga como gasto de «Un empleado» \(se le devuelve con el sueldo\)' THEN
    v_fallas := v_fallas || ('NP · el motivo del negativo por un pago al personal: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- RA ---
  v_txt := pg_temp.r(v_ad, pg_temp.cerrar(v_ra, 'confirmada', pg_temp.contado(1000)));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('RA · AD no confirmó la de R: ' || v_txt); END IF;
  v_sql := format('SELECT public.desmarcar_rendicion_controlada(public._tablero_hoy(), %L::uuid, ''ensayo'')::text', v_ra);
  v_txt := pg_temp.r(v_e, v_sql);
  IF v_txt !~ '^42501 La cerró un admin: sólo un admin la puede reabrir'
     OR pg_temp.estado(v_ra) IS DISTINCT FROM 'confirmada/1000.00' THEN
    v_fallas := v_fallas || ('RA · E reabrió la que cerró AD: ' || v_txt);
  END IF;
  -- M13 · sin el freno, E la reabre.
  BEGIN
    PERFORM pg_temp.mutar('public.desmarcar_rendicion_controlada(date,uuid,text)',
                          'AND rc.controlada_por IS DISTINCT FROM auth.uid()) THEN', 'AND false) THEN');
    v_txt := pg_temp.r(v_e, v_sql);
    IF v_txt !~ '^PASA' THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('M13 · RA no muerde: ' || v_txt); END IF;
  -- RO · sin motivo no se reabre (ni el admin); M14 sin el freno.
  v_txt := pg_temp.r(v_ad, format('SELECT public.desmarcar_rendicion_controlada(public._tablero_hoy(), %L::uuid)::text', v_ra));
  IF v_txt !~ '^22023 Escribí por qué se reabre' OR pg_temp.estado(v_ra) IS NULL THEN
    v_fallas := v_fallas || ('RO · se reabrió sin motivo: ' || v_txt);
  END IF;
  BEGIN
    PERFORM pg_temp.mutar('public.desmarcar_rendicion_controlada(date,uuid,text)',
                          '  IF p_motivo IS NULL OR btrim(p_motivo) = '''' THEN', '  IF false THEN');
    v_txt := pg_temp.r(v_ad, format('SELECT public.desmarcar_rendicion_controlada(public._tablero_hoy(), %L::uuid)::text', v_ra));
    -- Sin el freno, el rechazo ya no dice qué falta (lo frena, sin motivo, el NOT NULL de la tabla).
    IF v_txt ~ 'Escribí por qué se reabre' THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('M14 · RO no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.desmarcar_rendicion_controlada(public._tablero_hoy(), %L::uuid, ''se contó mal'')::text', v_ra));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_ra) IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM rendicion_reaperturas r
                     WHERE r.transportista_id = v_ra AND r.fecha = v_hoy AND r.estado_anterior = 'confirmada'
                       AND r.efectivo_contado = 1000 AND r.controlada_por = v_ad AND r.reabierta_por = v_ad
                       AND r.motivo = 'se contó mal') THEN
    v_fallas := v_fallas || format('RA · AD no reabrió la de R con el rastro (%s; %s)', v_txt, pg_temp.estado(v_ra));
  END IF;
  -- Al volver a cerrarla con otro número, lo de antes queda como lo contado original (y lo ve el chofer).
  v_txt := pg_temp.r(v_ad, pg_temp.cerrar(v_ra, 'disconformidad', pg_temp.contado(900)));
  IF v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM rendiciones_control
                     WHERE transportista_id = v_ra AND fecha = v_hoy AND estado = 'disconformidad'
                       AND efectivo_contado = 900 AND efectivo_contado_original = 1000
                       AND contado_corregido_motivo = 'Reabierta: se contó mal' AND contado_corregido_por = v_ad) THEN
    v_fallas := v_fallas || ('RO · al volver a cerrar no se conservó lo contado antes: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ra, 'SELECT format(''%s|%s|%s'', efectivo_contado, efectivo_contado_original, contado_corregido_motivo) '
                           || 'FROM public.obtener_resumen_rendiciones(public._tablero_hoy(), public._tablero_hoy())');
  IF v_txt IS DISTINCT FROM 'PASA 900.00|1000.00|Reabierta: se contó mal' THEN
    v_fallas := v_fallas || ('RO · el chofer no ve lo contado antes de reabrir: ' || v_txt);
  END IF;
  -- El encargado, hasta 7 días después; el admin, sin límite (confirmadas armadas a mano).
  INSERT INTO rendiciones_control (fecha, transportista_id, sucursal_id, estado, observaciones, controlada_at, controlada_por, efectivo_contado)
  VALUES (v_hoy - 8, v_l, 1, 'confirmada', 'de hace 8 días', now(), v_e, 500),
         (v_hoy - 7, v_l, 1, 'confirmada', 'de hace 7 días', now(), v_e, 500),
         (v_hoy - 30, v_m, 1, 'confirmada', 'de hace 30 días', now(), v_e, 500);
  v_sql := format('SELECT public.desmarcar_rendicion_controlada(public._tablero_hoy() - 8, %L::uuid, ''recuento'')::text', v_l);
  v_txt := pg_temp.r(v_e, v_sql);
  IF v_txt !~ format('^42501 La rendición del %s la reabre un admin: un encargado puede hasta 7 días después \(hasta el %s\)',
                     to_char(v_hoy - 8, 'DD/MM/YYYY'), to_char(v_hoy - 1, 'DD/MM/YYYY')) THEN
    v_fallas := v_fallas || ('RO · el encargado reabrió una de hace 8 días: ' || v_txt);
  END IF;
  BEGIN
    PERFORM pg_temp.mutar('public.desmarcar_rendicion_controlada(date,uuid,text)',
                          'p_fecha < public._tablero_hoy() - 7 THEN', 'p_fecha < public._tablero_hoy() - 8 THEN');
    v_txt := pg_temp.r(v_e, v_sql);
    IF v_txt !~ '^PASA' THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('M15 · RO no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, format('SELECT public.desmarcar_rendicion_controlada(public._tablero_hoy() - 7, %L::uuid, ''recuento'')::text', v_l));
  IF v_txt NOT LIKE 'PASA%' OR EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_l AND fecha = v_hoy - 7) THEN
    v_fallas := v_fallas || ('RO · el encargado no reabrió la suya de hace 7 días: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.desmarcar_rendicion_controlada(public._tablero_hoy() - 30, %L::uuid, ''recuento'')::text', v_m));
  IF v_txt NOT LIKE 'PASA%' OR EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_m AND fecha = v_hoy - 30) THEN
    v_fallas := v_fallas || ('RO · el admin no reabrió una de hace 30 días: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- CO ---
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_l, 'disconformidad', pg_temp.contado(9000)));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('CO · la de L no quedó en disconformidad: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''transferencia'')::text',
             (SELECT min(id) FROM pagos WHERE pedido_id = v_p[11])));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.a_entregar(v_l) <> 5000 THEN
    v_fallas := v_fallas || format('CO · AD no corrigió el cobro de la disconformidad (%s; a entregar %s)', v_txt, pg_temp.a_entregar(v_l));
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_l, jsonb_build_array(
             jsonb_build_object('causal', 'robo_perdida', 'monto', 1000, 'observacion', 'lo de antes'))));
  IF v_txt !~ '^22023 Sobran \$ 4\.000,00' THEN
    v_fallas := v_fallas || ('CO · se repartió la diferencia de antes de corregir el cobro: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_l, jsonb_build_array(
             jsonb_build_object('causal', 'sobrante', 'monto', 4000, 'observacion', 'era transferencia'))));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_l) IS DISTINCT FROM 'resuelta/9000.00' THEN
    v_fallas := v_fallas || format('CO · con la diferencia recalculada no se resolvió (%s; %s)', v_txt, pg_temp.estado(v_l));
  END IF;

  -- ------------------------------------------------------------------- EV ---
  INSERT INTO rendiciones_control (fecha, transportista_id, sucursal_id, estado, observaciones, controlada_at, controlada_por)
  VALUES (v_hoy, v_m, 1, 'disconformidad', 'de antes', now(), v_e);
  v_txt := pg_temp.r(v_ad, pg_temp.cerrar(v_m, 'disconformidad', pg_temp.contado(800)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_m) IS DISTINCT FROM 'disconformidad/800.00' THEN
    v_fallas := v_fallas || format('EV · «Editar cierre» de la disconformidad de antes (%s; %s)', v_txt, pg_temp.estado(v_m));
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_m, jsonb_build_array(
             jsonb_build_object('causal', 'robo_perdida', 'monto', 300, 'observacion', 'no apareció'))));
  IF v_txt !~ '^22023 Hay que repartir exactamente \$ 200,00' THEN
    v_fallas := v_fallas || ('EV · con el número cargado no rige el reparto exacto: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_m, jsonb_build_array(
             jsonb_build_object('causal', 'robo_perdida', 'monto', 200, 'observacion', 'no apareció'))));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_m) IS DISTINCT FROM 'resuelta/800.00' THEN
    v_fallas := v_fallas || format('EV · no se resolvió con los $ 200 exactos (%s; %s)', v_txt, pg_temp.estado(v_m));
  END IF;

  -- ------------------------------------------------------------------- NS ---
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_pp, 'disconformidad', pg_temp.contado(2500)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.a_entregar(v_pp) <> 1000 THEN
    v_fallas := v_fallas || format('NS · la de P no quedó en disconformidad (%s; a entregar %s)', v_txt, pg_temp.a_entregar(v_pp));
  END IF;
  v_j := jsonb_build_array(jsonb_build_object('causal', 'sobrante', 'monto', 1500, 'observacion', 'trajo de más'));
  -- M8 · con el tope viejo también con el número, un sobrante mayor que el a entregar no entra.
  BEGIN
    PERFORM pg_temp.mutar('public.resolver_rendicion(date,uuid,text,jsonb)',
                          '    IF v_contado IS NULL AND round(v_disponible - ', '    IF round(v_disponible - ');
    v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_pp, v_j));
    IF v_txt LIKE 'PASA%' THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('M8 · NS no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_pp, v_j));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_pp) IS DISTINCT FROM 'resuelta/2500.00' THEN
    v_fallas := v_fallas || format('NS · el sobrante de P no entró (%s; %s)', v_txt, pg_temp.estado(v_pp));
  END IF;

  -- ------------------------------------------------------------------- CC ---
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_q, 'disconformidad', pg_temp.contado(900)));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('CC · la de Q no quedó en disconformidad: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_q, 'disconformidad', pg_temp.contado(1000) || '{"motivo_contado": "se contó mal"}'));
  IF v_txt !~ '^42501 .*la corrige un admin' THEN v_fallas := v_fallas || ('CC · el encargado corrigió lo contado: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.cerrar(v_q, 'disconformidad', pg_temp.contado(1000)));
  IF v_txt !~ '^22023 Cambiaste el efectivo contado \(de \$ 900,00 a \$ 1\.000,00\): escribí el motivo' THEN
    v_fallas := v_fallas || ('CC · se corrigió lo contado sin motivo: ' || v_txt);
  END IF;
  -- M10 · sin el motivo obligatorio, AD corrige sin motivo.
  BEGIN
    PERFORM pg_temp.mutar('public.confirmar_rendicion(date,uuid,text,jsonb,text)',
                          '    IF v_motivo_contado IS NULL THEN', '    IF false THEN');
    v_txt := pg_temp.r(v_ad, pg_temp.cerrar(v_q, 'disconformidad', pg_temp.contado(1000)));
    IF v_txt !~ '^PASA' THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('M10 · CC no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.cerrar(v_q, 'disconformidad', pg_temp.contado(1000) || '{"motivo_contado": "se contó mal"}'));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_q) IS DISTINCT FROM 'disconformidad/1000.00'
     OR NOT EXISTS (SELECT 1 FROM rendiciones_control
                     WHERE transportista_id = v_q AND fecha = v_hoy AND efectivo_contado_original = 900
                       AND contado_corregido_motivo = 'se contó mal' AND contado_corregido_por = v_ad
                       AND contado_corregido_at IS NOT NULL) THEN
    v_fallas := v_fallas || format('CC · la corrección de AD no quedó con su rastro (%s; %s)', v_txt, pg_temp.estado(v_q));
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.resolver(v_q, '[]'::jsonb));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_q) IS DISTINCT FROM 'resuelta/1000.00' THEN
    v_fallas := v_fallas || format('CC · corregida, sin diferencia no se resolvió sin líneas (%s; %s)', v_txt, pg_temp.estado(v_q));
  END IF;
  -- El chofer ve lo contado, lo que se contó primero y el motivo (decisión del dueño 01/12).
  v_txt := pg_temp.r(v_q, 'SELECT format(''%s|%s|%s'', efectivo_contado, efectivo_contado_original, contado_corregido_motivo) '
                          || 'FROM public.obtener_resumen_rendiciones(public._tablero_hoy(), public._tablero_hoy())');
  IF v_txt IS DISTINCT FROM 'PASA 1000.00|900.00|se contó mal' THEN
    v_fallas := v_fallas || ('CC · el chofer no ve la corrección de lo contado: ' || v_txt);
  END IF;
  -- El límite: hace 8 días no, hace 7 sí (disconformidades armadas a mano, con lo contado de entonces).
  INSERT INTO rendiciones_control (fecha, transportista_id, sucursal_id, estado, observaciones, controlada_at, controlada_por, efectivo_contado)
  VALUES (v_hoy - 8, v_q8, 1, 'disconformidad', 'de hace 8 días', now(), v_e, 900),
         (v_hoy - 7, v_q7, 1, 'disconformidad', 'de hace 7 días', now(), v_e, 900);
  v_sql := format('SELECT public.confirmar_rendicion(public._tablero_hoy() - 8, %L::uuid, ''disconformidad'', %L::jsonb, ''ensayo EC'')::text',
                  v_q8, pg_temp.contado(1000) || '{"motivo_contado": "se contó mal"}');
  v_txt := pg_temp.r(v_ad, v_sql);
  IF v_txt !~ format('^22023 El efectivo contado de la rendición del %s ya no se corrige: se puede hasta 7 días después \(hasta el %s\)',
                     to_char(v_hoy - 8, 'DD/MM/YYYY'), to_char(v_hoy - 1, 'DD/MM/YYYY')) THEN
    v_fallas := v_fallas || ('CC · se corrigió lo contado de hace 8 días: ' || v_txt);
  END IF;
  -- M11 · con 8 días de margen, la de hace 8 días se corrige.
  BEGIN
    PERFORM pg_temp.mutar('public.confirmar_rendicion(date,uuid,text,jsonb,text)',
                          'IF p_fecha < public._tablero_hoy() - 7 THEN', 'IF p_fecha < public._tablero_hoy() - 8 THEN');
    v_txt := pg_temp.r(v_ad, v_sql);
    IF v_txt !~ '^PASA' THEN v_txt := 'PASA igual: ' || v_txt; END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE 'PASA igual%' OR v_txt LIKE 'el mutante%' THEN v_fallas := v_fallas || ('M11 · CC no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.confirmar_rendicion(public._tablero_hoy() - 7, %L::uuid, ''disconformidad'', %L::jsonb, ''ensayo EC'')::text',
                                  v_q7, pg_temp.contado(1000) || '{"motivo_contado": "se contó mal"}'));
  IF v_txt NOT LIKE 'PASA%'
     OR (SELECT efectivo_contado FROM rendiciones_control WHERE transportista_id = v_q7) IS DISTINCT FROM 1000.00 THEN
    v_fallas := v_fallas || ('CC · no se corrigió lo contado de hace 7 días: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- DM ---
  v_txt := pg_temp.r(v_e, 'SELECT public.diferencias_caja_mes(public._tablero_hoy())::text');
  v_j := CASE WHEN v_txt LIKE 'PASA%' THEN substr(v_txt, 6)::jsonb END;
  IF v_j IS NULL
     OR (v_j->>'faltantes_sin_imputar')::numeric - (v_dm0->>'faltantes_sin_imputar')::numeric <> 300
     OR (v_j->>'sobrante_caja')::numeric - (v_dm0->>'sobrante_caja')::numeric <> 11000
     OR (v_j->>'mes')::date <> v_hoy - (EXTRACT(DAY FROM v_hoy)::int - 1) THEN
    v_fallas := v_fallas || format('DM · el resumen del mes (%s; al empezar %s)', v_txt, v_dm0);
  END IF;
  v_txt := pg_temp.r(v_a, 'SELECT public.diferencias_caja_mes()::text');
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('DM · el chofer ve el resumen del mes: ' || v_txt); END IF;
  -- Otra sucursal no ve lo de la 1 (el de AD2 no se movió); un desactivado y un preventista, nada.
  v_txt := pg_temp.r_en(v_ad2, 2, 'SELECT public.diferencias_caja_mes()::text');
  IF v_txt IS DISTINCT FROM v_dm2 THEN
    v_fallas := v_fallas || format('DM · la sucursal 2 ve lo de la 1 (%s; al empezar %s)', v_txt, v_dm2);
  END IF;
  v_txt := pg_temp.r_en(v_ad2, 1, 'SELECT public.diferencias_caja_mes()::text');
  IF v_txt LIKE 'PASA%' THEN v_fallas := v_fallas || ('DM · el admin de la 2 ve el resumen de la 1: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_des, 'SELECT public.diferencias_caja_mes()::text');
  IF v_txt LIKE 'PASA%' THEN v_fallas := v_fallas || ('DM · un admin desactivado ve el resumen del mes: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_pv, 'SELECT public.diferencias_caja_mes()::text');
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('DM · el preventista ve el resumen del mes: ' || v_txt); END IF;

  -- ------------------------------------------------------------------- RS ---
  v_txt := pg_temp.r(v_ad, format('SELECT efectivo_contado::text FROM public.obtener_resumen_rendiciones(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)', v_b));
  IF v_txt IS DISTINCT FROM 'PASA 95000.00' THEN v_fallas := v_fallas || ('RS · el resumen de B: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT COALESCE(efectivo_contado::text, ''nada'') FROM public.obtener_resumen_rendiciones(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)', v_g));
  IF v_txt IS DISTINCT FROM 'PASA nada' THEN v_fallas := v_fallas || ('RS · el resumen de G: ' || v_txt); END IF;

  v_txt := pg_temp.aud();
  IF v_txt IS DISTINCT FROM v_aud0 THEN
    v_fallas := v_fallas || format('AUD · al final: %s (antes %s)', v_txt, v_aud0);
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · SN C0 CF FI TP RC SO DH EC OL NG NP RA RO CO EV NS CC DM RS AUD M1 M2 M3 M4 M5 M6 M7 M8 M9 M10 M11 M12 M13 M14 M15 (hoy %s)', v_hoy);
 EXCEPTION
   WHEN SQLSTATE 'ZZ0OK' OR SQLSTATE 'ZZ0FA' THEN RAISE;
   WHEN OTHERS THEN
     RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ (error inesperado): ' || SQLERRM;
 END;
END
$ensayo$;
