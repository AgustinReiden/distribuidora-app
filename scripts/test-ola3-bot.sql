-- Ensayo de la migración 572_ola3_bot (T10 de #1690): lo que el bot cuenta, lo que guarda y lo que gasta.
--
-- Un único DO que arma sus propios datos (una sucursal nueva para las ventas; gente nueva en la 1) y termina
-- SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre la base de CI sin datos. Sin la
-- migración falla en A0; con ella, ENSAYO OK. Usa el día argentino (`_tablero_hoy()`), nunca CURRENT_DATE. Los
-- ids de Telegram son inventados (9000000000xx).
--
--   A0 · Están la tabla, la columna y las firmas nuevas.
--   V1 · PAT-5-1: una boleta entregada de $ 500 con una línea de un producto borrado ($ 300): el top de productos
--        de bot_ventas_periodo suma los $ 500 del total y nombra «(producto borrado)».
--   H1 · PAT-5-1: el historial del cliente trae las dos líneas de esa boleta y suman su total.
--   M1 · 1545-b2: bot_metricas_admin_dia no nombra 'en_reparto' y cuenta igual lo pendiente de entregar.
--   R1 · Bot-B11: purgar_retencion borra el borrador, el código y la conversación de hace 31 días y el cupo de
--        hace 8; deja los de hace 29 días y el cupo de hace 6. R2 · con lote 1, dice que quedan.
--   R3 · Corriendo como service_role (como el workflow): borra el registro del bot de hace 91 días y deja el de 89,
--        el gasto por chat de hace 14 meses y deja el de 12, y el cupo de desconocidos de hace 8 días.
--   K1 · Bot-B21: el cupo del no vinculado corta al cuarto mensaje del minuto y no toca el del vinculado; el
--        primero que se pasa en su ventana (minuto o día) avisa una vez, el siguiente no.
--   C1 · Bot-B11: el sexto código de vinculación en una hora se rechaza con el motivo; los cinco primeros, no. Dos
--        pedidos a la vez: scripts/concurrencia/t10-tope-codigos.sh.
--   D1 · Bot-B15: el mismo update_id de otro bot es nuevo; del mismo bot, repetido; la marca de 49 horas se va y
--        la de 47 se queda. La firma de antes (sin bot) sigue andando.
--   T1 · Bot-B19: un preventista con aviso los lunes, vinculado y configurado desde antes de ayer, el martes desde
--        su hora recibe el del lunes (fecha de ayer, atrasado); antes de su hora no; el lunes, el de hoy. Con
--        cualquier marca de ayer ('ok', 'enviando', 'error') o una de hoy, no. Vinculado hoy o con la
--        configuración tocada hoy, no. Con aviso los domingos, el lunes recupera el del domingo. Con lunes y
--        martes, el martes sólo el de hoy.
--   P1 · PRM-6: bot_promos_cupo da el cupo de las promos con límite de la sucursal (no las de otra), restando los
--        regalos ya dados (límite 5, usados 2: quedan 3).
--   B1 · Bot-B10: con techo USD 10 y 25 %, el chat A gasta 2,40 (ok) y 0,20 más (agotado para A); el chat B sigue
--        ok y el mes también; sin chat, suma sólo al mes. El tope no acepta NaN.
--
-- Mutantes (cada uno saca una pieza dentro de un bloque que se deshace, y el caso que la cubre deja de dar lo que
-- da con ella): MV1 el top con JOIN interno, MH1 el historial con JOIN interno, MR1 el corte del bot a 3000 días,
-- MR2 el registro del bot a 9000 días, MR3 sin el DELETE de service_role, MK1 el cupo del desconocido en la tabla
-- del vinculado, MK2 el aviso en todo mensaje pasado, MC1 sin el tope de códigos, MD1 la marca sin el bot, MD2 la marca de 7 días, MT1 sin la fila de
-- ayer, MT2 el de ayer aunque hoy también le toque, MT3 el de ayer con 'error' y sin mirar la marca de hoy, MT4 sin
-- mirar desde cuándo está vinculado, MT5 «el día anterior» como p_dow − 1, MB1 el estado del chat sin filtrar por
-- chat, MB2 sumar sin anotar el chat, MP1 el cupo sin filtrar por sucursal, MP2 quedan sin restar los usos.
-- (1545-b2 no tiene mutante: 'en_reparto' no es un estado posible y sacarlo no cambia ningún número.)

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'RBOT ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_pv     uuid := gen_random_uuid();
  v_suc    bigint;
  v_p1     bigint;
  v_p2     bigint;
  v_cli    bigint;
  v_ped    bigint;
  v_j      json;
  v_txt    text;
  v_n      int;
  v_ok     boolean;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  -- ------------------------------------------------------------------ A0 ---
  IF to_regclass('public.bot_costo_llm_chat') IS NULL
     OR to_regclass('public.bot_cupo_desconocido') IS NULL
     OR to_regprocedure('public.bot_marcar_update(bigint,bigint)') IS NULL
     OR to_regprocedure('public.bot_costo_llm_sumar(numeric,integer,bigint)') IS NULL
     OR to_regprocedure('public.bot_costo_llm_estado(bigint)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.bot_presupuesto_llm'::regclass
                      AND attname = 'tope_chat_pct') THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA',
      MESSAGE = 'ENSAYO FALLÓ · A0 · falta la migración del bot de la ola 3 (T10 de #1690)';
  END IF;

  -- ---------------------------------------------------------------- helpers -
  CREATE OR REPLACE FUNCTION pg_temp.como(p_uid uuid) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims',
                       CASE WHEN p_uid IS NULL THEN ''
                            ELSE json_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
    PERFORM set_config('request.headers',
                       CASE WHEN p_uid IS NULL THEN '' ELSE json_build_object('x-sucursal-id', '1')::text END, true);
    IF p_uid IS NULL THEN EXECUTE 'RESET ROLE'; ELSE EXECUTE 'SET LOCAL ROLE authenticated'; END IF;
  END $f$;
  -- Corre p_sql como p_uid (NULL: como el server): 'PASA <resultado>' o '<sqlstate> <mensaje>'.
  CREATE OR REPLACE FUNCTION pg_temp.r(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    IF p_uid IS NOT NULL THEN PERFORM pg_temp.como(p_uid); END IF;
    BEGIN
      EXECUTE p_sql INTO v;
      v := 'PASA ' || COALESCE(v, '');
    EXCEPTION WHEN OTHERS THEN
      v := SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL);
    RETURN v;
  END $f$;
  -- Reemplaza p_de por p_a en la definición vigente de p_f (una vez exacta): si el texto cambió, el mutante
  -- falla en voz alta en vez de no mutar nada.
  CREATE OR REPLACE FUNCTION pg_temp.mutar(p_f text, p_de text, p_a text) RETURNS void LANGUAGE plpgsql AS $f$
  DECLARE
    v_def text := pg_get_functiondef(p_f::regprocedure);
    v_n   int := (length(v_def) - length(replace(v_def, p_de, ''))) / length(p_de);
  BEGIN
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'mutar: «%» aparece % veces en % (esperaba 1)', p_de, v_n, p_f;
    END IF;
    EXECUTE replace(v_def, p_de, p_a);
  END $f$;
  -- La suma del top de productos y si nombra al borrado: '<suma>/<con borrado>'.
  CREATE OR REPLACE FUNCTION pg_temp.top(p_suc bigint) RETURNS text LANGUAGE sql AS $f$
    WITH j AS (SELECT public.bot_ventas_periodo(public._tablero_hoy(), public._tablero_hoy(), p_suc, 10) AS v)
    SELECT COALESCE((SELECT sum((e->>'facturado')::numeric) FROM j, json_array_elements(j.v->'top_productos') e), 0)::text
           || '/' || ((j.v->'top_productos')::text LIKE '%(producto borrado)%')::text || '/' || (j.v->>'total_ventas')
      FROM j;
  $f$;
  -- Las líneas del primer pedido del historial: '<cantidad de líneas>/<suma>'.
  CREATE OR REPLACE FUNCTION pg_temp.hist(p_cli bigint, p_suc bigint) RETURNS text LANGUAGE sql AS $f$
    WITH j AS (SELECT public.bot_historico_pedidos_cliente(p_cli, gen_random_uuid(), 'admin', p_suc, 90, 20) AS v)
    SELECT COALESCE(json_array_length(j.v->'pedidos'->0->'items'), 0)::text || '/'
           || COALESCE((SELECT sum((e->>'subtotal')::numeric) FROM j j2,
                          json_array_elements(COALESCE(j2.v->'pedidos'->0->'items', '[]'::json)) e), 0)::text
      FROM j;
  $f$;
  -- Las filas del aviso de atrasados de un perfil: 'fecha:atrasado' separadas por coma ('' sin filas).
  CREATE OR REPLACE FUNCTION pg_temp.avisos(p_perfil uuid, p_hora int, p_dow int) RETURNS text LANGUAGE sql AS $f$
    SELECT COALESCE(string_agg((e->>'fecha') || ':' || (e->>'atrasado'), ',' ORDER BY e->>'fecha'), '')
      FROM json_array_elements(public.bot_aviso_atrasados_destinatarios(p_hora, p_dow)) e
     WHERE (e->>'perfil_id')::uuid = p_perfil;
  $f$;

  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'rbot-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_ad, 'admin', 'AD'), (v_pv, 'preventista', 'PV')) AS u(id, rol, que);

  -- Una sucursal propia para las ventas: el top y el total son sólo de esta boleta.
  INSERT INTO sucursales (nombre, activa, tipo) VALUES (v_tag, true, 'secundaria') RETURNING id INTO v_suc;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' p1', 100, 1000, 10, v_suc) RETURNING id INTO v_p1;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' p2', 100, 1000, 10, v_suc) RETURNING id INTO v_p2;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag || ' C', v_tag || ' C', 'Calle RBOT', v_suc) RETURNING id INTO v_cli;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, sucursal_id)
  VALUES (v_cli, v_hoy, 'pendiente', 500, 0, 'pendiente', 'app', v_suc) RETURNING id INTO v_ped;
  INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, sucursal_id)
  VALUES (v_ped, v_p1, 2, 100, 200, v_suc), (v_ped, v_p2, 3, 100, 300, v_suc);
  -- Una línea de antes de la FK RESTRICT: su producto se borró y quedó en NULL.
  UPDATE pedido_items SET producto_id = NULL WHERE pedido_id = v_ped AND producto_id = v_p2;

  -- ---------------------------------------------------- M1 · 1545-b2 ---
  -- (va antes de entregarla: pendiente de entregar es la boleta pendiente)
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.bot_metricas_admin_dia(date,bigint)'::regprocedure) ~ 'en_reparto'
     OR (public.bot_metricas_admin_dia(v_hoy, v_suc)::jsonb #>> '{pendientes_entrega,count}') IS DISTINCT FROM '1' THEN
    v_fallas := v_fallas || ('M1 · métricas: ' || COALESCE(public.bot_metricas_admin_dia(v_hoy, v_suc)::jsonb #>> '{pendientes_entrega}', '(null)'));
  END IF;

  UPDATE pedidos SET estado = 'entregado', retiro_deposito = true, fecha_entrega = now() WHERE id = v_ped;

  -- ---------------------------------------------------- V1 · PAT-5-1 ---
  v_txt := pg_temp.top(v_suc);
  IF v_txt <> '500.00/true/500.00' THEN
    v_fallas := v_fallas || ('V1 · el top de productos: ' || v_txt);
  END IF;
  BEGIN
    PERFORM pg_temp.mutar('public.bot_ventas_periodo(date,date,bigint,integer)',
                          'LEFT JOIN productos p ON p.id = pi.producto_id', 'JOIN productos p ON p.id = pi.producto_id');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.top(v_suc);
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '200.00/false/500.00' THEN v_fallas := v_fallas || ('MV1 · V1 no muerde: ' || v_txt); END IF;

  -- ---------------------------------------------------- H1 · PAT-5-1 ---
  v_txt := pg_temp.hist(v_cli, v_suc);
  IF v_txt <> '2/500.00' THEN v_fallas := v_fallas || ('H1 · el historial: ' || v_txt); END IF;
  BEGIN
    PERFORM pg_temp.mutar('public.bot_historico_pedidos_cliente(bigint,uuid,text,bigint,integer,integer)',
                          'pi LEFT JOIN productos p', 'pi JOIN productos p');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.hist(v_cli, v_suc);
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '1/200.00' THEN v_fallas := v_fallas || ('MH1 · H1 no muerde: ' || v_txt); END IF;

  -- ----------------------------------------------- R1 · Bot-B11 purga ---
  INSERT INTO bot_pedidos_pendientes (perfil_id, sucursal_id, cliente_id, items, total, created_at, expires_at, notas)
  VALUES (v_ad, v_suc, v_cli, '[]', 0, now() - interval '31 days', now() - interval '31 days', v_tag || ' viejo'),
         (v_ad, v_suc, v_cli, '[]', 0, now() - interval '29 days', now() - interval '29 days', v_tag || ' nuevo');
  INSERT INTO bot_codigos_vinculacion (codigo, perfil_id, expira_at, usado_at, created_at)
  VALUES ('RBOTVIEJ', v_ad, now() - interval '31 days', now() - interval '31 days', now() - interval '31 days'),
         ('RBOTNUEV', v_ad, now() - interval '29 days', now() - interval '29 days', now() - interval '29 days');
  INSERT INTO bot_conversaciones (telegram_user_id, mensajes, actualizado_at, perfil_id)
  VALUES (900000000001, '[]', now() - interval '31 days', v_ad), (900000000002, '[]', now() - interval '29 days', v_ad);
  INSERT INTO bot_cupo_uso (telegram_user_id, minuto_inicio, conteo_minuto, dia, conteo_dia)
  VALUES (900000000001, now() - interval '8 days', 1, v_hoy - 8, 1), (900000000002, now() - interval '6 days', 1, v_hoy - 6, 1);

  -- R2 primero: con lote 1 borra un borrador viejo y dice que quedan (hay otro viejo).
  INSERT INTO bot_pedidos_pendientes (perfil_id, sucursal_id, cliente_id, items, total, created_at, expires_at, notas)
  VALUES (v_ad, v_suc, v_cli, '[]', 0, now() - interval '40 days', now() - interval '40 days', v_tag || ' más viejo');
  DELETE FROM bot_pedidos_pendientes WHERE created_at < now() - interval '30 days' AND notas NOT LIKE v_tag || '%';
  v_j := public.purgar_retencion(1)::json;
  IF (v_j->>'bot_pedidos_pendientes') <> '1' OR (v_j->>'quedan') <> 'true' THEN
    v_fallas := v_fallas || ('R2 · lote 1: ' || v_j::text);
  END IF;
  PERFORM public.purgar_retencion(5000);
  v_txt := (SELECT string_agg(notas, ',' ORDER BY notas) FROM bot_pedidos_pendientes WHERE notas LIKE v_tag || '%')
        || '|' || (SELECT string_agg(codigo, ',' ORDER BY codigo) FROM bot_codigos_vinculacion WHERE codigo LIKE 'RBOT%')
        || '|' || (SELECT string_agg(telegram_user_id::text, ',' ORDER BY telegram_user_id) FROM bot_conversaciones
                    WHERE telegram_user_id IN (900000000001, 900000000002))
        || '|' || (SELECT string_agg(telegram_user_id::text, ',' ORDER BY telegram_user_id) FROM bot_cupo_uso
                    WHERE telegram_user_id IN (900000000001, 900000000002));
  IF v_txt IS DISTINCT FROM (v_tag || ' nuevo|RBOTNUEV|900000000002|900000000002') THEN
    v_fallas := v_fallas || ('R1 · la purga del bot: ' || COALESCE(v_txt, '(null)'));
  END IF;
  -- MR1 · con el corte del bot a 3000 días, el borrador viejo queda.
  BEGIN
    INSERT INTO bot_pedidos_pendientes (perfil_id, sucursal_id, cliente_id, items, total, created_at, expires_at, notas)
    VALUES (v_ad, v_suc, v_cli, '[]', 0, now() - interval '31 days', now() - interval '31 days', v_tag || ' mutante');
    PERFORM pg_temp.mutar('public.purgar_retencion(integer)',
                          $m$v_corte_bot      timestamptz := now() - interval '30 days';$m$,
                          $m$v_corte_bot      timestamptz := now() - interval '3000 days';$m$);
    PERFORM public.purgar_retencion(5000);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU',
      MESSAGE = (SELECT count(*) FROM bot_pedidos_pendientes WHERE notas = v_tag || ' mutante')::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '1' THEN v_fallas := v_fallas || ('MR1 · R1 no muerde: ' || v_txt); END IF;

  -- R3 · el registro del bot (90 días), el gasto por chat (13 meses) y el cupo de desconocidos (7 días).
  -- La fila vieja del registro se envejece con un UPDATE: el trigger de la 016 borra al insertar.
  INSERT INTO bot_audit_log (telegram_user_id, tipo, texto_usuario)
  VALUES (900000000003, 'mensaje', v_tag || ' log viejo'), (900000000003, 'mensaje', v_tag || ' log nuevo');
  UPDATE bot_audit_log SET created_at = now() - interval '91 days' WHERE texto_usuario = v_tag || ' log viejo';
  UPDATE bot_audit_log SET created_at = now() - interval '89 days' WHERE texto_usuario = v_tag || ' log nuevo';
  INSERT INTO bot_costo_llm_chat (mes, telegram_user_id, usd, llamadas)
  VALUES ((date_trunc('month', v_hoy) - interval '14 months')::date, 900000000003, 1, 1),
         ((date_trunc('month', v_hoy) - interval '12 months')::date, 900000000003, 1, 1);
  INSERT INTO bot_cupo_desconocido (telegram_user_id, minuto_inicio, conteo_minuto, dia, conteo_dia)
  VALUES (900000000003, now() - interval '8 days', 1, v_hoy - 8, 1), (900000000004, now() - interval '6 days', 1, v_hoy - 6, 1);
  -- Como la corre el workflow: service_role, que no es dueño de nada.
  BEGIN
    EXECUTE 'SET LOCAL ROLE service_role';
    v_j := public.purgar_retencion(5000)::json;
    EXECUTE 'RESET ROLE';
    v_txt := (SELECT string_agg(texto_usuario, ',' ORDER BY texto_usuario) FROM bot_audit_log WHERE texto_usuario LIKE v_tag || ' log%')
          || '|' || (SELECT string_agg(mes::text, ',') FROM bot_costo_llm_chat WHERE telegram_user_id = 900000000003)
          || '|' || (SELECT string_agg(telegram_user_id::text, ',') FROM bot_cupo_desconocido
                      WHERE telegram_user_id IN (900000000003, 900000000004));
  EXCEPTION WHEN OTHERS THEN
    EXECUTE 'RESET ROLE';
    v_txt := 'como service_role: ' || SQLERRM;
  END;
  IF v_txt IS DISTINCT FROM (v_tag || ' log nuevo|' || (date_trunc('month', v_hoy) - interval '12 months')::date || '|900000000004') THEN
    v_fallas := v_fallas || ('R3 · registro, gasto y cupo: ' || COALESCE(v_txt, '(null)'));
  END IF;
  -- MR2 · con el registro a 9000 días, la fila vieja queda.
  BEGIN
    INSERT INTO bot_audit_log (telegram_user_id, tipo, texto_usuario) VALUES (900000000003, 'mensaje', v_tag || ' log mutante');
    UPDATE bot_audit_log SET created_at = now() - interval '91 days' WHERE texto_usuario = v_tag || ' log mutante';
    PERFORM pg_temp.mutar('public.purgar_retencion(integer)',
                          $m$v_corte_bot_log  timestamptz := now() - interval '90 days';$m$,
                          $m$v_corte_bot_log  timestamptz := now() - interval '9000 days';$m$);
    PERFORM public.purgar_retencion(5000);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU',
      MESSAGE = (SELECT count(*) FROM bot_audit_log WHERE texto_usuario = v_tag || ' log mutante')::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '1' THEN v_fallas := v_fallas || ('MR2 · R3 no muerde: ' || v_txt); END IF;
  -- MR3 · sin el DELETE para service_role, la purga del workflow falla.
  BEGIN
    REVOKE DELETE ON TABLE public.bot_cupo_desconocido FROM service_role;
    EXECUTE 'SET LOCAL ROLE service_role';
    PERFORM public.purgar_retencion(5000);
    EXECUTE 'RESET ROLE';
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = 'pasó';
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN EXECUTE 'RESET ROLE'; v_txt := SQLSTATE;
  END;
  IF v_txt <> '42501' THEN v_fallas := v_fallas || ('MR3 · R3 no muerde: ' || v_txt); END IF;

  -- K1 · Bot-B21: el cupo del no vinculado va en su tabla; el del vinculado no se toca.
  -- El cuarto del minuto avisa (una vez) y el quinto calla.
  v_txt := '';
  FOR v_n IN 1 .. 5 LOOP
    v_j := public.bot_consumir_cupo_desconocido(900000000005, 3, 20)::json;
    v_txt := v_txt || (v_j ->> 'ok') || COALESCE('/' || (v_j ->> 'avisar'), '') || ',';
  END LOOP;
  v_txt := v_txt || (SELECT count(*) FROM bot_cupo_uso WHERE telegram_user_id = 900000000005)::text;
  IF v_txt <> 'true,true,true,false/true,false/false,0' THEN v_fallas := v_fallas || ('K1 · el cupo del desconocido: ' || v_txt); END IF;
  BEGIN
    PERFORM pg_temp.mutar('public.bot_consumir_cupo_desconocido(bigint,integer,integer)',
                          'INSERT INTO bot_cupo_desconocido AS c', 'INSERT INTO bot_cupo_uso AS c');
    PERFORM public.bot_consumir_cupo_desconocido(900000000006, 3, 20);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU',
      MESSAGE = (SELECT count(*) FROM bot_cupo_uso WHERE telegram_user_id = 900000000006)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '1' THEN v_fallas := v_fallas || ('MK1 · K1 no muerde: ' || v_txt); END IF;
  -- MK2 · con el aviso en todo mensaje pasado (`>` en vez de `=`), el quinto también avisa.
  BEGIN
    PERFORM pg_temp.mutar('public.bot_consumir_cupo_desconocido(bigint,integer,integer)',
                          '''avisar'', v_min = p_max_por_minuto + 1', '''avisar'', v_min > p_max_por_minuto');
    FOR v_n IN 1 .. 4 LOOP PERFORM public.bot_consumir_cupo_desconocido(900000000007, 3, 20); END LOOP;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU',
      MESSAGE = public.bot_consumir_cupo_desconocido(900000000007, 3, 20) ->> 'avisar';
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'true' THEN v_fallas := v_fallas || ('MK2 · K1 no muerde: ' || v_txt); END IF;
  -- El del día: 20 en el día, el 21 avisa y el 22 calla (en otro minuto, para que no corte el del minuto).
  UPDATE bot_cupo_desconocido SET conteo_dia = 20, conteo_minuto = 0, minuto_inicio = now() - interval '5 minutes',
         dia = v_hoy
   WHERE telegram_user_id = 900000000005;
  v_j := public.bot_consumir_cupo_desconocido(900000000005, 3, 20)::json;
  v_txt := (v_j ->> 'motivo') || '/' || (v_j ->> 'avisar');
  v_j := public.bot_consumir_cupo_desconocido(900000000005, 3, 20)::json;
  v_txt := v_txt || ',' || (v_j ->> 'motivo') || '/' || (v_j ->> 'avisar');
  IF v_txt <> 'por_dia/true,por_dia/false' THEN v_fallas := v_fallas || ('K1 · el aviso del día: ' || v_txt); END IF;

  -- ------------------------------------------- C1 · Bot-B11 tope de códigos ---
  -- Los dos códigos de R1 no cuentan: son de hace un mes y de otro perfil.
  v_txt := '';
  FOR v_n IN 1 .. 6 LOOP
    v_txt := v_txt || left(pg_temp.r(v_pv, 'SELECT public.generar_codigo_vinculacion_bot()::text'), 5) || ',';
  END LOOP;
  IF v_txt <> 'PASA ,PASA ,PASA ,PASA ,PASA ,P0001,'
     OR pg_temp.r(v_pv, 'SELECT public.generar_codigo_vinculacion_bot()::text') NOT LIKE 'P0001 Generaste 5 códigos%' THEN
    v_fallas := v_fallas || ('C1 · el tope de códigos: ' || v_txt);
  END IF;
  BEGIN
    PERFORM pg_temp.mutar('public.generar_codigo_vinculacion_bot()',
                          'c.created_at > now() - interval ''1 hour'') >= 5 THEN',
                          'c.created_at > now() - interval ''1 hour'') >= 500 THEN');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU',
      MESSAGE = left(pg_temp.r(v_pv, 'SELECT public.generar_codigo_vinculacion_bot()::text'), 5);
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'PASA ' THEN v_fallas := v_fallas || ('MC1 · C1 no muerde: ' || v_txt); END IF;

  -- ------------------------------------------------ D1 · Bot-B15 dedup ---
  INSERT INTO bot_updates_procesados (bot_id, update_id, recibido_at)
  VALUES (0, 900000000555, now() - interval '49 hours'), (0, 900000000556, now() - interval '47 hours');
  v_txt := public.bot_marcar_update(900000000100, 111)::text || ','
        || public.bot_marcar_update(900000000100, 111)::text || ','
        || public.bot_marcar_update(900000000100, 222)::text || ','
        || public.bot_marcar_update(900000000100)::text || ','
        || public.bot_marcar_update(900000000100)::text || ',';
  -- Aparte: una subconsulta en la misma expresión ve la foto de antes de las llamadas.
  v_txt := v_txt || (SELECT count(*) FROM bot_updates_procesados WHERE update_id IN (900000000555, 900000000556))::text;
  IF v_txt <> 'true,false,true,true,false,1' THEN v_fallas := v_fallas || ('D1 · el dedup: ' || v_txt); END IF;
  BEGIN
    PERFORM pg_temp.mutar('public.bot_marcar_update(bigint,bigint)',
                          'VALUES (COALESCE(p_bot_id, 0), p_update_id)', 'VALUES (0, p_update_id)');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU',
      MESSAGE = public.bot_marcar_update(900000000200, 111)::text || ',' || public.bot_marcar_update(900000000200, 222)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'true,false' THEN v_fallas := v_fallas || ('MD1 · D1 no muerde: ' || v_txt); END IF;
  BEGIN
    INSERT INTO bot_updates_procesados (bot_id, update_id, recibido_at) VALUES (0, 900000000557, now() - interval '49 hours');
    PERFORM pg_temp.mutar('public.bot_marcar_update(bigint,bigint)', 'INTERVAL ''48 hours''', 'INTERVAL ''7 days''');
    PERFORM public.bot_marcar_update(900000000300, 111);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU',
      MESSAGE = (SELECT count(*) FROM bot_updates_procesados WHERE update_id = 900000000557)::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '1' THEN v_fallas := v_fallas || ('MD2 · D1 no muerde: ' || v_txt); END IF;

  -- -------------------------------------------- T1 · Bot-B19 atrasados ---
  -- Vinculado y configurado desde hace dos días: ayer ya lo tenía así.
  INSERT INTO bot_usuarios (telegram_user_id, perfil_id, rol, sucursal_id, activo, vinculado_at)
  VALUES (900000000010, v_pv, 'preventista', 1, true, now() - interval '2 days');
  INSERT INTO bot_digest_config (perfil_id, aviso_atrasados_activo, aviso_atrasados_hora, aviso_atrasados_dias, actualizado_at)
  VALUES (v_pv, true, 8, ARRAY[1]::smallint[], now() - interval '2 days');
  -- El martes (2) a las 10: el del lunes, que no salió. A las 7, nada. El lunes (1) a las 10: el de hoy.
  v_txt := pg_temp.avisos(v_pv, 10, 2) || '|' || pg_temp.avisos(v_pv, 7, 2) || '|' || pg_temp.avisos(v_pv, 10, 1);
  IF v_txt <> format('%s:true||%s:false', v_hoy - 1, v_hoy) THEN
    v_fallas := v_fallas || ('T1 · el aviso de ayer: ' || v_txt);
  END IF;
  -- Con cualquier marca de ayer ('ok', 'enviando' y también 'error') no se recupera; con una de hoy
  -- (la edge function de antes reservaba el recuperado con la fecha de hoy), tampoco.
  INSERT INTO bot_avisos_atrasados_enviados (perfil_id, fecha, telegram_user_id, status, sent_at)
  VALUES (v_pv, v_hoy - 1, 900000000010, 'ok', now());
  v_txt := pg_temp.avisos(v_pv, 10, 2);
  UPDATE bot_avisos_atrasados_enviados SET status = 'enviando' WHERE perfil_id = v_pv AND fecha = v_hoy - 1;
  v_txt := v_txt || '|' || pg_temp.avisos(v_pv, 10, 2);
  UPDATE bot_avisos_atrasados_enviados SET status = 'error' WHERE perfil_id = v_pv AND fecha = v_hoy - 1;
  v_txt := v_txt || '|' || pg_temp.avisos(v_pv, 10, 2);
  UPDATE bot_avisos_atrasados_enviados SET fecha = v_hoy, status = 'enviando' WHERE perfil_id = v_pv;
  v_txt := v_txt || '|' || pg_temp.avisos(v_pv, 10, 2);
  IF v_txt <> '|||' THEN
    v_fallas := v_fallas || ('T1 · con una marca de ayer o de hoy: ' || v_txt);
  END IF;
  -- MT3 · aceptando un 'error' de ayer y sin mirar la marca de hoy (como estaba), sale dos veces.
  UPDATE bot_avisos_atrasados_enviados SET fecha = v_hoy - 1, status = 'error' WHERE perfil_id = v_pv;
  BEGIN
    PERFORM pg_temp.mutar('public.bot_aviso_atrasados_destinatarios(integer,integer)',
                          'AND a.fecha IN (f.fecha, public._tablero_hoy())',
                          'AND a.fecha = f.fecha AND a.status <> ''error''');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = '[' || pg_temp.avisos(v_pv, 10, 2) || ']';
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> format('[%s:true]', v_hoy - 1) THEN v_fallas := v_fallas || ('MT3 · T1 no muerde: ' || v_txt); END IF;
  DELETE FROM bot_avisos_atrasados_enviados WHERE perfil_id = v_pv;
  -- Vinculado hoy, o con la configuración tocada hoy: lo de ayer no se sabe y no se recupera.
  UPDATE bot_usuarios SET vinculado_at = now() WHERE telegram_user_id = 900000000010;
  v_txt := pg_temp.avisos(v_pv, 10, 2);
  UPDATE bot_usuarios SET vinculado_at = now() - interval '2 days' WHERE telegram_user_id = 900000000010;
  UPDATE bot_digest_config SET actualizado_at = now() WHERE perfil_id = v_pv;
  v_txt := v_txt || '|' || pg_temp.avisos(v_pv, 10, 2);
  UPDATE bot_digest_config SET actualizado_at = now() - interval '2 days' WHERE perfil_id = v_pv;
  IF v_txt <> '|' THEN v_fallas := v_fallas || ('T1 · vinculado o configurado hoy: ' || v_txt); END IF;
  -- MT4 · sin mirar desde cuándo está vinculado, sale.
  UPDATE bot_usuarios SET vinculado_at = now() WHERE telegram_user_id = 900000000010;
  BEGIN
    PERFORM pg_temp.mutar('public.bot_aviso_atrasados_destinatarios(integer,integer)',
                          'bu.vinculado_at < (public._tablero_hoy()', 'now() > (public._tablero_hoy()');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = '[' || pg_temp.avisos(v_pv, 10, 2) || ']';
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> format('[%s:true]', v_hoy - 1) THEN v_fallas := v_fallas || ('MT4 · T1 no muerde: ' || v_txt); END IF;
  UPDATE bot_usuarios SET vinculado_at = now() - interval '2 days' WHERE telegram_user_id = 900000000010;
  -- MT1 · sin la fila de ayer, el martes no hay nada.
  BEGIN
    PERFORM pg_temp.mutar('public.bot_aviso_atrasados_destinatarios(integer,integer)',
                          '(public._tablero_hoy() - 1, true, ((p_dow + 5) % 7) + 1)', '(public._tablero_hoy() - 1, true, 0)');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = '[' || pg_temp.avisos(v_pv, 10, 2) || ']';
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '[]' THEN v_fallas := v_fallas || ('MT1 · T1 no muerde: ' || v_txt); END IF;
  -- El cruce de la semana: con aviso los domingos (7), el lunes (1) se recupera el del domingo.
  UPDATE bot_digest_config SET aviso_atrasados_dias = ARRAY[7]::smallint[], actualizado_at = now() - interval '2 days'
   WHERE perfil_id = v_pv;
  v_txt := pg_temp.avisos(v_pv, 10, 1);
  IF v_txt <> format('%s:true', v_hoy - 1) THEN v_fallas := v_fallas || ('T1 · lunes → domingo: ' || v_txt); END IF;
  -- MT5 · con «el día anterior» como p_dow − 1, el lunes da 0 y el domingo no se recupera.
  BEGIN
    PERFORM pg_temp.mutar('public.bot_aviso_atrasados_destinatarios(integer,integer)',
                          '((p_dow + 5) % 7) + 1)', 'p_dow - 1)');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = '[' || pg_temp.avisos(v_pv, 10, 1) || ']';
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '[]' THEN v_fallas := v_fallas || ('MT5 · T1 no muerde: ' || v_txt); END IF;
  -- Lunes y martes: el martes sólo sale el de hoy.
  UPDATE bot_digest_config SET aviso_atrasados_dias = ARRAY[1, 2]::smallint[], actualizado_at = now() - interval '2 days'
   WHERE perfil_id = v_pv;
  v_txt := pg_temp.avisos(v_pv, 10, 2);
  IF v_txt <> format('%s:false', v_hoy) THEN
    v_fallas := v_fallas || ('T1 · lunes y martes: ' || v_txt);
  END IF;
  BEGIN
    PERFORM pg_temp.mutar('public.bot_aviso_atrasados_destinatarios(integer,integer)',
                          'AND NOT (f.atrasado AND', 'AND NOT (false AND');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = pg_temp.avisos(v_pv, 10, 2);
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> format('%s:true,%s:false', v_hoy - 1, v_hoy) THEN
    v_fallas := v_fallas || ('MT2 · T1 no muerde: ' || v_txt);
  END IF;

  -- ------------------------------------------------- B1 · Bot-B10 gasto ---
  INSERT INTO bot_presupuesto_llm (id, techo_usd_mes, tope_chat_pct) VALUES (true, 10, 25)
  ON CONFLICT (id) DO UPDATE SET techo_usd_mes = 10, tope_chat_pct = 25;
  DELETE FROM bot_costo_llm_mensual;
  DELETE FROM bot_costo_llm_chat;
  v_txt := (public.bot_costo_llm_sumar(2.4, 1, 900000000101)::jsonb ->> 'nivel_chat') || ','
        || (public.bot_costo_llm_sumar(0.2, 1, 900000000101)::jsonb ->> 'nivel_chat') || ','
        || (public.bot_costo_llm_estado(900000000101)::jsonb ->> 'nivel_chat') || ','
        || (public.bot_costo_llm_estado(900000000102)::jsonb ->> 'nivel_chat') || ','
        || (public.bot_costo_llm_estado(900000000102)::jsonb ->> 'nivel') || ','
        || (public.bot_costo_llm_sumar(0.1, 1)::jsonb ->> 'usd') || ','
        || (SELECT sum(usd) FROM bot_costo_llm_chat)::text || ','
        || (public.bot_costo_llm_estado()::jsonb ->> 'tope_chat');
  IF v_txt <> 'ok,agotado,agotado,ok,ok,2.7000,2.600000,2.500000' THEN
    v_fallas := v_fallas || ('B1 · el gasto por chat: ' || v_txt);
  END IF;
  BEGIN
    UPDATE bot_presupuesto_llm SET tope_chat_pct = 'NaN' WHERE id;
    v_txt := 'aceptó NaN';
  EXCEPTION WHEN check_violation THEN v_txt := 'ok';
  END;
  IF v_txt <> 'ok' THEN v_fallas := v_fallas || ('B1 · el tope: ' || v_txt); END IF;
  BEGIN
    PERFORM pg_temp.mutar('public.bot_costo_llm_estado(bigint)',
                          'WHERE c.mes = m.mes AND c.telegram_user_id = p_telegram_user_id', 'WHERE c.mes = m.mes');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = public.bot_costo_llm_estado(900000000102)::jsonb ->> 'nivel_chat';
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'agotado' THEN v_fallas := v_fallas || ('MB1 · B1 no muerde: ' || v_txt); END IF;
  BEGIN
    PERFORM pg_temp.mutar('public.bot_costo_llm_sumar(numeric,integer,bigint)',
                          'IF p_telegram_user_id IS NOT NULL THEN', 'IF false THEN');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = public.bot_costo_llm_sumar(3, 1, 900000000103)::jsonb ->> 'nivel_chat';
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'ok' THEN v_fallas := v_fallas || ('MB2 · B1 no muerde: ' || v_txt); END IF;

  -- --------------------------------------------- P1 · PRM-6 cupo de promos ---
  -- Una promo con límite 5 en la sucursal del ensayo y otra en la 1: la de la 1 no sale; la del ensayo,
  -- con la cuenta del trigger (_promo_usos): un pedido vivo ya regaló 2, así que quedan 3.
  INSERT INTO promociones (nombre, tipo, fecha_inicio, sucursal_id, limite_usos)
  VALUES (v_tag || ' promo', 'bonificacion', v_hoy, v_suc, 5), (v_tag || ' promo 1', 'bonificacion', v_hoy, 1, 7);
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, sucursal_id)
  VALUES (v_cli, v_hoy, 'pendiente', 0, 0, 'pendiente', 'app', v_suc) RETURNING id INTO v_ped;
  INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, sucursal_id,
                            es_bonificacion, promocion_id)
  SELECT v_ped, v_p1, 2, 0, 0, v_suc, true, pr.id FROM promociones pr WHERE pr.nombre = v_tag || ' promo';
  SELECT string_agg((e->>'limite_usos') || '/' || (e->>'usos') || '/' || (e->>'quedan'), ',')
    INTO v_txt FROM json_array_elements(public.bot_promos_cupo(v_suc)) e;
  IF v_txt IS DISTINCT FROM '5/2/3' THEN v_fallas := v_fallas || ('P1 · el cupo: ' || COALESCE(v_txt, '(vacío)')); END IF;
  -- MP2 · con quedan = el límite (sin restar los usos), da 5.
  BEGIN
    PERFORM pg_temp.mutar('public.bot_promos_cupo(bigint)',
                          'GREATEST(pr.limite_usos - (u.usos - u.del_pedido), 0)', 'pr.limite_usos');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU',
      MESSAGE = (SELECT e->>'quedan' FROM json_array_elements(public.bot_promos_cupo(v_suc)) e LIMIT 1);
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '5' THEN v_fallas := v_fallas || ('MP2 · P1 no muerde: ' || v_txt); END IF;
  BEGIN
    PERFORM pg_temp.mutar('public.bot_promos_cupo(bigint)', 'WHERE pr.sucursal_id = p_sucursal_id', 'WHERE true');
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = (SELECT count(*) FROM json_array_elements(public.bot_promos_cupo(v_suc)) e
                                                         WHERE (e->>'limite_usos') = '7')::text;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> '1' THEN v_fallas := v_fallas || ('MP1 · P1 no muerde: ' || v_txt); END IF;

  -- ------------------------------------------------------------ permisos ---
  IF has_function_privilege('authenticated', 'public.bot_marcar_update(bigint,bigint)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.bot_costo_llm_sumar(numeric,integer,bigint)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.bot_costo_llm_estado(bigint)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.purgar_retencion(integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.bot_promos_cupo(bigint)', 'EXECUTE')
     OR has_table_privilege('authenticated', 'public.bot_costo_llm_chat', 'SELECT') THEN
    v_fallas := v_fallas || text 'G1 · authenticated alcanza algo de server';
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · A0 V1 H1 M1 R1 R2 R3 K1 C1 D1 T1 B1 P1 G1 MV1 MH1 MR1 MR2 MR3 MK1 MK2 MC1 MD1 MD2 MT1 MT2 MT3 MT4 MT5 MB1 MB2 MP1 MP2 (hoy %s)', v_hoy);
 END;
END
$ensayo$;
