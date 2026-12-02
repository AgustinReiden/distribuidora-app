-- =========================================================================
-- NNN · OLA 3 · COBRO EN EL REPARTO: EL SALDO DEL CLIENTE, LAS BOLETAS ANTERIORES, COBRAR DE MÁS Y
-- EL MARGEN DE REDONDEO (#1699; va con D1 de #1507 y #1710)
--
-- Se aplica en LF, sobre la 567. Ensayo: scripts/test-ola3-cobro-reparto.sql (sin esta migración
-- falla en A0; con ella, ENSAYO OK). Concurrencia: scripts/concurrencia/r1699-cobro-reparto.sh.
--
-- Lo que pidió el dueño (25/11, en el issue):
--   · El chofer ve el saldo del cliente (lo que debe y lo que tiene a favor) al cobrar.
--   · Cobra boletas anteriores del mismo cliente en la misma entrega (la «contraboleta»: la boleta
--     anterior es de $ 1.000, la de hoy de $ 500; el cliente paga $ 1.000 y se registra).
--   · Cobra de más: el pedido es de $ 500 y el cliente paga $ 700; los $ 200 le quedan a favor,
--     quedan registrados y el chofer los rinde.
--   · Margen de redondeo en la política comercial de cada sucursal, semilla $ 70: el cliente debe
--     $ 3.571 y paga $ 3.580; el chofer registra $ 3.580 y rinde $ 3.580, y al cliente no le queda
--     un saldo de $ 9. Una diferencia de hasta el margen no deja saldo ni a favor ni en contra.
--
-- Decisiones del dueño (02/12, en el PR #1749):
--   P1 · El redondeo vive en el cobro: pagos.redondeo (con signo) es lo que entró de más (+) o de menos
--        (−) respecto de lo que el pago cancela (monto). El saldo del cliente, monto_pagado y CC-A usan
--        monto; la caja de quien cobró es monto + redondeo (_rendicion_pagos). La rendición muestra el
--        detalle de los redondeos (qué cobros, de qué cliente y boleta, cuánto, y el total).
--   P2 · Sólo se redondea el efectivo (una transferencia se verifica por su monto, la 566).
--   P3 · El margen lo cambia sólo el admin, de $ 0 a $ 10.000; semilla $ 70. Es de vender.
--   P4 · El chofer cobra en el reparto si lleva HOY una boleta del cliente (en su recorrido del día
--        argentino) o se la entregó hoy; y entonces las boletas cobrables del cliente aunque sean de otro
--        reparto. La oficina, de cualquier cliente.
--   P5 · Lo de más paga por FIFO las otras boletas cobrables del cliente; el resto queda a favor, como
--        un pago a cuenta de la caja de quien cobró, que lo rinde.
--   P7 · El redondeo se aplica siempre que la diferencia entra en el margen.
--   PA · En el reparto se cobra una boleta entregada o una que se lleva hoy; una pendiente o en
--        preparación no, ni la alcanza lo de más (_aplicar_credito_pagos no mira el estado: no se usa).
--   PB · El redondeo es lo último: de más, sólo si no queda deuda cobrable; de menos, después de usar el
--        saldo a favor del cliente (el que no es de una nota de crédito).
--   PD · Un cobro con redondeo que deja su boleta (cancelación, desimputar, cambio de cliente) pasa a
--        valer lo que entró: monto + redondeo, y el redondeo a 0.
--   (P6 y P8 son de la pantalla.)
--
-- 1 · politicas_comerciales.margen_redondeo_cobro (numeric(12,2), default 70, CHECK 0 a 10.000:
--     el techo deja afuera el NaN) con su GRANT SELECT (columna de vender) y
--     actualizar_margen_redondeo_cobro(numeric), del admin.
-- 2 · pagos.redondeo (numeric(12,2), default 0) con cuatro CHECK: el rango (el techo deja afuera el
--     NaN), sólo efectivo, la plata (monto + redondeo) nunca negativa, y sólo en un cobro de boleta que
--     no es a cuenta (M1/M2: ningún pago suelto o a cuenta lo tiene, así que ningún FIFO parte un pago
--     con redondeo). trg_pagos_a_redondeo_al_soltar (PD) y trg_pagos_redondeo_solo_efectivo (B1).
-- 3 · _rendicion_pagos (por ancla): la plata de un pago vivo es monto + redondeo.
-- 4 · _cobro_reparto_lleva_hoy, _cobro_reparto_cobrable, _cobro_reparto_quien y cobro_reparto_cliente.
-- 5 · cobrar_en_reparto (wrapper idempotente, p_contenido) y cobrar_en_reparto_impl. Toma las boletas
--     abiertas del cliente FOR UPDATE por id antes de mirar cuánto falta, después sus rutas y sus
--     créditos (_credito_bloquea_rutas_y_creditos). Montos por _monto_de_cobro, formas por
--     _forma_pago_de_cobro (sólo dinerarias), a lo sumo una transferencia (M4); fecha nunca futura, otra
--     que hoy sólo el admin; quien cobró, _cobrador_de_cobro.
-- 6 · M3: desafectar_sobrepago_pedido guarda el redondeo que le saca al cobro que recorta.
-- 7 · M3: anular_salvedad lo repone con el cobro (sumado al vivo o como cobro nuevo).
-- 8 · P1: rendicion_pagos_confirmados.redondeo (la foto), _rendicion_tomar_foto lo llena,
--     _rendicion_redondeos y obtener_resumen_rendiciones devuelve «redondeos».
--
-- PREMISAS (md5 de prosrc, los de prod el 02/12, tras la 567): _rendicion_pagos, _rendicion_tomar_foto,
-- obtener_resumen_rendiciones, desafectar_sobrepago_pedido y anular_salvedad; que las columnas nuevas no
-- existan y que nada de lo nuevo exista.
--
-- LOCKS: ACCESS EXCLUSIVE breve sobre pagos, politicas_comerciales y rendicion_pagos_confirmados (ADD
-- COLUMN con default constante; los CHECK validan las filas que hay), con lock_timeout. Orden de
-- cobrar_en_reparto: las boletas por id, las rutas por id, los créditos sueltos por id, después las
-- escrituras (como registrar_pago_cliente_fifo_impl).
--
-- Revertir: DROP de las funciones y los triggers nuevos; _rendicion_pagos, _rendicion_tomar_foto,
-- desafectar_sobrepago_pedido y anular_salvedad a sus cuerpos de la premisa (están en el ledger);
-- obtener_resumen_rendiciones, DROP y CREATE con el cuerpo de la premisa; DROP COLUMN
-- rendicion_pagos_confirmados.redondeo, pagos.redondeo (antes, si hay pagos con redondeo, decidir qué
-- hacer con esa plata en las rendiciones abiertas) y politicas_comerciales.margen_redondeo_cobro.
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
    ('public._rendicion_pagos(bigint,date,date,bigint)', '45526dec979d205bdea5a7f4d0386126'),
    ('public._rendicion_tomar_foto(bigint)', 'fe41a530c07862c72ab6032a71d732b0'),
    ('public.obtener_resumen_rendiciones(date,date,uuid)', '1a75779e1e4d2cfd27ad04addb1cacc6'),
    ('public.desafectar_sobrepago_pedido(bigint)', '0937e56344974705dfe72ed9817879fc'),
    ('public.anular_salvedad(bigint,text,text)', '4bf0b8e99c4860b4846fa77bb7889f94')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.pagos'::regclass AND attname = 'redondeo')
     OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.politicas_comerciales'::regclass
                  AND attname = 'margen_redondeo_cobro')
     OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.rendicion_pagos_confirmados'::regclass
                  AND attname = 'redondeo') THEN
    RAISE EXCEPTION 'mig NNN · una columna nueva ya existe';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
               AND proname IN ('cobrar_en_reparto', 'cobrar_en_reparto_impl', 'cobro_reparto_cliente',
                               '_cobro_reparto_quien', '_cobro_reparto_lleva_hoy', '_cobro_reparto_cobrable',
                               'actualizar_margen_redondeo_cobro', 'pagos_redondeo_al_soltar',
                               'pagos_redondeo_solo_efectivo', '_rendicion_redondeos')) THEN
    RAISE EXCEPTION 'mig NNN · una función nueva ya existe';
  END IF;
  -- Lo que se usa tal cual.
  IF to_regprocedure('public._cobrador_de_cobro(uuid,bigint,uuid)') IS NULL
     OR to_regprocedure('public._credito_bloquea_rutas_y_creditos(bigint[],bigint,bigint,bigint)') IS NULL
     OR to_regprocedure('public._aplicar_credito_pagos(bigint,bigint,bigint[])') IS NULL
     OR to_regprocedure('public.pago_solicitud_abrir(uuid,text,jsonb)') IS NULL
     OR to_regprocedure('public.pago_solicitud_cerrar(uuid,jsonb)') IS NULL
     OR NOT public.es_forma_pago('efectivo') THEN
    RAISE EXCEPTION 'mig NNN · falta algo de lo que se usa (T4, el FIFO, la idempotencia)';
  END IF;
END
$premisas$;

LOCK TABLE public.pagos, public.politicas_comerciales, public.rendicion_pagos_confirmados IN ACCESS EXCLUSIVE MODE;

-- Parche por ancla: cada ancla tiene que aparecer exactamente una vez.
CREATE FUNCTION pg_temp.parche(p_def text, p_viejo text, p_nuevo text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n int := (length(p_def) - length(replace(p_def, p_viejo, ''))) / length(p_viejo);
BEGIN
  IF n <> 1 THEN
    RAISE EXCEPTION 'mig NNN · un ancla aparece % veces (esperaba 1): %', n, left(p_viejo, 100);
  END IF;
  RETURN replace(p_def, p_viejo, p_nuevo);
END
$f$;

-- -------------------------------------------------------------------------
-- 1 · El margen de redondeo, en la política comercial de cada sucursal
-- -------------------------------------------------------------------------
ALTER TABLE public.politicas_comerciales
  ADD COLUMN margen_redondeo_cobro numeric(12,2) NOT NULL DEFAULT 70,
  -- El techo deja afuera el NaN ('NaN' es mayor que todo número).
  ADD CONSTRAINT politicas_margen_redondeo_cobro_rango
    CHECK (margen_redondeo_cobro >= 0 AND margen_redondeo_cobro <= 10000);

COMMENT ON COLUMN public.politicas_comerciales.margen_redondeo_cobro IS
  '#1699: diferencia en $ entre lo cobrado en efectivo y lo que se debe que no deja saldo ni a favor ni en contra (pagos.redondeo). 0 = sin redondeo. Lo cambia sólo el admin (actualizar_margen_redondeo_cobro).';

-- De vender: el chofer lo lee para mostrar qué va a pasar con el cobro. La lista entera, como
-- POLITICA_COLUMNAS_PARA_VENDER más sucursal_id (lo compara src/hooks/queries/politicaColumnas.test.ts
-- con el último GRANT de migrations/); las que ya estaban no cambian.
GRANT SELECT (sucursal_id, monto_minimo_pedido, modo_minimo_pedido, monto_envio_gratis, cargo_envio_pedido,
              dias_alerta_vencimiento, dias_critico_vencimiento, mostrar_sin_stock, dias_atras_fecha_pedido,
              multiplo_redondeo_precio, margen_redondeo_cobro)
  ON public.politicas_comerciales TO authenticated;

CREATE FUNCTION public.actualizar_margen_redondeo_cobro(p_margen numeric)
RETURNS numeric
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $f$
DECLARE
  v_sucursal bigint := public.current_sucursal_id();
  v_margen   numeric;
BEGIN
  IF v_sucursal IS NULL THEN
    RAISE EXCEPTION 'No se pudo determinar la sucursal activa';
  END IF;
  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Sólo un admin puede cambiar el margen de redondeo del cobro' USING ERRCODE = '42501';
  END IF;
  -- 'NaN' pasa toda guarda de piso: se lo nombra.
  IF p_margen IS NULL OR p_margen = 'NaN'::numeric OR p_margen < 0 OR p_margen > 10000 THEN
    RAISE EXCEPTION 'El margen de redondeo va de $ 0 a $ 10.000' USING ERRCODE = '22023';
  END IF;
  v_margen := round(p_margen, 2);
  INSERT INTO public.politicas_comerciales (sucursal_id, margen_redondeo_cobro, actualizado_por, actualizado_en)
  VALUES (v_sucursal, v_margen, auth.uid(), now())
  ON CONFLICT (sucursal_id) DO UPDATE
    SET margen_redondeo_cobro = EXCLUDED.margen_redondeo_cobro,
        actualizado_por       = EXCLUDED.actualizado_por,
        actualizado_en        = EXCLUDED.actualizado_en;
  RETURN v_margen;
END
$f$;
REVOKE ALL ON FUNCTION public.actualizar_margen_redondeo_cobro(numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.actualizar_margen_redondeo_cobro(numeric) TO authenticated;

-- -------------------------------------------------------------------------
-- 2 · pagos.redondeo: la plata que entró de más (+) o de menos (−) respecto del monto
-- -------------------------------------------------------------------------
ALTER TABLE public.pagos
  ADD COLUMN redondeo numeric(12,2) NOT NULL DEFAULT 0,
  -- El techo deja afuera el NaN.
  ADD CONSTRAINT pagos_redondeo_rango CHECK (redondeo >= -10000 AND redondeo <= 10000),
  -- P2 (dueño 02/12): sólo el efectivo se redondea (una transferencia se verifica por su monto, la 566).
  ADD CONSTRAINT pagos_redondeo_solo_efectivo CHECK (redondeo = 0 OR forma_pago = 'efectivo'),
  -- La plata de un cobro nunca es negativa.
  ADD CONSTRAINT pagos_redondeo_plata_no_negativa CHECK (monto + redondeo >= 0),
  -- M1/M2 (revisión): el redondeo es de un cobro de boleta. Un pago suelto (saldo a favor) o a cuenta
  -- nunca lo tiene: así ningún FIFO ni ningún pedazo parte un pago con redondeo.
  ADD CONSTRAINT pagos_redondeo_en_cobro CHECK (redondeo = 0 OR (pedido_id IS NOT NULL AND NOT a_cuenta));

COMMENT ON COLUMN public.pagos.redondeo IS
  '#1699: lo que entró de más (+) o de menos (−) respecto de lo que el pago cancela (monto), dentro del margen de redondeo. El saldo del cliente usa monto; la caja de quien cobró, monto + redondeo (_rendicion_pagos). Lo escribe cobrar_en_reparto_impl; desafectar_sobrepago_pedido y anular_salvedad lo recortan y lo reponen; trg_pagos_redondeo_al_soltar lo pasa al monto cuando el cobro deja la boleta.';

-- M1 (decisión del dueño 02/12, PD): un cobro con redondeo que deja su boleta (cancelación,
-- desimputar_pago, cambio de cliente, cualquier cambio de pedido_id) pasa a valer lo que entró:
-- monto + redondeo, y el redondeo vuelve a 0. Así el saldo a favor es la plata que se cobró y la caja
-- no se mueve. Un cobro que quedó con plata 0 (una baja de total se lo llevó entero) no se suelta.
CREATE FUNCTION public.pagos_redondeo_al_soltar()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $f$
BEGIN
  IF NEW.monto + NEW.redondeo <= 0 THEN
    RAISE EXCEPTION 'Este cobro tiene redondeo y quedó en $ 0: no se puede mover a otra boleta ni dejar a favor. Anulalo.'
      USING ERRCODE = '22023';
  END IF;
  NEW.monto := NEW.monto + NEW.redondeo;
  NEW.redondeo := 0;
  RETURN NEW;
END
$f$;
REVOKE ALL ON FUNCTION public.pagos_redondeo_al_soltar() FROM PUBLIC, anon, authenticated;

-- Va primero entre los BEFORE (orden alfabético): los demás ya ven el monto que entró.
CREATE TRIGGER trg_pagos_a_redondeo_al_soltar
  BEFORE UPDATE OF pedido_id ON public.pagos
  FOR EACH ROW
  WHEN (NEW.redondeo <> 0 AND OLD.pedido_id IS DISTINCT FROM NEW.pedido_id)
  EXECUTE FUNCTION public.pagos_redondeo_al_soltar();

-- B1 (revisión): corregir a otra forma un cobro en efectivo con redondeo (actualizar_forma_pago_pago,
-- corregir_cobro_rendicion o cualquier otro camino) se rechaza con el motivo, en vez del 23514 del
-- CHECK pagos_redondeo_solo_efectivo.
CREATE FUNCTION public.pagos_redondeo_solo_efectivo()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $f$
BEGIN
  RAISE EXCEPTION 'Este cobro tiene redondeo: cancela $ % pero entraron $ % en efectivo. No se puede pasar a %: anulalo y cargalo de nuevo con la forma correcta.',
    to_char(NEW.monto, 'FM999999990.00'), to_char(NEW.monto + NEW.redondeo, 'FM999999990.00'), NEW.forma_pago
    USING ERRCODE = '22023';
END
$f$;
REVOKE ALL ON FUNCTION public.pagos_redondeo_solo_efectivo() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_pagos_redondeo_solo_efectivo
  BEFORE UPDATE OF forma_pago ON public.pagos
  FOR EACH ROW
  WHEN (NEW.redondeo <> 0 AND NEW.forma_pago IS DISTINCT FROM 'efectivo')
  EXECUTE FUNCTION public.pagos_redondeo_solo_efectivo();

-- -------------------------------------------------------------------------
-- 3 · _rendicion_pagos: la plata de un pago vivo es monto + redondeo
-- -------------------------------------------------------------------------
DO $rp$
DECLARE
  v text := pg_get_functiondef('public._rendicion_pagos(bigint,date,date,bigint)'::regprocedure);
  v_viejo text := $o$         pg.monto, pg.forma_pago::text, pg.referencia::text, pg.notas,$o$;
  v_n int;
BEGIN
  v_n := (length(v) - length(replace(v, v_viejo, ''))) / length(v_viejo);
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'mig NNN · el ancla de _rendicion_pagos aparece % veces (esperaba 1)', v_n;
  END IF;
  v := replace(v, v_viejo,
    $n$         -- #1699: la plata que entró en la caja de quien cobró, con el redondeo (pagos.redondeo).
         pg.monto + pg.redondeo, pg.forma_pago::text, pg.referencia::text, pg.notas,$n$);
  EXECUTE v;
END
$rp$;

-- -------------------------------------------------------------------------
-- 4 · Qué boletas se cobran en el reparto, quién cobra, y el saldo del cliente
-- -------------------------------------------------------------------------
-- P4 (dueño 02/12, con el arreglo de la revisión): la boleta está en el recorrido de HOY (día
-- argentino) de quien llama; para la oficina, en el recorrido de hoy de cualquiera (salió hoy). Una
-- boleta asignada de hace semanas no cuenta.
CREATE FUNCTION public._cobro_reparto_lleva_hoy(p_pedido_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $f$
  SELECT EXISTS (
    SELECT 1
      FROM public.recorrido_pedidos rp
      JOIN public.recorridos r ON r.id = rp.recorrido_id
     WHERE rp.pedido_id = p_pedido_id
       AND (r.transportista_id = auth.uid() OR public.es_encargado_o_admin())
       AND r.fecha = public._tablero_hoy()
       AND r.estado <> 'cancelado');
$f$;
REVOKE ALL ON FUNCTION public._cobro_reparto_lleva_hoy(bigint) FROM PUBLIC, anon, authenticated;

-- PA (dueño 02/12): en el reparto se cobra una boleta entregada, o una asignada que el que cobra lleva
-- hoy. Una pendiente o en preparación (no salió) no se cobra ahí, ni la alcanza lo de más.
CREATE FUNCTION public._cobro_reparto_cobrable(p_pedido_id bigint, p_estado text)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $f$
  SELECT p_estado = 'entregado'
      OR (p_estado = 'asignado' AND public._cobro_reparto_lleva_hoy(p_pedido_id));
$f$;
REVOKE ALL ON FUNCTION public._cobro_reparto_cobrable(bigint, text) FROM PUBLIC, anon, authenticated;

-- 'oficina' (admin o encargado activo), 'chofer' (lleva hoy una boleta del cliente en su recorrido, o
-- se la entregó hoy) o NULL. Sólo la llaman las DEFINER de abajo.
CREATE FUNCTION public._cobro_reparto_quien(p_cliente_id bigint, p_sucursal_id bigint)
RETURNS text
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $f$
  SELECT CASE
    WHEN public.es_encargado_o_admin() THEN 'oficina'
    WHEN public.es_transportista() AND EXISTS (
           SELECT 1 FROM public.pedidos pd
            WHERE pd.cliente_id = p_cliente_id
              AND pd.sucursal_id = p_sucursal_id
              AND ((pd.estado = 'asignado' AND public._cobro_reparto_lleva_hoy(pd.id))
                   OR (pd.estado = 'entregado' AND pd.transportista_id = auth.uid()
                       AND (pd.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                           = public._tablero_hoy())))
      THEN 'chofer'
  END;
$f$;
REVOKE ALL ON FUNCTION public._cobro_reparto_quien(bigint, bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.cobro_reparto_cliente(p_cliente_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $f$
DECLARE
  v_sucursal_id bigint := public.current_sucursal_id();
BEGIN
  IF v_sucursal_id IS NULL OR auth.uid() IS NULL THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  IF NOT (public.es_transportista() OR public.es_encargado_o_admin()) THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM clientes WHERE id = p_cliente_id AND sucursal_id = v_sucursal_id) THEN
    RAISE EXCEPTION 'Cliente no encontrado' USING ERRCODE = 'P0002';
  END IF;
  IF public._cobro_reparto_quien(p_cliente_id, v_sucursal_id) IS NULL THEN
    RAISE EXCEPTION 'Sólo cobra en el reparto el chofer que lleva hoy una boleta de este cliente, o la oficina'
      USING ERRCODE = '42501';
  END IF;

  RETURN jsonb_build_object(
    'cliente_id', p_cliente_id,
    'margen_redondeo', COALESCE((SELECT pc.margen_redondeo_cobro FROM politicas_comerciales pc
                                  WHERE pc.sucursal_id = v_sucursal_id), 70),
    -- Lo que debe: lo que les falta a sus boletas abiertas (CC-A, sin el saldo a favor), y de eso lo
    -- que no se cobra en el reparto (PA: no salió).
    'debe', COALESCE((SELECT sum(p.total - COALESCE(p.monto_pagado, 0)) FROM pedidos p
                       WHERE p.cliente_id = p_cliente_id AND p.sucursal_id = v_sucursal_id
                         AND p.estado NOT IN ('cancelado', 'anulado')
                         AND p.total > COALESCE(p.monto_pagado, 0)), 0),
    'debe_no_cobrable', COALESCE((SELECT sum(p.total - COALESCE(p.monto_pagado, 0)) FROM pedidos p
                       WHERE p.cliente_id = p_cliente_id AND p.sucursal_id = v_sucursal_id
                         AND p.estado NOT IN ('cancelado', 'anulado')
                         AND p.total > COALESCE(p.monto_pagado, 0)
                         AND NOT public._cobro_reparto_cobrable(p.id, p.estado)), 0),
    -- Lo que tiene a favor (los pagos sueltos), y de eso lo que el cobro puede usar antes de redondear
    -- de menos (PB): el que no es crédito de una nota de crédito.
    'a_favor', COALESCE((SELECT sum(pg.monto) FROM pagos pg
                          WHERE pg.cliente_id = p_cliente_id AND pg.sucursal_id = v_sucursal_id
                            AND pg.pedido_id IS NULL), 0),
    'a_favor_usable', COALESCE((SELECT sum(pg.monto) FROM pagos pg
                          WHERE pg.cliente_id = p_cliente_id AND pg.sucursal_id = v_sucursal_id
                            AND pg.pedido_id IS NULL AND pg.nota_credito_id IS NULL), 0),
    -- Las boletas que se cobran en el reparto (PA), de la más vieja a la más nueva.
    'boletas', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', p.id, 'fecha', p.fecha, 'estado', p.estado, 'total', p.total,
               'pagado', COALESCE(p.monto_pagado, 0),
               'falta', p.total - COALESCE(p.monto_pagado, 0),
               'del_que_cobra', EXISTS (SELECT 1 FROM recorrido_pedidos rp JOIN recorridos r ON r.id = rp.recorrido_id
                                         WHERE rp.pedido_id = p.id AND r.transportista_id = auth.uid()
                                           AND r.fecha = public._tablero_hoy() AND r.estado <> 'cancelado'))
             ORDER BY p.fecha, p.id)
        FROM pedidos p
       WHERE p.cliente_id = p_cliente_id AND p.sucursal_id = v_sucursal_id
         AND p.estado NOT IN ('cancelado', 'anulado')
         AND p.tipo_factura IS DISTINCT FROM 'VB'
         AND p.total > COALESCE(p.monto_pagado, 0)
         AND public._cobro_reparto_cobrable(p.id, p.estado)), '[]'::jsonb)
  );
END
$f$;
REVOKE ALL ON FUNCTION public.cobro_reparto_cliente(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cobro_reparto_cliente(bigint) TO authenticated;

-- -------------------------------------------------------------------------
-- 5 · El cobro en el reparto
-- -------------------------------------------------------------------------
-- El orden (decisiones del dueño del 02/12): la plata paga las boletas elegidas (las formas que no son
-- efectivo primero, el efectivo al final; las boletas por fecha), lo de más paga las otras cobrables del
-- cliente por fecha (P5), y el redondeo es lo último (PB): de más, sólo si no queda deuda cobrable; de
-- menos, después de usar el saldo a favor del cliente. Siempre que entre en el margen (P7).
CREATE FUNCTION public.cobrar_en_reparto_impl(
  p_cliente_id  bigint,
  p_pedido_ids  bigint[],
  p_metodos     jsonb,
  p_fecha       date,
  p_notas       text DEFAULT NULL,
  p_referencia  text DEFAULT NULL,
  p_cobrado_por uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $f$
DECLARE
  v_sucursal_id bigint := public.current_sucursal_id();
  v_usuario     uuid   := auth.uid();
  v_hoy         date   := public._tablero_hoy();
  v_ids         bigint[];
  v_tomadas     bigint[];
  v_m           record;
  v_monto       numeric;
  v_forma       text;
  m_forma       text[] := '{}';
  m_monto       numeric[] := '{}';
  v_cobrado     numeric := 0;
  v_b           record;
  -- Las boletas a pagar: primero las elegidas, después las otras cobrables (P5), cada grupo por fecha.
  b_id          bigint[] := '{}';
  b_falta       numeric[] := '{}';
  b_resta       numeric[] := '{}';
  b_elegida     boolean[] := '{}';
  v_n_eleg      int := 0;
  v_debe        numeric := 0;
  p_b           bigint[] := '{}';
  p_forma       text[] := '{}';
  p_monto       numeric[] := '{}';
  p_red         numeric[] := '{}';
  x_forma       text[] := '{}';
  x_monto       numeric[] := '{}';
  i             int;
  j             int;
  k             int;
  v_resta_m     numeric;
  v_toma        numeric;
  v_corto       numeric := 0;
  v_sobra       numeric := 0;
  v_margen      numeric;
  v_redondeo    numeric := 0;
  v_credito_disp numeric;
  v_usar        numeric := 0;
  v_resto       numeric;
  r2            numeric[];
  v_se_puede    boolean;
  v_cr          record;
  v_b2          record;
  v_rest_b      numeric;
  v_ap          numeric;
  v_credito     numeric := 0;
  v_choferes    uuid[];
  v_cobrador    uuid;
  v_pago_id     bigint;
  v_pago_ids    bigint[] := '{}';
  v_notas       text := NULLIF(trim(p_notas), '');
  v_referencia  text := NULLIF(trim(p_referencia), '');
BEGIN
  IF v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'No hay sucursal activa' USING ERRCODE = '42501';
  END IF;
  IF v_usuario IS NULL THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  IF p_cliente_id IS NULL THEN
    RAISE EXCEPTION 'Falta el cliente' USING ERRCODE = '22023';
  END IF;

  -- Las formas: cada monto por _monto_de_cobro (el NaN, el centavo) y cada forma por
  -- _forma_pago_de_cobro, sólo dinerarias (un adelanto de sueldo no se cobra en el reparto).
  IF p_metodos IS NULL OR jsonb_typeof(p_metodos) <> 'array' OR jsonb_array_length(p_metodos) = 0 THEN
    RAISE EXCEPTION 'Debe enviar al menos una forma de pago' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_metodos) > 10 THEN
    RAISE EXCEPTION 'Son muchas formas de pago para un cobro (hasta 10)' USING ERRCODE = '22023';
  END IF;
  FOR v_m IN
    SELECT t.m, t.i FROM jsonb_array_elements(p_metodos) WITH ORDINALITY AS t(m, i)
     -- El efectivo al final: lo que sobra es efectivo y el redondeo va sobre él.
     ORDER BY (trim(t.m->>'forma_pago') = 'efectivo'), t.i
  LOOP
    IF jsonb_typeof(v_m.m) <> 'object' THEN
      RAISE EXCEPTION 'Cada forma de pago es un objeto con monto y forma_pago' USING ERRCODE = '22023';
    END IF;
    v_monto := public._monto_de_cobro(NULLIF(v_m.m->>'monto', '')::numeric);
    IF v_monto IS NULL OR v_monto <= 0 THEN
      RAISE EXCEPTION 'Cada forma de pago debe tener un monto mayor a 0' USING ERRCODE = '22023';
    END IF;
    v_forma := public._forma_pago_de_cobro(v_m.m->>'forma_pago', true);
    m_forma := m_forma || v_forma;
    m_monto := m_monto || v_monto;
    v_cobrado := v_cobrado + v_monto;
  END LOOP;
  -- M4 (revisión): a lo sumo una transferencia por cobro. La 566 junta en UNA transferencia a
  -- verificar los pagos por transferencia de la misma transacción, cliente, quien cobró, fecha y
  -- referencia; dos transferencias repartidas entre varias boletas se mezclarían (tres boletas de
  -- $ 1.000 pagadas con dos de $ 1.500 quedaban en una de $ 2.500 y otra de $ 500).
  IF (SELECT count(*) FROM unnest(m_forma) f WHERE f = 'transferencia') > 1 THEN
    RAISE EXCEPTION 'Una sola transferencia por cobro: si el cliente hizo dos, cargá la segunda en otro cobro'
      USING ERRCODE = '22023';
  END IF;

  IF p_fecha IS NULL THEN
    RAISE EXCEPTION 'La fecha del pago es obligatoria' USING ERRCODE = '22023';
  END IF;
  IF p_fecha > v_hoy THEN
    RAISE EXCEPTION 'La fecha del pago (%) no puede ser futura', to_char(p_fecha, 'DD/MM/YYYY')
      USING ERRCODE = '22023';
  END IF;
  IF p_fecha <> v_hoy AND NOT public.es_admin() THEN
    RAISE EXCEPTION 'Solo un admin puede registrar un pago con otra fecha que hoy' USING ERRCODE = '42501';
  END IF;

  IF p_pedido_ids IS NULL OR cardinality(p_pedido_ids) = 0 THEN
    RAISE EXCEPTION 'Elegí al menos una boleta para cobrar' USING ERRCODE = '22023';
  END IF;
  IF array_position(p_pedido_ids, NULL) IS NOT NULL THEN
    RAISE EXCEPTION 'Una boleta sin número' USING ERRCODE = '22023';
  END IF;
  v_ids := ARRAY(SELECT DISTINCT x FROM unnest(p_pedido_ids) x ORDER BY x);
  IF cardinality(v_ids) > 50 THEN
    RAISE EXCEPTION 'Son muchas boletas para un cobro (hasta 50)' USING ERRCODE = '22023';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM clientes WHERE id = p_cliente_id AND sucursal_id = v_sucursal_id) THEN
    RAISE EXCEPTION 'Cliente no encontrado' USING ERRCODE = 'P0002';
  END IF;
  -- P4: el chofer que lleva hoy una boleta del cliente, o la oficina.
  IF public._cobro_reparto_quien(p_cliente_id, v_sucursal_id) IS NULL THEN
    RAISE EXCEPTION 'Sólo cobra en el reparto el chofer que lleva hoy una boleta de este cliente, o la oficina'
      USING ERRCODE = '42501';
  END IF;

  -- El orden global antes de mirar cuánto falta (como registrar_pago_cliente_fifo_impl): las
  -- elegidas y todas las boletas abiertas del cliente, por id (lo de más las puede pagar: toma de
  -- más, nunca de menos); después sus rutas y los créditos sueltos del cliente (PB: el saldo a favor
  -- que se usa antes de redondear de menos). B6 (revisión): sólo las del cliente; una elegida de otro
  -- cliente se rechaza abajo sin esperar a quien la tenga tomada.
  v_tomadas := ARRAY(
    SELECT id FROM pedidos
     WHERE sucursal_id = v_sucursal_id
       AND cliente_id = p_cliente_id
       AND (id = ANY (v_ids)
            OR (COALESCE(estado, '') NOT IN ('cancelado', 'anulado')
                AND total > COALESCE(monto_pagado, 0)))
     ORDER BY id
       FOR UPDATE);
  PERFORM public._credito_bloquea_rutas_y_creditos(v_tomadas, p_cliente_id, v_sucursal_id, NULL);

  -- Las elegidas, ya tomadas, por fecha e id: lo que falta se mira ahora.
  FOR v_b IN
    SELECT id, cliente_id, total, COALESCE(monto_pagado, 0) AS pagado, estado, tipo_factura, transportista_id
      FROM pedidos
     WHERE id = ANY (v_ids) AND sucursal_id = v_sucursal_id
     ORDER BY fecha, id
  LOOP
    IF v_b.cliente_id IS DISTINCT FROM p_cliente_id THEN
      RAISE EXCEPTION 'La boleta #% no es de este cliente', v_b.id USING ERRCODE = '22023';
    END IF;
    IF v_b.estado IN ('cancelado', 'anulado') THEN
      RAISE EXCEPTION 'El pedido #% está %: no admite pagos', v_b.id, v_b.estado USING ERRCODE = '22023';
    END IF;
    IF v_b.tipo_factura = 'VB' THEN
      RAISE EXCEPTION 'El pedido #% es un vale blanco (consumo interno): no admite pagos', v_b.id
        USING ERRCODE = '22023';
    END IF;
    IF v_b.total - v_b.pagado <= 0 THEN
      RAISE EXCEPTION 'La boleta #% ya está paga', v_b.id USING ERRCODE = '22023';
    END IF;
    -- PA: en el reparto, una entregada o una que se lleva hoy.
    IF NOT public._cobro_reparto_cobrable(v_b.id, v_b.estado) THEN
      RAISE EXCEPTION 'La boleta #% no se cobra en el reparto: todavía no salió', v_b.id USING ERRCODE = '22023';
    END IF;
    b_id      := b_id || v_b.id;
    b_falta   := b_falta || (v_b.total - v_b.pagado);
    b_resta   := b_resta || (v_b.total - v_b.pagado);
    b_elegida := b_elegida || true;
    v_debe    := v_debe + (v_b.total - v_b.pagado);
    IF v_b.transportista_id IS NOT NULL AND NOT (v_b.transportista_id = ANY (COALESCE(v_choferes, '{}'))) THEN
      v_choferes := COALESCE(v_choferes, '{}') || v_b.transportista_id;
    END IF;
  END LOOP;
  IF cardinality(b_id) <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'Boleta no encontrada' USING ERRCODE = 'P0002';
  END IF;
  v_n_eleg := cardinality(b_id);

  -- P5: las otras boletas cobrables del cliente, por fecha, para lo de más.
  FOR v_b IN
    SELECT id, total - COALESCE(monto_pagado, 0) AS falta
      FROM pedidos
     WHERE cliente_id = p_cliente_id AND sucursal_id = v_sucursal_id
       AND id <> ALL (b_id)
       AND estado NOT IN ('cancelado', 'anulado')
       AND tipo_factura IS DISTINCT FROM 'VB'
       AND total > COALESCE(monto_pagado, 0)
       AND public._cobro_reparto_cobrable(id, estado)
     ORDER BY fecha, id
  LOOP
    b_id      := b_id || v_b.id;
    b_falta   := b_falta || v_b.falta;
    b_resta   := b_resta || v_b.falta;
    b_elegida := b_elegida || false;
  END LOOP;

  -- T4 (D1 de #1507): de qué caja es el cobro. El chofer, la suya; el admin elige; el encargado,
  -- la suya o la del chofer de las boletas (si son de uno solo).
  v_cobrador := public._cobrador_de_cobro(p_cobrado_por, v_sucursal_id,
                  CASE WHEN cardinality(v_choferes) = 1 THEN v_choferes[1] END);

  -- El reparto: cada forma, en su orden, a las boletas (las elegidas y después las otras).
  i := 1;
  FOR j IN 1 .. cardinality(m_forma) LOOP
    v_resta_m := m_monto[j];
    WHILE v_resta_m > 0 AND i <= cardinality(b_id) LOOP
      v_toma := LEAST(v_resta_m, b_resta[i]);
      p_b     := p_b || b_id[i];
      p_forma := p_forma || m_forma[j];
      p_monto := p_monto || v_toma;
      p_red   := p_red || 0::numeric;
      v_resta_m  := v_resta_m - v_toma;
      b_resta[i] := b_resta[i] - v_toma;
      IF b_resta[i] <= 0 THEN
        i := i + 1;
      END IF;
    END LOOP;
    IF v_resta_m > 0 THEN
      x_forma := x_forma || m_forma[j];
      x_monto := x_monto || v_resta_m;
      v_sobra := v_sobra + v_resta_m;
    END IF;
  END LOOP;
  FOR i IN 1 .. v_n_eleg LOOP
    v_corto := v_corto + b_resta[i];
  END LOOP;

  v_margen := COALESCE((SELECT pc.margen_redondeo_cobro FROM politicas_comerciales pc
                         WHERE pc.sucursal_id = v_sucursal_id), 70);

  IF v_sobra > 0 THEN
    -- PB, de más: si sobra, todas las cobrables quedaron pagas (lo de más las pagó). Dentro del
    -- margen, en efectivo, y con un pago en efectivo: redondeo sobre el último pago en efectivo.
    k := NULL;
    FOR j IN 1 .. cardinality(p_b) LOOP
      IF p_forma[j] = 'efectivo' THEN k := j; END IF;
    END LOOP;
    IF v_sobra <= v_margen AND k IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM unnest(x_forma) f WHERE f <> 'efectivo') THEN
      p_red[k] := p_red[k] + v_sobra;
      v_redondeo := v_sobra;
      x_forma := '{}';
      x_monto := '{}';
      v_sobra := 0;
    END IF;
  ELSIF v_corto > 0 THEN
    -- PB, de menos: primero el saldo a favor del cliente (el que no es de una nota de crédito), y
    -- después el redondeo de lo que falte, si entra en el margen y cada boleta que queda debiendo
    -- tiene un pago en efectivo de este cobro (el redondeo va sobre él). Si no se puede cerrar todo,
    -- no se usa el saldo ni se redondea: quedan debiendo.
    v_credito_disp := COALESCE((SELECT sum(monto) FROM pagos
                                 WHERE cliente_id = p_cliente_id AND sucursal_id = v_sucursal_id
                                   AND pedido_id IS NULL AND nota_credito_id IS NULL), 0);
    v_usar := LEAST(v_credito_disp, v_corto);
    r2 := b_resta[1:v_n_eleg];
    v_resto := v_usar;
    FOR i IN 1 .. v_n_eleg LOOP
      v_toma := LEAST(r2[i], v_resto);
      r2[i] := r2[i] - v_toma;
      v_resto := v_resto - v_toma;
    END LOOP;
    v_resto := v_corto - v_usar;
    v_se_puede := v_resto = 0;
    IF NOT v_se_puede AND v_resto <= v_margen THEN
      v_se_puede := true;
      FOR i IN 1 .. v_n_eleg LOOP
        IF r2[i] > 0 THEN
          k := NULL;
          FOR j IN 1 .. cardinality(p_b) LOOP
            IF p_b[j] = b_id[i] AND p_forma[j] = 'efectivo' THEN k := j; END IF;
          END LOOP;
          IF k IS NULL THEN v_se_puede := false; END IF;
        END IF;
      END LOOP;
    END IF;
    IF v_se_puede THEN
      IF v_resto > 0 THEN
        FOR i IN 1 .. v_n_eleg LOOP
          IF r2[i] > 0 THEN
            k := NULL;
            FOR j IN 1 .. cardinality(p_b) LOOP
              IF p_b[j] = b_id[i] AND p_forma[j] = 'efectivo' THEN k := j; END IF;
            END LOOP;
            p_monto[k] := p_monto[k] + r2[i];
            p_red[k]   := p_red[k] - r2[i];
          END IF;
        END LOOP;
        v_redondeo := -v_resto;
      END IF;
    ELSE
      v_usar := 0;
    END IF;
  END IF;

  -- Los pagos sobre las boletas, de la caja de quien cobró.
  FOR j IN 1 .. cardinality(p_b) LOOP
    INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, referencia, notas,
                       usuario_id, sucursal_id, cobrado_por, redondeo)
    VALUES (p_cliente_id, p_b[j], p_monto[j], p_forma[j], p_fecha, v_referencia, v_notas,
            v_usuario, v_sucursal_id, v_cobrador, p_red[j])
    RETURNING id INTO v_pago_id;
    v_pago_ids := v_pago_ids || v_pago_id;
  END LOOP;

  -- PB: el saldo a favor, a las elegidas que quedaron debiendo, por fecha (los créditos por fecha e
  -- id, como _aplicar_credito_pagos: el pago entero o un pedazo con su raíz y su padre).
  IF v_usar > 0 THEN
    PERFORM set_config('app.reimputacion_pagos', 'on', true);
    FOR v_b2 IN
      SELECT id, total - COALESCE(monto_pagado, 0) AS falta
        FROM pedidos WHERE id = ANY (b_id[1:v_n_eleg]) ORDER BY fecha, id
    LOOP
      v_rest_b := v_b2.falta;
      WHILE v_rest_b > 0.005 AND v_usar > 0.005 LOOP
        SELECT id, monto INTO v_cr
          FROM pagos
         WHERE cliente_id = p_cliente_id AND sucursal_id = v_sucursal_id
           AND pedido_id IS NULL AND nota_credito_id IS NULL
         ORDER BY fecha, id
         LIMIT 1
           FOR UPDATE;
        EXIT WHEN NOT FOUND;
        v_ap := LEAST(v_cr.monto, v_rest_b, v_usar);
        IF v_ap >= v_cr.monto - 0.005 THEN
          UPDATE pagos
             SET pedido_id = v_b2.id,
                 a_cuenta = true,
                 notas = NULLIF(trim(public._notas_sin_saldo_a_favor(notas)), '')
           WHERE id = v_cr.id;
        ELSE
          UPDATE pagos SET monto = monto - v_ap WHERE id = v_cr.id;
          INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, referencia, notas, usuario_id,
                             sucursal_id, nota_credito_id, pago_origen_id, pago_padre_id)
          SELECT cliente_id, v_b2.id, v_ap, forma_pago, fecha, referencia,
                 NULLIF(trim(public._notas_sin_saldo_a_favor(notas)), ''),
                 usuario_id, sucursal_id, nota_credito_id, COALESCE(pago_origen_id, id), id
            FROM pagos WHERE id = v_cr.id;
        END IF;
        v_rest_b  := v_rest_b - v_ap;
        v_usar    := v_usar - v_ap;
        v_credito := v_credito + v_ap;
      END LOOP;
    END LOOP;
    PERFORM set_config('app.reimputacion_pagos', 'off', true);
  END IF;

  -- P5: lo que sobra queda a favor del cliente, como un pago a cuenta de la caja de quien cobró.
  -- PA: no paga por FIFO las boletas que no salieron (_aplicar_credito_pagos no mira el estado).
  FOR j IN 1 .. cardinality(x_forma) LOOP
    INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, referencia, notas,
                       usuario_id, sucursal_id, a_cuenta, cobrado_por)
    VALUES (p_cliente_id, NULL, x_monto[j], x_forma[j], p_fecha, v_referencia,
            COALESCE(v_notas || ' ', '') || '[saldo a favor]',
            v_usuario, v_sucursal_id, true, v_cobrador)
    RETURNING id INTO v_pago_id;
    v_pago_ids := v_pago_ids || v_pago_id;
  END LOOP;

  RETURN jsonb_build_object(
    'success',        true,
    'cliente_id',     p_cliente_id,
    'cobrado',        v_cobrado,
    'debe',           v_debe,
    'redondeo',       v_redondeo,
    'credito_usado',  v_credito,
    'a_favor',        v_sobra,
    'cobrado_por',    v_cobrador,
    'pago_ids',       to_jsonb(v_pago_ids),
    -- Lo que canceló cada boleta elegida (con el redondeo, sin el saldo a favor) y lo que le queda.
    'boletas', (
      SELECT jsonb_agg(jsonb_build_object(
               'pedido_id', b.id,
               'falta_antes', b.falta,
               'cancelado', COALESCE((SELECT sum(pm) FROM unnest(p_b, p_monto) AS u(pb, pm) WHERE u.pb = b.id), 0),
               'queda', (SELECT pd.total - COALESCE(pd.monto_pagado, 0) FROM pedidos pd WHERE pd.id = b.id))
             ORDER BY b.o)
        FROM unnest(b_id[1:v_n_eleg], b_falta[1:v_n_eleg]) WITH ORDINALITY AS b(id, falta, o)
    ),
    -- B5 (revisión) y P5: lo que lo de más pagó de las otras boletas cobrables (también la de la
    -- parada, si el chofer no la eligió) y lo que les queda.
    'por_fifo', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'pedido_id', f.pb,
               'aplicado', f.aplicado,
               'queda', (SELECT pd.total - COALESCE(pd.monto_pagado, 0) FROM pedidos pd WHERE pd.id = f.pb))
             ORDER BY f.pb)
        FROM (SELECT u.pb, sum(u.pm) AS aplicado
                FROM unnest(p_b, p_monto) AS u(pb, pm)
               WHERE u.pb <> ALL (b_id[1:v_n_eleg])
               GROUP BY u.pb) f), '[]'::jsonb)
  );
END
$f$;
REVOKE ALL ON FUNCTION public.cobrar_en_reparto_impl(bigint, bigint[], jsonb, date, text, text, uuid)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.cobrar_en_reparto(
  p_cliente_id        bigint,
  p_pedido_ids        bigint[],
  p_metodos           jsonb,
  p_fecha             date,
  p_notas             text DEFAULT NULL,
  p_referencia        text DEFAULT NULL,
  p_client_request_id uuid DEFAULT NULL,
  p_cobrado_por       uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $f$
DECLARE
  v_previo    jsonb;
  v_resultado jsonb;
BEGIN
  -- La regla entera está en el _impl. Esto corta antes de abrir la solicitud a quien no cobra en
  -- el reparto (preventista, depósito).
  IF NOT (public.es_transportista() OR public.es_encargado_o_admin()) THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;

  -- Lo que define el cobro (1559-b14): el cliente, las boletas y las formas. La fecha, las notas y la
  -- referencia no: el reintento puede cambiarlas sin ser otro cobro.
  v_previo := public.pago_solicitud_abrir(p_client_request_id, 'cobrar_en_reparto',
    jsonb_build_object(
      'cliente_id', p_cliente_id,
      'pedido_ids', to_jsonb(ARRAY(SELECT DISTINCT x FROM unnest(p_pedido_ids) x ORDER BY x)),
      'metodos',    p_metodos)
    || CASE WHEN p_cobrado_por IS NULL THEN '{}'::jsonb
            ELSE jsonb_build_object('cobrado_por', p_cobrado_por) END);
  IF v_previo IS NOT NULL THEN
    RETURN v_previo || jsonb_build_object('idempotent_replay', true);
  END IF;

  v_resultado := public.cobrar_en_reparto_impl(
    p_cliente_id, p_pedido_ids, p_metodos, p_fecha, p_notas, p_referencia, p_cobrado_por);

  PERFORM public.pago_solicitud_cerrar(p_client_request_id, v_resultado);
  RETURN v_resultado;
END
$f$;
REVOKE ALL ON FUNCTION public.cobrar_en_reparto(bigint, bigint[], jsonb, date, text, text, uuid, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cobrar_en_reparto(bigint, bigint[], jsonb, date, text, text, uuid, uuid)
  TO authenticated;

-- -------------------------------------------------------------------------
-- 6 · M3: la baja de total guarda el redondeo del cobro que recorta (desafectar_sobrepago_pedido)
-- -------------------------------------------------------------------------
-- Un recorte que borra el cobro entero guarda su redondeo; uno parcial que lo deja con menos plata que
-- lo redondeado de menos lo acota a la plata que queda (0) y guarda lo que le sacó. En los dos casos
-- anular_salvedad lo repone con el cobro (sección 7). Reemplaza al trigger que acotaba cualquier UPDATE
-- de monto (M2: también inflaba la plata de un pedazo).
DO $desafectar$
DECLARE
  v text := pg_get_functiondef('public.desafectar_sobrepago_pedido(bigint)'::regprocedure);
BEGIN
  v := pg_temp.parche(v, $o$  v_salvedad   bigint;
BEGIN$o$, $n$  v_salvedad   bigint;
  -- #1699 (M3): el redondeo del cobro que se recorta.
  v_red_nuevo    numeric;
  v_red_quitado  numeric;
BEGIN$n$);
  v := pg_temp.parche(v, $o$    SELECT id, monto, cliente_id, forma_pago, fecha, referencia, usuario_id, cobrado_por,
           sucursal_id, nota_credito_id, pago_origen_id, a_cuenta$o$,
    $n$    SELECT id, monto, cliente_id, forma_pago, fecha, referencia, usuario_id, cobrado_por,
           sucursal_id, nota_credito_id, pago_origen_id, a_cuenta, redondeo$n$);
  v := pg_temp.parche(v, $o$              ' por baja de total del pedido ' || p_pedido_id || ']';
$o$, $n$              ' por baja de total del pedido ' || p_pedido_id || ']';

    -- #1699 (M3): el redondeo (pagos.redondeo). Borrado entero, se guarda entero; recortado por debajo de
    -- lo redondeado de menos, se acota a la plata que queda (0) y se guarda lo que se le sacó.
    IF v_pago.monto - v_quitar <= 0.005 THEN
      v_red_nuevo := 0;
      v_red_quitado := v_pago.redondeo;
    ELSIF (v_pago.monto - v_quitar) + v_pago.redondeo < 0 THEN
      v_red_nuevo := -(v_pago.monto - v_quitar);
      v_red_quitado := v_pago.redondeo - v_red_nuevo;
    ELSE
      v_red_nuevo := v_pago.redondeo;
      v_red_quitado := 0;
    END IF;
$n$);
  v := pg_temp.parche(v, $o$                    'cobrado_por', v_pago.cobrado_por))$o$,
    $n$                    'cobrado_por', v_pago.cobrado_por,
                    -- #1699 (M3): el redondeo que se le sacó, para reponerlo con el cobro.
                    'redondeo', v_red_quitado))$n$);
  v := pg_temp.parche(v, $o$         SET monto = monto - v_quitar,
             notas = trim(COALESCE(notas, '') || v_nota)$o$,
    $n$         SET monto = monto - v_quitar,
             redondeo = v_red_nuevo,
             notas = trim(COALESCE(notas, '') || v_nota)$n$);
  EXECUTE v;
END
$desafectar$;

-- -------------------------------------------------------------------------
-- 7 · M3: anular la salvedad repone el redondeo con el cobro (anular_salvedad)
-- -------------------------------------------------------------------------
-- Sumado al pago vivo o como un cobro nuevo, vuelve el redondeo que el recorte se llevó, sin dejar la
-- plata negativa (si la reposición tiene tope en lo que la boleta debe). Un cobro nuevo a cuenta o que
-- no es efectivo no lleva redondeo (CHECK).
DO $anular$
DECLARE
  v text := pg_get_functiondef('public.anular_salvedad(bigint,text,text)'::regprocedure);
BEGIN
  v := pg_temp.parche(v, $o$         SET monto = monto + v_rep,
             notas = trim(COALESCE(notas, '') || ' [repuesto +'$o$,
    $n$         SET monto = monto + v_rep,
             -- #1699 (M3): con el redondeo que el recorte le sacó.
             redondeo = redondeo + CASE WHEN forma_pago = 'efectivo' AND NOT a_cuenta
                                        THEN GREATEST(COALESCE((r_rec.e->>'redondeo')::numeric, 0),
                                                      -(monto + v_rep + redondeo))
                                        ELSE 0 END,
             notas = trim(COALESCE(notas, '') || ' [repuesto +'$n$);
  v := pg_temp.parche(v, $o$                         a_cuenta, pago_origen_id, pago_padre_id, cobrado_por)$o$,
    $n$                         a_cuenta, pago_origen_id, pago_padre_id, cobrado_por, redondeo)$n$);
  v := pg_temp.parche(v, $o$                      (r_rec.e->>'usuario_id')::uuid)
        FROM pedidos p$o$,
    $n$                      (r_rec.e->>'usuario_id')::uuid),
             -- #1699 (M3): el redondeo del cobro borrado, sin dejar la plata negativa.
             CASE WHEN r_rec.e->>'forma_pago' = 'efectivo'
                       AND NOT COALESCE((r_rec.e->'marcas'->>'a_cuenta')::boolean, false)
                  THEN GREATEST(COALESCE((r_rec.e->>'redondeo')::numeric, 0), -v_rep)
                  ELSE 0 END
        FROM pedidos p$n$);
  EXECUTE v;
END
$anular$;

-- -------------------------------------------------------------------------
-- 8 · P1 (dueño 02/12): la rendición muestra el detalle de los redondeos
-- -------------------------------------------------------------------------
-- La foto de una rendición confirmada guarda el redondeo de cada cobro; _rendicion_redondeos da los
-- cobros con redondeo de un día y un chofer (de la foto si está cerrada, de los pagos vivos si no), y
-- obtener_resumen_rendiciones, que alimenta la tarjeta y el cierre, los devuelve en «redondeos».
ALTER TABLE public.rendicion_pagos_confirmados
  ADD COLUMN redondeo numeric(12,2) NOT NULL DEFAULT 0,
  ADD CONSTRAINT rendicion_pagos_confirmados_redondeo_rango CHECK (redondeo >= -10000 AND redondeo <= 10000);

DO $foto$
DECLARE
  v text := pg_get_functiondef('public._rendicion_tomar_foto(bigint)'::regprocedure);
BEGIN
  v := pg_temp.parche(v, $o$     AND NOT v.congelado;

  UPDATE rendiciones_control rc$o$, $n$     AND NOT v.congelado;

  -- #1699 (P1): el redondeo de cada cobro de la foto, para el detalle de la rendición.
  UPDATE rendicion_pagos_confirmados fo
     SET redondeo = pg.redondeo
    FROM pagos pg
   WHERE fo.rendicion_id = r.id
     AND pg.id = fo.pago_id
     AND pg.redondeo <> 0;

  UPDATE rendiciones_control rc$n$);
  EXECUTE v;
END
$foto$;

CREATE FUNCTION public._rendicion_redondeos(p_sucursal_id bigint, p_transportista_id uuid, p_fecha date)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $f$
  WITH c AS (
    SELECT x.pago_id, x.cliente_id, x.pedido_id, pg.redondeo
      FROM public._rendicion_pagos(p_sucursal_id, p_fecha, p_fecha) x
      JOIN public.pagos pg ON pg.id = x.pago_id
     WHERE x.t_id = p_transportista_id AND x.f = p_fecha AND NOT x.congelado AND pg.redondeo <> 0
    UNION ALL
    SELECT fo.pago_id, fo.cliente_id, fo.pedido_id, fo.redondeo
      FROM public.rendiciones_control rc
      JOIN public.rendicion_pagos_confirmados fo ON fo.rendicion_id = rc.id
     WHERE rc.sucursal_id = p_sucursal_id AND rc.transportista_id = p_transportista_id AND rc.fecha = p_fecha
       AND rc.estado IN ('confirmada', 'resuelta') AND fo.redondeo <> 0
  )
  SELECT jsonb_build_object(
           'total', COALESCE(sum(c.redondeo), 0),
           'cobros', COALESCE(jsonb_agg(jsonb_build_object(
                       'pago_id', c.pago_id, 'pedido_id', c.pedido_id, 'cliente_id', c.cliente_id,
                       'cliente', COALESCE(NULLIF(cl.nombre_fantasia, ''), cl.razon_social),
                       'redondeo', c.redondeo) ORDER BY c.pago_id), '[]'::jsonb))
    FROM c
    LEFT JOIN public.clientes cl ON cl.id = c.cliente_id;
$f$;
REVOKE ALL ON FUNCTION public._rendicion_redondeos(bigint, uuid, date) FROM PUBLIC, anon, authenticated;

-- obtener_resumen_rendiciones suma la columna «redondeos». Cambia el tipo que devuelve: se borra y se
-- vuelve a crear con el cuerpo vigente parcheado, y con los mismos permisos.
DO $resumen$
DECLARE
  v text := pg_get_functiondef('public.obtener_resumen_rendiciones(date,date,uuid)'::regprocedure);
BEGIN
  v := pg_temp.parche(v, $o$reaperturas jsonb)$o$, $n$reaperturas jsonb, redondeos jsonb)$n$);
  v := pg_temp.parche(v, $o$      WHERE r.sucursal_id = v_sucursal_id AND r.transportista_id = fa.t_id AND r.fecha = fa.f) AS reaperturas
  FROM fechas_activas fa$o$, $n$      WHERE r.sucursal_id = v_sucursal_id AND r.transportista_id = fa.t_id AND r.fecha = fa.f) AS reaperturas,
    -- #1699 (P1, decisión del dueño 02/12): los cobros redondeados del día, con su total.
    public._rendicion_redondeos(v_sucursal_id, fa.t_id, fa.f) AS redondeos
  FROM fechas_activas fa$n$);
  DROP FUNCTION public.obtener_resumen_rendiciones(date, date, uuid);
  EXECUTE v;
END
$resumen$;
REVOKE ALL ON FUNCTION public.obtener_resumen_rendiciones(date, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.obtener_resumen_rendiciones(date, date, uuid) TO authenticated, service_role;

COMMIT;
