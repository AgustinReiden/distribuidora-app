#!/bin/bash
# La devolución de una boleta pagada por transferencia y la oficina que la verifica, a la vez.
#
#   W1  la oficina marca «Entró» y el chofer registra la devolución: espera, y lo devuelto queda a favor.
#   W2  al revés: la devolución fue primero, sin verificar: la marca espera, y al entrar deja lo devuelto a favor.
#   W3  un admin deshace el «Entró» y entra la devolución: espera, y sigue como una sin verificar.
#   W4  al revés: la devolución fue primero y quedó a favor; deshacer no toca la plata.
#   W5  dos devoluciones de la misma boleta en «Entró»: quedan a favor las dos.
#   W6  la oficina marca «Entró» y otro baja el pedido editándolo: espera, y lo que sobra queda a favor.
#   W7  «No entró · la debe el cliente» y la devolución: ninguna se traba y el cliente debe sólo lo que se llevó.
#   W8  lo mismo al revés.
#   W9  se marca «Entró» y a la vez se corrige a transferencia una parte de ese saldo (#1826): espera y se rechaza.
#
# Uso: CONTENEDOR=<contenedor local> bash scripts/concurrencia/caja-devolucion-y-entro.sh
# Base descartable con la migración aplicada y la semilla (ver caja-devolucion-y-entro.sql). NUNCA contra prod.
set -u
C="${CONTENEDOR:?CONTENEDOR=<contenedor local>}"
AQUI="$(cd "$(dirname "$0")" && pwd)"

# Todo adentro del contenedor, en una sola llamada (como tv-entro-en-bloque.sh).
{ echo "cat > /tmp/cde-fx.sql <<'FIXTURES'"; cat "$AQUI/caja-devolucion-y-entro.sql"; echo FIXTURES; cat <<'ADENTRO'; } | tr -d '\r' | docker exec -i "$C" bash -s
set -u
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP" /tmp/cde-fx.sql' EXIT
psql_c() { psql -U postgres -h localhost -X -q -At "$@"; }

psql_c < /tmp/cde-fx.sql > "$TMP/fx" || { echo "no se armaron los datos"; exit 2; }
fx() { sed -n "s/^$1=//p" "$TMP/fx"; }
ADM=$(fx adm); PROD=$(fx prod)
CLAIMS="SET lock_timeout = '20s'; DO \$\$ BEGIN PERFORM set_config('request.jwt.claims', json_build_object('sub', '$ADM', 'role', 'authenticated')::text, false), set_config('request.headers', '{\"x-sucursal-id\": \"1\"}', false); END \$\$;"

FALLAS=0
# correr <sql de la primera> <sql de la segunda>: la primera hace lo suyo, retiene 2 s y confirma; la segunda llega en el medio.
correr() {
  echo "$CLAIMS BEGIN; $1; SELECT pg_sleep(2); COMMIT;" | psql_c > "$TMP/a" 2>&1 &
  sleep 0.8
  echo "$CLAIMS $2;" | psql_c > "$TMP/b" 2>&1
  wait
}
# queda <qué> <n de boleta> <lo esperado>: total, pagado, a favor, saldo de la cuenta y estado de la transferencia.
queda() {
  local r
  r=$(psql_c -c "SELECT concat_ws(' ', p.total::int, p.monto_pagado::int, (SELECT COALESCE(sum(monto), 0)::int FROM pagos WHERE cliente_id = p.cliente_id AND pedido_id IS NULL), c.saldo_cuenta::int, (SELECT estado FROM transferencias_verificacion WHERE id = $(fx "t$2"))) FROM pedidos p JOIN clientes c ON c.id = p.cliente_id WHERE p.id = $(fx "b$2")")
  if [ "$r" = "$3" ] && ! grep -q "ERROR" "$TMP/a" "$TMP/b"; then echo "OK    $1"
  else echo "FALLA $1"; echo "        quedó «$r», se esperaba «$3»"; grep -h "ERROR" "$TMP/a" "$TMP/b" | sed 's/^/        /'; FALLAS=$((FALLAS + 1)); fi
}
marca() { echo "SELECT public.marcar_transferencia($(fx "t$1"), 'entro', NULL, NULL)"; }
no_entro() { echo "SELECT public.marcar_transferencia($(fx "t$1"), 'no_entro', 'cliente', NULL)"; }
deshace() { echo "SELECT public.deshacer_entro_transferencia($(fx "t$1"), 'CDE')"; }
devuelve() { echo "SELECT public.registrar_salvedad($(fx "b$1"), $(fx "l$1"), 1, 'cliente_rechaza')"; }
edita() { echo "SELECT public.actualizar_pedido_items($(fx "b$1"), '[{\"producto_id\": $PROD, \"cantidad\": 4, \"precio_unitario\": 1000}]'::jsonb, '$ADM')"; }

correr "$(marca 1)" "$(devuelve 1)"
queda "W1 «Entró» y, en el medio, la devolución: a favor" 1 "4000 4000 1000 -1000 entro"
correr "$(devuelve 2)" "$(marca 2)"
queda "W2 la devolución primero y, en el medio, «Entró»: a favor igual" 2 "4000 4000 1000 -1000 entro"
correr "$(deshace 3)" "$(devuelve 3)"
queda "W3 se deshace el «Entró» y entra la devolución: como una sin verificar" 3 "4000 4000 0 0 a_verificar"
correr "$(devuelve 4)" "$(deshace 4)"
queda "W4 la devolución primero y después se deshace: sigue a favor" 4 "4000 4000 1000 -1000 a_verificar"
correr "$(devuelve 5)" "$(devuelve 5)"
queda "W5 dos devoluciones a la vez: las dos a favor" 5 "3000 3000 2000 -2000 entro"
correr "$(marca 6)" "$(edita 6)"
queda "W6 «Entró» y, en el medio, se edita el pedido: a favor" 6 "4000 4000 1000 -1000 entro"
correr "$(no_entro 7)" "$(devuelve 7)"
queda "W7 «No entró, la debe el cliente» y la devolución: debe lo que se llevó" 7 "4000 0 0 4000 no_entro"
correr "$(devuelve 8)" "$(no_entro 8)"
queda "W8 al revés" 8 "4000 0 0 4000 no_entro"
correr "$(marca 9)" "SELECT public.actualizar_forma_pago_pago($(fx pz), 'transferencia')"
if grep -qE "ERROR: .*Entró" "$TMP/b"; then echo "OK    W9 «Entró» y, en el medio, se corrige una parte: se rechaza"
else echo "FALLA W9 «Entró» y, en el medio, se corrige una parte: se rechaza"; sed 's/^/        /' "$TMP/b"; FALLAS=$((FALLAS + 1)); fi

echo; [ "$FALLAS" -eq 0 ] && echo "✅ la devolución y la oficina a la vez: OK" || echo "❌ $FALLAS fallas"
exit "$FALLAS"
ADENTRO
