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
-- Qué cambia: el trigger rechaza también por el camino del server (una RPC DEFINER, el service_role,
-- una consulta como postgres) el cambio que tocaría una rendición confirmada o resuelta, con el mismo
-- mensaje que por REST: «ya fue controlada: este cambio la reabriría. Un encargado o administrador
-- tiene que reabrirla primero desde Rendiciones». Nunca borra una cerrada: lo único que puede borrar
-- es una fila que no está cerrada (hoy no hay ninguna: la 562 sacó la «pendiente»).
-- Las RPCs que hoy llegan acá ya frenaban antes con su propia guarda de caja (la cancelación de un
-- vale blanco, el cambio de cliente, el cambio de comprobante y las masivas), así que en el uso de
-- hoy no cambia nada: es el freno de fondo para el camino nuevo que se olvide la guarda.
-- Con eso, al volver a cerrar una reabierta, confirmar_rendicion toma siempre la reapertura que la
-- abrió (la última de rendicion_reaperturas): ya no hay otra forma de que una cerrada desaparezca.
--
-- En prod (02/12): 382 rendiciones cerradas, 2 en disconformidad, 0 reaperturas; audit_logs registra 2
-- borrados de rendiciones_control, los dos del 31/10 (antes de la 443) por el camino de REST, que hoy
-- ya rechaza; por el camino del server, ninguno. 0 pedidos sin entregar con fecha de entrega en un día
-- cerrado.
--
-- PREMISAS: el md5 de prosrc de la función (el de prod el 02/12, tras la 566) y su trigger.
-- LOCKS: ninguno nuevo; el orden de locks no cambia (el try-lock compartido sigue sólo para REST).
-- Revertir: la función a su cuerpo de la 562 (está en el ledger).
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
  v text;
BEGIN
  SELECT md5(prosrc) INTO v FROM pg_proc
   WHERE oid = to_regprocedure('public.anular_control_por_cambio_fecha_entrega()');
  IF v IS DISTINCT FROM 'f4719cc67a508c2073fa7dd2f2ca2a19' THEN
    RAISE EXCEPTION 'mig NNN · anular_control_por_cambio_fecha_entrega() cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', v;
  END IF;

  SELECT pg_get_triggerdef(oid) INTO v FROM pg_trigger
   WHERE tgname = 'trg_pedidos_anular_control' AND tgrelid = 'public.pedidos'::regclass;
  IF v IS DISTINCT FROM 'CREATE TRIGGER trg_pedidos_anular_control AFTER UPDATE OF fecha_entrega, estado, transportista_id ON public.pedidos FOR EACH ROW WHEN (((old.fecha_entrega IS DISTINCT FROM new.fecha_entrega) OR (old.estado IS DISTINCT FROM new.estado) OR (old.transportista_id IS DISTINCT FROM new.transportista_id))) EXECUTE FUNCTION anular_control_por_cambio_fecha_entrega()' THEN
    RAISE EXCEPTION 'mig NNN · el trigger trg_pedidos_anular_control cambió (%)', v;
  END IF;
END
$premisas$;

CREATE OR REPLACE FUNCTION public.anular_control_por_cambio_fecha_entrega()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  -- #1342: lo anota pedidos_proteger_columnas cuando el cambio viene por REST.
  v_rest boolean := position(',' || NEW.id || ',' in COALESCE(current_setting('app.pedidos_por_rest', true), '')) > 0;
  v_dia  date;
BEGIN
  -- #1298: el control es del día argentino de la entrega; ::date sobre el
  -- timestamptz cortaba en UTC (de 21 a 24 caía en el día siguiente). Espejo
  -- del bloque de controles de pedidos_proteger_columnas: si cambia uno, el otro.
  IF OLD.fecha_entrega IS NOT NULL
     AND OLD.transportista_id IS NOT NULL
     AND (
       NEW.fecha_entrega IS NULL
       OR (OLD.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date IS DISTINCT FROM (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
       OR (NEW.estado = 'cancelado' AND OLD.estado = 'entregado')
       OR OLD.transportista_id IS DISTINCT FROM NEW.transportista_id
     ) THEN
    v_dia := (OLD.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;
    -- #1342: el BEFORE ya rechazó el control que veía. Si se confirmó después, la
    -- rendición la tiene confirmar_rendicion (exclusiva) o ya está en
    -- rendiciones_control. Compartida: no choca con otra entrega ni con una masiva,
    -- que también la toman compartida. El try no espera: el pedido ya está tomado, y
    -- esperar la rendición después invertiría el orden de confirmar_rendicion y de
    -- las masivas. Los estados son los de control_rendicion_cerrado.
    IF v_rest THEN
      IF NOT pg_try_advisory_xact_lock_shared(public._rendicion_clave(OLD.transportista_id, v_dia, OLD.sucursal_id)) THEN
        RAISE EXCEPTION 'La rendición del % de ese transportista se está controlando o editando en este momento: volvé a intentar en unos segundos.',
          to_char(v_dia, 'DD/MM/YYYY') USING ERRCODE = '40001';
      END IF;
      IF EXISTS (SELECT 1 FROM rendiciones_control
                  WHERE transportista_id = OLD.transportista_id AND sucursal_id = OLD.sucursal_id
                    AND fecha = v_dia AND estado IN ('confirmada', 'resuelta', 'disconformidad')) THEN
        RAISE EXCEPTION 'La rendición del % de ese transportista ya fue controlada: este cambio la reabriría. Un encargado o administrador tiene que reabrirla primero desde Rendiciones.',
          to_char(v_dia, 'DD/MM/YYYY') USING ERRCODE = '42501';
      END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM rendiciones_control
                WHERE transportista_id = OLD.transportista_id AND sucursal_id = OLD.sucursal_id
                  AND fecha = v_dia AND estado = 'disconformidad') THEN
      RAISE EXCEPTION 'La rendición del % de ese transportista está en disconformidad: este cambio la reabriría. Un admin la tiene que resolver primero.',
        to_char(v_dia, 'DD/MM/YYYY') USING ERRCODE = '42501';
    END IF;
    -- #1736: una cerrada tampoco se borra por el camino del server. Se reabre con «Reabrir
    -- control» (motivo, y lo contado queda en rendicion_reaperturas: la 565).
    IF EXISTS (SELECT 1 FROM rendiciones_control
                WHERE transportista_id = OLD.transportista_id AND sucursal_id = OLD.sucursal_id
                  AND fecha = v_dia AND estado IN ('confirmada', 'resuelta')) THEN
      RAISE EXCEPTION 'La rendición del % de ese transportista ya fue controlada: este cambio la reabriría. Un encargado o administrador tiene que reabrirla primero desde Rendiciones.',
        to_char(v_dia, 'DD/MM/YYYY') USING ERRCODE = '42501';
    END IF;
    DELETE FROM rendiciones_control
    WHERE transportista_id = OLD.transportista_id
      AND sucursal_id = OLD.sucursal_id
      AND fecha = v_dia;
  END IF;

  IF NEW.fecha_entrega IS NOT NULL
     AND NEW.transportista_id IS NOT NULL
     AND NEW.estado = 'entregado'
     AND (
       OLD.fecha_entrega IS NULL
       OR (OLD.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date IS DISTINCT FROM (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
       OR OLD.transportista_id IS DISTINCT FROM NEW.transportista_id
     ) THEN
    v_dia := (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;
    IF v_rest THEN
      IF NOT pg_try_advisory_xact_lock_shared(public._rendicion_clave(NEW.transportista_id, v_dia, NEW.sucursal_id)) THEN
        RAISE EXCEPTION 'La rendición del % de ese transportista se está controlando o editando en este momento: volvé a intentar en unos segundos.',
          to_char(v_dia, 'DD/MM/YYYY') USING ERRCODE = '40001';
      END IF;
      IF EXISTS (SELECT 1 FROM rendiciones_control
                  WHERE transportista_id = NEW.transportista_id AND sucursal_id = NEW.sucursal_id
                    AND fecha = v_dia AND estado IN ('confirmada', 'resuelta', 'disconformidad')) THEN
        RAISE EXCEPTION 'La rendición del % de ese transportista ya fue controlada: este cambio la reabriría. Un encargado o administrador tiene que reabrirla primero desde Rendiciones.',
          to_char(v_dia, 'DD/MM/YYYY') USING ERRCODE = '42501';
      END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM rendiciones_control
                WHERE transportista_id = NEW.transportista_id AND sucursal_id = NEW.sucursal_id
                  AND fecha = v_dia AND estado = 'disconformidad') THEN
      RAISE EXCEPTION 'La rendición del % de ese transportista está en disconformidad: este cambio la reabriría. Un admin la tiene que resolver primero.',
        to_char(v_dia, 'DD/MM/YYYY') USING ERRCODE = '42501';
    END IF;
    -- #1736: una entrega nueva en un día cerrado, tampoco (por REST ya lo frenaba el BEFORE).
    IF EXISTS (SELECT 1 FROM rendiciones_control
                WHERE transportista_id = NEW.transportista_id AND sucursal_id = NEW.sucursal_id
                  AND fecha = v_dia AND estado IN ('confirmada', 'resuelta')) THEN
      RAISE EXCEPTION 'La rendición del % de ese transportista ya fue controlada: este cambio la reabriría. Un encargado o administrador tiene que reabrirla primero desde Rendiciones.',
        to_char(v_dia, 'DD/MM/YYYY') USING ERRCODE = '42501';
    END IF;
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
  'Trigger: un cambio de la entrega (día, chofer, entregado → cancelado o una entrega nueva) que tocaría una rendición controlada (confirmada, resuelta o en disconformidad) se rechaza por cualquier camino (#1342, D8, #1736): se reabre primero con «Reabrir control». Sólo borra una fila de control que no está cerrada. Espejo de sus condiciones en pedidos_proteger_columnas (#1175): si cambia una, cambiá la otra.';

COMMIT;
