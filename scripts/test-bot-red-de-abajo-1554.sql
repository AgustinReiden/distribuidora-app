-- Ensayo de Bot-B8 (#1554, tarjeta T12 de #1690): crear_pedido_completo_bot con su red de abajo.
-- Migración: migrations/NNN_ola3_bot_red_de_abajo.sql.
--
-- Un único DO con datos propios en la sucursal 1 (y la 2 para lo ajeno) que termina SIEMPRE
-- en una excepción: no deja rastro (salvo valores de secuencia). Veredicto: 'ENSAYO OK' o
-- 'ENSAYO FALLÓ' con la lista. Cada caso va en su bloque.
--
--   A1 · un preventista dado de baja con la confirmación ya armada no crea el pedido, y la
--        confirmación no se consume.
--   S1 · un preventista de la sucursal 2 con un pendiente de la sucursal 1 no crea el pedido.
--   P1 · un preventista con un precio por debajo de la lista ($ 50 contra $ 100) no crea el
--        pedido, con el motivo de precio_fuera_de_politica; por encima ($ 150), tampoco.
--   P2 · (regresión) el mismo pedido a precio de lista entra; el admin a $ 50 entra.
--   G1 · PRECIO-A ya no exime al bot.
--
-- Sin la migración fallan A1, S1, P1 y G1; P2 pasa igual.
--
--   tr -d '\r' < scripts/test-bot-red-de-abajo-1554.sql | docker exec -i <contenedor> psql -U postgres -h localhost -d postgres -q

SET client_min_messages = warning;

DO $ensayo$
DECLARE
  v_adm    uuid;
  v_pre    uuid;
  v_pre2   uuid;
  v_cli    bigint;
  v_a      bigint;
  v_j      jsonb;
  v_conf   uuid;
  v_fallas text[] := '{}';
  v_notas  text[] := '{}';
BEGIN
 BEGIN
  SET LOCAL lock_timeout = '5s';

  -- ---------------------------------------------------------------- helpers -
  CREATE FUNCTION pg_temp.u(p_rol text, p_suc bigint) RETURNS uuid LANGUAGE plpgsql AS $f$
  DECLARE v uuid := gen_random_uuid();
  BEGIN
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'b8-' || v || '@ensayo.invalid',
            jsonb_build_object('rol', p_rol, 'sucursal_id', p_suc), jsonb_build_object('nombre', 'B8 ' || p_rol), now(), now());
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.venta(p_prod bigint, p_cant int, p_precio numeric) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_object('producto_id', p_prod, 'cantidad', p_cant, 'precio_unitario', p_precio);
  $f$;
  -- Arma la confirmación del bot (como la edge function) y la confirma como p_uid.
  CREATE FUNCTION pg_temp.bot(p_uid uuid, p_suc bigint, p_cli bigint, p_items jsonb, p_conf uuid)
  RETURNS jsonb LANGUAGE plpgsql AS $f$
  BEGIN
    INSERT INTO bot_pedidos_pendientes (id, perfil_id, sucursal_id, cliente_id, items, total)
    VALUES (p_conf, p_uid, p_suc, p_cli, p_items,
            (SELECT sum((e->>'cantidad')::numeric * (e->>'precio_unitario')::numeric) FROM jsonb_array_elements(p_items) e));
    RETURN public.crear_pedido_completo_bot(p_uid, p_conf);
  END $f$;
  CREATE FUNCTION pg_temp.ok(p jsonb) RETURNS boolean LANGUAGE sql AS $f$
    SELECT COALESCE((p->>'success')::boolean, false);
  $f$;
  CREATE FUNCTION pg_temp.consumido(p_conf uuid) RETURNS boolean LANGUAGE sql AS $f$
    SELECT consumido FROM bot_pedidos_pendientes WHERE id = p_conf;
  $f$;

  -- ---------------------------------------------------------------- datos ---
  v_adm  := pg_temp.u('admin', 1);
  v_pre  := pg_temp.u('preventista', 1);
  v_pre2 := pg_temp.u('preventista', 2);
  -- Sin compra mínima ni cargo de envío: este ensayo mira otra cosa.
  INSERT INTO politicas_comerciales (sucursal_id, monto_minimo_pedido, cargo_envio_pedido)
  VALUES (1, 0, 0)
  ON CONFLICT (sucursal_id) DO UPDATE SET monto_minimo_pedido = 0, cargo_envio_pedido = 0;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES ('B8 cliente', 'B8 cliente', 'calle b8', 1) RETURNING id INTO v_cli;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, costo_real, costo_sin_iva, sucursal_id, categoria)
  VALUES ('B8 A ' || gen_random_uuid(), 100, 500, 10, 10, 10, 1, 'B8 ensayo') RETURNING id INTO v_a;

  -- =======================================================================
  -- A1 · el perfil dado de baja
  -- =======================================================================
  BEGIN
    -- La base de CI no tiene auth.users.banned_until, que escribe el trigger del ban al
    -- desactivar: ahí se apaga para este UPDATE (el ban de Auth no es lo que se prueba).
    -- Se deshace con el resto del ensayo.
    IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'auth.users'::regclass AND attname = 'banned_until') THEN
      ALTER TABLE public.perfiles DISABLE TRIGGER trg_perfiles_sync_acceso_auth;
      UPDATE perfiles SET activo = false WHERE id = v_pre;
      ALTER TABLE public.perfiles ENABLE TRIGGER trg_perfiles_sync_acceso_auth;
    ELSE
      UPDATE perfiles SET activo = false WHERE id = v_pre;
    END IF;
    v_conf := gen_random_uuid();
    v_j := pg_temp.bot(v_pre, 1, v_cli, jsonb_build_array(pg_temp.venta(v_a, 2, 100)), v_conf);
    ALTER TABLE public.perfiles DISABLE TRIGGER trg_perfiles_sync_acceso_auth;
    UPDATE perfiles SET activo = true WHERE id = v_pre;
    ALTER TABLE public.perfiles ENABLE TRIGGER trg_perfiles_sync_acceso_auth;
    IF pg_temp.ok(v_j) OR v_j->>'error' IS DISTINCT FROM 'No tiene permisos para crear pedidos' THEN
      v_fallas := v_fallas || format('A1 · un preventista dado de baja: %s', v_j);
    END IF;
    IF pg_temp.consumido(v_conf) THEN
      v_fallas := v_fallas || 'A1 · el rechazo consumió la confirmación'::text;
    END IF;
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('A1 · error: %s', SQLERRM);
  END;

  -- =======================================================================
  -- S1 · el perfil de otra sucursal
  -- =======================================================================
  BEGIN
    IF EXISTS (SELECT 1 FROM usuario_sucursales WHERE usuario_id = v_pre2 AND sucursal_id = 1) THEN
      RAISE EXCEPTION 'el preventista de la sucursal 2 también es de la 1';
    END IF;
    v_conf := gen_random_uuid();
    v_j := pg_temp.bot(v_pre2, 1, v_cli, jsonb_build_array(pg_temp.venta(v_a, 2, 100)), v_conf);
    IF pg_temp.ok(v_j) OR v_j->>'error' NOT LIKE 'Tu usuario no es de la sucursal de este pedido%' THEN
      v_fallas := v_fallas || format('S1 · un preventista de la sucursal 2 en la 1: %s', v_j);
    END IF;
    IF pg_temp.consumido(v_conf) THEN
      v_fallas := v_fallas || 'S1 · el rechazo consumió la confirmación'::text;
    END IF;
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('S1 · error: %s', SQLERRM);
  END;

  -- =======================================================================
  -- P1 · el piso y el techo del precio
  -- =======================================================================
  BEGIN
    v_conf := gen_random_uuid();
    v_j := pg_temp.bot(v_pre, 1, v_cli, jsonb_build_array(pg_temp.venta(v_a, 2, 50)), v_conf);
    IF pg_temp.ok(v_j) OR v_j->>'error' NOT LIKE 'El precio de % está por debajo del que permite la lista%El pedido no se creó.' THEN
      v_fallas := v_fallas || format('P1 · el preventista a $ 50 contra una lista de $ 100: %s', v_j);
    END IF;
    IF pg_temp.consumido(v_conf) THEN
      v_fallas := v_fallas || 'P1 · el rechazo por precio consumió la confirmación'::text;
    END IF;
    v_conf := gen_random_uuid();
    v_j := pg_temp.bot(v_pre, 1, v_cli, jsonb_build_array(pg_temp.venta(v_a, 2, 150)), v_conf);
    IF pg_temp.ok(v_j) OR v_j->>'error' NOT LIKE 'El precio de % está por encima del que permite la lista%' THEN
      v_fallas := v_fallas || format('P1 · el preventista a $ 150 contra una lista de $ 100: %s', v_j);
    END IF;
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('P1 · error: %s', SQLERRM);
  END;

  -- =======================================================================
  -- P2 · regresión: a precio de lista entra, y el admin decide el precio
  -- =======================================================================
  BEGIN
    v_conf := gen_random_uuid();
    v_j := pg_temp.bot(v_pre, 1, v_cli, jsonb_build_array(pg_temp.venta(v_a, 2, 100)), v_conf);
    IF NOT pg_temp.ok(v_j) OR NOT pg_temp.consumido(v_conf) THEN
      v_fallas := v_fallas || format('P2 · el preventista a precio de lista: %s', v_j);
    END IF;
    v_conf := gen_random_uuid();
    v_j := pg_temp.bot(v_adm, 1, v_cli, jsonb_build_array(pg_temp.venta(v_a, 2, 50)), v_conf);
    IF NOT pg_temp.ok(v_j) THEN
      v_fallas := v_fallas || format('P2 · el admin a $ 50: %s', v_j);
    ELSIF (SELECT total FROM pedidos WHERE id = (v_j->>'pedido_id')::bigint) <> 100 THEN
      v_fallas := v_fallas || 'P2 · el pedido del admin no quedó en $ 100'::text;
    END IF;
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('P2 · error: %s', SQLERRM);
  END;

  -- =======================================================================
  -- G1 · PRECIO-A ya no exime al bot
  -- =======================================================================
  IF pg_get_functiondef('public.auditoria_funciones_pedido_items_sin_piso()'::regprocedure)
       ~ 'NOT IN \([^)]*crear_pedido_completo_bot' THEN
    v_fallas := v_fallas || 'G1 · PRECIO-A sigue eximiendo a crear_pedido_completo_bot'::text;
  END IF;
  IF public.auditoria_funciones_pedido_items_sin_piso() <> 0 THEN
    v_fallas := v_fallas || format('G1 · PRECIO-A ve %s función(es) sin piso',
                                   public.auditoria_funciones_pedido_items_sin_piso());
  END IF;

  RAISE EXCEPTION USING ERRCODE = 'ZZ001';
 EXCEPTION WHEN SQLSTATE 'ZZ001' THEN NULL;
 END;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = format(E'ENSAYO FALLÓ (%s fallas, todo revertido):\n- %s\nnotas:\n  %s',
      cardinality(v_fallas), array_to_string(v_fallas, E'\n- '), array_to_string(v_notas, E'\n  '));
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK', MESSAGE = format(E'ENSAYO OK (todo revertido)\nnotas:\n  %s',
    array_to_string(v_notas, E'\n  '));
END
$ensayo$;
