-- =========================================================================
-- 589 · EL MÍNIMO DE VENTA MASIVO RESPETA LA VENTA DE A N (#1774, D1)
--
-- Va después de la 588 (productos.venta_de_a y el CHECK productos_minimo_multiplo_del_paso).
-- D1 (decisión del dueño, 08/12): el mínimo de venta es múltiplo del paso. Cargar un mínimo de 4
-- a un rubro con productos de a 3 chocaba con el CHECK y devolvía el 23514 crudo, sin decir qué
-- producto. Ahora, como actualizar_venta_de_a_masivo, no aplica nada y nombra los que chocan
-- (lo que está en rojo no se guarda, ni un pedazo). Lo demás del cuerpo no cambia.
--
-- Ensayo: scripts/test-venta-de-a-n-1774.sql (caso X2). Se aplica en LF.
-- Revertir: volver al cuerpo de la premisa (md5 629480b92775e38b7b3020be2b87c35d, mig 516).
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
  SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = 'public.actualizar_minimo_venta_masivo(uuid,integer)'::regprocedure;
  IF v IS DISTINCT FROM '629480b92775e38b7b3020be2b87c35d' THEN
    RAISE EXCEPTION 'mig 589 · actualizar_minimo_venta_masivo cambió en prod (md5 %): rehacer sobre la definición vigente', v;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'productos_minimo_multiplo_del_paso') THEN
    RAISE EXCEPTION 'mig 589 · falta la 588 (productos_minimo_multiplo_del_paso)';
  END IF;
END
$premisas$;

CREATE OR REPLACE FUNCTION public.actualizar_minimo_venta_masivo(p_categoria_id uuid, p_cantidad integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_actualizados integer := 0;
  v_choques      integer;
  v_nombres      text;
BEGIN
  IF NOT es_encargado_o_admin() THEN
    RAISE EXCEPTION 'Solo un admin o encargado puede cargar mínimos de venta'
      USING ERRCODE = '42501';
  END IF;

  IF p_cantidad IS NOT NULL AND p_cantidad <= 0 THEN
    RAISE EXCEPTION 'La cantidad mínima debe ser mayor a 0 (o NULL para quitarla)';
  END IF;
  -- 1596-b3 (#1596, decision del dueño D36): el techo, contra un error de tipeo. Es
  -- el del CHECK productos_cantidad_minima_venta_check (1596-b1): con su motivo, no
  -- el 23514.
  IF p_cantidad > 99999999 THEN
    RAISE EXCEPTION 'La cantidad mínima de venta va hasta 99.999.999.' USING ERRCODE = '22023';
  END IF;

  -- #1774 (D1): el mínimo es múltiplo de la venta de a N de cada producto. Con alguno que no lo
  -- sería, no se aplica nada y se dice cuáles.
  IF p_cantidad IS NOT NULL THEN
    SELECT count(*) INTO v_choques
      FROM productos
     WHERE categoria_id = p_categoria_id AND sucursal_id = current_sucursal_id()
       AND venta_de_a IS NOT NULL AND p_cantidad % venta_de_a <> 0;
    IF v_choques > 0 THEN
      SELECT string_agg(format('%s (de a %s)', x.nombre, x.venta_de_a), ', ' ORDER BY x.nombre)
        INTO v_nombres
        FROM (SELECT nombre, venta_de_a
                FROM productos
               WHERE categoria_id = p_categoria_id AND sucursal_id = current_sucursal_id()
                 AND venta_de_a IS NOT NULL AND p_cantidad % venta_de_a <> 0
               ORDER BY nombre
               LIMIT 5) x;
      RAISE EXCEPTION 'El mínimo de venta tiene que ser múltiplo de la venta de a N, y % no es múltiplo para % producto% del rubro: %. Cambiá su venta de a N o elegí otro mínimo.',
        p_cantidad, v_choques, CASE WHEN v_choques = 1 THEN '' ELSE 's' END,
        v_nombres || CASE WHEN v_choques > 5 THEN format(' y %s más', v_choques - 5) ELSE '' END
        USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE productos
  SET cantidad_minima_venta = p_cantidad
  WHERE categoria_id = p_categoria_id
    AND sucursal_id = current_sucursal_id();
  GET DIAGNOSTICS v_actualizados = ROW_COUNT;

  RETURN jsonb_build_object('success', true, 'actualizados', v_actualizados);
END;
$function$;

COMMIT;
