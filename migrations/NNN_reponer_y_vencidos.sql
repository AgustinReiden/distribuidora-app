-- =========================================================================
-- NNN · QUÉ REPONER, Y LO VENCIDO A LA VISTA (auditoría 2026-12, tercera tanda: «Reponer y conteos»)
--
-- Ensayos: scripts/test-para-reponer.sql y scripts/test-vencidos-a-la-vista.sql (fallan sin esta
-- migración). Se aplica en LF. El orden con la app da igual: la app nueva sin esto se ve como antes, y la
-- de antes ignora lo que suma hojas_de_ruta_deposito. No escribe nada ni cambia ninguna regla: ni cuándo
-- un stock está «bajo» (stockBajo, el bot), ni qué lote sale primero.
--
--   1. productos_para_reponer(): de cada producto activo de la sucursal, lo vendido en los últimos 30
--      días, su proveedor y cuánto hay en las otras sucursales. Admin y encargado, sin costos. La lista
--      de lo que falta la arma la app (src/utils/paraReponer.ts).
--   2. vencidos_para_vender(): cuántas unidades vencidas hay de cada producto y desde cuándo, para quien
--      vende. Los lotes enteros siguen siendo de admin, encargado y depósito.
--   3. hojas_de_ruta_deposito: cada renglón suma `vencidas`, las que van a estar vencidas el día del camión.
--   4. vencidos_de_pedidos(ids, fecha): lo mismo para quien arma la ruta, por pedido.
--
-- Vencida es la que venció ANTES del día (argentino): la que vence hoy todavía se vende. Lo que lleva cada
-- pedido sale de su huella (pedido_item_lotes); la mercadería sin vencimiento cargado no figura.
--
-- Revertir: volver hojas_de_ruta_deposito a su cuerpo de antes (md5 16cf8fd1…; no es el del archivo 306, que
-- cambió después: guardarlo antes de aplicar) y dropear las otras tres.
-- =========================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $premisas$
DECLARE
  v text;
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
  SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.hojas_de_ruta_deposito(date)');
  IF v IS DISTINCT FROM '16cf8fd128ece4d7fa8f66881c45812f' THEN
    RAISE EXCEPTION 'mig NNN · hojas_de_ruta_deposito cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', v;
  END IF;
END
$premisas$;

-- -------------------------------------------------------------------------
-- 1 · Qué se vende, de quién se compra y cuánto hay en la otra sucursal
-- -------------------------------------------------------------------------
CREATE FUNCTION public.productos_para_reponer()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal_id bigint := current_sucursal_id();
  v_hoy         date := _tablero_hoy();
  v_dias        constant integer := 30;
  v_productos   jsonb;
BEGIN
  IF NOT es_encargado_o_admin() OR v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'Solo un administrador o un encargado puede ver qué reponer' USING ERRCODE = '42501';
  END IF;

  WITH activos AS MATERIALIZED (
    SELECT p.id, p.proveedor_id,
           NULLIF(upper(btrim(p.codigo)), '') AS codigo,
           upper(regexp_replace(btrim(p.nombre), '\s+', ' ', 'g')) AS nombre
      FROM productos p
     WHERE p.sucursal_id = v_sucursal_id AND p.activo
  ),
  -- La venta de siempre: entregada, por la fecha del pedido, sin canjes ni consumo interno, y menos lo
  -- que volvió con una nota de crédito. Sin los regalos.
  ventas AS (
    SELECT x.producto_id, SUM(x.q) AS vendido
      FROM (SELECT i.producto_id, i.cantidad AS q
              FROM pedidos pe
              JOIN pedido_items i ON i.pedido_id = pe.id
             WHERE pe.sucursal_id = v_sucursal_id
               AND pe.estado = 'entregado' AND pe.canal <> 'cambio' AND pe.tipo_factura IS DISTINCT FROM 'VB'
               AND pe.fecha BETWEEN v_hoy - (v_dias - 1) AND v_hoy
               AND NOT COALESCE(i.es_bonificacion, false)
            UNION ALL
            SELECT n.producto_id, -n.cantidad_mercaderia
              FROM _ventas_nc(ARRAY[v_sucursal_id], v_hoy - (v_dias - 1), v_hoy) n) x
     GROUP BY x.producto_id
  ),
  -- El de la ficha; sin él, el de la última compra que no se anuló.
  ultima AS (
    SELECT DISTINCT ON (ci.producto_id) ci.producto_id, COALESCE(cp.nombre, c.proveedor_nombre) AS nombre
      FROM activos a
      JOIN compra_items ci ON ci.producto_id = a.id
      JOIN compras c ON c.id = ci.compra_id AND c.estado <> 'cancelada'
      LEFT JOIN proveedores cp ON cp.id = c.proveedor_id
     WHERE a.proveedor_id IS NULL
     ORDER BY ci.producto_id, c.fecha_compra DESC, c.created_at DESC, c.id DESC
  ),
  proveedor AS (
    SELECT a.id, COALESCE(pv.nombre, ult.nombre) AS nombre
      FROM activos a
      LEFT JOIN proveedores pv ON pv.id = a.proveedor_id
      LEFT JOIN ultima ult ON ult.producto_id = a.id
  ),
  -- El mismo producto en otra sucursal es otra fila: se reconoce por el código y, si allá no está ese
  -- código, por el nombre. Con dos del mismo nombre, acá o allá, no se sabe cuál es: no se dice nada.
  afuera AS MATERIALIZED (
    SELECT o.sucursal_id, su.nombre::text AS sucursal, o.stock,
           NULLIF(upper(btrim(o.codigo)), '') AS codigo,
           upper(regexp_replace(btrim(o.nombre), '\s+', ' ', 'g')) AS nombre
      FROM productos o
      JOIN sucursales su ON su.id = o.sucursal_id AND su.activa
     WHERE o.sucursal_id <> v_sucursal_id AND o.activo
  ),
  por_codigo AS (
    SELECT a.id, f.sucursal_id, f.sucursal, f.stock
      FROM activos a JOIN afuera f ON f.codigo = a.codigo
  ),
  -- `count(*) < 2` y no `= 1`: con `= 1` el planner espera una fila y compara todos contra todos.
  por_nombre AS (
    SELECT a.id, f.sucursal_id, f.sucursal, f.stock
      FROM (SELECT min(x.id) AS id, x.nombre FROM activos x GROUP BY x.nombre HAVING count(*) < 2) a
      JOIN (SELECT x.nombre, x.sucursal_id, min(x.sucursal) AS sucursal, min(x.stock) AS stock
              FROM afuera x GROUP BY x.nombre, x.sucursal_id HAVING count(*) < 2) f ON f.nombre = a.nombre
     WHERE NOT EXISTS (SELECT 1 FROM por_codigo c WHERE c.id = a.id AND c.sucursal_id = f.sucursal_id)
  ),
  otras AS (
    SELECT o.id, jsonb_agg(jsonb_build_object('sucursal_id', o.sucursal_id, 'sucursal', o.sucursal, 'stock', o.stock)
                           ORDER BY o.sucursal_id) AS j
      FROM (SELECT * FROM por_codigo UNION ALL SELECT * FROM por_nombre) o
     GROUP BY o.id
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'producto_id', a.id,
           'vendido',     GREATEST(COALESCE(v.vendido, 0), 0),
           'proveedor',   pr.nombre,
           'otras',       COALESCE(o.j, '[]'::jsonb)) ORDER BY a.id), '[]'::jsonb)
    INTO v_productos
    FROM activos a
    LEFT JOIN ventas v ON v.producto_id = a.id
    LEFT JOIN proveedor pr ON pr.id = a.id
    LEFT JOIN otras o ON o.id = a.id;

  RETURN jsonb_build_object('dias', v_dias, 'productos', v_productos);
END;
$function$;

-- -------------------------------------------------------------------------
-- 2 · Lo vencido que hay, para quien vende
-- -------------------------------------------------------------------------
CREATE FUNCTION public.vencidos_para_vender()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal_id bigint := current_sucursal_id();
BEGIN
  -- es_preventista() es también el admin, el encargado y quien tiene el rol de más.
  IF NOT es_preventista() OR v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('producto_id', x.producto_id, 'vencidas', x.vencidas, 'desde', x.desde)
                     ORDER BY x.producto_id)
      FROM (SELECT l.producto_id, SUM(l.cantidad_restante) AS vencidas, min(l.fecha_vencimiento) AS desde
              FROM producto_lotes l
             WHERE l.sucursal_id = v_sucursal_id AND l.cantidad_restante > 0
               AND l.fecha_vencimiento < _tablero_hoy()
             GROUP BY l.producto_id) x
  ), '[]'::jsonb);
END;
$function$;

-- -------------------------------------------------------------------------
-- 3 · Lo vencido que lleva cada pedido, para quien arma la ruta
-- -------------------------------------------------------------------------
-- p_fecha: el día de la ruta. Con lo que vence hoy y un camión de pasado mañana, cuenta.
CREATE FUNCTION public.vencidos_de_pedidos(p_pedido_ids bigint[], p_fecha date DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal_id bigint := current_sucursal_id();
  v_dia         date := GREATEST(_tablero_hoy(), p_fecha);
BEGIN
  IF v_sucursal_id IS NULL
     OR NOT (es_encargado_o_admin()
             OR EXISTS (SELECT 1 FROM perfiles pd
                         WHERE pd.id = auth.uid() AND pd.rol = 'deposito' AND COALESCE(pd.activo, true))) THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(jsonb_build_object('pedido_id', x.pedido_id, 'producto_id', x.producto_id,
                                        'producto', x.producto, 'vencidas', x.vencidas)
                     ORDER BY x.pedido_id, x.producto, x.producto_id)
      FROM (SELECT i.pedido_id, i.producto_id, pr.nombre::text AS producto, SUM(h.cantidad) AS vencidas
              FROM pedidos pe
              JOIN pedido_items i ON i.pedido_id = pe.id
              JOIN pedido_item_lotes h ON h.pedido_item_id = i.id
              JOIN producto_lotes l ON l.id = h.lote_id
              JOIN productos pr ON pr.id = i.producto_id
             WHERE pe.id = ANY(p_pedido_ids) AND pe.sucursal_id = v_sucursal_id
               AND pe.estado IN ('pendiente', 'en_preparacion', 'asignado')
               AND l.fecha_vencimiento < v_dia
             GROUP BY i.pedido_id, i.producto_id, pr.nombre) x
  ), '[]'::jsonb);
END;
$function$;

REVOKE ALL ON FUNCTION public.productos_para_reponer() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.vencidos_para_vender() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.vencidos_de_pedidos(bigint[], date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.productos_para_reponer() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.vencidos_para_vender() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.vencidos_de_pedidos(bigint[], date) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 4 · Las hojas de ruta de depósito: el cuerpo de la 306 con lo marcado «mig NNN»
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.hojas_de_ruta_deposito(p_fecha date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal bigint;
  v_hoy      date := (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;
  v_fecha    date;
  v_rutas    jsonb;
  v_sin_ruta jsonb;
  v_subrubros jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'No autenticado' USING ERRCODE = '42501';
  END IF;

  IF NOT (
    public.es_encargado_o_admin()
    OR EXISTS (SELECT 1 FROM public.perfiles
                WHERE perfiles.id = auth.uid() AND perfiles.rol = 'deposito')
  ) THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;

  v_sucursal := public.current_sucursal_id();
  IF v_sucursal IS NULL THEN
    RAISE EXCEPTION 'Sin sucursal activa' USING ERRCODE = '42501';
  END IF;

  v_fecha := COALESCE(
    p_fecha,
    (SELECT v_hoy + 1 WHERE EXISTS (SELECT 1 FROM public.recorridos r
      WHERE r.sucursal_id = v_sucursal AND r.estado <> 'cancelado' AND r.fecha = v_hoy + 1)),
    (SELECT v_hoy WHERE EXISTS (SELECT 1 FROM public.recorridos r
      WHERE r.sucursal_id = v_sucursal AND r.estado <> 'cancelado' AND r.fecha = v_hoy)),
    (SELECT min(r.fecha) FROM public.recorridos r
      WHERE r.sucursal_id = v_sucursal AND r.estado <> 'cancelado' AND r.fecha > v_hoy),
    v_hoy
  );

  WITH
  rutas AS (
    SELECT r.id, r.estado, r.transportista_id, r.created_at
      FROM public.recorridos r
     WHERE r.sucursal_id = v_sucursal
       AND r.fecha = v_fecha
       AND r.estado <> 'cancelado'
  ),
  paradas AS (
    SELECT rp.recorrido_id, rp.orden_entrega, rp.pedido_id, rp.estado_entrega
      FROM public.recorrido_pedidos rp
      JOIN rutas ON rutas.id = rp.recorrido_id
  ),
  sin_ruta AS (
    -- El estado alcanza, y un no entregado tiene que volver acá (mig 243).
    SELECT p.id AS pedido_id
      FROM public.pedidos p
     WHERE p.sucursal_id = v_sucursal
       AND p.estado IN ('pendiente', 'en_preparacion')
  ),
  pedidos_json AS (
    SELECT p.id,
           p.created_at,
           jsonb_build_object(
             'id', p.id,
             'estado', p.estado,
             'canal', p.canal,
             'fecha', p.fecha,
             'fecha_entrega_programada', p.fecha_entrega_programada,
             'created_at', p.created_at,
             'notas', p.notas,
             'cliente', (
               SELECT jsonb_build_object(
                        'id', c.id,
                        'nombre_fantasia', c.nombre_fantasia,
                        'razon_social', c.razon_social,
                        'direccion', c.direccion,
                        'aclaracion_direccion', c.aclaracion_direccion,
                        'telefono', c.telefono,
                        'zona', (SELECT z.nombre FROM public.zonas z WHERE z.id = c.zona_id),
                        'horarios_atencion', c.horarios_atencion)
                 FROM public.clientes c WHERE c.id = p.cliente_id),
             'items', COALESCE((
               SELECT jsonb_agg(jsonb_build_object(
                        'id', pi.id,
                        'producto_id', pi.producto_id,
                        'cantidad', pi.cantidad,
                        -- mig NNN · De esas, las que van a estar vencidas el día del camión: en una hoja de
                        -- otro día, lo ya entregado se mira al día en que salió, y lo que sigue acá, a hoy.
                        -- Lo que no tiene ruta, al día en que se programó.
                        'vencidas', COALESCE((
                          SELECT SUM(h.cantidad)
                            FROM public.pedido_item_lotes h
                            JOIN public.producto_lotes l ON l.id = h.lote_id
                           WHERE h.pedido_item_id = pi.id
                             AND l.fecha_vencimiento < CASE
                                   WHEN p.estado = 'entregado' THEN v_fecha
                                   WHEN p.estado IN ('pendiente', 'en_preparacion') THEN GREATEST(v_hoy, p.fecha_entrega_programada)
                                   ELSE GREATEST(v_hoy, v_fecha) END), 0),
                        'es_bonificacion', pi.es_bonificacion,
                        'descripcion_regalo', pi.descripcion_regalo,
                        'unidades_por_bloque_al_crear', pi.unidades_por_bloque_al_crear,
                        'producto', jsonb_build_object(
                          'id', pr.id,
                          'nombre', pr.nombre,
                          'codigo', pr.codigo,
                          'categoria', pr.categoria,
                          'subcategoria_id', pr.subcategoria_id,
                          'unidades_de_venta_por_fardo', pr.unidades_de_venta_por_fardo,
                          'etiqueta_bulto', pr.etiqueta_bulto),
                        'promocion', CASE WHEN pm.id IS NULL THEN NULL ELSE jsonb_build_object(
                          'unidades_por_bloque', pm.unidades_por_bloque,
                          'regalo_mueve_stock', public._regalo_modo_del_pedido(pi.pedido_id, pi.promocion_id, pi.sucursal_id)) END
                      ) ORDER BY pi.id)
                 FROM public.pedido_items pi
                 LEFT JOIN public.productos pr ON pr.id = pi.producto_id
                 LEFT JOIN public.promociones pm ON pm.id = pi.promocion_id
                WHERE pi.pedido_id = p.id), '[]'::jsonb),
             'cambio', (
               SELECT jsonb_build_object(
                        'producto_devuelto_nombre', rc.producto_devuelto_nombre,
                        'cantidad_devuelta', rc.cantidad_devuelta,
                        'producto_entregado_id', rc.producto_entregado_id,
                        'producto_entregado_nombre', rc.producto_entregado_nombre,
                        'producto_entregado_categoria', pe.categoria,
                        'producto_entregado_subcategoria_id', pe.subcategoria_id,
                        'cantidad_entregada', rc.cantidad_entregada,
                        'observaciones', rc.observaciones,
                        'motivo', rc.motivo)
                 FROM public.recorrido_cambios rc
                 LEFT JOIN public.productos pe ON pe.id = rc.producto_entregado_id
                WHERE rc.pedido_id = p.id
                ORDER BY rc.id DESC LIMIT 1)
           ) AS j
      FROM public.pedidos p
     WHERE p.sucursal_id = v_sucursal
       AND p.id IN (SELECT pedido_id FROM paradas UNION SELECT pedido_id FROM sin_ruta)
  )
  SELECT
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'recorrido_id', rutas.id,
               'estado', rutas.estado,
               'transportista', jsonb_build_object('id', t.id, 'nombre', t.nombre),
               'paradas', COALESCE((
                 SELECT jsonb_agg(pj.j || jsonb_build_object('orden_entrega', pa.orden_entrega,
                                                             'estado_entrega', pa.estado_entrega)
                                  ORDER BY pa.orden_entrega NULLS LAST, pa.pedido_id)
                   FROM paradas pa JOIN pedidos_json pj ON pj.id = pa.pedido_id
                  WHERE pa.recorrido_id = rutas.id), '[]'::jsonb)
             ) ORDER BY t.nombre, rutas.created_at)
        FROM rutas LEFT JOIN public.perfiles t ON t.id = rutas.transportista_id), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(pj.j ORDER BY pj.created_at)
        FROM pedidos_json pj WHERE pj.id IN (SELECT pedido_id FROM sin_ruta)), '[]'::jsonb)
  INTO v_rutas, v_sin_ruta;

  SELECT COALESCE(jsonb_object_agg(cat.id::text, cat.nombre), '{}'::jsonb)
    INTO v_subrubros
    FROM public.categorias cat
   WHERE cat.sucursal_id = v_sucursal AND cat.parent_id IS NOT NULL;

  RETURN jsonb_build_object(
    'fecha', v_fecha,
    'rutas', v_rutas,
    'sin_ruta', v_sin_ruta,
    'subrubros', v_subrubros
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.hojas_de_ruta_deposito(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hojas_de_ruta_deposito(date) TO authenticated, service_role;

DO $post$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.productos_para_reponer()'), ('public.vencidos_para_vender()'),
    ('public.vencidos_de_pedidos(bigint[],date)'), ('public.hojas_de_ruta_deposito(date)')
  ) AS t(f) LOOP
    IF NOT (SELECT prosecdef AND proconfig::text = '{"search_path=public, pg_temp"}' FROM pg_proc WHERE oid = r.f::regprocedure)
       OR has_function_privilege('anon', r.f, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', r.f, 'EXECUTE')
       OR NOT has_function_privilege('service_role', r.f, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig NNN · % no quedó con sus permisos', r.f;
    END IF;
  END LOOP;
END
$post$;

COMMIT;
