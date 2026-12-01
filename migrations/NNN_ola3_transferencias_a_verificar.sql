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
-- RECOMENDACIONES QUE QUEDAN ARMADAS Y SE CONFIRMAN CON EL DUEÑO (no son decisiones suyas todavía):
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
-- PREMISAS: el md5 de prosrc de politica_comercial_reservada() (el de prod el 01/12, tras la 565), que
-- 'transferencia' sea una forma de pago y que nada de lo nuevo exista.
--
-- LOCKS: ACCESS EXCLUSIVE breve sobre politicas_comerciales (ADD COLUMN con default constante) y SHARE
-- ROW EXCLUSIVE sobre pagos (CREATE TRIGGER), con lock_timeout. Orden de marcar_transferencia: el
-- empleado (si es 'chofer'), las boletas por id, la transferencia y los pagos por id: el de un cobro es
-- la boleta y después el pago (y el trigger toca la transferencia después del pago).
--
-- Revertir: DROP TRIGGER trg_pagos_transferencia_a_verificar ON pagos; DROP de las funciones nuevas y de
-- las dos tablas; politica_comercial_reservada() sin dias_aviso_transferencia (DROP y CREATE, su cuerpo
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
    ('public.politica_comercial_reservada()', '01091e1286a85ff0cb8e7b2500023a24')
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
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sucursal_id      bigint NOT NULL REFERENCES public.sucursales(id),
  cliente_id       bigint NOT NULL,
  cobrado_por      uuid,
  fecha            date NOT NULL,
  referencia       text,
  monto            numeric(14,2) NOT NULL,
  -- La transacción que la cargó: los pagos raíz de una misma transferencia entran en una.
  txid             bigint NOT NULL,
  estado           text NOT NULL DEFAULT 'a_verificar',
  verificada_por   uuid,
  verificada_at    timestamptz,
  no_entro_por     uuid,
  no_entro_at      timestamptz,
  decision         text,
  decidida_por     uuid,
  decidida_at      timestamptz,
  observacion      text,
  movimiento_id    bigint UNIQUE REFERENCES public.empleado_movimientos(id),
  pagos_anulados   jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transferencias_verificacion_monto CHECK (monto > 0 AND monto <> 'NaN'::numeric),
  CONSTRAINT transferencias_verificacion_estado CHECK (estado IN ('a_verificar', 'entro', 'no_entro')),
  CONSTRAINT transferencias_verificacion_decision CHECK (decision IS NULL OR decision IN ('cliente', 'chofer')),
  CONSTRAINT transferencias_verificacion_entro CHECK ((estado = 'entro') = (verificada_at IS NOT NULL)),
  CONSTRAINT transferencias_verificacion_no_entro CHECK ((estado = 'no_entro') = (no_entro_at IS NOT NULL)),
  CONSTRAINT transferencias_verificacion_decidida CHECK (
    (decision IS NULL) = (decidida_at IS NULL)
    AND (decision IS NULL OR estado = 'no_entro')
    AND ((decision = 'chofer') = (movimiento_id IS NOT NULL))
    AND (decision IS DISTINCT FROM 'cliente' OR pagos_anulados IS NOT NULL))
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

CREATE TRIGGER audit_transferencias_verificacion
  AFTER INSERT OR DELETE OR UPDATE ON public.transferencias_verificacion
  FOR EACH ROW EXECUTE FUNCTION public.audit_log_changes();

-- -------------------------------------------------------------------------
-- 3 · El trigger: un cobro por transferencia nace a verificar
-- -------------------------------------------------------------------------
-- Un pago raíz (sin pago_origen_id), que no viene de saldo a favor ni de una NC. Los pedazos son la
-- plata de su raíz: van con ella. Un pago que pasa a transferencia (corregir la forma) nace a verificar;
-- uno que deja de serlo, o que se borra entero, sale de la que estaba a verificar (la que ya se marcó
-- queda como se marcó: es historia).
CREATE FUNCTION public._transferencia_a_verificar()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $f$
DECLARE
  v_t   public.transferencias_verificacion%ROWTYPE;
  v_id  bigint;
BEGIN
  -- Sale: el pago deja de ser transferencia o se borra (sin pedazos vivos que sigan siendo su plata).
  IF TG_OP IN ('UPDATE', 'DELETE')
     AND (TG_OP = 'DELETE' OR COALESCE(NEW.forma_pago, '') <> 'transferencia') THEN
    SELECT t.* INTO v_t
      FROM transferencia_pagos tp JOIN transferencias_verificacion t ON t.id = tp.transferencia_id
     WHERE tp.pago_id = OLD.id;
    IF FOUND AND v_t.estado = 'a_verificar'
       AND (TG_OP = 'UPDATE'
            OR NOT EXISTS (SELECT 1 FROM pagos p WHERE p.pago_origen_id = OLD.id AND p.id <> OLD.id)) THEN
      DELETE FROM transferencia_pagos WHERE pago_id = OLD.id;
      IF NOT EXISTS (SELECT 1 FROM transferencia_pagos WHERE transferencia_id = v_t.id) THEN
        DELETE FROM transferencias_verificacion WHERE id = v_t.id;
      ELSE
        UPDATE transferencias_verificacion SET monto = monto - OLD.monto WHERE id = v_t.id AND monto > OLD.monto;
      END IF;
    END IF;
    RETURN NULL;
  END IF;

  -- Entra: un pago raíz por transferencia que todavía no es de ninguna.
  IF NEW.forma_pago IS DISTINCT FROM 'transferencia'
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

  SELECT t.id INTO v_id
    FROM transferencias_verificacion t
   WHERE t.txid = txid_current() AND t.estado = 'a_verificar'
     AND t.sucursal_id = NEW.sucursal_id AND t.cliente_id = NEW.cliente_id
     AND t.cobrado_por IS NOT DISTINCT FROM NEW.cobrado_por AND t.fecha = NEW.fecha
     AND t.referencia IS NOT DISTINCT FROM NULLIF(btrim(NEW.referencia), '')
   ORDER BY t.id
   LIMIT 1;
  IF v_id IS NULL THEN
    INSERT INTO transferencias_verificacion (sucursal_id, cliente_id, cobrado_por, fecha, referencia, monto, txid)
    VALUES (NEW.sucursal_id, NEW.cliente_id, NEW.cobrado_por, NEW.fecha, NULLIF(btrim(NEW.referencia), ''),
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
  AFTER INSERT OR DELETE OR UPDATE OF forma_pago ON public.pagos
  FOR EACH ROW EXECUTE FUNCTION public._transferencia_a_verificar();

-- -------------------------------------------------------------------------
-- 4 · La plata viva de una transferencia: sus pagos raíz y los pedazos que salieron de ellos
-- -------------------------------------------------------------------------
CREATE FUNCTION public._transferencia_pagos_vivos(p_transferencia_id bigint)
 RETURNS TABLE(pago_id bigint, pedido_id bigint, monto numeric)
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $f$
  SELECT p.id::bigint, p.pedido_id::bigint, p.monto
    FROM pagos p
   WHERE p.id IN (SELECT tp.pago_id FROM transferencia_pagos tp WHERE tp.transferencia_id = p_transferencia_id)
      OR p.pago_origen_id IN (SELECT tp.pago_id FROM transferencia_pagos tp WHERE tp.transferencia_id = p_transferencia_id);
$f$;
REVOKE ALL ON FUNCTION public._transferencia_pagos_vivos(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._transferencia_pagos_vivos(bigint) TO service_role;

-- -------------------------------------------------------------------------
-- 5 · La lista «Transferencias a verificar» (admin y encargado, sucursal activa)
-- -------------------------------------------------------------------------
-- Pendientes: a verificar, y «No entró» que falta decidir. Con p_todas, también las marcadas de los
-- últimos 60 días (por la fecha del cobro). dias = hoy argentino − fecha del cobro; vencida si llega a X.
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
BEGIN
  IF v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'Sucursal no seleccionada';
  END IF;
  IF NOT public.es_encargado_o_admin() THEN
    RAISE EXCEPTION 'No autorizado' USING ERRCODE = '42501';
  END IF;
  SELECT pc.dias_aviso_transferencia INTO v_dias FROM politicas_comerciales pc WHERE pc.sucursal_id = v_sucursal_id;
  v_dias := COALESCE(v_dias, 3);

  RETURN (
    WITH filas AS (
      SELECT t.*, (v_hoy - t.fecha) AS dias,
             (t.estado = 'a_verificar' OR (t.estado = 'no_entro' AND t.decision IS NULL)) AS pendiente
        FROM transferencias_verificacion t
       WHERE t.sucursal_id = v_sucursal_id
         AND ((t.estado = 'a_verificar' OR (t.estado = 'no_entro' AND t.decision IS NULL))
              OR (p_todas AND t.fecha >= v_hoy - 60))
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
                 'monto_vivo', COALESCE((SELECT sum(v.monto) FROM public._transferencia_pagos_vivos(f.id) v), 0),
                 'pedidos', COALESCE((SELECT jsonb_agg(DISTINCT v.pedido_id) FROM public._transferencia_pagos_vivos(f.id) v
                                       WHERE v.pedido_id IS NOT NULL), '[]'::jsonb),
                 'referencia', f.referencia,
                 'estado', f.estado,
                 'decision', f.decision,
                 'observacion', f.observacion,
                 'cliente_id', f.cliente_id,
                 'cliente_nombre', (SELECT COALESCE(NULLIF(c.nombre_fantasia, ''), c.razon_social) FROM clientes c WHERE c.id = f.cliente_id),
                 'cobrado_por', f.cobrado_por,
                 'cobrado_por_nombre', (SELECT pe.nombre FROM perfiles pe WHERE pe.id = f.cobrado_por),
                 'marcada_por_nombre', (SELECT pe.nombre FROM perfiles pe
                                         WHERE pe.id = COALESCE(f.decidida_por, f.no_entro_por, f.verificada_por)),
                 'marcada_at', COALESCE(f.decidida_at, f.no_entro_at, f.verificada_at))
               ORDER BY f.pendiente DESC, f.fecha, f.id)
          FROM filas f), '[]'::jsonb)));
END
$f$;
REVOKE ALL ON FUNCTION public.transferencias_a_verificar(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transferencias_a_verificar(boolean) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 6 · Marcar: «Entró» / «No entró» (y, el admin, quién la debe)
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
  v_pedidos     bigint[];
  v_pagos       bigint[];
  v_vivo        numeric;
  v_foto        jsonb;
  v_mov         bigint;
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
  -- Decisión del dueño (30/11): quién debe la que no entró lo decide un admin, cada vez.
  IF p_decision IS NOT NULL AND NOT public.es_admin() THEN
    RAISE EXCEPTION 'Quién debe una transferencia que no entró lo decide un admin' USING ERRCODE = '42501';
  END IF;

  -- Sin lock primero: quién cobró (para tomar su ficha antes) y las boletas (para tomarlas antes).
  SELECT * INTO v_t FROM transferencias_verificacion t WHERE t.id = p_id AND t.sucursal_id = v_sucursal_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe esa transferencia en esta sucursal' USING ERRCODE = 'P0002';
  END IF;
  -- Lo que ya quedó decidido no se vuelve a decidir (se mira otra vez con la fila tomada).
  IF p_resultado = 'no_entro' AND v_t.estado = 'entro' THEN
    RAISE EXCEPTION 'Esta transferencia ya se marcó «Entró»' USING ERRCODE = '22023';
  END IF;
  IF v_t.decision IS NOT NULL AND p_decision IS DISTINCT FROM v_t.decision THEN
    RAISE EXCEPTION 'Ya se decidió quién debe esta transferencia' USING ERRCODE = '22023';
  END IF;

  -- GTO-E: el empleado antes que nada.
  IF p_decision = 'chofer' THEN
    SELECT e.id INTO v_empleado
      FROM empleados e
     WHERE e.usuario_id = v_t.cobrado_por AND e.activo
       AND (e.sucursal_id = v_sucursal_id OR e.de_las_dos)
     ORDER BY (e.sucursal_id = v_sucursal_id) DESC, e.id
     LIMIT 1
       FOR UPDATE;
    IF v_empleado IS NULL THEN
      RAISE EXCEPTION 'Quien cobró (%) no tiene ficha de empleado activa: dalo de alta en Personal, o elegí que la debe el cliente',
        COALESCE((SELECT pe.nombre FROM perfiles pe WHERE pe.id = v_t.cobrado_por), 'sin usuario') USING ERRCODE = '22023';
    END IF;
  END IF;

  -- Las boletas de la plata viva, por id (como un cobro: la boleta antes que el pago).
  IF p_decision = 'cliente' THEN
    SELECT array_agg(DISTINCT v.pedido_id ORDER BY v.pedido_id) INTO v_pedidos
      FROM public._transferencia_pagos_vivos(p_id) v WHERE v.pedido_id IS NOT NULL;
    PERFORM 1 FROM pedidos pd WHERE pd.id = ANY (COALESCE(v_pedidos, '{}')) ORDER BY pd.id FOR UPDATE;
  END IF;

  SELECT * INTO v_t FROM transferencias_verificacion t WHERE t.id = p_id FOR UPDATE;

  -- «Entró».
  IF p_resultado = 'entro' THEN
    IF v_t.estado = 'entro' THEN
      RETURN jsonb_build_object('id', v_t.id, 'estado', v_t.estado);
    END IF;
    IF v_t.estado = 'no_entro' AND v_t.decision IS NOT NULL THEN
      RAISE EXCEPTION 'Esta transferencia ya se marcó «No entró» y se decidió quién la debe' USING ERRCODE = '22023';
    END IF;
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

  UPDATE transferencias_verificacion
     SET estado = 'no_entro',
         no_entro_por = COALESCE(no_entro_por, auth.uid()),
         no_entro_at = COALESCE(no_entro_at, now()),
         observacion = COALESCE(v_obs, observacion)
   WHERE id = p_id;

  IF p_decision IS NULL THEN
    RETURN jsonb_build_object('id', p_id, 'estado', 'no_entro');
  END IF;

  SELECT array_agg(v.pago_id ORDER BY v.pago_id), COALESCE(sum(v.monto), 0)
    INTO v_pagos, v_vivo
    FROM public._transferencia_pagos_vivos(p_id) v;

  IF p_decision = 'cliente' THEN
    -- Una boleta que apareció después de tomarlas (otro movió la plata en el medio): de nuevo.
    IF EXISTS (SELECT 1 FROM public._transferencia_pagos_vivos(p_id) v
                WHERE v.pedido_id IS NOT NULL AND NOT (v.pedido_id = ANY (COALESCE(v_pedidos, '{}')))) THEN
      RAISE EXCEPTION 'La transferencia cambió mientras se marcaba: volvé a intentar' USING ERRCODE = '40001';
    END IF;
    PERFORM 1 FROM pagos p WHERE p.id = ANY (COALESCE(v_pagos, '{}')) ORDER BY p.id FOR UPDATE;
    SELECT COALESCE(jsonb_agg(to_jsonb(p) ORDER BY p.id), '[]'::jsonb) INTO v_foto
      FROM pagos p WHERE p.id = ANY (COALESCE(v_pagos, '{}'));
    -- Primero la decisión (con la fila ya fuera de «a verificar», el trigger del borrado no la toca).
    UPDATE transferencias_verificacion
       SET decision = 'cliente', decidida_por = auth.uid(), decidida_at = now(), pagos_anulados = v_foto
     WHERE id = p_id;
    -- La plata nunca entró: los pagos se borran y las boletas vuelven a deber (los triggers de pagos
    -- recalculan lo pagado y el saldo). Corre como el dueño: los guards de borrado REST no aplican (R3).
    DELETE FROM pagos p WHERE p.id = ANY (COALESCE(v_pagos, '{}'));
    RETURN jsonb_build_object('id', p_id, 'estado', 'no_entro', 'decision', 'cliente',
                              'pagos_anulados', jsonb_array_length(v_foto), 'monto', v_vivo);
  END IF;

  -- 'chofer' (R6): lo que sigue cobrado de esa transferencia va a la cuenta de quien cobró.
  IF v_vivo <= 0 THEN
    RAISE EXCEPTION 'De esta transferencia ya no queda nada cobrado: no hay qué cargarle a quien cobró' USING ERRCODE = '22023';
  END IF;
  INSERT INTO empleado_movimientos (empleado_id, fecha, tipo, monto, observacion, creado_por)
  VALUES (v_empleado, public._tablero_hoy(), 'ajuste', -v_vivo,
          format('Transferencia que no entró: %s cobrados el %s a %s%s (rendición del %s)',
                 public._plata_texto(v_vivo), to_char(v_t.fecha, 'DD/MM/YYYY'),
                 COALESCE((SELECT COALESCE(NULLIF(c.nombre_fantasia, ''), c.razon_social) FROM clientes c WHERE c.id = v_t.cliente_id), 'cliente #' || v_t.cliente_id),
                 COALESCE(' · ' || v_obs, ''), to_char(v_t.fecha, 'DD/MM/YYYY')),
          auth.uid())
  RETURNING id INTO v_mov;
  UPDATE transferencias_verificacion
     SET decision = 'chofer', decidida_por = auth.uid(), decidida_at = now(), movimiento_id = v_mov
   WHERE id = p_id;
  RETURN jsonb_build_object('id', p_id, 'estado', 'no_entro', 'decision', 'chofer', 'movimiento_id', v_mov, 'monto', v_vivo);
END
$f$;
REVOKE ALL ON FUNCTION public.marcar_transferencia(bigint, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.marcar_transferencia(bigint, text, text, text) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 7 · X lo cambia sólo el admin (como los otros parámetros reservados)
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
-- 8 · politica_comercial_reservada(): suma dias_aviso_transferencia (cambia el RETURNS TABLE: DROP y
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
    ('public._transferencia_pagos_vivos(bigint)', false)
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
    ('public._transferencia_pagos_vivos(bigint)', false)
  ) AS t(f, auth) LOOP
    IF has_function_privilege('authenticated', r.f::regprocedure, 'EXECUTE') IS DISTINCT FROM r.auth
       OR has_function_privilege('anon', r.f::regprocedure, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig NNN · EXECUTE sobre % no es el esperado', r.f;
    END IF;
  END LOOP;

  IF has_table_privilege('authenticated', 'public.transferencias_verificacion', 'SELECT')
     OR has_table_privilege('authenticated', 'public.transferencia_pagos', 'SELECT')
     OR has_column_privilege('authenticated', 'public.politicas_comerciales', 'dias_aviso_transferencia', 'SELECT') THEN
    RAISE EXCEPTION 'mig NNN · authenticated lee algo reservado';
  END IF;

  IF EXISTS (SELECT 1 FROM public.auditoria_definer_sin_rol() a
              WHERE a.firma IN ('transferencias_a_verificar(boolean)', 'marcar_transferencia(bigint,text,text,text)',
                                'actualizar_dias_aviso_transferencia(integer)', 'politica_comercial_reservada()')) THEN
    RAISE EXCEPTION 'mig NNN · auditoria_definer_sin_rol encuentra una función de esta migración';
  END IF;
END
$pos$;

COMMIT;
