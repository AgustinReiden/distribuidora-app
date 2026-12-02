#!/usr/bin/env bash
# El cobro en el reparto (#1699, cobrar_en_reparto) en dos sesiones a la vez. Dos sesiones psql reales contra una
# base DESCARTABLE de Docker con la migración NNN_ola3_cobro_reparto. NUNCA contra prod.
#
#   CONTENEDOR=<contenedor> bash scripts/concurrencia/r1699-cobro-reparto.sh
#
# Escenarios (el guion crea un chofer T, un cliente por escenario y sus boletas en la sucursal 1):
#   P1 la misma boleta: S1 cobra $ 1.000 de B ($ 1.000) y espera antes del COMMIT; S2 cobra $ 1.000 de B con otra
#      clave. S2 espera la boleta y, cuando S1 confirma, se rechaza («ya está paga»): B queda con $ 1.000 cobrados.
#   P2 lo de más paga otra boleta: S1 cobra $ 1.500 de B1 ($ 1.000; los $ 500 que sobran pagan B2 por FIFO) y
#      espera; S2 cobra $ 500 de B2. S2 espera (el cobro toma todas las boletas abiertas del cliente) y se rechaza:
#      B2 queda con $ 500, nada a favor y ninguna boleta cobrada de más.
#   Control negativo (P0): P1 con cobrar_en_reparto_impl SIN el FOR UPDATE de las boletas (se restituye al final).
#      S2 ya no espera a mirar cuánto falta: B queda cobrada dos veces ($ 2.000 sobre $ 1.000). Si P0 no cobra de
#      más, el guion no está probando nada.
# Sale con 1 si algún escenario no da lo esperado. Al final borra lo que creó.
set -u
C="${CONTENEDOR:?Falta CONTENEDOR (una base descartable de docker con la migración del cobro en el reparto)}"
SLEEP="${SLEEP:-6}"
TMP="${TMPDIR:-/tmp}"
psqlc() { docker exec -i "$C" psql -U postgres -h localhost -d postgres -X -q -At -v ON_ERROR_STOP=1 "$@"; }

psqlc -c "SELECT to_regprocedure('public.cobrar_en_reparto(bigint,bigint[],jsonb,date,boolean,text,text,uuid,uuid)') IS NOT NULL" | grep -q t \
  || { echo "la base no tiene la migración del cobro en el reparto"; exit 2; }

T=$(psqlc -c "SELECT gen_random_uuid()")
AD=$(psqlc -c "SELECT gen_random_uuid()")
psqlc >/dev/null <<SQL
INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
VALUES ('$T', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'r1699-t-$T@ensayo.invalid',
        '{"rol":"transportista","sucursal_id":1}', '{"nombre":"ZZ r1699 chofer"}', now(), now()),
       ('$AD', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'r1699-a-$AD@ensayo.invalid',
        '{"rol":"admin","sucursal_id":1}', '{"nombre":"ZZ r1699 admin"}', now(), now());
INSERT INTO politicas_comerciales (sucursal_id, margen_redondeo_cobro) VALUES (1, 70)
ON CONFLICT (sucursal_id) DO NOTHING;
SQL

CLIENTES=()
cliente() {
  local id
  id=$(psqlc -c "INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
                 VALUES ('ZZ r1699 $1', 'ZZ r1699 $1', 'Calle r1699', 1) RETURNING id")
  CLIENTES+=("$id"); echo "$id"
}
# $1 cliente, $2 total, $3 días atrás
boleta() {
  psqlc -c "INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                                 sucursal_id, transportista_id)
            VALUES ($1, public._tablero_hoy() - $3, 'asignado', $2, 0, 'pendiente', 'app', '$AD', '$AD', 1, '$T') RETURNING id"
}
cobro() {
  echo "public.cobrar_en_reparto($1, ARRAY[$2]::bigint[], '[{\"monto\": $3, \"forma_pago\": \"efectivo\"}]'::jsonb, public._tablero_hoy(), true, NULL, NULL, gen_random_uuid())->>'cobrado'"
}

# $1 S1|S2, $2 la llamada (SQL), $3 segundos de espera antes del COMMIT
sesion() {
  printf "BEGIN;
SELECT set_config('request.jwt.claims', json_build_object('sub', '%s', 'role', 'authenticated')::text, true),
       set_config('request.jwt.claim.sub', '%s', true),
       set_config('request.headers', json_build_object('x-sucursal-id', '1')::text, true);
SET LOCAL ROLE authenticated;
SELECT '%s empieza ' || clock_timestamp();
SELECT '%s cobró ' || (%s);
SELECT pg_sleep(%s);
SELECT '%s confirma ' || clock_timestamp();
COMMIT;
" "$T" "$T" "$1" "$1" "$2" "$3" "$1" | psqlc
}

FALLAS=0
# $1 nombre, $2 llamada de S1, $3 llamada de S2, $4 consulta del veredicto, $5 lo que se espera
escenario() {
  ( sesion S1 "$2" "$SLEEP" > "$TMP/r1699-$1-s1.out" 2>&1 ) &
  sleep 2
  sesion S2 "$3" 0 > "$TMP/r1699-$1-s2.out" 2>&1
  wait
  local n s2e s1c v
  n=$(psqlc -c "$4")
  s2e=$(sed -n 's/^S2 empieza //p' "$TMP/r1699-$1-s2.out")
  s1c=$(sed -n 's/^S1 confirma //p' "$TMP/r1699-$1-s1.out")
  echo "== $1"
  grep -h -E "^S[12] |ERROR|deadlock" "$TMP/r1699-$1-s1.out" "$TMP/r1699-$1-s2.out" | sed 's/^/   /'
  if [ -z "$s2e" ] || [ -z "$s1c" ] || [[ ! "$s2e" < "$s1c" ]]; then
    v="NO SE CRUZARON (S2 empezó $s2e, S1 confirmó $s1c): subí SLEEP"
  elif [ "$n" = "$5" ]; then
    v="OK: $n"
  else
    v="FALLA: dio $n y se esperaba $5"
  fi
  echo "   $v"
  case "$v" in OK*) ;; *) FALLAS=$((FALLAS + 1)) ;; esac
}

# P1 · la misma boleta.
CL=$(cliente P1); B=$(boleta "$CL" 1000 0)
escenario P1-misma-boleta "$(cobro "$CL" "$B" 1000)" "$(cobro "$CL" "$B" 1000)" \
  "SELECT monto_pagado || '/' || (SELECT count(*) FROM pagos WHERE cliente_id = $CL) FROM pedidos WHERE id = $B" "1000.00/1"
grep -q "ya está paga" "$TMP/r1699-P1-misma-boleta-s2.out" \
  || { echo "   FALLA: en P1 S2 tenía que rechazarse porque B ya está paga"; FALLAS=$((FALLAS + 1)); }

# P2 · lo de más de S1 paga B2 por FIFO mientras S2 cobra B2.
CL=$(cliente P2); B2=$(boleta "$CL" 500 1); B1=$(boleta "$CL" 1000 0)
escenario P2-fifo-y-cobro "$(cobro "$CL" "$B1" 1500)" "$(cobro "$CL" "$B2" 500)" \
  "SELECT (SELECT monto_pagado FROM pedidos WHERE id = $B2) || '/' ||
          COALESCE((SELECT sum(monto) FROM pagos WHERE cliente_id = $CL AND pedido_id IS NULL), 0) || '/' ||
          (SELECT count(*) FROM pedidos WHERE cliente_id = $CL AND monto_pagado > total)" "500.00/0/0"

# P0 · control negativo: sin el FOR UPDATE de las boletas, B se cobra dos veces.
DEF=$(psqlc -c "SELECT pg_get_functiondef('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,boolean,text,text,uuid)'::regprocedure)")
psqlc -c "DO \$m\$ DECLARE v text := pg_get_functiondef('public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,boolean,text,text,uuid)'::regprocedure);
          BEGIN
            IF position(E'ORDER BY id\n       FOR UPDATE);' in v) = 0 THEN RAISE EXCEPTION 'el mutante no encontró el FOR UPDATE'; END IF;
            EXECUTE replace(v, E'ORDER BY id\n       FOR UPDATE);', 'ORDER BY id);');
          END \$m\$" >/dev/null || { echo "no se pudo armar el control negativo"; FALLAS=$((FALLAS + 1)); }
CL=$(cliente P0); B=$(boleta "$CL" 1000 0)
escenario P0-control-sin-lock "$(cobro "$CL" "$B" 1000)" "$(cobro "$CL" "$B" 1000)" \
  "SELECT monto_pagado FROM pedidos WHERE id = $B" "2000.00"
printf '%s\n' "$DEF" | psqlc >/dev/null || { echo "NO SE RESTITUYÓ cobrar_en_reparto_impl: la base quedó con el mutante"; FALLAS=$((FALLAS + 1)); }
psqlc -c "SELECT position('FOR UPDATE);' in prosrc) > 0 FROM pg_proc WHERE oid = 'public.cobrar_en_reparto_impl(bigint,bigint[],jsonb,date,boolean,text,text,uuid)'::regprocedure" | grep -q t \
  || { echo "NO SE RESTITUYÓ cobrar_en_reparto_impl"; FALLAS=$((FALLAS + 1)); }

IDS=$(IFS=,; echo "${CLIENTES[*]}")
psqlc >/dev/null 2>&1 <<SQL
SET session_replication_role = replica;
DELETE FROM pagos WHERE cliente_id IN ($IDS);
DELETE FROM pedidos WHERE cliente_id IN ($IDS);
DELETE FROM clientes WHERE id IN ($IDS);
DELETE FROM pagos_solicitudes WHERE usuario_id = '$T';
DELETE FROM usuario_sucursales WHERE usuario_id IN ('$T', '$AD');
DELETE FROM perfiles WHERE id IN ('$T', '$AD');
DELETE FROM auth.users WHERE id IN ('$T', '$AD');
SQL

if [ "$FALLAS" -gt 0 ]; then echo "FALLAN $FALLAS escenario(s)"; exit 1; fi
echo "OK: dos cobros a la vez sobre las mismas boletas no cobran de más; sin el FOR UPDATE, sí (el control muerde)"
