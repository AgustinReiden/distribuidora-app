-- =========================================================================
-- NNN · OLA 3 · BOT DE TELEGRAM: LO QUE CUENTA, LO QUE SE GUARDA Y LO QUE GASTA (T10 de #1690)
--
-- Se aplica en LF, sobre la 571. Ensayo: scripts/test-ola3-bot.sql (sin esta migración falla en A0; con
-- ella, ENSAYO OK). Puede ir ANTES del deploy de las edge functions (ver «Orden», al final del encabezado).
--
-- 1 · PAT-5-1 (= 1545-b1) · Un reporte cierra contra su propio total (#1262). El top de productos de
--     `bot_ventas_periodo` y las líneas de `bot_historico_pedidos_cliente` iban con JOIN interno a
--     productos: la línea de un producto borrado (producto_id NULL, de antes de la FK RESTRICT) se caía del
--     top y del detalle, pero no del total. Ahora LEFT JOIN, y la línea sin producto sale como
--     «(producto borrado)», como en el resto de los reportes. La venta de `bot_ventas_periodo` ya era la
--     definición única (entregado · canal <> 'cambio' · sin VB · por pedidos.fecha · total − envío) y no
--     cambia. `bot_historico_pedidos_cliente` NO es venta: es el historial de pedidos del cliente
--     (tomados y entregados, sin cancelados, canjes ni VB), y su criterio queda como estaba.
-- 2 · 1545-b2 · `bot_metricas_admin_dia` nombraba el estado 'en_reparto', que no existe
--     (`pedidos_estado_check`). Se saca: no cambia ningún número.
-- 3 · Bot-B11 · Retención (plazos: decisión del dueño, a confirmar; la recomendación es 30 días).
--     `purgar_retencion()` (la corre purgar-retencion.yml todos los días) borra además, de a lotes:
--       · `bot_pedidos_pendientes` de más de 30 días (un borrador vence a los 10 minutos);
--       · `bot_codigos_vinculacion` de más de 30 días (un código vence a los 10 minutos);
--       · `bot_conversaciones` sin actividad hace más de 30 días (la memoria del chat);
--       · `bot_cupo_uso` y `bot_cupo_desconocido` con su día de hace más de 7 (los contadores del cupo;
--         se reinician solos);
--       · `bot_audit_log` de más de 90 días: el plazo de la 016, que lo programaba con pg_cron, y en prod
--         no hay pg_cron (#661). Lo que quedó corriendo es el trigger `trg_bot_audit_log_retencion`, que
--         borra hasta 200 filas viejas en cada INSERT: un bot callado no purga nada. Ahora lo hace también
--         la purga diaria, en lotes;
--       · `bot_costo_llm_chat` de los meses de hace más de 13 (alcanza para comparar con el mismo mes
--         del año anterior; el total del mes, `bot_costo_llm_mensual`, no se toca).
--     Y `generar_codigo_vinculacion_bot` tiene tope: 5 códigos por persona en la última hora. El sexto
--     se rechaza con el motivo. Dos pedidos a la vez se ordenan por un lock de la persona.
-- 4 · Bot-B15 · El dedup de updates era global y de 7 días: con un bot nuevo (los update_id vuelven a
--     empezar) los mensajes se descartaban como reintentos durante una semana. Ahora la marca es por bot
--     (`bot_updates_procesados.bot_id`, el número del bot que encabeza su token; 0 para la edge function
--     de antes) y dura 48 horas: Telegram guarda un update sin entregar 24 horas como máximo.
--     `bot_marcar_update(p_update_id, p_bot_id DEFAULT 0)` reemplaza a la de un argumento.
-- 5 · Bot-B19 · El aviso semanal de atrasados se recupera al día siguiente, como el resumen (#1387):
--     `bot_aviso_atrasados_destinatarios` devuelve además, desde la hora de la persona, el aviso que le
--     tocaba AYER y no salió, con `fecha` = ayer y `atrasado` = true. Sólo sin ninguna marca de ayer (un
--     'error' de ayer no se reintenta: ya se intentó en su día) ni de hoy (la edge function de antes
--     reserva el recuperado con la fecha de hoy: sin esto, el día del deploy salía dos veces). Si hoy
--     también le toca, no: el de hoy ya lleva la lista al día. Y sólo si ayer ya estaba vinculado
--     (`bot_usuarios.vinculado_at` antes de hoy) y su configuración no cambió hoy
--     (`bot_digest_config.actualizado_at`): lo que tenía configurado ayer no se guarda, así que una
--     configuración tocada hoy no se recupera. Cada fila trae su `fecha` y `atrasado`; la edge function
--     reserva con esa fecha.
-- 6 · Bot-B10 · Cupo de gasto por chat (a confirmar con el dueño; recomendación: 25 % del techo). El
--     techo del mes era sólo de la empresa y un chat lo podía gastar entero. Ahora cada chat suma su
--     gasto en `bot_costo_llm_chat` (mes, chat) y `bot_presupuesto_llm.tope_chat_pct` (25 por defecto)
--     dice qué parte del techo puede usar: con el techo de USD 10, USD 2,50 por chat. El que se pasa
--     queda en sólo botones hasta fin de mes, nunca en el modelo barato (decisión del dueño del 03/12: con el
--     barato seguiría gastando y podría agotar el techo de todos), y los demás siguen igual.
--     `bot_costo_llm_sumar(p_usd, p_llamadas, p_telegram_user_id DEFAULT NULL)` y
--     `bot_costo_llm_estado(p_telegram_user_id DEFAULT NULL)` reemplazan a las de antes y devuelven además
--     `usd_chat`, `tope_chat` y `nivel_chat`. Sin chat, lo de siempre.
-- 7 · PRM-6 · `bot_promos_cupo(p_sucursal_id)`: el cupo de las promos con límite de una sucursal, con la
--     misma cuenta del trigger (`_promo_usos`), para la vista previa del bot, que corre con service_role
--     (`promos_cupo`, la de la app, mira auth.uid()). Sólo de server.
-- 8 · Bot-B21 · El cupo de quien no está vinculado va aparte: `bot_cupo_desconocido` y
--     `bot_consumir_cupo_desconocido`. Compartir `bot_cupo_uso` le gastaba el cupo del día a quien recién
--     se vinculaba. Al pasarse, el primer mensaje de la ventana (el minuto o el día) recibe UN aviso
--     (`avisar`) y el resto, silencio (decisión del dueño, 03/12). Sólo de server.
--
-- ORDEN: LA MIGRACIÓN VA PRIMERO, OBLIGATORIO, y después el deploy de las edge functions. La edge
-- function nueva llama `bot_marcar_update` con `p_bot_id`, `bot_costo_llm_*` con el chat,
-- `bot_promos_cupo` y `bot_consumir_cupo_desconocido`: sin la migración, el dedup cae en su fail-open
-- (los reintentos de Telegram se procesan dos veces) y el resto también falla abierto. Al revés sí anda:
-- la edge function de antes cae en los DEFAULT (bot 0, sin chat), ignora `fecha`, `atrasado` y
-- `nivel_chat`, y el aviso recuperado lo reserva con la fecha de hoy (sale una vez).
--
-- Revertir: los cuerpos de la premisa están en el ledger. `bot_marcar_update`, `bot_costo_llm_sumar` y
-- `bot_costo_llm_estado` a sus firmas de antes (DROP y CREATE con esos cuerpos, y sus REVOKE); la PK de
-- `bot_updates_procesados` a (update_id) después de borrar las filas de bot_id <> 0 y DROP COLUMN
-- bot_id; DROP TABLE `bot_costo_llm_chat` y `bot_cupo_desconocido`, DROP FUNCTION `bot_promos_cupo` y
-- `bot_consumir_cupo_desconocido`; DROP COLUMN `bot_presupuesto_llm.tope_chat_pct`. Lo que la
-- purga ya borró no vuelve.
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
    ('public.bot_ventas_periodo(date,date,bigint,integer)', '87d0a207f09f579e1c74983b104e0ec2'),
    ('public.bot_historico_pedidos_cliente(bigint,uuid,text,bigint,integer,integer)', 'd9fe2cafcb20e5c99a2cec8d9806fde4'),
    ('public.bot_metricas_admin_dia(date,bigint)', 'e891cbfefb1084c765e7c7d84b389593'),
    ('public.purgar_retencion(integer)', '61d3917f8cf1be1b57148af1afcc11b8'),
    ('public.generar_codigo_vinculacion_bot()', '8bc04a524e8f52ed4bacee339bee5999'),
    ('public.bot_marcar_update(bigint)', '93134bc48cecbc840cbfa053bfa76a24'),
    ('public.bot_aviso_atrasados_destinatarios(integer,integer)', '938b47b8da5006778112bbdb364a016c'),
    ('public.bot_costo_llm_sumar(numeric,integer)', 'a77fa8d1f271cc4dbe184039f3ba287b'),
    ('public.bot_costo_llm_estado()', '5eb9cde8bbb93fb89be6c46288793f81'),
    ('public.auditoria_definer_sin_rol()', '8e2de639eb2dd221ad4eb47bbfbfa6f2')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;

  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('bot_marcar_update', 'bot_costo_llm_sumar', 'bot_costo_llm_estado')) <> 3 THEN
    RAISE EXCEPTION 'mig NNN · hay otra firma de bot_marcar_update o bot_costo_llm_*';
  END IF;
  IF to_regclass('public.bot_costo_llm_chat') IS NOT NULL
     OR to_regprocedure('public.bot_promos_cupo(bigint)') IS NOT NULL
     OR to_regprocedure('public.bot_consumir_cupo_desconocido(bigint,integer,integer)') IS NOT NULL
     OR to_regclass('public.bot_cupo_desconocido') IS NOT NULL
     OR to_regprocedure('public._promo_usos(bigint,bigint)') IS NULL
     OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.bot_updates_procesados'::regclass AND attname = 'bot_id')
     OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.bot_presupuesto_llm'::regclass AND attname = 'tope_chat_pct') THEN
    RAISE EXCEPTION 'mig NNN · algo de lo nuevo ya existe, o falta _promo_usos';
  END IF;
  -- La PK que se reemplaza.
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bot_updates_procesados_pkey'
                  AND conrelid = 'public.bot_updates_procesados'::regclass
                  AND pg_get_constraintdef(oid) = 'PRIMARY KEY (update_id)') THEN
    RAISE EXCEPTION 'mig NNN · la PK de bot_updates_procesados no es la esperada';
  END IF;
END
$premisas$;

-- Parche por ancla: cada ancla tiene que aparecer exactamente una vez.
CREATE FUNCTION pg_temp.parche(p_def text, p_viejo text, p_nuevo text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n int := (length(p_def) - length(replace(p_def, p_viejo, ''))) / length(p_viejo);
BEGIN
  IF n <> 1 THEN
    RAISE EXCEPTION 'mig NNN · un ancla aparece % veces (esperaba 1): %', n, left(p_viejo, 100);
  END IF;
  RETURN replace(p_def, p_viejo, p_nuevo);
END
$f$;

-- -------------------------------------------------------------------------
-- 1 · PAT-5-1 · LEFT JOIN a productos
-- -------------------------------------------------------------------------
DO $ventas$
DECLARE
  v text := pg_get_functiondef('public.bot_ventas_periodo(date,date,bigint,integer)'::regprocedure);
BEGIN
  v := pg_temp.parche(v, $o$    SELECT p.id, p.codigo, p.nombre, SUM(pi.cantidad) - COALESCE(MAX(npr.cantidad), 0) AS unidades,
           SUM(pi.subtotal) - COALESCE(MAX(npr.monto), 0) AS facturado
    FROM ventas_filtradas v
    JOIN pedido_items pi ON pi.pedido_id = v.id
    JOIN productos p ON p.id = pi.producto_id
    LEFT JOIN nc_prod npr ON npr.producto_id = p.id
    WHERE pi.es_bonificacion IS NOT TRUE  -- #1310 (BOT-4): un regalo no es una unidad vendida
    GROUP BY p.id, p.codigo, p.nombre$o$,
  $n$    -- PAT-5-1 (#1262): LEFT JOIN. La línea de un producto borrado (producto_id NULL) es venta y
    -- entra en el total: sin ella el top no cerraba contra 'total_ventas'.
    SELECT pi.producto_id AS id, p.codigo, COALESCE(p.nombre, '(producto borrado)') AS nombre,
           SUM(pi.cantidad) - COALESCE(MAX(npr.cantidad), 0) AS unidades,
           SUM(pi.subtotal) - COALESCE(MAX(npr.monto), 0) AS facturado
    FROM ventas_filtradas v
    JOIN pedido_items pi ON pi.pedido_id = v.id
    LEFT JOIN productos p ON p.id = pi.producto_id
    LEFT JOIN nc_prod npr ON npr.producto_id = pi.producto_id
    WHERE pi.es_bonificacion IS NOT TRUE  -- #1310 (BOT-4): un regalo no es una unidad vendida
    GROUP BY pi.producto_id, p.codigo, p.nombre$n$);
  EXECUTE v;
END
$ventas$;

DO $historico$
DECLARE
  v text := pg_get_functiondef('public.bot_historico_pedidos_cliente(bigint,uuid,text,bigint,integer,integer)'::regprocedure);
BEGIN
  v := pg_temp.parche(v, $o$      (SELECT json_agg(json_build_object('producto_id', p.id, 'codigo', p.codigo,
        'nombre', p.nombre, 'cantidad', pi.cantidad, 'subtotal', pi.subtotal)
        ORDER BY pi.subtotal DESC)
       FROM pedido_items pi JOIN productos p ON p.id = pi.producto_id$o$,
  $n$      -- PAT-5-1 (#1262): LEFT JOIN. Sin él, la línea de un producto borrado desaparecía del detalle
      -- y el pedido no sumaba su total.
      (SELECT json_agg(json_build_object('producto_id', pi.producto_id, 'codigo', p.codigo,
        'nombre', COALESCE(p.nombre, '(producto borrado)'), 'cantidad', pi.cantidad, 'subtotal', pi.subtotal)
        ORDER BY pi.subtotal DESC)
       FROM pedido_items pi LEFT JOIN productos p ON p.id = pi.producto_id$n$);
  EXECUTE v;
END
$historico$;

-- -------------------------------------------------------------------------
-- 2 · 1545-b2 · 'en_reparto' no es un estado
-- -------------------------------------------------------------------------
DO $metricas$
DECLARE
  v text := pg_get_functiondef('public.bot_metricas_admin_dia(date,bigint)'::regprocedure);
BEGIN
  v := pg_temp.parche(v, $o$    WHERE estado IN ('pendiente', 'en_preparacion', 'asignado', 'en_reparto')$o$,
    $n$    -- 1545-b2: los estados sin entregar de pedidos_estado_check (el de reparto no existe).
    WHERE estado IN ('pendiente', 'en_preparacion', 'asignado')$n$);
  EXECUTE v;
END
$metricas$;

-- -------------------------------------------------------------------------
-- 3 · Bot-B11 · Retención y tope de códigos
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.purgar_retencion(p_lote integer DEFAULT 5000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_lote           integer := LEAST(GREATEST(COALESCE(p_lote, 5000), 1), 50000);
  v_corte_avisos   timestamptz := now() - interval '90 days';
  v_corte_auditoria timestamptz := now() - interval '24 months';
  v_avisos         integer;
  v_auditoria      integer;
  -- C4b v3 (H4): una clave de alta sólo sirve para el reintento inmediato.
  v_corte_claves   timestamptz := now() - interval '30 days';
  v_claves         integer;
  -- Bot-B11 (ola 3, T10): el bot. Un borrador de pedido y un código de vinculación vencen a los 10
  -- minutos; la memoria del chat es el contexto de la conversación, no un registro (el registro es
  -- bot_audit_log). 30 días: plazo a confirmar con el dueño.
  v_corte_bot      timestamptz := now() - interval '30 days';
  -- Los contadores del cupo se reinician solos cada día: la fila de un chat que no volvió no sirve.
  v_corte_cupo     date := public._tablero_hoy() - 7;
  -- El registro del bot: 90 días, el plazo de la 016 (que lo programaba con pg_cron, que prod no tiene) y
  -- el que promete el /start.
  v_corte_bot_log  timestamptz := now() - interval '90 days';
  -- El gasto por chat: 13 meses (el mismo mes del año anterior todavía se ve).
  v_corte_costo    date := (date_trunc('month', public._tablero_hoy()) - interval '13 months')::date;
  v_borradores     integer;
  v_codigos        integer;
  v_conversaciones integer;
  v_cupos          integer;
  v_cupos_desc     integer;
  v_bot_log        integer;
  v_costo_chat     integer;
BEGIN
  DELETE FROM notificaciones
   WHERE id IN (SELECT n.id FROM notificaciones n
                 WHERE n.created_at < v_corte_avisos
                 ORDER BY n.created_at, n.id
                 LIMIT v_lote);
  GET DIAGNOSTICS v_avisos = ROW_COUNT;

  DELETE FROM audit_logs
   WHERE id IN (SELECT a.id FROM audit_logs a
                 WHERE a.created_at < v_corte_auditoria
                 ORDER BY a.created_at
                 LIMIT v_lote);
  GET DIAGNOSTICS v_auditoria = ROW_COUNT;

  DELETE FROM altas_por_clave
   WHERE clave IN (SELECT k.clave FROM altas_por_clave k
                    WHERE k.created_at < v_corte_claves
                    ORDER BY k.created_at, k.clave
                    LIMIT v_lote);
  GET DIAGNOSTICS v_claves = ROW_COUNT;

  DELETE FROM bot_pedidos_pendientes
   WHERE id IN (SELECT b.id FROM bot_pedidos_pendientes b
                 WHERE b.created_at < v_corte_bot
                 ORDER BY b.created_at, b.id
                 LIMIT v_lote);
  GET DIAGNOSTICS v_borradores = ROW_COUNT;

  DELETE FROM bot_codigos_vinculacion
   WHERE codigo IN (SELECT c.codigo FROM bot_codigos_vinculacion c
                     WHERE c.created_at < v_corte_bot
                     ORDER BY c.created_at, c.codigo
                     LIMIT v_lote);
  GET DIAGNOSTICS v_codigos = ROW_COUNT;

  DELETE FROM bot_conversaciones
   WHERE telegram_user_id IN (SELECT c.telegram_user_id FROM bot_conversaciones c
                               WHERE c.actualizado_at < v_corte_bot
                               ORDER BY c.actualizado_at, c.telegram_user_id
                               LIMIT v_lote);
  GET DIAGNOSTICS v_conversaciones = ROW_COUNT;

  DELETE FROM bot_cupo_uso
   WHERE telegram_user_id IN (SELECT u.telegram_user_id FROM bot_cupo_uso u
                               WHERE u.dia < v_corte_cupo
                               ORDER BY u.dia, u.telegram_user_id
                               LIMIT v_lote);
  GET DIAGNOSTICS v_cupos = ROW_COUNT;

  DELETE FROM bot_cupo_desconocido
   WHERE telegram_user_id IN (SELECT u.telegram_user_id FROM bot_cupo_desconocido u
                               WHERE u.dia < v_corte_cupo
                               ORDER BY u.dia, u.telegram_user_id
                               LIMIT v_lote);
  GET DIAGNOSTICS v_cupos_desc = ROW_COUNT;

  DELETE FROM bot_audit_log
   WHERE id IN (SELECT l.id FROM bot_audit_log l
                 WHERE l.created_at < v_corte_bot_log
                 ORDER BY l.created_at, l.id
                 LIMIT v_lote);
  GET DIAGNOSTICS v_bot_log = ROW_COUNT;

  DELETE FROM bot_costo_llm_chat
   WHERE (mes, telegram_user_id) IN (SELECT c.mes, c.telegram_user_id FROM bot_costo_llm_chat c
                                      WHERE c.mes < v_corte_costo
                                      ORDER BY c.mes, c.telegram_user_id
                                      LIMIT v_lote);
  GET DIAGNOSTICS v_costo_chat = ROW_COUNT;

  RETURN jsonb_build_object(
    'notificaciones', v_avisos,
    'audit_logs', v_auditoria,
    'altas_por_clave', v_claves,
    'bot_pedidos_pendientes', v_borradores,
    'bot_codigos_vinculacion', v_codigos,
    'bot_conversaciones', v_conversaciones,
    'bot_cupo_uso', v_cupos,
    'bot_cupo_desconocido', v_cupos_desc,
    'bot_audit_log', v_bot_log,
    'bot_costo_llm_chat', v_costo_chat,
    'quedan', v_avisos = v_lote OR v_auditoria = v_lote OR v_claves = v_lote
              OR v_borradores = v_lote OR v_codigos = v_lote OR v_conversaciones = v_lote
              OR v_cupos = v_lote OR v_cupos_desc = v_lote OR v_bot_log = v_lote
              OR v_costo_chat = v_lote,
    'corte_notificaciones', v_corte_avisos,
    'corte_audit_logs', v_corte_auditoria,
    'corte_bot', v_corte_bot,
    'corte_bot_audit_log', v_corte_bot_log,
    'corte_bot_costo_llm_chat', v_corte_costo);
END
$function$;

DO $codigo$
DECLARE
  v text := pg_get_functiondef('public.generar_codigo_vinculacion_bot()'::regprocedure);
BEGIN
  v := pg_temp.parche(v, $o$  UPDATE bot_codigos_vinculacion
     SET usado_at = now()
   WHERE perfil_id = auth.uid()
     AND usado_at IS NULL;$o$,
  $n$  -- Bot-B11 (ola 3, T10): tope de 5 códigos por persona en la última hora. Sin él, cada clic dejaba
  -- una fila para siempre. El lock ordena dos pedidos a la vez de la misma persona: sin él, los dos
  -- cuentan 4 y entran los dos.
  PERFORM pg_advisory_xact_lock(hashtext('generar_codigo_vinculacion_bot'), hashtext(auth.uid()::text));
  IF (SELECT count(*) FROM bot_codigos_vinculacion c
       WHERE c.perfil_id = auth.uid() AND c.created_at > now() - interval '1 hour') >= 5 THEN
    RAISE EXCEPTION 'Generaste 5 códigos en la última hora. Usá el último o esperá un rato para pedir otro.'
      USING ERRCODE = 'P0001';
  END IF;

  UPDATE bot_codigos_vinculacion
     SET usado_at = now()
   WHERE perfil_id = auth.uid()
     AND usado_at IS NULL;$n$);
  EXECUTE v;

  -- La lista blanca de auditoria_definer_sin_rol (SEG-A) exime a este cuerpo por su md5: el tope no le
  -- cambia el guard (sigue siendo la sesión del propio usuario), así que se pasa el md5 nuevo.
  v := pg_get_functiondef('public.auditoria_definer_sin_rol()'::regprocedure);
  v := pg_temp.parche(v, $o$('generar_codigo_vinculacion_bot()',         '8bc04a524e8f52ed4bacee339bee5999')$o$,
    format($n$('generar_codigo_vinculacion_bot()',         %L)$n$,
           (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.generar_codigo_vinculacion_bot()'::regprocedure)));
  EXECUTE v;
END
$codigo$;

-- -------------------------------------------------------------------------
-- 4 · Bot-B15 · Dedup por bot y por 48 horas
-- -------------------------------------------------------------------------
LOCK TABLE public.bot_updates_procesados IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.bot_updates_procesados ADD COLUMN bot_id bigint NOT NULL DEFAULT 0;
ALTER TABLE public.bot_updates_procesados DROP CONSTRAINT bot_updates_procesados_pkey;
ALTER TABLE public.bot_updates_procesados ADD CONSTRAINT bot_updates_procesados_pkey PRIMARY KEY (bot_id, update_id);
COMMENT ON COLUMN public.bot_updates_procesados.bot_id IS
  'El número del bot (lo que va antes de los dos puntos en su token; 0 = edge function de antes). Bot-B15: '
  'los update_id de un bot nuevo vuelven a empezar y no son reintentos de otro.';

DROP FUNCTION public.bot_marcar_update(bigint);

CREATE FUNCTION public.bot_marcar_update(p_update_id bigint, p_bot_id bigint DEFAULT 0)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_inserto boolean;
BEGIN
  INSERT INTO public.bot_updates_procesados (bot_id, update_id)
  VALUES (COALESCE(p_bot_id, 0), p_update_id)
  ON CONFLICT (bot_id, update_id) DO NOTHING
  RETURNING true INTO v_inserto;

  -- INTO sin STRICT deja la variable en NULL cuando el INSERT no devolvió
  -- fila, o sea cuando el ON CONFLICT lo descartó: ya lo habíamos visto.
  IF v_inserto IS NULL THEN
    RETURN false;
  END IF;

  -- Bot-B15: 48 horas. Telegram no guarda un update sin entregar más de 24, así que un reintento no
  -- llega después; una marca más larga sólo descarta mensajes nuevos si los update_id vuelven a empezar.
  DELETE FROM public.bot_updates_procesados
  WHERE recibido_at < now() - INTERVAL '48 hours';

  RETURN true;
END;
$function$;

REVOKE ALL ON FUNCTION public.bot_marcar_update(bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bot_marcar_update(bigint, bigint) TO service_role;

-- -------------------------------------------------------------------------
-- 5 · Bot-B19 · El aviso de atrasados de ayer se recupera hoy
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bot_aviso_atrasados_destinatarios(p_hora integer, p_dow integer)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(json_agg(json_build_object(
           'telegram_user_id', d.telegram_user_id,
           'perfil_id',        d.perfil_id,
           'sucursal_id',      d.sucursal_id,
           'sucursal_nombre',  d.sucursal_nombre,
           -- Bot-B19: el día del aviso (la marca se toma con esta fecha) y si es uno que no salió ayer.
           'fecha',            d.fecha,
           'atrasado',         d.atrasado
         ) ORDER BY d.atrasado DESC, d.telegram_user_id, d.sucursal_id), '[]'::json)
    FROM (
      -- #1552 (B-3): como bot_digest_suscripciones, una fila por cada sucursal
      -- ACTIVA asignada (usuario_sucursales), no la foto de bot_usuarios.sucursal_id,
      -- y un chat por perfil y sucursal: el último vinculado. Sin sucursal, nada.
      SELECT DISTINCT ON (bu.perfil_id, s.id, f.atrasado)
             bu.telegram_user_id,
             bu.perfil_id,
             s.id            AS sucursal_id,
             s.nombre::text  AS sucursal_nombre,
             f.fecha,
             f.atrasado
        FROM bot_usuarios bu
        JOIN perfiles p ON p.id = bu.perfil_id
        JOIN usuario_sucursales us ON us.usuario_id = bu.perfil_id
        JOIN sucursales s ON s.id = us.sucursal_id AND s.activa IS TRUE
        LEFT JOIN bot_digest_config c ON c.perfil_id = bu.perfil_id
        -- Hoy (el día de la semana es p_dow) y, Bot-B19, ayer (el ISO anterior: lunes 1 → domingo 7).
        CROSS JOIN (VALUES (public._tablero_hoy(), false, p_dow),
                           (public._tablero_hoy() - 1, true, ((p_dow + 5) % 7) + 1)) AS f(fecha, atrasado, dow)
       WHERE bu.activo AND p.activo AND p.rol = 'preventista'
         -- Activado por defecto (decisión del dueño, 2026-10-09).
         AND COALESCE(c.aviso_atrasados_activo, TRUE)
         -- #1309: desde su hora, no sólo dentro de ella. El cron horario de GitHub
         -- se saltea horas. El de ayer también sale desde su hora de hoy, no a la medianoche (#1387).
         AND COALESCE(c.aviso_atrasados_hora, 8) <= p_hora::SMALLINT
         AND f.dow::SMALLINT = ANY (COALESCE(c.aviso_atrasados_dias, ARRAY[1]::SMALLINT[]))
         -- El de ayer, sólo si hoy no le toca: el de hoy ya lleva la lista al día.
         AND NOT (f.atrasado AND p_dow::SMALLINT = ANY (COALESCE(c.aviso_atrasados_dias, ARRAY[1]::SMALLINT[])))
         -- El de hoy: sin marca, o con 'error'. Una 'enviando' es una corrida que murió en el medio: no
         -- se reintenta, como el resumen (#1309).
         AND (f.atrasado OR NOT EXISTS (
           SELECT 1 FROM bot_avisos_atrasados_enviados a
            WHERE a.perfil_id = bu.perfil_id
              AND a.fecha = f.fecha
              AND a.status <> 'error'
         ))
         -- El de ayer: sin ninguna marca de ayer (un 'error' de ayer ya se reintentó en su día) ni de
         -- hoy (la edge function de antes lo reserva con la fecha de hoy: sin esto, el día del deploy
         -- salía dos veces).
         AND (NOT f.atrasado OR NOT EXISTS (
           SELECT 1 FROM bot_avisos_atrasados_enviados a
            WHERE a.perfil_id = bu.perfil_id
              AND a.fecha IN (f.fecha, public._tablero_hoy())
         ))
         -- El de ayer, sólo si ayer ya estaba vinculado y lo que tenía configurado sigue igual: la
         -- configuración de ayer no se guarda, así que una tocada hoy no se recupera.
         AND (NOT f.atrasado OR (
           bu.vinculado_at < (public._tablero_hoy()::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires')
           AND (c.perfil_id IS NULL
                OR c.actualizado_at < (public._tablero_hoy()::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires'))
         ))
       ORDER BY bu.perfil_id, s.id, f.atrasado, bu.vinculado_at DESC, bu.telegram_user_id DESC
    ) d;
$function$;

-- -------------------------------------------------------------------------
-- 6 · Bot-B10 · Cupo de gasto por chat
-- -------------------------------------------------------------------------
ALTER TABLE public.bot_presupuesto_llm
  ADD COLUMN tope_chat_pct numeric(5,2) NOT NULL DEFAULT 25
  CONSTRAINT bot_presupuesto_llm_tope_chat_pct_check CHECK (tope_chat_pct > 0 AND tope_chat_pct <= 100);
COMMENT ON COLUMN public.bot_presupuesto_llm.tope_chat_pct IS
  'Bot-B10: qué parte del techo del mes (en %) puede gastar un solo chat. El que se pasa queda en sólo botones '
  'hasta fin de mes (decisión del dueño, 03/12); los demás siguen igual.';

CREATE TABLE public.bot_costo_llm_chat (
  mes              date    NOT NULL CONSTRAINT bot_costo_llm_chat_mes_check CHECK (EXTRACT(day FROM mes) = 1),
  telegram_user_id bigint  NOT NULL,
  usd              numeric(12,6) NOT NULL DEFAULT 0
                   CONSTRAINT bot_costo_llm_chat_usd_check CHECK (usd >= 0 AND usd <> 'NaN'),
  llamadas         integer NOT NULL DEFAULT 0 CONSTRAINT bot_costo_llm_chat_llamadas_check CHECK (llamadas >= 0),
  actualizado_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (mes, telegram_user_id)
);
COMMENT ON TABLE public.bot_costo_llm_chat IS
  'Bot-B10: el gasto del asistente por chat y por mes. Sólo de server (bot_costo_llm_sumar).';
ALTER TABLE public.bot_costo_llm_chat ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.bot_costo_llm_chat FROM PUBLIC, anon, authenticated;

DROP FUNCTION public.bot_costo_llm_sumar(numeric, integer);

CREATE FUNCTION public.bot_costo_llm_sumar(p_usd numeric, p_llamadas integer, p_telegram_user_id bigint DEFAULT NULL)
 RETURNS json
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_mes    DATE := date_trunc('month', (now() AT TIME ZONE 'America/Argentina/Buenos_Aires'))::date;
  v_techo  NUMERIC;
  v_pct    NUMERIC;
  v_tope   NUMERIC;
  v_usd    NUMERIC;
  v_chat   NUMERIC;
  v_avisar TEXT;
BEGIN
  SELECT techo_usd_mes, tope_chat_pct INTO v_techo, v_pct FROM bot_presupuesto_llm WHERE id;
  v_techo := COALESCE(v_techo, 10);
  v_tope  := ROUND(v_techo * COALESCE(v_pct, 25) / 100, 6);

  -- Una respuesta del bot cuesta centésimos de centavo. Un valor negativo o
  -- de cientos de dólares es un bug del cálculo, no un gasto: no se suma.
  IF p_usd IS NULL OR p_usd < 0 OR p_usd > 50 OR p_llamadas IS NULL OR p_llamadas < 0 THEN
    RAISE EXCEPTION 'bot_costo_llm_sumar: valores fuera de rango (usd %, llamadas %)', p_usd, p_llamadas;
  END IF;

  INSERT INTO bot_costo_llm_mensual AS c (mes, usd, llamadas)
  VALUES (v_mes, p_usd, p_llamadas)
  ON CONFLICT (mes) DO UPDATE SET
    usd = c.usd + EXCLUDED.usd,
    llamadas = c.llamadas + EXCLUDED.llamadas,
    actualizado_at = now()
  RETURNING usd INTO v_usd;

  -- Bot-B10: lo del chat, aparte. Sin chat (la edge function de antes), sólo el total.
  IF p_telegram_user_id IS NOT NULL THEN
    INSERT INTO bot_costo_llm_chat AS c (mes, telegram_user_id, usd, llamadas)
    VALUES (v_mes, p_telegram_user_id, p_usd, p_llamadas)
    ON CONFLICT (mes, telegram_user_id) DO UPDATE SET
      usd = c.usd + EXCLUDED.usd,
      llamadas = c.llamadas + EXCLUDED.llamadas,
      actualizado_at = now()
    RETURNING usd INTO v_chat;
  END IF;

  -- El aviso de agotado gana al del 80% si una sola respuesta cruza los dos.
  UPDATE bot_costo_llm_mensual SET agotado_at = now(), aviso_80_at = COALESCE(aviso_80_at, now())
   WHERE mes = v_mes AND agotado_at IS NULL AND usd >= v_techo
  RETURNING 'agotado' INTO v_avisar;
  IF v_avisar IS NULL THEN
    UPDATE bot_costo_llm_mensual SET aviso_80_at = now()
     WHERE mes = v_mes AND aviso_80_at IS NULL AND usd >= 0.8 * v_techo
    RETURNING '80' INTO v_avisar;
  END IF;

  RETURN json_build_object(
    'mes', v_mes,
    'usd', ROUND(v_usd, 4),
    'techo', v_techo,
    'nivel', CASE WHEN v_usd >= v_techo THEN 'agotado'
                  WHEN v_usd >= 0.8 * v_techo THEN 'aviso'
                  ELSE 'ok' END,
    'avisar', v_avisar,
    'usd_chat', ROUND(COALESCE(v_chat, 0), 4),
    'tope_chat', v_tope,
    'nivel_chat', CASE WHEN COALESCE(v_chat, 0) >= v_tope THEN 'agotado' ELSE 'ok' END
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.bot_costo_llm_sumar(numeric, integer, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bot_costo_llm_sumar(numeric, integer, bigint) TO service_role;

DROP FUNCTION public.bot_costo_llm_estado();

CREATE FUNCTION public.bot_costo_llm_estado(p_telegram_user_id bigint DEFAULT NULL)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH m AS (
    SELECT date_trunc('month', (now() AT TIME ZONE 'America/Argentina/Buenos_Aires'))::date AS mes
  ),
  t AS (SELECT COALESCE((SELECT techo_usd_mes FROM bot_presupuesto_llm WHERE id), 10) AS techo,
               COALESCE((SELECT tope_chat_pct FROM bot_presupuesto_llm WHERE id), 25) AS pct),
  g AS (SELECT COALESCE((SELECT usd FROM bot_costo_llm_mensual c, m WHERE c.mes = m.mes), 0) AS usd),
  -- Bot-B10: lo que gastó este chat en el mes (0 sin chat).
  ch AS (SELECT COALESCE((SELECT c.usd FROM bot_costo_llm_chat c, m
                           WHERE c.mes = m.mes AND c.telegram_user_id = p_telegram_user_id), 0) AS usd)
  SELECT json_build_object(
    'mes', m.mes,
    'usd', ROUND(g.usd, 4),
    'techo', t.techo,
    'nivel', CASE WHEN g.usd >= t.techo THEN 'agotado'
                  WHEN g.usd >= 0.8 * t.techo THEN 'aviso'
                  ELSE 'ok' END,
    'usd_chat', ROUND(ch.usd, 4),
    'tope_chat', ROUND(t.techo * t.pct / 100, 6),
    'nivel_chat', CASE WHEN ch.usd >= ROUND(t.techo * t.pct / 100, 6) THEN 'agotado' ELSE 'ok' END
  )
  FROM m, t, g, ch;
$function$;

REVOKE ALL ON FUNCTION public.bot_costo_llm_estado(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bot_costo_llm_estado(bigint) TO service_role;

-- -------------------------------------------------------------------------
-- 7 · PRM-6 · El cupo de las promos con límite, para la vista previa del bot
-- -------------------------------------------------------------------------
-- `promos_cupo` es la de la app: mira auth.uid() y la sucursal activa del header, y el bot corre con
-- service_role. Ésta es la misma cuenta (`_promo_usos`, la del trigger) para una sucursal que pasa el
-- server. Sólo de server.
CREATE FUNCTION public.bot_promos_cupo(p_sucursal_id bigint)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(json_agg(json_build_object(
           'promocion_id', pr.id,
           'limite_usos',  pr.limite_usos,
           'usos',         u.usos,
           'quedan',       GREATEST(pr.limite_usos - (u.usos - u.del_pedido), 0)
         ) ORDER BY pr.id), '[]'::json)
    FROM promociones pr
   CROSS JOIN LATERAL public._promo_usos(pr.id, NULL) u
   WHERE pr.sucursal_id = p_sucursal_id
     AND pr.limite_usos IS NOT NULL;
$function$;

REVOKE ALL ON FUNCTION public.bot_promos_cupo(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bot_promos_cupo(bigint) TO service_role;

-- -------------------------------------------------------------------------
-- 8 · Bot-B21 · El cupo de quien no está vinculado, aparte
-- -------------------------------------------------------------------------
-- La misma cuenta que `bot_consumir_cupo` (por minuto y por día argentino), en su propia tabla: con la
-- de los vinculados, lo que alguien mandaba antes de vincularse le gastaba el cupo del día.
CREATE TABLE public.bot_cupo_desconocido (
  telegram_user_id bigint      PRIMARY KEY,
  minuto_inicio    timestamptz NOT NULL,
  conteo_minuto    integer     NOT NULL CONSTRAINT bot_cupo_desconocido_minuto_check CHECK (conteo_minuto >= 0),
  dia              date        NOT NULL,
  conteo_dia       integer     NOT NULL CONSTRAINT bot_cupo_desconocido_dia_check CHECK (conteo_dia >= 0)
);
COMMENT ON TABLE public.bot_cupo_desconocido IS
  'Bot-B21: el cupo de mensajes de quien no está vinculado al bot. Sólo de server (bot_consumir_cupo_desconocido).';
ALTER TABLE public.bot_cupo_desconocido ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.bot_cupo_desconocido FROM PUBLIC, anon, authenticated;
-- purgar_retencion es INVOKER y la corre service_role.
GRANT SELECT, DELETE ON TABLE public.bot_cupo_desconocido TO service_role;
GRANT SELECT, DELETE ON TABLE public.bot_costo_llm_chat TO service_role;

CREATE FUNCTION public.bot_consumir_cupo_desconocido(
  p_telegram_user_id bigint, p_max_por_minuto integer, p_max_por_dia integer
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_minuto TIMESTAMPTZ := date_trunc('minute', now());
  v_dia    DATE        := public._tablero_hoy();
  v_min    INTEGER;
  v_dia_n  INTEGER;
BEGIN
  INSERT INTO bot_cupo_desconocido AS c (telegram_user_id, minuto_inicio, conteo_minuto, dia, conteo_dia)
  VALUES (p_telegram_user_id, v_minuto, 1, v_dia, 1)
  ON CONFLICT (telegram_user_id) DO UPDATE
     SET conteo_minuto = CASE WHEN c.minuto_inicio = v_minuto THEN c.conteo_minuto + 1 ELSE 1 END,
         minuto_inicio = v_minuto,
         conteo_dia    = CASE WHEN c.dia = v_dia THEN c.conteo_dia + 1 ELSE 1 END,
         dia           = v_dia
  RETURNING c.conteo_minuto, c.conteo_dia INTO v_min, v_dia_n;

  -- `avisar`: el primer mensaje que se pasa en su ventana (el minuto o el día) recibe UN aviso; los
  -- siguientes de esa ventana, silencio (decisión del dueño, 03/12). Como el contador sigue sumando,
  -- sale una sola vez por ventana y no sirve para hacer hablar al bot.
  IF v_dia_n > p_max_por_dia THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'por_dia', 'conteo', v_dia_n,
                              'avisar', v_dia_n = p_max_por_dia + 1);
  END IF;
  IF v_min > p_max_por_minuto THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'por_minuto', 'conteo', v_min,
                              'avisar', v_min = p_max_por_minuto + 1);
  END IF;
  RETURN jsonb_build_object('ok', true, 'conteo_dia', v_dia_n);
END;
$function$;

REVOKE ALL ON FUNCTION public.bot_consumir_cupo_desconocido(bigint, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bot_consumir_cupo_desconocido(bigint, integer, integer) TO service_role;

-- -------------------------------------------------------------------------
-- POSCONDICIONES
-- -------------------------------------------------------------------------
DO $pos$
DECLARE
  r record;
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('bot_marcar_update', 'bot_costo_llm_sumar', 'bot_costo_llm_estado')) <> 3 THEN
    RAISE EXCEPTION 'mig NNN · quedó más de una firma';
  END IF;

  FOR r IN SELECT * FROM (VALUES
    ('public.bot_ventas_periodo(date,date,bigint,integer)', true, false),
    ('public.bot_historico_pedidos_cliente(bigint,uuid,text,bigint,integer,integer)', true, false),
    ('public.bot_metricas_admin_dia(date,bigint)', true, false),
    ('public.purgar_retencion(integer)', false, false),
    ('public.generar_codigo_vinculacion_bot()', true, true),
    ('public.bot_marcar_update(bigint,bigint)', true, false),
    ('public.bot_aviso_atrasados_destinatarios(integer,integer)', true, false),
    ('public.bot_costo_llm_sumar(numeric,integer,bigint)', true, false),
    ('public.bot_costo_llm_estado(bigint)', true, false),
    ('public.bot_promos_cupo(bigint)', true, false),
    ('public.bot_consumir_cupo_desconocido(bigint,integer,integer)', true, false)
  ) AS t(f, definer, auth) LOOP
    IF (SELECT prosecdef FROM pg_proc WHERE oid = r.f::regprocedure) IS DISTINCT FROM r.definer
       OR NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(p.proconfig) c
                       WHERE p.oid = r.f::regprocedure AND c ~ '^search_path=.*pg_temp$') THEN
      RAISE EXCEPTION 'mig NNN · % no quedó con su DEFINER o su search_path con pg_temp', r.f;
    END IF;
    IF has_function_privilege('authenticated', r.f::regprocedure, 'EXECUTE') IS DISTINCT FROM r.auth
       OR has_function_privilege('anon', r.f::regprocedure, 'EXECUTE')
       OR NOT has_function_privilege('service_role', r.f::regprocedure, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig NNN · EXECUTE sobre % no es el esperado', r.f;
    END IF;
  END LOOP;

  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.bot_ventas_periodo(date,date,bigint,integer)'::regprocedure)
       ~ '[^T] JOIN productos p ON'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.bot_historico_pedidos_cliente(bigint,uuid,text,bigint,integer,integer)'::regprocedure)
       ~ 'pi JOIN productos'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.bot_metricas_admin_dia(date,bigint)'::regprocedure)
       ~ 'en_reparto'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.generar_codigo_vinculacion_bot()'::regprocedure)
       !~ 'pg_advisory_xact_lock' THEN
    RAISE EXCEPTION 'mig NNN · un parche no quedó';
  END IF;

  IF has_table_privilege('authenticated', 'public.bot_costo_llm_chat', 'SELECT')
     OR has_table_privilege('anon', 'public.bot_costo_llm_chat', 'SELECT')
     OR has_table_privilege('authenticated', 'public.bot_costo_llm_chat', 'INSERT')
     OR has_table_privilege('authenticated', 'public.bot_cupo_desconocido', 'SELECT')
     OR has_table_privilege('anon', 'public.bot_cupo_desconocido', 'SELECT') THEN
    RAISE EXCEPTION 'mig NNN · bot_costo_llm_chat quedó al alcance del REST';
  END IF;

  IF EXISTS (SELECT 1 FROM public.auditoria_definer_sin_rol()) THEN
    RAISE EXCEPTION 'mig NNN · auditoria_definer_sin_rol encuentra algo: %',
      (SELECT string_agg(a::text, '; ') FROM public.auditoria_definer_sin_rol() a);
  END IF;
END
$pos$;

COMMIT;
