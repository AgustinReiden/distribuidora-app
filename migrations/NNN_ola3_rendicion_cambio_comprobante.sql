-- =========================================================================
-- NNN · OLA 3 · EL CAMBIO DE COMPROBANTE DE UN ENTREGADO TOMA LA RENDICIÓN (#1744, #1746; parte de #1690)
--
-- Se aplica en LF, sobre la 574. Ensayos: scripts/test-ola3-rendicion-cambio-comprobante.sql (la toma,
-- en una sesión; sin esta migración falla, con ella ENSAYO OK) y la carrera con dos sesiones,
-- scripts/concurrencia/r1744-comprobante-y-cierre.sh (con su control negativo
-- scripts/concurrencia/controles-negativos-r1744.sql).
--
-- El problema (#1744): la 567 hizo que todo cambio de la ENTREGA (la fecha o el día, el estado, el chofer)
-- tome la rendición de ese día, compartida y sin esperar, por cualquier camino: lo hace el trigger
-- trg_pedidos_anular_control, que es AFTER UPDATE OF fecha_entrega, estado, transportista_id. Pero lo que
-- la rendición cuenta de una entrega (_rendicion_entregas) es también su TOTAL y si es vale blanco, y eso
-- lo cambia cambiar_tipo_factura_pedido (ZZ↔FC, y a o desde vale blanco) sin tocar ninguna de esas tres
-- columnas: el trigger no corre y la rendición no se toma. Su guarda de caja (sólo a o desde vale blanco)
-- lee ultima_fecha_caja_cerrada sin la rendición tomada.
--
-- La carrera, con dos sesiones (r1744-comprobante-y-cierre.sh): el encargado cierra la rendición de hoy de
-- un chofer (confirmar_rendicion: la rendición exclusiva, y su trigger congela lo entregado en
-- rendiciones_control.total_entregado_confirmado) y, antes de su COMMIT, el admin pasa a vale blanco una
-- boleta entregada hoy por ese chofer. La guarda de caja no ve el cierre sin COMMIT y el cambio entra:
-- queda una rendición confirmada con una entrega que ya no cuenta (la foto dice $ X y lo vivo $ X − la
-- boleta). Al revés (el cambio primero, sin COMMIT, y el cierre después), el cierre no espera y congela la
-- boleta como estaba antes del cambio.
--
-- Qué cambia:
--  1 · cambiar_tipo_factura_pedido, con el pedido ya tomado (FOR UPDATE) y antes de cualquier guarda o
--      cambio, toma la rendición del día de la entrega de un pedido entregado con chofer, compartida y sin
--      esperar, como _rendicion_frenar_cambio_entrega (la 567): si se está cerrando, 40001 («volvé a
--      intentar»); si el cambio la toma primero, el cierre espera su COMMIT y congela la boleta ya
--      cambiada. Como no espera, no invierte ningún orden de locks. No frena nada por el estado de la
--      rendición: qué se puede cambiar en un día cerrado sigue igual (a o desde vale blanco, la guarda de
--      caja de siempre, que ahora corre con la rendición tomada; ZZ↔FC, sólo el admin, sin guarda de caja).
--      Un pedido sin chofer (un retiro) o no entregado no está en ninguna rendición: no toma nada.
--  2 · #1746: el comentario de revertir_cancelacion_pedido sobre su guarda de la fecha de entrega decía
--      que el trigger borraría el control de la rendición; desde la 567 no borra una cerrada (frena el
--      cambio). Sólo cambia el comentario: la guarda y su mensaje quedan iguales.
--
-- Lo que #1744 nombraba y queda como está, a propósito:
--  · cancelar_pedido_con_stock (rama vale blanco) y la guarda de caja de cambiar_cliente_pedido: un vale
--    blanco no está en lo que la rendición cuenta (ni entregas ni cobros), así que su cambio no puede dejar
--    una foto distinta de lo vivo; cambiar_cliente_pedido rechaza un entregado. Su guarda de caja es de la
--    sucursal (ultima_fecha_caja_cerrada) y no tiene una rendición que tomar.
--  · Las masivas y el camino de REST ya la toman (la 567 y #1342).
--  · El cambio de comprobante de una boleta de una rendición ya cerrada (ZZ↔FC no mira la caja; a o desde
--    vale blanco mira la de la sucursal, no la del chofer, y una disconformidad no la cierra) cambia lo vivo
--    después de la foto: es una regla de negocio, no una carrera, y va aparte. (Por REST no se puede: el
--    GRANT UPDATE de pedidos no tiene total ni tipo_factura.)
--
-- En prod (04/12): de las 391 rendiciones confirmadas o resueltas con foto, 0 tienen lo entregado
-- congelado (total_entregado_confirmado) distinto de lo vivo (_rendicion_entregas): la carrera no dejó
-- rastro (la consulta va en el PR).
--
-- PREMISAS: el md5 de prosrc de las dos funciones (los de prod el 04/12, en la 574), que el ancla de cada
-- una aparezca una sola vez, y que cambiar_tipo_factura_pedido no tome ya la rendición.
-- LOCKS: ningún orden nuevo (el try no espera). Los CREATE OR REPLACE toman el lock de pg_proc de cada
-- función: con lock_timeout.
-- Revertir: las dos funciones a su cuerpo de antes (están en el ledger y en la foto del esquema).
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
    ('public.cambiar_tipo_factura_pedido(bigint,character varying,uuid)', 'b22c82d8d45127b50e0d70e8999c55be'),
    ('public.revertir_cancelacion_pedido(bigint,uuid)',                    '2f8e40c82fc46c4527a1a64b14a76793'),
    ('public._rendicion_clave(uuid,date,bigint)',                          '4823d84b9f2ed5027fa1da64dd6e2fee')
  ) AS t(f, h)
  LOOP
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure(r.f);
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
END
$premisas$;

-- Parche por ancla (el de la 567): cada ancla tiene que aparecer exactamente las veces que se espera.
CREATE OR REPLACE FUNCTION pg_temp.cc_parche(p_def text, p_viejo text, p_nuevo text, p_veces int)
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

-- -------------------------------------------------------------------------
-- 1 · cambiar_tipo_factura_pedido toma la rendición del día de la entrega
-- -------------------------------------------------------------------------
DO $comprobante$
DECLARE
  v_def text := pg_get_functiondef('public.cambiar_tipo_factura_pedido(bigint,character varying,uuid)'::regprocedure);
BEGIN
  v_def := pg_temp.cc_parche(v_def,
    E'    RETURN jsonb_build_object(''success'', true, ''sin_cambio'', true);\n  END IF;\n',
    E'    RETURN jsonb_build_object(''success'', true, ''sin_cambio'', true);\n  END IF;\n'
    '\n'
    '  -- #1744: el comprobante de un entregado cambia lo que su rendición cuenta (_rendicion_entregas suma el\n'
    '  -- total y deja afuera el vale blanco), y el trigger de la entrega (trg_pedidos_anular_control) no corre:\n'
    '  -- no cambia la fecha, el estado ni el chofer. Se toma la rendición de ese día como lo hace él\n'
    '  -- (_rendicion_frenar_cambio_entrega): compartida y sin esperar, con el pedido ya tomado. Si se está\n'
    '  -- cerrando, 40001; si no, el cierre espera este COMMIT y congela la boleta ya cambiada, y la guarda de\n'
    '  -- caja de abajo lee un cierre ya confirmado. No frena por el estado: eso lo deciden las guardas de abajo.\n'
    '  IF v_pedido.estado = ''entregado'' AND v_pedido.fecha_entrega IS NOT NULL AND v_pedido.transportista_id IS NOT NULL\n'
    '     AND NOT pg_try_advisory_xact_lock_shared(public._rendicion_clave(\n'
    '           v_pedido.transportista_id,\n'
    '           (v_pedido.fecha_entrega AT TIME ZONE ''America/Argentina/Buenos_Aires'')::date,\n'
    '           v_sucursal)) THEN\n'
    '    RAISE EXCEPTION ''La rendición del % de ese transportista se está controlando o editando en este momento: volvé a intentar en unos segundos.'',\n'
    '      to_char((v_pedido.fecha_entrega AT TIME ZONE ''America/Argentina/Buenos_Aires'')::date, ''DD/MM/YYYY'')\n'
    '      USING ERRCODE = ''40001'';\n'
    '  END IF;\n', 1);
  EXECUTE v_def;
END
$comprobante$;

-- -------------------------------------------------------------------------
-- 2 · #1746: el comentario de revertir_cancelacion_pedido
-- -------------------------------------------------------------------------
DO $revertir$
DECLARE
  v_def text := pg_get_functiondef('public.revertir_cancelacion_pedido(bigint,uuid)'::regprocedure);
BEGIN
  v_def := pg_temp.cc_parche(v_def,
    E'  -- Sin chofer y sin fecha de entrega, el control de la rendición de ese día se\n'
    E'  -- borraría (anular_control_por_cambio_fecha_entrega).\n',
    E'  -- Un pedido con fecha de entrega fue de lo entregado de ese día: revertir la cancelación lo deja\n'
    E'  -- sin chofer y sin fecha de entrega, y cambiaría lo que ese día cuenta. Se carga un pedido nuevo.\n'
    E'  -- (anular_control_por_cambio_fecha_entrega ya no borra una rendición cerrada desde la 567: frena\n'
    E'  -- el cambio. La guarda sigue siendo ésta, con su mensaje: #1746.)\n', 1);
  EXECUTE v_def;
END
$revertir$;

COMMIT;
