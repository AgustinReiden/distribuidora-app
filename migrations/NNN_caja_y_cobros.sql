-- =========================================================================
-- NNN · CAJA Y COBROS (sobre la 613): los días atrás del encargado, contar antes de ver, lo devuelto de una
-- transferencia que entró, y los pendientes de #1826 y #1853
--
-- Se aplica en LF. Ensayos (sin esta migración fallan): scripts/test-caja-fecha-cobro-encargado.sql,
-- test-caja-contar-antes-de-ver.sql, test-caja-transferencia-devolucion.sql, test-caja-devolucion-bordes.sql y
-- scripts/concurrencia/caja-devolucion-y-entro.sh.
--
-- Decisiones del dueño (29/12):
--   A · El encargado carga cobros de hasta N días atrás: 3, de 0 a 30, uno por sucursal, lo cambia sólo un admin.
--       El chofer y el preventista siguen sólo con hoy; el admin, sin tope. Una sola regla para los seis caminos.
--   B · «Primero se cuenta, después se ve», opción por sucursal (apagada). Prendida, la caja se cierra sólo con lo
--       último que se contó con contar_caja; cambiar el número después de verlo pide el motivo y queda el primero.
--       Vale también para el admin. Un PWA de antes no cierra donde está prendida: se lo dice el mensaje.
--   C · Si la transferencia entró, lo que el cliente devuelve de esa boleta le queda a favor: la plata está en el
--       banco. Rige si la devolución (o la edición que baja el total) llega con la transferencia ya en «Entró», y
--       también si llegó antes: queda a favor al marcarla. Sin marcar, o en efectivo, sigue como siempre: el cobro
--       se recorta (165-168).
--   D · #1826: corregir a transferencia una parte de un saldo a favor la pone a verificar; si la de esa plata ya
--       está en «Entró», se rechaza hasta que un admin lo deshaga.
--   E · #1853: el rechazo por caja cerrada nombra la de quien cobró, no «la de la sucursal».
--
-- C · Cómo. desafectar_sobrepago_pedido toma la transferencia (después de los pagos, el orden de siempre) y:
--   · en «Entró», suelta el excedente como un pago a cuenta (la rama de #1329): es la misma plata, la caja y la
--     foto de una rendición cerrada no cambian, y pedidos_reconciliar_pagos lo aplica por FIFO;
--   · si no, recorta el cobro como hasta ahora y anota lo recortado en transferencia_devoluciones. No se puede
--     calcular como «monto − lo vivo»: un cobro que un admin borró por error de carga no es una devolución.
-- Marcar «Entró» (de a una, en bloque, o «Apareció la plata» de lo que debía quien cobró) acredita lo anotado.
-- Si la boleta era de otro cliente («pedido_nuevo»), lo devuelto viaja con el cobro, salvo que fuera un pago a cuenta
-- o un saldo a favor del cliente original (#1489). Al aplicarse carga lo ya devuelto de las que no están en «Entró».
-- anular_salvedad repone lo que siga sin acreditar, como hasta ahora, y vuelve a aplicar lo que ya se acreditó y
-- sigue suelto.
-- LOCKS: marcar «Entró» ahora toma las boletas (las de la transferencia y las abiertas del cliente) por id, sus
-- rutas y recién la transferencia (_transferencias_tomar). La marca no escribe salvedades_items: anular_salvedad
-- toma la salvedad antes que la boleta y se trabarían.
--
-- La app publicada sigue igual con esta base: ninguna firma que llame cambia. Con la app vieja, «contar antes» no
-- se puede prender (la opción está en la nueva). La función de Telegram no se toca.
--
-- PREMISAS: el md5 de prosrc de cada función que se reemplaza o se parchea.
-- LOCKS DE LA MIGRACIÓN (ACCESS EXCLUSIVE hasta el COMMIT, con lock_timeout de 5 s): politicas_comerciales, por dos
-- ADD COLUMN con default constante (una fila por sucursal), y transferencias_verificacion, por el UNIQUE
-- (id, sucursal_id), que además arma su índice. Mientras corre, un cobro por transferencia y la pantalla de
-- Transferencias a verificar esperan.
--
-- Revertir: volver las funciones de la lista de premisas al cuerpo anterior (están en el ledger; cada parche dice
-- su ancla), politica_comercial_reservada() como estaba antes de ésta, y DROP de las funciones, las dos tablas y las dos columnas
-- nuevas. Antes de borrar transferencia_devoluciones: lo pendiente (acreditado_at IS NULL) deja de acreditarse; lo
-- ya acreditado son pagos del cliente y quedan. Si ya se aplicó la de Compras, que parte de esta versión de
-- politica_comercial_reservada(), no se vuelve a la de antes: al cuerpo vigente se le sacan sólo las dos columnas de Caja
-- (dias_atras_cobro_encargado y contar_antes_de_ver), antes de borrarlas de la tabla.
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
    ('public._transferencia_a_verificar()', 'f88999bd9eca9b76dcdade19066ff967'),
    ('public._transferencia_pagos_vivos(bigint)', 'feaa645c33ca4f91f48b31c7d99f23fc'),
    ('public._transferencia_recortado(bigint)', '7d994467e2dd41b00210242823a4147b'),
    ('public.actualizar_forma_pago_pago(bigint,text)', 'a5a21481f5fbb9545ebecc62bcebe11c'),
    ('public.anular_salvedad(bigint,text,text)', 'b8f4726f57300ba7fe0792a080b5ef99'),
    ('public.cambiar_cliente_pedido(bigint,bigint,uuid,jsonb,numeric,numeric,numeric,text,text)', 'd4e49b65a97a56e1158429f6500d1dff'),
    ('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)', '46112c89b140461765ac76c19fa00ffb'),
    ('public.confirmar_rendicion(date,uuid,text,jsonb,text)', '12c874fed508cc1a917a64c83175b3aa'),
    ('public.desafectar_sobrepago_pedido(bigint)', '38e16c6e46b1c110bc3b18c891d077a4'),
    ('public.deshacer_no_entro_transferencia(bigint,text)', 'f1a6b65c7ecf9f0e3da249fa0c530e9a'),
    ('public.guard_pago_fecha_cerrada()', 'eb4359fc9b90a5dbed14b96ed9e2dc9c'),
    ('public.marcar_entrega_y_pago_masivo_impl(bigint[],uuid,text,date)', 'dccd509227c12ec27defd4b9bfbc2150'),
    ('public.marcar_pagos_masivo_impl(bigint[],text,date,uuid)', 'bee434585ba7137827cf0e59e175681d'),
    ('public.marcar_transferencia(bigint,text,text,text)', 'eaffc7b8c2056851b4ad3d3f7111da2d'),
    ('public.marcar_transferencias_entro(bigint[])', '68105d5d1999d90f9e4e804f5e910451'),
    ('public.pagos_guard_anulacion_caja_cerrada()', '6d54594b7a5fe8207670185e63cbf26f'),
    ('public.politica_comercial_reservada()', 'b0deab54fc3d12a5fdd6078fbe8b9fbd'),
    ('public.registrar_pago_cliente_fifo_impl(bigint,numeric,text,date,text,text,uuid)', 'bf1731fb62fb8576a2cec4daca785422'),
    ('public.registrar_pago_combinado_cliente_fifo_impl(bigint,jsonb,date,text,text,uuid)', '71c9f099070a56d7582fbded2507d15f'),
    ('public.registrar_pagos_pedido_impl(bigint,jsonb,date,text,text,uuid)', 'dade5df0051407ef0de8588207ff7995'),
    ('public.transferencias_a_verificar(boolean)', '12d012b7026627fc1bb715a4fe54a2c1')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
END
$premisas$;

-- Cambia un ancla que tiene que estar exactamente una vez. Sólo durante la migración (pg_temp).
CREATE FUNCTION pg_temp.parche(p_funcion text, VARIADIC p_cambios text[]) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  v text := pg_get_functiondef(p_funcion::regprocedure);
  i int;
BEGIN
  FOR i IN 1 .. cardinality(p_cambios) BY 2 LOOP
    IF (length(v) - length(replace(v, p_cambios[i], ''))) <> length(p_cambios[i]) THEN
      RAISE EXCEPTION 'mig NNN · % · el ancla % no está exactamente una vez: %', p_funcion, (i + 1) / 2, left(p_cambios[i], 120);
    END IF;
    v := replace(v, p_cambios[i], p_cambios[i + 1]);
  END LOOP;
  EXECUTE v;
END
$f$;

-- ---------------------------------------------------------------------------
-- 1 · Las dos opciones de la sucursal. Reservadas: sin GRANT de columna; las da politica_comercial_reservada()
--     a admin y encargado (el encargado necesita las dos: hasta cuándo carga y si cuenta primero).
-- ---------------------------------------------------------------------------
ALTER TABLE public.politicas_comerciales
  ADD COLUMN dias_atras_cobro_encargado integer NOT NULL DEFAULT 3,
  ADD COLUMN contar_antes_de_ver boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT politicas_dias_atras_cobro_encargado_rango CHECK (dias_atras_cobro_encargado BETWEEN 0 AND 30);
COMMENT ON COLUMN public.politicas_comerciales.dias_atras_cobro_encargado IS
  'Hasta cuántos días atrás un encargado carga un cobro (0: sólo hoy). Reservada: la lee politica_comercial_reservada(), la cambia el admin con actualizar_dias_atras_cobro. La regla es _fecha_cobro_fuera_de_rango.';
COMMENT ON COLUMN public.politicas_comerciales.contar_antes_de_ver IS
  'Si la caja se cierra contando primero (contar_caja) y viendo después cuánto tenía que haber. Reservada: la lee politica_comercial_reservada(), la cambia el admin con actualizar_contar_antes_de_ver.';

CREATE FUNCTION public.actualizar_dias_atras_cobro(p_dias integer)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal bigint := public.current_sucursal_id();
BEGIN
  IF v_sucursal IS NULL THEN
    RAISE EXCEPTION 'No se pudo determinar la sucursal activa';
  END IF;
  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Sólo un admin puede cambiar hasta cuántos días atrás carga cobros un encargado' USING ERRCODE = '42501';
  END IF;
  IF p_dias IS NULL OR p_dias < 0 OR p_dias > 30 THEN
    RAISE EXCEPTION 'Los días atrás de un cobro van de 0 a 30' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.politicas_comerciales (sucursal_id, dias_atras_cobro_encargado, actualizado_por, actualizado_en)
  VALUES (v_sucursal, p_dias, auth.uid(), now())
  ON CONFLICT (sucursal_id) DO UPDATE
    SET dias_atras_cobro_encargado = EXCLUDED.dias_atras_cobro_encargado,
        actualizado_por            = EXCLUDED.actualizado_por,
        actualizado_en             = EXCLUDED.actualizado_en;
  RETURN p_dias;
END
$function$;
REVOKE ALL ON FUNCTION public.actualizar_dias_atras_cobro(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.actualizar_dias_atras_cobro(integer) TO authenticated, service_role;

CREATE FUNCTION public.actualizar_contar_antes_de_ver(p_activo boolean)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal bigint := public.current_sucursal_id();
BEGIN
  IF v_sucursal IS NULL THEN
    RAISE EXCEPTION 'No se pudo determinar la sucursal activa';
  END IF;
  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Sólo un admin puede cambiar si la caja se cuenta antes de ver cuánto tiene que haber' USING ERRCODE = '42501';
  END IF;
  IF p_activo IS NULL THEN
    RAISE EXCEPTION 'Falta decir si primero se cuenta' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.politicas_comerciales (sucursal_id, contar_antes_de_ver, actualizado_por, actualizado_en)
  VALUES (v_sucursal, p_activo, auth.uid(), now())
  ON CONFLICT (sucursal_id) DO UPDATE
    SET contar_antes_de_ver = EXCLUDED.contar_antes_de_ver,
        actualizado_por     = EXCLUDED.actualizado_por,
        actualizado_en      = EXCLUDED.actualizado_en;
  RETURN p_activo;
END
$function$;
REVOKE ALL ON FUNCTION public.actualizar_contar_antes_de_ver(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.actualizar_contar_antes_de_ver(boolean) TO authenticated, service_role;

-- Suma las dos al final. Cambia el RETURNS: va con DROP y CREATE.
DROP FUNCTION public.politica_comercial_reservada();
CREATE FUNCTION public.politica_comercial_reservada()
 RETURNS TABLE(comision_pct_preventista numeric, comision_pct_otros numeric, combo_margen_minimo_pct numeric, combo_descuento_maximo_pct numeric, ventana_precio_anterior_horas integer, comision_pct_simulacion numeric, dias_aviso_transferencia integer, venta_empleados_cuenta_metas boolean, alicuota_iibb_pct numeric, cierra_cajas_desde date, ruta_sale_mismo_dia boolean, dias_atras_cobro_encargado integer, contar_antes_de_ver boolean)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT pc.comision_pct_preventista, pc.comision_pct_otros, pc.combo_margen_minimo_pct,
         pc.combo_descuento_maximo_pct, pc.ventana_precio_anterior_horas,
         -- D11 (reportes-R5): el % de la simulación del gerencial.
         pc.comision_pct_simulacion,
         -- Ola 3 (#1730): los días después de los que avisa una transferencia sin verificar.
         pc.dias_aviso_transferencia,
         -- #1727: si la venta a empleados cuenta para las metas.
         pc.venta_empleados_cuenta_metas,
         -- #1269: la alícuota de ingresos brutos del estado de resultados.
         pc.alicuota_iibb_pct,
         -- Desde qué día la sucursal cierra las cajas (NULL: sin fecha).
         pc.cierra_cajas_desde,
         -- Si «Armar ruta» propone hoy (se arma y sale el mismo día) o el día siguiente.
         pc.ruta_sale_mismo_dia,
         -- Hasta cuántos días atrás carga cobros un encargado.
         pc.dias_atras_cobro_encargado,
         -- Si la caja se cuenta antes de ver cuánto tiene que haber.
         pc.contar_antes_de_ver
    FROM public.politicas_comerciales pc
   WHERE pc.sucursal_id = public.current_sucursal_id()
     AND public.es_encargado_o_admin();
$function$;
REVOKE ALL ON FUNCTION public.politica_comercial_reservada() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.politica_comercial_reservada() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2 · La fecha de un cobro: una regla para los seis caminos.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._fecha_cobro_fuera_de_rango(p_fecha date, p_sucursal bigint)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- El motivo por el que quien llama no puede cargar un cobro con esa fecha, o NULL si puede. El futuro lo
  -- rechaza antes cada camino, para todos. La caja cerrada la mira guard_pago_fecha_cerrada. Espejo en el front:
  -- src/utils/fechaCobro.ts.
  SELECT CASE
           WHEN p_fecha IS NULL OR p_fecha = r.hoy OR public.es_admin() THEN NULL
           WHEN NOT public.es_encargado_o_admin() THEN 'Solo un admin puede registrar un pago con otra fecha que hoy'
           WHEN p_fecha >= r.hoy - r.dias AND p_fecha < r.hoy THEN NULL
           WHEN r.dias = 0 THEN 'Un encargado carga cobros sólo con la fecha de hoy: uno de antes lo carga un admin'
           ELSE format('Un encargado carga cobros de hasta %s %s atrás (desde el %s): uno de antes lo carga un admin',
                       r.dias, CASE WHEN r.dias = 1 THEN 'día' ELSE 'días' END, to_char(r.hoy - r.dias, 'DD/MM/YYYY'))
         END
    FROM (SELECT public._tablero_hoy() AS hoy,
                 COALESCE((SELECT pc.dias_atras_cobro_encargado FROM public.politicas_comerciales pc
                            WHERE pc.sucursal_id = p_sucursal), 3) AS dias) r
$function$;
REVOKE ALL ON FUNCTION public._fecha_cobro_fuera_de_rango(date, bigint) FROM PUBLIC, anon, authenticated;

DO $fechas$
DECLARE
  f text;
BEGIN
  PERFORM pg_temp.parche('public.registrar_pagos_pedido_impl(bigint,jsonb,date,text,text,uuid)',
    $a$  IF p_fecha <> v_hoy AND NOT es_admin() THEN
    RAISE EXCEPTION 'Solo un admin puede registrar un pago con otra fecha que hoy'
      USING ERRCODE = '42501';
  END IF;$a$,
    $b$  IF public._fecha_cobro_fuera_de_rango(p_fecha, v_sucursal_id) IS NOT NULL THEN
    RAISE EXCEPTION '%', public._fecha_cobro_fuera_de_rango(p_fecha, v_sucursal_id) USING ERRCODE = '42501';
  END IF;$b$);
  PERFORM pg_temp.parche('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,text,text,uuid)',
    $a$  IF p_fecha <> v_hoy AND NOT public.es_admin() THEN
    RAISE EXCEPTION 'Solo un admin puede registrar un pago con otra fecha que hoy' USING ERRCODE = '42501';
  END IF;$a$,
    $b$  IF public._fecha_cobro_fuera_de_rango(p_fecha, v_sucursal_id) IS NOT NULL THEN
    RAISE EXCEPTION '%', public._fecha_cobro_fuera_de_rango(p_fecha, v_sucursal_id) USING ERRCODE = '42501';
  END IF;$b$);
  FOREACH f IN ARRAY ARRAY[
    'public.marcar_entrega_y_pago_masivo_impl(bigint[],uuid,text,date)',
    'public.marcar_pagos_masivo_impl(bigint[],text,date,uuid)',
    'public.registrar_pago_cliente_fifo_impl(bigint,numeric,text,date,text,text,uuid)',
    'public.registrar_pago_combinado_cliente_fifo_impl(bigint,jsonb,date,text,text,uuid)'] LOOP
    PERFORM pg_temp.parche(f,
      $a$    -- mig 230: la base corre en UTC. Comparar contra CURRENT_DATE entre las
    -- 21:00 y las 24:00 ART rechazaba justo la fecha correcta.
    IF p_fecha <> (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date THEN
      RAISE EXCEPTION 'Encargado solo puede registrar pagos con fecha de hoy'
        USING ERRCODE = '42501';
    END IF;$a$,
      $b$    -- Decisión del dueño (29/12): hasta los días atrás de la política de la sucursal.
    IF public._fecha_cobro_fuera_de_rango(p_fecha, v_sucursal_id) IS NOT NULL THEN
      RAISE EXCEPTION '%', public._fecha_cobro_fuera_de_rango(p_fecha, v_sucursal_id) USING ERRCODE = '42501';
    END IF;$b$);
  END LOOP;
  PERFORM pg_temp.parche('public.marcar_entrega_y_pago_masivo_impl(bigint[],uuid,text,date)',
    $a$  -- admin, 60), como en marcar_entregas_masivo. El encargado sigue además en "sólo hoy" (la
  -- regla del cobro, abajo).$a$,
    $b$  -- admin, 60), como en marcar_entregas_masivo. Al encargado le rige además la regla del
  -- cobro, abajo.$b$);
END
$fechas$;

-- ---------------------------------------------------------------------------
-- 3 · Primero se cuenta, después se ve.
-- ---------------------------------------------------------------------------
CREATE TABLE public.caja_conteos (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sucursal_id      bigint NOT NULL,
  transportista_id uuid NOT NULL,
  fecha            date NOT NULL,
  contado          numeric(14,2) NOT NULL,
  motivo           text,
  contado_por      uuid NOT NULL,
  contado_at       timestamptz NOT NULL DEFAULT now(),
  -- Cuándo se cerró la caja con este conteo. NULL: vigente. Reabrir no lo revive: se cuenta de nuevo.
  usado_at         timestamptz,
  CONSTRAINT caja_conteos_contado_rango CHECK (contado >= 0 AND contado <= 999999999999.99)
);
COMMENT ON TABLE public.caja_conteos IS
  'Lo que se contó de cada caja antes de cerrarla (contar_caja), en orden. Sólo de server: confirmar_rendicion usa el último vigente y guarda el primero si cambió.';
CREATE INDEX caja_conteos_vigentes ON public.caja_conteos (sucursal_id, transportista_id, fecha, id) WHERE usado_at IS NULL;
ALTER TABLE public.caja_conteos ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.caja_conteos FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.contar_caja(p_fecha date, p_transportista_id uuid, p_contado numeric, p_motivo text DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal_id bigint := public.current_sucursal_id();
  v_motivo      text := NULLIF(btrim(p_motivo), '');
  v_ultimo      numeric;
  v_primero     numeric;
BEGIN
  -- Guarda lo contado y recién ahí dice cuánto tenía que haber. No cierra la caja ni mueve plata. La ve quien
  -- puede cerrarla: las guardas de confirmar_rendicion.
  IF v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'Sucursal no seleccionada';
  END IF;
  IF NOT public.es_encargado_o_admin() THEN
    RAISE EXCEPTION 'La caja la cuenta un encargado o un admin' USING ERRCODE = '42501';
  END IF;
  IF p_transportista_id = auth.uid() AND NOT public.es_admin() THEN
    RAISE EXCEPTION 'Tu caja la cuenta otro encargado o un admin' USING ERRCODE = '42501';
  END IF;
  IF NOT public.es_admin() AND EXISTS (SELECT 1 FROM perfiles pe
                                        WHERE pe.id = p_transportista_id AND pe.rol = 'encargado') THEN
    RAISE EXCEPTION 'La caja de un encargado la cuenta un admin' USING ERRCODE = '42501';
  END IF;
  IF p_transportista_id IS NULL OR p_fecha IS NULL OR p_fecha > public._tablero_hoy() THEN
    RAISE EXCEPTION 'Falta de quién es la caja, o ese día todavía no llegó' USING ERRCODE = '22023';
  END IF;
  -- NaN es mayor que todo número (#1468): lo deja afuera el techo.
  IF p_contado IS NULL OR p_contado < 0 OR p_contado > 999999999999.99 OR round(p_contado, 2) <> p_contado THEN
    RAISE EXCEPTION 'Lo contado tiene que ser un número de cero para arriba, al centavo' USING ERRCODE = '22023';
  END IF;

  PERFORM public._rendicion_bloquear(ARRAY[public._rendicion_clave(p_transportista_id, p_fecha, v_sucursal_id)]);
  IF EXISTS (SELECT 1 FROM rendiciones_control rc
              WHERE rc.fecha = p_fecha AND rc.transportista_id = p_transportista_id AND rc.sucursal_id = v_sucursal_id
                AND rc.estado IN ('confirmada', 'resuelta', 'disconformidad')) THEN
    RAISE EXCEPTION 'Esta caja ya está cerrada: para contarla de nuevo hay que reabrirla' USING ERRCODE = '22023';
  END IF;

  SELECT c.contado INTO v_ultimo FROM caja_conteos c
   WHERE c.sucursal_id = v_sucursal_id AND c.transportista_id = p_transportista_id AND c.fecha = p_fecha AND c.usado_at IS NULL
   ORDER BY c.id DESC LIMIT 1;
  IF v_ultimo IS NOT NULL AND v_ultimo <> p_contado AND v_motivo IS NULL THEN
    RAISE EXCEPTION 'Ya se habían contado %: para cambiarlo, escribí el motivo', public._plata_texto(v_ultimo) USING ERRCODE = '22023';
  END IF;
  -- El mismo número otra vez es un reintento: no suma un conteo.
  IF v_ultimo IS DISTINCT FROM p_contado THEN
    INSERT INTO caja_conteos (sucursal_id, transportista_id, fecha, contado, motivo, contado_por)
    VALUES (v_sucursal_id, p_transportista_id, p_fecha, p_contado, CASE WHEN v_ultimo IS NOT NULL THEN v_motivo END, auth.uid());
  END IF;
  SELECT c.contado INTO v_primero FROM caja_conteos c
   WHERE c.sucursal_id = v_sucursal_id AND c.transportista_id = p_transportista_id AND c.fecha = p_fecha AND c.usado_at IS NULL
   ORDER BY c.id LIMIT 1;

  RETURN jsonb_build_object('contado', p_contado, 'contado_primero', v_primero,
                            'a_entregar', public._rendicion_efectivo_a_entregar(v_sucursal_id, p_transportista_id, p_fecha));
END
$function$;
REVOKE ALL ON FUNCTION public.contar_caja(date, uuid, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.contar_caja(date, uuid, numeric, text) TO authenticated, service_role;

CREATE FUNCTION public.conteos_de_caja(p_desde date, p_hasta date)
 RETURNS TABLE(fecha date, transportista_id uuid, contado numeric, contado_primero numeric)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Las cajas ya contadas y sin cerrar: volver a abrir la ventana no pide contar de nuevo. No dice cuánto tenía
  -- que haber. Sólo de la oficina, en su sucursal activa.
  SELECT c.fecha, c.transportista_id,
         (array_agg(c.contado ORDER BY c.id DESC))[1], (array_agg(c.contado ORDER BY c.id))[1]
    FROM caja_conteos c
   WHERE public.es_encargado_o_admin()
     AND c.sucursal_id = public.current_sucursal_id()
     AND c.fecha BETWEEN p_desde AND p_hasta
     AND c.usado_at IS NULL
   GROUP BY c.fecha, c.transportista_id;
$function$;
REVOKE ALL ON FUNCTION public.conteos_de_caja(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.conteos_de_caja(date, date) TO authenticated, service_role;

DO $cierre$
BEGIN
  PERFORM pg_temp.parche('public.confirmar_rendicion(date,uuid,text,jsonb,text)',
    $a$  v_reap         public.rendicion_reaperturas%ROWTYPE;
$a$,
    $b$  v_reap         public.rendicion_reaperturas%ROWTYPE;
  -- Contar antes de ver: el primero y el último de los conteos vigentes.
  v_conteo       public.caja_conteos%ROWTYPE;
  v_conteo_1     numeric;
$b$,
    $a$    RAISE EXCEPTION 'El efectivo contado va al centavo: %', v_contado USING ERRCODE = '22023';
  END IF;
$a$,
    $b$    RAISE EXCEPTION 'El efectivo contado va al centavo: %', v_contado USING ERRCODE = '22023';
  END IF;

  -- 3c · Primero se cuenta, después se ve (decisión del dueño 29/12): con la opción de la sucursal prendida, lo
  --      contado es lo último que se guardó con contar_caja. Antes que toda comparación, para no decir cuánto
  --      tenía que haber a quien no contó. Una que ya está en disconformidad se corrige como siempre (7c): su
  --      número ya se vio.
  SELECT c.* INTO v_conteo FROM caja_conteos c
   WHERE c.sucursal_id = v_sucursal_id AND c.transportista_id = p_transportista_id AND c.fecha = p_fecha AND c.usado_at IS NULL
   ORDER BY c.id DESC LIMIT 1;
  IF EXISTS (SELECT 1 FROM politicas_comerciales pc WHERE pc.sucursal_id = v_sucursal_id AND pc.contar_antes_de_ver)
     AND NOT EXISTS (SELECT 1 FROM rendiciones_control rc
                      WHERE rc.fecha = p_fecha AND rc.transportista_id = p_transportista_id
                        AND rc.sucursal_id = v_sucursal_id AND rc.estado = 'disconformidad') THEN
    IF v_conteo.id IS NULL THEN
      RAISE EXCEPTION 'Primero contá la caja: escribí lo que contaste y tocá «Ya conté» (si no ves ese botón, actualizá la app)'
        USING ERRCODE = '22023';
    ELSIF v_conteo.contado <> v_contado THEN
      RAISE EXCEPTION 'Lo último que se contó de esta caja fueron % y el cierre dice %: contá de nuevo y escribí por qué cambió',
        public._plata_texto(v_conteo.contado), public._plata_texto(v_contado) USING ERRCODE = '22023';
    END IF;
    SELECT c.contado INTO v_conteo_1 FROM caja_conteos c
     WHERE c.sucursal_id = v_sucursal_id AND c.transportista_id = p_transportista_id AND c.fecha = p_fecha AND c.usado_at IS NULL
     ORDER BY c.id LIMIT 1;
  END IF;
$b$,
    $a$  -- 8c · Ola 3 (#1730, decisión del dueño 01/12): volver a cerrar una que se reabrió conserva lo que se$a$,
    $b$  -- 8d · Contar antes de ver: los conteos se usan (reabrirla pide contar de nuevo). Si se cambió el número después
  --      de ver, queda el primero, con el motivo, quién y cuándo. Si además se había reabierto, 8c deja el de
  --      antes de la reapertura, que es el primero de todos, y suma este motivo.
  UPDATE caja_conteos c SET usado_at = now()
   WHERE c.sucursal_id = v_sucursal_id AND c.transportista_id = p_transportista_id AND c.fecha = p_fecha AND c.usado_at IS NULL;
  IF v_conteo_1 IS NOT NULL AND v_conteo_1 <> v_contado THEN
    UPDATE rendiciones_control
       SET efectivo_contado_original = v_conteo_1,
           contado_corregido_motivo = v_conteo.motivo,
           contado_corregido_por = v_conteo.contado_por,
           contado_corregido_at = v_conteo.contado_at
     WHERE id = v_id;
  END IF;

  -- 8c · Ola 3 (#1730, decisión del dueño 01/12): volver a cerrar una que se reabrió conserva lo que se$b$,
    $a$             contado_corregido_motivo = 'Reabierta: ' || v_reap.motivo,$a$,
    $b$             contado_corregido_motivo = 'Reabierta: ' || v_reap.motivo
               || CASE WHEN v_conteo_1 <> v_contado THEN ' · Contado de nuevo: ' || v_conteo.motivo ELSE '' END,$b$);
END
$cierre$;

-- ---------------------------------------------------------------------------
-- 4 · Lo devuelto de una transferencia.
-- ---------------------------------------------------------------------------
-- Para que lo devuelto no se cuelgue de una transferencia de otra sucursal (check-sucursal-cruzada).
ALTER TABLE public.transferencias_verificacion ADD CONSTRAINT transferencias_verificacion_id_sucursal UNIQUE (id, sucursal_id);

CREATE TABLE public.transferencia_devoluciones (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sucursal_id        bigint NOT NULL,
  transferencia_id   bigint NOT NULL,
  -- La salvedad que bajó el total, o NULL si fue una edición del pedido.
  salvedad_id        bigint,
  pedido_id          bigint NOT NULL,
  -- El pago del que salió, con sus datos: el recorte lo puede haber borrado (pago_borrado).
  pago_id            bigint NOT NULL,
  pago_borrado       boolean NOT NULL DEFAULT false,
  -- El cobro de hoy: el mismo, o el que lo repuso con otro id (anular_salvedad). De él depende si hay algo que acreditar.
  pago_vivo_id       bigint NOT NULL,
  pago_origen_id     bigint,
  cliente_id         bigint NOT NULL,
  -- El cobro era un pago a cuenta o un saldo a favor: es plata del cliente, no de la venta (#1489).
  del_cliente        boolean NOT NULL DEFAULT false,
  monto              numeric(14,2) NOT NULL,
  fecha              date NOT NULL,
  referencia         text,
  usuario_id         uuid,
  cobrado_por        uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  -- NULL: todavía no quedó a favor. acreditado_pago_id es el pago suelto que nació (NULL si lo repuso
  -- «Apareció la plata» junto con el resto de la transferencia).
  acreditado_at      timestamptz,
  acreditado_pago_id bigint,
  CONSTRAINT transferencia_devoluciones_transferencia_id_fkey FOREIGN KEY (transferencia_id, sucursal_id)
    REFERENCES public.transferencias_verificacion (id, sucursal_id) ON DELETE CASCADE,
  CONSTRAINT transferencia_devoluciones_monto CHECK (monto >= 0 AND monto <> 'NaN'::numeric)
);
COMMENT ON TABLE public.transferencia_devoluciones IS
  'Lo que una baja de total le sacó a un cobro por transferencia: si la transferencia entró, es plata del cliente. Sólo de server. La escribe desafectar_sobrepago_pedido; la acredita marcar «Entró».';
CREATE INDEX transferencia_devoluciones_transferencia ON public.transferencia_devoluciones (transferencia_id);
CREATE INDEX transferencia_devoluciones_salvedad ON public.transferencia_devoluciones (salvedad_id) WHERE salvedad_id IS NOT NULL;
CREATE INDEX transferencia_devoluciones_pago ON public.transferencia_devoluciones (pago_vivo_id);
ALTER TABLE public.transferencia_devoluciones ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.transferencia_devoluciones FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._transferencia_devuelto_pendiente(p_transferencia_id bigint)
 RETURNS SETOF public.transferencia_devoluciones
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Lo devuelto que falta acreditar. Un cobro que alguien borró después (estaba mal cargado) no deja nada: su pago
  -- tiene que seguir vivo y ser una transferencia, o haberlo borrado un recorte, o el «No entró · la debe el
  -- cliente» (pagos_anulados).
  SELECT d.*
    FROM transferencia_devoluciones d
    JOIN transferencias_verificacion t ON t.id = d.transferencia_id
   WHERE d.transferencia_id = p_transferencia_id
     AND d.acreditado_at IS NULL AND d.monto > 0
     AND (EXISTS (SELECT 1 FROM pagos p WHERE p.id = d.pago_vivo_id AND p.forma_pago = 'transferencia')
          OR EXISTS (SELECT 1 FROM transferencia_devoluciones b WHERE b.pago_vivo_id = d.pago_vivo_id AND b.pago_borrado)
          OR EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(t.pagos_anulados, '[]'::jsonb)) a
                      WHERE (a->>'id')::bigint = d.pago_vivo_id))
   ORDER BY d.id;
$function$;
REVOKE ALL ON FUNCTION public._transferencia_devuelto_pendiente(bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._transferencias_tomar(p_ids bigint[], p_sucursal_id bigint)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_ids      bigint[];
  v_clientes bigint[];
  v_propias  bigint[];
  v_boletas  bigint[] := '{}';
  v_faltan   bigint[];
BEGIN
  -- Los locks de marcar «Entró», en el orden de siempre: las boletas por id, sus rutas por id y recién las
  -- transferencias por id. Lo devuelto que se acredita paga las boletas abiertas del cliente (FIFO), y una
  -- devolución en curso tiene tomada la suya: se espera ahí, y con la transferencia tomada ya se ve. Las boletas de
  -- todas juntas, también en bloque: de a una se cruzaría con un cobro masivo, que las toma por id. Toma todas las
  -- abiertas del cliente (de más, nunca de menos): todavía no se sabe cuánto hay que acreditar.
  v_ids := ARRAY(SELECT t.id FROM transferencias_verificacion t WHERE t.id = ANY (p_ids) AND t.sucursal_id = p_sucursal_id);
  WITH vivos AS (
    SELECT p.pedido_id, p.cliente_id
      FROM unnest(v_ids) i(id)
      CROSS JOIN LATERAL public._transferencia_pagos_vivos(i.id) v
      JOIN pagos p ON p.id = v.pago_id
  ), devueltos AS (
    SELECT d.pedido_id, d.cliente_id FROM transferencia_devoluciones d WHERE d.transferencia_id = ANY (v_ids) AND d.acreditado_at IS NULL
  )
  SELECT ARRAY(SELECT x.pedido_id FROM (SELECT pedido_id FROM vivos UNION SELECT pedido_id FROM devueltos) x WHERE x.pedido_id IS NOT NULL),
         ARRAY(SELECT cliente_id FROM vivos UNION SELECT cliente_id FROM devueltos
               UNION SELECT t.cliente_id FROM transferencias_verificacion t WHERE t.id = ANY (v_ids))
    INTO v_propias, v_clientes;

  -- Hasta que no falte ninguna: esperando en una, otra pudo quedar abierta (COB-b1).
  LOOP
    v_faltan := ARRAY(
      SELECT pd.id FROM pedidos pd
       WHERE pd.sucursal_id = p_sucursal_id
         AND pd.id <> ALL (v_boletas)
         AND (pd.id = ANY (v_propias)
              OR (pd.cliente_id = ANY (v_clientes) AND pd.estado NOT IN ('cancelado', 'anulado')
                  AND pd.total > COALESCE(pd.monto_pagado, 0)))
       ORDER BY pd.id);
    EXIT WHEN cardinality(v_faltan) = 0;
    PERFORM 1 FROM pedidos pd WHERE pd.id = ANY (v_faltan) ORDER BY pd.id FOR UPDATE;
    v_boletas := v_boletas || v_faltan;
  END LOOP;
  PERFORM 1 FROM recorridos r
   WHERE r.id IN (SELECT rp.recorrido_id FROM recorrido_pedidos rp WHERE rp.pedido_id = ANY (v_boletas))
   ORDER BY r.id FOR NO KEY UPDATE;
  PERFORM 1 FROM transferencias_verificacion t WHERE t.id = ANY (v_ids) ORDER BY t.id FOR UPDATE;
END
$function$;
REVOKE ALL ON FUNCTION public._transferencias_tomar(bigint[], bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._transferencia_acreditar_devuelto(p_transferencia_id bigint)
 RETURNS numeric
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_d       public.transferencia_devoluciones%ROWTYPE;
  v_cliente bigint;
  v_pago    bigint;
  v_total   numeric := 0;
  v_guc     text := current_setting('app.reimputacion_pagos', true);
BEGIN
  -- La transferencia entró: lo que se había devuelto de ella queda a favor del cliente, una sola vez, y paga por
  -- FIFO sus boletas abiertas (sólo este crédito, #1538). Con la transferencia y las boletas tomadas
  -- (_transferencias_tomar). Es plata de aquel cobro: con su fecha y su caja, y sin la guarda de la caja cerrada
  -- (app.reimputacion_pagos), como todo pedazo; una rendición cerrada se lee de su foto.
  FOR v_d IN SELECT * FROM public._transferencia_devuelto_pendiente(p_transferencia_id) LOOP
    -- Si el cobro viajó a otro cliente con su boleta («pedido_nuevo»), lo devuelto es de ése.
    SELECT p.cliente_id INTO v_cliente FROM pagos p
     WHERE p.id IN (v_d.pago_vivo_id, v_d.pago_origen_id) AND p.sucursal_id = v_d.sucursal_id
     ORDER BY (p.id = v_d.pago_vivo_id) DESC LIMIT 1;
    v_cliente := COALESCE(v_cliente, v_d.cliente_id);

    PERFORM set_config('app.reimputacion_pagos', 'on', true);
    INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, referencia, notas, usuario_id, cobrado_por,
                       sucursal_id, a_cuenta, pago_origen_id, pago_padre_id)
    VALUES (v_cliente, NULL, v_d.monto, 'transferencia', v_d.fecha, v_d.referencia,
            '[baja de total del pedido #' || v_d.pedido_id || '] [saldo a favor]', v_d.usuario_id, v_d.cobrado_por,
            v_d.sucursal_id, true, COALESCE(v_d.pago_origen_id, v_d.pago_vivo_id), v_d.pago_vivo_id)
    RETURNING id INTO v_pago;
    -- Es de esta transferencia por su raíz; si la raíz no quedó anotada en ella, por sí mismo.
    IF NOT EXISTS (SELECT 1 FROM public._transferencia_pagos_vivos(p_transferencia_id) v WHERE v.pago_id = v_pago) THEN
      INSERT INTO transferencia_pagos (pago_id, transferencia_id) VALUES (v_pago, p_transferencia_id);
    END IF;
    UPDATE transferencia_devoluciones SET acreditado_at = now(), acreditado_pago_id = v_pago WHERE id = v_d.id;
    v_total := v_total + v_d.monto;
    PERFORM public._aplicar_credito_pagos(v_cliente, v_d.sucursal_id, ARRAY[v_pago]);
  END LOOP;
  PERFORM set_config('app.reimputacion_pagos', COALESCE(v_guc, ''), true);
  RETURN v_total;
END
$function$;
REVOKE ALL ON FUNCTION public._transferencia_acreditar_devuelto(bigint) FROM PUBLIC, anon, authenticated;

-- Lo recortado que vuelve con «Apareció la plata»: lo anotado (también por una edición) y lo de las salvedades de
-- antes de esta migración, que no tiene su fila.
CREATE OR REPLACE FUNCTION public._transferencia_recortado(p_transferencia_id bigint)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE((SELECT sum(d.monto) FROM public._transferencia_devuelto_pendiente(p_transferencia_id) d), 0)
       + COALESCE((
  SELECT sum((x->>'monto')::numeric - COALESCE((x->>'repuesto')::numeric, 0))
    FROM salvedades_items s
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.cobro_recortado, '[]'::jsonb)) x
   WHERE x->>'forma_pago' = 'transferencia'
     AND NOT EXISTS (SELECT 1 FROM transferencia_devoluciones d
                      WHERE d.salvedad_id = s.id AND d.pago_id = (x->>'pago_id')::bigint)
     AND EXISTS (SELECT 1 FROM transferencia_pagos tp
                  WHERE tp.transferencia_id = p_transferencia_id
                    AND tp.pago_id IN ((x->>'pago_id')::bigint,
                                       (SELECT pg.pago_origen_id FROM pagos pg WHERE pg.id = (x->>'pago_id')::bigint),
                                       (x->'marcas'->>'pago_origen_id')::bigint))), 0);
$function$;

DO $devoluciones$
BEGIN
  -- 4a · La baja de total.
  PERFORM pg_temp.parche('public.desafectar_sobrepago_pedido(bigint)',
    $a$  v_red_quitado  numeric;
BEGIN$a$,
    $b$  v_red_quitado  numeric;
  -- La transferencia de la que es el cobro, y el pago que queda suelto.
  v_tv_id      bigint;
  v_tv_estado  text;
  v_suelto     bigint;
BEGIN$b$,
    $a$    WHERE pedido_id = p_pedido_id
    ORDER BY id
      FOR UPDATE;
$a$,
    $b$    WHERE pedido_id = p_pedido_id
    ORDER BY id
      FOR UPDATE;
  -- Y sus transferencias, después de los pagos: si alguien las está marcando (o deshaciendo la marca), se espera y
  -- se usa ese resultado.
  PERFORM 1
     FROM transferencias_verificacion t
    WHERE t.id IN (SELECT tp.transferencia_id
                     FROM pagos g
                     JOIN transferencia_pagos tp ON tp.pago_id IN (g.id, g.pago_origen_id)
                    WHERE g.pedido_id = p_pedido_id AND g.forma_pago = 'transferencia')
    ORDER BY t.id
      FOR UPDATE;
$b$,
    $a$           sucursal_id, nota_credito_id, pago_origen_id, a_cuenta, redondeo, cobro_id
$a$,
    $b$           sucursal_id, nota_credito_id, pago_origen_id, a_cuenta, redondeo, cobro_id, de_saldo_a_favor
$b$,
    $a$    v_quitar := LEAST(v_pago.monto, v_excedente);
$a$,
    $b$    v_quitar := LEAST(v_pago.monto, v_excedente);

    v_tv_id := NULL;
    v_tv_estado := NULL;
    IF v_pago.forma_pago = 'transferencia' THEN
      SELECT t.id, t.estado INTO v_tv_id, v_tv_estado
        FROM transferencia_pagos tp
        JOIN transferencias_verificacion t ON t.id = tp.transferencia_id
       WHERE tp.pago_id IN (v_pago.id, v_pago.pago_origen_id)
       ORDER BY (tp.pago_id = v_pago.id) DESC, t.id
       LIMIT 1;
    END IF;
$b$,
    $a$    -- sueldo no es plata que entro: se recorta.
$a$,
    $b$    -- sueldo no es plata que entro: se recorta.
    -- Decisión del dueño (29/12): el cobro de una transferencia que ya entró, igual: esa plata está en el banco.
$b$,
    $a$       AND (v_pago.a_cuenta OR v_pago.pago_origen_id IS NOT NULL) THEN$a$,
    $b$       AND (v_pago.a_cuenta OR v_pago.pago_origen_id IS NOT NULL OR v_tv_estado IS NOT DISTINCT FROM 'entro') THEN$b$,
    $a$           SET pedido_id = NULL,
               notas = trim(COALESCE(notas, '') || v_marca)
         WHERE id = v_pago.id;
        v_quitar := v_pago.monto;$a$,
    $b$           SET pedido_id = NULL,
               a_cuenta = a_cuenta OR v_tv_estado IS NOT DISTINCT FROM 'entro',
               notas = trim(COALESCE(notas, '') || v_marca)
         WHERE id = v_pago.id;
        v_quitar := v_pago.monto;
        v_suelto := v_pago.id;$b$,
    $a$               id
          FROM pagos
         WHERE id = v_pago.id;
      END IF;
$a$,
    $b$               id
          FROM pagos
         WHERE id = v_pago.id
        RETURNING id INTO v_suelto;
      END IF;

      -- Anular esa salvedad vuelve a aplicarlo a la boleta, si sigue suelto; y si la boleta era de otro cliente, viaja.
      IF v_tv_estado = 'entro' THEN
        INSERT INTO transferencia_devoluciones (sucursal_id, transferencia_id, salvedad_id, pedido_id, pago_id, pago_vivo_id, pago_origen_id,
                                                cliente_id, del_cliente, monto, fecha, referencia, usuario_id, cobrado_por,
                                                acreditado_at, acreditado_pago_id)
        VALUES (v_pago.sucursal_id, v_tv_id, v_salvedad, p_pedido_id, v_pago.id, v_pago.id, v_pago.pago_origen_id,
                v_pago.cliente_id, v_pago.a_cuenta OR v_pago.de_saldo_a_favor, v_quitar, v_pago.fecha, v_pago.referencia, v_pago.usuario_id, v_pago.cobrado_por,
                now(), v_suelto);
      END IF;
$b$,
    $a$    -- #1559 (COB-1): el recorte del cobro de boleta queda en la salvedad que lo$a$,
    $b$    -- De una transferencia que todavía no se marcó «Entró»: se recorta como siempre, y queda anotado para
    -- acreditarlo si entra (_transferencia_acreditar_devuelto).
    IF v_tv_id IS NOT NULL THEN
      INSERT INTO transferencia_devoluciones (sucursal_id, transferencia_id, salvedad_id, pedido_id, pago_id, pago_vivo_id, pago_borrado,
                                              pago_origen_id, cliente_id, del_cliente, monto, fecha, referencia, usuario_id, cobrado_por)
      VALUES (v_pago.sucursal_id, v_tv_id, v_salvedad, p_pedido_id, v_pago.id, v_pago.id, v_pago.monto - v_quitar <= 0.005,
              v_pago.pago_origen_id, v_pago.cliente_id, v_pago.a_cuenta OR v_pago.de_saldo_a_favor, v_quitar, v_pago.fecha, v_pago.referencia, v_pago.usuario_id, v_pago.cobrado_por);
    END IF;

    -- #1559 (COB-1): el recorte del cobro de boleta queda en la salvedad que lo$b$);

  -- 4b · Marcar «Entró», de a una y en bloque.
  PERFORM pg_temp.parche('public.marcar_transferencia(bigint,text,text,text)',
    $a$  v_red_total   numeric := 0;
BEGIN$a$,
    $b$  v_red_total   numeric := 0;
  v_devuelto    numeric;
BEGIN$b$,
    $a$  SELECT * INTO v_t FROM transferencias_verificacion t WHERE t.id = p_id FOR UPDATE;
$a$,
    $b$  -- «Entró» puede dejar a favor lo que se devolvió antes: las boletas y las rutas, antes que la transferencia.
  IF p_resultado = 'entro' THEN
    PERFORM public._transferencias_tomar(ARRAY[p_id], v_sucursal_id);
  END IF;
  SELECT * INTO v_t FROM transferencias_verificacion t WHERE t.id = p_id FOR UPDATE;
$b$,
    $a$    RETURN jsonb_build_object('id', p_id, 'estado', 'entro');
$a$,
    $b$    v_devuelto := public._transferencia_acreditar_devuelto(p_id);
    RETURN jsonb_build_object('id', p_id, 'estado', 'entro', 'devuelto_a_favor', v_devuelto);
$b$);
  PERFORM pg_temp.parche('public.marcar_transferencias_entro(bigint[])',
    $a$  -- Por id: dos grupos que se cruzan esperan, no se traban.
$a$,
    $b$  -- Todo lo que las marcas pueden tocar, junto y en orden (ver _transferencias_tomar).
  PERFORM public._transferencias_tomar(p_ids, v_sucursal_id);
  -- Por id: dos grupos que se cruzan esperan, no se traban.
$b$);

  -- 4c · «Apareció la plata».
  PERFORM pg_temp.parche('public.deshacer_no_entro_transferencia(bigint,text)',
    $a$    PERFORM 1 FROM empleados e WHERE e.id = v_empleado FOR UPDATE;
  ELSE$a$,
    $b$    PERFORM 1 FROM empleados e WHERE e.id = v_empleado FOR UPDATE;
    PERFORM public._transferencias_tomar(ARRAY[p_id], v_sucursal_id);
  ELSE$b$,
    $a$    v_recortado := public._transferencia_recortado(p_id);
$a$,
    $b$    -- Y las de lo que se devolvió antes de decidir: su salvedad se puede estar anulando ahora.
    v_pedidos := v_pedidos || ARRAY(SELECT d.pedido_id FROM transferencia_devoluciones d
                                     WHERE d.transferencia_id = p_id AND d.acreditado_at IS NULL)
      -- Y, si la boleta pasó a otro cliente, las abiertas de ése: lo suyo también se aplica por FIFO.
      || ARRAY(SELECT pd.id FROM pedidos pd
                WHERE pd.sucursal_id = v_sucursal_id AND pd.estado <> 'cancelado' AND pd.total > COALESCE(pd.monto_pagado, 0)
                  AND pd.cliente_id <> v_t.cliente_id
                  AND pd.cliente_id IN (SELECT (e->>'cliente_id')::bigint FROM jsonb_array_elements(v_t.pagos_anulados) e
                                        UNION SELECT d.cliente_id FROM transferencia_devoluciones d
                                               WHERE d.transferencia_id = p_id AND d.acreditado_at IS NULL));
    v_recortado := public._transferencia_recortado(p_id);
$b$,
    $a$    PERFORM set_config('app.transferencia_deshace', '', true);
    RETURN jsonb_build_object('id', p_id, 'estado', 'entro', 'decision_revertida', 'chofer');$a$,
    $b$    PERFORM set_config('app.transferencia_deshace', '', true);
    RETURN jsonb_build_object('id', p_id, 'estado', 'entro', 'decision_revertida', 'chofer',
                              'devuelto_a_favor', public._transferencia_acreditar_devuelto(p_id));$b$,
    $a$'monto', v_resto));
    END IF;
  END LOOP;
$a$,
    $b$'monto', v_resto));
    END IF;
    -- Lo que una devolución había dejado a favor vuelve con otro id: anular esa devolución lo busca por acá.
    UPDATE transferencia_devoluciones SET acreditado_pago_id = CASE WHEN v_resto > 0 THEN v_r ELSE v_nuevo END
     WHERE transferencia_id = p_id AND acreditado_pago_id = (v_p->>'id')::bigint;
  END LOOP;
$b$,
    $a$  v_resto := v_recortado;
$a$,
    $b$  -- También lo que bajó una edición del pedido (transferencia_devoluciones).
  v_recortado := public._transferencia_recortado(p_id);
  -- Lo de una boleta que pasó a otro cliente («pedido_nuevo») es de ése.
  DECLARE
    v_dc record;
  BEGIN
    FOR v_dc IN SELECT d.cliente_id, sum(d.monto) AS monto FROM public._transferencia_devuelto_pendiente(p_id) d
                 WHERE d.cliente_id <> v_t.cliente_id GROUP BY d.cliente_id ORDER BY d.cliente_id LOOP
      INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, referencia, notas, usuario_id,
                         sucursal_id, a_cuenta, cobrado_por)
      VALUES (v_dc.cliente_id, NULL, v_dc.monto, 'transferencia',
              public._transferencia_dia_abierto(v_sucursal_id, v_t.cobrado_por, v_t.fecha), v_t.referencia,
              '[saldo a favor] [repuesto: la transferencia #' || p_id || ' entró; lo que se había devuelto]',
              v_t.registrado_por, v_sucursal_id, true, v_t.cobrado_por)
      RETURNING id INTO v_r;
      v_soltados := v_soltados || v_r;
      v_repuestos := v_repuestos || jsonb_build_array(jsonb_build_object('pago_id', v_r, 'pedido_id', NULL, 'monto', v_dc.monto));
      v_recortado := v_recortado - v_dc.monto;
    END LOOP;
  END;
  v_resto := v_recortado;
$b$,
    $a$  PERFORM set_config('app.transferencia_repone', '', true);
  -- R15$a$,
    $b$  PERFORM set_config('app.transferencia_repone', '', true);
  UPDATE transferencia_devoluciones SET acreditado_at = now() WHERE transferencia_id = p_id AND acreditado_at IS NULL;
  -- R15$b$,
    $a$    PERFORM public._aplicar_credito_pagos(v_t.cliente_id, v_sucursal_id, v_soltados);
$a$,
    $b$    PERFORM public._aplicar_credito_pagos(v_t.cliente_id, v_sucursal_id, v_soltados);
    -- Y lo de la boleta que pasó a otro cliente, en las de ése.
    PERFORM public._aplicar_credito_pagos(x.cliente_id, v_sucursal_id, x.ids)
       FROM (SELECT pg.cliente_id, array_agg(pg.id ORDER BY pg.id) AS ids
               FROM pagos pg WHERE pg.id = ANY (v_soltados) AND pg.cliente_id <> v_t.cliente_id
              GROUP BY pg.cliente_id ORDER BY pg.cliente_id) x;
$b$);

  -- 4d · Anular la devolución.
  PERFORM pg_temp.parche('public.anular_salvedad(bigint,text,text)',
    $a$  v_rn_p          JSONB;
BEGIN$a$,
    $b$  v_rn_p          JSONB;
  -- Lo que esta devolución dejó a favor de una transferencia que entró.
  v_dev_pagos     BIGINT[] := '{}';
  v_dev_total     NUMERIC := 0;
  v_dev_aplicado  NUMERIC := 0;
BEGIN$b$,
    $a$                AND EXISTS (SELECT 1 FROM public._transferencia_pagos_vivos(tv.id) v WHERE v.pedido_id IS NULL)) THEN$a$,
    $b$                AND EXISTS (SELECT 1 FROM public._transferencia_pagos_vivos(tv.id) v WHERE v.pedido_id IS NULL))
     -- Lo que esta devolución dejó a favor también se aplica abajo.
     OR EXISTS (SELECT 1 FROM transferencia_devoluciones d WHERE d.salvedad_id = p_salvedad_id AND d.acreditado_pago_id IS NOT NULL) THEN$b$,
    -- R16 valía sólo si el recorte había borrado el cobro entero (medido: con $ 1.000 de $ 5.000, la boleta quedaba
    -- debiendo $ 1.000 y el cliente con $ 1.000 sueltos): con el cobro achicado, el plan dice «nada».
    $a$    IF v_rep > 0 AND r_rec.e->>'forma_pago' = 'transferencia'
       AND EXISTS (SELECT 1 FROM transferencia_pagos tp$a$,
    $b$    IF (v_rep > 0 OR (r_rec.e->>'accion' = 'nada' AND v_falta > 0)) AND r_rec.e->>'forma_pago' = 'transferencia'
       AND EXISTS (SELECT 1 FROM transferencia_pagos tp$b$,
    $a$    -- H4 de la revisión de C1 (con N1 y N4): no se le repone un adelanto de sueldo a un empleado$a$,
    $b$    -- Lo que ya quedó a favor al marcarse «Entró» no se repone como otro cobro: se aplica abajo, si sigue suelto.
    IF r_rec.e->>'forma_pago' = 'transferencia'
       AND EXISTS (SELECT 1 FROM transferencia_devoluciones d
                    WHERE d.salvedad_id = p_salvedad_id AND d.pago_id = (r_rec.e->>'pago_id')::bigint
                      AND d.acreditado_pago_id IS NOT NULL) THEN
      v_resultado := v_resultado || jsonb_build_array(r_rec.e || jsonb_build_object('repuesto', 0));
      CONTINUE;
    END IF;

    -- H4 de la revisión de C1 (con N1 y N4): no se le repone un adelanto de sueldo a un empleado$b$,
    $a$    v_repuesto    := v_repuesto + v_rep;
$a$,
    $b$    -- Lo que vuelve a la boleta ya no queda a favor cuando la transferencia entre; lo que no volvió, sí.
    IF v_rep > 0 AND r_rec.e->>'forma_pago' = 'transferencia' THEN
      UPDATE transferencia_devoluciones
         SET monto = GREATEST(monto - v_rep, 0)
       WHERE salvedad_id = p_salvedad_id AND pago_id = (r_rec.e->>'pago_id')::bigint AND acreditado_at IS NULL;
      -- Si volvió con otro id, lo que otras devoluciones le sacaron al mismo cobro sigue a ése: si después alguien lo
      -- borra por mal cargado, no queda nada a favor.
      IF r_rec.e->>'accion' = 'nuevo' AND NOT EXISTS (SELECT 1 FROM pagos pg WHERE pg.id = (r_rec.e->>'pago_id')::bigint) THEN
        UPDATE transferencia_devoluciones SET pago_vivo_id = v_rn_pago, pago_borrado = false
         WHERE pago_vivo_id = (r_rec.e->>'pago_id')::bigint AND acreditado_at IS NULL;
      END IF;
    END IF;

    v_repuesto    := v_repuesto + v_rep;
$b$,
    $a$  IF jsonb_array_length(v_resultado) > 0 THEN
    UPDATE salvedades_items SET cobro_recortado = v_resultado$a$,
    $b$  -- Lo que esta devolución dejó a favor (la transferencia entró) y sigue suelto vuelve por FIFO: la boleta queda
  -- como si no hubiera existido. Lo que ya pagó otra boleta se queda allá, y ésta lo debe.
  SELECT COALESCE(array_agg(d.acreditado_pago_id ORDER BY d.acreditado_pago_id), '{}'), COALESCE(sum(d.monto), 0)
    INTO v_dev_pagos, v_dev_total
    FROM transferencia_devoluciones d
   WHERE d.salvedad_id = p_salvedad_id AND d.acreditado_pago_id IS NOT NULL;
  IF v_dev_total > 0 THEN
    v_dev_aplicado := public._aplicar_credito_pagos(v_tv_cliente, v_sucursal, v_dev_pagos);
    v_repuesto     := v_repuesto + v_dev_aplicado;
    v_sin_reponer  := v_sin_reponer + v_dev_total - v_dev_aplicado;
  END IF;

  IF jsonb_array_length(v_resultado) > 0 THEN
    UPDATE salvedades_items SET cobro_recortado = v_resultado$b$);

  -- 4e · La lista. Si se devolvió todo antes de verificarla, sigue ahí: hay que ver si entró.
  PERFORM pg_temp.parche('public.transferencias_a_verificar(boolean)',
    $a$      SELECT b.*, ((b.estado = 'a_verificar' AND b.vivo > 0) OR (b.estado = 'no_entro' AND b.decision IS NULL)) AS pendiente
$a$,
    $b$      SELECT b.*, ((b.estado = 'a_verificar' AND (b.vivo > 0 OR b.devuelto > 0))
                   -- No entró y se había devuelto todo: nadie debe nada, no hay qué decidir.
                   OR (b.estado = 'no_entro' AND b.decision IS NULL AND (b.vivo > 0 OR b.devuelto = 0))) AS pendiente
$b$,
    $a$             COALESCE((SELECT sum(v.monto) FROM public._transferencia_pagos_vivos(t.id) v), 0) AS vivo
$a$,
    $b$             COALESCE((SELECT sum(v.monto) FROM public._transferencia_pagos_vivos(t.id) v), 0) AS vivo,
             -- Lo que se devolvió y queda a favor del cliente si entra.
             COALESCE((SELECT sum(d.monto) FROM public._transferencia_devuelto_pendiente(t.id) d), 0) AS devuelto
$b$,
    $a$                 'monto_vivo', f.vivo,
$a$,
    $b$                 'monto_vivo', f.vivo,
                 'monto_devuelto', f.devuelto,
$b$);

  -- 4e bis · El cambio de cliente por error de carga («pedido_nuevo»): lo devuelto era de la misma transferencia que
  -- viaja, así que es del cliente nuevo, se haya marcado «Entró» antes o después. Lo que ya pagó otra boleta queda ahí.
  PERFORM pg_temp.parche('public.cambiar_cliente_pedido(bigint,bigint,uuid,jsonb,numeric,numeric,numeric,text,text)',
    $a$                                    AND tipo_factura IS DISTINCT FROM 'VB'), 0)
                  ELSE 0 END;
$a$,
    $b$                                    AND tipo_factura IS DISTINCT FROM 'VB'), 0)
                       -- Y lo devuelto que quedó suelto (viaja, abajo).
                       + COALESCE((SELECT sum(pg.monto) FROM pagos pg
                                    WHERE pg.sucursal_id = v_sucursal AND pg.pedido_id IS NULL
                                      AND EXISTS (SELECT 1 FROM transferencia_devoluciones d
                                                   WHERE d.pedido_id = p_pedido_id AND NOT d.del_cliente
                                                     AND d.acreditado_pago_id IN (pg.id, pg.pago_padre_id))), 0)
                  ELSE 0 END;
$b$,
    $a$    v_excedente := public._pagos_excedente_a_favor(v_nuevo_id);
$a$,
    $b$    WITH m AS (
      -- El suelto, o el pedazo que había vuelto a esta boleta y se acaba de soltar (arriba).
      UPDATE pagos pg
         SET cliente_id = p_nuevo_cliente_id
       WHERE pg.sucursal_id = v_sucursal AND pg.cliente_id = v_pedido.cliente_id AND pg.pedido_id IS NULL
         AND EXISTS (SELECT 1 FROM transferencia_devoluciones d
                      WHERE d.pedido_id = p_pedido_id AND NOT d.del_cliente
                        AND d.acreditado_pago_id IN (pg.id, pg.pago_padre_id))
      RETURNING pg.id, pg.monto
    )
    SELECT COALESCE(v_reaplicados, '{}'::bigint[]) || COALESCE(array_agg(m.id ORDER BY m.id), '{}'::bigint[]),
           v_devuelto - COALESCE(sum(m.monto) FILTER (WHERE m.id = ANY (v_pagos_x)), 0)
      INTO v_reaplicados, v_devuelto FROM m;
    -- Y su anotación: la que falta acreditar y la que viajó (un segundo cambio de cliente la vuelve a mudar).
    UPDATE transferencia_devoluciones d
       SET pedido_id = v_nuevo_id, cliente_id = p_nuevo_cliente_id
     WHERE d.pedido_id = p_pedido_id AND NOT d.del_cliente
       AND (d.acreditado_at IS NULL
            OR EXISTS (SELECT 1 FROM pagos pg WHERE pg.cliente_id = p_nuevo_cliente_id
                                                AND d.acreditado_pago_id IN (pg.id, pg.pago_padre_id)));
    v_excedente := public._pagos_excedente_a_favor(v_nuevo_id);
$b$);

  -- 4f · #1826: corregir la forma de un pedazo.
  PERFORM pg_temp.parche('public._transferencia_a_verificar()',
    $a$  v_aparecio boolean;
BEGIN$a$,
    $b$  v_aparecio boolean;
  v_devuelto numeric;
BEGIN$b$,
    $a$      DELETE FROM transferencia_pagos WHERE pago_id = OLD.id;
$a$,
    $b$      DELETE FROM transferencia_pagos WHERE pago_id = OLD.id;
      -- No era una transferencia: lo que se devolvió de este cobro tampoco.
      WITH d AS (DELETE FROM transferencia_devoluciones
                  WHERE transferencia_id = v_t.id AND acreditado_at IS NULL AND pago_vivo_id = OLD.id RETURNING monto)
      SELECT COALESCE(sum(d.monto), 0) INTO v_devuelto FROM d;
$b$,
    $a$        UPDATE transferencias_verificacion SET monto = monto - OLD.monto WHERE id = v_t.id AND monto > OLD.monto;
$a$,
    $b$        UPDATE transferencias_verificacion SET monto = monto - OLD.monto - v_devuelto
         WHERE id = v_t.id AND monto > OLD.monto + v_devuelto;
$b$,
    $a$  -- Corregir a transferencia un pedazo de una que está a verificar: es la misma, y en el banco se busca entera.
  IF TG_OP = 'UPDATE' AND OLD.forma_pago IS DISTINCT FROM 'transferencia' AND NEW.pago_origen_id IS NOT NULL THEN
    UPDATE transferencias_verificacion t
       SET monto = (SELECT sum(v.monto) FROM public._transferencia_pagos_vivos(t.id) v)
     WHERE t.id = (SELECT tp.transferencia_id FROM transferencia_pagos tp WHERE tp.pago_id = NEW.pago_origen_id)
       AND t.estado = 'a_verificar'
       AND t.monto < (SELECT sum(v.monto) FROM public._transferencia_pagos_vivos(t.id) v);
    RETURN NULL;
  END IF;
$a$,
    $b$  -- #1826: corregir a transferencia un pago cuya plata (la raíz, o un pedazo de la misma raíz) ya es de una
  -- transferencia: es la misma, y en el banco se busca entera. Con la transferencia tomada: otro la puede estar
  -- marcando ahora. Sin ninguna, un pedazo empieza la suya; una raíz sigue abajo.
  IF TG_OP = 'UPDATE' AND NEW.forma_pago = 'transferencia' AND OLD.forma_pago IS DISTINCT FROM 'transferencia' THEN
    SELECT t.* INTO v_t
      FROM transferencias_verificacion t
     WHERE t.id = (SELECT tp.transferencia_id
                     FROM transferencia_pagos tp
                    WHERE tp.pago_id IN (NEW.id, NEW.pago_origen_id)
                       OR tp.pago_id IN (SELECT f.id FROM pagos f WHERE f.pago_origen_id = COALESCE(NEW.pago_origen_id, NEW.id))
                    ORDER BY (tp.pago_id = COALESCE(NEW.pago_origen_id, NEW.id)) DESC, tp.transferencia_id DESC
                    LIMIT 1)
       FOR UPDATE;
    IF FOUND THEN
      -- «Apareció la plata» no se deshace, así que ahí no se rechaza.
      IF v_t.estado = 'entro' AND v_t.decision_revertida IS NULL THEN
        RAISE EXCEPTION 'La transferencia de esta plata ya está marcada «Entró» por %: para sumarle esta parte, primero un admin tiene que deshacer el «Entró» en Transferencias a verificar',
          public._plata_texto(v_t.monto) USING ERRCODE = '22023';
      ELSIF v_t.decision = 'cliente' THEN
        RAISE EXCEPTION 'La transferencia de esta plata no entró y la debe el cliente: para corregir esta parte, un admin tiene que anular el pago y cargarlo de nuevo'
          USING ERRCODE = '22023';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public._transferencia_pagos_vivos(v_t.id) v WHERE v.pago_id = NEW.id) THEN
        INSERT INTO transferencia_pagos (pago_id, transferencia_id) VALUES (NEW.id, v_t.id);
      END IF;
      UPDATE transferencias_verificacion t
         SET monto = GREATEST(t.monto,
                              (SELECT sum(v.monto) FROM public._transferencia_pagos_vivos(t.id) v)
                              + COALESCE((SELECT sum(d.monto) FROM public._transferencia_devuelto_pendiente(t.id) d), 0))
       WHERE t.id = v_t.id AND t.estado <> 'entro' AND t.decision IS NULL;
      RETURN NULL;
    END IF;
    IF NEW.pago_origen_id IS NOT NULL THEN
      -- La plata de antes del corte no se verifica (R4).
      IF NEW.pago_origen_id > public._transferencias_corte_pago_id() THEN
        INSERT INTO transferencias_verificacion (sucursal_id, cliente_id, cobrado_por, registrado_por, fecha, referencia, monto, txid)
        VALUES (NEW.sucursal_id, NEW.cliente_id, NEW.cobrado_por, NEW.usuario_id, NEW.fecha, NULLIF(btrim(NEW.referencia), ''),
                NEW.monto, txid_current())
        RETURNING id INTO v_id;
        INSERT INTO transferencia_pagos (pago_id, transferencia_id) VALUES (NEW.id, v_id);
      END IF;
      RETURN NULL;
    END IF;
  END IF;
$b$);
END
$devoluciones$;

-- 4g · Lo que ya se devolvió de las transferencias que no están en «Entró», para que también quede a favor si entran: también
-- las que ya se le cargaron a quien cobró. Las que debe el cliente no: «Apareció la plata» ya repone lo recortado de la salvedad.
-- Las ediciones de pedido de antes no dejaron rastro. Si el cobro ya no está y no lo borró una devolución vigente, es el
-- que lo repuso (el vivo de esa boleta); sin ninguno, no se anota: alguien lo borró por mal cargado. Con la cuenta de «Apareció la plata» no se duplica: mira esta tabla.
INSERT INTO public.transferencia_devoluciones (sucursal_id, transferencia_id, salvedad_id, pedido_id, pago_id, pago_vivo_id, pago_borrado,
                                               pago_origen_id, cliente_id, del_cliente, monto, fecha, referencia, usuario_id, cobrado_por)
SELECT t.sucursal_id, t.id, s.id, s.pedido_id, (x->>'pago_id')::bigint, vivo.id, COALESCE((x->>'borrado')::boolean, false),
       COALESCE((SELECT pg.pago_origen_id FROM public.pagos pg WHERE pg.id = (x->>'pago_id')::bigint), (x->'marcas'->>'pago_origen_id')::bigint),
       (x->>'cliente_id')::bigint,
       COALESCE((SELECT pg.a_cuenta OR pg.de_saldo_a_favor FROM public.pagos pg WHERE pg.id = vivo.id), (x->'marcas'->>'a_cuenta')::boolean, false),
       (x->>'monto')::numeric, (x->>'fecha')::date, x->>'referencia',
       (x->>'usuario_id')::uuid, (x->>'cobrado_por')::uuid
  FROM public.salvedades_items s
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s.cobro_recortado, '[]'::jsonb)) x
  JOIN LATERAL (SELECT tv.id, tv.sucursal_id
                  FROM public.transferencia_pagos tp
                  JOIN public.transferencias_verificacion tv ON tv.id = tp.transferencia_id
                 WHERE tp.pago_id IN ((x->>'pago_id')::bigint, (x->'marcas'->>'pago_origen_id')::bigint)
                   AND tv.sucursal_id = s.sucursal_id AND tv.estado <> 'entro' AND tv.decision IS DISTINCT FROM 'cliente'
                 ORDER BY (tp.pago_id = (x->>'pago_id')::bigint) DESC LIMIT 1) t ON true
  JOIN LATERAL (SELECT CASE
                  WHEN EXISTS (SELECT 1 FROM public.pagos pg WHERE pg.id = (x->>'pago_id')::bigint)
                    OR EXISTS (SELECT 1 FROM public.salvedades_items s2
                                 CROSS JOIN LATERAL jsonb_array_elements(COALESCE(s2.cobro_recortado, '[]'::jsonb)) y
                                WHERE s2.pedido_id = s.pedido_id AND s2.estado_resolucion <> 'anulada'
                                  AND y->>'pago_id' = x->>'pago_id' AND (y->>'borrado')::boolean)
                    THEN (x->>'pago_id')::bigint
                  ELSE (SELECT min(v.pago_id) FROM public._transferencia_pagos_vivos(t.id) v WHERE v.pedido_id = s.pedido_id)
                END AS id) vivo ON vivo.id IS NOT NULL
 WHERE x->>'forma_pago' = 'transferencia' AND s.estado_resolucion <> 'anulada' AND (x->>'monto')::numeric > 0;

-- ---------------------------------------------------------------------------
-- 5 · #1853: la caja cerrada es la de quien cobró. Lo lee también el front (errorDeCajaCerrada, quienCobro.ts).
-- ---------------------------------------------------------------------------
DO $mensajes$
BEGIN
  PERFORM pg_temp.parche('public.guard_pago_fecha_cerrada()',
    $a$    RAISE EXCEPTION 'La caja de la sucursal esta cerrada hasta el % para quien cobró (su rendicion esta controlada). No se puede registrar/editar un pago con fecha %. Reabri la rendicion de ese dia para hacer cambios.',
      to_char(v_limite, 'DD/MM/YYYY'), to_char(NEW.fecha, 'DD/MM/YYYY')$a$,
    $b$    RAISE EXCEPTION 'La caja de % está cerrada hasta el %: no se puede cargar ni cambiar un pago con fecha %. Para hacerlo hay que reabrir esa rendición.',
      CASE WHEN v_duenio IS NULL THEN 'la sucursal' ELSE 'quien cobró' END,
      to_char(v_limite, 'DD/MM/YYYY'), to_char(NEW.fecha, 'DD/MM/YYYY')$b$);
  PERFORM pg_temp.parche('public.pagos_guard_anulacion_caja_cerrada()',
    $a$    RAISE EXCEPTION 'La caja de la sucursal esta cerrada hasta el % (rendicion controlada). No se puede anular un pago con fecha %. Reabri la rendicion de ese dia para hacer cambios.',
      to_char(v_limite, 'DD/MM/YYYY'), to_char(OLD.fecha, 'DD/MM/YYYY')$a$,
    $b$    RAISE EXCEPTION 'La caja de % está cerrada hasta el %: no se puede anular un pago con fecha %. Para hacerlo hay que reabrir esa rendición.',
      CASE WHEN OLD.cobrado_por IS NULL THEN 'la sucursal' ELSE 'quien cobró' END,
      to_char(v_limite, 'DD/MM/YYYY'), to_char(OLD.fecha, 'DD/MM/YYYY')$b$);
  PERFORM pg_temp.parche('public.actualizar_forma_pago_pago(bigint,text)',
    $a$    RAISE EXCEPTION 'La caja de la sucursal esta cerrada hasta el % (rendicion controlada). No se puede cambiar la forma de un pago con fecha %. Reabri las rendiciones hasta esa fecha para hacer cambios.',
      to_char(v_limite, 'DD/MM/YYYY'), to_char(v_pago.fecha, 'DD/MM/YYYY')$a$,
    $b$    RAISE EXCEPTION 'La caja de % está cerrada hasta el %: no se puede cambiar la forma de un pago con fecha %. Para hacerlo hay que reabrir esa rendición.',
      CASE WHEN v_pago.cobrado_por IS NULL THEN 'la sucursal' ELSE 'quien cobró' END,
      to_char(v_limite, 'DD/MM/YYYY'), to_char(v_pago.fecha, 'DD/MM/YYYY')$b$);
END
$mensajes$;

DROP FUNCTION pg_temp.parche(text, text[]);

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
     AND p.proname IN ('_fecha_cobro_fuera_de_rango', '_transferencia_devuelto_pendiente', '_transferencias_tomar',
                       '_transferencia_acreditar_devuelto', '_transferencia_recortado')
     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · una función de server quedó al alcance de la app: %', v;
  END IF;
  IF EXISTS (SELECT 1 FROM public.politicas_comerciales WHERE dias_atras_cobro_encargado <> 3 OR contar_antes_de_ver) THEN
    RAISE EXCEPTION 'mig NNN · una sucursal no quedó con los valores de arranque';
  END IF;
END
$post$;

NOTIFY pgrst, 'reload schema';

COMMIT;
