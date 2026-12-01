-- =========================================================================
-- NNN · EL ADELANTO DE SUELDO VA CONTRA UNA BOLETA, Y SÓLO EL ADMIN IMPUTA A MANO
-- (ola 3 de #1603, tanda de #1690; #1721 y #1728)
--
-- Se aplica en LF. Ensayo: scripts/test-ola3-adelanto-imputacion.sql.
--
-- Decisiones del dueño que aplica:
--   #1721 (28/11) · «un adelanto no puede dejar saldo a favor, es sólo contra ventas efectivas»:
--        un pago con forma adelanto_sueldo se carga únicamente contra una boleta concreta y nunca
--        por más de lo que esa boleta debe.
--   #1721 (30/11, opción 1) · un adelanto ya aplicado que una operación saca de su boleta «se le
--        devuelve a su cuenta»: se borra y trg_pagos_cuenta_empleado anula el movimiento (el
--        empleado deja de deberlo), como ya hacía la baja de total. Nunca queda a favor ni va FIFO.
--   #1721 (30/11, opción 1 de la NC) · la nota de crédito de venta sobre una boleta pagada con
--        adelanto devuelve primero el adelanto («Juan paga $ 1.000 con adelanto, devuelve todo con
--        una NC de $ 1.000: deja de deber los $ 1.000 de su sueldo y no le queda nada a favor»).
--        Y (30/11, I2, opción 1, «primero la deuda»): si la boleta debe algo, la nota paga primero
--        eso y devuelve adelanto sólo por lo que excede la deuda (boleta de $ 1.000, $ 500 con
--        adelanto y $ 500 impagos, NC de $ 500: la boleta queda saldada y el empleado sigue
--        debiendo los $ 500).
--   T7 (regla del dueño, Com-B7) · el consumo de un empleado no cuenta para ninguna meta y lo
--        cobrado con adelanto no comisiona, aunque después el adelanto se devuelva. Y (30/11, CM2,
--        «Nunca comisiona»): aunque después se anule la nota que lo devolvió (boleta de $ 1.000 pagada
--        con adelanto, NC «otro» que lo devuelve, la NC se anula: la boleta queda sin comisión para
--        siempre, como queda fuera de las metas).
--   #1728 (28/11) · imputar un saldo a favor A MANO a una boleta elegida es sólo del admin; lo
--        normal es la imputación automática (FIFO). El pago a cuenta con plata nueva (FIFO de la
--        ficha) sigue siendo de admin y encargado (30/11).
--
--  1 · El pago a cuenta de la ficha (registrar_pago_cliente_fifo_impl y la combinada) rechaza el
--      adelanto: el FIFO deja lo que sobra como saldo a favor, y una boleta futura lo absorbía sin
--      figurar como adelanto (Com-B7). El pago a cuenta con plata sigue siendo de admin y encargado.
--  2 · El adelanto se carga contra la boleta elegida (registrar_pagos_pedido_impl), con el tope de
--      lo que falta que ese camino ya tiene. Sólo admin y encargado (los que lo cargaban por el
--      FIFO), y sólo esa forma: para el resto sigue siendo inválida. Que sea la ficha de un empleado
--      activo lo sigue exigiendo trg_pagos_cuenta_empleado.
--  3 · Ningún camino deja un adelanto suelto. Los que hoy lo dejaban se lo devuelven al empleado
--      con _adelanto_devolver_a_cuenta (lo borra; trg_pagos_cuenta_empleado anula el movimiento):
--        - la cancelación (cancelar_pedido_con_stock), antes de desimputar: el adelanto no entra en
--          la foto, así que revertir la cancelación (revertir_cancelacion_pedido) no lo vuelve a
--          poner (la boleta revertida queda debiéndolo);
--        - el cambio de cliente, con los dos destinos: con «cliente_original» lo hace la
--          cancelación; con «pedido_nuevo», cambiar_cliente_pedido apenas la cancelación salió
--          bien. Un adelanto no viaja a la boleta nueva (es de la compra del empleado);
--        - el excedente de una boleta nueva menor (_pagos_excedente_a_favor): un adelanto se
--          recorta (o se devuelve entero) en vez de soltarse, como en desafectar_sobrepago_pedido;
--        - quitarlo de la boleta (desimputar_pago): se devuelve a la cuenta, con o sin marcas. El
--          reintento de uno que ya se devolvió (el pago no existe y audit_logs lo tiene borrado como
--          adelanto de esa boleta) contesta lo mismo, no «Pago no encontrado»;
--        - eliminar la boleta (eliminar_pedido_completo): la FK pagos_pedido_id_fkey es ON DELETE
--          SET NULL y soltaba el adelanto; se devuelve antes del DELETE;
--        - la nota de crédito de venta (crear_nota_credito_venta_impl): antes de que su crédito baje
--          la boleta o vaya FIFO, devuelve el adelanto de su boleta por lo que la nota excede lo que
--          la boleta debe, medido con la boleta tomada (_adelanto_devolver_hasta: del más nuevo al
--          más viejo, recortado si alcanza menos). La boleta vuelve a deber eso y el crédito de la
--          nota la paga; lo que sobre sigue el camino de siempre. Lo devuelto queda en
--          notas_credito_venta.adelanto_devuelto. Con la caja del adelanto cerrada, la nota se
--          rechaza con su propio mensaje. Anular la nota no repone el adelanto (como revertir una
--          cancelación): borra el crédito de la nota y la boleta queda debiendo lo que pagaba.
--      Al devolverlo, nadie se devuelve un adelanto de su propia ficha (como el DELETE REST en
--      trg_pagos_cuenta_empleado) y la caja cerrada lo frena (UPDATE monto = monto antes del DELETE,
--      como desafectar_sobrepago_pedido).
--      GTO-E: la cancelación, el cambio de cliente, desimputar, eliminar, la nota de crédito y el
--      cobro con adelanto toman el empleado de la ficha (_adelanto_tomar_empleado) antes que la boleta, como
--      liquidar_empleado.
--      La baja de total ya lo hacía (desafectar_sobrepago_pedido recorta el adelanto) y la NC no
--      toca el adelanto (su crédito es forma nota_credito). Detrás de todo, el CHECK
--      pagos_adelanto_con_boleta (forma adelanto_sueldo ⇒ pedido_id) y trg_pagos_adelanto_con_boleta,
--      que dice el motivo si un camino nuevo lo intentara.
--  5 · Comisión y metas (T7): devolver un adelanto no convierte la boleta en una venta del
--      vendedor.
--        - Metas: pedidos.tuvo_adelanto_sueldo, una marca que no se borra. La pone
--          trg_pagos_marca_tuvo_adelanto al entrar un adelanto a la boleta, con backfill de las que
--          hoy tienen uno; _metas_logrado deja afuera las marcadas además de las que tienen un
--          adelanto vivo (NC, desimputar, cancelar o cualquier otro camino que lo devuelva).
--        - Comisión: _comision_lineas cuenta como adelanto, además de los pagos vivos, lo que
--          devolvieron TODAS las notas de la boleta, vigentes y anuladas
--          (notas_credito_venta.adelanto_devuelto): una nota no produce ajuste en el libro, ni al
--          emitirse ni al anularse, y la boleta no vuelve a comisionar nunca. reporte_gerencial
--          copia esa regla en su base de comisión (base_comision y base_nc), así que lleva el mismo
--          parche: si no, no cierran.
--  4 · imputar_credito_a_pedido_impl: sólo un admin (es_admin(), que mira activo). La rama del
--      encargado con la caja cerrada queda sin uso y se va.
--
-- PREMISAS: el md5 de prosrc de cada función que se parchea (los de prod el 30/11, en la 563), que
-- el CHECK y el trigger no existan, y que no haya ningún adelanto suelto (medido el 30/11: 0 de 12).
--
-- LOCKS: el CHECK toma ACCESS EXCLUSIVE sobre pagos (NOWAIT) y lo valida en la misma transacción;
-- las columnas nuevas, ACCESS EXCLUSIVE sobre pedidos y notas_credito_venta (NOWAIT).
-- Los caminos del punto 3 (y el cobro con adelanto) toman primero el empleado de la ficha de la
-- boleta (GTO-E); el resto del orden no cambia.
--
-- Revertir: las trece funciones a su cuerpo de la 563 (está en el ledger), DROP TRIGGER
-- trg_pagos_adelanto_con_boleta y trg_pagos_marca_tuvo_adelanto, DROP FUNCTION
-- pagos_adelanto_con_boleta(), pagos_marca_tuvo_adelanto(), DROP COLUMN
-- pedidos.tuvo_adelanto_sueldo y notas_credito_venta.adelanto_devuelto,
-- _adelanto_devolver_a_cuenta(bigint[], text), _adelanto_devolver_hasta(bigint, numeric, text),
-- _adelanto_frenar_propia_ficha(bigint, bigint) y _adelanto_tomar_empleado(bigint), y DROP
-- CONSTRAINT pagos_adelanto_con_boleta.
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

LOCK TABLE public.pagos IN ACCESS EXCLUSIVE MODE NOWAIT;
LOCK TABLE public.pedidos IN ACCESS EXCLUSIVE MODE NOWAIT;
LOCK TABLE public.notas_credito_venta IN ACCESS EXCLUSIVE MODE NOWAIT;

DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.registrar_pago_cliente_fifo_impl(bigint,numeric,text,date,text,text,uuid)',      'a7911445aefcdeb03ccf2c627d6a6fc4'),
    ('public.registrar_pago_combinado_cliente_fifo_impl(bigint,jsonb,date,text,text,uuid)',  '927e022cd9ae733b581f9f602282c63c'),
    ('public.registrar_pagos_pedido_impl(bigint,jsonb,date,text,text,uuid)',                 '9a7e9a37572f87cd70d7415ac79bd2d4'),
    ('public.imputar_credito_a_pedido_impl(bigint,bigint,numeric)',                          '19ae6e2e89358547b2f171c4e7c24452'),
    ('public.cancelar_pedido_con_stock(bigint,text,uuid,text)',                              'eb4c246d31095d3c2071356941938e86'),
    ('public.cambiar_cliente_pedido(bigint,bigint,uuid,jsonb,numeric,numeric,numeric,text,text)', '7d313f0793a7809db1d07598c5ce1d47'),
    ('public._pagos_excedente_a_favor(bigint)',                                              '4198b16cb0fda45856c2407693c4abc3'),
    ('public.desimputar_pago(bigint,bigint)',                                                'e37884bac45972ca3c11b3a44c50b27f'),
    ('public.eliminar_pedido_completo(bigint,uuid,text,boolean)',                            '4699d753d43fe0e55ad104f07d0f9ba4'),
    ('public.crear_nota_credito_venta_impl(bigint,bigint,jsonb,text,text)',                  '136cea05f40700734bb75cf4f2e43e49'),
    ('public._comision_lineas(bigint[])',                                                    '4563ea3111bbc6ee675bf77fdad882a9'),
    ('public._metas_logrado(bigint[])',                                                      '239c35dc5835c770c6143313139f974b'),
    ('public.reporte_gerencial(bigint,date,date,boolean,boolean)',                           'aac324ec4cfe8a6274c3f1c3f95c82e9')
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

  IF to_regprocedure('public.pagos_adelanto_con_boleta()') IS NOT NULL
     OR to_regprocedure('public._adelanto_devolver_a_cuenta(bigint[],text)') IS NOT NULL
     OR to_regprocedure('public._adelanto_tomar_empleado(bigint)') IS NOT NULL
     OR to_regprocedure('public._adelanto_devolver_hasta(bigint,numeric,text)') IS NOT NULL
     OR to_regprocedure('public._adelanto_frenar_propia_ficha(bigint,bigint)') IS NOT NULL
     OR to_regprocedure('public.pagos_marca_tuvo_adelanto()') IS NOT NULL
     OR EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public'
                 AND ((table_name = 'pedidos' AND column_name = 'tuvo_adelanto_sueldo')
                      OR (table_name = 'notas_credito_venta' AND column_name = 'adelanto_devuelto')))
     OR EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_pagos_adelanto_con_boleta'
                 AND tgrelid = 'public.pagos'::regclass)
     OR EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pagos_adelanto_con_boleta'
                 AND conrelid = 'public.pagos'::regclass) THEN
    RAISE EXCEPTION 'mig NNN · el freno del adelanto ya existe';
  END IF;

  IF EXISTS (SELECT 1 FROM public.pagos WHERE forma_pago = 'adelanto_sueldo' AND pedido_id IS NULL) THEN
    RAISE EXCEPTION 'mig NNN · hay adelantos de sueldo sueltos (%): decidir qué hacer con ellos antes',
      (SELECT string_agg(id::text, ', ' ORDER BY id) FROM public.pagos
        WHERE forma_pago = 'adelanto_sueldo' AND pedido_id IS NULL);
  END IF;
END
$premisas$;

-- ---------------------------------------------------------------------------
-- 5 · Las columnas de la comisión y las metas
-- ---------------------------------------------------------------------------
ALTER TABLE public.pedidos ADD COLUMN tuvo_adelanto_sueldo boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.pedidos.tuvo_adelanto_sueldo IS
  '#1721 (T7, Com-B7): la boleta tuvo alguna vez un adelanto de sueldo. No se borra al devolverlo: queda fuera de las metas para siempre. La pone trg_pagos_marca_tuvo_adelanto.';
CREATE INDEX pedidos_tuvo_adelanto_sueldo_idx ON public.pedidos (id) WHERE tuvo_adelanto_sueldo;

ALTER TABLE public.notas_credito_venta
  ADD COLUMN adelanto_devuelto numeric(14, 2) NOT NULL DEFAULT 0
  CONSTRAINT notas_credito_venta_adelanto_devuelto_rango CHECK (adelanto_devuelto >= 0 AND adelanto_devuelto <> 'NaN'::numeric);
COMMENT ON COLUMN public.notas_credito_venta.adelanto_devuelto IS
  '#1721: lo que la nota le devolvió al empleado del adelanto de sueldo de su boleta. _comision_lineas y reporte_gerencial lo siguen contando como adelanto aunque la nota se anule: la boleta no vuelve a comisionar (decisión del dueño 30/11).';

-- Parche por ancla: cada ancla tiene que aparecer exactamente las veces que se espera.
CREATE OR REPLACE FUNCTION pg_temp.adl_parche(p_def text, p_viejo text, p_nuevo text, p_veces int)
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

-- ---------------------------------------------------------------------------
-- 1 · El pago a cuenta de la ficha no toma el adelanto
-- ---------------------------------------------------------------------------
DO $fifo$
DECLARE
  v text := pg_get_functiondef('public.registrar_pago_cliente_fifo_impl(bigint,numeric,text,date,text,text,uuid)'::regprocedure);
BEGIN
  v := pg_temp.adl_parche(v,
$v$  -- #1249: antes alcanzaba con un texto no vacio, y 'Efectivo' o 'mp' caian en
  -- "otros" de la rendicion. Desde la ficha tambien entra el adelanto de sueldo.
  v_forma := public._forma_pago_de_cobro(p_forma_pago, false);
$v$,
$v$  -- #1249: antes alcanzaba con un texto no vacio, y 'Efectivo' o 'mp' caian en
  -- "otros" de la rendicion.
  v_forma := public._forma_pago_de_cobro(p_forma_pago, false);
  -- #1721 (decision del dueño 28/11): un adelanto de sueldo va contra una boleta concreta y
  -- nunca deja saldo a favor. El FIFO deja lo que sobra a favor, y una boleta futura lo
  -- absorbia sin figurar como adelanto: se carga con la boleta elegida (registrar_pagos_pedido).
  IF v_forma = 'adelanto_sueldo' THEN
    RAISE EXCEPTION 'El adelanto de sueldo no va a cuenta: se carga contra una boleta del empleado, elegida, y por no más de lo que falta. Un adelanto no deja saldo a favor.'
      USING ERRCODE = '22023';
  END IF;
$v$, 1);
  EXECUTE v;
END
$fifo$;

DO $fifo_comb$
DECLARE
  v text := pg_get_functiondef('public.registrar_pago_combinado_cliente_fifo_impl(bigint,jsonb,date,text,text,uuid)'::regprocedure);
BEGIN
  v := pg_temp.adl_parche(v,
$v$    -- #1249: la lista es formas_pago(), no "cualquier texto no vacio".
    PERFORM public._forma_pago_de_cobro(v_metodo->>'forma_pago', false);
$v$,
$v$    -- #1249: la lista es formas_pago(), no "cualquier texto no vacio".
    -- #1721: el adelanto de sueldo no va a cuenta (ver registrar_pago_cliente_fifo_impl).
    IF public._forma_pago_de_cobro(v_metodo->>'forma_pago', false) = 'adelanto_sueldo' THEN
      RAISE EXCEPTION 'El adelanto de sueldo no va a cuenta: se carga contra una boleta del empleado, elegida, y por no más de lo que falta. Un adelanto no deja saldo a favor.'
        USING ERRCODE = '22023';
    END IF;
$v$, 1);
  EXECUTE v;
END
$fifo_comb$;

-- ---------------------------------------------------------------------------
-- 2 · El adelanto se carga contra la boleta elegida (admin y encargado)
-- ---------------------------------------------------------------------------
DO $boleta$
DECLARE
  v text := pg_get_functiondef('public.registrar_pagos_pedido_impl(bigint,jsonb,date,text,text,uuid)'::regprocedure);
BEGIN
  v := pg_temp.adl_parche(v,
$v$    PERFORM public._forma_pago_de_cobro(v_metodo->>'forma_pago', true);
$v$,
$v$    -- #1721 (decision del dueño 28/11): el adelanto de sueldo se carga contra una boleta
    -- concreta, con el tope de lo que falta de abajo. Lo cargan admin y encargado (los que lo
    -- cargaban por el FIFO de la ficha), y solo esa forma no dineraria; para el resto sigue siendo
    -- una forma invalida. Que la boleta sea de la ficha de un empleado activo lo exige
    -- trg_pagos_cuenta_empleado.
    PERFORM public._forma_pago_de_cobro(v_metodo->>'forma_pago',
      NOT (trim(v_metodo->>'forma_pago') = 'adelanto_sueldo' AND public.es_encargado_o_admin()));
$v$, 1);
  v := pg_temp.adl_parche(v,
$v$      public._forma_pago_de_cobro(v_metodo->>'forma_pago', true), p_fecha,
$v$,
$v$      public._forma_pago_de_cobro(v_metodo->>'forma_pago',
        NOT (trim(v_metodo->>'forma_pago') = 'adelanto_sueldo' AND public.es_encargado_o_admin())), p_fecha,
$v$, 1);
  v := pg_temp.adl_parche(v,
$v$  -- Serializa contra los otros cobros de esta boleta (FIFO, masivos, otro
$v$,
$v$  -- #1721 (GTO-E): con un adelanto, el empleado de la ficha antes que la boleta, como
  -- liquidar_empleado: el adelanto escribe su cuenta.
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_metodos) m
              WHERE trim(m->>'forma_pago') = 'adelanto_sueldo') THEN
    PERFORM public._adelanto_tomar_empleado(p_pedido_id);
  END IF;

  -- Serializa contra los otros cobros de esta boleta (FIFO, masivos, otro
$v$, 1);
  EXECUTE v;
END
$boleta$;

-- ---------------------------------------------------------------------------
-- 4 · Imputar a mano un saldo a favor: sólo el admin
-- ---------------------------------------------------------------------------
DO $imputar$
DECLARE
  v text := pg_get_functiondef('public.imputar_credito_a_pedido_impl(bigint,bigint,numeric)'::regprocedure);
BEGIN
  v := pg_temp.adl_parche(v,
$v$  v_rol         text;
$v$, '', 1);
  v := pg_temp.adl_parche(v,
$v$  v_limite      date;
$v$, '', 1);
  v := pg_temp.adl_parche(v,
$v$  -- Rol y sucursal: mismo chequeo que registrar_pago_cliente_fifo_impl.
  IF v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'No hay sucursal activa' USING ERRCODE = '42501';
  END IF;

  SELECT rol INTO v_rol FROM perfiles WHERE id = v_acting_user;
  IF v_rol IS NULL OR v_rol NOT IN ('admin', 'encargado') THEN
    RAISE EXCEPTION 'No autorizado: solo admin o encargado pueden imputar un saldo a favor'
      USING ERRCODE = '42501';
  END IF;
$v$,
$v$  IF v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'No hay sucursal activa' USING ERRCODE = '42501';
  END IF;

  -- #1728 (decision del dueño 28/11): el saldo a favor se imputa solo (FIFO: el alta, la
  -- cancelacion, la NC). Imputarlo a mano a una boleta elegida es del admin, para un caso
  -- puntual. es_admin() mira activo.
  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Sólo un admin imputa a mano un saldo a favor a una boleta: lo normal es que se impute solo, a las boletas más viejas'
      USING ERRCODE = '42501';
  END IF;
$v$, 1);
  v := pg_temp.adl_parche(v,
$v$  ELSIF v_rol = 'encargado' THEN
    -- Credito de plata con la caja de su fecha cerrada → admin. La rendicion
    -- confirmada ya no cambia (se lee de su foto, #1248), pero imputar sigue
    -- siendo una decision sobre plata de un dia cerrado.
    v_limite := public.ultima_fecha_caja_cerrada(v_sucursal_id);
    IF v_limite IS NOT NULL AND v_pago.fecha <= v_limite THEN
      RAISE EXCEPTION 'El saldo a favor es del % y la caja esta cerrada hasta el %. Pedi a un admin.',
        to_char(v_pago.fecha, 'DD/MM/YYYY'), to_char(v_limite, 'DD/MM/YYYY') USING ERRCODE = '42501';
    END IF;
  END IF;
$v$,
$v$  END IF;
$v$, 1);
  EXECUTE v;
END
$imputar$;

-- ---------------------------------------------------------------------------
-- 3 · El adelanto que sale de su boleta se le devuelve al empleado
-- ---------------------------------------------------------------------------
-- INVOKER a propósito, como los de abajo: la llaman RPCs DEFINER que ya tomaron la boleta y sus
-- pagos; no son alcanzables desde afuera.
-- Nadie se devuelve un adelanto de su propia ficha (decision 3 de Gastos, como el DELETE REST en
-- trg_pagos_cuenta_empleado): ni el de la ficha de hoy ni el del empleado al que el pago ya le cargo
-- la cuenta. El server (sin sesion) no pasa por aca.
CREATE FUNCTION public._adelanto_frenar_propia_ficha(p_pago_id bigint, p_cliente_id bigint)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF auth.uid() IS NOT NULL
     AND (EXISTS (SELECT 1 FROM empleados e WHERE e.cliente_id = p_cliente_id AND e.usuario_id = auth.uid())
          OR EXISTS (SELECT 1 FROM empleado_movimientos m JOIN empleados e ON e.id = m.empleado_id
                      WHERE m.pago_id = p_pago_id AND e.usuario_id = auth.uid())) THEN
    RAISE EXCEPTION 'Un adelanto de sueldo de tu propia ficha lo anula otro admin' USING ERRCODE = '42501';
  END IF;
END
$function$;

REVOKE ALL ON FUNCTION public._adelanto_frenar_propia_ficha(bigint, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._adelanto_frenar_propia_ficha(bigint, bigint) TO service_role;

CREATE FUNCTION public._adelanto_devolver_a_cuenta(p_pagos bigint[], p_motivo text)
RETURNS numeric
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
DECLARE
  r       record;
  v_total numeric := 0;
BEGIN
  -- #1721 (decision del dueño 30/11): un adelanto de sueldo que una operacion saca de su boleta
  -- «se le devuelve a su cuenta»: se borra, y trg_pagos_cuenta_empleado anula su movimiento (el
  -- empleado deja de deberlo), como hace desafectar_sobrepago_pedido en la baja de total. Nunca
  -- queda como saldo a favor ni va FIFO. Las notas dicen por que, para audit_logs. Solo toca
  -- adelantos: otro pago de la lista no cambia.
  FOR r IN
    SELECT id, monto, cliente_id
      FROM pagos
     WHERE id = ANY (COALESCE(p_pagos, '{}'::bigint[]))
       AND forma_pago = 'adelanto_sueldo'
     ORDER BY id
       FOR UPDATE
  LOOP
    PERFORM public._adelanto_frenar_propia_ficha(r.id, r.cliente_id);
    -- El UPDATE sin cambio de monto pasa por la guarda de la caja (guard_pago_fecha_cerrada es
    -- BEFORE UPDATE OF monto y el DELETE no la dispara), como desafectar_sobrepago_pedido: con la
    -- caja de quien lo cobro cerrada, no se devuelve.
    UPDATE pagos
       SET monto = monto,
           notas = trim(COALESCE(notas, '') || ' [adelanto devuelto a la cuenta del empleado: '
                        || COALESCE(p_motivo, 'sin motivo') || ']')
     WHERE id = r.id;
    DELETE FROM pagos WHERE id = r.id;
    v_total := v_total + r.monto;
  END LOOP;
  RETURN v_total;
END
$function$;

REVOKE ALL ON FUNCTION public._adelanto_devolver_a_cuenta(bigint[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._adelanto_devolver_a_cuenta(bigint[], text) TO service_role;

-- #1721 (decision del dueño 30/11, la NC): devuelve los adelantos de la boleta hasta p_monto, del
-- mas nuevo al mas viejo (como desafectar_sobrepago_pedido): el que entra entero se borra (por
-- _adelanto_devolver_a_cuenta) y el ultimo se recorta. El recorte pasa por el mismo freno de la
-- propia ficha y por la guarda de la caja (guard_pago_fecha_cerrada es BEFORE UPDATE OF monto).
-- trg_pagos_cuenta_empleado concilia la cuenta. Devuelve lo devuelto.
CREATE FUNCTION public._adelanto_devolver_hasta(p_pedido_id bigint, p_monto numeric, p_motivo text)
RETURNS numeric
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
DECLARE
  r        record;
  v_resto  numeric := round(GREATEST(COALESCE(p_monto, 0), 0), 2);
  v_quitar numeric;
  v_total  numeric := 0;
BEGIN
  FOR r IN
    SELECT id, monto, cliente_id
      FROM pagos
     WHERE pedido_id = p_pedido_id
       AND forma_pago = 'adelanto_sueldo'
     ORDER BY fecha DESC, id DESC
       FOR UPDATE
  LOOP
    EXIT WHEN v_resto <= 0.005;
    v_quitar := LEAST(r.monto, v_resto);
    IF v_quitar >= r.monto - 0.005 THEN
      PERFORM public._adelanto_devolver_a_cuenta(ARRAY[r.id], p_motivo);
      v_quitar := r.monto;
    ELSE
      PERFORM public._adelanto_frenar_propia_ficha(r.id, r.cliente_id);
      UPDATE pagos
         SET monto = monto - v_quitar,
             notas = trim(COALESCE(notas, '') || ' [adelanto devuelto en parte a la cuenta del empleado: -'
                          || trim(to_char(v_quitar, 'FM999999990.00')) || ' por ' || COALESCE(p_motivo, 'sin motivo') || ']')
       WHERE id = r.id;
    END IF;
    v_resto := v_resto - v_quitar;
    v_total := v_total + v_quitar;
  END LOOP;
  RETURN v_total;
END
$function$;

REVOKE ALL ON FUNCTION public._adelanto_devolver_hasta(bigint, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._adelanto_devolver_hasta(bigint, numeric, text) TO service_role;

-- GTO-E (ola 2 de #1603): un camino que escribe la cuenta de un empleado lo toma primero, por id,
-- antes que la boleta y la rendicion, como liquidar_empleado. INVOKER, como el de arriba.
CREATE FUNCTION public._adelanto_tomar_empleado(p_pedido_id bigint)
RETURNS void
LANGUAGE sql
SET search_path = public, pg_temp
AS $function$
  SELECT NULL::void
    FROM (SELECT 1
            FROM empleados e
           WHERE e.cliente_id = (SELECT pd.cliente_id FROM pedidos pd WHERE pd.id = p_pedido_id)
           ORDER BY e.id
             FOR UPDATE) t
   LIMIT 1;
$function$;

REVOKE ALL ON FUNCTION public._adelanto_tomar_empleado(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._adelanto_tomar_empleado(bigint) TO service_role;

DO $cancelar$
DECLARE
  v text := pg_get_functiondef('public.cancelar_pedido_con_stock(bigint,text,uuid,text)'::regprocedure);
BEGIN
  v := pg_temp.adl_parche(v,
$v$    -- #1538 (B1): cuales se desimputan, para aplicar solo esos. La boleta ya esta
    -- bloqueada: ningun pago le entra ni le sale hasta el UPDATE de abajo.
    v_pagos_liberados := ARRAY(SELECT id FROM pagos
$v$,
$v$    -- #1721 (decision del dueño 30/11): un adelanto de sueldo no queda como saldo a favor: se le
    -- devuelve al empleado (se borra y trg_pagos_cuenta_empleado anula el movimiento), antes de
    -- desimputar. No entra en la foto (pagos_liberados ni pagos_marcas): revertir la cancelacion
    -- (revertir_cancelacion_pedido) no lo vuelve a poner, y la boleta revertida queda debiendolo.
    PERFORM public._adelanto_devolver_a_cuenta(
      ARRAY(SELECT id FROM pagos
             WHERE pedido_id = p_pedido_id AND sucursal_id = v_sucursal
               AND forma_pago = 'adelanto_sueldo'
             ORDER BY id),
      'cancelación del pedido #' || p_pedido_id);

    -- #1538 (B1): cuales se desimputan, para aplicar solo esos. La boleta ya esta
    -- bloqueada: ningun pago le entra ni le sale hasta el UPDATE de abajo.
    v_pagos_liberados := ARRAY(SELECT id FROM pagos
$v$, 1);
  v := pg_temp.adl_parche(v,
$v$  -- #1512 (COB-1): si la boleta tiene cobros, lo que queda a favor alcanza a
$v$,
$v$  -- #1721 (GTO-E): el empleado de la ficha antes que la boleta, como liquidar_empleado: la
  -- cancelacion le devuelve los adelantos de la boleta a su cuenta.
  PERFORM public._adelanto_tomar_empleado(p_pedido_id);

  -- #1512 (COB-1): si la boleta tiene cobros, lo que queda a favor alcanza a
$v$, 1);
  EXECUTE v;
END
$cancelar$;

DO $cambio$
DECLARE
  v text := pg_get_functiondef('public.cambiar_cliente_pedido(bigint,bigint,uuid,jsonb,numeric,numeric,numeric,text,text)'::regprocedure);
BEGIN
  v := pg_temp.adl_parche(v,
$v$    RETURN v_cancel;
  END IF;

$v$,
$v$    RETURN v_cancel;
  END IF;

  -- #1721 (decision del dueño 30/11): un adelanto de sueldo es de la compra del empleado: no
  -- viaja a la boleta nueva ni queda a favor. Se le devuelve a su cuenta (se borra y
  -- trg_pagos_cuenta_empleado anula el movimiento). Con 'cliente_original' ya lo hizo la
  -- cancelacion; con 'pedido_nuevo' la cancelacion conserva los pagos de X, y se hace aca, con
  -- la cancelacion ya hecha (antes, un rechazo suyo devolvia success false con el adelanto
  -- borrado). Sus ids siguen en v_pagos_x, pero ya no existen: no vuelven a nadie.
  IF p_destino_pagos = 'pedido_nuevo' THEN
    PERFORM public._adelanto_devolver_a_cuenta(
      ARRAY(SELECT id FROM pagos
             WHERE pedido_id = p_pedido_id AND sucursal_id = v_sucursal
               AND forma_pago = 'adelanto_sueldo'
             ORDER BY id),
      'cambio de cliente del pedido #' || p_pedido_id);
  END IF;

$v$, 1);
  v := pg_temp.adl_parche(v,
$v$  -- 1595-b3 (#1595): los GUC de la reatribucion (el minimo, el cargo y los
$v$,
$v$  -- #1721 (GTO-E): el empleado de la ficha de X antes que las boletas, como liquidar_empleado
  -- (los adelantos de X se le devuelven a su cuenta).
  PERFORM public._adelanto_tomar_empleado(p_pedido_id);

  -- 1595-b3 (#1595): los GUC de la reatribucion (el minimo, el cargo y los
$v$, 1);
  EXECUTE v;
END
$cambio$;

DO $excedente$
DECLARE
  v text := pg_get_functiondef('public._pagos_excedente_a_favor(bigint)'::regprocedure);
BEGIN
  v := pg_temp.adl_parche(v,
$v$    SELECT id, monto
      FROM pagos
     WHERE pedido_id = p_pedido_id
$v$,
$v$    SELECT id, monto, forma_pago
      FROM pagos
     WHERE pedido_id = p_pedido_id
$v$, 1);
  v := pg_temp.adl_parche(v,
$v$    v_mover := LEAST(v_pago.monto, v_excedente);

$v$,
$v$    v_mover := LEAST(v_pago.monto, v_excedente);

    -- #1721 (decision del dueño 30/11): un adelanto de sueldo no queda a favor: lo que sobra se le
    -- devuelve al empleado (se recorta, o se borra entero; trg_pagos_cuenta_empleado lo concilia),
    -- como en desafectar_sobrepago_pedido. No cuenta como movido a favor.
    IF v_pago.forma_pago = 'adelanto_sueldo' THEN
      IF v_mover >= v_pago.monto - 0.005 THEN
        PERFORM public._adelanto_devolver_a_cuenta(ARRAY[v_pago.id], 'excedente del pedido #' || p_pedido_id);
      ELSE
        UPDATE pagos
           SET monto = monto - v_mover,
               notas = trim(COALESCE(notas, '') || ' [ajustado -' || trim(to_char(v_mover, 'FM999999990.00'))
                            || ' por excedente del pedido #' || p_pedido_id || ']')
         WHERE id = v_pago.id;
      END IF;
      v_excedente := v_excedente - v_mover;
      CONTINUE;
    END IF;

$v$, 1);
  EXECUTE v;
END
$excedente$;

DO $desimputar$
DECLARE
  v text := pg_get_functiondef('public.desimputar_pago(bigint,bigint)'::regprocedure);
BEGIN
  v := pg_temp.adl_parche(v,
$v$  SELECT id, pedido_id, cliente_id, monto, de_saldo_a_favor, a_cuenta, pago_origen_id,
         nota_credito_id
$v$,
$v$  SELECT id, pedido_id, cliente_id, monto, de_saldo_a_favor, a_cuenta, pago_origen_id,
         nota_credito_id, forma_pago
$v$, 1);
  v := pg_temp.adl_parche(v,
$v$  -- #1538 (B2): un credito de NC (nota_credito_id) tampoco es un cobro de la
$v$,
$v$  -- #1721 (decision del dueño 30/11): un adelanto de sueldo no vuelve a saldo a favor: quitarlo
  -- de la boleta se lo devuelve al empleado (se borra y trg_pagos_cuenta_empleado anula el
  -- movimiento), tenga o no las marcas. La boleta vuelve a deberlo.
  IF v_pago.forma_pago = 'adelanto_sueldo' THEN
    PERFORM public._adelanto_devolver_a_cuenta(ARRAY[p_pago_id], 'quitado del pedido #' || p_pedido_id);
    RETURN jsonb_build_object(
      'success', true,
      'pago_id', p_pago_id,
      'pedido_id', p_pedido_id,
      'monto', v_pago.monto,
      'ya_estaba_suelto', false,
      'adelanto_devuelto', true,
      'saldo_a_favor', round(COALESCE((SELECT sum(monto) FROM pagos
                                        WHERE cliente_id = v_pago.cliente_id
                                          AND sucursal_id = v_sucursal
                                          AND pedido_id IS NULL), 0), 2)
    );
  END IF;
  -- #1538 (B2): un credito de NC (nota_credito_id) tampoco es un cobro de la
$v$, 1);
  v := pg_temp.adl_parche(v,
$v$  -- El orden global: la boleta, sus rutas por id (el UPDATE llega a la ruta por
$v$,
$v$  -- #1721 (GTO-E): el empleado de la ficha antes que la boleta, como liquidar_empleado (un
  -- adelanto quitado se le devuelve a su cuenta).
  PERFORM public._adelanto_tomar_empleado(p_pedido_id);

  -- El orden global: la boleta, sus rutas por id (el UPDATE llega a la ruta por
$v$, 1);
  v := pg_temp.adl_parche(v,
$v$  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pago no encontrado' USING ERRCODE = 'P0002';
  END IF;
$v$,
$v$  IF NOT FOUND THEN
    -- #1721: el reintento de un adelanto que ya se devolvio (el pago se borro) no es un error:
    -- audit_logs lo tiene borrado como adelanto de esta boleta, con la marca de la devolucion.
    IF EXISTS (SELECT 1 FROM audit_logs a
                WHERE a.tabla = 'pagos' AND a.registro_id = p_pago_id::text AND a.accion = 'DELETE'
                  AND a.old_data->>'forma_pago' = 'adelanto_sueldo'
                  AND a.old_data->>'pedido_id' = p_pedido_id::text
                  AND (a.old_data->>'sucursal_id')::bigint = v_sucursal
                  AND a.old_data->>'notas' LIKE '%[adelanto devuelto a la cuenta del empleado: quitado del pedido #%') THEN
      RETURN jsonb_build_object('success', true, 'pago_id', p_pago_id, 'pedido_id', p_pedido_id,
                                'ya_estaba_suelto', false, 'adelanto_devuelto', true, 'ya_devuelto', true);
    END IF;
    RAISE EXCEPTION 'Pago no encontrado' USING ERRCODE = 'P0002';
  END IF;
$v$, 1);
  EXECUTE v;
END
$desimputar$;

DO $nc$
DECLARE
  v text := pg_get_functiondef('public.crear_nota_credito_venta_impl(bigint,bigint,jsonb,text,text)'::regprocedure);
BEGIN
  v := pg_temp.adl_parche(v,
$v$  v_a_mover     bigint[];         -- las líneas de esos renglones
$v$,
$v$  v_a_mover     bigint[];         -- las líneas de esos renglones
  v_adelanto    numeric := 0;     -- #1721: el adelanto de la boleta que la nota devuelve
  v_falta_adl   numeric := 0;     -- #1721 (I2): lo que la boleta debía antes de la nota
$v$, 1);
  v := pg_temp.adl_parche(v,
$v$  -- #1512 (COB-1): el credito baja esta boleta y lo que sobra va FIFO a las
$v$,
$v$  -- #1721 (GTO-E): el empleado de la ficha antes que la boleta, como liquidar_empleado (la nota
  -- le devuelve el adelanto de la boleta a su cuenta).
  PERFORM public._adelanto_tomar_empleado(p_pedido_id);

  -- #1512 (COB-1): el credito baja esta boleta y lo que sobra va FIFO a las
$v$, 1);
  v := pg_temp.adl_parche(v,
$v$  -- #1512 (COB-1, decision del dueño 10/11): el credito baja primero esta boleta,
$v$,
$v$  -- #1721 (decisiones del dueño 30/11): antes, la nota devuelve el adelanto de su boleta, pero
  -- primero la deuda (I2): solo por lo que la nota excede lo que la boleta debe, medido con la
  -- boleta tomada (arriba, FOR UPDATE). El empleado deja de deber lo devuelto, la boleta lo vuelve a
  -- deber y el credito de abajo la paga; lo que sobre sigue el camino de siempre. Anular la nota no
  -- repone el adelanto: borra su credito y la boleta queda debiendo lo que pagaba.
  SELECT GREATEST(total - COALESCE(monto_pagado, 0), 0)
    INTO v_falta_adl
    FROM pedidos
   WHERE id = p_pedido_id;
  BEGIN
    v_adelanto := public._adelanto_devolver_hasta(p_pedido_id, GREATEST(v_total - v_falta_adl, 0),
                                                  'nota de crédito #' || v_nc_id);
  EXCEPTION WHEN insufficient_privilege THEN
    -- M1 de la revisión: la caja de quien cobro el adelanto esta cerrada (guard_pago_fecha_cerrada).
    -- Su propio mensaje, con la fecha limite: la del ultimo cierre de quien cobro sus adelantos.
    IF SQLERRM ~* 'caja' THEN
      RAISE EXCEPTION 'No se puede emitir la nota: el adelanto de esta boleta está en una caja ya cerrada%',
        COALESCE(' (hasta el ' || to_char((SELECT max(public.ultima_fecha_caja_cerrada(v_sucursal, COALESCE(g.cobrado_por, g.usuario_id)))
                                             FROM pagos g
                                            WHERE g.pedido_id = p_pedido_id AND g.forma_pago = 'adelanto_sueldo'),
                                          'DD/MM/YYYY') || ')', '')
        USING ERRCODE = '42501';
    END IF;
    RAISE;
  END;
  -- T7: lo devuelto sigue contando como adelanto para la comision, aunque la nota se anule.
  IF v_adelanto > 0 THEN
    UPDATE notas_credito_venta SET adelanto_devuelto = round(v_adelanto, 2) WHERE id = v_nc_id;
  END IF;

  -- #1512 (COB-1, decision del dueño 10/11): el credito baja primero esta boleta,
$v$, 1);
  v := pg_temp.adl_parche(v,
$v$    'credito_aplicado_pedido', round(v_aplicado, 2),
$v$,
$v$    'credito_aplicado_pedido', round(v_aplicado, 2),
    'adelanto_devuelto', round(v_adelanto, 2),
$v$, 1);
  EXECUTE v;
END
$nc$;

DO $comision$
DECLARE
  v text := pg_get_functiondef('public._comision_lineas(bigint[])'::regprocedure);
BEGIN
  v := pg_temp.adl_parche(v,
$v$      SELECT SUM(g.monto) AS monto
        FROM pagos g
       WHERE g.pedido_id = p.id
         AND g.forma_pago = 'adelanto_sueldo'
    ) ad ON true
$v$,
$v$      -- #1721 (T7): y lo que devolvieron las notas de la boleta, vigentes y anuladas, que sigue
      -- siendo consumo del empleado (decision del dueño 30/11, «Nunca comisiona»): una nota no
      -- produce ajuste en el libro, ni al emitirse ni al anularse.
      SELECT COALESCE(SUM(g.monto), 0)
             + COALESCE((SELECT SUM(n.adelanto_devuelto) FROM public.notas_credito_venta n
                          WHERE n.pedido_id = p.id), 0) AS monto
        FROM pagos g
       WHERE g.pedido_id = p.id
         AND g.forma_pago = 'adelanto_sueldo'
    ) ad ON true
$v$, 1);
  EXECUTE v;
END
$comision$;

DO $gerencial$
DECLARE
  v text := pg_get_functiondef('public.reporte_gerencial(bigint,date,date,boolean,boolean)'::regprocedure);
BEGIN
  v := pg_temp.adl_parche(v,
$v$        SELECT SUM(g.monto) AS monto FROM pagos g
         WHERE g.pedido_id = pe.id AND g.forma_pago = 'adelanto_sueldo'
      ) ad ON true
$v$,
$v$        -- #1721 (T7): y lo que devolvieron las notas, vigentes y anuladas, como
        -- _comision_lineas (si no, base_comision y base_nc no cierran contra la comision).
        SELECT COALESCE(SUM(g.monto), 0)
               + COALESCE((SELECT SUM(n.adelanto_devuelto) FROM public.notas_credito_venta n
                            WHERE n.pedido_id = pe.id), 0) AS monto
          FROM pagos g
         WHERE g.pedido_id = pe.id AND g.forma_pago = 'adelanto_sueldo'
      ) ad ON true
$v$, 1);
  EXECUTE v;
END
$gerencial$;

DO $metas$
DECLARE
  v text := pg_get_functiondef('public._metas_logrado(bigint[])'::regprocedure);
BEGIN
  v := pg_temp.adl_parche(v,
$v$    SELECT DISTINCT g.pedido_id FROM pagos g
     WHERE g.forma_pago = 'adelanto_sueldo' AND g.pedido_id IS NOT NULL
  ),
$v$,
$v$    SELECT DISTINCT g.pedido_id FROM pagos g
     WHERE g.forma_pago = 'adelanto_sueldo' AND g.pedido_id IS NOT NULL
    -- #1721 (T7): y la que tuvo alguna vez un adelanto, aunque se haya devuelto (una nota de
    -- credito, desimputar, cancelar): la marca no se borra.
    UNION
    SELECT tp.id FROM pedidos tp WHERE tp.tuvo_adelanto_sueldo
  ),
$v$, 1);
  EXECUTE v;
END
$metas$;

DO $eliminar$
DECLARE
  v text := pg_get_functiondef('public.eliminar_pedido_completo(bigint,uuid,text,boolean)'::regprocedure);
BEGIN
  v := pg_temp.adl_parche(v,
$v$  SELECT * INTO v_pedido FROM pedidos WHERE id = p_pedido_id AND sucursal_id = v_sucursal FOR UPDATE;
$v$,
$v$  -- #1721 (GTO-E): el empleado de la ficha antes que la boleta, como liquidar_empleado.
  PERFORM public._adelanto_tomar_empleado(p_pedido_id);

  SELECT * INTO v_pedido FROM pedidos WHERE id = p_pedido_id AND sucursal_id = v_sucursal FOR UPDATE;
$v$, 1);
  v := pg_temp.adl_parche(v,
$v$  DELETE FROM pedidos WHERE id = p_pedido_id AND sucursal_id = v_sucursal;
$v$,
$v$  -- #1721 (decision del dueño 30/11): la FK deja los pagos sin boleta, y un adelanto no queda
  -- como saldo a favor: se le devuelve al empleado antes (se borra y trg_pagos_cuenta_empleado
  -- anula el movimiento).
  PERFORM public._adelanto_devolver_a_cuenta(
    ARRAY(SELECT id FROM pagos
           WHERE pedido_id = p_pedido_id AND sucursal_id = v_sucursal
             AND forma_pago = 'adelanto_sueldo'
           ORDER BY id),
    'eliminación del pedido #' || p_pedido_id);

  DELETE FROM pedidos WHERE id = p_pedido_id AND sucursal_id = v_sucursal;
$v$, 1);
  EXECUTE v;
END
$eliminar$;

-- ---------------------------------------------------------------------------
-- 3b · Detrás de todo: ningún camino deja un adelanto suelto
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.pagos_adelanto_con_boleta()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  -- #1721 (decision del dueño 28/11): un adelanto de sueldo va siempre contra una boleta y no
  -- queda como saldo a favor. Lo cierra el CHECK pagos_adelanto_con_boleta; esto da el motivo
  -- antes, sea quien sea el que lo suelta (la cancelacion, el cambio de cliente, quitarlo de la
  -- boleta, un excedente, eliminar la boleta o el FIFO).
  IF NEW.forma_pago = 'adelanto_sueldo' AND NEW.pedido_id IS NULL THEN
    RAISE EXCEPTION 'El pago #% es un adelanto de sueldo: va siempre contra una boleta y no puede quedar como saldo a favor del cliente',
      COALESCE(NEW.id::text, '(nuevo)')
      USING ERRCODE = '23514',
            HINT = 'Un adelanto se carga contra una boleta del empleado y por no más de lo que falta (#1721).';
  END IF;
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION public.pagos_adelanto_con_boleta() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pagos_adelanto_con_boleta() TO service_role;

CREATE TRIGGER trg_pagos_adelanto_con_boleta
  BEFORE INSERT OR UPDATE OF pedido_id, forma_pago ON public.pagos
  FOR EACH ROW EXECUTE FUNCTION public.pagos_adelanto_con_boleta();

ALTER TABLE public.pagos
  ADD CONSTRAINT pagos_adelanto_con_boleta
  CHECK (forma_pago IS DISTINCT FROM 'adelanto_sueldo' OR pedido_id IS NOT NULL) NOT VALID;
ALTER TABLE public.pagos VALIDATE CONSTRAINT pagos_adelanto_con_boleta;

COMMENT ON CONSTRAINT pagos_adelanto_con_boleta ON public.pagos IS
  '#1721 (decisión del dueño 28/11): un adelanto de sueldo va siempre contra una boleta; nunca queda como saldo a favor.';

-- La marca de las metas: la pone el adelanto al entrar a una boleta (alta o cambio de boleta). La
-- corre el server (las RPC DEFINER que cargan pagos), asi que no necesita ser DEFINER.
CREATE FUNCTION public.pagos_marca_tuvo_adelanto()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $function$
BEGIN
  UPDATE pedidos SET tuvo_adelanto_sueldo = true
   WHERE id = NEW.pedido_id AND NOT tuvo_adelanto_sueldo;
  RETURN NULL;
END
$function$;

REVOKE ALL ON FUNCTION public.pagos_marca_tuvo_adelanto() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.pagos_marca_tuvo_adelanto() TO service_role;

CREATE TRIGGER trg_pagos_marca_tuvo_adelanto
  AFTER INSERT OR UPDATE OF pedido_id, forma_pago ON public.pagos
  FOR EACH ROW
  WHEN (NEW.forma_pago = 'adelanto_sueldo' AND NEW.pedido_id IS NOT NULL)
  EXECUTE FUNCTION public.pagos_marca_tuvo_adelanto();

-- Backfill: las boletas que hoy tienen un adelanto (medido el 30/11: 9).
UPDATE public.pedidos p SET tuvo_adelanto_sueldo = true
 WHERE NOT p.tuvo_adelanto_sueldo
   AND EXISTS (SELECT 1 FROM public.pagos g WHERE g.pedido_id = p.id AND g.forma_pago = 'adelanto_sueldo');

-- ---------------------------------------------------------------------------
-- Poscondiciones
-- ---------------------------------------------------------------------------
DO $pos$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT p.oid, p.oid::regprocedure::text AS firma, p.proconfig
      FROM pg_proc p
     WHERE p.oid IN (
              'public.registrar_pago_cliente_fifo_impl(bigint,numeric,text,date,text,text,uuid)'::regprocedure,
              'public.registrar_pago_combinado_cliente_fifo_impl(bigint,jsonb,date,text,text,uuid)'::regprocedure,
              'public.registrar_pagos_pedido_impl(bigint,jsonb,date,text,text,uuid)'::regprocedure,
              'public.imputar_credito_a_pedido_impl(bigint,bigint,numeric)'::regprocedure,
              'public._pagos_excedente_a_favor(bigint)'::regprocedure,
              'public._adelanto_devolver_a_cuenta(bigint[],text)'::regprocedure,
              'public._adelanto_tomar_empleado(bigint)'::regprocedure,
              'public._adelanto_devolver_hasta(bigint,numeric,text)'::regprocedure,
              'public._adelanto_frenar_propia_ficha(bigint,bigint)'::regprocedure,
              'public.crear_nota_credito_venta_impl(bigint,bigint,jsonb,text,text)'::regprocedure,
              'public.pagos_marca_tuvo_adelanto()'::regprocedure,
              'public.pagos_adelanto_con_boleta()'::regprocedure)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM unnest(r.proconfig) c WHERE c ~ '^search_path=.*pg_temp$') THEN
      RAISE EXCEPTION 'mig NNN · % no termina su search_path en pg_temp (%)', r.firma, r.proconfig;
    END IF;
    -- Las _impl las llama su wrapper DEFINER; los helpers, las RPCs; el trigger, el executor.
    IF has_function_privilege('anon', r.oid, 'EXECUTE')
       OR has_function_privilege('authenticated', r.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig NNN · % quedó con EXECUTE para anon o authenticated', r.firma;
    END IF;
  END LOOP;

  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.registrar_pago_cliente_fifo_impl(bigint,numeric,text,date,text,text,uuid)'::regprocedure)
       !~ 'v_forma = ''adelanto_sueldo'' THEN'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.registrar_pago_combinado_cliente_fifo_impl(bigint,jsonb,date,text,text,uuid)'::regprocedure)
       !~ '= ''adelanto_sueldo'' THEN'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.registrar_pagos_pedido_impl(bigint,jsonb,date,text,text,uuid)'::regprocedure)
       ~ '_forma_pago_de_cobro\(v_metodo->>''forma_pago'', true\)'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.imputar_credito_a_pedido_impl(bigint,bigint,numeric)'::regprocedure)
       !~ 'IF NOT public\.es_admin\(\) THEN'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.imputar_credito_a_pedido_impl(bigint,bigint,numeric)'::regprocedure)
       ~ 'v_rol'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.cancelar_pedido_con_stock(bigint,text,uuid,text)'::regprocedure)
       !~ '_adelanto_devolver_a_cuenta'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.cambiar_cliente_pedido(bigint,bigint,uuid,jsonb,numeric,numeric,numeric,text,text)'::regprocedure)
       !~ '_adelanto_devolver_a_cuenta'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public._pagos_excedente_a_favor(bigint)'::regprocedure)
       !~ '_adelanto_devolver_a_cuenta'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.desimputar_pago(bigint,bigint)'::regprocedure)
       !~ '_adelanto_devolver_a_cuenta'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.eliminar_pedido_completo(bigint,uuid,text,boolean)'::regprocedure)
       !~ '_adelanto_devolver_a_cuenta'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.crear_nota_credito_venta_impl(bigint,bigint,jsonb,text,text)'::regprocedure)
       !~ '_adelanto_devolver_hasta\(p_pedido_id, GREATEST\(v_total - v_falta_adl, 0\)'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.crear_nota_credito_venta_impl(bigint,bigint,jsonb,text,text)'::regprocedure)
       !~ 'SET adelanto_devuelto = round\(v_adelanto, 2\)'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public._comision_lineas(bigint[])'::regprocedure)
       !~ 'SUM\(n\.adelanto_devuelto\)'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public._metas_logrado(bigint[])'::regprocedure)
       !~ 'WHERE tp\.tuvo_adelanto_sueldo'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.reporte_gerencial(bigint,date,date,boolean,boolean)'::regprocedure)
       !~ 'SUM\(n\.adelanto_devuelto\)'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public._adelanto_devolver_a_cuenta(bigint[],text)'::regprocedure)
       !~ '_adelanto_frenar_propia_ficha\(r\.id, r\.cliente_id\)'
     OR (SELECT count(*) FROM pg_proc
          WHERE oid IN ('public.cancelar_pedido_con_stock(bigint,text,uuid,text)'::regprocedure,
                        'public.cambiar_cliente_pedido(bigint,bigint,uuid,jsonb,numeric,numeric,numeric,text,text)'::regprocedure,
                        'public.desimputar_pago(bigint,bigint)'::regprocedure,
                        'public.eliminar_pedido_completo(bigint,uuid,text,boolean)'::regprocedure,
                        'public.registrar_pagos_pedido_impl(bigint,jsonb,date,text,text,uuid)'::regprocedure,
                        'public.crear_nota_credito_venta_impl(bigint,bigint,jsonb,text,text)'::regprocedure)
            AND prosrc ~ '_adelanto_tomar_empleado\(p_pedido_id\)') <> 6 THEN
    RAISE EXCEPTION 'mig NNN · un parche no quedó';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pagos_adelanto_con_boleta'
                  AND conrelid = 'public.pagos'::regclass AND convalidated)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_pagos_adelanto_con_boleta'
                     AND tgrelid = 'public.pagos'::regclass AND tgenabled = 'O')
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_pagos_marca_tuvo_adelanto'
                     AND tgrelid = 'public.pagos'::regclass AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'mig NNN · el freno del adelanto no quedó';
  END IF;

  -- La marca cubre toda boleta con un adelanto vivo.
  IF EXISTS (SELECT 1 FROM public.pagos g JOIN public.pedidos p ON p.id = g.pedido_id
              WHERE g.forma_pago = 'adelanto_sueldo' AND NOT p.tuvo_adelanto_sueldo) THEN
    RAISE EXCEPTION 'mig NNN · hay boletas con adelanto sin la marca tuvo_adelanto_sueldo';
  END IF;

  -- Los wrappers no cambiaron: siguen siendo lo que llama el front.
  FOR r IN SELECT * FROM (VALUES
    ('public.registrar_pago_cliente_fifo(bigint,numeric,text,date,text,text,uuid,uuid)'),
    ('public.registrar_pago_combinado_cliente_fifo(bigint,jsonb,date,text,text,uuid,uuid)'),
    ('public.registrar_pagos_pedido(bigint,jsonb,date,text,text,uuid,uuid)'),
    ('public.imputar_credito_a_pedido(bigint,bigint,numeric,uuid)'),
    ('public.cancelar_pedido_con_stock(bigint,text,uuid,text)'),
    ('public.cambiar_cliente_pedido(bigint,bigint,uuid,jsonb,numeric,numeric,numeric,text,text)'),
    ('public.desimputar_pago(bigint,bigint)'),
    ('public.crear_nota_credito_venta(bigint,bigint,jsonb,text,text,uuid)')
  ) AS t(f) LOOP
    IF NOT has_function_privilege('authenticated', r.f::regprocedure, 'EXECUTE')
       OR has_function_privilege('anon', r.f::regprocedure, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig NNN · los permisos de % cambiaron', r.f;
    END IF;
  END LOOP;
END
$pos$;

COMMIT;
