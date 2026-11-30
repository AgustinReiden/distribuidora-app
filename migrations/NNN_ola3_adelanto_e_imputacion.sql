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
--   #1728 (28/11) · imputar un saldo a favor A MANO a una boleta elegida es sólo del admin; lo
--        normal es la imputación automática (FIFO).
--
--  1 · El pago a cuenta de la ficha (registrar_pago_cliente_fifo_impl y la combinada) rechaza el
--      adelanto: el FIFO deja lo que sobra como saldo a favor, y una boleta futura lo absorbía sin
--      figurar como adelanto (Com-B7). El pago a cuenta con plata sigue siendo de admin y encargado.
--  2 · El adelanto se carga contra la boleta elegida (registrar_pagos_pedido_impl), con el tope de
--      lo que falta que ese camino ya tiene. Sólo admin y encargado (los que lo cargaban por el
--      FIFO): para el resto la forma sigue siendo inválida. Que sea la ficha de un empleado activo
--      lo sigue exigiendo trg_pagos_cuenta_empleado.
--  3 · Ningún camino deja un adelanto suelto: CHECK pagos_adelanto_con_boleta (forma
--      adelanto_sueldo ⇒ pedido_id) y, delante, trg_pagos_adelanto_con_boleta con el motivo. Hoy lo
--      harían la cancelación, el cambio de cliente (lo que no viaja y el excedente), quitar el pago
--      de la boleta (desimputar_pago) y el FIFO: ahora se rechazan. La baja de total ya no lo
--      hacía (desafectar_sobrepago_pedido recorta el adelanto y la cuenta del empleado lo
--      devuelve), y la NC no toca el adelanto (su crédito es forma nota_credito). Qué hacer con el
--      adelanto al cancelar o cambiar de cliente queda para el dueño (devolverlo a la cuenta del
--      empleado o pedir que se anule antes): mientras tanto, la operación se rechaza con el motivo.
--  4 · imputar_credito_a_pedido_impl: sólo un admin (es_admin(), que mira activo). La rama del
--      encargado con la caja cerrada queda sin uso y se va.
--
-- PREMISAS: el md5 de prosrc de cada función que se parchea (los de prod el 30/11, en la 563), que
-- el CHECK y el trigger no existan, y que no haya ningún adelanto suelto (medido el 30/11: 0 de 12).
--
-- LOCKS: el CHECK toma ACCESS EXCLUSIVE sobre pagos (NOWAIT) y lo valida en la misma transacción.
-- Ningún orden de locks de una RPC cambia.
--
-- Revertir: las cuatro funciones a su cuerpo de la 563 (está en el ledger), DROP TRIGGER
-- trg_pagos_adelanto_con_boleta, DROP FUNCTION pagos_adelanto_con_boleta() y DROP CONSTRAINT
-- pagos_adelanto_con_boleta.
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

DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.registrar_pago_cliente_fifo_impl(bigint,numeric,text,date,text,text,uuid)',      'a7911445aefcdeb03ccf2c627d6a6fc4'),
    ('public.registrar_pago_combinado_cliente_fifo_impl(bigint,jsonb,date,text,text,uuid)',  '927e022cd9ae733b581f9f602282c63c'),
    ('public.registrar_pagos_pedido_impl(bigint,jsonb,date,text,text,uuid)',                 '9a7e9a37572f87cd70d7415ac79bd2d4'),
    ('public.imputar_credito_a_pedido_impl(bigint,bigint,numeric)',                          '19ae6e2e89358547b2f171c4e7c24452')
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
    -- cargaban por el FIFO de la ficha); para el resto sigue siendo una forma invalida. Que la
    -- boleta sea de la ficha de un empleado activo lo exige trg_pagos_cuenta_empleado.
    PERFORM public._forma_pago_de_cobro(v_metodo->>'forma_pago', NOT public.es_encargado_o_admin());
$v$, 1);
  v := pg_temp.adl_parche(v,
$v$      public._forma_pago_de_cobro(v_metodo->>'forma_pago', true), p_fecha,
$v$,
$v$      public._forma_pago_de_cobro(v_metodo->>'forma_pago', NOT public.es_encargado_o_admin()), p_fecha,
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
-- 3 · Ningún camino deja un adelanto suelto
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
  -- boleta, un excedente o el FIFO).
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
              'public.pagos_adelanto_con_boleta()'::regprocedure)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM unnest(r.proconfig) c WHERE c ~ '^search_path=.*pg_temp$') THEN
      RAISE EXCEPTION 'mig NNN · % no termina su search_path en pg_temp (%)', r.firma, r.proconfig;
    END IF;
    -- Las _impl las llama su wrapper DEFINER; el trigger, el executor. Nadie de afuera.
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
       ~ 'v_rol' THEN
    RAISE EXCEPTION 'mig NNN · un parche no quedó';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pagos_adelanto_con_boleta'
                  AND conrelid = 'public.pagos'::regclass AND convalidated)
     OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_pagos_adelanto_con_boleta'
                     AND tgrelid = 'public.pagos'::regclass AND tgenabled = 'O') THEN
    RAISE EXCEPTION 'mig NNN · el freno del adelanto no quedó';
  END IF;

  -- Los wrappers no cambiaron: siguen siendo lo que llama el front.
  FOR r IN SELECT * FROM (VALUES
    ('public.registrar_pago_cliente_fifo(bigint,numeric,text,date,text,text,uuid,uuid)'),
    ('public.registrar_pago_combinado_cliente_fifo(bigint,jsonb,date,text,text,uuid,uuid)'),
    ('public.registrar_pagos_pedido(bigint,jsonb,date,text,text,uuid,uuid)'),
    ('public.imputar_credito_a_pedido(bigint,bigint,numeric,uuid)')
  ) AS t(f) LOOP
    IF NOT has_function_privilege('authenticated', r.f::regprocedure, 'EXECUTE')
       OR has_function_privilege('anon', r.f::regprocedure, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig NNN · los permisos de % cambiaron', r.f;
    END IF;
  END LOOP;
END
$pos$;

COMMIT;
