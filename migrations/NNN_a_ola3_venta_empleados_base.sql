-- =========================================================================
-- NNN_a · OLA 3 · VENTA A EMPLEADOS, PARTE 1 DE 2: LA COLUMNA Y LA FOTO DE LAS METAS
-- (#1727, parte de #1690)
--
-- Se aplica en LF, sobre la 567, y ANTES de NNN_b_ola3_venta_empleados_funciones.sql (que verifica que
-- ésta esté aplicada). Va aparte para que el lock de politicas_comerciales dure lo que dura un ALTER
-- (I1 de la revisión): la parte 2 tarda ~20 s en prod (el antes y después de los reportes y las metas)
-- y, con la columna adentro, encolaba las altas de pedido todo ese tiempo.
--
-- Decisión del dueño (02/12): la venta a empleados (el cliente es de una ficha de empleado) no cuenta
-- para las metas, configurable por sucursal, y nada va hacia atrás.
--
-- Qué hace:
--  1 · meta_venta_empleados_foto: con qué regla se midió una meta cerrada o cumplida (cuenta = la venta a
--      empleados contaba). Tabla de server: RLS, sin policy y sin grants.
--  2 · _metas_congelar_venta_empleados(sucursal, cuenta): guarda esa regla en las metas de una sucursal
--      que están cerradas (su período terminó ANTES de hoy) o cumplidas y todavía no la tienen. La usan
--      esta migración y, desde la parte 2, actualizar_venta_empleados_cuenta_metas antes de cambiar la
--      configuración.
--  3 · La foto inicial: toda meta cerrada o cumplida hoy se midió con la regla de antes (la venta a
--      empleados contaba, salvo lo pagado con adelanto). Corre con el _metas_logrado de antes (la parte 2
--      todavía no lo cambió). En prod (02/12): 117 metas cerradas, 0 vigentes.
--  4 · politicas_comerciales.venta_empleados_cuenta_metas (boolean, false), reservada. Va AL FINAL: el
--      ACCESS EXCLUSIVE se toma recién ahí y se suelta en el COMMIT, inmediato (default constante: no
--      reescribe la tabla).
--
-- PREMISAS: la tabla, la función y la columna no existen; _metas_logrado es el de prod (la foto inicial
-- mide con la regla de antes).
-- LOCKS: metas_preventista SHARE ROW EXCLUSIVE (la FK de la foto; frena altas y ediciones de metas
-- mientras se calcula la foto, un instante) y, al final, politicas_comerciales ACCESS EXCLUSIVE (el ALTER).
-- lock_timeout de 2 s: si una alta de pedido tiene la política tomada, falla y se reintenta.
-- Revertir: ALTER TABLE politicas_comerciales DROP COLUMN venta_empleados_cuenta_metas; DROP FUNCTION
-- _metas_congelar_venta_empleados(bigint, boolean); DROP TABLE meta_venta_empleados_foto.
-- =========================================================================

BEGIN;

DO $lf$
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
END
$lf$;

SET LOCAL lock_timeout = '2s';

DO $premisas$
BEGIN
  IF to_regclass('public.meta_venta_empleados_foto') IS NOT NULL
     OR to_regprocedure('public._metas_congelar_venta_empleados(bigint,boolean)') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'public.politicas_comerciales'::regclass
                  AND attname = 'venta_empleados_cuenta_metas' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'mig NNN_a · ya está aplicada';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = to_regprocedure('public._metas_logrado(bigint[])'))
     IS DISTINCT FROM '4b095e5f9f32d8dcf0fb64549c705d22' THEN
    RAISE EXCEPTION 'mig NNN_a · _metas_logrado no es el de antes: la foto inicial no mediría con la regla de antes';
  END IF;
END
$premisas$;

-- 1 · la foto
CREATE TABLE public.meta_venta_empleados_foto (
  meta_id     bigint PRIMARY KEY REFERENCES public.metas_preventista(id) ON DELETE CASCADE,
  cuenta      boolean NOT NULL,
  guardada_en timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.meta_venta_empleados_foto ENABLE ROW LEVEL SECURITY;
-- Sólo de server: sin policy y sin grants (la lee _metas_logrado).
REVOKE ALL ON TABLE public.meta_venta_empleados_foto FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.meta_venta_empleados_foto IS
  '#1727: con qué regla se midió una meta cerrada o cumplida (cuenta = la venta a empleados contaba). Nada va hacia atrás: la guardan la migración (con la regla de antes) y actualizar_venta_empleados_cuenta_metas (con el valor anterior). Sin fila, la meta sigue la configuración de su sucursal. Tabla de server.';

-- 2 · guardar la regla
CREATE FUNCTION public._metas_congelar_venta_empleados(p_sucursal_id bigint, p_cuenta boolean)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_n integer;
BEGIN
  -- Cerrada: su período terminó antes de hoy (el día argentino). Una meta que termina hoy sigue abierta.
  -- Cumplida: con la regla de hoy (_metas_logrado tal como está al llamarla).
  INSERT INTO public.meta_venta_empleados_foto (meta_id, cuenta)
  SELECT m.id, p_cuenta
    FROM public.metas_preventista m
    LEFT JOIN public._metas_logrado(ARRAY(SELECT x.id FROM public.metas_preventista x
                                           WHERE x.sucursal_id = p_sucursal_id
                                             AND NOT EXISTS (SELECT 1 FROM public.meta_venta_empleados_foto f
                                                              WHERE f.meta_id = x.id))) ml ON ml.meta_id = m.id
   WHERE m.sucursal_id = p_sucursal_id
     AND NOT EXISTS (SELECT 1 FROM public.meta_venta_empleados_foto f WHERE f.meta_id = m.id)
     AND (m.periodo_fin < public._tablero_hoy() OR COALESCE(ml.logrado, 0) >= m.valor_objetivo);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END
$function$;
REVOKE ALL ON FUNCTION public._metas_congelar_venta_empleados(bigint, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._metas_congelar_venta_empleados(bigint, boolean) TO service_role;
COMMENT ON FUNCTION public._metas_congelar_venta_empleados(bigint, boolean) IS
  '#1727: guarda la regla p_cuenta en las metas de la sucursal cerradas (periodo_fin antes de hoy) o cumplidas que todavía no la tienen. Nada va hacia atrás. De server.';

-- 3 · la foto inicial, con la regla de antes (la venta a empleados contaba)
DO $foto$
DECLARE
  v_n integer := 0;
  s   record;
BEGIN
  FOR s IN SELECT DISTINCT m.sucursal_id FROM public.metas_preventista m ORDER BY m.sucursal_id LOOP
    v_n := v_n + public._metas_congelar_venta_empleados(s.sucursal_id, true);
  END LOOP;
  RAISE NOTICE 'mig NNN_a · % metas cerradas o cumplidas guardan la regla de antes', v_n;
END
$foto$;

-- 4 · la configuración, al final (el ACCESS EXCLUSIVE dura hasta el COMMIT, que viene enseguida)
ALTER TABLE public.politicas_comerciales
  ADD COLUMN venta_empleados_cuenta_metas boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.politicas_comerciales.venta_empleados_cuenta_metas IS
  '#1727 (decisión del dueño 02/12): si la venta a empleados (_clientes_empleados) cuenta para las metas. Por defecto no. Lo pagado con adelanto nunca cuenta (Com-B7). Reservada: la da politica_comercial_reservada() y la cambia el admin (actualizar_venta_empleados_cuenta_metas).';
-- Reservada: authenticated lee la tabla columna por columna y esta no se le concede.

COMMIT;
