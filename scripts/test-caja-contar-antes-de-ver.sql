-- Ensayo de aceptación: en la sucursal que lo tiene prendido, la caja primero se cuenta y después se ve cuánto tenía que haber (05-M3).
--
-- Un único DO que arma sus propios datos y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro.
-- Cada caso imprime su línea: «pasa» o «NO PASA». Usa el día argentino (`_tablero_hoy()`), nunca CURRENT_DATE.
--
-- Lo que pide:
--   politicas_comerciales.contar_antes_de_ver: sí o no, uno por sucursal, «no» por defecto. Lo trae politica_comercial_reservada().
--   actualizar_contar_antes_de_ver(p_activo boolean): lo cambia, sólo un admin.
--   contar_caja(p_fecha date, p_transportista_id uuid, p_contado numeric, p_motivo text DEFAULT NULL)
--     → {contado, contado_primero, a_entregar}. Guarda lo contado y recién ahí dice cuánto tenía que haber. Volver a contar con otro
--     número pide el motivo. No cierra la caja ni mueve plata.
--   confirmar_rendicion(...): con la opción prendida pide que lo contado sea lo último que se contó con contar_caja.
--
--   CV1..CV15.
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
  v_ch     uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  v_txt    text;
  v_txt2   text;
  v_j      jsonb;
  v_r      rendiciones_control%ROWTYPE;
  v_foto   text;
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
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cj-' || u || '@ensayo.invalid',
         jsonb_build_object('rol', 'transportista', 'sucursal_id', 1), jsonb_build_object('nombre', v_tag || ' chofer'), now(), now() FROM unnest(v_ch) u;
  -- Cada chofer cobró $ 1.000 en efectivo hoy.
  FOREACH v_txt IN ARRAY v_ch::text[] LOOP
    INSERT INTO public.pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id, fecha_entrega)
    VALUES (pg_temp.cliente('CV'), v_hoy, 'entregado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, 1, v_txt::uuid, now()) RETURNING id INTO v_i;
    v_txt2 := pg_temp.r(v_txt::uuid, format('SELECT public.registrar_pagos_pedido(%s, ''[{"monto":1000,"forma_pago":"efectivo"}]'', public._tablero_hoy())::text', v_i));
    IF v_txt2 NOT LIKE 'PASA %' THEN RAISE EXCEPTION 'el cobro no se armó: %', v_txt2; END IF;
  END LOOP;
  CREATE OR REPLACE FUNCTION pg_temp.opcion(p_uid uuid, p_v text, p_suc bigint DEFAULT 1) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_uid, format('SELECT public.actualizar_contar_antes_de_ver(p_activo => %s)::text', p_v), p_suc);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.contar(p_uid uuid, p_t uuid, p_n text, p_motivo text DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_uid, format('SELECT public.contar_caja(p_fecha => public._tablero_hoy(), p_transportista_id => %L, p_contado => %s, p_motivo => %L)::text', p_t, p_n, p_motivo));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.cerrar(p_uid uuid, p_t uuid, p_n text, p_estado text DEFAULT 'confirmada') RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_uid, format('SELECT public.confirmar_rendicion(public._tablero_hoy(), %L, %L, ''{"efectivo_contado": %s}'', NULL)::text', p_t, p_estado, p_n));
  $f$;
  -- La opción de la sucursal como la lee la pantalla de quien cierra.
  CREATE OR REPLACE FUNCTION pg_temp.leida(p_uid uuid, p_suc bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT pg_temp.r(p_uid, 'SELECT to_jsonb(r)->>''contar_antes_de_ver'' FROM public.politica_comercial_reservada() r', p_suc);
  $f$;

  v_txt := pg_temp.opcion(v_ad, 'false') || pg_temp.opcion(v_ad2, 'false', 2);
  v_txt := pg_temp.cerrar(v_e, v_ch[1], '1000');
  v_fallas := v_fallas || pg_temp.caso('CV1 · con la opción apagada, la caja se cierra como hoy: escribiendo lo contado', v_txt LIKE 'PASA %', v_txt);

  v_txt := '';
  FOREACH v_txt2 IN ARRAY ARRAY[v_e, v_t, v_pv, v_dp]::text[] LOOP v_txt := v_txt || pg_temp.opcion(v_txt2::uuid, 'true') || ' ; '; END LOOP;
  v_fallas := v_fallas || pg_temp.caso('CV2 · la opción la cambia sólo un admin', v_txt ~ '^(42501 (?!permission denied)[^;]* ; ){4}$', v_txt);
  v_txt := pg_temp.opcion(v_ad, 'true');
  v_fallas := v_fallas || pg_temp.caso('CV3 · es de cada sucursal: prenderla en una no la prende en la otra, y el encargado que cierra la lee',
     v_txt LIKE 'PASA %' AND pg_temp.leida(v_e, 1) = 'PASA true' AND pg_temp.leida(v_e2, 2) = 'PASA false', format('%s · la 1: %s · la 2: %s', v_txt, pg_temp.leida(v_e, 1), pg_temp.leida(v_e2, 2)));
  v_fallas := v_fallas || pg_temp.caso('CV4 · una sucursal nueva nace con la opción apagada', EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
     AND table_name = 'politicas_comerciales' AND column_name = 'contar_antes_de_ver' AND column_default = 'false' AND is_nullable = 'NO'), 'la opción no existe');

  -- ---- prendida ----
  v_txt := pg_temp.cerrar(v_e, v_ch[2], '1000') || ' ; ' || pg_temp.cerrar(v_ad, v_ch[2], '1000');
  v_fallas := v_fallas || pg_temp.caso('CV5 · prendida, si no se contó antes no se cierra (un celular con la versión vieja tampoco), ni el encargado ni el admin',
     v_txt ~* '^22023 [^;]*cont[^;]* ; 22023 [^;]*cont' AND NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_ch[2]), v_txt);
  SELECT md5(concat_ws('|', (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM pagos p)::text, (SELECT jsonb_agg(jsonb_build_array(c.id, c.saldo_cuenta) ORDER BY c.id) FROM clientes c)::text,
               (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM rendiciones_control r)::text)) INTO v_foto;
  v_txt := pg_temp.contar(v_e, v_ch[2], '1000');
  v_j := CASE WHEN v_txt LIKE 'PASA {%' THEN substr(v_txt, 6)::jsonb END;
  v_fallas := v_fallas || pg_temp.caso('CV6 · al contar $ 1.000 el sistema recién ahí contesta que tenía que haber $ 1.000',
     (v_j->>'a_entregar')::numeric = 1000 AND (v_j->>'contado')::numeric = 1000 AND (v_j->>'contado_primero')::numeric = 1000, v_txt);
  SELECT md5(concat_ws('|', (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM pagos p)::text, (SELECT jsonb_agg(jsonb_build_array(c.id, c.saldo_cuenta) ORDER BY c.id) FROM clientes c)::text,
               (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM rendiciones_control r)::text)) INTO v_txt2;
  v_fallas := v_fallas || pg_temp.caso('CV7 · contar no cierra la caja ni mueve plata', v_j IS NOT NULL AND v_txt2 = v_foto, v_txt);
  v_txt := pg_temp.cerrar(v_e, v_ch[2], '1000');
  SELECT * INTO v_r FROM rendiciones_control WHERE transportista_id = v_ch[2];
  v_fallas := v_fallas || pg_temp.caso('CV8 · y se cierra con ese número, sin nada corregido', v_txt LIKE 'PASA %' AND v_r.estado = 'confirmada' AND v_r.efectivo_contado = 1000 AND v_r.efectivo_contado_original IS NULL, v_txt);

  -- Contó 900, vio que tenía que haber 1.000, y vuelve a contar.
  v_txt := pg_temp.contar(v_e, v_ch[3], '900');
  v_txt2 := pg_temp.contar(v_e, v_ch[3], '1000') || ' ; ' || pg_temp.contar(v_e, v_ch[3], '1000', '   ');
  v_fallas := v_fallas || pg_temp.caso('CV9 · contó $ 900 y después de ver la diferencia quiere poner $ 1.000: sin escribir por qué, no lo deja',
     v_txt LIKE 'PASA {%' AND v_txt2 ~* '^22023 [^;]*(motivo|por qué)[^;]* ; 22023 [^;]*(motivo|por qué)', v_txt || ' · ' || v_txt2);
  v_txt := pg_temp.cerrar(v_e, v_ch[3], '1000');
  v_fallas := v_fallas || pg_temp.caso('CV10 · tampoco deja cerrarla con $ 1.000 si lo último que contó fue $ 900', v_txt ~* '^22023 .*cont' AND NOT EXISTS (SELECT 1 FROM rendiciones_control WHERE transportista_id = v_ch[3]), v_txt);
  v_txt := pg_temp.contar(v_e, v_ch[3], '1000', 'había $ 100 en la guantera');
  v_j := CASE WHEN v_txt LIKE 'PASA {%' THEN substr(v_txt, 6)::jsonb END;
  v_txt := v_txt || ' ; ' || pg_temp.cerrar(v_e, v_ch[3], '1000');
  SELECT * INTO v_r FROM rendiciones_control WHERE transportista_id = v_ch[3];
  v_fallas := v_fallas || pg_temp.caso('CV11 · con el motivo sí, y queda para siempre lo que contó primero ($ 900), quién lo cambió, cuándo y por qué',
     (v_j->>'contado_primero')::numeric = 900 AND v_r.estado = 'confirmada' AND v_r.efectivo_contado = 1000 AND v_r.efectivo_contado_original = 900
     AND v_r.contado_corregido_motivo = 'había $ 100 en la guantera' AND v_r.contado_corregido_por = v_e AND v_r.contado_corregido_at IS NOT NULL, v_txt);

  -- Falta plata de verdad: cierra con diferencia, como hoy.
  v_txt := pg_temp.contar(v_e, v_ch[4], '900') || ' ; ' || pg_temp.r(v_e, format('SELECT public.confirmar_rendicion(public._tablero_hoy(), %L, ''disconformidad'', ''{"efectivo_contado": 900}'', ''faltan $ 100'')::text', v_ch[4]));
  SELECT * INTO v_r FROM rendiciones_control WHERE transportista_id = v_ch[4];
  v_fallas := v_fallas || pg_temp.caso('CV12 · si de verdad faltan $ 100, se cierra con la diferencia, como hoy', v_txt ~ '^PASA .* ; PASA ' AND v_r.estado = 'disconformidad' AND v_r.efectivo_contado = 900, v_txt);

  -- Reabrir: se vuelve a contar.
  v_txt := pg_temp.r(v_ad, format('SELECT public.desmarcar_rendicion_controlada(public._tablero_hoy(), %L, ''me equivoqué'')::text', v_ch[2]));
  v_txt2 := pg_temp.cerrar(v_ad, v_ch[2], '1000');
  v_fallas := v_fallas || pg_temp.caso('CV13 · si se reabre una caja, hay que contar de nuevo para volver a cerrarla', v_txt LIKE 'PASA%' AND v_txt2 ~* '^22023 .*cont'
     AND pg_temp.contar(v_ad, v_ch[2], '1000') LIKE 'PASA {%' AND pg_temp.cerrar(v_ad, v_ch[2], '1000') LIKE 'PASA %', v_txt || ' · ' || v_txt2);

  -- Quién cuenta: quien puede cerrar esa caja.
  v_txt := pg_temp.contar(v_ch[5], v_ch[5], '1') || ' ; ' || pg_temp.contar(v_pv, v_ch[5], '1') || ' ; ' || pg_temp.contar(v_dp, v_ch[5], '1') || ' ; ' || pg_temp.contar(v_e, v_e, '1');
  v_fallas := v_fallas || pg_temp.caso('CV14 · contar (y así ver cuánto tenía que haber) lo hace sólo quien puede cerrar esa caja: no el propio chofer, ni el preventista, ni el depósito, ni el encargado con la suya',
     v_txt ~ '^42501 (?!permission denied)[^;]* ; 42501 (?!permission denied)[^;]* ; 42501 (?!permission denied)[^;]* ; 42501 (?!permission denied)' AND v_txt !~ 'PASA', v_txt);
  v_txt := pg_temp.contar(v_e, v_ch[5], '-1') || ' ; ' || pg_temp.contar(v_e, v_ch[5], '''NaN''') || ' ; ' || pg_temp.contar(v_e, v_ch[5], 'NULL');
  v_fallas := v_fallas || pg_temp.caso('CV15 · un número que no vale (negativo, vacío) se rechaza y no muestra cuánto tenía que haber', v_txt ~ '^22023 [^;]* ; 22023 [^;]* ; 22023 ' AND v_txt !~ '1000', v_txt);

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = format('ENSAYO FALLÓ · %s casos: ', cardinality(v_fallas)) || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK', MESSAGE = 'ENSAYO OK · CV1-CV15';
 EXCEPTION
   WHEN SQLSTATE 'ZZ0OK' OR SQLSTATE 'ZZ0FA' THEN RAISE;
   WHEN OTHERS THEN
     RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ (error inesperado): ' || SQLERRM;
 END;
END
$ensayo$;
