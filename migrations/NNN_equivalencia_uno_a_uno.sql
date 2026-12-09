-- =========================================================================
-- NNN · LA EQUIVALENCIA DEL PROVEEDOR DISTINGUE EL 1:1 DEL «SIN DATO» (#1786)
--
-- Hasta acá, en producto_equivalencias_proveedor la razón en NULL quería decir dos
-- cosas: «este proveedor lo factura 1:1» y «nunca se dijo». El escaneo aprende
-- equivalencias sin razón, así que el front de #1785 (H1) lee un NULL como «sin
-- opinión» y manda la ficha del producto (productos.compra_unidades_*). El costo:
-- con una ficha de 1 caja = 12 u., un proveedor que factura por unidad no se podía
-- dejar guardado.
--
-- 1 · LA FORMA: el 1:1 explícito se guarda como 1 y 1; NULL queda «sin dato». Se
--     eligió sobre una marca aparte porque no suma columna ni un estado más que
--     cuidar (una marca con una razón 1:12 no significa nada), y porque el CHECK
--     sigue diciendo todo: NULL las dos, o dos enteros de 1 a 9.999 distintos, o
--     1 y 1. Un k:k que llegue (4 y 4) se guarda 1 y 1, sin rótulo. La tabla está
--     vacía en prod: no hay filas que convertir.
--
-- 2 · registrar_equivalencias_proveedor (el escaneo y «Recordar para este
--     proveedor»). Desde la 590 todo front manda las claves de la razón SÓLO si la
--     persona la confirmó (OrigenEscaneo.razon, la casilla marcada), y null las dos
--     quería decir «confirmó 1:1». Ahora eso se guarda 1 y 1, que es lo que esa
--     persona dijo; el front nuevo manda directamente 1 y 1. Sin las claves la
--     razón no se toca (una equivalencia nueva nace sin dato): el escaneo sigue
--     aprendiendo «sin dato» cuando nadie confirmó nada. La clave vieja de un PWA
--     anterior a la 590: unidades_por_bulto entera > 1 es 1:N; 1 es 1:1; null es
--     ambigua (también es lo que mostraba para una razón que no sabía escribir), y
--     ahora deja la razón como estaba, sea cual sea (antes borraba un 1:1 guardado).
--
-- 3 · guardar_equivalencia_proveedor («Cómo factura») suma p_sin_razon boolean
--     DEFAULT NULL, así que se dropea la firma de 8 parámetros (dos sobrecargas con
--     rangos superpuestos dan PGRST203). Un PWA viejo llama con los 8 por nombre y
--     PostgREST resuelve la nueva con el default:
--       - números: la razón (k:k → 1 y 1), como el front nuevo;
--       - null las dos y p_sin_razon true (el front nuevo): sin dato;
--       - null las dos y p_sin_razon NULL (un PWA viejo, que muestra 1 y 1 en rojo y
--         obliga a vaciarlos): conserva el 1 y 1 si la fila ya lo tenía con el mismo
--         producto; si no, sin dato. Así un PWA viejo no convierte en «sin dato» un
--         1:1 guardado, ni inventa un 1:1 sobre una fila sin dato (que llevaría las
--         compras a 1:1 contra una ficha de 1 caja = 12 u.).
--       - null las dos y p_sin_razon false: se rechaza (falta la razón).
--
-- 4 · candidatos_escaneo devuelve la razón como está (1 y 1 incluido; el front nuevo
--     lo lee como «el proveedor dice 1:1» y uno de antes, como sin razón: manda la
--     ficha, como hoy). unidades_por_bulto, para un bundle anterior a la 590, sólo
--     para 1:N con N > 1.
--
-- Reemplaza enteras registrar_equivalencias_proveedor y candidatos_escaneo (premisa
-- de md5 sobre los cuerpos vivos, ledger en la 591); dropea y crea
-- guardar_equivalencia_proveedor. Cambia el CHECK producto_equivalencias_razon.
-- Ensayo: scripts/test-equivalencia-uno-a-uno-1786.sql. Se aplica en LF.
--
-- Revertir: volver el CHECK al de la 590 (antes, UPDATE ... SET unidades_factura =
-- NULL, unidades_stock = NULL WHERE unidades_factura = unidades_stock), las dos
-- reemplazadas a los cuerpos de la 590, y dropear la de 9 parámetros y crear la de 8
-- de la 590 con sus permisos.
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
-- Premisas: los cuerpos vivos (ledger en la 591)
-- ---------------------------------------------------------------------------
DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.registrar_equivalencias_proveedor(bigint,jsonb)', '7640ac8d15b677484e73b4c5243da0fd'),
    ('public.candidatos_escaneo(bigint)', 'e76133c5f59c4bca4e80241ed92c8255'),
    ('public.guardar_equivalencia_proveedor(bigint,bigint,bigint,text,text,integer,integer,text)', '5a9633c3d4142fb1fec7309df4c4b3e2')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
  IF to_regprocedure('public.guardar_equivalencia_proveedor(bigint,bigint,bigint,text,text,integer,integer,text,boolean)') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · ya hay una guardar_equivalencia_proveedor de 9 parámetros: revisar';
  END IF;
  IF (SELECT pg_get_constraintdef(oid) FROM pg_constraint
       WHERE conrelid = 'public.producto_equivalencias_proveedor'::regclass AND conname = 'producto_equivalencias_razon')
     IS DISTINCT FROM 'CHECK ((((unidades_factura IS NULL) AND (unidades_stock IS NULL)) OR (((unidades_factura >= 1) AND (unidades_factura <= 9999)) AND ((unidades_stock >= 1) AND (unidades_stock <= 9999)) AND (unidades_factura <> unidades_stock))))' THEN
    RAISE EXCEPTION 'mig NNN · el CHECK producto_equivalencias_razon no es el de la 590: revisar';
  END IF;
END
$premisas$;

-- =========================================================================
-- 1 · El CHECK: NULL las dos (sin dato), una razón de dos enteros distintos, o 1 y 1
-- =========================================================================
ALTER TABLE public.producto_equivalencias_proveedor DROP CONSTRAINT producto_equivalencias_razon;
ALTER TABLE public.producto_equivalencias_proveedor
  ADD CONSTRAINT producto_equivalencias_razon CHECK (
    (unidades_factura IS NULL AND unidades_stock IS NULL)
    OR (unidades_factura BETWEEN 1 AND 9999 AND unidades_stock BETWEEN 1 AND 9999
        AND (unidades_factura <> unidades_stock OR (unidades_factura = 1 AND unidades_stock = 1))));

COMMENT ON COLUMN public.producto_equivalencias_proveedor.unidades_factura IS
  'mig 590 (#1775) y NNN (#1786): «unidades_factura de la factura de este proveedor son unidades_stock de nuestro stock». 1 y 1 = el proveedor lo factura 1:1 (pisa a la ficha). NULL las dos = sin dato: manda la ficha del producto.';

-- =========================================================================
-- 2 · El escaneo y «Recordar para este proveedor»
-- =========================================================================
CREATE OR REPLACE FUNCTION public.registrar_equivalencias_proveedor(p_proveedor_id bigint, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $fn$
/* mig 292 · el escaner aprende del proveedor; mig 590 (#1775) · la razon de dos
   enteros (unidades_factura de la factura son unidades_stock de stock); mig NNN
   (#1786) · el 1:1 confirmado se guarda 1 y 1, y NULL es «sin dato». Una linea trae
   unidades_factura y unidades_stock (null las dos = 1:1 confirmado, como lo manda un
   front de la 590), o (un PWA de antes de la 590) unidades_por_bulto entera. Sin
   ninguna de las claves, la razon que ya tenia no se toca, y una equivalencia nueva
   nace sin dato. Y el rol se lee con activo (#1474). */
DECLARE
  v_sucursal    bigint := public.current_sucursal_id();
  v_item        jsonb;
  v_ord         bigint;
  v_prod        bigint;
  v_cod         text;
  v_orig        text;
  v_desc        text;
  v_tiene_razon boolean;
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

    -- La razón: la nueva (dos enteros; null las dos = 1:1 confirmado) o la vieja
    -- (unidades_por_bulto). Sin claves, no se toca; y una sola clave en null tampoco: el 1:1
    -- se dice con las dos.
    v_tiene_razon := false;
    v_f := NULL;
    v_s := NULL;
    IF v_item ? 'unidades_factura' OR v_item ? 'unidades_stock' THEN
      v_tiene_razon := true;
      IF COALESCE(jsonb_typeof(v_item->'unidades_factura'), 'null') <> 'null'
         OR COALESCE(jsonb_typeof(v_item->'unidades_stock'), 'null') <> 'null' THEN
        IF COALESCE(v_item->>'unidades_factura', '') !~ '^[0-9]{1,4}$' OR COALESCE(v_item->>'unidades_stock', '') !~ '^[0-9]{1,4}$'
           OR (v_item->>'unidades_factura')::integer < 1 OR (v_item->>'unidades_stock')::integer < 1 THEN
          RAISE EXCEPTION 'La línea en la posición % tiene una equivalencia que no son dos enteros entre 1 y 9999.', v_ord - 1
            USING ERRCODE = '22023';
        END IF;
        v_f := (v_item->>'unidades_factura')::integer;
        v_s := (v_item->>'unidades_stock')::integer;
      ELSIF v_item ? 'unidades_factura' AND v_item ? 'unidades_stock' THEN
        v_f := 1;   -- null las dos: la persona confirmó 1:1
        v_s := 1;
      ELSE
        v_tiene_razon := false;
      END IF;
    ELSIF v_item ? 'unidades_por_bulto' AND jsonb_typeof(v_item->'unidades_por_bulto') <> 'null' THEN
      -- Un PWA de antes de la 590: entera es 1:N (1 es 1:1). Una con decimales (la 292 la
      -- aceptaba) no es una razón de enteros: no se rechaza el escaneo por eso, la razón que
      -- había queda como estaba.
      IF jsonb_typeof(v_item->'unidades_por_bulto') = 'number'
         AND (v_item->>'unidades_por_bulto') ~ '^[0-9]{1,4}(\.0+)?$'
         AND (v_item->>'unidades_por_bulto')::numeric >= 1 THEN
        v_tiene_razon := true;
        v_f := 1;
        v_s := (v_item->>'unidades_por_bulto')::numeric::integer;
      END IF;
    END IF;
    -- unidades_por_bulto null (un PWA de antes de la 590) es ambigua: también es lo que mostraba
    -- para una razón que no sabía escribir (12:1, 2:3). No toca la razón.
    IF v_f IS NOT NULL AND v_f = v_s THEN   -- k:k es 1:1, sin rótulo
      v_f := 1;
      v_s := 1;
      v_et := NULL;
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
      VALUES (v_sucursal, p_proveedor_id, v_prod, v_cod, v_desc, v_orig, v_f, v_s,
              CASE WHEN v_f IS NULL OR v_f = v_s THEN NULL ELSE v_et END, 1, now(), auth.uid())
      ON CONFLICT DO NOTHING;
      IF FOUND THEN v_insertadas := v_insertadas + 1; END IF;
      CONTINUE;
    END IF;

    v_fila := COALESCE(v_fila_cod, v_fila_desc);
    UPDATE public.producto_equivalencias_proveedor SET
      unidades_factura = CASE WHEN v_tiene_razon THEN v_f
                              WHEN producto_id <> v_prod THEN NULL
                              ELSE unidades_factura END,
      unidades_stock   = CASE WHEN v_tiene_razon THEN v_s
                              WHEN producto_id <> v_prod THEN NULL
                              ELSE unidades_stock END,
      etiqueta         = CASE WHEN v_tiene_razon AND v_f = v_s THEN NULL
                              -- Un rótulo sin razón sólo va a una fila del mismo producto que tiene una.
                              WHEN v_tiene_et AND (v_tiene_razon OR (producto_id = v_prod AND unidades_factura <> unidades_stock))
                                THEN v_et
                              WHEN producto_id <> v_prod THEN NULL
                              WHEN v_tiene_razon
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
        unidades_factura = CASE WHEN v_tiene_razon THEN v_f
                                WHEN producto_id <> v_prod THEN NULL
                                ELSE unidades_factura END,
        unidades_stock   = CASE WHEN v_tiene_razon THEN v_s
                                WHEN producto_id <> v_prod THEN NULL
                                ELSE unidades_stock END,
        etiqueta         = CASE WHEN v_tiene_razon AND v_f = v_s THEN NULL
                                WHEN v_tiene_et AND (v_tiene_razon OR (producto_id = v_prod AND unidades_factura <> unidades_stock))
                                  THEN v_et
                                WHEN producto_id <> v_prod THEN NULL
                                WHEN v_tiene_razon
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

-- =========================================================================
-- 3 · Los candidatos del escaneo
-- =========================================================================
CREATE OR REPLACE FUNCTION public.candidatos_escaneo(p_proveedor_id bigint)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $function$
  /* mig 292; mig 590 (#1775): la razon de cada equivalencia (unidades_factura,
     unidades_stock, etiqueta) y, para un bundle de antes, unidades_por_bulto
     cuando la factura trae una unidad que son N de stock (1:N). mig NNN (#1786):
     1 y 1 = el proveedor lo factura 1:1; null las dos = sin dato. */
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
               'unidades_por_bulto', CASE WHEN eq.unidades_factura = 1 AND eq.unidades_stock > 1 THEN eq.unidades_stock END,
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

-- =========================================================================
-- 4 · «Cómo factura»: la firma suma p_sin_razon
-- =========================================================================
DROP FUNCTION public.guardar_equivalencia_proveedor(bigint, bigint, bigint, text, text, integer, integer, text);

CREATE FUNCTION public.guardar_equivalencia_proveedor(
  p_id bigint, p_proveedor_id bigint, p_producto_id bigint, p_codigo text, p_descripcion text,
  p_unidades_factura integer, p_unidades_stock integer, p_etiqueta text, p_sin_razon boolean DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
/* mig 590 (#1775) · alta (p_id NULL) o corrección de una equivalencia del
   proveedor desde la pantalla «Cómo factura». La tabla no tiene policies de
   escritura: se escribe por acá y por registrar_equivalencias_proveedor (el escaneo).
   mig NNN (#1786) · la razón: dos enteros (k:k se guarda 1 y 1, el proveedor lo
   factura 1:1); null las dos con p_sin_razon = true, sin dato (manda la ficha). Un
   PWA viejo no manda p_sin_razon: con null las dos conserva el 1 y 1 que la fila ya
   tenía con el mismo producto (lo mostraba en rojo y obligaba a vaciarlo) y, si no,
   queda sin dato, como hasta acá. */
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
  IF p_sin_razon AND v_f IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'Sin dato no lleva razón: vaciá los dos números.');
  END IF;
  IF p_sin_razon IS FALSE AND v_f IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error',
      'Falta la razón: cuántos de la factura son cuántos de stock (1 y 1 si factura de a uno).');
  END IF;
  IF length(v_et) > 30 THEN
    RETURN jsonb_build_object('success', false, 'error', 'El rótulo de la unidad de la factura tiene más de 30 letras.');
  END IF;
  IF v_f IS NOT NULL AND v_f = v_s THEN   -- k:k es 1:1
    v_f := 1;
    v_s := 1;
  END IF;
  IF v_f IS NULL AND p_sin_razon IS NULL AND p_id IS NOT NULL THEN
    -- Un PWA viejo: no convierte en «sin dato» el 1:1 que la fila ya tenía.
    SELECT e.unidades_factura, e.unidades_stock INTO v_f, v_s
      FROM producto_equivalencias_proveedor e
     WHERE e.id = p_id AND e.sucursal_id = v_sucursal AND e.proveedor_id = p_proveedor_id
       AND e.producto_id = p_producto_id AND e.unidades_factura = 1 AND e.unidades_stock = 1;
  END IF;
  IF v_f IS NULL OR v_f = v_s THEN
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

REVOKE ALL ON FUNCTION public.guardar_equivalencia_proveedor(bigint, bigint, bigint, text, text, integer, integer, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.guardar_equivalencia_proveedor(bigint, bigint, bigint, text, text, integer, integer, text, boolean) TO authenticated;

-- ---------------------------------------------------------------------------
-- Poscondición: los cuerpos son los del repo, con sus permisos, su definer y su
-- search_path; ninguna otra guardar_equivalencia_proveedor
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  r record;
  x record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.registrar_equivalencias_proveedor(bigint,jsonb)', '65f92ca93899849d69028190234b6bf7', true),
    ('public.candidatos_escaneo(bigint)', 'f1d1b5105c138461cf7996e8bfa51b78', false),
    ('public.guardar_equivalencia_proveedor(bigint,bigint,bigint,text,text,integer,integer,text,boolean)', '114a1dfe3e21d2a6d34beba035c8a29c', true)
  ) AS v(fn, h, def) LOOP
    SELECT md5(prosrc) AS h, prosecdef AS def, proconfig::text AS cfg INTO x
      FROM pg_proc WHERE oid = r.fn::regprocedure;
    IF x.h IS DISTINCT FROM r.h OR x.def IS DISTINCT FROM r.def
       OR x.cfg IS DISTINCT FROM '{"search_path=public, pg_temp"}' THEN
      RAISE EXCEPTION 'mig NNN · % no quedó como en el repo (md5 %, definer %, config %)', r.fn, x.h, x.def, x.cfg;
    END IF;
    IF has_function_privilege('anon', r.fn, 'EXECUTE') OR NOT has_function_privilege('authenticated', r.fn, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig NNN · % no tiene los permisos esperados (anon no, authenticated sí)', r.fn;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_proc WHERE proname = 'guardar_equivalencia_proveedor'
        AND pronamespace = 'public'::regnamespace) <> 1 THEN
    RAISE EXCEPTION 'mig NNN · quedó más de una guardar_equivalencia_proveedor (PGRST203)';
  END IF;
  IF EXISTS (SELECT 1 FROM public.producto_equivalencias_proveedor
              WHERE unidades_factura = unidades_stock AND unidades_factura <> 1) THEN
    RAISE EXCEPTION 'mig NNN · hay una equivalencia k:k distinta de 1 y 1';
  END IF;
END
$post$;

COMMIT;
