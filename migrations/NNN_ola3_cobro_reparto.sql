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
-- Recomendaciones implementadas, que el dueño confirma (van como preguntas en el PR):
--   R1 · El redondeo vive en el cobro: pagos.redondeo (con signo) es la plata que entró de más (+) o
--        de menos (−) respecto de lo que el pago cancela (monto). El pago cancela la deuda entera
--        (monto), así que el saldo del cliente y CC-A no cambian; la caja del chofer es monto +
--        redondeo (lo que _rendicion_pagos le pone en la rendición). $ 3.571 pagados con $ 3.580:
--        un pago de monto 3.571 y redondeo +9; el chofer rinde 3.580. $ 3.571 pagados con $ 3.550:
--        monto 3.571, redondeo −21; rinde 3.550. Ni ingreso aparte ni saldo: la diferencia queda en
--        el cobro, con quién lo cobró, y se ve en la ficha.
--   R2 · El redondeo es sólo del efectivo (CHECK): una transferencia es exacta y se verifica por su
--        monto (la 566). Sin efectivo en el cobro, lo de más queda a favor y lo de menos, debiendo.
--   R3 · El margen lo cambia sólo el admin (actualizar_margen_redondeo_cobro), de $ 0 (sin
--        redondeo) a $ 10.000. Es de vender: el chofer lo lee para mostrar qué va a pasar.
--   R4 · El chofer cobra en el reparto si lleva hoy una boleta de ese cliente (asignada a él, o
--        entregada por él hoy), y entonces cualquier boleta abierta del cliente, aunque la haya
--        repartido otro: la plata es de su caja (D1, pagos.cobrado_por), no de la del otro chofer.
--        La oficina (admin y encargado), de cualquier cliente. El preventista sigue con el cobro de
--        su boleta (registrar_pagos_pedido).
--   R5 · Lo cobrado de más, más allá del margen, queda a favor del cliente como un pago a cuenta de
--        la caja de quien cobró (entra en su rendición, D1) y, si el cliente tiene otras boletas
--        abiertas, las paga por FIFO (cada operación aplica el crédito que nace en ella).
--   R6 · El redondeo es opcional en cada cobro (p_redondear): el chofer lo apaga si el cliente
--        dice que paga la diferencia después.
--
-- 1 · politicas_comerciales.margen_redondeo_cobro (numeric(12,2), default 70, CHECK 0 a 10.000:
--     el techo deja afuera el NaN) con su GRANT SELECT (columna de vender) y
--     actualizar_margen_redondeo_cobro(numeric), del admin.
-- 2 · pagos.redondeo (numeric(12,2), default 0) con tres CHECK: el rango (−10.000 a 10.000, el techo
--     deja afuera el NaN), sólo efectivo, y la plata (monto + redondeo) nunca negativa. Y
--     trg_pagos_redondeo_acota: si una baja de total (desafectar_sobrepago_pedido) recorta el monto
--     de un pago con redondeo negativo por debajo de lo redondeado, el redondeo se acota a −monto
--     (la plata queda en 0: el chofer devolvió todo lo que cobró).
-- 3 · _rendicion_pagos (por ancla): la plata de un pago vivo es monto + redondeo. La foto la guarda
--     así, y el efectivo a entregar, el detalle, el resumen y los cobros vistos salen de ahí.
-- 4 · cobro_reparto_cliente(bigint): el saldo del cliente (lo que debe, lo que tiene a favor), sus
--     boletas abiertas y el margen, para quien cobra en el reparto (R4).
-- 5 · cobrar_en_reparto (wrapper idempotente, p_contenido) y cobrar_en_reparto_impl: cobra varias
--     boletas del cliente de una vez, con varias formas, el redondeo y lo de más. Toma las boletas
--     abiertas del cliente FOR UPDATE por id antes de mirar cuánto falta, después sus rutas y sus
--     créditos (_credito_bloquea_rutas_y_creditos), como el FIFO de la ficha. Los montos pasan por
--     _monto_de_cobro y las formas por _forma_pago_de_cobro (sólo dinerarias); la fecha nunca es
--     futura y otra que hoy la carga sólo el admin; quien cobró sale de _cobrador_de_cobro.
--     Reparto: primero las formas que no son efectivo, el efectivo al final (así lo de más es
--     efectivo y el redondeo va sobre él); las boletas por fecha e id.
--
-- PREMISAS: el md5 de prosrc de _rendicion_pagos (el de prod el 02/12, tras la 567), que pagos no
-- tenga redondeo, que politicas_comerciales no tenga margen_redondeo_cobro y que nada de lo nuevo
-- exista.
--
-- LOCKS: ACCESS EXCLUSIVE breve sobre pagos y politicas_comerciales (ADD COLUMN con default
-- constante; los CHECK validan las filas que hay), con lock_timeout. Orden de cobrar_en_reparto: las
-- boletas por id, las rutas por id, los créditos sueltos por id, después las escrituras (como
-- registrar_pago_cliente_fifo_impl); _aplicar_credito_pagos al final, como todos.
--
-- Revertir: DROP de cobrar_en_reparto, cobrar_en_reparto_impl, cobro_reparto_cliente,
-- _cobro_reparto_quien, actualizar_margen_redondeo_cobro, del trigger y su función; _rendicion_pagos
-- a su cuerpo de la premisa (está en el ledger, 556/562); DROP COLUMN pagos.redondeo (antes, si hay
-- pagos con redondeo, decidir qué hacer con esa plata en las rendiciones abiertas) y
-- politicas_comerciales.margen_redondeo_cobro.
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
    ('public._rendicion_pagos(bigint,date,date,bigint)', '45526dec979d205bdea5a7f4d0386126')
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
                  AND attname = 'margen_redondeo_cobro') THEN
    RAISE EXCEPTION 'mig NNN · una columna nueva ya existe';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
               AND proname IN ('cobrar_en_reparto', 'cobrar_en_reparto_impl', 'cobro_reparto_cliente',
                               '_cobro_reparto_quien', 'actualizar_margen_redondeo_cobro',
                               'pagos_redondeo_acota', 'pagos_redondeo_solo_efectivo')) THEN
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

LOCK TABLE public.pagos, public.politicas_comerciales IN ACCESS EXCLUSIVE MODE;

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
  -- R2: sólo el efectivo se redondea (una transferencia se verifica por su monto, la 566).
  ADD CONSTRAINT pagos_redondeo_solo_efectivo CHECK (redondeo = 0 OR forma_pago = 'efectivo'),
  -- La plata de un cobro nunca es negativa.
  ADD CONSTRAINT pagos_redondeo_plata_no_negativa CHECK (monto + redondeo >= 0);

COMMENT ON COLUMN public.pagos.redondeo IS
  '#1699: lo que entró de más (+) o de menos (−) respecto de lo que el pago cancela (monto), dentro del margen de redondeo. El saldo del cliente usa monto; la caja de quien cobró, monto + redondeo (_rendicion_pagos). Lo escribe sólo cobrar_en_reparto_impl.';

-- Una baja de total (desafectar_sobrepago_pedido) que le recorta el monto a un pago con redondeo
-- negativo por debajo de lo redondeado: la plata queda en 0 (el chofer devolvió todo lo que cobró)
-- en vez de romper el CHECK y frenar la salvedad.
CREATE FUNCTION public.pagos_redondeo_acota()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $f$
BEGIN
  NEW.redondeo := -NEW.monto;
  RETURN NEW;
END
$f$;
REVOKE ALL ON FUNCTION public.pagos_redondeo_acota() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_pagos_redondeo_acota
  BEFORE UPDATE OF monto ON public.pagos
  FOR EACH ROW
  WHEN (NEW.redondeo < 0 AND NEW.monto + NEW.redondeo < 0)
  EXECUTE FUNCTION public.pagos_redondeo_acota();

-- B1 (revisión): corregir a otra forma un cobro en efectivo con redondeo (actualizar_forma_pago_pago,
-- corregir_cobro_rendicion o cualquier otro camino) se rechaza con el motivo, en vez del 23514 del
-- CHECK pagos_redondeo_solo_efectivo. Qué hacer con ese redondeo lo decide el dueño (#1747).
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
-- 4 · Quién cobra en el reparto, y el saldo del cliente
-- -------------------------------------------------------------------------
-- 'oficina' (admin o encargado activo), 'chofer' (lleva hoy una boleta del cliente: asignada a él,
-- o entregada por él hoy, R4) o NULL. Sólo la llaman las DEFINER de abajo.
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
              AND pd.transportista_id = auth.uid()
              AND (pd.estado = 'asignado'
                   OR (pd.estado = 'entregado'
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
    -- Lo que debe: lo que les falta a sus boletas abiertas (CC-A, sin el saldo a favor).
    'debe', COALESCE((SELECT sum(p.total - COALESCE(p.monto_pagado, 0)) FROM pedidos p
                       WHERE p.cliente_id = p_cliente_id AND p.sucursal_id = v_sucursal_id
                         AND p.estado NOT IN ('cancelado', 'anulado')
                         AND p.total > COALESCE(p.monto_pagado, 0)), 0),
    -- Lo que tiene a favor: los pagos sueltos.
    'a_favor', COALESCE((SELECT sum(pg.monto) FROM pagos pg
                          WHERE pg.cliente_id = p_cliente_id AND pg.sucursal_id = v_sucursal_id
                            AND pg.pedido_id IS NULL), 0),
    'boletas', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'id', p.id, 'fecha', p.fecha, 'estado', p.estado, 'total', p.total,
               'pagado', COALESCE(p.monto_pagado, 0),
               'falta', p.total - COALESCE(p.monto_pagado, 0),
               'del_que_cobra', p.transportista_id IS NOT DISTINCT FROM auth.uid())
             ORDER BY p.fecha, p.id)
        FROM pedidos p
       WHERE p.cliente_id = p_cliente_id AND p.sucursal_id = v_sucursal_id
         AND p.estado NOT IN ('cancelado', 'anulado')
         AND p.tipo_factura IS DISTINCT FROM 'VB'
         AND p.total > COALESCE(p.monto_pagado, 0)), '[]'::jsonb)
  );
END
$f$;
REVOKE ALL ON FUNCTION public.cobro_reparto_cliente(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cobro_reparto_cliente(bigint) TO authenticated;

-- -------------------------------------------------------------------------
-- 5 · El cobro en el reparto
-- -------------------------------------------------------------------------
CREATE FUNCTION public.cobrar_en_reparto_impl(
  p_cliente_id  bigint,
  p_pedido_ids  bigint[],
  p_metodos     jsonb,
  p_fecha       date,
  p_redondear   boolean DEFAULT true,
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
  -- Las formas, en el orden del reparto (el efectivo al final).
  m_forma       text[] := '{}';
  m_monto       numeric[] := '{}';
  v_cobrado     numeric := 0;
  -- Las boletas elegidas, por fecha e id.
  v_b           record;
  b_id          bigint[] := '{}';
  b_falta       numeric[] := '{}';
  b_resta       numeric[] := '{}';
  v_debe        numeric := 0;
  -- Los pedazos de pago sobre las boletas, y lo que sobra de cada forma.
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
  v_dif         numeric;
  v_margen      numeric;
  v_redondeo    numeric := 0;
  v_choferes    uuid[];
  v_cobrador    uuid;
  v_pago_id     bigint;
  v_pago_ids    bigint[] := '{}';
  v_sobra_ids   bigint[] := '{}';
  v_sobra       numeric := 0;
  v_credito     numeric := 0;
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
  -- $ 1.000 pagadas con dos de $ 1.500 quedaban en una de $ 2.500 y otra de $ 500). La segunda
  -- transferencia va en otro cobro.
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
  -- R4: el chofer que lleva hoy una boleta del cliente, o la oficina.
  IF public._cobro_reparto_quien(p_cliente_id, v_sucursal_id) IS NULL THEN
    RAISE EXCEPTION 'Sólo cobra en el reparto el chofer que lleva hoy una boleta de este cliente, o la oficina'
      USING ERRCODE = '42501';
  END IF;

  -- El orden global antes de mirar cuánto falta (como registrar_pago_cliente_fifo_impl): las
  -- elegidas y todas las boletas abiertas del cliente, por id (lo que sobre las puede pagar por
  -- FIFO: toma de más, nunca de menos); después sus rutas y los créditos sueltos del cliente.
  -- B6 (revisión): sólo las del cliente. Una boleta elegida de otro cliente no se toma (se rechaza
  -- abajo, sin esperar a quien la tenga tomada).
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
    b_id    := b_id || v_b.id;
    b_falta := b_falta || (v_b.total - v_b.pagado);
    b_resta := b_resta || (v_b.total - v_b.pagado);
    v_debe  := v_debe + (v_b.total - v_b.pagado);
    IF v_b.transportista_id IS NOT NULL AND NOT (v_b.transportista_id = ANY (COALESCE(v_choferes, '{}'))) THEN
      v_choferes := COALESCE(v_choferes, '{}') || v_b.transportista_id;
    END IF;
  END LOOP;
  IF cardinality(b_id) <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'Boleta no encontrada' USING ERRCODE = 'P0002';
  END IF;

  -- T4 (D1 de #1507): de qué caja es el cobro. El chofer, la suya; el admin elige; el encargado,
  -- la suya o la del chofer de las boletas (si son de uno solo).
  v_cobrador := public._cobrador_de_cobro(p_cobrado_por, v_sucursal_id,
                  CASE WHEN cardinality(v_choferes) = 1 THEN v_choferes[1] END);

  -- El reparto: cada forma, en su orden, a las boletas por fecha; lo que sobra de cada una, aparte.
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
    END IF;
  END LOOP;

  -- El redondeo (R1, R2, R6): sólo con efectivo puesto en una boleta y dentro del margen.
  v_dif := v_cobrado - v_debe;
  v_margen := COALESCE((SELECT pc.margen_redondeo_cobro FROM politicas_comerciales pc
                         WHERE pc.sucursal_id = v_sucursal_id), 70);
  k := NULL;
  FOR j IN 1 .. cardinality(p_b) LOOP
    IF p_forma[j] = 'efectivo' THEN k := j; END IF;
  END LOOP;
  IF COALESCE(p_redondear, true) AND v_dif <> 0 AND abs(v_dif) <= v_margen AND k IS NOT NULL THEN
    IF v_dif < 0 THEN
      -- De menos: cada boleta que quedó debiendo se cancela con un redondeo negativo sobre su último
      -- pedazo en efectivo (o uno nuevo de plata 0).
      FOR i IN 1 .. cardinality(b_id) LOOP
        IF b_resta[i] > 0 THEN
          k := NULL;
          FOR j IN 1 .. cardinality(p_b) LOOP
            IF p_b[j] = b_id[i] AND p_forma[j] = 'efectivo' THEN k := j; END IF;
          END LOOP;
          IF k IS NULL THEN
            p_b     := p_b || b_id[i];
            p_forma := p_forma || 'efectivo'::text;
            p_monto := p_monto || b_resta[i];
            p_red   := p_red || (-b_resta[i]);
          ELSE
            p_monto[k] := p_monto[k] + b_resta[i];
            p_red[k]   := p_red[k] - b_resta[i];
          END IF;
          b_resta[i] := 0;
        END IF;
      END LOOP;
    ELSE
      -- De más: lo que sobra es efectivo (va al final) y queda en el último pedazo en efectivo.
      p_red[k] := p_red[k] + v_dif;
      x_forma := '{}';
      x_monto := '{}';
    END IF;
    v_redondeo := v_dif;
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

  -- R5: lo de más, a favor del cliente (un pago a cuenta de la caja de quien cobró), y lo que
  -- alcance a sus otras boletas abiertas, por FIFO: sólo este crédito (#1538).
  FOR j IN 1 .. cardinality(x_forma) LOOP
    INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, referencia, notas,
                       usuario_id, sucursal_id, a_cuenta, cobrado_por)
    VALUES (p_cliente_id, NULL, x_monto[j], x_forma[j], p_fecha, v_referencia,
            COALESCE(v_notas || ' ', '') || '[saldo a favor]',
            v_usuario, v_sucursal_id, true, v_cobrador)
    RETURNING id INTO v_pago_id;
    v_pago_ids  := v_pago_ids || v_pago_id;
    v_sobra_ids := v_sobra_ids || v_pago_id;
    v_sobra     := v_sobra + x_monto[j];
  END LOOP;
  IF cardinality(v_sobra_ids) > 0 THEN
    v_credito := public._aplicar_credito_pagos(p_cliente_id, v_sucursal_id, v_sobra_ids);
  END IF;

  RETURN jsonb_build_object(
    'success',          true,
    'cliente_id',       p_cliente_id,
    'cobrado',          v_cobrado,
    'debe',             v_debe,
    'redondeo',         v_redondeo,
    'a_favor',          v_sobra - COALESCE(v_credito, 0),
    'credito_aplicado', COALESCE(v_credito, 0),
    'cobrado_por',      v_cobrador,
    'pago_ids',         to_jsonb(v_pago_ids),
    -- Lo que canceló cada boleta elegida (con el redondeo) y lo que le queda.
    'boletas', (
      SELECT jsonb_agg(jsonb_build_object(
               'pedido_id', b.id,
               'falta_antes', b.falta,
               'cancelado', COALESCE((SELECT sum(pm) FROM unnest(p_b, p_monto) AS u(pb, pm) WHERE u.pb = b.id), 0),
               'queda', (SELECT pd.total - COALESCE(pd.monto_pagado, 0) FROM pedidos pd WHERE pd.id = b.id))
             ORDER BY b.o)
        FROM unnest(b_id, b_falta) WITH ORDINALITY AS b(id, falta, o)
    ),
    -- B5 (revisión): lo que lo de más pagó por FIFO a otras boletas del cliente (también la de la
    -- parada, si el chofer no la eligió) y lo que les queda: la pantalla decide con esto si la
    -- entrega quedó paga.
    'por_fifo', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'pedido_id', f.pedido_id,
               'aplicado', f.aplicado,
               'queda', (SELECT pd.total - COALESCE(pd.monto_pagado, 0) FROM pedidos pd WHERE pd.id = f.pedido_id))
             ORDER BY f.pedido_id)
        FROM (SELECT pg.pedido_id, sum(pg.monto) AS aplicado
                FROM pagos pg
               WHERE COALESCE(pg.pago_origen_id, pg.id) = ANY (v_sobra_ids)
                 AND pg.pedido_id IS NOT NULL
               GROUP BY pg.pedido_id) f), '[]'::jsonb)
  );
END
$f$;
REVOKE ALL ON FUNCTION public.cobrar_en_reparto_impl(bigint, bigint[], jsonb, date, boolean, text, text, uuid)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.cobrar_en_reparto(
  p_cliente_id        bigint,
  p_pedido_ids        bigint[],
  p_metodos           jsonb,
  p_fecha             date,
  p_redondear         boolean DEFAULT true,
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

  -- Lo que define el cobro (1559-b14): el cliente, las boletas, las formas y si se redondea. La
  -- fecha, las notas y la referencia no: el reintento puede cambiarlas sin ser otro cobro.
  v_previo := public.pago_solicitud_abrir(p_client_request_id, 'cobrar_en_reparto',
    jsonb_build_object(
      'cliente_id', p_cliente_id,
      'pedido_ids', to_jsonb(ARRAY(SELECT DISTINCT x FROM unnest(p_pedido_ids) x ORDER BY x)),
      'metodos',    p_metodos,
      'redondear',  COALESCE(p_redondear, true))
    || CASE WHEN p_cobrado_por IS NULL THEN '{}'::jsonb
            ELSE jsonb_build_object('cobrado_por', p_cobrado_por) END);
  IF v_previo IS NOT NULL THEN
    RETURN v_previo || jsonb_build_object('idempotent_replay', true);
  END IF;

  v_resultado := public.cobrar_en_reparto_impl(
    p_cliente_id, p_pedido_ids, p_metodos, p_fecha, p_redondear, p_notas, p_referencia, p_cobrado_por);

  PERFORM public.pago_solicitud_cerrar(p_client_request_id, v_resultado);
  RETURN v_resultado;
END
$f$;
REVOKE ALL ON FUNCTION public.cobrar_en_reparto(bigint, bigint[], jsonb, date, boolean, text, text, uuid, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cobrar_en_reparto(bigint, bigint[], jsonb, date, boolean, text, text, uuid, uuid)
  TO authenticated;

COMMIT;
