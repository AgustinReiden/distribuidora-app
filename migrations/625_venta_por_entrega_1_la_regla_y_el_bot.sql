-- =========================================================================
-- 625 · LA VENTA SE CUENTA POR LA FECHA DE ENTREGA (#1891), 1 de 4: la regla, el bot y la reposición
--
-- VA EN CUATRO PASOS (625 a 628) porque entera no entra en una sola llamada. Hasta la 628 la regla da la fecha del
-- pedido, o sea los números de siempre: recién la última la prende y arma el índice. Si se corta en el medio, nada cambió.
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
-- LOCKS: los de reemplazar funciones. El índice sobre pedidos va en la 628.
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
    ('notas_credito_venta_del_vendedor', 'b723f948a1025ed3efb52eb805434906'),
    ('bot_ventas_periodo', 'c1576d1548dff4853a44f3df5f547023'),
    ('bot_mis_ventas', '3eb79751fa7edb0f3f407f6d8b3dc050'),
    ('bot_ranking_preventistas_por_producto', 'e2e2fa9a67e4a09aea77f5f1b019084e'),
    ('bot_ficha_producto', 'bbb07b6af9ce07ca272d4535da9770b0'),
    ('bot_stock_y_ventas', 'cdef0037d54eff44b63c0c8d8e751909'),
    ('bot_productos_sin_venta_con_stock', '0a79e7f0a74abd23fa17ce02c627a83f'),
    ('productos_para_reponer', '137553e3d48f08d0794cbe1092066543')
    ) AS x(nombre, huella)
   WHERE (SELECT array_agg(md5(p.prosrc)) FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname = x.nombre) IS DISTINCT FROM ARRAY[x.huella];
  IF v_otras IS NOT NULL THEN
    RAISE EXCEPTION 'cambiaron después de escribir esta migración (o ya está aplicada): %. Rehacerla sobre lo vivo.', v_otras;
  END IF;
END
$guarda$;

-- ---------------------------------------------------------------------------
-- 1 · La regla, apagada: la prende la 628.
-- ---------------------------------------------------------------------------
-- Sin SET search_path a propósito: así Postgres la expande dentro de la consulta y puede usar el índice. No llama a
-- nada que dependa de él. Espejo en src/utils/diaDeVenta.ts (src/utils/diaDeVenta.espejo.json).
CREATE FUNCTION public._dia_de_venta(p_estado text, p_fecha date, p_entrega timestamptz)
 RETURNS date
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT p_fecha
$function$;

-- Metas y Rendimiento: la misma regla desde el 1/1/2027. Un pedido del 30/12 entregado el 2/1 cuenta en diciembre,
-- como contaba, y no otra vez en enero.
CREATE FUNCTION public._dia_de_venta_metas(p_estado text, p_fecha date, p_entrega timestamptz)
 RETURNS date
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT p_fecha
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

NOTIFY pgrst, 'reload schema';

COMMIT;
