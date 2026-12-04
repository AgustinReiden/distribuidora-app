#!/usr/bin/env bash
# El cambio de comprobante de una boleta entregada contra el cierre de la rendición de su chofer, en dos
# sesiones a la vez (#1744, parte de #1690). Dos sesiones psql reales contra una base DESCARTABLE de Docker
# con la migración NNN_ola3_rendicion_cambio_comprobante. NUNCA contra prod.
#
#   CONTENEDOR=<contenedor> bash scripts/concurrencia/r1744-comprobante-y-cierre.sh
#
# Lo que la rendición congela al cerrarse (rendiciones_control.total_entregado_confirmado, que toma su trigger
# de _rendicion_entregas) tiene que ser lo que queda vivo después de los dos COMMIT. Cada escenario arma su
# propia sucursal (la guarda de caja del vale blanco es de toda la sucursal: un cierre de otro escenario, o de
# otra corrida, la cerraría), con un admin, un chofer y dos boletas ZZ de $ 1.000 entregadas hoy, de un cliente
# habilitado para vale blanco; el escenario cambia una.
#   E1 el cierre primero: S1 cierra la rendición de hoy del chofer (confirmar_rendicion) y espera antes del
#      COMMIT; S2 (el admin) pasa la boleta a vale blanco. Con el arreglo S2 da 40001 («volvé a intentar») y la
#      foto ($ 2.000) es lo vivo. Sin él, S2 entra (la guarda de caja no ve el cierre sin COMMIT): la foto dice
#      $ 2.000 y lo vivo $ 1.000.
#   E2 el cambio primero: S1 pasa la boleta a vale blanco y espera antes del COMMIT; S2 cierra. Con el arreglo
#      S2 espera el COMMIT de S1 y congela $ 1.000. Sin él, no espera y congela la boleta como estaba ($ 2.000).
# Control negativo: scripts/concurrencia/controles-negativos-r1744.sql saca la toma; con eso los dos tienen que
# dar FALLA (si no, el guion no está probando nada).
# Sale con 1 si algún escenario no da lo esperado. Al final borra lo que creó (si la base lo deja).
set -u
C="${CONTENEDOR:?Falta CONTENEDOR (una base descartable de docker con la migración de #1744)}"
SLEEP="${SLEEP:-6}"
TMP="${TMPDIR:-/tmp}"
psqlc() { docker exec -i "$C" psql -U postgres -h localhost -d postgres -X -At -v ON_ERROR_STOP=1 "$@"; }

TAG="R1744 $(date +%s)"
# Una sucursal nueva con su política, un admin y un chofer de ella, un cliente habilitado para vale blanco, un
# producto y dos boletas ZZ de $ 1.000 entregadas hoy por el chofer (la segunda no se toca: sin ella, pasar la
# primera a vale blanco deja la rendición sin nada que rendir). Imprime «sucursal admin chofer boleta».
datos() {
  psqlc <<SQL | tail -1
DO \$d\$
DECLARE
  v_suc bigint; v_ad uuid := gen_random_uuid(); v_t uuid := gen_random_uuid();
  v_cli bigint; v_prod bigint; v_p bigint; v_p2 bigint;
BEGIN
  INSERT INTO sucursales (nombre, activa) VALUES ('$TAG $1', true) RETURNING id INTO v_suc;
  INSERT INTO politicas_comerciales (sucursal_id) SELECT v_suc
   WHERE NOT EXISTS (SELECT 1 FROM politicas_comerciales WHERE sucursal_id = v_suc);
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'r1744-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', v_suc), jsonb_build_object('nombre', '$TAG ' || u.que), now(), now()
    FROM (VALUES (v_ad, 'admin', 'AD'), (v_t, 'transportista', 'T')) AS u(id, rol, que);
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id, tipo_factura_default)
  VALUES ('$TAG', '$TAG', 'Calle R1744', v_suc, 'VB') RETURNING id INTO v_cli;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id) VALUES ('$TAG producto', 100, 1000, 60, v_suc)
  RETURNING id INTO v_prod;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id)
  VALUES (v_cli, public._tablero_hoy(), 'asignado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, v_suc, v_t) RETURNING id INTO v_p;
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id)
  VALUES (v_cli, public._tablero_hoy(), 'asignado', 1000, 0, 'pendiente', 'app', v_ad, v_ad, v_suc, v_t) RETURNING id INTO v_p2;
  INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, sucursal_id)
  VALUES (v_p, v_prod, 10, 100, 1000, v_suc), (v_p2, v_prod, 10, 100, 1000, v_suc);
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id IN (v_p, v_p2);
  PERFORM set_config('r1744.datos', concat_ws(' ', v_suc, v_ad, v_t, v_p), false);
END
\$d\$;
SELECT current_setting('r1744.datos');
SQL
}

# $1 S1|S2, $2 la llamada (SQL), $3 segundos de espera antes del COMMIT (con SUC y ADMIN del escenario)
sesion() {
  printf "BEGIN;
SELECT set_config('request.jwt.claims', json_build_object('sub', '%s', 'role', 'authenticated')::text, true),
       set_config('request.headers', json_build_object('x-sucursal-id', '%s')::text, true);
SET LOCAL ROLE authenticated;
SELECT '%s empieza ' || clock_timestamp();
SELECT '%s resultado ' || (%s)::text;
SELECT pg_sleep(%s);
SELECT '%s confirma ' || clock_timestamp();
COMMIT;
" "$ADMIN" "$SUC" "$1" "$1" "$2" "$3" "$1" | psqlc
}
cierre() { echo "public.confirmar_rendicion(public._tablero_hoy(), '$T'::uuid, 'confirmada', '{\"vistos\": [], \"efectivo_contado\": 0}'::jsonb, 'ensayo r1744')"; }
cambio() { echo "public.cambiar_tipo_factura_pedido($P, 'VB', '$ADMIN'::uuid)"; }
foto() { psqlc -c "SELECT COALESCE((SELECT COALESCE(total_entregado_confirmado, 0)::numeric(14,2)::text FROM rendiciones_control
                     WHERE transportista_id = '$T' AND sucursal_id = $SUC AND fecha = public._tablero_hoy() AND estado = 'confirmada'), 'sin cierre')"; }
vivo() { psqlc -c "SELECT COALESCE(sum(tot_entregado), 0)::numeric(14,2)::text FROM public._rendicion_entregas($SUC, public._tablero_hoy(), public._tablero_hoy())
                    WHERE t_id = '$T'"; }

FALLAS=0
SUCS=()
# $1 nombre, $2 quién va primero (cierre | cambio), $3 qué tiene que pasarle a S2 (40001 | espera)
escenario() {
  local d
  d=$(datos "$1")
  read -r SUC ADMIN T P <<<"$d"
  if [ -z "${P:-}" ]; then echo "== $1"; echo "   FALLA: no se armaron los datos: $d"; FALLAS=$((FALLAS + 1)); return; fi
  SUCS+=("$SUC")
  local l1 l2
  if [ "$2" = cierre ]; then l1=$(cierre); l2=$(cambio); else l1=$(cambio); l2=$(cierre); fi
  ( sesion S1 "$l1" "$SLEEP" > "$TMP/r1744-$1-s1.out" 2>&1 ) &
  sleep 2
  sesion S2 "$l2" 0 > "$TMP/r1744-$1-s2.out" 2>&1
  wait
  local s2e s2c s1c f v r
  s2e=$(sed -n 's/^S2 empieza //p' "$TMP/r1744-$1-s2.out")
  s2c=$(sed -n 's/^S2 confirma //p' "$TMP/r1744-$1-s2.out")
  s1c=$(sed -n 's/^S1 confirma //p' "$TMP/r1744-$1-s1.out")
  f=$(foto); v=$(vivo)
  echo "== $1"
  grep -h -E "^S[12] |ERROR|deadlock" "$TMP/r1744-$1-s1.out" "$TMP/r1744-$1-s2.out" | sed 's/^/   /'
  if [ -z "$s2e" ] || [ -z "$s1c" ] || [[ ! "$s2e" < "$s1c" ]]; then
    r="NO SE CRUZARON (S2 empezó $s2e, S1 confirmó $s1c): subí SLEEP"
  elif grep -q '"success": false' "$TMP/r1744-$1-s1.out" "$TMP/r1744-$1-s2.out"; then
    r="NO PRUEBA NADA: una de las dos se rechazó por otra cosa"
  elif [ -z "$v" ] || [ "$f" != "$v" ]; then
    r="FALLA: la rendición congeló $f y lo vivo es $v"
  elif [ "$3" = "40001" ] && ! grep -q "ERROR:  La rendición del .* se está controlando o editando" "$TMP/r1744-$1-s2.out"; then
    r="FALLA: S2 tenía que dar 40001 (volvé a intentar)"
  elif [ "$3" = "espera" ] && { [ -z "$s2c" ] || [[ "$s2c" < "$s1c" ]]; }; then
    r="FALLA: S2 tenía que esperar el COMMIT de S1 (S2 confirmó $s2c, S1 $s1c)"
  else
    r="OK: la rendición congeló $f, lo vivo"
  fi
  echo "   $r"
  case "$r" in OK*) ;; *) FALLAS=$((FALLAS + 1)) ;; esac
}

escenario E1-cierre-primero cierre 40001
escenario E2-cambio-primero cambio espera

if [ "${#SUCS[@]}" -gt 0 ]; then
  IDS=$(IFS=,; echo "${SUCS[*]}")
  psqlc >/dev/null 2>&1 <<SQL
SET session_replication_role = replica;
DELETE FROM rendiciones_control WHERE sucursal_id IN ($IDS);
DELETE FROM pedido_items WHERE sucursal_id IN ($IDS);
DELETE FROM pedidos WHERE sucursal_id IN ($IDS);
DELETE FROM productos WHERE sucursal_id IN ($IDS);
DELETE FROM clientes WHERE sucursal_id IN ($IDS);
SQL
fi

if [ "$FALLAS" -gt 0 ]; then echo "FALLAN $FALLAS escenario(s)"; exit 1; fi
echo "OK: el cambio de comprobante y el cierre de la rendición no se cruzan (40001 o espera), y la foto es lo vivo"
