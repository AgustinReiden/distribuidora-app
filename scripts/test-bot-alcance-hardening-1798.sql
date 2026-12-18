-- Ensayo de la migración 595_hardening_bot_alcance (#1798): el bot ve los clientes que ve la app, y
-- el depósito no ve precios en el bot.
--
--   V1 · Paridad: para cada usuario y cada cliente del ensayo, el bot (`_cliente_visible_bot`, con el
--        perfil y la sucursal) ve exactamente lo que la app le muestra (SELECT de clientes como ese
--        usuario, por RLS: `mt_clientes_select` → `_cliente_visible`). Usuarios: admin, encargado, dos
--        preventistas, un chofer, un depósito, un depósito con el extra de chofer, un chofer dado de
--        baja y un preventista de la otra sucursal. Clientes: libre, de un preventista, de otro al que
--        el primero le vendió, reservado, reservado al que le vendió, de un pedido que reparte el chofer,
--        de un vale blanco que reparte, de un pedido que reparte el depósito con el extra, y uno de la
--        otra sucursal. Si alguien cambia una regla y no la otra, V1 se pone rojo.
--   V2 · El chofer no ve el cliente libre ni el de otro preventista; sí el de su reparto (F1/F7).
--   R1 · obtener_resumen_cuenta_cliente_bot rechaza (42501, «Cliente no encontrado o sin permiso») lo
--        que el perfil no ve, y contesta lo que ve. Un cliente que no existe da el mismo error.
--   B1 · bot_buscar_cliente devuelve, de los clientes del ensayo, exactamente los que ve (con el p_rol
--        que le pasa la tool: el depósito con el extra corre como 'transportista'; el depósito, nada).
--   P1 · bot_ficha_producto y bot_stock_y_ventas: el depósito (también con el extra de chofer, que
--        corre como transportista) recibe precio y precio_sin_iva en NULL; el chofer y el admin, no.
--   G  · Las cinco funciones son sólo de server: sin EXECUTE para authenticated ni anon.
--
-- Un único DO con datos propios que termina SIEMPRE en una excepción: no deja rastro (salvo valores de
-- secuencia). Veredicto: 'ENSAYO OK' o 'ENSAYO FALLÓ' con la lista. Sin la migración falla (no existe
-- _cliente_visible_bot ni las firmas nuevas). Datos inventados.
--
--   docker exec -i <contenedor> psql -U postgres -h localhost -d postgres -f - < scripts/test-bot-alcance-hardening-1798.sql

DO $ensayo$
DECLARE
  v_adm     uuid;
  v_enc     uuid;
  v_prea    uuid;
  v_preb    uuid;
  v_tra     uuid;
  v_dep     uuid;
  v_depch   uuid;
  v_traoff  uuid;
  v_pre2    uuid;
  c_libre   bigint;
  c_dea     bigint;
  c_deb_vta bigint;
  c_res     bigint;
  c_res_vta bigint;
  c_rep     bigint;
  c_rep_vb  bigint;
  c_rep_dep bigint;
  c_otra    bigint;
  v_prod    bigint;
  v_users   uuid[];
  v_nombres text[];
  v_bot_rol text[];
  v_clis    bigint[];
  v_cnom    text[];
  v_i       int;
  v_j       int;
  v_app     boolean;
  v_bot     boolean;
  v_busca   bigint[];
  v_esp     bigint[];
  v_j1      json;
  v_t       text;
  v_n       int;
  v_fallas  text[] := '{}';
BEGIN
 BEGIN
  SET LOCAL lock_timeout = '5s';

  CREATE FUNCTION pg_temp.u(p_rol text, p_suc bigint) RETURNS uuid LANGUAGE plpgsql AS $f$
  DECLARE v uuid := gen_random_uuid();
  BEGIN
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'h1798-' || v || '@ensayo.invalid',
            jsonb_build_object('rol', p_rol, 'sucursal_id', p_suc), jsonb_build_object('nombre', 'H1798 ' || p_rol), now(), now());
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims',
                       CASE WHEN p_uid IS NULL THEN '' ELSE json_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
    PERFORM set_config('request.headers',
                       CASE WHEN p_suc IS NULL THEN '' ELSE json_build_object('x-sucursal-id', p_suc::text)::text END, true);
  END $f$;
  CREATE FUNCTION pg_temp.cliente(p_nombre text, p_suc bigint, p_reservado boolean) RETURNS bigint LANGUAGE plpgsql AS $f$
  DECLARE v bigint;
  BEGIN
    INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id, reservado_admin)
    VALUES ('H1798 ' || p_nombre, 'H1798 ' || p_nombre, 'H1798 Calle ' || p_nombre, p_suc, p_reservado)
    RETURNING id INTO v;
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.pedido(p_cli bigint, p_vend uuid, p_tra uuid, p_factura text) RETURNS void LANGUAGE sql AS $f$
    -- Un vale blanco nace entregado y saldado (pedidos_vb_coherente).
    INSERT INTO pedidos (cliente_id, sucursal_id, usuario_id, total, monto_pagado, estado, estado_pago, fecha,
                         fecha_entrega, canal, tipo_factura, transportista_id)
    VALUES (p_cli, 1, p_vend, 0, 0,
            CASE WHEN p_factura = 'VB' THEN 'entregado' WHEN p_tra IS NULL THEN 'pendiente' ELSE 'asignado' END,
            CASE WHEN p_factura = 'VB' THEN 'pagado' ELSE 'pendiente' END,
            public._tablero_hoy(), CASE WHEN p_factura = 'VB' THEN now() END, 'app', p_factura, p_tra);
  $f$;

  -- ------------------------------------------------------------------ fixtures -
  v_adm    := pg_temp.u('admin', 1);
  v_enc    := pg_temp.u('encargado', 1);
  v_prea   := pg_temp.u('preventista', 1);
  v_preb   := pg_temp.u('preventista', 1);
  v_tra    := pg_temp.u('transportista', 1);
  v_dep    := pg_temp.u('deposito', 1);
  v_depch  := pg_temp.u('deposito', 1);
  v_traoff := pg_temp.u('transportista', 1);
  v_pre2   := pg_temp.u('preventista', 2);
  INSERT INTO perfil_roles (usuario_id, sucursal_id, rol) VALUES (v_depch, 1, 'transportista');

  c_libre   := pg_temp.cliente('libre', 1, false);
  c_dea     := pg_temp.cliente('de A', 1, false);
  c_deb_vta := pg_temp.cliente('de B, le vendio A', 1, false);
  c_res     := pg_temp.cliente('reservado', 1, true);
  c_res_vta := pg_temp.cliente('reservado, le vendio A', 1, false);
  c_rep     := pg_temp.cliente('reparto del chofer', 1, false);
  c_rep_vb  := pg_temp.cliente('vale blanco del chofer', 1, false);
  c_rep_dep := pg_temp.cliente('reparto del deposito', 1, false);
  c_otra    := pg_temp.cliente('otra sucursal', 2, false);
  -- A le vende antes de que el cliente pase a B o quede reservado: el alta de
  -- un pedido rechaza vender a un cliente de otro preventista o reservado.
  PERFORM pg_temp.pedido(c_deb_vta, v_prea, NULL, 'ZZ');
  PERFORM pg_temp.pedido(c_res_vta, v_prea, NULL, 'ZZ');
  UPDATE clientes SET reservado_admin = true WHERE id = c_res_vta;
  INSERT INTO cliente_preventistas (cliente_id, preventista_id)
  VALUES (c_dea, v_prea), (c_deb_vta, v_preb), (c_rep, v_preb), (c_rep_vb, v_preb), (c_rep_dep, v_preb);

  PERFORM pg_temp.pedido(c_rep, v_preb, v_tra, 'ZZ');
  PERFORM pg_temp.pedido(c_rep_vb, v_adm, v_tra, 'VB');
  PERFORM pg_temp.pedido(c_rep_dep, v_preb, v_depch, 'ZZ');
  -- El dado de baja reparte un pedido de c_rep; después se lo da de baja.
  PERFORM pg_temp.pedido(c_rep, v_preb, v_traoff, 'ZZ');
  -- La base de CI no tiene auth.users.banned_until, que escribe el trigger del ban al
  -- desactivar: ahí se apaga para este UPDATE (el ban de Auth no es lo que se prueba).
  -- Se deshace con el resto del ensayo.
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'auth.users'::regclass AND attname = 'banned_until') THEN
    ALTER TABLE public.perfiles DISABLE TRIGGER trg_perfiles_sync_acceso_auth;
    UPDATE perfiles SET activo = false WHERE id = v_traoff;
    ALTER TABLE public.perfiles ENABLE TRIGGER trg_perfiles_sync_acceso_auth;
  ELSE
    UPDATE perfiles SET activo = false WHERE id = v_traoff;
  END IF;

  INSERT INTO productos (nombre, precio, precio_sin_iva, stock, costo_promedio, sucursal_id)
  VALUES ('H1798 Producto', 1500, 1239.67, 40, 900, 1) RETURNING id INTO v_prod;

  v_users   := ARRAY[v_adm, v_enc, v_prea, v_preb, v_tra, v_dep, v_depch, v_traoff, v_pre2];
  v_nombres := ARRAY['admin', 'encargado', 'preventista A', 'preventista B', 'chofer', 'deposito',
                     'deposito con extra de chofer', 'chofer dado de baja', 'preventista de la sucursal 2'];
  -- El rol con que la tool del bot llama a bot_buscar_cliente (rolEfectivo).
  v_bot_rol := ARRAY['admin', 'encargado', 'preventista', 'preventista', 'transportista', 'deposito',
                     'transportista', 'transportista', 'preventista'];
  v_clis    := ARRAY[c_libre, c_dea, c_deb_vta, c_res, c_res_vta, c_rep, c_rep_vb, c_rep_dep, c_otra];
  v_cnom    := ARRAY['libre', 'de A', 'de B (A le vendio)', 'reservado', 'reservado (A le vendio)',
                     'reparto del chofer', 'vale blanco del chofer', 'reparto del deposito', 'otra sucursal'];

  -- ------------------------------------------------------- V1 · paridad app/bot -
  FOR v_i IN 1 .. cardinality(v_users) LOOP
    FOR v_j IN 1 .. cardinality(v_clis) LOOP
      -- La app: lo que el usuario lee de clientes, parado en la sucursal 1.
      PERFORM pg_temp.como(v_users[v_i], 1);
      EXECUTE 'SET LOCAL ROLE authenticated';
      EXECUTE 'SELECT EXISTS (SELECT 1 FROM public.clientes WHERE id = $1)' INTO v_app USING v_clis[v_j];
      EXECUTE 'RESET ROLE';
      PERFORM pg_temp.como(NULL, NULL);
      -- El bot: con el perfil y la sucursal activa.
      SELECT EXISTS (SELECT 1 FROM clientes c
                      CROSS JOIN LATERAL public._cliente_visible_bot(c.id, c.sucursal_id, c.reservado_admin,
                                                                     v_users[v_i], 1) v
                      WHERE c.id = v_clis[v_j])
        INTO v_bot;
      IF v_app IS DISTINCT FROM v_bot THEN
        v_fallas := v_fallas || format('V1 · %s, cliente %s: la app %s y el bot %s', v_nombres[v_i], v_cnom[v_j],
                                       CASE WHEN v_app THEN 'lo ve' ELSE 'no lo ve' END,
                                       CASE WHEN v_bot THEN 'lo ve' ELSE 'no lo ve' END);
      END IF;

      -- R1 · la ficha del bot contesta si y sólo si lo ve.
      BEGIN
        v_j1 := public.obtener_resumen_cuenta_cliente_bot(v_clis[v_j]::int, v_users[v_i], 1);
        v_t := 'PASA';
      EXCEPTION WHEN OTHERS THEN
        v_t := SQLSTATE || ' ' || SQLERRM;
      END;
      IF v_bot AND v_t <> 'PASA' THEN
        v_fallas := v_fallas || format('R1 · %s, cliente %s: lo ve y la ficha da %s', v_nombres[v_i], v_cnom[v_j], v_t);
      ELSIF NOT v_bot AND v_t <> '42501 Cliente no encontrado o sin permiso' THEN
        v_fallas := v_fallas || format('R1 · %s, cliente %s: no lo ve y la ficha da %s', v_nombres[v_i], v_cnom[v_j],
                                       left(v_t, 120));
      END IF;
    END LOOP;

    -- B1 · el buscador del bot, con el rol que le pasa la tool.
    SELECT COALESCE(array_agg(b.id ORDER BY b.id), '{}') INTO v_busca
      FROM public.bot_buscar_cliente('h1798', v_users[v_i], v_bot_rol[v_i], 1, 1000) b;
    IF v_bot_rol[v_i] = 'deposito' THEN
      v_esp := '{}';
    ELSE
      SELECT COALESCE(array_agg(c.id ORDER BY c.id), '{}') INTO v_esp
        FROM clientes c
        CROSS JOIN LATERAL public._cliente_visible_bot(c.id, c.sucursal_id, c.reservado_admin, v_users[v_i], 1) v
       WHERE c.id = ANY (v_clis) AND c.activo;
    END IF;
    IF v_busca IS DISTINCT FROM v_esp THEN
      v_fallas := v_fallas || format('B1 · %s: el buscador da %s y ve %s', v_nombres[v_i], v_busca, v_esp);
    END IF;
  END LOOP;

  -- ------------------------------------------- V2 · lo que el hallazgo describía -
  IF EXISTS (SELECT 1 FROM public.bot_buscar_cliente('h1798', v_tra, 'transportista', 1, 1000) b
              WHERE b.id IN (c_libre, c_dea, c_res)) THEN
    v_fallas := v_fallas || 'V2 · el chofer encuentra clientes que no reparte (libre, de un preventista o reservado)'::text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.bot_buscar_cliente('h1798', v_tra, 'transportista', 1, 1000) b WHERE b.id = c_rep) THEN
    v_fallas := v_fallas || 'V2 · el chofer no encuentra al cliente de su reparto'::text;
  END IF;
  BEGIN
    v_j1 := public.obtener_resumen_cuenta_cliente_bot(c_libre::int, v_tra, 1);
    v_fallas := v_fallas || 'V2 · el chofer recibe el saldo y el límite de un cliente libre'::text;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;
  BEGIN
    v_j1 := public.obtener_resumen_cuenta_cliente_bot(-1, v_adm, 1);
    v_fallas := v_fallas || 'R1 · un cliente que no existe no da error'::text;
  EXCEPTION WHEN insufficient_privilege THEN
    NULL;
  END;

  -- --------------------------------------------------------------- P1 · precios -
  v_j1 := public.bot_ficha_producto(v_prod, 1, v_dep);
  IF (v_j1 -> 'producto' ->> 'precio') IS NOT NULL OR (v_j1 -> 'producto' ->> 'precio_sin_iva') IS NOT NULL THEN
    v_fallas := v_fallas || format('P1 · la ficha del producto le da precio al depósito: %s', v_j1 -> 'producto');
  END IF;
  IF (v_j1 -> 'producto' ->> 'stock')::numeric IS DISTINCT FROM 40 OR (v_j1 -> 'producto' ->> 'nombre') IS NULL THEN
    v_fallas := v_fallas || format('P1 · el depósito no ve el nombre o el stock: %s', v_j1 -> 'producto');
  END IF;
  v_j1 := public.bot_ficha_producto(v_prod, 1, v_depch);
  IF (v_j1 -> 'producto' ->> 'precio') IS NOT NULL THEN
    v_fallas := v_fallas || 'P1 · la ficha del producto le da precio al depósito con el extra de chofer'::text;
  END IF;
  v_j1 := public.bot_ficha_producto(v_prod, 1, v_tra);
  IF (v_j1 -> 'producto' ->> 'precio')::numeric IS DISTINCT FROM 1500 THEN
    v_fallas := v_fallas || 'P1 · el chofer dejó de ver el precio en la ficha'::text;
  END IF;
  v_j1 := public.bot_ficha_producto(v_prod, 1, v_adm);
  IF (v_j1 -> 'producto' ->> 'precio_sin_iva')::numeric IS DISTINCT FROM 1239.67 THEN
    v_fallas := v_fallas || 'P1 · el admin dejó de ver el precio sin IVA en la ficha'::text;
  END IF;

  SELECT count(*) INTO v_n
    FROM json_array_elements(public.bot_stock_y_ventas(1, 'deposito', v_dep, 'H1798') -> 'productos') e
   WHERE (e ->> 'precio') IS NOT NULL;
  IF v_n > 0 THEN
    v_fallas := v_fallas || 'P1 · stock y ventas le da precio al depósito'::text;
  END IF;
  SELECT count(*) INTO v_n
    FROM json_array_elements(public.bot_stock_y_ventas(1, 'transportista', v_depch, 'H1798') -> 'productos') e
   WHERE (e ->> 'precio') IS NOT NULL;
  IF v_n > 0 THEN
    v_fallas := v_fallas || 'P1 · stock y ventas le da precio al depósito con el extra de chofer'::text;
  END IF;
  SELECT count(*) INTO v_n
    FROM json_array_elements(public.bot_stock_y_ventas(1, 'transportista', v_tra, 'H1798') -> 'productos') e
   WHERE (e ->> 'precio')::numeric = 1500 AND (e ->> 'stock')::numeric = 40;
  IF v_n <> 1 THEN
    v_fallas := v_fallas || 'P1 · el chofer dejó de ver precio y stock en stock y ventas'::text;
  END IF;

  -- --------------------------------------------------------------- G · EXECUTE -
  SELECT string_agg(fn, ', ') INTO v_t
    FROM unnest(ARRAY[
      'public._cliente_visible_bot(bigint,bigint,boolean,uuid,bigint)',
      'public.obtener_resumen_cuenta_cliente_bot(integer,uuid,bigint)',
      'public.bot_buscar_cliente(text,uuid,text,bigint,integer)',
      'public.bot_ficha_producto(bigint,bigint,uuid)',
      'public.bot_stock_y_ventas(bigint,text,uuid,text,text,text,integer)'
    ]) fn
   WHERE has_function_privilege('authenticated', fn, 'EXECUTE')
      OR has_function_privilege('anon', fn, 'EXECUTE');
  IF v_t IS NOT NULL THEN
    v_fallas := v_fallas || format('G · alcanzables desde la API: %s', v_t);
  END IF;

 EXCEPTION
  WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_t = MESSAGE_TEXT;
    v_fallas := v_fallas || format('no corre: %s %s', SQLSTATE, v_t);
 END;

  IF cardinality(v_fallas) = 0 THEN
    RAISE EXCEPTION 'ENSAYO OK #1798 (el bot ve los clientes de la app; el depósito, sin precios)';
  ELSE
    RAISE EXCEPTION 'ENSAYO FALLÓ #1798: %', array_to_string(v_fallas, E'\n  · ');
  END IF;
END
$ensayo$;
