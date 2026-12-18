-- =========================================================================
-- 598 · EL CUPO POR USUARIO DE ESCANEAR-FACTURA (H4 de #1801)
--
-- Número provisorio: lo confirma quien coordina antes de aplicar (CLAUDE.md, trampa 3).
-- Ensayo: scripts/test-cupo-escanear-factura-1801.sql (falla sin esta migración: la RPC no
-- existe). Se aplica en LF.
--
-- Cada escaneo de una factura es una llamada facturable a Gemini, con la misma GEMINI_API_KEY
-- que usa el bot. La función ya exige sesión y rol admin o encargado (escanear-factura/auth.ts),
-- pero no tenía tope de cantidad: un usuario con rol, o un script con su sesión, podía escanear
-- el mismo archivo sin límite. Ahora cada escaneo consume una unidad de su cupo por minuto y por
-- día argentino, con el mecanismo de optimizar-ruta (mig 550, Rut-B14) y del bot (mig 296): la
-- RPC cuenta en escanear_factura_cupo_uso y la edge decide con sus topes
-- (escanear-factura/cupo.ts).
--
-- A diferencia de optimizar_ruta_consumir_cupo, ésta es SÓLO de server: la llama la edge con
-- service_role, con el usuario que ya resolvió del JWT, después de autorizarlo y antes de bajar
-- el archivo. Por eso no tiene EXECUTE para PUBLIC, anon ni authenticated (CLAUDE.md: una
-- función que sólo corre desde el server se revoca a las tres) y es INVOKER: service_role tiene
-- los permisos de la tabla, y nadie más puede llamarla.
--
-- Lo que no hace: no mira el gasto en plata. El costo de cada escaneo lo suma la edge al techo
-- del mes del asistente (bot_costo_llm_sumar, mig 572) con lo que informó Gemini.
--
-- Revertir: DROP FUNCTION public.escanear_factura_consumir_cupo(uuid, integer, integer);
-- DROP TABLE public.escanear_factura_cupo_uso. La edge deja pasar si la RPC no existe (y lo
-- dice en el log), así que el orden del deploy no importa.
-- =========================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $lf$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
END
$lf$;

-- ---------------------------------------------------------------------------
-- Premisas: lo nuevo todavía no existe y el día argentino está.
-- ---------------------------------------------------------------------------
DO $premisas$
BEGIN
  IF to_regclass('public.escanear_factura_cupo_uso') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace
                  AND proname = 'escanear_factura_consumir_cupo') THEN
    RAISE EXCEPTION 'mig 598 · el cupo de escanear-factura ya existe: rehacer sobre lo vigente';
  END IF;
  IF to_regprocedure('public._tablero_hoy()') IS NULL THEN
    RAISE EXCEPTION 'mig 598 · falta public._tablero_hoy()';
  END IF;
END
$premisas$;

-- ---------------------------------------------------------------------------
-- La tabla: una fila por usuario, que se pisa (no crece). Sólo de server.
-- ---------------------------------------------------------------------------
CREATE TABLE public.escanear_factura_cupo_uso (
  usuario_id    uuid        PRIMARY KEY,
  minuto_inicio timestamptz NOT NULL,
  conteo_minuto integer     NOT NULL CHECK (conteo_minuto >= 0),
  dia           date        NOT NULL,
  conteo_dia    integer     NOT NULL CHECK (conteo_dia >= 0)
);

COMMENT ON TABLE public.escanear_factura_cupo_uso IS
  'H4 de #1801: cuántas facturas escaneó cada usuario con la edge function escanear-factura en el minuto y en el día argentino en curso. Cada escaneo es una llamada facturable a Gemini. Una fila por usuario (se pisa, no crece). La escribe sólo escanear_factura_consumir_cupo, que llama la edge con service_role; sólo de server: RLS sin policies y sin grants para anon ni authenticated.';

ALTER TABLE public.escanear_factura_cupo_uso ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.escanear_factura_cupo_uso FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.escanear_factura_cupo_uso TO service_role;

-- ---------------------------------------------------------------------------
-- La RPC
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.escanear_factura_consumir_cupo(
  p_usuario_id uuid,
  p_max_por_minuto integer,
  p_max_por_dia integer
)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_minuto timestamptz := date_trunc('minute', now());
  v_dia    date        := public._tablero_hoy();
  v_min    integer;
  v_dia_n  integer;
BEGIN
  -- H4 de #1801: la llama la edge function escanear-factura con service_role, con el usuario
  -- que resolvió del JWT y ya autorizó (admin o encargado activo de la sucursal), antes de
  -- bajar el archivo y de llamar a Gemini. Los topes los pone la edge (constantes técnicas).
  -- INVOKER y sin EXECUTE para la API: sólo el server la llama.
  IF p_usuario_id IS NULL THEN
    RAISE EXCEPTION 'Falta el usuario del cupo' USING ERRCODE = '22023';
  END IF;
  IF p_max_por_minuto IS NULL OR p_max_por_dia IS NULL OR p_max_por_minuto < 1 OR p_max_por_dia < 1 THEN
    RAISE EXCEPTION 'Los topes del cupo tienen que ser números positivos' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.escanear_factura_cupo_uso AS c (usuario_id, minuto_inicio, conteo_minuto, dia, conteo_dia)
  VALUES (p_usuario_id, v_minuto, 1, v_dia, 1)
  ON CONFLICT (usuario_id) DO UPDATE
     SET conteo_minuto = CASE WHEN c.minuto_inicio = v_minuto THEN c.conteo_minuto + 1 ELSE 1 END,
         minuto_inicio = v_minuto,
         conteo_dia    = CASE WHEN c.dia = v_dia THEN c.conteo_dia + 1 ELSE 1 END,
         dia           = v_dia
  RETURNING c.conteo_minuto, c.conteo_dia INTO v_min, v_dia_n;

  IF v_dia_n > p_max_por_dia THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'por_dia', 'conteo', v_dia_n);
  END IF;
  IF v_min > p_max_por_minuto THEN
    RETURN jsonb_build_object('ok', false, 'motivo', 'por_minuto', 'conteo', v_min);
  END IF;
  RETURN jsonb_build_object('ok', true, 'conteo_dia', v_dia_n);
END;
$function$;

COMMENT ON FUNCTION public.escanear_factura_consumir_cupo(uuid, integer, integer) IS
  'H4 de #1801: consume una unidad del cupo por minuto y por día argentino de un usuario de escanear-factura. Sólo de server (la edge, con service_role).';

REVOKE ALL ON FUNCTION public.escanear_factura_consumir_cupo(uuid, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.escanear_factura_consumir_cupo(uuid, integer, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- Post: sólo de server, de punta a punta.
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  f regprocedure := 'public.escanear_factura_consumir_cupo(uuid,integer,integer)'::regprocedure;
BEGIN
  IF has_function_privilege('anon', f, 'EXECUTE')
     OR has_function_privilege('authenticated', f, 'EXECUTE')
     OR NOT has_function_privilege('service_role', f, 'EXECUTE') THEN
    RAISE EXCEPTION 'mig 598 · escanear_factura_consumir_cupo quedó alcanzable de más o de menos';
  END IF;
  IF (SELECT prosecdef FROM pg_proc WHERE oid = f)
     OR (SELECT proconfig FROM pg_proc WHERE oid = f) IS DISTINCT FROM ARRAY['search_path=public, pg_temp'] THEN
    RAISE EXCEPTION 'mig 598 · escanear_factura_consumir_cupo no es INVOKER o su search_path no termina en pg_temp';
  END IF;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.escanear_factura_cupo_uso'::regclass)
     OR EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'escanear_factura_cupo_uso')
     OR has_table_privilege('anon', 'public.escanear_factura_cupo_uso', 'SELECT')
     OR has_table_privilege('authenticated', 'public.escanear_factura_cupo_uso', 'SELECT')
     OR has_table_privilege('authenticated', 'public.escanear_factura_cupo_uso', 'INSERT')
     OR has_table_privilege('authenticated', 'public.escanear_factura_cupo_uso', 'UPDATE')
     OR NOT has_table_privilege('service_role', 'public.escanear_factura_cupo_uso', 'UPDATE') THEN
    RAISE EXCEPTION 'mig 598 · escanear_factura_cupo_uso no quedó sólo de server';
  END IF;
END
$post$;

COMMIT;
