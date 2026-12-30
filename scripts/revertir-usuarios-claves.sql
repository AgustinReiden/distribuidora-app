-- Vuelta atrás de la clave provisoria, el alta desde la app y el cambio de sucursales (la migración
-- NNN_usuarios_claves_y_sucursales).
--
-- Va en DOS pasos. El primero es todo lo de acá abajo hasta el COMMIT. El segundo, que saca la columna
-- perfiles.clave_provisoria, está comentado al final y se corre días después: un teléfono que quedó abierto con la app
-- nueva la sigue pidiendo al entrar, y sin la columna quien cierra sesión no vuelve a entrar.
--
-- ANTES de correr el primero:
--   1. Publicar la app anterior. La que quedó abierta sigue andando: con la columna en false nadie ve «Elegí tu clave».
--      Los admins recargan la página: con la nueva abierta, cambiarle las sucursales a alguien dice «Usuario actualizado»
--      y no se guarda.
--   2. Mirar quién quedó con una provisoria sin cambiar:
--        SELECT nombre FROM perfiles WHERE clave_provisoria;
--      Con esto pasan a trabajar con esa clave, que otro conoce: pedirles que la cambien, o no volver atrás.
--   3. Las funciones clave-provisoria y alta-usuario quedan publicadas y contestan con error: se borran del panel.
--
-- Para volver a aplicar la migración hay que haber corrido el segundo paso: crea la columna.
--
-- Qué NO deshace, a propósito: las siete policies que preguntan el rol una vez por consulta (dan lo mismo que antes
-- y la lista de Pedidos anda más rápido) con lo que SEG-B espera de una de ellas, y las filas del registro. Se aplica
-- en LF, cada paso en una transacción.
-- Probado en una base local: con los dos pasos las funciones, policies, columnas, permisos y triggers quedan como
-- antes, y con el primero sólo queda la columna, en false y con su lectura, y el UPDATE
-- de perfiles por columna (el control de permisos de esa app lo espera de tabla entera: da rojo hasta el segundo).

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Los helpers, sin la provisoria ni la sesión. El texto que se agregó es uno solo.
DO $helpers$
DECLARE
  r record;
  -- La lista de SEG-A va por el md5 del cuerpo: vuelve con cada función.
  v_sega text := regexp_replace(pg_get_functiondef('public.auditoria_definer_sin_rol()'::regprocedure),
                                E'    \\(''(perfil_con_historia_en_sucursal\\(uuid|mi_sesion_abierta\\()\\)'',[^\\n]*\\n', '', 'g');
BEGIN
  FOR r IN SELECT p.oid, md5(p.prosrc) AS md5 FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
            WHERE p.pronamespace = 'public'::regnamespace AND l.lanname IN ('sql', 'plpgsql') AND p.proname <> '_sesion_abierta'
              AND p.prosrc LIKE '%clave_provisoria AND public._sesion_abierta()%' LOOP
    EXECUTE regexp_replace(pg_get_functiondef(r.oid), ' AND NOT (p[ef]?\.)?clave_provisoria AND public\._sesion_abierta\(\)', '', 'g');
    v_sega := replace(v_sega, r.md5, (SELECT md5(p.prosrc) FROM pg_proc p WHERE p.oid = r.oid));
  END LOOP;
  EXECUTE v_sega;
END
$helpers$;

ALTER POLICY notif_select ON public.notificaciones USING (usuario_id = auth.uid());
ALTER POLICY codigos_self_read ON public.bot_codigos_vinculacion USING (perfil_id = auth.uid() AND usado_at IS NULL);

DROP TRIGGER trg_auth_users_clave ON auth.users;
DROP POLICY usuario_sucursales_select_admin_de_todas ON public.usuario_sucursales;
DROP POLICY perfiles_select_sucursal_historia ON public.perfiles;

-- Como estaban antes (531 y 534).
CREATE OR REPLACE FUNCTION public.handle_new_user()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  -- Rol y sucursal: SÓLO de raw_app_meta_data (#1243). raw_user_meta_data lo
  -- escribe el propio usuario al registrarse.
  v_rol           TEXT := NULLIF(NEW.raw_app_meta_data->>'rol', '');
  v_meta_sucursal TEXT := NULLIF(NEW.raw_app_meta_data->>'sucursal_id', '');
  v_sucursal_id   BIGINT;
BEGIN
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
$function$

;
CREATE OR REPLACE FUNCTION public.guardar_usuario(p_usuario jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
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

  RETURN jsonb_build_object('success', true,
    'perfil', CASE WHEN NOT v_hay THEN NULL
                   ELSE jsonb_build_object('id', v_rid, 'nombre', v_nom, 'rol', v_rol,
                                           'activo', v_act, 'zona', v_zona) END,
    'roles_extra', CASE WHEN v_roles IS NULL THEN NULL ELSE to_jsonb(v_roles) END);
END
$function$

;

DROP FUNCTION public.cambiar_sucursales_usuario(uuid, bigint[], bigint, boolean);
DROP FUNCTION public.perfil_con_historia_en_sucursal(uuid);
DROP FUNCTION public.clave_provisoria_preparar(uuid, uuid), public.clave_provisoria_confirmar(uuid, uuid),
  public.clave_provisoria_deshacer(uuid, uuid), public.alta_usuario_preparar(uuid, text, text, text, bigint),
  public.alta_usuario_confirmar(uuid, text, uuid), public.alta_usuario_deshacer(uuid, text);
DROP FUNCTION public.auth_users_clave_cambiada();
DROP FUNCTION public._clave_anotar(uuid, uuid, boolean);
DROP FUNCTION public._actuar_como(uuid, bigint);
DROP FUNCTION public._volver_a_ser(text[]);
DROP FUNCTION public.mi_sesion_abierta();
DROP FUNCTION public._sesion_abierta();
DROP TABLE public.claves_en_curso, public.altas_en_curso;
-- La columna se queda, con su permiso de lectura: la pide la app nueva que siga abierta (el segundo paso la saca).
UPDATE public.perfiles SET clave_provisoria = false WHERE clave_provisoria;
-- El UPDATE de perfiles sigue por columna hasta el segundo paso (alcanza para la app anterior): de tabla entera, un admin
-- podría prender la marca a mano, y con la app nueva abierta esa persona quedaba en «Elegí tu clave» sin salida.

COMMIT;

-- SEGUNDO PASO, días después, cuando ya no quede ningún teléfono con la app nueva abierta (si alguien queda afuera al
-- entrar, alcanza con que recargue la página):
-- BEGIN;
-- SET LOCAL lock_timeout = '5s';
-- ALTER TABLE public.perfiles DROP COLUMN clave_provisoria;
-- REVOKE UPDATE (nombre, rol, activo, zona) ON public.perfiles FROM authenticated;
-- GRANT UPDATE ON public.perfiles TO authenticated;
-- COMMIT;
