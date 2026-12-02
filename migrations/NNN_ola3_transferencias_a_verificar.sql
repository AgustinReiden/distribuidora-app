-- =========================================================================
-- NNN · OLA 3 · LAS TRANSFERENCIAS SE VERIFICAN (parte «transferencias» de #1730)
-- (ola 3 de #1603, #1690; la parte «efectivo» es la 565)
--
-- Se aplica en LF, sobre la 565. Ensayo: scripts/test-ola3-transferencias-a-verificar.sql (sin esta
-- migración falla; con ella, ENSAYO OK).
--
-- Decisiones del dueño (30/11, comentarios de #1730) que aplica:
--   · Todo cobro por transferencia nace «a verificar»: una fila de transferencias_verificacion por
--     transferencia (los pagos raíz de forma 'transferencia' que entran en la misma transacción, del
--     mismo cliente, quien cobró, fecha y referencia son UNA transferencia: el FIFO de la ficha o un
--     cobro de varias boletas parten una transferencia en varias filas de pagos). La pone el trigger
--     trg_pagos_transferencia_a_verificar: ningún camino de cobro la tiene que acordarse.
--   · La rendición del efectivo cierra igual: nada de esto toca _rendicion_efectivo_a_entregar ni el
--     cierre (la transferencia no es efectivo).
--   · La lista «Transferencias a verificar» (transferencias_a_verificar(), admin y encargado de la
--     sucursal activa) y marcar_transferencia(): «Entró» o «No entró».
--   · El aviso: dias_aviso_transferencia de politicas_comerciales (reservado: lo lee la oficina por
--     politica_comercial_reservada(); lo cambia sólo el admin con actualizar_dias_aviso_transferencia).
--   · «No entró»: el ADMIN decide cada vez quién la debe. (a) 'cliente': se borran los pagos vivos de esa
--     transferencia (y sus pedazos) y las boletas vuelven a deber; la foto de lo borrado queda en
--     pagos_anulados. (b) 'chofer': se le carga a quien cobró, en su cuenta de Personal, un movimiento
--     por lo que sigue cobrado de esa transferencia (ver la recomendación abajo).
--
-- Decisiones del dueño del 01/12 (aceptó las recomendaciones R1 a R6 tal cual):
--   R1 · Mientras está a verificar, la transferencia cuenta como cobrada (saldo del cliente, estado de la
--        boleta, comisión): es lo de hoy. Sólo «No entró» con 'cliente' la saca.
--   R2 · X por defecto: 3 días (el ejemplo del dueño), de 1 a 60.
--   R3 · «No entró» con la rendición ya confirmada o el día de la caja cerrado: se puede igual (la
--        transferencia no es efectivo y la rendición cerró sin esperarla, decisión 2). La foto de la
--        rendición confirmada no cambia (sigue mostrando el cobro); el pago vivo se borra.
--   R4 · Las transferencias que ya existen no entran a la lista (nacen a verificar sólo las nuevas).
--   R5 · El encargado marca «No entró» sin elegir: queda «No entró · falta que decida un admin». Sólo el
--        admin elige 'cliente' o 'chofer' (y sólo el admin pasa a «Entró» una que se marcó «No entró»).
--   R6 · 'chofer' va a su cuenta de Personal como un movimiento 'ajuste' negativo con la nota, NO como una
--        línea de rendicion_faltantes ni un movimiento 'faltante' con la rendición: esos restan del
--        efectivo a entregar de una rendición que ya cerró (y que la 565 obliga a cuadrar exacto). La
--        rendición del cobro queda anotada en la fila (quien cobró y la fecha). Sin ficha de empleado
--        activa de quien cobró, se rechaza diciendo que hay que darlo de alta en Personal.
--
-- Decisiones del dueño del 01/12 (segunda tanda):
--   R7 · Si aparece la plata, el admin deshace un «No entró» ya decidido (deshacer_no_entro_transferencia,
--        con motivo): el cargo a quien cobró se revierte; los pagos del cliente vuelven a sus boletas hasta lo
--        que deben, y lo que sobra queda a favor.
--   R8 · «Quien cobró» es quien registró el cobro, con ficha activa en Personal; lo de un admin sólo lo
--        puede deber el cliente. R13 (02/12): si la oficina cargó el cobro de un chofer, lo debe el chofer.
--        Lo define pagos.cobrado_por (la caja del cobro) y, si no hay, quien lo registró
--        (_transferencia_quien_debe).
--   R9 · Un encargado no marca una transferencia que registró él; el admin sí.
--   R10· El cargo a quien cobró sigue a lo vivo: una salvedad lo baja, su anulación lo vuelve a subir
--        (trg_pagos_zz_transferencia_cargo marca y trg_transferencias_cargo_al_confirmar, diferido, ajusta
--        lo que cambió al confirmar). Personal
--        no revierte ni borra esos movimientos (trg_empleado_movimientos_transferencia).
--   R11· Cada cobro de una boleta se verifica solo (no se juntan dos de la misma boleta).
--   R14 (02/12): a un empleado dado de baja el cargo no se le mueve; queda en cargo_sin_ajustar.
--   R15 (02/12): al deshacer «la debe el cliente», lo que sobra se aplica a sus boletas abiertas (FIFO).
--   R16 (02/12): vuelve la transferencia entera, también lo que una salvedad recortó (sólo eso:
--        _transferencia_recortado); anular después esa salvedad no lo repone otra vez
--        (repuesta_hasta_pago_id) y aplica por FIFO lo suelto que volvió: el estado final no depende del orden.
--   R17 (02/12): R13 se queda así: manda pagos.cobrado_por tal como se cargó (si la oficina se puso a sí
--        misma, es de ese encargado; si es un admin, sólo el cliente), nunca el transportista de la boleta.
--   R18 (02/12): lo que una NC de venta le bajó a un pago de la transferencia vuelve como R16. En este
--        sistema la NC no baja ningún cobro por transferencia (nace como su propio crédito y va a favor por
--        FIFO; sólo devuelve adelantos de sueldo): no hay nada que sumar, y sumarla la contaría dos veces.
--
-- Decisión del dueño del 02/12 (la regla 7b): anular una salvedad que había recortado un cobro de una
-- transferencia «No entró · la debe el cliente» no repone ese cobro (anular_salvedad, 7b).
--
-- PREMISAS: el md5 de prosrc de politica_comercial_reservada() y de anular_salvedad() (los de prod el
-- 01/12, tras la 565), que 'transferencia' sea una forma de pago y que nada de lo nuevo exista.
--
-- LOCKS: ACCESS EXCLUSIVE breve sobre politicas_comerciales (ADD COLUMN con default constante) y SHARE
-- ROW EXCLUSIVE sobre pagos (CREATE TRIGGER), con lock_timeout. Orden de marcar_transferencia: el
-- empleado (si es 'chofer'), las boletas por id, la transferencia y los pagos por id: el de un cobro es
-- la boleta y después el pago (y el trigger toca la transferencia después del pago).
--
-- Revertir: DROP TRIGGER trg_pagos_transferencia_a_verificar ON pagos; anular_salvedad a su cuerpo de
-- antes (está en el ledger); DROP de las funciones nuevas y de las dos tablas; politica_comercial_reservada() sin dias_aviso_transferencia (DROP y CREATE, su cuerpo
-- está en el ledger); DROP COLUMN politicas_comerciales.dias_aviso_transferencia. Los pagos que borró un
-- «No entró · cliente» están en transferencias_verificacion.pagos_anulados (bajarla antes de borrarla).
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
    ('public.politica_comercial_reservada()', '01091e1286a85ff0cb8e7b2500023a24'),
    ('public.anular_salvedad(bigint,text,text)', '86f84966d10d8eb260858bfe3dfcd873')
  ) AS t(f, h)
  LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM public.formas_pago() f WHERE f.forma = 'transferencia' AND f.se_registra AND f.dineraria) THEN
    RAISE EXCEPTION 'mig NNN · transferencia ya no es una forma de pago dineraria';
  END IF;

  IF to_regclass('public.transferencias_verificacion') IS NOT NULL
     OR to_regclass('public.transferencia_pagos') IS NOT NULL
     OR to_regprocedure('public._transferencia_a_verificar()') IS NOT NULL
     OR to_regprocedure('public._transferencias_corte_pago_id()') IS NOT NULL
     OR to_regclass('public.transferencia_movimientos') IS NOT NULL
     OR to_regprocedure('public._transferencia_ajustar_cargo(bigint)') IS NOT NULL
     OR to_regprocedure('public._transferencia_cargo_sigue_lo_vivo()') IS NOT NULL
     OR to_regprocedure('public.deshacer_no_entro_transferencia(bigint,text)') IS NOT NULL
     OR to_regprocedure('public._transferencia_dia_abierto(bigint,uuid,date)') IS NOT NULL
     OR to_regprocedure('public._transferencia_quien_debe(uuid,uuid)') IS NOT NULL
     OR to_regprocedure('public._transferencia_cargo_al_confirmar()') IS NOT NULL
     OR to_regprocedure('public._transferencia_recortado(bigint)') IS NOT NULL
     OR to_regprocedure('public._transferencia_movimiento_no_se_toca()') IS NOT NULL
     OR to_regprocedure('public.transferencias_a_verificar(boolean)') IS NOT NULL
     OR to_regprocedure('public.marcar_transferencia(bigint,text,text,text)') IS NOT NULL
     OR to_regprocedure('public.actualizar_dias_aviso_transferencia(integer)') IS NOT NULL
     OR EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                 AND table_name = 'politicas_comerciales' AND column_name = 'dias_aviso_transferencia') THEN
    RAISE EXCEPTION 'mig NNN · las transferencias a verificar ya existen';
  END IF;
END
$premisas$;

-- -------------------------------------------------------------------------
-- 1 · X: los días sin verificar después de los que avisa (R2: 3 por defecto)
-- -------------------------------------------------------------------------
ALTER TABLE public.politicas_comerciales ADD COLUMN dias_aviso_transferencia integer NOT NULL DEFAULT 3;
ALTER TABLE public.politicas_comerciales ADD CONSTRAINT politicas_dias_aviso_transferencia_rango
  CHECK (dias_aviso_transferencia >= 1 AND dias_aviso_transferencia <= 60);
COMMENT ON COLUMN public.politicas_comerciales.dias_aviso_transferencia IS
  'Ola 3 (#1730): una transferencia que lleva estos días sin verificar se avisa. Reservado (politica_comercial_reservada); lo cambia el admin.';
-- Reservado: authenticated lee la tabla columna por columna y ésta nace sin GRANT (no es de vender).

-- -------------------------------------------------------------------------
-- 2 · Las tablas (sólo de server: sin grants ni policies; se leen y escriben por RPC)
-- -------------------------------------------------------------------------
-- Sin FK a perfiles a propósito (embeds) ni a pagos (el pago se borra y la transferencia queda).
CREATE TABLE public.transferencias_verificacion (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sucursal_id        bigint NOT NULL REFERENCES public.sucursales(id),
  cliente_id         bigint NOT NULL,
  -- La caja del cobro (pagos.cobrado_por): da el día de su rendición.
  cobrado_por        uuid,
  -- R8: quien registró el cobro (pagos.usuario_id). Es «quien cobró» para deberla y para R9.
  registrado_por     uuid,
  fecha              date NOT NULL,
  referencia         text,
  monto              numeric(14,2) NOT NULL,
  -- La transacción que la cargó: los pagos raíz de una misma transferencia entran en una.
  txid               bigint NOT NULL,
  estado             text NOT NULL DEFAULT 'a_verificar',
  verificada_por     uuid,
  verificada_at      timestamptz,
  no_entro_por       uuid,
  no_entro_at        timestamptz,
  decision           text,
  decidida_por       uuid,
  decidida_at        timestamptz,
  observacion        text,
  movimiento_id      bigint UNIQUE REFERENCES public.empleado_movimientos(id),
  pagos_anulados     jsonb,
  -- R10: lo vivo que refleja el cargo a quien cobró (se ajusta por lo que cambia desde acá).
  cargo_vivo         numeric(14,2),
  -- R14: lo que el cargo no siguió porque quien la debe está dado de baja (lo vivo menos lo cargado), y
  -- cuándo. NULL: el cargo está al día.
  cargo_sin_ajustar     numeric(14,2),
  cargo_sin_ajustar_at  timestamptz,
  -- R10: un pago de esta transferencia cambió en la transacción; el ajuste corre al confirmar.
  cargo_revisar         boolean NOT NULL DEFAULT false,
  -- R7: un «No entró» decidido que se deshizo porque apareció la plata (pasa a «Entró»).
  decision_revertida text,
  revertida_por      uuid,
  revertida_at       timestamptz,
  revertida_motivo   text,
  pagos_repuestos    jsonb,
  -- R16: el último pago que existía al deshacer «la debe el cliente». Un recorte de salvedad de un pago de
  -- hasta acá ya volvió con la transferencia entera: anular esa salvedad no lo repone otra vez.
  repuesta_hasta_pago_id bigint,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transferencias_verificacion_monto CHECK (monto > 0 AND monto <> 'NaN'::numeric),
  CONSTRAINT transferencias_verificacion_estado CHECK (estado IN ('a_verificar', 'entro', 'no_entro')),
  CONSTRAINT transferencias_verificacion_decision CHECK (decision IS NULL OR decision IN ('cliente', 'chofer')),
  CONSTRAINT transferencias_verificacion_entro CHECK ((estado = 'entro') = (verificada_at IS NOT NULL)),
  CONSTRAINT transferencias_verificacion_no_entro CHECK ((estado = 'no_entro') = (no_entro_at IS NOT NULL)),
  CONSTRAINT transferencias_verificacion_decidida CHECK (
    (decision IS NULL) = (decidida_at IS NULL)
    AND (decision IS NULL OR estado = 'no_entro')
    AND ((decision = 'chofer') = (movimiento_id IS NOT NULL))
    AND (decision IS DISTINCT FROM 'cliente' OR pagos_anulados IS NOT NULL)
    AND ((decision = 'chofer') = (cargo_vivo IS NOT NULL))
    AND (cargo_vivo IS NULL OR (cargo_vivo >= 0 AND cargo_vivo <> 'NaN'::numeric))
    AND (cargo_sin_ajustar IS NULL OR cargo_sin_ajustar <> 'NaN'::numeric)
    AND ((cargo_sin_ajustar IS NULL) = (cargo_sin_ajustar_at IS NULL))),
  CONSTRAINT transferencias_verificacion_revertida CHECK (
    (revertida_at IS NULL) = (decision_revertida IS NULL)
    AND (revertida_at IS NULL) = (revertida_motivo IS NULL)
    AND (revertida_at IS NULL OR (estado = 'entro' AND btrim(revertida_motivo) <> ''
                                  AND decision_revertida IN ('cliente', 'chofer'))))
);
CREATE INDEX transferencias_verificacion_pendientes ON public.transferencias_verificacion (sucursal_id, estado, fecha);
CREATE INDEX transferencias_verificacion_txid ON public.transferencias_verificacion (txid);
ALTER TABLE public.transferencias_verificacion ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.transferencias_verificacion FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.transferencias_verificacion IS
  'Ola 3 (#1730): cada cobro por transferencia, a verificar contra el banco («Entró» / «No entró»). Sólo de server.';

-- Qué pagos raíz son de cada transferencia. Sin FK a pagos: el pago se borra y el vínculo queda.
CREATE TABLE public.transferencia_pagos (
  pago_id          bigint PRIMARY KEY,
  transferencia_id bigint NOT NULL REFERENCES public.transferencias_verificacion(id) ON DELETE CASCADE
);
CREATE INDEX transferencia_pagos_transferencia ON public.transferencia_pagos (transferencia_id);
ALTER TABLE public.transferencia_pagos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.transferencia_pagos FROM PUBLIC, anon, authenticated;

-- Los movimientos de Personal que carga una transferencia «la debe quien cobró»: el cargo y sus ajustes
-- (R10). Lo cargado es la suma de estos y de sus reversiones (revierte_id).
CREATE TABLE public.transferencia_movimientos (
  movimiento_id    bigint PRIMARY KEY REFERENCES public.empleado_movimientos(id),
  transferencia_id bigint NOT NULL REFERENCES public.transferencias_verificacion(id)
);
CREATE INDEX transferencia_movimientos_transferencia ON public.transferencia_movimientos (transferencia_id);
ALTER TABLE public.transferencia_movimientos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.transferencia_movimientos FROM PUBLIC, anon, authenticated;

CREATE TRIGGER audit_transferencias_verificacion
  AFTER INSERT OR DELETE ON public.transferencias_verificacion
  FOR EACH ROW EXECUTE FUNCTION public.audit_log_changes();
-- La marca de R10 (cargo_revisar) es interna: un cambio sólo de ella no se audita.
CREATE TRIGGER audit_transferencias_verificacion_upd
  AFTER UPDATE ON public.transferencias_verificacion
  FOR EACH ROW WHEN ((to_jsonb(OLD) - 'cargo_revisar') IS DISTINCT FROM (to_jsonb(NEW) - 'cargo_revisar'))
  EXECUTE FUNCTION public.audit_log_changes();

-- -------------------------------------------------------------------------
-- 3 · El corte: sólo nace a verificar un pago creado después de esta migración (R4). Una transferencia
--     de antes no entra a la lista porque alguien le corrija la forma.
-- -------------------------------------------------------------------------
DO $corte$
BEGIN
  EXECUTE format($f$
    CREATE FUNCTION public._transferencias_corte_pago_id()
     RETURNS bigint
     LANGUAGE sql
     IMMUTABLE
     SET search_path = public, pg_temp
    AS 'SELECT %s::bigint'
  $f$, (SELECT COALESCE(max(id), 0) FROM public.pagos));
END
$corte$;
REVOKE ALL ON FUNCTION public._transferencias_corte_pago_id() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._transferencias_corte_pago_id() TO service_role;

-- -------------------------------------------------------------------------
-- 3b · Quién la debe si no entró y no es el cliente (R8 del 01/12, afinada por R13 del 02/12): quien tuvo
--      la plata. Es pagos.cobrado_por, la caja del cobro (T4: se fija al cobrar y es la rendición a la que
--      va), cuando no es quien lo registró: la oficina que carga el cobro de un chofer (la carga masiva, la
--      rendición) se lo deja a él. Si quien registró es quien cobró (un preventista o un encargado para sí
--      mismo, sin chofer detrás), es él. Si ése es un admin, sólo la puede deber el cliente (marcar lo
--      rechaza). Se usa lo guardado al nacer la transferencia: corregir después quién cobró no la cambia.
-- -------------------------------------------------------------------------
CREATE FUNCTION public._transferencia_quien_debe(p_cobrado_por uuid, p_registrado_por uuid)
 RETURNS uuid
 LANGUAGE sql
 IMMUTABLE
 SET search_path = public, pg_temp
AS $f$
  SELECT COALESCE(p_cobrado_por, p_registrado_por);
$f$;
REVOKE ALL ON FUNCTION public._transferencia_quien_debe(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._transferencia_quien_debe(uuid, uuid) TO service_role;

-- -------------------------------------------------------------------------
-- 4 · El trigger: un cobro por transferencia nace a verificar
-- -------------------------------------------------------------------------
-- Un pago raíz (sin pago_origen_id), posterior al corte, que no viene de saldo a favor ni de una NC. Los
-- pedazos son la plata de su raíz: van con ella. Se agrupan los de la misma transacción, cliente, quien
-- cobró, quien registró, fecha y referencia, salvo dos de la MISMA boleta (R11: cada cobro de una boleta
-- se verifica solo; dos renglones de transferencia de una boleta son dos). Un pago que pasa a
-- transferencia nace a verificar; uno que deja de serlo sale de la que estaba a verificar, salvo que tenga
-- pedazos vivos por transferencia (esa plata se sigue verificando). Un pago que se borra (la salvedad, el
-- admin) deja el vínculo: su transferencia queda con plata viva 0, fuera de la lista, y la reposición de
-- anular_salvedad o de R7 vuelve a ella (app.transferencia_repone).
CREATE FUNCTION public._transferencia_a_verificar()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $f$
DECLARE
  v_t      public.transferencias_verificacion%ROWTYPE;
  v_id     bigint;
  v_repone bigint;
BEGIN
  -- Sale: el pago deja de ser transferencia (corregir la forma).
  IF TG_OP = 'UPDATE' AND COALESCE(NEW.forma_pago, '') <> 'transferencia' THEN
    SELECT t.* INTO v_t
      FROM transferencia_pagos tp JOIN transferencias_verificacion t ON t.id = tp.transferencia_id
     WHERE tp.pago_id = OLD.id;
    IF FOUND AND v_t.estado = 'a_verificar'
       AND NOT EXISTS (SELECT 1 FROM pagos p
                        WHERE p.pago_origen_id = OLD.id AND p.id <> OLD.id AND p.forma_pago = 'transferencia') THEN
      DELETE FROM transferencia_pagos WHERE pago_id = OLD.id;
      IF NOT EXISTS (SELECT 1 FROM transferencia_pagos WHERE transferencia_id = v_t.id) THEN
        DELETE FROM transferencias_verificacion WHERE id = v_t.id;
      ELSE
        UPDATE transferencias_verificacion SET monto = monto - OLD.monto WHERE id = v_t.id AND monto > OLD.monto;
      END IF;
    END IF;
    RETURN NULL;
  END IF;

  -- Entra: un pago raíz por transferencia, posterior al corte, que todavía no es de ninguna.
  IF NEW.forma_pago IS DISTINCT FROM 'transferencia'
     OR NEW.id <= public._transferencias_corte_pago_id()
     OR NEW.pago_origen_id IS NOT NULL
     OR COALESCE(NEW.de_saldo_a_favor, false)
     OR NEW.nota_credito_id IS NOT NULL
     OR NEW.monto IS NULL OR NOT (NEW.monto > 0)
     OR EXISTS (SELECT 1 FROM transferencia_pagos WHERE pago_id = NEW.id) THEN
    RETURN NULL;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.forma_pago IS NOT DISTINCT FROM 'transferencia' THEN
    RETURN NULL;
  END IF;

  -- La reposición de un cobro (anular_salvedad, o deshacer un «No entró» del cliente) es la misma plata:
  -- vuelve a la transferencia del pago de antes, sin sumar (el monto es lo que se dijo cobrar).
  v_repone := NULLIF(current_setting('app.transferencia_repone', true), '')::bigint;
  IF v_repone IS NOT NULL AND TG_OP = 'INSERT' THEN
    -- La reposición de un cobro de antes del corte tampoco nace a verificar (R4).
    IF v_repone <= public._transferencias_corte_pago_id() THEN
      RETURN NULL;
    END IF;
    SELECT tp.transferencia_id INTO v_id FROM transferencia_pagos tp WHERE tp.pago_id = v_repone;
    IF v_id IS NOT NULL THEN
      INSERT INTO transferencia_pagos (pago_id, transferencia_id) VALUES (NEW.id, v_id);
      RETURN NULL;
    END IF;
  END IF;

  SELECT t.id INTO v_id
    FROM transferencias_verificacion t
   WHERE t.txid = txid_current() AND t.estado = 'a_verificar'
     AND t.sucursal_id = NEW.sucursal_id AND t.cliente_id = NEW.cliente_id
     AND t.cobrado_por IS NOT DISTINCT FROM NEW.cobrado_por
     AND t.registrado_por IS NOT DISTINCT FROM NEW.usuario_id
     AND t.fecha = NEW.fecha
     AND t.referencia IS NOT DISTINCT FROM NULLIF(btrim(NEW.referencia), '')
     AND (NEW.pedido_id IS NULL
          OR NOT EXISTS (SELECT 1 FROM transferencia_pagos tp JOIN pagos p ON p.id = tp.pago_id
                          WHERE tp.transferencia_id = t.id AND p.pedido_id = NEW.pedido_id))
   ORDER BY t.id
   LIMIT 1;
  IF v_id IS NULL THEN
    INSERT INTO transferencias_verificacion (sucursal_id, cliente_id, cobrado_por, registrado_por, fecha, referencia, monto, txid)
    VALUES (NEW.sucursal_id, NEW.cliente_id, NEW.cobrado_por, NEW.usuario_id, NEW.fecha, NULLIF(btrim(NEW.referencia), ''),
            NEW.monto, txid_current())
    RETURNING id INTO v_id;
  ELSE
    UPDATE transferencias_verificacion SET monto = monto + NEW.monto WHERE id = v_id;
  END IF;
  INSERT INTO transferencia_pagos (pago_id, transferencia_id) VALUES (NEW.id, v_id);
  RETURN NULL;
END
$f$;
REVOKE ALL ON FUNCTION public._transferencia_a_verificar() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._transferencia_a_verificar() TO service_role;

CREATE TRIGGER trg_pagos_transferencia_a_verificar
  AFTER INSERT OR UPDATE OF forma_pago ON public.pagos
  FOR EACH ROW EXECUTE FUNCTION public._transferencia_a_verificar();

-- -------------------------------------------------------------------------
-- 5 · La plata viva de una transferencia: sus pagos (y los pedazos que salieron de ellos) que siguen
--     siendo transferencia. Una raíz que se corrigió a efectivo no cuenta; sus pedazos por transferencia sí.
-- -------------------------------------------------------------------------
CREATE FUNCTION public._transferencia_pagos_vivos(p_transferencia_id bigint)
 RETURNS TABLE(pago_id bigint, pedido_id bigint, monto numeric)
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $f$
  SELECT p.id::bigint, p.pedido_id::bigint, p.monto
    FROM pagos p
   WHERE p.forma_pago = 'transferencia'
     AND (p.id IN (SELECT tp.pago_id FROM transferencia_pagos tp WHERE tp.transferencia_id = p_transferencia_id)
          OR p.pago_origen_id IN (SELECT tp.pago_id FROM transferencia_pagos tp WHERE tp.transferencia_id = p_transferencia_id));
$f$;
REVOKE ALL ON FUNCTION public._transferencia_pagos_vivos(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._transferencia_pagos_vivos(bigint) TO service_role;

-- -------------------------------------------------------------------------
-- 5b · R10: lo cargado a quien cobró sigue a lo vivo. Si una salvedad baja lo cobrado de una transferencia
--      «la debe quien cobró», su cargo baja; si se anula, vuelve a subir. Un ajuste por lo que CAMBIÓ lo
--      vivo desde el último ajuste (cargo_vivo), no por la diferencia con lo cargado: una reversión hecha a
--      mano no se vuelve a cargar (además, Personal no deja revertir estos movimientos: 5c). Los de antes
--      no se tocan (pueden estar liquidados).
--
--      Corre al confirmar: el trigger de pagos (inmediato) sólo marca la transferencia (cargo_revisar), y un
--      constraint trigger diferido sobre transferencias_verificacion hace el ajuste. Así, un pago que se
--      parte (UPDATE de la raíz y después INSERT del pedazo, en _aplicar_credito_pagos,
--      desafectar_sobrepago_pedido o desimputar_pago) deja UN ajuste, y ninguno si al final lo vivo no
--      cambió; y pagos no queda con eventos diferidos pendientes (un ALTER TABLE pagos en la misma
--      transacción, como el de un ensayo, sigue andando). Toma la transferencia FOR UPDATE antes de leer:
--      dos salvedades a la vez no cargan doble.
--
--      Liquidación: la salvedad tiene la boleta tomada y el ajuste pide el empleado (la FK); la liquidación
--      toma el empleado y después las boletas. Para no quedar en deadlock, el empleado se pide NOWAIT: si
--      lo tiene una liquidación, se rechaza con 40001 y el reintento (con la liquidación ya hecha) entra.
--      Lo prueba scripts/concurrencia/tv-cargo-y-liquidacion.sh. liquidar_empleado no cambia.
-- -------------------------------------------------------------------------
CREATE FUNCTION public._transferencia_ajustar_cargo(p_transferencia_id bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $f$
DECLARE
  v_t        public.transferencias_verificacion%ROWTYPE;
  v_empleado bigint;
  v_vivo     numeric;
  v_delta    numeric;
  v_mov      bigint;
BEGIN
  SELECT * INTO v_t FROM transferencias_verificacion WHERE id = p_transferencia_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v_t.cargo_revisar THEN
    UPDATE transferencias_verificacion SET cargo_revisar = false WHERE id = p_transferencia_id;
  END IF;
  IF v_t.decision IS DISTINCT FROM 'chofer' THEN
    RETURN;
  END IF;
  SELECT COALESCE(sum(v.monto), 0) INTO v_vivo FROM public._transferencia_pagos_vivos(p_transferencia_id) v;
  v_delta := round(v_vivo - v_t.cargo_vivo, 2);
  SELECT m.empleado_id INTO v_empleado FROM empleado_movimientos m WHERE m.id = v_t.movimiento_id;
  -- R14 (decisión del dueño 02/12): a un empleado dado de baja el cargo no se le mueve (ni para abajo ni
  -- para arriba) y la salvedad no falla; queda anotado cuánto no siguió, para que el admin lo vea.
  IF NOT EXISTS (SELECT 1 FROM empleados e WHERE e.id = v_empleado AND e.activo) THEN
    UPDATE transferencias_verificacion
       SET cargo_sin_ajustar = NULLIF(v_delta, 0),
           cargo_sin_ajustar_at = CASE WHEN v_delta = 0 THEN NULL ELSE now() END
     WHERE id = p_transferencia_id;
    RETURN;
  END IF;
  IF v_delta = 0 THEN
    RETURN;
  END IF;
  BEGIN
    PERFORM 1 FROM empleados e WHERE e.id = v_empleado FOR KEY SHARE NOWAIT;
  EXCEPTION WHEN lock_not_available THEN
    RAISE EXCEPTION 'La ficha de quien cobró esta transferencia la está cambiando otra operación (una liquidación, un movimiento u otra transferencia): volvé a intentar en un momento'
      USING ERRCODE = '40001';
  END;
  INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, observacion, creado_por)
  VALUES (v_empleado, public._tablero_hoy(), 'ajuste', -v_delta,
          format('Transferencia que no entró (#%s): lo cobrado cambió de %s a %s (salvedad o su anulación)',
                 p_transferencia_id, public._plata_texto(v_t.cargo_vivo), public._plata_texto(v_vivo)),
          COALESCE(auth.uid(), v_t.decidida_por))
  RETURNING id INTO v_mov;
  INSERT INTO transferencia_movimientos (movimiento_id, transferencia_id) VALUES (v_mov, p_transferencia_id);
  UPDATE transferencias_verificacion
     SET cargo_vivo = v_vivo, cargo_sin_ajustar = NULL, cargo_sin_ajustar_at = NULL
   WHERE id = p_transferencia_id;
END
$f$;
REVOKE ALL ON FUNCTION public._transferencia_ajustar_cargo(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._transferencia_ajustar_cargo(bigint) TO service_role;

CREATE FUNCTION public._transferencia_cargo_sigue_lo_vivo()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $f$
DECLARE
  v_id bigint;
BEGIN
  FOR v_id IN
    SELECT DISTINCT tp.transferencia_id
      FROM transferencia_pagos tp
      JOIN transferencias_verificacion t ON t.id = tp.transferencia_id AND t.decision = 'chofer'
     WHERE tp.pago_id IN (CASE WHEN TG_OP <> 'INSERT' THEN OLD.id END,
                          CASE WHEN TG_OP <> 'INSERT' THEN OLD.pago_origen_id END,
                          CASE WHEN TG_OP <> 'DELETE' THEN NEW.id END,
                          CASE WHEN TG_OP <> 'DELETE' THEN NEW.pago_origen_id END)
     ORDER BY tp.transferencia_id
  LOOP
    -- Sólo la marca (una vez por transacción: si ya está, no hay otro UPDATE ni otro evento).
    UPDATE transferencias_verificacion SET cargo_revisar = true WHERE id = v_id AND NOT cargo_revisar;
  END LOOP;
  RETURN NULL;
END
$f$;
REVOKE ALL ON FUNCTION public._transferencia_cargo_sigue_lo_vivo() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._transferencia_cargo_sigue_lo_vivo() TO service_role;

CREATE TRIGGER trg_pagos_zz_transferencia_cargo
  AFTER INSERT OR DELETE OR UPDATE OF monto, forma_pago, pago_origen_id ON public.pagos
  FOR EACH ROW EXECUTE FUNCTION public._transferencia_cargo_sigue_lo_vivo();

CREATE FUNCTION public._transferencia_cargo_al_confirmar()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $f$
BEGIN
  PERFORM public._transferencia_ajustar_cargo(NEW.id);
  RETURN NULL;
END
$f$;
REVOKE ALL ON FUNCTION public._transferencia_cargo_al_confirmar() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._transferencia_cargo_al_confirmar() TO service_role;

-- Al confirmar: un ajuste por transacción y transferencia.
CREATE CONSTRAINT TRIGGER trg_transferencias_cargo_al_confirmar
  AFTER UPDATE OF cargo_revisar ON public.transferencias_verificacion
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.cargo_revisar)
  EXECUTE FUNCTION public._transferencia_cargo_al_confirmar();

-- -------------------------------------------------------------------------
-- 5c · Personal no revierte, no borra ni cambia un movimiento de una transferencia «la debe quien cobró»:
--      se deshace con «Apareció la plata» (deshacer_no_entro_transferencia, que fija app.transferencia_deshace).
-- -------------------------------------------------------------------------
CREATE FUNCTION public._transferencia_movimiento_no_se_toca()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $f$
DECLARE
  v_id bigint;
  v_t  bigint;
BEGIN
  IF current_setting('app.transferencia_deshace', true) = 'on' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  v_id := CASE WHEN TG_OP = 'INSERT' THEN NEW.revierte_id ELSE OLD.id END;
  IF v_id IS NOT NULL THEN
    SELECT tm.transferencia_id INTO v_t FROM transferencia_movimientos tm WHERE tm.movimiento_id = v_id;
    IF v_t IS NOT NULL THEN
      RAISE EXCEPTION 'Este movimiento es de una transferencia que no entró (#%): se deshace con «Apareció la plata» en Rendiciones', v_t
        USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$f$;
REVOKE ALL ON FUNCTION public._transferencia_movimiento_no_se_toca() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._transferencia_movimiento_no_se_toca() TO service_role;

CREATE TRIGGER trg_empleado_movimientos_transferencia
  BEFORE INSERT OR UPDATE OR DELETE ON public.empleado_movimientos
  FOR EACH ROW EXECUTE FUNCTION public._transferencia_movimiento_no_se_toca();

-- -------------------------------------------------------------------------
-- 6 · La lista «Transferencias a verificar» (admin y encargado, sucursal activa)
-- -------------------------------------------------------------------------
-- Pendientes: a verificar con plata viva, y «No entró» que falta decidir. Una a verificar sin plata viva
-- (se borró todo lo que cobraba) no es pendiente ni vence: no hay qué verificar. Con p_todas, también las
-- marcadas (y las que quedaron sin plata) de los últimos 60 días por la fecha del cobro. dias = hoy
-- argentino − fecha del cobro; vencida si llega a X.
CREATE FUNCTION public.transferencias_a_verificar(p_todas boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $f$
DECLARE
  v_sucursal_id bigint := public.current_sucursal_id();
  v_hoy         date := public._tablero_hoy();
  v_dias        integer;
  v_admins      uuid[];
BEGIN
  IF v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'Sucursal no seleccionada';
  END IF;
  IF NOT public.es_encargado_o_admin() THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  -- R8: quiénes son admin (para no ofrecer «la debe quien cobró» en lo que registró uno). Es un dato del
  -- que registró el cobro, no de quien llama.
  v_admins := ARRAY(SELECT pe.id FROM perfiles pe WHERE pe.rol = 'admin');
  SELECT pc.dias_aviso_transferencia INTO v_dias FROM politicas_comerciales pc WHERE pc.sucursal_id = v_sucursal_id;
  v_dias := COALESCE(v_dias, 3);

  RETURN (
    WITH base AS (
      SELECT t.*, (v_hoy - t.fecha) AS dias,
             COALESCE((SELECT sum(v.monto) FROM public._transferencia_pagos_vivos(t.id) v), 0) AS vivo
        FROM transferencias_verificacion t
       WHERE t.sucursal_id = v_sucursal_id
         AND (t.estado = 'a_verificar' OR (t.estado = 'no_entro' AND t.decision IS NULL)
              OR (p_todas AND t.fecha >= v_hoy - 60))
    ),
    filas AS (
      SELECT b.*, ((b.estado = 'a_verificar' AND b.vivo > 0) OR (b.estado = 'no_entro' AND b.decision IS NULL)) AS pendiente
        FROM base b
    )
    SELECT jsonb_build_object(
      'hoy', v_hoy,
      'dias_aviso', v_dias,
      'vencidas', (SELECT count(*) FROM filas f WHERE f.pendiente AND f.dias >= v_dias),
      'items', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', f.id,
                 'fecha', f.fecha,
                 'dias', f.dias,
                 'vencida', f.pendiente AND f.dias >= v_dias,
                 'monto', f.monto,
                 'monto_vivo', f.vivo,
                 'pedidos', COALESCE((SELECT jsonb_agg(DISTINCT v.pedido_id) FROM public._transferencia_pagos_vivos(f.id) v
                                       WHERE v.pedido_id IS NOT NULL), '[]'::jsonb),
                 'referencia', f.referencia,
                 'estado', f.estado,
                 'decision', f.decision,
                 'decision_revertida', f.decision_revertida,
                 -- R14: lo que el cargo no siguió (quien la debe está dado de baja).
                 'cargo_sin_ajustar', f.cargo_sin_ajustar,
                 'observacion', f.observacion,
                 'cliente_id', f.cliente_id,
                 'cliente_nombre', (SELECT COALESCE(NULLIF(c.nombre_fantasia, ''), c.razon_social) FROM clientes c WHERE c.id = f.cliente_id),
                 -- «Quien cobró» es quien la debería (R8 y R13), no quien cargó el cobro.
                 'cobrado_por', public._transferencia_quien_debe(f.cobrado_por, f.registrado_por),
                 'cobrado_por_nombre', (SELECT pe.nombre FROM perfiles pe
                                         WHERE pe.id = public._transferencia_quien_debe(f.cobrado_por, f.registrado_por)),
                 -- R8: lo registró un admin: sólo la puede deber el cliente.
                 'cobrado_por_admin', COALESCE(public._transferencia_quien_debe(f.cobrado_por, f.registrado_por) = ANY (v_admins), false),
                 -- R9: un encargado no marca lo que cobró él.
                 'cobrado_por_mi', public._transferencia_quien_debe(f.cobrado_por, f.registrado_por) IS NOT DISTINCT FROM auth.uid(),
                 'marcada_por_nombre', (SELECT pe.nombre FROM perfiles pe
                                         WHERE pe.id = COALESCE(f.revertida_por, f.decidida_por, f.no_entro_por, f.verificada_por)),
                 'marcada_at', COALESCE(f.revertida_at, f.decidida_at, f.no_entro_at, f.verificada_at))
               ORDER BY f.pendiente DESC, f.fecha, f.id)
          FROM filas f
         WHERE f.pendiente OR p_todas), '[]'::jsonb)));
END
$f$;
REVOKE ALL ON FUNCTION public.transferencias_a_verificar(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transferencias_a_verificar(boolean) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 7 · Marcar: «Entró» / «No entró» (y, el admin, quién la debe)
-- -------------------------------------------------------------------------
CREATE FUNCTION public.marcar_transferencia(p_id bigint, p_resultado text, p_decision text DEFAULT NULL,
                                            p_observacion text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $f$
DECLARE
  v_sucursal_id bigint := public.current_sucursal_id();
  v_obs         text := NULLIF(btrim(p_observacion), '');
  v_t           public.transferencias_verificacion%ROWTYPE;
  v_empleado    bigint;
  v_otra        text;
  v_pedidos     bigint[];
  v_pagos       bigint[];
  v_pagos2      bigint[];
  v_vivo        numeric;
  v_foto        jsonb;
  v_mov         bigint;
  v_dia_rend    date;
  v_dia_otro    date;
  v_deudor      uuid;
BEGIN
  IF v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'Sucursal no seleccionada';
  END IF;
  IF NOT public.es_encargado_o_admin() THEN
    RAISE EXCEPTION 'Las transferencias las verifica un admin o un encargado' USING ERRCODE = '42501';
  END IF;
  IF p_resultado IS NULL OR p_resultado NOT IN ('entro', 'no_entro') THEN
    RAISE EXCEPTION 'Marcá si la transferencia entró o no entró' USING ERRCODE = '22023';
  END IF;
  IF p_decision IS NOT NULL AND p_decision NOT IN ('cliente', 'chofer') THEN
    RAISE EXCEPTION 'Quién la debe: el cliente o quien cobró' USING ERRCODE = '22023';
  END IF;
  IF p_decision IS NOT NULL AND p_resultado <> 'no_entro' THEN
    RAISE EXCEPTION 'Quién la debe se elige sólo si la transferencia no entró' USING ERRCODE = '22023';
  END IF;
  -- Decisión del dueño (30/11, R5): quién debe la que no entró lo decide un admin, cada vez.
  IF p_decision IS NOT NULL AND NOT public.es_admin() THEN
    RAISE EXCEPTION 'Quién debe una transferencia que no entró lo decide un admin' USING ERRCODE = '42501';
  END IF;

  -- Sin lock primero: quién cobró (para tomar su ficha antes) y las boletas (para tomarlas antes).
  SELECT * INTO v_t FROM transferencias_verificacion t WHERE t.id = p_id AND t.sucursal_id = v_sucursal_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe esa transferencia en esta sucursal' USING ERRCODE = 'P0002';
  END IF;
  -- R9 (decisión del dueño 01/12): un encargado no marca lo que cobró él; el admin sí.
  v_deudor := public._transferencia_quien_debe(v_t.cobrado_por, v_t.registrado_por);
  IF NOT public.es_admin() AND v_deudor IS NOT DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'Esta transferencia la cobraste vos: la marca otro encargado o un admin' USING ERRCODE = '42501';
  END IF;
  -- Lo que ya quedó decidido no se vuelve a decidir (se mira otra vez con la fila tomada).
  IF p_resultado = 'no_entro' AND v_t.estado = 'entro' THEN
    RAISE EXCEPTION 'Esta transferencia ya se marcó «Entró»' USING ERRCODE = '22023';
  END IF;
  IF v_t.decision IS NOT NULL AND p_decision IS DISTINCT FROM v_t.decision THEN
    RAISE EXCEPTION 'Ya se decidió quién debe esta transferencia (para deshacerlo, «Apareció la plata»)' USING ERRCODE = '22023';
  END IF;

  -- R8 (decisión del dueño 01/12): «quien cobró» es quien registró el cobro, si tiene ficha activa en
  -- Personal. Lo que registró un admin sólo lo puede deber el cliente.
  IF p_decision = 'chofer' AND v_t.decision IS NULL THEN
    IF EXISTS (SELECT 1 FROM perfiles pe WHERE pe.id = v_deudor AND pe.rol = 'admin') THEN
      RAISE EXCEPTION 'Este cobro lo registró un admin: si no entró, la debe el cliente' USING ERRCODE = '22023';
    END IF;
    -- GTO-E: el empleado antes que nada. Su ficha activa de esta sucursal (o de las dos).
    SELECT e.id INTO v_empleado
      FROM empleados e
     WHERE e.usuario_id = v_deudor AND e.activo
       AND (e.sucursal_id = v_sucursal_id OR e.de_las_dos)
     ORDER BY (e.sucursal_id = v_sucursal_id) DESC, e.id
     LIMIT 1
       FOR UPDATE;
    IF v_empleado IS NULL THEN
      SELECT s.nombre INTO v_otra
        FROM empleados e JOIN sucursales s ON s.id = e.sucursal_id
       WHERE e.usuario_id = v_deudor AND e.activo AND e.sucursal_id <> v_sucursal_id
       ORDER BY e.id LIMIT 1;
      IF v_otra IS NOT NULL THEN
        RAISE EXCEPTION 'La ficha de empleado de quien cobró (%) es de la sucursal %, no de ésta: cargáselo allá o elegí que la debe el cliente',
          COALESCE((SELECT pe.nombre FROM perfiles pe WHERE pe.id = v_deudor), 'sin usuario'), v_otra USING ERRCODE = '22023';
      END IF;
      RAISE EXCEPTION 'Quien cobró (%) no tiene ficha de empleado activa: dalo de alta en Personal, o elegí que la debe el cliente',
        COALESCE((SELECT pe.nombre FROM perfiles pe WHERE pe.id = v_deudor), 'sin usuario') USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Las boletas de la plata viva, por id (como un cobro: la boleta antes que el pago).
  SELECT array_agg(DISTINCT v.pedido_id ORDER BY v.pedido_id) INTO v_pedidos
    FROM public._transferencia_pagos_vivos(p_id) v WHERE v.pedido_id IS NOT NULL;
  IF p_decision = 'cliente' THEN
    PERFORM 1 FROM pedidos pd WHERE pd.id = ANY (COALESCE(v_pedidos, '{}')) ORDER BY pd.id FOR UPDATE;
  END IF;

  SELECT * INTO v_t FROM transferencias_verificacion t WHERE t.id = p_id FOR UPDATE;

  -- «Entró».
  IF p_resultado = 'entro' THEN
    IF v_t.estado = 'entro' THEN
      RETURN jsonb_build_object('id', v_t.id, 'estado', v_t.estado);
    END IF;
    IF v_t.estado = 'no_entro' AND v_t.decision IS NOT NULL THEN
      RAISE EXCEPTION 'Ya se decidió quién la debe: si apareció la plata, un admin lo deshace con «Apareció la plata»' USING ERRCODE = '22023';
    END IF;
    -- R5: una «No entró» la pasa a «Entró» sólo un admin.
    IF v_t.estado = 'no_entro' AND NOT public.es_admin() THEN
      RAISE EXCEPTION 'Ya se marcó «No entró»: la corrige un admin' USING ERRCODE = '42501';
    END IF;
    UPDATE transferencias_verificacion
       SET estado = 'entro', verificada_por = auth.uid(), verificada_at = now(),
           no_entro_por = NULL, no_entro_at = NULL, observacion = COALESCE(v_obs, observacion)
     WHERE id = p_id;
    RETURN jsonb_build_object('id', p_id, 'estado', 'entro');
  END IF;

  -- «No entró».
  IF v_t.estado = 'entro' THEN
    RAISE EXCEPTION 'Esta transferencia ya se marcó «Entró»' USING ERRCODE = '22023';
  END IF;
  IF v_t.decision IS NOT NULL THEN
    IF v_t.decision IS NOT DISTINCT FROM p_decision THEN
      RETURN jsonb_build_object('id', v_t.id, 'estado', v_t.estado, 'decision', v_t.decision, 'movimiento_id', v_t.movimiento_id);
    END IF;
    RAISE EXCEPTION 'Ya se decidió quién debe esta transferencia' USING ERRCODE = '22023';
  END IF;

  IF p_decision IS NULL THEN
    UPDATE transferencias_verificacion
       SET estado = 'no_entro', no_entro_por = COALESCE(no_entro_por, auth.uid()),
           no_entro_at = COALESCE(no_entro_at, now()), observacion = COALESCE(v_obs, observacion)
     WHERE id = p_id;
    RETURN jsonb_build_object('id', p_id, 'estado', 'no_entro');
  END IF;

  SELECT array_agg(v.pago_id ORDER BY v.pago_id), COALESCE(sum(v.monto), 0)
    INTO v_pagos, v_vivo
    FROM public._transferencia_pagos_vivos(p_id) v;
  -- Sin plata viva no hay nada que anular ni que cargar.
  IF v_vivo <= 0 THEN
    RAISE EXCEPTION 'De esta transferencia ya no queda nada cobrado: no hay qué anular ni qué cargarle a quien cobró' USING ERRCODE = '22023';
  END IF;

  IF p_decision = 'cliente' THEN
    PERFORM 1 FROM pagos p WHERE p.id = ANY (v_pagos) ORDER BY p.id FOR UPDATE;
    -- Con los pagos tomados se mira otra vez: un crédito de esta transferencia que en el medio se aplicó a
    -- otra boleta (un pedazo nuevo, de otra transacción) no quedó tomado. Se rechaza; el reintento lo ve.
    SELECT array_agg(v.pago_id ORDER BY v.pago_id) INTO v_pagos2 FROM public._transferencia_pagos_vivos(p_id) v;
    IF v_pagos2 IS DISTINCT FROM v_pagos
       OR EXISTS (SELECT 1 FROM public._transferencia_pagos_vivos(p_id) v
                   WHERE v.pedido_id IS NOT NULL AND NOT (v.pedido_id = ANY (COALESCE(v_pedidos, '{}')))) THEN
      RAISE EXCEPTION 'La transferencia cambió mientras se marcaba: volvé a intentar' USING ERRCODE = '40001';
    END IF;
    SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.id), '[]'::jsonb) INTO v_foto
      FROM pagos p WHERE p.id = ANY (v_pagos);
    -- Primero la decisión (la fila queda fuera de «a verificar»).
    UPDATE transferencias_verificacion
       SET estado = 'no_entro', no_entro_por = COALESCE(no_entro_por, auth.uid()),
           no_entro_at = COALESCE(no_entro_at, now()), observacion = COALESCE(v_obs, observacion),
           decision = 'cliente', decidida_por = auth.uid(), decidida_at = now(), pagos_anulados = v_foto
     WHERE id = p_id;
    -- La plata nunca entró: los pagos se borran y las boletas vuelven a deber (los triggers de pagos
    -- recalculan lo pagado y el saldo). Corre como el dueño: los guards de borrado REST no aplican (R3).
    DELETE FROM pagos p WHERE p.id = ANY (v_pagos);
    RETURN jsonb_build_object('id', p_id, 'estado', 'no_entro', 'decision', 'cliente',
                              'pagos_anulados', jsonb_array_length(v_foto), 'monto', v_vivo);
  END IF;

  -- 'chofer' (R6): lo que sigue cobrado va a la cuenta de quien cobró, con el día de la rendición en que
  -- cayó el cobro (#1328: puede no ser su fecha) y las boletas.
  -- Dos lecturas de un día: el del cobro y, si su día ya estaba cerrado sin él, el siguiente al último
  -- que cerró quien cobró (la regla de #1328).
  SELECT min(x.f) INTO v_dia_rend
    FROM public._rendicion_pagos(v_sucursal_id, v_t.fecha, v_t.fecha) x
   WHERE x.pago_id = ANY (v_pagos);
  IF v_dia_rend IS NULL THEN
    SELECT max(rc.fecha) + 1 INTO v_dia_otro
      FROM rendiciones_control rc
     WHERE rc.sucursal_id = v_sucursal_id AND rc.transportista_id = v_t.cobrado_por
       AND rc.estado IN ('confirmada', 'resuelta', 'disconformidad');
    IF v_dia_otro IS NOT NULL AND v_dia_otro > v_t.fecha THEN
      SELECT min(x.f) INTO v_dia_rend
        FROM public._rendicion_pagos(v_sucursal_id, v_dia_otro, v_dia_otro) x
       WHERE x.pago_id = ANY (v_pagos);
    END IF;
  END IF;
  INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, observacion, creado_por)
  VALUES (v_empleado, public._tablero_hoy(), 'ajuste', -v_vivo,
          format('Transferencia que no entró (#%s): %s cobrados el %s, %s (rendición del %s)%s',
                 p_id, public._plata_texto(v_vivo), to_char(v_t.fecha, 'DD/MM/YYYY'),
                 CASE WHEN v_pedidos IS NULL THEN 'a cuenta'
                      ELSE CASE WHEN cardinality(v_pedidos) = 1 THEN 'boleta ' ELSE 'boletas ' END
                           || (SELECT string_agg('#' || x, ', ' ORDER BY x) FROM unnest(v_pedidos) x) END,
                 to_char(COALESCE(v_dia_rend, v_t.fecha), 'DD/MM/YYYY'),
                 COALESCE(' · ' || v_obs, '')),
          auth.uid())
  RETURNING id INTO v_mov;
  INSERT INTO transferencia_movimientos (movimiento_id, transferencia_id) VALUES (v_mov, p_id);
  UPDATE transferencias_verificacion
     SET estado = 'no_entro', no_entro_por = COALESCE(no_entro_por, auth.uid()),
         no_entro_at = COALESCE(no_entro_at, now()), observacion = COALESCE(v_obs, observacion),
         decision = 'chofer', decidida_por = auth.uid(), decidida_at = now(), movimiento_id = v_mov,
         cargo_vivo = v_vivo
   WHERE id = p_id;
  RETURN jsonb_build_object('id', p_id, 'estado', 'no_entro', 'decision', 'chofer', 'movimiento_id', v_mov, 'monto', v_vivo);
END
$f$;
REVOKE ALL ON FUNCTION public.marcar_transferencia(bigint, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.marcar_transferencia(bigint, text, text, text) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 7a · R7 (decisión del dueño 01/12): apareció la plata. El admin deshace un «No entró» ya decidido y lo
--      pasa a «Entró», con motivo. Si la debía quien cobró, con su ficha tomada primero (GTO-E), cada
--      movimiento de su cargo se revierte (revierte_id, con la fecha de hoy). Si la debía el cliente, cada
--      pago anulado vuelve: primero las raíces y después los pedazos, con su linaje (pago_origen_id y
--      pago_padre_id de los pagos nuevos; la marca de saldo a favor la pone su trigger), cada uno a su
--      boleta hasta lo que debe. Lo que sobra queda suelto como un pedazo de su raíz (o, si la raíz no entra
--      en su boleta, la raíz queda suelta) y se aplica a las boletas abiertas del cliente por FIFO (R15). La fecha es la del cobro o, si ese día
--      está cerrado para quien cobró, el próximo día abierto desde hoy (como anular_salvedad).
-- -------------------------------------------------------------------------
CREATE FUNCTION public._transferencia_dia_abierto(p_sucursal_id bigint, p_cobrador uuid, p_fecha date)
 RETURNS date
 LANGUAGE plpgsql
 STABLE
 SET search_path = public, pg_temp
AS $f$
DECLARE
  v_lim   date := public.ultima_fecha_caja_cerrada(p_sucursal_id, p_cobrador);
  v_fecha date := p_fecha;
BEGIN
  IF (v_lim IS NOT NULL AND v_fecha <= v_lim)
     OR (p_cobrador IS NOT NULL AND public.control_rendicion_cerrado(p_cobrador, p_sucursal_id, v_fecha)) THEN
    v_fecha := public._tablero_hoy();
    WHILE (v_lim IS NOT NULL AND v_fecha <= v_lim)
          OR (p_cobrador IS NOT NULL AND public.control_rendicion_cerrado(p_cobrador, p_sucursal_id, v_fecha)) LOOP
      v_fecha := v_fecha + 1;
    END LOOP;
  END IF;
  RETURN v_fecha;
END
$f$;
REVOKE ALL ON FUNCTION public._transferencia_dia_abierto(bigint, uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._transferencia_dia_abierto(bigint, uuid, date) TO service_role;

-- R16: lo que las salvedades recortaron de los pagos de esta transferencia y no se repuso (cobro_recortado,
-- con su «repuesto» si se anularon). El pago recortado es de la transferencia si es una de sus raíces o un
-- pedazo de una (por el pago vivo o por las marcas guardadas del recorte).
CREATE FUNCTION public._transferencia_recortado(p_transferencia_id bigint)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $f$
  SELECT COALESCE(sum((x->>'monto')::numeric - COALESCE((x->>'repuesto')::numeric, 0)), 0)
    FROM salvedades_items s
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.cobro_recortado, '[]'::jsonb)) x
   WHERE x->>'forma_pago' = 'transferencia'
     AND EXISTS (SELECT 1 FROM transferencia_pagos tp
                  WHERE tp.transferencia_id = p_transferencia_id
                    AND tp.pago_id IN ((x->>'pago_id')::bigint,
                                       (SELECT pg.pago_origen_id FROM pagos pg WHERE pg.id = (x->>'pago_id')::bigint),
                                       (x->'marcas'->>'pago_origen_id')::bigint));
$f$;
REVOKE ALL ON FUNCTION public._transferencia_recortado(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._transferencia_recortado(bigint) TO service_role;

CREATE FUNCTION public.deshacer_no_entro_transferencia(p_id bigint, p_motivo text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $f$
DECLARE
  v_sucursal_id bigint := public.current_sucursal_id();
  v_t           public.transferencias_verificacion%ROWTYPE;
  v_pedidos     bigint[];
  v_raiz        bigint;
  v_p           jsonb;
  v_falta       numeric;
  v_va          numeric;
  v_resto       numeric;
  v_fecha       date;
  v_cobrador    uuid;
  v_ped         bigint;
  v_estado_ped  text;
  v_nuevo       bigint;
  v_origen      bigint;
  v_padre       bigint;
  v_mapa        jsonb := '{}'::jsonb;
  v_repuestos   jsonb := '[]'::jsonb;
  v_empleado    bigint;
  v_m           record;
  v_r           bigint;
  v_soltados    bigint[] := '{}';
  v_hasta       bigint;
  v_recortado   numeric := 0;
BEGIN
  IF v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'Sucursal no seleccionada';
  END IF;
  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Deshacer un «No entró» ya decidido es sólo de un admin' USING ERRCODE = '42501';
  END IF;
  IF p_motivo IS NULL OR btrim(p_motivo) = '' THEN
    RAISE EXCEPTION 'Escribí por qué se deshace (por ejemplo: la transferencia apareció en el banco)' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_t FROM transferencias_verificacion t WHERE t.id = p_id AND t.sucursal_id = v_sucursal_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe esa transferencia en esta sucursal' USING ERRCODE = 'P0002';
  END IF;
  IF v_t.estado <> 'no_entro' OR v_t.decision IS NULL THEN
    RAISE EXCEPTION 'Sólo se deshace un «No entró» en el que ya se decidió quién la debe' USING ERRCODE = '22023';
  END IF;

  IF v_t.decision = 'chofer' THEN
    -- GTO-E: la ficha antes que la transferencia y que sus movimientos.
    SELECT m.empleado_id INTO v_empleado FROM empleado_movimientos m WHERE m.id = v_t.movimiento_id;
    PERFORM 1 FROM empleados e WHERE e.id = v_empleado FOR UPDATE;
  ELSE
    -- R15 (decisión del dueño 02/12): lo que sobre se aplica a las boletas abiertas del cliente (FIFO). Antes
    -- del primer lock se toman, por id y juntas, las boletas de lo anulado y las que esa plata puede
    -- alcanzar (_credito_ventana, con toda la plata de la transferencia y los créditos sueltos: toma de más,
    -- nunca de menos), y después sus rutas y los créditos del cliente (_credito_bloquea_rutas_y_creditos),
    -- como la cancelación y la NC (#1512).
    SELECT array_agg(DISTINCT (e->>'pedido_id')::bigint ORDER BY (e->>'pedido_id')::bigint) INTO v_pedidos
      FROM jsonb_array_elements(v_t.pagos_anulados) e WHERE e->>'pedido_id' IS NOT NULL;
    v_recortado := public._transferencia_recortado(p_id);
    v_pedidos := ARRAY(
      SELECT DISTINCT x FROM unnest(
        COALESCE(v_pedidos, '{}')
        || public._credito_ventana(
             v_t.cliente_id, v_sucursal_id,
             -- Toda la plata que se aplica después: lo anulado, lo recortado (R16) y los sueltos.
             COALESCE((SELECT sum((e->>'monto')::numeric) FROM jsonb_array_elements(v_t.pagos_anulados) e), 0)
               + v_recortado
               + COALESCE((SELECT sum(pg.monto) FROM pagos pg
                            WHERE pg.cliente_id = v_t.cliente_id AND pg.sucursal_id = v_sucursal_id AND pg.pedido_id IS NULL), 0),
             NULL,
             ARRAY(SELECT pg.id FROM pagos pg
                    WHERE pg.cliente_id = v_t.cliente_id AND pg.sucursal_id = v_sucursal_id AND pg.pedido_id IS NULL))) x
      ORDER BY x);
    PERFORM 1 FROM pedidos pd WHERE pd.id = ANY (v_pedidos) AND pd.sucursal_id = v_sucursal_id ORDER BY pd.id FOR UPDATE;
    PERFORM public._credito_bloquea_rutas_y_creditos(v_pedidos, v_t.cliente_id, v_sucursal_id, NULL);
  END IF;

  SELECT * INTO v_t FROM transferencias_verificacion t WHERE t.id = p_id FOR UPDATE;
  IF v_t.estado <> 'no_entro' OR v_t.decision IS NULL THEN
    RAISE EXCEPTION 'Sólo se deshace un «No entró» en el que ya se decidió quién la debe' USING ERRCODE = '22023';
  END IF;

  -- Primero la transferencia: con la decisión fuera, el cargo deja de seguir a lo vivo (R10).
  UPDATE transferencias_verificacion
     SET estado = 'entro', verificada_por = auth.uid(), verificada_at = now(),
         no_entro_por = NULL, no_entro_at = NULL,
         decision = NULL, decidida_por = NULL, decidida_at = NULL, movimiento_id = NULL, cargo_vivo = NULL,
         decision_revertida = v_t.decision, revertida_por = auth.uid(), revertida_at = now(),
         revertida_motivo = btrim(p_motivo)
   WHERE id = p_id;

  IF v_t.decision = 'chofer' THEN
    -- Sólo acá se revierten (5c lo rechaza desde Personal). Las reversiones también quedan de la
    -- transferencia: tampoco se revierten a mano.
    PERFORM set_config('app.transferencia_deshace', 'on', true);
    FOR v_m IN
      SELECT m.* FROM empleado_movimientos m
       WHERE m.id IN (SELECT tm.movimiento_id FROM transferencia_movimientos tm WHERE tm.transferencia_id = p_id)
         AND NOT EXISTS (SELECT 1 FROM empleado_movimientos r WHERE r.revierte_id = m.id)
         AND m.revierte_id IS NULL
       ORDER BY m.id
    LOOP
      INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, observacion, creado_por, revierte_id)
      VALUES (v_m.empleado_id, public._tablero_hoy(), v_m.tipo, -v_m.monto,
              format('La transferencia #%s entró: se revierte el cargo · %s', p_id, btrim(p_motivo)),
              auth.uid(), v_m.id)
      RETURNING id INTO v_r;
      INSERT INTO transferencia_movimientos (movimiento_id, transferencia_id) VALUES (v_r, p_id);
    END LOOP;
    PERFORM set_config('app.transferencia_deshace', '', true);
    RETURN jsonb_build_object('id', p_id, 'estado', 'entro', 'decision_revertida', 'chofer');
  END IF;

  -- 'cliente': las raíces vuelven a esta transferencia (app.transferencia_repone); los pedazos, por su raíz.
  -- Por la secuencia, no por max(id): los pagos que la salvedad o la decisión borraron también cuentan.
  v_hasta := nextval(pg_get_serial_sequence('public.pagos', 'id')) - 1;
  SELECT tp.pago_id INTO v_raiz FROM transferencia_pagos tp WHERE tp.transferencia_id = p_id ORDER BY tp.pago_id LIMIT 1;
  PERFORM set_config('app.transferencia_repone', v_raiz::text, true);
  FOR v_p IN
    SELECT e FROM jsonb_array_elements(v_t.pagos_anulados) e
     ORDER BY (e->>'pago_origen_id') IS NOT NULL, (e->>'id')::bigint
  LOOP
    v_cobrador := (v_p->>'cobrado_por')::uuid;
    v_fecha := public._transferencia_dia_abierto(v_sucursal_id, v_cobrador, (v_p->>'fecha')::date);
    v_ped := (v_p->>'pedido_id')::bigint;
    v_origen := (v_mapa->>(v_p->>'pago_origen_id'))::bigint;
    v_padre := COALESCE((v_mapa->>(v_p->>'pago_padre_id'))::bigint, v_origen);
    v_falta := 0;
    IF v_ped IS NOT NULL THEN
      SELECT pd.estado, GREATEST(pd.total - COALESCE(pd.monto_pagado, 0), 0) INTO v_estado_ped, v_falta
        FROM pedidos pd WHERE pd.id = v_ped;
      IF v_estado_ped IS NULL OR v_estado_ped = 'cancelado' THEN
        v_falta := 0;
      END IF;
    END IF;
    -- Lo cobrado no pasa lo que la boleta debe.
    v_va := LEAST((v_p->>'monto')::numeric, v_falta);
    v_resto := (v_p->>'monto')::numeric - v_va;
    -- Una raíz que no entra en su boleta (o que era suelta) vuelve suelta; un pedazo que no entra no vuelve
    -- a su boleta (lo que sobra va abajo, suelto).
    IF v_va > 0 OR v_origen IS NULL THEN
      INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, referencia, notas, usuario_id,
                         sucursal_id, a_cuenta, cobrado_por, pago_origen_id, pago_padre_id)
      VALUES ((v_p->>'cliente_id')::bigint, CASE WHEN v_va > 0 THEN v_ped END,
              CASE WHEN v_va > 0 THEN v_va ELSE (v_p->>'monto')::numeric END,
              'transferencia', v_fecha, v_p->>'referencia',
              trim(COALESCE(v_p->>'notas', '') || ' [repuesto: la transferencia #' || p_id || ' entró]'),
              (v_p->>'usuario_id')::uuid, v_sucursal_id, COALESCE((v_p->>'a_cuenta')::boolean, false), v_cobrador,
              v_origen, CASE WHEN v_origen IS NOT NULL THEN v_padre END)
      RETURNING id INTO v_nuevo;
      IF v_va = 0 THEN
        v_resto := 0;
      END IF;
      v_mapa := v_mapa || jsonb_build_object(v_p->>'id', v_nuevo);
      IF v_va = 0 THEN
        v_soltados := v_soltados || v_nuevo;
      END IF;
      v_repuestos := v_repuestos || jsonb_build_array(jsonb_build_object('pago_id', v_nuevo, 'pedido_id', CASE WHEN v_va > 0 THEN v_ped END,
                                                                         'monto', CASE WHEN v_va > 0 THEN v_va ELSE (v_p->>'monto')::numeric END));
    ELSE
      v_nuevo := v_padre;
    END IF;
    -- Lo que sobra queda suelto a favor del cliente: un pedazo de la misma raíz (sin boleta).
    IF v_resto > 0 THEN
      INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, referencia, notas, usuario_id,
                         sucursal_id, a_cuenta, cobrado_por, pago_origen_id, pago_padre_id)
      VALUES ((v_p->>'cliente_id')::bigint, NULL, v_resto, 'transferencia', v_fecha, v_p->>'referencia',
              '[saldo a favor] [repuesto: la transferencia #' || p_id || ' entró]',
              (v_p->>'usuario_id')::uuid, v_sucursal_id, true, v_cobrador,
              COALESCE(v_origen, v_nuevo), v_nuevo)
      RETURNING id INTO v_r;
      v_soltados := v_soltados || v_r;
      v_repuestos := v_repuestos || jsonb_build_array(jsonb_build_object('pago_id', v_r, 'pedido_id', NULL, 'monto', v_resto));
    END IF;
  END LOOP;
  -- R16 (decisión del dueño 02/12): vuelve la transferencia ENTERA, también lo que una salvedad recortó o
  -- borró antes de decidir (no estaba en pagos_anulados): queda suelto a favor del cliente y va por FIFO.
  -- Ejemplo: $ 2.000 pagaban A y B; una salvedad total de A borró su cobro; al aparecer la plata B recibe
  -- $ 1.000 y los otros $ 1.000 van por FIFO a las boletas abiertas del cliente. SÓLO lo que recortaron las
  -- salvedades: un pago que se fue por otro camino (el admin lo borró, un excedente, un adelanto) no se
  -- inventa. R18 (02/12): una NC de venta no baja el cobro (nace como su propio crédito, a favor por
  -- FIFO): ya está a favor y no se suma otra vez.
  v_resto := v_recortado;
  IF v_resto > 0 THEN
    INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, referencia, notas, usuario_id,
                       sucursal_id, a_cuenta, cobrado_por)
    VALUES (v_t.cliente_id, NULL, v_resto, 'transferencia',
            public._transferencia_dia_abierto(v_sucursal_id, v_t.cobrado_por, v_t.fecha), v_t.referencia,
            '[saldo a favor] [repuesto: la transferencia #' || p_id || ' entró; lo que una salvedad había recortado]',
            v_t.registrado_por, v_sucursal_id, true, v_t.cobrado_por)
    RETURNING id INTO v_r;
    v_soltados := v_soltados || v_r;
    v_repuestos := v_repuestos || jsonb_build_array(jsonb_build_object('pago_id', v_r, 'pedido_id', NULL, 'monto', v_resto));
  END IF;
  PERFORM set_config('app.transferencia_repone', '', true);
  -- R15: lo que quedó suelto se aplica a sus boletas abiertas, por FIFO (sólo lo que soltó esta operación).
  IF cardinality(v_soltados) > 0 THEN
    PERFORM public._aplicar_credito_pagos(v_t.cliente_id, v_sucursal_id, v_soltados);
  END IF;
  UPDATE transferencias_verificacion SET pagos_repuestos = v_repuestos, repuesta_hasta_pago_id = v_hasta WHERE id = p_id;
  RETURN jsonb_build_object('id', p_id, 'estado', 'entro', 'decision_revertida', 'cliente', 'pagos_repuestos', v_repuestos);
END
$f$;
REVOKE ALL ON FUNCTION public.deshacer_no_entro_transferencia(bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.deshacer_no_entro_transferencia(bigint, text) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 7b · anular_salvedad: la reposición de un cobro por transferencia vuelve a SU transferencia (no nace como
--      otra), y la de una transferencia «No entró · la debe el cliente» no se repone (regla nueva, a
--      confirmar con el dueño: esa plata no entró y la boleta ya volvió a deberla). Si la debía quien cobró,
--      se repone y su cargo vuelve a subir solo (R10).
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.tv_parche(p_def text, p_viejo text, p_nuevo text, p_veces int)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n int := (length(p_def) - length(replace(p_def, p_viejo, ''))) / length(p_viejo);
BEGIN
  IF n <> p_veces THEN
    RAISE EXCEPTION 'mig NNN · un ancla aparece % veces (esperaba %): %', n, p_veces, left(p_viejo, 120);
  END IF;
  RETURN replace(p_def, p_viejo, p_nuevo);
END
$f$;

DO $anular$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.anular_salvedad(bigint,text,text)'::regprocedure);
  v_def := pg_temp.tv_parche(v_def,
    E'                  ELSE round(LEAST((r_rec.e->>''monto'')::numeric, v_falta), 2) END;\n',
    E'                  ELSE round(LEAST((r_rec.e->>''monto'')::numeric, v_falta), 2) END;\n\n'
    '    -- Ola 3 (#1730): el cobro recortado era de una transferencia «No entró · la debe el cliente»:\n'
    '    -- esa plata no entró y no se repone (queda en «sin reponer»). Si después apareció la plata, volvió\n'
    '    -- la transferencia entera (R16), también lo recortado: tampoco se repone (sería doble cobro).\n'
    '    IF v_rep > 0 AND r_rec.e->>''forma_pago'' = ''transferencia''\n'
    '       AND EXISTS (SELECT 1 FROM transferencia_pagos tp\n'
    '                     JOIN transferencias_verificacion tv ON tv.id = tp.transferencia_id\n'
    '                    WHERE tp.pago_id = COALESCE((SELECT pg.pago_origen_id FROM pagos pg WHERE pg.id = (r_rec.e->>''pago_id'')::bigint),\n'
    '                                                (r_rec.e->''marcas''->>''pago_origen_id'')::bigint,\n'
    '                                                (r_rec.e->>''pago_id'')::bigint)\n'
    '                      AND (tv.decision = ''cliente''\n'
    '                           OR (tv.decision_revertida = ''cliente''\n'
    '                               AND (r_rec.e->>''pago_id'')::bigint <= tv.repuesta_hasta_pago_id))) THEN\n'
    '      v_rep := 0;\n'
    '      -- R16 (1592-b5: no depende del orden): si la transferencia ya volvió (Apareció la plata), lo que\n'
    '      -- volvió suelto se aplica abajo por FIFO, como si la salvedad se hubiera anulado antes.\n'
    '      v_tv_fifo := v_tv_fifo || ARRAY(SELECT tp.transferencia_id FROM transferencia_pagos tp\n'
    '                     JOIN transferencias_verificacion tv ON tv.id = tp.transferencia_id\n'
    '                    WHERE tp.pago_id = COALESCE((SELECT pg.pago_origen_id FROM pagos pg WHERE pg.id = (r_rec.e->>''pago_id'')::bigint),\n'
    '                                                (r_rec.e->''marcas''->>''pago_origen_id'')::bigint,\n'
    '                                                (r_rec.e->>''pago_id'')::bigint)\n'
    '                      AND tv.decision_revertida = ''cliente'');\n'
    '    END IF;\n', 1);
  v_def := pg_temp.tv_parche(v_def,
    E'  IF jsonb_array_length(v_resultado) > 0 THEN\n    UPDATE salvedades_items SET cobro_recortado = v_resultado\n',
    E'  -- Ola 3 (#1730, R16): lo suelto de las transferencias que ya volvieron, por FIFO a las boletas del cliente\n'
    '  -- (la de esta salvedad incluida). Aplica TODO lo suelto de esas transferencias, no sólo lo que nace de\n'
    '  -- esta anulación: es una excepción buscada a la regla de la 489 («cada operación aplica sólo el crédito\n'
    '  -- que nace en ella»), para que el resultado no dependa del orden (R16, como 1592-b5). Las boletas, las\n'
    '  -- rutas y los créditos ya están tomados (arriba, después de _edicion_bloquea_boletas y antes de los\n'
    '  -- productos, como la cancelación y la NC).\n'
    '  IF cardinality(v_tv_fifo) > 0 THEN\n'
    '    v_tv_sueltos := ARRAY(SELECT DISTINCT v.pago_id FROM unnest(v_tv_fifo) t(id)\n'
    '                           CROSS JOIN LATERAL public._transferencia_pagos_vivos(t.id) v\n'
    '                          WHERE v.pedido_id IS NULL ORDER BY 1);\n'
    '    IF cardinality(v_tv_sueltos) > 0 THEN\n'
    '      PERFORM public._aplicar_credito_pagos(v_tv_cliente, v_sucursal, v_tv_sueltos);\n'
    '    END IF;\n'
    '  END IF;\n\n'
    '  IF jsonb_array_length(v_resultado) > 0 THEN\n    UPDATE salvedades_items SET cobro_recortado = v_resultado\n', 1);
  v_def := pg_temp.tv_parche(v_def,
    E'  v_rep           NUMERIC;\n',
    E'  v_rep           NUMERIC;\n'
    '  -- Ola 3 (#1730): las transferencias que ya volvieron y lo suelto que dejaron.\n'
    '  v_tv_fifo       bigint[] := ''{}'';\n'
    '  v_tv_cliente    bigint;\n'
    '  v_tv_sueltos    bigint[];\n', 1);
  -- Las rutas y los créditos del cliente, si tiene sueltos de una transferencia que ya volvió: después de
  -- las boletas y antes de los productos (el orden de la cancelación y la NC). Sin eso, nada cambia.
  v_def := pg_temp.tv_parche(v_def,
    E'  PERFORM public._edicion_bloquea_boletas(v_salvedad.pedido_id, v_sucursal);\n'
    '  PERFORM 1 FROM pedidos\n'
    '   WHERE id = v_salvedad.pedido_id AND sucursal_id = v_sucursal\n'
    '     FOR UPDATE;\n',
    E'  PERFORM public._edicion_bloquea_boletas(v_salvedad.pedido_id, v_sucursal);\n'
    '  PERFORM 1 FROM pedidos\n'
    '   WHERE id = v_salvedad.pedido_id AND sucursal_id = v_sucursal\n'
    '     FOR UPDATE;\n'
    '  -- Ola 3 (#1730, R16): si el cliente tiene sueltos de una transferencia que ya volvió («Apareció la\n'
    '  -- plata»), esta anulación puede aplicarlos por FIFO (abajo): sus rutas y sus créditos se toman acá,\n'
    '  -- antes de los productos, como la cancelación y la NC (si no, 40P01 contra una cancelación del cliente).\n'
    '  SELECT pd.cliente_id INTO v_tv_cliente FROM pedidos pd WHERE pd.id = v_salvedad.pedido_id;\n'
    '  IF EXISTS (SELECT 1 FROM transferencias_verificacion tv\n'
    '              WHERE tv.cliente_id = v_tv_cliente AND tv.sucursal_id = v_sucursal AND tv.decision_revertida = ''cliente''\n'
    '                AND EXISTS (SELECT 1 FROM public._transferencia_pagos_vivos(tv.id) v WHERE v.pedido_id IS NULL)) THEN\n'
    '    PERFORM public._credito_bloquea_rutas_y_creditos(\n'
    '      ARRAY(SELECT pd.id FROM pedidos pd WHERE pd.cliente_id = v_tv_cliente AND pd.sucursal_id = v_sucursal\n'
    '             AND pd.estado <> ''cancelado'' AND pd.total > COALESCE(pd.monto_pagado, 0) ORDER BY pd.id),\n'
    '      v_tv_cliente, v_sucursal, NULL);\n'
    '  END IF;\n', 1);
  v_def := pg_temp.tv_parche(v_def,
    E'    ELSIF v_rep > 0 AND r_rec.e->>''accion'' = ''nuevo'' THEN\n',
    E'    ELSIF v_rep > 0 AND r_rec.e->>''accion'' = ''nuevo'' THEN\n'
    '      -- Ola 3 (#1730): si el recortado era una transferencia, la reposición vuelve a ella\n'
    '      -- (_transferencia_a_verificar), no nace como otra.\n'
    '      PERFORM set_config(''app.transferencia_repone'', r_rec.e->>''pago_id'', true);\n', 1);
  v_def := pg_temp.tv_parche(v_def,
    E'       WHERE p.id = v_salvedad.pedido_id AND p.sucursal_id = v_sucursal;\n    END IF;\n',
    E'       WHERE p.id = v_salvedad.pedido_id AND p.sucursal_id = v_sucursal;\n'
    '      PERFORM set_config(''app.transferencia_repone'', '''', true);\n'
    '    END IF;\n', 1);
  EXECUTE v_def;
END
$anular$;

-- -------------------------------------------------------------------------
-- 8 · X lo cambia sólo el admin (como los otros parámetros reservados)
-- -------------------------------------------------------------------------
CREATE FUNCTION public.actualizar_dias_aviso_transferencia(p_dias integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $f$
DECLARE
  v_sucursal bigint := public.current_sucursal_id();
BEGIN
  IF v_sucursal IS NULL THEN
    RAISE EXCEPTION 'No se pudo determinar la sucursal activa';
  END IF;
  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Sólo un admin puede cambiar los días del aviso de transferencias' USING ERRCODE = '42501';
  END IF;
  IF p_dias IS NULL OR p_dias < 1 OR p_dias > 60 THEN
    RAISE EXCEPTION 'Los días del aviso de transferencias van de 1 a 60' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.politicas_comerciales (sucursal_id, dias_aviso_transferencia, actualizado_por, actualizado_en)
  VALUES (v_sucursal, p_dias, auth.uid(), now())
  ON CONFLICT (sucursal_id) DO UPDATE
    SET dias_aviso_transferencia = EXCLUDED.dias_aviso_transferencia,
        actualizado_por          = EXCLUDED.actualizado_por,
        actualizado_en           = EXCLUDED.actualizado_en;
  RETURN p_dias;
END
$f$;
REVOKE ALL ON FUNCTION public.actualizar_dias_aviso_transferencia(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.actualizar_dias_aviso_transferencia(integer) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 9 · politica_comercial_reservada(): suma dias_aviso_transferencia (cambia el RETURNS TABLE: DROP y
--     CREATE; un bundle viejo no la pide)
-- -------------------------------------------------------------------------
DROP FUNCTION public.politica_comercial_reservada();
CREATE FUNCTION public.politica_comercial_reservada()
 RETURNS TABLE(comision_pct_preventista numeric, comision_pct_otros numeric, combo_margen_minimo_pct numeric,
               combo_descuento_maximo_pct numeric, ventana_precio_anterior_horas integer, comision_pct_simulacion numeric,
               dias_aviso_transferencia integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
  SELECT pc.comision_pct_preventista, pc.comision_pct_otros, pc.combo_margen_minimo_pct,
         pc.combo_descuento_maximo_pct, pc.ventana_precio_anterior_horas,
         -- D11 (reportes-R5): el % de la simulación del gerencial.
         pc.comision_pct_simulacion,
         -- Ola 3 (#1730): los días después de los que avisa una transferencia sin verificar.
         pc.dias_aviso_transferencia
    FROM public.politicas_comerciales pc
   WHERE pc.sucursal_id = public.current_sucursal_id()
     AND public.es_encargado_o_admin();
$function$;
REVOKE ALL ON FUNCTION public.politica_comercial_reservada() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.politica_comercial_reservada() TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- POSCONDICIONES
-- -------------------------------------------------------------------------
DO $pos$
DECLARE
  r record;
BEGIN
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'politica_comercial_reservada') <> 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'marcar_transferencia') <> 1
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'transferencias_a_verificar') <> 1 THEN
    RAISE EXCEPTION 'mig NNN · quedó más de una firma (PGRST203)';
  END IF;

  FOR r IN SELECT * FROM (VALUES
    ('public._transferencia_a_verificar()', true),
    ('public.transferencias_a_verificar(boolean)', true),
    ('public.marcar_transferencia(bigint,text,text,text)', true),
    ('public.actualizar_dias_aviso_transferencia(integer)', true),
    ('public.politica_comercial_reservada()', true),
    ('public._transferencia_pagos_vivos(bigint)', false),
    ('public.anular_salvedad(bigint,text,text)', true),
    ('public._transferencia_ajustar_cargo(bigint)', true),
    ('public._transferencia_cargo_sigue_lo_vivo()', true),
    ('public.deshacer_no_entro_transferencia(bigint,text)', true),
    ('public._transferencia_movimiento_no_se_toca()', true),
    ('public._transferencia_dia_abierto(bigint,uuid,date)', false),
    ('public._transferencia_quien_debe(uuid,uuid)', false),
    ('public._transferencia_cargo_al_confirmar()', true),
    ('public._transferencia_recortado(bigint)', false)
  ) AS t(f, definer) LOOP
    IF (SELECT prosecdef FROM pg_proc WHERE oid = r.f::regprocedure) IS DISTINCT FROM r.definer
       OR NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(p.proconfig) c
                       WHERE p.oid = r.f::regprocedure AND c ~ '^search_path=.*pg_temp$') THEN
      RAISE EXCEPTION 'mig NNN · % no quedó con su DEFINER o su search_path con pg_temp', r.f;
    END IF;
  END LOOP;

  FOR r IN SELECT * FROM (VALUES
    ('public.transferencias_a_verificar(boolean)', true),
    ('public.marcar_transferencia(bigint,text,text,text)', true),
    ('public.actualizar_dias_aviso_transferencia(integer)', true),
    ('public.politica_comercial_reservada()', true),
    ('public._transferencia_a_verificar()', false),
    ('public._transferencia_pagos_vivos(bigint)', false),
    ('public._transferencias_corte_pago_id()', false),
    ('public._transferencia_ajustar_cargo(bigint)', false),
    ('public._transferencia_cargo_sigue_lo_vivo()', false),
    ('public.deshacer_no_entro_transferencia(bigint,text)', true),
    ('public._transferencia_movimiento_no_se_toca()', false),
    ('public._transferencia_dia_abierto(bigint,uuid,date)', false),
    ('public._transferencia_quien_debe(uuid,uuid)', false),
    ('public._transferencia_cargo_al_confirmar()', false),
    ('public._transferencia_recortado(bigint)', false)
  ) AS t(f, auth) LOOP
    IF has_function_privilege('authenticated', r.f::regprocedure, 'EXECUTE') IS DISTINCT FROM r.auth
       OR has_function_privilege('anon', r.f::regprocedure, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig NNN · EXECUTE sobre % no es el esperado', r.f;
    END IF;
  END LOOP;

  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.anular_salvedad(bigint,text,text)'::regprocedure) !~ 'app\.transferencia_repone'
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'anular_salvedad') <> 1 THEN
    RAISE EXCEPTION 'mig NNN · el parche de anular_salvedad no quedó';
  END IF;

  IF has_table_privilege('authenticated', 'public.transferencias_verificacion', 'SELECT')
     OR has_table_privilege('authenticated', 'public.transferencia_pagos', 'SELECT')
     OR has_table_privilege('authenticated', 'public.transferencia_movimientos', 'SELECT')
     OR has_column_privilege('authenticated', 'public.politicas_comerciales', 'dias_aviso_transferencia', 'SELECT') THEN
    RAISE EXCEPTION 'mig NNN · authenticated lee algo reservado';
  END IF;

  IF EXISTS (SELECT 1 FROM public.auditoria_definer_sin_rol() a
              WHERE a.firma IN ('transferencias_a_verificar(boolean)', 'marcar_transferencia(bigint,text,text,text)',
                                'actualizar_dias_aviso_transferencia(integer)', 'politica_comercial_reservada()',
                                'deshacer_no_entro_transferencia(bigint,text)')) THEN
    RAISE EXCEPTION 'mig NNN · auditoria_definer_sin_rol encuentra una función de esta migración';
  END IF;
END
$pos$;

COMMIT;
