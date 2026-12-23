-- =========================================================================
-- NNN · TRANSFERENCIAS A VERIFICAR: LA LISTA RÁPIDA, MARCAR VARIAS JUNTAS, DESHACER UN «ENTRÓ» Y CORREGIR LA FORMA
-- (sobre la 566, transferencias a verificar, y la 571, el redondeo del «No entró»)
--
-- Se aplica en LF. Ensayos: scripts/test-transferencias-lista-trabajo.sql y
-- scripts/test-transferencias-deshacer-y-en-bloque.sql (sin esta migración fallan; con ella, ENSAYO OK).
-- Concurrencia: scripts/concurrencia/tv-entro-en-bloque.sh. Ninguna firma de la API cambia: un celular con la versión
-- anterior sigue marcando de a una.
--
-- Decisiones del dueño (22/12):
--   · Un «Entró» lo deshace sólo un admin, con motivo. La transferencia vuelve a «a verificar» sin mover plata, y queda
--     quién y por qué.
--   · Un «Entró» que vino de «Apareció la plata» no se deshace por ahí: ese paso ya devolvió la plata a sus boletas y
--     repetirlo podría devolverla dos veces.
--   · Al marcar varias juntas, las que se pueden se marcan y las que no quedan como estaban, con su motivo. Una «No
--     entró» no se pasa a «Entró» en grupo: se corrige de a una.
--
-- 1 · Índice pagos_origen_idx y las funciones que leen los pagos de una transferencia, sin recorrer pagos entera: el
--     `OR` de dos subconsultas no usa ningún índice. Con arreglos, el planner junta los dos índices (BitmapOr), que da
--     las mismas filas y una sola vez cada una. Devuelven lo mismo que antes.
-- 2 · transferencias_verificacion.entro_deshecho_por / _at / _motivo: el último «Entró» deshecho (los anteriores están
--     en audit_logs), y la lista los dice.
-- 3 · deshacer_entro_transferencia(p_id, p_motivo).
-- 4 · marcar_transferencias_entro(p_ids): cada una con marcar_transferencia, así las reglas son una sola.
-- 5 · El trigger de pagos, al CORREGIR la forma de pago:
--     a) un saldo a favor ya aplicado (de_saldo_a_favor) que pasa a transferencia entra a la lista. Sólo en la
--        corrección y sólo el pago raíz: si entrara también en el INSERT, cada pedazo de un crédito sería otra
--        transferencia. Si además se corrige su pedazo, es la misma transferencia y su monto lo incluye.
--     b) un pago de una transferencia ya marcada «Entró» (o un pedazo suyo) no pasa a otra forma: antes, un admin
--        deshace el «Entró».
--
-- PREMISAS (md5 de prosrc, los de la 571): las tres funciones de lectura, el trigger y la lista.
-- LOCKS: CREATE INDEX (SHARE) y ADD COLUMN sin default, breves, con lock_timeout. El trigger toma la transferencia
-- después del pago; los que mueven los pagos de una transferencia toman antes su boleta, igual que quien corrige.
--
-- Revertir: los cuerpos de la 571, DROP de las dos funciones nuevas, de las tres columnas y del índice.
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

DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public._transferencia_pagos_vivos(bigint)', '9569a51fd152ae409f20f0d7bb0d885b'),
    ('public._transferencia_cobros(bigint)', 'b359d4250f23c61b8b12e2aaf85d0856'),
    ('public._transferencia_redondeo_cobro(bigint)', '1d8c8501a0ec54407cc1b758d4218d01'),
    ('public._transferencia_a_verificar()', '4e322fdaee756b5d8c05bb218b186c22'),
    ('public.transferencias_a_verificar(boolean)', '2d3bb9a550a25d323ae443d7fa8dfb93')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig transferencias · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig transferencias · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
  IF to_regprocedure('public.marcar_transferencia(bigint,text,text,text)') IS NULL
     OR to_regprocedure('public._transferencia_quien_debe(uuid,uuid)') IS NULL THEN
    RAISE EXCEPTION 'mig transferencias · falta una función de la 566: rehacer sobre lo vigente';
  END IF;
  IF to_regprocedure('public.deshacer_entro_transferencia(bigint,text)') IS NOT NULL
     OR to_regprocedure('public.marcar_transferencias_entro(bigint[])') IS NOT NULL THEN
    RAISE EXCEPTION 'mig transferencias · ya está aplicada';
  END IF;
END
$premisas$;

-- =========================================================================
-- 1 · Los pagos de una transferencia, por índice.
-- =========================================================================
CREATE INDEX pagos_origen_idx ON public.pagos (pago_origen_id) WHERE pago_origen_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public._transferencia_pagos_vivos(p_transferencia_id bigint)
RETURNS TABLE(pago_id bigint, pedido_id bigint, monto numeric)
LANGUAGE sql STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT p.id::bigint, p.pedido_id::bigint, p.monto
    FROM pagos p
   WHERE p.forma_pago = 'transferencia'
     AND (p.id = ANY (ARRAY(SELECT tp.pago_id FROM transferencia_pagos tp WHERE tp.transferencia_id = p_transferencia_id))
          OR p.pago_origen_id = ANY (ARRAY(SELECT tp.pago_id FROM transferencia_pagos tp WHERE tp.transferencia_id = p_transferencia_id)));
$function$;

CREATE OR REPLACE FUNCTION public._transferencia_cobros(p_transferencia_id bigint)
RETURNS bigint[]
LANGUAGE sql STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(array_agg(DISTINCT p.cobro_id ORDER BY p.cobro_id), '{}')
    FROM pagos p
   WHERE p.cobro_id IS NOT NULL
     AND (p.id = ANY (ARRAY(SELECT tp.pago_id FROM transferencia_pagos tp WHERE tp.transferencia_id = p_transferencia_id
                            UNION
                            SELECT v.pago_id FROM public._transferencia_pagos_vivos(p_transferencia_id) v)));
$function$;

-- Los cobros se piden una vez (la subconsulta), no una por cada pago del cliente.
CREATE OR REPLACE FUNCTION public._transferencia_redondeo_cobro(p_transferencia_id bigint)
RETURNS numeric
LANGUAGE sql STABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  SELECT COALESCE(sum(p.redondeo), 0)
    FROM transferencias_verificacion t
    JOIN pagos p ON p.cliente_id = t.cliente_id AND p.sucursal_id = t.sucursal_id
   WHERE t.id = p_transferencia_id
     AND p.cobro_id = ANY ((SELECT public._transferencia_cobros(p_transferencia_id))::bigint[])
     AND p.redondeo <> 0;
$function$;

-- =========================================================================
-- 2 · Quién deshizo un «Entró» y por qué.
-- =========================================================================
-- Sin FK a perfiles, como las otras columnas de quién marcó (una segunda FK a la misma tabla rompe los embeds).
ALTER TABLE public.transferencias_verificacion
  ADD COLUMN entro_deshecho_por    uuid,
  ADD COLUMN entro_deshecho_at     timestamptz,
  ADD COLUMN entro_deshecho_motivo text,
  ADD CONSTRAINT transferencias_verificacion_entro_deshecho CHECK (
    (entro_deshecho_at IS NULL) = (entro_deshecho_motivo IS NULL)
    AND (entro_deshecho_motivo IS NULL OR btrim(entro_deshecho_motivo) <> ''));

COMMENT ON COLUMN public.transferencias_verificacion.entro_deshecho_motivo IS
  'Por qué un admin deshizo el último «Entró» (decisión del dueño del 22/12). Los anteriores están en audit_logs.';

-- =========================================================================
-- 3 · Deshacer un «Entró».
-- =========================================================================
CREATE FUNCTION public.deshacer_entro_transferencia(p_id bigint, p_motivo text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal_id bigint := public.current_sucursal_id();
  v_t           public.transferencias_verificacion%ROWTYPE;
BEGIN
  IF v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'Sucursal no seleccionada';
  END IF;
  IF NOT public.es_admin() THEN
    RAISE EXCEPTION 'Deshacer un «Entró» es sólo de un admin' USING ERRCODE = '42501';
  END IF;
  IF p_motivo IS NULL OR btrim(p_motivo) = '' THEN
    RAISE EXCEPTION 'Escribí por qué se deshace (por ejemplo: era de otro cliente)' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_t FROM transferencias_verificacion t
   WHERE t.id = p_id AND t.sucursal_id = v_sucursal_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'No existe esa transferencia en esta sucursal' USING ERRCODE = 'P0002';
  END IF;
  IF v_t.estado <> 'entro' THEN
    RAISE EXCEPTION 'Esta transferencia no está en «Entró»: no hay nada que deshacer' USING ERRCODE = '22023';
  END IF;
  -- «Apareció la plata» ya la devolvió a sus boletas (o revirtió el cargo): marcarla de nuevo «No entró» y volver a
  -- reponerla podría devolverla dos veces.
  IF v_t.decision_revertida IS NOT NULL THEN
    RAISE EXCEPTION 'Esta transferencia está en «Entró» porque apareció la plata: no se deshace' USING ERRCODE = '22023';
  END IF;

  UPDATE transferencias_verificacion
     SET estado = 'a_verificar', verificada_por = NULL, verificada_at = NULL,
         entro_deshecho_por = auth.uid(), entro_deshecho_at = now(), entro_deshecho_motivo = btrim(p_motivo)
   WHERE id = p_id;
  RETURN jsonb_build_object('id', p_id, 'estado', 'a_verificar');
END
$function$;

-- =========================================================================
-- 4 · Marcar varias juntas.
-- =========================================================================
CREATE FUNCTION public.marcar_transferencias_entro(p_ids bigint[])
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_sucursal_id bigint := public.current_sucursal_id();
  v_id          bigint;
  v_t           public.transferencias_verificacion%ROWTYPE;
  v_motivo      text;
  v_marcadas    bigint[] := '{}';
  v_ya          bigint[] := '{}';
  v_no          jsonb := '[]'::jsonb;
BEGIN
  IF v_sucursal_id IS NULL THEN
    RAISE EXCEPTION 'Sucursal no seleccionada';
  END IF;
  IF NOT public.es_encargado_o_admin() THEN
    RAISE EXCEPTION 'Las transferencias las verifica un admin o un encargado' USING ERRCODE = '42501';
  END IF;
  IF COALESCE(cardinality(p_ids), 0) = 0 THEN
    RAISE EXCEPTION 'Elegí al menos una transferencia' USING ERRCODE = '22023';
  END IF;

  -- Por id: dos grupos que se cruzan esperan, no se traban.
  FOR v_id IN SELECT DISTINCT u.id FROM unnest(p_ids) AS u(id) WHERE u.id IS NOT NULL ORDER BY u.id LOOP
    v_motivo := NULL;
    SELECT * INTO v_t FROM transferencias_verificacion t
     WHERE t.id = v_id AND t.sucursal_id = v_sucursal_id
       FOR UPDATE;
    IF NOT FOUND THEN
      v_motivo := 'Ya no está en la lista de esta sucursal';
    ELSIF v_t.estado = 'entro' THEN
      v_ya := v_ya || v_id;
      CONTINUE;
    ELSIF v_t.decision IS NOT NULL THEN
      v_motivo := 'Está en «No entró» y ya se decidió quién la debe';
    ELSIF v_t.estado = 'no_entro' THEN
      v_motivo := 'Está en «No entró»: la corrige un admin, de a una';
    ELSE
      -- Las reglas de quién marca qué son las de marcar de a una; lo que rechaza es el motivo.
      BEGIN
        PERFORM public.marcar_transferencia(v_id, 'entro', NULL, NULL);
        v_marcadas := v_marcadas || v_id;
      EXCEPTION WHEN insufficient_privilege OR invalid_parameter_value OR no_data_found THEN
        v_motivo := SQLERRM;
      END;
    END IF;
    IF v_motivo IS NOT NULL THEN
      v_no := v_no || jsonb_build_object('id', v_id, 'motivo', v_motivo);
    END IF;
  END LOOP;
  RETURN jsonb_build_object('marcadas', to_jsonb(v_marcadas), 'ya_estaban', to_jsonb(v_ya), 'no_marcadas', v_no);
END
$function$;

REVOKE ALL ON FUNCTION public.deshacer_entro_transferencia(bigint, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.marcar_transferencias_entro(bigint[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.deshacer_entro_transferencia(bigint, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.marcar_transferencias_entro(bigint[]) TO authenticated, service_role;

-- =========================================================================
-- 5 · La lista y el trigger, por ancla.
-- =========================================================================
DO $parches$
DECLARE
  r     record;
  v_def text;
  v_n   int;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    -- La lista dice quién deshizo el «Entró» y por qué.
    ('public.transferencias_a_verificar(boolean)',
     $a$                 'marcada_por_nombre', (SELECT$a$,
     $b$                 'entro_deshecho_motivo', f.entro_deshecho_motivo,
                 'entro_deshecho_por_nombre', (SELECT pe.nombre FROM perfiles pe WHERE pe.id = f.entro_deshecho_por),
                 'marcada_por_nombre', (SELECT$b$),
    -- Sale: no de una ya marcada «Entró».
    ('public._transferencia_a_verificar()',
     $a$  v_repone bigint;
$a$,
     $b$  v_repone bigint;
  v_aparecio boolean;
$b$),
    ('public._transferencia_a_verificar()',
     $a$  IF TG_OP = 'UPDATE' AND COALESCE(NEW.forma_pago, '') <> 'transferencia' THEN
$a$,
     $b$  IF TG_OP = 'UPDATE' AND COALESCE(NEW.forma_pago, '') <> 'transferencia' THEN
    -- Lo que ya se marcó «Entró» (el pago o un pedazo suyo) no cambia de forma: antes se deshace la marca. Con la
    -- transferencia tomada: otro la puede estar marcando ahora.
    IF OLD.forma_pago = 'transferencia' THEN
      WITH tomada AS MATERIALIZED (
        SELECT t.estado, t.decision_revertida FROM transferencias_verificacion t
         WHERE t.id IN (SELECT tp.transferencia_id FROM transferencia_pagos tp WHERE tp.pago_id IN (OLD.id, OLD.pago_origen_id))
         ORDER BY t.id
           FOR UPDATE)
      SELECT bool_or(tomada.decision_revertida IS NOT NULL) INTO v_aparecio FROM tomada WHERE tomada.estado = 'entro';
      -- NULL: no está en «Entró». Si está porque apareció la plata, ese «Entró» no se deshace: el camino es otro.
      IF v_aparecio THEN
        RAISE EXCEPTION 'Esta transferencia está en «Entró» porque apareció la plata: para cambiar la forma de pago, un admin tiene que anular el pago y cargarlo de nuevo'
          USING ERRCODE = '22023';
      ELSIF NOT v_aparecio THEN
        RAISE EXCEPTION 'Esta transferencia ya está marcada «Entró»: para cambiar la forma de pago, primero un admin tiene que deshacer el «Entró» en Transferencias a verificar'
          USING ERRCODE = '22023';
      END IF;
    END IF;
$b$),
    -- Entra: el pedazo corregido de una transferencia es la misma transferencia, y su monto lo incluye.
    ('public._transferencia_a_verificar()',
     $a$  -- Entra: un pago raíz por transferencia, posterior al corte, que todavía no es de ninguna.
$a$,
     $b$  -- Corregir a transferencia un pedazo de una que está a verificar: es la misma, y en el banco se busca entera.
  IF TG_OP = 'UPDATE' AND OLD.forma_pago IS DISTINCT FROM 'transferencia' AND NEW.pago_origen_id IS NOT NULL THEN
    UPDATE transferencias_verificacion t
       SET monto = (SELECT sum(v.monto) FROM public._transferencia_pagos_vivos(t.id) v)
     WHERE t.id = (SELECT tp.transferencia_id FROM transferencia_pagos tp WHERE tp.pago_id = NEW.pago_origen_id)
       AND t.estado = 'a_verificar'
       AND t.monto < (SELECT sum(v.monto) FROM public._transferencia_pagos_vivos(t.id) v);
    RETURN NULL;
  END IF;

  -- Entra: un pago raíz por transferencia, posterior al corte, que todavía no es de ninguna.
$b$),
    -- Entra: un saldo a favor ya aplicado, sólo al corregirlo.
    ('public._transferencia_a_verificar()',
     $a$     OR COALESCE(NEW.de_saldo_a_favor, false)
$a$,
     $b$     OR (TG_OP = 'INSERT' AND COALESCE(NEW.de_saldo_a_favor, false))
$b$),
    ('public._transferencia_a_verificar()',
     $a$    RETURNING id INTO v_id;
  ELSE$a$,
     $b$    RETURNING id INTO v_id;
    -- Corregido después que su pedazo: entra con todo lo que ya es transferencia.
    IF TG_OP = 'UPDATE' THEN
      UPDATE transferencias_verificacion t
         SET monto = t.monto + COALESCE((SELECT sum(p.monto) FROM pagos p
                                          WHERE p.pago_origen_id = NEW.id AND p.id <> NEW.id AND p.forma_pago = 'transferencia'), 0)
       WHERE t.id = v_id;
    END IF;
  ELSE$b$)
  ) AS t(f, viejo, nuevo) LOOP
    v_def := pg_get_functiondef(r.f::regprocedure);
    v_n := (length(v_def) - length(replace(v_def, r.viejo, ''))) / length(r.viejo);
    IF v_n <> 1 THEN
      RAISE EXCEPTION 'mig transferencias · el ancla aparece % veces en %: %', v_n, r.f, left(r.viejo, 80);
    END IF;
    EXECUTE replace(v_def, r.viejo, r.nuevo);
  END LOOP;
END
$parches$;

NOTIFY pgrst, 'reload schema';

COMMIT;
