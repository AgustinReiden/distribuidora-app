-- =========================================================================
-- 616 · COPIAR LAS METAS DEL MES ANTERIOR (auditoría 10-6, sobre la 615)
--
-- Ensayos: scripts/test-metas-copiar.sql y scripts/test-metas-copiar-bordes.sql (fallan sin esta
-- migración); el cruce de dos copias, scripts/concurrencia/metas-copiar-a-la-vez.sh. Se aplica en LF.
-- Va antes que la app: la app nueva sin esta función no puede copiar. La de antes la ignora.
--
-- Por qué una función y no la de alta llamada N veces: `guardar_meta_preventista` pisa el número de una
-- meta que ya existe (su ON CONFLICT), y N llamadas pueden dejar medio mes copiado. Acá entra todo o
-- nada, y una meta que ya está en el mes destino no se toca.
--
-- El server vuelve a mirar cada meta de origen: si algo cambió desde que se abrió la lista (la persona,
-- la marca, el rubro, los productos, la propia meta), no se guarda ninguna.
--
-- p_periodo: primer día del mes destino (el mes en curso o el siguiente).
-- p_metas:   [{"origen_id": <meta del mes anterior>, "valor_objetivo": <número > 0>,
--             "version": <updated_at con que se la leyó; opcional>}, ...]
--             «Editar objetivo» cambia tipo y alcance sobre el mismo id: sin la versión se guardaría el
--             número de la lista en una meta que ya es otra.
-- Devuelve:  {"creadas": n, "ya_estaban": n}
--
-- Revertir: DROP FUNCTION public.copiar_metas_preventista(bigint, date, jsonb). Lo ya copiado queda.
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

CREATE OR REPLACE FUNCTION public.copiar_metas_preventista(
  p_sucursal_id bigint,
  p_periodo     date,
  p_metas       jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_mes_actual  date := date_trunc('month', public._tablero_hoy())::date;
  v_hasta       date;
  v_origen_ini  date;
  v_fila        record;
  v_origen      public.metas_preventista%ROWTYPE;
  v_persona     public.perfiles%ROWTYPE;
  v_nombre      text;
  v_id          bigint;
  v_creadas     integer := 0;
  v_ya_estaban  integer := 0;
BEGIN
  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Solo un admin puede definir objetivos' USING ERRCODE = '42501';
  END IF;

  IF p_sucursal_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.usuario_sucursales
     WHERE usuario_id = auth.uid() AND sucursal_id = p_sucursal_id
  ) THEN
    RAISE EXCEPTION 'No tenés acceso a esa sucursal' USING ERRCODE = '42501';
  END IF;

  IF p_periodo IS NULL
     OR p_periodo NOT IN (v_mes_actual, (v_mes_actual + interval '1 month')::date) THEN
    RAISE EXCEPTION 'Los objetivos se copian sólo al mes en curso o al siguiente';
  END IF;

  IF p_metas IS NULL OR jsonb_typeof(p_metas) <> 'array' OR jsonb_array_length(p_metas) = 0 THEN
    RAISE EXCEPTION 'No hay ningún objetivo para copiar';
  END IF;

  IF jsonb_array_length(p_metas) > 1000 THEN
    RAISE EXCEPTION 'Son demasiados objetivos para una sola copia';
  END IF;

  IF (SELECT count(*) <> count(DISTINCT x.origen_id)
        FROM jsonb_to_recordset(p_metas) AS x(origen_id bigint)) THEN
    RAISE EXCEPTION 'La lista tiene un objetivo repetido o sin identificar';
  END IF;

  -- Una copia por sucursal a la vez. Sin esto, dos admins que copian meses distintos se traban: el destino de
  -- uno es el origen del otro, y cada uno toma primero la fila que al otro le falta. El segundo espera y sigue.
  PERFORM pg_advisory_xact_lock(hashtext('copiar_metas_preventista'), p_sucursal_id::integer);

  v_hasta      := (p_periodo + interval '1 month - 1 day')::date;
  v_origen_ini := (p_periodo - interval '1 month')::date;

  -- Por id: dos copias a la vez toman las filas en el mismo orden.
  FOR v_fila IN
    SELECT x.origen_id, x.valor_objetivo, x.version
      FROM jsonb_to_recordset(p_metas) AS x(origen_id bigint, valor_objetivo numeric, version timestamptz)
     ORDER BY x.origen_id
  LOOP
    -- 'NaN' es mayor que todo número: pasa cualquier guarda de piso.
    IF v_fila.valor_objetivo IS NULL
       OR v_fila.valor_objetivo IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric)
       OR v_fila.valor_objetivo <= 0 THEN
      RAISE EXCEPTION 'No se guardó nada: el objetivo debe ser mayor a 0';
    END IF;

    SELECT * INTO v_origen
      FROM public.metas_preventista m
     WHERE m.id = v_fila.origen_id
       AND m.sucursal_id = p_sucursal_id
       AND m.activo
       AND m.periodo = v_origen_ini
       AND m.periodo_fin = p_periodo - 1
       FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'No se guardó nada: uno de los objetivos ya no está entre los del mes anterior';
    END IF;
    IF v_fila.version IS NOT NULL AND v_fila.version IS DISTINCT FROM v_origen.updated_at THEN
      RAISE EXCEPTION 'No se guardó nada: un objetivo del mes anterior cambió mientras mirabas la lista. Revisala y volvé a guardar';
    END IF;

    -- La persona: la misma regla con la que se la puede elegir en «Cargar objetivos».
    SELECT * INTO v_persona FROM public.perfiles p WHERE p.id = v_origen.preventista_id;
    v_nombre := COALESCE(v_persona.nombre, 'una persona');
    IF v_persona.activo IS NOT TRUE THEN
      RAISE EXCEPTION 'No se guardó nada: la cuenta de % está desactivada', v_nombre;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.usuario_sucursales us
       WHERE us.usuario_id = v_persona.id AND us.sucursal_id = p_sucursal_id
    ) THEN
      RAISE EXCEPTION 'No se guardó nada: % no está en esta sucursal', v_nombre;
    END IF;
    IF v_persona.rol NOT IN ('admin', 'preventista') THEN
      RAISE EXCEPTION 'No se guardó nada: % ya no es preventista', v_nombre;
    END IF;

    IF v_origen.marca_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.marcas mc WHERE mc.id = v_origen.marca_id AND mc.activa IS FALSE
    ) THEN
      RAISE EXCEPTION 'No se guardó nada: la marca de un objetivo de % está desactivada', v_nombre;
    END IF;
    IF v_origen.categoria_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.categorias c WHERE c.id = v_origen.categoria_id AND c.activa IS FALSE
    ) THEN
      RAISE EXCEPTION 'No se guardó nada: el rubro de un objetivo de % está desactivado', v_nombre;
    END IF;
    IF v_origen.producto_ids IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.productos pr
       WHERE pr.id = ANY (v_origen.producto_ids) AND pr.activo IS NOT FALSE
    ) THEN
      RAISE EXCEPTION 'No se guardó nada: los productos de un objetivo de % están desactivados', v_nombre;
    END IF;

    v_id := NULL;
    INSERT INTO public.metas_preventista AS m (
      sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta,
      marca_id, categoria_id, producto_ids, valor_objetivo, usuario_id
    ) VALUES (
      p_sucursal_id, v_origen.preventista_id, p_periodo, v_hasta, v_origen.tipo_meta,
      v_origen.marca_id, v_origen.categoria_id, v_origen.producto_ids, v_fila.valor_objetivo, auth.uid()
    )
    ON CONFLICT (
      sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta,
      COALESCE(marca_id, '00000000-0000-0000-0000-000000000000'::uuid),
      COALESCE(categoria_id, '00000000-0000-0000-0000-000000000000'::uuid),
      COALESCE(producto_ids, '{}'::bigint[])
    ) DO UPDATE SET
      valor_objetivo = EXCLUDED.valor_objetivo,
      activo         = true,
      usuario_id     = EXCLUDED.usuario_id
    -- Sólo revive una que se había borrado: la que está cargada no se pisa.
    WHERE NOT m.activo
    RETURNING m.id INTO v_id;

    IF v_id IS NULL THEN
      v_ya_estaban := v_ya_estaban + 1;
    ELSE
      v_creadas := v_creadas + 1;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('creadas', v_creadas, 'ya_estaban', v_ya_estaban);
END;
$function$;

REVOKE ALL ON FUNCTION public.copiar_metas_preventista(bigint, date, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.copiar_metas_preventista(bigint, date, jsonb) TO authenticated, service_role;

DO $post$
DECLARE
  v_f constant regprocedure := 'public.copiar_metas_preventista(bigint,date,jsonb)'::regprocedure;
BEGIN
  IF NOT (SELECT prosecdef AND proconfig::text = '{"search_path=public, pg_temp"}' FROM pg_proc WHERE oid = v_f)
     OR has_function_privilege('anon', v_f, 'EXECUTE')
     OR NOT has_function_privilege('authenticated', v_f, 'EXECUTE')
     OR NOT has_function_privilege('service_role', v_f, 'EXECUTE') THEN
    RAISE EXCEPTION 'mig 616 · % no quedó con sus permisos', v_f;
  END IF;
END
$post$;

NOTIFY pgrst, 'reload schema';

COMMIT;
