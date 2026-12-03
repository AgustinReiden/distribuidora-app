-- =========================================================================
-- NNN · OLA 3 · SI LA TRANSFERENCIA DE UN COBRO NO ENTRA, SE ANULA TAMBIÉN SU REDONDEO (#1750)
-- (PC de #1699; sobre la 566, transferencias a verificar, y la 570, cobro en el reparto)
--
-- Se aplica en LF, sobre la 570. Ensayo: scripts/test-ola3-redondeo-no-entro.sql (sin esta migración
-- falla en A0; con ella, ENSAYO OK). Concurrencia: P9 de scripts/concurrencia/r1699-cobro-reparto.sh.
--
-- Decisión del dueño (02/12, PC de #1699): si una transferencia de un cobro del reparto se marca «No entró ·
-- la debe el cliente», se anula también el redondeo de ese mismo cobro y la boleta vuelve a deber la
-- transferencia más lo redondeado. Debe $ 3.571, paga $ 2.000 por transferencia y $ 1.550 en efectivo, se
-- redondean $ 21: si la transferencia no entra, la boleta vuelve a deber $ 2.021. «Apareció la plata» lo
-- repone. La caja ya rendida no se toca: el efectivo cobrado no cambia, sólo se deja de perdonar la deuda.
--
-- Cómo queda cada redondeo (la regla de «Quitar redondeo», quitar_redondeo_cobro de la 570):
--   · De menos (−21): el cobro en efectivo pasa a cancelar lo que entró (monto + redondeo) y la boleta
--     vuelve a deber los $ 21.
--   · De más (+9): los $ 9 entraron en efectivo y son del cliente: dejan de ser redondeo y son el crédito
--     que nace en esta operación. Pagan las boletas cobrables del cliente por FIFO (_cobro_reparto_pagar_otras,
--     PA: una que no salió no), empezando por la más vieja, que suele ser la que la transferencia dejó
--     debiendo ($ 2.000 → $ 1.991); lo que no alcance queda suelto, a favor. Son pagos a cuenta de la caja de
--     quien cobró, hijos del cobro (pago_origen_id y pago_padre_id), como el +9 de «Quitar redondeo».
--   La plata de cada pago (monto + redondeo) y la de la caja de quien cobró no cambian; la foto de una
--   rendición confirmada tampoco.
--
-- «Apareció la plata» (deshacer_no_entro_transferencia, R7) repone cada redondeo ANTES de devolver la
-- transferencia (el orden inverso del «No entró»), si el cobro sigue como lo dejó la anulación:
--   · −21: con tope en lo que su boleta debe (si el cliente ya pagó lo redondeado, no se le perdona).
--   · +9: los pedazos de crédito que nacieron de la anulación y siguen intactos se borran y vuelven al
--     redondeo del cobro; lo que ya se movió (lo desimputaron, la boleta se canceló) queda del cliente.
--   Lo que se repuso queda en transferencias_verificacion.redondeos_repuestos.
--
-- 1 · pagos.cobro_id: el vínculo entre los pagos de un mismo cobro del reparto (una secuencia propia). Lo
--     pone cobrar_en_reparto_impl en todos los pagos que crea (los de las boletas elegidas, los que lo de más
--     paga por FIFO y el suelto a favor). Los pagos de antes y los de otros caminos quedan en NULL, sin
--     backfill: una transferencia vieja no tiene redondeo que anular.
-- 2 · _cobro_reparto_pagar_otras suma p_cobro_id (DEFAULT NULL: «Quitar redondeo» la sigue llamando igual).
-- 3 · cobrar_en_reparto_impl (por ancla) pone el cobro_id y lo devuelve.
-- 4 · transferencias_verificacion.redondeos_anulados y redondeos_repuestos (jsonb, sólo con «la debe el
--     cliente»), _transferencia_cobros y _transferencia_redondeo_cobro.
-- 5 · marcar_transferencia (por ancla): con 'cliente', anula los redondeos de sus cobros.
-- 6 · deshacer_no_entro_transferencia (por ancla): los repone.
-- 7 · transferencias_a_verificar (por ancla): cada transferencia dice el redondeo de su cobro y el anulado,
--     para que la pantalla diga cuánto vuelve a deber la boleta antes de confirmar.
-- 8 · I2 de la revisión: una salvedad que borra el cobro guarda su cobro_id (desafectar_sobrepago_pedido) y
--     anularla lo repone con él (anular_salvedad), como pago_origen_id: si no, el «No entró» ya no
--     encontraba el redondeo del cobro repuesto.
--
-- Sólo se anula lo que sigue siendo del cliente de la transferencia y de su sucursal (I1 de la revisión): un
-- cobro redondeado que pasó a otro cliente con «pedido_nuevo» conserva su redondeo.
--
-- Fuera de alcance (#1751): un cobro con redondeo que una salvedad recortó ANTES del «No entró» guarda su
-- redondeo en cobro_recortado, y anular esa salvedad DESPUÉS del «No entró» lo repone aunque la transferencia no
-- haya entrado (ahora vuelve con su cobro_id, pero nadie anula ese redondeo).
--
-- PREMISAS (md5 de prosrc, los de prod el 03/12, tras la 570): marcar_transferencia,
-- deshacer_no_entro_transferencia, transferencias_a_verificar, cobrar_en_reparto_impl,
-- _cobro_reparto_pagar_otras, desafectar_sobrepago_pedido y anular_salvedad; que lo nuevo no exista.
--
-- LOCKS: ACCESS EXCLUSIVE breve sobre pagos y transferencias_verificacion (ADD COLUMN sin default), con
-- lock_timeout. Orden de marcar_transferencia con 'cliente' y un cobro con redondeo: las boletas por id (las
-- de la transferencia, las de los cobros redondeados y, si hay uno de más, todas las abiertas del cliente,
-- que el crédito puede pagar), sus rutas y los créditos del cliente (_credito_bloquea_rutas_y_creditos),
-- la transferencia, sus pagos y después los cobros redondeados: el orden de cobrar_en_reparto y de
-- quitar_redondeo_cobro. Sin redondeo, el de siempre. deshacer suma a sus boletas las de los cobros y las de
-- los pedazos; el resto de su orden no cambia.
--
-- Revertir: _cobro_reparto_pagar_otras a su firma de 11 (DROP y CREATE con el cuerpo de la premisa); las
-- otras seis a sus cuerpos de la premisa (están en el ledger); DROP de _transferencia_cobros y
-- _transferencia_redondeo_cobro; DROP COLUMN de transferencias_verificacion.redondeos_anulados y
-- redondeos_repuestos (antes, si hay redondeos anulados, decidir si se reponen) y de pagos.cobro_id; DROP
-- SEQUENCE pagos_cobro_id_seq.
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
    ('public.marcar_transferencia(bigint,text,text,text)', '4d3606634edc2ee4760c2e6ec096e7ec'),
    ('public.deshacer_no_entro_transferencia(bigint,text)', 'e0730f411123ca6f57bd2a624d5443ba'),
    ('public.transferencias_a_verificar(boolean)', '405957122e6c94a091c264149011b995'),
    ('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)', 'd3779d1ae96e57ab024710c43a0029b2'),
    ('public._cobro_reparto_pagar_otras(bigint,bigint,bigint[],numeric,text,date,text,text,uuid,uuid,bigint)', 'f3bc587bb65c926bf8153bc425c8d988'),
    ('public.desafectar_sobrepago_pedido(bigint)', 'a10d5d67b6375d99f37ecefe01d5934b'),
    ('public.anular_salvedad(bigint,text,text)', 'a76da5e8ea9407671431498fe2f7eaeb')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;

  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.pagos'::regclass AND attname = 'cobro_id')
     OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.transferencias_verificacion'::regclass
                  AND attname IN ('redondeos_anulados', 'redondeos_repuestos'))
     OR to_regclass('public.pagos_cobro_id_seq') IS NOT NULL
     OR to_regprocedure('public._transferencia_cobros(bigint)') IS NOT NULL
     OR to_regprocedure('public._transferencia_redondeo_cobro(bigint)') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · algo de lo nuevo ya existe';
  END IF;
  -- Lo que se usa tal cual.
  IF to_regprocedure('public._credito_bloquea_rutas_y_creditos(bigint[],bigint,bigint,bigint)') IS NULL
     OR to_regprocedure('public._transferencia_pagos_vivos(bigint)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.pagos'::regclass AND attname = 'redondeo') THEN
    RAISE EXCEPTION 'mig NNN · falta algo de lo que se usa (la 566 o la 570)';
  END IF;
END
$premisas$;

LOCK TABLE public.pagos, public.transferencias_verificacion IN ACCESS EXCLUSIVE MODE;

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
-- 1 · pagos.cobro_id: los pagos de un mismo cobro del reparto
-- -------------------------------------------------------------------------
-- Sin FK ni tabla de cobros: es una marca que comparten. Sólo la escribe cobrar_en_reparto_impl (DEFINER);
-- authenticated no escribe pagos por REST (grants-rest.json: sólo DELETE).
CREATE SEQUENCE public.pagos_cobro_id_seq AS bigint;
REVOKE ALL ON SEQUENCE public.pagos_cobro_id_seq FROM PUBLIC, anon, authenticated;

ALTER TABLE public.pagos ADD COLUMN cobro_id bigint;
COMMENT ON COLUMN public.pagos.cobro_id IS
  '#1750: los pagos que nacieron del mismo cobro del reparto (cobrar_en_reparto_impl) comparten este número. Si la transferencia de ese cobro no entra y la debe el cliente, marcar_transferencia anula el redondeo de los otros pagos del cobro. NULL: un pago de otro camino o anterior a la marca.';
CREATE INDEX pagos_cobro_id ON public.pagos (cobro_id) WHERE cobro_id IS NOT NULL;

-- -------------------------------------------------------------------------
-- 2 · _cobro_reparto_pagar_otras: el cobro_id de los pagos que lo de más paga por FIFO
-- -------------------------------------------------------------------------
-- Cambia la firma (un parámetro más, con default): DROP y CREATE. «Quitar redondeo» y la anulación de la
-- sección 5 la llaman con 11 argumentos y sus pedazos quedan sin cobro_id (no son del cobro: son crédito).
DROP FUNCTION public._cobro_reparto_pagar_otras(bigint, bigint, bigint[], numeric, text, date, text, text, uuid, uuid, bigint);
CREATE FUNCTION public._cobro_reparto_pagar_otras(
  p_cliente_id  bigint,
  p_sucursal_id bigint,
  p_excluir     bigint[],
  p_plata       numeric,
  p_forma       text,
  p_fecha       date,
  p_referencia  text,
  p_notas       text,
  p_usuario     uuid,
  p_cobrador    uuid,
  p_origen      bigint,
  -- #1750: el cobro del reparto al que pertenecen los pagos (NULL: un crédito que no es de un cobro).
  p_cobro_id    bigint DEFAULT NULL
)
RETURNS TABLE (o_pedido_id bigint, o_pago_id bigint, o_monto numeric)
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $f$
DECLARE
  v_b     record;
  v_resta numeric := COALESCE(p_plata, 0);
  v_toma  numeric;
BEGIN
  FOR v_b IN
    SELECT pd.id, pd.total - COALESCE(pd.monto_pagado, 0) AS falta
      FROM pedidos pd
     WHERE pd.cliente_id = p_cliente_id AND pd.sucursal_id = p_sucursal_id
       AND pd.id <> ALL (COALESCE(p_excluir, '{}'))
       AND pd.estado NOT IN ('cancelado', 'anulado')
       AND pd.tipo_factura IS DISTINCT FROM 'VB'
       AND pd.total > COALESCE(pd.monto_pagado, 0)
       AND public._cobro_reparto_cobrable(pd.id, pd.estado)
     ORDER BY pd.fecha, pd.id
  LOOP
    EXIT WHEN v_resta <= 0;
    v_toma := LEAST(v_resta, v_b.falta);
    INSERT INTO pagos (cobro_id, cliente_id, pedido_id, monto, forma_pago, fecha, referencia, notas, usuario_id,
                       sucursal_id, cobrado_por, a_cuenta, pago_origen_id, pago_padre_id)
    VALUES (p_cobro_id, p_cliente_id, v_b.id, v_toma, p_forma, p_fecha, p_referencia, p_notas, p_usuario,
            p_sucursal_id, p_cobrador, true, p_origen, p_origen)
    RETURNING id INTO o_pago_id;
    o_pedido_id := v_b.id;
    o_monto     := v_toma;
    RETURN NEXT;
    v_resta := v_resta - v_toma;
  END LOOP;
END
$f$;
REVOKE ALL ON FUNCTION public._cobro_reparto_pagar_otras(bigint, bigint, bigint[], numeric, text, date, text, text, uuid, uuid, bigint, bigint)
  FROM PUBLIC, anon, authenticated;

-- -------------------------------------------------------------------------
-- 3 · cobrar_en_reparto_impl: todos los pagos del cobro llevan su cobro_id
-- -------------------------------------------------------------------------
DO $impl$
DECLARE
  v text := pg_get_functiondef('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)'::regprocedure);
BEGIN
  v := pg_temp.parche(v, $o$  v_referencia  text := NULLIF(trim(p_referencia), '');
BEGIN$o$, $n$  v_referencia  text := NULLIF(trim(p_referencia), '');
  -- #1750: el número que comparten los pagos de este cobro (pagos.cobro_id).
  v_cobro_id    bigint;
BEGIN$n$);
  v := pg_temp.parche(v, $o$  -- P5: lo de más paga las otras boletas cobrables del cliente, por fecha (PA: una que no salió no). Lo$o$,
    $n$  -- #1750: desde acá se escriben pagos; todos los de este cobro llevan el mismo cobro_id.
  v_cobro_id := nextval('public.pagos_cobro_id_seq');

  -- P5: lo de más paga las otras boletas cobrables del cliente, por fecha (PA: una que no salió no). Lo$n$);
  v := pg_temp.parche(v, $o$p_fecha, v_referencia, v_notas, v_usuario, v_cobrador, NULL)$o$,
    $n$p_fecha, v_referencia, v_notas, v_usuario, v_cobrador, NULL, v_cobro_id)$n$);
  v := pg_temp.parche(v, $o$                       usuario_id, sucursal_id, cobrado_por, redondeo)
    VALUES (p_cliente_id, p_b[j], p_monto[j], p_forma[j], p_fecha, v_referencia, v_notas,
            v_usuario, v_sucursal_id, v_cobrador, p_red[j])$o$,
    $n$                       usuario_id, sucursal_id, cobrado_por, redondeo, cobro_id)
    VALUES (p_cliente_id, p_b[j], p_monto[j], p_forma[j], p_fecha, v_referencia, v_notas,
            v_usuario, v_sucursal_id, v_cobrador, p_red[j], v_cobro_id)$n$);
  v := pg_temp.parche(v, $o$                       usuario_id, sucursal_id, a_cuenta, cobrado_por)
    VALUES (p_cliente_id, NULL, x_monto[j], x_forma[j], p_fecha, v_referencia,
            COALESCE(v_notas || ' ', '') || '[saldo a favor]',
            v_usuario, v_sucursal_id, true, v_cobrador)$o$,
    $n$                       usuario_id, sucursal_id, a_cuenta, cobrado_por, cobro_id)
    VALUES (p_cliente_id, NULL, x_monto[j], x_forma[j], p_fecha, v_referencia,
            COALESCE(v_notas || ' ', '') || '[saldo a favor]',
            v_usuario, v_sucursal_id, true, v_cobrador, v_cobro_id)$n$);
  v := pg_temp.parche(v, $o$    'pago_ids',       to_jsonb(v_pago_ids),$o$, $n$    'pago_ids',       to_jsonb(v_pago_ids),
    'cobro_id',       v_cobro_id,$n$);
  EXECUTE v;
END
$impl$;

-- -------------------------------------------------------------------------
-- 4 · Lo que la transferencia anuló y repuso, y los cobros de una transferencia
-- -------------------------------------------------------------------------
-- redondeos_anulados: un elemento por cobro redondeado que anuló «la debe el cliente»:
--   {pago_id, pedido_id, redondeo, piezas: [{pago_id, pedido_id, monto}]} (piezas: el crédito de un +9).
-- redondeos_repuestos: lo que «Apareció la plata» repuso: {pago_id, redondeo} (lo repuesto, con su signo).
ALTER TABLE public.transferencias_verificacion
  ADD COLUMN redondeos_anulados jsonb,
  ADD COLUMN redondeos_repuestos jsonb,
  ADD CONSTRAINT transferencias_verificacion_redondeos CHECK (
    (redondeos_anulados IS NULL OR (jsonb_typeof(redondeos_anulados) = 'array'
                                    AND (decision = 'cliente' OR decision_revertida = 'cliente')))
    AND (redondeos_repuestos IS NULL OR (jsonb_typeof(redondeos_repuestos) = 'array'
                                         AND decision_revertida = 'cliente' AND redondeos_anulados IS NOT NULL)));
COMMENT ON COLUMN public.transferencias_verificacion.redondeos_anulados IS
  '#1750: los redondeos de los cobros de esta transferencia que se anularon al marcarla «No entró · la debe el cliente» (y el crédito que nació de un redondeo de más), para reponerlos si aparece la plata.';
COMMENT ON COLUMN public.transferencias_verificacion.redondeos_repuestos IS
  '#1750: lo que «Apareció la plata» repuso de redondeos_anulados (puede ser menos: con tope en lo que la boleta debe, y sólo el crédito que sigue intacto).';

-- Los cobros del reparto de una transferencia: los de sus pagos raíz y los de su plata viva.
CREATE FUNCTION public._transferencia_cobros(p_transferencia_id bigint)
 RETURNS bigint[]
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $f$
  SELECT COALESCE(array_agg(DISTINCT p.cobro_id ORDER BY p.cobro_id), '{}')
    FROM pagos p
   WHERE p.cobro_id IS NOT NULL
     AND (p.id IN (SELECT tp.pago_id FROM transferencia_pagos tp WHERE tp.transferencia_id = p_transferencia_id)
          OR p.id IN (SELECT v.pago_id FROM public._transferencia_pagos_vivos(p_transferencia_id) v));
$f$;
REVOKE ALL ON FUNCTION public._transferencia_cobros(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._transferencia_cobros(bigint) TO service_role;

-- Lo que hoy está redondeado en los cobros de una transferencia (con su signo): lo que «la debe el cliente»
-- anularía, con los mismos filtros que marcar_transferencia: del cliente y la sucursal de la transferencia (un
-- cobro que pasó a otro cliente no se anula). Sólo pagos de boleta (CHECK pagos_redondeo_en_cobro).
CREATE FUNCTION public._transferencia_redondeo_cobro(p_transferencia_id bigint)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $f$
  SELECT COALESCE(sum(p.redondeo), 0)
    FROM transferencias_verificacion t
    JOIN pagos p ON p.cliente_id = t.cliente_id AND p.sucursal_id = t.sucursal_id
   WHERE t.id = p_transferencia_id
     AND p.cobro_id = ANY (public._transferencia_cobros(p_transferencia_id))
     AND p.redondeo <> 0;
$f$;
REVOKE ALL ON FUNCTION public._transferencia_redondeo_cobro(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._transferencia_redondeo_cobro(bigint) TO service_role;

-- -------------------------------------------------------------------------
-- 5 · marcar_transferencia: «la debe el cliente» anula el redondeo de sus cobros
-- -------------------------------------------------------------------------
DO $marcar$
DECLARE
  v text := pg_get_functiondef('public.marcar_transferencia(bigint,text,text,text)'::regprocedure);
BEGIN
  v := pg_temp.parche(v, $o$  v_deudor      uuid;
BEGIN$o$, $n$  v_deudor      uuid;
  -- #1750: los cobros de la transferencia y sus redondeos.
  v_cobros      bigint[] := '{}';
  v_red_pedidos bigint[] := '{}';
  v_red_hay     boolean := false;
  v_red_mas     boolean := false;
  v_tomadas     bigint[] := '{}';
  v_rp          record;
  v_o           record;
  v_piezas      jsonb;
  v_aplicado    numeric;
  v_pieza       bigint;
  v_nota        text;
  v_guc         text;
  v_red_anul    jsonb := '[]'::jsonb;
  v_red_total   numeric := 0;
BEGIN$n$);

  v := pg_temp.parche(v, $o$  IF p_decision = 'cliente' THEN
    PERFORM 1 FROM pedidos pd WHERE pd.id = ANY (COALESCE(v_pedidos, '{}')) ORDER BY pd.id FOR UPDATE;
  END IF;$o$, $n$  IF p_decision = 'cliente' THEN
    -- #1750 (decisión del dueño 02/12, PC de #1699): se anula también el redondeo de los cobros de esta
    -- transferencia. Con un cobro redondeado, el orden de cobrar_en_reparto y de quitar_redondeo_cobro: las
    -- boletas por id (las de la transferencia, las de los cobros redondeados y, si alguno es de más, todas
    -- las abiertas del cliente, que ese crédito puede pagar: toma de más, nunca de menos), sus rutas y los
    -- créditos del cliente. Sin redondeo, sólo las de la transferencia, como siempre.
    v_cobros := public._transferencia_cobros(p_id);
    SELECT COALESCE(array_agg(DISTINCT pg.pedido_id), '{}'), count(*) > 0, COALESCE(bool_or(pg.redondeo > 0), false)
      INTO v_red_pedidos, v_red_hay, v_red_mas
      FROM pagos pg
     WHERE pg.cobro_id = ANY (v_cobros) AND pg.redondeo <> 0 AND pg.sucursal_id = v_sucursal_id
       -- I1: sólo lo que sigue siendo del cliente de la transferencia (no un cobro que pasó a otro con
       -- «pedido_nuevo»).
       AND pg.cliente_id = v_t.cliente_id;
    v_tomadas := ARRAY(
      SELECT pd.id FROM pedidos pd
       WHERE pd.id = ANY (COALESCE(v_pedidos, '{}') || v_red_pedidos)
          OR (v_red_mas AND pd.cliente_id = v_t.cliente_id AND pd.sucursal_id = v_sucursal_id
              AND COALESCE(pd.estado, '') NOT IN ('cancelado', 'anulado')
              AND pd.total > COALESCE(pd.monto_pagado, 0))
       ORDER BY pd.id
         FOR UPDATE);
    IF v_red_hay THEN
      PERFORM public._credito_bloquea_rutas_y_creditos(v_tomadas, v_t.cliente_id, v_sucursal_id, NULL);
    END IF;
  END IF;$n$);

  v := pg_temp.parche(v, $o$    DELETE FROM pagos p WHERE p.id = ANY (v_pagos);
    RETURN jsonb_build_object('id', p_id, 'estado', 'no_entro', 'decision', 'cliente',
                              'pagos_anulados', jsonb_array_length(v_foto), 'monto', v_vivo);$o$,
    $n$    DELETE FROM pagos p WHERE p.id = ANY (v_pagos);

    -- #1750: el redondeo de los cobros de esta transferencia, con la regla de «Quitar redondeo»
    -- (quitar_redondeo_cobro). La plata de cada pago no cambia, así que la caja tampoco: la guarda de la caja
    -- cerrada no corre (como la reimputación de un crédito), y la foto de una rendición confirmada queda.
    --   · De menos (−21): el cobro pasa a cancelar lo que entró; la boleta vuelve a deber los $ 21.
    --   · De más (+9): los $ 9 son plata del cliente, el crédito que nace acá: pagan sus boletas cobrables
    --     por FIFO (empezando por lo que la transferencia dejó debiendo) y lo que sobra queda a favor.
    IF v_red_hay THEN
      v_guc := current_setting('app.reimputacion_pagos', true);
      PERFORM set_config('app.reimputacion_pagos', 'on', true);
      FOR v_rp IN
        SELECT pg.id, pg.pedido_id, pg.cliente_id, pg.redondeo, pg.forma_pago, pg.fecha, pg.referencia, pg.cobrado_por
          FROM pagos pg
         WHERE pg.cobro_id = ANY (v_cobros) AND pg.redondeo <> 0 AND pg.sucursal_id = v_sucursal_id
           AND pg.cliente_id = v_t.cliente_id
         ORDER BY pg.id
           FOR UPDATE
      LOOP
        -- Con el cobro tomado se mira otra vez: uno que en el medio cambió de boleta, o un redondeo de más que
        -- no estaba, quedaría sin sus boletas tomadas. Se rechaza; el reintento lo ve.
        IF NOT (v_rp.pedido_id = ANY (v_tomadas)) OR (v_rp.redondeo > 0 AND NOT v_red_mas) THEN
          RAISE EXCEPTION 'La transferencia cambió mientras se marcaba: volvé a intentar' USING ERRCODE = '40001';
        END IF;
        v_nota := format(' [redondeo de %s anulado: la transferencia #%s no entró y la debe el cliente]',
                         to_char(v_rp.redondeo, 'FMS999999990.00'), p_id);
        v_piezas := '[]'::jsonb;
        IF v_rp.redondeo < 0 THEN
          UPDATE pagos
             SET monto = monto + redondeo, redondeo = 0, notas = trim(COALESCE(notas, '') || v_nota)
           WHERE id = v_rp.id;
        ELSE
          UPDATE pagos
             SET redondeo = 0, notas = trim(COALESCE(notas, '') || v_nota)
           WHERE id = v_rp.id;
          v_aplicado := 0;
          FOR v_o IN
            SELECT * FROM public._cobro_reparto_pagar_otras(v_rp.cliente_id, v_sucursal_id, '{}'::bigint[],
                                                             v_rp.redondeo, v_rp.forma_pago, v_rp.fecha,
                                                             v_rp.referencia, trim(v_nota), auth.uid(),
                                                             v_rp.cobrado_por, v_rp.id)
          LOOP
            v_aplicado := v_aplicado + v_o.o_monto;
            v_piezas := v_piezas || jsonb_build_array(jsonb_build_object(
                          'pago_id', v_o.o_pago_id, 'pedido_id', v_o.o_pedido_id, 'monto', v_o.o_monto));
          END LOOP;
          IF v_rp.redondeo - v_aplicado > 0 THEN
            INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, referencia, notas, usuario_id,
                               sucursal_id, a_cuenta, cobrado_por, pago_origen_id, pago_padre_id)
            VALUES (v_rp.cliente_id, NULL, v_rp.redondeo - v_aplicado, v_rp.forma_pago, v_rp.fecha, v_rp.referencia,
                    trim('[saldo a favor]' || v_nota), auth.uid(), v_sucursal_id, true, v_rp.cobrado_por,
                    v_rp.id, v_rp.id)
            RETURNING id INTO v_pieza;
            v_piezas := v_piezas || jsonb_build_array(jsonb_build_object(
                          'pago_id', v_pieza, 'pedido_id', NULL, 'monto', v_rp.redondeo - v_aplicado));
          END IF;
        END IF;
        v_red_anul := v_red_anul || jsonb_build_array(jsonb_build_object(
                        'pago_id', v_rp.id, 'pedido_id', v_rp.pedido_id, 'redondeo', v_rp.redondeo, 'piezas', v_piezas));
        v_red_total := v_red_total + v_rp.redondeo;
      END LOOP;
      PERFORM set_config('app.reimputacion_pagos', COALESCE(v_guc, ''), true);
      IF jsonb_array_length(v_red_anul) > 0 THEN
        UPDATE transferencias_verificacion SET redondeos_anulados = v_red_anul WHERE id = p_id;
      END IF;
    END IF;

    RETURN jsonb_build_object('id', p_id, 'estado', 'no_entro', 'decision', 'cliente',
                              'pagos_anulados', jsonb_array_length(v_foto), 'monto', v_vivo,
                              -- #1750: lo redondeado que se anuló (con su signo: −21 la boleta vuelve a deberlo;
                              -- +9 quedó como crédito del cliente).
                              'redondeo_anulado', v_red_total);$n$);
  EXECUTE v;
END
$marcar$;

-- -------------------------------------------------------------------------
-- 6 · deshacer_no_entro_transferencia (R7): «Apareció la plata» repone los redondeos
-- -------------------------------------------------------------------------
DO $deshacer$
DECLARE
  v text := pg_get_functiondef('public.deshacer_no_entro_transferencia(bigint,text)'::regprocedure);
BEGIN
  v := pg_temp.parche(v, $o$  v_recortado   numeric := 0;
BEGIN$o$, $n$  v_recortado   numeric := 0;
  -- #1750: los redondeos que el «No entró» anuló, y lo que se repone.
  v_ra          jsonb;
  v_pz          jsonb;
  v_rp          record;
  v_red_falta   numeric;
  v_red_rep     numeric;
  v_red_m       numeric;
  v_red_guc     text;
  v_red_json    jsonb := '[]'::jsonb;
BEGIN$n$);

  -- Las boletas de los cobros redondeados y las de los pedazos de crédito se toman con las demás.
  v := pg_temp.parche(v, $o$    v_recortado := public._transferencia_recortado(p_id);$o$,
    $n$    -- #1750: también las boletas de los cobros redondeados que se anularon y las de sus pedazos de crédito
    -- (reponer un redondeo cambia lo que deben).
    v_pedidos := COALESCE(v_pedidos, '{}') || ARRAY(
      SELECT x FROM (
        SELECT (r->>'pedido_id')::bigint AS x FROM jsonb_array_elements(COALESCE(v_t.redondeos_anulados, '[]'::jsonb)) r
        UNION
        SELECT (pz->>'pedido_id')::bigint
          FROM jsonb_array_elements(COALESCE(v_t.redondeos_anulados, '[]'::jsonb)) r
          CROSS JOIN LATERAL jsonb_array_elements(COALESCE(r->'piezas', '[]'::jsonb)) pz) y
       WHERE x IS NOT NULL);
    v_recortado := public._transferencia_recortado(p_id);$n$);

  v := pg_temp.parche(v, $o$  -- 'cliente': las raíces vuelven a esta transferencia (app.transferencia_repone); los pedazos, por su raíz.$o$,
    $n$  -- #1750: primero vuelven los redondeos que el «No entró» anuló (el orden inverso al de la anulación), y
  -- después la transferencia. Sólo si el cobro sigue como lo dejó la anulación (en su boleta, en efectivo y sin
  -- redondeo): uno que alguien movió o borró después no se toca. La plata de cada pago no cambia.
  --   · −21: vuelve con tope en lo que la boleta debe (si el cliente ya pagó lo redondeado, no se le perdona).
  --   · +9: los pedazos de crédito que nacieron de la anulación y siguen intactos se borran y vuelven al
  --     redondeo; lo que ya se movió queda del cliente.
  IF v_t.redondeos_anulados IS NOT NULL THEN
    v_red_guc := current_setting('app.reimputacion_pagos', true);
    PERFORM set_config('app.reimputacion_pagos', 'on', true);
    FOR v_ra IN
      SELECT r FROM jsonb_array_elements(v_t.redondeos_anulados) r ORDER BY (r->>'pago_id')::bigint
    LOOP
      v_red_rep := 0;
      SELECT pg.id, pg.pedido_id, pg.redondeo, pg.forma_pago, pg.a_cuenta INTO v_rp
        FROM pagos pg WHERE pg.id = (v_ra->>'pago_id')::bigint AND pg.sucursal_id = v_sucursal_id
         FOR UPDATE;
      IF FOUND AND v_rp.pedido_id IS NOT DISTINCT FROM (v_ra->>'pedido_id')::bigint
         AND v_rp.forma_pago = 'efectivo' AND NOT COALESCE(v_rp.a_cuenta, false) AND v_rp.redondeo = 0 THEN
        IF (v_ra->>'redondeo')::numeric < 0 THEN
          -- Decisión del dueño (03/12, N1 de la revisión): si el cliente ya pagó lo redondeado entre el «No
          -- entró» y «Apareció la plata», no se le vuelve a perdonar. Debía $ 2.021 y los pagó en la oficina: al
          -- aparecer la plata, la transferencia le queda a favor por $ 2.000, no por $ 2.021 (C6 del ensayo).
          -- Una boleta cancelada no llega acá: la cancelación suelta sus cobros (pedido_id NULL), y su
          -- total es 0.
          SELECT GREATEST(pd.total - COALESCE(pd.monto_pagado, 0), 0) INTO v_red_falta
            FROM pedidos pd WHERE pd.id = v_rp.pedido_id;
          v_red_rep := -LEAST(-(v_ra->>'redondeo')::numeric, COALESCE(v_red_falta, 0));
          IF v_red_rep < 0 THEN
            UPDATE pagos
               SET monto = monto - v_red_rep, redondeo = v_red_rep,
                   notas = trim(COALESCE(notas, '') || format(' [redondeo de %s repuesto: la transferencia #%s entró]',
                                                               to_char(v_red_rep, 'FMS999999990.00'), p_id))
             WHERE id = v_rp.id;
          END IF;
        ELSE
          FOR v_pz IN SELECT pz FROM jsonb_array_elements(COALESCE(v_ra->'piezas', '[]'::jsonb)) pz LOOP
            v_red_m := NULL;
            DELETE FROM pagos pg
             WHERE pg.id = (v_pz->>'pago_id')::bigint
               AND pg.pago_origen_id = v_rp.id
               AND pg.monto = (v_pz->>'monto')::numeric
               AND pg.pedido_id IS NOT DISTINCT FROM (v_pz->>'pedido_id')::bigint
            RETURNING pg.monto INTO v_red_m;
            v_red_rep := v_red_rep + COALESCE(v_red_m, 0);
          END LOOP;
          IF v_red_rep > 0 THEN
            UPDATE pagos
               SET redondeo = v_red_rep,
                   notas = trim(COALESCE(notas, '') || format(' [redondeo de %s repuesto: la transferencia #%s entró]',
                                                               to_char(v_red_rep, 'FMS999999990.00'), p_id))
             WHERE id = v_rp.id;
          END IF;
        END IF;
      END IF;
      v_red_json := v_red_json || jsonb_build_array(jsonb_build_object('pago_id', (v_ra->>'pago_id')::bigint,
                                                                       'redondeo', v_red_rep));
    END LOOP;
    PERFORM set_config('app.reimputacion_pagos', COALESCE(v_red_guc, ''), true);
  END IF;

  -- 'cliente': las raíces vuelven a esta transferencia (app.transferencia_repone); los pedazos, por su raíz.$n$);

  v := pg_temp.parche(v, $o$  UPDATE transferencias_verificacion SET pagos_repuestos = v_repuestos, repuesta_hasta_pago_id = v_hasta WHERE id = p_id;
  RETURN jsonb_build_object('id', p_id, 'estado', 'entro', 'decision_revertida', 'cliente', 'pagos_repuestos', v_repuestos);$o$,
    $n$  UPDATE transferencias_verificacion
     SET pagos_repuestos = v_repuestos, repuesta_hasta_pago_id = v_hasta,
         -- #1750
         redondeos_repuestos = CASE WHEN v_t.redondeos_anulados IS NOT NULL THEN v_red_json END
   WHERE id = p_id;
  RETURN jsonb_build_object('id', p_id, 'estado', 'entro', 'decision_revertida', 'cliente', 'pagos_repuestos', v_repuestos,
                            'redondeo_repuesto', COALESCE((SELECT sum((r->>'redondeo')::numeric) FROM jsonb_array_elements(v_red_json) r), 0));$n$);
  EXECUTE v;
END
$deshacer$;

-- -------------------------------------------------------------------------
-- 7 · transferencias_a_verificar: el redondeo del cobro, para decirlo antes de confirmar
-- -------------------------------------------------------------------------
DO $lista$
DECLARE
  v text := pg_get_functiondef('public.transferencias_a_verificar(boolean)'::regprocedure);
BEGIN
  v := pg_temp.parche(v, $o$                 'monto_vivo', f.vivo,$o$, $n$                 'monto_vivo', f.vivo,
                 -- #1750: lo redondeado en el cobro de esta transferencia (con «la debe el cliente» se anula: −21
                 -- la boleta vuelve a deberlo, +9 queda a favor del cliente) y lo que ya se anuló.
                 'redondeo_cobro', CASE WHEN f.estado = 'a_verificar' OR (f.estado = 'no_entro' AND f.decision IS NULL)
                                        THEN public._transferencia_redondeo_cobro(f.id) ELSE 0 END,
                 'redondeo_anulado', COALESCE((SELECT sum((r->>'redondeo')::numeric)
                                                 FROM jsonb_array_elements(f.redondeos_anulados) r), 0),$n$);
  EXECUTE v;
END
$lista$;

-- -------------------------------------------------------------------------
-- 8 · I2: la salvedad que borra un cobro guarda su cobro_id, y anularla lo repone con él
-- -------------------------------------------------------------------------
DO $salvedad$
DECLARE
  v text := pg_get_functiondef('public.desafectar_sobrepago_pedido(bigint)'::regprocedure);
BEGIN
  v := pg_temp.parche(v, $o$sucursal_id, nota_credito_id, pago_origen_id, a_cuenta, redondeo$o$,
    $n$sucursal_id, nota_credito_id, pago_origen_id, a_cuenta, redondeo, cobro_id$n$);
  v := pg_temp.parche(v, $o$                    'redondeo', v_red_quitado))$o$, $n$                    'redondeo', v_red_quitado,
                    -- #1750 (I2): el cobro del reparto, para que el cobro repuesto siga siendo de él.
                    'cobro_id', v_pago.cobro_id))$n$);
  EXECUTE v;

  v := pg_get_functiondef('public.anular_salvedad(bigint,text,text)'::regprocedure);
  -- Las marcas del pago vivo o de su DELETE (los recortes de antes de esta migración no guardaron el cobro_id).
  v := pg_temp.parche(v, $o$'pago_padre_id', pg.pago_padre_id)$o$,
    $n$'pago_padre_id', pg.pago_padre_id, 'cobro_id', pg.cobro_id)$n$);
  v := pg_temp.parche(v, $o$'pago_padre_id', a.old_data->'pago_padre_id')$o$,
    $n$'pago_padre_id', a.old_data->'pago_padre_id', 'cobro_id', a.old_data->'cobro_id')$n$);
  v := pg_temp.parche(v, $o$a_cuenta, pago_origen_id, pago_padre_id, cobrado_por, redondeo)$o$,
    $n$a_cuenta, pago_origen_id, pago_padre_id, cobrado_por, redondeo, cobro_id)$n$);
  v := pg_temp.parche(v, $o$                  THEN GREATEST(COALESCE((r_rec.e->>'redondeo')::numeric, 0), -v_rep)
                  ELSE 0 END
        FROM pedidos p$o$, $n$                  THEN GREATEST(COALESCE((r_rec.e->>'redondeo')::numeric, 0), -v_rep)
                  ELSE 0 END,
             -- #1750 (I2): el cobro del reparto del recortado (lo guarda el recorte; si no, sus marcas).
             COALESCE((r_rec.e->>'cobro_id')::bigint, (r_rec.e->'marcas'->>'cobro_id')::bigint)
        FROM pedidos p$n$);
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
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = '_cobro_reparto_pagar_otras') <> 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'marcar_transferencia') <> 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'deshacer_no_entro_transferencia') <> 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'transferencias_a_verificar') <> 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'cobrar_en_reparto_impl') <> 1 THEN
    RAISE EXCEPTION 'mig NNN · quedó más de una firma';
  END IF;

  FOR r IN SELECT * FROM (VALUES
    ('public.marcar_transferencia(bigint,text,text,text)', true, true),
    ('public.deshacer_no_entro_transferencia(bigint,text)', true, true),
    ('public.transferencias_a_verificar(boolean)', true, true),
    ('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)', true, false),
    ('public._cobro_reparto_pagar_otras(bigint,bigint,bigint[],numeric,text,date,text,text,uuid,uuid,bigint,bigint)', false, false),
    ('public._transferencia_cobros(bigint)', false, false),
    ('public._transferencia_redondeo_cobro(bigint)', false, false)
  ) AS t(f, definer, auth) LOOP
    IF (SELECT prosecdef FROM pg_proc WHERE oid = r.f::regprocedure) IS DISTINCT FROM r.definer
       OR NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(p.proconfig) c
                       WHERE p.oid = r.f::regprocedure AND c ~ '^search_path=.*pg_temp$') THEN
      RAISE EXCEPTION 'mig NNN · % no quedó con su DEFINER o su search_path con pg_temp', r.f;
    END IF;
    IF has_function_privilege('authenticated', r.f::regprocedure, 'EXECUTE') IS DISTINCT FROM r.auth
       OR has_function_privilege('anon', r.f::regprocedure, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig NNN · EXECUTE sobre % no es el esperado', r.f;
    END IF;
  END LOOP;

  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)'::regprocedure)
       !~ 'v_cobro_id\)'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.marcar_transferencia(bigint,text,text,text)'::regprocedure)
       !~ 'redondeos_anulados'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.deshacer_no_entro_transferencia(bigint,text)'::regprocedure)
       !~ 'redondeos_repuestos'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.desafectar_sobrepago_pedido(bigint)'::regprocedure)
       !~ 'v_pago\.cobro_id'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.anular_salvedad(bigint,text,text)'::regprocedure)
       !~ 'marcas''->>''cobro_id'
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
           AND proname IN ('anular_salvedad', 'desafectar_sobrepago_pedido')) <> 2 THEN
    RAISE EXCEPTION 'mig NNN · un parche no quedó';
  END IF;

  IF has_sequence_privilege('authenticated', 'public.pagos_cobro_id_seq', 'USAGE')
     OR has_sequence_privilege('anon', 'public.pagos_cobro_id_seq', 'USAGE')
     OR has_column_privilege('authenticated', 'public.pagos', 'cobro_id', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.pagos', 'cobro_id', 'INSERT')
     OR has_table_privilege('authenticated', 'public.transferencias_verificacion', 'SELECT') THEN
    RAISE EXCEPTION 'mig NNN · authenticated escribe el cobro_id o lee algo reservado';
  END IF;

  IF EXISTS (SELECT 1 FROM public.auditoria_definer_sin_rol() a
              WHERE a.firma IN ('marcar_transferencia(bigint,text,text,text)', 'deshacer_no_entro_transferencia(bigint,text)',
                                'transferencias_a_verificar(boolean)')) THEN
    RAISE EXCEPTION 'mig NNN · auditoria_definer_sin_rol encuentra una función de esta migración';
  END IF;
END
$pos$;

COMMIT;
