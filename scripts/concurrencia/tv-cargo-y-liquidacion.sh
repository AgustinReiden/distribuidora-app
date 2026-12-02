#!/bin/bash
# #1730 (transferencias a verificar, R10): el ajuste del cargo a quien cobró corre al confirmar la salvedad,
# con la boleta tomada, y pide el empleado (la FK del movimiento). Una liquidación toma el empleado y después
# las boletas. Sin cuidado es un deadlock; _transferencia_ajustar_cargo pide el empleado NOWAIT: la
# salvedad se rechaza con 40001, la liquidación sigue, y el reintento de la salvedad entra.
#
# Uso: CONTENEDOR=<contenedor local> bash scripts/concurrencia/tv-cargo-y-liquidacion.sh
# Base descartable con la migración aplicada y la semilla (ver tv-cargo-y-liquidacion.sql). NUNCA contra prod.
# La «liquidación» se simula con su orden de locks (el empleado FOR UPDATE y después la boleta FOR KEY SHARE).
set -u
C="${CONTENEDOR:?CONTENEDOR=<contenedor local>}"
AQUI="$(cd "$(dirname "$0")" && pwd)"
psql_c() { docker exec -i "$C" psql -U postgres -h localhost -X -q -At "$@"; }

psql_c < "$AQUI/tv-cargo-y-liquidacion.sql" >/dev/null || { echo "no se armaron los datos"; exit 2; }
fx() { psql_c -c "SELECT v FROM tvl_fx WHERE k = '$1'"; }
ADM=$(fx adm); EMP=$(fx emp); PED=$(fx ped); ITEM=$(fx item); T=$(fx t)
CLAIMS="SELECT set_config('request.jwt.claims', json_build_object('sub', '$ADM', 'role', 'authenticated')::text, false), set_config('request.headers', '{\"x-sucursal-id\": \"1\"}', false);"

correr() {
  local etiqueta="$1"
  psql_c > /tmp/tvl-liq.log 2>&1 <<SQL &
BEGIN;
SELECT 1 FROM empleados WHERE id = $EMP FOR UPDATE;
SELECT pg_sleep(4);
SELECT 1 FROM pedidos WHERE id = $PED FOR KEY SHARE;
COMMIT;
SELECT 'liquidación: terminó';
SQL
  sleep 1
  psql_c > /tmp/tvl-salv.log 2>&1 <<SQL
$CLAIMS
BEGIN;
SELECT 'salvedad: ' || (public.registrar_salvedad($PED, $ITEM, 1, 'cliente_rechaza', 'TVL', NULL, true, NULL)->>'success');
COMMIT;
SQL
  wait
  echo "--- $etiqueta"
  grep -hE "salvedad|liquidación|ERROR" /tmp/tvl-salv.log /tmp/tvl-liq.log | grep -v '^|'
}

correr "con NOWAIT (la migración)"
echo "--- reintento de la salvedad"
psql_c 2>&1 <<SQL | grep -E "salvedad|cargo|ERROR"
$CLAIMS
SELECT 'salvedad: ' || (public.registrar_salvedad($PED, $ITEM, 1, 'cliente_rechaza', 'TVL', NULL, true, NULL)->>'success');
SELECT 'cargo: ' || sum(monto) FROM empleado_movimientos WHERE empleado_id = $EMP;
SQL

# El mutante: sin NOWAIT, la misma carrera es un deadlock.
psql_c -c "DO \$\$ BEGIN EXECUTE replace(pg_get_functiondef('public._transferencia_ajustar_cargo(bigint)'::regprocedure), 'FOR KEY SHARE NOWAIT', 'FOR KEY SHARE'); END \$\$" >/dev/null
correr "sin NOWAIT (mutante)"
psql_c -c "DO \$\$ BEGIN EXECUTE replace(pg_get_functiondef('public._transferencia_ajustar_cargo(bigint)'::regprocedure), 'FOR KEY SHARE;', 'FOR KEY SHARE NOWAIT;'); END \$\$" >/dev/null
psql_c -c "SELECT 'restaurado: ' || (prosrc LIKE '%FOR KEY SHARE NOWAIT%') FROM pg_proc WHERE oid = 'public._transferencia_ajustar_cargo(bigint)'::regprocedure"
