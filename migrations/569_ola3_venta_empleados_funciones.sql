-- =========================================================================
-- NNN_b · OLA 3 · VENTA A EMPLEADOS, PARTE 2 DE 2: LOS REPORTES Y LAS METAS
-- (#1727, parte de #1690)
--
-- Se aplica en LF, DESPUÉS de NNN_a_ola3_venta_empleados_base.sql (lo verifica). Ensayos:
-- scripts/test-ola3-reportes-adelanto.sql y scripts/test-ola3-metas-venta-empleados.sql (sin las dos
-- migraciones fallan; con ellas, ENSAYO OK).
--
-- Decisiones del dueño:
--   28/11 · lo que compra un empleado ES venta: los reportes de venta por vendedor la cuentan por
--           defecto.
--   02/12 · el filtro no es «lo pagado con adelanto» sino «venta a empleados» (venta interna contra
--           externa): «Venta a empleados: Incluirla / Sacarla», por defecto Incluirla. Venta a
--           empleados es toda boleta cuyo cliente está vinculado a una ficha de empleado
--           (empleados.cliente_id), se haya pagado como se haya pagado. «Sacarla» quita la boleta
--           ENTERA: su venta y el pedido, y con ella sus notas de crédito (que tienen la fecha de la
--           boleta, B16): no queda venta negativa ni se resta dos veces.
-- D1 (decisión del dueño 02/12): cuenta el vínculo de la fecha de la boleta (empleado_cliente_vinculos,
-- de NNN_a), también el de una ficha de baja; lo de antes de vincular y lo de después de desvincular es
-- venta a clientes. empleados.cliente_id es UNIQUE: un cliente es de una sola ficha a la vez.
--
-- Qué cambia (los números por defecto no cambian: lo prueba el antes y después de abajo):
--  1 · _es_venta_a_empleado(cliente, fecha), nueva, de server: si una boleta de ese cliente en esa fecha
--      es venta a empleados (D1: la fecha cae en un período de empleado_cliente_vinculos, de NNN_a). Es la
--      única definición de «venta a empleados».
--  2 · reporte_ventas_por_preventista suma por vendedor ventasEmpleados (su venta a empleados, neta de
--      sus notas) y pedidosEmpleados. El front resta (src/utils/ventaEmpleados.ts).
--  3 · reporte_gerencial suma a cada vendedor lo de su venta a empleados, de las mismas líneas y con las
--      mismas cuentas que su venta: venta_empleados, pedidos_empleados, cmv_, margen_comercial_,
--      margen_real_, venta_real_, bonif_ y venta_sin_costo_empleados; y kpis.empleados {venta, pedidos,
--      cmv, bonif, margen_comercial}. El front resta todo junto (decisión del dueño 02/12: con «Sacarla»
--      bajan la venta, el CMV y el margen, y cierran entre sí: $ 110.000 de venta con $ 10.000 a un
--      empleado y $ 30.000 de margen, $ 2.000 de esa venta, quedan $ 100.000 y $ 28.000). El CMV va al
--      costo con que el reporte ya lo cuenta, y la nota de crédito de esas boletas sale con ellas. Con
--      «Todos» (p_incluir_no_entregados) cuenta también las no entregadas, como el resto del reporte.
--  4 · reporte_ventas_por_cliente recibe p_sin_empleados (default false): con true, las boletas a
--      empleados y sus notas no entran (clientes, zonas, meses y vendedores). Cambia la firma: DROP y
--      CREATE (PGRST203), con sus grants y su comentario. Un bundle viejo no manda el parámetro y
--      recibe lo de siempre.
--
--  5 · Las metas (decisiones del dueño del 02/12): la venta a empleados no cuenta, configurable por
--      sucursal (politicas_comerciales.venta_empleados_cuenta_metas, de NNN_a), sin ir hacia atrás
--      (meta_venta_empleados_foto, de NNN_a). El preventista la ve en una línea aparte (avance y
--      Rendimiento). Detalle en la sección 5, abajo.
--
-- Lo que NO hace: la comisión no cambia (la venta a empleados comisiona, salvo lo pagado con adelanto,
-- que ya no comisionaba). El bot y el tablero del inicio no cambian. No toca cobros.
--
-- En prod (02/12): 5 fichas vinculadas a un cliente, ninguna de baja, ninguna con el cliente en otra
-- sucursal; 159 boletas entregadas de venta a esos clientes (15 con adelanto de sueldo, 144 pagadas de
-- otra forma), de 6 vendedores, del 23/01 al 01/12; 146 de ellas son de antes de que se creara la
-- ficha (el vínculo de hoy las cuenta). 0 con envío, 0 sin renglones, 0 sin entregar, 0 vales blancos,
-- 0 notas de crédito vigentes. Ningún adelanto de sueldo en una boleta de un cliente que no es empleado.
--
-- PREMISAS: NNN_a aplicada (la columna, la tabla de la foto y _metas_congelar_venta_empleados), el md5
-- de prosrc de las ocho funciones que cambia (los de prod el 02/12, tras la 567) y que lo nuevo de acá
-- no exista.
-- LOCKS: ninguno de tabla (I1 de la revisión): sólo CREATE OR REPLACE y DROP/CREATE de funciones. El
-- antes y después (~20 s en prod) corre sin tomar politicas_comerciales ni metas_preventista.
-- DEPLOY: esta migración va ANTES que el front (el «Sacarla» de Por Cliente y Por Zona manda
-- p_sin_empleados).
-- Revertir: las ocho funciones a su cuerpo de antes (el ledger; las de firma o RETURNS nuevos, DROP y
-- CREATE con sus grants) y DROP de _es_venta_a_empleado, _venta_empleados_cuenta_metas y
-- actualizar_venta_empleados_cuenta_metas. Después, si hace falta, revertir NNN_a.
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
    ('public.reporte_ventas_por_preventista(date,date,bigint)',          '25d693bf203e7d777f78fc5093819be9'),
    ('public.reporte_gerencial(bigint,date,date,boolean,boolean)',       '005a7c76a63a1f690675806a15ce328e'),
    ('public.reporte_ventas_por_cliente(date,date,uuid,bigint)',         '91aa50518a1b78b336fe0b8dc3619da8'),
    ('public._metas_logrado(bigint[])',                                  '4b095e5f9f32d8dcf0fb64549c705d22'),
    ('public.avance_metas_preventista(uuid,date)',                       '052db709ffdeb14d3b8c3b36d5277ec7'),
    ('public.rendimiento_preventistas(bigint,date)',                     '45de396e55dd4c64e533e00c17bef3cc'),
    ('public.politica_comercial_reservada()',                            '97e2991cd00972c1a1ceb10763a78883'),
    ('public._nc_rendimiento(bigint[],date,date)',                       '8e0bc9a8f9523fdb8119761370c8cd90')
  ) AS t(f, h)
  LOOP
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure(r.f);
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN_b · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;

  IF to_regclass('public.meta_venta_empleados_foto') IS NULL
     OR to_regprocedure('public._metas_congelar_venta_empleados(bigint,boolean)') IS NULL
     OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.politicas_comerciales'::regclass
                      AND attname = 'venta_empleados_cuenta_metas' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'mig NNN_b · falta NNN_a_ola3_venta_empleados_base (la columna, la foto o su función): aplicarla antes';
  END IF;
  IF to_regprocedure('public.actualizar_venta_empleados_cuenta_metas(boolean)') IS NOT NULL
     OR to_regprocedure('public._venta_empleados_cuenta_metas(bigint[])') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN_b · ya está aplicada';
  END IF;
  IF to_regclass('public.empleado_cliente_vinculos') IS NULL THEN
    RAISE EXCEPTION 'mig NNN_b · falta empleado_cliente_vinculos (NNN_a): aplicarla antes';
  END IF;
  IF to_regprocedure('public._es_venta_a_empleado(bigint,date)') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN_b · _es_venta_a_empleado ya existe';
  END IF;
  IF to_regprocedure('public.reporte_ventas_por_cliente(date,date,uuid,bigint,boolean)') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN_b · reporte_ventas_por_cliente ya tiene la firma nueva';
  END IF;
END
$premisas$;

-- El antes (molde: el DO $ensayo$ de la 241): los tres reportes con los datos de esta base, como el
-- server, por sucursal y en la Red, en dos ventanas. Al final, con el filtro en su default, tienen que
-- dar lo mismo, sin las claves nuevas y sin la hora en que se generaron. Los arreglos se ordenan antes
-- de comparar: varios no desempatan (los vendedores del gerencial, los de clientes, las zonas) y el
-- orden de un empate puede cambiar con el plan sin que cambie ningún número.
CREATE TEMP TABLE ra_antes (k text PRIMARY KEY, j jsonb) ON COMMIT DROP;
CREATE FUNCTION pg_temp.ra_casos() RETURNS TABLE(suc bigint, desde date, hasta date) LANGUAGE sql AS $f$
  SELECT s.suc, d.desde, d.hasta
    FROM (SELECT id AS suc FROM sucursales WHERE activa UNION ALL SELECT NULL::bigint) s
    CROSS JOIN (VALUES (public._tablero_hoy() - 120, public._tablero_hoy()),
                       (date_trunc('year', public._tablero_hoy())::date, public._tablero_hoy())) d(desde, hasta);
$f$;
-- Cada arreglo del primer nivel, ordenado por el texto de sus elementos.
CREATE FUNCTION pg_temp.ra_orden(p jsonb) RETURNS jsonb LANGUAGE sql AS $f$
  SELECT CASE WHEN jsonb_typeof(p) = 'array'
              THEN COALESCE((SELECT jsonb_agg(e ORDER BY e::text) FROM jsonb_array_elements(p) e), '[]'::jsonb)
              WHEN jsonb_typeof(p) = 'object'
              THEN (SELECT jsonb_object_agg(k, CASE WHEN jsonb_typeof(v) = 'array'
                                                    THEN COALESCE((SELECT jsonb_agg(e ORDER BY e::text)
                                                                     FROM jsonb_array_elements(v) e), '[]'::jsonb)
                                                    ELSE v END)
                      FROM jsonb_each(p) AS x(k, v))
              ELSE p END;
$f$;
CREATE FUNCTION pg_temp.ra_fotos() RETURNS TABLE(k text, j jsonb) LANGUAGE plpgsql AS $f$
DECLARE
  c record;
  t text;
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  FOR c IN SELECT * FROM pg_temp.ra_casos() LOOP
    k := format('prev %s %s', c.suc, c.desde);
    j := (SELECT jsonb_agg(x - 'ventasEmpleados' - 'pedidosEmpleados' ORDER BY x::text)
            FROM jsonb_array_elements(public.reporte_ventas_por_preventista(c.desde, c.hasta, c.suc)) x);
    RETURN NEXT;
    k := format('cli %s %s', c.suc, c.desde);
    j := pg_temp.ra_orden(public.reporte_ventas_por_cliente(c.desde, c.hasta, NULL, c.suc)
                            #- '{meta,generado_at}' #- '{meta,sin_empleados}');
    RETURN NEXT;
    FOREACH t IN ARRAY ARRAY['entregados', 'todos'] LOOP
      j := public.reporte_gerencial(c.suc, c.desde, c.hasta, t = 'todos', false) #- '{meta,generado_at}'
             #- '{kpis,empleados}';
      j := jsonb_set(j, '{vendedores}', COALESCE((SELECT jsonb_agg(v - ARRAY['venta_empleados', 'pedidos_empleados',
                                                           'venta_real_empleados', 'cmv_empleados', 'margen_comercial_empleados',
                                                           'margen_real_empleados', 'bonif_empleados', 'venta_sin_costo_empleados'])
                                                    FROM jsonb_array_elements(j->'vendedores') v), '[]'::jsonb));
      j := pg_temp.ra_orden(j);
      k := format('ger %s %s %s', t, c.suc, c.desde);
      RETURN NEXT;
    END LOOP;
  END LOOP;
END
$f$;
INSERT INTO ra_antes SELECT * FROM pg_temp.ra_fotos();
-- I3: y lo logrado de todas las metas, con el _metas_logrado de antes. Al final, toda meta con foto
-- (cerrada o cumplida, NNN_a) tiene que dar lo mismo; las abiertas pueden cambiar (es lo buscado) y se
-- cuentan.
INSERT INTO ra_antes
SELECT 'meta ' || ml.meta_id, to_jsonb(ml.logrado)
  FROM public._metas_logrado(ARRAY(SELECT m.id FROM public.metas_preventista m)) ml;

-- Parche por ancla: cada ancla tiene que aparecer exactamente las veces que se espera.
CREATE OR REPLACE FUNCTION pg_temp.ra_parche(p_def text, p_viejo text, p_nuevo text, p_veces int)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n int := (length(p_def) - length(replace(p_def, p_viejo, ''))) / length(p_viejo);
BEGIN
  IF n <> p_veces THEN
    RAISE EXCEPTION 'mig NNN_b · un ancla aparece % veces (esperaba %): %', n, p_veces, left(p_viejo, 120);
  END IF;
  RETURN replace(p_def, p_viejo, p_nuevo);
END
$f$;

-- -------------------------------------------------------------------------
-- 1 · los clientes que son empleados
-- -------------------------------------------------------------------------
-- Sin SET search_path a propósito (INVOKER: hereda el de quien la llama, y así se puede inlinear); los
-- nombres van con su esquema.
CREATE FUNCTION public._es_venta_a_empleado(p_cliente_id bigint, p_fecha date)
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  -- #1727 (D1, decisión del dueño 02/12): la fecha de la boleta cae en un período en que el cliente
  -- estaba vinculado a una ficha (desde inclusive, hasta exclusive).
  SELECT EXISTS (SELECT 1 FROM public.empleado_cliente_vinculos v
                  WHERE v.cliente_id = p_cliente_id
                    AND p_fecha >= v.desde
                    AND (v.hasta IS NULL OR p_fecha < v.hasta));
$function$;

-- La llaman los reportes y las metas (DEFINER): de server.
REVOKE ALL ON FUNCTION public._es_venta_a_empleado(bigint, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._es_venta_a_empleado(bigint, date) TO service_role;

COMMENT ON FUNCTION public._es_venta_a_empleado(bigint, date) IS
  '#1727: si una boleta del cliente en esa fecha es venta a empleados (D1: la fecha cae en un período de empleado_cliente_vinculos, también de una ficha de baja). La venta la cuenta por defecto, y el filtro «Sacarla» de los reportes de venta por vendedor la quita entera, con sus notas; no cuenta para las metas salvo la configuración (decisiones del dueño 02/12).';

-- -------------------------------------------------------------------------
-- 2 · Ventas por preventista
-- -------------------------------------------------------------------------
DO $preventista$
DECLARE
  v_def text := pg_get_functiondef('public.reporte_ventas_por_preventista(date,date,bigint)'::regprocedure);
BEGIN
  v_def := pg_temp.ra_parche(v_def,
    E'           COALESCE(p.monto_pagado,0) AS monto_pagado\n    FROM pedidos p\n',
    E'           COALESCE(p.monto_pagado,0) AS monto_pagado,\n'
    '           -- #1727: venta a empleados (el cliente es de una ficha de empleado).\n'
    '           public._es_venta_a_empleado(p.cliente_id, p.fecha) AS interno\n'
    '    FROM pedidos p\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'           SUM(x.pendiente) AS total_pendiente\n',
    E'           SUM(x.pendiente) AS total_pendiente,\n'
    '           -- #1727: la venta a empleados (neta de sus notas) y sus boletas. La venta las sigue\n'
    '           -- contando (decisión del dueño 28/11); el filtro «Sacarla» las resta en el front.\n'
    '           SUM(x.venta_emp)   AS venta_empleados,\n'
    '           SUM(x.pedidos_emp) AS pedidos_empleados\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'                   GREATEST(0, ped.total - ped.monto_pagado) AS pendiente\n',
    E'                   GREATEST(0, ped.total - ped.monto_pagado) AS pendiente,\n'
    '                   CASE WHEN ped.interno THEN ped.venta_prod ELSE 0 END AS venta_emp,\n'
    '                   ped.interno::int AS pedidos_emp\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'            SELECT n.usuario_id, -n.monto, 0, 0, 0\n',
    E'            SELECT n.usuario_id, -n.monto, 0, 0, 0,\n'
    '                   -- #1727: la nota de una boleta a un empleado sale con ella.\n'
    '                   CASE WHEN n.pedido_id IN (SELECT ped.id FROM ped WHERE ped.interno) THEN -n.monto ELSE 0 END, 0\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'      ''totalPendiente'',    ROUND(pu.total_pendiente,2)\n',
    E'      ''totalPendiente'',    ROUND(pu.total_pendiente,2),\n'
    '      ''ventasEmpleados'',   ROUND(pu.venta_empleados,2),\n'
    '      ''pedidosEmpleados'',  pu.pedidos_empleados\n', 1);
  EXECUTE v_def;
END
$preventista$;

-- -------------------------------------------------------------------------
-- 3 · el gerencial
-- -------------------------------------------------------------------------
DO $gerencial$
DECLARE
  v_def text := pg_get_functiondef('public.reporte_gerencial(bigint,date,date,boolean,boolean)'::regprocedure);
BEGIN
  v_def := pg_temp.ra_parche(v_def,
    E'  ncl AS (SELECT * FROM public._ventas_nc(v_sucursales, p_desde, p_hasta)),\n',
    E'  ncl AS (SELECT * FROM public._ventas_nc(v_sucursales, p_desde, p_hasta)),\n'
    '  -- #1727: las boletas del reporte que son venta a empleados (con los estados del reporte). La venta\n'
    '  -- las sigue contando (decisión del dueño 28/11); van aparte para el filtro «Sacarla» del front.\n'
    '  emp AS (SELECT ped.id AS pedido_id FROM ped WHERE public._es_venta_a_empleado(ped.cliente_id, ped.fecha)),\n', 1);
  -- La boleta de cada renglón (la nota, la de la boleta que acredita), para separar la venta a empleados.
  v_def := pg_temp.ra_parche(v_def,
    E'           p.sucursal_id AS suc_venta\n    FROM ped p\n',
    E'           p.sucursal_id AS suc_venta,\n           p.id AS ped_origen  -- #1727\n    FROM ped p\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'           NULL, false, 1, 0, 0, n.sucursal_id\n      FROM ncl n\n',
    E'           NULL, false, 1, 0, 0, n.sucursal_id, n.pedido_id\n      FROM ncl n\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'  vendedores AS (SELECT e.usuario_id AS id,',
    E'  -- #1727: la venta a empleados de cada vendedor, de las mismas líneas y con las mismas cuentas que\n'
    '  -- v_ent (con sus notas y el costo con que el reporte ya cuenta el CMV): «Sacarla» resta todo junto y\n'
    '  -- la venta, el CMV y el margen siguen cerrando entre sí (decisión del dueño 02/12).\n'
    '  v_emp AS (SELECT usuario_id, SUM(subtotal) AS venta_empleados, COUNT(DISTINCT pedido_id) AS pedidos_empleados,\n'
    '      SUM(ingreso_real) AS venta_real_empleados,\n'
    '      COALESCE(SUM(cantidad*costo_unit) FILTER (WHERE NOT es_bonificacion),0) AS cmv_empleados,\n'
    '      COALESCE(SUM(subtotal) FILTER (WHERE NOT sin_costo),0)\n'
    '        - COALESCE(SUM(cantidad*costo_unit) FILTER (WHERE NOT es_bonificacion),0) AS margen_comercial_empleados,\n'
    '      COALESCE(SUM(ingreso_real) FILTER (WHERE NOT sin_costo),0)\n'
    '        - COALESCE(SUM(cantidad*costo_unit) FILTER (WHERE NOT es_bonificacion),0) AS margen_real_empleados,\n'
    '      COALESCE(SUM(costo_bonif),0) AS bonif_empleados,\n'
    '      COALESCE(SUM(subtotal) FILTER (WHERE sin_costo AND NOT es_bonificacion),0) AS venta_sin_costo_empleados\n'
    '              FROM it WHERE ped_origen IN (SELECT emp.pedido_id FROM emp) GROUP BY usuario_id),\n'
    '  vendedores AS (SELECT e.usuario_id AS id,', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'      CASE WHEN pf.id IS NULL THEN 0 ELSE ROUND(COALESCE(n.sim_nc, 0), 2) END AS comision_simulada_base\n'
    '    FROM v_ent e LEFT JOIN perfiles pf ON pf.id=e.usuario_id LEFT JOIN v_nc n ON n.usuario_id=e.usuario_id),\n',
    E'      CASE WHEN pf.id IS NULL THEN 0 ELSE ROUND(COALESCE(n.sim_nc, 0), 2) END AS comision_simulada_base,\n'
    '      -- #1727: lo de la venta a empleados, dentro de cada columna de arriba.\n'
    '      COALESCE(ve.venta_empleados, 0) AS venta_empleados,\n'
    '      COALESCE(ve.pedidos_empleados, 0) AS pedidos_empleados,\n'
    '      COALESCE(ve.venta_real_empleados, 0) AS venta_real_empleados,\n'
    '      COALESCE(ve.cmv_empleados, 0) AS cmv_empleados,\n'
    '      COALESCE(ve.margen_comercial_empleados, 0) AS margen_comercial_empleados,\n'
    '      COALESCE(ve.margen_real_empleados, 0) AS margen_real_empleados,\n'
    '      COALESCE(ve.bonif_empleados, 0) AS bonif_empleados,\n'
    '      COALESCE(ve.venta_sin_costo_empleados, 0) AS venta_sin_costo_empleados\n'
    '    FROM v_ent e LEFT JOIN perfiles pf ON pf.id=e.usuario_id LEFT JOIN v_nc n ON n.usuario_id=e.usuario_id\n'
    '    LEFT JOIN v_emp ve ON ve.usuario_id IS NOT DISTINCT FROM e.usuario_id),\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'        ''consumo_interno'', jsonb_build_object(''monto'', kci.monto, ''pedidos'', kci.pedidos))\n',
    E'        ''consumo_interno'', jsonb_build_object(''monto'', kci.monto, ''pedidos'', kci.pedidos),\n'
    '        -- #1727: dentro de venta y de pedidos; aparte para ver la venta sin empleados.\n'
    '        ''empleados'', jsonb_build_object(\n'
    '          ''venta'', ROUND(COALESCE((SELECT SUM(p.venta_prod) FROM ped p WHERE p.id IN (SELECT emp.pedido_id FROM emp)), 0)\n'
    '                         - COALESCE((SELECT SUM(n.monto) FROM ncl n WHERE n.pedido_id IN (SELECT emp.pedido_id FROM emp)), 0), 2),\n'
    '          ''pedidos'', (SELECT COUNT(*) FROM emp),\n'
    '          ''cmv'', (SELECT COALESCE(SUM(ve.cmv_empleados), 0) FROM v_emp ve),\n'
    '          ''bonif'', (SELECT COALESCE(SUM(ve.bonif_empleados), 0) FROM v_emp ve),\n'
    '          ''margen_comercial'', (SELECT COALESCE(SUM(ve.margen_comercial_empleados), 0) FROM v_emp ve)))\n', 1);
  EXECUTE v_def;
END
$gerencial$;

-- -------------------------------------------------------------------------
-- 4 · Ventas por cliente y por zona: el parámetro
-- -------------------------------------------------------------------------
DO $clientes$
DECLARE
  v_def text := pg_get_functiondef('public.reporte_ventas_por_cliente(date,date,uuid,bigint)'::regprocedure);
BEGIN
  v_def := pg_temp.ra_parche(v_def,
    'p_sucursal_id bigint DEFAULT NULL::bigint)',
    'p_sucursal_id bigint DEFAULT NULL::bigint, p_sin_empleados boolean DEFAULT false)', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'      AND pe.fecha BETWEEN p_desde AND p_hasta\n      AND pe.sucursal_id = ANY(v_sucursales)\n    UNION ALL\n',
    E'      AND pe.fecha BETWEEN p_desde AND p_hasta\n      AND pe.sucursal_id = ANY(v_sucursales)\n'
    '      -- #1727: «Sacarla» deja afuera la venta a empleados (por defecto la cuenta: decisión del dueño).\n'
    '      AND NOT (p_sin_empleados AND public._es_venta_a_empleado(pe.cliente_id, pe.fecha))\n'
    '    UNION ALL\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'      FROM public._ventas_nc(v_sucursales, p_desde, p_hasta) n\n'
    '     GROUP BY n.nota_credito_id, n.cliente_id, n.fecha, n.usuario_id\n',
    E'      FROM public._ventas_nc(v_sucursales, p_desde, p_hasta) n\n'
    '     -- #1727: la nota de una boleta a un empleado sale con su boleta.\n'
    '     WHERE NOT (p_sin_empleados\n'
    '                AND n.pedido_id IN (SELECT pe2.id FROM pedidos pe2\n'
    '                                     WHERE pe2.cliente_id IN (SELECT v.cliente_id FROM public.empleado_cliente_vinculos v)\n'
    '                                       AND public._es_venta_a_empleado(pe2.cliente_id, pe2.fecha)))\n'
    '     GROUP BY n.nota_credito_id, n.cliente_id, n.fecha, n.usuario_id\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'Restan las notas de crédito, por la fecha de la nota.''\n',
    E'Restan las notas de crédito, por la fecha de la nota.''\n'
    '                            || CASE WHEN p_sin_empleados\n'
    '                                    THEN '' Sin la venta a empleados.''\n'
    '                                    ELSE '''' END,\n'
    '      ''sin_empleados'',      p_sin_empleados\n', 1);
  v_def := pg_temp.ra_parche(v_def, 'CREATE OR REPLACE FUNCTION', 'CREATE FUNCTION', 1);
  DROP FUNCTION public.reporte_ventas_por_cliente(date, date, uuid, bigint);
  EXECUTE v_def;
END
$clientes$;
REVOKE ALL ON FUNCTION public.reporte_ventas_por_cliente(date, date, uuid, bigint, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reporte_ventas_por_cliente(date, date, uuid, bigint, boolean) TO authenticated, service_role;
COMMENT ON FUNCTION public.reporte_ventas_por_cliente(date, date, uuid, bigint, boolean) IS
  'Ventas por cliente (con la zona de la ficha) y por zona, filtrables por preventista. Entregados, por pedidos.fecha, atribuidos a pedidos.usuario_id. p_sin_empleados (#1727): sin la venta a empleados (por defecto la cuenta).';

-- =========================================================================
-- 5 · LAS METAS Y LA VENTA A EMPLEADOS (decisiones del dueño del 02/12)
-- =========================================================================
-- La venta a empleados (_es_venta_a_empleado: el cliente era de una ficha ese día) NO cuenta para las metas,
-- se haya pagado como se haya pagado: hasta acá sólo quedaba afuera lo pagado con adelanto (Com-B7,
-- que sigue). Es configurable por sucursal (politicas_comerciales.venta_empleados_cuenta_metas, false
-- por defecto, reservada, la cambia sólo el admin desde /configuracion). La comisión no cambia.
--
-- Nada va hacia atrás: la regla rige al leer para las metas abiertas y sin cumplir. Una meta cerrada
-- (su período terminó) o ya cumplida guarda la regla con que se midió en meta_venta_empleados_foto:
-- NNN_a la guarda con la regla de antes (la venta a empleados contaba, salvo el adelanto), y
-- cambiar la configuración la guarda con el valor anterior antes de cambiarlo. Ejemplo: una meta de
-- $ 100.000 con $ 95.000 a clientes y $ 10.000 a empleados (en efectivo): cumplida hoy, sigue
-- cumplida ($ 105.000); la misma meta con $ 85.000 a clientes, abierta, pasa de $ 95.000 a $ 85.000.
-- La foto de las notas de crédito (nota_credito_venta_metas) no cambia: la nota de una boleta a un
-- empleado sale con su boleta de la meta que no cuenta esa venta.
--
-- Lo que ve el preventista: avance_metas_preventista devuelve venta_mes {clientes, empleados,
-- empleados_cuenta_metas} y rendimiento_preventistas, por vendedor, venta_empleados (dentro de venta)
-- y venta_empleados_cuenta_metas. El texto «no cuenta para metas» sale de esa configuración.
-- La columna, la tabla de la foto, _metas_congelar_venta_empleados y la foto inicial son de NNN_a.

-- La configuración de un conjunto de sucursales (sin fila, no cuenta). Si difieren (la Red con una
-- sucursal en «sí» y otra en «no»), NULL: el front dice «según la configuración de cada sucursal» (M4).
CREATE FUNCTION public._venta_empleados_cuenta_metas(p_sucursales bigint[])
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $function$
  SELECT CASE WHEN count(DISTINCT COALESCE(pc.venta_empleados_cuenta_metas, false)) > 1 THEN NULL
              ELSE COALESCE(bool_and(COALESCE(pc.venta_empleados_cuenta_metas, false)), false) END
    FROM unnest(p_sucursales) AS s(id)
    LEFT JOIN public.politicas_comerciales pc ON pc.sucursal_id = s.id;
$function$;
REVOKE ALL ON FUNCTION public._venta_empleados_cuenta_metas(bigint[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._venta_empleados_cuenta_metas(bigint[]) TO service_role;

-- -------------------------------------------------------------------------
-- 6 · _nc_rendimiento devuelve también la boleta (para separar la venta a empleados)
-- -------------------------------------------------------------------------
DO $ncr$
DECLARE
  v_def text := pg_get_functiondef('public._nc_rendimiento(bigint[],date,date)'::regprocedure);
BEGIN
  v_def := pg_temp.ra_parche(v_def, 'cantidad_mercaderia integer)', 'cantidad_mercaderia integer, pedido_id bigint)', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'         CASE WHEN i.lotes_devueltos IS NOT NULL OR i.merma_id IS NOT NULL THEN i.cantidad ELSE 0 END\n',
    E'         CASE WHEN i.lotes_devueltos IS NOT NULL OR i.merma_id IS NOT NULL THEN i.cantidad ELSE 0 END,\n'
    '         n.pedido_id  -- #1727\n', 1);
  v_def := pg_temp.ra_parche(v_def, 'CREATE OR REPLACE FUNCTION', 'CREATE FUNCTION', 1);
  DROP FUNCTION public._nc_rendimiento(bigint[], date, date);
  EXECUTE v_def;
END
$ncr$;
REVOKE ALL ON FUNCTION public._nc_rendimiento(bigint[], date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._nc_rendimiento(bigint[], date, date) TO service_role;

-- -------------------------------------------------------------------------
-- 7 · _metas_logrado: la venta a empleados según la regla de cada meta
-- -------------------------------------------------------------------------
DO $metas$
DECLARE
  v_def text := pg_get_functiondef('public._metas_logrado(bigint[])'::regprocedure);
BEGIN
  v_def := pg_temp.ra_parche(v_def,
    E'  WITH m AS MATERIALIZED (\n    SELECT * FROM metas_preventista WHERE id = ANY(p_meta_ids)\n  ),\n',
    E'  WITH m AS MATERIALIZED (\n'
    '    -- #1727 (decisión del dueño 02/12): si la venta a empleados cuenta para la meta. La regla con que\n'
    '    -- se midió una meta cerrada o cumplida (su foto); si no, la de su sucursal (por defecto, no).\n'
    '    SELECT mp.*, COALESCE(f.cuenta, pc.venta_empleados_cuenta_metas, false) AS cuenta_empleados\n'
    '      FROM metas_preventista mp\n'
    '      LEFT JOIN meta_venta_empleados_foto f ON f.meta_id = mp.id\n'
    '      LEFT JOIN politicas_comerciales pc ON pc.sucursal_id = mp.sucursal_id\n'
    '     WHERE mp.id = ANY(p_meta_ids)\n'
    '  ),\n'
    '', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'    SELECT p.id, p.cliente_id, p.usuario_id, p.sucursal_id, p.fecha, p.total\n      FROM rango r\n',
    E'    SELECT p.id, p.cliente_id, p.usuario_id, p.sucursal_id, p.fecha, p.total,\n'
    '           public._es_venta_a_empleado(p.cliente_id, p.fecha) AS interno  -- #1727\n'
    '      FROM rango r\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'    SELECT ped.id AS pedido_id, ped.usuario_id, ped.sucursal_id, ped.fecha, pi.cantidad, pi.subtotal,\n',
    E'    SELECT ped.id AS pedido_id, ped.usuario_id, ped.sucursal_id, ped.fecha, pi.cantidad, pi.subtotal, ped.interno,\n', 1);
  -- La nota de una boleta a un empleado sale con su boleta de la meta que no cuenta esa venta.
  v_def := pg_temp.ra_parche(v_def,
    E'        SELECT p.usuario_id, p.sucursal_id, p.fecha, p.estado, p.canal, p.tipo_factura\n',
    E'        SELECT p.usuario_id, p.sucursal_id, p.fecha, p.estado, p.canal, p.tipo_factura, p.cliente_id\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'       AND n.pedido_id NOT IN (SELECT con_adelanto.pedido_id FROM con_adelanto)\n  ),\n  filas AS (\n',
    E'       AND n.pedido_id NOT IN (SELECT con_adelanto.pedido_id FROM con_adelanto)\n'
    '       AND (m.cuenta_empleados OR NOT public._es_venta_a_empleado(bol.cliente_id, bol.fecha))  -- #1727\n'
    '  ),\n  filas AS (\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'       AND (m.producto_ids IS NULL OR it.producto_id  = ANY(m.producto_ids))\n',
    E'       AND (m.producto_ids IS NULL OR it.producto_id  = ANY(m.producto_ids))\n'
    '       AND (m.cuenta_empleados OR NOT it.interno)  -- #1727\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'       AND ped.total > 0\n     GROUP BY m.id\n',
    E'       AND ped.total > 0\n'
    '       AND (m.cuenta_empleados OR NOT ped.interno)  -- #1727\n'
    '     GROUP BY m.id\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'     WHERE m.tipo_meta = ''clientes_nuevos''\n     GROUP BY m.id\n',
    E'     WHERE m.tipo_meta = ''clientes_nuevos''\n'
    '       -- #1727: un empleado (vinculado el día en que es nuevo) no es un cliente nuevo de la meta que no\n'
    '       -- cuenta la venta a empleados.\n'
    '       AND (m.cuenta_empleados OR NOT public._es_venta_a_empleado(pp.cliente_id, pp.fecha))\n'
    '     GROUP BY m.id\n', 1);
  EXECUTE v_def;
END
$metas$;

-- M1 (carrera entre este cambio y una entrega): la RPC toma la fila de la política y guarda la foto con
-- lo que ve al empezar. Una entrega que confirma en el medio (y deja cumplida una meta que antes no lo
-- estaba) no queda en la foto: esa meta sigue la configuración nueva al leerla. Es el mismo margen que
-- tiene cualquier meta abierta; no se toman las boletas del vendedor para no frenar las entregas.
-- D2 y D3 (decisión del coordinador del 02/12): la foto se toma al cambiar la configuración y cubre lo
-- cerrado o cumplido hasta ese momento. Una meta que cierra después sigue la configuración de su sucursal
-- al leerla (nadie la congela al cerrar), hasta el próximo cambio, que la guarda con el valor de entonces.
CREATE FUNCTION public.actualizar_venta_empleados_cuenta_metas(p_cuenta boolean)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_sucursal bigint := public.current_sucursal_id();
BEGIN
  IF v_sucursal IS NULL THEN
    RAISE EXCEPTION 'No se pudo determinar la sucursal activa';
  END IF;
  -- #1727: como los otros parámetros de comisiones y metas, lo cambia sólo el admin.
  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Sólo un admin puede cambiar si la venta a empleados cuenta para las metas'
      USING ERRCODE = '42501';
  END IF;
  IF p_cuenta IS NULL THEN
    RAISE EXCEPTION 'Elegí si la venta a empleados cuenta para las metas' USING ERRCODE = '22023';
  END IF;
  -- La fila de la política, tomada: dos cambios a la vez no se pisan la foto.
  INSERT INTO public.politicas_comerciales (sucursal_id, actualizado_por, actualizado_en)
  VALUES (v_sucursal, auth.uid(), now())
  ON CONFLICT (sucursal_id) DO NOTHING;
  PERFORM 1 FROM public.politicas_comerciales WHERE sucursal_id = v_sucursal ORDER BY sucursal_id FOR NO KEY UPDATE;
  -- Nada va hacia atrás: antes de cambiar, las metas cerradas o cumplidas guardan la regla de hoy.
  IF public._venta_empleados_cuenta_metas(ARRAY[v_sucursal]) IS DISTINCT FROM p_cuenta THEN
    PERFORM public._metas_congelar_venta_empleados(v_sucursal, NOT p_cuenta);
  END IF;
  UPDATE public.politicas_comerciales
     SET venta_empleados_cuenta_metas = p_cuenta,
         actualizado_por = auth.uid(),
         actualizado_en  = now()
   WHERE sucursal_id = v_sucursal;
  RETURN p_cuenta;
END
$function$;
REVOKE EXECUTE ON FUNCTION public.actualizar_venta_empleados_cuenta_metas(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.actualizar_venta_empleados_cuenta_metas(boolean) TO authenticated, service_role;
COMMENT ON FUNCTION public.actualizar_venta_empleados_cuenta_metas(boolean) IS
  '#1727: el admin elige si la venta a empleados cuenta para las metas de la sucursal activa. Antes de cambiarlo, las metas cerradas o cumplidas guardan la regla con que se midieron (nada va hacia atrás).';

DO $reservada$
DECLARE
  v_def text := pg_get_functiondef('public.politica_comercial_reservada()'::regprocedure);
BEGIN
  v_def := pg_temp.ra_parche(v_def, 'dias_aviso_transferencia integer)',
                             'dias_aviso_transferencia integer, venta_empleados_cuenta_metas boolean)', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'         pc.dias_aviso_transferencia\n',
    E'         pc.dias_aviso_transferencia,\n'
    '         -- #1727: si la venta a empleados cuenta para las metas.\n'
    '         pc.venta_empleados_cuenta_metas\n', 1);
  v_def := pg_temp.ra_parche(v_def, 'CREATE OR REPLACE FUNCTION', 'CREATE FUNCTION', 1);
  DROP FUNCTION public.politica_comercial_reservada();
  EXECUTE v_def;
END
$reservada$;
REVOKE EXECUTE ON FUNCTION public.politica_comercial_reservada() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.politica_comercial_reservada() TO authenticated, service_role;

-- -------------------------------------------------------------------------
-- 8 · lo que ve el preventista: la venta a empleados en una línea aparte
-- -------------------------------------------------------------------------
DO $avance$
DECLARE
  v_def text := pg_get_functiondef('public.avance_metas_preventista(uuid,date)'::regprocedure);
BEGIN
  v_def := pg_temp.ra_parche(v_def,
    E'  v_hoy         date := public._tablero_hoy();  -- #1250: el día argentino\n',
    E'  v_hoy         date := public._tablero_hoy();  -- #1250: el día argentino\n'
    '  v_suc_venta   bigint[];\n'
    '  v_venta_mes   jsonb;\n', 1);
  -- M3: la venta del mes se calcula antes de la salida temprana, así la ve también quien no tiene metas.
  v_def := pg_temp.ra_parche(v_def,
    E'  IF v_sucursales IS NULL THEN\n    RETURN jsonb_build_object(\n',
    E'  -- #1727: la venta del mes, a clientes y a empleados, como la cuenta Rendimiento (renglones sin\n'
    '  -- bonificar, menos las notas que restan del desempeño), en las sucursales del preventista que ve\n'
    '  -- quien llama (#1074: el admin, las que comparte con él). El texto sale de la configuración.\n'
    '  SELECT array_agg(us.sucursal_id) INTO v_suc_venta\n'
    '    FROM usuario_sucursales us\n'
    '   WHERE us.usuario_id = v_target\n'
    '     AND (auth.uid() IS NULL OR v_target = auth.uid()\n'
    '          OR us.sucursal_id IN (SELECT u2.sucursal_id FROM usuario_sucursales u2 WHERE u2.usuario_id = auth.uid()));\n'
    '  SELECT jsonb_build_object(\n'
    '           ''clientes'',  COALESCE(SUM(x.monto) FILTER (WHERE NOT x.interno), 0),\n'
    '           ''empleados'', COALESCE(SUM(x.monto) FILTER (WHERE x.interno), 0),\n'
    '           ''empleados_cuenta_metas'', public._venta_empleados_cuenta_metas(v_suc_venta))\n'
    '    INTO v_venta_mes\n'
    '    FROM (SELECT public._es_venta_a_empleado(p.cliente_id, p.fecha) AS interno, pi.subtotal AS monto\n'
    '            FROM pedidos p\n'
    '            JOIN pedido_items pi ON pi.pedido_id = p.id AND pi.es_bonificacion IS NOT TRUE\n'
    '           WHERE p.usuario_id = v_target AND p.estado = ''entregado'' AND p.canal <> ''cambio''\n'
    '             AND p.tipo_factura IS DISTINCT FROM ''VB''\n'
    '             AND p.sucursal_id = ANY(v_suc_venta) AND p.fecha BETWEEN v_mes_desde AND v_mes_hasta\n'
    '          UNION ALL\n'
    '          SELECT public._es_venta_a_empleado(pe.cliente_id, pe.fecha), -n.monto\n'
    '            FROM public._nc_rendimiento(COALESCE(v_suc_venta, ''{}''::bigint[]), v_mes_desde, v_mes_hasta) n\n'
    '            JOIN pedidos pe ON pe.id = n.pedido_id\n'
    '           WHERE n.usuario_id = v_target) x;\n'
    '\n'
    '  IF v_sucursales IS NULL THEN\n    RETURN jsonb_build_object(\n'
    '      ''venta_mes'', v_venta_mes,\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'  RETURN v_result || jsonb_build_object(''productos_sin_marca'', v_sin_marca);\n',
    E'  RETURN v_result || jsonb_build_object(''productos_sin_marca'', v_sin_marca, ''venta_mes'', v_venta_mes);\n', 1);
  EXECUTE v_def;
END
$avance$;

DO $rendimiento$
DECLARE
  v_def text := pg_get_functiondef('public.rendimiento_preventistas(bigint,date)'::regprocedure);
BEGIN
  v_def := pg_temp.ra_parche(v_def,
    E'                ELSE public._rubro_rotulo(COALESCE(cat.nombre, prod.categoria)) END AS categoria\n    FROM ped p\n',
    E'                ELSE public._rubro_rotulo(COALESCE(cat.nombre, prod.categoria)) END AS categoria,\n'
    '           public._es_venta_a_empleado(p.cliente_id, p.fecha) AS interno  -- #1727\n'
    '    FROM ped p\n', 1);
  -- La fecha de la boleta, para saber si era venta a empleados (D1).
  v_def := pg_temp.ra_parche(v_def,
    E'    SELECT id, cliente_id, usuario_id, sucursal_id, total\n    FROM pedidos\n',
    E'    SELECT id, cliente_id, usuario_id, sucursal_id, total, fecha  -- #1727\n    FROM pedidos\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'                ELSE public._rubro_rotulo(COALESCE(cat.nombre, prod.categoria)) END\n'
    '      FROM public._nc_rendimiento(v_sucursales, v_periodo, v_hasta) n\n',
    E'                ELSE public._rubro_rotulo(COALESCE(cat.nombre, prod.categoria)) END,\n'
    '           public._es_venta_a_empleado(pe.cliente_id, pe.fecha)\n'
    '      FROM public._nc_rendimiento(v_sucursales, v_periodo, v_hasta) n\n'
    '      JOIN pedidos pe ON pe.id = n.pedido_id\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'           COALESCE(SUM(i.subtotal) FILTER (WHERE i.costo IS NULL), 0) AS venta_sin_costo\n',
    E'           COALESCE(SUM(i.subtotal) FILTER (WHERE i.costo IS NULL), 0) AS venta_sin_costo,\n'
    '           -- #1727: la venta a empleados, dentro de venta.\n'
    '           COALESCE(SUM(i.subtotal) FILTER (WHERE i.interno), 0) AS venta_empleados\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'      ''venta_sin_costo'', COALESCE(i.venta_sin_costo, 0),\n',
    E'      ''venta_sin_costo'', COALESCE(i.venta_sin_costo, 0),\n'
    '      ''venta_empleados'', COALESCE(i.venta_empleados, 0),\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'    ''periodo'', v_periodo,\n',
    E'    ''periodo'', v_periodo,\n'
    '    ''venta_empleados_cuenta_metas'', public._venta_empleados_cuenta_metas(v_sucursales),\n', 1);
  EXECUTE v_def;
END
$rendimiento$;

-- El después: con el filtro en su default, los mismos números que antes.
DO $ensayo$
DECLARE
  v_n int;
  v_mal text;
  v_abiertas int;
BEGIN
  SELECT count(*), min(COALESCE(a.k, d.k)) INTO v_n, v_mal
    FROM (SELECT * FROM ra_antes WHERE k NOT LIKE 'meta %') a
    FULL JOIN pg_temp.ra_fotos() d ON d.k = a.k
   WHERE a.j IS DISTINCT FROM d.j;
  IF v_n > 0 THEN
    RAISE EXCEPTION 'mig NNN_b · % reportes cambian con el filtro en su default (el primero: %)', v_n, v_mal;
  END IF;
  RAISE NOTICE 'mig NNN_b · % reportes dan lo mismo que antes', (SELECT count(*) FROM ra_antes WHERE k NOT LIKE 'meta %');
  -- I3: las metas con foto (cerradas o cumplidas) dan lo mismo; las abiertas que cambian, se cuentan.
  WITH ahora AS (
    SELECT 'meta ' || ml.meta_id AS k, to_jsonb(ml.logrado) AS j, ml.meta_id
      FROM public._metas_logrado(ARRAY(SELECT m.id FROM public.metas_preventista m)) ml
  )
  SELECT count(*) FILTER (WHERE f.meta_id IS NOT NULL), min(a.k) FILTER (WHERE f.meta_id IS NOT NULL),
         count(*) FILTER (WHERE f.meta_id IS NULL)
    INTO v_n, v_mal, v_abiertas
    FROM ra_antes a
    JOIN ahora d ON d.k = a.k
    LEFT JOIN public.meta_venta_empleados_foto f ON f.meta_id = d.meta_id
   WHERE a.j IS DISTINCT FROM d.j;
  IF v_n > 0 THEN
    RAISE EXCEPTION 'mig NNN_b · % metas cerradas o cumplidas cambian de logrado (la primera: %): fue hacia atrás', v_n, v_mal;
  END IF;
  RAISE NOTICE 'mig NNN_b · las % metas con foto dan lo mismo; metas abiertas que cambian de avance: %',
    (SELECT count(*) FROM public.meta_venta_empleados_foto), v_abiertas;
END
$ensayo$;

COMMIT;
