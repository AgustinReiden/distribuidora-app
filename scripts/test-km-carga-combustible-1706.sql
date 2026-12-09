-- Ensayo de la migración 583_km_carga_combustible_serie (#1706): la lectura de km que crea o corrige una
-- carga de combustible (_guardar_gasto, km_tablero) pasa por la regla de la serie de registrar_km_vehiculo
-- (_km_lectura_fuera_de_serie), con el vehículo tomado después del empleado, la rendición y el gasto.
--
-- Un único DO que arma sus propios datos (un admin y un vehículo nuevos en la sucursal 1) y termina
-- SIEMPRE en una excepción (ENSAYO OK / ENSAYO FALLÓ): no deja rastro. Corre sobre la base de CI sin
-- datos. Sin la migración falla en K1, K2, K3 y K5 (la carga entra igual); con ella, ENSAYO OK. Usa el día
-- argentino (`_tablero_hoy()`), nunca CURRENT_DATE.
--
--   K0 · AD (admin) carga a mano 1.000 km hace 10 días y 1.500 km hace 2.
--   K1 · Una carga de hace 5 días con 900 km (bajan respecto de los 1.000): se rechaza con el motivo de la
--        lectura a mano y no queda el gasto.
--   K2 · Con 1.600 km (pasan a los 1.500 de después): se rechaza («después de esta fecha»).
--   K3 · Hace 10 días con 1.000 km (la misma lectura): «Esa lectura ya está cargada».
--   K4 · Con 1.200 km entra, con su lectura de carga.
--   K4b· Una lectura de 1.100 km hace 4 días que entró por fuera de la regla (directo en la tabla) deja a la
--        de la carga fuera de la serie. Editar el gasto sin tocar la lectura (otro monto) entra: no se
--        vuelve a medir, así una lectura vecina mal cargada no traba corregir un gasto.
--   K5 · Editarla a 1.250 km se rechaza (los 1.100 de después).
--   K6 · Sin la lectura de por fuera, moverla a hace 6 días con 1.300 km entra: no se compara consigo
--        misma (su lectura de hace 5 días con 1.200 la habría trabado).
--   K7 · El orden de locks (GTO-E): en _guardar_gasto el vehículo se toma después del empleado y de la
--        rendición y antes de escribir la lectura.
--
-- Mutantes (cada parte del arreglo muerde): cada uno cambia _guardar_gasto dentro de un bloque que se deshace.
--   M1 · sin la regla (el motivo siempre NULL), la carga de K1 entra.
--   M2 · midiendo siempre, aunque la lectura no cambie, la edición de K4b se rechaza.
--   M3 · sin excluir la propia lectura, K6 se rechaza.

DO $ensayo$
DECLARE
  v_hoy    date := public._tablero_hoy();
  v_tag    text := 'KM ' || left(gen_random_uuid()::text, 8);
  v_ad     uuid := gen_random_uuid();
  v_veh    bigint;
  v_rubro  bigint;
  v_base   jsonb;
  v_g      bigint;
  v_lect   bigint;
  v_sql    text;
  v_txt    text;
  v_src    text;
  v_fallas text[] := '{}';
BEGIN
 BEGIN
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  VALUES (v_ad, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'km-' || v_ad || '@ensayo.invalid',
          jsonb_build_object('rol', 'admin', 'sucursal_id', 1), jsonb_build_object('nombre', v_tag || ' AD'), now(), now());

  SELECT id INTO v_rubro FROM gasto_rubros WHERE pide_litros_km AND activo ORDER BY id LIMIT 1;
  IF v_rubro IS NULL THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · no hay un rubro de gasto activo que pida litros y km';
  END IF;

  -- ---------------------------------------------------------------- helpers -
  CREATE OR REPLACE FUNCTION pg_temp.como(p_uid uuid, p_suc bigint) RETURNS void LANGUAGE plpgsql AS $f$
  BEGIN
    PERFORM set_config('request.jwt.claims',
                       CASE WHEN p_uid IS NULL THEN ''
                            ELSE json_build_object('sub', p_uid, 'role', 'authenticated')::text END, true);
    PERFORM set_config('request.jwt.claim.sub', COALESCE(p_uid::text, ''), true);
    PERFORM set_config('request.headers',
                       CASE WHEN p_suc IS NULL THEN '' ELSE json_build_object('x-sucursal-id', p_suc::text)::text END, true);
    IF p_uid IS NULL THEN
      EXECUTE 'RESET ROLE';
    ELSE
      EXECUTE 'SET LOCAL ROLE authenticated';
    END IF;
  END $f$;
  -- Como p_uid por REST: PASA <resultado> o el SQLSTATE y el mensaje.
  CREATE OR REPLACE FUNCTION pg_temp.r(p_uid uuid, p_sql text) RETURNS text LANGUAGE plpgsql AS $f$
  DECLARE v text;
  BEGIN
    PERFORM pg_temp.como(p_uid, 1);
    BEGIN
      EXECUTE p_sql INTO v;
      v := 'PASA ' || COALESCE(v, '');
    EXCEPTION WHEN OTHERS THEN
      v := SQLSTATE || ' ' || SQLERRM;
    END;
    PERFORM pg_temp.como(NULL, NULL);
    RETURN v;
  END $f$;
  CREATE OR REPLACE FUNCTION pg_temp.gg(p jsonb) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.guardar_gasto(%L::jsonb)::text', p);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.km(p_veh bigint, p_dias int, p_km int) RETURNS text LANGUAGE sql AS $f$
    SELECT format('SELECT public.registrar_km_vehiculo(%s, %L::date, %s)::text', p_veh, public._tablero_hoy() - p_dias, p_km);
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.dia(p_dias int) RETURNS text LANGUAGE sql AS $f$
    SELECT to_char(public._tablero_hoy() - p_dias, 'DD/MM/YYYY');
  $f$;
  CREATE OR REPLACE FUNCTION pg_temp.mutante(p_de text, p_a text, p_uid uuid, p_sql text, p_ok_rx text) RETURNS text
  LANGUAGE plpgsql AS $f$
  DECLARE
    v_def text := pg_get_functiondef('public._guardar_gasto(jsonb,boolean)'::regprocedure);
    v_n   int := (length(v_def) - length(replace(v_def, p_de, ''))) / length(p_de);
    v     text;
  BEGIN
    IF v_n <> 1 THEN
      RETURN format('el mutante no se armó: «%s» aparece %s veces', left(p_de, 60), v_n);
    END IF;
    BEGIN
      EXECUTE replace(v_def, p_de, p_a);
      v := pg_temp.r(p_uid, p_sql);
      RAISE EXCEPTION USING ERRCODE = 'ZZ0MU', MESSAGE = v;
    EXCEPTION WHEN SQLSTATE 'ZZ0MU' THEN v := SQLERRM;
              WHEN OTHERS THEN RETURN 'el mutante no se armó: ' || SQLERRM;
    END;
    RETURN CASE WHEN v ~ p_ok_rx THEN 'no muerde: ' || v ELSE 'muerde' END;
  END $f$;

  -- ------------------------------------------------------------------- K0 ---
  v_txt := pg_temp.r(v_ad, format('SELECT public.guardar_vehiculo(%L::jsonb)::text',
                                  jsonb_build_object('patente', 'KM' || upper(left(md5(v_tag), 5)), 'descripcion', v_tag)));
  IF v_txt NOT LIKE 'PASA %' THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · K0 · no se creó el vehículo: ' || v_txt;
  END IF;
  v_veh := substr(v_txt, 6)::bigint;
  FOR v_txt IN SELECT unnest(ARRAY[pg_temp.r(v_ad, pg_temp.km(v_veh, 10, 1000)), pg_temp.r(v_ad, pg_temp.km(v_veh, 2, 1500))]) LOOP
    IF v_txt NOT LIKE 'PASA %' THEN
      RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · K0 · una lectura a mano no entró: ' || v_txt;
    END IF;
  END LOOP;
  v_base := jsonb_build_object('fecha', v_hoy - 5, 'rubro_id', v_rubro, 'monto_total', 30000, 'comprobante', 'ticket',
                               'sucursal_id', 1, 'compartido', false, 'origen_pago', 'oficina', 'vehiculo_id', v_veh,
                               'litros', 20, 'observacion', v_tag);

  -- ------------------------------------------------------------------- K1 ---
  v_sql := pg_temp.gg(v_base || '{"km_tablero": 900}');
  v_txt := pg_temp.r(v_ad, v_sql);
  IF v_txt !~ ('^P0001 Los km no pueden bajar: el ' || pg_temp.dia(10) || ' el vehículo marcaba 1\.000 km y esta lectura dice 900\.') THEN
    v_fallas := v_fallas || ('K1 · una carga con km que bajan no se rechazó con el motivo de la serie: ' || v_txt);
  END IF;
  -- El motivo dice qué carga es (confirmar_rendicion y resolver_rendicion guardan varios gastos).
  IF v_txt !~ (' Es la carga de combustible de KM[0-9A-F]{5} del ' || pg_temp.dia(5) || '\.$') THEN
    v_fallas := v_fallas || ('K1 · el rechazo no dice qué carga es: ' || v_txt);
  END IF;
  v_txt := pg_temp.mutante(E'      IF v_motivo_km IS NOT NULL THEN\n', E'      IF false THEN\n', v_ad, v_sql, '^P0001 ');
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M1 · K1 ' || v_txt); END IF;

  -- ------------------------------------------------------------------- K2 ---
  v_txt := pg_temp.r(v_ad, pg_temp.gg(v_base || '{"km_tablero": 1600}'));
  IF v_txt !~ ('^P0001 Los km no pueden bajar: el ' || pg_temp.dia(2) || ', después de esta fecha, el vehículo marcaba 1\.500 km') THEN
    v_fallas := v_fallas || ('K2 · una carga con km que pasan a la lectura siguiente no se rechazó: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- K3 ---
  v_txt := pg_temp.r(v_ad, pg_temp.gg(v_base || jsonb_build_object('fecha', v_hoy - 10, 'km_tablero', 1000)));
  IF v_txt !~ ('^P0001 Esa lectura ya está cargada: el ' || pg_temp.dia(10) || ' el vehículo marcaba 1\.000 km\.') THEN
    v_fallas := v_fallas || ('K3 · una carga con la misma lectura no se rechazó: ' || v_txt);
  END IF;
  IF EXISTS (SELECT 1 FROM gastos WHERE observacion = v_tag) THEN
    v_fallas := v_fallas || 'K1-K3 · una carga rechazada dejó su gasto'::text;
  END IF;

  -- ------------------------------------------------------------------- K4 ---
  v_txt := pg_temp.r(v_ad, pg_temp.gg(v_base || '{"km_tablero": 1200}'));
  IF v_txt NOT LIKE 'PASA %' THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · K4 · una carga en la serie no entró: ' || v_txt
                                                       || CASE WHEN cardinality(v_fallas) > 0 THEN ' | ' || array_to_string(v_fallas, ' | ') ELSE '' END;
  END IF;
  v_g := substr(v_txt, 6)::bigint;
  IF NOT EXISTS (SELECT 1 FROM vehiculo_km WHERE gasto_id = v_g AND vehiculo_id = v_veh AND fecha = v_hoy - 5 AND km = 1200
                                            AND origen = 'carga') THEN
    v_fallas := v_fallas || 'K4 · la carga no dejó su lectura de 1.200 km'::text;
  END IF;

  -- ------------------------------------------------------------------ K4b ---
  INSERT INTO vehiculo_km (sucursal_id, vehiculo_id, fecha, km, origen, creado_por)
  VALUES (1, v_veh, v_hoy - 4, 1100, 'manual', v_ad) RETURNING id INTO v_lect;
  v_sql := pg_temp.gg(v_base || jsonb_build_object('id', v_g, 'monto_total', 31000, 'km_tablero', 1200));
  v_txt := pg_temp.mutante(E'    IF v_lectura.id IS NULL\n', E'    IF true OR v_lectura.id IS NULL\n', v_ad, v_sql, '^PASA ');
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M2 · K4b ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, v_sql);
  IF v_txt NOT LIKE 'PASA %' OR (SELECT monto_total FROM gastos WHERE id = v_g) <> 31000 THEN
    v_fallas := v_fallas || ('K4b · editar el monto sin tocar la lectura no entró: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- K5 ---
  v_txt := pg_temp.r(v_ad, pg_temp.gg(v_base || jsonb_build_object('id', v_g, 'monto_total', 31000, 'km_tablero', 1250)));
  IF v_txt !~ ('^P0001 Los km no pueden bajar: el ' || pg_temp.dia(4) || ', después de esta fecha, el vehículo marcaba 1\.100 km')
     OR (SELECT km FROM vehiculo_km WHERE gasto_id = v_g) <> 1200 THEN
    v_fallas := v_fallas || format('K5 · corregir la carga a 1.250 km no se rechazó (%s; lectura %s)', v_txt,
                                   (SELECT km FROM vehiculo_km WHERE gasto_id = v_g));
  END IF;

  -- ------------------------------------------------------------------- K6 ---
  -- Sin la lectura de por fuera, la serie queda 1.000 (hace 10), 1.200 (la de la carga, hace 5) y 1.500
  -- (hace 2). Pasar la carga a hace 6 días con 1.300 km sólo choca con ella misma.
  DELETE FROM vehiculo_km WHERE id = v_lect;
  v_sql := pg_temp.gg(v_base || jsonb_build_object('id', v_g, 'monto_total', 31000, 'fecha', v_hoy - 6, 'km_tablero', 1300));
  v_txt := pg_temp.mutante('public._km_lectura_fuera_de_serie(v_veh, v_fecha, v_km, v_lectura.id)',
                           'public._km_lectura_fuera_de_serie(v_veh, v_fecha, v_km, NULL)', v_ad, v_sql, '^PASA ');
  IF v_txt <> 'muerde' THEN v_fallas := v_fallas || ('M3 · K6 ' || v_txt); END IF;
  v_txt := pg_temp.r(v_ad, v_sql);
  IF v_txt NOT LIKE 'PASA %'
     OR NOT EXISTS (SELECT 1 FROM vehiculo_km WHERE gasto_id = v_g AND fecha = v_hoy - 6 AND km = 1300) THEN
    v_fallas := v_fallas || ('K6 · mover la carga a hace 6 días con 1.300 km no entró: ' || v_txt);
  END IF;

  -- ------------------------------------------------------------------- K7 ---
  v_src := (SELECT prosrc FROM pg_proc WHERE oid = 'public._guardar_gasto(jsonb,boolean)'::regprocedure);
  IF position('FROM vehiculos WHERE id = v_veh AND sucursal_id = v_suc FOR NO KEY UPDATE' IN v_src) = 0
     OR position('FROM vehiculos WHERE id = v_veh AND sucursal_id = v_suc FOR NO KEY UPDATE' IN v_src)
        < position('PERFORM public._rendicion_bloquear(' IN v_src)
     OR position('FROM vehiculos WHERE id = v_veh AND sucursal_id = v_suc FOR NO KEY UPDATE' IN v_src)
        < position('FROM empleados' IN v_src)
     OR position('FROM vehiculos WHERE id = v_veh AND sucursal_id = v_suc FOR NO KEY UPDATE' IN v_src)
        > position('INSERT INTO vehiculo_km' IN v_src) THEN
    v_fallas := v_fallas || 'K7 · el vehículo no se toma después del empleado y de la rendición y antes de escribir la lectura'::text;
  END IF;

  IF cardinality(v_fallas) > 0 THEN
    RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ · ' || array_to_string(v_fallas, ' | ');
  END IF;
  RAISE EXCEPTION USING ERRCODE = 'ZZ0OK',
    MESSAGE = format('ENSAYO OK · K0 K1 K2 K3 K4 K4b K5 K6 K7 M1 M2 M3 (hoy %s)', v_hoy);
 EXCEPTION
   WHEN SQLSTATE 'ZZ0OK' OR SQLSTATE 'ZZ0FA' THEN RAISE;
   WHEN OTHERS THEN
     RAISE EXCEPTION USING ERRCODE = 'ZZ0FA', MESSAGE = 'ENSAYO FALLÓ (error inesperado): ' || SQLERRM;
 END;
END
$ensayo$;
