-- =========================================================================
-- NNN · EL AVISO «PRODUCTO SIN PRECIO» SE APAGA SOLO (auditoría 2026-12, puntos 07-6, 08-6 y 13-6)
--
-- Ensayo: scripts/test-avisos-sin-precio-se-apagan.sql (falla sin esta migración en P1, P2, O3, I1, G1–G4 y T2).
--
-- Decisión del dueño: al ponerle precio a un producto su aviso queda leído para todos los que lo
-- recibieron. El que agrupa varios (el alta de un catálogo), sólo cuando ninguno sigue sin precio; uno
-- desactivado o borrado no lo deja prendido, porque ya no se vende. El de un producto inactivo (el alta
-- también avisa) se apaga igual al ponerle precio o al borrarlo.
--
-- 1 · `productos_apagar_avisos_sin_precio`, por SENTENCIA con tablas de transición (un trigger por fila
--     encarecía la actualización masiva). Si ningún producto sin precio de la sentencia lo recibió, se
--     desactivó o se borró, sale sin leer `notificaciones`: es lo que pasa en toda venta y en toda suba.
-- 2 · El aviso agrupado guarda TODOS sus ids en `payload.rangos_ids` (antes, sólo los primeros 50 en
--     `primeros_ids`, que sigue), como rangos: «{[101,15101)}». Con la lista entera, un alta de 15.000
--     productos duplicaba lo que tardaba cada lote de precios, porque el trigger la lee en cada uno.
--     Un aviso de antes con más de 50 productos no dice cuáles son: no se apaga solo, se marca leído a
--     mano.
-- 3 · Dos índices parciales, chicos: los avisos de precio sin leer y los productos activos sin precio.
--
-- Dos personas que ponen a la vez los dos últimos precios de un aviso agrupado no se ven entre sí, y
-- queda prendido hasta el próximo precio que se cargue en esa sucursal. Es a propósito: tomarlo
-- `FOR UPDATE` cruzaría sus locks con los de los productos y la masiva saltearía precios por deadlock.
--
-- No toca los avisos que ya existen de productos que hoy tienen precio.
--
-- Revertir: DROP de los dos triggers, la función y los dos índices, y el ancla al revés.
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
-- 1 · El aviso agrupado guarda todos sus productos.
-- ---------------------------------------------------------------------------
DO $parche$
DECLARE
  c_f constant regprocedure := 'public.notificar_productos_sin_precio_alta()'::regprocedure;
  c_a1 constant text := $a$           (array_agg(n.id ORDER BY n.id))[1:50] AS ids
$a$;
  c_n1 constant text := $a$           (array_agg(n.id ORDER BY n.id))[1:50] AS ids,
           range_agg(int8range(n.id, n.id, '[]')) AS rangos
$a$;
  c_a2 constant text := $a$jsonb_build_object('cantidad', r.cant, 'primeros_ids', to_jsonb(r.ids), 'primeros_nombres', to_jsonb(r.nombres))$a$;
  c_n2 constant text := $a$-- `rangos_ids`: todos, para que productos_apagar_avisos_sin_precio sepa cuándo tienen precio.
        jsonb_build_object('cantidad', r.cant, 'primeros_ids', to_jsonb(r.ids), 'primeros_nombres', to_jsonb(r.nombres),
                           'rangos_ids', r.rangos::text)$a$;
  v_md5 text;
  v_def text;
BEGIN
  SELECT md5(prosrc) INTO v_md5 FROM pg_proc WHERE oid = c_f;
  IF v_md5 IS DISTINCT FROM '865be3103de3d309a5868c37cf3339a2' THEN
    RAISE EXCEPTION 'mig 13-6 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', c_f, v_md5;
  END IF;
  v_def := pg_get_functiondef(c_f);
  IF (length(v_def) - length(replace(v_def, c_a1, ''))) <> length(c_a1)
     OR (length(v_def) - length(replace(v_def, c_a2, ''))) <> length(c_a2) THEN
    RAISE EXCEPTION 'mig 13-6 · las anclas de % no están exactamente una vez', c_f;
  END IF;
  IF position(E' SET search_path TO ''public'', ''pg_temp''\n' IN v_def) = 0 THEN
    RAISE EXCEPTION 'mig 13-6 · no encuentro el search_path de %', c_f;
  END IF;
  EXECUTE replace(replace(v_def, c_a1, c_n1), c_a2, c_n2);
END
$parche$;

-- ---------------------------------------------------------------------------
-- 2 · Los índices.
-- ---------------------------------------------------------------------------
CREATE INDEX notificaciones_sin_precio_sin_leer_idx
  ON public.notificaciones (entidad_id)
  WHERE tipo = 'producto_sin_precio' AND NOT leida;
CREATE INDEX productos_activos_sin_precio_idx
  ON public.productos (sucursal_id, id)
  WHERE activo AND precio <= 0;

-- ---------------------------------------------------------------------------
-- 3 · El trigger.
-- ---------------------------------------------------------------------------
-- Los planes van fijos. Sin sort ni recorrido entero, el orden que pide la búsqueda de abajo lo da sólo
-- productos_activos_sin_precio_idx: si no, salía de la estimación (la clave primaria, o el índice de
-- sucursal con un sort) y cada lote de precios recorría los miles que ya tenían precio. Y genérico: la
-- masiva dispara el trigger una vez por producto, y planear costaba más que buscar.
-- Sin nested loop por el cruce de viejos con nuevos: su plan queda guardado con el tamaño de la primera
-- sentencia de la sesión, casi siempre una venta de un producto, y con miles era cuadrático (2.000
-- precios de una vez: 2,2 s contra 18 ms).
CREATE FUNCTION public.productos_apagar_avisos_sin_precio()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
 SET enable_sort TO 'off'
 SET enable_incremental_sort TO 'off'
 SET enable_seqscan TO 'off'
 SET enable_nestloop TO 'off'
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
DECLARE
  v_ids        bigint[];
  v_sucursales bigint[];
  v_grupo      record;
  v_payload    jsonb;
  v_de_grupo   int8multirange;
BEGIN
  -- Los que no tenían precio y en esta sentencia lo recibieron, se desactivaron o se borraron.
  IF TG_OP = 'DELETE' THEN
    SELECT array_agg(v.id), array_agg(DISTINCT v.sucursal_id) INTO v_ids, v_sucursales
      FROM viejos v
     WHERE v.precio <= 0;
  ELSE
    SELECT array_agg(v.id), array_agg(DISTINCT v.sucursal_id) INTO v_ids, v_sucursales
      FROM viejos v
      JOIN nuevos n ON n.id = v.id
     WHERE v.precio <= 0
       AND (n.precio > 0 OR (v.activo AND NOT n.activo));
  END IF;
  IF v_ids IS NULL THEN
    RETURN NULL;
  END IF;

  UPDATE notificaciones
     SET leida = true, leida_at = now()
   WHERE tipo = 'producto_sin_precio' AND NOT leida
     AND entidad_id = ANY (v_ids);

  -- Los agrupados no tienen entidad_id. Cada uno está repetido una vez por destinatario, con el mismo
  -- payload: se mira una vez.
  FOR v_grupo IN
    SELECT n.sucursal_id, n.created_at, n.mensaje, min(n.id) AS id
      FROM notificaciones n
     WHERE n.tipo = 'producto_sin_precio' AND NOT n.leida
       AND n.entidad_id IS NULL
       AND n.sucursal_id = ANY (v_sucursales)
     GROUP BY n.sucursal_id, n.created_at, n.mensaje
  LOOP
    SELECT n.payload INTO v_payload FROM notificaciones n WHERE n.id = v_grupo.id;
    -- Uno anterior a esta migración guardó hasta 50: si eran más, no se sabe cuáles.
    v_de_grupo := COALESCE(
      (v_payload ->> 'rangos_ids')::int8multirange,
      CASE WHEN (v_payload ->> 'cantidad')::int <= 50
           THEN (SELECT range_agg(int8range(x::bigint, x::bigint, '[]'))
                   FROM jsonb_array_elements_text(v_payload -> 'primeros_ids') AS x) END);
    CONTINUE WHEN v_de_grupo IS NULL OR isempty(v_de_grupo);

    -- Desde el último: la masiva pone los precios por id, así que el primero que mira sigue sin precio.
    -- De a pares, y no `sucursal_id = x AND id < y`: así la clave primaria no da el orden.
    PERFORM 1
       FROM productos p
      WHERE p.activo AND p.precio <= 0
        AND (p.sucursal_id, p.id) >= (v_grupo.sucursal_id, lower(v_de_grupo))
        AND (p.sucursal_id, p.id) <  (v_grupo.sucursal_id, upper(v_de_grupo))
        AND v_de_grupo @> p.id
      ORDER BY p.sucursal_id DESC, p.id DESC
      LIMIT 1;
    IF NOT FOUND THEN
      UPDATE notificaciones n
         SET leida = true, leida_at = now()
       WHERE n.tipo = 'producto_sin_precio' AND NOT n.leida
         AND n.entidad_id IS NULL
         AND n.sucursal_id = v_grupo.sucursal_id
         AND n.created_at = v_grupo.created_at
         AND n.mensaje = v_grupo.mensaje
         AND n.payload = v_payload;
    END IF;
  END LOOP;
  RETURN NULL;
END;
$function$;

COMMENT ON FUNCTION public.productos_apagar_avisos_sin_precio() IS
  'Marca leído el aviso «sin precio» de un producto que recibió precio, se desactivó o se borró; el agrupado, '
  'cuando no queda ninguno (auditoría 2026-12, 13-6). Por sentencia.';

-- Un trigger lo invoca el executor: no necesita EXECUTE para nadie más.
REVOKE ALL ON FUNCTION public.productos_apagar_avisos_sin_precio() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.productos_apagar_avisos_sin_precio() TO service_role;

-- Sin lista de columnas: con tablas de transición Postgres no la admite.
CREATE TRIGGER trg_productos_apagar_avisos_upd
  AFTER UPDATE ON public.productos
  REFERENCING OLD TABLE AS viejos NEW TABLE AS nuevos
  FOR EACH STATEMENT EXECUTE FUNCTION public.productos_apagar_avisos_sin_precio();
CREATE TRIGGER trg_productos_apagar_avisos_del
  AFTER DELETE ON public.productos
  REFERENCING OLD TABLE AS viejos
  FOR EACH STATEMENT EXECUTE FUNCTION public.productos_apagar_avisos_sin_precio();

DO $permisos$
BEGIN
  IF has_function_privilege('anon', 'public.productos_apagar_avisos_sin_precio()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.productos_apagar_avisos_sin_precio()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.notificar_productos_sin_precio_alta()', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.notificar_productos_sin_precio_alta()', 'EXECUTE') THEN
    RAISE EXCEPTION 'mig 13-6 · una función de trigger quedó con EXECUTE para la API';
  END IF;
END
$permisos$;

COMMIT;
