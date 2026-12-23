#!/usr/bin/env bash
# La misma compra guardada dos veces a la vez, con la misma clave del formulario (07-4). Dos sesiones psql reales
# contra una base DESCARTABLE de Docker. NUNCA contra prod.
#
#   CONTENEDOR=<contenedor> bash scripts/concurrencia/compra-clave-doble-toque.sh
#
# Escenarios (corren a la vez, cada uno con su producto; S1 guarda y espera antes del COMMIT, y S2 guarda en el medio):
#   C1 con factura y flete, la misma clave: queda UNA compra, un movimiento de stock, y S2 devuelve la de S1.
#   C2 sin factura y sin número, la misma clave: lo mismo.
#   C3 la misma clave, y S1 se deshace (ROLLBACK): entra la de S2, una sola.
#   C0 control: dos claves distintas son dos compras. Si no quedan dos, el guion no está probando nada.
# Si la base no tiene `p_clave`, las llamadas van sin clave, como las manda la app de antes: C1 y C2 dan dos compras
# (el bug) y C3 y C0 pasan.
# Sale con 1 si algún escenario no da lo esperado. Al final borra lo que creó.
set -u
C="${CONTENEDOR:?Falta CONTENEDOR (una base descartable de docker)}"
SLEEP="${SLEEP:-6}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
psqlc() { docker exec -i "$C" psql -U postgres -h localhost -d postgres -X -At -v ON_ERROR_STOP=1 "$@"; }

# Una fila: admin|sucursal|¿recibe la clave?|cuatro productos nuevos|proveedor|cinco claves
PREP=$(psqlc -q <<'SQL'
CREATE TEMP TABLE _p AS
WITH a AS (SELECT us.usuario_id, us.sucursal_id FROM usuario_sucursales us
             JOIN perfiles p ON p.id = us.usuario_id AND p.activo AND p.rol = 'admin'
             JOIN sucursales s ON s.id = us.sucursal_id AND s.activa ORDER BY us.sucursal_id, us.usuario_id LIMIT 1)
SELECT * FROM a;
WITH pr AS (INSERT INTO productos (nombre, precio, stock, porcentaje_iva, condicion_iva, sucursal_id)
            SELECT 'ZZ compra carrera ' || g || ' ' || gen_random_uuid(), 1000, 0, 21, 'gravado', _p.sucursal_id FROM _p, generate_series(1, 4) g
            RETURNING id),
     pv AS (INSERT INTO proveedores (nombre, sucursal_id) SELECT 'ZZ compra carrera ' || gen_random_uuid(), sucursal_id FROM _p RETURNING id)
SELECT concat_ws('|', _p.usuario_id, _p.sucursal_id,
         EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'registrar_compra_completa' AND 'p_clave' = ANY (proargnames)),
         (SELECT string_agg(id::text, '|' ORDER BY id) FROM pr), (SELECT id FROM pv),
         gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()) FROM _p;
SQL
)
IFS='|' read -r ADMIN SUC RECIBE P1 P2 P3 P0 PROV K1 K2 K3 K4 K5 <<< "$PREP"
[ -n "${K5:-}" ] || { echo "no se pudo preparar: $PREP"; exit 2; }
[ "$RECIBE" = t ] || echo "(la base no recibe p_clave: las llamadas van sin clave, como hoy)"

# $1 producto, $2 clave, $3 FC|ZZ
alta() {
  local clave="" cab items cargos="[]"
  [ "$RECIBE" = t ] && clave=", p_clave => '$2'::uuid"
  if [ "$3" = FC ]; then
    cab="p_proveedor_id => $PROV, p_proveedor_nombre => NULL, p_numero_factura => '0001-00009999', p_subtotal => 2000, p_iva => 483, p_total => 2783, p_letra_comprobante => 'A', p_bonificaciones => 300"
    items="[{\"producto_id\":$1,\"cantidad\":10,\"costo_unitario\":200,\"subtotal\":2000,\"bonificacion\":0,\"porcentaje_iva\":21,\"condicion_iva\":\"gravado\",\"impuestos_internos\":0}]"
    cargos='[{"concepto":"ZZ flete","monto":300,"condicion_iva":"gravado","en_factura":true,"prorratea_al_costo":true,"afecta_base_ii":false,"base_prorrateo":"unidades","pesos":{"0":10},"concepto_id":null,"medida_id":null}]'
  else
    cab="p_proveedor_id => NULL, p_proveedor_nombre => 'ZZ compra carrera a mano', p_numero_factura => NULL, p_subtotal => 500, p_iva => 0, p_total => 500, p_letra_comprobante => NULL, p_bonificaciones => 0"
    items="[{\"producto_id\":$1,\"cantidad\":10,\"costo_unitario\":50,\"subtotal\":500,\"bonificacion\":0,\"porcentaje_iva\":0,\"condicion_iva\":\"gravado\",\"impuestos_internos\":0}]"
  fi
  echo "public.registrar_compra_completa($cab, p_fecha_compra => public._tablero_hoy(), p_otros_impuestos => 0, p_forma_pago => 'efectivo', p_notas => NULL, p_usuario_id => '$ADMIN'::uuid, p_items => '$items'::jsonb, p_tipo_factura => '$3', p_impuestos_internos => 0, p_percepcion_iva => 0, p_percepcion_iibb => 0, p_no_gravado => 0, p_cargos => '$cargos'::jsonb, p_ii_declarado => '{}'::jsonb$clave)"
}

# $1 S1|S2, $2 la llamada, $3 segundos antes de cerrar, $4 COMMIT|ROLLBACK
sesion() {
  psqlc -q <<SQL
BEGIN;
SELECT set_config('request.jwt.claims', json_build_object('sub', '$ADMIN', 'role', 'authenticated')::text, true) IS NULL,
       set_config('request.headers', json_build_object('x-sucursal-id', '$SUC')::text, true) IS NULL;
SET LOCAL ROLE authenticated;
SELECT '$1 empieza ' || clock_timestamp();
SELECT '$1 responde ' || CASE WHEN (r->>'success')::boolean THEN 'compra ' || (r->>'compra_id') ELSE 'rechazo: ' || (r->>'error') END FROM (SELECT $2 AS r) x;
SELECT pg_sleep($3);
SELECT '$1 cierra ' || clock_timestamp();
$4;
SQL
}

# $1 nombre, $2 producto, $3 clave de S1, $4 clave de S2, $5 FC|ZZ, $6 cómo cierra S1, $7 compras esperadas
escenario() {
  local n mov st s2e s1c r1 r2 v
  sesion S1 "$(alta "$2" "$3" "$5")" "$SLEEP" "$6" > "$TMP/$1-1" 2>&1 &
  sleep 2
  sesion S2 "$(alta "$2" "$4" "$5")" 0 COMMIT > "$TMP/$1-2" 2>&1
  wait
  IFS='|' read -r n mov st <<< "$(psqlc -c "SELECT (SELECT count(DISTINCT compra_id) FROM compra_items WHERE producto_id = $2),
      (SELECT count(*) FROM stock_historico WHERE producto_id = $2 AND origen = 'compra'), (SELECT stock FROM productos WHERE id = $2)")"
  s2e=$(sed -n 's/^S2 empieza //p' "$TMP/$1-2"); s1c=$(sed -n 's/^S1 cierra //p' "$TMP/$1-1")
  r1=$(sed -n 's/^S1 responde //p' "$TMP/$1-1"); r2=$(sed -n 's/^S2 responde //p' "$TMP/$1-2")
  if [ -z "$s2e" ] || [ -z "$s1c" ] || [[ ! "$s2e" < "$s1c" ]]; then v="NO SE CRUZARON: subí SLEEP"
  elif [ "$n" != "$7" ] || [ "$mov" != "$7" ] || [ "$st" != $((10 * $7)) ]; then v="FALLA"
  elif [ "$7" = 1 ] && [ "$6" = COMMIT ] && [ "$r1" != "$r2" ]; then v="FALLA (S2 no devolvió la compra de S1)"
  else v="PASA"; fi
  echo "$v $1 · se esperaban $7: compras $n, movimientos de stock $mov, stock $st · S1: ${r1:-sin respuesta} ($6) · S2: ${r2:-sin respuesta}" > "$TMP/$1.r"
  grep -h ERROR "$TMP/$1-1" "$TMP/$1-2" >> "$TMP/$1.r"
}

escenario C1-con-factura "$P1" "$K1" "$K1" FC COMMIT 1 &
escenario C2-sin-factura-ni-numero "$P2" "$K2" "$K2" ZZ COMMIT 1 &
escenario C3-la-primera-se-deshace "$P3" "$K3" "$K3" FC ROLLBACK 1 &
escenario C0-control-dos-claves "$P0" "$K4" "$K5" ZZ COMMIT 2 &
wait
cat "$TMP"/*.r

PS="$P1, $P2, $P3, $P0"
psqlc -q <<SQL || echo "AVISO: no se pudo borrar lo que creó el guion"
SET session_replication_role = replica;
CREATE TEMP TABLE _c AS SELECT DISTINCT compra_id FROM compra_items WHERE producto_id IN ($PS);
DELETE FROM altas_por_clave WHERE clave IN ('$K1', '$K2', '$K3', '$K4', '$K5');
DELETE FROM compra_cargo_repartos WHERE compra_id IN (SELECT compra_id FROM _c);
DELETE FROM compra_cargos WHERE compra_id IN (SELECT compra_id FROM _c);
DELETE FROM compra_items WHERE compra_id IN (SELECT compra_id FROM _c);
DELETE FROM compras WHERE id IN (SELECT compra_id FROM _c);
DELETE FROM producto_lotes WHERE producto_id IN ($PS);
DELETE FROM stock_historico WHERE producto_id IN ($PS);
DELETE FROM productos WHERE id IN ($PS);
DELETE FROM proveedores WHERE id = $PROV;
SQL

if [ "$(cat "$TMP"/*.r | grep -c '^PASA ')" -ne 4 ]; then echo "FALLÓ: con la misma clave tiene que quedar una sola compra"; exit 1; fi
echo "OK: con la misma clave queda una sola compra; con dos claves, dos"
