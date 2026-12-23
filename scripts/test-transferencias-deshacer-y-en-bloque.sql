-- Ensayo de aceptación de «Transferencias a verificar»: deshacer un «Entró» (04-5), corregir la forma de pago (04-11) y marcar varias
-- juntas (M2, paso 1).
--
-- Un único DO que arma sus propios datos en la sucursal 1 y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro.
-- Cada caso imprime su línea: «pasa» o «NO PASA». Usa el día argentino (`_tablero_hoy()`), nunca CURRENT_DATE.
--
-- Las funciones que pide:
--   deshacer_entro_transferencia(p_id bigint, p_motivo text) → {id, estado: 'a_verificar'}. Sólo un admin (decisión del dueño, 22/12).
--   marcar_transferencias_entro(p_ids bigint[]) → {marcadas: [id], ya_estaban: [id], no_marcadas: [{id, motivo}]}. Marca las que puede y
--     dice cuáles no y por qué; una «No entró» sin decidir no se marca en grupo.
--   transferencias_a_verificar() suma, por fila, entro_deshecho_motivo y entro_deshecho_por_nombre (null si nunca se deshizo).
--
-- Gente: AD admin; AD2 admin sólo de la sucursal 2; E y E2 encargados; T chofer; PV preventista; DP depósito.
--
--   DE1..DE10 · deshacer un «Entró».    FO1..FO10 · corregir la forma de pago.    BL1..BL9 · marcar varias juntas.    PE1..PE3 · permisos.

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'TD ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_ad2    uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_e2     uuid := gen_random_uuid();
  v_t      uuid := gen_random_uuid();
  v_pv     uuid := gen_random_uuid();
  v_dp     uuid := gen_random_uuid();
  v_c      bigint[] := '{}';
  v_prod   bigint;
  v_emp    bigint;
  v_id     bigint;
  v_i      int;
  v_tv     bigint;
  v_tv2    bigint;
  v_b      bigint[] := '{}';
  v_raiz   bigint;
  v_pz     bigint;
  v_foto   text;
  v_txt    text;
  v_txt2   text;
  v_j      jsonb;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'td-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', u.suc), jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_ad, 'admin', 'AD', 1), (v_ad2, 'admin', 'AD2', 2), (v_e, 'encargado', 'E', 1), (v_e2, 'encargado', 'E2', 1),
                 (v_t, 'transportista', 'T', 1), (v_pv, 'preventista', 'PV', 1), (v_dp, 'deposito', 'DP', 1)) AS u(id, rol, que, suc);
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id)
  VALUES (1, v_tag || ' T', 'transportista', v_ad, v_t) RETURNING id INTO v_emp;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' prod', 100, 100000, 1, 1) RETURNING id INTO v_prod;
  FOR v_i IN 1 .. 14 LOOP
    INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
    VALUES (v_tag || ' C' || v_i, v_tag || ' C' || v_i, 'Calle TD ' || v_i, 1) RETURNING id INTO v_id;
    v_c := v_c || v_id;
  END LOOP;

  -- ---------------------------------------------------------------- helpers -
  CREATE OR REPLACE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint DEFAULT 1) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims', CASE WHEN p_uid IS NULL THEN ''
                         ELSE json_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
    PERFORM set_config('request.headers', CASE WHEN p_uid IS NULL THEN '' ELSE json_build_object('x-sucursal-id', p_suc::text)::text END, true);
    IF p_uid IS NULL THEN EXECUTE 'RESET ROLE'; ELSE EXECUTE 'SET LOCAL ROLE authenticated'; END IF;
  END $f$;
  -- Corre p_sql como p_uid: 'PASA <resultado>' o '<sqlstate> <mensaje>'.
  CREATE OR REPLACE FUNCTION pg_temp.r(p_uid uuid, p_sql text, p_suc bigint DEFAULT 1) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM pg_temp.como(p_uid, p_suc);
    BEGIN
      EXECUTE p_sql INTO v;
      v := 'PASA ' || COALESCE(v, '');
    EXCEPTION WHEN OTHERS THEN v := SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL);
    RETURN v;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.caso(p_frase text, p_ok boolean, p_detalle text DEFAULT NULL) RETURNS text[] LANGUAGE plpgsql AS $f$
  BEGIN
    IF COALESCE(p_ok, false) THEN
      RAISE NOTICE '  pasa    · %', p_frase;
      RETURN '{}'::text[];
    END IF;
    RAISE NOTICE '  NO PASA · % ← %', p_frase, left(COALESCE(p_detalle, 'sin detalle'), 300);
    RETURN ARRAY[p_frase || ' ← ' || left(COALESCE(p_detalle, 'sin detalle'), 300)];
  END $f$;
  -- Una boleta de $ p_total, repartida por p_t (o de la oficina si es NULL), y su cobro entero por p_forma, con su referencia.
  CREATE OR REPLACE FUNCTION pg_temp.boleta(p_cli bigint, p_total numeric, p_ad uuid, p_t uuid) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v_id bigint;
  BEGIN
    INSERT INTO public.pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id)
    VALUES (p_cli, public._tablero_hoy(), 'asignado', p_total, 0, 'pendiente', 'app', p_ad, p_ad, 1, p_t) RETURNING id INTO v_id;
    RETURN v_id;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.cobrar(p_uid uuid, p_ped bigint, p_forma text) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_uid, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy(), NULL, %L)::text', p_ped,
             jsonb_build_array(jsonb_build_object('monto', (SELECT total FROM public.pedidos WHERE id = p_ped), 'forma_pago', p_forma)), 'ref ' || p_ped));
  $f$;
  -- La transferencia a verificar de una boleta.
  CREATE OR REPLACE FUNCTION pg_temp.tv(p_ped bigint) RETURNS bigint LANGUAGE sql VOLATILE AS $f$
    SELECT tp.transferencia_id FROM public.transferencia_pagos tp JOIN public.pagos p ON p.id = tp.pago_id
     WHERE p.pedido_id = p_ped ORDER BY tp.transferencia_id DESC LIMIT 1;
  $f$;
  -- Una boleta nueva cobrada por p_cobra por transferencia: su transferencia.
  CREATE OR REPLACE FUNCTION pg_temp.transf(p_cli bigint, p_total numeric, p_ad uuid, p_cobra uuid) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v_b bigint; v_r text; v_tv bigint;
  BEGIN
    v_b := pg_temp.boleta(p_cli, p_total, p_ad, CASE WHEN EXISTS (SELECT 1 FROM public.perfiles WHERE id = p_cobra AND rol = 'transportista') THEN p_cobra END);
    v_r := pg_temp.cobrar(p_cobra, v_b, 'transferencia');
    v_tv := pg_temp.tv(v_b);
    IF v_tv IS NULL THEN RAISE EXCEPTION 'no se armó la transferencia: %', v_r; END IF;
    RETURN v_tv;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.marcar(p_uid uuid, p_tv bigint, p_res text, p_dec text DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_uid, format('SELECT public.marcar_transferencia(%s, %L, %L, NULL)::text', p_tv, p_res, p_dec));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.deshacer(p_uid uuid, p_tv bigint, p_motivo text, p_suc bigint DEFAULT 1) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_uid, format('SELECT public.deshacer_entro_transferencia(p_id => %s, p_motivo => %L)::text', p_tv, p_motivo), p_suc);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.grupo(p_uid uuid, p_ids bigint[], p_suc bigint DEFAULT 1) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_uid, format('SELECT public.marcar_transferencias_entro(p_ids => %L::bigint[])::text', p_ids), p_suc);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.forma(p_uid uuid, p_pago bigint, p_forma text) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_uid, format('SELECT public.actualizar_forma_pago_pago(%s, %L)::text', p_pago, p_forma));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.estado(p_tv bigint) RETURNS text LANGUAGE sql VOLATILE AS $f$
    SELECT COALESCE((SELECT estado FROM public.transferencias_verificacion WHERE id = p_tv), '<no está>');
  $f$;
  -- La fila de la lista de pendientes, como la ve p_uid (NULL si no está).
  CREATE OR REPLACE FUNCTION pg_temp.fila(p_uid uuid, p_tv bigint) RETURNS jsonb LANGUAGE plpgsql VOLATILE AS $f$
  DECLARE v text := pg_temp.r(p_uid, 'SELECT public.transferencias_a_verificar(false)::text');
  BEGIN
    RETURN (SELECT i FROM jsonb_array_elements(substr(v, 6)::jsonb->'items') i WHERE (i->>'id')::bigint = p_tv);
  END $f$;
  -- Cuántas transferencias a verificar tiene un cliente en la lista, por cuánta plata (lo que se busca en el banco) y cuánto sigue cobrado.
  CREATE OR REPLACE FUNCTION pg_temp.en_lista(p_uid uuid, p_cli bigint) RETURNS text LANGUAGE plpgsql VOLATILE AS $f$
  DECLARE v text := pg_temp.r(p_uid, 'SELECT public.transferencias_a_verificar(false)::text');
  BEGIN
    RETURN (SELECT format('%s por %s (sigue cobrado %s)', count(*), COALESCE(sum((i->>'monto')::numeric), 0)::numeric(14,2),
                          COALESCE(sum((i->>'monto_vivo')::numeric), 0)::numeric(14,2))
              FROM jsonb_array_elements(substr(v, 6)::jsonb->'items') i WHERE (i->>'cliente_id')::bigint = p_cli);
  END $f$;
  -- Toda la plata: pagos, boletas, saldos, movimientos de Personal y el efectivo a entregar de T.
  CREATE OR REPLACE FUNCTION pg_temp.plata(p_t uuid) RETURNS text LANGUAGE sql VOLATILE AS $f$
    SELECT md5(concat_ws('|', (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM public.pagos p)::text,
                         (SELECT jsonb_agg(jsonb_build_array(p.id, p.total, p.monto_pagado, p.estado_pago) ORDER BY p.id) FROM public.pedidos p)::text,
                         (SELECT jsonb_agg(jsonb_build_array(c.id, c.saldo_cuenta) ORDER BY c.id) FROM public.clientes c)::text,
                         (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM public.empleado_movimientos m)::text,
                         (SELECT jsonb_agg(to_jsonb(tp) ORDER BY tp.pago_id) FROM public.transferencia_pagos tp)::text,
                         public._rendicion_efectivo_a_entregar(1, p_t, public._tablero_hoy())::text));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.ids(p jsonb) RETURNS bigint[] LANGUAGE sql IMMUTABLE AS $f$
    SELECT COALESCE(array_agg(x::bigint ORDER BY x::bigint), '{}') FROM jsonb_array_elements_text(COALESCE(p, '[]'::jsonb)) x;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.motivo(p jsonb, p_tv bigint) RETURNS text LANGUAGE sql IMMUTABLE AS $f$
    SELECT x->>'motivo' FROM jsonb_array_elements(COALESCE(p->'no_marcadas', '[]'::jsonb)) x WHERE (x->>'id')::bigint = p_tv;
  $f$;

  -- ==================================================== 04-5 · deshacer ===
  v_tv := pg_temp.transf(v_c[1], 5000, v_ad, v_t);
  v_txt := pg_temp.marcar(v_e, v_tv, 'entro');
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_tv) <> 'entro' THEN RAISE EXCEPTION 'DE no se armó: %', v_txt; END IF;
  v_foto := pg_temp.plata(v_t);

  v_txt := pg_temp.deshacer(v_e, v_tv, 'me equivoqué');
  v_fallas := v_fallas || pg_temp.caso('DE1 · si un encargado quiere deshacer un «Entró», aunque lo haya marcado él, se le rechaza y sigue en «Entró»',
                                       v_txt LIKE '42501 %' AND v_txt ~* 'admin' AND pg_temp.estado(v_tv) = 'entro', v_txt);
  v_txt := '';
  FOREACH v_txt2 IN ARRAY ARRAY[v_t, v_pv, v_dp]::text[] LOOP
    v_txt := v_txt || pg_temp.deshacer(v_txt2::uuid, v_tv, 'porque sí') || ' ; ';
  END LOOP;
  v_fallas := v_fallas || pg_temp.caso('DE2 · si lo intenta un chofer, un preventista o el depósito, se rechaza',
                                       v_txt ~ '^42501 (?!permission denied).* ; 42501 (?!permission denied).* ; 42501 (?!permission denied).* ; $' AND pg_temp.estado(v_tv) = 'entro', v_txt);
  v_txt := pg_temp.deshacer(v_ad, v_tv, NULL) || ' ; ' || pg_temp.deshacer(v_ad, v_tv, '   ');
  v_fallas := v_fallas || pg_temp.caso('DE3 · si el admin no escribe por qué, no se deshace',
                                       v_txt ~ '^22023 .* ; 22023 .*$' AND pg_temp.estado(v_tv) = 'entro', v_txt);
  v_txt := pg_temp.deshacer(v_ad2, v_tv, 'no es mía', 2);
  v_fallas := v_fallas || pg_temp.caso('DE4 · un admin parado en otra sucursal no puede deshacerla',
                                       v_txt LIKE 'P0002 %' AND pg_temp.estado(v_tv) = 'entro', v_txt);

  v_txt := pg_temp.deshacer(v_ad, v_tv, '  no estaba en el banco  ');
  v_j := pg_temp.fila(v_e, v_tv);
  v_fallas := v_fallas || pg_temp.caso('DE5 · si el admin deshace un «Entró» con su motivo, vuelve a la lista «a verificar»',
                                       v_txt LIKE 'PASA %' AND substr(v_txt, 6)::jsonb->>'estado' = 'a_verificar' AND pg_temp.estado(v_tv) = 'a_verificar'
                                       AND v_j->>'estado' = 'a_verificar' AND v_j->>'marcada_por_nombre' IS NULL AND v_j->>'marcada_at' IS NULL, format('%s; en la lista %s', v_txt, v_j));
  v_fallas := v_fallas || pg_temp.caso('DE6 · deshacerlo no toca ningún pago, boleta, saldo de cliente, cuenta de Personal ni la caja del chofer',
                                       v_txt LIKE 'PASA %' AND pg_temp.plata(v_t) = v_foto, v_txt);
  v_fallas := v_fallas || pg_temp.caso('DE7 · queda dicho en la lista quién lo deshizo y por qué, y también en el historial de auditoría',
                                       v_j->>'entro_deshecho_motivo' = 'no estaba en el banco' AND v_j->>'entro_deshecho_por_nombre' = v_tag || ' AD'
                                       AND EXISTS (SELECT 1 FROM audit_logs a WHERE a.tabla = 'transferencias_verificacion' AND a.registro_id = v_tv::text AND a.usuario_id = v_ad
                                                    AND a.old_data->>'estado' = 'entro' AND a.new_data->>'estado' = 'a_verificar' AND a.new_data::text LIKE '%no estaba en el banco%'),
                                       format('en la lista %s', v_j));
  -- Lo que sigue: se marca «No entró» y el admin decide, como cualquiera. Y una que no está en «Entró» no se deshace.
  v_txt := pg_temp.deshacer(v_ad, v_tv, 'otra vez');
  v_txt2 := pg_temp.marcar(v_e, v_tv, 'no_entro');
  v_txt := v_txt || ' ; ' || pg_temp.deshacer(v_ad, v_tv, 'otra vez');
  v_fallas := v_fallas || pg_temp.caso('DE8 · si la transferencia está «a verificar» o en «No entró», no hay «Entró» que deshacer y se rechaza',
                                       v_txt ~ '^22023 .* ; 22023 .*$' AND pg_temp.estado(v_tv) = 'no_entro', format('%s (no entró: %s)', v_txt, v_txt2));
  v_txt := pg_temp.marcar(v_ad, v_tv, 'no_entro', 'cliente');
  v_fallas := v_fallas || pg_temp.caso('DE9 · después de deshacerlo se puede marcar «No entró · la debe el cliente» y la boleta vuelve a deber',
                                       v_txt LIKE 'PASA %' AND (SELECT saldo_cuenta FROM clientes WHERE id = v_c[1]) = 5000, v_txt);
  -- «Entró» porque «Apareció la plata»: ya movió plata al volver. No se deshace por acá.
  v_txt2 := pg_temp.r(v_ad, format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció'')::text', v_tv));
  v_foto := pg_temp.plata(v_t);
  v_txt := pg_temp.deshacer(v_ad, v_tv, 'al final no');
  v_fallas := v_fallas || pg_temp.caso('DE10 · una que está en «Entró» porque «Apareció la plata» no se deshace por acá: se rechaza y no cambia nada',
                                       v_txt LIKE '22023 %' AND pg_temp.estado(v_tv) = 'entro' AND pg_temp.plata(v_t) = v_foto, format('%s (apareció: %s)', v_txt, v_txt2));
  -- El cruce con la forma de pago: como ese «Entró» no se deshace, el rechazo no puede mandar a deshacerlo. Dice el camino que hay, y anda.
  SELECT tp.pago_id INTO v_pz FROM transferencia_pagos tp JOIN pagos p ON p.id = tp.pago_id WHERE tp.transferencia_id = v_tv;
  v_txt := pg_temp.forma(v_ad, v_pz, 'efectivo') || ' ; ' || pg_temp.forma(v_e, v_pz, 'efectivo');
  v_fallas := v_fallas || pg_temp.caso('FO9 · si está en «Entró» porque «Apareció la plata», pasarla a efectivo se rechaza y dice de anular el pago y cargarlo de nuevo, no de deshacer el «Entró»',
                                       v_txt ~* '^22023 [^;]*apareció la plata[^;]*anular el pago[^;]* ; 22023 [^;]*apareció la plata[^;]*anular el pago'
                                       AND v_txt !~* 'deshacer el' AND (SELECT forma_pago FROM pagos WHERE id = v_pz) = 'transferencia'
                                       AND pg_temp.estado(v_tv) = 'entro' AND pg_temp.plata(v_t) = v_foto, format('pago %s: %s', v_pz, v_txt));
  SELECT pedido_id INTO v_id FROM pagos WHERE id = v_pz;
  v_txt := pg_temp.r(v_ad, format('WITH d AS (DELETE FROM public.pagos WHERE id = %s RETURNING id) SELECT count(*)::text FROM d', v_pz));
  v_txt2 := pg_temp.cobrar(v_ad, v_id, 'efectivo');
  v_fallas := v_fallas || pg_temp.caso('FO10 · ese camino anda: un admin anula el pago, lo carga en efectivo, y la boleta queda paga una sola vez',
                                       v_txt = 'PASA 1' AND v_txt2 LIKE 'PASA %' AND NOT EXISTS (SELECT 1 FROM pagos WHERE id = v_pz)
                                       AND (SELECT string_agg(forma_pago || ' ' || monto, ',') FROM pagos WHERE pedido_id = v_id) = 'efectivo 5000.00'
                                       AND (SELECT monto_pagado = total FROM pedidos WHERE id = v_id)
                                       AND (SELECT saldo_cuenta FROM clientes WHERE id = v_c[1]) = 0, format('anular: %s; cobrar: %s', v_txt, v_txt2));

  -- ================================================ 04-11 · corregir la forma ===
  -- C2 pagó $ 3.000 a cuenta en efectivo y una compra de $ 3.000 se los llevó enteros. Era una transferencia.
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pago_cliente_fifo(p_cliente_id => %s, p_monto => 3000, p_forma_pago => ''efectivo'', '
                                  || 'p_fecha => public._tablero_hoy())::text', v_c[2]));
  PERFORM set_config('app.omitir_minimo_pedido', '1', true);
  v_txt := v_txt || pg_temp.r(v_ad, format('SELECT public.crear_pedido_completo(%s, 3000, %L, %L::jsonb, ''ensayo TD'')::text', v_c[2], v_ad,
                                jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 30, 'precio_unitario', 100))));
  PERFORM set_config('app.omitir_minimo_pedido', '', true);
  SELECT id INTO v_raiz FROM pagos WHERE cliente_id = v_c[2] AND pago_origen_id IS NULL AND de_saldo_a_favor AND pedido_id IS NOT NULL;
  IF v_raiz IS NULL OR (SELECT count(*) FROM pagos WHERE cliente_id = v_c[2]) <> 1 THEN RAISE EXCEPTION 'FO1 no se armó: %', v_txt; END IF;
  v_txt := pg_temp.forma(v_ad, v_raiz, 'transferencia');
  v_txt2 := pg_temp.en_lista(v_e, v_c[2]);
  v_fallas := v_fallas || pg_temp.caso('FO1 · si un saldo a favor que ya pagó una boleta se corrige de efectivo a transferencia, aparece para verificar, una sola vez y por su monto',
                                       v_txt LIKE 'PASA %' AND v_txt2 = '1 por 3000.00 (sigue cobrado 3000.00)', format('%s; en la lista: %s', v_txt, v_txt2));
  v_txt := pg_temp.forma(v_ad, v_raiz, 'efectivo') || ' ; ' || pg_temp.en_lista(v_e, v_c[2]);
  v_txt2 := pg_temp.forma(v_ad, v_raiz, 'transferencia') || ' ; ' || pg_temp.en_lista(v_e, v_c[2]);
  v_fallas := v_fallas || pg_temp.caso('FO2 · si se vuelve a efectivo sale de la lista, y si se corrige otra vez vuelve a estar una sola vez',
                                       v_txt LIKE 'PASA % ; 0 por 0.00 %' AND v_txt2 LIKE 'PASA % ; 1 por 3000.00 (sigue cobrado 3000.00)', format('%s | %s', v_txt, v_txt2));

  -- C3 y C13 pagaron $ 5.000 a cuenta en efectivo: una compra se llevó $ 3.000 (un pedazo) y otra, los $ 2.000 que quedaban. Era una
  -- transferencia de $ 5.000. En C3 se corrige primero el pago y después el pedazo; en C13, al revés.
  v_txt2 := '';
  FOREACH v_id IN ARRAY ARRAY[v_c[3], v_c[13]] LOOP
    v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pago_cliente_fifo(p_cliente_id => %s, p_monto => 5000, p_forma_pago => ''efectivo'', '
                                    || 'p_fecha => public._tablero_hoy())::text', v_id));
    PERFORM set_config('app.omitir_minimo_pedido', '1', true);
    FOR v_i IN 1 .. 2 LOOP
      v_txt := v_txt || pg_temp.r(v_ad, format('SELECT public.crear_pedido_completo(%s, %s, %L, %L::jsonb, ''ensayo TD'')::text', v_id, CASE v_i WHEN 1 THEN 3000 ELSE 2000 END, v_ad,
                                    jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', CASE v_i WHEN 1 THEN 30 ELSE 20 END, 'precio_unitario', 100))));
    END LOOP;
    PERFORM set_config('app.omitir_minimo_pedido', '', true);
    SELECT id INTO v_raiz FROM pagos WHERE cliente_id = v_id AND pago_origen_id IS NULL;
    SELECT id INTO v_pz FROM pagos WHERE cliente_id = v_id AND pago_origen_id = v_raiz;
    IF v_pz IS NULL OR (SELECT count(*) FROM pagos WHERE cliente_id = v_id AND de_saldo_a_favor AND pedido_id IS NOT NULL) <> 2 THEN RAISE EXCEPTION 'FO3 no se armó: %', v_txt; END IF;
    v_txt := left(pg_temp.forma(v_ad, CASE v_id WHEN v_c[3] THEN v_raiz ELSE v_pz END, 'transferencia'), 4)
             || ' ' || left(pg_temp.forma(v_ad, CASE v_id WHEN v_c[3] THEN v_pz ELSE v_raiz END, 'transferencia'), 4);
    v_txt2 := v_txt2 || format('%s, en la lista %s; ', v_txt, pg_temp.en_lista(v_e, v_id));
  END LOOP;
  v_fallas := v_fallas || pg_temp.caso('FO3 · si ese saldo se había repartido en dos boletas y se corrigen los dos pagos, es UNA transferencia por los $ 5.000, no dos',
                                       v_txt2 = repeat('PASA PASA, en la lista 1 por 5000.00 (sigue cobrado 5000.00); ', 2), v_txt2);

  -- C4 pagó $ 5.000 a cuenta por transferencia y compró dos veces: los pedazos no son transferencias nuevas.
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pago_cliente_fifo(p_cliente_id => %s, p_monto => 5000, p_forma_pago => ''transferencia'', '
                                  || 'p_fecha => public._tablero_hoy(), p_referencia => ''op C4'')::text', v_c[4]));
  PERFORM set_config('app.omitir_minimo_pedido', '1', true);
  FOR v_i IN 1 .. 2 LOOP
    v_txt := v_txt || pg_temp.r(v_ad, format('SELECT public.crear_pedido_completo(%s, 2500, %L, %L::jsonb, ''ensayo TD'')::text', v_c[4], v_ad,
                                  jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 25, 'precio_unitario', 100))));
  END LOOP;
  PERFORM set_config('app.omitir_minimo_pedido', '', true);
  v_txt2 := pg_temp.en_lista(v_e, v_c[4]);
  v_fallas := v_fallas || pg_temp.caso('FO4 · un pago a cuenta por transferencia que se reparte entre dos compras sigue siendo una sola transferencia',
                                       v_txt2 = '1 por 5000.00 (sigue cobrado 5000.00)' AND (SELECT count(*) FROM transferencias_verificacion WHERE cliente_id = v_c[4]) = 1
                                       AND (SELECT count(*) FROM pagos WHERE cliente_id = v_c[4] AND de_saldo_a_favor) = 2, format('%s; en la lista: %s', v_txt, v_txt2));

  -- C5: una transferencia de T ya marcada «Entró» que se quiere pasar a efectivo.
  v_tv := pg_temp.transf(v_c[5], 1000, v_ad, v_t);
  v_txt := pg_temp.marcar(v_e, v_tv, 'entro');
  SELECT tp.pago_id INTO v_raiz FROM transferencia_pagos tp WHERE tp.transferencia_id = v_tv;
  v_txt := pg_temp.forma(v_ad, v_raiz, 'efectivo') || ' ; ' || pg_temp.forma(v_e, v_raiz, 'efectivo');
  v_fallas := v_fallas || pg_temp.caso('FO5 · si una transferencia ya está en «Entró», pasarla a efectivo se rechaza (admin y encargado) y dice que primero un admin la deshaga',
                                       v_txt ~* '^22023 [^;]*Entró[^;]*desha[^;]* ; 22023 [^;]*Entró[^;]*desha' AND v_txt ~* 'admin'
                                       AND (SELECT forma_pago FROM pagos WHERE id = v_raiz) = 'transferencia' AND pg_temp.estado(v_tv) = 'entro', v_txt);
  v_tv2 := pg_temp.transf(v_c[14], 1000, v_ad, v_t);
  v_txt2 := pg_temp.marcar(v_e, v_tv2, 'entro');
  SELECT tp.pago_id INTO v_pz FROM transferencia_pagos tp WHERE tp.transferencia_id = v_tv2;
  v_txt := pg_temp.r(v_ad, format('SELECT public.corregir_cobro_rendicion(p_pago_id => %s, p_forma_pago => ''efectivo'', p_cobrado_por => NULL, p_motivo => ''era efectivo'')::text', v_pz));
  v_fallas := v_fallas || pg_temp.caso('FO6 · lo mismo si se corrige desde la rendición del chofer',
                                       v_txt ~* '^22023 .*Entró.*desha' AND (SELECT forma_pago FROM pagos WHERE id = v_pz) = 'transferencia', v_txt);
  v_txt := pg_temp.deshacer(v_ad, v_tv, 'era efectivo');
  v_txt2 := pg_temp.forma(v_ad, v_raiz, 'efectivo');
  v_fallas := v_fallas || pg_temp.caso('FO7 · después de deshacer el «Entró», el pago pasa a efectivo y sale de la lista',
                                       v_txt LIKE 'PASA %' AND v_txt2 LIKE 'PASA %' AND (SELECT forma_pago FROM pagos WHERE id = v_raiz) = 'efectivo'
                                       AND pg_temp.estado(v_tv) = '<no está>', format('deshacer: %s; a efectivo: %s; quedó %s', v_txt, v_txt2, pg_temp.estado(v_tv)));
  -- El pedazo de una transferencia ya marcada: es la misma plata (la de C4).
  SELECT id INTO v_tv FROM transferencias_verificacion WHERE cliente_id = v_c[4];
  v_txt := pg_temp.marcar(v_e, v_tv, 'entro');
  SELECT id INTO v_pz FROM pagos WHERE cliente_id = v_c[4] AND pago_origen_id IS NOT NULL ORDER BY id LIMIT 1;
  v_txt := pg_temp.forma(v_ad, v_pz, 'efectivo');
  v_fallas := v_fallas || pg_temp.caso('FO8 · tampoco se puede pasar a efectivo una parte de una transferencia ya marcada «Entró»',
                                       v_txt ~* '^22023 .*Entró.*desha' AND (SELECT forma_pago FROM pagos WHERE id = v_pz) = 'transferencia', v_txt);

  -- ================================================== marcar varias juntas ===
  v_b := '{}';
  FOR v_i IN 1 .. 3 LOOP v_b := v_b || pg_temp.transf(v_c[5 + v_i], 1000 * v_i, v_ad, v_t); END LOOP;
  v_foto := pg_temp.plata(v_t);
  v_txt := pg_temp.grupo(v_e, v_b[1:3]);
  v_j := CASE WHEN v_txt LIKE 'PASA %' THEN substr(v_txt, 6)::jsonb END;
  v_fallas := v_fallas || pg_temp.caso('BL1 · si el encargado marca tres juntas, las tres quedan en «Entró» a su nombre con una sola llamada',
                                       pg_temp.ids(v_j->'marcadas') = v_b AND v_j->'no_marcadas' = '[]'::jsonb
                                       AND (SELECT count(*) FROM transferencias_verificacion WHERE id = ANY (v_b) AND estado = 'entro' AND verificada_por = v_e AND verificada_at IS NOT NULL) = 3, v_txt);
  v_fallas := v_fallas || pg_temp.caso('BL2 · marcarlas juntas no mueve plata', v_j IS NOT NULL AND pg_temp.plata(v_t) = v_foto, v_txt);
  v_txt := pg_temp.grupo(v_e2, v_b);
  v_j := CASE WHEN v_txt LIKE 'PASA %' THEN substr(v_txt, 6)::jsonb END;
  v_fallas := v_fallas || pg_temp.caso('BL3 · si se toca dos veces, o ya las había marcado otro, no falla: avisa que ya estaban y no cambia quién las marcó',
                                       pg_temp.ids(v_j->'ya_estaban') = v_b AND v_j->'marcadas' = '[]'::jsonb AND v_j->'no_marcadas' = '[]'::jsonb
                                       AND (SELECT count(*) FROM transferencias_verificacion WHERE id = ANY (v_b) AND verificada_por = v_e) = 3, v_txt);

  -- Un grupo con una buena, una que cobró el mismo encargado, una «No entró» sin decidir, una ya decidida, y una que no existe.
  v_tv := pg_temp.transf(v_c[9], 1000, v_ad, v_t);
  v_b := ARRAY[v_tv, pg_temp.transf(v_c[10], 1000, v_ad, v_e), pg_temp.transf(v_c[11], 1000, v_ad, v_t), pg_temp.transf(v_c[12], 1000, v_ad, v_t), 999999999];
  v_txt := pg_temp.marcar(v_e2, v_b[3], 'no_entro') || pg_temp.marcar(v_ad, v_b[4], 'no_entro', 'chofer');
  v_foto := pg_temp.plata(v_t);
  v_txt := pg_temp.grupo(v_e, v_b);
  v_j := CASE WHEN v_txt LIKE 'PASA %' THEN substr(v_txt, 6)::jsonb END;
  v_fallas := v_fallas || pg_temp.caso('BL4 · si una del grupo la cobró el mismo encargado, ésa no se marca y se le dice por qué; las otras sí',
                                       pg_temp.ids(v_j->'marcadas') = ARRAY[v_tv] AND pg_temp.estado(v_tv) = 'entro' AND pg_temp.estado(v_b[2]) = 'a_verificar'
                                       AND pg_temp.motivo(v_j, v_b[2]) ~* 'cobraste vos', v_txt);
  v_fallas := v_fallas || pg_temp.caso('BL5 · si otra ya no se puede marcar (la pusieron en «No entró» o no está), tampoco se marca, se dice por qué y no se mueve plata',
                                       jsonb_array_length(v_j->'no_marcadas') = 4 AND pg_temp.motivo(v_j, v_b[3]) ~* 'No entró' AND pg_temp.motivo(v_j, v_b[4]) ~* 'quién la debe'
                                       AND btrim(COALESCE(pg_temp.motivo(v_j, 999999999), '')) <> ''
                                       AND pg_temp.estado(v_b[3]) = 'no_entro' AND pg_temp.estado(v_b[4]) = 'no_entro' AND pg_temp.plata(v_t) = v_foto, v_txt);
  v_txt := pg_temp.grupo(v_ad, v_b[2:3]);
  v_j := CASE WHEN v_txt LIKE 'PASA %' THEN substr(v_txt, 6)::jsonb END;
  v_fallas := v_fallas || pg_temp.caso('BL6 · el admin sí marca en grupo la que cobró el encargado, pero una «No entró» no se pasa a «Entró» en grupo: se corrige de a una',
                                       pg_temp.ids(v_j->'marcadas') = ARRAY[v_b[2]] AND pg_temp.motivo(v_j, v_b[3]) ~* 'No entró' AND pg_temp.estado(v_b[3]) = 'no_entro', v_txt);
  v_txt := pg_temp.grupo(v_ad, '{}') || ' ; ' || pg_temp.grupo(v_ad, NULL);
  v_fallas := v_fallas || pg_temp.caso('BL7 · sin ninguna elegida, se rechaza', v_txt ~ '^22023 .* ; 22023 .*$', v_txt);
  v_tv2 := pg_temp.transf(v_c[9], 700, v_ad, v_t);
  v_txt := pg_temp.grupo(v_ad2, ARRAY[v_tv2], 2);
  v_j := CASE WHEN v_txt LIKE 'PASA %' THEN substr(v_txt, 6)::jsonb END;
  v_fallas := v_fallas || pg_temp.caso('BL8 · un admin parado en otra sucursal no marca las de ésta',
                                       v_j->'marcadas' = '[]'::jsonb AND pg_temp.motivo(v_j, v_tv2) IS NOT NULL AND pg_temp.estado(v_tv2) = 'a_verificar', v_txt);
  v_txt := '';
  FOREACH v_txt2 IN ARRAY ARRAY[v_t, v_pv, v_dp]::text[] LOOP
    v_txt := v_txt || pg_temp.grupo(v_txt2::uuid, ARRAY[v_tv2]) || ' ; ';
  END LOOP;
  v_fallas := v_fallas || pg_temp.caso('BL9 · un chofer, un preventista o el depósito no marcan en grupo',
                                       v_txt ~ '^42501 (?!permission denied).* ; 42501 (?!permission denied).* ; 42501 (?!permission denied).* ; $' AND pg_temp.estado(v_tv2) = 'a_verificar', v_txt);

  -- ============================================================= permisos ===
  SELECT string_agg(f || CASE WHEN to_regprocedure(f) IS NULL THEN ' no existe'
                              WHEN has_function_privilege('anon', to_regprocedure(f), 'EXECUTE') THEN ' la alcanza anon'
                              WHEN NOT has_function_privilege('authenticated', to_regprocedure(f), 'EXECUTE') THEN ' no la puede usar la app'
                              WHEN NOT (SELECT p.prosecdef AND p.proconfig::text ~ 'search_path=public, ?pg_temp' FROM pg_proc p WHERE p.oid = to_regprocedure(f)) THEN ' sin el search_path de siempre' END, ' ; ')
    INTO v_txt FROM unnest(ARRAY['public.deshacer_entro_transferencia(bigint,text)', 'public.marcar_transferencias_entro(bigint[])']) f;
  v_fallas := v_fallas || pg_temp.caso('PE1 · las dos funciones nuevas las usa quien inició sesión y nadie sin sesión', v_txt IS NULL, v_txt);
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v_txt FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname ~ 'transferencia'
     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR (p.proname LIKE '\_%' AND has_function_privilege('authenticated', p.oid, 'EXECUTE')));
  v_fallas := v_fallas || pg_temp.caso('PE2 · ninguna función de transferencias queda abierta a quien no inició sesión, ni las internas a la app', v_txt IS NULL, v_txt);
  -- El celular con la versión anterior: los mismos nombres de parámetros y lo que lee de la respuesta.
  v_txt := pg_temp.r(v_e, 'SELECT public.transferencias_a_verificar(p_todas => false)::text');
  SELECT i INTO v_j FROM jsonb_array_elements(substr(v_txt, 6)::jsonb->'items') i WHERE (i->>'id')::bigint = v_tv2;
  v_txt := pg_temp.r(v_e, format('SELECT public.marcar_transferencia(p_id => %s, p_resultado => ''entro'', p_decision => NULL, p_observacion => NULL)::text', v_tv2));
  v_fallas := v_fallas || pg_temp.caso('PE3 · un celular con la versión anterior de la app sigue viendo la lista y marcando de a una',
                                       v_txt LIKE 'PASA %' AND pg_temp.estado(v_tv2) = 'entro' AND (v_j->>'monto')::numeric = 700
                                       AND v_j ?& ARRAY['id', 'fecha', 'dias', 'vencida', 'monto', 'monto_vivo', 'redondeo_cobro', 'redondeo_anulado', 'pedidos', 'referencia', 'estado', 'decision',
                                                        'decision_revertida', 'cargo_sin_ajustar', 'observacion', 'cliente_nombre', 'cobrado_por_nombre', 'cobrado_por_admin', 'cobrado_por_mi', 'marcada_por_nombre']
                                       AND (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN ('marcar_transferencia', 'transferencias_a_verificar', 'deshacer_no_entro_transferencia')) = 3,
                                       format('%s; %s', v_txt, v_j));

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = format('ENSAYO FALLÓ · %s casos: ', cardinality(v_fallas)) || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK', MESSAGE = 'ENSAYO OK · DE1-DE10 FO1-FO10 BL1-BL9 PE1-PE3';
 EXCEPTION
   WHEN SQLSTATE 'ZZ0OK' OR SQLSTATE 'ZZ0FA' THEN RAISE;
   WHEN OTHERS THEN
     RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ (error inesperado): ' || SQLERRM;
 END;
END
$ensayo$;
