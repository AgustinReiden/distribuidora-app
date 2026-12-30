-- Ensayo de aceptación: lo que se devuelve de una transferencia ya marcada «Entró» queda a favor del cliente (04-4), y corregir a
-- transferencia un pedazo de un saldo a favor se verifica (#1826).
--
-- Un único DO que arma sus propios datos y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro.
-- Cada caso imprime su línea: «pasa» o «NO PASA». Usa el día argentino (`_tablero_hoy()`), nunca CURRENT_DATE.
--
-- La regla: cuando baja el total de una boleta cobrada, el cobro por transferencia que está en «Entró» no se recorta: lo que sobra se
-- suelta como saldo a favor del cliente (un pedazo de ese pago, en la misma transferencia) y paga por fecha sus otras boletas abiertas.
-- El efectivo sigue como siempre: el cobro se achica. La transferencia sin verificar también, y al marcarla «Entró» lo que se le había
-- recortado queda a favor igual (decisión del dueño, 29/12): es la misma plata, sólo cambia el orden en que se cargó.
--
--   DV1..DV17 · la devolución.   DA1..DA11 · la devolución antes del «Entró».    VF1..VF5 · corregir a transferencia un pedazo.    IN1 · la auditoría de integridad.
DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'CJ ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_ad2    uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_e2     uuid := gen_random_uuid();
  v_t      uuid := gen_random_uuid();
  v_pv     uuid := gen_random_uuid();
  v_dp     uuid := gen_random_uuid();
  v_prod   bigint;
  v_fallas text[] := '{}';
  v_c      bigint;
  v_b      bigint;
  v_b2     bigint;
  v_tv     bigint;
  v_raiz   bigint;
  v_pz     bigint;
  v_n      numeric;
  v_txt    text;
  v_txt2   text;
  v_foto   text;
  v_antes  jsonb;
  v_i      int;
BEGIN
 BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cj-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', u.suc), jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_ad, 'admin', 'AD', 1), (v_ad2, 'admin', 'AD2', 2), (v_e, 'encargado', 'E', 1), (v_e2, 'encargado', 'E2', 2),
                 (v_t, 'transportista', 'T', 1), (v_pv, 'preventista', 'PV', 1), (v_dp, 'deposito', 'DP', 1)) AS u(id, rol, que, suc);
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' prod', 1000, 100000, 1, 1) RETURNING id INTO v_prod;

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
    RAISE NOTICE '  NO PASA · % ← %', p_frase, left(COALESCE(p_detalle, 'sin detalle'), 420);
    RETURN ARRAY[p_frase || ' ← ' || left(COALESCE(p_detalle, 'sin detalle'), 200)];
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.cliente(p_que text) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v bigint;
  BEGIN
    INSERT INTO public.clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
    VALUES ('CJ ' || p_que, 'CJ ' || p_que, 'Calle CJ', 1) RETURNING id INTO v;
    RETURN v;
  END $f$;
  -- Las violaciones de cada chequeo de integridad.
  CREATE OR REPLACE FUNCTION pg_temp.integridad() RETURNS jsonb LANGUAGE sql VOLATILE AS $f$
    SELECT jsonb_object_agg(c->>'id', (c->>'violaciones')::int) FROM jsonb_array_elements(public.auditoria_integridad()->'checks') c;
  $f$;
  -- Una venta de p_u unidades a $ 1.000, repartida por p_t.
  CREATE OR REPLACE FUNCTION pg_temp.venta(p_cli bigint, p_u int, p_prod bigint, p_ad uuid, p_t uuid, p_estado text DEFAULT 'asignado') RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v text; v_id bigint;
  BEGIN
    PERFORM set_config('app.omitir_minimo_pedido', '1', true);
    v := pg_temp.r(p_ad, format('SELECT public.crear_pedido_completo(%s, %s, %L, %L::jsonb, ''ensayo CJ'', ''efectivo'', ''pendiente'', public._tablero_hoy(), ''ZZ'')->>''pedido_id''',
           p_cli, p_u * 1000, p_ad, jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'cantidad', p_u, 'precio_unitario', 1000))));
    PERFORM set_config('app.omitir_minimo_pedido', '', true);
    IF v !~ '^PASA \d+$' THEN RAISE EXCEPTION 'la venta no se armó: %', v; END IF;
    v_id := substr(v, 6)::bigint;
    UPDATE public.pedidos SET estado = p_estado, transportista_id = p_t, fecha_entrega = CASE WHEN p_estado = 'entregado' THEN now() END WHERE id = v_id;
    RETURN v_id;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.cobrar(p_uid uuid, p_ped bigint, p_metodos text, p_dias int DEFAULT 0) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text := pg_temp.r(p_uid, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy() - %s, NULL, %L)::text', p_ped, p_metodos, p_dias, 'ref ' || p_ped));
  BEGIN
    IF v NOT LIKE 'PASA %' THEN RAISE EXCEPTION 'el cobro no se armó: %', v; END IF;
    RETURN v;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.tv(p_ped bigint) RETURNS bigint LANGUAGE sql VOLATILE AS $f$
    SELECT tp.transferencia_id FROM public.transferencia_pagos tp JOIN public.pagos p ON p.id = tp.pago_id WHERE p.pedido_id = p_ped ORDER BY 1 DESC LIMIT 1;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.marcar(p_uid uuid, p_tv bigint, p_res text, p_dec text DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_uid, format('SELECT public.marcar_transferencia(%s, %L, %L, NULL)::text', p_tv, p_res, p_dec));
  $f$;
  -- Un cliente con una boleta de p_u mil pesos pagada por transferencia al chofer, y la transferencia marcada «Entró» por el encargado.
  CREATE OR REPLACE FUNCTION pg_temp.entro(p_cli bigint, p_u int, p_prod bigint, p_ad uuid, p_e uuid, p_t uuid) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE b bigint := pg_temp.venta(p_cli, p_u, p_prod, p_ad, p_t); v text;
  BEGIN
    PERFORM pg_temp.cobrar(p_t, b, format('[{"monto":%s,"forma_pago":"transferencia"}]', p_u * 1000));
    v := pg_temp.marcar(p_e, pg_temp.tv(b), 'entro');
    IF v NOT LIKE 'PASA %' THEN RAISE EXCEPTION '«Entró» no se armó: %', v; END IF;
    RETURN b;
  END $f$;
  -- El chofer registra que el cliente rechazó p_u unidades.
  CREATE OR REPLACE FUNCTION pg_temp.devolver(p_uid uuid, p_ped bigint, p_u int) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_uid, format('SELECT public.registrar_salvedad(%s, %s, %s, ''cliente_rechaza'')::text', p_ped,
             (SELECT min(id) FROM public.pedido_items WHERE pedido_id = p_ped), p_u));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.anular(p_ad uuid, p_ped bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_ad, format('SELECT public.anular_salvedad(%s, ''ensayo CJ'')::text', (SELECT max(id) FROM public.salvedades_items WHERE pedido_id = p_ped)));
  $f$;
  -- Cómo quedó una boleta y su cliente: total, pagado, lo suelto a favor, el saldo de la cuenta y toda la plata del cliente.
  CREATE OR REPLACE FUNCTION pg_temp.queda(p_ped bigint) RETURNS text LANGUAGE sql VOLATILE AS $f$
    SELECT format('total %s, pagado %s, a favor %s, saldo %s, cobrado %s', pd.total::int, pd.monto_pagado::int,
             (SELECT COALESCE(sum(monto), 0)::int FROM public.pagos WHERE cliente_id = pd.cliente_id AND pedido_id IS NULL), c.saldo_cuenta::int,
             (SELECT COALESCE(sum(monto), 0)::int FROM public.pagos WHERE cliente_id = pd.cliente_id))
      FROM public.pedidos pd JOIN public.clientes c ON c.id = pd.cliente_id WHERE pd.id = p_ped;
  $f$;
  -- La transferencia: estado, lo que se buscó en el banco y lo que de ella sigue cobrado.
  CREATE OR REPLACE FUNCTION pg_temp.transf(p_tv bigint) RETURNS text LANGUAGE sql VOLATILE AS $f$
    SELECT COALESCE((SELECT format('%s por %s, cobrado %s', estado, monto::int, (SELECT COALESCE(sum(v.monto), 0)::int FROM public._transferencia_pagos_vivos(p_tv) v))
      FROM public.transferencias_verificacion WHERE id = p_tv), '<no está>');
  $f$;
  -- Lo cobrado por transferencia en la caja de p_t un día.
  CREATE OR REPLACE FUNCTION pg_temp.caja(p_t uuid, p_f date) RETURNS numeric LANGUAGE sql VOLATILE AS $f$
    SELECT COALESCE(sum(monto), 0) FROM public._rendicion_pagos(1, p_f, p_f) WHERE t_id = p_t AND forma_pago = 'transferencia';
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.lista(p_uid uuid, p_cli bigint) RETURNS text LANGUAGE plpgsql VOLATILE AS $f$
  DECLARE v text := pg_temp.r(p_uid, 'SELECT public.transferencias_a_verificar(false)::text');
  BEGIN
    RETURN (SELECT format('%s por %s', count(*), COALESCE(sum((i->>'monto')::numeric), 0)::int)
              FROM jsonb_array_elements(substr(v, 6)::jsonb->'items') i WHERE (i->>'cliente_id')::bigint = p_cli);
  END $f$;
  v_antes := pg_temp.integridad();

  -- ============================================================ la devolución ===
  v_c := pg_temp.cliente('DV1'); v_b := pg_temp.entro(v_c, 5, v_prod, v_ad, v_e, v_t); v_tv := pg_temp.tv(v_b);
  v_n := pg_temp.caja(v_t, v_hoy);
  v_txt := pg_temp.devolver(v_t, v_b, 1);
  v_fallas := v_fallas || pg_temp.caso('DV1 · transfirió $ 5.000, está en «Entró», y rechaza $ 1.000: la boleta queda en $ 4.000 pagada y le quedan $ 1.000 a favor',
     v_txt LIKE 'PASA %"success": true%' AND pg_temp.queda(v_b) = 'total 4000, pagado 4000, a favor 1000, saldo -1000, cobrado 5000', pg_temp.queda(v_b) || ' · ' || v_txt);
  v_fallas := v_fallas || pg_temp.caso('DV2 · la transferencia sigue en «Entró» por los $ 5.000 que están en el banco', pg_temp.transf(v_tv) = 'entro por 5000, cobrado 5000', pg_temp.transf(v_tv));
  v_fallas := v_fallas || pg_temp.caso('DV3 · la caja del chofer de ese día sigue diciendo $ 5.000 por transferencia', pg_temp.caja(v_t, v_hoy) = v_n, format('antes %s, ahora %s', v_n, pg_temp.caja(v_t, v_hoy)));
  v_txt := pg_temp.anular(v_ad, v_b);
  v_fallas := v_fallas || pg_temp.caso('DV4 · si después se anula esa devolución, todo vuelve a como estaba: boleta de $ 5.000 pagada y nada a favor',
     v_txt LIKE 'PASA %"success": true%' AND pg_temp.queda(v_b) = 'total 5000, pagado 5000, a favor 0, saldo 0, cobrado 5000' AND pg_temp.transf(v_tv) = 'entro por 5000, cobrado 5000', pg_temp.queda(v_b) || ' · ' || v_txt);

  v_c := pg_temp.cliente('DV5'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]');
  v_txt := pg_temp.devolver(v_t, v_b, 1);
  v_fallas := v_fallas || pg_temp.caso('DV5 · mientras está sin verificar, sigue como hoy: el pago baja a $ 4.000 y no queda nada a favor',
     v_txt LIKE 'PASA %"success": true%' AND pg_temp.queda(v_b) = 'total 4000, pagado 4000, a favor 0, saldo 0, cobrado 4000' AND pg_temp.transf(pg_temp.tv(v_b)) = 'a_verificar por 5000, cobrado 4000', pg_temp.queda(v_b));
  v_c := pg_temp.cliente('DV6'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"efectivo"}]');
  v_txt := pg_temp.devolver(v_t, v_b, 1);
  v_fallas := v_fallas || pg_temp.caso('DV6 · con efectivo, sigue como hoy: el pago baja a $ 4.000 (los $ 1.000 se devolvieron en la puerta)',
     v_txt LIKE 'PASA %"success": true%' AND pg_temp.queda(v_b) = 'total 4000, pagado 4000, a favor 0, saldo 0, cobrado 4000', pg_temp.queda(v_b));

  v_c := pg_temp.cliente('DV7'); v_b := pg_temp.entro(v_c, 5, v_prod, v_ad, v_e, v_t);
  v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_pedido_items(%s, %L::jsonb, %L)::text', v_b, jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 4, 'precio_unitario', 1000)), v_ad));
  v_fallas := v_fallas || pg_temp.caso('DV7 · lo mismo si en vez de una devolución se edita el pedido y baja a $ 4.000',
     v_txt LIKE 'PASA %"success": true%' AND pg_temp.queda(v_b) = 'total 4000, pagado 4000, a favor 1000, saldo -1000, cobrado 5000', pg_temp.queda(v_b) || ' · ' || v_txt);

  v_c := pg_temp.cliente('DV8'); v_b := pg_temp.entro(v_c, 5, v_prod, v_ad, v_e, v_t); v_b2 := pg_temp.venta(v_c, 3, v_prod, v_ad, v_t);
  v_txt := pg_temp.devolver(v_t, v_b, 1);
  v_fallas := v_fallas || pg_temp.caso('DV8 · si el cliente debe otra boleta de $ 3.000, los $ 1.000 la pagan en parte y pasa a deber $ 2.000',
     v_txt LIKE 'PASA %' AND pg_temp.queda(v_b2) = 'total 3000, pagado 1000, a favor 0, saldo 2000, cobrado 5000', pg_temp.queda(v_b2));
  v_txt := pg_temp.anular(v_ad, v_b);
  v_fallas := v_fallas || pg_temp.caso('DV9 · si ahí se anula la devolución, la plata no se cuenta dos veces: entre las dos boletas sigue debiendo $ 3.000',
     v_txt LIKE 'PASA %"success": true%' AND (SELECT saldo_cuenta FROM clientes WHERE id = v_c) = 3000 AND (SELECT sum(monto) FROM pagos WHERE cliente_id = v_c) = 5000
     AND (SELECT total FROM pedidos WHERE id = v_b) = 5000, pg_temp.queda(v_b) || ' · ' || v_txt);

  v_c := pg_temp.cliente('DV10'); v_b := pg_temp.entro(v_c, 5, v_prod, v_ad, v_e, v_t); v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.devolver(v_t, v_b, 5);
  v_fallas := v_fallas || pg_temp.caso('DV10 · si rechaza todo, le quedan los $ 5.000 a favor',
     v_txt LIKE 'PASA %"success": true%' AND pg_temp.queda(v_b) = 'total 0, pagado 0, a favor 5000, saldo -5000, cobrado 5000' AND pg_temp.transf(v_tv) = 'entro por 5000, cobrado 5000', pg_temp.queda(v_b));

  -- Dos formas en la misma boleta: se toca primero el último cobro que se cargó, como hoy.
  v_c := pg_temp.cliente('DV11'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":2000,"forma_pago":"efectivo"}]'); PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":3000,"forma_pago":"transferencia"}]');
  v_txt := pg_temp.marcar(v_e, pg_temp.tv(v_b), 'entro') || pg_temp.devolver(v_t, v_b, 1);
  v_fallas := v_fallas || pg_temp.caso('DV11 · $ 2.000 en efectivo y después $ 3.000 por transferencia en «Entró», y rechaza $ 1.000: salen de la transferencia y quedan a favor',
     pg_temp.queda(v_b) = 'total 4000, pagado 4000, a favor 1000, saldo -1000, cobrado 5000' AND (SELECT sum(monto) FROM pagos WHERE cliente_id = v_c AND forma_pago = 'efectivo') = 2000, pg_temp.queda(v_b));

  -- Un solo pago por transferencia que cubre dos boletas.
  v_c := pg_temp.cliente('DV12'); v_b := pg_temp.venta(v_c, 2, v_prod, v_ad, v_t, 'entregado'); v_b2 := pg_temp.venta(v_c, 3, v_prod, v_ad, v_t, 'entregado');
  v_txt := pg_temp.r(v_ad, format('SELECT public.cobrar_en_reparto(p_cliente_id => %s, p_pedido_ids => ARRAY[%s,%s]::bigint[], p_metodos => ''[{"monto":5000,"forma_pago":"transferencia"}]'', p_fecha => public._tablero_hoy())::text', v_c, v_b, v_b2));
  v_tv := pg_temp.tv(v_b2);
  v_txt := v_txt || pg_temp.marcar(v_ad, v_tv, 'entro') || pg_temp.devolver(v_e, v_b2, 1);
  v_fallas := v_fallas || pg_temp.caso('DV12 · una transferencia de $ 5.000 que pagó dos boletas: devuelve $ 1.000 de una, quedan a favor, y la otra no se toca',
     pg_temp.queda(v_b2) = 'total 2000, pagado 2000, a favor 1000, saldo -1000, cobrado 5000' AND pg_temp.queda(v_b) LIKE 'total 2000, pagado 2000,%' AND pg_temp.transf(v_tv) = 'entro por 5000, cobrado 5000', pg_temp.queda(v_b2) || ' · ' || v_txt);

  -- La oficina deshace el «Entró» después de la devolución.
  v_c := pg_temp.cliente('DV13'); v_b := pg_temp.entro(v_c, 5, v_prod, v_ad, v_e, v_t); v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.devolver(v_t, v_b, 1) || pg_temp.r(v_ad, format('SELECT public.deshacer_entro_transferencia(%s, ''no estaba'')::text', v_tv));
  v_fallas := v_fallas || pg_temp.caso('DV13 · si después un admin deshace el «Entró», la plata no se mueve: los $ 1.000 siguen a favor y la transferencia vuelve a la lista por $ 5.000',
     pg_temp.queda(v_b) = 'total 4000, pagado 4000, a favor 1000, saldo -1000, cobrado 5000' AND pg_temp.transf(v_tv) = 'a_verificar por 5000, cobrado 5000', pg_temp.queda(v_b) || ' · ' || pg_temp.transf(v_tv));
  v_txt := pg_temp.marcar(v_ad, v_tv, 'no_entro', 'cliente');
  v_fallas := v_fallas || pg_temp.caso('DV14 · y si al final no entró y la debe el cliente, no le queda nada a favor y debe los $ 4.000 de lo que se llevó',
     v_txt LIKE 'PASA %' AND pg_temp.queda(v_b) = 'total 4000, pagado 0, a favor 0, saldo 4000, cobrado 0', pg_temp.queda(v_b) || ' · ' || v_txt);
  -- «Apareció la plata»: también está en «Entró».
  v_c := pg_temp.cliente('DV15'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]'); v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.marcar(v_ad, v_tv, 'no_entro', 'cliente') || pg_temp.r(v_ad, format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció'')::text', v_tv)) || pg_temp.devolver(v_t, v_b, 1);
  v_fallas := v_fallas || pg_temp.caso('DV15 · si está en «Entró» porque apareció la plata, la devolución también queda a favor',
     pg_temp.queda(v_b) = 'total 4000, pagado 4000, a favor 1000, saldo -1000, cobrado 5000', pg_temp.queda(v_b) || ' · ' || v_txt);

  -- La oficina cobró ayer por transferencia y la caja de ayer ya se cerró; la boleta sale hoy y el cliente rechaza una unidad.
  v_c := pg_temp.cliente('DV16'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_ad, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]', 1); v_tv := pg_temp.tv(v_b);
  v_b2 := pg_temp.venta(pg_temp.cliente('DV17'), 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_ad, v_b2, '[{"monto":5000,"forma_pago":"efectivo"}]', 1);
  v_txt := pg_temp.marcar(v_ad, v_tv, 'entro');
  IF to_regprocedure('public.contar_caja(date,uuid,numeric,text)') IS NOT NULL THEN
    v_txt := v_txt || pg_temp.r(v_ad, format('SELECT public.contar_caja(%L, %L, 5000)::text', v_hoy - 1, v_ad));
  END IF;
  v_txt := v_txt || pg_temp.r(v_ad, format('SELECT public.confirmar_rendicion(%L, %L, ''confirmada'', ''{"efectivo_contado": 5000}'')::text', v_hoy - 1, v_ad));
  IF NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_ad AND fecha = v_hoy - 1 AND estado = 'confirmada') THEN RAISE EXCEPTION 'DV16 no se armó: %', v_txt; END IF;
  SELECT md5(string_agg(to_jsonb(f)::text, '' ORDER BY to_jsonb(f)::text)) INTO v_foto FROM rendicion_pagos_confirmados f WHERE f.pago_id IN (SELECT id FROM pagos WHERE cliente_id = v_c);
  v_txt := pg_temp.devolver(v_t, v_b, 1);
  v_fallas := v_fallas || pg_temp.caso('DV16 · si la caja del día del cobro ya está cerrada, la devolución entra igual: quedan $ 1.000 a favor y esa caja sigue en $ 5.000',
     v_txt LIKE 'PASA %"success": true%' AND pg_temp.queda(v_b) = 'total 4000, pagado 4000, a favor 1000, saldo -1000, cobrado 5000' AND pg_temp.caja(v_ad, v_hoy - 1) = 5000
     AND v_foto IS NOT NULL AND v_foto = (SELECT md5(string_agg(to_jsonb(f)::text, '' ORDER BY to_jsonb(f)::text)) FROM rendicion_pagos_confirmados f WHERE f.pago_id IN (SELECT id FROM pagos WHERE cliente_id = v_c)),
     pg_temp.queda(v_b) || ' · ' || v_txt);
  -- El efectivo de esa misma caja cerrada sigue como hoy: no deja.
  v_txt := pg_temp.devolver(v_t, v_b2, 1);
  v_fallas := v_fallas || pg_temp.caso('DV17 · con efectivo cobrado en una caja ya cerrada sigue como hoy: no deja, y dice que la caja está cerrada',
     v_txt ~* 'cerrada' AND pg_temp.queda(v_b2) = 'total 5000, pagado 5000, a favor 0, saldo 0, cobrado 5000', pg_temp.queda(v_b2) || ' · ' || v_txt);

  -- ==================================== la devolución antes del «Entró» ===
  -- 1 devuelve una · 2 todo · 3 se edita · 4 debe otra · 5 se anula antes de marcar · 6 se anula después · 7 varias juntas · 8 se deshace y se vuelve a marcar
  FOR v_i IN 1 .. 8 LOOP
    v_c := pg_temp.cliente('DA' || v_i); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
    PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]'); v_tv := pg_temp.tv(v_b);
    IF v_i = 4 THEN v_b2 := pg_temp.venta(v_c, 3, v_prod, v_ad, v_t); END IF;
    IF v_i = 3 THEN
      v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_pedido_items(%s, %L::jsonb, %L)::text', v_b, jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 4, 'precio_unitario', 1000)), v_ad));
    ELSE
      v_txt := pg_temp.devolver(v_t, v_b, CASE WHEN v_i = 2 THEN 5 ELSE 1 END);
    END IF;
    IF v_txt NOT LIKE 'PASA %"success": true%' THEN RAISE EXCEPTION 'DA% no se armó: %', v_i, v_txt; END IF;
    IF v_i = 2 THEN v_txt2 := pg_temp.lista(v_e, v_c); END IF;
    IF v_i = 5 THEN v_txt := pg_temp.anular(v_ad, v_b); END IF;
    v_txt := v_txt || ' ; ' || CASE WHEN v_i = 7 THEN pg_temp.r(v_e, format('SELECT public.marcar_transferencias_entro(ARRAY[%s]::bigint[])::text', v_tv)) ELSE pg_temp.marcar(v_e, v_tv, 'entro') END;
    IF v_i = 6 THEN v_txt := v_txt || ' ; ' || pg_temp.anular(v_ad, v_b); END IF;
    IF v_i = 8 THEN v_txt := v_txt || ' ; ' || pg_temp.r(v_ad, format('SELECT public.deshacer_entro_transferencia(%s, ''me equivoqué'')::text', v_tv)) || ' ; ' || pg_temp.marcar(v_e, v_tv, 'entro'); END IF;
    v_fallas := v_fallas || pg_temp.caso('DA' || v_i || ' · ' || CASE v_i
        WHEN 1 THEN 'transfirió $ 5.000, rechazó $ 1.000 y después la oficina marca «Entró»: le quedan los $ 1.000 a favor'
        WHEN 2 THEN 'si había rechazado todo, al marcar «Entró» le quedan los $ 5.000 a favor'
        WHEN 3 THEN 'lo mismo si se había editado el pedido'
        WHEN 4 THEN 'si debe otra boleta de $ 3.000, al marcar «Entró» los $ 1.000 la pagan en parte y pasa a deber $ 2.000'
        WHEN 5 THEN 'si la devolución se anuló antes de marcar, no queda nada a favor'
        WHEN 6 THEN 'si la devolución se anula después de marcar, vuelve todo a como estaba: boleta de $ 5.000 pagada y nada a favor'
        WHEN 7 THEN 'lo mismo si se marcan varias juntas'
        ELSE 'si se deshace el «Entró» y se vuelve a marcar, los $ 1.000 quedan a favor una sola vez' END,
      v_txt !~ '(^|; )[0-9A-Z]{5} ' AND pg_temp.transf(v_tv) = 'entro por 5000, cobrado 5000'
      AND CASE v_i WHEN 2 THEN pg_temp.queda(v_b) = 'total 0, pagado 0, a favor 5000, saldo -5000, cobrado 5000'
                   WHEN 4 THEN pg_temp.queda(v_b2) = 'total 3000, pagado 1000, a favor 0, saldo 2000, cobrado 5000'
                   WHEN 5 THEN pg_temp.queda(v_b) = 'total 5000, pagado 5000, a favor 0, saldo 0, cobrado 5000'
                   WHEN 6 THEN pg_temp.queda(v_b) = 'total 5000, pagado 5000, a favor 0, saldo 0, cobrado 5000'
                   ELSE pg_temp.queda(v_b) = 'total 4000, pagado 4000, a favor 1000, saldo -1000, cobrado 5000' END,
      pg_temp.queda(v_b) || ' · ' || pg_temp.transf(v_tv) || ' · ' || v_txt);
  END LOOP;
  v_fallas := v_fallas || pg_temp.caso('DA11 · si rechazó todo antes de que la oficina la verifique, la transferencia de $ 5.000 sigue en la lista para poder marcarla', v_txt2 = '1 por 5000', 'en la lista: ' || v_txt2);
  -- Un cobro que un admin borró porque estaba mal cargado no es una devolución.
  v_c := pg_temp.cliente('DA9'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]'); v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.r(v_ad, format('DELETE FROM public.pagos WHERE pedido_id = %s RETURNING id::text', v_b));
  IF v_txt !~ '^PASA \d+$' THEN RAISE EXCEPTION 'DA9 no se armó: %', v_txt; END IF;
  v_txt := pg_temp.marcar(v_e, v_tv, 'entro');
  v_fallas := v_fallas || pg_temp.caso('DA9 · si el cobro se había borrado por un error de carga, marcar «Entró» no le inventa un saldo: sigue debiendo la boleta',
     pg_temp.queda(v_b) = 'total 5000, pagado 0, a favor 0, saldo 5000, cobrado 0', pg_temp.queda(v_b) || ' · ' || v_txt);
  -- La caja de quien cobró se cerró entre la devolución y el «Entró».
  v_c := pg_temp.cliente('DA10'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_e, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]'); v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.devolver(v_t, v_b, 1);
  IF to_regprocedure('public.contar_caja(date,uuid,numeric,text)') IS NOT NULL THEN
    v_txt := v_txt || pg_temp.r(v_ad, format('SELECT public.contar_caja(%L, %L, 0)::text', v_hoy, v_e));
  END IF;
  v_txt := v_txt || pg_temp.r(v_ad, format('SELECT public.confirmar_rendicion(%L, %L, ''confirmada'', ''{"efectivo_contado": 0}'')::text', v_hoy, v_e));
  v_n := pg_temp.caja(v_e, v_hoy);
  IF v_n IS DISTINCT FROM 4000 OR NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_e AND fecha = v_hoy AND estado = 'confirmada') THEN
    RAISE EXCEPTION 'DA10 no se armó: caja % · %', v_n, v_txt;
  END IF;
  v_txt := pg_temp.marcar(v_ad, v_tv, 'entro');
  v_fallas := v_fallas || pg_temp.caso('DA10 · si en el medio se cerró la caja de quien cobró, los $ 1.000 quedan a favor igual y esa caja cerrada no cambia',
     v_txt LIKE 'PASA %' AND pg_temp.queda(v_b) = 'total 4000, pagado 4000, a favor 1000, saldo -1000, cobrado 5000' AND pg_temp.caja(v_e, v_hoy) = v_n,
     pg_temp.queda(v_b) || ' · ' || v_txt);

  -- ================================== corregir a transferencia un pedazo (#1826) ===
  -- Pagó $ 5.000 a cuenta en efectivo y una compra se llevó $ 3.000. Esos $ 3.000 eran una transferencia.
  FOR v_i IN 1 .. 2 LOOP
    v_c := pg_temp.cliente('VF' || v_i);
    v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pago_cliente_fifo(p_cliente_id => %s, p_monto => 5000, p_forma_pago => ''efectivo'', p_fecha => public._tablero_hoy())::text', v_c));
    v_b := pg_temp.venta(v_c, 3, v_prod, v_ad, v_t);
    SELECT id INTO v_raiz FROM pagos WHERE cliente_id = v_c AND pago_origen_id IS NULL;
    SELECT id INTO v_pz FROM pagos WHERE cliente_id = v_c AND pago_origen_id = v_raiz;
    IF v_pz IS NULL THEN RAISE EXCEPTION 'VF no se armó: %', v_txt; END IF;
    IF v_i = 1 THEN
      SELECT monto INTO v_n FROM pagos WHERE id = v_pz;
      v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''transferencia'')::text', v_pz));
      v_txt2 := pg_temp.lista(v_e, v_c);
      v_fallas := v_fallas || pg_temp.caso('VF1 · si sólo una parte de un saldo a favor se corrige de efectivo a transferencia, esa parte aparece para verificar',
         v_txt LIKE 'PASA %' AND v_txt2 = '1 por ' || v_n::int, format('en la lista: %s (la parte es %s)', v_txt2, v_n));
      v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''transferencia'')::text', v_raiz));
      v_txt2 := pg_temp.lista(v_e, v_c);
      v_fallas := v_fallas || pg_temp.caso('VF2 · si después se corrige el resto, es la misma transferencia, ahora por los $ 5.000', v_txt LIKE 'PASA %' AND v_txt2 = '1 por 5000', 'en la lista: ' || v_txt2);
      v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''efectivo'')::text', v_raiz)) || pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''efectivo'')::text', v_pz));
      v_txt2 := pg_temp.lista(v_e, v_c);
      v_fallas := v_fallas || pg_temp.caso('VF3 · y si los dos vuelven a efectivo, sale de la lista', v_txt2 = '0 por 0', 'en la lista: ' || v_txt2 || ' · ' || v_txt);
    ELSE
      v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''transferencia'')::text', v_raiz));
      SELECT transferencia_id INTO v_tv FROM transferencia_pagos WHERE pago_id = v_raiz;
      v_txt := v_txt || pg_temp.marcar(v_ad, v_tv, 'entro');
      IF pg_temp.transf(v_tv) NOT LIKE 'entro por %' THEN RAISE EXCEPTION 'VF4 no se armó: %', v_txt; END IF;
      v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''transferencia'')::text', v_pz));
      v_fallas := v_fallas || pg_temp.caso('VF4 · si la transferencia ya está en «Entró» por una parte, no se le suma la otra a escondidas: se rechaza y pide que un admin deshaga el «Entró»',
         v_txt ~* '^22023 .*Entró.*desha' AND (SELECT forma_pago FROM pagos WHERE id = v_pz) = 'efectivo', v_txt);
      v_txt := pg_temp.r(v_ad, format('SELECT public.deshacer_entro_transferencia(%s, ''falta una parte'')::text', v_tv)) || ' ; '
               || pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''transferencia'')::text', v_pz));
      v_txt2 := pg_temp.lista(v_e, v_c);
      v_fallas := v_fallas || pg_temp.caso('VF5 · después de deshacerlo se puede, y queda para verificar una sola transferencia por los $ 5.000', v_txt2 = '1 por 5000', 'en la lista: ' || v_txt2 || ' · ' || v_txt);
    END IF;
  END LOOP;

  SELECT string_agg(k.key || ' ' || k.value, ', ') INTO v_txt FROM jsonb_each_text(pg_temp.integridad()) k WHERE k.value::int > COALESCE((v_antes->>k.key)::int, 0);
  v_fallas := v_fallas || pg_temp.caso('IN1 · después de todo esto la auditoría de integridad no encuentra nada nuevo (saldos, pagos, boletas)', v_txt IS NULL, v_txt);

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = format('ENSAYO FALLÓ · %s casos: ', cardinality(v_fallas)) || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK', MESSAGE = 'ENSAYO OK · DV1-DV17 DA1-DA11 VF1-VF5 IN1';
 EXCEPTION
   WHEN SQLSTATE 'ZZ0OK' OR SQLSTATE 'ZZ0FA' THEN RAISE;
   WHEN OTHERS THEN
     RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ (error inesperado): ' || SQLERRM;
 END;
END
$ensayo$;
