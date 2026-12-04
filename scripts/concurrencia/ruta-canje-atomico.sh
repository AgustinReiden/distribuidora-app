#!/usr/bin/env bash
# La ruta y el canje desde la ruta en una sola operación (#1677, migración NNN_ruta_canje_atomico). Dos
# sesiones psql reales contra una base DESCARTABLE de Docker. NUNCA contra prod.
#
#   CONTENEDOR=<contenedor> bash scripts/concurrencia/ruta-canje-atomico.sh
#
# Rondas:
#   1 · El doble toque de «Completar cambio»: S1 completa el canje K (completar_cambio_de_parada) y espera
#       antes del COMMIT; S2 completa lo mismo. S2 espera el pedido y, cuando S1 confirma, devuelve el mismo
#       cambio sin mover el stock otra vez. Queda UN cambio, el stock entregado baja 2 (no 4) y K entregado.
#   2 · Dos armados a la vez sobre los mismos pedidos con los choferes en el orden contrario: S1 arma
#       A [P1] y C [P2], S2 arma C [P2] y A [P1], cada uno con aplicar_ordenes_rutas. Toman todos los
#       pedidos por id antes de tocar nada, así que S2 espera a S1 y las dos pasan, sin 40P01.
#   2c · Control negativo de la 2: lo mismo con dos aplicar_orden_ruta en la misma transacción (lo que
#       haría juntar las llamadas sin tomar antes todo) y una pausa entre las dos: 40P01. Prueba que el
#       cruce existe y que la ronda 2 no pasa de casualidad.
#   3 · El doble toque de la comanda desde Gestión de rutas con la MISMA clave: una sola comanda.
# Sin la migración la 1, la 2 y la 3 fallan (las funciones o p_clave no existen). Al final borra lo que
# creó. Sale con 1 si una ronda no da lo esperado o si las sesiones no se cruzaron.
set -u
C="${CONTENEDOR:?Falta CONTENEDOR (una base descartable de docker)}"
SLEEP="${SLEEP:-6}"
TMP="${TMPDIR:-/tmp}"
export MSYS_NO_PATHCONV=1
psqlc() { docker exec -i "$C" psql -U postgres -h localhost -d postgres -X -At -v ON_ERROR_STOP=1 "$@"; }

TAG="RCA $(date +%s%N | cut -c1-15)"
E=$(psqlc -c "SELECT gen_random_uuid()")
A=$(psqlc -c "SELECT gen_random_uuid()")
B=$(psqlc -c "SELECT gen_random_uuid()")
CH=$(psqlc -c "SELECT gen_random_uuid()")
CLAVE=$(psqlc -c "SELECT gen_random_uuid()")
HOY=$(psqlc -c "SELECT public._tablero_hoy()")

IDS=$(psqlc <<SQL
INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
SELECT u.id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'rca-' || u.id || '@ensayo.invalid',
       jsonb_build_object('rol', u.rol, 'sucursal_id', 1), jsonb_build_object('nombre', '$TAG ' || u.que), now(), now()
  FROM (VALUES ('$E', 'encargado', 'E'), ('$A', 'transportista', 'A'), ('$B', 'transportista', 'B'),
               ('$CH', 'transportista', 'C')) AS u(id, rol, que);
WITH c AS (INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
           VALUES ('$TAG', '$TAG', 'Calle RCA', 1) RETURNING id),
     d AS (INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
           VALUES ('$TAG devuelto', 100, 1000, 60, 1) RETURNING id),
     e AS (INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
           VALUES ('$TAG entregado', 100, 1000, 60, 1) RETURNING id)
SELECT c.id || ' ' || d.id || ' ' || e.id FROM c, d, e;
SQL
) || { echo "no se pudieron crear los datos"; exit 2; }
read -r CLI DEV ENT <<<"$(echo "$IDS" | tail -1)"

# Un SQL como $1 (uuid), parado en la sucursal 1.
como() {
  printf "SELECT set_config('request.jwt.claims', json_build_object('sub', '%s', 'role', 'authenticated')::text, true),
       set_config('request.jwt.claim.sub', '%s', true),
       set_config('request.headers', json_build_object('x-sucursal-id', '1')::text, true);
SET LOCAL ROLE authenticated;
" "$1" "$1"
}
comanda_sql() {  # $1 observaciones, $2 clave ('' = sin clave)
  local clave_arg=""
  [ -n "$2" ] && clave_arg=", p_clave => '$2'::uuid"
  echo "public.crear_pedido_cambio_en_ruta(p_cliente_id => $CLI, p_producto_devuelto_id => $DEV, p_cantidad_devuelta => 2,
          p_producto_entregado_id => $ENT, p_cantidad_entregada => 2, p_observaciones => '$1', p_motivo => 'erroneo'$clave_arg)"
}
una() {  # $1 chofer, $2 pedido
  echo "jsonb_build_object('transportista_id', '$1', 'pedidos', jsonb_build_array(jsonb_build_object('pedido_id', $2, 'orden_entrega', 1)))"
}
cruce() {  # $1 salida de S1, $2 salida de S2: 1 si S2 empezó antes de que S1 confirmara
  local s2e s1c
  s2e=$(sed -n 's/^S2 empieza //p' "$2"); s1c=$(sed -n 's/^S1 confirma //p' "$1")
  if [ -n "$s2e" ] && [ -n "$s1c" ] && [[ "$s2e" < "$s1c" ]]; then echo 1; else echo 0; fi
}
mostrar() { grep -h -E "^S[12] |ERROR|deadlock" "$@" | sed 's/^/   /'; }

FALLA=0

# ------------------------------------------------------------------------------------------- ronda 1 ---
echo "== ronda 1 · dos toques a la vez en «Completar cambio»"
K=$( { printf "BEGIN;\n"; como "$E"; echo "SELECT $(comanda_sql "$TAG K" "");"; echo "COMMIT;"; } | psqlc | tail -2 | head -1)
{ printf "BEGIN;\n"; como "$E"; echo "SELECT public.aplicar_orden_ruta('$B'::uuid, jsonb_build_array(jsonb_build_object('pedido_id', $K, 'orden_entrega', 1)), NULL, NULL, NULL, '$HOY'::date);"; echo "COMMIT;"; } | psqlc >/dev/null
completar() {  # $1 S1|S2, $2 segundos antes del COMMIT
  { printf "BEGIN;\n"; como "$B"
    echo "SELECT '$1 empieza ' || clock_timestamp();"
    echo "SELECT '$1 cambio ' || public.completar_cambio_de_parada(p_pedido_id => $K, p_fecha => '$HOY'::date);"
    echo "SELECT pg_sleep($2);"
    echo "SELECT '$1 confirma ' || clock_timestamp();"
    echo "COMMIT;"; } | psqlc
}
( completar S1 "$SLEEP" > "$TMP/rca-r1-s1.out" 2>&1 ) &
sleep 2
completar S2 0 > "$TMP/rca-r1-s2.out" 2>&1
wait
mostrar "$TMP/rca-r1-s1.out" "$TMP/rca-r1-s2.out"
X1=$(sed -n 's/^S1 cambio //p' "$TMP/rca-r1-s1.out"); X2=$(sed -n 's/^S2 cambio //p' "$TMP/rca-r1-s2.out")
N=$(psqlc -c "SELECT count(*) FROM cambios_productos WHERE cliente_id = $CLI")
ST=$(psqlc -c "SELECT stock FROM productos WHERE id = $ENT")
ES=$(psqlc -c "SELECT estado FROM pedidos WHERE id = $K")
if [ "$(cruce "$TMP/rca-r1-s1.out" "$TMP/rca-r1-s2.out")" != "1" ]; then
  echo "   NO SE CRUZARON: subí SLEEP"; FALLA=1
elif [ "$N" = "1" ] && [ "$ST" = "998" ] && [ "$ES" = "entregado" ] && [ -n "$X1" ] && [ "$X1" = "$X2" ]; then
  echo "   OK: S2 esperó a S1 y devolvió su cambio (#$X1); queda 1 cambio, el stock entregado en $ST y K $ES"
else
  echo "   FALLA: $N cambio(s) (ids '$X1' y '$X2'), stock entregado $ST, K $ES (se esperaba 1, 998 y entregado)"; FALLA=1
fi

# ------------------------------------------------------------------------------------------- ronda 2 ---
nuevo_pedido() {
  psqlc -c "INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id)
            VALUES ($CLI, '$HOY', 'pendiente', 1000, 0, 'pendiente', 'app', '$E', '$E', 1) RETURNING id" | head -1
}
P1=$(nuevo_pedido); P2=$(nuevo_pedido)
armado() {  # $1 S1|S2, $2 primera ruta, $3 segunda ruta, $4 segundos antes del COMMIT
  { printf "BEGIN;\n"; como "$E"
    echo "SELECT '$1 empieza ' || clock_timestamp();"
    echo "SELECT '$1 armado ' || public.aplicar_ordenes_rutas(jsonb_build_array($2, $3), '$HOY'::date, NULL)::text;"
    echo "SELECT pg_sleep($4);"
    echo "SELECT '$1 confirma ' || clock_timestamp();"
    echo "COMMIT;"; } | psqlc
}
echo "== ronda 2 · dos armados a la vez con los choferes en el orden contrario"
( armado S1 "$(una "$A" "$P1")" "$(una "$CH" "$P2")" "$SLEEP" > "$TMP/rca-r2-s1.out" 2>&1 ) &
sleep 2
armado S2 "$(una "$CH" "$P2")" "$(una "$A" "$P1")" 0 > "$TMP/rca-r2-s2.out" 2>&1
wait
mostrar "$TMP/rca-r2-s1.out" "$TMP/rca-r2-s2.out"
OK1=$(grep -c "^S1 armado " "$TMP/rca-r2-s1.out"); OK2=$(grep -c "^S2 armado " "$TMP/rca-r2-s2.out")
TP=$(psqlc -c "SELECT string_agg(estado || ':' || (transportista_id = CASE id WHEN $P1 THEN '$A'::uuid ELSE '$CH'::uuid END)::text, ',' ORDER BY id) FROM pedidos WHERE id IN ($P1, $P2)")
if [ "$(cruce "$TMP/rca-r2-s1.out" "$TMP/rca-r2-s2.out")" != "1" ]; then
  echo "   NO SE CRUZARON: subí SLEEP"; FALLA=1
elif [ "$OK1" = "1" ] && [ "$OK2" = "1" ] && [ "$TP" = "asignado:true,asignado:true" ] \
     && ! grep -q "deadlock" "$TMP/rca-r2-s1.out" "$TMP/rca-r2-s2.out"; then
  echo "   OK: S2 esperó a S1 y las dos guardaron, sin 40P01 ($TP)"
else
  echo "   FALLA: S1 $OK1, S2 $OK2, pedidos $TP (se esperaban las dos y asignado:true,asignado:true)"; FALLA=1
fi

# ------------------------------------------------------------------------------------------ ronda 2c ---
P3=$(nuevo_pedido); P4=$(nuevo_pedido)
dos_llamadas() {  # $1 S1|S2, $2 chofer 1, $3 pedido 1, $4 chofer 2, $5 pedido 2, $6 pausa entre las dos
  { printf "BEGIN;\n"; como "$E"
    echo "SELECT '$1 empieza ' || clock_timestamp();"
    echo "SELECT public.aplicar_orden_ruta('$2'::uuid, jsonb_build_array(jsonb_build_object('pedido_id', $3, 'orden_entrega', 1)), NULL, NULL, NULL, '$HOY'::date);"
    echo "SELECT pg_sleep($6);"
    echo "SELECT public.aplicar_orden_ruta('$4'::uuid, jsonb_build_array(jsonb_build_object('pedido_id', $5, 'orden_entrega', 1)), NULL, NULL, NULL, '$HOY'::date);"
    echo "SELECT '$1 confirma ' || clock_timestamp();"
    echo "COMMIT;"; } | psqlc
}
echo "== ronda 2c · control negativo: dos aplicar_orden_ruta en una transacción, sin tomar antes todo"
( dos_llamadas S1 "$A" "$P3" "$CH" "$P4" "$SLEEP" > "$TMP/rca-r2c-s1.out" 2>&1 ) &
sleep 2
dos_llamadas S2 "$CH" "$P4" "$A" "$P3" 0 > "$TMP/rca-r2c-s2.out" 2>&1
wait
mostrar "$TMP/rca-r2c-s1.out" "$TMP/rca-r2c-s2.out"
if grep -q "deadlock" "$TMP/rca-r2c-s1.out" "$TMP/rca-r2c-s2.out"; then
  echo "   OK (control): sin tomar antes todos los pedidos, el orden contrario da 40P01"
else
  echo "   FALLA el control: no hubo 40P01, así que la ronda 2 no prueba el orden de los bloqueos"; FALLA=1
fi

# ------------------------------------------------------------------------------------------- ronda 3 ---
comanda() {  # $1 S1|S2, $2 segundos antes del COMMIT
  { printf "BEGIN;\n"; como "$E"
    echo "SELECT '$1 empieza ' || clock_timestamp();"
    echo "SELECT '$1 comanda ' || $(comanda_sql "$TAG r3" "$CLAVE");"
    echo "SELECT pg_sleep($2);"
    echo "SELECT '$1 confirma ' || clock_timestamp();"
    echo "COMMIT;"; } | psqlc
}
echo "== ronda 3 · dos toques a la vez en la comanda de canje con la misma clave"
( comanda S1 "$SLEEP" > "$TMP/rca-r3-s1.out" 2>&1 ) &
sleep 2
comanda S2 0 > "$TMP/rca-r3-s2.out" 2>&1
wait
mostrar "$TMP/rca-r3-s1.out" "$TMP/rca-r3-s2.out"
Y1=$(sed -n 's/^S1 comanda //p' "$TMP/rca-r3-s1.out"); Y2=$(sed -n 's/^S2 comanda //p' "$TMP/rca-r3-s2.out")
N=$(psqlc -c "SELECT count(*) FROM recorrido_cambios WHERE observaciones = '$TAG r3'")
if [ "$(cruce "$TMP/rca-r3-s1.out" "$TMP/rca-r3-s2.out")" != "1" ]; then
  echo "   NO SE CRUZARON: subí SLEEP"; FALLA=1
elif [ "$N" = "1" ] && [ -n "$Y1" ] && [ "$Y1" = "$Y2" ]; then
  echo "   OK: S2 esperó a S1 y devolvió su comanda (#$Y1)"
else
  echo "   FALLA: $N comanda(s) (ids '$Y1' y '$Y2'), se esperaba 1"; FALLA=1
fi

# ------------------------------------------------------------------------------------------- limpieza ---
psqlc >/dev/null <<SQL
SET session_replication_role = replica;
DELETE FROM audit_logs WHERE (tabla = 'productos' AND registro_id IN ('$DEV', '$ENT')) OR (tabla = 'clientes' AND registro_id = '$CLI')
                          OR (tabla = 'pedidos' AND registro_id IN (SELECT id::text FROM pedidos WHERE cliente_id = $CLI));
DELETE FROM recorrido_pedidos WHERE recorrido_id IN (SELECT id FROM recorridos WHERE transportista_id IN ('$A', '$B', '$CH'));
DELETE FROM pedido_historial WHERE pedido_id IN (SELECT id FROM pedidos WHERE cliente_id = $CLI);
DELETE FROM recorridos WHERE transportista_id IN ('$A', '$B', '$CH');
DELETE FROM recorrido_cambios WHERE cliente_id = $CLI;
DELETE FROM cambios_productos WHERE cliente_id = $CLI;
DELETE FROM pedidos WHERE cliente_id = $CLI;
DELETE FROM stock_historico WHERE producto_id IN ($DEV, $ENT);
DELETE FROM mermas_stock WHERE producto_id IN ($DEV, $ENT);
DELETE FROM altas_por_clave WHERE usuario_id = '$E';
DELETE FROM productos WHERE id IN ($DEV, $ENT);
DELETE FROM clientes WHERE id = $CLI;
DELETE FROM usuario_sucursales WHERE usuario_id IN ('$E', '$A', '$B', '$CH');
DELETE FROM perfil_roles WHERE usuario_id IN ('$E', '$A', '$B', '$CH');
DELETE FROM perfiles WHERE id IN ('$E', '$A', '$B', '$CH');
DELETE FROM auth.users WHERE id IN ('$E', '$A', '$B', '$CH');
SQL
exit $FALLA
