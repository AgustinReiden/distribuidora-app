-- =========================================================================
-- 602 · LAS RPCs QUE CRUZABAN DE SUCURSAL (#1799, H2 del endurecimiento)
--
-- Ensayo: scripts/test-rpcs-sucursal-1799.sql (falla sin esta migración en D1 a D4, R1,
-- R3, R5, R6, A1, A2, AU1, E1 y E2; D5 a D7, R2, R4, R7, R8, A3, A4, AU2 y E3 son controles
-- que pasan antes y después). Se aplica en LF. Ninguna firma de la API cambia: un bundle
-- viejo del PWA sigue llamando igual.
--
-- 1 · verificar_duplicado_cliente (F2/F19/F24). Sólo miraba si el que llama ve al vecino
--     cuando su rol base era preventista; a cualquier otro rol le devolvía el id, el
--     código, el nombre y si está activo, más la distancia al decímetro. Ahora ver al
--     vecino es la regla de mt_clientes_select (_cliente_visible, D52) para todo el que no
--     es admin ni encargado. A quien no lo ve no le dice cuál es (decisión del dueño del
--     17/12): sigue bloqueando o avisando con su motivo, sin id, código, nombre ni activo,
--     y la distancia es un valor fijo que no depende del punto (0 si bloquea o es otra
--     unidad de la misma puerta, 30 si sólo avisa): no dice más que `bloquea` y `avisa`.
--     El aviso a administración no cambia.
-- 2 · aplicar_orden_ruta y aplicar_ordenes_rutas (F5, F8, F14, F15).
--     a) El nombre del chofer rechazado (en el mensaje y en `fallidas`) sale sólo si el que
--        llama puede ver ese perfil (perfil_de_sucursal_activa o admin_comparte_sucursal_con,
--        la regla de emails_de_usuarios); si no, «ese usuario» y `nombre` null. Un id de
--        otra sucursal da lo mismo que uno que no existe.
--     b) Un pedido de otra sucursal se rechaza (22023) antes de tomar nada, y el lock de
--        recorridos se acota a la sucursal activa: antes tomaba FOR NO KEY UPDATE los
--        recorridos de otra sucursal por el id de su pedido. Un pedido que ya no existe
--        (borrado con el armado abierto) sigue como antes: este rechazo no lo corta.
-- 3 · cambiar_alicuota_ii y cancelar_alicuota_programada (F11). ii_alicuotas es de toda la
--     empresa y su cambio recalcula los productos de todas las sucursales: las cambia sólo un
--     admin de todas las sucursales, como los encuadres (D49).
-- 4 · auditoria_sucursal_cruzada() y auditoria_integridad() (F12, F16). Son del CI y del
--     cron (service_role); el front no las llama. Dejan de tener EXECUTE para authenticated.
-- 5 · guardar_empleado (F13). La unicidad del usuario y del cliente se miraba antes que su
--     sucursal: el mensaje decía si un cliente o un usuario de otra sucursal estaba
--     vinculado a un empleado. Ahora se mira primero la sucursal.
--
-- Parcha por ancla, con premisa de md5 sobre los cuerpos vivos (ledger en la
-- 20261210232342 visitas_cliente): verificar_duplicado_cliente, aplicar_orden_ruta,
-- aplicar_ordenes_rutas, cambiar_alicuota_ii, cancelar_alicuota_programada y
-- guardar_empleado. Los permisos de las seis no cambian.
--
-- Revertir: los anclas de abajo al revés, y GRANT EXECUTE ON FUNCTION
-- public.auditoria_sucursal_cruzada(), public.auditoria_integridad() TO authenticated.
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
    ('public.verificar_duplicado_cliente(numeric,numeric,text,bigint)', '3f95ea7d1843c7dade9bbc84baf50dd9'),
    ('public.aplicar_orden_ruta(uuid,jsonb,numeric,integer,jsonb,date)', 'b136f54affbb422552e5f308976460ef'),
    ('public.aplicar_ordenes_rutas(jsonb,date,jsonb)', 'af66ba0b1168a6b8c14c09bb9059dfaa'),
    ('public.cambiar_alicuota_ii(bigint,numeric,date)', 'faeeed6f369bd53b4dc0a8962dd54003'),
    ('public.cancelar_alicuota_programada(bigint)', '637a9ac1ab8aef504a8478b8322cc8af'),
    ('public.guardar_empleado(jsonb)', '363c40508a58eb4cfa3810be93cb20cc')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig 602 · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig 602 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
  FOR r IN SELECT * FROM (VALUES
    ('public._cliente_visible(bigint,bigint,boolean)'),
    ('public.perfil_de_sucursal_activa(uuid)'),
    ('public.admin_comparte_sucursal_con(uuid)'),
    ('public.es_admin_de_todas_las_sucursales()'),
    ('public.auditoria_sucursal_cruzada()'),
    ('public.auditoria_integridad()')
  ) AS t(f) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig 602 · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
  END LOOP;
END
$premisas$;

-- Reemplaza un ancla que tiene que aparecer exactamente p_n veces.
CREATE FUNCTION pg_temp.parche(p_def text, p_ancla text, p_nuevo text, p_n int, p_que text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_n int := (length(p_def) - length(replace(p_def, p_ancla, ''))) / length(p_ancla);
BEGIN
  IF v_n <> p_n THEN
    RAISE EXCEPTION 'mig 602 · %: el ancla aparece % vez/veces y se esperaba %', p_que, v_n, p_n;
  END IF;
  RETURN replace(p_def, p_ancla, p_nuevo);
END
$f$;

-- 531 (B15): el CREATE OR REPLACE lleva la cláusula SET; sin ella la borraría.
CREATE FUNCTION pg_temp.ejecutar(p_def text, p_que text) RETURNS void LANGUAGE plpgsql AS $f$
BEGIN
  IF position(E' SET search_path TO ''public'', ''pg_temp''\n' IN p_def) = 0 THEN
    RAISE EXCEPTION 'mig 602 · %: no encuentro su search_path', p_que;
  END IF;
  EXECUTE p_def;
END
$f$;

-- =========================================================================
-- 1 · verificar_duplicado_cliente: ver al vecino es _cliente_visible para todos.
-- =========================================================================
DO $duplicado$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.verificar_duplicado_cliente(numeric,numeric,text,bigint)'::regprocedure);

  v_def := pg_temp.parche(v_def,
$a$  IF v_es_prev THEN
    SELECT (
        (
          (NOT EXISTS (SELECT 1 FROM cliente_preventistas cp WHERE cp.cliente_id = c.id))
          OR EXISTS (SELECT 1 FROM cliente_preventistas cp
                      WHERE cp.cliente_id = c.id AND cp.preventista_id = v_uid)
        )
        AND NOT c.reservado_admin
      )
      -- Historial (mig 358): ya le vendió, aunque hoy lo atienda otro
      OR EXISTS (SELECT 1 FROM pedidos pe WHERE pe.cliente_id = c.id AND pe.usuario_id = v_uid)
      -- Reparto (#1182): el cliente de un pedido que reparte, sin VB
      OR EXISTS (SELECT 1 FROM pedidos pe WHERE pe.cliente_id = c.id AND pe.transportista_id = v_uid
                   AND pe.tipo_factura IS DISTINCT FROM 'VB')
      INTO v_visible
      FROM clientes c
     WHERE c.id = v_id;

    -- #1186:$a$,
$a$  -- #1799 (H2): ver al vecino es la regla de mt_clientes_select (_cliente_visible, D52) para
  -- todo el que no es admin ni encargado, no sólo para el preventista de rol base: el chofer
  -- y el depósito recibían el id, el código y el nombre de un cliente que la RLS les tapa.
  IF NOT public.es_encargado_o_admin() THEN
    SELECT EXISTS (SELECT 1 FROM public._cliente_visible(c.id, c.sucursal_id, c.reservado_admin))
      INTO v_visible
      FROM clientes c
     WHERE c.id = v_id;
    v_visible := COALESCE(v_visible, false);
  END IF;

  IF v_es_prev THEN
    -- #1186:$a$,
    1, 'verificar_duplicado_cliente (quién ve al vecino)');

  v_def := pg_temp.parche(v_def,
$a$    'distancia_m', CASE WHEN v_dist IS NULL THEN NULL ELSE round(v_dist, 1) END,
    'cliente_visible', CASE WHEN v_visible$a$,
$a$    -- #1799 (H2, decisión del dueño del 17/12): a quien no ve al vecino no le damos una
    -- distancia que cambie con el punto (sondeando, se lo ubicaría). Va un valor fijo que
    -- lleva a la pantalla a la misma rama de siempre: 0 si bloquea o es otra unidad de la
    -- misma puerta, el umbral de aviso si sólo avisa. Sólo dice que hay alguien dentro de ese
    -- radio, que es lo que ya dicen `bloquea` y `avisa`.
    'distancia_m', CASE WHEN v_dist IS NULL THEN NULL
                        WHEN v_visible THEN round(v_dist, 1)
                        WHEN v_bloquea OR v_dist < c_bloqueo_m THEN 0
                        ELSE c_aviso_m END,
    'cliente_visible', CASE WHEN v_visible$a$,
    1, 'verificar_duplicado_cliente (la distancia)');

  PERFORM pg_temp.ejecutar(v_def, 'verificar_duplicado_cliente');
END
$duplicado$;

-- =========================================================================
-- 2 · aplicar_orden_ruta: el nombre sólo si se ve, y pedidos sólo de la sucursal activa.
-- =========================================================================
DO $ruta$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.aplicar_orden_ruta(uuid,jsonb,numeric,integer,jsonb,date)'::regprocedure);

  v_def := pg_temp.parche(v_def,
$a$  IF p_transportista_id IS NULL OR NOT public._actua_como_transportista(p_transportista_id, v_sucursal) THEN
    RAISE EXCEPTION 'La ruta no puede salir a nombre de %: no es un chofer activo de esta sucursal.',
      COALESCE((SELECT nombre FROM perfiles WHERE id = p_transportista_id), 'ese usuario')
      USING ERRCODE = '42501';
  END IF;
$a$,
$a$  -- #1799 (H2): el nombre, sólo de un perfil que el que llama puede ver (la regla de
  -- emails_de_usuarios): uno de otra sucursal da lo mismo que un id que no existe.
  IF p_transportista_id IS NULL OR NOT public._actua_como_transportista(p_transportista_id, v_sucursal) THEN
    RAISE EXCEPTION 'La ruta no puede salir a nombre de %: no es un chofer activo de esta sucursal.',
      COALESCE((SELECT nombre FROM perfiles
                 WHERE id = p_transportista_id
                   AND (public.perfil_de_sucursal_activa(p_transportista_id)
                        OR public.admin_comparte_sucursal_con(p_transportista_id))), 'ese usuario')
      USING ERRCODE = '42501';
  END IF;
$a$,
    1, 'aplicar_orden_ruta (el nombre del chofer)');

  v_def := pg_temp.parche(v_def,
$a$  SELECT array_agg((value->>'pedido_id')::BIGINT)
    INTO v_nuevos
  FROM jsonb_array_elements(p_pedidos);
$a$,
$a$  SELECT array_agg((value->>'pedido_id')::BIGINT)
    INTO v_nuevos
  FROM jsonb_array_elements(p_pedidos);

  -- #1799 (H2): un pedido de otra sucursal se rechaza antes de tomar nada: con él, el lock de
  -- abajo tomaba recorridos de otra sucursal. Uno que ya no existe (borrado con el armado
  -- abierto) sigue como antes: no corta nada acá.
  IF EXISTS (SELECT 1 FROM pedidos pe
              WHERE pe.id = ANY(v_nuevos)
                AND pe.sucursal_id IS DISTINCT FROM v_sucursal) THEN
    RAISE EXCEPTION 'Hay pedidos que no son de esta sucursal: volvé a armar la ruta.' USING ERRCODE = '22023';
  END IF;
$a$,
    1, 'aplicar_orden_ruta (pedidos de la sucursal)');

  v_def := pg_temp.parche(v_def,
$a$    WHERE id = v_recorrido_id
       OR id IN (SELECT rp.recorrido_id
                   FROM recorrido_pedidos rp
                  WHERE rp.pedido_id = ANY(v_bloquear))
$a$,
$a$    WHERE (id = v_recorrido_id
           OR id IN (SELECT rp.recorrido_id
                       FROM recorrido_pedidos rp
                      WHERE rp.pedido_id = ANY(v_bloquear)
                        AND rp.sucursal_id = v_sucursal))
      AND sucursal_id = v_sucursal
$a$,
    1, 'aplicar_orden_ruta (el lock de recorridos)');

  PERFORM pg_temp.ejecutar(v_def, 'aplicar_orden_ruta');
END
$ruta$;

-- =========================================================================
-- 2 bis · aplicar_ordenes_rutas: lo mismo para el armado de varias rutas.
-- =========================================================================
DO $rutas$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.aplicar_ordenes_rutas(jsonb,date,jsonb)'::regprocedure);

  -- Las tres lecturas del nombre: las dos del chofer que no reparte acá y la del que falla
  -- adentro de aplicar_orden_ruta.
  v_def := pg_temp.parche(v_def,
$a$(SELECT nombre FROM perfiles WHERE id = v_chofer)$a$,
$a$(SELECT nombre FROM perfiles
                    WHERE id = v_chofer
                      AND (public.perfil_de_sucursal_activa(v_chofer)
                           OR public.admin_comparte_sucursal_con(v_chofer)))$a$,
    3, 'aplicar_ordenes_rutas (el nombre del chofer)');

  v_def := pg_temp.parche(v_def,
$a$    RAISE EXCEPTION 'Un pedido aparece dos veces en el mismo armado' USING ERRCODE = '22023';
  END IF;
$a$,
$a$    RAISE EXCEPTION 'Un pedido aparece dos veces en el mismo armado' USING ERRCODE = '22023';
  END IF;
  -- #1799 (H2): un pedido de otra sucursal se rechaza antes de tomar nada: con él, el lock de
  -- abajo tomaba recorridos de otra sucursal. Uno que ya no existe (borrado con el armado
  -- abierto) sigue como antes: no corta nada acá.
  IF EXISTS (SELECT 1 FROM pedidos pe
              WHERE pe.id = ANY(v_pedidos)
                AND pe.sucursal_id IS DISTINCT FROM v_sucursal) THEN
    RAISE EXCEPTION 'Hay pedidos que no son de esta sucursal: volvé a armar las rutas.' USING ERRCODE = '22023';
  END IF;
$a$,
    1, 'aplicar_ordenes_rutas (pedidos de la sucursal)');

  v_def := pg_temp.parche(v_def,
$a$    WHERE id = ANY(v_actuales)
       OR id IN (SELECT rp.recorrido_id
                   FROM recorrido_pedidos rp
                  WHERE rp.pedido_id = ANY(v_bloquear))
$a$,
$a$    WHERE (id = ANY(v_actuales)
           OR id IN (SELECT rp.recorrido_id
                       FROM recorrido_pedidos rp
                      WHERE rp.pedido_id = ANY(v_bloquear)
                        AND rp.sucursal_id = v_sucursal))
      AND sucursal_id = v_sucursal
$a$,
    1, 'aplicar_ordenes_rutas (el lock de recorridos)');

  PERFORM pg_temp.ejecutar(v_def, 'aplicar_ordenes_rutas');
END
$rutas$;

-- =========================================================================
-- 3 · Las alícuotas de impuestos internos: sólo un admin de todas las sucursales (D49).
-- =========================================================================
DO $alicuotas$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.cambiar_alicuota_ii(bigint,numeric,date)'::regprocedure);
  v_def := pg_temp.parche(v_def,
$a$  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Solo un administrador puede cambiar alicuotas de impuestos internos' USING ERRCODE = '42501';
  END IF;
$a$,
$a$  -- #1799 (H2): la alícuota es de toda la empresa y su cambio recalcula los productos de todas
  -- las sucursales. La cambia sólo un admin de todas, como los encuadres (D49, 1564-b4).
  IF NOT public.es_admin_de_todas_las_sucursales() THEN
    RAISE EXCEPTION 'Las alícuotas de impuestos internos las cambia sólo un administrador de todas las sucursales' USING ERRCODE = '42501';
  END IF;
$a$,
    1, 'cambiar_alicuota_ii (quién)');
  PERFORM pg_temp.ejecutar(v_def, 'cambiar_alicuota_ii');

  v_def := pg_get_functiondef('public.cancelar_alicuota_programada(bigint)'::regprocedure);
  v_def := pg_temp.parche(v_def,
$a$  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Solo un administrador puede cancelar alicuotas de impuestos internos' USING ERRCODE = '42501';
  END IF;
$a$,
$a$  -- #1799 (H2): la misma regla que cambiar_alicuota_ii (D49).
  IF NOT public.es_admin_de_todas_las_sucursales() THEN
    RAISE EXCEPTION 'Las alícuotas de impuestos internos las cancela sólo un administrador de todas las sucursales' USING ERRCODE = '42501';
  END IF;
$a$,
    1, 'cancelar_alicuota_programada (quién)');
  PERFORM pg_temp.ejecutar(v_def, 'cancelar_alicuota_programada');
END
$alicuotas$;

-- =========================================================================
-- 4 · Las auditorías globales son del CI y del cron (service_role), no de una sesión.
--     El front no las llama (#1799, F12 y F16).
-- =========================================================================
REVOKE EXECUTE ON FUNCTION public.auditoria_sucursal_cruzada() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.auditoria_integridad() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auditoria_sucursal_cruzada() TO service_role;
GRANT EXECUTE ON FUNCTION public.auditoria_integridad() TO service_role;

-- =========================================================================
-- 5 · guardar_empleado: la sucursal del usuario y del cliente, antes que su unicidad.
-- =========================================================================
DO $empleado$
DECLARE
  v_def text;
BEGIN
  v_def := pg_get_functiondef('public.guardar_empleado(jsonb)'::regprocedure);

  v_def := pg_temp.parche(v_def,
$a$    IF EXISTS (SELECT 1 FROM empleados WHERE usuario_id = v_usr AND id IS DISTINCT FROM v_id) THEN
      RAISE EXCEPTION 'Ese usuario ya está vinculado a otro empleado';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM usuario_sucursales WHERE usuario_id = v_usr AND (v_dos OR sucursal_id = v_suc)) THEN
      RAISE EXCEPTION 'Ese usuario no tiene asignada la sucursal del empleado';
    END IF;
$a$,
$a$    -- #1799 (H2): la sucursal antes que la unicidad. Al revés, el mensaje decía si el usuario
    -- de otra sucursal estaba vinculado a un empleado.
    IF NOT EXISTS (SELECT 1 FROM usuario_sucursales WHERE usuario_id = v_usr AND (v_dos OR sucursal_id = v_suc)) THEN
      RAISE EXCEPTION 'Ese usuario no tiene asignada la sucursal del empleado';
    END IF;
    IF EXISTS (SELECT 1 FROM empleados WHERE usuario_id = v_usr AND id IS DISTINCT FROM v_id) THEN
      RAISE EXCEPTION 'Ese usuario ya está vinculado a otro empleado';
    END IF;
$a$,
    1, 'guardar_empleado (el usuario)');

  v_def := pg_temp.parche(v_def,
$a$    IF EXISTS (SELECT 1 FROM empleados WHERE cliente_id = v_cli AND id IS DISTINCT FROM v_id) THEN
      RAISE EXCEPTION 'Esa ficha de cliente ya está vinculada a otro empleado';
    END IF;
    -- Los inactivos tambien: el empleado puede tener una ficha vieja.
    IF NOT EXISTS (SELECT 1 FROM clientes WHERE id = v_cli AND (v_dos OR sucursal_id = v_suc)) THEN
      RAISE EXCEPTION 'El cliente tiene que ser de la sucursal del empleado';
    END IF;
$a$,
$a$    -- #1799 (H2): la sucursal antes que la unicidad, como el usuario. Los inactivos tambien:
    -- el empleado puede tener una ficha vieja.
    IF NOT EXISTS (SELECT 1 FROM clientes WHERE id = v_cli AND (v_dos OR sucursal_id = v_suc)) THEN
      RAISE EXCEPTION 'El cliente tiene que ser de la sucursal del empleado';
    END IF;
    IF EXISTS (SELECT 1 FROM empleados WHERE cliente_id = v_cli AND id IS DISTINCT FROM v_id) THEN
      RAISE EXCEPTION 'Esa ficha de cliente ya está vinculada a otro empleado';
    END IF;
$a$,
    1, 'guardar_empleado (el cliente)');

  PERFORM pg_temp.ejecutar(v_def, 'guardar_empleado');
END
$empleado$;

-- ---------------------------------------------------------------------------
-- Poscondiciones: lo nuevo está, lo viejo no, y los permisos son los de antes (salvo
-- las dos auditorías).
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  r record;
  v_src text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.verificar_duplicado_cliente(numeric,numeric,text,bigint)', '_cliente_visible(c.id, c.sucursal_id, c.reservado_admin)', 'pe.usuario_id = v_uid'),
    ('public.aplicar_orden_ruta(uuid,jsonb,numeric,integer,jsonb,date)', 'perfil_de_sucursal_activa(p_transportista_id)', 'WHERE id = p_transportista_id), ''ese usuario'')'),
    ('public.aplicar_ordenes_rutas(jsonb,date,jsonb)', 'perfil_de_sucursal_activa(v_chofer)', '(SELECT nombre FROM perfiles WHERE id = v_chofer)'),
    ('public.cambiar_alicuota_ii(bigint,numeric,date)', 'es_admin_de_todas_las_sucursales()', 'IF NOT public.es_admin() THEN'),
    ('public.cancelar_alicuota_programada(bigint)', 'es_admin_de_todas_las_sucursales()', 'IF NOT public.es_admin() THEN'),
    ('public.guardar_empleado(jsonb)', '#1799 (H2): la sucursal antes que la unicidad, como el usuario', '-- Los inactivos tambien: el empleado puede tener una ficha vieja.')
  ) AS t(f, nuevo, viejo) LOOP
    SELECT prosrc INTO v_src FROM pg_proc WHERE oid = r.f::regprocedure;
    IF position(r.nuevo IN v_src) = 0 OR position(r.viejo IN v_src) > 0 THEN
      RAISE EXCEPTION 'mig 602 · % no quedó como se esperaba', r.f;
    END IF;
    IF (SELECT prosecdef FROM pg_proc WHERE oid = r.f::regprocedure) IS NOT TRUE
       OR has_function_privilege('anon', r.f, 'EXECUTE')
       OR NOT has_function_privilege('authenticated', r.f, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig 602 · % cambió de definer o de permisos', r.f;
    END IF;
  END LOOP;
  -- La distancia del RETURN (no la del aviso a administración, que también la redondea): la
  -- exacta para quien ve al vecino y la fija para quien no.
  IF position($r$WHEN v_visible THEN round(v_dist, 1)
                        WHEN v_bloquea OR v_dist < c_bloqueo_m THEN 0
                        ELSE c_aviso_m END,$r$ IN (SELECT prosrc FROM pg_proc
        WHERE oid = 'public.verificar_duplicado_cliente(numeric,numeric,text,bigint)'::regprocedure)) = 0
     OR position($r$'distancia_m', CASE WHEN v_dist IS NULL THEN NULL ELSE round(v_dist, 1) END,
    'cliente_visible'$r$ IN (SELECT prosrc FROM pg_proc
        WHERE oid = 'public.verificar_duplicado_cliente(numeric,numeric,text,bigint)'::regprocedure)) > 0 THEN
    RAISE EXCEPTION 'mig 602 · verificar_duplicado_cliente no quedó con la distancia por visibilidad en el RETURN';
  END IF;
  FOR r IN SELECT * FROM (VALUES ('public.auditoria_sucursal_cruzada()'), ('public.auditoria_integridad()')) AS t(f) LOOP
    IF has_function_privilege('authenticated', r.f, 'EXECUTE')
       OR has_function_privilege('anon', r.f, 'EXECUTE')
       OR NOT has_function_privilege('service_role', r.f, 'EXECUTE') THEN
      RAISE EXCEPTION 'mig 602 · los permisos de % no quedaron sólo para service_role', r.f;
    END IF;
  END LOOP;
END
$post$;

COMMIT;
