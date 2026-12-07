-- =========================================================================
-- 578_ruta_canje_atomico.sql  (ola 3, #1677: «guardar la ruta y el canje desde la ruta en una
-- sola operación»; la ola 2 los había dejado en varios pasos)
--
-- Un guardado que escribe varias filas o tablas va en UNA RPC, y el front no compensa (C4b de
-- #1603). Quedaban dos guardados de la ruta en varias llamadas:
--
--  1 · Completar un canje en la parada. El front llamaba a aplicar_cambio_de_parada (mueve el
--      stock) y después mandaba la entrega por REST. Si la entrega no llegaba (la red, o el server
--      la rechazaba), el canje quedaba aplicado, con el stock movido, y la comanda sin entregar.
--      `completar_cambio_de_parada` hace las dos cosas en una transacción. Es INVOKER a propósito:
--      el stock lo mueve aplicar_cambio_de_parada (DEFINER, etiquetado, como siempre) y la entrega
--      es el mismo UPDATE que mandaba el front, como `authenticated`: pasa por la misma RLS,
--      `pedidos_proteger_columnas` (rango de la fecha, columnas) y los frenos de la rendición. Si
--      la entrega se rechaza, el stock no se mueve. Es idempotente (lo aplicado no se vuelve a
--      aplicar, y lo entregado se devuelve como está), así que no lleva clave.
--
--  2 · Armar la ruta. El front llamaba a aplicar_orden_ruta una vez por chofer, en serie, y
--      después a actualizar_barridas_recorrido. Si fallaba el segundo chofer, el primero quedaba
--      armado y el resto no, y el front no decía cuál (#1549). `aplicar_ordenes_rutas` guarda todas
--      las rutas en una llamada, con la lógica de aplicar_orden_ruta, que no cambia. Cada chofer es
--      su propia unidad (decisión del dueño D1 del 07/12, opción c): se guardan las rutas de los
--      choferes que andan, y la del que falla no se guarda NADA y vuelve en `fallidas` con su nombre
--      y el motivo, para que el front lo avise («Ana con 15 y Pedro con 12 quedan armadas; la de
--      Juan, desactivado mientras se armaba, no»). Un conflicto de concurrencia (40001, 40P01, el
--      23505 de uq_recorrido_vigente) o un corte no es «un chofer que falla»: corta todo, y se
--      reintenta entero. Toma antes, por id, los
--      pedidos de todas las rutas (los que entran y las paradas de las rutas de hoy de esos
--      choferes) y después sus recorridos, como aplicar_orden_ruta (#1375): así la segunda ruta no
--      toma un pedido de id menor que uno que ya tiene. Las barridas van adentro, sólo las de las
--      rutas guardadas y en un sub-bloque: es un dato informativo (mig 142) y si fallan la ruta se
--      guarda igual. Reaplicar lo mismo deja lo mismo (la ruta se edita en el lugar): no lleva clave.
--
--  3 · La comanda del canje desde Gestión de rutas sigue siendo un pedido aparte de la ruta
--      (decisión del dueño D2 del 07/12, opción a): armar la ruta optimiza después y puede no
--      incluirla, y la comanda que no entró en ninguna ruta queda pendiente en la lista de pedidos
--      sin ruta, para armarla en otra; no se suma sola a la ruta de hoy ni se borra. Ya era así:
--      esto no lo cambia. Lo que sí se suma: la clave del
--      formulario (altas_por_clave, como registrar_cambio_producto): un doble toque o el reintento
--      de una respuesta perdida devuelve la misma comanda.
--
-- Ensayo: scripts/test-ruta-canje-atomico-1677.sql. Concurrencia:
-- scripts/concurrencia/ruta-canje-atomico.sh.
-- =========================================================================

-- -------------------------------------------------------------------------
-- 0 · Premisas: los cuerpos que esta migración llama o reemplaza son los que se leyeron.
-- -------------------------------------------------------------------------
DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
      ('public.aplicar_orden_ruta(uuid,jsonb,numeric,integer,jsonb,date)', 'b136f54affbb422552e5f308976460ef'),
      ('public.aplicar_cambio_de_parada(bigint,uuid,date)', 'f0aca19e64f9205f48c39433841072c5'),
      ('public.crear_pedido_cambio_en_ruta(integer,bigint,integer,bigint,integer,text,text)', '37821a05871a797c06c405ce2f65b3f1'),
      ('public.actualizar_barridas_recorrido(jsonb)', '1572052a9f644cedaaa09a5df2c362df')
    ) AS x(f, h)
  LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig 578 · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig 578 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
  IF to_regproc('public.completar_cambio_de_parada') IS NOT NULL
     OR to_regproc('public.aplicar_ordenes_rutas') IS NOT NULL THEN
    RAISE EXCEPTION 'mig 578 · una de las funciones nuevas ya existe';
  END IF;
END
$premisas$;

-- -------------------------------------------------------------------------
-- 1 · completar_cambio_de_parada: aplicar el canje y entregarlo, en una transacción
-- -------------------------------------------------------------------------
CREATE FUNCTION public.completar_cambio_de_parada(
  p_pedido_id bigint,
  p_transportista_id uuid DEFAULT NULL::uuid,
  p_fecha date DEFAULT NULL::date,
  p_retiro_deposito boolean DEFAULT false)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path = public, pg_temp
AS $function$
-- INVOKER a propósito (ver el encabezado de la migración): la entrega es el UPDATE que mandaba el
-- front y tiene que pasar por la RLS y los triggers de quien llama. El stock lo mueve
-- aplicar_cambio_de_parada, que es DEFINER y lo etiqueta.
DECLARE
  v_dia date := COALESCE(p_fecha, public._tablero_hoy());
  v_cambio_id bigint;
  v_estado text;
  v_n integer;
BEGIN
  IF p_retiro_deposito AND p_transportista_id IS NOT NULL THEN
    RAISE EXCEPTION 'El canje sale con un chofer o se retira en el depósito, no las dos cosas.'
      USING ERRCODE = '22023';
  END IF;

  -- Ya entregado (un reintento cuya respuesta se perdió): se devuelve como está. Entregado
  -- implica aplicado (trg_pedidos_canje_aplicado, mig 448).
  SELECT pe.estado INTO v_estado FROM pedidos pe WHERE pe.id = p_pedido_id AND pe.canal = 'cambio';
  IF v_estado = 'entregado' THEN
    SELECT rc.cambio_producto_id INTO v_cambio_id FROM recorrido_cambios rc WHERE rc.pedido_id = p_pedido_id;
    RETURN v_cambio_id;
  END IF;

  -- El cambio: valida quién, la sucursal, el chofer elegido, la fecha y la rendición, toma el
  -- pedido FOR UPDATE y mueve el stock (o devuelve el cambio ya aplicado: un canje que quedó a
  -- medias con el camino de antes se termina acá sin mover el stock otra vez).
  v_cambio_id := public.aplicar_cambio_de_parada(
    p_pedido_id,
    CASE WHEN p_retiro_deposito THEN NULL ELSE p_transportista_id END,
    v_dia);

  -- El pedido ya está tomado. aplicar_cambio_de_parada rechaza un chofer elegido distinto del del
  -- pedido, pero no lo mira con el canje ya aplicado (un canje que quedó a medias con el camino de
  -- antes): sin esto, la entrega se lo reasignaba a otro chofer. El front manda un chofer sólo
  -- cuando el pedido no tiene.
  IF p_transportista_id IS NOT NULL AND NOT p_retiro_deposito
     AND EXISTS (SELECT 1 FROM pedidos pe
                  WHERE pe.id = p_pedido_id
                    AND pe.transportista_id IS NOT NULL
                    AND pe.transportista_id <> p_transportista_id) THEN
    RAISE EXCEPTION 'El canje #% tiene otro transportista que el elegido: actualizá la pantalla y volvé a intentar.',
      p_pedido_id USING ERRCODE = '40001';
  END IF;

  -- La entrega, como la mandaba el front (actualizarEstado de usePedidosQuery): el mediodía
  -- argentino del día de la entrega, y el chofer elegido o el retiro sólo si vienen.
  IF p_retiro_deposito THEN
    UPDATE pedidos
       SET estado = 'entregado',
           fecha_entrega = (v_dia::text || ' 12:00:00-03')::timestamptz,
           retiro_deposito = true
     WHERE id = p_pedido_id AND estado <> 'entregado';
  ELSIF p_transportista_id IS NOT NULL THEN
    UPDATE pedidos
       SET estado = 'entregado',
           fecha_entrega = (v_dia::text || ' 12:00:00-03')::timestamptz,
           transportista_id = p_transportista_id
     WHERE id = p_pedido_id AND estado <> 'entregado';
  ELSE
    UPDATE pedidos
       SET estado = 'entregado',
           fecha_entrega = (v_dia::text || ' 12:00:00-03')::timestamptz
     WHERE id = p_pedido_id AND estado <> 'entregado';
  END IF;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  -- Sin fila: la RLS no le deja a quien llama escribir este pedido. Que no quede el cambio
  -- aplicado sin la entrega.
  IF v_n = 0 AND (SELECT estado FROM pedidos WHERE id = p_pedido_id) IS DISTINCT FROM 'entregado' THEN
    RAISE EXCEPTION 'No se pudo marcar entregado el canje #%: no se aplicó el cambio.', p_pedido_id
      USING ERRCODE = '42501';
  END IF;

  RETURN v_cambio_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.completar_cambio_de_parada(bigint, uuid, date, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.completar_cambio_de_parada(bigint, uuid, date, boolean) TO authenticated, service_role;

COMMENT ON FUNCTION public.completar_cambio_de_parada(bigint, uuid, date, boolean) IS
  'Aplica el canje de una parada y lo entrega en una sola transacción (#1677). INVOKER: la entrega pasa por la RLS y los triggers de quien llama.';

-- -------------------------------------------------------------------------
-- 2 · aplicar_ordenes_rutas: todas las rutas de un armado en una llamada, cada chofer su unidad (D1)
-- -------------------------------------------------------------------------
CREATE FUNCTION public.aplicar_ordenes_rutas(
  p_rutas jsonb,
  p_fecha date DEFAULT NULL::date,
  p_barridas jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_sucursal bigint := public.current_sucursal_id();
  v_fecha date := COALESCE(p_fecha, public._tablero_hoy());
  v_ruta jsonb;
  v_choferes uuid[];
  v_chofer uuid;
  v_pedidos bigint[];
  v_actuales bigint[];
  v_bloquear bigint[];
  v_validos uuid[] := '{}';
  v_rid bigint;
  v_res jsonb := '[]'::jsonb;
  v_fallidas jsonb := '[]'::jsonb;
  v_guardados bigint[] := '{}';
  v_barridas jsonb;
  v_barridas_ok boolean := true;
  v_estado text;
  v_msg text;
BEGIN
  IF NOT public.es_encargado_o_admin() THEN
    RAISE EXCEPTION 'No autorizado para aplicar orden de ruta' USING ERRCODE = '42501';
  END IF;
  IF v_sucursal IS NULL THEN
    RAISE EXCEPTION 'Sucursal no resuelta para el usuario actual';
  END IF;
  IF p_rutas IS NULL OR jsonb_typeof(p_rutas) <> 'array' OR jsonb_array_length(p_rutas) = 0 THEN
    RAISE EXCEPTION 'No hay rutas para guardar' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_rutas) r
              WHERE jsonb_typeof(r) <> 'object'
                 OR NULLIF(r->>'transportista_id', '') IS NULL
                 OR jsonb_typeof(r->'pedidos') IS DISTINCT FROM 'array'
                 OR jsonb_array_length(r->'pedidos') = 0) THEN
    RAISE EXCEPTION 'Cada ruta lleva su chofer y al menos un pedido' USING ERRCODE = '22023';
  END IF;

  SELECT array_agg((r->>'transportista_id')::uuid) INTO v_choferes FROM jsonb_array_elements(p_rutas) r;
  IF cardinality(v_choferes) <> (SELECT count(DISTINCT c) FROM unnest(v_choferes) c) THEN
    RAISE EXCEPTION 'Un chofer aparece en dos rutas del mismo armado' USING ERRCODE = '22023';
  END IF;
  SELECT array_agg((p->>'pedido_id')::bigint) INTO v_pedidos
    FROM jsonb_array_elements(p_rutas) r, jsonb_array_elements(r->'pedidos') p;
  IF cardinality(v_pedidos) <> (SELECT count(DISTINCT x) FROM unnest(v_pedidos) x) THEN
    RAISE EXCEPTION 'Un pedido aparece dos veces en el mismo armado' USING ERRCODE = '22023';
  END IF;

  -- Los choferes antes de tocar nada (la misma regla y el mismo mensaje que aplicar_orden_ruta,
  -- #1548). El que ya no reparte no corta el armado (D1, opción c): su ruta va a `fallidas`.
  FOREACH v_chofer IN ARRAY v_choferes LOOP
    IF public._actua_como_transportista(v_chofer, v_sucursal) THEN
      v_validos := v_validos || v_chofer;
    ELSE
      v_fallidas := v_fallidas || jsonb_build_array(jsonb_build_object(
        'transportista_id', v_chofer,
        'nombre', (SELECT nombre FROM perfiles WHERE id = v_chofer),
        'codigo', '42501',
        'mensaje', format('La ruta no puede salir a nombre de %s: no es un chofer activo de esta sucursal.',
                          COALESCE((SELECT nombre FROM perfiles WHERE id = v_chofer), 'ese usuario'))));
    END IF;
  END LOOP;
  SELECT COALESCE(array_agg((p->>'pedido_id')::bigint), '{}') INTO v_pedidos
    FROM jsonb_array_elements(p_rutas) r, jsonb_array_elements(r->'pedidos') p
   WHERE (r->>'transportista_id')::uuid = ANY(v_validos);

  -- #1375: los pedidos por id y después los recorridos por id, todos antes de tocar nada. Son
  -- los que cada aplicar_orden_ruta de abajo va a tomar: los que entran, las paradas de la ruta en
  -- curso de ese día de cada chofer, y las rutas de todos ellos. Sin esto, la ruta del segundo
  -- chofer tomaba sus pedidos teniendo ya los recorridos del primero.
  SELECT COALESCE(array_agg(r.id), '{}') INTO v_actuales
    FROM recorridos r
   WHERE r.transportista_id = ANY(v_validos)
     AND r.fecha = v_fecha
     AND r.estado = 'en_curso'
     AND r.sucursal_id = v_sucursal;
  v_bloquear := v_pedidos || ARRAY(SELECT rp.pedido_id FROM recorrido_pedidos rp
                                    WHERE rp.recorrido_id = ANY(v_actuales));

  PERFORM 1
     FROM pedidos
    WHERE id = ANY(v_bloquear)
      AND sucursal_id = v_sucursal
    ORDER BY id
      FOR NO KEY UPDATE;

  PERFORM 1
     FROM recorridos
    WHERE id = ANY(v_actuales)
       OR id IN (SELECT rp.recorrido_id
                   FROM recorrido_pedidos rp
                  WHERE rp.pedido_id = ANY(v_bloquear))
    ORDER BY id
      FOR NO KEY UPDATE;

  -- Cada ruta con la lógica de siempre, en el orden en que vienen, y cada una en su sub-bloque
  -- (D1, opción c): si la de un chofer se rechaza, se deshace entera (su recorrido, sus paradas y
  -- los pedidos que asignaba) y las otras siguen. Las tomas de arriba son de la transacción, no del
  -- sub-bloque: siguen puestas. Un conflicto de concurrencia o un corte no es de un chofer: sube y
  -- corta todo, para que se reintente el armado entero.
  FOR v_ruta IN SELECT r FROM jsonb_array_elements(p_rutas) WITH ORDINALITY AS x(r, n) ORDER BY n LOOP
    v_chofer := (v_ruta->>'transportista_id')::uuid;
    CONTINUE WHEN NOT (v_chofer = ANY(v_validos));
    BEGIN
      v_rid := public.aplicar_orden_ruta(
        v_chofer,
        v_ruta->'pedidos',
        NULLIF(v_ruta->>'distancia', '')::numeric,
        round(NULLIF(v_ruta->>'duracion', '')::numeric)::integer,
        CASE WHEN jsonb_typeof(v_ruta->'polylines') = 'null' THEN NULL ELSE v_ruta->'polylines' END,
        v_fecha);
      v_res := v_res || jsonb_build_array(jsonb_build_object(
        'transportista_id', v_chofer, 'recorrido_id', v_rid));
      v_guardados := v_guardados || ARRAY(SELECT (p->>'pedido_id')::bigint
                                            FROM jsonb_array_elements(v_ruta->'pedidos') p);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_estado = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
      -- Un 23505 adentro de aplicar_orden_ruta sólo puede ser uq_recorrido_vigente: otro armado
      -- creó a la vez la ruta de ese chofer (las paradas van por ON CONFLICT). Es concurrencia:
      -- reintentado, encuentra el recorrido y lo edita.
      IF v_estado IN ('40001', '40P01', '55P03', '57014', '57P01', '53200', '53100', '23505') THEN
        RAISE;
      END IF;
      v_fallidas := v_fallidas || jsonb_build_array(jsonb_build_object(
        'transportista_id', v_chofer,
        'nombre', (SELECT nombre FROM perfiles WHERE id = v_chofer),
        'codigo', v_estado,
        'mensaje', v_msg));
    END;
  END LOOP;

  -- Las barridas (mig 142), sólo de los pedidos de las rutas que se guardaron: un dato
  -- informativo. Si fallan, las rutas quedan guardadas igual y se avisa en la respuesta.
  IF p_barridas IS NOT NULL AND jsonb_typeof(p_barridas) = 'array' THEN
    SELECT COALESCE(jsonb_agg(b), '[]'::jsonb) INTO v_barridas
      FROM jsonb_array_elements(p_barridas) b
     WHERE (b->>'pedido_id')::bigint = ANY(v_guardados);
    IF jsonb_array_length(v_barridas) > 0 THEN
      BEGIN
        PERFORM public.actualizar_barridas_recorrido(v_barridas);
      EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS v_estado = RETURNED_SQLSTATE;
        IF v_estado IN ('40001', '40P01', '55P03', '57014', '57P01', '53200', '53100') THEN
          RAISE;
        END IF;
        v_barridas_ok := false;
        RAISE WARNING 'aplicar_ordenes_rutas · no se marcaron las barridas: % %', SQLSTATE, SQLERRM;
      END;
    END IF;
  END IF;

  RETURN jsonb_build_object('recorridos', v_res, 'fallidas', v_fallidas, 'barridas_ok', v_barridas_ok);
END;
$function$;

REVOKE ALL ON FUNCTION public.aplicar_ordenes_rutas(jsonb, date, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.aplicar_ordenes_rutas(jsonb, date, jsonb) TO authenticated, service_role;

COMMENT ON FUNCTION public.aplicar_ordenes_rutas(jsonb, date, jsonb) IS
  'Guarda las rutas de un armado y sus barridas en una llamada (#1677). Cada chofer es su unidad: la ruta que se rechaza vuelve en fallidas con su nombre y no deja nada (D1 del dueño). Admin/encargado.';

-- -------------------------------------------------------------------------
-- 3 · crear_pedido_cambio_en_ruta con la clave del formulario
-- -------------------------------------------------------------------------
-- El CHECK sobre la lista VIGENTE (otras migraciones suman las suyas): si 'comanda_cambio' ya
-- está, nada; si no, el CHECK de hoy más 'comanda_cambio'.
DO $ops$
DECLARE
  v_def text;
  v_ops text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
   WHERE conrelid = 'public.altas_por_clave'::regclass AND conname = 'altas_por_clave_operacion_check';
  SELECT array_agg(m[1] ORDER BY n) INTO v_ops
    FROM regexp_matches(v_def, '''([^'']+)''::text', 'g') WITH ORDINALITY AS x(m, n);
  IF 'comanda_cambio' = ANY (v_ops) THEN
    RAISE NOTICE 'mig 578 · altas_por_clave ya admite comanda_cambio: el CHECK queda como está';
    RETURN;
  END IF;
  ALTER TABLE public.altas_por_clave DROP CONSTRAINT altas_por_clave_operacion_check;
  EXECUTE format('ALTER TABLE public.altas_por_clave ADD CONSTRAINT altas_por_clave_operacion_check '
                 'CHECK (operacion = ANY (ARRAY[%s]))',
                 (SELECT string_agg(quote_literal(o) || '::text', ', ' ORDER BY n)
                    FROM unnest(v_ops || 'comanda_cambio'::text) WITH ORDINALITY AS u(o, n)));
END
$ops$;

-- Una sola firma: con dos, PostgREST no sabe cuál llamar (PGRST203). Un bundle viejo manda los
-- siete parámetros por nombre y entra en la nueva, sin clave.
DROP FUNCTION public.crear_pedido_cambio_en_ruta(integer, bigint, integer, bigint, integer, text, text);

CREATE FUNCTION public.crear_pedido_cambio_en_ruta(
  p_cliente_id integer,
  p_producto_devuelto_id bigint,
  p_cantidad_devuelta integer,
  p_producto_entregado_id bigint,
  p_cantidad_entregada integer,
  p_observaciones text DEFAULT NULL::text,
  p_motivo text DEFAULT 'erroneo'::text,
  p_clave uuid DEFAULT NULL::uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_sucursal BIGINT := public.current_sucursal_id();
  v_user UUID := auth.uid();
  v_nombre_devuelto TEXT;
  v_nombre_entregado TEXT;
  v_pedido_id BIGINT;
  v_contenido TEXT;
  v_previa public.altas_por_clave%ROWTYPE;
BEGIN
  IF v_sucursal IS NULL THEN
    RAISE EXCEPTION 'Sin sucursal activa';
  END IF;
  IF NOT public.es_encargado_o_admin() THEN
    RAISE EXCEPTION 'No autorizado';
  END IF;

  -- mig 578 (#1677): la comanda con la clave del formulario, como registrar_cambio_producto
  -- (Rut-B8). La misma clave con lo mismo devuelve la comanda del primer intento; con otra
  -- cosa, de otra operación, de otro usuario o de otra sucursal: 22023. Sin clave (un PWA de
  -- antes), como siempre. Dos intentos a la vez esperan en la PK de altas_por_clave.
  IF p_clave IS NOT NULL THEN
    v_contenido := md5(jsonb_build_object(
      'cliente', p_cliente_id,
      'devuelto', p_producto_devuelto_id, 'cantidad_devuelta', p_cantidad_devuelta,
      'entregado', p_producto_entregado_id, 'cantidad_entregada', p_cantidad_entregada,
      'observaciones', p_observaciones, 'motivo', COALESCE(p_motivo, 'erroneo'))::text);
    INSERT INTO altas_por_clave (clave, operacion, usuario_id, sucursal_id, contenido)
    VALUES (p_clave, 'comanda_cambio', v_user, v_sucursal, v_contenido)
    ON CONFLICT (clave) DO NOTHING;
    IF NOT FOUND THEN
      SELECT * INTO v_previa FROM altas_por_clave WHERE clave = p_clave;
      IF v_previa.operacion <> 'comanda_cambio' OR v_previa.usuario_id IS DISTINCT FROM v_user
         OR v_previa.sucursal_id <> v_sucursal THEN
        RAISE EXCEPTION 'Esta clave ya se usó para otra operación: recargá la página e intentá de nuevo.'
          USING ERRCODE = '22023';
      END IF;
      IF v_previa.contenido <> v_contenido THEN
        RAISE EXCEPTION 'Este canje ya se cargó para la ruta con el intento anterior y lo que mandaste ahora es distinto: cerrá esta ventana y revisá los pedidos pendientes antes de cargar otro.'
          USING ERRCODE = '22023';
      END IF;
      IF v_previa.entidad_id IS NULL
         OR NOT EXISTS (SELECT 1 FROM pedidos WHERE id = v_previa.entidad_id) THEN
        RAISE EXCEPTION 'Este canje ya se había cargado para la ruta con el intento anterior y no se encuentra: revisá los pedidos pendientes antes de cargarlo de nuevo.'
          USING ERRCODE = '22023';
      END IF;
      RETURN v_previa.entidad_id;
    END IF;
  END IF;

  IF p_cantidad_devuelta <= 0 OR p_cantidad_entregada <= 0 THEN
    RAISE EXCEPTION 'Las cantidades deben ser mayores a 0';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM clientes WHERE id = p_cliente_id AND sucursal_id = v_sucursal
  ) THEN
    RAISE EXCEPTION 'Cliente no encontrado en la sucursal';
  END IF;
  -- #1343: un canje es operar, y con un cliente dado de baja no se opera (#1319).
  IF EXISTS (SELECT 1 FROM clientes WHERE id = p_cliente_id AND NOT activo) THEN
    RAISE EXCEPTION 'El cliente está dado de baja: reactivalo desde Clientes para registrarle un cambio de producto.'
      USING ERRCODE = 'P0001';
  END IF;

  SELECT nombre INTO v_nombre_devuelto FROM productos
   WHERE id = p_producto_devuelto_id AND sucursal_id = v_sucursal;
  IF v_nombre_devuelto IS NULL THEN
    RAISE EXCEPTION 'Producto a devolver no encontrado';
  END IF;
  SELECT nombre INTO v_nombre_entregado FROM productos
   WHERE id = p_producto_entregado_id AND sucursal_id = v_sucursal;
  IF v_nombre_entregado IS NULL THEN
    RAISE EXCEPTION 'Producto a entregar no encontrado';
  END IF;

  -- mig 550 (Rut-B13): con creado_por, como todo pedido (quién lo cargó).
  INSERT INTO pedidos (
    cliente_id, fecha, estado, total, monto_pagado, estado_pago,
    canal, usuario_id, creado_por, sucursal_id
  ) VALUES (
    p_cliente_id, public._tablero_hoy(), 'pendiente', 0, 0, 'pagado',
    'cambio', v_user, v_user, v_sucursal
  ) RETURNING id INTO v_pedido_id;

  INSERT INTO recorrido_cambios (
    pedido_id, cliente_id,
    producto_devuelto_id, producto_devuelto_nombre, cantidad_devuelta,
    producto_entregado_id, producto_entregado_nombre, cantidad_entregada,
    observaciones, sucursal_id, motivo
  ) VALUES (
    v_pedido_id, p_cliente_id,
    p_producto_devuelto_id, v_nombre_devuelto, p_cantidad_devuelta,
    p_producto_entregado_id, v_nombre_entregado, p_cantidad_entregada,
    p_observaciones, v_sucursal, COALESCE(p_motivo,'erroneo')
  );

  IF p_clave IS NOT NULL THEN
    UPDATE altas_por_clave SET entidad_id = v_pedido_id WHERE clave = p_clave;
  END IF;

  RETURN v_pedido_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.crear_pedido_cambio_en_ruta(integer, bigint, integer, bigint, integer, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crear_pedido_cambio_en_ruta(integer, bigint, integer, bigint, integer, text, text, uuid) TO authenticated, service_role;
