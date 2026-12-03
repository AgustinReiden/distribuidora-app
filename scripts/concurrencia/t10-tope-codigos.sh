#!/usr/bin/env bash
# El tope de códigos de vinculación del bot con dos pedidos a la vez (Bot-B11, ola 3, tarjeta T10 de #1690). Dos
# sesiones psql reales contra una base DESCARTABLE de Docker con la migración NNN_ola3_bot. NUNCA contra prod.
#
#   CONTENEDOR=<contenedor> bash scripts/concurrencia/t10-tope-codigos.sh
#
# Una persona ya generó 4 códigos en la última hora; el tope es 5.
#   K1 con el lock: S1 genera el quinto y espera antes del COMMIT; S2 pide otro. S2 espera el lock de la persona,
#      cuenta 5 y se rechaza: quedan 5.
#   K0 control sin el lock (la función reemplazada por la misma sin el pg_advisory_xact_lock): S2 cuenta 4 antes
#      de que S1 confirme, así que el tope no la frena. Lo que la frena es el índice de «un código sin usar por
#      persona» (idx_codigos_perfil_activos): su UPDATE no ve el código de S1, el INSERT choca cinco veces y sale
#      con «No se pudo generar código único», un error sin motivo. Si en K0 S2 se rechaza por el tope, el guion no
#      está probando nada (el lock no es lo que hace que S2 vea a S1). Al terminar se vuelve a poner la función.
# Sale con 1 si algún escenario no da lo esperado. Al final borra lo que creó.
set -u
C="${CONTENEDOR:?Falta CONTENEDOR (una base descartable de docker con la migración NNN_ola3_bot)}"
SLEEP="${SLEEP:-5}"
TMP="${TMPDIR:-/tmp}"
psqlc() { docker exec -i "$C" psql -U postgres -h localhost -d postgres -X -At -v ON_ERROR_STOP=1 "$@"; }

psqlc -c "SELECT prosrc ~ 'pg_advisory_xact_lock' FROM pg_proc WHERE oid = 'public.generar_codigo_vinculacion_bot()'::regprocedure" \
  | grep -q t || { echo "la base no tiene la migración NNN_ola3_bot (el tope de códigos)"; exit 2; }

U=$(psqlc -c "SELECT gen_random_uuid()")
psqlc -q <<SQL
INSERT INTO auth.users (id, instance_id, aud, role, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
VALUES ('$U', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 't10-$U@ensayo.invalid',
        jsonb_build_object('rol', 'preventista', 'sucursal_id', 1), jsonb_build_object('nombre', 'ZZ t10 carrera'),
        now(), now());
SQL

# Deja a la persona con 4 códigos de la última hora (uno solo sin usar, como deja la función).
preparar() {
  psqlc -q <<SQL
DELETE FROM bot_codigos_vinculacion WHERE perfil_id = '$U';
INSERT INTO bot_codigos_vinculacion (codigo, perfil_id, expira_at, usado_at, created_at)
SELECT 'T10' || substr(md5(random()::text), 1, 5), '$U', now() + interval '10 minutes',
       CASE WHEN g < 4 THEN now() END, now() - interval '5 minutes'
  FROM generate_series(1, 4) g;
SQL
}

# $1 S1|S2, $2 segundos de espera antes del COMMIT
sesion() {
  printf "BEGIN;
SELECT set_config('request.jwt.claims', json_build_object('sub', '%s', 'role', 'authenticated')::text, true);
SET LOCAL ROLE authenticated;
SELECT '%s empieza ' || clock_timestamp();
SELECT '%s codigo ' || (public.generar_codigo_vinculacion_bot()->>'codigo');
SELECT pg_sleep(%s);
SELECT '%s confirma ' || clock_timestamp();
COMMIT;
" "$U" "$1" "$1" "$2" "$1" | psqlc
}

FALLAS=0
# $1 nombre, $2 cuántos códigos de la última hora se esperan
escenario() {
  preparar
  ( sesion S1 "$SLEEP" > "$TMP/t10-$1-s1.out" 2>&1 ) &
  sleep 1.5
  sesion S2 0 > "$TMP/t10-$1-s2.out" 2>&1
  wait
  local n s2e s1c v
  n=$(psqlc -c "SELECT count(*) FROM bot_codigos_vinculacion WHERE perfil_id = '$U' AND created_at > now() - interval '1 hour'")
  s2e=$(sed -n 's/^S2 empieza //p' "$TMP/t10-$1-s2.out")
  s1c=$(sed -n 's/^S1 confirma //p' "$TMP/t10-$1-s1.out")
  echo "== $1"
  grep -h -E "^S[12] |ERROR" "$TMP/t10-$1-s1.out" "$TMP/t10-$1-s2.out" | sed 's/^/   /'
  if [ -z "$s2e" ] || [ -z "$s1c" ] || [[ ! "$s2e" < "$s1c" ]]; then
    v="NO SE CRUZARON (S2 empezó $s2e, S1 confirmó $s1c): subí SLEEP"
  elif [ "$n" = "$2" ]; then
    v="OK: quedaron $n códigos de la última hora"
  else
    v="FALLA: quedaron $n y se esperaban $2"
  fi
  echo "   $v"
  case "$v" in OK*) ;; *) FALLAS=$((FALLAS + 1)) ;; esac
}

escenario K1-con-lock 5
grep -q "Generaste 5 códigos" "$TMP/t10-K1-con-lock-s2.out" \
  || { echo "   FALLA: en K1 S2 tenía que rechazarse con el motivo del tope"; FALLAS=$((FALLAS + 1)); }

# Control: la misma función sin el lock, y después se restaura.
psqlc -c "SELECT pg_get_functiondef('public.generar_codigo_vinculacion_bot()'::regprocedure)" > "$TMP/t10-original.sql"
psqlc -q <<'SQL'
DO $m$
DECLARE v text := pg_get_functiondef('public.generar_codigo_vinculacion_bot()'::regprocedure);
BEGIN
  IF position('PERFORM pg_advisory_xact_lock(' in v) = 0 THEN RAISE EXCEPTION 'no encuentro el lock'; END IF;
  EXECUTE regexp_replace(v, 'PERFORM pg_advisory_xact_lock\([^;]*;', 'PERFORM 1;');
END
$m$;
SQL
escenario K0-control-sin-lock 5
if grep -q "Generaste 5 códigos" "$TMP/t10-K0-control-sin-lock-s2.out"; then
  echo "   FALLA: sin el lock S2 igual vio el código de S1: el control no muerde"; FALLAS=$((FALLAS + 1))
elif ! grep -q "ERROR" "$TMP/t10-K0-control-sin-lock-s2.out"; then
  echo "   FALLA: sin el lock S2 entró (un sexto código)"; FALLAS=$((FALLAS + 1))
else
  echo "   OK: sin el lock S2 no ve a S1 y sale con otro error, no con el del tope"
fi
psqlc -q < "$TMP/t10-original.sql"
psqlc -c "SELECT prosrc ~ 'pg_advisory_xact_lock' FROM pg_proc WHERE oid = 'public.generar_codigo_vinculacion_bot()'::regprocedure" \
  | grep -q t || { echo "FALLA: no se pudo restaurar la función"; FALLAS=$((FALLAS + 1)); }

psqlc -q -c "DELETE FROM bot_codigos_vinculacion WHERE perfil_id = '$U'" \
          -c "DELETE FROM auth.users WHERE id = '$U'" 2>/dev/null || echo "(no se pudo borrar la persona del guion: base descartable)"

echo
if [ "$FALLAS" -gt 0 ]; then echo "❌ $FALLAS escenario(s) no dieron lo esperado"; exit 1; fi
echo "✅ Con el lock, el segundo pedido ve el primero y se rechaza por el tope; sin el lock, no lo ve."
