-- =========================================================================
-- NNN · H3 · SEGREGACIÓN DE FUNCIONES EN LOS COBROS Y LAS COMISIONES (#1800)
--
-- Dos caminos dejaban a alguien cambiar lo que después se le controla o se le paga a él mismo.
-- Ensayo: scripts/test-hardening-h3-segregacion-1800.sql. Se aplica en LF.
--
-- 1 · F6 · actualizar_forma_pago_pago sigue la regla de corregir_cobro_rendicion (mig 558,
--     decisión del dueño): el encargado no cambia la forma de pago de un cobro que está en la
--     rendición de un encargado o de un admin, tampoco en la suya. Lo hace un admin. La forma de
--     pago decide el efectivo a entregar, así que cambiarla en la propia rendición abierta era
--     cambiar lo que después se le cuenta. La rendición es la que le da _rendicion_pagos al cobro
--     hoy (la misma consulta de corregir_cobro_rendicion); un cobro que no está en ninguna es del
--     dueño que le daría _rendicion_pagos (cobrado_por, y sin él la regla de antes de la T4). La
--     guarda de la disconformidad (562) y ésta leen _rendicion_pagos una sola vez.
-- 2 · F17 · guardar_comision_regla, desactivar_comision_regla y actualizar_comisiones_default
--     (decisión del dueño del 17/12): un admin a cuyas ventas les llega una regla general (sin
--     vendedor) no la crea, cambia ni da de baja, ni cambia el % por defecto que le toca: lo carga
--     otro admin. COM-1 sólo frenaba la regla con su nombre, que sigue frenada. Le llegan
--     (_comision_lineas) en dos casos, y los dos los ve _comision_general_alcanza_a:
--     a) su ficha de Personal comisiona (decisión del dueño del 28/11): las reglas generales y el %
--        del resto (pct_otros). Cuenta el arreglo vigente el 1° del mes en curso o cualquiera
--        posterior (también uno que empieza más adelante) con comisiona = true;
--     b) vendió este mes con otro rol (COM-2: comisiona con el rol que tenía al vender, rol_al):
--        lo que vendió como preventista o encargado toma las reglas generales, el % del resto y,
--        si actuaba como preventista al vender, el % de preventista (_comision_vendio_con_otro_rol).
--        Por eso el % de preventista se frena sólo en este caso. Cuenta lo que puede comisionar: ni
--        lo cancelado, ni la comanda de un canje, ni el vale blanco (los filtros de _comision_lineas).
--     La ventana es la que una regla todavía puede tocar: desde el 1° del mes en curso, porque los
--     meses anteriores están cerrados (#1320).
--
-- PREMISAS: el md5 de prosrc de las cuatro funciones (los de prod el 17/12, tras la 594). Se
-- parchean por ancla, como la 562: se lee el cuerpo vivo, cada ancla aparece exactamente las veces
-- esperadas y se ejecuta.
--
-- PERMISOS: las cuatro conservan los suyos (CREATE OR REPLACE no los toca). Las dos funciones nuevas
-- son helpers de server: sin EXECUTE para PUBLIC, anon ni authenticated (la llaman las definer).
--
-- Revertir: las cuatro funciones a sus cuerpos de antes (están en el ledger: 562 para
-- actualizar_forma_pago_pago, 560 para las dos de reglas y 421 para actualizar_comisiones_default),
-- DROP FUNCTION public._comision_general_alcanza_a(uuid, bigint) y
-- DROP FUNCTION public._comision_vendio_con_otro_rol(uuid, bigint, boolean).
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
    ('public.actualizar_forma_pago_pago(bigint,text)',                                     '1f38a6931ce2ef3788b1f6c8f8369987'),
    ('public.guardar_comision_regla(bigint,bigint,uuid,text,numeric,date,date,bigint,uuid)', 'f7feabef61bac55296da4ba8624407b6'),
    ('public.desactivar_comision_regla(bigint)',                                           '098efc23c0d9277f15d75e7cd731ad3c'),
    ('public.actualizar_comisiones_default(numeric,numeric)',                              'fb12bfa9b952bdc0f62bcb2fefb030a8')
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

  IF to_regprocedure('public._comision_general_alcanza_a(uuid,bigint)') IS NOT NULL
     OR to_regprocedure('public._comision_vendio_con_otro_rol(uuid,bigint,boolean)') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · ya está aplicada (existen sus helpers)';
  END IF;
  -- Lo que leen los helpers (COM-2, mig 560).
  IF to_regclass('public.perfil_rol_cambios') IS NULL
     OR to_regprocedure('public._rol_al_momento(uuid,timestamptz)') IS NULL THEN
    RAISE EXCEPTION 'mig NNN · falta perfil_rol_cambios o _rol_al_momento (560)';
  END IF;
END
$premisas$;

-- Parche por ancla: cada ancla tiene que aparecer exactamente las veces que se espera.
CREATE OR REPLACE FUNCTION pg_temp.h3_parche(p_def text, p_viejo text, p_nuevo text, p_veces int)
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
-- 2a · Los helpers: ¿una regla general de esta sucursal le llega a las ventas de este admin?
-- -------------------------------------------------------------------------
CREATE FUNCTION public._comision_vendio_con_otro_rol(p_usuario uuid, p_sucursal_id bigint,
                                                     p_como_preventista boolean)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $function$
  -- H3 (#1800, F17). COM-2 (#1551): quien cambió de rol comisiona con el que tenía al vender
  -- (_rol_al_momento sobre vendido_at, o created_at), como en _comision_lineas. Lo que vendió este
  -- mes con un rol que no es admin (preventista, encargado) toma las reglas generales y el % por
  -- defecto aunque hoy sea admin y no tenga ficha. Desde el 1° del mes en curso: lo de antes está
  -- cerrado (#1320). Una regla de la Red (sucursal NULL) toma las ventas de todas las sucursales.
  -- Sólo lo que puede comisionar: un pedido cancelado, la comanda de un canje o un vale blanco
  -- cargado con el rol de antes no traban a nadie. Con p_como_preventista, sólo lo que vendió
  -- actuando como preventista (_actua_como_preventista_al, la regla del % de _comision_lineas).
  SELECT p_usuario IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.perfil_rol_cambios c WHERE c.usuario_id = p_usuario)
     AND EXISTS (
       SELECT 1
         FROM public.pedidos p
        WHERE p.usuario_id = p_usuario
          AND p.fecha >= date_trunc('month', public._tablero_hoy())::date
          AND (p_sucursal_id IS NULL OR p.sucursal_id = p_sucursal_id)
          AND p.estado IS DISTINCT FROM 'cancelado'
          AND COALESCE(p.canal, 'app') <> 'cambio'
          AND p.tipo_factura IS DISTINCT FROM 'VB'
          AND CASE WHEN p_como_preventista
                   THEN public._actua_como_preventista_al(p_usuario, p.sucursal_id,
                                                          COALESCE(p.vendido_at, p.created_at))
                   ELSE public._rol_al_momento(p_usuario, COALESCE(p.vendido_at, p.created_at))
                          IS DISTINCT FROM 'admin'
              END);
$function$;

REVOKE ALL ON FUNCTION public._comision_vendio_con_otro_rol(uuid, bigint, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._comision_vendio_con_otro_rol(uuid, bigint, boolean) TO service_role;

CREATE FUNCTION public._comision_general_alcanza_a(p_usuario uuid, p_sucursal_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $function$
  -- H3 (#1800, F17; decisión del dueño del 17/12). A las ventas de un admin les llega una regla
  -- general (y el % del resto) en dos casos (_comision_lineas):
  -- a) su arreglo vigente el día de la venta comisiona (decisión del 28/11). Una regla todavía toca
  --    desde el 1° del mes en curso (los meses anteriores están cerrados, #1320), así que cuenta el
  --    arreglo vigente ese día y cualquiera posterior. Una regla de la Red (sucursal NULL) le llega
  --    en todas; una de sucursal, si es una de las suyas;
  -- b) vendió este mes con otro rol (COM-2): _comision_vendio_con_otro_rol.
  SELECT p_usuario IS NOT NULL
     AND ((   (p_sucursal_id IS NULL
               OR EXISTS (SELECT 1 FROM public.usuario_sucursales us
                           WHERE us.usuario_id = p_usuario AND us.sucursal_id = p_sucursal_id))
          AND EXISTS (
            SELECT 1
              FROM public.empleados e
             WHERE e.usuario_id = p_usuario
               AND (COALESCE((SELECT a.comisiona
                                FROM public.empleado_arreglos a
                               WHERE a.empleado_id = e.id
                                 AND a.vigente_desde <= date_trunc('month', public._tablero_hoy())::date
                               ORDER BY a.vigente_desde DESC
                               LIMIT 1), false)
                    OR EXISTS (SELECT 1
                                 FROM public.empleado_arreglos a
                                WHERE a.empleado_id = e.id
                                  AND a.vigente_desde > date_trunc('month', public._tablero_hoy())::date
                                  AND a.comisiona))))
          OR public._comision_vendio_con_otro_rol(p_usuario, p_sucursal_id, false));
$function$;

REVOKE ALL ON FUNCTION public._comision_general_alcanza_a(uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._comision_general_alcanza_a(uuid, bigint) TO service_role;

DO $parches$
DECLARE
  v_def text;
BEGIN
  -- -----------------------------------------------------------------------
  -- 1 · F6 · actualizar_forma_pago_pago: la rendición de un encargado o de un admin la corrige un admin
  -- -----------------------------------------------------------------------
  v_def := pg_get_functiondef('public.actualizar_forma_pago_pago(bigint,text)'::regprocedure);
  -- La guarda de la disconformidad (562) se reescribe para leer _rendicion_pagos una sola vez:
  -- bool_or sobre las mismas filas es su EXISTS, y el mismo error sale primero.
  v_def := pg_temp.h3_parche(v_def,
    '  IF NOT es_admin() AND EXISTS (
       SELECT 1
         FROM public._rendicion_pagos(v_sucursal_id, v_pago.fecha, GREATEST(public._tablero_hoy(), v_pago.fecha)) x
         JOIN rendiciones_control rc ON rc.transportista_id = x.t_id AND rc.fecha = x.f
                                    AND rc.sucursal_id = v_sucursal_id AND rc.estado = ''disconformidad''
        WHERE x.pago_id = p_pago_id) THEN
    RAISE EXCEPTION ''Una rendición en disconformidad la corrige un admin'' USING ERRCODE = ''42501'';
  END IF;
',
    '  -- T5 (562) y H3 (#1800, F6): las dos guardas del encargado, con una sola lectura de la rendición
  -- en la que está el cobro hoy.
  IF NOT es_admin() THEN
    DECLARE
      v_h3_disconformidad boolean;
      v_h3_dueno uuid;
    BEGIN
      SELECT COALESCE(bool_or(rc.transportista_id IS NOT NULL), false),
             (array_agg(x.t_id ORDER BY x.congelado DESC))[1]
        INTO v_h3_disconformidad, v_h3_dueno
        FROM public._rendicion_pagos(v_sucursal_id, v_pago.fecha, GREATEST(public._tablero_hoy(), v_pago.fecha)) x
        LEFT JOIN rendiciones_control rc ON rc.transportista_id = x.t_id AND rc.fecha = x.f
                                        AND rc.sucursal_id = v_sucursal_id AND rc.estado = ''disconformidad''
       WHERE x.pago_id = p_pago_id;

      -- T5 (decisión del dueño 29/11): toda corrección de una disconformidad la hace un admin.
      IF v_h3_disconformidad THEN
        RAISE EXCEPTION ''Una rendición en disconformidad la corrige un admin'' USING ERRCODE = ''42501'';
      END IF;

      -- H3 (#1800, F6): la regla de corregir_cobro_rendicion (558, decisión del dueño). La forma de
      -- pago decide el efectivo a entregar: el encargado no la cambia en la rendición de un
      -- encargado ni de un admin, tampoco en la suya (quien no es admin y llega acá es encargado).
      -- Un cobro que no está en ninguna rendición es del dueño que le daría _rendicion_pagos.
      IF v_h3_dueno IS NULL THEN
        SELECT COALESCE(pg.cobrado_por,
                        CASE WHEN pg.de_saldo_a_favor THEN pg.usuario_id
                             ELSE COALESCE(pd.transportista_id, pg.usuario_id) END)
          INTO v_h3_dueno
          FROM pagos pg
          LEFT JOIN pedidos pd ON pd.id = pg.pedido_id
         WHERE pg.id = p_pago_id;
      END IF;
      IF EXISTS (SELECT 1 FROM perfiles pe
                  WHERE pe.id = v_h3_dueno AND pe.rol IN (''encargado'', ''admin'')) THEN
        RAISE EXCEPTION ''La rendición de un encargado o de un admin la corrige un admin'' USING ERRCODE = ''42501'';
      END IF;
    END;
  END IF;
', 1);
  EXECUTE v_def;

  -- -----------------------------------------------------------------------
  -- 2b · F17 · guardar_comision_regla: la regla general nueva y la que se edita
  -- -----------------------------------------------------------------------
  v_def := pg_get_functiondef('public.guardar_comision_regla(bigint,bigint,uuid,text,numeric,date,date,bigint,uuid)'::regprocedure);
  v_def := pg_temp.h3_parche(v_def,
    '  IF p_porcentaje IS NULL OR p_porcentaje < 0 OR p_porcentaje > 100 THEN
    RAISE EXCEPTION ''El porcentaje debe estar entre 0 y 100'';
  END IF;
',
    '  IF p_porcentaje IS NULL OR p_porcentaje < 0 OR p_porcentaje > 100 THEN
    RAISE EXCEPTION ''El porcentaje debe estar entre 0 y 100'';
  END IF;

  -- H3 (#1800, F17; decisión del dueño del 17/12): a un admin cuya ficha comisiona le llegan las
  -- reglas generales. Una regla general que alcanza sus ventas la carga otro admin.
  IF p_preventista_id IS NULL AND public._comision_general_alcanza_a(auth.uid(), p_sucursal_id) THEN
    RAISE EXCEPTION ''Esta regla general alcanza tus ventas: la tiene que cargar otro admin''
      USING ERRCODE = ''42501'';
  END IF;
', 1);
  v_def := pg_temp.h3_parche(v_def,
    'tu regla la tiene que cambiar otro admin''
      USING ERRCODE = ''42501'';
  END IF;
',
    'tu regla la tiene que cambiar otro admin''
      USING ERRCODE = ''42501'';
  END IF;
  -- H3 (#1800, F17): tampoco se cambia la regla general que hoy alcanza sus ventas.
  IF v_r.preventista_id IS NULL AND public._comision_general_alcanza_a(auth.uid(), v_r.sucursal_id) THEN
    RAISE EXCEPTION ''Esta regla general alcanza tus ventas: la tiene que cambiar otro admin''
      USING ERRCODE = ''42501'';
  END IF;
', 1);
  EXECUTE v_def;

  -- -----------------------------------------------------------------------
  -- 2c · F17 · desactivar_comision_regla
  -- -----------------------------------------------------------------------
  v_def := pg_get_functiondef('public.desactivar_comision_regla(bigint)'::regprocedure);
  v_def := pg_temp.h3_parche(v_def,
    '  IF v_r.baja_desde IS NOT NULL THEN
    RETURN;
  END IF;
',
    '  IF v_r.baja_desde IS NOT NULL THEN
    RETURN;
  END IF;
  -- H3 (#1800, F17; decisión del dueño del 17/12): dar de baja una regla general que alcanza sus
  -- ventas también le cambia su %.
  IF v_r.preventista_id IS NULL AND public._comision_general_alcanza_a(auth.uid(), v_r.sucursal_id) THEN
    RAISE EXCEPTION ''Esta regla general alcanza tus ventas: la tiene que dar de baja otro admin''
      USING ERRCODE = ''42501'';
  END IF;
', 1);
  EXECUTE v_def;

  -- -----------------------------------------------------------------------
  -- 2d · F17 · actualizar_comisiones_default: el % del resto
  -- -----------------------------------------------------------------------
  v_def := pg_get_functiondef('public.actualizar_comisiones_default(numeric,numeric)'::regprocedure);
  v_def := pg_temp.h3_parche(v_def,
    '  -- Rige desde el 1° del mes en curso; los meses cerrados conservan el suyo.
',
    '  -- H3 (#1800, F17; decisión del dueño del 17/12): el % que le toca a las ventas de este admin lo
  -- cambia otro admin. El del resto le toca si su ficha comisiona o si vendió este mes con otro rol;
  -- el de preventista, sólo si este mes vendió actuando como preventista (COM-2: como admin o como
  -- encargado no le llega). Sin
  -- vigencia, los de _comision_lineas: 2 y 0.
  IF public._comision_general_alcanza_a(auth.uid(), v_sucursal)
     AND p_pct_otros IS DISTINCT FROM COALESCE((SELECT cv.pct_otros
                                                  FROM public.comision_pct_vigencias cv
                                                 WHERE cv.sucursal_id = v_sucursal AND cv.vigente_desde <= v_mes
                                                 ORDER BY cv.vigente_desde DESC
                                                 LIMIT 1), 0) THEN
    RAISE EXCEPTION ''Tus ventas cobran el porcentaje del resto: lo tiene que cambiar otro admin''
      USING ERRCODE = ''42501'';
  END IF;
  IF public._comision_vendio_con_otro_rol(auth.uid(), v_sucursal, true)
     AND p_pct_preventista IS DISTINCT FROM COALESCE((SELECT cv.pct_preventista
                                                        FROM public.comision_pct_vigencias cv
                                                       WHERE cv.sucursal_id = v_sucursal AND cv.vigente_desde <= v_mes
                                                       ORDER BY cv.vigente_desde DESC
                                                       LIMIT 1), 2) THEN
    RAISE EXCEPTION ''Este mes vendiste como preventista: ese porcentaje lo tiene que cambiar otro admin''
      USING ERRCODE = ''42501'';
  END IF;

  -- Rige desde el 1° del mes en curso; los meses cerrados conservan el suyo.
', 1);
  EXECUTE v_def;
END
$parches$;

DO $pos$
DECLARE
  r record;
BEGIN
  -- Cada función tocada: su search_path termina en pg_temp, y nada para anon.
  FOR r IN SELECT p.oid, p.oid::regprocedure::text AS firma, p.proconfig
             FROM pg_proc p
            WHERE p.oid IN (
              'public.actualizar_forma_pago_pago(bigint,text)'::regprocedure,
              'public.guardar_comision_regla(bigint,bigint,uuid,text,numeric,date,date,bigint,uuid)'::regprocedure,
              'public.desactivar_comision_regla(bigint)'::regprocedure,
              'public.actualizar_comisiones_default(numeric,numeric)'::regprocedure,
              'public._comision_general_alcanza_a(uuid,bigint)'::regprocedure,
              'public._comision_vendio_con_otro_rol(uuid,bigint,boolean)'::regprocedure)
  LOOP
    IF NOT EXISTS (SELECT 1 FROM unnest(r.proconfig) c WHERE c ~ '^search_path=.*pg_temp$') THEN
      RAISE EXCEPTION 'mig NNN · % no termina su search_path en pg_temp (%)', r.firma, r.proconfig;
    END IF;
    IF has_function_privilege('anon', r.oid, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig NNN · % quedó con EXECUTE para anon', r.firma;
    END IF;
  END LOOP;

  -- Lo que llama el front sigue para authenticated; los helpers, no.
  FOR r IN SELECT * FROM (VALUES
    ('public.actualizar_forma_pago_pago(bigint,text)', true),
    ('public.guardar_comision_regla(bigint,bigint,uuid,text,numeric,date,date,bigint,uuid)', true),
    ('public.desactivar_comision_regla(bigint)', true),
    ('public.actualizar_comisiones_default(numeric,numeric)', true),
    ('public._comision_general_alcanza_a(uuid,bigint)', false),
    ('public._comision_vendio_con_otro_rol(uuid,bigint,boolean)', false)
  ) AS t(f, auth) LOOP
    IF has_function_privilege('authenticated', r.f::regprocedure, 'EXECUTE') IS DISTINCT FROM r.auth THEN
      RAISE EXCEPTION 'mig NNN · EXECUTE de authenticated sobre % no es %', r.f, r.auth;
    END IF;
  END LOOP;

  -- Los parches quedaron, y actualizar_forma_pago_pago lee _rendicion_pagos una sola vez.
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.actualizar_forma_pago_pago(bigint,text)'::regprocedure)
       !~ 'Una rendición en disconformidad la corrige un admin.*La rendición de un encargado o de un admin la corrige un admin'
     OR (SELECT (length(prosrc) - length(replace(prosrc, '_rendicion_pagos(', ''))) / length('_rendicion_pagos(')
           FROM pg_proc WHERE oid = 'public.actualizar_forma_pago_pago(bigint,text)'::regprocedure) <> 1
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.guardar_comision_regla(bigint,bigint,uuid,text,numeric,date,date,bigint,uuid)'::regprocedure)
       !~ 'alcanza tus ventas: la tiene que cargar otro admin.*tu regla la tiene que cambiar otro admin.*alcanza tus ventas: la tiene que cambiar otro admin'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.desactivar_comision_regla(bigint)'::regprocedure)
       !~ 'alcanza tus ventas: la tiene que dar de baja otro admin'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.actualizar_comisiones_default(numeric,numeric)'::regprocedure)
       !~ '_comision_general_alcanza_a.*_comision_vendio_con_otro_rol' THEN
    RAISE EXCEPTION 'mig NNN · un parche no quedó';
  END IF;

  -- La lista de SEG-A no encuentra nada de esta migración.
  IF EXISTS (SELECT 1 FROM public.auditoria_definer_sin_rol() a
              WHERE a.firma IN ('actualizar_forma_pago_pago(bigint,text)',
                                'guardar_comision_regla(bigint,bigint,uuid,text,numeric,date,date,bigint,uuid)',
                                'desactivar_comision_regla(bigint)',
                                'actualizar_comisiones_default(numeric,numeric)')) THEN
    RAISE EXCEPTION 'mig NNN · auditoria_definer_sin_rol encuentra una función de esta migración';
  END IF;
END
$pos$;

COMMIT;
