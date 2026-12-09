-- =========================================================================
-- 586_cambio_cliente_marca_y_cierre_de_rutas.sql  (#1732; casilla 2 de #1695)
--
--  1 · #1732 · `cancelar_pedido_con_stock` con el tipo 'cambio_de_cliente' desimputa los pagos y no
--      aplica el crédito, porque lo aplica `cambiar_cliente_pedido`, que la llama. Por llamada
--      directa los dejaba sueltos, así que ese tipo lo pone sólo el cambio de cliente (COB-b5).
--      Hasta ahora la cancelación decidía quién la llamaba leyendo la línea 2 de `PG_CONTEXT`, y
--      eso depende de cómo se armó la llamada: en el ensayo de #1731, después de redefinir la
--      cancelación dentro de la transacción, el cambio de cliente siguiente se rechazó con el
--      mensaje de COB-b5. Ahora `cambiar_cliente_pedido` pone una marca explícita
--      (`app.cancelacion_cambio_cliente`, con el id del pedido, `set_config(…, true)`) justo antes
--      de llamarla, y la cancelación la consume: la lee, la borra y rechaza si no es la de este
--      pedido. La regla de COB-b5 no cambia: por llamada directa, 'cambio_de_cliente' se rechaza con
--      el mismo mensaje. La marca no se puede poner desde la app: PostgREST no expone set_config y
--      cada RPC es su propia transacción.
--
--  2 · #1695 (2) · `cerrar_recorridos_vencidos(NULL)` llamada por un encargado o un admin cerraba
--      las rutas vencidas de TODAS las sucursales. Es un permiso: con sesión, cierra sólo las de
--      las sucursales del que llama (`usuario_sucursales`), y una sucursal que no es suya se
--      rechaza (42501). Sin sesión (el workflow `cerrar-recorridos.yml`, con service_role), como
--      antes: todas. Hoy la función es sólo del server (EXECUTE para service_role), así que no
--      cambia nada de lo que se ve; cierra el permiso para el día que alguien se la conceda a
--      `authenticated`.
--
-- PREMISAS: el md5 de prosrc de las tres funciones (prod, 08/12, tras la 581). Las dos grandes se
-- parchean por ancla, como la 562: se lee el cuerpo vivo, se reemplaza cada ancla (exactamente las
-- veces esperadas) y se ejecuta.
-- LOCKS: ninguno sobre tablas.
-- Revertir: cada función a su cuerpo anterior, que está en el ledger.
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
    ('public.cancelar_pedido_con_stock(bigint,text,uuid,text)',                                   '5d6179804dfdd493e85c76622e11ef3c'),
    ('public.cambiar_cliente_pedido(bigint,bigint,uuid,jsonb,numeric,numeric,numeric,text,text)', '0a478c618785487627ae8a398a298734'),
    ('public.cerrar_recorridos_vencidos(bigint)',                                                 'aef36d366ac3d48efd2e2e8877801986')
  ) AS t(f, h)
  LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig 586 · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig 586 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
END
$premisas$;

CREATE OR REPLACE FUNCTION pg_temp.m586_parche(p_def text, p_viejo text, p_nuevo text, p_veces int)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n int := (length(p_def) - length(replace(p_def, p_viejo, ''))) / length(p_viejo);
BEGIN
  IF n <> p_veces THEN
    RAISE EXCEPTION 'mig 586 · un ancla aparece % veces (esperaba %): %', n, p_veces, left(p_viejo, 120);
  END IF;
  RETURN replace(p_def, p_viejo, p_nuevo);
END
$f$;

-- -------------------------------------------------------------------------
-- 1 · #1732: la marca explícita del cambio de cliente
-- -------------------------------------------------------------------------
DO $marca$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.cancelar_pedido_con_stock(bigint,text,uuid,text)'::regprocedure);
  v_def := pg_temp.m586_parche(v_def,
$a$  -- cliente. Se mira quien llama en la pila (PG_CONTEXT): la linea 2 es el
  -- llamador directo.
  IF p_tipo = 'cambio_de_cliente' THEN
    GET DIAGNOSTICS v_ctx = PG_CONTEXT;
    IF split_part(v_ctx, E'\n', 2) !~ '^PL/pgSQL function (public\.)?cambiar_cliente_pedido\(' THEN
$a$,
$a$  -- cliente. #1732: lo marca cambiar_cliente_pedido justo antes de llamarla, con
  -- app.cancelacion_cambio_cliente = el id del pedido (set_config local), y la marca se
  -- consume acá: se lee y se borra. Antes se leía la pila (PG_CONTEXT), que depende de
  -- cómo se armó la llamada. La app no puede poner la marca: PostgREST no expone
  -- set_config y cada RPC es su propia transacción.
  IF p_tipo = 'cambio_de_cliente' THEN
    v_ctx := current_setting('app.cancelacion_cambio_cliente', true);
    PERFORM set_config('app.cancelacion_cambio_cliente', '', true);
    IF v_ctx IS DISTINCT FROM p_pedido_id::text THEN
$a$, 1);
  EXECUTE v_def;

  v_def := pg_get_functiondef('public.cambiar_cliente_pedido(bigint,bigint,uuid,jsonb,numeric,numeric,numeric,text,text)'::regprocedure);
  v_def := pg_temp.m586_parche(v_def,
$a$  v_cancel := cancelar_pedido_con_stock(p_pedido_id, p_motivo, p_usuario_id, 'cambio_de_cliente');
$a$,
$a$  -- #1732: la marca que la cancelación pide para el tipo 'cambio_de_cliente' (COB-b5). La
  -- cancelación la consume; se borra igual después, por si no llegó a leerla.
  PERFORM set_config('app.cancelacion_cambio_cliente', p_pedido_id::text, true);
  v_cancel := cancelar_pedido_con_stock(p_pedido_id, p_motivo, p_usuario_id, 'cambio_de_cliente');
  PERFORM set_config('app.cancelacion_cambio_cliente', '', true);
$a$, 1);
  EXECUTE v_def;
END
$marca$;

-- -------------------------------------------------------------------------
-- 2 · #1695 (2): cerrar_recorridos_vencidos, sólo las sucursales del que llama
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cerrar_recorridos_vencidos(p_sucursal_id bigint DEFAULT NULL::bigint)
 RETURNS TABLE(cerrados integer, con_pendientes integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_cerrados INT := 0;
  v_pendientes INT := 0;
  v_sucursales BIGINT[];
BEGIN
  -- #1048: `current_user` adentro de una DEFINER es el dueño, nunca
  -- 'authenticated'. Lo que distingue a una sesión de la app es auth.uid().
  IF auth.uid() IS NOT NULL AND NOT es_encargado_o_admin() THEN
    RAISE EXCEPTION 'Solo un admin o encargado puede cerrar recorridos vencidos'
      USING ERRCODE = '42501';
  END IF;

  -- #1695: con sesión, sólo las sucursales del que llama (sin sucursal, todas las suyas); una
  -- que no es suya se rechaza. Sin sesión (el workflow, service_role), todas, como antes.
  IF auth.uid() IS NOT NULL THEN
    SELECT array_agg(us.sucursal_id ORDER BY us.sucursal_id) INTO v_sucursales
      FROM usuario_sucursales us
     WHERE us.usuario_id = auth.uid();
    IF p_sucursal_id IS NOT NULL AND NOT (p_sucursal_id = ANY (COALESCE(v_sucursales, '{}'))) THEN
      RAISE EXCEPTION 'La sucursal % no es tuya: no podés cerrar sus recorridos', p_sucursal_id
        USING ERRCODE = '42501';
    END IF;
    v_sucursales := COALESCE(v_sucursales, '{}');
  END IF;

  WITH vencidos AS (
    SELECT r.id,
           EXISTS (
             SELECT 1
             FROM recorrido_pedidos rp
             JOIN pedidos p ON p.id = rp.pedido_id
             WHERE rp.recorrido_id = r.id
               AND p.estado = 'asignado'
               -- mig 578 (Rut-B5, revisión): una parada 'reasignado' (el pedido se entregó o
               -- sale en otra ruta) no traba la ruta vieja en curso. Sólo ella: una
               -- 'no_entregado' cuyo pedido volvió a 'asignado' (lo reprogramaron) sigue
               -- trabando, como en la 548.
               AND rp.estado_entrega <> 'reasignado'
           ) AS tiene_pendientes
    FROM recorridos r
    WHERE r.estado = 'en_curso'
      -- #1056: el día argentino. CURRENT_DATE es UTC: pasadas las 21:00
      -- cerraba la ruta que el chofer está haciendo.
      AND r.fecha < (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
      AND (p_sucursal_id IS NULL OR r.sucursal_id = p_sucursal_id)
      AND (v_sucursales IS NULL OR r.sucursal_id = ANY (v_sucursales))
  ),
  cerrados_ahora AS (
    UPDATE recorridos r
       SET estado = 'completado',
           -- Rut-B3 (T3 de la ola 3): las 23:59 del día argentino de la ruta, no de la sesión.
           completed_at = COALESCE(r.completed_at,
                                   (r.fecha + TIME '23:59') AT TIME ZONE 'America/Argentina/Buenos_Aires')
      FROM vencidos v
     WHERE v.id = r.id
       AND NOT v.tiene_pendientes
    RETURNING r.id
  )
  SELECT
    (SELECT count(*) FROM cerrados_ahora),
    (SELECT count(*) FROM vencidos WHERE tiene_pendientes)
  INTO v_cerrados, v_pendientes;

  RETURN QUERY SELECT v_cerrados, v_pendientes;
END;
$function$;

-- -------------------------------------------------------------------------
-- POSCONDICIONES
-- -------------------------------------------------------------------------
DO $pos$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT p.oid, p.oid::regprocedure::text AS firma, p.proconfig
             FROM pg_proc p
            WHERE p.oid IN ('public.cancelar_pedido_con_stock(bigint,text,uuid,text)'::regprocedure,
                            'public.cambiar_cliente_pedido(bigint,bigint,uuid,jsonb,numeric,numeric,numeric,text,text)'::regprocedure,
                            'public.cerrar_recorridos_vencidos(bigint)'::regprocedure)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM unnest(r.proconfig) c WHERE c ~ '^search_path=.*pg_temp$') THEN
      RAISE EXCEPTION 'mig 586 · % no termina su search_path en pg_temp (%)', r.firma, r.proconfig;
    END IF;
    IF has_function_privilege('anon', r.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig 586 · % quedó con EXECUTE para anon', r.firma;
    END IF;
  END LOOP;

  IF has_function_privilege('authenticated', 'public.cerrar_recorridos_vencidos(bigint)'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'mig 586 · cerrar_recorridos_vencidos quedó con EXECUTE para authenticated (es del server)';
  END IF;

  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.cancelar_pedido_con_stock(bigint,text,uuid,text)'::regprocedure)
       ~ 'GET DIAGNOSTICS v_ctx = PG_CONTEXT'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.cancelar_pedido_con_stock(bigint,text,uuid,text)'::regprocedure)
       !~ 'app\.cancelacion_cambio_cliente'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.cambiar_cliente_pedido(bigint,bigint,uuid,jsonb,numeric,numeric,numeric,text,text)'::regprocedure)
       !~ 'set_config\(''app\.cancelacion_cambio_cliente'', p_pedido_id::text, true\)' THEN
    RAISE EXCEPTION 'mig 586 · un parche no quedó';
  END IF;
END
$pos$;

COMMIT;
