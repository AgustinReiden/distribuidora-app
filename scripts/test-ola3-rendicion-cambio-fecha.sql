-- Ensayo de la migración NNN_ola3_rendicion_cambio_fecha (#1736, ola 3 de #1690): un cambio de la
-- entrega que tocaría una rendición cerrada se rechaza también por el camino del server, en vez de
-- borrar el control sin motivo y sin dejar la reapertura.
--
-- Un único DO que arma sus propios datos (gente y boletas nuevas en la sucursal 1) y termina SIEMPRE
-- en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre la base de CI sin datos.
-- Sin la migración falla (C1: el cambio del server entra y borra la rendición); con ella, ENSAYO OK.
-- Usa el día argentino (`_tablero_hoy()`), nunca CURRENT_DATE.
--
-- Gente: A, B, R choferes de la 1; E encargado; AD admin. «Server» es una consulta como postgres, sin
-- sesión: lo mismo que ve el trigger cuando el cambio lo hace una RPC DEFINER.
--
--   C0 · A entregó la boleta p1 ($ 10.000) hoy y la cobró en efectivo; E cierra con $ 10.000 contados:
--        confirmada.
--   C1 · El server le pasa la entrega de p1 a ayer: se rechaza («ya fue controlada … reabrirla primero»)
--        y la rendición de A sigue confirmada con $ 10.000 contados, sin reapertura anotada. Antes se
--        borraba (#1736).
--   C2 · El server cancela p1 (entregado → cancelado): se rechaza igual.
--   C3 · El server le pasa p1 a B: se rechaza igual.
--   C4 · El server entrega hoy la boleta p2 de A (una entrega nueva en un día cerrado): se rechaza.
--   C5 · Por REST (E edita la fecha de entrega de p1) se rechazaba y se sigue rechazando.
--   C9 · Resuelta: R cobró $ 1.000 y se contaron $ 900; AD imputa los $ 100 y queda resuelta. El server
--        le pasa la entrega a ayer: se rechaza.
--   C7 · Reabrir y mover (el camino bueno): E reabre la de A con motivo (queda en rendicion_reaperturas
--        con los $ 10.000); el server pasa la entrega a ayer y entra. E la vuelve a cerrar con $ 9.000:
--        queda en disconformidad y lo contado original son los $ 10.000, con el motivo de ESA reapertura.
--   AUD· REND-*, FALT-* y PAGO-* de auditoria_integridad() como estaban antes del ensayo.
--
-- Mutantes (cada freno muerde): cada uno cambia el trigger dentro de un bloque que se deshace.
--   M1 · sin el freno nuevo, el server pasa la entrega de p1 a ayer y la rendición de A se borra (C1).
--   M2 · con el freno sólo para la confirmada, la resuelta de R se borra (C9).
--   M3 · con el freno sólo en la rama del día de antes, la entrega nueva de p2 borra la de A (C4).

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'CF ' || left(gen_random_uuid()::text, 8);
  v_a      uuid := gen_random_uuid();
  v_b      uuid := gen_random_uuid();
  v_r      uuid := gen_random_uuid();
  v_e      uuid := gen_random_uuid();
  v_ad     uuid := gen_random_uuid();
  v_cli    bigint;
  v_p1     bigint;
  v_p2     bigint;
  v_p5     bigint;
  v_txt    text;
  v_aud0   text;
  v_rx     text := '^42501 La rendición del ' || to_char(public._tablero_hoy(), 'DD/MM/YYYY')
                   || ' de ese transportista ya fue controlada: este cambio la reabriría';
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'cf-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_a, 'transportista', 'A'), (v_b, 'transportista', 'B'), (v_r, 'transportista', 'R'),
                 (v_e, 'encargado', 'E'), (v_ad, 'admin', 'AD')) AS u(id, rol, que);

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag, v_tag, 'Calle CF 1', 1) RETURNING id INTO v_cli;

  -- p1 ($ 10.000) y p2 ($ 5.000) de A; p5 ($ 1.000) de R. Asignadas, de hoy.
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 10000, 0, 'pendiente', 'app', v_e, v_e, 1, v_a) RETURNING id INTO v_p1;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 5000, 0, 'pendiente', 'app', v_e, v_e, 1, v_a) RETURNING id INTO v_p2;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                       sucursal_id, transportista_id)
  VALUES (v_cli, v_hoy, 'asignado', 1000, 0, 'pendiente', 'app', v_e, v_e, 1, v_r) RETURNING id INTO v_p5;
  -- Entregadas hoy p1 (A) y p5 (R), por el server (todavía no hay rendición cerrada).
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id IN (v_p1, v_p5);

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

  -- ------------------------------------------------------------------- C0 ---
  v_txt := pg_temp.r(v_a, pg_temp.cobro(v_p1, 10000));
  IF v_txt NOT LIKE 'PASA%' THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · C0 · el cobro de p1 no entró: ' || v_txt;
  END IF;
  v_txt := pg_temp.r(v_e, pg_temp.cerrar(v_a, 'confirmada', 10000));
  IF v_txt NOT LIKE 'PASA%' OR pg_temp.estado(v_a) IS DISTINCT FROM 'confirmada/10000.00' THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA',
      MESSAGE = format('ENSAYO FALLÓ · C0 · la de A no quedó confirmada (%s; %s)', v_txt, pg_temp.estado(v_a));
  END IF;

  -- ------------------------------------------------------------------- C1 ---
  v_txt := pg_temp.r(NULL, pg_temp.a_ayer(v_p1));
  IF v_txt !~ v_rx THEN
    v_fallas := v_fallas || ('C1 · el server movió la entrega de un día cerrado: ' || v_txt);
  END IF;
  IF pg_temp.estado(v_a) IS DISTINCT FROM 'confirmada/10000.00' OR pg_temp.reaperturas(v_a) <> 0 THEN
    v_fallas := v_fallas || format('C1 · la rendición de A cambió (%s; %s reaperturas)',
                                   COALESCE(pg_temp.estado(v_a), 'borrada'), pg_temp.reaperturas(v_a));
  END IF;
  -- M1 · sin el freno nuevo, entra y la rendición se borra.
  BEGIN
    PERFORM pg_temp.mutar('public.anular_control_por_cambio_fecha_entrega()',
                          'AND fecha = v_dia AND estado IN (''confirmada'', ''resuelta'')) THEN',
                          'AND fecha = v_dia AND estado IN (''ninguno'')) THEN', 2);
    v_txt := pg_temp.r(NULL, pg_temp.a_ayer(v_p1));
    IF v_txt !~ '^PASA' OR pg_temp.estado(v_a) IS NOT NULL THEN
      v_txt := format('no muerde (%s; %s)', v_txt, pg_temp.estado(v_a));
    ELSE
      v_txt := 'muerde';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M1 · C1 ' || v_txt); END IF;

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
  -- M3 · con el freno sólo en la rama del día de antes, la entrega nueva borra la rendición.
  BEGIN
    PERFORM pg_temp.mutar('public.anular_control_por_cambio_fecha_entrega()',
                          E'WHERE transportista_id = NEW.transportista_id AND sucursal_id = NEW.sucursal_id\n                  AND fecha = v_dia AND estado IN (''confirmada'', ''resuelta'')) THEN',
                          E'WHERE transportista_id = NEW.transportista_id AND sucursal_id = NEW.sucursal_id\n                  AND fecha = v_dia AND estado IN (''ninguno'')) THEN', 1);
    v_txt := pg_temp.r(NULL, format('UPDATE pedidos SET estado = ''entregado'', fecha_entrega = now() WHERE id = %s RETURNING id::text', v_p2));
    IF v_txt !~ '^PASA' OR pg_temp.estado(v_a) IS NOT NULL THEN
      v_txt := format('no muerde (%s; %s)', v_txt, pg_temp.estado(v_a));
    ELSE
      v_txt := 'muerde';
    END IF;
    RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
  EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
            WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
  END;
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M3 · C4 ' || v_txt); END IF;

  -- ------------------------------------------------------------------- C5 ---
  v_txt := pg_temp.r(v_e, format('UPDATE pedidos SET fecha_entrega = fecha_entrega - interval ''1 day'' WHERE id = %s RETURNING id::text', v_p1));
  IF v_txt !~ '^42501 ' OR pg_temp.estado(v_a) IS DISTINCT FROM 'confirmada/10000.00' THEN
    v_fallas := v_fallas || format('C5 · por REST se movió la entrega de un día cerrado (%s; %s)', v_txt, pg_temp.estado(v_a));
  END IF;

  -- ------------------------------------------------------------------- C9 ---
  v_txt := pg_temp.r(v_r, pg_temp.cobro(v_p5, 1000));
  IF v_txt NOT LIKE 'PASA%' THEN v_fallas := v_fallas || ('C9 · el cobro de p5 no entró: ' || v_txt); END IF;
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
    IF v_txt !~ v_rx OR pg_temp.estado(v_r) IS DISTINCT FROM 'resuelta/900.00' THEN
      v_fallas := v_fallas || format('C9 · el server movió la entrega de una resuelta (%s; %s)', v_txt, pg_temp.estado(v_r));
    END IF;
    -- M2 · con el freno sólo para la confirmada, la resuelta se borra.
    BEGIN
      PERFORM pg_temp.mutar('public.anular_control_por_cambio_fecha_entrega()',
                            'AND fecha = v_dia AND estado IN (''confirmada'', ''resuelta'')) THEN',
                            'AND fecha = v_dia AND estado IN (''confirmada'')) THEN', 2);
      v_txt := pg_temp.r(NULL, pg_temp.a_ayer(v_p5));
      IF v_txt !~ '^PASA' OR pg_temp.estado(v_r) IS NOT NULL THEN
        v_txt := format('no muerde (%s; %s)', v_txt, pg_temp.estado(v_r));
      ELSE
        v_txt := 'muerde';
      END IF;
      RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v_txt;
    EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v_txt := SQLERRM;
              WHEN OTHERS THEN v_txt := 'el mutante no se armó: ' || SQLERRM;
    END;
    IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M2 · C9 ' || v_txt); END IF;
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
    MESSAGE = format('ENSAYO OK · C0 C1 C2 C3 C4 C5 C9 C7 AUD M1 M2 M3 (hoy %s)', v_hoy);
 EXCEPTION
   WHEN SQLSTATE 'ZZ0OK' OR SQLSTATE 'ZZ0FA' THEN RAISE;
   WHEN OTHERS THEN
     RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ (error inesperado): ' || SQLERRM;
 END;
END
$ensayo$;
