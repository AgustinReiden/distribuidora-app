-- Ensayo de #1802 (H5, hardening SOC 2 / ISO 27001): audit_logs no se edita ni se borra, salvo
-- la purga por retención, y las exportaciones dejan una fila 'EXPORT'.
-- Migración: NNN_hardening_auditoria (599 provisorio).
--
-- Un único DO con datos propios que termina SIEMPRE en una excepción: no deja rastro. Veredicto:
-- 'ENSAYO OK' o 'ENSAYO FALLÓ' con la lista. Sin la migración falla en D1, D2, D3, S2, P2, R3, R4,
-- T1 y en todo E (registrar_exportacion no existe).
--
--   A · authenticated (un admin en su sucursal) no escribe audit_logs por REST: UPDATE, DELETE,
--       INSERT y TRUNCATE dan 42501.
--   D · Un DEFINER cualquiera (una función de public, como las ~400 RPC) no edita ni borra: D1
--       el UPDATE, D2 el DELETE, D3 el DELETE de una fila vieja sin la marca de la purga. Lo
--       mismo postgres directo (D4).
--   S · service_role: el UPDATE y el TRUNCATE no tienen privilegio (S1); el DELETE sin la marca lo
--       frena el trigger (S2).
--   M · La marca sola no alcanza: con `app.purga_retencion` puesta, una fila de menos de 24 meses
--       no se borra (M1), y un UPDATE tampoco (M2).
--   P · La purga pasa: purgar_retencion (como service_role, como la llama el workflow) borra la
--       fila de 25 meses, deja la de 23 (P1), y se lleva la marca al terminar (P2).
--   R · renombrar_rubro / eliminar_rubro completan su fila «en_curso»: una tanda más pasa (R1),
--       el cierre a «terminado» pasa (R2), y no pasan ni cambiar quién la hizo (R3) ni tocar una
--       terminada (R4).
--   T · TRUNCATE como postgres lo frena el trigger de sentencia (T1).
--   E · registrar_exportacion: el admin registra una fila 'EXPORT' con su usuario, su sucursal,
--       el recurso, los filtros y las filas (E1); anon no la ejecuta (E2); un recurso con forma
--       rara, unos filtros que no son objeto o pasan de 4 KB y unas filas negativas dan 22023
--       (E3); la fila es inmutable como las otras (E4).
--
--   docker exec -i <contenedor> psql -U postgres -h localhost -d postgres -f - < scripts/test-auditoria-inmutable-1802.sql

DO $ensayo$
DECLARE
  v_adm    uuid;
  v_t      text;
  v_id     uuid;
  v_viejo  uuid;
  v_nuevo  uuid;
  v_rubro  uuid;
  v_res    jsonb;
  v_row    record;
  v_app    jsonb := '{"provider":"email","providers":["email"]}';
  v_fallas text[] := '{}';
  v_notas  text[] := '{}';
BEGIN
 BEGIN
  SET LOCAL lock_timeout = '5s';

  -- ---------------------------------------------------------------- helpers -
  CREATE FUNCTION pg_temp.u(p_tag text, p_app jsonb) RETURNS uuid LANGUAGE plpgsql AS $f$
  DECLARE v uuid := gen_random_uuid();
  BEGIN
    INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
    VALUES (v, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
            '1802-' || p_tag || '-' || v || '@ensayo.invalid', p_app, '{}'::jsonb, now(), now());
    RETURN v;
  END $f$;
  CREATE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims',
                       CASE WHEN p_uid IS NULL THEN '' ELSE json_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
    PERFORM set_config('request.headers',
                       CASE WHEN p_suc IS NULL THEN ''
                            ELSE json_build_object('x-sucursal-id', p_suc::text, 'user-agent', 'ensayo-1802',
                                                   'x-forwarded-for', '203.0.113.7, 10.0.0.1')::text END, true);
  END $f$;
  -- Corre p_sql con el rol p_rol (y, si hay, como p_uid en la sucursal p_suc) y devuelve
  -- 'PASA <valor>' o 'SQLSTATE mensaje'.
  -- Corre p_sql y devuelve su valor (un SELECT o un RETURNING) o las filas que tocó.
  CREATE FUNCTION pg_temp.corre(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE x text; n bigint;
  BEGIN
    IF p_sql ~* '^\s*select\M' OR p_sql ~* '\mreturning\M' THEN
      EXECUTE p_sql INTO x;
    ELSE
      EXECUTE p_sql;
      GET DIAGNOSTICS n = ROW_COUNT;
      x := n || ' filas';
    END IF;
    RETURN x;
  END $f$;
  CREATE FUNCTION pg_temp.intenta(p_rol text, p_uid uuid, p_suc bigint, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE r text;
  BEGIN
    PERFORM pg_temp.como(p_uid, p_suc);
    EXECUTE format('SET LOCAL ROLE %I', p_rol);
    BEGIN
      r := 'PASA ' || COALESCE(pg_temp.corre(p_sql), '');
    EXCEPTION WHEN OTHERS THEN
      r := SQLSTATE || ' ' || SQLERRM;
    END;
    EXECUTE 'RESET ROLE';
    PERFORM pg_temp.como(NULL, NULL);
    RETURN r;
  END $f$;
  -- Corre p_sql como postgres y devuelve lo mismo.
  CREATE FUNCTION pg_temp.directo(p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  BEGIN
    RETURN 'PASA ' || COALESCE(pg_temp.corre(p_sql), '');
  EXCEPTION WHEN OTHERS THEN
    RETURN SQLSTATE || ' ' || SQLERRM;
  END $f$;
  -- Una fila de auditoría del ensayo, con la antigüedad pedida.
  CREATE FUNCTION pg_temp.fila(p_reg text, p_hace interval) RETURNS uuid LANGUAGE sql AS $f$
    INSERT INTO public.audit_logs (tabla, registro_id, accion, new_data, sucursal_id, created_at)
    VALUES ('ensayo_1802', p_reg, 'INSERT', '{}'::jsonb, 1, now() - p_hace)
    RETURNING id
  $f$;
  -- Un DEFINER cualquiera de public (se va con el ROLLBACK del ensayo).
  CREATE FUNCTION public.zz_ensayo_1802_definer(p_op text, p_id uuid) RETURNS text
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $f$
  BEGIN
    IF p_op = 'update' THEN
      UPDATE audit_logs SET registro_id = 'pisado' WHERE id = p_id;
    ELSE
      DELETE FROM audit_logs WHERE id = p_id;
    END IF;
    RETURN 'hecho';
  END $f$;
  GRANT EXECUTE ON FUNCTION public.zz_ensayo_1802_definer(text, uuid) TO authenticated;

  IF NOT EXISTS (SELECT 1 FROM sucursales WHERE id = 1) THEN
    RAISE EXCEPTION 'ENSAYO FALLÓ · hace falta la sucursal 1';
  END IF;
  UPDATE sucursales SET activa = true WHERE id = 1;

  -- ---------------------------------------------------------------- datos ---
  v_adm := pg_temp.u('adm', v_app || '{"rol":"admin","sucursal_id":1}');
  v_nuevo := pg_temp.fila('nuevo', interval '1 day');
  v_viejo := pg_temp.fila('viejo', interval '25 months');

  -- -------------------------------------------------------------------- A ---
  v_t := pg_temp.intenta('authenticated', v_adm, 1, format('UPDATE public.audit_logs SET registro_id = %L WHERE id = %L', 'x', v_nuevo));
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('A1 · el UPDATE de authenticated: ' || v_t); END IF;
  v_t := pg_temp.intenta('authenticated', v_adm, 1, format('DELETE FROM public.audit_logs WHERE id = %L', v_viejo));
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('A2 · el DELETE de authenticated: ' || v_t); END IF;
  v_t := pg_temp.intenta('authenticated', v_adm, 1,
    'INSERT INTO public.audit_logs (tabla, registro_id, accion, sucursal_id) VALUES (''x'', ''x'', ''INSERT'', 1)');
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('A3 · el INSERT de authenticated: ' || v_t); END IF;
  v_t := pg_temp.intenta('authenticated', v_adm, 1, 'TRUNCATE public.audit_logs');
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('A4 · el TRUNCATE de authenticated: ' || v_t); END IF;

  -- -------------------------------------------------------------------- D ---
  v_t := pg_temp.intenta('authenticated', v_adm, 1, format('SELECT public.zz_ensayo_1802_definer(''update'', %L)', v_nuevo));
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('D1 · el UPDATE de un DEFINER: ' || v_t); END IF;
  v_t := pg_temp.intenta('authenticated', v_adm, 1, format('SELECT public.zz_ensayo_1802_definer(''delete'', %L)', v_nuevo));
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('D2 · el DELETE de un DEFINER: ' || v_t); END IF;
  v_t := pg_temp.intenta('authenticated', v_adm, 1, format('SELECT public.zz_ensayo_1802_definer(''delete'', %L)', v_viejo));
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('D3 · el DELETE de una fila vieja por un DEFINER, sin marca: ' || v_t); END IF;
  v_t := pg_temp.directo(format('UPDATE public.audit_logs SET registro_id = %L WHERE id = %L', 'x', v_nuevo));
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('D4 · el UPDATE de postgres: ' || v_t); END IF;
  v_t := pg_temp.directo(format('DELETE FROM public.audit_logs WHERE id = %L', v_viejo));
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('D4 · el DELETE de postgres: ' || v_t); END IF;

  -- -------------------------------------------------------------------- S ---
  v_t := pg_temp.intenta('service_role', NULL, NULL, format('UPDATE public.audit_logs SET registro_id = %L WHERE id = %L', 'x', v_nuevo));
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('S1 · el UPDATE de service_role: ' || v_t); END IF;
  v_t := pg_temp.intenta('service_role', NULL, NULL, 'TRUNCATE public.audit_logs');
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('S1 · el TRUNCATE de service_role: ' || v_t); END IF;
  v_t := pg_temp.intenta('service_role', NULL, NULL, format('DELETE FROM public.audit_logs WHERE id = %L', v_viejo));
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('S2 · el DELETE de service_role sin la marca: ' || v_t); END IF;

  -- -------------------------------------------------------------------- M ---
  PERFORM set_config('app.purga_retencion', 'on', true);
  v_t := pg_temp.directo(format('DELETE FROM public.audit_logs WHERE id = %L', v_nuevo));
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('M1 · con la marca se borró una fila de 1 día: ' || v_t); END IF;
  v_t := pg_temp.directo(format('UPDATE public.audit_logs SET registro_id = %L WHERE id = %L', 'x', v_viejo));
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('M2 · con la marca se editó una fila: ' || v_t); END IF;
  PERFORM set_config('app.purga_retencion', '', true);

  -- -------------------------------------------------------------------- P ---
  v_id := pg_temp.fila('nuevo-23', interval '23 months');
  BEGIN
    SET LOCAL ROLE service_role;
    v_res := public.purgar_retencion(50000);
    RESET ROLE;
    IF EXISTS (SELECT 1 FROM audit_logs WHERE id = v_viejo)
       OR NOT EXISTS (SELECT 1 FROM audit_logs WHERE id = v_id)
       OR NOT EXISTS (SELECT 1 FROM audit_logs WHERE id = v_nuevo)
       OR (v_res->>'audit_logs')::int < 1 THEN
      v_fallas := v_fallas || format('P1 · la purga: %s (la de 25 meses %s, la de 23 %s)', v_res,
        CASE WHEN EXISTS (SELECT 1 FROM audit_logs WHERE id = v_viejo) THEN 'quedó' ELSE 'se fue' END,
        CASE WHEN EXISTS (SELECT 1 FROM audit_logs WHERE id = v_id) THEN 'quedó' ELSE 'se fue' END);
    END IF;
    v_notas := v_notas || ('P1 · audit_logs ' || (v_res->>'audit_logs'));
  EXCEPTION WHEN OTHERS THEN
    RESET ROLE;
    v_fallas := v_fallas || format('P1 · la purga falló: %s %s', SQLSTATE, SQLERRM);
  END;
  IF COALESCE(current_setting('app.purga_retencion', true), '') <> '' THEN
    v_fallas := v_fallas || ('P2 · la purga dejó la marca puesta: ' || current_setting('app.purga_retencion', true));
  END IF;

  -- -------------------------------------------------------------------- R ---
  -- La fila «en_curso» de un renombre, como la escribe renombrar_rubro.
  v_rubro := gen_random_uuid();
  INSERT INTO audit_logs (tabla, registro_id, accion, old_data, new_data, campos_modificados,
                          usuario_id, usuario_email, usuario_rol, sucursal_id)
  VALUES ('categorias', v_rubro::text, 'UPDATE',
          jsonb_build_object('nombre', 'Viejo 1802', 'productos', '[]'::jsonb),
          jsonb_build_object('nombre', 'Nuevo 1802', 'categoria_id', v_rubro, 'cantidad_productos', 0,
                             'estado', 'en_curso', 'tandas', '[]'::jsonb),
          ARRAY['nombre'], v_adm, '1802@ensayo.invalid', 'admin', 1)
  RETURNING id INTO v_id;
  -- R1: una tanda más, como el UPDATE de renombrar_rubro.
  v_t := pg_temp.directo(format($q$
    UPDATE public.audit_logs a
       SET old_data = jsonb_set(a.old_data, '{productos}', (a.old_data->'productos') || '[{"categoria":"Viejo 1802","ids":[1,2]}]'::jsonb),
           new_data = a.new_data || jsonb_build_object('cantidad_productos', 2, 'estado', 'en_curso',
                        'tandas', (a.new_data->'tandas') || '[{"productos":2}]'::jsonb)
     WHERE a.id = %L RETURNING a.new_data->>'estado'$q$, v_id));
  IF v_t <> 'PASA en_curso' THEN v_fallas := v_fallas || ('R1 · una tanda más del renombre: ' || v_t); END IF;
  -- R3: una tanda que además cambia quién la hizo.
  v_t := pg_temp.directo(format($q$
    UPDATE public.audit_logs a
       SET usuario_id = NULL,
           new_data = a.new_data || jsonb_build_object('tandas', (a.new_data->'tandas') || '[{"productos":0}]'::jsonb)
     WHERE a.id = %L RETURNING a.new_data->>'estado'$q$, v_id));
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('R3 · cambiar el usuario de la fila en curso: ' || v_t); END IF;
  -- R3b: una tanda que pierde productos de antes.
  v_t := pg_temp.directo(format($q$
    UPDATE public.audit_logs a
       SET old_data = jsonb_set(a.old_data, '{productos}', '[]'::jsonb),
           new_data = a.new_data || jsonb_build_object('tandas', (a.new_data->'tandas') || '[{"productos":0}]'::jsonb)
     WHERE a.id = %L RETURNING a.new_data->>'estado'$q$, v_id));
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('R3 · borrar los productos de la fila en curso: ' || v_t); END IF;
  -- R2: la última tanda la cierra.
  v_t := pg_temp.directo(format($q$
    UPDATE public.audit_logs a
       SET new_data = a.new_data || jsonb_build_object('estado', 'terminado', 'descuentos', 0,
                        'tandas', (a.new_data->'tandas') || '[{"productos":0}]'::jsonb)
     WHERE a.id = %L RETURNING a.new_data->>'estado'$q$, v_id));
  IF v_t <> 'PASA terminado' THEN v_fallas := v_fallas || ('R2 · cerrar el renombre: ' || v_t); END IF;
  -- R4: terminada, ya no se toca.
  v_t := pg_temp.directo(format($q$
    UPDATE public.audit_logs a
       SET new_data = a.new_data || jsonb_build_object('tandas', (a.new_data->'tandas') || '[{"productos":0}]'::jsonb)
     WHERE a.id = %L RETURNING a.new_data->>'estado'$q$, v_id));
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('R4 · tocar un renombre terminado: ' || v_t); END IF;

  -- -------------------------------------------------------------------- T ---
  v_t := pg_temp.directo('TRUNCATE public.audit_logs');
  IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('T1 · el TRUNCATE de postgres: ' || v_t); END IF;

  -- -------------------------------------------------------------------- E ---
  IF to_regprocedure('public.registrar_exportacion(text,jsonb,integer)') IS NULL THEN
    v_fallas := v_fallas || text 'E · no existe registrar_exportacion(text, jsonb, integer)';
  ELSE
    v_t := pg_temp.intenta('authenticated', v_adm, 1,
      'SELECT public.registrar_exportacion(''reporte.ventas_clientes'', ''{"desde":"2026-12-01","hasta":"2026-12-17"}''::jsonb, 42)::text');
    IF v_t NOT LIKE 'PASA %' THEN
      v_fallas := v_fallas || ('E1 · el admin no registró la exportación: ' || v_t);
    ELSE
      SELECT * INTO v_row FROM audit_logs WHERE id = substr(v_t, 6)::uuid;
      IF v_row.accion IS DISTINCT FROM 'EXPORT' OR v_row.tabla IS DISTINCT FROM 'exportaciones'
         OR v_row.registro_id IS DISTINCT FROM 'reporte.ventas_clientes'
         OR v_row.usuario_id IS DISTINCT FROM v_adm OR v_row.sucursal_id IS DISTINCT FROM 1
         OR v_row.usuario_rol IS DISTINCT FROM 'admin'
         OR v_row.new_data IS DISTINCT FROM '{"recurso":"reporte.ventas_clientes","filtros":{"desde":"2026-12-01","hasta":"2026-12-17"},"filas":42}'::jsonb
         OR v_row.ip_address IS DISTINCT FROM '203.0.113.7'::inet
         OR v_row.user_agent IS DISTINCT FROM 'ensayo-1802' THEN
        v_fallas := v_fallas || format('E1 · la fila de la exportación: %s', to_jsonb(v_row) - 'old_data');
      END IF;
      -- E4: inmutable, como las otras.
      v_t := pg_temp.directo(format('UPDATE public.audit_logs SET new_data = ''{}'' WHERE id = %L', v_row.id));
      IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('E4 · se editó la fila de la exportación: ' || v_t); END IF;
    END IF;
    IF has_function_privilege('anon', 'public.registrar_exportacion(text,jsonb,integer)', 'EXECUTE')
       OR NOT has_function_privilege('authenticated', 'public.registrar_exportacion(text,jsonb,integer)', 'EXECUTE') THEN
      v_fallas := v_fallas || text 'E2 · EXECUTE de registrar_exportacion distinto de authenticated sin anon';
    END IF;
    v_t := pg_temp.intenta('anon', NULL, NULL, 'SELECT public.registrar_exportacion(''x'', ''{}''::jsonb, 1)::text');
    IF v_t NOT LIKE '42501 %' THEN v_fallas := v_fallas || ('E2 · anon la llamó: ' || v_t); END IF;
    v_t := pg_temp.intenta('authenticated', v_adm, 1, 'SELECT public.registrar_exportacion(''Reporte con espacios'', ''{}''::jsonb, 1)::text');
    IF v_t NOT LIKE '22023 %' THEN v_fallas := v_fallas || ('E3 · un recurso con espacios: ' || v_t); END IF;
    v_t := pg_temp.intenta('authenticated', v_adm, 1, 'SELECT public.registrar_exportacion(''reporte.x'', ''[1,2]''::jsonb, 1)::text');
    IF v_t NOT LIKE '22023 %' THEN v_fallas := v_fallas || ('E3 · filtros que no son objeto: ' || v_t); END IF;
    v_t := pg_temp.intenta('authenticated', v_adm, 1,
      format('SELECT public.registrar_exportacion(''reporte.x'', %L::jsonb, 1)::text', jsonb_build_object('x', repeat('a', 5000))));
    IF v_t NOT LIKE '22023 %' THEN v_fallas := v_fallas || ('E3 · filtros de más de 4 KB: ' || v_t); END IF;
    v_t := pg_temp.intenta('authenticated', v_adm, 1, 'SELECT public.registrar_exportacion(''reporte.x'', ''{}''::jsonb, -1)::text');
    IF v_t NOT LIKE '22023 %' THEN v_fallas := v_fallas || ('E3 · filas negativas: ' || v_t); END IF;
  END IF;

  RAISE EXCEPTION USING ERRCODE = 'P0098';
 EXCEPTION WHEN SQLSTATE 'P0098' THEN NULL;
 END;

  IF cardinality(v_fallas) = 0 THEN
    RAISE EXCEPTION 'ENSAYO OK #1802 (audit_logs inmutable y exportaciones) · %', array_to_string(v_notas, ' | ');
  ELSE
    RAISE EXCEPTION E'ENSAYO FALLÓ #1802 (% fallas, todo revertido):\n- %\nnotas: %',
      cardinality(v_fallas), array_to_string(v_fallas, E'\n- '), array_to_string(v_notas, ' | ');
  END IF;
END
$ensayo$;
