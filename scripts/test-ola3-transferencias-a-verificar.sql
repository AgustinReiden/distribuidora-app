-- Ensayo de la migración 566_ola3_transferencias_a_verificar (parte «transferencias» de #1730, ola 3
-- de #1690): todo cobro por transferencia nace a verificar, la oficina marca «Entró» / «No entró» y el
-- admin decide quién debe la que no entró (decisiones del dueño del 30/11, 01/12 y 02/12: R1 a R15).
--
-- Un único DO que arma sus propios datos (gente, clientes y boletas nuevas en la sucursal 1) y termina
-- SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre la base de CI con la
-- semilla. Sin la migración falla (no hay transferencias a verificar); con ella, ENSAYO OK. Usa el día
-- argentino (`_tablero_hoy()`), nunca CURRENT_DATE. Es UNA transacción: R10 corre al confirmar (un
-- constraint trigger diferido), así que pg_temp.cuenta() y pg_temp.confirmar() disparan los diferidos.
--
-- Gente: A chofer con ficha; B chofer sin ficha; G chofer con ficha; H chofer con la ficha en la sucursal
-- 2; I chofer con la ficha dada de baja; J chofer con ficha que después se da de baja; E encargado; AD
-- admin; AD2 admin sólo de la sucursal 2; PV preventista.
--
--   NA · A cobra p1 ($ 20.000) por transferencia y p2 en efectivo: nace UNA transferencia de $ 20.000, y el
--        efectivo no. Dos cobros separados de A son dos transferencias.
--   GR · El FIFO de la ficha ($ 2.500 al cliente 2: dos boletas de $ 1.000 y $ 500 sueltos) es UNA
--        transferencia con tres pagos.
--   PZ · Arreglo 1: una boleta nueva del cliente 2 (B, $ 400) absorbe lo suelto al nacer: un pedazo.
--   RC · La rendición de A cierra igual (decisión 2) con $ 1.000 contados.
--   LI · La lista: E la ve; A y PV no (42501); AD2 en la 2 no ve lo de la 1 ni lo marca.
--   AV · El aviso a los X días (X = 3 vence, X = 5 no); X lo cambia sólo el admin, de 1 a 60.
--   EN · E marca «Entró»; repetirlo no cambia nada; «No entró» después se rechaza.
--   NE · E marca «No entró» sin elegir; E no elige (42501). AD elige «el cliente»: se borran los cuatro
--        pagos (con el pedazo de B), las boletas vuelven a deber y la foto queda. No se decide dos veces.
--   D5 · R5: E no pasa a «Entró» una «No entró».
--   CH · AD se la carga a A (−$ 7.000) con la nota (boleta y día de rendición); la boleta sigue cobrada y el
--        efectivo a entregar no cambia. B, sin ficha: se rechaza.
--   CR · «La debe el cliente» con la rendición confirmada (R3): la boleta vuelve a deber, la foto no cambia.
--   FP · Pasar un cobro a transferencia lo hace nacer a verificar; volverlo a efectivo lo saca.
--   RV · «La debe el cliente» no cambia la rendición abierta de B.
--   MB · Arreglo 3 / R11: dos renglones de transferencia de una boleta son dos transferencias.
--   R8 · Lo que cobró un admin (sin chofer detrás) sólo lo puede deber el cliente.
--   R9 · E no marca lo que cobró él (ni Entró ni No entró); AD sí.
--   SA · Arreglos 2, 4 y 5: una salvedad de toda S1 deja la transferencia sin plata viva: fuera de la lista,
--        «la debe el cliente» se rechaza; anularla repone el cobro en ESA transferencia.
--   SC · Regla 7b (decisión del dueño 02/12): anular una salvedad no repone el cobro de una transferencia
--        «No entró · la debe el cliente». R16, en los dos órdenes: con la salvedad anulada antes, al aparecer
--        la plata vuelve la transferencia entera ($ 2.000: S5 y, por FIFO, S3); con la salvedad anulada
--        después (cliente 8), anularla no repone otra vez y aplica por FIFO lo que volvió suelto: el mismo
--        estado final que en el otro orden (las dos pagadas, $ 2.000 cobrados, nada suelto). Y R16 no
--        inventa plata (cliente 9): un pago borrado por el admin (no una salvedad) no vuelve a favor.
--   NV · R18 (caso del dueño): una NC de $ 500 sobre una boleta de $ 2.000 cobrada por transferencia no baja el
--        cobro (nace como su propio crédito): al aparecer la plata la boleta queda pagada y los $ 500 de la NC
--        siguen a favor; no se suman otra vez.
--   R17· Manda pagos.cobrado_por tal como se cargó: E cobra para sí una boleta que reparte G; lo que no entró
--        es de E, no de G.
--   PT · Cuarta tanda, 2: la pre-toma mide con lo recortado (en el cuerpo: lo de menos sólo se ve con dos
--        sesiones).
--   OL · Ajuste final: anular_salvedad toma las rutas y los créditos de R16 después de las boletas y antes de
--        los productos (en el cuerpo).
--   AU · Cuarta tanda, 5: un cambio sólo de cargo_revisar no se audita.
--   SB · R10: el cargo a G sigue a lo vivo (−$ 1.000 → −$ 700 → −$ 1.000).
--   R7 · Apareció la plata: sólo AD y con motivo. La de G revierte el cargo; la del cliente 2 vuelve a sus
--        boletas hasta lo que deben (p7 recibe $ 400 por los $ 600 en efectivo) y el pedazo de B vuelve con
--        su linaje (arreglo 4 de la tercera tanda); lo que sobra queda a favor ($ 700, sin boletas abiertas).
--   P6 · Arreglo 6: pasar a efectivo una raíz con un pedazo por transferencia no saca el pedazo.
--   P7 · Arreglo 7: la ficha de H es de la sucursal 2: el mensaje lo dice.
--   AC · I tiene la ficha dada de baja: no se le carga.
--   P9 · Arreglo 9: un pago anterior al corte no nace a verificar aunque le corrijan la forma.
--   MP · Tercera tanda, 1: Personal no revierte un cargo de transferencia; y tras una reversión hecha igual,
--        el ajuste de R10 es sólo lo que cambió (+$ 300), no vuelve a cargar los $ 1.000.
--   FA · R13: AD carga por la ficha un cobro de G (cobrado_por G): se le carga a G. Tercera tanda, 2: una
--        salvedad que parte el pago a cuenta (la raíz baja y nace un pedazo) no deja ajustes.
--   BJ · R14: a J, dado de baja, una salvedad no le mueve el cargo, y queda anotado (−$ 300).
--   DA · Arreglo 5: el día abierto no falla sin cobrador, y con la rendición de A cerrada hoy es mañana.
--   DC · Arreglo 5: deshacer «la debe el cliente» de la de A (día cerrado) repone el cobro mañana.
--   RQ · R15 (caso del dueño, 02/12): X1 $ 1.000 con $ 600 en efectivo y la transferencia de $ 1.000 que
--        vuelve: X1 recibe $ 400, el FIFO paga X2 ($ 500) y quedan $ 100 a favor.
--   P8 · Arreglos 7 y 8: G cobra hoy y su rendición de hoy se cerró sin ese cobro (#1328): la nota dice la
--        rendición de mañana y la boleta.
--   GE · Tercera tanda, 6: «Apareció la plata» del chofer toma la ficha antes que la transferencia (se mira
--        en el cuerpo: el orden de los locks no se ve en una sola sesión).
--   AUD· PAGO-*, REND-*, FALT-* y CC-* de auditoria_integridad() como estaban antes del ensayo.
--
-- Mutantes (cada uno se arma en un bloque que se deshace, y el caso tiene que dar otra cosa):
--   M1 sin agrupar por transacción (GR) · M2 sin el freno del admin (NE) · M3 sin el borrado (NE) ·
--   M4 «>» en vez de «>=» (AV) · M5 sin mirar la forma (NA) · M6 juntando dos de una boleta (MB) ·
--   M7 sin los pedazos en la plata viva (NE) · M8 sin plata viva en la lista (SA) · M9 «la debe el
--   cliente» sin plata (SA) · M10 sin app.transferencia_repone (SA) · M11 sin la regla 7b (SC) ·
--   M12 sin el ajuste de R10 (SB) · M13 sin revertir el cargo (R7) · M14 sin el tope de lo que falta (R7) ·
--   M15 sacando de la verificación la raíz con pedazos (P6) · M16 sin el mensaje de la otra sucursal (P7) ·
--   M17 la nota con la fecha del pago (P8) · M18 sin el corte (P9) · M19 E pasa a Entró una No entró
--   (D5) · M20 el signo del ajuste (CH) · M21 sin el filtro de la ficha activa (AC) · M22 «la debe el
--   cliente» que pasa el cobro a efectivo (RV) · M23 sin el freno del admin (R8) · M24 sin R9 (R9) ·
--   M25 Personal revierte (MP) · M26 el ajuste contra lo cargado (MP) · M27 la debe quien registró (FA) ·
--   M28 el ajuste inmediato, no diferido (FA) · M29 sin R14 (BJ) · M30 la reposición sin linaje (R7) ·
--   M31 sin la segunda lectura del día de rendición (P8) · M32 sin buscar el próximo día abierto (DC) ·
--   M33 sin aplicar lo que sobra (RQ) · M34 sin la transferencia entera (SC, R16) · M35 anular la salvedad
--   después repone otra vez (SC, R16) · M36 sin el FIFO al anular después (SC, R16) · M37 la transferencia
--   entera contando lo que se fue por otro camino (R16) · M38 la auditoría sin el WHEN (AU) · M39 sumar la NC
--   otra vez (NV) · M40 cargarle al transportista de la boleta (R17).
--   Aparte, scripts/concurrencia/tv-cargo-y-liquidacion.sh: la salvedad contra una liquidación del
--   mismo empleado (NOWAIT y reintento; sin NOWAIT, deadlock).

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'TV ' || left(gen_random_uuid()::text, 8);
  v_a      uuid := gen_random_uuid();
  v_b      uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_ad     uuid := gen_random_uuid();
  v_ad2    uuid := gen_random_uuid();
  v_pv     uuid := gen_random_uuid();
  v_emp_a  bigint;
  v_cli    bigint;
  v_cli2   bigint;
  v_p      bigint[] := '{}';
  v_id     bigint;
  v_i      int;
  v_t1     bigint;
  v_tf     bigint;
  v_tv     bigint;
  v_t3     bigint;
  v_t4     bigint;
  v_tb     bigint;
  v_pago   bigint;
  v_foto   bigint;
  v_aent   numeric;
  v_txt    text;
  v_j      jsonb;
  v_aud0   text;
  v_saldo0 numeric;
  v_g      uuid := gen_random_uuid();
  v_h      uuid := gen_random_uuid();
  v_ci     uuid := gen_random_uuid();
  v_emp_g  bigint;
  v_prod   bigint;
  v_cli3   bigint;
  v_cli4   bigint;
  v_cli5   bigint;
  v_bz     bigint;
  v_s1     bigint;
  v_s2     bigint;
  v_s3     bigint;
  v_s4     bigint;
  v_s5     bigint;
  v_q1     bigint;
  v_q2     bigint;
  v_pm     bigint;
  v_pr     bigint;
  v_ph     bigint;
  v_pi     bigint;
  v_r2     bigint;
  v_ts1    bigint;
  v_ts2    bigint;
  v_ts3    bigint;
  v_ts4    bigint;
  v_tq     bigint;
  v_th     bigint;
  v_ti     bigint;
  v_tr     bigint;
  v_salv   bigint;
  v_x      numeric;
  v_sql    text;
  v_mu     text;
  v_real   text;
  v_jj     uuid := gen_random_uuid();
  v_emp_j  bigint;
  v_cli6   bigint;
  v_cli7   bigint;
  v_s6     bigint;
  v_s7     bigint;
  v_s8     bigint;
  v_x1     bigint;
  v_x2     bigint;
  v_ts6    bigint;
  v_ts7    bigint;
  v_ts8    bigint;
  v_tx1    bigint;
  v_mov6   bigint;
  v_cli8   bigint;
  v_y1     bigint;
  v_y2     bigint;
  v_tt     bigint;
  v_cli9   bigint;
  v_k1     bigint;
  v_k2     bigint;
  v_tk     bigint;
  v_cli10  bigint;
  v_n1     bigint;
  v_tn     bigint;
  v_pe     bigint;
  v_te     bigint;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'tv-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', u.suc),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_a, 'transportista', 'A', 1), (v_b, 'transportista', 'B', 1), (v_e, 'encargado', 'E', 1),
                 (v_ad, 'admin', 'AD', 1), (v_ad2, 'admin', 'AD2', 2), (v_pv, 'preventista', 'PV', 1),
                 (v_g, 'transportista', 'G', 1), (v_h, 'transportista', 'H', 1), (v_ci, 'transportista', 'I', 1),
                 (v_jj, 'transportista', 'J', 1)) AS u(id, rol, que, suc);

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag, v_tag, 'Calle TV 1', 1) RETURNING id INTO v_cli;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' 2', v_tag || ' 2', 'Calle TV 2', 1) RETURNING id INTO v_cli2;
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id)
  VALUES (1, v_tag || ' A', 'transportista', v_ad, v_a) RETURNING id INTO v_emp_a;
  -- G con ficha en la 1; H con ficha sólo en la 2; I con la ficha dada de baja.
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id)
  VALUES (1, v_tag || ' G', 'transportista', v_ad, v_g) RETURNING id INTO v_emp_g;
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id)
  VALUES (2, v_tag || ' H', 'transportista', v_ad2, v_h);
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id, activo, fecha_baja)
  VALUES (1, v_tag || ' I', 'transportista', v_ad, v_ci, false, v_hoy);
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id)
  VALUES (1, v_tag || ' J', 'transportista', v_ad, v_jj) RETURNING id INTO v_emp_j;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' 6', v_tag || ' 6', 'Calle TV 6', 1) RETURNING id INTO v_cli6;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' 7', v_tag || ' 7', 'Calle TV 7', 1) RETURNING id INTO v_cli7;
  -- R15: X1 ($ 1.000) y X2 ($ 500) del cliente 7.
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id)
  VALUES (v_cli7, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, NULL) RETURNING id INTO v_x1;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id)
  VALUES (v_cli7, v_hoy, 'asignado', 500, 0, 'pendiente', 'app', v_e, v_e, 1, NULL) RETURNING id INTO v_x2;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' 8', v_tag || ' 8', 'Calle TV 8', 1) RETURNING id INTO v_cli8;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' 9', v_tag || ' 9', 'Calle TV 9', 1) RETURNING id INTO v_cli9;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id)
  VALUES (v_cli9, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, NULL) RETURNING id INTO v_k1;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id)
  VALUES (v_cli9, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, NULL) RETURNING id INTO v_k2;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' 10', v_tag || ' 10', 'Calle TV 10', 1) RETURNING id INTO v_cli10;
  -- R17: una boleta que reparte G y cobra E (la oficina).
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, v_g) RETURNING id INTO v_pe;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' producto', 100, 100000, 1, 1) RETURNING id INTO v_prod;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' 3', v_tag || ' 3', 'Calle TV 3', 1) RETURNING id INTO v_cli3;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' 4', v_tag || ' 4', 'Calle TV 4', 1) RETURNING id INTO v_cli4;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' 5', v_tag || ' 5', 'Calle TV 5', 1) RETURNING id INTO v_cli5;
  -- Boletas sin líneas para los cobros sueltos: pm ($ 2.000, MB), pr ($ 1.000, R9), ph (H) y pi (I).
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 2000, 0, 'pendiente', 'app', v_e, v_e, 1, NULL) RETURNING id INTO v_pm;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, NULL) RETURNING id INTO v_pr;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, v_h) RETURNING id INTO v_ph;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, v_ci) RETURNING id INTO v_pi;

  -- p1 $ 20.000, p2 $ 1.000, p3 $ 7.000, p4 $ 3.000 de A; p5 $ 1.000 de B; p6 $ 1.000 de AD (cliente 1);
  -- p7, p8 $ 1.000 del cliente 2 (para el FIFO); p9 $ 1.000 de B (FP).
  FOR v_i IN 1..9 LOOP
    INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                         sucursal_id, transportista_id)
    VALUES (CASE WHEN v_i IN (7, 8) THEN v_cli2 ELSE v_cli END, v_hoy, 'asignado',
            CASE v_i WHEN 1 THEN 20000 WHEN 3 THEN 7000 WHEN 4 THEN 3000 ELSE 1000 END,
            0, 'pendiente', 'app', v_e, v_e, 1,
            CASE WHEN v_i <= 4 THEN v_a WHEN v_i IN (5, 9) THEN v_b ELSE NULL END)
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
  CREATE OR REPLACE FUNCTION pg_temp.r(p_uid uuid, p_sql text) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r_en(p_uid, 1, p_sql);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.cobro(p_ped bigint, p_monto numeric, p_forma text, p_fecha date DEFAULT NULL) RETURNS text
  LANGUAGE sql AS $f$
    -- Con su referencia: el ensayo es UNA transacción, y dos cobros de la misma transacción, cliente,
    -- quien cobró, fecha y referencia son una transferencia (en la app, cada cobro es su transacción).
    SELECT format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, %s, NULL, %L)::text',
                  p_ped, jsonb_build_array(jsonb_build_object('monto', p_monto, 'forma_pago', p_forma)),
                  COALESCE(quote_literal(p_fecha) || '::date', 'public._tablero_hoy()'), 'ref ' || p_ped);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.marcar(p_id bigint, p_res text, p_dec text DEFAULT NULL) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.marcar_transferencia(%s, %L, %L, ''ensayo TV'')::text', p_id, p_res, p_dec);
  $f$;
  -- La transferencia de un pago.
  CREATE OR REPLACE FUNCTION pg_temp.tr_de(p_ped bigint) RETURNS bigint LANGUAGE sql AS $f$
    SELECT tp.transferencia_id FROM transferencia_pagos tp JOIN pagos p ON p.id = tp.pago_id
     WHERE p.pedido_id = p_ped ORDER BY tp.transferencia_id DESC LIMIT 1;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.pagado(p_ped bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT monto_pagado::numeric(14,2) || '/' || estado_pago FROM pedidos WHERE id = p_ped;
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
    SELECT string_agg(format('%s=%s', e->>'id', e->>'violaciones'), ', ' ORDER BY e->>'id')
      FROM jsonb_array_elements(public.auditoria_integridad()->'checks') e
     WHERE (e->>'id' LIKE 'FALT-%' OR e->>'id' LIKE 'REND-%' OR e->>'id' LIKE 'PAGO-%' OR e->>'id' LIKE 'CC-%')
       AND (e->>'violaciones')::bigint <> 0;
  $f$;
  -- Una boleta con su línea, por el alta (AD), entregada y repartida por p_t (si viene).
  CREATE OR REPLACE FUNCTION pg_temp.boleta(p_adm uuid, p_cli bigint, p_prod bigint, p_cant int, p_precio numeric, p_t uuid)
  RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE
    v_res jsonb;
    v_ped bigint;
  BEGIN
    PERFORM pg_temp.como(p_adm, 1);
    PERFORM set_config('app.omitir_minimo_pedido', '1', true);
    v_res := public.crear_pedido_completo(p_cli, p_cant * p_precio, p_adm,
               jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'cantidad', p_cant, 'precio_unitario', p_precio)),
               'ensayo TV', 'efectivo', 'pendiente', public._tablero_hoy(), 'ZZ');
    PERFORM set_config('app.omitir_minimo_pedido', '', true);
    PERFORM pg_temp.como(NULL, NULL);
    IF NOT COALESCE((v_res->>'success')::boolean, false) THEN
      RAISE EXCEPTION 'no se pudo crear la boleta: %', v_res;
    END IF;
    v_ped := (v_res->>'pedido_id')::bigint;
    IF p_t IS NOT NULL THEN
      -- Entregada mañana: la caja de la sucursal de hoy se cierra en el ensayo (RC) y la salvedad mira esa
      -- caja (_pedido_en_caja_cerrada).
      UPDATE pedidos SET estado = 'entregado', transportista_id = p_t, fecha_entrega = now() + interval '1 day' WHERE id = v_ped;
    END IF;
    RETURN v_ped;
  END $f$;
  -- Una salvedad «el cliente rechaza» de p_cant unidades de la primera línea, como AD.
  CREATE OR REPLACE FUNCTION pg_temp.salvedad(p_adm uuid, p_ped bigint, p_cant int) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE
    v_res jsonb;
  BEGIN
    PERFORM pg_temp.como(p_adm, 1);
    v_res := public.registrar_salvedad(p_ped, (SELECT min(id) FROM public.pedido_items WHERE pedido_id = p_ped),
                                       p_cant, 'cliente_rechaza', 'ensayo TV', NULL, true, NULL);
    PERFORM pg_temp.como(NULL, NULL);
    IF NOT COALESCE((v_res->>'success')::boolean, false) THEN
      RAISE EXCEPTION 'la salvedad no entró: %', v_res;
    END IF;
    RETURN (v_res->>'salvedad_id')::bigint;
  END $f$;
  -- Corre p_sql (que devuelve un texto) y lo devuelve.
  CREATE OR REPLACE FUNCTION pg_temp.correr(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    EXECUTE p_sql INTO v;
    RETURN COALESCE(v, '<nada>');
  END $f$;
  -- Lo mismo con un mutante armado, y se deshace: el resultado tiene que ser otro que sin el mutante.
  CREATE OR REPLACE FUNCTION pg_temp.bajo_mutante(p_f text, p_de text, p_a text, p_sql text, p_veces int DEFAULT 1)
  RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    BEGIN
      PERFORM pg_temp.mutar(p_f, p_de, p_a, p_veces);
    EXCEPTION WHEN OTHERS THEN
      RETURN 'NO SE ARMÓ ' || SQLERRM;
    END;
    BEGIN
      v := pg_temp.correr(p_sql);
      RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v;
    EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v := SQLERRM;
              WHEN OTHERS THEN v := 'ERROR ' || SQLERRM;
    END;
    -- Deshace el mutante (el bloque de arriba sólo deshizo lo que corrió).
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MV', MESSAGE = v;
  EXCEPTION WHEN SQLSTATE 'ZZ0MV' THEN
    RETURN SQLERRM;
  END $f$;
  -- Lo que le debe un empleado por movimientos (negativo = debe).
  -- R10 corre al confirmar (constraint trigger diferido): se dispara antes de sumar, como un COMMIT.
  CREATE OR REPLACE FUNCTION pg_temp.confirmar() RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    SET CONSTRAINTS ALL IMMEDIATE;
    SET CONSTRAINTS ALL DEFERRED;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.cuenta(p_emp bigint) RETURNS numeric LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM pg_temp.confirmar();
    RETURN (SELECT COALESCE(sum(monto), 0)::numeric(14,2) FROM empleado_movimientos WHERE empleado_id = p_emp);
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.sin_ajustar(p_t bigint) RETURNS text LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM pg_temp.confirmar();
    RETURN COALESCE((SELECT cargo_sin_ajustar::text FROM transferencias_verificacion WHERE id = p_t), '<nada>');
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.vivo(p_t bigint) RETURNS numeric LANGUAGE sql AS $f$
    SELECT COALESCE(sum(monto), 0)::numeric(14,2) FROM public._transferencia_pagos_vivos(p_t);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.cobro_de(p_ped bigint, p_monto numeric, p_ref text) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy(), NULL, %L)::text',
                  p_ped, jsonb_build_array(jsonb_build_object('monto', p_monto, 'forma_pago', 'transferencia')), p_ref);
  $f$;
  -- Lecturas VOLÁTILES para después de pg_temp.r() en la misma sentencia: una subconsulta suelta usa la
  -- foto de la sentencia y no ve lo que r() escribió.
  CREATE OR REPLACE FUNCTION pg_temp.n_tr(p_ped bigint) RETURNS bigint LANGUAGE sql VOLATILE AS $f$
    SELECT count(DISTINCT tp.transferencia_id) FROM transferencia_pagos tp JOIN pagos p ON p.id = tp.pago_id WHERE p.pedido_id = p_ped;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.n_tv(p_cli bigint) RETURNS bigint LANGUAGE sql VOLATILE AS $f$
    SELECT count(*) FROM transferencias_verificacion WHERE cliente_id = p_cli;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.suelto(p_cli bigint) RETURNS text LANGUAGE sql VOLATILE AS $f$
    SELECT COALESCE(sum(monto)::numeric(14,2)::text, '0') FROM pagos WHERE cliente_id = p_cli AND pedido_id IS NULL;
  $f$;
  -- La marca de R10 sobre una transferencia, y su ajuste al confirmar (que la limpia).
  CREATE OR REPLACE FUNCTION pg_temp.marca_revisar(p_t bigint) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    UPDATE transferencias_verificacion SET cargo_revisar = true WHERE id = p_t;
    PERFORM pg_temp.confirmar();
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.total_pagos(p_cli bigint) RETURNS text LANGUAGE plpgsql VOLATILE AS $f$
  BEGIN
    RETURN COALESCE((SELECT sum(monto)::numeric(14,2)::text FROM pagos WHERE cliente_id = p_cli), '0');
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.vinculado(p_pago bigint) RETURNS boolean LANGUAGE sql VOLATILE AS $f$
    SELECT EXISTS (SELECT 1 FROM transferencia_pagos WHERE pago_id = p_pago);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.nota_cargo(p_t bigint) RETURNS text LANGUAGE sql VOLATILE AS $f$
    SELECT COALESCE((SELECT m.observacion FROM empleado_movimientos m JOIN transferencias_verificacion t ON t.movimiento_id = m.id
                      WHERE t.id = p_t), '<sin cargo>');
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.aent(p_t uuid) RETURNS numeric LANGUAGE plpgsql VOLATILE AS $f$
  BEGIN
    RETURN public._rendicion_efectivo_a_entregar(1, p_t, public._tablero_hoy());
  END $f$;
  -- La consulta (como alguien de la oficina) de si la transferencia está en la lista de pendientes.
  CREATE OR REPLACE FUNCTION pg_temp.sql_en_lista(p_t bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(public.transferencias_a_verificar()->''items'') i '
                  || 'WHERE (i->>''id'')::bigint = %s)::text', p_t);
  $f$;
  v_aud0 := pg_temp.aud();

  -- Boletas con líneas (por el alta): S1, S2 y S4 del cliente 3 y S3, S5 del cliente 5, de G y entregadas;
  -- Q1 del cliente 4. $ 1.000 cada una (10 × $ 100).
  v_s1 := pg_temp.boleta(v_ad, v_cli3, v_prod, 10, 100, v_g);
  v_s2 := pg_temp.boleta(v_ad, v_cli3, v_prod, 10, 100, v_g);
  v_s4 := pg_temp.boleta(v_ad, v_cli3, v_prod, 10, 100, v_g);
  v_s3 := pg_temp.boleta(v_ad, v_cli5, v_prod, 10, 100, v_g);
  v_s5 := pg_temp.boleta(v_ad, v_cli5, v_prod, 10, 100, v_g);
  v_q1 := pg_temp.boleta(v_ad, v_cli4, v_prod, 10, 100, NULL);
  v_s6 := pg_temp.boleta(v_ad, v_cli3, v_prod, 10, 100, v_g);
  v_s7 := pg_temp.boleta(v_ad, v_cli6, v_prod, 10, 100, v_g);
  v_s8 := pg_temp.boleta(v_ad, v_cli3, v_prod, 10, 100, v_jj);
  v_y1 := pg_temp.boleta(v_ad, v_cli8, v_prod, 10, 100, v_g);
  v_y2 := pg_temp.boleta(v_ad, v_cli8, v_prod, 10, 100, v_g);
  v_n1 := pg_temp.boleta(v_ad, v_cli10, v_prod, 20, 100, v_g);

  -- ------------------------------------------------------------------- NA ---
  v_txt := pg_temp.r(v_a, pg_temp.cobro(v_p[1], 20000, 'transferencia'));
  IF v_txt NOT LIKE 'PASA%' THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · NA · el cobro por transferencia no entró: ' || v_txt;
  END IF;
  -- M5 · sin mirar la forma, el efectivo nace a verificar.
  BEGIN
    PERFORM pg_temp.mutar('public._transferencia_a_verificar()',
                          'IF NEW.forma_pago IS DISTINCT FROM ''transferencia''', 'IF false');
    v_txt := pg_temp.r(v_a, pg_temp.cobro(v_p[2], 1000, 'efectivo'));
    v_txt := CASE WHEN pg_temp.tr_de(v_p[2]) IS NOT NULL THEN 'muerde' ELSE 'PASA igual: ' || v_txt END;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M5 · NA no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_a, pg_temp.cobro(v_p[2], 1000, 'efectivo'));
  IF v_txt NOT LIKE 'PASA%' THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · NA · el cobro en efectivo no entró: ' || v_txt;
  END IF;
  v_t1 := pg_temp.tr_de(v_p[1]);
  IF v_t1 IS NULL
     OR NOT EXISTS (SELECT 1 FROM transferencias_verificacion WHERE id = v_t1 AND estado = 'a_verificar' AND monto = 20000
                     AND cobrado_por = v_a AND fecha = v_hoy AND cliente_id = v_cli)
     OR (SELECT count(*) FROM transferencia_pagos WHERE transferencia_id = v_t1) <> 1 THEN
    v_fallas := v_fallas || ('NA · la transferencia de p1 no nació a verificar: ' || COALESCE(v_t1::text, 'sin fila'));
  END IF;
  IF pg_temp.tr_de(v_p[2]) IS NOT NULL THEN
    v_fallas := v_fallas || 'NA · el cobro en efectivo nació a verificar'::text;
  END IF;

  -- Los otros cobros de A, antes de cerrar su rendición.
  v_txt := pg_temp.r(v_a, pg_temp.cobro(v_p[3], 7000, 'transferencia'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('CH · el cobro de p3: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_a, pg_temp.cobro(v_p[4], 3000, 'transferencia'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('CR · el cobro de p4: ' || v_txt); END IF;
  v_t3 := pg_temp.tr_de(v_p[3]);
  v_t4 := pg_temp.tr_de(v_p[4]);
  IF v_t3 IS NULL OR v_t4 IS NULL OR v_t3 = v_t4 OR v_t3 = v_t1 THEN
    v_fallas := v_fallas || format('NA · dos cobros separados de A no son dos transferencias (%s, %s)', v_t3, v_t4);
  END IF;

  -- ------------------------------------------------------------------- GR ---
  SELECT saldo_cuenta INTO v_saldo0 FROM clientes WHERE id = v_cli2;
  v_txt := format('SELECT public.registrar_pago_cliente_fifo(p_cliente_id => %s, p_monto => 2500, p_forma_pago => ''transferencia'', '
                  || 'p_fecha => public._tablero_hoy(), p_referencia => ''op 123'')::text', v_cli2);
  -- M1 · sin agrupar por transacción, el FIFO deja más de una.
  BEGIN
    PERFORM pg_temp.mutar('public._transferencia_a_verificar()',
                          'WHERE t.txid = txid_current() AND', 'WHERE false AND');
    PERFORM pg_temp.r(v_ad, v_txt);
    v_i := (SELECT count(DISTINCT tp.transferencia_id) FROM transferencia_pagos tp JOIN pagos p ON p.id = tp.pago_id
             WHERE p.cliente_id = v_cli2);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = CASE WHEN v_i > 1 THEN 'muerde' ELSE 'PASA igual: ' || v_i END;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M1 · GR no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pago_cliente_fifo(p_cliente_id => %s, p_monto => 2500, '
                                  || 'p_forma_pago => ''transferencia'', p_fecha => public._tablero_hoy(), p_referencia => ''op 123'')::text', v_cli2));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('GR · el FIFO no entró: ' || v_txt); END IF;
  SELECT min(tp.transferencia_id), count(DISTINCT tp.transferencia_id) INTO v_tf, v_i
    FROM transferencia_pagos tp JOIN pagos p ON p.id = tp.pago_id WHERE p.cliente_id = v_cli2;
  IF v_i <> 1 OR (SELECT monto FROM transferencias_verificacion WHERE id = v_tf) IS DISTINCT FROM 2500.00
     OR (SELECT count(*) FROM transferencia_pagos WHERE transferencia_id = v_tf) <> 3
     OR (SELECT referencia FROM transferencias_verificacion WHERE id = v_tf) IS DISTINCT FROM 'op 123'
     OR pg_temp.pagado(v_p[7]) <> '1000.00/pagado' THEN
    v_fallas := v_fallas || format('GR · el FIFO no es una transferencia de $ 2.500 con 3 pagos (%s filas; %s)', v_i, pg_temp.pagado(v_p[7]));
  END IF;

  -- ------------------------------------------------------------------- PZ ---
  -- Arreglo 1: una boleta nueva del cliente 2 absorbe al nacer $ 400 de lo suelto: un pedazo de la transferencia.
  v_bz := pg_temp.boleta(v_ad, v_cli2, v_prod, 4, 100, NULL);
  IF pg_temp.pagado(v_bz) <> '400.00/pagado'
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_bz AND pago_origen_id IS NOT NULL AND forma_pago = 'transferencia')
     OR pg_temp.vivo(v_tf) <> 2500 THEN
    v_fallas := v_fallas || format('PZ · la boleta B no se llevó lo suelto como un pedazo (%s; vivo %s)', pg_temp.pagado(v_bz), pg_temp.vivo(v_tf));
  END IF;

  -- ------------------------------------------------------------------- RC ---
  v_txt := pg_temp.r(v_e, format('SELECT public.confirmar_rendicion(public._tablero_hoy(), %L::uuid, ''confirmada'', %L::jsonb, ''ensayo TV'')::text',
                                 v_a, '{"vistos": [], "efectivo_contado": 1000}'));
  IF v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_a AND fecha = v_hoy AND estado = 'confirmada') THEN
    v_fallas := v_fallas || ('RC · la rendición de A no cerró confirmada con $ 1.000 contados: ' || v_txt);
  END IF;
  v_aent := public._rendicion_efectivo_a_entregar(1, v_a, v_hoy);
  SELECT count(*) INTO v_foto FROM rendicion_pagos_confirmados f JOIN rendiciones_control rc ON rc.id = f.rendicion_id
   WHERE rc.transportista_id = v_a AND rc.fecha = v_hoy;
  IF v_aent IS DISTINCT FROM 1000.00 OR v_foto <> 4 THEN
    v_fallas := v_fallas || format('RC · a entregar %s (esperaba 1000) y foto de %s pagos (esperaba 4)', v_aent, v_foto);
  END IF;

  -- ------------------------------------------------------------------- LI ---
  v_txt := pg_temp.r(v_e, 'SELECT public.transferencias_a_verificar()::text');
  v_j := CASE WHEN v_txt LIKE 'PASA%' THEN substr(v_txt, 6)::jsonb END;
  IF v_j IS NULL
     OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_j->'items') i
                     WHERE (i->>'id')::bigint = v_t1 AND (i->>'dias')::int = 0 AND NOT (i->>'vencida')::boolean
                       AND (i->>'monto_vivo')::numeric = 20000 AND i->>'cobrado_por_nombre' = v_tag || ' A'
                       AND i->>'cliente_nombre' = v_tag AND i->'pedidos' = jsonb_build_array(v_p[1])) THEN
    v_fallas := v_fallas || ('LI · E no ve la transferencia de p1 como corresponde: ' || left(v_txt, 400));
  END IF;
  v_txt := pg_temp.r(v_a, 'SELECT public.transferencias_a_verificar()::text');
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('LI · el chofer ve la lista: ' || left(v_txt, 120)); END IF;
  v_txt := pg_temp.r(v_pv, 'SELECT public.transferencias_a_verificar()::text');
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('LI · el preventista ve la lista: ' || left(v_txt, 120)); END IF;
  v_txt := pg_temp.r_en(v_ad2, 2, 'SELECT public.transferencias_a_verificar(true)::text');
  IF v_txt NOT LIKE 'PASA%' OR v_txt LIKE '%"id": ' || v_t1 || ',%' THEN
    v_fallas := v_fallas || ('LI · el admin de la 2 ve lo de la 1: ' || left(v_txt, 200));
  END IF;
  v_txt := pg_temp.r(v_ad2, pg_temp.marcar(v_t1, 'entro'));
  IF v_txt LIKE 'PASA%' THEN v_fallas := v_fallas || ('LI · el admin de la 2 marca una de la 1: ' || v_txt); END IF;

  -- ------------------------------------------------------------------- AV ---
  v_txt := pg_temp.r(v_ad, pg_temp.cobro(v_p[6], 1000, 'transferencia', v_hoy - 3));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('AV · el cobro de hace 3 días: ' || v_txt); END IF;
  v_tv := pg_temp.tr_de(v_p[6]);
  v_txt := pg_temp.r(v_ad, 'SELECT public.actualizar_dias_aviso_transferencia(3)::text');
  IF v_txt <> 'PASA 3' THEN v_fallas := v_fallas || ('AV · AD no fija X = 3: ' || v_txt); END IF;
  v_txt := 'SELECT (i->>''vencida'') || ''/'' || (l->>''dias_aviso'') FROM (SELECT public.transferencias_a_verificar() l) x, '
           || format('jsonb_array_elements(l->''items'') i WHERE (i->>''id'')::bigint = %s', v_tv);
  IF pg_temp.r(v_e, v_txt) IS DISTINCT FROM 'PASA true/3' THEN
    v_fallas := v_fallas || ('AV · con X = 3 el cobro de hace 3 días no vence: ' || pg_temp.r(v_e, v_txt));
  END IF;
  -- M4 · con «>» no vence.
  BEGIN
    PERFORM pg_temp.mutar('public.transferencias_a_verificar(boolean)', 'f.dias >= v_dias', 'f.dias > v_dias', 2);
    v_j := to_jsonb(pg_temp.r(v_e, v_txt));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = CASE WHEN v_j #>> '{}' = 'PASA false/3' THEN 'muerde' ELSE 'PASA igual: ' || (v_j #>> '{}') END;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_j := to_jsonb(SQLERRM);
            WHEN OTHERS THEN v_j := to_jsonb('el mutante no se armó: ' || SQLERRM);
  END;
  IF v_j #>> '{}' <> 'muerde' THEN v_fallas := v_fallas || ('M4 · AV no muerde: ' || (v_j #>> '{}')); END IF;
  v_txt := pg_temp.r(v_e, 'SELECT public.actualizar_dias_aviso_transferencia(5)::text');
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('AV · el encargado cambia X: ' || v_txt); END IF;
  FOR v_i IN SELECT unnest(ARRAY[0, 61]) LOOP
    v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_dias_aviso_transferencia(%s)::text', v_i));
    IF v_txt !~ '^22023 Los días del aviso' THEN v_fallas := v_fallas || format('AV · X = %s: %s', v_i, v_txt); END IF;
  END LOOP;
  v_txt := pg_temp.r(v_ad, 'SELECT public.actualizar_dias_aviso_transferencia(5)::text');
  v_txt := 'SELECT (i->>''vencida'') || ''/'' || (l->>''dias_aviso'') FROM (SELECT public.transferencias_a_verificar() l) x, '
           || format('jsonb_array_elements(l->''items'') i WHERE (i->>''id'')::bigint = %s', v_tv);
  IF pg_temp.r(v_e, v_txt) IS DISTINCT FROM 'PASA false/5' THEN
    v_fallas := v_fallas || ('AV · con X = 5 el cobro de hace 3 días vence: ' || pg_temp.r(v_e, v_txt));
  END IF;
  v_txt := pg_temp.r(v_e, 'SELECT dias_aviso_transferencia::text FROM public.politica_comercial_reservada()');
  IF v_txt <> 'PASA 5' THEN v_fallas := v_fallas || ('AV · la política reservada no da X a la oficina: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_pv, 'SELECT count(*)::text FROM public.politica_comercial_reservada()');
  IF v_txt <> 'PASA 0' THEN v_fallas := v_fallas || ('AV · el preventista lee la política reservada: ' || v_txt); END IF;

  -- ------------------------------------------------------------------- EN ---
  v_txt := pg_temp.r(v_e, pg_temp.marcar(v_t1, 'entro'));
  IF v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM transferencias_verificacion WHERE id = v_t1 AND estado = 'entro' AND verificada_por = v_e) THEN
    v_fallas := v_fallas || ('EN · E no marcó «Entró»: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.marcar(v_t1, 'entro'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('EN · repetir «Entró» falla: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_t1, 'no_entro', 'cliente'));
  IF v_txt !~ '^22023 Esta transferencia ya se marcó «Entró»' THEN
    v_fallas := v_fallas || ('EN · una que entró se marca «No entró»: ' || v_txt);
  END IF;
  IF pg_temp.r(v_e, format('SELECT count(*)::text FROM jsonb_array_elements(public.transferencias_a_verificar()->''items'') i '
                           || 'WHERE (i->>''id'')::bigint = %s', v_t1)) <> 'PASA 0' THEN
    v_fallas := v_fallas || 'EN · la que entró sigue entre las pendientes'::text;
  END IF;

  -- ------------------------------------------------------------------- NE ---
  v_txt := pg_temp.r(v_e, pg_temp.marcar(v_tf, 'no_entro'));
  IF v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM transferencias_verificacion WHERE id = v_tf AND estado = 'no_entro' AND decision IS NULL AND no_entro_por = v_e) THEN
    v_fallas := v_fallas || ('NE · E no marcó «No entró» sin elegir: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.marcar(v_tf, 'no_entro', 'cliente'));
  IF v_txt !~ '^42501 Quién debe una transferencia que no entró lo decide un admin' THEN
    v_fallas := v_fallas || ('NE · E decide quién la debe: ' || v_txt);
  END IF;
  -- M2 · sin el freno del admin, E decide.
  BEGIN
    PERFORM pg_temp.mutar('public.marcar_transferencia(bigint,text,text,text)',
                          'IF p_decision IS NOT NULL AND NOT public.es_admin() THEN', 'IF false THEN');
    v_txt := pg_temp.r(v_e, pg_temp.marcar(v_tf, 'no_entro', 'cliente'));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = CASE WHEN v_txt LIKE 'PASA%' THEN 'muerde' ELSE 'no pasa: ' || v_txt END;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M2 · NE no muerde: ' || v_txt); END IF;
  -- D5 (R5): el encargado no pasa a «Entró» una «No entró».
  v_sql := format('SELECT pg_temp.r(%L, %L)', v_e, pg_temp.marcar(v_tf, 'entro'));
  v_mu := pg_temp.bajo_mutante('public.marcar_transferencia(bigint,text,text,text)',
                               'IF v_t.estado = ''no_entro'' AND NOT public.es_admin() THEN', 'IF false THEN', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real !~ '^42501 Ya se marcó «No entró»: la corrige un admin' THEN v_fallas := v_fallas || ('D5 · E pasa a Entró una No entró: ' || v_real); END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M19 · D5 no muerde: ' || v_mu); END IF;
  -- M3 · sin el borrado, la boleta sigue cobrada.
  BEGIN
    PERFORM pg_temp.mutar('public.marcar_transferencia(bigint,text,text,text)',
                          'DELETE FROM pagos p WHERE p.id = ANY', 'PERFORM 1 FROM pagos p WHERE p.id = ANY');
    v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_tf, 'no_entro', 'cliente'));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = CASE WHEN pg_temp.pagado(v_p[7]) = '1000.00/pagado' THEN 'muerde' ELSE 'PASA igual: ' || v_txt END;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M3 · NE no muerde: ' || v_txt); END IF;
  -- M7 · sin los pedazos en la plata viva, la boleta B queda cobrada con plata que no entró.
  v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || pg_temp.pagado(%s)', v_ad, pg_temp.marcar(v_tf, 'no_entro', 'cliente'), v_bz);
  v_mu := pg_temp.bajo_mutante('public._transferencia_pagos_vivos(bigint)',
                               E'\n          OR p.pago_origen_id = ANY (ARRAY(SELECT tp.pago_id FROM transferencia_pagos tp WHERE tp.transferencia_id = p_transferencia_id))',
                               '', v_sql);
  v_txt := pg_temp.correr(v_sql);
  IF v_mu IS NOT DISTINCT FROM v_txt OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M7 · PZ no muerde: ' || v_mu); END IF;
  IF v_txt NOT LIKE 'PASA%|0.00/pendiente'
     OR pg_temp.pagado(v_p[7]) <> '0.00/pendiente' OR pg_temp.pagado(v_p[8]) <> '0.00/pendiente'
     OR EXISTS (SELECT 1 FROM pagos WHERE cliente_id = v_cli2)
     OR (SELECT jsonb_array_length(pagos_anulados) FROM transferencias_verificacion WHERE id = v_tf AND decision = 'cliente'
           AND decidida_por = v_ad) IS DISTINCT FROM 4
     OR (SELECT saldo_cuenta FROM clientes WHERE id = v_cli2) IS DISTINCT FROM v_saldo0 + 400 THEN
    v_fallas := v_fallas || format('NE · «la debe el cliente» no devolvió la deuda (%s; %s / %s; saldo %s)', v_txt,
                                   pg_temp.pagado(v_p[7]), pg_temp.pagado(v_p[8]), (SELECT saldo_cuenta FROM clientes WHERE id = v_cli2));
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_tf, 'no_entro', 'chofer'));
  IF v_txt !~ '^22023 Ya se decidió' THEN v_fallas := v_fallas || ('NE · se decide dos veces: ' || v_txt); END IF;

  -- ------------------------------------------------------------------- CH ---
  -- M20 · con el signo al revés, el ajuste le daría plata a A.
  v_sql := format('SELECT pg_temp.r(%L, %L)', v_ad, pg_temp.marcar(v_t3, 'no_entro', 'chofer'));
  v_mu := pg_temp.bajo_mutante('public.marcar_transferencia(bigint,text,text,text)', '''ajuste'', -v_vivo,', '''ajuste'', v_vivo,',
                               v_sql || format(' || ''|'' || pg_temp.cuenta(%s)', v_emp_a));
  v_txt := pg_temp.correr(v_sql);
  IF v_mu NOT LIKE '%|7000.00' THEN v_fallas := v_fallas || ('M20 · el signo no muerde: ' || v_mu); END IF;
  IF v_txt NOT LIKE 'PASA%'
     OR NOT EXISTS (SELECT 1 FROM transferencias_verificacion t JOIN empleado_movimientos m ON m.id = t.movimiento_id
                     WHERE t.id = v_t3 AND t.decision = 'chofer' AND m.empleado_id = v_emp_a AND m.tipo = 'ajuste'
                       AND m.monto = -7000
                       AND m.observacion LIKE format('Transferencia que no entró (#%s): $ 7.000,00 cobrados el %s, boleta #%s (rendición del %s)',
                                                     v_t3, to_char(v_hoy, 'DD/MM/YYYY'), v_p[3], to_char(v_hoy, 'DD/MM/YYYY')) || '%')
     OR pg_temp.pagado(v_p[3]) <> '7000.00/pagado'
     OR public._rendicion_efectivo_a_entregar(1, v_a, v_hoy) IS DISTINCT FROM v_aent THEN
    v_fallas := v_fallas || format('CH · «la debe quien cobró» (%s; %s; a entregar %s; nota %s)', v_txt, pg_temp.pagado(v_p[3]),
                                   public._rendicion_efectivo_a_entregar(1, v_a, v_hoy), pg_temp.nota_cargo(v_t3));
  END IF;
  v_txt := pg_temp.r(v_b, pg_temp.cobro(v_p[5], 1000, 'transferencia'));
  v_tb := pg_temp.tr_de(v_p[5]);
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_tb, 'no_entro', 'chofer'));
  IF v_txt !~ '^22023 Quien cobró \(.*\) no tiene ficha de empleado activa: dalo de alta en Personal'
     OR NOT EXISTS (SELECT 1 FROM transferencias_verificacion WHERE id = v_tb AND estado = 'a_verificar') THEN
    v_fallas := v_fallas || ('CH · a B sin ficha se le carga: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- CR ---
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_t4, 'no_entro', 'cliente'));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.pagado(v_p[4]) <> '0.00/pendiente'
     OR (SELECT count(*) FROM rendicion_pagos_confirmados f JOIN rendiciones_control rc ON rc.id = f.rendicion_id
          WHERE rc.transportista_id = v_a AND rc.fecha = v_hoy) <> v_foto
     OR public._rendicion_efectivo_a_entregar(1, v_a, v_hoy) IS DISTINCT FROM v_aent THEN
    v_fallas := v_fallas || format('CR · «la debe el cliente» con la rendición confirmada (%s; %s)', v_txt, pg_temp.pagado(v_p[4]));
  END IF;

  -- ------------------------------------------------------------------- FP ---
  v_txt := pg_temp.r(v_b, pg_temp.cobro(v_p[9], 1000, 'efectivo'));
  SELECT id INTO v_pago FROM pagos WHERE pedido_id = v_p[9] AND forma_pago = 'efectivo';
  v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''transferencia'')::text', v_pago));
  IF v_txt NOT LIKE 'PASA%' OR NOT EXISTS (SELECT 1 FROM transferencia_pagos tp JOIN transferencias_verificacion t ON t.id = tp.transferencia_id
                                             WHERE tp.pago_id = v_pago AND t.estado = 'a_verificar' AND t.monto = 1000) THEN
    v_fallas := v_fallas || ('FP · el cobro pasado a transferencia no nació a verificar: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''efectivo'')::text', v_pago));
  IF v_txt NOT LIKE 'PASA%' OR EXISTS (SELECT 1 FROM transferencia_pagos WHERE pago_id = v_pago) THEN
    v_fallas := v_fallas || ('FP · el cobro vuelto a efectivo sigue a verificar: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- RV ---
  -- «La debe el cliente» no cambia la rendición (abierta) de quien cobró: la de B sigue en lo suyo.
  v_x := public._rendicion_efectivo_a_entregar(1, v_b, v_hoy);
  v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || pg_temp.aent(%L)',
                  v_ad, pg_temp.marcar(v_tb, 'no_entro', 'cliente'), v_b);
  v_mu := pg_temp.bajo_mutante('public.marcar_transferencia(bigint,text,text,text)',
                               'DELETE FROM pagos p WHERE p.id = ANY (v_pagos);',
                               'UPDATE pagos p SET forma_pago = ''efectivo'' WHERE p.id = ANY (v_pagos);', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real NOT LIKE 'PASA%' OR public._rendicion_efectivo_a_entregar(1, v_b, v_hoy) IS DISTINCT FROM v_x THEN
    v_fallas := v_fallas || format('RV · «la debe el cliente» cambió la rendición de B (%s; %s → %s)', v_real, v_x,
                                   public._rendicion_efectivo_a_entregar(1, v_b, v_hoy));
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M22 · RV no muerde: ' || v_mu); END IF;

  -- ------------------------------------------------------------------- MB ---
  -- R11 (arreglo 3): dos renglones de transferencia de la misma boleta en un cobro son dos transferencias.
  v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || pg_temp.n_tr(%s)',
                  v_ad, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy())::text', v_pm,
                               '[{"monto": 1000, "forma_pago": "transferencia"}, {"monto": 1000, "forma_pago": "transferencia"}]'),
                  v_pm);
  v_mu := pg_temp.bajo_mutante('public._transferencia_a_verificar()', 'AND (NEW.pedido_id IS NULL', 'AND (true', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real NOT LIKE 'PASA%|2' THEN v_fallas := v_fallas || ('MB · dos renglones de una boleta no son dos transferencias: ' || v_real); END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M6 · MB no muerde: ' || v_mu); END IF;

  -- ------------------------------------------------------------------- R8 ---
  -- Lo que registró un admin (la de p6, AD) sólo lo puede deber el cliente.
  v_sql := format('SELECT pg_temp.r(%L, %L)', v_ad, pg_temp.marcar(v_tv, 'no_entro', 'chofer'));
  v_mu := pg_temp.bajo_mutante('public.marcar_transferencia(bigint,text,text,text)',
                               'WHERE pe.id = v_deudor AND pe.rol = ''admin'') THEN',
                               'WHERE false) THEN', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real !~ '^22023 Este cobro lo registró un admin: si no entró, la debe el cliente' THEN
    v_fallas := v_fallas || ('R8 · lo registrado por un admin se le carga a alguien: ' || v_real);
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M23 · R8 no muerde: ' || v_mu); END IF;

  -- ------------------------------------------------------------------- R9 ---
  -- E cobra por transferencia una boleta: no la marca él (ni Entró ni No entró); AD sí.
  v_txt := pg_temp.r(v_e, pg_temp.cobro_de(v_pr, 1000, 'ref R9'));
  v_tr := pg_temp.tr_de(v_pr);
  IF v_tr IS NULL OR (SELECT registrado_por FROM transferencias_verificacion WHERE id = v_tr) IS DISTINCT FROM v_e THEN
    v_fallas := v_fallas || ('R9 · el cobro de E no quedó registrado por E: ' || v_txt);
  END IF;
  v_sql := format('SELECT pg_temp.r(%L, %L)', v_e, pg_temp.marcar(v_tr, 'entro'));
  v_mu := pg_temp.bajo_mutante('public.marcar_transferencia(bigint,text,text,text)',
                               'IF NOT public.es_admin() AND v_deudor IS NOT DISTINCT FROM auth.uid() THEN',
                               'IF false THEN', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real !~ '^42501 Esta transferencia la cobraste vos' THEN v_fallas := v_fallas || ('R9 · E marca lo que cobró: ' || v_real); END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M24 · R9 no muerde: ' || v_mu); END IF;
  v_txt := pg_temp.r(v_e, pg_temp.marcar(v_tr, 'no_entro'));
  IF v_txt !~ '^42501 Esta transferencia la cobraste vos' THEN v_fallas := v_fallas || ('R9 · E marca «No entró» lo que cobró: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_tr, 'entro'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('R9 · AD no marca lo que cobró E: ' || v_txt); END IF;

  -- ------------------------------------------------------------------- SA ---
  -- Arreglos 2, 4 y 5: G cobra S1 ($ 1.000) por transferencia; una salvedad de toda la boleta borra el
  -- pago: la transferencia queda sin plata viva, sale de la lista y «la debe el cliente» se rechaza.
  -- Anularla repone el cobro en ESA transferencia (no nace otra).
  v_txt := pg_temp.r(v_g, pg_temp.cobro_de(v_s1, 1000, 'ref S1'));
  v_ts1 := pg_temp.tr_de(v_s1);
  -- El ensayo es una sola transacción: la reposición se agruparía con el cobro por la transacción. Como en
  -- la app (cobro y anulación son dos transacciones), la transferencia queda de «otra».
  UPDATE transferencias_verificacion SET txid = 0 WHERE id = v_ts1;
  IF v_ts1 IS NULL THEN v_fallas := v_fallas || ('SA · el cobro de S1 no nació a verificar: ' || v_txt); END IF;
  v_salv := pg_temp.salvedad(v_ad, v_s1, 10);
  IF pg_temp.vivo(v_ts1) <> 0 OR NOT EXISTS (SELECT 1 FROM transferencias_verificacion WHERE id = v_ts1 AND estado = 'a_verificar') THEN
    v_fallas := v_fallas || format('SA · tras la salvedad la transferencia no quedó a verificar sin plata (%s)', pg_temp.vivo(v_ts1));
  END IF;
  v_sql := format('SELECT pg_temp.r(%L, %L)', v_e, pg_temp.sql_en_lista(v_ts1));
  v_mu := pg_temp.bajo_mutante('public.transferencias_a_verificar(boolean)', '(b.estado = ''a_verificar'' AND b.vivo > 0)',
                               '(b.estado = ''a_verificar'')', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real <> 'PASA false' THEN v_fallas := v_fallas || ('SA · una sin plata viva sigue en la lista: ' || v_real); END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M8 · SA (lista) no muerde: ' || v_mu); END IF;
  v_sql := format('SELECT pg_temp.r(%L, %L)', v_ad, pg_temp.marcar(v_ts1, 'no_entro', 'cliente'));
  v_mu := pg_temp.bajo_mutante('public.marcar_transferencia(bigint,text,text,text)', 'IF v_vivo <= 0 THEN', 'IF false THEN', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real !~ '^22023 De esta transferencia ya no queda nada cobrado' THEN
    v_fallas := v_fallas || ('SA · «la debe el cliente» sin plata viva: ' || v_real);
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M9 · SA (sin plata) no muerde: ' || v_mu); END IF;
  v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || pg_temp.n_tv(%s) || ''|'' || pg_temp.vivo(%s)',
                  v_ad, format('SELECT (public.anular_salvedad(%s, ''ensayo TV'')->>''success'')', v_salv), v_cli3, v_ts1);
  v_mu := pg_temp.bajo_mutante('public.anular_salvedad(bigint,text,text)',
                               'PERFORM set_config(''app.transferencia_repone'', r_rec.e->>''pago_id'', true);', 'NULL;', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real <> 'PASA true|1|1000.00' THEN
    v_fallas := v_fallas || ('SA · anular la salvedad no repuso el cobro en su transferencia: ' || v_real);
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M10 · SA (reposición) no muerde: ' || v_mu); END IF;
  IF pg_temp.r(v_e, pg_temp.sql_en_lista(v_ts1)) <> 'PASA true' THEN
    v_fallas := v_fallas || 'SA · repuesta, la transferencia no volvió a la lista'::text;
  END IF;

  -- ------------------------------------------------------------------- SC ---
  -- Regla nueva (a confirmar): la reposición de una transferencia «No entró · la debe el cliente» no se
  -- hace. AD cobra S3 y S5 del cliente 5 juntas (el masivo: una transferencia de $ 2.000); una salvedad de
  -- toda S3 borra su pago; AD marca «la debe el cliente» (se borra el de S5); anular la salvedad no le
  -- repone a S3.
  v_txt := pg_temp.r(v_ad, format('SELECT public.marcar_pagos_masivo(ARRAY[%s, %s]::bigint[], ''transferencia'', public._tablero_hoy())::text',
                                  v_s3, v_s5));
  v_ts3 := pg_temp.tr_de(v_s3);
  IF v_ts3 IS NULL OR v_ts3 IS DISTINCT FROM pg_temp.tr_de(v_s5) THEN
    v_fallas := v_fallas || format('SC · el cobro de S3 y S5 no es una transferencia (%s, %s; %s)', v_ts3, pg_temp.tr_de(v_s5), v_txt);
  END IF;
  v_salv := pg_temp.salvedad(v_ad, v_s3, 10);
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_ts3, 'no_entro', 'cliente'));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.pagado(v_s5) <> '0.00/pendiente' THEN
    v_fallas := v_fallas || format('SC · «la debe el cliente» (%s; S5 %s)', v_txt, pg_temp.pagado(v_s5));
  END IF;
  v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || pg_temp.pagado(%s)',
                  v_ad, format('SELECT (public.anular_salvedad(%s, ''ensayo TV'')->>''success'')', v_salv), v_s3);
  v_mu := pg_temp.bajo_mutante('public.anular_salvedad(bigint,text,text)',
                               'AND (tv.decision = ''cliente''', 'AND (false', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real <> 'PASA true|0.00/pendiente' THEN
    v_fallas := v_fallas || ('SC · anular la salvedad repuso un cobro que no entró: ' || v_real);
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M11 · SC no muerde: ' || v_mu); END IF;
  -- R16, la salvedad anulada ANTES: apareció la plata y vuelve la transferencia entera: S5 recibe $ 1.000 y
  -- los otros $ 1.000 (lo que la salvedad había borrado) van por FIFO a S3, que volvió a deber. Sin doble cobro.
  v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || pg_temp.pagado(%s) || ''|'' || pg_temp.pagado(%s) || ''|'' || pg_temp.total_pagos(%s)',
                  v_ad, format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció'')->>''estado''', v_ts3), v_s3, v_s5, v_cli5);
  v_mu := pg_temp.bajo_mutante('public.deshacer_no_entro_transferencia(bigint,text)', 'v_resto := v_recortado;', 'v_resto := 0;', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real <> 'PASA entro|1000.00/pagado|1000.00/pagado|2000.00' THEN
    v_fallas := v_fallas || ('R16 · (salvedad anulada antes) no volvió la transferencia entera: ' || v_real);
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M34 · R16 (entera) no muerde: ' || v_mu); END IF;
  -- R16, la salvedad anulada DESPUÉS: T1 y T2 del cliente 8 ($ 1.000 c/u) por una transferencia de $ 2.000;
  -- una salvedad total de T1 borra su cobro; «la debe el cliente»; apareció la plata: T2 pagada y $ 1.000 a
  -- favor (T1 no debe nada). Anular después la salvedad no repone los $ 1.000 otra vez: el cliente sigue con
  -- $ 2.000 cobrados.
  v_txt := pg_temp.r(v_ad, format('SELECT public.marcar_pagos_masivo(ARRAY[%s, %s]::bigint[], ''transferencia'', public._tablero_hoy())::text',
                                  v_y1, v_y2));
  v_tt := pg_temp.tr_de(v_y2);
  v_salv := pg_temp.salvedad(v_ad, v_y1, 10);
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_tt, 'no_entro', 'cliente'));
  v_txt := pg_temp.r(v_ad, format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció'')->>''estado''', v_tt));
  IF v_txt <> 'PASA entro' OR pg_temp.pagado(v_y2) <> '1000.00/pagado' OR pg_temp.suelto(v_cli8) <> '1000.00' THEN
    v_fallas := v_fallas || format('R16 · (salvedad anulada después) al aparecer la plata (%s; T2 %s; suelto %s)', v_txt,
                                   pg_temp.pagado(v_y2), pg_temp.suelto(v_cli8));
  END IF;
  v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || pg_temp.pagado(%s) || ''|'' || pg_temp.total_pagos(%s)',
                  v_ad, format('SELECT (public.anular_salvedad(%s, ''ensayo TV'')->>''success'')', v_salv), v_y1, v_cli8);
  v_mu := pg_temp.bajo_mutante('public.anular_salvedad(bigint,text,text)', 'OR (tv.decision_revertida = ''cliente''', 'OR (false', v_sql);
  v_txt := pg_temp.bajo_mutante('public.anular_salvedad(bigint,text,text)',
                                'PERFORM public._aplicar_credito_pagos(v_tv_cliente, v_sucursal, v_tv_sueltos);', 'NULL;', v_sql);
  v_real := pg_temp.correr(v_sql);
  -- El mismo estado final que con la salvedad anulada antes (S3/S5): las dos pagadas, $ 2.000 cobrados, nada suelto.
  IF v_real <> 'PASA true|1000.00/pagado|2000.00' OR pg_temp.suelto(v_cli8) <> '0' THEN
    v_fallas := v_fallas || format('R16 · anular la salvedad después no da lo mismo que antes (%s; suelto %s)', v_real, pg_temp.suelto(v_cli8));
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M35 · R16 (doble cobro) no muerde: ' || v_mu); END IF;
  IF v_txt IS NOT DISTINCT FROM v_real OR v_txt LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M36 · R16 (el orden) no muerde: ' || v_txt); END IF;

  -- R16 no inventa plata (cuarta tanda, 1): AD cobra K1 y K2 del cliente 9 juntas ($ 2.000) y después borra el
  -- pago de K1 por un error de carga (no es una salvedad). «La debe el cliente» y apareció la plata: K2
  -- recibe $ 1.000 y no aparecen $ 1.000 a favor que nunca existieron.
  v_txt := pg_temp.r(v_ad, format('SELECT public.marcar_pagos_masivo(ARRAY[%s, %s]::bigint[], ''transferencia'', public._tablero_hoy())::text',
                                  v_k1, v_k2));
  v_tk := pg_temp.tr_de(v_k2);
  v_txt := pg_temp.r(v_ad, format('DELETE FROM pagos WHERE pedido_id = %s RETURNING id::text', v_k1));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('R16 · el admin no borró el pago de K1: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_tk, 'no_entro', 'cliente'));
  v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || pg_temp.pagado(%s) || ''|'' || pg_temp.pagado(%s) || ''|'' || pg_temp.total_pagos(%s)', v_ad,
                  format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció'')->>''estado''', v_tk), v_k2, v_k1, v_cli9);
  v_mu := pg_temp.bajo_mutante('public.deshacer_no_entro_transferencia(bigint,text)', 'v_resto := v_recortado;',
                               'v_resto := round(v_t.monto - COALESCE((SELECT sum((e->>''monto'')::numeric) FROM jsonb_array_elements(v_t.pagos_anulados) e), 0), 2);',
                               v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real <> 'PASA entro|1000.00/pagado|0.00/pendiente|1000.00' THEN v_fallas := v_fallas || ('R16 · inventó plata: ' || v_real); END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M37 · R16 (sólo lo recortado) no muerde: ' || v_mu); END IF;

  -- R18 (caso del dueño, 02/12): AD cobra N1 ($ 2.000) por transferencia; una NC de $ 500 sobre N1. La NC no
  -- baja el cobro: nace como su propio crédito (a favor, FIFO; acá no hay otras boletas). «La debe el
  -- cliente» y apareció la plata: N1 queda pagada con los $ 2.000 y los $ 500 de la NC siguen a favor. Sumar
  -- la NC otra vez la contaría dos veces.
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy(), NULL, ''ref N1'')::text', v_n1,
                                  '[{"monto": 2000, "forma_pago": "transferencia"}]'));
  v_tn := pg_temp.tr_de(v_n1);
  v_txt := pg_temp.r(v_ad, format('SELECT (public.crear_nota_credito_venta(%s, %s, %L::jsonb, ''producto_vencido'', ''ensayo TV'', NULL)->>''success'')',
                                  v_n1, v_cli10,
                                  jsonb_build_array(jsonb_build_object('pedido_item_id', (SELECT min(id) FROM pedido_items WHERE pedido_id = v_n1),
                                                                       'cantidad', 5))));
  IF v_txt <> 'PASA true' OR pg_temp.suelto(v_cli10) <> '500.00' OR pg_temp.vivo(v_tn) <> 2000 THEN
    v_fallas := v_fallas || format('R18 · la NC de N1 (%s; suelto %s; vivo %s)', v_txt, pg_temp.suelto(v_cli10), pg_temp.vivo(v_tn));
  END IF;
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_tn, 'no_entro', 'cliente'));
  v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || pg_temp.pagado(%s) || ''|'' || pg_temp.suelto(%s)', v_ad,
                  format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció'')->>''estado''', v_tn), v_n1, v_cli10);
  v_mu := pg_temp.bajo_mutante('public.deshacer_no_entro_transferencia(bigint,text)', 'v_resto := v_recortado;',
                               'v_resto := v_recortado + COALESCE((SELECT sum(n.total) FROM notas_credito_venta n '
                               || 'WHERE n.pedido_id = ANY (COALESCE(v_pedidos, ''{}'')) AND NOT n.anulada), 0);', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real <> 'PASA entro|2000.00/pagado|500.00' THEN v_fallas := v_fallas || ('R18 · la NC y «Apareció la plata»: ' || v_real); END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M39 · R18 (la NC dos veces) no muerde: ' || v_mu); END IF;

  -- R17 (02/12): manda pagos.cobrado_por tal como se cargó. E cobra para sí una boleta que reparte G: lo que no
  -- entró es de E (sin ficha: se rechaza nombrándolo), no de G.
  v_txt := pg_temp.r(v_e, pg_temp.cobro_de(v_pe, 1000, 'ref PE'));
  v_te := pg_temp.tr_de(v_pe);
  v_sql := format('SELECT pg_temp.r(%L, %L)', v_ad, pg_temp.marcar(v_te, 'no_entro', 'chofer'));
  v_mu := pg_temp.bajo_mutante('public.marcar_transferencia(bigint,text,text,text)',
                               'v_deudor := public._transferencia_quien_debe(v_t.cobrado_por, v_t.registrado_por);',
                               'v_deudor := COALESCE((SELECT pd.transportista_id FROM pedidos pd JOIN pagos pg ON pg.pedido_id = pd.id '
                               || 'JOIN transferencia_pagos tp ON tp.pago_id = pg.id WHERE tp.transferencia_id = p_id LIMIT 1), v_t.cobrado_por);',
                               v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real !~ ('^22023 Quien cobró \(' || v_tag || ' E\) no tiene ficha de empleado activa') THEN
    v_fallas := v_fallas || ('R17 · lo que cobró E para sí se le carga a otro: ' || v_real);
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M40 · R17 no muerde: ' || v_mu); END IF;

  -- Cuarta tanda, 2: la pre-toma de «Apareció la plata» mide con lo recortado (se mira en el cuerpo: lo que
  -- toma de menos sólo se ve con dos sesiones).
  v_txt := (SELECT prosrc FROM pg_proc WHERE oid = 'public.deshacer_no_entro_transferencia(bigint,text)'::regprocedure);
  IF position('+ v_recortado' IN v_txt) = 0 OR position('+ v_recortado' IN v_txt) > position('FROM pedidos pd WHERE pd.id = ANY (v_pedidos)' IN v_txt) THEN
    v_fallas := v_fallas || 'PT · la pre-toma no cuenta lo recortado'::text;
  END IF;

  -- Ajuste final: en anular_salvedad, las rutas y los créditos (R16) se toman después de las boletas y antes de
  -- los productos, como la cancelación y la NC (se mira en el cuerpo: el 40P01 sólo se ve con dos sesiones).
  v_txt := (SELECT prosrc FROM pg_proc WHERE oid = 'public.anular_salvedad(bigint,text,text)'::regprocedure);
  IF NOT (position('PERFORM public._edicion_bloquea_boletas' IN v_txt) > 0
          AND position('PERFORM public._edicion_bloquea_boletas' IN v_txt) < position('public._credito_bloquea_rutas_y_creditos' IN v_txt)
          AND position('public._credito_bloquea_rutas_y_creditos' IN v_txt) < position('PERFORM 1 FROM productos' IN v_txt)) THEN
    v_fallas := v_fallas || 'OL · anular_salvedad no toma las rutas y los créditos antes de los productos'::text;
  END IF;

  -- Cuarta tanda, 5: un cambio sólo de cargo_revisar no se audita.
  v_i := (SELECT count(*) FROM audit_logs WHERE tabla = 'transferencias_verificacion' AND registro_id = v_t1::text);
  BEGIN
    DROP TRIGGER audit_transferencias_verificacion_upd ON public.transferencias_verificacion;
    CREATE TRIGGER audit_transferencias_verificacion_upd AFTER UPDATE ON public.transferencias_verificacion
      FOR EACH ROW EXECUTE FUNCTION public.audit_log_changes();
    PERFORM pg_temp.marca_revisar(v_t1);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU',
      MESSAGE = ((SELECT count(*) FROM audit_logs WHERE tabla = 'transferencias_verificacion' AND registro_id = v_t1::text) - v_i)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_mu := SQLERRM;
            WHEN OTHERS THEN v_mu := 'NO SE ARMÓ ' || SQLERRM;
  END;
  PERFORM pg_temp.marca_revisar(v_t1);
  v_real := ((SELECT count(*) FROM audit_logs WHERE tabla = 'transferencias_verificacion' AND registro_id = v_t1::text) - v_i)::text;
  IF v_real <> '0' THEN v_fallas := v_fallas || ('AU · la marca de R10 se audita: ' || v_real); END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M38 · AU no muerde: ' || v_mu); END IF;

  -- ------------------------------------------------------------------- SB ---
  -- R10: G cobra S2 ($ 1.000) y AD se la carga a G (−$ 1.000). Una salvedad de 3 u. baja lo cobrado a $ 700
  -- y el cargo pasa a −$ 700; anularla lo vuelve a −$ 1.000 (sin doble cargo).
  v_txt := pg_temp.r(v_g, pg_temp.cobro_de(v_s2, 1000, 'ref S2'));
  v_ts2 := pg_temp.tr_de(v_s2);
  v_x := pg_temp.cuenta(v_emp_g);
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_ts2, 'no_entro', 'chofer'));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.cuenta(v_emp_g) - v_x <> -1000 THEN
    v_fallas := v_fallas || format('SB · el cargo a G (%s; %s)', v_txt, pg_temp.cuenta(v_emp_g) - v_x);
  END IF;
  v_sql := format('SELECT pg_temp.salvedad(%L, %s, 3)::text || ''|'' || (pg_temp.cuenta(%s) - %s)', v_ad, v_s2, v_emp_g, v_x);
  v_mu := pg_temp.bajo_mutante('public._transferencia_ajustar_cargo(bigint)', 'v_delta := round(v_vivo - v_t.cargo_vivo, 2);', 'v_delta := 0;', v_sql);
  v_real := pg_temp.correr(v_sql);
  v_salv := split_part(v_real, '|', 1)::bigint;
  IF split_part(v_real, '|', 2) <> '-700.00' THEN v_fallas := v_fallas || ('SB · tras la salvedad el cargo no sigue a lo vivo: ' || v_real); END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M12 · SB no muerde: ' || v_mu); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT (public.anular_salvedad(%s, ''ensayo TV'')->>''success'')', v_salv));
  IF v_txt <> 'PASA true' OR pg_temp.cuenta(v_emp_g) - v_x <> -1000 OR pg_temp.vivo(v_ts2) <> 1000 THEN
    v_fallas := v_fallas || format('SB · anulada la salvedad el cargo no volvió a −$ 1.000 (%s; %s; vivo %s)', v_txt,
                                   pg_temp.cuenta(v_emp_g) - v_x, pg_temp.vivo(v_ts2));
  END IF;

  -- ------------------------------------------------------------------- R7 ---
  -- Apareció la plata (decisión del dueño 01/12). Sólo el admin y con motivo.
  v_txt := pg_temp.r(v_e, format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció'')::text', v_ts2));
  IF v_txt !~ '^42501 ' THEN v_fallas := v_fallas || ('R7 · el encargado deshace: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.deshacer_no_entro_transferencia(%s, ''  '')::text', v_ts2));
  IF v_txt !~ '^22023 Escribí por qué' THEN v_fallas := v_fallas || ('R7 · se deshace sin motivo: ' || v_txt); END IF;
  -- La de G: el cargo se revierte (la cuenta vuelve a como estaba).
  v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || (pg_temp.cuenta(%s) - %s)', v_ad,
                  format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció en el banco'')->>''estado''', v_ts2), v_emp_g, v_x);
  v_mu := pg_temp.bajo_mutante('public.deshacer_no_entro_transferencia(bigint,text)',
                               'AND NOT EXISTS (SELECT 1 FROM empleado_movimientos r WHERE r.revierte_id = m.id)', 'AND false', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real <> 'PASA entro|0.00'
     OR NOT EXISTS (SELECT 1 FROM transferencias_verificacion WHERE id = v_ts2 AND estado = 'entro' AND decision IS NULL
                     AND decision_revertida = 'chofer' AND revertida_por = v_ad AND revertida_motivo = 'apareció en el banco') THEN
    v_fallas := v_fallas || ('R7 · deshacer «la debe quien cobró»: ' || v_real);
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M13 · R7 (chofer) no muerde: ' || v_mu); END IF;
  -- La del cliente 2 (NE): AD le cobra antes $ 600 en efectivo a p7; al deshacer, p7 recibe sólo lo que
  -- debe ($ 400) y los $ 600 que sobran, con los $ 100 sueltos, quedan a favor ($ 700). p8 y B como eran.
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy())::text', v_p[7],
                                  '[{"monto": 600, "forma_pago": "efectivo"}]'));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('R7 · el efectivo de p7: ' || v_txt); END IF;
  v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || pg_temp.pagado(%s) || ''|'' || pg_temp.pagado(%s) || ''|'' || pg_temp.pagado(%s) '
                  || '|| ''|'' || pg_temp.suelto(%s)',
                  v_ad, format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció'')->>''estado''', v_tf),
                  v_p[7], v_p[8], v_bz, v_cli2);
  v_txt := pg_temp.bajo_mutante('public.deshacer_no_entro_transferencia(bigint,text)',
                                'v_origen, CASE WHEN v_origen IS NOT NULL THEN v_padre END)', 'NULL, NULL)',
                                v_sql || format(' || ''|'' || (SELECT count(*) FROM pagos WHERE pedido_id = %s AND pago_origen_id IS NOT NULL)', v_bz));
  IF v_txt NOT LIKE '%|0' THEN v_fallas := v_fallas || ('M30 · el linaje (arreglo 4) no muerde: ' || v_txt); END IF;
  v_mu := pg_temp.bajo_mutante('public.deshacer_no_entro_transferencia(bigint,text)', 'v_va := LEAST((v_p->>''monto'')::numeric, v_falta);',
                               'v_va := (v_p->>''monto'')::numeric;', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real <> 'PASA entro|1000.00/pagado|1000.00/pagado|400.00/pagado|700.00' OR pg_temp.vivo(v_tf) <> 2500 THEN
    v_fallas := v_fallas || format('R7 · deshacer «la debe el cliente» (%s; vivo %s)', v_real, pg_temp.vivo(v_tf));
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M14 · R7 (cliente) no muerde: ' || v_mu); END IF;
  -- Arreglo 4 (tercera tanda): el pedazo de B vuelve como pedazo de la raíz repuesta, saldo a favor aplicado.
  IF NOT EXISTS (SELECT 1 FROM pagos b JOIN pagos r ON r.id = b.pago_origen_id
                  WHERE b.pedido_id = v_bz AND b.de_saldo_a_favor AND b.pago_padre_id IS NOT NULL
                    AND r.cliente_id = v_cli2 AND r.pago_origen_id IS NULL
                    AND EXISTS (SELECT 1 FROM transferencia_pagos tp WHERE tp.pago_id = r.id AND tp.transferencia_id = v_tf)) THEN
    v_fallas := v_fallas || 'R7 · el pedazo de B volvió sin su linaje'::text;
  END IF;

  -- ------------------------------------------------------------------- P6 ---
  -- Arreglo 6: AD cobra por FIFO $ 1.500 al cliente 4 (Q1 $ 1.000 y $ 500 sueltos); una boleta Q2 de $ 300
  -- se lleva $ 300 de lo suelto (un pedazo). Pasar lo suelto a efectivo no saca el pedazo de la verificación.
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pago_cliente_fifo(p_cliente_id => %s, p_monto => 1500, '
                                  || 'p_forma_pago => ''transferencia'', p_fecha => public._tablero_hoy(), p_referencia => ''op P6'')::text', v_cli4));
  v_tq := pg_temp.tr_de(v_q1);
  v_q2 := pg_temp.boleta(v_ad, v_cli4, v_prod, 3, 100, NULL);
  SELECT id INTO v_r2 FROM pagos WHERE cliente_id = v_cli4 AND pedido_id IS NULL AND pago_origen_id IS NULL;
  IF v_tq IS NULL OR v_r2 IS NULL OR pg_temp.pagado(v_q2) <> '300.00/pagado' OR pg_temp.vivo(v_tq) <> 1500 THEN
    v_fallas := v_fallas || format('P6 · armado (%s; %s; %s; vivo %s)', v_tq, v_r2, pg_temp.pagado(v_q2), pg_temp.vivo(v_tq));
  ELSE
    v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || pg_temp.vivo(%s)', v_ad,
                    format('SELECT public.actualizar_forma_pago_pago(%s, ''efectivo'')::text', v_r2), v_tq);
    v_mu := pg_temp.bajo_mutante('public._transferencia_a_verificar()', 'AND p.forma_pago = ''transferencia'') THEN', 'AND false) THEN', v_sql);
    v_real := pg_temp.correr(v_sql);
    IF v_real NOT LIKE 'PASA%|1300.00' THEN v_fallas := v_fallas || ('P6 · el pedazo salió de la verificación: ' || v_real); END IF;
    IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M15 · P6 no muerde: ' || v_mu); END IF;
  END IF;

  -- ------------------------------------------------------------------- P7 ---
  -- Arreglo 7: H tiene la ficha en la sucursal 2; el mensaje lo dice.
  v_txt := pg_temp.r(v_h, pg_temp.cobro_de(v_ph, 1000, 'ref H'));
  v_th := pg_temp.tr_de(v_ph);
  v_sql := format('SELECT pg_temp.r(%L, %L)', v_ad, pg_temp.marcar(v_th, 'no_entro', 'chofer'));
  v_mu := pg_temp.bajo_mutante('public.marcar_transferencia(bigint,text,text,text)', 'IF v_otra IS NOT NULL THEN', 'IF false THEN', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real !~ '^22023 La ficha de empleado de quien cobró \(.*\) es de la sucursal ' THEN
    v_fallas := v_fallas || ('P7 · la ficha de otra sucursal: ' || v_real);
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M16 · P7 no muerde: ' || v_mu); END IF;

  -- ------------------------------------------------------------------- AC ---
  -- Punto 10: I tiene una ficha dada de baja: no se le carga.
  v_txt := pg_temp.r(v_ci, pg_temp.cobro_de(v_pi, 1000, 'ref I'));
  v_ti := pg_temp.tr_de(v_pi);
  v_sql := format('SELECT pg_temp.r(%L, %L)', v_ad, pg_temp.marcar(v_ti, 'no_entro', 'chofer'));
  v_mu := pg_temp.bajo_mutante('public.marcar_transferencia(bigint,text,text,text)',
                               E'WHERE e.usuario_id = v_deudor AND e.activo\n       AND (e.sucursal_id',
                               E'WHERE e.usuario_id = v_deudor\n       AND (e.sucursal_id', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real !~ '^22023 Quien cobró \(.*\) no tiene ficha de empleado activa' THEN
    v_fallas := v_fallas || ('AC · a una ficha dada de baja se le carga: ' || v_real);
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M21 · AC no muerde: ' || v_mu); END IF;

  -- ------------------------------------------------------------------- P9 ---
  -- Arreglo 9: un pago anterior al corte no nace a verificar aunque le corrijan la forma (se corre el corte).
  SELECT id INTO v_pago FROM pagos WHERE pedido_id = v_p[9] AND forma_pago = 'efectivo';
  v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || pg_temp.vinculado(%s)', v_ad,
                  format('SELECT public.actualizar_forma_pago_pago(%s, ''transferencia'')->>''success''', v_pago), v_pago);
  BEGIN
    EXECUTE format('CREATE OR REPLACE FUNCTION public._transferencias_corte_pago_id() RETURNS bigint LANGUAGE sql IMMUTABLE '
                   || 'SET search_path = public, pg_temp AS ''SELECT %s::bigint''', v_pago);
    v_mu := pg_temp.bajo_mutante('public._transferencia_a_verificar()',
                                 E'     OR NEW.id <= public._transferencias_corte_pago_id()\n', '', v_sql);
    v_real := pg_temp.correr(v_sql);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MV', MESSAGE = v_real;
  EXCEPTION WHEN SQLSTATE 'ZZ0MV' THEN v_real := SQLERRM;
  END;
  IF v_real <> 'PASA true|false' THEN v_fallas := v_fallas || ('P9 · un pago de antes del corte nació a verificar: ' || v_real); END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M18 · P9 no muerde: ' || v_mu); END IF;

  -- ------------------------------------------------------------------- MP ---
  -- Arreglo 1 de la tercera tanda: Personal no revierte un movimiento de una transferencia (se deshace con
  -- «Apareció la plata»), y el ajuste de R10 es sólo lo que cambió: una reversión hecha igual (el server,
  -- con la marca) no se vuelve a cargar. G cobra S6 ($ 1.000), AD se la carga (−$ 1.000).
  v_txt := pg_temp.r(v_g, pg_temp.cobro_de(v_s6, 1000, 'ref S6'));
  v_ts6 := pg_temp.tr_de(v_s6);
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_ts6, 'no_entro', 'chofer'));
  SELECT movimiento_id INTO v_mov6 FROM transferencias_verificacion WHERE id = v_ts6;
  v_sql := format('SELECT pg_temp.r(%L, %L)', v_ad, format('SELECT public.revertir_movimiento_empleado(%s, ''a mano'')::text', v_mov6));
  v_mu := pg_temp.bajo_mutante('public._transferencia_movimiento_no_se_toca()', 'IF v_t IS NOT NULL THEN', 'IF false THEN', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real !~ 'se deshace con «Apareció la plata»' THEN v_fallas := v_fallas || ('MP · Personal revierte un cargo de transferencia: ' || v_real); END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M25 · MP (Personal) no muerde: ' || v_mu); END IF;
  -- La reversión hecha igual por el server: la cuenta de G vuelve a 0 por esa transferencia.
  v_x := pg_temp.cuenta(v_emp_g);
  PERFORM set_config('app.transferencia_deshace', 'on', true);
  INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, observacion, creado_por, revierte_id)
  VALUES (v_emp_g, v_hoy, 'ajuste', 1000, 'reversión de ensayo', v_ad, v_mov6);
  PERFORM set_config('app.transferencia_deshace', '', true);
  -- Una salvedad de 3 u. baja lo vivo a $ 700: el ajuste es +$ 300 (lo que cambió), no −$ 700 de nuevo.
  v_sql := format('SELECT pg_temp.salvedad(%L, %s, 3)::text || ''|'' || (pg_temp.cuenta(%s) - %s)', v_ad, v_s6, v_emp_g, v_x);
  v_mu := pg_temp.bajo_mutante('public._transferencia_ajustar_cargo(bigint)',
                               'v_delta := round(v_vivo - v_t.cargo_vivo, 2);',
                               'v_delta := round(v_vivo + COALESCE((SELECT sum(m.monto) FROM empleado_movimientos m '
                               || 'WHERE m.id IN (SELECT tm.movimiento_id FROM transferencia_movimientos tm WHERE tm.transferencia_id = p_transferencia_id) '
                               || 'OR m.revierte_id IN (SELECT tm.movimiento_id FROM transferencia_movimientos tm WHERE tm.transferencia_id = p_transferencia_id)), 0), 2);',
                               v_sql);
  v_real := pg_temp.correr(v_sql);
  IF split_part(v_real, '|', 2) <> '1300.00' THEN
    v_fallas := v_fallas || ('MP · tras una reversión, el ajuste no es sólo lo que cambió (esperaba +$ 1.000 de la reversión y +$ 300): ' || v_real);
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M26 · MP (lo que cambió) no muerde: ' || v_mu); END IF;

  -- ------------------------------------------------------------------- FA ---
  -- Arreglo 2 y R13: AD carga por la ficha (FIFO) $ 1.000 por transferencia del cliente 6 para G (cobrado_por
  -- G). «La debe quien cobró» se le carga a G, no a AD (R13). Una salvedad de 3 u. sobre S7 parte el pago a
  -- cuenta (la raíz baja y nace un pedazo suelto): lo vivo no cambia y no queda ningún ajuste.
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pago_cliente_fifo(p_cliente_id => %s, p_monto => 1000, '
                                  || 'p_forma_pago => ''transferencia'', p_fecha => public._tablero_hoy(), p_referencia => ''op FA'', '
                                  || 'p_cobrado_por => %L)::text', v_cli6, v_g));
  v_ts7 := pg_temp.tr_de(v_s7);
  v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || pg_temp.cuenta(%s)', v_ad, pg_temp.marcar(v_ts7, 'no_entro', 'chofer'), v_emp_g);
  v_x := pg_temp.cuenta(v_emp_g);
  v_mu := pg_temp.bajo_mutante('public._transferencia_quien_debe(uuid,uuid)', 'SELECT COALESCE(p_cobrado_por, p_registrado_por);',
                               'SELECT p_registrado_por;', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real NOT LIKE 'PASA%' OR split_part(v_real, '|', 2)::numeric - v_x <> -1000 THEN
    v_fallas := v_fallas || format('FA · R13: lo que cargó la oficina para G no se le carga a G (%s; antes %s)', v_real, v_x);
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M27 · FA (R13) no muerde: ' || v_mu); END IF;
  v_x := pg_temp.cuenta(v_emp_g);
  v_i := (SELECT count(*) FROM transferencia_movimientos WHERE transferencia_id = v_ts7);
  -- M28 · con el ajuste inmediato (no diferido), el pago partido deja dos asientos que se anulan.
  BEGIN
    DROP TRIGGER trg_transferencias_cargo_al_confirmar ON public.transferencias_verificacion;
    CREATE TRIGGER trg_transferencias_cargo_al_confirmar AFTER UPDATE OF cargo_revisar ON public.transferencias_verificacion
      FOR EACH ROW WHEN (NEW.cargo_revisar) EXECUTE FUNCTION public._transferencia_cargo_al_confirmar();
    PERFORM pg_temp.salvedad(v_ad, v_s7, 3);
    PERFORM pg_temp.cuenta(v_emp_g);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = ((SELECT count(*) FROM transferencia_movimientos WHERE transferencia_id = v_ts7) - v_i)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_mu := SQLERRM;
            WHEN OTHERS THEN v_mu := 'NO SE ARMÓ ' || SQLERRM;
  END;
  PERFORM pg_temp.salvedad(v_ad, v_s7, 3);
  v_real := ((SELECT count(*) FROM transferencia_movimientos WHERE transferencia_id = v_ts7) - v_i)::text;
  IF v_real <> '0' OR pg_temp.cuenta(v_emp_g) <> v_x OR pg_temp.vivo(v_ts7) <> 1000 THEN
    v_fallas := v_fallas || format('FA · el pago partido dejó asientos (%s nuevos; cuenta %s → %s; vivo %s)', v_real, v_x,
                                   pg_temp.cuenta(v_emp_g), pg_temp.vivo(v_ts7));
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M28 · FA (diferido) no muerde: ' || v_mu); END IF;

  -- ------------------------------------------------------------------- BJ ---
  -- R14: J cobra S8 y se le carga (−$ 1.000); después lo dan de baja. Una salvedad de 3 u. no le mueve el
  -- cargo ni falla, y queda anotado lo que no se ajustó (−$ 300).
  v_txt := pg_temp.r(v_jj, pg_temp.cobro_de(v_s8, 1000, 'ref S8'));
  v_ts8 := pg_temp.tr_de(v_s8);
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_ts8, 'no_entro', 'chofer'));
  UPDATE empleados SET activo = false, fecha_baja = v_hoy WHERE id = v_emp_j;
  v_x := pg_temp.cuenta(v_emp_j);
  v_sql := format('SELECT pg_temp.salvedad(%L, %s, 3)::text || ''|'' || (pg_temp.cuenta(%s) - %s) || ''|'' || pg_temp.sin_ajustar(%s)',
                  v_ad, v_s8, v_emp_j, v_x, v_ts8);
  v_mu := pg_temp.bajo_mutante('public._transferencia_ajustar_cargo(bigint)',
                               'IF NOT EXISTS (SELECT 1 FROM empleados e WHERE e.id = v_empleado AND e.activo) THEN', 'IF false THEN', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF split_part(v_real, '|', 2) <> '0.00' OR split_part(v_real, '|', 3) <> '-300.00' THEN
    v_fallas := v_fallas || ('BJ · a un empleado dado de baja se le movió el cargo o no quedó anotado: ' || v_real);
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M29 · BJ no muerde: ' || v_mu); END IF;

  -- ------------------------------------------------------------------- DA ---
  -- Arreglo 5: el día abierto no falla sin cobrador ni con hoy cerrado.
  BEGIN
    v_txt := public._transferencia_dia_abierto(1, NULL, v_hoy)::text;
  EXCEPTION WHEN OTHERS THEN
    v_fallas := v_fallas || ('DA · el día abierto sin cobrador falla: ' || SQLERRM);
  END;
  IF public._transferencia_dia_abierto(1, v_a, v_hoy) <= v_hoy THEN
    v_fallas := v_fallas || 'DA · con la rendición de A cerrada hoy, el día abierto no es mañana'::text;
  END IF;

  -- ------------------------------------------------------------------- DC ---
  -- Arreglo 5: deshacer «la debe el cliente» de la de A (p4, $ 3.000), con la rendición de A cerrada hoy:
  -- el cobro vuelve el próximo día abierto (mañana).
  v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || pg_temp.pagado(%s)', v_ad,
                  format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció'')->>''estado''', v_t4), v_p[4]);
  v_mu := pg_temp.bajo_mutante('public._transferencia_dia_abierto(bigint,uuid,date)', 'v_fecha := v_fecha + 1;', 'EXIT;', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real <> 'PASA entro|3000.00/pagado'
     OR NOT EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_p[4] AND fecha = v_hoy + 1 AND forma_pago = 'transferencia') THEN
    v_fallas := v_fallas || ('DC · deshacer con el día cerrado: ' || v_real);
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M32 · DC no muerde: ' || v_mu); END IF;

  -- ------------------------------------------------------------------- RQ ---
  -- R15 (caso del dueño): X1 de $ 1.000 se cobró entera por transferencia y no entró (la debe el cliente);
  -- después pagó $ 600 en efectivo. Apareció la plata: X1 recibe $ 400 y queda pagada; de los $ 600 que
  -- sobran, el FIFO paga entera X2 ($ 500) y quedan $ 100 sueltos a favor del cliente.
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy(), NULL, ''ref X1'')::text', v_x1,
                                  '[{"monto": 1000, "forma_pago": "transferencia"}]'));
  v_tx1 := pg_temp.tr_de(v_x1);
  v_txt := pg_temp.r(v_ad, pg_temp.marcar(v_tx1, 'no_entro', 'cliente'));
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy())::text', v_x1,
                                  '[{"monto": 600, "forma_pago": "efectivo"}]'));
  v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || pg_temp.pagado(%s) || ''|'' || pg_temp.pagado(%s) || ''|'' || pg_temp.suelto(%s)', v_ad,
                  format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció'')->>''estado''', v_tx1), v_x1, v_x2, v_cli7);
  v_mu := pg_temp.bajo_mutante('public.deshacer_no_entro_transferencia(bigint,text)',
                               'PERFORM public._aplicar_credito_pagos(v_t.cliente_id, v_sucursal_id, v_soltados);', 'NULL;', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real <> 'PASA entro|1000.00/pagado|500.00/pagado|100.00' THEN
    v_fallas := v_fallas || ('RQ · R15: lo que sobra no fue a la otra boleta: ' || v_real);
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M33 · RQ no muerde: ' || v_mu); END IF;

  -- ------------------------------------------------------------------- P8 ---
  -- Arreglo 8: G cobra S4 hoy, y su rendición de hoy se cerró sin ese cobro en la foto (#1328): el cobro
  -- cae en la rendición de mañana, y la nota del cargo lo dice, con la boleta.
  v_txt := pg_temp.r(v_g, pg_temp.cobro_de(v_s4, 1000, 'ref S4'));
  v_ts4 := pg_temp.tr_de(v_s4);
  ALTER TABLE public.rendiciones_control DISABLE TRIGGER trg_rendiciones_control_foto;
  INSERT INTO rendiciones_control (fecha, transportista_id, sucursal_id, estado, observaciones, controlada_at, controlada_por, efectivo_contado)
  VALUES (v_hoy, v_g, 1, 'confirmada', 'ensayo TV sin foto', now(), v_e, 0);
  ALTER TABLE public.rendiciones_control ENABLE TRIGGER trg_rendiciones_control_foto;
  v_sql := format('SELECT pg_temp.r(%L, %L) || ''|'' || pg_temp.nota_cargo(%s)',
                  v_ad, pg_temp.marcar(v_ts4, 'no_entro', 'chofer'), v_ts4);
  v_mu := pg_temp.bajo_mutante('public.marcar_transferencia(bigint,text,text,text)',
                               'to_char(COALESCE(v_dia_rend, v_t.fecha), ''DD/MM/YYYY'')', 'to_char(v_t.fecha, ''DD/MM/YYYY'')', v_sql);
  v_real := pg_temp.correr(v_sql);
  IF v_real NOT LIKE format('PASA%%|Transferencia que no entró (#%s): $ 1.000,00 cobrados el %s, boleta #%s (rendición del %s)%%',
                            v_ts4, to_char(v_hoy, 'DD/MM/YYYY'), v_s4, to_char(v_hoy + 1, 'DD/MM/YYYY')) THEN
    v_fallas := v_fallas || ('P8 · la nota del cargo: ' || v_real);
  END IF;
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M17 · P8 no muerde: ' || v_mu); END IF;
  v_mu := pg_temp.bajo_mutante('public.marcar_transferencia(bigint,text,text,text)', '  IF v_dia_rend IS NULL THEN', '  IF false THEN', v_sql);
  IF v_mu IS NOT DISTINCT FROM v_real OR v_mu LIKE 'NO SE ARMÓ%' THEN v_fallas := v_fallas || ('M31 · P8 (el día acotado) no muerde: ' || v_mu); END IF;
  -- La rendición sin foto era sólo para el caso (REND-A la ve).
  DELETE FROM rendiciones_control WHERE transportista_id = v_g AND fecha = v_hoy AND sucursal_id = 1;

  -- ------------------------------------------------------------------- GE ---
  IF position('FROM empleados e WHERE e.id = v_empleado FOR UPDATE' IN
              (SELECT prosrc FROM pg_proc WHERE oid = 'public.deshacer_no_entro_transferencia(bigint,text)'::regprocedure)) = 0
     OR position('FROM empleados e WHERE e.id = v_empleado FOR UPDATE' IN
                 (SELECT prosrc FROM pg_proc WHERE oid = 'public.deshacer_no_entro_transferencia(bigint,text)'::regprocedure))
        > position('FROM transferencias_verificacion t WHERE t.id = p_id FOR UPDATE' IN
                   (SELECT prosrc FROM pg_proc WHERE oid = 'public.deshacer_no_entro_transferencia(bigint,text)'::regprocedure)) THEN
    v_fallas := v_fallas || 'GE · «Apareció la plata» no toma la ficha antes que la transferencia'::text;
  END IF;

  PERFORM pg_temp.confirmar();
  v_txt := pg_temp.aud();
  IF v_txt IS DISTINCT FROM v_aud0 THEN
    v_fallas := v_fallas || format('AUD · al final: %s (antes %s)', v_txt, v_aud0);
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · NA GR PZ RC LI AV EN NE D5 CH CR FP RV MB R8 R9 SA SC SB R7 P6 P7 AC P9 P8 AUD '
                     || 'MP FA BJ DA DC RQ GE R16 NV R17 PT OL AU M1-M40 (hoy %s)', v_hoy);
 EXCEPTION
   WHEN SQLSTATE 'ZZ0OK' OR SQLSTATE 'ZZ0FA' THEN RAISE;
   WHEN OTHERS THEN
     RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ (error inesperado): ' || SQLERRM;
 END;
END
$ensayo$;
