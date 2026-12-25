-- =========================================================================
-- 610 · CONTAR EL STOCK SIN INVENTAR SOBRANTES (auditoría 2026-12, puntos 06-1, 06-2, 06-3 y 08-3)
--
-- Ensayos: scripts/test-control-stock-tiene-que-haber.sql (falla sin esta migración) y
-- scripts/concurrencia/conteo-y-venta.sh (una venta a la vez que la planilla).
-- Se aplica en LF. Va ANTES que la app: en el medio, la app de antes no puede aplicar una planilla y
-- el rechazo le dice que se actualice.
--
-- El problema: el stock baja al cargar el pedido y los fardos salen cuando se va el camión. En el
-- medio están vendidos y en el piso, el conteo los ve (decisión del dueño: «cuentan todo lo que ven»)
-- y la planilla los medía contra el stock libre: 60 libres y 40 vendidos, contados 100, sumaban 40.
--
-- La regla: TIENE QUE HABER = stock + vendido que sigue en el depósito, y la diferencia es lo contado
-- menos eso. Qué sigue en el depósito lo dice UNA función, _vendido_en_deposito, para la planilla y
-- para aplicarla:
--   · pendiente o en preparación (también la boleta que volvió sin entregar): sigue;
--   · «en camino» con la ruta para mañana o después: sigue (pasa a «en camino» al armar la ruta);
--   · «en camino» con la ruta de hoy: aparte, en_camiones_de_hoy. El sistema no sabe a qué hora sale el
--     camión, así que se pregunta al bajar la planilla (decisión del dueño del 24/12);
--   · «en camino» con la ruta de un día anterior, o sin ruta en curso: ya salió;
--   · entregado o cancelado: no cuenta.
-- El día es el argentino. De los regalos, sólo los que bajaron stock (regalo_mueve_stock_foto).
--
-- Qué cambia:
--   1. _vendido_en_deposito(sucursal), nueva, sólo de server.
--   2. planilla_control_stock(), nueva, para admin y encargado: la planilla sale del servidor.
--   3. aplicar_control_stock suma p_camiones_salieron (DEFAULT true; NULL vale true) y cada renglón
--      trae tiene_que_haber. Sin él se rechaza todo. Con los productos tomados se vuelve a calcular: si
--      no es el de la planilla, el producto va a rechazados con motivo 'se_movio'. Una venta en el
--      medio no lo cambia; una compra, una rotura o el camión, sí. Cambia la decisión de #1254: lo que
--      se movió entre la descarga y el conteo ya no queda adentro de la diferencia.
--      Se borra la firma de tres y se crea la de cuatro: dos firmas darían PGRST203. La app de antes,
--      que manda tres, entra por el default.
--
-- LOCKS: los de siempre (la sesión, y los productos FOR UPDATE por id). Lo vendido se lee después, sin
-- lock: una venta, su edición o su cancelación mueven el stock del mismo producto y esperan a ese lock.
-- Armar o cerrar una ruta no toca productos y no espera: en ese segundo vale lo que se leyó.
--
-- PREMISA (md5 de prosrc): aplicar_control_stock es la de la 517. Todo o nada.
--
-- Revertir: DROP de las tres y CREATE de la de la 517 con sus permisos.
-- =========================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $premisas$
DECLARE
  v text;
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
  IF to_regprocedure('public.aplicar_control_stock(jsonb,text,uuid)') IS NULL
     OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'aplicar_control_stock') <> 1 THEN
    RAISE EXCEPTION 'mig 610 · aplicar_control_stock no es una sola, de (jsonb, text, uuid): rehacer sobre lo vigente';
  END IF;
  SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = 'public.aplicar_control_stock(jsonb,text,uuid)'::regprocedure;
  IF v IS DISTINCT FROM '1de7b4e2272118f1abcf2c6e5f629c5e' THEN
    RAISE EXCEPTION 'mig 610 · aplicar_control_stock cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', v;
  END IF;
END
$premisas$;

-- -------------------------------------------------------------------------
-- 1 · Lo vendido que sigue en el piso, por producto
-- -------------------------------------------------------------------------
-- Una pasada por los pedidos abiertos de la sucursal, que son pocos: no recibe los productos, para que
-- a nadie se le ocurra llamarla de a uno (y para que el plan no arranque por el historial de cada uno).
CREATE FUNCTION public._vendido_en_deposito(p_sucursal_id bigint)
 RETURNS TABLE (producto_id bigint, vendido_en_deposito integer, en_camiones_de_hoy integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH abiertos AS MATERIALIZED (
    SELECT pe.id, pe.estado,
           -- El día de su ruta en curso. El más nuevo si estuviera en dos (datos de antes de #1313):
           -- una boleta cuenta una sola vez.
           CASE WHEN pe.estado = 'asignado' THEN
             (SELECT max(r.fecha)
                FROM recorrido_pedidos rp
                JOIN recorridos r ON r.id = rp.recorrido_id
               WHERE rp.pedido_id = pe.id
                 AND rp.estado_entrega = 'pendiente'
                 AND r.estado = 'en_curso')
           END AS dia_ruta
      FROM pedidos pe
     WHERE pe.sucursal_id = p_sucursal_id
       AND pe.estado IN ('pendiente', 'en_preparacion', 'asignado')
  )
  SELECT pi.producto_id,
         COALESCE(sum(pi.cantidad) FILTER (WHERE a.estado <> 'asignado' OR a.dia_ruta > public._tablero_hoy()), 0)::integer,
         COALESCE(sum(pi.cantidad) FILTER (WHERE a.dia_ruta = public._tablero_hoy()), 0)::integer
    FROM abiertos a
    JOIN pedido_items pi ON pi.pedido_id = a.id
   WHERE (a.estado <> 'asignado' OR a.dia_ruta >= public._tablero_hoy())
     AND pi.producto_id IS NOT NULL
     AND (NOT COALESCE(pi.es_bonificacion, false) OR pi.regalo_mueve_stock_foto)
   GROUP BY pi.producto_id
$function$;

REVOKE ALL ON FUNCTION public._vendido_en_deposito(bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._vendido_en_deposito(bigint) TO service_role;

-- -------------------------------------------------------------------------
-- 2 · La planilla
-- -------------------------------------------------------------------------
CREATE FUNCTION public.planilla_control_stock()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal_id bigint;
  v_planilla    jsonb;
BEGIN
  IF NOT es_encargado_o_admin() THEN
    RAISE EXCEPTION 'Solo un administrador o un encargado puede descargar la planilla de control de stock'
      USING ERRCODE = '42501';
  END IF;
  v_sucursal_id := current_sucursal_id();
  IF v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'No hay sucursal activa' USING ERRCODE = '42501';
  END IF;

  -- El stock y lo vendido, en la misma consulta: por separado, una venta que entra en el medio se
  -- restaría y no se sumaría. Van también los dados de baja, que pueden tener fardos, y ningún costo.
  -- tiene_que_haber es el de «los camiones de hoy ya salieron»; con «todavía no» se le suma
  -- en_camiones_de_hoy.
  SELECT jsonb_build_object(
           'sucursal_id', v_sucursal_id,
           'sucursal',    (SELECT s.nombre FROM sucursales s WHERE s.id = v_sucursal_id),
           'leida_at',    statement_timestamp(),
           'productos',   COALESCE(jsonb_agg(jsonb_build_object(
             'producto_id',         p.id,
             'codigo',              p.codigo,
             'nombre',              p.nombre,
             'categoria',           p.categoria,
             'stock',               p.stock,
             'vendido_en_deposito', COALESCE(v.vendido_en_deposito, 0),
             'en_camiones_de_hoy',  COALESCE(v.en_camiones_de_hoy, 0),
             'tiene_que_haber',     p.stock + COALESCE(v.vendido_en_deposito, 0)
           ) ORDER BY p.nombre, p.id), '[]'::jsonb))
    INTO v_planilla
    FROM productos p
    LEFT JOIN public._vendido_en_deposito(v_sucursal_id) v ON v.producto_id = p.id
   WHERE p.sucursal_id = v_sucursal_id;
  RETURN v_planilla;
END;
$function$;

REVOKE ALL ON FUNCTION public.planilla_control_stock() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.planilla_control_stock() TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 3 · Aplicarla: el cuerpo de la 517 con lo marcado «mig NNN»
-- -------------------------------------------------------------------------
DROP FUNCTION public.aplicar_control_stock(jsonb, text, uuid);

CREATE FUNCTION public.aplicar_control_stock(p_ajustes jsonb, p_observaciones text DEFAULT NULL::text, p_planilla_id uuid DEFAULT NULL::uuid, p_camiones_salieron boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal_id    bigint;
  v_usuario_id     uuid;
  v_sesion_id      bigint;
  v_previa         record;
  v_total_items    integer := 0;
  v_total_altas    integer := 0;
  v_total_bajas    integer := 0;
  v_movidos        integer := 0;
  v_ajuste         jsonb;
  v_num            numeric;
  v_ids            bigint[];
  v_producto_id    bigint;
  r                record;
  v_salieron       boolean := COALESCE(p_camiones_salieron, true);
  v_stock_real     integer;
  v_stock_planilla integer;
  v_stock_actual   integer;
  v_haber_planilla integer;
  v_diferencia     integer;
  v_stock_nuevo    integer;
  v_aplicados      jsonb := '[]'::jsonb;
  v_no_encontrados jsonb := '[]'::jsonb;
  v_rechazados     jsonb := '[]'::jsonb;
BEGIN
  IF NOT es_admin() THEN
    RAISE EXCEPTION 'Solo un administrador puede aplicar ajustes de control de stock';
  END IF;

  v_sucursal_id := current_sucursal_id();
  IF v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'No hay sucursal activa';
  END IF;
  v_usuario_id := auth.uid();

  IF jsonb_typeof(COALESCE(p_ajustes, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'Los ajustes tienen que venir en una lista';
  END IF;

  /* #1295 · Una planilla se aplica una vez, y para saberlo tiene que traer su
     id (la celda "ID de planilla" de la descarga). El DEFAULT NULL es para el
     bundle viejo del PWA, que no lo manda: encuentra la función y choca acá
     con un mensaje. Lo mismo una planilla bajada antes de la mig 416. */
  IF p_planilla_id IS NULL THEN
    RAISE EXCEPTION 'La planilla no trae su identificador ("ID de planilla"). Actualizá la app, descargá una planilla nueva y volvé a contar.';
  END IF;

  /* #1254 · Todo o nada, antes de tocar el stock. Cada fila contada trae el
     conteo (stock_real) y el stock que tenía el sistema al descargar la
     planilla (stock_planilla, la columna "Stock Sistema"). Los dos tienen que
     ser enteros: un 2,5 quedaba en 3 sin aviso (redondeaban el front y esta
     función), y un conteo de unidades con decimales es un error de tipeo, no
     algo para adivinar. Una fila sin conteo (null o '') es un ítem que no se
     controló y se saltea, como siempre: no se ajusta a 0. Un bundle viejo del
     PWA no manda stock_planilla y choca acá, en vez de pisar el stock. */
  FOR v_ajuste IN SELECT e FROM jsonb_array_elements(COALESCE(p_ajustes, '[]'::jsonb)) e
  LOOP
    IF COALESCE(v_ajuste->>'producto_id', '') !~ '^[0-9]+$' THEN
      RAISE EXCEPTION 'Hay un ajuste sin un producto válido: %', v_ajuste;
    END IF;
    CONTINUE WHEN v_ajuste->>'stock_real' IS NULL OR btrim(v_ajuste->>'stock_real') = '';

    IF jsonb_typeof(v_ajuste->'stock_real') <> 'number' THEN
      RAISE EXCEPTION 'El stock contado del producto % tiene que ser un número entero, y vino %',
        v_ajuste->>'producto_id', v_ajuste->'stock_real';
    END IF;
    v_num := (v_ajuste->>'stock_real')::numeric;
    IF v_num < 0 OR v_num <> trunc(v_num) THEN
      RAISE EXCEPTION 'El stock contado del producto % tiene que ser un entero mayor o igual a 0, y vino %',
        v_ajuste->>'producto_id', v_num;
    END IF;

    IF jsonb_typeof(v_ajuste->'stock_planilla') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'Falta el stock que traía la planilla para el producto % (columna "Stock Sistema"). Actualizá la app y volvé a cargar la planilla.',
        v_ajuste->>'producto_id';
    END IF;
    v_num := (v_ajuste->>'stock_planilla')::numeric;
    -- 1558-b7 (#1558): y no negativo, como el contado. Un stock de sistema
    -- negativo no existe (productos_stock_no_negativo): es un error de tipeo, y
    -- la diferencia que se aplicaba era de mas.
    IF v_num < 0 OR v_num <> trunc(v_num) THEN
      RAISE EXCEPTION 'El stock de la planilla del producto % tiene que ser un entero mayor o igual a 0, y vino %',
        v_ajuste->>'producto_id', v_num;
    END IF;

    /* mig 610 · Lo que tiene que haber en el piso, según la planilla: contra eso se mide lo
       contado. La app de antes no lo manda (medía contra el stock libre, y lo vendido que
       seguía en el depósito entraba como sobrante): se rechaza todo, sin sesión. */
    IF jsonb_typeof(v_ajuste->'tiene_que_haber') IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'La planilla no dice cuánto tiene que haber del producto %. Actualizá la app, descargá una planilla nueva y volvé a contar.',
        v_ajuste->>'producto_id';
    END IF;
    v_num := (v_ajuste->>'tiene_que_haber')::numeric;
    IF v_num < 0 OR v_num <> trunc(v_num) THEN
      RAISE EXCEPTION 'Lo que tiene que haber del producto % tiene que ser un entero mayor o igual a 0, y vino %. Descargá una planilla nueva y volvé a contar.',
        v_ajuste->>'producto_id', v_num;
    END IF;
  END LOOP;

  -- Con la diferencia, una fila repetida se aplicaría dos veces.
  SELECT (e->>'producto_id')::bigint INTO v_producto_id
    FROM jsonb_array_elements(COALESCE(p_ajustes, '[]'::jsonb)) e
   WHERE e->>'stock_real' IS NOT NULL AND btrim(e->>'stock_real') <> ''
   GROUP BY 1
  HAVING count(*) > 1
   ORDER BY 1
   LIMIT 1;
  IF v_producto_id IS NOT NULL THEN
    RAISE EXCEPTION 'El producto % está más de una vez en la planilla', v_producto_id;
  END IF;

  /* #1295 · La sesión nace con el id de la planilla, que es único. Si ya hay
     una con ese id (o la hay a la par: el INSERT espera a la otra carga y, si
     confirma, no inserta), la planilla ya se aplicó y se rechaza ENTERA,
     aunque traiga filas nuevas o corregidas: su "Stock Sistema" es el de la
     descarga, no el de hoy, y aplicarla otra vez restaba de nuevo la
     diferencia de cada fila. Lo que se rechazó la primera vez se vuelve a
     contar con una planilla nueva. */
  INSERT INTO control_stock_sesiones (usuario_id, sucursal_id, observaciones, planilla_id)
  VALUES (v_usuario_id, v_sucursal_id, p_observaciones, p_planilla_id)
  ON CONFLICT (planilla_id) DO NOTHING
  RETURNING id INTO v_sesion_id;

  IF v_sesion_id IS NULL THEN
    /* #1374 · El id es único en toda la base, pero esta función no pasa por
       RLS: el detalle de la planilla anterior sale sólo si es de esta sucursal. */
    SELECT s.id, s.fecha, s.total_items INTO v_previa
      FROM control_stock_sesiones s
     WHERE s.planilla_id = p_planilla_id
       AND s.sucursal_id = v_sucursal_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Esta planilla ya se cargó en otra sucursal: no se vuelve a aplicar. Para volver a contar, descargá una planilla nueva.';
    END IF;
    RAISE EXCEPTION 'Esta planilla ya se cargó el % (control N° %, % producto(s) ajustado(s)): no se vuelve a aplicar. Para volver a contar, descargá una planilla nueva.',
      to_char(v_previa.fecha AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM/YYYY HH24:MI'),
      v_previa.id, v_previa.total_items;
  END IF;

  /* mig 240 · el ledger lo escribe el trigger, no esta funcion.
     Antes habia un INSERT a mano en stock_historico ADEMAS del que ya dejaba
     trg_stock_historico por el UPDATE: dos filas por diferencia, una util y
     una 'auto' anonima. Ahora se etiqueta el contexto y la unica fila que
     queda es la del trigger, con la sesion y el usuario adentro --lo mismo que
     lee fetchDetalle, que filtra origen='control_stock'--.
     'control_stock' NO esta en la lista blanca de sincronizar_lotes_stock a
     proposito: un conteo que encuentra unidades de mas no sabe de que lote
     son, y van a la bolsa sin vencimiento, igual que antes con 'auto'. El
     camino de BAJADA del trigger no mira el origen, asi que un conteo a la
     baja sigue consumiendo FEFO como siempre. */
  PERFORM set_config('app.stock_origen',   'control_stock', true);
  PERFORM set_config('app.stock_ref_tipo', 'control_stock_sesion', true);
  PERFORM set_config('app.stock_ref_id',   v_sesion_id::text, true);
  PERFORM set_config('app.stock_user_id',  COALESCE(v_usuario_id::text, ''), true);

  /* #1255 · Los productos en orden de id, todos antes de mover el primero:
     el orden de crear_pedido_completo. En el orden de la planilla, un control
     [B, A] y una venta [A, B] se bloqueaban entre sí (40P01). Cada UPDATE baja
     después a los lotes de su producto (trg_lotes_sincronizar): producto antes
     que lote, como la venta. */
  SELECT array_agg(DISTINCT (e->>'producto_id')::bigint ORDER BY (e->>'producto_id')::bigint)
    INTO v_ids
    FROM jsonb_array_elements(COALESCE(p_ajustes, '[]'::jsonb)) e
   WHERE e->>'stock_real' IS NOT NULL AND btrim(e->>'stock_real') <> '';

  PERFORM 1
     FROM productos
    WHERE sucursal_id = v_sucursal_id AND id = ANY(COALESCE(v_ids, '{}'::bigint[]))
    ORDER BY id
      FOR UPDATE;

  /* mig 610 · Con los productos ya tomados, y recién ahora, lo que tiene que haber de cada uno:
     una venta que se estaba guardando ya confirmó, y sus líneas se ven junto con el stock que
     bajó. Es una sola consulta para toda la planilla (el ORDER BY la arma entera antes de la
     primera vuelta, así que los UPDATE de abajo no la cambian). */
  FOR r IN
    SELECT a.producto_id, a.stock_real, a.stock_planilla, a.tiene_que_haber,
           p.id IS NOT NULL AS encontrado, p.stock,
           p.stock + COALESCE(v.vendido_en_deposito, 0)
             + CASE WHEN v_salieron THEN 0 ELSE COALESCE(v.en_camiones_de_hoy, 0) END AS haber_ahora
      FROM (SELECT (e->>'producto_id')::bigint                  AS producto_id,
                   (e->>'stock_real')::numeric::integer         AS stock_real,
                   (e->>'stock_planilla')::numeric::integer     AS stock_planilla,
                   (e->>'tiene_que_haber')::numeric::integer    AS tiene_que_haber
              FROM jsonb_array_elements(COALESCE(p_ajustes, '[]'::jsonb)) e
             WHERE e->>'stock_real' IS NOT NULL AND btrim(e->>'stock_real') <> '') a
      LEFT JOIN productos p ON p.id = a.producto_id AND p.sucursal_id = v_sucursal_id
      LEFT JOIN public._vendido_en_deposito(v_sucursal_id) v ON v.producto_id = p.id
     ORDER BY a.producto_id
  LOOP
    v_producto_id    := r.producto_id;
    v_stock_real     := r.stock_real;
    v_stock_planilla := r.stock_planilla;
    v_haber_planilla := r.tiene_que_haber;
    v_stock_actual   := r.stock;

    IF NOT r.encontrado THEN
      v_no_encontrados := v_no_encontrados || jsonb_build_object('producto_id', v_producto_id);
      CONTINUE;
    END IF;

    /* mig 610 · Una venta baja el stock y sube lo vendido: lo que tiene que haber no cambia. Si
       cambió, algo entró al piso o salió de él (una compra, una rotura, el camión) y no se sabe
       si se contó antes o después: ese producto se cuenta de nuevo, aunque lo contado coincida
       con la planilla. */
    IF r.haber_ahora <> v_haber_planilla THEN
      v_rechazados := v_rechazados || jsonb_build_object(
        'producto_id',           v_producto_id,
        'stock_planilla',        v_stock_planilla,
        'stock_contado',         v_stock_real,
        'stock_actual',          v_stock_actual,
        'tiene_que_haber',       v_haber_planilla,
        'tiene_que_haber_ahora', r.haber_ahora,
        'motivo',                'se_movio'
      );
      CONTINUE;
    END IF;

    /* #1254 · El conteo entra como DIFERENCIA, sobre el stock de ahora: lo vendido desde la
       descarga ya bajó el stock y no vuelve. mig 610: la diferencia es contra lo que tiene que
       haber en el piso, no contra el stock libre. */
    v_diferencia := v_stock_real - v_haber_planilla;
    CONTINUE WHEN v_diferencia = 0;

    v_stock_nuevo := v_stock_actual + v_diferencia;
    IF v_stock_nuevo < 0 THEN
      -- Hay menos en el piso que lo vendido: no alcanza para lo que falta entregar.
      -- No se aplica; hay que volver a contar.
      v_rechazados := v_rechazados || jsonb_build_object(
        'producto_id',    v_producto_id,
        'stock_planilla', v_stock_planilla,
        'stock_contado',  v_stock_real,
        'stock_actual',   v_stock_actual,
        'tiene_que_haber', v_haber_planilla,
        'motivo',         'quedaria_negativo'
      );
      CONTINUE;
    END IF;

    UPDATE productos SET stock = v_stock_nuevo, updated_at = now()
    WHERE id = v_producto_id AND sucursal_id = v_sucursal_id;

    v_total_items := v_total_items + 1;
    IF v_diferencia > 0 THEN
      v_total_altas := v_total_altas + v_diferencia;
    ELSE
      v_total_bajas := v_total_bajas + abs(v_diferencia);
    END IF;
    IF v_stock_actual <> v_stock_planilla THEN
      v_movidos := v_movidos + 1;
    END IF;

    v_aplicados := v_aplicados || jsonb_build_object(
      'producto_id', v_producto_id,
      'stock_planilla', v_stock_planilla,
      'stock_contado', v_stock_real,
      'tiene_que_haber', v_haber_planilla,
      'stock_anterior', v_stock_actual,
      'stock_nuevo', v_stock_nuevo,
      'diferencia', v_diferencia,
      'movido_desde_descarga', v_stock_actual <> v_stock_planilla
    );
  END LOOP;

  UPDATE control_stock_sesiones
  SET total_items = v_total_items, total_altas = v_total_altas, total_bajas = v_total_bajas
  WHERE id = v_sesion_id;

  RETURN jsonb_build_object(
    'sesion_id', v_sesion_id,
    'total_items', v_total_items,
    'total_altas', v_total_altas,
    'total_bajas', v_total_bajas,
    'movidos_desde_descarga', v_movidos,
    'aplicados', v_aplicados,
    'no_encontrados', v_no_encontrados,
    'rechazados', v_rechazados
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.aplicar_control_stock(jsonb, text, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.aplicar_control_stock(jsonb, text, uuid, boolean) TO authenticated, service_role;

DO $post$
DECLARE
  r record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.aplicar_control_stock(jsonb,text,uuid,boolean)', true,  true),
    ('public.planilla_control_stock()',                       true,  true),
    ('public._vendido_en_deposito(bigint)',                   false, false)
  ) AS t(f, definer, app) LOOP
    IF (SELECT prosecdef FROM pg_proc WHERE oid = r.f::regprocedure) IS DISTINCT FROM r.definer
       OR has_function_privilege('anon', r.f, 'EXECUTE')
       OR has_function_privilege('authenticated', r.f, 'EXECUTE') IS DISTINCT FROM r.app
       OR NOT has_function_privilege('service_role', r.f, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig 610 · % no quedó con sus permisos', r.f;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'aplicar_control_stock') <> 1 THEN
    RAISE EXCEPTION 'mig 610 · quedó más de una aplicar_control_stock';
  END IF;
END
$post$;

COMMIT;
