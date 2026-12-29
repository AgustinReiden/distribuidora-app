-- =========================================================================
-- NNN · SI LA RUTA QUE SE ARMA SALE EL MISMO DÍA O AL DÍA SIGUIENTE, POR SUCURSAL (sobre la 611)
--
-- Se aplica en LF. Ensayo: scripts/test-ruta-sale-mismo-dia.sql (sin esta migración falla).
--
-- Decisión del dueño (29/12): en la sucursal 2 la ruta se arma y sale el mismo día, así que «Armar ruta»
-- propone hoy; en las demás propone el día siguiente, como hasta ahora. Es sólo la fecha propuesta: no
-- cambia ninguna ruta ni limita qué fecha se puede elegir. La cambia sólo un admin, para su sucursal.
--
-- 1 · politicas_comerciales.ruta_sale_mismo_dia (por defecto, no) y su semilla. Reservada: sin GRANT de
--     columna; la da politica_comercial_reservada() a admin y encargado, que son quienes arman la ruta.
-- 2 · actualizar_ruta_sale_mismo_dia(p_mismo_dia): sólo admin, la sucursal activa.
-- 3 · politica_comercial_reservada() suma la columna al final. Cambia el RETURNS: va con DROP y CREATE.
--
-- La app publicada sigue igual con esta base: la columna nueva la ignora. Y la app nueva sin esta
-- migración propone el día siguiente en todas.
--
-- PREMISA: el md5 de prosrc de la función que reemplaza.
-- LOCKS: ADD COLUMN con default constante sobre politicas_comerciales (una fila por sucursal), breve, con
-- lock_timeout.
--
-- Revertir: politica_comercial_reservada() de la 611; DROP de actualizar_ruta_sale_mismo_dia y de la columna.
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
  IF v IS DISTINCT FROM '2c9c84d7d377726ec06c9b23e017c057' THEN
    RAISE EXCEPTION 'mig NNN · politica_comercial_reservada() cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', v;
  END IF;
END
$premisas$;

-- ---------------------------------------------------------------------------
-- 1 · La configuración.
-- ---------------------------------------------------------------------------
ALTER TABLE public.politicas_comerciales ADD COLUMN ruta_sale_mismo_dia boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.politicas_comerciales.ruta_sale_mismo_dia IS
  'Si la ruta se arma y sale el mismo día: «Armar ruta» propone hoy. Si no (por defecto), propone el día siguiente. Reservada: la lee politica_comercial_reservada(), la cambia el admin con actualizar_ruta_sale_mismo_dia.';

INSERT INTO public.politicas_comerciales (sucursal_id, ruta_sale_mismo_dia)
SELECT s.id, true FROM public.sucursales s WHERE s.id = 2
ON CONFLICT (sucursal_id) DO UPDATE SET ruta_sale_mismo_dia = EXCLUDED.ruta_sale_mismo_dia;

-- ---------------------------------------------------------------------------
-- 2 · La cambia un admin.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.actualizar_ruta_sale_mismo_dia(p_mismo_dia boolean)
 RETURNS boolean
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
    RAISE EXCEPTION 'Sólo un admin puede cambiar qué fecha propone «Armar ruta»' USING ERRCODE = '42501';
  END IF;
  IF p_mismo_dia IS NULL THEN
    RAISE EXCEPTION 'Falta decir si la ruta sale el mismo día' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.politicas_comerciales (sucursal_id, ruta_sale_mismo_dia, actualizado_por, actualizado_en)
  VALUES (v_sucursal, p_mismo_dia, auth.uid(), now())
  ON CONFLICT (sucursal_id) DO UPDATE
    SET ruta_sale_mismo_dia = EXCLUDED.ruta_sale_mismo_dia,
        actualizado_por     = EXCLUDED.actualizado_por,
        actualizado_en      = EXCLUDED.actualizado_en;
  RETURN p_mismo_dia;
END
$function$;
REVOKE ALL ON FUNCTION public.actualizar_ruta_sale_mismo_dia(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.actualizar_ruta_sale_mismo_dia(boolean) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3 · La leen admin y encargado.
-- ---------------------------------------------------------------------------
DROP FUNCTION public.politica_comercial_reservada();
CREATE FUNCTION public.politica_comercial_reservada()
 RETURNS TABLE(comision_pct_preventista numeric, comision_pct_otros numeric, combo_margen_minimo_pct numeric, combo_descuento_maximo_pct numeric, ventana_precio_anterior_horas integer, comision_pct_simulacion numeric, dias_aviso_transferencia integer, venta_empleados_cuenta_metas boolean, alicuota_iibb_pct numeric, cierra_cajas_desde date, ruta_sale_mismo_dia boolean)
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
         pc.ruta_sale_mismo_dia
    FROM public.politicas_comerciales pc
   WHERE pc.sucursal_id = public.current_sucursal_id()
     AND public.es_encargado_o_admin();
$function$;
REVOKE ALL ON FUNCTION public.politica_comercial_reservada() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.politica_comercial_reservada() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Poscondiciones.
-- ---------------------------------------------------------------------------
DO $post$
BEGIN
  IF EXISTS (SELECT 1 FROM public.sucursales WHERE id = 2)
     AND (SELECT ruta_sale_mismo_dia FROM public.politicas_comerciales WHERE sucursal_id = 2) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'mig NNN · la sucursal 2 no quedó con la ruta del mismo día';
  END IF;
  IF EXISTS (SELECT 1 FROM public.politicas_comerciales WHERE sucursal_id <> 2 AND ruta_sale_mismo_dia) THEN
    RAISE EXCEPTION 'mig NNN · otra sucursal quedó con la ruta del mismo día';
  END IF;
END
$post$;

NOTIFY pgrst, 'reload schema';

COMMIT;
