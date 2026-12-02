-- =========================================================================
-- NNN · OLA 3 · UN CAMBIO DE ENTREGA NO BORRA UNA RENDICIÓN CERRADA (#1736, parte de #1690)
--
-- Se aplica en LF, sobre la 566. Ensayo: scripts/test-ola3-rendicion-cambio-fecha.sql (sin esta
-- migración falla; con ella, ENSAYO OK).
--
-- El problema: anular_control_por_cambio_fecha_entrega (AFTER UPDATE de pedidos) BORRABA la fila
-- confirmada o resuelta de rendiciones_control cuando el cambio (la fecha o el día de la entrega,
-- entregado → cancelado, el chofer, o una entrega nueva en ese día) no venía por REST: sin motivo,
-- sin fila en rendicion_reaperturas y perdiendo lo contado. Por REST ya rechazaba (#1342), y la
-- disconformidad ya se rechazaba por todos los caminos (T5, D8).
--
-- Desde la 565 (decisión del dueño 01/12) una rendición cerrada se reabre sólo con «Reabrir control»
-- (desmarcar_rendicion_controlada): con motivo, el encargado sólo la que cerró él y hasta 7 días, el
-- admin sin límite, y lo contado queda en rendicion_reaperturas. Este trigger era la puerta de atrás.
--
-- Qué cambia:
--  1 · El trigger frena por CUALQUIER camino (REST, una RPC DEFINER, el service_role, SQL del server)
--      el cambio que tocaría una rendición cerrada. Lo decide _rendicion_frenar_cambio_entrega, con un
--      mensaje por estado: confirmada (quién la cerró y quién la puede reabrir: el encargado, sólo las
--      que cerró él y hasta 7 días después; si no, un admin), resuelta (un admin deshace la resolución
--      y después la reabre) y en disconformidad (se cierra resolviéndola, o un admin la reabre). Nunca borra una cerrada: el DELETE queda
--      para una fila que no está cerrada (hoy no hay ninguna: la 562 sacó la «pendiente»). Con eso, al
--      volver a cerrar una reabierta, confirmar_rendicion toma siempre la reapertura que la abrió.
--  2 · Sólo frena lo que la rendición cuenta: la entrega de un pedido entregado que no es vale blanco
--      (la misma regla que _rendicion_entregas). Cancelar un vale blanco, o mover un pedido no entregado
--      con una fecha de entrega vieja, no toca ninguna rendición y pasa. pedidos_proteger_columnas (el
--      BEFORE de REST, su espejo) suma la misma condición, y su comentario ya no dice que el server
--      borra por diseño. Nada más de esa función cambia.
--  3 · La carrera con el cierre (#1744): la rendición del día se toma compartida y sin esperar
--      (pg_try_advisory_xact_lock_shared de _rendicion_clave, 40001 si no se puede) por todos los
--      caminos, no sólo por REST. confirmar_rendicion la toma exclusiva: si está cerrando, el cambio
--      da 40001 («volvé a intentar»); si el cambio la tomó primero, el cierre espera al COMMIT y ve la
--      entrega ya movida. Como el try no espera, no invierte ningún orden de locks: las masivas ya la
--      tienen compartida (la vuelven a pedir en la misma transacción) y las RPC que toman el pedido
--      antes no quedan esperando la rendición. Cubre la carrera de toda entrega que la rendición
--      cuenta; la guarda de caja propia de cada RPC (ultima_fecha_caja_cerrada) sigue igual.
--  4 · D2 (decisión del dueño 02/12): el ADMIN reabre también una disconformidad con «Reabrir control»
--      (desmarcar_rendicion_controlada), sin límite de días y con motivo; queda en rendicion_reaperturas
--      con lo contado, como la confirmada (la 565). Una resuelta se reabre en dos pasos: deshacer la
--      resolución (anula los faltantes y sus gastos y la deja en disconformidad) y reabrirla. El
--      encargado sigue sin reabrir una disconformidad. La guarda de los faltantes vivos queda como
--      estaba: con una línea viva no se reabre (FALT-*).
--  5 · Decisión del dueño (02/12): al reabrir una disconformidad, la nota del desacuerdo
--      (observaciones) y disconformidad_at quedan con la reapertura (rendicion_reaperturas, dos columnas
--      nuevas, nulas en las demás), y obtener_resumen_rendiciones devuelve las reaperturas de cada día
--      (reaperturas, jsonb: cuándo, motivo, estado de antes, lo contado y la nota del desacuerdo; sin
--      quién, sin datos de clientes) para que la tarjeta de la rendición las muestre. Cambia su RETURNS
--      TABLE: DROP y CREATE, como la 565; un bundle viejo no lee la columna nueva.
--
-- En prod (02/12): 382 rendiciones cerradas, 2 en disconformidad, 0 reaperturas; audit_logs registra 2
-- borrados de rendiciones_control, los dos del 31/10 (antes de la 443) por el camino de REST, que hoy
-- ya rechaza; por el camino del server, ninguno. 0 pedidos sin entregar con fecha de entrega en un día
-- cerrado.
--
-- PREMISAS: el md5 de prosrc de las cuatro funciones (los de prod el 02/12, tras la 566), el trigger,
-- que el helper no exista y que las columnas nuevas tampoco.
-- LOCKS: ningún orden nuevo (el try no espera).
-- Revertir: las cuatro funciones a su cuerpo de antes (están en el ledger: el trigger y el BEFORE de la
-- 562, desmarcar y el resumen de la 565), DROP del helper y de las dos columnas.
-- LOCKS: además, ACCESS EXCLUSIVE sobre rendicion_reaperturas (el ALTER), con lock_timeout.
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
    ('public.anular_control_por_cambio_fecha_entrega()', 'f4719cc67a508c2073fa7dd2f2ca2a19'),
    ('public.pedidos_proteger_columnas()',               'c960f2e5517ce4d6ebef5c3be74b2977'),
    ('public.desmarcar_rendicion_controlada(date,uuid,text)', '8cb8fe7784c544f5eccdc95bce237a1d'),
    ('public.obtener_resumen_rendiciones(date,date,uuid)', 'bbac6f798f6fd191154783dbf0d3fc88')
  ) AS t(f, h)
  LOOP
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure(r.f);
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'rendicion_reaperturas'
               AND column_name IN ('disconformidad_observaciones', 'disconformidad_at')) THEN
    RAISE EXCEPTION 'mig NNN · las columnas de la disconformidad en rendicion_reaperturas ya existen';
  END IF;

  IF to_regprocedure('public._rendicion_frenar_cambio_entrega(uuid,bigint,date)') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · _rendicion_frenar_cambio_entrega ya existe';
  END IF;

  SELECT pg_get_triggerdef(oid) INTO v FROM pg_trigger
   WHERE tgname = 'trg_pedidos_anular_control' AND tgrelid = 'public.pedidos'::regclass;
  IF v IS DISTINCT FROM 'CREATE TRIGGER trg_pedidos_anular_control AFTER UPDATE OF fecha_entrega, estado, transportista_id ON public.pedidos FOR EACH ROW WHEN (((old.fecha_entrega IS DISTINCT FROM new.fecha_entrega) OR (old.estado IS DISTINCT FROM new.estado) OR (old.transportista_id IS DISTINCT FROM new.transportista_id))) EXECUTE FUNCTION anular_control_por_cambio_fecha_entrega()' THEN
    RAISE EXCEPTION 'mig NNN · el trigger trg_pedidos_anular_control cambió (%)', v;
  END IF;
END
$premisas$;

-- Parche por ancla: cada ancla tiene que aparecer exactamente las veces que se espera.
CREATE OR REPLACE FUNCTION pg_temp.cf_parche(p_def text, p_viejo text, p_nuevo text, p_veces int)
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
-- 1 y 3 · el freno, con la rendición tomada
-- -------------------------------------------------------------------------
CREATE FUNCTION public._rendicion_frenar_cambio_entrega(p_transportista_id uuid, p_sucursal_id bigint, p_dia date)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path = public, pg_temp
AS $function$
DECLARE
  r      record;
  v_dia  text := to_char(p_dia, 'DD/MM/YYYY');
  v_quien text;
BEGIN
  -- #1342 / #1744: la rendición compartida, sin esperar. confirmar_rendicion la tiene exclusiva
  -- mientras cierra; esperarla acá, con el pedido ya tomado, invertiría su orden de locks.
  IF NOT pg_try_advisory_xact_lock_shared(public._rendicion_clave(p_transportista_id, p_dia, p_sucursal_id)) THEN
    RAISE EXCEPTION 'La rendición del % de ese transportista se está controlando o editando en este momento: volvé a intentar en unos segundos.',
      v_dia USING ERRCODE = '40001';
  END IF;

  SELECT rc.estado, rc.controlada_por, pe.rol INTO r
    FROM rendiciones_control rc
    LEFT JOIN perfiles pe ON pe.id = rc.controlada_por
   WHERE rc.transportista_id = p_transportista_id AND rc.sucursal_id = p_sucursal_id AND rc.fecha = p_dia;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  -- D8 (T5): se cierra resolviéndola; desde #1736 (decisión del dueño 02/12) un admin también la reabre.
  IF r.estado = 'disconformidad' THEN
    RAISE EXCEPTION 'La rendición del % de ese transportista está en disconformidad: este cambio la reabriría. Se cierra resolviéndola, o un admin la reabre primero desde Rendiciones, con el motivo.',
      v_dia USING ERRCODE = '42501';
  -- #1547: una resuelta no se reabre directo; un admin deshace la resolución (vuelve a disconformidad)
  -- y después la reabre (#1736, decisión del dueño 02/12).
  ELSIF r.estado = 'resuelta' THEN
    RAISE EXCEPTION 'La rendición del % de ese transportista ya está resuelta: este cambio la reabriría. Un admin tiene que deshacer la resolución y después reabrirla desde Rendiciones, con el motivo.',
      v_dia USING ERRCODE = '42501';
  -- #1736 y la 565: se reabre con «Reabrir control», con motivo. Quién la cerró va por su rol, no por
  -- su nombre (un mensaje de trigger no muestra datos de otros: check-mensajes-trigger).
  ELSIF r.estado = 'confirmada' THEN
    v_quien := CASE
                 WHEN auth.uid() IS NOT NULL AND r.controlada_por = auth.uid() THEN 'la cerraste vos'
                 WHEN r.rol = 'admin' THEN 'la cerró un admin'
                 WHEN r.rol = 'encargado' THEN 'la cerró un encargado'
                 ELSE 'la cerró otra persona'
               END;
    RAISE EXCEPTION 'La rendición del % de ese transportista ya fue controlada (%): este cambio la reabriría. Reabrila primero desde Rendiciones con el motivo: un encargado reabre sólo las que cerró él, hasta 7 días después; si no, la reabre un admin.',
      v_dia, v_quien USING ERRCODE = '42501';
  END IF;
END;
$function$;

-- Sólo la llama el trigger (DEFINER).
REVOKE ALL ON FUNCTION public._rendicion_frenar_cambio_entrega(uuid, bigint, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._rendicion_frenar_cambio_entrega(uuid, bigint, date) TO service_role;

COMMENT ON FUNCTION public._rendicion_frenar_cambio_entrega(uuid, bigint, date) IS
  '#1736: toma la rendición del día compartida y sin esperar (40001) y rechaza, con el motivo según su estado, un cambio de entrega que tocaría una rendición cerrada. La llama anular_control_por_cambio_fecha_entrega.';

-- -------------------------------------------------------------------------
-- 1, 2 y 3 · el trigger
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.anular_control_por_cambio_fecha_entrega()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_dia  date;
BEGIN
  -- #1298: el control es del día argentino de la entrega; ::date sobre el
  -- timestamptz cortaba en UTC (de 21 a 24 caía en el día siguiente). Espejo
  -- del bloque de controles de pedidos_proteger_columnas: si cambia uno, el otro.
  -- #1736: sólo lo que la rendición cuenta, como _rendicion_entregas: un pedido
  -- entregado que no es vale blanco.
  IF OLD.fecha_entrega IS NOT NULL
     AND OLD.transportista_id IS NOT NULL
     AND OLD.estado = 'entregado' AND COALESCE(OLD.tipo_factura, 'ZZ') <> 'VB'
     AND (
       NEW.fecha_entrega IS NULL
       OR (OLD.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date IS DISTINCT FROM (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
       OR (NEW.estado = 'cancelado' AND OLD.estado = 'entregado')
       OR OLD.transportista_id IS DISTINCT FROM NEW.transportista_id
     ) THEN
    v_dia := (OLD.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;
    -- #1342 / #1736: por todos los caminos, con la rendición tomada (el BEFORE de REST ya
    -- rechazó lo que veía; esto cubre el server y la carrera con un cierre).
    PERFORM public._rendicion_frenar_cambio_entrega(OLD.transportista_id, OLD.sucursal_id, v_dia);
    -- Nunca una cerrada: el freno ya rechazó.
    DELETE FROM rendiciones_control
    WHERE transportista_id = OLD.transportista_id
      AND sucursal_id = OLD.sucursal_id
      AND fecha = v_dia;
  END IF;

  IF NEW.fecha_entrega IS NOT NULL
     AND NEW.transportista_id IS NOT NULL
     AND NEW.estado = 'entregado' AND COALESCE(NEW.tipo_factura, 'ZZ') <> 'VB'
     AND (
       OLD.fecha_entrega IS NULL
       OR (OLD.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date IS DISTINCT FROM (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
       OR OLD.transportista_id IS DISTINCT FROM NEW.transportista_id
     ) THEN
    v_dia := (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;
    PERFORM public._rendicion_frenar_cambio_entrega(NEW.transportista_id, NEW.sucursal_id, v_dia);
    DELETE FROM rendiciones_control
    WHERE transportista_id = NEW.transportista_id
      AND sucursal_id = NEW.sucursal_id
      AND fecha = v_dia;
  END IF;

  RETURN NEW;
END;
$function$;

-- Una función de trigger no necesita EXECUTE para nadie (la invoca el executor).
REVOKE ALL ON FUNCTION public.anular_control_por_cambio_fecha_entrega() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION public.anular_control_por_cambio_fecha_entrega() IS
  'Trigger: un cambio de la entrega que la rendición cuenta (un entregado que no es vale blanco: su día, su chofer, su cancelación o una entrega nueva) que tocaría una rendición cerrada se rechaza por cualquier camino, con la rendición tomada (#1342, D8, #1736): se reabre primero con «Reabrir control». Sólo borra una fila de control que no está cerrada. Espejo de sus condiciones en pedidos_proteger_columnas (#1175): si cambia una, cambiá la otra.';

-- -------------------------------------------------------------------------
-- 2 · el espejo de REST: la misma condición y el comentario al día
-- -------------------------------------------------------------------------
DO $espejo$
DECLARE
  v_def text := pg_get_functiondef('public.pedidos_proteger_columnas()'::regprocedure);
BEGIN
  v_def := pg_temp.cf_parche(v_def,
    E'misma sesión): si cambia una, cambiá la otra. El server (DEFINER) no pasa por\n'
    '  -- acá y sigue borrando por diseño. Un cambio',
    E'misma sesión): si cambia una, cambiá la otra. El server (DEFINER) no pasa por\n'
    '  -- acá: lo frena el AFTER, que desde #1736 no borra una cerrada por ningún camino y\n'
    '  -- mira, como éste, sólo lo que la rendición cuenta (entregado, no vale blanco). Un cambio', 1);
  v_def := pg_temp.cf_parche(v_def,
    E'    IF OLD.fecha_entrega IS NOT NULL AND OLD.transportista_id IS NOT NULL\n'
    '       AND (NEW.fecha_entrega IS NULL',
    E'    IF OLD.fecha_entrega IS NOT NULL AND OLD.transportista_id IS NOT NULL\n'
    '       AND OLD.estado = ''entregado'' AND COALESCE(OLD.tipo_factura, ''ZZ'') <> ''VB''\n'
    '       AND (NEW.fecha_entrega IS NULL', 1);
  v_def := pg_temp.cf_parche(v_def,
    E'    IF NEW.fecha_entrega IS NOT NULL AND NEW.transportista_id IS NOT NULL AND NEW.estado = ''entregado''\n',
    E'    IF NEW.fecha_entrega IS NOT NULL AND NEW.transportista_id IS NOT NULL AND NEW.estado = ''entregado''\n'
    '       AND COALESCE(NEW.tipo_factura, ''ZZ'') <> ''VB''\n', 1);
  EXECUTE v_def;
END
$espejo$;

-- -------------------------------------------------------------------------
-- 5 · las columnas (antes de desmarcar, que las llena). Tabla sólo de server: sin grants nuevos.
-- -------------------------------------------------------------------------
LOCK TABLE public.rendicion_reaperturas IN ACCESS EXCLUSIVE MODE;
ALTER TABLE public.rendicion_reaperturas
  ADD COLUMN disconformidad_observaciones text,
  ADD COLUMN disconformidad_at timestamptz,
  ADD CONSTRAINT rendicion_reaperturas_disconformidad
    CHECK (estado_anterior = 'disconformidad' OR (disconformidad_observaciones IS NULL AND disconformidad_at IS NULL));
COMMENT ON COLUMN public.rendicion_reaperturas.disconformidad_observaciones IS
  '#1736 (decisión del dueño 02/12): la nota del desacuerdo de la disconformidad que se reabrió (NULL en las demás).';
COMMENT ON COLUMN public.rendicion_reaperturas.disconformidad_at IS
  '#1736 (decisión del dueño 02/12): cuándo quedó en disconformidad la que se reabrió (NULL en las demás).';

-- -------------------------------------------------------------------------
-- 4 · D2: el admin reabre una disconformidad
-- -------------------------------------------------------------------------
DO $desmarcar$
DECLARE
  v_def text := pg_get_functiondef('public.desmarcar_rendicion_controlada(date,uuid,text)'::regprocedure);
BEGIN
  v_def := pg_temp.cf_parche(v_def,
    E'                AND rc.sucursal_id = v_sucursal_id AND rc.estado = ''disconformidad'') THEN\n'
    '    RAISE EXCEPTION ''Una rendición en disconformidad no se reabre: se cierra resolviéndola (imputá la diferencia a alguien o dejala como saldo con una nota de por qué)''',
    E'                AND rc.sucursal_id = v_sucursal_id AND rc.estado = ''disconformidad'') AND NOT es_admin() THEN\n    -- #1736 (decisión del dueño 02/12): el admin sí, sin límite de días y con motivo (abajo).\n'
    '    RAISE EXCEPTION ''Una rendición en disconformidad la reabre sólo un admin: si no, se cierra resolviéndola (imputá la diferencia a alguien o dejala como saldo con una nota de por qué)''', 1);
  -- 5 · la nota del desacuerdo y su momento quedan con la reapertura (sólo de una disconformidad).
  v_def := pg_temp.cf_parche(v_def,
    E'controlada_por, reabierta_por, motivo)\n',
    E'controlada_por, reabierta_por, motivo,\n'
    '                                     disconformidad_observaciones, disconformidad_at)\n', 1);
  v_def := pg_temp.cf_parche(v_def,
    E'auth.uid(), btrim(p_motivo)\n',
    E'auth.uid(), btrim(p_motivo),\n'
    '         CASE WHEN rc.estado = ''disconformidad'' THEN rc.observaciones END,\n'
    '         CASE WHEN rc.estado = ''disconformidad'' THEN rc.disconformidad_at END\n', 1);
  EXECUTE v_def;
END
$desmarcar$;

-- -------------------------------------------------------------------------
-- 5 · las reaperturas en el resumen de la rendición
-- -------------------------------------------------------------------------
DO $resumen$
DECLARE
  v_def text := pg_get_functiondef('public.obtener_resumen_rendiciones(date,date,uuid)'::regprocedure);
BEGIN
  v_def := pg_temp.cf_parche(v_def,
    'efectivo_contado_original numeric, contado_corregido_motivo text)',
    'efectivo_contado_original numeric, contado_corregido_motivo text, reaperturas jsonb)', 1);
  v_def := pg_temp.cf_parche(v_def,
    E'    rc.contado_corregido_motivo::text AS contado_corregido_motivo\n',
    E'    rc.contado_corregido_motivo::text AS contado_corregido_motivo,\n'
    '    -- #1736 (decisión del dueño 02/12): las reaperturas del día, con la nota del desacuerdo si era una\n'
    '    -- disconformidad. Sin quién la reabrió ni datos de clientes (el chofer también lo ve).\n'
    '    (SELECT jsonb_agg(jsonb_build_object(''reabierta_at'', r.reabierta_at, ''motivo'', r.motivo,\n'
    '                                         ''estado_anterior'', r.estado_anterior,\n'
    '                                         ''efectivo_contado'', r.efectivo_contado,\n'
    '                                         ''disconformidad_observaciones'', r.disconformidad_observaciones,\n'
    '                                         ''disconformidad_at'', r.disconformidad_at) ORDER BY r.id)\n'
    '       FROM rendicion_reaperturas r\n'
    '      WHERE r.sucursal_id = v_sucursal_id AND r.transportista_id = fa.t_id AND r.fecha = fa.f) AS reaperturas\n', 1);
  v_def := pg_temp.cf_parche(v_def, 'CREATE OR REPLACE FUNCTION', 'CREATE FUNCTION', 1);
  DROP FUNCTION public.obtener_resumen_rendiciones(date, date, uuid);
  EXECUTE v_def;
END
$resumen$;
REVOKE ALL ON FUNCTION public.obtener_resumen_rendiciones(date, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.obtener_resumen_rendiciones(date, date, uuid) TO authenticated, service_role;

COMMIT;
