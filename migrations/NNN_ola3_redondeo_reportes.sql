-- =========================================================================
-- NNN · OLA 3 · LOS REPORTES DE LO COBRADO DICEN LA PLATA QUE ENTRÓ Y EL REDONDEO APARTE (#1747)
-- (sobre la 570, cobro en el reparto: pagos.redondeo)
--
-- Se aplica en LF, sobre la 574. Ensayo: scripts/test-ola3-redondeo-reportes.sql (sin esta migración falla
-- en A0; con ella, ENSAYO OK).
--
-- Decisión del dueño (04/12, decisión 2 de #1747, opción B): los reportes de lo cobrado muestran la plata
-- que entró y el redondeo aparte, y siguen cuadrando con lo cancelado; el saldo del cliente y la cuenta
-- corriente no cambian (siguen con pagos.monto). Ejemplo: una boleta de $ 3.571 cobrada con $ 3.550 en
-- efectivo (redondeo −21) dice efectivo $ 3.550 y «Redondeo» $ 21: $ 3.571 cubiertos. Con $ 3.580 (+9),
-- efectivo $ 3.580 y «Redondeo» −$ 9.
-- Las otras dos decisiones de #1747 no cambian SQL: (1) pasar a otra forma un cobro redondeado se sigue
-- rechazando con el motivo (trg_pagos_redondeo_solo_efectivo, de la 570).
--
-- La clave «redondeo» que devuelven los reportes va con el signo de pagos.redondeo (+ entró de más, − entró
-- de menos), como la rendición. Lo que cuadra es plata − redondeo = lo cancelado.
--
-- 1 · reporte_gerencial (por ancla), «cobranza»:
--     · cobrado es la plata: lo cancelado con plata más el redondeo de los cobros de esas boletas.
--     · «redondeo» nuevo: Σ pagos.redondeo de esas boletas. cobrado − redondeo + credito_aplicado + pendiente
--       = Σ total, boleta por boleta.
--     · formas: cada forma con la plata que entró (monto + redondeo) y una fila «redondeo» (no dineraria)
--       con lo que el redondeo cubrió (−Σ redondeo): las filas siguen sumando lo cubierto. «(sin registro
--       de pago)» se mide contra lo cancelado.
-- 2 · reporte_ventas_por_preventista (por ancla): totalPagado es la plata (más el redondeo de sus boletas)
--     y «totalRedondeo» nuevo. totalPagado − totalRedondeo + lo no dinerario + totalPendiente = Σ total (sin
--     sobrepago, como antes).
-- 3 · bot_historico_pagos_cliente (por ancla): cada pago trae «redondeo» y «plata» (monto + redondeo);
--     total_ultimos es la plata y «total_redondeo» nuevo.
--
-- PREMISAS (md5 de prosrc, los de prod el 04/12, tras la 574): las tres funciones; que pagos.redondeo exista.
--
-- LOCKS: ninguno sobre tablas (sólo CREATE OR REPLACE de tres funciones de lectura).
--
-- COMPATIBILIDAD, al revés: un bundle viejo del PWA (o la edge function del bot sin redesplegar) contra estas
-- RPC no conoce «redondeo». En el ejemplo de +9, la dona del gerencial muestra una porción «redondeo» de −9 y el
-- Excel da TOTAL A COBRAR $ 3.580 (no resta el redondeo); el bot dice $ 3.580 como total. Dura hasta que se
-- despliegan el front y la edge function; por eso esta migración se aplica justo antes del merge.
--
-- Revertir: las tres funciones a sus cuerpos de la premisa (están en el ledger). El front tolera las dos
-- formas (sin «redondeo», 0).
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
    ('public.reporte_gerencial(bigint,date,date,boolean,boolean)', '4fc218f46cc2abde6d4f698f086258e9'),
    ('public.reporte_ventas_por_preventista(date,date,bigint)', 'c265bd70dfa514e51c601f853f2ba2a0'),
    ('public.bot_historico_pagos_cliente(bigint,bigint,integer)', '86edf288c8487c76c40f9f05bb545d39')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig NNN · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.pagos'::regclass AND attname = 'redondeo') THEN
    RAISE EXCEPTION 'mig NNN · falta pagos.redondeo (la 570)';
  END IF;
END
$premisas$;

-- Parche por ancla: cada ancla tiene que aparecer exactamente una vez.
CREATE FUNCTION pg_temp.parche(p_def text, p_viejo text, p_nuevo text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n int := (length(p_def) - length(replace(p_def, p_viejo, ''))) / length(p_viejo);
BEGIN
  IF n <> 1 THEN
    RAISE EXCEPTION 'mig NNN · un ancla aparece % veces (esperaba 1): %', n, left(p_viejo, 100);
  END IF;
  RETURN replace(p_def, p_viejo, p_nuevo);
END
$f$;

-- -------------------------------------------------------------------------
-- 1 · reporte_gerencial: la cobranza con la plata que entró y el redondeo aparte
-- -------------------------------------------------------------------------
DO $gerencial$
DECLARE
  v text := pg_get_functiondef('public.reporte_gerencial(bigint,date,date,boolean,boolean)'::regprocedure);
BEGIN
  -- El redondeo de los cobros de cada boleta (sólo efectivo de un cobro de boleta: CHECK de la 570), en la
  -- misma pasada por los pagos de la boleta que lo no dinerario: una sola subconsulta por boleta (N8, el
  -- gerencial ya roza el timeout de 8 s).
  v := pg_temp.parche(v,
    $o$           COALESCE((SELECT SUM(pg.monto) FROM pagos pg
                      WHERE pg.pedido_id = p.id AND pg.forma_pago = ANY(v_formas_no_din)), 0) AS no_din
    FROM ped p),$o$,
    $n$           COALESCE(pq.no_din, 0) AS no_din,
           -- #1747 (decisión del dueño 04/12): el redondeo de sus cobros (+ entró de más, − de menos).
           COALESCE(pq.redondeo, 0) AS redondeo
    FROM ped p
    CROSS JOIN LATERAL (SELECT SUM(pg.monto) FILTER (WHERE pg.forma_pago = ANY(v_formas_no_din)) AS no_din,
                               SUM(pg.redondeo) AS redondeo
                          FROM pagos pg WHERE pg.pedido_id = p.id) pq),$n$);
  -- cobrado es la plata; cobrado − redondeo + credito_aplicado + pendiente = Σ total.
  v := pg_temp.parche(v,
    $o$COALESCE(SUM(cubierto - GREATEST(LEAST(no_din, cubierto), 0)),0) AS cobrado,$o$,
    $n$COALESCE(SUM(cubierto - GREATEST(LEAST(no_din, cubierto), 0) + redondeo),0) AS cobrado,
      -- #1747: cobrado es la plata que entró; lo cancelado con plata es cobrado − redondeo.
      COALESCE(SUM(redondeo),0) AS redondeo,$n$);
  -- Cada forma, con la plata que entró; lo cancelado queda para medir lo que no tiene registro.
  v := pg_temp.parche(v,
    $o$AS forma_pago, SUM(pg.monto) AS monto$o$,
    $n$AS forma_pago,
      SUM(pg.monto + pg.redondeo) AS monto, SUM(pg.monto) AS cancelado  -- #1747$n$);
  v := pg_temp.parche(v,
    $o$SELECT '(sin registro de pago)', c.cubierto - COALESCE((SELECT SUM(monto) FROM pagos_ped),0), false$o$,
    $n$-- #1747: lo que cubrió el redondeo (de menos, positivo; de más, negativo). Las filas suman lo cubierto.
    SELECT 'redondeo', -c.redondeo, true FROM cobr c WHERE c.redondeo <> 0
    UNION ALL
    SELECT '(sin registro de pago)', c.cubierto - COALESCE((SELECT SUM(cancelado) FROM pagos_ped),0), false$n$);
  v := pg_temp.parche(v,
    $o$WHERE c.cubierto - COALESCE((SELECT SUM(monto) FROM pagos_ped),0) > 0.01)$o$,
    $n$WHERE c.cubierto - COALESCE((SELECT SUM(cancelado) FROM pagos_ped),0) > 0.01)$n$);
  v := pg_temp.parche(v,
    $o$'pendiente', (SELECT pendiente FROM cobr))$o$,
    $n$'pendiente', (SELECT pendiente FROM cobr),
      -- #1747: Σ pagos.redondeo de las boletas (+ entró de más, − de menos).
      'redondeo', (SELECT redondeo FROM cobr))$n$);
  EXECUTE v;
END
$gerencial$;

-- -------------------------------------------------------------------------
-- 2 · reporte_ventas_por_preventista: lo pagado es la plata, y el redondeo aparte
-- -------------------------------------------------------------------------
DO $preventista$
DECLARE
  v text := pg_get_functiondef('public.reporte_ventas_por_preventista(date,date,bigint)'::regprocedure);
BEGIN
  v := pg_temp.parche(v,
    $o$  pagado AS (
    SELECT ped.id, ped.monto_pagado - LEAST(COALESCE(nd.monto, 0), ped.monto_pagado) AS plata
      FROM ped LEFT JOIN no_din nd ON nd.pedido_id = ped.id
  ),$o$,
    $n$  -- #1747 (decisión del dueño 04/12): el redondeo de los cobros de cada boleta (+ entró de más, − de menos).
  redondeos AS (
    SELECT pg.pedido_id, SUM(pg.redondeo) AS redondeo
      FROM pagos pg
     WHERE pg.pedido_id IN (SELECT ped.id FROM ped)
       AND pg.redondeo <> 0
     GROUP BY pg.pedido_id
  ),
  pagado AS (
    -- #1747: la plata que entró (lo cancelado con plata más el redondeo).
    SELECT ped.id,
           ped.monto_pagado - LEAST(COALESCE(nd.monto, 0), ped.monto_pagado) + COALESCE(rd.redondeo, 0) AS plata,
           COALESCE(rd.redondeo, 0) AS redondeo
      FROM ped LEFT JOIN no_din nd ON nd.pedido_id = ped.id
               LEFT JOIN redondeos rd ON rd.pedido_id = ped.id
  ),$n$);
  v := pg_temp.parche(v,
    $o$SUM(x.pendiente) AS total_pendiente,$o$,
    $n$SUM(x.pendiente) AS total_pendiente,
           SUM(x.redondeo)  AS total_redondeo,  -- #1747$n$);
  v := pg_temp.parche(v,
    $o$ped.interno::int AS pedidos_emp$o$,
    $n$ped.interno::int AS pedidos_emp, pg.redondeo$n$);
  v := pg_temp.parche(v,
    $o$-n.monto ELSE 0 END, 0$o$,
    $n$-n.monto ELSE 0 END, 0, 0$n$);
  v := pg_temp.parche(v,
    $o$'totalPendiente',    ROUND(pu.total_pendiente,2),$o$,
    $n$'totalPendiente',    ROUND(pu.total_pendiente,2),
      -- #1747: totalPagado − totalRedondeo es lo cancelado con plata.
      'totalRedondeo',     ROUND(pu.total_redondeo,2),$n$);
  EXECUTE v;
END
$preventista$;

-- -------------------------------------------------------------------------
-- 3 · bot_historico_pagos_cliente: cada pago con su plata y su redondeo
-- -------------------------------------------------------------------------
DO $bot$
DECLARE
  v text := pg_get_functiondef('public.bot_historico_pagos_cliente(bigint,bigint,integer)'::regprocedure);
BEGIN
  v := pg_temp.parche(v,
    $o$SELECT pg.id, pg.monto, pg.forma_pago, pg.fecha,$o$,
    $n$-- #1747 (decisión del dueño 04/12): monto es lo que canceló; plata, lo que entró (monto + redondeo).
    SELECT pg.id, pg.monto, pg.redondeo, pg.monto + pg.redondeo AS plata, pg.forma_pago, pg.fecha,$n$);
  v := pg_temp.parche(v,
    $o$'total_ultimos', (SELECT COALESCE(SUM(monto), 0) FROM ultimos_pagos),$o$,
    $n$'total_ultimos', (SELECT COALESCE(SUM(plata), 0) FROM ultimos_pagos),
    'total_redondeo', (SELECT COALESCE(SUM(redondeo), 0) FROM ultimos_pagos),$n$);
  EXECUTE v;
END
$bot$;

-- -------------------------------------------------------------------------
-- Verificación
-- -------------------------------------------------------------------------
DO $pos$
BEGIN
  IF (SELECT prosrc FROM pg_proc WHERE oid = 'public.reporte_gerencial(bigint,date,date,boolean,boolean)'::regprocedure)
       !~ '''redondeo'', \(SELECT redondeo FROM cobr\)'
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.reporte_ventas_por_preventista(date,date,bigint)'::regprocedure)
       !~ '''totalRedondeo'''
     OR (SELECT prosrc FROM pg_proc WHERE oid = 'public.bot_historico_pagos_cliente(bigint,bigint,integer)'::regprocedure)
       !~ '''total_redondeo''' THEN
    RAISE EXCEPTION 'mig NNN · un parche no quedó';
  END IF;
  -- Los permisos no cambian (CREATE OR REPLACE los conserva): ninguno para anon.
  IF has_function_privilege('anon', 'public.reporte_gerencial(bigint,date,date,boolean,boolean)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.reporte_ventas_por_preventista(date,date,bigint)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.bot_historico_pagos_cliente(bigint,bigint,integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.bot_historico_pagos_cliente(bigint,bigint,integer)', 'EXECUTE') THEN
    RAISE EXCEPTION 'mig NNN · un reporte quedó alcanzable de más';
  END IF;
END
$pos$;

COMMIT;
