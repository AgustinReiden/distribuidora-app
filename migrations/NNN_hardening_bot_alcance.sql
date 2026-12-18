-- =========================================================================
-- NNN · EL BOT VE LOS CLIENTES QUE VE LA APP, Y EL DEPÓSITO NO VE PRECIOS (#1798)
--
-- Ensayo: scripts/test-bot-alcance-hardening-1798.sql (falla sin esta migración:
-- _cliente_visible_bot no existe y las firmas nuevas tampoco).
--
-- El bot corre con service_role: no pasa por RLS, y sus RPCs `bot_*` reciben
-- quién pregunta como parámetro. Dos de ellas no aplicaban la regla de la app:
--
-- 1 · Quién ve un cliente (decisión del dueño del 17/12: el bot aplica la misma
--     regla que la app, `_cliente_visible`, mig 522, D52).
--     · `_cliente_visible_bot(cliente, sucursal, reservado, perfil, sucursal_activa)`
--       es la copia de `_cliente_visible` para el server: el mismo predicado, con
--       `auth.uid()` → p_perfil_id, `current_sucursal_id()` → p_sucursal_activa (si
--       el perfil está activo y es de esa sucursal, lo que valida
--       current_sucursal_id) y los helpers de rol (`es_encargado_o_admin`,
--       `es_preventista`, `tiene_rol_extra`) escritos sobre p_perfil_id. Si cambia
--       una, cambia la otra: el ensayo compara las dos usuario por usuario.
--     · `obtener_resumen_cuenta_cliente_bot` recibe perfil y sucursal y rechaza
--       (42501) el cliente que ese perfil no ve en la app, como
--       `obtener_resumen_cuenta_cliente`. Antes no miraba nada: la tool
--       `ficha_cliente` acotaba sólo al preventista, y un chofer recibía el saldo,
--       el límite, el teléfono y la dirección de cualquier cliente de la sucursal.
--     · `bot_buscar_cliente` usa la misma función. Antes le mostraba al chofer los
--       clientes sin preventista asignado, que en la app ya no ve (mig 522).
--
-- 2 · El depósito no ve precios en el bot (decisión del dueño del 17/12, como en la
--     app desde la 307: `mt_productos_select` deja afuera al de rol base 'deposito',
--     aunque tenga el extra de chofer). `bot_ficha_producto` y `bot_stock_y_ventas`
--     reciben el perfil y devuelven `precio` y `precio_sin_iva` en NULL si el perfil
--     no es uno activo de otro rol. El rol con que corre la tool no alcanza: el
--     depósito con el extra de chofer corre como transportista.
--
-- Cambian tres firmas (se dropea la vieja: sin sobrecargas). Las llama sólo la edge
-- function del bot; entre el apply y el deploy, la ficha de cliente y la de producto
-- y «stock y ventas» del bot fallan (cerrado, sin datos). Todas siguen sólo de
-- service_role.
-- =========================================================================

BEGIN;

-- -------------------------------------------------------------------------
-- 1 · _cliente_visible_bot: la regla de la app para quien llama desde el server
-- -------------------------------------------------------------------------
-- Sin SECURITY DEFINER ni SET: como _cliente_visible, una SQL que se inlinea en el
-- EXISTS de quien la llama (bot_buscar_cliente recorre la sucursal entera).
CREATE FUNCTION public._cliente_visible_bot(p_cliente_id bigint, p_sucursal_id bigint, p_reservado boolean,
                                            p_perfil_id uuid, p_sucursal_activa bigint)
RETURNS SETOF boolean
LANGUAGE sql
STABLE
AS $$
  SELECT true
   WHERE p_sucursal_id = p_sucursal_activa
     -- current_sucursal_id(): NULL para un desactivado o para una sucursal que no es suya.
     AND EXISTS (SELECT 1 FROM public.perfiles pa
                  WHERE pa.id = p_perfil_id AND COALESCE(pa.activo, true)
                    AND EXISTS (SELECT 1 FROM public.usuario_sucursales us
                                 WHERE us.usuario_id = pa.id AND us.sucursal_id = p_sucursal_activa))
     AND (
           (NOT EXISTS (SELECT 1 FROM public.perfiles pd
                         WHERE pd.id = p_perfil_id AND pd.rol = 'deposito' AND COALESCE(pd.activo, true))
            -- es_encargado_o_admin()
            AND (EXISTS (SELECT 1 FROM public.perfiles pen
                          WHERE pen.id = p_perfil_id AND pen.rol IN ('admin', 'encargado') AND COALESCE(pen.activo, true))
                 -- Quien actúa como preventista (es_preventista(): el rol o el extra): sin asignar
                 -- o asignado a él, no reservado.
                 OR (EXISTS (SELECT 1 FROM public.perfiles pp
                              WHERE pp.id = p_perfil_id AND COALESCE(pp.activo, true)
                                AND (pp.rol IN ('admin', 'preventista', 'encargado')
                                     OR EXISTS (SELECT 1 FROM public.perfil_roles pr
                                                 WHERE pr.usuario_id = pp.id AND pr.rol = 'preventista'
                                                   AND pr.sucursal_id = p_sucursal_activa)))
                     AND NOT p_reservado
                     AND (NOT EXISTS (SELECT 1 FROM public.cliente_preventistas cp WHERE cp.cliente_id = p_cliente_id)
                          OR EXISTS (SELECT 1 FROM public.cliente_preventistas cp
                                      WHERE cp.cliente_id = p_cliente_id AND cp.preventista_id = p_perfil_id)))
                 -- Historial (358): le vendió.
                 OR EXISTS (SELECT 1 FROM public.pedidos pe
                             WHERE pe.cliente_id = p_cliente_id AND pe.usuario_id = p_perfil_id)))
           -- Reparto (#1182): el de un pedido que reparte, sin VB. Vale para todo rol, también el
           -- depósito con el extra de chofer.
           OR EXISTS (SELECT 1 FROM public.pedidos pe
                       WHERE pe.cliente_id = p_cliente_id AND pe.transportista_id = p_perfil_id
                         AND pe.tipo_factura IS DISTINCT FROM 'VB')
         );
$$;

REVOKE ALL ON FUNCTION public._cliente_visible_bot(bigint, bigint, boolean, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._cliente_visible_bot(bigint, bigint, boolean, uuid, bigint) TO service_role;

COMMENT ON FUNCTION public._cliente_visible_bot(bigint, bigint, boolean, uuid, bigint) IS
'Quién ve un cliente, para el bot (#1798): la misma regla que _cliente_visible (mig 522, D52) con el perfil y la sucursal activa como parámetros, porque el bot corre con service_role. Si cambia una, cambia la otra (scripts/test-bot-alcance-hardening-1798.sql las compara). Sólo de server.';

-- -------------------------------------------------------------------------
-- 2 · obtener_resumen_cuenta_cliente_bot: el gate va adentro
-- -------------------------------------------------------------------------
DROP FUNCTION public.obtener_resumen_cuenta_cliente_bot(integer);

CREATE FUNCTION public.obtener_resumen_cuenta_cliente_bot(p_cliente_id integer, p_perfil_id uuid, p_sucursal_id bigint)
RETURNS json
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  resultado JSON;
BEGIN
  -- La regla de la app (_cliente_visible, como obtener_resumen_cuenta_cliente) con quien
  -- pregunta por el bot (#1798). El mismo mensaje si no existe o si no lo ve.
  IF NOT EXISTS (
    SELECT 1 FROM clientes c
    CROSS JOIN LATERAL public._cliente_visible_bot(c.id, c.sucursal_id, c.reservado_admin,
                                                   p_perfil_id, p_sucursal_id) v
    WHERE c.id = p_cliente_id
  ) THEN
    RAISE EXCEPTION 'Cliente no encontrado o sin permiso' USING ERRCODE = '42501';
  END IF;

  -- Un canje (canal 'cambio', total 0) no es un pedido del cliente: no cuenta en
  -- pedidos, compras, pendientes de pago ni en la fecha del ultimo (324, #1033).
  SELECT json_build_object(
    'saldo_actual', COALESCE(c.saldo_cuenta, 0),
    'limite_credito', COALESCE(c.limite_credito, 0),
    'credito_disponible', COALESCE(c.limite_credito, 0) - COALESCE(c.saldo_cuenta, 0),
    'total_pedidos', (SELECT COUNT(*) FROM pedidos
                       WHERE cliente_id = p_cliente_id AND estado IS DISTINCT FROM 'cancelado'
                         AND canal <> 'cambio'
                         AND tipo_factura IS DISTINCT FROM 'VB'),
    'total_compras', (SELECT COALESCE(SUM(GREATEST(total - cargo_envio, 0)), 0) FROM pedidos  -- #1310 (BOT-8): la venta
                       WHERE cliente_id = p_cliente_id AND estado = 'entregado'
                         AND canal <> 'cambio'
                         AND tipo_factura IS DISTINCT FROM 'VB'),
    'total_pagos', (SELECT COALESCE(SUM(monto), 0) FROM pagos WHERE cliente_id = p_cliente_id),
    'pedidos_pendientes_pago', (SELECT COUNT(*) FROM pedidos
                                 WHERE cliente_id = p_cliente_id
                                   AND estado IS DISTINCT FROM 'cancelado'
                                   AND canal <> 'cambio'
                                   AND estado_pago IS DISTINCT FROM 'pagado'),
    'ultimo_pedido', (SELECT MAX(fecha) FROM pedidos  -- #1387: el día del pedido, no la hora de carga
                       WHERE cliente_id = p_cliente_id AND estado IS DISTINCT FROM 'cancelado'
                         AND canal <> 'cambio'
                         AND tipo_factura IS DISTINCT FROM 'VB'),
    'ultimo_pago', (SELECT MAX(created_at) FROM pagos WHERE cliente_id = p_cliente_id),
    'es_comodin', COALESCE(c.es_comodin, false),
    'consumo_interno', (SELECT json_build_object('monto', COALESCE(SUM(total), 0), 'pedidos', COUNT(*))
                          FROM pedidos
                         WHERE cliente_id = p_cliente_id AND tipo_factura = 'VB'
                           AND estado IS DISTINCT FROM 'cancelado')
  ) INTO resultado
  FROM clientes c
  WHERE c.id = p_cliente_id;

  RETURN resultado;
END;
$function$;

REVOKE ALL ON FUNCTION public.obtener_resumen_cuenta_cliente_bot(integer, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.obtener_resumen_cuenta_cliente_bot(integer, uuid, bigint) TO service_role;

-- -------------------------------------------------------------------------
-- 3 · bot_buscar_cliente: la misma regla (misma firma)
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.bot_buscar_cliente(p_q text, p_perfil_id uuid, p_rol text, p_sucursal_id bigint,
                                                     p_limit integer DEFAULT 10)
RETURNS TABLE(id bigint, codigo integer, nombre_fantasia text, razon_social text, saldo_cuenta numeric,
              direccion text, zona text, sucursal_id bigint)
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
  WITH terms AS (
    SELECT array_remove(
      string_to_array(
        trim(lower(f_unaccent(coalesce(p_q, '')))),
        ' '
      ),
      ''
    ) AS words
  )
  SELECT
    c.id, c.codigo, c.nombre_fantasia, c.razon_social, c.saldo_cuenta,
    -- #1336: la zona sale de zonas por zona_id; la columna de texto se dropea.
    c.direccion, (SELECT z.nombre FROM zonas z WHERE z.id = c.zona_id) AS zona, c.sucursal_id
  FROM clientes c, terms t
  WHERE
    c.sucursal_id = p_sucursal_id
    -- #1552 (B-1): los roles de la tool. El depósito no busca clientes.
    AND p_rol IN ('admin', 'encargado', 'preventista', 'transportista')
    -- Baja logica: un cliente desactivado no se ofrece para operar. Su historial
    -- sigue intacto y visible en los reportes, que no pasan por aca.
    AND c.activo = TRUE
    -- #1798: quién ve el cliente lo decide la regla de la app, con el perfil (no con
    -- p_rol): el chofer, sólo los de sus pedidos (mig 522).
    AND EXISTS (SELECT 1 FROM public._cliente_visible_bot(c.id, c.sucursal_id, c.reservado_admin,
                                                          p_perfil_id, p_sucursal_id))
    AND (
      array_length(t.words, 1) IS NULL
      OR (
        SELECT bool_and(
          lower(f_unaccent(coalesce(c.nombre_fantasia, ''))) LIKE '%' || w || '%'
          OR lower(f_unaccent(coalesce(c.razon_social, ''))) LIKE '%' || w || '%'
          OR lower(coalesce(c.codigo::TEXT, '')) LIKE '%' || w || '%'
        )
        FROM unnest(t.words) AS w
      )
    )
  ORDER BY c.nombre_fantasia
  LIMIT p_limit;
$function$;

REVOKE ALL ON FUNCTION public.bot_buscar_cliente(text, uuid, text, bigint, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bot_buscar_cliente(text, uuid, text, bigint, integer) TO service_role;

-- -------------------------------------------------------------------------
-- 4 · bot_ficha_producto: sin precios para el depósito
-- -------------------------------------------------------------------------
DROP FUNCTION public.bot_ficha_producto(bigint, bigint);

CREATE FUNCTION public.bot_ficha_producto(p_producto_id bigint, p_sucursal_id bigint, p_perfil_id uuid)
RETURNS json
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path = public, pg_temp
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
    SELECT pi.cantidad, COALESCE(pi.es_bonificacion, false) AS regalo, pe.fecha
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
    'criterio', 'Unidades entregadas (venta), ultimos 30 dias por fecha del pedido. Las regaladas van aparte.'
  ) INTO resultado
  FROM productos p
  WHERE p.id = p_producto_id
    AND p.sucursal_id = p_sucursal_id;
  RETURN resultado;
END;
$function$;

REVOKE ALL ON FUNCTION public.bot_ficha_producto(bigint, bigint, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bot_ficha_producto(bigint, bigint, uuid) TO service_role;

-- -------------------------------------------------------------------------
-- 5 · bot_stock_y_ventas: sin precios para el depósito
-- -------------------------------------------------------------------------
DROP FUNCTION public.bot_stock_y_ventas(bigint, text, text, text, text, integer);

CREATE FUNCTION public.bot_stock_y_ventas(p_sucursal_id bigint, p_rol text, p_perfil_id uuid,
                                          p_texto text DEFAULT NULL, p_proveedor text DEFAULT NULL,
                                          p_categoria text DEFAULT NULL, p_limit integer DEFAULT 30)
RETURNS json
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path = public, pg_temp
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
       AND pe.fecha >= pr.desde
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

REVOKE ALL ON FUNCTION public.bot_stock_y_ventas(bigint, text, uuid, text, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bot_stock_y_ventas(bigint, text, uuid, text, text, text, integer) TO service_role;

-- -------------------------------------------------------------------------
-- Poscondiciones
-- -------------------------------------------------------------------------
DO $post$
DECLARE
  v_txt text;
BEGIN
  -- Sin sobrecargas: cada una con una sola firma.
  SELECT string_agg(proname || ' ×' || n, ', ') INTO v_txt
    FROM (SELECT proname, count(*) AS n FROM pg_proc
           WHERE pronamespace = 'public'::regnamespace
             AND proname IN ('obtener_resumen_cuenta_cliente_bot', 'bot_ficha_producto', 'bot_stock_y_ventas',
                             'bot_buscar_cliente', '_cliente_visible_bot')
           GROUP BY proname HAVING count(*) > 1) x;
  IF v_txt IS NOT NULL THEN
    RAISE EXCEPTION 'NNN: quedaron sobrecargas: %', v_txt;
  END IF;

  -- Sólo de server.
  SELECT string_agg(fn, ', ') INTO v_txt
    FROM unnest(ARRAY[
      'public._cliente_visible_bot(bigint,bigint,boolean,uuid,bigint)',
      'public.obtener_resumen_cuenta_cliente_bot(integer,uuid,bigint)',
      'public.bot_buscar_cliente(text,uuid,text,bigint,integer)',
      'public.bot_ficha_producto(bigint,bigint,uuid)',
      'public.bot_stock_y_ventas(bigint,text,uuid,text,text,text,integer)'
    ]) fn
   WHERE has_function_privilege('authenticated', fn, 'EXECUTE')
      OR has_function_privilege('anon', fn, 'EXECUTE')
      OR NOT has_function_privilege('service_role', fn, 'EXECUTE');
  IF v_txt IS NOT NULL THEN
    RAISE EXCEPTION 'NNN: permisos de EXECUTE fuera de lo esperado: %', v_txt;
  END IF;
END
$post$;

NOTIFY pgrst, 'reload schema';

COMMIT;
