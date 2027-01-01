-- =========================================================================
-- NNN · LA VENTA SE CUENTA POR LA FECHA DE ENTREGA (#1891)
--
-- Se aplica en LF, ANTES de publicar la app de este PR (el Dashboard y el Excel piden la columna `dia_venta`).
-- La app publicada y los teléfonos sin actualizar siguen andando con esta base: el Dashboard viejo muestra la
-- venta por la fecha del pedido hasta que se actualiza (el de un preventista ya le resta las notas por la entrega).
-- Ensayo: scripts/test-venta-por-entrega-1891.sql (sin esta migración falla).
--
-- Decisión del dueño (31/12/2026 y 01/01/2027):
--   1. La venta, el costo, los regalos, los márgenes y el resultado van al día en que se entregó el pedido, todos
--      juntos. La nota de crédito de venta va con su boleta.
--   2. Sólo los pedidos con fecha desde el 1/8/2026: antes hubo entregas marcadas en masa.
--   3. Las metas y Rendimiento, sólo los pedidos con fecha desde el 1/1/2027.
--   4. La posición fiscal no cambia (se ve con el contador). notas_credito_venta.fecha tampoco.
--   5. Lo que falta entregar sigue por la fecha del pedido.
--   Además: la pantalla de Comisiones, la venta de hoy y las unidades vendidas en 30 días van por la entrega;
--   cada cuánto compra un cliente y los rechazos siguen por la fecha del pedido.
--
-- La regla vive en UN lugar: _dia_de_venta() (y _dia_de_venta_metas(), la misma con el otro corte). Ningún reporte
-- escribe el corte. dia_venta(pedidos) es lo mismo para PostgREST: la app la pide y filtra como una columna.
--
-- QUÉ NO SE TOCA: posicion_fiscal, reporte_combos_rotacion (compara contra la vigencia del combo, que rige el día
-- del pedido), _comision_lineas, liquidar_empleado, la deuda, las rendiciones, las rutas.
--
-- LOCKS: un índice sobre pedidos, que frena las escrituras mientras se arma (segundos): aplicar fuera del horario
-- de trabajo.
--
-- VUELTA ATRÁS, sin tocar los reportes: que la regla vuelva a dar la fecha del pedido.
--   BEGIN;
--   CREATE OR REPLACE FUNCTION public._dia_de_venta(p_estado text, p_fecha date, p_entrega timestamptz)
--     RETURNS date LANGUAGE sql IMMUTABLE PARALLEL SAFE AS 'SELECT p_fecha';
--   CREATE OR REPLACE FUNCTION public._dia_de_venta_metas(p_estado text, p_fecha date, p_entrega timestamptz)
--     RETURNS date LANGUAGE sql IMMUTABLE PARALLEL SAFE AS 'SELECT p_fecha';
--   REINDEX INDEX public.idx_pedidos_sucursal_dia_de_venta;
--   ANALYZE public.pedidos;
--   COMMIT;
-- Los números vuelven enseguida, también en la app nueva; los textos siguen diciendo «fecha de entrega» hasta
-- volver atrás la app. Lo que una nota creada en el medio decidió restarle al vendedor queda como se decidió.
-- =========================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $guarda$
DECLARE
  v_otras text;
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
  -- Estas funciones se reemplazan enteras: si otra migración cambió una después de escribir ésta, pisarla la
  -- volvería atrás sin que nadie lo note.
  SELECT string_agg(x.nombre, ', ' ORDER BY x.nombre) INTO v_otras
    FROM (VALUES
    ('_ventas_nc', 'a4200429ef13b37b4d55960983a0309c'),
    ('_tablero_ventas', '829e36318a9050bf32c26537d16e570c'),
    ('tablero_top_clientes_zona', '25516e9ac10f66147d5abfab9b306b95'),
    ('_eerr_venta_sucursales', '2bcc6915093479c6e3e185f0341277bd'),
    ('_eerr_iva_compras', 'ce898c174de24220b300957d5b8fa819'),
    ('reporte_gerencial', '94f032621adf97696f22b978cec5e8bf'),
    ('reporte_ventas_por_cliente', '442b0321605d0c016afc2eec91cd8be6'),
    ('reporte_ventas_por_preventista', '1b8ed7494230d24bce985817b633af52'),
    ('reporte_rentabilidad', 'dbd84d097cf2b3492dc0ccd32b69241f'),
    ('reporte_bonificaciones', '3181c1efee8f6dc748f99878b9041e2b'),
    ('reporte_combos', '6ad4c0ddb8e103f451f6a0c76663418a'),
    ('reporte_alerta_detalle', '6497eda578300c3ab8aff643e93a038f'),
    ('calcular_comisiones', 'f38d4a50d825aed08e982c20069af5b2'),
    ('notas_credito_venta_del_vendedor', 'b723f948a1025ed3efb52eb805434906'),
    ('bot_ventas_periodo', 'c1576d1548dff4853a44f3df5f547023'),
    ('bot_mis_ventas', '3eb79751fa7edb0f3f407f6d8b3dc050'),
    ('bot_ranking_preventistas_por_producto', 'e2e2fa9a67e4a09aea77f5f1b019084e'),
    ('bot_ficha_producto', 'bbb07b6af9ce07ca272d4535da9770b0'),
    ('bot_stock_y_ventas', 'cdef0037d54eff44b63c0c8d8e751909'),
    ('bot_productos_sin_venta_con_stock', '0a79e7f0a74abd23fa17ce02c627a83f'),
    ('productos_para_reponer', '137553e3d48f08d0794cbe1092066543'),
    ('_metas_logrado', 'd442e88b439c13096e7470474b95c1b8'),
    ('avance_metas_preventista', '9e1910b421c79626edb948ed1706b670'),
    ('rendimiento_preventistas', '6c2c9115985a484b657b66c5b9433683'),
    ('_nc_rendimiento', '49c233dc8933c561706114f7dfba3aa4'),
    ('notas_credito_venta_foto_vendedor', 'e9eff9408fc94bf5d0ac3ce2eddbd08b')
    ) AS x(nombre, huella)
   WHERE (SELECT array_agg(md5(p.prosrc)) FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname = x.nombre) IS DISTINCT FROM ARRAY[x.huella];
  IF v_otras IS NOT NULL THEN
    RAISE EXCEPTION 'cambiaron después de escribir esta migración (o ya está aplicada): %. Rehacerla sobre lo vivo.', v_otras;
  END IF;
END
$guarda$;

-- ---------------------------------------------------------------------------
-- 1 · La regla.
-- ---------------------------------------------------------------------------
-- Sin SET search_path a propósito: así Postgres la expande dentro de la consulta y puede usar el índice. No llama a
-- nada que dependa de él. Espejo en src/utils/diaDeVenta.ts (src/utils/diaDeVenta.espejo.json).
CREATE FUNCTION public._dia_de_venta(p_estado text, p_fecha date, p_entrega timestamptz)
 RETURNS date
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT CASE WHEN p_estado = 'entregado' AND p_fecha >= DATE '2026-08-01'
              THEN COALESCE((p_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date, p_fecha)
              ELSE p_fecha END
$function$;

-- Metas y Rendimiento: la misma regla desde el 1/1/2027. Un pedido del 30/12 entregado el 2/1 cuenta en diciembre,
-- como contaba, y no otra vez en enero.
CREATE FUNCTION public._dia_de_venta_metas(p_estado text, p_fecha date, p_entrega timestamptz)
 RETURNS date
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT CASE WHEN p_fecha >= DATE '2027-01-01' THEN public._dia_de_venta(p_estado, p_fecha, p_entrega)
              ELSE p_fecha END
$function$;

-- La columna computada que lee la app: pedidos?select=…,dia_venta&dia_venta=gte.2026-09-01
CREATE FUNCTION public.dia_venta(p public.pedidos)
 RETURNS date
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT public._dia_de_venta(p.estado, p.fecha, p.fecha_entrega)
$function$;

-- authenticated las necesita: las evalúan sus lecturas y el índice en cada escritura de un pedido.
REVOKE ALL ON FUNCTION public._dia_de_venta(text, date, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public._dia_de_venta_metas(text, date, timestamptz) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.dia_venta(public.pedidos) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._dia_de_venta(text, date, timestamptz) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public._dia_de_venta_metas(text, date, timestamptz) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.dia_venta(public.pedidos) TO authenticated, service_role;

CREATE INDEX idx_pedidos_sucursal_dia_de_venta
    ON public.pedidos (sucursal_id, public._dia_de_venta(estado, fecha, fecha_entrega));

-- ---------------------------------------------------------------------------
-- 2 · Los reportes, Comisiones, el bot y la reposición. Cada función es la que estaba, con el día de venta en lugar
--     de la fecha del pedido.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public._ventas_nc(p_sucs bigint[], p_desde date, p_hasta date)
 RETURNS TABLE(nota_credito_id bigint, fecha date, sucursal_id bigint, pedido_id bigint, cliente_id bigint, zona_id bigint, usuario_id uuid, tipo_factura text, pedido_item_id bigint, producto_id bigint, cantidad integer, monto numeric, iva numeric, ingreso_real numeric, costo_al_crear numeric, cantidad_mercaderia integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- El día de venta de la nota es el de su boleta, no n.fecha (que es la de la posición fiscal).
  SELECT n.id, public._dia_de_venta(pe.estado, pe.fecha, pe.fecha_entrega), n.sucursal_id, n.pedido_id, n.cliente_id, c.zona_id, pe.usuario_id,
         COALESCE(pe.tipo_factura, 'ZZ')::text, i.pedido_item_id, i.producto_id, i.cantidad,
         i.subtotal,
         i.subtotal * n.iva / n.total,
         -- B22 (#1603): un renglón por monto (cantidad 0) o uno por unidades que
         -- acredita menos que cantidad × precio (la línea tenía un descuento) da el
         -- ingreso real como su plata menos lo que no es ingreso real, al centavo:
         -- en una FC, el neto de la parte (el de _nc_venta_desglose), así que la
         -- suma de la nota da su neto (H6). Los de siempre, como siempre.
         CASE WHEN pi.id IS NOT NULL AND i.subtotal = i.cantidad * pi.precio_unitario
              THEN i.cantidad * COALESCE(pi.ingreso_real_unitario,
                                         CASE WHEN pe.tipo_factura = 'FC'
                                              THEN COALESCE(pi.neto_unitario, pi.precio_unitario)
                                              ELSE pi.precio_unitario END)
              WHEN pi.id IS NOT NULL AND pi.precio_unitario > 0
              THEN i.subtotal
                   - round(i.subtotal * (pi.precio_unitario
                                         - COALESCE(pi.ingreso_real_unitario,
                                                    CASE WHEN pe.tipo_factura = 'FC'
                                                         THEN COALESCE(pi.neto_unitario, pi.precio_unitario)
                                                         ELSE pi.precio_unitario END))
                           / pi.precio_unitario, 2)
              ELSE i.subtotal * CASE WHEN pe.tipo_factura = 'FC' THEN n.neto ELSE n.total END / n.total
         END,
         pi.costo_unitario_al_crear,
         -- B22 v3 (decisión del dueño del 18/11): las unidades que la nota devolvió
         -- de verdad (reingresaron o fueron a merma). Son las que salen del CMV; un
         -- renglón que no movió mercadería da 0.
         CASE WHEN i.lotes_devueltos IS NOT NULL OR i.merma_id IS NOT NULL THEN i.cantidad ELSE 0 END
    FROM notas_credito_venta n
    JOIN nota_credito_venta_items i ON i.nota_credito_id = n.id
    JOIN pedidos pe ON pe.id = n.pedido_id
    LEFT JOIN pedido_items pi ON pi.id = i.pedido_item_id
    LEFT JOIN clientes c ON c.id = n.cliente_id
   WHERE NOT n.anulada
     AND n.total > 0
     AND n.sucursal_id = ANY(p_sucs)
     AND public._dia_de_venta(pe.estado, pe.fecha, pe.fecha_entrega) BETWEEN p_desde AND p_hasta
     AND pe.estado = 'entregado'
     AND COALESCE(pe.canal, 'app') <> 'cambio'
     AND pe.tipo_factura IS DISTINCT FROM 'VB'
$function$;

CREATE OR REPLACE FUNCTION public._tablero_ventas(p_sucs bigint[], p_desde date, p_hasta date)
 RETURNS TABLE(pedido_id bigint, cliente_id bigint, fecha date, total numeric, sucursal_id bigint, zona_id bigint)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- cargo_4: la venta es de productos (la columna de salida sigue siendo total).
  SELECT pe.id, pe.cliente_id, public._dia_de_venta(pe.estado, pe.fecha, pe.fecha_entrega), GREATEST(pe.total - pe.cargo_envio, 0), pe.sucursal_id, c.zona_id
  FROM pedidos pe
  LEFT JOIN clientes c ON c.id = pe.cliente_id
  WHERE pe.estado = 'entregado'
    AND COALESCE(pe.canal, 'app') <> 'cambio'
    AND pe.tipo_factura IS DISTINCT FROM 'VB'
    AND public._dia_de_venta(pe.estado, pe.fecha, pe.fecha_entrega) BETWEEN p_desde AND p_hasta
    AND pe.sucursal_id = ANY(p_sucs)
$function$;

CREATE OR REPLACE FUNCTION public.tablero_top_clientes_zona(p_sucursal_id bigint DEFAULT NULL::bigint, p_desde date DEFAULT NULL::date, p_hasta date DEFAULT NULL::date, p_limit integer DEFAULT 10, p_dias_alerta integer DEFAULT 14)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucs  bigint[] := _tablero_sucursales(p_sucursal_id);
  v_hoy   date := _tablero_hoy();
  v_hasta date := COALESCE(p_hasta, _tablero_hoy());
  v_desde date := COALESCE(p_desde, make_date(extract(year FROM COALESCE(p_hasta, _tablero_hoy()))::int, 1, 1));
  r jsonb;
BEGIN
  WITH cli AS (
    -- #1518 (REP-4): también los dados de baja. Su venta es historial y sigue siendo venta de la
    -- zona: el ranking y el total la incluyen, como la facturación de tablero_cobertura. El
    -- padrón de la zona, los compradores y los inactivos siguen siendo de los activos, y un
    -- cliente de baja no hace saltar la alerta.
    SELECT c.id, c.zona_id, c.codigo, c.telefono, c.activo,
           COALESCE(NULLIF(btrim(c.nombre_fantasia), ''), c.razon_social) AS nombre
      FROM clientes c
     WHERE c.sucursal_id = ANY(v_sucs) AND c.zona_id IS NOT NULL
  ),
  per AS (
    -- REP-D (#1545, D44): neta de las notas de crédito del cliente, en el día
    -- de venta de su boleta. La nota no es un pedido.
    SELECT cliente_id, sum(total) AS total, count(pedido_id) AS pedidos
      FROM (SELECT cliente_id, pedido_id, total FROM _tablero_ventas(v_sucs, v_desde, v_hasta)
            UNION ALL
            SELECT n.cliente_id, NULL::bigint, -n.monto
              FROM public._ventas_nc(v_sucs, v_desde, v_hasta) n) x
     GROUP BY cliente_id
  ),
  ult AS (
    -- La última compra es cuándo pidió: por la fecha del pedido, no por la de la entrega.
    SELECT t.cliente_id, max(p.fecha) AS ultima
      FROM _tablero_ventas(v_sucs, '2000-01-01', v_hoy) t JOIN pedidos p ON p.id = t.pedido_id GROUP BY t.cliente_id
  ),
  rk AS (
    SELECT cli.*, per.total, per.pedidos, ult.ultima,
           (v_hoy - ult.ultima) AS dias,
           row_number() OVER (PARTITION BY cli.zona_id ORDER BY per.total DESC NULLS LAST, cli.nombre, cli.id) AS rn
      FROM cli JOIN per ON per.cliente_id = cli.id
      LEFT JOIN ult ON ult.cliente_id = cli.id
  ),
  zs AS (
    SELECT z.id, z.nombre, z.sucursal_id, pf.nombre AS preventista,
           (SELECT count(*) FROM cli WHERE cli.zona_id = z.id AND cli.activo) AS clientes_zona,
           (SELECT count(*) FROM rk WHERE rk.zona_id = z.id AND rk.activo AND rk.pedidos > 0) AS compradores,
           (SELECT COALESCE(sum(total), 0) FROM rk WHERE rk.zona_id = z.id) AS total,
           (SELECT count(*) FROM cli LEFT JOIN ult ON ult.cliente_id = cli.id
             WHERE cli.zona_id = z.id AND cli.activo
               AND (ult.ultima IS NULL OR v_hoy - ult.ultima > p_dias_alerta)) AS inactivos
      FROM zonas z
      LEFT JOIN preventista_zonas pz ON pz.zona_id = z.id
      LEFT JOIN perfiles pf ON pf.id = pz.perfil_id
     WHERE z.sucursal_id = ANY(v_sucs) AND COALESCE(z.activo, true)
  )
  SELECT jsonb_build_object(
    'desde', v_desde, 'hasta', v_hasta, 'hoy', v_hoy, 'dias_alerta', p_dias_alerta,
    'zonas', COALESCE(jsonb_agg(jsonb_build_object(
      'zona_id', zs.id, 'zona', zs.nombre, 'sucursal_id', zs.sucursal_id, 'preventista', zs.preventista,
      'clientes_zona', zs.clientes_zona, 'compradores', zs.compradores, 'total', zs.total, 'inactivos', zs.inactivos,
      'top', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
                 'rank', rk.rn, 'cliente_id', rk.id, 'codigo', rk.codigo, 'nombre', rk.nombre,
                 'telefono', rk.telefono, 'activo', rk.activo, 'total', rk.total, 'pedidos', rk.pedidos,
                 'ticket', round(rk.total / NULLIF(rk.pedidos, 0), 2),
                 'ultima_compra', rk.ultima, 'dias_sin_compra', rk.dias,
                 'alerta', (rk.activo AND (rk.ultima IS NULL OR rk.dias > p_dias_alerta))) ORDER BY rk.rn)
          FROM rk WHERE rk.zona_id = zs.id AND rk.rn <= p_limit), '[]'::jsonb)
    ) ORDER BY zs.total DESC), '[]'::jsonb)
  ) INTO r FROM zs;
  RETURN r;
END;
$function$;

CREATE OR REPLACE FUNCTION public._eerr_venta_sucursales(p_desde date, p_hasta date)
 RETURNS TABLE(sucursal_id bigint, venta numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH act AS (SELECT array_agg(s.id ORDER BY s.id) AS ids FROM public.sucursales s WHERE s.activa),
  ped AS (
    SELECT p.sucursal_id, SUM(GREATEST(p.total - p.cargo_envio, 0)) AS venta
      FROM public.pedidos p, act
     WHERE p.estado = 'entregado' AND p.canal <> 'cambio'
       AND p.tipo_factura IS DISTINCT FROM 'VB'
       AND public._dia_de_venta(p.estado, p.fecha, p.fecha_entrega) BETWEEN p_desde AND p_hasta
       AND p.sucursal_id = ANY(act.ids)
     GROUP BY p.sucursal_id
  ),
  nc AS (
    SELECT n.sucursal_id, SUM(n.monto) AS monto
      FROM act, public._ventas_nc(act.ids, p_desde, p_hasta) n
     GROUP BY n.sucursal_id
  )
  SELECT s.id, COALESCE(ped.venta, 0) - COALESCE(nc.monto, 0)
    FROM public.sucursales s
    LEFT JOIN ped ON ped.sucursal_id = s.id
    LEFT JOIN nc ON nc.sucursal_id = s.id
   WHERE s.activa
   ORDER BY s.id;
$function$;

CREATE OR REPLACE FUNCTION public._eerr_iva_compras(p_desde date, p_hasta date, p_sucursales bigint[])
 RETURNS TABLE(mes date, total numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH RECURSIVE vendidas AS MATERIALIZED (
    SELECT public._dia_de_venta(p.estado, p.fecha, p.fecha_entrega) AS fecha, p.sucursal_id, i.id AS linea, i.pedido_id, i.producto_id, i.combo_id,
           COALESCE(i.es_bonificacion, false) AS regalo, i.promocion_id,
           i.cantidad / (CASE WHEN i.es_bonificacion
             THEN public.factor_bonificacion(i.unidades_por_bloque_al_crear,
                    CASE WHEN i.unidades_por_bloque_al_crear IS NULL AND i.promocion_id IS NOT NULL
                         THEN public._regalo_modo_del_pedido(i.pedido_id, i.promocion_id, i.sucursal_id) END,
                    pr.unidades_por_bloque)
             ELSE 1 END)::numeric AS q
      FROM pedidos p
      JOIN pedido_items i ON i.pedido_id = p.id
      LEFT JOIN promociones pr ON pr.id = i.promocion_id
     WHERE p.estado = 'entregado' AND p.canal <> 'cambio'  -- con el vale blanco: es el consumo interno
       AND public._dia_de_venta(p.estado, p.fecha, p.fecha_entrega) BETWEEN p_desde AND p_hasta AND p.sucursal_id = ANY(p_sucursales)
       AND i.producto_id IS NOT NULL
  ),
  -- Lo que devolvió una nota y lo que se mermó. La merma de una nota vale como su línea.
  otras AS MATERIALIZED (
    SELECT n.fecha, n.sucursal_id, n.pedido_item_id AS linea, n.producto_id, -n.cantidad_mercaderia::numeric AS q,
           NULL::timestamptz AS ts
      FROM public._ventas_nc(p_sucursales, p_desde, p_hasta) n
     WHERE n.cantidad_mercaderia <> 0 AND n.producto_id IS NOT NULL
    UNION ALL
    SELECT m.fecha_local, m.sucursal_id, nota.pedido_item_id, m.producto_id, m.cantidad, m.created_at
      FROM public.mermas_valorizadas(p_desde, p_hasta, p_sucursales) m
      LEFT JOIN nota_credito_venta_items nota ON nota.merma_id = m.id
     WHERE m.clasificacion <> 'promocion'
    UNION ALL
    -- mig 614 · Lo que faltó en un conteo, con el IVA del día en que faltó; lo que apareció después lo
    -- devuelve con el mismo. Sin costo no resta, y su IVA tampoco.
    SELECT c.fecha, c.sucursal_id, NULL::bigint, c.producto_id, c.resta, c.ts
      FROM public._eerr_conteos(p_desde, p_hasta, p_sucursales) c
     WHERE c.resta <> 0 AND c.costo IS NOT NULL AND c.producto_id IS NOT NULL
  ),
  -- Todas las líneas: la merma de una nota puede ser de una boleta de otro mes.
  lineas AS MATERIALIZED (
    SELECT v.linea, v.pedido_id, v.producto_id, v.combo_id, v.regalo, v.promocion_id FROM vendidas v
    UNION
    SELECT i.id, i.pedido_id, i.producto_id, i.combo_id, COALESCE(i.es_bonificacion, false), i.promocion_id
      FROM otras o
      JOIN pedido_items i ON i.id = o.linea
  ),
  -- De qué pedido salió cada uno recreado por un cambio de cliente (y ése, si también lo era).
  recreados AS (
    SELECT h.pedido_id, substring(h.valor_nuevo FROM 'cambio de cliente desde pedido #([0-9]+)')::bigint AS original
      FROM pedido_historial h
     WHERE h.campo_modificado = 'cliente_id' AND h.pedido_id IN (SELECT l.pedido_id FROM lineas l)
    UNION
    SELECT h.pedido_id, substring(h.valor_nuevo FROM 'cambio de cliente desde pedido #([0-9]+)')::bigint
      FROM recreados r
      JOIN pedido_historial h ON h.pedido_id = r.original AND h.campo_modificado = 'cliente_id'
  ),
  -- Cada línea en su pedido y, si heredó el costo, en los de antes (la misma línea con la que lo busca
  -- cambiar_cliente_pedido).
  cadena AS (
    SELECT l.linea, l.pedido_id, 0 AS nivel, l.producto_id, l.combo_id, l.regalo, l.promocion_id FROM lineas l
    UNION ALL
    SELECT c.linea, r.original, c.nivel + 1, c.producto_id, c.combo_id, c.regalo, c.promocion_id
      FROM cadena c
      JOIN recreados r ON r.pedido_id = c.pedido_id
     WHERE EXISTS (SELECT 1 FROM pedido_items o
                    WHERE o.pedido_id = r.original AND o.producto_id = c.producto_id
                      AND o.combo_id IS NOT DISTINCT FROM c.combo_id
                      AND COALESCE(o.es_bonificacion, false) = c.regalo
                      AND o.promocion_id IS NOT DISTINCT FROM c.promocion_id)
  ),
  tocados AS MATERIALIZED (SELECT DISTINCT c.pedido_id FROM cadena c),
  ediciones AS (
    SELECT x.pedido_id, max(x.ts) AS ts
      FROM (SELECT h.pedido_id, h.created_at AS ts
              FROM tocados t JOIN pedido_historial h ON h.pedido_id = t.pedido_id AND h.campo_modificado = 'items'
            UNION ALL
            SELECT s.referencia_id, s.created_at
              FROM tocados t JOIN stock_historico s ON s.referencia_id = t.pedido_id AND s.origen = 'pedido_editado') x
     GROUP BY x.pedido_id
  ),
  cambios_regalo AS (
    SELECT s.pedido_id, s.promocion_id, s.producto_sustituto_id AS producto_id, max(s.created_at) AS ts
      FROM pedido_item_sustituciones s
     WHERE s.pedido_id IN (SELECT t.pedido_id FROM tocados t)
     GROUP BY s.pedido_id, s.promocion_id, s.producto_sustituto_id
  ),
  -- El último que le puso el costo: lo que se tocó en el pedido más nuevo de la cadena o, si no se tocó
  -- nada, el alta del más viejo.
  momentos AS (
    SELECT DISTINCT ON (c.linea) c.linea, COALESCE(GREATEST(e.ts, r.ts), p.created_at) AS ts
      FROM cadena c
      JOIN pedidos p ON p.id = c.pedido_id
      LEFT JOIN ediciones e ON e.pedido_id = c.pedido_id
      LEFT JOIN cambios_regalo r ON c.regalo AND r.pedido_id = c.pedido_id
                                AND r.promocion_id = c.promocion_id AND r.producto_id = c.producto_id
     ORDER BY c.linea, (e.ts IS NULL AND r.ts IS NULL),
              CASE WHEN e.ts IS NULL AND r.ts IS NULL THEN -c.nivel ELSE c.nivel END
  ),
  salidas AS MATERIALIZED (
    SELECT date_trunc('month', x.fecha::timestamp)::date AS mes, x.sucursal_id, x.producto_id,
           COALESCE(m.ts, x.ts) AS ts, x.q
      FROM (SELECT v.fecha, v.sucursal_id, v.linea, v.producto_id, v.q, NULL::timestamptz AS ts FROM vendidas v
            UNION ALL SELECT o.fecha, o.sucursal_id, o.linea, o.producto_id, o.q, o.ts FROM otras o) x
      LEFT JOIN momentos m ON m.linea = x.linea
  ),
  juntos AS (
    SELECT u.producto_id, u.desde AS ts, u.orden, u.iva, NULL::date AS mes, NULL::bigint AS sucursal_id, NULL::numeric AS q
      FROM public._eerr_iva_unitario((SELECT min(x.ts) FROM salidas x), (SELECT max(x.ts) FROM salidas x)) u
    UNION ALL
    SELECT s.producto_id, s.ts, NULL, NULL, s.mes, s.sucursal_id, s.q FROM salidas s
  ),
  -- Cada movimiento cae en el grupo del último cambio de promedio de su producto.
  grupos AS (
    SELECT j.*, count(j.orden) OVER (PARTITION BY j.producto_id ORDER BY j.ts, j.orden NULLS LAST
                                     ROWS UNBOUNDED PRECEDING) AS g
      FROM juntos j
  ),
  valuados AS (
    SELECT x.mes, x.sucursal_id, x.q, max(x.iva) OVER (PARTITION BY x.producto_id, x.g) AS iva FROM grupos x
  )
  SELECT t.mes, SUM(t.total)
    FROM (SELECT v.mes, round(SUM(v.q * COALESCE(v.iva, 0)), 2) AS total
            FROM valuados v WHERE v.mes IS NOT NULL GROUP BY v.mes, v.sucursal_id) t
   GROUP BY t.mes;
$function$;

CREATE OR REPLACE FUNCTION public.reporte_gerencial(p_sucursal_id bigint, p_desde date, p_hasta date, p_incluir_no_entregados boolean DEFAULT false, p_comparar boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursales bigint[]; v_asignadas bigint[]; v_nombre text; v_result jsonb;
  v_es_servicio boolean := (auth.uid() IS NULL);
  v_estados text[] := CASE WHEN p_incluir_no_entregados
                           THEN ARRAY['entregado','asignado','pendiente','en_preparacion']
                           ELSE ARRAY['entregado'] END;
  v_dias int := (p_hasta - p_desde) + 1;
  v_prev_hasta date := p_desde - 1;
  v_prev_desde date := (p_desde - 1) - ((p_hasta - p_desde));
  v_comparativo jsonb := NULL;
  v_prev jsonb;
  v_alertas jsonb := '[]'::jsonb;
  v_cat_neg int;
  v_cli_inact int;
  v_cob_venc numeric;
  v_cob_venc_cli int;
  v_venta numeric;
  v_prev_venta numeric;
  v_mermas numeric;
  v_prev_mermas numeric;
  -- mig 290 (#845): formas que cancelan deuda pero no son plata. Espejo de
  -- FORMAS_PAGO_NO_DINERARIAS (src/constants/formasPago.ts) y de rendiciones (273/276).
  v_formas_no_din text[] := ARRAY['nota_credito', 'adelanto_sueldo'];
  -- #1250: el día argentino. CURRENT_DATE es UTC: pasadas las 21 ya es mañana.
  v_hoy date := public._tablero_hoy();
BEGIN
  -- 1562-b9 (#1562): sin fechas, o con desde después de hasta, el reporte daba
  -- todo en cero sin decir por qué.
  IF p_desde IS NULL OR p_hasta IS NULL THEN
    RAISE EXCEPTION 'Se requieren las fechas desde y hasta' USING ERRCODE = '22023';
  END IF;
  IF p_desde > p_hasta THEN
    RAISE EXCEPTION 'La fecha desde (%) es posterior a la fecha hasta (%)', p_desde, p_hasta
      USING ERRCODE = '22023';
  END IF;
  IF NOT v_es_servicio THEN
    IF NOT public.es_admin() THEN
      RAISE EXCEPTION 'Acceso denegado: se requiere rol admin'; END IF;
    SELECT array_agg(sucursal_id) INTO v_asignadas FROM usuario_sucursales WHERE usuario_id = auth.uid();
    IF v_asignadas IS NULL THEN RAISE EXCEPTION 'Acceso denegado: el usuario no tiene sucursales asignadas'; END IF;
  END IF;
  IF p_sucursal_id IS NULL THEN
    v_sucursales := public._sucursales_red();  -- #1262 (REP-8)
    v_nombre := 'Red (consolidado)';
  ELSE
    IF NOT v_es_servicio AND NOT (p_sucursal_id = ANY(v_asignadas)) THEN
      RAISE EXCEPTION 'Acceso denegado: la sucursal % no está asignada al usuario', p_sucursal_id; END IF;
    v_sucursales := ARRAY[p_sucursal_id];
    SELECT nombre INTO v_nombre FROM sucursales WHERE id = p_sucursal_id;
  END IF;
  IF v_sucursales IS NULL OR array_length(v_sucursales,1) IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado: sin sucursales disponibles para el usuario'; END IF;

  WITH
  ped AS (
    -- cargo_4 (cargo de envio): `total` (con el envio) queda para la cobranza
    -- (cobr_ped); la venta es de productos (venta_prod) y el neto/IVA van sin el
    -- desglose del envio efectivo, que cargo_1_base suma a total_neto/total_iva
    -- (posicion_fiscal si lo declara). Con cargo_envio = 0 da lo mismo que antes.
    -- `fecha` es el día de venta (la entrega); `fecha_pedido`, la del pedido, que es la que dice si es venta a
    -- un empleado.
    SELECT id, cliente_id, usuario_id, total, monto_pagado,
           public._dia_de_venta(estado, fecha, fecha_entrega) AS fecha, fecha AS fecha_pedido, forma_pago, estado_pago, sucursal_id,
           GREATEST(total - cargo_envio, 0) AS venta_prod,
           -- cargo_5: estado del cargo y cargo efectivo, para el bloque envios.
           cargo_envio_estado, total - GREATEST(total - cargo_envio, 0) AS cargo_efectivo,
           COALESCE(total_neto - CASE WHEN cargo_envio > 0
                                      THEN (public.cargo_envio_desglose(total - GREATEST(total - cargo_envio, 0), tipo_factura)).neto
                                      ELSE 0 END,
                    GREATEST(total - cargo_envio, 0)) AS total_neto,
           COALESCE(total_iva - CASE WHEN cargo_envio > 0
                                     THEN (public.cargo_envio_desglose(total - GREATEST(total - cargo_envio, 0), tipo_factura)).iva
                                     ELSE 0 END, 0) AS total_iva,
           COALESCE(tipo_factura, 'ZZ') AS tipo_factura,
           COALESCE(total_real,
             CASE WHEN COALESCE(tipo_factura, 'ZZ') = 'FC'
                  THEN COALESCE(total_neto - CASE WHEN cargo_envio > 0
                                                  THEN (public.cargo_envio_desglose(total - GREATEST(total - cargo_envio, 0), tipo_factura)).neto
                                                  ELSE 0 END,
                                GREATEST(total - cargo_envio, 0))
                  ELSE GREATEST(total - cargo_envio, 0) END
           ) AS total_real
    FROM pedidos WHERE estado = ANY(v_estados) AND canal <> 'cambio'
      -- 3XB: el vale blanco no es venta. Fuera de `ped`, sale de todo lo que
      -- cuelga de aca: venta, CMV, margenes, bonif, rankings, ticket, serie y la
      -- cobranza (su monto_pagado = total por construccion no es plata cobrada).
      -- Va aparte, en `k_ci` -> kpis.consumo_interno.
      AND tipo_factura IS DISTINCT FROM 'VB'
      AND public._dia_de_venta(estado, fecha, fecha_entrega) BETWEEN p_desde AND p_hasta AND sucursal_id = ANY(v_sucursales)
  ),
  -- REP-D (#1545, D44): la venta es neta de las notas de crédito de venta, en
  -- el día de venta de su boleta (_ventas_nc). `ncl` es un renglón por línea acreditada;
  -- `nca`, una fila por nota.
  ncl AS (SELECT * FROM public._ventas_nc(v_sucursales, p_desde, p_hasta)),
  -- #1727: las boletas del reporte que son venta a empleados (con los estados del reporte). La venta
  -- las sigue contando (decisión del dueño 28/11); van aparte para el filtro «Sacarla» del front.
  emp AS (SELECT ped.id AS pedido_id FROM ped WHERE public._es_venta_a_empleado(ped.cliente_id, ped.fecha_pedido)),
  nca AS (SELECT nota_credito_id, fecha, cliente_id, tipo_factura, sucursal_id,
                 SUM(monto) AS total, ROUND(SUM(iva), 2) AS iva, SUM(ingreso_real) AS real
            FROM ncl GROUP BY nota_credito_id, fecha, cliente_id, tipo_factura, sucursal_id),
  it AS (
    SELECT p.id AS pedido_id, p.usuario_id, p.fecha,
           pi.cantidad, pi.subtotal, pi.es_bonificacion,
           public.costo_valuacion(pi.costo_unitario_al_crear, prod.costo_promedio, prod.costo_real,
                                  prod.costo_sin_iva, prod.impuestos_internos) AS costo_unit,
           pi.cantidad * COALESCE(pi.ingreso_real_unitario,
             CASE WHEN p.tipo_factura = 'FC' THEN COALESCE(pi.neto_unitario, pi.precio_unitario)
                  ELSE pi.precio_unitario END) AS ingreso_real,
           -- #1262 (REP-1): la línea de un producto borrado sigue siendo venta.
           COALESCE(prod.nombre, '(producto borrado)') AS prod_nombre,
           -- #1472 (REP-F-1): top_prod agrupa por producto, no por nombre.
           prod.id AS producto_id, prod.sucursal_id AS prod_sucursal_id,
           -- 1562-b7 (#1562, D43): el rubro de la tabla, o el texto, o «Sin rubro»:
           -- el mismo rótulo que el tablero y que los demás reportes.
           CASE WHEN prod.id IS NULL THEN '(producto borrado)'
                ELSE public._rubro_rotulo(COALESCE(cat.nombre, prod.categoria)) END AS categoria,
           -- #511: sin_costo es "la cascada COMPLETA no encontro nada", no "falta
           -- costo_sin_iva". Un producto con costo_promedio cargado se valua bien
           -- y por lo tanto NO infla ningun margen.
           (public.costo_valuacion(pi.costo_unitario_al_crear, prod.costo_promedio, prod.costo_real,
                                   prod.costo_sin_iva, prod.impuestos_internos) IS NULL) AS sin_costo,
           pr.nombre AS promo_nombre,
           (public.factor_bonificacion(pi.unidades_por_bloque_al_crear, CASE WHEN pi.unidades_por_bloque_al_crear IS NULL AND pi.promocion_id IS NOT NULL THEN public._regalo_modo_del_pedido(pi.pedido_id, pi.promocion_id, pi.sucursal_id) END, pr.unidades_por_bloque) > 1) AS es_fraccion,
           public.factor_bonificacion(pi.unidades_por_bloque_al_crear, CASE WHEN pi.unidades_por_bloque_al_crear IS NULL AND pi.promocion_id IS NOT NULL THEN public._regalo_modo_del_pedido(pi.pedido_id, pi.promocion_id, pi.sucursal_id) END, pr.unidades_por_bloque) AS unidades_por_bloque,
           COALESCE(prod.precio,0) AS precio_lista,
           -- `factor_bonificacion` devuelve >= 1 siempre, asi que la division cubre
           -- los dos casos que antes eran dos ramas de un CASE (227).
           CASE WHEN pi.es_bonificacion THEN
             pi.cantidad * public.costo_valuacion(pi.costo_unitario_al_crear, prod.costo_promedio,
                                                  prod.costo_real, prod.costo_sin_iva, prod.impuestos_internos)
             / public.factor_bonificacion(pi.unidades_por_bloque_al_crear, CASE WHEN pi.unidades_por_bloque_al_crear IS NULL AND pi.promocion_id IS NOT NULL THEN public._regalo_modo_del_pedido(pi.pedido_id, pi.promocion_id, pi.sucursal_id) END, pr.unidades_por_bloque)
           ELSE 0 END AS costo_bonif,
           p.sucursal_id AS suc_venta,
           p.id AS ped_origen  -- #1727
    FROM ped p
    JOIN pedido_items pi ON pi.pedido_id = p.id
    -- #1262 (REP-1): LEFT. Con la FK en ON DELETE SET NULL quedaron líneas sin
    -- producto, y con JOIN salían de categorías, CMV, unidades, sin costo y
    -- vendedores mientras kpis.venta (de `pedidos`) las seguía contando: su
    -- ingreso entraba a los márgenes a costo 0 y sin la marca de "sin costo".
    -- Sin producto, la cascada da el costo congelado de la línea o NULL.
    LEFT JOIN productos prod ON prod.id = pi.producto_id
    LEFT JOIN categorias cat ON cat.id = prod.categoria_id  -- 1562-b7: el rubro
    LEFT JOIN promociones pr ON pr.id = pi.promocion_id
    UNION ALL
    -- REP-D: el renglón de una nota resta su monto (y su ingreso real) de la venta
    -- del vendedor de la boleta, del rubro y del producto, en el día de venta de la boleta.
    -- Sin pedido (no suma pedidos). Su cantidad es menos lo que devolvió de verdad
    -- (B22 v3, decisión del dueño del 18/11): resta de las unidades y, al costo
    -- con que la venta lo contó (la foto de la línea), del CMV. Es
    -- «sin costo» si la línea que acredita lo era (1562-b6).
    SELECT NULL::bigint, n.usuario_id, n.fecha,
           -n.cantidad_mercaderia, -n.monto, false,
           public.costo_valuacion(n.costo_al_crear, prod.costo_promedio, prod.costo_real,
                                  prod.costo_sin_iva, prod.impuestos_internos),
           -n.ingreso_real,
           COALESCE(prod.nombre, '(producto borrado)'),
           prod.id, prod.sucursal_id,
           CASE WHEN prod.id IS NULL THEN '(producto borrado)'
                ELSE public._rubro_rotulo(COALESCE(cat.nombre, prod.categoria)) END,
           (public.costo_valuacion(n.costo_al_crear, prod.costo_promedio, prod.costo_real,
                                   prod.costo_sin_iva, prod.impuestos_internos) IS NULL),
           NULL, false, 1, 0, 0, n.sucursal_id, n.pedido_id
      FROM ncl n
      LEFT JOIN productos prod ON prod.id = n.producto_id
      LEFT JOIN categorias cat ON cat.id = prod.categoria_id
  ),
  nc AS (
    -- cargo_4: la base de comision es de productos.
    -- #1321 (COM-4): lo cobrado con adelanto de sueldo no comisiona: entra
    -- la parte de la boleta que no se pago asi (pagada entera, 0), con todos
    -- sus adelantos. La misma regla que calcular_comisiones (si no,
    -- base_comision y base_nc no cierran). Un vendedor con todo pagado con
    -- adelanto queda con base 0, no con su venta.
    SELECT pe.usuario_id, pe.sucursal_id,
           -- B16 v3 (#1545): menos las notas que le descuentan al vendedor
           -- (_nc_resta_comision), con el factor del adelanto sobre la venta neta.
           ROUND(GREATEST(GREATEST(pe.total - pe.cargo_envio, 0) - COALESCE(ncp.monto, 0), 0)
                 * CASE WHEN pe.total - COALESCE(ncp.monto, 0) > 0
                        THEN 1 - LEAST(COALESCE(ad.monto, 0), pe.total - COALESCE(ncp.monto, 0))
                                 / (pe.total - COALESCE(ncp.monto, 0))
                        ELSE 1 END, 2) AS total
      FROM pedidos pe
      LEFT JOIN LATERAL (
        -- #1721 (T7): y lo que devolvieron las notas, vigentes y anuladas, como
        -- _comision_lineas (si no, base_comision y base_nc no cierran contra la comision).
        SELECT COALESCE(SUM(g.monto), 0)
               + COALESCE((SELECT SUM(n.adelanto_devuelto) FROM public.notas_credito_venta n
                            WHERE n.pedido_id = pe.id), 0) AS monto
          FROM pagos g
         WHERE g.pedido_id = pe.id AND g.forma_pago = 'adelanto_sueldo'
      ) ad ON true
      LEFT JOIN (SELECT x.pedido_id, SUM(x.monto) AS monto
                   FROM public._nc_resta_comision(ARRAY(SELECT p2.id FROM pedidos p2
                                                         WHERE public._dia_de_venta(p2.estado, p2.fecha, p2.fecha_entrega) BETWEEN p_desde AND p_hasta
                                                           AND p2.sucursal_id = ANY(v_sucursales))) x
                  GROUP BY x.pedido_id) ncp
        ON ncp.pedido_id = pe.id
     WHERE pe.estado='entregado' AND pe.canal <> 'cambio'
       AND pe.tipo_factura IS DISTINCT FROM 'VB'  -- 3XB: no comisiona
       AND public._dia_de_venta(pe.estado, pe.fecha, pe.fecha_entrega) BETWEEN p_desde AND p_hasta AND pe.sucursal_id = ANY(v_sucursales)
       AND pe.usuario_id IN (SELECT id FROM perfiles)
  ),
  -- 3XB: consumo interno (vale blanco) aparte de la venta: monto a costo y
  -- cantidad, con el mismo corte de estado/canal/fecha que `ped`.
  k_ci AS (SELECT COUNT(*) AS pedidos, COALESCE(SUM(total),0) AS monto FROM pedidos
    WHERE estado = ANY(v_estados) AND canal <> 'cambio' AND tipo_factura = 'VB'
      AND public._dia_de_venta(estado, fecha, fecha_entrega) BETWEEN p_desde AND p_hasta AND sucursal_id = ANY(v_sucursales)),
  -- #1472 (REP-F-2): un pedido es todo pedido del corte de `ped`, también el que quedó sin
  -- venta (el rechazo total). Es la definición de las ~28 funciones que cuentan pedidos de
  -- venta (reporte_ventas_por_cliente, tablero_facturacion_mensual, el bot...), y el cruce de
  -- check-integridad.mjs exige que cierren entre sí. Por eso kpis.pedidos puede dar más que
  -- Σ vendedores.pedidos: vendedores sale de las líneas (`it`), y un pedido sin líneas no
  -- tiene vendedor que sumar. Hasta el 06/11 son dos en toda la historia (7604 y 652).
  k_ped AS (SELECT COUNT(*) AS pedidos, COALESCE(SUM(venta_prod),0) - (SELECT COALESCE(SUM(total),0) FROM nca) AS venta, -- cargo_4; REP-D: neta de NC
            COALESCE(SUM(venta_prod),0) AS venta_bruta,
            COUNT(DISTINCT cliente_id) AS clientes, COALESCE(ROUND(AVG(venta_prod)),0) AS ticket,
            -- #1518 (REP-2): el neto es uno, la venta menos el IVA débito (FC: sin IVA; ZZ: el
            -- final, que no discrimina IVA). Σ total_neto era el neto teórico de la ZZ (precio /
            -- 1,21), que no es plata de nadie. Da lo mismo que venta_real.
            COALESCE(SUM(venta_prod - total_iva),0) - (SELECT COALESCE(SUM(total - iva),0) FROM nca) AS venta_neta,
            COALESCE(SUM(total_iva),0) - (SELECT COALESCE(SUM(iva),0) FROM nca) AS iva_debito,
            COALESCE(SUM(total_real),0) - (SELECT COALESCE(SUM(real),0) FROM nca) AS venta_real,
            COALESCE(SUM(venta_prod) FILTER (WHERE tipo_factura='FC'),0)
              - (SELECT COALESCE(SUM(total),0) FROM nca WHERE tipo_factura = 'FC') AS fc_venta,
            COUNT(*) FILTER (WHERE tipo_factura='FC') AS fc_pedidos,
            COALESCE(SUM(venta_prod) FILTER (WHERE tipo_factura='ZZ'),0)
              - (SELECT COALESCE(SUM(total),0) FROM nca WHERE tipo_factura <> 'FC') AS zz_venta,
            COUNT(*) FILTER (WHERE tipo_factura='ZZ') AS zz_pedidos
            FROM ped),
  k_it AS (
    SELECT COALESCE(SUM(cantidad*costo_unit) FILTER (WHERE NOT es_bonificacion),0) AS cmv,
      COALESCE(SUM(costo_bonif),0) AS bonif,
      COALESCE(SUM(cantidad) FILTER (WHERE NOT es_bonificacion),0) AS unidades,
      COALESCE(SUM(cantidad) FILTER (WHERE es_bonificacion),0) AS unidades_bonif,
      COALESCE(SUM(subtotal) FILTER (WHERE sin_costo AND NOT es_bonificacion),0) AS ingreso_sin_costo,
      -- 1562-b6 (#1562, D42): lo sin costo queda fuera del margen, también del real.
      COALESCE(SUM(ingreso_real) FILTER (WHERE sin_costo AND NOT es_bonificacion),0) AS ingreso_real_sin_costo
    FROM it
  ),
  -- El % de la simulación de cada sucursal del reporte.
  pct_sim AS (SELECT s.id, COALESCE(pc.comision_pct_simulacion, 2) AS pct
      FROM unnest(v_sucursales) AS s(id)
      LEFT JOIN politicas_comerciales pc ON pc.sucursal_id = s.id),
  k_nc AS (SELECT COALESCE(SUM(nc.total),0) AS base_comision,
      COALESCE(SUM(nc.total * ps.pct / 100),0) AS comision_simulada_base
      FROM nc LEFT JOIN pct_sim ps ON ps.id = nc.sucursal_id),
  k_sim AS (SELECT
      (SELECT COALESCE(SUM(p.venta_prod * ps.pct / 100),0) FROM ped p JOIN pct_sim ps ON ps.id = p.sucursal_id)
      - (SELECT COALESCE(SUM(a.total * ps.pct / 100),0) FROM nca a JOIN pct_sim ps ON ps.id = a.sucursal_id)
      AS comision_simulada_venta),
  -- #570: el criterio de merma ya no se escribe aca; se consume.
  -- `clasificacion <> 'promocion'` es EXACTAMENTE el viejo
  -- `COALESCE(motivo,'') NOT IN ('promociones','promociones_reversion')`.
  mv AS (
    SELECT * FROM public.mermas_valorizadas(p_desde, p_hasta, v_sucursales)
    WHERE clasificacion <> 'promocion'
  ),
  k_merma AS (
    SELECT COALESCE(SUM(costo_total),0) AS mermas,
      COALESCE(SUM(costo_total) FILTER (WHERE clasificacion = 'perdida'),0) AS mermas_perdida,
      COALESCE(SUM(costo_total) FILTER (WHERE clasificacion = 'ajuste'),0)  AS mermas_ajuste,
      COALESCE(SUM(costo_total) FILTER (WHERE clasificacion = 'muestra'),0) AS mermas_muestra
    FROM mv
  ),
  -- mig 287: compras = facturas de proveedores + neto de transferencias entre
  -- sucursales (aceptadas, a costo c/IVA del origen, por dia ARG de aceptacion).
  -- En la Red el neto es 0 por construccion.
  -- 1557-b3 (#1557, D9): «Compras del período» es neta de las notas de crédito de
  -- compra (devolución y ajuste), por la fecha de la nota, con las notas aparte.
  k_compra AS (SELECT f.compras_facturas - n.compras_notas_credito + t.compras_transferencias AS compras,
      f.compras_facturas, t.compras_transferencias, n.compras_notas_credito
    FROM (SELECT COALESCE(SUM(total),0) AS compras_facturas FROM compras
      WHERE sucursal_id = ANY(v_sucursales) AND fecha_compra BETWEEN p_desde AND p_hasta
        AND COALESCE(estado,'') <> 'cancelada') f,
    (SELECT COALESCE(SUM(ct.monto),0) AS compras_transferencias
       FROM public.compras_transferencias_netas(p_desde, p_hasta, v_sucursales) ct) t,
    (SELECT COALESCE(SUM(ncp.total),0) AS compras_notas_credito
       FROM notas_credito ncp
       JOIN compras c ON c.id = ncp.compra_id AND c.sucursal_id = ncp.sucursal_id
      WHERE ncp.sucursal_id = ANY(v_sucursales) AND ncp.fecha BETWEEN p_desde AND p_hasta
        AND NOT ncp.anulada  /* mig NNN (B18, #1603): sin las notas de compra anuladas */
        AND COALESCE(c.estado,'') <> 'cancelada') n),
  -- mig 280 (#867): notas de credito de compra SIN mercaderia (descuentos,
  -- diferencias de precio, II mal liquidado), en el mes de la nota. Restan
  -- del lado del costo: suman a los margenes, no tocan cmv.
  --   FC: neto + II que acredita (el IVA es credito fiscal, no costo).
  --   ZZ: el total (en ZZ lo pagado ya es el costo final).
  desc_nc AS (
    SELECT nc.fecha,
           CASE WHEN COALESCE(c.tipo_factura, 'FC') = 'ZZ'
                  OR c.letra_comprobante IN ('B', 'C') THEN nc.total  /* mig 293 */
                ELSE nc.subtotal + nc.impuestos_internos END AS monto
    FROM notas_credito nc
    JOIN compras c ON c.id = nc.compra_id AND c.sucursal_id = nc.sucursal_id
    WHERE nc.tipo = 'ajuste' AND nc.sucursal_id = ANY(v_sucursales)
      AND NOT nc.anulada  /* mig NNN (B18, #1603): un ajuste anulado no es descuento */
      AND nc.fecha BETWEEN p_desde AND p_hasta
      AND COALESCE(c.estado, '') <> 'cancelada'
  ),
  k_desc AS (SELECT COALESCE(SUM(monto), 0) AS descuentos FROM desc_nc),
  m_desc AS (SELECT to_char(fecha, 'YYYY-MM') AS mes, SUM(monto) AS descuentos FROM desc_nc GROUP BY 1),
  -- mig 290 (#845): notas de credito de VENTA vigentes, en el dia de venta de su boleta.
  -- REP-D: son las mismas que restan de la venta (`nca`), una fila por nota, así
  -- que venta_bruta − notas_credito_venta = venta. (`nc` mas arriba es la base
  -- de comision, no esto.)
  ncv AS (SELECT fecha, total, real FROM nca),
  k_ncv AS (SELECT COALESCE(SUM(total), 0) AS monto, COUNT(*) AS n FROM ncv),
  m_ncv AS (SELECT to_char(fecha, 'YYYY-MM') AS mes, SUM(total) AS monto, SUM(real) AS real FROM ncv GROUP BY 1),
  k_nuevos AS (SELECT COUNT(*) AS nuevos FROM (
      SELECT cliente_id, MIN(public._dia_de_venta(estado, fecha, fecha_entrega)) AS pc FROM pedidos
      WHERE estado='entregado' AND canal <> 'cambio' AND sucursal_id = ANY(v_sucursales)
        AND tipo_factura IS DISTINCT FROM 'VB'  -- 3XB: un vale no hace cliente nuevo
      GROUP BY cliente_id
    ) t WHERE pc BETWEEN p_desde AND p_hasta),
  m_ped AS (SELECT to_char(fecha,'YYYY-MM') AS mes, COUNT(*) AS pedidos, SUM(venta_prod) AS venta, -- cargo_4
            SUM(total_real) AS venta_real,
            COUNT(DISTINCT cliente_id) AS clientes, ROUND(AVG(venta_prod)) AS ticket FROM ped GROUP BY 1),
  m_it AS (SELECT to_char(fecha,'YYYY-MM') AS mes,
           COALESCE(SUM(cantidad*costo_unit) FILTER (WHERE NOT es_bonificacion),0) AS cmv,
           COALESCE(SUM(costo_bonif),0) AS bonif,
           COALESCE(SUM(subtotal) FILTER (WHERE sin_costo AND NOT es_bonificacion),0) AS ingreso_sin_costo,
           COALESCE(SUM(ingreso_real) FILTER (WHERE sin_costo AND NOT es_bonificacion),0) AS ingreso_real_sin_costo
      FROM it GROUP BY 1),
  m_merma AS (SELECT to_char(fecha_local,'YYYY-MM') AS mes,
              COALESCE(SUM(costo_total),0) AS mermas FROM mv GROUP BY 1),
  m_compra AS (SELECT mes, COALESCE(SUM(fact),0) - COALESCE(SUM(ncp),0) + COALESCE(SUM(transf),0) AS compras,
      COALESCE(SUM(transf),0) AS compras_transferencias,
      COALESCE(SUM(ncp),0) AS compras_notas_credito FROM (
      SELECT to_char(fecha_compra,'YYYY-MM') AS mes, total AS fact, 0::numeric AS transf, 0::numeric AS ncp
      FROM compras WHERE sucursal_id = ANY(v_sucursales) AND fecha_compra BETWEEN p_desde AND p_hasta
        AND COALESCE(estado,'') <> 'cancelada'
      UNION ALL
      SELECT to_char(ct.fecha_local,'YYYY-MM'), 0::numeric, ct.monto, 0::numeric
      FROM public.compras_transferencias_netas(p_desde, p_hasta, v_sucursales) ct
      UNION ALL
      SELECT to_char(ncp.fecha,'YYYY-MM'), 0::numeric, 0::numeric, ncp.total
      FROM notas_credito ncp
      JOIN compras c ON c.id = ncp.compra_id AND c.sucursal_id = ncp.sucursal_id
      WHERE ncp.sucursal_id = ANY(v_sucursales) AND ncp.fecha BETWEEN p_desde AND p_hasta
        AND NOT ncp.anulada  /* mig NNN (B18, #1603): sin las notas de compra anuladas */
        AND COALESCE(c.estado,'') <> 'cancelada'
    ) x GROUP BY 1),
  -- #1262 (REP-6): los meses salen de un calendario, no de los meses con venta.
  -- Un mes con compras, mermas o notas de crédito pero sin ventas entregadas
  -- desaparecía y Σ mensual.compras (la hoja "Compras" del Excel) dejaba de
  -- cerrar contra kpis.compras. El calendario llega hasta hoy (los meses que
  -- ya empezaron, aunque estén vacíos); después de hoy entra sólo el mes que
  -- tenga algo, para no pintar en cero los meses que todavía no llegaron.
  meses AS (SELECT to_char(m, 'YYYY-MM') AS mes
      FROM generate_series(date_trunc('month', p_desde::timestamp),
                           date_trunc('month', LEAST(p_hasta, v_hoy)::timestamp),
                           interval '1 month') AS m
    UNION SELECT mes FROM m_ped UNION SELECT mes FROM m_merma UNION SELECT mes FROM m_compra
    UNION SELECT mes FROM m_desc UNION SELECT mes FROM m_ncv),
  mensual AS (SELECT ms.mes, COALESCE(mp.pedidos,0) AS pedidos,
      COALESCE(mp.venta,0) - COALESCE(mnv.monto,0) AS venta,                 -- REP-D
      COALESCE(mp.venta_real,0) - COALESCE(mnv.real,0) AS venta_real, COALESCE(mp.clientes,0) AS clientes,
      COALESCE(mp.ticket,0) AS ticket,
      COALESCE(mi.cmv,0) AS cmv, COALESCE(mi.bonif,0) AS bonif,
      (COALESCE(mp.venta_real,0) - COALESCE(mnv.real,0) - COALESCE(mi.ingreso_real_sin_costo,0)  -- 1562-b6
       - COALESCE(mi.cmv,0) + COALESCE(md.descuentos,0)) AS margen_real,
      COALESCE(md.descuentos,0) AS descuentos_proveedores,
      COALESCE(mm.mermas,0) AS mermas, COALESCE(mc.compras,0) AS compras,
      COALESCE(mc.compras_transferencias,0) AS compras_transferencias,
      COALESCE(mc.compras_notas_credito,0) AS compras_notas_credito,
      -- 1562-b6: lo sin costo del mes, fuera de su margen (para el % del mes).
      COALESCE(mi.ingreso_sin_costo,0) AS ingreso_sin_costo,
      COALESCE(mnv.monto,0) AS notas_credito_venta
    FROM meses ms LEFT JOIN m_ped mp ON mp.mes=ms.mes LEFT JOIN m_it mi ON mi.mes=ms.mes LEFT JOIN m_merma mm ON mm.mes=ms.mes LEFT JOIN m_compra mc ON mc.mes=ms.mes LEFT JOIN m_desc md ON md.mes=ms.mes LEFT JOIN m_ncv mnv ON mnv.mes=ms.mes),
  v_ent AS (SELECT usuario_id, COUNT(DISTINCT pedido_id) AS pedidos, SUM(subtotal) AS venta,
      SUM(subtotal * (SELECT ps.pct FROM pct_sim ps WHERE ps.id = it.suc_venta) / 100) AS sim_venta,
      SUM(ingreso_real) AS venta_real,
      -- 1562-b6 (#1562, D42): la venta sin costo queda fuera del margen, y aparte.
      COALESCE(SUM(subtotal) FILTER (WHERE NOT sin_costo),0)
        - COALESCE(SUM(cantidad*costo_unit) FILTER (WHERE NOT es_bonificacion),0) AS margen_comercial,
      COALESCE(SUM(ingreso_real) FILTER (WHERE NOT sin_costo),0)
        - COALESCE(SUM(cantidad*costo_unit) FILTER (WHERE NOT es_bonificacion),0) AS margen_real,
      COALESCE(SUM(costo_bonif),0) AS bonif,
      COALESCE(SUM(subtotal) FILTER (WHERE sin_costo AND NOT es_bonificacion),0) AS venta_sin_costo
      FROM it GROUP BY usuario_id),
  v_nc AS (SELECT nc.usuario_id, SUM(nc.total) AS base_nc, SUM(nc.total * ps.pct / 100) AS sim_nc
      FROM nc LEFT JOIN pct_sim ps ON ps.id = nc.sucursal_id GROUP BY nc.usuario_id),
  -- #1262 (REP-2): LEFT. Un pedido sin usuario_id (hay dos de marzo) quedaba
  -- fuera de la lista y Σ vendedores no cerraba contra la venta. Va como
  -- "(sin vendedor)", con id NULL y base de comisión 0: nadie cobra por él
  -- (`nc` ya lo dejaba fuera de kpis.base_comision).
  -- #1727: la venta a empleados de cada vendedor, de las mismas líneas y con las mismas cuentas que
  -- v_ent (con sus notas y el costo con que el reporte ya cuenta el CMV): «Sacarla» resta todo junto y
  -- la venta, el CMV y el margen siguen cerrando entre sí (decisión del dueño 02/12).
  v_emp AS (SELECT usuario_id, SUM(subtotal) AS venta_empleados, COUNT(DISTINCT pedido_id) AS pedidos_empleados,
      SUM(ingreso_real) AS venta_real_empleados,
      COALESCE(SUM(cantidad*costo_unit) FILTER (WHERE NOT es_bonificacion),0) AS cmv_empleados,
      COALESCE(SUM(subtotal) FILTER (WHERE NOT sin_costo),0)
        - COALESCE(SUM(cantidad*costo_unit) FILTER (WHERE NOT es_bonificacion),0) AS margen_comercial_empleados,
      COALESCE(SUM(ingreso_real) FILTER (WHERE NOT sin_costo),0)
        - COALESCE(SUM(cantidad*costo_unit) FILTER (WHERE NOT es_bonificacion),0) AS margen_real_empleados,
      COALESCE(SUM(costo_bonif),0) AS bonif_empleados,
      COALESCE(SUM(subtotal) FILTER (WHERE sin_costo AND NOT es_bonificacion),0) AS venta_sin_costo_empleados
              FROM it WHERE ped_origen IN (SELECT emp.pedido_id FROM emp) GROUP BY usuario_id),
  vendedores AS (SELECT e.usuario_id AS id, COALESCE(pf.nombre, '(sin vendedor)') AS nombre, pf.rol,
      e.pedidos, e.venta, e.venta_real, e.margen_comercial, e.margen_real, e.bonif, e.venta_sin_costo,
      -- #1518 (REP-11): la base es lo entregado (`nc`) también con "Todos". Con
      -- COALESCE(n.base_nc, e.venta), un vendedor con sólo pedidos sin entregar tenía de base su
      -- venta en curso: la venta se reconoce con la entrega.
      CASE WHEN pf.id IS NULL THEN 0 ELSE COALESCE(n.base_nc, 0) END AS base_nc,
      ROUND(COALESCE(e.sim_venta, 0), 2) AS comision_simulada_venta,
      CASE WHEN pf.id IS NULL THEN 0 ELSE ROUND(COALESCE(n.sim_nc, 0), 2) END AS comision_simulada_base,
      -- #1727: lo de la venta a empleados, dentro de cada columna de arriba.
      COALESCE(ve.venta_empleados, 0) AS venta_empleados,
      COALESCE(ve.pedidos_empleados, 0) AS pedidos_empleados,
      COALESCE(ve.venta_real_empleados, 0) AS venta_real_empleados,
      COALESCE(ve.cmv_empleados, 0) AS cmv_empleados,
      COALESCE(ve.margen_comercial_empleados, 0) AS margen_comercial_empleados,
      COALESCE(ve.margen_real_empleados, 0) AS margen_real_empleados,
      COALESCE(ve.bonif_empleados, 0) AS bonif_empleados,
      COALESCE(ve.venta_sin_costo_empleados, 0) AS venta_sin_costo_empleados
    FROM v_ent e LEFT JOIN perfiles pf ON pf.id=e.usuario_id LEFT JOIN v_nc n ON n.usuario_id=e.usuario_id
    LEFT JOIN v_emp ve ON ve.usuario_id IS NOT DISTINCT FROM e.usuario_id),
  categorias AS (SELECT categoria, SUM(subtotal) AS venta,
      SUM(ingreso_real) AS venta_real,
      COALESCE(SUM(subtotal) FILTER (WHERE NOT sin_costo),0)
        - COALESCE(SUM(cantidad*costo_unit) FILTER (WHERE NOT es_bonificacion),0) AS margen_comercial,
      COALESCE(SUM(ingreso_real) FILTER (WHERE NOT sin_costo),0)
        - COALESCE(SUM(cantidad*costo_unit) FILTER (WHERE NOT es_bonificacion),0) AS margen_real,
      COALESCE(SUM(costo_bonif),0) AS bonif, bool_or(sin_costo) AS sin_costo,
      COALESCE(SUM(subtotal) FILTER (WHERE sin_costo AND NOT es_bonificacion),0) AS venta_sin_costo
    FROM it GROUP BY categoria),
  -- #1472 (REP-F-1): por producto y por cliente, no por nombre. Por nombre, "Kiosco " juntaba
  -- 9 clientes en octubre. Las líneas de productos borrados (producto_id NULL) van juntas. En la
  -- Red, el mismo artículo de dos sucursales son dos productos: `sucursal` los distingue. El
  -- empate se desempata por id para que el puesto 10 no dependa del plan. Los pedidos de un
  -- cliente cuentan como kpis.pedidos: todos los del corte de `ped`.
  top_prod AS (SELECT t.producto_id, t.nombre, s.nombre AS sucursal,
      t.unidades, t.venta, t.venta_real, t.margen, t.margen_real
    FROM (SELECT producto_id, MIN(prod_nombre) AS nombre, MIN(prod_sucursal_id) AS sucursal_id,
        COALESCE(SUM(cantidad) FILTER (WHERE NOT es_bonificacion),0) AS unidades, SUM(subtotal) AS venta,
        SUM(ingreso_real) AS venta_real,
        COALESCE(SUM(subtotal) FILTER (WHERE NOT sin_costo),0)
          - COALESCE(SUM(cantidad*costo_unit) FILTER (WHERE NOT es_bonificacion),0) AS margen,
        COALESCE(SUM(ingreso_real) FILTER (WHERE NOT sin_costo),0)
          - COALESCE(SUM(cantidad*costo_unit) FILTER (WHERE NOT es_bonificacion),0) AS margen_real
      FROM it GROUP BY producto_id ORDER BY venta DESC, producto_id NULLS LAST LIMIT 10) t
    LEFT JOIN sucursales s ON s.id = t.sucursal_id
    ORDER BY t.venta DESC, t.producto_id NULLS LAST),
  top_cli AS (SELECT c.id AS cliente_id, COALESCE(NULLIF(c.nombre_fantasia,''), c.razon_social) AS cliente,
      c.razon_social,
      COUNT(DISTINCT p.id) AS pedidos, SUM(p.venta_prod) AS venta -- cargo_4; REP-D: neta de sus NC
    FROM (SELECT id, cliente_id, venta_prod FROM ped
          UNION ALL SELECT NULL, cliente_id, -total FROM nca) p
    JOIN clientes c ON c.id=p.cliente_id GROUP BY c.id ORDER BY venta DESC, c.id LIMIT 10),
  bonif_promos AS (SELECT COALESCE(promo_nombre,'(sin promoción)') AS promocion, prod_nombre AS producto,
      SUM(cantidad) AS unidades, bool_or(es_fraccion) AS es_fraccion,
      COALESCE(SUM(costo_bonif),0) AS costo,
      SUM(CASE WHEN es_fraccion THEN cantidad * precio_lista / unidades_por_bloque
               ELSE cantidad * precio_lista END) AS valor_venta
    FROM it WHERE es_bonificacion GROUP BY 1, 2 HAVING SUM(cantidad) > 0),
  mermas_motivo AS (SELECT motivo, clasificacion,
      SUM(cantidad) AS unidades, COALESCE(SUM(costo_total),0) AS costo
    FROM mv GROUP BY 1, 2),
  -- mig 290 (#845): `cobrado` es solo plata. Por pedido, lo cubierto
  -- (LEAST(monto_pagado, total)) se parte: lo no dinerario cuenta PRIMERO hasta
  -- lo cubierto y el resto es plata. Un sobrepago con mezcla no infla `cobrado`.
  -- cobrado + credito_aplicado + pendiente = Σ total, pedido por pedido.
  cobr_ped AS (
    SELECT LEAST(COALESCE(p.monto_pagado,0), p.total) AS cubierto,
           GREATEST(p.total - COALESCE(p.monto_pagado,0), 0) AS pendiente,
           COALESCE(pq.no_din, 0) AS no_din,
           -- #1747 (decisión del dueño 04/12): el redondeo de sus cobros (+ entró de más, − de menos).
           COALESCE(pq.redondeo, 0) AS redondeo
    FROM ped p
    CROSS JOIN LATERAL (SELECT SUM(pg.monto) FILTER (WHERE pg.forma_pago = ANY(v_formas_no_din)) AS no_din,
                               SUM(pg.redondeo) AS redondeo
                          FROM pagos pg WHERE pg.pedido_id = p.id) pq),
  cobr AS (SELECT COALESCE(SUM(cubierto),0) AS cubierto,
      COALESCE(SUM(GREATEST(LEAST(no_din, cubierto), 0)),0) AS credito_aplicado,
      COALESCE(SUM(cubierto - GREATEST(LEAST(no_din, cubierto), 0) + redondeo),0) AS cobrado,
      -- #1747: cobrado es la plata que entró; lo cancelado con plata es cobrado − redondeo.
      COALESCE(SUM(redondeo),0) AS redondeo,
      COALESCE(SUM(pendiente),0) AS pendiente FROM cobr_ped),
  pagos_ped AS (SELECT COALESCE(NULLIF(pg.forma_pago,''),'(sin dato)') AS forma_pago,
      SUM(pg.monto + pg.redondeo) AS monto, SUM(pg.monto) AS cancelado  -- #1747
    FROM pagos pg JOIN ped ON ped.id = pg.pedido_id GROUP BY 1),
  formas AS (SELECT forma_pago, monto, (forma_pago = ANY(v_formas_no_din)) AS no_dineraria FROM pagos_ped
    UNION ALL
    -- #1747: lo que cubrió el redondeo (de menos, positivo; de más, negativo). Las filas suman lo cubierto.
    SELECT 'redondeo', -c.redondeo, true FROM cobr c WHERE c.redondeo <> 0
    UNION ALL
    SELECT '(sin registro de pago)', c.cubierto - COALESCE((SELECT SUM(cancelado) FROM pagos_ped),0), false
    FROM cobr c
    WHERE c.cubierto - COALESCE((SELECT SUM(cancelado) FROM pagos_ped),0) > 0.01),
  -- cargo_5: metricas de envio sobre la venta con productos (el rechazo total,
  -- venta_prod = 0, no cuenta). venta_total = venta_productos + recaudado.
  k_env AS (SELECT COALESCE(SUM(cargo_efectivo),0) AS recaudado,
      COUNT(*) FILTER (WHERE cargo_envio_estado = 'cobrado' AND cargo_efectivo > 0) AS cobrados,
      COUNT(*) FILTER (WHERE cargo_envio_estado = 'gratis') AS gratis,
      COUNT(*) FILTER (WHERE cargo_envio_estado = 'bonificado') AS bonificados,
      COALESCE(SUM(venta_prod),0) AS venta_productos
    FROM ped WHERE venta_prod > 0),
  -- #1518 (REP-10): el día con año (ISO); el front lo muestra como DD/MM.
  serie AS (SELECT to_char(fecha,'YYYY-MM-DD') AS dia, SUM(venta_prod) AS venta
      FROM (SELECT fecha, venta_prod FROM ped UNION ALL SELECT fecha, -total FROM nca) s  -- REP-D
     GROUP BY fecha ORDER BY fecha)
  SELECT jsonb_build_object(
    'meta', jsonb_build_object('sucursal_id', p_sucursal_id, 'sucursal_nombre', COALESCE(v_nombre,'?'),
      'desde', p_desde, 'hasta', p_hasta, 'generado_at', now(),
      'incluye_no_entregados', p_incluir_no_entregados),
    'kpis', (SELECT jsonb_build_object('venta', kp.venta, 'pedidos', kp.pedidos, 'clientes', kp.clientes, 'ticket', kp.ticket,
        'clientes_nuevos', kn.nuevos, 'cmv', ki.cmv, 'bonif', ki.bonif, 'unidades', ki.unidades,
        'unidades_bonif', ki.unidades_bonif, 'margen_comercial', kp.venta - ki.ingreso_sin_costo - ki.cmv + kd.descuentos,
        'margen_neto', kp.venta - ki.ingreso_sin_costo - ki.cmv - ki.bonif + kd.descuentos, 'base_comision', kc.base_comision, 'comision_pct_default', public._comision_pct_simulacion(v_sucursales),
        'comision_simulacion', jsonb_build_object(
          'por_sucursal', (SELECT count(DISTINCT pct) > 1 FROM pct_sim),
          'base', round(kc.comision_simulada_base, 2),
          'venta', (SELECT round(k_sim.comision_simulada_venta, 2) FROM k_sim)),
        'mermas', km.mermas, 'mermas_perdida', km.mermas_perdida, 'mermas_ajuste', km.mermas_ajuste,
        'mermas_muestra', km.mermas_muestra, 'compras', kcp.compras, 'compras_facturas', kcp.compras_facturas,
        'compras_transferencias', kcp.compras_transferencias, 'ingreso_sin_costo', ki.ingreso_sin_costo,
        'compras_notas_credito', kcp.compras_notas_credito,
        'ingreso_real_sin_costo', ki.ingreso_real_sin_costo, 'venta_bruta', kp.venta_bruta,
        'venta_neta', kp.venta_neta, 'iva_debito', kp.iva_debito,
        'margen_comercial_neto', kp.venta_neta - ki.ingreso_real_sin_costo - ki.cmv + kd.descuentos,
        'venta_real', kp.venta_real,
        'margen_real', kp.venta_real - ki.ingreso_real_sin_costo - ki.cmv + kd.descuentos,
        'margen_real_neto', kp.venta_real - ki.ingreso_real_sin_costo - ki.cmv - ki.bonif + kd.descuentos,
        'descuentos_proveedores', kd.descuentos,
        'notas_credito_venta', kncv.monto, 'notas_credito_venta_n', kncv.n,
        'fc_venta', kp.fc_venta, 'fc_pedidos', kp.fc_pedidos,
        'zz_venta', kp.zz_venta, 'zz_pedidos', kp.zz_pedidos,
        -- 3XB: fuera de `venta`; fc_venta + zz_venta siguen cerrando contra venta.
        -- Como el comparativo es `v_prev->'kpis'`, ahi aparece igual.
        'consumo_interno', jsonb_build_object('monto', kci.monto, 'pedidos', kci.pedidos),
        -- #1727: dentro de venta y de pedidos; aparte para ver la venta sin empleados.
        'empleados', jsonb_build_object(
          'venta', ROUND(COALESCE((SELECT SUM(p.venta_prod) FROM ped p WHERE p.id IN (SELECT emp.pedido_id FROM emp)), 0)
                         - COALESCE((SELECT SUM(n.monto) FROM ncl n WHERE n.pedido_id IN (SELECT emp.pedido_id FROM emp)), 0), 2),
          'pedidos', (SELECT COUNT(*) FROM emp),
          'cmv', (SELECT COALESCE(SUM(ve.cmv_empleados), 0) FROM v_emp ve),
          'bonif', (SELECT COALESCE(SUM(ve.bonif_empleados), 0) FROM v_emp ve),
          'margen_comercial', (SELECT COALESCE(SUM(ve.margen_comercial_empleados), 0) FROM v_emp ve)))
      FROM k_ped kp, k_it ki, k_nc kc, k_merma km, k_compra kcp, k_nuevos kn, k_desc kd, k_ncv kncv, k_ci kci),
    'mensual', (SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.mes),'[]') FROM mensual m),
    'vendedores', (SELECT COALESCE(jsonb_agg(to_jsonb(v) ORDER BY v.venta DESC),'[]') FROM vendedores v),
    'categorias', (SELECT COALESCE(jsonb_agg(to_jsonb(c) ORDER BY c.venta DESC),'[]') FROM categorias c),
    'top_productos', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.venta DESC, t.producto_id NULLS LAST),'[]') FROM top_prod t),
    'top_clientes', (SELECT COALESCE(jsonb_agg(to_jsonb(t) ORDER BY t.venta DESC, t.cliente_id),'[]') FROM top_cli t),
    'bonif_promos', (SELECT COALESCE(jsonb_agg(to_jsonb(b) ORDER BY b.valor_venta DESC),'[]') FROM bonif_promos b),
    'mermas_motivo', (SELECT COALESCE(jsonb_agg(to_jsonb(mm) ORDER BY mm.costo DESC),'[]') FROM mermas_motivo mm),
    'cobranza', jsonb_build_object('formas', (SELECT COALESCE(jsonb_agg(to_jsonb(f) ORDER BY f.monto DESC),'[]') FROM formas f),
      'cobrado', (SELECT cobrado FROM cobr), 'credito_aplicado', (SELECT credito_aplicado FROM cobr),
      'pendiente', (SELECT pendiente FROM cobr),
      -- #1747: Σ pagos.redondeo de las boletas (+ entró de más, − de menos).
      'redondeo', (SELECT redondeo FROM cobr)),
    'serie_diaria', (SELECT COALESCE(jsonb_agg(jsonb_build_array(s.dia, s.venta)),'[]') FROM serie s),
    -- cargo_5: null si en el periodo ningun pedido con productos fue cobrado,
    -- gratis o bonificado (la sucursal no cobra envio: el front no lo muestra).
    'envios', (SELECT CASE WHEN e.cobrados + e.gratis + e.bonificados = 0 THEN NULL
        ELSE jsonb_build_object('recaudado', e.recaudado, 'cobrados', e.cobrados,
          'gratis', e.gratis, 'bonificados', e.bonificados,
          'pct_cobrado', round(e.cobrados::numeric / NULLIF(e.cobrados + e.gratis + e.bonificados, 0), 4),
          'venta_productos', e.venta_productos,
          'venta_total', e.venta_productos + e.recaudado) END
      FROM k_env e),
    'flags', (SELECT jsonb_build_object('ingreso_sin_costo', ki.ingreso_sin_costo,
        'pct_sin_costo', CASE WHEN kp.venta > 0 THEN round(100.0*ki.ingreso_sin_costo/kp.venta,1) ELSE 0 END)
      FROM k_it ki, k_ped kp)
  ) INTO v_result;

  IF p_comparar THEN
    v_prev := public.reporte_gerencial(p_sucursal_id, v_prev_desde, v_prev_hasta, p_incluir_no_entregados, false);
    v_comparativo := (v_prev->'kpis') || jsonb_build_object('desde', v_prev_desde, 'hasta', v_prev_hasta);
  END IF;

  v_venta := (v_result->'kpis'->>'venta')::numeric;
  v_mermas := (v_result->'kpis'->>'mermas')::numeric;
  v_prev_venta := (v_comparativo->>'venta')::numeric;
  v_prev_mermas := (v_comparativo->>'mermas')::numeric;

  IF p_comparar AND COALESCE(v_prev_venta,0) > 0 AND v_venta < v_prev_venta * 0.9 THEN
    v_alertas := v_alertas || jsonb_build_object(
      'severidad', CASE WHEN v_venta < v_prev_venta*0.8 THEN 'critical' ELSE 'warning' END,
      'codigo','venta_caida','titulo','Venta en baja',
      'detalle','Cayó '||round((1 - v_venta/v_prev_venta)*100)::text||'% vs período anterior',
      'valor', v_venta - v_prev_venta, 'seccion','evolucion');
  END IF;

  -- #1518 (REP-1, COB-4): lo vencido es lo de Cuentas por cobrar, con su misma regla
  -- (_cxc_boletas): la entrega más los días de crédito del cliente, descontado el crédito
  -- suelto. Antes era la fecha del pedido más 30 días: en Taco Pozo (7 días) la alerta daba $0.
  SELECT COALESCE(SUM(b.saldo_neto),0), COUNT(DISTINCT b.cliente_id)
    INTO v_cob_venc, v_cob_venc_cli
  FROM public._cxc_boletas(v_sucursales) b
  WHERE b.vencido AND b.saldo_neto > 0;
  IF v_cob_venc > 0 THEN
    v_alertas := v_alertas || jsonb_build_object('severidad','critical','codigo','cobranza_vencida','titulo','Cobranza vencida',
      'detalle', v_cob_venc_cli::text||' cliente(s) con saldo vencido según sus días de crédito',
      'valor', v_cob_venc, 'seccion','cobranza');
  END IF;

  SELECT COUNT(*) INTO v_cli_inact FROM (
    SELECT p.cliente_id FROM pedidos p
    WHERE p.estado='entregado' AND p.canal <> 'cambio' AND p.sucursal_id = ANY(v_sucursales)
      AND p.tipo_factura IS DISTINCT FROM 'VB'  -- 3XB: el vale no es compra (N17)
    GROUP BY p.cliente_id
    HAVING MAX(p.fecha) < v_hoy - 30 AND MAX(p.fecha) >= v_hoy - 90  -- #1250
       AND p.cliente_id IN (SELECT id FROM clientes WHERE activo)  -- 388: la baja no "dejo de comprar"
  ) t;
  IF v_cli_inact > 0 THEN
    v_alertas := v_alertas || jsonb_build_object('severidad','warning','codigo','clientes_inactivos','titulo','Clientes que dejaron de comprar',
      'detalle', v_cli_inact::text||' cliente(s) sin comprar hace +30 días (compraban hasta hace poco)',
      'valor', v_cli_inact, 'seccion','clientes');
  END IF;

  IF p_comparar AND COALESCE(v_prev_mermas,0) > 0 AND v_mermas > v_prev_mermas*1.3 AND v_mermas > 50000 THEN
    v_alertas := v_alertas || jsonb_build_object('severidad','warning','codigo','mermas_alza','titulo','Mermas en alza',
      'detalle','Subieron '||round((v_mermas/v_prev_mermas - 1)*100)::text||'% vs período anterior',
      'valor', v_mermas, 'seccion','mermas');
  END IF;

  SELECT COUNT(*) INTO v_cat_neg FROM jsonb_array_elements(v_result->'categorias') c WHERE (c->>'margen_comercial')::numeric < 0;
  IF v_cat_neg > 0 THEN
    v_alertas := v_alertas || jsonb_build_object('severidad','warning','codigo','margen_categoria_negativo','titulo','Categorías con margen negativo',
      'detalle', v_cat_neg::text||' categoría(s) con margen comercial negativo',
      'valor', v_cat_neg, 'seccion','categorias');
  END IF;

  IF (v_result->'flags'->>'pct_sin_costo')::numeric >= 1 THEN
    v_alertas := v_alertas || jsonb_build_object('severidad','info','codigo','productos_sin_costo','titulo','Productos sin costo',
      'detalle', (v_result->'flags'->>'pct_sin_costo')::text||'% de la venta es de productos sin costo, que queda fuera del margen',
      'valor', (v_result->'flags'->>'ingreso_sin_costo')::numeric, 'seccion','categorias');
  END IF;

  SELECT COALESCE(jsonb_agg(a ORDER BY array_position(ARRAY['critical','warning','info'], a->>'severidad')), '[]'::jsonb)
    INTO v_alertas FROM jsonb_array_elements(v_alertas) a;

  v_result := v_result || jsonb_build_object('comparativo', COALESCE(v_comparativo,'null'::jsonb), 'alertas', v_alertas);
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reporte_ventas_por_cliente(p_desde date, p_hasta date, p_preventista_id uuid DEFAULT NULL::uuid, p_sucursal_id bigint DEFAULT NULL::bigint, p_sin_empleados boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursales   bigint[];
  v_asignadas    bigint[];
  v_nombre       text;
  v_prev_nombre  text;
  v_result       jsonb;
  v_es_servicio  boolean := (auth.uid() IS NULL);
  v_rol          text;
BEGIN
  IF p_desde IS NULL OR p_hasta IS NULL THEN
    RAISE EXCEPTION 'Se requieren las fechas desde y hasta';
  END IF;
  IF p_desde > p_hasta THEN
    RAISE EXCEPTION 'La fecha desde (%) es posterior a la fecha hasta (%)', p_desde, p_hasta;
  END IF;

  -- ---- Guard (idéntico a reporte_valuacion_inventario) -------------------
  IF NOT v_es_servicio THEN
    IF NOT public.es_encargado_o_admin() THEN
      RAISE EXCEPTION 'Acceso denegado: se requiere rol admin o encargado';
    END IF;
    SELECT array_agg(sucursal_id) INTO v_asignadas
      FROM usuario_sucursales WHERE usuario_id = auth.uid();
    IF v_asignadas IS NULL THEN
      RAISE EXCEPTION 'Acceso denegado: el usuario no tiene sucursales asignadas';
    END IF;
  END IF;

  IF p_sucursal_id IS NULL THEN
    v_sucursales := public._sucursales_red();  -- #1262 (REP-8)
    v_nombre := 'Red (consolidado)';
  ELSE
    IF NOT v_es_servicio AND NOT (p_sucursal_id = ANY(v_asignadas)) THEN
      RAISE EXCEPTION 'Acceso denegado: la sucursal % no está asignada al usuario', p_sucursal_id;
    END IF;
    v_sucursales := ARRAY[p_sucursal_id];
    SELECT nombre INTO v_nombre FROM sucursales WHERE id = p_sucursal_id;
  END IF;

  IF v_sucursales IS NULL OR array_length(v_sucursales, 1) IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado: sin sucursales disponibles para el usuario';
  END IF;

  IF p_preventista_id IS NOT NULL THEN
    -- #1334: el nombre sale si es de las sucursales del reporte, o si vendió en
    -- ellas (el que se fue sigue en el desplegable de vendedores). Un perfil
    -- ajeno da lo mismo que un id que no existe.
    SELECT pf.nombre INTO v_prev_nombre
      FROM perfiles pf
     WHERE pf.id = p_preventista_id
       AND (auth.uid() IS NULL
            OR EXISTS (SELECT 1 FROM usuario_sucursales us
                        WHERE us.usuario_id = p_preventista_id
                          AND us.sucursal_id = ANY(v_sucursales))
            OR EXISTS (SELECT 1 FROM pedidos pe
                        WHERE pe.usuario_id = p_preventista_id
                          AND pe.sucursal_id = ANY(v_sucursales)));
  END IF;

  -- ---- Datos --------------------------------------------------------------
  WITH ventana AS (
    -- El período/sucursal SIN el filtro de preventista. De acá sale la lista de
    -- vendedores del desplegable.
    -- cargo_4: la venta es de productos (el envio no es compra del cliente).
    SELECT pe.id, pe.cliente_id, GREATEST(pe.total - pe.cargo_envio, 0) AS total,
           public._dia_de_venta(pe.estado, pe.fecha, pe.fecha_entrega) AS fecha, pe.usuario_id
    FROM pedidos pe
    WHERE pe.estado = 'entregado'
      AND COALESCE(pe.canal, 'app') <> 'cambio'
      -- 3XB: el vale blanco (consumo interno) no entra al ranking de clientes
      -- ni al de vendedores. bot_ranking_clientes lo hereda (BOT-B).
      AND pe.tipo_factura IS DISTINCT FROM 'VB'
      AND public._dia_de_venta(pe.estado, pe.fecha, pe.fecha_entrega) BETWEEN p_desde AND p_hasta
      AND pe.sucursal_id = ANY(v_sucursales)
      -- #1727: «Sacarla» deja afuera la venta a empleados (por defecto la cuenta: decisión del dueño).
      AND NOT (p_sin_empleados AND public._es_venta_a_empleado(pe.cliente_id, pe.fecha))
    UNION ALL
    -- REP-D (#1545, D44): cada nota de crédito resta del cliente, del vendedor de
    -- la boleta y del mes de venta de la boleta. No es un pedido (id NULL).
    SELECT NULL::bigint, n.cliente_id, -SUM(n.monto), n.fecha, n.usuario_id
      FROM public._ventas_nc(v_sucursales, p_desde, p_hasta) n
     -- #1727: la nota de una boleta a un empleado sale con su boleta.
     WHERE NOT (p_sin_empleados
                AND n.pedido_id IN (SELECT pe2.id FROM pedidos pe2
                                     WHERE pe2.cliente_id IN (SELECT v.cliente_id FROM public.empleado_cliente_vinculos v)
                                       AND public._es_venta_a_empleado(pe2.cliente_id, pe2.fecha)))
     GROUP BY n.nota_credito_id, n.cliente_id, n.fecha, n.usuario_id
  ),
  vendedores AS (
    SELECT v.usuario_id AS id,
           CASE WHEN v.usuario_id IS NULL THEN '(sin vendedor)'  -- #1315 (ASG-6)
                ELSE COALESCE(NULLIF(btrim(per.nombre), ''), '(sin nombre)') END AS nombre,
           COUNT(v.id)::int AS pedidos,
           SUM(v.total)  AS total
    FROM ventana v
    LEFT JOIN perfiles per ON per.id = v.usuario_id
    GROUP BY v.usuario_id, per.nombre
  ),
  base AS (
    SELECT
      v.id AS pedido_id,
      v.cliente_id,
      v.total,
      to_char(v.fecha, 'YYYY-MM') AS mes,
      CASE
        WHEN v.cliente_id IS NULL THEN '(sin cliente asignado)'
        ELSE COALESCE(
               NULLIF(btrim(c.nombre_fantasia), ''),
               NULLIF(btrim(c.razon_social), ''),
               '(sin nombre)')
      END AS nombre,
      c.codigo,
      -- #1518 (REP-6): la zona va por id. Por nombre, la Red sumaba en una fila las zonas
      -- homónimas de dos sucursales. La sucursal de la zona las distingue en pantalla.
      z.id AS zona_id,
      COALESCE(z.nombre, 'SIN ZONA') AS zona,
      zs.nombre AS zona_sucursal
    FROM ventana v
    LEFT JOIN clientes c ON c.id = v.cliente_id
    LEFT JOIN zonas    z ON z.id = c.zona_id
    LEFT JOIN sucursales zs ON zs.id = z.sucursal_id
    WHERE p_preventista_id IS NULL OR v.usuario_id = p_preventista_id
  ),
  por_cliente AS (
    SELECT cliente_id, nombre, codigo, zona_id, zona, zona_sucursal,
           COUNT(pedido_id)::int AS pedidos,
           SUM(total)    AS total
    FROM base
    GROUP BY cliente_id, nombre, codigo, zona_id, zona, zona_sucursal
  ),
  mes_por_cliente AS (
    SELECT cliente_id, jsonb_object_agg(mes, total) AS por_mes
    FROM (SELECT cliente_id, mes, SUM(total) AS total FROM base GROUP BY cliente_id, mes) t
    GROUP BY cliente_id
  ),
  -- por_zona se arma sobre por_cliente y no sobre base: así la fila
  -- "(sin cliente asignado)" cuenta como un cliente y los totales de las dos
  -- vistas dan exactamente lo mismo.
  por_zona AS (
    SELECT zona_id, zona, zona_sucursal,
           (COUNT(*) FILTER (WHERE pedidos > 0))::int AS clientes,
           SUM(pedidos)::int  AS pedidos,
           SUM(total)         AS total
    FROM por_cliente
    GROUP BY zona_id, zona, zona_sucursal
  )
  SELECT jsonb_build_object(
    'meta', jsonb_build_object(
      'desde',              p_desde,
      'hasta',              p_hasta,
      'preventista_id',     p_preventista_id,
      'preventista_nombre', COALESCE(v_prev_nombre, 'Todos'),
      'sucursal_id',        p_sucursal_id,
      'sucursal_nombre',    v_nombre,
      'generado_at',        now(),
      'criterio',           'Pedidos entregados, por fecha de entrega (los cargados antes del 1/8/2026, por la del pedido), atribuidos a quien los cargó. Excluye cancelados, cambios/devoluciones y vales blancos (consumo interno). Restan las notas de crédito, en la fecha de su boleta.'
                            || CASE WHEN p_sin_empleados
                                    THEN ' Sin la venta a empleados.'
                                    ELSE '' END,
      'sin_empleados',      p_sin_empleados
    ),
    'meses', COALESCE((SELECT jsonb_agg(m ORDER BY m) FROM (SELECT DISTINCT mes AS m FROM base) x), '[]'::jsonb),
    'vendedores', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', vd.id, 'nombre', vd.nombre, 'pedidos', vd.pedidos, 'total', vd.total
             ) ORDER BY vd.total DESC)
      FROM vendedores vd
    ), '[]'::jsonb),
    'totales', jsonb_build_object(
      'clientes', (SELECT (COUNT(*) FILTER (WHERE pedidos > 0))::int FROM por_cliente),
      'pedidos',  (SELECT COALESCE(SUM(pedidos),0)::int FROM por_cliente),
      'total',    (SELECT COALESCE(SUM(total),0)        FROM por_cliente)
    ),
    'clientes', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'cliente_id', pc.cliente_id,
               'codigo',     pc.codigo,
               'nombre',     pc.nombre,
               'zona',       pc.zona,
               'pedidos',    pc.pedidos,
               'total',      pc.total,
               'por_mes',    COALESCE(mc.por_mes, '{}'::jsonb)
             ) ORDER BY pc.total DESC, pc.nombre)
      FROM por_cliente pc
      LEFT JOIN mes_por_cliente mc ON mc.cliente_id IS NOT DISTINCT FROM pc.cliente_id
    ), '[]'::jsonb),
    'zonas', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'zona_id',         pz.zona_id,
               'zona',            pz.zona,
               'sucursal',        pz.zona_sucursal,
               'clientes',        pz.clientes,
               'pedidos',         pz.pedidos,
               'total',           pz.total,
               'ticket_promedio', CASE WHEN pz.pedidos > 0 THEN round(pz.total / pz.pedidos, 2) ELSE 0 END
             ) ORDER BY pz.total DESC)
      FROM por_zona pz
    ), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reporte_ventas_por_preventista(p_desde date DEFAULT NULL::date, p_hasta date DEFAULT NULL::date, p_sucursal_id bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursales  bigint[];
  v_asignadas   bigint[];
  v_es_servicio boolean := (auth.uid() IS NULL);
  v_rol         text;
  v_out         jsonb;
BEGIN
  -- 1562-b9 (#1562): sin fechas es «todo» (el front lo pide así); desde después
  -- de hasta daba ceros sin decir por qué.
  IF p_desde > p_hasta THEN
    RAISE EXCEPTION 'La fecha desde (%) es posterior a la fecha hasta (%)', p_desde, p_hasta
      USING ERRCODE = '22023';
  END IF;
  IF NOT v_es_servicio THEN
    IF NOT public.es_encargado_o_admin() THEN
      RAISE EXCEPTION 'Acceso denegado: se requiere rol admin o encargado';
    END IF;
    SELECT array_agg(sucursal_id) INTO v_asignadas
      FROM usuario_sucursales WHERE usuario_id = auth.uid();
    IF v_asignadas IS NULL THEN
      RAISE EXCEPTION 'Acceso denegado: el usuario no tiene sucursales asignadas';
    END IF;
  END IF;

  IF p_sucursal_id IS NULL THEN
    v_sucursales := public._sucursales_red();  -- #1262 (REP-8)
  ELSE
    -- #982: la sucursal pedida tiene que ser una de las asignadas.
    IF NOT v_es_servicio AND NOT (p_sucursal_id = ANY(v_asignadas)) THEN
      RAISE EXCEPTION 'Acceso denegado: la sucursal % no está asignada al usuario', p_sucursal_id
        USING ERRCODE = '42501';
    END IF;
    v_sucursales := ARRAY[p_sucursal_id];
  END IF;

  WITH ped AS (
    -- cargo_4: totalVentas es de productos; pagado y pendiente siguen con total.
    SELECT p.id, p.usuario_id, p.total, p.estado,
           GREATEST(p.total - p.cargo_envio, 0) AS venta_prod,
           COALESCE(p.monto_pagado,0) AS monto_pagado,
           -- #1727: venta a empleados (el cliente es de una ficha de empleado).
           public._es_venta_a_empleado(p.cliente_id, p.fecha) AS interno
    FROM pedidos p
    WHERE p.estado = 'entregado'
      AND p.canal <> 'cambio'
      -- 3XB: el vale blanco no es venta, y su monto_pagado (= total por
      -- construccion) tampoco es plata cobrada: fuera de totalVentas y de
      -- totalPagado juntos. bot_ventas_por_preventista lo hereda (BOT-B).
      AND p.tipo_factura IS DISTINCT FROM 'VB'
      AND p.sucursal_id = ANY(v_sucursales)
      AND (p_desde IS NULL OR public._dia_de_venta(p.estado, p.fecha, p.fecha_entrega) >= p_desde)
      AND (p_hasta IS NULL OR public._dia_de_venta(p.estado, p.fecha, p.fecha_entrega) <= p_hasta)
      -- #1297: un pedido sin usuario_id también es venta: va como "(sin vendedor)".
  ),
  -- 1597-b1 (#1597): «Pagado» es plata. Lo pagado con una forma no dineraria (la
  -- nota de crédito, el adelanto de sueldo: las de `formas_pago()`, #1249) cancela
  -- deuda pero no es plata.
  no_din AS (
    SELECT pg.pedido_id, SUM(pg.monto) AS monto
      FROM pagos pg
     WHERE pg.pedido_id IN (SELECT ped.id FROM ped)
       AND pg.forma_pago IN (SELECT f.forma FROM public.formas_pago() f WHERE NOT f.dineraria)
     GROUP BY pg.pedido_id
  ),
  -- #1747 (decisión del dueño 04/12): el redondeo de los cobros de cada boleta (+ entró de más, − de menos).
  redondeos AS (
    SELECT pg.pedido_id, SUM(pg.redondeo) AS redondeo
      FROM pagos pg
     WHERE pg.pedido_id IN (SELECT ped.id FROM ped)
       AND pg.redondeo <> 0
     GROUP BY pg.pedido_id
  ),
  pagado AS (
    -- #1747: la plata que entró (lo cancelado con plata más el redondeo).
    SELECT ped.id,
           ped.monto_pagado - LEAST(COALESCE(nd.monto, 0), ped.monto_pagado) + COALESCE(rd.redondeo, 0) AS plata,
           COALESCE(rd.redondeo, 0) AS redondeo
      FROM ped LEFT JOIN no_din nd ON nd.pedido_id = ped.id
               LEFT JOIN redondeos rd ON rd.pedido_id = ped.id
  ),
  por_usuario AS (
    SELECT x.usuario_id,
           SUM(x.venta)     AS total_ventas,
           SUM(x.pedidos)   AS cantidad_pedidos,
           SUM(x.pagado)    AS total_pagado,
           SUM(x.pendiente) AS total_pendiente,
           SUM(x.redondeo)  AS total_redondeo,  -- #1747
           -- #1727: la venta a empleados (neta de sus notas) y sus boletas. La venta las sigue
           -- contando (decisión del dueño 28/11); el filtro «Sacarla» las resta en el front.
           SUM(x.venta_emp)   AS venta_empleados,
           SUM(x.pedidos_emp) AS pedidos_empleados
      FROM (SELECT ped.usuario_id, ped.venta_prod AS venta, 1 AS pedidos, pg.plata AS pagado,
                   GREATEST(0, ped.total - ped.monto_pagado) AS pendiente,
                   CASE WHEN ped.interno THEN ped.venta_prod ELSE 0 END AS venta_emp,
                   ped.interno::int AS pedidos_emp, pg.redondeo
              FROM ped JOIN pagado pg ON pg.id = ped.id
            UNION ALL
            -- REP-D (#1545, D44): las notas de crédito restan de la venta del
            -- vendedor de la boleta, en el día de venta de la boleta. No son pedidos.
            SELECT n.usuario_id, -n.monto, 0, 0, 0,
                   -- #1727: la nota de una boleta a un empleado sale con ella.
                   CASE WHEN n.pedido_id IN (SELECT ped.id FROM ped WHERE ped.interno) THEN -n.monto ELSE 0 END, 0, 0
              FROM public._ventas_nc(v_sucursales, COALESCE(p_desde, '-infinity'::date),
                                     COALESCE(p_hasta, 'infinity'::date)) n) x
     GROUP BY x.usuario_id
  )
  SELECT COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id',                pu.usuario_id,
      'nombre',            CASE WHEN pu.usuario_id IS NULL THEN '(sin vendedor)'
                                ELSE COALESCE(pf.nombre, 'Usuario desconocido') END,
      'email',             COALESCE(pf.email, 'N/A'),
      'totalVentas',       ROUND(pu.total_ventas,2),
      'cantidadPedidos',   pu.cantidad_pedidos,
      'totalPagado',       ROUND(pu.total_pagado,2),
      'totalPendiente',    ROUND(pu.total_pendiente,2),
      -- #1747: totalPagado − totalRedondeo es lo cancelado con plata.
      'totalRedondeo',     ROUND(pu.total_redondeo,2),
      'ventasEmpleados',   ROUND(pu.venta_empleados,2),
      'pedidosEmpleados',  pu.pedidos_empleados
    ) ORDER BY pu.total_ventas DESC)
    FROM por_usuario pu
    LEFT JOIN perfiles pf ON pf.id = pu.usuario_id
  ), '[]'::jsonb) INTO v_out;

  RETURN v_out;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reporte_rentabilidad(p_desde date DEFAULT NULL::date, p_hasta date DEFAULT NULL::date, p_sucursal_id bigint DEFAULT NULL::bigint, p_combos text DEFAULT 'incluir'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursales  bigint[];
  v_asignadas   bigint[];
  v_es_servicio boolean := (auth.uid() IS NULL);
  v_rol         text;
  v_out         jsonb;
BEGIN
  -- 1562-b9 (#1562): sin fechas es «todo» (el front lo pide así); desde después
  -- de hasta daba ceros sin decir por qué.
  IF p_desde > p_hasta THEN
    RAISE EXCEPTION 'La fecha desde (%) es posterior a la fecha hasta (%)', p_desde, p_hasta
      USING ERRCODE = '22023';
  END IF;
  IF p_combos IS NULL OR p_combos NOT IN ('incluir', 'excluir', 'solo') THEN
    RAISE EXCEPTION 'p_combos invalido: %. Valores: incluir, excluir, solo', p_combos;
  END IF;

  IF NOT v_es_servicio THEN
    IF NOT public.es_encargado_o_admin() THEN
      RAISE EXCEPTION 'Acceso denegado: se requiere rol admin o encargado';
    END IF;
    SELECT array_agg(sucursal_id) INTO v_asignadas
      FROM usuario_sucursales WHERE usuario_id = auth.uid();
    IF v_asignadas IS NULL THEN
      RAISE EXCEPTION 'Acceso denegado: el usuario no tiene sucursales asignadas';
    END IF;
  END IF;

  IF p_sucursal_id IS NULL THEN
    v_sucursales := public._sucursales_red();  -- #1262 (REP-8)
  ELSE
    IF NOT v_es_servicio AND NOT (p_sucursal_id = ANY(v_asignadas)) THEN
      RAISE EXCEPTION 'Acceso denegado: la sucursal % no está asignada al usuario', p_sucursal_id
        USING ERRCODE = '42501';
    END IF;
    v_sucursales := ARRAY[p_sucursal_id];
  END IF;

  WITH ped AS (
    SELECT p.id, p.tipo_factura
    FROM pedidos p
    WHERE p.estado = 'entregado'
      AND p.canal <> 'cambio'
      AND p.tipo_factura IS DISTINCT FROM 'VB'
      AND p.sucursal_id = ANY(v_sucursales)
      AND (p_desde IS NULL OR public._dia_de_venta(p.estado, p.fecha, p.fecha_entrega) >= p_desde)
      AND (p_hasta IS NULL OR public._dia_de_venta(p.estado, p.fecha, p.fecha_entrega) <= p_hasta)
  ),
  it AS (
    SELECT pi.pedido_id,
           pi.producto_id,
           COALESCE(prod.nombre, '(producto borrado)') AS nombre,  -- #1262 (REP-1)
           prod.codigo,
           (pi.combo_id IS NOT NULL) AS en_combo,
           COALESCE(pi.es_bonificacion, false) AS es_regalo,
           pi.cantidad,
           -- #1363: el regalo en bloques. Un fraccionado guarda partes de un bloque;
           -- se dividen por el mismo factor que divide su costo (#1297).
           CASE WHEN pi.es_bonificacion
                THEN pi.cantidad::numeric / public.factor_bonificacion(pi.unidades_por_bloque_al_crear,
                       public._regalo_modo_del_pedido(pi.pedido_id, pi.promocion_id, pi.sucursal_id), pr.unidades_por_bloque)
                ELSE 0 END AS bloques_regalo,
           COALESCE(pi.subtotal, pi.cantidad * pi.precio_unitario) AS subtotal,
           pi.cantidad * COALESCE(
             pi.ingreso_real_unitario,
             CASE WHEN ped.tipo_factura = 'FC'
                  THEN COALESCE(pi.neto_unitario, pi.precio_unitario)
                  WHEN ped.tipo_factura = 'VB'
                  THEN pi.precio_unitario
                  ELSE pi.precio_unitario END
           ) AS ingreso_real,
           pi.cantidad * COALESCE(pi.iva_unitario, 0)                AS iva,
           pi.cantidad * COALESCE(pi.impuestos_internos_unitario, 0) AS imp_internos,
           -- #1262 (REP-7): la cascada es costo_valuacion, no una copia (a la
           -- copia le faltaba el NULLIF de costo_sin_iva = 0). NULL = sin costo.
           pi.cantidad * public.costo_valuacion(pi.costo_unitario_al_crear, prod.costo_promedio,
             prod.costo_real, prod.costo_sin_iva, prod.impuestos_internos)
             -- #1297 (REP-N1): el regalo se divide como en reporte_gerencial (227),
             -- así costos = cmv + bonif. El factor es >= 1 y NULL sigue siendo NULL.
             / CASE WHEN pi.es_bonificacion
                    THEN public.factor_bonificacion(pi.unidades_por_bloque_al_crear,
                           public._regalo_modo_del_pedido(pi.pedido_id, pi.promocion_id, pi.sucursal_id), pr.unidades_por_bloque)
                    ELSE 1 END AS costo
    FROM ped
    JOIN pedido_items pi ON pi.pedido_id = ped.id
    LEFT JOIN productos prod ON prod.id = pi.producto_id  -- #1262 (REP-1)
    LEFT JOIN promociones pr ON pr.id = pi.promocion_id
    WHERE p_combos = 'incluir'
       OR (p_combos = 'excluir' AND pi.combo_id IS NULL)
       OR (p_combos = 'solo' AND pi.combo_id IS NOT NULL)
  ),
  por_producto AS (
    SELECT it.producto_id, it.nombre, it.codigo,
           -- #1363: "Vendido" sin regalos, como `unidades` de reporte_gerencial. El
           -- regalo va aparte, en bloques; su costo sigue en `costos`.
           SUM(it.cantidad)     FILTER (WHERE NOT it.es_regalo) AS cantidad_vendida,
           SUM(it.bloques_regalo) AS bloques_regalo,
           SUM(it.ingreso_real) AS ingresos,
           SUM(COALESCE(it.costo,0)) AS costos,
           SUM(it.cantidad)     FILTER (WHERE it.en_combo AND NOT it.es_regalo)     AS cant_combo,
           SUM(it.ingreso_real) FILTER (WHERE it.en_combo)     AS ing_combo,
           SUM(COALESCE(it.costo,0)) FILTER (WHERE it.en_combo) AS cos_combo,
           SUM(it.cantidad)     FILTER (WHERE NOT it.en_combo AND NOT it.es_regalo) AS cant_fuera,
           SUM(it.ingreso_real) FILTER (WHERE NOT it.en_combo) AS ing_fuera,
           SUM(COALESCE(it.costo,0)) FILTER (WHERE NOT it.en_combo) AS cos_fuera,
           -- #1262 (REP-7): "sin costo" es costo_valuacion IS NULL. Su costo
           -- sigue contando 0, pero ahora se marca.
           bool_or(it.costo IS NULL) AS sin_costo,
           SUM(it.ingreso_real) FILTER (WHERE it.costo IS NULL) AS ing_sin_costo,
           SUM(it.ingreso_real) FILTER (WHERE it.costo IS NULL AND it.en_combo)     AS ing_sin_costo_combo,
           SUM(it.ingreso_real) FILTER (WHERE it.costo IS NULL AND NOT it.en_combo) AS ing_sin_costo_fuera
    FROM it GROUP BY it.producto_id, it.nombre, it.codigo
  )
  SELECT jsonb_build_object(
    'productos', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
        'id',               pp.producto_id,
        'nombre',           pp.nombre,
        'codigo',           pp.codigo,
        'sinCosto',         pp.sin_costo,
        'cantidadVendida',  COALESCE(pp.cantidad_vendida, 0),
        'cantidadRegalada', ROUND(pp.bloques_regalo, 2),
        'ingresos',         ROUND(pp.ingresos,2),
        'costos',           ROUND(pp.costos,2),
        -- 1562-b6 (#1562, D42): el ingreso sin costo queda fuera del margen; va
        -- aparte (sinCosto, ingresosSinCosto).
        'margen',           ROUND(pp.ingresos - COALESCE(pp.ing_sin_costo, 0) - pp.costos, 2),
        'margenPorcentaje', CASE WHEN pp.ingresos - COALESCE(pp.ing_sin_costo, 0) > 0
                                 THEN ROUND((pp.ingresos - COALESCE(pp.ing_sin_costo, 0) - pp.costos)
                                            / (pp.ingresos - COALESCE(pp.ing_sin_costo, 0)) * 100, 2)
                                 ELSE 0 END,
        'fueraDeCombo', jsonb_build_object(
          'cantidad', COALESCE(pp.cant_fuera, 0),
          'ingresos', ROUND(COALESCE(pp.ing_fuera, 0), 2),
          'costos',   ROUND(COALESCE(pp.cos_fuera, 0), 2),
          'margen',   ROUND(COALESCE(pp.ing_fuera, 0) - COALESCE(pp.ing_sin_costo_fuera, 0)
                            - COALESCE(pp.cos_fuera, 0), 2)),
        'dentroDeCombo', jsonb_build_object(
          'cantidad', COALESCE(pp.cant_combo, 0),
          'ingresos', ROUND(COALESCE(pp.ing_combo, 0), 2),
          'costos',   ROUND(COALESCE(pp.cos_combo, 0), 2),
          'margen',   ROUND(COALESCE(pp.ing_combo, 0) - COALESCE(pp.ing_sin_costo_combo, 0)
                            - COALESCE(pp.cos_combo, 0), 2))
      ) ORDER BY (pp.ingresos - COALESCE(pp.ing_sin_costo, 0) - pp.costos) DESC)
      FROM por_producto pp
    ), '[]'::jsonb),
    'totales', (
      SELECT jsonb_build_object(
        'ingresosTotales',   COALESCE(ROUND(SUM(ingresos),2),0),
        'costosTotales',     COALESCE(ROUND(SUM(costos),2),0),
        'margenTotal',       COALESCE(ROUND(SUM(ingresos) - COALESCE(SUM(ing_sin_costo), 0) - SUM(costos), 2), 0),
        'margenPorcentaje',  CASE WHEN COALESCE(SUM(ingresos), 0) - COALESCE(SUM(ing_sin_costo), 0) > 0
                                  THEN ROUND((SUM(ingresos) - COALESCE(SUM(ing_sin_costo), 0) - SUM(costos))
                                             / (SUM(ingresos) - COALESCE(SUM(ing_sin_costo), 0)) * 100, 2)
                                  ELSE 0 END,
        'cantidadPedidos',   CASE WHEN p_combos = 'incluir'
                                  THEN (SELECT COUNT(*) FROM ped)
                                  ELSE (SELECT COUNT(DISTINCT pedido_id) FROM it) END,
        'ventasBrutas',      (SELECT COALESCE(ROUND(SUM(subtotal),2),0) FROM it),
        'ivaDiscriminado',   (SELECT COALESCE(ROUND(SUM(iva),2),0) FROM it),
        'impuestosInternos', (SELECT COALESCE(ROUND(SUM(imp_internos),2),0) FROM it),
        -- #1518 (REP-2): un solo neto. Netas = brutas − IVA − II, y es el ingreso del margen
        -- (FC: sin IVA; ZZ: el final). Antes era Σ neto_unitario, el neto teórico de la ZZ
        -- (precio / 1,21): en octubre dejaba 7,6 M sin explicar en la sucursal 1.
        'ventasNetas',       (SELECT COALESCE(ROUND(SUM(subtotal),2),0) - COALESCE(ROUND(SUM(iva),2),0)
                                     - COALESCE(ROUND(SUM(imp_internos),2),0) FROM it),
        'ingresosSinCosto',  COALESCE(ROUND(SUM(ing_sin_costo),2),0),
        'unidadesVendidas',  COALESCE(SUM(cantidad_vendida),0),
        'unidadesRegaladas', COALESCE(ROUND(SUM(bloques_regalo),2),0)
      ) FROM por_producto
    )
  ) INTO v_out;

  RETURN v_out;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reporte_bonificaciones(p_desde date, p_hasta date, p_sucursal_id bigint DEFAULT NULL::bigint, p_limite_detalle integer DEFAULT 2000)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursales  bigint[];
  v_asignadas   bigint[];
  v_es_servicio boolean := (auth.uid() IS NULL);
  v_rol         text;
  v_nombre      text;
  v_limite      integer := LEAST(GREATEST(COALESCE(p_limite_detalle, 2000), 1), 5000);
  v_out         jsonb;
BEGIN
  IF p_desde IS NULL OR p_hasta IS NULL OR p_desde > p_hasta THEN
    RAISE EXCEPTION 'Rango de fechas inválido';
  END IF;

  IF NOT v_es_servicio THEN
    IF NOT public.es_encargado_o_admin() THEN
      RAISE EXCEPTION 'Acceso denegado: se requiere rol admin o encargado';
    END IF;
    SELECT array_agg(sucursal_id) INTO v_asignadas
      FROM usuario_sucursales WHERE usuario_id = auth.uid();
    IF v_asignadas IS NULL THEN
      RAISE EXCEPTION 'Acceso denegado: el usuario no tiene sucursales asignadas';
    END IF;
  END IF;

  IF p_sucursal_id IS NULL THEN
    v_sucursales := public._sucursales_red();
    v_nombre := 'Red (consolidado)';
  ELSE
    IF NOT v_es_servicio AND NOT (p_sucursal_id = ANY(v_asignadas)) THEN
      RAISE EXCEPTION 'Acceso denegado: la sucursal % no esta asignada al usuario', p_sucursal_id;
    END IF;
    v_sucursales := ARRAY[p_sucursal_id];
    SELECT nombre INTO v_nombre FROM sucursales WHERE id = p_sucursal_id;
  END IF;
  IF v_sucursales IS NULL OR array_length(v_sucursales, 1) IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado: sin sucursales disponibles para el usuario';
  END IF;

  WITH
  ped AS (
    SELECT id, public._dia_de_venta(estado, fecha, fecha_entrega) AS fecha, sucursal_id, cliente_id, usuario_id,
           GREATEST(total - cargo_envio, 0) AS venta_prod
      FROM pedidos
     WHERE estado = 'entregado' AND canal <> 'cambio'
       AND tipo_factura IS DISTINCT FROM 'VB'
       AND public._dia_de_venta(estado, fecha, fecha_entrega) BETWEEN p_desde AND p_hasta
       AND sucursal_id = ANY(v_sucursales)
  ),
  lin AS (
    SELECT p.id AS pedido_id, p.fecha, p.sucursal_id, p.cliente_id, p.usuario_id,
           pi.promocion_id, pr.nombre AS promo_nombre,
           pi.producto_id, COALESCE(prod.nombre, '(producto borrado)') AS prod_nombre,
           prod.codigo AS prod_codigo,
           pi.cantidad, f.factor, (f.factor > 1) AS es_fraccion,
           -- cantidad y factor son integer: sin el cast, 6 botellas de un fardo de 12 dan 0 bultos.
           pi.cantidad::numeric / f.factor AS bultos,
           f.costo_unit,
           COALESCE(pi.cantidad * f.costo_unit / f.factor, 0) AS costo,
           pi.cantidad * COALESCE(prod.precio, 0) / f.factor AS valor_venta,
           (f.costo_unit IS NULL) AS sin_costo
      FROM ped p
      JOIN pedido_items pi ON pi.pedido_id = p.id AND pi.es_bonificacion
      LEFT JOIN productos prod ON prod.id = pi.producto_id
      LEFT JOIN promociones pr ON pr.id = pi.promocion_id
      CROSS JOIN LATERAL (
        SELECT public.factor_bonificacion(
                 pi.unidades_por_bloque_al_crear,
                 CASE WHEN pi.unidades_por_bloque_al_crear IS NULL AND pi.promocion_id IS NOT NULL
                      THEN public._regalo_modo_del_pedido(pi.pedido_id, pi.promocion_id, pi.sucursal_id) END,
                 pr.unidades_por_bloque) AS factor,
               public.costo_valuacion(pi.costo_unitario_al_crear, prod.costo_promedio, prod.costo_real,
                                      prod.costo_sin_iva, prod.impuestos_internos) AS costo_unit
      ) f
     WHERE pi.cantidad <> 0
  ),
  tot AS (
    SELECT COUNT(*) AS lineas,
           COUNT(DISTINCT pedido_id) AS pedidos_con_bonif,
           COUNT(DISTINCT cliente_id) AS clientes_con_bonif,
           COALESCE(SUM(cantidad), 0) AS unidades,
           COALESCE(SUM(bultos), 0) AS bultos,
           COALESCE(SUM(costo), 0) AS costo,
           COALESCE(SUM(valor_venta), 0) AS valor_venta,
           COUNT(*) FILTER (WHERE sin_costo) AS filas_sin_costo
      FROM lin
  ),
  tot_ped AS (
    SELECT COUNT(*) AS pedidos_entregados,
           COALESCE(SUM(venta_prod), 0) AS venta,
           COALESCE(SUM(venta_prod) FILTER (WHERE id IN (SELECT pedido_id FROM lin)), 0) AS venta_pedidos_con_bonif
      FROM ped
  ),
  por_promo AS (
    SELECT l.promocion_id, COALESCE(l.promo_nombre, '(sin promoción)') AS nombre,
           pr.activo, pr.fecha_inicio, pr.fecha_fin,
           COUNT(DISTINCT l.pedido_id) AS pedidos, COUNT(DISTINCT l.cliente_id) AS clientes,
           SUM(l.cantidad) AS unidades, SUM(l.bultos) AS bultos,
           SUM(l.costo) AS costo, SUM(l.valor_venta) AS valor_venta,
           COUNT(*) FILTER (WHERE l.sin_costo) AS filas_sin_costo
      FROM lin l LEFT JOIN promociones pr ON pr.id = l.promocion_id
     GROUP BY l.promocion_id, COALESCE(l.promo_nombre, '(sin promoción)'), pr.activo, pr.fecha_inicio, pr.fecha_fin
  ),
  por_prod AS (
    SELECT producto_id, prod_nombre AS nombre, prod_codigo AS codigo, bool_or(es_fraccion) AS es_fraccion,
           COUNT(DISTINCT pedido_id) AS pedidos,
           SUM(cantidad) AS unidades, SUM(bultos) AS bultos,
           SUM(costo) AS costo, SUM(valor_venta) AS valor_venta,
           COUNT(*) FILTER (WHERE sin_costo) AS filas_sin_costo
      FROM lin GROUP BY producto_id, prod_nombre, prod_codigo
  ),
  por_promo_prod AS (
    SELECT promocion_id, COALESCE(promo_nombre, '(sin promoción)') AS promocion,
           producto_id, prod_nombre AS producto, bool_or(es_fraccion) AS es_fraccion,
           SUM(cantidad) AS unidades, SUM(bultos) AS bultos,
           SUM(costo) AS costo, SUM(valor_venta) AS valor_venta
      FROM lin GROUP BY promocion_id, COALESCE(promo_nombre, '(sin promoción)'), producto_id, prod_nombre
  ),
  -- Vendedor y cliente parten de `ped`, no de `lin`: su venta y sus pedidos
  -- entregados son los del período, tengan regalo o no.
  por_vend AS (
    SELECT p.usuario_id, COALESCE(pf.nombre, '(sin vendedor)') AS nombre,
           COUNT(*) AS pedidos_entregados,
           COUNT(*) FILTER (WHERE b.pedido_id IS NOT NULL) AS pedidos_con_bonif,
           SUM(p.venta_prod) AS venta,
           COALESCE(SUM(b.bultos), 0) AS bultos,
           COALESCE(SUM(b.costo), 0) AS costo,
           COALESCE(SUM(b.valor_venta), 0) AS valor_venta
      FROM ped p
      LEFT JOIN (SELECT pedido_id, SUM(bultos) AS bultos, SUM(costo) AS costo, SUM(valor_venta) AS valor_venta
                   FROM lin GROUP BY pedido_id) b ON b.pedido_id = p.id
      LEFT JOIN perfiles pf ON pf.id = p.usuario_id
     GROUP BY p.usuario_id, COALESCE(pf.nombre, '(sin vendedor)')
    HAVING COUNT(*) FILTER (WHERE b.pedido_id IS NOT NULL) > 0
  ),
  por_cli AS (
    SELECT p.cliente_id, COALESCE(NULLIF(c.nombre_fantasia, ''), c.razon_social) AS nombre,
           c.codigo, c.activo,
           COUNT(*) AS pedidos_entregados,
           COUNT(*) FILTER (WHERE b.pedido_id IS NOT NULL) AS pedidos_con_bonif,
           SUM(p.venta_prod) AS venta,
           COALESCE(SUM(b.bultos), 0) AS bultos,
           COALESCE(SUM(b.costo), 0) AS costo,
           COALESCE(SUM(b.valor_venta), 0) AS valor_venta
      FROM ped p
      LEFT JOIN (SELECT pedido_id, SUM(bultos) AS bultos, SUM(costo) AS costo, SUM(valor_venta) AS valor_venta
                   FROM lin GROUP BY pedido_id) b ON b.pedido_id = p.id
      LEFT JOIN clientes c ON c.id = p.cliente_id
     GROUP BY p.cliente_id, COALESCE(NULLIF(c.nombre_fantasia, ''), c.razon_social), c.codigo, c.activo
    HAVING COUNT(*) FILTER (WHERE b.pedido_id IS NOT NULL) > 0
  ),
  det AS (
    SELECT l.pedido_id, l.fecha, s.nombre AS sucursal_nombre,
           l.cliente_id, COALESCE(NULLIF(c.nombre_fantasia, ''), c.razon_social) AS cliente_nombre,
           c.activo AS cliente_activo,
           l.usuario_id, COALESCE(pf.nombre, '(sin vendedor)') AS vendedor_nombre,
           l.promocion_id, COALESCE(l.promo_nombre, '(sin promoción)') AS promocion_nombre,
           l.producto_id, l.prod_nombre AS producto_nombre, l.prod_codigo AS producto_codigo,
           l.cantidad, l.es_fraccion, l.factor, l.bultos,
           CASE WHEN l.costo_unit IS NULL THEN NULL ELSE l.costo_unit / l.factor END AS costo_unitario,
           l.costo, l.valor_venta, l.sin_costo
      FROM lin l
      LEFT JOIN sucursales s ON s.id = l.sucursal_id
      LEFT JOIN clientes c ON c.id = l.cliente_id
      LEFT JOIN perfiles pf ON pf.id = l.usuario_id
     ORDER BY l.fecha DESC, l.pedido_id DESC, l.prod_nombre
     LIMIT v_limite
  )
  SELECT jsonb_build_object(
    'meta', jsonb_build_object(
      'sucursal_id', p_sucursal_id, 'sucursal_nombre', COALESCE(v_nombre, '?'),
      'desde', p_desde, 'hasta', p_hasta, 'generado_at', now(),
      'criterio', 'Pedidos entregados por fecha de entrega (los cargados antes del 1/8/2026, por la del pedido), sin canjes ni vales blancos. '
               || 'Costo con la cascada canónica (costo congelado de la línea primero); '
               || 'valor de venta a precio de lista de hoy. Cierra contra kpis.bonif del gerencial.'),
    'totales', (SELECT jsonb_build_object(
        'lineas', t.lineas, 'pedidos_con_bonif', t.pedidos_con_bonif,
        'clientes_con_bonif', t.clientes_con_bonif,
        'pedidos_entregados', tp.pedidos_entregados,
        'unidades', t.unidades, 'bultos', round(t.bultos, 2),
        'costo', round(t.costo, 2), 'valor_venta', round(t.valor_venta, 2),
        'venta', round(tp.venta, 2), 'venta_pedidos_con_bonif', round(tp.venta_pedidos_con_bonif, 2),
        'filas_sin_costo', t.filas_sin_costo)
      FROM tot t CROSS JOIN tot_ped tp),
    'por_promocion', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'promocion_id', x.promocion_id, 'nombre', x.nombre, 'activo', x.activo,
        'fecha_inicio', x.fecha_inicio, 'fecha_fin', x.fecha_fin,
        'pedidos', x.pedidos, 'clientes', x.clientes, 'unidades', x.unidades,
        'bultos', round(x.bultos, 2), 'costo', round(x.costo, 2),
        'valor_venta', round(x.valor_venta, 2), 'filas_sin_costo', x.filas_sin_costo)
        ORDER BY x.costo DESC, x.nombre), '[]'::jsonb) FROM por_promo x),
    'por_producto', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'producto_id', x.producto_id, 'nombre', x.nombre, 'codigo', x.codigo,
        'es_fraccion', x.es_fraccion, 'pedidos', x.pedidos, 'unidades', x.unidades,
        'bultos', round(x.bultos, 2), 'costo', round(x.costo, 2),
        'valor_venta', round(x.valor_venta, 2), 'filas_sin_costo', x.filas_sin_costo)
        ORDER BY x.costo DESC, x.nombre), '[]'::jsonb) FROM por_prod x),
    'por_promocion_producto', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'promocion_id', x.promocion_id, 'promocion', x.promocion,
        'producto_id', x.producto_id, 'producto', x.producto, 'es_fraccion', x.es_fraccion,
        'unidades', x.unidades, 'bultos', round(x.bultos, 2),
        'costo', round(x.costo, 2), 'valor_venta', round(x.valor_venta, 2))
        ORDER BY x.promocion, x.costo DESC), '[]'::jsonb) FROM por_promo_prod x),
    'por_vendedor', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'usuario_id', x.usuario_id, 'nombre', x.nombre,
        'pedidos_entregados', x.pedidos_entregados, 'pedidos_con_bonif', x.pedidos_con_bonif,
        'venta', round(x.venta, 2), 'bultos', round(x.bultos, 2),
        'costo', round(x.costo, 2), 'valor_venta', round(x.valor_venta, 2))
        ORDER BY x.costo DESC, x.nombre), '[]'::jsonb) FROM por_vend x),
    'por_cliente', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'cliente_id', x.cliente_id, 'nombre', x.nombre, 'codigo', x.codigo, 'activo', x.activo,
        'pedidos_entregados', x.pedidos_entregados, 'pedidos_con_bonif', x.pedidos_con_bonif,
        'venta', round(x.venta, 2), 'bultos', round(x.bultos, 2),
        'costo', round(x.costo, 2), 'valor_venta', round(x.valor_venta, 2))
        ORDER BY x.costo DESC, x.nombre), '[]'::jsonb) FROM por_cli x),
    'detalle', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'pedido_id', d.pedido_id, 'fecha', d.fecha, 'sucursal_nombre', d.sucursal_nombre,
        'cliente_id', d.cliente_id, 'cliente_nombre', d.cliente_nombre, 'cliente_activo', d.cliente_activo,
        'usuario_id', d.usuario_id, 'vendedor_nombre', d.vendedor_nombre,
        'promocion_id', d.promocion_id, 'promocion_nombre', d.promocion_nombre,
        'producto_id', d.producto_id, 'producto_nombre', d.producto_nombre,
        'producto_codigo', d.producto_codigo,
        'cantidad', d.cantidad, 'es_fraccion', d.es_fraccion, 'factor', d.factor,
        'bultos', round(d.bultos, 2),
        'costo_unitario', round(d.costo_unitario, 2), 'costo', round(d.costo, 2),
        'valor_venta', round(d.valor_venta, 2), 'sin_costo', d.sin_costo)
        ORDER BY d.fecha DESC, d.pedido_id DESC, d.producto_nombre), '[]'::jsonb) FROM det d),
    'detalle_total', (SELECT lineas FROM tot),
    'detalle_limite', v_limite,
    'detalle_truncado', (SELECT lineas FROM tot) > v_limite
  ) INTO v_out;

  RETURN v_out;
END
$function$;

CREATE OR REPLACE FUNCTION public.reporte_combos(p_sucursal_id bigint, p_desde date, p_hasta date, p_incluir_no_entregados boolean DEFAULT false, p_comparar boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursales bigint[];
  v_asignadas bigint[];
  v_nombre text;
  v_estados text[] := CASE WHEN p_incluir_no_entregados
                           THEN ARRAY['entregado','asignado','pendiente','en_preparacion']
                           ELSE ARRAY['entregado'] END;
  v_prev_desde date := (p_desde - 1) - (p_hasta - p_desde);
  v_ini date;
  v_result jsonb;
BEGIN
  -- #1472 (REP-F-3): el servidor (sin usuario) pasa, como en reporte_rechazos.
  IF auth.uid() IS NOT NULL THEN
    IF NOT public.es_encargado_o_admin() THEN
      RAISE EXCEPTION 'Acceso denegado: se requiere rol admin o encargado';
    END IF;
    SELECT array_agg(sucursal_id) INTO v_asignadas
      FROM usuario_sucursales WHERE usuario_id = auth.uid();
    IF v_asignadas IS NULL THEN
      RAISE EXCEPTION 'Acceso denegado: el usuario no tiene sucursales asignadas';
    END IF;
  END IF;

  IF p_sucursal_id IS NULL THEN
    v_sucursales := public._sucursales_red();  -- #1472 (REP-F-3)
    v_nombre := 'Red (consolidado)';
  ELSE
    IF auth.uid() IS NOT NULL AND NOT (p_sucursal_id = ANY(v_asignadas)) THEN
      RAISE EXCEPTION 'Acceso denegado: la sucursal % no esta asignada al usuario', p_sucursal_id;
    END IF;
    v_sucursales := ARRAY[p_sucursal_id];
    SELECT nombre INTO v_nombre FROM sucursales WHERE id = p_sucursal_id;
  END IF;
  IF v_sucursales IS NULL OR array_length(v_sucursales, 1) IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado: sin sucursales disponibles para el usuario';
  END IF;

  v_ini := CASE WHEN p_comparar THEN v_prev_desde ELSE p_desde END;

  WITH
  ped AS (
    SELECT p.id, public._dia_de_venta(p.estado, p.fecha, p.fecha_entrega) AS fecha,
           (public._dia_de_venta(p.estado, p.fecha, p.fecha_entrega) >= p_desde) AS actual,
           COALESCE(p.tipo_factura, 'ZZ') AS tipo_factura
      FROM pedidos p
     WHERE p.estado = ANY(v_estados)
       AND p.canal <> 'cambio'
       AND p.tipo_factura IS DISTINCT FROM 'VB'
       AND public._dia_de_venta(p.estado, p.fecha, p.fecha_entrega) BETWEEN v_ini AND p_hasta
       AND p.sucursal_id = ANY(v_sucursales)
  ),
  lin AS (
    SELECT p.id AS pedido_id, p.fecha, p.actual, pi.combo_id, pi.producto_id,
           pi.cantidad,
           pi.subtotal AS venta,
           pi.cantidad * (COALESCE(pi.precio_sin_combo_unitario, pi.precio_unitario) - pi.precio_unitario) AS descuento,
           pi.cantidad * COALESCE(
             public.costo_valuacion(pi.costo_unitario_al_crear, prod.costo_promedio, prod.costo_real,
                                    prod.costo_sin_iva, prod.impuestos_internos), 0) AS costo,
           pi.cantidad * COALESCE(pi.ingreso_real_unitario,
             CASE WHEN p.tipo_factura = 'FC' THEN COALESCE(pi.neto_unitario, pi.precio_unitario)
                  ELSE pi.precio_unitario END) AS ingreso_real,
           COALESCE(prod.nombre, '(producto borrado)') AS producto
      FROM ped p
      JOIN pedido_items pi ON pi.pedido_id = p.id
      LEFT JOIN productos prod ON prod.id = pi.producto_id
     WHERE pi.combo_id IS NOT NULL AND NOT pi.es_bonificacion
  ),
  pc AS (
    SELECT l.pedido_id, l.combo_id, l.fecha, l.actual,
           SUM(l.venta) AS venta, SUM(l.descuento) AS descuento,
           SUM(l.costo) AS costo, SUM(l.ingreso_real) AS ingreso_real,
           COALESCE(MAX(c.cantidad_combos), 0) AS combos
      FROM lin l
      LEFT JOIN pedido_combos c ON c.pedido_id = l.pedido_id AND c.combo_id = l.combo_id
     GROUP BY l.pedido_id, l.combo_id, l.fecha, l.actual
  ),
  por_combo AS (
    SELECT pc.combo_id, SUM(pc.combos) AS combos, SUM(pc.venta) AS venta,
           SUM(pc.descuento) AS descuento, SUM(pc.costo) AS costo,
           SUM(pc.ingreso_real) AS ingreso_real,
           SUM(pc.ingreso_real) - SUM(pc.costo) AS margen
      FROM pc WHERE pc.actual GROUP BY pc.combo_id
  ),
  por_producto AS (
    SELECT l.combo_id, l.producto_id, MAX(l.producto) AS producto,
           SUM(l.cantidad) AS unidades, SUM(l.venta) AS venta,
           SUM(l.descuento) AS descuento, SUM(l.costo) AS costo,
           SUM(l.ingreso_real) - SUM(l.costo) AS margen
      FROM lin l WHERE l.actual GROUP BY l.combo_id, l.producto_id
  ),
  mensual AS (
    SELECT to_char(pc.fecha, 'YYYY-MM') AS mes, pc.combo_id, SUM(pc.combos) AS combos,
           SUM(pc.venta) AS venta, SUM(pc.descuento) AS descuento,
           SUM(pc.ingreso_real) - SUM(pc.costo) AS margen
      FROM pc WHERE pc.actual GROUP BY 1, 2
  ),
  semanal AS (
    SELECT date_trunc('week', pc.fecha)::date AS semana, pc.combo_id, SUM(pc.combos) AS combos,
           SUM(pc.venta) AS venta, SUM(pc.descuento) AS descuento,
           SUM(pc.ingreso_real) - SUM(pc.costo) AS margen
      FROM pc WHERE pc.actual GROUP BY 1, 2
  ),
  tot AS (
    SELECT COALESCE(SUM(combos), 0) AS combos, COALESCE(SUM(venta), 0) AS venta,
           COALESCE(SUM(descuento), 0) AS descuento, COALESCE(SUM(costo), 0) AS costo,
           COALESCE(SUM(ingreso_real), 0) AS ingreso_real, COALESCE(SUM(margen), 0) AS margen
      FROM por_combo
  ),
  prev AS (
    SELECT COALESCE(SUM(pc.descuento), 0) AS descuento, COALESCE(SUM(pc.venta), 0) AS venta
      FROM pc WHERE NOT pc.actual
  )
  SELECT jsonb_build_object(
    'meta', jsonb_build_object('sucursal_id', p_sucursal_id, 'sucursal_nombre', v_nombre,
                               'desde', p_desde, 'hasta', p_hasta),
    'kpis', (SELECT jsonb_build_object(
               'combos_vendidos', t.combos, 'venta', t.venta, 'descuento', t.descuento,
               'costo', t.costo, 'ingreso_real', t.ingreso_real, 'margen', t.margen,
               'descuento_anterior', CASE WHEN p_comparar THEN pv.descuento END,
               'venta_anterior', CASE WHEN p_comparar THEN pv.venta END)
             FROM tot t, prev pv),
    'combos', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                 'combo_id', c.combo_id, 'nombre', cb.nombre, 'sucursal_id', cb.sucursal_id,
                 'combos_vendidos', c.combos, 'venta', c.venta, 'descuento', c.descuento,
                 'costo', c.costo, 'ingreso_real', c.ingreso_real, 'margen', c.margen,
                 'productos', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                      'producto_id', pp.producto_id, 'producto', pp.producto,
                      'unidades', pp.unidades, 'venta', pp.venta, 'descuento', pp.descuento,
                      'costo', pp.costo, 'margen', pp.margen) ORDER BY pp.venta DESC), '[]'::jsonb)
                    FROM por_producto pp WHERE pp.combo_id = c.combo_id))
               ORDER BY c.venta DESC), '[]'::jsonb)
               FROM por_combo c JOIN combos cb ON cb.id = c.combo_id),
    'mensual', (SELECT COALESCE(jsonb_agg(to_jsonb(m) ORDER BY m.mes, m.combo_id), '[]'::jsonb) FROM mensual m),
    'semanal', (SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.semana, s.combo_id), '[]'::jsonb) FROM semanal s)
  ) INTO v_result;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.reporte_alerta_detalle(p_sucursal_id bigint, p_codigo text, p_desde date DEFAULT NULL::date, p_hasta date DEFAULT NULL::date, p_incluir_no_entregados boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursales bigint[];
  v_asignadas bigint[];
  v_es_servicio boolean := (auth.uid() IS NULL);
  -- Los MISMOS estados que reporte_gerencial, de la misma forma.
  v_estados text[] := CASE WHEN p_incluir_no_entregados
                           THEN ARRAY['entregado','asignado','pendiente','en_preparacion']
                           ELSE ARRAY['entregado'] END;
  v_result jsonb;
  v_hoy date := public._tablero_hoy();  -- #1250: el día argentino, no el de UTC
BEGIN
  IF NOT v_es_servicio THEN
    IF NOT public.es_admin() THEN
      RAISE EXCEPTION 'Acceso denegado: se requiere rol admin'; END IF;
    SELECT array_agg(sucursal_id) INTO v_asignadas FROM usuario_sucursales WHERE usuario_id = auth.uid();
    IF v_asignadas IS NULL THEN RAISE EXCEPTION 'Acceso denegado: el usuario no tiene sucursales asignadas'; END IF;
  END IF;
  IF p_sucursal_id IS NULL THEN
    v_sucursales := public._sucursales_red();  -- #1262 (REP-8)
  ELSE
    IF NOT v_es_servicio AND NOT (p_sucursal_id = ANY(v_asignadas)) THEN
      RAISE EXCEPTION 'Acceso denegado: la sucursal % no está asignada al usuario', p_sucursal_id; END IF;
    v_sucursales := ARRAY[p_sucursal_id];
  END IF;
  IF v_sucursales IS NULL OR array_length(v_sucursales,1) IS NULL THEN
    RETURN '[]'::jsonb; END IF;

  IF p_codigo = 'cobranza_vencida' THEN
    -- Sin filtro de período a propósito: la alerta es contra hoy. #1518 (REP-1, COB-4): la
    -- regla de Cuentas por cobrar y de la alerta (_cxc_boletas), la entrega más los días de
    -- crédito del cliente y descontado el crédito suelto. La lista suma la alerta.
    SELECT COALESCE(jsonb_agg(jsonb_build_object('nombre', nombre, 'valor', valor, 'detalle', detalle) ORDER BY valor DESC), '[]')
      INTO v_result FROM (
      SELECT COALESCE(NULLIF(c.nombre_fantasia,''), c.razon_social) AS nombre,
             SUM(b.saldo_neto) AS valor,
             'vencida hace ' || MAX(b.dias_mora) || ' días' AS detalle
      FROM public._cxc_boletas(v_sucursales) b JOIN clientes c ON c.id = b.cliente_id
      WHERE b.vencido AND b.saldo_neto > 0
      GROUP BY c.id, c.nombre_fantasia, c.razon_social
      ORDER BY valor DESC, c.id
      LIMIT 100
    ) t;
  ELSIF p_codigo = 'clientes_inactivos' THEN
    -- Idem: la alerta es contra hoy - 30/90.
    SELECT COALESCE(jsonb_agg(jsonb_build_object('nombre', nombre, 'valor', valor, 'detalle', detalle) ORDER BY valor DESC NULLS LAST), '[]')
      INTO v_result FROM (
      SELECT COALESCE(NULLIF(c.nombre_fantasia,''), c.razon_social) AS nombre,
             COALESCE(SUM(GREATEST(p.total - p.cargo_envio, 0)) FILTER (WHERE p.fecha >= v_hoy - 90), 0) AS valor, -- cargo_4: venta de productos
             'sin comprar hace ' || (v_hoy - MAX(p.fecha)) || ' días' AS detalle
      FROM pedidos p JOIN clientes c ON c.id = p.cliente_id
      WHERE p.estado='entregado' AND p.canal <> 'cambio' AND p.sucursal_id = ANY(v_sucursales)
        AND p.tipo_factura IS DISTINCT FROM 'VB'
      GROUP BY c.id, c.nombre_fantasia, c.razon_social
      HAVING bool_and(c.activo)  -- 388: la baja no "dejo de comprar"
         AND MAX(p.fecha) < v_hoy - 30 AND MAX(p.fecha) >= v_hoy - 90
      ORDER BY valor DESC NULLS LAST
      LIMIT 200
    ) t;
  ELSIF p_codigo = 'productos_sin_costo' THEN
    -- Mismo periodo, mismos estados, mismo canal y mismo predicado que el KPI
    -- `ingreso_sin_costo`: la suma de esta lista ES ese numero (mientras no la
    -- trunque el LIMIT, que por eso ahora ordena antes de cortar).
    SELECT COALESCE(jsonb_agg(jsonb_build_object('nombre', nombre, 'valor', valor, 'detalle', detalle) ORDER BY valor DESC), '[]')
      INTO v_result FROM (
      -- #1262: LEFT, como el `it` de reporte_gerencial. La línea de un producto
      -- borrado sin costo congelado está en el KPI y tiene que estar acá.
      SELECT COALESCE(prod.nombre, '(producto borrado)') AS nombre, SUM(x.subtotal) AS valor,
             CASE WHEN prod.id IS NULL THEN 'producto borrado' ELSE 'sin costo cargado' END AS detalle
      FROM (SELECT pi.producto_id, pi.subtotal, pi.costo_unitario_al_crear
              FROM pedido_items pi JOIN pedidos p ON p.id = pi.pedido_id
             WHERE p.estado = ANY(v_estados) AND p.canal <> 'cambio' AND p.sucursal_id = ANY(v_sucursales)
               AND p.tipo_factura IS DISTINCT FROM 'VB'
               AND (p_desde IS NULL OR public._dia_de_venta(p.estado, p.fecha, p.fecha_entrega) >= p_desde)
               AND (p_hasta IS NULL OR public._dia_de_venta(p.estado, p.fecha, p.fecha_entrega) <= p_hasta)
               AND NOT pi.es_bonificacion
            UNION ALL
            -- REP-D (#1545, D44): la nota de crédito de una línea sin costo resta, como
            -- en el KPI del gerencial (en el día de venta de su boleta).
            SELECT n.producto_id, -n.monto, n.costo_al_crear
              FROM public._ventas_nc(v_sucursales, COALESCE(p_desde, '-infinity'::date),
                                     COALESCE(p_hasta, 'infinity'::date)) n) x
      LEFT JOIN productos prod ON prod.id = x.producto_id
      WHERE public.costo_valuacion(x.costo_unitario_al_crear, prod.costo_promedio, prod.costo_real,
                                   prod.costo_sin_iva, prod.impuestos_internos) IS NULL
      GROUP BY prod.id, prod.nombre
      ORDER BY valor DESC
      LIMIT 100
    ) t;
  ELSE
    v_result := '[]'::jsonb;
  END IF;

  RETURN COALESCE(v_result, '[]'::jsonb);
END;
$function$;

CREATE OR REPLACE FUNCTION public.calcular_comisiones(p_desde date, p_hasta date, p_sucursal_ids bigint[] DEFAULT NULL::bigint[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursales bigint[];
  v_pct_prev   numeric;
  v_pct_otros  numeric;
  v_out        jsonb;
BEGIN
  IF NOT es_admin() THEN
    RAISE EXCEPTION 'Solo un admin puede ver el calculo de comisiones' USING ERRCODE = '42501';
  END IF;

  IF p_desde IS NULL OR p_hasta IS NULL OR p_hasta < p_desde THEN
    RAISE EXCEPTION 'Rango de fechas invalido';
  END IF;

  -- #1048 (molde de #982): un admin calcula sólo sobre sus sucursales.
  v_sucursales := ARRAY(SELECT sucursal_id FROM usuario_sucursales WHERE usuario_id = auth.uid());
  IF array_length(v_sucursales, 1) IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado: el usuario no tiene sucursales asignadas'
      USING ERRCODE = '42501';
  END IF;
  IF array_length(p_sucursal_ids, 1) IS NOT NULL THEN
    IF NOT (p_sucursal_ids <@ v_sucursales) THEN
      RAISE EXCEPTION 'Acceso denegado: pediste sucursales que no tenés asignadas'
        USING ERRCODE = '42501';
    END IF;
    v_sucursales := p_sucursal_ids;
  ELSE
    -- REP-7 (#1522): sin sucursales, la Red: las activas asignadas
    -- (_sucursales_red), como los reportes. Las asignadas siguen siendo el
    -- límite de lo que se puede pedir.
    v_sucursales := COALESCE(public._sucursales_red(), '{}'::bigint[]);
  END IF;

  -- El default que rige al final del período, para el texto de la pantalla.
  -- El cálculo usa, ítem por ítem, el del mes del pedido (#1320).
  SELECT COALESCE(MAX(v.pct_preventista), 2),
         COALESCE(MAX(v.pct_otros), 0)
    INTO v_pct_prev, v_pct_otros
    FROM unnest(v_sucursales) AS s(id)
    CROSS JOIN LATERAL (
      SELECT cv.pct_preventista, cv.pct_otros
        FROM comision_pct_vigencias cv
       WHERE cv.sucursal_id = s.id AND cv.vigente_desde <= p_hasta
       ORDER BY cv.vigente_desde DESC
       LIMIT 1
    ) v;

  WITH con_pct AS (
    -- Por el dia de venta (la entrega): es un calculo, no lo liquidado (gastos 5).
    SELECT l.usuario_id, l.fecha, l.sucursal_id, l.base AS subtotal, l.producto_id,
           l.origen_precio, l.categoria_id, l.pct
      FROM _comision_lineas(ARRAY(SELECT p.id FROM pedidos p
                                   WHERE public._dia_de_venta(p.estado, p.fecha, p.fecha_entrega) BETWEEN p_desde AND p_hasta
                                     AND p.sucursal_id = ANY(v_sucursales))) l
  ),
  por_origen AS (
    SELECT usuario_id,
           COALESCE(origen_precio, 'sin_dato') AS origen,
           SUM(subtotal)                 AS base,
           SUM(subtotal * pct / 100.0)   AS comision,
           COUNT(*)                      AS items
    FROM con_pct
    GROUP BY usuario_id, COALESCE(origen_precio, 'sin_dato')
  ),
  por_preventista AS (
    SELECT c.usuario_id,
           COALESCE(pf.nombre, 'Sin nombre')                                  AS nombre,
           pf.email,
           SUM(c.subtotal)                                                    AS base,
           SUM(c.subtotal * c.pct / 100.0)                                    AS comision,
           COUNT(*)                                                           AS items,
           COUNT(*) FILTER (WHERE c.origen_precio IS NULL)                    AS items_sin_desglose,
           COALESCE(SUM(c.subtotal) FILTER (WHERE c.origen_precio IS NULL),0) AS base_sin_desglose
    FROM con_pct c
    LEFT JOIN perfiles pf ON pf.id = c.usuario_id
    GROUP BY c.usuario_id, pf.nombre, pf.email
  )
  SELECT jsonb_build_object(
    'desde', p_desde,
    'hasta', p_hasta,
    'comision_default', v_pct_prev,
    'comision_pct_preventista', v_pct_prev,
    'comision_pct_otros', v_pct_otros,
    'preventistas', COALESCE((
      SELECT jsonb_agg(x ORDER BY (x->>'base')::numeric DESC)
      FROM (
        SELECT jsonb_build_object(
          'id', pp.usuario_id,
          'nombre', pp.nombre,
          'email', pp.email,
          'base', ROUND(pp.base, 2),
          'comision', ROUND(pp.comision, 2),
          'items', pp.items,
          'items_sin_desglose', pp.items_sin_desglose,
          'base_sin_desglose', ROUND(pp.base_sin_desglose, 2),
          'por_origen', COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
              'origen', po.origen,
              'base', ROUND(po.base, 2),
              'comision', ROUND(po.comision, 2),
              'items', po.items
            ) ORDER BY po.base DESC)
            FROM por_origen po WHERE po.usuario_id = pp.usuario_id
          ), '[]'::jsonb)
        ) AS x
        FROM por_preventista pp
      ) s
    ), '[]'::jsonb),
    'totales', (
      SELECT jsonb_build_object(
        'base', COALESCE(ROUND(SUM(base), 2), 0),
        'comision', COALESCE(ROUND(SUM(comision), 2), 0),
        'items', COALESCE(SUM(items), 0),
        'items_sin_desglose', COALESCE(SUM(items_sin_desglose), 0),
        'base_sin_desglose', COALESCE(ROUND(SUM(base_sin_desglose), 2), 0)
      ) FROM por_preventista
    )
  ) INTO v_out;

  RETURN v_out;
END;
$function$;

CREATE OR REPLACE FUNCTION public.notas_credito_venta_del_vendedor(p_desde date DEFAULT NULL::date, p_hasta date DEFAULT NULL::date, p_cliente_id bigint DEFAULT NULL::bigint)
 RETURNS TABLE(fecha date, cliente_id bigint, total numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Decisión del dueño del 24/11 («que vea $ 700, neto»): el Dashboard y el «Total
  -- comprado» de la ficha del preventista son netos de las notas de crédito de venta, como
  -- los de admin y encargado. mt_notas_credito_venta_select no le deja leerlas por REST, y
  -- abrírsela le mostraría motivos, renglones y notas de otros vendedores. Esto le da, de
  -- cada nota que resta (la de _ventas_nc: vigente, con plata, de una boleta entregada que
  -- no es canje ni vale blanco) de una boleta que ÉL vendió, en la sucursal activa, sólo lo
  -- que el front resta: el día de venta de su boleta, el cliente y el total.
  -- Admin y encargado no reciben nada (leen por REST: el front suma las dos fuentes sin
  -- repetir); quien no actúa como preventista, tampoco. Un desactivado no tiene rol (#1474).
  SELECT public._dia_de_venta(pe.estado, pe.fecha, pe.fecha_entrega), n.cliente_id, n.total
    FROM notas_credito_venta n
    JOIN pedidos pe ON pe.id = n.pedido_id AND pe.sucursal_id = n.sucursal_id
   WHERE public.es_preventista()
     AND NOT public.es_encargado_o_admin()
     AND n.sucursal_id = public.current_sucursal_id()
     AND pe.usuario_id = auth.uid()
     AND NOT n.anulada
     AND n.total > 0
     AND pe.estado = 'entregado'
     AND COALESCE(pe.canal, 'app') <> 'cambio'
     AND pe.tipo_factura IS DISTINCT FROM 'VB'
     AND (p_desde IS NULL OR public._dia_de_venta(pe.estado, pe.fecha, pe.fecha_entrega) >= p_desde)
     AND (p_hasta IS NULL OR public._dia_de_venta(pe.estado, pe.fecha, pe.fecha_entrega) <= p_hasta)
     AND (p_cliente_id IS NULL OR n.cliente_id = p_cliente_id)
   ORDER BY public._dia_de_venta(pe.estado, pe.fecha, pe.fecha_entrega), n.id
$function$;

CREATE OR REPLACE FUNCTION public.bot_ventas_periodo(p_desde date, p_hasta date, p_sucursal_id bigint, p_limit integer DEFAULT 10)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE resultado JSON;
BEGIN
  WITH nc AS MATERIALIZED (
    -- B16 (#1545): las notas de crédito de las boletas del período (_ventas_nc,
    -- imputadas al día de su boleta, de cualquier motivo: es venta) restan de la
    -- venta, del top de clientes y de lo facturado por producto; de las
    -- unidades, sólo lo que la nota devolvió de verdad (B22, el dueño, 18/11:
    -- como el gerencial y los rubros del tablero). Agregadas una vez y unidas por
    -- boleta y por producto: un recorrido de las notas por boleta crecía con la
    -- cantidad de notas.
    SELECT n.pedido_id, n.producto_id, n.monto, n.cantidad_mercaderia
      FROM public._ventas_nc(ARRAY[p_sucursal_id], p_desde, p_hasta) n
  ),
  nc_ped AS MATERIALIZED (
    SELECT nc.pedido_id, SUM(nc.monto) AS monto FROM nc GROUP BY nc.pedido_id
  ),
  nc_prod AS MATERIALIZED (
    SELECT nc.producto_id, SUM(nc.monto) AS monto, SUM(nc.cantidad_mercaderia) AS cantidad
      FROM nc GROUP BY nc.producto_id
  ),
  ventas_filtradas AS (
    -- cargo_4: la venta (y la venta en curso) es de productos.
    SELECT pedidos.id, pedidos.cliente_id,
           GREATEST(pedidos.total - pedidos.cargo_envio, 0) - COALESCE(np.monto, 0) AS total,
           public._dia_de_venta(pedidos.estado, pedidos.fecha, pedidos.fecha_entrega) AS fecha
    FROM pedidos
    LEFT JOIN nc_ped np ON np.pedido_id = pedidos.id
    WHERE sucursal_id = p_sucursal_id
      AND public._dia_de_venta(estado, fecha, fecha_entrega) BETWEEN p_desde AND p_hasta
      AND estado = 'entregado' AND canal <> 'cambio'
      AND tipo_factura IS DISTINCT FROM 'VB'
  ),
  en_curso AS (
    SELECT COALESCE(SUM(GREATEST(total - cargo_envio, 0)), 0) AS monto, COUNT(*) AS pedidos
    FROM pedidos
    WHERE sucursal_id = p_sucursal_id
      AND fecha BETWEEN p_desde AND p_hasta
      AND canal <> 'cambio'
      -- #1518 (REP-8): en curso es todo lo tomado y sin entregar, como el Dashboard y el
      -- gerencial con "Todos": también lo que está en preparación. El vale blanco no es venta.
      AND tipo_factura IS DISTINCT FROM 'VB'
      AND COALESCE(estado, '') IN ('pendiente', 'en_preparacion', 'asignado')
  ),
  top_clientes AS (
    SELECT c.id, c.codigo, c.nombre_fantasia, c.razon_social, c.es_comodin,
      SUM(v.total) AS total_comprado, COUNT(*) AS pedidos
    FROM ventas_filtradas v JOIN clientes c ON c.id = v.cliente_id
    GROUP BY c.id, c.codigo, c.nombre_fantasia, c.razon_social, c.es_comodin
    ORDER BY SUM(v.total) DESC LIMIT p_limit
  ),
  top_productos AS (
    -- PAT-5-1 (#1262): LEFT JOIN. La línea de un producto borrado (producto_id NULL) es venta y
    -- entra en el total: sin ella el top no cerraba contra 'total_ventas'.
    SELECT pi.producto_id AS id, p.codigo, COALESCE(p.nombre, '(producto borrado)') AS nombre,
           SUM(pi.cantidad) - COALESCE(MAX(npr.cantidad), 0) AS unidades,
           SUM(pi.subtotal) - COALESCE(MAX(npr.monto), 0) AS facturado
    FROM ventas_filtradas v
    JOIN pedido_items pi ON pi.pedido_id = v.id
    LEFT JOIN productos p ON p.id = pi.producto_id
    LEFT JOIN nc_prod npr ON npr.producto_id = pi.producto_id
    WHERE pi.es_bonificacion IS NOT TRUE  -- #1310 (BOT-4): un regalo no es una unidad vendida
    GROUP BY pi.producto_id, p.codigo, p.nombre
    ORDER BY facturado DESC LIMIT p_limit
  )
  SELECT json_build_object(
    'desde', p_desde, 'hasta', p_hasta,
    'total_ventas', (SELECT COALESCE(SUM(total), 0) FROM ventas_filtradas),
    'pedidos_count', (SELECT COUNT(*) FROM ventas_filtradas),
    'ticket_promedio', (SELECT CASE WHEN COUNT(*) > 0 THEN ROUND(AVG(total), 2) ELSE 0 END FROM ventas_filtradas),
    'en_curso_monto', (SELECT monto FROM en_curso),
    'en_curso_pedidos', (SELECT pedidos FROM en_curso),
    'top_clientes', COALESCE((SELECT json_agg(row_to_json(tc.*)) FROM top_clientes tc), '[]'::JSON),
    'top_productos', COALESCE((SELECT json_agg(row_to_json(tp.*)) FROM top_productos tp), '[]'::JSON)
  ) INTO resultado;
  RETURN resultado;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bot_mis_ventas(p_preventista_id uuid, p_desde date, p_hasta date, p_sucursal_id bigint, p_limit integer DEFAULT 10)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE resultado JSON;
BEGIN
  WITH nc AS MATERIALIZED (
    -- B16 (#1545): las notas de crédito de sus boletas restan de su venta
    -- (_ventas_nc, de cualquier motivo). El resumen del preventista
    -- (bot_digest_preventista) lo lee de acá. Agregadas una vez por boleta.
    SELECT n.pedido_id, SUM(n.monto) AS monto
      FROM public._ventas_nc(ARRAY[p_sucursal_id], p_desde, p_hasta) n
     WHERE n.usuario_id = p_preventista_id
     GROUP BY n.pedido_id
  ),
  ventas_filtradas AS (
    -- cargo_4: la venta es de productos.
    SELECT p.id, p.cliente_id, GREATEST(p.total - p.cargo_envio, 0) - COALESCE(nc.monto, 0) AS total
    FROM pedidos p
    LEFT JOIN nc ON nc.pedido_id = p.id
    WHERE p.sucursal_id = p_sucursal_id
      AND p.usuario_id  = p_preventista_id
      AND public._dia_de_venta(p.estado, p.fecha, p.fecha_entrega) BETWEEN p_desde AND p_hasta
      AND p.estado = 'entregado' AND p.canal <> 'cambio'
      AND p.tipo_factura IS DISTINCT FROM 'VB'
  ),
  top_clientes AS (
    SELECT c.id AS cliente_id, c.codigo AS cliente_codigo,
      c.nombre_fantasia, c.razon_social, c.es_comodin,
      SUM(v.total) AS total_comprado, COUNT(*) AS pedidos
    FROM ventas_filtradas v JOIN clientes c ON c.id = v.cliente_id
    GROUP BY c.id, c.codigo, c.nombre_fantasia, c.razon_social, c.es_comodin
    ORDER BY SUM(v.total) DESC LIMIT p_limit
  )
  SELECT json_build_object(
    'desde', p_desde, 'hasta', p_hasta,
    'preventista_id', p_preventista_id,
    'total_ventas', (SELECT COALESCE(SUM(total), 0) FROM ventas_filtradas),
    'pedidos_count', (SELECT COUNT(*) FROM ventas_filtradas),
    'ticket_promedio', (SELECT CASE WHEN COUNT(*) > 0 THEN ROUND(AVG(total), 2) ELSE 0 END FROM ventas_filtradas),
    'clientes_distintos', (SELECT COUNT(DISTINCT cliente_id) FROM ventas_filtradas),
    'top_clientes', COALESCE((SELECT json_agg(row_to_json(tc.*)) FROM top_clientes tc), '[]'::JSON)
  ) INTO resultado;
  RETURN resultado;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bot_ranking_preventistas_por_producto(p_producto_ids bigint[], p_desde date, p_hasta date, p_sucursal_id bigint, p_limit integer DEFAULT 10)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE resultado JSON;
BEGIN
  WITH ventas_filtradas AS (
    SELECT p.usuario_id, pi.producto_id, pi.cantidad, pi.subtotal
    FROM pedidos p
    JOIN pedido_items pi ON pi.pedido_id = p.id
    WHERE p.sucursal_id = p_sucursal_id
      AND public._dia_de_venta(p.estado, p.fecha, p.fecha_entrega) BETWEEN p_desde AND p_hasta
      AND p.estado = 'entregado'
      AND p.canal <> 'cambio'
      AND p.tipo_factura IS DISTINCT FROM 'VB'
      AND pi.producto_id = ANY(p_producto_ids)
      AND pi.es_bonificacion IS NOT TRUE  -- #1310 (BOT-4): un regalo no es una unidad vendida
  ),
  por_usuario AS (
    SELECT v.usuario_id, pf.nombre, pf.rol,
      SUM(v.cantidad) AS unidades, SUM(v.subtotal) AS facturado,
      COUNT(DISTINCT v.producto_id) AS productos_distintos,
      COUNT(*) AS line_items
    FROM ventas_filtradas v LEFT JOIN perfiles pf ON pf.id = v.usuario_id
    GROUP BY v.usuario_id, pf.nombre, pf.rol
    ORDER BY SUM(v.cantidad) DESC LIMIT p_limit
  ),
  productos_info AS (
    SELECT id, codigo, nombre FROM productos
    WHERE id = ANY(p_producto_ids) ORDER BY id
  )
  SELECT json_build_object(
    'producto_ids', to_json(p_producto_ids),
    'productos', COALESCE((SELECT json_agg(row_to_json(pi.*)) FROM productos_info pi), '[]'::JSON),
    'desde', p_desde, 'hasta', p_hasta,
    'unidades_total', (SELECT COALESCE(SUM(cantidad), 0) FROM ventas_filtradas),
    'facturado_total', (SELECT COALESCE(SUM(subtotal), 0) FROM ventas_filtradas),
    'preventistas_count', (SELECT COUNT(*) FROM por_usuario),
    'preventistas', COALESCE((SELECT json_agg(row_to_json(pu.*)) FROM por_usuario pu), '[]'::JSON)
  ) INTO resultado;
  RETURN resultado;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bot_ficha_producto(p_producto_id bigint, p_sucursal_id bigint, p_perfil_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  resultado JSON;
  -- Ultimos 30 dias = hoy y los 29 anteriores.
  v_desde   DATE := (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date - 29;
  -- #1798: como mt_productos_select (307), el de rol base 'deposito' no ve precios. Un
  -- perfil que no existe o desactivado, tampoco.
  v_ve_precio BOOLEAN := EXISTS (SELECT 1 FROM perfiles pf
                                  WHERE pf.id = p_perfil_id AND COALESCE(pf.activo, true)
                                    AND pf.rol IS DISTINCT FROM 'deposito');
BEGIN
  WITH ventas AS (
    SELECT pi.cantidad, COALESCE(pi.es_bonificacion, false) AS regalo,
           public._dia_de_venta(pe.estado, pe.fecha, pe.fecha_entrega) AS fecha
      FROM pedido_items pi
      JOIN pedidos pe ON pe.id = pi.pedido_id
     WHERE pi.producto_id = p_producto_id
       AND pe.sucursal_id = p_sucursal_id
       AND pe.estado = 'entregado' AND pe.canal <> 'cambio'
       AND pe.tipo_factura IS DISTINCT FROM 'VB'
  )
  SELECT json_build_object(
    'producto', json_build_object(
      'id', p.id,
      'codigo', p.codigo,
      'nombre', p.nombre,
      'precio', CASE WHEN v_ve_precio THEN p.precio END,
      'precio_sin_iva', CASE WHEN v_ve_precio THEN p.precio_sin_iva END,
      'stock', p.stock,
      'stock_minimo', p.stock_minimo,
      'categoria', p.categoria,
      'proveedor_id', p.proveedor_id
    ),
    'precios_visibles', v_ve_precio,
    'ventas_30d_cantidad',
      (SELECT COALESCE(SUM(cantidad), 0)::INTEGER FROM ventas WHERE NOT regalo AND fecha >= v_desde),
    'regaladas_30d_cantidad',
      (SELECT COALESCE(SUM(cantidad), 0)::INTEGER FROM ventas WHERE regalo AND fecha >= v_desde),
    'ultima_venta', (SELECT MAX(fecha) FROM ventas WHERE NOT regalo),
    'criterio', 'Unidades entregadas (venta), ultimos 30 dias por fecha de entrega. Las regaladas van aparte.'
  ) INTO resultado
  FROM productos p
  WHERE p.id = p_producto_id
    AND p.sucursal_id = p_sucursal_id;
  RETURN resultado;
END;
$function$;

CREATE OR REPLACE FUNCTION public.bot_stock_y_ventas(p_sucursal_id bigint, p_rol text, p_perfil_id uuid, p_texto text DEFAULT NULL::text, p_proveedor text DEFAULT NULL::text, p_categoria text DEFAULT NULL::text, p_limit integer DEFAULT 30)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH params AS (
    SELECT (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date - 29 AS desde,
           p_rol IN ('admin', 'encargado') AS ve_ventas,
           -- #1798: como mt_productos_select (307), el de rol base 'deposito' no ve precios
           -- (aunque corra como chofer por el extra). Un perfil que no existe o desactivado, tampoco.
           EXISTS (SELECT 1 FROM perfiles pf
                    WHERE pf.id = p_perfil_id AND COALESCE(pf.activo, true)
                      AND pf.rol IS DISTINCT FROM 'deposito') AS ve_precio,
           -- El texto del usuario va literal: % y _ no son comodines.
           replace(replace(replace(p_texto, '\', '\\'), '%', '\%'), '_', '\_') AS t,
           replace(replace(replace(p_proveedor, '\', '\\'), '%', '\%'), '_', '\_') AS pv,
           replace(replace(replace(p_categoria, '\', '\\'), '%', '\%'), '_', '\_') AS ca
  ),
  candidatos AS (
    SELECT p.id, p.codigo, p.nombre, p.categoria, pv.nombre AS proveedor,
           p.stock, p.stock_minimo, CASE WHEN f.ve_precio THEN p.precio END AS precio
      FROM productos p
      LEFT JOIN proveedores pv ON pv.id = p.proveedor_id
      CROSS JOIN params f
     WHERE p.sucursal_id = p_sucursal_id
       AND p.activo
       AND (f.t IS NULL OR p.nombre ILIKE '%' || f.t || '%' OR p.codigo ILIKE '%' || f.t || '%')
       AND (f.pv IS NULL OR pv.nombre ILIKE '%' || f.pv || '%')
       AND (f.ca IS NULL OR p.categoria ILIKE '%' || f.ca || '%')
  ),
  ventas AS (
    SELECT pi.producto_id,
           SUM(pi.cantidad) FILTER (WHERE NOT COALESCE(pi.es_bonificacion, false)) AS vendidas,
           SUM(pi.cantidad) FILTER (WHERE COALESCE(pi.es_bonificacion, false))     AS regaladas
      FROM pedido_items pi
      JOIN pedidos pe ON pe.id = pi.pedido_id
      JOIN candidatos ca ON ca.id = pi.producto_id, params pr
     WHERE pe.sucursal_id = p_sucursal_id
       AND pe.estado = 'entregado' AND pe.canal <> 'cambio'
       AND pe.tipo_factura IS DISTINCT FROM 'VB'
       AND public._dia_de_venta(pe.estado, pe.fecha, pe.fecha_entrega) >= pr.desde
     GROUP BY pi.producto_id
  ),
  filas AS (
    SELECT ca.*,
           CASE WHEN pr.ve_ventas THEN COALESCE(v.vendidas, 0) END AS vendidas_30d,
           CASE WHEN pr.ve_ventas THEN COALESCE(v.regaladas, 0) END AS regaladas_30d,
           CASE WHEN pr.ve_ventas AND COALESCE(v.vendidas, 0) > 0
                THEN ROUND(ca.stock / (v.vendidas / 30.0), 0) END AS cobertura_dias
      FROM candidatos ca CROSS JOIN params pr
      LEFT JOIN ventas v ON v.producto_id = ca.id
  )
  SELECT json_build_object(
    'filtro', json_build_object('texto', p_texto, 'proveedor', p_proveedor, 'categoria', p_categoria),
    'ventas_visibles', (SELECT ve_ventas FROM params),
    'precios_visibles', (SELECT ve_precio FROM params),
    'criterio', 'Ventas: unidades entregadas en los ultimos 30 dias, sin regalos (aparte). Cobertura: dias de stock al ritmo de esas ventas.',
    'productos_count', (SELECT COUNT(*) FROM filas),
    'productos', COALESCE((
      SELECT json_agg(row_to_json(t.*))
        FROM (SELECT * FROM filas ORDER BY vendidas_30d DESC NULLS LAST, nombre LIMIT p_limit) t
    ), '[]'::json)
  );
$function$;

CREATE OR REPLACE FUNCTION public.bot_productos_sin_venta_con_stock(p_sucursal_id bigint, p_dias integer DEFAULT 30, p_limit integer DEFAULT 30)
 RETURNS json
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH params AS (
    SELECT (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date - (p_dias - 1) AS desde
  ),
  ultima AS (
    SELECT pi.producto_id, MAX(public._dia_de_venta(pe.estado, pe.fecha, pe.fecha_entrega)) AS ultima_venta,
           BOOL_OR(public._dia_de_venta(pe.estado, pe.fecha, pe.fecha_entrega) >= pr.desde) AS vendio_en_ventana
      FROM pedido_items pi
      JOIN pedidos pe ON pe.id = pi.pedido_id, params pr
     WHERE pe.sucursal_id = p_sucursal_id
       AND pe.estado = 'entregado' AND pe.canal <> 'cambio'
       AND pe.tipo_factura IS DISTINCT FROM 'VB'
       AND NOT COALESCE(pi.es_bonificacion, false)
     GROUP BY pi.producto_id
  ),
  lista AS (
    SELECT p.id, p.codigo, p.nombre, p.categoria, pv.nombre AS proveedor,
           p.stock, p.precio, (p.stock * COALESCE(p.precio, 0)) AS valor_a_precio_venta,
           u.ultima_venta
      FROM productos p
      LEFT JOIN ultima u ON u.producto_id = p.id
      LEFT JOIN proveedores pv ON pv.id = p.proveedor_id
     WHERE p.sucursal_id = p_sucursal_id
       AND p.activo
       AND COALESCE(p.stock, 0) > 0
       AND COALESCE(u.vendio_en_ventana, false) = false
  )
  SELECT json_build_object(
    'dias', p_dias,
    'criterio', 'Productos activos con stock y sin ninguna unidad entregada (venta, sin regalos) en la ventana. Valor a precio de venta.',
    'productos_count', (SELECT COUNT(*) FROM lista),
    'valor_total_a_precio_venta', (SELECT COALESCE(SUM(valor_a_precio_venta), 0) FROM lista),
    'productos', COALESCE((
      SELECT json_agg(row_to_json(t.*))
        FROM (SELECT * FROM lista ORDER BY valor_a_precio_venta DESC, nombre LIMIT p_limit) t
    ), '[]'::json)
  );
$function$;

CREATE OR REPLACE FUNCTION public.productos_para_reponer()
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
  -- La venta de siempre: entregada, por la fecha de entrega, sin canjes ni consumo interno, y menos lo
  -- que volvió con una nota de crédito. Sin los regalos.
  ventas AS (
    SELECT x.producto_id, SUM(x.q) AS vendido
      FROM (SELECT i.producto_id, i.cantidad AS q
              FROM pedidos pe
              JOIN pedido_items i ON i.pedido_id = pe.id
             WHERE pe.sucursal_id = v_sucursal_id
               AND pe.estado = 'entregado' AND pe.canal <> 'cambio' AND pe.tipo_factura IS DISTINCT FROM 'VB'
               AND public._dia_de_venta(pe.estado, pe.fecha, pe.fecha_entrega) BETWEEN v_hoy - (v_dias - 1) AND v_hoy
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

-- ---------------------------------------------------------------------------
-- 3 · Metas y Rendimiento: los pedidos con fecha desde el 1/1/2027.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public._metas_logrado(p_meta_ids bigint[])
 RETURNS TABLE(meta_id bigint, logrado numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH m AS MATERIALIZED (
    -- #1727 (decisión del dueño 02/12): si la venta a empleados cuenta para la meta. La regla con que
    -- se midió una meta cerrada o cumplida (su foto); si no, la de su sucursal (por defecto, no).
    SELECT mp.*, COALESCE(f.cuenta, pc.venta_empleados_cuenta_metas, false) AS cuenta_empleados
      FROM metas_preventista mp
      LEFT JOIN meta_venta_empleados_foto f ON f.meta_id = mp.id
      LEFT JOIN politicas_comerciales pc ON pc.sucursal_id = mp.sucursal_id
     WHERE mp.id = ANY(p_meta_ids)
  ),
  rango AS (
    SELECT m.preventista_id, m.sucursal_id, min(m.periodo) AS desde, max(m.periodo_fin) AS hasta
      FROM m
     GROUP BY m.preventista_id, m.sucursal_id
  ),
  -- Com-B7 (decisión del dueño del 28/11): el consumo de un empleado no cuenta
  -- para ninguna meta. Un pedido con cualquier pago con adelanto de sueldo queda
  -- afuera entero: sus renglones, sus notas, la cobertura y los clientes nuevos.
  con_adelanto AS MATERIALIZED (
    SELECT DISTINCT g.pedido_id FROM pagos g
     WHERE g.forma_pago = 'adelanto_sueldo' AND g.pedido_id IS NOT NULL
    -- #1721 (T7): y la que tuvo alguna vez un adelanto, aunque se haya devuelto (una nota de
    -- credito, desimputar, cancelar): la marca no se borra.
    UNION
    SELECT tp.id FROM pedidos tp WHERE tp.tuvo_adelanto_sueldo
  ),
  ped AS MATERIALIZED (
    -- `fecha` es el día en que cuenta para la meta (_dia_de_venta_metas).
    SELECT p.id, p.cliente_id, p.usuario_id, p.sucursal_id,
           public._dia_de_venta_metas(p.estado, p.fecha, p.fecha_entrega) AS fecha, p.total,
           public._es_venta_a_empleado(p.cliente_id, p.fecha) AS interno  -- #1727
      FROM rango r
      JOIN pedidos p ON p.usuario_id = r.preventista_id AND p.sucursal_id = r.sucursal_id
                    AND public._dia_de_venta_metas(p.estado, p.fecha, p.fecha_entrega) BETWEEN r.desde AND r.hasta
     WHERE p.estado = 'entregado'
       AND p.canal <> 'cambio'
       -- 3XB: el vale blanco no cuenta para ninguna meta.
       AND p.tipo_factura IS DISTINCT FROM 'VB'
       AND p.id NOT IN (SELECT con_adelanto.pedido_id FROM con_adelanto)
  ),
  -- Los renglones de cada boleta por su índice, boleta por boleta (LATERAL con
  -- OFFSET 0): sin estadísticas, el planner estimaba `ped` en una fila y
  -- recorría todos los renglones contra todas las boletas (N2 de la revisión de
  -- la v4: crear una nota tardaba de 8 a 27 s con 8.000 boletas).
  it AS MATERIALIZED (
    SELECT ped.id AS pedido_id, ped.usuario_id, ped.sucursal_id, ped.fecha, pi.cantidad, pi.subtotal, ped.interno,
           pi.producto_id, prod.categoria_id, prod.marca_id
      FROM ped
      CROSS JOIN LATERAL (
        SELECT x.cantidad, x.subtotal, x.producto_id
          FROM pedido_items x
         WHERE x.pedido_id = ped.id AND x.es_bonificacion IS NOT TRUE
        OFFSET 0
      ) pi
      -- #1262: LEFT. La línea de un producto borrado suma a las metas globales.
      LEFT JOIN productos prod ON prod.id = pi.producto_id
  ),
  -- La boleta de la nota se busca por id, nota por nota, y se le piden las
  -- condiciones de ped con el período de la meta: el LIMIT hace que el planner
  -- no la cruce antes con las metas ni la busque por otro índice. Sin
  -- estadísticas, cruzar las boletas del vendedor con las metas antes de las
  -- notas multiplicaba las filas (31 s con 500 notas).
  ncm AS MATERIALIZED (
    SELECT nm.meta_id, n.pedido_id, CASE WHEN mot.descuenta_unidades THEN -i.cantidad ELSE 0 END AS cantidad,
           -i.subtotal AS subtotal, i.producto_id, prod.categoria_id, prod.marca_id
      FROM nota_credito_venta_metas nm
      JOIN m ON m.id = nm.meta_id
      JOIN notas_credito_venta n ON n.id = nm.nota_credito_id
      CROSS JOIN LATERAL (
        SELECT p.usuario_id, p.sucursal_id, p.fecha, public._dia_de_venta_metas(p.estado, p.fecha, p.fecha_entrega) AS dia, p.estado, p.canal, p.tipo_factura, p.cliente_id
          FROM pedidos p WHERE p.id = n.pedido_id LIMIT 1
      ) bol
      JOIN nota_credito_venta_items i ON i.nota_credito_id = n.id
      JOIN public.nc_venta_motivos() mot ON mot.motivo = n.motivo
      LEFT JOIN productos prod ON prod.id = i.producto_id
     WHERE bol.usuario_id = m.preventista_id AND bol.sucursal_id = m.sucursal_id
       AND bol.dia BETWEEN m.periodo AND m.periodo_fin
       AND bol.estado = 'entregado' AND bol.canal <> 'cambio'
       AND bol.tipo_factura IS DISTINCT FROM 'VB'
       AND n.pedido_id NOT IN (SELECT con_adelanto.pedido_id FROM con_adelanto)
       AND (m.cuenta_empleados OR NOT public._es_venta_a_empleado(bol.cliente_id, bol.fecha))  -- #1727
  ),
  filas AS (
    SELECT m.id AS meta_id, it.cantidad, it.subtotal
      FROM m
      JOIN it ON it.usuario_id = m.preventista_id AND it.sucursal_id = m.sucursal_id
             AND it.fecha BETWEEN m.periodo AND m.periodo_fin
     WHERE m.tipo_meta IN ('facturacion', 'unidades')
       AND (m.marca_id     IS NULL OR it.marca_id     = m.marca_id)
       AND (m.categoria_id IS NULL OR it.categoria_id = m.categoria_id)
       AND (m.producto_ids IS NULL OR it.producto_id  = ANY(m.producto_ids))
       AND (m.cuenta_empleados OR NOT it.interno)  -- #1727
    UNION ALL
    SELECT m.id, ncm.cantidad, ncm.subtotal
      FROM m
      JOIN ncm ON ncm.meta_id = m.id
     WHERE m.tipo_meta IN ('facturacion', 'unidades')
       AND (m.marca_id     IS NULL OR ncm.marca_id     = m.marca_id)
       AND (m.categoria_id IS NULL OR ncm.categoria_id = m.categoria_id)
       AND (m.producto_ids IS NULL OR ncm.producto_id  = ANY(m.producto_ids))
  ),
  suma AS (
    SELECT filas.meta_id, SUM(filas.cantidad) AS cantidad, SUM(filas.subtotal) AS monto
      FROM filas GROUP BY filas.meta_id
  ),
  cob AS (
    SELECT m.id AS meta_id, COUNT(DISTINCT ped.cliente_id) AS n
      FROM m
      JOIN ped ON ped.usuario_id = m.preventista_id AND ped.sucursal_id = m.sucursal_id
              AND ped.fecha BETWEEN m.periodo AND m.periodo_fin
     WHERE m.tipo_meta = 'cobertura'
       -- Com-B8 (decisión del dueño del 27/11): cuenta el cliente con una venta
       -- de verdad. Un pedido de $ 0 (sólo regalo o sólo canje) no lo hace
       -- atendido (el envío solo no existe: sin productos el pedido no lleva
       -- envío, VENTA-A). El del adelanto ya quedó afuera en ped (Com-B7).
       AND ped.total > 0
       AND (m.cuenta_empleados OR NOT ped.interno)  -- #1727
     GROUP BY m.id
  ),
  -- Decisión del dueño del 28/11: el cliente es nuevo en la fecha del primer hecho
  -- que cuenta, un pedido entregado de más de $ 0 (no un vale, un canje ni un
  -- pedido con adelanto, Com-B7) o un pago a cuenta (plata: nunca un adelanto).
  -- Un pedido de $ 0 sin pago no lo hace nuevo; si después llega un pedido de
  -- más de $ 0 o un pago a cuenta, es nuevo en esa fecha. El nuevo por un pago a
  -- cuenta es del vendedor del primer pedido entregado del cliente o, si no
  -- tiene ninguno, del preventista asignado hoy.
  ped_cli AS (
    SELECT p.id, p.cliente_id, p.sucursal_id, p.usuario_id, p.fecha AS fecha_pedido, p.total,
           public._dia_de_venta_metas(p.estado, p.fecha, p.fecha_entrega) AS fecha
      FROM pedidos p
     WHERE p.estado = 'entregado' AND p.canal <> 'cambio'
       AND p.tipo_factura IS DISTINCT FROM 'VB'  -- 3XB: un vale no hace cliente nuevo
       -- Com-B7: el consumo de un empleado no hace cliente nuevo.
       AND p.id NOT IN (SELECT con_adelanto.pedido_id FROM con_adelanto)
       AND p.sucursal_id IN (SELECT m.sucursal_id FROM m WHERE m.tipo_meta = 'clientes_nuevos')
  ),
  primer_ped AS (
    SELECT DISTINCT ON (pc.cliente_id, pc.sucursal_id) pc.cliente_id, pc.sucursal_id, pc.usuario_id
      FROM ped_cli pc
     ORDER BY pc.cliente_id, pc.sucursal_id, pc.fecha, pc.id
  ),
  hechos AS (
    SELECT pc.cliente_id, pc.sucursal_id, pc.usuario_id, pc.fecha, 0 AS orden, pc.id, pc.fecha_pedido
      FROM ped_cli pc
     WHERE pc.total > 0
    UNION ALL
    -- El pago a cuenta de la ficha (la raíz, no los pedazos que imputa el FIFO).
    -- Con un pedido entregado, del vendedor de ese pedido; sin ninguno, del
    -- preventista asignado al cliente (decisión del dueño del 28/11). Es la
    -- asignación de HOY (cliente_preventistas): la tabla no guarda desde cuándo
    -- deja de valer una asignación (el historial está sólo en audit_logs), así
    -- que si después le cambian el preventista, el nuevo cliente pasa al de hoy.
    -- Libre o reservado para el admin (sin fila en cliente_preventistas): de nadie.
    SELECT g.cliente_id, g.sucursal_id, COALESCE(pp.usuario_id, asig.preventista_id), g.fecha, 1, g.id, g.fecha
      FROM pagos g
      LEFT JOIN primer_ped pp ON pp.cliente_id = g.cliente_id AND pp.sucursal_id = g.sucursal_id
      LEFT JOIN LATERAL (
        SELECT cp.preventista_id FROM cliente_preventistas cp
         WHERE cp.cliente_id = g.cliente_id
         ORDER BY cp.creado_en, cp.preventista_id
         LIMIT 1) asig ON pp.cliente_id IS NULL
     WHERE g.a_cuenta_al_cargar AND g.pago_origen_id IS NULL AND g.nota_credito_id IS NULL
       AND g.forma_pago IS DISTINCT FROM 'adelanto_sueldo'
       AND g.sucursal_id IN (SELECT m.sucursal_id FROM m WHERE m.tipo_meta = 'clientes_nuevos')
       AND COALESCE(pp.usuario_id, asig.preventista_id) IS NOT NULL
  ),
  primer AS (
    SELECT DISTINCT ON (h.cliente_id, h.sucursal_id) h.cliente_id, h.sucursal_id, h.usuario_id, h.fecha,
           h.fecha_pedido  -- la venta a empleados se mira en la fecha del pedido
      FROM hechos h
     ORDER BY h.cliente_id, h.sucursal_id, h.fecha, h.orden, h.id
  ),
  nuevos AS (
    SELECT m.id AS meta_id, COUNT(*) AS n
      FROM m
      JOIN primer pp ON pp.sucursal_id = m.sucursal_id AND pp.usuario_id = m.preventista_id
                    AND pp.fecha BETWEEN m.periodo AND m.periodo_fin
     WHERE m.tipo_meta = 'clientes_nuevos'
       -- #1727: un empleado (vinculado el día en que es nuevo) no es un cliente nuevo de la meta que no
       -- cuenta la venta a empleados.
       AND (m.cuenta_empleados OR NOT public._es_venta_a_empleado(pp.cliente_id, pp.fecha_pedido))
     GROUP BY m.id
  )
  SELECT m.id,
         (CASE m.tipo_meta
            WHEN 'facturacion'     THEN COALESCE(s.monto, 0)
            WHEN 'unidades'        THEN COALESCE(s.cantidad, 0)
            WHEN 'cobertura'       THEN COALESCE(c.n, 0)
            WHEN 'clientes_nuevos' THEN COALESCE(nu.n, 0)
          END)::numeric
    FROM m
    LEFT JOIN suma s    ON s.meta_id = m.id
    LEFT JOIN cob c     ON c.meta_id = m.id
    LEFT JOIN nuevos nu ON nu.meta_id = m.id;
$function$;

CREATE OR REPLACE FUNCTION public.avance_metas_preventista(p_preventista_id uuid DEFAULT NULL::uuid, p_periodo date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_target      uuid;
  v_mes_desde   date;
  v_mes_hasta   date;
  v_min         date;
  v_max         date;
  v_nombre      text;
  v_sucursales  bigint[];
  v_result      jsonb;
  v_sin_marca   integer := 0;
  v_hay_marca   boolean := false;
  v_hoy         date := public._tablero_hoy();  -- #1250: el día argentino
  v_suc_venta   bigint[];
  v_venta_mes   jsonb;
BEGIN
  v_target    := COALESCE(p_preventista_id, auth.uid());
  v_mes_desde := date_trunc('month', COALESCE(p_periodo, v_hoy))::date;
  v_mes_hasta := (v_mes_desde + interval '1 month - 1 day')::date;

  IF v_target IS NULL THEN
    RAISE EXCEPTION 'Sin usuario' USING ERRCODE = '42501';
  END IF;

  -- Com-B6 (1562-b5): quien llama actúa como preventista o es admin, y está
  -- activo (un desactivado no tiene ningún rol, #1474: los dos helpers dan false).
  IF auth.uid() IS NOT NULL AND NOT (public.es_preventista() OR public.es_admin()) THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NOT NULL AND v_target <> auth.uid() AND NOT es_admin() THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;

  SELECT nombre INTO v_nombre FROM perfiles WHERE id = v_target;

  SELECT array_agg(DISTINCT sucursal_id), min(periodo), max(periodo_fin)
    INTO v_sucursales, v_min, v_max
  FROM metas_preventista
  WHERE preventista_id = v_target AND activo
    AND periodo <= v_mes_hasta AND periodo_fin >= v_mes_desde
    -- #1074: un admin que mira a OTRO ve sólo las metas de las sucursales
    -- que tiene asignadas (el mismo cruce que guardar_meta_preventista). El
    -- servicio (auth.uid() NULL) y el propio preventista, todas.
    AND (auth.uid() IS NULL OR v_target = auth.uid()
         OR sucursal_id IN (SELECT us.sucursal_id FROM usuario_sucursales us
                             WHERE us.usuario_id = auth.uid()));

  -- #1075: si un admin mira a otro, no ve ninguna de sus metas y no comparte
  -- sucursal con él, tampoco se lleva el nombre.
  IF auth.uid() IS NOT NULL AND v_target <> auth.uid() AND v_sucursales IS NULL
     AND NOT EXISTS (
       SELECT 1 FROM usuario_sucursales mia
         JOIN usuario_sucursales suya ON suya.sucursal_id = mia.sucursal_id
        WHERE mia.usuario_id = auth.uid() AND suya.usuario_id = v_target) THEN
    v_nombre := NULL;
  END IF;

  -- #1727: la venta del mes, a clientes y a empleados, como la cuenta Rendimiento (renglones sin
  -- bonificar, menos las notas que restan del desempeño), en las sucursales del preventista que ve
  -- quien llama (#1074: el admin, las que comparte con él). El texto sale de la configuración.
  SELECT array_agg(us.sucursal_id) INTO v_suc_venta
    FROM usuario_sucursales us
   WHERE us.usuario_id = v_target
     AND (auth.uid() IS NULL OR v_target = auth.uid()
          OR us.sucursal_id IN (SELECT u2.sucursal_id FROM usuario_sucursales u2 WHERE u2.usuario_id = auth.uid()));
  SELECT jsonb_build_object(
           'clientes',  COALESCE(SUM(x.monto) FILTER (WHERE NOT x.interno), 0),
           'empleados', COALESCE(SUM(x.monto) FILTER (WHERE x.interno), 0),
           'empleados_cuenta_metas', public._venta_empleados_cuenta_metas(v_suc_venta))
    INTO v_venta_mes
    FROM (SELECT public._es_venta_a_empleado(p.cliente_id, p.fecha) AS interno, pi.subtotal AS monto
            FROM pedidos p
            JOIN pedido_items pi ON pi.pedido_id = p.id AND pi.es_bonificacion IS NOT TRUE
           WHERE p.usuario_id = v_target AND p.estado = 'entregado' AND p.canal <> 'cambio'
             AND p.tipo_factura IS DISTINCT FROM 'VB'
             AND p.sucursal_id = ANY(v_suc_venta) 
             AND public._dia_de_venta_metas(p.estado, p.fecha, p.fecha_entrega) BETWEEN v_mes_desde AND v_mes_hasta
          UNION ALL
          SELECT public._es_venta_a_empleado(pe.cliente_id, pe.fecha), -n.monto
            FROM public._nc_rendimiento(COALESCE(v_suc_venta, '{}'::bigint[]), v_mes_desde, v_mes_hasta) n
            JOIN pedidos pe ON pe.id = n.pedido_id
           WHERE n.usuario_id = v_target) x;

  IF v_sucursales IS NULL THEN
    RETURN jsonb_build_object(
      'venta_mes', v_venta_mes,
      'preventista_id', v_target,
      'nombre', v_nombre,
      'periodo', v_mes_desde,
      'dias_transcurridos', LEAST(EXTRACT(DAY FROM v_hoy)::int, EXTRACT(DAY FROM v_mes_hasta)::int),
      'dias_periodo', EXTRACT(DAY FROM v_mes_hasta)::int,
      'metas', '[]'::jsonb,
      'resumen', jsonb_build_object('total', 0, 'cumplidas', 0, 'en_riesgo', 0),
      'productos_sin_marca', 0
    );
  END IF;

  WITH
  metas AS (
    SELECT * FROM metas_preventista
    WHERE preventista_id = v_target AND activo
      AND periodo <= v_mes_hasta AND periodo_fin >= v_mes_desde
      AND sucursal_id = ANY(v_sucursales)  -- #1074
  ),
  -- B16 (decisión del dueño del 17/11): lo logrado es una sola cuenta,
  -- _metas_logrado (las ventas del vendedor en el período, menos las notas que
  -- restan de cada meta según su foto), de una pasada para todas las metas. La
  -- foto de la nota la usa para saber si una meta estaba cumplida.
  ml AS MATERIALIZED (
    SELECT * FROM public._metas_logrado(ARRAY(SELECT metas.id FROM metas))
  ),
  logrado AS MATERIALIZED (
    SELECT m.*,
      (m.periodo_fin - m.periodo + 1) AS dias_periodo,
      GREATEST(0, LEAST(v_hoy - m.periodo + 1, m.periodo_fin - m.periodo + 1)) AS dias_trans,
      COALESCE(ml.logrado, 0) AS logrado
    FROM metas m
    LEFT JOIN ml ON ml.meta_id = m.id
  ),
  calc AS (
    SELECT l.*,
      ROUND(l.valor_objetivo * l.dias_trans / NULLIF(l.dias_periodo, 0), 2) AS objetivo_prorrateado,
      ROUND(100 * l.logrado / NULLIF(l.valor_objetivo, 0), 1) AS pct,
      (l.dias_trans::numeric / NULLIF(l.dias_periodo, 0)) AS avance_periodo
    FROM logrado l
  ),
  estados AS (
    SELECT c.*,
      CASE
        WHEN c.logrado >= c.valor_objetivo THEN 'cumplida'
        WHEN c.logrado >= COALESCE(c.objetivo_prorrateado, 0) THEN 'adelantado'
        WHEN c.avance_periodo < 0.25 THEN 'en_curso'
        WHEN c.logrado >= 0.8 * COALESCE(c.objetivo_prorrateado, 0) THEN 'en_curso'
        ELSE 'en_riesgo'
      END AS estado
    FROM calc c
  )
  SELECT jsonb_build_object(
    'preventista_id', v_target,
    'nombre', v_nombre,
    'periodo', v_mes_desde,
    'dias_transcurridos', LEAST(EXTRACT(DAY FROM v_hoy)::int, EXTRACT(DAY FROM v_mes_hasta)::int),
    'dias_periodo', EXTRACT(DAY FROM v_mes_hasta)::int,
    'metas', COALESCE(jsonb_agg(jsonb_build_object(
        'id', c.id,
        'tipo_meta', c.tipo_meta,
        'unidad', CASE c.tipo_meta
                    WHEN 'facturacion' THEN '$'
                    WHEN 'unidades'    THEN 'u'
                    ELSE 'clientes' END,
        'alcance', CASE
          WHEN c.marca_id IS NOT NULL THEN jsonb_build_object(
            'tipo', 'marca', 'id', c.marca_id,
            'nombre', (SELECT nombre FROM marcas WHERE id = c.marca_id))
          WHEN c.categoria_id IS NOT NULL THEN jsonb_build_object(
            'tipo', 'categoria', 'id', c.categoria_id,
            'nombre', (SELECT nombre FROM categorias WHERE id = c.categoria_id))
          WHEN c.producto_ids IS NOT NULL THEN jsonb_build_object(
            'tipo', 'productos', 'id', NULL,
            'nombre', CASE WHEN cardinality(c.producto_ids) = 1
              THEN (SELECT nombre FROM productos WHERE id = c.producto_ids[1])
              ELSE cardinality(c.producto_ids) || ' productos' END,
            'productos', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', p.id, 'nombre', p.nombre) ORDER BY p.nombre), '[]'::jsonb)
                          FROM productos p WHERE p.id = ANY(c.producto_ids)))
          ELSE jsonb_build_object('tipo', 'global', 'id', NULL, 'nombre', NULL)
        END,
        'desde', c.periodo,
        'hasta', c.periodo_fin,
        'dias_periodo', c.dias_periodo,
        'dias_transcurridos', c.dias_trans,
        'periodo_personalizado', (c.periodo <> date_trunc('month', c.periodo)::date
                                  OR c.periodo_fin <> (date_trunc('month', c.periodo) + interval '1 month - 1 day')::date),
        'marca_id', c.marca_id,
        'categoria_id', c.categoria_id,
        'producto_ids', c.producto_ids,
        'objetivo', c.valor_objetivo,
        'logrado', c.logrado,
        'pct', COALESCE(c.pct, 0),
        'objetivo_prorrateado', COALESCE(c.objetivo_prorrateado, 0),
        'estado', c.estado
      ) ORDER BY c.tipo_meta, c.id), '[]'::jsonb),
    'resumen', jsonb_build_object(
      'total', COUNT(*),
      'cumplidas', COUNT(*) FILTER (WHERE c.estado = 'cumplida'),
      'en_riesgo', COUNT(*) FILTER (WHERE c.estado = 'en_riesgo')
    )
  ) INTO v_result
  FROM estados c;

  SELECT EXISTS (
    SELECT 1 FROM metas_preventista
    WHERE preventista_id = v_target AND activo
      AND periodo <= v_mes_hasta AND periodo_fin >= v_mes_desde
      AND marca_id IS NOT NULL
      AND sucursal_id = ANY(v_sucursales)  -- #1074
  ) INTO v_hay_marca;

  IF v_hay_marca THEN
    SELECT COUNT(*) INTO v_sin_marca
    FROM productos WHERE marca_id IS NULL AND sucursal_id = ANY(v_sucursales);
  END IF;

  RETURN v_result || jsonb_build_object('productos_sin_marca', v_sin_marca, 'venta_mes', v_venta_mes);
END;
$function$;

CREATE OR REPLACE FUNCTION public.rendimiento_preventistas(p_sucursal_id bigint DEFAULT NULL::bigint, p_periodo date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_periodo    date := date_trunc('month', COALESCE(p_periodo, public._tablero_hoy()))::date;
  v_hasta      date;
  v_sucursales bigint[];
  v_asignadas  bigint[];
  v_es_servicio boolean := auth.uid() IS NULL;
  v_result     jsonb;
BEGIN
  v_hasta := (v_periodo + interval '1 month - 1 day')::date;

  IF NOT v_es_servicio AND NOT es_admin() THEN
    RAISE EXCEPTION 'Solo un admin puede ver el rendimiento del equipo' USING ERRCODE = '42501';
  END IF;

  IF v_es_servicio THEN
    SELECT array_agg(id) INTO v_asignadas FROM sucursales;
  ELSE
    SELECT array_agg(sucursal_id) INTO v_asignadas
    FROM usuario_sucursales WHERE usuario_id = auth.uid();
  END IF;

  IF p_sucursal_id IS NULL THEN
    v_sucursales := public._sucursales_red();  -- #1262 (REP-8)
  ELSE
    IF NOT v_es_servicio AND NOT (p_sucursal_id = ANY(v_asignadas)) THEN
      RAISE EXCEPTION 'Acceso denegado: la sucursal % no está asignada al usuario', p_sucursal_id
        USING ERRCODE = '42501';
    END IF;
    v_sucursales := ARRAY[p_sucursal_id];
  END IF;

  IF v_sucursales IS NULL OR array_length(v_sucursales, 1) IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado: sin sucursales disponibles' USING ERRCODE = '42501';
  END IF;

  WITH
  ped AS MATERIALIZED (
    SELECT id, cliente_id, usuario_id, sucursal_id, total, fecha  -- #1727
    FROM pedidos
    WHERE estado = 'entregado' AND canal <> 'cambio'
      AND tipo_factura IS DISTINCT FROM 'VB'
      AND public._dia_de_venta_metas(estado, fecha, fecha_entrega) BETWEEN v_periodo AND v_hasta
      AND sucursal_id = ANY(v_sucursales)
  ),
  it AS MATERIALIZED (
    SELECT p.usuario_id, pi.cantidad, pi.subtotal,
           -- #1262 (REP-7): costo_valuacion, no una copia. NULL = sin costo.
           pi.cantidad * public.costo_valuacion(pi.costo_unitario_al_crear, prod.costo_promedio,
             prod.costo_real, prod.costo_sin_iva, prod.impuestos_internos) AS costo,
           COALESCE(mar.nombre, '(sin marca)')          AS marca,
           CASE WHEN prod.id IS NULL THEN '(producto borrado)'
                -- 1562-b7 (#1562, D43): el mismo rótulo en todos los reportes.
                ELSE public._rubro_rotulo(COALESCE(cat.nombre, prod.categoria)) END AS categoria,
           public._es_venta_a_empleado(p.cliente_id, p.fecha) AS interno  -- #1727
    FROM ped p
    JOIN pedido_items pi ON pi.pedido_id = p.id
    LEFT JOIN productos prod ON prod.id = pi.producto_id  -- #1262 (REP-1)
    LEFT JOIN marcas mar ON mar.id = prod.marca_id
    LEFT JOIN categorias cat ON cat.id = prod.categoria_id  -- 1562-b7: el rubro
    WHERE pi.es_bonificacion IS NOT TRUE
    UNION ALL
    -- B16 (decisiones del dueño del 17/11 y del 18/11): las notas que le
    -- descuentan al vendedor restan de su desempeño con su foto (_nc_rendimiento:
    -- la plata y, si el motivo lo dice, las unidades). Una línea acreditada sin costo
    -- resta de la venta sin costo. B22 v3 («Sí, las dos», el dueño el 18/11): lo
    -- que la nota devolvió de verdad resta también su costo, el de la foto de la
    -- línea; las unidades siguen siendo las del motivo.
    SELECT n.usuario_id, -n.cantidad, -n.monto,
           -n.cantidad_mercaderia * public.costo_valuacion(n.costo_al_crear, prod.costo_promedio,
             prod.costo_real, prod.costo_sin_iva, prod.impuestos_internos),
           COALESCE(mar.nombre, '(sin marca)'),
           CASE WHEN prod.id IS NULL THEN '(producto borrado)'
                ELSE public._rubro_rotulo(COALESCE(cat.nombre, prod.categoria)) END,
           public._es_venta_a_empleado(pe.cliente_id, pe.fecha)
      FROM public._nc_rendimiento(v_sucursales, v_periodo, v_hasta) n
      JOIN pedidos pe ON pe.id = n.pedido_id
      LEFT JOIN productos prod ON prod.id = n.producto_id
      LEFT JOIN marcas mar ON mar.id = prod.marca_id
      LEFT JOIN categorias cat ON cat.id = prod.categoria_id
  ),
  primer_pedido AS (
    SELECT DISTINCT ON (p.cliente_id, p.sucursal_id)
           p.cliente_id, p.sucursal_id, p.usuario_id, public._dia_de_venta_metas(p.estado, p.fecha, p.fecha_entrega) AS fecha
    FROM pedidos p
    WHERE p.estado = 'entregado' AND p.canal <> 'cambio'
      AND p.tipo_factura IS DISTINCT FROM 'VB'
      AND p.sucursal_id = ANY(v_sucursales)
    ORDER BY p.cliente_id, p.sucursal_id, public._dia_de_venta_metas(p.estado, p.fecha, p.fecha_entrega), p.id
  ),
  metas AS (
    SELECT preventista_id, COUNT(*) AS total FROM metas_preventista
    WHERE activo AND sucursal_id = ANY(v_sucursales)
      AND periodo <= v_hasta AND periodo_fin >= v_periodo
    GROUP BY preventista_id
  ),
  gente AS (
    -- #1297 (REP-N2): un pedido sin usuario_id es venta. El NULL es la fila
    -- "(sin vendedor)", y por eso los cruces son con IS NOT DISTINCT FROM.
    SELECT usuario_id FROM ped
    UNION
    SELECT preventista_id FROM metas
    UNION
    SELECT us.usuario_id
    FROM usuario_sucursales us
    JOIN perfiles pf ON pf.id = us.usuario_id
    WHERE us.sucursal_id = ANY(v_sucursales)
      AND pf.rol = 'preventista'
      AND COALESCE(pf.activo, true)
  ),
  base AS (
    SELECT g.usuario_id,
           COUNT(p.id)                     AS pedidos,
           COUNT(DISTINCT p.cliente_id)    AS cobertura
    FROM gente g LEFT JOIN ped p ON p.usuario_id IS NOT DISTINCT FROM g.usuario_id
    GROUP BY g.usuario_id
  ),
  items AS (
    SELECT i.usuario_id,
           COALESCE(SUM(i.subtotal), 0) AS venta,
           COALESCE(SUM(i.cantidad), 0) AS unidades,
           COALESCE(SUM(i.subtotal - i.costo), 0) AS margen_comercial,
           -- #1262 (REP-7): la venta sin costo, que el margen deja fuera.
           COALESCE(SUM(i.subtotal) FILTER (WHERE i.costo IS NULL), 0) AS venta_sin_costo,
           -- #1727: la venta a empleados, dentro de venta.
           COALESCE(SUM(i.subtotal) FILTER (WHERE i.interno), 0) AS venta_empleados
    FROM it i GROUP BY i.usuario_id
  ),
  nuevos AS (
    SELECT pp.usuario_id, COUNT(*) AS clientes_nuevos
    FROM primer_pedido pp
    WHERE pp.fecha BETWEEN v_periodo AND v_hasta
    GROUP BY pp.usuario_id
  ),
  por_marca AS (
    SELECT t.usuario_id, jsonb_agg(jsonb_build_object(
             'marca', t.marca, 'venta', t.venta, 'unidades', t.unidades
           ) ORDER BY t.venta DESC) AS detalle
    FROM (SELECT usuario_id, marca, SUM(subtotal) AS venta, SUM(cantidad) AS unidades
          FROM it GROUP BY usuario_id, marca) t
    GROUP BY t.usuario_id
  ),
  por_categoria AS (
    SELECT t.usuario_id, jsonb_agg(jsonb_build_object(
             'categoria', t.categoria, 'venta', t.venta, 'unidades', t.unidades
           ) ORDER BY t.venta DESC) AS detalle
    FROM (SELECT usuario_id, categoria, SUM(subtotal) AS venta, SUM(cantidad) AS unidades
          FROM it GROUP BY usuario_id, categoria) t
    GROUP BY t.usuario_id
  )
  SELECT jsonb_build_object(
    'periodo', v_periodo,
    'venta_empleados_cuenta_metas', public._venta_empleados_cuenta_metas(v_sucursales),
    'preventistas', COALESCE(jsonb_agg(jsonb_build_object(
      'preventista_id', b.usuario_id,
      'nombre', CASE WHEN b.usuario_id IS NULL THEN '(sin vendedor)'
                       ELSE COALESCE(pf.nombre, '(sin perfil)') END,
      'rol', pf.rol,
      'pedidos', b.pedidos,
      'venta', COALESCE(i.venta, 0),
      'unidades', COALESCE(i.unidades, 0),
      'margen_comercial', COALESCE(i.margen_comercial, 0),
      'venta_sin_costo', COALESCE(i.venta_sin_costo, 0),
      'venta_empleados', COALESCE(i.venta_empleados, 0),
      'cobertura', b.cobertura,
      'clientes_nuevos', COALESCE(n.clientes_nuevos, 0),
      'ticket', ROUND(COALESCE(i.venta, 0) / NULLIF(b.pedidos, 0), 2),
      'metas_cargadas', COALESCE(mt.total, 0),
      'metas', avs.metas,
      'resumen_metas', avs.resumen,
      'por_marca', COALESCE(pm.detalle, '[]'::jsonb),
      'por_categoria', COALESCE(pc.detalle, '[]'::jsonb)
    ) ORDER BY COALESCE(mt.total, 0) DESC, COALESCE(i.venta, 0) DESC), '[]'::jsonb)
  ) INTO v_result
  FROM base b
  LEFT JOIN perfiles pf     ON pf.id = b.usuario_id
  LEFT JOIN items i         ON i.usuario_id IS NOT DISTINCT FROM b.usuario_id
  LEFT JOIN nuevos n        ON n.usuario_id IS NOT DISTINCT FROM b.usuario_id
  LEFT JOIN por_marca pm    ON pm.usuario_id IS NOT DISTINCT FROM b.usuario_id
  LEFT JOIN por_categoria pc ON pc.usuario_id IS NOT DISTINCT FROM b.usuario_id
  LEFT JOIN metas mt        ON mt.preventista_id = b.usuario_id
  LEFT JOIN LATERAL (
    -- #1297: CASE y no WHERE. El planner aplana este LATERAL y evalúa la función
    -- antes del filtro: en la fila "(sin vendedor)" la llamaría con NULL, y el
    -- NULL es "el usuario logueado".
    SELECT CASE WHEN mt.total > 0
                THEN avance_metas_preventista(b.usuario_id, v_periodo) END AS detalle
  ) av ON true
  -- #1075: el avance trae las metas de todas las sucursales del admin; acá
  -- quedan las de v_sucursales, y el resumen se cuenta sobre ésas (como
  -- metas_cargadas). Sin avance, metas vacías y resumen en cero.
  LEFT JOIN LATERAL (
    SELECT COALESCE(jsonb_agg(x.e ORDER BY x.ord), '[]'::jsonb) AS metas,
           jsonb_build_object(
             'total',     count(*),
             'cumplidas', count(*) FILTER (WHERE x.e->>'estado' = 'cumplida'),
             'en_riesgo', count(*) FILTER (WHERE x.e->>'estado' = 'en_riesgo')) AS resumen
      FROM jsonb_array_elements(av.detalle -> 'metas') WITH ORDINALITY AS x(e, ord)
      JOIN metas_preventista mp ON mp.id = (x.e->>'id')::bigint
     WHERE mp.sucursal_id = ANY(v_sucursales)
  ) avs ON true;

  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public._nc_rendimiento(p_sucs bigint[], p_desde date, p_hasta date)
 RETURNS TABLE(usuario_id uuid, producto_id bigint, cantidad integer, monto numeric, costo_al_crear numeric, cantidad_mercaderia integer, pedido_id bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT pe.usuario_id, i.producto_id,
         CASE WHEN mot.descuenta_unidades THEN i.cantidad ELSE 0 END,
         i.subtotal, pi.costo_unitario_al_crear,
         -- B22 v3: lo que devolvió de verdad (su costo resta del margen).
         CASE WHEN i.lotes_devueltos IS NOT NULL OR i.merma_id IS NOT NULL THEN i.cantidad ELSE 0 END,
         n.pedido_id  -- #1727
    FROM notas_credito_venta n
    JOIN nota_credito_venta_items i ON i.nota_credito_id = n.id
    JOIN pedidos pe ON pe.id = n.pedido_id
    JOIN public.nc_venta_motivos() mot ON mot.motivo = n.motivo
    LEFT JOIN pedido_items pi ON pi.id = i.pedido_item_id
   WHERE n.resta_rendimiento
     AND n.total > 0
     AND n.sucursal_id = ANY(p_sucs)
     AND public._dia_de_venta_metas(pe.estado, pe.fecha, pe.fecha_entrega) BETWEEN p_desde AND p_hasta
     AND pe.estado = 'entregado'
     AND COALESCE(pe.canal, 'app') <> 'cambio'
     AND pe.tipo_factura IS DISTINCT FROM 'VB'
$function$;

CREATE OR REPLACE FUNCTION public.notas_credito_venta_foto_vendedor()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_descuenta boolean;
  v_unidades  boolean;
  v_liquidada boolean;
  v_vendedor  uuid;
  v_fin_mes   date;
BEGIN
  IF TG_OP = 'UPDATE' AND TG_WHEN = 'BEFORE' THEN
    IF NEW.motivo IS DISTINCT FROM OLD.motivo THEN
      RAISE EXCEPTION 'El motivo de la nota de crédito #% no se cambia: lo que le resta al vendedor se decidió con ése. Anulala y cargá otra.', OLD.id
        USING ERRCODE = '22023';
    END IF;
    IF OLD.anulada AND NOT NEW.anulada THEN
      RAISE EXCEPTION 'La nota de crédito #% está anulada y no vuelve a estar vigente: cargá otra.', OLD.id
        USING ERRCODE = '22023';
    END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NOT (NEW.anulada AND NOT OLD.anulada) THEN
    IF TG_WHEN = 'BEFORE' THEN
      RETURN NEW;
    END IF;
    RETURN NULL;
  END IF;

  SELECT m.descuenta_vendedor, m.descuenta_unidades INTO v_descuenta, v_unidades
    FROM public.nc_venta_motivos() m WHERE m.motivo = NEW.motivo;
  v_descuenta := COALESCE(v_descuenta, false);
  v_unidades := COALESCE(v_unidades, false);
  -- El vendedor de hoy de la boleta (con perfil: sin él, nadie comisiona), y
  -- el último día del mes en que la boleta cuenta para su Rendimiento.
  SELECT CASE WHEN p.usuario_id IN (SELECT id FROM perfiles) THEN p.usuario_id END,
         (date_trunc('month', public._dia_de_venta_metas(p.estado, p.fecha, p.fecha_entrega)) + interval '1 month - 1 day')::date
    INTO v_vendedor, v_fin_mes
    FROM pedidos p
   WHERE p.id = NEW.pedido_id;
  -- ¿La comisión de la boleta ya se liquidó para ese vendedor? Lo que se
  -- liquida en paralelo no se cruza (H1 de la revisión): liquidar_empleado toma
  -- las boletas que congela FOR KEY SHARE antes de calcular, y la RPC de la nota
  -- y su anulación toman esta boleta FOR UPDATE antes de escribir la nota.
  v_liquidada := EXISTS (SELECT 1 FROM empleado_liquidacion_lineas l
                          WHERE l.pedido_id = NEW.pedido_id AND l.usuario_id = v_vendedor AND l.vigente);

  IF TG_OP = 'INSERT' THEN
    IF TG_WHEN = 'BEFORE' THEN
      NEW.resta_comision := v_descuenta AND NOT NEW.anulada AND v_vendedor IS NOT NULL AND NOT v_liquidada;
      -- Rendimiento (decisión del dueño del 18/11): si la nota se emite dentro
      -- del mes de su boleta. Una de octubre sobre una boleta de septiembre no
      -- cambia el Rendimiento de septiembre.
      NEW.resta_rendimiento := v_descuenta AND NOT NEW.anulada AND v_vendedor IS NOT NULL
                               AND public._tablero_hoy() <= v_fin_mes;
      RETURN NEW;
    END IF;
    IF v_descuenta AND NOT NEW.anulada AND v_vendedor IS NOT NULL THEN
      -- Las candidatas, y lo logrado de todas de una pasada (_metas_logrado).
      INSERT INTO nota_credito_venta_metas (nota_credito_id, meta_id)
      WITH cand AS MATERIALIZED (
        SELECT m.id, m.valor_objetivo
          FROM pedidos p
          JOIN metas_preventista m ON m.preventista_id = p.usuario_id AND m.sucursal_id = p.sucursal_id
         WHERE p.id = NEW.pedido_id
           AND m.activo
           AND (m.tipo_meta = 'facturacion' OR (m.tipo_meta = 'unidades' AND v_unidades))
           AND public._dia_de_venta_metas(p.estado, p.fecha, p.fecha_entrega) BETWEEN m.periodo AND m.periodo_fin
           AND public._tablero_hoy() <= m.periodo_fin
      )
      SELECT NEW.id, c.id
        FROM cand c
        JOIN public._metas_logrado(ARRAY(SELECT cand.id FROM cand)) ml ON ml.meta_id = c.id
       WHERE ml.logrado < c.valor_objetivo
       ORDER BY c.id;
    END IF;
    RETURN NULL;
  END IF;

  -- La anulación: vuelve lo que no quedó congelado.
  IF TG_WHEN = 'BEFORE' THEN
    NEW.resta_comision := OLD.resta_comision AND v_liquidada;
    NEW.resta_rendimiento := OLD.resta_rendimiento AND public._tablero_hoy() > v_fin_mes;
    RETURN NEW;
  END IF;
  DELETE FROM nota_credito_venta_metas nm
   USING metas_preventista m,
         public._metas_logrado(ARRAY(SELECT x.meta_id FROM nota_credito_venta_metas x
                                      WHERE x.nota_credito_id = NEW.id)) ml
   WHERE nm.nota_credito_id = NEW.id
     AND m.id = nm.meta_id
     AND ml.meta_id = m.id
     AND public._tablero_hoy() <= m.periodo_fin
     AND ml.logrado < m.valor_objetivo;
  RETURN NULL;
END
$function$;

-- El índice es por una expresión: sin esto el planner no sabe cuántos pedidos caen en un mes y elige mal (N8 de #1603).
ANALYZE public.pedidos;

NOTIFY pgrst, 'reload schema';

COMMIT;
