-- =========================================================================
-- 587_gate_fecha_mas_hora_timestamptz.sql  (casilla 3 de #1695)
--
-- `(fecha + hora)::timestamptz` lee la hora en la zona de la sesión, que en prod es UTC: así
-- `cerrar_recorridos_vencidos` cerraba una ruta a las 20:59 de Argentina en vez de las 23:59
-- (Rut-B3, arreglado en la 578), y el gate del día argentino (`auditoria_fechas_utc`, que corre
-- `scripts/check-fechas-utc.mjs`) no lo veía. Se suma el patrón: una suma entre paréntesis
-- convertida a timestamptz (`(x + y)::timestamptz`, `::timestamp with time zone`,
-- `CAST(x + y AS timestamptz)`, y la forma deparseada de una vista o un CHECK, `((x + y))::…`); un
-- `+ interval` no cuenta. La forma buena, `(fecha + hora) AT TIME ZONE 'America/…'`, no
-- lo dispara. Hoy no hay ninguna función, vista, policy, default ni CHECK de `public` que lo use
-- (medido en prod el 08/12), así que el gate sigue verde y la lista de permitidas no cambia. Su
-- control negativo está en `scripts/ci/gates-muerden.sh`.
--
-- PREMISAS: el md5 de prosrc de auditoria_fechas_utc (prod, 08/12, tras la 581). Se parchea por
-- ancla: se lee el cuerpo vivo, se suma la fila a la plantilla y se ejecuta.
-- LOCKS: ninguno sobre tablas.
-- Revertir: auditoria_fechas_utc a su cuerpo anterior, que está en el ledger.
-- =========================================================================

BEGIN;

DO $lf$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
END
$lf$;

SET LOCAL lock_timeout = '5s';

DO $premisas$
DECLARE
  v text;
BEGIN
  SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = 'public.auditoria_fechas_utc()'::regprocedure;
  IF v IS DISTINCT FROM 'a8c1550eb4dec9907f922e87a86990f9' THEN
    RAISE EXCEPTION 'mig 587 · auditoria_fechas_utc cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', v;
  END IF;
END
$premisas$;

DO $patron$
DECLARE
  v_def  text;
  v_anc  text := $a$    ('CURRENT_DATE',$a$;
  v_n    int;
BEGIN
  v_def := pg_get_functiondef('public.auditoria_fechas_utc()'::regprocedure);
  v_n := (length(v_def) - length(replace(v_def, v_anc, ''))) / length(v_anc);
  IF v_n <> 1 THEN
    RAISE EXCEPTION 'mig 587 · el ancla aparece % veces (esperaba 1)', v_n;
  END IF;
  v_def := replace(v_def, v_anc,
$a$    -- #1695: una suma convertida a timestamptz lee la hora en la zona de la sesión (UTC).
    -- `\)?` deja pasar la forma deparseada de una vista, policy, default o CHECK, `((a + b))::…`;
    -- un `+ interval` es aritmética de timestamptz, no una hora leída en UTC, y no cuenta.
    ('(fecha + hora)::timestamptz', '(\([^()]*\+(?!\s*interval\M)[^()]*\)\)?\s*::\s*(timestamptz|timestamp\s+with\s+time\s+zone)\M|\mcast\s*\(\s*\(?[^()]*\+(?!\s*interval\M)[^()]*\)?\s+as\s+(timestamptz|timestamp\s+with\s+time\s+zone)\M)', false),
    ('CURRENT_DATE',$a$);
  EXECUTE v_def;
END
$patron$;

-- -------------------------------------------------------------------------
-- POSCONDICIONES
-- -------------------------------------------------------------------------
DO $pos$
DECLARE
  v_r   jsonb;
  v_cfg text[];
BEGIN
  SELECT proconfig INTO v_cfg FROM pg_proc WHERE oid = 'public.auditoria_fechas_utc()'::regprocedure;
  IF NOT EXISTS (SELECT 1 FROM unnest(v_cfg) c WHERE c ~ '^search_path=.*pg_temp$') THEN
    RAISE EXCEPTION 'mig 587 · auditoria_fechas_utc no termina su search_path en pg_temp (%)', v_cfg;
  END IF;
  IF has_function_privilege('anon', 'public.auditoria_fechas_utc()'::regprocedure, 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.auditoria_fechas_utc()'::regprocedure, 'EXECUTE') THEN
    RAISE EXCEPTION 'mig 587 · auditoria_fechas_utc quedó con EXECUTE para anon o authenticated';
  END IF;

  -- El patrón muerde: una función de prueba con (fecha + hora)::timestamptz aparece, y la forma
  -- buena (AT TIME ZONE) no. Se crean y se borran dentro de la transacción.
  CREATE FUNCTION public.zz_m587_mala(p date) RETURNS timestamptz LANGUAGE sql
    AS $f$ SELECT (p + TIME '23:59')::timestamptz $f$;
  CREATE FUNCTION public.zz_m587_buena(p date) RETURNS timestamptz LANGUAGE sql
    AS $f$ SELECT (p + TIME '23:59') AT TIME ZONE 'America/Argentina/Buenos_Aires' $f$;
  CREATE FUNCTION public.zz_m587_cast(p date) RETURNS timestamptz LANGUAGE sql
    AS $f$ SELECT CAST((p + TIME '23:59') AS timestamptz) $f$;
  CREATE FUNCTION public.zz_m587_intervalo(p timestamptz) RETURNS timestamptz LANGUAGE sql
    AS $f$ SELECT (p + interval '1 day')::timestamptz $f$;
  -- Una vista vuelve deparseada, con la suma entre dos pares de paréntesis.
  CREATE VIEW public.zz_m587_vista AS
    SELECT (CURRENT_DATE + TIME '23:59')::timestamptz AS t;
  v_r := public.auditoria_fechas_utc();
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'funciones') f
                  WHERE f->>'firma' = 'zz_m587_cast(date)'
                    AND f->'patrones' ? '(fecha + hora)::timestamptz') THEN
    RAISE EXCEPTION 'mig 587 · el patrón no ve CAST((fecha + hora) AS timestamptz)';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'funciones') f
              WHERE f->>'firma' = 'zz_m587_intervalo(timestamp with time zone)'
                AND f->'patrones' ? '(fecha + hora)::timestamptz') THEN
    RAISE EXCEPTION 'mig 587 · el patrón marca un timestamptz + interval';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'vistas') x
                  WHERE x->>'nombre' LIKE '%zz_m587_vista%'
                    AND x->'patrones' ? '(fecha + hora)::timestamptz') THEN
    RAISE EXCEPTION 'mig 587 · el patrón no ve (fecha + hora)::timestamptz en una vista (forma deparseada)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'funciones') f
                  WHERE f->>'firma' = 'zz_m587_mala(date)'
                    AND f->'patrones' ? '(fecha + hora)::timestamptz') THEN
    RAISE EXCEPTION 'mig 587 · el patrón no ve (fecha + hora)::timestamptz';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_r->'funciones') f WHERE f->>'firma' = 'zz_m587_buena(date)') THEN
    RAISE EXCEPTION 'mig 587 · el patrón marca la forma buena (AT TIME ZONE)';
  END IF;
  DROP FUNCTION public.zz_m587_mala(date);
  DROP FUNCTION public.zz_m587_buena(date);
  DROP FUNCTION public.zz_m587_cast(date);
  DROP FUNCTION public.zz_m587_intervalo(timestamptz);
  DROP VIEW public.zz_m587_vista;
END
$pos$;

COMMIT;
