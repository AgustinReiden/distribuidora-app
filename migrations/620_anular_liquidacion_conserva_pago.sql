-- =========================================================================
-- 620 · ANULAR UNA LIQUIDACIÓN PAGADA PREGUNTA SI LA PLATA YA SE ENTREGÓ (después de la 619)
--
-- Se aplica en LF, en una sola transacción. Ensayo: scripts/test-anular-liquidacion-conserva-pago.sql
-- (sin esta migración falla).
--
-- QUÉ PASABA
--   Anular una liquidación pagada desde la oficina, o desde una rendición todavía abierta, revertía
--   también el pago, sin decirlo: la cuenta quedaba como si el empleado no hubiera cobrado y la propuesta
--   siguiente pedía pagarle otra vez lo mismo. Con la plata ya entregada, eso es pagar dos veces.
--
-- Decisión del dueño (29/12/2026): al anular se pregunta si la plata ya se entregó, con el «sí» marcado. Con
-- el sí el pago queda y la próxima liquidación lo descuenta; si volvió, se revierte como hasta ahora. El
-- pago de una rendición cerrada sigue quedando siempre.
--
-- QUÉ CAMBIA
--   1 · empleado_liquidaciones.pago_conservado (por defecto, no): la anulación dejó el pago sin revertir
--       porque la plata ya se había entregado. La mira LIQ-D. La tabla es sólo de server: sin grants.
--   2 · anular_liquidacion suma p_conservar_pago. Cambia la firma: va con DROP y CREATE (dos firmas que se
--       superponen dan PGRST203). Sin respuesta (NULL, una app de antes) se rechaza si hay un pago por
--       decidir; sin pago, o con el de una rendición cerrada, anula como siempre.
--       Lo demás es el cuerpo de la 552: los locks (empleado, boletas, rendición), las reversas del sueldo,
--       la comisión y el ajuste, y lo que hace con las notas de crédito.
--   3 · auditoria_integridad(), LIQ-D: no cuenta el pago conservado. Sólo el pago, y sólo de una anulada con
--       la marca: un sueldo sin su reversa, o un pago que volvió y la perdió, se siguen viendo.
--
-- LO QUE NO CAMBIA: _liquidacion_json ya descuenta el pago de una liquidación anulada que no tiene reversa, y
-- revertir_movimiento_empleado ya lo deja revertir a mano (#1521), si al final la plata volvió.
--
-- ORDEN: esta migración va antes que la app nueva (sin ella, la app nueva no puede anular ninguna
-- liquidación). La app publicada, con esta base, anula igual las que no tienen un pago por decidir.
--
-- PREMISAS: md5(prosrc) de anular_liquidacion(bigint,text) y de auditoria_integridad().
-- LOCKS: ADD COLUMN con default constante y un CHECK sobre empleado_liquidaciones (pocas filas), con
-- lock_timeout. Dura hasta el COMMIT, con una corrida de auditoria_integridad() adentro: mientras tanto
-- espera Personal.
-- EMBEDS DE POSTGREST: no hay FK nuevas.
--
-- Revertir: DROP de anular_liquidacion(bigint,text,boolean) y el cuerpo de la 552 con sus permisos;
-- auditoria_integridad() al cuerpo de antes; DROP COLUMN (si ya hay pagos conservados, LIQ-D los marca).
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
    ('public.anular_liquidacion(bigint,text)', '4b82927bd1086c7b369dddac50d0a142'),
    ('public.auditoria_integridad()',          '4a8ba92f1d3ff44adbe6246be9a28683')
  ) AS t(f, h)
  LOOP
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure(r.f);
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig 620 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
END
$premisas$;

-- -------------------------------------------------------------------------
-- 1 · La marca
-- -------------------------------------------------------------------------
ALTER TABLE public.empleado_liquidaciones
  ADD COLUMN pago_conservado boolean NOT NULL DEFAULT false
    CONSTRAINT empleado_liquidaciones_pago_conservado_anulada
    CHECK (NOT pago_conservado OR anulada_at IS NOT NULL);

COMMENT ON COLUMN public.empleado_liquidaciones.pago_conservado IS
  'Al anularla se dijo que la plata ya se había entregado: el pago quedó sin revertir y lo descuenta la próxima liquidación. La pone anular_liquidacion y la mira LIQ-D. El pago de una rendición cerrada queda igual, sin esta marca.';

-- -------------------------------------------------------------------------
-- 2 · anular_liquidacion con la respuesta
-- -------------------------------------------------------------------------
DROP FUNCTION public.anular_liquidacion(bigint, text);

CREATE FUNCTION public.anular_liquidacion(p_liquidacion_id bigint, p_motivo text, p_conservar_pago boolean DEFAULT NULL)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_e   empleados%ROWTYPE;
  v_l   empleado_liquidaciones%ROWTYPE;
  v_m   empleado_movimientos%ROWTYPE;
  v_conservado boolean := false;
BEGIN
  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Sólo un admin ve y carga el personal' USING ERRCODE = '42501';
  END IF;
  SELECT e.* INTO v_e FROM empleados e JOIN empleado_liquidaciones l ON l.empleado_id = e.id
   WHERE l.id = p_liquidacion_id FOR UPDATE OF e;
  IF NOT FOUND OR NOT public._empleado_visible(v_e.sucursal_id, v_e.de_las_dos) THEN
    RAISE EXCEPTION 'Esa liquidación no existe o no la podés ver';
  END IF;
  IF v_e.usuario_id = v_uid THEN
    RAISE EXCEPTION 'Tu propia cuenta la maneja otro admin: no podés liquidarte ni registrarte pagos';
  END IF;
  SELECT * INTO v_l FROM empleado_liquidaciones WHERE id = p_liquidacion_id;
  IF v_l.anulada_at IS NOT NULL THEN
    RAISE EXCEPTION 'Esa liquidación ya está anulada';
  END IF;
  IF EXISTS (SELECT 1 FROM empleado_liquidaciones o
              WHERE o.empleado_id = v_l.empleado_id AND o.anulada_at IS NULL AND o.desde > v_l.desde) THEN
    RAISE EXCEPTION 'Sólo se anula la última liquidación de cada empleado';
  END IF;
  IF p_motivo IS NULL OR btrim(p_motivo) = '' THEN
    RAISE EXCEPTION 'Escribí por qué se anula';
  END IF;
  -- m3 (#1392): las comisiones iniciales vuelven a quedar pendientes del usuario
  -- con el que se calcularon, y las toma la ficha que hoy lo tiene. Si ya no es
  -- este empleado (se lo pasaron a otra ficha, o se lo sacaron), esas boletas
  -- quedaban sin dueño o para el otro: se rechaza. Sólo las 'inicial': un
  -- 'ajuste' o una 'linea_nueva' vuelve a la ficha por empleado_id, sea cual sea
  -- su usuario (si no, la liquidación con un ajuste del usuario viejo no se podía
  -- anular nunca, ni las anteriores).
  IF EXISTS (SELECT 1 FROM empleado_liquidacion_lineas l
              WHERE l.liquidacion_id = v_l.id AND l.tipo = 'inicial'
                AND l.usuario_id IS DISTINCT FROM v_e.usuario_id) THEN
    RAISE EXCEPTION 'No se puede anular: el usuario con el que se calcularon sus comisiones ya no es el de este empleado. Volvé a vincularle ese usuario para anularla, o corregí la diferencia con un ajuste';
  END IF;

  -- B16 (N1 de la revisión de la v4): las boletas de la liquidación, antes de
  -- tocar el libro y las notas.
  PERFORM 1 FROM pedidos
   WHERE id IN (SELECT l.pedido_id FROM empleado_liquidacion_lineas l WHERE l.liquidacion_id = v_l.id)
   ORDER BY id
     FOR KEY SHARE;
  FOR v_m IN SELECT * FROM empleado_movimientos WHERE liquidacion_id = v_l.id AND revierte_id IS NULL ORDER BY id LOOP
    IF v_m.rendicion_fecha IS NOT NULL THEN
      PERFORM public._rendicion_bloquear(ARRAY[public._rendicion_clave(v_m.rendicion_transportista_id, v_m.rendicion_fecha,
                                                                       v_m.rendicion_sucursal_id)]);
      CONTINUE WHEN public.control_rendicion_cerrado(v_m.rendicion_transportista_id, v_m.rendicion_sucursal_id,
                                                     v_m.rendicion_fecha);
    END IF;
    -- El pago cuya caja no está cerrada: decide quien anula, que es quien sabe si la plata ya se entregó
    -- (decisión del dueño, 29/12/2026). El que queda lo descuenta la próxima liquidación (_liquidacion_json).
    IF v_m.tipo = 'pago' THEN
      IF p_conservar_pago IS NULL THEN
        RAISE EXCEPTION 'Falta decir si la plata del pago ya se entregó. Actualizá la app si la pantalla no te lo pregunta'
          USING ERRCODE = '22023';
      ELSIF p_conservar_pago THEN
        v_conservado := true;
        CONTINUE;
      END IF;
    END IF;
    INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, observacion, revierte_id, liquidacion_id, creado_por,
                                      rendicion_transportista_id, rendicion_fecha, rendicion_sucursal_id)
    VALUES (v_m.empleado_id, public._tablero_hoy(), v_m.tipo, -v_m.monto, btrim(p_motivo), v_m.id, v_l.id, v_uid,
            v_m.rendicion_transportista_id, v_m.rendicion_fecha, v_m.rendicion_sucursal_id);
  END LOOP;

  UPDATE empleado_liquidacion_lineas SET vigente = false WHERE liquidacion_id = v_l.id;
  -- B16: cada nota de una boleta que deja de estar liquidada queda como si se
  -- hubiera creado con la boleta sin liquidar (la regla de la foto al crear):
  -- la vigente cuyo motivo descuenta, con vendedor, resta (decisión del dueño
  -- del 18/11: «Sí, vuelve a descontar»); la anulada que había quedado congelada
  -- por esta liquidación deja de restar (H2 de la revisión de la v3).
  UPDATE notas_credito_venta n
     SET resta_comision = COALESCE(NOT n.anulada AND mot.descuenta_vendedor AND p.usuario_id IN (SELECT id FROM perfiles), false)
    FROM pedidos p, public.nc_venta_motivos() mot
   WHERE p.id = n.pedido_id
     AND mot.motivo = n.motivo
     AND n.resta_comision IS DISTINCT FROM COALESCE(NOT n.anulada AND mot.descuenta_vendedor AND p.usuario_id IN (SELECT id FROM perfiles), false)
     AND n.pedido_id IN (SELECT l.pedido_id FROM empleado_liquidacion_lineas l WHERE l.liquidacion_id = v_l.id)
     AND NOT EXISTS (SELECT 1 FROM empleado_liquidacion_lineas l
                      WHERE l.pedido_id = n.pedido_id AND l.usuario_id = p.usuario_id AND l.vigente);
  UPDATE empleado_liquidaciones
     SET anulada_at = now(), anulada_por = v_uid, motivo_anulacion = btrim(p_motivo), pago_conservado = v_conservado
   WHERE id = v_l.id;
END
$function$;

COMMENT ON FUNCTION public.anular_liquidacion(bigint, text, boolean) IS
  'Anula la última liquidación del empleado. p_conservar_pago: true, la plata ya se entregó y el pago queda; false, volvió y se revierte; NULL, sólo si no hay un pago por decidir.';

REVOKE ALL ON FUNCTION public.anular_liquidacion(bigint, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.anular_liquidacion(bigint, text, boolean) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 3 · LIQ-D no cuenta el pago conservado
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.cp_parche(p_def text, p_viejo text, p_nuevo text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n int := (length(p_def) - length(replace(p_def, p_viejo, ''))) / length(p_viejo);
BEGIN
  IF n <> 1 THEN
    RAISE EXCEPTION 'mig 620 · un ancla aparece % veces (esperaba 1): %', n, left(p_viejo, 120);
  END IF;
  RETURN replace(p_def, p_viejo, p_nuevo);
END
$f$;

DO $integridad$
DECLARE
  v_def text := pg_get_functiondef('public.auditoria_integridad()'::regprocedure);
BEGIN
  v_def := pg_temp.cp_parche(v_def,
    'movimientos de una liquidación anulada sin su compensación, fuera del pago de una rendición cerrada (#1693)',
    'movimientos de una liquidación anulada sin su compensación, fuera del pago de una rendición cerrada y del que se conservó al anular (#1693)');
  v_def := pg_temp.cp_parche(v_def,
$a$                             AND r.monto = -m.monto)
          AND NOT (m.rendicion_fecha IS NOT NULL
$a$,
$a$                             AND r.monto = -m.monto)
          -- Al anularla se dijo que la plata ya se había entregado: el pago queda.
          AND NOT (m.tipo = 'pago' AND l.pago_conservado)
          AND NOT (m.rendicion_fecha IS NOT NULL
$a$);
  EXECUTE v_def;
END
$integridad$;

-- -------------------------------------------------------------------------
-- 4 · Poscondiciones
-- -------------------------------------------------------------------------
DO $post$
DECLARE
  v_res jsonb;
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'anular_liquidacion') <> 1 THEN
    RAISE EXCEPTION 'mig 620 · quedó más de una anular_liquidacion';
  END IF;
  IF (SELECT count(*) FROM pg_proc
       WHERE oid IN ('public.anular_liquidacion(bigint,text,boolean)'::regprocedure, 'public.auditoria_integridad()'::regprocedure)
         AND prosecdef AND 'search_path=public, pg_temp' = ANY(proconfig)) <> 2 THEN
    RAISE EXCEPTION 'mig 620 · una función perdió SECURITY DEFINER o el search_path terminado en pg_temp';
  END IF;
  -- auditoria_integridad() es sólo del server desde la 602.
  IF EXISTS (SELECT 1 FROM (VALUES ('public.anular_liquidacion(bigint,text,boolean)', true),
                                   ('public.auditoria_integridad()', false)) t(f, autenticado)
              WHERE has_function_privilege('anon', f, 'EXECUTE')
                 OR has_function_privilege('authenticated', f, 'EXECUTE') <> autenticado
                 OR NOT has_function_privilege('service_role', f, 'EXECUTE')) THEN
    RAISE EXCEPTION 'mig 620 · los permisos no son los de antes';
  END IF;
  v_res := public.auditoria_integridad();
  IF (SELECT (e->>'violaciones')::bigint FROM jsonb_array_elements(v_res->'checks') e WHERE e->>'id' = 'LIQ-D') IS DISTINCT FROM 0 THEN
    RAISE EXCEPTION 'mig 620 · LIQ-D no queda en verde: %',
      (SELECT e FROM jsonb_array_elements(v_res->'checks') e WHERE e->>'id' = 'LIQ-D');
  END IF;
END
$post$;

NOTIFY pgrst, 'reload schema';

COMMIT;
