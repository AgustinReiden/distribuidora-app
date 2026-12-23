-- =========================================================================
-- 606 · QUÉ PEDIDOS ESTÁN ATRASADOS (auditoría 2026-12, punto 15-6)
--
-- Ensayo: scripts/test-atrasados-preventista.sql (falla sin esta migración en A1–A4 y N1–N3).
--
-- El cartel de /pedidos contaba todo lo que no estaba entregado ni cancelado, también lo que sale
-- mañana. Decisión del dueño: un pedido para hoy recién es atrasado mañana, o en el momento en que el
-- chofer lo marca «no entregado»; y el marcado que vuelve a salir sigue atrasado hasta entregarse.
--
-- jornada_preventista_detalle agrega a cada pedido la clave `atrasado` (true/false). La lista no se
-- achica: «Mis entregas» usa la misma rama para mostrar todo lo que está sin resolver, y su total lo da
-- jornadas_preventista. Con día (lo ya resuelto) es siempre false.
--
-- Se parcha por ancla sobre el cuerpo vigente (premisa de md5). Permisos y firma no cambian. La
-- pantalla y esta migración se publican en cualquier orden: sin la clave, el cartel los cuenta todos.
--
-- Revertir: la misma ancla al revés.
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

DO $parche$
DECLARE
  c_f     constant regprocedure := 'public.jornada_preventista_detalle(date,uuid)'::regprocedure;
  c_antes constant text := $a$    'fecha_pedido',  f.fecha,
$a$;
  c_ahora constant text := $a$    'fecha_pedido',  f.fecha,
    -- 15-6 (auditoría 2026-12, decisión del dueño): venció su día de entrega (sin día, el del pedido),
    -- o el chofer lo marcó «no entregado» alguna vez. La marca vive en la parada hasta que la ruta lo
    -- vuelve a sacar; ahí pasa al historial (_no_entregas_al_historial).
    'atrasado', p_dia IS NULL AND (
      COALESCE(f.fecha_entrega_programada, f.fecha) < public._tablero_hoy()
      OR f.entrega_refechada_desde IS NOT NULL
      OR EXISTS (SELECT 1 FROM recorrido_pedidos rp
                  WHERE rp.pedido_id = f.id AND rp.estado_entrega = 'no_entregado')
      OR EXISTS (SELECT 1 FROM pedido_historial h
                  WHERE h.pedido_id = f.id AND h.campo_modificado = 'no_entrega')),
$a$;
  v_md5 text;
  v_def text;
BEGIN
  SELECT md5(prosrc) INTO v_md5 FROM pg_proc WHERE oid = c_f;
  IF v_md5 IS DISTINCT FROM '3f1ce5b3bccfb952dc2188d412433401' THEN
    RAISE EXCEPTION 'mig 15-6 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', c_f, v_md5;
  END IF;
  v_def := pg_get_functiondef(c_f);
  IF (length(v_def) - length(replace(v_def, c_antes, ''))) <> length(c_antes) THEN
    RAISE EXCEPTION 'mig 15-6 · el ancla de fecha_pedido no está exactamente una vez';
  END IF;
  -- 531 (B15): el CREATE OR REPLACE lleva la cláusula SET; sin ella la borraría.
  IF position(E' SET search_path TO ''public'', ''pg_temp''\n' IN v_def) = 0 THEN
    RAISE EXCEPTION 'mig 15-6 · no encuentro el search_path de %', c_f;
  END IF;
  EXECUTE replace(v_def, c_antes, c_ahora);

  IF has_function_privilege('anon', c_f, 'EXECUTE') OR NOT has_function_privilege('authenticated', c_f, 'EXECUTE') THEN
    RAISE EXCEPTION 'mig 15-6 · los permisos de % no quedaron como estaban', c_f;
  END IF;
END
$parche$;

COMMIT;
