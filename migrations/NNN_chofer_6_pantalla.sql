-- =========================================================================
-- NNN · LA PANTALLA DEL CHOFER: A QUIÉN LE APARECE Y LA RUTA COMPLETA (sobre chofer 1 a 5)
--
-- Se aplica en LF, después de las cinco del servidor. Ensayo: scripts/test-chofer-parada.sql, casos 0.11 a 0.37 (sin
-- esta migración fallan).
--
-- Decisión del dueño (29/12 y 30/12): la pantalla nueva arranca con un chofer y se suma de a uno. Un administrador marca
-- quiénes la usan en su sucursal, desde Configuración; el resto sigue con la de siempre.
--
-- 1 · politicas_comerciales.choferes_pantalla_nueva (de entrada, nadie). Reservada: sin GRANT de columna; la da
--     politica_comercial_reservada() a administrador y encargado. Al chofer le contesta mi_reparto() sólo por él.
-- 2 · actualizar_choferes_pantalla_nueva(uuid[]): sólo un administrador, la sucursal activa, y sólo quien reparte en ella.
-- 3 · _parada_detalle(pedido, sucursal, parada): lo que hace falta en la puerta. De una parada terminada, los renglones
--     son los que llevaba (también los que se rechazaron enteros y el regalo que se perdió, que ya no están en la boleta) y
--     lo que tenía pago antes. Viaja con lo que el teléfono devuelve al terminar (visto), para que lo que se ve y lo que se
--     manda sean de la misma lectura, y para que se vea también lo que no se entregó (por RLS el chofer deja de ver ese
--     pedido). Sin costos.
-- 4 · mi_reparto() suma pantalla_nueva, margen_redondeo y, por parada, detalle.
-- 5 · politica_comercial_reservada() suma la columna al final. Cambia el RETURNS: va con DROP y CREATE.
-- 6 · vuelta_del_reparto_pendientes() suma productos: el nombre de los renglones que el chofer no dejó, para que la oficina
--     vea qué acepta.
--
-- Apagarla no toca nada de lo que ya se terminó, y lo que quedó en el teléfono se manda igual (terminar_parada no mira
-- esta lista). La app publicada sigue igual con esta base, y la app nueva sin esta migración muestra la de siempre.
--
-- PREMISAS: el md5 de prosrc de las tres funciones que reemplaza.
-- LOCKS: ADD COLUMN con default constante sobre politicas_comerciales (una fila por sucursal), breve, con lock_timeout.
--
-- Revertir: mi_reparto() y vuelta_del_reparto_pendientes() de chofer 2, y politica_comercial_reservada() de la 618; DROP de
-- _parada_detalle, de actualizar_choferes_pantalla_nueva y de la columna.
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

DO $premisas$
DECLARE
  v text;
BEGIN
  SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.politica_comercial_reservada()');
  IF v IS DISTINCT FROM '1c0b8bf6817060a3024a4f1bf4ac0ecd' THEN
    RAISE EXCEPTION 'chofer 6 · politica_comercial_reservada() cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', v;
  END IF;
  SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.mi_reparto(date)');
  IF v IS DISTINCT FROM 'a84c9ad99dae13d43ea7211822d866ab' THEN
    RAISE EXCEPTION 'chofer 6 · mi_reparto() cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', v;
  END IF;
  SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure('public.vuelta_del_reparto_pendientes(date)');
  IF v IS DISTINCT FROM '933024c178ffd63e051fd72112159195' THEN
    RAISE EXCEPTION 'chofer 6 · vuelta_del_reparto_pendientes() cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', v;
  END IF;
END
$premisas$;

-- ---------------------------------------------------------------------------
-- 1 · La configuración.
-- ---------------------------------------------------------------------------
ALTER TABLE public.politicas_comerciales ADD COLUMN choferes_pantalla_nueva uuid[] NOT NULL DEFAULT '{}'
  CONSTRAINT politicas_comerciales_choferes_pantalla_nueva CHECK (array_position(choferes_pantalla_nueva, NULL) IS NULL);
COMMENT ON COLUMN public.politicas_comerciales.choferes_pantalla_nueva IS
  'Los choferes de la sucursal que usan la pantalla nueva del reparto. Reservada: la lee politica_comercial_reservada(), la cambia un administrador con actualizar_choferes_pantalla_nueva, y a cada chofer le contesta mi_reparto() por él.';

-- ---------------------------------------------------------------------------
-- 2 · La cambia un administrador.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.actualizar_choferes_pantalla_nueva(p_choferes uuid[])
RETURNS uuid[]
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_suc    bigint := public.current_sucursal_id();
  v_antes  uuid[];
  v_lista  uuid[];
BEGIN
  IF v_suc IS NULL OR NOT public.es_admin() THEN
    RAISE EXCEPTION 'Sólo un administrador enciende la pantalla nueva del chofer' USING ERRCODE = '42501';
  END IF;
  IF p_choferes IS NULL OR array_position(p_choferes, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Falta decir qué choferes la usan' USING ERRCODE = '22023';
  END IF;
  v_lista := ARRAY(SELECT DISTINCT u FROM unnest(p_choferes) u ORDER BY u);
  INSERT INTO politicas_comerciales (sucursal_id) VALUES (v_suc) ON CONFLICT (sucursal_id) DO NOTHING;
  SELECT choferes_pantalla_nueva INTO v_antes FROM politicas_comerciales WHERE sucursal_id = v_suc FOR UPDATE;
  -- Sólo se mira a los que se suman: uno que dejó de repartir y ya estaba no traba el cambio de los demás.
  IF EXISTS (SELECT 1 FROM unnest(v_lista) u WHERE u <> ALL (v_antes) AND NOT public._actua_como_transportista(u, v_suc)) THEN
    RAISE EXCEPTION 'Uno de los elegidos no reparte en esta sucursal o está desactivado' USING ERRCODE = '22023';
  END IF;
  UPDATE politicas_comerciales SET choferes_pantalla_nueva = v_lista, actualizado_por = auth.uid(), actualizado_en = now()
   WHERE sucursal_id = v_suc AND choferes_pantalla_nueva IS DISTINCT FROM v_lista;
  RETURN v_lista;
END
$function$;
COMMENT ON FUNCTION public.actualizar_choferes_pantalla_nueva(uuid[]) IS
  'Quiénes usan la pantalla nueva del reparto en la sucursal activa: la lista entera, reemplaza a la anterior. Sólo un administrador.';
REVOKE ALL ON FUNCTION public.actualizar_choferes_pantalla_nueva(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.actualizar_choferes_pantalla_nueva(uuid[]) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3 · Lo que hace falta en la puerta.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._parada_detalle(p_pedido_id bigint, p_sucursal_id bigint, p_parada_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH parada AS (
    SELECT p.* FROM public.paradas_terminadas p WHERE p.id = p_parada_id
  ), regla AS (
    -- Las promociones con las que se armó el pedido: cuántas unidades piden cuántas de regalo.
    SELECT h.* FROM public.promos_del_pedido(p_pedido_id) h WHERE h.cantidad_compra > 0 AND h.cantidad_bonificacion > 0
  ), salio AS (
    -- Los renglones de la boleta; de una parada terminada, los que tenía cuando salió.
    SELECT i.id, i.cantidad FROM public.pedido_items i WHERE i.pedido_id = p_pedido_id AND p_parada_id IS NULL
    UNION ALL
    SELECT (x->>'id')::bigint, (x->>'cantidad')::integer
      FROM parada CROSS JOIN LATERAL jsonb_array_elements(parada.visto->'boletas') b CROSS JOIN LATERAL jsonb_array_elements(b->'renglones') x
     WHERE (b->>'pedido_id')::bigint = p_pedido_id
  ), leido AS (
    -- El que se rechazó entero ya no está: lo que era lo guardó su salvedad. El que no tiene ni eso es el regalo que se
    -- perdió con él.
    SELECT l.id, l.cantidad, COALESCE(i.producto_id, s.producto_id) AS producto_id, COALESCE(i.precio_unitario, s.precio_unitario, 0) AS precio,
           COALESCE(i.es_bonificacion, s.es_bonificacion, i.id IS NULL AND s.id IS NULL) AS regalo, COALESCE(i.promocion_id, s.promocion_id) AS promocion_id,
           i.descripcion_regalo, i.id IS NULL AND s.id IS NULL AS perdido, COALESCE(i.combo_id, s.combo_id) IS NOT NULL AS combo
      FROM salio l
      LEFT JOIN public.pedido_items i ON i.id = l.id
      LEFT JOIN LATERAL (SELECT z.* FROM public.salvedad_linea_foto f JOIN public.salvedades_items z ON z.id = f.salvedad_id
                          WHERE i.id IS NULL AND f.pedido_item_id = l.id ORDER BY z.id DESC LIMIT 1) s ON true
  ), lleva AS (
    -- El regalo perdido es de la promoción que se quedó sin ninguno.
    SELECT l.*, COALESCE(l.promocion_id, h.promocion_id) AS promo_id, q.producto_regalo_id, q.descripcion_regalo AS regalo_promo
      FROM (SELECT x.*, CASE WHEN x.perdido THEN row_number() OVER (PARTITION BY x.perdido ORDER BY x.id) END AS n FROM leido x) l
      LEFT JOIN (SELECT r.promocion_id, row_number() OVER (ORDER BY r.promocion_id) AS n FROM regla r
                  WHERE NOT EXISTS (SELECT 1 FROM leido y WHERE y.regalo AND y.promocion_id = r.promocion_id)) h ON h.n = l.n
      LEFT JOIN public.promociones q ON q.id = h.promocion_id
  ), promo AS (
    -- El teléfono la usa para decir qué regalo se pierde si el cliente rechaza algo; lo definitivo lo calcula registrar_salvedad.
    SELECT r.cantidad_compra AS compra, r.cantidad_bonificacion AS bonif,
           ARRAY(SELECT l.id FROM lleva l WHERE NOT l.regalo AND l.producto_id = ANY (r.productos) ORDER BY l.id) AS ventas,
           ARRAY(SELECT l.id FROM lleva l WHERE l.regalo AND l.promo_id = r.promocion_id ORDER BY l.id) AS regalos
      FROM regla r
  )
  SELECT jsonb_build_object(
           'direccion', c.direccion, 'aclaracion', NULLIF(btrim(c.aclaracion_direccion), ''), 'telefono', NULLIF(btrim(c.telefono), ''),
           'latitud', c.latitud, 'longitud', c.longitud, 'horario', NULLIF(btrim(c.horarios_atencion), ''),
           'nota', NULLIF(btrim(o.notas), ''), 'canal', o.canal, 'tipo_factura', COALESCE(o.tipo_factura, 'ZZ'),
           'total', o.total, 'pagado', COALESCE(o.monto_pagado, 0),
           'cargo_envio', COALESCE(o.cargo_envio, 0),
           'pagado_antes', (SELECT COALESCE((parada.antes->>'pagado')::numeric,
                              o.monto_pagado - (SELECT COALESCE(sum(g.monto), 0) FROM public.pagos g WHERE g.pedido_id = o.id AND g.cobro_id = parada.cobro_id), 0) FROM parada),
           'renglones', COALESCE((SELECT jsonb_agg(jsonb_build_object(
                                    'id', l.id,
                                    'producto', COALESCE(CASE WHEN l.regalo THEN NULLIF(btrim(COALESCE(l.descripcion_regalo, l.regalo_promo)), '') END, p.nombre,
                                                         CASE WHEN l.perdido THEN 'Regalo de la promoción' ELSE 'Producto eliminado' END),
                                    'cantidad', l.cantidad, 'precio', l.precio, 'regalo', l.regalo,
                                    -- Si se deja una parte, el total puede no ser la cuenta simple: hay un regalo o un combo en juego.
                                    'con_promo', l.regalo OR l.combo OR EXISTS (SELECT 1 FROM promo WHERE l.id = ANY (promo.ventas) AND cardinality(promo.regalos) > 0)) ORDER BY l.id)
                                    FROM lleva l LEFT JOIN public.productos p ON p.id = COALESCE(l.producto_id, l.producto_regalo_id)), '[]'::jsonb),
           'promos', COALESCE((SELECT jsonb_agg(jsonb_build_object('compra', compra, 'bonif', bonif, 'ventas', ventas, 'regalos', regalos)) FROM promo WHERE cardinality(regalos) > 0), '[]'::jsonb),
           'canje', (SELECT jsonb_build_object('retira', k.producto_devuelto_nombre, 'retira_cantidad', k.cantidad_devuelta, 'deja', k.producto_entregado_nombre,
                              'deja_cantidad', k.cantidad_entregada, 'observaciones', NULLIF(btrim(k.observaciones), ''))
                       FROM public.recorrido_cambios k WHERE k.pedido_id = o.id AND o.canal = 'cambio' ORDER BY k.id DESC LIMIT 1))
    FROM public.pedidos o LEFT JOIN public.clientes c ON c.id = o.cliente_id
   WHERE o.id = p_pedido_id AND o.sucursal_id = p_sucursal_id;
$function$;
COMMENT ON FUNCTION public._parada_detalle(bigint, bigint, bigint) IS
  'Lo que se ve en la puerta de una parada: cliente, renglones con su precio, las promos que se pueden perder y el canje. Sin costos. La usa mi_reparto().';
REVOKE ALL ON FUNCTION public._parada_detalle(bigint, bigint, bigint) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4 · La ruta.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mi_reparto(p_fecha date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_suc    bigint := public.current_sucursal_id();
  v_chofer uuid   := auth.uid();
  v_fecha  date   := COALESCE(p_fecha, public._tablero_hoy());
BEGIN
  IF v_suc IS NULL OR NOT public._actua_como_transportista(auth.uid(), v_suc) THEN
    RAISE EXCEPTION 'Sólo un chofer ve su reparto' USING ERRCODE = '42501';
  END IF;
  -- Sin totales de plata: el chofer no ve cuánto tiene que haber en su caja.
  RETURN jsonb_build_object('fecha', v_fecha,
    'pantalla_nueva', EXISTS (SELECT 1 FROM politicas_comerciales pc WHERE pc.sucursal_id = v_suc AND v_chofer = ANY (pc.choferes_pantalla_nueva)),
    -- Hasta cuánto se redondea un cobro en efectivo: el teléfono lo dice antes de terminar la parada.
    'margen_redondeo', COALESCE((SELECT pc.margen_redondeo_cobro FROM politicas_comerciales pc WHERE pc.sucursal_id = v_suc), 0),
    'paradas', COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
             'pedido_id', x.pedido_id, 'recorrido_id', x.recorrido_id, 'orden', x.orden, 'estado_entrega', x.estado_entrega,
             'cliente_id', o.cliente_id, 'cliente_nombre', c.nombre_fantasia, 'estado', o.estado,
             -- Las boletas del cliente que puede cobrar en esta parada, y cuánto deben.
             'cobrables', COALESCE((SELECT jsonb_agg(jsonb_build_object('pedido_id', b.id, 'fecha', b.fecha, 'debe', b.total - COALESCE(b.monto_pagado, 0)) ORDER BY b.fecha, b.id)
                                      FROM pedidos b
                                     WHERE b.cliente_id = o.cliente_id AND b.sucursal_id = v_suc AND b.estado NOT IN ('cancelado', 'anulado')
                                       AND b.tipo_factura IS DISTINCT FROM 'VB' AND b.total > COALESCE(b.monto_pagado, 0)
                                       AND public._cobro_reparto_cobrable(b.id, b.estado, v_chofer, v_fecha)), '[]'::jsonb),
             'visto', public._parada_visto(x.pedido_id, v_suc, v_chofer),
             'detalle', public._parada_detalle(x.pedido_id, v_suc, p.id),
             'parada_id', p.id, 'terminada_at', p.terminada_at, 'resultado', p.resultado, 'entrega', p.entrega,
             'cobro', CASE WHEN p.id IS NOT NULL THEN public._parada_cobro_estado(p.id) END,
             -- Lo que cargó, para que pueda pedir una corrección partiendo de ahí: los renglones, como salieron.
             'cargado', CASE WHEN p.id IS NOT NULL THEN jsonb_build_object('motivo', p.motivo, 'nota', p.nota, 'no_entregado', p.no_entregado, 'cobro', p.cobro,
                          'renglones', (SELECT b->'renglones' FROM jsonb_array_elements(p.visto->'boletas') b WHERE (b->>'pedido_id')::bigint = p.pedido_id)) END,
             'correccion', (SELECT jsonb_build_object('id', k.id, 'estado', k.estado, 'motivo', k.motivo, 'nota', k.nota, 'propuesta', k.propuesta, 'resuelto_motivo', k.resuelto_motivo)
                              FROM paradas_correcciones k WHERE k.parada_id = p.id AND k.estado <> 'reemplazada' ORDER BY k.id DESC LIMIT 1))
             ORDER BY x.recorrido_id, x.orden NULLS LAST, x.pedido_id)
      FROM (SELECT rp.pedido_id::bigint AS pedido_id, r.id AS recorrido_id, rp.orden_entrega AS orden, rp.estado_entrega::text AS estado_entrega
              FROM recorridos r JOIN recorrido_pedidos rp ON rp.recorrido_id = r.id
             WHERE r.transportista_id = v_chofer AND r.sucursal_id = v_suc AND r.fecha = v_fecha AND r.estado <> 'cancelado'
            UNION ALL
            -- Las que terminó y la oficina después le sacó de la hoja.
            SELECT t.pedido_id, t.recorrido_id, NULL, NULL
              FROM paradas_terminadas t
             WHERE t.chofer_id = v_chofer AND t.sucursal_id = v_suc AND t.hoja_fecha = v_fecha AND t.anulada_at IS NULL AND t.superada_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM recorridos r JOIN recorrido_pedidos rp ON rp.recorrido_id = r.id
                                WHERE r.id = t.recorrido_id AND rp.pedido_id = t.pedido_id AND r.transportista_id = v_chofer AND r.estado <> 'cancelado')) x
      LEFT JOIN pedidos o ON o.id = x.pedido_id
      LEFT JOIN clientes c ON c.id = o.cliente_id
      LEFT JOIN paradas_terminadas p ON p.pedido_id = x.pedido_id AND p.recorrido_id = x.recorrido_id AND p.chofer_id = v_chofer AND p.anulada_at IS NULL AND p.superada_at IS NULL
                                      -- La que volvió a salir está por hacer: la de antes no la da por terminada.
                                      AND NOT (x.estado_entrega IS NOT DISTINCT FROM 'pendiente' AND public._parada_volvio(p.id))),
    '[]'::jsonb));
END
$function$;

-- ---------------------------------------------------------------------------
-- 5 · Quiénes la tienen, para la oficina.
-- ---------------------------------------------------------------------------
DROP FUNCTION public.politica_comercial_reservada();
CREATE FUNCTION public.politica_comercial_reservada()
 RETURNS TABLE(comision_pct_preventista numeric, comision_pct_otros numeric, combo_margen_minimo_pct numeric, combo_descuento_maximo_pct numeric, ventana_precio_anterior_horas integer, comision_pct_simulacion numeric, dias_aviso_transferencia integer, venta_empleados_cuenta_metas boolean, alicuota_iibb_pct numeric, cierra_cajas_desde date, ruta_sale_mismo_dia boolean, dias_atras_cobro_encargado integer, contar_antes_de_ver boolean, dias_nota_compra_mes_anterior integer, choferes_pantalla_nueva uuid[])
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT pc.comision_pct_preventista, pc.comision_pct_otros, pc.combo_margen_minimo_pct,
         pc.combo_descuento_maximo_pct, pc.ventana_precio_anterior_horas,
         -- D11 (reportes-R5): el % de la simulación del gerencial.
         pc.comision_pct_simulacion,
         -- Ola 3 (#1730): los días después de los que avisa una transferencia sin verificar.
         pc.dias_aviso_transferencia,
         -- #1727: si la venta a empleados cuenta para las metas.
         pc.venta_empleados_cuenta_metas,
         -- #1269: la alícuota de ingresos brutos del estado de resultados.
         pc.alicuota_iibb_pct,
         -- Desde qué día la sucursal cierra las cajas (NULL: sin fecha).
         pc.cierra_cajas_desde,
         -- Si «Armar ruta» propone hoy (se arma y sale el mismo día) o el día siguiente.
         pc.ruta_sale_mismo_dia,
         -- Hasta cuántos días atrás carga cobros un encargado.
         pc.dias_atras_cobro_encargado,
         -- Si la caja se cuenta antes de ver cuánto tiene que haber.
         pc.contar_antes_de_ver,
         -- Hasta qué día del mes el encargado carga una nota de crédito de compra con fecha del mes anterior.
         pc.dias_nota_compra_mes_anterior,
         -- Qué choferes usan la pantalla nueva del reparto.
         pc.choferes_pantalla_nueva
    FROM public.politicas_comerciales pc
   WHERE pc.sucursal_id = public.current_sucursal_id()
     AND public.es_encargado_o_admin();
$function$;
REVOKE ALL ON FUNCTION public.politica_comercial_reservada() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.politica_comercial_reservada() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 6 · Qué fue lo que no se dejó.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.vuelta_del_reparto_pendientes(p_fecha date DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_suc   bigint := public.current_sucursal_id();
  v_fecha date   := COALESCE(p_fecha, public._tablero_hoy());
BEGIN
  IF v_suc IS NULL OR NOT public.es_encargado_o_admin() THEN
    RAISE EXCEPTION 'Sólo un administrador o un encargado ve lo que quedó pendiente del reparto' USING ERRCODE = '42501';
  END IF;
  RETURN jsonb_build_object(
    'fecha', v_fecha,
    -- Lo que falta decidir se lista entero, sea del día que sea; los teléfonos, los de la fecha.
    'cobros_para_revisar', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', c.id, 'parada_id', c.parada_id, 'cobrado_por', c.cobrado_por, 'cobrado_por_nombre', f.nombre,
               'cliente_id', c.cliente_id, 'cliente_nombre', k.nombre_fantasia, 'pedido_ids', to_jsonb(c.pedido_ids),
               'monto', c.monto, 'metodos', c.metodos, 'referencia', c.referencia, 'fecha', c.fecha, 'motivos', to_jsonb(c.motivos),
               -- La plata que ya está cargada y puede ser la misma.
               'ya_cargado', COALESCE((SELECT sum(n.plata) FROM public._parada_pagos_nuevos(c.parada_id) n),
                                      CASE WHEN 'ya_cobrado' = ANY (c.motivos) THEN (SELECT sum(g.monto + g.redondeo) FROM pagos g WHERE g.pedido_id = ANY (c.pedido_ids)) END, 0),
               -- Cuánto sobró (+) o faltó (−) en la caja de aquel día, si ya se contó.
               'diferencia_caja', (SELECT rc.efectivo_contado - public._rendicion_efectivo_a_entregar(v_suc, c.cobrado_por, c.fecha)
                                     FROM rendiciones_control rc
                                    WHERE rc.sucursal_id = v_suc AND rc.transportista_id = c.cobrado_por AND rc.fecha = c.fecha AND rc.estado IN ('confirmada', 'resuelta', 'disconformidad')),
               'huella', public._parada_huella(c.parada_id)) ORDER BY c.fecha, c.id)
        FROM cobros_para_revisar c
        LEFT JOIN perfiles f ON f.id = c.cobrado_por
        LEFT JOIN clientes k ON k.id = c.cliente_id
       WHERE c.sucursal_id = v_suc AND c.estado = 'pendiente'), '[]'::jsonb),
    'entregas_sin_aplicar', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'parada_id', p.id, 'pedido_id', p.pedido_id, 'chofer_id', p.chofer_id, 'chofer_nombre', f.nombre, 'cliente_id', p.cliente_id,
               'cliente_nombre', k.nombre_fantasia, 'fecha', p.dia, 'resultado', p.resultado, 'no_entregado', p.no_entregado,
               'motivo', p.entrega_motivo, 'detalle', p.entrega_detalle, 'cobro', public._parada_cobro_estado(p.id)) ORDER BY p.dia, p.id)
        FROM paradas_terminadas p
        LEFT JOIN perfiles f ON f.id = p.chofer_id
        LEFT JOIN clientes k ON k.id = p.cliente_id
       WHERE p.sucursal_id = v_suc AND p.anulada_at IS NULL AND p.entrega = 'sin_aplicar'), '[]'::jsonb),
    -- Una parada con la entrega sin aplicar está arriba (con su cobro): pasa acá cuando se resuelve.
    'cobros_en_hoja', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'parada_id', p.id, 'pedido_id', p.pedido_id, 'chofer_id', p.chofer_id, 'chofer_nombre', f.nombre, 'cliente_id', p.cliente_id,
               'cliente_nombre', k.nombre_fantasia, 'fecha', p.dia, 'nota', p.nota) ORDER BY p.dia, p.id)
        FROM paradas_terminadas p
        LEFT JOIN perfiles f ON f.id = p.chofer_id
        LEFT JOIN clientes k ON k.id = p.cliente_id
       WHERE p.sucursal_id = v_suc AND p.anulada_at IS NULL AND p.cobro->>'tipo' = 'en_hoja' AND p.hoja_resuelta_at IS NULL
         AND p.entrega <> 'sin_aplicar' AND public._parada_en_hoja(p.id)), '[]'::jsonb),
    'correcciones', public._vuelta_correcciones(v_suc),
    -- El nombre de cada renglón de las paradas de arriba: lo que no se dejó viene por número de renglón, y uno que se rechazó
    -- entero ya no está en la boleta.
    'productos', COALESCE((
      SELECT jsonb_object_agg(x->>'id', x->>'producto')
        FROM paradas_terminadas p
        CROSS JOIN LATERAL jsonb_array_elements(public._parada_detalle(p.pedido_id, v_suc, p.id)->'renglones') x
       WHERE p.sucursal_id = v_suc AND p.anulada_at IS NULL
         AND (p.entrega = 'sin_aplicar' OR EXISTS (SELECT 1 FROM paradas_correcciones k WHERE k.parada_id = p.id AND k.estado = 'pendiente'))), '{}'::jsonb),
    'telefonos', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'chofer_id', x.chofer_id, 'chofer_nombre', f.nombre, 'ultimo_contacto', c.ultimo_contacto, 'version', c.version,
               'sin_mandar', COALESCE(c.sin_mandar, 0), 'sin_marcar', public._reparto_sin_marcar(x.chofer_id, v_suc, v_fecha)) ORDER BY f.nombre, x.chofer_id)
        FROM (SELECT r.transportista_id AS chofer_id FROM recorridos r WHERE r.sucursal_id = v_suc AND r.fecha = v_fecha AND r.estado <> 'cancelado'
              UNION
              SELECT rc.chofer_id FROM reparto_contactos rc WHERE rc.sucursal_id = v_suc AND rc.fecha = v_fecha) x
        LEFT JOIN reparto_contactos c ON c.chofer_id = x.chofer_id AND c.sucursal_id = v_suc AND c.fecha = v_fecha
        LEFT JOIN perfiles f ON f.id = x.chofer_id
       WHERE x.chofer_id IS NOT NULL), '[]'::jsonb));
END
$function$;

COMMIT;
