-- =========================================================================
-- NNN · DESDE QUÉ DÍA CIERRA LAS CAJAS CADA SUCURSAL, Y EL AVISO DE LAS QUE QUEDARON SIN CERRAR
-- (sobre la 462, que cuenta las rendiciones sin controlar en el resumen de Telegram, y la 605)
--
-- Se aplica en LF y antes del 04/01/2027, que es cuando arranca la sucursal 1. Ensayo:
-- scripts/test-cierra-cajas-desde.sql (sin esta migración falla).
--
-- Decisiones del dueño (24/12):
--   · Cada sucursal tiene la fecha desde la que cierra cajas. La 1 arranca el 04/01/2027; la 2 queda sin
--     fecha, que es «como hoy». La cambia sólo un admin, para su sucursal.
--   · Con fecha, una caja sin cerrar se cuenta desde ese día y no deja de contarse a la semana. Cambia la
--     del 05/11 (462, #1455) sólo para esas sucursales; sin fecha siguen los últimos 7 días. En las dos se
--     conserva la espera de más de 2 días.
--   · El aviso dice qué sucursal no cierra, desde cuándo y cuál fue la última cerrada, y los admins de esa
--     sucursal que ya reciben el resumen de Telegram lo ven sin prender nada.
--
-- 1 · politicas_comerciales.cierra_cajas_desde (NULL = sin fecha) y su semilla. Reservada: sin GRANT de
--     columna; la da politica_comercial_reservada() a admin y encargado.
-- 2 · actualizar_cierra_cajas_desde(p_fecha): sólo admin, la sucursal activa; NULL la quita.
-- 3 · politica_comercial_reservada() suma la columna al final. Cambia el RETURNS: va con DROP y CREATE.
-- 4 · _cajas_sin_cerrar(p_sucursales): la cuenta, una sola, para la app y para Telegram. Sólo de server.
-- 5 · cajas_sin_cerrar(): la de la sucursal activa, para admin y encargado. A otro no le devuelve filas.
-- 6 · bot_metricas_admin_dia usa la cuenta, y rendiciones_pendientes suma `sucursales`.
-- 7 · Prende la sección «rendiciones» del resumen.
--
-- La app publicada sigue igual con esta base: ninguna firma que llame cambia, y la columna y la clave
-- nuevas las ignora. La función telegram-digest se publica antes o después: la de hoy ignora `sucursales`,
-- y la nueva sin `sucursales` escribe el renglón de siempre.
--
-- PREMISAS: el md5 de prosrc de las dos funciones que reemplaza.
-- LOCKS: ADD COLUMN sin default y ADD CONSTRAINT sobre politicas_comerciales (una fila por sucursal),
-- breves, con lock_timeout.
--
-- Revertir: en bot_metricas_admin_dia, volver los CTE rend_sucursales, rend_dias y rendiciones_pendientes de
-- antes; politica_comercial_reservada() de la 594; DROP de las tres funciones nuevas y de la columna. La
-- sección prendida se apaga desde el panel.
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

DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.bot_metricas_admin_dia(date,bigint)', 'bf406872a8eb4b744bd73e70c7b7b9fa'),
    ('public.politica_comercial_reservada()', 'de6b98998db7d475fa365eb6d385c393')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig cajas · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig cajas · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
END
$premisas$;

-- ---------------------------------------------------------------------------
-- 1 · La fecha.
-- ---------------------------------------------------------------------------
ALTER TABLE public.politicas_comerciales ADD COLUMN cierra_cajas_desde date;
-- 'infinity' es una fecha válida para Postgres y no para la app.
ALTER TABLE public.politicas_comerciales
  ADD CONSTRAINT politicas_cierra_cajas_desde_finita CHECK (isfinite(cierra_cajas_desde));
COMMENT ON COLUMN public.politicas_comerciales.cierra_cajas_desde IS
  'Desde qué día la sucursal cierra las cajas (inclusive). NULL: sin fecha, se avisan sólo las sin cerrar de los últimos 7 días. Reservada: la lee politica_comercial_reservada(), la cambia el admin con actualizar_cierra_cajas_desde.';

INSERT INTO public.politicas_comerciales (sucursal_id, cierra_cajas_desde)
SELECT s.id, DATE '2027-01-04' FROM public.sucursales s WHERE s.id = 1
ON CONFLICT (sucursal_id) DO UPDATE SET cierra_cajas_desde = EXCLUDED.cierra_cajas_desde;

-- ---------------------------------------------------------------------------
-- 2 · La cambia un admin.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.actualizar_cierra_cajas_desde(p_fecha date)
 RETURNS date
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal bigint := public.current_sucursal_id();
BEGIN
  IF v_sucursal IS NULL THEN
    RAISE EXCEPTION 'No se pudo determinar la sucursal activa';
  END IF;
  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Sólo un admin puede cambiar desde qué día se cierran las cajas' USING ERRCODE = '42501';
  END IF;
  IF NOT isfinite(p_fecha) THEN
    RAISE EXCEPTION 'Esa fecha no es válida' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.politicas_comerciales (sucursal_id, cierra_cajas_desde, actualizado_por, actualizado_en)
  VALUES (v_sucursal, p_fecha, auth.uid(), now())
  ON CONFLICT (sucursal_id) DO UPDATE
    SET cierra_cajas_desde = EXCLUDED.cierra_cajas_desde,
        actualizado_por    = EXCLUDED.actualizado_por,
        actualizado_en     = EXCLUDED.actualizado_en;
  RETURN p_fecha;
END
$function$;
REVOKE ALL ON FUNCTION public.actualizar_cierra_cajas_desde(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.actualizar_cierra_cajas_desde(date) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3 · La leen admin y encargado.
-- ---------------------------------------------------------------------------
DROP FUNCTION public.politica_comercial_reservada();
CREATE FUNCTION public.politica_comercial_reservada()
 RETURNS TABLE(comision_pct_preventista numeric, comision_pct_otros numeric, combo_margen_minimo_pct numeric, combo_descuento_maximo_pct numeric, ventana_precio_anterior_horas integer, comision_pct_simulacion numeric, dias_aviso_transferencia integer, venta_empleados_cuenta_metas boolean, alicuota_iibb_pct numeric, cierra_cajas_desde date)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT pc.comision_pct_preventista, pc.comision_pct_otros, pc.combo_margen_minimo_pct,
         pc.combo_descuento_maximo_pct, pc.ventana_precio_anterior_horas,
         -- D11 (reportes-R5): el % de la simulación del gerencial.
         pc.comision_pct_simulacion,
         -- Ola 3 (#1730): los días después de los que avisa una transferencia sin verificar.
         pc.dias_aviso_transferencia,
         -- #1727: si la venta a empleados cuenta para las metas.
         pc.venta_empleados_cuenta_metas,
         -- #1269: la alícuota de ingresos brutos del estado de resultados.
         pc.alicuota_iibb_pct,
         -- Desde qué día la sucursal cierra las cajas (NULL: sin fecha).
         pc.cierra_cajas_desde
    FROM public.politicas_comerciales pc
   WHERE pc.sucursal_id = public.current_sucursal_id()
     AND public.es_encargado_o_admin();
$function$;
REVOKE ALL ON FUNCTION public.politica_comercial_reservada() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.politica_comercial_reservada() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4 · La cuenta: una fila por sucursal pedida, también con 0.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._cajas_sin_cerrar(p_sucursales bigint[])
 RETURNS TABLE(sucursal_id bigint, sucursal text, cierra_desde date, cantidad integer, mas_vieja date, ultima_cerrada date)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- #1455: los días (chofer, fecha) de la grilla de Rendiciones sin confirmar ni resolver (una
  -- disconformidad cuenta), de hace más de 2 días argentinos: desde cierra_cajas_desde o, sin fecha, de
  -- los últimos 7. El esqueleto es el de obtener_resumen_rendiciones, sin las cerradas.
  WITH suc AS (
    SELECT s.id AS sid, s.nombre::text AS nombre, pc.cierra_cajas_desde AS cierra,
           COALESCE(pc.cierra_cajas_desde, public._tablero_hoy() - 7) AS desde,
           public._tablero_hoy() - 3 AS hasta
      FROM public.sucursales s
      LEFT JOIN public.politicas_comerciales pc ON pc.sucursal_id = s.id
     WHERE s.id = ANY (p_sucursales)
  ),
  rango AS (
    SELECT sid, desde, hasta FROM suc WHERE desde <= hasta
  ),
  dias AS (
    -- #1248: los cobros salen de _rendicion_pagos, que para un día cerrado lee su foto.
    SELECT r.sid, x.t_id, x.f
      FROM rango r
     CROSS JOIN LATERAL public._rendicion_pagos(r.sid, r.desde, r.hasta) x
     WHERE x.t_id IS NOT NULL
       AND COALESCE(x.forma_pago, '') <> 'adelanto_sueldo'
    UNION
    SELECT r.sid, e.t_id, e.f
      FROM rango r
     CROSS JOIN LATERAL public._rendicion_entregas(r.sid, r.desde, r.hasta) e
    UNION
    SELECT r.sid, g.rendicion_transportista_id, g.rendicion_fecha
      FROM rango r
      JOIN public.gastos g ON g.sucursal_id = r.sid
     WHERE g.origen_pago = 'rendicion' AND g.anulado_at IS NULL
       AND g.rendicion_fecha BETWEEN r.desde AND r.hasta
    UNION
    SELECT m.rendicion_sucursal_id, m.rendicion_transportista_id, m.rendicion_fecha
      FROM rango r
      JOIN public.empleado_movimientos m ON m.rendicion_sucursal_id = r.sid
     WHERE m.tipo IN ('pago', 'faltante')
       AND m.rendicion_fecha BETWEEN r.desde AND r.hasta
     GROUP BY m.rendicion_sucursal_id, m.rendicion_transportista_id, m.rendicion_fecha, m.tipo
    HAVING SUM(m.monto) <> 0
  ),
  sin_cerrar AS (
    SELECT d.sid, count(*)::int AS cantidad, min(d.f) AS mas_vieja
      FROM dias d
      JOIN public.perfiles tr ON tr.id = d.t_id
      LEFT JOIN public.rendiciones_control rc
        ON  rc.fecha = d.f
        AND rc.transportista_id = d.t_id
        AND rc.sucursal_id = d.sid
     WHERE COALESCE(rc.estado, 'pendiente') NOT IN ('confirmada', 'resuelta')
     GROUP BY d.sid
  )
  SELECT s.sid, s.nombre, s.cierra, COALESCE(sc.cantidad, 0), sc.mas_vieja,
         (SELECT max(rc.fecha) FROM public.rendiciones_control rc
           WHERE rc.sucursal_id = s.sid AND rc.estado IN ('confirmada', 'resuelta'))
    FROM suc s
    LEFT JOIN sin_cerrar sc ON sc.sid = s.sid
   ORDER BY s.sid;
$function$;
REVOKE ALL ON FUNCTION public._cajas_sin_cerrar(bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._cajas_sin_cerrar(bigint[]) TO service_role;

-- ---------------------------------------------------------------------------
-- 5 · La de la app.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.cajas_sin_cerrar()
 RETURNS TABLE(sucursal_id bigint, sucursal text, cierra_desde date, cantidad integer, mas_vieja date, dias_mas_vieja integer, ultima_cerrada date)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal bigint := public.current_sucursal_id();
BEGIN
  -- Como politica_comercial_reservada: a quien no es admin ni encargado, ninguna fila.
  IF v_sucursal IS NULL OR NOT public.es_encargado_o_admin() THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT c.sucursal_id, c.sucursal, c.cierra_desde, c.cantidad, c.mas_vieja,
         COALESCE(public._tablero_hoy() - c.mas_vieja, 0), c.ultima_cerrada
    FROM public._cajas_sin_cerrar(ARRAY[v_sucursal]) c;
END
$function$;
REVOKE ALL ON FUNCTION public.cajas_sin_cerrar() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cajas_sin_cerrar() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6 · El resumen de Telegram: los tres CTE de la 462 pasan a leer la cuenta.
-- ---------------------------------------------------------------------------
DO $parche$
DECLARE
  c_f     constant regprocedure := 'public.bot_metricas_admin_dia(date,bigint)'::regprocedure;
  c_desde constant text := '  -- #1455: los días (chofer, fecha) de la grilla de Rendiciones';
  c_hasta constant text := '  recorridos_hoy AS (';
  c_ahora constant text := $a$  -- #1455: las cajas sin cerrar, con la cuenta de _cajas_sin_cerrar (la misma de la app). `sucursales`
  -- trae sólo las que tienen fecha de arranque y alguna sin cerrar. Con NULL, la Red.
  rendiciones_pendientes AS (
    SELECT
      COALESCE(SUM(c.cantidad), 0)::int                          AS count,
      COALESCE(MAX(public._tablero_hoy() - c.mas_vieja), 0)::int AS dias_mas_vieja,
      COALESCE(json_agg(json_build_object(
                 'sucursal',       c.sucursal,
                 'cantidad',       c.cantidad,
                 'mas_vieja',      c.mas_vieja,
                 'ultima_cerrada', c.ultima_cerrada
               ) ORDER BY c.sucursal_id)
               FILTER (WHERE c.cierra_desde IS NOT NULL AND c.cantidad > 0), '[]'::json) AS sucursales
    FROM public._cajas_sin_cerrar(CASE WHEN p_sucursal_id IS NULL THEN public._sucursales_red()
                                       ELSE ARRAY[p_sucursal_id] END) c
  ),
$a$;
  v_def text := pg_get_functiondef(c_f);
  v_ini int := position(c_desde IN v_def);
  v_fin int := position(c_hasta IN v_def);
BEGIN
  IF v_ini = 0 OR v_fin <= v_ini
     OR length(v_def) - length(replace(v_def, c_desde, '')) <> length(c_desde)
     OR length(v_def) - length(replace(v_def, c_hasta, '')) <> length(c_hasta) THEN
    RAISE EXCEPTION 'mig cajas · los anclas de rendiciones_pendientes no están una vez cada uno';
  END IF;
  -- 531 (B15): el CREATE OR REPLACE lleva la cláusula SET; sin ella la borraría.
  IF position(E' SET search_path TO ''public'', ''pg_temp''\n' IN v_def) = 0 THEN
    RAISE EXCEPTION 'mig cajas · no encuentro el search_path de %', c_f;
  END IF;
  EXECUTE left(v_def, v_ini - 1) || c_ahora || substr(v_def, v_fin);

  IF has_function_privilege('anon', c_f, 'EXECUTE') OR has_function_privilege('authenticated', c_f, 'EXECUTE')
     OR NOT has_function_privilege('service_role', c_f, 'EXECUTE') THEN
    RAISE EXCEPTION 'mig cajas · los permisos de % no quedaron como estaban', c_f;
  END IF;
END
$parche$;

-- ---------------------------------------------------------------------------
-- 7 · La sección «rendiciones», prendida a los admins que reciben el resumen de una sucursal con fecha.
-- ---------------------------------------------------------------------------
UPDATE public.bot_digest_config c
   SET secciones = c.secciones || 'rendiciones'::text, actualizado_at = now()
  FROM public.perfiles p
 WHERE p.id = c.perfil_id AND p.activo AND p.rol = 'admin'
   AND c.activo AND NOT ('rendiciones' = ANY (c.secciones))
   AND EXISTS (SELECT 1 FROM public.usuario_sucursales us
                 JOIN public.politicas_comerciales pc ON pc.sucursal_id = us.sucursal_id
                WHERE us.usuario_id = c.perfil_id AND pc.cierra_cajas_desde IS NOT NULL);

-- Un admin vinculado al bot que nunca tocó su configuración no tiene fila y recibe el resumen por
-- defecto, que no trae esta sección: se le escribe la fila con lo que ya recibe, más ella.
INSERT INTO public.bot_digest_config (perfil_id, activo, hora_local, dias_semana, secciones)
SELECT DISTINCT ON (t.perfil_id) t.perfil_id, true, t.hora_local, t.dias_semana,
       public.digest_secciones_default(t.rol) || 'rendiciones'::text
  FROM public.bot_digest_suscripciones() t
  JOIN public.politicas_comerciales pc ON pc.sucursal_id = t.sucursal_id AND pc.cierra_cajas_desde IS NOT NULL
 WHERE t.rol = 'admin'
   AND NOT EXISTS (SELECT 1 FROM public.bot_digest_config c WHERE c.perfil_id = t.perfil_id)
 ORDER BY t.perfil_id;

-- ---------------------------------------------------------------------------
-- Poscondiciones.
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  v text;
BEGIN
  IF EXISTS (SELECT 1 FROM public.sucursales WHERE id = 1)
     AND (SELECT cierra_cajas_desde FROM public.politicas_comerciales WHERE sucursal_id = 1) IS DISTINCT FROM DATE '2027-01-04' THEN
    RAISE EXCEPTION 'mig cajas · la sucursal 1 no quedó con su fecha de arranque';
  END IF;
  IF EXISTS (SELECT 1 FROM public.politicas_comerciales WHERE sucursal_id <> 1 AND cierra_cajas_desde IS NOT NULL) THEN
    RAISE EXCEPTION 'mig cajas · otra sucursal quedó con fecha de arranque';
  END IF;
  SELECT string_agg(t.perfil_id::text, ', ') INTO v
    FROM public.bot_digest_suscripciones() t
    JOIN public.politicas_comerciales pc ON pc.sucursal_id = t.sucursal_id AND pc.cierra_cajas_desde IS NOT NULL
   WHERE t.rol = 'admin' AND NOT ('rendiciones' = ANY (t.secciones));
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'mig cajas · hay admins que reciben el resumen sin la sección rendiciones: %', v;
  END IF;
END
$post$;

NOTIFY pgrst, 'reload schema';

COMMIT;
