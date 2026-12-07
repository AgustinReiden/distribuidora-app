-- =========================================================================
-- NNN · OLA 3 · EL RETIRO EN DEPÓSITO ENTRA EN LA RENDICIÓN DE QUIEN LO MARCÓ (Rend-B10 y VTA-11; parte de #1522)
--
-- Se aplica en LF. Ensayo: scripts/test-ola3-rendicion-retiros.sql (sin esta migración falla; con ella,
-- ENSAYO OK).
--
-- Decisiones del dueño (07/12):
--  · Rend-B10, opción B: un pedido que el cliente retira en el depósito (pedidos.retiro_deposito, sin chofer
--    por CHECK) entra en la rendición de quien lo marcó entregado (pedidos.entregado_por, que escribe
--    trg_pedidos_registrar_entrega desde la 491), del día de su entrega. Con un retiro de $ 80.000 que marca
--    Ana, su rendición dice «entregado $ 80.000». Lo que entrega en efectivo no cambia: sale de los cobros
--    (_rendicion_pagos), y el cobro del retiro ya cae en la caja de quien lo cargó (pagos.cobrado_por).
--  · VTA-11, opción B: «Revertir entrega» de un retiro cuya rendición (la de entregado_por) está cerrada se
--    rechaza igual que la de un chofer («reabrila primero»). Es el mismo freno de la 567 con la rendición
--    del retiro: también cancelarlo, cambiarle el día o pasarle un chofer, por REST o por el server.
--  · Los retiros entregados ANTES de esta migración: v_opcion, abajo (A, B o C). PENDIENTE DEL DUEÑO: el
--    archivo trae 'A' (la recomendada) para que el CI corra; si el dueño elige otra, se cambia esa línea y
--    cambian el md5 y los bytes.
--      A · ninguno entra: sólo cuentan los que se marquen entregados después de la migración.
--      B · todos entran (los de un día ya cerrado quedan con la foto vieja, distinta de lo vivo).
--      C · entran los de un día cuya rendición sigue abierta; los de un día cerrado, no.
--    Los que no entran quedan en rendicion_retiros_fuera con su entregado_at: si después se revierte y se
--    vuelve a entregar, es otra entrega (otro entregado_at) y cuenta.
--
-- Qué cambia:
--  1 · _rendicion_entregas cuenta el retiro (no vale blanco) en la rendición de entregado_por. De ella salen
--      el cierre («nada que rendir»), su foto (total_entregado_confirmado), el resumen de Rendiciones, el piso
--      de fecha de un gasto o un pago de la rendición (_fecha_rendicion_validar_piso) y las rendiciones
--      pendientes del resumen del bot: ninguna se toca.
--  2 · anular_control_por_cambio_fecha_entrega (el AFTER de la entrega, todos los caminos) frena y anula el
--      control de la rendición del retiro, como la del chofer. El freno mira la rendición aunque el retiro
--      sea de los de antes que no entran (VTA-11 no distingue). Su trigger (trg_pedidos_anular_control) mira
--      además la marca de retiro: ponérsela a una entrega vieja sin chofer la pasa a esa rendición sin cambiar
--      la fecha, el estado ni el chofer, y sin esto entraba en una rendición cerrada (329 entregas así en prod).
--  3 · pedidos_proteger_columnas (su espejo de REST): lo mismo, con el mensaje temprano.
--  4 · cambiar_tipo_factura_pedido toma la rendición del retiro, como la del chofer (#1744, la 575).
--  · rendicion_retiros_fuera: tabla sólo de server (sin policies ni grants).
--
-- Lo que queda como está, a propósito:
--  · Un entregado sin chofer que no es retiro (anterior al retiro en depósito, octubre) sigue sin rendición.
--  · _rendicion_frenar_cambio_entrega y control_rendicion_cerrado reciben la rendición por parámetro: no
--    cambian (su mensaje dice «de ese transportista»).
--  · Las masivas siempre ponen chofer: un retiro que pasa por ellas deja de serlo, y el trigger frena las dos
--    rendiciones.
--  · Quién cierra la rendición de un encargado: un admin (confirmar_rendicion, como hoy).
--
-- PREMISAS: el md5 de prosrc de lo que se reemplaza y de los dos triggers en los que se apoya (los de prod el
-- 07/12, en la 575), el de la definición de trg_pedidos_anular_control, que cada ancla aparezca una sola vez
-- y que la tabla no exista.
-- LOCKS: ningún orden nuevo. Los CREATE OR REPLACE toman el lock de pg_proc de cada función: con lock_timeout.
-- Revertir: las cuatro funciones y trg_pedidos_anular_control a lo de antes (en el ledger y en la foto del
-- esquema) y DROP TABLE rendicion_retiros_fuera.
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
    ('public._rendicion_entregas(bigint,date,date)',                       'e82763e0833a54a3aea0b967aaba66cc'),
    ('public.anular_control_por_cambio_fecha_entrega()',                   '55c982e6b2aab8b9cbb666af504cdb28'),
    ('public.pedidos_proteger_columnas()',                                 'c3a1d1854e4a6f31e4138e03389bbe95'),
    ('public.cambiar_tipo_factura_pedido(bigint,character varying,uuid)', '2f73746b0e2aa2d3105fe547d1b9ad72'),
    ('public.pedidos_registrar_entrega()',                                 'ad789af7c454f6832096a1c1f9a16489'),
    ('public.pedidos_entrega_con_chofer()',                                '74779d5221b0fac3f826ab805255b1d2')
  ) AS t(f, h)
  LOOP
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure(r.f);
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
  IF to_regclass('public.rendicion_retiros_fuera') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · rendicion_retiros_fuera ya existe';
  END IF;
END
$premisas$;

-- Parche por ancla (el de la 567 y la 575): cada ancla tiene que aparecer exactamente las veces que se espera.
CREATE OR REPLACE FUNCTION pg_temp.rr_parche(p_def text, p_viejo text, p_nuevo text, p_veces int)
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
-- 0 · Los retiros de antes que no entran (decisión pendiente del dueño: v_opcion)
-- -------------------------------------------------------------------------
CREATE TABLE public.rendicion_retiros_fuera (
  pedido_id    bigint PRIMARY KEY REFERENCES public.pedidos(id) ON DELETE CASCADE,
  entregado_at timestamptz
);
COMMENT ON TABLE public.rendicion_retiros_fuera IS
  'Retiros en depósito entregados antes de la migración NNN que no entran en la rendición de quien los marcó (Rend-B10). Cuentan otra vez si se vuelven a entregar (otro entregado_at). Sólo de server.';
ALTER TABLE public.rendicion_retiros_fuera ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.rendicion_retiros_fuera FROM PUBLIC, anon, authenticated;

DO $retiros_viejos$
DECLARE
  -- PENDIENTE DEL DUEÑO: 'A' (ninguno de antes entra), 'B' (todos entran) o 'C' (sólo los de un día abierto).
  v_opcion CONSTANT text := 'A';
BEGIN
  IF v_opcion NOT IN ('A', 'B', 'C') THEN
    RAISE EXCEPTION 'mig NNN · opción de los retiros de antes desconocida: %', v_opcion;
  END IF;

  IF v_opcion = 'A' THEN
    INSERT INTO public.rendicion_retiros_fuera (pedido_id, entregado_at)
    SELECT pd.id, pd.entregado_at
      FROM public.pedidos pd
     WHERE pd.estado = 'entregado' AND pd.retiro_deposito;
  ELSIF v_opcion = 'C' THEN
    -- Cerrado como lo ve el freno (_rendicion_frenar_cambio_entrega): confirmada, resuelta o en disconformidad.
    INSERT INTO public.rendicion_retiros_fuera (pedido_id, entregado_at)
    SELECT pd.id, pd.entregado_at
      FROM public.pedidos pd
     WHERE pd.estado = 'entregado' AND pd.retiro_deposito
       AND EXISTS (SELECT 1 FROM public.rendiciones_control rc
                    WHERE rc.transportista_id = pd.entregado_por
                      AND rc.sucursal_id = pd.sucursal_id
                      AND rc.fecha = (pd.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                      AND rc.estado IN ('confirmada', 'resuelta', 'disconformidad'));
  END IF;
END
$retiros_viejos$;

-- -------------------------------------------------------------------------
-- 1 · _rendicion_entregas cuenta el retiro en la rendición de quien lo marcó
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._rendicion_entregas(p_sucursal_id bigint, p_desde date, p_hasta date)
 RETURNS TABLE(t_id uuid, f date, tot_entregado numeric, cant bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Rend-B10 (mig NNN, decisión del dueño del 07/12): la rendición de una entrega es la de su chofer y,
  -- en un retiro en depósito (sin chofer por CHECK), la de quien lo marcó entregado (entregado_por). Un
  -- retiro de antes de la NNN que quedó afuera (rendicion_retiros_fuera, con su entregado_at) no cuenta;
  -- si se vuelve a entregar, sí. Un entregado sin chofer que no es retiro no es de ninguna rendición.
  SELECT COALESCE(pd.transportista_id, pd.entregado_por),
         (pd.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,
         SUM(pd.total)::numeric,
         COUNT(*)::bigint
    FROM pedidos pd
   WHERE pd.estado = 'entregado'
     AND pd.fecha_entrega IS NOT NULL
     AND (pd.transportista_id IS NOT NULL
          OR (pd.retiro_deposito
              AND pd.entregado_por IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM rendicion_retiros_fuera x
                               WHERE x.pedido_id = pd.id
                                 AND x.entregado_at IS NOT DISTINCT FROM pd.entregado_at)))
     AND (pd.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date BETWEEN p_desde AND p_hasta
     AND pd.sucursal_id = p_sucursal_id
     -- 3XA (N12): el vale blanco no es mercadería que el transportista tenga que
     -- rendir. Los 75 VB históricos con transportista salen de lo entregado igual
     -- que su pago sale de lo cobrado, así los dos lados bajan juntos.
     AND COALESCE(pd.tipo_factura, 'ZZ') <> 'VB'
   GROUP BY 1, 2;
$function$;

-- -------------------------------------------------------------------------
-- 2 · El AFTER de la entrega frena y anula también la rendición del retiro
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.anular_control_por_cambio_fecha_entrega()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_dia  date;
  -- Rend-B10 / VTA-11 (mig NNN): la rendición de la entrega, la de _rendicion_entregas: la del chofer y, en
  -- un retiro en depósito, la de quien lo marcó entregado. NEW.retiro_deposito y NEW.entregado_por ya los
  -- dejaron los BEFORE (trg_pedidos_entrega_con_chofer y trg_pedidos_registrar_entrega): al revertir la
  -- entrega quedan en false y NULL, y OLD conserva los de antes.
  v_t_old uuid := COALESCE(OLD.transportista_id, CASE WHEN OLD.retiro_deposito THEN OLD.entregado_por END);
  v_t_new uuid := COALESCE(NEW.transportista_id, CASE WHEN NEW.retiro_deposito THEN NEW.entregado_por END);
BEGIN
  -- #1298: el control es del día argentino de la entrega; ::date sobre el
  -- timestamptz cortaba en UTC (de 21 a 24 caía en el día siguiente). Espejo
  -- del bloque de controles de pedidos_proteger_columnas: si cambia uno, el otro.
  -- #1736: sólo lo que la rendición cuenta, como _rendicion_entregas: un pedido
  -- entregado que no es vale blanco. El freno mira la rendición del retiro aunque sea un retiro de
  -- antes de la NNN que no cuenta (VTA-11: revertirlo con la rendición cerrada se rechaza igual).
  IF OLD.fecha_entrega IS NOT NULL
     AND v_t_old IS NOT NULL
     AND OLD.estado = 'entregado' AND COALESCE(OLD.tipo_factura, 'ZZ') <> 'VB'
     AND (
       NEW.fecha_entrega IS NULL
       OR (OLD.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date IS DISTINCT FROM (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
       OR (NEW.estado = 'cancelado' AND OLD.estado = 'entregado')
       OR v_t_old IS DISTINCT FROM v_t_new
     ) THEN
    v_dia := (OLD.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;
    -- #1342 / #1736: por todos los caminos, con la rendición tomada (el BEFORE de REST ya
    -- rechazó lo que veía; esto cubre el server y la carrera con un cierre).
    PERFORM public._rendicion_frenar_cambio_entrega(v_t_old, OLD.sucursal_id, v_dia);
    -- Nunca una cerrada: el freno ya rechazó.
    DELETE FROM rendiciones_control
    WHERE transportista_id = v_t_old
      AND sucursal_id = OLD.sucursal_id
      AND fecha = v_dia;
  END IF;

  IF NEW.fecha_entrega IS NOT NULL
     AND v_t_new IS NOT NULL
     AND NEW.estado = 'entregado' AND COALESCE(NEW.tipo_factura, 'ZZ') <> 'VB'
     AND (
       OLD.fecha_entrega IS NULL
       OR (OLD.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date IS DISTINCT FROM (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
       OR v_t_old IS DISTINCT FROM v_t_new
     ) THEN
    v_dia := (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;
    PERFORM public._rendicion_frenar_cambio_entrega(v_t_new, NEW.sucursal_id, v_dia);
    DELETE FROM rendiciones_control
    WHERE transportista_id = v_t_new
      AND sucursal_id = NEW.sucursal_id
      AND fecha = v_dia;
  END IF;

  RETURN NEW;
END;
$function$;

-- El trigger mira también la marca de retiro: ponérsela a una entrega vieja sin chofer (por REST la escribe
-- admin o encargado) la pasa a la rendición de quien la marcó entregada, y no cambia ni la fecha, ni el
-- estado, ni el chofer. Sin esto entraba en una rendición cerrada sin ningún freno.
DO $trigger$
BEGIN
  IF (SELECT md5(pg_get_triggerdef(oid)) FROM pg_trigger
       WHERE tgrelid = 'public.pedidos'::regclass AND tgname = 'trg_pedidos_anular_control')
     IS DISTINCT FROM '52ee6cbf8c3192bc81e829eebdf5d714' THEN
    RAISE EXCEPTION 'mig NNN · trg_pedidos_anular_control cambió desde que se leyó: rehacer sobre el vigente';
  END IF;
END
$trigger$;
DROP TRIGGER trg_pedidos_anular_control ON public.pedidos;
CREATE TRIGGER trg_pedidos_anular_control
  AFTER UPDATE OF fecha_entrega, estado, transportista_id, retiro_deposito ON public.pedidos
  FOR EACH ROW
  WHEN (old.fecha_entrega IS DISTINCT FROM new.fecha_entrega
        OR old.estado IS DISTINCT FROM new.estado
        OR old.transportista_id IS DISTINCT FROM new.transportista_id
        OR old.retiro_deposito IS DISTINCT FROM new.retiro_deposito)
  EXECUTE FUNCTION public.anular_control_por_cambio_fecha_entrega();

-- -------------------------------------------------------------------------
-- 3 · Su espejo de REST: pedidos_proteger_columnas
-- -------------------------------------------------------------------------
-- Corre antes que trg_pedidos_registrar_entrega (por el nombre): en la transición a entregado
-- NEW.entregado_por todavía es el de antes, así que el retiro que se marca ahora es de quien lo marca (la
-- sesión, auth.uid(): por REST no hay app.current_user_id). El AFTER vuelve a mirar con la rendición tomada.
DO $proteger$
DECLARE
  v_def text := pg_get_functiondef('public.pedidos_proteger_columnas()'::regprocedure);
BEGIN
  v_def := pg_temp.rr_parche(v_def,
$a$    IF OLD.fecha_entrega IS NOT NULL AND OLD.transportista_id IS NOT NULL
       AND OLD.estado = 'entregado'$a$,
$a$    -- Rend-B10 / VTA-11 (mig NNN): la rendición del retiro es la de quien lo marcó entregado.
    IF OLD.fecha_entrega IS NOT NULL
       AND COALESCE(OLD.transportista_id, CASE WHEN OLD.retiro_deposito THEN OLD.entregado_por END) IS NOT NULL
       AND OLD.estado = 'entregado'$a$, 1);
  v_def := pg_temp.rr_parche(v_def,
$a$            OR OLD.transportista_id IS DISTINCT FROM NEW.transportista_id) THEN
      IF public.control_rendicion_cerrado(OLD.transportista_id, OLD.sucursal_id,$a$,
$a$            OR OLD.transportista_id IS DISTINCT FROM NEW.transportista_id
            OR OLD.retiro_deposito IS DISTINCT FROM NEW.retiro_deposito) THEN
      IF public.control_rendicion_cerrado(COALESCE(OLD.transportista_id, CASE WHEN OLD.retiro_deposito THEN OLD.entregado_por END), OLD.sucursal_id,$a$, 1);
  v_def := pg_temp.rr_parche(v_def,
$a$    IF NEW.fecha_entrega IS NOT NULL AND NEW.transportista_id IS NOT NULL AND NEW.estado = 'entregado'
$a$,
$a$    IF NEW.fecha_entrega IS NOT NULL AND NEW.estado = 'entregado'
       AND COALESCE(NEW.transportista_id,
                    CASE WHEN NEW.retiro_deposito
                         THEN CASE WHEN OLD.estado = 'entregado' THEN NEW.entregado_por ELSE auth.uid() END END) IS NOT NULL
$a$, 1);
  v_def := pg_temp.rr_parche(v_def,
$a$            OR OLD.transportista_id IS DISTINCT FROM NEW.transportista_id) THEN
      IF public.control_rendicion_cerrado(NEW.transportista_id, NEW.sucursal_id,$a$,
$a$            OR OLD.transportista_id IS DISTINCT FROM NEW.transportista_id
            OR OLD.retiro_deposito IS DISTINCT FROM NEW.retiro_deposito) THEN
      IF public.control_rendicion_cerrado(COALESCE(NEW.transportista_id,
                                                   CASE WHEN NEW.retiro_deposito
                                                        THEN CASE WHEN OLD.estado = 'entregado' THEN NEW.entregado_por ELSE auth.uid() END END),
                                          NEW.sucursal_id,$a$, 1);
  EXECUTE v_def;
END
$proteger$;

-- -------------------------------------------------------------------------
-- 4 · cambiar_tipo_factura_pedido toma la rendición del retiro (#1744)
-- -------------------------------------------------------------------------
DO $comprobante$
DECLARE
  v_def text := pg_get_functiondef('public.cambiar_tipo_factura_pedido(bigint,character varying,uuid)'::regprocedure);
BEGIN
  v_def := pg_temp.rr_parche(v_def,
$a$  SELECT id, estado, tipo_factura, cliente_id, canal, fecha, fecha_entrega,
         transportista_id, total, monto_pagado
    INTO v_pedido$a$,
$a$  SELECT id, estado, tipo_factura, cliente_id, canal, fecha, fecha_entrega,
         transportista_id, retiro_deposito, entregado_por, total, monto_pagado
    INTO v_pedido$a$, 1);
  v_def := pg_temp.rr_parche(v_def,
$a$  IF v_pedido.estado = 'entregado' AND v_pedido.fecha_entrega IS NOT NULL AND v_pedido.transportista_id IS NOT NULL
     AND NOT pg_try_advisory_xact_lock_shared(public._rendicion_clave(
           v_pedido.transportista_id,$a$,
$a$  -- Rend-B10 (mig NNN): la rendición de un retiro en depósito es la de quien lo marcó entregado.
  IF v_pedido.estado = 'entregado' AND v_pedido.fecha_entrega IS NOT NULL
     AND COALESCE(v_pedido.transportista_id, CASE WHEN v_pedido.retiro_deposito THEN v_pedido.entregado_por END) IS NOT NULL
     AND NOT pg_try_advisory_xact_lock_shared(public._rendicion_clave(
           COALESCE(v_pedido.transportista_id, CASE WHEN v_pedido.retiro_deposito THEN v_pedido.entregado_por END),$a$, 1);
  EXECUTE v_def;
END
$comprobante$;

COMMIT;
