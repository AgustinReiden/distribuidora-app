#!/bin/bash
# Controles negativos de los gates de SQL: arma a propósito el defecto que cada uno vigila, en la
# base LOCAL, y comprueba que el gate se pone ROJO (exit 1); después lo deshace. Un gate que nunca
# falla no sirve: si alguien le saca el diente (un cambio en una regla, un filtro de más), éste
# lo dice. Lo corre sql-local.yml después de los gates, sobre la misma base.
#
# Uso:  GATE_DB_CONTENEDOR=<contenedor> bash scripts/ci/gates-muerden.sh
#
# NUNCA contra prod: crea y borra objetos. Sólo contenedor local (GATE_DB_CONTENEDOR).
set -u

if [ -z "${GATE_DB_CONTENEDOR:-}" ]; then
  echo "Falta GATE_DB_CONTENEDOR (sólo se corre contra el contenedor local)." >&2
  exit 2
fi
unset SUPABASE_DB_URL GATE_DB_URL

PUERTO="${RPC_LOCAL_PUERTO:-54498}"
node scripts/ci/rpc-local.mjs "$PUERTO" > /tmp/rpc-local-muerden.log 2>&1 &
SERVIDOR=$!
trap 'kill $SERVIDOR 2>/dev/null' EXIT
for i in $(seq 1 30); do
  grep -q escuchando /tmp/rpc-local-muerden.log 2>/dev/null && break
  sleep 1
done
grep -q escuchando /tmp/rpc-local-muerden.log 2>/dev/null || { echo "rpc-local no levantó:"; cat /tmp/rpc-local-muerden.log; exit 2; }
export SUPABASE_URL="http://127.0.0.1:$PUERTO" SUPABASE_SERVICE_ROLE_KEY="local"

verificar_semilla() {
  n=$(docker exec -i "$GATE_DB_CONTENEDOR" psql -U postgres -h localhost -d postgres -X -q -At -c "SELECT count(*) FROM auth.users WHERE id = '00000000-0000-0000-0000-0000000004e7'")
  [ "$n" = "1" ] || { echo "La base no tiene el usuario de la semilla (docker-local.mjs semilla): no se escribe en ella." >&2; exit 2; }
}
verificar_semilla

SQL() { docker exec -i "$GATE_DB_CONTENEDOR" psql -U postgres -h localhost -d postgres -X -q -v ON_ERROR_STOP=1 -c "$1" > /dev/null; }

MAL=()
# muerde <nombre> <gate.mjs> <marca> <sql que arma el defecto> <sql que lo deshace>
# Cuenta como «mordió» sólo si el gate sale con 1 Y su salida nombra el objeto plantado (<marca>, zz_gate_*):
# un exit 1 pelado también es una excepción de Node (psql caído, un archivo que falta), y eso no es morder.
muerde() {
  local nombre="$1" gate="$2" marca="$3" arma="$4" deshace="$5"
  echo ""
  echo "=== $nombre"
  if ! SQL "$arma"; then
    echo "   no pude armar el defecto"; MAL+=("$nombre (no armó)"); SQL "$deshace" || true; return
  fi
  node "scripts/$gate" > /tmp/muerde.out 2>&1
  local c=$?
  SQL "$deshace" || { echo "   NO pude deshacer el defecto"; MAL+=("$nombre (no deshizo)"); }
  if [ $c -eq 1 ] && grep -q "$marca" /tmp/muerde.out; then
    echo "   ✓ el gate se puso rojo (exit 1) y nombra $marca, como tiene que ser"
  else
    echo "   ✗ el gate dio exit $c y $marca $(grep -q "$marca" /tmp/muerde.out && echo aparece || echo NO aparece) en su salida: ya no muerde (o se cayó)"
    tail -5 /tmp/muerde.out | sed 's/^/     /'
    MAL+=("$nombre (exit $c)")
  fi
}

# no_muerde <nombre> <gate.mjs> <sql que arma> <sql que deshace>: el caso contrario. Arma algo que el
# gate tiene que DEJAR PASAR (exit 0): un gate que se pone rojo por lo que no es suyo hace ruido y se
# termina ignorando.
no_muerde() {
  local nombre="$1" gate="$2" arma="$3" deshace="$4"
  echo ""
  echo "=== $nombre"
  if ! SQL "$arma"; then
    echo "   no pude armar el caso"; MAL+=("$nombre (no armó)"); SQL "$deshace" || true; return
  fi
  node "scripts/$gate" > /tmp/muerde.out 2>&1
  local c=$?
  SQL "$deshace" || { echo "   NO pude deshacer el caso"; MAL+=("$nombre (no deshizo)"); }
  if [ $c -eq 0 ]; then
    echo "   ✓ el gate lo deja pasar (exit 0), como tiene que ser"
  else
    echo "   ✗ el gate dio exit $c ante algo que no es suyo"
    tail -5 /tmp/muerde.out | sed 's/^/     /'
    MAL+=("$nombre (exit $c)")
  fi
}

muerde "Realtime: una tabla con SELECT por columna entra en la publicación" check-realtime.mjs zz_gate_rt \
  "CREATE TABLE public.zz_gate_rt (id int, secreto int); REVOKE ALL ON public.zz_gate_rt FROM PUBLIC, anon, authenticated; ALTER TABLE public.zz_gate_rt ENABLE ROW LEVEL SECURITY; GRANT SELECT (id) ON public.zz_gate_rt TO authenticated; ALTER PUBLICATION supabase_realtime ADD TABLE public.zz_gate_rt" \
  "DROP TABLE IF EXISTS public.zz_gate_rt"

# Prod tiene, además de supabase_realtime, la publicación de Broadcast con particiones diarias
# (realtime.messages_AAAA_MM_DD, sin SELECT para authenticated): no es de este gate.
no_muerde "Realtime: la publicación de Broadcast de Supabase (particiones diarias) no lo pone rojo" check-realtime.mjs   "DO \$f\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime_messages_publication') THEN CREATE PUBLICATION supabase_realtime_messages_publication; END IF; END \$f\$; CREATE TABLE public.zz_gate_messages_2026_11_14 (id int); REVOKE ALL ON public.zz_gate_messages_2026_11_14 FROM PUBLIC, anon, authenticated; ALTER PUBLICATION supabase_realtime_messages_publication ADD TABLE public.zz_gate_messages_2026_11_14"   "ALTER PUBLICATION supabase_realtime_messages_publication DROP TABLE public.zz_gate_messages_2026_11_14; DROP TABLE public.zz_gate_messages_2026_11_14"

muerde "Tablas anon: una tabla VACÍA legible por anon" check-tablas-anon.mjs zz_gate_anon \
  "CREATE TABLE public.zz_gate_anon (id int); ALTER TABLE public.zz_gate_anon ENABLE ROW LEVEL SECURITY; GRANT SELECT ON public.zz_gate_anon TO anon; CREATE POLICY zz_abierta ON public.zz_gate_anon FOR SELECT TO anon USING (true)" \
  "DROP TABLE IF EXISTS public.zz_gate_anon"

muerde "Guardas: IF NOT (rol IN (…) OR col = auth.uid()) sin COALESCE" check-rpcs-definer.mjs zz_gate_guarda \
  "CREATE FUNCTION public.zz_gate_guarda(p_pedido_id bigint) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS \$f\$ DECLARE v_rol text; v_chofer uuid; BEGIN SELECT rol INTO v_rol FROM perfiles WHERE id = auth.uid(); SELECT transportista_id INTO v_chofer FROM pedidos WHERE id = p_pedido_id AND sucursal_id = current_sucursal_id(); IF NOT (v_rol IN ('admin','encargado') OR v_chofer = auth.uid()) THEN RAISE EXCEPTION 'sin permiso'; END IF; END \$f\$" \
  "DROP FUNCTION IF EXISTS public.zz_gate_guarda(bigint)"

muerde "Rol sin activo: una _impl sin EXECUTE que lee el rol sin activo" check-rol-sin-activo.mjs zz_gate_impl \
  "CREATE FUNCTION public.zz_gate_impl(p_x bigint) RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS \$f\$ DECLARE v_rol text; BEGIN SELECT rol INTO v_rol FROM perfiles WHERE id = auth.uid(); RETURN v_rol; END \$f\$; REVOKE EXECUTE ON FUNCTION public.zz_gate_impl(bigint) FROM PUBLIC, anon, authenticated" \
  "DROP FUNCTION IF EXISTS public.zz_gate_impl(bigint)"

muerde "Mensajes de trigger: un RAISE con el nombre de un cliente leído con NEW.cliente_id" check-mensajes-trigger.mjs zz_gate_trg \
  "CREATE FUNCTION public.zz_gate_trg() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS \$f\$ DECLARE v_n text; BEGIN SELECT razon_social INTO v_n FROM clientes WHERE id = NEW.cliente_id; RAISE EXCEPTION 'El cliente % ya tiene pedido', v_n; END \$f\$" \
  "DROP FUNCTION IF EXISTS public.zz_gate_trg()"

muerde "search_path: una definer con SET search_path TO 'public' (sin pg_temp)" check-search-path.mjs zz_gate_sp \
  "CREATE FUNCTION public.zz_gate_sp() RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS \$f\$ SELECT EXISTS (SELECT 1 FROM perfiles WHERE id = auth.uid()) \$f\$; REVOKE EXECUTE ON FUNCTION public.zz_gate_sp() FROM PUBLIC, anon, authenticated" \
  "DROP FUNCTION IF EXISTS public.zz_gate_sp()"

muerde "search_path: una definer con pg_temp, pero no al final" check-search-path.mjs zz_gate_sp_medio \
  "CREATE FUNCTION public.zz_gate_sp_medio() RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path TO 'pg_temp', 'public' AS \$f\$ SELECT 1 \$f\$; REVOKE EXECUTE ON FUNCTION public.zz_gate_sp_medio() FROM PUBLIC, anon, authenticated" \
  "DROP FUNCTION IF EXISTS public.zz_gate_sp_medio()"

muerde "search_path: una INVOKER de trigger con SET search_path TO 'public' (sin pg_temp)" check-search-path.mjs zz_gate_sp_inv \
  "CREATE FUNCTION public.zz_gate_sp_inv() RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS \$f\$ BEGIN PERFORM 1 FROM perfiles WHERE id = auth.uid(); RETURN NEW; END \$f\$; REVOKE EXECUTE ON FUNCTION public.zz_gate_sp_inv() FROM PUBLIC, anon, authenticated" \
  "DROP FUNCTION IF EXISTS public.zz_gate_sp_inv()"

muerde "search_path: pg_temp repetido (vale la primera aparición, antes que public)" check-search-path.mjs zz_gate_sp_doble \
  "CREATE FUNCTION public.zz_gate_sp_doble() RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path TO 'pg_temp', 'public', 'pg_temp' AS \$f\$ SELECT 1 \$f\$; REVOKE EXECUTE ON FUNCTION public.zz_gate_sp_doble() FROM PUBLIC, anon, authenticated" \
  "DROP FUNCTION IF EXISTS public.zz_gate_sp_doble()"

muerde "search_path: un PROCEDURE con SET search_path TO 'public'" check-search-path.mjs zz_gate_sp_proc \
  "CREATE PROCEDURE public.zz_gate_sp_proc() LANGUAGE sql SET search_path TO 'public' AS \$f\$ SELECT 1 \$f\$; REVOKE EXECUTE ON PROCEDURE public.zz_gate_sp_proc() FROM PUBLIC, anon, authenticated" \
  "DROP PROCEDURE IF EXISTS public.zz_gate_sp_proc()"

# Lo que el gate tiene que dejar pasar: pg_temp al final (con otro esquema en el medio), y una INVOKER sin search_path.
no_muerde "search_path: pg_temp al final, o una INVOKER sin search_path, pasan" check-search-path.mjs \
  "CREATE FUNCTION public.zz_gate_sp_bien() RETURNS int LANGUAGE sql SECURITY DEFINER SET search_path TO 'public', 'pg_catalog', 'pg_temp' AS \$f\$ SELECT 1 \$f\$; REVOKE EXECUTE ON FUNCTION public.zz_gate_sp_bien() FROM PUBLIC, anon, authenticated; CREATE FUNCTION public.zz_gate_sp_invoker() RETURNS int LANGUAGE sql AS \$f\$ SELECT 1 \$f\$; REVOKE EXECUTE ON FUNCTION public.zz_gate_sp_invoker() FROM PUBLIC, anon, authenticated" \
  "DROP FUNCTION IF EXISTS public.zz_gate_sp_bien(); DROP FUNCTION IF EXISTS public.zz_gate_sp_invoker()"

muerde "Día de venta: un reporte que corta lo entregado por la fecha del pedido" check-dia-de-venta.mjs zz_gate_venta \
  "CREATE FUNCTION public.zz_gate_venta(d date, h date) RETURNS numeric LANGUAGE sql AS \$f\$ SELECT sum(x.total) FROM pedidos x WHERE x.estado = 'entregado' AND x.fecha BETWEEN d AND h \$f\$; REVOKE EXECUTE ON FUNCTION public.zz_gate_venta(date, date) FROM PUBLIC, anon, authenticated" \
  "DROP FUNCTION IF EXISTS public.zz_gate_venta(date, date)"

muerde "Día de venta: por mes, con date_trunc" check-dia-de-venta.mjs zz_gate_venta_mes \
  "CREATE FUNCTION public.zz_gate_venta_mes() RETURNS SETOF timestamptz LANGUAGE sql AS \$f\$ SELECT date_trunc('month', x.fecha) FROM pedidos x WHERE x.estado = 'entregado' GROUP BY 1 \$f\$; REVOKE EXECUTE ON FUNCTION public.zz_gate_venta_mes() FROM PUBLIC, anon, authenticated" \
  "DROP FUNCTION IF EXISTS public.zz_gate_venta_mes()"

no_muerde "Día de venta: el mismo reporte por _dia_de_venta pasa" check-dia-de-venta.mjs \
  "CREATE FUNCTION public.zz_gate_venta_bien(d date, h date) RETURNS numeric LANGUAGE sql AS \$f\$ SELECT sum(x.total) FROM pedidos x WHERE x.estado = 'entregado' AND public._dia_de_venta(x.estado, x.fecha, x.fecha_entrega) BETWEEN d AND h \$f\$; REVOKE EXECUTE ON FUNCTION public.zz_gate_venta_bien(date, date) FROM PUBLIC, anon, authenticated" \
  "DROP FUNCTION IF EXISTS public.zz_gate_venta_bien(date, date)"

muerde "Cruce por ids: una RPC que cambia un cliente de otra sucursal" check-cruce-ids.mjs zz_gate_cruce \
  "CREATE FUNCTION public.zz_gate_cruce(p_cliente_id bigint) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS \$f\$ BEGIN UPDATE clientes SET direccion = 'tocada' WHERE id = p_cliente_id; END \$f\$; GRANT EXECUTE ON FUNCTION public.zz_gate_cruce(bigint) TO authenticated" \
  "DROP FUNCTION IF EXISTS public.zz_gate_cruce(bigint)"

# El día argentino (#1695): una suma de fecha y hora convertida a timestamptz lee la hora en la zona de
# la sesión (UTC). Así se escondió Rut-B3 en cerrar_recorridos_vencidos. La forma buena (AT TIME ZONE) pasa.
muerde "Día argentino: (fecha + hora)::timestamptz" check-fechas-utc.mjs zz_gate_fecha_hora \
  "CREATE FUNCTION public.zz_gate_fecha_hora(p date) RETURNS timestamptz LANGUAGE sql AS \$f\$ SELECT (p + TIME '23:59')::timestamptz \$f\$; REVOKE EXECUTE ON FUNCTION public.zz_gate_fecha_hora(date) FROM PUBLIC, anon, authenticated" \
  "DROP FUNCTION IF EXISTS public.zz_gate_fecha_hora(date)"

no_muerde "Día argentino: (fecha + hora) AT TIME ZONE pasa" check-fechas-utc.mjs \
  "CREATE FUNCTION public.zz_gate_fecha_hora_bien(p date) RETURNS timestamptz LANGUAGE sql AS \$f\$ SELECT (p + TIME '23:59') AT TIME ZONE 'America/Argentina/Buenos_Aires' \$f\$; REVOKE EXECUTE ON FUNCTION public.zz_gate_fecha_hora_bien(date) FROM PUBLIC, anon, authenticated" \
  "DROP FUNCTION IF EXISTS public.zz_gate_fecha_hora_bien(date)"

# El disparo del resumen desde pg_cron (#1454): el job apagado y una respuesta 500 de la edge function.
muerde "Resumen del bot: el job telegram-digest de pg_cron apagado" check-bot.mjs "pg_cron está apagado" \
  "SELECT cron.alter_job((SELECT jobid FROM cron.job WHERE jobname = 'telegram-digest'), active := false)" \
  "SELECT cron.alter_job((SELECT jobid FROM cron.job WHERE jobname = 'telegram-digest'), active := true)"

muerde "Resumen del bot: la edge function contestó 500 al disparo de pg_cron" check-bot.mjs "HTTP 500" \
  "INSERT INTO public.telegram_digest_disparos (request_id, disparado_at, respondido_at, status_code) VALUES (-91454, now() - interval '1 hour', now() - interval '1 hour', 500)" \
  "DELETE FROM public.telegram_digest_disparos WHERE request_id = -91454"

# En la base local Vault está vacío a propósito: eso, y la corrida que falló por eso, no la ponen roja.
no_muerde "Resumen del bot: en la base local, Vault vacío y una corrida fallida por eso pasan" check-bot.mjs \
  "DELETE FROM vault.secrets WHERE name IN ('telegram_digest_url', 'telegram_digest_key'); INSERT INTO cron.job_run_details (jobid, runid, job_pid, database, username, command, status, return_message, start_time, end_time) SELECT jobid, -91455, 0, current_database(), 'postgres', command, 'failed', 'ERROR: telegram_digest_disparar: falta el secreto telegram_digest_url en Vault', now() - interval '1 hour', now() - interval '1 hour' FROM cron.job WHERE jobname = 'telegram-digest'" \
  "DELETE FROM cron.job_run_details WHERE runid = -91455"

# ---------------------------------------------------------------------------------------------------
# El ensayo del aumento masivo de precios (C8, #1603): mide TRABAJO por producto (bloques, WAL, llamadas)
# y el lote contra una referencia del mismo runner, no segundos. Cada defecto se arma como un trigger en
# `productos` (que el ensayo, como authenticated, dispara en cada fila del aumento), se corre el ensayo
# sobre el primer lote (-v lotes=1) y se mira su veredicto; después se deshace.
#
# muerde_ensayo <nombre> <FALLA|OK> <fragmento que tiene que aparecer en la salida> <sql que arma> <sql que deshace>
ENSAYO_PRECIOS="scripts/test-precios-masivo-30000-1561.sql"
muerde_ensayo() {
  local nombre="$1" espera="$2" marca="$3" arma="$4" deshace="$5"
  echo ""
  echo "=== $nombre"
  if ! SQL "$arma"; then
    echo "   no pude armar el defecto"; MAL+=("$nombre (no armó)"); SQL "$deshace" || true; return
  fi
  docker exec -i "$GATE_DB_CONTENEDOR" psql -U postgres -h localhost -d postgres -X -q -v lotes=1 < "$ENSAYO_PRECIOS" > /tmp/muerde-ensayo.out 2>&1
  SQL "$deshace" || { echo "   NO pude deshacer el defecto"; MAL+=("$nombre (no deshizo)"); }
  grep -E "NOTICE:  medidas|ENSAYO" /tmp/muerde-ensayo.out | sed 's/^/     /'
  if [ "$espera" = "FALLA" ]; then
    if grep -q "ENSAYO FALL" /tmp/muerde-ensayo.out && grep -q "$marca" /tmp/muerde-ensayo.out; then
      echo "   ✓ el ensayo dice FALLÓ y nombra «$marca», como tiene que ser"
    else
      echo "   ✗ el ensayo no se puso rojo por «$marca»: ya no muerde (o se cayó)"
      tail -5 /tmp/muerde-ensayo.out | sed 's/^/     /'
      MAL+=("$nombre (no mordió)")
    fi
  else
    if grep -q "ENSAYO OK" /tmp/muerde-ensayo.out && ! grep -q "ENSAYO FALL" /tmp/muerde-ensayo.out; then
      echo "   ✓ el ensayo lo deja pasar, como tiene que ser"
    else
      echo "   ✗ el ensayo se puso rojo ante algo que no es un defecto"
      tail -5 /tmp/muerde-ensayo.out | sed 's/^/     /'
      MAL+=("$nombre (rojo de más)")
    fi
  fi
}

muerde_ensayo "Precios masivos: un trigger que cuenta productos por fila (cuadrático)" FALLA "bloques" \
  "CREATE FUNCTION public.zz_gate_lento_a() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS \$f\$ DECLARE v int; BEGIN SELECT count(*) INTO v FROM public.productos; RETURN NULL; END \$f\$; CREATE TRIGGER zz_gate_lento_a AFTER UPDATE ON public.productos FOR EACH ROW EXECUTE FUNCTION public.zz_gate_lento_a()" \
  "DROP TRIGGER IF EXISTS zz_gate_lento_a ON public.productos; DROP FUNCTION IF EXISTS public.zz_gate_lento_a()"

muerde_ensayo "Precios masivos: un trigger que sólo gasta CPU (no toca tablas)" FALLA "unidades de la referencia" \
  "CREATE FUNCTION public.zz_gate_lento_b() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS \$f\$ DECLARE v int; BEGIN SELECT count(*) INTO v FROM generate_series(1, 100000); RETURN NULL; END \$f\$; CREATE TRIGGER zz_gate_lento_b AFTER UPDATE ON public.productos FOR EACH ROW EXECUTE FUNCTION public.zz_gate_lento_b()" \
  "DROP TRIGGER IF EXISTS zz_gate_lento_b ON public.productos; DROP FUNCTION IF EXISTS public.zz_gate_lento_b()"

muerde_ensayo "Precios masivos: un trigger que llama 25 veces a una función por producto" FALLA "llamadas" \
  "CREATE FUNCTION public.zz_gate_lento_c_aux() RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS \$f\$ BEGIN RETURN 1; END \$f\$; CREATE FUNCTION public.zz_gate_lento_c() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS \$f\$ BEGIN FOR i IN 1..25 LOOP PERFORM public.zz_gate_lento_c_aux(); END LOOP; RETURN NULL; END \$f\$; CREATE TRIGGER zz_gate_lento_c AFTER UPDATE ON public.productos FOR EACH ROW EXECUTE FUNCTION public.zz_gate_lento_c()" \
  "DROP TRIGGER IF EXISTS zz_gate_lento_c ON public.productos; DROP FUNCTION IF EXISTS public.zz_gate_lento_c(); DROP FUNCTION IF EXISTS public.zz_gate_lento_c_aux()"

muerde_ensayo "Precios masivos: un trigger barato de más (un cambio legítimo chico) no lo pone rojo" OK "" \
  "CREATE FUNCTION public.zz_gate_lento_d() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS \$f\$ BEGIN RETURN NULL; END \$f\$; CREATE TRIGGER zz_gate_lento_d AFTER UPDATE ON public.productos FOR EACH ROW EXECUTE FUNCTION public.zz_gate_lento_d()" \
  "DROP TRIGGER IF EXISTS zz_gate_lento_d ON public.productos; DROP FUNCTION IF EXISTS public.zz_gate_lento_d()"

echo ""
if [ ${#MAL[@]} -gt 0 ]; then
  echo "❌ Gates que no muerden (o no se pudieron probar):"
  printf '   - %s\n' "${MAL[@]}"
  exit 1
fi
echo "✅ Cada gate se pone rojo ante su defecto."
