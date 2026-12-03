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
--  5 · D1 (decisión del dueño 02/12): una boleta es venta a empleados sólo si su fecha (pedidos.fecha)
--      cae dentro de un período en que su cliente estaba vinculado a una ficha. Lo de antes sigue siendo
--      venta a clientes, y vincular o desvincular no cambia nada hacia atrás. La historia está en
--      empleado_cliente_vinculos (desde inclusive, hasta exclusive: el día en que se desvincula ya no
--      cuenta; vincular y desvincular el mismo día no deja ningún día). La mantiene un trigger sobre
--      empleados.cliente_id: vincular abre un período desde hoy (el día argentino), desvincular o
--      cambiar el cliente lo cierra hoy (y abre el del cliente nuevo). La baja de la ficha no lo cierra
--      (la venta a un empleado de baja fue interna igual). Si se borra la ficha, un BEFORE DELETE cierra
--      hoy su período, que queda (empleado_id NULL): lo de antes no cambia.
--      La tabla no lleva FK a clientes, a propósito: la FK tomaba SHARE ROW EXCLUSIVE sobre clientes
--      hasta el COMMIT, frenaba los UPDATE de saldo de pedidos y cobros y podía trabarse con un alta (el
--      alta con la política tomada esperando clientes; la migración con clientes esperando la política).
--      La cuida el trigger: cliente_id sale siempre de empleados.cliente_id, que tiene su FK a clientes.
--      Un cliente con boletas no se borra (FK RESTRICT de pedidos), y el período de uno sin boletas que
--      se borre no cambia ningún número.
--      Carga inicial: el vínculo vigente de cada ficha, desde el día (argentino) del último cambio de
--      cliente_id a ese cliente en audit_logs; sin auditoría, el de empleados.created_at. En prod
--      (02/12) las 5 fichas tienen su alta en audit_logs (del 02/11 al 04/11): de las 159 boletas de
--      esos clientes quedan 15 como venta a empleados (6 con adelanto; las otras 9 con adelanto son de
--      antes del vínculo: el adelanto se imputó después y lo siguen dejando afuera de metas y comisión).
--  4 · politicas_comerciales.venta_empleados_cuenta_metas (boolean, false), reservada. Va AL FINAL: el
--      ACCESS EXCLUSIVE se toma recién ahí y se suelta en el COMMIT, inmediato (default constante: no
--      reescribe la tabla).
--
-- PREMISAS: las tablas, las funciones, el trigger y la columna no existen; _metas_logrado es el de prod (la foto inicial
-- mide con la regla de antes).
-- LOCKS (hasta el COMMIT; la migración entera dura menos de un segundo en una base como la de prod):
--   metas_preventista SHARE ROW EXCLUSIVE desde el CREATE TABLE de la foto (su FK): frena altas y
--     ediciones de metas, no pedidos ni cobros (la NC escribe nota_credito_venta_metas, no metas);
--   empleados SHARE ROW EXCLUSIVE desde la FK de los vínculos y los triggers: frena ediciones de fichas;
--     el adelanto toma la ficha FOR UPDATE (ROW SHARE), que no choca;
--   clientes: ninguno (la tabla de los vínculos no lleva FK a clientes: ver 5);
--   politicas_comerciales ACCESS EXCLUSIVE sólo desde el ALTER del final hasta el COMMIT.
-- lock_timeout de 2 s: si un alta tiene la política tomada, la migración falla y se reintenta; no
-- queda ninguna espera cruzada, porque nada de lo que la migración toma antes lo pide un alta.
-- Revertir: DROP TRIGGER trg_empleados_vinculo_cliente y trg_empleados_vinculo_cliente_borrado ON
-- empleados; DROP FUNCTION
-- _empleados_vinculo_cliente(); DROP TABLE empleado_cliente_vinculos; ALTER TABLE politicas_comerciales
-- DROP COLUMN venta_empleados_cuenta_metas; DROP FUNCTION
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
     OR to_regclass('public.empleado_cliente_vinculos') IS NOT NULL
     OR to_regprocedure('public._empleados_vinculo_cliente()') IS NOT NULL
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

-- 5 · D1: la historia de los vínculos entre fichas y clientes
CREATE TABLE public.empleado_cliente_vinculos (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  empleado_id bigint REFERENCES public.empleados(id) ON DELETE SET NULL,
  -- Sin FK a clientes, a propósito (los locks del encabezado): sale de empleados.cliente_id.
  cliente_id  bigint NOT NULL,
  desde       date NOT NULL,
  hasta       date,
  CONSTRAINT empleado_cliente_vinculos_periodo CHECK (hasta IS NULL OR hasta >= desde)
);
CREATE INDEX empleado_cliente_vinculos_cliente_idx ON public.empleado_cliente_vinculos (cliente_id);
-- Un período abierto por ficha (empleados.cliente_id es uno).
CREATE UNIQUE INDEX empleado_cliente_vinculos_abierto_uidx
  ON public.empleado_cliente_vinculos (empleado_id) WHERE hasta IS NULL;
ALTER TABLE public.empleado_cliente_vinculos ENABLE ROW LEVEL SECURITY;
-- Sólo de server: sin policy y sin grants (la lee _es_venta_a_empleado; la escribe el trigger).
REVOKE ALL ON TABLE public.empleado_cliente_vinculos FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.empleado_cliente_vinculos IS
  '#1727 (D1, decisión del dueño 02/12): desde cuándo y hasta cuándo un cliente estuvo vinculado a una ficha de empleado. desde inclusive, hasta exclusive (NULL: vigente). Una boleta es venta a empleados si su fecha cae adentro. La mantiene trg_empleados_vinculo_cliente. Tabla de server.';

CREATE FUNCTION public._empleados_vinculo_cliente()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = public, pg_temp
AS $function$
DECLARE
  v_hoy date := public._tablero_hoy();  -- #1250: el día argentino
BEGIN
  -- Se borra la ficha: su período abierto se cierra hoy (BEFORE DELETE; después la FK lo deja sin ficha).
  IF TG_OP = 'DELETE' THEN
    UPDATE public.empleado_cliente_vinculos
       SET hasta = GREATEST(desde, v_hoy)  -- se borra la ficha
     WHERE empleado_id = OLD.id AND hasta IS NULL;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.cliente_id IS NOT DISTINCT FROM NEW.cliente_id THEN
    RETURN NULL;
  END IF;
  -- Desvincular o cambiar el cliente: el período abierto se cierra hoy.
  IF TG_OP = 'UPDATE' AND OLD.cliente_id IS NOT NULL THEN
    UPDATE public.empleado_cliente_vinculos
       SET hasta = GREATEST(desde, v_hoy)
     WHERE empleado_id = OLD.id AND hasta IS NULL;
  END IF;
  -- Vincular: un período nuevo desde hoy.
  IF NEW.cliente_id IS NOT NULL THEN
    INSERT INTO public.empleado_cliente_vinculos (empleado_id, cliente_id, desde)
    VALUES (NEW.id, NEW.cliente_id, v_hoy);
  END IF;
  RETURN NULL;
END
$function$;
-- Función de trigger: no necesita EXECUTE para nadie.
REVOKE ALL ON FUNCTION public._empleados_vinculo_cliente() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._empleados_vinculo_cliente() TO service_role;

-- La carga inicial: el vínculo vigente de cada ficha, desde su último cambio a ese cliente en
-- audit_logs (el día argentino); sin auditoría, desde el alta de la ficha.
INSERT INTO public.empleado_cliente_vinculos (empleado_id, cliente_id, desde)
SELECT e.id, e.cliente_id,
       COALESCE((SELECT (a.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
                   FROM public.audit_logs a
                  WHERE a.tabla = 'empleados' AND a.registro_id = e.id::text
                    AND a.new_data->>'cliente_id' = e.cliente_id::text
                    AND a.old_data->>'cliente_id' IS DISTINCT FROM a.new_data->>'cliente_id'
                  ORDER BY a.created_at DESC
                  LIMIT 1),
                (e.created_at AT TIME ZONE 'America/Argentina/Buenos_Aires')::date)
  FROM public.empleados e
 WHERE e.cliente_id IS NOT NULL
 ORDER BY e.id;

CREATE TRIGGER trg_empleados_vinculo_cliente
  AFTER INSERT OR UPDATE OF cliente_id ON public.empleados
  FOR EACH ROW EXECUTE FUNCTION public._empleados_vinculo_cliente();
CREATE TRIGGER trg_empleados_vinculo_cliente_borrado
  BEFORE DELETE ON public.empleados
  FOR EACH ROW EXECUTE FUNCTION public._empleados_vinculo_cliente();

-- 4 · la configuración, al final (el ACCESS EXCLUSIVE dura hasta el COMMIT, que viene enseguida)
ALTER TABLE public.politicas_comerciales
  ADD COLUMN venta_empleados_cuenta_metas boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.politicas_comerciales.venta_empleados_cuenta_metas IS
  '#1727 (decisión del dueño 02/12): si la venta a empleados (_es_venta_a_empleado) cuenta para las metas. Por defecto no. Lo pagado con adelanto nunca cuenta (Com-B7). Reservada: la da politica_comercial_reservada() y la cambia el admin (actualizar_venta_empleados_cuenta_metas).';
-- Reservada: authenticated lee la tabla columna por columna y esta no se le concede.

COMMIT;
