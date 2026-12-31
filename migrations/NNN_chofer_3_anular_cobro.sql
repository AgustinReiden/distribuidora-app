-- =========================================================================
-- NNN · CHOFER 3 de 5: anular un cobro del reparto completo
--
-- Va después de la chofer 2. Se aplica en LF. Ensayo: scripts/test-chofer-parada.sql.
--
-- Hoy un cobro mal cargado se deshace borrando un pago por vez: el de la boleta, el de la vieja, lo que quedó a favor
-- (que si ya pagó otra boleta no se puede borrar) y la transferencia, que sigue «a verificar» sin ningún pago.
--
-- anular_cobro(p_cobro_id, p_motivo), sólo un administrador (decisión del dueño, 30/12): todos los pagos de ese
-- pagos.cobro_id y los pedazos que salieron de ellos, con su redondeo. Las boletas vuelven a deber. Queda en
-- cobros_anulados quién, cuánto, por qué y cómo estaba.
--
-- NO anula nada, ni una parte, si:
--   · un pago está en una caja cerrada (confirmada, resuelta o en disconformidad): se reabre antes, como para borrar un pago;
--   · su transferencia ya se marcó «Entró» o «No entró»: la plata está en el banco, o ya se decidió quién la debe.
--
-- Y lo que una salvedad le había recortado a ese cobro se olvida (salvedades_items.cobro_recortado): si no, al anular
-- después esa salvedad volvía la plata de un cobro que ya no existe.
--
-- ORDEN DE LOCKS: las salvedades que lo recortaron por id (anular_salvedad toma la suya antes que la boleta) → la caja
-- de cada pago (compartida, esperando) → boletas por id → rutas por id → transferencias por id → pagos por id. Con los
-- pagos tomados se vuelve a mirar: si uno pasó a una boleta que no se tomó, 40001 y el reintento lo ve.
--
-- Revertir: DROP de las funciones y sacar COBRO-ANULADO de auditoria_integridad(). Lo anulado no vuelve.
-- =========================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $lf$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
  IF to_regclass('public.cobros_anulados') IS NULL THEN
    RAISE EXCEPTION 'mig NNN chofer 3 · falta la chofer 2';
  END IF;
  IF position('COBRO-ANULADO' IN (SELECT prosrc FROM pg_proc WHERE oid = 'public.auditoria_integridad()'::regprocedure)) > 0 THEN
    RAISE EXCEPTION 'mig NNN chofer 3 · auditoria_integridad() ya tiene COBRO-ANULADO';
  END IF;
END
$lf$;

-- ---------------------------------------------------------------------------
-- 1 · De qué está hecho un cobro.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._cobro_recortes(p_cobro_id bigint, p_sucursal_id bigint)
RETURNS TABLE(salvedad_id bigint, pago_id bigint, recorte jsonb)
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Lo que las salvedades vivas le recortaron (el cobro_id va en el recorte o, en los que ya se repusieron, en sus marcas).
  SELECT s.id, (x->>'pago_id')::bigint, x
    FROM public.salvedades_items s
    CROSS JOIN LATERAL jsonb_array_elements(s.cobro_recortado) x
   WHERE s.sucursal_id = p_sucursal_id AND s.cobro_recortado IS NOT NULL AND s.estado_resolucion <> 'anulada'
     AND COALESCE(x->>'cobro_id', x->'marcas'->>'cobro_id')::bigint = p_cobro_id;
$function$;
REVOKE ALL ON FUNCTION public._cobro_recortes(bigint, bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._cobro_pagos(p_cobro_id bigint, p_sucursal_id bigint)
RETURNS bigint[]
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Los pagos vivos del cobro y los pedazos que salieron de ellos (lo que quedó a favor y ya pagó otra boleta), que no
  -- llevan su número: se siguen por la raíz, también la que una salvedad borró entera.
  WITH suyos AS (
    SELECT p.id::bigint AS id FROM public.pagos p WHERE p.cobro_id = p_cobro_id AND p.sucursal_id = p_sucursal_id
  ), raices AS (
    SELECT id FROM suyos UNION SELECT r.pago_id FROM public._cobro_recortes(p_cobro_id, p_sucursal_id) r
  )
  SELECT COALESCE(array_agg(x.id ORDER BY x.id), '{}')
    FROM (SELECT id FROM suyos
          UNION
          SELECT p.id FROM public.pagos p WHERE p.pago_origen_id IN (SELECT id FROM raices) AND p.sucursal_id = p_sucursal_id) x;
$function$;
REVOKE ALL ON FUNCTION public._cobro_pagos(bigint, bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._cobro_transferencias(p_cobro_id bigint, p_sucursal_id bigint)
RETURNS bigint[]
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Por sus pagos, vivos o recortados; por los que un «No entró» borró (también si después apareció la plata: los que
  -- volvieron no llevan el número del cobro); y la que nació con el cobro y se quedó sin pagos (la edición del pedido
  -- los bajó), por la misma transacción.
  WITH pg AS (
    SELECT p.id, p.pago_origen_id, p.created_at, p.cliente_id FROM public.pagos p WHERE p.cobro_id = p_cobro_id AND p.sucursal_id = p_sucursal_id
  ), ids AS (
    SELECT id::bigint AS id FROM pg UNION SELECT pago_origen_id FROM pg WHERE pago_origen_id IS NOT NULL
    UNION SELECT r.pago_id FROM public._cobro_recortes(p_cobro_id, p_sucursal_id) r
  )
  SELECT COALESCE(array_agg(t.id ORDER BY t.id), '{}')
    FROM public.transferencias_verificacion t
   WHERE t.sucursal_id = p_sucursal_id
     AND (t.id IN (SELECT tp.transferencia_id FROM public.transferencia_pagos tp WHERE tp.pago_id IN (SELECT id FROM ids))
          OR EXISTS (SELECT 1 FROM pg WHERE pg.created_at = t.created_at AND pg.cliente_id = t.cliente_id)
          OR (t.pagos_anulados IS NOT NULL
              AND EXISTS (SELECT 1 FROM jsonb_array_elements(t.pagos_anulados) x WHERE (x->>'cobro_id')::bigint = p_cobro_id)));
$function$;
REVOKE ALL ON FUNCTION public._cobro_transferencias(bigint, bigint) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2 · Anular, con las boletas (p_tomadas) y las salvedades (p_salvedades) ya tomadas. La usan anular_cobro y las
--     correcciones de una parada (la chofer 4).
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._cobro_anular(p_cobro_id bigint, p_sucursal_id bigint, p_motivo text, p_tomadas bigint[], p_salvedades bigint[])
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_transf   bigint[] := public._cobro_transferencias(p_cobro_id, p_sucursal_id);
  v_pagos    bigint[];
  v_boletas  bigint[];
  v_foto     jsonb;
  v_ftransf  jsonb;
  v_recortes jsonb;
  v_monto    numeric;
  v_cliente  bigint;
  v_estado   text;
  v_dia      date;
BEGIN
  -- El orden de marcar_transferencia: la transferencia antes que sus pagos.
  PERFORM 1 FROM transferencias_verificacion t WHERE t.id = ANY (v_transf) ORDER BY t.id FOR UPDATE;
  PERFORM 1 FROM pagos p WHERE p.id = ANY (public._cobro_pagos(p_cobro_id, p_sucursal_id)) ORDER BY p.id FOR UPDATE;
  -- Con todo tomado se vuelve a mirar: una venta nueva pudo usar en el medio lo que había quedado a favor.
  v_pagos := public._cobro_pagos(p_cobro_id, p_sucursal_id);
  IF EXISTS (SELECT 1 FROM pagos p WHERE p.id = ANY (v_pagos) AND p.pedido_id IS NOT NULL AND p.pedido_id <> ALL (p_tomadas))
     OR EXISTS (SELECT 1 FROM public._cobro_recortes(p_cobro_id, p_sucursal_id) r WHERE r.salvedad_id <> ALL (p_salvedades))
     OR public._cobro_transferencias(p_cobro_id, p_sucursal_id) IS DISTINCT FROM v_transf THEN
    RAISE EXCEPTION 'El cobro cambió mientras se anulaba: volvé a intentar' USING ERRCODE = '40001';
  END IF;

  SELECT CASE WHEN t.estado = 'entro' THEN 'entro' ELSE 'no_entro' END INTO v_estado
    FROM transferencias_verificacion t WHERE t.id = ANY (v_transf) AND t.estado <> 'a_verificar' ORDER BY t.id LIMIT 1;
  IF v_estado = 'entro' THEN
    RAISE EXCEPTION 'La transferencia de este cobro ya se marcó «Entró»: esa plata está en el banco y el cobro no se anula. Si está mal marcada, primero deshacé el «Entró».'
      USING ERRCODE = '22023';
  ELSIF v_estado IS NOT NULL THEN
    RAISE EXCEPTION 'La transferencia de este cobro ya se marcó «No entró»: el cobro no se anula entero. Si querés anular el efectivo, corregilo desde la boleta.'
      USING ERRCODE = '22023';
  END IF;

  -- La caja de cada pago: la regla de borrar un pago (pagos_guard_anulacion_caja_cerrada), y además la foto de una
  -- rendición cerrada, que puede tener al pago o al que se partió.
  SELECT p.fecha INTO v_dia
    FROM pagos p
   WHERE p.id = ANY (v_pagos)
     AND (NOT public._caja_abierta(COALESCE(p.cobrado_por, p.usuario_id), p_sucursal_id, p.fecha)
          OR EXISTS (SELECT 1 FROM rendicion_pagos_confirmados fo JOIN rendiciones_control rc ON rc.id = fo.rendicion_id
                      WHERE fo.pago_id IN (p.id, p.pago_origen_id, p.pago_padre_id) AND rc.estado IN ('confirmada', 'resuelta')))
   ORDER BY p.fecha, p.id LIMIT 1;
  IF v_dia IS NOT NULL THEN
    RAISE EXCEPTION 'La caja del % de quien cobró está cerrada: para anular este cobro, primero reabrí esa rendición.', to_char(v_dia, 'DD/MM/YYYY')
      USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.id), '[]'::jsonb), COALESCE(sum(p.monto + p.redondeo), 0),
         array_agg(DISTINCT p.pedido_id::bigint) FILTER (WHERE p.pedido_id IS NOT NULL), min(p.cliente_id)
    INTO v_foto, v_monto, v_boletas, v_cliente
    FROM pagos p WHERE p.id = ANY (v_pagos);
  SELECT jsonb_agg(to_jsonb(t) ORDER BY t.id) INTO v_ftransf FROM transferencias_verificacion t WHERE t.id = ANY (v_transf);
  SELECT jsonb_agg(jsonb_build_object('salvedad_id', r.salvedad_id, 'recorte', r.recorte)), COALESCE(v_cliente, min((r.recorte->>'cliente_id')::bigint))
    INTO v_recortes, v_cliente FROM public._cobro_recortes(p_cobro_id, p_sucursal_id) r;

  INSERT INTO cobros_anulados (cobro_id, sucursal_id, cliente_id, monto, motivo, anulado_por, pagos, transferencias, recortes)
  VALUES (p_cobro_id, p_sucursal_id, v_cliente, v_monto, btrim(p_motivo), auth.uid(), v_foto, v_ftransf, v_recortes);

  -- Lo recortado primero: con los pagos borrados ya no se sabría de quién era.
  UPDATE salvedades_items s
     SET cobro_recortado = NULLIF((SELECT COALESCE(jsonb_agg(x), '[]'::jsonb) FROM jsonb_array_elements(s.cobro_recortado) x
                                    WHERE COALESCE(x->>'cobro_id', x->'marcas'->>'cobro_id')::bigint IS DISTINCT FROM p_cobro_id), '[]'::jsonb)
   WHERE s.id IN (SELECT r.salvedad_id FROM public._cobro_recortes(p_cobro_id, p_sucursal_id) r);
  -- Los triggers de pagos recalculan lo pagado de cada boleta y el saldo del cliente. Corre como el dueño: los guards del
  -- borrado por REST no aplican (lo que vigilan ya se miró arriba).
  DELETE FROM pagos p WHERE p.id = ANY (v_pagos);
  -- Una transferencia de otra cosa además de este cobro no se saca: quedaría plata viva sin verificar.
  IF EXISTS (SELECT 1 FROM unnest(v_transf) t(id) CROSS JOIN LATERAL public._transferencia_pagos_vivos(t.id) v) THEN
    RAISE EXCEPTION 'La transferencia de este cobro tiene además otros pagos: anulalos de a uno.' USING ERRCODE = '22023';
  END IF;
  DELETE FROM transferencias_verificacion t WHERE t.id = ANY (v_transf);

  RETURN jsonb_build_object(
    'success', true, 'cobro_id', p_cobro_id, 'ya_anulado', false, 'monto', v_monto,
    'boletas', (SELECT COALESCE(jsonb_agg(jsonb_build_object('pedido_id', pd.id, 'debe', GREATEST(pd.total - COALESCE(pd.monto_pagado, 0), 0)) ORDER BY pd.id), '[]'::jsonb)
                  FROM pedidos pd WHERE pd.id = ANY (v_boletas)));
END
$function$;
COMMENT ON FUNCTION public._cobro_anular(bigint, bigint, text, bigint[], bigint[]) IS
  'Anula un cobro del reparto entero: sus pagos, los pedazos que salieron de ellos, su transferencia sin verificar y lo que las salvedades le recortaron. Con las boletas y las salvedades ya tomadas; si algo se movió, 40001.';
REVOKE ALL ON FUNCTION public._cobro_anular(bigint, bigint, text, bigint[], bigint[]) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.anular_cobro(p_cobro_id bigint, p_motivo text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_suc        bigint := public.current_sucursal_id();
  v_salvedades bigint[];
  v_boletas    bigint[];
  v_clave      bigint;
  v_ya         jsonb;
BEGIN
  IF v_suc IS NULL OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Anular un cobro completo es sólo de un administrador' USING ERRCODE = '42501';
  END IF;
  IF length(btrim(COALESCE(p_motivo, ''))) < 3 THEN
    RAISE EXCEPTION 'Escribí por qué se anula el cobro' USING ERRCODE = '22023';
  END IF;

  v_salvedades := ARRAY(SELECT s.id FROM salvedades_items s
                         WHERE s.id IN (SELECT r.salvedad_id FROM public._cobro_recortes(p_cobro_id, v_suc) r) ORDER BY s.id FOR UPDATE);
  FOR v_clave IN
    SELECT DISTINCT public._rendicion_clave(COALESCE(p.cobrado_por, p.usuario_id), p.fecha, v_suc)
      FROM pagos p WHERE p.id = ANY (public._cobro_pagos(p_cobro_id, v_suc)) AND COALESCE(p.cobrado_por, p.usuario_id) IS NOT NULL ORDER BY 1
  LOOP
    PERFORM pg_advisory_xact_lock_shared(v_clave);
  END LOOP;
  v_boletas := ARRAY(SELECT pd.id FROM pedidos pd
                      WHERE pd.id IN (SELECT p.pedido_id FROM pagos p WHERE p.id = ANY (public._cobro_pagos(p_cobro_id, v_suc))) ORDER BY pd.id FOR UPDATE);
  PERFORM 1 FROM recorridos r
   WHERE r.id IN (SELECT rp.recorrido_id FROM recorrido_pedidos rp WHERE rp.pedido_id = ANY (v_boletas)) ORDER BY r.id FOR NO KEY UPDATE;

  -- Con las boletas tomadas: otro administrador lo pudo anular mientras se esperaba.
  SELECT jsonb_build_object('success', true, 'cobro_id', a.cobro_id, 'ya_anulado', true, 'monto', a.monto, 'motivo', a.motivo, 'anulado_at', a.anulado_at)
    INTO v_ya FROM cobros_anulados a WHERE a.cobro_id = p_cobro_id AND a.sucursal_id = v_suc;
  IF v_ya IS NOT NULL THEN
    RETURN v_ya;
  END IF;
  IF cardinality(public._cobro_pagos(p_cobro_id, v_suc)) = 0 AND NOT EXISTS (SELECT 1 FROM public._cobro_recortes(p_cobro_id, v_suc))
     AND cardinality(public._cobro_transferencias(p_cobro_id, v_suc)) = 0 THEN
    RAISE EXCEPTION 'No hay ningún cobro con ese número en esta sucursal, o ya no queda nada de él' USING ERRCODE = 'P0002';
  END IF;
  RETURN public._cobro_anular(p_cobro_id, v_suc, p_motivo, v_boletas, v_salvedades);
END
$function$;
COMMENT ON FUNCTION public.anular_cobro(bigint, text) IS
  'Anula un cobro del reparto completo, con su motivo. Sólo admin. Se rechaza entero con la caja cerrada o si su transferencia ya se marcó. Repetirlo contesta ya_anulado.';
REVOKE ALL ON FUNCTION public.anular_cobro(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.anular_cobro(bigint, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3 · auditoria_integridad(): un cobro anulado no tiene plata viva.
-- ---------------------------------------------------------------------------
DO $integridad$
DECLARE
  v_def   text := pg_get_functiondef('public.auditoria_integridad()'::regprocedure);
  v_ancla text := $a$
  )
  SELECT jsonb_agg(
    jsonb_build_object('id',id,'severidad',severidad,'descripcion',descripcion,'violaciones',viol,'ok',(viol=0))$a$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_ancla, ''))) / length(v_ancla) <> 1 THEN
    RAISE EXCEPTION 'mig NNN chofer 3 · auditoria_integridad() no tiene el lugar donde va el control nuevo, una sola vez';
  END IF;
  EXECUTE replace(v_def, v_ancla, $n$,
    -- Un camino que reponga un pago de un cobro anulado (como hacía anular_salvedad) le devuelve al cliente plata
    -- que no entró.
    ('COBRO-ANULADO','high','pagos vivos de un cobro del reparto que se anuló entero, o pedazos de ellos',
      (SELECT count(*) FROM pagos p
        WHERE EXISTS (SELECT 1 FROM cobros_anulados a WHERE a.cobro_id = p.cobro_id)
           OR p.pago_origen_id IN (SELECT (x->>'id')::bigint FROM cobros_anulados a CROSS JOIN LATERAL jsonb_array_elements(a.pagos) x)))$n$ || v_ancla);
END
$integridad$;

DO $post$
DECLARE
  v text;
BEGIN
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('_cobro_recortes', '_cobro_pagos', '_cobro_transferencias', '_cobro_anular')
     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN chofer 3 · una función de server quedó al alcance de la app: %', v;
  END IF;
  IF has_function_privilege('anon', 'public.anular_cobro(bigint,text)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.anular_cobro(bigint,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'mig NNN chofer 3 · anular_cobro quedó con otros permisos';
  END IF;
  IF has_function_privilege('authenticated', 'public.auditoria_integridad()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.auditoria_integridad()', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.auditoria_integridad()', 'EXECUTE') THEN
    RAISE EXCEPTION 'mig NNN chofer 3 · auditoria_integridad() cambió de permisos';
  END IF;
  -- Que corra, y que el control nuevo esté una vez.
  IF (SELECT count(*) FROM jsonb_array_elements(public.auditoria_integridad()->'checks') c WHERE c->>'id' = 'COBRO-ANULADO') <> 1 THEN
    RAISE EXCEPTION 'mig NNN chofer 3 · auditoria_integridad() no trae COBRO-ANULADO una vez';
  END IF;
END
$post$;

NOTIFY pgrst, 'reload schema';

COMMIT;
