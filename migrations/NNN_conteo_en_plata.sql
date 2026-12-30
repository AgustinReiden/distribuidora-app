-- =========================================================================
-- NNN · EL FALTANTE DE UN CONTEO, EN PLATA (auditoría 2026-12, tercera tanda: «Reponer y conteos»)
--
-- Ensayo: scripts/test-conteo-en-plata.sql (falla sin esta migración). Se aplica en LF. Ninguna firma
-- cambia. El orden con la app da igual: la app nueva sin esto no muestra plata, y la app de antes con
-- esto muestra «Actualizá la app» en el estado de resultados recién cuando hay un conteo con faltante.
--
-- El problema: un conteo ajustaba el stock y decía unidades. Lo que faltaba no restaba en ningún lado,
-- mientras que lo mismo roto sí (es una merma).
--
-- Decisiones del dueño (29/12):
-- · lo que falta en un conteo resta del resultado del mes, en un renglón aparte de las mermas;
-- · lo que sobra de un producto NO compensa lo que falta de otro, y los dos se muestran en el conteo, en
--   su historial y en el estado de resultados. El sobrante no suma al resultado.
-- Y cómo se cuenta:
-- · al costo del momento del conteo (costo_valuacion, sin IVA), que queda guardado: un mes cerrado no
--   cambia porque después cambie el costo. El IVA de lo comprado con factura va, como siempre, en su
--   renglón (_eerr_iva_compras), una sola vez;
-- · el mes es el del día argentino del conteo;
-- · lo que aparece de un producto que había faltado lo devuelve, al mismo costo y con el mismo IVA, en el
--   mes en que aparece. Primero lo que faltó último. Lo que pasa de ahí es sobrante;
-- · y al revés: lo que falta de un producto que había sobrado no resta, porque no se perdió (se cargó 190
--   por 100 y se corrigió, o se contó antes de cargar la compra). Baja lo que sobró, no el resultado;
-- · un producto sin costo no resta, y se avisa;
-- · los conteos anteriores a esta migración no tienen valores y no restan: figuran «sin valorizar».
--
-- La plata va en una tabla sólo de server: control_stock_sesiones y stock_historico los lee el depósito,
-- y esto es costo.
--
-- Revertir: volver aplicar_control_stock al cuerpo de la 610 y _eerr_iva_compras y _eerr_periodo a los de
-- la 612, y dropear control_stock_valores, _eerr_conteos, _control_stock_plata, _control_stock_valorizar,
-- la tabla control_stock_valorizacion y control_stock_sesiones_id_sucursal_uk. Se pierde sólo la plata de
-- los conteos hechos en el medio.
-- =========================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('public.aplicar_control_stock(jsonb,text,uuid,boolean)', 'b71cfe5cae3879e612ee0ea8a2a46e3b'),
    ('public._eerr_iva_compras(date,date,bigint[])', '175dedf7f611475b38717a45b979d477'),
    ('public._eerr_periodo(bigint,bigint[],date)', 'adb24268159ca090badc1b05a72f4ac2')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
END
$premisas$;

-- -------------------------------------------------------------------------
-- 1 · Cuánto vale lo que cada conteo encontró de menos y de más
-- -------------------------------------------------------------------------
ALTER TABLE public.control_stock_sesiones
  ADD CONSTRAINT control_stock_sesiones_id_sucursal_uk UNIQUE (id, sucursal_id);

CREATE TABLE public.control_stock_valorizacion (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sesion_id      bigint  NOT NULL,
  sucursal_id    bigint  NOT NULL REFERENCES public.sucursales(id),
  -- NULL si después se borró el producto (sólo se borra uno sin compras ni ventas): la plata queda.
  producto_id    bigint,
  -- falta: había menos. aparece: había más, y es de lo que faltó en `compensa_id`. sobra: había más y no
  -- faltaba. corrige: había menos, y es de lo que había sobrado en `compensa_id`; no resta. Un producto
  -- con más unidades que las que se compensan deja un renglón de cada uno.
  tipo           text    NOT NULL CHECK (tipo IN ('falta', 'aparece', 'sobra', 'corrige')),
  cantidad       integer NOT NULL CHECK (cantidad > 0),
  -- costo_valuacion al aplicar el conteo; el de `aparece` y `corrige`, el de lo que compensan. NULL: sin costo.
  costo_unitario numeric(12,4) CHECK (costo_unitario <> 'NaN'),
  compensa_id    bigint,
  CONSTRAINT control_stock_valorizacion_compensa CHECK ((tipo IN ('aparece', 'corrige')) = (compensa_id IS NOT NULL)),
  CONSTRAINT control_stock_valorizacion_id_sucursal_uk UNIQUE (id, sucursal_id),
  CONSTRAINT control_stock_valorizacion_sesion_fk FOREIGN KEY (sesion_id, sucursal_id)
    REFERENCES public.control_stock_sesiones (id, sucursal_id) ON DELETE CASCADE,
  CONSTRAINT control_stock_valorizacion_producto_fk FOREIGN KEY (producto_id, sucursal_id)
    REFERENCES public.productos (id, sucursal_id) ON DELETE SET NULL (producto_id),
  CONSTRAINT control_stock_valorizacion_compensa_fk FOREIGN KEY (compensa_id, sucursal_id)
    REFERENCES public.control_stock_valorizacion (id, sucursal_id)
);
CREATE INDEX idx_control_stock_valorizacion_sesion ON public.control_stock_valorizacion (sesion_id);
CREATE INDEX idx_control_stock_valorizacion_producto ON public.control_stock_valorizacion (producto_id);
CREATE INDEX idx_control_stock_valorizacion_compensa ON public.control_stock_valorizacion (compensa_id)
  WHERE compensa_id IS NOT NULL;

COMMENT ON TABLE public.control_stock_valorizacion IS
  'La plata de cada conteo, congelada al aplicarlo. Sólo de server: es costo y el depósito lee las sesiones. La lee control_stock_valores() (admin y encargado) y el estado de resultados.';

ALTER TABLE public.control_stock_valorizacion ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.control_stock_valorizacion FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE public.control_stock_valorizacion_id_seq FROM PUBLIC, anon, authenticated;

-- La diferencia de un producto, repartida en sus renglones. La llama aplicar_control_stock con el
-- producto tomado FOR UPDATE.
CREATE FUNCTION public._control_stock_valorizar(p_sesion_id bigint, p_sucursal_id bigint, p_producto_id bigint, p_diferencia integer, p_costo numeric)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_compensan integer;
BEGIN
  -- Lo que hay de más es, primero, de lo que había faltado; y lo que falta, de lo que había sobrado (un
  -- conteo mal cargado y corregido, una compra que se cargó después de contarla). Lo último, primero.
  WITH pendientes AS (
    SELECT f.id, f.costo_unitario,
           f.cantidad - COALESCE((SELECT SUM(a.cantidad) FROM control_stock_valorizacion a WHERE a.compensa_id = f.id), 0) AS queda
      FROM control_stock_valorizacion f
     WHERE f.producto_id = p_producto_id AND f.tipo = CASE WHEN p_diferencia > 0 THEN 'falta' ELSE 'sobra' END
  ),
  orden AS (
    SELECT p.id, p.costo_unitario, p.queda,
           SUM(p.queda) OVER (ORDER BY p.id DESC) - p.queda AS antes
      FROM pendientes p
     WHERE p.queda > 0
  ),
  compensan AS (
    INSERT INTO control_stock_valorizacion (sesion_id, sucursal_id, producto_id, tipo, cantidad, costo_unitario, compensa_id)
    SELECT p_sesion_id, p_sucursal_id, p_producto_id, CASE WHEN p_diferencia > 0 THEN 'aparece' ELSE 'corrige' END,
           LEAST(o.queda, abs(p_diferencia) - o.antes), o.costo_unitario, o.id
      FROM orden o
     WHERE o.antes < abs(p_diferencia)
    RETURNING cantidad
  )
  SELECT COALESCE(SUM(cantidad), 0) INTO v_compensan FROM compensan;

  IF abs(p_diferencia) > v_compensan THEN
    INSERT INTO control_stock_valorizacion (sesion_id, sucursal_id, producto_id, tipo, cantidad, costo_unitario)
    VALUES (p_sesion_id, p_sucursal_id, p_producto_id, CASE WHEN p_diferencia > 0 THEN 'sobra' ELSE 'falta' END,
            abs(p_diferencia) - v_compensan, p_costo);
  END IF;
END;
$function$;

-- -------------------------------------------------------------------------
-- 2 · Lo que faltó y lo que sobró en cada conteo. Lo que compensa otro conteo también se ve entero en el suyo. Un conteo de antes no viene; uno sin diferencias, sí, en 0.
-- -------------------------------------------------------------------------
CREATE FUNCTION public._control_stock_plata(p_sesion_ids bigint[])
 RETURNS TABLE (sesion_id bigint, faltante numeric, sobrante numeric, sin_costo integer)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT s.id,
         round(COALESCE(SUM(v.cantidad * v.costo_unitario) FILTER (WHERE v.tipo IN ('falta', 'corrige')), 0), 2),
         round(COALESCE(SUM(v.cantidad * v.costo_unitario) FILTER (WHERE v.tipo IN ('sobra', 'aparece')), 0), 2),
         (COUNT(DISTINCT COALESCE(v.producto_id, -v.id)) FILTER (WHERE v.costo_unitario IS NULL))::integer
    FROM control_stock_sesiones s
    LEFT JOIN control_stock_valorizacion v ON v.sesion_id = s.id
   WHERE s.id = ANY(p_sesion_ids)
   GROUP BY s.id, s.total_items
  HAVING COUNT(v.id) > 0 OR s.total_items = 0
$function$;

CREATE FUNCTION public.control_stock_valores(p_sesion_ids bigint[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal_id bigint := current_sucursal_id();
BEGIN
  IF NOT es_encargado_o_admin() OR v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'Solo un administrador o un encargado puede ver la plata de un conteo' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((
    SELECT jsonb_agg(to_jsonb(p) ORDER BY p.sesion_id DESC)
      FROM public._control_stock_plata(ARRAY(
             SELECT s.id FROM control_stock_sesiones s
              WHERE s.id = ANY(p_sesion_ids) AND s.sucursal_id = v_sucursal_id)) p
  ), '[]'::jsonb);
END;
$function$;

-- -------------------------------------------------------------------------
-- 3 · Los conteos de un período, para el estado de resultados. `resta`: las unidades que restan (lo que
--     faltó; en negativo, lo que apareció). `ts`: el momento que fija su IVA; el de lo que apareció, el
--     del conteo en que había faltado.
-- -------------------------------------------------------------------------
CREATE FUNCTION public._eerr_conteos(p_desde date, p_hasta date, p_sucursales bigint[])
 RETURNS TABLE (fecha date, sucursal_id bigint, producto_id bigint, resta integer, sobra integer, costo numeric, ts timestamptz)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT (s.fecha AT TIME ZONE 'America/Argentina/Buenos_Aires')::date, s.sucursal_id, v.producto_id,
         CASE v.tipo WHEN 'falta' THEN v.cantidad WHEN 'aparece' THEN -v.cantidad ELSE 0 END,
         CASE v.tipo WHEN 'sobra' THEN v.cantidad WHEN 'corrige' THEN -v.cantidad ELSE 0 END,
         v.costo_unitario, COALESCE(antes.fecha, s.fecha)
    FROM control_stock_sesiones s
    JOIN control_stock_valorizacion v ON v.sesion_id = s.id
    LEFT JOIN control_stock_valorizacion falto ON falto.id = v.compensa_id
    LEFT JOIN control_stock_sesiones antes ON antes.id = falto.sesion_id
   WHERE s.sucursal_id = ANY(p_sucursales)
     AND (s.fecha AT TIME ZONE 'America/Argentina/Buenos_Aires')::date BETWEEN p_desde AND p_hasta
$function$;

REVOKE ALL ON FUNCTION public._control_stock_valorizar(bigint, bigint, bigint, integer, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._control_stock_plata(bigint[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._eerr_conteos(date, date, bigint[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.control_stock_valores(bigint[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public._control_stock_valorizar(bigint, bigint, bigint, integer, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public._control_stock_plata(bigint[]) TO service_role;
GRANT EXECUTE ON FUNCTION public._eerr_conteos(date, date, bigint[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.control_stock_valores(bigint[]) TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 4 · Aplicar el conteo: el cuerpo de la 610 con lo marcado «mig NNN»
-- -------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.aplicar_control_stock(p_ajustes jsonb, p_observaciones text DEFAULT NULL::text, p_planilla_id uuid DEFAULT NULL::uuid, p_camiones_salieron boolean DEFAULT true)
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
  v_plata          record;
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
           public.costo_valuacion(NULL, p.costo_promedio, p.costo_real, p.costo_sin_iva, p.impuestos_internos) AS costo,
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

    -- mig NNN · Cuánta plata es, al costo de ahora. Con el producto ya tomado, así que dos conteos no
    -- compensan el mismo faltante.
    PERFORM public._control_stock_valorizar(v_sesion_id, v_sucursal_id, v_producto_id, v_diferencia, r.costo);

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

  SELECT * INTO v_plata FROM public._control_stock_plata(ARRAY[v_sesion_id]);

  RETURN jsonb_build_object(
    'sesion_id', v_sesion_id,
    'total_items', v_total_items,
    'total_altas', v_total_altas,
    'total_bajas', v_total_bajas,
    'faltante_costo', COALESCE(v_plata.faltante, 0),
    'sobrante_costo', COALESCE(v_plata.sobrante, 0),
    'sin_costo', COALESCE(v_plata.sin_costo, 0),
    'movidos_desde_descarga', v_movidos,
    'aplicados', v_aplicados,
    'no_encontrados', v_no_encontrados,
    'rechazados', v_rechazados
  );
END;
$function$;

-- =========================================================================
-- 5 · El IVA de lo que faltó: el cuerpo de la 612 con lo marcado «mig NNN»
-- =========================================================================
CREATE OR REPLACE FUNCTION public._eerr_iva_compras(p_desde date, p_hasta date, p_sucursales bigint[])
 RETURNS TABLE(mes date, total numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH RECURSIVE vendidas AS MATERIALIZED (
    SELECT p.fecha, p.sucursal_id, i.id AS linea, i.pedido_id, i.producto_id, i.combo_id,
           COALESCE(i.es_bonificacion, false) AS regalo, i.promocion_id,
           i.cantidad / (CASE WHEN i.es_bonificacion
             THEN public.factor_bonificacion(i.unidades_por_bloque_al_crear,
                    CASE WHEN i.unidades_por_bloque_al_crear IS NULL AND i.promocion_id IS NOT NULL
                         THEN public._regalo_modo_del_pedido(i.pedido_id, i.promocion_id, i.sucursal_id) END,
                    pr.unidades_por_bloque)
             ELSE 1 END)::numeric AS q
      FROM pedidos p
      JOIN pedido_items i ON i.pedido_id = p.id
      LEFT JOIN promociones pr ON pr.id = i.promocion_id
     WHERE p.estado = 'entregado' AND p.canal <> 'cambio'  -- con el vale blanco: es el consumo interno
       AND p.fecha BETWEEN p_desde AND p_hasta AND p.sucursal_id = ANY(p_sucursales)
       AND i.producto_id IS NOT NULL
  ),
  -- Lo que devolvió una nota y lo que se mermó. La merma de una nota vale como su línea.
  otras AS MATERIALIZED (
    SELECT n.fecha, n.sucursal_id, n.pedido_item_id AS linea, n.producto_id, -n.cantidad_mercaderia::numeric AS q,
           NULL::timestamptz AS ts
      FROM public._ventas_nc(p_sucursales, p_desde, p_hasta) n
     WHERE n.cantidad_mercaderia <> 0 AND n.producto_id IS NOT NULL
    UNION ALL
    SELECT m.fecha_local, m.sucursal_id, nota.pedido_item_id, m.producto_id, m.cantidad, m.created_at
      FROM public.mermas_valorizadas(p_desde, p_hasta, p_sucursales) m
      LEFT JOIN nota_credito_venta_items nota ON nota.merma_id = m.id
     WHERE m.clasificacion <> 'promocion'
    UNION ALL
    -- mig NNN · Lo que faltó en un conteo, con el IVA del día en que faltó; lo que apareció después lo
    -- devuelve con el mismo. Sin costo no resta, y su IVA tampoco.
    SELECT c.fecha, c.sucursal_id, NULL::bigint, c.producto_id, c.resta, c.ts
      FROM public._eerr_conteos(p_desde, p_hasta, p_sucursales) c
     WHERE c.resta <> 0 AND c.costo IS NOT NULL AND c.producto_id IS NOT NULL
  ),
  -- Todas las líneas: la merma de una nota puede ser de una boleta de otro mes.
  lineas AS MATERIALIZED (
    SELECT v.linea, v.pedido_id, v.producto_id, v.combo_id, v.regalo, v.promocion_id FROM vendidas v
    UNION
    SELECT i.id, i.pedido_id, i.producto_id, i.combo_id, COALESCE(i.es_bonificacion, false), i.promocion_id
      FROM otras o
      JOIN pedido_items i ON i.id = o.linea
  ),
  -- De qué pedido salió cada uno recreado por un cambio de cliente (y ése, si también lo era).
  recreados AS (
    SELECT h.pedido_id, substring(h.valor_nuevo FROM 'cambio de cliente desde pedido #([0-9]+)')::bigint AS original
      FROM pedido_historial h
     WHERE h.campo_modificado = 'cliente_id' AND h.pedido_id IN (SELECT l.pedido_id FROM lineas l)
    UNION
    SELECT h.pedido_id, substring(h.valor_nuevo FROM 'cambio de cliente desde pedido #([0-9]+)')::bigint
      FROM recreados r
      JOIN pedido_historial h ON h.pedido_id = r.original AND h.campo_modificado = 'cliente_id'
  ),
  -- Cada línea en su pedido y, si heredó el costo, en los de antes (la misma línea con la que lo busca
  -- cambiar_cliente_pedido).
  cadena AS (
    SELECT l.linea, l.pedido_id, 0 AS nivel, l.producto_id, l.combo_id, l.regalo, l.promocion_id FROM lineas l
    UNION ALL
    SELECT c.linea, r.original, c.nivel + 1, c.producto_id, c.combo_id, c.regalo, c.promocion_id
      FROM cadena c
      JOIN recreados r ON r.pedido_id = c.pedido_id
     WHERE EXISTS (SELECT 1 FROM pedido_items o
                    WHERE o.pedido_id = r.original AND o.producto_id = c.producto_id
                      AND o.combo_id IS NOT DISTINCT FROM c.combo_id
                      AND COALESCE(o.es_bonificacion, false) = c.regalo
                      AND o.promocion_id IS NOT DISTINCT FROM c.promocion_id)
  ),
  tocados AS MATERIALIZED (SELECT DISTINCT c.pedido_id FROM cadena c),
  ediciones AS (
    SELECT x.pedido_id, max(x.ts) AS ts
      FROM (SELECT h.pedido_id, h.created_at AS ts
              FROM tocados t JOIN pedido_historial h ON h.pedido_id = t.pedido_id AND h.campo_modificado = 'items'
            UNION ALL
            SELECT s.referencia_id, s.created_at
              FROM tocados t JOIN stock_historico s ON s.referencia_id = t.pedido_id AND s.origen = 'pedido_editado') x
     GROUP BY x.pedido_id
  ),
  cambios_regalo AS (
    SELECT s.pedido_id, s.promocion_id, s.producto_sustituto_id AS producto_id, max(s.created_at) AS ts
      FROM pedido_item_sustituciones s
     WHERE s.pedido_id IN (SELECT t.pedido_id FROM tocados t)
     GROUP BY s.pedido_id, s.promocion_id, s.producto_sustituto_id
  ),
  -- El último que le puso el costo: lo que se tocó en el pedido más nuevo de la cadena o, si no se tocó
  -- nada, el alta del más viejo.
  momentos AS (
    SELECT DISTINCT ON (c.linea) c.linea, COALESCE(GREATEST(e.ts, r.ts), p.created_at) AS ts
      FROM cadena c
      JOIN pedidos p ON p.id = c.pedido_id
      LEFT JOIN ediciones e ON e.pedido_id = c.pedido_id
      LEFT JOIN cambios_regalo r ON c.regalo AND r.pedido_id = c.pedido_id
                                AND r.promocion_id = c.promocion_id AND r.producto_id = c.producto_id
     ORDER BY c.linea, (e.ts IS NULL AND r.ts IS NULL),
              CASE WHEN e.ts IS NULL AND r.ts IS NULL THEN -c.nivel ELSE c.nivel END
  ),
  salidas AS MATERIALIZED (
    SELECT date_trunc('month', x.fecha::timestamp)::date AS mes, x.sucursal_id, x.producto_id,
           COALESCE(m.ts, x.ts) AS ts, x.q
      FROM (SELECT v.fecha, v.sucursal_id, v.linea, v.producto_id, v.q, NULL::timestamptz AS ts FROM vendidas v
            UNION ALL SELECT o.fecha, o.sucursal_id, o.linea, o.producto_id, o.q, o.ts FROM otras o) x
      LEFT JOIN momentos m ON m.linea = x.linea
  ),
  juntos AS (
    SELECT u.producto_id, u.desde AS ts, u.orden, u.iva, NULL::date AS mes, NULL::bigint AS sucursal_id, NULL::numeric AS q
      FROM public._eerr_iva_unitario((SELECT min(x.ts) FROM salidas x), (SELECT max(x.ts) FROM salidas x)) u
    UNION ALL
    SELECT s.producto_id, s.ts, NULL, NULL, s.mes, s.sucursal_id, s.q FROM salidas s
  ),
  -- Cada movimiento cae en el grupo del último cambio de promedio de su producto.
  grupos AS (
    SELECT j.*, count(j.orden) OVER (PARTITION BY j.producto_id ORDER BY j.ts, j.orden NULLS LAST
                                     ROWS UNBOUNDED PRECEDING) AS g
      FROM juntos j
  ),
  valuados AS (
    SELECT x.mes, x.sucursal_id, x.q, max(x.iva) OVER (PARTITION BY x.producto_id, x.g) AS iva FROM grupos x
  )
  SELECT t.mes, SUM(t.total)
    FROM (SELECT v.mes, round(SUM(v.q * COALESCE(v.iva, 0)), 2) AS total
            FROM valuados v WHERE v.mes IS NOT NULL GROUP BY v.mes, v.sucursal_id) t
   GROUP BY t.mes;
$function$;

-- =========================================================================
-- 6 · El renglón del estado de resultados: el cuerpo de la 612 con lo marcado «mig NNN»
-- =========================================================================
CREATE OR REPLACE FUNCTION public._eerr_periodo(p_sucursal_id bigint, p_sucursales bigint[], p_mes date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_desde date := date_trunc('month', p_mes::timestamp)::date;
  v_hasta date := (date_trunc('month', p_mes::timestamp) + interval '1 month')::date - 1;
  v_activas bigint[];
  v_todas boolean := public._tiene_todas_las_sucursales();
  v_g jsonb;
  v_k jsonb;
  v_com jsonb;
  v_venta numeric;
  v_venta_bruta numeric;
  v_sin_costo numeric;
  v_cmv numeric;
  v_bonif numeric;
  v_desc numeric;
  v_margen numeric;
  v_mermas numeric;
  v_comision numeric;
  v_contrib numeric;
  v_envios numeric;
  v_iibb jsonb;
  v_iibb_total numeric;
  v_gastos jsonb;
  v_gastos_total numeric;
  v_personal jsonb;
  v_personal_total numeric;
  v_consumo numeric;
  v_conteo jsonb;
  v_resultado numeric;
  v_comp jsonb;
  v_comp_parte numeric;
BEGIN
  SELECT array_agg(s.id ORDER BY s.id) INTO v_activas FROM public.sucursales s WHERE s.activa;

  -- Lo que muestra el gerencial con sus toggles por defecto: sólo entregados, sin comparar, y
  -- la comisión «según reglas» con el mismo alcance (NULL = la Red, _sucursales_red()).
  v_g := public.reporte_gerencial(p_sucursal_id, v_desde, v_hasta, false, false);
  v_k := v_g->'kpis';
  v_com := public.calcular_comisiones(v_desde, v_hasta,
             CASE WHEN p_sucursal_id IS NULL THEN NULL ELSE ARRAY[p_sucursal_id] END);

  v_venta       := COALESCE((v_k->>'venta')::numeric, 0);
  v_venta_bruta := COALESCE((v_k->>'venta_bruta')::numeric, v_venta);
  v_sin_costo   := COALESCE((v_k->>'ingreso_sin_costo')::numeric, 0);
  v_cmv         := COALESCE((v_k->>'cmv')::numeric, 0);
  v_bonif       := COALESCE((v_k->>'bonif')::numeric, 0);
  v_desc        := COALESCE((v_k->>'descuentos_proveedores')::numeric, 0);
  v_margen      := COALESCE((v_k->>'margen_neto')::numeric, 0);
  v_mermas      := COALESCE((v_k->>'mermas')::numeric, 0);
  v_comision    := COALESCE((v_com->'totales'->>'comision')::numeric, 0);
  -- contribucionEstimada (src/utils/contribucionGerencial.ts) con venta_bruta presente: las
  -- notas de crédito ya están dentro del margen y no se restan aparte.
  v_contrib     := v_margen - v_mermas - v_comision;
  v_envios      := COALESCE((v_g->'envios'->>'recaudado')::numeric, 0);

  -- Ingresos brutos estimado: alícuota × venta de cada sucursal, salvo que el mes ya tenga el
  -- pago real (un gasto del rubro de clave ingresos_brutos imputado a ese mes, de esa sucursal
  -- o compartido), que resta en su grupo como cualquier gasto. Una sola sucursal usa la venta
  -- del gerencial; la Red, la de cada sucursal (_eerr_venta_sucursales, la misma cuenta).
  WITH vs AS (
    SELECT s.id, CASE WHEN p_sucursal_id IS NOT NULL THEN v_venta ELSE COALESCE(e.venta, 0) END AS venta
      FROM unnest(p_sucursales) AS s(id)
      LEFT JOIN public._eerr_venta_sucursales(v_desde, v_hasta) e ON e.sucursal_id = s.id
  ),
  pagos AS (
    SELECT s.id, COALESCE(SUM(gm.costo), 0) AS pagado, COUNT(gm.gasto_id) AS n
      FROM unnest(p_sucursales) AS s(id)
      LEFT JOIN public.gastos_por_mes(v_desde, v_hasta, p_sucursales) gm
        ON (gm.sucursal_id = s.id OR gm.compartido)
       AND gm.rubro_id IN (SELECT r.id FROM public.gasto_rubros r WHERE r.clave = 'ingresos_brutos')
     GROUP BY s.id
  ),
  est AS (
    SELECT vs.id, su.nombre::text AS nombre, COALESCE(pc.alicuota_iibb_pct, 0) AS alicuota, vs.venta AS base,
           pagos.n > 0 AS pago_real,
           CASE WHEN pagos.n > 0 THEN 0
                ELSE round(GREATEST(vs.venta, 0) * COALESCE(pc.alicuota_iibb_pct, 0) / 100, 2) END AS monto
      FROM vs
      JOIN pagos ON pagos.id = vs.id
      JOIN public.sucursales su ON su.id = vs.id
      LEFT JOIN public.politicas_comerciales pc ON pc.sucursal_id = vs.id
  )
  SELECT COALESCE(SUM(monto), 0),
         COALESCE(jsonb_agg(jsonb_build_object('sucursal_id', id, 'sucursal', nombre, 'alicuota', alicuota,
                                               'base', base, 'pago_real_cargado', pago_real, 'monto', monto)
                            ORDER BY id), '[]'::jsonb)
    INTO v_iibb_total, v_iibb
    FROM est;

  -- Los gastos de la sucursal (no compartidos), por grupo y rubro, con cada gasto. Con el IVA de
  -- la factura A o M adentro (_eerr_gastos_por_mes, punto 23).
  WITH g AS (
    SELECT gm.grupo, gm.rubro_id, r.nombre AS rubro, gm.gasto_id, gm.sucursal_id, gm.cuota, gm.cuotas,
           gm.costo, x.fecha, x.observacion, x.comprobante, x.comprobante_numero, x.mes_imputado,
           v.patente
      FROM public._eerr_gastos_por_mes(v_desde, v_hasta, p_sucursales) gm
      JOIN public.gastos x ON x.id = gm.gasto_id
      JOIN public.gasto_rubros r ON r.id = gm.rubro_id
      LEFT JOIN public.vehiculos v ON v.id = gm.vehiculo_id
     WHERE NOT gm.compartido AND gm.sucursal_id = ANY(p_sucursales)
  ),
  rub AS (
    SELECT grupo, rubro_id, rubro, SUM(costo) AS total,
           jsonb_agg(jsonb_build_object('gasto_id', gasto_id, 'sucursal_id', sucursal_id, 'fecha', fecha,
                                        'mes_imputado', mes_imputado, 'observacion', observacion,
                                        'comprobante', comprobante, 'comprobante_numero', comprobante_numero,
                                        'vehiculo', patente, 'cuota', cuota, 'cuotas', cuotas, 'monto', costo)
                     ORDER BY fecha, gasto_id) AS gastos
      FROM g GROUP BY grupo, rubro_id, rubro
  ),
  gru AS (
    SELECT grupo, SUM(total) AS total,
           jsonb_agg(jsonb_build_object('rubro_id', rubro_id, 'rubro', rubro, 'total', total, 'gastos', gastos)
                     ORDER BY total DESC, rubro_id) AS rubros
      FROM rub GROUP BY grupo
  )
  SELECT COALESCE(SUM(total), 0),
         COALESCE(jsonb_agg(jsonb_build_object('grupo', grupo, 'total', total, 'rubros', rubros)
                            ORDER BY total DESC, grupo), '[]'::jsonb)
    INTO v_gastos_total, v_gastos
    FROM gru;

  -- El personal de la sucursal: sólo el sueldo devengado (lo liquidado, repartido por días).
  -- La comisión liquidada y su ajuste NO entran: la comisión ya está restada arriba.
  WITH pp AS (
    SELECT p.empleado_id, p.sucursal_id, SUM(p.monto) AS monto
      FROM public.personal_por_mes(v_desde, v_hasta, p_sucursales) p
     WHERE p.concepto = 'sueldo' AND NOT p.compartido AND p.sucursal_id = ANY(p_sucursales)
     GROUP BY p.empleado_id, p.sucursal_id
  )
  SELECT COALESCE(SUM(pp.monto), 0),
         COALESCE(jsonb_agg(jsonb_build_object('empleado_id', pp.empleado_id, 'empleado', e.nombre,
                                               'puesto', e.puesto, 'sucursal_id', pp.sucursal_id, 'monto', pp.monto)
                            ORDER BY pp.monto DESC, pp.empleado_id), '[]'::jsonb)
    INTO v_personal_total, v_personal
    FROM pp JOIN public.empleados e ON e.id = pp.empleado_id;

  -- Lo que se retiró para la casa, el mismo monto del gerencial. Va después de la contribución: el
  -- margen y la contribución siguen siendo los del gerencial. El IVA de las compras lo resta
  -- estado_resultados, que lo calcula una sola vez para los dos meses.
  v_consumo := COALESCE((v_k->'consumo_interno'->>'monto')::numeric, 0);

  -- mig NNN · Lo que faltó en los conteos del mes, al costo de cuando se contó, menos lo que apareció
  -- después. Aparte de las mermas, y después de la contribución: el gerencial no cambia. Lo que sobró sin
  -- haber faltado antes (`sobrante`) se muestra y no suma (decisión del dueño del 29/12).
  SELECT jsonb_build_object(
           'total', COALESCE(SUM(s.total), 0),
           'sobrante', COALESCE(SUM(s.sobrante), 0),
           'sin_costo', COALESCE(SUM(s.sin_costo), 0))
    INTO v_conteo
    FROM (SELECT round(COALESCE(SUM(p.resta * p.costo), 0), 2) AS total,
                 round(COALESCE(SUM(p.sobra * p.costo), 0), 2) AS sobrante,
                 COUNT(*) FILTER (WHERE p.costo IS NULL AND (p.resta > 0 OR p.sobra > 0)) AS sin_costo
            -- Por producto y costo: el sin costo que faltó y apareció en el mes no se avisa.
            FROM (SELECT c.sucursal_id, c.producto_id, c.costo, SUM(c.resta) AS resta, SUM(c.sobra) AS sobra
                    FROM public._eerr_conteos(v_desde, v_hasta, p_sucursales) c
                   GROUP BY c.sucursal_id, c.producto_id, c.costo) p
           GROUP BY p.sucursal_id) s;

  v_resultado := v_contrib + v_envios - v_iibb_total - v_gastos_total - v_personal_total - v_consumo
                 - (v_conteo->>'total')::numeric;

  -- Lo compartido: los gastos compartidos y los sueldos de «las dos», con el reparto GUARDADO
  -- (el del gasto; el del empleado, vigente en el mes; decisión del dueño del 10/12). Cada
  -- renglón se parte al centavo con _reparto_partes: sus partes suman el renglón. La parte de
  -- este alcance es la suma de las de sus sucursales. El sueldo de un empleado de las dos va
  -- con su nombre sólo para quien ve su ficha (un admin de todas las sucursales).
  WITH items AS (
    SELECT row_number() OVER (ORDER BY tipo, ref_id, cuota) AS k, *
      FROM (
        SELECT 'gasto'::text AS tipo, gm.gasto_id AS ref_id, gm.grupo, gm.rubro_id, r.nombre::text AS concepto,
               x.observacion AS detalle, x.fecha, gm.cuota, gm.cuotas, gm.costo AS monto,
               COALESCE(public._gasto_reparto(gm.gasto_id), public._reparto_iguales(v_activas)) AS reparto
          FROM public._eerr_gastos_por_mes(v_desde, v_hasta, v_activas) gm
          JOIN public.gastos x ON x.id = gm.gasto_id
          JOIN public.gasto_rubros r ON r.id = gm.rubro_id
         WHERE gm.compartido
        UNION ALL
        SELECT 'sueldo', p.empleado_id, 'personal', NULL::bigint, e.nombre::text, e.puesto, NULL::date,
               NULL::int, NULL::int, SUM(p.monto),
               COALESCE(public._empleado_reparto(p.empleado_id, v_desde), public._reparto_iguales(v_activas))
          FROM public.personal_por_mes(v_desde, v_hasta, v_activas) p
          JOIN public.empleados e ON e.id = p.empleado_id
         WHERE p.concepto = 'sueldo' AND p.compartido
         GROUP BY p.empleado_id, e.nombre, e.puesto
      ) u
  ),
  partes AS (
    SELECT i.k, rp.sucursal_id, rp.porcentaje, rp.parte
      FROM items i CROSS JOIN LATERAL public._reparto_partes(i.monto, i.reparto) rp
  ),
  por_item AS (
    SELECT i.*, COALESCE((SELECT SUM(pa.parte) FROM partes pa
                           WHERE pa.k = i.k
                             AND (pa.sucursal_id = ANY(p_sucursales)
                                  -- la parte de una sucursal que se desactivó después de repartir la
                                  -- lleva el consolidado: la Red sigue sumando el total.
                                  OR (p_sucursal_id IS NULL AND pa.sucursal_id <> ALL(v_activas)))), 0) AS parte
      FROM items i
  )
  SELECT jsonb_build_object(
           'total', COALESCE((SELECT SUM(monto) FROM items), 0),
           'parte', COALESCE((SELECT SUM(parte) FROM por_item), 0),
           -- Cada renglón con lo que le toca a cada sucursal: la apertura y la prueba de que suman.
           'items', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                              'tipo', pi.tipo,
                              'ref_id', CASE WHEN pi.tipo = 'sueldo' AND NOT v_todas THEN NULL ELSE pi.ref_id END,
                              'grupo', pi.grupo, 'rubro_id', pi.rubro_id,
                              'concepto', CASE WHEN pi.tipo = 'sueldo' AND NOT v_todas
                                               THEN 'Sueldo de un empleado de las dos sucursales' ELSE pi.concepto END,
                              'detalle', CASE WHEN pi.tipo = 'sueldo' AND NOT v_todas THEN NULL ELSE pi.detalle END,
                              'fecha', pi.fecha, 'cuota', pi.cuota, 'cuotas', pi.cuotas, 'monto', pi.monto,
                              'parte', pi.parte,
                              'reparto', (SELECT jsonb_agg(jsonb_build_object(
                                                   'sucursal_id', pa.sucursal_id, 'sucursal', su.nombre::text,
                                                   'porcentaje', pa.porcentaje, 'parte', pa.parte) ORDER BY pa.sucursal_id)
                                            FROM partes pa LEFT JOIN public.sucursales su ON su.id = pa.sucursal_id
                                           WHERE pa.k = pi.k))
                            ORDER BY pi.grupo, pi.monto DESC, pi.k), '[]'::jsonb)
                       FROM por_item pi))
    INTO v_comp;
  v_comp_parte := (v_comp->>'parte')::numeric;

  RETURN jsonb_build_object(
    'mes', v_desde, 'desde', v_desde, 'hasta', v_hasta,
    'ingresos', jsonb_build_object(
      'venta_bruta', v_venta_bruta,
      'notas_credito', v_venta_bruta - v_venta,
      'notas_credito_n', COALESCE((v_k->>'notas_credito_venta_n')::int, 0),
      'venta', v_venta,
      'pedidos', COALESCE((v_k->>'pedidos')::int, 0)),
    'margen_bruto', jsonb_build_object(
      'sin_costo', v_sin_costo, 'cmv', v_cmv, 'bonificaciones', v_bonif,
      'descuentos_proveedores', v_desc, 'total', v_margen,
      'categorias', COALESCE(v_g->'categorias', '[]'::jsonb),
      'bonif_promos', COALESCE(v_g->'bonif_promos', '[]'::jsonb)),
    'contribucion', jsonb_build_object(
      'mermas', v_mermas, 'comisiones', v_comision, 'total', v_contrib,
      'mermas_motivo', COALESCE(v_g->'mermas_motivo', '[]'::jsonb),
      'comisiones_por_vendedor', COALESCE((
        SELECT jsonb_agg(jsonb_build_object('id', p->'id', 'nombre', p->'nombre', 'base', p->'base',
                                            'comision', p->'comision') ORDER BY (p->>'comision')::numeric DESC)
          FROM jsonb_array_elements(COALESCE(v_com->'preventistas', '[]'::jsonb)) p), '[]'::jsonb)),
    'envios', v_envios,
    'ingresos_brutos', jsonb_build_object('total', v_iibb_total, 'sucursales', v_iibb),
    'gastos', jsonb_build_object('total', v_gastos_total, 'grupos', v_gastos),
    'personal', jsonb_build_object('total', v_personal_total, 'empleados', v_personal),
    'consumo_interno', jsonb_build_object('total', v_consumo,
                                          'pedidos', COALESCE((v_k->'consumo_interno'->>'pedidos')::int, 0)),
    'faltantes_conteo', v_conteo,
    'resultado_sucursal', v_resultado,
    'compartidos', v_comp,
    'ganancia', v_resultado - v_comp_parte);
END
$function$;

-- ---------------------------------------------------------------------------
-- Poscondiciones: permisos, definer y search_path, y la tabla cerrada.
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  r record;
  x record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public._control_stock_valorizar(bigint,bigint,bigint,integer,numeric)', false, false),
    ('public._control_stock_plata(bigint[])', false, false),
    ('public._eerr_conteos(date,date,bigint[])', false, false),
    ('public._eerr_iva_compras(date,date,bigint[])', false, false),
    ('public._eerr_periodo(bigint,bigint[],date)', false, false),
    ('public.control_stock_valores(bigint[])', true, true),
    ('public.aplicar_control_stock(jsonb,text,uuid,boolean)', true, true)
  ) AS t(f, definer, app) LOOP
    SELECT prosecdef AS definer, proconfig::text AS cfg INTO x FROM pg_proc WHERE oid = r.f::regprocedure;
    IF x.definer IS DISTINCT FROM r.definer OR x.cfg IS DISTINCT FROM '{"search_path=public, pg_temp"}'
       OR has_function_privilege('anon', r.f, 'EXECUTE')
       OR has_function_privilege('authenticated', r.f, 'EXECUTE') IS DISTINCT FROM r.app
       OR NOT has_function_privilege('service_role', r.f, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig NNN · % no quedó con sus permisos', r.f;
    END IF;
  END LOOP;
  IF has_table_privilege('authenticated', 'public.control_stock_valorizacion', 'SELECT, INSERT, UPDATE, DELETE')
     OR has_table_privilege('anon', 'public.control_stock_valorizacion', 'SELECT, INSERT, UPDATE, DELETE')
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.control_stock_valorizacion'::regclass) THEN
    RAISE EXCEPTION 'mig NNN · control_stock_valorizacion quedó abierta';
  END IF;
END
$post$;

COMMIT;
