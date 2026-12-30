-- =========================================================================
-- 622 · EL HISTORIAL: LO QUE HOY CAMBIA SIN RASTRO, Y LA PANTALLA QUE LO MUESTRA (sobre la 613)
--
-- Se aplica en LF. Ensayo: scripts/test-historial-y-rastro.sql (sin esta migración falla).
--
-- Decisión del dueño (29/12): todos los admins ven «quién hizo qué», de sus sucursales y sólo para mirar.
--
-- 1 · El rastro que faltaba. audit_cambios_en_bloque() anota lo que cambia en politicas_comerciales,
--     comision_pct_vigencias, perfil_roles, usuario_sucursales, grupos_precio, grupo_precio_productos,
--     cliente_descuentos_categoria, proveedores, zonas y preventista_zonas. Va por SENTENCIA y no por fila:
--     una carga de 1.000 renglones deja una fila de auditoría con los 1.000 adentro, no 1.000 filas que no
--     se borran en 24 meses. La función común (audit_log_changes) no sirve acá: pide una columna id, que
--     politicas_comerciales no tiene (guardar la configuración fallaría).
-- 2 · Quién lee el registro. Una fila de perfiles es de la sucursal de la persona a la que se le cambió algo,
--     no de donde estaba parado quien lo cambió; lo que no es de ninguna sucursal lo ve el admin de todas. La
--     misma regla (_audit_fila_visible) rige la lectura por REST y la pantalla.
-- 3 · historial_cambios(): el registro en palabras, un renglón por guardado, de a 50. Sólo admin.
--     _historial_familia() dice qué filas del registro son para mostrar; es el predicado del índice
--     audit_logs_historial: SI CAMBIA ESA FUNCIÓN, HAY QUE HACER REINDEX DE ESE ÍNDICE en la misma migración.
--
-- Una sucursal con su fila de politicas_comerciales ya no se puede borrar (su borrado se anota con esa sucursal,
-- y el registro no se borra): se desactiva, como cualquier otra con historia.
--
-- La app publicada sigue igual con esta base (nadie lee audit_logs desde la app).
--
-- LOCKS: CREATE TRIGGER sobre diez tablas chicas (SHARE ROW EXCLUSIVE, breve) y un índice sobre audit_logs,
-- que frena las escrituras mientras se arma (segundos): aplicar fuera del horario de trabajo.
--
-- Revertir: DROP de los triggers audit_bloque_*, de historial_cambios, del índice audit_logs_historial, de las
-- funciones _historial_* y audit_cambios_en_bloque; la policy mt_audit_logs_select de antes:
--   USING ((SELECT es_admin()) AND sucursal_id = (SELECT current_sucursal_id())
--          AND (NOT _audit_tabla_de_personal(tabla) OR (SELECT es_admin_de_todas_las_sucursales())))
-- y DROP de _audit_fila_visible, _audit_tablas_de_todas, _audit_mis_sucursales y _audit_mis_perfiles. Las filas ya anotadas quedan.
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
-- 1 · El rastro que faltaba.
-- ---------------------------------------------------------------------------
-- Argumentos del trigger (listas separadas por coma):
--   0 · la clave de la fila, para emparejar el antes y el después de un UPDATE;
--   1 · la columna que va en registro_id (la que se busca: la condición, el cliente, el usuario);
--   2 · columnas que un UPDATE anota siempre, para saber de qué era el cambio;
--   3 · columnas que no son un cambio. Las fechas y el autor de la modificación nunca lo son.
CREATE FUNCTION public.audit_cambios_en_bloque()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  -- Tope de renglones por fila de auditoría: los que siguen van en otra. No se pierde ninguno.
  c_tanda    constant integer := 1000;
  v_clave    text[] := string_to_array(TG_ARGV[0], ',');
  v_registro text   := TG_ARGV[1];
  v_siempre  text[] := string_to_array(TG_ARGV[2], ',');
  v_ignora   text[] := ARRAY['created_at', 'updated_at', 'actualizado_en', 'actualizado_por']
                       || string_to_array(TG_ARGV[3], ',');
  v_filas    jsonb[];
  v_actual   bigint;
  v_usuario  uuid;
  v_email    text;
  v_rol      text;
BEGIN
  -- El SQL que nombra una tabla de transición ausente no compila: cada evento tiene la suya.
  IF TG_OP = 'INSERT' THEN
    SELECT array_agg(jsonb_build_object('n', to_jsonb(n))) INTO v_filas FROM filas_nuevas n;
  ELSIF TG_OP = 'DELETE' THEN
    SELECT array_agg(jsonb_build_object('o', to_jsonb(o))) INTO v_filas FROM filas_viejas o;
  ELSE
    SELECT array_agg(jsonb_build_object('o', o.j, 'n', n.j)) INTO v_filas
      FROM (SELECT x.j, (SELECT jsonb_agg(x.j->c ORDER BY c) FROM unnest(v_clave) c) AS k
              FROM (SELECT to_jsonb(f) AS j FROM filas_viejas f) x) o
      FULL JOIN (SELECT x.j, (SELECT jsonb_agg(x.j->c ORDER BY c) FROM unnest(v_clave) c) AS k
                   FROM (SELECT to_jsonb(f) AS j FROM filas_nuevas f) x) n ON n.k = o.k
     WHERE (o.j - v_ignora) IS DISTINCT FROM (n.j - v_ignora);
  END IF;
  IF v_filas IS NULL THEN
    RETURN NULL;
  END IF;

  v_usuario := auth.uid();
  IF v_usuario IS NOT NULL THEN
    SELECT u.email INTO v_email FROM auth.users u WHERE u.id = v_usuario;
    SELECT p.rol INTO v_rol FROM perfiles p WHERE p.id = v_usuario;
  END IF;
  v_actual := public.current_sucursal_id();

  INSERT INTO audit_logs (tabla, registro_id, accion, old_data, new_data, campos_modificados,
                          usuario_id, usuario_email, usuario_rol, sucursal_id)
  SELECT TG_TABLE_NAME,
         CASE WHEN count(DISTINCT t.registro) = 1 THEN min(t.registro) ELSE 'varios' END,
         TG_OP,
         CASE WHEN TG_OP = 'INSERT' THEN NULL
              WHEN count(*) = 1 THEN (array_agg(t.o))[1]
              ELSE jsonb_build_object('renglones', jsonb_agg(t.o ORDER BY t.i)) END,
         CASE WHEN TG_OP = 'DELETE' THEN NULL
              WHEN count(*) = 1 THEN (array_agg(t.n))[1]
              ELSE jsonb_build_object('renglones', jsonb_agg(t.n ORDER BY t.i)) END,
         CASE WHEN TG_OP = 'UPDATE' THEN
           ARRAY(SELECT DISTINCT c FROM jsonb_array_elements_text(jsonb_agg(t.campos)) WITH ORDINALITY e(l, x),
                        jsonb_array_elements_text(e.l::jsonb) c ORDER BY c) END,
         v_usuario, v_email, v_rol, t.sucursal
    FROM (
      SELECT f.i, f.registro, f.sucursal, m.campos,
             -- Un UPDATE anota lo que cambió y de qué era; un alta o una baja, la fila entera.
             CASE WHEN TG_OP = 'UPDATE' THEN (SELECT jsonb_object_agg(k, f.o->k) FROM jsonb_array_elements_text(m.campos || to_jsonb(v_siempre)) k)
                  ELSE f.o END AS o,
             CASE WHEN TG_OP = 'UPDATE' THEN (SELECT jsonb_object_agg(k, f.n->k) FROM jsonb_array_elements_text(m.campos || to_jsonb(v_siempre)) k)
                  ELSE f.n END AS n,
             (row_number() OVER (PARTITION BY f.sucursal ORDER BY f.i) - 1) / c_tanda AS tanda
        FROM (SELECT e.i, NULLIF(e.f->'o', 'null'::jsonb) AS o, NULLIF(e.f->'n', 'null'::jsonb) AS n,
                     COALESCE(e.f->'n'->>v_registro, e.f->'o'->>v_registro) AS registro,
                     -- La sucursal de la fila; si la tabla no tiene, la de su cliente (también si se está
                     -- borrando con él: entonces la activa).
                     COALESCE((e.f->'n'->>'sucursal_id')::bigint, (e.f->'o'->>'sucursal_id')::bigint,
                              (SELECT c.sucursal_id FROM clientes c
                                WHERE c.id = COALESCE(e.f->'n'->>'cliente_id', e.f->'o'->>'cliente_id')::bigint),
                              v_actual) AS sucursal
                FROM unnest(v_filas) WITH ORDINALITY AS e(f, i)) f
       CROSS JOIN LATERAL (
         SELECT COALESCE(jsonb_agg(k ORDER BY k), '[]'::jsonb) AS campos
           FROM jsonb_object_keys(COALESCE(f.n, f.o)) k
          WHERE TG_OP = 'UPDATE' AND k <> ALL (v_ignora) AND f.o->k IS DISTINCT FROM f.n->k) m
    ) t
   GROUP BY t.sucursal, t.tanda;

  RETURN NULL;
END
$function$;

COMMENT ON FUNCTION public.audit_cambios_en_bloque() IS
  'Auditoría por sentencia: una fila de audit_logs por guardado (y por sucursal, de a 1.000 renglones), con el antes y el después. Un renglón va suelto en old_data/new_data; varios, en su clave «renglones». Un guardado que sólo mueve la fecha de modificación no anota nada.';

-- La invoca el executor: nadie la llama.
REVOKE ALL ON FUNCTION public.audit_cambios_en_bloque() FROM PUBLIC, anon, authenticated;

DO $triggers$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      -- tabla,                         clave,                       registro_id,        siempre,                              no es un cambio
      ('politicas_comerciales',        'sucursal_id',               'sucursal_id',      '',                                   ''),
      ('comision_pct_vigencias',       'sucursal_id,vigente_desde', 'sucursal_id',      'vigente_desde',                      'usuario_id'),
      ('perfil_roles',                 'id',                        'usuario_id',       'usuario_id,sucursal_id,rol',         'created_by'),
      -- es_default lo mueve cada uno al elegir la sucursal en la que trabaja: no es un permiso.
      ('usuario_sucursales',           'id',                        'usuario_id',       'usuario_id,sucursal_id',             'es_default'),
      ('grupos_precio',                'id',                        'id',               'id',                                 ''),
      ('grupo_precio_productos',       'id',                        'grupo_precio_id',  'grupo_precio_id,producto_id',        ''),
      ('cliente_descuentos_categoria', 'id',                        'cliente_id',       'cliente_id,categoria',               ''),
      ('proveedores',                  'id',                        'id',               'id',                                 ''),
      ('zonas',                        'id',                        'id',               'id',                                 ''),
      ('preventista_zonas',            'id',                        'zona_id',          'zona_id,perfil_id',                  '')
    ) AS t(tabla, clave, registro, siempre, ignora)
  LOOP
    EXECUTE format('CREATE TRIGGER audit_bloque_insert AFTER INSERT ON public.%I REFERENCING NEW TABLE AS filas_nuevas FOR EACH STATEMENT EXECUTE FUNCTION public.audit_cambios_en_bloque(%L, %L, %L, %L)',
                   r.tabla, r.clave, r.registro, r.siempre, r.ignora);
    EXECUTE format('CREATE TRIGGER audit_bloque_update AFTER UPDATE ON public.%I REFERENCING OLD TABLE AS filas_viejas NEW TABLE AS filas_nuevas FOR EACH STATEMENT EXECUTE FUNCTION public.audit_cambios_en_bloque(%L, %L, %L, %L)',
                   r.tabla, r.clave, r.registro, r.siempre, r.ignora);
    EXECUTE format('CREATE TRIGGER audit_bloque_delete AFTER DELETE ON public.%I REFERENCING OLD TABLE AS filas_viejas FOR EACH STATEMENT EXECUTE FUNCTION public.audit_cambios_en_bloque(%L, %L, %L, %L)',
                   r.tabla, r.clave, r.registro, r.siempre, r.ignora);
  END LOOP;
END
$triggers$;

-- ---------------------------------------------------------------------------
-- 2 · Quién lee el registro.
-- ---------------------------------------------------------------------------
-- Las sucursales del admin que llama. NULL si no es un admin con una sucursal activa.
CREATE FUNCTION public._audit_mis_sucursales()
 RETURNS bigint[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
  SELECT CASE WHEN public.es_admin() AND public.current_sucursal_id() IS NOT NULL THEN
    ARRAY(SELECT us.sucursal_id FROM usuario_sucursales us WHERE us.usuario_id = auth.uid()) END;
$function$;

-- Las personas que comparten alguna sucursal con él, como texto: el registro_id.
CREATE FUNCTION public._audit_mis_perfiles()
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
  SELECT ARRAY(SELECT DISTINCT us.usuario_id::text FROM usuario_sucursales us
                WHERE public.es_admin() AND us.sucursal_id = ANY (public._audit_mis_sucursales()));
$function$;

-- Las tablas que son sólo del admin de todas: sueldos y personal, y los rubros de gasto (son de toda la empresa).
CREATE FUNCTION public._audit_tablas_de_todas()
 RETURNS text[]
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $function$
  SELECT ARRAY(SELECT c.relname::text FROM pg_catalog.pg_class c
                WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
                  AND (c.relname = 'gasto_rubros' OR public._audit_tabla_de_personal(c.relname::text)));
$function$;

-- La regla, una sola para el REST y la pantalla. Recibe lo del que llama ya resuelto, así se calcula una vez
-- por consulta y no una vez por fila. No lee ninguna tabla y va sin SET a propósito: con SET, cada fila
-- costaba 100 veces más y un filtro de dos años pasaba los 8 segundos.
CREATE FUNCTION public._audit_fila_visible(
  p_tabla text, p_registro_id text, p_sucursal_id bigint,
  p_todas boolean, p_mis_sucursales bigint[], p_mis_perfiles text[], p_de_todas text[])
 RETURNS boolean
 LANGUAGE plpgsql
 IMMUTABLE
AS $function$
BEGIN
  IF p_mis_sucursales IS NULL OR p_de_todas IS NULL THEN
    RETURN false;
  END IF;
  IF p_todas THEN
    -- El de todas las activas: una fila de una sucursal que no es suya (una inactiva) sigue sin verse.
    RETURN p_sucursal_id IS NULL OR p_tabla = 'perfiles' OR p_tabla LIKE 'empleado%' OR p_tabla = ANY (p_de_todas)
        OR p_sucursal_id = ANY (p_mis_sucursales);
  END IF;
  IF p_sucursal_id IS NULL OR p_tabla LIKE 'empleado%' OR p_tabla = ANY (p_de_todas) THEN
    RETURN false;
  END IF;
  -- La ficha de una persona es de las sucursales de ESA persona, haya estado parado donde haya estado el que
  -- la cambió.
  IF p_tabla = 'perfiles' THEN
    RETURN COALESCE(p_registro_id = ANY (p_mis_perfiles), false);
  END IF;
  RETURN p_sucursal_id = ANY (p_mis_sucursales);
END
$function$;

REVOKE ALL ON FUNCTION public._audit_mis_sucursales() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public._audit_mis_perfiles() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public._audit_tablas_de_todas() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public._audit_fila_visible(text, text, bigint, boolean, bigint[], text[], text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._audit_mis_sucursales() TO authenticated;
GRANT EXECUTE ON FUNCTION public._audit_mis_perfiles() TO authenticated;
GRANT EXECUTE ON FUNCTION public._audit_tablas_de_todas() TO authenticated;
GRANT EXECUTE ON FUNCTION public._audit_fila_visible(text, text, bigint, boolean, bigint[], text[], text[]) TO authenticated;

DROP POLICY mt_audit_logs_select ON public.audit_logs;
CREATE POLICY mt_audit_logs_select ON public.audit_logs FOR SELECT TO authenticated
  USING (
    (SELECT public.es_admin())
    AND (SELECT public.current_sucursal_id()) IS NOT NULL
    AND public._audit_fila_visible(tabla, registro_id, sucursal_id,
          (SELECT public.es_admin_de_todas_las_sucursales()),
          (SELECT public._audit_mis_sucursales()),
          (SELECT public._audit_mis_perfiles()),
          (SELECT public._audit_tablas_de_todas()))
  );

-- ---------------------------------------------------------------------------
-- 3 · Qué se muestra.
-- ---------------------------------------------------------------------------
-- De qué es una fila del registro, o NULL si no es para mostrar (un saldo que se movió, el stock, los
-- pedidos). Es el predicado del índice audit_logs_historial: si cambia, REINDEX en la misma migración.
-- Sin SET a propósito: así el planner la abre y usa el índice. Compara el antes con el después, no mira si la
-- clave está: hasta la 055 un UPDATE anotaba la fila entera, y toda baja de stock parecía un cambio de precio.
CREATE FUNCTION public._historial_familia(p_tabla text, p_accion text, p_old jsonb, p_new jsonb)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE p_tabla
    WHEN 'pagos' THEN CASE WHEN p_accion = 'DELETE' THEN 'cobro_borrado'
                           WHEN p_accion = 'UPDATE' AND 
                                (p_old->'forma_pago' IS DISTINCT FROM p_new->'forma_pago' OR p_old->'fecha' IS DISTINCT FROM p_new->'fecha' OR p_old->'usuario_id' IS DISTINCT FROM p_new->'usuario_id' OR p_old->'redondeo' IS DISTINCT FROM p_new->'redondeo') THEN 'cobro_corregido' END
    WHEN 'productos' THEN CASE WHEN p_accion = 'UPDATE' AND p_old->'precio' IS DISTINCT FROM p_new->'precio' THEN 'precio' END
    WHEN 'grupos_precio' THEN 'mayorista'
    WHEN 'grupo_precio_productos' THEN 'mayorista'
    WHEN 'grupo_precio_escalas' THEN 'mayorista'
    WHEN 'grupo_precio_escala_minimos' THEN 'mayorista'
    WHEN 'cliente_descuentos_categoria' THEN 'descuento'
    WHEN 'combos' THEN 'combo'
    WHEN 'combo_componentes' THEN 'combo'
    WHEN 'promociones' THEN CASE WHEN p_accion <> 'UPDATE' OR 
                                   (p_old->'nombre' IS DISTINCT FROM p_new->'nombre' OR p_old->'activo' IS DISTINCT FROM p_new->'activo' OR p_old->'fecha_inicio' IS DISTINCT FROM p_new->'fecha_inicio'
                                    OR p_old->'fecha_fin' IS DISTINCT FROM p_new->'fecha_fin' OR p_old->'limite_usos' IS DISTINCT FROM p_new->'limite_usos' OR p_old->'producto_regalo_id' IS DISTINCT FROM p_new->'producto_regalo_id') THEN 'promocion' END
    WHEN 'perfiles' THEN 'usuario'
    WHEN 'perfil_roles' THEN 'usuario'
    WHEN 'usuario_sucursales' THEN 'usuario'
    WHEN 'politicas_comerciales' THEN 'configuracion'
    WHEN 'exportaciones' THEN 'descarga'
    WHEN 'zonas' THEN 'zona'
    WHEN 'preventista_zonas' THEN 'zona'
    WHEN 'proveedores' THEN 'proveedor'
    WHEN 'gastos' THEN 'gasto'
    WHEN 'gasto_rubros' THEN 'gasto_rubro'
    WHEN 'empleados' THEN 'empleado'
    WHEN 'empleado_arreglos' THEN 'empleado'
    WHEN 'empleado_liquidaciones' THEN 'liquidacion'
  END;
$function$;

CREATE FUNCTION public._historial_tipo(p_familia text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  -- Con la familia nombrada una sola vez, el planner la abre.
  SELECT CASE p_familia
    WHEN 'cobro_borrado' THEN 'cobros'      WHEN 'cobro_corregido' THEN 'cobros'
    WHEN 'precio' THEN 'precios'            WHEN 'mayorista' THEN 'precios'
    WHEN 'descuento' THEN 'precios'         WHEN 'combo' THEN 'precios'
    WHEN 'promocion' THEN 'precios'         WHEN 'usuario' THEN 'permisos'
    WHEN 'configuracion' THEN 'configuracion'
    WHEN 'descarga' THEN 'descargas'
    WHEN 'zona' THEN 'zonas_y_proveedores'  WHEN 'proveedor' THEN 'zonas_y_proveedores'
    WHEN 'gasto' THEN 'personal_y_gastos'   WHEN 'gasto_rubro' THEN 'personal_y_gastos'
    WHEN 'empleado' THEN 'personal_y_gastos' WHEN 'liquidacion' THEN 'personal_y_gastos'
  END;
$function$;

CREATE INDEX audit_logs_historial ON public.audit_logs (created_at DESC)
  WHERE public._historial_familia(tabla, accion, old_data, new_data) IS NOT NULL;

-- De acá en adelante, las internas van sin SET: sólo las llama historial_cambios, que lo fija, y con SET cada
-- llamada replanificaba (un guardado de 300 precios tardaba segundos en abrirse).

-- Una fila como está hoy; si ya no existe, como estaba al borrarse. Un UPDATE anota sólo lo que cambió: de qué
-- condición era una escala, o de quién un cobro, sale de acá.
CREATE FUNCTION public._historial_fila(p_tabla text, p_id text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v jsonb;
BEGIN
  IF p_id IS NULL OR p_id = 'varios' THEN
    RETURN NULL;
  END IF;
  CASE p_tabla
    WHEN 'pagos'                       THEN SELECT to_jsonb(x) INTO v FROM pagos x WHERE x.id = p_id::bigint;
    WHEN 'gastos'                      THEN SELECT to_jsonb(x) INTO v FROM gastos x WHERE x.id = p_id::bigint;
    WHEN 'grupo_precio_escalas'        THEN SELECT to_jsonb(x) INTO v FROM grupo_precio_escalas x WHERE x.id = p_id::bigint;
    WHEN 'grupo_precio_escala_minimos' THEN SELECT to_jsonb(x) INTO v FROM grupo_precio_escala_minimos x WHERE x.id = p_id::bigint;
    WHEN 'combo_componentes'           THEN SELECT to_jsonb(x) INTO v FROM combo_componentes x WHERE x.id = p_id::bigint;
    WHEN 'empleado_arreglos'           THEN SELECT to_jsonb(x) INTO v FROM empleado_arreglos x WHERE x.id = p_id::bigint;
    WHEN 'empleado_liquidaciones'      THEN SELECT to_jsonb(x) INTO v FROM empleado_liquidaciones x WHERE x.id = p_id::bigint;
  END CASE;
  IF v IS NULL THEN
    SELECT a.old_data INTO v FROM audit_logs a
     WHERE a.tabla = p_tabla AND a.registro_id = p_id AND a.accion = 'DELETE'
     ORDER BY a.created_at DESC LIMIT 1;
  END IF;
  RETURN v;
END
$function$;

-- El nombre de hoy de algo; si ya no existe, el que tenía al borrarse.
CREATE FUNCTION public._historial_nombre(p_que text, p_id text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v text;
  t text;
BEGIN
  IF p_id IS NULL THEN
    RETURN NULL;
  END IF;
  CASE p_que
    WHEN 'usuario'     THEN t := 'perfiles';      SELECT x.nombre INTO v FROM perfiles x WHERE x.id = p_id::uuid;
    WHEN 'producto'    THEN t := 'productos';     SELECT x.nombre INTO v FROM productos x WHERE x.id = p_id::bigint;
    WHEN 'cliente'     THEN t := 'clientes';      SELECT COALESCE(NULLIF(btrim(x.nombre_fantasia), ''), x.razon_social) INTO v FROM clientes x WHERE x.id = p_id::bigint;
    WHEN 'zona'        THEN t := 'zonas';         SELECT x.nombre INTO v FROM zonas x WHERE x.id = p_id::bigint;
    WHEN 'proveedor'   THEN t := 'proveedores';   SELECT x.nombre INTO v FROM proveedores x WHERE x.id = p_id::bigint;
    WHEN 'condicion'   THEN t := 'grupos_precio'; SELECT x.nombre INTO v FROM grupos_precio x WHERE x.id = p_id::bigint;
    WHEN 'categoria'   THEN t := 'categorias';    SELECT x.nombre INTO v FROM categorias x WHERE x.id = p_id::bigint;
    WHEN 'combo'       THEN t := 'combos';        SELECT x.nombre INTO v FROM combos x WHERE x.id = p_id::bigint;
    WHEN 'promocion'   THEN t := 'promociones';   SELECT x.nombre INTO v FROM promociones x WHERE x.id = p_id::bigint;
    WHEN 'gasto_rubro' THEN t := 'gasto_rubros';  SELECT x.nombre INTO v FROM gasto_rubros x WHERE x.id = p_id::bigint;
    WHEN 'empleado'    THEN t := 'empleados';     SELECT x.nombre INTO v FROM empleados x WHERE x.id = p_id::bigint;
    WHEN 'vehiculo'    THEN t := 'vehiculos';     SELECT x.patente INTO v FROM vehiculos x WHERE x.id = p_id::bigint;
    WHEN 'sucursal'    THEN                       SELECT x.nombre INTO v FROM sucursales x WHERE x.id = p_id::bigint;
  END CASE;
  IF v IS NULL AND t IS NOT NULL THEN
    SELECT COALESCE(a.old_data->>'nombre', a.old_data->>'nombre_fantasia', a.old_data->>'patente',
                    (SELECT r->>'nombre' FROM jsonb_array_elements(a.old_data->'renglones') r WHERE r->>'id' = p_id)) INTO v
      FROM audit_logs a
     WHERE a.tabla = t AND a.registro_id IN (p_id, 'varios') AND a.accion = 'DELETE'
       AND (a.registro_id = p_id OR a.old_data->'renglones' @> jsonb_build_array(jsonb_build_object('id', p_id::bigint)))
     ORDER BY a.created_at DESC
     LIMIT 1;
  END IF;
  RETURN v;
END
$function$;

-- Un valor en palabras. NULL es «no tenía».
CREATE FUNCTION public._historial_valor(p_formato text, p_valor jsonb)
 RETURNS text
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v text := p_valor #>> '{}';
BEGIN
  IF v IS NULL OR btrim(v) = '' THEN
    RETURN NULL;
  END IF;
  RETURN CASE p_formato
    WHEN 'plata'    THEN '$ ' || regexp_replace(translate(to_char(v::numeric, 'FM999,999,999,990.00'), ',.', '.,'), ',00$', '')
    WHEN 'pct'      THEN translate(trim_scale(v::numeric)::text, '.', ',') || ' %'
    WHEN 'numero'   THEN translate(trim_scale(v::numeric)::text, '.', ',')
    WHEN 'fecha'    THEN to_char(v::date, 'DD/MM/YYYY')
    WHEN 'mes'      THEN to_char(v::date, 'MM/YYYY')
    WHEN 'si_no'    THEN CASE WHEN v::boolean THEN 'Sí' ELSE 'No' END
    WHEN 'rol'      THEN COALESCE('{"admin": "Administrador", "encargado": "Encargado", "preventista": "Preventista", "transportista": "Transportista", "deposito": "Depósito"}'::jsonb->>v, v)
    WHEN 'minimo'   THEN COALESCE('{"bloquear": "No deja vender", "cargo": "Cobra el envío", "escalas": "Por escalas de envío"}'::jsonb->>v, v)
    WHEN 'forma'    THEN lower(replace(v, '_', ' '))
    WHEN 'texto'    THEN left(v, 200)
    ELSE COALESCE(public._historial_nombre(p_formato, v), 'n.º ' || v)
  END;
END
$function$;

-- Qué columnas se muestran y cómo se llaman. Una que no está acá no se muestra.
CREATE FUNCTION public._historial_datos(p_tabla text)
 RETURNS TABLE (orden integer, campo text, etiqueta text, formato text)
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT d.orden, d.campo, d.etiqueta, d.formato FROM (VALUES
    ('productos', 1, 'precio', 'Precio', 'plata'),
    ('pagos', 1, 'forma_pago', 'Forma de pago', 'forma'),
    ('pagos', 2, 'fecha', 'Fecha', 'fecha'),
    ('pagos', 3, 'usuario_id', 'Caja de', 'usuario'),
    ('pagos', 4, 'monto', 'Monto', 'plata'),
    ('pagos', 5, 'redondeo', 'Redondeo', 'plata'),
    ('grupos_precio', 1, 'nombre', 'Nombre', 'texto'),
    ('grupos_precio', 2, 'descripcion', 'Descripción', 'texto'),
    ('grupos_precio', 3, 'activo', 'Activa', 'si_no'),
    ('combos', 1, 'nombre', 'Nombre', 'texto'),
    ('combos', 2, 'precio', 'Precio', 'plata'),
    ('combos', 3, 'activo', 'Activo', 'si_no'),
    ('combos', 4, 'fecha_inicio', 'Desde', 'fecha'),
    ('combos', 5, 'fecha_fin', 'Hasta', 'fecha'),
    ('combos', 6, 'tope_combos', 'Tope por pedido', 'numero'),
    ('promociones', 1, 'nombre', 'Nombre', 'texto'),
    ('promociones', 2, 'activo', 'Activa', 'si_no'),
    ('promociones', 3, 'fecha_inicio', 'Desde', 'fecha'),
    ('promociones', 4, 'fecha_fin', 'Hasta', 'fecha'),
    ('promociones', 5, 'producto_regalo_id', 'Producto de regalo', 'producto'),
    ('promociones', 6, 'limite_usos', 'Límite de usos', 'numero'),
    ('perfiles', 1, 'nombre', 'Nombre', 'texto'),
    ('perfiles', 2, 'rol', 'Rol', 'rol'),
    ('perfiles', 3, 'activo', 'Activo', 'si_no'),
    ('perfiles', 4, 'email', 'Correo', 'texto'),
    ('perfiles', 5, 'zona', 'Zona', 'texto'),
    -- Las escribe la migración de las claves: nunca la clave, sólo que cambió.
    ('perfiles', 6, 'clave_provisoria', 'Clave provisoria', 'si_no'),
    ('perfiles', 7, 'clave', 'Clave', 'texto'),
    ('politicas_comerciales', 1, 'modo_minimo_pedido', 'Pedido por debajo del mínimo', 'minimo'),
    ('politicas_comerciales', 2, 'monto_minimo_pedido', 'Compra mínima', 'plata'),
    ('politicas_comerciales', 3, 'cargo_envio_pedido', 'Cargo de envío', 'plata'),
    ('politicas_comerciales', 4, 'monto_envio_gratis', 'Envío gratis desde', 'plata'),
    ('politicas_comerciales', 5, 'margen_redondeo_cobro', 'Redondeo del cobro', 'plata'),
    ('politicas_comerciales', 6, 'multiplo_redondeo_precio', 'Redondeo de los precios', 'plata'),
    ('politicas_comerciales', 7, 'comision_pct_preventista', 'Comisión del preventista', 'pct'),
    ('politicas_comerciales', 8, 'comision_pct_otros', 'Comisión del resto', 'pct'),
    ('politicas_comerciales', 9, 'comision_pct_simulacion', 'Comisión de la simulación', 'pct'),
    ('politicas_comerciales', 10, 'venta_empleados_cuenta_metas', 'La venta a empleados cuenta para las metas', 'si_no'),
    ('politicas_comerciales', 11, 'ventana_precio_anterior_horas', 'Horas que vale el precio anterior', 'numero'),
    ('politicas_comerciales', 12, 'dias_atras_fecha_pedido', 'Días hacia atrás para la fecha de un pedido', 'numero'),
    ('politicas_comerciales', 13, 'dias_alerta_vencimiento', 'Días para avisar un vencimiento', 'numero'),
    ('politicas_comerciales', 14, 'dias_critico_vencimiento', 'Días para un vencimiento crítico', 'numero'),
    ('politicas_comerciales', 15, 'mostrar_sin_stock', 'Mostrar productos sin stock', 'si_no'),
    ('politicas_comerciales', 16, 'combo_margen_minimo_pct', 'Margen mínimo de un combo', 'pct'),
    ('politicas_comerciales', 17, 'combo_descuento_maximo_pct', 'Descuento máximo de un combo', 'pct'),
    ('politicas_comerciales', 18, 'dias_aviso_transferencia', 'Días para avisar una transferencia sin verificar', 'numero'),
    ('politicas_comerciales', 19, 'alicuota_iibb_pct', 'Alícuota de Ingresos Brutos', 'pct'),
    ('politicas_comerciales', 20, 'cierra_cajas_desde', 'Cierra las cajas desde', 'fecha'),
    ('politicas_comerciales', 21, 'ruta_sale_mismo_dia', 'La ruta sale el mismo día', 'si_no'),
    -- Las tres que siguen las agregan otras migraciones: mientras la columna no existe, el renglón no aparece.
    ('politicas_comerciales', 22, 'dias_atras_cobro_encargado', 'Días hacia atrás para un cobro del encargado', 'numero'),
    ('politicas_comerciales', 23, 'contar_antes_de_ver', 'Contar la caja antes de ver cuánto tiene que haber', 'si_no'),
    ('politicas_comerciales', 24, 'dias_nota_compra_mes_anterior', 'Hasta qué día se carga una nota de compra del mes anterior', 'numero'),
    ('zonas', 1, 'nombre', 'Nombre', 'texto'),
    ('zonas', 2, 'activo', 'Activa', 'si_no'),
    ('proveedores', 1, 'nombre', 'Nombre', 'texto'),
    ('proveedores', 2, 'cuit', 'CUIT', 'texto'),
    ('proveedores', 3, 'direccion', 'Dirección', 'texto'),
    ('proveedores', 4, 'telefono', 'Teléfono', 'texto'),
    ('proveedores', 5, 'email', 'Correo', 'texto'),
    ('proveedores', 6, 'contacto', 'Contacto', 'texto'),
    ('proveedores', 7, 'notas', 'Notas', 'texto'),
    ('proveedores', 8, 'zona_id', 'Zona', 'zona'),
    ('proveedores', 9, 'activo', 'Activo', 'si_no'),
    ('gastos', 1, 'rubro_id', 'Rubro', 'gasto_rubro'),
    ('gastos', 2, 'fecha', 'Fecha', 'fecha'),
    ('gastos', 3, 'monto_total', 'Monto', 'plata'),
    ('gastos', 4, 'observacion', 'Observación', 'texto'),
    ('gastos', 5, 'comprobante_numero', 'Comprobante', 'texto'),
    ('gastos', 6, 'mes_imputado', 'Mes', 'mes'),
    ('gastos', 7, 'vehiculo_id', 'Vehículo', 'vehiculo'),
    ('gastos', 8, 'compartido', 'De todas las sucursales', 'si_no'),
    ('gastos', 9, 'motivo_anulacion', 'Anulado por', 'texto'),
    ('gasto_rubros', 1, 'nombre', 'Nombre', 'texto'),
    ('gasto_rubros', 2, 'grupo', 'Grupo', 'texto'),
    ('gasto_rubros', 3, 'activo', 'Activo', 'si_no'),
    ('empleados', 1, 'nombre', 'Nombre', 'texto'),
    ('empleados', 2, 'puesto', 'Puesto', 'texto'),
    ('empleados', 3, 'sucursal_id', 'Sucursal', 'sucursal'),
    ('empleados', 4, 'de_las_dos', 'De todas las sucursales', 'si_no'),
    ('empleados', 5, 'fecha_ingreso', 'Ingreso', 'fecha'),
    ('empleados', 6, 'usuario_id', 'Usuario', 'usuario'),
    ('empleados', 7, 'cliente_id', 'Cliente', 'cliente'),
    ('empleados', 8, 'vehiculo_id', 'Vehículo', 'vehiculo'),
    ('empleados', 9, 'activo', 'Activo', 'si_no'),
    ('empleados', 10, 'fecha_baja', 'Baja', 'fecha'),
    ('empleado_arreglos', 1, 'sueldo', 'Sueldo', 'plata'),
    ('empleado_arreglos', 2, 'frecuencia', 'Cobra', 'texto'),
    ('empleado_arreglos', 3, 'comisiona', 'Comisiona', 'si_no'),
    ('empleado_arreglos', 4, 'vigente_desde', 'Desde', 'fecha'),
    ('empleado_liquidaciones', 1, 'desde', 'Desde', 'fecha'),
    ('empleado_liquidaciones', 2, 'hasta', 'Hasta', 'fecha'),
    ('empleado_liquidaciones', 3, 'a_pagar', 'A pagar', 'plata'),
    ('empleado_liquidaciones', 4, 'pagado', 'Pagado', 'plata'),
    ('empleado_liquidaciones', 5, 'motivo_anulacion', 'Anulada por', 'texto'),
    ('empleado_liquidaciones', 6, 'pago_conservado', 'La plata ya se había entregado', 'si_no')
  ) AS d(tabla, orden, campo, etiqueta, formato)
  WHERE d.tabla = p_tabla;
$function$;

-- De qué o de quién es un renglón del registro (`entidad`), y la `clave` que empareja lo que se borró con lo que
-- se agregó en el mismo guardado (el descuento de un rubro, el dueño de una zona): en pantalla es un cambio, no
-- dos. Corre sobre todos los renglones de un guardado masivo: sólo busca lo que un UPDATE no trae.
CREATE FUNCTION public._historial_de_que(p_tabla text, p_registro_id text, p_v jsonb, OUT entidad text, OUT clave text)
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v jsonb := p_v;
  e jsonb;
BEGIN
  CASE
    WHEN p_tabla = 'grupo_precio_productos' THEN
      entidad := v->>'grupo_precio_id'; clave := v->>'producto_id';
    WHEN p_tabla = 'cliente_descuentos_categoria' THEN
      entidad := v->>'cliente_id'; clave := upper(v->>'categoria');
    WHEN p_tabla = 'preventista_zonas' THEN
      entidad := v->>'zona_id'; clave := 'preventista';
    WHEN p_tabla = 'perfil_roles' THEN
      entidad := v->>'usuario_id'; clave := concat_ws(' ', v->>'sucursal_id', v->>'rol');
    WHEN p_tabla = 'usuario_sucursales' THEN
      entidad := v->>'usuario_id'; clave := v->>'sucursal_id';
    WHEN p_tabla IN ('grupo_precio_escalas', 'grupo_precio_escala_minimos') THEN
      v := COALESCE(public._historial_fila(p_tabla, p_registro_id), '{}') || v;
      e := CASE WHEN p_tabla = 'grupo_precio_escalas' THEN v ELSE public._historial_fila('grupo_precio_escalas', v->>'escala_id') END;
      entidad := e->>'grupo_precio_id'; clave := concat_ws(' ', e->>'cantidad_minima', v->>'producto_id');
    WHEN p_tabla = 'combo_componentes' THEN
      v := COALESCE(public._historial_fila(p_tabla, p_registro_id), '{}') || v;
      entidad := v->>'combo_id'; clave := concat_ws(' ', 'p', v->>'producto_id', 'c', v->>'categoria_id');
    WHEN p_tabla IN ('empleado_arreglos', 'empleado_liquidaciones') THEN
      entidad := COALESCE(v->>'empleado_id', public._historial_fila(p_tabla, p_registro_id)->>'empleado_id'); clave := p_registro_id;
    WHEN p_tabla IN ('politicas_comerciales', 'exportaciones') THEN
      clave := p_registro_id;
    ELSE
      entidad := CASE WHEN p_registro_id = 'varios' THEN v->>'id' ELSE p_registro_id END; clave := entidad;
  END CASE;
END
$function$;

-- Un renglón abierto: cada dato con su antes y su después.
CREATE FUNCTION public._historial_detalle(p_tabla text, p_registro_id text, p_o jsonb, p_n jsonb, p_clave text)
 RETURNS TABLE (orden integer, dato text, antes text, despues text)
 LANGUAGE plpgsql
 STABLE
AS $function$
DECLARE
  v jsonb := COALESCE(p_n, p_o);
  s text;
BEGIN
  IF p_tabla = 'grupo_precio_productos' THEN
    RETURN QUERY SELECT 50, 'Producto'::text,
      CASE WHEN p_o IS NOT NULL THEN public._historial_valor('producto', p_o->'producto_id') END,
      CASE WHEN p_n IS NOT NULL THEN public._historial_valor('producto', p_n->'producto_id') END;
  ELSIF p_tabla = 'cliente_descuentos_categoria' THEN
    RETURN QUERY SELECT 1, v->>'categoria',
      public._historial_valor('pct', p_o->'descuento_porcentaje'), public._historial_valor('pct', p_n->'descuento_porcentaje');
  ELSIF p_tabla = 'preventista_zonas' THEN
    RETURN QUERY SELECT 50, 'Preventista'::text,
      public._historial_valor('usuario', p_o->'perfil_id'), public._historial_valor('usuario', p_n->'perfil_id');
  ELSIF p_tabla = 'perfil_roles' THEN
    s := COALESCE(public._historial_nombre('sucursal', v->>'sucursal_id'), v->>'sucursal_id');
    RETURN QUERY SELECT 60,
      CASE WHEN v->>'rol' = 'transportista' THEN 'Puede llevar la ruta en ' ELSE 'También es ' || (v->>'rol') || ' en ' END || s,
      CASE WHEN p_o IS NULL THEN 'No' ELSE 'Sí' END, CASE WHEN p_n IS NULL THEN 'No' ELSE 'Sí' END;
  ELSIF p_tabla = 'usuario_sucursales' THEN
    s := COALESCE(public._historial_nombre('sucursal', v->>'sucursal_id'), v->>'sucursal_id');
    RETURN QUERY SELECT 50, 'Trabaja en ' || s,
      CASE WHEN p_o IS NULL THEN 'No' ELSE 'Sí' END, CASE WHEN p_n IS NULL THEN 'No' ELSE 'Sí' END;
  ELSIF p_tabla = 'combo_componentes' THEN
    v := COALESCE(public._historial_fila(p_tabla, p_registro_id), '{}') || v;
    s := COALESCE(public._historial_valor('producto', v->'producto_id'), 'Rubro ' || public._historial_nombre('categoria', v->>'categoria_id'), 'Producto');
    RETURN QUERY SELECT 50, 'Lleva ' || s, public._historial_valor('numero', p_o->'cantidad') || ' u.', public._historial_valor('numero', p_n->'cantidad') || ' u.'
     WHERE p_o->'cantidad' IS DISTINCT FROM p_n->'cantidad';
  ELSIF p_tabla IN ('grupo_precio_escalas', 'grupo_precio_escala_minimos') THEN
    -- La clave es la cantidad de la escala y, en un mínimo, su producto.
    s := COALESCE('Desde ' || NULLIF(split_part(p_clave, ' ', 1), '') || ' u.', 'Escala');
    IF p_tabla = 'grupo_precio_escala_minimos' THEN
      s := s || ' · ' || COALESCE(public._historial_nombre('producto', NULLIF(split_part(p_clave, ' ', 2), '')), 'un producto');
    END IF;
    RETURN QUERY SELECT 20 + d.orden, s || d.etiqueta,
      public._historial_valor(d.formato, p_o->d.campo), public._historial_valor(d.formato, p_n->d.campo)
      FROM (VALUES (1, 'cantidad_minima', ': cantidad', 'numero'), (2, 'precio_unitario', ': precio', 'plata'),
                   (3, 'min_productos_distintos', ': productos distintos', 'numero'), (4, 'activo', ': activa', 'si_no'),
                   (5, 'cantidad_minima_por_item', ': mínimo', 'numero'),
                   (6, 'precio_unitario_override', ': precio', 'plata')) d(orden, campo, etiqueta, formato)
     WHERE p_o->d.campo IS DISTINCT FROM p_n->d.campo;
  ELSIF p_tabla = 'exportaciones' THEN
    RETURN QUERY SELECT 1, 'Archivo'::text, NULL::text, upper(v->'filtros'->>'archivo') WHERE v->'filtros' ? 'archivo';
  ELSE
    RETURN QUERY SELECT d.orden, d.etiqueta,
      public._historial_valor(d.formato, p_o->d.campo), public._historial_valor(d.formato, p_n->d.campo)
      FROM public._historial_datos(p_tabla) d
     WHERE p_o->d.campo IS DISTINCT FROM p_n->d.campo
       -- El título de un cobro borrado ya dice cuánto era y en qué.
       AND NOT (p_tabla = 'pagos' AND p_n IS NULL
                AND (d.campo IN ('monto', 'forma_pago') OR d.campo = 'redondeo' AND (p_o->>'redondeo')::numeric = 0))
       -- Se dice al anularla: en una liquidación nueva no hay nada que contar.
       AND NOT (d.campo = 'pago_conservado' AND p_o IS NULL);
  END IF;
END
$function$;

-- De quién era un cobro, cuánto y de qué boleta: «Kiosco Sol, $ 3.000 en efectivo, boleta 50».
CREATE FUNCTION public._historial_cobro(p_id text, p_o jsonb)
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
  -- Un cobro borrado trae la fila entera; en uno corregido, lo que no cambió sale del cobro de hoy o, si después
  -- se borró, de como estaba al borrarse. Si no se sabe, no se inventa.
  SELECT COALESCE(public._historial_nombre('cliente', x.j->>'cliente_id'), 'un cliente')
         || COALESCE(': ' || public._historial_valor('plata', x.j->'monto'), '')
         || COALESCE(' en ' || public._historial_valor('forma', x.j->'forma_pago'), '')
         || COALESCE(', boleta ' || (x.j->>'pedido_id'), CASE WHEN x.j ? 'pedido_id' THEN ', a cuenta' ELSE '' END)
    FROM (SELECT COALESCE(p_o, public._historial_fila('pagos', p_id), '{}'::jsonb) AS j) x;
$function$;

-- «Combustible, $ 777».
CREATE FUNCTION public._historial_gasto(p_id text, p_o jsonb)
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
  SELECT COALESCE(public._historial_nombre('gasto_rubro', x.j->>'rubro_id'), 'un rubro borrado')
         || COALESCE(': ' || public._historial_valor('plata', x.j->'monto_total'), '')
    FROM (SELECT COALESCE(public._historial_fila('gastos', p_id), p_o, '{}'::jsonb) AS j) x;
$function$;

-- El nombre de un archivo descargado, como lo llama la pantalla de donde sale.
CREATE FUNCTION public._historial_archivo(p_recurso text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT COALESCE('{
    "backup.json": "la copia de seguridad", "clientes.listado": "el listado de clientes",
    "clientes.cuenta_corriente_pendiente": "la cuenta corriente pendiente", "gastos.mes": "los gastos del mes",
    "pedidos.comandas": "las comandas", "pedidos.excel": "el listado de pedidos", "pedidos.hoja_ruta": "la hoja de ruta",
    "pedidos.orden_preparacion": "la orden de preparación", "pedidos.recibo": "un recibo",
    "productos.control_stock": "la planilla de control de stock", "productos.lista_precios": "la lista de precios",
    "rendiciones.excel": "las rendiciones", "reporte.analytics": "el reporte de análisis",
    "reporte.bonificaciones": "el reporte de bonificaciones", "reporte.cuentas_por_cobrar": "las cuentas por cobrar",
    "reporte.gerencial": "el reporte gerencial", "reporte.mermas": "el reporte de mermas",
    "reporte.rechazos": "el reporte de rechazos", "reporte.rentabilidad": "el reporte de rentabilidad",
    "reporte.valuacion_inventario": "la valuación del inventario", "reporte.ventas_clientes": "las ventas por cliente",
    "reporte.ventas_preventistas": "las ventas por preventista", "reporte.ventas_zonas": "las ventas por zona"
  }'::jsonb->>p_recurso, replace(replace(p_recurso, '.', ': '), '_', ' '));
$function$;

REVOKE ALL ON FUNCTION public._historial_familia(text, text, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._historial_tipo(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._historial_fila(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._historial_de_que(text, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._historial_nombre(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._historial_valor(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._historial_datos(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._historial_detalle(text, text, jsonb, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._historial_cobro(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._historial_gasto(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._historial_archivo(text) FROM PUBLIC, anon, authenticated;

-- La pantalla. Un renglón es un guardado: lo que una persona cambió de una vez (misma hora de transacción) y
-- de lo mismo. Página: hasta p_limite renglones anteriores a p_antes_de (el `cuando` del último que ya se ve).
CREATE FUNCTION public.historial_cambios(
  p_desde date DEFAULT NULL, p_hasta date DEFAULT NULL, p_tipo text DEFAULT NULL,
  p_usuario uuid DEFAULT NULL, p_sucursal bigint DEFAULT NULL,
  p_antes_de timestamptz DEFAULT NULL, p_limite integer DEFAULT 50)
 RETURNS TABLE (id text, cuando timestamptz, quien text, usuario_id uuid, sucursal_id bigint, sucursal text,
                tipo text, que text, cambios jsonb, cantidad bigint, es_baja boolean, renglones bigint, recortado boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  -- Cuántos renglones de un guardado se abren: 1.000, y 50 si los más nuevos de la página ya abrieron 3.000
  -- (abrir uno cuesta; una página de cincuenta listas de precios enteras pasaría el tope de 8 segundos).
  -- `cantidad` cuenta de cuántas cosas era y `renglones`, cuántos cambios tuvo: los dos sobre todo el guardado.
  c_detalle constant integer := 1000;
  c_minimo  constant integer := 50;
  c_pagina  constant integer := 3000;
  -- Las tablas cuya alta o baja es la de la cosa entera; el resto son sus partes.
  c_principales constant text[] := ARRAY['grupos_precio', 'combos', 'promociones', 'perfiles', 'zonas', 'proveedores',
                                         'gastos', 'gasto_rubros', 'empleados', 'empleado_liquidaciones'];
  -- Lo que cambia siempre al borrar y volver a agregar lo mismo.
  c_no_es_cambio constant text[] := ARRAY['id', 'escala_id', 'created_at', 'updated_at', 'created_by'];
  c_zona    constant text := 'America/Argentina/Tucuman';
  v_mias    bigint[] := public._audit_mis_sucursales();
  v_todas   boolean  := public.es_admin_de_todas_las_sucursales();
  v_gente   text[];
  v_de_todas text[] := public._audit_tablas_de_todas();
  v_desde   timestamptz;
  v_hasta   timestamptz;
BEGIN
  IF v_mias IS NULL THEN
    RAISE EXCEPTION 'El historial lo ve sólo un administrador' USING ERRCODE = '42501';
  END IF;
  IF p_sucursal IS NOT NULL AND NOT (p_sucursal = ANY (v_mias)) THEN
    RAISE EXCEPTION 'Esa sucursal no es tuya' USING ERRCODE = '42501';
  END IF;
  IF p_tipo IS NOT NULL AND p_tipo NOT IN ('cobros', 'precios', 'permisos', 'configuracion', 'descargas',
                                           'zonas_y_proveedores', 'personal_y_gastos') THEN
    RAISE EXCEPTION 'Tipo de cambio desconocido: %', p_tipo USING ERRCODE = '22023';
  END IF;
  -- Días argentinos: lo de las 22:30 es de ese día. Sin fechas, los últimos 30.
  v_hasta := (COALESCE(p_hasta, public._tablero_hoy()) + 1)::timestamp AT TIME ZONE c_zona;
  v_desde := COALESCE(p_desde, COALESCE(p_hasta, public._tablero_hoy()) - 30)::timestamp AT TIME ZONE c_zona;
  -- Con una sucursal pedida, lo de las personas de ésa.
  v_gente := CASE WHEN p_sucursal IS NULL THEN public._audit_mis_perfiles()
    ELSE ARRAY(SELECT us.usuario_id::text FROM usuario_sucursales us WHERE us.sucursal_id = p_sucursal) END;

  RETURN QUERY
  WITH pagina AS (
    SELECT DISTINCT a.created_at, a.usuario_id AS autor, public._historial_familia(a.tabla, a.accion, a.old_data, a.new_data) AS familia,
           -- Lo de una persona va junto aunque toque dos sucursales (se la pasa de una a otra).
           CASE WHEN public._historial_familia(a.tabla, a.accion, a.old_data, a.new_data) <> 'usuario' THEN a.sucursal_id END AS suc
      FROM audit_logs a
     WHERE public._historial_familia(a.tabla, a.accion, a.old_data, a.new_data) IS NOT NULL
       AND a.created_at >= v_desde AND a.created_at < LEAST(v_hasta, COALESCE(p_antes_de, 'infinity'))
       AND (p_tipo IS NULL OR public._historial_tipo(public._historial_familia(a.tabla, a.accion, a.old_data, a.new_data)) = p_tipo)
       AND (p_usuario IS NULL OR a.usuario_id = p_usuario)
       AND (p_sucursal IS NULL OR CASE WHEN a.tabla = 'perfiles' THEN a.registro_id = ANY (v_gente) ELSE a.sucursal_id = p_sucursal END)
       AND public._audit_fila_visible(a.tabla, a.registro_id, a.sucursal_id, v_todas, v_mias, v_gente, v_de_todas)
     ORDER BY a.created_at DESC
     -- Con empate: dos guardados de la misma transacción no se parten entre dos páginas.
     FETCH FIRST LEAST(GREATEST(COALESCE(p_limite, 50), 1), 200) ROWS WITH TIES
  ), filas AS (
    SELECT g.created_at, g.autor, g.familia, g.suc, a.id AS log, a.tabla, a.accion, a.registro_id, a.usuario_email, e.o, e.n,
           q.entidad, q.clave, row_number() OVER (PARTITION BY g.created_at, g.autor, g.familia, g.suc ORDER BY a.id, e.i) AS nro
      FROM pagina g
      JOIN audit_logs a ON a.created_at = g.created_at AND a.usuario_id IS NOT DISTINCT FROM g.autor
                       AND public._historial_familia(a.tabla, a.accion, a.old_data, a.new_data) = g.familia
                       AND (g.familia = 'usuario' OR a.sucursal_id IS NOT DISTINCT FROM g.suc)
                       AND (p_sucursal IS NULL OR CASE WHEN a.tabla = 'perfiles' THEN a.registro_id = ANY (v_gente) ELSE a.sucursal_id = p_sucursal END)
                       AND public._audit_fila_visible(a.tabla, a.registro_id, a.sucursal_id, v_todas, v_mias, v_gente, v_de_todas)
     CROSS JOIN LATERAL (
       SELECT 1::bigint AS i, a.old_data AS o, a.new_data AS n
        WHERE jsonb_typeof(COALESCE(a.new_data, a.old_data)->'renglones') IS DISTINCT FROM 'array'
       UNION ALL
       SELECT COALESCE(x.i, y.i), x.v, y.v
         FROM jsonb_array_elements(a.old_data->'renglones') WITH ORDINALITY x(v, i)
         FULL JOIN jsonb_array_elements(a.new_data->'renglones') WITH ORDINALITY y(v, i) ON y.i = x.i
        WHERE jsonb_typeof(COALESCE(a.new_data, a.old_data)->'renglones') = 'array') e
     CROSS JOIN LATERAL public._historial_de_que(a.tabla, a.registro_id, COALESCE(e.n, e.o)) q
  ), pares AS (
    -- Lo borrado y lo agregado de lo mismo es un cambio, y si quedó igual, ninguno. Dos UPDATE del mismo dato
    -- son dos. Se empareja antes de recortar: si no, un reemplazo grande mostraba una sola de las mitades.
    SELECT f.created_at, f.autor, f.familia, f.suc, f.tabla, f.entidad, f.clave,
           (array_agg(f.registro_id ORDER BY f.accion = 'DELETE', f.nro))[1] AS registro_id,
           (array_agg(f.o ORDER BY f.nro) FILTER (WHERE f.accion <> 'INSERT'))[1] AS o,
           (array_agg(f.n ORDER BY f.nro) FILTER (WHERE f.accion <> 'DELETE'))[1] AS n,
           min(f.nro) AS nro
      FROM filas f
     GROUP BY f.created_at, f.autor, f.familia, f.suc, f.tabla, f.entidad, f.clave,
              CASE WHEN f.accion NOT IN ('INSERT', 'DELETE') THEN f.nro END
  ), cambiados AS (
    SELECT p.*, count(*) OVER w AS total,
           count(*) FILTER (WHERE p.o IS NULL) OVER w AS agregados, count(*) FILTER (WHERE p.n IS NULL) OVER w AS sacados,
           row_number() OVER (PARTITION BY p.created_at, p.autor, p.familia, p.suc, p.o IS NULL, p.n IS NULL ORDER BY p.entidad, p.clave, p.nro) AS turno
      FROM pares p
     WHERE (p.o - c_no_es_cambio) IS DISTINCT FROM (p.n - c_no_es_cambio)
    WINDOW w AS (PARTITION BY p.created_at, p.autor, p.familia, p.suc)
  ), abiertos AS (
    -- Por turno: de un reemplazo se abren tantos sacados como agregados.
    SELECT c.*, row_number() OVER (PARTITION BY c.created_at, c.autor, c.familia, c.suc ORDER BY c.turno, c.o IS NULL, c.entidad, c.clave) AS puesto
      FROM cambiados c
  ), totales AS (
    SELECT t.*, CASE WHEN sum(LEAST(t.total, c_detalle)) OVER (ORDER BY t.created_at DESC, t.familia, t.suc, t.autor
                                                              ROWS UNBOUNDED PRECEDING) <= c_pagina
                     THEN c_detalle ELSE c_minimo END AS tope
      FROM (SELECT c.created_at, c.autor, c.familia, c.suc, c.total, c.agregados, c.sacados FROM abiertos c WHERE c.puesto = 1) t
  ), datos AS (
    SELECT c.created_at, c.autor, c.familia, c.suc, c.entidad, c.nro, d.orden, d.dato, d.antes, d.despues
      FROM abiertos c
      JOIN totales tt ON tt.created_at = c.created_at AND tt.autor IS NOT DISTINCT FROM c.autor AND tt.familia = c.familia
                     AND tt.suc IS NOT DISTINCT FROM c.suc AND c.puesto <= tt.tope
     CROSS JOIN LATERAL public._historial_detalle(c.tabla, c.registro_id, c.o, c.n, c.clave) d
     WHERE d.antes IS DISTINCT FROM d.despues
  ), grupos AS (
    SELECT f.created_at, f.autor, f.familia, f.suc, min(f.log::text) AS log, max(f.usuario_email) AS email,
           count(DISTINCT COALESCE(f.entidad, '')) AS entidades, min(f.entidad) AS entidad,
           (array_agg(COALESCE(f.o, f.n)) FILTER (WHERE f.nro = 1))[1] AS muestra,
           bool_or(f.accion = 'INSERT' AND f.tabla = ANY (c_principales)) AS alta,
           bool_or(f.accion = 'DELETE' AND f.tabla = ANY (c_principales)) AS baja
      FROM filas f
     GROUP BY f.created_at, f.autor, f.familia, f.suc
  ), textos AS MATERIALIZED (
    -- De una sola pasada: armado renglón por renglón volvía a recorrer todo una vez por guardado.
    SELECT p.created_at, p.autor, p.familia, p.suc,
           jsonb_agg(jsonb_build_object(
             -- Con varios en el mismo guardado, cada dato dice de cuál es.
             'dato', CASE WHEN g.entidades = 1 THEN p.dato
                          WHEN g.familia = 'precio' THEN n.nombre
                          ELSE n.nombre || ' · ' || p.dato END,
             'antes', p.antes, 'despues', p.despues) ORDER BY n.nombre, p.entidad, p.orden, p.dato, p.nro) AS cambios
      FROM datos p
      JOIN grupos g ON g.created_at = p.created_at AND g.autor IS NOT DISTINCT FROM p.autor AND g.familia = p.familia
                   AND g.suc IS NOT DISTINCT FROM p.suc
     CROSS JOIN LATERAL (SELECT CASE WHEN g.entidades > 1 THEN public._historial_entidad(g.familia, p.entidad) END AS nombre) n
     GROUP BY p.created_at, p.autor, p.familia, p.suc
  )
  SELECT g.log,
         g.created_at,
         COALESCE(NULLIF(btrim(pf.nombre), ''), g.email),
         g.autor,
         g.suc,
         CASE WHEN g.familia = 'usuario' THEN
                (SELECT string_agg(DISTINCT s.nombre, ' y ') FROM usuario_sucursales us JOIN sucursales s ON s.id = us.sucursal_id
                  WHERE g.entidades = 1 AND us.usuario_id::text = g.entidad AND us.sucursal_id = ANY (v_mias))
              ELSE (SELECT s.nombre FROM sucursales s WHERE s.id = g.suc) END::text,
         public._historial_tipo(g.familia),
         CASE WHEN g.familia = 'configuracion' THEN 'Configuración comercial'
              WHEN g.familia = 'descarga' THEN 'Descargó ' || public._historial_archivo(g.muestra->>'recurso') || ' (' || COALESCE(g.muestra->>'filas', '0') || ' filas)'
              WHEN g.entidades = 1 THEN
                CASE g.familia
                  WHEN 'cobro_borrado' THEN 'Cobro borrado de ' || public._historial_cobro(g.entidad, g.muestra)
                  WHEN 'cobro_corregido' THEN 'Cobro corregido de ' || public._historial_cobro(g.entidad, NULL)
                  WHEN 'precio' THEN 'Precio de ' || t.nombre
                  WHEN 'mayorista' THEN 'Condición mayorista ' || t.nombre
                  WHEN 'descuento' THEN 'Descuentos de ' || t.nombre
                  WHEN 'combo' THEN 'Combo ' || t.nombre
                  WHEN 'promocion' THEN 'Promoción ' || t.nombre
                  WHEN 'usuario' THEN CASE WHEN g.alta THEN 'Usuario nuevo: ' ELSE 'Permisos de ' END || t.nombre
                  WHEN 'zona' THEN 'Zona ' || t.nombre
                  WHEN 'proveedor' THEN 'Proveedor ' || t.nombre
                  WHEN 'gasto' THEN 'Gasto de ' || public._historial_gasto(g.entidad, g.muestra)
                  WHEN 'gasto_rubro' THEN 'Rubro de gasto ' || t.nombre
                  WHEN 'empleado' THEN 'Personal: ' || t.nombre
                  WHEN 'liquidacion' THEN 'Liquidación de ' || t.nombre
                END || CASE WHEN g.baja AND g.alta THEN ''
                            WHEN g.familia = 'usuario' THEN CASE WHEN g.baja THEN ': usuario borrado' ELSE '' END
                            WHEN g.alta THEN ': alta' WHEN g.baja THEN ': baja' ELSE '' END
              ELSE g.entidades || CASE g.familia
                  WHEN 'cobro_borrado' THEN ' cobros borrados'
                  WHEN 'cobro_corregido' THEN ' cobros corregidos'
                  WHEN 'precio' THEN ' precios cambiados'
                  WHEN 'mayorista' THEN ' condiciones mayoristas'
                  WHEN 'descuento' THEN ' clientes con descuentos cambiados'
                  WHEN 'combo' THEN ' combos'
                  WHEN 'promocion' THEN ' promociones'
                  WHEN 'usuario' THEN ' usuarios'
                  WHEN 'zona' THEN ' zonas'
                  WHEN 'proveedor' THEN ' proveedores'
                  WHEN 'gasto' THEN ' gastos'
                  WHEN 'gasto_rubro' THEN ' rubros de gasto'
                  WHEN 'empleado' THEN ' personas'
                  WHEN 'liquidacion' THEN ' liquidaciones'
                END || CASE WHEN g.alta AND NOT g.baja THEN ': alta' WHEN g.baja AND NOT g.alta AND g.familia <> 'cobro_borrado' THEN ': baja' ELSE '' END
         END,
         CASE WHEN tt.total > tt.tope AND tt.agregados > 0 AND tt.sacados > 0
              THEN jsonb_build_array(jsonb_build_object('dato', 'En total', 'antes', NULL,
                                                        'despues', tt.agregados || ' agregados y ' || tt.sacados || ' sacados'))
              ELSE '[]'::jsonb END
         || COALESCE(tx.cambios, '[]'::jsonb),
         g.entidades,
         g.familia = 'cobro_borrado' OR g.baja AND NOT g.alta,
         COALESCE(tt.total, 0),
         COALESCE(tt.total > tt.tope, false)
    FROM grupos g
    LEFT JOIN totales tt ON tt.created_at = g.created_at AND tt.autor IS NOT DISTINCT FROM g.autor AND tt.familia = g.familia
                        AND tt.suc IS NOT DISTINCT FROM g.suc
    LEFT JOIN textos tx ON tx.created_at = g.created_at AND tx.autor IS NOT DISTINCT FROM g.autor AND tx.familia = g.familia
                       AND tx.suc IS NOT DISTINCT FROM g.suc
    LEFT JOIN perfiles pf ON pf.id = g.autor
   CROSS JOIN LATERAL (SELECT CASE WHEN g.entidades = 1 THEN public._historial_entidad(g.familia, g.entidad) END AS nombre) t
   ORDER BY g.created_at DESC, g.familia, g.suc;
END
$function$;

-- «Kiosco Sol», entre comillas; si no se sabe el nombre, el número.
CREATE FUNCTION public._historial_entidad(p_familia text, p_id text)
 RETURNS text
 LANGUAGE sql
 STABLE
AS $function$
  SELECT CASE WHEN p_familia IN ('cobro_borrado', 'cobro_corregido') THEN 'Cobro ' || p_id
              WHEN p_familia = 'gasto' THEN 'Gasto ' || p_id
              ELSE COALESCE(CASE WHEN n.v IS NOT NULL THEN CASE WHEN p_familia IN ('usuario', 'empleado', 'liquidacion') THEN n.v ELSE '«' || n.v || '»' END END,
                            'n.º ' || p_id, '(sin nombre)') END
    FROM (SELECT CASE WHEN p_familia NOT IN ('cobro_borrado', 'cobro_corregido', 'gasto') THEN
                   public._historial_nombre(CASE p_familia WHEN 'precio' THEN 'producto' WHEN 'mayorista' THEN 'condicion'
                                                           WHEN 'descuento' THEN 'cliente' WHEN 'liquidacion' THEN 'empleado'
                                                           ELSE p_familia END, p_id) END AS v) n;
$function$;

REVOKE ALL ON FUNCTION public._historial_entidad(text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.historial_cambios(date, date, text, uuid, bigint, timestamptz, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.historial_cambios(date, date, text, uuid, bigint, timestamptz, integer) TO authenticated;

COMMENT ON FUNCTION public.historial_cambios(date, date, text, uuid, bigint, timestamptz, integer) IS
  'El registro de cambios en palabras, para la pantalla Historial: sólo admin, de sus sucursales. Días argentinos; sin fechas, los últimos 30. Un renglón por guardado; se pagina con el `cuando` del último renglón.';

COMMIT;
