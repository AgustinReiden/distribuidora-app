-- Ensayo de #1656 (tarjeta T12 de #1690): excepciones a la compra mínima y al cargo de envío.
-- Migración: migrations/NNN_ola3_excepciones_minimo_envio.sql (después de 576_ola3_bot_red_de_abajo.sql).
--
-- Un único DO con datos propios en la sucursal 1 que termina SIEMPRE en una excepción: no deja
-- rastro (salvo valores de secuencia). Veredicto: 'ENSAYO OK' o 'ENSAYO FALLÓ' con la lista.
-- Política de la sucursal 1: escalas, mínimo $ 1.000, envío gratis desde $ 5.000, envío $ 300.
--
--   R0 · (regresión) sin excepción: $ 500 se rechaza por el mínimo; $ 2.000 paga $ 300 ('cobrado').
--   C1 · cliente «sin cargo de envío»: $ 2.000 del preventista nace con cargo 0, 'no_aplica' y
--        excepcion_envio = 'cliente'; el mínimo sigue rigiendo ($ 500 se rechaza).
--   C2 · cliente «sin compra mínima»: $ 500 entra, excepcion_minimo = 'cliente' y paga $ 300 de
--        envío (D4d, decisión del dueño del 07/12); $ 2.000 paga $ 300 y $ 6.000 no paga.
--   D4 · los cuatro casos de la D4d: sólo «sin mínimo» paga el envío (C2); las dos marcas, $ 500
--        entra sin envío ('no_aplica'); sólo «sin envío», no paga y el mínimo rige (C1); ninguna,
--        la regla de siempre (R0). La excepción de la venta sólo del mínimo, igual (V5).
--   T2 · un pedido exceptuado sólo del mínimo, ZZ → VB → ZZ, vuelve pagando el envío.
--   C3 · la marca la cambia sólo el admin: el encargado por REST da 42501; el admin, sí.
--   V1 · el admin exceptúa la venta (mínimo y envío) con motivo: $ 500 entra con cargo 0, anotada
--        con quién, cuándo y el motivo.
--   V2 · el admin sin motivo (en blanco, vacío o sin la clave): se rechaza (D4b, decisión del
--        dueño del 07/12). V3 · el preventista o el encargado con p_excepcion: se
--        rechaza (D4c, decisión del dueño del 07/12: sólo el admin, por es_admin()).
--   V4 · la cola (crear_pedido_idempotente) pasa la excepción.
--   E1 · la edición no le agrega el envío a un pedido exceptuado (sube a $ 6.000 y baja a $ 2.000).
--   K1 · el cambio de cliente conserva la excepción de la venta y el cargo 0.
--   B1 · el bot: cliente «sin cargo de envío» con la vista previa en 0 entra con cargo 0; cliente
--        «sin compra mínima», $ 500 entra.
--   S1 · una sola firma de cada RPC del alta (PGRST203).
--
-- Sin la migración falla todo salvo R0.
--
--   tr -d '\r' < scripts/test-excepciones-minimo-envio-1656.sql | docker exec -i <contenedor> psql -U postgres -h localhost -d postgres -q

SET client_min_messages = warning;

DO $ensayo$
DECLARE
  v_adm    uuid;
  v_enc    uuid;
  v_pre    uuid;
  v_cli    bigint;
  v_sinenv bigint;
  v_sinmin bigint;
  v_otro   bigint;
  v_a      bigint;
  v_ped    bigint;
  v_j      jsonb;
  v_t      text;
  v_r      record;
  v_fallas text[] := '{}';
  v_notas  text[] := '{}';
  -- D4d (decisión del dueño del 07/12: «Sin compra mínima sí paga envío. Con ambas
  -- habilitadas no paga envío»): una venta bajo el mínimo, por escalas, de un cliente sólo
  -- «sin compra mínima» paga el envío ($ 300 en esta política), como el tramo del medio.
  v_envio_bajo_minimo numeric := 300;
  v_ambas  bigint;
BEGIN
 BEGIN
  SET LOCAL lock_timeout = '5s';

  -- ---------------------------------------------------------------- helpers -
  CREATE FUNCTION pg_temp.u(p_rol text, p_suc bigint) RETURNS uuid LANGUAGE plpgsql AS $f$
  DECLARE v uuid := gen_random_uuid();
  BEGIN
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'x1656-' || v || '@ensayo.invalid',
            jsonb_build_object('rol', p_rol, 'sucursal_id', p_suc), jsonb_build_object('nombre', '1656 ' || p_rol), now(), now());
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
  CREATE FUNCTION pg_temp.intenta(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE r text; x text;
  BEGIN
    PERFORM pg_temp.como(p_uid, 1);
    EXECUTE 'SET LOCAL ROLE authenticated';
    BEGIN
      EXECUTE p_sql INTO x;
      r := 'PASA ' || COALESCE(x, '');
    EXCEPTION WHEN OTHERS THEN
      r := SQLSTATE || ' ' || SQLERRM;
    END;
    EXECUTE 'RESET ROLE';
    PERFORM pg_temp.como(NULL, NULL);
    RETURN r;
  END $f$;
  CREATE FUNCTION pg_temp.items(p_prod bigint, p_cant int) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_array(jsonb_build_object('producto_id', p_prod, 'cantidad', p_cant, 'precio_unitario', 100));
  $f$;
  -- El alta como p_uid, con p_excepcion (NULL: sin excepción de la venta).
  CREATE FUNCTION pg_temp.alta(p_uid uuid, p_cli bigint, p_items jsonb, p_exc jsonb DEFAULT NULL) RETURNS jsonb
  LANGUAGE plpgsql AS $f$
  DECLARE r jsonb;
  BEGIN
    PERFORM pg_temp.como(p_uid, 1);
    r := public.crear_pedido_completo(
      p_cli, (SELECT sum((e->>'cantidad')::numeric * (e->>'precio_unitario')::numeric) FROM jsonb_array_elements(p_items) e),
      p_uid, p_items, 'ensayo 1656', 'efectivo', 'pendiente', NULL, 'ZZ', NULL, 0, NULL, NULL, p_exc);
    PERFORM pg_temp.como(NULL, NULL);
    RETURN r;
  END $f$;
  CREATE FUNCTION pg_temp.ok(p jsonb) RETURNS boolean LANGUAGE sql AS $f$
    SELECT COALESCE((p->>'success')::boolean, false);
  $f$;
  CREATE FUNCTION pg_temp.ped(p jsonb) RETURNS pedidos LANGUAGE sql AS $f$
    SELECT * FROM pedidos WHERE id = (p->>'pedido_id')::bigint;
  $f$;

  -- ---------------------------------------------------------------- datos ---
  v_adm := pg_temp.u('admin', 1);
  v_enc := pg_temp.u('encargado', 1);
  v_pre := pg_temp.u('preventista', 1);
  INSERT INTO politicas_comerciales (sucursal_id, modo_minimo_pedido, monto_minimo_pedido, monto_envio_gratis, cargo_envio_pedido)
  VALUES (1, 'escalas', 1000, 5000, 300)
  ON CONFLICT (sucursal_id) DO UPDATE SET modo_minimo_pedido = 'escalas', monto_minimo_pedido = 1000,
    monto_envio_gratis = 5000, cargo_envio_pedido = 300;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES ('X1656 común', 'X1656 común', 'calle 1656', 1) RETURNING id INTO v_cli;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES ('X1656 sin envío', 'X1656 sin envío', 'calle 1656', 1) RETURNING id INTO v_sinenv;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES ('X1656 sin mínimo', 'X1656 sin mínimo', 'calle 1656', 1) RETURNING id INTO v_sinmin;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES ('X1656 otro', 'X1656 otro', 'calle 1656', 1) RETURNING id INTO v_otro;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES ('X1656 ambas', 'X1656 ambas', 'calle 1656', 1) RETURNING id INTO v_ambas;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, costo_real, costo_sin_iva, sucursal_id, categoria)
  VALUES ('X1656 A ' || gen_random_uuid(), 100, 5000, 10, 10, 10, 1, 'X1656 ensayo') RETURNING id INTO v_a;

  -- =======================================================================
  -- R0 · regresión: la política sin excepción
  -- =======================================================================
  BEGIN
    v_j := pg_temp.alta(v_pre, v_cli, pg_temp.items(v_a, 5));
    IF pg_temp.ok(v_j) OR v_j::text NOT LIKE '%compra minima%' THEN
      v_fallas := v_fallas || format('R0 · $ 500 sin excepción: %s', v_j);
    END IF;
    v_j := pg_temp.alta(v_pre, v_cli, pg_temp.items(v_a, 20));
    IF NOT pg_temp.ok(v_j) OR (pg_temp.ped(v_j)).cargo_envio <> 300 OR (pg_temp.ped(v_j)).cargo_envio_estado <> 'cobrado' THEN
      v_fallas := v_fallas || format('R0 · $ 2.000 sin excepción no pagó $ 300: %s', v_j);
    END IF;
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('R0 · error: %s', SQLERRM);
  END;

  -- Las marcas, como el server (el trigger exime a quien no es authenticated).
  BEGIN
    UPDATE clientes SET sin_cargo_envio = true WHERE id = v_sinenv;
    UPDATE clientes SET sin_compra_minima = true WHERE id = v_sinmin;
    UPDATE clientes SET sin_compra_minima = true, sin_cargo_envio = true WHERE id = v_ambas;
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('C0 · no se pudieron poner las marcas: %s', SQLERRM);
  END;

  -- =======================================================================
  -- C1 · cliente sin cargo de envío
  -- =======================================================================
  BEGIN
    v_j := pg_temp.alta(v_pre, v_sinenv, pg_temp.items(v_a, 20));
    IF NOT pg_temp.ok(v_j) THEN
      v_fallas := v_fallas || format('C1 · el alta no entró: %s', v_j);
    ELSE
      SELECT * INTO v_r FROM pedidos WHERE id = (v_j->>'pedido_id')::bigint;
      IF v_r.cargo_envio <> 0 OR v_r.total <> 2000 OR v_r.cargo_envio_estado <> 'no_aplica'
         OR v_r.excepcion_envio IS DISTINCT FROM 'cliente' OR v_r.excepcion_minimo IS NOT NULL
         OR (v_j->>'cargo_envio')::numeric <> 0 THEN
        v_fallas := v_fallas || format('C1 · cargo %s total %s estado %s exc_envio %s exc_minimo %s',
          v_r.cargo_envio, v_r.total, v_r.cargo_envio_estado, v_r.excepcion_envio, v_r.excepcion_minimo);
      END IF;
    END IF;
    v_j := pg_temp.alta(v_pre, v_sinenv, pg_temp.items(v_a, 5));
    IF pg_temp.ok(v_j) THEN
      v_fallas := v_fallas || 'C1 · «sin envío» también lo sacó del mínimo'::text;
    END IF;
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('C1 · error: %s', SQLERRM);
  END;

  -- =======================================================================
  -- C2 · cliente sin compra mínima
  -- =======================================================================
  BEGIN
    v_j := pg_temp.alta(v_pre, v_sinmin, pg_temp.items(v_a, 5));
    IF NOT pg_temp.ok(v_j) THEN
      v_fallas := v_fallas || format('C2 · $ 500 de un cliente sin mínimo no entró: %s', v_j);
    ELSE
      SELECT * INTO v_r FROM pedidos WHERE id = (v_j->>'pedido_id')::bigint;
      -- D4d: ver v_envio_bajo_minimo.
      IF v_r.excepcion_minimo IS DISTINCT FROM 'cliente' OR v_r.excepcion_envio IS NOT NULL
         OR v_r.cargo_envio <> v_envio_bajo_minimo OR v_r.total <> 500 + v_envio_bajo_minimo THEN
        v_fallas := v_fallas || format('C2 · exc_minimo %s exc_envio %s cargo %s total %s',
          v_r.excepcion_minimo, v_r.excepcion_envio, v_r.cargo_envio, v_r.total);
      END IF;
      IF v_r.cargo_envio_estado IS DISTINCT FROM 'cobrado' THEN
        v_fallas := v_fallas || format('C2 · $ 500 sin mínimo: estado %s (esperaba cobrado)', v_r.cargo_envio_estado);
      END IF;
    END IF;
    -- Entre el mínimo y el gratis paga, y desde el gratis no.
    v_j := pg_temp.alta(v_pre, v_sinmin, pg_temp.items(v_a, 20));
    IF NOT pg_temp.ok(v_j) OR (pg_temp.ped(v_j)).cargo_envio <> 300 THEN
      v_fallas := v_fallas || format('C2 · $ 2.000 sin mínimo no pagó $ 300: %s', v_j);
    END IF;
    v_j := pg_temp.alta(v_pre, v_sinmin, pg_temp.items(v_a, 60));
    IF NOT pg_temp.ok(v_j) OR (pg_temp.ped(v_j)).cargo_envio <> 0 THEN
      v_fallas := v_fallas || format('C2 · $ 6.000 sin mínimo pagó envío: %s', v_j);
    END IF;
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('C2 · error: %s', SQLERRM);
  END;

  -- =======================================================================
  -- D4 · las dos marcas: ni mínimo ni envío (D4d, decisión del dueño del 07/12)
  -- =======================================================================
  BEGIN
    v_j := pg_temp.alta(v_pre, v_ambas, pg_temp.items(v_a, 5));
    IF NOT pg_temp.ok(v_j) THEN
      v_fallas := v_fallas || format('D4 · $ 500 de un cliente con las dos marcas no entró: %s', v_j);
    ELSE
      SELECT * INTO v_r FROM pedidos WHERE id = (v_j->>'pedido_id')::bigint;
      IF v_r.cargo_envio <> 0 OR v_r.total <> 500 OR v_r.cargo_envio_estado <> 'no_aplica'
         OR v_r.excepcion_minimo IS DISTINCT FROM 'cliente' OR v_r.excepcion_envio IS DISTINCT FROM 'cliente' THEN
        v_fallas := v_fallas || format('D4 · las dos marcas: cargo %s total %s estado %s exc %s/%s',
          v_r.cargo_envio, v_r.total, v_r.cargo_envio_estado, v_r.excepcion_minimo, v_r.excepcion_envio);
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('D4 · error: %s', SQLERRM);
  END;

  -- =======================================================================
  -- C3 · la marca la cambia sólo el admin
  -- =======================================================================
  BEGIN
    v_t := pg_temp.intenta(v_enc, format('UPDATE public.clientes SET sin_cargo_envio = true WHERE id = %s RETURNING id::text', v_cli));
    IF v_t NOT LIKE '42501%' THEN
      v_fallas := v_fallas || format('C3 · el encargado marcó «sin envío»: %s', v_t);
    END IF;
    v_t := pg_temp.intenta(v_enc, format('UPDATE public.clientes SET sin_compra_minima = false WHERE id = %s RETURNING id::text', v_sinmin));
    IF v_t NOT LIKE '42501%' THEN
      v_fallas := v_fallas || format('C3 · el encargado desmarcó «sin mínimo»: %s', v_t);
    END IF;
    v_t := pg_temp.intenta(v_enc, format('UPDATE public.clientes SET notas = %L WHERE id = %s RETURNING id::text', 'otra cosa', v_sinmin));
    IF v_t NOT LIKE 'PASA%' THEN
      v_fallas := v_fallas || format('C3 · el encargado no pudo editar otra cosa de un cliente marcado: %s', v_t);
    END IF;
    v_t := pg_temp.intenta(v_adm, format('UPDATE public.clientes SET sin_cargo_envio = true WHERE id = %s RETURNING id::text', v_otro));
    IF v_t NOT LIKE 'PASA%' THEN
      v_fallas := v_fallas || format('C3 · el admin no pudo marcar: %s', v_t);
    END IF;
    UPDATE clientes SET sin_cargo_envio = false WHERE id = v_otro;
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('C3 · error: %s', SQLERRM);
  END;

  -- =======================================================================
  -- V1 a V4 · la excepción de la venta
  -- =======================================================================
  BEGIN
    v_j := pg_temp.alta(v_adm, v_cli, pg_temp.items(v_a, 5),
                        '{"minimo": true, "envio": true, "motivo": "reposición urgente"}'::jsonb);
    IF NOT pg_temp.ok(v_j) THEN
      v_fallas := v_fallas || format('V1 · el admin no pudo exceptuar la venta: %s', v_j);
    ELSE
      SELECT * INTO v_r FROM pedidos WHERE id = (v_j->>'pedido_id')::bigint;
      IF v_r.total <> 500 OR v_r.cargo_envio <> 0 OR v_r.cargo_envio_estado <> 'no_aplica'
         OR v_r.excepcion_minimo IS DISTINCT FROM 'venta' OR v_r.excepcion_envio IS DISTINCT FROM 'venta'
         OR v_r.excepcion_por IS DISTINCT FROM v_adm OR v_r.excepcion_at IS NULL
         OR v_r.excepcion_motivo IS DISTINCT FROM 'reposición urgente' THEN
        v_fallas := v_fallas || format('V1 · total %s cargo %s estado %s exc %s/%s por %s motivo %s',
          v_r.total, v_r.cargo_envio, v_r.cargo_envio_estado, v_r.excepcion_minimo, v_r.excepcion_envio,
          v_r.excepcion_por = v_adm, v_r.excepcion_motivo);
      END IF;
    END IF;
    -- Sólo el envío: el mínimo sigue rigiendo.
    v_j := pg_temp.alta(v_adm, v_cli, pg_temp.items(v_a, 5), '{"envio": true, "motivo": "x"}'::jsonb);
    IF pg_temp.ok(v_j) THEN
      v_fallas := v_fallas || 'V1 · exceptuar el envío también sacó el mínimo'::text;
    END IF;

    v_j := pg_temp.alta(v_adm, v_cli, pg_temp.items(v_a, 5), '{"minimo": true, "envio": true, "motivo": "  "}'::jsonb);
    IF pg_temp.ok(v_j) OR v_j::text NOT LIKE '%escribí el motivo%' THEN
      v_fallas := v_fallas || format('V2 · el admin sin motivo: %s', v_j);
    END IF;
    -- D4b (decisión del dueño 07/12): la excepción a la compra mínima, sin motivo (vacío o
    -- sin la clave), tampoco se guarda.
    v_j := pg_temp.alta(v_adm, v_cli, pg_temp.items(v_a, 5), '{"minimo": true, "motivo": ""}'::jsonb);
    IF pg_temp.ok(v_j) OR v_j::text NOT LIKE '%escribí el motivo%' THEN
      v_fallas := v_fallas || format('V2 · mínimo con motivo vacío: %s', v_j);
    END IF;
    v_j := pg_temp.alta(v_adm, v_cli, pg_temp.items(v_a, 5), jsonb_build_object('minimo', true, 'motivo', E' \t\n '));
    IF pg_temp.ok(v_j) OR v_j::text NOT LIKE '%escribí el motivo%' THEN
      v_fallas := v_fallas || format('V2 · mínimo con motivo de tabs y saltos de línea: %s', v_j);
    END IF;
    v_j := pg_temp.alta(v_adm, v_cli, pg_temp.items(v_a, 5), '{"minimo": true}'::jsonb);
    IF pg_temp.ok(v_j) OR v_j::text NOT LIKE '%escribí el motivo%' THEN
      v_fallas := v_fallas || format('V2 · mínimo sin motivo: %s', v_j);
    END IF;

    v_j := pg_temp.alta(v_pre, v_cli, pg_temp.items(v_a, 5), '{"minimo": true, "motivo": "x"}'::jsonb);
    IF pg_temp.ok(v_j) OR v_j::text NOT LIKE '%Sólo un administrador puede exceptuar%' THEN
      v_fallas := v_fallas || format('V3 · el preventista exceptuó la venta: %s', v_j);
    END IF;
    -- D4c (decisión del dueño del 07/12): sólo el admin; el encargado, tampoco.
    v_j := pg_temp.alta(v_enc, v_cli, pg_temp.items(v_a, 5), '{"minimo": true, "motivo": "x"}'::jsonb);
    IF pg_temp.ok(v_j) OR v_j::text NOT LIKE '%Sólo un administrador puede exceptuar%' THEN
      v_fallas := v_fallas || format('V3 · el encargado exceptuó la venta: %s', v_j);
    END IF;
    v_j := pg_temp.alta(v_enc, v_cli, pg_temp.items(v_a, 5), '{"envio": true, "motivo": "x"}'::jsonb);
    IF pg_temp.ok(v_j) OR v_j::text NOT LIKE '%Sólo un administrador puede exceptuar%' THEN
      v_fallas := v_fallas || format('V3 · el encargado exceptuó el envío: %s', v_j);
    END IF;
    -- Un p_excepcion con todo en false no es una excepción: el preventista pasa.
    v_j := pg_temp.alta(v_pre, v_cli, pg_temp.items(v_a, 20), '{"minimo": false, "envio": false}'::jsonb);
    IF NOT pg_temp.ok(v_j) OR (pg_temp.ped(v_j)).excepcion_minimo IS NOT NULL THEN
      v_fallas := v_fallas || format('V3 · un p_excepcion vacío del preventista: %s', v_j);
    END IF;

    PERFORM pg_temp.como(v_adm, 1);
    v_j := public.crear_pedido_idempotente(
      v_cli, 500, v_adm, pg_temp.items(v_a, 5), 'ensayo 1656', 'efectivo', 'pendiente', NULL, 'ZZ', NULL, 0, NULL, NULL,
      gen_random_uuid()::text, '{"minimo": true, "motivo": "desde la cola"}'::jsonb);
    PERFORM pg_temp.como(NULL, NULL);
    IF NOT pg_temp.ok(v_j) OR (pg_temp.ped(v_j)).excepcion_minimo IS DISTINCT FROM 'venta'
       OR (pg_temp.ped(v_j)).excepcion_motivo IS DISTINCT FROM 'desde la cola' THEN
      v_fallas := v_fallas || format('V4 · la cola no pasó la excepción: %s', v_j);
    END IF;

    -- V5 · D4d: la venta exceptuada sólo del mínimo paga el envío, como la marca del cliente.
    v_j := pg_temp.alta(v_adm, v_cli, pg_temp.items(v_a, 5), '{"minimo": true, "motivo": "D4d"}'::jsonb);
    IF NOT pg_temp.ok(v_j) OR (pg_temp.ped(v_j)).cargo_envio <> 300 OR (pg_temp.ped(v_j)).total <> 800
       OR (pg_temp.ped(v_j)).excepcion_minimo IS DISTINCT FROM 'venta' OR (pg_temp.ped(v_j)).excepcion_envio IS NOT NULL THEN
      v_fallas := v_fallas || format('V5 · la venta sólo sin mínimo: %s', v_j);
    END IF;
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('V · error: %s', SQLERRM);
  END;

  -- =======================================================================
  -- E1 · la edición no le agrega el envío
  -- =======================================================================
  BEGIN
    v_j := pg_temp.alta(v_pre, v_sinenv, pg_temp.items(v_a, 20));
    v_ped := (v_j->>'pedido_id')::bigint;
    -- Edita el admin: el preventista sólo edita hasta cierta hora del día y el CI corre de noche.
    PERFORM pg_temp.como(v_adm, 1);
    v_j := public.actualizar_pedido_items(v_ped, pg_temp.items(v_a, 60), v_adm);
    IF pg_temp.ok(v_j) THEN
      v_j := public.actualizar_pedido_items(v_ped, pg_temp.items(v_a, 20), v_adm);
    END IF;
    PERFORM pg_temp.como(NULL, NULL);
    SELECT * INTO v_r FROM pedidos WHERE id = v_ped;
    IF NOT pg_temp.ok(v_j) OR v_r.cargo_envio <> 0 OR v_r.total <> 2000 OR v_r.cargo_envio_estado <> 'no_aplica' THEN
      v_fallas := v_fallas || format('E1 · tras editar: %s · cargo %s total %s estado %s',
        v_j, v_r.cargo_envio, v_r.total, v_r.cargo_envio_estado);
    END IF;
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('E1 · error: %s', SQLERRM);
  END;

  -- =======================================================================
  -- K1 · el cambio de cliente conserva la excepción de la venta
  -- =======================================================================
  BEGIN
    v_j := pg_temp.alta(v_adm, v_cli, pg_temp.items(v_a, 20), '{"envio": true, "motivo": "cliente amigo"}'::jsonb);
    v_ped := (v_j->>'pedido_id')::bigint;
    PERFORM pg_temp.como(v_adm, 1);
    v_j := public.cambiar_cliente_pedido(v_ped, v_otro, v_adm, pg_temp.items(v_a, 20), 2000, NULL, 0,
                                         'ensayo 1656', 'pedido_nuevo');
    PERFORM pg_temp.como(NULL, NULL);
    SELECT * INTO v_r FROM pedidos WHERE cliente_id = v_otro ORDER BY id DESC LIMIT 1;
    IF v_r.id IS NULL OR v_r.cargo_envio <> 0 OR v_r.total <> 2000
       OR v_r.excepcion_envio IS DISTINCT FROM 'venta' OR v_r.excepcion_por IS DISTINCT FROM v_adm
       OR v_r.excepcion_motivo IS DISTINCT FROM 'cliente amigo' THEN
      v_fallas := v_fallas || format('K1 · %s · pedido nuevo: cargo %s total %s exc %s motivo %s',
        v_j, v_r.cargo_envio, v_r.total, v_r.excepcion_envio, v_r.excepcion_motivo);
    END IF;
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('K1 · error: %s', SQLERRM);
  END;

  -- =======================================================================
  -- T1 · ZZ exceptuado del envío → VB → ZZ vuelve sin envío
  -- =======================================================================
  -- Sin el parche, el VB → ZZ recalculaba $ 300 y el CHECK
  -- pedidos_excepcion_envio_sin_cargo dejaba el pedido trabado en VB.
  BEGIN
    v_j := pg_temp.alta(v_adm, v_sinenv, pg_temp.items(v_a, 20));
    v_ped := (v_j->>'pedido_id')::bigint;
    UPDATE clientes SET tipo_factura_default = 'VB' WHERE id = v_sinenv;
    PERFORM pg_temp.como(v_adm, 1);
    v_j := public.cambiar_tipo_factura_pedido(v_ped, 'VB', v_adm);
    IF NOT pg_temp.ok(v_j) THEN
      v_fallas := v_fallas || format('T1 · ZZ → VB: %s', v_j);
    END IF;
    v_j := public.cambiar_tipo_factura_pedido(v_ped, 'ZZ', v_adm);
    PERFORM pg_temp.como(NULL, NULL);
    SELECT * INTO v_r FROM pedidos WHERE id = v_ped;
    IF NOT pg_temp.ok(v_j) OR v_r.tipo_factura IS DISTINCT FROM 'ZZ' OR v_r.cargo_envio <> 0
       OR v_r.cargo_envio_estado <> 'no_aplica' OR v_r.total <> 2000 THEN
      v_fallas := v_fallas || format('T1 · VB → ZZ: %s · tipo %s cargo %s estado %s total %s',
        v_j, v_r.tipo_factura, v_r.cargo_envio, v_r.cargo_envio_estado, v_r.total);
    END IF;
    UPDATE clientes SET tipo_factura_default = 'ZZ' WHERE id = v_sinenv;
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.como(NULL, NULL);
    v_fallas := v_fallas || format('T1 · error: %s', SQLERRM);
  END;

  -- =======================================================================
  -- T2 · exceptuado sólo del mínimo → VB → ZZ vuelve pagando el envío (D4d)
  -- =======================================================================
  BEGIN
    v_j := pg_temp.alta(v_adm, v_sinmin, pg_temp.items(v_a, 5));
    v_ped := (v_j->>'pedido_id')::bigint;
    UPDATE clientes SET tipo_factura_default = 'VB' WHERE id = v_sinmin;
    PERFORM pg_temp.como(v_adm, 1);
    v_j := public.cambiar_tipo_factura_pedido(v_ped, 'VB', v_adm);
    IF NOT pg_temp.ok(v_j) THEN
      v_fallas := v_fallas || format('T2 · ZZ → VB: %s', v_j);
    END IF;
    v_j := public.cambiar_tipo_factura_pedido(v_ped, 'ZZ', v_adm);
    PERFORM pg_temp.como(NULL, NULL);
    SELECT * INTO v_r FROM pedidos WHERE id = v_ped;
    IF NOT pg_temp.ok(v_j) OR v_r.tipo_factura IS DISTINCT FROM 'ZZ' OR v_r.cargo_envio <> 300
       OR v_r.cargo_envio_estado <> 'cobrado' OR v_r.total <> 800 THEN
      v_fallas := v_fallas || format('T2 · VB → ZZ: %s · tipo %s cargo %s estado %s total %s',
        v_j, v_r.tipo_factura, v_r.cargo_envio, v_r.cargo_envio_estado, v_r.total);
    END IF;
    UPDATE clientes SET tipo_factura_default = 'ZZ' WHERE id = v_sinmin;
  EXCEPTION WHEN OTHERS THEN
    PERFORM pg_temp.como(NULL, NULL);
    v_fallas := v_fallas || format('T2 · error: %s', SQLERRM);
  END;

  -- =======================================================================
  -- B1 · el bot aplica las marcas del cliente
  -- =======================================================================
  BEGIN
    INSERT INTO bot_pedidos_pendientes (id, perfil_id, sucursal_id, cliente_id, items, total, cargo_mostrado)
    VALUES ('00000000-0000-0000-0000-000000001656', v_pre, 1, v_sinenv, pg_temp.items(v_a, 20), 2000, 0);
    v_j := public.crear_pedido_completo_bot(v_pre, '00000000-0000-0000-0000-000000001656');
    IF NOT pg_temp.ok(v_j) OR (pg_temp.ped(v_j)).cargo_envio <> 0
       OR (pg_temp.ped(v_j)).excepcion_envio IS DISTINCT FROM 'cliente'
       OR (pg_temp.ped(v_j)).cargo_envio_estado <> 'no_aplica' THEN
      v_fallas := v_fallas || format('B1 · bot, cliente sin envío: %s', v_j);
    END IF;
    INSERT INTO bot_pedidos_pendientes (id, perfil_id, sucursal_id, cliente_id, items, total, cargo_mostrado)
    -- D4d: ver v_envio_bajo_minimo (como C2).
    VALUES ('00000000-0000-0000-0000-000000016561', v_pre, 1, v_sinmin, pg_temp.items(v_a, 5), 500, v_envio_bajo_minimo);
    v_j := public.crear_pedido_completo_bot(v_pre, '00000000-0000-0000-0000-000000016561');
    IF NOT pg_temp.ok(v_j) OR (pg_temp.ped(v_j)).excepcion_minimo IS DISTINCT FROM 'cliente'
       OR (pg_temp.ped(v_j)).cargo_envio <> v_envio_bajo_minimo THEN
      v_fallas := v_fallas || format('B1 · bot, cliente sin mínimo: %s', v_j);
    END IF;
  EXCEPTION WHEN OTHERS THEN v_fallas := v_fallas || format('B1 · error: %s', SQLERRM);
  END;

  -- =======================================================================
  -- S1 · una sola firma
  -- =======================================================================
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
         AND proname IN ('crear_pedido_completo', 'crear_pedido_idempotente')) <> 2 THEN
    v_fallas := v_fallas || 'S1 · hay más de una firma de las RPC del alta'::text;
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
