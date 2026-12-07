-- Ensayo de la migración NNN_ruta_canje_atomico (ola 3, #1677: «guardar la ruta y el canje desde
-- la ruta en una sola operación»).
--
-- Un único DO que arma sus propios datos (un encargado, choferes, un cliente, dos productos y
-- pedidos nuevos en la sucursal 1) y termina SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ):
-- no deja rastro. Corre sobre la base de CI sin datos. Sin la migración falla (las RPC no existen);
-- con ella, ENSAYO OK. Usa el día argentino (`_tablero_hoy()`), nunca CURRENT_DATE.
--
-- La falla del segundo paso se provoca con un trigger de ensayo sobre `pedidos` que rechaza la
-- entrega del pedido anotado en `ensayo_rca.falla` (como un corte o un rechazo del server).
--
--   M0  · Control: el camino de hoy en dos llamadas. B aplica el canje K0 de su parada
--         (aplicar_cambio_de_parada) y la entrega (el PATCH) se rechaza: el canje queda aplicado,
--         el stock movido y el pedido sin entregar. Es el estado a medias que la migración cierra.
--   C1  · completar_cambio_de_parada con la entrega rechazada: no queda nada (ni el stock, ni
--         aplicado_at, ni la entrega).
--   C2  · completar_cambio_de_parada sin falla: el canje entregado y aplicado, el stock movido UNA
--         vez, la parada entregada. Llamarlo otra vez devuelve lo mismo sin mover nada.
--   C3  · completar_cambio_de_parada sobre K0, que quedó a medias en M0: lo entrega sin volver a
--         mover el stock.
--   C4  · Un chofer que no es el del canje no lo completa (lo frena aplicar_cambio_de_parada) y no
--         se mueve nada.
--   C5  · Con una fecha de entrega fuera de rango (hace 400 días) se rechaza (22023) y no se mueve
--         nada.
--   C6  · La oficina completa un canje sin chofer que se retira en el depósito: entregado, con
--         retiro_deposito y sin chofer.
--   C7  · La oficina completa un canje sin chofer eligiendo a A: sale a nombre de A.
--   C8  · Un canje de B que quedó a medias con el camino de antes, completado por la oficina
--         eligiendo a A: 40001, sin reasignarlo ni entregarlo.
--   K1  · crear_pedido_cambio_en_ruta con la misma clave dos veces: una sola comanda, el mismo id;
--         la misma clave con otro contenido, 22023; sin clave (un PWA viejo, los siete parámetros
--         por nombre), dos comandas. Queda UNA sola firma.
--   Las rutas de R1 a R3 son de A y C (B ya tiene la ruta de los canjes).
--   R1  · aplicar_ordenes_rutas con tres choferes y J desactivado (D1 del dueño, opción c): las
--         rutas de A y C se guardan, la de J no y vuelve en `fallidas` con su nombre; su pedido
--         sigue pendiente.
--   R1b · La ruta de C pasaba de [P4] a [P6] y se rechaza adentro de aplicar_orden_ruta (P6 no se
--         deja asignar): A se guarda; la de C no deja NADA (P4 sigue con C, con su parada y sin
--         fila nueva en el historial; P6 sigue pendiente) y vuelve sola en `fallidas` con su motivo.
--   R1c · Lo mismo con un 40001: no es un chofer que falla, corta el armado entero y no queda nada.
--   R2  · aplicar_ordenes_rutas con A y C: las dos rutas en curso con sus paradas en orden, los
--         pedidos asignados, y las barridas marcadas en la misma llamada.
--   R3  · Rearmar con un pedido que pasa de A a C y una barrida que no se entiende: el pedido sale
--         de A y entra a C, y la ruta se guarda aunque las barridas fallen (mig 142).
--   R4  · Un preventista no arma rutas (42501), y una lista vacía se rechaza.
--   K2  · La comanda de K1, que no entró en ninguna de las rutas que se armaron después (decisión
--         del dueño D2, opción a): sigue pendiente, sin chofer, sin parada y sin aplicar, en la
--         lista de pedidos sin ruta; no se sumó sola a una ruta ni se borró.
--   AUD · RUTA-A y RUTA-B de auditoria_integridad() quedan en 0.

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'RCA ' || left(gen_random_uuid()::text, 8);
  v_enc    uuid := gen_random_uuid();
  v_a      uuid := gen_random_uuid();
  v_b      uuid := gen_random_uuid();
  v_j      uuid := gen_random_uuid();
  v_c      uuid := gen_random_uuid();
  v_pv     uuid := gen_random_uuid();
  v_cli    bigint;
  v_dev    bigint;
  v_ent    bigint;
  v_k0     bigint;
  v_k1     bigint;
  v_k2     bigint;
  v_k3     bigint;
  v_p      bigint[] := '{}';
  v_hist   bigint;
  v_id     bigint;
  v_ra     bigint;
  v_rb     bigint;
  v_rc     bigint;
  v_txt    text;
  v_j1     jsonb;
  v_clave  uuid := gen_random_uuid();
  v_n      bigint;
  v_st0    integer;
  v_sd0    integer;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  -- ------------------------------------------------------------- personas ---
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         'rca-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', 1),
         jsonb_build_object('nombre', v_tag || ' ' || u.que), now(), now()
    FROM (VALUES (v_enc, 'encargado', 'E'), (v_a, 'transportista', 'A'), (v_b, 'transportista', 'B'),
                 (v_j, 'transportista', 'J'), (v_c, 'transportista', 'C'), (v_pv, 'preventista', 'PV')) AS u(id, rol, que);

  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES (v_tag, v_tag, 'Calle RCA 1', 1) RETURNING id INTO v_cli;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' devuelto', 100, 1000, 60, 1) RETURNING id INTO v_dev;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
  VALUES (v_tag || ' entregado', 100, 1000, 60, 1) RETURNING id INTO v_ent;

  FOR v_n IN 1..6 LOOP
    INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id)
    VALUES (v_cli, v_hoy, 'pendiente', 1000, 0, 'pendiente', 'app', v_enc, v_enc, 1) RETURNING id INTO v_id;
    v_p := v_p || v_id;
  END LOOP;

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
  -- Corre p_sql como p_uid parado en p_suc: 'PASA' o el SQLSTATE y el mensaje.
  CREATE OR REPLACE FUNCTION pg_temp.r(p_uid uuid, p_suc bigint, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM pg_temp.como(p_uid, p_suc);
    BEGIN
      EXECUTE p_sql;
      v := 'PASA';
    EXCEPTION WHEN OTHERS THEN
      v := SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL, NULL);
    RETURN v;
  END $f$;
  -- El valor de p_sql como p_uid parado en p_suc (sin atajar errores).
  -- El valor de p_sql como p_uid parado en p_suc, o 'ERR ' con el SQLSTATE y el mensaje.
  CREATE OR REPLACE FUNCTION pg_temp.rv(p_uid uuid, p_suc bigint, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM pg_temp.como(p_uid, p_suc);
    BEGIN
      EXECUTE p_sql INTO v;
    EXCEPTION WHEN OTHERS THEN
      v := 'ERR ' || SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL, NULL);
    RETURN v;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.v(p_uid uuid, p_suc bigint, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE r text;
  BEGIN
    PERFORM pg_temp.como(p_uid, p_suc);
    EXECUTE p_sql INTO r;
    PERFORM pg_temp.como(NULL, NULL);
    RETURN r;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.ruta(p_chofer uuid, p_pedidos bigint[], p_f date) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.aplicar_orden_ruta(%L::uuid, %L::jsonb, NULL, NULL, NULL, %L::date)',
                  p_chofer,
                  (SELECT jsonb_agg(jsonb_build_object('pedido_id', x.id, 'orden_entrega', x.n) ORDER BY x.n)
                     FROM unnest(p_pedidos) WITH ORDINALITY AS x(id, n)),
                  p_f);
  $f$;
  -- Una ruta para aplicar_ordenes_rutas.
  CREATE OR REPLACE FUNCTION pg_temp.una(p_chofer uuid, p_pedidos bigint[]) RETURNS jsonb LANGUAGE sql AS $f$
    SELECT jsonb_build_object(
             'transportista_id', p_chofer,
             'pedidos', (SELECT jsonb_agg(jsonb_build_object('pedido_id', x.id, 'orden_entrega', x.n) ORDER BY x.n)
                           FROM unnest(p_pedidos) WITH ORDINALITY AS x(id, n)),
             'distancia', 1000, 'duracion', 600, 'polylines', NULL);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.rutas(p_rutas jsonb, p_f date, p_barridas jsonb) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.aplicar_ordenes_rutas(%L::jsonb, %L::date, %L::jsonb)::text', p_rutas, p_f, p_barridas);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.ruta_de(p_chofer uuid, p_f date) RETURNS bigint LANGUAGE sql AS $f$
    SELECT id FROM public.recorridos
     WHERE transportista_id = p_chofer AND fecha = p_f AND estado = 'en_curso' AND sucursal_id = 1
     ORDER BY id DESC LIMIT 1;
  $f$;
  -- Las paradas de una ruta: 'pedido:orden' en orden.
  CREATE OR REPLACE FUNCTION pg_temp.paradas(p_ruta bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT COALESCE(string_agg(pedido_id || ':' || orden_entrega, ',' ORDER BY orden_entrega), '-')
      FROM public.recorrido_pedidos WHERE recorrido_id = p_ruta AND estado_entrega <> 'reasignado';
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.comanda(p_obs text, p_clave uuid) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.crear_pedido_cambio_en_ruta(p_cliente_id => %s, p_producto_devuelto_id => %s, '
                  'p_cantidad_devuelta => 2, p_producto_entregado_id => %s, p_cantidad_entregada => 2, '
                  'p_observaciones => %L, p_motivo => %L%s)::text',
                  current_setting('ensayo_rca.cli'), current_setting('ensayo_rca.dev'),
                  current_setting('ensayo_rca.ent'), p_obs, 'erroneo',
                  CASE WHEN p_clave IS NULL THEN '' ELSE format(', p_clave => %L::uuid', p_clave) END);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.completar(p_pedido bigint, p_chofer uuid, p_f date) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.completar_cambio_de_parada(p_pedido_id => %s, p_transportista_id => %L::uuid, p_fecha => %L::date)',
                  p_pedido, p_chofer, p_f);
  $f$;
  -- 'estado/aplicado/stock entregado/stock devuelto' de un canje.
  CREATE OR REPLACE FUNCTION pg_temp.foto(p_canje bigint) RETURNS text LANGUAGE sql AS $f$
    SELECT format('%s/%s/%s/%s',
                  (SELECT estado FROM public.pedidos WHERE id = p_canje),
                  CASE WHEN (SELECT aplicado_at FROM public.recorrido_cambios WHERE pedido_id = p_canje) IS NULL
                       THEN 'sin aplicar' ELSE 'aplicado' END,
                  (SELECT stock FROM public.productos WHERE id = current_setting('ensayo_rca.ent')::bigint),
                  (SELECT stock FROM public.productos WHERE id = current_setting('ensayo_rca.dev')::bigint));
  $f$;
  PERFORM set_config('ensayo_rca.cli', v_cli::text, true);
  PERFORM set_config('ensayo_rca.dev', v_dev::text, true);
  PERFORM set_config('ensayo_rca.ent', v_ent::text, true);
  PERFORM set_config('ensayo_rca.falla', '0', true);

  -- La falla del segundo paso: rechaza la entrega del pedido anotado. Se va con el ROLLBACK del
  -- final del ensayo.
  CREATE FUNCTION public._ensayo_rca_falla_entrega() RETURNS trigger LANGUAGE plpgsql AS $f$
  BEGIN
    IF NEW.estado = 'entregado' AND OLD.estado IS DISTINCT FROM 'entregado'
       AND NEW.id::text = current_setting('ensayo_rca.falla', true) THEN
      RAISE EXCEPTION 'ensayo: la entrega del pedido % no llegó', NEW.id USING ERRCODE = 'ZZ0RC';
    END IF;
    IF NEW.id::text = current_setting('ensayo_rca.falla_ruta', true) THEN
      RAISE EXCEPTION 'ensayo: el pedido % no se deja asignar', NEW.id
        USING ERRCODE = COALESCE(NULLIF(current_setting('ensayo_rca.falla_codigo', true), ''), 'ZZ0RD');
    END IF;
    RETURN NEW;
  END $f$;
  CREATE TRIGGER aaa_ensayo_rca_falla_entrega BEFORE UPDATE ON public.pedidos
    FOR EACH ROW EXECUTE FUNCTION public._ensayo_rca_falla_entrega();

  -- Los canjes K0, K1, K2 y K3 salen en la ruta de B, como hoy: comanda y después la ruta.
  v_k0 := pg_temp.v(v_enc, 1, pg_temp.comanda(v_tag || ' K0', NULL))::bigint;
  v_k1 := pg_temp.v(v_enc, 1, pg_temp.comanda(v_tag || ' K1', NULL))::bigint;
  v_k2 := pg_temp.v(v_enc, 1, pg_temp.comanda(v_tag || ' K2', NULL))::bigint;
  v_k3 := pg_temp.v(v_enc, 1, pg_temp.comanda(v_tag || ' K3', NULL))::bigint;
  v_rb := pg_temp.v(v_enc, 1, pg_temp.ruta(v_b, ARRAY[v_k0, v_k1, v_k2, v_k3], v_hoy))::bigint;

  -- ------------------------------------------------------------------- M0 ---
  PERFORM set_config('ensayo_rca.falla', v_k0::text, true);
  SELECT stock INTO v_st0 FROM productos WHERE id = v_ent;
  v_txt := pg_temp.r(v_b, 1, format('SELECT public.aplicar_cambio_de_parada(%s, NULL, %L::date)', v_k0, v_hoy));
  IF v_txt <> 'PASA' THEN
    v_fallas := v_fallas || ('M0 · B no pudo aplicar el canje de su parada: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_b, 1, format('UPDATE public.pedidos SET estado = %L, fecha_entrega = %L::timestamptz WHERE id = %s',
                                    'entregado', v_hoy || 'T12:00:00-03:00', v_k0));
  IF v_txt !~ '^ZZ0RC ' OR pg_temp.foto(v_k0) <> format('asignado/aplicado/%s/%s', v_st0 - 2, 1002) THEN
    v_fallas := v_fallas || format('M0 · el control no muestra el estado a medias (entrega: %s; canje %s, stock antes %s)',
                                   v_txt, pg_temp.foto(v_k0), v_st0);
  END IF;
  PERFORM set_config('ensayo_rca.falla', '0', true);

  -- ------------------------------------------------------------------- C1 ---
  PERFORM set_config('ensayo_rca.falla', v_k1::text, true);
  v_txt := pg_temp.foto(v_k1);
  v_j1 := to_jsonb(pg_temp.r(v_b, 1, pg_temp.completar(v_k1, NULL, v_hoy)));
  IF v_j1 #>> '{}' !~ '^ZZ0RC ' OR pg_temp.foto(v_k1) <> v_txt THEN
    v_fallas := v_fallas || format('C1 · con la entrega rechazada, completar dejó %s (antes %s): %s',
                                   pg_temp.foto(v_k1), v_txt, v_j1 #>> '{}');
  END IF;
  PERFORM set_config('ensayo_rca.falla', '0', true);

  -- ------------------------------------------------------------------- C2 ---
  SELECT stock INTO v_st0 FROM productos WHERE id = v_ent;
  SELECT stock INTO v_sd0 FROM productos WHERE id = v_dev;
  v_txt := pg_temp.r(v_b, 1, pg_temp.completar(v_k1, NULL, v_hoy));
  IF v_txt <> 'PASA' OR pg_temp.foto(v_k1) <> format('entregado/aplicado/%s/%s', v_st0 - 2, v_sd0 + 2)
     OR (SELECT estado_entrega FROM recorrido_pedidos WHERE recorrido_id = v_rb AND pedido_id = v_k1) <> 'entregado'
     OR ((SELECT fecha_entrega FROM pedidos WHERE id = v_k1) AT TIME ZONE 'America/Argentina/Buenos_Aires')::date <> v_hoy THEN
    v_fallas := v_fallas || format('C2 · completar dejó %s (se esperaba entregado/aplicado/%s/%s) y la parada en %s: %s',
                                   pg_temp.foto(v_k1), v_st0 - 2, v_sd0 + 2,
                                   (SELECT estado_entrega FROM recorrido_pedidos WHERE recorrido_id = v_rb AND pedido_id = v_k1),
                                   v_txt);
  END IF;
  v_txt := pg_temp.r(v_b, 1, pg_temp.completar(v_k1, NULL, v_hoy));
  IF v_txt <> 'PASA' OR pg_temp.foto(v_k1) <> format('entregado/aplicado/%s/%s', v_st0 - 2, v_sd0 + 2)
     OR (SELECT count(*) FROM cambios_productos WHERE cliente_id = v_cli) <> 2 THEN  -- K0 (M0) y K1
    v_fallas := v_fallas || format('C2 · completar dos veces no dio lo mismo: %s, %s canjes del cliente: %s',
                                   pg_temp.foto(v_k1), (SELECT count(*) FROM cambios_productos WHERE cliente_id = v_cli), v_txt);
  END IF;

  -- ------------------------------------------------------------------- C3 ---
  SELECT stock INTO v_st0 FROM productos WHERE id = v_ent;
  v_txt := pg_temp.r(v_b, 1, pg_temp.completar(v_k0, NULL, v_hoy));
  IF v_txt <> 'PASA' OR pg_temp.foto(v_k0) <> format('entregado/aplicado/%s/%s', v_st0, v_sd0 + 2) THEN
    v_fallas := v_fallas || format('C3 · el canje a medias de M0 quedó %s (se esperaba entregado sin mover el stock, %s): %s',
                                   pg_temp.foto(v_k0), v_st0, v_txt);
  END IF;

  -- ------------------------------------------------------------------- C4 ---
  v_txt := pg_temp.foto(v_k2);
  v_j1 := to_jsonb(pg_temp.r(v_a, 1, pg_temp.completar(v_k2, NULL, v_hoy)));
  IF v_j1 #>> '{}' !~ 'No autorizado' OR pg_temp.foto(v_k2) <> v_txt THEN
    v_fallas := v_fallas || format('C4 · A completó el canje de B o no se rechazó bien: %s (%s → %s)',
                                   v_j1 #>> '{}', v_txt, pg_temp.foto(v_k2));
  END IF;

  -- ------------------------------------------------------------------- C5 ---
  v_txt := pg_temp.foto(v_k3);
  v_j1 := to_jsonb(pg_temp.r(v_b, 1, pg_temp.completar(v_k3, NULL, v_hoy - 400)));
  IF v_j1 #>> '{}' !~ '^22023 ' OR pg_temp.foto(v_k3) <> v_txt THEN
    v_fallas := v_fallas || format('C5 · B completó el canje con la fecha de hace 400 días o no se rechazó bien: %s (%s → %s)',
                                   v_j1 #>> '{}', v_txt, pg_temp.foto(v_k3));
  END IF;

  -- ------------------------------------------------------------------- C6 ---
  -- La oficina completa un canje sin chofer (sin ruta) que se retira en el depósito.
  v_id := pg_temp.v(v_enc, 1, pg_temp.comanda(v_tag || ' K6', NULL))::bigint;
  v_txt := pg_temp.r(v_enc, 1, format('SELECT public.completar_cambio_de_parada(p_pedido_id => %s, p_fecha => %L::date, p_retiro_deposito => true)',
                                      v_id, v_hoy));
  IF v_txt <> 'PASA' OR pg_temp.foto(v_id) !~ '^entregado/aplicado/'
     OR NOT (SELECT retiro_deposito FROM pedidos WHERE id = v_id)
     OR (SELECT transportista_id FROM pedidos WHERE id = v_id) IS NOT NULL THEN
    v_fallas := v_fallas || format('C6 · el retiro en el depósito dejó %s (retiro %s, chofer %s): %s', pg_temp.foto(v_id),
                                   (SELECT retiro_deposito FROM pedidos WHERE id = v_id),
                                   (SELECT transportista_id FROM pedidos WHERE id = v_id), v_txt);
  END IF;

  -- ------------------------------------------------------------------- C7 ---
  -- La oficina completa un canje sin chofer eligiendo a A: sale a nombre de A.
  v_id := pg_temp.v(v_enc, 1, pg_temp.comanda(v_tag || ' K7', NULL))::bigint;
  v_txt := pg_temp.r(v_enc, 1, pg_temp.completar(v_id, v_a, v_hoy));
  IF v_txt <> 'PASA' OR pg_temp.foto(v_id) !~ '^entregado/aplicado/'
     OR (SELECT transportista_id FROM pedidos WHERE id = v_id) IS DISTINCT FROM v_a THEN
    v_fallas := v_fallas || format('C7 · con el chofer elegido quedó %s a nombre de %s: %s', pg_temp.foto(v_id),
                                   (SELECT transportista_id FROM pedidos WHERE id = v_id), v_txt);
  END IF;

  -- ------------------------------------------------------------------- C8 ---
  -- K3 (de B) queda a medias con el camino de antes; la oficina lo completa eligiendo a A: se
  -- rechaza (40001) y no se lo reasigna.
  PERFORM set_config('ensayo_rca.falla', v_k3::text, true);
  PERFORM pg_temp.r(v_b, 1, format('SELECT public.aplicar_cambio_de_parada(%s, NULL, %L::date)', v_k3, v_hoy));
  PERFORM pg_temp.r(v_b, 1, format('UPDATE public.pedidos SET estado = %L, fecha_entrega = %L::timestamptz WHERE id = %s',
                                   'entregado', v_hoy || 'T12:00:00-03:00', v_k3));
  PERFORM set_config('ensayo_rca.falla', '0', true);
  v_txt := pg_temp.foto(v_k3);
  v_j1 := to_jsonb(pg_temp.r(v_enc, 1, pg_temp.completar(v_k3, v_a, v_hoy)));
  IF v_txt !~ '^asignado/aplicado/' OR v_j1 #>> '{}' !~ '^40001 ' OR pg_temp.foto(v_k3) <> v_txt
     OR (SELECT transportista_id FROM pedidos WHERE id = v_k3) IS DISTINCT FROM v_b THEN
    v_fallas := v_fallas || format('C8 · el canje a medias de B completado a nombre de A: %s (%s → %s, chofer %s)',
                                   v_j1 #>> '{}', v_txt, pg_temp.foto(v_k3),
                                   (SELECT transportista_id FROM pedidos WHERE id = v_k3));
  END IF;

  -- ------------------------------------------------------------------- K1 ---
  v_id := pg_temp.v(v_enc, 1, pg_temp.comanda(v_tag || ' clave', v_clave))::bigint;
  v_n := pg_temp.v(v_enc, 1, pg_temp.comanda(v_tag || ' clave', v_clave))::bigint;
  IF v_n IS DISTINCT FROM v_id
     OR (SELECT count(*) FROM recorrido_cambios WHERE observaciones = v_tag || ' clave') <> 1 THEN
    v_fallas := v_fallas || format('K1 · la misma clave dio %s y %s (%s comandas)', v_id, v_n,
                                   (SELECT count(*) FROM recorrido_cambios WHERE observaciones = v_tag || ' clave'));
  END IF;
  v_txt := pg_temp.r(v_enc, 1, pg_temp.comanda(v_tag || ' otra cosa', v_clave));
  IF v_txt !~ '^22023 ' THEN
    v_fallas := v_fallas || ('K1 · la misma clave con otro contenido no se rechazó: ' || v_txt);
  END IF;
  PERFORM pg_temp.v(v_enc, 1, pg_temp.comanda(v_tag || ' sin clave', NULL));
  PERFORM pg_temp.v(v_enc, 1, pg_temp.comanda(v_tag || ' sin clave', NULL));
  IF (SELECT count(*) FROM recorrido_cambios WHERE observaciones = v_tag || ' sin clave') <> 2 THEN
    v_fallas := v_fallas || 'K1 · sin clave no se crearon dos comandas'::text;
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
                                     AND proname = 'crear_pedido_cambio_en_ruta') <> 1 THEN
    v_fallas := v_fallas || 'K1 · crear_pedido_cambio_en_ruta tiene más de una firma (PGRST203)'::text;
  END IF;

  -- ------------------------------------------------------------------- R1 ---
  -- La base local de CI no tiene auth.users.banned_until: el sync de acceso (mig 206) se apaga
  -- sólo para esta baja, como en test-catalogo-clientes-tanda6-1603.sql. Lo que mira la RPC
  -- es perfiles.activo, no el ban.
  ALTER TABLE public.perfiles DISABLE TRIGGER trg_perfiles_sync_acceso_auth;
  UPDATE perfiles SET activo = false WHERE id = v_j;
  ALTER TABLE public.perfiles ENABLE TRIGGER trg_perfiles_sync_acceso_auth;
  v_txt := pg_temp.rv(v_enc, 1, pg_temp.rutas(
             jsonb_build_array(pg_temp.una(v_a, v_p[1:2]), pg_temp.una(v_j, v_p[3:3]), pg_temp.una(v_c, v_p[4:4])),
             v_hoy, NULL));
  v_ra := pg_temp.ruta_de(v_a, v_hoy);
  v_rc := pg_temp.ruta_de(v_c, v_hoy);
  IF v_txt ~ '^ERR '
     OR jsonb_array_length(v_txt::jsonb->'recorridos') <> 2
     OR jsonb_array_length(v_txt::jsonb->'fallidas') <> 1
     OR v_txt::jsonb->'fallidas'->0->>'transportista_id' IS DISTINCT FROM v_j::text
     OR v_txt::jsonb->'fallidas'->0->>'nombre' IS DISTINCT FROM (v_tag || ' J')
     OR v_txt::jsonb->'fallidas'->0->>'codigo' IS DISTINCT FROM '42501'
     OR pg_temp.paradas(v_ra) IS DISTINCT FROM format('%s:1,%s:2', v_p[1], v_p[2])
     OR pg_temp.paradas(v_rc) IS DISTINCT FROM format('%s:1', v_p[4])
     OR pg_temp.ruta_de(v_j, v_hoy) IS NOT NULL
     OR (SELECT estado FROM pedidos WHERE id = v_p[3]) <> 'pendiente'
     OR EXISTS (SELECT 1 FROM recorrido_pedidos WHERE pedido_id = v_p[3]) THEN
    v_fallas := v_fallas || format('R1 · con J desactivado no quedaron A y C armadas y J avisado: A %s, C %s, respuesta %s',
                                   pg_temp.paradas(v_ra), pg_temp.paradas(v_rc), v_txt);
  END IF;

  -- ------------------------------------------------------------------ R1b ---
  -- La ruta de C pasa de [P4] a [P6] y P6 no se deja asignar: A cambia de orden, C queda como
  -- estaba. Sacarle P4 a C (volver a preparación, borrar la parada, anotar el historial) se hace
  -- antes de fallar, y tiene que deshacerse.
  SELECT count(*) INTO v_hist FROM pedido_historial WHERE pedido_id = v_p[4];
  PERFORM set_config('ensayo_rca.falla_ruta', v_p[6]::text, true);
  PERFORM set_config('ensayo_rca.falla_codigo', 'ZZ0RD', true);
  v_txt := pg_temp.rv(v_enc, 1, pg_temp.rutas(
             jsonb_build_array(pg_temp.una(v_a, ARRAY[v_p[2], v_p[1]]), pg_temp.una(v_c, ARRAY[v_p[6]])),
             v_hoy, jsonb_build_array(jsonb_build_object('pedido_id', v_p[6], 'barrida', 2))));
  PERFORM set_config('ensayo_rca.falla_ruta', '0', true);
  IF v_txt ~ '^ERR '
     OR jsonb_array_length(v_txt::jsonb->'recorridos') <> 1
     OR v_txt::jsonb->'recorridos'->0->>'transportista_id' IS DISTINCT FROM v_a::text
     OR jsonb_array_length(v_txt::jsonb->'fallidas') <> 1
     OR v_txt::jsonb->'fallidas'->0->>'transportista_id' IS DISTINCT FROM v_c::text
     OR v_txt::jsonb->'fallidas'->0->>'codigo' IS DISTINCT FROM 'ZZ0RD'
     OR v_txt::jsonb->'fallidas'->0->>'nombre' IS DISTINCT FROM (v_tag || ' C')
     OR pg_temp.paradas(v_ra) IS DISTINCT FROM format('%s:1,%s:2', v_p[2], v_p[1])
     OR pg_temp.paradas(v_rc) IS DISTINCT FROM format('%s:1', v_p[4])
     OR (SELECT transportista_id FROM pedidos WHERE id = v_p[4]) IS DISTINCT FROM v_c
     OR (SELECT estado FROM pedidos WHERE id = v_p[4]) <> 'asignado'
     OR (SELECT count(*) FROM pedido_historial WHERE pedido_id = v_p[4]) <> v_hist
     OR (SELECT estado FROM pedidos WHERE id = v_p[6]) <> 'pendiente'
     OR (SELECT transportista_id FROM pedidos WHERE id = v_p[6]) IS NOT NULL
     OR EXISTS (SELECT 1 FROM recorrido_pedidos WHERE pedido_id = v_p[6]) THEN
    v_fallas := v_fallas || format('R1b · la ruta rechazada de C dejó algo o se llevó la de A: A %s, C %s, P6 %s, respuesta %s',
                                   pg_temp.paradas(v_ra), pg_temp.paradas(v_rc),
                                   (SELECT estado || '/' || COALESCE(transportista_id::text, '-') FROM pedidos WHERE id = v_p[6]), v_txt);
  END IF;

  -- ------------------------------------------------------------------ R1c ---
  -- Un 40001 en la ruta de C: corta todo, también A, que vuelve a pedir el orden de R1.
  PERFORM set_config('ensayo_rca.falla_ruta', v_p[6]::text, true);
  PERFORM set_config('ensayo_rca.falla_codigo', '40001', true);
  v_txt := pg_temp.rv(v_enc, 1, pg_temp.rutas(
             jsonb_build_array(pg_temp.una(v_a, v_p[1:2]), pg_temp.una(v_c, ARRAY[v_p[4], v_p[6]])),
             v_hoy, NULL));
  PERFORM set_config('ensayo_rca.falla_ruta', '0', true);
  PERFORM set_config('ensayo_rca.falla_codigo', '', true);
  IF v_txt !~ '^ERR 40001 '
     OR pg_temp.paradas(v_ra) IS DISTINCT FROM format('%s:1,%s:2', v_p[2], v_p[1])
     OR pg_temp.paradas(v_rc) IS DISTINCT FROM format('%s:1', v_p[4]) THEN
    v_fallas := v_fallas || format('R1c · un 40001 no cortó el armado entero: A %s, C %s, respuesta %s',
                                   pg_temp.paradas(v_ra), pg_temp.paradas(v_rc), v_txt);
  END IF;

  -- ------------------------------------------------------------------- R2 ---
  v_txt := pg_temp.r(v_enc, 1, pg_temp.rutas(
             jsonb_build_array(pg_temp.una(v_a, ARRAY[v_p[2], v_p[1], v_p[3]]), pg_temp.una(v_c, v_p[4:5])),
             v_hoy,
             jsonb_build_array(jsonb_build_object('pedido_id', v_p[1], 'barrida', 2),
                               jsonb_build_object('pedido_id', v_p[5], 'barrida', 3))));
  v_ra := pg_temp.ruta_de(v_a, v_hoy);
  v_rc := pg_temp.ruta_de(v_c, v_hoy);
  IF v_txt <> 'PASA' OR v_ra IS NULL
     OR pg_temp.paradas(v_ra) <> format('%s:1,%s:2,%s:3', v_p[2], v_p[1], v_p[3])
     OR pg_temp.paradas(v_rc) <> format('%s:1,%s:2', v_p[4], v_p[5])
     OR (SELECT count(*) FROM pedidos WHERE id = ANY(v_p[1:3]) AND estado = 'asignado' AND transportista_id = v_a) <> 3
     OR (SELECT barrida FROM recorrido_pedidos WHERE recorrido_id = v_ra AND pedido_id = v_p[1]) IS DISTINCT FROM 2::smallint
     OR (SELECT barrida FROM recorrido_pedidos WHERE recorrido_id = v_rc AND pedido_id = v_p[5]) IS DISTINCT FROM 3::smallint THEN
    v_fallas := v_fallas || format('R2 · las dos rutas no quedaron como se armaron: A %s (%s), C %s (%s): %s',
                                   v_ra, pg_temp.paradas(v_ra), v_rc, pg_temp.paradas(v_rc), v_txt);
  END IF;

  -- ------------------------------------------------------------------- R3 ---
  -- P3 pasa de A a C, y una barrida que no se entiende ('x'): la ruta se guarda igual.
  v_txt := pg_temp.r(v_enc, 1, pg_temp.rutas(
             jsonb_build_array(pg_temp.una(v_a, v_p[1:2]), pg_temp.una(v_c, ARRAY[v_p[4], v_p[5], v_p[3]])),
             v_hoy,
             jsonb_build_array(jsonb_build_object('pedido_id', v_p[3], 'barrida', 'x'))));
  IF v_txt <> 'PASA'
     OR pg_temp.paradas(v_ra) <> format('%s:1,%s:2', v_p[1], v_p[2])
     OR pg_temp.paradas(v_rc) <> format('%s:1,%s:2,%s:3', v_p[4], v_p[5], v_p[3])
     OR (SELECT transportista_id FROM pedidos WHERE id = v_p[3]) IS DISTINCT FROM v_c THEN
    v_fallas := v_fallas || format('R3 · P3 no pasó de A a C o la barrida rota frenó la ruta: A %s, C %s: %s',
                                   pg_temp.paradas(v_ra), pg_temp.paradas(v_rc), v_txt);
  END IF;

  -- ------------------------------------------------------------------- R4 ---
  v_txt := pg_temp.r(v_pv, 1, pg_temp.rutas(jsonb_build_array(pg_temp.una(v_a, v_p[6:6])), v_hoy, NULL));
  IF v_txt !~ '^42501 ' THEN
    v_fallas := v_fallas || ('R4 · un preventista armó una ruta: ' || v_txt);
  END IF;
  v_txt := pg_temp.r(v_enc, 1, pg_temp.rutas('[]'::jsonb, v_hoy, NULL));
  IF v_txt = 'PASA' THEN
    v_fallas := v_fallas || 'R4 · una lista de rutas vacía no se rechazó'::text;
  END IF;

  -- ------------------------------------------------------------------- K2 ---
  IF NOT EXISTS (SELECT 1 FROM pedidos WHERE id = v_id)
     OR (SELECT estado FROM pedidos WHERE id = v_id) <> 'pendiente'
     OR (SELECT transportista_id FROM pedidos WHERE id = v_id) IS NOT NULL
     OR EXISTS (SELECT 1 FROM recorrido_pedidos WHERE pedido_id = v_id)
     OR (SELECT aplicado_at FROM recorrido_cambios WHERE pedido_id = v_id) IS NOT NULL THEN
    v_fallas := v_fallas || format('K2 · la comanda %s que no entró en ninguna ruta no quedó pendiente y sin ruta: %s',
                                   v_id,
                                   (SELECT estado || '/' || COALESCE(transportista_id::text, '-') FROM pedidos WHERE id = v_id));
  END IF;

  -- ------------------------------------------------------------------ AUD ---
  SELECT string_agg(format('%s=%s', e->>'id', e->>'violaciones'), ', ')
    INTO v_txt
    FROM jsonb_array_elements(public.auditoria_integridad()->'checks') e
   WHERE e->>'id' IN ('RUTA-A', 'RUTA-B') AND (e->>'violaciones')::bigint <> 0;
  IF v_txt IS NOT NULL THEN
    v_fallas := v_fallas || ('AUD · ' || v_txt);
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · M0 C1 C2 C3 C4 C5 C6 C7 C8 K1 R1 R1b R1c R2 R3 R4 K2 AUD (hoy %s; rutas A %s, B %s, C %s)', v_hoy, v_ra, v_rb, v_rc);
 END;
END
$ensayo$;
