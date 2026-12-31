-- Ensayo de las migraciones chofer 1 a 6: el servidor de la pantalla del chofer («Terminar parada»). NO SE APLICA EN PRODUCCIÓN.
--
-- Arma sus propios datos en la sucursal 1 (y dos personas en la 2), corre cada caso en un bloque que se deshace y termina
-- siempre en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre la base de CI, sin datos. Lista cada
-- caso con lo que se esperaba y lo que dio. Usa el día argentino (_tablero_hoy()), nunca CURRENT_DATE.
--
-- Precio de todo: $ 100. Una boleta de 10 fardos son $ 1.000. Margen de redondeo: $ 70.
-- Gente: AD y A2 administradores, EN encargado, CH y C2 choferes, PV preventista, DE depósito, CB chofer desactivado,
-- todos de la sucursal 1; CX y AX, chofer y administrador de la sucursal 2.
--
--   0 · A quién le aparece la pantalla y qué le llega (0.11 a 0.20: aprobadas por el dueño el 30/12/2026; el resto salió al programar).
--   1 · La parada entera en un solo envío.   2 · Lo que no coincide queda para revisar.   3 · Anular un cobro completo.
--   4 · Corregir después de terminar.        5 · Cerrar la caja sin noticias del teléfono.  6 · El cobro del lunes que
--   llega el martes. (1 a 6: las pruebas que aprobó el dueño el 30/12/2026. 2.03, 2.04 y 4.10
--   esperan lo aprobado, pero se arman distinto: la boleta de otro reparto la carga un administrador, porque un encargado no
--   puede ponerle a un chofer una boleta que llevó otro; y la 4.10 lee la caja en una sentencia aparte.)
--   5.16 a 5.29 · La parada que el sistema no aceptó (aprobadas el 31/12/2026); 5.30 a 5.40 salieron al programar y al revisar.
--   7 y 8 · Bordes de las correcciones y del cierre que salieron al programar, y lo que encontró la revisión independiente
--   (7.18 en adelante). 8.11 a 8.17 son también de aceptación: cerrar con una corrección de plata sin resolver (30/12/2026).
--   9 · Qué movimientos toman la caja.
--
-- Dos personas a la vez no se ven desde acá: scripts/concurrencia/chofer-cruces.sh.
\set ON_ERROR_STOP on
\set QUIET on
BEGIN;
SET client_min_messages = notice;

CREATE TEMP TABLE gente (k text PRIMARY KEY, id uuid NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE cosas (k text PRIMARY KEY, id bigint NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE casos (n text PRIMARY KEY, titulo text NOT NULL) ON COMMIT DROP;
CREATE TEMP TABLE salida (n text PRIMARY KEY, estado text NOT NULL, detalle text) ON COMMIT DROP;

CREATE FUNCTION pg_temp.u(p text) RETURNS uuid LANGUAGE sql AS $f$ SELECT id FROM pg_temp.gente WHERE k = p $f$;
CREATE FUNCTION pg_temp.x(p text) RETURNS bigint LANGUAGE sql AS $f$ SELECT id FROM pg_temp.cosas WHERE k = p $f$;
CREATE FUNCTION pg_temp.hoy() RETURNS date LANGUAGE sql AS $f$ SELECT public._tablero_hoy() $f$;
-- La hora de la puerta: las 15 de hace p_dias días (hoy, ahora mismo).
CREATE FUNCTION pg_temp.hora(p_dias int) RETURNS timestamptz LANGUAGE sql AS $f$
  SELECT CASE WHEN p_dias = 0 THEN now()
              ELSE ((pg_temp.hoy() - p_dias) + time '15:00') AT TIME ZONE 'America/Argentina/Buenos_Aires' END $f$;

-- ------------------------------------------------------------------ comprobaciones -
-- Devuelven '' si está bien, o qué se esperaba y qué dio.
CREATE FUNCTION pg_temp.n(p_que text, p_esp numeric, p_dio numeric) RETURNS text LANGUAGE sql AS $f$
  SELECT CASE WHEN p_esp IS NOT DISTINCT FROM p_dio THEN ''
              ELSE format(' · %s: tenía que ser %s y es %s', p_que, trim_scale(p_esp), COALESCE(trim_scale(p_dio)::text, 'nada')) END $f$;
CREATE FUNCTION pg_temp.t(p_que text, p_esp text, p_dio text) RETURNS text LANGUAGE sql AS $f$
  SELECT CASE WHEN p_esp IS NOT DISTINCT FROM p_dio THEN ''
              ELSE format(' · %s: tenía que ser «%s» y es «%s»', p_que, p_esp, COALESCE(p_dio, 'nada')) END $f$;
CREATE FUNCTION pg_temp.b(p_que text, p_ok boolean) RETURNS text LANGUAGE sql AS $f$
  SELECT CASE WHEN COALESCE(p_ok, false) THEN '' ELSE ' · no se cumple: ' || p_que END $f$;
-- Un rechazo con su motivo: p_como es una expresión sobre el mensaje.
-- Sin p_como, un rechazo del contrato nuevo tiene que ser suyo (dato inválido, sin permiso, no encontrado): un error
-- interno no cuenta como rechazo.
CREATE FUNCTION pg_temp.rechazo(p_que text, p_r jsonb, p_como text DEFAULT NULL) RETURNS text LANGUAGE sql AS $f$
  SELECT CASE WHEN p_r->>'error' IS NULL THEN ' · tenía que rechazarse y pasó: ' || p_que
              WHEN p_r->>'error' !~* COALESCE(p_como, '^(22023|42501|P0002)') THEN format(' · se rechazó por otra cosa (%s): %s', p_que, p_r->>'error')
              ELSE '' END $f$;
-- Alguien sin permiso.
CREATE FUNCTION pg_temp.no_puede(p_que text, p_r jsonb) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.rechazo(p_que, p_r, '^(42501|P0002)') $f$;
CREATE FUNCTION pg_temp.paso(p_que text, p_r jsonb) RETURNS text LANGUAGE sql AS $f$
  SELECT CASE WHEN p_r->>'error' IS NULL THEN '' ELSE format(' · tenía que pasar (%s) y se rechazó: %s', p_que, p_r->>'error') END $f$;

-- ------------------------------------------------------------------ llamar como una persona -
CREATE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  PERFORM set_config('request.jwt.claims', CASE WHEN p_uid IS NULL THEN ''
            ELSE json_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
  PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
  PERFORM set_config('request.headers', CASE WHEN p_suc IS NULL THEN ''
            ELSE json_build_object('x-sucursal-id', p_suc::text)::text END, true);
  IF p_uid IS NULL THEN EXECUTE 'RESET ROLE'; ELSE EXECUTE 'SET LOCAL ROLE authenticated'; END IF;
END $f$;
-- Corre p_sql (que devuelve un jsonb o un texto) como p_k. Lo que dio, o {"error": "<código> <mensaje>"}. Un
-- {success:false} también es un rechazo. Una función que no existe corta el caso: «no existe».
CREATE FUNCTION pg_temp.r(p_k text, p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v jsonb;
BEGIN
  PERFORM pg_temp.como(pg_temp.u(p_k), CASE WHEN p_k IN ('CX', 'AX') THEN 2 ELSE 1 END);
  BEGIN
    EXECUTE 'SELECT to_jsonb(q.v) FROM (' || p_sql || ') AS q(v)' INTO v;
    IF jsonb_typeof(v) = 'object' AND v->>'success' = 'false' THEN
      v := jsonb_build_object('error', COALESCE(v->>'codigo', '') || ' ' || COALESCE(v->>'error', ''));
    END IF;
  EXCEPTION
    WHEN undefined_function OR undefined_table OR undefined_column THEN
      PERFORM pg_temp.como(NULL, NULL);
      RAISE;
    WHEN OTHERS THEN
      v := jsonb_build_object('error', SQLSTATE || ' ' || SQLERRM);
  END;
  PERFORM pg_temp.como(NULL, NULL);
  RETURN COALESCE(v, '{}'::jsonb);
END $f$;
-- Un UPDATE/DELETE/INSERT por la app (REST): {"filas": n} o {"error": …}.
CREATE FUNCTION pg_temp.rest(p_k text, p_sql text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE v jsonb; v_n bigint;
BEGIN
  PERFORM pg_temp.como(pg_temp.u(p_k), CASE WHEN p_k IN ('CX', 'AX') THEN 2 ELSE 1 END);
  BEGIN
    EXECUTE p_sql;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v := jsonb_build_object('filas', v_n);
  EXCEPTION
    WHEN undefined_table THEN
      PERFORM pg_temp.como(NULL, NULL);
      RAISE;
    WHEN OTHERS THEN
      v := jsonb_build_object('error', SQLSTATE || ' ' || SQLERRM);
  END;
  PERFORM pg_temp.como(NULL, NULL);
  RETURN v;
END $f$;

-- ------------------------------------------------------------------ datos -
CREATE FUNCTION pg_temp.cliente() RETURNS bigint LANGUAGE sql AS $f$
  INSERT INTO public.clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
  VALUES ('ZZ prueba chofer', 'ZZ prueba chofer', 'Calle Prueba 1', 1) RETURNING id::bigint $f$;
-- La hoja de ruta de p_k de hace p_dias días (la crea si falta).
CREATE FUNCTION pg_temp.ruta(p_k text, p_dias int DEFAULT 0) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v bigint;
BEGIN
  SELECT id INTO v FROM public.recorridos WHERE transportista_id = pg_temp.u(p_k) AND fecha = pg_temp.hoy() - p_dias
     AND sucursal_id = 1 ORDER BY id LIMIT 1;
  IF v IS NULL THEN
    INSERT INTO public.recorridos (transportista_id, fecha, estado, sucursal_id)
    VALUES (pg_temp.u(p_k), pg_temp.hoy() - p_dias, 'en_curso', 1) RETURNING id INTO v;
  END IF;
  RETURN v;
END $f$;
-- Una boleta de p_cant fardos a $ 100 (con p_regalo unidades de regalo de la promo 10+1), cargada hace p_dias
-- días, asignada a p_k y en su hoja de ruta de ese día.
CREATE FUNCTION pg_temp.boleta(p_cli bigint, p_cant int, p_k text DEFAULT 'CH', p_dias int DEFAULT 0,
                               p_regalo int DEFAULT 0) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_j jsonb; v_id bigint; v_prod bigint := pg_temp.x(CASE WHEN p_regalo > 0 THEN 'fardo_promo' ELSE 'fardo' END);
BEGIN
  PERFORM pg_temp.como(pg_temp.u('AD'), 1);
  EXECUTE 'RESET ROLE';
  PERFORM set_config('app.omitir_minimo_pedido', '1', true);
  v_j := public.crear_pedido_completo(p_cli, p_cant * 100, pg_temp.u('AD'),
           jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', p_cant, 'precio_unitario', 100))
           || CASE WHEN p_regalo > 0 THEN jsonb_build_array(jsonb_build_object('producto_id', v_prod, 'cantidad', p_regalo,
                'precio_unitario', 0, 'es_bonificacion', true, 'promocion_id', pg_temp.x('promo'))) ELSE '[]'::jsonb END,
           'prueba chofer');
  PERFORM set_config('app.omitir_minimo_pedido', '', true);
  PERFORM pg_temp.como(NULL, NULL);
  IF NOT COALESCE((v_j->>'success')::boolean, false) THEN RAISE EXCEPTION 'no se armó la boleta: %', v_j; END IF;
  v_id := (v_j->>'pedido_id')::bigint;
  UPDATE public.pedidos SET estado = 'asignado', transportista_id = pg_temp.u(p_k), fecha = pg_temp.hoy() - p_dias,
         fecha_entrega_programada = pg_temp.hoy() - p_dias WHERE id = v_id;
  INSERT INTO public.recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id)
  SELECT pg_temp.ruta(p_k, p_dias), v_id, 1 + count(*), 1 FROM public.recorrido_pedidos WHERE recorrido_id = pg_temp.ruta(p_k, p_dias);
  RETURN v_id;
END $f$;
-- Una boleta vieja del cliente, que entregó C2 hace 3 días y quedó debiendo.
CREATE FUNCTION pg_temp.vieja(p_cli bigint, p_cant int) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v bigint := pg_temp.boleta(p_cli, p_cant, 'C2', 3);
BEGIN
  UPDATE public.pedidos SET estado = 'entregado', fecha_entrega = pg_temp.hora(3) WHERE id = v;
  RETURN v;
END $f$;
-- Entregada por p_k hace p_dias días y cobrada en efectivo ese día (para que ese día tenga algo que rendir).
CREATE FUNCTION pg_temp.cobrada(p_k text, p_cant int, p_dias int) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_cli bigint := pg_temp.cliente(); v bigint := pg_temp.boleta(v_cli, p_cant, p_k, p_dias);
BEGIN
  UPDATE public.pedidos SET estado = 'entregado', fecha_entrega = pg_temp.hora(p_dias) WHERE id = v;
  INSERT INTO public.pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, cobrado_por, sucursal_id)
  VALUES (v_cli, v, p_cant * 100, 'efectivo', pg_temp.hoy() - p_dias, pg_temp.u(p_k), pg_temp.u(p_k), 1);
  RETURN v;
END $f$;

-- ------------------------------------------------------------------ mirar -
CREATE FUNCTION pg_temp.estado(p bigint) RETURNS text LANGUAGE sql AS $f$ SELECT estado::text FROM public.pedidos WHERE id = p $f$;
CREATE FUNCTION pg_temp.total(p bigint) RETURNS numeric LANGUAGE sql AS $f$ SELECT total FROM public.pedidos WHERE id = p $f$;
CREATE FUNCTION pg_temp.pagado(p bigint) RETURNS numeric LANGUAGE sql AS $f$ SELECT COALESCE(monto_pagado, 0) FROM public.pedidos WHERE id = p $f$;
CREATE FUNCTION pg_temp.debe(p bigint) RETURNS numeric LANGUAGE sql AS $f$ SELECT total - COALESCE(monto_pagado, 0) FROM public.pedidos WHERE id = p $f$;
CREATE FUNCTION pg_temp.de(p bigint) RETURNS bigint LANGUAGE sql AS $f$ SELECT cliente_id::bigint FROM public.pedidos WHERE id = p $f$;
CREATE FUNCTION pg_temp.a_favor(p_cli bigint) RETURNS numeric LANGUAGE sql AS $f$
  SELECT COALESCE(sum(monto), 0) FROM public.pagos WHERE cliente_id = p_cli AND pedido_id IS NULL $f$;
CREATE FUNCTION pg_temp.caja(p_k text, p_dias int DEFAULT 0) RETURNS numeric LANGUAGE sql AS $f$
  SELECT public._rendicion_efectivo_a_entregar(1, pg_temp.u(p_k), pg_temp.hoy() - p_dias) $f$;
CREATE FUNCTION pg_temp.renglon(p bigint, p_regalo boolean DEFAULT false) RETURNS bigint LANGUAGE sql AS $f$
  SELECT id FROM public.pedido_items WHERE pedido_id = p AND COALESCE(es_bonificacion, false) = p_regalo ORDER BY id LIMIT 1 $f$;
CREATE FUNCTION pg_temp.stock(p_k text DEFAULT 'fardo') RETURNS numeric LANGUAGE sql AS $f$
  SELECT stock FROM public.productos WHERE id = pg_temp.x(p_k) $f$;
CREATE FUNCTION pg_temp.parada_ruta(p bigint) RETURNS text LANGUAGE sql AS $f$
  SELECT estado_entrega::text FROM public.recorrido_pedidos WHERE pedido_id = p ORDER BY id DESC LIMIT 1 $f$;
-- Los cobros (envíos de plata) que hay sobre un cliente.
CREATE FUNCTION pg_temp.cobros(p_cli bigint) RETURNS numeric LANGUAGE sql AS $f$
  SELECT count(DISTINCT COALESCE(cobro_id, -id)) FROM public.pagos WHERE cliente_id = p_cli $f$;
CREATE FUNCTION pg_temp.cobro_de(p bigint) RETURNS bigint LANGUAGE sql AS $f$
  SELECT max(cobro_id) FROM public.pagos WHERE pedido_id = p $f$;
-- Lo que hay a verificar por transferencia de un cliente (la plata viva).
CREATE FUNCTION pg_temp.a_verificar(p_cli bigint) RETURNS numeric LANGUAGE sql AS $f$
  SELECT COALESCE(sum(v.monto), 0) FROM public.transferencias_verificacion t
   CROSS JOIN LATERAL public._transferencia_pagos_vivos(t.id) v
   WHERE t.cliente_id = p_cli AND t.estado = 'a_verificar' $f$;
CREATE FUNCTION pg_temp.transf(p_cli bigint) RETURNS bigint LANGUAGE sql AS $f$
  SELECT max(id) FROM public.transferencias_verificacion WHERE cliente_id = p_cli $f$;
CREATE FUNCTION pg_temp.caja_estado(p_k text, p_dias int DEFAULT 0) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE((SELECT estado FROM public.rendiciones_control WHERE transportista_id = pg_temp.u(p_k)
                     AND fecha = pg_temp.hoy() - p_dias AND sucursal_id = 1), 'abierta') $f$;

-- ------------------------------------------------------------------ armar el envío de una parada -
CREATE FUNCTION pg_temp.ef(p numeric) RETURNS jsonb LANGUAGE sql AS $f$ SELECT jsonb_build_array(jsonb_build_object('forma_pago', 'efectivo', 'monto', p)) $f$;
CREATE FUNCTION pg_temp.tr(p numeric) RETURNS jsonb LANGUAGE sql AS $f$ SELECT jsonb_build_array(jsonb_build_object('forma_pago', 'transferencia', 'monto', p)) $f$;
CREATE FUNCTION pg_temp.pago(p_metodos jsonb, p_boletas bigint[] DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object('cobro', jsonb_strip_nulls(jsonb_build_object('tipo', 'pago', 'metodos', p_metodos, 'boletas', to_jsonb(p_boletas)))) $f$;
CREATE FUNCTION pg_temp.sin_pago(p_tipo text) RETURNS jsonb LANGUAGE sql AS $f$ SELECT jsonb_build_object('cobro', jsonb_build_object('tipo', p_tipo)) $f$;
CREATE FUNCTION pg_temp.menos(p_item bigint, p_cant int, p_motivo text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object('no_entregado', jsonb_build_array(jsonb_build_object('pedido_item_id', p_item, 'cantidad', p_cant, 'motivo', p_motivo))) $f$;
-- Lo que el teléfono tenía en pantalla: de esta boleta y de las que debía el cliente, el total, los renglones y los PAGOS
-- que ya estaban (cada uno por su número: comparar montos deja pasar un pago cambiado por otro). Lo arma el servidor
-- (mi_reparto) y el teléfono lo devuelve tal cual; acá se arma igual para que el caso corra también con lo de hoy.
CREATE FUNCTION pg_temp.visto(p_ped bigint) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object(
    'boletas', (SELECT jsonb_agg(jsonb_build_object('pedido_id', o.id, 'total', o.total, 'renglones',
                         (SELECT jsonb_agg(jsonb_build_object('id', i.id, 'cantidad', i.cantidad) ORDER BY i.id) FROM public.pedido_items i WHERE i.pedido_id = o.id)) ORDER BY o.id)
                  FROM public.pedidos o WHERE o.cliente_id = p.cliente_id AND o.sucursal_id = p.sucursal_id
                   AND (o.id = p.id OR (o.estado <> 'cancelado' AND o.total > COALESCE(o.monto_pagado, 0)))),
    'pagos', (SELECT COALESCE(jsonb_agg(g.id ORDER BY g.id), '[]') FROM public.pagos g
               WHERE g.cliente_id = p.cliente_id AND g.sucursal_id = p.sucursal_id
                 AND (g.cobrado_por = p.transportista_id OR g.pedido_id IN (SELECT o.id FROM public.pedidos o WHERE o.cliente_id = p.cliente_id
                        AND (o.id = p.id OR (o.estado <> 'cancelado' AND o.total > COALESCE(o.monto_pagado, 0)))))))
    FROM public.pedidos p WHERE p.id = p_ped $f$;
-- Lo que manda el teléfono al «Terminar parada» de p_ped: por defecto, entregado y queda debiendo.
CREATE FUNCTION pg_temp.envio(p_ped bigint, p_mas jsonb DEFAULT '{}', p_dias int DEFAULT 0) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object(
           'pedido_id', p.id,
           'recorrido_id', (SELECT max(rp.recorrido_id) FROM public.recorrido_pedidos rp WHERE rp.pedido_id = p.id),
           'terminada_at', to_jsonb(pg_temp.hora(p_dias)),
           'resultado', 'entregado',
           'cobro', jsonb_build_object('tipo', 'queda_debiendo'),
           'visto', pg_temp.visto(p.id)
         ) || p_mas
    FROM public.pedidos p WHERE p.id = p_ped $f$;

-- Lo que hace HOY el teléfono con esa misma parada: cada salvedad, el cobro y la entrega en envíos separados. Si
-- uno falla, se corta ahí y lo anterior ya quedó.
CREATE FUNCTION pg_temp.hoy_parada(p_k text, e jsonb, p_clave uuid) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE i jsonb; v jsonb; v_ped bigint := (e->>'pedido_id')::bigint; v_cli bigint := pg_temp.de((e->>'pedido_id')::bigint);
        v_m text; v_bol bigint[];
BEGIN
  FOR i IN SELECT * FROM jsonb_array_elements(COALESCE(e->'no_entregado', '[]')) LOOP
    v_m := CASE i->>'motivo' WHEN 'rechazo' THEN 'cliente_rechaza' WHEN 'roto' THEN 'producto_danado'
                             WHEN 'vencido' THEN 'producto_vencido' ELSE 'faltante_stock' END;
    v := pg_temp.r(p_k, format('SELECT public.registrar_salvedad(%s, %s, %s, %L, %L, NULL, %L, %L::uuid)', v_ped, i->>'pedido_item_id',
           i->>'cantidad', v_m, 'prueba chofer hoy', v_m = 'cliente_rechaza', md5(p_clave::text || (i->>'pedido_item_id'))::uuid));
    IF v ? 'error' THEN RETURN v; END IF;
  END LOOP;
  IF e->'cobro'->>'tipo' = 'pago' THEN
    v_bol := COALESCE((SELECT array_agg(b::bigint) FROM jsonb_array_elements_text(e->'cobro'->'boletas') b), ARRAY[v_ped]);
    v := pg_temp.r(p_k, format('SELECT public.cobrar_en_reparto(%s, %L::bigint[], %L::jsonb, public._tablero_hoy(), NULL, NULL, %L::uuid)',
           v_cli, v_bol, e->'cobro'->'metodos', p_clave));
    IF v ? 'error' THEN RETURN v; END IF;
  END IF;
  IF e->>'resultado' = 'no_entregado' THEN
    RETURN pg_temp.r(p_k, format('SELECT public.marcar_no_entregado(%s, %L, %L)', v_ped, e->>'motivo', e->>'nota'));
  END IF;
  v := pg_temp.rest(p_k, format('UPDATE public.pedidos SET estado = ''entregado'', fecha_entrega = now() WHERE id = %s', v_ped));
  IF v ? 'error' THEN RETURN v; END IF;
  IF (v->>'filas')::int = 0 THEN RETURN jsonb_build_object('error', 'P0002 no se marcó entregada'); END IF;
  RETURN jsonb_build_object('hoy', true);
END $f$;
-- «Terminar parada».
CREATE FUNCTION pg_temp.terminar(p_k text, e jsonb, p_clave uuid DEFAULT gen_random_uuid()) RETURNS jsonb LANGUAGE plpgsql AS $f$
BEGIN
  RETURN pg_temp.r(p_k, format('SELECT public.terminar_parada(%L::jsonb, %L::uuid)', e, p_clave));
END $f$;

-- ------------------------------------------------------------------ la oficina -
CREATE FUNCTION pg_temp.pendientes(p_k text DEFAULT 'AD') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.r(p_k, 'SELECT public.vuelta_del_reparto_pendientes()') $f$;
-- Los cobros para revisar de un cliente, según la oficina.
CREATE FUNCTION pg_temp.revisar(p_cli bigint, p_k text DEFAULT 'AD') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT COALESCE(jsonb_agg(x ORDER BY (x->>'id')::bigint), '[]') FROM jsonb_array_elements(COALESCE(pg_temp.pendientes(p_k)->'cobros_para_revisar', '[]')) x
   WHERE (x->>'cliente_id')::bigint = p_cli $f$;
-- Quien decide manda la huella de lo que tenía en pantalla (la da la lista). Sin p_huella, la de este momento.
CREATE FUNCTION pg_temp.huella(p_lista text, p_id bigint) RETURNS text LANGUAGE sql AS $f$
  SELECT x->>'huella' FROM jsonb_array_elements(COALESCE(pg_temp.pendientes()->p_lista, '[]')) x WHERE (x->>'id')::bigint = p_id $f$;
CREATE FUNCTION pg_temp.resolver(p_k text, p_id bigint, p_decision text, p_motivo text DEFAULT 'prueba: lo hablé con el chofer', p_huella text DEFAULT NULL) RETURNS jsonb
LANGUAGE sql AS $f$ SELECT pg_temp.r(p_k, format('SELECT public.resolver_cobro_para_revisar(%L::bigint, %L, %L, %L)', p_id, p_decision, p_motivo,
                                                 COALESCE(p_huella, pg_temp.huella('cobros_para_revisar', p_id)))) $f$;
-- La oficina carga un cobro sobre una boleta, a la caja de p_caja.
CREATE FUNCTION pg_temp.oficina(p_k text, p_ped bigint, p_metodos jsonb, p_caja text DEFAULT 'CH') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.r(p_k, format('SELECT public.registrar_pagos_pedido(%s, %L::jsonb, public._tablero_hoy(), NULL, NULL, %L::uuid, %L::uuid)',
                               p_ped, p_metodos, gen_random_uuid(), pg_temp.u(p_caja))) $f$;
-- Cobra por el camino de siempre (para armar cobros que después se anulan).
CREATE FUNCTION pg_temp.cobrar(p_k text, p_peds bigint[], p_metodos jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.r(p_k, format('SELECT public.cobrar_en_reparto(%s, %L::bigint[], %L::jsonb, public._tablero_hoy(), NULL, NULL, %L::uuid)',
                               pg_temp.de(p_peds[1]), p_peds, p_metodos, gen_random_uuid())) $f$;
-- Anular un cobro entero.
CREATE FUNCTION pg_temp.anular(p_k text, p_cobro bigint, p_motivo text DEFAULT 'prueba: cobro mal cargado') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.r(p_k, format('SELECT public.anular_cobro(%L::bigint, %L)', p_cobro, p_motivo)) $f$;
-- Cierra la caja de p_caja de hace p_dias días: por defecto cuenta justo lo que hay que entregar.
CREATE FUNCTION pg_temp.cerrar(p_k text, p_caja text, p_dias int DEFAULT 0, p_mas jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.r(p_k, format('SELECT public.confirmar_rendicion(%L::date, %L::uuid, ''confirmada'', %L::jsonb, ''prueba'')',
           pg_temp.hoy() - p_dias, pg_temp.u(p_caja),
           jsonb_build_object('vistos', '[]'::jsonb, 'efectivo_contado', pg_temp.caja(p_caja, p_dias)) || p_mas)) $f$;
CREATE FUNCTION pg_temp.cerrar_igual(p_k text, p_caja text, p_dias int DEFAULT 0) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.cerrar(p_k, p_caja, p_dias, '{"motivo_incompleta": "prueba: se rompió el teléfono"}') $f$;
CREATE FUNCTION pg_temp.reabrir(p_k text, p_caja text, p_dias int DEFAULT 0) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.r(p_k, format('SELECT public.desmarcar_rendicion_controlada(%L::date, %L::uuid, ''prueba: reabro'')', pg_temp.hoy() - p_dias, pg_temp.u(p_caja))) $f$;
-- Una parada ya terminada con la pantalla nueva (para lo que viene después: corregirla, cerrar la caja). Su número.
CREATE FUNCTION pg_temp.hecha(p_k text, e jsonb) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE j jsonb;
BEGIN
  j := pg_temp.r(p_k, format('SELECT public.terminar_parada(%L::jsonb, gen_random_uuid())', e));
  IF j ? 'error' THEN RAISE EXCEPTION 'no terminó la parada: %', j; END IF;
  RETURN (j->>'parada_id')::bigint;
END $f$;
-- La parada p_id como la ve su chofer.
CREATE FUNCTION pg_temp.mia(p_k text, p_id bigint, p_dias int DEFAULT 0) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT x FROM jsonb_array_elements(COALESCE(pg_temp.r(p_k, format('SELECT public.mi_reparto(%L::date)', pg_temp.hoy() - p_dias))->'paradas', '[]')) x
   WHERE (x->>'parada_id')::bigint = p_id $f$;
CREATE FUNCTION pg_temp.correcciones(p_id bigint, p_k text DEFAULT 'AD') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT COALESCE(jsonb_agg(x), '[]') FROM jsonb_array_elements(COALESCE(pg_temp.pendientes(p_k)->'correcciones', '[]')) x WHERE (x->>'parada_id')::bigint = p_id $f$;
CREATE FUNCTION pg_temp.en_hoja(p bigint) RETURNS int LANGUAGE sql AS $f$
  SELECT count(*)::int FROM jsonb_array_elements(COALESCE(pg_temp.pendientes('EN')->'cobros_en_hoja', '[]')) x WHERE (x->>'pedido_id')::bigint = p $f$;
-- La entrega que quedó sin aplicar de una boleta: si la oficina la ve, y qué hace con ella (aplicarla, o sacarla de la lista).
CREATE FUNCTION pg_temp.sin_aplicar(p bigint) RETURNS int LANGUAGE sql AS $f$
  SELECT count(*)::int FROM jsonb_array_elements(COALESCE(pg_temp.pendientes('EN')->'entregas_sin_aplicar', '[]')) x WHERE (x->>'pedido_id')::bigint = p $f$;
CREATE FUNCTION pg_temp.aplicar(p_k text, p_parada bigint, p_si boolean, p_motivo text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.r(p_k, format('SELECT public.resolver_parada_pendiente(%L::bigint, %L::boolean, %L)', p_parada, p_si, p_motivo)) $f$;
-- La oficina ya cargó p_oficina de la boleta y el chofer manda su cobro: devuelve el número del que queda para revisar.
CREATE FUNCTION pg_temp.arma_revisar(p bigint, p_oficina numeric DEFAULT 1000, p_metodos jsonb DEFAULT NULL) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE e jsonb := pg_temp.envio(p, pg_temp.pago(COALESCE(p_metodos, pg_temp.ef(1000)))); j jsonb;
BEGIN
  PERFORM pg_temp.oficina('EN', p, pg_temp.ef(p_oficina));
  j := pg_temp.r('CH', format('SELECT public.terminar_parada(%L::jsonb, gen_random_uuid())', e));
  IF j ? 'error' THEN RAISE EXCEPTION 'no terminó la parada: %', j; END IF;
  RETURN (j->'cobro'->>'revisar_id')::bigint;
END $f$;
CREATE FUNCTION pg_temp.contacto(p_k text, p_sin_mandar int DEFAULT 0) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.r(p_k, format('SELECT public.reparto_contacto(%s, ''prueba'')', p_sin_mandar)) $f$;
-- Pedido de corrección: la parada como fue de verdad (el mismo formato que el envío), o NULL si no era esa parada.
CREATE FUNCTION pg_temp.corregir(p_k text, p_parada bigint, p_motivo text, e jsonb, p_nota text DEFAULT NULL, p_clave uuid DEFAULT gen_random_uuid())
RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.r(p_k, format('SELECT public.pedir_correccion_parada(%L::bigint, %L, %L, %L::jsonb, %L::uuid)', p_parada, p_motivo, p_nota, e, p_clave)) $f$;
CREATE FUNCTION pg_temp.aceptar(p_k text, p_id bigint, p_si boolean DEFAULT true, p_motivo text DEFAULT NULL, p_huella text DEFAULT NULL) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.r(p_k, format('SELECT public.resolver_correccion_parada(%L::bigint, %L::boolean, %L, %L)', p_id, p_si, p_motivo,
                               COALESCE(p_huella, pg_temp.huella('correcciones', p_id)))) $f$;

-- ------------------------------------------------------------------ la gente y las cosas -
INSERT INTO gente SELECT k, gen_random_uuid() FROM unnest(ARRAY['AD','A2','AX','EN','CH','C2','PV','DE','CB','CX']) k;
INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
SELECT g.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'pch-' || g.id || '@ensayo.invalid',
       jsonb_build_object('rol', CASE g.k WHEN 'AD' THEN 'admin' WHEN 'A2' THEN 'admin' WHEN 'AX' THEN 'admin' WHEN 'EN' THEN 'encargado' WHEN 'PV' THEN 'preventista'
                                          WHEN 'DE' THEN 'deposito' ELSE 'transportista' END,
                          'sucursal_id', CASE WHEN g.k IN ('CX', 'AX') THEN 2 ELSE 1 END),
       jsonb_build_object('nombre', 'ZZ ' || g.k), now(), now()
  FROM gente g;
SET LOCAL session_replication_role = replica;   -- sin apagar triggers con ALTER TABLE, que traba otra corrida en paralelo
UPDATE public.perfiles SET activo = false WHERE id = pg_temp.u('CB');
SET LOCAL session_replication_role = origin;
INSERT INTO public.politicas_comerciales (sucursal_id, margen_redondeo_cobro) VALUES (1, 70)
ON CONFLICT (sucursal_id) DO UPDATE SET margen_redondeo_cobro = 70, dias_atras_fecha_pedido = 7;
WITH p AS (INSERT INTO public.productos (nombre, precio, stock, costo_promedio, sucursal_id)
           VALUES ('ZZ fardo', 100, 10000, 60, 1), ('ZZ fardo con promo', 100, 10000, 60, 1) RETURNING id, nombre)
INSERT INTO cosas SELECT CASE nombre WHEN 'ZZ fardo' THEN 'fardo' ELSE 'fardo_promo' END, id FROM p;
WITH p AS (INSERT INTO public.promociones (nombre, tipo, fecha_inicio, sucursal_id, regalo_mueve_stock, producto_regalo_id)
           VALUES ('ZZ 10+1', 'bonificacion', pg_temp.hoy() - 30, 1, true, pg_temp.x('fardo_promo')) RETURNING id)
INSERT INTO cosas SELECT 'promo', id FROM p;
INSERT INTO public.promocion_reglas (promocion_id, clave, valor, sucursal_id)
VALUES (pg_temp.x('promo'), 'cantidad_compra', 10, 1), (pg_temp.x('promo'), 'cantidad_bonificacion', 1, 1);
INSERT INTO public.promocion_productos (promocion_id, producto_id, sucursal_id) VALUES (pg_temp.x('promo'), pg_temp.x('fardo_promo'), 1);

-- ================================================================== 0 · A quién le aparece la pantalla y qué le llega =
INSERT INTO casos VALUES
 ('0.11', 'de entrada, ningún chofer tiene la pantalla nueva'),
 ('0.12', 'el administrador se la enciende a uno: ése la ve y los demás no'),
 ('0.13', 'se apaga igual que se enciende, y no borra lo que ya terminó'),
 ('0.14', 'sólo un administrador la enciende'),
 ('0.15', 'sólo se le enciende a quien reparte en esa sucursal y está activo'),
 ('0.16', 'cada sucursal enciende los suyos'),
 ('0.17', 'quiénes la tienen lo leen el administrador y el encargado, nadie más'),
 ('0.18', 'la ruta llega con todo para la puerta: dirección, productos, cantidades y precios, sin costos'),
 ('0.19', 'una parada que no se pudo entregar sigue diciendo qué llevaba'),
 ('0.20', 'la ruta dice hasta cuánto se redondea en esa sucursal');
CREATE FUNCTION pg_temp.encender(p_k text, p_quienes uuid[]) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.r(p_k, format('SELECT to_jsonb(public.actualizar_choferes_pantalla_nueva(%L::uuid[]))', p_quienes)) $f$;
CREATE FUNCTION pg_temp.la_tiene(p_k text) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(pg_temp.r(p_k, 'SELECT public.mi_reparto()')->>'pantalla_nueva', 'no lo dice') $f$;
CREATE FUNCTION pg_temp.en_mi_ruta(p_k text, p bigint) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT x FROM jsonb_array_elements(pg_temp.r(p_k, 'SELECT public.mi_reparto()')->'paradas') x WHERE (x->>'pedido_id')::bigint = p $f$;
CREATE FUNCTION pg_temp.c0_11() RETURNS text LANGUAGE sql AS $f$ SELECT pg_temp.t('CH', 'false', pg_temp.la_tiene('CH')) || pg_temp.t('C2', 'false', pg_temp.la_tiene('C2')) $f$;
CREATE FUNCTION pg_temp.c0_12() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE j jsonb := pg_temp.encender('AD', ARRAY[pg_temp.u('CH')]);
BEGIN RETURN pg_temp.paso('encenderla', j) || pg_temp.t('CH', 'true', pg_temp.la_tiene('CH')) || pg_temp.t('C2', 'false', pg_temp.la_tiene('C2')); END $f$;
CREATE FUNCTION pg_temp.c0_13() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); j jsonb; v text;
BEGIN
  v := pg_temp.paso('encenderla', pg_temp.encender('AD', ARRAY[pg_temp.u('CH')]));
  PERFORM pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))));
  v := v || pg_temp.paso('apagarla', pg_temp.encender('AD', '{}'));
  RETURN v || pg_temp.t('CH', 'false', pg_temp.la_tiene('CH')) || pg_temp.n('lo cobrado', 1000, pg_temp.pagado(p)) || pg_temp.t('la parada', 'entregado', pg_temp.en_mi_ruta('CH', p)->>'resultado');
END $f$;
CREATE FUNCTION pg_temp.c0_14() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE k text; v text := '';
BEGIN
  FOREACH k IN ARRAY ARRAY['EN', 'CH', 'PV', 'DE'] LOOP v := v || pg_temp.no_puede(k, pg_temp.encender(k, ARRAY[pg_temp.u('CH')])); END LOOP;
  RETURN v || pg_temp.t('CH', 'false', pg_temp.la_tiene('CH'));
END $f$;
CREATE FUNCTION pg_temp.c0_15() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE k text; v text := '';
BEGIN
  FOREACH k IN ARRAY ARRAY['CX', 'CB', 'PV'] LOOP v := v || pg_temp.rechazo(k, pg_temp.encender('AD', ARRAY[pg_temp.u('CH'), pg_temp.u(k)]), '^22023'); END LOOP;
  RETURN v || pg_temp.t('y no quedó a medias', 'false', pg_temp.la_tiene('CH'));
END $f$;
CREATE FUNCTION pg_temp.c0_16() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text;
BEGIN
  v := pg_temp.paso('la 1', pg_temp.encender('AD', ARRAY[pg_temp.u('CH')])) || pg_temp.paso('la 2', pg_temp.encender('AX', ARRAY[pg_temp.u('CX')]));
  RETURN v || pg_temp.t('CH', 'true', pg_temp.la_tiene('CH')) || pg_temp.t('CX', 'true', pg_temp.la_tiene('CX'));
END $f$;
CREATE FUNCTION pg_temp.c0_17() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE k text; v text := pg_temp.paso('encenderla', pg_temp.encender('AD', ARRAY[pg_temp.u('CH')]));
BEGIN
  FOREACH k IN ARRAY ARRAY['AD', 'EN'] LOOP
    v := v || pg_temp.t(k, pg_temp.u('CH')::text, pg_temp.r(k, 'SELECT to_jsonb(p.choferes_pantalla_nueva) FROM public.politica_comercial_reservada() p')->>0);
  END LOOP;
  FOREACH k IN ARRAY ARRAY['CH', 'PV', 'EN'] LOOP
    v := v || pg_temp.no_puede(k || ' por la tabla', pg_temp.rest(k, 'SELECT choferes_pantalla_nueva FROM public.politicas_comerciales'));
  END LOOP;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.c0_18() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'CH', 0, 1); x jsonb := pg_temp.en_mi_ruta('CH', p); d jsonb := x->'detalle'; v text;
BEGIN
  v := pg_temp.t('dirección', 'Calle Prueba 1', d->>'direccion') || pg_temp.n('total', 1000, (d->>'total')::numeric) || pg_temp.n('pagado', 0, (d->>'pagado')::numeric)
    || pg_temp.n('renglones', 2, jsonb_array_length(d->'renglones')) || pg_temp.t('canal', 'app', d->>'canal');
  v := v || pg_temp.b('los mismos renglones que manda de vuelta', (SELECT jsonb_agg(jsonb_build_object('id', r->'id', 'cantidad', r->'cantidad') ORDER BY (r->>'id')::bigint) FROM jsonb_array_elements(d->'renglones') r)
         = (SELECT b->'renglones' FROM jsonb_array_elements(x->'visto'->'boletas') b WHERE (b->>'pedido_id')::bigint = p));
  v := v || pg_temp.b('con el nombre del producto', (SELECT bool_and(COALESCE(r->>'producto', '') <> '') FROM jsonb_array_elements(d->'renglones') r))
    || pg_temp.b('uno es regalo', (SELECT count(*) = 1 FROM jsonb_array_elements(d->'renglones') r WHERE (r->>'regalo')::boolean))
    || pg_temp.b('avisa que la venta tiene promo', (SELECT bool_and((r->>'con_promo')::boolean) FROM jsonb_array_elements(d->'renglones') r));
  RETURN v || pg_temp.b('sin costos', pg_temp.r('CH', 'SELECT public.mi_reparto()')::text !~* 'costo');
END $f$;
CREATE FUNCTION pg_temp.c0_19() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); d jsonb;
BEGIN
  PERFORM pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.sin_pago('nada') || '{"resultado": "no_entregado", "motivo": "cerrado"}'));
  d := pg_temp.en_mi_ruta('CH', p)->'detalle';
  RETURN pg_temp.n('renglones', 1, jsonb_array_length(d->'renglones')) || pg_temp.n('fardos', 10, (d->'renglones'->0->>'cantidad')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c0_20() RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.n('margen', 70, (pg_temp.r('CH', 'SELECT public.mi_reparto()')->>'margen_redondeo')::numeric) $f$;
-- ------------------------------------------------------------ 0 · Lo que le vuelve de una parada que ya terminó -
INSERT INTO casos VALUES
 ('0.31', 'de una parada terminada le vuelve lo que llevaba, también lo que se rechazó entero, con su nombre y su precio'),
 ('0.32', 'y dice cuánto tenía pago antes de lo que cobró él'),
 ('0.33', 'el envío viene aparte y la hora es la suya'),
 ('0.34', 'la promoción dice cuántas unidades piden cuántas de regalo'),
 ('0.35', 'a la oficina le llega el nombre de lo que no dejó, también de lo que se rechazó entero y ya no está en la boleta'),
 ('0.36', 'y el de una entrega que no se pudo marcar'),
 ('0.37', 'si el regalo se perdió entero, a la parada terminada le vuelve igual cuál era y la cuenta de la promoción'),
 ('0.38', 'en el Historial se lee quiénes la tenían y quiénes la tienen, con sus nombres');
CREATE FUNCTION pg_temp.renglones_de(d jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_agg(jsonb_build_array(r->'id', r->'producto', r->'cantidad', (r->>'precio')::numeric, r->'regalo') ORDER BY (r->>'id')::bigint) FROM jsonb_array_elements(d->'renglones') r $f$;
CREATE FUNCTION pg_temp.c0_31() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'CH', 0, 1); v_antes jsonb; v_otro bigint; d jsonb; v text;
BEGIN
  -- Un renglón más, para que rechazar entero el primero no vacíe la boleta.
  INSERT INTO public.pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, sucursal_id)
  VALUES (p, pg_temp.x('fardo'), 2, 100, 200, 1) RETURNING id INTO v_otro;
  UPDATE public.pedidos SET total = total + 200 WHERE id = p;
  v_antes := pg_temp.renglones_de(pg_temp.en_mi_ruta('CH', p)->'detalle');
  PERFORM pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.menos((SELECT min(id) FROM public.pedido_items WHERE pedido_id = p AND NOT COALESCE(es_bonificacion, false) AND id <> v_otro), 10, 'rechazo')));
  d := pg_temp.en_mi_ruta('CH', p)->'detalle';
  v := pg_temp.b('el renglón ya no está en la boleta', (SELECT count(*) FROM public.pedido_items WHERE pedido_id = p) = 1);
  RETURN v || pg_temp.b(format('los mismos renglones: antes %s y después %s', v_antes, pg_temp.renglones_de(d)),
    (SELECT jsonb_agg(x - 1) FROM jsonb_array_elements(v_antes) x) = (SELECT jsonb_agg(x - 1) FROM jsonb_array_elements(pg_temp.renglones_de(d)) x)
    AND NOT pg_temp.renglones_de(d)::text ~ 'eliminado');
END $f$;
CREATE FUNCTION pg_temp.c0_32() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); d jsonb;
BEGIN
  IF pg_temp.oficina('AD', p, pg_temp.ef(300)) ? 'error' THEN RETURN ' · la oficina no pudo cobrar'; END IF;
  PERFORM pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(700))));
  d := pg_temp.en_mi_ruta('CH', p)->'detalle';
  RETURN pg_temp.n('pagado', 1000, (d->>'pagado')::numeric) || pg_temp.n('antes', 300, (d->>'pagado_antes')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c0_33() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p); x jsonb;
BEGIN
  PERFORM pg_temp.hecha('CH', e);
  x := pg_temp.en_mi_ruta('CH', p);
  RETURN pg_temp.n('envío', 0, (x->'detalle'->>'cargo_envio')::numeric) || pg_temp.b('la hora', (x->>'terminada_at')::timestamptz = (e->>'terminada_at')::timestamptz);
END $f$;
CREATE FUNCTION pg_temp.c0_34() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'CH', 0, 1); d jsonb := pg_temp.en_mi_ruta('CH', p)->'detalle';
BEGIN
  RETURN pg_temp.n('promos', 1, jsonb_array_length(d->'promos')) || pg_temp.b('los renglones que la arman', d->'promos'->0->'ventas' = jsonb_build_array(pg_temp.renglon(p)))
    || pg_temp.b('el regalo', d->'promos'->0->'regalos' = jsonb_build_array(pg_temp.renglon(p, true))) || pg_temp.b('piden algo', (d->'promos'->0->>'compra')::numeric > 0);
END $f$;
CREATE FUNCTION pg_temp.nombre_de(p_item bigint) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.r('EN', 'SELECT public.vuelta_del_reparto_pendientes()')->'productos'->>p_item::text $f$;
CREATE FUNCTION pg_temp.c0_35() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); v_i bigint := pg_temp.renglon(p); v_otro bigint; v_id bigint; v text; e jsonb;
BEGIN
  INSERT INTO public.pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, sucursal_id)
  VALUES (p, pg_temp.x('fardo_promo'), 2, 100, 200, 1) RETURNING id INTO v_otro;
  UPDATE public.pedidos SET total = total + 200 WHERE id = p;
  e := pg_temp.envio(p, pg_temp.menos(v_i, 10, 'rechazo'));
  v_id := pg_temp.hecha('CH', e);
  v := pg_temp.b('sin nada para decidir no viaja', pg_temp.nombre_de(v_otro) IS NULL);
  PERFORM pg_temp.corregir('CH', v_id, 'mercaderia', (pg_temp.envio(p, pg_temp.menos(v_otro, 1, 'roto')) || jsonb_build_object('cobro', e->'cobro')) - 'visto' - 'terminada_at' - 'recorrido_id');
  RETURN v || pg_temp.b('el renglón que se rechazó ya no está', NOT EXISTS (SELECT 1 FROM public.pedido_items WHERE id = v_i))
    || pg_temp.b(format('lo de antes: %s', pg_temp.nombre_de(v_i)), pg_temp.nombre_de(v_i) = 'ZZ fardo') || pg_temp.b(format('lo que dice ahora: %s', pg_temp.nombre_de(v_otro)), pg_temp.nombre_de(v_otro) = 'ZZ fardo con promo');
END $f$;
CREATE FUNCTION pg_temp.c0_36() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); v_i bigint := pg_temp.renglon(p); e jsonb := pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 2, 'roto')); j jsonb;
BEGIN
  UPDATE public.pedidos SET transportista_id = pg_temp.u('C2') WHERE id = p;
  j := pg_temp.r('CH', format('SELECT public.terminar_parada(%L::jsonb, gen_random_uuid())', e));
  RETURN pg_temp.b(format('quedó sin aplicar: %s', j), j->>'entrega' = 'sin_aplicar') || pg_temp.b('el nombre', pg_temp.nombre_de(v_i) = 'ZZ fardo');
END $f$;
CREATE FUNCTION pg_temp.promo_de(d jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_object('promos', d->'promos', 'renglones', (SELECT jsonb_agg(jsonb_build_array(r->'id', r->'producto', r->'cantidad', r->'regalo', r->'con_promo') ORDER BY (r->>'id')::bigint) FROM jsonb_array_elements(d->'renglones') r)) $f$;
CREATE FUNCTION pg_temp.c0_37() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'CH', 0, 1); q bigint := pg_temp.boleta(c, 10, 'CH', 0, 1); v_antes jsonb; v_despues jsonb; v text := '';
BEGIN
  -- Rechaza una unidad: el renglón de la venta queda, el del regalo no.
  v_antes := pg_temp.promo_de(pg_temp.en_mi_ruta('CH', p)->'detalle');
  PERFORM pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo')));
  v_despues := pg_temp.promo_de(pg_temp.en_mi_ruta('CH', p)->'detalle');
  v := v || pg_temp.b('el regalo ya no está en la boleta', pg_temp.renglon(p, true) IS NULL) || pg_temp.b(format('antes %s y después %s', v_antes, v_despues), v_antes = v_despues);
  -- Rechaza la venta entera: no queda ninguno de los dos.
  INSERT INTO public.pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, sucursal_id) VALUES (q, pg_temp.x('fardo'), 2, 100, 200, 1);
  UPDATE public.pedidos SET total = total + 200 WHERE id = q;
  v_antes := pg_temp.promo_de(pg_temp.en_mi_ruta('CH', q)->'detalle');
  PERFORM pg_temp.hecha('CH', pg_temp.envio(q, pg_temp.menos(pg_temp.renglon_de(q, 'fardo_promo'), 10, 'rechazo')));
  v_despues := pg_temp.promo_de(pg_temp.en_mi_ruta('CH', q)->'detalle');
  RETURN v || pg_temp.b(format('entera: antes %s y después %s', v_antes, v_despues), v_antes = v_despues);
END $f$;
CREATE FUNCTION pg_temp.c0_38() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v_ch text := (SELECT nombre FROM public.perfiles WHERE id = pg_temp.u('CH')); v_c2 text := (SELECT nombre FROM public.perfiles WHERE id = pg_temp.u('C2')); j jsonb;
BEGIN
  PERFORM pg_temp.encender('AD', ARRAY[pg_temp.u('CH')]);
  j := pg_temp.r('AD', $q$SELECT jsonb_agg(c) FROM public.historial_cambios(p_tipo => 'configuracion') h, jsonb_array_elements(h.cambios) c WHERE c->>'dato' = 'Choferes con la pantalla nueva'$q$);
  j := COALESCE(NULLIF(j, 'null'), '[]');
  RETURN pg_temp.b(format('un cambio: %s', j), jsonb_array_length(j) = 1) || pg_temp.t('antes', 'Nadie', j->0->>'antes') || pg_temp.t('después', v_ch, j->0->>'despues')
    || pg_temp.t('de a dos', (SELECT string_agg(n, ', ' ORDER BY n) FROM unnest(ARRAY[v_ch, v_c2]) n), public._historial_valor('usuarios', to_jsonb(ARRAY[pg_temp.u('C2'), pg_temp.u('CH')])))
    || pg_temp.t('uno que ya no está', 'n.º 00000000-0000-0000-0000-000000000009', public._historial_valor('usuarios', '["00000000-0000-0000-0000-000000000009"]'));
END $f$;

-- ================================================================== 1 · la parada entera en un solo envío =
INSERT INTO casos VALUES
 ('1.01','Paga justo en efectivo'), ('1.02','Transfiere'), ('1.03','Una parte en efectivo y otra por transferencia'),
 ('1.04','Queda debiendo todo'), ('1.05','Paga una parte'), ('1.06','Paga de más y debía de antes'),
 ('1.07','Redondeo a favor nuestro'), ('1.08','Redondeo a favor del cliente'), ('1.09','Le falta más que el margen: queda debiendo'),
 ('1.10','Rechaza un fardo'), ('1.11','Rechaza un fardo y pierde el regalo'), ('1.12','Un fardo roto'), ('1.13','Faltó en el camión'),
 ('1.14','Estaba cerrado'), ('1.15','Lo rechazó todo'), ('1.16','No recibe el pedido pero paga lo viejo'),
 ('1.17','La oficina la pasó a vale blanco'), ('1.18','Ya estaba paga'), ('1.19','Ya estaba paga y rechaza un fardo'),
 ('1.20','Doble toque: el mismo envío dos veces'), ('1.21','La misma clave con otra cosa adentro'),
 ('1.22','La parada ya terminada llega de nuevo desde otro teléfono'), ('1.23','Todo o nada: rechaza más de lo que hay'),
 ('1.24','Todo o nada: el segundo renglón está mal'), ('1.25','Todo o nada: el cobro está mal'),
 ('1.26','Sin señal: el cobro está en la hoja'), ('1.27','No dice cómo quedó el cobro'),
 ('1.28','Quién no puede terminar una parada'), ('1.29','La oficina ya la había marcado entregada'),
 ('1.30','Paga la de hoy y elige pagar también la vieja'), ('1.31','Montos imposibles'), ('1.32','El teléfono vuelve a preguntar qué quedó'),
 ('1.33','Ayer estaba cerrado y hoy se entrega'),
 ('1.34','El teléfono baja su reparto con lo que después devuelve'), ('1.35','Un envío sin hoja de ruta o sin lo que se veía'),
 ('1.36','El cobro de la hoja ya estaba cargado cuando llega la parada');

CREATE FUNCTION pg_temp.c1_01() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))));
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('debe', 0, pg_temp.debe(p))
      || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH')) || pg_temp.n('cobros', 1, pg_temp.cobros(pg_temp.de(p)))
      || pg_temp.t('la parada en la hoja de ruta', 'entregado', pg_temp.parada_ruta(p))
      || pg_temp.t('contesta', 'cobrado', j->'cobro'->>'estado') || pg_temp.b('contesta el número de parada', (j->>'parada_id') IS NOT NULL)
      || pg_temp.n('contesta cuánto queda', 0, (j->>'debe')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c1_02() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.tr(1000))));
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('debe', 0, pg_temp.debe(p))
      || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH')) || pg_temp.n('transferencia a verificar', 1000, pg_temp.a_verificar(pg_temp.de(p)));
END $f$;
CREATE FUNCTION pg_temp.c1_03() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(600) || pg_temp.tr(400))));
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 600, pg_temp.caja('CH'))
      || pg_temp.n('transferencia a verificar', 400, pg_temp.a_verificar(pg_temp.de(p))) || pg_temp.n('cobros', 1, pg_temp.cobros(pg_temp.de(p)));
END $f$;
CREATE FUNCTION pg_temp.c1_04() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p));
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('debe', 1000, pg_temp.debe(p))
      || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH')) || pg_temp.t('contesta', 'queda_debiendo', j->'cobro'->>'estado');
END $f$;
CREATE FUNCTION pg_temp.c1_05() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(400))));
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('debe', 600, pg_temp.debe(p))
      || pg_temp.n('la caja del chofer', 400, pg_temp.caja('CH')) || pg_temp.n('contesta cuánto queda', 600, (j->>'debe')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c1_06() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); v bigint := pg_temp.vieja(c, 5); p bigint := pg_temp.boleta(c, 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1700))));
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('debe la de hoy', 0, pg_temp.debe(p)) || pg_temp.n('debe la vieja', 0, pg_temp.debe(v))
      || pg_temp.n('le queda a favor', 200, pg_temp.a_favor(c)) || pg_temp.n('la caja del chofer', 1700, pg_temp.caja('CH'))
      || pg_temp.n('cobros', 1, pg_temp.cobros(c)) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p));
END $f$;
CREATE FUNCTION pg_temp.c1_07() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1050))));
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(pg_temp.de(p)))
      || pg_temp.n('la caja del chofer', 1050, pg_temp.caja('CH')) || pg_temp.n('contesta el redondeo', 50, (j->'cobro'->>'redondeo')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c1_08() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(950))));
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 950, pg_temp.caja('CH'))
      || pg_temp.n('contesta el redondeo', -50, (j->'cobro'->>'redondeo')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c1_09() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(900))));
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('debe', 100, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 900, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c1_10() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb; s numeric := pg_temp.stock();
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(900))));
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('el total', 900, pg_temp.total(p))
      || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('vuelve al depósito', 1, pg_temp.stock() - s)
      || pg_temp.n('la caja del chofer', 900, pg_temp.caja('CH')) || pg_temp.n('contesta el total', 900, (j->>'total')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c1_11() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10, 'CH', 0, 1); j jsonb; s numeric := pg_temp.stock('fardo_promo');
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(900))));
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('el total', 900, pg_temp.total(p)) || pg_temp.n('debe', 0, pg_temp.debe(p))
      || pg_temp.n('regalos que quedan', 0, (SELECT COALESCE(sum(cantidad), 0) FROM public.pedido_items WHERE pedido_id = p AND es_bonificacion))
      || pg_temp.n('vuelven al depósito el fardo y el regalo', 2, pg_temp.stock('fardo_promo') - s)
      || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p));
END $f$;
CREATE FUNCTION pg_temp.c1_12() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb; s numeric := pg_temp.stock();
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 1, 'roto') || pg_temp.pago(pg_temp.ef(900))));
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('el total', 900, pg_temp.total(p)) || pg_temp.n('debe', 0, pg_temp.debe(p))
      || pg_temp.n('vuelve al stock para vender', 0, pg_temp.stock() - s)
      || pg_temp.n('queda anotado como merma', 1, (SELECT COALESCE(sum(m.cantidad), 0) FROM public.mermas_stock m
            WHERE m.producto_id = pg_temp.x('fardo') AND m.anulada_at IS NULL AND m.salvedad_id IN (SELECT id FROM public.salvedades_items WHERE pedido_id = p)));
END $f$;
CREATE FUNCTION pg_temp.c1_13() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 1, 'falto') || pg_temp.pago(pg_temp.ef(900))));
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('el total', 900, pg_temp.total(p)) || pg_temp.n('debe', 0, pg_temp.debe(p))
      || pg_temp.t('el motivo que ve la oficina', 'faltante_stock', (SELECT max(motivo) FROM public.salvedades_items WHERE pedido_id = p));
END $f$;
CREATE FUNCTION pg_temp.c1_14() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}'));
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'pendiente', pg_temp.estado(p)) || pg_temp.t('la parada', 'no_entregado', pg_temp.parada_ruta(p))
      || pg_temp.t('va de nuevo', (pg_temp.hoy() + 1)::text, (SELECT fecha_entrega_programada::text FROM public.pedidos WHERE id = p))
      || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH')) || pg_temp.n('debe', 1000, pg_temp.debe(p))
      || pg_temp.t('contesta', 'no_entregado', j->>'resultado');
END $f$;
CREATE FUNCTION pg_temp.c1_15() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cliente_rechaza", "cobro": {"tipo": "nada"}}'));
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'pendiente', pg_temp.estado(p)) || pg_temp.t('la parada', 'no_entregado', pg_temp.parada_ruta(p))
      || pg_temp.t('no se vuelve a programar sola', pg_temp.hoy()::text, (SELECT fecha_entrega_programada::text FROM public.pedidos WHERE id = p));
END $f$;
CREATE FUNCTION pg_temp.c1_16() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); v bigint := pg_temp.vieja(c, 5); p bigint := pg_temp.boleta(c, 10); j jsonb; q bigint;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cliente_rechaza"}' || pg_temp.pago(pg_temp.ef(500), ARRAY[v])));
  q := pg_temp.boleta(c, 10);   -- recién ahora: antes taparía que se quedó sin ninguna boleta de hoy de este cliente
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'pendiente', pg_temp.estado(p)) || pg_temp.n('debe la vieja', 0, pg_temp.debe(v))
      || pg_temp.n('debe la que no recibió', 1000, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 500, pg_temp.caja('CH'))
      -- Y la boleta que no se entregó no se puede cobrar.
      || pg_temp.b('cobrar la que no se entrega se rechaza', (pg_temp.terminar('CH', pg_temp.envio(q, '{"resultado": "no_entregado", "motivo": "cerrado"}'
             || pg_temp.pago(pg_temp.ef(1000), ARRAY[q])))) ? 'error')
      || pg_temp.t('la otra sigue sin marcar', 'asignado', pg_temp.estado(q));
END $f$;
CREATE FUNCTION pg_temp.c1_17() RETURNS text LANGUAGE plpgsql AS $f$
-- Un vale blanco nace entregado y saldado: nunca viaja. El único cruce posible es que la oficina saque la boleta de la
-- ruta y la pase a vale mientras el teléfono no tiene señal.
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); j jsonb; k jsonb;
BEGIN
  UPDATE public.clientes SET tipo_factura_default = 'VB' WHERE id = c;
  UPDATE public.pedidos SET estado = 'pendiente', transportista_id = NULL WHERE id = p;
  DELETE FROM public.recorrido_pedidos WHERE pedido_id = p;
  k := pg_temp.r('AD', format('SELECT to_jsonb(public.cambiar_tipo_factura_pedido(%s, ''VB'', %L::uuid))', p, pg_temp.u('AD')));
  IF k ? 'error' THEN RAISE EXCEPTION 'no se armó el vale: %', k; END IF;
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('sigue siendo un vale', 'VB', (SELECT tipo_factura::text FROM public.pedidos WHERE id = p)) || pg_temp.n('debe', 0, pg_temp.debe(p))
      || pg_temp.n('pagos', 0, pg_temp.cobros(c)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH')) || pg_temp.n('para revisar', 1000, (pg_temp.revisar(c)->0->>'monto')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c1_18() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  PERFORM pg_temp.oficina('EN', p, pg_temp.tr(1000), 'EN');
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.sin_pago('nada')));
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('debe', 0, pg_temp.debe(p))
      || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH')) || pg_temp.n('cobros', 1, pg_temp.cobros(pg_temp.de(p)));
END $f$;
CREATE FUNCTION pg_temp.c1_19() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  PERFORM pg_temp.oficina('EN', p, pg_temp.tr(1000), 'EN');
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.sin_pago('nada')));
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('el total', 900, pg_temp.total(p))
      || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'))
      || pg_temp.n('contesta que había pagado de más', 100, (j->>'pago_de_mas')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c1_20() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); v bigint := pg_temp.vieja(c, 10); p bigint := pg_temp.boleta(c, 10); e jsonb; k uuid := gen_random_uuid(); j jsonb; j2 jsonb;
BEGIN
  e := pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(400)));
  j := pg_temp.terminar('CH', e, k);
  j2 := pg_temp.terminar('CH', e, k);
  RETURN pg_temp.paso('la primera', j) || pg_temp.paso('la segunda', j2) || pg_temp.n('el total', 900, pg_temp.total(p))
      || pg_temp.n('debe', 500, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 400, pg_temp.caja('CH')) || pg_temp.n('cobros', 1, pg_temp.cobros(c))
      || pg_temp.t('contesta la misma parada', j->>'parada_id', j2->>'parada_id') || pg_temp.t('dice que es la misma', 'true', j2->>'idempotent_replay');
END $f$;
CREATE FUNCTION pg_temp.c1_21() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb; k uuid := gen_random_uuid(); j jsonb; j2 jsonb;
BEGIN
  e := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(400)));
  j := pg_temp.terminar('CH', e, k);
  j2 := pg_temp.terminar('CH', e || pg_temp.pago(pg_temp.ef(600)), k);
  RETURN pg_temp.paso('la primera', j) || pg_temp.rechazo('la misma clave con otro monto', j2, '^22023') || pg_temp.n('debe', 600, pg_temp.debe(p))
      || pg_temp.n('la caja del chofer', 400, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c1_22() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb; j jsonb; j2 jsonb; j3 jsonb;
BEGIN
  e := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(400)));
  j := pg_temp.terminar('CH', e);
  j2 := pg_temp.terminar('CH', e);                                        -- lo mismo, con otra clave
  j3 := pg_temp.terminar('CH', e || pg_temp.pago(pg_temp.ef(600)));       -- otra cosa, con otra clave
  RETURN pg_temp.paso('la primera', j) || pg_temp.n('debe', 600, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 400, pg_temp.caja('CH'))
      || pg_temp.n('cobros', 1, pg_temp.cobros(c)) || pg_temp.t('la segunda contesta la misma parada', j->>'parada_id', j2->>'parada_id')
      || pg_temp.t('y dice que ya estaba', 'true', j2->>'ya_terminada') || pg_temp.rechazo('terminarla de nuevo distinta', j3, 'correcci');
END $f$;
CREATE FUNCTION pg_temp.c1_23() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 11, 'rechazo') || pg_temp.pago(pg_temp.ef(1000))));
  RETURN pg_temp.rechazo('rechazar 11 de 10', j) || pg_temp.t('la boleta', 'asignado', pg_temp.estado(p)) || pg_temp.n('el total', 1000, pg_temp.total(p))
      || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c1_24() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10, 'CH', 0, 1); j jsonb; s numeric := pg_temp.stock('fardo_promo');
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, jsonb_build_object('no_entregado', jsonb_build_array(
         jsonb_build_object('pedido_item_id', pg_temp.renglon(p), 'cantidad', 1, 'motivo', 'roto'),
         jsonb_build_object('pedido_item_id', pg_temp.renglon(p, true), 'cantidad', 50, 'motivo', 'rechazo')))));
  RETURN pg_temp.rechazo('el segundo renglón está mal', j) || pg_temp.n('el total no cambió', 1000, pg_temp.total(p))
      || pg_temp.n('ninguna salvedad', 0, (SELECT count(*) FROM public.salvedades_items WHERE pedido_id = p))
      || pg_temp.n('el stock no se movió', 0, pg_temp.stock('fardo_promo') - s) || pg_temp.t('la boleta', 'asignado', pg_temp.estado(p));
END $f$;
CREATE FUNCTION pg_temp.c1_25() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.pago(pg_temp.tr(400) || pg_temp.tr(500))));
  RETURN pg_temp.rechazo('dos transferencias en un cobro', j) || pg_temp.t('la boleta', 'asignado', pg_temp.estado(p)) || pg_temp.n('el total no cambió', 1000, pg_temp.total(p))
      || pg_temp.n('ninguna salvedad', 0, (SELECT count(*) FROM public.salvedades_items WHERE pedido_id = p)) || pg_temp.n('pagado', 0, pg_temp.pagado(p));
END $f$;
CREATE FUNCTION pg_temp.c1_26() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb; antes int; despues int;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.sin_pago('en_hoja')));
  antes := pg_temp.en_hoja(p);
  PERFORM pg_temp.oficina('EN', p, pg_temp.ef(1000));
  despues := pg_temp.en_hoja(p);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.t('contesta', 'en_hoja', j->'cobro'->>'estado')
      || pg_temp.n('la oficina ve que falta cargarlo', 1, antes) || pg_temp.n('al cargarlo sale de la lista', 0, despues)
      || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c1_27() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p) - 'cobro');
  RETURN pg_temp.rechazo('una entrega que no dice cómo quedó el cobro', j, '^22023') || pg_temp.t('la boleta', 'asignado', pg_temp.estado(p));
END $f$;
CREATE FUNCTION pg_temp.c1_28() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); v text := ''; k text;
BEGIN
  FOREACH k IN ARRAY ARRAY['C2', 'PV', 'DE', 'CB', 'CX'] LOOP
    v := v || pg_temp.no_puede(CASE k WHEN 'C2' THEN 'otro chofer que nunca la llevó' WHEN 'PV' THEN 'un preventista' WHEN 'DE' THEN 'depósito'
                                     WHEN 'CB' THEN 'un chofer desactivado' ELSE 'un chofer de otra sucursal' END, pg_temp.terminar(k, e));
  END LOOP;
  RETURN v || pg_temp.t('la boleta', 'asignado', pg_temp.estado(p)) || pg_temp.n('pagado', 0, pg_temp.pagado(p))
      || pg_temp.n('no queda nada para revisar', 0, jsonb_array_length(pg_temp.revisar(c)))
      || pg_temp.b('sin iniciar sesión no se puede', COALESCE(NOT has_function_privilege('anon', to_regprocedure('public.terminar_parada(jsonb,uuid)'), 'EXECUTE'), false));
END $f$;
CREATE FUNCTION pg_temp.c1_29() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); j jsonb;
BEGIN
  PERFORM pg_temp.rest('EN', format('UPDATE public.pedidos SET estado = ''entregado'', fecha_entrega = now() WHERE id = %s', p));
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('debe', 0, pg_temp.debe(p))
      || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c1_30() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); v bigint := pg_temp.vieja(c, 5); p bigint := pg_temp.boleta(c, 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(800), ARRAY[v, p])));
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('debe la vieja (se paga primero)', 0, pg_temp.debe(v)) || pg_temp.n('debe la de hoy', 700, pg_temp.debe(p))
      || pg_temp.n('la caja del chofer', 800, pg_temp.caja('CH')) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p));
END $f$;
CREATE FUNCTION pg_temp.c1_31() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); v text := ''; m text;
BEGIN
  FOREACH m IN ARRAY ARRAY['0', '-100', '"NaN"'] LOOP
    v := v || pg_temp.rechazo('un cobro de ' || m, pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(
           jsonb_build_array(jsonb_build_object('forma_pago', 'efectivo', 'monto', m::jsonb))))));
  END LOOP;
  v := v || pg_temp.rechazo('un adelanto de sueldo cobrado por el chofer', pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(
           '[{"forma_pago": "adelanto_sueldo", "monto": 1000}]'))));
  RETURN v || pg_temp.t('la boleta', 'asignado', pg_temp.estado(p)) || pg_temp.n('pagado', 0, pg_temp.pagado(p));
END $f$;
CREATE FUNCTION pg_temp.c1_32() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); q bigint := pg_temp.boleta(pg_temp.cliente(), 5, 'C2'); j jsonb; m jsonb; o jsonb;
BEGIN
  j := pg_temp.r('CH', format('SELECT public.terminar_parada(%L::jsonb, gen_random_uuid())', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(400)))));
  PERFORM pg_temp.r('C2', format('SELECT public.terminar_parada(%L::jsonb, gen_random_uuid())', pg_temp.envio(q)));
  m := pg_temp.r('CH', 'SELECT public.mi_reparto()');
  SELECT x INTO o FROM jsonb_array_elements(COALESCE(m->'paradas', '[]')) x WHERE (x->>'pedido_id')::bigint = p;
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('ve sólo las suyas', 0, (SELECT count(*) FROM jsonb_array_elements(COALESCE(m->'paradas', '[]')) x WHERE (x->>'pedido_id')::bigint = q))
      || pg_temp.t('ve la parada', j->>'parada_id', o->>'parada_id') || pg_temp.t('ve cómo quedó el cobro', 'cobrado', o->'cobro'->>'estado')
      || pg_temp.t('ve si hay una corrección', 'null', COALESCE(o->>'correccion', 'null'))
      || pg_temp.b('no le dice el total a entregar', NOT (m ?| ARRAY['total_a_entregar', 'efectivo_a_entregar', 'caja']));
END $f$;
CREATE FUNCTION pg_temp.c1_33() RETURNS text LANGUAGE plpgsql AS $f$
-- La misma boleta en dos hojas de ruta son dos paradas: la de ayer no tapa la de hoy.
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10, 'CH', 1); j jsonb; k jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}', 1));
  UPDATE public.pedidos SET estado = 'asignado', transportista_id = pg_temp.u('CH') WHERE id = p;
  INSERT INTO public.recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id) VALUES (pg_temp.ruta('CH'), p, 1, 1);
  k := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))));
  RETURN pg_temp.paso('ayer', j) || pg_temp.paso('hoy', k) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja de hoy', 1000, pg_temp.caja('CH'))
      || pg_temp.t('la parada de ayer sigue como no entregada', 'no_entregado', (SELECT estado_entrega::text FROM public.recorrido_pedidos WHERE pedido_id = p AND recorrido_id = pg_temp.ruta('CH', 1)));
END $f$;
CREATE FUNCTION pg_temp.c1_34() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); v bigint := pg_temp.vieja(c, 5); p bigint := pg_temp.boleta(c, 10); o jsonb;
BEGIN
  PERFORM pg_temp.oficina('EN', p, pg_temp.ef(300));
  SELECT x INTO o FROM jsonb_array_elements(COALESCE(pg_temp.r('CH', 'SELECT public.mi_reparto()')->'paradas', '[]')) x WHERE (x->>'pedido_id')::bigint = p;
  RETURN pg_temp.b('está en su reparto', o IS NOT NULL) || pg_temp.t('todavía sin terminar', 'null', COALESCE(o->>'parada_id', 'null'))
      || pg_temp.t('trae las boletas, los renglones y los pagos que hay', pg_temp.visto(p)::text, o->>'visto');
END $f$;
CREATE FUNCTION pg_temp.c1_35() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); v bigint := pg_temp.vieja(c, 5); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1500), ARRAY[v, p])); s text := ''; f jsonb;
BEGIN
  FOREACH f IN ARRAY ARRAY[e - 'recorrido_id', e - 'visto', jsonb_set(e, '{visto,boletas}', '[]'),
                           jsonb_set(e, '{visto,boletas}', (SELECT jsonb_agg(x) FROM jsonb_array_elements(e->'visto'->'boletas') x WHERE (x->>'pedido_id')::bigint = p)),
                           jsonb_set(e, '{visto}', (e->'visto') - 'pagos')] LOOP
    s := s || pg_temp.rechazo('un envío incompleto', pg_temp.terminar('CH', f), '^22023');
  END LOOP;
  RETURN s || pg_temp.t('la boleta', 'asignado', pg_temp.estado(p)) || pg_temp.n('pagado', 0, pg_temp.pagado(p)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c1_36() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p, pg_temp.sin_pago('en_hoja')); j jsonb;
BEGIN
  PERFORM pg_temp.oficina('EN', p, pg_temp.ef(1000));
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH'))
      || pg_temp.n('no le pide cargarlo de nuevo', 0, pg_temp.en_hoja(p));
END $f$;

-- ================================================================== 2 · el cobro que no coincide queda para revisar =
INSERT INTO casos VALUES
 ('2.01','La oficina ya había cargado todo el cobro'), ('2.02','La oficina ya había cargado una parte'),
 ('2.03','Cobró también lo viejo, y la oficina ya lo había cargado'), ('2.04','Dos boletas y la oficina ya había cargado una'),
 ('2.05','El pedido cambió de total'), ('2.06','El pedido se canceló'), ('2.07','El pedido pasó a otro chofer'),
 ('2.08','La oficina ve de quién es, cuánto y por qué'), ('2.09','«Es la misma plata»'), ('2.10','«Es otra plata»'),
 ('2.11','«Es otra plata» y la boleta todavía debía una parte'), ('2.12','«Es otra plata» de un pedido cancelado'),
 ('2.13','Quién puede decidir'), ('2.14','Aceptarlo dos veces'), ('2.15','Aceptado y después descartado'),
 ('2.16','El envío repetido no deja dos para revisar'), ('2.17','Transferencia para revisar'), ('2.18','No se lee ni se escribe por afuera'),
 ('2.19','La oficina anuló un pago anterior: el cobro entra igual'),
 ('2.20','Dos paradas del mismo cliente con el teléfono sin actualizar'), ('2.21','La oficina cargó otra boleta que este cobro no toca'),
 ('2.22','La oficina editó el pedido y el chofer rechazó un fardo de los de antes'), ('2.23','Entregó y no cobró un pedido que ya estaba cancelado'),
 ('2.24','La hoja de ruta entera pasó a otro chofer'), ('2.25','La oficina cargó el mismo cobro en otra boleta'),
 ('2.26','La misma boleta en dos hojas de ruta'), ('2.27','Cobra juntas dos boletas y en una había rechazado un fardo'),
 ('2.28','Cambió algo desde que el administrador lo miró'), ('2.29','La oficina borró un pago viejo y cargó éste'),
 ('2.30','La oficina ya había cargado el mismo fardo rechazado');

CREATE FUNCTION pg_temp.c2_01() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); j jsonb;
BEGIN
  PERFORM pg_temp.oficina('EN', p, pg_temp.ef(1000));
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('pagado', 1000, pg_temp.pagado(p))
      || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(c)) || pg_temp.n('la caja del chofer (una sola vez)', 1000, pg_temp.caja('CH'))
      || pg_temp.t('contesta', 'para_revisar', j->'cobro'->>'estado') || pg_temp.n('para revisar', 1, jsonb_array_length(pg_temp.revisar(c)))
      || pg_temp.b('dice que la oficina ya lo había cargado', pg_temp.revisar(c)->0->'motivos' ? 'ya_cobrado');
END $f$;
CREATE FUNCTION pg_temp.c2_02() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); j jsonb;
BEGIN
  PERFORM pg_temp.oficina('EN', p, pg_temp.ef(600));
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('pagado', 600, pg_temp.pagado(p))
      || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(c)) || pg_temp.n('la caja del chofer', 600, pg_temp.caja('CH'))
      || pg_temp.n('para revisar', 1000, (pg_temp.revisar(c)->0->>'monto')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c2_03() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); v bigint := pg_temp.vieja(c, 5); p bigint := pg_temp.boleta(c, 10);
        e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1500))); j jsonb;
BEGIN
  -- Un administrador: un encargado no le carga a un chofer un cobro de una boleta que llevó otro.
  IF pg_temp.oficina('AD', v, pg_temp.ef(500)) ? 'error' THEN RAISE EXCEPTION 'la oficina no pudo cargar'; END IF;
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(c))
      || pg_temp.n('la caja del chofer', 500, pg_temp.caja('CH')) || pg_temp.n('debe la de hoy mientras tanto', 1000, pg_temp.debe(p))
      || pg_temp.n('para revisar', 1500, (pg_temp.revisar(c)->0->>'monto')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c2_04() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); v bigint := pg_temp.vieja(c, 5); p bigint := pg_temp.boleta(c, 10);
        e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1500), ARRAY[v, p])); j jsonb;
BEGIN
  -- Un administrador: un encargado no le carga a un chofer un cobro de una boleta que llevó otro.
  IF pg_temp.oficina('AD', v, pg_temp.ef(500)) ? 'error' THEN RAISE EXCEPTION 'la oficina no pudo cargar'; END IF;
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(c))
      || pg_temp.n('la caja del chofer', 500, pg_temp.caja('CH')) || pg_temp.n('queda todo para revisar, no una parte', 1500, (pg_temp.revisar(c)->0->>'monto')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c2_05() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); j jsonb; k jsonb;
BEGIN
  k := pg_temp.r('AD', format('SELECT public.actualizar_pedido_items(%s, %L::jsonb, %L::uuid)', p,
         jsonb_build_array(jsonb_build_object('producto_id', pg_temp.x('fardo'), 'cantidad', 8, 'precio_unitario', 100)), pg_temp.u('AD')));
  IF k ? 'error' THEN RAISE EXCEPTION 'no se editó: %', k; END IF;
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('pagado', 0, pg_temp.pagado(p))
      || pg_temp.n('debe', 800, pg_temp.debe(p)) || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(c)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'))
      || pg_temp.n('para revisar', 1000, (pg_temp.revisar(c)->0->>'monto')::numeric) || pg_temp.b('dice que cambió el total', pg_temp.revisar(c)->0->'motivos' ? 'cambio_total');
END $f$;
CREATE FUNCTION pg_temp.c2_06() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); j jsonb; k jsonb;
BEGIN
  k := pg_temp.r('AD', format('SELECT to_jsonb(public.cancelar_pedido_con_stock(%s, ''prueba chofer'', %L::uuid))', p, pg_temp.u('AD')));
  IF k ? 'error' OR pg_temp.estado(p) <> 'cancelado' THEN RAISE EXCEPTION 'no se canceló: %', k; END IF;
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('sigue cancelado', 'cancelado', pg_temp.estado(p)) || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(c))
      || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH')) || pg_temp.n('para revisar', 1000, (pg_temp.revisar(c)->0->>'monto')::numeric)
      || pg_temp.b('dice que se canceló', pg_temp.revisar(c)->0->'motivos' ? 'cancelado') || pg_temp.t('la entrega', 'sin_aplicar', j->>'entrega');
END $f$;
CREATE FUNCTION pg_temp.c2_07() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); j jsonb; k jsonb;
BEGIN
  k := pg_temp.rest('EN', format('UPDATE public.pedidos SET transportista_id = %L WHERE id = %s', pg_temp.u('C2'), p));
  IF k ? 'error' THEN RAISE EXCEPTION 'no se pasó: %', k; END IF;
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('sigue sin entregar', 'asignado', pg_temp.estado(p))
      || pg_temp.t('sigue siendo del otro chofer', pg_temp.u('C2')::text, (SELECT transportista_id::text FROM public.pedidos WHERE id = p))
      || pg_temp.n('pagado', 0, pg_temp.pagado(p)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'))
      || pg_temp.n('para revisar', 1000, (pg_temp.revisar(c)->0->>'monto')::numeric) || pg_temp.b('dice que es de otro chofer', pg_temp.revisar(c)->0->'motivos' ? 'otro_chofer');
END $f$;
CREATE FUNCTION pg_temp.c2_08() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.arma_revisar(p); x jsonb;
BEGIN
  x := pg_temp.revisar(c, 'EN')->0;    -- el encargado también lo ve
  RETURN pg_temp.t('es el mismo', i::text, x->>'id') || pg_temp.t('de qué chofer', pg_temp.u('CH')::text, x->>'cobrado_por') || pg_temp.t('con su nombre', 'ZZ CH', x->>'cobrado_por_nombre')
      || pg_temp.t('de qué cliente', 'ZZ prueba chofer', x->>'cliente_nombre') || pg_temp.t('de qué boleta', p::text, x->'pedido_ids'->>0)
      || pg_temp.n('cuánto', 1000, (x->>'monto')::numeric) || pg_temp.t('en qué forma', 'efectivo', x->'metodos'->0->>'forma_pago')
      || pg_temp.t('de qué día', pg_temp.hoy()::text, x->>'fecha') || pg_temp.b('por qué', x->'motivos' ? 'ya_cobrado')
      || pg_temp.n('lo que ya había cargado la oficina', 1000, (x->>'ya_cargado')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c2_09() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.arma_revisar(p); j jsonb; sin_motivo jsonb;
BEGIN
  sin_motivo := pg_temp.resolver('AD', i, 'descartar', '  ');
  j := pg_temp.resolver('AD', i, 'descartar', 'es la misma plata');
  RETURN pg_temp.rechazo('descartar sin motivo', sin_motivo, 'por qué|motivo') || pg_temp.paso('descartar', j) || pg_temp.n('pagado', 1000, pg_temp.pagado(p))
      || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(c)) || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH'))
      || pg_temp.n('para revisar', 0, jsonb_array_length(pg_temp.revisar(c)))
      || pg_temp.t('queda anotado quién y por qué', pg_temp.u('AD') || ' es la misma plata',
                   (SELECT resuelto_por || ' ' || resuelto_motivo FROM public.cobros_para_revisar WHERE id = i));
END $f$;
CREATE FUNCTION pg_temp.c2_10() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.arma_revisar(p); j jsonb;
BEGIN
  j := pg_temp.resolver('AD', i, 'aceptar', 'es otra plata');
  RETURN pg_temp.paso('aceptar', j) || pg_temp.n('pagado', 1000, pg_temp.pagado(p)) || pg_temp.n('le queda a favor', 1000, pg_temp.a_favor(c))
      || pg_temp.n('la caja del chofer', 2000, pg_temp.caja('CH')) || pg_temp.n('para revisar', 0, jsonb_array_length(pg_temp.revisar(c)));
END $f$;
CREATE FUNCTION pg_temp.c2_11() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.arma_revisar(p, 600); j jsonb;
BEGIN
  j := pg_temp.resolver('AD', i, 'aceptar', 'es otra plata');
  RETURN pg_temp.paso('aceptar', j) || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('le queda a favor', 600, pg_temp.a_favor(c))
      || pg_temp.n('la caja del chofer', 1600, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c2_12() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); j jsonb;
BEGIN
  PERFORM pg_temp.r('AD', format('SELECT to_jsonb(public.cancelar_pedido_con_stock(%s, ''prueba chofer'', %L::uuid))', p, pg_temp.u('AD')));
  j := pg_temp.r('CH', format('SELECT public.terminar_parada(%L::jsonb, gen_random_uuid())', e));
  j := pg_temp.resolver('AD', (j->'cobro'->>'revisar_id')::bigint, 'aceptar', 'pagó igual');
  RETURN pg_temp.paso('aceptar', j) || pg_temp.t('sigue cancelado', 'cancelado', pg_temp.estado(p)) || pg_temp.n('le queda a favor', 1000, pg_temp.a_favor(c))
      || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c2_13() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.arma_revisar(p); v text := ''; k text; d text;
BEGIN
  FOREACH k IN ARRAY ARRAY['EN', 'CH', 'PV', 'DE'] LOOP
    FOREACH d IN ARRAY ARRAY['aceptar', 'descartar'] LOOP
      v := v || pg_temp.rechazo(k || ' puede ' || d, pg_temp.resolver(k, i, d), '^42501');
    END LOOP;
  END LOOP;
  RETURN v || pg_temp.rechazo('el chofer ve la lista de la oficina', pg_temp.pendientes('CH'), '^42501') || pg_temp.n('sigue para revisar', 1, jsonb_array_length(pg_temp.revisar(c)))
      || pg_temp.rechazo('una decisión que no existe', pg_temp.resolver('AD', i, 'cualquiera'), '^22023') || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c2_14() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.arma_revisar(p); j jsonb;
BEGIN
  PERFORM pg_temp.resolver('AD', i, 'aceptar');
  j := pg_temp.resolver('A2', i, 'aceptar');
  RETURN pg_temp.paso('la segunda vez', j) || pg_temp.t('avisa que ya estaba', 'true', j->>'ya_resuelto') || pg_temp.n('le queda a favor', 1000, pg_temp.a_favor(c))
      || pg_temp.n('la caja del chofer', 2000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c2_15() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.arma_revisar(p); j jsonb;
BEGIN
  PERFORM pg_temp.resolver('AD', i, 'aceptar');
  j := pg_temp.resolver('AD', i, 'descartar');
  RETURN pg_temp.rechazo('descartar uno ya aceptado', j, 'ya se') || pg_temp.n('le queda a favor', 1000, pg_temp.a_favor(c)) || pg_temp.n('la caja del chofer', 2000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c2_16() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); k uuid := gen_random_uuid(); j jsonb;
BEGIN
  PERFORM pg_temp.oficina('EN', p, pg_temp.ef(1000));
  PERFORM pg_temp.r('CH', format('SELECT public.terminar_parada(%L::jsonb, %L::uuid)', e, k));
  j := pg_temp.r('CH', format('SELECT public.terminar_parada(%L::jsonb, %L::uuid)', e, k));
  PERFORM pg_temp.r('CH', format('SELECT public.terminar_parada(%L::jsonb, gen_random_uuid())', e));
  RETURN pg_temp.paso('la segunda', j) || pg_temp.n('para revisar', 1, jsonb_array_length(pg_temp.revisar(c))) || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c2_17() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.arma_revisar(p, 1000, pg_temp.tr(1000)); antes numeric := pg_temp.a_verificar(c);
BEGIN
  PERFORM pg_temp.resolver('AD', i, 'aceptar');
  RETURN pg_temp.n('mientras se revisa no hay transferencia a verificar', 0, antes) || pg_temp.n('aceptada, queda a verificar', 1000, pg_temp.a_verificar(c))
      || pg_temp.n('le queda a favor', 1000, pg_temp.a_favor(c));
END $f$;
CREATE FUNCTION pg_temp.c2_18() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); v text := ''; t text; k text; j jsonb;
BEGIN
  PERFORM pg_temp.arma_revisar(p);
  FOREACH t IN ARRAY ARRAY['cobros_para_revisar', 'paradas_terminadas', 'paradas_correcciones', 'cobros_anulados', 'reparto_contactos'] LOOP
    FOREACH k IN ARRAY ARRAY['CH', 'EN', 'AD'] LOOP
      j := pg_temp.r(k, format('SELECT to_jsonb(count(*)) FROM public.%I', t));
      v := v || CASE WHEN j ? 'error' OR j = '0'::jsonb THEN '' ELSE format(' · %s lee %s sin pasar por la función', k, t) END;
      j := pg_temp.rest(k, format('DELETE FROM public.%I', t));
      v := v || CASE WHEN j ? 'error' THEN '' ELSE format(' · %s puede borrar en %s', k, t) END;
    END LOOP;
  END LOOP;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.c2_19() RETURNS text LANGUAGE plpgsql AS $f$
-- El chofer vio $ 600 pagos y cobró los $ 400 que faltaban; mientras tanto la oficina anuló esos $ 600. El cobro
-- entra igual: no hay plata repetida, sólo queda debiendo más.
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb; j jsonb;
BEGIN
  PERFORM pg_temp.oficina('EN', p, pg_temp.ef(600));
  e := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(400)));
  PERFORM pg_temp.rest('AD', format('DELETE FROM public.pagos WHERE pedido_id = %s', p));
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('pagado', 400, pg_temp.pagado(p)) || pg_temp.n('debe', 600, pg_temp.debe(p))
      || pg_temp.n('la caja del chofer', 400, pg_temp.caja('CH')) || pg_temp.t('contesta', 'cobrado', j->'cobro'->>'estado');
END $f$;
CREATE FUNCTION pg_temp.c2_20() RETURNS text LANGUAGE plpgsql AS $f$
-- El teléfono bajó todo a la mañana. En la primera parada cobra también lo viejo; en la segunda todavía muestra lo
-- viejo como deuda. Lo que cobró él mismo no es una sorpresa: no va a revisar.
DECLARE c bigint := pg_temp.cliente(); v bigint := pg_temp.vieja(c, 5); p bigint := pg_temp.boleta(c, 10); q bigint := pg_temp.boleta(c, 10); e jsonb; f jsonb; j jsonb; k jsonb;
BEGIN
  e := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1500), ARRAY[v, p]));
  f := pg_temp.envio(q, pg_temp.pago(pg_temp.ef(1200)));
  j := pg_temp.terminar('CH', e);
  k := pg_temp.terminar('CH', f);
  RETURN pg_temp.paso('la primera', j) || pg_temp.paso('la segunda', k) || pg_temp.n('debe la vieja', 0, pg_temp.debe(v)) || pg_temp.n('debe la primera', 0, pg_temp.debe(p))
      || pg_temp.n('debe la segunda', 0, pg_temp.debe(q)) || pg_temp.n('le queda a favor', 200, pg_temp.a_favor(c)) || pg_temp.n('la caja del chofer', 2700, pg_temp.caja('CH'))
      || pg_temp.t('la segunda no va a revisar', 'cobrado', k->'cobro'->>'estado');
END $f$;
CREATE FUNCTION pg_temp.c2_21() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); v bigint := pg_temp.vieja(c, 5); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); j jsonb;
BEGIN
  PERFORM pg_temp.oficina('EN', v, pg_temp.ef(500), 'EN');
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH'))
      || pg_temp.t('contesta', 'cobrado', j->'cobro'->>'estado');
END $f$;
CREATE FUNCTION pg_temp.c2_22() RETURNS text LANGUAGE plpgsql AS $f$
-- Editar un pedido vuelve a crear sus renglones: el que rechazó el chofer ya no existe. No se pierde ni se adivina.
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(900))); j jsonb; k jsonb;
BEGIN
  k := pg_temp.r('AD', format('SELECT public.actualizar_pedido_items(%s, %L::jsonb, %L::uuid)', p,
         jsonb_build_array(jsonb_build_object('producto_id', pg_temp.x('fardo'), 'cantidad', 8, 'precio_unitario', 100)), pg_temp.u('AD')));
  IF k ? 'error' THEN RAISE EXCEPTION 'no se editó: %', k; END IF;
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('el total', 800, pg_temp.total(p)) || pg_temp.n('pagado', 0, pg_temp.pagado(p)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'))
      || pg_temp.t('la entrega', 'sin_aplicar', j->>'entrega') || pg_temp.n('para revisar', 900, (pg_temp.revisar(c)->0->>'monto')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c2_23() RETURNS text LANGUAGE plpgsql AS $f$
-- La mercadería salió del camión: aunque no haya plata, la oficina se tiene que enterar.
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p); j jsonb; k jsonb; sin jsonb; antes int; despues int;
BEGIN
  PERFORM pg_temp.r('AD', format('SELECT to_jsonb(public.cancelar_pedido_con_stock(%s, ''prueba chofer'', %L::uuid))', p, pg_temp.u('AD')));
  j := pg_temp.terminar('CH', e);
  antes := pg_temp.sin_aplicar(p);
  sin := pg_temp.aplicar('EN', (j->>'parada_id')::bigint, false, ' ');
  k := pg_temp.aplicar('EN', (j->>'parada_id')::bigint, false, 'ya lo hablé: se carga un pedido nuevo');
  despues := pg_temp.sin_aplicar(p);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('sigue cancelado', 'cancelado', pg_temp.estado(p)) || pg_temp.n('la oficina la ve', 1, antes) || pg_temp.rechazo('sacarla de la lista sin decir por qué', sin, 'por qué|motivo')
      || pg_temp.paso('sacarla de la lista', k) || pg_temp.n('ya no está', 0, despues);
END $f$;
CREATE FUNCTION pg_temp.c2_24() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); j jsonb; k jsonb;
BEGIN
  k := pg_temp.r('EN', format('SELECT to_jsonb(public.cambiar_transportista_recorrido(%s, %L::uuid))', pg_temp.ruta('CH'), pg_temp.u('C2')));
  IF k ? 'error' THEN RAISE EXCEPTION 'no se pasó: %', k; END IF;
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('sigue sin entregar', 'asignado', pg_temp.estado(p)) || pg_temp.n('pagado', 0, pg_temp.pagado(p)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'))
      || pg_temp.n('para revisar', 1000, (pg_temp.revisar(c)->0->>'monto')::numeric) || pg_temp.b('dice que es de otro chofer', pg_temp.revisar(c)->0->'motivos' ? 'otro_chofer');
END $f$;
CREATE FUNCTION pg_temp.c2_25() RETURNS text LANGUAGE plpgsql AS $f$
-- El cliente pagó la de hoy. La oficina lo carga desde la ficha, que lo pone en la más vieja, a la caja del chofer.
DECLARE c bigint := pg_temp.cliente(); v bigint := pg_temp.vieja(c, 10); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); j jsonb; k jsonb;
BEGIN
  k := pg_temp.r('AD', format('SELECT to_jsonb(public.registrar_pago_cliente_fifo(%s, 1000, ''efectivo'', public._tablero_hoy(), NULL, NULL, gen_random_uuid(), %L::uuid))', c, pg_temp.u('CH')));
  IF k ? 'error' THEN RAISE EXCEPTION 'no se cargó: %', k; END IF;
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH')) || pg_temp.n('debe la vieja', 0, pg_temp.debe(v))
      || pg_temp.n('debe la de hoy mientras tanto', 1000, pg_temp.debe(p)) || pg_temp.n('para revisar', 1000, (pg_temp.revisar(c)->0->>'monto')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c2_26() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'CH', 1); e jsonb; f jsonb; j jsonb; k jsonb;
BEGIN
  e := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)), 1);
  INSERT INTO public.recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id) VALUES (pg_temp.ruta('CH'), p, 1, 1);
  f := e || jsonb_build_object('recorrido_id', pg_temp.ruta('CH'), 'terminada_at', to_jsonb(now()));
  j := pg_temp.terminar('CH', f); k := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('la de hoy', j) || pg_temp.paso('la de ayer', k) || pg_temp.n('pagado', 1000, pg_temp.pagado(p)) || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(c))
      || pg_temp.n('las dos cajas juntas', 1000, pg_temp.caja('CH') + pg_temp.caja('CH', 1)) || pg_temp.n('para revisar', 1000, (pg_temp.revisar(c)->0->>'monto')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c2_27() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); q bigint := pg_temp.boleta(c, 10); e jsonb; f jsonb; j jsonb; k jsonb;
BEGIN
  e := pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo')); f := pg_temp.envio(q, pg_temp.pago(pg_temp.ef(1900), ARRAY[p, q]));
  j := pg_temp.terminar('CH', e); k := pg_temp.terminar('CH', f);
  RETURN pg_temp.paso('la primera', j) || pg_temp.paso('la segunda', k) || pg_temp.n('debe la primera', 0, pg_temp.debe(p)) || pg_temp.n('debe la segunda', 0, pg_temp.debe(q)) || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(c))
      || pg_temp.n('la caja del chofer', 1900, pg_temp.caja('CH')) || pg_temp.t('lo que cambió él mismo no va a revisar', 'cobrado', k->'cobro'->>'estado');
END $f$;
CREATE FUNCTION pg_temp.c2_28() RETURNS text LANGUAGE plpgsql AS $f$
-- El pedido bajó a 800 y el cobro de 1.000 quedó para revisar. El administrador lo mira; antes de que decida, el
-- encargado carga los 800 de la hoja. Aceptar lo que vio antes sumaría 1.800.
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); i bigint; h text; j jsonb; k jsonb;
BEGIN
  PERFORM pg_temp.r('AD', format('SELECT public.actualizar_pedido_items(%s, %L::jsonb, %L::uuid)', p,
         jsonb_build_array(jsonb_build_object('producto_id', pg_temp.x('fardo'), 'cantidad', 8, 'precio_unitario', 100)), pg_temp.u('AD')));
  j := pg_temp.r('CH', format('SELECT public.terminar_parada(%L::jsonb, gen_random_uuid())', e)); i := (j->'cobro'->>'revisar_id')::bigint;
  h := pg_temp.huella('cobros_para_revisar', i);
  PERFORM pg_temp.oficina('EN', p, pg_temp.ef(800));
  k := pg_temp.resolver('AD', i, 'aceptar', 'es otra plata', h);
  RETURN pg_temp.paso('terminar', j) || pg_temp.b('la lista trae la huella', h IS NOT NULL) || pg_temp.rechazo('aceptar lo que se vio antes', k, 'cambi') || pg_temp.n('la caja del chofer', 800, pg_temp.caja('CH'))
      || pg_temp.n('sigue para revisar', 1, jsonb_array_length(pg_temp.revisar(c))) || pg_temp.n('y ahora le muestra lo que ya hay', 800, (pg_temp.revisar(c)->0->>'ya_cargado')::numeric)
      || pg_temp.rechazo('decidir sin haber mirado', pg_temp.resolver('AD', i, 'aceptar', 'es otra plata', ''), 'cambi|mir');
END $f$;
CREATE FUNCTION pg_temp.c2_29() RETURNS text LANGUAGE plpgsql AS $f$
-- Vio $ 600 pagos y cobró 400. La oficina borró esos 600, que estaban mal, y cargó los 400 de la hoja: hay MENOS pagado
-- que lo que vio, y sin embargo es la misma plata.
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb; j jsonb;
BEGIN
  PERFORM pg_temp.oficina('EN', p, pg_temp.ef(600));
  e := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(400)));
  PERFORM pg_temp.rest('AD', format('DELETE FROM public.pagos WHERE pedido_id = %s', p)); PERFORM pg_temp.oficina('EN', p, pg_temp.ef(400));
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('pagado', 400, pg_temp.pagado(p)) || pg_temp.n('la caja del chofer', 400, pg_temp.caja('CH')) || pg_temp.n('para revisar', 400, (pg_temp.revisar(c)->0->>'monto')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c2_30() RETURNS text LANGUAGE plpgsql AS $f$
-- Con el papel al lado: la oficina cargó el fardo rechazado, y después llega el teléfono con el mismo fardo.
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); s numeric := pg_temp.stock(); e jsonb := pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(900))); j jsonb; k jsonb;
BEGIN
  k := pg_temp.r('EN', format('SELECT public.registrar_salvedad(%s, %s, 1, ''cliente_rechaza'', ''de la hoja'', NULL, true, gen_random_uuid())', p, pg_temp.renglon(p)));
  IF k ? 'error' THEN RAISE EXCEPTION 'no se registró: %', k; END IF;
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('el total', 900, pg_temp.total(p)) || pg_temp.n('vuelve al depósito uno solo', 1, pg_temp.stock() - s)
      || pg_temp.t('la entrega', 'sin_aplicar', j->>'entrega') || pg_temp.n('para revisar', 900, (pg_temp.revisar(c)->0->>'monto')::numeric);
END $f$;

-- ================================================================== 3 · anular un cobro completo =
INSERT INTO casos VALUES
 ('3.01','Un cobro simple'), ('3.02','Un cobro que se repartió en tres lados'), ('3.03','Con redondeo a favor del cliente'),
 ('3.04','Con redondeo a favor nuestro'), ('3.05','Lo que quedó a favor ya lo usó otra boleta'), ('3.06','Lo que quedó a favor se usó en parte'),
 ('3.07','Con la caja cerrada'), ('3.08','Con la caja en disconformidad'), ('3.09','Con la caja reabierta'),
 ('3.10','Efectivo y transferencia sin verificar'), ('3.11','Una transferencia que ya entró'), ('3.12','Sin motivo'), ('3.13','Quién puede'),
 ('3.14','Dos veces'), ('3.15','Anularlo y volver a cobrar bien'), ('3.16','Una salvedad anulada después no revive la plata'),
 ('3.17','No toca los otros cobros del cliente'), ('3.18','Una transferencia marcada «no entró»'),
 ('3.19','Una transferencia que no había entrado y después apareció');
CREATE FUNCTION pg_temp.c3_01() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint; j jsonb;
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(1000)); i := pg_temp.cobro_de(p);
  j := pg_temp.anular('AD', i, 'cobro mal cargado');
  RETURN pg_temp.paso('anular', j) || pg_temp.n('debe', 1000, pg_temp.debe(p)) || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(c)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'))
      || pg_temp.t('queda anotado quién, cuánto y por qué', pg_temp.u('AD') || ' 1000 cobro mal cargado',
                   (SELECT anulado_por || ' ' || trim_scale(monto) || ' ' || motivo FROM public.cobros_anulados WHERE cobro_id = i));
END $f$;
CREATE FUNCTION pg_temp.c3_02() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); v bigint := pg_temp.vieja(c, 5); p bigint := pg_temp.boleta(c, 10); j jsonb; antes text;
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(1700));
  antes := pg_temp.n('antes: a favor', 200, pg_temp.a_favor(c)) || pg_temp.n('antes: la caja', 1700, pg_temp.caja('CH'));
  j := pg_temp.anular('AD', pg_temp.cobro_de(p));
  RETURN antes || pg_temp.paso('anular', j) || pg_temp.n('debe la de hoy', 1000, pg_temp.debe(p)) || pg_temp.n('debe la vieja', 500, pg_temp.debe(v))
      || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(c)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH')) || pg_temp.n('pagos que quedan', 0, pg_temp.cobros(c));
END $f$;
CREATE FUNCTION pg_temp.c3_03() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb; antes text;
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(950)); antes := pg_temp.n('antes: debe', 0, pg_temp.debe(p));
  j := pg_temp.anular('AD', pg_temp.cobro_de(p));
  RETURN antes || pg_temp.paso('anular', j) || pg_temp.n('debe', 1000, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c3_04() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb; antes text;
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(1050)); antes := pg_temp.n('antes: la caja', 1050, pg_temp.caja('CH'));
  j := pg_temp.anular('AD', pg_temp.cobro_de(p));
  RETURN antes || pg_temp.paso('anular', j) || pg_temp.n('debe', 1000, pg_temp.debe(p)) || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(pg_temp.de(p)))
      || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c3_05() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); q bigint; j jsonb; antes text; i bigint;
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(1200)); i := pg_temp.cobro_de(p);
  q := pg_temp.boleta(c, 2);
  antes := pg_temp.n('antes: la nueva nació paga con lo que tenía a favor', 0, pg_temp.debe(q));
  j := pg_temp.anular('AD', i);
  RETURN antes || pg_temp.paso('anular', j) || pg_temp.n('debe la primera', 1000, pg_temp.debe(p)) || pg_temp.n('debe la nueva', 200, pg_temp.debe(q))
      || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(c)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c3_06() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); q bigint; j jsonb; antes text; i bigint;
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(1200)); i := pg_temp.cobro_de(p);
  q := pg_temp.boleta(c, 1);
  antes := pg_temp.n('antes: debe la nueva', 0, pg_temp.debe(q)) || pg_temp.n('antes: a favor', 100, pg_temp.a_favor(c));
  j := pg_temp.anular('AD', i);
  RETURN antes || pg_temp.paso('anular', j) || pg_temp.n('debe la primera', 1000, pg_temp.debe(p)) || pg_temp.n('debe la nueva', 100, pg_temp.debe(q))
      || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(c)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'));
END $f$;
-- Cobra p en efectivo y cierra la caja de hoy del chofer.
CREATE FUNCTION pg_temp.cobrada_y_cerrada(p bigint, p_de_menos numeric DEFAULT 0) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE j jsonb;
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(1000));
  PERFORM pg_temp.rest('CH', format('UPDATE public.pedidos SET estado = ''entregado'', fecha_entrega = now() WHERE id = %s', p));
  j := pg_temp.r('AD', format('SELECT public.confirmar_rendicion(%L::date, %L::uuid, %L, %L::jsonb, ''prueba'')', pg_temp.hoy(), pg_temp.u('CH'),
         CASE WHEN p_de_menos = 0 THEN 'confirmada' ELSE 'disconformidad' END, jsonb_build_object('vistos', '[]'::jsonb, 'efectivo_contado', 1000 - p_de_menos)));
  IF j ? 'error' THEN RAISE EXCEPTION 'no cerró: %', j; END IF;
  RETURN pg_temp.cobro_de(p);
END $f$;
CREATE FUNCTION pg_temp.c3_07() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.cobrada_y_cerrada(p); j jsonb;
BEGIN
  j := pg_temp.anular('AD', i);
  RETURN pg_temp.rechazo('anular con la caja cerrada', j, 'caja|rendici|cerrad') || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH'))
      || pg_temp.t('la caja', 'confirmada', pg_temp.caja_estado('CH'));
END $f$;
CREATE FUNCTION pg_temp.c3_08() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.cobrada_y_cerrada(p, 100); j jsonb;
BEGIN
  j := pg_temp.anular('AD', i);
  RETURN pg_temp.rechazo('anular con la caja en disconformidad', j, 'caja|rendici|cerrad|disconform') || pg_temp.n('debe', 0, pg_temp.debe(p))
      || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c3_09() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.cobrada_y_cerrada(p); j jsonb; k jsonb;
BEGIN
  k := pg_temp.reabrir('AD', 'CH');
  j := pg_temp.anular('AD', i);
  RETURN pg_temp.paso('reabrir', k) || pg_temp.paso('anular', j) || pg_temp.n('debe', 1000, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c3_10() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); j jsonb; antes text; t bigint;
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(600) || pg_temp.tr(400)); t := pg_temp.transf(c); antes := pg_temp.n('antes: a verificar', 400, pg_temp.a_verificar(c));
  j := pg_temp.anular('AD', pg_temp.cobro_de(p));
  RETURN antes || pg_temp.paso('anular', j) || pg_temp.n('debe', 1000, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH')) || pg_temp.n('transferencia a verificar', 0, pg_temp.a_verificar(c))
      || pg_temp.rechazo('marcar que entró una transferencia anulada', pg_temp.r('AD', format('SELECT public.marcar_transferencia(%s, ''entro'')', t)), '.');
END $f$;
CREATE FUNCTION pg_temp.c3_11() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); j jsonb; k jsonb;
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(600) || pg_temp.tr(400));
  k := pg_temp.r('AD', format('SELECT public.marcar_transferencia(%s, ''entro'')', pg_temp.transf(c)));
  IF k ? 'error' THEN RAISE EXCEPTION 'no se marcó: %', k; END IF;
  j := pg_temp.anular('AD', pg_temp.cobro_de(p));
  RETURN pg_temp.rechazo('anular un cobro con una transferencia que entró', j, 'entr[óo]') || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja del chofer (nada a medias)', 600, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c3_12() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint;
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(1000)); i := pg_temp.cobro_de(p);
  RETURN pg_temp.rechazo('anular sin motivo', pg_temp.anular('AD', i, '   '), 'por qué|motivo') || pg_temp.n('debe', 0, pg_temp.debe(p));
END $f$;
CREATE FUNCTION pg_temp.c3_13() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint; k text; v text := '';
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(1000)); i := pg_temp.cobro_de(p);
  FOREACH k IN ARRAY ARRAY['CH', 'PV', 'DE', 'AX', 'EN'] LOOP
    v := v || pg_temp.no_puede(CASE k WHEN 'CH' THEN 'el chofer' WHEN 'PV' THEN 'un preventista' WHEN 'DE' THEN 'depósito' WHEN 'EN' THEN 'un encargado' ELSE 'un administrador de otra sucursal' END
                              || ' anula un cobro', pg_temp.anular(k, i));
  END LOOP;
  RETURN v || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c3_14() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint; j jsonb;
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(1000)); i := pg_temp.cobro_de(p);
  PERFORM pg_temp.anular('AD', i); j := pg_temp.anular('A2', i);
  RETURN pg_temp.paso('la segunda vez', j) || pg_temp.n('debe', 1000, pg_temp.debe(p)) || pg_temp.t('avisa que ya estaba', 'true', j->>'ya_anulado')
      || pg_temp.b('un cobro que no existe se rechaza', pg_temp.anular('AD', 987654321) ? 'error');
END $f$;
CREATE FUNCTION pg_temp.c3_15() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb; k jsonb;
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(1000));
  j := pg_temp.anular('AD', pg_temp.cobro_de(p)); k := pg_temp.oficina('EN', p, pg_temp.ef(800));
  RETURN pg_temp.paso('anular', j) || pg_temp.paso('volver a cobrar', k) || pg_temp.n('debe', 200, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 800, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c3_16() RETURNS text LANGUAGE plpgsql AS $f$
-- Pagó $ 1.500 por la de hoy y la vieja. Después devuelve la de hoy entera: su parte ($ 1.000) se recorta del cobro.
-- Se anula el cobro, y después se anula la devolución: la boleta vuelve a deber, y la plata anulada no revive.
DECLARE c bigint := pg_temp.cliente(); v bigint := pg_temp.vieja(c, 5); p bigint := pg_temp.boleta(c, 10); i bigint; s jsonb; j jsonb; k jsonb; antes text;
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[v, p], pg_temp.ef(1500)); i := pg_temp.cobro_de(v);
  PERFORM pg_temp.rest('CH', format('UPDATE public.pedidos SET estado = ''entregado'', fecha_entrega = now() WHERE id = %s', p));
  s := pg_temp.r('AD', format('SELECT public.registrar_salvedad(%s, %s, 10, ''cliente_rechaza'', ''prueba'', NULL, true, NULL)', p, pg_temp.renglon(p)));
  IF s ? 'error' THEN RAISE EXCEPTION 'no se registró: %', s; END IF;
  antes := pg_temp.n('antes: la caja', 500, pg_temp.caja('CH'));
  j := pg_temp.anular('AD', i);
  k := pg_temp.r('AD', format('SELECT public.anular_salvedad(%s, ''prueba'')', (SELECT max(id) FROM public.salvedades_items WHERE pedido_id = p)));
  RETURN antes || pg_temp.paso('anular el cobro', j) || pg_temp.paso('anular la salvedad', k) || pg_temp.n('el total', 1000, pg_temp.total(p)) || pg_temp.n('debe la de hoy', 1000, pg_temp.debe(p))
      || pg_temp.n('debe la vieja', 500, pg_temp.debe(v)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c3_17() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint; j jsonb;
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(300)); i := pg_temp.cobro_de(p);
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(400));
  j := pg_temp.anular('AD', i);
  RETURN pg_temp.paso('anular', j) || pg_temp.n('debe', 600, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 400, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c3_18() RETURNS text LANGUAGE plpgsql AS $f$
-- Ya se decidió quién la debe: primero se deshace eso, si no «apareció la plata» reviviría un pedazo del cobro anulado.
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); j jsonb; k jsonb; i bigint;
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(600) || pg_temp.tr(400)); i := pg_temp.cobro_de(p);
  k := pg_temp.r('AD', format('SELECT public.marcar_transferencia(%s, ''no_entro'', ''cliente'', ''prueba'')', pg_temp.transf(c)));
  IF k ? 'error' THEN RAISE EXCEPTION 'no se marcó: %', k; END IF;
  j := pg_temp.anular('AD', i);
  RETURN pg_temp.rechazo('anular con la transferencia ya decidida', j, 'entr[óo]') || pg_temp.n('debe', 400, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 600, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c3_19() RETURNS text LANGUAGE plpgsql AS $f$
-- La plata está en el banco: el cobro no se puede anular por la mitad.
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); j jsonb; k jsonb; i bigint; t bigint;
BEGIN
  PERFORM pg_temp.cobrar('CH', ARRAY[p], pg_temp.ef(600) || pg_temp.tr(400)); i := pg_temp.cobro_de(p); t := pg_temp.transf(c);
  PERFORM pg_temp.r('AD', format('SELECT public.marcar_transferencia(%s, ''no_entro'', ''cliente'', ''prueba'')', t));
  k := pg_temp.r('AD', format('SELECT public.deshacer_no_entro_transferencia(%s, ''apareció'')', t));
  IF k ? 'error' THEN RAISE EXCEPTION 'no se deshizo: %', k; END IF;
  j := pg_temp.anular('AD', i);
  RETURN pg_temp.rechazo('anular un cobro con una transferencia que entró', j, 'entr[óo]') || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja del chofer (nada a medias)', 600, pg_temp.caja('CH'));
END $f$;

-- ================================================================== 4 · corregir después de «Terminar parada» =
INSERT INTO casos VALUES
 ('4.01','Mientras está pendiente no cambia nada'), ('4.02','«Puse mal la plata»: eran $ 800'), ('4.03','Con plata, sólo la acepta un administrador'),
 ('4.04','Sin plata, la acepta el encargado'), ('4.05','La oficina la rechaza'), ('4.06','«Puse mal lo que rechazó»: la plata está bien'),
 ('4.07','«No se entregó»'), ('4.08','«Sí se entregó»'), ('4.09','«No era esta parada»'), ('4.10','Cambia el pedido antes de que lo miren'),
 ('4.11','Quién puede pedirla'), ('4.12','Con la caja cerrada'), ('4.13','Un pedido imposible'), ('4.14','El cobro estaba para revisar'),
 ('4.15','Había perdido un regalo'), ('4.16','Aceptarla dos veces'), ('4.17','La transferencia ya había entrado'), ('4.18','El pedido repetido por mala señal'),
 ('4.19','Una parada de ayer'), ('4.20','La boleta cambió después de la parada'),
 ('4.21','Su cobro ya se había descartado'), ('4.22','Su cobro ya se había aceptado'), ('4.23','La oficina ya lo había corregido por su cuenta'),
 ('4.24','«No era esta parada» y el mismo envío llega de nuevo'), ('4.25','Cambió algo desde que el administrador la miró'),
 ('4.26','La hoja de ruta ya estaba completa');
CREATE FUNCTION pg_temp.c4_01() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); j jsonb; o jsonb;
BEGIN
  j := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(800)))); o := pg_temp.correcciones(i, 'EN')->0;
  RETURN pg_temp.paso('pedir', j) || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH'))
      || pg_temp.t('el chofer la ve', 'pendiente', pg_temp.mia('CH', i)->'correccion'->>'estado') || pg_temp.t('la oficina ve el motivo', 'plata', o->>'motivo')
      || pg_temp.n('y cuánto efectivo había', 1000, (o->>'efectivo_antes')::numeric) || pg_temp.n('y cuánto dice ahora', 800, (o->>'efectivo_despues')::numeric)
      || pg_temp.t('y que mueve plata', 'true', o->>'mueve_plata');
END $f$;
CREATE FUNCTION pg_temp.c4_02() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); j jsonb; k jsonb;
BEGIN
  j := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(800))));
  k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN pg_temp.paso('pedir', j) || pg_temp.paso('aceptar', k) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('debe', 200, pg_temp.debe(p))
      || pg_temp.n('la caja del chofer', 800, pg_temp.caja('CH')) || pg_temp.n('cobros', 1, pg_temp.cobros(pg_temp.de(p))) || pg_temp.t('el chofer la ve', 'aceptada', pg_temp.mia('CH', i)->'correccion'->>'estado');
END $f$;
CREATE FUNCTION pg_temp.c4_03() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); j jsonb; v text := ''; k text; c bigint;
BEGIN
  j := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(800)))); c := (j->>'correccion_id')::bigint;
  FOREACH k IN ARRAY ARRAY['EN', 'CH', 'PV', 'DE', 'AX'] LOOP v := v || pg_temp.no_puede(k || ' acepta una corrección con plata', pg_temp.aceptar(k, c)); END LOOP;
  RETURN pg_temp.paso('pedir', j) || v || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH')) || pg_temp.n('sigue pendiente', 1, jsonb_array_length(pg_temp.correcciones(i)));
END $f$;
CREATE FUNCTION pg_temp.c4_04() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p)); j jsonb; k jsonb; s numeric := pg_temp.stock();
BEGIN
  j := pg_temp.corregir('CH', i, 'mercaderia', pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo')));
  k := pg_temp.aceptar('EN', (j->>'correccion_id')::bigint);
  RETURN pg_temp.paso('pedir', j) || pg_temp.t('no mueve plata', 'false', j->>'mueve_plata') || pg_temp.paso('aceptar', k) || pg_temp.n('el total', 900, pg_temp.total(p))
      || pg_temp.n('debe', 900, pg_temp.debe(p)) || pg_temp.n('vuelve al depósito', 1, pg_temp.stock() - s) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c4_05() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); j jsonb; k jsonb; sin jsonb; c bigint;
BEGIN
  j := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(800)))); c := (j->>'correccion_id')::bigint;
  sin := pg_temp.aceptar('EN', c, false, ' ');
  k := pg_temp.aceptar('EN', c, false, 'el cliente dice que pagó mil');
  RETURN pg_temp.paso('pedir', j) || pg_temp.rechazo('rechazarla sin motivo', sin, 'por qué|motivo') || pg_temp.paso('rechazarla', k) || pg_temp.n('debe', 0, pg_temp.debe(p))
      || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH')) || pg_temp.t('el chofer la ve', 'rechazada', pg_temp.mia('CH', i)->'correccion'->>'estado')
      || pg_temp.t('y por qué', 'el cliente dice que pagó mil', pg_temp.mia('CH', i)->'correccion'->>'resuelto_motivo') || pg_temp.n('pendientes', 0, jsonb_array_length(pg_temp.correcciones(i)));
END $f$;
CREATE FUNCTION pg_temp.c4_06() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); j jsonb; k jsonb;
BEGIN
  j := pg_temp.corregir('CH', i, 'mercaderia', pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(1000))));
  k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN pg_temp.paso('pedir', j) || pg_temp.t('mueve plata (el cliente queda con saldo)', 'true', j->>'mueve_plata') || pg_temp.paso('aceptar', k) || pg_temp.n('el total', 900, pg_temp.total(p))
      || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('le queda a favor', 100, pg_temp.a_favor(c)) || pg_temp.n('la caja del chofer no cambia', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c4_07() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); j jsonb; k jsonb;
BEGIN
  j := pg_temp.corregir('CH', i, 'no_se_entrego', pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}'));
  k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN pg_temp.paso('pedir', j) || pg_temp.paso('aceptar', k) || pg_temp.t('la boleta', 'pendiente', pg_temp.estado(p)) || pg_temp.t('la parada', 'no_entregado', pg_temp.parada_ruta(p))
      || pg_temp.t('va de nuevo', (pg_temp.hoy() + 1)::text, (SELECT fecha_entrega_programada::text FROM public.pedidos WHERE id = p))
      || pg_temp.n('debe', 1000, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c4_08() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint; j jsonb; k jsonb;
BEGIN
  i := pg_temp.hecha('CH', pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}'));
  j := pg_temp.corregir('CH', i, 'si_se_entrego', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))));
  k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN pg_temp.paso('pedir', j) || pg_temp.paso('aceptar', k) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.t('la parada', 'entregado', pg_temp.parada_ruta(p))
      || pg_temp.t('la entregó él', pg_temp.u('CH')::text, (SELECT transportista_id::text FROM public.pedidos WHERE id = p))
      || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c4_09() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(900)));
        i bigint := pg_temp.hecha('CH', e); j jsonb; k jsonb; v text; l jsonb;
BEGIN
  j := pg_temp.corregir('CH', i, 'no_era_esta', NULL);
  k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  v := pg_temp.paso('pedir', j) || pg_temp.paso('aceptar', k) || pg_temp.t('la boleta vuelve a estar sin marcar', 'asignado', pg_temp.estado(p)) || pg_temp.t('la parada', 'pendiente', pg_temp.parada_ruta(p))
      || pg_temp.n('el total', 1000, pg_temp.total(p)) || pg_temp.n('pagado', 0, pg_temp.pagado(p)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'));
  l := pg_temp.r('CH', format('SELECT public.terminar_parada(%L::jsonb, gen_random_uuid())', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))));
  RETURN v || pg_temp.paso('después la termina de verdad', l) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('la caja del chofer al final', 1000, pg_temp.caja('CH'));
END $f$;
-- La caja se mira en una sentencia aparte: en la misma en que se acepta, da la de antes.
CREATE FUNCTION pg_temp.c4_10b(b jsonb) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text; BEGIN v := pg_temp.paso('aceptar la última', pg_temp.aceptar('AD', (b->>'correccion_id')::bigint)); RETURN v || pg_temp.n('la caja del chofer', 700, pg_temp.caja('CH')); END $f$;
CREATE FUNCTION pg_temp.c4_10() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); a jsonb; b jsonb; k jsonb; viejo jsonb;
BEGIN
  a := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(800))));
  b := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(700))));
  k := to_jsonb(jsonb_array_length(pg_temp.correcciones(i)));
  viejo := pg_temp.aceptar('AD', (a->>'correccion_id')::bigint);
  RETURN pg_temp.paso('el segundo pedido', b) || pg_temp.n('hay una sola pendiente', 1, k::text::numeric) || pg_temp.rechazo('aceptar la que ya no vale', viejo, 'reemplaz|cambi')
      || pg_temp.n('la caja no se movió', 1000, pg_temp.caja('CH')) || pg_temp.c4_10b(b);
END $f$;
CREATE FUNCTION pg_temp.c4_11() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(800))); v text := ''; k text;
BEGIN
  FOREACH k IN ARRAY ARRAY['C2', 'PV', 'DE', 'CX'] LOOP v := v || pg_temp.no_puede(k || ' pide corregir la parada de otro', pg_temp.corregir(k, i, 'plata', e)); END LOOP;
  RETURN v || pg_temp.rechazo('un motivo que no existe', pg_temp.corregir('CH', i, 'cualquiera', e), '^22023') || pg_temp.rechazo('«Otra cosa» sin decir qué', pg_temp.corregir('CH', i, 'otra', e, ' '), '^22023')
      || pg_temp.n('ninguna pendiente', 0, jsonb_array_length(pg_temp.correcciones(i)));
END $f$;
CREATE FUNCTION pg_temp.c4_12() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); j jsonb; k jsonb; l jsonb; c bigint; v text; z jsonb;
BEGIN
  j := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(800)))); c := (j->>'correccion_id')::bigint;
  z := pg_temp.cerrar_igual('AD', 'CH');
  k := pg_temp.aceptar('AD', c);
  v := pg_temp.paso('pedir', j) || pg_temp.paso('cerrar', z) || pg_temp.rechazo('aceptarla con la caja cerrada', k, 'caja|rendici|cerrad') || pg_temp.n('la caja no se movió', 1000, pg_temp.caja('CH'))
      || pg_temp.n('sigue pendiente', 1, jsonb_array_length(pg_temp.correcciones(i)));
  PERFORM pg_temp.reabrir('AD', 'CH'); l := pg_temp.aceptar('AD', c);
  RETURN v || pg_temp.paso('aceptarla con la caja reabierta', l) || pg_temp.n('la caja del chofer', 800, pg_temp.caja('CH')) || pg_temp.n('debe', 200, pg_temp.debe(p));
END $f$;
CREATE FUNCTION pg_temp.c4_13() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); j jsonb; k jsonb;
BEGIN
  j := pg_temp.corregir('CH', i, 'mercaderia', pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 11, 'rechazo') || pg_temp.pago(pg_temp.ef(1000))));
  k := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(-5))));
  RETURN pg_temp.rechazo('pedir que rechazó 11 de 10', j) || pg_temp.rechazo('pedir un cobro negativo', k) || pg_temp.n('ninguna pendiente', 0, jsonb_array_length(pg_temp.correcciones(i)))
      || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH')) || pg_temp.n('el total', 1000, pg_temp.total(p));
END $f$;
CREATE FUNCTION pg_temp.c4_14() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); r bigint := pg_temp.arma_revisar(p); i bigint; j jsonb; k jsonb;
BEGIN
  SELECT (x->>'parada_id')::bigint INTO i FROM jsonb_array_elements(pg_temp.revisar(c)) x LIMIT 1;
  j := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(800))));
  k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN pg_temp.paso('pedir', j) || pg_temp.paso('aceptar', k) || pg_temp.n('sigue habiendo uno solo para revisar', 1, jsonb_array_length(pg_temp.revisar(c)))
      || pg_temp.n('y es por', 800, (pg_temp.revisar(c)->0->>'monto')::numeric) || pg_temp.n('la caja del chofer (lo que cargó la oficina)', 1000, pg_temp.caja('CH')) || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(c));
END $f$;
CREATE FUNCTION pg_temp.c4_15() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10, 'CH', 0, 1); e jsonb := pg_temp.envio(p); i bigint; j jsonb; k jsonb; n int;
BEGIN
  i := pg_temp.hecha('CH', e || pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(900)));
  j := pg_temp.corregir('CH', i, 'mercaderia', e || pg_temp.pago(pg_temp.ef(1000)));
  k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN pg_temp.paso('pedir', j) || pg_temp.rechazo('aceptarla devuelve un regalo: se hace a mano', k, 'regalo|promo') || pg_temp.n('el total', 900, pg_temp.total(p)) || pg_temp.n('debe', 0, pg_temp.debe(p))
      || pg_temp.n('la caja del chofer', 900, pg_temp.caja('CH')) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('sigue pendiente', 1, jsonb_array_length(pg_temp.correcciones(i)));
END $f$;
CREATE FUNCTION pg_temp.c4_16() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); j jsonb; k jsonb;
BEGIN
  j := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(800))));
  PERFORM pg_temp.aceptar('AD', (j->>'correccion_id')::bigint); k := pg_temp.aceptar('A2', (j->>'correccion_id')::bigint);
  RETURN pg_temp.paso('la segunda vez', k) || pg_temp.t('avisa que ya estaba', 'true', k->>'ya_resuelta') || pg_temp.n('debe', 200, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 800, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c4_17() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.tr(1000)))); j jsonb; k jsonb;
BEGIN
  PERFORM pg_temp.r('AD', format('SELECT public.marcar_transferencia(%L::bigint, ''entro'')', pg_temp.transf(c)));
  j := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN pg_temp.paso('pedir', j) || pg_temp.rechazo('decir que fue efectivo cuando la transferencia entró', k, 'entr[óo]') || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c4_18() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(800)));
        u uuid := gen_random_uuid(); j jsonb; k jsonb; l jsonb;
BEGIN
  j := pg_temp.corregir('CH', i, 'plata', e, NULL, u); PERFORM pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  k := pg_temp.corregir('CH', i, 'plata', e, NULL, u);     -- llega de nuevo cuando ya la aceptaron
  RETURN pg_temp.paso('el repetido', k) || pg_temp.t('es el mismo pedido', j->>'correccion_id', k->>'correccion_id') || pg_temp.n('ninguna pendiente', 0, jsonb_array_length(pg_temp.correcciones(i)))
      || pg_temp.n('la caja del chofer', 800, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c4_19() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10, 'CH', 1); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)), 1)); j jsonb; k jsonb;
BEGIN
  j := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(800)), 1)); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN pg_temp.paso('pedir', j) || pg_temp.paso('aceptar', k) || pg_temp.n('la caja de ayer', 800, pg_temp.caja('CH', 1)) || pg_temp.n('la caja de hoy', 0, pg_temp.caja('CH')) || pg_temp.n('debe', 200, pg_temp.debe(p))
      || pg_temp.t('la entrega sigue siendo de ayer', (pg_temp.hoy() - 1)::text, (SELECT ((fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date)::text FROM public.pedidos WHERE id = p));
END $f$;
CREATE FUNCTION pg_temp.c4_20() RETURNS text LANGUAGE plpgsql AS $f$
-- Después de la parada, la oficina le cobró otros $ 100 de la misma boleta. Aceptar la corrección no se los lleva.
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(600)))); j jsonb; k jsonb;
BEGIN
  j := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(500)))); PERFORM pg_temp.oficina('EN', p, pg_temp.ef(100), 'EN');
  k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN pg_temp.paso('pedir', j) || pg_temp.paso('aceptar', k) || pg_temp.n('pagado', 600, pg_temp.pagado(p)) || pg_temp.n('debe', 400, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 500, pg_temp.caja('CH'))
      || pg_temp.n('la caja de la oficina', 100, pg_temp.caja('EN'));
END $f$;
CREATE FUNCTION pg_temp.la_parada(c bigint) RETURNS bigint LANGUAGE sql AS $f$
  SELECT (x->>'parada_id')::bigint FROM jsonb_array_elements(pg_temp.revisar(c)) x LIMIT 1 $f$;
CREATE FUNCTION pg_temp.c4_21() RETURNS text LANGUAGE plpgsql AS $f$
-- Era la misma plata que cargó la oficina. La corrección del chofer no puede sumar un cobro encima del de la oficina.
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); r bigint := pg_temp.arma_revisar(p); i bigint := pg_temp.la_parada(c); j jsonb; k jsonb;
BEGIN
  PERFORM pg_temp.resolver('AD', r, 'descartar', 'es la misma plata');
  j := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(900)))); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN pg_temp.paso('pedir', j) || pg_temp.rechazo('aceptarla sumaría sobre el cobro de la oficina', k, 'oficina|descart') || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH')) || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(c))
      || pg_temp.n('sigue pendiente', 1, jsonb_array_length(pg_temp.correcciones(i)));
END $f$;
CREATE FUNCTION pg_temp.c4_22() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); r bigint := pg_temp.arma_revisar(p); i bigint := pg_temp.la_parada(c); j jsonb; k jsonb; antes text;
BEGIN
  PERFORM pg_temp.resolver('AD', r, 'aceptar', 'es otra plata'); antes := pg_temp.n('antes: la caja', 2000, pg_temp.caja('CH'));
  j := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(800)))); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN antes || pg_temp.paso('pedir', j) || pg_temp.paso('aceptar', k) || pg_temp.n('la caja del chofer', 1800, pg_temp.caja('CH')) || pg_temp.n('le queda a favor', 800, pg_temp.a_favor(c)) || pg_temp.n('pagado', 1000, pg_temp.pagado(p));
END $f$;
CREATE FUNCTION pg_temp.c4_23() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); j jsonb; k jsonb;
BEGIN
  j := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(800))));
  PERFORM pg_temp.anular('AD', pg_temp.cobro_de(p)); PERFORM pg_temp.oficina('EN', p, pg_temp.ef(800));
  k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN pg_temp.paso('pedir', j) || pg_temp.rechazo('aceptarla después de que la oficina la arregló', k, 'anul|cambi') || pg_temp.n('la caja del chofer', 800, pg_temp.caja('CH')) || pg_temp.n('debe', 200, pg_temp.debe(p));
END $f$;
CREATE FUNCTION pg_temp.c4_24() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); i bigint := pg_temp.hecha('CH', e); j jsonb; k jsonb; l jsonb;
BEGIN
  j := pg_temp.corregir('CH', i, 'no_era_esta', NULL); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  l := pg_temp.r('CH', format('SELECT public.terminar_parada(%L::jsonb, gen_random_uuid())', e));     -- lo mismo, con otra clave
  RETURN pg_temp.paso('pedir', j) || pg_temp.paso('aceptar', k) || pg_temp.t('avisa que ya se corrigió', 'true', l->>'ya_corregida') || pg_temp.t('la boleta sigue sin marcar', 'asignado', pg_temp.estado(p))
      || pg_temp.n('pagado', 0, pg_temp.pagado(p)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH')) || pg_temp.n('nada para revisar', 0, jsonb_array_length(pg_temp.revisar(c)));
END $f$;
CREATE FUNCTION pg_temp.c4_25() RETURNS text LANGUAGE plpgsql AS $f$
-- Mandó 600 y pide corregir a 1.000. El administrador la mira; antes de que decida, el encargado carga los 400 que faltaban.
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(600)))); j jsonb; k jsonb; h text;
BEGIN
  j := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); h := pg_temp.huella('correcciones', (j->>'correccion_id')::bigint);
  PERFORM pg_temp.oficina('EN', p, pg_temp.ef(400)); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint, true, NULL, h);
  RETURN pg_temp.paso('pedir', j) || pg_temp.b('la lista trae la huella', h IS NOT NULL) || pg_temp.rechazo('aceptar lo que se vio antes', k, 'cambi') || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH'))
      || pg_temp.n('y ahora le muestra lo que se cargó después', 400, (pg_temp.correcciones(i)->0->>'cargado_despues')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c4_26() RETURNS text LANGUAGE plpgsql AS $f$
-- Al terminar la última parada la hoja se completa: las correcciones llegan casi siempre después.
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); q bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint; w bigint; j jsonb; k jsonb; l jsonb; m jsonb;
BEGIN
  i := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); w := pg_temp.hecha('CH', pg_temp.envio(q, pg_temp.pago(pg_temp.ef(1000))));
  UPDATE public.recorridos SET estado = 'completado' WHERE id = pg_temp.ruta('CH');
  j := pg_temp.corregir('CH', i, 'no_se_entrego', pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}')); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  l := pg_temp.corregir('CH', w, 'no_era_esta', NULL); m := pg_temp.aceptar('AD', (l->>'correccion_id')::bigint);
  RETURN pg_temp.paso('no se entregó', k) || pg_temp.paso('no era esta', m) || pg_temp.t('la primera', 'pendiente', pg_temp.estado(p)) || pg_temp.t('la segunda, sin marcar', 'asignado', pg_temp.estado(q))
      || pg_temp.t('la hoja vuelve a estar en curso', 'en_curso', (SELECT estado::text FROM public.recorridos WHERE id = pg_temp.ruta('CH'))) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH'));
END $f$;

-- ================================================================== 5 · cerrar la caja sin noticias del teléfono =
INSERT INTO casos VALUES
 ('5.01','Faltan paradas sin marcar y no dice por qué'), ('5.02','Con el motivo, se cierra'), ('5.03','Después llega el teléfono'),
 ('5.04','Todo terminado: se cierra como siempre'), ('5.05','Un chofer con la pantalla de hoy'), ('5.06','El teléfono avisó que le quedaban dos sin mandar'),
 ('5.07','Queda un cobro para revisar'), ('5.08','Queda un cobro en la hoja sin cargar'), ('5.09','Un motivo vacío'), ('5.10','La oficina ve desde cuándo no hay contacto'),
 ('5.11','Quién puede avisar y quién puede ver'), ('5.12','Se reabre la caja y se aplica lo que quedó afuera'),
 ('5.13','Aceptado después, se reparte igual que en el momento'), ('5.14','Se acepta con la caja de hoy cerrada'), ('5.15','El cobro de la hoja no era nada: se saca de la lista');
CREATE FUNCTION pg_temp.dos_paradas() RETURNS bigint[] LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); q bigint := pg_temp.boleta(pg_temp.cliente(), 10);
BEGIN
  PERFORM pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))));
  RETURN ARRAY[p, q];
END $f$;
CREATE FUNCTION pg_temp.c5_01() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); j jsonb;
BEGIN
  j := pg_temp.cerrar('EN', 'CH');
  RETURN pg_temp.rechazo('cerrar con una parada sin marcar y sin motivo', j, 'sin marcar') || pg_temp.t('la caja', 'abierta', pg_temp.caja_estado('CH'));
END $f$;
CREATE FUNCTION pg_temp.c5_02() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); j jsonb;
BEGIN
  j := pg_temp.cerrar_igual('EN', 'CH');
  RETURN pg_temp.paso('cerrar', j) || pg_temp.t('la caja', 'confirmada', pg_temp.caja_estado('CH')) || pg_temp.n('lo que entregó', 1000, pg_temp.caja('CH'))
      || pg_temp.t('queda el motivo', 'prueba: se rompió el teléfono', (SELECT to_jsonb(r)->>'motivo_incompleta' FROM public.rendiciones_control r WHERE transportista_id = pg_temp.u('CH') AND fecha = pg_temp.hoy()))
      || pg_temp.t('la otra boleta sigue sin marcar', 'asignado', pg_temp.estado(b[2]));
END $f$;
CREATE FUNCTION pg_temp.c5_03() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); e jsonb := pg_temp.envio(b[2], pg_temp.pago(pg_temp.ef(1000))); j jsonb; o jsonb;
BEGIN
  PERFORM pg_temp.cerrar_igual('AD', 'CH');
  j := pg_temp.r('CH', format('SELECT public.terminar_parada(%L::jsonb, gen_random_uuid())', e));
  SELECT x INTO o FROM jsonb_array_elements(COALESCE(pg_temp.pendientes()->'entregas_sin_aplicar', '[]')) x WHERE (x->>'pedido_id')::bigint = b[2];
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('la caja cerrada no cambia', 1000, pg_temp.caja('CH')) || pg_temp.t('la caja', 'confirmada', pg_temp.caja_estado('CH')) || pg_temp.n('pagado', 0, pg_temp.pagado(b[2]))
      || pg_temp.n('para revisar', 1000, (pg_temp.revisar(pg_temp.de(b[2]))->0->>'monto')::numeric) || pg_temp.b('dice que la caja está cerrada', pg_temp.revisar(pg_temp.de(b[2]))->0->'motivos' ? 'caja_cerrada')
      || pg_temp.t('la entrega', 'sin_aplicar', j->>'entrega') || pg_temp.b('la oficina ve la entrega que falta', o IS NOT NULL);
END $f$;
CREATE FUNCTION pg_temp.c5_04() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); j jsonb;
BEGIN
  PERFORM pg_temp.hecha('CH', pg_temp.envio(b[2])); PERFORM pg_temp.contacto('CH', 0);
  j := pg_temp.cerrar('EN', 'CH');
  RETURN pg_temp.paso('cerrar', j) || pg_temp.t('la caja', 'confirmada', pg_temp.caja_estado('CH'));
END $f$;
CREATE FUNCTION pg_temp.c5_05() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); q bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  PERFORM pg_temp.hoy_parada('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))), gen_random_uuid());
  j := pg_temp.cerrar('EN', 'CH');
  RETURN pg_temp.paso('cerrar con una sin marcar, como hoy', j) || pg_temp.t('la caja', 'confirmada', pg_temp.caja_estado('CH')) || pg_temp.t('la otra', 'asignado', pg_temp.estado(q));
END $f$;
CREATE FUNCTION pg_temp.c5_06() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); j jsonb; k jsonb;
BEGIN
  PERFORM pg_temp.hecha('CH', pg_temp.envio(b[2])); PERFORM pg_temp.contacto('CH', 2);
  j := pg_temp.cerrar('EN', 'CH'); k := pg_temp.cerrar_igual('EN', 'CH');
  RETURN pg_temp.rechazo('cerrar con dos sin mandar', j, 'sin mandar') || pg_temp.paso('cerrar con motivo', k);
END $f$;
CREATE FUNCTION pg_temp.c5_07() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.arma_revisar(p); j jsonb; k jsonb;
BEGIN
  j := pg_temp.cerrar('AD', 'CH'); PERFORM pg_temp.resolver('AD', i, 'descartar', 'es la misma plata'); k := pg_temp.cerrar('AD', 'CH');
  RETURN pg_temp.rechazo('cerrar con un cobro para revisar', j, 'para revisar') || pg_temp.paso('resuelto, se cierra', k) || pg_temp.n('lo que entregó', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c5_08() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); j jsonb; k jsonb;
BEGIN
  PERFORM pg_temp.hecha('CH', pg_temp.envio(b[2], pg_temp.sin_pago('en_hoja')));
  j := pg_temp.cerrar('EN', 'CH'); PERFORM pg_temp.oficina('EN', b[2], pg_temp.ef(1000)); k := pg_temp.cerrar('EN', 'CH');
  RETURN pg_temp.rechazo('cerrar con un cobro en la hoja sin cargar', j, 'hoja') || pg_temp.paso('cargado, se cierra', k) || pg_temp.n('lo que entregó', 2000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c5_09() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas();
BEGIN
  RETURN pg_temp.rechazo('un motivo en blanco', pg_temp.cerrar('EN', 'CH', 0, '{"motivo_incompleta": "   "}'), 'sin marcar') || pg_temp.rechazo('un motivo de una letra', pg_temp.cerrar('EN', 'CH', 0, '{"motivo_incompleta": "x"}'))
      || pg_temp.t('la caja', 'abierta', pg_temp.caja_estado('CH'));
END $f$;
CREATE FUNCTION pg_temp.c5_10() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); o jsonb;
BEGIN
  PERFORM pg_temp.contacto('CH', 1);
  SELECT x INTO o FROM jsonb_array_elements(COALESCE(pg_temp.pendientes('EN')->'telefonos', '[]')) x WHERE x->>'chofer_id' = pg_temp.u('CH')::text;
  RETURN pg_temp.b('la hora del último contacto', (o->>'ultimo_contacto') IS NOT NULL) || pg_temp.n('cuántas le quedan sin mandar', 1, (o->>'sin_mandar')::numeric) || pg_temp.n('cuántas paradas sin marcar', 1, (o->>'sin_marcar')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c5_11() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE v text := ''; k text;
BEGIN
  FOREACH k IN ARRAY ARRAY['PV', 'DE', 'CB'] LOOP v := v || pg_temp.no_puede(k || ' avisa como si fuera un chofer', pg_temp.contacto(k)); END LOOP;
  FOREACH k IN ARRAY ARRAY['CH', 'PV', 'DE'] LOOP v := v || pg_temp.rechazo(k || ' ve lo de la oficina', pg_temp.pendientes(k), '^42501'); END LOOP;
  RETURN v || pg_temp.rechazo('un número de paradas imposible', pg_temp.contacto('CH', -1), '^22023');
END $f$;
CREATE FUNCTION pg_temp.c5_12() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); e jsonb := pg_temp.envio(b[2], pg_temp.menos(pg_temp.renglon(b[2]), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(900))); i bigint; cerrada jsonb; a jsonb; r jsonb;
BEGIN
  PERFORM pg_temp.cerrar_igual('AD', 'CH'); i := pg_temp.hecha('CH', e);
  cerrada := pg_temp.aplicar('AD', i, true, NULL);
  PERFORM pg_temp.reabrir('AD', 'CH');
  a := pg_temp.aplicar('AD', i, true, NULL); r := pg_temp.resolver('AD', (pg_temp.revisar(pg_temp.de(b[2]))->0->>'id')::bigint, 'aceptar', 'era de ese día');
  RETURN pg_temp.rechazo('aplicarla con la caja cerrada', cerrada, 'caja|rendici|cerrad') || pg_temp.paso('aplicar la entrega', a) || pg_temp.paso('aceptar el cobro', r) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(b[2]))
      || pg_temp.n('el total, con el fardo rechazado', 900, pg_temp.total(b[2])) || pg_temp.n('debe', 0, pg_temp.debe(b[2])) || pg_temp.n('la caja del chofer', 1900, pg_temp.caja('CH')) || pg_temp.n('ya no queda pendiente', 0, pg_temp.sin_aplicar(b[2]));
END $f$;
CREATE FUNCTION pg_temp.c5_13() RETURNS text LANGUAGE plpgsql AS $f$
-- El cliente tiene otra boleta que hoy lleva otro chofer. Pagó 1.050 por la de éste: los 50 son redondeo. Quien acepta es
-- un administrador, que por su permiso vería cobrable la otra: el reparto tiene que ser el del chofer.
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); q bigint := pg_temp.boleta(c, 10, 'C2'); o bigint := pg_temp.boleta(pg_temp.cliente(), 5); i bigint; a jsonb; r jsonb;
        e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1050)));
BEGIN
  PERFORM pg_temp.hecha('CH', pg_temp.envio(o, pg_temp.pago(pg_temp.ef(500)))); PERFORM pg_temp.cerrar_igual('AD', 'CH');
  i := pg_temp.hecha('CH', e); PERFORM pg_temp.reabrir('AD', 'CH');
  a := pg_temp.aplicar('AD', i, true, NULL); r := pg_temp.resolver('AD', (pg_temp.revisar(c)->0->>'id')::bigint, 'aceptar', 'era de ese día');
  RETURN pg_temp.paso('aplicar', a) || pg_temp.paso('aceptar', r) || pg_temp.n('debe la suya', 0, pg_temp.debe(p)) || pg_temp.n('debe la del otro chofer', 1000, pg_temp.debe(q)) || pg_temp.n('le queda a favor', 0, pg_temp.a_favor(c))
      || pg_temp.n('la caja del chofer', 1550, pg_temp.caja('CH')) || pg_temp.n('el redondeo', 50, (SELECT sum(redondeo) FROM public.pagos WHERE cliente_id = c));
END $f$;
CREATE FUNCTION pg_temp.c5_14() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); e jsonb := pg_temp.envio(b[2], pg_temp.pago(pg_temp.ef(1000))); c bigint := pg_temp.de(b[2]); j jsonb;
BEGIN
  PERFORM pg_temp.cerrar_igual('AD', 'CH'); PERFORM pg_temp.hecha('CH', e);
  j := pg_temp.resolver('AD', (pg_temp.revisar(c)->0->>'id')::bigint, 'aceptar', 'era de hoy');
  RETURN pg_temp.rechazo('aceptarlo lo pondría en la caja de mañana', j, 'caja|rendici|cerrad') || pg_temp.n('sigue para revisar', 1, jsonb_array_length(pg_temp.revisar(c))) || pg_temp.n('pagado', 0, pg_temp.pagado(b[2]))
      || pg_temp.n('ningún pago con fecha futura', 0, (SELECT count(*) FROM public.pagos WHERE cliente_id = c AND fecha > pg_temp.hoy()));
END $f$;
CREATE FUNCTION pg_temp.c5_15() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); i bigint; a jsonb; k jsonb; sin jsonb;
BEGIN
  i := pg_temp.hecha('CH', pg_temp.envio(b[2], pg_temp.sin_pago('en_hoja')));
  sin := pg_temp.aplicar('EN', i, false, ' '); a := pg_temp.aplicar('EN', i, false, 'en la hoja dice que quedó debiendo'); k := pg_temp.cerrar('EN', 'CH');
  RETURN pg_temp.rechazo('sacarlo sin decir por qué', sin, 'por qué|motivo') || pg_temp.paso('sacarlo de la lista', a) || pg_temp.n('ya no está', 0, pg_temp.en_hoja(b[2])) || pg_temp.paso('cerrar sin más preguntas', k)
      || pg_temp.n('debe', 1000, pg_temp.debe(b[2]));
END $f$;
-- ------------------------------------------------------------------ 5.16 a 5.29 · la que el sistema no aceptó -
-- El teléfono le cuenta a la oficina cuál no entró y por qué, y un administrador la da por resuelta (dueño, 31/12/2026).
INSERT INTO casos VALUES
 ('5.16','El teléfono avisa cuál no entró: la oficina ve qué había cargado y por qué, y nada de eso queda cargado'),
 ('5.17','Un administrador la da por resuelta: la caja se cierra sin pedir motivo, y queda quién y por qué'),
 ('5.18','Darla por resuelta sin decir por qué'), ('5.19','Quién puede darla por resuelta'),
 ('5.20','Le quedaban dos sin mandar y una se dio por resuelta: la caja sigue pidiendo por la otra'),
 ('5.21','El teléfono, que todavía no sabía, la avisa otra vez: no vuelve a contar y se entera de por qué'),
 ('5.22','Ya resuelta, el chofer la manda otra vez: no entra'), ('5.23','La manda otra vez antes de que la resuelvan, y entra: sale sola de la lista'),
 ('5.24','La avisa dos veces: figura una'), ('5.25','Es de ayer: destraba la caja de ayer y la de hoy'),
 ('5.26','El pedido sigue sin marcar: resolverla no lo tapa'), ('5.27','El teléfono avisa algo que no se entiende: la oficina igual se entera'),
 ('5.28','Darla por resuelta dos veces'), ('5.29','La oficina ve si esa boleta ya la cargó a mano o no');
CREATE FUNCTION pg_temp.una_que_no(e jsonb, p_clave uuid, p_error text DEFAULT 'El pedido no está en tu reparto') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_build_array(jsonb_build_object('clave', p_clave, 'envio', e, 'error', p_error)) $f$;
CREATE FUNCTION pg_temp.avisa(p_k text, p_sin_mandar int, p_no jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.r(p_k, format('SELECT public.reparto_contacto(%s, ''prueba'', %L::jsonb)', p_sin_mandar, p_no)) $f$;
CREATE FUNCTION pg_temp.no_entraron(p_k text DEFAULT 'EN') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT COALESCE(pg_temp.pendientes(p_k)->'paradas_rechazadas', '[]'::jsonb) $f$;
CREATE FUNCTION pg_temp.la_que_no(p bigint, p_k text DEFAULT 'EN') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT x FROM jsonb_array_elements(pg_temp.no_entraron(p_k)) x WHERE x->>'pedido_id' = p::text $f$;
CREATE FUNCTION pg_temp.por_resuelta(p_k text, p_id bigint, p_motivo text DEFAULT 'prueba: la cargué a mano') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.r(p_k, format('SELECT public.resolver_parada_rechazada(%L::bigint, %L)', p_id, p_motivo)) $f$;
-- Una de verdad: la boleta la lleva otro chofer, CH cobró $ 1.000 en efectivo y el sistema no la acepta. Su clave.
CREATE FUNCTION pg_temp.no_entra(p bigint, e jsonb) RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE k uuid := gen_random_uuid(); j jsonb := pg_temp.terminar('CH', e, k);
BEGIN
  IF NOT j ? 'error' THEN RAISE EXCEPTION 'esta parada tenía que rechazarse: %', j; END IF;
  j := pg_temp.avisa('CH', 1, pg_temp.una_que_no(e, k, substr(j->>'error', 7)));
  IF j ? 'error' THEN RAISE EXCEPTION 'el teléfono no pudo avisar: %', j; END IF;
  RETURN k;
END $f$;

-- Otra parada de ese día, que sí entró: $ 1.000 en efectivo. Sin nada que rendir, la caja no se cierra.
CREATE FUNCTION pg_temp.trabajo(p_dias int DEFAULT 0) RETURNS bigint LANGUAGE sql AS $f$
  SELECT pg_temp.hecha('CH', pg_temp.envio(pg_temp.boleta(pg_temp.cliente(), 10, 'CH', p_dias), pg_temp.pago(pg_temp.ef(1000)), p_dias)) $f$;

CREATE FUNCTION pg_temp.c5_16() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2'); k uuid := pg_temp.no_entra(p, pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); x jsonb := pg_temp.la_que_no(p);
BEGIN
  RETURN pg_temp.b('la oficina la ve', x IS NOT NULL) || pg_temp.t('de quién', 'ZZ CH', x->>'chofer_nombre') || pg_temp.t('qué cliente', 'ZZ prueba chofer', x->>'cliente_nombre')
      || pg_temp.t('de qué día', pg_temp.hoy()::text, x->>'fecha') || pg_temp.t('qué había cargado', 'entregado', x->>'resultado')
      || pg_temp.n('cuánto había cobrado', 1000, (x->'cobro'->'metodos'->0->>'monto')::numeric) || pg_temp.b(format('por qué no entró: %s', x->>'error'), x->>'error' ~ 'no está en tu reparto')
      || pg_temp.n('no cobró nada', 0, pg_temp.pagado(p)) || pg_temp.t('ni la entregó', 'asignado', pg_temp.estado(p)) || pg_temp.n('ni está en la caja', 0, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c5_17() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE t bigint := pg_temp.trabajo(); c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2'); k uuid := pg_temp.no_entra(p, pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); x jsonb := pg_temp.la_que_no(p); antes jsonb; j jsonb; d jsonb; q jsonb;
BEGIN
  antes := pg_temp.cerrar('EN', 'CH');
  j := pg_temp.por_resuelta('AD', (x->>'id')::bigint, 'prueba: era de otro chofer');
  d := pg_temp.cerrar('EN', 'CH');
  EXECUTE 'SELECT to_jsonb(r) FROM public.paradas_rechazadas r WHERE id = $1' INTO q USING (x->>'id')::bigint;
  RETURN pg_temp.rechazo('antes, cerrar sin motivo', antes, 'sin mandar') || pg_temp.paso('darla por resuelta', j) || pg_temp.b('sale de la lista', pg_temp.la_que_no(p) IS NULL)
      || pg_temp.paso('después, cerrar sin motivo', d) || pg_temp.t('la caja', 'confirmada', pg_temp.caja_estado('CH'))
      || pg_temp.t('quién', pg_temp.u('AD')::text, q->>'resuelta_por') || pg_temp.t('por qué', 'prueba: era de otro chofer', q->>'resuelto_motivo') || pg_temp.b('cuándo', q->>'resuelta_at' IS NOT NULL)
      || pg_temp.n('no cobra nada', 0, pg_temp.pagado(p)) || pg_temp.t('ni entrega nada', 'asignado', pg_temp.estado(p)) || pg_temp.n('ni toca la caja', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c5_18() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE t bigint := pg_temp.trabajo(); c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2'); k uuid := pg_temp.no_entra(p, pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); i bigint := (pg_temp.la_que_no(p)->>'id')::bigint;
BEGIN
  RETURN pg_temp.rechazo('sin motivo', pg_temp.por_resuelta('AD', i, NULL), 'por qué') || pg_temp.rechazo('con espacios', pg_temp.por_resuelta('AD', i, '   '), 'por qué')
      || pg_temp.b('sigue en la lista', pg_temp.la_que_no(p) IS NOT NULL) || pg_temp.rechazo('la caja sigue pidiendo el motivo', pg_temp.cerrar('EN', 'CH'), 'sin mandar');
END $f$;
CREATE FUNCTION pg_temp.c5_19() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2'); x uuid := pg_temp.no_entra(p, pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); i bigint := (pg_temp.la_que_no(p)->>'id')::bigint; k text; v text := '';
BEGIN
  FOREACH k IN ARRAY ARRAY['EN', 'CH', 'C2', 'PV', 'DE', 'AX'] LOOP v := v || pg_temp.no_puede(k || ' la da por resuelta', pg_temp.por_resuelta(k, i)); END LOOP;
  RETURN v || pg_temp.b('un encargado la ve', pg_temp.la_que_no(p, 'EN') IS NOT NULL) || pg_temp.b('el administrador de otra sucursal, no', pg_temp.la_que_no(p, 'AX') IS NULL)
      || pg_temp.paso('un administrador', pg_temp.por_resuelta('AD', i));
END $f$;
CREATE FUNCTION pg_temp.c5_20() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE t bigint := pg_temp.trabajo(); c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2'); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); k uuid := pg_temp.no_entra(p, e); antes jsonb; j jsonb;
BEGIN
  PERFORM pg_temp.avisa('CH', 2, pg_temp.una_que_no(e, k));
  antes := pg_temp.cerrar('EN', 'CH'); j := pg_temp.por_resuelta('AD', (pg_temp.la_que_no(p)->>'id')::bigint);
  RETURN pg_temp.rechazo('antes', antes, '2 paradas sin mandar') || pg_temp.paso('darla por resuelta', j) || pg_temp.rechazo('después', pg_temp.cerrar('EN', 'CH'), ' 1 parada sin mandar');
END $f$;
CREATE FUNCTION pg_temp.c5_21() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE t bigint := pg_temp.trabajo(); c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2'); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); k uuid := pg_temp.no_entra(p, e); j jsonb;
BEGIN
  PERFORM pg_temp.por_resuelta('AD', (pg_temp.la_que_no(p)->>'id')::bigint, 'prueba: era de otro chofer');
  j := pg_temp.avisa('CH', 1, pg_temp.una_que_no(e, k));
  RETURN pg_temp.paso('avisar', j) || pg_temp.t('le dice cuál', k::text, j->'resueltas'->0->>'clave') || pg_temp.t('y por qué', 'prueba: era de otro chofer', j->'resueltas'->0->>'motivo')
      || pg_temp.b('no vuelve a la lista', pg_temp.la_que_no(p) IS NULL) || pg_temp.paso('la caja se cierra', pg_temp.cerrar('EN', 'CH'));
END $f$;
CREATE FUNCTION pg_temp.c5_22() RETURNS text LANGUAGE plpgsql AS $f$
-- La boleta ahora sí es de él: sin la marca, entraría.
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); k uuid := gen_random_uuid(); j jsonb;
BEGIN
  PERFORM pg_temp.avisa('CH', 1, pg_temp.una_que_no(e, k)); PERFORM pg_temp.por_resuelta('AD', (pg_temp.la_que_no(p)->>'id')::bigint, 'prueba: era de otro chofer');
  j := pg_temp.terminar('CH', e, k);
  RETURN pg_temp.rechazo('mandarla otra vez', j, 'resuelta.*era de otro chofer') || pg_temp.t('la boleta', 'asignado', pg_temp.estado(p)) || pg_temp.n('pagado', 0, pg_temp.pagado(p)) || pg_temp.n('la caja', 0, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c5_23() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); k uuid := gen_random_uuid(); i bigint; antes boolean; j jsonb;
BEGIN
  PERFORM pg_temp.avisa('CH', 1, pg_temp.una_que_no(e, k)); antes := pg_temp.la_que_no(p) IS NOT NULL; i := (pg_temp.la_que_no(p)->>'id')::bigint;
  j := pg_temp.terminar('CH', e, k);
  RETURN pg_temp.b('estaba en la lista', antes) || pg_temp.paso('mandarla otra vez', j) || pg_temp.n('pagado', 1000, pg_temp.pagado(p)) || pg_temp.b('sale de la lista', pg_temp.la_que_no(p) IS NULL)
      || pg_temp.rechazo('darla por resuelta', pg_temp.por_resuelta('AD', i), 'ya entró') || pg_temp.paso('la caja se cierra', pg_temp.cerrar('EN', 'CH')) || pg_temp.n('lo que entregó', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c5_24() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2'); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); k uuid := pg_temp.no_entra(p, e); i text := pg_temp.la_que_no(p)->>'id';
BEGIN
  PERFORM pg_temp.avisa('CH', 1, pg_temp.una_que_no(e, k)); PERFORM pg_temp.avisa('CH', 1, pg_temp.una_que_no(e, k) || pg_temp.una_que_no(e, k));
  RETURN pg_temp.n('cuántas', 1, jsonb_array_length(pg_temp.no_entraron())) || pg_temp.t('la misma', i, pg_temp.la_que_no(p)->>'id');
END $f$;
CREATE FUNCTION pg_temp.c5_25() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE t bigint := pg_temp.trabajo(1); t2 bigint := pg_temp.trabajo(); c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2', 1); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)), 1); k uuid; x jsonb; ayer jsonb; hoy jsonb; j jsonb;
BEGIN
  INSERT INTO public.reparto_contactos (chofer_id, sucursal_id, fecha, sin_mandar) VALUES (pg_temp.u('CH'), 1, pg_temp.hoy() - 1, 1) ON CONFLICT (chofer_id, sucursal_id, fecha) DO UPDATE SET sin_mandar = 1;
  k := pg_temp.no_entra(p, e); x := pg_temp.la_que_no(p);
  ayer := pg_temp.cerrar('AD', 'CH', 1); hoy := pg_temp.cerrar('AD', 'CH');
  j := pg_temp.por_resuelta('AD', (x->>'id')::bigint);
  RETURN pg_temp.t('es de ayer', (pg_temp.hoy() - 1)::text, x->>'fecha') || pg_temp.rechazo('la de ayer, antes', ayer, 'sin mandar') || pg_temp.rechazo('la de hoy, antes', hoy, 'sin mandar')
      || pg_temp.paso('darla por resuelta', j) || pg_temp.paso('la de ayer', pg_temp.cerrar('AD', 'CH', 1)) || pg_temp.paso('la de hoy', pg_temp.cerrar('AD', 'CH'));
END $f$;
CREATE FUNCTION pg_temp.c5_26() RETURNS text LANGUAGE plpgsql AS $f$
-- Es de su hoja, y el sistema no la aceptó porque dice que rechazaron 11 de 10.
DECLARE t bigint := pg_temp.trabajo(); c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); k uuid := pg_temp.no_entra(p, pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 11, 'rechazo') || pg_temp.pago(pg_temp.ef(1000)))); j jsonb; d jsonb;
BEGIN
  j := pg_temp.por_resuelta('AD', (pg_temp.la_que_no(p)->>'id')::bigint); d := pg_temp.cerrar('EN', 'CH');
  RETURN pg_temp.paso('darla por resuelta', j) || pg_temp.rechazo('cerrar', d, '1 parada sin marcar') || pg_temp.b('ya no habla de sin mandar', d->>'error' !~ 'sin mandar');
END $f$;
CREATE FUNCTION pg_temp.c5_27() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE t bigint := pg_temp.trabajo(); a uuid := gen_random_uuid(); b uuid := gen_random_uuid(); j jsonb; l jsonb; v text;
BEGIN
  j := pg_temp.avisa('CH', 2, jsonb_build_array(NULL, 5, 'hola', jsonb_build_object('clave', 'no es una clave'),
    jsonb_build_object('clave', a, 'envio', 'hola', 'error', repeat('x', 9000)),
    jsonb_build_object('clave', b, 'envio', '{"pedido_id": "abc", "terminada_at": "ayer", "resultado": 7, "cobro": {"tipo": "pago", "metodos": [{"forma_pago": "efectivo", "monto": "NaN"}]}}'::jsonb)));
  l := pg_temp.no_entraron();
  v := pg_temp.paso('avisar', j) || pg_temp.n('las que tienen clave', 2, jsonb_array_length(l)) || pg_temp.b('dice de quién', (SELECT bool_and(x->>'chofer_nombre' = 'ZZ CH') FROM jsonb_array_elements(l) x))
    || pg_temp.b('el motivo no es un libro', (SELECT max(length(x->>'error')) FROM jsonb_array_elements(l) x) <= 500) || pg_temp.rechazo('la caja sigue pidiendo', pg_temp.cerrar('EN', 'CH'), '2 paradas sin mandar');
  -- Tampoco si no es ni una lista.
  RETURN v || pg_temp.paso('avisar sin lista', pg_temp.avisa('CH', 2, '"hola"')) || pg_temp.paso('se pueden resolver', pg_temp.por_resuelta('AD', (l->0->>'id')::bigint));
END $f$;
CREATE FUNCTION pg_temp.c5_28() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE t bigint := pg_temp.trabajo(); c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2'); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); k uuid := pg_temp.no_entra(p, e); i bigint := (pg_temp.la_que_no(p)->>'id')::bigint; j jsonb; d jsonb;
BEGIN
  PERFORM pg_temp.avisa('CH', 3, pg_temp.una_que_no(e, k));
  j := pg_temp.por_resuelta('AD', i, 'prueba: la primera'); d := pg_temp.por_resuelta('A2', i, 'prueba: la segunda');
  RETURN pg_temp.paso('la primera', j) || pg_temp.rechazo('la segunda', d, 'ya se') || pg_temp.rechazo('descuenta una sola', pg_temp.cerrar('EN', 'CH'), '2 paradas sin mandar')
      || pg_temp.t('queda la primera', 'prueba: la primera', pg_temp.avisa('CH', 3, pg_temp.una_que_no(e, k))->'resueltas'->0->>'motivo');
END $f$;
CREATE FUNCTION pg_temp.c5_29() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2'); k uuid := pg_temp.no_entra(p, pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); antes jsonb := pg_temp.la_que_no(p)->'boleta'; d jsonb;
BEGIN
  PERFORM pg_temp.hecha('C2', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); d := pg_temp.la_que_no(p)->'boleta';
  RETURN pg_temp.t('sin entregar', 'asignado', antes->>'estado') || pg_temp.n('debía', 1000, (antes->>'debe')::numeric) || pg_temp.t('entregada', 'entregado', d->>'estado') || pg_temp.n('debe', 0, (d->>'debe')::numeric);
END $f$;
-- 5.30 a 5.35: salieron al programar.
INSERT INTO casos VALUES
 ('5.30','El teléfono de otro chofer con la misma clave no toca la de uno, ni lee por qué se resolvió'),
 ('5.31','Por la app no se lee ni se escribe la lista de las que no entraron'),
 ('5.32','La oficina ve el nombre de lo que no dejó'), ('5.33','No entra por otra cosa: vale el último motivo, hasta que la resuelven'),
 ('5.34','Una boleta de otra sucursal: no dice de quién es'), ('5.35','Con el reloj del teléfono mal, y avisada después de haber entrado');
CREATE FUNCTION pg_temp.c5_30() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2'); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); k uuid := pg_temp.no_entra(p, e); i bigint := (pg_temp.la_que_no(p)->>'id')::bigint; j jsonb; v text;
BEGIN
  PERFORM pg_temp.avisa('C2', 1, pg_temp.una_que_no(e, k, 'otra cosa'));
  v := pg_temp.n('cada uno la suya', 2, jsonb_array_length(pg_temp.no_entraron())) || pg_temp.b('la primera sigue igual', EXISTS (SELECT 1 FROM jsonb_array_elements(pg_temp.no_entraron()) x
         WHERE (x->>'id')::bigint = i AND x->>'chofer_nombre' = 'ZZ CH' AND x->>'error' ~ 'no está en tu reparto'));
  PERFORM pg_temp.por_resuelta('AD', i, 'prueba: lo hablé con él'); j := pg_temp.avisa('C2', 1, pg_temp.una_que_no(e, k, 'otra cosa'));
  RETURN v || pg_temp.n('al otro no le dice nada', 0, jsonb_array_length(j->'resueltas')) || pg_temp.n('y le sigue faltando', 1, (SELECT sin_mandar FROM public.reparto_contactos WHERE chofer_id = pg_temp.u('C2') AND fecha = pg_temp.hoy()));
END $f$;
CREATE FUNCTION pg_temp.c5_31() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2'); k uuid := pg_temp.no_entra(p, pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); q text; v text := '';
BEGIN
  FOREACH q IN ARRAY ARRAY['AD', 'EN', 'CH'] LOOP
    v := v || pg_temp.rechazo(q || ' la lee', pg_temp.rest(q, 'SELECT * FROM public.paradas_rechazadas'), '^42501')
           || pg_temp.rechazo(q || ' la resuelve a mano', pg_temp.rest(q, 'UPDATE public.paradas_rechazadas SET resuelto_motivo = ''x'', resuelta_at = now(), resuelta_por = auth.uid()'), '^42501')
           || pg_temp.rechazo(q || ' la borra', pg_temp.rest(q, 'DELETE FROM public.paradas_rechazadas'), '^42501');
  END LOOP;
  RETURN v || pg_temp.b('sigue ahí', pg_temp.la_que_no(p) IS NOT NULL);
END $f$;
CREATE FUNCTION pg_temp.c5_32() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2'); i bigint := pg_temp.renglon(p); k uuid := pg_temp.no_entra(p, pg_temp.envio(p, pg_temp.menos(i, 2, 'roto') || pg_temp.pago(pg_temp.ef(800)))); x jsonb := pg_temp.la_que_no(p);
BEGIN
  RETURN pg_temp.n('cuántos', 2, (x->'no_entregado'->0->>'cantidad')::numeric) || pg_temp.t('qué', 'ZZ fardo', pg_temp.nombre_de(i));
END $f$;
CREATE FUNCTION pg_temp.c5_33() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2'); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); k uuid := pg_temp.no_entra(p, e); i bigint := (pg_temp.la_que_no(p)->>'id')::bigint; v text;
BEGIN
  PERFORM pg_temp.avisa('CH', 1, pg_temp.una_que_no(e, k, 'Ahora es otra cosa')); v := pg_temp.t('el último', 'Ahora es otra cosa', pg_temp.la_que_no(p)->>'error');
  PERFORM pg_temp.por_resuelta('AD', i); PERFORM pg_temp.avisa('CH', 1, pg_temp.una_que_no(e, k, 'La oficina ya dio por resuelta esta parada'));
  RETURN v || pg_temp.t('ya resuelta, queda por lo que fue', 'Ahora es otra cosa', (SELECT error FROM public.paradas_rechazadas WHERE id = i));
END $f$;
CREATE FUNCTION pg_temp.c5_34() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint; o bigint; x jsonb;
BEGIN
  INSERT INTO public.clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES ('ZZ de la otra', 'ZZ de la otra', 'Calle Prueba 2', 2) RETURNING id INTO c;
  INSERT INTO public.pedidos (cliente_id, fecha, total, estado, usuario_id, sucursal_id) VALUES (c, pg_temp.hoy(), 500, 'pendiente', pg_temp.u('AX'), 2) RETURNING id INTO o;
  PERFORM pg_temp.avisa('CH', 1, pg_temp.una_que_no(jsonb_build_object('pedido_id', o, 'resultado', 'entregado', 'cobro', '{"tipo": "queda_debiendo"}'::jsonb), gen_random_uuid()));
  x := pg_temp.no_entraron()->0;
  RETURN pg_temp.t('qué había cargado', 'queda_debiendo', x->'cobro'->>'tipo') || pg_temp.b('ni el cliente ni la boleta', x->>'cliente_nombre' IS NULL AND x->>'pedido_id' IS NULL AND x->'boleta' = 'null'::jsonb)
      || pg_temp.n('en la otra sucursal no figura', 0, jsonb_array_length(pg_temp.no_entraron('AX')));
END $f$;
CREATE FUNCTION pg_temp.c5_35() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); k uuid := gen_random_uuid(); t text; v text := '';
BEGIN
  FOREACH t IN ARRAY ARRAY['1970-01-01T10:00:00Z', '2150-01-01T10:00:00Z', '-infinity', 'infinity', '2026-02-31T10:00:00Z', '4714-11-24 BC'] LOOP
    PERFORM pg_temp.avisa('CH', 1, pg_temp.una_que_no(e || jsonb_build_object('terminada_at', t), gen_random_uuid()));
  END LOOP;
  v := pg_temp.n('las seis', 6, jsonb_array_length(pg_temp.no_entraron())) || pg_temp.b('con un día posible', (SELECT bool_and((x->>'fecha')::date BETWEEN pg_temp.hoy() - 60 AND pg_temp.hoy()) FROM jsonb_array_elements(pg_temp.no_entraron()) x));
  PERFORM pg_temp.terminar('CH', e, k); PERFORM pg_temp.avisa('CH', 1, pg_temp.una_que_no(e, k));
  RETURN v || pg_temp.n('la que entró no se suma', 6, jsonb_array_length(pg_temp.no_entraron())) || pg_temp.n('y se cobró una vez', 1000, pg_temp.pagado(p));
END $f$;
-- 5.36 a 5.40: la caja pregunta por las que no entraron, no sólo por la cuenta que dijo el teléfono (revisión del 31/12).
INSERT INTO casos VALUES
 ('5.36','Después de la que no entró entra otra: la caja la sigue pidiendo'), ('5.37','Otro teléfono del mismo chofer dice que no le falta nada: la caja la sigue pidiendo'),
 ('5.38','La de ayer no entra recién hoy: la caja de ayer la pide'), ('5.39','Dos que no entraron, entra otra y se resuelve una: la caja pide la que queda'),
 ('5.40','La caja de un día en que lo único que se sabe de ese teléfono es la que no entró');
CREATE FUNCTION pg_temp.la_pide_hasta_resolverla(p bigint, p_dias int DEFAULT 0) RETURNS text LANGUAGE plpgsql AS $f$
DECLARE antes jsonb := pg_temp.cerrar('AD', 'CH', p_dias); j jsonb := pg_temp.por_resuelta('AD', (pg_temp.la_que_no(p)->>'id')::bigint);
BEGIN
  RETURN pg_temp.rechazo('cerrar sin motivo', antes, ' 1 parada sin mandar') || pg_temp.paso('darla por resuelta', j) || pg_temp.paso('cerrar después', pg_temp.cerrar('AD', 'CH', p_dias));
END $f$;
CREATE FUNCTION pg_temp.c5_36() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2'); k uuid := pg_temp.no_entra(p, pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); t bigint := pg_temp.trabajo();
BEGIN RETURN pg_temp.la_pide_hasta_resolverla(p); END $f$;
CREATE FUNCTION pg_temp.c5_37() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE t bigint := pg_temp.trabajo(); c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2'); k uuid := pg_temp.no_entra(p, pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); j jsonb := pg_temp.avisa('CH', 0, NULL);
BEGIN RETURN pg_temp.paso('el otro avisa', j) || pg_temp.la_pide_hasta_resolverla(p); END $f$;
CREATE FUNCTION pg_temp.c5_38() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE t bigint := pg_temp.trabajo(1); c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2', 1); k uuid := pg_temp.no_entra(p, pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)), 1));
BEGIN RETURN pg_temp.la_pide_hasta_resolverla(p, 1); END $f$;
CREATE FUNCTION pg_temp.c5_39() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2'); q bigint := pg_temp.boleta(c, 10, 'C2'); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); f jsonb := pg_temp.envio(q, pg_temp.pago(pg_temp.ef(1000)));
        k uuid := pg_temp.no_entra(p, e); l uuid := pg_temp.no_entra(q, f); t bigint; j jsonb;
BEGIN
  PERFORM pg_temp.avisa('CH', 2, pg_temp.una_que_no(e, k) || pg_temp.una_que_no(f, l)); t := pg_temp.trabajo();
  j := pg_temp.cerrar('AD', 'CH'); PERFORM pg_temp.por_resuelta('AD', (pg_temp.la_que_no(p)->>'id')::bigint);
  RETURN pg_temp.rechazo('con las dos', j, ' 2 paradas sin mandar') || pg_temp.la_pide_hasta_resolverla(q);
END $f$;
CREATE FUNCTION pg_temp.c5_40() RETURNS text LANGUAGE plpgsql AS $f$
-- Lo demás de ayer lo cargó con la pantalla de siempre.
DECLARE t bigint := pg_temp.cobrada('CH', 10, 1); c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'C2', 1); k uuid := pg_temp.no_entra(p, pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)), 1));
BEGIN RETURN pg_temp.la_pide_hasta_resolverla(p, 1); END $f$;

-- ================================================================== 6 · el cobro del lunes que llega el martes =
-- Acá «ayer» es el lunes y «hoy» el martes.
INSERT INTO casos VALUES
 ('6.01','La caja de ayer sigue abierta'), ('6.02','La caja de ayer ya se cerró'), ('6.03','La de ayer no, pero la de hoy ya se cerró'),
 ('6.04','La caja de ayer está en disconformidad'), ('6.05','Se acepta con la caja de ayer cerrada'), ('6.06','Se acepta con la caja de ayer reabierta'),
 ('6.07','El reloj del teléfono adelantado'), ('6.08','El reloj del teléfono atrasado'), ('6.09','Llega nueve días después'),
 ('6.10','El «no se pudo entregar» de ayer'), ('6.11','Una transferencia de ayer'),
 ('6.12','El «no se pudo» de ayer llega cuando hoy ya se entregó'),
 ('6.13','El «no se pudo» de ayer llega cuando ya está en la hoja de hoy'), ('6.14','Esa plata ya se había contado como sobrante');
CREATE FUNCTION pg_temp.dia_entrega(p bigint) RETURNS text LANGUAGE sql AS $f$
  SELECT ((fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date)::text FROM public.pedidos WHERE id = p $f$;
-- Ayer entregó y cobró $ 500 de otra boleta, y la caja se cerró con eso.
CREATE FUNCTION pg_temp.ayer_cerrado(p_de_menos numeric DEFAULT 0) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE j jsonb;
BEGIN
  PERFORM pg_temp.cobrada('CH', 5, 1);
  j := pg_temp.r('AD', format('SELECT public.confirmar_rendicion(%L::date, %L::uuid, %L, %L::jsonb, ''prueba'')', pg_temp.hoy() - 1, pg_temp.u('CH'),
         CASE WHEN p_de_menos = 0 THEN 'confirmada' ELSE 'disconformidad' END, jsonb_build_object('vistos', '[]'::jsonb, 'efectivo_contado', 500 - p_de_menos)));
  IF j ? 'error' THEN RAISE EXCEPTION 'no cerró: %', j; END IF;
END $f$;
CREATE FUNCTION pg_temp.c6_01() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10, 'CH', 1); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)), 1));
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('la caja de ayer', 1000, pg_temp.caja('CH', 1)) || pg_temp.n('la caja de hoy', 0, pg_temp.caja('CH')) || pg_temp.n('debe', 0, pg_temp.debe(p))
      || pg_temp.t('entregada', (pg_temp.hoy() - 1)::text, pg_temp.dia_entrega(p)) || pg_temp.t('contesta', 'cobrado', j->'cobro'->>'estado');
END $f$;
CREATE FUNCTION pg_temp.c6_02() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'CH', 1); j jsonb;
BEGIN
  PERFORM pg_temp.ayer_cerrado();
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)), 1));
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('la caja de ayer no cambia', 500, pg_temp.caja('CH', 1)) || pg_temp.n('la caja de hoy', 0, pg_temp.caja('CH')) || pg_temp.n('debe', 1000, pg_temp.debe(p))
      || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.t('entregada con fecha de hoy', pg_temp.hoy()::text, pg_temp.dia_entrega(p))
      || pg_temp.n('para revisar', 1000, (pg_temp.revisar(c)->0->>'monto')::numeric)
      || pg_temp.t('de qué día es', (pg_temp.hoy() - 1)::text, pg_temp.revisar(c)->0->>'fecha') || pg_temp.b('dice que la caja está cerrada', pg_temp.revisar(c)->0->'motivos' ? 'caja_cerrada');
END $f$;
CREATE FUNCTION pg_temp.c6_03() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'CH', 1); j jsonb; k jsonb;
BEGIN
  PERFORM pg_temp.cobrada('CH', 3, 0); k := pg_temp.cerrar('AD', 'CH');
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)), 1));
  RETURN pg_temp.paso('cerrar hoy', k) || pg_temp.paso('terminar', j) || pg_temp.n('la caja de ayer', 0, pg_temp.caja('CH', 1)) || pg_temp.n('la de hoy no cambia', 300, pg_temp.caja('CH'))
      || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('para revisar', 1000, (pg_temp.revisar(c)->0->>'monto')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c6_04() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'CH', 1); j jsonb;
BEGIN
  PERFORM pg_temp.ayer_cerrado(100);
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)), 1));
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('la caja de ayer no cambia', 500, pg_temp.caja('CH', 1)) || pg_temp.n('debe', 1000, pg_temp.debe(p)) || pg_temp.n('para revisar', 1000, (pg_temp.revisar(c)->0->>'monto')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c6_05() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'CH', 1); j jsonb;
BEGIN
  PERFORM pg_temp.ayer_cerrado();
  PERFORM pg_temp.r('CH', format('SELECT public.terminar_parada(%L::jsonb, gen_random_uuid())', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)), 1)));
  j := pg_temp.resolver('AD', (pg_temp.revisar(c)->0->>'id')::bigint, 'aceptar', 'la trajo hoy');
  RETURN pg_temp.paso('aceptar', j) || pg_temp.n('la caja de ayer no cambia', 500, pg_temp.caja('CH', 1)) || pg_temp.n('entra en la de hoy', 1000, pg_temp.caja('CH')) || pg_temp.n('debe', 0, pg_temp.debe(p))
      || pg_temp.t('avisa en qué día entró', pg_temp.hoy()::text, j->>'fecha');
END $f$;
CREATE FUNCTION pg_temp.c6_06() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'CH', 1); j jsonb; k jsonb;
BEGIN
  PERFORM pg_temp.ayer_cerrado();
  PERFORM pg_temp.r('CH', format('SELECT public.terminar_parada(%L::jsonb, gen_random_uuid())', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)), 1)));
  k := pg_temp.reabrir('AD', 'CH', 1);
  j := pg_temp.resolver('AD', (pg_temp.revisar(c)->0->>'id')::bigint, 'aceptar', 'la reabrí para esto');
  RETURN pg_temp.paso('reabrir', k) || pg_temp.paso('aceptar', j) || pg_temp.n('entra en la de ayer', 1500, pg_temp.caja('CH', 1)) || pg_temp.n('la de hoy', 0, pg_temp.caja('CH')) || pg_temp.n('debe', 0, pg_temp.debe(p));
END $f$;
CREATE FUNCTION pg_temp.c6_07() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)), -2));
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('la caja de hoy', 1000, pg_temp.caja('CH')) || pg_temp.t('entregada', pg_temp.hoy()::text, pg_temp.dia_entrega(p));
END $f$;
CREATE FUNCTION pg_temp.c6_08() RETURNS text LANGUAGE plpgsql AS $f$
-- La hoja de ruta es de hoy: el teléfono no puede haberla entregado hace 4 días.
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)), 4));
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('la caja de hoy', 1000, pg_temp.caja('CH')) || pg_temp.n('la de hace 4 días', 0, pg_temp.caja('CH', 4)) || pg_temp.t('entregada', pg_temp.hoy()::text, pg_temp.dia_entrega(p));
END $f$;
CREATE FUNCTION pg_temp.c6_09() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'CH', 9); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)), 9));
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('la caja de ese día', 0, pg_temp.caja('CH', 9)) || pg_temp.n('la caja de hoy', 0, pg_temp.caja('CH')) || pg_temp.n('debe', 1000, pg_temp.debe(p))
      || pg_temp.n('para revisar', 1000, (pg_temp.revisar(c)->0->>'monto')::numeric) || pg_temp.b('dice que es vieja', pg_temp.revisar(c)->0->'motivos' ? 'parada_vieja');
END $f$;
CREATE FUNCTION pg_temp.c6_10() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10, 'CH', 1); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}', 1));
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'pendiente', pg_temp.estado(p)) || pg_temp.t('va de nuevo hoy, no mañana', pg_temp.hoy()::text, (SELECT fecha_entrega_programada::text FROM public.pedidos WHERE id = p));
END $f$;
CREATE FUNCTION pg_temp.c6_11() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'CH', 1); j jsonb;
BEGIN
  j := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.tr(1000)), 1));
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('transferencia a verificar', 1000, pg_temp.a_verificar(c))
      || pg_temp.t('con la fecha de ayer', (pg_temp.hoy() - 1)::text, (SELECT max(fecha)::text FROM public.pagos WHERE cliente_id = c));
END $f$;
CREATE FUNCTION pg_temp.c6_12() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10, 'CH', 1); e jsonb := pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}', 1); j jsonb;
BEGIN
  UPDATE public.pedidos SET transportista_id = pg_temp.u('C2') WHERE id = p;
  INSERT INTO public.recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id) VALUES (pg_temp.ruta('C2'), p, 1, 1);
  UPDATE public.pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = p;
  j := pg_temp.terminar('CH', e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta sigue entregada', 'entregado', pg_temp.estado(p)) || pg_temp.t('por el otro chofer', pg_temp.u('C2')::text, (SELECT transportista_id::text FROM public.pedidos WHERE id = p))
      || pg_temp.t('hoy', pg_temp.hoy()::text, pg_temp.dia_entrega(p)) || pg_temp.t('la de ayer', 'sin_aplicar', j->>'entrega');
END $f$;
CREATE FUNCTION pg_temp.c6_13() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10, 'CH', 1); e jsonb := pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}', 1); j jsonb; k jsonb;
BEGIN
  INSERT INTO public.recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id) VALUES (pg_temp.ruta('CH'), p, 1, 1);
  j := pg_temp.terminar('CH', e);
  k := pg_temp.terminar('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)) || jsonb_build_object('recorrido_id', pg_temp.ruta('CH'))));
  RETURN pg_temp.paso('la de ayer', j) || pg_temp.t('la de ayer', 'no_entregado', (SELECT estado_entrega::text FROM public.recorrido_pedidos WHERE pedido_id = p AND recorrido_id = pg_temp.ruta('CH', 1)))
      || pg_temp.paso('hoy la entrega y la cobra', k) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('la caja de hoy', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c6_14() RETURNS text LANGUAGE plpgsql AS $f$
-- Ayer entregó los 1.000 que el teléfono no había mandado: la caja cerró con 1.000 de más. Quien decide lo tiene que ver;
-- si lo acepta en la de hoy, hoy le faltarían. Reabre la de ayer, lo acepta ahí y cierra justo.
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'CH', 1); i bigint; x jsonb; k jsonb; j jsonb; z jsonb;
BEGIN
  PERFORM pg_temp.ayer_cerrado(-1000);
  i := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)), 1)); x := pg_temp.revisar(c)->0;
  k := pg_temp.reabrir('AD', 'CH', 1); j := pg_temp.resolver('AD', (x->>'id')::bigint, 'aceptar', 'era lo que sobraba');
  z := pg_temp.r('AD', format('SELECT public.confirmar_rendicion(%L::date, %L::uuid, ''confirmada'', %L::jsonb, ''prueba'')', pg_temp.hoy() - 1, pg_temp.u('CH'),
         '{"vistos": [], "efectivo_contado": 1500, "motivo_contado": "prueba: es lo mismo que se contó"}'));
  RETURN pg_temp.n('ve que esa caja cerró con plata de más', 1000, (x->>'diferencia_caja')::numeric) || pg_temp.paso('reabrir', k) || pg_temp.paso('aceptar', j) || pg_temp.paso('cerrar justo', z)
      || pg_temp.t('la caja de ayer', 'confirmada', pg_temp.caja_estado('CH', 1)) || pg_temp.n('la caja de hoy', 0, pg_temp.caja('CH'));
END $f$;

-- ================================================================== 7 · lo que no estaba en la lista aprobada =
INSERT INTO casos VALUES
 ('7.01','Un renglón rechazado entero vuelve, y la parada se corrige tres veces'), ('7.02','Sólo cambia por qué no se entregó'),
 ('7.03','La oficina ya le cargó la rotura a un empleado'), ('7.04','La oficina ya deshizo el rechazo'), ('7.05','El «no se entregó» lo había marcado la oficina'),
 ('7.06','El pedido ya salió otra vez con otro chofer'), ('7.07','«No era esta» y la había marcado la oficina'), ('7.08','No se entregó, y después sí'),
 ('7.09','Con la caja de otro chofer cerrada'), ('7.10','Era todo efectivo, no mitad transferencia'), ('7.11','La oficina le cambió la forma de pago al cobro'),
 ('7.12','Quedó debiendo, y en realidad está en la hoja'), ('7.13','El envío original llega de nuevo después de corregida'), ('7.14','Corregir dos veces la plata'),
 ('7.15','No había cobrado la boleta vieja'), ('7.16','Una corrección con el cobro para revisar, y cambia la mercadería'), ('7.17','Una corrección igual a lo que ya está');
-- Las cuentas y los controles de la base: qué está mal y cuántas veces, para comparar antes y después.
CREATE FUNCTION pg_temp.integridad() RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(string_agg((c->>'id') || '=' || (c->>'violaciones'), ' ' ORDER BY c->>'id') FILTER (WHERE (c->>'violaciones')::numeric <> 0), '')
    FROM jsonb_array_elements(public.auditoria_integridad()->'checks') c $f$;
-- Dos renglones: p_a fardos y p_b del otro producto (menos de 10, sin regalo), todo a $ 100.
CREATE FUNCTION pg_temp.dos(p_cli bigint, p_a int, p_b int) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v_j jsonb; v_id bigint;
BEGIN
  PERFORM pg_temp.como(pg_temp.u('AD'), 1); EXECUTE 'RESET ROLE'; PERFORM set_config('app.omitir_minimo_pedido', '1', true);
  v_j := public.crear_pedido_completo(p_cli, (p_a + p_b) * 100, pg_temp.u('AD'), jsonb_build_array(
           jsonb_build_object('producto_id', pg_temp.x('fardo'), 'cantidad', p_a, 'precio_unitario', 100),
           jsonb_build_object('producto_id', pg_temp.x('fardo_promo'), 'cantidad', p_b, 'precio_unitario', 100)), 'prueba chofer');
  PERFORM set_config('app.omitir_minimo_pedido', '', true); PERFORM pg_temp.como(NULL, NULL);
  IF NOT COALESCE((v_j->>'success')::boolean, false) THEN RAISE EXCEPTION 'no se armó la boleta: %', v_j; END IF;
  v_id := (v_j->>'pedido_id')::bigint;
  UPDATE public.pedidos SET estado = 'asignado', transportista_id = pg_temp.u('CH'), fecha_entrega_programada = pg_temp.hoy() WHERE id = v_id;
  INSERT INTO public.recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id)
  SELECT pg_temp.ruta('CH'), v_id, 1 + count(*), 1 FROM public.recorrido_pedidos WHERE recorrido_id = pg_temp.ruta('CH');
  RETURN v_id;
END $f$;
CREATE FUNCTION pg_temp.renglon_de(p bigint, p_k text) RETURNS bigint LANGUAGE sql AS $f$
  SELECT id FROM public.pedido_items WHERE pedido_id = p AND producto_id = pg_temp.x(p_k) AND NOT COALESCE(es_bonificacion, false) $f$;
-- Pide y acepta de una vez.
CREATE FUNCTION pg_temp.corrige(p_parada bigint, p_motivo text, e jsonb, p_k text DEFAULT 'AD') RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE j jsonb := pg_temp.corregir('CH', p_parada, p_motivo, e);
BEGIN
  IF j ? 'error' THEN RETURN jsonb_build_object('error', 'al pedirla: ' || (j->>'error')); END IF;
  RETURN pg_temp.aceptar(p_k, (j->>'correccion_id')::bigint);
END $f$;
CREATE FUNCTION pg_temp.c7_01() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.dos(c, 10, 3); e jsonb := pg_temp.envio(p); x bigint := pg_temp.renglon_de(p, 'fardo_promo'); nuevo bigint;
        i bigint; s numeric := pg_temp.stock('fardo_promo'); h text := pg_temp.integridad(); v text; k jsonb;
BEGIN
  i := pg_temp.hecha('CH', e || pg_temp.menos(x, 3, 'rechazo') || pg_temp.pago(pg_temp.ef(1000)));
  v := pg_temp.n('primero, el total', 1000, pg_temp.total(p)) || pg_temp.n('vuelven al depósito', 3, pg_temp.stock('fardo_promo') - s);
  -- Eran 2, no 3.
  k := pg_temp.corrige(i, 'mercaderia', e || pg_temp.menos(x, 2, 'rechazo') || pg_temp.pago(pg_temp.ef(1100)));
  nuevo := pg_temp.renglon_de(p, 'fardo_promo');
  v := v || pg_temp.paso('la primera', k) || pg_temp.b('el renglón volvió con otro número', nuevo IS NOT NULL AND nuevo <> x) || pg_temp.n('el total', 1100, pg_temp.total(p));
  v := v || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja', 1100, pg_temp.caja('CH')) || pg_temp.n('en el depósito', 2, pg_temp.stock('fardo_promo') - s);
  -- Era 1, dicho con el renglón que conocía el teléfono.
  k := pg_temp.corrige(i, 'mercaderia', e || pg_temp.menos(x, 1, 'rechazo') || pg_temp.pago(pg_temp.ef(1200)));
  v := v || pg_temp.paso('la segunda, con el número viejo', k) || pg_temp.n('el total', 1200, pg_temp.total(p));
  -- No rechazó nada, dicho con el que ve ahora.
  v := v || pg_temp.n('en el depósito', 1, pg_temp.stock('fardo_promo') - s);
  k := pg_temp.corrige(i, 'mercaderia', pg_temp.envio(p) || pg_temp.pago(pg_temp.ef(1300)));
  v := v || pg_temp.paso('la tercera', k) || pg_temp.n('el total', 1300, pg_temp.total(p));
  v := v || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja', 1300, pg_temp.caja('CH')) || pg_temp.n('en el depósito', 0, pg_temp.stock('fardo_promo') - s)
         || pg_temp.n('cobros', 1, pg_temp.cobros(c)) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.t('los controles de la base', h, pg_temp.integridad());
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.c7_02() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}')); k jsonb;
BEGIN
  k := pg_temp.corrige(i, 'otra', pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "ausente", "cobro": {"tipo": "nada"}}'), 'EN');
  IF k ? 'error' THEN k := pg_temp.corrige(i, 'mercaderia', pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "ausente", "cobro": {"tipo": "nada"}}'), 'EN'); END IF;
  RETURN pg_temp.paso('la acepta el encargado', k) || pg_temp.t('la boleta', 'pendiente', pg_temp.estado(p))
      || pg_temp.t('por qué', 'ausente', (SELECT motivo_no_entrega::text FROM public.recorrido_pedidos WHERE pedido_id = p))
      || pg_temp.t('va de nuevo', (pg_temp.hoy() + 1)::text, (SELECT fecha_entrega_programada::text FROM public.pedidos WHERE id = p));
END $f$;
CREATE FUNCTION pg_temp.c7_03() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p); i bigint := pg_temp.hecha('CH', e || pg_temp.menos(pg_temp.renglon(p), 1, 'roto')); emp bigint; k jsonb; j jsonb; s bigint;
BEGIN
  SELECT salvedades[1] INTO s FROM public.paradas_terminadas WHERE id = i;
  INSERT INTO public.empleados (nombre, puesto, sucursal_id, activo, creado_por) VALUES ('ZZ prueba empleado', 'transportista', 1, true, pg_temp.u('AD')) RETURNING id INTO emp;
  j := pg_temp.r('AD', format('SELECT public.resolver_salvedad(%s, ''descuento_transportista'', ''prueba'', NULL, ''[{"empleado_id": %s, "monto": 60}]''::jsonb)', s, emp));
  k := pg_temp.corrige(i, 'mercaderia', e);
  RETURN pg_temp.paso('cargarle la rotura', j) || pg_temp.n('se la cargó', 1, (SELECT count(*) FROM public.empleado_movimientos WHERE salvedad_id = s))
      || pg_temp.rechazo('corregir lo roto', k, 'rotura') || pg_temp.n('el total', 900, pg_temp.total(p)) || pg_temp.n('sigue pendiente', 1, jsonb_array_length(pg_temp.correcciones(i)));
END $f$;
CREATE FUNCTION pg_temp.c7_04() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p); i bigint := pg_temp.hecha('CH', e || pg_temp.menos(pg_temp.renglon(p), 2, 'rechazo') || pg_temp.pago(pg_temp.ef(800))); k jsonb; j jsonb; l jsonb; v text;
BEGIN
  j := pg_temp.r('AD', format('SELECT public.anular_salvedad(%s, ''prueba'')', (SELECT salvedades[1] FROM public.paradas_terminadas WHERE id = i)));
  k := pg_temp.corrige(i, 'mercaderia', e || pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(800)));
  v := pg_temp.paso('la oficina lo deshace', j) || pg_temp.rechazo('corregir lo que ya deshizo la oficina', k, 'oficina ya cambi') || pg_temp.n('el total', 1000, pg_temp.total(p)) || pg_temp.n('la caja', 800, pg_temp.caja('CH'));
  l := pg_temp.corrige(i, 'plata', e || pg_temp.menos(pg_temp.renglon(p), 2, 'rechazo') || pg_temp.pago(pg_temp.ef(1000)));
  RETURN v || pg_temp.paso('corregir sólo la plata sí', l) || pg_temp.n('la caja', 1000, pg_temp.caja('CH')) || pg_temp.n('debe', 0, pg_temp.debe(p));
END $f$;
CREATE FUNCTION pg_temp.c7_05() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}'); i bigint; j jsonb; k jsonb;
BEGIN
  j := pg_temp.r('EN', format('SELECT public.marcar_no_entregado(%s, ''ausente'', NULL)', p));
  i := pg_temp.hecha('CH', e);
  k := pg_temp.corrige(i, 'si_se_entrego', e || '{"resultado": "entregado"}' || pg_temp.pago(pg_temp.ef(1000)));
  RETURN pg_temp.paso('la oficina la marca', j) || pg_temp.paso('aceptar', k) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.t('la parada', 'entregado', pg_temp.parada_ruta(p))
      || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c7_06() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}'); i bigint := pg_temp.hecha('CH', e); k jsonb;
BEGIN
  UPDATE public.pedidos SET estado = 'asignado', transportista_id = pg_temp.u('C2') WHERE id = p;
  INSERT INTO public.recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id) VALUES (pg_temp.ruta('C2'), p, 1, 1);
  k := pg_temp.corrige(i, 'si_se_entrego', e || '{"resultado": "entregado"}' || pg_temp.pago(pg_temp.ef(1000)));
  RETURN pg_temp.rechazo('ya está en la calle con otro', k, 'cambió') || pg_temp.t('la boleta', 'asignado', pg_temp.estado(p)) || pg_temp.n('la caja', 0, pg_temp.caja('CH'))
      || pg_temp.t('sigue siendo del otro', pg_temp.u('C2')::text, (SELECT transportista_id::text FROM public.pedidos WHERE id = p));
END $f$;
CREATE FUNCTION pg_temp.c7_07() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p); i bigint; j jsonb; k jsonb;
BEGIN
  j := pg_temp.r('EN', format('SELECT public.marcar_entregas_masivo(ARRAY[%s]::bigint[], %L::uuid, public._tablero_hoy())', p, pg_temp.u('CH')));
  i := pg_temp.hecha('CH', e);
  k := pg_temp.corrige(i, 'no_era_esta', NULL, 'EN');
  RETURN pg_temp.t('antes', 'entregado', pg_temp.estado(p)) || pg_temp.paso('aceptar', k) || pg_temp.t('sigue entregada: la marcó la oficina', 'entregado', pg_temp.estado(p))
      || pg_temp.b('la parada ya no cuenta', (SELECT anulada_at IS NOT NULL FROM public.paradas_terminadas WHERE id = i));
END $f$;
CREATE FUNCTION pg_temp.c7_08() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p); i bigint := pg_temp.hecha('CH', e || pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(900))); k jsonb; v text;
BEGIN
  k := pg_temp.corrige(i, 'no_se_entrego', e || '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}');
  v := pg_temp.paso('no se entregó', k) || pg_temp.t('la boleta', 'pendiente', pg_temp.estado(p)) || pg_temp.n('el total', 1000, pg_temp.total(p)) || pg_temp.n('la caja', 0, pg_temp.caja('CH'));
  k := pg_temp.corrige(i, 'si_se_entrego', e || pg_temp.pago(pg_temp.ef(1000)));
  RETURN v || pg_temp.paso('sí se entregó', k) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.t('la parada', 'entregado', pg_temp.parada_ruta(p)) || pg_temp.n('debe', 0, pg_temp.debe(p))
      || pg_temp.n('la caja', 1000, pg_temp.caja('CH')) || pg_temp.t('no queda reprogramada', pg_temp.hoy()::text, (SELECT fecha_entrega_programada::text FROM public.pedidos WHERE id = p))
      || pg_temp.b('ni marcada como reprogramada', (SELECT entrega_refechada_desde IS NULL FROM public.pedidos WHERE id = p));
END $f$;
CREATE FUNCTION pg_temp.c7_09() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p); q bigint := pg_temp.cobrada('C2', 5, 0); i bigint := pg_temp.hecha('CH', e || pg_temp.pago(pg_temp.ef(1000))); j jsonb; k jsonb;
BEGIN
  j := pg_temp.cerrar_igual('AD', 'C2');
  k := pg_temp.corrige(i, 'mercaderia', e || pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(900)));
  RETURN pg_temp.paso('se cierra la del otro', j) || pg_temp.paso('aceptar', k) || pg_temp.n('el total', 900, pg_temp.total(p)) || pg_temp.n('la caja', 900, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c7_10() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p); i bigint := pg_temp.hecha('CH', e || pg_temp.pago(pg_temp.ef(400) || pg_temp.tr(600))); k jsonb; v text;
BEGIN
  v := pg_temp.n('primero, a verificar', 600, pg_temp.a_verificar(c));
  k := pg_temp.corrige(i, 'plata', e || pg_temp.pago(pg_temp.ef(1000)));
  RETURN v || pg_temp.paso('aceptar', k) || pg_temp.n('nada a verificar', 0, (SELECT count(*) FROM public.transferencias_verificacion WHERE cliente_id = c)) || pg_temp.n('la caja', 1000, pg_temp.caja('CH')) || pg_temp.n('debe', 0, pg_temp.debe(p));
END $f$;
CREATE FUNCTION pg_temp.c7_11() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p); i bigint := pg_temp.hecha('CH', e || pg_temp.pago(pg_temp.ef(1000))); j jsonb; k jsonb;
BEGIN
  j := pg_temp.r('AD', format('SELECT public.corregir_cobro_rendicion(%s, ''transferencia'', NULL, ''prueba'')', (SELECT id FROM public.pagos WHERE cliente_id = c)));
  k := pg_temp.corrige(i, 'plata', e || pg_temp.pago(pg_temp.ef(800)));
  RETURN pg_temp.paso('la oficina la cambia', j) || pg_temp.rechazo('aceptarla encima', k, 'cambi') || pg_temp.n('debe', 0, pg_temp.debe(p));
END $f$;
CREATE FUNCTION pg_temp.c7_12() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p); i bigint := pg_temp.hecha('CH', e); k jsonb;
BEGIN
  k := pg_temp.corrige(i, 'plata', e || pg_temp.sin_pago('en_hoja'), 'EN');
  RETURN pg_temp.paso('la acepta el encargado: no carga plata', k) || pg_temp.n('aparece en la lista de la hoja', 1, pg_temp.en_hoja(p)) || pg_temp.n('debe', 1000, pg_temp.debe(p));
END $f$;
CREATE FUNCTION pg_temp.c7_13() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p) || pg_temp.pago(pg_temp.ef(1000)); i bigint := pg_temp.hecha('CH', e); k jsonb; l jsonb;
BEGIN
  k := pg_temp.corrige(i, 'plata', e || pg_temp.pago(pg_temp.ef(800)));
  l := pg_temp.r('CH', format('SELECT public.terminar_parada(%L::jsonb, gen_random_uuid())', e));
  RETURN pg_temp.paso('aceptar', k) || pg_temp.paso('el envío original', l) || pg_temp.t('ya estaba', 'true', l->>'ya_terminada') || pg_temp.t('y se corrigió', 'true', l->>'ya_corregida')
      || pg_temp.n('la caja', 800, pg_temp.caja('CH')) || pg_temp.n('cobros', 1, pg_temp.cobros(c));
END $f$;
CREATE FUNCTION pg_temp.c7_14() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p); i bigint := pg_temp.hecha('CH', e || pg_temp.pago(pg_temp.ef(1000))); k jsonb; l jsonb; h text := pg_temp.integridad();
BEGIN
  k := pg_temp.corrige(i, 'plata', e || pg_temp.pago(pg_temp.ef(800)));
  l := pg_temp.corrige(i, 'plata', e || pg_temp.pago(pg_temp.ef(950)));
  RETURN pg_temp.paso('la primera', k) || pg_temp.paso('la segunda', l) || pg_temp.n('la caja', 950, pg_temp.caja('CH')) || pg_temp.n('con su redondeo no debe nada', 0, pg_temp.debe(p)) || pg_temp.n('cobros', 1, pg_temp.cobros(c))
      || pg_temp.n('quedan los dos anulados', 2, (SELECT count(*) FROM public.cobros_anulados WHERE cliente_id = c)) || pg_temp.t('los controles de la base', h, pg_temp.integridad());
END $f$;
CREATE FUNCTION pg_temp.c7_15() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); o bigint := pg_temp.vieja(c, 5); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p); i bigint := pg_temp.hecha('CH', e || pg_temp.pago(pg_temp.ef(1500), ARRAY[p, o])); k jsonb; v text;
BEGIN
  v := pg_temp.n('primero, la vieja', 0, pg_temp.debe(o));
  k := pg_temp.corrige(i, 'plata', e || pg_temp.pago(pg_temp.ef(1000)));
  RETURN v || pg_temp.paso('aceptar', k) || pg_temp.n('la vieja debe de nuevo', 500, pg_temp.debe(o)) || pg_temp.n('ésta no', 0, pg_temp.debe(p)) || pg_temp.n('la caja', 1000, pg_temp.caja('CH')) || pg_temp.n('a favor', 0, pg_temp.a_favor(c));
END $f$;
CREATE FUNCTION pg_temp.c7_16() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); r bigint := pg_temp.arma_revisar(p); i bigint := pg_temp.la_parada(c); k jsonb; e jsonb := pg_temp.envio(p);
BEGIN
  k := pg_temp.corrige(i, 'mercaderia', e || pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(900)));
  RETURN pg_temp.paso('aceptar', k) || pg_temp.n('el total', 900, pg_temp.total(p)) || pg_temp.n('uno solo para revisar', 1, jsonb_array_length(pg_temp.revisar(c))) || pg_temp.n('por', 900, (pg_temp.revisar(c)->0->>'monto')::numeric)
      || pg_temp.b('dice que ya estaba cobrado', pg_temp.revisar(c)->0->'motivos' ? 'ya_cobrado');
END $f$;
CREATE FUNCTION pg_temp.c7_17() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p) || pg_temp.pago(pg_temp.ef(1000)); i bigint := pg_temp.hecha('CH', e); j jsonb; k jsonb; l jsonb;
BEGIN
  j := pg_temp.corregir('CH', i, 'plata', e);
  k := pg_temp.corregir('CH', i, 'otra', e, 'el cliente firmó con otro nombre'); l := pg_temp.aceptar('EN', (k->>'correccion_id')::bigint);
  RETURN pg_temp.rechazo('pedir lo mismo', j, '^22023') || pg_temp.paso('«otra cosa» con su nota sí', k) || pg_temp.paso('la acepta el encargado: no cambia nada', l) || pg_temp.n('la caja', 1000, pg_temp.caja('CH'));
END $f$;

-- ================================================================== 7 (sigue) · lo que encontró la revisión independiente =
INSERT INTO casos VALUES
 ('7.18','No se pudo, la oficina la vuelve a poner en la misma hoja y ahí la entrega'), ('7.19','«No era ésta», y después la entrega de verdad con lo mismo'),
 ('7.20','No pudo entregar uno de una hoja que ya es de otro chofer'), ('7.21','La oficina anuló el cobro y el teléfono lo manda otra vez'),
 ('7.22','La oficina revirtió la entrega: la parada está por hacer'), ('7.23','Está en la hoja, y a la boleta le hicieron una nota o le imputaron un saldo'),
 ('7.24','Con el número de una hoja que no es suya'), ('7.25','El pedido del lunes, vuelto a rutear al mismo chofer el martes'),
 ('7.26','La oficina acepta el cobro antes que la entrega'), ('7.27','El cobro de un pedido que ya lleva otro, aceptado'),
 ('7.28','No se pudo entregar, y pagó de más por la vieja'), ('7.29','La oficina cobró una parte en su propia caja y el teléfono no lo sabía'),
 ('7.30','La oficina ya había cobrado una parte y el teléfono lo sabía'), ('7.31','No se pudo marcar la entrega y pagó'),
 ('7.32','Anular un cobro que quedó en la foto de una caja cerrada'), ('7.33','Anular un cobro cuya transferencia entró: dice por qué no'),
 ('7.34','El rechazo total le había sacado a la boleta lo que cobró la oficina'), ('7.35','Un cobro aceptado en la caja de hoy se corrige dos veces'),
 ('7.36','Lo que quedó a favor ya pagó una boleta nueva, y se corrige la mercadería'), ('7.37','La boleta estaba paga con saldo a favor, la rechazó entera y en realidad no'),
 ('7.38','Cambia por qué no se entregó, y con eso si va mañana'), ('7.39','Aceptar una corrección sin decir qué se miró'),
 ('7.40','Una corrección con la boleta de otro cliente'), ('7.41','«No era ésta», y la entrega la había marcado la oficina'),
 ('7.42','La entrega corregida no cambia de día'), ('7.43','Pedir que se corrija una de ayer no le pide nada a la caja de hoy'),
 ('7.44','Una corrección de una parada propia'), ('7.45','La corrección quedó pendiente y el pedido volvió a salir'),
 ('7.46','No se pudo entregar, el cobro quedó para revisar y el pedido volvió a salir'), ('7.47','Está en la hoja, y la oficina lo carga en su propia caja'),
 ('7.48','La entrega de ayer se revirtió y hoy se entregó de nuevo: corregir la de ayer'), ('7.49','La entrega se revirtió y la oficina la marcó otra vez'),
 ('7.50','Un rechazo en otra boleta le había sacado parte a ese cobro'), ('7.51','Una de las boletas del cobro pasó a otro cliente con su plata'),
 ('7.52','Aceptado, anulado, corregido a que quedó debiendo y otra vez a que pagó'), ('7.53','La oficina descartó la entrega y el pedido sigue en la calle con él'),
 ('7.54','Un administrador le sacó el saldo a favor a la boleta, y se corrige la mercadería'), ('7.55','No se entregó, y la oficina la había marcado entregada'),
 ('7.56','Aceptado en la caja de hoy, anulado, y al final sí había pagado'),
 ('7.57','La oficina cargó después un rechazo en la misma boleta, y se corrige el cobro'), ('7.58','Con un rechazo sin descontar, primero la entrega y después el cobro'),
 ('7.59','De un saldo a favor, la parada soltó una parte y un administrador el resto'), ('7.60','No se entregó, la oficina la había marcado y además tenía un cobro'),
 ('7.61','La oficina cargó después un rechazo, y al final no había pagado'), ('7.62','La oficina cargó después un rechazo, y no era ésta o no se entregó'),
 ('7.63','La entrega sin marcar, y la corrección le suma un rechazo o un cobro'),
 ('7.64','El cobro era de otra boleta, o se lo cambió otra boleta');
CREATE FUNCTION pg_temp.de_nuevo(p bigint, p_k text DEFAULT 'CH', p_dias int DEFAULT 0) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE k jsonb;
BEGIN
  k := pg_temp.r('EN', format('SELECT to_jsonb(public.aplicar_orden_ruta(%L::uuid, %L::jsonb, NULL, NULL, NULL, %L::date))', pg_temp.u(p_k),
         (SELECT jsonb_agg(jsonb_build_object('pedido_id', x.id, 'orden_entrega', x.n))
            FROM (SELECT o.id, row_number() OVER (ORDER BY o.id = p, o.id) AS n FROM public.pedidos o
                   WHERE o.id = p OR (o.estado = 'asignado' AND EXISTS (SELECT 1 FROM public.recorrido_pedidos rp WHERE rp.pedido_id = o.id AND rp.recorrido_id = pg_temp.ruta(p_k, p_dias)))) x),
         pg_temp.hoy() - p_dias));
  IF k ? 'error' THEN RAISE EXCEPTION 'no se ruteó: %', k; END IF;
END $f$;
CREATE FUNCTION pg_temp.manda(e jsonb, p_k text DEFAULT 'CH') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.r(p_k, format('SELECT public.terminar_parada(%L::jsonb, gen_random_uuid())', e)) $f$;
CREATE FUNCTION pg_temp.un_rato_antes(e jsonb, p text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT jsonb_set(e, '{terminada_at}', to_jsonb((e->>'terminada_at')::timestamptz - p::interval)) $f$;
-- La parada de ese pedido como la ve el chofer hoy.
CREATE FUNCTION pg_temp.su_parada(p bigint) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT x FROM jsonb_array_elements(pg_temp.r('CH', 'SELECT public.mi_reparto()')->'paradas') x WHERE (x->>'pedido_id')::bigint = p $f$;
CREATE FUNCTION pg_temp.sin_marcar(p_k text) RETURNS numeric LANGUAGE sql AS $f$ SELECT public._reparto_sin_marcar(pg_temp.u(p_k), 1, pg_temp.hoy()) $f$;
CREATE FUNCTION pg_temp.falta_cargar(p_parada bigint) RETURNS boolean LANGUAGE sql AS $f$
  SELECT EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(pg_temp.pendientes()->'cobros_en_hoja', '[]')) x WHERE (x->>'parada_id')::bigint = p_parada) $f$;
CREATE FUNCTION pg_temp.c7_18() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p); no jsonb; i bigint; q jsonb; j jsonb; k jsonb; l jsonb; v text;
BEGIN
  no := pg_temp.un_rato_antes(e, '2 hours') || '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}';
  i := pg_temp.hecha('CH', no);
  v := pg_temp.n('marcada', 0, pg_temp.sin_marcar('CH'));
  PERFORM pg_temp.de_nuevo(p);
  v := v || pg_temp.t('la boleta', 'asignado', pg_temp.estado(p)) || pg_temp.t('la parada', 'pendiente', pg_temp.parada_ruta(p)) || pg_temp.n('falta marcarla', 1, pg_temp.sin_marcar('CH'))
         || pg_temp.t('su reparto la muestra', 'pendiente', pg_temp.su_parada(p)->>'estado_entrega') || pg_temp.t('sin darla por terminada', NULL, pg_temp.su_parada(p)->>'parada_id');
  q := pg_temp.corregir('CH', i, 'otra', no, 'prueba: otro motivo');
  j := pg_temp.manda(no);                                              -- el envío de antes llega otra vez
  v := v || pg_temp.rechazo('corregir la de antes', q, 'terminala de nuevo') || pg_temp.t('el de antes', 'true', j->>'ya_terminada') || pg_temp.t('no la marca', 'pendiente', pg_temp.parada_ruta(p));
  k := pg_temp.manda(e || pg_temp.pago(pg_temp.ef(1000)));
  v := v || pg_temp.paso('la segunda vez', k) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja', 1000, pg_temp.caja('CH'))
         || pg_temp.t('el cobro', 'cobrado', k->'cobro'->>'estado') || pg_temp.t('su reparto la ve', k->>'parada_id', pg_temp.su_parada(p)->>'parada_id') || pg_temp.n('no falta ninguna', 0, pg_temp.sin_marcar('CH'));
  l := pg_temp.manda(no);                                              -- y otra más, ya entregada
  RETURN v || pg_temp.t('el de antes, después', 'true', l->>'ya_terminada') || pg_temp.t('la boleta sigue', 'entregado', pg_temp.estado(p)) || pg_temp.n('la caja sigue', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c7_19() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); i bigint; j jsonb; k jsonb; l jsonb; v text;
BEGIN
  i := pg_temp.hecha('CH', pg_temp.un_rato_antes(e, '3 hours'));
  j := pg_temp.corregir('CH', i, 'no_era_esta', NULL); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  v := pg_temp.paso('aceptar', k) || pg_temp.n('primero, la caja', 0, pg_temp.caja('CH'));
  -- La entregó de verdad antes de que la oficina aceptara, sin señal, y pagó lo mismo.
  l := pg_temp.manda(pg_temp.un_rato_antes(e, '1 hour'));
  v := v || pg_temp.paso('la de verdad', l) || pg_temp.t('el cobro', 'cobrado', l->'cobro'->>'estado') || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('la caja', 1000, pg_temp.caja('CH'));
  -- El que se deshizo llega otra vez: no revive ni suma.
  l := pg_temp.manda(pg_temp.un_rato_antes(e, '3 hours'));
  RETURN v || pg_temp.t('el deshecho', 'true', l->>'ya_corregida') || pg_temp.n('la caja sigue', 1000, pg_temp.caja('CH')) || pg_temp.n('cobros', 1, pg_temp.cobros(c));
END $f$;
CREATE FUNCTION pg_temp.c7_20() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}'); j jsonb; k jsonb;
BEGIN
  k := pg_temp.r('EN', format('SELECT to_jsonb(public.cambiar_transportista_recorrido(%s, %L::uuid))', pg_temp.ruta('CH'), pg_temp.u('C2')));
  IF k ? 'error' THEN RAISE EXCEPTION 'no se pasó: %', k; END IF;
  j := pg_temp.manda(e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('queda sin aplicar', 'sin_aplicar', j->>'entrega') || pg_temp.t('por', 'otro_chofer', j->>'entrega_motivo')
      || pg_temp.t('la parada del otro', 'pendiente', pg_temp.parada_ruta(p)) || pg_temp.t('el pedido', 'asignado', pg_temp.estado(p)) || pg_temp.n('al otro le falta marcarla', 1, pg_temp.sin_marcar('C2'));
END $f$;
CREATE FUNCTION pg_temp.c7_21() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); j jsonb; k jsonb; v text;
BEGIN
  j := pg_temp.manda(e); v := pg_temp.t('primero', 'cobrado', pg_temp.manda(e)->'cobro'->>'estado');
  k := pg_temp.anular('AD', (j->'cobro'->>'cobro_id')::bigint);
  j := pg_temp.manda(e);
  RETURN v || pg_temp.paso('anular', k) || pg_temp.t('ya estaba', 'true', j->>'ya_terminada') || pg_temp.t('dice que el cobro está anulado', 'anulado', j->'cobro'->>'estado') || pg_temp.n('la caja', 0, pg_temp.caja('CH')) || pg_temp.n('debe', 1000, pg_temp.debe(p));
END $f$;
CREATE FUNCTION pg_temp.c7_22() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p); i bigint := pg_temp.hecha('CH', pg_temp.un_rato_antes(e, '2 hours')); j jsonb; v text;
BEGIN
  v := pg_temp.n('marcada', 0, pg_temp.sin_marcar('CH'));
  j := pg_temp.rest('AD', format('UPDATE public.pedidos SET estado = ''asignado'' WHERE id = %s', p));
  v := v || pg_temp.paso('revertir', j) || pg_temp.t('la boleta', 'asignado', pg_temp.estado(p)) || pg_temp.n('falta marcarla', 1, pg_temp.sin_marcar('CH')) || pg_temp.t('su reparto la muestra', 'pendiente', pg_temp.su_parada(p)->>'estado_entrega') || pg_temp.t('sin darla por terminada', NULL, pg_temp.su_parada(p)->>'parada_id');
  j := pg_temp.manda(e || pg_temp.pago(pg_temp.ef(1000)));
  RETURN v || pg_temp.paso('de nuevo', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja', 1000, pg_temp.caja('CH')) || pg_temp.b('es otra parada', (j->>'parada_id')::bigint <> i);
END $f$;
CREATE FUNCTION pg_temp.c7_23() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.sin_pago('en_hoja'))); j jsonb; g bigint; v text;
BEGIN
  v := pg_temp.b('primero, en la lista', pg_temp.falta_cargar(i));
  j := pg_temp.r('AD', format('SELECT public.crear_nota_credito_venta(%s, %s, %L::jsonb, ''descuento_comercial'')', p, c,
         jsonb_build_array(jsonb_build_object('pedido_item_id', pg_temp.renglon(p), 'producto_id', pg_temp.x('fardo'), 'monto', 100))));
  v := v || pg_temp.paso('la nota', j) || pg_temp.n('debe', 900, pg_temp.debe(p)) || pg_temp.b('con la nota sigue', pg_temp.falta_cargar(i));
  INSERT INTO public.pagos (cliente_id, monto, forma_pago, fecha, usuario_id, cobrado_por, sucursal_id) VALUES (c, 200, 'efectivo', pg_temp.hoy() - 5, pg_temp.u('AD'), pg_temp.u('CH'), 1) RETURNING id INTO g;
  j := pg_temp.r('AD', format('SELECT to_jsonb(public.imputar_credito_a_pedido(%s, %s, NULL, gen_random_uuid()))', g, p));
  v := v || pg_temp.paso('el saldo a favor', j) || pg_temp.n('debe', 700, pg_temp.debe(p)) || pg_temp.b('con el saldo a favor sigue', pg_temp.falta_cargar(i));
  j := pg_temp.oficina('EN', p, pg_temp.ef(700));
  RETURN v || pg_temp.paso('cargarlo', j) || pg_temp.b('cargado, sale', NOT pg_temp.falta_cargar(i));
END $f$;
CREATE FUNCTION pg_temp.c7_24() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); o bigint := pg_temp.boleta(pg_temp.cliente(), 5, 'C2', 2); j jsonb;
BEGIN
  -- Un envío armado con el número de la hoja de otro, de hace dos días, y con esa hora.
  j := pg_temp.manda(pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))) || jsonb_build_object('recorrido_id', pg_temp.ruta('C2', 2), 'terminada_at', pg_temp.hora(2)));
  RETURN pg_temp.paso('terminar', j) || pg_temp.n('la caja de hoy', 1000, pg_temp.caja('CH')) || pg_temp.n('la de aquel día', 0, pg_temp.caja('CH', 2)) || pg_temp.t('la otra boleta', 'asignado', pg_temp.estado(o));
END $f$;
CREATE FUNCTION pg_temp.c7_25() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'CH', 1); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)), 1); j jsonb;
BEGIN
  PERFORM pg_temp.de_nuevo(p);
  IF EXISTS (SELECT 1 FROM public.recorrido_pedidos WHERE pedido_id = p AND recorrido_id = pg_temp.ruta('CH', 1)) THEN RAISE EXCEPTION 'sigue en la hoja de ayer'; END IF;
  j := pg_temp.manda(e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('la caja de ayer', 1000, pg_temp.caja('CH', 1)) || pg_temp.n('la de hoy', 0, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c7_26() RETURNS text LANGUAGE plpgsql AS $f$
-- El pedido volvió a pendiente: la entrega queda sin aplicar y el cobro, para revisar.
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); j jsonb; k jsonb; l jsonb; m jsonb; r bigint; v text;
BEGIN
  j := pg_temp.r('EN', format('SELECT to_jsonb(public.quitar_pedido_de_recorridos_activos(%s))', p));
  UPDATE public.pedidos SET estado = 'pendiente', transportista_id = NULL WHERE id = p;
  j := pg_temp.manda(e); r := (j->'cobro'->>'revisar_id')::bigint;
  v := pg_temp.t('la entrega', 'sin_aplicar', j->>'entrega') || pg_temp.t('el cobro', 'para_revisar', j->'cobro'->>'estado');
  k := pg_temp.resolver('AD', r, 'aceptar');
  v := v || pg_temp.rechazo('aceptar primero el cobro', k, 'entrega') || pg_temp.n('nada suelto', 0, pg_temp.a_favor(c)) || pg_temp.n('la caja', 0, pg_temp.caja('CH'));
  l := pg_temp.r('EN', format('SELECT public.resolver_parada_pendiente(%s, true, ''prueba'')', j->>'parada_id'));
  m := pg_temp.resolver('AD', r, 'aceptar');
  RETURN v || pg_temp.paso('aplicar la entrega', l) || pg_temp.paso('aceptar', m) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('a favor', 0, pg_temp.a_favor(c)) || pg_temp.n('la caja', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c7_27() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); j jsonb; k jsonb;
BEGIN
  k := pg_temp.r('EN', format('SELECT to_jsonb(public.cambiar_transportista_recorrido(%s, %L::uuid))', pg_temp.ruta('CH'), pg_temp.u('C2')));
  IF k ? 'error' THEN RAISE EXCEPTION 'no se pasó: %', k; END IF;
  j := pg_temp.manda(e); k := pg_temp.resolver('AD', (j->'cobro'->>'revisar_id')::bigint, 'aceptar');
  RETURN pg_temp.paso('aceptar', k) || pg_temp.n('la boleta queda paga', 0, pg_temp.debe(p)) || pg_temp.n('nada suelto', 0, pg_temp.a_favor(c)) || pg_temp.n('la caja de quien cobró', 1000, pg_temp.caja('CH')) || pg_temp.n('la del otro', 0, pg_temp.caja('C2'));
END $f$;
CREATE FUNCTION pg_temp.c7_28() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); o bigint := pg_temp.vieja(c, 5); p bigint := pg_temp.boleta(c, 10); j jsonb;
BEGIN
  j := pg_temp.manda(pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cliente_rechaza"}') || pg_temp.pago(pg_temp.ef(800), ARRAY[o]));
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('el cobro', 'cobrado', j->'cobro'->>'estado') || pg_temp.n('la vieja', 0, pg_temp.debe(o)) || pg_temp.n('la que no se entregó debe todo', 1000, pg_temp.debe(p))
      || pg_temp.n('lo de más, a favor', 300, pg_temp.a_favor(c)) || pg_temp.n('la caja', 800, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c7_29() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))); j jsonb;
BEGIN
  PERFORM pg_temp.oficina('EN', p, pg_temp.ef(300), 'EN');
  j := pg_temp.manda(e);
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('el cobro', 'para_revisar', j->'cobro'->>'estado') || pg_temp.b('por', j->'cobro'->'motivos' ? 'ya_cobrado')
      || pg_temp.n('debe', 700, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH')) || pg_temp.n('nada a favor', 0, pg_temp.a_favor(c));
END $f$;
CREATE FUNCTION pg_temp.c7_30() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); j jsonb;
BEGIN
  PERFORM pg_temp.oficina('EN', p, pg_temp.ef(600));
  j := pg_temp.manda(pg_temp.envio(p, pg_temp.pago(pg_temp.ef(400))));   -- lo que tenía en pantalla ya traía los 600
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('el cobro', 'cobrado', j->'cobro'->>'estado') || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c7_31() RETURNS text LANGUAGE plpgsql AS $f$
-- La oficina editó los renglones (el total quedó igual): el rechazo no se puede aplicar, y la plata depende de él.
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.dos(c, 5, 5); e jsonb := pg_temp.envio(p); x bigint := pg_temp.renglon_de(p, 'fardo_promo'); j jsonb;
BEGIN
  SET LOCAL session_replication_role = replica;
  UPDATE public.pedido_items SET cantidad = cantidad + CASE WHEN id = x THEN -1 ELSE 1 END, subtotal = subtotal + CASE WHEN id = x THEN -100 ELSE 100 END WHERE pedido_id = p;
  SET LOCAL session_replication_role = origin;
  j := pg_temp.manda(e || pg_temp.menos(x, 1, 'rechazo') || pg_temp.pago(pg_temp.ef(900)));
  RETURN pg_temp.paso('terminar', j) || pg_temp.t('la entrega', 'sin_aplicar', j->>'entrega') || pg_temp.t('por', 'renglones', j->>'entrega_motivo') || pg_temp.t('el cobro', 'para_revisar', j->'cobro'->>'estado')
      || pg_temp.b('dice por qué', j->'cobro'->'motivos' ? 'entrega_sin_aplicar') || pg_temp.n('la caja', 0, pg_temp.caja('CH')) || pg_temp.n('pagado', 0, pg_temp.pagado(p));
END $f$;
CREATE FUNCTION pg_temp.c7_32() RETURNS text LANGUAGE plpgsql AS $f$
-- La caja se cerró con ese pago y después se le puso otra persona, con la caja abierta: el papel firmado lo tiene igual.
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); k jsonb; v text;
BEGIN
  v := pg_temp.paso('cerrar', pg_temp.cerrar('EN', 'CH'));
  SET LOCAL session_replication_role = replica;
  UPDATE public.pagos SET cobrado_por = pg_temp.u('C2') WHERE pedido_id = p;
  SET LOCAL session_replication_role = origin;
  k := pg_temp.anular('AD', pg_temp.cobro_de(p));
  RETURN v || pg_temp.rechazo('anular', k, 'cerrada') || pg_temp.n('sigue pago', 0, pg_temp.debe(p));
END $f$;
CREATE FUNCTION pg_temp.c7_33() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.tr(1000)))); k jsonb;
BEGIN
  k := pg_temp.r('AD', format('SELECT public.marcar_transferencia(%s, ''entro'')', pg_temp.transf(c)));
  RETURN pg_temp.paso('marcar', k) || pg_temp.rechazo('anular', pg_temp.anular('AD', pg_temp.cobro_de(p)), 'deshacé el «Entró»') || pg_temp.n('sigue pago', 0, pg_temp.debe(p));
END $f$;
CREATE FUNCTION pg_temp.programada(p bigint) RETURNS text LANGUAGE sql AS $f$ SELECT fecha_entrega_programada::text FROM public.pedidos WHERE id = p $f$;
CREATE FUNCTION pg_temp.c7_34() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb; i bigint; j jsonb; k jsonb; v text;
BEGIN
  PERFORM pg_temp.oficina('EN', p, pg_temp.ef(1000));
  e := pg_temp.envio(p, pg_temp.sin_pago('nada'));
  i := pg_temp.hecha('CH', e || pg_temp.menos(pg_temp.renglon(p), 10, 'rechazo'));
  v := pg_temp.n('primero, la caja', 0, pg_temp.caja('CH'));
  j := pg_temp.corregir('CH', i, 'mercaderia', e);
  v := v || pg_temp.t('avisa que mueve plata', 'true', j->>'mueve_plata') || pg_temp.rechazo('un encargado', pg_temp.aceptar('EN', (j->>'correccion_id')::bigint), 'administrador') || pg_temp.n('la caja no se movió', 0, pg_temp.caja('CH'));
  k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN v || pg_temp.paso('un administrador', k) || pg_temp.n('la caja', 1000, pg_temp.caja('CH')) || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('el total', 1000, pg_temp.total(p));
END $f$;
CREATE FUNCTION pg_temp.c7_35() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint; e jsonb; j jsonb; k jsonb; l jsonb; i bigint; v text;
BEGIN
  PERFORM pg_temp.cobrada('CH', 3, 1);
  p := pg_temp.boleta(c, 10, 'CH', 1); e := pg_temp.envio(p, '{}', 1);
  v := pg_temp.paso('cerrar ayer', pg_temp.cerrar_igual('AD', 'CH', 1));
  j := pg_temp.manda(e || pg_temp.pago(pg_temp.ef(1000))); i := (j->>'parada_id')::bigint;
  k := pg_temp.resolver('AD', (j->'cobro'->>'revisar_id')::bigint, 'aceptar');
  v := v || pg_temp.paso('aceptar', k) || pg_temp.n('la caja de hoy', 1000, pg_temp.caja('CH'));
  k := pg_temp.corrige(i, 'plata', e || pg_temp.pago(pg_temp.ef(800)));
  v := v || pg_temp.paso('la primera', k) || pg_temp.n('la caja de hoy', 800, pg_temp.caja('CH'));
  l := pg_temp.corrige(i, 'plata', e || pg_temp.pago(pg_temp.ef(900)));
  RETURN v || pg_temp.paso('la segunda', l) || pg_temp.n('la caja de hoy', 900, pg_temp.caja('CH')) || pg_temp.n('debe', 100, pg_temp.debe(p)) || pg_temp.n('cobros', 1, pg_temp.cobros(c));
END $f$;
CREATE FUNCTION pg_temp.c7_36() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p); i bigint := pg_temp.hecha('CH', e || pg_temp.pago(pg_temp.ef(1500))); n bigint; k jsonb; h text := pg_temp.integridad(); v text;
BEGIN
  v := pg_temp.n('primero, a favor', 500, pg_temp.a_favor(c));
  n := pg_temp.boleta(c, 5, 'C2');                                     -- al cargarla absorbe los 500
  v := v || pg_temp.n('la nueva', 0, pg_temp.debe(n)) || pg_temp.n('a favor', 0, pg_temp.a_favor(c));
  k := pg_temp.corrige(i, 'mercaderia', e || pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(1500)));
  RETURN v || pg_temp.paso('aceptar', k) || pg_temp.n('la nueva sigue paga', 0, pg_temp.debe(n)) || pg_temp.n('a favor, el que rechazó', 100, pg_temp.a_favor(c)) || pg_temp.n('la caja', 1500, pg_temp.caja('CH'))
      || pg_temp.n('ésta', 0, pg_temp.debe(p)) || pg_temp.t('los controles de la base', h, pg_temp.integridad());
END $f$;
CREATE FUNCTION pg_temp.c7_37() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint; e jsonb; i bigint; j jsonb; k jsonb; l jsonb; h text := pg_temp.integridad(); v text;
BEGIN
  INSERT INTO public.pagos (cliente_id, monto, forma_pago, fecha, usuario_id, cobrado_por, sucursal_id) VALUES (c, 1000, 'efectivo', pg_temp.hoy() - 5, pg_temp.u('AD'), pg_temp.u('AD'), 1);
  p := pg_temp.boleta(c, 10); e := pg_temp.envio(p, pg_temp.sin_pago('nada'));
  v := pg_temp.n('nace paga', 0, pg_temp.debe(p));
  i := pg_temp.hecha('CH', e || pg_temp.menos(pg_temp.renglon(p), 10, 'rechazo'));
  v := v || pg_temp.n('queda a favor', 1000, pg_temp.a_favor(c));
  j := pg_temp.corregir('CH', i, 'mercaderia', e);
  v := v || pg_temp.rechazo('un encargado', pg_temp.aceptar('EN', (j->>'correccion_id')::bigint), 'administrador');
  k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  v := v || pg_temp.paso('un administrador', k) || pg_temp.n('vuelve a estar paga', 0, pg_temp.debe(p)) || pg_temp.n('nada suelto', 0, pg_temp.a_favor(c)) || pg_temp.n('la caja', 0, pg_temp.caja('CH'));
  -- Y una más: rechazó 4.
  l := pg_temp.corrige(i, 'mercaderia', e || jsonb_build_object('no_entregado', jsonb_build_array(jsonb_build_object('pedido_item_id', pg_temp.renglon(p), 'cantidad', 4, 'motivo', 'rechazo'))));
  RETURN v || pg_temp.paso('la segunda', l) || pg_temp.n('el total', 600, pg_temp.total(p)) || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('a favor', 400, pg_temp.a_favor(c)) || pg_temp.t('los controles de la base', h, pg_temp.integridad());
END $f$;
CREATE FUNCTION pg_temp.con_nota(p_parada bigint, e jsonb, p_nota text) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE j jsonb := pg_temp.corregir('CH', p_parada, 'otra', e, p_nota);
BEGIN
  RETURN CASE WHEN j ? 'error' THEN j ELSE pg_temp.aceptar('EN', (j->>'correccion_id')::bigint) END;
END $f$;
CREATE FUNCTION pg_temp.c7_38() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); q bigint := pg_temp.boleta(c, 10); a jsonb := '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}'; b jsonb := '{"resultado": "no_entregado", "motivo": "cliente_rechaza", "cobro": {"tipo": "nada"}}';
        i bigint := pg_temp.hecha('CH', pg_temp.envio(p, a)); o bigint := pg_temp.hecha('CH', pg_temp.envio(q, b)); hoy text := pg_temp.hoy()::text; man text := (pg_temp.hoy() + 1)::text; k jsonb; l jsonb; v text;
BEGIN
  v := pg_temp.t('cerrado: va mañana', man, pg_temp.programada(p)) || pg_temp.t('no lo quiso: no', hoy, pg_temp.programada(q));
  k := pg_temp.con_nota(i, pg_temp.envio(p, b), 'no lo quiso'); l := pg_temp.con_nota(o, pg_temp.envio(q, a), 'estaba cerrado');
  v := v || pg_temp.paso('uno', k) || pg_temp.paso('el otro', l) || pg_temp.t('ahora no', hoy, pg_temp.programada(p)) || pg_temp.t('ahora sí', man, pg_temp.programada(q))
         || pg_temp.t('sigue no entregado', 'no_entregado', pg_temp.parada_ruta(p)) || pg_temp.t('el pedido', 'pendiente', pg_temp.estado(q))
         || pg_temp.t('el motivo que se lee', 'cliente_rechaza', (SELECT motivo_no_entrega FROM public.recorrido_pedidos WHERE pedido_id = p));
  -- La oficina le puso otra fecha: manda la suya.
  UPDATE public.pedidos SET fecha_entrega_programada = pg_temp.hoy() + 5 WHERE id = q;
  k := pg_temp.con_nota(o, pg_temp.envio(q, b), 'no lo quiso');
  RETURN v || pg_temp.paso('otra vez', k) || pg_temp.t('la fecha de la oficina', (pg_temp.hoy() + 5)::text, pg_temp.programada(q)) || pg_temp.t('el motivo sí', 'cliente_rechaza', (SELECT motivo_no_entrega FROM public.recorrido_pedidos WHERE pedido_id = q));
END $f$;
CREATE FUNCTION pg_temp.c7_39() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(600)))); j jsonb := pg_temp.corregir('CH', i, 'plata', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))));
BEGIN
  RETURN pg_temp.rechazo('aceptar', pg_temp.r('AD', format('SELECT public.resolver_correccion_parada(%s, true)', j->>'correccion_id')), 'volvé a mirarla') || pg_temp.n('la caja', 600, pg_temp.caja('CH'))
      || pg_temp.paso('rechazarla no la pide', pg_temp.r('AD', format('SELECT public.resolver_correccion_parada(%s, false, ''prueba: no fue así'')', j->>'correccion_id')));
END $f$;
CREATE FUNCTION pg_temp.c7_40() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); o bigint := pg_temp.vieja(pg_temp.cliente(), 5); e jsonb := pg_temp.envio(p); i bigint := pg_temp.hecha('CH', e || pg_temp.pago(pg_temp.ef(1000)));
BEGIN
  RETURN pg_temp.rechazo('la de otro cliente', pg_temp.corregir('CH', i, 'plata', e || pg_temp.pago(pg_temp.ef(1500), ARRAY[p, o])), 'no es de este cliente');
END $f$;
CREATE FUNCTION pg_temp.c7_41() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p); s numeric := pg_temp.stock(); i bigint; j jsonb; k jsonb; v text;
BEGIN
  j := pg_temp.rest('AD', format('UPDATE public.pedidos SET estado = ''entregado'', fecha_entrega = now() WHERE id = %s', p));
  i := pg_temp.hecha('CH', e || pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo'));
  v := pg_temp.paso('la oficina', j) || pg_temp.n('primero, el total', 900, pg_temp.total(p));
  j := pg_temp.corregir('CH', i, 'no_era_esta', NULL); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN v || pg_temp.paso('aceptar', k) || pg_temp.t('sigue entregada', 'entregado', pg_temp.estado(p)) || pg_temp.n('el total', 1000, pg_temp.total(p)) || pg_temp.n('el depósito', 0, pg_temp.stock() - s);
END $f$;
CREATE FUNCTION pg_temp.c7_42() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10, 'CH', 1); e jsonb := pg_temp.envio(p, '{}', 1); i bigint := pg_temp.hecha('CH', e || pg_temp.pago(pg_temp.ef(1000))); k jsonb; a timestamptz; v text;
BEGIN
  SELECT fecha_entrega INTO a FROM public.pedidos WHERE id = p;
  v := pg_temp.t('entregada ayer', (pg_temp.hoy() - 1)::text, (a AT TIME ZONE 'America/Argentina/Buenos_Aires')::date::text);
  UPDATE public.politicas_comerciales SET dias_atras_fecha_pedido = 0 WHERE sucursal_id = 1;
  k := pg_temp.corrige(i, 'mercaderia', e || pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(900)));
  RETURN v || pg_temp.paso('aceptar', k) || pg_temp.b('la misma hora', (SELECT fecha_entrega FROM public.pedidos WHERE id = p) = a) || pg_temp.n('la caja de ayer', 900, pg_temp.caja('CH', 1)) || pg_temp.n('la de hoy', 0, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c7_43() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10, 'CH', 1); e jsonb := pg_temp.envio(p, '{}', 1); i bigint := pg_temp.hecha('CH', e || pg_temp.pago(pg_temp.ef(1000))); o bigint := pg_temp.boleta(pg_temp.cliente(), 5); j jsonb;
BEGIN
  PERFORM pg_temp.cobrada('CH', 3, 0);
  DELETE FROM public.reparto_contactos WHERE chofer_id = pg_temp.u('CH') AND fecha = pg_temp.hoy();   -- hoy usa la app de antes
  j := pg_temp.corregir('CH', i, 'plata', e || pg_temp.pago(pg_temp.ef(900)));
  RETURN pg_temp.paso('pedir', j) || pg_temp.paso('la caja de hoy se cierra como siempre', pg_temp.cerrar('EN', 'CH')) || pg_temp.n('falta una', 1, pg_temp.sin_marcar('CH'));
END $f$;
CREATE FUNCTION pg_temp.c7_44() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p); i bigint := pg_temp.hecha('CH', e || pg_temp.pago(pg_temp.ef(1000))); j jsonb := pg_temp.corregir('CH', i, 'plata', e || pg_temp.pago(pg_temp.ef(200)));
BEGIN
  SET LOCAL session_replication_role = replica;
  UPDATE public.perfiles SET rol = 'admin' WHERE id = pg_temp.u('CH');
  SET LOCAL session_replication_role = origin;
  RETURN pg_temp.rechazo('aceptar la propia', pg_temp.aceptar('CH', (j->>'correccion_id')::bigint), 'otra persona') || pg_temp.n('la caja', 1000, pg_temp.caja('CH')) || pg_temp.paso('otro administrador sí', pg_temp.aceptar('AD', (j->>'correccion_id')::bigint));
END $f$;
CREATE FUNCTION pg_temp.c7_45() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p); no jsonb := pg_temp.un_rato_antes(e, '2 hours') || '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}';
        i bigint := pg_temp.hecha('CH', no); j jsonb := pg_temp.corregir('CH', i, 'si_se_entrego', e || pg_temp.pago(pg_temp.ef(1000))); k jsonb; v text;
BEGIN
  PERFORM pg_temp.de_nuevo(p);
  v := pg_temp.rechazo('aceptarla con el pedido en la calle', pg_temp.aceptar('AD', (j->>'correccion_id')::bigint), 'volvió a salir');
  k := pg_temp.manda(e || pg_temp.pago(pg_temp.ef(1000)));
  v := v || pg_temp.paso('la segunda vez', k) || pg_temp.n('ya no se lista', 0, jsonb_array_length(pg_temp.correcciones(i)));
  RETURN v || pg_temp.b('ni se puede aceptar', pg_temp.r('AD', format('SELECT public.resolver_correccion_parada(%s, true, NULL, ''x'')', j->>'correccion_id')) ? 'error') || pg_temp.n('la caja', 1000, pg_temp.caja('CH')) || pg_temp.n('cobros', 1, pg_temp.cobros(c));
END $f$;
CREATE FUNCTION pg_temp.c7_46() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); o bigint := pg_temp.vieja(c, 5); p bigint := pg_temp.boleta(c, 10); e jsonb; j jsonb; k jsonb;
BEGIN
  e := pg_temp.un_rato_antes(pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cerrado"}') || pg_temp.pago(pg_temp.ef(500), ARRAY[o]), '1 hour');
  PERFORM pg_temp.oficina('EN', o, pg_temp.ef(100), 'EN');
  j := pg_temp.manda(e);
  PERFORM pg_temp.de_nuevo(p);
  k := pg_temp.resolver('AD', (j->'cobro'->>'revisar_id')::bigint, 'aceptar');
  RETURN pg_temp.t('el cobro', 'para_revisar', j->'cobro'->>'estado') || pg_temp.t('en la calle', 'asignado', pg_temp.estado(p)) || pg_temp.paso('aceptar', k) || pg_temp.n('la vieja', 0, pg_temp.debe(o))
      || pg_temp.n('la que lleva debe todo', 1000, pg_temp.debe(p)) || pg_temp.n('lo de más, a favor', 100, pg_temp.a_favor(c)) || pg_temp.n('la caja', 500, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c7_47() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.sin_pago('en_hoja'))); j jsonb := pg_temp.oficina('EN', p, pg_temp.ef(1000), 'EN');
BEGIN
  RETURN pg_temp.paso('cargarlo', j) || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja del chofer', 0, pg_temp.caja('CH')) || pg_temp.b('sigue en la lista: esa plata la trae él', pg_temp.falta_cargar(i));
END $f$;
CREATE FUNCTION pg_temp.revierte(p bigint) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE j jsonb := pg_temp.rest('AD', format('UPDATE public.pedidos SET estado = ''asignado'' WHERE id = %s', p));
BEGIN
  IF COALESCE(j->>'filas', '0') <> '1' THEN RAISE EXCEPTION 'no se revirtió: %', j; END IF;
END $f$;
CREATE FUNCTION pg_temp.la_marca(p bigint) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE j jsonb := pg_temp.rest('AD', format('UPDATE public.pedidos SET estado = ''entregado'', fecha_entrega = now() WHERE id = %s', p));
BEGIN
  IF COALESCE(j->>'filas', '0') <> '1' THEN RAISE EXCEPTION 'no se marcó: %', j; END IF;
END $f$;
CREATE FUNCTION pg_temp.c7_48() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10, 'CH', 1); e jsonb := pg_temp.envio(p, '{}', 1); i bigint := pg_temp.hecha('CH', e || pg_temp.sin_pago('queda_debiendo'));
        j jsonb := pg_temp.corregir('CH', i, 'no_era_esta', NULL); k jsonb; l jsonb; v text;
BEGIN
  PERFORM pg_temp.revierte(p); PERFORM pg_temp.de_nuevo(p);
  l := pg_temp.manda(pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000))));
  v := pg_temp.paso('la de hoy', l) || pg_temp.t('entregada', 'aplicada', l->>'entrega') || pg_temp.n('la caja de hoy', 1000, pg_temp.caja('CH'));
  v := v || pg_temp.rechazo('aceptar que no era la de ayer', pg_temp.aceptar('AD', (j->>'correccion_id')::bigint), 'volvió a salir')
         || pg_temp.rechazo('pedir ahora otra de la de ayer', pg_temp.corregir('CH', i, 'mercaderia', e || pg_temp.menos(pg_temp.renglon(p), 2, 'rechazo') || pg_temp.sin_pago('queda_debiendo')), 'volvió a salir');
  RETURN v || pg_temp.t('sigue entregada', 'entregado', pg_temp.estado(p)) || pg_temp.n('y paga', 1000, pg_temp.pagado(p)) || pg_temp.n('la caja no se movió', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c7_49() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); i bigint := pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.sin_pago('queda_debiendo'))); j jsonb := pg_temp.corregir('CH', i, 'no_era_esta', NULL);
        q bigint := pg_temp.boleta(pg_temp.cliente(), 5, 'CH', 1); l jsonb; v text; e jsonb;
BEGIN
  PERFORM pg_temp.revierte(p); PERFORM pg_temp.la_marca(p);
  v := pg_temp.rechazo('el encargado acepta que no era ésta', pg_temp.aceptar('EN', (j->>'correccion_id')::bigint), 'volvió a salir') || pg_temp.t('sigue entregada', 'entregado', pg_temp.estado(p));
  -- La de ayer se revirtió y hoy la oficina la marcó antes de que llegara el teléfono: es la misma entrega, no la de otra hoja.
  PERFORM pg_temp.hecha('CH', pg_temp.envio(q, pg_temp.sin_pago('queda_debiendo'), 1));
  PERFORM pg_temp.revierte(q); PERFORM pg_temp.de_nuevo(q); e := pg_temp.envio(q, pg_temp.pago(pg_temp.ef(500))); PERFORM pg_temp.la_marca(q);
  l := pg_temp.manda(e);
  RETURN v || pg_temp.paso('la de hoy', l) || pg_temp.t('ya estaba marcada', 'ya_estaba', l->>'entrega') || pg_temp.t('y se cobra', 'cobrado', l->'cobro'->>'estado') || pg_temp.n('la caja', 500, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c7_50() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); o bigint := pg_temp.boleta(c, 5); e jsonb := pg_temp.envio(p) || pg_temp.pago(pg_temp.ef(1500), ARRAY[p, o]); i bigint := pg_temp.hecha('CH', e); k jsonb; v text;
BEGIN
  PERFORM pg_temp.hecha('CH', pg_temp.envio(o, pg_temp.menos(pg_temp.renglon(o), 5, 'rechazo') || pg_temp.sin_pago('nada')));
  v := pg_temp.n('le devolvió la otra', 1000, pg_temp.caja('CH')) || pg_temp.n('nada a favor', 0, pg_temp.a_favor(c));
  k := pg_temp.corrige(i, 'mercaderia', e || pg_temp.menos(pg_temp.renglon(p), 2, 'rechazo'));
  RETURN v || pg_temp.rechazo('aceptarla', k, 'corregilo desde la boleta') || pg_temp.n('la caja', 1000, pg_temp.caja('CH')) || pg_temp.n('a favor', 0, pg_temp.a_favor(c)) || pg_temp.n('la boleta sigue paga', 0, pg_temp.debe(p));
END $f$;
CREATE FUNCTION pg_temp.c7_51() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); c2 bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); o bigint := pg_temp.boleta(c, 5); e jsonb := pg_temp.envio(p) || pg_temp.pago(pg_temp.ef(1500), ARRAY[p, o]); i bigint := pg_temp.hecha('CH', e);
        j jsonb; k jsonb; q bigint; v text;
BEGIN
  j := pg_temp.r('AD', format('SELECT public.cambiar_cliente_pedido(%s, %s, %L::uuid, %L::jsonb, 500, NULL, 0, ''prueba: error de carga'', ''pedido_nuevo'')', o, c2, pg_temp.u('AD'),
         (SELECT jsonb_agg(jsonb_build_object('producto_id', x.producto_id, 'cantidad', x.cantidad, 'precio_unitario', x.precio_unitario)) FROM public.pedido_items x WHERE x.pedido_id = o)));
  SELECT id INTO q FROM public.pedidos WHERE cliente_id = c2;
  v := pg_temp.paso('cambiar el cliente', j) || pg_temp.n('la del otro, paga', 0, pg_temp.debe(q)) || pg_temp.n('con sus 500', 500, pg_temp.pagado(q));
  k := pg_temp.corrige(i, 'mercaderia', e || pg_temp.menos(pg_temp.renglon(p), 2, 'rechazo'));
  RETURN v || pg_temp.rechazo('aceptarla', k, 'corregilo desde la boleta') || pg_temp.n('la del otro sigue paga', 0, pg_temp.debe(q)) || pg_temp.n('la caja', 1500, pg_temp.caja('CH')) || pg_temp.n('nada a favor', 0, pg_temp.a_favor(c));
END $f$;
CREATE FUNCTION pg_temp.c7_52() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb; x bigint := pg_temp.arma_revisar(p, 300, pg_temp.ef(700)); i bigint; k jsonb; v text;
BEGIN
  SELECT parada_id INTO i FROM public.cobros_para_revisar WHERE id = x;
  SELECT pg_temp.envio(p) || jsonb_build_object('visto', q.visto) INTO e FROM public.paradas_terminadas q WHERE q.id = i;
  k := pg_temp.resolver('AD', x, 'aceptar'); v := pg_temp.paso('aceptarlo', k) || pg_temp.n('la caja', 1000, pg_temp.caja('CH'));
  k := pg_temp.anular('AD', pg_temp.cobro_de(p)); v := v || pg_temp.paso('anularlo', k) || pg_temp.n('la caja', 300, pg_temp.caja('CH'));
  v := v || pg_temp.paso('quedó debiendo', pg_temp.corrige(i, 'plata', e || pg_temp.sin_pago('queda_debiendo'))) || pg_temp.n('la caja', 300, pg_temp.caja('CH'));
  v := v || pg_temp.paso('no: pagó', pg_temp.corrige(i, 'plata', e || pg_temp.pago(pg_temp.ef(700)))) || pg_temp.n('debe', 0, pg_temp.debe(p));
  v := v || pg_temp.n('la caja', 1000, pg_temp.caja('CH')) || pg_temp.t('el teléfono lo ve', 'cobrado', public._parada_cobro_estado(i)->>'estado');
  k := pg_temp.corrige(i, 'plata', e || pg_temp.pago(pg_temp.ef(600))); v := v || pg_temp.paso('eran 600', k);
  v := v || pg_temp.n('la caja', 900, pg_temp.caja('CH'));
  k := pg_temp.corrige(i, 'no_era_esta', NULL); v := v || pg_temp.paso('no era ésta', k);
  RETURN v || pg_temp.n('y su plata no queda', 300, pg_temp.caja('CH')) || pg_temp.n('debe', 700, pg_temp.debe(p)) || pg_temp.n('nada a favor', 0, pg_temp.a_favor(c));
END $f$;
CREATE FUNCTION pg_temp.c7_53() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p, pg_temp.menos(pg_temp.renglon(p), 2, 'rechazo') || pg_temp.sin_pago('queda_debiendo')); i bigint; j jsonb; k jsonb; v text;
BEGIN
  -- La oficina le editó el pedido mientras iba: lo que rechazó no se puede descontar solo, y la oficina saca la entrega de la lista.
  k := pg_temp.r('AD', format('SELECT public.actualizar_pedido_items(%s, %L::jsonb, %L::uuid)', p,
         jsonb_build_array(jsonb_build_object('producto_id', pg_temp.x('fardo'), 'cantidad', 8, 'precio_unitario', 100)), pg_temp.u('AD')));
  v := pg_temp.paso('editar', k); i := pg_temp.hecha('CH', e); v := v || pg_temp.n('la oficina la ve', 1, pg_temp.sin_aplicar(p)) || pg_temp.n('no se le pide al chofer', 0, pg_temp.sin_marcar('CH'));
  v := v || pg_temp.paso('sacarla', pg_temp.aplicar('EN', i, false, 'prueba: que la marque de nuevo')) || pg_temp.n('ya no la ve', 0, pg_temp.sin_aplicar(p));
  v := v || pg_temp.n('sigue en la calle: falta marcarla', 1, pg_temp.sin_marcar('CH')) || pg_temp.t('y su reparto la muestra', NULL, pg_temp.su_parada(p)->>'parada_id') || pg_temp.rechazo('la caja lo pregunta', pg_temp.cerrar('EN', 'CH'));
  j := pg_temp.manda(pg_temp.envio(p, pg_temp.pago(pg_temp.ef(800))));
  RETURN v || pg_temp.paso('de nuevo', j) || pg_temp.t('la boleta', 'entregado', pg_temp.estado(p)) || pg_temp.n('debe', 0, pg_temp.debe(p)) || pg_temp.n('la caja', 800, pg_temp.caja('CH')) || pg_temp.n('nada sin marcar', 0, pg_temp.sin_marcar('CH'));
END $f$;
CREATE FUNCTION pg_temp.c7_54() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); o bigint; g bigint; e jsonb; i bigint; k jsonb; v text;
BEGIN
  INSERT INTO public.pagos (cliente_id, monto, forma_pago, fecha, usuario_id, cobrado_por, sucursal_id) VALUES (c, 1000, 'efectivo', pg_temp.hoy() - 5, pg_temp.u('AD'), pg_temp.u('AD'), 1) RETURNING id INTO g;
  k := pg_temp.r('AD', format('SELECT to_jsonb(public.imputar_credito_a_pedido(%s, %s, NULL, gen_random_uuid()))', g, p)); v := pg_temp.paso('imputar', k);
  e := pg_temp.envio(p); i := pg_temp.hecha('CH', e || pg_temp.sin_pago('nada')); SELECT max(id) INTO g FROM public.pagos WHERE pedido_id = p;
  v := v || pg_temp.paso('desimputar', pg_temp.r('AD', format('SELECT to_jsonb(public.desimputar_pago(%s, %s))', g, p))) || pg_temp.n('a favor', 1000, pg_temp.a_favor(c)) || pg_temp.n('debe', 1000, pg_temp.debe(p));
  k := pg_temp.corrige(i, 'mercaderia', e || pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.sin_pago('nada'));
  RETURN v || pg_temp.paso('aceptar', k) || pg_temp.n('debe lo que quedó', 900, pg_temp.debe(p)) || pg_temp.n('lo que soltó el administrador sigue suelto', 1000, pg_temp.a_favor(c));
END $f$;
CREATE FUNCTION pg_temp.c7_55() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p); i bigint; j jsonb; k jsonb; v text;
BEGIN
  PERFORM pg_temp.la_marca(p); i := pg_temp.hecha('CH', e || pg_temp.sin_pago('queda_debiendo'));
  j := pg_temp.corregir('CH', i, 'no_se_entrego', e || '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}');
  k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  v := pg_temp.paso('pedir', j) || pg_temp.rechazo('aceptarla', k, 'que el chofer la termine de nuevo') || pg_temp.t('sigue entregada', 'entregado', pg_temp.estado(p));
  -- Lo que dice el rechazo, hecho: revertir y terminarla de nuevo.
  PERFORM pg_temp.revierte(p); k := pg_temp.manda(pg_temp.envio(p, '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}'));
  RETURN v || pg_temp.paso('de nuevo', k) || pg_temp.t('vuelve al depósito', 'pendiente', pg_temp.estado(p)) || pg_temp.t('la parada', 'no_entregado', pg_temp.parada_ruta(p)) || pg_temp.n('y la corrección ya no espera', 0, jsonb_array_length(pg_temp.correcciones(i)));
END $f$;
CREATE FUNCTION pg_temp.c7_56() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint; e jsonb; j jsonb; k jsonb; i bigint; v text;
BEGIN
  PERFORM pg_temp.cobrada('CH', 3, 1);
  p := pg_temp.boleta(c, 10, 'CH', 1); e := pg_temp.envio(p, '{}', 1);
  v := pg_temp.paso('cerrar ayer', pg_temp.cerrar_igual('AD', 'CH', 1));
  j := pg_temp.manda(e || pg_temp.pago(pg_temp.ef(1000))); i := (j->>'parada_id')::bigint;
  k := pg_temp.resolver('AD', (j->'cobro'->>'revisar_id')::bigint, 'aceptar'); v := v || pg_temp.paso('aceptar', k) || pg_temp.n('la caja de hoy', 1000, pg_temp.caja('CH'));
  k := pg_temp.anular('AD', pg_temp.cobro_de(p)); v := v || pg_temp.paso('anular', k) || pg_temp.paso('quedó debiendo', pg_temp.corrige(i, 'plata', e || pg_temp.sin_pago('queda_debiendo')));
  k := pg_temp.corrige(i, 'plata', e || pg_temp.pago(pg_temp.ef(1000)));
  RETURN v || pg_temp.paso('sí había pagado', k) || pg_temp.n('en la de hoy, donde entró', 1000, pg_temp.caja('CH')) || pg_temp.n('debe', 0, pg_temp.debe(p));
END $f$;
CREATE FUNCTION pg_temp.c7_57() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p) || pg_temp.pago(pg_temp.ef(1000)); i bigint := pg_temp.hecha('CH', e); k jsonb; l jsonb; v text;
BEGIN
  k := pg_temp.r('EN', format('SELECT public.registrar_salvedad(%s, %s, 2, ''cliente_rechaza'', ''lo devolvió después'', NULL, true, gen_random_uuid())', p, pg_temp.renglon(p)));
  v := pg_temp.paso('el rechazo de la oficina', k) || pg_temp.n('el total', 800, pg_temp.total(p)) || pg_temp.n('le devolvió 200', 800, pg_temp.caja('CH'));
  k := pg_temp.corrige(i, 'plata', e || pg_temp.pago(pg_temp.ef(900)));
  v := v || pg_temp.rechazo('cobró 900', k, 'corregilo desde la boleta') || pg_temp.n('la caja', 800, pg_temp.caja('CH')) || pg_temp.n('a favor', 0, pg_temp.a_favor(c)) || pg_temp.n('debe', 0, pg_temp.debe(p));
  l := pg_temp.corrige(i, 'mercaderia', e || pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo'));
  RETURN v || pg_temp.rechazo('rechazó 1', l, 'corregilo desde la boleta') || pg_temp.n('la caja sigue', 800, pg_temp.caja('CH')) || pg_temp.n('el total sigue', 800, pg_temp.total(p));
END $f$;
CREATE FUNCTION pg_temp.c7_58() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p); j jsonb; k jsonb; i bigint; h text := pg_temp.integridad(); v text;
BEGIN
  -- Pasó a otro chofer con el pedido ya en la puerta: la entrega y el cobro esperan a la oficina, que quiere empezar por el cobro.
  PERFORM pg_temp.de_nuevo(p, 'C2');
  j := pg_temp.manda(e || pg_temp.menos(pg_temp.renglon(p), 2, 'rechazo') || pg_temp.pago(pg_temp.ef(1000))); i := (j->>'parada_id')::bigint;
  v := pg_temp.paso('terminar', j) || pg_temp.t('la entrega espera', 'sin_aplicar', j->>'entrega');
  -- Con el cobro adentro, el rechazo le sacaría 200 a la caja, y los tiene en la mano. Descontado antes, quedan a favor.
  k := pg_temp.resolver('AD', (j->'cobro'->>'revisar_id')::bigint, 'aceptar'); v := v || pg_temp.rechazo('primero el cobro', k, 'entrega') || pg_temp.n('no entró nada', 0, pg_temp.caja('CH'));
  k := pg_temp.aplicar('AD', i, true); v := v || pg_temp.paso('aplicar la entrega', k) || pg_temp.n('el total', 800, pg_temp.total(p));
  k := pg_temp.resolver('AD', (j->'cobro'->>'revisar_id')::bigint, 'aceptar'); v := v || pg_temp.paso('y el cobro', k) || pg_temp.n('lo que tiene en la mano', 1000, pg_temp.caja('CH')) || pg_temp.n('lo de más, a favor', 200, pg_temp.a_favor(c));
  k := pg_temp.corrige(i, 'plata', e || pg_temp.menos(pg_temp.renglon(p), 2, 'rechazo') || pg_temp.pago(pg_temp.ef(900)));
  v := v || pg_temp.paso('cobró 900', k) || pg_temp.n('la caja', 900, pg_temp.caja('CH')) || pg_temp.n('a favor', 100, pg_temp.a_favor(c)) || pg_temp.n('debe', 0, pg_temp.debe(p));
  -- Y otra vez, ahora la mercadería: el rechazo es de ella y no traba.
  k := pg_temp.corrige(i, 'mercaderia', e || pg_temp.menos(pg_temp.renglon(p), 3, 'rechazo') || pg_temp.pago(pg_temp.ef(900)));
  v := v || pg_temp.paso('rechazó 3', k) || pg_temp.n('el total nuevo', 700, pg_temp.total(p)) || pg_temp.n('la caja no cambia', 900, pg_temp.caja('CH')) || pg_temp.n('a favor después', 200, pg_temp.a_favor(c));
  k := pg_temp.corrige(i, 'plata', e || pg_temp.menos(pg_temp.renglon(p), 3, 'rechazo') || pg_temp.pago(pg_temp.ef(700)));
  RETURN v || pg_temp.paso('cobró 700', k) || pg_temp.n('la caja al final', 700, pg_temp.caja('CH')) || pg_temp.n('nada a favor', 0, pg_temp.a_favor(c)) || pg_temp.n('nada debe', 0, pg_temp.debe(p)) || pg_temp.t('los controles de la base', h, pg_temp.integridad());
END $f$;
CREATE FUNCTION pg_temp.c7_59() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint; e jsonb; i bigint; g bigint; k jsonb; h text := pg_temp.integridad(); v text;
BEGIN
  INSERT INTO public.pagos (cliente_id, monto, forma_pago, fecha, usuario_id, cobrado_por, sucursal_id) VALUES (c, 1100, 'efectivo', pg_temp.hoy() - 5, pg_temp.u('AD'), pg_temp.u('AD'), 1);
  p := pg_temp.boleta(c, 11);
  -- Antes de que llegue, la oficina ya le había sacado un fardo: esos 100 no los soltó la parada.
  k := pg_temp.r('AD', format('SELECT public.actualizar_pedido_items(%s, %L::jsonb, %L::uuid)', p,
         jsonb_build_array(jsonb_build_object('producto_id', pg_temp.x('fardo'), 'cantidad', 10, 'precio_unitario', 100)), pg_temp.u('AD')));
  v := pg_temp.paso('editar', k) || pg_temp.n('suelto de antes', 100, pg_temp.a_favor(c)) || pg_temp.n('sigue paga', 0, pg_temp.debe(p));
  e := pg_temp.envio(p, pg_temp.sin_pago('nada'));
  i := pg_temp.hecha('CH', e || pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo')); v := v || pg_temp.n('soltó otros 100', 200, pg_temp.a_favor(c));
  SELECT max(id) INTO g FROM public.pagos WHERE pedido_id = p;
  v := v || pg_temp.paso('desimputar', pg_temp.r('AD', format('SELECT to_jsonb(public.desimputar_pago(%s, %s))', g, p))) || pg_temp.n('todo suelto', 1100, pg_temp.a_favor(c)) || pg_temp.n('debe todo', 900, pg_temp.debe(p));
  k := pg_temp.corrige(i, 'mercaderia', e);
  RETURN v || pg_temp.paso('no rechazó nada', k) || pg_temp.n('el total', 1000, pg_temp.total(p)) || pg_temp.n('vuelve lo que soltó la parada', 900, pg_temp.debe(p)) || pg_temp.n('lo demás sigue suelto', 1000, pg_temp.a_favor(c))
      || pg_temp.n('la caja', 0, pg_temp.caja('CH')) || pg_temp.t('los controles de la base', h, pg_temp.integridad());
END $f$;
CREATE FUNCTION pg_temp.c7_60() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p); no jsonb := '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}'; i bigint; j jsonb; k jsonb; v text;
        c2 bigint := pg_temp.cliente(); q bigint := pg_temp.boleta(c2, 10); f jsonb := pg_temp.envio(q); k2 jsonb; c3 bigint := pg_temp.cliente(); o bigint := pg_temp.boleta(c3, 10); w jsonb := pg_temp.envio(o); k3 jsonb;
BEGIN
  PERFORM pg_temp.la_marca(p); i := pg_temp.hecha('CH', e || pg_temp.pago(pg_temp.ef(1000)));
  j := pg_temp.corregir('CH', i, 'no_se_entrego', e || no); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  v := pg_temp.paso('pedir', j) || pg_temp.rechazo('con un cobro', k, 'anul. el cobro .*que el chofer la termine de nuevo') || pg_temp.n('nada cambió', 1000, pg_temp.caja('CH'));
  -- Lo que dice, hecho: no queda plata de un cobro que no existió.
  v := v || pg_temp.paso('rechazarla', pg_temp.aceptar('AD', (j->>'correccion_id')::bigint, false, 'prueba: que la termine de nuevo')) || pg_temp.paso('anular el cobro', pg_temp.anular('AD', pg_temp.cobro_de(p)));
  PERFORM pg_temp.revierte(p); k := pg_temp.manda(pg_temp.envio(p, no));
  v := v || pg_temp.paso('de nuevo', k) || pg_temp.n('la caja', 0, pg_temp.caja('CH')) || pg_temp.n('a favor', 0, pg_temp.a_favor(c)) || pg_temp.n('debe', 1000, pg_temp.debe(p)) || pg_temp.t('vuelve al depósito', 'pendiente', pg_temp.estado(p));
  -- Sin cobro no lo nombra, y uno que quedó para revisar se descarta.
  PERFORM pg_temp.la_marca(q); k2 := pg_temp.corrige(pg_temp.hecha('CH', f || pg_temp.sin_pago('queda_debiendo')), 'no_se_entrego', f || no);
  v := v || pg_temp.rechazo('sin cobro', k2, 'que el chofer la termine de nuevo') || pg_temp.b('sin cobro no lo nombra', k2->>'error' !~* 'cobro');
  PERFORM pg_temp.la_marca(o); PERFORM pg_temp.oficina('AD', o, pg_temp.ef(1000)); k3 := pg_temp.corrige(pg_temp.hecha('CH', w || pg_temp.pago(pg_temp.ef(1000))), 'no_se_entrego', w || no);
  RETURN v || pg_temp.rechazo('con uno para revisar', k3, 'descart. el cobro .*que el chofer la termine de nuevo');
END $f$;
CREATE FUNCTION pg_temp.despues_rechazo(p bigint) RETURNS text LANGUAGE sql AS $f$
  SELECT pg_temp.paso('el rechazo de la oficina', pg_temp.r('EN', format('SELECT public.registrar_salvedad(%s, %s, 2, ''cliente_rechaza'', ''lo devolvió después'', NULL, true, gen_random_uuid())', p, pg_temp.renglon(p)))) $f$;
CREATE FUNCTION pg_temp.c7_61() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p); i bigint := pg_temp.hecha('CH', e || pg_temp.pago(pg_temp.ef(1000))); j jsonb; k jsonb; v text;
BEGIN
  v := pg_temp.despues_rechazo(p); v := v || pg_temp.n('le devolvió 200', 800, pg_temp.caja('CH'));
  j := pg_temp.corregir('CH', i, 'plata', e || pg_temp.sin_pago('queda_debiendo')); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  v := v || pg_temp.paso('pedir', j) || pg_temp.rechazo('quedó debiendo', k, 'anul. el cobro de esta parada y volv. a aceptar') || pg_temp.n('nada cambió', 800, pg_temp.caja('CH'));
  k := pg_temp.anular('AD', pg_temp.cobro_de(p)); v := v || pg_temp.paso('anular el cobro', k);
  k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN v || pg_temp.paso('aceptarla', k) || pg_temp.n('la caja', 0, pg_temp.caja('CH')) || pg_temp.n('el total', 800, pg_temp.total(p)) || pg_temp.n('debe', 800, pg_temp.debe(p)) || pg_temp.n('a favor', 0, pg_temp.a_favor(c));
END $f$;
CREATE FUNCTION pg_temp.c7_62() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint; p bigint; e jsonb; i bigint; j jsonb; k jsonb; v text := ''; no boolean; h text := pg_temp.integridad();
BEGIN
  -- Las dos le sacan la entrega, y un pedido con una salvedad viva no vuelve a la calle: hay que anular también ésa.
  FOREACH no IN ARRAY ARRAY[true, false] LOOP
    c := pg_temp.cliente(); p := pg_temp.boleta(c, 10); e := pg_temp.envio(p); i := pg_temp.hecha('CH', e || pg_temp.pago(pg_temp.ef(1000))); v := v || pg_temp.despues_rechazo(p);
    j := pg_temp.corregir('CH', i, CASE WHEN no THEN 'no_se_entrego' ELSE 'no_era_esta' END, CASE WHEN no THEN e || '{"resultado": "no_entregado", "motivo": "cerrado", "cobro": {"tipo": "nada"}}' END);
    k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
    v := v || pg_temp.paso('pedir', j) || pg_temp.rechazo('sacarle la entrega', k, 'anul. el cobro de esta parada y la salvedad .*volv. a aceptar') || pg_temp.n('nada cambió', 800, pg_temp.caja('CH'));
    k := pg_temp.anular('AD', pg_temp.cobro_de(p)); v := v || pg_temp.paso('anular el cobro', k);
    k := pg_temp.r('AD', format('SELECT to_jsonb(public.anular_salvedad(%s, ''prueba: se carga de nuevo''))', (SELECT max(s.id) FROM public.salvedades_items s WHERE s.pedido_id = p))); v := v || pg_temp.paso('anular la salvedad', k);
    k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
    v := v || pg_temp.paso('aceptarla', k) || pg_temp.n('la caja', 0, pg_temp.caja('CH')) || pg_temp.n('el total', 1000, pg_temp.total(p)) || pg_temp.n('debe', 1000, pg_temp.debe(p)) || pg_temp.n('a favor', 0, pg_temp.a_favor(c))
           || pg_temp.t('el pedido', CASE WHEN no THEN 'pendiente' ELSE 'asignado' END, pg_temp.estado(p));
  END LOOP;
  -- Si la entrega la había marcado la oficina, sigue entregado: esa salvedad no estorba y se queda.
  c := pg_temp.cliente(); p := pg_temp.boleta(c, 10); e := pg_temp.envio(p); PERFORM pg_temp.la_marca(p);
  i := pg_temp.hecha('CH', e || pg_temp.menos(pg_temp.renglon(p), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(900))); v := v || pg_temp.despues_rechazo(p); v := v || pg_temp.n('le devolvió 200', 700, pg_temp.caja('CH'));
  j := pg_temp.corregir('CH', i, 'no_era_esta', NULL); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  v := v || pg_temp.rechazo('la marcó la oficina', k, 'anul. el cobro de esta parada y volv. a aceptar');
  k := pg_temp.anular('AD', pg_temp.cobro_de(p)); v := v || pg_temp.paso('anular ese cobro', k); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  v := v || pg_temp.paso('aceptar la tercera', k) || pg_temp.n('la caja al final', 0, pg_temp.caja('CH')) || pg_temp.n('queda el rechazo de la oficina', 800, pg_temp.total(p)) || pg_temp.t('sigue', 'entregado', pg_temp.estado(p));
  RETURN v || pg_temp.t('los controles de la base', h, pg_temp.integridad());
END $f$;
CREATE FUNCTION pg_temp.c7_63() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); e jsonb := pg_temp.envio(p); m jsonb := pg_temp.menos(pg_temp.renglon(p), 2, 'rechazo'); j jsonb; k jsonb; i bigint; v text;
        c2 bigint := pg_temp.cliente(); q bigint := pg_temp.boleta(c2, 10); f jsonb := pg_temp.envio(q) || pg_temp.menos(pg_temp.renglon(q), 2, 'rechazo');
BEGIN
  -- El cobro ya aceptado (no había rechazos) se volvería a cargar entero, y el rechazo se lo sacaría después.
  PERFORM pg_temp.de_nuevo(p, 'C2'); j := pg_temp.manda(e || pg_temp.pago(pg_temp.ef(1000))); i := (j->>'parada_id')::bigint;
  k := pg_temp.resolver('AD', (j->'cobro'->>'revisar_id')::bigint, 'aceptar'); v := pg_temp.paso('sin rechazos, el cobro puede ir primero', k);
  j := pg_temp.corregir('CH', i, 'mercaderia', e || m || pg_temp.pago(pg_temp.ef(1000))); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  v := v || pg_temp.paso('pedir', j) || pg_temp.rechazo('sumarle un rechazo', k, 'entrega') || pg_temp.n('nada cambió', 1000, pg_temp.caja('CH'));
  k := pg_temp.aplicar('AD', i, true); v := v || pg_temp.paso('aplicar la entrega', k); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  v := v || pg_temp.paso('y ahora sí', k) || pg_temp.n('el total', 800, pg_temp.total(p)) || pg_temp.n('la caja', 1000, pg_temp.caja('CH')) || pg_temp.n('a favor', 200, pg_temp.a_favor(c));
  -- Rechazó, dijo que quedó debiendo, y en realidad pagó.
  PERFORM pg_temp.de_nuevo(q, 'C2'); j := pg_temp.manda(f || pg_temp.sin_pago('queda_debiendo')); i := (j->>'parada_id')::bigint;
  j := pg_temp.corregir('CH', i, 'plata', f || pg_temp.pago(pg_temp.ef(1000))); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  v := v || pg_temp.paso('pedir el otro', j) || pg_temp.rechazo('sumarle el cobro', k, 'entrega') || pg_temp.n('nada entró', 1000, pg_temp.caja('CH'));
  k := pg_temp.aplicar('AD', i, true); v := v || pg_temp.paso('aplicar la otra', k); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN v || pg_temp.paso('y ahora también', k) || pg_temp.n('el otro total', 800, pg_temp.total(q)) || pg_temp.n('la caja con los dos', 2000, pg_temp.caja('CH')) || pg_temp.n('a favor del otro', 200, pg_temp.a_favor(c2));
END $f$;
CREATE FUNCTION pg_temp.c7_64() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); o bigint := pg_temp.vieja(c, 5); e jsonb := pg_temp.envio(p); j jsonb; k jsonb; i bigint; v text;
        c2 bigint := pg_temp.cliente(); q bigint := pg_temp.boleta(c2, 10); w bigint := pg_temp.boleta(c2, 5); f jsonb := pg_temp.envio(q) || pg_temp.menos(pg_temp.renglon(q), 1, 'rechazo') || pg_temp.pago(pg_temp.ef(1400), ARRAY[q, w]);
BEGIN
  -- Lo que rechazó de ésta no le saca nada a la vieja: ese cobro no espera a la entrega.
  PERFORM pg_temp.de_nuevo(p, 'C2'); j := pg_temp.manda(e || pg_temp.menos(pg_temp.renglon(p), 2, 'rechazo') || pg_temp.pago(pg_temp.ef(500), ARRAY[o])); i := (j->>'parada_id')::bigint;
  k := pg_temp.resolver('AD', (j->'cobro'->>'revisar_id')::bigint, 'aceptar');
  v := pg_temp.t('la entrega espera', 'sin_aplicar', j->>'entrega') || pg_temp.paso('aceptar el de la vieja', k) || pg_temp.n('la vieja', 0, pg_temp.debe(o)) || pg_temp.n('la caja', 500, pg_temp.caja('CH'));
  k := pg_temp.aplicar('AD', i, true); v := v || pg_temp.paso('aplicar la entrega', k) || pg_temp.n('debe la de hoy', 800, pg_temp.debe(p)) || pg_temp.n('la misma caja', 500, pg_temp.caja('CH'));
  -- El rechazo de esta parada es de ella: no hay ninguna salvedad de la oficina que anular.
  i := pg_temp.hecha('CH', f); PERFORM pg_temp.hecha('CH', pg_temp.envio(w, pg_temp.menos(pg_temp.renglon(w), 5, 'rechazo') || pg_temp.sin_pago('nada'))); v := v || pg_temp.n('le devolvió la otra', 1400, pg_temp.caja('CH'));
  j := pg_temp.corregir('CH', i, 'no_era_esta', NULL); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  v := v || pg_temp.paso('pedir', j) || pg_temp.rechazo('no era ésta', k, 'anul. el cobro de esta parada y volv. a aceptar');
  k := pg_temp.anular('AD', pg_temp.cobro_de(q)); v := v || pg_temp.paso('anular el cobro', k); k := pg_temp.aceptar('AD', (j->>'correccion_id')::bigint);
  RETURN v || pg_temp.paso('aceptarla', k) || pg_temp.n('la caja al final', 500, pg_temp.caja('CH')) || pg_temp.n('el total', 1000, pg_temp.total(q)) || pg_temp.n('debe', 1000, pg_temp.debe(q)) || pg_temp.n('a favor', 0, pg_temp.a_favor(c2));
END $f$;

-- ================================================================== 8 · el cierre, lo que no estaba en la lista aprobada =
INSERT INTO casos VALUES
 ('8.01','Un motivo cuando no falta nada'), ('8.02','Con diferencia, y después se corrige lo contado'), ('8.03','Se reabre y se vuelve a cerrar'),
 ('8.04','El mismo cierre dos veces'), ('8.05','Con «contar antes de ver»: pregunta, y no dice cuánta plata'), ('8.06','Lo de otro chofer y lo de otro día no cuentan'),
 ('8.07','Un motivo larguísimo o que no es un texto'), ('8.08','Qué dice cuando falta de todo'), ('8.09','Un pedido cancelado o ya entregado no está sin marcar'),
 ('8.10','La caja del lunes, cuando el teléfono mandó todo el martes');
CREATE FUNCTION pg_temp.fila(p_k text, p_dias int DEFAULT 0) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT to_jsonb(r) FROM public.rendiciones_control r WHERE transportista_id = pg_temp.u(p_k) AND fecha = pg_temp.hoy() - p_dias AND sucursal_id = 1 $f$;
CREATE FUNCTION pg_temp.c8_01() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); j jsonb;
BEGIN
  PERFORM pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); PERFORM pg_temp.contacto('CH', 0);
  j := pg_temp.cerrar_igual('EN', 'CH');
  RETURN pg_temp.paso('cerrar', j) || pg_temp.b('no queda como incompleta', pg_temp.fila('CH')->>'motivo_incompleta' IS NULL AND pg_temp.fila('CH')->>'faltaba' IS NULL);
END $f$;
CREATE FUNCTION pg_temp.c8_02() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); j jsonb; k jsonb;
BEGIN
  j := pg_temp.r('AD', format('SELECT public.confirmar_rendicion(%L::date, %L::uuid, ''disconformidad'', ''{"efectivo_contado": 900, "motivo_incompleta": "se quedó sin batería"}'', ''prueba'')', pg_temp.hoy(), pg_temp.u('CH')));
  k := pg_temp.r('AD', format('SELECT public.confirmar_rendicion(%L::date, %L::uuid, ''disconformidad'', ''{"efectivo_contado": 950, "motivo_contado": "conté mal"}'', ''prueba'')', pg_temp.hoy(), pg_temp.u('CH')));
  RETURN pg_temp.paso('cerrar con diferencia', j) || pg_temp.paso('corregir lo contado sin volver a preguntar', k) || pg_temp.t('sigue el motivo', 'se quedó sin batería', pg_temp.fila('CH')->>'motivo_incompleta')
      || pg_temp.n('y qué faltaba', 1, (pg_temp.fila('CH')->'faltaba'->>'sin_marcar')::numeric) || pg_temp.n('lo contado', 950, (pg_temp.fila('CH')->>'efectivo_contado')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c8_03() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); a bigint; j jsonb; k jsonb; l jsonb;
BEGIN
  j := pg_temp.cerrar_igual('AD', 'CH'); a := (pg_temp.fila('CH')->>'id')::bigint;
  PERFORM pg_temp.reabrir('AD', 'CH'); k := pg_temp.cerrar('AD', 'CH');
  PERFORM pg_temp.hecha('CH', pg_temp.envio(b[2])); PERFORM pg_temp.contacto('CH', 0); l := pg_temp.cerrar('AD', 'CH');
  RETURN pg_temp.paso('cerrar', j) || pg_temp.rechazo('de nuevo sin motivo', k, 'sin marcar') || pg_temp.paso('cuando llegó todo', l) || pg_temp.b('ya no está incompleta', pg_temp.fila('CH')->>'motivo_incompleta' IS NULL)
      || pg_temp.b('el motivo de antes queda en la auditoría', EXISTS (SELECT 1 FROM public.audit_logs WHERE tabla = 'rendiciones_control' AND old_data->>'id' = a::text AND old_data->>'motivo_incompleta' = 'prueba: se rompió el teléfono'));
END $f$;
CREATE FUNCTION pg_temp.c8_04() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); c text := gen_random_uuid()::text; j jsonb; k jsonb;
BEGIN
  j := pg_temp.cerrar('EN', 'CH', 0, jsonb_build_object('clave', c)); IF NOT j ? 'error' THEN RETURN ' · tenía que preguntar'; END IF;
  j := pg_temp.cerrar('EN', 'CH', 0, jsonb_build_object('clave', c, 'motivo_incompleta', 'se rompió')); k := pg_temp.cerrar('EN', 'CH', 0, jsonb_build_object('clave', c, 'motivo_incompleta', 'se rompió'));
  RETURN pg_temp.paso('con la misma clave que el rechazado', j) || pg_temp.paso('repetido', k) || pg_temp.t('contesta lo mismo', j::text, k::text);
END $f$;
CREATE FUNCTION pg_temp.c8_05() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); i bigint := pg_temp.arma_revisar(pg_temp.boleta(pg_temp.cliente(), 10)); j jsonb; k jsonb;
BEGIN
  UPDATE public.politicas_comerciales SET contar_antes_de_ver = true WHERE sucursal_id = 1;
  j := pg_temp.r('EN', format('SELECT public.confirmar_rendicion(%L::date, %L::uuid, ''confirmada'', ''{"efectivo_contado": 1}'', NULL)', pg_temp.hoy(), pg_temp.u('CH')));
  k := pg_temp.r('EN', format('SELECT public.confirmar_rendicion(%L::date, %L::uuid, ''confirmada'', ''{"efectivo_contado": 1, "motivo_incompleta": "se rompió"}'', NULL)', pg_temp.hoy(), pg_temp.u('CH')));
  RETURN pg_temp.rechazo('primero lo que falta', j, 'sin marcar') || pg_temp.b('sin decir plata', j->>'error' !~ '\$|700|1\.?[0-9]00') || pg_temp.rechazo('y con el motivo, que cuente', k, 'contá la caja');
END $f$;
CREATE FUNCTION pg_temp.c8_06() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); q bigint := pg_temp.boleta(pg_temp.cliente(), 10, 'C2'); o bigint := pg_temp.boleta(pg_temp.cliente(), 10, 'CH', 1); j jsonb;
BEGIN
  PERFORM pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)))); PERFORM pg_temp.contacto('CH', 0); PERFORM pg_temp.contacto('C2', 3);
  j := pg_temp.cerrar('EN', 'CH');
  RETURN pg_temp.paso('cerrar: lo pendiente es de C2 y de ayer', j);
END $f$;
CREATE FUNCTION pg_temp.c8_07() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas();
BEGIN
  RETURN pg_temp.rechazo('501 letras', pg_temp.cerrar('EN', 'CH', 0, jsonb_build_object('motivo_incompleta', repeat('a', 501))), '^22023') || pg_temp.rechazo('un número', pg_temp.cerrar('EN', 'CH', 0, '{"motivo_incompleta": 12345}'), '^22023')
      || pg_temp.rechazo('un renglón vacío', pg_temp.cerrar('EN', 'CH', 0, jsonb_build_object('motivo_incompleta', E'\n \t')), 'sin marcar') || pg_temp.t('la caja', 'abierta', pg_temp.caja_estado('CH'));
END $f$;
CREATE FUNCTION pg_temp.c8_08() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); x bigint := pg_temp.boleta(pg_temp.cliente(), 3); i bigint := pg_temp.arma_revisar(pg_temp.boleta(pg_temp.cliente(), 10)); h bigint := pg_temp.boleta(pg_temp.cliente(), 4); j jsonb;
BEGIN
  PERFORM pg_temp.hecha('CH', pg_temp.envio(h, pg_temp.sin_pago('en_hoja'))); PERFORM pg_temp.contacto('CH', 1);
  j := pg_temp.cerrar('EN', 'CH');
  RETURN pg_temp.rechazo('falta de todo', j, 'le falta: 2 paradas sin marcar, 1 parada sin mandar desde el teléfono, 1 cobro para revisar y 1 cobro en la hoja sin cargar\. El teléfono se comunicó por última vez el \d\d/\d\d a las \d\d:\d\d\. Resolvelo');
END $f$;
CREATE FUNCTION pg_temp.c8_09() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); x bigint := pg_temp.boleta(pg_temp.cliente(), 3); j jsonb; k jsonb; l jsonb;
BEGIN
  j := pg_temp.r('EN', format('SELECT public.marcar_entregas_masivo(ARRAY[%s]::bigint[], %L::uuid, public._tablero_hoy())', b[2], pg_temp.u('CH')));
  k := pg_temp.r('AD', format('SELECT public.cancelar_pedido_con_stock(%s, ''prueba'', %L::uuid)', x, pg_temp.u('AD')));
  l := pg_temp.cerrar('EN', 'CH');
  RETURN pg_temp.paso('marcarla a mano', j) || pg_temp.paso('cancelar la otra', k) || pg_temp.t('cancelada', 'cancelado', pg_temp.estado(x)) || pg_temp.paso('cerrar', l);
END $f$;
CREATE FUNCTION pg_temp.c8_10() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10, 'CH', 1); q bigint := pg_temp.boleta(pg_temp.cliente(), 10, 'CH', 1); j jsonb; k jsonb;
BEGIN
  PERFORM pg_temp.hecha('CH', pg_temp.envio(p, pg_temp.pago(pg_temp.ef(1000)) || jsonb_build_object('terminada_at', pg_temp.hora(1))));
  j := pg_temp.cerrar('EN', 'CH', 1);
  PERFORM pg_temp.hecha('CH', pg_temp.envio(q, pg_temp.pago(pg_temp.ef(1000)) || jsonb_build_object('terminada_at', pg_temp.hora(1)))); PERFORM pg_temp.contacto('CH', 0);
  k := pg_temp.cerrar('EN', 'CH', 1);
  RETURN pg_temp.rechazo('le falta una', j, '1 parada sin marcar') || pg_temp.paso('cerrar la de ayer', k) || pg_temp.n('lo que entregó', 2000, pg_temp.caja('CH', 1)) || pg_temp.n('la de hoy', 0, pg_temp.caja('CH'));
END $f$;

-- ================================================================== 8 (sigue) · cerrar con una corrección de plata sin resolver =
-- Lo que pidió el dueño el 30/12: que avise antes de cerrar, y que confirmando se cierre igual. 8.11 a 8.17 son los de aceptación.
INSERT INTO casos VALUES
 ('8.11','Cobró 1.000 y hay una corrección a 800 sin resolver'), ('8.12','Lo mismo, y confirma que la cierra igual'),
 ('8.13','Sin correcciones pendientes'), ('8.14','La corrección ya se aceptó o se rechazó'),
 ('8.15','La corrección no mueve plata'), ('8.16','La corrección es de otro chofer, de otro día o de otra sucursal'),
 ('8.17','Llega una corrección entre que vio el aviso y confirmó');
-- Cerrar habiendo visto esas correcciones.
CREATE FUNCTION pg_temp.cerrar_visto(p_k text, p_caja text, p_ids bigint[], p_mas jsonb DEFAULT '{}') RETURNS jsonb LANGUAGE sql AS $f$
  SELECT pg_temp.cerrar(p_k, p_caja, 0, jsonb_build_object('correcciones_vistas', to_jsonb(p_ids)) || p_mas) $f$;
CREATE FUNCTION pg_temp.avisadas(p_k text) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT to_jsonb(rc)->'correcciones_avisadas' FROM public.rendiciones_control rc WHERE rc.fecha = pg_temp.hoy() AND rc.transportista_id = pg_temp.u(p_k) AND rc.sucursal_id = 1 $f$;
CREATE FUNCTION pg_temp.cerrada(p_k text, p_dias int DEFAULT 0) RETURNS boolean LANGUAGE sql AS $f$
  SELECT EXISTS (SELECT 1 FROM public.rendiciones_control rc WHERE rc.fecha = pg_temp.hoy() - p_dias AND rc.transportista_id = pg_temp.u(p_k) AND rc.sucursal_id = 1) $f$;
-- Una parada que cobró p_cobro y pide corregirlo a p_a: {parada, correccion, pedido}.
CREATE FUNCTION pg_temp.con_correccion(p_k text, p_cobro int, p_a int, p_dias int DEFAULT 0) RETURNS jsonb LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), p_cobro / 100, p_k, p_dias); e jsonb := pg_temp.envio(p, '{}', p_dias); i bigint := pg_temp.hecha(p_k, e || pg_temp.pago(pg_temp.ef(p_cobro))); j jsonb;
BEGIN
  j := pg_temp.corregir(p_k, i, 'plata', e || pg_temp.pago(pg_temp.ef(p_a)));
  IF j ? 'error' OR NOT (j->>'mueve_plata')::boolean THEN RAISE EXCEPTION 'no se armó: %', j; END IF;
  RETURN jsonb_build_object('parada', i, 'correccion', j->'correccion_id', 'pedido', p);
END $f$;
CREATE FUNCTION pg_temp.c8_11() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE a jsonb := pg_temp.con_correccion('CH', 1000, 800); j jsonb := pg_temp.cerrar('EN', 'CH');
BEGIN
  RETURN pg_temp.rechazo('cerrar', j, 'correcci.n') || pg_temp.b('dice cuál', j->>'error' ~ ('#' || (a->>'pedido')) AND j->>'error' ~ 'ZZ prueba chofer') || pg_temp.b('y los dos montos', j->>'error' ~ '1\.000,00' AND j->>'error' ~ '800,00')
      || pg_temp.b('dice qué hacer si la app no lo pregunta', j->>'error' ~* 'actualiz. la app') || pg_temp.b('sigue abierta', NOT pg_temp.cerrada('CH')) || pg_temp.n('la caja', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c8_12() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE a jsonb := pg_temp.con_correccion('CH', 1000, 800); c bigint := (a->>'correccion')::bigint; j jsonb; k jsonb; w jsonb; v text;
BEGIN
  j := pg_temp.cerrar('EN', 'CH'); k := pg_temp.cerrar_visto('EN', 'CH', ARRAY[c]); w := pg_temp.avisadas('CH');
  v := pg_temp.rechazo('sin confirmar', j, 'correcci.n') || pg_temp.paso('confirmando', k) || pg_temp.b('cerrada', pg_temp.cerrada('CH')) || pg_temp.n('con', 1000, (pg_temp.fila('CH')->>'efectivo_contado')::numeric) || pg_temp.t('confirmada', 'confirmada', pg_temp.fila('CH')->>'estado');
  RETURN v || pg_temp.t('quién', pg_temp.u('EN')::text, w->>'por') || pg_temp.b('cuándo', (w->>'at')::timestamptz = now()) || pg_temp.t('qué correcciones', '[' || c || ']', jsonb_path_query_array(w, '$.correcciones[*].id')::text)
      || pg_temp.n('la corrección sigue pendiente', 1, jsonb_array_length(pg_temp.correcciones((a->>'parada')::bigint))) || pg_temp.n('la caja', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c8_13() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE i bigint := pg_temp.hecha('CH', pg_temp.envio(pg_temp.boleta(pg_temp.cliente(), 10), pg_temp.pago(pg_temp.ef(1000)))); j jsonb := pg_temp.cerrar('EN', 'CH');
BEGIN RETURN pg_temp.paso('cerrar', j) || pg_temp.b('cerrada', pg_temp.cerrada('CH')) || pg_temp.b('sin nada anotado', COALESCE(pg_temp.avisadas('CH'), 'null') = 'null'); END $f$;
CREATE FUNCTION pg_temp.c8_14() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE a jsonb := pg_temp.con_correccion('CH', 1000, 800); b jsonb := pg_temp.con_correccion('CH', 500, 300); j jsonb; k jsonb; l jsonb;
BEGIN
  j := pg_temp.aceptar('AD', (a->>'correccion')::bigint); k := pg_temp.aceptar('AD', (b->>'correccion')::bigint, false, 'prueba: estaba bien'); l := pg_temp.cerrar('EN', 'CH');
  RETURN pg_temp.paso('aceptar una', j) || pg_temp.paso('rechazar la otra', k) || pg_temp.paso('cerrar', l) || pg_temp.b('cerrada', pg_temp.cerrada('CH')) || pg_temp.n('con', 1300, (pg_temp.fila('CH')->>'efectivo_contado')::numeric);
END $f$;
CREATE FUNCTION pg_temp.c8_15() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); q bigint := pg_temp.boleta(pg_temp.cliente(), 10); e jsonb := pg_temp.envio(p) || pg_temp.pago(pg_temp.ef(1000)); f jsonb := pg_temp.envio(q) || pg_temp.sin_pago('queda_debiendo'); j jsonb; k jsonb; l jsonb;
BEGIN
  j := pg_temp.corregir('CH', pg_temp.hecha('CH', e), 'otra', e, 'el cliente firmó con otro nombre'); k := pg_temp.corregir('CH', pg_temp.hecha('CH', f), 'mercaderia', f || pg_temp.menos(pg_temp.renglon(q), 1, 'rechazo'));
  l := pg_temp.cerrar('EN', 'CH');
  RETURN pg_temp.t('una nota', 'false', j->>'mueve_plata') || pg_temp.t('un rechazo de una que quedó debiendo', 'false', k->>'mueve_plata') || pg_temp.paso('cerrar', l) || pg_temp.b('cerrada', pg_temp.cerrada('CH'));
END $f$;
CREATE FUNCTION pg_temp.c8_16() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE i bigint := pg_temp.hecha('CH', pg_temp.envio(pg_temp.boleta(pg_temp.cliente(), 10), pg_temp.pago(pg_temp.ef(1000)))); a jsonb; b jsonb; c bigint; j jsonb; k jsonb; v text;
BEGIN
  a := pg_temp.con_correccion('C2', 1000, 800); b := pg_temp.con_correccion('CH', 700, 500, 1);
  -- El mismo chofer, en la otra sucursal: esa caja la cierra su administrador.
  INSERT INTO public.clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES ('ZZ prueba dos', 'ZZ prueba dos', 'Calle Prueba 2', 2) RETURNING id INTO c;
  INSERT INTO public.pagos (cliente_id, monto, forma_pago, fecha, usuario_id, cobrado_por, sucursal_id) VALUES (c, 100, 'efectivo', pg_temp.hoy() - 1, pg_temp.u('CH'), pg_temp.u('CH'), 2);
  k := pg_temp.r('AX', format('SELECT public.confirmar_rendicion(%L::date, %L::uuid, ''confirmada'', ''{"vistos": [], "efectivo_contado": 100}'', ''prueba'')', pg_temp.hoy() - 1, pg_temp.u('CH')));
  j := pg_temp.cerrar('EN', 'CH');
  v := pg_temp.paso('la de hoy de CH, con una de ayer y una de C2', j) || pg_temp.paso('la de ayer de CH en la otra sucursal', k) || pg_temp.b('cerrada', pg_temp.cerrada('CH'));
  j := pg_temp.cerrar('EN', 'C2'); k := pg_temp.cerrar('EN', 'CH', 1);
  RETURN v || pg_temp.rechazo('la de C2 sí avisa', j, 'correcci.n') || pg_temp.rechazo('la de ayer también', k, 'correcci.n');
END $f$;
CREATE FUNCTION pg_temp.c8_17() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE a jsonb := pg_temp.con_correccion('CH', 1000, 800); b jsonb; x bigint := (a->>'correccion')::bigint; y bigint; z bigint; j jsonb; k jsonb; l jsonb; m jsonb; v text; e jsonb := pg_temp.envio((a->>'pedido')::bigint);
BEGIN
  j := pg_temp.cerrar('EN', 'CH'); b := pg_temp.con_correccion('CH', 600, 400); y := (b->>'correccion')::bigint;
  k := pg_temp.cerrar_visto('EN', 'CH', ARRAY[x]);
  v := pg_temp.rechazo('el primer aviso', j, 'correcci.n') || pg_temp.rechazo('confirma sin haber visto la nueva', k, 'correcci.n') || pg_temp.b('dice la nueva', k->>'error' ~ ('#' || (b->>'pedido')) AND k->>'error' ~ '600,00' AND k->>'error' ~ '400,00') || pg_temp.b('sigue abierta', NOT pg_temp.cerrada('CH'));
  -- O el chofer cambia la que ya se había visto.
  m := pg_temp.corregir('CH', (a->>'parada')::bigint, 'plata', e || pg_temp.pago(pg_temp.ef(700))); z := (m->>'correccion_id')::bigint; l := pg_temp.cerrar_visto('EN', 'CH', ARRAY[x, y]);
  v := v || pg_temp.paso('cambiarla', m) || pg_temp.rechazo('confirma sin haber visto el cambio', l, 'correcci.n') || pg_temp.b('dice el monto nuevo', l->>'error' ~ '700,00') || pg_temp.b('y sigue abierta', NOT pg_temp.cerrada('CH'));
  RETURN v || pg_temp.paso('confirma con todo visto', pg_temp.cerrar_visto('EN', 'CH', ARRAY[y, z]));
END $f$;
INSERT INTO casos VALUES
 ('8.18','Además le falta una parada: el motivo no contesta por la corrección'), ('8.19','Con «contar antes de ver»: el aviso llega después de contar'),
 ('8.20','Las correcciones vistas, mal formadas o en null'), ('8.21','El cobro de ayer entró en la caja de hoy: avisa hoy'),
 ('8.22','Cómo lo dice: otra forma de pago, no era ésta, y sólo la mercadería'), ('8.23','Con diferencia: queda anotado, y corregir lo contado no vuelve a preguntar'),
 ('8.24','Cambia el cobro, pero no el monto: no dice que cambia la entrega'), ('8.25','Se cerró sin mandar qué correcciones se vieron: queda anotado');
CREATE FUNCTION pg_temp.c8_18() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE b bigint[] := pg_temp.dos_paradas(); a jsonb := pg_temp.con_correccion('CH', 500, 300); c bigint := (a->>'correccion')::bigint; j jsonb; k jsonb; l jsonb; m jsonb;
BEGIN
  j := pg_temp.cerrar_visto('EN', 'CH', ARRAY[c]); k := pg_temp.cerrar_igual('EN', 'CH'); l := pg_temp.cerrar_visto('EN', 'CH', '{}', '{"motivo_incompleta": "se rompió el teléfono"}');
  m := pg_temp.cerrar_visto('EN', 'CH', ARRAY[c], '{"motivo_incompleta": "se rompió el teléfono"}');
  RETURN pg_temp.rechazo('vio la corrección, falta el motivo', j, 'le falta: 1 parada sin marcar') || pg_temp.rechazo('con el motivo, sin haberla visto', k, 'correcci.n') || pg_temp.rechazo('con el motivo, y dice que no vio ninguna', l, 'correcci.n')
      || pg_temp.paso('las dos cosas', m) || pg_temp.t('el motivo', 'se rompió el teléfono', pg_temp.fila('CH')->>'motivo_incompleta') || pg_temp.n('qué faltaba', 1, (pg_temp.fila('CH')->'faltaba'->>'sin_marcar')::numeric)
      || pg_temp.t('y la corrección', c::text, pg_temp.avisadas('CH')->'correcciones'->0->>'id');
END $f$;
CREATE FUNCTION pg_temp.c8_19() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE a jsonb := pg_temp.con_correccion('CH', 1000, 800); j jsonb; k jsonb; l jsonb; m jsonb;
BEGIN
  UPDATE public.politicas_comerciales SET contar_antes_de_ver = true WHERE sucursal_id = 1;
  j := pg_temp.cerrar('EN', 'CH'); k := pg_temp.r('EN', format('SELECT public.contar_caja(%L::date, %L::uuid, 1000, NULL)', pg_temp.hoy(), pg_temp.u('CH')));
  l := pg_temp.cerrar('EN', 'CH'); m := pg_temp.cerrar_visto('EN', 'CH', ARRAY[(a->>'correccion')::bigint]);
  RETURN pg_temp.rechazo('sin contar', j, 'contá la caja') || pg_temp.b('sin decir plata', j->>'error' !~ '\$|1\.?000|800') || pg_temp.paso('contar', k) || pg_temp.rechazo('después avisa', l, 'correcci.n.*800,00') || pg_temp.paso('y confirmando cierra', m);
END $f$;
CREATE FUNCTION pg_temp.c8_20() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE a jsonb := pg_temp.con_correccion('CH', 1000, 800); c text := a->>'correccion'; x text; v text := '';
BEGIN
  FOREACH x IN ARRAY ARRAY['"' || c || '"', '["' || c || '"]', '[1.5]', '[-1]', '[1e30]', '{}', 'true', '[null]'] LOOP
    v := v || pg_temp.rechazo('vistas = ' || x, pg_temp.cerrar('EN', 'CH', 0, format('{"correcciones_vistas": %s}', x)::jsonb), 'formato inválido');
  END LOOP;
  v := v || pg_temp.rechazo('en null: no confirma', pg_temp.cerrar('EN', 'CH', 0, '{"correcciones_vistas": null}'), 'correcci.n de plata') || pg_temp.rechazo('una que no existe', pg_temp.cerrar_visto('EN', 'CH', ARRAY[1]), 'correcci.n de plata')
         || pg_temp.rechazo('una lista sin ésta, aunque escriba por qué', pg_temp.cerrar_visto('EN', 'CH', ARRAY[1], '{"motivo_incompleta": "la cierro igual"}'), 'correcci.n de plata')
         || pg_temp.rechazo('un motivo de una letra', pg_temp.cerrar('EN', 'CH', 0, '{"motivo_incompleta": "x"}'), 'correcci.n de plata')
         || pg_temp.rechazo('un motivo larguísimo', pg_temp.cerrar_visto('EN', 'CH', ARRAY[c::bigint], jsonb_build_object('motivo_incompleta', repeat('a', 501))), 'pocas palabras');
  RETURN v || pg_temp.paso('escribiendo por qué, sin la lista', pg_temp.cerrar_igual('EN', 'CH')) || pg_temp.t('queda el motivo', 'prueba: se rompió el teléfono', pg_temp.avisadas('CH')->>'motivo') || pg_temp.b('y no como incompleta', pg_temp.fila('CH')->>'motivo_incompleta' IS NULL);
END $f$;
CREATE FUNCTION pg_temp.c8_21() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint; e jsonb; j jsonb; k jsonb; i bigint; v text;
BEGIN
  PERFORM pg_temp.cobrada('CH', 3, 1); p := pg_temp.boleta(c, 10, 'CH', 1); e := pg_temp.envio(p, '{}', 1);
  v := pg_temp.paso('cerrar ayer', pg_temp.cerrar_igual('AD', 'CH', 1));
  j := pg_temp.manda(e || pg_temp.pago(pg_temp.ef(1000))); i := (j->>'parada_id')::bigint; k := pg_temp.resolver('AD', (j->'cobro'->>'revisar_id')::bigint, 'aceptar'); v := v || pg_temp.paso('aceptarlo', k) || pg_temp.n('entró hoy', 1000, pg_temp.caja('CH'));
  k := pg_temp.corregir('CH', i, 'plata', e || pg_temp.pago(pg_temp.ef(800))); v := v || pg_temp.paso('pedir la corrección', k);
  RETURN v || pg_temp.rechazo('la de hoy avisa', pg_temp.cerrar('EN', 'CH'), 'correcci.n de plata') || pg_temp.paso('y confirmando cierra', pg_temp.cerrar_visto('EN', 'CH', ARRAY[(k->>'correccion_id')::bigint]));
END $f$;
CREATE FUNCTION pg_temp.c8_22() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE p bigint := pg_temp.boleta(pg_temp.cliente(), 10); q bigint := pg_temp.boleta(pg_temp.cliente(), 5); o bigint := pg_temp.boleta(pg_temp.cliente(), 7); e jsonb := pg_temp.envio(p); f jsonb := pg_temp.envio(q) || pg_temp.pago(pg_temp.ef(500)); g jsonb := pg_temp.envio(o) || pg_temp.pago(pg_temp.ef(700)); j jsonb; v text;
BEGIN
  v := pg_temp.paso('una', pg_temp.corregir('CH', pg_temp.hecha('CH', e || pg_temp.pago(pg_temp.ef(1000))), 'plata', e || pg_temp.pago(pg_temp.ef(600) || pg_temp.tr(400))))
    || pg_temp.paso('otra', pg_temp.corregir('CH', pg_temp.hecha('CH', f), 'no_era_esta', NULL)) || pg_temp.paso('y otra', pg_temp.corregir('CH', pg_temp.hecha('CH', g), 'mercaderia', g || pg_temp.menos(pg_temp.renglon(o), 1, 'rechazo')));
  j := pg_temp.cerrar('EN', 'CH', 0, '{"efectivo_contado": 2200}');
  RETURN v || pg_temp.b('cuántas', j->>'error' ~ '3 correcciones de plata') || pg_temp.b('la forma', j->>'error' ~ ('#' || p || ' .*1\.000,00 en efectivo .* 600,00 en efectivo y \$ 400,00 por transferencia')) || pg_temp.b('la que no era', j->>'error' ~ ('#' || q || ' .*500,00 en efectivo .* a \$ 0,00'))
      || pg_temp.b('sólo la mercadería', j->>'error' ~ ('#' || o || ' .*700,00 en efectivo .*corregir lo que se entregó')) || CASE WHEN v = '' THEN '' ELSE COALESCE(j->>'error', '') END;
END $f$;
CREATE FUNCTION pg_temp.c8_23() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE a jsonb := pg_temp.con_correccion('CH', 1000, 800); c bigint := (a->>'correccion')::bigint; j jsonb; k jsonb; w jsonb; l jsonb; m text := format('SELECT public.confirmar_rendicion(%L::date, %L::uuid, ''disconformidad'', %%L::jsonb, ''prueba'')', pg_temp.hoy(), pg_temp.u('CH'));
BEGIN
  j := pg_temp.r('EN', format(m, '{"efectivo_contado": 800}')); k := pg_temp.r('EN', format(m, jsonb_build_object('efectivo_contado', 800, 'correcciones_vistas', jsonb_build_array(c)))); w := pg_temp.avisadas('CH');
  l := pg_temp.r('AD', format(m, '{"efectivo_contado": 850, "motivo_contado": "conté mal"}'));
  RETURN pg_temp.rechazo('con diferencia también avisa', j, 'correcci.n de plata') || pg_temp.paso('confirmando', k) || pg_temp.paso('corregir lo contado', l) || pg_temp.n('lo contado', 850, (pg_temp.fila('CH')->>'efectivo_contado')::numeric)
      || pg_temp.t('sigue quién confirmó', pg_temp.u('EN')::text, pg_temp.avisadas('CH')->>'por') || pg_temp.b('igual que antes', w = pg_temp.avisadas('CH')) || pg_temp.t('lo que decía', '["$ 1.000,00 en efectivo", "$ 800,00 en efectivo"]', jsonb_build_array(w->'correcciones'->0->'cobro', w->'correcciones'->0->'pide')::text);
END $f$;
CREATE FUNCTION pg_temp.c8_24() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); q bigint := pg_temp.boleta(c, 10); o bigint := pg_temp.boleta(pg_temp.cliente(), 5); e jsonb := pg_temp.envio(p); f jsonb := pg_temp.envio(o) || pg_temp.pago(pg_temp.tr(500)); j jsonb; k jsonb; l jsonb; v text;
BEGIN
  PERFORM pg_temp.hecha('CH', pg_temp.envio(q));
  j := pg_temp.corregir('CH', pg_temp.hecha('CH', e || pg_temp.pago(pg_temp.ef(1000), ARRAY[p])), 'plata', e || pg_temp.pago(pg_temp.ef(1000), ARRAY[q]));
  k := pg_temp.corregir('CH', pg_temp.hecha('CH', jsonb_set(f, '{cobro,referencia}', '"A-1"')), 'plata', jsonb_set(f, '{cobro,referencia}', '"A-2"'));
  v := pg_temp.paso('era de la otra boleta', j) || pg_temp.t('mueve plata', 'true', j->>'mueve_plata') || pg_temp.paso('la referencia', k) || pg_temp.t('también', 'true', k->>'mueve_plata');
  l := pg_temp.cerrar('EN', 'CH');
  RETURN v || pg_temp.rechazo('avisa', l, '2 correcciones de plata') || pg_temp.b('la de la otra boleta', l->>'error' ~ ('#' || p || ' [^;]*1\.000,00 en efectivo y el chofer pide otro cambio en esa parada')) || pg_temp.b('la de la referencia', l->>'error' ~ ('#' || o || ' [^;]*500,00 por transferencia y el chofer pide otro cambio en esa parada'))
      || pg_temp.b('no habla de la entrega', l->>'error' !~ 'lo que se entregó');
END $f$;
CREATE FUNCTION pg_temp.c8_25() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE a jsonb := pg_temp.con_correccion('CH', 1000, 800); b jsonb := pg_temp.con_correccion('C2', 500, 300); j jsonb; k jsonb;
BEGIN
  j := pg_temp.cerrar_igual('EN', 'CH'); k := pg_temp.cerrar_visto('EN', 'C2', ARRAY[(b->>'correccion')::bigint], '{"motivo_incompleta": "lo hablé con el chofer"}');
  RETURN pg_temp.paso('sin la lista', j) || pg_temp.paso('con la lista', k) || pg_temp.t('queda que no las mandó', 'true', pg_temp.avisadas('CH')->>'sin_lista') || pg_temp.b('la otra no lo dice', NOT pg_temp.avisadas('C2') ? 'sin_lista') || pg_temp.t('y las dos dicen por qué', 'lo hablé con el chofer', pg_temp.avisadas('C2')->>'motivo');
END $f$;

-- ================================================================== 9 · qué movimientos de plata toman la caja (chofer 1) =
-- El cierre toma la caja entera y espera; un pago la toma compartida, y si se está cerrando pide volver a intentar. Acá se
-- mira el candado que deja cada movimiento; las dos sesiones a la vez, en chofer-cruces.sh (X3, X6 y X12).
INSERT INTO casos VALUES
 ('9.01','Un cobro toma la caja de quien cobró, y ninguna otra'), ('9.02','Cambiar la forma o borrarlo, también'), ('9.03','Pasarlo a otro chofer toma las dos'),
 ('9.04','Cambiar sólo la nota no la toma'), ('9.05','Mover plata ya cobrada de una boleta a otra no la toma'), ('9.06','Una nota de crédito no es plata de la caja'),
 ('9.07','Con el día cerrado, toma la del día donde se va a leer'), ('9.08','El cierre la toma entera');
CREATE FUNCTION pg_temp.tomada(p_k text, p_dias int DEFAULT 0) RETURNS text LANGUAGE sql AS $f$
  SELECT COALESCE(string_agg(DISTINCT l.mode, ' y ' ORDER BY l.mode), 'libre')
    FROM pg_locks l, (SELECT public._rendicion_clave(pg_temp.u(p_k), pg_temp.hoy() - p_dias, 1) AS c) k
   WHERE l.locktype = 'advisory' AND l.pid = pg_backend_pid() AND l.objsubid = 1
     AND l.classid::bigint = ((k.c >> 32) & 4294967295) AND l.objid::bigint = (k.c & 4294967295) $f$;
-- Un cobro ya cargado, sin que su candado quede en el medio: se arma sin triggers.
CREATE FUNCTION pg_temp.pago_viejo(p_cli bigint, p_ped bigint, p_k text DEFAULT 'CH') RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE v bigint;
BEGIN
  SET LOCAL session_replication_role = replica;
  INSERT INTO public.pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, cobrado_por, sucursal_id)
  VALUES (p_cli, p_ped, 1000, 'efectivo', pg_temp.hoy(), pg_temp.u(p_k), pg_temp.u(p_k), 1) RETURNING id INTO v;
  SET LOCAL session_replication_role = origin;
  RETURN v;
END $f$;
CREATE FUNCTION pg_temp.c9_01() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); a text := pg_temp.tomada('CH'); j jsonb;
BEGIN
  j := pg_temp.oficina('AD', p, pg_temp.ef(400));
  RETURN pg_temp.t('antes', 'libre', a) || pg_temp.paso('cobrar', j) || pg_temp.t('la del chofer', 'ShareLock', pg_temp.tomada('CH')) || pg_temp.t('la de ayer', 'libre', pg_temp.tomada('CH', 1))
      || pg_temp.t('la de otro', 'libre', pg_temp.tomada('C2')) || pg_temp.t('la de quien lo cargó', 'libre', pg_temp.tomada('AD'));
END $f$;
CREATE FUNCTION pg_temp.c9_02() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.pago_viejo(c, p); a text := pg_temp.tomada('CH'); v text;
BEGIN
  BEGIN
    UPDATE public.pagos SET forma_pago = 'transferencia' WHERE id = i; v := pg_temp.t('al cambiar la forma', 'ShareLock', pg_temp.tomada('CH'));
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FJ';
  EXCEPTION WHEN SQLSTATE 'ZZ0FJ' THEN NULL; END;
  v := v || pg_temp.t('deshecho', 'libre', pg_temp.tomada('CH'));
  DELETE FROM public.pagos WHERE id = i;
  RETURN pg_temp.t('antes', 'libre', a) || v || pg_temp.t('al borrarlo', 'ShareLock', pg_temp.tomada('CH'));
END $f$;
CREATE FUNCTION pg_temp.c9_03() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.pago_viejo(c, p);
BEGIN
  UPDATE public.pagos SET cobrado_por = pg_temp.u('C2') WHERE id = i;
  RETURN pg_temp.t('la de antes', 'ShareLock', pg_temp.tomada('CH')) || pg_temp.t('la nueva', 'ShareLock', pg_temp.tomada('C2'));
END $f$;
CREATE FUNCTION pg_temp.c9_04() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.pago_viejo(c, p);
BEGIN
  UPDATE public.pagos SET notas = 'prueba', monto = monto WHERE id = i;
  RETURN pg_temp.t('la caja', 'libre', pg_temp.tomada('CH'));
END $f$;
CREATE FUNCTION pg_temp.c9_05() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint := pg_temp.pago_viejo(c, p); q bigint := pg_temp.boleta(c, 10); v text;
BEGIN
  PERFORM set_config('app.reimputacion_pagos', 'on', true);
  UPDATE public.pagos SET monto = 600 WHERE id = i;
  INSERT INTO public.pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, cobrado_por, sucursal_id, pago_origen_id, pago_padre_id)
  VALUES (c, q, 400, 'efectivo', pg_temp.hoy(), pg_temp.u('CH'), pg_temp.u('CH'), 1, i, i);
  v := pg_temp.t('partido en dos, la misma plata', 'libre', pg_temp.tomada('CH'));
  PERFORM set_config('app.reimputacion_pagos', '', true);
  RETURN v || pg_temp.n('la caja', 1000, pg_temp.caja('CH'));
END $f$;
CREATE FUNCTION pg_temp.c9_06() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); j jsonb; v text;
BEGIN
  SET LOCAL session_replication_role = replica;   -- marcarla entregada también toma la caja
  UPDATE public.pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = p;
  SET LOCAL session_replication_role = origin;
  j := pg_temp.r('AD', format('SELECT public.crear_nota_credito_venta(%s, %s, %L::jsonb, ''descuento_comercial'')', p, c,
         jsonb_build_array(jsonb_build_object('pedido_item_id', pg_temp.renglon(p), 'producto_id', pg_temp.x('fardo'), 'monto', 100))));
  v := pg_temp.paso('la nota', j) || pg_temp.n('debe', 900, pg_temp.debe(p));
  RETURN v || pg_temp.t('la caja del chofer', 'libre', pg_temp.tomada('CH')) || pg_temp.t('la de quien la hizo', 'libre', pg_temp.tomada('AD'));
END $f$;
CREATE FUNCTION pg_temp.c9_07() RETURNS text LANGUAGE plpgsql AS $f$
BEGIN
  INSERT INTO public.rendiciones_control (fecha, transportista_id, sucursal_id, estado, efectivo_contado) VALUES (pg_temp.hoy() - 2, pg_temp.u('CH'), 1, 'confirmada', 0);
  PERFORM public._caja_en_uso(pg_temp.u('CH'), pg_temp.hoy() - 2, 1);
  RETURN pg_temp.t('la cerrada', 'ShareLock', pg_temp.tomada('CH', 2)) || pg_temp.t('y la del día siguiente, donde se lee', 'ShareLock', pg_temp.tomada('CH', 1)) || pg_temp.t('la de hoy', 'libre', pg_temp.tomada('CH'));
END $f$;
CREATE FUNCTION pg_temp.c9_08() RETURNS text LANGUAGE plpgsql AS $f$
DECLARE c bigint := pg_temp.cliente(); p bigint := pg_temp.boleta(c, 10); i bigint; j jsonb;
BEGIN
  UPDATE public.pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = p; i := pg_temp.pago_viejo(c, p);
  j := pg_temp.cerrar('EN', 'CH');
  RETURN pg_temp.paso('cerrar', j) || pg_temp.b('entera', pg_temp.tomada('CH') ~ '^ExclusiveLock');
END $f$;

-- ------------------------------------------------------------------ correr todo -
DO $correr$
DECLARE c record; v text; v_det text;
BEGIN
  FOR c IN SELECT * FROM casos ORDER BY n LOOP
    v := NULL;
    BEGIN
      EXECUTE format('SELECT pg_temp.%I()', 'c' || replace(c.n, '.', '_')) INTO v;
      RAISE EXCEPTION USING ERRCODE = 'ZZ0FI';   -- se deshace lo del caso
    EXCEPTION
      WHEN SQLSTATE 'ZZ0FI' THEN NULL;
      WHEN undefined_function OR undefined_table OR undefined_column THEN v := 'NO EXISTE ' || SQLERRM;
      WHEN OTHERS THEN GET STACKED DIAGNOSTICS v_det = PG_EXCEPTION_CONTEXT;
                       v := 'ERROR DE LA PRUEBA ' || SQLSTATE || ' ' || SQLERRM || ' @ ' || left(replace(v_det, E'\n', ' | '), 300);
    END;
    PERFORM pg_temp.como(NULL, NULL);
    INSERT INTO salida VALUES (c.n, CASE WHEN v = '' THEN 'BIEN' WHEN v LIKE 'NO EXISTE%' THEN 'NO EXISTE'
                                         WHEN v LIKE 'ERROR DE LA PRUEBA%' OR v IS NULL THEN 'ERROR' ELSE 'FALLA' END,
                               NULLIF(v, ''));
  END LOOP;
END $correr$;
\t on
\pset format unaligned
SELECT format('%-5s %-9s %s%s', c.n, s.estado, c.titulo, CASE WHEN s.detalle IS NULL THEN '' ELSE E'\n                 ' || left(s.detalle, 700) END)
  FROM casos c JOIN salida s USING (n) ORDER BY c.n;
DO $fin$
DECLARE v_t int; v_b int; v_f int; v_x int; v_e int;
BEGIN
  SELECT count(*), count(*) FILTER (WHERE estado = 'BIEN'), count(*) FILTER (WHERE estado = 'FALLA'),
         count(*) FILTER (WHERE estado = 'NO EXISTE'), count(*) FILTER (WHERE estado = 'ERROR') INTO v_t, v_b, v_f, v_x, v_e FROM salida;
  IF v_b = v_t THEN RAISE EXCEPTION 'ENSAYO OK · % casos', v_t; END IF;
  -- Primero cuáles, por su nombre: el CI muestra 300 letras de este renglón, sin números.
  RAISE EXCEPTION 'ENSAYO FALLÓ · % · % casos: % bien, % fallan, % no existen, % con error de la prueba',
    (SELECT string_agg(x.titulo || ': ' || left(COALESCE(x.detalle, 'dio nada'), 120), ' || ' ORDER BY x.n)
       FROM (SELECT s.n, c.titulo, s.detalle FROM salida s JOIN casos c USING (n) WHERE s.estado <> 'BIEN' ORDER BY s.n LIMIT 4) x),
    v_t, v_b, v_f, v_x, v_e;
END $fin$;
