-- =========================================================================
-- NNN · EL AGUINALDO Y LOS PREMIOS VAN EN RENGLÓN PROPIO (después de NNN_conteo_en_plata)
--
-- Se aplica en LF, en una sola transacción. Ensayo: scripts/test-aguinaldo-y-premios.sql (sin esta
-- migración falla).
--
-- QUÉ PASABA
--   El aguinaldo y los premios no tenían dónde cargarse. Sumados al sueldo al liquidar, el sueldo del mes
--   dejaba de ser el sueldo; como ajuste a favor, se pagaban y no restaban en el estado de resultados.
--
-- Decisiones del dueño (29/12/2026): van en renglón propio, no sumados al sueldo, y el aguinaldo resta
-- entero en el mes de su fecha (no se reparte en el semestre).
--
-- QUÉ CAMBIA
--   1 · empleado_movimientos admite 'aguinaldo' y 'premio': siempre a favor (menos la reversa), y el premio
--       con su porqué. Guardan la sucursal del empleado y si era de las dos al cargarlos
--       (sucursal_al_cargar, de_las_dos_al_cargar), como la liquidación guarda las suyas: si después se
--       pasa de sucursal, el mes ya cargado no se muda. La tabla es sólo de server: sin grants.
--   2 · registrar_movimiento_empleado los acepta, y revertir_movimiento_empleado los revierte.
--   3 · _aguinaldo_premios_por_mes(desde, hasta, sucursales), sólo de server: lo cargado en esas fechas que
--       no se revirtió. Uno revertido sale del mes en que estaba y no resta en el de la reversa: estaba mal
--       cargado.
--   4 · _eerr_periodo: la clave aguinaldo_premios, que resta en el resultado de la sucursal; el del empleado
--       de las dos va a lo compartido con el reparto de su ficha, sin su nombre para quien no la ve.
--   5 · _empleado_guardar_reparto: con un aguinaldo o un premio ya repartido, el reparto nuevo rige desde el
--       mes en curso, como con un sueldo liquidado. Sin esto, cambiarlo reescribía los meses anteriores.
--   6 · _rubro_es_sueldo frena también «premio» y «premios», salvo los de clientes, los sorteos y las rifas, y
--       el del seguro (lo que se paga por la póliza). guardar_rubro_gasto dice dónde se cargan: como gasto se
--       contarían dos veces.
--
-- LO QUE NO CAMBIA: _liquidacion_json ya trae los movimientos sueltos, así que se pagan solos o con la
-- liquidación siguiente. personal_por_mes sigue siendo sueldo y comisión: el aviso de los sueldos sin
-- liquidar no los cuenta. Lo ya sumado a un sueldo queda como está.
--
-- ORDEN: después de NNN_conteo_en_plata (se escribe sobre su _eerr_periodo; el nombre de este archivo la deja
-- atrás también en el CI, que las aplica por orden alfabético) y antes que la app. La app
-- anterior no sabe titular estos movimientos: hay que recargarla antes de abrir la cuenta de quien tenga uno.
--
-- PREMISAS: md5(prosrc) de las cinco funciones de Personal y de Gastos, y la lista de tipos. En
-- _eerr_periodo, cada parte que se toca aparece una sola vez.
-- LOCKS: empleado_movimientos (pocas filas): dos columnas sin default, una FK y cuatro CHECK, con lock_timeout.
-- La FK frena además las escrituras de sucursales hasta el COMMIT; las lecturas, no.
-- EMBEDS DE POSTGREST: la FK nueva es de una tabla sin grants para authenticated: no se lee por REST.
--
-- Revertir: sólo sin aguinaldos ni premios cargados (son plata de la cuenta). Los seis cuerpos de antes,
-- DROP de _aguinaldo_premios_por_mes, de los tres CHECK y de las dos columnas, y la lista de tipos de antes.
-- =========================================================================

BEGIN;

DO $lf$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
END
$lf$;

SET LOCAL lock_timeout = '5s';

DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.registrar_movimiento_empleado(bigint,jsonb,uuid)', '9b31925ab82d19d6b64b409677d24c4a'),
    ('public.revertir_movimiento_empleado(bigint,text)',        '55f7de0f87a071341e2427a4c3273e0f'),
    ('public._empleado_guardar_reparto(bigint,boolean,jsonb)',  '513400b343733754b846ae3550023164'),
    ('public._rubro_es_sueldo(text)',                           '485a4abcd8cb80c9dda358c4596283f7'),
    ('public.guardar_rubro_gasto(jsonb)',                       '5fa8517fcb300769f3b646d2f88f2cf6')
  ) AS t(f, h)
  LOOP
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure(r.f);
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
  IF (SELECT prosrc FROM pg_proc WHERE oid = to_regprocedure('public._eerr_periodo(bigint,bigint[],date)'))
       NOT LIKE '%faltantes_conteo%' THEN
    RAISE EXCEPTION 'mig NNN · falta NNN_conteo_en_plata: va antes que ésta';
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v FROM pg_constraint
   WHERE conrelid = 'public.empleado_movimientos'::regclass AND conname = 'empleado_movimientos_tipo_check';
  IF v IS DISTINCT FROM 'CHECK ((tipo = ANY (ARRAY[''mercaderia''::text, ''reintegro''::text, ''adelanto''::text, ''ajuste''::text, ''sueldo''::text, ''comision''::text, ''ajuste_comision''::text, ''pago''::text, ''faltante''::text, ''rotura''::text])))' THEN
    RAISE EXCEPTION 'mig NNN · la lista de tipos de movimiento cambió: %', v;
  END IF;
END
$premisas$;

-- Reemplaza una parte de un cuerpo que tiene que aparecer una sola vez.
CREATE FUNCTION pg_temp.agp_parche(p_def text, p_viejo text, p_nuevo text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n int := (length(p_def) - length(replace(p_def, p_viejo, ''))) / length(p_viejo);
BEGIN
  IF n <> 1 THEN
    RAISE EXCEPTION 'mig NNN · un ancla aparece % veces (esperaba 1): %', n, left(p_viejo, 120);
  END IF;
  RETURN replace(p_def, p_viejo, p_nuevo);
END
$f$;

-- -------------------------------------------------------------------------
-- 1 · Los dos tipos, con la foto de la ficha al cargarlos
-- -------------------------------------------------------------------------
ALTER TABLE public.empleado_movimientos
  ADD COLUMN sucursal_al_cargar bigint
    CONSTRAINT empleado_movimientos_sucursal_al_cargar_fkey REFERENCES public.sucursales(id),
  ADD COLUMN de_las_dos_al_cargar boolean,
  DROP CONSTRAINT empleado_movimientos_tipo_check,
  ADD CONSTRAINT empleado_movimientos_tipo_check CHECK (tipo IN
    ('mercaderia', 'reintegro', 'adelanto', 'ajuste', 'sueldo', 'comision', 'ajuste_comision', 'pago', 'faltante',
     'rotura', 'aguinaldo', 'premio')),
  ADD CONSTRAINT empleado_movimientos_aguinaldo_premio_positivo
    CHECK (tipo NOT IN ('aguinaldo', 'premio') OR revierte_id IS NOT NULL OR monto > 0),
  ADD CONSTRAINT empleado_movimientos_premio_con_obs
    CHECK (tipo <> 'premio' OR observacion IS NOT NULL),
  ADD CONSTRAINT empleado_movimientos_aguinaldo_premio_foto
    CHECK ((tipo IN ('aguinaldo', 'premio')) = (sucursal_al_cargar IS NOT NULL)
           AND (tipo IN ('aguinaldo', 'premio')) = (de_las_dos_al_cargar IS NOT NULL));

COMMENT ON COLUMN public.empleado_movimientos.sucursal_al_cargar IS
  'Sólo del aguinaldo y del premio: la sucursal del empleado al cargarlo, que es la que lo resta en el estado de resultados.';
COMMENT ON COLUMN public.empleado_movimientos.de_las_dos_al_cargar IS
  'Sólo del aguinaldo y del premio: si el empleado era de las dos sucursales al cargarlo (va a lo compartido).';

-- -------------------------------------------------------------------------
-- 2 · Cargarlos y revertirlos
-- -------------------------------------------------------------------------
DO $movimientos$
DECLARE
  v_def text := pg_get_functiondef('public.registrar_movimiento_empleado(bigint,jsonb,uuid)'::regprocedure);
BEGIN
  v_def := pg_temp.agp_parche(v_def,
$a$  IF v_tipo IS NULL OR v_tipo NOT IN ('adelanto', 'ajuste', 'pago') THEN
    RAISE EXCEPTION 'Un movimiento a mano es un adelanto en efectivo, un pago o un ajuste';
  END IF;
  IF v_tipo IN ('adelanto', 'pago') THEN
    IF v_monto IS NULL OR v_monto <= 0 THEN
      RAISE EXCEPTION 'El monto tiene que ser mayor a cero';
    END IF;
    v_monto := -v_monto;
$a$,
$a$  IF v_tipo IS NULL OR v_tipo NOT IN ('adelanto', 'ajuste', 'pago', 'aguinaldo', 'premio') THEN
    RAISE EXCEPTION 'Un movimiento a mano es un adelanto en efectivo, un pago o un ajuste, o un aguinaldo o un premio';
  END IF;
  IF v_tipo IN ('adelanto', 'pago', 'aguinaldo', 'premio') THEN
    IF v_monto IS NULL OR v_monto <= 0 THEN
      RAISE EXCEPTION 'El monto tiene que ser mayor a cero';
    END IF;
    IF v_tipo = 'premio' AND v_obs IS NULL THEN
      RAISE EXCEPTION 'El premio necesita una observación que diga por qué';
    END IF;
    -- El aguinaldo y el premio son a su favor; el adelanto y el pago, plata que ya recibió.
    IF v_tipo IN ('adelanto', 'pago') THEN
      v_monto := -v_monto;
    END IF;
$a$);
  v_def := pg_temp.agp_parche(v_def,
$a$                                    rendicion_transportista_id, rendicion_fecha, rendicion_sucursal_id)
  VALUES (v_e.id, v_fecha, v_tipo, v_monto, v_obs, auth.uid(), v_rt, v_rf, v_rs)
$a$,
$a$                                    rendicion_transportista_id, rendicion_fecha, rendicion_sucursal_id,
                                    sucursal_al_cargar, de_las_dos_al_cargar)
  VALUES (v_e.id, v_fecha, v_tipo, v_monto, v_obs, auth.uid(), v_rt, v_rf, v_rs,
          CASE WHEN v_tipo IN ('aguinaldo', 'premio') THEN v_e.sucursal_id END,
          CASE WHEN v_tipo IN ('aguinaldo', 'premio') THEN v_e.de_las_dos END)
$a$);
  EXECUTE v_def;

  v_def := pg_get_functiondef('public.revertir_movimiento_empleado(bigint,text)'::regprocedure);
  v_def := pg_temp.agp_parche(v_def,
    $a$v_m.tipo NOT IN ('adelanto', 'ajuste', 'pago', 'rotura') THEN$a$,
    $a$v_m.tipo NOT IN ('adelanto', 'ajuste', 'pago', 'rotura', 'aguinaldo', 'premio') THEN$a$);
  v_def := pg_temp.agp_parche(v_def,
$a$                                    merma_id, salvedad_id)
$a$,
$a$                                    merma_id, salvedad_id, sucursal_al_cargar, de_las_dos_al_cargar)
$a$);
  v_def := pg_temp.agp_parche(v_def,
$a$          v_m.merma_id, v_m.salvedad_id)
$a$,
$a$          v_m.merma_id, v_m.salvedad_id, v_m.sucursal_al_cargar, v_m.de_las_dos_al_cargar)
$a$);
  EXECUTE v_def;
END
$movimientos$;

-- -------------------------------------------------------------------------
-- 3 · Lo cargado en un período
-- -------------------------------------------------------------------------
CREATE FUNCTION public._aguinaldo_premios_por_mes(p_desde date, p_hasta date, p_sucursales bigint[])
 RETURNS TABLE(empleado_id bigint, sucursal_id bigint, compartido boolean, tipo text, monto numeric)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT m.empleado_id, m.sucursal_al_cargar, m.de_las_dos_al_cargar, m.tipo, sum(m.monto)
    FROM empleado_movimientos m
   WHERE m.tipo IN ('aguinaldo', 'premio') AND m.revierte_id IS NULL
     AND m.fecha BETWEEN p_desde AND p_hasta
     AND (m.sucursal_al_cargar = ANY(p_sucursales) OR m.de_las_dos_al_cargar)
     -- El revertido estaba mal cargado: no resta en su mes, y su reversa tampoco suma en el suyo.
     AND NOT EXISTS (SELECT 1 FROM empleado_movimientos rv WHERE rv.revierte_id = m.id)
   GROUP BY 1, 2, 3, 4;
$function$;

COMMENT ON FUNCTION public._aguinaldo_premios_por_mes(date, date, bigint[]) IS
  'El aguinaldo y los premios cargados entre dos fechas y no revertidos, por empleado, con la sucursal que tenía al cargarlos. Como personal_por_mes, trae los compartidos de todas. Sólo de server: la usa _eerr_periodo.';

REVOKE ALL ON FUNCTION public._aguinaldo_premios_por_mes(date, date, bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._aguinaldo_premios_por_mes(date, date, bigint[]) TO service_role;

-- -------------------------------------------------------------------------
-- 4 · El estado de resultados
-- -------------------------------------------------------------------------
DO $eerr$
DECLARE
  v_def text := pg_get_functiondef('public._eerr_periodo(bigint,bigint[],date)'::regprocedure);
BEGIN
  v_def := pg_temp.agp_parche(v_def,
$a$  v_personal_total numeric;
$a$,
$a$  v_personal_total numeric;
  v_extras jsonb;
$a$);
  v_def := pg_temp.agp_parche(v_def,
$a$    FROM pp JOIN public.empleados e ON e.id = pp.empleado_id;
$a$,
$a$    FROM pp JOIN public.empleados e ON e.id = pp.empleado_id;

  -- mig NNN · El aguinaldo y los premios, aparte del sueldo y enteros en el mes de su fecha (decisiones
  -- del dueño del 29/12). Los de un empleado de las dos van abajo, en lo compartido.
  WITH ap AS (
    SELECT p.empleado_id, p.sucursal_id,
           COALESCE(SUM(p.monto) FILTER (WHERE p.tipo = 'aguinaldo'), 0) AS aguinaldo,
           COALESCE(SUM(p.monto) FILTER (WHERE p.tipo = 'premio'), 0) AS premio,
           SUM(p.monto) AS monto
      FROM public._aguinaldo_premios_por_mes(v_desde, v_hasta, p_sucursales) p
     WHERE NOT p.compartido
     GROUP BY p.empleado_id, p.sucursal_id
  )
  SELECT jsonb_build_object(
           'total', COALESCE(SUM(ap.monto), 0),
           'empleados', COALESCE(jsonb_agg(jsonb_build_object(
                          'empleado_id', ap.empleado_id, 'empleado', e.nombre, 'puesto', e.puesto,
                          'sucursal_id', ap.sucursal_id, 'aguinaldo', ap.aguinaldo, 'premio', ap.premio,
                          'monto', ap.monto) ORDER BY ap.monto DESC, ap.empleado_id), '[]'::jsonb))
    INTO v_extras
    FROM ap JOIN public.empleados e ON e.id = ap.empleado_id;
$a$);
  v_def := pg_temp.agp_parche(v_def,
$a$ - v_gastos_total - v_personal_total - v_consumo
$a$,
$a$ - v_gastos_total - v_personal_total - v_consumo
                 - (v_extras->>'total')::numeric
$a$);
  v_def := pg_temp.agp_parche(v_def,
$a$         GROUP BY p.empleado_id, e.nombre, e.puesto
      ) u
$a$,
$a$         GROUP BY p.empleado_id, e.nombre, e.puesto
        UNION ALL
        SELECT p.tipo, p.empleado_id, 'personal', NULL::bigint, initcap(p.tipo) || ' de ' || e.nombre, e.puesto,
               NULL::date, NULL::int, NULL::int, SUM(p.monto),
               COALESCE(public._empleado_reparto(p.empleado_id, v_desde), public._reparto_iguales(v_activas))
          FROM public._aguinaldo_premios_por_mes(v_desde, v_hasta, v_activas) p
          JOIN public.empleados e ON e.id = p.empleado_id
         WHERE p.compartido
         GROUP BY p.tipo, p.empleado_id, e.nombre, e.puesto
      ) u
$a$);
  -- Quien no ve la ficha ve el monto, no de quién es: igual que con el sueldo.
  v_def := pg_temp.agp_parche(v_def,
    $a$'ref_id', CASE WHEN pi.tipo = 'sueldo' AND NOT v_todas THEN$a$,
    $a$'ref_id', CASE WHEN pi.tipo <> 'gasto' AND NOT v_todas THEN$a$);
  v_def := pg_temp.agp_parche(v_def,
$a$'concepto', CASE WHEN pi.tipo = 'sueldo' AND NOT v_todas
                                               THEN 'Sueldo de un empleado de las dos sucursales' ELSE$a$,
$a$'concepto', CASE WHEN pi.tipo <> 'gasto' AND NOT v_todas
                                               THEN initcap(pi.tipo) || ' de un empleado de las dos sucursales' ELSE$a$);
  v_def := pg_temp.agp_parche(v_def,
    $a$'detalle', CASE WHEN pi.tipo = 'sueldo' AND NOT v_todas THEN$a$,
    $a$'detalle', CASE WHEN pi.tipo <> 'gasto' AND NOT v_todas THEN$a$);
  v_def := pg_temp.agp_parche(v_def,
$a$    'personal', jsonb_build_object('total', v_personal_total, 'empleados', v_personal),
$a$,
$a$    'personal', jsonb_build_object('total', v_personal_total, 'empleados', v_personal),
    'aguinaldo_premios', v_extras,
$a$);
  EXECUTE v_def;
END
$eerr$;

-- -------------------------------------------------------------------------
-- 5 · Cambiar el reparto no reescribe un mes que ya repartió algo
-- -------------------------------------------------------------------------
DO $reparto$
BEGIN
  EXECUTE pg_temp.agp_parche(pg_get_functiondef('public._empleado_guardar_reparto(bigint,boolean,jsonb)'::regprocedure),
$a$                  WHERE l.empleado_id = p_empleado_id AND l.de_las_dos) THEN
$a$,
$a$                  WHERE l.empleado_id = p_empleado_id AND l.de_las_dos)
     -- mig NNN: un aguinaldo o un premio se reparte aunque no haya ningún sueldo liquidado.
     AND NOT EXISTS (SELECT 1 FROM public.empleado_movimientos m
                      WHERE m.empleado_id = p_empleado_id AND m.de_las_dos_al_cargar) THEN
$a$);
END
$reparto$;

-- -------------------------------------------------------------------------
-- 6 · Como gasto se contarían dos veces
-- -------------------------------------------------------------------------
DO $rubros$
DECLARE
  v_def text := pg_get_functiondef('public._rubro_es_sueldo(text)'::regprocedure);
BEGIN
  v_def := pg_temp.agp_parche(v_def,
$a$transferencias?)\M')
$a$,
$a$transferencias?)\M')
      -- mig NNN: los premios van en la cuenta del empleado. Sí son gasto los de clientes, los sorteos y las
      -- rifas, y el del seguro, que es lo que se paga por la póliza.
      OR (y.n ~ '\mpremios?\M' AND y.n !~ '\m(clientes?|sorteos?|rifas?|seguros?)\M')
$a$);
  EXECUTE v_def;

  v_def := pg_get_functiondef('public.guardar_rubro_gasto(jsonb)'::regprocedure);
  v_def := pg_temp.agp_parche(v_def,
    $a$'Los sueldos no son un gasto: salen de las liquidaciones del personal'$a$,
    $a$'Los sueldos no son un gasto: salen de las liquidaciones del personal. El aguinaldo y los premios se cargan en la cuenta del empleado'$a$);
  EXECUTE v_def;
END
$rubros$;

-- -------------------------------------------------------------------------
-- 7 · Poscondiciones
-- -------------------------------------------------------------------------
DO $post$
DECLARE
  v text;
BEGIN
  -- El CHECK del nombre usa _rubro_es_sueldo y no se vuelve a mirar solo.
  SELECT string_agg(nombre, ', ') INTO v FROM public.gasto_rubros WHERE public._rubro_es_sueldo(nombre);
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · hay rubros de gasto que pasan a ser de la cuenta del empleado: %', v;
  END IF;
  SELECT string_agg(t.f, ', ') INTO v
    FROM (VALUES ('public.registrar_movimiento_empleado(bigint,jsonb,uuid)', true, true),
                 ('public.revertir_movimiento_empleado(bigint,text)', true, true),
                 ('public.guardar_rubro_gasto(jsonb)', true, true),
                 ('public._empleado_guardar_reparto(bigint,boolean,jsonb)', false, false),
                 ('public._rubro_es_sueldo(text)', false, false),
                 ('public._eerr_periodo(bigint,bigint[],date)', false, false),
                 ('public._aguinaldo_premios_por_mes(date,date,bigint[])', false, false)) t(f, definer, autenticado)
    JOIN pg_proc p ON p.oid = to_regprocedure(t.f)
   WHERE p.prosecdef <> t.definer OR NOT 'search_path=public, pg_temp' = ANY(p.proconfig)
      OR has_function_privilege('anon', p.oid, 'EXECUTE')
      OR has_function_privilege('authenticated', p.oid, 'EXECUTE') <> t.autenticado
      OR NOT has_function_privilege('service_role', p.oid, 'EXECUTE');
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · cambiaron los permisos, el DEFINER o el search_path de: %', v;
  END IF;
END
$post$;

NOTIFY pgrst, 'reload schema';

COMMIT;
