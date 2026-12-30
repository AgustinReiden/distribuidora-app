-- =========================================================================
-- 618 · HASTA QUÉ DÍA DEL MES EL ENCARGADO CARGA UNA NOTA DE CRÉDITO DE COMPRA DEL MES ANTERIOR (sobre la 617)
--
-- Se aplica en LF y antes que 619_nota_compra_2_fecha.sql, que usa la función de acá.
-- Ensayo: scripts/test-nota-compra-fecha.sql (sin estas dos migraciones falla).
--
-- Decisión del dueño (29/12): la nota de crédito del proveedor lleva la fecha del papel y resta en ese mes.
-- El encargado carga cualquier fecha del mes en curso, y del mes anterior mientras hoy sea día 3 o antes
-- (hasta el 3/12, las de noviembre). El admin, desde la fecha de la compra. El 3 lo cambia sólo el admin,
-- por sucursal, de 0 a 30. No es el número de la fecha del pedido ni el de los cobros.
--
-- 1 · politicas_comerciales.dias_nota_compra_mes_anterior (3 por defecto). Reservada: sin GRANT de columna.
-- 2 · actualizar_dias_nota_compra_mes_anterior(p_dias): sólo admin, la sucursal activa.
-- 3 · politica_comercial_reservada() suma la columna al final. Cambia el RETURNS: va con DROP y CREATE.
-- 4 · _fecha_nota_compra_fuera_de_rango(...): la regla, una sola para las dos RPC de la nota. De server.
--     Espejo en el front: src/utils/fechaNotaCompra.ts.
--
-- La app publicada sigue igual con esta base (la columna nueva la ignora).
--
-- PREMISA: el md5 de prosrc de politica_comercial_reservada(), que es el cuerpo que deja Caja y cobros (617), con
-- dias_atras_cobro_encargado y contar_antes_de_ver. Si otra migración le suma una columna antes que ésta, se
-- rehace el punto 3 sobre el cuerpo vigente y se cambia el md5.
-- LOCKS: ADD COLUMN con default constante sobre politicas_comerciales (una fila por sucursal), con lock_timeout.
--
-- Revertir: después de revertir la 2, politica_comercial_reservada() de la 617 (no la de la 613: le
-- faltan las dos columnas de Caja) y DROP de las dos funciones y la columna.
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
  v text;
BEGIN
  SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.politica_comercial_reservada()');
  IF v IS DISTINCT FROM '3cbde8685db9fe0bd9e910b62e8f9669' THEN
    RAISE EXCEPTION 'mig 618 · politica_comercial_reservada() cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', v;
  END IF;
END
$premisas$;

-- ---------------------------------------------------------------------------
-- 1 · La configuración.
-- ---------------------------------------------------------------------------
ALTER TABLE public.politicas_comerciales
  ADD COLUMN dias_nota_compra_mes_anterior integer NOT NULL DEFAULT 3
    CONSTRAINT politicas_dias_nota_compra_mes_anterior_rango CHECK (dias_nota_compra_mes_anterior BETWEEN 0 AND 30);
COMMENT ON COLUMN public.politicas_comerciales.dias_nota_compra_mes_anterior IS
  'Hasta qué día del mes, inclusive, quien no es admin carga una nota de crédito de compra con fecha del mes anterior (0: nunca). Reservada: la lee politica_comercial_reservada(), la cambia el admin con actualizar_dias_nota_compra_mes_anterior.';

-- ---------------------------------------------------------------------------
-- 2 · La cambia un admin.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.actualizar_dias_nota_compra_mes_anterior(p_dias integer)
 RETURNS integer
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
  -- Sólo admin: el número rige para el encargado, y si lo cambiara ampliaría su propio margen.
  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Sólo un admin puede cambiar hasta qué día se carga una nota de crédito del mes anterior' USING ERRCODE = '42501';
  END IF;
  IF p_dias IS NULL OR p_dias < 0 OR p_dias > 30 THEN
    RAISE EXCEPTION 'Los días para cargar una nota de crédito del mes anterior van de 0 a 30';
  END IF;

  INSERT INTO public.politicas_comerciales (sucursal_id, dias_nota_compra_mes_anterior, actualizado_por, actualizado_en)
  VALUES (v_sucursal, p_dias, auth.uid(), now())
  ON CONFLICT (sucursal_id) DO UPDATE
    SET dias_nota_compra_mes_anterior = EXCLUDED.dias_nota_compra_mes_anterior,
        actualizado_por               = EXCLUDED.actualizado_por,
        actualizado_en                = EXCLUDED.actualizado_en;
  RETURN p_dias;
END
$function$;
REVOKE ALL ON FUNCTION public.actualizar_dias_nota_compra_mes_anterior(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.actualizar_dias_nota_compra_mes_anterior(integer) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3 · La leen admin y encargado.
-- ---------------------------------------------------------------------------
DROP FUNCTION public.politica_comercial_reservada();
CREATE FUNCTION public.politica_comercial_reservada()
 RETURNS TABLE(comision_pct_preventista numeric, comision_pct_otros numeric, combo_margen_minimo_pct numeric, combo_descuento_maximo_pct numeric, ventana_precio_anterior_horas integer, comision_pct_simulacion numeric, dias_aviso_transferencia integer, venta_empleados_cuenta_metas boolean, alicuota_iibb_pct numeric, cierra_cajas_desde date, ruta_sale_mismo_dia boolean, dias_atras_cobro_encargado integer, contar_antes_de_ver boolean, dias_nota_compra_mes_anterior integer)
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
         pc.cierra_cajas_desde,
         -- Si «Armar ruta» propone hoy (se arma y sale el mismo día) o el día siguiente.
         pc.ruta_sale_mismo_dia,
         -- Hasta cuántos días atrás carga cobros un encargado.
         pc.dias_atras_cobro_encargado,
         -- Si la caja se cuenta antes de ver cuánto tiene que haber.
         pc.contar_antes_de_ver,
         -- Hasta qué día del mes el encargado carga una nota de crédito de compra con fecha del mes anterior.
         pc.dias_nota_compra_mes_anterior
    FROM public.politicas_comerciales pc
   WHERE pc.sucursal_id = public.current_sucursal_id()
     AND public.es_encargado_o_admin();
$function$;
REVOKE ALL ON FUNCTION public.politica_comercial_reservada() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.politica_comercial_reservada() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4 · La regla.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._fecha_nota_compra_fuera_de_rango(p_fecha date, p_fecha_compra date, p_sucursal bigint, p_es_admin boolean)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- El motivo por el que una nota de crédito de compra no puede llevar esa fecha, o NULL si puede. La de hoy
  -- entra siempre: es la que lleva una app sin actualizar, que no manda la fecha. Para quien no es admin, el
  -- piso es el 1 de este mes, o el 1 del anterior mientras hoy no pase del día de la política (3 sin fila).
  SELECT CASE
           WHEN p_fecha IS NULL OR p_fecha = r.hoy THEN NULL
           WHEN p_fecha > r.hoy THEN format(
             'La fecha de la nota de crédito (%s) no puede ser posterior a hoy.', to_char(p_fecha, 'DD/MM/YYYY'))
           WHEN p_fecha < p_fecha_compra THEN format(
             'La fecha de la nota de crédito (%s) no puede ser anterior a la de la compra (%s).',
             to_char(p_fecha, 'DD/MM/YYYY'), to_char(p_fecha_compra, 'DD/MM/YYYY'))
           WHEN p_es_admin THEN NULL
           WHEN p_fecha < r.piso AND r.dias = 0 THEN format(
             'La fecha de la nota de crédito (%s) no puede ser anterior al %s: sólo se cargan las de este mes. Si es de antes, la carga un admin.',
             to_char(p_fecha, 'DD/MM/YYYY'), to_char(r.piso, 'DD/MM/YYYY'))
           WHEN p_fecha < r.piso THEN format(
             'La fecha de la nota de crédito (%s) no puede ser anterior al %s: las de un mes se cargan hasta el día %s del mes siguiente. Si es de antes, la carga un admin.',
             to_char(p_fecha, 'DD/MM/YYYY'), to_char(r.piso, 'DD/MM/YYYY'), r.dias)
         END
    FROM (SELECT h.hoy, h.dias,
                 (date_trunc('month', h.hoy::timestamp)
                   - CASE WHEN extract(day FROM h.hoy) <= h.dias THEN interval '1 month' ELSE interval '0' END)::date AS piso
            FROM (SELECT public._tablero_hoy() AS hoy,
                         COALESCE((SELECT pc.dias_nota_compra_mes_anterior FROM public.politicas_comerciales pc
                                    WHERE pc.sucursal_id = p_sucursal), 3) AS dias) h) r
$function$;
-- Sólo la llaman las dos RPC de la nota, que corren como postgres.
REVOKE ALL ON FUNCTION public._fecha_nota_compra_fuera_de_rango(date, date, bigint, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._fecha_nota_compra_fuera_de_rango(date, date, bigint, boolean) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
