-- =========================================================================
-- NNN · OLA 3 · LOS REPORTES DE VENTA POR VENDEDOR, CON O SIN LO PAGADO CON ADELANTO DE SUELDO
-- (#1727, parte de #1690)
--
-- Se aplica en LF, sobre la 567. Ensayo: scripts/test-ola3-reportes-adelanto.sql (sin esta
-- migración falla; con ella, ENSAYO OK).
--
-- Decisión del dueño (28/11, #1727): lo pagado con adelanto de sueldo ES venta para la empresa, así
-- que los reportes de venta por vendedor lo siguen contando POR DEFECTO. Se pide un filtro para ver la
-- venta sin eso, comparable con la comisión y las metas (que ya lo dejan afuera).
--
-- Qué es «lo pagado con adelanto» de una boleta (_ventas_adelanto): la parte de su venta que se pagó
-- así, como la comisión (_comision_lineas, COM-4 y #1721), no la boleta entera como las metas. Ejemplo:
-- una boleta de $ 1.000 con $ 400 de adelanto y $ 600 en efectivo: por defecto $ 1.000; sin adelantos,
-- $ 600. Pagada entera con adelanto, sin adelantos sale entera (venta y pedido). La cuenta:
--   adelanto = los pagos vivos con forma adelanto_sueldo + lo que devolvieron TODAS sus notas de
--              crédito, vigentes y anuladas (notas_credito_venta.adelanto_devuelto): lo mismo que la
--              comisión, que no vuelve a contarla nunca (decisión del dueño del 30/11);
--   base     = el total de la boleta menos sus notas de crédito vigentes (las que ya le restan a la
--              venta, como _ventas_nc);
--   parte    = LEAST(adelanto, base) / base (0 si la base no es positiva);
--   monto    = (venta de productos − notas vigentes) × parte, al centavo.
-- La nota de crédito se cuenta con la boleta: su fecha es la de la boleta (B16), así que la venta
-- neta de la boleta en el período es venta − notas, y sin adelantos queda (venta − notas) × (1 − parte).
-- Una boleta de $ 1.000 pagada con adelanto y una nota de $ 300 que devolvió $ 300 de adelanto: por
-- defecto $ 700, sin adelantos $ 0.
--
-- Qué cambia (los números por defecto no cambian: lo prueba el ensayo, antes y después):
--  1 · _ventas_adelanto(sucursales, desde, hasta, estados), nueva, de server: una fila por boleta de
--      venta del período (la definición de venta por vendedor, con los estados que pida el gerencial)
--      con algo pagado con adelanto. Arranca por pedidos.tuvo_adelanto_sueldo (la marca de la 564, que
--      tiene toda boleta a la que alguna vez entró un adelanto, con su índice parcial).
--  2 · reporte_ventas_por_preventista suma por vendedor ventasAdelanto (la venta pagada con
--      adelanto) y pedidosSoloAdelanto (boletas pagadas enteras así). El front resta (src/utils).
--  3 · reporte_gerencial suma vendedores[].venta_adelanto y .pedidos_solo_adelanto, y
--      kpis.adelantos {venta, pedidos, pedidos_solo}. Nada más del reporte cambia: el margen, el CMV,
--      las categorías y la comisión siguen como estaban (la comisión ya no lo cuenta).
--  4 · reporte_ventas_por_cliente recibe p_sin_adelantos (default false): con true, cada boleta con
--      adelanto resta su parte del cliente, del vendedor, de la zona y del mes, y la pagada entera
--      así no cuenta como pedido. Cambia la firma: DROP y CREATE (PGRST203), con sus grants y su
--      comentario. Un bundle viejo no manda el parámetro y recibe lo de siempre.
--
-- Lo que NO hace: el tablero (tablero_*), el bot (bot_*), Rendimiento, la comisión y las metas
-- quedan como están; no toca cobros.
--
-- En prod (02/12): 18 pagos con adelanto en 15 boletas, todas entregadas y de venta, de 2 vendedores,
-- del 24/08 al 20/11; 1 pagada en parte; 0 con envío; 0 notas de crédito sobre ellas; las 15 con la
-- marca tuvo_adelanto_sueldo y ningún pago con adelanto en una boleta sin la marca.
--
-- PREMISAS: el md5 de prosrc de las tres funciones (los de prod el 02/12, tras la 567) y que el helper
-- no exista.
-- LOCKS: ninguno de tabla; sólo el catálogo de las tres funciones.
-- Revertir: las tres funciones a su cuerpo de antes (el ledger) y DROP del helper. Para la de
-- clientes, DROP de la firma nueva y CREATE de la vieja, con sus grants.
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
    ('public.reporte_ventas_por_cliente(date,date,uuid,bigint)',         '91aa50518a1b78b336fe0b8dc3619da8')
  ) AS t(f, h)
  LOOP
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure(r.f);
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;

  IF to_regprocedure('public._ventas_adelanto(bigint[],date,date,text[])') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · _ventas_adelanto ya existe';
  END IF;
  IF to_regprocedure('public.reporte_ventas_por_cliente(date,date,uuid,bigint,boolean)') IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN · reporte_ventas_por_cliente ya tiene la firma nueva';
  END IF;
END
$premisas$;

-- El antes (molde: el DO $ensayo$ de la 241): los tres reportes con los datos de esta base, como el
-- server, por sucursal y en la Red, en dos ventanas. Al final, con el filtro en su default, tienen que
-- dar lo mismo (sin las claves nuevas y sin la hora en que se generaron).
CREATE TEMP TABLE ra_antes (k text PRIMARY KEY, j jsonb) ON COMMIT DROP;
CREATE FUNCTION pg_temp.ra_casos() RETURNS TABLE(suc bigint, desde date, hasta date) LANGUAGE sql AS $f$
  SELECT s.suc, d.desde, d.hasta
    FROM (SELECT id AS suc FROM sucursales WHERE activa UNION ALL SELECT NULL::bigint) s
    CROSS JOIN (VALUES (public._tablero_hoy() - 120, public._tablero_hoy()),
                       (date_trunc('year', public._tablero_hoy())::date, public._tablero_hoy())) d(desde, hasta);
$f$;
CREATE FUNCTION pg_temp.ra_fotos() RETURNS TABLE(k text, j jsonb) LANGUAGE plpgsql AS $f$
DECLARE
  c record;
BEGIN
  PERFORM set_config('request.jwt.claims', '', true);
  FOR c IN SELECT * FROM pg_temp.ra_casos() LOOP
    k := format('prev %s %s', c.suc, c.desde);
    j := (SELECT jsonb_agg(x - 'ventasAdelanto' - 'pedidosSoloAdelanto' ORDER BY x->>'id', x->>'nombre')
            FROM jsonb_array_elements(public.reporte_ventas_por_preventista(c.desde, c.hasta, c.suc)) x);
    RETURN NEXT;
    k := format('cli %s %s', c.suc, c.desde);
    j := public.reporte_ventas_por_cliente(c.desde, c.hasta, NULL, c.suc) #- '{meta,generado_at}' #- '{meta,sin_adelantos}';
    RETURN NEXT;
    k := format('ger %s %s', c.suc, c.desde);
    j := public.reporte_gerencial(c.suc, c.desde, c.hasta, false, false) #- '{meta,generado_at}'
           #- '{kpis,adelantos}' #- '{comparativo,adelantos}';
    j := jsonb_set(j, '{vendedores}', COALESCE((SELECT jsonb_agg(v - 'venta_adelanto' - 'pedidos_solo_adelanto')
                                                  FROM jsonb_array_elements(j->'vendedores') v), '[]'::jsonb));
    RETURN NEXT;
  END LOOP;
END
$f$;
INSERT INTO ra_antes SELECT * FROM pg_temp.ra_fotos();

-- Parche por ancla: cada ancla tiene que aparecer exactamente las veces que se espera.
CREATE OR REPLACE FUNCTION pg_temp.ra_parche(p_def text, p_viejo text, p_nuevo text, p_veces int)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n int := (length(p_def) - length(replace(p_def, p_viejo, ''))) / length(p_viejo);
BEGIN
  IF n <> p_veces THEN
    RAISE EXCEPTION 'mig NNN · un ancla aparece % veces (esperaba %): %', n, p_veces, left(p_viejo, 120);
  END IF;
  RETURN replace(p_def, p_viejo, p_nuevo);
END
$f$;

-- -------------------------------------------------------------------------
-- 1 · lo pagado con adelanto, boleta por boleta
-- -------------------------------------------------------------------------
CREATE FUNCTION public._ventas_adelanto(p_sucs bigint[], p_desde date, p_hasta date,
                                        p_estados text[] DEFAULT ARRAY['entregado'])
 RETURNS TABLE(pedido_id bigint, fecha date, sucursal_id bigint, cliente_id bigint, usuario_id uuid,
               adelanto numeric, parte numeric, monto numeric, entera boolean)
 LANGUAGE sql
 STABLE
 SET search_path = public, pg_temp
AS $function$
  SELECT pe.id, pe.fecha, pe.sucursal_id, pe.cliente_id, pe.usuario_id,
         ad.monto,
         x.parte,
         ROUND(GREATEST(GREATEST(pe.total - pe.cargo_envio, 0) - COALESCE(nc.monto, 0), 0) * x.parte, 2),
         x.parte >= 1
    FROM pedidos pe
    -- #1721: los pagos vivos con adelanto y lo que devolvieron todas sus notas (vigentes y anuladas),
    -- como _comision_lineas.
    CROSS JOIN LATERAL (
      SELECT COALESCE(SUM(g.monto), 0)
             + COALESCE((SELECT SUM(n.adelanto_devuelto) FROM notas_credito_venta n
                          WHERE n.pedido_id = pe.id), 0) AS monto
        FROM pagos g
       WHERE g.pedido_id = pe.id AND g.forma_pago = 'adelanto_sueldo'
    ) ad
    -- Las notas vigentes, las mismas que _ventas_nc le resta a la venta (su fecha es la de la boleta).
    LEFT JOIN LATERAL (
      SELECT SUM(n.total) AS monto FROM notas_credito_venta n
       WHERE n.pedido_id = pe.id AND NOT n.anulada AND n.total > 0
    ) nc ON true
    CROSS JOIN LATERAL (
      SELECT CASE WHEN pe.total - COALESCE(nc.monto, 0) > 0
                  THEN LEAST(ad.monto, pe.total - COALESCE(nc.monto, 0)) / (pe.total - COALESCE(nc.monto, 0))
                  ELSE 0 END AS parte
    ) x
   -- La marca de la 564: toda boleta a la que alguna vez entró un adelanto (índice parcial).
   WHERE pe.tuvo_adelanto_sueldo
     AND pe.estado = ANY(p_estados)
     AND COALESCE(pe.canal, 'app') <> 'cambio'
     AND pe.tipo_factura IS DISTINCT FROM 'VB'
     AND pe.sucursal_id = ANY(p_sucs)
     AND pe.fecha BETWEEN p_desde AND p_hasta
     AND ad.monto > 0
$function$;

-- La llaman los reportes (DEFINER): de server.
REVOKE ALL ON FUNCTION public._ventas_adelanto(bigint[], date, date, text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._ventas_adelanto(bigint[], date, date, text[]) TO service_role;

COMMENT ON FUNCTION public._ventas_adelanto(bigint[], date, date, text[]) IS
  '#1727: por boleta de venta del período con adelanto de sueldo, la parte de su venta (neta de sus notas de crédito vigentes) pagada así, con la regla de la comisión (pagos vivos + adelanto_devuelto de todas sus notas). entera: pagada entera con adelanto. La restan los reportes de venta por vendedor cuando se pide «sin adelantos»; por defecto la venta lo incluye (decisión del dueño 28/11).';

-- -------------------------------------------------------------------------
-- 2 · Ventas por preventista
-- -------------------------------------------------------------------------
DO $preventista$
DECLARE
  v_def text := pg_get_functiondef('public.reporte_ventas_por_preventista(date,date,bigint)'::regprocedure);
BEGIN
  v_def := pg_temp.ra_parche(v_def,
    E'           SUM(x.pendiente) AS total_pendiente\n',
    E'           SUM(x.pendiente) AS total_pendiente,\n'
    '           -- #1727: la venta pagada con adelanto de sueldo y las boletas pagadas enteras así. La venta\n'
    '           -- las sigue contando (decisión del dueño 28/11); el filtro «sin adelantos» las resta en el front.\n'
    '           SUM(x.adelanto)  AS venta_adelanto,\n'
    '           SUM(x.solo_adelanto) AS pedidos_solo_adelanto\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'                   GREATEST(0, ped.total - ped.monto_pagado) AS pendiente\n',
    E'                   GREATEST(0, ped.total - ped.monto_pagado) AS pendiente,\n'
    '                   0::numeric AS adelanto, 0 AS solo_adelanto\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'            SELECT n.usuario_id, -n.monto, 0, 0, 0\n'
    '              FROM public._ventas_nc(v_sucursales, COALESCE(p_desde, ''-infinity''::date),\n'
    '                                     COALESCE(p_hasta, ''infinity''::date)) n) x\n',
    E'            SELECT n.usuario_id, -n.monto, 0, 0, 0, 0, 0\n'
    '              FROM public._ventas_nc(v_sucursales, COALESCE(p_desde, ''-infinity''::date),\n'
    '                                     COALESCE(p_hasta, ''infinity''::date)) n\n'
    '            UNION ALL\n'
    '            -- #1727: lo pagado con adelanto de sueldo, aparte (no resta de totalVentas).\n'
    '            SELECT a.usuario_id, 0, 0, 0, 0, a.monto, a.entera::int\n'
    '              FROM public._ventas_adelanto(v_sucursales, COALESCE(p_desde, ''-infinity''::date),\n'
    '                                           COALESCE(p_hasta, ''infinity''::date)) a) x\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'      ''totalPendiente'',    ROUND(pu.total_pendiente,2)\n',
    E'      ''totalPendiente'',    ROUND(pu.total_pendiente,2),\n'
    '      ''ventasAdelanto'',    ROUND(pu.venta_adelanto,2),\n'
    '      ''pedidosSoloAdelanto'', pu.pedidos_solo_adelanto\n', 1);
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
    '  -- #1727: lo pagado con adelanto de sueldo, boleta por boleta (con los estados del reporte). La venta\n'
    '  -- lo sigue contando (decisión del dueño 28/11); va aparte para el filtro «sin adelantos» del front.\n'
    '  adel AS (SELECT * FROM public._ventas_adelanto(v_sucursales, p_desde, p_hasta, v_estados)),\n'
    '  v_adel AS (SELECT usuario_id, SUM(monto) AS venta_adelanto,\n'
    '                    COUNT(*) FILTER (WHERE entera) AS pedidos_solo_adelanto\n'
    '               FROM adel GROUP BY usuario_id),\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'      CASE WHEN pf.id IS NULL THEN 0 ELSE ROUND(COALESCE(n.sim_nc, 0), 2) END AS comision_simulada_base\n'
    '    FROM v_ent e LEFT JOIN perfiles pf ON pf.id=e.usuario_id LEFT JOIN v_nc n ON n.usuario_id=e.usuario_id),\n',
    E'      CASE WHEN pf.id IS NULL THEN 0 ELSE ROUND(COALESCE(n.sim_nc, 0), 2) END AS comision_simulada_base,\n'
    '      ROUND(COALESCE(va.venta_adelanto, 0), 2) AS venta_adelanto,                       -- #1727\n'
    '      COALESCE(va.pedidos_solo_adelanto, 0) AS pedidos_solo_adelanto\n'
    '    FROM v_ent e LEFT JOIN perfiles pf ON pf.id=e.usuario_id LEFT JOIN v_nc n ON n.usuario_id=e.usuario_id\n'
    '    LEFT JOIN v_adel va ON va.usuario_id IS NOT DISTINCT FROM e.usuario_id),\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'        ''consumo_interno'', jsonb_build_object(''monto'', kci.monto, ''pedidos'', kci.pedidos))\n',
    E'        ''consumo_interno'', jsonb_build_object(''monto'', kci.monto, ''pedidos'', kci.pedidos),\n'
    '        -- #1727: dentro de venta; aparte para ver la venta sin adelantos.\n'
    '        ''adelantos'', (SELECT jsonb_build_object(''venta'', ROUND(COALESCE(SUM(a.monto), 0), 2),\n'
    '                                                ''pedidos'', COUNT(*),\n'
    '                                                ''pedidos_solo'', COUNT(*) FILTER (WHERE a.entera))\n'
    '                         FROM adel a))\n', 1);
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
    'p_sucursal_id bigint DEFAULT NULL::bigint, p_sin_adelantos boolean DEFAULT false)', 1);
  -- Cada fila de la ventana dice cuántos pedidos suma (n): la boleta 1, la nota 0 y, sin adelantos, la
  -- boleta pagada entera con adelanto -1.
  v_def := pg_temp.ra_parche(v_def,
    E'    SELECT pe.id, pe.cliente_id, GREATEST(pe.total - pe.cargo_envio, 0) AS total, pe.fecha, pe.usuario_id\n',
    E'    SELECT pe.id, pe.cliente_id, GREATEST(pe.total - pe.cargo_envio, 0) AS total, pe.fecha, pe.usuario_id,\n'
    '           1 AS n\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'    SELECT NULL::bigint, n.cliente_id, -SUM(n.monto), n.fecha, n.usuario_id\n'
    '      FROM public._ventas_nc(v_sucursales, p_desde, p_hasta) n\n'
    '     GROUP BY n.nota_credito_id, n.cliente_id, n.fecha, n.usuario_id\n',
    E'    SELECT NULL::bigint, n.cliente_id, -SUM(n.monto), n.fecha, n.usuario_id, 0\n'
    '      FROM public._ventas_nc(v_sucursales, p_desde, p_hasta) n\n'
    '     GROUP BY n.nota_credito_id, n.cliente_id, n.fecha, n.usuario_id\n'
    '    UNION ALL\n'
    '    -- #1727: «sin adelantos» resta la parte de cada boleta pagada con adelanto de sueldo, del cliente,\n'
    '    -- del vendedor y del mes de la boleta; la pagada entera así deja de contar como pedido. Por\n'
    '    -- defecto no resta nada (decisión del dueño 28/11: es venta).\n'
    '    SELECT NULL::bigint, a.cliente_id, -a.monto, a.fecha, a.usuario_id, -(a.entera::int)\n'
    '      FROM public._ventas_adelanto(v_sucursales, p_desde, p_hasta) a\n'
    '     WHERE p_sin_adelantos\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'           COUNT(v.id)::int AS pedidos,\n'
    '           SUM(v.total)  AS total\n'
    '    FROM ventana v\n'
    '    LEFT JOIN perfiles per ON per.id = v.usuario_id\n'
    '    GROUP BY v.usuario_id, per.nombre\n',
    E'           SUM(v.n)::int AS pedidos,\n'
    '           SUM(v.total)  AS total\n'
    '    FROM ventana v\n'
    '    LEFT JOIN perfiles per ON per.id = v.usuario_id\n'
    '    GROUP BY v.usuario_id, per.nombre\n'
    '    -- #1727: sin adelantos, quien sólo vendió eso no aparece.\n'
    '    HAVING NOT p_sin_adelantos OR SUM(v.n) <> 0 OR SUM(v.total) <> 0\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'      v.id AS pedido_id,\n',
    E'      v.id AS pedido_id,\n'
    '      v.n,\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'           COUNT(pedido_id)::int AS pedidos,\n',
    E'           SUM(n)::int AS pedidos,\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'    GROUP BY cliente_id, nombre, codigo, zona_id, zona, zona_sucursal\n  ),\n  mes_por_cliente AS (\n',
    E'    GROUP BY cliente_id, nombre, codigo, zona_id, zona, zona_sucursal\n'
    '    -- #1727: sin adelantos, el cliente que sólo compró con adelanto no aparece.\n'
    '    HAVING NOT p_sin_adelantos OR SUM(n) <> 0 OR SUM(total) <> 0\n'
    '  ),\n  mes_por_cliente AS (\n', 1);
  v_def := pg_temp.ra_parche(v_def,
    E'Restan las notas de crédito, por la fecha de la nota.''\n',
    E'Restan las notas de crédito, por la fecha de la nota.''\n'
    '                            || CASE WHEN p_sin_adelantos\n'
    '                                    THEN '' Sin lo pagado con adelanto de sueldo.''\n'
    '                                    ELSE '''' END,\n'
    '      ''sin_adelantos'',      p_sin_adelantos\n', 1);
  v_def := pg_temp.ra_parche(v_def, 'CREATE OR REPLACE FUNCTION', 'CREATE FUNCTION', 1);
  DROP FUNCTION public.reporte_ventas_por_cliente(date, date, uuid, bigint);
  EXECUTE v_def;
END
$clientes$;
REVOKE ALL ON FUNCTION public.reporte_ventas_por_cliente(date, date, uuid, bigint, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reporte_ventas_por_cliente(date, date, uuid, bigint, boolean) TO authenticated, service_role;
COMMENT ON FUNCTION public.reporte_ventas_por_cliente(date, date, uuid, bigint, boolean) IS
  'Ventas por cliente (con la zona de la ficha) y por zona, filtrables por preventista. Entregados, por pedidos.fecha, atribuidos a pedidos.usuario_id. p_sin_adelantos (#1727): sin lo pagado con adelanto de sueldo (por defecto lo cuenta).';

-- El después: con el filtro en su default, los mismos números que antes.
DO $ensayo$
DECLARE
  v_n int;
  v_mal text;
BEGIN
  SELECT count(*), min(a.k) INTO v_n, v_mal
    FROM ra_antes a
    FULL JOIN pg_temp.ra_fotos() d ON d.k = a.k
   WHERE a.j IS DISTINCT FROM d.j;
  IF v_n > 0 THEN
    RAISE EXCEPTION 'mig NNN · % reportes cambian con el filtro en su default (el primero: %)', v_n, v_mal;
  END IF;
  RAISE NOTICE 'mig NNN · % reportes dan lo mismo que antes', (SELECT count(*) FROM ra_antes);
END
$ensayo$;

COMMIT;
