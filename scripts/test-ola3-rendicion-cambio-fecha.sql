-- Ensayo de la migración NNN_ola3_rendicion_cambio_fecha (#1736, ola 3 de #1690): un cambio de la
-- entrega que tocaría una rendición cerrada se rechaza por cualquier camino (también el del server),
-- con la rendición tomada y con el motivo según su estado, en vez de borrar el control sin motivo y
-- sin dejar la reapertura. Lo que la rendición no cuenta (un vale blanco) pasa.
--
-- Un único DO que arma sus propios datos (gente y boletas nuevas en la sucursal 1) y termina SIEMPRE
-- en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre la base de CI sin datos.
-- Sin la migración falla (C1: el cambio del server entra y borra la rendición); con ella, ENSAYO OK.
-- Usa el día argentino (`_tablero_hoy()`), nunca CURRENT_DATE.
--
-- Gente: A, B, D, R, V choferes de la 1; E encargado; AD admin. «Server» es una consulta como postgres,
-- sin sesión: lo mismo que ve el trigger cuando el cambio lo hace una RPC DEFINER.
--
--   C0 · A entregó la boleta p1 ($ 10.000) hoy y la cobró en efectivo; E cierra con $ 10.000 contados:
--        confirmada.
--   C1 · El server le pasa la entrega de p1 a ayer: se rechaza diciendo quién la cerró («la cerró un
--        encargado») y quién la reabre (el encargado, las suyas hasta 7 días; si no, un admin), y la
--        rendición de A sigue confirmada con $ 10.000, sin reapertura anotada. Antes se borraba.
--   C1b· Lo mismo desde una RPC que llama E (el server con la sesión de E): «la cerraste vos».
--   C2 · El server cancela p1 (entregado → cancelado): se rechaza igual.
--   C3 · El server le pasa p1 a B: se rechaza igual.
--   C4 · El server entrega hoy la boleta p2 de A (una entrega nueva en un día cerrado): se rechaza.
--   C5 · Por REST (E edita la fecha de entrega de p1) se rechazaba y se sigue rechazando.
--   C9 · Resuelta: R cobró $ 1.000 y se contaron $ 900; AD imputa los $ 100. El server le pasa la
--        entrega a ayer: «un admin tiene que deshacer la resolución y después reabrirla».
--   DR · D2 (decisión del dueño 02/12), la resuelta de R se reabre en dos pasos: «Reabrir control»
--        sobre la resuelta se rechaza (también al admin); AD deshace la resolución (el faltante de
--        $ 100 se anula y queda en disconformidad); E no la reabre («la reabre sólo un admin»); AD sin
--        motivo, tampoco; AD con motivo, sí: queda en rendicion_reaperturas como disconformidad con los
--        $ 900, sin faltantes vivos, y con la nota del desacuerdo y su momento (decisión del dueño 02/12),
--        que el resumen de la rendición devuelve. El server pasa la entrega a ayer y entra; E la vuelve
--        a cerrar.
--   CD · Disconformidad: D cobró $ 1.000 y se contaron $ 900. El server le pasa la entrega a ayer:
--        «se cierra resolviéndola, o un admin la reabre».
--   C10· Lo que la rendición no cuenta pasa (como _rendicion_entregas): V tiene la rendición
--        confirmada y un vale blanco entregado hoy. C10c: E, por REST, le pasa la entrega del vale a
--        ayer y entra. C10b: el server se lo pasa a A con la entrega de hoy (A también cerrada) y entra.
--        C10: el server cancela el vale y entra. Las rendiciones de A y de V no se tocan.
--   CL · La rendición se toma también por el camino del server: entregar una boleta de B (sin
--        rendición) deja tomada, compartida, la rendición de B de hoy.
--   C7 · Reabrir y mover (el camino bueno): E reabre la de A con motivo (queda en rendicion_reaperturas
--        con los $ 10.000); el server pasa la entrega a ayer y entra. E la vuelve a cerrar con $ 9.000:
--        queda en disconformidad y lo contado original son los $ 10.000, con el motivo de ESA reapertura.
--   AUD· REND-*, FALT-*, PAGO-* y GASTO-A de auditoria_integridad() como estaban antes del ensayo.
--
-- Mutantes (cada freno muerde): cada uno cambia una función dentro de un bloque que se deshace.
--   M1 · sin el freno de la confirmada, el server pasa la entrega de p1 a ayer y la rendición se borra (C1).
--   M2 · sin el freno de la resuelta, la de R se borra (C9).
--   M3 · sin el freno en la rama del día nuevo, la entrega nueva de p2 borra la de A (C4).
--   M4 · sin «sólo lo que la rendición cuenta» en la rama del día de antes, cancelar el vale se rechaza (C10).
--   M5 · lo mismo en la rama del día nuevo: pasarle el vale a A se rechaza (C10b).
--   M6 · sin tomar la rendición, la de B no queda tomada (CL).
--   M7 · sin el espejo en pedidos_proteger_columnas, mover el vale por REST se rechaza (C10c).
--   M8 · el server no frenaba con la disconformidad antes del freno nuevo: sin esa rama, se borra (CD).
--   M9 · sin la excepción del admin, AD no reabre la disconformidad (DR).
--   M10· con la excepción para todos, E reabre la disconformidad (DR).
--   M11· sin guardar la nota del desacuerdo, la reapertura no la tiene (DR).
-- La carrera en sí (40001 con un cierre en curso) pide dos sesiones: la mide el arnés de concurrencia.

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'CF ' || left(gen_random_uuid()::text, 8);
  v_a      uuid := gen_random_uuid();
  v_b      uuid := gen_random_uuid();
  v_d      uuid := gen_random_uuid();
  v_r      uuid := gen_random_uuid();
  v_v      uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_ad     uuid := gen_random_uuid();
  v_cli    bigint;
  v_p1     bigint;
  v_p2     bigint;
  v_p5     bigint;
  v_p6     bigint;
  v_p7     bigint;
  v_p8     bigint;
  v_vb     bigint;
  v_sql    text;
  v_obs    text;
  v_disc_at timestamptz;
  v_txt    text;
  v_aud0   text;
  v_dia    text := to_char(public._tablero_hoy(), 'DD/MM/YYYY');
  v_rx     text;
  v_rx_vos text;
  v_rx_res text;
  v_rx_dis text;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  v_rx := '^42501 La rendición del ' || v_dia || ' de ese transportista ya fue controlada \(la cerró un encargado\): '
          || 'este cambio la reabriría\. Reabrila primero desde Rendiciones con el motivo: un encargado reabre sólo '
          || 'las que cerró él, hasta 7 días después; si no, la reabre un admin\.$';
  v_rx_vos := '^42501 La rendición del ' || v_dia || ' de ese transportista ya fue controlada \(la cerraste vos\): ';
  v_rx_res := '^42501 La rendición del ' || v_dia || ' de ese transportista ya está resuelta: este cambio la reabriría\. '
              || 'Un admin tiene que deshacer la resolución y después reabrirla desde Rendiciones, con el motivo\.$';
  v_rx_dis := '^42501 La rendición del ' || v_dia || ' de ese transportista está en disconformidad: este cambio la '
              || 'reabriría\. Se cierra resolviéndola, o un admin la reabre primero desde Rendiciones, con el motivo\.$';

  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'cf-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_a, 'transportista', 'A'), (v_b, 'transportista', 'B'), (v_d, 'transportista', 'D'),
                 (v_r, 'transportista', 'R'), (v_v, 'transportista', 'V'),
                 (v_e, 'encargado', 'E'), (v_ad, 'admin', 'AD')) AS u(id, rol, que);

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag, v_tag, 'Calle CF 1', 1) RETURNING id INTO v_cli;

  -- p1 ($ 10.000) y p2 ($ 5.000) de A; p5 de R, p6 de V, p7 de D y p8 de B ($ 1.000). Asignadas, de hoy.
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 10000, 0, 'pendiente', 'app', v_e, v_e, 1, v_a) RETURNING id INTO v_p1;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 5000, 0, 'pendiente', 'app', v_e, v_e, 1, v_a) RETURNING id INTO v_p2;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, v_r) RETURNING id INTO v_p5;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, v_v) RETURNING id INTO v_p6;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, v_d) RETURNING id INTO v_p7;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, v_b) RETURNING id INTO v_p8;
  -- Entregadas hoy, por el server (todavía no hay rendición cerrada).
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id IN (v_p1, v_p5, v_p6, v_p7);
  -- El vale blanco de V, entregado hoy (nace entregado y saldado).
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id, tipo_factura, fecha_entrega)
  VALUES (v_cli, v_hoy, 'entregado', 1000, 1000, 'pagado', 'app', v_e, v_e, 1, v_v, 'VB', now()) RETURNING id INTO v_vb;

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
  -- Como p_uid (o como el server, con NULL): PASA <resultado> o el SQLSTATE y el mensaje.
  CREATE OR REPLACE FUNCTION pg_temp.r(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM pg_temp.como(p_uid, CASE WHEN p_uid IS NULL THEN NULL ELSE 1 END);
    BEGIN
      EXECUTE p_sql INTO v;
      v := 'PASA ' || COALESCE(v, '');
    EXCEPTION WHEN OTHERS THEN
      v := SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL, NULL);
    RETURN v;
  END $f$;
  -- El server con la sesión de p_uid: una RPC DEFINER que llama esa persona.
  CREATE OR REPLACE FUNCTION pg_temp.rpc_de(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    PERFORM set_config('request.jwt.claim.sub', p_uid::text, true);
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
  CREATE OR REPLACE FUNCTION pg_temp.cerrar(p_t uuid, p_estado text, p_contado numeric) RETURNS text
  LANGUAGE sql AS $f$
    SELECT format('SELECT public.confirmar_rendicion(public._tablero_hoy(), %L::uuid, %L, %L::jsonb, ''ensayo CF'')::text',
                  p_t, p_estado, jsonb_build_object('vistos', '[]'::jsonb, 'efectivo_contado', p_contado));
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.estado(p_t uuid) RETURNS text LANGUAGE sql AS $f$
    SELECT estado || '/' || COALESCE(efectivo_contado::text, 'sin número')
      FROM rendiciones_control WHERE transportista_id = p_t AND fecha = public._tablero_hoy() AND sucursal_id = 1;
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.reaperturas(p_t uuid) RETURNS bigint LANGUAGE sql AS $f$
    SELECT count(*) FROM rendicion_reaperturas WHERE transportista_id = p_t AND sucursal_id = 1;
  $f$;
  -- El server mueve la entrega de p_ped un día para atrás.
  CREATE OR REPLACE FUNCTION pg_temp.a_ayer(p_ped bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT format('UPDATE pedidos SET fecha_entrega = fecha_entrega - interval ''1 day'' WHERE id = %s RETURNING id::text', p_ped);
  $f$;
  -- La rendición de hoy de p_t tomada compartida por esta sesión (_rendicion_clave en pg_locks).
  CREATE OR REPLACE FUNCTION pg_temp.tomada(p_t uuid) RETURNS boolean LANGUAGE sql AS $f$
    SELECT EXISTS (SELECT 1 FROM pg_locks l
                    WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.mode = 'ShareLock' AND l.granted
                      AND ((l.classid::bigint << 32) | l.objid::bigint)
                          = public._rendicion_clave(p_t, public._tablero_hoy(), 1));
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
  -- Un mutante: arma la mutación, corre p_sql como p_uid (NULL: el server) y dice si muerde con
  -- p_muerde(resultado). El bloque se deshace siempre.
  CREATE OR REPLACE FUNCTION pg_temp.mutante(p_f text, p_de text, p_a text, p_veces int, p_uid uuid, p_sql text,
                                             p_ok_rx text) RETURNS text
  LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    BEGIN
      PERFORM pg_temp.mutar(p_f, p_de, p_a, p_veces);
      v := pg_temp.r(p_uid, p_sql);
      RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v;
    EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v := SQLERRM;
              WHEN OTHERS THEN RETURN 'el mutante no se armó: ' || SQLERRM;
    END;
    -- p_ok_rx: lo que da CON el freno; si el mutante da lo mismo, no muerde.
    RETURN CASE WHEN v ~ p_ok_rx THEN 'no muerde: ' || v ELSE 'muerde' END;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.aud() RETURNS text LANGUAGE sql AS $f$
    SELECT string_agg(format('%s=%s', e->>'id', e->>'violaciones'), ', ')
      FROM jsonb_array_elements(public.auditoria_integridad()->'checks') e
     WHERE (e->>'id' LIKE 'FALT-%' OR e->>'id' LIKE 'REND-%' OR e->>'id' LIKE 'PAGO-%' OR e->>'id' = 'GASTO-A')
       AND (e->>'violaciones')::bigint <> 0;
  $f$;
  v_aud0 := pg_temp.aud();

  -- ------------------------------------------------------------------- C0 ---
  FOR v_txt IN SELECT unnest(ARRAY[pg_temp.r(v_a, pg_temp.cobro(v_p1, 10000)), pg_temp.r(v_v, pg_temp.cobro(v_p6, 1000)),
                                   pg_temp.r(v_d, pg_temp.cobro(v_p7, 1000)), pg_temp.r(v_r, pg_temp.cobro(v_p5, 1000))]) LOOP
    IF v_txt NOT LIKE 'PASA%' THEN
      RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · C0 · un cobro no entró: ' || v_txt;
    END IF;
  END LOOP;
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_a, 'confirmada', 10000));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_a) IS DISTINCT FROM 'confirmada/10000.00' THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA',
      MESSAGE = format('ENSAYO FALLÓ · C0 · la de A no quedó confirmada (%s; %s)', v_txt, pg_temp.estado(v_a));
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_v, 'confirmada', 1000));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_v) IS DISTINCT FROM 'confirmada/1000.00' THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA',
      MESSAGE = format('ENSAYO FALLÓ · C0 · la de V no quedó confirmada (%s; %s)', v_txt, pg_temp.estado(v_v));
  END IF;

  -- ------------------------------------------------------------------- C1 ---
  v_txt := pg_temp.r(NULL, pg_temp.a_ayer(v_p1));
  IF v_txt !~ v_rx THEN
    v_fallas := v_fallas || ('C1 · el server movió la entrega de un día cerrado o el motivo no es el de la confirmada: ' || v_txt);
  END IF;
  IF pg_temp.estado(v_a) IS DISTINCT FROM 'confirmada/10000.00' OR pg_temp.reaperturas(v_a) <> 0 THEN
    v_fallas := v_fallas || format('C1 · la rendición de A cambió (%s; %s reaperturas)',
                                   COALESCE(pg_temp.estado(v_a), 'borrada'), pg_temp.reaperturas(v_a));
  END IF;
  v_txt := pg_temp.mutante('public._rendicion_frenar_cambio_entrega(uuid,bigint,date)',
                           '  ELSIF r.estado = ''confirmada'' THEN', '  ELSIF false THEN', 1, NULL, pg_temp.a_ayer(v_p1), '^42501 ');
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M1 · C1 ' || v_txt); END IF;

  v_txt := pg_temp.rpc_de(v_e, pg_temp.a_ayer(v_p1));
  IF v_txt !~ v_rx_vos THEN
    v_fallas := v_fallas || ('C1b · desde una RPC de quien la cerró, el motivo no dice «la cerraste vos»: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- C2 ---
  v_txt := pg_temp.r(NULL, format('UPDATE pedidos SET estado = ''cancelado'', motivo_cancelacion = ''ensayo CF'', motivo_cancelacion_tipo = ''otro'' WHERE id = %s RETURNING id::text', v_p1));
  IF v_txt !~ v_rx OR pg_temp.estado(v_a) IS DISTINCT FROM 'confirmada/10000.00' THEN
    v_fallas := v_fallas || format('C2 · el server canceló una entrega de un día cerrado (%s; %s)', v_txt, pg_temp.estado(v_a));
  END IF;

  -- ------------------------------------------------------------------- C3 ---
  v_txt := pg_temp.r(NULL, format('UPDATE pedidos SET transportista_id = %L WHERE id = %s RETURNING id::text', v_b, v_p1));
  IF v_txt !~ v_rx OR pg_temp.estado(v_a) IS DISTINCT FROM 'confirmada/10000.00' THEN
    v_fallas := v_fallas || format('C3 · el server cambió el chofer de una entrega de un día cerrado (%s; %s)', v_txt, pg_temp.estado(v_a));
  END IF;

  -- ------------------------------------------------------------------- C4 ---
  v_txt := pg_temp.r(NULL, format('UPDATE pedidos SET estado = ''entregado'', fecha_entrega = now() WHERE id = %s RETURNING id::text', v_p2));
  IF v_txt !~ v_rx OR pg_temp.estado(v_a) IS DISTINCT FROM 'confirmada/10000.00' THEN
    v_fallas := v_fallas || format('C4 · el server entregó en un día cerrado (%s; %s)', v_txt, pg_temp.estado(v_a));
  END IF;
  v_txt := pg_temp.mutante('public.anular_control_por_cambio_fecha_entrega()',
                           'PERFORM public._rendicion_frenar_cambio_entrega(NEW.transportista_id, NEW.sucursal_id, v_dia);',
                           'NULL;', 1, NULL,
                           format('UPDATE pedidos SET estado = ''entregado'', fecha_entrega = now() WHERE id = %s RETURNING id::text', v_p2),
                           '^42501 ');
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M3 · C4 ' || v_txt); END IF;

  -- ------------------------------------------------------------------- C5 ---
  v_txt := pg_temp.r(v_e, format('UPDATE pedidos SET fecha_entrega = fecha_entrega - interval ''1 day'' WHERE id = %s RETURNING id::text', v_p1));
  IF v_txt !~ '^42501 ' OR pg_temp.estado(v_a) IS DISTINCT FROM 'confirmada/10000.00' THEN
    v_fallas := v_fallas || format('C5 · por REST se movió la entrega de un día cerrado (%s; %s)', v_txt, pg_temp.estado(v_a));
  END IF;

  -- ------------------------------------------------------------------- C9 ---
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_r, 'disconformidad', 900));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('C9 · la de R no quedó en disconformidad: ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, format('SELECT public.resolver_rendicion(public._tablero_hoy(), %L::uuid, ''Resuelta CF'', %L::jsonb)::text',
                                  v_r, jsonb_build_object('lineas', jsonb_build_array(
                                         jsonb_build_object('causal', 'robo_perdida', 'monto', 100, 'observacion', 'no apareció')),
                                       'vistos', '[]'::jsonb, 'pagos_personal_visto', 0)));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_r) IS DISTINCT FROM 'resuelta/900.00' THEN
    v_fallas := v_fallas || format('C9 · la de R no quedó resuelta (%s; %s)', v_txt, pg_temp.estado(v_r));
  ELSE
    v_txt := pg_temp.r(NULL, pg_temp.a_ayer(v_p5));
    IF v_txt !~ v_rx_res OR pg_temp.estado(v_r) IS DISTINCT FROM 'resuelta/900.00' THEN
      v_fallas := v_fallas || format('C9 · la resuelta: %s; %s', v_txt, pg_temp.estado(v_r));
    END IF;
    v_txt := pg_temp.mutante('public._rendicion_frenar_cambio_entrega(uuid,bigint,date)',
                             '  ELSIF r.estado = ''resuelta'' THEN', '  ELSIF false THEN', 1, NULL, pg_temp.a_ayer(v_p5), '^42501 ');
    IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M2 · C9 ' || v_txt); END IF;

    -- ----------------------------------------------------------------- DR ---
    v_sql := format('SELECT public.desmarcar_rendicion_controlada(public._tablero_hoy(), %L::uuid, ''corregir una entrega'')::text', v_r);
    v_txt := pg_temp.r(v_ad, v_sql);
    IF v_txt !~ '^P0001 Esta rendición tiene una diferencia resuelta' OR pg_temp.estado(v_r) IS DISTINCT FROM 'resuelta/900.00' THEN
      v_fallas := v_fallas || format('DR · AD reabrió una resuelta sin deshacerla (%s; %s)', v_txt, pg_temp.estado(v_r));
    END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.deshacer_resolucion_rendicion(public._tablero_hoy(), %L::uuid, ''corregir una entrega'')::text', v_r));
    IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_r) IS DISTINCT FROM 'disconformidad/900.00'
       OR EXISTS (SELECT 1 FROM rendicion_faltantes WHERE rendicion_transportista_id = v_r AND anulada_at IS NULL) THEN
      v_fallas := v_fallas || format('DR · deshacer la resolución de R (%s; %s)', v_txt, pg_temp.estado(v_r));
    END IF;
    v_txt := pg_temp.r(v_e, v_sql);
    IF v_txt !~ '^42501 Una rendición en disconformidad la reabre sólo un admin' OR pg_temp.estado(v_r) IS NULL THEN
      v_fallas := v_fallas || format('DR · E reabrió la disconformidad (%s; %s)', v_txt, pg_temp.estado(v_r));
    END IF;
    -- M10 · con la excepción para todos, E la reabre.
    v_txt := pg_temp.mutante('public.desmarcar_rendicion_controlada(date,uuid,text)',
                             'rc.estado = ''disconformidad'') AND NOT es_admin() THEN', 'rc.estado = ''disconformidad'') AND false THEN', 1,
                             v_e, v_sql, '^42501 Una rendición en disconformidad');
    IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M10 · DR ' || v_txt); END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT public.desmarcar_rendicion_controlada(public._tablero_hoy(), %L::uuid, ''  '')::text', v_r));
    IF v_txt !~ '^22023 Escribí por qué se reabre' THEN
      v_fallas := v_fallas || ('DR · AD reabrió la disconformidad sin motivo: ' || v_txt);
    END IF;
    -- La nota del desacuerdo y su momento, para comparar con lo que queda en la reapertura.
    SELECT observaciones, disconformidad_at INTO v_obs, v_disc_at
      FROM rendiciones_control WHERE transportista_id = v_r AND fecha = v_hoy AND sucursal_id = 1;
    -- M11 · sin guardar la nota, la reapertura no la tiene.
    BEGIN
      PERFORM pg_temp.mutar('public.desmarcar_rendicion_controlada(date,uuid,text)',
                            'CASE WHEN rc.estado = ''disconformidad'' THEN rc.observaciones END', 'NULL', 1);
      v_txt := pg_temp.r(v_ad, v_sql);
      RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = CASE
        WHEN v_txt LIKE 'PASA%' AND (SELECT disconformidad_observaciones FROM rendicion_reaperturas WHERE transportista_id = v_r) IS NULL
        THEN 'muerde' ELSE 'no muerde: ' || v_txt END;
    EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
              WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
    END;
    IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M11 · DR ' || v_txt); END IF;
    -- M9 · sin la excepción del admin, AD no la reabre.
    v_txt := pg_temp.mutante('public.desmarcar_rendicion_controlada(date,uuid,text)',
                             'rc.estado = ''disconformidad'') AND NOT es_admin() THEN', 'rc.estado = ''disconformidad'') THEN', 1,
                             v_ad, v_sql, '^PASA');
    IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M9 · DR ' || v_txt); END IF;
    v_txt := pg_temp.r(v_ad, v_sql);
    IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_r) IS NOT NULL
       OR (SELECT estado_anterior || '/' || efectivo_contado FROM rendicion_reaperturas WHERE transportista_id = v_r)
          IS DISTINCT FROM 'disconformidad/900.00'
       OR EXISTS (SELECT 1 FROM rendicion_faltantes WHERE rendicion_transportista_id = v_r AND anulada_at IS NULL) THEN
      v_fallas := v_fallas || format('DR · AD no reabrió la disconformidad como se esperaba (%s; %s; %s)', v_txt, pg_temp.estado(v_r),
                                     (SELECT string_agg(estado_anterior || '/' || efectivo_contado, ',') FROM rendicion_reaperturas WHERE transportista_id = v_r));
    END IF;
    -- Decisión del dueño (02/12): la nota del desacuerdo y su momento quedan con la reapertura, y el
    -- resumen de la rendición la muestra.
    IF v_obs IS NULL OR v_disc_at IS NULL
       OR (SELECT disconformidad_observaciones IS DISTINCT FROM v_obs OR disconformidad_at IS DISTINCT FROM v_disc_at
             FROM rendicion_reaperturas WHERE transportista_id = v_r) THEN
      v_fallas := v_fallas || format('DR · la reapertura no guardó la nota del desacuerdo (%s / %s; esperado %s / %s)',
                                     (SELECT disconformidad_observaciones FROM rendicion_reaperturas WHERE transportista_id = v_r),
                                     (SELECT disconformidad_at FROM rendicion_reaperturas WHERE transportista_id = v_r), v_obs, v_disc_at);
    END IF;
    v_txt := pg_temp.r(v_ad, format('SELECT (reaperturas->0->>''disconformidad_observaciones'') || ''|'' || (reaperturas->0->>''motivo'') '
                                    || 'FROM public.obtener_resumen_rendiciones(public._tablero_hoy(), public._tablero_hoy(), %L::uuid)', v_r));
    IF v_txt IS DISTINCT FROM 'PASA ' || v_obs || '|corregir una entrega' THEN
      v_fallas := v_fallas || ('DR · el resumen no trae la reapertura con la nota: ' || v_txt);
    END IF;
    v_txt := pg_temp.r(NULL, pg_temp.a_ayer(v_p5));
    IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('DR · reabierta, el server no movió la entrega: ' || v_txt); END IF;
    v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_r, 'disconformidad', 900));
    IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_r) IS DISTINCT FROM 'disconformidad/900.00' THEN
      v_fallas := v_fallas || format('DR · no se volvió a cerrar (%s; %s)', v_txt, pg_temp.estado(v_r));
    END IF;
  END IF;

  -- ------------------------------------------------------------------- CD ---
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_d, 'disconformidad', 900));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_d) IS DISTINCT FROM 'disconformidad/900.00' THEN
    v_fallas := v_fallas || format('CD · la de D no quedó en disconformidad (%s; %s)', v_txt, pg_temp.estado(v_d));
  ELSE
    v_txt := pg_temp.r(NULL, pg_temp.a_ayer(v_p7));
    IF v_txt !~ v_rx_dis OR pg_temp.estado(v_d) IS DISTINCT FROM 'disconformidad/900.00' THEN
      v_fallas := v_fallas || format('CD · la disconformidad: %s; %s', v_txt, pg_temp.estado(v_d));
    END IF;
    v_txt := pg_temp.mutante('public._rendicion_frenar_cambio_entrega(uuid,bigint,date)',
                             '  IF r.estado = ''disconformidad'' THEN', '  IF false THEN', 1, NULL, pg_temp.a_ayer(v_p7), '^42501 ');
    IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M8 · CD ' || v_txt); END IF;
  END IF;

  -- ------------------------------------------------------------------ C10 ---
  -- C10c · por REST, E le pasa la entrega del vale a ayer (con el mutante antes: el caso cambia el estado).
  v_sql := format('UPDATE pedidos SET fecha_entrega = fecha_entrega - interval ''1 day'' WHERE id = %s RETURNING id::text', v_vb);
  v_txt := pg_temp.mutante('public.pedidos_proteger_columnas()',
                           E'       AND OLD.estado = ''entregado'' AND COALESCE(OLD.tipo_factura, ''ZZ'') <> ''VB''\n', '', 1,
                           v_e, v_sql, '^PASA');
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M7 · C10c ' || v_txt); END IF;
  v_txt := pg_temp.r(v_e, v_sql);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_v) IS DISTINCT FROM 'confirmada/1000.00' THEN
    v_fallas := v_fallas || format('C10c · E no pudo mover por REST el vale blanco de una rendición cerrada (%s; %s)', v_txt, pg_temp.estado(v_v));
  END IF;
  -- C10b · el server se lo pasa a A, entregado hoy (A cerrada).
  v_sql := format('UPDATE pedidos SET transportista_id = %L, fecha_entrega = now() WHERE id = %s RETURNING id::text', v_a, v_vb);
  v_txt := pg_temp.mutante('public.anular_control_por_cambio_fecha_entrega()',
                           E'     AND NEW.estado = ''entregado'' AND COALESCE(NEW.tipo_factura, ''ZZ'') <> ''VB''\n',
                           E'     AND NEW.estado = ''entregado''\n', 1, NULL, v_sql, '^PASA');
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M5 · C10b ' || v_txt); END IF;
  v_txt := pg_temp.r(NULL, v_sql);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_a) IS DISTINCT FROM 'confirmada/10000.00' THEN
    v_fallas := v_fallas || format('C10b · el server no pudo pasarle el vale blanco a A (%s; %s)', v_txt, pg_temp.estado(v_a));
  END IF;
  -- C10 · el server cancela el vale.
  v_sql := format('UPDATE pedidos SET estado = ''cancelado'', motivo_cancelacion = ''ensayo CF'', motivo_cancelacion_tipo = ''otro'' WHERE id = %s RETURNING id::text', v_vb);
  v_txt := pg_temp.mutante('public.anular_control_por_cambio_fecha_entrega()',
                           E'     AND OLD.estado = ''entregado'' AND COALESCE(OLD.tipo_factura, ''ZZ'') <> ''VB''\n', '', 1,
                           NULL, v_sql, '^PASA');
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M4 · C10 ' || v_txt); END IF;
  v_txt := pg_temp.r(NULL, v_sql);
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_a) IS DISTINCT FROM 'confirmada/10000.00'
     OR pg_temp.estado(v_v) IS DISTINCT FROM 'confirmada/1000.00' THEN
    v_fallas := v_fallas || format('C10 · cancelar el vale blanco tocó una rendición (%s; A %s; V %s)', v_txt,
                                   pg_temp.estado(v_a), pg_temp.estado(v_v));
  END IF;

  -- ------------------------------------------------------------------- CL ---
  v_sql := format('UPDATE pedidos SET estado = ''entregado'', fecha_entrega = now() WHERE id = %s RETURNING id::text', v_p8);
  BEGIN
    PERFORM pg_temp.mutar('public._rendicion_frenar_cambio_entrega(uuid,bigint,date)',
                          '  IF NOT pg_try_advisory_xact_lock_shared(', '  IF false AND NOT pg_try_advisory_xact_lock_shared(', 1);
    v_txt := pg_temp.r(NULL, v_sql);
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = CASE WHEN v_txt LIKE 'PASA%' AND NOT pg_temp.tomada(v_b)
                                                            THEN 'muerde' ELSE 'no muerde: ' || v_txt END;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M6 · CL ' || v_txt); END IF;
  v_txt := pg_temp.r(NULL, v_sql);
  IF v_txt NOT LIKE 'PASA%' OR NOT pg_temp.tomada(v_b) THEN
    v_fallas := v_fallas || format('CL · el server entregó sin tomar la rendición de B (%s)', v_txt);
  END IF;

  -- ------------------------------------------------------------------- C7 ---
  v_txt := pg_temp.r(v_e, format('SELECT public.desmarcar_rendicion_controlada(public._tablero_hoy(), %L::uuid, ''mover la entrega a ayer'')::text', v_a));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_a) IS NOT NULL OR pg_temp.reaperturas(v_a) <> 1
     OR (SELECT efectivo_contado FROM rendicion_reaperturas WHERE transportista_id = v_a) IS DISTINCT FROM 10000.00 THEN
    v_fallas := v_fallas || format('C7 · E no reabrió la de A con lo contado anotado (%s; %s; %s reaperturas)',
                                   v_txt, pg_temp.estado(v_a), pg_temp.reaperturas(v_a));
  END IF;
  v_txt := pg_temp.r(NULL, pg_temp.a_ayer(v_p1));
  IF v_txt NOT LIKE 'PASA%' THEN
    v_fallas := v_fallas || ('C7 · con la rendición reabierta el server no movió la entrega: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_a, 'disconformidad', 9000));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_a) IS DISTINCT FROM 'disconformidad/9000.00'
     OR (SELECT efectivo_contado_original IS DISTINCT FROM 10000.00
                OR contado_corregido_motivo IS DISTINCT FROM 'Reabierta: mover la entrega a ayer'
                OR contado_corregido_por IS DISTINCT FROM v_e
           FROM rendiciones_control WHERE transportista_id = v_a AND fecha = v_hoy AND sucursal_id = 1) THEN
    v_fallas := v_fallas || format('C7 · al volver a cerrar, lo contado original no es el de la reapertura (%s; %s; %s)', v_txt,
                                   pg_temp.estado(v_a),
                                   (SELECT efectivo_contado_original || ' / ' || contado_corregido_motivo FROM rendiciones_control
                                     WHERE transportista_id = v_a AND fecha = v_hoy AND sucursal_id = 1));
  END IF;

  v_txt := pg_temp.aud();
  IF v_txt IS DISTINCT FROM v_aud0 THEN
    v_fallas := v_fallas || format('AUD · al final: %s (antes %s)', v_txt, v_aud0);
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · C0 C1 C1b C2 C3 C4 C5 C9 DR CD C10c C10b C10 CL C7 AUD M1 M2 M3 M4 M5 M6 M7 M8 M9 M10 M11 (hoy %s)', v_hoy);
 EXCEPTION
   WHEN SQLSTATE 'ZZ0OK' OR SQLSTATE 'ZZ0FA' THEN RAISE;
   WHEN OTHERS THEN
     RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ (error inesperado): ' || SQLERRM;
 END;
END
$ensayo$;
