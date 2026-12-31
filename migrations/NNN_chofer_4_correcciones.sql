-- =========================================================================
-- NNN · chofer 4 · Corregir una parada después de «Terminar parada»
--
-- El chofer dice cómo fue de verdad (pedir_correccion_parada) y no cambia nada hasta que la oficina lo mira
-- (resolver_correccion_parada). Si mueve plata la acepta sólo un administrador; si no, también un encargado. Rechazarla,
-- con el motivo, cualquiera de los dos. Decisiones del dueño del 30/12.
--
-- ACEPTAR deshace lo que hizo la parada y la vuelve a aplicar con lo corregido, con las mismas piezas que
-- terminar_parada, en su día y en la misma fila:
--   1. anula el cobro entero (_cobro_anular) antes de tocar la mercadería: si no, la salvedad nueva lo recorta y la
--      caja queda con menos de lo que el chofer tiene;
--   2. si cambió la mercadería o la entrega, anula las salvedades de la parada y revierte la entrega o el «no se
--      pudo entregar»;
--   3. aplica lo corregido.
-- Todo o nada: si algo no se puede (la caja cerrada, una transferencia que entró, un regalo que habría que devolver,
-- la oficina ya tocó ese cobro), se rechaza con el motivo y la corrección sigue pendiente. Sólo toca lo suyo: lo que la
-- oficina cobró en la misma boleta queda.
--
-- anular_salvedad se parte en dos: la regla de quién (sólo un administrador) queda en anular_salvedad, y el cuerpo pasa
-- a anular_salvedad_impl, que es de server. Sin eso, un encargado no podría aceptar una corrección sin plata. El cuerpo no
-- cambia: se toma del que está, por texto, y se le saca el control del rol.
--
-- ORDEN DE LOCKS: las salvedades que se deshacen (las de la parada y las que recortaron su cobro), por id → el de
-- _parada_tomar → la parada → la corrección. anular_salvedad también empieza por la salvedad.
--
-- PREMISAS: el md5 de anular_salvedad y de auditoria_funciones_pedido_items_sin_piso.
-- ENSAYO: scripts/test-chofer-parada.sql. Cruce: scripts/concurrencia/chofer-cruces.sh (X7).
--
-- Revertir: volver anular_salvedad y auditoria_funciones_pedido_items_sin_piso a su cuerpo anterior (están en el ledger),
-- _vuelta_correcciones al de la chofer 2, y DROP de pedir_correccion_parada, resolver_correccion_parada, _correccion_mirar,
-- _correccion_huella, _parada_deshacer_entrega, _parada_renglones, _parada_visto_con y anular_salvedad_impl.
-- =========================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';

DO $lf$
DECLARE
  r record;
  v text;
BEGIN
  IF position(E'\r' in current_query()) > 0 THEN
    RAISE EXCEPTION 'el texto de la migración trae CRLF: aplicarla desde la versión LF';
  END IF;
  IF to_regprocedure('public._cobro_anular(bigint,bigint,text,bigint[],bigint[])') IS NULL THEN
    RAISE EXCEPTION 'mig NNN chofer 4 · falta la chofer 3';
  END IF;
  FOR r IN SELECT * FROM (VALUES
    ('public.anular_salvedad(bigint,text,text)', '5537270eabb8571ffc4608050ed3e3ee'),
    ('public.auditoria_funciones_pedido_items_sin_piso()', 'f20a76f63d278814f8dca1efa569ebbc')
  ) AS t(f, h) LOOP
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = to_regprocedure(r.f);
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig NNN chofer 4 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
END
$lf$;

-- ---------------------------------------------------------------------------
-- 1 · anular_salvedad: quién puede, por un lado; qué hace, por el otro.
-- ---------------------------------------------------------------------------
DO $partir$
DECLARE
  v_def text := pg_get_functiondef('public.anular_salvedad(bigint,text,text)'::regprocedure);
  r     record;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('CREATE OR REPLACE FUNCTION public.anular_salvedad(', 'CREATE FUNCTION public.anular_salvedad_impl('),
    (E' SECURITY DEFINER\n', ''),
    ($viejo$  /* mig 252: SOLO ADMIN, y a proposito: anular restituye la linea, recalcula
     los totales y revierte la merma. Resolver, que no mueve nada, lo puede el
     encargado. El espejo en la UI es `puedeAnularSalvedad`.

     Y de paso, lo que hace que esta funcion pueda existir: mas abajo le inserta
     un pedido_item a un pedido YA ENTREGADO. Eso lo prohibe
     `pedido_items_guard_estado`, y pasa por un solo motivo: esta funcion es
     SECURITY DEFINER y es de postgres, asi que el guard la ve con
     current_user <> 'authenticated' y la deja pasar. Si alguien le saca el
     SECURITY DEFINER, anular deja de funcionar para las salvedades cuya linea
     habia quedado en cero. El ensayo de la 252 se pone rojo si eso pasa. */
  IF NOT es_admin() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Solo admin');
  END IF;
$viejo$, $nuevo$  -- Quién puede lo decide el que la llama: anular_salvedad (sólo un admin) o una corrección de una parada
  -- (resolver_correccion_parada). Los dos son SECURITY DEFINER, y tienen que serlo: más abajo se le agrega un renglón a
  -- un pedido ya entregado, y pedido_items_guard_estado se lo rechaza a 'authenticated'.
$nuevo$)
  ) AS t(de, a) LOOP
    IF (length(v_def) - length(replace(v_def, r.de, ''))) / length(r.de) <> 1 THEN
      RAISE EXCEPTION 'mig NNN chofer 4 · anular_salvedad no tiene una sola vez: %', left(r.de, 60);
    END IF;
    v_def := replace(v_def, r.de, r.a);
  END LOOP;
  EXECUTE v_def;
END
$partir$;
COMMENT ON FUNCTION public.anular_salvedad_impl(bigint, text, text) IS
  'El cuerpo de anular_salvedad, sin mirar quién. Sólo de server: la llaman anular_salvedad y las correcciones de una parada. Los cambios a cómo se anula una salvedad van acá.';
REVOKE ALL ON FUNCTION public.anular_salvedad_impl(bigint, text, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.anular_salvedad(p_salvedad_id bigint, p_notas text DEFAULT NULL::text, p_destino_cobro text DEFAULT NULL::text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF public.current_sucursal_id() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'No se pudo determinar la sucursal activa');
  END IF;
  /* mig 252: SOLO ADMIN, y a propósito: anular restituye la línea, recalcula los totales y revierte la merma.
     Resolver, que no mueve nada, lo puede el encargado. El espejo en la UI es `puedeAnularSalvedad`.
     Tiene que ser SECURITY DEFINER: el cuerpo (anular_salvedad_impl) le agrega un renglón a un pedido ya entregado. */
  IF NOT public.es_admin() THEN
    RETURN jsonb_build_object('success', false, 'error', 'Solo admin');
  END IF;
  RETURN public.anular_salvedad_impl(p_salvedad_id, p_notas, p_destino_cobro);
END
$function$;

-- PRECIO-A: la excepción sigue siendo la misma función, con su nombre nuevo.
DO $piso$
DECLARE
  v_def text := pg_get_functiondef('public.auditoria_funciones_pedido_items_sin_piso()'::regprocedure);
  v_de  text := '''anular_salvedad''';
BEGIN
  IF (length(v_def) - length(replace(v_def, v_de, ''))) / length(v_de) <> 1 THEN
    RAISE EXCEPTION 'mig NNN chofer 4 · auditoria_funciones_pedido_items_sin_piso no nombra a anular_salvedad una sola vez';
  END IF;
  EXECUTE replace(v_def, v_de, '''anular_salvedad_impl''');
END
$piso$;

-- ---------------------------------------------------------------------------
-- 2 · Qué cambia una corrección, y si mueve plata.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._parada_renglones(p_no_entregado jsonb, p_mapa jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Lo que no se entregó, con el número que cada renglón tiene hoy.
  SELECT COALESCE(jsonb_agg(jsonb_build_object('pedido_item_id', x.item, 'cantidad', x.cant, 'motivo', x.motivo) ORDER BY x.item, x.motivo), '[]'::jsonb)
    FROM (SELECT COALESCE(p_mapa->>(e->>'pedido_item_id'), e->>'pedido_item_id')::bigint AS item, e->>'motivo' AS motivo, sum((e->>'cantidad')::integer) AS cant
            FROM jsonb_array_elements(p_no_entregado) e GROUP BY 1, 2) x;
$function$;
REVOKE ALL ON FUNCTION public._parada_renglones(jsonb, jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._parada_visto_con(p_visto jsonb, p_mapa jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- Lo que veía el teléfono, con los mismos renglones por su número de hoy.
  SELECT jsonb_set(p_visto, '{boletas}', (
    SELECT jsonb_agg(jsonb_set(b, '{renglones}', (
             SELECT COALESCE(jsonb_agg(i || jsonb_build_object('id', COALESCE(p_mapa->>(i->>'id'), i->>'id')::bigint) ORDER BY n), '[]'::jsonb)
               FROM jsonb_array_elements(b->'renglones') WITH ORDINALITY e(i, n))) ORDER BY m)
      FROM jsonb_array_elements(p_visto->'boletas') WITH ORDINALITY x(b, m)));
$function$;
REVOKE ALL ON FUNCTION public._parada_visto_con(jsonb, jsonb) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._parada_credito_suelto(p_parada_id bigint)
RETURNS TABLE(pago_id bigint, monto numeric)
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- El saldo a favor que pagaba la boleta y que soltó la parada al bajarle el total, si sigue suelto. El que soltó un
  -- administrador a propósito, antes o después, no vuelve solo.
  SELECT g.id, g.monto
    FROM public.paradas_terminadas p
    JOIN public.pagos g ON g.cliente_id = p.cliente_id AND g.sucursal_id = p.sucursal_id AND g.pedido_id IS NULL
   WHERE p.id = p_parada_id AND p.entrega = 'aplicada' AND p.resultado = 'entregado' AND p.antes->'soltados' @> to_jsonb(g.id)
   ORDER BY g.fecha, g.id;
$function$;
REVOKE ALL ON FUNCTION public._parada_credito_suelto(bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._credito_a_boleta(p_pagos bigint[], p_pedido_id bigint, p_tope numeric)
RETURNS numeric
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_queda numeric := p_tope;
  g       record;
BEGIN
  -- Le devuelve a una boleta el saldo a favor que la pagaba, hasta p_tope y lo que debe. Con todo tomado. Es una imputación
  -- a una boleta elegida: la hace sólo un administrador (#1728), y una corrección que llega acá mueve plata.
  FOR g IN SELECT p.id, p.monto FROM pagos p WHERE p.id = ANY (p_pagos) AND p.pedido_id IS NULL ORDER BY p.fecha, p.id LOOP
    v_queda := LEAST(v_queda, COALESCE((SELECT o.total - COALESCE(o.monto_pagado, 0) FROM pedidos o WHERE o.id = p_pedido_id AND o.estado NOT IN ('cancelado', 'anulado')), 0));
    EXIT WHEN v_queda <= 0.005;
    v_queda := v_queda - (public.imputar_credito_a_pedido_impl(g.id, p_pedido_id, LEAST(g.monto, v_queda))->>'monto_imputado')::numeric;
  END LOOP;
  RETURN p_tope - v_queda;
END
$function$;
REVOKE ALL ON FUNCTION public._credito_a_boleta(bigint[], bigint, numeric) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._correccion_mirar(p_correccion_id bigint)
RETURNS TABLE(cambia_entrega boolean, cambia_cobro boolean, mueve_plata boolean, cobro_id bigint, revisar_id bigint, fecha_cobro date, como text)
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- como: qué fue del cobro de la parada. no_hubo · revisar (está para revisar) · descartado (era la plata que ya había
  -- cargado la oficina) · anulado (no queda nada) · cobrado (está como lo cargó el teléfono) · cambiado (la oficina le tocó
  -- el monto, la forma, el día o la caja, una parte pasó a otro cliente, o le sacó plata un rechazo que no es de esta parada,
  -- de otra boleta o de ésta: cargarlo de nuevo entero la haría aparecer otra vez).
  WITH k AS (
    SELECT p.*, c.propuesta AS q,
           c.propuesta IS NULL OR c.propuesta->>'resultado' <> p.resultado OR c.propuesta->'no_entregado' <> p.no_entregado AS ce,
           c.propuesta IS NULL OR c.propuesta->'cobro' <> p.cobro AS cc
      FROM public.paradas_correcciones c JOIN public.paradas_terminadas p ON p.id = c.parada_id
     WHERE c.id = p_correccion_id
  ), v AS (
    SELECT x.* FROM k JOIN public.cobros_para_revisar x ON x.parada_id = k.id AND x.estado <> 'corregido' ORDER BY x.id DESC LIMIT 1
  ), co AS (
    -- La fecha con que se cargó: uno aceptado con su caja ya cerrada entró en la de otro día, y se corrige en esa.
    SELECT COALESCE(v.cobro_id, k.cobro_id) AS id, COALESCE(v.fecha_cobro, k.cobro_fecha, k.dia) AS fecha FROM k LEFT JOIN v ON true
  ), plata AS (
    -- Lo que queda de él y lo que las salvedades le recortaron, por forma de pago.
    SELECT z.forma, sum(z.plata) AS plata, bool_and(z.igual) AS igual FROM co CROSS JOIN k CROSS JOIN LATERAL (
      SELECT g.forma_pago::text AS forma, g.monto + g.redondeo AS plata, g.cobrado_por = k.chofer_id AND g.fecha = co.fecha AND g.cliente_id = k.cliente_id AS igual
        FROM public.pagos g WHERE g.id = ANY (public._cobro_pagos(co.id, k.sucursal_id))
      UNION ALL
      SELECT r.recorte->>'forma_pago', (r.recorte->>'monto')::numeric + COALESCE((r.recorte->>'redondeo')::numeric, 0),
             -- Los suyos no cuentan: los aplica siempre _parada_entregar, y antes de cargar el cobro (_parada_entrega_primero).
             r.salvedad_id = ANY (k.salvedades)
        FROM public._cobro_recortes(co.id, k.sucursal_id) r) z
     GROUP BY z.forma
  )
  SELECT k.ce, k.cc,
         (k.ce OR k.cc) AND (k.cobro->>'tipo' = 'pago' OR COALESCE(k.q->'cobro'->>'tipo' = 'pago', false))
           OR k.ce AND (EXISTS (SELECT 1 FROM public.pedidos o WHERE o.id = k.pedido_id AND o.sucursal_id = k.sucursal_id AND o.monto_pagado > 0)
                        -- Rechazarla entera le sacó a la boleta lo que tenía pago: deshacerlo se lo devuelve (y a la caja).
                        OR EXISTS (SELECT 1 FROM public.salvedades_items s WHERE s.id = ANY (k.salvedades) AND s.estado_resolucion <> 'anulada'
                                                                             AND jsonb_array_length(COALESCE(s.cobro_recortado, '[]'::jsonb)) > 0)
                        OR EXISTS (SELECT 1 FROM public._parada_credito_suelto(k.id))),
         co.id, v.id, co.fecha,
         CASE WHEN k.cobro->>'tipo' <> 'pago' THEN 'no_hubo'
              WHEN v.estado = 'pendiente' THEN 'revisar'
              WHEN v.estado = 'descartado' THEN 'descartado'
              WHEN NOT EXISTS (SELECT 1 FROM plata) THEN 'anulado'
              WHEN (SELECT bool_and(igual) FROM plata)
                   AND (SELECT jsonb_object_agg(forma, plata) FROM plata)
                       = (SELECT jsonb_object_agg(m.forma, m.monto)
                            FROM (SELECT e->>'forma_pago' AS forma, sum((e->>'monto')::numeric) AS monto FROM jsonb_array_elements(k.cobro->'metodos') e GROUP BY 1) m)
                THEN 'cobrado'
              ELSE 'cambiado' END
    FROM k CROSS JOIN co LEFT JOIN v ON true;
$function$;
REVOKE ALL ON FUNCTION public._correccion_mirar(bigint) FROM PUBLIC, anon, authenticated;

CREATE FUNCTION public._correccion_huella(p_correccion_id bigint)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- La de la parada (las boletas, los pagos, las cajas), más lo que se está por cambiar.
  SELECT md5(concat_ws('|', c.id, c.propuesta, p.resultado, p.no_entregado, p.cobro, public._parada_huella(p.id),
           (SELECT string_agg(concat_ws(',', x.id, x.estado, x.cobro_id), ';' ORDER BY x.id) FROM public.cobros_para_revisar x WHERE x.parada_id = p.id)))
    FROM public.paradas_correcciones c JOIN public.paradas_terminadas p ON p.id = c.parada_id
   WHERE c.id = p_correccion_id;
$function$;
REVOKE ALL ON FUNCTION public._correccion_huella(bigint) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public._vuelta_correcciones(p_sucursal_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'id', c.id, 'parada_id', p.id, 'pedido_id', p.pedido_id, 'chofer_id', p.chofer_id, 'chofer_nombre', f.nombre,
           'cliente_id', p.cliente_id, 'cliente_nombre', k.nombre_fantasia, 'fecha', p.dia, 'pedida_at', c.created_at,
           'motivo', c.motivo, 'nota', c.nota,
           'antes', jsonb_build_object('resultado', p.resultado, 'motivo', p.motivo, 'no_entregado', p.no_entregado, 'cobro', p.cobro),
           -- NULL: no era esta parada.
           'despues', c.propuesta,
           'efectivo_antes', (SELECT COALESCE(sum((e->>'monto')::numeric), 0) FROM jsonb_array_elements(p.cobro->'metodos') e WHERE e->>'forma_pago' = 'efectivo'),
           'efectivo_despues', (SELECT COALESCE(sum((e->>'monto')::numeric), 0) FROM jsonb_array_elements(c.propuesta->'cobro'->'metodos') e WHERE e->>'forma_pago' = 'efectivo'),
           'mueve_plata', m.mueve_plata, 'cobro_como', m.como,
           -- La plata que se cargó después de la parada y puede ser la misma.
           'cargado_despues', COALESCE((SELECT sum(n.plata) FROM public._parada_pagos_nuevos(p.id) n), 0),
           'huella', public._correccion_huella(c.id)) ORDER BY p.dia, c.id), '[]'::jsonb)
    FROM public.paradas_correcciones c
    JOIN public.paradas_terminadas p ON p.id = c.parada_id
    CROSS JOIN LATERAL public._correccion_mirar(c.id) m
    LEFT JOIN public.perfiles f ON f.id = p.chofer_id
    LEFT JOIN public.clientes k ON k.id = p.cliente_id
   WHERE c.sucursal_id = p_sucursal_id AND c.estado = 'pendiente';
$function$;

-- ---------------------------------------------------------------------------
-- 3 · El pedido del chofer.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.pedir_correccion_parada(p_parada_id bigint, p_motivo text, p_nota text, p_propuesta jsonb, p_client_request_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_suc       bigint := public.current_sucursal_id();
  v_chofer    uuid   := auth.uid();
  v_nota      text   := NULLIF(btrim(p_nota), '');
  v_q         jsonb;
  v_previo    jsonb;
  v_resultado jsonb;
  r           paradas_terminadas%ROWTYPE;
  v_id        bigint;
BEGIN
  IF v_suc IS NULL OR NOT public._actua_como_transportista(auth.uid(), v_suc) THEN
    RAISE EXCEPTION 'Sólo el chofer que hizo la parada pide corregirla' USING ERRCODE = '42501';
  END IF;
  IF p_client_request_id IS NULL THEN
    RAISE EXCEPTION 'Falta la clave del envío' USING ERRCODE = '22023';
  END IF;
  IF p_motivo IS NULL OR p_motivo NOT IN ('plata', 'mercaderia', 'no_se_entrego', 'si_se_entrego', 'no_era_esta', 'otra') THEN
    RAISE EXCEPTION 'Falta qué hay que corregir' USING ERRCODE = '22023';
  END IF;
  IF p_motivo = 'otra' AND length(COALESCE(v_nota, '')) < 3 THEN
    RAISE EXCEPTION 'Escribí qué hay que corregir' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM paradas_terminadas p WHERE p.id = p_parada_id AND p.sucursal_id = v_suc AND p.chofer_id = v_chofer;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Parada no encontrada' USING ERRCODE = 'P0002';
  END IF;
  IF p_motivo <> 'no_era_esta' THEN
    v_q := public._parada_leer(p_propuesta, true);
    IF (p_motivo = 'no_se_entrego' AND v_q->>'resultado' <> 'no_entregado') OR (p_motivo = 'si_se_entrego' AND v_q->>'resultado' <> 'entregado') THEN
      RAISE EXCEPTION 'La corrección no dice lo mismo que su motivo' USING ERRCODE = '22023';
    END IF;
  END IF;

  v_previo := public.pago_solicitud_abrir(p_client_request_id, 'pedir_correccion_parada',
                jsonb_build_object('parada_id', p_parada_id, 'motivo', p_motivo, 'propuesta', v_q - 'nota'));
  IF v_previo IS NOT NULL THEN
    RETURN v_previo || jsonb_build_object('idempotent_replay', true);
  END IF;

  SELECT * INTO r FROM paradas_terminadas p WHERE p.id = p_parada_id FOR UPDATE;
  IF r.anulada_at IS NOT NULL THEN
    RAISE EXCEPTION 'Esta parada ya se deshizo: terminala de nuevo' USING ERRCODE = 'P0001', HINT = 'parada_anulada';
  END IF;
  IF r.superada_at IS NOT NULL OR public._parada_volvio(r.id) THEN
    RAISE EXCEPTION 'Ese pedido volvió a salir después de esta parada: terminala de nuevo' USING ERRCODE = 'P0001', HINT = 'volvio_a_salir';
  END IF;
  IF v_q IS NOT NULL THEN
    IF (v_q->>'pedido_id')::bigint <> r.pedido_id THEN
      RAISE EXCEPTION 'La corrección es de otro pedido' USING ERRCODE = '22023';
    END IF;
    v_q := jsonb_set(v_q, '{no_entregado}', public._parada_renglones(v_q->'no_entregado', r.renglones));
    PERFORM public._parada_cantidades(v_q->'no_entregado', r.pedido_id, r.visto);
    IF EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(v_q->'cobro'->'boletas', '[]'::jsonb)) b
                WHERE NOT EXISTS (SELECT 1 FROM pedidos o WHERE o.id = b::bigint AND o.sucursal_id = v_suc AND o.cliente_id = r.cliente_id)
                  AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(r.visto->'boletas') x WHERE x->>'pedido_id' = b)) THEN
      RAISE EXCEPTION 'Una de las boletas de ese cobro no es de este cliente' USING ERRCODE = '22023';
    END IF;
    IF p_motivo <> 'otra' AND (v_q->>'resultado', v_q->>'motivo', v_q->'no_entregado', v_q->'cobro') IS NOT DISTINCT FROM (r.resultado, r.motivo, r.no_entregado, r.cobro) THEN
      RAISE EXCEPTION 'La corrección es igual a lo que ya está cargado' USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE paradas_correcciones SET estado = 'reemplazada', resuelta_por = v_chofer, resuelta_at = now(), resuelto_motivo = 'El chofer pidió otra'
   WHERE parada_id = r.id AND estado = 'pendiente';
  INSERT INTO paradas_correcciones (sucursal_id, parada_id, pedida_por, motivo, nota, propuesta)
  VALUES (v_suc, r.id, v_chofer, p_motivo, v_nota, v_q)
  RETURNING id INTO v_id;
  -- Sólo si hoy ya usó la pantalla: pedir que se corrija una de ayer no hace que la caja de hoy pregunte por su teléfono.
  UPDATE reparto_contactos SET ultimo_contacto = now() WHERE chofer_id = v_chofer AND sucursal_id = v_suc AND fecha = public._tablero_hoy();

  v_resultado := jsonb_build_object('correccion_id', v_id, 'estado', 'pendiente', 'mueve_plata', (SELECT m.mueve_plata FROM public._correccion_mirar(v_id) m));
  PERFORM public.pago_solicitud_cerrar(p_client_request_id, v_resultado);
  RETURN v_resultado;
END
$function$;
COMMENT ON FUNCTION public.pedir_correccion_parada(bigint, text, text, jsonb, uuid) IS
  'El chofer dice cómo fue de verdad una parada que ya terminó. p_propuesta es la parada entera (el formato de terminar_parada, sin la hoja, la hora ni lo que veía); no hace falta si no era esta parada. No cambia nada hasta que la oficina la acepta. Pedir otra reemplaza a la que estaba pendiente.';
REVOKE ALL ON FUNCTION public.pedir_correccion_parada(bigint, text, text, jsonb, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pedir_correccion_parada(bigint, text, text, jsonb, uuid) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 4 · Deshacer lo que hizo la parada con el pedido.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public._parada_deshacer_entrega(p_parada_id bigint, p_rehace boolean)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  r       paradas_terminadas%ROWTYPE;
  v_ped   pedidos%ROWTYPE;
  v_s     record;
  v_habia bigint[];
  v_nuevo bigint;
  v_j     jsonb;
  v_mapa  jsonb := '{}'::jsonb;
BEGIN
  -- Con todo tomado. Deja el pedido como cuando salió, en la hoja y sin marcar, y devuelve {renglón viejo: renglón nuevo}
  -- de los que se habían rechazado enteros. Lo que había marcado la oficina no se toca ('ya_estaba', o una entrega a la que la
  -- parada sólo le sacó lo rechazado), salvo un «no se pudo entregar» que se va a rehacer (p_rehace).
  SELECT * INTO r FROM paradas_terminadas WHERE id = p_parada_id;
  IF NOT (r.entrega = 'aplicada' OR (p_rehace AND r.entrega = 'ya_estaba' AND r.resultado = 'no_entregado')) THEN
    RETURN v_mapa;
  END IF;
  SELECT * INTO v_ped FROM pedidos WHERE id = r.pedido_id AND sucursal_id = r.sucursal_id;

  IF r.resultado = 'entregado' THEN
    IF v_ped.estado IS DISTINCT FROM 'entregado' OR v_ped.transportista_id IS DISTINCT FROM r.chofer_id THEN
      RAISE EXCEPTION 'El pedido cambió después de la parada (ya no figura entregado por ese chofer): arreglalo desde el pedido.' USING ERRCODE = 'P0001', HINT = 'cambio';
    END IF;
    IF NOT public._caja_abierta(r.chofer_id, r.sucursal_id, (v_ped.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date) THEN
      RAISE EXCEPTION 'La caja del % de ese chofer está cerrada: para aceptar esta corrección, primero reabrí esa rendición.',
        to_char(v_ped.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires', 'DD/MM/YYYY') USING ERRCODE = 'P0001', HINT = 'caja_cerrada';
    END IF;
    -- Anular la salvedad devolvería lo que la oficina le descontó a un empleado, y la nueva no lo volvería a cobrar.
    IF EXISTS (SELECT 1 FROM empleado_movimientos m
                WHERE m.salvedad_id = ANY (r.salvedades) AND m.tipo = 'rotura' AND m.revierte_id IS NULL
                  AND NOT EXISTS (SELECT 1 FROM empleado_movimientos x WHERE x.revierte_id = m.id)) THEN
      RAISE EXCEPTION 'La oficina ya le cargó a un empleado una rotura de esta parada: corregila a mano, desde Salvedades.' USING ERRCODE = 'P0001', HINT = 'cambio';
    END IF;
    -- De la última a la primera: la que dejó el renglón en cero lo devuelve, y las otras le suman.
    FOR v_s IN
      SELECT s.id, s.estado_resolucion, f.pedido_item_id AS renglon
        FROM salvedades_items s LEFT JOIN salvedad_linea_foto f ON f.salvedad_id = s.id
       WHERE s.id = ANY (r.salvedades) ORDER BY s.id DESC
    LOOP
      IF v_s.estado_resolucion = 'anulada' THEN
        RAISE EXCEPTION 'La oficina ya cambió lo que no se había entregado en esta parada: arreglalo desde el pedido.' USING ERRCODE = 'P0001', HINT = 'cambio';
      END IF;
      v_habia := ARRAY(SELECT i.id FROM pedido_items i WHERE i.pedido_id = r.pedido_id);
      v_j := public.anular_salvedad_impl(v_s.id, format('Corrección de la parada #%s', r.id), NULL);
      IF NOT COALESCE((v_j->>'success')::boolean, false) THEN
        RAISE EXCEPTION '%', v_j->>'error' USING ERRCODE = 'P0001', HINT = COALESCE(v_j->>'codigo', 'otro');
      END IF;
      SELECT i.id INTO v_nuevo FROM pedido_items i WHERE i.pedido_id = r.pedido_id AND i.id <> ALL (v_habia);
      IF v_nuevo IS NOT NULL AND v_s.renglon IS NOT NULL THEN
        v_mapa := v_mapa || jsonb_build_object(v_s.renglon::text, v_nuevo);
      END IF;
    END LOOP;
    -- La hoja la acompaña actualizar_recorrido_entrega: la parada vuelve a esperar.
    IF NOT COALESCE((r.antes->>'entregado')::boolean, false) THEN
      UPDATE pedidos SET estado = 'asignado', fecha_entrega = NULL, updated_at = now() WHERE id = r.pedido_id;
    END IF;
    -- Y vuelve a estar paga con el saldo a favor que tenía, si nadie lo usó en el medio.
    IF EXISTS (SELECT 1 FROM public._parada_credito_suelto(r.id)) THEN
      PERFORM public._credito_a_boleta(ARRAY(SELECT x.pago_id FROM public._parada_credito_suelto(r.id) x), r.pedido_id,
                (r.antes->>'pagado')::numeric - (SELECT COALESCE(o.monto_pagado, 0) FROM pedidos o WHERE o.id = r.pedido_id));
    END IF;
  ELSE
    IF v_ped.estado IS DISTINCT FROM 'pendiente' OR v_ped.transportista_id IS NOT NULL
       OR EXISTS (SELECT 1 FROM recorrido_pedidos o JOIN recorridos ro ON ro.id = o.recorrido_id
                   WHERE o.pedido_id = r.pedido_id AND o.recorrido_id <> r.recorrido_id AND o.estado_entrega = 'pendiente' AND ro.estado = 'en_curso') THEN
      RAISE EXCEPTION 'El pedido cambió después de la parada (ya salió otra vez, se entregó o se canceló): arreglalo desde el pedido.' USING ERRCODE = 'P0001', HINT = 'cambio';
    END IF;
    UPDATE recorrido_pedidos SET estado_entrega = 'pendiente', motivo_no_entrega = NULL, nota_no_entrega = NULL, hora_entrega = NULL
     WHERE recorrido_id = r.recorrido_id AND pedido_id = r.pedido_id AND estado_entrega = 'no_entregado';
    UPDATE pedidos
       SET estado = 'asignado', transportista_id = r.chofer_id,
           fecha_entrega_programada = CASE WHEN r.antes IS NULL THEN fecha_entrega_programada ELSE (r.antes->>'fecha_entrega_programada')::date END,
           entrega_refechada_desde  = CASE WHEN r.antes IS NULL THEN entrega_refechada_desde ELSE (r.antes->>'entrega_refechada_desde')::date END,
           orden_entrega            = CASE WHEN r.antes IS NULL THEN orden_entrega ELSE (r.antes->>'orden_entrega')::integer END,
           updated_at = now()
     WHERE id = r.pedido_id;
  END IF;
  RETURN v_mapa;
END
$function$;
REVOKE ALL ON FUNCTION public._parada_deshacer_entrega(bigint, boolean) FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5 · Lo que decide la oficina.
-- ---------------------------------------------------------------------------
CREATE FUNCTION public.resolver_correccion_parada(p_correccion_id bigint, p_aceptar boolean, p_motivo text DEFAULT NULL, p_huella text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_suc        bigint := public.current_sucursal_id();
  v_hoy        date   := public._tablero_hoy();
  v_motivo     text   := NULLIF(btrim(p_motivo), '');
  c            paradas_correcciones%ROWTYPE;
  r            paradas_terminadas%ROWTYPE;
  r2           paradas_terminadas%ROWTYPE;
  m            record;
  m2           record;
  q            jsonb;
  v_salvedades bigint[] := '{}';
  v_boletas    bigint[];
  v_toca       boolean;
  v_carga      boolean;
  v_mapa       jsonb := '{}'::jsonb;
  v_motivos    text[];
  v_c          jsonb;
  v_por        text;
  v_usadas     jsonb;
  v_b          record;
  v_entrego    timestamptz;
BEGIN
  IF v_suc IS NULL OR NOT public.es_encargado_o_admin() THEN
    RAISE EXCEPTION 'Sólo un administrador o un encargado resuelve una corrección' USING ERRCODE = '42501';
  END IF;
  IF p_aceptar IS NULL THEN
    RAISE EXCEPTION 'Falta decir si la corrección se acepta o se rechaza' USING ERRCODE = '22023';
  END IF;
  IF NOT p_aceptar AND v_motivo IS NULL THEN
    RAISE EXCEPTION 'Escribí por qué se rechaza: el chofer lo va a leer' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO c FROM paradas_correcciones WHERE id = p_correccion_id AND sucursal_id = v_suc;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Corrección no encontrada' USING ERRCODE = 'P0002';
  END IF;
  SELECT * INTO r FROM paradas_terminadas WHERE id = c.parada_id;
  IF r.chofer_id = auth.uid() THEN
    RAISE EXCEPTION 'Es una parada tuya: la corrección la resuelve otra persona' USING ERRCODE = '42501';
  END IF;

  IF p_aceptar AND c.estado = 'pendiente' THEN
    SELECT * INTO m FROM public._correccion_mirar(c.id);
    IF m.mueve_plata AND NOT public.es_admin() THEN
      RAISE EXCEPTION 'Esta corrección mueve plata: la acepta un administrador' USING ERRCODE = '42501';
    END IF;
    v_salvedades := ARRAY(SELECT s.id FROM salvedades_items s
                           WHERE (m.cambia_entrega AND s.id = ANY (r.salvedades)) OR s.id IN (SELECT x.salvedad_id FROM public._cobro_recortes(m.cobro_id, v_suc) x)
                           ORDER BY s.id FOR UPDATE);
    v_boletas := public._parada_tomar(v_suc, r.cliente_id, r.pedido_id,
      r.boletas_miradas || ARRAY(SELECT b::bigint FROM jsonb_array_elements_text(COALESCE(c.propuesta->'cobro'->'boletas', '[]'::jsonb)) b)
        || ARRAY(SELECT g.pedido_id::bigint FROM pagos g WHERE g.id = ANY (public._cobro_pagos(m.cobro_id, v_suc)) AND g.pedido_id IS NOT NULL),
      r.chofer_id,
      ARRAY[r.dia, v_hoy, m.fecha_cobro, (SELECT (o.fecha_entrega AT TIME ZONE 'America/Argentina/Buenos_Aires')::date FROM pedidos o WHERE o.id = r.pedido_id)],
      r.recorrido_id, m.cambia_entrega, public._cobro_transferencias(m.cobro_id, v_suc));
  END IF;

  -- Con todo tomado se vuelve a mirar: lo de arriba sólo dijo qué tomar.
  SELECT * INTO r2 FROM paradas_terminadas WHERE id = c.parada_id FOR UPDATE;
  SELECT * INTO c FROM paradas_correcciones WHERE id = p_correccion_id FOR UPDATE;
  IF c.estado <> 'pendiente' THEN
    IF c.estado = (CASE WHEN p_aceptar THEN 'aceptada' ELSE 'rechazada' END) THEN
      RETURN jsonb_build_object('correccion_id', c.id, 'parada_id', c.parada_id, 'estado', c.estado, 'resuelto_motivo', c.resuelto_motivo, 'ya_resuelta', true);
    END IF;
    RAISE EXCEPTION '%', CASE c.estado WHEN 'reemplazada' THEN 'El chofer la reemplazó por otra: volvé a mirar la lista'
                                       ELSE format('Esta corrección ya se había %s', c.estado) END USING ERRCODE = 'P0001', HINT = 'ya_resuelta';
  END IF;

  IF NOT p_aceptar THEN
    UPDATE paradas_correcciones SET estado = 'rechazada', resuelta_por = auth.uid(), resuelta_at = now(), resuelto_motivo = v_motivo WHERE id = c.id;
    RETURN jsonb_build_object('correccion_id', c.id, 'parada_id', c.parada_id, 'estado', 'rechazada');
  END IF;

  IF p_huella IS DISTINCT FROM public._correccion_huella(c.id) THEN
    RAISE EXCEPTION 'Algo cambió desde que la miraste (otro cobro, la boleta o la caja): volvé a mirarla antes de decidir' USING ERRCODE = 'P0001', HINT = 'cambio';
  END IF;
  SELECT * INTO m2 FROM public._correccion_mirar(c.id);
  IF m2 IS DISTINCT FROM m OR (r2.salvedades, r2.boletas_miradas) IS DISTINCT FROM (r.salvedades, r.boletas_miradas) THEN
    RAISE EXCEPTION 'La parada cambió mientras se aceptaba la corrección: volvé a intentar en unos segundos.' USING ERRCODE = '40001';
  END IF;
  r := r2;
  q := c.propuesta;
  IF r.anulada_at IS NOT NULL OR r.superada_at IS NOT NULL OR public._parada_volvio(r.id) THEN
    RAISE EXCEPTION 'Ese pedido volvió a salir después de esta parada: rechazá la corrección, y si falta algo arreglalo desde la boleta.' USING ERRCODE = 'P0001', HINT = 'cambio';
  END IF;
  IF m.cambia_cobro AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(COALESCE(q->'cobro'->'boletas', '[]'::jsonb)) b
                                 WHERE NOT EXISTS (SELECT 1 FROM pedidos o WHERE o.id = b::bigint AND o.sucursal_id = v_suc AND o.cliente_id = r.cliente_id)) THEN
    RAISE EXCEPTION 'Una de las boletas de ese cobro ya no existe o pasó a otro cliente: rechazala y cargá el cobro desde la boleta.' USING ERRCODE = 'P0001', HINT = 'cambio';
  END IF;
  UPDATE paradas_correcciones
     SET antes = jsonb_build_object('resultado', r.resultado, 'motivo', r.motivo, 'nota', r.nota, 'no_entregado', r.no_entregado, 'cobro', r.cobro, 'entrega', r.entrega,
                                    'salvedades', r.salvedades, 'cobro_id', m.cobro_id, 'revisar_id', m.revisar_id, 'total_antes', r.total_antes, 'total_despues', r.total_despues)
   WHERE id = c.id;

  -- 1 · El cobro que había. Se deshace si cambió, o si cambia la mercadería (se vuelve a cargar igual, sobre el total nuevo).
  v_toca := (m.cambia_cobro OR m.cambia_entrega) AND m.como NOT IN ('no_hubo', 'anulado', 'descartado');
  IF v_toca AND m.como = 'cambiado' THEN
    -- Si la corrección lo saca, alcanza con anularlo; y si además le saca la entrega, un pedido con una salvedad viva no
    -- vuelve a la calle: la que cargó la oficina también se anula.
    RAISE EXCEPTION 'El cobro de esta parada ya no está como se cargó (lo cambió la oficina, o le sacó plata un rechazo que no es de esta parada): %.',
      CASE WHEN q->'cobro'->>'tipo' = 'pago' THEN 'corregilo desde la boleta'
           WHEN m.cambia_entrega AND r.entrega = 'aplicada' AND r.resultado = 'entregado' AND NOT COALESCE((r.antes->>'entregado')::boolean, false)
                AND EXISTS (SELECT 1 FROM salvedades_items s WHERE s.pedido_id = r.pedido_id AND s.estado_resolucion <> 'anulada' AND s.id <> ALL (r.salvedades))
             THEN 'anulá el cobro de esta parada y la salvedad que cargó la oficina en ese pedido, y volvé a aceptar la corrección'
           ELSE 'anulá el cobro de esta parada y volvé a aceptar la corrección' END
      USING ERRCODE = 'P0001', HINT = 'cobro_cambiado';
  ELSIF m.cambia_cobro AND q IS NOT NULL AND m.como = 'descartado' THEN
    RAISE EXCEPTION 'El cobro de esta parada se descartó porque era la misma plata que ya había cargado la oficina: lo que hay que corregir es el cobro de la oficina.'
      USING ERRCODE = 'P0001', HINT = 'cobro_descartado';
  ELSIF m.cambia_cobro AND m.como = 'anulado' AND q->'cobro'->>'tipo' = 'pago' THEN
    RAISE EXCEPTION 'La oficina ya anuló el cobro de esta parada: si falta cargar plata, cargala desde la boleta.' USING ERRCODE = 'P0001', HINT = 'cobro_anulado';
  END IF;
  v_carga := (m.cambia_cobro OR m.cambia_entrega) AND q->'cobro'->>'tipo' = 'pago' AND m.como IN ('no_hubo', 'cobrado');
  IF v_carga AND NOT public._caja_abierta(r.chofer_id, v_suc, m.fecha_cobro) THEN
    RAISE EXCEPTION 'La caja del % de ese chofer está cerrada: para aceptar esta corrección, primero reabrí esa rendición.', to_char(m.fecha_cobro, 'DD/MM/YYYY')
      USING ERRCODE = 'P0001', HINT = 'caja_cerrada';
  END IF;
  v_por := format('Corrección de la parada #%s', r.id);
  IF v_toca AND m.como = 'cobrado' THEN
    -- Las boletas que después se pagaron con lo que había quedado a favor de este cobro.
    SELECT jsonb_agg(jsonb_build_object('pedido_id', x.pedido_id, 'monto', x.monto) ORDER BY x.fecha, x.pedido_id) INTO v_usadas
      FROM (SELECT o.id AS pedido_id, o.fecha, sum(g.monto) AS monto FROM pagos g JOIN pedidos o ON o.id = g.pedido_id
             WHERE g.id = ANY (public._cobro_pagos(m.cobro_id, v_suc)) AND g.de_saldo_a_favor GROUP BY o.id, o.fecha) x;
    PERFORM public._cobro_anular(m.cobro_id, v_suc, v_por, v_boletas, v_salvedades);
    UPDATE paradas_terminadas SET cobro_id = NULL, cobro_fecha = m.fecha_cobro WHERE id = r.id;
  END IF;
  IF m.como = 'anulado' AND m.cambia_cobro THEN
    -- El que la oficina anuló deja de ser el de esta parada: si más adelante se carga otro, es ése.
    UPDATE paradas_terminadas SET cobro_id = NULL, cobro_fecha = m.fecha_cobro WHERE id = r.id;
  END IF;
  IF m.revisar_id IS NOT NULL AND ((v_toca AND m.como = 'cobrado') OR (m.como IN ('revisar', 'anulado') AND m.cambia_cobro)) THEN
    UPDATE cobros_para_revisar SET estado = 'corregido', resuelto_por = auth.uid(), resuelto_at = now(), resuelto_motivo = concat_ws(' · ', resuelto_motivo, v_por)
     WHERE id = m.revisar_id RETURNING motivos INTO v_motivos;
  END IF;

  -- 2 · La mercadería y la entrega.
  IF m.cambia_entrega THEN
    IF r.entrega = 'descartada' AND q IS NOT NULL THEN
      RAISE EXCEPTION 'La oficina ya sacó de la lista la entrega de esta parada: arreglalo desde el pedido.' USING ERRCODE = 'P0001', HINT = 'cambio';
    END IF;
    -- La entrega que se rehace conserva su hora: corregir qué se entregó no la cambia de día ni de caja.
    v_entrego := CASE WHEN r.entrega = 'aplicada' AND r.resultado = 'entregado' AND q->>'resultado' = 'entregado'
                      THEN (SELECT o.fecha_entrega FROM pedidos o WHERE o.id = r.pedido_id) END;
    v_mapa := public._parada_deshacer_entrega(r.id, q IS NOT NULL);
  END IF;

  IF q IS NULL THEN
    UPDATE paradas_terminadas SET anulada_at = now() WHERE id = r.id;
    -- La hoja que se había completado vuelve a estar en curso: le falta esta parada.
    UPDATE recorridos ru SET estado = 'en_curso', completed_at = NULL
     WHERE ru.id = r.recorrido_id AND ru.estado = 'completado'
       AND EXISTS (SELECT 1 FROM recorrido_pedidos rp WHERE rp.recorrido_id = ru.id AND rp.pedido_id = r.pedido_id AND rp.estado_entrega = 'pendiente');
  ELSE
    -- 3 · La parada, como fue de verdad.
    UPDATE paradas_terminadas p
       SET resultado = q->>'resultado', motivo = q->>'motivo', nota = COALESCE(q->>'nota', p.nota), cobro = q->'cobro',
           no_entregado = public._parada_renglones(q->'no_entregado', v_mapa), visto = public._parada_visto_con(p.visto, v_mapa),
           renglones = COALESCE((SELECT jsonb_object_agg(e.key, COALESCE(v_mapa->e.value, to_jsonb(e.value::bigint))) FROM jsonb_each_text(p.renglones) e), '{}'::jsonb) || v_mapa,
           hoja_resuelta_por = CASE WHEN NOT m.cambia_cobro THEN p.hoja_resuelta_por END, hoja_resuelta_at = CASE WHEN NOT m.cambia_cobro THEN p.hoja_resuelta_at END,
           hoja_resuelta_motivo = CASE WHEN NOT m.cambia_cobro THEN p.hoja_resuelta_motivo END
     WHERE p.id = r.id;
    IF m.cambia_entrega THEN
      UPDATE paradas_terminadas
         SET entrega = 'sin_aplicar', entrega_motivo = NULL, entrega_detalle = NULL, entrega_resuelta_por = NULL, entrega_resuelta_at = NULL,
             entrega_resuelta_motivo = NULL, salvedades = '{}', total_antes = NULL, total_despues = NULL, antes = NULL
       WHERE id = r.id;
      -- Una entrega que ya estaba sin aplicar puede seguir así: la oficina la ve en su lista, con lo corregido.
      IF public._parada_aplicar_entrega(r.id, false, v_entrego) = 'sin_aplicar' AND r.entrega <> 'sin_aplicar' THEN
        SELECT * INTO r2 FROM paradas_terminadas WHERE id = r.id;
        RAISE EXCEPTION '%', CASE r2.entrega_motivo
            WHEN 'caja_cerrada' THEN 'La caja de ese chofer está cerrada: para aceptar esta corrección, primero reabrí esa rendición.'
            -- Terminarla de nuevo no deshace el cobro que ya tenía: hay que sacarlo aparte.
            WHEN 'ya_entregado' THEN format('El pedido lo marcó entregado la oficina: rechazá la corrección, %srevertí esa entrega y que el chofer la termine de nuevo.',
              CASE m.como WHEN 'cobrado' THEN 'anulá el cobro de esta parada, ' WHEN 'revisar' THEN 'descartá el cobro que quedó para revisar, ' ELSE '' END)
            WHEN 'renglones'    THEN 'Los renglones del pedido cambiaron después de la parada: arreglalo desde el pedido.'
            WHEN 'otro'         THEN COALESCE(r2.entrega_detalle, 'No se pudo aplicar')
            ELSE 'El pedido cambió después de la parada (es de otro chofer, de otra hoja de ruta, o se canceló): arreglalo desde el pedido.' END
          USING ERRCODE = 'P0001', HINT = r2.entrega_motivo;
      END IF;
    ELSIF r.resultado = 'no_entregado' AND r.entrega = 'aplicada' AND (r.motivo = 'cliente_rechaza') <> (q->>'motivo' = 'cliente_rechaza')
          AND EXISTS (SELECT 1 FROM pedidos o WHERE o.id = r.pedido_id AND o.estado = 'pendiente' AND o.transportista_id IS NULL
                         AND r.antes ? 'quedo' AND o.fecha_entrega_programada IS NOT DISTINCT FROM (r.antes->>'quedo')::date) THEN
      -- Del motivo depende si va de nuevo mañana. Se rehace si nadie tocó el pedido después (si no, manda lo que puso la oficina).
      PERFORM public._parada_deshacer_entrega(r.id, true);
      PERFORM public._parada_aplicar_entrega(r.id);
    ELSIF r.resultado = 'no_entregado' AND r.entrega IN ('aplicada', 'ya_estaba') THEN
      UPDATE recorrido_pedidos SET motivo_no_entrega = q->>'motivo', nota_no_entrega = COALESCE(q->>'nota', nota_no_entrega)
       WHERE recorrido_id = r.recorrido_id AND pedido_id = r.pedido_id AND estado_entrega = 'no_entregado';
    END IF;

    -- 4 · La plata. Se carga sin comparar contra lo que veía el teléfono: quien acepta tiene a la vista lo que se cargó
    -- después. Lo que estaba para revisar sigue para revisar, con lo corregido.
    IF q->'cobro'->>'tipo' = 'pago' THEN
      v_motivos := v_motivos || public._parada_motivos_cobro(r.id);
    END IF;
    IF v_carga THEN
      IF public._parada_entrega_primero(r.id, ARRAY(SELECT b::bigint FROM jsonb_array_elements_text(q->'cobro'->'boletas') b)) THEN
        RAISE EXCEPTION 'Primero resolvé la entrega de esa parada (aplicala o sacala de la lista), y después el cobro: si entra antes, la boleta o la caja quedan mal.'
          USING ERRCODE = 'P0001', HINT = 'entrega_pendiente';
      END IF;
      v_c := public._cobro_reparto_aplicar(r.cliente_id, v_suc,
               ARRAY(SELECT o.id::bigint FROM pedidos o JOIN jsonb_array_elements_text(q->'cobro'->'boletas') b ON b::bigint = o.id WHERE o.sucursal_id = v_suc AND o.cliente_id = r.cliente_id),
               q->'cobro'->'metodos', m.fecha_cobro, NULL, q->'cobro'->>'referencia', NULL, r.chofer_id, r.hoja_fecha, true,
               CASE WHEN q->>'resultado' = 'no_entregado' THEN r.pedido_id END);
      UPDATE paradas_terminadas SET cobro_id = (v_c->>'cobro_id')::bigint, cobro_fecha = m.fecha_cobro WHERE id = r.id;
      -- Lo que vuelve a quedar a favor sigue pagando las que ya pagaba, y nada más: ésas lo absorbieron al nacer.
      FOR v_b IN SELECT (e->>'pedido_id')::bigint AS pedido_id, (e->>'monto')::numeric AS monto FROM jsonb_array_elements(COALESCE(v_usadas, '[]'::jsonb)) WITH ORDINALITY u(e, n) ORDER BY u.n LOOP
        PERFORM public._credito_a_boleta(ARRAY(SELECT g.id FROM pagos g WHERE g.cobro_id = (v_c->>'cobro_id')::bigint AND g.pedido_id IS NULL), v_b.pedido_id, v_b.monto);
      END LOOP;
    ELSIF m.como = 'revisar' AND m.cambia_cobro AND q->'cobro'->>'tipo' = 'pago' THEN
      INSERT INTO cobros_para_revisar (sucursal_id, parada_id, cliente_id, cobrado_por, pedido_ids, metodos, referencia, monto, fecha, motivos)
      SELECT v_suc, r.id, r.cliente_id, r.chofer_id, ARRAY(SELECT b::bigint FROM jsonb_array_elements_text(q->'cobro'->'boletas') b), q->'cobro'->'metodos', q->'cobro'->>'referencia',
             (SELECT sum((e->>'monto')::numeric) FROM jsonb_array_elements(q->'cobro'->'metodos') e), r.dia, ARRAY(SELECT DISTINCT x FROM unnest(v_motivos) x ORDER BY x);
    END IF;
  END IF;

  UPDATE paradas_correcciones SET estado = 'aceptada', resuelta_por = auth.uid(), resuelta_at = now(), resuelto_motivo = v_motivo WHERE id = c.id;
  RETURN jsonb_build_object('correccion_id', c.id, 'parada_id', r.id, 'estado', 'aceptada')
      || (SELECT jsonb_build_object('entrega', p.entrega, 'total', o.total, 'debe', GREATEST(o.total - COALESCE(o.monto_pagado, 0), 0),
                                    'cobro', CASE WHEN p.anulada_at IS NULL THEN public._parada_cobro_estado(p.id) END, 'a_favor', v_c->'a_favor', 'redondeo', v_c->'redondeo')
            FROM paradas_terminadas p LEFT JOIN pedidos o ON o.id = p.pedido_id WHERE p.id = r.id);
END
$function$;
COMMENT ON FUNCTION public.resolver_correccion_parada(bigint, boolean, text, text) IS
  'La oficina acepta o rechaza (con el motivo) lo que el chofer pidió corregir. Con plata acepta sólo un administrador. Aceptar deshace lo que hizo la parada y la aplica como fue de verdad, todo o nada. p_huella: la que trajo la lista.';
REVOKE ALL ON FUNCTION public.resolver_correccion_parada(bigint, boolean, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolver_correccion_parada(bigint, boolean, text, text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  v text;
BEGIN
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace
     AND p.proname IN ('anular_salvedad_impl', '_parada_renglones', '_parada_visto_con', '_correccion_mirar', '_correccion_huella', '_vuelta_correcciones', '_parada_deshacer_entrega', '_parada_credito_suelto', '_credito_a_boleta')
     AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN chofer 4 · una función de server quedó al alcance de la app: %', v;
  END IF;
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO v
    FROM pg_proc p
   WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('anular_salvedad', 'pedir_correccion_parada', 'resolver_correccion_parada')
     AND (NOT p.prosecdef OR has_function_privilege('anon', p.oid, 'EXECUTE') OR NOT has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN chofer 4 · quedó con otros permisos: %', v;
  END IF;
  IF (SELECT position('es_admin' IN prosrc) FROM pg_proc WHERE oid = 'public.anular_salvedad(bigint,text,text)'::regprocedure) = 0
     OR (SELECT prosrc ~ 'es_admin\(\)' FROM pg_proc WHERE oid = 'public.anular_salvedad_impl(bigint,text,text)'::regprocedure) THEN
    RAISE EXCEPTION 'mig NNN chofer 4 · el control del rol no quedó en anular_salvedad';
  END IF;
  SELECT string_agg(s.firma || ' ' || s.motivo, ', ') INTO v FROM public.auditoria_definer_sin_rol() s
   WHERE s.firma ~ '^(anular_salvedad|pedir_correccion_parada|resolver_correccion_parada)';
  IF v IS NOT NULL THEN
    RAISE EXCEPTION 'mig NNN chofer 4 · SEG-A: %', v;
  END IF;
  IF public.auditoria_funciones_pedido_items_sin_piso() <> 0 THEN
    RAISE EXCEPTION 'mig NNN chofer 4 · hay una función que inserta renglones de venta sin mirar el precio';
  END IF;
END
$post$;

NOTIFY pgrst, 'reload schema';

COMMIT;
