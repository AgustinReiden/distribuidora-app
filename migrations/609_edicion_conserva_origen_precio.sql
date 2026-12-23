-- =========================================================================
-- 609 · EDITAR UN PEDIDO CONSERVA POR QUÉ SE COBRÓ ASÍ CADA RENGLÓN
--
-- Ensayo: scripts/test-edicion-conserva-origen-precio.sql (falla sin esta migración en los casos [F]).
-- Se aplica en LF. Ninguna firma cambia, ni un monto, ni el stock, ni el costo congelado.
--
-- El problema: actualizar_pedido_items borra las líneas y las reinserta, y el trigger
-- completar_origen_precio_item les pone la lista de HOY. Una línea vendida a la lista de entonces y
-- editada (aunque sólo se agregue otro producto) después de un cambio de lista quedaba con
-- precio_lista_al_crear de hoy, un descuento_pct que nadie dio y, tras registrar_origen_precio_items,
-- origen 'manual': un precio que nadie puso a mano, que se comisiona con otra regla y que la edición
-- siguiente congela.
--
-- El cambio: antes del DELETE se guarda, por línea de venta, origen_precio, precio_lista_al_crear,
-- descuento_pct y grupo_precio_escala_id, con clave producto + combo + precio, y la línea que vuelve
-- con la misma clave los repone. Una línea nueva, o con otro precio, sigue como siempre: NULL, y la
-- completa el trigger. Los regalos no cambian.
--   · La que cambia de precio y queda justo en la lista del día de la venta (perdió la escala y la
--     pantalla la cotiza con esa lista) conserva sólo precio_lista_al_crear: el trigger le pone
--     'lista' y descuento 0. Con la lista de hoy quedaba 'manual'. Vale para una línea suelta, contra
--     la lista de la línea más vieja de ese producto (suelta o de un combo). A cualquier otro precio,
--     también el de la lista de hoy («Actualizar a precios de hoy»), va la lista de hoy.
--   · Dos líneas con la misma clave: vale la más vieja, como en la foto de IVA de #1470 (la pantalla
--     ya las manda juntas en un renglón).
--   · Una línea sin precio_lista_al_crear, o en 0, no tiene foto que conservar: como siempre.
--   · 'desconocido' no se repone como origen (es «falta calcularlo»): se repone su lista, y el trigger
--     y registrar_origen_precio_items lo calculan contra esa lista y no contra la de hoy.
--   · La línea de un combo: el trigger le pone 'combo' igual; se conservan su lista y su descuento.
--   · 'mayorista' con menos cantidad que la escala y el mismo precio: sigue 'mayorista'. Si ese
--     precio se puede conservar lo decide precio_fuera_de_politica, antes y sin cambios.
--
-- LOCKS: ninguna espera nueva. La FK de grupo_precio_escala_id toma la escala FOR KEY SHARE al
-- insertar; quien borra una escala (guardar_condicion_mayorista, consolidar_condiciones) la tiene
-- tomada y espera estas líneas, y esperarla acá sería un deadlock. Por eso se toma con SKIP LOCKED: la
-- escala que se está borrando, o ya no existe, queda en NULL, como la deja la FK (ON DELETE SET NULL).
--
-- PREMISAS (md5 de prosrc): actualizar_pedido_items (593), completar_origen_precio_item y
-- _origen_precio_de_lineas. Sólo cambia la primera, por ancla.
--
-- Revertir: las cinco anclas al revés. Lo ya guardado queda.
-- =========================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $lf$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
END
$lf$;

DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.actualizar_pedido_items(bigint,jsonb,uuid,text,timestamp with time zone)', '4e9a25462f32a9457296c2fc0b00d392'),
    ('public.completar_origen_precio_item()', 'c1a2b7accb68aa7d32753d2a470148c7'),
    ('public._origen_precio_de_lineas(bigint)', 'ed1fbb78df7281a21d4785ce458968ab')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig 609 · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig 609 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
END
$premisas$;

CREATE FUNCTION pg_temp.parche(p_def text, p_ancla text, p_nuevo text, p_n int, p_que text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_n int := (length(p_def) - length(replace(p_def, p_ancla, ''))) / length(p_ancla);
BEGIN
  IF v_n <> p_n THEN
    RAISE EXCEPTION 'mig 609 · %: el ancla aparece % vez/veces y se esperaba %', p_que, v_n, p_n;
  END IF;
  RETURN replace(p_def, p_ancla, p_nuevo);
END
$f$;

DO $edicion$
DECLARE
  v_def text := pg_get_functiondef('public.actualizar_pedido_items(bigint,jsonb,uuid,text,timestamp with time zone)'::regprocedure);
BEGIN
  -- 1 · Las variables.
  v_def := pg_temp.parche(v_def,
$a$  v_iva_fotos JSONB;
$a$,
$a$  v_iva_fotos JSONB;
  -- El origen conservado: por qué se cobró así cada línea de venta que ya estaba,
  -- por "producto:combo:precio".
  v_origen_fotos JSONB;
  v_origen_foto  JSONB;
  -- Y la lista del día de la venta de cada producto que ya estaba.
  v_listas_venta JSONB;
$a$,
    1, 'actualizar_pedido_items (variables)');

  -- 2 · La foto, antes de borrar las líneas.
  v_def := pg_temp.parche(v_def,
$a$           ORDER BY pi.producto_id, pi.combo_id, pi.id) x;

  -- #1559 (CAT-3): cuanto tenia el pedido de cada producto (lineas de venta),
$a$,
$a$           ORDER BY pi.producto_id, pi.combo_id, pi.id) x;

  -- El origen conservado: por qué se cobró así cada línea que ya estaba. La que
  -- vuelve al mismo precio lo conserva: con la lista de hoy, una venta a la
  -- lista de entonces quedaba 'manual'. Con dos líneas de la misma clave, la más
  -- vieja. Sin lista guardada no hay foto; 'desconocido' es «falta calcularlo»,
  -- y se calcula contra la lista guardada.
  SELECT COALESCE(jsonb_object_agg(x.clave, x.foto), '{}'::jsonb)
    INTO v_origen_fotos
    FROM (SELECT DISTINCT ON (pi.producto_id, pi.combo_id, pi.precio_unitario)
                 pi.producto_id || ':' || COALESCE(pi.combo_id::text, '') || ':' || pi.precio_unitario AS clave,
                 jsonb_build_object('origen', NULLIF(pi.origen_precio, 'desconocido'),
                                    'lista', pi.precio_lista_al_crear,
                                    'descuento', pi.descuento_pct,
                                    'escala', pi.grupo_precio_escala_id) AS foto
            FROM pedido_items pi
           WHERE pi.pedido_id = p_pedido_id AND pi.sucursal_id = v_sucursal
             AND NOT COALESCE(pi.es_bonificacion, false)
             AND pi.producto_id IS NOT NULL AND pi.precio_lista_al_crear > 0
           ORDER BY pi.producto_id, pi.combo_id, pi.precio_unitario, pi.id) x;

  -- La lista del día de la venta, por producto: la de su línea más vieja.
  SELECT COALESCE(jsonb_object_agg(x.producto_id::text, x.lista), '{}'::jsonb)
    INTO v_listas_venta
    FROM (SELECT DISTINCT ON (pi.producto_id) pi.producto_id, pi.precio_lista_al_crear AS lista
            FROM pedido_items pi
           WHERE pi.pedido_id = p_pedido_id AND pi.sucursal_id = v_sucursal
             AND NOT COALESCE(pi.es_bonificacion, false)
             AND pi.producto_id IS NOT NULL AND pi.precio_lista_al_crear > 0
           ORDER BY pi.producto_id, pi.id) x;

  -- #1559 (CAT-3): cuanto tenia el pedido de cada producto (lineas de venta),
$a$,
    1, 'actualizar_pedido_items (la foto)');

  -- 3 · La foto de la línea que se reinserta.
  v_def := pg_temp.parche(v_def,
$a$    INSERT INTO pedido_items (
      pedido_id, producto_id, cantidad, precio_unitario, subtotal,
      es_bonificacion, promocion_id,
$a$,
$a$    -- El origen conservado: NULL en un regalo, en una línea nueva y en la que cambió
    -- de precio, y ahí lo completa el trigger.
    v_origen_foto := CASE WHEN NOT v_es_bonificacion THEN
      v_origen_fotos -> (v_producto_id || ':' || COALESCE(NULLIF(v_item_nuevo->>'combo_id', ''), '')
                         || ':' || v_precio_unitario::NUMERIC(10,2)) END;
    -- La suelta que cambió de precio y quedó en la lista del día de la venta (perdió
    -- la escala) conserva esa lista, y sólo eso: el trigger le pone 'lista'.
    IF v_origen_foto IS NULL AND NOT v_es_bonificacion AND NULLIF(v_item_nuevo->>'combo_id', '') IS NULL
       AND v_precio_unitario = (v_listas_venta->>(v_producto_id::text))::NUMERIC THEN
      v_origen_foto := jsonb_build_object('lista', v_precio_unitario);
    END IF;
    INSERT INTO pedido_items (
      pedido_id, producto_id, cantidad, precio_unitario, subtotal,
      es_bonificacion, promocion_id,
$a$,
    1, 'actualizar_pedido_items (la foto de la línea)');

  v_def := pg_temp.parche(v_def,
$a$      unidades_por_bloque_al_crear, origen_unidades_por_bloque
    ) VALUES (
$a$,
$a$      unidades_por_bloque_al_crear, origen_unidades_por_bloque,
      precio_lista_al_crear, descuento_pct, origen_precio, grupo_precio_escala_id
    ) VALUES (
$a$,
    1, 'actualizar_pedido_items (columnas)');

  v_def := pg_temp.parche(v_def,
$a$      CASE WHEN v_es_bonificacion THEN v_factores->(v_promocion_id::text)->>'o' END
    )
$a$,
$a$      CASE WHEN v_es_bonificacion THEN v_factores->(v_promocion_id::text)->>'o' END,
      -- El origen conservado. La escala que otro está borrando no se espera (él
      -- espera estas líneas): queda en NULL, como la deja la FK.
      (v_origen_foto->>'lista')::NUMERIC, (v_origen_foto->>'descuento')::NUMERIC, v_origen_foto->>'origen',
      (SELECT e.id FROM grupo_precio_escalas e
        WHERE e.id = (v_origen_foto->>'escala')::BIGINT AND e.sucursal_id = v_sucursal
        FOR KEY SHARE SKIP LOCKED)
    )
$a$,
    1, 'actualizar_pedido_items (valores)');

  -- 531 (B15): el CREATE OR REPLACE lleva la cláusula SET; sin ella la borraría.
  IF position(E' SET search_path TO ''public'', ''pg_temp''\n' IN v_def) = 0 THEN
    RAISE EXCEPTION 'mig 609 · actualizar_pedido_items: no encuentro su search_path';
  END IF;
  EXECUTE v_def;
END
$edicion$;

-- ---------------------------------------------------------------------------
-- Poscondiciones: el cuerpo es el del repo; los permisos, el definer y el search_path, los de antes.
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  x record;
BEGIN
  SELECT md5(prosrc) AS h, proacl::text AS a, prosecdef AS def, proconfig::text AS cfg INTO x
    FROM pg_proc
   WHERE oid = 'public.actualizar_pedido_items(bigint,jsonb,uuid,text,timestamp with time zone)'::regprocedure;
  IF x.h IS DISTINCT FROM 'e8851f7790d7e179a05461bd81009af3'
     OR x.a IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
     OR NOT x.def OR x.cfg IS DISTINCT FROM '{"search_path=public, pg_temp"}' THEN
    RAISE EXCEPTION 'mig 609 · actualizar_pedido_items no quedó como en el repo (md5 %, acl %, definer %, config %)',
      x.h, x.a, x.def, x.cfg;
  END IF;
END
$post$;

COMMIT;
