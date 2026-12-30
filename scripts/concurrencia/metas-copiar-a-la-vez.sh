#!/usr/bin/env bash
# Dos admins copiando objetivos a la vez (copiar_metas_preventista). Dos sesiones psql reales contra una base
# DESCARTABLE de Docker con la migración y la semilla de los ensayos (scripts/ci/semilla-ensayos.sql).
# NUNCA contra prod: deja y borra objetivos de la sucursal 1.
#
#   CONTENEDOR=<contenedor> bash scripts/concurrencia/metas-copiar-a-la-vez.sh
#   CONTROL=1 CONTENEDOR=<contenedor> bash …   # control negativo: la función sin su candado por sucursal
#
# Los órdenes:
#   E1 meses distintos: A copia el anterior al mes en curso (con una lista vieja: los dos ya estaban) y B el mes en
#      curso al siguiente. Los objetivos del mes en curso tienen los ids en el orden inverso a los del anterior, así
#      que sin candado cada uno toma primero la fila que al otro le falta.
#   E2 el mismo mes y la misma lista los dos.
# A llama en dos veces con una pausa en el medio: toma las filas en el mismo orden que una sola llamada, y deja ver
# el cruce sin depender de la suerte. Sin CONTROL, los dos órdenes terminan sin deadlock. Con CONTROL=1, E1 tiene
# que dar deadlock y el que pierde no deja nada. Sale con 1 si no da lo esperado.
set -u
C="${CONTENEDOR:?Falta CONTENEDOR (una base descartable de docker con la migración de copiar objetivos)}"
SLEEP="${SLEEP:-4}"
CONTROL="${CONTROL:-0}"
T="${TMPDIR:-/tmp}"
psqlc() { docker exec -i -e PGOPTIONS=-cclient_min_messages=warning "$C" psql -U postgres -h localhost -d postgres -X -At "$@"; }

psqlc -v ON_ERROR_STOP=1 >/dev/null <<'SQL' || { echo "no se pudieron cargar los fixtures"; exit 2; }
DROP SCHEMA IF EXISTS metas_alv CASCADE;
CREATE SCHEMA metas_alv;
CREATE TABLE metas_alv.ids (nombre text PRIMARY KEY, id bigint);

CREATE FUNCTION metas_alv.mes(p_delta int) RETURNS date LANGUAGE sql AS
$$ SELECT (date_trunc('month', public._tablero_hoy()) + make_interval(months => p_delta))::date $$;

CREATE FUNCTION metas_alv.limpiar() RETURNS void LANGUAGE sql AS $$
  DELETE FROM public.metas_preventista WHERE sucursal_id = 1 AND periodo IN (metas_alv.mes(-1), metas_alv.mes(0), metas_alv.mes(1));
  DELETE FROM metas_alv.ids;
$$;

-- X e Y son dos objetivos distintos; p1/y1 en el mes anterior (x antes que y), y0/x0 en el mes en curso (y antes que x).
CREATE FUNCTION metas_alv.armar(p_con_el_mes boolean) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_pre uuid; v_id bigint; r record;
BEGIN
  PERFORM metas_alv.limpiar();
  SELECT pf.id INTO v_pre FROM public.perfiles pf JOIN public.usuario_sucursales us ON us.usuario_id = pf.id AND us.sucursal_id = 1
   WHERE pf.rol = 'preventista' AND pf.activo ORDER BY pf.id LIMIT 1;
  FOR r IN SELECT * FROM (VALUES (1, 'x_ant', -1, 'facturacion'), (2, 'y_ant', -1, 'cobertura'),
                                 (3, 'y_mes', 0, 'cobertura'), (4, 'x_mes', 0, 'facturacion')) t(n, nombre, delta, tipo) ORDER BY n
  LOOP
    CONTINUE WHEN r.delta = 0 AND NOT p_con_el_mes;
    INSERT INTO public.metas_preventista (sucursal_id, preventista_id, periodo, periodo_fin, tipo_meta, valor_objetivo)
    VALUES (1, v_pre, metas_alv.mes(r.delta), (metas_alv.mes(r.delta + 1) - 1), r.tipo, 10) RETURNING id INTO v_id;
    INSERT INTO metas_alv.ids VALUES (r.nombre, v_id);
  END LOOP;
  RETURN 'armado';
END $$;

-- La llamada como la hace la app: un admin de la sucursal 1, con su header y como authenticated.
CREATE FUNCTION metas_alv.copiar(p_delta int, p_nombres text[]) RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE v_admin uuid; v_metas jsonb; v_res jsonb; v_mes date := metas_alv.mes(p_delta);
BEGIN
  SELECT pf.id INTO v_admin FROM public.perfiles pf JOIN public.usuario_sucursales us ON us.usuario_id = pf.id AND us.sucursal_id = 1
   WHERE pf.rol = 'admin' AND pf.activo ORDER BY pf.id LIMIT 1;
  SELECT jsonb_agg(jsonb_build_object('origen_id', id, 'valor_objetivo', 10)) INTO v_metas
    FROM metas_alv.ids WHERE nombre = ANY (p_nombres);
  PERFORM set_config('request.headers', '{"x-sucursal-id":"1"}', true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  v_res := public.copiar_metas_preventista(1, v_mes, v_metas);
  RESET ROLE;
  RETURN v_res;
END $$;
SQL

FALLAS=0
# $1 nombre, $2 armar con el mes en curso (true/false), $3 y $4 las dos llamadas de A, $5 las de B, $6 ok o deadlock
escenario() {
  psqlc -v ON_ERROR_STOP=1 -c "SELECT metas_alv.armar($2)" >/dev/null || { echo "$1: no se pudo armar"; FALLAS=$((FALLAS + 1)); return; }
  ( printf "BEGIN;\nSELECT 'A ' || (%s)::text;\nSELECT pg_sleep(%s);\nSELECT 'A sigue ' || clock_timestamp();\nSELECT 'A ' || (%s)::text;\nCOMMIT;\n" "$3" "$SLEEP" "$4" | psqlc > "$T/metas-alv-a.out" 2>&1 ) &
  # B arranca recién cuando A ya hizo su primera llamada y está en la pausa: con la máquina cargada, un `sleep` fijo
  # deja que B termine antes de que A empiece, y el cruce no se prueba.
  local i=0
  until [ "$(psqlc -c "SELECT count(*) FROM pg_stat_activity WHERE wait_event = 'PgSleep'")" -gt 0 ]; do
    i=$((i + 1)); [ "$i" -gt 100 ] && { echo "$1: A no llegó a la pausa"; FALLAS=$((FALLAS + 1)); wait; return; }
    sleep 0.1
  done
  printf "BEGIN;\nSELECT 'B empieza ' || clock_timestamp();\n%s\nSELECT 'B termina ' || clock_timestamp();\nCOMMIT;\n" "$5" | psqlc > "$T/metas-alv-b.out" 2>&1
  wait
  local dl ok sig v
  dl=$(cat "$T/metas-alv-a.out" "$T/metas-alv-b.out" | grep -c "deadlock detected")
  ok=$(cat "$T/metas-alv-a.out" "$T/metas-alv-b.out" | grep -c '"creadas"')
  sig=$(psqlc -c "SELECT count(*) FROM public.metas_preventista WHERE sucursal_id = 1 AND periodo = metas_alv.mes(1)")
  if [ "$6" = deadlock ]; then
    if [ "$dl" -gt 0 ]; then v="OK (control negativo): deadlock; quedaron $sig en el mes siguiente"; else v="EL CONTROL NO MUERDE: no hubo deadlock"; fi
  else
    if [ "$dl" -eq 0 ] && [ "$ok" -eq 4 ]; then v="OK: sin deadlock, las cuatro llamadas entran"; else v="FALLA: deadlock=$dl llamadas ok=$ok de 4"; fi
  fi
  echo "== $1"
  grep -h -E "^[AB] |ERROR|deadlock" "$T/metas-alv-a.out" "$T/metas-alv-b.out" | cut -c1-200 | sed 's/^/   /'
  echo "   $v"
  case "$v" in OK*) ;; *) FALLAS=$((FALLAS + 1)) ;; esac
}

B_DISTINTO="SELECT 'B ' || metas_alv.copiar(1, ARRAY['y_mes'])::text;
SELECT 'B ' || metas_alv.copiar(1, ARRAY['x_mes'])::text;"
B_MISMO="SELECT 'B ' || metas_alv.copiar(0, ARRAY['x_ant'])::text;
SELECT 'B ' || metas_alv.copiar(0, ARRAY['y_ant'])::text;"

if [ "$CONTROL" = 1 ]; then
  psqlc -v ON_ERROR_STOP=1 -c "DO \$c\$ DECLARE d text; n text; BEGIN
    d := pg_get_functiondef('public.copiar_metas_preventista(bigint,date,jsonb)'::regprocedure);
    n := replace(d, 'PERFORM pg_advisory_xact_lock(', 'PERFORM (');
    IF n = d THEN RAISE EXCEPTION 'la función no tiene candado que sacar'; END IF;
    CREATE TABLE metas_alv.original AS SELECT d AS def;
    EXECUTE n; END \$c\$" >/dev/null || { echo "no se pudo sacar el candado"; exit 2; }
  escenario E1-meses-distintos true "metas_alv.copiar(0, ARRAY['x_ant'])" "metas_alv.copiar(0, ARRAY['y_ant'])" "$B_DISTINTO" deadlock
  psqlc -v ON_ERROR_STOP=1 -c "DO \$c\$ BEGIN EXECUTE (SELECT def FROM metas_alv.original); END \$c\$" >/dev/null
else
  escenario E1-meses-distintos true  "metas_alv.copiar(0, ARRAY['x_ant'])" "metas_alv.copiar(0, ARRAY['y_ant'])" "$B_DISTINTO" ok
  escenario E2-el-mismo-mes    false "metas_alv.copiar(0, ARRAY['x_ant'])" "metas_alv.copiar(0, ARRAY['y_ant'])" "$B_MISMO" ok
fi

psqlc -c "SELECT metas_alv.limpiar()" >/dev/null
psqlc -c "DROP SCHEMA metas_alv CASCADE" >/dev/null 2>&1

if [ "$FALLAS" -gt 0 ]; then echo "FALLAN $FALLAS escenario(s)"; exit 1; fi
if [ "$CONTROL" = 1 ]; then echo "OK: el control negativo muerde (sin el candado, dos copias de meses distintos se traban)"; else echo "OK: las copias a la vez terminan sin deadlock"; fi
