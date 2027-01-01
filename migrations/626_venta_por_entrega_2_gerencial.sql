-- =========================================================================
-- 626 · LA VENTA SE CUENTA POR LA FECHA DE ENTREGA (#1891), 2 de 4: el reporte gerencial
--
-- Qué cambia, por qué y cómo se vuelve atrás: en la 625. Con la regla todavía apagada, da los números de siempre.
-- LOCKS: el de reemplazar una función.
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
    ('reporte_gerencial', '94f032621adf97696f22b978cec5e8bf')
    ) AS x(nombre, huella)
   WHERE (SELECT array_agg(md5(p.prosrc)) FROM pg_proc p
           WHERE p.pronamespace = 'public'::regnamespace AND p.proname = x.nombre) IS DISTINCT FROM ARRAY[x.huella];
  IF v_otras IS NOT NULL THEN
    RAISE EXCEPTION 'cambiaron después de escribir esta migración (o ya está aplicada): %. Rehacerla sobre lo vivo.', v_otras;
  END IF;
END
$guarda$;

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

COMMIT;
