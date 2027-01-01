-- =========================================================================
-- 629 · EL DÍA DE ENTREGA DE UNA VENTA PROPIA LO CORRIGE LA OFICINA (#1891)
--
-- Desde la migración de «la venta por fecha de entrega», el día de entrega decide en qué mes cuenta la venta (y,
-- desde enero de 2027, la meta). Un preventista que además reparte podía correr, con su permiso de chofer, el de
-- sus propias ventas ya entregadas. Decisión del dueño (01/01/2027): lo corrigen sólo el encargado y el admin.
--
-- Qué sigue igual: entrega sus pedidos como siempre, corrige el día de lo que les entregó a otros vendedores y un
-- reintento del mismo día no se rechaza. La app no le ofrecía ese cambio, así que no hay pantalla que tocar, y es
-- independiente de la app y de las otras migraciones de este PR (625 a 628; van en cualquier orden).
-- Ensayo: scripts/test-entrega-propia-1891.sql (sin esta migración falla).
--
-- LOCKS: ninguno sobre tablas. Reemplaza el cuerpo de una función de trigger.
-- VUELTA ATRÁS: volver a crear pedidos_proteger_columnas sin el IF de «una venta tuya».
-- =========================================================================

BEGIN;

DO $guarda$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
  -- Se reemplaza entera: si otra migración la cambió después de escribir ésta, pisarla la volvería atrás.
  IF (SELECT array_agg(md5(p.prosrc)) FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'pedidos_proteger_columnas')
     IS DISTINCT FROM ARRAY['a0b26da4c99f547ce46c7c5564c13260'] THEN
    RAISE EXCEPTION 'pedidos_proteger_columnas cambió desde que se escribió esta migración: hay que rehacerla sobre la versión de hoy';
  END IF;
END $guarda$;

CREATE OR REPLACE FUNCTION public.pedidos_proteger_columnas()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_bloqueadas text;
  -- #1514: por qué la fecha nueva del pedido no entra (NULL: entra).
  v_motivo_fecha text;
BEGIN
  IF current_user <> 'authenticated' THEN
    RETURN NEW;
  END IF;

  IF pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;

  -- 1595-b6 (#1595): la versión del pedido (updated_at, el control de la edición, #1323) no
  -- la elige el cliente. Un PATCH que reponía la vieja hacía que actualizar_pedido_items
  -- pisara la edición de otro. Un UPDATE de authenticated que cambia algo la mueve a now(), y
  -- uno que no cambia nada la deja como estaba. El GRANT de la columna sigue: el PWA viejo la
  -- manda al marcar una entrega, y sin él ese PATCH entero daría 42501.
  IF TG_OP = 'UPDATE' THEN
    NEW.updated_at := CASE WHEN (to_jsonb(NEW) - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at')
                           THEN now() ELSE OLD.updated_at END;
  END IF;

  -- #1342: ningún cambio por REST borra un control cerrado, tampoco el de admin o
  -- encargado. Reabrir un día es a propósito, desde la rendición. Espeja las DOS
  -- condiciones de anular_control_por_cambio_fecha_entrega (mismo día argentino,
  -- misma sesión): si cambia una, cambiá la otra. El server (DEFINER) no pasa por
  -- acá: lo frena el AFTER, que desde #1736 no borra una cerrada por ningún camino y
  -- mira, como éste, sólo lo que la rendición cuenta (entregado, no vale blanco). Un cambio de ESTADO de una baja lo rechaza
  -- pedidos_guard_baja (corre después, por orden alfabético) con su propio
  -- mensaje: acá no se toca, para no taparlo.
  IF TG_OP = 'UPDATE'
     AND NOT (OLD.estado IN ('cancelado','anulado') AND NEW.estado IS DISTINCT FROM OLD.estado) THEN
    -- (1) Una baja no cambia la fecha de entrega (sólo admin y encargado la corrigen).
    -- Va antes que el control, como antes de #1342: su mensaje es el que corresponde.
    IF OLD.estado IN ('cancelado','anulado')
       AND NEW.fecha_entrega IS DISTINCT FROM OLD.fecha_entrega
       AND NOT es_encargado_o_admin() THEN
      RAISE EXCEPTION 'El pedido #% está %: su fecha de entrega no se cambia. Si hay que corregirla, pedíselo a un encargado o administrador.',
        OLD.id, OLD.estado USING ERRCODE = '42501';
    END IF;
    -- (2) El control cerrado.
    -- Rend-B10 / VTA-11 (mig 580): la rendición del retiro es la de quien lo marcó entregado.
    IF OLD.fecha_entrega IS NOT NULL
       AND COALESCE(OLD.transportista_id, CASE WHEN OLD.retiro_deposito THEN OLD.entregado_por END) IS NOT NULL
       AND OLD.estado = 'entregado' AND COALESCE(OLD.tipo_factura, 'ZZ') <> 'VB'
       AND (NEW.fecha_entrega IS NULL
            OR (OLD.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date IS DISTINCT FROM (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
            -- #1771 (mig 582): salir de «entregado» a cualquier estado (espejo del AFTER).
            OR NEW.estado IS DISTINCT FROM 'entregado'
            OR OLD.transportista_id IS DISTINCT FROM NEW.transportista_id
            OR OLD.retiro_deposito IS DISTINCT FROM NEW.retiro_deposito) THEN
      IF public.control_rendicion_cerrado(COALESCE(OLD.transportista_id, CASE WHEN OLD.retiro_deposito THEN OLD.entregado_por END), OLD.sucursal_id, (OLD.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date) THEN
        RAISE EXCEPTION 'La rendición del % de ese transportista ya fue controlada: este cambio la reabriría. Un encargado o administrador tiene que reabrirla primero desde Rendiciones.',
          to_char((OLD.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date, 'DD/MM/YYYY') USING ERRCODE = '42501';
      END IF;
      -- Para el AFTER, que vuelve a mirar con la rendición tomada (la carrera con
      -- una confirmación). Una lista de ids: un PATCH puede tocar varias filas.
      PERFORM set_config('app.pedidos_por_rest',
                         COALESCE(current_setting('app.pedidos_por_rest', true), '') || ',' || OLD.id || ',', true);
    END IF;
    IF NEW.fecha_entrega IS NOT NULL AND NEW.estado = 'entregado'
       AND COALESCE(NEW.transportista_id,
                    CASE WHEN NEW.retiro_deposito
                         THEN CASE WHEN OLD.estado = 'entregado' THEN NEW.entregado_por ELSE auth.uid() END END) IS NOT NULL
       AND COALESCE(NEW.tipo_factura, 'ZZ') <> 'VB'
       AND (OLD.fecha_entrega IS NULL
            -- #1771 (mig 582): llegar a «entregado» con la fecha de entrega ya puesta (espejo del AFTER).
            OR OLD.estado IS DISTINCT FROM 'entregado'
            OR (OLD.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date IS DISTINCT FROM (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
            OR OLD.transportista_id IS DISTINCT FROM NEW.transportista_id
            OR OLD.retiro_deposito IS DISTINCT FROM NEW.retiro_deposito) THEN
      IF public.control_rendicion_cerrado(COALESCE(NEW.transportista_id,
                                                   CASE WHEN NEW.retiro_deposito
                                                        THEN CASE WHEN OLD.estado = 'entregado' THEN NEW.entregado_por ELSE auth.uid() END END),
                                          NEW.sucursal_id, (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date) THEN
        RAISE EXCEPTION 'La rendición del % de ese transportista ya fue controlada: este cambio la reabriría. Un encargado o administrador tiene que reabrirla primero desde Rendiciones.',
          to_char((NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date, 'DD/MM/YYYY') USING ERRCODE = '42501';
      END IF;
      PERFORM set_config('app.pedidos_por_rest',
                         COALESCE(current_setting('app.pedidos_por_rest', true), '') || ',' || NEW.id || ',', true);
    END IF;
  END IF;

  -- #1514 (PAT-9-1): el encargado mueve la fecha del pedido dentro del piso y el techo
  -- del alta (_fecha_pedido_fuera_de_rango, la de crear_pedido_completo). Va antes de su
  -- salida de abajo porque la rama de 'fecha' de #1155 no lo ve; al resto esa rama ya no
  -- lo deja tocarla. Cubre el PATCH por REST y actualizar_fechas_y_notas_pedido (INVOKER),
  -- que llegan acá como authenticated a profundidad 1. Sólo si la fecha cambia: un pedido
  -- más viejo que el piso se sigue editando. El admin y el server no tienen piso.
  IF TG_OP = 'UPDATE' THEN
    IF NEW.fecha IS DISTINCT FROM OLD.fecha AND es_encargado_o_admin() AND NOT es_admin() THEN
      v_motivo_fecha := public._fecha_pedido_fuera_de_rango(NEW.fecha, OLD.sucursal_id);
      IF v_motivo_fecha IS NOT NULL THEN
        RAISE EXCEPTION '%', v_motivo_fecha USING ERRCODE = '22023';
      END IF;
    END IF;
  END IF;

  -- GTO-15 (#1597): la fecha de entrega que pone admin o encargado va de hoy hasta los días
  -- atrás de la política (el admin, 60): su PATCH y actualizar_fechas_y_notas_pedido
  -- (INVOKER). La misma regla que las masivas. Sólo si el día argentino cambia: una entrega
  -- vieja se sigue editando (notas, la hora del mismo día, volverla a pendiente). Va antes de
  -- su salida de abajo; la del chofer, después de la rama de #1317, para que a quien no puede
  -- tocar la fecha le llegue ese motivo y no el del rango.
  IF TG_OP = 'UPDATE' AND NEW.fecha_entrega IS NOT NULL
     AND (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
         IS DISTINCT FROM (OLD.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
     AND es_encargado_o_admin() THEN
    v_motivo_fecha := public._fecha_entrega_fuera_de_rango(
      (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date, OLD.sucursal_id, es_admin());
    IF v_motivo_fecha IS NOT NULL THEN
      RAISE EXCEPTION '%', v_motivo_fecha USING ERRCODE = '22023';
    END IF;
  END IF;

  -- 1559-b8 (#1559): un vale blanco nace entregado y no lleva fecha futura (el alta y
  -- cambiar_tipo_factura_pedido ya lo frenan). Tampoco la edición, del admin incluido.
  IF TG_OP = 'UPDATE' AND NEW.tipo_factura = 'VB' AND NEW.fecha IS DISTINCT FROM OLD.fecha
     AND NEW.fecha > public._tablero_hoy() THEN
    RAISE EXCEPTION 'Un vale blanco nace entregado: no puede llevar una fecha futura (%).',
      to_char(NEW.fecha, 'DD/MM/YYYY') USING ERRCODE = '22023';
  END IF;

  -- 1559-b6 (#1559, decisión del dueño D21): la entrega programada que se cambia va de hoy
  -- a 60 días adelante, para todos. Sólo si cambia: un pedido viejo se sigue editando. Con el
  -- piso del alta: la fecha del pedido si es anterior a hoy (el modal corre la programada
  -- junto con la fecha cuando el admin la atrasa).
  IF TG_OP = 'UPDATE' AND NEW.fecha_entrega_programada IS NOT NULL
     AND NEW.fecha_entrega_programada IS DISTINCT FROM OLD.fecha_entrega_programada THEN
    v_motivo_fecha := public._fecha_entrega_programada_fuera_de_rango(
      NEW.fecha_entrega_programada, LEAST(public._tablero_hoy(), NEW.fecha));
    IF v_motivo_fecha IS NOT NULL THEN
      RAISE EXCEPTION '%', v_motivo_fecha USING ERRCODE = '22023';
    END IF;
  END IF;

  IF es_encargado_o_admin() THEN
    RETURN NEW;
  END IF;

  -- ---- Alta: la venta es de quien la carga (mig 219, issue #549) ----------
  IF TG_OP = 'INSERT' THEN
    IF NEW.usuario_id IS NOT NULL AND NEW.usuario_id IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION
        'Un pedido se atribuye a quien lo carga: no podés crear uno a nombre de otro usuario (usuario_id %). Solo un administrador o encargado puede hacerlo.',
        NEW.usuario_id
        USING ERRCODE = '42501';
    END IF;

    -- Mig 233 (a): `creado_por` es la autoría de la CARGA. Misma regla.
    IF NEW.creado_por IS NOT NULL AND NEW.creado_por IS DISTINCT FROM auth.uid() THEN
      RAISE EXCEPTION
        'No podés registrar un pedido como cargado por otro usuario (creado_por %). Solo un administrador o encargado puede hacerlo.',
        NEW.creado_por
        USING ERRCODE = '42501';
    END IF;

    -- Mig 233 (b): se ASIGNA, no se rechaza (molde de pagos_forzar_usuario, 190b).
    IF NEW.usuario_id IS NULL THEN
      NEW.usuario_id := auth.uid();
    END IF;

    RETURN NEW;
  END IF;

  -- ---- De acá abajo es UPDATE (usa OLD) ----------------------------------

  -- #1317: el estado, el chofer y la fecha de entrega. El GRANT UPDATE de esas
  -- columnas es de authenticated entero (el chofer las escribe por REST): quién
  -- cambia qué lo decide esto. Admin y encargado salieron arriba, y el server
  -- (DEFINER) no llega acá. El cambio de estado de una baja lo rechaza
  -- pedidos_guard_baja con su propio mensaje, como en el bloque de arriba.
  IF NOT (OLD.estado IN ('cancelado','anulado') AND NEW.estado IS DISTINCT FROM OLD.estado)
     AND (NEW.estado IS DISTINCT FROM OLD.estado
          OR NEW.transportista_id IS DISTINCT FROM OLD.transportista_id
          OR NEW.fecha_entrega IS DISTINCT FROM OLD.fecha_entrega) THEN
    IF es_transportista()
       AND OLD.transportista_id = auth.uid()
       AND NEW.transportista_id IS NOT DISTINCT FROM OLD.transportista_id
       AND NEW.estado = 'entregado' THEN
      -- El chofer del pedido lo entrega, o corrige el día de su entrega. El preventista con rol de
      -- chofer también entrega el suyo, pero una vez entregado no le corre el día: desde #1891 decide en
      -- qué mes cuenta su venta (decisión del dueño, 01/01/2027). La hora del mismo día sí (un reintento).
      IF OLD.estado = 'entregado' AND OLD.usuario_id = auth.uid()
         AND (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
             IS DISTINCT FROM (OLD.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date THEN
        RAISE EXCEPTION 'El pedido #% es una venta tuya y ya está entregado: el día de entrega lo corrige un encargado o administrador.',
          OLD.id USING ERRCODE = '42501';
      END IF;
    -- #1383: el vendedor ya no saca su pedido de la ruta por REST. La única vía
    -- es volver_pedido_a_pendiente_por_edicion (DEFINER, no pasa por acá), que
    -- mira la hora de corte y saca el pedido de la ruta.
    ELSE
      RAISE EXCEPTION 'El estado, el chofer y la fecha de entrega del pedido #% los cambia su chofer al entregarlo, o un encargado o administrador.',
        OLD.id USING ERRCODE = '42501';
    END IF;
  END IF;

  -- GTO-15 (#1597): la entrega de a una del chofer (su PATCH), con el rango de quien no es
  -- admin. Sólo si el día argentino cambia, como arriba.
  IF NEW.fecha_entrega IS NOT NULL
     AND (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
         IS DISTINCT FROM (OLD.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date THEN
    v_motivo_fecha := public._fecha_entrega_fuera_de_rango(
      (NEW.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date, OLD.sucursal_id, false);
    IF v_motivo_fecha IS NOT NULL THEN
      RAISE EXCEPTION '%', v_motivo_fecha USING ERRCODE = '22023';
    END IF;
  END IF;

  -- #1170: la rama del chofer es para los pedidos a los que llega SÓLO como
  -- chofer. es_transportista() da true por el rol extra (trampa 4): en un
  -- pedido propio rige la regla del vendedor, como para cualquier preventista.
  IF es_transportista() AND OLD.usuario_id IS DISTINCT FROM auth.uid() THEN
    SELECT string_agg(o.key, ', ' ORDER BY o.key) INTO v_bloqueadas
    FROM jsonb_each(to_jsonb(OLD)) o
    JOIN jsonb_each(to_jsonb(NEW)) n ON n.key = o.key
    WHERE o.value IS DISTINCT FROM n.value
      AND o.key NOT IN ('estado', 'fecha_entrega', 'updated_at');

    IF v_bloqueadas IS NOT NULL THEN
      RAISE EXCEPTION 'Un transportista solo puede confirmar la entrega. Columnas rechazadas: %',
        v_bloqueadas
        USING ERRCODE = '42501';
    END IF;

    IF NEW.estado IS DISTINCT FROM OLD.estado AND NEW.estado <> 'entregado' THEN
      RAISE EXCEPTION 'Un transportista solo puede marcar la entrega, no pasar el pedido a "%"',
        NEW.estado
        USING ERRCODE = '42501';
    END IF;

    RETURN NEW;
  END IF;

  -- #1155: 'fecha' (la del pedido, no la de entrega) sólo la cambian admin y
  -- encargado: la venta por vendedor y la comisión se atribuyen por ella
  -- (migs 241/318), y la vigencia de la promo en la edición también (#1137).
  SELECT string_agg(o.key, ', ' ORDER BY o.key) INTO v_bloqueadas
  FROM jsonb_each(to_jsonb(OLD)) o
  JOIN jsonb_each(to_jsonb(NEW)) n ON n.key = o.key
  WHERE o.value IS DISTINCT FROM n.value
    AND o.key IN (
      'total', 'total_neto', 'total_iva', 'total_real', 'cargo_envio', 'cargo_envio_estado', 'monto_pagado',
      'estado_pago', 'cliente_id', 'sucursal_id', 'usuario_id', 'creado_por',
      'preventista_id', 'tipo_factura', 'stock_descontado', 'offline_id',
      'fecha'
    );

  IF v_bloqueadas IS NOT NULL THEN
    RAISE EXCEPTION 'No tenes permiso para modificar estas columnas de pedidos: %',
      v_bloqueadas
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

COMMIT;
