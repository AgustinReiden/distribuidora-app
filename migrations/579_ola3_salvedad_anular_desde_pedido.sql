-- =========================================================================
-- 579 · OLA 3 · ANULAR UNA SALVEDAD ES EL CAMINO; EDITAR O REVERTIR CON UNA VIVA, NO (#1760, #1751)
--
-- Se aplica en LF, sobre la 578. Ensayo: scripts/test-ola3-salvedad-anular-1760.sql (sin esta migración falla
-- en A0; con ella, ENSAYO OK).
--
-- Decisión del dueño (04/12, #1760): «el día de mañana, si vuelve a pasar una situación similar, alcanza con que
-- el admin anule la salvedad desde el pedido o desde las salvedades, y ahí sí que se salga la marca, se mueva el
-- stock y saldos». El camino ante una salvedad equivocada es anularla (anular_salvedad ya repone la línea, el
-- stock, el total y el cobro); la entrega no se toca. Revertir la entrega o editar un pedido con una salvedad
-- viva es lo que dejó trabado el caso de #1161: la edición fija las cantidades y después anular la salvedad las
-- sumaría otra vez (anular_salvedad lo rechaza con 'pedido_editado').
--
-- 1 · _pedido_revertir_entrega_con_salvedades (trigger de pedidos): un pedido entregado con una salvedad viva
--     no vuelve a pendiente, en preparación ni asignado, por ningún camino (el PATCH del front, una RPC, el
--     server): «anulá primero la salvedad». La cancelación no pasa por acá.
-- 2 · actualizar_pedido_items (por ancla): con una salvedad viva no se edita ('salvedades_vigentes'). Una
--     salvedad va sobre un pedido en camino (D23), y editarlo es la misma trampa.
-- 3 · anular_salvedad_solo_marca: para lo que ya quedó así (una edición posterior corrigió el pedido) y para el
--     que se cuele. Sólo admin, con motivo y sólo ante el caso de 'pedido_editado': la salvedad queda anulada,
--     con su historial ('anulacion_solo_marca'), sin tocar líneas, total, cobros ni promos.
--     Decisión del dueño del 07/12 (#1760, opción 1): la merma que dejó la salvedad se anula y sus unidades
--     vuelven al stock (venta de 10, salvedad «dañado» por 2, edición posterior a 10: 88 → 90), y la rotura que
--     le cargó a un empleado se le compensa, como en anular_salvedad. Las unidades suben con
--     'salvedad_merma_anulada' (fuera de la lista blanca: a la bolsa) y de ahí pasan a los lotes de donde salieron
--     (la huella que la merma le bajó a la línea, en lotes_devueltos), con tope en lo que cada lote tiene consumido.
--     Y la edición posterior tuvo que devolver la línea a la cantidad de antes de la salvedad: si no
--     ('linea_no_repuesta'), se corrige a mano.
--     Decisión del dueño del 07/12 (#1760, opción A): en los reportes, una salvedad anulada sólo la marca es una
--     anulada como cualquier otra: desaparece del reporte de rechazos, de las jornadas y de los combos, como si
--     nunca se hubiera cargado. No cambia ningún reporte: todos excluyen ya las anuladas (estado_resolucion), y
--     la rendición no lee salvedades.
-- 4 · #1751 · anular_salvedad (por ancla): el cobro en efectivo con redondeo que una salvedad borró ANTES de que
--     su transferencia se marcara «No entró · la debe el cliente» vuelve sin el redondeo, con la regla de
--     «Quitar redondeo» que la 571 aplica a los cobros vivos (decisión del dueño 02/12, PC de #1699):
--       · −21: el cobro vuelve cancelando lo que entró (monto + redondeo) y la boleta vuelve a deber los $ 21
--         (quedan en «sin reponer» de la respuesta).
--       · +9: los $ 9 son del cliente: pagan sus boletas cobrables por FIFO (_cobro_reparto_pagar_otras) y lo que
--         sobra queda a favor, hijos del cobro repuesto.
--     Y queda en transferencias_verificacion.redondeos_anulados, así «Apareció la plata»
--     (deshacer_no_entro_transferencia, sin cambios) lo repone como a los demás. La caja no se mueve: la plata
--     del cobro repuesto es la misma que con el redondeo.
--     Lo encuentra _cobro_no_entro_cliente: la transferencia del cobro (por la foto de sus pagos anulados, que
--     guarda el cobro_id), del cliente de la boleta, «No entró» y decidida 'cliente'.
--
-- PREMISAS (md5 de prosrc, los de prod el 04/12, tras la 574, y siguen iguales el 07/12, tras la 578): anular_salvedad y actualizar_pedido_items; que lo
-- nuevo no exista; lo que se usa tal cual.
--
-- LOCKS: ninguno de tabla salvo el CREATE TRIGGER (SHARE ROW EXCLUSIVE breve sobre pedidos), con lock_timeout.
-- anular_salvedad con un +9 que vuelve por FIFO toma las rutas y los créditos del cliente antes de los productos
-- (el mismo bloque que ya tenía para los sueltos de una transferencia que volvió, R16), y la transferencia
-- FOR UPDATE después de los pagos, como marcar_transferencia (boleta → transferencia).
--
-- Revertir: anular_salvedad y actualizar_pedido_items a sus cuerpos de la premisa (están en el ledger); DROP
-- TRIGGER trg_pedidos_revertir_entrega_con_salvedades y DROP FUNCTION de _pedido_revertir_entrega_con_salvedades,
-- anular_salvedad_solo_marca y _cobro_no_entro_cliente. Los redondeos que esta migración ya anuló quedan en
-- redondeos_anulados: «Apareció la plata» los sigue reponiendo.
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
    ('public.anular_salvedad(bigint,text,text)', '9c1c689d0e45a04ad6bd9a366459b4b1'),
    ('public.actualizar_pedido_items(bigint,jsonb,uuid,text,timestamp with time zone)', 'ac999db2d6ea982e794187a1c48eb1ab')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig 579 · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig 579 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;

  IF to_regprocedure('public.anular_salvedad_solo_marca(bigint,text)') IS NOT NULL
     OR to_regprocedure('public._cobro_no_entro_cliente(bigint,bigint,bigint)') IS NOT NULL
     OR to_regprocedure('public._pedido_revertir_entrega_con_salvedades()') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.pedidos'::regclass
                  AND tgname = 'trg_pedidos_revertir_entrega_con_salvedades') THEN
    RAISE EXCEPTION 'mig 579 · algo de lo nuevo ya existe';
  END IF;
  -- Lo que se usa tal cual.
  IF to_regprocedure('public._cobro_reparto_pagar_otras(bigint,bigint,bigint[],numeric,text,date,text,text,uuid,uuid,bigint,bigint)') IS NULL
     OR to_regprocedure('public._credito_bloquea_rutas_y_creditos(bigint[],bigint,bigint,bigint)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.transferencias_verificacion'::regclass
                      AND attname = 'redondeos_anulados')
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.pagos'::regclass AND attname = 'cobro_id') THEN
    RAISE EXCEPTION 'mig 579 · falta algo de lo que se usa (la 570 o la 571)';
  END IF;
END
$premisas$;

-- Parche por ancla: cada ancla tiene que aparecer exactamente una vez.
CREATE FUNCTION pg_temp.parche(p_def text, p_viejo text, p_nuevo text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n int := (length(p_def) - length(replace(p_def, p_viejo, ''))) / length(p_viejo);
BEGIN
  IF n <> 1 THEN
    RAISE EXCEPTION 'mig 579 · un ancla aparece % veces (esperaba 1): %', n, left(p_viejo, 100);
  END IF;
  RETURN replace(p_def, p_viejo, p_nuevo);
END
$f$;

-- -------------------------------------------------------------------------
-- 1 · Revertir la entrega con una salvedad viva
-- -------------------------------------------------------------------------
-- DEFINER para ver las salvedades del pedido sea quien sea el que revierte (su RLS es de admin y encargado). Una
-- función de trigger no necesita EXECUTE para nadie.
CREATE FUNCTION public._pedido_revertir_entrega_con_salvedades()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $f$
DECLARE
  v_n integer;
BEGIN
  SELECT count(*) INTO v_n
    FROM salvedades_items s
   WHERE s.pedido_id = NEW.id AND s.sucursal_id = NEW.sucursal_id
     AND s.estado_resolucion IS DISTINCT FROM 'anulada';
  IF v_n > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', HINT = 'salvedades_vigentes',
      MESSAGE = format('El pedido #%s tiene %s vigente%s: anulala%s primero (desde el pedido o desde Salvedades). '
                       || 'Revertir la entrega con una salvedad viva deja el pedido sin poder corregirse.',
                       NEW.id,
                       CASE WHEN v_n = 1 THEN 'una salvedad' ELSE v_n || ' salvedades' END,
                       CASE WHEN v_n = 1 THEN '' ELSE 's' END,
                       CASE WHEN v_n = 1 THEN '' ELSE 's' END);
  END IF;
  RETURN NEW;
END
$f$;
REVOKE ALL ON FUNCTION public._pedido_revertir_entrega_con_salvedades() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._pedido_revertir_entrega_con_salvedades() TO service_role;
COMMENT ON FUNCTION public._pedido_revertir_entrega_con_salvedades() IS
  '#1760 (decisión del dueño 04/12): un pedido entregado con una salvedad viva no vuelve a pendiente, en preparación ni asignado. Se anula primero la salvedad (anular_salvedad repone línea, stock, total y cobro).';

CREATE TRIGGER trg_pedidos_revertir_entrega_con_salvedades
  BEFORE UPDATE OF estado ON public.pedidos
  FOR EACH ROW
  WHEN (OLD.estado = 'entregado' AND NEW.estado IN ('pendiente', 'en_preparacion', 'asignado'))
  EXECUTE FUNCTION public._pedido_revertir_entrega_con_salvedades();

-- -------------------------------------------------------------------------
-- 2 · Editar un pedido con una salvedad viva (actualizar_pedido_items)
-- -------------------------------------------------------------------------
DO $editar$
DECLARE
  v text := pg_get_functiondef('public.actualizar_pedido_items(bigint,jsonb,uuid,text,timestamp with time zone)'::regprocedure);
BEGIN
  v := pg_temp.parche(v, $o$  IF EXISTS (SELECT 1 FROM pedidos WHERE id = p_pedido_id AND sucursal_id = v_sucursal AND estado = 'entregado') THEN
    RETURN jsonb_build_object('success', false, 'errores', ARRAY['No se puede editar un pedido ya entregado']);
  END IF;
$o$, $n$  IF EXISTS (SELECT 1 FROM pedidos WHERE id = p_pedido_id AND sucursal_id = v_sucursal AND estado = 'entregado') THEN
    RETURN jsonb_build_object('success', false, 'errores', ARRAY['No se puede editar un pedido ya entregado']);
  END IF;

  -- #1760 (decisión del dueño 04/12): con una salvedad viva no se edita. La edición fija las cantidades y
  -- después anular la salvedad las sumaría otra vez (anular_salvedad lo rechaza con 'pedido_editado'). Se
  -- anula primero la salvedad. Después del lock del pedido: una salvedad concurrente espera o ya se ve.
  IF EXISTS (SELECT 1 FROM salvedades_items s
              WHERE s.pedido_id = p_pedido_id AND s.sucursal_id = v_sucursal
                AND s.estado_resolucion IS DISTINCT FROM 'anulada') THEN
    RETURN jsonb_build_object('success', false, 'errores', ARRAY[
      'El pedido tiene salvedades vigentes: anulalas primero (desde el pedido o desde Salvedades). Editado con ellas vivas, ya no se podrían anular.'],
      'codigo', 'salvedades_vigentes');
  END IF;
$n$);
  EXECUTE v;
END
$editar$;

-- -------------------------------------------------------------------------
-- 3 · anular_salvedad_solo_marca: lo que ya quedó así
-- -------------------------------------------------------------------------
CREATE FUNCTION public.anular_salvedad_solo_marca(p_salvedad_id bigint, p_motivo text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $f$
DECLARE
  v_sucursal BIGINT := current_sucursal_id();
  v_usuario  UUID := auth.uid();
  v_salvedad RECORD;
  v_motivo   TEXT := NULLIF(btrim(p_motivo), '');
  v_rot_emp  BIGINT[];
  r_rot      RECORD;
  r_merma    RECORD;
  v_devuelto INTEGER := 0;
  v_compensado NUMERIC := 0;
  v_g_origen TEXT; v_g_ref_tipo TEXT; v_g_ref_id TEXT; v_g_user TEXT; v_g_item TEXT;
  v_linea    INTEGER;
  r_lote     RECORD;
  v_pend     INTEGER;
  v_pone     INTEGER;
BEGIN
  IF v_sucursal IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'No se pudo determinar la sucursal activa');
  END IF;
  -- Como anular_salvedad (mig 252): sólo admin.
  IF NOT es_admin() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Solo admin');
  END IF;
  IF v_motivo IS NULL THEN
    RETURN jsonb_build_object('success', false, 'codigo', 'motivo_obligatorio',
      'error', 'Contá por qué se anula sólo la marca');
  END IF;
  -- El lock de anular_salvedad (mig 331): una anulación concurrente de la misma salvedad espera.
  SELECT * INTO v_salvedad FROM salvedades_items WHERE id = p_salvedad_id AND sucursal_id = v_sucursal FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'No encontrada'); END IF;
  IF v_salvedad.estado_resolucion = 'anulada' THEN
    RETURN jsonb_build_object('success', false, 'error', 'Ya anulada');
  END IF;

  -- Sólo el caso de 'pedido_editado' de anular_salvedad (#1161), con la misma condición: una edición de los
  -- renglones posterior a la salvedad ya fijó las cantidades. Sin eso, el camino es anular_salvedad, que repone.
  IF NOT EXISTS (SELECT 1 FROM pedido_historial h
                  WHERE h.pedido_id = v_salvedad.pedido_id AND h.sucursal_id = v_sucursal
                    AND h.campo_modificado = 'items' AND h.created_at > v_salvedad.created_at) THEN
    RETURN jsonb_build_object('success', false, 'codigo', 'pedido_no_editado',
      'error', 'El pedido no se editó después de esta salvedad: anulala de la forma común, que repone la línea, el stock y el cobro.');
  END IF;

  -- Un rechazo de un combo es una entrada de _combo_rehacer (rearma los combos con los rechazos vivos): sacarlo
  -- sin rehacer podría rearmar el combo en la próxima anulación común del pedido. Se corrige a mano.
  IF v_salvedad.combo_id IS NOT NULL THEN
    RETURN jsonb_build_object('success', false, 'codigo', 'salvedad_de_combo',
      'error', 'Esta salvedad es sobre un combo: anular sólo la marca cambiaría cómo se rearman los combos del pedido. Corregir a mano.');
  END IF;

  -- Y la edición tuvo que devolver la línea: la del producto de la salvedad (venta suelta o regalo de la misma promo,
  -- como la salvedad, que nunca es de combo: ésos se rechazan arriba) tiene al menos lo que tenía antes de ella. Una edición que sólo tocó otro renglón no corrigió nada: anular sólo la
  -- marca dejaría la línea recortada, y con una merma, unidades de más en el stock (lente de la coordinadora).
  SELECT COALESCE(sum(pi.cantidad), 0)::integer INTO v_linea
    FROM pedido_items pi
   WHERE pi.pedido_id = v_salvedad.pedido_id AND pi.sucursal_id = v_sucursal
     AND pi.producto_id = v_salvedad.producto_id
     AND COALESCE(pi.es_bonificacion, false) = COALESCE(v_salvedad.es_bonificacion, false)
     AND pi.combo_id IS NULL
     AND (NOT COALESCE(v_salvedad.es_bonificacion, false) OR pi.promocion_id IS NOT DISTINCT FROM v_salvedad.promocion_id);
  IF v_linea < v_salvedad.cantidad_original THEN
    RETURN jsonb_build_object('success', false, 'codigo', 'linea_no_repuesta',
      'error', format('La edición posterior no devolvió la línea a las %s u. que tenía antes de esta salvedad (hoy tiene %s): '
                      'anular sólo la marca la dejaría recortada. Corregir a mano.', v_salvedad.cantidad_original, v_linea));
  END IF;

  -- Decisión del dueño del 07/12 (#1760): la merma y la rotura de empleado que dejó la salvedad se anulan con ella.
  -- Las roturas vivas: sus empleados primero (después de la salvedad, el orden de anular_salvedad y de
  -- _cargar_roturas), y nadie se compensa una rotura propia. La nota de la 450 («ningún camino lockea un empleado y
  -- después una salvedad o un producto») ya no es exacta: anular_salvedad y ésta toman los productos después de los
  -- empleados, el orden de GTO-E (el empleado antes que la rendición y que el gasto).
  v_rot_emp := ARRAY(SELECT DISTINCT m.empleado_id FROM empleado_movimientos m
                      WHERE m.salvedad_id = p_salvedad_id AND m.tipo = 'rotura' AND m.revierte_id IS NULL
                        AND NOT EXISTS (SELECT 1 FROM empleado_movimientos rv WHERE rv.revierte_id = m.id)
                      ORDER BY 1);
  PERFORM 1 FROM empleados WHERE id = ANY (v_rot_emp) ORDER BY id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM empleados WHERE id = ANY (v_rot_emp) AND usuario_id = v_usuario) THEN
    RETURN jsonb_build_object('success', false, 'codigo', 'rotura_propia',
      'error', 'Esta salvedad le cargó una rotura a tu propia cuenta: la anula otro admin');
  END IF;

  -- La merma: la salvedad devolvió y mermó en el mismo movimiento (neto 0), y la edición posterior volvió a bajar
  -- esas unidades con la línea; si la rotura no fue, están en la góndola (88 → 90). Se anula la merma y vuelven al
  -- stock: primero a la bolsa (el origen queda fuera de la lista blanca de los lotes) y, abajo, de la bolsa a los
  -- lotes de donde salieron. Los productos por id antes del primer UPDATE.
  PERFORM 1 FROM productos
   WHERE sucursal_id = v_sucursal
     AND id IN (SELECT m.producto_id FROM mermas_stock m
                 WHERE m.salvedad_id = p_salvedad_id AND m.sucursal_id = v_sucursal AND m.anulada_at IS NULL)
   ORDER BY id
     FOR UPDATE;
  v_g_origen   := current_setting('app.stock_origen', true);
  v_g_ref_tipo := current_setting('app.stock_ref_tipo', true);
  v_g_ref_id   := current_setting('app.stock_ref_id', true);
  v_g_user     := current_setting('app.stock_user_id', true);
  v_g_item     := current_setting('app.stock_pedido_item_id', true);
  FOR r_merma IN
    SELECT m.id, m.producto_id, m.cantidad FROM mermas_stock m
     WHERE m.salvedad_id = p_salvedad_id AND m.sucursal_id = v_sucursal AND m.anulada_at IS NULL
     ORDER BY m.id
  LOOP
    UPDATE mermas_stock SET anulada_at = NOW(), anulada_por = v_usuario
     WHERE id = r_merma.id AND sucursal_id = v_sucursal;
    PERFORM set_config('app.stock_origen',         'salvedad_merma_anulada', true);
    PERFORM set_config('app.stock_ref_tipo',       'mermas_stock',           true);
    PERFORM set_config('app.stock_ref_id',         r_merma.id::text,         true);
    PERFORM set_config('app.stock_user_id',        COALESCE(v_usuario::text, ''), true);
    PERFORM set_config('app.stock_pedido_item_id', '',                       true);
    UPDATE productos SET stock = stock + r_merma.cantidad
     WHERE id = r_merma.producto_id AND sucursal_id = v_sucursal;
    v_devuelto := v_devuelto + r_merma.cantidad;
  END LOOP;
  PERFORM set_config('app.stock_origen',         COALESCE(v_g_origen, ''),   true);
  PERFORM set_config('app.stock_ref_tipo',       COALESCE(v_g_ref_tipo, ''), true);
  PERFORM set_config('app.stock_ref_id',         COALESCE(v_g_ref_id, ''),   true);
  PERFORM set_config('app.stock_user_id',        COALESCE(v_g_user, ''),     true);
  PERFORM set_config('app.stock_pedido_item_id', COALESCE(v_g_item, ''),     true);

  -- Las unidades de la merma salieron del lote de la huella que la merma le bajó a la línea (registrar_salvedad la
  -- anota en lotes_devueltos, con cantidad 0 y la huella real): vuelven ahí, con tope en lo que el lote tiene
  -- consumido, y lo demás queda en la bolsa. La edición posterior, que come la bolsa primero, las sacó de la bolsa
  -- o, con la bolsa en 0, del lote: lote 50, venta de 10 (40), dañado por 2 y edición a 10 con la bolsa en 0 (38);
  -- anular deja el lote en 40 y la bolsa en 0. Las mismas claves de lote que anular_salvedad (mig 331); el lote
  -- después del producto (#1255).
  IF v_devuelto > 0 THEN
    v_pend := v_devuelto;
    FOR r_lote IN
      SELECT l.id, l.cantidad, l.cantidad_restante, a.huella
        FROM (
          SELECT l2.id, SUM(COALESCE(x.huella, 0))::integer AS huella
            FROM jsonb_to_recordset(COALESCE(v_salvedad.lotes_devueltos, '[]'::jsonb))
                 AS x(lote_id bigint, cantidad integer, huella integer, compra_id bigint, fecha_vencimiento date)
            JOIN producto_lotes l2
              ON (l2.id = x.lote_id
                  OR (x.compra_id IS NOT NULL
                      AND l2.compra_id = x.compra_id
                      AND l2.fecha_vencimiento = x.fecha_vencimiento))
             AND l2.producto_id = v_salvedad.producto_id
             AND l2.sucursal_id = v_sucursal
           GROUP BY l2.id
        ) a
        -- Un lote que quedó sólo de traza no recibe nada (su CHECK pide restante 0): lo suyo queda en la bolsa, como
        -- en _mov_lotes_devolver (483) y _restaurar_lotes_fefo.
        JOIN producto_lotes l ON l.id = a.id AND NOT l.solo_traza
       ORDER BY l.fecha_vencimiento, l.id
         FOR UPDATE OF l
    LOOP
      v_pone := GREATEST(LEAST(r_lote.huella, r_lote.cantidad - r_lote.cantidad_restante, v_pend), 0);
      IF v_pone > 0 THEN
        UPDATE producto_lotes SET cantidad_restante = cantidad_restante + v_pone WHERE id = r_lote.id;
        v_pend := v_pend - v_pone;
      END IF;
    END LOOP;
  END IF;

  -- Cada rotura viva se compensa, con la misma salvedad (como anular_salvedad): si ya estaba liquidada, la
  -- compensación entra en la liquidación siguiente.
  FOR r_rot IN
    SELECT m.* FROM empleado_movimientos m
     WHERE m.salvedad_id = p_salvedad_id AND m.tipo = 'rotura' AND m.revierte_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM empleado_movimientos rv WHERE rv.revierte_id = m.id)
     ORDER BY m.id
  LOOP
    INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, observacion, revierte_id, creado_por, salvedad_id)
    VALUES (r_rot.empleado_id, public._tablero_hoy(), 'rotura', -r_rot.monto,
            'Anulación de la salvedad #' || p_salvedad_id || ' (sólo la marca): ' || v_motivo,
            r_rot.id, v_usuario, p_salvedad_id);
    v_compensado := v_compensado + r_rot.monto;
  END LOOP;

  UPDATE salvedades_items SET
    estado_resolucion = 'anulada',
    resolucion_notas = v_motivo,
    resolucion_fecha = NOW(),
    resuelto_por = v_usuario,
    updated_at = NOW()
  WHERE id = p_salvedad_id AND sucursal_id = v_sucursal;
  INSERT INTO salvedad_historial (salvedad_id, accion, estado_anterior, estado_nuevo, notas, usuario_id, sucursal_id)
  VALUES (p_salvedad_id, 'anulacion_solo_marca', v_salvedad.estado_resolucion, 'anulada', v_motivo, v_usuario, v_sucursal);
  RETURN jsonb_build_object('success', true, 'solo_marca', true,
                            'stock_devuelto', v_devuelto, 'rotura_compensada', v_compensado);
END
$f$;
REVOKE ALL ON FUNCTION public.anular_salvedad_solo_marca(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.anular_salvedad_solo_marca(bigint, text) TO authenticated, service_role;
COMMENT ON FUNCTION public.anular_salvedad_solo_marca(bigint, text) IS
  '#1760: anula sólo la marca de una salvedad cuyo pedido ya corrigió una edición posterior (el caso que anular_salvedad rechaza con pedido_editado). No toca líneas, total, cobros ni promos; anula la merma de la salvedad (sus unidades vuelven al stock) y compensa la rotura de empleado (decisión del dueño del 07/12). Sólo admin, con motivo.';

-- -------------------------------------------------------------------------
-- 4 · #1751 · la salvedad no repone el redondeo de un cobro cuya transferencia no entró
-- -------------------------------------------------------------------------
-- La transferencia «No entró · la debe el cliente» de un cobro del reparto, del cliente y la sucursal. NULL si no
-- hay. Se la reconoce por:
--   · la foto de sus pagos anulados (to_jsonb de cada pago, con su cobro_id), o
--   · B2 de la revisión: un pago suyo que una salvedad de una boleta del cliente borró o recortó antes de marcarla
--     (cobro_recortado guarda el pago_id y el cobro_id de cada recorte, 570/571): ese pago no estaba vivo al
--     marcarla y no está en la foto.
CREATE FUNCTION public._cobro_no_entro_cliente(p_cliente bigint, p_sucursal bigint, p_cobro_id bigint)
 RETURNS bigint
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $f$
  SELECT tv.id
    FROM transferencias_verificacion tv
   WHERE p_cobro_id IS NOT NULL
     AND tv.cliente_id = p_cliente AND tv.sucursal_id = p_sucursal
     AND tv.estado = 'no_entro' AND tv.decision = 'cliente'
     AND (EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(tv.pagos_anulados, '[]'::jsonb)) x
                   WHERE (x->>'cobro_id')::bigint = p_cobro_id)
          OR EXISTS (SELECT 1
                       FROM transferencia_pagos tp
                       JOIN salvedades_items s ON s.sucursal_id = p_sucursal
                       JOIN pedidos pd ON pd.id = s.pedido_id AND pd.cliente_id = p_cliente
                       CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.cobro_recortado, '[]'::jsonb)) x
                      WHERE tp.transferencia_id = tv.id
                        AND x->>'forma_pago' = 'transferencia'
                        AND (x->>'cobro_id')::bigint = p_cobro_id
                        AND tp.pago_id = (x->>'pago_id')::bigint))
   ORDER BY tv.id
   LIMIT 1;
$f$;
REVOKE ALL ON FUNCTION public._cobro_no_entro_cliente(bigint, bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._cobro_no_entro_cliente(bigint, bigint, bigint) TO service_role;

DO $salvedad$
DECLARE
  v text := pg_get_functiondef('public.anular_salvedad(bigint,text,text)'::regprocedure);
BEGIN
  v := pg_temp.parche(v, $o$  v_sin_rastro    BOOLEAN;
BEGIN$o$, $n$  v_sin_rastro    BOOLEAN;
  -- #1751: el redondeo de un cobro cuya transferencia no entró (la debe el cliente).
  v_rn_mas        BOOLEAN := false;
  v_rn_tv         BIGINT;
  v_rn_red        NUMERIC;
  v_rn_pago       BIGINT;
  v_rn_cobrador   UUID;
  v_rn_piezas     JSONB;
  v_rn_aplicado   NUMERIC;
  v_rn_o          RECORD;
  v_rn_pieza      BIGINT;
  v_rn_nota       TEXT;
  v_rn_pend       JSONB := '[]'::jsonb;
  v_rn_p          JSONB;
BEGIN$n$);

  -- #1751: un cobro en efectivo con redondeo de más que esta salvedad borró y cuya transferencia no entró
  -- vuelve por FIFO a las otras boletas del cliente. Se decide sin lock y, si hace falta, el pedido y las boletas
  -- abiertas del cliente se toman en UNA sentencia por id, antes que nada (como v_tomadas en marcar_transferencia;
  -- tomarlas después del pedido daba 40P01 contra un cobro en el reparto que toma las dos por id). Si cambia
  -- después, el 40001 de abajo lo cubre.
  v := pg_temp.parche(v, $o$  PERFORM public._edicion_bloquea_boletas(v_salvedad.pedido_id, v_sucursal);
  PERFORM 1 FROM pedidos
   WHERE id = v_salvedad.pedido_id AND sucursal_id = v_sucursal
     FOR UPDATE;$o$, $n$  SELECT pd.cliente_id INTO v_tv_cliente FROM pedidos pd WHERE pd.id = v_salvedad.pedido_id;
  v_rn_mas := EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(v_salvedad.cobro_recortado, '[]'::jsonb)) e
                       WHERE e->>'forma_pago' = 'efectivo' AND COALESCE((e->>'redondeo')::numeric, 0) > 0
                         AND public._cobro_no_entro_cliente(v_tv_cliente, v_sucursal,
                               COALESCE(e->>'cobro_id', e->'marcas'->>'cobro_id')::bigint) IS NOT NULL);
  IF v_rn_mas THEN
    PERFORM 1 FROM pedidos pd
     WHERE pd.sucursal_id = v_sucursal
       AND (pd.id = v_salvedad.pedido_id
            OR (pd.cliente_id = v_tv_cliente AND pd.estado <> 'cancelado' AND pd.total > COALESCE(pd.monto_pagado, 0)))
     ORDER BY pd.id
       FOR UPDATE;
  END IF;
  PERFORM public._edicion_bloquea_boletas(v_salvedad.pedido_id, v_sucursal);
  PERFORM 1 FROM pedidos
   WHERE id = v_salvedad.pedido_id AND sucursal_id = v_sucursal
     FOR UPDATE;$n$);

  -- Un +9 que vuelve por FIFO toma las boletas, sus rutas y los créditos del cliente antes de los productos,
  -- como los sueltos de una transferencia que volvió (R16).
  v := pg_temp.parche(v, $o$  SELECT pd.cliente_id INTO v_tv_cliente FROM pedidos pd WHERE pd.id = v_salvedad.pedido_id;
  IF EXISTS (SELECT 1 FROM transferencias_verificacion tv
              WHERE tv.cliente_id = v_tv_cliente AND tv.sucursal_id = v_sucursal AND tv.decision_revertida = 'cliente'
                AND EXISTS (SELECT 1 FROM public._transferencia_pagos_vivos(tv.id) v WHERE v.pedido_id IS NULL)) THEN$o$,
    $n$  SELECT pd.cliente_id INTO v_tv_cliente FROM pedidos pd WHERE pd.id = v_salvedad.pedido_id;
  IF v_rn_mas OR EXISTS (SELECT 1 FROM transferencias_verificacion tv
              WHERE tv.cliente_id = v_tv_cliente AND tv.sucursal_id = v_sucursal AND tv.decision_revertida = 'cliente'
                AND EXISTS (SELECT 1 FROM public._transferencia_pagos_vivos(tv.id) v WHERE v.pedido_id IS NULL)) THEN$n$);

  v := pg_temp.parche(v, $o$    v_rep := CASE WHEN r_rec.e->>'accion' = 'nada' THEN 0
                  ELSE round(LEAST((r_rec.e->>'monto')::numeric, v_falta), 2) END;
$o$, $n$    v_rep := CASE WHEN r_rec.e->>'accion' = 'nada' THEN 0
                  ELSE round(LEAST((r_rec.e->>'monto')::numeric, v_falta), 2) END;

    -- #1751: un cobro en efectivo con redondeo que el recorte borró, cuya transferencia es «No entró · la debe el
    -- cliente» (marcar_transferencia no lo vio: ya no estaba vivo), vuelve sin el redondeo, con la regla de
    -- «Quitar redondeo»: −21, cancela lo que entró y la boleta vuelve a deberlos (quedan en «sin reponer»); +9,
    -- abajo, son crédito del cliente. La transferencia se toma después de los pagos, como en marcar_transferencia.
    v_rn_tv := NULL;
    v_rn_red := 0;
    IF v_rep > 0 AND r_rec.e->>'accion' = 'nuevo' AND r_rec.e->>'forma_pago' = 'efectivo'
       AND NOT COALESCE((r_rec.e->'marcas'->>'a_cuenta')::boolean, false)
       AND COALESCE((r_rec.e->>'redondeo')::numeric, 0) <> 0 THEN
      SELECT tv.id INTO v_rn_tv
        FROM transferencias_verificacion tv
       WHERE tv.id = public._cobro_no_entro_cliente(v_tv_cliente, v_sucursal,
                       COALESCE(r_rec.e->>'cobro_id', r_rec.e->'marcas'->>'cobro_id')::bigint)
         AND tv.estado = 'no_entro' AND tv.decision = 'cliente'
         FOR UPDATE;
      IF v_rn_tv IS NOT NULL THEN
        v_rn_red := GREATEST((r_rec.e->>'redondeo')::numeric, -v_rep);
        -- Arriba no se vio y no se tomaron las boletas que el crédito puede pagar: se rechaza; el reintento lo ve.
        IF v_rn_red > 0 AND NOT v_rn_mas THEN
          RAISE EXCEPTION 'La transferencia del cobro cambió mientras se anulaba la salvedad: volvé a intentar'
            USING ERRCODE = '40001';
        END IF;
        IF v_rn_red < 0 AND v_rep + v_rn_red > 0 THEN
          v_rep := v_rep + v_rn_red;
        ELSIF v_rn_red < 0 THEN
          -- B4 de la revisión: lo que vuelve es sólo lo redondeado (el tope de lo que la boleta debe): sin plata
          -- que reponer no hay cobro que anotar, así que se repone como siempre, con su redondeo.
          v_rn_tv := NULL;
          v_rn_red := 0;
        END IF;
      END IF;
    END IF;
$n$);

  v := pg_temp.parche(v, $o$             CASE WHEN r_rec.e->>'forma_pago' = 'efectivo'
                       AND NOT COALESCE((r_rec.e->'marcas'->>'a_cuenta')::boolean, false)$o$,
    $n$             CASE WHEN v_rn_tv IS NOT NULL THEN 0  -- #1751
                  WHEN r_rec.e->>'forma_pago' = 'efectivo'
                       AND NOT COALESCE((r_rec.e->'marcas'->>'a_cuenta')::boolean, false)$n$);

  v := pg_temp.parche(v, $o$        FROM pedidos p
       WHERE p.id = v_salvedad.pedido_id AND p.sucursal_id = v_sucursal;
      PERFORM set_config('app.transferencia_repone', '', true);
$o$, $n$        FROM pedidos p
       WHERE p.id = v_salvedad.pedido_id AND p.sucursal_id = v_sucursal
      RETURNING id, cobrado_por INTO v_rn_pago, v_rn_cobrador;
      PERFORM set_config('app.transferencia_repone', '', true);

      -- #1751: se anota; el FIFO del +9 y la anotación en la transferencia van después de reponer todo el plan
      -- (B1 de la revisión: en medio del plan, el +9 le quitaba a los recortes siguientes lo que la boleta debe).
      IF v_rn_tv IS NOT NULL THEN
        v_rn_pend := v_rn_pend || jsonb_build_array(jsonb_build_object(
                       'tv', v_rn_tv, 'pago_id', v_rn_pago, 'redondeo', v_rn_red, 'cobrador', v_rn_cobrador,
                       'fecha', r_rec.e->>'fecha_reposicion', 'referencia', r_rec.e->>'referencia'));
      END IF;
$n$);

  -- Con todo el plan repuesto: lo anulado de cada redondeo queda en su transferencia, para que «Apareció la
  -- plata» lo reponga (deshacer_no_entro_transferencia), y un +9 paga por FIFO como en marcar_transferencia.
  v := pg_temp.parche(v, $o$    v_resultado   := v_resultado || jsonb_build_array(r_rec.e || jsonb_build_object('repuesto', v_rep));
  END LOOP;
$o$, $n$    v_resultado   := v_resultado || jsonb_build_array(r_rec.e || jsonb_build_object('repuesto', v_rep));
  END LOOP;

  -- #1751
  FOR v_rn_p IN SELECT x FROM jsonb_array_elements(v_rn_pend) x LOOP
    v_rn_tv := (v_rn_p->>'tv')::bigint;
    v_rn_pago := (v_rn_p->>'pago_id')::bigint;
    v_rn_red := (v_rn_p->>'redondeo')::numeric;
    v_rn_cobrador := (v_rn_p->>'cobrador')::uuid;
    v_rn_nota := format(' [redondeo de %s anulado: la transferencia #%s no entró y la debe el cliente]',
                        to_char(v_rn_red, 'FMS999999990.00'), v_rn_tv);
    UPDATE pagos SET notas = trim(COALESCE(notas, '') || v_rn_nota) WHERE id = v_rn_pago;
    v_rn_piezas := '[]'::jsonb;
    IF v_rn_red > 0 THEN
      v_rn_aplicado := 0;
      FOR v_rn_o IN
        SELECT * FROM public._cobro_reparto_pagar_otras(v_tv_cliente, v_sucursal, '{}'::bigint[], v_rn_red,
                                                         'efectivo', (v_rn_p->>'fecha')::date,
                                                         v_rn_p->>'referencia', trim(v_rn_nota), auth.uid(),
                                                         v_rn_cobrador, v_rn_pago)
      LOOP
        v_rn_aplicado := v_rn_aplicado + v_rn_o.o_monto;
        v_rn_piezas := v_rn_piezas || jsonb_build_array(jsonb_build_object(
                         'pago_id', v_rn_o.o_pago_id, 'pedido_id', v_rn_o.o_pedido_id, 'monto', v_rn_o.o_monto));
      END LOOP;
      IF v_rn_red - v_rn_aplicado > 0 THEN
        INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, referencia, notas, usuario_id,
                           sucursal_id, a_cuenta, cobrado_por, pago_origen_id, pago_padre_id)
        VALUES (v_tv_cliente, NULL, v_rn_red - v_rn_aplicado, 'efectivo', (v_rn_p->>'fecha')::date,
                v_rn_p->>'referencia', trim('[saldo a favor]' || v_rn_nota), auth.uid(), v_sucursal, true,
                v_rn_cobrador, v_rn_pago, v_rn_pago)
        RETURNING id INTO v_rn_pieza;
        v_rn_piezas := v_rn_piezas || jsonb_build_array(jsonb_build_object(
                         'pago_id', v_rn_pieza, 'pedido_id', NULL, 'monto', v_rn_red - v_rn_aplicado));
      END IF;
    END IF;
    UPDATE transferencias_verificacion
       SET redondeos_anulados = COALESCE(redondeos_anulados, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
             'pago_id', v_rn_pago, 'pedido_id', v_salvedad.pedido_id, 'redondeo', v_rn_red, 'piezas', v_rn_piezas))
     WHERE id = v_rn_tv;
  END LOOP;
$n$);
  EXECUTE v;
END
$salvedad$;

-- -------------------------------------------------------------------------
-- POSCONDICIONES
-- -------------------------------------------------------------------------
DO $pos$
DECLARE
  r record;
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname IN ('anular_salvedad', 'actualizar_pedido_items', 'anular_salvedad_solo_marca', '_cobro_no_entro_cliente',
                        '_pedido_revertir_entrega_con_salvedades')) <> 5 THEN
    RAISE EXCEPTION 'mig 579 · quedó más de una firma';
  END IF;

  FOR r IN SELECT * FROM (VALUES
    ('public.anular_salvedad(bigint,text,text)', true, true),
    ('public.actualizar_pedido_items(bigint,jsonb,uuid,text,timestamp with time zone)', true, true),
    ('public.anular_salvedad_solo_marca(bigint,text)', true, true),
    ('public._cobro_no_entro_cliente(bigint,bigint,bigint)', false, false),
    ('public._pedido_revertir_entrega_con_salvedades()', true, false)
  ) AS t(f, definer, auth) LOOP
    IF (SELECT prosecdef FROM pg_proc WHERE oid = r.f::regprocedure) IS DISTINCT FROM r.definer
       OR NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(p.proconfig) c
                       WHERE p.oid = r.f::regprocedure AND c ~ '^search_path=.*pg_temp$') THEN
      RAISE EXCEPTION 'mig 579 · % no quedó con su DEFINER o su search_path con pg_temp', r.f;
    END IF;
    IF has_function_privilege('authenticated', r.f::regprocedure, 'EXECUTE') IS DISTINCT FROM r.auth
       OR has_function_privilege('anon', r.f::regprocedure, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig 579 · EXECUTE sobre % no es el esperado', r.f;
    END IF;
  END LOOP;

  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.anular_salvedad(bigint,text,text)'::regprocedure) !~ 'v_rn_tv'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.actualizar_pedido_items(bigint,jsonb,uuid,text,timestamp with time zone)'::regprocedure)
          !~ 'salvedades_vigentes'
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.pedidos'::regclass
                      AND tgname = 'trg_pedidos_revertir_entrega_con_salvedades' AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'mig 579 · un parche no quedó';
  END IF;
END
$pos$;

COMMIT;
