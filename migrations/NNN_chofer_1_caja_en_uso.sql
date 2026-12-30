-- =========================================================================
-- NNN · CHOFER 1 de 5 (sobre la 617): la caja no cierra con un número que está cambiando, y el reparto del cobro
-- queda en una función que sirve para la parada
--
-- Se aplica en LF. Ensayos: scripts/test-chofer-parada.sql y scripts/concurrencia/chofer-cruces.sh.
--
-- A · confirmar_rendicion toma la rendición exclusiva y suma los pagos, pero ningún cobro la tomaba: uno que se
--     estaba cargando, cambiando o anulando en ese momento no se veía, y la caja cerraba con un número que un
--     segundo después no era. Con $ 1.500 cobrados y un cobro de $ 1.000 que se anula mientras se cierra, quedaba
--     confirmada en $ 1.500 con $ 500 adentro. Ahora todo cambio de la plata de una caja toma su rendición
--     compartida, en un trigger de pagos: así cubre todas las RPC, el REST y lo que venga.
--     · Sin esperar nunca. El cobro llega acá con la boleta tomada, y el cierre toma primero la rendición y
--       después las filas: esperarla daría 40P01. Si no la consigue, 40001 «volvé a intentar» (la app ya lo
--       reintenta con la misma clave, src/utils/errorDeSupabase.ts). Dos cobros a la vez no se estorban.
--     · Toma la caja del día del pago y, si ese día ya cerró, la del día donde se lee (_rendicion_pagos, #1328).
--     · Afuera: la nota de crédito (no es plata de la caja) y el adelanto de sueldo (tampoco, y su camino toma
--       al empleado antes que la rendición: GTO-E). También mover plata ya cobrada de una boleta a otra
--       (app.reimputacion_pagos): la suma del día no cambia.
--
-- B · cobrar_en_reparto_impl se parte en dos, sin cambiar lo que hace: valida y llama a _cobro_reparto_aplicar.
--     Quién lleva la boleta y qué día salían de la sesión y de hoy; ahora se le pueden dar (p_chofer, p_dia), que es
--     lo que necesitan una parada de ayer y un cobro para revisar que acepta un administrador. Sin darlos, la
--     regla de siempre.
--
-- PREMISAS: el md5 de prosrc de cada función que se reemplaza.
-- LOCKS DE LA MIGRACIÓN: CREATE TRIGGER sobre pagos (SHARE ROW EXCLUSIVE hasta el COMMIT, con lock_timeout de 5 s).
--
-- Revertir: DROP de los dos triggers trg_pagos_zz_en_caja y trg_pagos_en_caja_al_borrar y de pagos_en_caja() y
-- _caja_en_uso(); volver cobrar_en_reparto_impl, _cobro_reparto_pagar_otras y _cobro_reparto_cobrable a su cuerpo
-- anterior (están en el ledger: la firma vieja se crea después de borrar la nueva), y DROP de
-- _cobro_reparto_aplicar, _cobro_reparto_metodos y _cobro_reparto_lleva. Antes se revierten las chofer 5, 4, 3 y 2.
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
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)', 'cc1cd39cf0e4b8280b8f80d8e22555ff'),
    ('public._cobro_reparto_pagar_otras(bigint,bigint,bigint[],numeric,text,date,text,text,uuid,uuid,bigint,bigint)', '0a1bc65c7a165b8af27379585fd26725'),
    ('public._cobro_reparto_cobrable(bigint,text)', '767961be336e2b3e680529eb98e9c56b'),
    ('public._cobro_reparto_lleva_hoy(bigint)', '656bc104430fc7ed3a776cb97d7a6f22')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN chofer 1 · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN chofer 1 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
END
$premisas$;

-- ---------------------------------------------------------------------------
-- A · La caja en uso.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._caja_en_uso(p_duenio uuid, p_fecha date, p_sucursal_id bigint, p_pago_id bigint DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_dia    date := p_fecha;
  v_tomado date;
BEGIN
  IF p_duenio IS NULL OR p_fecha IS NULL OR p_sucursal_id IS NULL THEN
    RETURN;
  END IF;
  LOOP
    IF NOT pg_try_advisory_xact_lock_shared(public._rendicion_clave(p_duenio, v_dia, p_sucursal_id)) THEN
      RAISE EXCEPTION 'La caja del % de quien cobró se está cerrando o corrigiendo en este momento: volvé a intentar en unos segundos.',
        to_char(v_dia, 'DD/MM/YYYY') USING ERRCODE = '40001';
    END IF;
    v_tomado := v_dia;
    -- Un pago que ya está en la foto de un día cerrado se lee de ahí: cambiarlo no mueve ninguna caja abierta.
    IF p_pago_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM rendicion_pagos_confirmados fo
                     JOIN rendiciones_control rc ON rc.id = fo.rendicion_id
                    WHERE fo.pago_id = p_pago_id AND rc.estado IN ('confirmada', 'resuelta')) THEN
      RETURN;
    END IF;
    -- #1328: con su día cerrado, la plata viva se lee al día siguiente del último que cerró esa persona. Se mira
    -- con la caja ya tomada; si en el medio se cerró otro día, se toma el que sigue.
    SELECT CASE WHEN bool_or(rc.fecha = p_fecha) THEN max(rc.fecha) + 1 ELSE p_fecha END INTO v_dia
      FROM rendiciones_control rc
     WHERE rc.sucursal_id = p_sucursal_id AND rc.transportista_id = p_duenio
       AND rc.estado IN ('confirmada', 'resuelta', 'disconformidad');
    EXIT WHEN v_dia IS NULL OR v_dia = p_fecha OR v_dia <= v_tomado;
  END LOOP;
END
$function$;
COMMENT ON FUNCTION public._caja_en_uso(uuid, date, bigint, bigint) IS
  'Toma compartida, sin esperar, la rendición donde se lee la plata de un pago (la de su día y, si ese día cerró, la del siguiente al último cerrado). Si se está cerrando, 40001. La llama pagos_en_caja() con la boleta ya tomada: por eso nunca espera.';
REVOKE ALL ON FUNCTION public._caja_en_uso(uuid, date, bigint, bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.pagos_en_caja()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_reimputa boolean := COALESCE(current_setting('app.reimputacion_pagos', true), '') = 'on';
BEGIN
  IF TG_OP = 'UPDATE' THEN
    -- Partir un pago o mover el redondeo deja la misma plata en la misma caja; y si nada de la caja cambió, nada.
    IF v_reimputa
       OR (OLD.sucursal_id, OLD.fecha, OLD.cobrado_por, OLD.forma_pago, OLD.monto + OLD.redondeo)
          IS NOT DISTINCT FROM (NEW.sucursal_id, NEW.fecha, NEW.cobrado_por, NEW.forma_pago, NEW.monto + NEW.redondeo) THEN
      RETURN NEW;
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    -- El pedazo de un pago vivo es plata que ya estaba. Uno que se repone (su padre ya no está) sí suma.
    IF v_reimputa AND NEW.pago_padre_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM pagos p WHERE p.id = NEW.pago_padre_id) THEN
      RETURN NEW;
    END IF;
  END IF;

  -- El dueño de la caja, como guard_pago_fecha_cerrada. La nota de crédito y el adelanto de sueldo no son de la caja.
  IF TG_OP <> 'INSERT' AND COALESCE(OLD.forma_pago, '') NOT IN ('nota_credito', 'adelanto_sueldo') THEN
    PERFORM public._caja_en_uso(
      COALESCE(OLD.cobrado_por,
               CASE WHEN OLD.de_saldo_a_favor THEN OLD.usuario_id
                    ELSE COALESCE((SELECT pd.transportista_id FROM pedidos pd WHERE pd.id = OLD.pedido_id), OLD.usuario_id) END),
      OLD.fecha, OLD.sucursal_id, OLD.id);
  END IF;
  IF TG_OP <> 'DELETE' AND COALESCE(NEW.forma_pago, '') NOT IN ('nota_credito', 'adelanto_sueldo') THEN
    PERFORM public._caja_en_uso(
      COALESCE(NEW.cobrado_por,
               CASE WHEN NEW.de_saldo_a_favor THEN NEW.usuario_id
                    ELSE COALESCE((SELECT pd.transportista_id FROM pedidos pd WHERE pd.id = NEW.pedido_id), NEW.usuario_id) END),
      NEW.fecha, NEW.sucursal_id, CASE WHEN TG_OP = 'UPDATE' THEN NEW.id END);
  END IF;
  RETURN COALESCE(NEW, OLD);
END
$function$;
COMMENT ON FUNCTION public.pagos_en_caja() IS
  'La plata de una caja no cambia mientras se cierra: todo alta, baja o cambio de un pago toma su rendición compartida, sin esperar (40001 si se está cerrando). SECURITY DEFINER: un DELETE por REST no ve rendiciones_control.';
REVOKE ALL ON FUNCTION public.pagos_en_caja() FROM PUBLIC, anon, authenticated;

-- El orden importa (los BEFORE corren por nombre): después de trg_pagos_zz_cobrado_por, que fija de quién es la caja,
-- y antes de trg_pagos_zzz_guard_fecha_cerrada y de trg_pagos_guard_anulacion, que así miran si cerró con la
-- rendición ya tomada.
CREATE TRIGGER trg_pagos_zz_en_caja
  BEFORE INSERT OR UPDATE OF monto, redondeo, cobrado_por, fecha, forma_pago, sucursal_id ON public.pagos
  FOR EACH ROW EXECUTE FUNCTION public.pagos_en_caja();
CREATE TRIGGER trg_pagos_en_caja_al_borrar
  BEFORE DELETE ON public.pagos
  FOR EACH ROW EXECUTE FUNCTION public.pagos_en_caja();

-- ---------------------------------------------------------------------------
-- B · El cobro del reparto, partido.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._cobro_reparto_lleva(p_pedido_id bigint, p_chofer uuid, p_dia date)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Como _cobro_reparto_lleva_hoy, con el chofer y el día dados en vez de la sesión y hoy.
  SELECT EXISTS (
    SELECT 1
      FROM public.recorrido_pedidos rp
      JOIN public.recorridos r ON r.id = rp.recorrido_id
     WHERE rp.pedido_id = p_pedido_id
       AND r.transportista_id = p_chofer
       AND r.fecha = p_dia
       AND r.estado <> 'cancelado');
$function$;
REVOKE ALL ON FUNCTION public._cobro_reparto_lleva(bigint, uuid, date) FROM PUBLIC, anon, authenticated;

DROP FUNCTION public._cobro_reparto_cobrable(bigint, text);
CREATE FUNCTION public._cobro_reparto_cobrable(p_pedido_id bigint, p_estado text, p_chofer uuid DEFAULT NULL, p_dia date DEFAULT NULL)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Entregada, o una que se lleva: hoy y por quien pregunta, o ese día y por ese chofer si vienen los dos.
  SELECT p_estado = 'entregado'
      OR (p_estado = 'asignado'
          AND CASE WHEN p_chofer IS NULL OR p_dia IS NULL THEN public._cobro_reparto_lleva_hoy(p_pedido_id)
                   ELSE public._cobro_reparto_lleva(p_pedido_id, p_chofer, p_dia) END);
$function$;
REVOKE ALL ON FUNCTION public._cobro_reparto_cobrable(bigint, text, uuid, date) FROM PUBLIC, anon, authenticated;

DROP FUNCTION public._cobro_reparto_pagar_otras(bigint, bigint, bigint[], numeric, text, date, text, text, uuid, uuid, bigint, bigint);
CREATE FUNCTION public._cobro_reparto_pagar_otras(p_cliente_id bigint, p_sucursal_id bigint, p_excluir bigint[], p_plata numeric, p_forma text, p_fecha date, p_referencia text, p_notas text, p_usuario uuid, p_cobrador uuid, p_origen bigint, p_cobro_id bigint DEFAULT NULL::bigint, p_chofer uuid DEFAULT NULL::uuid, p_dia date DEFAULT NULL::date)
 RETURNS TABLE(o_pedido_id bigint, o_pago_id bigint, o_monto numeric)
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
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
       AND public._cobro_reparto_cobrable(pd.id, pd.estado, p_chofer, p_dia)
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
$function$
;

REVOKE ALL ON FUNCTION public._cobro_reparto_pagar_otras(bigint, bigint, bigint[], numeric, text, date, text, text, uuid, uuid, bigint, bigint, uuid, date)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._cobro_reparto_metodos(p_metodos jsonb)
RETURNS TABLE(orden int, forma text, monto numeric)
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_m      record;
  v_monto  numeric;
  v_forma  text;
  v_orden  int := 0;
  v_transf int := 0;
BEGIN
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
    IF v_forma = 'transferencia' THEN v_transf := v_transf + 1; END IF;
    v_orden := v_orden + 1;
    orden := v_orden;
    forma := v_forma;
    monto := v_monto;
    RETURN NEXT;
  END LOOP;
  -- M4 (revisión): a lo sumo una transferencia por cobro. La 566 junta en UNA transferencia a
  -- verificar los pagos por transferencia de la misma transacción, cliente, quien cobró, fecha y
  -- referencia; dos transferencias repartidas entre varias boletas se mezclarían (tres boletas de
  -- $ 1.000 pagadas con dos de $ 1.500 quedaban en una de $ 2.500 y otra de $ 500).
  IF v_transf > 1 THEN
    RAISE EXCEPTION 'Una sola transferencia por cobro: si el cliente hizo dos, cargá la segunda en otro cobro'
      USING ERRCODE = '22023';
  END IF;
END
$function$;
REVOKE ALL ON FUNCTION public._cobro_reparto_metodos(jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._cobro_reparto_aplicar(
  p_cliente_id bigint, p_sucursal_id bigint, p_pedido_ids bigint[], p_metodos jsonb, p_fecha date,
  p_notas text, p_referencia text, p_cobrado_por uuid,
  p_chofer uuid DEFAULT NULL, p_dia date DEFAULT NULL, p_saltear boolean DEFAULT false, p_no_pagar bigint DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal_id bigint := p_sucursal_id;
  v_usuario     uuid   := auth.uid();
  v_ids         bigint[];
  v_tomadas     bigint[];
  v_vistas      int := 0;
  m_forma       text[];
  m_monto       numeric[];
  v_cobrado     numeric;
  v_b           record;
  -- Las boletas elegidas, por fecha (las otras cobrables las paga lo de más, _cobro_reparto_pagar_otras).
  b_id          bigint[] := '{}';
  b_falta       numeric[] := '{}';
  b_resta       numeric[] := '{}';
  v_n_eleg      int := 0;
  v_debe        numeric := 0;
  p_b           bigint[] := '{}';
  p_forma       text[] := '{}';
  p_monto       numeric[] := '{}';
  p_red         numeric[] := '{}';
  x_forma       text[] := '{}';
  x_monto       numeric[] := '{}';
  -- P5 y N3: lo que lo de más pagó de las otras boletas cobrables (pagos a cuenta).
  v_o           record;
  o_b           bigint[] := '{}';
  o_monto       numeric[] := '{}';
  o_pago        bigint[] := '{}';
  y_forma       text[];
  y_monto       numeric[];
  i             int;
  j             int;
  k             int;
  v_resta_m     numeric;
  v_toma        numeric;
  v_corto       numeric := 0;
  v_sobra       numeric := 0;
  v_margen      numeric;
  v_redondeo    numeric := 0;
  v_se_puede    boolean;
  v_choferes    uuid[];
  v_cobrador    uuid;
  v_pago_id     bigint;
  v_pago_ids    bigint[] := '{}';
  v_notas       text := NULLIF(trim(p_notas), '');
  v_referencia  text := NULLIF(trim(p_referencia), '');
  -- #1750: el número que comparten los pagos de este cobro (pagos.cobro_id).
  v_cobro_id    bigint;
BEGIN
  -- El corazón de cobrar_en_reparto: toma las boletas, reparte la plata y escribe los pagos. Quien la llama ya
  -- validó quién cobra, la fecha y las boletas. Con p_chofer y p_dia, la caja es la de ese chofer y las boletas que
  -- «se llevan» son las de su hoja de ese día; sin ellos, los de la sesión y hoy.
  -- p_saltear: una elegida que ya no se cobra (paga, cancelada, vale, que no salió) no lo rechaza, no recibe nada (un
  -- cobro para revisar que se acepta: lo que no va a una boleta queda a favor). Una que está en la calle la recibe aunque
  -- la lleve otro: es la que el chofer dijo que cobró, y quien acepta ya lo miró.
  -- p_no_pagar: la que esa parada dice que no se entregó. Lo de más no la paga.
  v_ids := ARRAY(SELECT DISTINCT x FROM unnest(p_pedido_ids) x WHERE x IS NOT NULL ORDER BY x);
  SELECT array_agg(m.forma ORDER BY m.orden), array_agg(m.monto ORDER BY m.orden), sum(m.monto)
    INTO m_forma, m_monto, v_cobrado
    FROM public._cobro_reparto_metodos(p_metodos) m;

  -- El orden global antes de mirar cuánto falta (como registrar_pago_cliente_fifo_impl): las
  -- elegidas y todas las boletas abiertas del cliente, por id (lo de más las puede pagar: toma de
  -- más, nunca de menos); después sus rutas y los créditos sueltos del cliente, como todo cobro. B6
  -- (revisión): sólo las del cliente; una elegida de otro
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
    v_vistas := v_vistas + 1;
    IF v_b.cliente_id IS DISTINCT FROM p_cliente_id THEN
      RAISE EXCEPTION 'La boleta #% no es de este cliente', v_b.id USING ERRCODE = '22023';
    END IF;
    CONTINUE WHEN p_saltear AND (v_b.estado IN ('cancelado', 'anulado') OR v_b.tipo_factura IS NOT DISTINCT FROM 'VB'
                                 OR v_b.total - v_b.pagado <= 0
                                 OR v_b.estado NOT IN ('entregado', 'asignado'));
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
    IF NOT p_saltear AND NOT public._cobro_reparto_cobrable(v_b.id, v_b.estado, p_chofer, p_dia) THEN
      RAISE EXCEPTION 'La boleta #% no se cobra en el reparto: todavía no salió', v_b.id USING ERRCODE = '22023';
    END IF;
    b_id      := b_id || v_b.id;
    b_falta   := b_falta || (v_b.total - v_b.pagado);
    b_resta   := b_resta || (v_b.total - v_b.pagado);
    v_debe    := v_debe + (v_b.total - v_b.pagado);
    IF v_b.transportista_id IS NOT NULL AND NOT (v_b.transportista_id = ANY (COALESCE(v_choferes, '{}'))) THEN
      v_choferes := COALESCE(v_choferes, '{}') || v_b.transportista_id;
    END IF;
  END LOOP;
  IF v_vistas <> cardinality(v_ids) THEN
    RAISE EXCEPTION 'Boleta no encontrada' USING ERRCODE = 'P0002';
  END IF;
  v_n_eleg := cardinality(b_id);

  -- T4 (D1 de #1507): de qué caja es el cobro. El chofer, la suya; el admin elige; el encargado,
  -- la suya o la del chofer de las boletas (si son de uno solo).
  -- Con el chofer dado (una parada, un cobro para revisar), es de la suya.
  v_cobrador := COALESCE(p_chofer,
                  public._cobrador_de_cobro(p_cobrado_por, v_sucursal_id,
                    CASE WHEN cardinality(v_choferes) = 1 THEN v_choferes[1] END));

  -- El reparto: cada forma, en su orden, a las boletas elegidas.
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

  -- #1750: desde acá se escriben pagos; todos los de este cobro llevan el mismo cobro_id.
  v_cobro_id := nextval('public.pagos_cobro_id_seq');

  -- P5: lo de más paga las otras boletas cobrables del cliente, por fecha (PA: una que no salió no). Lo
  -- que sobra después es lo que puede ir al redondeo o quedar a favor.
  IF v_sobra > 0 THEN
    v_sobra := 0;
    y_forma := '{}';
    y_monto := '{}';
    FOR j IN 1 .. cardinality(x_forma) LOOP
      FOR v_o IN
        SELECT * FROM public._cobro_reparto_pagar_otras(p_cliente_id, v_sucursal_id, array_remove(b_id || p_no_pagar, NULL), x_monto[j], x_forma[j],
                                                         p_fecha, v_referencia, v_notas, v_usuario, v_cobrador, NULL, v_cobro_id,
                                                         p_chofer, p_dia)
      LOOP
        o_b     := o_b || v_o.o_pedido_id;
        o_monto := o_monto || v_o.o_monto;
        o_pago  := o_pago || v_o.o_pago_id;
        x_monto[j] := x_monto[j] - v_o.o_monto;
      END LOOP;
      IF x_monto[j] > 0 THEN
        y_forma := y_forma || x_forma[j];
        y_monto := y_monto || x_monto[j];
        v_sobra := v_sobra + x_monto[j];
      END IF;
    END LOOP;
    x_forma := y_forma;
    x_monto := y_monto;
  END IF;

  v_margen := COALESCE((SELECT pc.margen_redondeo_cobro FROM politicas_comerciales pc
                         WHERE pc.sucursal_id = v_sucursal_id), 70);

  IF v_sobra > 0 THEN
    -- PB, de más: si sobra, todas las cobrables quedaron pagas (lo de más las pagó). Dentro del
    -- margen, en efectivo, y con un pago en efectivo de una boleta elegida (N3: el de una no elegida es
    -- a cuenta y no lleva redondeo): redondeo sobre el último.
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
    -- PB, de menos (decisión del dueño 02/12): el redondeo va directo, sin usar el saldo a favor suelto del
    -- cliente (el saldo a favor se aplica solo al crear un pedido; si quedó suelto, lo imputa el admin a
    -- mano). Se redondea si entra en el margen y cada boleta elegida que queda debiendo tiene un pago en
    -- efectivo de este cobro (el redondeo va sobre él); si no, quedan debiendo.
    v_se_puede := v_corto <= v_margen;
    FOR i IN 1 .. v_n_eleg LOOP
      IF b_resta[i] > 0 THEN
        k := NULL;
        FOR j IN 1 .. cardinality(p_b) LOOP
          IF p_b[j] = b_id[i] AND p_forma[j] = 'efectivo' THEN k := j; END IF;
        END LOOP;
        IF k IS NULL THEN v_se_puede := false; END IF;
      END IF;
    END LOOP;
    IF v_se_puede THEN
      FOR i IN 1 .. v_n_eleg LOOP
        IF b_resta[i] > 0 THEN
          k := NULL;
          FOR j IN 1 .. cardinality(p_b) LOOP
            IF p_b[j] = b_id[i] AND p_forma[j] = 'efectivo' THEN k := j; END IF;
          END LOOP;
          p_monto[k] := p_monto[k] + b_resta[i];
          p_red[k]   := p_red[k] - b_resta[i];
        END IF;
      END LOOP;
      v_redondeo := -v_corto;
    END IF;
  END IF;

  -- Los pagos sobre las boletas, de la caja de quien cobró.
  FOR j IN 1 .. cardinality(p_b) LOOP
    INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, referencia, notas,
                       usuario_id, sucursal_id, cobrado_por, redondeo, cobro_id)
    VALUES (p_cliente_id, p_b[j], p_monto[j], p_forma[j], p_fecha, v_referencia, v_notas,
            v_usuario, v_sucursal_id, v_cobrador, p_red[j], v_cobro_id)
    RETURNING id INTO v_pago_id;
    v_pago_ids := v_pago_ids || v_pago_id;
  END LOOP;
  v_pago_ids := v_pago_ids || o_pago;

  -- P5: lo que sobra queda a favor del cliente, como un pago a cuenta de la caja de quien cobró.
  -- PA: no paga por FIFO las boletas que no salieron (_aplicar_credito_pagos no mira el estado).
  FOR j IN 1 .. cardinality(x_forma) LOOP
    INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, referencia, notas,
                       usuario_id, sucursal_id, a_cuenta, cobrado_por, cobro_id)
    VALUES (p_cliente_id, NULL, x_monto[j], x_forma[j], p_fecha, v_referencia,
            COALESCE(v_notas || ' ', '') || '[saldo a favor]',
            v_usuario, v_sucursal_id, true, v_cobrador, v_cobro_id)
    RETURNING id INTO v_pago_id;
    v_pago_ids := v_pago_ids || v_pago_id;
  END LOOP;

  RETURN jsonb_build_object(
    'success',        true,
    'cliente_id',     p_cliente_id,
    'cobrado',        v_cobrado,
    'debe',           v_debe,
    'redondeo',       v_redondeo,
    'a_favor',        v_sobra,
    'cobrado_por',    v_cobrador,
    'pago_ids',       to_jsonb(v_pago_ids),
    'cobro_id',       v_cobro_id,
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
                FROM unnest(o_b, o_monto) AS u(pb, pm)
               GROUP BY u.pb) f), '[]'::jsonb)
  );
END
$function$;
COMMENT ON FUNCTION public._cobro_reparto_aplicar(bigint, bigint, bigint[], jsonb, date, text, text, uuid, uuid, date, boolean, bigint) IS
  'El reparto de un cobro entre las boletas de un cliente (redondeo, lo de más a las otras cobrables por fecha, el resto a favor). La usan cobrar_en_reparto_impl, terminar_parada y resolver_cobro_para_revisar: un camino nuevo que cobre en el reparto la llama, no copia la cuenta.';
REVOKE ALL ON FUNCTION public._cobro_reparto_aplicar(bigint, bigint, bigint[], jsonb, date, text, text, uuid, uuid, date, boolean, bigint)
  FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.cobrar_en_reparto_impl(p_cliente_id bigint, p_pedido_ids bigint[], p_metodos jsonb, p_fecha date, p_notas text DEFAULT NULL::text, p_referencia text DEFAULT NULL::text, p_cobrado_por uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal_id bigint := public.current_sucursal_id();
  v_usuario     uuid   := auth.uid();
  v_hoy         date   := public._tablero_hoy();
  v_ids         bigint[];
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

  -- Las formas, validadas (y otra vez al repartir).
  PERFORM 1 FROM public._cobro_reparto_metodos(p_metodos);

  IF p_fecha IS NULL THEN
    RAISE EXCEPTION 'La fecha del pago es obligatoria' USING ERRCODE = '22023';
  END IF;
  IF p_fecha > v_hoy THEN
    RAISE EXCEPTION 'La fecha del pago (%) no puede ser futura', to_char(p_fecha, 'DD/MM/YYYY')
      USING ERRCODE = '22023';
  END IF;
  IF public._fecha_cobro_fuera_de_rango(p_fecha, v_sucursal_id) IS NOT NULL THEN
    RAISE EXCEPTION '%', public._fecha_cobro_fuera_de_rango(p_fecha, v_sucursal_id) USING ERRCODE = '42501';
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

  RETURN public._cobro_reparto_aplicar(p_cliente_id, v_sucursal_id, v_ids, p_metodos, p_fecha, p_notas, p_referencia,
                                       p_cobrado_por);
END
$function$
;

-- ---------------------------------------------------------------------------
-- Poscondiciones.
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  v text;
BEGIN
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('_caja_en_uso', 'pagos_en_caja', '_cobro_reparto_lleva', '_cobro_reparto_cobrable',
                       '_cobro_reparto_pagar_otras', '_cobro_reparto_metodos', '_cobro_reparto_aplicar', 'cobrar_en_reparto_impl')
     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN chofer 1 · una función de server quedó al alcance de la app: %', v;
  END IF;
  -- El orden de los triggers: si alguien renombra uno, la caja se mira antes de tomarla.
  IF (SELECT array_agg(t.tgname::text ORDER BY t.tgname COLLATE "C") FROM pg_trigger t
       WHERE t.tgrelid = 'public.pagos'::regclass
         AND t.tgname IN ('trg_pagos_zz_cobrado_por', 'trg_pagos_zz_en_caja', 'trg_pagos_zzz_guard_fecha_cerrada'))
     IS DISTINCT FROM ARRAY['trg_pagos_zz_cobrado_por', 'trg_pagos_zz_en_caja', 'trg_pagos_zzz_guard_fecha_cerrada'] THEN
    RAISE EXCEPTION 'mig NNN chofer 1 · los triggers de pagos no quedaron en el orden que necesita la caja';
  END IF;
END
$post$;

NOTIFY pgrst, 'reload schema';

COMMIT;
