-- =========================================================================
-- 588 · VENTA DE A N: PASO FIJO DE CANTIDAD POR PRODUCTO (#1774)
--
-- Pedido de una usuaria (08/12): vender un producto de a N. Con 3, la cantidad del producto en
-- el pedido es múltiplo de 3 (el + y el − del carrito van de a 3). No es el mínimo de venta
-- (cantidad_minima_venta, un piso) ni la escala mayorista (grupo_precio_escalas, que cambia el
-- precio y no limita cantidades).
--
-- Decisiones del dueño (08/12):
--   D1 · el mínimo de venta tiene que ser múltiplo del paso. Con paso 3, mínimo 4 va en rojo en
--        la ficha con su motivo. Acá lo cierra el CHECK productos_minimo_multiplo_del_paso, que
--        cubre la ficha (REST), las cargas masivas y cualquier camino de mañana.
--   D2 · el vale blanco y el admin quedan exentos, como el VB con el mínimo.
--   D3 · carga masiva por rubro: actualizar_venta_de_a_masivo, gemela de
--        actualizar_minimo_venta_masivo.
--
-- Qué hace:
--   · productos.venta_de_a integer: NULL = de a 1 (lo de siempre); si está, de 2 a 99.999.999
--     (el mismo techo que el mínimo). Nace invisible: GRANT SELECT (venta_de_a) a authenticated,
--     y el front la suma a PRODUCTO_COLUMNAS. La escritura REST de productos ya es de tabla.
--   · validar_venta_de_a_item(): constraint trigger diferido, gemelo de validar_minimo_venta_item
--     (mig 464/497). Mide la SUMA del producto en las líneas de venta del pedido, la de un combo
--     incluida: un combo parte el producto en dos líneas y cada una sola daría rechazos falsos.
--     Exentos: las bonificaciones (el WHEN), el VB, el admin que hace la operación (es_admin(),
--     que ya mira activo), y lo que prende app.omitir_minimo_venta (salvedad y su anulación,
--     cambio de cliente, las líneas de un VB en el alta). No es retroactivo: en la edición,
--     actualizar_pedido_items anota cuánto tenía el pedido de cada producto
--     (app.minimo_venta_previo, mig 497) y el producto cuyo total no cambió pasa. El bot
--     (service_role) no es admin: se mide, y previsualizar_pedido avisa antes.
--   · actualizar_venta_de_a_masivo(rubro, paso): admin y encargado, sucursal activa. 0, 1 o NULL
--     quitan el paso. Si un producto del rubro tiene un mínimo que no es múltiplo del paso, no
--     aplica nada y dice cuáles (lo que está en rojo no se guarda).
--
-- Ensayo: scripts/test-venta-de-a-n-1774.sql (sin esta migración da ENSAYO FALLÓ; con ella,
-- ENSAYO OK). Se aplica en LF. Va antes de la 589 (el masivo del mínimo respeta el paso).
--
-- Revertir: DROP TRIGGER trg_validar_venta_de_a_item ON pedido_items; DROP FUNCTION
-- validar_venta_de_a_item() y actualizar_venta_de_a_masivo(uuid,integer); ALTER TABLE productos
-- DROP CONSTRAINT productos_minimo_multiplo_del_paso, DROP COLUMN venta_de_a (el front de esta
-- versión pide la columna: revertir sólo con el front de antes).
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
-- Premisas: la columna no existe, y el trigger del mínimo es el que se lee (sus flags son los
-- que este trigger reusa).
-- ---------------------------------------------------------------------------
DO $premisas$
DECLARE
  v text;
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'productos' AND column_name = 'venta_de_a') THEN
    RAISE EXCEPTION 'mig 588 · productos.venta_de_a ya existe: revisar a mano';
  END IF;
  SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = 'public.validar_minimo_venta_item()'::regprocedure;
  IF v IS DISTINCT FROM '265f7882a641a8475e80a4eee63677aa' THEN
    RAISE EXCEPTION 'mig 588 · validar_minimo_venta_item cambió (md5 %): revisar que sus flags sigan siendo app.omitir_minimo_venta y app.minimo_venta_previo', v;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc
                  WHERE oid = 'public.actualizar_pedido_items(bigint,jsonb,uuid,text,timestamp with time zone)'::regprocedure
                    AND prosrc LIKE '%app.minimo_venta_previo%') THEN
    RAISE EXCEPTION 'mig 588 · actualizar_pedido_items ya no anota app.minimo_venta_previo: la edición dejaría de ser no retroactiva';
  END IF;
END
$premisas$;

-- ---------------------------------------------------------------------------
-- 1 · La columna y sus frenos
-- ---------------------------------------------------------------------------
ALTER TABLE public.productos ADD COLUMN venta_de_a integer;

ALTER TABLE public.productos
  ADD CONSTRAINT productos_venta_de_a_check
  CHECK (venta_de_a IS NULL OR (venta_de_a > 1 AND venta_de_a <= 99999999));

-- D1: el mínimo de venta es múltiplo del paso (con paso 3: 3, 6, 9…).
ALTER TABLE public.productos
  ADD CONSTRAINT productos_minimo_multiplo_del_paso
  CHECK (cantidad_minima_venta IS NULL OR venta_de_a IS NULL OR cantidad_minima_venta % venta_de_a = 0);

COMMENT ON COLUMN public.productos.venta_de_a IS
  'Se vende de a N (#1774): la cantidad del producto en un pedido es múltiplo de N. NULL = de a 1. '
  'La mide validar_venta_de_a_item al confirmar (exentos: VB, admin, regalos, salvedad y cambio de cliente). '
  'El mínimo de venta es múltiplo de N (CHECK productos_minimo_multiplo_del_paso, D1).';

-- La lista entera de lo que authenticated lee de productos (#974), con la columna nueva al final:
-- re-conceder las que ya tenía no cambia nada, y así el último GRANT de migrations/ es la lista
-- vigente (lo compara src/lib/productoColumnas.test.ts con PRODUCTO_COLUMNAS). Sin anon.
GRANT SELECT (id, nombre, precio, stock, categoria, created_at, codigo, impuestos_internos, precio_sin_iva, stock_minimo, porcentaje_iva, proveedor_id, updated_at, sucursal_id, tp_import_id, unidades_de_venta_por_fardo, etiqueta_bulto, ultimo_tipo_compra, categoria_id, cantidad_minima_venta, marca_id, condicion_iva, subcategoria_id, ii_encuadre_id, activo, unidades_por_bulto, venta_de_a)
  ON public.productos TO authenticated;

-- ---------------------------------------------------------------------------
-- 2 · El trigger: la suma del producto en el pedido es múltiplo del paso
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.validar_venta_de_a_item()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_nombre text;
  v_paso   integer;
  v_total  bigint;
  v_previo bigint;
BEGIN
  -- Gemelo de validar_minimo_venta_item (#1774). Corre diferido, al confirmar: recién ahí están
  -- todas las líneas del producto (la edición borra y reinserta, un combo parte la línea).

  -- Salvedad, su anulación, cambio de cliente y las líneas de un VB en el alta prenden este flag
  -- (local a la transacción): lo mismo que eximen del mínimo, lo eximen del paso.
  IF COALESCE(current_setting('app.omitir_minimo_venta', true), '') = '1' THEN
    RETURN NULL;
  END IF;

  IF COALESCE(NEW.es_bonificacion, false) THEN
    RETURN NULL;
  END IF;

  SELECT nombre, venta_de_a INTO v_nombre, v_paso
    FROM productos WHERE id = NEW.producto_id AND sucursal_id = NEW.sucursal_id;

  IF v_paso IS NULL OR v_paso <= 1 THEN
    RETURN NULL;
  END IF;

  -- D2 (decisión del dueño, 08/12): el admin queda exento. es_admin() ya mira activo y es el
  -- que hace la operación (el server y el bot, con service_role, no lo son).
  IF COALESCE(public.es_admin(), false) THEN
    RETURN NULL;
  END IF;

  -- D2: el vale blanco queda exento, en el alta y en la edición. Se reconoce por el pedido.
  IF EXISTS (SELECT 1 FROM pedidos
              WHERE id = NEW.pedido_id AND sucursal_id = NEW.sucursal_id
                AND tipo_factura = 'VB') THEN
    RETURN NULL;
  END IF;

  SELECT COALESCE(SUM(pi.cantidad), 0) INTO v_total
    FROM pedido_items pi
   WHERE pi.pedido_id = NEW.pedido_id AND pi.sucursal_id = NEW.sucursal_id
     AND pi.producto_id = NEW.producto_id
     AND NOT COALESCE(pi.es_bonificacion, false);

  IF v_total > 0 AND v_total % v_paso <> 0 THEN
    -- No retroactivo: el producto que el pedido ya tenía y cuyo total no cambió pasa (un paso
    -- que se configuró después no traba la edición de lo demás). Lo nuevo y lo que cambia cumplen
    -- el paso de hoy. La foto la anota actualizar_pedido_items (mig 497). Espejo:
    -- pasoQueBloqueaLaEdicion (front).
    v_previo := COALESCE((NULLIF(current_setting('app.minimo_venta_previo', true), '')::jsonb
                            -> (NEW.pedido_id::text) ->> (NEW.producto_id::text))::bigint, 0);
    IF v_previo > 0 AND v_total = v_previo THEN
      RETURN NULL;
    END IF;

    RAISE EXCEPTION '"%" se vende de a % unidades (se cargaron %)',
      COALESCE(v_nombre, NEW.producto_id::text), v_paso, v_total
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NULL;
END;
$function$;

-- La invoca el executor como parte del DML: no necesita EXECUTE para nadie.
REVOKE ALL ON FUNCTION public.validar_venta_de_a_item() FROM PUBLIC, anon, authenticated;

CREATE CONSTRAINT TRIGGER trg_validar_venta_de_a_item
  AFTER INSERT OR UPDATE OF cantidad, producto_id, es_bonificacion ON public.pedido_items
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NOT COALESCE(new.es_bonificacion, false))
  EXECUTE FUNCTION public.validar_venta_de_a_item();

-- ---------------------------------------------------------------------------
-- 3 · D3: la carga masiva por rubro
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.actualizar_venta_de_a_masivo(p_categoria_id uuid, p_paso integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_suc          bigint := current_sucursal_id();
  v_paso         integer;
  v_choques      integer;
  v_nombres      text;
  v_actualizados integer := 0;
BEGIN
  IF NOT es_encargado_o_admin() THEN
    RAISE EXCEPTION 'Solo un admin o encargado puede cargar la venta de a N'
      USING ERRCODE = '42501';
  END IF;
  IF v_suc IS NULL THEN
    RAISE EXCEPTION 'No hay una sucursal activa' USING ERRCODE = '42501';
  END IF;

  IF p_paso IS NOT NULL AND p_paso < 0 THEN
    RAISE EXCEPTION 'La venta de a N no puede ser negativa (0 o vacío la quita).' USING ERRCODE = '22023';
  END IF;
  -- El techo del CHECK productos_venta_de_a_check, con su motivo y no el 23514.
  IF p_paso > 99999999 THEN
    RAISE EXCEPTION 'La venta de a N va hasta 99.999.999.' USING ERRCODE = '22023';
  END IF;
  -- De a 1 es lo de siempre: se guarda NULL.
  v_paso := CASE WHEN p_paso > 1 THEN p_paso END;

  -- D1: un mínimo del rubro que no es múltiplo del paso. No se aplica nada y se dice cuáles: lo
  -- que está en rojo no se guarda, ni un pedazo.
  IF v_paso IS NOT NULL THEN
    SELECT count(*) INTO v_choques
      FROM productos
     WHERE categoria_id = p_categoria_id AND sucursal_id = v_suc
       AND cantidad_minima_venta IS NOT NULL AND cantidad_minima_venta % v_paso <> 0;
    IF v_choques > 0 THEN
      SELECT string_agg(format('%s (mínimo %s)', x.nombre, x.cantidad_minima_venta), ', ' ORDER BY x.nombre)
        INTO v_nombres
        FROM (SELECT nombre, cantidad_minima_venta
                FROM productos
               WHERE categoria_id = p_categoria_id AND sucursal_id = v_suc
                 AND cantidad_minima_venta IS NOT NULL AND cantidad_minima_venta % v_paso <> 0
               ORDER BY nombre
               LIMIT 5) x;
      RAISE EXCEPTION 'El mínimo de venta tiene que ser múltiplo de %, y % producto% del rubro no lo cumple%: %. Corregí su mínimo antes.',
        v_paso, v_choques, CASE WHEN v_choques = 1 THEN '' ELSE 's' END,
        CASE WHEN v_choques = 1 THEN '' ELSE 'n' END,
        v_nombres || CASE WHEN v_choques > 5 THEN format(' y %s más', v_choques - 5) ELSE '' END
        USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE productos
     SET venta_de_a = v_paso
   WHERE categoria_id = p_categoria_id
     AND sucursal_id = v_suc;
  GET DIAGNOSTICS v_actualizados = ROW_COUNT;

  RETURN jsonb_build_object('success', true, 'actualizados', v_actualizados);
END;
$function$;

REVOKE ALL ON FUNCTION public.actualizar_venta_de_a_masivo(uuid, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.actualizar_venta_de_a_masivo(uuid, integer) TO authenticated;

COMMIT;
