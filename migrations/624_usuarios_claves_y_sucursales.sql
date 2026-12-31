-- =========================================================================
-- 624 · CLAVE PROVISORIA, ALTA DESDE LA APP Y CAMBIO DE SUCURSALES (sobre la del historial)
--
-- Se aplica en LF, DESPUÉS de 622_historial_y_rastro. Ensayo: scripts/test-usuarios-claves-y-sucursales.sql.
--
-- Decisiones del dueño (29/12): un admin le pone una clave provisoria a cualquiera de los suyos menos a otro
-- admin; un admin da de alta usuarios de su sucursal desde la app, menos administradores.
--
-- 1 · perfiles.clave_provisoria: con una provisoria sin cambiar no se ve ni se hace nada. Lo deciden
--     los helpers de rol, current_sucursal_id() y las doce funciones que leen el perfil de quien llama sin pasar
--     por ellos. Miran también que la sesión siga abierta (_sesion_abierta): el pase de un teléfono al que se le
--     cerró vale una hora más, y con esto deja de servir.
--     La marca la pone y la saca trg_auth_users_clave, cuando la clave cambia de verdad.
-- 2 · clave_provisoria_preparar / _confirmar / _deshacer y alta_usuario_preparar / _confirmar / _deshacer: sólo
--     del server (las llaman las edge functions clave-provisoria y alta-usuario). Lo pedido espera en
--     claves_en_curso y altas_en_curso, dos y cinco minutos.
--     El alta va así porque GoTrue inserta el usuario ANTES de guardarle app_metadata: cuando nace, el rol y la
--     sucursal todavía no están (medido con la v2.180.0). handle_new_user() los toma de altas_en_curso.
-- 3 · cambiar_sucursales_usuario(): deja a alguien en las sucursales que se le marcan, en un paso, y dice qué
--     suelta. La ficha la usa por guardar_usuario(), con el perfil y el permiso extra en la misma transacción.
-- 4 · El nombre de quien vendió o repartió en una sucursal se sigue leyendo ahí aunque ya no trabaje en ella.
--
-- ORDEN: esta base, las dos funciones, la app. La app publicada sigue igual con esta base: nadie tiene una
-- provisoria hasta que un admin la pone, y eso sólo lo hace la app nueva.
--
-- LOCKS: ALTER TABLE perfiles (ACCESS EXCLUSIVE, breve: el default no reescribe), CREATE TRIGGER en auth.users y
-- ALTER POLICY en pedidos, pedido_items, pagos, recorridos, promociones y salvedades: fuera del horario de trabajo.
-- Con lock_timeout de 5 s: si no los consigue, no se aplica nada.
--
-- Revertir: scripts/revertir-usuarios-claves.sql, con la app anterior ya publicada.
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

-- ---------------------------------------------------------------------------
-- 1 · La clave provisoria.
-- ---------------------------------------------------------------------------
ALTER TABLE public.perfiles ADD COLUMN clave_provisoria boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.perfiles.clave_provisoria IS
  'Entró con una clave que le puso otro y todavía no eligió la suya: no ve ni hace nada (lo miran los helpers de rol). La mueve sólo trg_auth_users_clave.';
GRANT SELECT (id, nombre, rol, activo, created_at, zona, clave_provisoria) ON public.perfiles TO authenticated;
-- El UPDATE era de tabla entera, y la columna nueva nacía escribible. Quedan las cuatro que escribe la app
-- (guardar_usuario corre como quien llama, y el interruptor de activo).
REVOKE UPDATE ON public.perfiles FROM authenticated;
GRANT UPDATE (nombre, rol, activo, zona) ON public.perfiles TO authenticated;

CREATE TABLE public.claves_en_curso (
  usuario_id uuid PRIMARY KEY REFERENCES public.perfiles(id) ON DELETE CASCADE,
  admin_id   uuid NOT NULL REFERENCES public.perfiles(id) ON DELETE CASCADE,
  vence      timestamptz NOT NULL
);
COMMENT ON TABLE public.claves_en_curso IS 'Sólo de server: la provisoria que un admin está poniendo ahora. La consume trg_auth_users_clave.';
CREATE TABLE public.altas_en_curso (
  email       text PRIMARY KEY,
  nombre      text NOT NULL,
  rol         text NOT NULL CHECK (rol IN ('encargado', 'preventista', 'transportista', 'deposito')),
  sucursal_id bigint NOT NULL REFERENCES public.sucursales(id) ON DELETE CASCADE,
  admin_id    uuid NOT NULL REFERENCES public.perfiles(id) ON DELETE CASCADE,
  vence       timestamptz NOT NULL,
  usuario_id  uuid
);
COMMENT ON TABLE public.altas_en_curso IS 'Sólo de server: el alta que un admin está haciendo ahora. handle_new_user() la usa cuando nace ese correo y anota quién nació (usuario_id).';
ALTER TABLE public.claves_en_curso ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.altas_en_curso ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.claves_en_curso, public.altas_en_curso FROM PUBLIC, anon, authenticated;

-- La sesión de quien llama sigue abierta. Sin session_id (el server, un ensayo) no hay sesión que mirar.
-- Sin SET ni SECURITY DEFINER a propósito: se llama por renglón, y el SET solo duplicaba el costo de cada helper.
-- Corre adentro de funciones de postgres, y nadie más la puede llamar.
CREATE FUNCTION public._sesion_abierta()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v_sesion text := NULLIF(current_setting('request.jwt.claims', true), '')::jsonb->>'session_id';
BEGIN
  IF v_sesion IS NULL THEN
    RETURN true;
  END IF;
  RETURN EXISTS (SELECT 1 FROM auth.sessions s WHERE s.id = v_sesion::uuid);
END
$function$;
REVOKE ALL ON FUNCTION public._sesion_abierta() FROM PUBLIC, anon, authenticated;

-- Lo mismo para la app: con la sesión cerrada en otro equipo, las listas vuelven vacías sin ningún error. La app la
-- pregunta al volver a la pantalla, y si da false manda al ingreso. Sólo habla de la sesión de quien llama.
CREATE FUNCTION public.mi_sesion_abierta()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
  SELECT public._sesion_abierta();
$function$;
REVOKE ALL ON FUNCTION public.mi_sesion_abierta() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mi_sesion_abierta() TO authenticated;

-- Quien llama puede operar: está activo, no tiene una provisoria sin cambiar y su sesión sigue abierta. Va en cada
-- función que lee el perfil de quien llama. Se cambia el texto vivo y no se reescribe cada una: son de varias
-- áreas, y copiarlas acá pisaría lo que otra migración les haya cambiado. Si el pedazo no está exactamente una
-- vez, no se aplica nada.
DO $puede$
DECLARE
  r record;
  v_def text;
  v_veces integer;
  v_md5 text;
  v_sega text := pg_get_functiondef('public.auditoria_definer_sin_rol()'::regprocedure);
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('es_admin()',             'rol = ''admin'' AND COALESCE(activo, true)', ''),
      ('es_encargado_o_admin()', 'rol IN (''admin'', ''encargado'') AND COALESCE(activo, true)', ''),
      ('es_preventista()',       'WHERE id = auth.uid() AND COALESCE(activo, true)', ''),
      ('es_transportista()',     'WHERE id = auth.uid() AND COALESCE(activo, true)', ''),
      ('current_sucursal_id()',  'WHERE id = auth.uid() AND COALESCE(activo, true)', ''),
      ('cambiar_sucursal(bigint)',         'WHERE id = auth.uid() AND COALESCE(activo, true)', ''),
      ('generar_codigo_vinculacion_bot()', 'WHERE id = auth.uid() AND COALESCE(activo, true)', ''),
      ('_tablero_sucursales(bigint)',      'WHERE id = auth.uid() AND COALESCE(activo, true)', ''),
      ('reporte_stock_red(bigint)',        'WHERE id = auth.uid() AND COALESCE(activo, true)', ''),
      ('asegurar_cargo_concepto(text,integer,text,boolean,boolean,text,bigint)', 'WHERE id = auth.uid() AND rol IN (''encargado'', ''deposito'') AND COALESCE(activo, true)', ''),
      ('control_rendicion_cerrado(uuid,bigint,date)', 'WHERE pe.id = auth.uid() AND COALESCE(pe.activo, true)', 'pe.'),
      ('ultima_fecha_caja_cerrada(bigint,uuid)',      'WHERE pe.id = auth.uid() AND COALESCE(pe.activo, true)', 'pe.'),
      ('rendicion_dia_cerrada(date,bigint,uuid)',     'WHERE pe.id = auth.uid() AND COALESCE(pe.activo, true)', 'pe.'),
      ('_dias_atras_fecha_pedido(bigint)',            'WHERE pf.id = auth.uid() AND COALESCE(pf.activo, true)', 'pf.'),
      ('informar_cola_telefono(uuid,jsonb)',          'WHERE p.id = v_uid AND COALESCE(p.activo, true)', 'p.'),
      ('bot_admin_listar_config_digest()',                                       'FROM perfiles WHERE id = auth.uid()', ''),
      ('bot_admin_guardar_config_digest(uuid,boolean,integer,integer[],text[])', 'FROM perfiles WHERE id = auth.uid()', ''),
      ('bot_admin_guardar_aviso_atrasados(uuid,boolean,integer,integer[])',      'FROM perfiles WHERE id = auth.uid()', '')
    ) AS t(firma, pedazo, alias) LOOP
    v_def := pg_get_functiondef(('public.' || r.firma)::regprocedure);
    v_veces := (length(v_def) - length(replace(v_def, r.pedazo, ''))) / length(r.pedazo);
    IF v_veces <> 1 THEN
      RAISE EXCEPTION '% cambió: el pedazo «%» está % veces', r.firma, r.pedazo, v_veces;
    END IF;
    SELECT md5(p.prosrc) INTO v_md5 FROM pg_proc p WHERE p.oid = ('public.' || r.firma)::regprocedure;
    EXECUTE replace(v_def, r.pedazo, r.pedazo || ' AND NOT ' || r.alias || 'clave_provisoria AND public._sesion_abierta()');
    -- SEG-A exime a algunas por el md5 de su cuerpo. La que ya estaba eximida con el cuerpo de recién sigue
    -- eximida: lo único que cambió es que ahora pide más. Una que ya no coincidía queda en rojo.
    v_sega := replace(v_sega, v_md5, (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = ('public.' || r.firma)::regprocedure));
  END LOOP;
  EXECUTE v_sega;
END
$puede$;

-- La lista de Pedidos preguntaba el rol y la sucursal por renglón (siete veces cada pedido en su cuenta exacta), y
-- lo de arriba lo encarecía. Con (SELECT f()) se pregunta una vez por consulta. Las expresiones son las mismas: las
-- cuatro funciones no reciben nada y dan lo mismo en toda la consulta.
DO $una_vez$
DECLARE
  c_antes constant text := $q$'((es_encargado_o_admin() OR (usuario_id = auth.uid()) OR ((transportista_id = auth.uid()) AND ((tipo_factura)::text IS DISTINCT FROM ''VB''::text))) AND (sucursal_id = current_sucursal_id()))'$q$;
  c_ahora constant text := $q$'((( SELECT es_encargado_o_admin() AS es_encargado_o_admin) OR (usuario_id = ( SELECT auth.uid() AS uid)) OR ((transportista_id = ( SELECT auth.uid() AS uid)) AND ((tipo_factura)::text IS DISTINCT FROM ''VB''::text))) AND (sucursal_id = ( SELECT current_sucursal_id() AS current_sucursal_id)))'$q$;
  r record;
  v_nueva text;
BEGIN
  FOR r IN SELECT tablename, policyname, qual FROM pg_policies
            WHERE schemaname = 'public' AND cmd = 'SELECT'
              AND policyname IN ('mt_pedidos_select', 'mt_pedido_items_select', 'mt_pagos_select', 'mt_salvedades_items_select',
                                 'mt_recorridos_select', 'mt_recorrido_pedidos_select', 'mt_promociones_select') LOOP
    v_nueva := regexp_replace(r.qual, '\( SELECT ((?:current_sucursal_id|es_encargado_o_admin|es_preventista|es_transportista|auth\.uid)\(\)) AS \w+\)', '\1', 'g');
    v_nueva := regexp_replace(v_nueva, '((?:current_sucursal_id|es_encargado_o_admin|es_preventista|es_transportista|auth\.uid)\(\))', '(SELECT \1)', 'g');
    EXECUTE format('ALTER POLICY %I ON public.%I USING (%s)', r.policyname, r.tablename, v_nueva);
  END LOOP;
  -- SEG-B compara mt_pedidos_select con un texto fijo: el nuevo es el mismo criterio con los (SELECT f()).
  v_nueva := pg_get_functiondef('public.auditoria_predicado_pedidos(text,integer)'::regprocedure);
  -- Ya lo espera si esto se aplicó, se volvió atrás y se aplica de nuevo: la vuelta atrás deja estas policies.
  IF position(c_ahora in v_nueva) = 0 THEN
    IF position(c_antes in v_nueva) = 0 THEN
      RAISE EXCEPTION 'auditoria_predicado_pedidos ya no espera el texto de la 332';
    END IF;
    EXECUTE replace(v_nueva, c_antes, c_ahora);
  END IF;
END
$una_vez$;

-- Los avisos propios y el código de Telegram pendiente se leían con sólo ser de uno: también piden poder operar
-- (current_sucursal_id() da NULL a un desactivado, con una provisoria o con la sesión cerrada).
ALTER POLICY notif_select ON public.notificaciones
  USING (usuario_id = (SELECT auth.uid()) AND (SELECT public.current_sucursal_id()) IS NOT NULL);
ALTER POLICY codigos_self_read ON public.bot_codigos_vinculacion
  USING (perfil_id = (SELECT auth.uid()) AND usado_at IS NULL AND (SELECT public.current_sucursal_id()) IS NOT NULL);

-- Lo que sigue en esta transacción corre a nombre de p_usuario y parado en p_sucursal: así valen los mismos
-- helpers de permisos y el registro dice quién fue. Devuelve lo que había, para volver a ponerlo.
CREATE FUNCTION public._actuar_como(p_usuario uuid, p_sucursal bigint DEFAULT NULL)
 RETURNS text[]
 LANGUAGE plpgsql
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_antes text[] := ARRAY[current_setting('request.jwt.claims', true), current_setting('request.jwt.claim.sub', true),
                          current_setting('request.headers', true)];
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', p_usuario, 'role', 'authenticated')::text, true),
          set_config('request.jwt.claim.sub', COALESCE(p_usuario::text, ''), true),
          set_config('request.headers', json_build_object('x-sucursal-id', p_sucursal::text)::text, true);
  RETURN v_antes;
END
$function$;
CREATE FUNCTION public._volver_a_ser(p_antes text[])
 RETURNS void
 LANGUAGE sql
 SET search_path = public, pg_temp
AS $function$
  SELECT set_config('request.jwt.claims', COALESCE(p_antes[1], ''), true),
         set_config('request.jwt.claim.sub', COALESCE(p_antes[2], ''), true),
         set_config('request.headers', COALESCE(p_antes[3], ''), true);
$function$;
REVOKE ALL ON FUNCTION public._actuar_como(uuid, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._volver_a_ser(text[]) FROM PUBLIC, anon, authenticated;

-- Pone o saca la marca y lo anota a nombre de p_autor, en la sucursal de la persona. Nunca la clave.
CREATE FUNCTION public._clave_anotar(p_usuario uuid, p_autor uuid, p_provisoria boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_suc   bigint := (SELECT us.sucursal_id FROM usuario_sucursales us WHERE us.usuario_id = p_usuario ORDER BY us.es_default DESC, us.sucursal_id LIMIT 1);
  v_antes text[] := public._actuar_como(p_autor, v_suc);
BEGIN
  -- El UPDATE deja su propia fila (audit_perfiles).
  UPDATE perfiles SET clave_provisoria = p_provisoria WHERE id = p_usuario AND clave_provisoria IS DISTINCT FROM p_provisoria;
  IF NOT FOUND THEN
    INSERT INTO audit_logs (tabla, registro_id, accion, new_data, campos_modificados, usuario_id, usuario_email, usuario_rol, sucursal_id)
    SELECT 'perfiles', p_usuario::text, 'UPDATE',
           CASE WHEN p_provisoria THEN '{"clave_provisoria": true}'::jsonb
                -- La base no distingue a la persona del panel de Supabase.
                ELSE '{"clave": "Cambiada (por la persona o desde el panel)"}'::jsonb END,
           ARRAY[CASE WHEN p_provisoria THEN 'clave_provisoria' ELSE 'clave' END],
           p_autor, a.email, a.rol, v_suc
      FROM perfiles a WHERE a.id = p_autor;
  END IF;
  -- Un código para vincular el bot pedido con la clave anterior ya no sirve.
  UPDATE bot_codigos_vinculacion SET usado_at = now() WHERE perfil_id = p_usuario AND usado_at IS NULL;
  PERFORM public._volver_a_ser(v_antes);
END
$function$;
REVOKE ALL ON FUNCTION public._clave_anotar(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;

-- La clave cambió. Si un admin la estaba poniendo, queda provisoria; si no, la eligió la persona.
CREATE FUNCTION public.auth_users_clave_cambiada()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_admin uuid;
BEGIN
  DELETE FROM claves_en_curso c WHERE c.usuario_id = NEW.id AND c.vence > now() RETURNING c.admin_id INTO v_admin;
  PERFORM public._clave_anotar(NEW.id, COALESCE(v_admin, NEW.id), v_admin IS NOT NULL);
  RETURN NULL;
END
$function$;
REVOKE ALL ON FUNCTION public.auth_users_clave_cambiada() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER trg_auth_users_clave AFTER UPDATE OF encrypted_password ON auth.users
  FOR EACH ROW WHEN (OLD.encrypted_password IS DISTINCT FROM NEW.encrypted_password)
  EXECUTE FUNCTION public.auth_users_clave_cambiada();

-- Las dos que siguen deciden con los helpers de siempre, a nombre del admin que la edge function ya identificó.
CREATE FUNCTION public.clave_provisoria_preparar(p_admin uuid, p_usuario uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_rol    text;
  v_activo boolean;
BEGIN
  PERFORM public._actuar_como(p_admin);
  IF p_admin = p_usuario THEN
    RAISE EXCEPTION 'La tuya se cambia desde tu menú, con «Cambiar mi clave».' USING ERRCODE = '42501';
  END IF;
  SELECT p.rol, COALESCE(p.activo, true) INTO v_rol, v_activo FROM perfiles p WHERE p.id = p_usuario FOR NO KEY UPDATE;
  IF p_admin IS NULL OR v_rol IS NULL OR NOT public.admin_abarca_sucursales_de(p_usuario) THEN
    RAISE EXCEPTION 'No podés cambiarle la clave a este usuario: no es de tus sucursales, o también trabaja en otras.' USING ERRCODE = '42501';
  END IF;
  IF v_rol = 'admin' THEN
    RAISE EXCEPTION 'A otro administrador no se le puede poner una clave.' USING ERRCODE = '42501';
  END IF;
  -- Ni bajándolo de rol un rato: se le ponía la clave, se lo volvía a subir y se entraba como él.
  IF EXISTS (SELECT 1 FROM audit_logs a WHERE a.tabla = 'perfiles' AND a.registro_id = p_usuario::text
                AND a.created_at > now() - interval '7 days' AND a.old_data->>'rol' = 'admin') THEN
    RAISE EXCEPTION 'Fue administrador en los últimos 7 días: todavía no se le puede poner una clave.' USING ERRCODE = '42501';
  END IF;
  IF NOT v_activo THEN
    RAISE EXCEPTION 'Ese usuario está desactivado: activalo antes.' USING ERRCODE = '22023';
  END IF;
  INSERT INTO claves_en_curso (usuario_id, admin_id, vence) VALUES (p_usuario, p_admin, now() + interval '2 minutes')
  ON CONFLICT (usuario_id) DO UPDATE SET admin_id = EXCLUDED.admin_id, vence = EXCLUDED.vence;
END
$function$;

-- Después de ponerla. Si otro cambio de clave se coló en el medio y se llevó la marca, acá se pone: nadie pudo
-- entrar con la provisoria todavía, porque recién ahora se la va a mostrar.
CREATE FUNCTION public.clave_provisoria_confirmar(p_admin uuid, p_usuario uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
BEGIN
  DELETE FROM claves_en_curso WHERE usuario_id = p_usuario;
  IF EXISTS (SELECT 1 FROM perfiles WHERE id = p_usuario AND NOT clave_provisoria) THEN
    PERFORM public._clave_anotar(p_usuario, p_admin, true);
  END IF;
END
$function$;

-- Si no se llegó a poner. Si la clave sí cambió, la marca ya se consumió y esto no toca nada.
CREATE FUNCTION public.clave_provisoria_deshacer(p_admin uuid, p_usuario uuid)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
  DELETE FROM claves_en_curso WHERE usuario_id = p_usuario AND admin_id = p_admin;
$function$;

-- ---------------------------------------------------------------------------
-- 2 · El alta desde la app.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.alta_usuario_preparar(p_admin uuid, p_email text, p_nombre text, p_rol text, p_sucursal bigint)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_email  text := lower(btrim(p_email));
  v_nombre text := btrim(p_nombre);
BEGIN
  -- Parado en la sucursal que pide: current_sucursal_id() da NULL si no es suya.
  PERFORM public._actuar_como(p_admin, p_sucursal);
  IF p_admin IS NULL OR p_sucursal IS NULL OR NOT public.es_admin() OR public.current_sucursal_id() IS DISTINCT FROM p_sucursal THEN
    RAISE EXCEPTION 'Sólo un administrador de esa sucursal puede dar de alta a alguien en ella.' USING ERRCODE = '42501';
  END IF;
  IF p_rol = 'admin' THEN
    RAISE EXCEPTION 'Un administrador no se crea desde acá: dalo de alta con otro rol y después cambiáselo.' USING ERRCODE = '42501';
  END IF;
  IF p_rol IS NULL OR p_rol NOT IN ('encargado', 'preventista', 'transportista', 'deposito') THEN
    RAISE EXCEPTION 'Elegí el rol.' USING ERRCODE = '22023';
  END IF;
  IF COALESCE(length(v_nombre), 0) NOT BETWEEN 2 AND 100 THEN
    RAISE EXCEPTION 'Escribí el nombre.' USING ERRCODE = '22023';
  END IF;
  IF v_email IS NULL OR length(v_email) > 254 OR v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN
    RAISE EXCEPTION 'Ese correo no es válido.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM sucursales s WHERE s.id = p_sucursal AND s.activa) THEN
    RAISE EXCEPTION 'Esa sucursal está cerrada.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM auth.users u WHERE lower(u.email) = v_email) THEN
    RAISE EXCEPTION 'Ya hay un usuario con ese correo.' USING ERRCODE = '22023';
  END IF;
  DELETE FROM altas_en_curso WHERE vence <= now();
  INSERT INTO altas_en_curso (email, nombre, rol, sucursal_id, admin_id, vence)
  VALUES (v_email, v_nombre, p_rol, p_sucursal, p_admin, now() + interval '5 minutes')
  ON CONFLICT (email) DO UPDATE
    SET nombre = EXCLUDED.nombre, rol = EXCLUDED.rol, sucursal_id = EXCLUDED.sucursal_id, vence = EXCLUDED.vence,
        usuario_id = NULL
    -- La que ya nació no se pisa, salvo que ese usuario se haya borrado (el alta que no se pudo confirmar).
    WHERE altas_en_curso.admin_id = p_admin
      AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = altas_en_curso.usuario_id);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Otra persona está dando de alta ese correo ahora.' USING ERRCODE = '22023';
  END IF;
END
$function$;

-- Si el que nació es el del alta. false: nació sin ella (venció en el medio), con el rol y la sucursal del panel.
CREATE FUNCTION public.alta_usuario_confirmar(p_admin uuid, p_email text, p_usuario uuid)
 RETURNS boolean
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
  WITH d AS (DELETE FROM altas_en_curso WHERE email = lower(btrim(p_email)) AND admin_id = p_admin AND usuario_id = p_usuario RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM d);
$function$;

CREATE FUNCTION public.alta_usuario_deshacer(p_admin uuid, p_email text)
 RETURNS void
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
  -- La que ya nació es de otro pedido, que todavía la tiene que confirmar (dos toques seguidos).
  DELETE FROM altas_en_curso a WHERE a.email = lower(btrim(p_email)) AND a.admin_id = p_admin
     AND NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = a.usuario_id);
$function$;

REVOKE ALL ON FUNCTION public.clave_provisoria_preparar(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.clave_provisoria_confirmar(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.clave_provisoria_deshacer(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.alta_usuario_preparar(uuid, text, text, text, bigint) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.alta_usuario_confirmar(uuid, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.alta_usuario_deshacer(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.clave_provisoria_preparar(uuid, uuid), public.clave_provisoria_confirmar(uuid, uuid),
  public.clave_provisoria_deshacer(uuid, uuid), public.alta_usuario_preparar(uuid, text, text, text, bigint),
  public.alta_usuario_confirmar(uuid, text, uuid), public.alta_usuario_deshacer(uuid, text) TO service_role;

-- La de la 531 con el alta desde la app adelante. Lo demás, igual.
CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  -- Rol y sucursal: SÓLO de raw_app_meta_data (#1243). raw_user_meta_data lo
  -- escribe el propio usuario al registrarse.
  v_rol           TEXT := NULLIF(NEW.raw_app_meta_data->>'rol', '');
  v_meta_sucursal TEXT := NULLIF(NEW.raw_app_meta_data->>'sucursal_id', '');
  v_sucursal_id   BIGINT;
  v_alta          altas_en_curso%ROWTYPE;
  v_antes         text[];
BEGIN
  -- El alta que un admin está haciendo desde la app para este correo: nace en su sucursal, con su rol y con una
  -- clave provisoria, y el registro dice quién lo dio de alta.
  UPDATE public.altas_en_curso a SET usuario_id = NEW.id
   WHERE a.email = lower(NEW.email) AND a.vence > now() AND a.usuario_id IS NULL
  RETURNING a.* INTO v_alta;
  IF v_alta.email IS NOT NULL THEN
    v_antes := public._actuar_como(v_alta.admin_id, v_alta.sucursal_id);
    INSERT INTO public.perfiles (id, email, nombre, rol, activo, clave_provisoria)
    VALUES (NEW.id, NEW.email, v_alta.nombre, v_alta.rol, true, true);
    INSERT INTO public.usuario_sucursales (usuario_id, sucursal_id, es_default)
    VALUES (NEW.id, v_alta.sucursal_id, true);
    PERFORM public._volver_a_ser(v_antes);
    RETURN NEW;
  END IF;

  IF v_rol IS NOT NULL
     AND v_rol NOT IN ('admin', 'preventista', 'transportista', 'deposito', 'encargado') THEN
    RAISE EXCEPTION 'Alta de usuario: app_metadata.rol = % no es un rol de la app', v_rol;
  END IF;

  IF v_meta_sucursal IS NOT NULL THEN
    BEGIN
      v_sucursal_id := v_meta_sucursal::BIGINT;
    EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
      v_sucursal_id := NULL;
    END;
    IF v_sucursal_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.sucursales WHERE id = v_sucursal_id) THEN
      RAISE EXCEPTION 'Alta de usuario: app_metadata.sucursal_id = % no es una sucursal', v_meta_sucursal;
    END IF;
  ELSE
    -- 1596-b5 (decisión del dueño, D39): sin sucursal en app_metadata (el alta del
    -- panel), la primera sucursal activa; ninguna sucursal fija. Sin ninguna activa
    -- no hay alta: nadie queda sin sucursal.
    SELECT s.id INTO v_sucursal_id FROM public.sucursales s WHERE s.activa ORDER BY s.id LIMIT 1;
    IF v_sucursal_id IS NULL THEN
      RAISE EXCEPTION 'Alta de usuario: no hay ninguna sucursal activa a la que asignarlo';
    END IF;
  END IF;

  INSERT INTO public.perfiles (id, email, nombre, rol, activo)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'nombre', split_part(NEW.email, '@', 1)),
    COALESCE(v_rol, 'preventista'),
    true
  )
  ON CONFLICT (id) DO NOTHING;

  -- Sin rol: es perfiles.rol en toda sucursal (486, #1519; la columna se fue en #1525).
  INSERT INTO public.usuario_sucursales (usuario_id, sucursal_id, es_default)
  VALUES (NEW.id, v_sucursal_id, true)
  ON CONFLICT (usuario_id, sucursal_id) DO NOTHING;

  RETURN NEW;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 3 · Las sucursales de una persona, en un paso.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.cambiar_sucursales_usuario(
  p_usuario_id uuid, p_sucursales bigint[], p_default bigint DEFAULT NULL, p_simular boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_quedan bigint[] := ARRAY(SELECT DISTINCT x FROM unnest(p_sucursales) x WHERE x IS NOT NULL ORDER BY x);
  v_deja   bigint[];
  v_abre   bigint;
  v_suelta jsonb;
BEGIN
  IF NOT (p_usuario_id IS DISTINCT FROM auth.uid()) THEN
    RAISE EXCEPTION 'No podés cambiar tus propias sucursales: las cambia otro administrador.' USING ERRCODE = '42501';
  END IF;
  -- Con la persona tomada: dos admins a la vez van de a uno.
  PERFORM 1 FROM perfiles p WHERE p.id = p_usuario_id FOR NO KEY UPDATE;
  IF NOT public.es_admin() OR NOT public.admin_abarca_sucursales_de(p_usuario_id) THEN
    RAISE EXCEPTION 'Ese usuario no es de tus sucursales, o también trabaja en otras: lo cambia un admin de todas ellas.' USING ERRCODE = '42501';
  END IF;
  IF cardinality(v_quedan) = 0 THEN
    RAISE EXCEPTION 'Dejale al menos una sucursal.' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_quedan) x
              WHERE NOT EXISTS (SELECT 1 FROM usuario_sucursales us WHERE us.usuario_id = auth.uid() AND us.sucursal_id = x)) THEN
    RAISE EXCEPTION 'Sólo podés darle sucursales en las que también estás vos.' USING ERRCODE = '42501';
  END IF;
  -- Una cerrada no se suma; la que ya tenía se puede dejar.
  IF EXISTS (SELECT 1 FROM sucursales s WHERE s.id = ANY (v_quedan) AND s.activa IS NOT TRUE
                AND NOT EXISTS (SELECT 1 FROM usuario_sucursales us WHERE us.usuario_id = p_usuario_id AND us.sucursal_id = s.id)) THEN
    RAISE EXCEPTION 'Esa sucursal está cerrada.' USING ERRCODE = '22023';
  END IF;
  IF p_default IS NOT NULL AND NOT (p_default = ANY (v_quedan)) THEN
    RAISE EXCEPTION 'La sucursal con la que abre tiene que ser una de las suyas.' USING ERRCODE = '22023';
  END IF;

  v_deja := ARRAY(SELECT us.sucursal_id FROM usuario_sucursales us
                   WHERE us.usuario_id = p_usuario_id AND NOT (us.sucursal_id = ANY (v_quedan)) ORDER BY 1);
  IF EXISTS (SELECT 1 FROM pedidos pe WHERE pe.transportista_id = p_usuario_id AND pe.estado = 'asignado' AND pe.sucursal_id = ANY (v_deja)) THEN
    RAISE EXCEPTION 'Tiene entregas sin terminar en la sucursal que deja: terminalas o pasáselas a otro antes.' USING ERRCODE = 'P0001';
  END IF;

  v_suelta := jsonb_build_object(
    'zonas', (SELECT COALESCE(jsonb_agg(z.nombre ORDER BY z.nombre), '[]'::jsonb) FROM preventista_zonas pz JOIN zonas z ON z.id = pz.zona_id
               WHERE pz.perfil_id = p_usuario_id AND pz.sucursal_id = ANY (v_deja)),
    'clientes', (SELECT count(*) FROM cliente_preventistas cp JOIN clientes c ON c.id = cp.cliente_id
                  WHERE cp.preventista_id = p_usuario_id AND c.sucursal_id = ANY (v_deja)),
    'metas', (SELECT count(*) FROM metas_preventista m
               WHERE m.preventista_id = p_usuario_id AND m.activo AND m.periodo_fin >= public._tablero_hoy() AND m.sucursal_id = ANY (v_deja)));
  IF p_simular THEN
    RETURN v_suelta;
  END IF;

  -- La que ya abría, si la conserva; si no, la primera activa. Como asignar_usuario_sucursal.
  v_abre := COALESCE(p_default, (
    SELECT s.id FROM sucursales s
      LEFT JOIN usuario_sucursales us ON us.sucursal_id = s.id AND us.usuario_id = p_usuario_id
     WHERE s.id = ANY (v_quedan)
     ORDER BY COALESCE(us.es_default, false) DESC, (s.activa IS TRUE) DESC, s.id LIMIT 1));
  INSERT INTO usuario_sucursales (usuario_id, sucursal_id, es_default)
  SELECT p_usuario_id, x, false FROM unnest(v_quedan) x ON CONFLICT (usuario_id, sucursal_id) DO NOTHING;
  UPDATE usuario_sucursales SET es_default = (sucursal_id = v_abre)
   WHERE usuario_id = p_usuario_id AND es_default IS DISTINCT FROM (sucursal_id = v_abre);
  -- El permiso extra es de la sucursal que deja. La zona y los clientes los suelta el trigger de abajo.
  DELETE FROM perfil_roles WHERE usuario_id = p_usuario_id AND sucursal_id = ANY (v_deja);
  DELETE FROM usuario_sucursales WHERE usuario_id = p_usuario_id AND sucursal_id = ANY (v_deja);
  RETURN v_suelta;
END
$function$;
REVOKE ALL ON FUNCTION public.cambiar_sucursales_usuario(uuid, bigint[], bigint, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cambiar_sucursales_usuario(uuid, bigint[], bigint, boolean) TO authenticated;

-- La ficha las muestra todas: el admin que comparte todas las sucursales de alguien ve en cuáles trabaja.
CREATE POLICY usuario_sucursales_select_admin_de_todas ON public.usuario_sucursales FOR SELECT TO authenticated
  USING ((SELECT public.es_admin()) AND public.admin_abarca_sucursales_de(usuario_id));

-- La de antes, y además las sucursales en el mismo guardado (`sucursales: {ids, default}`; sin la clave, no se
-- tocan). Sigue corriendo como quien llama, a propósito.
CREATE OR REPLACE FUNCTION public.guardar_usuario(p_usuario jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path = public, pg_temp
AS $function$
DECLARE
  c_campos constant text[] := ARRAY['nombre', 'rol', 'activo', 'zona'];
  v_id    uuid;
  v_campos jsonb;
  v_keys  text[];
  v_malo  text;
  v_roles text[];
  v_sql   text;
  v_rid   uuid;
  v_nom   text;
  v_rol   text;
  v_act   boolean;
  v_zona  text;
  v_hay   boolean := false;
  v_sucs  bigint[];
  v_abre  bigint;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Sin sesión: volvé a entrar.' USING ERRCODE = '42501';
  END IF;
  IF jsonb_typeof(p_usuario) IS DISTINCT FROM 'object'
     OR jsonb_typeof(COALESCE(p_usuario->'campos', '{}'::jsonb)) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'Faltan los datos del usuario.' USING ERRCODE = '22023';
  END IF;
  BEGIN
    v_id := (p_usuario->>'id')::uuid;
    IF p_usuario ? 'roles_extra' THEN
      IF jsonb_typeof(p_usuario->'roles_extra') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION USING ERRCODE = '22P02';
      END IF;
      v_roles := ARRAY(SELECT e #>> '{}' FROM jsonb_array_elements(p_usuario->'roles_extra') e);
    END IF;
    IF p_usuario ? 'sucursales' THEN
      IF jsonb_typeof(p_usuario->'sucursales'->'ids') IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION USING ERRCODE = '22P02';
      END IF;
      v_sucs := ARRAY(SELECT (e #>> '{}')::bigint FROM jsonb_array_elements(p_usuario->'sucursales'->'ids') e);
      v_abre := (p_usuario->'sucursales'->>'default')::bigint;
    END IF;
  EXCEPTION WHEN others THEN
    RAISE EXCEPTION 'Hay un dato del usuario con un formato inválido.' USING ERRCODE = '22023';
  END;
  IF v_id IS NULL THEN
    RAISE EXCEPTION 'Falta el usuario.' USING ERRCODE = '22023';
  END IF;
  -- v3 (D1): «Nadie edita su propio perfil» (decisión del dueño, CLAUDE.md). La policy REST de
  -- perfiles hoy lo deja al admin; acá se cumple la regla escrita.
  IF v_id = auth.uid() THEN
    RAISE EXCEPTION 'No podés editar tu propio usuario: lo edita otro administrador.' USING ERRCODE = '42501';
  END IF;
  v_campos := COALESCE(p_usuario->'campos', '{}'::jsonb);
  SELECT k INTO v_malo FROM jsonb_object_keys(v_campos) k WHERE k <> ALL (c_campos) ORDER BY k LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'El dato «%» del usuario no se guarda desde acá.', v_malo USING ERRCODE = '22023';
  END IF;
  v_keys := ARRAY(SELECT k FROM jsonb_object_keys(v_campos) k ORDER BY k);

  IF cardinality(v_keys) > 0 THEN
    -- Devuelve sólo lo que se escribe: el email de los demás no se lee desde acá.
    v_sql := format('UPDATE public.perfiles p SET %s FROM jsonb_populate_record(NULL::public.perfiles, $1) r WHERE p.id = $2 RETURNING p.id, p.nombre, p.rol, p.activo, p.zona',
                    (SELECT string_agg(format('%I = r.%I', k, k), ', ') FROM unnest(v_keys) k));
    EXECUTE v_sql INTO v_rid, v_nom, v_rol, v_act, v_zona USING v_campos, v_id;
    IF v_rid IS NULL THEN
      RAISE EXCEPTION 'No podés editar a este usuario: también trabaja en sucursales que no son tuyas. Lo edita un admin de todas ellas.' USING ERRCODE = '42501';
    END IF;
    v_hay := true;
  END IF;

  IF v_roles IS NOT NULL THEN
    PERFORM public.guardar_roles_extra(v_id, v_roles);
  END IF;

  -- Al final: si deja la sucursal activa, lo de arriba ya se guardó con la persona todavía en ella.
  IF v_sucs IS NOT NULL THEN
    PERFORM public.cambiar_sucursales_usuario(v_id, v_sucs, v_abre);
  END IF;

  RETURN jsonb_build_object('success', true,
    'perfil', CASE WHEN NOT v_hay THEN NULL
                   ELSE jsonb_build_object('id', v_rid, 'nombre', v_nom, 'rol', v_rol,
                                           'activo', v_act, 'zona', v_zona) END,
    'roles_extra', CASE WHEN v_roles IS NULL THEN NULL ELSE to_jsonb(v_roles) END);
END
$function$;

-- ---------------------------------------------------------------------------
-- 4 · El nombre de quien ya no trabaja en la sucursal.
-- ---------------------------------------------------------------------------
-- Aparte de perfil_de_sucursal_activa(), que varias RPC usan para dar permiso: ésta sólo deja leer. Las listas
-- para elegir a alguien no cambian: se arman por usuario_sucursales.
CREATE FUNCTION public.perfil_con_historia_en_sucursal(p_usuario_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
  SELECT EXISTS (SELECT 1 FROM pedidos p WHERE p.usuario_id = p_usuario_id AND p.sucursal_id = current_sucursal_id())
      OR EXISTS (SELECT 1 FROM pedidos p WHERE p.transportista_id = p_usuario_id AND p.sucursal_id = current_sucursal_id());
$function$;
REVOKE ALL ON FUNCTION public.perfil_con_historia_en_sucursal(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.perfil_con_historia_en_sucursal(uuid) TO authenticated;
-- Con ese nombre se evalúa después de perfiles_select_sucursal: sólo por quien ya no está.
CREATE POLICY perfiles_select_sucursal_historia ON public.perfiles FOR SELECT TO authenticated
  USING (public.perfil_con_historia_en_sucursal(id));
-- A la lista de SEG-A, por lo mismo que perfil_de_sucursal_activa: es el booleano de una policy, y da true sólo para
-- perfiles que esa policy ya muestra. Y mi_sesion_abierta(), que sólo dice si la sesión de quien llama sigue abierta.
DO $sega$
DECLARE
  v_def text := pg_get_functiondef('public.auditoria_definer_sin_rol()'::regprocedure);
  c_ancla constant text := $q$    ('get_deposito_sucursal()', $q$;
BEGIN
  IF (length(v_def) - length(replace(v_def, c_ancla, ''))) / length(c_ancla) <> 1 THEN
    RAISE EXCEPTION 'auditoria_definer_sin_rol cambió: falta el renglón de get_deposito_sucursal()';
  END IF;
  EXECUTE replace(v_def, c_ancla, format($q$    ('perfil_con_historia_en_sucursal(uuid)',    '%s'),
    ('mi_sesion_abierta()',                      '%s'),
$q$, (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.perfil_con_historia_en_sucursal(uuid)'::regprocedure),
     (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = 'public.mi_sesion_abierta()'::regprocedure)) || c_ancla);
END
$sega$;

COMMIT;
