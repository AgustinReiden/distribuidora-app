-- =========================================================================
-- 591 · LA UNIDAD DE COMPRA DEL PRODUCTO (#1775, paquete 2 del diseño; D2 del dueño)
--
-- La razón por defecto con que se compra un producto, la misma de los renglones de la 590:
-- «compra_unidades_factura de la factura son compra_unidades_stock de stock», con su rótulo
-- (compra_etiqueta: «caja», «unidad»). NULL las dos = se compra en la unidad de stock (1:1),
-- como todos hoy. La equivalencia de un proveedor (producto_equivalencias_proveedor) la pisa.
--
-- No es productos.unidades_por_bulto (mig 295): ése es el bulto de una barra de regalos y
-- otro concepto. Nacen invisibles: GRANT SELECT con la lista entera (#974), y el front las
-- suma a PRODUCTO_COLUMNAS. La escribe la ficha por REST (authenticated ya tiene UPDATE e
-- INSERT de tabla sobre productos, con su policy); los CHECK la cierran para todo camino.
--
-- Revertir: DROP de las tres columnas (con el front de antes: éste las pide).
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
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'productos'
                AND column_name IN ('compra_unidades_factura', 'compra_unidades_stock', 'compra_etiqueta')) THEN
    RAISE EXCEPTION 'mig 591 · productos ya tiene alguna columna de la unidad de compra: revisar a mano';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
                  WHERE table_schema = 'public' AND table_name = 'productos' AND column_name = 'venta_de_a') THEN
    RAISE EXCEPTION 'mig 591 · falta productos.venta_de_a (mig 588): la lista del GRANT la incluye';
  END IF;
END
$premisas$;

ALTER TABLE public.productos
  ADD COLUMN compra_unidades_factura integer,
  ADD COLUMN compra_unidades_stock   integer,
  ADD COLUMN compra_etiqueta         text;

ALTER TABLE public.productos
  ADD CONSTRAINT productos_unidad_compra_razon CHECK (
    (compra_unidades_factura IS NULL AND compra_unidades_stock IS NULL)
    OR (compra_unidades_factura BETWEEN 1 AND 9999 AND compra_unidades_stock BETWEEN 1 AND 9999
        AND compra_unidades_factura <> compra_unidades_stock)),
  -- el rótulo es el de la unidad de la factura: sin razón no hay (en un renglón 1:1 no se guarda)
  ADD CONSTRAINT productos_unidad_compra_etiqueta CHECK (
    compra_etiqueta IS NULL
    OR (compra_unidades_factura IS NOT NULL AND btrim(compra_etiqueta) <> '' AND length(compra_etiqueta) <= 30));

COMMENT ON COLUMN public.productos.compra_unidades_factura IS
  'mig 591 (#1775): «compra_unidades_factura de la factura son compra_unidades_stock de stock». NULL las dos = 1:1. Caja de 12 facturada y stock en unidades: 1 y 12; al revés, 12 y 1. La equivalencia del proveedor la pisa.';
COMMENT ON COLUMN public.productos.compra_unidades_stock IS
  'mig 591 (#1775): ver compra_unidades_factura.';
COMMENT ON COLUMN public.productos.compra_etiqueta IS
  'mig 591 (#1775): el rótulo de la unidad en que se factura («caja», «unidad»).';

-- La lista entera de lo que authenticated lee de productos (#974), con las columnas nuevas al
-- final (lo compara src/lib/productoColumnas.test.ts con PRODUCTO_COLUMNAS). Sin anon.
GRANT SELECT (id, nombre, precio, stock, categoria, created_at, codigo, impuestos_internos, precio_sin_iva, stock_minimo, porcentaje_iva, proveedor_id, updated_at, sucursal_id, tp_import_id, unidades_de_venta_por_fardo, etiqueta_bulto, ultimo_tipo_compra, categoria_id, cantidad_minima_venta, marca_id, condicion_iva, subcategoria_id, ii_encuadre_id, activo, unidades_por_bulto, venta_de_a, compra_unidades_factura, compra_unidades_stock, compra_etiqueta)
  ON public.productos TO authenticated;

DO $post$
BEGIN
  IF NOT has_column_privilege('authenticated', 'public.productos', 'compra_unidades_stock', 'SELECT')
     OR has_column_privilege('anon', 'public.productos', 'compra_unidades_stock', 'SELECT') THEN
    RAISE EXCEPTION 'mig 591 · los permisos de las columnas nuevas no son los esperados';
  END IF;
END
$post$;

COMMIT;
