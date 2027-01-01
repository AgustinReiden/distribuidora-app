-- =========================================================================
-- 627 · LA VENTA SE CUENTA POR LA FECHA DE ENTREGA (#1891), 3 de 4: los demás reportes y Comisiones
--
-- Qué cambia, por qué y cómo se vuelve atrás: en la 625. Con la regla todavía apagada, da los números de siempre.
-- LOCKS: los de reemplazar funciones.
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
    ('reporte_ventas_por_cliente', '442b0321605d0c016afc2eec91cd8be6'),
    ('reporte_ventas_por_preventista', '1b8ed7494230d24bce985817b633af52'),
    ('reporte_rentabilidad', 'dbd84d097cf2b3492dc0ccd32b69241f'),
    ('reporte_bonificaciones', '3181c1efee8f6dc748f99878b9041e2b'),
    ('reporte_combos', '6ad4c0ddb8e103f451f6a0c76663418a'),
    ('reporte_alerta_detalle', '6497eda578300c3ab8aff643e93a038f'),
    ('calcular_comisiones', 'f38d4a50d825aed08e982c20069af5b2')
    ) AS x(nombre, huella)
   WHERE (SELECT array_agg(md5(p.prosrc)) FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname = x.nombre) IS DISTINCT FROM ARRAY[x.huella];
  IF v_otras IS NOT NULL THEN
    RAISE EXCEPTION 'cambiaron después de escribir esta migración (o ya está aplicada): %. Rehacerla sobre lo vivo.', v_otras;
  END IF;
END
$guarda$;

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

COMMIT;
