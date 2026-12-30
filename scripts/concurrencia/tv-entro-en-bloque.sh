#!/bin/bash
# Transferencias a verificar: dos personas a la vez.
#
#   V1  dos marcan el mismo grupo: la segunda espera y las suyas vuelven como «ya estaban».
#   V2  una deshace un «Entró» mientras otra la marca: la segunda espera y la marca de nuevo.
#   V3  una marca «Entró» mientras otra pasa ese pago a efectivo: el cambio espera y se rechaza.
#   V4  al revés, el pago pasa a efectivo primero: el grupo marca las demás y dice que ésa ya no está.
#   V5  dos grupos que se cruzan, mandados en orden inverso, con la del medio tomada por otro: ninguno se traba.
#       Control negativo: sin el orden por id, la misma carrera es un deadlock.
#
# Uso: CONTENEDOR=<contenedor local> bash scripts/concurrencia/tv-entro-en-bloque.sh
# Base descartable con la migración aplicada y la semilla (ver tv-entro-en-bloque.sql). NUNCA contra prod.
set -u
C="${CONTENEDOR:?CONTENEDOR=<contenedor local>}"
AQUI="$(cd "$(dirname "$0")" && pwd)"

# Todo adentro del contenedor, en una sola llamada: con cada sesión en su propio `docker exec`, una máquina ocupada demora la
# que tenía que llegar en el medio y la carrera no se corre.
{ echo "cat > /tmp/tve-fx.sql <<'FIXTURES'"; cat "$AQUI/tv-entro-en-bloque.sql"; echo FIXTURES; cat <<'ADENTRO'; } | tr -d '\r' | docker exec -i "$C" bash -s
set -u
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP" /tmp/tve-fx.sql' EXIT
psql_c() { psql -U postgres -h localhost -X -q -At "$@"; }

psql_c < /tmp/tve-fx.sql > "$TMP/fx" || { echo "no se armaron los datos"; exit 2; }
fx() { sed -n "s/^$1=//p" "$TMP/fx"; }
ADM=$(fx adm)
T1=$(fx t1); T2=$(fx t2); T3=$(fx t3); T4=$(fx t4); T5=$(fx t5); T6=$(fx t6); P3=$(fx p3); P4=$(fx p4)
CLAIMS="SET lock_timeout = '20s'; DO \$\$ BEGIN PERFORM set_config('request.jwt.claims', json_build_object('sub', '$ADM', 'role', 'authenticated')::text, false), set_config('request.headers', '{\"x-sucursal-id\": \"1\"}', false); END \$\$;"

FALLAS=0
espera() { # espera <qué> <regex> <archivo>
  if grep -qE "$2" "$3"; then echo "OK    $1"; else echo "FALLA $1"; sed 's/^/        /' "$3"; FALLAS=$((FALLAS + 1)); fi
}
# correr <sql de la primera> <sql de la segunda>: la primera hace lo suyo, retiene 2 s y confirma; la segunda llega en el medio.
correr() {
  echo "$CLAIMS BEGIN; $1; SELECT pg_sleep(2); COMMIT;" | psql_c > "$TMP/a" 2>&1 &
  sleep 0.8
  echo "$CLAIMS $2;" | psql_c > "$TMP/b" 2>&1
  wait
}
grupo() { echo "SELECT public.marcar_transferencias_entro(ARRAY[$1]::bigint[])"; }

correr "$(grupo "$T1, $T2")" "$(grupo "$T2, $T1")"
espera "V1 la primera marca las dos" "\"marcadas\": \[$T1, $T2\]" "$TMP/a"
espera "V1 la segunda las encuentra marcadas" "\"marcadas\": \[\], \"ya_estaban\": \[$T1, $T2\]" "$TMP/b"

correr "SELECT public.deshacer_entro_transferencia($T1, 'TVE')" "$(grupo "$T1")"
espera "V2 deshecha y vuelta a marcar" "\"marcadas\": \[$T1\], \"ya_estaban\": \[\]" "$TMP/b"

correr "$(grupo "$T3")" "SELECT public.actualizar_forma_pago_pago($P3, 'efectivo')"
espera "V3 el cambio de forma espera y se rechaza" "ERROR: .*ya está marcada «Entró»" "$TMP/b"

correr "SELECT public.actualizar_forma_pago_pago($P4, 'efectivo')" "$(grupo "$T4, $T5")"
espera "V4 marca la otra y dice cuál no" "\"marcadas\": \[$T5\].*\"id\": $T4, \"motivo\": \"Ya no está" "$TMP/b"

# V5: t1 < t2 < t6; la del medio la tiene otro, así cada grupo alcanza a tomar la suya antes de cruzarse.
cruzados() {
  psql_c -c "UPDATE transferencias_verificacion SET estado = 'a_verificar', verificada_por = NULL, verificada_at = NULL WHERE id IN ($T1, $T2, $T6)" >/dev/null
  echo "BEGIN; SELECT 1 FROM transferencias_verificacion WHERE id = $T2 FOR UPDATE; SELECT pg_sleep(3); COMMIT;" | psql_c > /dev/null 2>&1 &
  sleep 0.8
  echo "$CLAIMS $(grupo "$T1, $T2, $T6");" | psql_c > "$TMP/a" 2>&1 &
  echo "$CLAIMS $(grupo "$T6, $T2, $T1");" | psql_c > "$TMP/b" 2>&1 &
  wait
  cat "$TMP/a" "$TMP/b" > "$TMP/c"
}
cruzados
espera "V5 uno marca las tres" "\"marcadas\": \[$T1, $T2, $T6\]" "$TMP/c"
espera "V5 el otro las encuentra marcadas" "\"ya_estaban\": \[$T1, $T2, $T6\]" "$TMP/c"

FN="public.marcar_transferencias_entro(bigint[])"
psql_c -c "SELECT pg_get_functiondef('$FN'::regprocedure)" > "$TMP/original.sql"
psql_c >/dev/null <<SQL
DO \$m\$
DECLARE d text := pg_get_functiondef('$FN'::regprocedure);
        a text := 'SELECT DISTINCT u.id FROM unnest(p_ids) AS u(id) WHERE u.id IS NOT NULL ORDER BY u.id LOOP';
        -- El orden lo pone también la toma previa de todas juntas.
        b text := 'PERFORM public._transferencias_tomar(p_ids, v_sucursal_id);';
BEGIN
  IF position(a IN d) = 0 OR position(b IN d) = 0 THEN RAISE EXCEPTION 'el control negativo no encuentra su ancla'; END IF;
  EXECUTE replace(replace(d, b, ''), a, 'SELECT u.id FROM unnest(p_ids) WITH ORDINALITY AS u(id, o) ORDER BY u.o LOOP');
END \$m\$;
SQL
cruzados
espera "V5 control negativo: sin el orden, deadlock" "deadlock detected" "$TMP/c"
psql_c < "$TMP/original.sql" >/dev/null
espera "la función quedó como estaba" "^t" <(psql_c -c "SELECT prosrc LIKE '%ORDER BY u.id LOOP%' FROM pg_proc WHERE oid = '$FN'::regprocedure")

echo; [ "$FALLAS" -eq 0 ] && echo "✅ dos personas a la vez: OK" || echo "❌ $FALLAS fallas"
exit "$FALLAS"
ADENTRO
