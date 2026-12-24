#!/usr/bin/env bash
# La planilla del control de stock que se aplica justo cuando se está guardando otra cosa del mismo producto.
# Dos sesiones psql reales contra una base DESCARTABLE de Docker. NUNCA contra prod.
#
#   CONTENEDOR=<contenedor> bash scripts/concurrencia/conteo-y-venta.sh
#
# Cada escenario arranca con 100 fardos, 40 vendidos y pendientes (stock 60, la planilla dice 100) y se cuentan 97.
# S1 guarda y espera antes de cerrar; S2 aplica la planilla en el medio, así que espera al producto. Lo vendido se lee
# DESPUÉS de tomar los productos: leído antes, la venta que terminó mientras se esperaba no se ve y pide recontar.
#   V1 S1 vende 20 y cierra: se descuentan los 3 que faltan, queda en 37.
#   V2 S1 vende 20 y se deshace (ROLLBACK): queda en 57.
#   V3 S1 cancela el pedido de 40 y cierra: vuelve al stock y siguen faltando 3, queda en 97.
#   V4 S1 carga una rotura de 5 y cierra: es mercadería que se movió, se rechaza con 'se_movio' y queda en 55.
# Sale con 1 si algún escenario no da lo esperado. Al final borra lo que creó.
set -u
C="${CONTENEDOR:?Falta CONTENEDOR (una base descartable de docker)}"
SLEEP="${SLEEP:-6}"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
OBS="ZZ conteo carrera $$-$RANDOM"
psqlc() { docker exec -i "$C" psql -U postgres -h localhost -d postgres -X -At -v ON_ERROR_STOP=1 "$@"; }

# Una fila: admin|sucursal|cliente|cuatro productos
PREP=$(psqlc -q <<'SQL'
CREATE TEMP TABLE _p AS
SELECT us.usuario_id, us.sucursal_id FROM usuario_sucursales us
  JOIN perfiles p ON p.id = us.usuario_id AND p.activo AND p.rol = 'admin'
  JOIN sucursales s ON s.id = us.sucursal_id AND s.activa ORDER BY us.sucursal_id, us.usuario_id LIMIT 1;
WITH c AS (INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
           SELECT 'ZZ conteo carrera ' || gen_random_uuid(), 'ZZ conteo carrera', 'Calle 1', sucursal_id FROM _p RETURNING id),
     pr AS (INSERT INTO productos (nombre, codigo, precio, stock, costo_promedio, sucursal_id)
            SELECT 'ZZ conteo carrera ' || g, 'ZZCC-' || gen_random_uuid(), 1500, 100, 1000, _p.sucursal_id FROM _p, generate_series(1, 4) g RETURNING id)
SELECT concat_ws('|', _p.usuario_id, _p.sucursal_id, (SELECT id FROM c), (SELECT string_agg(id::text, '|' ORDER BY id) FROM pr)) FROM _p;
SQL
)
IFS='|' read -r ADMIN SUC CLI P1 P2 P3 P4 <<< "$PREP"
[ -n "${P4:-}" ] || { echo "no se pudo preparar: $PREP"; exit 2; }

# $1 S1|S2, $2 la llamada (jsonb), $3 segundos antes de cerrar, $4 COMMIT|ROLLBACK
sesion() {
  psqlc -q <<SQL
BEGIN;
SELECT set_config('request.jwt.claims', json_build_object('sub', '$ADMIN', 'role', 'authenticated')::text, true) IS NULL,
       set_config('request.headers', json_build_object('x-sucursal-id', '$SUC')::text, true) IS NULL;
SET LOCAL ROLE authenticated;
SELECT '$1 empieza ' || clock_timestamp();
SELECT '$1 responde ' || ($2)::text;
SELECT pg_sleep($3);
SELECT '$1 cierra ' || clock_timestamp();
$4;
SQL
}
venta() { echo "public.crear_pedido_completo($CLI, $(($2 * 1500)), '$ADMIN'::uuid, '[{\"producto_id\":$1,\"cantidad\":$2,\"precio_unitario\":1500}]'::jsonb, 'ensayo conteo')"; }

# $1 nombre, $2 producto, $3 lo que hace S1 (PED es el pedido de 40), $4 cómo cierra S1, $5 stock esperado, $6 aplicado|se_movio
escenario() {
  local ped s1 st r1 r2 s2e s1c dio v
  ped=$(sesion S0 "$(venta "$2" 40)" 0 COMMIT 2>&1 | sed -n 's/^S0 responde .*"pedido_id": *\([0-9]*\).*/\1/p')
  sesion S1 "${3//PED/$ped}" "$SLEEP" "$4" > "$TMP/$1-1" 2>&1 &
  sleep 2
  sesion S2 "public.aplicar_control_stock('[{\"producto_id\":\"$2\",\"stock_real\":97,\"stock_planilla\":60,\"tiene_que_haber\":100}]'::jsonb, '$OBS', gen_random_uuid())" 0 COMMIT > "$TMP/$1-2" 2>&1
  wait
  st=$(psqlc -c "SELECT stock FROM productos WHERE id = $2")
  s2e=$(sed -n 's/^S2 empieza //p' "$TMP/$1-2"); s1c=$(sed -n 's/^S1 cierra //p' "$TMP/$1-1")
  r1=$(sed -n 's/^S1 responde //p' "$TMP/$1-1"); r2=$(sed -n 's/^S2 responde //p' "$TMP/$1-2")
  dio=nada; [[ "$r2" == *'"total_items": 1'* ]] && dio=aplicado; [[ "$r2" == *'"motivo": "se_movio"'* ]] && dio=se_movio
  if [ -z "$ped" ] || [[ "$r1" == *'"success": false'* ]] || [ -z "$r1" ]; then v="NO SE ARMÓ"
  elif [ -z "$s2e" ] || [ -z "$s1c" ] || [[ ! "$s2e" < "$s1c" ]]; then v="NO SE CRUZARON: subí SLEEP"
  elif [ "$st" = "$5" ] && [ "$dio" = "$6" ]; then v="PASA"; else v="FALLA"; fi
  echo "$v $1 · se esperaba stock $5 ($6): stock $st ($dio)" > "$TMP/$1.r"
  [ "$v" = PASA ] || echo "   S1: ${r1:-sin respuesta} · S2: ${r2:-sin respuesta}" >> "$TMP/$1.r"
  grep -h ERROR "$TMP/$1-1" "$TMP/$1-2" >> "$TMP/$1.r"
}

escenario V1-venta "$P1" "$(venta "$P1" 20)" COMMIT 37 aplicado &
escenario V2-venta-que-se-deshace "$P2" "$(venta "$P2" 20)" ROLLBACK 57 aplicado &
escenario V3-cancelacion "$P3" "public.cancelar_pedido_con_stock(PED, 'ensayo', '$ADMIN'::uuid)" COMMIT 97 aplicado &
escenario V4-rotura "$P4" "public.registrar_merma_manual($P4, 5, 'rotura', 'ensayo', $SUC)" COMMIT 55 se_movio &
wait
cat "$TMP"/*.r

PS="$P1, $P2, $P3, $P4"
psqlc -q <<SQL || echo "AVISO: no se pudo borrar lo que creó el guion"
SET session_replication_role = replica;
CREATE TEMP TABLE _x AS SELECT id FROM pedidos WHERE cliente_id = $CLI;
DELETE FROM control_stock_sesiones WHERE observaciones = '$OBS';
DELETE FROM mermas_stock WHERE producto_id IN ($PS);
DELETE FROM pedido_historial WHERE pedido_id IN (SELECT id FROM _x);
DELETE FROM pedido_items WHERE pedido_id IN (SELECT id FROM _x);
DELETE FROM pedidos WHERE id IN (SELECT id FROM _x);
DELETE FROM producto_lotes WHERE producto_id IN ($PS);
DELETE FROM stock_historico WHERE producto_id IN ($PS);
DELETE FROM productos WHERE id IN ($PS);
DELETE FROM clientes WHERE id = $CLI;
SQL

if [ "$(cat "$TMP"/*.r | grep -c '^PASA ')" -ne 4 ]; then echo "FALLÓ: el conteo no se midió contra lo que quedó al terminar la otra operación"; exit 1; fi
echo "OK: lo vendido se lee con los productos tomados"
