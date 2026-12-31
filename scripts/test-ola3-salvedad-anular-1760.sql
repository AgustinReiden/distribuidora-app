-- Ensayo de la migración 579_ola3_salvedad_anular_desde_pedido (#1760, #1751): anular una salvedad es el camino;
-- revertir la entrega o editar con una viva se frena; «anular sólo la marca» para lo que ya quedó trabado; y la
-- anulación no repone el redondeo de un cobro cuya transferencia no entró.
--
-- Un único DO que arma sus propios datos (gente, clientes, recorridos y boletas nuevas en la sucursal 1) y termina
-- SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre la base de CI sin datos. Sin la
-- migración falla en A0; con ella, ENSAYO OK. Usa el día argentino (`_tablero_hoy()`), nunca CURRENT_DATE. El margen
-- de redondeo de la sucursal 1 se fija en $ 70.
--
-- Gente: AD admin, E encargado y T chofer, de la 1, con el recorrido de hoy de T. Las boletas son de 12 × $ 250
-- ($ 3.000), las lleva T y las cobra con $ 2.000 por transferencia y el resto en efectivo.
--
--   A0 · Están las funciones y el trigger nuevos.
--   R1 · #1751, −21 ($ 2.000 + $ 979, monto 1.000): una salvedad de 4 u. ($ 1.000) borra el cobro en efectivo; la
--        transferencia no entra (la debe el cliente): debe $ 2.000. Anular la salvedad repone el efectivo sin el
--        redondeo (cancela $ 979): debe $ 2.021, $ 21 «sin reponer», la caja de T como antes de la salvedad y el
--        −21 en redondeos_anulados. «Apareció la plata» lo repone: debe 0 y el efectivo vuelve con −21.
--   R2 · #1751, +9 ($ 2.000 + $ 1.009, monto 1.000): lo mismo; los $ 9 pagan la boleta por FIFO (debe $ 1.991,
--        nada a favor) como un pedazo hijo del cobro repuesto. «Apareció la plata» borra el pedazo y repone el +9.
--   R3 · Control: sin «No entró», anular repone con el redondeo, como siempre (debe 0, −21).
--   R4 · La salvedad borra también la transferencia: hoy «No entró» ya no se puede marcar (no queda nada cobrado);
--        si se pudiera, el cobro se reconoce por su recorte y repone 979 sin el −21.
--   E1 · #1760: un pedido entregado con una salvedad viva no vuelve a asignado; anulada, sí.
--   E2 · #1760: un pedido en camino con una salvedad viva no se edita ('salvedades_vigentes').
--   La edición posterior se simula como la dejaba actualizar_pedido_items antes de esta migración (que ahora la
--   frena): la línea vuelve a 12 y el stock baja lo que la línea sube, con la línea en app.stock_pedido_item_id (el
--   trigger de lotes come la bolsa primero), y su rastro en pedido_historial un segundo después.
--   S1 · anular_salvedad_solo_marca sobre el caso trabado (una edición posterior): anular_salvedad lo rechaza con
--        'pedido_editado'; sin motivo, 'motivo_obligatorio'; el encargado, 'Solo admin'; el admin con motivo la
--        anula sin tocar la línea, el total, el stock ni los cobros, con su historial.
--   S2 · Sobre una salvedad sin edición posterior: 'pedido_no_editado'.
--   S3 · Decisión del dueño del 07/12: con una merma viva (producto dañado, 2 u.) y una rotura de $ 500 cargada a un
--        empleado, anular sólo la marca anula la merma, devuelve las 2 u. al stock (con su fila del ledger,
--        'salvedad_merma_anulada') y le compensa los $ 500 al empleado (su cuenta queda en 0).
--   S4 · Lotes con la bolsa en 0 (lente de la coordinadora): lote de 50, venta de 12 (lote 38), dañado por 2 y
--        edición a 12 con la bolsa en 0 (lote 36). Anular sólo la marca devuelve las 2 u. al lote: stock 38, lote 38,
--        bolsa 0 (no lote 36 y bolsa 2).
--   S5 · Una edición que no devolvió la línea (sólo dejó su rastro; la línea sigue en 10): 'linea_no_repuesta', y
--        nada se mueve (la merma sigue viva, el stock igual).
--   S6 · El lote de la huella pasó a sólo traza antes de anular (lente, B1): anular anda, las 2 u. quedan en la bolsa
--        y el lote sigue en 0 (sin el filtro, el CHECK producto_lotes_solo_traza_vacio da 23514).
--   S7 · Venta suelta ×12 más un combo del mismo producto ×5; dañado por 2 sobre la suelta (queda en 10) y una
--        edición que no la devolvió (lente, B2): 'linea_no_repuesta' (sumando el combo daba 15 ≥ 12 y anulaba).
--
-- Mutantes (cada uno saca una pieza dentro de un bloque que se deshace): MR1 la anulación sin mirar la transferencia
-- (R1 vuelve a deber $ 2.000), ME1 el trigger apagado (E1 revierte), ME2 la edición sin el freno (E2 pasa la
-- guarda), MS1 la marca sin pedir la edición posterior (S2 pasa esa guarda y la frena la línea), MS2 la marca sin
-- devolver el stock de la merma (S3 no suma las 2 u.), MS3 sin devolverle al lote (S4 deja el lote en 36) y MS4 sin
-- pedir la línea repuesta (S5 anula), MS5 sin saltear el lote de traza (S6 da 23514) y MS6 sumando las líneas de
-- combo (S7 anula).

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'S1760 ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_t      uuid := gen_random_uuid();
  v_c      bigint[] := '{}';
  v_b      bigint;
  v_tv     bigint;
  v_ef     bigint;
  v_prod   bigint;
  v_prod2  bigint;
  v_lote   bigint;
  v_combo  bigint;
  v_sal    bigint;
  v_caja   numeric;
  v_stock  numeric;
  v_total  numeric;
  v_txt    text;
  v_n      bigint;
  v_id     bigint;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  -- ------------------------------------------------------------------ A0 ---
  IF to_regprocedure('public.anular_salvedad_solo_marca(bigint,text)') IS NULL
     OR to_regprocedure('public._cobro_no_entro_cliente(bigint,bigint,bigint)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.pedidos'::regclass
                      AND tgname = 'trg_pedidos_revertir_entrega_con_salvedades') THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA',
      MESSAGE = 'ENSAYO FALLÓ · A0 · falta la migración de anular la salvedad desde el pedido (#1760, #1751)';
  END IF;

  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         's1760-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_ad, 'admin', 'AD'), (v_e, 'encargado', 'E'), (v_t, 'transportista', 'T')) AS u(id, rol, que);
  INSERT INTO politicas_comerciales (sucursal_id, margen_redondeo_cobro) VALUES (1, 70)
  ON CONFLICT (sucursal_id) DO UPDATE SET margen_redondeo_cobro = 70;
  INSERT INTO recorridos (transportista_id, fecha, estado, sucursal_id) VALUES (v_t, v_hoy, 'en_curso', 1);
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' prod', 250, 100000, 100, 1) RETURNING id INTO v_prod;

  FOR v_n IN 1 .. 14 LOOP
    INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
    VALUES (v_tag || ' C' || v_n, v_tag || ' C' || v_n, 'Calle S1760 ' || v_n, 1) RETURNING id INTO v_id;
    v_c := v_c || v_id;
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
  -- Corre p_sql como p_uid en la sucursal 1: 'PASA <resultado>' o '<sqlstate> <mensaje>'.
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
  CREATE OR REPLACE FUNCTION pg_temp.falta(p_ped bigint) RETURNS numeric LANGUAGE sql AS $f$
    SELECT total - COALESCE(monto_pagado, 0) FROM public.pedidos WHERE id = p_ped;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.a_favor(p_cli bigint) RETURNS numeric LANGUAGE sql AS $f$
    SELECT COALESCE(sum(monto), 0) FROM public.pagos WHERE cliente_id = p_cli AND pedido_id IS NULL;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.caja(p_t uuid) RETURNS numeric LANGUAGE sql AS $f$
    SELECT public._rendicion_efectivo_a_entregar(1, p_t, public._tablero_hoy());
  $f$;
  -- Una boleta de 12 × $ 250 como el admin, asignada a p_t y en su recorrido de hoy.
  CREATE OR REPLACE FUNCTION pg_temp.boleta(p_ad uuid, p_cli bigint, p_prod bigint, p_t uuid) RETURNS bigint
  LANGUAGE plpgsql AS $f$
  DECLARE v_j jsonb; v_id bigint;
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_ad, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', p_ad::text, true);
    PERFORM set_config('request.headers', json_build_object('x-sucursal-id', '1')::text, true);
    PERFORM set_config('app.omitir_minimo_pedido', '1', true);
    v_j := public.crear_pedido_completo(p_cli, 3000, p_ad,
             jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'cantidad', 12, 'precio_unitario', 250)),
             'ensayo S1760');
    PERFORM set_config('app.omitir_minimo_pedido', '', true);
    PERFORM set_config('request.jwt.claims', '', true);
    PERFORM set_config('request.jwt.claim.sub', '', true);
    PERFORM set_config('request.headers', '', true);
    IF NOT COALESCE((v_j->>'success')::boolean, false) THEN
      RAISE EXCEPTION 'no se armó el alta: %', v_j;
    END IF;
    v_id := (v_j->>'pedido_id')::bigint;
    UPDATE public.pedidos SET estado = 'asignado', transportista_id = p_t WHERE id = v_id;
    INSERT INTO public.recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id)
    SELECT r.id, v_id, 1, 1 FROM public.recorridos r
     WHERE r.transportista_id = p_t AND r.fecha = public._tablero_hoy() ORDER BY r.id LIMIT 1;
    RETURN v_id;
  END $f$;
  -- El cobro en el reparto de p_t: $ 2.000 por transferencia y p_ef en efectivo.
  CREATE OR REPLACE FUNCTION pg_temp.cobro(p_t uuid, p_cli bigint, p_ped bigint, p_ef numeric) RETURNS text
  LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_t, format('SELECT public.cobrar_en_reparto(%s, ARRAY[%s]::bigint[], %L::jsonb, public._tablero_hoy(), NULL, NULL, gen_random_uuid())::text',
                                 p_cli, p_ped,
                                 jsonb_build_array(jsonb_build_object('monto', 2000, 'forma_pago', 'transferencia'),
                                                   jsonb_build_object('monto', p_ef, 'forma_pago', 'efectivo'))));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.tv(p_ped bigint) RETURNS bigint LANGUAGE sql AS $f$
    SELECT tp.transferencia_id FROM public.transferencia_pagos tp JOIN public.pagos p ON p.id = tp.pago_id
     WHERE p.pedido_id = p_ped ORDER BY tp.transferencia_id LIMIT 1;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.ef(p_ped bigint) RETURNS bigint LANGUAGE sql AS $f$
    SELECT id FROM public.pagos WHERE pedido_id = p_ped AND forma_pago = 'efectivo' AND NOT a_cuenta ORDER BY id DESC LIMIT 1;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.salvedad(p_ad uuid, p_ped bigint, p_cant int, p_motivo text) RETURNS text
  LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_ad, format('SELECT public.registrar_salvedad(%s, %s, %s, %L, ''ensayo S1760'')::text',
                                  p_ped, (SELECT min(id) FROM public.pedido_items WHERE pedido_id = p_ped), p_cant, p_motivo));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.anular(p_ad uuid, p_sal bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_ad, format('SELECT public.anular_salvedad(%s, ''ensayo S1760'', NULL)::text', p_sal));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.no_entro(p_uid uuid, p_tv bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_uid, format('SELECT public.marcar_transferencia(%s, ''no_entro'', ''cliente'', ''ensayo S1760'')::text', p_tv));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.aparecio(p_uid uuid, p_tv bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_uid, format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció en el banco'')::text', p_tv));
  $f$;
  -- Reemplaza p_de por p_a en la definición vigente de p_f (p_veces ocurrencias exactas).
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

  -- La edición posterior, como la dejaba actualizar_pedido_items antes de esta migración: la línea del producto
  -- vuelve a 12 y el stock baja lo que sube, con su línea (el trigger de lotes come la bolsa primero); y su rastro
  -- en pedido_historial, un segundo después de la salvedad (now() es el de la transacción).
  CREATE OR REPLACE FUNCTION pg_temp.editar(p_ped bigint, p_prod bigint) RETURNS void LANGUAGE plpgsql AS $f$
  DECLARE v_item bigint; v_dif int;
  BEGIN
    SELECT id, 12 - cantidad INTO v_item, v_dif FROM public.pedido_items
     WHERE pedido_id = p_ped AND producto_id = p_prod ORDER BY id LIMIT 1;
    UPDATE public.pedido_items SET cantidad = 12, subtotal = 12 * precio_unitario WHERE id = v_item;
    PERFORM set_config('app.stock_origen', 'pedido_editado', true);
    PERFORM set_config('app.stock_ref_tipo', 'pedido', true);
    PERFORM set_config('app.stock_ref_id', p_ped::text, true);
    PERFORM set_config('app.stock_pedido_item_id', v_item::text, true);
    UPDATE public.productos SET stock = stock - v_dif WHERE id = p_prod;
    PERFORM set_config('app.stock_origen', '', true);
    PERFORM set_config('app.stock_ref_tipo', '', true);
    PERFORM set_config('app.stock_ref_id', '', true);
    PERFORM set_config('app.stock_pedido_item_id', '', true);
    INSERT INTO public.pedido_historial (pedido_id, usuario_id, campo_modificado, valor_anterior, valor_nuevo, created_at, sucursal_id)
    VALUES (p_ped, NULL, 'items', 'ensayo', 'ensayo', now() + interval '1 second', 1);
  END $f$;

  -- ----------------------------------------------------------- R1 · #1751, −21 -
  v_b := pg_temp.boleta(v_ad, v_c[1], v_prod, v_t);
  v_txt := pg_temp.cobro(v_t, v_c[1], v_b, 979);
  v_tv := pg_temp.tv(v_b);
  v_caja := pg_temp.caja(v_t);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 0 OR (SELECT redondeo FROM pagos WHERE id = pg_temp.ef(v_b)) <> -21 THEN
    v_fallas := v_fallas || ('R1 · el cobro −21: ' || v_txt);
  END IF;
  v_txt := pg_temp.salvedad(v_ad, v_b, 4, 'cliente_rechaza');
  v_sal := (SELECT max(id) FROM salvedades_items WHERE pedido_id = v_b);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.ef(v_b) IS NOT NULL THEN
    v_fallas := v_fallas || ('R1 · la salvedad no borró el efectivo: ' || v_txt);
  END IF;
  v_txt := pg_temp.no_entro(v_ad, v_tv);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 2000 THEN
    v_fallas := v_fallas || format('R1 · «No entró»: %s (falta %s)', v_txt, pg_temp.falta(v_b));
  END IF;
  -- MR1 · sin mirar la transferencia, el cobro vuelve con su −21 y la boleta debe sólo los $ 2.000.
  BEGIN
    PERFORM pg_temp.mutar('public.anular_salvedad_impl(bigint,text,text)',
                          'WHERE tv.id = public._cobro_no_entro_cliente(', 'WHERE false AND tv.id = public._cobro_no_entro_cliente(');
    PERFORM pg_temp.anular(v_ad, v_sal);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.falta(v_b)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '2000.00' THEN v_fallas := v_fallas || ('MR1 · R1 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.anular(v_ad, v_sal);
  v_ef := pg_temp.ef(v_b);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 2021 OR pg_temp.caja(v_t) <> v_caja
     OR (substr(v_txt, 6)::jsonb->>'cobro_sin_reponer')::numeric <> 21
     OR (SELECT monto::text || '/' || redondeo::text FROM pagos WHERE id = v_ef) IS DISTINCT FROM '979.00/0.00'
     OR NOT EXISTS (SELECT 1 FROM transferencias_verificacion t, jsonb_array_elements(t.redondeos_anulados) r
                     WHERE t.id = v_tv AND (r->>'pago_id')::bigint = v_ef AND (r->>'redondeo')::numeric = -21)
     OR pg_temp.a_favor(v_c[1]) <> 0 THEN
    v_fallas := v_fallas || format('R1 · anular tras «No entró»: %s (falta %s, caja %s→%s, efectivo %s)', v_txt,
      pg_temp.falta(v_b), v_caja, pg_temp.caja(v_t), (SELECT monto || '/' || redondeo FROM pagos WHERE id = v_ef));
  END IF;
  v_txt := pg_temp.aparecio(v_ad, v_tv);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 0 OR pg_temp.caja(v_t) <> v_caja OR pg_temp.a_favor(v_c[1]) <> 0
     OR (SELECT monto::text || '/' || redondeo::text FROM pagos WHERE id = v_ef) IS DISTINCT FROM '1000.00/-21.00' THEN
    v_fallas := v_fallas || format('R1 · «Apareció la plata»: %s (falta %s, efectivo %s)', v_txt,
      pg_temp.falta(v_b), (SELECT monto || '/' || redondeo FROM pagos WHERE id = v_ef));
  END IF;

  -- ------------------------------------------------------------ R2 · #1751, +9 -
  v_b := pg_temp.boleta(v_ad, v_c[2], v_prod, v_t);
  v_txt := pg_temp.cobro(v_t, v_c[2], v_b, 1009);
  v_tv := pg_temp.tv(v_b);
  v_caja := pg_temp.caja(v_t);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 0 OR (SELECT redondeo FROM pagos WHERE id = pg_temp.ef(v_b)) <> 9 THEN
    v_fallas := v_fallas || ('R2 · el cobro +9: ' || v_txt);
  END IF;
  v_txt := pg_temp.salvedad(v_ad, v_b, 4, 'cliente_rechaza');
  v_sal := (SELECT max(id) FROM salvedades_items WHERE pedido_id = v_b);
  v_txt := v_txt || ' | ' || pg_temp.no_entro(v_ad, v_tv);
  v_txt := v_txt || ' | ' || pg_temp.anular(v_ad, v_sal);
  v_ef := pg_temp.ef(v_b);
  IF v_txt NOT LIKE 'PASA%| PASA%| PASA%' OR pg_temp.falta(v_b) <> 1991
     OR pg_temp.a_favor(v_c[2]) <> 0 OR pg_temp.caja(v_t) <> v_caja
     OR (SELECT monto::text || '/' || redondeo::text FROM pagos WHERE id = v_ef) IS DISTINCT FROM '1000.00/0.00'
     OR (SELECT count(*) FROM pagos WHERE pago_origen_id = v_ef AND monto = 9 AND pedido_id = v_b) <> 1
     OR NOT EXISTS (SELECT 1 FROM transferencias_verificacion t, jsonb_array_elements(t.redondeos_anulados) r
                     WHERE t.id = v_tv AND (r->>'pago_id')::bigint = v_ef AND (r->>'redondeo')::numeric = 9
                       AND jsonb_array_length(r->'piezas') = 1) THEN
    v_fallas := v_fallas || format('R2 · anular tras «No entró» con +9: %s (falta %s, a favor %s, caja %s→%s, efectivo %s)',
      v_txt, pg_temp.falta(v_b), pg_temp.a_favor(v_c[2]), v_caja, pg_temp.caja(v_t),
      (SELECT monto || '/' || redondeo FROM pagos WHERE id = v_ef));
  END IF;
  v_txt := pg_temp.aparecio(v_ad, v_tv);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 0 OR pg_temp.a_favor(v_c[2]) <> 0
     OR (SELECT monto::text || '/' || redondeo::text FROM pagos WHERE id = v_ef) IS DISTINCT FROM '1000.00/9.00'
     OR EXISTS (SELECT 1 FROM pagos WHERE pago_origen_id = v_ef AND monto = 9) THEN
    v_fallas := v_fallas || format('R2 · «Apareció la plata» con +9: %s (falta %s, efectivo %s)', v_txt,
      pg_temp.falta(v_b), (SELECT monto || '/' || redondeo FROM pagos WHERE id = v_ef));
  END IF;

  -- ------------------------------------------------- R3 · control sin «No entró» -
  v_b := pg_temp.boleta(v_ad, v_c[3], v_prod, v_t);
  v_txt := pg_temp.cobro(v_t, v_c[3], v_b, 979);
  v_txt := v_txt || ' | ' || pg_temp.salvedad(v_ad, v_b, 4, 'cliente_rechaza');
  v_sal := (SELECT max(id) FROM salvedades_items WHERE pedido_id = v_b);
  v_txt := v_txt || ' | ' || pg_temp.anular(v_ad, v_sal);
  IF pg_temp.falta(v_b) <> 0
     OR (SELECT monto::text || '/' || redondeo::text FROM pagos WHERE id = pg_temp.ef(v_b)) IS DISTINCT FROM '1000.00/-21.00' THEN
    v_fallas := v_fallas || format('R3 · anular sin «No entró»: %s (falta %s)', v_txt, pg_temp.falta(v_b));
  END IF;

  -- --------------------- R4 · la salvedad borra también la transferencia (−21) -
  -- La salvedad de las 12 u. borra el efectivo y la transferencia enteros: la transferencia «No entró» no tiene
  -- pagos vivos y el cobro se reconoce por el recorte de la transferencia en la salvedad. Anular repone el
  -- efectivo sin su −21 (la transferencia, de una «la debe el cliente», no vuelve).
  v_b := pg_temp.boleta(v_ad, v_c[9], v_prod, v_t);
  v_txt := pg_temp.cobro(v_t, v_c[9], v_b, 979);
  v_tv := pg_temp.tv(v_b);
  v_txt := v_txt || ' | ' || pg_temp.salvedad(v_ad, v_b, 12, 'cliente_rechaza');
  v_sal := (SELECT max(id) FROM salvedades_items WHERE pedido_id = v_b);
  IF v_txt NOT LIKE 'PASA%| PASA%' OR EXISTS (SELECT 1 FROM pagos WHERE pedido_id = v_b) THEN
    v_fallas := v_fallas || ('R4 · armado (la salvedad tenía que borrar los dos cobros): ' || v_txt);
  ELSE
    v_txt := pg_temp.no_entro(v_ad, v_tv);
    -- Hoy marcar_transferencia no deja marcar una transferencia sin nada cobrado: el caso no se arma y la rama
    -- del recorte de _cobro_no_entro_cliente queda de defensa. Si algún día se puede, el resto lo prueba.
    IF v_txt NOT LIKE 'PASA%' THEN
      IF v_txt NOT LIKE '%ya no queda nada cobrado%' THEN
        v_fallas := v_fallas || ('R4 · «No entró» sin pagos vivos: ' || v_txt);
      END IF;
    ELSE
      v_txt := pg_temp.anular(v_ad, v_sal);
      v_ef := pg_temp.ef(v_b);
      IF v_txt NOT LIKE 'PASA%' OR pg_temp.falta(v_b) <> 2021
         OR (SELECT monto::text || '/' || redondeo::text FROM pagos WHERE id = v_ef) IS DISTINCT FROM '979.00/0.00'
         OR NOT EXISTS (SELECT 1 FROM transferencias_verificacion t, jsonb_array_elements(t.redondeos_anulados) r
                         WHERE t.id = v_tv AND (r->>'pago_id')::bigint = v_ef AND (r->>'redondeo')::numeric = -21) THEN
        v_fallas := v_fallas || format('R4 · anular con la transferencia borrada: %s (falta %s, efectivo %s)', v_txt,
          pg_temp.falta(v_b), (SELECT monto || '/' || redondeo FROM pagos WHERE id = v_ef));
      END IF;
    END IF;
  END IF;

  -- --------------------------------------------- E1 · revertir con una salvedad -
  v_b := pg_temp.boleta(v_ad, v_c[4], v_prod, v_t);
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_b;
  v_txt := pg_temp.salvedad(v_ad, v_b, 2, 'cliente_rechaza');
  v_sal := (SELECT max(id) FROM salvedades_items WHERE pedido_id = v_b);
  -- ME1 · con el trigger apagado, la entrega se revierte.
  BEGIN
    EXECUTE 'ALTER TABLE public.pedidos DISABLE TRIGGER trg_pedidos_revertir_entrega_con_salvedades';
    v_txt := pg_temp.r(v_ad, format('UPDATE public.pedidos SET estado = ''asignado'', fecha_entrega = NULL WHERE id = %s RETURNING estado', v_b));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'PASA asignado' THEN v_fallas := v_fallas || ('ME1 · E1 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('UPDATE public.pedidos SET estado = ''asignado'', fecha_entrega = NULL WHERE id = %s RETURNING estado', v_b));
  IF v_txt NOT LIKE 'P0001 %salvedad vigente%' OR (SELECT estado FROM pedidos WHERE id = v_b) <> 'entregado' THEN
    v_fallas := v_fallas || ('E1 · revertir con la salvedad viva: ' || v_txt);
  END IF;
  v_txt := pg_temp.anular(v_ad, v_sal);
  v_txt := v_txt || ' | ' || pg_temp.r(v_ad, format('UPDATE public.pedidos SET estado = ''asignado'', fecha_entrega = NULL WHERE id = %s RETURNING estado', v_b));
  IF v_txt NOT LIKE 'PASA%| PASA asignado' THEN
    v_fallas := v_fallas || ('E1 · revertir con la salvedad anulada: ' || v_txt);
  END IF;

  -- ------------------------------------------------ E2 · editar con una salvedad -
  v_b := pg_temp.boleta(v_ad, v_c[5], v_prod, v_t);
  v_txt := pg_temp.salvedad(v_ad, v_b, 2, 'cliente_rechaza');
  -- ME2 · sin el freno, la edición pasa la guarda (y sigue hasta guardar o hasta otra regla).
  BEGIN
    PERFORM pg_temp.mutar('public.actualizar_pedido_items(bigint,jsonb,uuid,text,timestamp with time zone)',
                          '''codigo'', ''salvedades_vigentes''', '''codigo'', ''salvedades_vigentes_mutante''');
    PERFORM pg_temp.mutar('public.actualizar_pedido_items(bigint,jsonb,uuid,text,timestamp with time zone)',
                          'AND s.estado_resolucion IS DISTINCT FROM ''anulada'') THEN', 'AND false) THEN');
    v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_pedido_items(%s, %L::jsonb, %L::uuid, NULL, NULL)::text',
                                    v_b, jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 12, 'precio_unitario', 250)), v_ad));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt LIKE '%salvedades_vigentes%' OR v_txt LIKE 'el mutante%' THEN
    v_fallas := v_fallas || ('ME2 · E2 no muerde: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_pedido_items(%s, %L::jsonb, %L::uuid, NULL, NULL)::text',
                                  v_b, jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 12, 'precio_unitario', 250)), v_ad));
  IF v_txt NOT LIKE 'PASA%salvedades_vigentes%' THEN
    v_fallas := v_fallas || ('E2 · editar con la salvedad viva: ' || v_txt);
  END IF;

  -- -------------------------------------------- S1 · anular sólo la marca -
  -- El caso trabado: la salvedad, y después una edición de los renglones (su rastro en pedido_historial, un
  -- segundo después, como la dejaba actualizar_pedido_items antes de esta migración).
  v_b := pg_temp.boleta(v_ad, v_c[6], v_prod, v_t);
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_b;
  v_txt := pg_temp.salvedad(v_ad, v_b, 2, 'cliente_rechaza');
  v_sal := (SELECT max(id) FROM salvedades_items WHERE pedido_id = v_b);
  PERFORM pg_temp.editar(v_b, v_prod);
  v_total := (SELECT total FROM pedidos WHERE id = v_b);
  v_stock := (SELECT stock FROM productos WHERE id = v_prod);
  v_txt := pg_temp.anular(v_ad, v_sal);
  IF v_txt NOT LIKE '%pedido_editado%' THEN
    v_fallas := v_fallas || ('S1 · anular_salvedad sobre el caso trabado: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad_solo_marca(%s, ''  '')::text', v_sal));
  v_txt := v_txt || ' | ' || pg_temp.r(v_e, format('SELECT public.anular_salvedad_solo_marca(%s, ''la edición ya corrigió'')::text', v_sal));
  IF v_txt NOT LIKE '%motivo_obligatorio%| PASA%Solo admin%' THEN
    v_fallas := v_fallas || ('S1 · sin motivo o como encargado: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad_solo_marca(%s, ''la edición ya corrigió'')::text', v_sal));
  IF v_txt NOT LIKE 'PASA%"success": true%'
     OR (SELECT estado_resolucion FROM salvedades_items WHERE id = v_sal) <> 'anulada'
     OR (SELECT total FROM pedidos WHERE id = v_b) <> v_total
     OR (SELECT stock FROM productos WHERE id = v_prod) <> v_stock
     OR (SELECT sum(cantidad) FROM pedido_items WHERE pedido_id = v_b) <> 12
     OR NOT EXISTS (SELECT 1 FROM salvedad_historial WHERE salvedad_id = v_sal AND accion = 'anulacion_solo_marca'
                      AND notas = 'la edición ya corrigió' AND usuario_id = v_ad) THEN
    v_fallas := v_fallas || ('S1 · anular sólo la marca: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad_solo_marca(%s, ''otra vez'')::text', v_sal));
  IF v_txt NOT LIKE '%Ya anulada%' THEN v_fallas := v_fallas || ('S1 · dos veces: ' || v_txt); END IF;

  -- ----------------------------------------------- S2 · sin edición posterior -
  v_b := pg_temp.boleta(v_ad, v_c[7], v_prod, v_t);
  v_txt := pg_temp.salvedad(v_ad, v_b, 2, 'cliente_rechaza');
  v_sal := (SELECT max(id) FROM salvedades_items WHERE pedido_id = v_b);
  -- MS1 · sin pedir la edición posterior, pasa esa guarda (y la frena la de la línea, que sigue en 10).
  BEGIN
    PERFORM pg_temp.mutar('public.anular_salvedad_solo_marca(bigint,text)',
                          'IF NOT EXISTS (SELECT 1 FROM pedido_historial h', 'IF false AND NOT EXISTS (SELECT 1 FROM pedido_historial h');
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad_solo_marca(%s, ''mutante'')::text', v_sal));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%linea_no_repuesta%' THEN v_fallas := v_fallas || ('MS1 · S2 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad_solo_marca(%s, ''no hubo edición'')::text', v_sal));
  IF v_txt NOT LIKE '%pedido_no_editado%' OR (SELECT estado_resolucion FROM salvedades_items WHERE id = v_sal) = 'anulada' THEN
    v_fallas := v_fallas || ('S2 · sin edición posterior: ' || v_txt);
  END IF;

  -- ----------------------------------------- S3 · con una merma y una rotura viva -
  v_b := pg_temp.boleta(v_ad, v_c[8], v_prod, v_t);
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_b;
  v_txt := pg_temp.salvedad(v_ad, v_b, 2, 'producto_danado');
  v_sal := (SELECT max(id) FROM salvedades_items WHERE pedido_id = v_b);
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por)
  VALUES (1, v_tag || ' empleado', 'preventista', v_ad) RETURNING id INTO v_id;
  -- La rotura de $ 500, como la carga _cargar_roturas (en negativo, de la salvedad): la salvedad del admin nace
  -- resuelta y resolver_salvedad ya no la toma.
  INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, observacion, creado_por, salvedad_id)
  VALUES (v_id, v_hoy, 'rotura', -500, 'ensayo S1760', v_ad, v_sal);
  IF v_txt NOT LIKE 'PASA%"success": true%'
     OR NOT EXISTS (SELECT 1 FROM mermas_stock WHERE salvedad_id = v_sal AND anulada_at IS NULL) THEN
    v_fallas := v_fallas || ('S3 · el caso no se armó: ' || v_txt);
  END IF;
  PERFORM pg_temp.editar(v_b, v_prod);
  v_stock := (SELECT stock FROM productos WHERE id = v_prod);
  -- MS2 · sin devolver el stock de la merma, la marca se saca y la merma se anula, pero las 2 u. no vuelven.
  BEGIN
    PERFORM pg_temp.mutar('public.anular_salvedad_solo_marca(bigint,text)',
                          'SET stock = stock + r_merma.cantidad', 'SET stock = stock + 0');
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad_solo_marca(%s, ''mutante'')::text', v_sal));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt || ' · stock ' || ((SELECT stock FROM productos WHERE id = v_prod) - v_stock);
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%"success": true% · stock 0' THEN v_fallas := v_fallas || ('MS2 · S3 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad_solo_marca(%s, ''la rotura no fue'')::text', v_sal));
  IF v_txt NOT LIKE 'PASA%"success": true%'
     OR (SELECT estado_resolucion FROM salvedades_items WHERE id = v_sal) <> 'anulada'
     OR (SELECT stock FROM productos WHERE id = v_prod) <> v_stock + 2
     OR NOT EXISTS (SELECT 1 FROM mermas_stock WHERE salvedad_id = v_sal AND anulada_at IS NOT NULL AND anulada_por = v_ad)
     OR EXISTS (SELECT 1 FROM mermas_stock WHERE salvedad_id = v_sal AND anulada_at IS NULL)
     OR NOT EXISTS (SELECT 1 FROM stock_historico h
                     WHERE h.producto_id = v_prod AND h.origen = 'salvedad_merma_anulada'
                       AND h.stock_nuevo - h.stock_anterior = 2)
     OR (SELECT sum(monto) FROM empleado_movimientos WHERE empleado_id = v_id) <> 0
     OR NOT EXISTS (SELECT 1 FROM empleado_movimientos WHERE empleado_id = v_id AND monto = 500 AND revierte_id IS NOT NULL)
     OR (SELECT sum(cantidad) FROM pedido_items WHERE pedido_id = v_b) <> 12 THEN
    v_fallas := v_fallas || format('S3 · merma y rotura: %s (stock %s, empleado %s)', v_txt,
                                   (SELECT stock FROM productos WHERE id = v_prod) - v_stock,
                                   (SELECT sum(monto) FROM empleado_movimientos WHERE empleado_id = v_id));
  END IF;

  -- ------------------------------------------- S4 · lotes, con la bolsa en 0 -
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' prod lote', 250, 50, 100, 1) RETURNING id INTO v_prod2;
  INSERT INTO producto_lotes (producto_id, sucursal_id, fecha_vencimiento, cantidad, cantidad_restante, usuario_id)
  VALUES (v_prod2, 1, v_hoy + 90, 50, 50, v_ad) RETURNING id INTO v_lote;
  v_b := pg_temp.boleta(v_ad, v_c[10], v_prod2, v_t);
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_b;
  v_txt := pg_temp.salvedad(v_ad, v_b, 2, 'producto_danado');
  v_sal := (SELECT max(id) FROM salvedades_items WHERE pedido_id = v_b);
  PERFORM pg_temp.editar(v_b, v_prod2);
  IF v_txt NOT LIKE 'PASA%"success": true%'
     OR (SELECT stock FROM productos WHERE id = v_prod2) <> 36
     OR (SELECT cantidad_restante FROM producto_lotes WHERE id = v_lote) <> 36 THEN
    v_fallas := v_fallas || format('S4 · el caso no se armó: %s (stock %s, lote %s)', v_txt,
                                   (SELECT stock FROM productos WHERE id = v_prod2),
                                   (SELECT cantidad_restante FROM producto_lotes WHERE id = v_lote));
  END IF;
  -- MS3 · sin devolverle al lote, las 2 u. quedan en la bolsa y el lote en 36.
  BEGIN
    PERFORM pg_temp.mutar('public.anular_salvedad_solo_marca(bigint,text)',
                          'SET cantidad_restante = cantidad_restante + v_pone', 'SET cantidad_restante = cantidad_restante + 0');
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad_solo_marca(%s, ''mutante'')::text', v_sal));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt || ' · lote ' || (SELECT cantidad_restante FROM producto_lotes WHERE id = v_lote);
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%"success": true% · lote 36' THEN v_fallas := v_fallas || ('MS3 · S4 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad_solo_marca(%s, ''no estaba dañado'')::text', v_sal));
  IF v_txt NOT LIKE 'PASA%"success": true%'
     OR (SELECT stock FROM productos WHERE id = v_prod2) <> 38
     OR (SELECT cantidad_restante FROM producto_lotes WHERE id = v_lote) <> 38 THEN
    v_fallas := v_fallas || format('S4 · lotes con la bolsa en 0: %s (stock %s, lote %s; tenía que ser 38 y 38)', v_txt,
                                   (SELECT stock FROM productos WHERE id = v_prod2),
                                   (SELECT cantidad_restante FROM producto_lotes WHERE id = v_lote));
  END IF;

  -- ------------------------------------------ S5 · la edición no devolvió la línea -
  v_b := pg_temp.boleta(v_ad, v_c[11], v_prod, v_t);
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_b;
  v_txt := pg_temp.salvedad(v_ad, v_b, 2, 'producto_danado');
  v_sal := (SELECT max(id) FROM salvedades_items WHERE pedido_id = v_b);
  INSERT INTO pedido_historial (pedido_id, usuario_id, campo_modificado, valor_anterior, valor_nuevo, created_at, sucursal_id)
  VALUES (v_b, v_ad, 'items', 'ensayo', 'ensayo', now() + interval '1 second', 1);
  v_stock := (SELECT stock FROM productos WHERE id = v_prod);
  -- MS4 · sin pedir la línea repuesta, la marca se saca y suben 2 u. que la línea no tiene.
  BEGIN
    PERFORM pg_temp.mutar('public.anular_salvedad_solo_marca(bigint,text)',
                          'IF v_linea < v_salvedad.cantidad_original THEN', 'IF false THEN');
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad_solo_marca(%s, ''mutante'')::text', v_sal));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%"success": true%' THEN v_fallas := v_fallas || ('MS4 · S5 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad_solo_marca(%s, ''se editó otro renglón'')::text', v_sal));
  IF v_txt NOT LIKE 'PASA%linea_no_repuesta%'
     OR (SELECT estado_resolucion FROM salvedades_items WHERE id = v_sal) = 'anulada'
     OR NOT EXISTS (SELECT 1 FROM mermas_stock WHERE salvedad_id = v_sal AND anulada_at IS NULL)
     OR (SELECT stock FROM productos WHERE id = v_prod) <> v_stock THEN
    v_fallas := v_fallas || ('S5 · la edición no devolvió la línea: ' || v_txt);
  END IF;

  -- -------------------------------------------- S6 · el lote pasó a sólo traza -
  -- El producto y el lote de S4 (stock 38, lote 38, bolsa 0): venta de 12 (26), dañado por 2, edición a 12 (24) y
  -- el lote pasa a sólo traza (restante 0: las 24 quedan en la bolsa).
  v_b := pg_temp.boleta(v_ad, v_c[12], v_prod2, v_t);
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_b;
  v_txt := pg_temp.salvedad(v_ad, v_b, 2, 'producto_danado');
  v_sal := (SELECT max(id) FROM salvedades_items WHERE pedido_id = v_b);
  PERFORM pg_temp.editar(v_b, v_prod2);
  UPDATE producto_lotes SET cantidad_restante = 0, solo_traza = true WHERE id = v_lote;
  IF v_txt NOT LIKE 'PASA%"success": true%' OR (SELECT stock FROM productos WHERE id = v_prod2) <> 24 THEN
    v_fallas := v_fallas || format('S6 · el caso no se armó: %s (stock %s)', v_txt, (SELECT stock FROM productos WHERE id = v_prod2));
  END IF;
  -- MS5 · sin saltear el lote de traza, el UPDATE choca con su CHECK.
  BEGIN
    PERFORM pg_temp.mutar('public.anular_salvedad_solo_marca(bigint,text)', 'AND NOT l.solo_traza', 'AND true');
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad_solo_marca(%s, ''mutante'')::text', v_sal));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE '23514%' THEN v_fallas := v_fallas || ('MS5 · S6 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad_solo_marca(%s, ''no estaba dañado'')::text', v_sal));
  IF v_txt NOT LIKE 'PASA%"success": true%'
     OR (SELECT stock FROM productos WHERE id = v_prod2) <> 26
     OR (SELECT cantidad_restante FROM producto_lotes WHERE id = v_lote) <> 0 THEN
    v_fallas := v_fallas || format('S6 · lote de traza: %s (stock %s, lote %s; tenía que ser 26 y 0)', v_txt,
                                   (SELECT stock FROM productos WHERE id = v_prod2),
                                   (SELECT cantidad_restante FROM producto_lotes WHERE id = v_lote));
  END IF;

  -- ---------------------------------------- S7 · suelta más un combo del producto -
  v_b := pg_temp.boleta(v_ad, v_c[13], v_prod, v_t);
  INSERT INTO combos (sucursal_id, nombre, fecha_inicio, precio, creado_por)
  VALUES (1, v_tag || ' combo', v_hoy, 1250, v_ad) RETURNING id INTO v_combo;
  -- La línea de combo, después de la suelta (la salvedad va sobre la primera línea).
  INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, sucursal_id, combo_id, precio_sin_combo_unitario)
  VALUES (v_b, v_prod, 5, 250, 1250, 1, v_combo, 250);
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = v_b;
  v_txt := pg_temp.salvedad(v_ad, v_b, 2, 'producto_danado');
  v_sal := (SELECT max(id) FROM salvedades_items WHERE pedido_id = v_b);
  INSERT INTO pedido_historial (pedido_id, usuario_id, campo_modificado, valor_anterior, valor_nuevo, created_at, sucursal_id)
  VALUES (v_b, v_ad, 'items', 'ensayo', 'ensayo', now() + interval '1 second', 1);
  IF v_txt NOT LIKE 'PASA%"success": true%'
     OR (SELECT combo_id FROM salvedades_items WHERE id = v_sal) IS NOT NULL
     OR (SELECT sum(cantidad) FROM pedido_items WHERE pedido_id = v_b) <> 15 THEN
    v_fallas := v_fallas || ('S7 · el caso no se armó: ' || v_txt);
  END IF;
  v_stock := (SELECT stock FROM productos WHERE id = v_prod);
  -- MS6 · sumando las líneas de combo, la línea «está» en 15 ≥ 12 y anula con 2 u. fantasma.
  BEGIN
    PERFORM pg_temp.mutar('public.anular_salvedad_solo_marca(bigint,text)', 'AND pi.combo_id IS NULL', 'AND true');
    v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad_solo_marca(%s, ''mutante'')::text', v_sal));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt NOT LIKE 'PASA%"success": true%' THEN v_fallas := v_fallas || ('MS6 · S7 no muerde: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.anular_salvedad_solo_marca(%s, ''se editó el combo'')::text', v_sal));
  IF v_txt NOT LIKE 'PASA%linea_no_repuesta%'
     OR (SELECT estado_resolucion FROM salvedades_items WHERE id = v_sal) = 'anulada'
     OR (SELECT stock FROM productos WHERE id = v_prod) <> v_stock THEN
    v_fallas := v_fallas || ('S7 · suelta más combo: ' || v_txt);
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · A0 R1 R2 R3 R4 E1 E2 S1 S2 S3 S4 S5 S6 S7 MR1 ME1 ME2 MS1 MS2 MS3 MS4 MS5 MS6 (hoy %s)', v_hoy);
 END;
END
$ensayo$;
