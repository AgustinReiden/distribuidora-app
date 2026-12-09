-- =========================================================================
-- 584 · CHECKS DE LIQUIDACIONES Y FALTANTES: LO QUE LIQ-A..C Y FALT-A..C NO VEÍAN
--       (#1693, parte de #1690)
--
-- Se aplica en LF, en una sola transacción. Ensayo: scripts/test-checks-liquidaciones-faltantes-1693.sql
-- (sin esta migración falla en el caso 0, porque los ids no existen; con ella, ENSAYO OK).
--
-- QUÉ PASABA (la revisión adversarial de la T1 de la ola 3, PR #1692)
--   Los seis checks de la 548 cubren lo que pedían #1392 y #1426, pero dejaban huecos. Ninguno aparece
--   hoy en producción (medido el 08/12: no hay liquidaciones ni faltantes, y los únicos movimientos del
--   personal son 13 de mercadería, sin liquidación ni rendición) y ninguno es un defecto de la app: son
--   huecos de la auditoría.
--
-- QUÉ CAMBIA
--   1 · rendiciones_control.total_pagos_personal_confirmado (columna nueva): el cierre guarda en la foto
--       el total de los pagos al personal de la rendición (tipo 'pago', como total_pagos_personal), y
--       reabrirla la borra, igual que total_entregado_confirmado. Las cerradas antes de esta migración
--       quedan en NULL: no tienen foto de los pagos y LIQ-F no las mira. Sin backfill: hoy no hay
--       pagos al personal en producción (los 13 movimientos son de mercadería, sin rendición).
--   2 · auditoria_integridad(), seis checks nuevos, todos 'high':
--       LIQ-D  · un movimiento de una liquidación anulada sin su compensación (el espejo: mismo empleado,
--                mismo tipo, monto en negativo). anular_liquidacion no compensa el pago de una
--                rendición cerrada (lo saltea con control_rendicion_cerrado): no cuenta el movimiento
--                de una rendición que ya estaba cerrada al anular: hoy cerrada (confirmada, resuelta o
--                en disconformidad) desde antes de la anulación (controlada_at o disconformidad_at), o
--                reabierta después de la anulación. Límite conocido: una que se cerró después de anular
--                y se reabrió también después cae en la segunda rama (rendicion_reaperturas no guarda
--                desde cuándo estaba cerrada); la que se cerró después y sigue cerrada sí se ve.
--       LIQ-E  · una liquidación (vigente o anulada) cuyos conceptos no cruzan con sus líneas: la
--                comisión es la suma de las líneas iniciales y el ajuste la de las demás, al centavo
--                (como las escribe liquidar_empleado; un concepto en 0 no tiene fila).
--       LIQ-F  · una rendición cerrada (confirmada o resuelta) cuyos pagos al personal de hoy no suman
--                lo de su foto: un pago borrado, cambiado de monto o movido de rendición después del
--                cierre. LIQ-C sólo ve los creados después.
--       FALT-D · una línea de faltante viva cuya rendición no está resuelta.
--       FALT-E · una compensación de un faltante que no es su espejo: otro tipo, otro empleado, otro
--                monto, otra rendición, o que compensa a una compensación (el molde es ROT-C).
--       FALT-F · la línea de un robo o pérdida cuyo gasto no es del rubro «Faltantes de caja»
--                (gasto_rubros.clave = 'faltantes_caja').
--
-- LO QUE NO CAMBIA: Rend-B1 (#1554). La casilla de #1693 («marcar_rendicion_controlada sobre una
-- confirmada corre controlada_at y esconde de LIQ-C un pago cargado entre el cierre y el re-marcado»)
-- ya no tiene a quién mirar: la 562 eliminó marcar_rendicion_controlada (Rend-B1: «se elimina»).
-- Hoy sólo confirmar_rendicion escribe controlada_at, y rechaza una rendición ya confirmada.
--
-- PREMISAS: md5(prosrc) de auditoria_integridad(), _rendicion_tomar_foto(bigint) y
-- rendicion_control_foto() (los de prod el 08/12), cada ancla una sola vez, y que los ids nuevos no
-- existan. (El rubro faltantes_caja no es premisa: sin él, FALT-F cuenta toda línea de robo o pérdida.) Reaplicarla aborta en la premisa.
-- LOCKS: ALTER TABLE rendiciones_control ADD COLUMN (sin default, con un CHECK que valida filas en NULL:
-- ACCESS EXCLUSIVE un instante, con lock_timeout) y CREATE OR REPLACE FUNCTION.
-- GRANTS: authenticated lee rendiciones_control por tabla (SELECT de tabla, sin columnas sueltas): la
-- columna nueva se ve como las demás. Nadie la escribe por REST.
-- EMBEDS DE POSTGREST: no hay FK nuevas.
-- Revertir: las tres funciones al cuerpo de antes y DROP COLUMN.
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
    ('public.auditoria_integridad()',            '4a3e75806f4f09de4c6a6d757ecb8c7e'),
    ('public._rendicion_tomar_foto(bigint)',     'df2daea139807f5fca7278380edd7f8b'),
    ('public.rendicion_control_foto()',          '252e079f08afaa20f6ecd1a15412ce4b')
  ) AS t(f, h)
  LOOP
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure(r.f);
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig 584 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.auditoria_integridad()'::regprocedure)
     ~ '''(LIQ-D|LIQ-E|LIQ-F|FALT-D|FALT-E|FALT-F)''' THEN
    RAISE EXCEPTION 'mig 584 · auditoria_integridad() ya tiene uno de los ids nuevos';
  END IF;
END
$premisas$;

CREATE OR REPLACE FUNCTION pg_temp.lf_parche(p_def text, p_viejo text, p_nuevo text, p_veces int)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n int := (length(p_def) - length(replace(p_def, p_viejo, ''))) / length(p_viejo);
BEGIN
  IF n <> p_veces THEN
    RAISE EXCEPTION 'mig 584 · un ancla aparece % veces (esperaba %): %', n, p_veces, left(p_viejo, 120);
  END IF;
  RETURN replace(p_def, p_viejo, p_nuevo);
END
$f$;

-- -------------------------------------------------------------------------
-- 1 · La foto del cierre guarda los pagos al personal
-- -------------------------------------------------------------------------
ALTER TABLE public.rendiciones_control
  ADD COLUMN total_pagos_personal_confirmado numeric
    CONSTRAINT rendiciones_control_pagos_personal_confirmado_finito
    CHECK (total_pagos_personal_confirmado <> 'NaN'
           AND total_pagos_personal_confirmado <> 'Infinity'
           AND total_pagos_personal_confirmado <> '-Infinity');

COMMENT ON COLUMN public.rendiciones_control.total_pagos_personal_confirmado IS
  'Foto del cierre (#1693): la suma de los movimientos tipo pago de la rendición (como total_pagos_personal) al cerrarla. NULL si está abierta o si se cerró antes de la 584. La mira LIQ-F.';

DO $foto$
DECLARE
  v_def text := pg_get_functiondef('public._rendicion_tomar_foto(bigint)'::regprocedure);
BEGIN
  v_def := pg_temp.lf_parche(v_def,
$a$     SET total_entregado_confirmado  = COALESCE(e.tot_entregado, 0),
         cantidad_pedidos_confirmada = COALESCE(e.cant, 0)
$a$,
$a$     SET total_entregado_confirmado  = COALESCE(e.tot_entregado, 0),
         cantidad_pedidos_confirmada = COALESCE(e.cant, 0),
         -- #1693 (mig 584): los pagos al personal de la rendición, para LIQ-F.
         total_pagos_personal_confirmado = (SELECT COALESCE(sum(m.monto), 0)
                                              FROM empleado_movimientos m
                                             WHERE m.rendicion_transportista_id = r.transportista_id
                                               AND m.rendicion_fecha = r.fecha
                                               AND m.rendicion_sucursal_id = r.sucursal_id
                                               AND m.tipo = 'pago')
$a$, 1);
  EXECUTE v_def;
END
$foto$;

DO $trigger$
DECLARE
  v_def text := pg_get_functiondef('public.rendicion_control_foto()'::regprocedure);
BEGIN
  v_def := pg_temp.lf_parche(v_def,
$a$       SET total_entregado_confirmado = NULL,
           cantidad_pedidos_confirmada = NULL
$a$,
$a$       SET total_entregado_confirmado = NULL,
           cantidad_pedidos_confirmada = NULL,
           total_pagos_personal_confirmado = NULL
$a$, 1);
  EXECUTE v_def;
END
$trigger$;

-- -------------------------------------------------------------------------
-- 2 · auditoria_integridad(): LIQ-D, LIQ-E, LIQ-F, FALT-D, FALT-E y FALT-F
-- -------------------------------------------------------------------------
DO $integridad$
DECLARE
  v_def   text := pg_get_functiondef('public.auditoria_integridad()'::regprocedure);
  v_ancla text := $a$
  )
  SELECT jsonb_agg(
    jsonb_build_object('id',id,'severidad',severidad,'descripcion',descripcion,'violaciones',viol,'ok',(viol=0))$a$;
BEGIN
  v_def := pg_temp.lf_parche(v_def, v_ancla, $n$,
    -- #1693 · anular una liquidación compensa cada movimiento suyo con su espejo, salvo el pago de
    -- una rendición cerrada, que anular_liquidacion saltea (control_rendicion_cerrado). Esa rendición
    -- estaba cerrada al anular: hoy cerrada y desde antes de la anulación, o reabierta después de la
    -- anulación (rendicion_reaperturas). Una que se cerró después de anular no excusa el pago.
    ('LIQ-D','high','movimientos de una liquidación anulada sin su compensación, fuera del pago de una rendición cerrada (#1693)',
      (SELECT count(*) FROM empleado_movimientos m
         JOIN empleado_liquidaciones l ON l.id = m.liquidacion_id
        WHERE l.anulada_at IS NOT NULL
          AND m.revierte_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM empleado_movimientos r
                           WHERE r.revierte_id = m.id AND r.tipo = m.tipo AND r.empleado_id = m.empleado_id
                             AND r.monto = -m.monto)
          AND NOT (m.rendicion_fecha IS NOT NULL
                   AND (EXISTS (SELECT 1 FROM rendiciones_control rc
                                 WHERE rc.transportista_id = m.rendicion_transportista_id
                                   AND rc.fecha = m.rendicion_fecha AND rc.sucursal_id = m.rendicion_sucursal_id
                                   AND rc.estado IN ('confirmada', 'resuelta', 'disconformidad')
                                   AND LEAST(rc.controlada_at, rc.disconformidad_at) <= l.anulada_at)
                        OR EXISTS (SELECT 1 FROM rendicion_reaperturas ra
                                    WHERE ra.transportista_id = m.rendicion_transportista_id
                                      AND ra.fecha = m.rendicion_fecha AND ra.sucursal_id = m.rendicion_sucursal_id
                                      AND ra.reabierta_at > l.anulada_at))))),
    -- #1693 · liquidar_empleado escribe la comisión como la suma de las líneas iniciales y el ajuste
    -- como la de las demás, al centavo; un concepto en 0 no tiene fila. Las líneas de una anulada
    -- quedan (vigente = false), así que el cruce vale para todas.
    ('LIQ-E','high','liquidaciones cuyos conceptos de comisión y de ajuste no son la suma de sus líneas (#1693)',
      (SELECT count(*) FROM empleado_liquidaciones l
         LEFT JOIN (SELECT c.liquidacion_id,
                           sum(c.monto) FILTER (WHERE c.concepto = 'comision') AS com,
                           sum(c.monto) FILTER (WHERE c.concepto = 'ajuste_comision') AS aju
                      FROM empleado_liquidacion_conceptos c GROUP BY 1) c ON c.liquidacion_id = l.id
         LEFT JOIN (SELECT x.liquidacion_id,
                           round(sum(x.comision) FILTER (WHERE x.tipo = 'inicial'), 2) AS com,
                           round(sum(x.comision) FILTER (WHERE x.tipo <> 'inicial'), 2) AS aju
                      FROM empleado_liquidacion_lineas x GROUP BY 1) x ON x.liquidacion_id = l.id
        WHERE COALESCE(c.com, 0) <> COALESCE(x.com, 0)
           OR COALESCE(c.aju, 0) <> COALESCE(x.aju, 0))),
    -- #1693 · LIQ-C ve el pago creado después del cierre; éste, el borrado, el cambiado de monto o el
    -- movido de rendición: lo vivo contra la foto del cierre. Sin foto (cerrada antes de la 584) no mira.
    ('LIQ-F','high','rendiciones cerradas cuyos pagos al personal no suman lo de la foto del cierre (#1693)',
      (SELECT count(*) FROM rendiciones_control rc
        WHERE rc.estado IN ('confirmada', 'resuelta')
          AND rc.total_pagos_personal_confirmado IS NOT NULL
          AND rc.total_pagos_personal_confirmado
              <> (SELECT COALESCE(sum(m.monto), 0) FROM empleado_movimientos m
                   WHERE m.rendicion_transportista_id = rc.transportista_id AND m.rendicion_fecha = rc.fecha
                     AND m.rendicion_sucursal_id = rc.sucursal_id AND m.tipo = 'pago'))),
    -- #1693 · las líneas de faltante nacen al resolver y se anulan al deshacer la resolución, en la
    -- misma transacción que el estado: una viva es de una rendición resuelta.
    ('FALT-D','high','líneas de faltante vivas cuya rendición no está resuelta (#1693)',
      (SELECT count(*) FROM rendicion_faltantes f
        WHERE f.anulada_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM rendiciones_control rc
                           WHERE rc.transportista_id = f.rendicion_transportista_id
                             AND rc.fecha = f.rendicion_fecha AND rc.sucursal_id = f.rendicion_sucursal_id
                             AND rc.estado = 'resuelta'))),
    -- #1693 · la compensación de un faltante (deshacer_resolucion_rendicion) es su espejo: el mismo
    -- tipo, el mismo empleado, el monto en negativo y la misma rendición. El molde es ROT-C.
    ('FALT-E','high','compensaciones de un faltante que no son su espejo: otro tipo, otro empleado, otro monto u otra rendición (#1693)',
      (SELECT count(*) FROM empleado_movimientos rv
         JOIN empleado_movimientos m ON m.id = rv.revierte_id
        WHERE (rv.tipo = 'faltante' OR m.tipo = 'faltante')
          AND (rv.tipo IS DISTINCT FROM m.tipo OR rv.empleado_id <> m.empleado_id OR rv.monto <> -m.monto
               OR rv.rendicion_transportista_id IS DISTINCT FROM m.rendicion_transportista_id
               OR rv.rendicion_fecha IS DISTINCT FROM m.rendicion_fecha
               OR rv.rendicion_sucursal_id IS DISTINCT FROM m.rendicion_sucursal_id
               OR m.revierte_id IS NOT NULL))),
    -- #1693 · lo no imputado de una diferencia (robo o pérdida) es un gasto de «Faltantes de caja».
    ('FALT-F','high','líneas de robo o pérdida cuyo gasto no es del rubro «Faltantes de caja» (#1693)',
      (SELECT count(*) FROM rendicion_faltantes f
        WHERE f.causal = 'robo_perdida'
          AND f.gasto_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM gastos gs JOIN gasto_rubros gr ON gr.id = gs.rubro_id
                           WHERE gs.id = f.gasto_id AND gr.clave = 'faltantes_caja')))$n$
    || v_ancla, 1);
  EXECUTE v_def;
END
$integridad$;

-- -------------------------------------------------------------------------
-- 3 · Poscondiciones
-- -------------------------------------------------------------------------
DO $post$
DECLARE
  v_src  text := (SELECT prosrc FROM pg_proc WHERE oid = 'public.auditoria_integridad()'::regprocedure);
  v_foto text := (SELECT prosrc FROM pg_proc WHERE oid = 'public._rendicion_tomar_foto(bigint)'::regprocedure);
  v_trg  text := (SELECT prosrc FROM pg_proc WHERE oid = 'public.rendicion_control_foto()'::regprocedure);
  v_res  jsonb;
BEGIN
  IF (SELECT count(*) FROM regexp_matches(v_src, '\(''(LIQ-D|LIQ-E|LIQ-F|FALT-D|FALT-E|FALT-F)'',''high''', 'g')) <> 6 THEN
    RAISE EXCEPTION 'mig 584 · auditoria_integridad() no tiene los seis checks nuevos, una vez cada uno';
  END IF;
  IF (SELECT count(*) FROM regexp_matches(v_foto, 'total_pagos_personal_confirmado = ', 'g')) <> 1
     OR (SELECT count(*) FROM regexp_matches(v_trg, 'total_pagos_personal_confirmado = NULL', 'g')) <> 1 THEN
    RAISE EXCEPTION 'mig 584 · la foto de los pagos al personal no quedó en _rendicion_tomar_foto o en rendicion_control_foto';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc
                  WHERE oid = 'public.auditoria_integridad()'::regprocedure
                    AND prosecdef AND provolatile = 's'
                    AND 'search_path=public, pg_temp' = ANY(proconfig)) THEN
    RAISE EXCEPTION 'mig 584 · auditoria_integridad() perdió SECURITY DEFINER, STABLE o el search_path terminado en pg_temp';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.auditoria_integridad()', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.auditoria_integridad()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.auditoria_integridad()', 'EXECUTE') THEN
    RAISE EXCEPTION 'mig 584 · los permisos de auditoria_integridad() no son los de antes';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(p.proconfig) c
                  WHERE p.oid = 'public._rendicion_tomar_foto(bigint)'::regprocedure
                    AND p.prosecdef AND c ~ '^search_path=.*pg_temp$')
     OR NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(p.proconfig) c
                     WHERE p.oid = 'public.rendicion_control_foto()'::regprocedure
                       AND p.prosecdef AND c ~ '^search_path=.*pg_temp$') THEN
    RAISE EXCEPTION 'mig 584 · una función de la foto perdió el DEFINER o el search_path con pg_temp';
  END IF;
  IF has_function_privilege('anon', 'public._rendicion_tomar_foto(bigint)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._rendicion_tomar_foto(bigint)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.rendicion_control_foto()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.rendicion_control_foto()', 'EXECUTE') THEN
    RAISE EXCEPTION 'mig 584 · una función de la foto quedó con EXECUTE para anon o authenticated';
  END IF;
  -- Los checks nuevos corren y nacen en verde sobre los datos de hoy.
  v_res := public.auditoria_integridad();
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_res->'checks') e
              WHERE e->>'id' IN ('LIQ-D', 'LIQ-E', 'LIQ-F', 'FALT-D', 'FALT-E', 'FALT-F')
                AND (e->>'violaciones')::bigint <> 0) THEN
    RAISE EXCEPTION 'mig 584 · un check nuevo nace en rojo: %',
      (SELECT jsonb_agg(e) FROM jsonb_array_elements(v_res->'checks') e
        WHERE e->>'id' IN ('LIQ-D', 'LIQ-E', 'LIQ-F', 'FALT-D', 'FALT-E', 'FALT-F')
          AND (e->>'violaciones')::bigint <> 0);
  END IF;
END
$post$;

COMMIT;
