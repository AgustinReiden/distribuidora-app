#!/usr/bin/env bash
# El cobro en el reparto (#1699, cobrar_en_reparto) en dos sesiones a la vez. Dos sesiones psql reales contra una
# base DESCARTABLE de Docker con la migración 570_ola3_cobro_reparto. NUNCA contra prod.
#
#   CONTENEDOR=<contenedor> bash scripts/concurrencia/r1699-cobro-reparto.sh
#
# El guion crea un chofer T, un admin AD, un producto y un cliente por escenario, en la sucursal 1. S1 empieza, hace
# lo suyo y espera SLEEP segundos antes del COMMIT; S2 empieza 2 segundos después.
#   P1 la misma boleta: S1 cobra $ 1.000 de B ($ 1.000); S2 cobra $ 1.000 de B con otra clave. S2 espera la boleta
#      y, cuando S1 confirma, se rechaza («ya está paga»): B queda con $ 1.000 cobrados.
#   P2 lo de más paga otra boleta: S1 cobra $ 1.500 de B1 ($ 1.000; los $ 500 que sobran pagan B2 por FIFO); S2
#      cobra $ 500 de B2. S2 espera (el cobro toma todas las boletas abiertas del cliente) y se rechaza.
#   P3 (B6) una boleta de otro cliente: S1 tiene tomada (FOR UPDATE) una boleta X de otro cliente; S2 cobra B y X
#      con el cliente de B, con lock_timeout de 2 s. Se rechaza en el acto («no es de este cliente»): no espera a X.
#   P4 (B4) contra un alta: el cliente tiene $ 300 a favor y B ($ 1.000). S1 (AD) da de alta una boleta de
#      $ 1.000, que absorbe el saldo a favor; S2 (T) cobra $ 1.200 de B (sobran $ 200). Ninguna se traba con la otra
#      (sin 40P01), nada queda cobrado de más y CC-A cierra para el cliente.
#   P5 (B4) contra una cancelación: B1 ($ 1.000) está paga en efectivo y B2 ($ 1.000) debe. S1 (AD) cancela B1: su
#      cobro queda a favor y paga B2 por FIFO; S2 (T) cobra $ 1.000 de B2. Sin 40P01, nada cobrado de más, CC-A cierra.
#   P7 (L4) contra una nota de crédito: B ($ 1.000, 10 × $ 100) entregada hoy por T. S1 (AD) emite una NC de 3
#      unidades ($ 300) sobre B; S2 (T) cobra $ 1.000 de B. Sin 40P01, nada cobrado de más y CC-A cierra.
#   P8 (L4) contra registrar_pagos_pedido: S1 (AD) cobra $ 1.000 de B por la ficha; S2 (T) cobra $ 1.000 de B
#      en el reparto. S2 espera y se rechaza («ya está paga»): B queda con $ 1.000.
#   P6 la pre-toma de las boletas no elegidas (P2 cruzado): S1 cobra $ 1.500 de B1 (sobran $ 500 para B2) y S2
#      $ 1.500 de B2 (sobran $ 500 para B1), con una pausa de 3 s metida después de la pre-toma. Las dos toman
#      B1 y B2 juntas, por id: la segunda espera, no hay 40P01 y nada queda cobrado de más.
#   P9 (#1750) «No entró · la debe el cliente» con un redondeo de más contra un cobro: B1 ($ 3.571, de T2) se cobró
#      con $ 2.000 por transferencia y $ 1.580 en efectivo (+9); después el cliente tiene B2 ($ 1.000, más vieja, de
#      T). S1 (AD) marca la transferencia «No entró · la debe el cliente»: los $ 9 pagan B2 por FIFO; S2 (T) cobra
#      $ 1.000 de B2. Con una pausa de 3 s después de las tomas de los dos. El «No entró» toma también las boletas
#      abiertas del cliente: S2 espera, no hay 40P01 y nada queda cobrado de más.
# Controles negativos (cada uno sobre una copia de cobrar_en_reparto_impl que se restituye enseguida):
#   P0  P1 SIN el FOR UPDATE de las boletas ni la toma de sus rutas: S2 ya no espera a mirar cuánto falta y B queda
#       cobrada dos veces.
#   P3-0 P3 SIN el filtro por cliente de la toma: S2 espera a X y cae por lock_timeout.
#   P6-0 P6 tomando SÓLO las boletas elegidas: S1 tiene B1 y quiere B2, S2 tiene B2 y quiere B1: 40P01.
#   P9-0 P9 con el «No entró» tomando sólo las boletas de la transferencia (copia de marcar_transferencia): S1 quiere
#       B2 para los $ 9 mientras S2 la tiene tomada y espera lo que tomó S1: 40P01.
# Si un control no da lo suyo, el guion no está probando nada. Sale con 1 si algún escenario no da lo esperado. Al
# final borra lo que creó.
set -u
C="${CONTENEDOR:?Falta CONTENEDOR (una base descartable de docker con la migración del cobro en el reparto)}"
SLEEP="${SLEEP:-6}"
TMP="${TMPDIR:-/tmp}"
psqlc() { docker exec -i "$C" psql -U postgres -h localhost -d postgres -X -q -At -v ON_ERROR_STOP=1 "$@"; }
# El reparto vive en _cobro_reparto_aplicar (chofer 1): cobrar_en_reparto_impl valida y la llama.
IMPL="public._cobro_reparto_aplicar(bigint,bigint,bigint[],jsonb,date,text,text,uuid,uuid,date,boolean,bigint)"

psqlc -c "SELECT to_regprocedure('public.cobrar_en_reparto(bigint,bigint[],jsonb,date,text,text,uuid,uuid)') IS NOT NULL" | grep -q t \
  || { echo "la base no tiene la migración del cobro en el reparto"; exit 2; }

T=$(psqlc -c "SELECT gen_random_uuid()")
T2=$(psqlc -c "SELECT gen_random_uuid()")
AD=$(psqlc -c "SELECT gen_random_uuid()")
psqlc >/dev/null <<SQL
INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
VALUES ('$T', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'r1699-t-$T@ensayo.invalid',
        '{"rol":"transportista","sucursal_id":1}', '{"nombre":"ZZ r1699 chofer"}', now(), now()),
       ('$AD', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'r1699-a-$AD@ensayo.invalid',
        '{"rol":"admin","sucursal_id":1}', '{"nombre":"ZZ r1699 admin"}', now(), now()),
       ('$T2', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'r1699-t2-$T2@ensayo.invalid',
        '{"rol":"transportista","sucursal_id":1}', '{"nombre":"ZZ r1699 chofer 2"}', now(), now());
INSERT INTO politicas_comerciales (sucursal_id, margen_redondeo_cobro) VALUES (1, 70)
ON CONFLICT (sucursal_id) DO NOTHING;
-- P4: el recorrido de hoy de T (cada boleta del guion va a él).
INSERT INTO recorridos (transportista_id, fecha, estado, sucursal_id) VALUES ('$T', public._tablero_hoy(), 'en_curso', 1);
-- P9: el de T2 (la boleta cobrada con la transferencia va en otro recorrido que la que cobra T).
INSERT INTO recorridos (transportista_id, fecha, estado, sucursal_id) VALUES ('$T2', public._tablero_hoy(), 'en_curso', 1);
SQL
PROD=$(psqlc -c "INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id)
                 VALUES ('ZZ r1699 prod ' || gen_random_uuid(), 100, 100000, 60, 1) RETURNING id")

cliente() {
  local id
  id=$(psqlc -c "INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id)
                 VALUES ('ZZ r1699 $1', 'ZZ r1699 $1', 'Calle r1699', 1) RETURNING id")
  echo "$id"
}
# $1 cliente, $2 total, $3 días atrás: asignada a T y en su recorrido de hoy (la lleva hoy, P4).
boleta() {
  local id
  id=$(psqlc -c "INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                                 sucursal_id, transportista_id)
            VALUES ($1, public._tablero_hoy() - $3, 'asignado', $2, 0, 'pendiente', 'app', '$AD', '$AD', 1, '$T') RETURNING id")
  psqlc -c "INSERT INTO recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id)
            SELECT id, $id, 1, 1 FROM recorridos WHERE transportista_id = '$T' AND fecha = public._tablero_hoy() LIMIT 1" >/dev/null
  echo "$id"
}
# $1 cliente, $2 boleta o NULL (a cuenta), $3 monto: un cobro en efectivo de T, como postgres.
pago() {
  psqlc -c "INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, sucursal_id, cobrado_por, a_cuenta)
            VALUES ($1, $2, $3, 'efectivo', public._tablero_hoy(), '$AD', 1, '$T', $2 IS NULL) RETURNING id" >/dev/null
}
# $1 cliente: una boleta de $ 1.000 (10 × $ 100) armada por el alta como AD, entregada hoy por T.
boleta_entregada() {
  psqlc <<SQL | tail -1
SELECT set_config('request.jwt.claims', json_build_object('sub', '$AD', 'role', 'authenticated')::text, false),
       set_config('request.jwt.claim.sub', '$AD', false),
       set_config('request.headers', json_build_object('x-sucursal-id', '1')::text, false),
       set_config('app.omitir_minimo_pedido', '1', false);
SELECT public.crear_pedido_completo($1, 1000, '$AD', '[{"producto_id": $PROD, "cantidad": 10, "precio_unitario": 100}]'::jsonb, 'ZZ r1699')->>'pedido_id' AS pid \gset
UPDATE pedidos SET estado = 'entregado', transportista_id = '$T', fecha_entrega = now() WHERE id = :pid RETURNING id;
SQL
}
cobro() {
  echo "public.cobrar_en_reparto($1, ARRAY[$2]::bigint[], '[{\"monto\": $3, \"forma_pago\": \"efectivo\"}]'::jsonb, public._tablero_hoy(), NULL, NULL, gen_random_uuid())->>'cobrado'"
}
# Lo que no tiene que pasar nunca: boletas del cliente cobradas de más, y CC-A abierto (1 si cierra).
invariantes() {
  echo "SELECT (SELECT count(*) FROM pedidos WHERE cliente_id = $1 AND monto_pagado > total + 0.005) || '/' ||
          (SELECT (abs(COALESCE(c.saldo_cuenta, 0) - (
                     COALESCE((SELECT sum(p.total - COALESCE(p.monto_pagado, 0)) FROM pedidos p
                                WHERE p.cliente_id = c.id AND p.estado NOT IN ('cancelado', 'anulado')), 0)
                     - COALESCE((SELECT sum(pg.monto) FROM pagos pg WHERE pg.cliente_id = c.id AND pg.pedido_id IS NULL), 0)))
                   <= 0.01)::int
             FROM clientes c WHERE c.id = $1)"
}

# $1 S1|S2, $2 la llamada (SQL), $3 segundos de espera antes del COMMIT, $4 quién (uuid), $5 preámbulo (SQL)
sesion() {
  printf "BEGIN;
SELECT set_config('request.jwt.claims', json_build_object('sub', '%s', 'role', 'authenticated')::text, true),
       set_config('request.jwt.claim.sub', '%s', true),
       set_config('request.headers', json_build_object('x-sucursal-id', '1')::text, true),
       set_config('app.omitir_minimo_pedido', '1', true);
SET LOCAL ROLE authenticated;
%s
SELECT '%s empieza ' || clock_timestamp();
SELECT '%s dio ' || (%s);
SELECT pg_sleep(%s);
SELECT '%s confirma ' || clock_timestamp();
COMMIT;
" "$4" "$4" "$5" "$1" "$1" "$2" "$3" "$1" | psqlc
}

FALLAS=0
# $1 nombre, $2 llamada de S1, $3 llamada de S2, $4 consulta del veredicto, $5 lo que se espera,
# $6 quién es S1 (default T), $7 preámbulo de S2
escenario() {
  ( sesion S1 "$2" "$SLEEP" "${6:-$T}" "" > "$TMP/r1699-$1-s1.out" 2>&1 ) &
  sleep 2
  sesion S2 "$3" 0 "$T" "${7:-}" > "$TMP/r1699-$1-s2.out" 2>&1
  wait
  local n s2e s1c v
  n=$(psqlc -c "$4")
  s2e=$(sed -n 's/^S2 empieza //p' "$TMP/r1699-$1-s2.out")
  s1c=$(sed -n 's/^S1 confirma //p' "$TMP/r1699-$1-s1.out")
  echo "== $1"
  grep -h -E "^S[12] |ERROR|deadlock" "$TMP/r1699-$1-s1.out" "$TMP/r1699-$1-s2.out" | sed 's/^/   /'
  if [ -z "$s2e" ] || [ -z "$s1c" ] || [[ ! "$s2e" < "$s1c" ]]; then
    # Un control que espera un 40P01 puede terminar con S1 abortada: no hay «confirma», pero sí se cruzaron.
    if [ "${8:-}" = "puede-abortar" ] && grep -q "deadlock" "$TMP/r1699-$1-s1.out" "$TMP/r1699-$1-s2.out"; then
      v="OK: $n (con 40P01)"
    else
      v="NO SE CRUZARON (S2 empezó $s2e, S1 confirmó $s1c): subí SLEEP"
    fi
  elif [ "$n" = "$5" ]; then
    v="OK: $n"
  else
    v="FALLA: dio $n y se esperaba $5"
  fi
  echo "   $v"
  case "$v" in OK*) ;; *) FALLAS=$((FALLAS + 1)) ;; esac
}
falla() { echo "   FALLA: $1"; FALLAS=$((FALLAS + 1)); }
hay() { grep -q "$2" "$TMP/r1699-$1-s1.out" "$TMP/r1699-$1-s2.out"; }

DEF=$(psqlc -c "SELECT pg_get_functiondef('$IMPL'::regprocedure)")
# $1, $2 … pares (ancla, reemplazo): arma una copia de _cobro_reparto_aplicar con cada ancla cambiada (cada una tiene
# que aparecer una vez).
mutar() {
  local sql="DO \$m\$ DECLARE v text := pg_get_functiondef('$IMPL'::regprocedure); BEGIN "
  while [ $# -ge 2 ]; do
    sql+="IF (length(v) - length(replace(v, $1, ''))) / length($1) <> 1 THEN RAISE EXCEPTION 'ancla: %', $1; END IF;
          v := replace(v, $1, $2); "
    shift 2
  done
  sql+="EXECUTE v; END \$m\$"
  psqlc -c "$sql" >/dev/null || { falla "no se pudo armar la copia de _cobro_reparto_aplicar"; return 1; }
}
restituir() {
  printf '%s
' "$DEF" | psqlc >/dev/null || falla "NO SE RESTITUYÓ _cobro_reparto_aplicar"
  [ "$(psqlc -c "SELECT position('FOR UPDATE);' in prosrc) > 0 AND position('AND cliente_id = p_cliente_id' in prosrc) > 0
                         AND position('OR (COALESCE(estado' in prosrc) > 0 AND position('pg_sleep' in prosrc) = 0
                    FROM pg_proc WHERE oid = '$IMPL'::regprocedure")" = "t" ]     || falla "_cobro_reparto_aplicar no quedó como estaba"
}
TOMA_FOR_UPDATE="E'ORDER BY id\n       FOR UPDATE);'"
TOMA_CLIENTE="E'AND cliente_id = p_cliente_id\n       AND (id = ANY (v_ids)'"
TOMA_ABIERTAS="E'            OR (COALESCE(estado, '''') NOT IN (''cancelado'', ''anulado'')\n                AND total > COALESCE(monto_pagado, 0)))'"
PAUSA_ANCLA="E'  PERFORM public._credito_bloquea_rutas_y_creditos(v_tomadas, p_cliente_id, v_sucursal_id, NULL);'"
PAUSA_CON="E'  PERFORM public._credito_bloquea_rutas_y_creditos(v_tomadas, p_cliente_id, v_sucursal_id, NULL);\n  PERFORM pg_sleep(3);'"

# P1 · la misma boleta.
CL=$(cliente P1); B=$(boleta "$CL" 1000 0)
escenario P1-misma-boleta "$(cobro "$CL" "$B" 1000)" "$(cobro "$CL" "$B" 1000)" \
  "SELECT monto_pagado || '/' || (SELECT count(*) FROM pagos WHERE cliente_id = $CL) FROM pedidos WHERE id = $B" "1000.00/1"
hay P1-misma-boleta "ya está paga" || falla "en P1 S2 tenía que rechazarse porque B ya está paga"

# P2 · lo de más de S1 paga B2 por FIFO mientras S2 cobra B2.
CL=$(cliente P2); B2=$(boleta "$CL" 500 1); B1=$(boleta "$CL" 1000 0)
escenario P2-fifo-y-cobro "$(cobro "$CL" "$B1" 1500)" "$(cobro "$CL" "$B2" 500)" \
  "SELECT (SELECT monto_pagado FROM pedidos WHERE id = $B2) || '/' ||
          COALESCE((SELECT sum(monto) FROM pagos WHERE cliente_id = $CL AND pedido_id IS NULL), 0) || '/' ||
          (SELECT count(*) FROM pedidos WHERE cliente_id = $CL AND monto_pagado > total)" "500.00/0/0"

# P0 · control: sin el FOR UPDATE de las boletas, B se cobra dos veces.
# (Sin la toma de las rutas tampoco: con las boletas en el recorrido de T, la ruta tomada ya serializa.)
if mutar "$TOMA_FOR_UPDATE" "'ORDER BY id);'" "$PAUSA_ANCLA" "''"; then
  CL=$(cliente P0); B=$(boleta "$CL" 1000 0)
  escenario P0-control-sin-lock "$(cobro "$CL" "$B" 1000)" "$(cobro "$CL" "$B" 1000)" \
    "SELECT monto_pagado FROM pedidos WHERE id = $B" "2000.00"
  restituir
fi

# P3 · B6: una boleta de otro cliente no se toma. S1 (como postgres) tiene X tomada.
p3() {
  local cl b otro x
  cl=$(cliente "$1"); b=$(boleta "$cl" 1000 0); otro=$(cliente "$1-otro"); x=$(boleta "$otro" 1000 0)
  ( printf "BEGIN;\nSELECT 'S1 empieza ' || clock_timestamp();\nSELECT 'S1 dio ' || id FROM pedidos WHERE id = %s FOR UPDATE;\nSELECT pg_sleep(%s);\nSELECT 'S1 confirma ' || clock_timestamp();\nCOMMIT;\n" "$x" "$SLEEP" \
      | psqlc > "$TMP/r1699-$1-s1.out" 2>&1 ) &
  sleep 2
  sesion S2 "public.cobrar_en_reparto($cl, ARRAY[$b, $x]::bigint[], '[{\"monto\": 2000, \"forma_pago\": \"efectivo\"}]'::jsonb, public._tablero_hoy())->>'cobrado'" 0 "$T" \
    "SET LOCAL lock_timeout = '2s';" > "$TMP/r1699-$1-s2.out" 2>&1
  wait
  echo "== $1"
  grep -h -E "^S[12] |ERROR" "$TMP/r1699-$1-s1.out" "$TMP/r1699-$1-s2.out" | sed 's/^/   /'
}
p3 P3-boleta-de-otro-cliente
if hay P3-boleta-de-otro-cliente "no es de este cliente"; then echo "   OK: se rechazó sin esperar a la boleta ajena"
else falla "en P3 S2 tenía que rechazarse en el acto por la boleta de otro cliente"; fi
# P3-0 · control: sin el filtro por cliente, S2 espera a X y cae por lock_timeout.
if mutar "$TOMA_CLIENTE" "E'AND (id = ANY (v_ids)'" "$TOMA_ABIERTAS" "E'            OR (cliente_id = p_cliente_id AND COALESCE(estado, '''') NOT IN (''cancelado'', ''anulado'')\n                AND total > COALESCE(monto_pagado, 0)))'"; then
  p3 P3-0-control-sin-filtro
  if hay P3-0-control-sin-filtro "lock timeout"; then echo "   OK: sin el filtro, esperó a la boleta ajena (lock_timeout)"
  else falla "en P3-0 S2 tenía que caer por lock_timeout"; fi
  restituir
fi

# P4 · B4: el cobro contra un alta del mismo cliente que absorbe saldo a favor.
CL=$(cliente P4); B=$(boleta "$CL" 1000 1); pago "$CL" NULL 300
ALTA="public.crear_pedido_completo($CL, 1000, '$AD', '[{\"producto_id\": $PROD, \"cantidad\": 10, \"precio_unitario\": 100}]'::jsonb, 'ZZ r1699')->>'success'"
escenario P4-alta-y-cobro "$ALTA" "$(cobro "$CL" "$B" 1200)" "$(invariantes "$CL")" "0/1" "$AD"
hay P4-alta-y-cobro "deadlock" && falla "en P4 hubo 40P01"
grep -q "^S1 dio true" "$TMP/r1699-P4-alta-y-cobro-s1.out" || falla "en P4 el alta no entró"
grep -q "^S2 dio 1200" "$TMP/r1699-P4-alta-y-cobro-s2.out" || falla "en P4 el cobro no entró"

# P5 · B4: el cobro contra la cancelación de otra boleta del cliente.
CL=$(cliente P5); B1=$(boleta "$CL" 1000 1); B2=$(boleta "$CL" 1000 0); pago "$CL" "$B1" 1000
CANCELA="public.cancelar_pedido_con_stock($B1, 'ZZ r1699 ensayo', '$AD')->>'success'"
escenario P5-cancelacion-y-cobro "$CANCELA" "$(cobro "$CL" "$B2" 1000)" "$(invariantes "$CL")" "0/1" "$AD"
hay P5-cancelacion-y-cobro "deadlock" && falla "en P5 hubo 40P01"
grep -q "^S1 dio true" "$TMP/r1699-P5-cancelacion-y-cobro-s1.out" || falla "en P5 la cancelación no entró"

# P7 · L4: el cobro contra una nota de crédito de la misma boleta.
CL=$(cliente P7); B=$(boleta_entregada "$CL")
NC="public.crear_nota_credito_venta($B, $CL, jsonb_build_array(jsonb_build_object('pedido_item_id', (SELECT min(id) FROM pedido_items WHERE pedido_id = $B), 'cantidad', 3)), 'otro', 'ZZ r1699', gen_random_uuid())->>'success'"
escenario P7-nota-de-credito-y-cobro "$NC" "$(cobro "$CL" "$B" 1000)" "$(invariantes "$CL")" "0/1" "$AD"
hay P7-nota-de-credito-y-cobro "deadlock" && falla "en P7 hubo 40P01"
grep -q "^S1 dio true" "$TMP/r1699-P7-nota-de-credito-y-cobro-s1.out" || falla "en P7 la nota de crédito no entró"

# P8 · L4: el cobro en el reparto contra el cobro de la oficina de la misma boleta.
CL=$(cliente P8); B=$(boleta "$CL" 1000 0)
OFICINA="public.registrar_pagos_pedido($B, '[{\"monto\": 1000, \"forma_pago\": \"efectivo\"}]'::jsonb, public._tablero_hoy())->>'success'"
escenario P8-oficina-y-reparto "$OFICINA" "$(cobro "$CL" "$B" 1000)"   "SELECT monto_pagado || '/' || ($(invariantes "$CL")) FROM pedidos WHERE id = $B" "1000.00/0/1" "$AD"
hay P8-oficina-y-reparto "ya está paga" || falla "en P8 S2 tenía que rechazarse porque B ya está paga"

# P6 · la pre-toma de las no elegidas, cruzada, con una pausa después de la pre-toma.
if mutar "$PAUSA_ANCLA" "$PAUSA_CON"; then
  CL=$(cliente P6); B1=$(boleta "$CL" 1000 1); B2=$(boleta "$CL" 1000 0)
  escenario P6-cruzado "$(cobro "$CL" "$B1" 1500)" "$(cobro "$CL" "$B2" 1500)" "$(invariantes "$CL")" "0/1"
  hay P6-cruzado "deadlock" && falla "en P6 hubo 40P01: la pre-toma no tomó las dos boletas"
  restituir
fi
# P6-0 · control: tomando sólo las elegidas, S1 tiene B1 y quiere B2, S2 tiene B2 y quiere B1.
if mutar "$PAUSA_ANCLA" "$PAUSA_CON" "$TOMA_ABIERTAS" "E'            )'"; then
  CL=$(cliente P6-0); B1=$(boleta "$CL" 1000 1); B2=$(boleta "$CL" 1000 0)
  escenario P6-0-control-sin-pretoma "$(cobro "$CL" "$B1" 1500)" "$(cobro "$CL" "$B2" 1500)" "$(invariantes "$CL")" "0/1" "$T" "" puede-abortar
  if hay P6-0-control-sin-pretoma "deadlock"; then echo "   OK: sin la pre-toma de las no elegidas, 40P01"
  else falla "en P6-0 tenía que haber un 40P01 (el control no muerde)"; fi
  restituir
fi

# P9 · #1750: «No entró · la debe el cliente» con un redondeo de más contra un cobro del mismo cliente.
MARCAR="public.marcar_transferencia(bigint,text,text,text)"
DEF_MARCAR=$(psqlc -c "SELECT pg_get_functiondef('$MARCAR'::regprocedure)")
# $1 la función, $2 … pares (ancla, reemplazo), como mutar.
mutar_f() {
  local f="$1"; shift
  local sql="DO \$m\$ DECLARE v text := pg_get_functiondef('$f'::regprocedure); BEGIN "
  while [ $# -ge 2 ]; do
    sql+="IF (length(v) - length(replace(v, $1, ''))) / length($1) <> 1 THEN RAISE EXCEPTION 'ancla: %', $1; END IF;
          v := replace(v, $1, $2); "
    shift 2
  done
  sql+="EXECUTE v; END \$m\$"
  psqlc -c "$sql" >/dev/null || { falla "no se pudo armar la copia de $f"; return 1; }
}
restituir_marcar() {
  printf '%s\n' "$DEF_MARCAR" | psqlc >/dev/null || falla "NO SE RESTITUYÓ marcar_transferencia"
  [ "$(psqlc -c "SELECT position('pg_sleep' in prosrc) = 0 AND position('OR (v_red_mas AND' in prosrc) > 0
                    FROM pg_proc WHERE oid = '$MARCAR'::regprocedure")" = "t" ] || falla "marcar_transferencia no quedó como estaba"
}
MARCAR_TOMA="E'      PERFORM public._credito_bloquea_rutas_y_creditos(v_tomadas, v_t.cliente_id, v_sucursal_id, NULL);'"
MARCAR_TOMA_PAUSA="E'      PERFORM public._credito_bloquea_rutas_y_creditos(v_tomadas, v_t.cliente_id, v_sucursal_id, NULL);\n      PERFORM pg_sleep(3);'"
# $1 nombre del cliente: B1 de T2 cobrada por T2 ($ 2.000 transferencia + $ 1.580 efectivo, +9) y B2 ($ 1.000, más
# vieja, de T). Deja CL, B2 y TV (la transferencia a verificar).
p9_datos() {
  CL=$(cliente "$1")
  B1=$(psqlc -c "INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por,
                                      sucursal_id, transportista_id)
                 VALUES ($CL, public._tablero_hoy(), 'asignado', 3571, 0, 'pendiente', 'app', '$AD', '$AD', 1, '$T2') RETURNING id")
  psqlc -c "INSERT INTO recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id)
            SELECT id, $B1, 1, 1 FROM recorridos WHERE transportista_id = '$T2' AND fecha = public._tablero_hoy() LIMIT 1" >/dev/null
  psqlc >/dev/null <<SQL
SELECT set_config('request.jwt.claims', json_build_object('sub', '$T2', 'role', 'authenticated')::text, false),
       set_config('request.jwt.claim.sub', '$T2', false),
       set_config('request.headers', json_build_object('x-sucursal-id', '1')::text, false);
SET ROLE authenticated;
SELECT public.cobrar_en_reparto($CL, ARRAY[$B1]::bigint[], '[{"monto": 2000, "forma_pago": "transferencia"}, {"monto": 1580, "forma_pago": "efectivo"}]'::jsonb, public._tablero_hoy(), NULL, NULL, gen_random_uuid());
SQL
  B2=$(boleta "$CL" 1000 1)
  TV=$(psqlc -c "SELECT tp.transferencia_id FROM transferencia_pagos tp JOIN pagos p ON p.id = tp.pago_id WHERE p.pedido_id = $B1 LIMIT 1")
}
if mutar_f "$MARCAR" "$MARCAR_TOMA" "$MARCAR_TOMA_PAUSA" && mutar "$PAUSA_ANCLA" "$PAUSA_CON"; then
  p9_datos P9
  escenario P9-no-entro-y-cobro "public.marcar_transferencia($TV, 'no_entro', 'cliente', 'ZZ r1699')->>'decision'" \
    "$(cobro "$CL" "$B2" 1000)" "$(invariantes "$CL")" "0/1" "$AD"
  hay P9-no-entro-y-cobro "deadlock" && falla "en P9 hubo 40P01"
  grep -q "^S1 dio cliente" "$TMP/r1699-P9-no-entro-y-cobro-s1.out" || falla "en P9 el «No entró» no entró"
  # P9-0 · control: el «No entró» sin tomar las boletas abiertas del cliente.
  if mutar_f "$MARCAR" "E'          OR (v_red_mas AND pd.cliente_id'" "E'          OR (false AND pd.cliente_id'"; then
    p9_datos P9-0
    escenario P9-0-control-sin-pretoma "public.marcar_transferencia($TV, 'no_entro', 'cliente', 'ZZ r1699')->>'decision'" \
      "$(cobro "$CL" "$B2" 1000)" "$(invariantes "$CL")" "0/1" "$AD" "" puede-abortar
    if hay P9-0-control-sin-pretoma "deadlock"; then echo "   OK: sin tomar las boletas abiertas del cliente, 40P01"
    else falla "en P9-0 tenía que haber un 40P01 (el control no muerde)"; fi
  fi
  restituir_marcar
  restituir
fi

# Los clientes se buscan por el nombre: `cliente` corre en una subshell (CL=$(cliente …)) y no puede anotarlos.
psqlc <<SQL || falla "no se pudo borrar lo que creó el guion"
SET session_replication_role = replica;
CREATE TEMP TABLE zz_r1699 AS SELECT id FROM clientes WHERE razon_social LIKE 'ZZ r1699 %';
DELETE FROM nota_credito_venta_items WHERE nota_credito_id IN (SELECT id FROM notas_credito_venta WHERE cliente_id IN (SELECT id FROM zz_r1699));
DELETE FROM nota_credito_venta_metas WHERE nota_credito_id IN (SELECT id FROM notas_credito_venta WHERE cliente_id IN (SELECT id FROM zz_r1699));
DELETE FROM pagos WHERE cliente_id IN (SELECT id FROM zz_r1699);
DELETE FROM transferencia_pagos WHERE transferencia_id IN (SELECT id FROM transferencias_verificacion WHERE cliente_id IN (SELECT id FROM zz_r1699));
DELETE FROM transferencias_verificacion WHERE cliente_id IN (SELECT id FROM zz_r1699);
DELETE FROM notas_credito_venta WHERE cliente_id IN (SELECT id FROM zz_r1699);
DELETE FROM pedido_items WHERE pedido_id IN (SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM zz_r1699));
DELETE FROM recorrido_pedidos WHERE pedido_id IN (SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM zz_r1699));
DELETE FROM pedido_historial WHERE pedido_id IN (SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM zz_r1699));
DELETE FROM pedido_cancelacion_foto WHERE pedido_id IN (SELECT id FROM pedidos WHERE cliente_id IN (SELECT id FROM zz_r1699));
DELETE FROM recorridos WHERE transportista_id IN ('$T', '$T2');
DELETE FROM stock_historico WHERE producto_id = $PROD;
DELETE FROM pedidos WHERE cliente_id IN (SELECT id FROM zz_r1699);
DELETE FROM clientes WHERE id IN (SELECT id FROM zz_r1699);
DELETE FROM productos WHERE id = $PROD;
DELETE FROM pagos_solicitudes WHERE usuario_id IN ('$T', '$T2', '$AD');
-- La auditoría de lo que tocó el guion (si quedara, apuntaría a perfiles borrados).
-- #1802: audit_logs es inmutable; la limpieza la borra con los triggers apagados sólo en esta sentencia.
SET session_replication_role = replica;
DELETE FROM audit_logs WHERE usuario_id IN ('$T', '$T2', '$AD');
SET session_replication_role = origin;
DELETE FROM usuario_sucursales WHERE usuario_id IN ('$T', '$T2', '$AD');
DELETE FROM perfiles WHERE id IN ('$T', '$T2', '$AD');
DELETE FROM auth.users WHERE id IN ('$T', '$T2', '$AD');
SQL

if [ "$FALLAS" -gt 0 ]; then echo "FALLAN $FALLAS escenario(s)"; exit 1; fi
echo "OK: los cobros a la vez no cobran de más ni se traban; los cuatro controles muerden"
