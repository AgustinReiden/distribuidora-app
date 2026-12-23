-- =========================================================================
-- 605 · «ENTREGADO AYER» EN EL RESUMEN DE TELEGRAM (auditoría 2026-12, punto 09-3)
--
-- Ensayo: scripts/test-resumen-entregado-ayer.sql (falla sin esta migración en E1, E3, E4, E5 y E8).
--
-- Decisión del dueño: el resumen del día cuenta TODO lo entregado ese día, aunque se haya pedido
-- antes, y no resta notas de crédito: es mercadería entregada, no la venta. `entregado_dia` de
-- bot_metricas_admin_dia iba por `pedidos.fecha`: lo pedido un día y entregado al siguiente no salía
-- en el resumen de ninguno de los dos días. Pasa al día argentino de `fecha_entrega`. La venta de los
-- reportes sigue por la fecha del pedido, y el resto de la función no cambia.
--
-- El JSON conserva su forma: la edge function y esta migración se publican en cualquier orden.
-- Se parcha por ancla sobre el cuerpo vigente (premisa de md5). Permisos y firma no cambian.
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
  c_f     constant regprocedure := 'public.bot_metricas_admin_dia(date,bigint)'::regprocedure;
  c_antes constant text := $a$    WHERE fecha = p_fecha
      AND estado = 'entregado' AND canal <> 'cambio'
$a$;
  c_ahora constant text := $a$    -- 09-3 (auditoría 2026-12, decisión del dueño): lo entregado ese día argentino, aunque se haya
    -- pedido antes. No es la venta de los reportes, que va por la fecha del pedido.
    WHERE fecha_entrega >= (p_fecha::timestamp AT TIME ZONE 'America/Argentina/Tucuman')
      AND fecha_entrega <  ((p_fecha + 1)::timestamp AT TIME ZONE 'America/Argentina/Tucuman')
      AND estado = 'entregado' AND canal <> 'cambio'
$a$;
  v_md5 text;
  v_def text;
BEGIN
  SELECT md5(prosrc) INTO v_md5 FROM pg_proc WHERE oid = c_f;
  IF v_md5 IS DISTINCT FROM 'd6ee2664a5fd1ba0d003146c5f4e57f7' THEN
    RAISE EXCEPTION 'mig 09-3 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', c_f, v_md5;
  END IF;
  v_def := pg_get_functiondef(c_f);
  IF (length(v_def) - length(replace(v_def, c_antes, ''))) <> length(c_antes) THEN
    RAISE EXCEPTION 'mig 09-3 · el ancla de entregado_dia no está exactamente una vez';
  END IF;
  -- 531 (B15): el CREATE OR REPLACE lleva la cláusula SET; sin ella la borraría.
  IF position(E' SET search_path TO ''public'', ''pg_temp''\n' IN v_def) = 0 THEN
    RAISE EXCEPTION 'mig 09-3 · no encuentro el search_path de %', c_f;
  END IF;
  EXECUTE replace(v_def, c_antes, c_ahora);

  IF has_function_privilege('anon', c_f, 'EXECUTE') OR has_function_privilege('authenticated', c_f, 'EXECUTE')
     OR NOT has_function_privilege('service_role', c_f, 'EXECUTE') THEN
    RAISE EXCEPTION 'mig 09-3 · los permisos de % no quedaron como estaban', c_f;
  END IF;
END
$parche$;

COMMIT;
