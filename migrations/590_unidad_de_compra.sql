-- =========================================================================
-- 590 · UNIDAD DE COMPRA DISTINTA DE LA DE STOCK, EN LOS DOS SENTIDOS
--       (#1775, paquete 1 del diseño; decisiones del dueño D1 a D4 del 08/12)
--
-- Hay productos que el proveedor factura en otra unidad que la que stockeamos: la
-- factura viene en cajas y stockeamos unidades, o viene en unidades y stockeamos
-- cajas (D1). Hasta acá sólo el escaneo convertía, multiplicando la cantidad y
-- dividiendo el costo AL CENTAVO: 100 cajas de $ 1.000 con 12 u. daban 1.200 ×
-- 83,33 = 99.996, $ 4 de menos contra el papel.
--
-- 1 · EL FACTOR ES UNA RAZÓN DE DOS ENTEROS: «F de la factura son S de stock».
--     Caja de 12 facturada, stock en unidades: F = 1, S = 12. Unidades facturadas,
--     stock en cajas de 12: F = 12, S = 1. La cantidad de stock es
--     cantidad_factura × S / F y tiene que dar entera: si no, se rechaza con su
--     motivo (decisión 1 del dueño: se parte el renglón a mano, nunca se redondea).
--
-- 2 · EL RENGLÓN GUARDA LO QUE DICE EL PAPEL. `compra_items` suma
--     cantidad_factura, precio_factura, unidades_factura, unidades_stock y
--     etiqueta_factura (todas NULL = un renglón 1:1, como todos los de hoy). La
--     cantidad, el costo y el subtotal siguen siendo los de siempre, en unidades
--     de stock, así que el motor, el promedio, los lotes y las notas de crédito
--     los leen sin cambios.
--
-- 3 · `compra_items.costo_unitario` PASA A numeric(16,6) (conserva los 10 enteros
--     de numeric(12,2)). En un renglón convertido el costo por unidad de stock es
--     precio_factura × F / S a 6 decimales, y cantidad × costo da la plata del papel
--     con un error de a lo sumo medio millonésimo por unidad (D3 le pone techo de
--     $ 0,50 por renglón). Lo que guarda el costo a 4 decimales (costo_neto_unitario,
--     costo_real_unitario, el promedio) sigue a 4: el error por unidad llega a
--     0,00005. En un renglón 1:1 FRG-1 lo sigue redondeando a 2. El rango del costo
--     (CMP-5) se mide sobre el precio de la factura, y un costo convertido que en
--     neto no llega a $ 0,0001 se rechaza.
--
-- 4 · LA CONVERSIÓN LA HACE EL SERVER (`_compra_convertir_renglones`), en el alta
--     y en la edición, después de FRG-1 y antes del control de cada renglón
--     (STK-9). Rechaza lo que no da entero y una cantidad de stock que no es la del
--     papel convertida (un espejo del front desincronizado). Un PWA viejo no manda
--     las claves del papel: su renglón entra 1:1, como hoy.
--
-- 5 · D3, ± $ 0,50 POR RENGLÓN. El control de cada renglón (STK-9) compara, en uno
--     convertido, el subtotal con la cantidad de la factura por su precio (± 0,01:
--     el renglón no se contradice a sí mismo) y, del lado del stock, cantidad ×
--     costo con el subtotal hasta ± 0,50. Lo mismo lo cierran dos CHECK de la tabla.
--
-- 6 · LA EDICIÓN DE UN PWA VIEJO NO PIERDE EL PAPEL. `actualizar_compra_items`
--     recrea los renglones: si la compra tiene alguno convertido y el payload no
--     trae la clave `unidades_factura` en ningún renglón (el front nuevo la manda
--     siempre, null en un 1:1), pide actualizar la aplicación.
--
-- 7 · LA NOTA DE CRÉDITO EN LA MEDIDA DE LA COMPRA (D4). `registrar_nota_credito`
--     acepta en cada renglón `compra_item_id` y `cantidad_factura`, convierte con
--     la razón DEL RENGLÓN DE LA COMPRA (no la del producto de hoy) y rechaza lo
--     que no da entero o no es la cantidad de stock que vino. Sigue valuando por
--     producto (neto / comprado). `nota_credito_items` guarda el papel cuando
--     todos los renglones del producto vienen con la misma razón. Un PWA viejo
--     manda unidades de stock y entra como hoy. La NC desde un lote
--     (`registrar_nota_credito_lote`) sigue en unidades de stock (decisión 4).
--
-- 8 · `cambiar_proveedor_compra` copia el papel al clonar los renglones.
--
-- 9 · LAS EQUIVALENCIAS DEL PROVEEDOR PASAN A LA MISMA RAZÓN. Sale
--     `unidades_por_bulto numeric` (la tabla está vacía en prod; la fila que la
--     tenga entera pasa a 1:N) y entran unidades_factura, unidades_stock y
--     etiqueta. `registrar_equivalencias_proveedor` sigue aceptando la clave vieja
--     de un PWA viejo (entera: 1:N) y ahora mira `activo` (sale de
--     rol-sin-activo-permitidas.json). `candidatos_escaneo` devuelve la razón y,
--     para el bundle viejo, `unidades_por_bulto` cuando F = 1. Dos RPC nuevas para
--     la pantalla de equivalencias: `guardar_equivalencia_proveedor` y
--     `eliminar_equivalencia_proveedor`, de admin y encargado de la sucursal
--     activa (decisión 5).
--
-- Los CHECK de los renglones convertidos (la cantidad es la del papel, el papel
-- cierra y el lado del stock entra en D3) son por fila, así que viven en la tabla
-- y no en auditoria_integridad().
--
-- Parcha por ancla, con premisa de md5 sobre los cuerpos vivos, cuatro funciones:
-- registrar_compra_completa, actualizar_compra_items, registrar_nota_credito y
-- cambiar_proveedor_compra. Reemplaza enteras registrar_equivalencias_proveedor y
-- candidatos_escaneo. Ninguna cambia de firma ni de permisos. ALTER TABLE sobre
-- compra_items (reescribe ~1.200 filas), nota_credito_items y
-- producto_equivalencias_proveedor. Ensayo: scripts/test-unidad-compra-1775.sql.
-- Se aplica en LF.
--
-- Revertir: volver las cuatro funciones parchadas a los cuerpos de la premisa y las
-- dos reemplazadas a los de la 292, borrar las tres funciones nuevas, las columnas
-- y los CHECK nuevos, y volver costo_unitario a numeric(12,2) (redondea los
-- renglones convertidos al centavo).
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
-- Premisas: los cuerpos vivos (ledger en la 589)
-- ---------------------------------------------------------------------------
DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.registrar_compra_completa(bigint,character varying,character varying,date,numeric,numeric,numeric,numeric,character varying,text,uuid,jsonb,character varying,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,text)', 'd99e17c3fcde2bfafe139b01ce948e38'),
    ('public.actualizar_compra_items(bigint,jsonb,numeric,numeric,numeric,uuid,numeric,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,bigint[],jsonb)', 'f817624eacbd81d4731cbcb6b6ac6652'),
    ('public.registrar_nota_credito(bigint,character varying,text,numeric,numeric,numeric,uuid,jsonb,numeric)', '3f41185b2432115a5ec78aed46ea4bdf'),
    ('public.cambiar_proveedor_compra(bigint,uuid,bigint,character varying,text)', '71e26b52a2f80f7937de28f8d27a0e5e'),
    ('public.registrar_equivalencias_proveedor(bigint,jsonb)', '022216512d3540d03a2b8d9bc8e68803'),
    ('public.candidatos_escaneo(bigint)', 'c43ec598b379dd942b0fdfb9d1d65dc3')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig 590 · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig 590 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
  IF to_regprocedure('public._compra_convertir_renglones(jsonb,bigint)') IS NOT NULL
     OR to_regprocedure('public.guardar_equivalencia_proveedor(bigint,bigint,bigint,text,text,integer,integer,text)') IS NOT NULL
     OR to_regprocedure('public.eliminar_equivalencia_proveedor(bigint)') IS NOT NULL THEN
    RAISE EXCEPTION 'mig 590 · ya hay una función con el nombre de las nuevas: revisar';
  END IF;
  IF (SELECT format_type(atttypid, atttypmod) FROM pg_attribute
       WHERE attrelid = 'public.compra_items'::regclass AND attname = 'costo_unitario') <> 'numeric(12,2)' THEN
    RAISE EXCEPTION 'mig 590 · compra_items.costo_unitario ya no es numeric(12,2): revisar';
  END IF;
END
$premisas$;

-- =========================================================================
-- 1 · Las tablas
-- =========================================================================

-- compra_items: el costo a 6 decimales y el papel del renglón
ALTER TABLE public.compra_items
  ALTER COLUMN costo_unitario TYPE numeric(16,6),
  ADD COLUMN cantidad_factura integer,
  ADD COLUMN precio_factura   numeric(14,4),
  ADD COLUMN unidades_factura integer,
  ADD COLUMN unidades_stock   integer,
  ADD COLUMN etiqueta_factura text;

ALTER TABLE public.compra_items
  ADD CONSTRAINT compra_items_papel_completo CHECK (
    (cantidad_factura IS NULL AND precio_factura IS NULL AND unidades_factura IS NULL
       AND unidades_stock IS NULL AND etiqueta_factura IS NULL)
    OR (cantidad_factura IS NOT NULL AND precio_factura IS NOT NULL
        AND unidades_factura IS NOT NULL AND unidades_stock IS NOT NULL)),
  ADD CONSTRAINT compra_items_papel_rangos CHECK (
    cantidad_factura IS NULL
    OR (cantidad_factura > 0
        AND unidades_factura BETWEEN 1 AND 9999 AND unidades_stock BETWEEN 1 AND 9999
        AND unidades_factura <> unidades_stock
        AND precio_factura >= 0 AND precio_factura <> 'NaN'
        AND (etiqueta_factura IS NULL OR (btrim(etiqueta_factura) <> '' AND length(etiqueta_factura) <= 30)))),
  -- la cantidad de stock es la del papel convertida
  ADD CONSTRAINT compra_items_papel_cantidad CHECK (
    cantidad_factura IS NULL
    OR cantidad::bigint * unidades_factura = cantidad_factura::bigint * unidades_stock),
  -- el renglón no se contradice: el subtotal es lo del papel (± 0,01) y, del lado
  -- del stock, cantidad × costo entra en D3 (± 0,50)
  ADD CONSTRAINT compra_items_papel_subtotal CHECK (
    cantidad_factura IS NULL
    OR (abs(subtotal - round(cantidad_factura * precio_factura * (1 - COALESCE(bonificacion, 0) / 100), 2)) <= 0.01
        AND abs(round(cantidad * costo_unitario * (1 - COALESCE(bonificacion, 0) / 100), 2) - subtotal) <= 0.50));

COMMENT ON COLUMN public.compra_items.cantidad_factura IS
  'mig 590 (#1775): la cantidad que dice la factura, en su unidad (NULL = renglón 1:1). cantidad (stock) = cantidad_factura × unidades_stock / unidades_factura.';
COMMENT ON COLUMN public.compra_items.precio_factura IS
  'mig 590 (#1775): el precio unitario que dice la factura, en su unidad. costo_unitario (por unidad de stock) = precio_factura × unidades_factura / unidades_stock, a 6 decimales.';
COMMENT ON COLUMN public.compra_items.unidades_factura IS
  'mig 590 (#1775): la razón del renglón, «unidades_factura de la factura son unidades_stock de stock». Caja de 12 facturada y stock en unidades: 1 y 12; al revés, 12 y 1.';
COMMENT ON COLUMN public.compra_items.unidades_stock IS
  'mig 590 (#1775): ver unidades_factura.';
COMMENT ON COLUMN public.compra_items.etiqueta_factura IS
  'mig 590 (#1775): el rótulo de la unidad de la factura («caja», «pack», «unidad»), para mostrar el renglón como el papel.';
COMMENT ON COLUMN public.compra_items.costo_unitario IS
  'Costo por unidad de STOCK antes de la bonificación. Al centavo en un renglón 1:1 (FRG-1); a 6 decimales en uno convertido desde la factura (mig 590, #1775).';

-- nota_credito_items: de qué renglón sale y en qué medida (D4)
ALTER TABLE public.nota_credito_items
  ADD COLUMN compra_item_id   bigint,
  ADD COLUMN cantidad_factura integer,
  ADD COLUMN unidades_factura integer,
  ADD COLUMN unidades_stock   integer;

ALTER TABLE public.nota_credito_items
  ADD CONSTRAINT nota_credito_items_papel_completo CHECK (
    (cantidad_factura IS NULL AND unidades_factura IS NULL AND unidades_stock IS NULL)
    OR (cantidad_factura > 0
        AND unidades_factura BETWEEN 1 AND 9999 AND unidades_stock BETWEEN 1 AND 9999
        AND cantidad::bigint * unidades_factura = cantidad_factura::bigint * unidades_stock)),
  ADD CONSTRAINT nota_credito_items_compra_item_positivo CHECK (compra_item_id IS NULL OR compra_item_id > 0);

COMMENT ON COLUMN public.nota_credito_items.compra_item_id IS
  'mig 590 (#1775): el renglón de la compra del que sale, si la nota se cargó desde uno solo. Sin FK, a propósito: la nota no frena nada sobre la compra y es un dato informativo (la compra con NC vigente no se edita).';
COMMENT ON COLUMN public.nota_credito_items.cantidad_factura IS
  'mig 590 (#1775, D4): la cantidad acreditada en la medida del renglón de la compra (NULL = en unidades de stock). Con la razón de ese renglón.';

-- producto_equivalencias_proveedor: la misma razón
ALTER TABLE public.producto_equivalencias_proveedor
  ADD COLUMN unidades_factura integer,
  ADD COLUMN unidades_stock   integer,
  ADD COLUMN etiqueta         text;

UPDATE public.producto_equivalencias_proveedor
   SET unidades_factura = 1, unidades_stock = unidades_por_bulto::integer
 WHERE unidades_por_bulto IS NOT NULL
   AND unidades_por_bulto = trunc(unidades_por_bulto)
   AND unidades_por_bulto BETWEEN 2 AND 9999;

ALTER TABLE public.producto_equivalencias_proveedor DROP COLUMN unidades_por_bulto;

ALTER TABLE public.producto_equivalencias_proveedor
  ADD CONSTRAINT producto_equivalencias_razon CHECK (
    (unidades_factura IS NULL AND unidades_stock IS NULL)
    OR (unidades_factura BETWEEN 1 AND 9999 AND unidades_stock BETWEEN 1 AND 9999
        AND unidades_factura <> unidades_stock)),
  ADD CONSTRAINT producto_equivalencias_etiqueta CHECK (
    etiqueta IS NULL OR (btrim(etiqueta) <> '' AND length(etiqueta) <= 30));

COMMENT ON COLUMN public.producto_equivalencias_proveedor.unidades_factura IS
  'mig 590 (#1775): «unidades_factura de la factura de este proveedor son unidades_stock de nuestro stock». NULL las dos = 1:1. Pisa a la del producto (D2).';
COMMENT ON COLUMN public.producto_equivalencias_proveedor.unidades_stock IS
  'mig 590 (#1775): ver unidades_factura.';
COMMENT ON COLUMN public.producto_equivalencias_proveedor.etiqueta IS
  'mig 590 (#1775): el rótulo de la unidad de la factura («caja», «unidad»).';

-- =========================================================================
-- 2 · La conversión (sólo de server)
-- =========================================================================
CREATE FUNCTION public._compra_convertir_renglones(p_items jsonb, p_sucursal bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $fn$
/* mig 590 (#1775) · Los renglones que traen el papel (cantidad_factura,
   precio_factura, unidades_factura, unidades_stock) salen con la cantidad y el
   costo en unidades de stock: cantidad = cantidad_factura × S / F (entera, o se
   rechaza) y costo_unitario = precio_factura × F / S a 6 decimales. Uno con F = S
   es 1:1: sale sin papel. Los que no lo traen (un PWA viejo, o 1:1) salen como
   llegaron. Devuelve {items, error}; error es el motivo de todos los que no
   cierran, o NULL. */
DECLARE
  v_out  jsonb := '[]'::jsonb;
  v_err  text[] := '{}';
  e      jsonb;
  n      bigint;
  v_nom  text;
  v_cf   bigint;
  v_pf   numeric;
  v_f    integer;
  v_s    integer;
  v_et   text;
  v_cant bigint;
BEGIN
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RETURN jsonb_build_object('items', p_items, 'error', NULL);
  END IF;

  FOR e, n IN SELECT t.val, t.ord FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(val, ord) LOOP
    IF jsonb_typeof(e) <> 'object'
       OR (COALESCE(jsonb_typeof(e->'cantidad_factura'), 'null') = 'null'
           AND COALESCE(jsonb_typeof(e->'precio_factura'), 'null') = 'null'
           AND COALESCE(jsonb_typeof(e->'unidades_factura'), 'null') = 'null'
           AND COALESCE(jsonb_typeof(e->'unidades_stock'), 'null') = 'null') THEN
      -- sin papel no hay unidad de la factura: un rótulo suelto no se guarda (el CHECK
      -- compra_items_papel_completo lo rechazaría con su error crudo)
      v_out := v_out || jsonb_build_array(CASE WHEN jsonb_typeof(e) = 'object' THEN e - 'etiqueta_factura' ELSE e END);
      CONTINUE;
    END IF;

    SELECT pr.nombre INTO v_nom
      FROM productos pr
     WHERE pr.id = CASE WHEN COALESCE(e->>'producto_id', '') ~ '^\s*[0-9]{1,18}\s*$'
                        THEN (e->>'producto_id')::bigint END
       AND pr.sucursal_id = p_sucursal;
    v_nom := format('%s (renglón %s)', COALESCE(v_nom, 'producto ' || COALESCE(e->>'producto_id', '?')), n);

    IF COALESCE(e->>'cantidad_factura', '') !~ '^\s*[0-9]{1,9}\s*$' OR (e->>'cantidad_factura')::bigint <= 0 THEN
      v_err := v_err || format('%s: la cantidad de la factura tiene que ser un número entero mayor a 0', v_nom);
      CONTINUE;
    END IF;
    IF COALESCE(e->>'unidades_factura', '') !~ '^\s*[0-9]{1,4}\s*$'
       OR COALESCE(e->>'unidades_stock', '') !~ '^\s*[0-9]{1,4}\s*$'
       OR (e->>'unidades_factura')::integer < 1 OR (e->>'unidades_stock')::integer < 1 THEN
      v_err := v_err || format('%s: la equivalencia entre la factura y el stock tiene que ser de números enteros entre 1 y 9.999', v_nom);
      CONTINUE;
    END IF;
    IF COALESCE(jsonb_typeof(e->'precio_factura'), 'null') NOT IN ('number', 'string')
       OR (e->>'precio_factura') !~ '^\s*[0-9]{1,10}(\.[0-9]+)?\s*$' THEN
      v_err := v_err || format('%s: el precio de la factura tiene que ser un número de 0 en adelante', v_nom);
      CONTINUE;
    END IF;
    IF COALESCE(jsonb_typeof(e->'etiqueta_factura'), 'null') NOT IN ('null', 'string') THEN
      v_err := v_err || format('%s: el rótulo de la unidad de la factura tiene que ser un texto', v_nom);
      CONTINUE;
    END IF;

    v_cf := (e->>'cantidad_factura')::bigint;
    v_f  := (e->>'unidades_factura')::integer;
    v_s  := (e->>'unidades_stock')::integer;
    v_pf := round((e->>'precio_factura')::numeric, 4);
    v_et := NULLIF(btrim(e->>'etiqueta_factura'), '');
    IF length(v_et) > 30 THEN
      v_err := v_err || format('%s: el rótulo de la unidad de la factura tiene más de 30 letras', v_nom);
      CONTINUE;
    END IF;

    IF (v_cf * v_s) % v_f <> 0 THEN
      v_err := v_err || format('%s: %s de la factura no dan unidades enteras de stock (cada %s de la factura son %s de stock). Partí el renglón: lo que da entero va a este producto y el resto, a su producto suelto',
                               v_nom, v_cf, v_f, v_s);
      CONTINUE;
    END IF;
    v_cant := v_cf * v_s / v_f;
    IF v_cant > 2147483647 THEN
      v_err := v_err || format('%s: la cantidad de stock que da la factura (%s) es demasiado grande', v_nom, v_cant);
      CONTINUE;
    END IF;
    IF COALESCE(jsonb_typeof(e->'cantidad'), 'null') <> 'null'
       AND (COALESCE(e->>'cantidad', '') !~ '^\s*[0-9]{1,10}(\.0+)?\s*$' OR (e->>'cantidad')::numeric <> v_cant) THEN
      v_err := v_err || format('%s: dice %s unidades de stock y la factura convertida da %s. Recargá la aplicación y volvé a cargar el renglón',
                               v_nom, e->>'cantidad', v_cant);
      CONTINUE;
    END IF;

    -- El rango del costo (CMP-5 y 1593-b4) mira el precio de la factura, antes de convertir;
    -- acá, que lo convertido no quede en 0 con una bonificación menor al 100 %: el motor y el
    -- promedio guardan el costo neto a 4 decimales y lo tomarían por un regalo.
    IF v_f <> v_s AND v_pf > 0
       AND COALESCE(e->>'bonificacion', '0') ~ '^\s*[0-9]{1,3}(\.[0-9]+)?\s*$'
       AND (e->>'bonificacion')::numeric IS DISTINCT FROM 100
       AND round(round(v_pf * v_f / v_s, 6) * (1 - COALESCE((e->>'bonificacion')::numeric, 0) / 100), 4) = 0 THEN
      v_err := v_err || format('%s: cada unidad de stock cuesta menos de $ 0,0001 (%s de la factura a %s son %s de stock). Cargalo en la unidad de la factura o, si viene sin cargo, con bonificación del 100 %%',
                               v_nom, v_f, v_pf, v_s);
      CONTINUE;
    END IF;

    IF v_f = v_s THEN
      v_out := v_out || jsonb_build_array(e || jsonb_build_object(
                 'cantidad', v_cant, 'costo_unitario', round(v_pf, 2),
                 'cantidad_factura', NULL, 'precio_factura', NULL, 'unidades_factura', NULL,
                 'unidades_stock', NULL, 'etiqueta_factura', NULL));
    ELSE
      v_out := v_out || jsonb_build_array(e || jsonb_build_object(
                 'cantidad', v_cant, 'costo_unitario', round(v_pf * v_f / v_s, 6),
                 'cantidad_factura', v_cf, 'precio_factura', v_pf, 'unidades_factura', v_f,
                 'unidades_stock', v_s, 'etiqueta_factura', v_et));
    END IF;
  END LOOP;

  RETURN jsonb_build_object('items', v_out,
           'error', CASE WHEN cardinality(v_err) > 0
                         THEN 'Hay renglones en otra unidad que no cierran: ' || array_to_string(v_err, '; ') || '.' END);
END
$fn$;

REVOKE ALL ON FUNCTION public._compra_convertir_renglones(jsonb, bigint) FROM PUBLIC, anon, authenticated;

-- =========================================================================
-- 3 · Los parches por ancla
-- =========================================================================
CREATE TEMP TABLE m590_tramos (ord int PRIMARY KEY, fn text, que text, ancla text, nuevo text) ON COMMIT DROP;

INSERT INTO m590_tramos VALUES
-- ---------------------------------------------------------------- el alta ---
(1, 'public.registrar_compra_completa(bigint,character varying,character varying,date,numeric,numeric,numeric,numeric,character varying,text,uuid,jsonb,character varying,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,text)', 'declaración',
$a$  v_cantidad            INTEGER;
$a$,
$r$  v_cantidad            INTEGER;
  v_conv                JSONB;     -- mig 590 (#1775): los renglones convertidos desde la factura
$r$),
(2, 'public.registrar_compra_completa(bigint,character varying,character varying,date,numeric,numeric,numeric,numeric,character varying,text,uuid,jsonb,character varying,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,text)', 'la conversión',
$a$  /* mig 482 (STK-9, #1516) · EL SUBTOTAL DE CADA RENGLON ES LA CANTIDAD POR EL
$a$,
$r$  /* mig 590 (#1775) · LA UNIDAD DE LA FACTURA. Un renglon que trae el papel
     (cantidad_factura, precio_factura, unidades_factura, unidades_stock) sale con
     la cantidad y el costo en unidades de stock: el costo a 6 decimales, despues
     de FRG-1, asi cantidad x costo es la plata del papel. Lo que no da entero se
     rechaza con su motivo; un PWA viejo no manda el papel y entra 1:1. */
  v_conv := public._compra_convertir_renglones(p_items, v_sucursal);
  IF v_conv->>'error' IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', v_conv->>'error');
  END IF;
  p_items := v_conv->'items';

  /* mig 482 (STK-9, #1516) · EL SUBTOTAL DE CADA RENGLON ES LA CANTIDAD POR EL
$r$),
(3, 'public.registrar_compra_completa(bigint,character varying,character varying,date,numeric,numeric,numeric,numeric,character varying,text,uuid,jsonb,character varying,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,text)', 'STK-9: el motivo',
$a$  SELECT string_agg(format('%s (renglón %s): dice %s y la cantidad por el costo con su bonificación da %s',
                           COALESCE(pr.nombre, 'producto ' || COALESCE(r.val->>'producto_id', '?')),
                           r.n, r.dice, r.da), '; ' ORDER BY r.n)
$a$,
$r$  SELECT string_agg(CASE WHEN abs(r.dice - r.da) > 0.01
                         THEN format('%s (renglón %s): dice %s y la cantidad por el %s con su bonificación da %s',
                                     COALESCE(pr.nombre, 'producto ' || COALESCE(r.val->>'producto_id', '?')),
                                     r.n, r.dice, CASE WHEN r.convertido THEN 'precio de la factura' ELSE 'costo' END, r.da)
                         /* mig 590 (#1775, D3) · del lado del stock, hasta 0,50 */
                         ELSE format('%s (renglón %s): la factura dice %s y en unidades de stock da %s, más de $ 0,50 de diferencia',
                                     COALESCE(pr.nombre, 'producto ' || COALESCE(r.val->>'producto_id', '?')),
                                     r.n, r.dice, r.stock) END, '; ' ORDER BY r.n)
$r$),
(4, 'public.registrar_compra_completa(bigint,character varying,character varying,date,numeric,numeric,numeric,numeric,character varying,text,uuid,jsonb,character varying,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,text)', 'STK-9: las cuentas',
$a$      SELECT e.val, e.n,
             round(COALESCE((e.val->>'subtotal')::NUMERIC, 0), 2) AS dice,
             round((e.val->>'cantidad')::NUMERIC * COALESCE((e.val->>'costo_unitario')::NUMERIC, 0)
                   * (1 - COALESCE((e.val->>'bonificacion')::NUMERIC, 0) / 100), 2) AS da
$a$,
$r$      SELECT e.val, e.n,
             COALESCE(jsonb_typeof(e.val->'precio_factura') = 'number', false) AS convertido,  /* mig 590 */
             round(COALESCE((e.val->>'subtotal')::NUMERIC, 0), 2) AS dice,
             /* mig 590 (#1775) · en un renglon convertido, lo del papel */
             round(CASE WHEN jsonb_typeof(e.val->'precio_factura') = 'number'
                        THEN (e.val->>'cantidad_factura')::NUMERIC * (e.val->>'precio_factura')::NUMERIC
                        ELSE (e.val->>'cantidad')::NUMERIC * COALESCE((e.val->>'costo_unitario')::NUMERIC, 0) END
                   * (1 - COALESCE((e.val->>'bonificacion')::NUMERIC, 0) / 100), 2) AS da,
             round((e.val->>'cantidad')::NUMERIC * COALESCE((e.val->>'costo_unitario')::NUMERIC, 0)
                   * (1 - COALESCE((e.val->>'bonificacion')::NUMERIC, 0) / 100), 2) AS stock
$r$),
(5, 'public.registrar_compra_completa(bigint,character varying,character varying,date,numeric,numeric,numeric,numeric,character varying,text,uuid,jsonb,character varying,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,text)', 'STK-9: la condición',
$a$   WHERE abs(r.dice - r.da) > 0.01;
$a$,
$r$   WHERE abs(r.dice - r.da) > 0.01
      OR (r.convertido AND abs(r.stock - r.dice) > 0.50);  /* mig 590 (#1775, D3) */
$r$),
(6, 'public.registrar_compra_completa(bigint,character varying,character varying,date,numeric,numeric,numeric,numeric,character varying,text,uuid,jsonb,character varying,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,text)', 'el INSERT: columnas',
$a$      condicion_iva, cargos_unitarios /* mig 194 */,
      costo_promedio_anterior /* mig 236 */
    ) VALUES (
$a$,
$r$      condicion_iva, cargos_unitarios /* mig 194 */,
      costo_promedio_anterior /* mig 236 */,
      cantidad_factura, precio_factura, unidades_factura, unidades_stock, etiqueta_factura /* mig 590 */
    ) VALUES (
$r$),
(7, 'public.registrar_compra_completa(bigint,character varying,character varying,date,numeric,numeric,numeric,numeric,character varying,text,uuid,jsonb,character varying,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,text)', 'el INSERT: valores',
$a$      v_cargo_unit /* mig 194 */,
      v_cpp_previo /* mig 236 */
    )
$a$,
$r$      v_cargo_unit /* mig 194 */,
      v_cpp_previo /* mig 236 */,
      /* mig 590 (#1775) · el papel, como lo dejo la conversion (NULL en un 1:1) */
      (v_item->>'cantidad_factura')::INTEGER, (v_item->>'precio_factura')::NUMERIC,
      (v_item->>'unidades_factura')::INTEGER, (v_item->>'unidades_stock')::INTEGER,
      v_item->>'etiqueta_factura'
    )
$r$),
(8, 'public.registrar_compra_completa(bigint,character varying,character varying,date,numeric,numeric,numeric,numeric,character varying,text,uuid,jsonb,character varying,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,text)', 'el rango sobre el papel',
$a$  v_fuera_de_rango := _compra_renglones_fuera_de_rango(p_items, v_sucursal);
$a$,
$r$  /* mig 590 (#1775) · en un renglon convertido, el rango (el costo 0 de CMP-5, la
     bonificacion que lo deja en 0) se mide sobre el precio de la factura: el costo por
     unidad de stock que manda el front va al centavo y no es el que se guarda. */
  v_fuera_de_rango := _compra_renglones_fuera_de_rango(
    COALESCE((SELECT jsonb_agg(CASE WHEN jsonb_typeof(t.e) = 'object' AND jsonb_typeof(t.e->'precio_factura') = 'number'
                                    THEN t.e || jsonb_build_object('costo_unitario', t.e->'precio_factura') ELSE t.e END
                               ORDER BY t.n)
                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_items) = 'array' THEN p_items ELSE '[]'::JSONB END)
                     WITH ORDINALITY AS t(e, n)
               HAVING count(*) > 0), p_items),
    v_sucursal);
$r$),
-- ------------------------------------------------------------- la edición ---
(11, 'public.actualizar_compra_items(bigint,jsonb,numeric,numeric,numeric,uuid,numeric,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,bigint[],jsonb)', 'declaración',
$a$  v_warning_desc     TEXT;      -- mig NNN (CMP-b1, tanda 6 de #1603): el descuadre, como el alta
$a$,
$r$  v_warning_desc     TEXT;      -- mig NNN (CMP-b1, tanda 6 de #1603): el descuadre, como el alta
  v_conv             JSONB;     -- mig 590 (#1775): los renglones convertidos desde la factura
$r$),
(12, 'public.actualizar_compra_items(bigint,jsonb,numeric,numeric,numeric,uuid,numeric,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,bigint[],jsonb)', 'el PWA viejo',
$a$  v_dias := EXTRACT(EPOCH FROM (now() - v_compra.created_at)) / 86400;
$a$,
$r$  /* mig 590 (#1775) · UN PWA VIEJO NO BORRA EL PAPEL. La edicion recrea los
     renglones con lo que llega; un bundle de antes no manda la unidad de la
     factura y los recrearia 1:1. El front nuevo manda la clave unidades_factura
     en todo renglon (null en un 1:1). */
  IF EXISTS (SELECT 1 FROM compra_items ci
              WHERE ci.compra_id = p_compra_id AND ci.sucursal_id = v_sucursal
                AND ci.cantidad_factura IS NOT NULL)
     AND NOT EXISTS (SELECT 1
                       FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_items_nuevos) = 'array'
                                                      THEN p_items_nuevos ELSE '[]'::JSONB END) AS e(val)
                      WHERE jsonb_typeof(e.val) = 'object' AND e.val ? 'unidades_factura') THEN
    RETURN jsonb_build_object('success', false, 'error',
      'Actualizá la aplicación (recargá la página) antes de editar esta compra: tiene renglones cargados en la unidad de la factura (cajas o unidades) y esta versión los perdería.');
  END IF;

  v_dias := EXTRACT(EPOCH FROM (now() - v_compra.created_at)) / 86400;
$r$),
(13, 'public.actualizar_compra_items(bigint,jsonb,numeric,numeric,numeric,uuid,numeric,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,bigint[],jsonb)', 'la conversión',
$a$  /* mig 482 (STK-9, #1516) · EL SUBTOTAL DE CADA RENGLON ES LA CANTIDAD POR EL
$a$,
$r$  /* mig 590 (#1775) · LA UNIDAD DE LA FACTURA, como en el alta. */
  v_conv := public._compra_convertir_renglones(p_items_nuevos, v_sucursal);
  IF v_conv->>'error' IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', v_conv->>'error');
  END IF;
  p_items_nuevos := v_conv->'items';

  /* mig 482 (STK-9, #1516) · EL SUBTOTAL DE CADA RENGLON ES LA CANTIDAD POR EL
$r$),
(14, 'public.actualizar_compra_items(bigint,jsonb,numeric,numeric,numeric,uuid,numeric,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,bigint[],jsonb)', 'STK-9: el motivo',
$a$  SELECT string_agg(format('%s (renglón %s): dice %s y la cantidad por el costo con su bonificación da %s',
                           COALESCE(pr.nombre, 'producto ' || COALESCE(r.val->>'producto_id', '?')),
                           r.n, r.dice, r.da), '; ' ORDER BY r.n)
$a$,
$r$  SELECT string_agg(CASE WHEN abs(r.dice - r.da) > 0.01
                         THEN format('%s (renglón %s): dice %s y la cantidad por el %s con su bonificación da %s',
                                     COALESCE(pr.nombre, 'producto ' || COALESCE(r.val->>'producto_id', '?')),
                                     r.n, r.dice, CASE WHEN r.convertido THEN 'precio de la factura' ELSE 'costo' END, r.da)
                         /* mig 590 (#1775, D3) · del lado del stock, hasta 0,50 */
                         ELSE format('%s (renglón %s): la factura dice %s y en unidades de stock da %s, más de $ 0,50 de diferencia',
                                     COALESCE(pr.nombre, 'producto ' || COALESCE(r.val->>'producto_id', '?')),
                                     r.n, r.dice, r.stock) END, '; ' ORDER BY r.n)
$r$),
(15, 'public.actualizar_compra_items(bigint,jsonb,numeric,numeric,numeric,uuid,numeric,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,bigint[],jsonb)', 'STK-9: las cuentas',
$a$      SELECT e.val, e.n,
             round(COALESCE((e.val->>'subtotal')::NUMERIC, 0), 2) AS dice,
             round((e.val->>'cantidad')::NUMERIC * COALESCE((e.val->>'costo_unitario')::NUMERIC, 0)
                   * (1 - COALESCE((e.val->>'bonificacion')::NUMERIC, 0) / 100), 2) AS da
$a$,
$r$      SELECT e.val, e.n,
             COALESCE(jsonb_typeof(e.val->'precio_factura') = 'number', false) AS convertido,  /* mig 590 */
             round(COALESCE((e.val->>'subtotal')::NUMERIC, 0), 2) AS dice,
             /* mig 590 (#1775) · en un renglon convertido, lo del papel */
             round(CASE WHEN jsonb_typeof(e.val->'precio_factura') = 'number'
                        THEN (e.val->>'cantidad_factura')::NUMERIC * (e.val->>'precio_factura')::NUMERIC
                        ELSE (e.val->>'cantidad')::NUMERIC * COALESCE((e.val->>'costo_unitario')::NUMERIC, 0) END
                   * (1 - COALESCE((e.val->>'bonificacion')::NUMERIC, 0) / 100), 2) AS da,
             round((e.val->>'cantidad')::NUMERIC * COALESCE((e.val->>'costo_unitario')::NUMERIC, 0)
                   * (1 - COALESCE((e.val->>'bonificacion')::NUMERIC, 0) / 100), 2) AS stock
$r$),
(16, 'public.actualizar_compra_items(bigint,jsonb,numeric,numeric,numeric,uuid,numeric,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,bigint[],jsonb)', 'STK-9: la condición',
$a$   WHERE abs(r.dice - r.da) > 0.01;
$a$,
$r$   WHERE abs(r.dice - r.da) > 0.01
      OR (r.convertido AND abs(r.stock - r.dice) > 0.50);  /* mig 590 (#1775, D3) */
$r$),
(17, 'public.actualizar_compra_items(bigint,jsonb,numeric,numeric,numeric,uuid,numeric,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,bigint[],jsonb)', 'el INSERT: columnas',
$a$      costo_promedio_anterior /* mig 236 */,
      created_at /* mig 407: el lugar en la cadena */
    ) VALUES (
$a$,
$r$      costo_promedio_anterior /* mig 236 */,
      created_at /* mig 407: el lugar en la cadena */,
      cantidad_factura, precio_factura, unidades_factura, unidades_stock, etiqueta_factura /* mig 590 */
    ) VALUES (
$r$),
(18, 'public.actualizar_compra_items(bigint,jsonb,numeric,numeric,numeric,uuid,numeric,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,bigint[],jsonb)', 'el INSERT: valores',
$a$      v_cpp_persistir /* mig 236 */,
      COALESCE((v_base -> v_prod_txt ->> 'ts')::TIMESTAMPTZ, now())
    )
$a$,
$r$      v_cpp_persistir /* mig 236 */,
      COALESCE((v_base -> v_prod_txt ->> 'ts')::TIMESTAMPTZ, now()),
      /* mig 590 (#1775) · el papel, como lo dejo la conversion (NULL en un 1:1) */
      (v_item->>'cantidad_factura')::INTEGER, (v_item->>'precio_factura')::NUMERIC,
      (v_item->>'unidades_factura')::INTEGER, (v_item->>'unidades_stock')::INTEGER,
      v_item->>'etiqueta_factura'
    )
$r$),
(19, 'public.actualizar_compra_items(bigint,jsonb,numeric,numeric,numeric,uuid,numeric,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,bigint[],jsonb)', 'el rango sobre el papel',
$a$  v_fuera_de_rango := _compra_renglones_fuera_de_rango(p_items_nuevos, v_sucursal);
$a$,
$r$  /* mig 590 (#1775) · en un renglon convertido, el rango (el costo 0 de CMP-5, la
     bonificacion que lo deja en 0) se mide sobre el precio de la factura: el costo por
     unidad de stock que manda el front va al centavo y no es el que se guarda. */
  v_fuera_de_rango := _compra_renglones_fuera_de_rango(
    COALESCE((SELECT jsonb_agg(CASE WHEN jsonb_typeof(t.e) = 'object' AND jsonb_typeof(t.e->'precio_factura') = 'number'
                                    THEN t.e || jsonb_build_object('costo_unitario', t.e->'precio_factura') ELSE t.e END
                               ORDER BY t.n)
                FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_items_nuevos) = 'array' THEN p_items_nuevos ELSE '[]'::JSONB END)
                     WITH ORDINALITY AS t(e, n)
               HAVING count(*) > 0), p_items_nuevos),
    v_sucursal);
$r$),
-- ---------------------------------------------------- la nota de crédito ---
(21, 'public.registrar_nota_credito(bigint,character varying,text,numeric,numeric,numeric,uuid,jsonb,numeric)', 'D4: la medida de la compra',
$a$  PERFORM 1 FROM compra_items
   WHERE compra_id = p_compra_id AND sucursal_id = v_sucursal
   ORDER BY id
     FOR UPDATE;
$a$,
$r$  PERFORM 1 FROM compra_items
   WHERE compra_id = p_compra_id AND sucursal_id = v_sucursal
   ORDER BY id
     FOR UPDATE;

  /* mig 590 (#1775, D4) · LA NOTA EN LA MEDIDA DE LA COMPRA. Un renglon que trae
     cantidad_factura dice de que renglon de la compra sale (compra_item_id) y se
     convierte con la razon de ESE renglon, no con la del producto de hoy:
     cantidad (stock) = cantidad_factura x unidades_stock / unidades_factura (1:1 si
     el renglon no se convirtio). Lo que no da entero, o no es la cantidad de stock
     que vino, se rechaza. Un PWA viejo manda solo la cantidad de stock: como antes. */
  SELECT string_agg(format('%s (renglón %s): %s', x.nombre, x.n, x.motivo), '; ' ORDER BY x.n)
    INTO v_mal
    FROM (
      SELECT e.n, COALESCE(pr.nombre, 'producto ' || COALESCE(e.val->>'producto_id', '?')) AS nombre,
             CASE WHEN COALESCE(jsonb_typeof(e.val->'compra_item_id'), 'null') = 'null'
                    THEN 'falta de qué renglón de la compra sale'
                  WHEN ci.id IS NULL
                    THEN 'el renglón de la compra no es de este producto en esta compra'
                  WHEN COALESCE(e.val->>'cantidad_factura', '') !~ '^\s*[0-9]{1,9}\s*$'
                       OR (e.val->>'cantidad_factura')::BIGINT <= 0
                    THEN 'la cantidad de la factura tiene que ser un número entero mayor a 0'
                  WHEN ((e.val->>'cantidad_factura')::BIGINT * COALESCE(ci.unidades_stock, 1))
                       % COALESCE(ci.unidades_factura, 1) <> 0
                    THEN format('%s de la factura no dan unidades enteras de stock (cada %s de la factura son %s de stock)',
                                (e.val->>'cantidad_factura')::BIGINT, ci.unidades_factura, ci.unidades_stock)
                  WHEN (e.val->>'cantidad_factura')::BIGINT * COALESCE(ci.unidades_stock, 1)
                       / COALESCE(ci.unidades_factura, 1) <> (e.val->>'cantidad')::BIGINT
                    THEN format('dice %s unidades de stock y la factura convertida da %s. Recargá la aplicación',
                                e.val->>'cantidad',
                                (e.val->>'cantidad_factura')::BIGINT * COALESCE(ci.unidades_stock, 1)
                                  / COALESCE(ci.unidades_factura, 1))
             END AS motivo
        FROM jsonb_array_elements(v_items) WITH ORDINALITY AS e(val, n)
        LEFT JOIN compra_items ci
          ON ci.id = CASE WHEN COALESCE(e.val->>'compra_item_id', '') ~ '^\s*[0-9]{1,18}\s*$'
                          THEN (e.val->>'compra_item_id')::BIGINT END
         AND ci.compra_id = p_compra_id AND ci.sucursal_id = v_sucursal
         AND ci.producto_id = (e.val->>'producto_id')::BIGINT
        LEFT JOIN productos pr ON pr.id = (e.val->>'producto_id')::BIGINT AND pr.sucursal_id = v_sucursal
       WHERE COALESCE(jsonb_typeof(e.val->'cantidad_factura'), 'null') <> 'null'
          OR COALESCE(jsonb_typeof(e.val->'compra_item_id'), 'null') <> 'null'
    ) x
   WHERE x.motivo IS NOT NULL;
  IF v_mal IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error',
      'No se puede acreditar en la medida de la factura: ' || v_mal || '.');
  END IF;
  /* y desde un renglon no se acredita mas de lo que vino en el: lo de esta nota mas lo de
     las notas vigentes que ya dicen ese renglon (el tope por producto sigue abajo) */
  SELECT string_agg(format('%s: el renglón trajo %s y con esta nota se acreditarían %s',
                           COALESCE(pr.nombre, 'producto ' || x.producto_id), x.trajo, x.pide + x.ya), '; ')
    INTO v_mal
    FROM (
      SELECT ci.id, ci.producto_id, ci.cantidad AS trajo, sum((e.val->>'cantidad')::BIGINT) AS pide,
             (SELECT COALESCE(sum(nci.cantidad), 0) FROM nota_credito_items nci
                JOIN notas_credito n ON n.id = nci.nota_credito_id
               WHERE nci.compra_item_id = ci.id AND NOT COALESCE(n.anulada, false)) AS ya
        FROM jsonb_array_elements(v_items) AS e(val)
        JOIN compra_items ci
          ON ci.id = CASE WHEN COALESCE(e.val->>'compra_item_id', '') ~ '^\s*[0-9]{1,18}\s*$'
                          THEN (e.val->>'compra_item_id')::BIGINT END
         AND ci.compra_id = p_compra_id AND ci.sucursal_id = v_sucursal
       GROUP BY ci.id, ci.producto_id, ci.cantidad
    ) x
    LEFT JOIN productos pr ON pr.id = x.producto_id AND pr.sucursal_id = v_sucursal
   WHERE x.pide + x.ya > x.trajo;
  IF v_mal IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error',
      'No se puede acreditar más de lo que trajo el renglón: ' || v_mal || '.');
  END IF;
$r$),
(22, 'public.registrar_nota_credito(bigint,character varying,text,numeric,numeric,numeric,uuid,jsonb,numeric)', 'D4: el papel del renglón',
$a$      INSERT INTO nota_credito_items (nota_credito_id, producto_id, cantidad, costo_unitario, subtotal, stock_anterior, stock_nuevo, sucursal_id)
      VALUES (v_nota_id, v_linea.producto_id, v_linea.cantidad, round(v_linea.costo, 4), v_linea.subtotal,
              v_linea.stock, v_linea.stock - v_linea.cantidad, v_sucursal);
$a$,
$r$      /* mig 590 (#1775, D4) · el papel del renglon de la nota: si todos los
         renglones del producto vienen en la medida de la factura y de renglones
         convertidos con la misma razon, la suma en esa medida; el renglon de la
         compra, si es uno solo. Si no, en unidades de stock (NULL), como antes. */
      INSERT INTO nota_credito_items (nota_credito_id, producto_id, cantidad, costo_unitario, subtotal, stock_anterior, stock_nuevo, sucursal_id,
                                      compra_item_id, cantidad_factura, unidades_factura, unidades_stock)
      SELECT v_nota_id, v_linea.producto_id, v_linea.cantidad, round(v_linea.costo, 4), v_linea.subtotal,
             v_linea.stock, v_linea.stock - v_linea.cantidad, v_sucursal,
             CASE WHEN p.n_renglones = 1 AND p.n_items = p.n_con_renglon THEN p.compra_item_id END,
             CASE WHEN p.papel THEN p.cf END,
             CASE WHEN p.papel THEN p.f END,
             CASE WHEN p.papel THEN p.s END
        FROM (SELECT count(*) AS n_items,
                     count(x.ci) AS n_con_renglon,
                     count(DISTINCT x.ci) AS n_renglones,
                     min(x.ci) AS compra_item_id,
                     sum(x.cf) AS cf, min(x.f) AS f, min(x.s) AS s,
                     (count(*) = count(x.cf) AND count(*) = count(x.f)
                      AND count(DISTINCT x.f::TEXT || ':' || x.s::TEXT) = 1) AS papel
                FROM (SELECT cl.id AS ci,
                             CASE WHEN COALESCE(jsonb_typeof(i->'cantidad_factura'), 'null') <> 'null'
                                  THEN (i->>'cantidad_factura')::INTEGER END AS cf,
                             cl.unidades_factura AS f, cl.unidades_stock AS s
                        FROM jsonb_array_elements(v_items) i
                        LEFT JOIN compra_items cl
                          ON cl.id = CASE WHEN COALESCE(i->>'compra_item_id', '') ~ '^\s*[0-9]{1,18}\s*$'
                                          THEN (i->>'compra_item_id')::BIGINT END
                         AND cl.compra_id = p_compra_id AND cl.sucursal_id = v_sucursal
                       WHERE (i->>'producto_id')::BIGINT = v_linea.producto_id) x) p;
$r$),
-- ------------------------------------------------- el cambio de proveedor ---
(31, 'public.cambiar_proveedor_compra(bigint,uuid,bigint,character varying,text)', 'el clon: columnas',
$a$      costo_promedio_anterior, created_at /* mig 407 (#1252): la foto del alta y su lugar en la cadena */
    ) VALUES (
$a$,
$r$      costo_promedio_anterior, created_at /* mig 407 (#1252): la foto del alta y su lugar en la cadena */,
      cantidad_factura, precio_factura, unidades_factura, unidades_stock, etiqueta_factura /* mig 590 (#1775): el papel */
    ) VALUES (
$r$),
(32, 'public.cambiar_proveedor_compra(bigint,uuid,bigint,character varying,text)', 'el clon: valores',
$a$      v_item.costo_promedio_anterior, v_item.created_at
    )
$a$,
$r$      v_item.costo_promedio_anterior, v_item.created_at,
      v_item.cantidad_factura, v_item.precio_factura, v_item.unidades_factura, v_item.unidades_stock,
      v_item.etiqueta_factura
    )
$r$);

DO $parche$
DECLARE
  f     text;
  v_def text;
  r     record;
  v_n   int;
BEGIN
  FOR f IN SELECT DISTINCT fn FROM m590_tramos ORDER BY 1 LOOP
    v_def := pg_get_functiondef(f::regprocedure);
    IF position(E' SET search_path TO ''public'', ''pg_temp''\n' IN v_def) = 0 THEN
      RAISE EXCEPTION 'mig 590 · %: no encuentro su search_path con pg_temp', f;
    END IF;
    FOR r IN SELECT * FROM m590_tramos WHERE fn = f ORDER BY ord LOOP
      v_n := (length(v_def) - length(replace(v_def, r.ancla, ''))) / length(r.ancla);
      IF v_n <> 1 THEN
        RAISE EXCEPTION 'mig 590 · % (%): el ancla aparece % vez/veces y se esperaba 1', f, r.que, v_n;
      END IF;
      v_def := replace(v_def, r.ancla, r.nuevo);
    END LOOP;
    EXECUTE v_def;
  END LOOP;
END
$parche$;

-- =========================================================================
-- 4 · Las equivalencias del proveedor
-- =========================================================================
CREATE OR REPLACE FUNCTION public.registrar_equivalencias_proveedor(p_proveedor_id bigint, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $fn$
/* mig 292 · el escaner aprende del proveedor; mig 590 (#1775) · la razon de dos
   enteros (unidades_factura de la factura son unidades_stock de stock). Una linea
   trae unidades_factura y unidades_stock, o (un PWA viejo) unidades_por_bulto
   entera, que es 1:N. Sin ninguna de las dos claves, la razon que ya tenia no se
   toca; con null, vuelve a 1:1. Y el rol se lee con activo (#1474). */
DECLARE
  v_sucursal    bigint := public.current_sucursal_id();
  v_item        jsonb;
  v_ord         bigint;
  v_prod        bigint;
  v_cod         text;
  v_orig        text;
  v_desc        text;
  v_tiene_razon boolean;
  v_viejo_null  boolean;
  v_tiene_et    boolean;
  v_et          text;
  v_f           integer;
  v_s           integer;
  v_fila_cod    bigint;
  v_fila_desc   bigint;
  v_fila        bigint;
  v_insertadas  integer := 0;
  v_actualizadas integer := 0;
BEGIN
  IF NOT (public.es_admin() OR EXISTS (
            SELECT 1 FROM public.perfiles
             WHERE id = auth.uid() AND rol IN ('encargado', 'deposito') AND activo)) THEN
    RAISE EXCEPTION 'Solo quien carga compras (admin, encargado o deposito) puede registrar equivalencias.'
      USING ERRCODE = '42501';
  END IF;
  IF v_sucursal IS NULL THEN
    RAISE EXCEPTION 'No hay sucursal activa.' USING ERRCODE = '22023';
  END IF;
  IF p_proveedor_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM public.proveedores WHERE id = p_proveedor_id AND sucursal_id = v_sucursal) THEN
    RAISE EXCEPTION 'El proveedor % no es de la sucursal activa.', p_proveedor_id USING ERRCODE = '23503';
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
    RAISE EXCEPTION 'p_items tiene que ser un array.' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_items) > 500 THEN
    RAISE EXCEPTION 'Demasiadas líneas (máximo 500).' USING ERRCODE = '22023';
  END IF;

  FOR v_item, v_ord IN
    SELECT e.val, e.ord FROM jsonb_array_elements(p_items) WITH ORDINALITY AS e(val, ord) ORDER BY e.ord
  LOOP
    IF jsonb_typeof(v_item) <> 'object' THEN
      RAISE EXCEPTION 'La línea en la posición % no es un objeto.', v_ord - 1 USING ERRCODE = '22023';
    END IF;
    IF COALESCE(v_item->>'producto_id', '') !~ '^[0-9]{1,18}$' THEN
      RAISE EXCEPTION 'La línea en la posición % no tiene un producto_id válido.', v_ord - 1 USING ERRCODE = '22023';
    END IF;
    v_prod := (v_item->>'producto_id')::bigint;
    IF NOT EXISTS (SELECT 1 FROM public.productos WHERE id = v_prod AND sucursal_id = v_sucursal) THEN
      RAISE EXCEPTION 'El producto % no es de la sucursal activa.', v_prod USING ERRCODE = '23503';
    END IF;

    v_cod := CASE WHEN jsonb_typeof(v_item->'codigo_proveedor') IN ('string', 'number')
                  THEN NULLIF(upper(regexp_replace(v_item->>'codigo_proveedor', '\s+', '', 'g')), '') END;
    v_orig := NULLIF(btrim(COALESCE(v_item->>'descripcion', '')), '');
    v_desc := public.normalizar_descripcion_proveedor(v_orig);
    IF v_desc IS NULL THEN
      RAISE EXCEPTION 'La línea en la posición % no tiene descripción.', v_ord - 1 USING ERRCODE = '22023';
    END IF;

    -- La razón: la nueva (dos enteros) o la vieja (unidades_por_bulto = 1:N).
    v_tiene_razon := v_item ? 'unidades_factura' OR v_item ? 'unidades_stock' OR v_item ? 'unidades_por_bulto';
    -- Un bundle de antes con unidades_por_bulto null dice «1:1», pero también es lo que muestra
    -- para una razón que no sabe escribir (12:1, 2:3): ésa no se la borra (ver los UPDATE).
    v_viejo_null := NOT (v_item ? 'unidades_factura' OR v_item ? 'unidades_stock')
                    AND v_item ? 'unidades_por_bulto' AND jsonb_typeof(v_item->'unidades_por_bulto') = 'null';
    -- El rótulo, si viene; si no, el que tenía queda mientras la razón no cambie.
    v_tiene_et := v_item ? 'etiqueta';
    v_et := NULL;
    IF v_tiene_et THEN
      IF COALESCE(jsonb_typeof(v_item->'etiqueta'), 'null') NOT IN ('null', 'string') THEN
        RAISE EXCEPTION 'La línea en la posición % tiene un rótulo que no es un texto.', v_ord - 1 USING ERRCODE = '22023';
      END IF;
      v_et := NULLIF(btrim(v_item->>'etiqueta'), '');
      IF length(v_et) > 30 THEN
        RAISE EXCEPTION 'La línea en la posición % tiene un rótulo de más de 30 letras.', v_ord - 1 USING ERRCODE = '22023';
      END IF;
    END IF;
    v_f := NULL;
    v_s := NULL;
    IF v_item ? 'unidades_factura' OR v_item ? 'unidades_stock' THEN
      IF COALESCE(jsonb_typeof(v_item->'unidades_factura'), 'null') <> 'null'
         OR COALESCE(jsonb_typeof(v_item->'unidades_stock'), 'null') <> 'null' THEN
        IF COALESCE(v_item->>'unidades_factura', '') !~ '^[0-9]{1,4}$' OR COALESCE(v_item->>'unidades_stock', '') !~ '^[0-9]{1,4}$'
           OR (v_item->>'unidades_factura')::integer < 1 OR (v_item->>'unidades_stock')::integer < 1 THEN
          RAISE EXCEPTION 'La línea en la posición % tiene una equivalencia que no son dos enteros entre 1 y 9999.', v_ord - 1
            USING ERRCODE = '22023';
        END IF;
        v_f := (v_item->>'unidades_factura')::integer;
        v_s := (v_item->>'unidades_stock')::integer;
      END IF;
    ELSIF v_item ? 'unidades_por_bulto' AND jsonb_typeof(v_item->'unidades_por_bulto') <> 'null' THEN
      -- Un PWA de antes: entera es 1:N. Una con decimales (la 292 la aceptaba) no es una razón
      -- de enteros: no se rechaza el escaneo por eso, la razón que había queda como estaba.
      IF jsonb_typeof(v_item->'unidades_por_bulto') = 'number'
         AND (v_item->>'unidades_por_bulto') ~ '^[0-9]{1,4}(\.0+)?$'
         AND (v_item->>'unidades_por_bulto')::numeric >= 1 THEN
        v_f := 1;
        v_s := (v_item->>'unidades_por_bulto')::numeric::integer;
      ELSE
        v_tiene_razon := false;
      END IF;
    END IF;
    IF v_f IS NOT NULL AND v_f = v_s THEN   -- 1:1 (o k:k) no es una conversión
      v_f := NULL;
      v_s := NULL;
    END IF;

    v_fila_cod := NULL;
    v_fila_desc := NULL;
    IF v_cod IS NOT NULL THEN
      SELECT id INTO v_fila_cod FROM public.producto_equivalencias_proveedor
       WHERE sucursal_id = v_sucursal AND proveedor_id = p_proveedor_id AND codigo_proveedor = v_cod
       FOR UPDATE;
    END IF;
    SELECT id INTO v_fila_desc FROM public.producto_equivalencias_proveedor
     WHERE sucursal_id = v_sucursal AND proveedor_id = p_proveedor_id AND descripcion_normalizada = v_desc
     FOR UPDATE;

    IF v_fila_cod IS NULL AND v_fila_desc IS NULL THEN
      -- DO NOTHING: si otra sesión insertó la misma llave en el medio, su
      -- decisión vale tanto como ésta, y la llamada no bloquea nada.
      INSERT INTO public.producto_equivalencias_proveedor
        (sucursal_id, proveedor_id, producto_id, codigo_proveedor, descripcion_normalizada,
         descripcion_original, unidades_factura, unidades_stock, etiqueta, veces_usada, ultimo_uso, creado_por)
      VALUES (v_sucursal, p_proveedor_id, v_prod, v_cod, v_desc, v_orig, v_f, v_s, v_et, 1, now(), auth.uid())
      ON CONFLICT DO NOTHING;
      IF FOUND THEN v_insertadas := v_insertadas + 1; END IF;
      CONTINUE;
    END IF;

    v_fila := COALESCE(v_fila_cod, v_fila_desc);
    UPDATE public.producto_equivalencias_proveedor SET
      unidades_factura = CASE WHEN (v_tiene_razon AND NOT (v_viejo_null AND producto_id = v_prod AND COALESCE(unidades_factura, 1) <> 1)) THEN v_f
                              WHEN producto_id <> v_prod THEN NULL
                              ELSE unidades_factura END,
      unidades_stock   = CASE WHEN (v_tiene_razon AND NOT (v_viejo_null AND producto_id = v_prod AND COALESCE(unidades_factura, 1) <> 1)) THEN v_s
                              WHEN producto_id <> v_prod THEN NULL
                              ELSE unidades_stock END,
      etiqueta         = CASE WHEN v_tiene_et THEN v_et
                              WHEN producto_id <> v_prod THEN NULL
                              WHEN (v_tiene_razon AND NOT (v_viejo_null AND producto_id = v_prod AND COALESCE(unidades_factura, 1) <> 1))
                                   AND (v_f IS DISTINCT FROM unidades_factura OR v_s IS DISTINCT FROM unidades_stock) THEN NULL
                              ELSE etiqueta END,
      producto_id = v_prod,
      -- En la fila del código no cambia; en la de la descripción (sin fila del
      -- código) el código nuevo está libre y gana.
      codigo_proveedor = COALESCE(v_cod, codigo_proveedor),
      -- La descripción sólo se mueve si D no la tiene otra fila.
      descripcion_normalizada = CASE WHEN v_fila_desc IS NULL THEN v_desc ELSE descripcion_normalizada END,
      descripcion_original = CASE WHEN v_fila_desc IS NULL OR v_fila_desc = v_fila THEN v_orig ELSE descripcion_original END,
      veces_usada = veces_usada + 1,
      ultimo_uso = now(),
      updated_at = now()
     WHERE id = v_fila;

    IF v_fila_desc IS NOT NULL AND v_fila_desc <> v_fila THEN
      UPDATE public.producto_equivalencias_proveedor SET
        unidades_factura = CASE WHEN (v_tiene_razon AND NOT (v_viejo_null AND producto_id = v_prod AND COALESCE(unidades_factura, 1) <> 1)) THEN v_f
                                WHEN producto_id <> v_prod THEN NULL
                                ELSE unidades_factura END,
        unidades_stock   = CASE WHEN (v_tiene_razon AND NOT (v_viejo_null AND producto_id = v_prod AND COALESCE(unidades_factura, 1) <> 1)) THEN v_s
                                WHEN producto_id <> v_prod THEN NULL
                                ELSE unidades_stock END,
        etiqueta         = CASE WHEN v_tiene_et THEN v_et
                                WHEN producto_id <> v_prod THEN NULL
                                WHEN (v_tiene_razon AND NOT (v_viejo_null AND producto_id = v_prod AND COALESCE(unidades_factura, 1) <> 1))
                                     AND (v_f IS DISTINCT FROM unidades_factura OR v_s IS DISTINCT FROM unidades_stock) THEN NULL
                                ELSE etiqueta END,
        producto_id = v_prod,
        descripcion_original = v_orig,
        ultimo_uso = now(),
        updated_at = now()
       WHERE id = v_fila_desc;
    END IF;
    v_actualizadas := v_actualizadas + 1;
  END LOOP;

  RETURN jsonb_build_object('success', true, 'insertadas', v_insertadas, 'actualizadas', v_actualizadas);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.candidatos_escaneo(p_proveedor_id bigint)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $function$
  /* mig 292; mig 590 (#1775): la razon de cada equivalencia (unidades_factura,
     unidades_stock, etiqueta) y, para un bundle de antes, unidades_por_bulto
     cuando la factura trae una unidad que son N de stock (1:N). */
  WITH suc AS (
    SELECT public.current_sucursal_id() AS id
  ),
  eq AS (
    SELECT e.*
      FROM public.producto_equivalencias_proveedor e, suc
     WHERE e.sucursal_id = suc.id AND e.proveedor_id = p_proveedor_id
  ),
  lineas AS (
    SELECT ci.producto_id, ci.costo_unitario, c.fecha_compra, c.id AS compra_id, ci.id AS item_id,
           count(*) OVER (PARTITION BY ci.producto_id) AS veces
      FROM public.compras c
      JOIN public.compra_items ci ON ci.compra_id = c.id
      CROSS JOIN suc
     WHERE c.sucursal_id = suc.id
       AND ci.sucursal_id = suc.id
       AND c.proveedor_id = p_proveedor_id
       AND c.estado IS DISTINCT FROM 'cancelada'
  ),
  comprados AS (
    SELECT DISTINCT ON (producto_id)
           producto_id, NULLIF(costo_unitario, 0) AS ultimo_costo, fecha_compra, veces
      FROM lineas
     ORDER BY producto_id, (costo_unitario > 0) DESC, fecha_compra DESC, compra_id DESC, item_id DESC
  )
  SELECT jsonb_build_object(
    'equivalencias', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'producto_id', eq.producto_id,
               'codigo_proveedor', eq.codigo_proveedor,
               'descripcion_normalizada', eq.descripcion_normalizada,
               'descripcion_original', eq.descripcion_original,
               'unidades_factura', eq.unidades_factura,
               'unidades_stock', eq.unidades_stock,
               'etiqueta', eq.etiqueta,
               'unidades_por_bulto', CASE WHEN eq.unidades_factura = 1 THEN eq.unidades_stock END,
               'veces_usada', eq.veces_usada,
               'ultimo_uso', eq.ultimo_uso) ORDER BY eq.id)
        FROM eq), '[]'::jsonb),
    'comprados', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'producto_id', comprados.producto_id,
               'ultimo_costo_unitario', comprados.ultimo_costo,
               'ultima_fecha', comprados.fecha_compra,
               'veces_comprado', comprados.veces) ORDER BY comprados.producto_id)
        FROM comprados), '[]'::jsonb));
$function$;

-- La pantalla de equivalencias (decisión 5: admin y encargado de la sucursal activa)
CREATE FUNCTION public.guardar_equivalencia_proveedor(
  p_id bigint, p_proveedor_id bigint, p_producto_id bigint, p_codigo text, p_descripcion text,
  p_unidades_factura integer, p_unidades_stock integer, p_etiqueta text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
/* mig 590 (#1775) · alta (p_id NULL) o corrección de una equivalencia del
   proveedor desde la pantalla «Cómo factura». La razón NULL/NULL (o k:k) es 1:1.
   La tabla no tiene policies de escritura: se escribe por acá y por
   registrar_equivalencias_proveedor (el escaneo). */
DECLARE
  v_sucursal bigint := public.current_sucursal_id();
  v_cod      text;
  v_orig     text;
  v_desc     text;
  v_f        integer := p_unidades_factura;
  v_s        integer := p_unidades_stock;
  v_et       text := NULLIF(btrim(p_etiqueta), '');
  v_id       bigint;
BEGIN
  IF NOT public.es_encargado_o_admin() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Sólo admin y encargado corrigen las equivalencias de un proveedor.');
  END IF;
  IF v_sucursal IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'No hay sucursal activa.');
  END IF;
  IF p_proveedor_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM proveedores WHERE id = p_proveedor_id AND sucursal_id = v_sucursal) THEN
    RETURN jsonb_build_object('success', false, 'error', 'El proveedor no es de la sucursal activa.');
  END IF;
  IF p_producto_id IS NULL OR NOT EXISTS (
       SELECT 1 FROM productos WHERE id = p_producto_id AND sucursal_id = v_sucursal) THEN
    RETURN jsonb_build_object('success', false, 'error', 'El producto no es de la sucursal activa.');
  END IF;
  IF (v_f IS NULL) <> (v_s IS NULL) OR v_f < 1 OR v_s < 1 OR v_f > 9999 OR v_s > 9999 THEN
    RETURN jsonb_build_object('success', false, 'error',
      'La equivalencia son dos números enteros entre 1 y 9.999: cuántos de la factura son cuántos de stock.');
  END IF;
  IF v_f = v_s THEN
    v_f := NULL;
    v_s := NULL;
  END IF;
  IF length(v_et) > 30 THEN
    RETURN jsonb_build_object('success', false, 'error', 'El rótulo de la unidad de la factura tiene más de 30 letras.');
  END IF;
  IF v_f IS NULL THEN
    v_et := NULL;
  END IF;
  v_cod  := NULLIF(upper(regexp_replace(COALESCE(p_codigo, ''), '\s+', '', 'g')), '');
  v_orig := NULLIF(btrim(COALESCE(p_descripcion, '')), '');
  v_desc := public.normalizar_descripcion_proveedor(v_orig);
  IF v_desc IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Falta la descripción con que el proveedor factura el producto.');
  END IF;

  IF EXISTS (SELECT 1 FROM producto_equivalencias_proveedor
              WHERE sucursal_id = v_sucursal AND proveedor_id = p_proveedor_id
                AND id IS DISTINCT FROM p_id
                AND (descripcion_normalizada = v_desc OR (v_cod IS NOT NULL AND codigo_proveedor = v_cod))) THEN
    RETURN jsonb_build_object('success', false, 'error',
      'Ese código o esa descripción ya tienen una equivalencia de este proveedor: corregí esa.');
  END IF;

  IF p_id IS NULL THEN
    INSERT INTO producto_equivalencias_proveedor
      (sucursal_id, proveedor_id, producto_id, codigo_proveedor, descripcion_normalizada,
       descripcion_original, unidades_factura, unidades_stock, etiqueta, veces_usada, ultimo_uso, creado_por)
    VALUES (v_sucursal, p_proveedor_id, p_producto_id, v_cod, v_desc, v_orig, v_f, v_s, v_et, 0, now(), auth.uid())
    RETURNING id INTO v_id;
  ELSE
    UPDATE producto_equivalencias_proveedor
       SET producto_id = p_producto_id, codigo_proveedor = v_cod, descripcion_normalizada = v_desc,
           descripcion_original = v_orig, unidades_factura = v_f, unidades_stock = v_s, etiqueta = v_et,
           updated_at = now()
     WHERE id = p_id AND sucursal_id = v_sucursal AND proveedor_id = p_proveedor_id
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'La equivalencia no existe en este proveedor (¿la borró alguien?).');
    END IF;
  END IF;

  RETURN jsonb_build_object('success', true, 'id', v_id);
END
$fn$;

CREATE FUNCTION public.eliminar_equivalencia_proveedor(p_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
/* mig 590 (#1775) · borrar una equivalencia desde la pantalla «Cómo factura». */
DECLARE
  v_sucursal bigint := public.current_sucursal_id();
  v_id       bigint;
BEGIN
  IF NOT public.es_encargado_o_admin() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Sólo admin y encargado corrigen las equivalencias de un proveedor.');
  END IF;
  IF v_sucursal IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'No hay sucursal activa.');
  END IF;
  DELETE FROM producto_equivalencias_proveedor
   WHERE id = p_id AND sucursal_id = v_sucursal
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'La equivalencia no existe en esta sucursal.');
  END IF;
  RETURN jsonb_build_object('success', true);
END
$fn$;

REVOKE ALL ON FUNCTION public.guardar_equivalencia_proveedor(bigint, bigint, bigint, text, text, integer, integer, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.eliminar_equivalencia_proveedor(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.guardar_equivalencia_proveedor(bigint, bigint, bigint, text, text, integer, integer, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.eliminar_equivalencia_proveedor(bigint) TO authenticated;

-- ---------------------------------------------------------------------------
-- Poscondición: los cuerpos parchados son los del repo y no cambiaron fuera de
-- sus tramos; los permisos, el definer y el search_path son los de antes.
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  v_src text;
  r     record;
  t     record;
  x     record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.registrar_compra_completa(bigint,character varying,character varying,date,numeric,numeric,numeric,numeric,character varying,text,uuid,jsonb,character varying,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,text)',
     '3c30b8b8f6fb6135ee6c5704a85eb82a', 'd99e17c3fcde2bfafe139b01ce948e38',
     '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}', true),
    ('public.actualizar_compra_items(bigint,jsonb,numeric,numeric,numeric,uuid,numeric,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,bigint[],jsonb)',
     '33a8a32268053d3d3e526302121b2edb', 'f817624eacbd81d4731cbcb6b6ac6652',
     '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}', true),
    ('public.registrar_nota_credito(bigint,character varying,text,numeric,numeric,numeric,uuid,jsonb,numeric)',
     '0f3ea65e9bbfeca0995a9aedafcba820', '3f41185b2432115a5ec78aed46ea4bdf',
     '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}', true),
    ('public.cambiar_proveedor_compra(bigint,uuid,bigint,character varying,text)',
     '4e0c8b7de7850a95d8cf28cf29093c28', '71e26b52a2f80f7937de28f8d27a0e5e',
     '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}', true)
  ) AS v(fn, h, h_antes, acl, def) LOOP
    SELECT prosrc, md5(prosrc) AS h, proacl::text AS a, prosecdef AS def, proconfig::text AS cfg INTO x
      FROM pg_proc WHERE oid = r.fn::regprocedure;
    IF x.h IS DISTINCT FROM r.h OR x.a IS DISTINCT FROM r.acl OR x.def IS DISTINCT FROM r.def
       OR x.cfg IS DISTINCT FROM '{"search_path=public, pg_temp"}' THEN
      RAISE EXCEPTION 'mig 590 · % no quedó como en el repo (md5 %, acl %, definer %, config %)', r.fn, x.h, x.a, x.def, x.cfg;
    END IF;
    v_src := x.prosrc;
    FOR t IN SELECT * FROM m590_tramos WHERE fn = r.fn ORDER BY ord DESC LOOP
      IF (length(v_src) - length(replace(v_src, t.nuevo, ''))) / length(t.nuevo) <> 1 THEN
        RAISE EXCEPTION 'mig 590 · % (%): el tramo nuevo no aparece una vez', r.fn, t.que;
      END IF;
      v_src := replace(v_src, t.nuevo, t.ancla);
    END LOOP;
    IF md5(v_src) IS DISTINCT FROM r.h_antes THEN
      RAISE EXCEPTION 'mig 590 · % cambió fuera de sus tramos (md5 sin el parche %)', r.fn, md5(v_src);
    END IF;
  END LOOP;

  -- las dos reemplazadas enteras conservan sus permisos y su definer
  IF (SELECT proacl::text FROM pg_proc WHERE oid = 'public.registrar_equivalencias_proveedor(bigint,jsonb)'::regprocedure)
       IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}'
     OR NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.registrar_equivalencias_proveedor(bigint,jsonb)'::regprocedure)
     OR (SELECT proacl::text FROM pg_proc WHERE oid = 'public.candidatos_escaneo(bigint)'::regprocedure)
       IS DISTINCT FROM '{postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres}' THEN
    RAISE EXCEPTION 'mig 590 · las equivalencias no conservaron sus permisos';
  END IF;
  -- las nuevas: la conversión sólo de server; las de la pantalla, de authenticated sin anon
  IF has_function_privilege('authenticated', 'public._compra_convertir_renglones(jsonb,bigint)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.guardar_equivalencia_proveedor(bigint,bigint,bigint,text,text,integer,integer,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.eliminar_equivalencia_proveedor(bigint)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.guardar_equivalencia_proveedor(bigint,bigint,bigint,text,text,integer,integer,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'mig 590 · los permisos de las funciones nuevas no son los esperados';
  END IF;
END
$post$;

COMMIT;
