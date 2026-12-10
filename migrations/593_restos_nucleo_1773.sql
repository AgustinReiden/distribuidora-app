-- =========================================================================
-- NNN · RESTOS DEL NÚCLEO (#1773): EL ARMADO DE UN COMBO Y LA SALVEDAD, LA BOLSA QUE
--       YA VENÍA NEGATIVA, EL TEXTO DEL TOPE DE LA CADENA Y EL REGALO BORRADO
--
-- Ensayo: scripts/test-restos-nucleo-1773.sql (falla sin esta migración en K1a, K1b, K2,
-- K3 y K4; K5 es un control que pasa antes y después). Se aplica en LF. Ninguna firma de
-- la API cambia: un bundle viejo del PWA sigue llamando igual.
--
-- 1 · El armado de un combo y la salvedad en el mismo instante. _combo_estado cuenta los
--     rechazos del cliente con created_at >= armado_at, y los dos eran now(): una
--     edición que arranca antes que una salvedad y toma el pedido después rearmaba el
--     combo con la hora de su BEGIN, anterior a la salvedad, y la contaba dos veces (ya
--     está en las líneas rearmadas y además como rechazo «posterior»). Ahora el armado
--     lleva clock_timestamp() (la hora en que se guarda, después de tomar el pedido) y el
--     rechazo cuenta si es estrictamente posterior (>). Hoy la carrera ya la cierra #1760
--     (la edición con una salvedad viva se frena después del lock): esto es un blindaje.
--     Corolario: el alta y la salvedad en una MISMA transacción (sólo pasa en un ensayo)
--     ya no cuentan el rechazo, porque el now() de la salvedad es anterior al
--     clock_timestamp() del armado; esos ensayos corren el armado hacia atrás, como si el
--     alta fuera otra llamada (lo que pasa en la app). El caso inverso (una salvedad cuyo
--     BEGIN es anterior al armado y que toma el pedido después de la edición) no se cuenta,
--     pero no llega: la edición borra y reinserta las líneas y esa salvedad se rechaza con
--     item_no_encontrado. En prod no hay ninguna salvedad cliente_rechaza con created_at
--     igual al armado_at de su combo (consultado el 09/12), así que el > no cambia nada hecho.
-- 2 · El helper de lotes de la edición (547, LOTE-A) llevaba a 0 toda bolsa negativa de un
--     contenedor, también la que ya venía negativa de antes de la edición, y así LOTE-A
--     pasaba a verde sin arreglar la causa. Ahora sólo devuelve lo que la edición empeoró:
--     falta = GREATEST(0, LEAST(bolsa_antes, 0) − bolsa_después), con bolsa_antes la de
--     antes de devolver las líneas. actualizar_pedido_items toma esa foto (los productos de
--     las líneas del pedido, que son los únicos cuya huella rehace) y se la pasa. El helper
--     suma el parámetro: se crea el de 5 y se dropea el de 4 (sólo lo llama la edición).
--     Una bolsa que antes de la edición estaba en 0 o más da exactamente lo mismo que hoy.
-- 3 · El texto del rechazo del tope de la cadena (547): decía «lo que da la promo ahora
--     («R» × 2)» y R es el regalo que daba la promo cuando se armó el pedido, no el de hoy.
--     Ahora: «…vale más, a precio de lista, que «R» × 2, lo que da la promo «P» con el
--     regalo que tenía cuando se armó el pedido». Sólo el texto.
-- 4 · El regalo de una promo cuyo producto se borró. _regalo_de_la_promo saca el regalo de
--     cuando nació el pedido de audit_logs, y su precio de productos (o del primer cambio
--     de precio posterior). Si el producto se borró después (puede pasar: dejó de ser el
--     regalo de la promo y no le queda historial que lo frene), el precio salía NULL y el
--     tope de valor de la edición daba 0: el encargado no podía guardar ni un sustituto
--     más barato. Ahora el precio sale también de la fila DELETE de audit_logs (el borrado
--     guarda la fila entera), que es lo que valía al borrarse si ningún UPDATE posterior al
--     alta lo cambió. El rubro de un producto borrado no se reconstruye: el sustituto
--     entra por valor.
--
-- Reemplaza enteros _bloques_heredan_lotes_devueltos (firma nueva) y parcha por ancla, con
-- premisa de md5 sobre los cuerpos vivos y poscondición de md5, _combo_estado,
-- _guardar_combos_pedido, actualizar_pedido_items y _regalo_de_la_promo.
--
-- Revertir: volver los cuatro parchados a sus cuerpos de antes (los anclas de abajo, al
-- revés), crear el helper de 4 parámetros de la 547 con sus permisos y dropear el de 5.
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

-- ---------------------------------------------------------------------------
-- Premisas: los cuerpos vivos (ledger en la 592), y lo nuevo todavía no existe.
-- ---------------------------------------------------------------------------
DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public._combo_estado(bigint,bigint,bigint,bigint)', '25024c3c2cd248094296a9209e5c5c96'),
    ('public._guardar_combos_pedido(bigint,bigint)', 'b66a29e1ceba1a6f91f29b2cdf9c7a7b'),
    ('public._bloques_heredan_lotes_devueltos(bigint,bigint[],bigint,jsonb)', 'c846c85722fc93c7636374d3e7fe8377'),
    ('public.actualizar_pedido_items(bigint,jsonb,uuid,text,timestamp with time zone)', 'eaeec861078babf1991c0774c605f26e'),
    ('public._regalo_de_la_promo(bigint,bigint,bigint,uuid,bigint,numeric)', '3aa97e8704a400fc675ac77ec4073b74')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
  IF to_regprocedure('public._bloques_heredan_lotes_devueltos(bigint,bigint[],bigint,jsonb,jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · el helper de 5 parámetros ya existe: rehacer sobre lo vigente';
  END IF;
END
$premisas$;

-- Reemplaza un ancla que tiene que aparecer exactamente p_n veces.
CREATE FUNCTION pg_temp.parche(p_def text, p_ancla text, p_nuevo text, p_n int, p_que text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_n int := (length(p_def) - length(replace(p_def, p_ancla, ''))) / length(p_ancla);
BEGIN
  IF v_n <> p_n THEN
    RAISE EXCEPTION 'mig NNN · %: el ancla aparece % vez/veces y se esperaba %', p_que, v_n, p_n;
  END IF;
  RETURN replace(p_def, p_ancla, p_nuevo);
END
$f$;

-- 531 (B15): el CREATE OR REPLACE lleva la cláusula SET; sin ella la borraría.
CREATE FUNCTION pg_temp.ejecutar(p_def text, p_que text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF position(E' SET search_path TO ''public'', ''pg_temp''\n' IN p_def) = 0 THEN
    RAISE EXCEPTION 'mig NNN · %: no encuentro su search_path', p_que;
  END IF;
  EXECUTE p_def;
END
$f$;

-- =========================================================================
-- 1 · El armado de un combo con la hora en que se guarda, y el rechazo estrictamente
--     posterior.
-- =========================================================================
DO $combos$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public._guardar_combos_pedido(bigint,bigint)'::regprocedure);
  v_def := pg_temp.parche(v_def,
$a$             armado_at = now(),
$a$,
$a$             -- #1773: la hora en que se guarda (después de tomar el pedido), no la del
             -- BEGIN: una salvedad que entró mientras la edición esperaba el pedido es
             -- anterior a este armado y ya está en sus líneas (_combo_estado cuenta sólo
             -- los rechazos estrictamente posteriores).
             armado_at = clock_timestamp(),
$a$,
    1, '_guardar_combos_pedido (el armado que se rehace)');
  v_def := pg_temp.parche(v_def,
$a$              (v_def->>'combina_escalas')::boolean, v_def->'componentes', v_k, now(), r.precios);
$a$,
$a$              (v_def->>'combina_escalas')::boolean, v_def->'componentes', v_k, clock_timestamp(), r.precios);
$a$,
    1, '_guardar_combos_pedido (el armado nuevo)');
  PERFORM pg_temp.ejecutar(v_def, '_guardar_combos_pedido');

  v_def := pg_get_functiondef('public._combo_estado(bigint,bigint,bigint,bigint)'::regprocedure);
  v_def := pg_temp.parche(v_def,
$a$                 AND si.created_at >= f.armado_at
$a$,
$a$                 -- #1773: estrictamente después; el armado lleva clock_timestamp().
                 AND si.created_at > f.armado_at
$a$,
    1, '_combo_estado (el rechazo posterior al armado)');
  PERFORM pg_temp.ejecutar(v_def, '_combo_estado');
END
$combos$;

-- =========================================================================
-- 2 · El helper de lotes de la edición: sólo lo que la edición empeoró.
-- =========================================================================
CREATE FUNCTION public._bloques_heredan_lotes_devueltos(
  p_sucursal_id bigint,
  p_promos bigint[],
  p_ajuste_max bigint,
  p_lotes_antes jsonb,
  p_bolsas_antes jsonb
)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_prod   RECORD;
  v_falta  INT;
  v_fardos JSONB;
  v_bloque RECORD;
  v_el     JSONB;
  v_nuevos JSONB;
  v_pend   INT;
  v_toma   INT;
BEGIN
  -- LOTE-A al editar (tanda 6 bis de #1603). La edición devuelve las líneas a la bolsa y
  -- _rehacer_huella_lineas, al final, pasa a su lote lo que la cantidad nueva no cubre. Si
  -- en el medio un bloque de la barra (los de id mayor que p_ajuste_max de estas promos,
  -- que el llamador tiene tomadas) se comió esas unidades de la bolsa, el rehacer subió el
  -- lote sin contrapartida y la bolsa quedó negativa. Lo que falta sale de lo que el rehacer
  -- le devolvió a cada lote (p_lotes_antes: los contadores de antes del rehacer), en el
  -- orden de los lotes, y lo hereda la parte {"lote_id": null} de esos bloques, en el orden
  -- en que se cerraron: el lote no sube y el bloque dice de qué lote salió, como el fardo
  -- que se abre en una barra y se cierra en otra (_barra_mover_neto). El stock y el ledger
  -- no se mueven.
  -- #1773: falta sólo lo que la edición empeoró. p_bolsas_antes es la bolsa de cada
  -- producto de las líneas del pedido antes de devolverlas: una bolsa que ya venía negativa
  -- vuelve a donde estaba, no a 0 (llevarla a 0 dejaba LOTE-A en verde sin arreglar la
  -- causa). Sin dato del producto, como si hubiera estado en 0. Una bolsa que no quedó por
  -- debajo de donde estaba no se toca.
  IF p_lotes_antes IS NULL OR p_lotes_antes = '{}'::jsonb OR COALESCE(cardinality(p_promos), 0) = 0 THEN
    RETURN;
  END IF;

  FOR v_prod IN
    SELECT p.id,
           p.stock - COALESCE((SELECT SUM(l.cantidad_restante) FROM producto_lotes l
                                WHERE l.producto_id = p.id AND l.sucursal_id = p.sucursal_id), 0) AS bolsa
      FROM productos p
     WHERE p.sucursal_id = p_sucursal_id
       AND p.id IN (SELECT pa.producto_id FROM promo_ajustes pa
                     WHERE pa.promocion_id = ANY(p_promos) AND pa.sucursal_id = p_sucursal_id
                       AND pa.id > p_ajuste_max
                       AND pa.lotes_pendientes @> '[{"lote_id": null}]'::jsonb)
     ORDER BY p.id
  LOOP
    v_falta := GREATEST(0, LEAST(COALESCE((p_bolsas_antes->>v_prod.id::TEXT)::INT, 0), 0) - v_prod.bolsa);
    CONTINUE WHEN v_falta <= 0;
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
             'lote_id', l.id, 'cantidad', l.cantidad_restante - (p_lotes_antes->>l.id::TEXT)::INT)
             ORDER BY l.fecha_vencimiento, l.id), '[]'::jsonb)
      INTO v_fardos
      FROM producto_lotes l
     WHERE l.producto_id = v_prod.id AND l.sucursal_id = p_sucursal_id
       AND p_lotes_antes ? l.id::TEXT
       AND l.cantidad_restante > (p_lotes_antes->>l.id::TEXT)::INT;
    CONTINUE WHEN jsonb_array_length(v_fardos) = 0;

    FOR v_bloque IN
      SELECT pa.id, pa.lotes_pendientes
        FROM promo_ajustes pa
       WHERE pa.promocion_id = ANY(p_promos) AND pa.sucursal_id = p_sucursal_id
         AND pa.id > p_ajuste_max AND pa.producto_id = v_prod.id
         AND pa.lotes_pendientes @> '[{"lote_id": null}]'::jsonb
       ORDER BY pa.id
    LOOP
      EXIT WHEN v_falta <= 0;
      v_nuevos := '[]'::jsonb;
      FOR v_el IN
        SELECT a.x FROM jsonb_array_elements(v_bloque.lotes_pendientes) WITH ORDINALITY AS a(x, ord)
         ORDER BY a.ord
      LOOP
        IF v_el->>'lote_id' IS NOT NULL THEN
          v_nuevos := v_nuevos || jsonb_build_array(v_el);
          CONTINUE;
        END IF;
        v_pend := (v_el->>'cantidad')::INT;
        FOR i IN 0 .. jsonb_array_length(v_fardos) - 1 LOOP
          EXIT WHEN v_pend <= 0 OR v_falta <= 0;
          CONTINUE WHEN (v_fardos->i->>'cantidad')::INT <= 0;
          v_toma := LEAST(v_pend, v_falta, (v_fardos->i->>'cantidad')::INT);
          UPDATE producto_lotes
             SET cantidad_restante = cantidad_restante - v_toma
           WHERE id = (v_fardos->i->>'lote_id')::BIGINT AND sucursal_id = p_sucursal_id;
          v_nuevos := v_nuevos || jsonb_build_array(jsonb_build_object(
                        'lote_id', (v_fardos->i->>'lote_id')::BIGINT, 'cantidad', v_toma));
          v_fardos := jsonb_set(v_fardos, ARRAY[i::TEXT, 'cantidad'],
                                to_jsonb((v_fardos->i->>'cantidad')::INT - v_toma));
          v_pend := v_pend - v_toma;
          v_falta := v_falta - v_toma;
        END LOOP;
        IF v_pend > 0 THEN
          v_nuevos := v_nuevos || jsonb_build_array(jsonb_build_object('lote_id', NULL, 'cantidad', v_pend));
        END IF;
      END LOOP;
      -- En el orden en que lo anota el motor: primero la bolsa y después los lotes por
      -- vencimiento (el motor deshace del final al principio), como _barra_mover_neto.
      SELECT CASE WHEN COALESCE(sum((e->>'cantidad')::INT) FILTER (WHERE e->>'lote_id' IS NULL), 0) > 0
                  THEN jsonb_build_array(jsonb_build_object(
                         'lote_id', NULL,
                         'cantidad', sum((e->>'cantidad')::INT) FILTER (WHERE e->>'lote_id' IS NULL)))
                  ELSE '[]'::jsonb END
             || COALESCE((SELECT jsonb_agg(jsonb_build_object('lote_id', x.lote_id, 'cantidad', x.cantidad)
                                           ORDER BY l.fecha_vencimiento, l.id)
                            FROM (SELECT (y->>'lote_id')::BIGINT AS lote_id, sum((y->>'cantidad')::INT) AS cantidad
                                    FROM jsonb_array_elements(v_nuevos) y
                                   WHERE y->>'lote_id' IS NOT NULL
                                   GROUP BY 1) x
                            JOIN producto_lotes l ON l.id = x.lote_id AND l.sucursal_id = p_sucursal_id),
                         '[]'::jsonb)
        INTO v_nuevos
        FROM jsonb_array_elements(v_nuevos) e;
      IF v_nuevos IS DISTINCT FROM v_bloque.lotes_pendientes THEN
        UPDATE promo_ajustes SET lotes_pendientes = v_nuevos WHERE id = v_bloque.id;
      END IF;
    END LOOP;
  END LOOP;
END
$fn$;
REVOKE ALL ON FUNCTION public._bloques_heredan_lotes_devueltos(bigint, bigint[], bigint, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._bloques_heredan_lotes_devueltos(bigint, bigint[], bigint, jsonb, jsonb) TO service_role;
COMMENT ON FUNCTION public._bloques_heredan_lotes_devueltos(bigint, bigint[], bigint, jsonb, jsonb) IS
  'Edición del pedido (tanda 6 bis de #1603, LOTE-A; #1773): el bloque de la barra que la edición cerró desde la bolsa hereda el lote al que _rehacer_huella_lineas devolvió las unidades que ese bloque se comió. Sólo lo que la edición empeoró: la bolsa del contenedor vuelve a donde estaba antes de la edición (p_bolsas_antes), o a 0 si estaba en 0 o más.';

-- =========================================================================
-- actualizar_pedido_items: la bolsa de antes (2) y el texto del tope (3)
-- =========================================================================
DO $edicion$
DECLARE
  v_def text := pg_get_functiondef('public.actualizar_pedido_items(bigint,jsonb,uuid,text,timestamp with time zone)'::regprocedure);
BEGIN
  -- 2 · La variable.
  v_def := pg_temp.parche(v_def,
$a$  v_barra_lotes_antes JSONB := '{}'::jsonb;
$a$,
$a$  v_barra_lotes_antes JSONB := '{}'::jsonb;
  -- #1773: la bolsa de los productos de las líneas antes de devolverlas.
  v_bolsas_antes      JSONB := '{}'::jsonb;
$a$,
    1, 'actualizar_pedido_items (la bolsa de antes, variable)');

  -- 2 · La foto de la bolsa, antes de devolver nada.
  v_def := pg_temp.parche(v_def,
$a$  SELECT public._foto_huella_lineas(array_agg(pi.id)) INTO v_foto
$a$,
$a$  -- #1773: la bolsa de los productos de las líneas antes de devolverlas (los únicos cuya
  -- huella rehace _rehacer_huella_lineas): si ya venía negativa, LOTE-A la deja donde
  -- estaba, no en 0 (_bloques_heredan_lotes_devueltos).
  SELECT COALESCE(jsonb_object_agg(p.id::TEXT,
           p.stock - COALESCE((SELECT SUM(l.cantidad_restante) FROM producto_lotes l
                                WHERE l.producto_id = p.id AND l.sucursal_id = p.sucursal_id), 0)), '{}'::jsonb)
    INTO v_bolsas_antes
    FROM productos p
   WHERE p.sucursal_id = v_sucursal
     AND p.id IN (SELECT pi.producto_id FROM pedido_items pi
                   WHERE pi.pedido_id = p_pedido_id AND pi.sucursal_id = v_sucursal);
  SELECT public._foto_huella_lineas(array_agg(pi.id)) INTO v_foto
$a$,
    1, 'actualizar_pedido_items (la bolsa de antes, foto)');

  -- 2 · El helper con la bolsa de antes.
  v_def := pg_temp.parche(v_def,
$a$  PERFORM public._bloques_heredan_lotes_devueltos(v_sucursal, v_barra_promos, v_barra_ajuste_max,
                                                  v_barra_lotes_antes);
$a$,
$a$  PERFORM public._bloques_heredan_lotes_devueltos(v_sucursal, v_barra_promos, v_barra_ajuste_max,
                                                  v_barra_lotes_antes, v_bolsas_antes);
$a$,
    1, 'actualizar_pedido_items (la bolsa de antes, el helper)');

  -- 3 · El texto del tope de la cadena.
  v_def := pg_temp.parche(v_def,
$a$      SELECT string_agg(format('el regalo «%s» × %s vale más, a precio de lista, que lo que da la promo «%s» ahora («%s» × %s)',
                               COALESCE(pr.nombre, 'cambiado'), trim_scale(t.cantidad_final),
                               COALESCE(pm.nombre, 'del pedido'), COALESCE(rg.nombre, 'su regalo'),
                               trim_scale((e->>'cantidad')::NUMERIC)),
$a$,
$a$      -- #1773: el regalo con el que mide es el que daba la promo cuando se armó el pedido
      -- (_regalo_de_la_promo), no el de hoy: el texto no dice «ahora».
      SELECT string_agg(format('el regalo «%s» × %s vale más, a precio de lista, que «%s» × %s, lo que da la promo «%s» con el regalo que tenía cuando se armó el pedido',
                               COALESCE(pr.nombre, 'cambiado'), trim_scale(t.cantidad_final),
                               COALESCE(rg.nombre, 'su regalo'), trim_scale((e->>'cantidad')::NUMERIC),
                               COALESCE(pm.nombre, 'del pedido')),
$a$,
    1, 'actualizar_pedido_items (el texto del tope)');

  PERFORM pg_temp.ejecutar(v_def, 'actualizar_pedido_items');
END
$edicion$;

DROP FUNCTION public._bloques_heredan_lotes_devueltos(bigint, bigint[], bigint, jsonb);

-- =========================================================================
-- 4 · El precio del regalo de cuando nació el pedido, aunque el producto se haya borrado.
-- =========================================================================
DO $regalo$
DECLARE
  v_def text := pg_get_functiondef('public._regalo_de_la_promo(bigint,bigint,bigint,uuid,bigint,numeric)'::regprocedure);
BEGIN
  v_def := pg_temp.parche(v_def,
$a$     WHERE a.tabla = 'productos' AND a.registro_id = producto_id::text AND a.accion = 'UPDATE'
$a$,
$a$     -- #1773: también la fila del borrado (trae la fila entera): un regalo que se borró
     -- después del alta vale lo que valía al borrarse si ningún UPDATE posterior al alta
     -- cambió su precio. Sin eso el precio era NULL y el tope de valor daba 0.
     WHERE a.tabla = 'productos' AND a.registro_id = producto_id::text AND a.accion IN ('UPDATE', 'DELETE')
$a$,
    1, '_regalo_de_la_promo (el precio del regalo borrado)');
  PERFORM pg_temp.ejecutar(v_def, '_regalo_de_la_promo');
END
$regalo$;

-- ---------------------------------------------------------------------------
-- Poscondiciones: los cuerpos son los del repo, el helper viejo no existe, y los
-- permisos, el definer y el search_path son los de antes.
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  r record;
  x record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public._combo_estado(bigint,bigint,bigint,bigint)', 'b8c16a61269a1fcc232ae9e1cf27112a',
     '{postgres=X/postgres,service_role=X/postgres}', false),
    ('public._guardar_combos_pedido(bigint,bigint)', 'de3f482d3587cb58d84ce448fae3c268',
     '{postgres=X/postgres,service_role=X/postgres}', false),
    ('public._bloques_heredan_lotes_devueltos(bigint,bigint[],bigint,jsonb,jsonb)', 'eae3843ac4b9e17bb96bca3fd0ae6ab6',
     '{postgres=X/postgres,service_role=X/postgres}', false),
    ('public.actualizar_pedido_items(bigint,jsonb,uuid,text,timestamp with time zone)', '4e9a25462f32a9457296c2fc0b00d392',
     '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}', true),
    ('public._regalo_de_la_promo(bigint,bigint,bigint,uuid,bigint,numeric)', 'fc757b4860bcc6cebd894c89e308ce47',
     '{postgres=X/postgres,service_role=X/postgres}', false)
  ) AS t(f, h, acl, def) LOOP
    SELECT md5(prosrc) AS h, proacl::text AS a, prosecdef AS def, proconfig::text AS cfg INTO x
      FROM pg_proc WHERE oid = r.f::regprocedure;
    IF x.h IS DISTINCT FROM r.h OR x.a IS DISTINCT FROM r.acl OR x.def IS DISTINCT FROM r.def
       OR x.cfg IS DISTINCT FROM '{"search_path=public, pg_temp"}' THEN
      RAISE EXCEPTION 'mig NNN · % no quedó como en el repo (md5 %, acl %, definer %, config %)', r.f, x.h, x.a, x.def, x.cfg;
    END IF;
  END LOOP;
  IF to_regprocedure('public._bloques_heredan_lotes_devueltos(bigint,bigint[],bigint,jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · el helper de 4 parámetros sigue vivo';
  END IF;
  IF has_function_privilege('anon', 'public.actualizar_pedido_items(bigint,jsonb,uuid,text,timestamp with time zone)', 'EXECUTE') THEN
    RAISE EXCEPTION 'mig NNN · actualizar_pedido_items quedó alcanzable con la anon key';
  END IF;
END
$post$;

COMMIT;
