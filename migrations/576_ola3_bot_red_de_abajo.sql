-- =========================================================================
-- NNN · EL ALTA DEL BOT CON SU RED DE ABAJO (Bot-B8 de #1554, tarjeta T12 de #1690)
--
-- Ensayo: scripts/test-bot-red-de-abajo-1554.sql (falla sin esta migración en
-- A1, S1, P1 y G1; ENSAYO OK con ella). Se aplica en LF. Sólo cambia cuerpos de
-- funciones: no toca tablas ni toma sus locks. Ninguna firma cambia: la edge
-- function sigue llamando igual.
--
-- crear_pedido_completo_bot confiaba en que la edge function (service_role) le
-- mandara un perfil que puede vender en esa sucursal y un precio de lista. La red
-- de abajo que tiene crear_pedido_completo le faltaba en tres puntos:
--
-- 1 · Perfil activo: leía perfiles.rol sin activo. Un preventista dado de baja con
--     la confirmación del bot ya armada (vive 10 minutos) creaba el pedido igual.
--     Ahora un desactivado no tiene rol (#1474), como en los helpers.
-- 2 · Perfil de la sucursal: el pendiente trae su sucursal_id y nada miraba que el
--     perfil fuera de esa sucursal (usuario_sucursales). Ahora se rechaza.
-- 3 · Piso y techo del precio: quien no es admin pasa por precio_fuera_de_politica,
--     con el mismo criterio de rol que crear_pedido_completo (el bot no carga VB).
--     auditoria_funciones_pedido_items_sin_piso (PRECIO-A) deja de eximir al bot.
--
-- Los tres rechazos van en la clave 'error', que muestra la edge function, y no
-- consumen la confirmación.
--
-- Revertir: volver los dos cuerpos a los md5 de la premisa.
-- =========================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $lf$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
END
$lf$;

-- ---------------------------------------------------------------------------
-- Premisas: los cuerpos vivos de producción en la 574.
-- ---------------------------------------------------------------------------
DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.crear_pedido_completo_bot(uuid,uuid)', '4af8d37c8fe309de692816e41947a44f'),
    ('public.auditoria_funciones_pedido_items_sin_piso()', '04d06e1a5a755125c31693a6536db9eb')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
END
$premisas$;

-- Reemplaza un ancla que tiene que aparecer exactamente p_n veces.
CREATE FUNCTION pg_temp.parche(p_def text, p_ancla text, p_nuevo text, p_n int, p_que text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_n int := (length(p_def) - length(replace(p_def, p_ancla, ''))) / length(p_ancla);
BEGIN
  IF v_n <> p_n THEN
    RAISE EXCEPTION 'mig NNN · %: el ancla aparece % vez/veces y se esperaba %', p_que, v_n, p_n;
  END IF;
  RETURN replace(p_def, p_ancla, p_nuevo);
END
$f$;

-- =========================================================================
-- 1, 2 y 3 · crear_pedido_completo_bot
-- =========================================================================
DO $bot$
DECLARE
  v_def text := pg_get_functiondef('public.crear_pedido_completo_bot(uuid,uuid)'::regprocedure);
BEGIN
  v_def := pg_temp.parche(v_def,
$a$  SELECT rol INTO v_user_role FROM perfiles WHERE id = p_perfil_id;
  IF v_user_role IS NULL OR v_user_role NOT IN ('admin', 'encargado', 'preventista') THEN
    RETURN jsonb_build_object('success', false, 'error', 'No tiene permisos para crear pedidos');
  END IF;
$a$,
$a$  -- Bot-B8 (#1554): un desactivado no tiene ningún rol (#1474), aunque la
  -- confirmación se haya armado antes de la baja.
  SELECT rol INTO v_user_role FROM perfiles WHERE id = p_perfil_id AND COALESCE(activo, true);
  IF v_user_role IS NULL OR v_user_role NOT IN ('admin', 'encargado', 'preventista') THEN
    RETURN jsonb_build_object('success', false, 'error', 'No tiene permisos para crear pedidos');
  END IF;

  -- Bot-B8 (#1554): el perfil vende en la sucursal del pendiente, no en otra.
  IF NOT EXISTS (SELECT 1 FROM usuario_sucursales
                  WHERE usuario_id = p_perfil_id AND sucursal_id = v_pendiente.sucursal_id) THEN
    RETURN jsonb_build_object('success', false, 'error',
      'Tu usuario no es de la sucursal de este pedido. El pedido no se creó.');
  END IF;
$a$,
    1, 'crear_pedido_completo_bot (perfil activo y de la sucursal)');

  v_def := pg_temp.parche(v_def,
$a$  -- #1154: la promo se revalida al confirmar (la confirmacion vive 10 min y
$a$,
$a$  -- Bot-B8 (#1554): el piso y el techo del precio de quien no es admin, como
  -- crear_pedido_completo (mig #1139). El bot no carga vales blancos.
  IF v_user_role <> 'admin' THEN
    DECLARE
      v_motivo_precio TEXT;
    BEGIN
      v_motivo_precio := public.precio_fuera_de_politica(v_pendiente.items, v_pendiente.cliente_id,
                                                         v_pendiente.sucursal_id, NULL);
      IF v_motivo_precio IS NOT NULL THEN
        RETURN jsonb_build_object('success', false, 'error',
          v_motivo_precio || ' Hacé el pedido de nuevo. El pedido no se creó.');
      END IF;
    END;
  END IF;

  -- #1154: la promo se revalida al confirmar (la confirmacion vive 10 min y
$a$,
    1, 'crear_pedido_completo_bot (piso de precio)');
  EXECUTE v_def;
END
$bot$;

-- =========================================================================
-- 3 · PRECIO-A deja de eximir al bot
-- =========================================================================
DO $gate$
DECLARE
  v_def text := pg_get_functiondef('public.auditoria_funciones_pedido_items_sin_piso()'::regprocedure);
BEGIN
  v_def := pg_temp.parche(v_def,
$a$     AND f.proname NOT IN ('crear_pedido_completo_bot', 'dividir_regalo_pedido', 'anular_salvedad',
$a$,
$a$     -- Bot-B8 (#1554): crear_pedido_completo_bot ya llama a precio_fuera_de_politica.
     AND f.proname NOT IN ('dividir_regalo_pedido', 'anular_salvedad',
$a$,
    1, 'auditoria_funciones_pedido_items_sin_piso');
  EXECUTE v_def;
END
$gate$;

-- ---------------------------------------------------------------------------
-- Poscondiciones
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.crear_pedido_completo_bot(uuid,uuid)', 'WHERE id = p_perfil_id AND COALESCE(activo, true)', 1),
    ('public.crear_pedido_completo_bot(uuid,uuid)', 'Tu usuario no es de la sucursal de este pedido', 1),
    ('public.crear_pedido_completo_bot(uuid,uuid)', 'public.precio_fuera_de_politica(v_pendiente.items', 1),
    ('public.auditoria_funciones_pedido_items_sin_piso()', 'NOT IN (''dividir_regalo_pedido''', 1)
  ) AS t(f, marca, n) LOOP
    IF (SELECT (length(prosrc) - length(replace(prosrc, r.marca, ''))) / length(r.marca)
          FROM pg_proc WHERE oid = r.f::regprocedure) <> r.n THEN
      RAISE EXCEPTION 'mig NNN · el parche de % no entró (% debía aparecer % veces)', r.f, r.marca, r.n;
    END IF;
  END LOOP;
  -- El bot sigue DEFINER, con pg_temp, y sólo de server.
  IF NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.crear_pedido_completo_bot(uuid,uuid)'::regprocedure)
     OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'public.crear_pedido_completo_bot(uuid,uuid)'::regprocedure
                     AND proconfig @> ARRAY['search_path=public, pg_temp'])
     OR has_function_privilege('anon', 'public.crear_pedido_completo_bot(uuid,uuid)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.crear_pedido_completo_bot(uuid,uuid)', 'EXECUTE') THEN
    RAISE EXCEPTION 'mig NNN · crear_pedido_completo_bot cambió de seguridad o de permisos';
  END IF;
  -- PRECIO-A: ninguna función inserta líneas de venta sin el piso.
  IF public.auditoria_funciones_pedido_items_sin_piso() <> 0 THEN
    RAISE EXCEPTION 'mig NNN · PRECIO-A ve % función(es) sin piso', public.auditoria_funciones_pedido_items_sin_piso();
  END IF;
END
$post$;

COMMIT;
