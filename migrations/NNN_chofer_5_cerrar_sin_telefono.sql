-- =========================================================================
-- NNN · CHOFER 5 de 5: cerrar la caja sin noticias del teléfono
-- =========================================================================
-- Va después de la chofer 4. Se aplica en LF. Ensayo: scripts/test-chofer-parada.sql.
--
-- Con la pantalla nueva el teléfono puede quedarse con paradas y cobros sin mandar. Cerrar la caja sin saberlo deja
-- afuera plata que el chofer sí trajo.
--
-- 1 · Si a la caja le falta algo del reparto (paradas de la hoja sin marcar, paradas que el teléfono avisó que no
--     mandó, cobros para revisar o cobros que están en el papel sin cargar), confirmar_rendicion la rechaza diciendo qué
--     falta. Con el motivo escrito (motivo_incompleta, en el mismo JSON del cierre) se cierra igual.
-- 2 · Quedan en la rendición el motivo, qué faltaba y cuándo se supo por última vez del teléfono.
-- 3 · Lo que llega después no toca la caja cerrada: queda para revisar (chofer 2).
--
-- Un chofer que ese día no usó la pantalla nueva no tiene contactos ni paradas terminadas: su caja se cierra como hoy.
-- La que ya está en disconformidad se corrige como siempre: lo que faltaba se respondió al cerrarla.
--
-- ORDEN DE LOCKS: ninguno nuevo. Se mira con la rendición tomada (paso 2 de confirmar_rendicion): una parada que está
-- llegando espera, y al entrar ve la caja cerrada.
-- PREMISAS: el md5 de confirmar_rendicion.
-- Revertir: CREATE OR REPLACE de confirmar_rendicion con el cuerpo de la 617, DROP de _caja_falta y _caja_falta_texto y de las tres columnas.
-- =========================================================================

BEGIN;
SET LOCAL lock_timeout = '10s';

DO $premisas$
DECLARE v text;
BEGIN
  IF to_regprocedure('public._reparto_sin_marcar(uuid,bigint,date)') IS NULL
     OR to_regprocedure('public.resolver_correccion_parada(bigint,boolean,text,text)') IS NULL THEN
    RAISE EXCEPTION 'mig NNN chofer 5 · faltan las chofer 2 y 4';
  END IF;
  SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.confirmar_rendicion(date,uuid,text,jsonb,text)');
  IF v IS DISTINCT FROM '7a2d191424eb6cdd2cb3b00cf1d85be9' THEN
    RAISE EXCEPTION 'mig NNN chofer 5 · confirmar_rendicion cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', v;
  END IF;
END
$premisas$;

-- ---------------------------------------------------------------------------
-- 1 · Lo que queda anotado.
-- ---------------------------------------------------------------------------
ALTER TABLE public.rendiciones_control
  ADD COLUMN motivo_incompleta text,
  ADD COLUMN faltaba jsonb,
  ADD COLUMN telefono_ultimo_contacto timestamptz,
  ADD CONSTRAINT rendiciones_control_incompleta CHECK (
    (motivo_incompleta IS NULL) = (faltaba IS NULL)
    AND (motivo_incompleta IS NULL OR length(btrim(motivo_incompleta)) BETWEEN 3 AND 500)
    AND (telefono_ultimo_contacto IS NULL OR motivo_incompleta IS NOT NULL));
COMMENT ON COLUMN public.rendiciones_control.motivo_incompleta IS
  'Por qué se cerró aunque faltaba algo del reparto (lo escribe quien la cierra). NULL: no faltaba nada, o el chofer no usa la pantalla nueva.';
COMMENT ON COLUMN public.rendiciones_control.faltaba IS
  'Qué faltaba al cerrarla: {sin_marcar, sin_mandar, para_revisar, en_hoja}, en cantidades.';
COMMENT ON COLUMN public.rendiciones_control.telefono_ultimo_contacto IS
  'La última vez que se había comunicado el teléfono del chofer cuando se cerró con algo pendiente.';

-- ---------------------------------------------------------------------------
-- 2 · Qué le falta a una caja.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._caja_falta(p_chofer uuid, p_sucursal_id bigint, p_fecha date)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- NULL: no le falta nada, o ese día el chofer no usó la pantalla nueva.
  SELECT x.falta
    FROM (SELECT jsonb_build_object(
                   'sin_marcar', public._reparto_sin_marcar(p_chofer, p_sucursal_id, p_fecha),
                   'sin_mandar', COALESCE((SELECT c.sin_mandar FROM public.reparto_contactos c
                                            WHERE c.chofer_id = p_chofer AND c.sucursal_id = p_sucursal_id AND c.fecha = p_fecha), 0),
                   'para_revisar', (SELECT count(*) FROM public.cobros_para_revisar r
                                     WHERE r.sucursal_id = p_sucursal_id AND r.cobrado_por = p_chofer AND r.fecha = p_fecha AND r.estado = 'pendiente'),
                   'en_hoja', (SELECT count(*) FROM public.paradas_terminadas p
                                WHERE p.sucursal_id = p_sucursal_id AND p.chofer_id = p_chofer AND p.dia = p_fecha
                                  AND p.anulada_at IS NULL AND p.cobro->>'tipo' = 'en_hoja' AND public._parada_en_hoja(p.id))) AS falta
           WHERE EXISTS (SELECT 1 FROM public.reparto_contactos c
                          WHERE c.chofer_id = p_chofer AND c.sucursal_id = p_sucursal_id AND c.fecha = p_fecha)
              OR EXISTS (SELECT 1 FROM public.paradas_terminadas p
                          WHERE p.chofer_id = p_chofer AND p.sucursal_id = p_sucursal_id AND p.hoja_fecha = p_fecha)) x
   WHERE EXISTS (SELECT 1 FROM jsonb_each_text(x.falta) e WHERE e.value <> '0');
$function$;
COMMENT ON FUNCTION public._caja_falta(uuid, bigint, date) IS
  'Lo que le falta del reparto a la caja de un chofer ese día, en cantidades, o NULL. La usa confirmar_rendicion con la rendición tomada.';
REVOKE ALL ON FUNCTION public._caja_falta(uuid, bigint, date) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._caja_falta_texto(p_falta jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- «1 parada sin marcar, 2 paradas sin mandar desde el teléfono y 1 cobro para revisar».
  SELECT CASE WHEN cardinality(t.v) = 1 THEN t.v[1]
              ELSE array_to_string(t.v[1:cardinality(t.v) - 1], ', ') || ' y ' || t.v[cardinality(t.v)] END
    FROM (SELECT array_agg(x.n || CASE WHEN x.n = 1 THEN x.uno ELSE x.varios END ORDER BY x.orden) AS v
            FROM (VALUES
              (1, (p_falta->>'sin_marcar')::integer,   ' parada sin marcar', ' paradas sin marcar'),
              (2, (p_falta->>'sin_mandar')::integer,   ' parada sin mandar desde el teléfono', ' paradas sin mandar desde el teléfono'),
              (3, (p_falta->>'para_revisar')::integer, ' cobro para revisar', ' cobros para revisar'),
              (4, (p_falta->>'en_hoja')::integer,      ' cobro en la hoja sin cargar', ' cobros en la hoja sin cargar')
            ) AS x(orden, n, uno, varios)
           WHERE x.n > 0) t;
$function$;
REVOKE ALL ON FUNCTION public._caja_falta_texto(jsonb) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3 · confirmar_rendicion: lo pregunta antes de cerrar y lo deja anotado.
-- ---------------------------------------------------------------------------
DO $cierre$
DECLARE
  v_def text := pg_get_functiondef('public.confirmar_rendicion(date,uuid,text,jsonb,text)'::regprocedure);
  r     record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ($de$  v_conteo_1     numeric;
BEGIN
$de$, $a$  v_conteo_1     numeric;
  -- Cerrar sin noticias del teléfono: qué faltaba, desde cuándo y por qué se cierra igual.
  v_falta        jsonb;
  v_contacto     timestamptz;
  v_motivo_falta text;
BEGIN
$a$),
    ($de$  -- 3c · Primero se cuenta, después se ve (decisión del dueño 29/12)$de$,
     $a$  -- 3b bis · La pantalla del chofer (decisión del dueño 30/12): si a esta caja le falta algo del reparto, se cierra
  --      sólo diciendo por qué. Con la rendición tomada: lo que está llegando del teléfono espera y ve la caja
  --      cerrada. Antes de mirar lo contado, y sin decir ningún monto. Una que ya está en disconformidad se corrige
  --      como siempre: ya se respondió al cerrarla.
  IF jsonb_typeof(COALESCE(p_gastos_rendicion->'motivo_incompleta', 'null')) NOT IN ('string', 'null') THEN
    RAISE EXCEPTION 'El motivo para cerrar la caja viene con un formato inválido' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM rendiciones_control rc
                  WHERE rc.fecha = p_fecha AND rc.transportista_id = p_transportista_id AND rc.sucursal_id = v_sucursal_id) THEN
    v_falta := public._caja_falta(p_transportista_id, v_sucursal_id, p_fecha);
  END IF;
  IF v_falta IS NOT NULL THEN
    v_motivo_falta := NULLIF(btrim(p_gastos_rendicion->>'motivo_incompleta', E' \t\n\r'), '');
    SELECT max(c.ultimo_contacto) INTO v_contacto FROM reparto_contactos c
     WHERE c.chofer_id = p_transportista_id AND c.sucursal_id = v_sucursal_id;
    IF v_motivo_falta IS NULL THEN
      RAISE EXCEPTION 'A esta caja le falta: %.% Resolvelo, o escribí por qué la cerrás igual. Si no ves dónde escribirlo, actualizá la app.',
        public._caja_falta_texto(v_falta),
        COALESCE(' El teléfono se comunicó por última vez el ' || to_char(v_contacto AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM "a las" HH24:MI') || '.', '')
        USING ERRCODE = '22023';
    ELSIF length(v_motivo_falta) NOT BETWEEN 3 AND 500 THEN
      RAISE EXCEPTION 'Escribí en pocas palabras por qué cerrás la caja si le falta: %', public._caja_falta_texto(v_falta) USING ERRCODE = '22023';
    END IF;
  END IF;

  -- 3c · Primero se cuenta, después se ve (decisión del dueño 29/12)$a$),
    ($de$    fecha, transportista_id, sucursal_id, estado, observaciones, efectivo_contado,
    controlada_at, controlada_por
  )
  VALUES (
    p_fecha, p_transportista_id, v_sucursal_id, p_estado, p_observaciones, v_contado,
    now(), auth.uid()
  )$de$, $a$    fecha, transportista_id, sucursal_id, estado, observaciones, efectivo_contado,
    controlada_at, controlada_por, motivo_incompleta, faltaba, telefono_ultimo_contacto
  )
  VALUES (
    p_fecha, p_transportista_id, v_sucursal_id, p_estado, p_observaciones, v_contado,
    now(), auth.uid(), v_motivo_falta, v_falta, v_contacto
  )$a$)
  ) AS t(de, a) LOOP
    IF (length(v_def) - length(replace(v_def, r.de, ''))) / length(r.de) <> 1 THEN
      RAISE EXCEPTION 'mig NNN chofer 5 · confirmar_rendicion no tiene una sola vez: %', left(r.de, 60);
    END IF;
    v_def := replace(v_def, r.de, r.a);
  END LOOP;
  EXECUTE v_def;
END
$cierre$;

-- Poscondiciones.
DO $post$
DECLARE v text;
BEGIN
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v
    FROM pg_proc p
   WHERE p.oid IN ('public._caja_falta(uuid,bigint,date)'::regprocedure, 'public._caja_falta_texto(jsonb)'::regprocedure)
     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN chofer 5 · quedó expuesta: %', v;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p WHERE p.oid = 'public.confirmar_rendicion(date,uuid,text,jsonb,text)'::regprocedure
                    AND p.prosecdef AND 'search_path=public, pg_temp' = ANY (p.proconfig)
                    AND NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND has_function_privilege('authenticated', p.oid, 'EXECUTE')) THEN
    RAISE EXCEPTION 'mig NNN chofer 5 · confirmar_rendicion perdió sus permisos o su search_path';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE proname = 'confirmar_rendicion' AND pronamespace = 'public'::regnamespace) <> 1 THEN
    RAISE EXCEPTION 'mig NNN chofer 5 · hay más de una confirmar_rendicion';
  END IF;
END
$post$;

NOTIFY pgrst, 'reload schema';

COMMIT;
