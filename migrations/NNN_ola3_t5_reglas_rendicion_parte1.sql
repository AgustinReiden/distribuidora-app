-- =========================================================================
-- NNN · T5 (parte 1 de 2) · LAS REGLAS DE LA RENDICIÓN: LAS CAJAS, EL CONTROL Y LAS JORNADAS
-- (ola 3 de #1603, tanda T5 de #1690; puntos de #1554, #1392, #1564 y #1601)
--
-- Se aplica en LF, sobre la 559; la parte 2 la pide. Ensayo: scripts/test-ola3-t5-reglas-rendicion.sql
-- (pide las dos: sin ellas falla; con ellas, ENSAYO OK).
--
-- Decisiones del dueño (26/11) que aplica:
--   D6 · confirmar la rendición del chofer A traba sólo los cobros de A de ese día (y de antes):
--        los otros choferes y la oficina siguen cargando.
--   D8 · una rendición en disconformidad cuenta como cerrada. Los cobros ya los mandaba al día
--        siguiente la T4; acá, todo lo demás: gastos, pagos al personal y entregas.
--
--  1 · Rend-B4 / D6 · guard_pago_fecha_cerrada mira la caja de QUIEN COBRÓ (pagos.cobrado_por,
--      T4), no la de toda la sucursal. ultima_fecha_caja_cerrada y rendicion_dia_cerrada reciben
--      p_cobrado_por (opcional: sin él, la sucursal entera, como antes, para los que la usan así),
--      y las cuatro RPCs de cobro le preguntan por el que cobra. El trigger pasa a llamarse
--      trg_pagos_zzz_guard_fecha_cerrada para correr después de trg_pagos_zz_cobrado_por, que es
--      el que fija de quién es el cobro. Con el mismo criterio (#1329, son espejo del guard):
--      cambiarle la forma a un cobro (actualizar_forma_pago_pago), anularlo
--      (pagos_guard_anulacion_caja_cerrada; tampoco el de una rendición en disconformidad, que está
--      cerrada: decisión del dueño 28/11) y pasárselo a otro (corregir_cobro_rendicion, T4: no a
--      quien tiene la caja cerrada hasta su fecha).
--      Anular una salvedad repone el cobro recortado en la caja de quien lo cobró (decisión del
--      dueño 28/11): si el día de esa caja está cerrado, eligiendo «cobrador» va a su próximo día abierto; la caja que mira
--      es la de ese cobrador (el dueño del pago vivo; el guardado en el recorte si el recorte lo
--      borró), no la de la sucursal, y su disconformidad cuenta como cerrada (D8). Y si el día que
--      se entregó la boleta la rendición de quien la cobró o del chofer que la entregó está cerrada
--      (confirmada, resuelta o en disconformidad; #1327, antes se rechazaba siempre que la caja de
--      la sucursal estaba cerrada ese día), el admin la puede anular igual eligiendo a dónde
--      va la diferencia que recortó la salvedad (anular_salvedad recibe p_destino_cobro):
--      'cobrador' (vuelve como un cobro nuevo en el próximo día abierto de quien cobró: hoy, o el
--      siguiente si hoy también está cerrado) o 'cliente' (no se repone: la boleta vuelve a su
--      total y el cliente la debe). También pide elegir un recorte cuyo cobro es de un día cerrado
--      (o en disconformidad) de quien lo cobró, y la elección vale para cada recorte con la caja
--      cerrada: el de una caja abierta se repone como siempre. Sin elegir, se rechaza con el motivo.
--      La rendición cerrada (su foto) no cambia.
--      Lo que sigue mirando la caja de la sucursal entera (más estricto, no se tocó): imputar un
--      crédito (el crédito aplicado no cambia de caja: el pedazo hereda la de su padre, T4), el
--      cambio de comprobante, la cancelación de un vale blanco y el pedido entregado en un día
--      cerrado (_pedido_en_caja_cerrada, que anular_salvedad ya no usa).
--  2 · m1 / D8 · control_rendicion_cerrado cuenta la disconformidad como cerrada, y
--      anular_control_por_cambio_fecha_entrega (su espejo) también. Además ese trigger ya no borra
--      una disconformidad por ningún camino: un cambio de entrega del server (la cancelación de un
--      vale blanco o de una boleta entregada, el cambio de cliente) sobre un día en disconformidad
--      se rechaza. La guarda de caja de esas funciones sólo mira confirmada y resuelta.
--      La forma de pago de un cobro de una disconformidad sí se corrige (decisión del dueño 29/11),
--      sin reabrirla, y sólo un admin (actualizar_forma_pago_pago y corregir_cobro_rendicion);
--      quién cobró, no (corregir_cobro_rendicion lo rechaza).
--      Y desmarcar_rendicion_controlada («Reabrir control») rechaza una disconformidad para todos,
--      admin incluido (decisión del dueño 28/11: sale sólo resolviéndola); antes se reabría y se
--      confirmaba sin resolver, y al borrar la fila se perdía disconformidad_at.
--  3 · 1601-b2 · control_rendicion_cerrado, ultima_fecha_caja_cerrada y rendicion_dia_cerrada
--      rechazan a un usuario desactivado (su token puede seguir vivo, #1474).
--  4 · Rend-B1 · se elimina marcar_rendicion_controlada: ninguna pantalla la usaba, dejaba una
--      fila «pendiente» que se informaba controlada y no tomaba la rendición. En prod no hay
--      ninguna fila «pendiente».
--  5 · Rend-B2 · consultar_control_rendicion: «controlada» es que alguien la controló
--      (confirmada, en disconformidad o resuelta), no que haya una fila.
--  6 · Rend-B6 · jornadas_transportista y jornada_transportista_detalle: sin la ventana de 90
--      días (una entrega cuenta por su día aunque el pedido sea más viejo), y el monto de un
--      cancelado sale del total que tenía al cancelarse (la foto de la 559), no de total_real
--      (que es la base del margen, no lo que valía la boleta).
--  7 · 1564-b3 · jornadas_preventista y jornadas_transportista devuelven el nombre sólo de
--      alguien de la sucursal activa (o que tiene pedidos en ella).
--  8 · auditoria_definer_sin_rol: la lista blanca con las firmas y los cuerpos nuevos.
--
-- PREMISAS: el md5 de prosrc de cada función que se reemplaza o se parchea (los de prod el
-- 27/11, tras la 559) y el trigger de fecha de pagos. Las funciones grandes se parchean por ancla,
-- como la 548 y la T4: se lee el cuerpo vivo, se reemplaza cada ancla (exactamente las veces
-- esperadas) y se ejecuta.
--
-- LOCKS: SHARE ROW EXCLUSIVE NOWAIT sobre pagos (se recrea su trigger). Ningún orden de locks cambia.
--
-- Revertir (después de la parte 2): cada función a su cuerpo de la 559 (está en el ledger),
-- recrear marcar_rendicion_controlada (mig 547/1547) y las firmas viejas
-- (ultima_fecha_caja_cerrada(bigint), rendicion_dia_cerrada(date,bigint), anular_salvedad(bigint,text))
-- y el trigger con su nombre de antes.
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

LOCK TABLE public.pagos IN SHARE ROW EXCLUSIVE MODE NOWAIT;

DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.marcar_rendicion_controlada(date,uuid)',                                'ecf4d041cef8c5495e75fa87d46fecb1'),
    ('public.consultar_control_rendicion(uuid,date)',                                '769e3f23230af91114f59ac146f478a7'),
    ('public.jornadas_transportista(date,date,uuid)',                                '01d2dc694573501c75c5cc4528f422fa'),
    ('public.jornada_transportista_detalle(date,uuid)',                              '8b8d12eaad323e7b609ba720f679a5d2'),
    ('public.jornadas_preventista(date,date,uuid)',                                  'ee5c4ea64ba52b98cb5e20d95ed692dd'),
    ('public.control_rendicion_cerrado(uuid,bigint,date)',                           '3a5ed52d20b27cf1cb3820b95aa53153'),
    ('public.ultima_fecha_caja_cerrada(bigint)',                                     'cd39eceb6d9f4372c49a267151fb5c08'),
    ('public.rendicion_dia_cerrada(date,bigint)',                                    '96bf9397648d73a7b77a2f84eb45cf24'),
    ('public.guard_pago_fecha_cerrada()',                                            'a763cdd5980b0e0f18cb549ee97629de'),
    ('public.anular_control_por_cambio_fecha_entrega()',                             '00192ce77008c190570037f8a7f3849f'),
    ('public.marcar_entrega_y_pago_masivo_impl(bigint[],uuid,text,date)',            '6154b342a018632f3531eda98174a415'),
    ('public.marcar_pagos_masivo_impl(bigint[],text,date,uuid)',                     '478c88e6a16636682325263d58f5bb76'),
    ('public.registrar_pago_cliente_fifo_impl(bigint,numeric,text,date,text,text,uuid)', 'b64b3575f925e57f41629d01761a0dd5'),
    ('public.registrar_pago_combinado_cliente_fifo_impl(bigint,jsonb,date,text,text,uuid)', '1fbe2216a169e229201d72e04b3445b4'),
    ('public.pagos_cobrado_por()',                                                   '9b1238813541f8268e460b792ed62b3e'),
    ('public.actualizar_forma_pago_pago(bigint,text)',                               '635b6cb520d332bd543fec2043414500'),
    ('public.pagos_guard_anulacion_caja_cerrada()',                                  '649493239bdded558fe4a55649c1c60c'),
    ('public.corregir_cobro_rendicion(bigint,text,uuid,text)',                       'e7e2c761592658de4d4c1988630bc8bb'),
    ('public.anular_salvedad(bigint,text)',                                          'a9c4a365f07c047397cb7ea532f23510'),
    ('public.desmarcar_rendicion_controlada(date,uuid)',                             '2ef77e1fe3c0d8d59b330d6e8a038eee'),
    ('public.auditoria_definer_sin_rol()',                                           '0584667cb81b0a3569055a9d7c8297ec')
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

  FOR r IN SELECT * FROM (VALUES
    ('public.ultima_fecha_caja_cerrada(bigint,uuid)'),
    ('public.rendicion_dia_cerrada(date,bigint,uuid)'),
    ('public.anular_salvedad(bigint,text,text)')
  ) AS t(f) LOOP
    IF to_regprocedure(r.f) IS NOT NULL THEN
      RAISE EXCEPTION 'mig NNN · % ya existe', r.f;
    END IF;
  END LOOP;

  SELECT pg_get_triggerdef(oid) INTO v FROM pg_trigger
   WHERE tgname = 'trg_pagos_guard_fecha_cerrada' AND tgrelid = 'public.pagos'::regclass;
  IF v IS DISTINCT FROM 'CREATE TRIGGER trg_pagos_guard_fecha_cerrada BEFORE INSERT OR UPDATE OF fecha, monto ON public.pagos FOR EACH ROW EXECUTE FUNCTION guard_pago_fecha_cerrada()' THEN
    RAISE EXCEPTION 'mig NNN · el trigger de fecha de pagos cambió (%)', v;
  END IF;
  -- El guard tiene que correr después del que fija cobrado_por (los BEFORE van por nombre).
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_pagos_zz_cobrado_por'
                    AND tgrelid = 'public.pagos'::regclass) THEN
    RAISE EXCEPTION 'mig NNN · falta trg_pagos_zz_cobrado_por (la T4a)';
  END IF;

  -- Rend-B1: una fila «pendiente» es lo único que dejaba marcar_rendicion_controlada.
  IF EXISTS (SELECT 1 FROM public.rendiciones_control WHERE estado = 'pendiente') THEN
    RAISE EXCEPTION 'mig NNN · hay rendiciones «pendiente»: mirar de dónde salieron antes de sacar marcar_rendicion_controlada';
  END IF;
END
$premisas$;

-- Parche por ancla: cada ancla tiene que aparecer exactamente las veces que se espera.
CREATE OR REPLACE FUNCTION pg_temp.t5_parche(p_def text, p_viejo text, p_nuevo text, p_veces int)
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
-- 1 · 1601-b2, D6 y D8: las guardas de caja y de control
-- -------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.control_rendicion_cerrado(p_transportista_id uuid, p_sucursal_id bigint, p_fecha date)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
BEGIN
  -- Sin sucursal no hay rendición que mirar. `_guardar_gasto` llega acá con la
  -- fila vieja vacía al crear un gasto: `NULL AND f()` evalúa f() igual.
  IF p_sucursal_id IS NULL THEN
    RETURN false;
  END IF;

  -- #1175: lo llama pedidos_proteger_columnas (INVOKER, como authenticated),
  -- que no ve rendiciones_control por RLS. Booleano, sin montos. Misma
  -- naturaleza que rendicion_dia_cerrada (lista blanca de SEG-A).
  -- #1334: sólo de las sucursales del que llama. Levanta porque la usan los
  -- guards, y un false les abriría el control cerrado. El server (auth.uid()
  -- NULL) no pasa por acá.
  -- 1601-b2 (T5): y de un usuario activo: el token de un desactivado sigue vivo (#1474).
  IF auth.uid() IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM usuario_sucursales us
        WHERE us.usuario_id = auth.uid() AND us.sucursal_id = p_sucursal_id) THEN
    RAISE EXCEPTION 'Acceso denegado: la sucursal % no está asignada al usuario', p_sucursal_id
      USING ERRCODE = '42501';
  END IF;
  IF auth.uid() IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM perfiles pe WHERE pe.id = auth.uid() AND COALESCE(pe.activo, true)) THEN
    RAISE EXCEPTION 'Acceso denegado: el usuario está desactivado' USING ERRCODE = '42501';
  END IF;

  -- D8 (T5, decisión del dueño 26/11): una disconformidad cuenta como cerrada. Lo que ya estaba
  -- se corrige al resolverla (o con «Editar cierre»); un gasto, un pago al personal o una entrega
  -- nuevos no le entran. Los cobros que llegan después van al día siguiente (_rendicion_pagos,
  -- la T4). Espejo: anular_control_por_cambio_fecha_entrega.
  RETURN EXISTS (SELECT 1 FROM rendiciones_control
                  WHERE transportista_id = p_transportista_id
                    AND sucursal_id = p_sucursal_id
                    AND fecha = p_fecha
                    AND estado IN ('confirmada', 'resuelta', 'disconformidad'));
END;
$function$;

DROP FUNCTION public.ultima_fecha_caja_cerrada(bigint);
CREATE FUNCTION public.ultima_fecha_caja_cerrada(p_sucursal_id bigint, p_cobrado_por uuid DEFAULT NULL::uuid)
 RETURNS date
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
BEGIN
  -- #1334: sólo de las sucursales del que llama. Levanta porque la usan los
  -- guards, y un NULL les abriría la caja cerrada. El server (auth.uid() NULL) no
  -- pasa por acá. 1601-b2 (T5): y de un usuario activo.
  IF auth.uid() IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM usuario_sucursales us
        WHERE us.usuario_id = auth.uid() AND us.sucursal_id = p_sucursal_id) THEN
    RAISE EXCEPTION 'Acceso denegado: la sucursal % no está asignada al usuario', p_sucursal_id
      USING ERRCODE = '42501';
  END IF;
  IF auth.uid() IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM perfiles pe WHERE pe.id = auth.uid() AND COALESCE(pe.activo, true)) THEN
    RAISE EXCEPTION 'Acceso denegado: el usuario está desactivado' USING ERRCODE = '42501';
  END IF;

  -- D6 (T5, decisión del dueño 26/11): con p_cobrado_por, la caja de esa persona (el último día
  -- que se le confirmó o resolvió); confirmar la de un chofer no traba los cobros de los demás.
  -- Sin él, la de la sucursal entera, como siempre (anular un pago, cambiarle la forma, el
  -- cambio de comprobante, la cancelación de un vale blanco).
  RETURN (SELECT MAX(fecha)
            FROM rendiciones_control
           WHERE sucursal_id = p_sucursal_id
             AND (p_cobrado_por IS NULL OR transportista_id = p_cobrado_por)
             AND estado IN ('confirmada','resuelta'));
END;
$function$;
REVOKE ALL ON FUNCTION public.ultima_fecha_caja_cerrada(bigint, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ultima_fecha_caja_cerrada(bigint, uuid) TO authenticated, service_role;

DROP FUNCTION public.rendicion_dia_cerrada(date, bigint);
CREATE FUNCTION public.rendicion_dia_cerrada(p_fecha date, p_sucursal_id bigint DEFAULT NULL::bigint,
                                             p_cobrado_por uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_sucursal bigint;
BEGIN
  v_sucursal := COALESCE(p_sucursal_id, current_sucursal_id());
  IF v_sucursal IS NULL THEN
    RETURN false;
  END IF;

  -- #1334: sólo de las sucursales del que llama. Levanta porque la usan los
  -- guards, y un false les abriría la caja cerrada. El server (auth.uid() NULL)
  -- no pasa por acá. 1601-b2 (T5): y de un usuario activo.
  IF auth.uid() IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM usuario_sucursales us
        WHERE us.usuario_id = auth.uid() AND us.sucursal_id = v_sucursal) THEN
    RAISE EXCEPTION 'Acceso denegado: la sucursal % no está asignada al usuario', v_sucursal
      USING ERRCODE = '42501';
  END IF;
  IF auth.uid() IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM perfiles pe WHERE pe.id = auth.uid() AND COALESCE(pe.activo, true)) THEN
    RAISE EXCEPTION 'Acceso denegado: el usuario está desactivado' USING ERRCODE = '42501';
  END IF;

  -- D6 (T5): con p_cobrado_por, sólo la rendición de esa persona ese día.
  RETURN EXISTS (
    SELECT 1 FROM rendiciones_control
    WHERE fecha = p_fecha
      AND sucursal_id = v_sucursal
      AND (p_cobrado_por IS NULL OR transportista_id = p_cobrado_por)
      AND estado IN ('confirmada', 'resuelta')
  );
END;
$function$;
REVOKE ALL ON FUNCTION public.rendicion_dia_cerrada(date, bigint, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rendicion_dia_cerrada(date, bigint, uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.guard_pago_fecha_cerrada()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_limite date;
  v_duenio uuid;
BEGIN
  IF NEW.sucursal_id IS NULL OR NEW.fecha IS NULL THEN
    RETURN NEW;
  END IF;

  -- Reimputacion interna (mig 165): mover plata ya cobrada entre boletas del
  -- mismo cliente no cambia el total del dia, solo a que boleta se aplica. El
  -- desglose por chofer de una rendicion confirmada tampoco cambia: se lee de su
  -- foto (rendicion_pagos_confirmados, #1248). El GUC es transaction-scoped y lo
  -- setean unicamente las funciones de reimputacion (aplicar_credito_cliente,
  -- imputar_credito_a_pedido_impl, _pagos_excedente_a_favor).
  IF current_setting('app.reimputacion_pagos', true) = 'on' THEN
    RETURN NEW;
  END IF;

  -- mig 276 (#833): un credito de NC no es plata de la rendicion (las RPCs de
  -- rendiciones lo excluyen), asi que emitirlo un dia con la caja controlada
  -- no la desbalancea. Quien lo puede crear lo decide pagos_guard_nota_credito.
  IF NEW.forma_pago = 'nota_credito' THEN
    RETURN NEW;
  END IF;

  -- D6 (T5, decisión del dueño 26/11): la caja que mira es la de quien cobró, la rendición a la
  -- que va el cobro (pagos.cobrado_por, T4; lo fija trg_pagos_zz_cobrado_por, que por eso corre
  -- antes: este trigger es trg_pagos_zzz_…). Confirmar la de un chofer ya no traba los cobros de
  -- los otros choferes ni de la oficina. Un pago sin dueño (sin sesión), la caja de la sucursal.
  v_duenio := COALESCE(NEW.cobrado_por,
                       CASE WHEN NEW.de_saldo_a_favor THEN NEW.usuario_id
                            ELSE COALESCE((SELECT pd.transportista_id FROM pedidos pd WHERE pd.id = NEW.pedido_id),
                                          NEW.usuario_id) END);
  v_limite := public.ultima_fecha_caja_cerrada(NEW.sucursal_id, v_duenio);

  IF v_limite IS NOT NULL AND NEW.fecha <= v_limite THEN
    RAISE EXCEPTION 'La caja de la sucursal esta cerrada hasta el % para quien cobró (su rendicion esta controlada). No se puede registrar/editar un pago con fecha %. Reabri la rendicion de ese dia para hacer cambios.',
      to_char(v_limite, 'DD/MM/YYYY'), to_char(NEW.fecha, 'DD/MM/YYYY')
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER trg_pagos_guard_fecha_cerrada ON public.pagos;
CREATE TRIGGER trg_pagos_zzz_guard_fecha_cerrada BEFORE INSERT OR UPDATE OF fecha, monto ON public.pagos
  FOR EACH ROW EXECUTE FUNCTION public.guard_pago_fecha_cerrada();

-- Las cuatro RPCs de cobro: el «sólo hoy» del encargado pregunta por la caja del que cobra.
DO $rpcs_cobro$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.registrar_pago_cliente_fifo_impl(bigint,numeric,text,date,text,text,uuid)'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    'IF public.rendicion_dia_cerrada(p_fecha, v_sucursal_id) THEN',
    '-- D6 (T5): la rendición de quien cobra, no la de toda la sucursal.
    IF public.rendicion_dia_cerrada(p_fecha, v_sucursal_id, v_cobrador) THEN', 1);
  EXECUTE v_def;

  v_def := pg_get_functiondef('public.registrar_pago_combinado_cliente_fifo_impl(bigint,jsonb,date,text,text,uuid)'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    'IF public.rendicion_dia_cerrada(p_fecha, v_sucursal_id) THEN',
    '-- D6 (T5): la rendición de quien cobra, no la de toda la sucursal.
    IF public.rendicion_dia_cerrada(p_fecha, v_sucursal_id, v_cobrador) THEN', 1);
  EXECUTE v_def;

  -- El encargado cobra a su nombre o al del chofer de cada boleta (_cobrador_de_cobro): la caja
  -- de la que pregunta es la que eligió (sin elegir, la suya); el trigger mira cada cobro.
  v_def := pg_get_functiondef('public.marcar_pagos_masivo_impl(bigint[],text,date,uuid)'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    'IF public.rendicion_dia_cerrada(p_fecha, v_sucursal_id) THEN',
    '-- D6 (T5): la rendición de quien cobra, no la de toda la sucursal.
    IF public.rendicion_dia_cerrada(p_fecha, v_sucursal_id, COALESCE(p_cobrado_por, auth.uid())) THEN', 1);
  EXECUTE v_def;

  -- Los cobros de la entrega masiva son del chofer elegido (T4).
  v_def := pg_get_functiondef('public.marcar_entrega_y_pago_masivo_impl(bigint[],uuid,text,date)'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    'IF public.rendicion_dia_cerrada(p_fecha, v_sucursal_id) THEN',
    '-- D6 (T5): la rendición de quien cobra, no la de toda la sucursal.
    IF public.rendicion_dia_cerrada(p_fecha, v_sucursal_id, COALESCE(p_transportista_id, auth.uid())) THEN', 1);
  EXECUTE v_def;

  -- #1329: cambiar la forma y anular un cobro miran la misma caja que el guard (la de quien cobró).
  v_def := pg_get_functiondef('public.actualizar_forma_pago_pago(bigint,text)'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    '  SELECT id, pedido_id, fecha, forma_pago
    INTO v_pago',
    '  SELECT id, pedido_id, fecha, forma_pago, cobrado_por
    INTO v_pago', 1);
  v_def := pg_temp.t5_parche(v_def,
    '  -- #1329: el criterio de guard_pago_fecha_cerrada, que no cubre forma_pago.
  v_limite := public.ultima_fecha_caja_cerrada(v_sucursal_id);',
    '  -- #1329: el criterio de guard_pago_fecha_cerrada, que no cubre forma_pago. D6 (T5): la caja
  -- de quien cobró (sin dueño, la de la sucursal).
  v_limite := public.ultima_fecha_caja_cerrada(v_sucursal_id, v_pago.cobrado_por);', 1);
  -- T5 (decisión del dueño 29/11): la forma de pago de un cobro de una rendición en disconformidad
  -- se corrige (sin reabrirla: la diferencia se recalcula), y como toda corrección de una
  -- disconformidad, la hace un admin. La rendición en la que está el cobro hoy (_rendicion_pagos:
  -- uno que llegó después de la disconformidad ya está en el día siguiente).
  v_def := pg_temp.t5_parche(v_def,
    '  UPDATE pagos
     SET forma_pago = p_forma_pago
   WHERE id = p_pago_id;',
    '  IF NOT es_admin() AND EXISTS (
       SELECT 1
         FROM public._rendicion_pagos(v_sucursal_id, v_pago.fecha, GREATEST(public._tablero_hoy(), v_pago.fecha)) x
         JOIN rendiciones_control rc ON rc.transportista_id = x.t_id AND rc.fecha = x.f
                                    AND rc.sucursal_id = v_sucursal_id AND rc.estado = ''disconformidad''
        WHERE x.pago_id = p_pago_id) THEN
    RAISE EXCEPTION ''Una rendición en disconformidad la corrige un admin'' USING ERRCODE = ''42501'';
  END IF;

  UPDATE pagos
     SET forma_pago = p_forma_pago
   WHERE id = p_pago_id;', 1);
  EXECUTE v_def;

  v_def := pg_get_functiondef('public.pagos_guard_anulacion_caja_cerrada()'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    '  v_limite := public.ultima_fecha_caja_cerrada(OLD.sucursal_id);',
    '  -- D6 (T5): la caja de quien cobró, como guard_pago_fecha_cerrada (sin dueño, la de la sucursal).
  v_limite := public.ultima_fecha_caja_cerrada(OLD.sucursal_id, OLD.cobrado_por);', 1);
  -- T5 (decisión del dueño 28/11): una rendición en disconformidad está cerrada: su cobro no se
  -- anula, como el de una confirmada (la diferencia la imputa el admin al resolverla).
  v_def := pg_temp.t5_parche(v_def,
    '  END IF;

  RETURN OLD;
END;',
    '  END IF;

  -- T5 (decisión del dueño 28/11): tampoco el de una rendición en disconformidad (está cerrada).
  IF OLD.cobrado_por IS NOT NULL
     AND public.control_rendicion_cerrado(OLD.cobrado_por, OLD.sucursal_id, OLD.fecha) THEN
    RAISE EXCEPTION ''La rendición del % de quien cobró está cerrada (confirmada o en disconformidad): no se puede anular un pago de ese día. Reabrí la rendición para hacer cambios.'',
      to_char(OLD.fecha, ''DD/MM/YYYY'') USING ERRCODE = ''42501'';
  END IF;

  RETURN OLD;
END;', 1);
  EXECUTE v_def;

  -- D6 (decisión del dueño 28/11): anular una salvedad repone el cobro recortado en la caja de quien
  -- lo cobró (ya lo hacía la T4); la caja cerrada que mira es la de ese cobrador, no la de la sucursal.
  -- Si su día está cerrado, el cobro vuelve con la fecha de hoy, en su rendición de hoy.
  v_def := pg_get_functiondef('public.anular_salvedad(bigint,text)'::regprocedure);
  -- La firma suma p_destino_cobro (con default: un PWA de antes la llama igual). Se saca la vieja.
  v_def := pg_temp.t5_parche(v_def,
    'CREATE OR REPLACE FUNCTION public.anular_salvedad(p_salvedad_id bigint, p_notas text DEFAULT NULL::text)',
    'CREATE FUNCTION public.anular_salvedad(p_salvedad_id bigint, p_notas text DEFAULT NULL::text,
                                         p_destino_cobro text DEFAULT NULL::text)', 1);
  -- #1327 con la decisión del dueño del 28/11: el admin elige, o se rechaza como antes.
  v_def := pg_temp.t5_parche(v_def,
    '  v_caja_cerrada := public._pedido_en_caja_cerrada(v_salvedad.pedido_id, v_sucursal);
  IF v_caja_cerrada IS NOT NULL THEN
    RETURN jsonb_build_object(''success'', false, ''error'', v_caja_cerrada, ''codigo'', ''caja_cerrada'');
  END IF;',
    '  -- T5 (decisión del dueño 28/11): con la caja de ese día cerrada, el admin (sólo él anula) la
  --     anula igual eligiendo a dónde va la diferencia que recortó: ''cobrador'' (vuelve como un
  --     cobro nuevo de hoy en la rendición de hoy de quien cobró) o ''cliente'' (no se repone y la
  --     boleta queda debiendo). Sin elegir, se rechaza con el motivo, como antes. La foto no cambia.
  IF p_destino_cobro IS NOT NULL AND p_destino_cobro NOT IN (''cobrador'', ''cliente'') THEN
    RETURN jsonb_build_object(''success'', false, ''codigo'', ''destino_invalido'',
      ''error'', ''A dónde va la diferencia: «cobrador» (a la caja de quien cobró) o «cliente» (queda como deuda)'');
  END IF;
  -- La caja que decide es la de quien cobró ese día (D6), no la de toda la sucursal: el día que se
  -- entregó la boleta, la del chofer que la entregó y la del dueño de cada cobro recortado (el del
  -- pago vivo: corregir_cobro_rendicion lo pudo cambiar; si el recorte lo borró, el guardado). Una
  -- disconformidad cuenta como cerrada (D8). Un cobro recortado de otro día con su caja cerrada
  -- también pide elegir, abajo, recorte por recorte (la revisión de la T5; antes volvía hoy sin
  -- preguntar, decisión del 13/11: con «cobrador» sigue pasando eso).
  v_caja_cerrada := NULL;
  SELECT pd.transportista_id, (pd.fecha_entrega AT TIME ZONE ''America/Argentina/Buenos_Aires'')::date
    INTO v_tr_boleta, v_dia_caja
    FROM pedidos pd
   WHERE pd.id = v_salvedad.pedido_id AND pd.sucursal_id = v_sucursal AND pd.estado = ''entregado'';
  IF v_dia_caja IS NOT NULL THEN
    FOR r_rec IN
      SELECT DISTINCT c.u
        FROM (SELECT v_tr_boleta AS u
              UNION ALL
              SELECT COALESCE(pg.cobrado_por, (e->>''cobrado_por'')::uuid, v_tr_boleta, (e->>''usuario_id'')::uuid)
                FROM jsonb_array_elements(COALESCE(v_salvedad.cobro_recortado, ''[]''::jsonb)) e
                LEFT JOIN pagos pg ON pg.id = (e->>''pago_id'')::bigint AND pg.pedido_id = v_salvedad.pedido_id
                                  AND pg.sucursal_id = v_sucursal) c
       WHERE c.u IS NOT NULL
    LOOP
      IF v_dia_caja <= COALESCE(public.ultima_fecha_caja_cerrada(v_sucursal, r_rec.u), ''-infinity''::date)
         OR public.control_rendicion_cerrado(r_rec.u, v_sucursal, v_dia_caja) THEN
        v_caja_cerrada := format(''La boleta se entregó el %s y la rendición de ese día de quien la cobró o la entregó está cerrada (confirmada, resuelta o en disconformidad).'',
                                 to_char(v_dia_caja, ''DD/MM/YYYY''));
        EXIT;
      END IF;
    END LOOP;
  END IF;
  IF v_caja_cerrada IS NOT NULL AND p_destino_cobro IS NULL THEN
    RETURN jsonb_build_object(''success'', false, ''error'', v_caja_cerrada
             || '' Como admin la podés anular igual: elegí si la diferencia que recortó vuelve a la caja de quien cobró (en su próximo día abierto) o queda como deuda del cliente.'',
           ''codigo'', ''caja_cerrada'', ''puede_elegir'', true);
  END IF;', 1);
  v_def := pg_temp.t5_parche(v_def,
    '      ELSE
        v_accion := ''nada'';
      END IF;
',
    '      ELSE
        v_accion := ''nada'';
      END IF;
      -- T5 (la revisión): la elección es de cada recorte cuya caja está cerrada (confirmada, resuelta
      -- o en disconformidad, el día del cobro o hoy). Sin elegir, se pide; con «cliente», ese recorte
      -- queda como deuda; con «cobrador», vuelve en el próximo día abierto de quien cobró (arriba).
      -- Un recorte cuya caja está abierta se repone como siempre, elija lo que elija.
      IF v_rec_cerrado AND p_destino_cobro IS NULL THEN
        RETURN jsonb_build_object(''success'', false, ''codigo'', ''caja_cerrada'', ''puede_elegir'', true, ''error'',
          format(''El cobro del %s que recortó esta salvedad es de una rendición cerrada (confirmada, resuelta o en disconformidad). Como admin la podés anular igual: elegí si esa diferencia vuelve a la caja de quien cobró (en su próximo día abierto) o queda como deuda del cliente.'',
                 to_char((r_rec.e->>''fecha'')::date, ''DD/MM/YYYY'')));
      END IF;
      IF v_rec_cerrado THEN
        v_eligio := true;
        IF p_destino_cobro = ''cliente'' THEN
          v_accion := ''nada'';
        END IF;
      END IF;
', 1);
  v_def := pg_temp.t5_parche(v_def,
    '                            ''cobro_sin_reponer'', v_sin_reponer);',
    '                            ''cobro_sin_reponer'', v_sin_reponer,
                            ''destino_cobro'', CASE WHEN v_caja_cerrada IS NOT NULL OR v_eligio THEN p_destino_cobro END);', 1);
  v_def := pg_temp.t5_parche(v_def,
    '  v_limite_caja   DATE;',
    '  v_limite_caja   DATE;
  v_tr_boleta     UUID;  -- T5: el chofer de la boleta, para un recorte de antes de la T4 sin cobrador
  v_cobrador      UUID;  -- T5: el dueño de la caja de cada cobro recortado
  v_dia_caja      DATE;  -- T5: el día que se entregó la boleta
  v_rec_cerrado   BOOLEAN;  -- T5: la caja de este recorte está cerrada
  v_eligio        BOOLEAN := false;  -- T5: algún recorte pasó por la elección', 1);
  v_def := pg_temp.t5_parche(v_def,
    '    v_limite_caja := public.ultima_fecha_caja_cerrada(v_sucursal);

    FOR r_rec IN
      SELECT e, (e->>''pago_id'')::bigint AS pago_id
        FROM jsonb_array_elements(v_salvedad.cobro_recortado) e
    LOOP',
    '    SELECT pd.transportista_id INTO v_tr_boleta FROM pedidos pd WHERE pd.id = v_salvedad.pedido_id;

    FOR r_rec IN
      SELECT e, (e->>''pago_id'')::bigint AS pago_id
        FROM jsonb_array_elements(v_salvedad.cobro_recortado) e
    LOOP
      -- D6 (T5): la caja del dueño del cobro, la misma que lleva el repuesto (abajo): el del pago
      -- vivo, o el guardado en el recorte si el recorte lo borró. D8: su disconformidad cuenta.
      SELECT pg.cobrado_por INTO v_cobrador
        FROM pagos pg
       WHERE pg.id = r_rec.pago_id AND pg.pedido_id = v_salvedad.pedido_id AND pg.sucursal_id = v_sucursal;
      v_cobrador := COALESCE(v_cobrador, (r_rec.e->>''cobrado_por'')::uuid, v_tr_boleta, (r_rec.e->>''usuario_id'')::uuid);
      v_limite_caja := public.ultima_fecha_caja_cerrada(v_sucursal, v_cobrador);
      v_rec_cerrado := false;', 1);
  v_def := pg_temp.t5_parche(v_def,
    '         AND (v_limite_caja IS NULL OR v_fecha_rec > v_limite_caja) THEN
        v_accion := ''sumar'';',
    '         AND (v_limite_caja IS NULL OR v_fecha_rec > v_limite_caja)
         AND NOT public.control_rendicion_cerrado(v_cobrador, v_sucursal, v_fecha_rec) THEN
        v_accion := ''sumar'';', 1);
  v_def := pg_temp.t5_parche(v_def,
    '        IF v_limite_caja IS NOT NULL AND v_fecha_rec <= v_limite_caja THEN
          v_fecha_rec := public._tablero_hoy();
        END IF;',
    '        -- T5: con la caja de su día cerrada (D8: también en disconformidad), el cobro vuelve en el
        -- próximo día abierto de quien cobró desde hoy: hoy, o el siguiente si hoy también está
        -- cerrado (la regla de siempre, #1328: al día siguiente del último cerrado).
        IF (v_limite_caja IS NOT NULL AND v_fecha_rec <= v_limite_caja)
           OR public.control_rendicion_cerrado(v_cobrador, v_sucursal, v_fecha_rec) THEN
          v_rec_cerrado := true;
          v_fecha_rec := public._tablero_hoy();
          WHILE (v_limite_caja IS NOT NULL AND v_fecha_rec <= v_limite_caja)
                OR public.control_rendicion_cerrado(v_cobrador, v_sucursal, v_fecha_rec) LOOP
            v_fecha_rec := v_fecha_rec + 1;
          END LOOP;
        END IF;', 1);
  v_def := pg_temp.t5_parche(v_def,
    '      IF v_accion <> ''nada'' AND v_limite_caja IS NOT NULL AND v_fecha_rec <= v_limite_caja THEN
        RETURN jsonb_build_object(''success'', false, ''codigo'', ''caja_cerrada'', ''error'',
          format(''Anular esta salvedad repone el cobro que recortó, y la caja está cerrada hasta el %s, hoy incluido: para anularla hay que reabrir las rendiciones hasta esa fecha.'',
                 to_char(v_limite_caja, ''DD/MM/YYYY'')));
      END IF;',
    '      -- T5: la fecha del cobro que vuelve ya es un día abierto de quien cobró (arriba): el freno
      -- de #1327 («reabrí las rendiciones») no hace falta.', 1);
  v_def := pg_temp.t5_parche(v_def,
    '      v_plan := v_plan || jsonb_build_array(r_rec.e || jsonb_build_object(''accion'', v_accion,
                                                                          ''fecha_reposicion'', v_fecha_rec)',
    '      v_plan := v_plan || jsonb_build_array(r_rec.e || jsonb_build_object(''accion'', v_accion,
                                                                          ''fecha_reposicion'', v_fecha_rec,
                                                                          ''cobrador'', v_cobrador)', 1);
  v_def := pg_temp.t5_parche(v_def,
    '             COALESCE((r_rec.e->>''cobrado_por'')::uuid, p.transportista_id, (r_rec.e->>''usuario_id'')::uuid)',
    '             -- T5: la del dueño del pago vivo, si el recorte no lo borró (el plan, arriba).
             COALESCE((r_rec.e->>''cobrador'')::uuid, (r_rec.e->>''cobrado_por'')::uuid, p.transportista_id,
                      (r_rec.e->>''usuario_id'')::uuid)', 1);
  DROP FUNCTION public.anular_salvedad(bigint, text);
  EXECUTE v_def;
  REVOKE ALL ON FUNCTION public.anular_salvedad(bigint, text, text) FROM PUBLIC, anon;
  GRANT EXECUTE ON FUNCTION public.anular_salvedad(bigint, text, text) TO authenticated, service_role;

  -- D8 (decisión del dueño 28/11): una disconformidad está cerrada y sale sólo resolviéndola. Antes
  -- se reabría con «Reabrir control» y se confirmaba sin resolver; y al borrar la fila se perdía
  -- disconformidad_at, con lo que los cobros que la T4 mandó al día siguiente volvían a ese día.
  -- Desmarcar una confirmada sigue como antes.
  v_def := pg_get_functiondef('public.desmarcar_rendicion_controlada(date,uuid)'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    '  -- #1547 (REN-4, GTO-2 de #1522): reabrir una resuelta',
    '  IF EXISTS (SELECT 1 FROM rendiciones_control rc
              WHERE rc.fecha = p_fecha AND rc.transportista_id = p_transportista_id
                AND rc.sucursal_id = v_sucursal_id AND rc.estado = ''disconformidad'') THEN
    RAISE EXCEPTION ''Una rendición en disconformidad no se reabre: se cierra resolviéndola (imputá la diferencia a alguien o dejala como saldo con una nota de por qué)''
      USING ERRCODE = ''42501'';
  END IF;

  -- #1547 (REN-4, GTO-2 de #1522): reabrir una resuelta', 1);
  EXECUTE v_def;

  -- D8: el espejo de control_rendicion_cerrado (la carrera con un control que se cierra).
  v_def := pg_get_functiondef('public.anular_control_por_cambio_fecha_entrega()'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    'AND fecha = v_dia AND estado IN (''confirmada'', ''resuelta'')) THEN',
    'AND fecha = v_dia AND estado IN (''confirmada'', ''resuelta'', ''disconformidad'')) THEN', 2);
  -- D8: una disconformidad no se borra por ningún camino, tampoco el del server (la cancelación de
  -- un vale blanco o de una boleta entregada, el cambio de cliente): se resuelve primero.
  v_def := pg_temp.t5_parche(v_def,
    '    DELETE FROM rendiciones_control
    WHERE transportista_id = OLD.transportista_id',
    '    IF EXISTS (SELECT 1 FROM rendiciones_control
                WHERE transportista_id = OLD.transportista_id AND sucursal_id = OLD.sucursal_id
                  AND fecha = v_dia AND estado = ''disconformidad'') THEN
      RAISE EXCEPTION ''La rendición del % de ese transportista está en disconformidad: este cambio la reabriría. Un admin la tiene que resolver primero.'',
        to_char(v_dia, ''DD/MM/YYYY'') USING ERRCODE = ''42501'';
    END IF;
    DELETE FROM rendiciones_control
    WHERE transportista_id = OLD.transportista_id', 1);
  v_def := pg_temp.t5_parche(v_def,
    '    DELETE FROM rendiciones_control
    WHERE transportista_id = NEW.transportista_id',
    '    IF EXISTS (SELECT 1 FROM rendiciones_control
                WHERE transportista_id = NEW.transportista_id AND sucursal_id = NEW.sucursal_id
                  AND fecha = v_dia AND estado = ''disconformidad'') THEN
      RAISE EXCEPTION ''La rendición del % de ese transportista está en disconformidad: este cambio la reabriría. Un admin la tiene que resolver primero.'',
        to_char(v_dia, ''DD/MM/YYYY'') USING ERRCODE = ''42501'';
    END IF;
    DELETE FROM rendiciones_control
    WHERE transportista_id = NEW.transportista_id', 1);
  EXECUTE v_def;

  -- corregir_cobro_rendicion: a quien tiene la caja cerrada hasta la fecha del cobro no se le pasa
  -- (el cobro iría al día siguiente a su último cierre, #1328), como guard_pago_fecha_cerrada.
  v_def := pg_get_functiondef('public.corregir_cobro_rendicion(bigint,text,uuid,text)'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    '  IF v_nuevo IS DISTINCT FROM v_r.t_id
     AND EXISTS (SELECT 1 FROM rendiciones_control rc
                  WHERE rc.transportista_id = v_nuevo AND rc.fecha = v_pg.fecha AND rc.sucursal_id = v_sucursal_id
                    AND rc.estado IN (''confirmada'', ''resuelta'', ''disconformidad'')) THEN',
    '  -- T5 (D6): y la caja de quien cobró, cerrada hasta esa fecha (ultima_fecha_caja_cerrada).
  IF v_nuevo IS DISTINCT FROM v_r.t_id
     AND (EXISTS (SELECT 1 FROM rendiciones_control rc
                   WHERE rc.transportista_id = v_nuevo AND rc.fecha = v_pg.fecha AND rc.sucursal_id = v_sucursal_id
                     AND rc.estado IN (''confirmada'', ''resuelta'', ''disconformidad''))
          OR v_pg.fecha <= public.ultima_fecha_caja_cerrada(v_sucursal_id, v_nuevo)) THEN', 1);
  -- T5 (decisión del dueño 29/11): en una rendición en disconformidad el admin corrige sólo la forma
  -- de pago (no la reabre: queda en disconformidad y la diferencia se recalcula). Quién cobró, no;
  -- el monto, ninguna corrección lo toca; anular ya se rechaza (pagos_guard_anulacion_caja_cerrada).
  v_def := pg_temp.t5_parche(v_def,
    '  -- Un cobro que vive en el día siguiente a un día cerrado (#1328) no se pasa a otro',
    '  IF v_estado = ''disconformidad'' AND v_nuevo IS DISTINCT FROM v_pg.cobrado_por THEN
    RAISE EXCEPTION ''En una rendición en disconformidad sólo se corrige la forma de pago del cobro, no quién lo cobró''
      USING ERRCODE = ''42501'';
  END IF;
  -- Un cobro que vive en el día siguiente a un día cerrado (#1328) no se pasa a otro', 1);
  EXECUTE v_def;
END
$rpcs_cobro$;

-- -------------------------------------------------------------------------
-- 2 · Rend-B1 y Rend-B2: el control a mano
-- -------------------------------------------------------------------------
DROP FUNCTION public.marcar_rendicion_controlada(date, uuid);

CREATE OR REPLACE FUNCTION public.consultar_control_rendicion(p_transportista_id uuid, p_fecha date)
 RETURNS TABLE(controlada boolean, controlada_at timestamp with time zone, controlada_por_nombre text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_sucursal_id BIGINT;
BEGIN
  v_sucursal_id := current_sucursal_id();

  IF v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'Sucursal no seleccionada';
  END IF;

  IF NOT es_encargado_o_admin() THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;

  -- Rend-B2 (T5): controlada es que alguien la controló (confirmó, marcó en disconformidad o
  -- resolvió), no que exista la fila: una «pendiente» no es un control.
  RETURN QUERY
  SELECT
    COALESCE(rc.estado IN ('confirmada', 'disconformidad', 'resuelta'), false) AS controlada,
    rc.controlada_at,
    cp.nombre::text AS controlada_por_nombre
  FROM (SELECT 1) x
  LEFT JOIN rendiciones_control rc
    ON rc.fecha = p_fecha
   AND rc.transportista_id = p_transportista_id
   AND rc.sucursal_id = v_sucursal_id
  LEFT JOIN perfiles cp ON cp.id = rc.controlada_por;
END;
$function$;

-- -------------------------------------------------------------------------
-- 3 · Rend-B6 y 1564-b3: las jornadas
-- -------------------------------------------------------------------------
DO $jornadas$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.jornadas_transportista(date,date,uuid)'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    'SELECT nombre INTO v_nombre FROM perfiles WHERE id = v_target;',
    '-- 1564-b3 (T5): el nombre, sólo de alguien de esta sucursal (o con pedidos en ella).
  SELECT pe.nombre INTO v_nombre FROM perfiles pe
   WHERE pe.id = v_target
     AND (EXISTS (SELECT 1 FROM usuario_sucursales us
                   WHERE us.usuario_id = v_target AND us.sucursal_id = v_sucursal)
          OR EXISTS (SELECT 1 FROM pedidos px
                      WHERE px.transportista_id = v_target AND px.sucursal_id = v_sucursal));', 1);
  v_def := pg_temp.t5_parche(v_def,
    'THEN COALESCE(NULLIF(p.total, 0), NULLIF(p.total_real, 0),',
    'THEN COALESCE(NULLIF(p.total, 0),
                      -- Rend-B6 (T5): lo que valía al cancelarse (la foto de la 559), no total_real.
                      (SELECT NULLIF(cf.total, 0) FROM pedido_cancelacion_foto cf
                        WHERE cf.pedido_id = p.id AND cf.revertida_at IS NULL
                        ORDER BY cf.id DESC LIMIT 1),', 1);
  v_def := pg_temp.t5_parche(v_def,
    '      AND p.estado IN (''entregado'',''cancelado'')
      AND p.fecha >= (p_desde - 90)
      AND p.fecha <= p_hasta',
    '      AND p.estado IN (''entregado'',''cancelado'')
      -- Rend-B6 (T5): sin la ventana de 90 días. Una entrega con fecha cuenta por su día; el
      -- resto (cancelados y entregas sin fecha) se calcula y lo filtra del_rango.
      AND ((p.estado = ''entregado'' AND p.fecha_entrega IS NOT NULL
            AND (p.fecha_entrega AT TIME ZONE ''America/Argentina/Buenos_Aires'')::date BETWEEN p_desde AND p_hasta)
           OR ((p.estado = ''cancelado'' OR p.fecha_entrega IS NULL) AND p.fecha <= p_hasta))', 1);
  EXECUTE v_def;

  v_def := pg_get_functiondef('public.jornada_transportista_detalle(date,uuid)'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    'THEN COALESCE(NULLIF(f.total, 0), NULLIF(f.total_real, 0),',
    'THEN COALESCE(NULLIF(f.total, 0),
                                 -- Rend-B6 (T5): lo que valía al cancelarse, no total_real.
                                 (SELECT NULLIF(cf.total, 0) FROM pedido_cancelacion_foto cf
                                   WHERE cf.pedido_id = f.id AND cf.revertida_at IS NULL
                                   ORDER BY cf.id DESC LIMIT 1),', 1);
  v_def := pg_temp.t5_parche(v_def,
    '        (p_dia IS NOT NULL
         AND p.estado IN (''entregado'',''cancelado'')
         AND p.fecha BETWEEN (p_dia - 90) AND p_dia)',
    '        -- Rend-B6 (T5): sin la ventana de 90 días (ver jornadas_transportista).
        (p_dia IS NOT NULL
         AND p.estado IN (''entregado'',''cancelado'')
         AND ((p.estado = ''entregado'' AND p.fecha_entrega IS NOT NULL
               AND (p.fecha_entrega AT TIME ZONE ''America/Argentina/Buenos_Aires'')::date = p_dia)
              OR ((p.estado = ''cancelado'' OR p.fecha_entrega IS NULL) AND p.fecha <= p_dia)))', 1);
  EXECUTE v_def;

  v_def := pg_get_functiondef('public.jornadas_preventista(date,date,uuid)'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    'SELECT nombre INTO v_nombre FROM perfiles WHERE id = v_target;',
    '-- 1564-b3 (T5): el nombre, sólo de alguien de esta sucursal (o con pedidos en ella).
  SELECT pe.nombre INTO v_nombre FROM perfiles pe
   WHERE pe.id = v_target
     AND (EXISTS (SELECT 1 FROM usuario_sucursales us
                   WHERE us.usuario_id = v_target AND us.sucursal_id = v_sucursal)
          OR EXISTS (SELECT 1 FROM pedidos px
                      WHERE px.usuario_id = v_target AND px.sucursal_id = v_sucursal));', 1);
  EXECUTE v_def;
END
$jornadas$;


-- -------------------------------------------------------------------------
-- 7 · SEG-A: la lista blanca de auditoria_definer_sin_rol con las firmas y los cuerpos nuevos
-- -------------------------------------------------------------------------
DO $lista_blanca$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.auditoria_definer_sin_rol()'::regprocedure);
  v_def := pg_temp.t5_parche(v_def,
    '    (''rendicion_dia_cerrada(date,bigint)'',       ''96bf9397648d73a7b77a2f84eb45cf24''),
    (''ultima_fecha_caja_cerrada(bigint)'',        ''cd39eceb6d9f4372c49a267151fb5c08''),',
    format('    -- T5 (D6): con la caja de quien cobró (p_cobrado_por); 1601-b2: rechazan a un desactivado.
    (%L, %L),
    (%L, %L),',
      'rendicion_dia_cerrada(date,bigint,uuid)',
      (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.rendicion_dia_cerrada(date,bigint,uuid)'::regprocedure),
      'ultima_fecha_caja_cerrada(bigint,uuid)',
      (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.ultima_fecha_caja_cerrada(bigint,uuid)'::regprocedure)), 1);
  v_def := pg_temp.t5_parche(v_def,
    '    (''control_rendicion_cerrado(uuid,bigint,date)'', ''3a5ed52d20b27cf1cb3820b95aa53153'')',
    format('    -- T5: la disconformidad cuenta como cerrada (D8) y rechaza a un desactivado (1601-b2).
    (%L, %L)',
      'control_rendicion_cerrado(uuid,bigint,date)',
      (SELECT md5(prosrc) FROM pg_proc WHERE oid = 'public.control_rendicion_cerrado(uuid,bigint,date)'::regprocedure)), 1);
  EXECUTE v_def;
END
$lista_blanca$;

-- -------------------------------------------------------------------------
-- POSCONDICIONES
-- -------------------------------------------------------------------------
DO $pos$
DECLARE
  r record;
  v text;
BEGIN
  IF to_regprocedure('public.marcar_rendicion_controlada(date,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · marcar_rendicion_controlada sigue';
  END IF;
  IF to_regprocedure('public.ultima_fecha_caja_cerrada(bigint)') IS NOT NULL
     OR to_regprocedure('public.rendicion_dia_cerrada(date,bigint)') IS NOT NULL
     OR to_regprocedure('public.anular_salvedad(bigint,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · quedó una firma vieja (PGRST203)';
  END IF;

  -- Cada función tocada: su search_path termina en pg_temp, y nada para anon.
  FOR r IN SELECT p.oid, p.oid::regprocedure::text AS firma, p.prosecdef, p.proconfig
             FROM pg_proc p
            WHERE p.oid IN (
              'public.control_rendicion_cerrado(uuid,bigint,date)'::regprocedure,
              'public.ultima_fecha_caja_cerrada(bigint,uuid)'::regprocedure,
              'public.rendicion_dia_cerrada(date,bigint,uuid)'::regprocedure,
              'public.guard_pago_fecha_cerrada()'::regprocedure,
              'public.registrar_pago_cliente_fifo_impl(bigint,numeric,text,date,text,text,uuid)'::regprocedure,
              'public.registrar_pago_combinado_cliente_fifo_impl(bigint,jsonb,date,text,text,uuid)'::regprocedure,
              'public.marcar_pagos_masivo_impl(bigint[],text,date,uuid)'::regprocedure,
              'public.marcar_entrega_y_pago_masivo_impl(bigint[],uuid,text,date)'::regprocedure,
              'public.anular_control_por_cambio_fecha_entrega()'::regprocedure,
              'public.actualizar_forma_pago_pago(bigint,text)'::regprocedure,
              'public.pagos_guard_anulacion_caja_cerrada()'::regprocedure,
              'public.corregir_cobro_rendicion(bigint,text,uuid,text)'::regprocedure,
              'public.anular_salvedad(bigint,text,text)'::regprocedure,
              'public.desmarcar_rendicion_controlada(date,uuid)'::regprocedure,
              'public.consultar_control_rendicion(uuid,date)'::regprocedure,
              'public.jornadas_transportista(date,date,uuid)'::regprocedure,
              'public.jornada_transportista_detalle(date,uuid)'::regprocedure,
              'public.jornadas_preventista(date,date,uuid)'::regprocedure,
              'public.auditoria_definer_sin_rol()'::regprocedure)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM unnest(r.proconfig) c WHERE c ~ '^search_path=.*pg_temp$') THEN
      RAISE EXCEPTION 'mig NNN · % no termina su search_path en pg_temp (%)', r.firma, r.proconfig;
    END IF;
    IF has_function_privilege('anon', r.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig NNN · % quedó con EXECUTE para anon', r.firma;
    END IF;
  END LOOP;

  -- Lo que llama el front sigue para authenticated; lo interno, no.
  FOR r IN SELECT * FROM (VALUES
    ('public.ultima_fecha_caja_cerrada(bigint,uuid)', true),
    ('public.rendicion_dia_cerrada(date,bigint,uuid)', true),
    ('public.control_rendicion_cerrado(uuid,bigint,date)', true),
    ('public.consultar_control_rendicion(uuid,date)', true),
    ('public.jornadas_transportista(date,date,uuid)', true),
    ('public.anular_salvedad(bigint,text,text)', true),
    ('public.desmarcar_rendicion_controlada(date,uuid)', true),
    ('public.guard_pago_fecha_cerrada()', false)
  ) AS t(f, auth) LOOP
    IF has_function_privilege('authenticated', r.f::regprocedure, 'EXECUTE') IS DISTINCT FROM r.auth THEN
      RAISE EXCEPTION 'mig NNN · EXECUTE de authenticated sobre % no es %', r.f, r.auth;
    END IF;
  END LOOP;

  -- El guard corre después del que fija cobrado_por.
  SELECT pg_get_triggerdef(oid) INTO v FROM pg_trigger
   WHERE tgname = 'trg_pagos_zzz_guard_fecha_cerrada' AND tgrelid = 'public.pagos'::regclass;
  IF v IS DISTINCT FROM 'CREATE TRIGGER trg_pagos_zzz_guard_fecha_cerrada BEFORE INSERT OR UPDATE OF fecha, monto ON public.pagos FOR EACH ROW EXECUTE FUNCTION guard_pago_fecha_cerrada()' THEN
    RAISE EXCEPTION 'mig NNN · el trigger de fecha de pagos quedó %', v;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'trg_pagos_guard_fecha_cerrada') THEN
    RAISE EXCEPTION 'mig NNN · quedó el trigger de fecha viejo';
  END IF;

  -- Las anclas cambiaron lo que tenían que cambiar.
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.jornadas_transportista(date,date,uuid)'::regprocedure)
       ~ 'p_desde - 90'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.anular_control_por_cambio_fecha_entrega()'::regprocedure)
       !~ 'está en disconformidad'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.desmarcar_rendicion_controlada(date,uuid)'::regprocedure)
       !~ 'no se reabre: se cierra resolviéndola'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.corregir_cobro_rendicion(bigint,text,uuid,text)'::regprocedure)
       !~ 'sólo se corrige la forma de pago del cobro'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.actualizar_forma_pago_pago(bigint,text)'::regprocedure)
       !~ 'disconformidad la corrige un admin'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.anular_salvedad(bigint,text,text)'::regprocedure)
       !~ 'control_rendicion_cerrado\(v_cobrador, v_sucursal, v_fecha_rec\)' THEN
    RAISE EXCEPTION 'mig NNN · un parche no quedó';
  END IF;

  -- La lista blanca de SEG-A no encuentra nada de esta migración.
  IF EXISTS (SELECT 1 FROM public.auditoria_definer_sin_rol() a
              WHERE a.firma IN ('rendicion_dia_cerrada(date,bigint,uuid)', 'ultima_fecha_caja_cerrada(bigint,uuid)',
                                'control_rendicion_cerrado(uuid,bigint,date)', 'consultar_control_rendicion(uuid,date)',
                                'jornadas_transportista(date,date,uuid)', 'jornada_transportista_detalle(date,uuid)',
                                'jornadas_preventista(date,date,uuid)', 'corregir_cobro_rendicion(bigint,text,uuid,text)')) THEN
    RAISE EXCEPTION 'mig NNN · auditoria_definer_sin_rol encuentra una función de esta migración';
  END IF;
END
$pos$;

COMMIT;
