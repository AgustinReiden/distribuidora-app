#!/usr/bin/env bash
# El servidor de la pantalla del chofer (migraciones chofer 1 a 6): dos personas a la vez, en dos sesiones psql reales contra
# una base DESCARTABLE de Docker. NUNCA contra prod: confirma lo que escribe y no lo borra.
#
#   CONTENEDOR=<contenedor> [DB=postgres] [SLEEP=8] bash scripts/concurrencia/chofer-cruces.sh [X1a X1b …]
#
# S1 hace lo suyo y se queda SLEEP segundos antes de confirmar; S2 entra en el medio. Después se mira cómo quedó todo. Cada
# cruce arma su sucursal, con su gente y sus boletas de $ 1.000 (10 fardos a $ 100). Corren de a cuatro. Si la PC está
# cargada y no llegan a cruzarse, lo dice y se repite con más SLEEP. Sale con 1 si alguno no da lo esperado.
#   X1 el mismo cobro desde el teléfono y desde la oficina · X2 el mismo envío dos veces · X3 anular un cobro y cerrar la caja
#   X4 dos administradores con el mismo cobro para revisar · X5 la misma parada desde dos teléfonos · X6 una parada y el cierre
#   X7 aceptar una corrección que el chofer está cambiando · X8 cancelar el pedido · X9 pasarlo a otro chofer
#   X10 una venta que usa el saldo a favor de un cobro que se anula · X11 dos choferes con lo viejo del mismo cliente
#   X12 un cobro de la oficina y el cierre · X13 un fardo rechazado y una cancelación de la misma hoja (tres sesiones)
#   X14 dar por resuelta una que no entró mientras el teléfono la manda de nuevo · X15 y mientras el teléfono avisa
set -u
C="${CONTENEDOR:?Falta CONTENEDOR (una base descartable con las migraciones)}"; SLEEP="${SLEEP:-8}"; T="$(mktemp -d)"
export MSYS_NO_PATHCONV=1
q() { docker exec -i "$C" psql -U postgres -h localhost -d "${DB:-postgres}" -X -At -v ON_ERROR_STOP=1 "$@" 2>&1; }
uid() { python -c 'import uuid;print(uuid.uuid4())'; }

# Arma la sucursal. Deja en $T/$1.env: SUC AD A2 EN CH C2 CLI PROD P (la boleta del chofer CH, en su ruta de hoy) y
# O (otra del mismo cliente, de $ 500, vieja y sin pagar, si $2 la pide) y Q (una entregada y cobrada por CH, $ 500).
datos() {
  q <<SQL | tail -1
CREATE FUNCTION pg_temp.bol(suc bigint, cli bigint, prod bigint, ad uuid, t uuid, cant int, dias int) RETURNS bigint LANGUAGE plpgsql AS \$b\$
DECLARE v bigint; r bigint;
BEGIN
  INSERT INTO pedidos (cliente_id, fecha, estado, total, monto_pagado, estado_pago, canal, usuario_id, creado_por, sucursal_id, transportista_id, fecha_entrega_programada)
  VALUES (cli, public._tablero_hoy() - dias, 'asignado', cant * 100, 0, 'pendiente', 'app', ad, ad, suc, t, public._tablero_hoy() - dias) RETURNING id INTO v;
  INSERT INTO pedido_items (pedido_id, producto_id, cantidad, precio_unitario, subtotal, sucursal_id) VALUES (v, prod, cant, 100, cant * 100, suc);
  SELECT id INTO r FROM recorridos WHERE sucursal_id = suc AND transportista_id = t AND fecha = public._tablero_hoy() - dias;
  IF r IS NULL THEN INSERT INTO recorridos (transportista_id, fecha, estado, sucursal_id) VALUES (t, public._tablero_hoy() - dias, 'en_curso', suc) RETURNING id INTO r; END IF;
  INSERT INTO recorrido_pedidos (recorrido_id, pedido_id, orden_entrega, sucursal_id) SELECT r, v, 1 + count(*), suc FROM recorrido_pedidos WHERE recorrido_id = r;
  RETURN v;
END \$b\$;
DO \$d\$
DECLARE suc bigint; ad uuid := gen_random_uuid(); a2 uuid := gen_random_uuid(); en uuid := gen_random_uuid(); ch uuid := gen_random_uuid(); c2 uuid := gen_random_uuid();
        cli bigint; cl2 bigint; prod bigint; p bigint; o bigint := 0; k bigint; p2 bigint;
BEGIN
  INSERT INTO sucursales (nombre, activa) VALUES ('ZZ cruce $1 $(date +%s%N)', true) RETURNING id INTO suc;
  INSERT INTO politicas_comerciales (sucursal_id, margen_redondeo_cobro) VALUES (suc, 70) ON CONFLICT (sucursal_id) DO UPDATE SET margen_redondeo_cobro = 70;
  INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  SELECT u.id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'cruce-' || u.id || '@ensayo.invalid',
         jsonb_build_object('rol', u.rol, 'sucursal_id', suc), jsonb_build_object('nombre', 'ZZ ' || u.rol), now(), now()
    FROM (VALUES (ad, 'admin'), (a2, 'admin'), (en, 'encargado'), (ch, 'transportista'), (c2, 'transportista')) u(id, rol);
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES ('ZZ cruce', 'ZZ cruce', 'Calle 1', suc) RETURNING id INTO cli;
  INSERT INTO clientes (razon_social, nombre_fantasia, direccion, sucursal_id) VALUES ('ZZ otro', 'ZZ otro', 'Calle 2', suc) RETURNING id INTO cl2;
  INSERT INTO productos (nombre, precio, stock, costo_promedio, sucursal_id) VALUES ('ZZ fardo', 100, 1000, 60, suc) RETURNING id INTO prod;
  p := pg_temp.bol(suc, cli, prod, ad, ch, 10, 0); p2 := pg_temp.bol(suc, cli, prod, ad, c2, 10, 0);
  IF '${2:-}' = 'con_vieja' THEN o := pg_temp.bol(suc, cli, prod, ad, c2, 5, 3); UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() - interval '3 days' WHERE id = o; END IF;
  k := pg_temp.bol(suc, cl2, prod, ad, ch, 5, 0);
  UPDATE pedidos SET estado = 'entregado', fecha_entrega = now() WHERE id = k;
  INSERT INTO pagos (cliente_id, pedido_id, monto, forma_pago, fecha, usuario_id, cobrado_por, sucursal_id) VALUES (cl2, k, 500, 'efectivo', public._tablero_hoy(), ch, ch, suc);
  PERFORM set_config('cruce.datos', format('SUC=%s AD=%s A2=%s EN=%s CH=%s C2=%s CLI=%s PROD=%s P=%s P2=%s O=%s', suc, ad, a2, en, ch, c2, cli, prod, p, p2, o), false);
END \$d\$;
SELECT current_setting('cruce.datos');
SQL
}
# $1 S1|S2|-, $2 quién (uuid), $3 una sentencia que devuelve un valor, $4 segundos antes de confirmar
sesion() {
  printf "BEGIN;
SELECT set_config('request.jwt.claims', json_build_object('sub', '%s', 'role', 'authenticated')::text, true), set_config('request.headers', json_build_object('x-sucursal-id', '%s')::text, true);
SET LOCAL ROLE authenticated;
SELECT '%s empieza ' || clock_timestamp();
%s;
SELECT pg_sleep(%s);
SELECT '%s confirma ' || clock_timestamp();
COMMIT;
" "$2" "$SUC" "$1" "$3" "$4" "$1" | q
}
# Lo que el teléfono tenía en pantalla del cliente antes de que nadie tocara nada (como lo da mi_reparto).
visto() { q -c "SELECT jsonb_build_object('boletas', (SELECT jsonb_agg(jsonb_build_object('pedido_id', o.id, 'total', o.total, 'renglones', (SELECT jsonb_agg(jsonb_build_object('id', i.id, 'cantidad', i.cantidad)) FROM pedido_items i WHERE i.pedido_id = o.id)))
    FROM pedidos o WHERE o.cliente_id = $CLI AND (o.id = $1 OR (o.estado <> 'cancelado' AND o.total > COALESCE(o.monto_pagado, 0)))), 'pagos', (SELECT COALESCE(jsonb_agg(id), '[]') FROM pagos WHERE cliente_id = $CLI))"; }
# Lo que manda el teléfono de $1 por la boleta $2: $3 en efectivo, con la clave $4 y las boletas $5; con $6=rechaza, un fardo menos.
terminar() {
  local menos='[]' hoja; hoja=$(q -c "SELECT max(recorrido_id) FROM recorrido_pedidos WHERE pedido_id = $2")
  [ "${6:-}" = rechaza ] && menos="[{\"pedido_item_id\":$(q -c "SELECT min(id) FROM pedido_items WHERE pedido_id = $2"),\"cantidad\":1,\"motivo\":\"rechazo\"}]"
  echo "SELECT public.terminar_parada(jsonb_build_object('pedido_id', $2, 'recorrido_id', $hoja, 'terminada_at', now(), 'resultado', 'entregado', 'no_entregado', '$menos'::jsonb,
    'cobro', '{\"tipo\":\"pago\",\"metodos\":[{\"forma_pago\":\"efectivo\",\"monto\":$3}],\"boletas\":[$5]}'::jsonb, 'visto', '$(visto "$2")'::jsonb), '$4'::uuid)"
}
oficina() { echo "SELECT public.registrar_pagos_pedido($P, '[{\"forma_pago\":\"efectivo\",\"monto\":$1}]'::jsonb, public._tablero_hoy(), NULL, NULL, '$(uid)'::uuid, '$CH'::uuid)"; }
cierre() { echo "SELECT public.confirmar_rendicion(public._tablero_hoy(), '$CH'::uuid, 'confirmada', '{\"vistos\":[],\"efectivo_contado\":$1,\"motivo_incompleta\":\"prueba: sin telefono\"}'::jsonb, 'cruce')"; }
anular() { echo "SELECT public.anular_cobro($1, 'prueba: mal cargado')"; }
cobro_id() { q -c "SELECT max(cobro_id) FROM pagos WHERE pedido_id = $1"; }
rpc() { sesion - "$1" "$2" 0 | grep -v '^BEGIN\|^SET\|^COMMIT\|^- \|^{"sub\|^$'; }
revisar_id() { rpc "$AD" "SELECT 'id=' || (public.vuelta_del_reparto_pendientes()->'cobros_para_revisar'->0->>'id')" | sed -n 's/^id=//p'; }
huella() { rpc "$AD" "SELECT 'h=' || (public.vuelta_del_reparto_pendientes()->'$1'->0->>'huella')" | sed -n 's/^h=//p'; }

# Cómo quedó: boleta/pagado · la otra · la vieja · cajas · a favor · la caja del chofer · cuántos para revisar.
quedo() {
  local r; r=$(rpc "$AD" "SELECT 'n=' || jsonb_array_length(public.vuelta_del_reparto_pendientes()->'cobros_para_revisar')" | sed -n 's/^n=//p')
  q -c "SELECT format('boleta %s pagada %s, otra %s, vieja %s, caja %s, caja2 %s, a favor %s, cobrado al cliente %s, cierre %s', (SELECT estado FROM pedidos WHERE id = $P), (SELECT trim_scale(monto_pagado) FROM pedidos WHERE id = $P),
      (SELECT trim_scale(monto_pagado) FROM pedidos WHERE id = $P2), COALESCE((SELECT trim_scale(monto_pagado)::text FROM pedidos WHERE id = $O), '-'), trim_scale(public._rendicion_efectivo_a_entregar($SUC, '$CH', public._tablero_hoy())),
      trim_scale(public._rendicion_efectivo_a_entregar($SUC, '$C2', public._tablero_hoy())), (SELECT trim_scale(COALESCE(sum(monto), 0)) FROM pagos WHERE cliente_id = $CLI AND pedido_id IS NULL), (SELECT trim_scale(COALESCE(sum(monto), 0)) FROM pagos WHERE cliente_id = $CLI),
      COALESCE((SELECT estado || ' con ' || trim_scale(efectivo_contado) FROM rendiciones_control WHERE sucursal_id = $SUC AND transportista_id = '$CH'), 'abierta'))" | tr -d '\n'; echo ", para revisar ${r:-?}, sin mandar $(q -c "SELECT COALESCE(sum(sin_mandar), 0) FROM reparto_contactos WHERE sucursal_id = $SUC AND chofer_id = '$CH'")"
}

# $1 código, $2 título, $3 cómo tiene que quedar (sin «boleta»: sólo se compara eso, como patrón), $4 qué tiene que pasarle a S2
# (pasa | rechazo | cualquiera). Usa Q1/L1 y Q2/L2 (quién y qué). S2 repetida si dio «volvé a intentar» y hay REINTENTA=1.
cruce() {
  local a="$T/$1-1" b="$T/$1-2" s1c s2e f r='' e2
  ( sesion S1 "$Q1" "$L1" "$SLEEP" > "$a" ) &
  # Con la PC cargada S1 tarda en conectarse: sin esperarla, S2 entraba primero.
  for _ in $(seq 40); do grep -q 'S1 empieza' "$a" 2>/dev/null && break; sleep 0.5; done; sleep 1.5
  sesion S2 "$Q2" "$L2" 0 > "$b"; wait
  cat "$a" "$b" > "$T/$1-crudo"
  if grep -qE 'function public\.[a-z_]+\(.*does not exist' "$a" "$b"; then printf '%-5s %-9s %s\n' "$1" "NO EXISTE" "$2"; grep -hoE 'function public\.[a-z_]+\(' "$a" "$b" | sort -u | sed 's/^/                 /; s/($//'; return; fi
  s1c=$(sed -n 's/^S1 confirma //p' "$a"); s2e=$(sed -n 's/^S2 empieza //p' "$b")
  if grep -q '40001' "$b" || grep -q 'volvé a intentar' "$b"; then [ "${REINTENTA:-0}" = 1 ] && sesion S2 "$Q2" "$L2" 0 > "$b"; fi
  e2=pasa; grep -qE 'ERROR|"success": ?false' "$b" && e2=rechazo
  f=$(quedo)
  grep -qi deadlock "$a" "$b" && r="se trabaron entre ellos"
  [ -z "$s1c" ] && r="S1 no pudo: $(grep -h ERROR "$a" | head -1)"
  if [ -z "$r" ] && [[ ! "$s2e" < "$s1c" ]]; then printf '%-5s %-9s %s\n' "$1" ERROR "$2"; echo "                 no llegaron a cruzarse (PC cargada): repetilo con más SLEEP"; return; fi
  [ -z "$r" ] && ! [[ "$f" =~ $3 ]] && r="tenía que quedar «$3»"
  [ -z "$r" ] && [ "$4" != cualquiera ] && [ "$e2" != "$4" ] && r="a la segunda persona le tenía que dar «$4» y dio «$e2»: $(grep -h 'ERROR' "$b" | head -1)"
  if [ -z "$r" ]; then printf '%-5s %-9s %s\n' "$1" BIEN "$2"; else printf '%-5s %-9s %s\n' "$1" FALLA "$2"; echo "                 $r"; echo "                 quedó: $f"; fi
}
usa() { local d; d=$(datos "$1" "${2:-}"); case "$d" in SUC=*) eval "$d" ;; *) echo "$1  ERROR     no se armaron los datos: $d"; return 1 ;; esac; }
prepara() { local s; s=$(rpc "$1" "$2"); if grep -qE 'function public\.[a-z_]+\(.*does not exist' <<<"$s"; then printf '%-5s %-9s %s\n' "$X" "NO EXISTE" "$TIT"; grep -hoE 'function public\.[a-z_]+\(' <<<"$s" | sort -u | sed 's/^/                 /; s/($//'; return 1; fi
  if grep -qE 'ERROR|"success": ?false' <<<"$s"; then echo "$X  ERROR     no se pudo preparar: $(grep -m1 -E 'ERROR|false' <<<"$s")"; return 1; fi; PREP="$s"; }

uno() {
  X=$1; REINTENTA=0; local K1 K2; K1=$(uid); K2=$(uid)
  case $X in
  X1a) TIT="El chofer cobra y la oficina carga el mismo cobro a la vez"; usa $X || return
       Q1=$CH; L1=$(terminar CH "$P" 1000 "$K1" "$P"); Q2=$EN; L2=$(oficina 1000)
       cruce $X "$TIT" "pagada 1000, .*caja 1500, caja2 0, a favor 0, .*para revisar 0" rechazo ;;
  X1b) TIT="La oficina carga el cobro y el del chofer llega a la vez"; usa $X || return
       Q1=$EN; L1=$(oficina 1000); Q2=$CH; L2=$(terminar CH "$P" 1000 "$K1" "$P")
       cruce $X "$TIT" "boleta entregado pagada 1000, .*caja 1500, caja2 0, a favor 0, .*para revisar 1" pasa ;;
  X2)  TIT="El mismo envío dos veces a la vez"; usa $X || return
       Q1=$CH; L1=$(terminar CH "$P" 400 "$K1" "$P"); Q2=$CH; L2=$L1
       cruce $X "$TIT" "pagada 400, .*caja 900, .*a favor 0, .*para revisar 0" pasa ;;
  X3a) TIT="Se anula un cobro y a la vez se cierra la caja"; usa $X || return
       prepara "$CH" "SELECT public.cobrar_en_reparto($CLI, ARRAY[$P]::bigint[], '[{\"forma_pago\":\"efectivo\",\"monto\":1000}]'::jsonb, public._tablero_hoy(), NULL, NULL, '$K1'::uuid)" || return
       Q1=$AD; L1=$(anular "$(cobro_id "$P")"); Q2=$EN; L2=$(cierre 1500)
       cruce $X "$TIT" "pagada 0, .*caja 500, .*cierre abierta" rechazo ;;
  X3b) TIT="Se cierra la caja y a la vez se anula un cobro"; usa $X || return
       prepara "$CH" "SELECT public.cobrar_en_reparto($CLI, ARRAY[$P]::bigint[], '[{\"forma_pago\":\"efectivo\",\"monto\":1000}]'::jsonb, public._tablero_hoy(), NULL, NULL, '$K1'::uuid)" || return
       Q1=$EN; L1=$(cierre 1500); Q2=$AD; L2=$(anular "$(cobro_id "$P")")
       cruce $X "$TIT" "pagada 1000, .*caja 1500, .*cierre confirmada con 1500" rechazo ;;
  X4a|X4b) TIT="Dos administradores aceptan el mismo cobro para revisar"; [ $X = X4b ] && TIT="Uno lo acepta y otro lo descarta a la vez"; usa $X || return
       prepara "$EN" "$(oficina 1000)" || return; prepara "$CH" "$(terminar CH "$P" 1000 "$K1" "$P")" || return
       local i h; i=$(revisar_id); h=$(huella cobros_para_revisar); Q1=$AD; Q2=$A2; L1="SELECT public.resolver_cobro_para_revisar($i, 'aceptar', 'prueba: es otra plata', '$h')"
       if [ $X = X4a ]; then L2=$L1; cruce $X "$TIT" "pagada 1000, .*caja 2500, .*a favor 1000, .*para revisar 0" pasa
       else L2="SELECT public.resolver_cobro_para_revisar($i, 'descartar', 'prueba: es la misma', '$h')"; cruce $X "$TIT" "pagada 1000, .*caja 2500, .*a favor 1000, .*para revisar 0" rechazo; fi ;;
  X5)  TIT="La misma parada desde dos teléfonos a la vez"; usa $X || return
       Q1=$CH; L1=$(terminar CH "$P" 400 "$K1" "$P"); Q2=$CH; L2=$(terminar CH "$P" 400 "$K2" "$P")
       cruce $X "$TIT" "pagada 400, .*caja 900, .*a favor 0, .*para revisar 0" pasa ;;
  X6a) TIT="Se cierra la caja y a la vez llega una parada"; usa $X || return; REINTENTA=1
       Q1=$EN; L1=$(cierre 500); Q2=$CH; L2=$(terminar CH "$P" 1000 "$K1" "$P")
       cruce $X "$TIT" "pagada 0, .*caja 500, .*cierre confirmada con 500, para revisar 1" pasa ;;
  X6b) TIT="Llega una parada y a la vez se cierra la caja"; usa $X || return
       Q1=$CH; L1=$(terminar CH "$P" 1000 "$K1" "$P"); Q2=$EN; L2=$(cierre 500)
       cruce $X "$TIT" "pagada 1000, .*caja 1500, .*cierre abierta" rechazo ;;
  X7)  TIT="Se acepta una corrección y a la vez el chofer la cambia"; usa $X || return
       prepara "$CH" "$(terminar CH "$P" 1000 "$K1" "$P")" || return
       local pa e8 e7 co; pa=$(rpc "$CH" "SELECT 'id=' || ((SELECT x->>'parada_id' FROM jsonb_array_elements(public.mi_reparto()->'paradas') x WHERE (x->>'pedido_id')::bigint = $P))" | sed -n 's/^id=//p')
       e8="jsonb_build_object('pedido_id', $P, 'terminada_at', now(), 'resultado', 'entregado', 'cobro', '{\"tipo\":\"pago\",\"metodos\":[{\"forma_pago\":\"efectivo\",\"monto\":800}]}'::jsonb)"; e7=${e8/800/700}
       prepara "$CH" "SELECT 'co=' || (public.pedir_correccion_parada($pa, 'plata', NULL, $e8, '$K2'::uuid)->>'correccion_id')" || return; co=$(sed -n 's/^co=//p' <<<"$PREP")
       Q1=$AD; L1="SELECT public.resolver_correccion_parada($co, true, NULL, '$(huella correcciones)')"; Q2=$CH; L2="SELECT public.pedir_correccion_parada($pa, 'plata', NULL, $e7, '$(uid)'::uuid)"
       cruce $X "$TIT" "pagada 800, .*caja 1300, .*a favor 0" cualquiera ;;
  X8)  TIT="La oficina cancela el pedido y a la vez llega la parada"; usa $X || return
       Q1=$AD; L1="SELECT public.cancelar_pedido_con_stock($P, 'prueba', '$AD'::uuid)"; Q2=$CH; L2=$(terminar CH "$P" 1000 "$K1" "$P")
       cruce $X "$TIT" "boleta cancelado pagada 0, .*caja 500, .*a favor 0, .*para revisar 1" pasa ;;
  X9)  TIT="La oficina pasa el pedido a otro chofer y a la vez llega la parada"; usa $X || return
       Q1=$EN; L1="WITH u AS (UPDATE public.pedidos SET transportista_id = '$C2' WHERE id = $P RETURNING 1) SELECT 'pasó ' || count(*) FROM u"; Q2=$CH; L2=$(terminar CH "$P" 1000 "$K1" "$P")
       cruce $X "$TIT" "boleta asignado pagada 0, .*caja 500, .*a favor 0, .*para revisar 1" pasa ;;
  X10a|X10b) TIT="Una venta nueva usa lo que quedó a favor y a la vez se anula ese cobro"; [ $X = X10b ] && TIT="Se anula un cobro y a la vez una venta nueva usa lo que había quedado a favor"; usa $X || return
       q -c "UPDATE pedidos SET estado = 'cancelado', total = 0, motivo_cancelacion = 'prueba' WHERE id = $P2" >/dev/null
       prepara "$CH" "SELECT public.cobrar_en_reparto($CLI, ARRAY[$P]::bigint[], '[{\"forma_pago\":\"efectivo\",\"monto\":1200}]'::jsonb, public._tablero_hoy(), NULL, NULL, '$K1'::uuid)" || return
       local v a; v="SELECT public.crear_pedido_completo($CLI, 200, '$AD'::uuid, '[{\"producto_id\":$PROD,\"cantidad\":2,\"precio_unitario\":100}]'::jsonb, 'prueba')"; a=$(anular "$(cobro_id "$P")"); Q1=$AD; Q2=$AD
       if [ $X = X10a ]; then L1=$v; L2=$a; else L1=$a; L2=$v; fi; REINTENTA=1
       cruce $X "$TIT" "pagada 0, .*caja 500, .*a favor 0, cobrado al cliente 0" pasa ;;
  X11) TIT="Dos choferes cobran a la vez lo viejo del mismo cliente"; usa $X con_vieja || return
       Q1=$CH; L1=$(terminar CH "$P" 1500 "$K1" "$P,$O"); Q2=$C2; L2=$(terminar C2 "$P2" 1500 "$K2" "$P2,$O")
       cruce $X "$TIT" "pagada 1000, otra 0, vieja 500, caja 2000, caja2 0, a favor 0, .*para revisar 1" pasa ;;
  X12) TIT="La oficina carga un cobro a la caja del chofer y a la vez se cierra esa caja"; usa $X || return
       Q1=$EN; L1=$(oficina 1000); Q2=$AD; L2=$(cierre 500)
       cruce $X "$TIT" "pagada 1000, .*caja 1500, .*cierre abierta" rechazo ;;
  X13) TIT="Llega una parada con un fardo rechazado y a la vez se cancela otra boleta de esa hoja"; usa $X || return
       # Una tercera sesión tiene tomado el producto: la cancelación queda primera en la fila y la parada detrás. Si la
       # parada tomó la hoja de ruta antes que el producto, al soltarlo se traban.
       q -c "UPDATE pedidos SET transportista_id = '$CH' WHERE id = $P2; UPDATE recorrido_pedidos SET recorrido_id = (SELECT max(recorrido_id) FROM recorrido_pedidos WHERE pedido_id = $P), orden_entrega = 9 WHERE pedido_id = $P2" >/dev/null
       local t; t=$(terminar CH "$P" 900 "$K1" "$P" rechaza)
       ( q -c "BEGIN; SELECT 1 FROM productos WHERE id = $PROD FOR UPDATE; SELECT pg_sleep(9); COMMIT" >/dev/null ) & sleep 1.5
       Q1=$AD; L1="SELECT public.cancelar_pedido_con_stock($P2, 'prueba', '$AD'::uuid)"; Q2=$CH; L2=$t; SLEEP=2
       cruce $X "$TIT" "boleta entregado pagada 900, .*caja 1400, .*a favor 0, .*para revisar 0" pasa ;;
  X14a|X14b|X15a|X15b) usa $X || return
       local av re; av="SELECT public.reparto_contacto(1, 'prueba', jsonb_build_array(jsonb_build_object('clave', '$K1', 'envio', jsonb_build_object('pedido_id', $P), 'error', 'prueba')))"
       TIT=x; prepara "$CH" "$av" || return
       re="SELECT public.resolver_parada_rechazada($(q -c "SELECT id FROM paradas_rechazadas WHERE clave = '$K1'"), 'prueba: cargada a mano')"
       case $X in
       X14a) TIT="Se da por resuelta y a la vez el teléfono la manda otra vez"; Q1=$AD; L1=$re; Q2=$CH; L2=$(terminar CH "$P" 1000 "$K1" "$P")
             cruce $X "$TIT" "boleta asignado pagada 0, .*caja 500, .*para revisar 0, sin mandar 0" rechazo ;;
       X14b) TIT="El teléfono la manda otra vez y a la vez se da por resuelta"; Q1=$CH; L1=$(terminar CH "$P" 1000 "$K1" "$P"); Q2=$AD; L2=$re
             cruce $X "$TIT" "boleta entregado pagada 1000, .*caja 1500, .*para revisar 0, sin mandar 0" rechazo ;;
       X15a) TIT="Se da por resuelta y a la vez el teléfono avisa que le falta"; Q1=$AD; L1=$re; Q2=$CH; L2=$av; cruce $X "$TIT" "boleta asignado pagada 0, .*sin mandar 0" pasa ;;
       X15b) TIT="El teléfono avisa que le falta y a la vez se da por resuelta"; Q1=$CH; L1=$av; Q2=$AD; L2=$re; cruce $X "$TIT" "boleta asignado pagada 0, .*sin mandar 0" pasa ;;
       esac ;;
  esac
}
TODOS=(X1a X1b X2 X3a X3b X4a X4b X5 X6a X6b X7 X8 X9 X10a X10b X11 X12 X13 X14a X14b X15a X15b); [ $# -gt 0 ] && TODOS=("$@")
n=0; for x in "${TODOS[@]}"; do ( uno "$x" > "$T/$x.txt" 2>&1 ) & n=$((n + 1)); [ $((n % 4)) = 0 ] && wait; done; wait
for x in "${TODOS[@]}"; do cat "$T/$x.txt"; done
b=$(cat "$T"/X*.txt | grep -c ' BIEN '); f=$(cat "$T"/X*.txt | grep -c ' FALLA '); e=$(cat "$T"/X*.txt | grep -c ' NO EXISTE '); r=$(cat "$T"/X*.txt | grep -c ' ERROR ')
echo "CRUCES · $((b + f + e + r)): $b bien, $f fallan, $e no existen, $r con error de la prueba"
[ "$((f + e + r))" = 0 ]
