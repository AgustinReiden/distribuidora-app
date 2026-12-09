-- =========================================================================
-- 585_jornadas_sin_ventana_con_piso.sql  (#1725; lo que pidió la revisión de la T5, #1726)
--
-- Las jornadas del preventista (`jornadas_preventista`, `jornada_preventista_detalle`) seguían con
-- el cálculo de antes de la T5:
--
--  1 · Miraban sólo pedidos con `fecha` hasta 90 días antes del rango. Un pedido tomado hace 120
--      días y entregado hoy no figuraba en la jornada de hoy de su vendedor.
--  2 · El monto de un cancelado caía a `total_real` cuando `total` era 0, y `total_real` es la base
--      del margen (el neto en una FC), no lo que valía la boleta: un cancelado de $ 5.000 (neto
--      $ 4.132) figuraba con $ 4.132, o 0 desde la 235. Ahora sale de la foto de la cancelación
--      (`pedido_cancelacion_foto`, la 559), como en el transportista. Para el preventista el monto
--      es el de la venta («venta por vendedor»: `GREATEST(total - cargo_envio, 0)`): en la foto,
--      `total - cargo_envio`.
--
-- Y el piso (el comentario de #1725): la T5 sacó la ventana en las del transportista, pero los
-- cancelados y las entregas sin fecha de entrega quedaron sin piso (se calculaban todos los del
-- chofer, desde siempre, y los filtraba el rango). En las cuatro, ahora:
--   · una entrega con `fecha_entrega` cuenta por su día: entra sólo si ese día está en el rango;
--   · un cancelado, o una entrega sin `fecha_entrega`, cuenta por el día de su cambio de estado en
--     el historial (o, si no hay, por la fecha del pedido). Entra si la fecha del pedido está en el
--     rango o si tiene un cambio de estado en el rango (`pedido_historial`, por su índice de
--     `created_at`). Cualquier pedido cuyo día cae en el rango cumple una de las dos: si el día sale
--     del historial, esa fila es un cambio de estado del rango; si no, el día es la fecha del pedido.
--     Así no se pierde una entrega vieja, y lo que se calcula es lo del rango, no toda la historia.
--   · Lo de antes en el transportista (`p.fecha <= p_hasta` para un cancelado) perdía el cancelado
--     de un pedido con fecha posterior a su cancelación (un admin no tiene techo en la fecha); éste
--     no.
-- El día, el desenlace, los totales y los pendientes no cambian.
--
-- PREMISAS: el md5 de prosrc de las cuatro funciones (prod, 08/12, tras la 581).
-- LOCKS: ninguno sobre tablas (sólo CREATE OR REPLACE de funciones STABLE de lectura).
-- Revertir: cada función a su cuerpo anterior (el de la 562 para las del transportista y para
-- jornadas_preventista; el de la 397 para jornada_preventista_detalle), que está en el ledger.
-- =========================================================================

BEGIN;

DO $lf$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
END
$lf$;

SET LOCAL lock_timeout = '5s';

DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.jornadas_preventista(date,date,uuid)',           '4755a3c5a34386977d14f75a803caac4'),
    ('public.jornada_preventista_detalle(date,uuid)',         '4ccd02f0c627c285af8d8fb2626f7d15'),
    ('public.jornadas_transportista(date,date,uuid)',         '93ffbc750d36424d0f20fb735d964e62'),
    ('public.jornada_transportista_detalle(date,uuid)',       '9bb07cf47b584cb746c567b32da3b759')
  ) AS t(f, h)
  LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig 585 · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig 585 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
END
$premisas$;

-- -------------------------------------------------------------------------
-- 1 · jornadas_preventista
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.jornadas_preventista(p_desde date, p_hasta date, p_preventista_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_target    uuid;
  v_nombre    text;
  v_sucursal  bigint;
  v_dias      jsonb;
  v_pend      jsonb;
  v_totales   jsonb;
BEGIN
  v_target := COALESCE(p_preventista_id, auth.uid());

  IF v_target IS NULL THEN
    RAISE EXCEPTION 'Sin usuario' USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NOT NULL AND v_target <> auth.uid() AND NOT es_encargado_o_admin() THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;

  IF p_desde IS NULL OR p_hasta IS NULL OR p_hasta < p_desde THEN
    RAISE EXCEPTION 'Rango de fechas invalido' USING ERRCODE = '22007';
  END IF;

  v_sucursal := current_sucursal_id();

  -- 1564-b3 (T5): el nombre, sólo de alguien de esta sucursal (o con pedidos en ella).
  SELECT pe.nombre INTO v_nombre FROM perfiles pe
   WHERE pe.id = v_target
     AND (EXISTS (SELECT 1 FROM usuario_sucursales us
                   WHERE us.usuario_id = v_target AND us.sucursal_id = v_sucursal)
          OR EXISTS (SELECT 1 FROM pedidos px
                      WHERE px.usuario_id = v_target AND px.sucursal_id = v_sucursal));

  WITH resueltos AS (
    SELECT
      CASE
        WHEN p.estado = 'entregado' THEN
          COALESCE((p.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,
                   (SELECT (h.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                      FROM pedido_historial h
                     WHERE h.pedido_id = p.id
                       AND h.campo_modificado = 'estado'
                       AND h.valor_nuevo = 'entregado'
                     ORDER BY h.created_at DESC
                     LIMIT 1),
                   p.fecha)
        ELSE
          COALESCE((SELECT (h.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                      FROM pedido_historial h
                     WHERE h.pedido_id = p.id
                       AND h.campo_modificado = 'estado'
                       AND h.valor_nuevo LIKE 'cancelado%'
                     ORDER BY h.created_at DESC
                     LIMIT 1),
                   p.fecha)
      END AS dia,
      CASE
        WHEN p.estado = 'entregado'
             AND EXISTS (SELECT 1 FROM salvedades_items s
                          WHERE s.pedido_id = p.id
                            AND s.estado_resolucion <> 'anulada')
          THEN 'entregado_con_salvedad'
        WHEN p.estado = 'entregado' THEN 'entregado'
        WHEN p.motivo_cancelacion_tipo IN
             ('error_de_carga','prueba','duplicado','unifica_pedidos','cambio_de_cliente','falta_stock')
          THEN 'administrativo'
        ELSE 'rechazado'
      END AS desenlace,
      CASE WHEN p.estado = 'cancelado'
        THEN COALESCE(NULLIF(GREATEST(p.total - p.cargo_envio, 0), 0),
                      -- #1725: lo que valía la venta al cancelarse (la foto de la 559), no total_real.
                      (SELECT NULLIF(GREATEST(cf.total - COALESCE(cf.cargo_envio, 0), 0), 0)
                         FROM pedido_cancelacion_foto cf
                        WHERE cf.pedido_id = p.id AND cf.revertida_at IS NULL
                        ORDER BY cf.id DESC LIMIT 1),
                      (SELECT COALESCE(SUM(pi.subtotal), 0) FROM pedido_items pi
                        WHERE pi.pedido_id = p.id))
        ELSE GREATEST(p.total - p.cargo_envio, 0) -- cargo_4: venta de productos
      END AS monto
    FROM pedidos p
    WHERE p.usuario_id  = v_target
      AND p.sucursal_id = v_sucursal
      AND p.canal <> 'cambio'
      AND p.tipo_factura IS DISTINCT FROM 'VB'
      AND p.estado IN ('entregado','cancelado')
      -- #1725: sin la ventana de 90 días, con un piso que no pierde entregas viejas. Una entrega
      -- con fecha cuenta por su día; el resto, por su cambio de estado (o la fecha del pedido),
      -- y entra si una de las dos cae en el rango (ver el encabezado de la 585).
      AND ((p.estado = 'entregado' AND p.fecha_entrega IS NOT NULL
            AND (p.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date BETWEEN p_desde AND p_hasta)
           OR ((p.estado = 'cancelado' OR p.fecha_entrega IS NULL)
               AND (p.fecha BETWEEN p_desde AND p_hasta
                    OR p.id IN (SELECT h.pedido_id FROM pedido_historial h
                                 WHERE h.campo_modificado = 'estado'
                                   AND h.created_at >= (p_desde::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires')
                                   AND h.created_at <  ((p_hasta + 1)::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires')))))
  ),
  del_rango AS (
    SELECT * FROM resueltos WHERE dia BETWEEN p_desde AND p_hasta
  ),
  por_dia AS (
    SELECT
      dia,
      COUNT(*)                                                        AS total,
      COUNT(*) FILTER (WHERE desenlace LIKE 'entregado%')             AS entregados,
      COUNT(*) FILTER (WHERE desenlace = 'entregado_con_salvedad')    AS con_salvedad,
      COUNT(*) FILTER (WHERE desenlace = 'rechazado')                 AS rechazados,
      COUNT(*) FILTER (WHERE desenlace = 'administrativo')            AS administrativos,
      COALESCE(SUM(monto) FILTER (WHERE desenlace LIKE 'entregado%'), 0) AS monto_entregado,
      COALESCE(SUM(monto) FILTER (WHERE desenlace = 'rechazado'), 0)     AS monto_rechazado
    FROM del_rango
    GROUP BY dia
  )
  SELECT
    COALESCE(jsonb_agg(jsonb_build_object(
      'dia',             d.dia,
      'total',           d.total,
      'entregados',      d.entregados,
      'con_salvedad',    d.con_salvedad,
      'rechazados',      d.rechazados,
      'administrativos', d.administrativos,
      'monto_entregado', d.monto_entregado,
      'monto_rechazado', d.monto_rechazado
    ) ORDER BY d.dia DESC), '[]'::jsonb),
    jsonb_build_object(
      'entregados',  COALESCE(SUM(d.entregados), 0),
      'rechazados',  COALESCE(SUM(d.rechazados), 0),
      'pct_rechazo', CASE
        WHEN COALESCE(SUM(d.entregados), 0) + COALESCE(SUM(d.rechazados), 0) = 0 THEN 0
        ELSE ROUND(100.0 * SUM(d.rechazados) / (SUM(d.entregados) + SUM(d.rechazados)), 1)
      END,
      'monto_rechazado', COALESCE(SUM(d.monto_rechazado), 0)
    )
  INTO v_dias, v_totales
  FROM por_dia d;

  SELECT jsonb_build_object(
    'total',     COUNT(*),
    'monto',     COALESCE(SUM(GREATEST(p.total - p.cargo_envio, 0)), 0),
    'mas_viejo', MIN(p.fecha)
  )
  INTO v_pend
  FROM pedidos p
  WHERE p.usuario_id  = v_target
    AND p.sucursal_id = v_sucursal
    AND p.canal <> 'cambio'
    AND p.tipo_factura IS DISTINCT FROM 'VB'
    AND p.estado NOT IN ('entregado','cancelado');

  RETURN jsonb_build_object(
    'preventista_id', v_target,
    'nombre',         v_nombre,
    'desde',          p_desde,
    'hasta',          p_hasta,
    'dias',           v_dias,
    'totales',        v_totales,
    'pendientes',     v_pend
  );
END;
$function$;

-- -------------------------------------------------------------------------
-- 2 · jornada_preventista_detalle
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.jornada_preventista_detalle(p_dia date, p_preventista_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_target   uuid;
  v_sucursal bigint;
  v_out      jsonb;
BEGIN
  v_target := COALESCE(p_preventista_id, auth.uid());

  IF v_target IS NULL THEN
    RAISE EXCEPTION 'Sin usuario' USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NOT NULL AND v_target <> auth.uid() AND NOT es_encargado_o_admin() THEN
    RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
  END IF;

  v_sucursal := current_sucursal_id();

  WITH candidatos AS (
    SELECT
      p.*,
      CASE
        WHEN p.estado = 'entregado' THEN
          COALESCE((p.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,
                   (SELECT (h.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                      FROM pedido_historial h
                     WHERE h.pedido_id = p.id
                       AND h.campo_modificado = 'estado'
                       AND h.valor_nuevo = 'entregado'
                     ORDER BY h.created_at DESC
                     LIMIT 1),
                   p.fecha)
        WHEN p.estado = 'cancelado' THEN
          COALESCE((SELECT (h.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                      FROM pedido_historial h
                     WHERE h.pedido_id = p.id
                       AND h.campo_modificado = 'estado'
                       AND h.valor_nuevo LIKE 'cancelado%'
                     ORDER BY h.created_at DESC
                     LIMIT 1),
                   p.fecha)
        ELSE NULL
      END AS dia
    FROM pedidos p
    WHERE p.usuario_id  = v_target
      AND p.sucursal_id = v_sucursal
      AND p.canal <> 'cambio'
      AND p.tipo_factura IS DISTINCT FROM 'VB'
      AND (
        -- #1725: sin la ventana de 90 días, con el piso de jornadas_preventista.
        (p_dia IS NOT NULL
         AND p.estado IN ('entregado','cancelado')
         AND ((p.estado = 'entregado' AND p.fecha_entrega IS NOT NULL
               AND (p.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date = p_dia)
              OR ((p.estado = 'cancelado' OR p.fecha_entrega IS NULL)
                  AND (p.fecha = p_dia
                       OR p.id IN (SELECT h.pedido_id FROM pedido_historial h
                                    WHERE h.campo_modificado = 'estado'
                                      AND h.created_at >= (p_dia::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires')
                                      AND h.created_at <  ((p_dia + 1)::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires'))))))
        OR (p_dia IS NULL AND p.estado NOT IN ('entregado','cancelado'))
      )
  ),
  filtrados AS (
    SELECT * FROM candidatos
    WHERE (p_dia IS NULL AND dia IS NULL) OR dia = p_dia
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'pedido_id', f.id,
    'cliente',   COALESCE(NULLIF(c.nombre_fantasia, ''), c.razon_social, 'Cliente'),
    'monto',     CASE WHEN f.estado = 'cancelado'
                   THEN COALESCE(NULLIF(GREATEST(f.total - f.cargo_envio, 0), 0),
                                 -- #1725: lo que valía la venta al cancelarse, no total_real.
                                 (SELECT NULLIF(GREATEST(cf.total - COALESCE(cf.cargo_envio, 0), 0), 0)
                                    FROM pedido_cancelacion_foto cf
                                   WHERE cf.pedido_id = f.id AND cf.revertida_at IS NULL
                                   ORDER BY cf.id DESC LIMIT 1),
                                 (SELECT COALESCE(SUM(pi.subtotal), 0) FROM pedido_items pi
                                   WHERE pi.pedido_id = f.id))
                   ELSE GREATEST(f.total - f.cargo_envio, 0) END, -- cargo_4: venta de productos
    'desenlace', CASE
      WHEN f.estado = 'entregado'
           AND EXISTS (SELECT 1 FROM salvedades_items s
                        WHERE s.pedido_id = f.id AND s.estado_resolucion <> 'anulada')
        THEN 'entregado_con_salvedad'
      WHEN f.estado = 'entregado' THEN 'entregado'
      WHEN f.estado = 'cancelado'
           AND f.motivo_cancelacion_tipo IN
               ('error_de_carga','prueba','duplicado','unifica_pedidos','cambio_de_cliente','falta_stock')
        THEN 'administrativo'
      WHEN f.estado = 'cancelado' THEN 'rechazado'
      ELSE 'pendiente'
    END,
    'estado',        f.estado,
    'fecha_pedido',  f.fecha,
    'motivo_tipo',   f.motivo_cancelacion_tipo,
    'motivo_nota',   NULLIF(btrim(COALESCE(f.motivo_cancelacion, '')), ''),
    'transportista', tr.nombre,
    'salvedades', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'producto',          pr.nombre,
        'cantidad_afectada', s.cantidad_afectada,
        'cantidad_original', s.cantidad_original,
        'motivo',            s.motivo,
        'descripcion',       NULLIF(btrim(COALESCE(s.descripcion, '')), ''),
        'monto_afectado',    s.monto_afectado
      ) ORDER BY pr.nombre), '[]'::jsonb)
      FROM salvedades_items s
      JOIN productos pr ON pr.id = s.producto_id
      WHERE s.pedido_id = f.id AND s.estado_resolucion <> 'anulada'
    )
  ) ORDER BY f.id DESC), '[]'::jsonb)
  INTO v_out
  FROM filtrados f
  LEFT JOIN clientes c ON c.id = f.cliente_id
  LEFT JOIN perfiles tr ON tr.id = f.transportista_id;

  RETURN v_out;
END;
$function$;

-- -------------------------------------------------------------------------
-- 3 · jornadas_transportista: el mismo piso (el resto, como la 562)
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.jornadas_transportista(p_desde date, p_hasta date, p_transportista_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_target    uuid;
  v_nombre    text;
  v_sucursal  bigint;
  v_dias      jsonb;
  v_pend      jsonb;
  v_totales   jsonb;
BEGIN
  v_target := COALESCE(p_transportista_id, auth.uid());

  IF v_target IS NULL THEN
    RAISE EXCEPTION 'Sin usuario' USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NOT NULL THEN
    IF v_target <> auth.uid() AND NOT es_encargado_o_admin() THEN
      RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
    END IF;
    -- es_transportista() incluye admin y rol extra (trampa 4): ver encabezado.
    IF NOT (es_transportista() OR es_encargado_o_admin()) THEN
      RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_desde IS NULL OR p_hasta IS NULL OR p_hasta < p_desde THEN
    RAISE EXCEPTION 'Rango de fechas invalido' USING ERRCODE = '22007';
  END IF;

  v_sucursal := current_sucursal_id();

  -- 1564-b3 (T5): el nombre, sólo de alguien de esta sucursal (o con pedidos en ella).
  SELECT pe.nombre INTO v_nombre FROM perfiles pe
   WHERE pe.id = v_target
     AND (EXISTS (SELECT 1 FROM usuario_sucursales us
                   WHERE us.usuario_id = v_target AND us.sucursal_id = v_sucursal)
          OR EXISTS (SELECT 1 FROM pedidos px
                      WHERE px.transportista_id = v_target AND px.sucursal_id = v_sucursal));

  -- Mismo cálculo de día, desenlace y monto que jornadas_preventista (179).
  WITH resueltos AS (
    SELECT
      CASE
        WHEN p.estado = 'entregado' THEN
          COALESCE((p.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,
                   (SELECT (h.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                      FROM pedido_historial h
                     WHERE h.pedido_id = p.id
                       AND h.campo_modificado = 'estado'
                       AND h.valor_nuevo = 'entregado'
                     ORDER BY h.created_at DESC
                     LIMIT 1),
                   p.fecha)
        ELSE
          COALESCE((SELECT (h.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                      FROM pedido_historial h
                     WHERE h.pedido_id = p.id
                       AND h.campo_modificado = 'estado'
                       AND h.valor_nuevo LIKE 'cancelado%'
                     ORDER BY h.created_at DESC
                     LIMIT 1),
                   p.fecha)
      END AS dia,
      CASE
        WHEN p.estado = 'entregado'
             AND EXISTS (SELECT 1 FROM salvedades_items s
                          WHERE s.pedido_id = p.id
                            AND s.estado_resolucion <> 'anulada')
          THEN 'entregado_con_salvedad'
        WHEN p.estado = 'entregado' THEN 'entregado'
        WHEN p.motivo_cancelacion_tipo IN
             ('error_de_carga','prueba','duplicado','unifica_pedidos','cambio_de_cliente','falta_stock')
          THEN 'administrativo'
        ELSE 'rechazado'
      END AS desenlace,
      CASE WHEN p.estado = 'cancelado'
        THEN COALESCE(NULLIF(p.total, 0),
                      -- Rend-B6 (T5): lo que valía al cancelarse (la foto de la 559), no total_real.
                      (SELECT NULLIF(cf.total, 0) FROM pedido_cancelacion_foto cf
                        WHERE cf.pedido_id = p.id AND cf.revertida_at IS NULL
                        ORDER BY cf.id DESC LIMIT 1),
                      (SELECT COALESCE(SUM(pi.subtotal), 0) FROM pedido_items pi
                        WHERE pi.pedido_id = p.id))
        ELSE p.total
      END AS monto
    FROM pedidos p
    WHERE p.transportista_id = v_target
      AND p.sucursal_id      = v_sucursal
      AND p.canal <> 'cambio'
      AND p.tipo_factura IS DISTINCT FROM 'VB'
      AND p.estado IN ('entregado','cancelado')
      -- Rend-B6 (T5): sin la ventana de 90 días. #1725: con el piso de jornadas_preventista. Una
      -- entrega con fecha cuenta por su día; el resto, por su cambio de estado (o la fecha del
      -- pedido), y entra si una de las dos cae en el rango (ver el encabezado de la 585).
      AND ((p.estado = 'entregado' AND p.fecha_entrega IS NOT NULL
            AND (p.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date BETWEEN p_desde AND p_hasta)
           OR ((p.estado = 'cancelado' OR p.fecha_entrega IS NULL)
               AND (p.fecha BETWEEN p_desde AND p_hasta
                    OR p.id IN (SELECT h.pedido_id FROM pedido_historial h
                                 WHERE h.campo_modificado = 'estado'
                                   AND h.created_at >= (p_desde::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires')
                                   AND h.created_at <  ((p_hasta + 1)::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires')))))
  ),
  del_rango AS (
    SELECT * FROM resueltos WHERE dia BETWEEN p_desde AND p_hasta
  ),
  por_dia AS (
    SELECT
      dia,
      COUNT(*)                                                        AS total,
      COUNT(*) FILTER (WHERE desenlace LIKE 'entregado%')             AS entregados,
      COUNT(*) FILTER (WHERE desenlace = 'entregado_con_salvedad')    AS con_salvedad,
      COUNT(*) FILTER (WHERE desenlace = 'rechazado')                 AS rechazados,
      COUNT(*) FILTER (WHERE desenlace = 'administrativo')            AS administrativos,
      COALESCE(SUM(monto) FILTER (WHERE desenlace LIKE 'entregado%'), 0) AS monto_entregado,
      COALESCE(SUM(monto) FILTER (WHERE desenlace = 'rechazado'), 0)     AS monto_rechazado
    FROM del_rango
    GROUP BY dia
  )
  SELECT
    COALESCE(jsonb_agg(jsonb_build_object(
      'dia',             d.dia,
      'total',           d.total,
      'entregados',      d.entregados,
      'con_salvedad',    d.con_salvedad,
      'rechazados',      d.rechazados,
      'administrativos', d.administrativos,
      'monto_entregado', d.monto_entregado,
      'monto_rechazado', d.monto_rechazado
    ) ORDER BY d.dia DESC), '[]'::jsonb),
    jsonb_build_object(
      'entregados',  COALESCE(SUM(d.entregados), 0),
      'rechazados',  COALESCE(SUM(d.rechazados), 0),
      'pct_rechazo', CASE
        WHEN COALESCE(SUM(d.entregados), 0) + COALESCE(SUM(d.rechazados), 0) = 0 THEN 0
        ELSE ROUND(100.0 * SUM(d.rechazados) / (SUM(d.entregados) + SUM(d.rechazados)), 1)
      END,
      'monto_rechazado', COALESCE(SUM(d.monto_rechazado), 0)
    )
  INTO v_dias, v_totales
  FROM por_dia d;

  -- Pendientes: asignados a él y todavía sin desenlace.
  SELECT jsonb_build_object(
    'total',     COUNT(*),
    'monto',     COALESCE(SUM(p.total), 0),
    'mas_viejo', MIN(p.fecha)
  )
  INTO v_pend
  FROM pedidos p
  WHERE p.transportista_id = v_target
    AND p.sucursal_id      = v_sucursal
    AND p.canal <> 'cambio'
    AND p.tipo_factura IS DISTINCT FROM 'VB'
    AND p.estado NOT IN ('entregado','cancelado');

  RETURN jsonb_build_object(
    'transportista_id', v_target,
    'nombre',           v_nombre,
    'desde',            p_desde,
    'hasta',            p_hasta,
    'dias',             v_dias,
    'totales',          v_totales,
    'pendientes',       v_pend
  );
END;
$function$;

-- -------------------------------------------------------------------------
-- 4 · jornada_transportista_detalle: el mismo piso
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.jornada_transportista_detalle(p_dia date, p_transportista_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_target   uuid;
  v_sucursal bigint;
  v_out      jsonb;
BEGIN
  v_target := COALESCE(p_transportista_id, auth.uid());

  IF v_target IS NULL THEN
    RAISE EXCEPTION 'Sin usuario' USING ERRCODE = '42501';
  END IF;

  IF auth.uid() IS NOT NULL THEN
    IF v_target <> auth.uid() AND NOT es_encargado_o_admin() THEN
      RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
    END IF;
    -- es_transportista() incluye admin y rol extra (trampa 4): ver encabezado.
    IF NOT (es_transportista() OR es_encargado_o_admin()) THEN
      RAISE EXCEPTION 'Acceso denegado' USING ERRCODE = '42501';
    END IF;
  END IF;

  v_sucursal := current_sucursal_id();

  WITH candidatos AS (
    SELECT
      p.*,
      CASE
        WHEN p.estado = 'entregado' THEN
          COALESCE((p.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,
                   (SELECT (h.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                      FROM pedido_historial h
                     WHERE h.pedido_id = p.id
                       AND h.campo_modificado = 'estado'
                       AND h.valor_nuevo = 'entregado'
                     ORDER BY h.created_at DESC
                     LIMIT 1),
                   p.fecha)
        WHEN p.estado = 'cancelado' THEN
          COALESCE((SELECT (h.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                      FROM pedido_historial h
                     WHERE h.pedido_id = p.id
                       AND h.campo_modificado = 'estado'
                       AND h.valor_nuevo LIKE 'cancelado%'
                     ORDER BY h.created_at DESC
                     LIMIT 1),
                   p.fecha)
        ELSE NULL
      END AS dia
    FROM pedidos p
    WHERE p.transportista_id = v_target
      AND p.sucursal_id      = v_sucursal
      AND p.canal <> 'cambio'
      AND p.tipo_factura IS DISTINCT FROM 'VB'
      AND (
        -- Rend-B6 (T5): sin la ventana de 90 días. #1725: con el piso de jornadas_transportista.
        (p_dia IS NOT NULL
         AND p.estado IN ('entregado','cancelado')
         AND ((p.estado = 'entregado' AND p.fecha_entrega IS NOT NULL
               AND (p.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date = p_dia)
              OR ((p.estado = 'cancelado' OR p.fecha_entrega IS NULL)
                  AND (p.fecha = p_dia
                       OR p.id IN (SELECT h.pedido_id FROM pedido_historial h
                                    WHERE h.campo_modificado = 'estado'
                                      AND h.created_at >= (p_dia::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires')
                                      AND h.created_at <  ((p_dia + 1)::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires'))))))
        OR (p_dia IS NULL AND p.estado NOT IN ('entregado','cancelado'))
      )
  ),
  filtrados AS (
    SELECT * FROM candidatos
    WHERE (p_dia IS NULL AND dia IS NULL) OR dia = p_dia
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'pedido_id', f.id,
    'cliente',   COALESCE(NULLIF(c.nombre_fantasia, ''), c.razon_social, 'Cliente'),
    'monto',     CASE WHEN f.estado = 'cancelado'
                   THEN COALESCE(NULLIF(f.total, 0),
                                 -- Rend-B6 (T5): lo que valía al cancelarse, no total_real.
                                 (SELECT NULLIF(cf.total, 0) FROM pedido_cancelacion_foto cf
                                   WHERE cf.pedido_id = f.id AND cf.revertida_at IS NULL
                                   ORDER BY cf.id DESC LIMIT 1),
                                 (SELECT COALESCE(SUM(pi.subtotal), 0) FROM pedido_items pi
                                   WHERE pi.pedido_id = f.id))
                   ELSE f.total END,
    'desenlace', CASE
      WHEN f.estado = 'entregado'
           AND EXISTS (SELECT 1 FROM salvedades_items s
                        WHERE s.pedido_id = f.id AND s.estado_resolucion <> 'anulada')
        THEN 'entregado_con_salvedad'
      WHEN f.estado = 'entregado' THEN 'entregado'
      WHEN f.estado = 'cancelado'
           AND f.motivo_cancelacion_tipo IN
               ('error_de_carga','prueba','duplicado','unifica_pedidos','cambio_de_cliente','falta_stock')
        THEN 'administrativo'
      WHEN f.estado = 'cancelado' THEN 'rechazado'
      ELSE 'pendiente'
    END,
    'estado',        f.estado,
    'fecha_pedido',  f.fecha,
    'motivo_tipo',   f.motivo_cancelacion_tipo,
    'motivo_nota',   NULLIF(btrim(COALESCE(f.motivo_cancelacion, '')), ''),
    -- Acá el transportista es uno mismo: lo que informa es quién vendió.
    'transportista', NULL,
    'vendedor',      ve.nombre,
    'salvedades', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'producto',          pr.nombre,
        'cantidad_afectada', s.cantidad_afectada,
        'cantidad_original', s.cantidad_original,
        'motivo',            s.motivo,
        'descripcion',       NULLIF(btrim(COALESCE(s.descripcion, '')), ''),
        'monto_afectado',    s.monto_afectado
      ) ORDER BY pr.nombre), '[]'::jsonb)
      FROM salvedades_items s
      JOIN productos pr ON pr.id = s.producto_id
      WHERE s.pedido_id = f.id AND s.estado_resolucion <> 'anulada'
    )
  ) ORDER BY f.id DESC), '[]'::jsonb)
  INTO v_out
  FROM filtrados f
  LEFT JOIN clientes c ON c.id = f.cliente_id
  LEFT JOIN perfiles ve ON ve.id = f.usuario_id;

  RETURN v_out;
END;
$function$;

-- -------------------------------------------------------------------------
-- POSCONDICIONES
-- -------------------------------------------------------------------------
DO $pos$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT p.oid, p.oid::regprocedure::text AS firma, p.prosrc, p.proconfig, p.prosecdef
             FROM pg_proc p
            WHERE p.oid IN ('public.jornadas_preventista(date,date,uuid)'::regprocedure,
                            'public.jornada_preventista_detalle(date,uuid)'::regprocedure,
                            'public.jornadas_transportista(date,date,uuid)'::regprocedure,
                            'public.jornada_transportista_detalle(date,uuid)'::regprocedure)
  LOOP
    IF NOT r.prosecdef OR NOT EXISTS (SELECT 1 FROM unnest(r.proconfig) c WHERE c ~ '^search_path=.*pg_temp$') THEN
      RAISE EXCEPTION 'mig 585 · % no es definer o su search_path no termina en pg_temp (%)', r.firma, r.proconfig;
    END IF;
    IF has_function_privilege('anon', r.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig 585 · % quedó con EXECUTE para anon', r.firma;
    END IF;
    IF NOT has_function_privilege('authenticated', r.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig 585 · % perdió el EXECUTE de authenticated', r.firma;
    END IF;
    IF r.prosrc ~ '- 90\)' OR r.prosrc ~ 'NULLIF\([pf]\.total_real' OR r.prosrc !~ 'pedido_cancelacion_foto'
       OR r.prosrc !~ 'h\.created_at >= ' THEN
      RAISE EXCEPTION 'mig 585 · % no quedó con el piso y la foto', r.firma;
    END IF;
  END LOOP;
END
$pos$;

COMMIT;
