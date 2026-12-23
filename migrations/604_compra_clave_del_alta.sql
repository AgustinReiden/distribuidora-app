-- =========================================================================
-- 604 · LA MISMA COMPRA NO SE GUARDA DOS VECES (07-4)
--
-- Si se perdía la respuesta de registrar_compra_completa (corte de red, doble toque), el
-- reintento cargaba la compra otra vez: el doble de stock, de plata y otro promedio. Ahora el
-- alta lleva la clave del formulario, como gastos, empleados y canjes (altas_por_clave).
--
-- 1 · registrar_compra_completa recibe `p_clave uuid DEFAULT NULL`. La misma clave con lo mismo
--     es un reintento: devuelve la compra ya guardada, con `replay: true`, y no toca nada. La
--     misma clave con otra cosa, de otra operación, de otra persona o de otra sucursal se
--     rechaza con el motivo; y si la compra del primer intento se anuló, no se carga de nuevo
--     (decisión del dueño, 22/12). Si está cancelada porque le cambiaron el proveedor, la mercadería
--     sigue en la que la reemplazó: el motivo dice cuál es. El reintento dice además si la compra ya
--     tiene vencimientos (`con_lotes`), para que la app no pise los que se corrigieron en el medio.
--     Un rechazo de una compra que sí entró (otro contenido, otro proveedor, o no se encuentra)
--     lleva `ya_entro: true`: la app no la da por no cargada. La anulada no lo lleva.
--     Dos intentos a la vez esperan en la PK de altas_por_clave.
--     Un intento rechazado no gasta la clave: corregido, entra con la misma.
--     El cuerpo del alta no se toca: pasa a llamarse _registrar_compra_completa (sólo del
--     server) y la que llama la app es un envoltorio, como guardar_gasto y _guardar_gasto.
--     Un cambio en la lógica del alta va en la de guion bajo.
--     Una sola firma: con dos, PostgREST no sabe cuál llamar (PGRST203). Un bundle viejo manda
--     los parámetros de siempre por nombre, entra en la nueva sin clave y guarda como hoy.
--     El contenido no mira el `concepto_id` de los cargos: un concepto nuevo que no se pudo
--     crear en el primer intento y sí en el segundo es la misma compra.
-- 2 · sincronizar_lotes_compra: el encargado que repite los vencimientos que la compra ya tiene
--     no recibe un error (es el reintento de su alta) y no cambia nada. Cambiarlos sigue siendo
--     del admin.
--
-- Se aplica ANTES de publicar el front, que manda `p_clave`. Se aplica en LF.
-- Ensayo: scripts/test-compras-clave-del-alta.sql. Concurrencia:
-- scripts/concurrencia/compra-clave-doble-toque.sh.
--
-- Revertir: alcanza con republicar el front de antes. No manda la clave y la función de 22
-- parámetros la acepta sin ella, así que la base puede quedar como está. Deshacer la base es
-- aparte y después, cuando no queden celulares con el front nuevo (manda `p_clave`, y sin esta
-- función no podría registrar compras), y todo en una sola transacción: DROP FUNCTION de la de 22
-- parámetros, ALTER FUNCTION _registrar_compra_completa RENAME TO registrar_compra_completa, GRANT
-- EXECUTE a authenticated, y el ancla de abajo al revés.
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
-- Premisas: los cuerpos vivos son los que se leyeron, y hay una sola alta.
-- ---------------------------------------------------------------------------
DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.registrar_compra_completa(bigint,character varying,character varying,date,numeric,numeric,numeric,numeric,character varying,text,uuid,jsonb,character varying,numeric,numeric,numeric,numeric,jsonb,jsonb,numeric,text)', '3c30b8b8f6fb6135ee6c5704a85eb82a'),
    ('public.sincronizar_lotes_compra(bigint,jsonb)', 'b998975ddf3aff9038150fc583d0acdf')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig 604 · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig 604 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
         AND proname IN ('registrar_compra_completa', '_registrar_compra_completa')) <> 1 THEN
    RAISE EXCEPTION 'mig 604 · se esperaba una sola registrar_compra_completa';
  END IF;
END
$premisas$;

-- ---------------------------------------------------------------------------
-- altas_por_clave admite la operación 'compra' (se suma a las que haya).
-- ---------------------------------------------------------------------------
DO $ops$
DECLARE
  v_def text;
  v_ops text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO v_def FROM pg_constraint
   WHERE conrelid = 'public.altas_por_clave'::regclass AND conname = 'altas_por_clave_operacion_check';
  SELECT array_agg(m[1] ORDER BY n) INTO v_ops
    FROM regexp_matches(v_def, '''([^'']+)''::text', 'g') WITH ORDINALITY AS x(m, n);
  IF v_ops IS NULL THEN
    RAISE EXCEPTION 'mig 604 · no se pudo leer el CHECK de operaciones de altas_por_clave: %', v_def;
  END IF;
  IF 'compra' = ANY (v_ops) THEN
    RETURN;
  END IF;
  ALTER TABLE public.altas_por_clave DROP CONSTRAINT altas_por_clave_operacion_check;
  EXECUTE format('ALTER TABLE public.altas_por_clave ADD CONSTRAINT altas_por_clave_operacion_check '
                 'CHECK (operacion = ANY (ARRAY[%s]))',
                 (SELECT string_agg(quote_literal(o) || '::text', ', ' ORDER BY n)
                    FROM unnest(v_ops || 'compra'::text) WITH ORDINALITY AS u(o, n)));
END
$ops$;

-- =========================================================================
-- 1 · El alta con la clave del formulario.
-- =========================================================================
ALTER FUNCTION public.registrar_compra_completa(
  bigint, character varying, character varying, date, numeric, numeric, numeric, numeric, character varying, text, uuid,
  jsonb, character varying, numeric, numeric, numeric, numeric, jsonb, jsonb, numeric, text)
  RENAME TO _registrar_compra_completa;

REVOKE ALL ON FUNCTION public._registrar_compra_completa(
  bigint, character varying, character varying, date, numeric, numeric, numeric, numeric, character varying, text, uuid,
  jsonb, character varying, numeric, numeric, numeric, numeric, jsonb, jsonb, numeric, text)
  FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public.registrar_compra_completa(
  p_proveedor_id       bigint,
  p_proveedor_nombre   character varying,
  p_numero_factura     character varying,
  p_fecha_compra       date,
  p_subtotal           numeric,
  p_iva                numeric,
  p_otros_impuestos    numeric,
  p_total              numeric,
  p_forma_pago         character varying,
  p_notas              text,
  p_usuario_id         uuid,
  p_items              jsonb,
  p_tipo_factura       character varying DEFAULT 'FC',
  p_impuestos_internos numeric DEFAULT 0,
  p_percepcion_iva     numeric DEFAULT 0,
  p_percepcion_iibb    numeric DEFAULT 0,
  p_no_gravado         numeric DEFAULT 0,
  p_cargos             jsonb DEFAULT '[]'::jsonb,
  p_ii_declarado       jsonb DEFAULT '{}'::jsonb,
  p_bonificaciones     numeric DEFAULT 0,
  p_letra_comprobante  text DEFAULT NULL,
  p_clave              uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_suc       bigint := public.current_sucursal_id();
  v_con_clave boolean;
  v_contenido text;
  v_previa    public.altas_por_clave%ROWTYPE;
  v_estado    text;
  v_notas     text;
  v_compra    bigint;
  v_sigue     bigint;
  v_r         jsonb;
BEGIN
  -- Sin clave (un PWA de antes), como siempre. Quien no puede cargar compras tampoco usa la
  -- clave: el alta lo rechaza con su motivo.
  v_con_clave := p_clave IS NOT NULL AND v_suc IS NOT NULL AND public.es_encargado_o_admin()
                 AND p_usuario_id IS NOT DISTINCT FROM auth.uid();

  IF v_con_clave THEN
    v_contenido := md5(jsonb_build_array(
      p_proveedor_id, p_proveedor_nombre, p_numero_factura, p_fecha_compra, p_subtotal, p_iva, p_otros_impuestos,
      p_total, p_forma_pago, p_notas, p_items, p_tipo_factura, p_impuestos_internos, p_percepcion_iva,
      p_percepcion_iibb, p_no_gravado, p_ii_declarado, p_bonificaciones, p_letra_comprobante,
      -- Sin el id del concepto: el alta del concepto puede haber fallado sólo en el primer intento.
      CASE WHEN jsonb_typeof(p_cargos) = 'array' THEN
        (SELECT jsonb_agg(CASE WHEN jsonb_typeof(c.e) = 'object' THEN c.e - 'concepto_id' ELSE c.e END ORDER BY c.n)
           FROM jsonb_array_elements(p_cargos) WITH ORDINALITY AS c(e, n))
      ELSE p_cargos END)::text);

    INSERT INTO altas_por_clave (clave, operacion, usuario_id, sucursal_id, contenido)
    VALUES (p_clave, 'compra', auth.uid(), v_suc, v_contenido)
    ON CONFLICT (clave) DO NOTHING;

    IF NOT FOUND THEN
      -- Los rechazos van como los del alta: {success: false, error}. `ya_entro` dice que la compra
      -- está cargada, o pudo estarlo: la app no la da por no cargada.
      SELECT * INTO v_previa FROM altas_por_clave WHERE clave = p_clave;
      IF v_previa.operacion IS DISTINCT FROM 'compra' OR v_previa.usuario_id IS DISTINCT FROM auth.uid()
         OR v_previa.sucursal_id IS DISTINCT FROM v_suc THEN
        RETURN jsonb_build_object('success', false, 'error',
          'Esta clave de alta ya se usó para otra operación: recargá la página e intentá de nuevo.');
      END IF;
      IF v_previa.contenido <> v_contenido THEN
        RETURN jsonb_build_object('success', false, 'ya_entro', true, 'error',
          'Esta compra ya se cargó con el intento anterior y lo que mandaste ahora es distinto: cerrá esta ventana y corregila desde Compras.');
      END IF;
      v_compra := v_previa.entidad_id;
      SELECT estado, notas INTO v_estado, v_notas FROM compras WHERE id = v_compra AND sucursal_id = v_suc;
      IF v_estado IS NULL THEN
        RETURN jsonb_build_object('success', false, 'ya_entro', true, 'error',
          'Esta compra ya se había cargado con el intento anterior y no se encuentra: revisá Compras antes de cargarla de nuevo.');
      END IF;
      -- cambiar_proveedor_compra cancela la compra y la clona; cuál la reemplaza queda sólo en las
      -- notas. Se sigue hasta la última: la nueva siempre tiene un id mayor, así que termina.
      WHILE v_estado = 'cancelada' LOOP
        v_sigue := substring(v_notas FROM ' -> reemplazada por compra #([0-9]{1,18}) \(')::bigint;
        EXIT WHEN v_sigue IS NULL OR v_sigue <= v_compra
               OR NOT EXISTS (SELECT 1 FROM compras WHERE id = v_sigue AND sucursal_id = v_suc);
        v_compra := v_sigue;
        SELECT estado, notas INTO v_estado, v_notas FROM compras WHERE id = v_compra AND sucursal_id = v_suc;
      END LOOP;
      IF v_estado = 'cancelada' THEN
        RETURN jsonb_build_object('success', false, 'error', format(
          'Esta compra ya había quedado cargada (la #%s) y después se anuló: no se carga de nuevo. Si hay que cargarla igual, descartá este borrador y hacé una compra nueva.',
          v_compra));
      END IF;
      IF v_compra <> v_previa.entidad_id THEN
        RETURN jsonb_build_object('success', false, 'ya_entro', true, 'error', format(
          'Esta compra ya había quedado cargada y después se le cambió el proveedor: ahora es la #%s. No la cargues de nuevo: descartá este borrador.',
          v_compra));
      END IF;
      RETURN jsonb_build_object('success', true, 'compra_id', v_compra, 'replay', true,
        -- Los que quedaron sólo para la traza no son vencimientos de la compra (mig 338).
        'con_lotes', EXISTS (SELECT 1 FROM producto_lotes l
                              WHERE l.compra_id = v_compra AND l.sucursal_id = v_suc AND NOT l.solo_traza));
    END IF;
  END IF;

  v_r := public._registrar_compra_completa(
    p_proveedor_id => p_proveedor_id, p_proveedor_nombre => p_proveedor_nombre, p_numero_factura => p_numero_factura,
    p_fecha_compra => p_fecha_compra, p_subtotal => p_subtotal, p_iva => p_iva, p_otros_impuestos => p_otros_impuestos,
    p_total => p_total, p_forma_pago => p_forma_pago, p_notas => p_notas, p_usuario_id => p_usuario_id,
    p_items => p_items, p_tipo_factura => p_tipo_factura, p_impuestos_internos => p_impuestos_internos,
    p_percepcion_iva => p_percepcion_iva, p_percepcion_iibb => p_percepcion_iibb, p_no_gravado => p_no_gravado,
    p_cargos => p_cargos, p_ii_declarado => p_ii_declarado, p_bonificaciones => p_bonificaciones,
    p_letra_comprobante => p_letra_comprobante);

  IF v_con_clave THEN
    IF COALESCE((v_r->>'success')::boolean, false) THEN
      UPDATE altas_por_clave SET entidad_id = (v_r->>'compra_id')::bigint WHERE clave = p_clave;
    ELSE
      -- El alta se rechazó devolviendo el motivo: la clave no se gasta.
      DELETE FROM altas_por_clave WHERE clave = p_clave;
    END IF;
  END IF;

  RETURN v_r;
END
$function$;

REVOKE ALL ON FUNCTION public.registrar_compra_completa(
  bigint, character varying, character varying, date, numeric, numeric, numeric, numeric, character varying, text, uuid,
  jsonb, character varying, numeric, numeric, numeric, numeric, jsonb, jsonb, numeric, text, uuid)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.registrar_compra_completa(
  bigint, character varying, character varying, date, numeric, numeric, numeric, numeric, character varying, text, uuid,
  jsonb, character varying, numeric, numeric, numeric, numeric, jsonb, jsonb, numeric, text, uuid)
  TO authenticated, service_role;

-- =========================================================================
-- 2 · sincronizar_lotes_compra: repetir los mismos vencimientos no es cambiarlos.
-- =========================================================================
DO $lotes$
DECLARE
  v_def   text := pg_get_functiondef('public.sincronizar_lotes_compra(bigint,jsonb)'::regprocedure);
  v_ancla text := $a$                  WHERE l.compra_id = p_compra_id AND l.sucursal_id = v_sucursal) THEN
    RAISE EXCEPTION 'La compra % ya tiene vencimientos: cambiarlos es editar la compra, y eso lo hace un admin.', p_compra_id;$a$;
  v_nuevo text := $n$                  WHERE l.compra_id = p_compra_id AND l.sucursal_id = v_sucursal) THEN
    -- mig 604 (07-4): los mismos que ya tiene (producto, fecha y cantidad) son el reintento
    -- de su alta: no hay nada que cambiar.
    IF (SELECT jsonb_object_agg(x.k, x.c)
          FROM (SELECT COALESCE((e->>'producto_id')::bigint || '|' || (e->>'fecha_vencimiento')::date, '') AS k,
                       SUM((e->>'cantidad')::integer) AS c
                  FROM jsonb_array_elements(COALESCE(p_lotes, '[]'::jsonb)) e GROUP BY 1) x)
       IS NOT DISTINCT FROM
       (SELECT jsonb_object_agg(x.k, x.c)
          FROM (SELECT l.producto_id || '|' || l.fecha_vencimiento AS k, SUM(l.cantidad) AS c
                  FROM public.producto_lotes l
                 WHERE l.compra_id = p_compra_id AND l.sucursal_id = v_sucursal AND NOT l.solo_traza
                 GROUP BY 1) x) THEN
      RETURN jsonb_build_object('ok', true, 'lotes', 0, 'warning_clamp', '[]'::jsonb);
    END IF;
    RAISE EXCEPTION 'La compra % ya tiene vencimientos: cambiarlos es editar la compra, y eso lo hace un admin.', p_compra_id;$n$;
BEGIN
  IF (length(v_def) - length(replace(v_def, v_ancla, ''))) / length(v_ancla) <> 1 THEN
    RAISE EXCEPTION 'mig 604 · sincronizar_lotes_compra: el ancla no aparece una sola vez';
  END IF;
  -- 531 (B15): el CREATE OR REPLACE lleva la cláusula SET; sin ella la borraría.
  IF position(E' SET search_path TO ''public'', ''pg_temp''\n' IN v_def) = 0 THEN
    RAISE EXCEPTION 'mig 604 · sincronizar_lotes_compra: no encuentro su search_path';
  END IF;
  EXECUTE replace(v_def, v_ancla, v_nuevo);
END
$lotes$;

-- ---------------------------------------------------------------------------
-- Verificación: una firma de cada una, quién las ejecuta y que el alta no cambió.
-- ---------------------------------------------------------------------------
DO $verificar$
DECLARE
  v_alta oid;
  v_impl oid;
BEGIN
  SELECT oid INTO STRICT v_alta FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = 'registrar_compra_completa';
  SELECT oid INTO STRICT v_impl FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname = '_registrar_compra_completa';
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid = v_impl) <> '3c30b8b8f6fb6135ee6c5704a85eb82a' THEN
    RAISE EXCEPTION 'mig 604 · el cuerpo del alta cambió';
  END IF;
  IF NOT has_function_privilege('authenticated', v_alta, 'EXECUTE') OR has_function_privilege('anon', v_alta, 'EXECUTE')
     OR has_function_privilege('authenticated', v_impl, 'EXECUTE') OR has_function_privilege('anon', v_impl, 'EXECUTE') THEN
    RAISE EXCEPTION 'mig 604 · los permisos del alta no quedaron como se esperaba';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.sincronizar_lotes_compra(bigint,jsonb)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.sincronizar_lotes_compra(bigint,jsonb)', 'EXECUTE') THEN
    RAISE EXCEPTION 'mig 604 · los permisos de sincronizar_lotes_compra cambiaron';
  END IF;
END
$verificar$;

COMMIT;
