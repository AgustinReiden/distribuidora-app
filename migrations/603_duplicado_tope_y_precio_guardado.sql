-- =========================================================================
-- 603 · EL GUARD DE DUPLICADOS CON ROLES Y TOPE, Y EL PRECIO GUARDADO HASTA SU CANTIDAD (#1816)
--
-- Ensayos: scripts/test-duplicado-roles-tope-1816.sql y
-- scripts/test-precio-cantidad-guardada-1816.sql (fallan sin esta migración en los casos [F]).
-- También cambian, por la decisión de abajo, D1, D2, D4 y D7 de
-- scripts/test-rpcs-sucursal-1799.sql y V1, E3 y E8 de
-- scripts/test-venta-cobros-gastos-tanda6-1603.sql. Se aplica en LF. Ninguna firma de la API cambia.
--
-- Decisiones del dueño del 19/12:
-- 1 · verificar_duplicado_cliente («Roles + tope por hora»).
--     a) La usa sólo quien puede dar de alta o editar clientes: es_preventista() (preventista,
--        encargado y admin), lo mismo que piden las policies de alta y de edición de clientes.
--        El resto recibe 42501. El front sólo la llama desde el alta y la edición de un cliente,
--        que ya muestra sólo a esos roles.
--     b) Un no-admin (el encargado incluido) tiene un tope de 60 llamadas por hora corrida, y
--        cuentan todas las que contestaron, encuentren o no un vecino (las rechazadas por el
--        tope no cuentan: pasada la hora vuelve a andar). Pasado el tope la respuesta es
--        {bloquea: true, motivo: 'tope', mensaje}, sin distancia ni cliente, y no un error: así
--        la llamada queda registrada. Las llamadas quedan en verificar_duplicado_consultas, sólo
--        de server (RLS sin policies y sin privilegios para authenticated ni anon); las
--        rechazadas, hasta 2 × tope filas por hora, y la misma RPC borra lo de más de 7 días.
--     c) El aviso a administración sale para todo no-admin que toca un cliente que no puede
--        operar (el encargado opera todos), y se deduplica por quien llama, el cliente y el día
--        argentino (antes, por cliente y 24 horas). El aviso lleva quien llamó en `usuario_id`
--        (y en `preventista_id`, como antes).
-- 2 · precio_fuera_de_politica («Hasta la cantidad guardada»). En la edición, el precio guardado
--     que hoy queda por debajo del piso vale sólo para las unidades que el pedido ya tenía a ese
--     precio o a uno menor, contadas por producto y por unidad (sueltas y en combo juntas, sin
--     los regalos). Las de más cumplen el piso de hoy,
--     o lo edita un admin (la edición del admin no pasa por acá). Con la misma cantidad o menos no
--     cambia nada. Sigue valiendo la regla de antes: si un grupo del producto se achica, el precio
--     guardado no se conserva. Queda afuera, como punto abierto: el grupo desactivado que conserva
--     un precio de escala al bajar la cantidad.
--
-- verificar_duplicado_cliente se reescribe entera sobre el cuerpo vigente (premisa de md5);
-- precio_fuera_de_politica se parcha por ancla (premisa de md5). Los permisos de las dos no
-- cambian.
--
-- Revertir: el cuerpo anterior de verificar_duplicado_cliente (602), el ancla de
-- precio_fuera_de_politica al revés, y DROP TABLE public.verificar_duplicado_consultas.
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
-- Premisas: los cuerpos vivos, y los helpers que se usan.
-- ---------------------------------------------------------------------------
DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.verificar_duplicado_cliente(numeric,numeric,text,bigint)', '5036a213be16d4f43a16ac85b625d126'),
    ('public.precio_fuera_de_politica(jsonb,bigint,bigint,bigint)', 'f2afa13c9a89b0d5589058b6d60b4c14')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig #1816 · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig #1816 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
  FOR r IN SELECT * FROM (VALUES
    ('public._cliente_visible(bigint,bigint,boolean)'),
    ('public._notificar_sucursal_roles(bigint,uuid,character varying,text,text,character varying,bigint,jsonb)'),
    ('public._otra_unidad_misma_puerta(text,text)'),
    ('public._tablero_hoy()'),
    ('public.clave_direccion_cliente(text)'),
    ('public.es_admin()'),
    ('public.es_encargado_o_admin()'),
    ('public.es_preventista()')
  ) AS t(f) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig #1816 · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
  END LOOP;
  IF to_regclass('public.verificar_duplicado_consultas') IS NOT NULL THEN
    RAISE EXCEPTION 'mig #1816 · verificar_duplicado_consultas ya existe';
  END IF;
END
$premisas$;

-- =========================================================================
-- 1 · Las consultas del guard de duplicados (sólo de server).
-- =========================================================================
CREATE TABLE public.verificar_duplicado_consultas (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  usuario_id  uuid NOT NULL REFERENCES public.perfiles(id) ON DELETE CASCADE,
  sucursal_id bigint REFERENCES public.sucursales(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  rechazada   boolean NOT NULL DEFAULT false
);

COMMENT ON TABLE public.verificar_duplicado_consultas IS
  'Llamadas de un no-admin a verificar_duplicado_cliente, para su tope por hora (#1816, decisión '
  'del dueño del 19/12). Sólo de server: la escribe y la purga (7 días) la misma RPC.';

CREATE INDEX verificar_duplicado_consultas_usuario_idx
  ON public.verificar_duplicado_consultas (usuario_id, created_at);
CREATE INDEX verificar_duplicado_consultas_created_idx
  ON public.verificar_duplicado_consultas (created_at);

ALTER TABLE public.verificar_duplicado_consultas ENABLE ROW LEVEL SECURITY;
-- Sin policies: nadie la lee ni la escribe por REST. El default le daría SELECT a authenticated.
REVOKE ALL ON TABLE public.verificar_duplicado_consultas FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.verificar_duplicado_consultas TO service_role;

-- =========================================================================
-- 2 · verificar_duplicado_cliente: roles, tope y aviso por quien llama.
-- =========================================================================
CREATE OR REPLACE FUNCTION public.verificar_duplicado_cliente(p_latitud numeric, p_longitud numeric, p_direccion text, p_excluir_id bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  c_bloqueo_m constant numeric := 1;
  c_aviso_m   constant numeric := 30;
  c_m_x_grado constant numeric := 111320;
  -- #1816 (decisión del dueño del 19/12): llamadas por hora corrida de un no-admin.
  c_tope_hora constant integer := 60;

  v_uid       uuid   := auth.uid();
  v_sucursal  bigint := current_sucursal_id();
  v_clave     text   := clave_direccion_cliente(p_direccion);
  v_dlat      numeric;
  v_dlng      numeric;

  -- v_* es el candidato ELEGIDO; t_* es el de la sonda en curso. Van separados
  -- porque un SELECT ... INTO que no encuentra fila pone las variables en NULL,
  -- y sin esto una sonda vacía borraba el candidato que ya había encontrado la
  -- anterior.
  --
  -- v_codigo es `clientes.codigo`, el número que la app muestra y por el que
  -- busca. v_id es el interno: sirve para la FK de la notificación, nunca para
  -- imprimir (#685).
  v_id        bigint;
  v_codigo    integer;
  v_nombre    text;
  v_activo    boolean;
  v_dist      numeric;
  t_id        bigint;
  t_codigo    integer;
  t_nombre    text;
  t_activo    boolean;
  t_dist      numeric;

  v_bloquea   boolean := false;
  v_avisa     boolean := false;
  v_motivo    text;

  v_visible   boolean := true;
  v_operable  boolean := true;
  v_es_admin  boolean;
  v_aviso     boolean := false;
  v_consultas integer;
  v_filas     integer;
  v_quien     text;
BEGIN
  IF v_uid IS NULL OR v_sucursal IS NULL THEN
    RAISE EXCEPTION 'No se pudo verificar duplicados: sin sesión o sin sucursal activa'
      USING ERRCODE = '42501';
  END IF;

  -- #1816 (a): sólo quien puede dar de alta o editar clientes (las policies de clientes piden
  -- es_preventista(): preventista, encargado y admin). es_preventista() ya mira `activo`.
  IF NOT COALESCE(public.es_preventista(), false) THEN
    RAISE EXCEPTION 'Sólo quien da de alta o edita clientes puede verificar si ya existen'
      USING ERRCODE = '42501';
  END IF;

  v_es_admin := COALESCE(public.es_admin(), false);

  -- #1816 (b): el tope por hora de un no-admin. Cuentan las llamadas que contestaron,
  -- encuentren o no un vecino; las rechazadas por el tope no cuentan, así quien reintenta se
  -- destraba cuando pasa la hora. La pasada de tope no es un error, para que quede registrada:
  -- el front la muestra con su mensaje y no deja guardar. Las rechazadas se anotan hasta
  -- 2 × tope filas por hora (insistir no hace crecer la tabla), y lo de más de 7 días se borra acá.
  IF NOT v_es_admin THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('verificar_duplicado_cliente:' || v_uid::text, 0));
    DELETE FROM verificar_duplicado_consultas WHERE created_at < now() - interval '7 days';
    SELECT count(*) FILTER (WHERE NOT rechazada), count(*) INTO v_consultas, v_filas
      FROM verificar_duplicado_consultas
     WHERE usuario_id = v_uid AND created_at > now() - interval '1 hour';
    IF v_consultas >= c_tope_hora THEN
      IF v_filas < 2 * c_tope_hora THEN
        INSERT INTO verificar_duplicado_consultas (usuario_id, sucursal_id, rechazada)
        VALUES (v_uid, v_sucursal, true);
      END IF;
      RETURN jsonb_build_object(
        'bloquea', true, 'avisa', false, 'motivo', 'tope',
        'mensaje', format('Llegaste al tope de %s verificaciones de clientes por hora. '
                          'Probá de nuevo en un rato o pedile a administración que cargue el cliente.',
                          c_tope_hora),
        'distancia_m', NULL, 'cliente_visible', NULL,
        'aviso_admin', false);
    END IF;
    INSERT INTO verificar_duplicado_consultas (usuario_id, sucursal_id, rechazada)
    VALUES (v_uid, v_sucursal, false);
  END IF;

  -- ---------- Bloqueo 1: misma dirección con altura -----------------------
  IF v_clave IS NOT NULL THEN
    SELECT c.id, c.codigo,
           COALESCE(NULLIF(c.nombre_fantasia, ''), c.razon_social),
           c.activo,
           haversine_m(p_latitud, p_longitud, c.latitud, c.longitud)
      INTO t_id, t_codigo, t_nombre, t_activo, t_dist
      FROM clientes c
     WHERE c.sucursal_id = v_sucursal
       AND (p_excluir_id IS NULL OR c.id <> p_excluir_id)
       AND clave_direccion_cliente(c.direccion) = v_clave
       -- 1596-b7 (#1596): «Local 1» y «Local 2» de la misma puerta no chocan.
       AND NOT _otra_unidad_misma_puerta(p_direccion, c.direccion)
     ORDER BY c.activo DESC, c.id
     LIMIT 1;

    IF FOUND THEN
      v_id := t_id; v_codigo := t_codigo; v_nombre := t_nombre; v_activo := t_activo; v_dist := t_dist;
      v_bloquea := true;
      v_motivo  := 'direccion';
    END IF;
  END IF;

  -- ---------- Bloqueo 2 / Aviso: el vecino más cercano --------------------
  IF NOT v_bloquea AND p_latitud IS NOT NULL AND p_longitud IS NOT NULL THEN
    v_dlat := c_aviso_m / c_m_x_grado;
    v_dlng := c_aviso_m / (c_m_x_grado * GREATEST(cos(radians(p_latitud)), 0.01));

    SELECT c.id, c.codigo,
           COALESCE(NULLIF(c.nombre_fantasia, ''), c.razon_social),
           c.activo,
           haversine_m(p_latitud, p_longitud, c.latitud, c.longitud)
      INTO t_id, t_codigo, t_nombre, t_activo, t_dist
      FROM clientes c
     WHERE c.sucursal_id = v_sucursal
       AND (p_excluir_id IS NULL OR c.id <> p_excluir_id)
       AND c.latitud  IS NOT NULL
       AND c.longitud IS NOT NULL
       AND c.latitud  BETWEEN p_latitud  - v_dlat AND p_latitud  + v_dlat
       AND c.longitud BETWEEN p_longitud - v_dlng AND p_longitud + v_dlng
       AND haversine_m(p_latitud, p_longitud, c.latitud, c.longitud) <= c_aviso_m
     -- 1596-b7 (#1596): primero el que está a menos de 1 m y no es otra unidad de la
     -- misma puerta (ése bloquea, aunque haya otra unidad más cerca); después, el más
     -- cercano, que avisa.
     ORDER BY (haversine_m(p_latitud, p_longitud, c.latitud, c.longitud) < c_bloqueo_m
               AND NOT _otra_unidad_misma_puerta(p_direccion, c.direccion)) DESC,
              haversine_m(p_latitud, p_longitud, c.latitud, c.longitud), c.id
     LIMIT 1;

    IF FOUND THEN
      v_id := t_id; v_codigo := t_codigo; v_nombre := t_nombre; v_activo := t_activo; v_dist := t_dist;
      -- Google pone las dos unidades de una puerta en el mismo punto: es un aviso.
      IF v_dist < c_bloqueo_m
         AND NOT _otra_unidad_misma_puerta(p_direccion, (SELECT c2.direccion FROM clientes c2 WHERE c2.id = t_id)) THEN
        v_bloquea := true;
        v_motivo  := 'punto';
      ELSE
        v_avisa  := true;
        v_motivo := 'distancia';
      END IF;
    END IF;
  END IF;

  IF NOT v_bloquea AND NOT v_avisa THEN
    RETURN jsonb_build_object(
      'bloquea', false, 'avisa', false, 'motivo', NULL,
      'distancia_m', NULL, 'cliente_visible', NULL,
      'aviso_admin', false);
  END IF;

  -- ---------- ¿Puede el caller ver a ese cliente? -------------------------
  -- #1799 (H2): ver al vecino es la regla de mt_clientes_select (_cliente_visible, D52) para
  -- todo el que no es admin ni encargado.
  IF NOT public.es_encargado_o_admin() THEN
    SELECT EXISTS (SELECT 1 FROM public._cliente_visible(c.id, c.sucursal_id, c.reservado_admin))
      INTO v_visible
      FROM clientes c
     WHERE c.id = v_id;
    v_visible := COALESCE(v_visible, false);

    -- #1186: el aviso mira OPERAR, no ver (esClienteOperable; la rama de operar de
    -- mt_clientes_update): sin asignar o asignado a él, y no reservado. Por id, con
    -- inactivos (el guard los mira desde la 199). Admin y encargado operan todos.
    SELECT (
        (NOT EXISTS (SELECT 1 FROM cliente_preventistas cp WHERE cp.cliente_id = c.id)
         OR EXISTS (SELECT 1 FROM cliente_preventistas cp
                     WHERE cp.cliente_id = c.id AND cp.preventista_id = v_uid))
        AND NOT c.reservado_admin
      )
      INTO v_operable
      FROM clientes c
     WHERE c.id = v_id;
    v_operable := COALESCE(v_operable, false);
  END IF;

  -- #1816 (c): avisa todo no-admin que toca un cliente que no puede operar.
  v_aviso := NOT v_es_admin AND NOT v_operable;

  -- ---------- Aviso a administración cuando el vecino está tapado ---------
  -- #1816 (c): uno por quien llama, cliente y día argentino.
  IF v_aviso THEN
    IF NOT EXISTS (
      SELECT 1 FROM notificaciones n
       WHERE n.tipo = 'cliente_duplicado_oculto'
         AND n.entidad_id = v_id
         AND COALESCE(n.payload->>'usuario_id', n.payload->>'preventista_id') = v_uid::text
         AND n.created_at >= (public._tablero_hoy()::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires')
    ) THEN
      SELECT p.nombre INTO v_quien FROM perfiles p WHERE p.id = v_uid;

      PERFORM _notificar_sucursal_roles(
        v_sucursal,
        v_uid,
        'cliente_duplicado_oculto',
        CASE WHEN v_bloquea
             THEN 'Alta de cliente bloqueada por duplicado'
             ELSE 'Alta de cliente muy cerca de otro que no es de su cartera' END,
        COALESCE(v_quien, 'Un usuario')
          || ' intentó cargar un cliente que choca con "'
          || COALESCE(v_nombre, 'sin nombre')
          || '" (#' || v_codigo || '), que no tiene en su cartera'
          || CASE WHEN v_bloquea THEN '. Se bloqueó el alta. '
                  ELSE '. Se le pidió que confirme. ' END
          || 'Puede ser el mismo comercio: revisalo.',
        'cliente',
        v_id,
        jsonb_build_object(
          'usuario_id', v_uid,
          'preventista_id', v_uid,
          'motivo', v_motivo,
          'distancia_m', CASE WHEN v_dist IS NULL THEN NULL ELSE round(v_dist, 1) END,
          'latitud', p_latitud,
          'longitud', p_longitud
        )
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'bloquea', v_bloquea,
    'avisa',   v_avisa,
    'motivo',  v_motivo,
    -- #1799 (H2, decisión del dueño del 17/12): a quien no ve al vecino no le damos una
    -- distancia que cambie con el punto. Va un valor fijo que lleva a la pantalla a la misma
    -- rama de siempre: 0 si bloquea o es otra unidad de la misma puerta, el umbral de aviso si
    -- sólo avisa.
    'distancia_m', CASE WHEN v_dist IS NULL THEN NULL
                        WHEN v_visible THEN round(v_dist, 1)
                        WHEN v_bloquea OR v_dist < c_bloqueo_m THEN 0
                        ELSE c_aviso_m END,
    'cliente_visible', CASE WHEN v_visible
      THEN jsonb_build_object('id', v_id, 'codigo', v_codigo, 'nombre', v_nombre, 'activo', v_activo)
      ELSE NULL END,
    -- #1189: la misma condición del aviso de arriba
    'aviso_admin', v_aviso
  );
END;
$function$;

-- =========================================================================
-- 3 · precio_fuera_de_politica: el precio guardado, hasta la cantidad guardada.
-- =========================================================================
CREATE FUNCTION pg_temp.parche(p_def text, p_ancla text, p_nuevo text, p_n int, p_que text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_n int := (length(p_def) - length(replace(p_def, p_ancla, ''))) / length(p_ancla);
BEGIN
  IF v_n <> p_n THEN
    RAISE EXCEPTION 'mig #1816 · %: el ancla aparece % vez/veces y se esperaba %', p_que, v_n, p_n;
  END IF;
  RETURN replace(p_def, p_ancla, p_nuevo);
END
$f$;

DO $precio$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.precio_fuera_de_politica(jsonb,bigint,bigint,bigint)'::regprocedure);

  v_def := pg_temp.parche(v_def,
$a$  v_techo_sin_escala numeric;
BEGIN
$a$,
$a$  v_techo_sin_escala numeric;
  -- #1816: el precio más bajo de una línea nueva que el precio guardado no cubre.
  v_sin_cubrir       numeric;
BEGIN
$a$,
    1, 'precio_fuera_de_politica (declaración)');

  v_def := pg_temp.parche(v_def,
$a$        v_piso := LEAST(v_piso, v_guardado);
$a$,
$a$        -- #1816 (decisión del dueño del 19/12, «Hasta la cantidad guardada»): el precio
        -- guardado que queda bajo el piso de hoy vale sólo para las unidades que el pedido ya
        -- tenía a ese precio o a uno menor. Se cuenta por producto y por unidad: para cada
        -- precio p bajo el piso, las unidades nuevas a p o menos no pasan de las guardadas a p
        -- o menos. Las de más cumplen el piso de hoy, o las carga un admin. Los precios a
        -- mirar son los de este grupo (suelto o combo excluyente, cada uno con su piso), pero
        -- las unidades nuevas se cuentan en todo el producto, como las guardadas: si no, el
        -- mismo cupo guardado alcanzaba una vez por grupo. El regalo no cuenta de ningún lado.
        SELECT n.precio INTO v_sin_cubrir
          FROM (SELECT DISTINCT NULLIF(e->>'precio_unitario', '')::numeric AS precio
                  FROM jsonb_array_elements(v_items) e
                 WHERE NOT COALESCE((e->>'es_bonificacion')::boolean, false)
                   AND NULLIF(e->>'producto_id', '')::bigint = r.producto
                   AND COALESCE((e->>'_sin_escala')::boolean, false) = r.sin_escala
                   AND NULLIF(e->>'precio_unitario', '')::numeric < v_piso - 0.01) n
         WHERE (SELECT COALESCE(SUM(COALESCE(NULLIF(e->>'cantidad', '')::numeric, 0)), 0)
                  FROM jsonb_array_elements(v_items) e
                 WHERE NOT COALESCE((e->>'es_bonificacion')::boolean, false)
                   AND NULLIF(e->>'producto_id', '')::bigint = r.producto
                   AND NULLIF(e->>'precio_unitario', '')::numeric <= n.precio)
             > (SELECT COALESCE(SUM(pi.cantidad), 0)
                  FROM pedido_items pi
                 WHERE pi.pedido_id = p_pedido_id AND pi.sucursal_id = p_sucursal
                   AND NOT COALESCE(pi.es_bonificacion, false) AND pi.producto_id = r.producto
                   AND COALESCE(pi.precio_sin_combo_unitario, pi.precio_unitario) <= n.precio + 0.005)
         ORDER BY n.precio
         LIMIT 1;
        IF v_sin_cubrir IS NOT NULL THEN
          RETURN format('El precio de %s (%s) está por debajo del que permite la lista para este pedido (%s). Solo un admin puede cargar otro precio. El precio que ya tenía el pedido vale sólo para las unidades que tenía a ese precio.',
                        v_prod.nombre,
                        to_char(v_sin_cubrir, 'FM$999G999G990D00'),
                        to_char(v_piso, 'FM$999G999G990D00'));
        END IF;
        v_piso := LEAST(v_piso, v_guardado);
$a$,
    1, 'precio_fuera_de_politica (hasta la cantidad guardada)');

  -- 531 (B15): el CREATE OR REPLACE lleva la cláusula SET; sin ella la borraría.
  IF position(E' SET search_path TO ''public'', ''pg_temp''\n' IN v_def) = 0 THEN
    RAISE EXCEPTION 'mig #1816 · precio_fuera_de_politica: no encuentro su search_path';
  END IF;
  EXECUTE v_def;
END
$precio$;

-- ---------------------------------------------------------------------------
-- Los permisos no cambian (CREATE OR REPLACE los conserva): se comprueban.
-- ---------------------------------------------------------------------------
DO $permisos$
BEGIN
  IF NOT has_function_privilege('authenticated', 'public.verificar_duplicado_cliente(numeric,numeric,text,bigint)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.verificar_duplicado_cliente(numeric,numeric,text,bigint)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.precio_fuera_de_politica(jsonb,bigint,bigint,bigint)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.precio_fuera_de_politica(jsonb,bigint,bigint,bigint)', 'EXECUTE') THEN
    RAISE EXCEPTION 'mig #1816 · los permisos de las funciones no quedaron como estaban';
  END IF;
  IF has_table_privilege('authenticated', 'public.verificar_duplicado_consultas', 'SELECT')
     OR has_table_privilege('authenticated', 'public.verificar_duplicado_consultas', 'INSERT')
     OR has_table_privilege('anon', 'public.verificar_duplicado_consultas', 'SELECT') THEN
    RAISE EXCEPTION 'mig #1816 · verificar_duplicado_consultas quedó con privilegios REST';
  END IF;
END
$permisos$;

COMMIT;
