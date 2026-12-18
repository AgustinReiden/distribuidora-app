-- =========================================================================
-- NNN · LA AUDITORÍA NO SE EDITA NI SE BORRA, Y LAS EXPORTACIONES DEJAN RASTRO (#1802, H5)
--
-- Hardening SOC 2 (CC7.2) / ISO 27001 (A.8.15, A.8.16). Ensayo:
-- scripts/test-auditoria-inmutable-1802.sql (falla sin esta migración: el UPDATE y el DELETE de
-- un DEFINER pasan, y registrar_exportacion no existe). No cambia ninguna firma que el front ya
-- llame.
--
-- 1 · audit_logs es de sólo agregar. Un trigger BEFORE UPDATE OR DELETE rechaza todo cambio, y
--     otro BEFORE TRUNCATE, el vaciado. Pasan sólo dos cosas, y nada más:
--     a) la purga por retención (purgar_retencion, 24 meses, decisión del dueño D38): DELETE de una
--        fila más vieja que el corte, con la marca de transacción `app.purga_retencion` puesta.
--     b) completar la fila «en_curso» de renombrar_rubro / eliminar_rubro (1596-b9): esas dos RPC
--        escriben UNA fila por operación y le suman una tanda por llamada hasta «terminado». El
--        UPDATE que pasa es sólo ése: la fila sigue siendo de la misma operación, del mismo
--        usuario y del mismo momento, suma exactamente una tanda y no pierde productos. Una fila
--        «terminado» ya no se toca.
--
--     Por qué una marca y no `current_user`: purgar_retencion es INVOKER (corre como
--     service_role, que la llama desde .github/workflows/purgar-retencion.yml), y toda RPC
--     DEFINER corre como postgres. Por `current_user` habría que dejar pasar a service_role —
--     y con él a cualquier edge function o llamada REST con la service key— o a postgres —y con
--     él a las ~400 DEFINER—. La marca la pone sólo la purga, en su transacción
--     (`set_config(…, true)`), y la saca apenas termina su DELETE. Y aunque alguien la pusiera
--     (sólo puede quien ya corre SQL arbitrario en el servidor), el trigger exige además que la
--     fila sea más vieja que el corte de la purga: con la marca no se borra nada que la purga
--     del día siguiente no fuera a borrar igual. El corte vive en una sola función,
--     `_audit_logs_corte_retencion()`, que usan la purga y el trigger.
--
--     Lo que esto NO cubre: el dueño de la tabla (postgres, el editor SQL del panel) puede
--     deshabilitar el trigger. Eso deja rastro en el DDL y es el mismo poder que borra la tabla;
--     la defensa ahí es el acceso al panel, no la base.
--
-- 2 · Los privilegios: anon y authenticated no escriben audit_logs (en prod ya era así desde el
--     barrido de #1135; se fija acá para que una base armada desde el baseline quede igual), y
--     service_role pierde UPDATE y TRUNCATE (conserva INSERT y DELETE: la purga es INVOKER y
--     borra como service_role). Los triggers de auditoría (audit_log_changes,
--     audit_comision_reglas, audit_cliente_preventistas) y las RPC de rubros escriben como
--     DEFINER: no dependen de ningún grant.
--
-- 3 · registrar_exportacion(recurso, filtros, filas): una fila 'EXPORT' en audit_logs con quién,
--     la sucursal activa, qué se exportó, con qué filtros y cuántas filas. Va en audit_logs y no
--     en una tabla aparte porque así hereda todo lo que una tabla nueva tendría que repetir: la
--     inmutabilidad de (1), la retención de 24 meses de la purga y la lectura acotada del admin
--     de la sucursal (mt_audit_logs_select). Las columnas ya son las de un evento: usuario,
--     email, rol, sucursal, ip, user agent y el detalle en new_data. `tabla` es 'exportaciones'
--     y `registro_id` el recurso (p. ej. 'reporte.ventas_clientes'). El front la llama sin
--     esperarla antes de armar el archivo (src/utils/registrarExportacion.ts): si falla, la
--     exportación sale igual y el error va a Sentry.
-- =========================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- Precondiciones
-- ---------------------------------------------------------------------------
DO $pre$
BEGIN
  IF to_regprocedure('public.purgar_retencion(integer)') IS NULL THEN
    RAISE EXCEPTION 'mig NNN · falta purgar_retencion(integer)';
  END IF;
  IF (SELECT prosecdef FROM pg_proc WHERE oid = 'public.purgar_retencion(integer)'::regprocedure) THEN
    RAISE EXCEPTION 'mig NNN · purgar_retencion es DEFINER: revisar a mano (esta migración la deja INVOKER)';
  END IF;
  IF to_regprocedure('public.registrar_exportacion(text,jsonb,integer)') IS NOT NULL
     OR to_regprocedure('public._audit_logs_inmutable()') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · registrar_exportacion o _audit_logs_inmutable ya existen: revisar a mano';
  END IF;
END
$pre$;

-- ---------------------------------------------------------------------------
-- 1 · El corte de la retención, en un solo lugar
-- ---------------------------------------------------------------------------
-- 24 meses (1596-b10, decisión del dueño D38). Si cambia, cambia acá: lo usan la purga y el
-- trigger que la deja pasar (y el comentario de .github/workflows/purgar-retencion.yml).
CREATE FUNCTION public._audit_logs_corte_retencion()
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = public, pg_temp
AS $$
  SELECT now() - interval '24 months'
$$;

-- Sólo de server: la usan la purga (como service_role) y el trigger (como quien borra).
REVOKE ALL ON FUNCTION public._audit_logs_corte_retencion() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._audit_logs_corte_retencion() TO service_role;

-- ---------------------------------------------------------------------------
-- 2 · La purga pone la marca alrededor de su DELETE de audit_logs
-- ---------------------------------------------------------------------------
-- El cuerpo es el de prod (mig 572, Bot-B11) con dos cambios: el corte de la auditoría sale de
-- _audit_logs_corte_retencion() y el DELETE de audit_logs va entre la marca y su borrado.
CREATE OR REPLACE FUNCTION public.purgar_retencion(p_lote integer DEFAULT 5000)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_lote           integer := LEAST(GREATEST(COALESCE(p_lote, 5000), 1), 50000);
  v_corte_avisos   timestamptz := now() - interval '90 days';
  -- #1802: el mismo corte que mira el trigger que deja pasar este DELETE.
  v_corte_auditoria timestamptz := public._audit_logs_corte_retencion();
  v_avisos         integer;
  v_auditoria      integer;
  -- C4b v3 (H4): una clave de alta sólo sirve para el reintento inmediato.
  v_corte_claves   timestamptz := now() - interval '30 days';
  v_claves         integer;
  -- Bot-B11 (ola 3, T10): el bot. Un borrador de pedido y un código de vinculación vencen a los 10
  -- minutos; la memoria del chat es el contexto de la conversación, no un registro (el registro es
  -- bot_audit_log). 30 días: plazo a confirmar con el dueño.
  v_corte_bot      timestamptz := now() - interval '30 days';
  -- Los contadores del cupo se reinician solos cada día: la fila de un chat que no volvió no sirve.
  v_corte_cupo     date := public._tablero_hoy() - 7;
  -- El registro del bot: 90 días, el plazo de la 016 (que lo programaba con pg_cron, que prod no tiene) y
  -- el que promete el /start.
  v_corte_bot_log  timestamptz := now() - interval '90 days';
  -- El gasto por chat: 13 meses (el mismo mes del año anterior todavía se ve).
  v_corte_costo    date := (date_trunc('month', public._tablero_hoy()) - interval '13 months')::date;
  v_borradores     integer;
  v_codigos        integer;
  v_conversaciones integer;
  v_cupos          integer;
  v_cupos_desc     integer;
  v_bot_log        integer;
  v_costo_chat     integer;
BEGIN
  DELETE FROM notificaciones
   WHERE id IN (SELECT n.id FROM notificaciones n
                 WHERE n.created_at < v_corte_avisos
                 ORDER BY n.created_at, n.id
                 LIMIT v_lote);
  GET DIAGNOSTICS v_avisos = ROW_COUNT;

  -- #1802: audit_logs no se borra (trigger audit_logs_inmutable) salvo con esta marca, que vale
  -- sólo en esta transacción y sólo para filas más viejas que el corte. Se saca apenas termina.
  PERFORM set_config('app.purga_retencion', 'on', true);
  DELETE FROM audit_logs
   WHERE id IN (SELECT a.id FROM audit_logs a
                 WHERE a.created_at < v_corte_auditoria
                 ORDER BY a.created_at
                 LIMIT v_lote);
  GET DIAGNOSTICS v_auditoria = ROW_COUNT;
  PERFORM set_config('app.purga_retencion', '', true);

  DELETE FROM altas_por_clave
   WHERE clave IN (SELECT k.clave FROM altas_por_clave k
                    WHERE k.created_at < v_corte_claves
                    ORDER BY k.created_at, k.clave
                    LIMIT v_lote);
  GET DIAGNOSTICS v_claves = ROW_COUNT;

  DELETE FROM bot_pedidos_pendientes
   WHERE id IN (SELECT b.id FROM bot_pedidos_pendientes b
                 WHERE b.created_at < v_corte_bot
                 ORDER BY b.created_at, b.id
                 LIMIT v_lote);
  GET DIAGNOSTICS v_borradores = ROW_COUNT;

  DELETE FROM bot_codigos_vinculacion
   WHERE codigo IN (SELECT c.codigo FROM bot_codigos_vinculacion c
                     WHERE c.created_at < v_corte_bot
                     ORDER BY c.created_at, c.codigo
                     LIMIT v_lote);
  GET DIAGNOSTICS v_codigos = ROW_COUNT;

  DELETE FROM bot_conversaciones
   WHERE telegram_user_id IN (SELECT c.telegram_user_id FROM bot_conversaciones c
                               WHERE c.actualizado_at < v_corte_bot
                               ORDER BY c.actualizado_at, c.telegram_user_id
                               LIMIT v_lote);
  GET DIAGNOSTICS v_conversaciones = ROW_COUNT;

  DELETE FROM bot_cupo_uso
   WHERE telegram_user_id IN (SELECT u.telegram_user_id FROM bot_cupo_uso u
                               WHERE u.dia < v_corte_cupo
                               ORDER BY u.dia, u.telegram_user_id
                               LIMIT v_lote);
  GET DIAGNOSTICS v_cupos = ROW_COUNT;

  DELETE FROM bot_cupo_desconocido
   WHERE telegram_user_id IN (SELECT u.telegram_user_id FROM bot_cupo_desconocido u
                               WHERE u.dia < v_corte_cupo
                               ORDER BY u.dia, u.telegram_user_id
                               LIMIT v_lote);
  GET DIAGNOSTICS v_cupos_desc = ROW_COUNT;

  DELETE FROM bot_audit_log
   WHERE id IN (SELECT l.id FROM bot_audit_log l
                 WHERE l.created_at < v_corte_bot_log
                 ORDER BY l.created_at, l.id
                 LIMIT v_lote);
  GET DIAGNOSTICS v_bot_log = ROW_COUNT;

  DELETE FROM bot_costo_llm_chat
   WHERE (mes, telegram_user_id) IN (SELECT c.mes, c.telegram_user_id FROM bot_costo_llm_chat c
                                      WHERE c.mes < v_corte_costo
                                      ORDER BY c.mes, c.telegram_user_id
                                      LIMIT v_lote);
  GET DIAGNOSTICS v_costo_chat = ROW_COUNT;

  RETURN jsonb_build_object(
    'notificaciones', v_avisos,
    'audit_logs', v_auditoria,
    'altas_por_clave', v_claves,
    'bot_pedidos_pendientes', v_borradores,
    'bot_codigos_vinculacion', v_codigos,
    'bot_conversaciones', v_conversaciones,
    'bot_cupo_uso', v_cupos,
    'bot_cupo_desconocido', v_cupos_desc,
    'bot_audit_log', v_bot_log,
    'bot_costo_llm_chat', v_costo_chat,
    'quedan', v_avisos = v_lote OR v_auditoria = v_lote OR v_claves = v_lote
              OR v_borradores = v_lote OR v_codigos = v_lote OR v_conversaciones = v_lote
              OR v_cupos = v_lote OR v_cupos_desc = v_lote OR v_bot_log = v_lote
              OR v_costo_chat = v_lote,
    'corte_notificaciones', v_corte_avisos,
    'corte_audit_logs', v_corte_auditoria,
    'corte_bot', v_corte_bot,
    'corte_bot_audit_log', v_corte_bot_log,
    'corte_bot_costo_llm_chat', v_corte_costo);
END
$function$;

REVOKE ALL ON FUNCTION public.purgar_retencion(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purgar_retencion(integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 3 · El trigger que hace inmutable a audit_logs
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._audit_logs_inmutable()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'La auditoría no se vacía: sólo la purga por retención borra sus filas viejas (#1802)'
      USING ERRCODE = '42501';
  END IF;

  -- a) La purga por retención: su marca y una fila más vieja que su corte (ver el encabezado
  --    de la migración: por qué una marca y no current_user).
  IF TG_OP = 'DELETE'
     AND current_setting('app.purga_retencion', true) = 'on'
     AND OLD.created_at < public._audit_logs_corte_retencion() THEN
    RETURN OLD;
  END IF;

  -- b) renombrar_rubro / eliminar_rubro completan su fila «en_curso» una tanda por llamada
  --    (1596-b9). Pasa sólo eso: la misma operación (tabla, registro, acción, nombres), el mismo
  --    usuario, sucursal y momento, una tanda más y los productos de antes conservados.
  IF TG_OP = 'UPDATE'
     AND OLD.tabla = 'categorias' AND OLD.accion IN ('UPDATE', 'DELETE')
     AND OLD.new_data->>'estado' = 'en_curso'
     AND NEW.new_data->>'estado' IN ('en_curso', 'terminado')
     AND NEW.id = OLD.id
     AND NEW.tabla = OLD.tabla
     AND NEW.registro_id IS NOT DISTINCT FROM OLD.registro_id
     AND NEW.accion = OLD.accion
     AND NEW.campos_modificados IS NOT DISTINCT FROM OLD.campos_modificados
     AND NEW.usuario_id IS NOT DISTINCT FROM OLD.usuario_id
     AND NEW.usuario_email IS NOT DISTINCT FROM OLD.usuario_email
     AND NEW.usuario_rol IS NOT DISTINCT FROM OLD.usuario_rol
     AND NEW.ip_address IS NOT DISTINCT FROM OLD.ip_address
     AND NEW.user_agent IS NOT DISTINCT FROM OLD.user_agent
     AND NEW.session_id IS NOT DISTINCT FROM OLD.session_id
     AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
     AND NEW.sucursal_id IS NOT DISTINCT FROM OLD.sucursal_id
     AND NEW.old_data->>'nombre' IS NOT DISTINCT FROM OLD.old_data->>'nombre'
     AND NEW.new_data->>'nombre' IS NOT DISTINCT FROM OLD.new_data->>'nombre'
     AND NEW.old_data->>'categoria_id' IS NOT DISTINCT FROM OLD.old_data->>'categoria_id'
     AND jsonb_typeof(NEW.old_data->'productos') = 'array'
     AND NEW.old_data->'productos' @> COALESCE(OLD.old_data->'productos', '[]'::jsonb)
     AND jsonb_typeof(NEW.new_data->'tandas') = 'array'
     AND jsonb_array_length(NEW.new_data->'tandas')
         = COALESCE(jsonb_array_length(OLD.new_data->'tandas'), 0) + 1 THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'La auditoría no se edita ni se borra (#1802)'
    USING ERRCODE = '42501',
          HINT = 'Sólo la purga por retención borra las filas de más de 24 meses.';
END
$$;

-- Una función de trigger no necesita EXECUTE para nadie (la invoca el executor).
REVOKE ALL ON FUNCTION public._audit_logs_inmutable() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER audit_logs_inmutable
  BEFORE UPDATE OR DELETE ON public.audit_logs
  FOR EACH ROW EXECUTE FUNCTION public._audit_logs_inmutable();

CREATE TRIGGER audit_logs_sin_truncate
  BEFORE TRUNCATE ON public.audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION public._audit_logs_inmutable();

-- ---------------------------------------------------------------------------
-- 4 · Los privilegios de audit_logs
-- ---------------------------------------------------------------------------
-- El baseline daba ALL a anon y authenticated, y una policy de INSERT al admin. En prod ya no
-- están (#1135: authenticated sólo lee, columna por columna); esto deja igual a cualquier base.
-- No se toca SELECT de authenticated: un REVOKE de tabla se llevaría los grants por columna.
DROP POLICY IF EXISTS mt_audit_logs_insert ON public.audit_logs;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN
  ON public.audit_logs FROM PUBLIC, anon, authenticated;
REVOKE SELECT ON public.audit_logs FROM PUBLIC, anon;
-- service_role: INSERT (lo que escriba el server) y DELETE (la purga, que es INVOKER) quedan.
REVOKE UPDATE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON public.audit_logs FROM service_role;

-- ---------------------------------------------------------------------------
-- 5 · La acción 'EXPORT'
-- ---------------------------------------------------------------------------
-- Más ancho que el anterior: todas las filas lo cumplen. NOT VALID + VALIDATE para no reescribir.
ALTER TABLE public.audit_logs DROP CONSTRAINT audit_logs_accion_check;
ALTER TABLE public.audit_logs ADD CONSTRAINT audit_logs_accion_check
  CHECK (accion = ANY (ARRAY['INSERT'::text, 'UPDATE'::text, 'DELETE'::text, 'EXPORT'::text])) NOT VALID;
ALTER TABLE public.audit_logs VALIDATE CONSTRAINT audit_logs_accion_check;

-- ---------------------------------------------------------------------------
-- 6 · registrar_exportacion
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.registrar_exportacion(p_recurso text, p_filtros jsonb, p_filas integer)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  -- DEFINER para escribir audit_logs, que nadie escribe por REST. Lo que valida: quien llama
  -- tiene sesión y una sucursal activa (current_sucursal_id da NULL a un desactivado, #1474),
  -- y lo que manda es chico y con forma. No recibe usuario ni sucursal: los toma de la sesión.
  v_uid     uuid := auth.uid();
  v_suc     bigint := public.current_sucursal_id();
  v_recurso text := btrim(COALESCE(p_recurso, ''));
  v_filtros jsonb := COALESCE(p_filtros, '{}'::jsonb);
  v_headers jsonb;
  v_ip_txt  text;
  v_ip      inet;
  v_id      uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Hay que iniciar sesión para exportar' USING ERRCODE = '42501';
  END IF;
  IF v_suc IS NULL THEN
    RAISE EXCEPTION 'No hay una sucursal activa: recargá la página e intentá de nuevo' USING ERRCODE = '42501';
  END IF;
  -- El recurso es un nombre del código ('reporte.ventas_clientes'), no texto libre.
  IF v_recurso !~ '^[a-z0-9][a-z0-9_.-]{0,79}$' THEN
    RAISE EXCEPTION 'El recurso exportado no es válido' USING ERRCODE = '22023';
  END IF;
  -- Los filtros son un objeto chico: la auditoría no es un depósito.
  IF jsonb_typeof(v_filtros) <> 'object' OR octet_length(v_filtros::text) > 4096 THEN
    RAISE EXCEPTION 'Los filtros de la exportación tienen que ser un objeto de hasta 4 KB' USING ERRCODE = '22023';
  END IF;
  IF p_filas IS NULL OR p_filas < 0 THEN
    RAISE EXCEPTION 'La cantidad de filas exportadas no es válida' USING ERRCODE = '22023';
  END IF;

  -- De dónde vino: los headers que PostgREST deja en request.headers. Un header que no se
  -- entiende queda en NULL, no frena el registro.
  BEGIN
    v_headers := NULLIF(current_setting('request.headers', true), '')::jsonb;
  EXCEPTION WHEN others THEN
    v_headers := NULL;
  END;
  v_ip_txt := btrim(COALESCE(v_headers->>'cf-connecting-ip', v_headers->>'x-real-ip',
                             split_part(v_headers->>'x-forwarded-for', ',', 1)));
  BEGIN
    v_ip := NULLIF(v_ip_txt, '')::inet;
  EXCEPTION WHEN others THEN
    v_ip := NULL;
  END;

  INSERT INTO audit_logs (tabla, registro_id, accion, old_data, new_data, campos_modificados,
                          usuario_id, usuario_email, usuario_rol, ip_address, user_agent, sucursal_id)
  VALUES ('exportaciones', v_recurso, 'EXPORT', NULL,
          jsonb_build_object('recurso', v_recurso, 'filtros', v_filtros, 'filas', p_filas),
          NULL, v_uid,
          (SELECT u.email FROM auth.users u WHERE u.id = v_uid),
          (SELECT pf.rol FROM perfiles pf WHERE pf.id = v_uid AND COALESCE(pf.activo, true)),
          v_ip, left(v_headers->>'user-agent', 500), v_suc)
  RETURNING id INTO v_id;
  RETURN v_id;
END
$$;

REVOKE ALL ON FUNCTION public.registrar_exportacion(text, jsonb, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.registrar_exportacion(text, jsonb, integer) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Poscondiciones
-- ---------------------------------------------------------------------------
DO $post$
BEGIN
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.audit_logs'::regclass
       AND tgname IN ('audit_logs_inmutable', 'audit_logs_sin_truncate') AND tgenabled = 'O') <> 2 THEN
    RAISE EXCEPTION 'mig NNN · faltan los dos triggers de audit_logs';
  END IF;
  IF has_table_privilege('anon', 'public.audit_logs', 'INSERT, UPDATE, DELETE, TRUNCATE, SELECT')
     OR has_table_privilege('authenticated', 'public.audit_logs', 'INSERT, UPDATE, DELETE, TRUNCATE')
     OR has_table_privilege('service_role', 'public.audit_logs', 'UPDATE, TRUNCATE') THEN
    RAISE EXCEPTION 'mig NNN · audit_logs sigue con escritura para anon, authenticated o service_role';
  END IF;
  IF NOT has_table_privilege('service_role', 'public.audit_logs', 'DELETE') THEN
    RAISE EXCEPTION 'mig NNN · service_role perdió el DELETE de audit_logs: la purga (INVOKER) no borraría';
  END IF;
  IF has_function_privilege('anon', 'public.registrar_exportacion(text,jsonb,integer)', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.registrar_exportacion(text,jsonb,integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.purgar_retencion(integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._audit_logs_corte_retencion()', 'EXECUTE') THEN
    RAISE EXCEPTION 'mig NNN · EXECUTE distinto de lo esperado';
  END IF;
END
$post$;

COMMIT;
