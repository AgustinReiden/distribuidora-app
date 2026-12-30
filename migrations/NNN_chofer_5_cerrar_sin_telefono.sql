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
-- 4 · Si hay una corrección de plata de esa caja sin resolver, avisa antes de cerrar: cuál es, cuánto se cobró y a cuánto
--     pide corregirlo (decisión del dueño 30/12). No la traba: se cierra igual confirmándolo, y queda quién, cuándo y con
--     cuáles. Quien confirma manda las que vio (correcciones_vistas, los ids que trae el DETAIL del aviso): si después
--     llegó otra, o el chofer cambió una, vuelve a avisar.
--
-- Un chofer que ese día no usó la pantalla nueva no tiene contactos ni paradas terminadas: su caja se cierra como hoy.
-- La que ya está en disconformidad se corrige como siempre: lo que faltaba se respondió al cerrarla.
--
-- ORDEN DE LOCKS: ninguno nuevo. Se mira con la rendición tomada (paso 2 de confirmar_rendicion): una parada que está
-- llegando espera, y al entrar ve la caja cerrada.
-- PREMISAS: el md5 de confirmar_rendicion.
-- Revertir: CREATE OR REPLACE de confirmar_rendicion con el cuerpo de la 617, DROP de _caja_falta, _caja_falta_texto,
--   _caja_correcciones y _cobro_texto, y de las cuatro columnas.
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
  ADD COLUMN correcciones_avisadas jsonb,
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

COMMENT ON COLUMN public.rendiciones_control.correcciones_avisadas IS
  'Las correcciones de plata que estaban sin resolver cuando se cerró, y quién confirmó cerrarla igual: {por, at, motivo, sin_lista, correcciones: [{id, parada_id, pedido_id, cobro, pide, cambia_entrega}]}. sin_lista: escribió por qué la cerraba, pero su pantalla no mandó cuáles vio. NULL: no había ninguna.';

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

CREATE FUNCTION public._cobro_texto(p_cobro jsonb)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- El cobro de una parada, o el que se pide: «$ 500,00 en efectivo y $ 300,00 por transferencia».
  SELECT CASE p_cobro->>'tipo'
    WHEN 'pago' THEN (SELECT string_agg(public._plata_texto(m.monto) || CASE m.forma WHEN 'transferencia' THEN ' por ' WHEN 'tarjeta' THEN ' con ' ELSE ' en ' END || m.forma, ' y ' ORDER BY m.forma)
                        FROM (SELECT e->>'forma_pago' AS forma, sum((e->>'monto')::numeric) AS monto FROM jsonb_array_elements(p_cobro->'metodos') e GROUP BY 1) m)
    WHEN 'en_hoja' THEN 'lo que dice la hoja'
    ELSE public._plata_texto(0) END;
$function$;
REVOKE ALL ON FUNCTION public._cobro_texto(jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._caja_correcciones(p_chofer uuid, p_sucursal_id bigint, p_fecha date)
RETURNS TABLE(id bigint, parada_id bigint, pedido_id bigint, cliente text, cobro text, pide text, cambia_entrega boolean)
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Las correcciones de plata sin resolver de esa caja: la del día en que entró el cobro, que no siempre es el de la parada.
  SELECT c.id, p.id, p.pedido_id, k.nombre_fantasia::text, public._cobro_texto(p.cobro), public._cobro_texto(c.propuesta->'cobro'), m.cambia_entrega
    FROM public.paradas_correcciones c
    JOIN public.paradas_terminadas p ON p.id = c.parada_id
    CROSS JOIN LATERAL public._correccion_mirar(c.id) m
    LEFT JOIN public.clientes k ON k.id = p.cliente_id
   WHERE c.sucursal_id = p_sucursal_id AND c.estado = 'pendiente' AND p.chofer_id = p_chofer AND m.mueve_plata AND m.fecha_cobro = p_fecha;
$function$;
COMMENT ON FUNCTION public._caja_correcciones(uuid, bigint, date) IS
  'Las correcciones de plata sin resolver de la caja de un chofer ese día. La usa confirmar_rendicion para avisar antes de cerrar.';
REVOKE ALL ON FUNCTION public._caja_correcciones(uuid, bigint, date) FROM PUBLIC, anon, authenticated;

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
  -- Y con una corrección de plata sin resolver.
  v_vistas       bigint[];
  v_correcciones jsonb;
  v_sin_ver      boolean;
  v_cuales       text;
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
    ($de$  -- 4 · lo que vio el modal: los gastos, los pagos al personal (gastos 5) y$de$,
     $a$  -- 3d · Una corrección de plata de esta caja sin resolver (decisión del dueño 30/12): avisa y no traba. Después de
  --      contar, porque dice montos. Confirma quien manda las que vio, y si falta alguna vuelve a avisar. Sin esa
  --      lista, vale haber escrito por qué se cierra igual, si no es la respuesta a algo que le falta a la caja.
  IF jsonb_typeof(COALESCE(p_gastos_rendicion->'correcciones_vistas', 'null')) <> 'null' THEN
    IF jsonb_typeof(p_gastos_rendicion->'correcciones_vistas') <> 'array'
       OR jsonb_path_exists(p_gastos_rendicion, '$.correcciones_vistas[*] ? (@.type() != "number" || @ < 1 || @ > 999999999999999 || @ != @.floor())') THEN
      RAISE EXCEPTION 'Las correcciones que se vieron vienen con un formato inválido' USING ERRCODE = '22023';
    END IF;
    v_vistas := ARRAY(SELECT (e #>> '{}')::numeric::bigint FROM jsonb_array_elements(p_gastos_rendicion->'correcciones_vistas') e);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM rendiciones_control rc
                  WHERE rc.fecha = p_fecha AND rc.transportista_id = p_transportista_id AND rc.sucursal_id = v_sucursal_id) THEN
    SELECT jsonb_agg(to_jsonb(x) - 'cliente' ORDER BY x.id), bool_or(x.id <> ALL (COALESCE(v_vistas, '{}'))),
           string_agg(format('en la boleta #%s de %s cobró %s y el chofer pide %s', x.pedido_id, x.cliente, x.cobro,
                             CASE WHEN x.pide <> x.cobro THEN 'corregirlo a ' || x.pide WHEN x.cambia_entrega THEN 'corregir lo que se entregó' ELSE 'otro cambio en esa parada' END), '; ' ORDER BY x.id)
      INTO v_correcciones, v_sin_ver, v_cuales
      FROM public._caja_correcciones(p_transportista_id, v_sucursal_id, p_fecha) x;
  END IF;
  IF v_correcciones IS NOT NULL THEN
    v_motivo_falta := NULLIF(btrim(p_gastos_rendicion->>'motivo_incompleta', E' \t\n\r'), '');
    IF v_sin_ver AND NOT (v_vistas IS NULL AND v_falta IS NULL AND COALESCE(length(v_motivo_falta) BETWEEN 3 AND 500, false)) THEN
      RAISE EXCEPTION 'Esta caja tiene %: %. Resolvelo antes de cerrarla, o confirmá que la cerrás igual: para aceptarlo después hay que reabrir la caja. Si no ves dónde confirmarlo, actualizá la app.',
        CASE jsonb_array_length(v_correcciones) WHEN 1 THEN 'una corrección de plata sin resolver' ELSE jsonb_array_length(v_correcciones) || ' correcciones de plata sin resolver' END, v_cuales
        USING ERRCODE = '22023', HINT = 'correcciones_pendientes', DETAIL = v_correcciones::text;
    ELSIF v_falta IS NULL AND length(v_motivo_falta) NOT BETWEEN 3 AND 500 THEN
      RAISE EXCEPTION 'Escribí en pocas palabras por qué cerrás la caja igual' USING ERRCODE = '22023';
    END IF;
    v_correcciones := jsonb_strip_nulls(jsonb_build_object('por', auth.uid(), 'at', now(), 'motivo', v_motivo_falta,
      'sin_lista', CASE WHEN v_vistas IS NULL THEN true END, 'correcciones', v_correcciones));
    IF v_falta IS NULL THEN v_motivo_falta := NULL; END IF;
  END IF;

  -- 4 · lo que vio el modal: los gastos, los pagos al personal (gastos 5) y$a$),
    ($de$    fecha, transportista_id, sucursal_id, estado, observaciones, efectivo_contado,
    controlada_at, controlada_por
  )
  VALUES (
    p_fecha, p_transportista_id, v_sucursal_id, p_estado, p_observaciones, v_contado,
    now(), auth.uid()
  )$de$, $a$    fecha, transportista_id, sucursal_id, estado, observaciones, efectivo_contado,
    controlada_at, controlada_por, motivo_incompleta, faltaba, telefono_ultimo_contacto, correcciones_avisadas
  )
  VALUES (
    p_fecha, p_transportista_id, v_sucursal_id, p_estado, p_observaciones, v_contado,
    now(), auth.uid(), v_motivo_falta, v_falta, v_contacto, v_correcciones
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
   WHERE p.oid IN ('public._caja_falta(uuid,bigint,date)'::regprocedure, 'public._caja_falta_texto(jsonb)'::regprocedure,
                   'public._caja_correcciones(uuid,bigint,date)'::regprocedure, 'public._cobro_texto(jsonb)'::regprocedure)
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
