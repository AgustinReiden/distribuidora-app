-- Bordes de lo que se devuelve de una transferencia (04-4): varias devoluciones, «No entró» y «Apareció la plata», la boleta que cambia
-- de cliente y el cobro que se corrige a efectivo entre la devolución y el «Entró». La regla y los casos comunes están en
-- test-caja-transferencia-devolucion.sql.
--
-- Un único DO que arma sus propios datos y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro.
DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'CB ' || left(gen_random_uuid()::text, 8);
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
  v_cargas bigint[] := '{}';
BEGIN
 BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cb-' || u.id || '@ensayo.invalid',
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
    VALUES ('CB ' || p_que, 'CB ' || p_que, 'Calle CB', 1) RETURNING id INTO v;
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
    v := pg_temp.r(p_ad, format('SELECT public.crear_pedido_completo(%s, %s, %L, %L::jsonb, ''ensayo CB'', ''efectivo'', ''pendiente'', public._tablero_hoy(), ''ZZ'')->>''pedido_id''',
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
    SELECT pg_temp.r(p_ad, format('SELECT public.anular_salvedad(%s, ''ensayo CB'')::text', (SELECT max(id) FROM public.salvedades_items WHERE pedido_id = p_ped)));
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

  -- ------------------------------------------------------------ varias devoluciones de la misma transferencia -
  v_c := pg_temp.cliente('BD1'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]'); v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.devolver(v_t, v_b, 1) || ' ; ' || pg_temp.devolver(v_t, v_b, 1) || ' ; ' || pg_temp.marcar(v_e, v_tv, 'entro');
  v_fallas := v_fallas || pg_temp.caso('BD1 · dos devoluciones de $ 1.000 antes de marcar «Entró»: quedan los $ 2.000 a favor',
     v_txt !~ '(^|; )[0-9A-Z]{5} ' AND pg_temp.queda(v_b) = 'total 3000, pagado 3000, a favor 2000, saldo -2000, cobrado 5000' AND pg_temp.transf(v_tv) = 'entro por 5000, cobrado 5000',
     pg_temp.queda(v_b) || ' · ' || pg_temp.transf(v_tv) || ' · ' || v_txt);

  v_c := pg_temp.cliente('BD2'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]'); v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.devolver(v_t, v_b, 1) || ' ; ' || pg_temp.marcar(v_e, v_tv, 'entro') || ' ; ' || pg_temp.devolver(v_t, v_b, 1);
  v_txt2 := pg_temp.queda(v_b);
  FOR v_raiz IN SELECT id FROM salvedades_items WHERE pedido_id = v_b ORDER BY id DESC LOOP
    v_txt := v_txt || ' ; ' || pg_temp.r(v_ad, format('SELECT public.anular_salvedad(%s, ''ensayo CB'')::text', v_raiz));
  END LOOP;
  v_fallas := v_fallas || pg_temp.caso('BD2 · una antes y otra después de «Entró»: $ 2.000 a favor, y al anular las dos la boleta de $ 5.000 vuelve a estar pagada',
     v_txt !~ '(^|; )[0-9A-Z]{5} ' AND v_txt2 = 'total 3000, pagado 3000, a favor 2000, saldo -2000, cobrado 5000'
     AND pg_temp.queda(v_b) = 'total 5000, pagado 5000, a favor 0, saldo 0, cobrado 5000', v_txt2 || ' → ' || pg_temp.queda(v_b) || ' · ' || v_txt);

  -- Dos transferencias del mismo cliente en la misma tanda, cada una con lo suyo.
  v_c := pg_temp.cliente('BD3'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t); v_b2 := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]'); PERFORM pg_temp.cobrar(v_t, v_b2, '[{"monto":5000,"forma_pago":"transferencia"}]');
  v_txt := pg_temp.devolver(v_t, v_b, 1) || ' ; ' || pg_temp.devolver(v_t, v_b2, 2) || ' ; '
           || pg_temp.r(v_e, format('SELECT public.marcar_transferencias_entro(ARRAY[%s, %s]::bigint[])::text', pg_temp.tv(v_b2), pg_temp.tv(v_b)));
  v_fallas := v_fallas || pg_temp.caso('BD3 · dos transferencias del mismo cliente marcadas juntas: quedan a favor $ 1.000 de una y $ 2.000 de la otra',
     v_txt !~ '(^|; )[0-9A-Z]{5} ' AND pg_temp.queda(v_b) = 'total 4000, pagado 4000, a favor 3000, saldo -3000, cobrado 10000', pg_temp.queda(v_b) || ' · ' || v_txt);

  -- ------------------------------------------------------------------------------------- «No entró» -
  -- La edición no deja salvedad: antes de esta migración, «Apareció la plata» no sabía de esos $ 1.000.
  v_c := pg_temp.cliente('BD4'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]'); v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_pedido_items(%s, %L::jsonb, %L)::text', v_b, jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 4, 'precio_unitario', 1000)), v_ad))
           || ' ; ' || pg_temp.marcar(v_ad, v_tv, 'no_entro', 'cliente');
  v_txt2 := pg_temp.queda(v_b);
  v_txt := v_txt || ' ; ' || pg_temp.r(v_ad, format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció'')::text', v_tv));
  v_fallas := v_fallas || pg_temp.caso('BD4 · se editó a $ 4.000, no entró y la debe el cliente, y después aparece la plata: vuelven los $ 5.000, con $ 1.000 a favor',
     v_txt !~ '(^|; )[0-9A-Z]{5} ' AND v_txt2 = 'total 4000, pagado 0, a favor 0, saldo 4000, cobrado 0'
     AND pg_temp.queda(v_b) = 'total 4000, pagado 4000, a favor 1000, saldo -1000, cobrado 5000', v_txt2 || ' → ' || pg_temp.queda(v_b) || ' · ' || v_txt);

  -- Y anular después esa devolución no trae la plata otra vez.
  v_c := pg_temp.cliente('BD5'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]'); v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.devolver(v_t, v_b, 1) || ' ; ' || pg_temp.marcar(v_ad, v_tv, 'no_entro', 'cliente')
           || ' ; ' || pg_temp.r(v_ad, format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció'')::text', v_tv)) || ' ; ' || pg_temp.anular(v_ad, v_b);
  v_fallas := v_fallas || pg_temp.caso('BD5 · con la devolución anulada después de que apareció la plata, la boleta queda pagada con esos mismos $ 5.000',
     v_txt !~ '(^|; )[0-9A-Z]{5} ' AND pg_temp.queda(v_b) = 'total 5000, pagado 5000, a favor 0, saldo 0, cobrado 5000', pg_temp.queda(v_b) || ' · ' || v_txt);

  -- ------------------------------------------------------------------------- lo que se movió en el medio -
  -- La boleta y su cobro pasan a otro cliente («error de carga») entre la devolución y el «Entró».
  v_c := pg_temp.cliente('BD6'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]'); v_tv := pg_temp.tv(v_b);
  v_raiz := pg_temp.cliente('BD6 nuevo');
  PERFORM set_config('app.omitir_minimo_pedido', '1', true);
  v_txt := pg_temp.devolver(v_t, v_b, 1) || ' ; '
           || pg_temp.r(v_ad, format('SELECT public.cambiar_cliente_pedido(%s, %s, %L, %L::jsonb, 4000, NULL, 0, ''ensayo CB'', ''pedido_nuevo'')::text', v_b, v_raiz, v_ad,
                jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 4, 'precio_unitario', 1000))));
  PERFORM set_config('app.omitir_minimo_pedido', '', true);
  v_txt := v_txt || ' ; ' || pg_temp.marcar(v_ad, v_tv, 'entro');
  SELECT id INTO v_b2 FROM pedidos WHERE cliente_id = v_raiz AND estado <> 'cancelado';
  v_fallas := v_fallas || pg_temp.caso('BD6 · si la boleta era de otro cliente y se corrigió, los $ 1.000 quedan a favor de ese otro',
     v_txt !~ '(^|; )[0-9A-Z]{5} ' AND pg_temp.queda(v_b2) = 'total 4000, pagado 4000, a favor 1000, saldo -1000, cobrado 5000'
     AND NOT EXISTS (SELECT 1 FROM pagos WHERE cliente_id = v_c), COALESCE(pg_temp.queda(v_b2), 'sin boleta nueva') || ' · ' || v_txt);

  -- Se corrige la forma: nunca fue una transferencia.
  v_c := pg_temp.cliente('BD7'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]');
  SELECT id INTO v_pz FROM pagos WHERE pedido_id = v_b;
  v_txt := pg_temp.devolver(v_t, v_b, 1) || ' ; ' || pg_temp.r(v_ad, format('SELECT public.actualizar_forma_pago_pago(%s, ''efectivo'')::text', v_pz));
  v_fallas := v_fallas || pg_temp.caso('BD7 · si después se corrige que había pagado en efectivo, no queda nada para verificar ni a favor',
     v_txt !~ '(^|; )[0-9A-Z]{5} ' AND pg_temp.lista(v_e, v_c) = '0 por 0' AND pg_temp.queda(v_b) = 'total 4000, pagado 4000, a favor 0, saldo 0, cobrado 4000',
     pg_temp.lista(v_e, v_c) || ' · ' || pg_temp.queda(v_b) || ' · ' || v_txt);

  -- La lista le dice a la oficina cuánto se devolvió, y lo que hay que buscar en el banco no baja.
  v_c := pg_temp.cliente('BD8'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]'); v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.devolver(v_t, v_b, 1);
  SELECT format('%s, cobrado %s, devuelto %s', (i->>'monto')::numeric::int, (i->>'monto_vivo')::numeric::int, (i->>'monto_devuelto')::numeric::int) INTO v_txt2
    FROM jsonb_array_elements(substr(pg_temp.r(v_e, 'SELECT public.transferencias_a_verificar(false)::text'), 6)::jsonb->'items') i WHERE (i->>'id')::bigint = v_tv;
  v_fallas := v_fallas || pg_temp.caso('BD8 · la lista muestra la transferencia por $ 5.000, con $ 4.000 cobrados y $ 1.000 devueltos', v_txt2 = '5000, cobrado 4000, devuelto 1000', v_txt2);

  -- --------------------------------------------------------- lo que encontró la revisión adversarial -
  v_c := pg_temp.cliente('BD9'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]'); v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.devolver(v_t, v_b, 5) || ' ; ' || pg_temp.marcar(v_e, v_tv, 'no_entro');
  v_txt2 := pg_temp.lista(v_e, v_c);
  v_txt := v_txt || ' ; ' || pg_temp.anular(v_ad, v_b);
  v_fallas := v_fallas || pg_temp.caso('BD9 · rechazó todo y no entró: nadie debe nada y sale de la lista; si se anula la devolución, vuelve para decidir quién la debe',
     v_txt !~ '(^|; )[0-9A-Z]{5} ' AND v_txt2 = '0 por 0' AND pg_temp.lista(v_ad, v_c) = '1 por 5000', v_txt2 || ' → ' || pg_temp.lista(v_ad, v_c) || ' · ' || v_txt);

  -- 1 «Entró», devuelve y cambia de cliente · 2 devuelve todo, cambia y «Entró».
  FOR v_i IN 1 .. 2 LOOP
    v_c := pg_temp.cliente('BD1' || v_i - 1); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t); v_raiz := pg_temp.cliente('BD1' || v_i - 1 || ' nuevo');
    PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":3000,"forma_pago":"transferencia"}]'); v_tv := pg_temp.tv(v_b);
    v_txt := CASE WHEN v_i = 1 THEN pg_temp.marcar(v_e, v_tv, 'entro') ELSE '' END;
    v_txt := v_txt || ' ; ' || pg_temp.devolver(v_t, v_b, CASE v_i WHEN 1 THEN 3 ELSE 4 END);
    IF v_i = 2 THEN  -- el recorte de los $ 1.000 que quedan borra el cobro entero
      v_txt := v_txt || ' ; ' || pg_temp.r(v_ad, format('SELECT public.registrar_pagos_pedido(%s, ''[{"monto":1000,"forma_pago":"efectivo"}]''::jsonb, public._tablero_hoy(), NULL, NULL)::text', pg_temp.venta(v_raiz, 1, v_prod, v_ad, v_t)));
    END IF;
    PERFORM set_config('app.omitir_minimo_pedido', '1', true);
    v_txt := v_txt || ' ; ' || pg_temp.r(v_ad, format('SELECT public.cambiar_cliente_pedido(%s, %s, %L, %L::jsonb, %s, NULL, 0, ''ensayo CB'', ''pedido_nuevo'')::text', v_b, v_raiz, v_ad,
                jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', CASE v_i WHEN 1 THEN 2 ELSE 1 END, 'precio_unitario', 1000)), CASE v_i WHEN 1 THEN 2000 ELSE 1000 END));
    PERFORM set_config('app.omitir_minimo_pedido', '', true);
    IF v_i = 2 THEN v_txt := v_txt || ' ; ' || pg_temp.marcar(v_ad, v_tv, 'entro'); END IF;
    SELECT format('el nuevo %s, el viejo %s', (SELECT COALESCE(sum(monto), 0)::int FROM pagos WHERE cliente_id = v_raiz AND forma_pago = 'transferencia'),
                  (SELECT COALESCE(sum(monto), 0)::int FROM pagos WHERE cliente_id = v_c)) INTO v_txt2;
    v_fallas := v_fallas || pg_temp.caso('BD1' || v_i - 1 || ' · la boleta era de otro cliente («error de carga») y se había devuelto ' || CASE v_i WHEN 1 THEN 'después' ELSE 'antes' END || ' de «Entró»: los $ 3.000 de la transferencia son todos del nuevo',
       v_txt !~ '(^|; )[0-9A-Z]{5} ' AND v_txt2 = 'el nuevo 3000, el viejo 0', v_txt2 || ' · ' || v_txt);
  END LOOP;

  v_c := pg_temp.cliente('BD12'); v_b := pg_temp.entro(v_c, 5, v_prod, v_ad, v_e, v_t); v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.devolver(v_t, v_b, 1) || ' ; ' || pg_temp.r(v_ad, format('SELECT public.deshacer_entro_transferencia(%s, ''me equivoqué'')::text', v_tv))
           || ' ; ' || pg_temp.marcar(v_ad, v_tv, 'no_entro', 'cliente') || ' ; ' || pg_temp.r(v_ad, format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció'')::text', v_tv))
           || ' ; ' || pg_temp.anular(v_ad, v_b);
  v_fallas := v_fallas || pg_temp.caso('BD12 · «Entró», devuelve, se deshace, no entró, aparece y se anula la devolución: la boleta queda pagada con los $ 5.000',
     v_txt !~ '(^|; )[0-9A-Z]{5} ' AND pg_temp.queda(v_b) = 'total 5000, pagado 5000, a favor 0, saldo 0, cobrado 5000', pg_temp.queda(v_b) || ' · ' || v_txt);

  v_c := pg_temp.cliente('BD13'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]'); v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.devolver(v_t, v_b, 1) || ' ; ' || pg_temp.devolver(v_t, v_b, 4) || ' ; ' || pg_temp.anular(v_ad, v_b);
  IF pg_temp.queda(v_b) <> 'total 4000, pagado 4000, a favor 0, saldo 0, cobrado 4000' THEN RAISE EXCEPTION 'BD13 no se armó: % · %', pg_temp.queda(v_b), v_txt; END IF;
  v_txt := v_txt || ' ; ' || pg_temp.r(v_ad, format('DELETE FROM public.pagos WHERE pedido_id = %s RETURNING id::text', v_b)) || ' ; ' || pg_temp.marcar(v_e, v_tv, 'entro');
  v_fallas := v_fallas || pg_temp.caso('BD13 · el cobro que volvió con otro número y después se borró por mal cargado no deja saldo a favor',
     v_txt !~ '(^|; )[0-9A-Z]{5} ' AND pg_temp.queda(v_b) = 'total 4000, pagado 0, a favor 0, saldo 4000, cobrado 0', pg_temp.queda(v_b) || ' · ' || v_txt);

  -- --------------------------------------- la boleta que pasa a otro cliente («error de carga»), segunda revisión -
  CREATE OR REPLACE FUNCTION pg_temp.cambiar(p_ad uuid, p_ped bigint, p_cli bigint, p_prod bigint, p_u int) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM set_config('app.omitir_minimo_pedido', '1', true);
    v := pg_temp.r(p_ad, format('SELECT public.cambiar_cliente_pedido(%s, %s, %L, %L::jsonb, %s, NULL, 0, ''ensayo CB'', ''pedido_nuevo'')::text', p_ped, p_cli, p_ad,
                jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'cantidad', p_u, 'precio_unitario', 1000)), p_u * 1000));
    PERFORM set_config('app.omitir_minimo_pedido', '', true);
    RETURN v;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.plata(p_cli bigint) RETURNS int LANGUAGE sql VOLATILE AS $f$
    SELECT COALESCE(sum(monto), 0)::int FROM public.pagos WHERE cliente_id = p_cli;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.ultima(p_cli bigint) RETURNS bigint LANGUAGE sql VOLATILE AS $f$
    SELECT max(id) FROM public.pedidos WHERE cliente_id = p_cli AND estado <> 'cancelado';
  $f$;

  v_c := pg_temp.cliente('BD14'); v_raiz := pg_temp.cliente('BD14 nuevo'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  v_txt := pg_temp.r(v_ad, format('SELECT public.registrar_pago_cliente_fifo(%s, 5000, ''transferencia'')::text', v_c)); v_tv := pg_temp.tv(v_b);
  v_txt := v_txt || ' ; ' || pg_temp.marcar(v_ad, v_tv, 'entro') || ' ; ' || pg_temp.devolver(v_t, v_b, 1) || ' ; ' || pg_temp.cambiar(v_ad, v_b, v_raiz, v_prod, 4);
  v_fallas := v_fallas || pg_temp.caso('BD14 · lo que se había pagado a cuenta es del cliente original: también lo devuelto se queda con él',
     v_txt !~ '(^|; )[0-9A-Z]{5} ' AND pg_temp.plata(v_c) = 5000 AND pg_temp.plata(v_raiz) = 0, format('viejo %s, nuevo %s · %s', pg_temp.plata(v_c), pg_temp.plata(v_raiz), v_txt));

  v_c := pg_temp.cliente('BD15'); v_raiz := pg_temp.cliente('BD15 nuevo'); v_b := pg_temp.entro(v_c, 5, v_prod, v_ad, v_e, v_t);
  v_txt := pg_temp.r(v_ad, format('SELECT public.actualizar_pedido_items(%s, %L::jsonb, %L)::text', v_b, jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', 4, 'precio_unitario', 1000)), v_ad))
           || ' ; ' || pg_temp.cambiar(v_ad, v_b, v_raiz, v_prod, 4);
  v_fallas := v_fallas || pg_temp.caso('BD15 · «Entró», se edita a $ 4.000 y era de otro cliente: los $ 5.000 son del nuevo',
     v_txt !~ '(^|; )[0-9A-Z]{5} ' AND pg_temp.plata(v_c) = 0 AND pg_temp.plata(v_raiz) = 5000, format('viejo %s, nuevo %s · %s', pg_temp.plata(v_c), pg_temp.plata(v_raiz), v_txt));

  -- 1: lo devuelto quedó suelto · 2: pagó en parte la boleta del segundo cliente (lleva una unidad más).
  FOR v_i IN 1 .. 2 LOOP
    v_c := pg_temp.cliente('BD16 ' || v_i); v_raiz := pg_temp.cliente('BD16 medio ' || v_i); v_pz := pg_temp.cliente('BD16 último ' || v_i);
    v_b := pg_temp.entro(v_c, 5, v_prod, v_ad, v_e, v_t);
    v_txt := pg_temp.devolver(v_t, v_b, 2) || ' ; ' || pg_temp.cambiar(v_ad, v_b, v_raiz, v_prod, 2 + v_i) || ' ; ' || pg_temp.cambiar(v_ad, pg_temp.ultima(v_raiz), v_pz, v_prod, 3);
    v_fallas := v_fallas || pg_temp.caso('BD16.' || v_i || ' · dos cambios de cliente seguidos: los $ 5.000 llegan al último',
       v_txt !~ '(^|; )[0-9A-Z]{5} ' AND pg_temp.plata(v_c) = 0 AND pg_temp.plata(v_raiz) = 0 AND pg_temp.plata(v_pz) = 5000,
       format('primero %s, medio %s, último %s · %s', pg_temp.plata(v_c), pg_temp.plata(v_raiz), pg_temp.plata(v_pz), v_txt));
  END LOOP;

  v_c := pg_temp.cliente('BD17'); v_raiz := pg_temp.cliente('BD17 nuevo'); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
  PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]'); v_tv := pg_temp.tv(v_b);
  v_txt := pg_temp.devolver(v_t, v_b, 1) || ' ; ' || pg_temp.cambiar(v_ad, v_b, v_raiz, v_prod, 4);
  v_b2 := pg_temp.venta(v_raiz, 3, v_prod, v_ad, v_t);
  v_txt := v_txt || ' ; ' || pg_temp.marcar(v_ad, v_tv, 'no_entro', 'cliente') || ' ; ' || pg_temp.r(v_ad, format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció'')::text', v_tv));
  v_fallas := v_fallas || pg_temp.caso('BD17 · era de otro cliente, no entró y después apareció: los $ 5.000 vuelven al nuevo, y lo devuelto paga su otra boleta',
     v_txt !~ '(^|; )[0-9A-Z]{5} ' AND pg_temp.plata(v_c) = 0 AND pg_temp.plata(v_raiz) = 5000 AND (SELECT monto_pagado FROM pedidos WHERE id = v_b2) = 1000,
     format('viejo %s, nuevo %s, la otra %s · %s', pg_temp.plata(v_c), pg_temp.plata(v_raiz), (SELECT monto_pagado FROM pedidos WHERE id = v_b2), v_txt));

  -- ------------------------------- lo que se devolvió antes de esta migración (la carga inicial de la 617, 4g) -
  -- 1: la debe quien cobró · 2: se devolvió con el cargo ya hecho · 3: la debe el cliente · 4: sin decidir. Se borra lo anotado, como
  -- estaba la base antes, y se corre la carga. BD18.3: «Apareció la plata» ya repone lo recortado de la salvedad, y no puede volver dos veces.
  INSERT INTO empleados (sucursal_id, nombre, puesto, creado_por, usuario_id) VALUES (1, v_tag || ' T', 'transportista', v_ad, v_t);
  FOR v_i IN 1 .. 4 LOOP
    v_c := pg_temp.cliente('BD18 ' || v_i); v_b := pg_temp.venta(v_c, 5, v_prod, v_ad, v_t);
    PERFORM pg_temp.cobrar(v_t, v_b, '[{"monto":5000,"forma_pago":"transferencia"}]'); v_tv := pg_temp.tv(v_b);
    v_txt := CASE WHEN v_i <> 2 THEN pg_temp.devolver(v_t, v_b, 1) ELSE 'PASA' END
             || ' ; ' || pg_temp.marcar(v_ad, v_tv, 'no_entro', CASE v_i WHEN 3 THEN 'cliente' WHEN 4 THEN NULL ELSE 'chofer' END)
             || ' ; ' || CASE WHEN v_i = 2 THEN pg_temp.devolver(v_t, v_b, 1) ELSE 'PASA' END;
    IF v_txt ~ '(^|; )[0-9A-Z]{5} ' THEN RAISE EXCEPTION 'BD18.% no se armó: %', v_i, v_txt; END IF;
    v_cargas := v_cargas || v_b;
  END LOOP;
  DELETE FROM transferencia_devoluciones;
  -- Copia textual del INSERT de 4g de migrations/617_caja_y_cobros.sql.
  INSERT INTO public.transferencia_devoluciones (sucursal_id, transferencia_id, salvedad_id, pedido_id, pago_id, pago_vivo_id, pago_borrado,
                                                 pago_origen_id, cliente_id, del_cliente, monto, fecha, referencia, usuario_id, cobrado_por)
  SELECT t.sucursal_id, t.id, s.id, s.pedido_id, (x->>'pago_id')::bigint, vivo.id, COALESCE((x->>'borrado')::boolean, false),
         COALESCE((SELECT pg.pago_origen_id FROM public.pagos pg WHERE pg.id = (x->>'pago_id')::bigint), (x->'marcas'->>'pago_origen_id')::bigint),
         (x->>'cliente_id')::bigint,
         COALESCE((SELECT pg.a_cuenta OR pg.de_saldo_a_favor FROM public.pagos pg WHERE pg.id = vivo.id), (x->'marcas'->>'a_cuenta')::boolean, false),
         (x->>'monto')::numeric, (x->>'fecha')::date, x->>'referencia',
         (x->>'usuario_id')::uuid, (x->>'cobrado_por')::uuid
    FROM public.salvedades_items s
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.cobro_recortado, '[]'::jsonb)) x
    JOIN LATERAL (SELECT tv.id, tv.sucursal_id
                    FROM public.transferencia_pagos tp
                    JOIN public.transferencias_verificacion tv ON tv.id = tp.transferencia_id
                   WHERE tp.pago_id IN ((x->>'pago_id')::bigint, (x->'marcas'->>'pago_origen_id')::bigint)
                     AND tv.sucursal_id = s.sucursal_id AND tv.estado <> 'entro' AND tv.decision IS DISTINCT FROM 'cliente'
                   ORDER BY (tp.pago_id = (x->>'pago_id')::bigint) DESC LIMIT 1) t ON true
    JOIN LATERAL (SELECT CASE
                    WHEN EXISTS (SELECT 1 FROM public.pagos pg WHERE pg.id = (x->>'pago_id')::bigint)
                      OR EXISTS (SELECT 1 FROM public.salvedades_items s2
                                   CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s2.cobro_recortado, '[]'::jsonb)) y
                                  WHERE s2.pedido_id = s.pedido_id AND s2.estado_resolucion <> 'anulada'
                                    AND y->>'pago_id' = x->>'pago_id' AND (y->>'borrado')::boolean)
                      THEN (x->>'pago_id')::bigint
                    ELSE (SELECT min(v.pago_id) FROM public._transferencia_pagos_vivos(t.id) v WHERE v.pedido_id = s.pedido_id)
                  END AS id) vivo ON vivo.id IS NOT NULL
   WHERE x->>'forma_pago' = 'transferencia' AND s.estado_resolucion <> 'anulada' AND (x->>'monto')::numeric > 0;
  FOR v_i IN 1 .. 4 LOOP
    v_b := v_cargas[v_i]; v_tv := pg_temp.tv(v_b);
    IF v_i = 3 THEN  -- sus pagos se borraron: la transferencia sale de la foto
      SELECT t.id INTO v_tv FROM transferencias_verificacion t JOIN pedidos p ON p.cliente_id = t.cliente_id WHERE p.id = v_b;
    END IF;
    v_txt := CASE WHEN v_i = 4 THEN pg_temp.marcar(v_ad, v_tv, 'entro')
                  ELSE pg_temp.r(v_ad, format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció'')::text', v_tv)) END;
    v_fallas := v_fallas || pg_temp.caso('BD18.' || v_i || ' · devolvió $ 1.000 antes de la migración ' || (ARRAY['y la debía quien cobró', 'con la deuda ya puesta a quien cobró', 'y la debía el cliente', 'y no estaba decidido quién la debía'])[v_i]
         || ': cuando aparece la plata le quedan a favor, una sola vez',
       v_txt LIKE 'PASA %' AND pg_temp.queda(v_b) = 'total 4000, pagado 4000, a favor 1000, saldo -1000, cobrado 5000', pg_temp.queda(v_b) || ' · ' || v_txt);
  END LOOP;

  SELECT string_agg(k.key || ' ' || k.value, ', ') INTO v_txt FROM jsonb_each_text(pg_temp.integridad()) k WHERE k.value::int > COALESCE((v_antes->>k.key)::int, 0);
  v_fallas := v_fallas || pg_temp.caso('IN1 · después de todo esto la auditoría de integridad no encuentra nada nuevo (saldos, pagos, boletas)', v_txt IS NULL, v_txt);

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = format('ENSAYO FALLÓ · %s casos: ', cardinality(v_fallas)) || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK', MESSAGE = 'ENSAYO OK · BD1-BD18 IN1';
 EXCEPTION
   WHEN SQLSTATE 'ZZ0OK' OR SQLSTATE 'ZZ0FA' THEN RAISE;
   WHEN OTHERS THEN
     RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ (error inesperado): ' || SQLERRM;
 END;
END
$ensayo$;
