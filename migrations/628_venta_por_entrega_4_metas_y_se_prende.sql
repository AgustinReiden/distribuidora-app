-- =========================================================================
-- 628 · LA VENTA SE CUENTA POR LA FECHA DE ENTREGA (#1891), 4 de 4: metas, Rendimiento, y se prende
--
-- Qué cambia, por qué y cómo se vuelve atrás: en la 625. Es la que cambia los números.
-- LOCKS: un índice sobre pedidos, que frena las escrituras mientras se arma (segundos): aplicar fuera del horario
-- de trabajo.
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
  -- La regla se prende con todo lo anterior puesto: si falta un reporte, quedaría uno por la entrega y otro por el pedido.
  SELECT string_agg(x.nombre, ', ' ORDER BY x.nombre) INTO v_otras
    FROM (VALUES
    ('_ventas_nc', '320f12e8c57a1c33e4c36291e39c45e1'),
    ('_tablero_ventas', 'fbe6296f74fb8ee0f4f52bc877262cf3'),
    ('tablero_top_clientes_zona', 'c958df0f6142ddbf96d5f2f165d94b81'),
    ('_eerr_venta_sucursales', 'f81d6516af57c5f247ab662d8fc367c7'),
    ('_eerr_iva_compras', '84d71e6042d13f7bb1dab8f3fde30fc9'),
    ('notas_credito_venta_del_vendedor', '62291dea6c0ec3d9e2a911b228b09c7f'),
    ('bot_ventas_periodo', '8e364301576c5bd3809c582d75e39fbd'),
    ('bot_mis_ventas', '291ea6baacd0ce38a18c0012d7f2998b'),
    ('bot_ranking_preventistas_por_producto', '88c0388a630540cb4551acea7296ab25'),
    ('bot_ficha_producto', 'c4ecf2f79d04a4c11d241b9b7a653907'),
    ('bot_stock_y_ventas', 'b3dc1e78efc500aad52f7eb392ca686e'),
    ('bot_productos_sin_venta_con_stock', 'ce21bf6ea6763c675f87f8928ec9bd9b'),
    ('productos_para_reponer', '6257e10903122b1ab029fa8525ce6e8e'),
    ('reporte_gerencial', '3c7eae4e31812edc78b34ee5df99a25f'),
    ('reporte_ventas_por_cliente', 'e97f3860a94d7c37cb471337f7807433'),
    ('reporte_ventas_por_preventista', '29c05c0cbbd2e24c8618f3e83cfb53ef'),
    ('reporte_rentabilidad', '974e00271c634a006cd6ed968e37b309'),
    ('reporte_bonificaciones', '02d13a2c48f656152b4c78134fe385b4'),
    ('reporte_combos', '9e4f6e56413ade4417ae9d6fc58e0a7d'),
    ('reporte_alerta_detalle', '53da5ff8b8f5f8e0d37693b73e2d390a'),
    ('calcular_comisiones', 'aadc5a3e3b9e0142bc16df8fb9d53352')
    ) AS x(nombre, huella)
   WHERE (SELECT array_agg(md5(p.prosrc)) FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname = x.nombre) IS DISTINCT FROM ARRAY[x.huella];
  IF v_otras IS NOT NULL THEN
    RAISE EXCEPTION 'faltan las migraciones 625 a 627 (no están como las dejaron): %', v_otras;
  END IF;
END
$guarda$;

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

-- ---------------------------------------------------------------------------
-- 4 · Se prende la regla.
-- ---------------------------------------------------------------------------
-- Sin SET search_path a propósito: así Postgres la expande dentro de la consulta y puede usar el índice. No llama a
-- nada que dependa de él. Espejo en src/utils/diaDeVenta.ts (src/utils/diaDeVenta.espejo.json).
CREATE OR REPLACE FUNCTION public._dia_de_venta(p_estado text, p_fecha date, p_entrega timestamptz)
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
CREATE OR REPLACE FUNCTION public._dia_de_venta_metas(p_estado text, p_fecha date, p_entrega timestamptz)
 RETURNS date
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
AS $function$
  SELECT CASE WHEN p_fecha >= DATE '2027-01-01' THEN public._dia_de_venta(p_estado, p_fecha, p_entrega)
              ELSE p_fecha END
$function$;

CREATE INDEX idx_pedidos_sucursal_dia_de_venta
    ON public.pedidos (sucursal_id, public._dia_de_venta(estado, fecha, fecha_entrega));

-- El índice es por una expresión: sin esto el planner no sabe cuántos pedidos caen en un mes y elige mal (N8 de #1603).
ANALYZE public.pedidos;

NOTIFY pgrst, 'reload schema';

COMMIT;
