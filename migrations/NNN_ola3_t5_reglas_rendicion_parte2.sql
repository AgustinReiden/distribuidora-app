-- =========================================================================
-- NNN · T5 (parte 2 de 2) · LAS REGLAS DE LA RENDICIÓN: EL CIERRE, LA RESOLUCIÓN Y LOS GASTOS
-- (ola 3 de #1603, tanda T5 de #1690; puntos de #1554, #1392, #1522 y #1545)
--
-- Se aplica en LF, después de la parte 1 (la pide). Ensayo: scripts/test-ola3-t5-reglas-rendicion.sql.
--
-- Decisiones del dueño que aplica:
--   D7 (26/11) · el admin resuelve también la disconformidad de su propia rendición.
--   D9 (26/11) · el encargado no le carga gastos a su propia rendición, ni a la de otro encargado:
--        los carga un admin. Y (28/11) el admin que repartió sí carga y corrige los de la suya al
--        cerrarla, al resolverla y con «Editar cierre»; desde Gastos, no.
--   «Editar cierre» de una disconformidad (28/11): sólo el admin corrige el cierre (sus gastos) de
--        una rendición en disconformidad sin reabrirla; el encargado y el chofer, no.
--
--  1 · Rend-B7 · lo que vio el modal de los pagos al personal y de los faltantes se compara
--      también por cuáles son (una huella de los ids), no sólo por la suma: revertir 100 y cargar
--      otros 100 ya no pasa como «sin cambios». obtener_resumen_rendiciones devuelve las huellas;
--      _rendicion_cambio_visto las compara si vienen (un bundle viejo no las manda).
--  2 · m1 · resolver_rendicion compara lo cobrado que vio el modal (cobros_visto, como
--      confirmar_rendicion) y lo que vio de los faltantes (faltantes_visto): la T4 deja corregir
--      un cobro en una disconformidad, y una rendición que recibió lo que el cliente pagó contra
--      un faltante no se podía resolver («formato inválido»). Lo cobrado es una sola cuenta,
--      _rendicion_cobros_vistos, que usan las dos.
--  3 · GTO-C · resolver_rendicion toma el efectivo a entregar de _rendicion_efectivo_a_entregar.
--  4 · Clave de idempotencia del cierre y de la resolución (altas_por_clave, 'cierre_rendicion' y
--      'resolucion_rendicion'): un reintento con la misma clave y lo mismo devuelve el control
--      del primer intento, en vez de rechazar con «los gastos cambiaron» (sus gastos ya estaban).
--      Si lo que nombraba ya no está (el cierre se reabrió, la resolución se deshizo), la clave se
--      libera y es un cierre o una resolución nuevos. La del cierre se mira antes de las guardas
--      de la disconformidad: el reintento del encargado que la marcó recibe el control que entró.
--  5 · confirmar_rendicion: una rendición en disconformidad la vuelve a cerrar (o le corrige el
--      cierre) sólo un admin, y nunca la pasa a «confirmada»: toda diferencia se resuelve
--      (decisión del dueño 28/11), imputada a empleados o como saldo con la nota obligatoria de
--      resolver_rendicion. «Editar cierre» (un cierre en el mismo estado) no cambia quién la
--      cerró (controlada_por): «Cerró: <nombre>» sigue mostrando a quien la cerró.
--  6 · GTO-7 / D9 · _guardar_gasto y _anular_gasto: un gasto de la propia rendición (nuevo, que
--      llega, que sale de ella o que se anula) se rechaza desde Gastos; el admin lo anota al
--      cerrarla o resolverla. El encargado no toca los gastos de la rendición de un encargado.
--  7 · SEG-2 · obtener_faltantes_rendiciones no le da al transportista quién cargó la línea ni el
--      rubro; la observación, sólo de la línea que se le cargó a él. Y (decisión del dueño 28/11) de
--      una línea cargada a otra persona ve el monto y «a cargo de otra persona» (a_cargo = 'otro'),
--      nunca el id ni el nombre del otro.
--
-- PREMISAS: la parte 1, el md5 de prosrc de cada función que se reemplaza o se parchea (los de
-- prod el 27/11, tras la 559) y el CHECK de altas_por_clave.
--
-- LOCKS: SHARE ROW EXCLUSIVE NOWAIT sobre altas_por_clave (su CHECK). Ningún orden de locks cambia:
-- las claves se escriben con la rendición ya tomada.
--
-- Revertir: cada función a su cuerpo de la 559 (está en el ledger), _rendicion_cambio_visto de
-- seis argumentos, obtener_resumen_rendiciones sin las huellas, DROP de _rendicion_huella_movimientos
-- y _rendicion_cobros_vistos, y el CHECK de altas_por_clave sin las dos operaciones (si no hay
-- filas con ellas).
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

LOCK TABLE public.altas_por_clave IN SHARE ROW EXCLUSIVE MODE NOWAIT;

DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  -- La parte 1.
  IF to_regprocedure('public.ultima_fecha_caja_cerrada(bigint,uuid)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_pagos_zzz_guard_fecha_cerrada'
                     AND tgrelid = 'public.pagos'::regclass) THEN
    RAISE EXCEPTION 'mig NNN · falta la parte 1 de la T5: aplicarla antes';
  END IF;

  FOR r IN SELECT * FROM (VALUES
    ('public._rendicion_cambio_visto(bigint,uuid,date,jsonb,numeric,numeric)',       '504c9cefa5b26398f65f9f45c40176be'),
    ('public.resolver_rendicion(date,uuid,text,jsonb)',                              '0f1d4243fdcb8b73a6ae1690fcac74f0'),
    ('public.confirmar_rendicion(date,uuid,text,jsonb,text)',                        'd649187931e6307ada53441ddf5cca55'),
    ('public.obtener_faltantes_rendiciones(date,date,uuid)',                         '84445790cc771cfe0d3c3a002ac441ba'),
    ('public._guardar_gasto(jsonb,boolean)',                                         '28e6799e7a284c96ba3aec228ae7fcc5'),
    ('public._anular_gasto(bigint,text,boolean)',                                    'af021b07fcf5741ccbed34890a0004ab'),
    ('public._rendicion_efectivo_a_entregar(bigint,uuid,date)',                      '6aeb1b4da9e512527439e57d06643d5d'),
    ('public.obtener_resumen_rendiciones(date,date,uuid)',                           '8bde77f0038295524b364f324eeabbc0')
  ) AS t(f, h)
  LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;

  FOR r IN SELECT * FROM (VALUES
    ('public._rendicion_huella_movimientos(bigint,uuid,date,text)'),
    ('public._rendicion_cobros_vistos(bigint,uuid,date)')
  ) AS t(f) LOOP
    IF to_regprocedure(r.f) IS NOT NULL THEN
      RAISE EXCEPTION 'mig NNN · % ya existe', r.f;
    END IF;
  END LOOP;

  SELECT pg_get_constraintdef(oid) INTO v FROM pg_constraint
   WHERE conname = 'altas_por_clave_operacion_check' AND conrelid = 'public.altas_por_clave'::regclass;
  IF v IS DISTINCT FROM 'CHECK ((operacion = ANY (ARRAY[''condicion_mayorista''::text, ''promocion''::text, ''cliente''::text, ''gasto''::text, ''empleado''::text, ''visita''::text, ''cambio_producto''::text, ''movimiento_empleado''::text, ''liquidacion_empleado''::text, ''cobro_faltante''::text])))' THEN
    RAISE EXCEPTION 'mig NNN · el CHECK de altas_por_clave cambió (%): armarlo sobre la lista vigente', v;
  END IF;
END
$premisas$;

-- Parche por ancla: cada ancla tiene que aparecer exactamente las veces que se espera.
CREATE OR REPLACE FUNCTION pg_temp.t5_parche(p_def text, p_viejo text, p_nuevo text, p_veces int)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n int := (length(p_def) - length(replace(p_def, p_viejo, ''))) / length(p_viejo);
BEGIN
  IF n <> p_veces THEN
    RAISE EXCEPTION 'mig NNN · un ancla aparece % veces (esperaba %): %', n, p_veces, left(p_viejo, 120);
  END IF;
  RETURN replace(p_def, p_viejo, p_nuevo);
END
$f$;
-- -------------------------------------------------------------------------
-- 4 · Rend-B7, m1 y GTO-C: lo que vio el modal, y una sola cuenta
-- -------------------------------------------------------------------------
-- Cuáles son los movimientos de un tipo de la rendición: los ids, en una huella opaca (no dice
-- quién cobró ni cuánto). Una reversión es otro movimiento: cambia la huella aunque la suma no.
CREATE FUNCTION public._rendicion_huella_movimientos(p_sucursal_id bigint, p_transportista_id uuid,
                                                     p_fecha date, p_tipo text)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $function$
  SELECT md5(COALESCE(string_agg(m.id::text, ',' ORDER BY m.id), ''))
    FROM empleado_movimientos m
   WHERE m.rendicion_sucursal_id = p_sucursal_id
     AND m.rendicion_transportista_id = p_transportista_id
     AND m.rendicion_fecha = p_fecha
     AND m.tipo = p_tipo;
$function$;
REVOKE ALL ON FUNCTION public._rendicion_huella_movimientos(bigint, uuid, date, text) FROM PUBLIC, anon, authenticated;

-- Lo cobrado de una rendición como lo muestra su tarjeta (pagos_agg de obtener_resumen_rendiciones,
-- sin el adelanto de sueldo): es lo que comparan confirmar_rendicion y resolver_rendicion.
CREATE FUNCTION public._rendicion_cobros_vistos(p_sucursal_id bigint, p_transportista_id uuid, p_fecha date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $function$
  SELECT jsonb_build_object(
           'efectivo',         COALESCE(SUM(x.monto) FILTER (WHERE x.forma_pago = 'efectivo'), 0),
           'transferencia',    COALESCE(SUM(x.monto) FILTER (WHERE x.forma_pago = 'transferencia'), 0),
           'cheque',           COALESCE(SUM(x.monto) FILTER (WHERE x.forma_pago = 'cheque'), 0),
           'cuenta_corriente', COALESCE(SUM(x.monto) FILTER (WHERE x.forma_pago = 'cuenta_corriente'), 0),
           'tarjeta',          COALESCE(SUM(x.monto) FILTER (WHERE x.forma_pago = 'tarjeta'), 0),
           'otros',            COALESCE(SUM(x.monto) FILTER (
                                 WHERE x.forma_pago IS NULL
                                    OR x.forma_pago NOT IN ('efectivo', 'transferencia', 'cheque',
                                                            'cuenta_corriente', 'tarjeta')), 0),
           'entregas',         COALESCE(SUM(x.monto) FILTER (WHERE x.es_entrega_del_dia), 0))
    FROM public._rendicion_pagos(p_sucursal_id, p_fecha, p_fecha) x
   WHERE x.t_id = p_transportista_id
     AND x.f = p_fecha
     AND COALESCE(x.forma_pago, '') <> 'adelanto_sueldo';
$function$;
REVOKE ALL ON FUNCTION public._rendicion_cobros_vistos(bigint, uuid, date) FROM PUBLIC, anon, authenticated;

DROP FUNCTION public._rendicion_cambio_visto(bigint, uuid, date, jsonb, numeric, numeric);
CREATE FUNCTION public._rendicion_cambio_visto(p_sucursal_id bigint, p_transportista_id uuid, p_fecha date,
                                               p_vistos jsonb, p_pagos_personal_visto numeric,
                                               p_faltantes_visto numeric,
                                               p_huella_pagos text DEFAULT NULL::text,
                                               p_huella_faltantes text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_vivos bigint[];
BEGIN
  -- Los gastos vivos de la rendicion tienen que ser los que vio el modal, con
  -- la misma version (id, updated_at): uno editado tambien cambia lo que se
  -- entrega.
  v_vivos := ARRAY(SELECT g.id FROM gastos g
                    WHERE g.origen_pago = 'rendicion'
                      AND g.sucursal_id = p_sucursal_id
                      AND g.rendicion_transportista_id = p_transportista_id
                      AND g.rendicion_fecha = p_fecha
                      AND g.anulado_at IS NULL);
  IF EXISTS (SELECT g.id, g.updated_at FROM gastos g WHERE g.id = ANY (v_vivos)
             EXCEPT
             SELECT (e->>'id')::bigint, (e->>'updated_at')::timestamptz FROM jsonb_array_elements(p_vistos) e)
     OR EXISTS (SELECT (e->>'id')::bigint, (e->>'updated_at')::timestamptz FROM jsonb_array_elements(p_vistos) e
                EXCEPT
                SELECT g.id, g.updated_at FROM gastos g WHERE g.id = ANY (v_vivos)) THEN
    RETURN 'gastos';
  END IF;

  -- Los pagos al personal (gastos 5) y los faltantes a cargo de empleados
  -- (gastos 6), cada uno por su tipo: una reversion lleva el mismo tipo y la
  -- misma rendicion, y lo devuelve.
  -- Rend-B7 (T5): y por cuáles son, si el modal mandó la huella (obtener_resumen_rendiciones la
  -- da): revertir 100 y cargar otros 100 deja la misma suma, no los mismos movimientos. Sin la
  -- huella (un bundle viejo), sólo la suma, como antes.
  IF COALESCE((SELECT -SUM(m.monto) FROM empleado_movimientos m
                WHERE m.rendicion_sucursal_id = p_sucursal_id
                  AND m.rendicion_transportista_id = p_transportista_id
                  AND m.rendicion_fecha = p_fecha
                  AND m.tipo = 'pago'), 0) <> p_pagos_personal_visto
     OR (p_huella_pagos IS NOT NULL
         AND public._rendicion_huella_movimientos(p_sucursal_id, p_transportista_id, p_fecha, 'pago')
             <> p_huella_pagos) THEN
    RETURN 'pagos';
  END IF;
  IF COALESCE((SELECT -SUM(m.monto) FROM empleado_movimientos m
                WHERE m.rendicion_sucursal_id = p_sucursal_id
                  AND m.rendicion_transportista_id = p_transportista_id
                  AND m.rendicion_fecha = p_fecha
                  AND m.tipo = 'faltante'), 0) <> p_faltantes_visto
     OR (p_huella_faltantes IS NOT NULL
         AND public._rendicion_huella_movimientos(p_sucursal_id, p_transportista_id, p_fecha, 'faltante')
             <> p_huella_faltantes) THEN
    RETURN 'faltantes';
  END IF;
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION public._rendicion_cambio_visto(bigint, uuid, date, jsonb, numeric, numeric, text, text) FROM PUBLIC, anon, authenticated;

-- obtener_resumen_rendiciones: las dos huellas al final (cambia el RETURNS TABLE: DROP y CREATE;
-- un bundle viejo no las lee).
DO $resumen$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.obtener_resumen_rendiciones(date,date,uuid)'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    'total_pagos_personal numeric, total_faltantes_empleados numeric)',
    'total_pagos_personal numeric, total_faltantes_empleados numeric, huella_pagos_personal text, huella_faltantes text)', 1);
  v_def := pg_temp.t5_parche(v_def,
    '    COALESCE(faltantes_agg.tot_fe, 0)::numeric AS total_faltantes_empleados
  FROM fechas_activas fa',
    '    COALESCE(faltantes_agg.tot_fe, 0)::numeric AS total_faltantes_empleados,
    -- Rend-B7 (T5): cuáles son los pagos al personal y los faltantes (una huella de los ids, sin
    -- nombres ni montos); el cierre y la resolución la devuelven para compararla.
    public._rendicion_huella_movimientos(v_sucursal_id, fa.t_id, fa.f, ''pago'')::text AS huella_pagos_personal,
    public._rendicion_huella_movimientos(v_sucursal_id, fa.t_id, fa.f, ''faltante'')::text AS huella_faltantes
  FROM fechas_activas fa', 1);
  v_def := pg_temp.t5_parche(v_def, 'CREATE OR REPLACE FUNCTION', 'CREATE FUNCTION', 1);
  DROP FUNCTION public.obtener_resumen_rendiciones(date, date, uuid);
  EXECUTE v_def;
END
$resumen$;
REVOKE ALL ON FUNCTION public.obtener_resumen_rendiciones(date, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.obtener_resumen_rendiciones(date, date, uuid) TO authenticated, service_role;

-- La clave de idempotencia del cierre y de la resolución.
ALTER TABLE public.altas_por_clave DROP CONSTRAINT altas_por_clave_operacion_check;
ALTER TABLE public.altas_por_clave ADD CONSTRAINT altas_por_clave_operacion_check
  CHECK (operacion = ANY (ARRAY['condicion_mayorista'::text, 'promocion'::text, 'cliente'::text, 'gasto'::text,
                                'empleado'::text, 'visita'::text, 'cambio_producto'::text,
                                'movimiento_empleado'::text, 'liquidacion_empleado'::text,
                                'cobro_faltante'::text, 'cierre_rendicion'::text,
                                'resolucion_rendicion'::text]));

DO $confirmar$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.confirmar_rendicion(date,uuid,text,jsonb,text)'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    '  v_cobros_visto jsonb; -- #1547 (FRT-03)
  v_cobros       jsonb;',
    '  v_cobros_visto jsonb; -- #1547 (FRT-03)
  v_cobros       jsonb;
  -- Rend-B7 y la clave (T5).
  v_huella_pagos text;
  v_huella_falt  text;
  v_clave        uuid;
  v_contenido    text;
  v_previa       public.altas_por_clave%ROWTYPE;', 1);

  -- La clave, con la rendición ya tomada: un doble toque espera al primero y ve su clave.
  v_def := pg_temp.t5_parche(v_def,
    '  PERFORM public._rendicion_bloquear(ARRAY[public._rendicion_clave(p_transportista_id, p_fecha, v_sucursal_id)]);

  -- 2b ·',
    '  PERFORM public._rendicion_bloquear(ARRAY[public._rendicion_clave(p_transportista_id, p_fecha, v_sucursal_id)]);

  -- 2a · T5: la clave del cierre (altas_por_clave, como el alta de un gasto), antes de las guardas
  --      de la disconformidad (2 bis y 2 ter), que rechazarían el reintento. La misma clave con
  --      lo mismo es un reintento (la respuesta se perdió): devuelve el control del primer
  --      intento sin volver a guardar sus gastos. Si ese cierre ya no está (se reabrió), la clave
  --      se libera. Sin clave (un PWA de antes), como siempre: un reintento con gastos nuevos se
  --      rechaza porque ya están.
  IF jsonb_typeof(p_gastos_rendicion) = ''object''
     AND NULLIF(p_gastos_rendicion->>''clave'', '''') IS NOT NULL THEN
    BEGIN
      v_clave := (p_gastos_rendicion->>''clave'')::uuid;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION ''Los gastos del cierre vienen con un formato inválido'';
    END;
    v_contenido := md5(jsonb_build_object(''fecha'', p_fecha, ''transportista'', p_transportista_id,
                                          ''estado'', p_estado, ''observaciones'', p_observaciones,
                                          ''cierre'', p_gastos_rendicion - ''clave'')::text);
    INSERT INTO altas_por_clave (clave, operacion, usuario_id, sucursal_id, contenido)
    VALUES (v_clave, ''cierre_rendicion'', auth.uid(), v_sucursal_id, v_contenido)
    ON CONFLICT (clave) DO NOTHING;
    IF NOT FOUND THEN
      SELECT * INTO v_previa FROM altas_por_clave WHERE clave = v_clave;
      IF v_previa.operacion <> ''cierre_rendicion'' OR v_previa.usuario_id IS DISTINCT FROM auth.uid()
         OR v_previa.sucursal_id <> v_sucursal_id THEN
        RAISE EXCEPTION ''Esta clave ya se usó para otra operación: recargá la página e intentá de nuevo.''
          USING ERRCODE = ''22023'';
      END IF;
      IF v_previa.contenido <> v_contenido THEN
        RAISE EXCEPTION ''Este cierre ya entró con el intento anterior y lo que mandaste ahora es distinto: tocá Refrescar y volvé a abrirlo.''
          USING ERRCODE = ''22023'';
      END IF;
      IF v_previa.entidad_id IS NOT NULL
         AND EXISTS (SELECT 1 FROM rendiciones_control WHERE id = v_previa.entidad_id) THEN
        RETURN v_previa.entidad_id;
      END IF;
      -- El cierre de esa clave ya no está (se reabrió): la clave se libera y esto es un cierre nuevo.
      UPDATE altas_por_clave SET entidad_id = NULL WHERE clave = v_clave;
    END IF;
  END IF;

  -- 2 bis · T5 («Editar cierre» de una disconformidad, decisión del dueño 28/11): una rendición en
  --      disconformidad la vuelve a cerrar, o le corrige los gastos sin reabrirla, sólo un admin.
  --      Después de la clave: el reintento de quien la marcó (su respuesta se perdió) recibe el
  --      control que ya entró, no un 42501.
  IF NOT es_admin() AND EXISTS (SELECT 1 FROM rendiciones_control rc
                                 WHERE rc.fecha = p_fecha AND rc.transportista_id = p_transportista_id
                                   AND rc.sucursal_id = v_sucursal_id AND rc.estado = ''disconformidad'') THEN
    RAISE EXCEPTION ''Una rendición en disconformidad la corrige un admin'' USING ERRCODE = ''42501'';
  END IF;
  -- 2 ter · T5 (decisión del dueño 28/11): toda diferencia se resuelve. Una disconformidad no pasa a
  --      «confirmada» desde el cierre, ni la del admin: se cierra resolviéndola (resolver_rendicion),
  --      imputándola a uno o más empleados o dejándola como saldo con la nota de por qué.
  IF p_estado = ''confirmada'' AND EXISTS (SELECT 1 FROM rendiciones_control rc
                                           WHERE rc.fecha = p_fecha AND rc.transportista_id = p_transportista_id
                                             AND rc.sucursal_id = v_sucursal_id AND rc.estado = ''disconformidad'') THEN
    RAISE EXCEPTION ''Una rendición en disconformidad se cierra resolviéndola: imputá la diferencia a alguien o dejala como saldo con una nota de por qué''
      USING ERRCODE = ''42501'';
  END IF;

  -- 2b ·', 1);

  -- T5 (la revisión): «Editar cierre» no cambia quién cerró la rendición («Cerró: <nombre>»): un
  -- cierre en el mismo estado conserva controlada_por (quién lo editó queda en audit_logs).
  -- controlada_at sí se mueve: GASTO-A mide contra él.
  v_def := pg_temp.t5_parche(v_def,
    '        controlada_por = auth.uid(),',
    '        controlada_por = CASE WHEN rendiciones_control.estado = EXCLUDED.estado
                              THEN COALESCE(rendiciones_control.controlada_por, auth.uid())
                              ELSE auth.uid() END,', 1);

  -- Rend-B7: las huellas (texto o null; sin ellas, sólo la suma).
  v_def := pg_temp.t5_parche(v_def,
    '  EXCEPTION WHEN others THEN
    RAISE EXCEPTION ''Los gastos del cierre vienen con un formato inválido'';
  END;

  -- 4 ·',
    '  EXCEPTION WHEN others THEN
    RAISE EXCEPTION ''Los gastos del cierre vienen con un formato inválido'';
  END;
  -- Rend-B7 (T5): cuáles son los pagos al personal y los faltantes que vio el modal.
  IF jsonb_typeof(COALESCE(p_gastos_rendicion->''huella_pagos_personal'', ''null'')) NOT IN (''string'', ''null'')
     OR jsonb_typeof(COALESCE(p_gastos_rendicion->''huella_faltantes'', ''null'')) NOT IN (''string'', ''null'') THEN
    RAISE EXCEPTION ''Los gastos del cierre vienen con un formato inválido'';
  END IF;
  v_huella_pagos := p_gastos_rendicion->>''huella_pagos_personal'';
  v_huella_falt  := p_gastos_rendicion->>''huella_faltantes'';

  -- 4 ·', 1);
  v_def := pg_temp.t5_parche(v_def,
    'v_cambio := public._rendicion_cambio_visto(v_sucursal_id, p_transportista_id, p_fecha, v_vistos,
                                             v_pagos_visto, v_falt_visto);',
    'v_cambio := public._rendicion_cambio_visto(v_sucursal_id, p_transportista_id, p_fecha, v_vistos,
                                             v_pagos_visto, v_falt_visto, v_huella_pagos, v_huella_falt);', 1);
  -- Lo cobrado: la cuenta común (_rendicion_cobros_vistos), la misma que usa resolver_rendicion.
  v_def := pg_temp.t5_parche(v_def,
    '    SELECT jsonb_build_object(
             ''efectivo'',         COALESCE(SUM(x.monto) FILTER (WHERE x.forma_pago = ''efectivo''), 0),
             ''transferencia'',    COALESCE(SUM(x.monto) FILTER (WHERE x.forma_pago = ''transferencia''), 0),
             ''cheque'',           COALESCE(SUM(x.monto) FILTER (WHERE x.forma_pago = ''cheque''), 0),
             ''cuenta_corriente'', COALESCE(SUM(x.monto) FILTER (WHERE x.forma_pago = ''cuenta_corriente''), 0),
             ''tarjeta'',          COALESCE(SUM(x.monto) FILTER (WHERE x.forma_pago = ''tarjeta''), 0),
             ''otros'',            COALESCE(SUM(x.monto) FILTER (
                                   WHERE x.forma_pago IS NULL
                                      OR x.forma_pago NOT IN (''efectivo'', ''transferencia'', ''cheque'',
                                                              ''cuenta_corriente'', ''tarjeta'')), 0),
             ''entregas'',         COALESCE(SUM(x.monto) FILTER (WHERE x.es_entrega_del_dia), 0))
      INTO v_cobros
      FROM public._rendicion_pagos(v_sucursal_id, p_fecha, p_fecha) x
     WHERE x.t_id = p_transportista_id
       AND x.f = p_fecha
       AND COALESCE(x.forma_pago, '''') <> ''adelanto_sueldo'';',
    '    v_cobros := public._rendicion_cobros_vistos(v_sucursal_id, p_transportista_id, p_fecha);', 1);
  -- La clave apunta al control que dejó el cierre.
  v_def := pg_temp.t5_parche(v_def,
    '  RETURNING id INTO v_id;

  RETURN v_id;',
    '  RETURNING id INTO v_id;

  IF v_clave IS NOT NULL THEN
    UPDATE altas_por_clave SET entidad_id = v_id WHERE clave = v_clave;
  END IF;

  RETURN v_id;', 1);
  EXECUTE v_def;
END
$confirmar$;

DO $resolver$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.resolver_rendicion(date,uuid,text,jsonb)'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    '  v_fecha_txt    text := to_char(p_fecha, ''DD/MM/YYYY'');',
    '  v_fecha_txt    text := to_char(p_fecha, ''DD/MM/YYYY'');
  -- m1, Rend-B7 y la clave (T5).
  v_falt_visto   numeric;
  v_cobros_visto jsonb;
  v_huella_pagos text;
  v_huella_falt  text;
  v_clave        uuid;
  v_contenido    text;
  v_previa       public.altas_por_clave%ROWTYPE;', 1);
  -- D7: el admin resuelve también la suya.
  v_def := pg_temp.t5_parche(v_def,
    '  IF NOT es_admin() THEN
    RAISE EXCEPTION ''Sólo un admin resuelve una disconformidad'' USING ERRCODE = ''42501'';
  END IF;',
    '  -- D7 (T5, decisión del dueño 26/11): también la de su propia rendición, como la confirma. Lo
  --     que no puede es cargarse el faltante a sí mismo (paso 5).
  IF NOT es_admin() THEN
    RAISE EXCEPTION ''Sólo un admin resuelve una disconformidad'' USING ERRCODE = ''42501'';
  END IF;', 1);
  -- Lo que vio el modal, además de los gastos y los pagos al personal.
  v_def := pg_temp.t5_parche(v_def,
    '    v_lineas := p_resolucion->''lineas'';
    IF EXISTS',
    '    -- m1 y Rend-B7 (T5): lo cobrado (como confirmar_rendicion), lo imputado a empleados y las
    -- huellas. Opcionales: un bundle viejo no los manda y sin ellos no se comparan.
    BEGIN
      IF jsonb_typeof(COALESCE(p_resolucion->''faltantes_visto'', ''null'')) NOT IN (''number'', ''null'')
         OR jsonb_typeof(COALESCE(p_resolucion->''huella_pagos_personal'', ''null'')) NOT IN (''string'', ''null'')
         OR jsonb_typeof(COALESCE(p_resolucion->''huella_faltantes'', ''null'')) NOT IN (''string'', ''null'')
         OR jsonb_typeof(COALESCE(p_resolucion->''clave'', ''null'')) NOT IN (''string'', ''null'')
         OR (jsonb_typeof(COALESCE(p_resolucion->''cobros_visto'', ''null'')) <> ''null''
             AND (jsonb_typeof(p_resolucion->''cobros_visto'') <> ''object''
                  OR EXISTS (SELECT 1 FROM unnest(ARRAY[''efectivo'', ''transferencia'', ''cheque'', ''cuenta_corriente'',
                                                        ''tarjeta'', ''otros'', ''entregas'']) k
                              WHERE jsonb_typeof(p_resolucion->''cobros_visto''->k) IS DISTINCT FROM ''number''))) THEN
        RAISE EXCEPTION ''formato'';
      END IF;
      v_falt_visto := (p_resolucion->>''faltantes_visto'')::numeric;
      IF jsonb_typeof(COALESCE(p_resolucion->''cobros_visto'', ''null'')) = ''object'' THEN
        v_cobros_visto := p_resolucion->''cobros_visto'';
      END IF;
      v_huella_pagos := p_resolucion->>''huella_pagos_personal'';
      v_huella_falt  := p_resolucion->>''huella_faltantes'';
      v_clave := NULLIF(p_resolucion->>''clave'', '''')::uuid;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION ''La resolución viene con un formato inválido'';
    END;
    v_lineas := p_resolucion->''lineas'';
    IF EXISTS', 1);
  -- La clave, con la rendición ya tomada.
  v_def := pg_temp.t5_parche(v_def,
    '  PERFORM public._rendicion_bloquear(ARRAY[public._rendicion_clave(p_transportista_id, p_fecha, v_sucursal_id)]);

  -- 7 ·',
    '  PERFORM public._rendicion_bloquear(ARRAY[public._rendicion_clave(p_transportista_id, p_fecha, v_sucursal_id)]);

  -- 6b · T5: la clave de la resolución (altas_por_clave). La misma clave con lo mismo es un
  --      reintento: devuelve el control del primer intento, ya resuelto, sin volver a imputar. Si
  --      esa resolución se deshizo, la clave se libera.
  IF v_clave IS NOT NULL THEN
    v_contenido := md5(jsonb_build_object(''fecha'', p_fecha, ''transportista'', p_transportista_id,
                                          ''observaciones'', p_observaciones,
                                          ''resolucion'', p_resolucion - ''clave'')::text);
    INSERT INTO altas_por_clave (clave, operacion, usuario_id, sucursal_id, contenido)
    VALUES (v_clave, ''resolucion_rendicion'', auth.uid(), v_sucursal_id, v_contenido)
    ON CONFLICT (clave) DO NOTHING;
    IF NOT FOUND THEN
      SELECT * INTO v_previa FROM altas_por_clave WHERE clave = v_clave;
      IF v_previa.operacion <> ''resolucion_rendicion'' OR v_previa.usuario_id IS DISTINCT FROM auth.uid()
         OR v_previa.sucursal_id <> v_sucursal_id THEN
        RAISE EXCEPTION ''Esta clave ya se usó para otra operación: recargá la página e intentá de nuevo.''
          USING ERRCODE = ''22023'';
      END IF;
      IF v_previa.contenido <> v_contenido THEN
        RAISE EXCEPTION ''Esta resolución ya entró con el intento anterior y lo que mandaste ahora es distinto: tocá Refrescar y volvé a abrirla.''
          USING ERRCODE = ''22023'';
      END IF;
      IF v_previa.entidad_id IS NOT NULL
         AND EXISTS (SELECT 1 FROM rendiciones_control
                      WHERE id = v_previa.entidad_id AND estado = ''resuelta'') THEN
        RETURN v_previa.entidad_id;
      END IF;
      -- La resolución de esa clave ya no está (se deshizo): la clave se libera y esto es otra.
      UPDATE altas_por_clave SET entidad_id = NULL WHERE clave = v_clave;
    END IF;
  END IF;

  -- 7 ·', 1);
  v_def := pg_temp.t5_parche(v_def,
    '    v_cambio := public._rendicion_cambio_visto(v_sucursal_id, p_transportista_id, p_fecha, v_vistos,
                                               v_pagos_visto, 0);',
    '    -- m1 (T5): lo imputado a empleados que vio el modal (sin el dato, 0, como antes).
    v_cambio := public._rendicion_cambio_visto(v_sucursal_id, p_transportista_id, p_fecha, v_vistos,
                                               v_pagos_visto, COALESCE(v_falt_visto, 0),
                                               v_huella_pagos, v_huella_falt);', 1);
  v_def := pg_temp.t5_parche(v_def,
    '    ELSIF v_cambio IS NOT NULL THEN
      RAISE EXCEPTION ''La resolución viene con un formato inválido'';
    END IF;
  END IF;',
    '    ELSIF v_cambio = ''faltantes'' AND v_falt_visto IS NOT NULL THEN
      RAISE EXCEPTION ''Los faltantes de esta rendición cambiaron mientras la resolvías: tocá Refrescar y volvé a abrir'';
    ELSIF v_cambio IS NOT NULL THEN
      RAISE EXCEPTION ''La resolución viene con un formato inválido'';
    END IF;
    -- m1 (T5): lo cobrado que vio el modal. En una disconformidad un cobro se puede corregir (la
    -- T4): se resuelve sobre lo que se vio.
    IF v_cobros_visto IS NOT NULL
       AND EXISTS (SELECT 1 FROM jsonb_each(public._rendicion_cobros_vistos(v_sucursal_id, p_transportista_id, p_fecha)) c
                    WHERE round((c.value #>> ''{}'')::numeric, 2)
                          <> round((v_cobros_visto->>c.key)::numeric, 2)) THEN
      RAISE EXCEPTION ''Los cobros de esta rendición cambiaron mientras la resolvías: tocá Refrescar y volvé a abrir'';
    END IF;
  END IF;', 1);
  -- GTO-C: el efectivo a entregar es una sola cuenta.
  v_def := pg_temp.t5_parche(v_def,
    '    v_disponible :=
        COALESCE((SELECT SUM(x.monto) FROM public._rendicion_pagos(v_sucursal_id, p_fecha, p_fecha) x
                   WHERE x.t_id = p_transportista_id AND x.forma_pago = ''efectivo''), 0)
      - COALESCE((SELECT SUM(g.monto_total) FROM gastos g
                   WHERE g.origen_pago = ''rendicion'' AND g.anulado_at IS NULL
                     AND g.sucursal_id = v_sucursal_id
                     AND g.rendicion_transportista_id = p_transportista_id
                     AND g.rendicion_fecha = p_fecha), 0)
      + COALESCE((SELECT SUM(m.monto) FROM empleado_movimientos m
                   WHERE m.rendicion_sucursal_id = v_sucursal_id
                     AND m.rendicion_transportista_id = p_transportista_id
                     AND m.rendicion_fecha = p_fecha
                     AND m.tipo IN (''pago'', ''faltante'')), 0);',
    '    -- GTO-C (T5): la cuenta común, la misma que la tarjeta.
    v_disponible := public._rendicion_efectivo_a_entregar(v_sucursal_id, p_transportista_id, p_fecha);', 1);
  v_def := pg_temp.t5_parche(v_def,
    '         resuelta_por = auth.uid()
   WHERE id = v_id;

  RETURN v_id;',
    '         resuelta_por = auth.uid()
   WHERE id = v_id;

  IF v_clave IS NOT NULL THEN
    UPDATE altas_por_clave SET entidad_id = v_id WHERE clave = v_clave;
  END IF;

  RETURN v_id;', 1);
  EXECUTE v_def;
END
$resolver$;

-- -------------------------------------------------------------------------
-- 5 · GTO-7 / D9: los gastos de la propia rendición
-- -------------------------------------------------------------------------
DO $gasto$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public._guardar_gasto(jsonb,boolean)'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    '  -- 8b · desde Gastos: la rendicion vieja y la nueva, y recien ahi la fila',
    '  -- 8a · GTO-7 / D9 (T5, decisión del dueño 26/11): nadie le carga gastos a su propia rendición,
  --      ni el encargado ni el admin que reparte: se los anota el admin al cerrarla. Vale para el
  --      gasto nuevo, para el que llega a la rendición y para el que se edita en ella o sale de
  --      ella. Desde el cierre, la resolución o «Editar cierre» el admin sí (decisión del dueño
  --      28/11: el admin que repartió carga y corrige los suyos ahí); el encargado no llega ahí con
  --      la suya (confirmar_rendicion lo frena). Y la rendición de un
  --      encargado la confirma un admin (T4): sus gastos también los carga un admin.
  IF v_origen = ''rendicion'' OR v_viejo.origen_pago = ''rendicion'' THEN
    IF NOT (p_desde_cierre AND v_admin)
       AND v_uid IN (CASE WHEN v_origen = ''rendicion'' THEN v_rend_tr END,
                     CASE WHEN v_viejo.origen_pago = ''rendicion'' THEN v_viejo.rendicion_transportista_id END) THEN
      IF v_admin THEN
        RAISE EXCEPTION ''Un gasto de tu propia rendición se anota al cerrarla, desde Rendiciones (o lo carga otro admin)''
          USING ERRCODE = ''42501'';
      END IF;
      RAISE EXCEPTION ''Los gastos de tu propia rendición los carga un admin'' USING ERRCODE = ''42501'';
    END IF;
    IF NOT v_admin AND EXISTS (
         SELECT 1 FROM perfiles pe
          WHERE pe.rol = ''encargado''
            AND pe.id IN (CASE WHEN v_origen = ''rendicion'' THEN v_rend_tr END,
                          CASE WHEN v_viejo.origen_pago = ''rendicion'' THEN v_viejo.rendicion_transportista_id END)) THEN
      RAISE EXCEPTION ''Los gastos de la rendición de un encargado los carga un admin'' USING ERRCODE = ''42501'';
    END IF;
  END IF;

  -- 8b · desde Gastos: la rendicion vieja y la nueva, y recien ahi la fila', 1);
  EXECUTE v_def;
END
$gasto$;

DO $anular_gasto$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public._anular_gasto(bigint,text,boolean)'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    '  IF NOT p_desde_cierre AND v_gasto.origen_pago = ''rendicion''
     AND public.control_rendicion_cerrado(',
    '  -- GTO-7 / D9 (T5): anular un gasto de la propia rendición, tampoco (el admin, desde el cierre o
  -- al deshacer la resolución, sí); el de la rendición de un encargado lo anula un admin.
  IF v_gasto.origen_pago = ''rendicion'' THEN
    IF NOT (p_desde_cierre AND public.es_admin()) AND v_gasto.rendicion_transportista_id = v_uid THEN
      IF public.es_admin() THEN
        RAISE EXCEPTION ''Un gasto de tu propia rendición se quita al cerrarla, desde Rendiciones (o lo anula otro admin)''
          USING ERRCODE = ''42501'';
      END IF;
      RAISE EXCEPTION ''Los gastos de tu propia rendición los anula un admin'' USING ERRCODE = ''42501'';
    END IF;
    IF NOT public.es_admin() AND EXISTS (SELECT 1 FROM perfiles pe
                                          WHERE pe.id = v_gasto.rendicion_transportista_id AND pe.rol = ''encargado'') THEN
      RAISE EXCEPTION ''Los gastos de la rendición de un encargado los anula un admin'' USING ERRCODE = ''42501'';
    END IF;
  END IF;
  IF NOT p_desde_cierre AND v_gasto.origen_pago = ''rendicion''
     AND public.control_rendicion_cerrado(', 1);
  EXECUTE v_def;
END
$anular_gasto$;

-- -------------------------------------------------------------------------
-- 6 · SEG-2: lo que el transportista ve de sus faltantes
-- -------------------------------------------------------------------------
DO $faltantes$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.obtener_faltantes_rendiciones(date,date,uuid)'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    '''causal'', f.causal, ''monto'', f.monto, ''observacion'', f.observacion,',
    '''causal'', f.causal, ''monto'', f.monto,
           -- SEG-2 (T5): al transportista, la observación sólo de la línea que se le cargó a él, y
           -- ni quién la cargó ni el rubro del gasto.
           ''observacion'', CASE WHEN es_encargado_o_admin() OR e.usuario_id = auth.uid() THEN f.observacion END,', 1);
  v_def := pg_temp.t5_parche(v_def,
    '''gasto_id'', f.gasto_id, ''rubro_nombre'', r.nombre,
           ''creado_por_nombre'', pf.nombre, ''created_at'', f.created_at,',
    '''gasto_id'', CASE WHEN es_encargado_o_admin() THEN f.gasto_id END,
           ''rubro_nombre'', CASE WHEN es_encargado_o_admin() THEN r.nombre END,
           ''creado_por_nombre'', CASE WHEN es_encargado_o_admin() THEN pf.nombre END,
           ''created_at'', f.created_at,
           -- SEG-2 (decisión del dueño 28/11): de quién es la deuda, visto por quien pregunta. El
           -- chofer ve «a cargo de otra persona» y el monto, sin el id ni el nombre del otro
           -- (el empleado de arriba ya va en null para él).
           ''a_cargo'', CASE WHEN f.causal = ''empleado''
                             THEN CASE WHEN e.usuario_id = auth.uid() THEN ''propio'' ELSE ''otro'' END END,', 1);
  EXECUTE v_def;
END
$faltantes$;

-- -------------------------------------------------------------------------
-- POSCONDICIONES
-- -------------------------------------------------------------------------
DO $pos$
DECLARE
  r record;
BEGIN
  IF to_regprocedure('public._rendicion_cambio_visto(bigint,uuid,date,jsonb,numeric,numeric)') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · quedó una firma vieja';
  END IF;

  -- Cada función tocada: su search_path termina en pg_temp, y nada para anon.
  FOR r IN SELECT p.oid, p.oid::regprocedure::text AS firma, p.prosecdef, p.proconfig
             FROM pg_proc p
            WHERE p.oid IN (
              'public._rendicion_huella_movimientos(bigint,uuid,date,text)'::regprocedure,
              'public._rendicion_cobros_vistos(bigint,uuid,date)'::regprocedure,
              'public._rendicion_cambio_visto(bigint,uuid,date,jsonb,numeric,numeric,text,text)'::regprocedure,
              'public.obtener_resumen_rendiciones(date,date,uuid)'::regprocedure,
              'public.confirmar_rendicion(date,uuid,text,jsonb,text)'::regprocedure,
              'public.resolver_rendicion(date,uuid,text,jsonb)'::regprocedure,
              'public._guardar_gasto(jsonb,boolean)'::regprocedure,
              'public._anular_gasto(bigint,text,boolean)'::regprocedure,
              'public.obtener_faltantes_rendiciones(date,date,uuid)'::regprocedure)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM unnest(r.proconfig) c WHERE c ~ '^search_path=.*pg_temp$') THEN
      RAISE EXCEPTION 'mig NNN · % no termina su search_path en pg_temp (%)', r.firma, r.proconfig;
    END IF;
    IF has_function_privilege('anon', r.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig NNN · % quedó con EXECUTE para anon', r.firma;
    END IF;
  END LOOP;

  -- Lo que llama el front sigue para authenticated; lo interno, no.
  FOR r IN SELECT * FROM (VALUES
    ('public.obtener_resumen_rendiciones(date,date,uuid)', true),
    ('public.confirmar_rendicion(date,uuid,text,jsonb,text)', true),
    ('public.resolver_rendicion(date,uuid,text,jsonb)', true),
    ('public.obtener_faltantes_rendiciones(date,date,uuid)', true),
    ('public._rendicion_huella_movimientos(bigint,uuid,date,text)', false),
    ('public._rendicion_cobros_vistos(bigint,uuid,date)', false),
    ('public._rendicion_cambio_visto(bigint,uuid,date,jsonb,numeric,numeric,text,text)', false),
    ('public._guardar_gasto(jsonb,boolean)', false),
    ('public._anular_gasto(bigint,text,boolean)', false)
  ) AS t(f, auth) LOOP
    IF has_function_privilege('authenticated', r.f::regprocedure, 'EXECUTE') IS DISTINCT FROM r.auth THEN
      RAISE EXCEPTION 'mig NNN · EXECUTE de authenticated sobre % no es %', r.f, r.auth;
    END IF;
  END LOOP;

  -- Las anclas cambiaron lo que tenían que cambiar.
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.resolver_rendicion(date,uuid,text,jsonb)'::regprocedure)
       !~ '_rendicion_efectivo_a_entregar'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.confirmar_rendicion(date,uuid,text,jsonb,text)'::regprocedure)
       !~ '_rendicion_cobros_vistos'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.confirmar_rendicion(date,uuid,text,jsonb,text)'::regprocedure)
       !~ 'la corrige un admin'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.confirmar_rendicion(date,uuid,text,jsonb,text)'::regprocedure)
       !~ 'se cierra resolviéndola'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.confirmar_rendicion(date,uuid,text,jsonb,text)'::regprocedure)
       !~ 'COALESCE\(rendiciones_control\.controlada_por, auth\.uid\(\)\)'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.obtener_faltantes_rendiciones(date,date,uuid)'::regprocedure)
       ~ '''creado_por_nombre'', pf\.nombre' THEN
    RAISE EXCEPTION 'mig NNN · un parche no quedó';
  END IF;

  -- La lista blanca de SEG-A no encuentra nada de esta parte.
  IF EXISTS (SELECT 1 FROM public.auditoria_definer_sin_rol() a
              WHERE a.firma IN ('obtener_resumen_rendiciones(date,date,uuid)', 'obtener_faltantes_rendiciones(date,date,uuid)',
                                'confirmar_rendicion(date,uuid,text,jsonb,text)', 'resolver_rendicion(date,uuid,text,jsonb)')) THEN
    RAISE EXCEPTION 'mig NNN · auditoria_definer_sin_rol encuentra una función de esta migración';
  END IF;
END
$pos$;

COMMIT;
