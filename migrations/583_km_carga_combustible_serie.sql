-- =========================================================================
-- 583 · KM DE VEHÍCULOS · LA LECTURA QUE SALE DE UNA CARGA DE COMBUSTIBLE PASA POR LA REGLA DE LA SERIE
--       (#1706, parte de #1690)
--
-- Se aplica en LF, en una sola transacción. Ensayo: scripts/test-km-carga-combustible-1706.sql (sin esta
-- migración falla en K1, K2, K3 y K5; con ella, ENSAYO OK).
--
-- QUÉ PASABA
--   · Desde #1703 (mig 551), registrar_km_vehiculo toma el vehículo y rechaza con
--     _km_lectura_fuera_de_serie la lectura repetida y los km que bajan respecto de la lectura anterior
--     (o pasan a la siguiente). La lectura que crea o corrige una carga de combustible (_guardar_gasto,
--     km_tablero) no pasaba por esa regla ni tomaba el vehículo: una carga mal tipeada dejaba los km
--     bajando, y desde ahí trababa a las lecturas manuales vecinas.
--
-- QUÉ CAMBIA (sólo _guardar_gasto)
--   · Antes de escribir la lectura de la carga, si es nueva o cambia (otro vehículo, otra fecha u otros
--     km), toma el vehículo (FOR NO KEY UPDATE, como registrar_km_vehiculo: dos cargas o una carga y una
--     lectura a mano a la vez no pasan las dos) y la mide con _km_lectura_fuera_de_serie, sin compararla
--     consigo misma. Si no entra, se rechaza con el mismo motivo de la lectura a mano, más qué carga es
--     («Es la carga de combustible de ABC123 del 03/12/2026.»): confirmar_rendicion y resolver_rendicion
--     guardan varios gastos y el rechazo tiene que decir cuál.
--   · Consecuencias conocidas (a propósito): dos cargas del mismo vehículo, el mismo día y los mismos km
--     se rechazan («Esa lectura ya está cargada»); y una carga con km fuera de la serie hace fallar entero
--     el cierre o la resolución de la rendición que la trae (el mensaje nombra la carga).
--   · El orden de locks del personal (GTO-E) no cambia: el empleado (7b), la rendición y la fila del
--     gasto (8b) van antes; el vehículo es lo último que se toma, justo antes de escribir la lectura.
--     registrar_km_vehiculo toma sólo el vehículo, así que no hay ciclo. FOR NO KEY UPDATE no choca con
--     el KEY SHARE que la FK gastos.vehiculo_id toma al insertar el gasto.
--   · Una edición que no toca la lectura (cambia el monto, la conserva sin la clave km_tablero, GAS-1) no
--     la vuelve a medir: un gasto viejo se sigue corrigiendo sin que lo trabe una lectura vecina.
--   La fecha futura y el rango 0..9.999.999 ya los frenaba el gasto (la fecha del gasto no es futura).
--
-- DATOS: hoy no hay lecturas de km en producción (medido el 25/11 y el 08/12): nada que corregir.
-- PREMISAS: md5(prosrc) de _guardar_gasto y de _km_lectura_fuera_de_serie (los de prod el 08/12) y que cada
-- ancla aparezca una sola vez. Reaplicarla aborta en la premisa.
-- LOCKS: CREATE OR REPLACE FUNCTION sólo toma la fila de pg_proc, con lock_timeout.
-- EMBEDS DE POSTGREST: no hay FK nuevas.
-- Revertir: _guardar_gasto al cuerpo de antes (el de la foto del esquema).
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
    ('public._guardar_gasto(jsonb,boolean)',                            '31d73380e0b1b06bdfee6a14ff82cccd'),
    ('public._km_lectura_fuera_de_serie(bigint,date,integer,bigint)',  '47d32ce80647c0c9480c2c4711237f02')
  ) AS t(f, h)
  LOOP
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure(r.f);
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig 583 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
END
$premisas$;

CREATE OR REPLACE FUNCTION pg_temp.km_parche(p_def text, p_viejo text, p_nuevo text, p_veces int)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  n int := (length(p_def) - length(replace(p_def, p_viejo, ''))) / length(p_viejo);
BEGIN
  IF n <> p_veces THEN
    RAISE EXCEPTION 'mig 583 · un ancla aparece % veces (esperaba %): %', n, p_veces, left(p_viejo, 120);
  END IF;
  RETURN replace(p_def, p_viejo, p_nuevo);
END
$f$;

DO $gasto$
DECLARE
  v_def text := pg_get_functiondef('public._guardar_gasto(jsonb,boolean)'::regprocedure);
BEGIN
  v_def := pg_temp.km_parche(v_def,
$a$  v_esperado  timestamptz;
BEGIN$a$,
$a$  v_esperado  timestamptz;
  v_lectura   vehiculo_km%ROWTYPE;
  v_motivo_km text;
BEGIN$a$, 1);
  v_def := pg_temp.km_parche(v_def,
$a$  -- La lectura de km de la carga es la del gasto: la crea, la corrige o la borra.
  IF v_km IS NOT NULL THEN
$a$,
$a$  -- La lectura de km de la carga es la del gasto: la crea, la corrige o la borra.
  IF v_km IS NOT NULL THEN
    -- #1706 (mig 583): la regla de la serie de registrar_km_vehiculo (GTO-5 y Var-B7), si la lectura es
    -- nueva o cambia. El vehículo va tomado como allá, y es lo último que se toma: el empleado (7b), la
    -- rendición y la fila del gasto (8b) ya están (GTO-E).
    SELECT * INTO v_lectura FROM vehiculo_km WHERE gasto_id = v_id;
    IF v_lectura.id IS NULL
       OR (v_lectura.vehiculo_id, v_lectura.fecha, v_lectura.km) IS DISTINCT FROM (v_veh, v_fecha, v_km) THEN
      PERFORM 1 FROM vehiculos WHERE id = v_veh AND sucursal_id = v_suc FOR NO KEY UPDATE;
      v_motivo_km := public._km_lectura_fuera_de_serie(v_veh, v_fecha, v_km, v_lectura.id);
      IF v_motivo_km IS NOT NULL THEN
        -- El motivo dice qué carga es: confirmar_rendicion y resolver_rendicion guardan varios gastos y,
        -- sin esto, el rechazo no decía cuál.
        RAISE EXCEPTION '% Es la carga de combustible de % del %.', v_motivo_km,
          COALESCE((SELECT v.patente FROM vehiculos v WHERE v.id = v_veh), 'vehículo ' || v_veh),
          to_char(v_fecha, 'DD/MM/YYYY');
      END IF;
    END IF;
$a$, 1);
  EXECUTE v_def;
END
$gasto$;

DO $post$
DECLARE
  v_src text := (SELECT prosrc FROM pg_proc WHERE oid = 'public._guardar_gasto(jsonb,boolean)'::regprocedure);
BEGIN
  IF (SELECT count(*) FROM regexp_matches(v_src, '_km_lectura_fuera_de_serie\(v_veh, v_fecha, v_km, v_lectura\.id\)', 'g')) <> 1
     OR v_src !~ 'FROM vehiculos WHERE id = v_veh AND sucursal_id = v_suc FOR NO KEY UPDATE' THEN
    RAISE EXCEPTION 'mig 583 · el parche de _guardar_gasto no quedó';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p, unnest(p.proconfig) c
                  WHERE p.oid = 'public._guardar_gasto(jsonb,boolean)'::regprocedure
                    AND p.prosecdef AND c ~ '^search_path=.*pg_temp$') THEN
    RAISE EXCEPTION 'mig 583 · _guardar_gasto perdió el DEFINER o el search_path con pg_temp';
  END IF;
  IF has_function_privilege('anon', 'public._guardar_gasto(jsonb,boolean)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public._guardar_gasto(jsonb,boolean)', 'EXECUTE') THEN
    RAISE EXCEPTION 'mig 583 · _guardar_gasto quedó con EXECUTE para anon o authenticated';
  END IF;
END
$post$;

COMMIT;
