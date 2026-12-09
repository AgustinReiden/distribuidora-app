-- =========================================================================
-- 582 · RENDICIÓN · SACAR UN PEDIDO DE «ENTREGADO» (O VOLVERLO A ENTREGAR) SIN TOCAR LA FECHA DE
--       ENTREGA TAMBIÉN FRENA LA RENDICIÓN CERRADA (#1771, parte de #1522)
--
-- Se aplica en LF, en una sola transacción. Ensayo: scripts/test-rendicion-salida-de-entregado-1771.sql
-- (sin esta migración falla en C1, C2 y C4; con ella, ENSAYO OK).
--
-- QUÉ PASABA
--   · Los dos frenos de un cambio de entrega (#1342 / #1736) —el BEFORE de REST,
--     pedidos_proteger_columnas, y el AFTER de todos los caminos, anular_control_por_cambio_fecha_entrega—
--     miraban, para la entrega vieja: la fecha de entrega en NULL, el cambio de día, la baja a
--     «cancelado» o el cambio de chofer (o de retiro). Un PATCH `estado = 'asignado'` (o 'pendiente',
--     'en_preparacion') que dejaba la fecha de entrega y el chofer como estaban no cumplía ninguna: el
--     pedido dejaba de estar entregado, _rendicion_entregas ya no lo contaba y la rendición cerrada
--     quedaba con su foto (total_entregado_confirmado) distinta de lo vivo, sin reabrirse. Dos boletas
--     de $ 1.000 cerradas en $ 2.000: la foto seguía en $ 2.000 y lo vivo decía $ 1.000.
--   · El espejo, en la entrega nueva: un pedido que no estaba entregado pero ya tenía fecha de entrega
--     (el que quedó así por lo de arriba) volvía a «entregado» sin cambiar la fecha ni el chofer, y
--     entraba en la rendición cerrada sin ningún freno.
--
-- QUÉ CAMBIA (los dos bloques, en las dos funciones; son espejo y cambian juntos)
--   1 · La entrega vieja: salir de «entregado» a CUALQUIER estado frena, no sólo a «cancelado»
--       (`NEW.estado IS DISTINCT FROM 'entregado'`; el bloque ya exige OLD.estado = 'entregado').
--   2 · La entrega nueva: llegar a «entregado» desde otro estado frena aunque la fecha de entrega ya
--       estuviera (`OLD.estado IS DISTINCT FROM 'entregado'`).
--   El freno es el mismo de siempre: en REST, control_rendicion_cerrado con el mensaje temprano; en el
--   AFTER, _rendicion_frenar_cambio_entrega con la rendición tomada y el motivo según su estado.
--
-- LO QUE QUEDA COMO ESTÁ
--   · «Revertir entrega» de la pantalla manda fecha_entrega NULL: ya frenaba.
--   · Lo que la rendición no cuenta (un vale blanco) sigue pasando.
--   · Con la rendición abierta (o sin rendición) nada cambia: el AFTER borra el control abierto, como
--     en cualquier otro cambio de entrega.
--
-- PREMISAS: md5(prosrc) de las dos funciones (las de prod el 08/12, después de la 581) y que cada ancla
-- aparezca una sola vez. Reaplicarla aborta en la premisa.
-- LOCKS: CREATE OR REPLACE FUNCTION sólo toma la fila de pg_proc, con lock_timeout. Ningún orden nuevo.
-- EMBEDS DE POSTGREST: no hay FK nuevas.
-- Revertir: las dos funciones al cuerpo de antes (el de la foto del esquema).
-- =========================================================================

BEGIN;

DO $lf$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
END
$lf$;

SET LOCAL lock_timeout = '5s';

DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.pedidos_proteger_columnas()',                 'e51e96e9a77986ff1614b7299630b8e0'),
    ('public.anular_control_por_cambio_fecha_entrega()',   '12a30b5631a29f50a3755981451640f4')
  ) AS t(f, h)
  LOOP
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure(r.f);
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig 582 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
END
$premisas$;

-- Parche por ancla (el de la 567, la 575 y la 580): cada ancla tiene que aparecer exactamente las veces
-- que se espera.
CREATE OR REPLACE FUNCTION pg_temp.se_parche(p_def text, p_viejo text, p_nuevo text, p_veces int)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n int := (length(p_def) - length(replace(p_def, p_viejo, ''))) / length(p_viejo);
BEGIN
  IF n <> p_veces THEN
    RAISE EXCEPTION 'mig 582 · un ancla aparece % veces (esperaba %): %', n, p_veces, left(p_viejo, 120);
  END IF;
  RETURN replace(p_def, p_viejo, p_nuevo);
END
$f$;

-- -------------------------------------------------------------------------
-- 1 · El AFTER de todos los caminos: anular_control_por_cambio_fecha_entrega
-- -------------------------------------------------------------------------
DO $after$
DECLARE
  v_def text := pg_get_functiondef('public.anular_control_por_cambio_fecha_entrega()'::regprocedure);
BEGIN
  v_def := pg_temp.se_parche(v_def,
$a$       OR (NEW.estado = 'cancelado' AND OLD.estado = 'entregado')
$a$,
$a$       -- #1771 (mig 582): salir de «entregado» a cualquier estado, no sólo a cancelado; un PATCH
       -- estado = 'asignado' que dejaba la fecha y el chofer como estaban sacaba la entrega de una
       -- rendición cerrada sin freno.
       OR NEW.estado IS DISTINCT FROM 'entregado'
$a$, 1);
  v_def := pg_temp.se_parche(v_def,
$a$       OLD.fecha_entrega IS NULL
       OR (OLD.fecha_entrega$a$,
$a$       OLD.fecha_entrega IS NULL
       -- #1771 (mig 582): llegar a «entregado» con la fecha de entrega ya puesta también es una entrega nueva.
       OR OLD.estado IS DISTINCT FROM 'entregado'
       OR (OLD.fecha_entrega$a$, 1);
  EXECUTE v_def;
END
$after$;

-- -------------------------------------------------------------------------
-- 2 · Su espejo de REST: pedidos_proteger_columnas
-- -------------------------------------------------------------------------
DO $proteger$
DECLARE
  v_def text := pg_get_functiondef('public.pedidos_proteger_columnas()'::regprocedure);
BEGIN
  v_def := pg_temp.se_parche(v_def,
$a$            OR (NEW.estado = 'cancelado' AND OLD.estado = 'entregado')
$a$,
$a$            -- #1771 (mig 582): salir de «entregado» a cualquier estado (espejo del AFTER).
            OR NEW.estado IS DISTINCT FROM 'entregado'
$a$, 1);
  v_def := pg_temp.se_parche(v_def,
$a$       AND (OLD.fecha_entrega IS NULL
            OR (OLD.fecha_entrega$a$,
$a$       AND (OLD.fecha_entrega IS NULL
            -- #1771 (mig 582): llegar a «entregado» con la fecha de entrega ya puesta (espejo del AFTER).
            OR OLD.estado IS DISTINCT FROM 'entregado'
            OR (OLD.fecha_entrega$a$, 1);
  EXECUTE v_def;
END
$proteger$;

-- -------------------------------------------------------------------------
-- 3 · Poscondiciones
-- -------------------------------------------------------------------------
DO $post$
DECLARE
  v_after text := (SELECT prosrc FROM pg_proc WHERE oid = 'public.anular_control_por_cambio_fecha_entrega()'::regprocedure);
  v_rest  text := (SELECT prosrc FROM pg_proc WHERE oid = 'public.pedidos_proteger_columnas()'::regprocedure);
BEGIN
  IF v_after ~ 'NEW\.estado = ''cancelado'' AND OLD\.estado = ''entregado'''
     OR v_rest ~ 'NEW\.estado = ''cancelado'' AND OLD\.estado = ''entregado'''
     OR (SELECT count(*) FROM regexp_matches(v_after, 'OR NEW\.estado IS DISTINCT FROM ''entregado''', 'g')) <> 1
     OR (SELECT count(*) FROM regexp_matches(v_after, 'OR OLD\.estado IS DISTINCT FROM ''entregado''', 'g')) <> 1
     OR (SELECT count(*) FROM regexp_matches(v_rest, 'OR NEW\.estado IS DISTINCT FROM ''entregado''', 'g')) <> 1
     OR (SELECT count(*) FROM regexp_matches(v_rest, 'OR OLD\.estado IS DISTINCT FROM ''entregado''', 'g')) <> 1 THEN
    RAISE EXCEPTION 'mig 582 · un parche no quedó';
  END IF;
  -- El AFTER sigue DEFINER y el BEFORE INVOKER (corre como authenticated y lee la RLS), los dos con
  -- el search_path terminado en pg_temp. Una función de trigger no tiene EXECUTE para nadie más.
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.anular_control_por_cambio_fecha_entrega()'::regprocedure)
     OR (SELECT prosecdef FROM pg_proc WHERE oid = 'public.pedidos_proteger_columnas()'::regprocedure)
     OR NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(p.proconfig) c
                     WHERE p.oid = 'public.anular_control_por_cambio_fecha_entrega()'::regprocedure
                       AND c ~ '^search_path=.*pg_temp$')
     OR NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(p.proconfig) c
                     WHERE p.oid = 'public.pedidos_proteger_columnas()'::regprocedure
                       AND c ~ '^search_path=.*pg_temp$') THEN
    RAISE EXCEPTION 'mig 582 · una función cambió de DEFINER/INVOKER o perdió el search_path con pg_temp';
  END IF;
  IF has_function_privilege('anon', 'public.anular_control_por_cambio_fecha_entrega()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.pedidos_proteger_columnas()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.anular_control_por_cambio_fecha_entrega()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.pedidos_proteger_columnas()', 'EXECUTE') THEN
    RAISE EXCEPTION 'mig 582 · una función de trigger quedó con EXECUTE para anon o authenticated';
  END IF;
END
$post$;

COMMIT;
