-- =========================================================================
-- 581 · EXCEPCIONES A LA COMPRA MÍNIMA Y AL CARGO DE ENVÍO (#1656, tarjeta T12 de #1690)
--
-- Va DESPUÉS de 576_ola3_bot_red_de_abajo.sql (Bot-B8): parchea el bot sobre ese cuerpo.
-- Ensayo: scripts/test-excepciones-minimo-envio-1656.sql (falla sin esta migración;
-- ENSAYO OK con ella). Se aplica en LF.
--
-- Decisiones del dueño (D4 de #1677): D4a «1» — las dos formas:
--   · Por cliente: dos marcas, «sin compra mínima» (clientes.sin_compra_minima) y «sin
--     cargo de envío» (clientes.sin_cargo_envio), por separado. Sólo las cambia el admin
--     (trg_clientes_excepciones_solo_admin, como el comodín). Valen en el alta de la app,
--     en la cola sin señal (pasa por la misma RPC) y en el bot.
--   · Por venta: el admin, al cargar el pedido, lo exceptúa del mínimo, del envío o de los
--     dos (p_excepcion de crear_pedido_completo y crear_pedido_idempotente). Queda anotado
--     quién y cuándo (pedidos.excepcion_por / excepcion_at) y el motivo.
--   D4b «1» (07/12): el motivo es obligatorio. Una venta exceptuada sin motivo (vacío o en
--   blanco) se rechaza con su mensaje, y el CHECK pedidos_excepcion_venta_anotada lo cierra.
--   D4c «1» (07/12): sólo el admin exceptúa una venta, el encargado no (es_admin(), que ya
--   mira activo; la opción no se le muestra a quien no es admin).
--   D4d (07/12), con sus palabras: «Sin compra mínima sí paga envío. Con ambas habilitadas
--   no paga envío». Las dos marcas son independientes: sólo «sin compra mínima» paga el envío
--   de siempre (en escalas, bajo el mínimo, como el tramo del medio: mínimo $ 10.000, gratis
--   desde $ 30.000, envío $ 500, una compra de $ 4.000 entra y paga $ 500); con «sin cargo de
--   envío», sola o con la otra, no paga; y «sin cargo de envío» sola no saca el mínimo. Vale
--   igual para la excepción de la venta. La regla es _cargo_envio_con_excepcion.
--
-- Cómo queda en el pedido: pedidos.excepcion_minimo y pedidos.excepcion_envio dicen de dónde
-- vino cada una ('cliente' o 'venta'; NULL = sin excepción). Un pedido exceptuado del envío
-- nace con cargo 0 y cargo_envio_estado 'no_aplica': cargo_tras_edicion no recalcula nunca un
-- 'no_aplica', así que la edición no le agrega el envío. El mínimo ya no se mira al editar
-- (trampa 8: rige el alta). El cambio de cliente conserva el cargo del pedido original (lo
-- fuerza cambiar_cliente_pedido) y copia su excepción al pedido nuevo. El vale blanco no tiene
-- mínimo ni envío y no anota nada. Las marcas del cliente rigen el alta: marcar o desmarcar
-- a un cliente no cambia sus pedidos que ya existen.
--
-- Cambia la firma de crear_pedido_completo y crear_pedido_idempotente (un parámetro más al
-- final, con DEFAULT NULL): se crea la nueva y se borra la vieja en la misma transacción, así
-- PostgREST no ve dos sobrecargas (PGRST203). Un bundle viejo del PWA, que no manda
-- p_excepcion, resuelve a la nueva por el DEFAULT.
--
-- Revertir: crear de nuevo las dos firmas viejas desde los md5 de la premisa (sin
-- p_excepcion), borrar las nuevas, volver guardar_cliente y el bot a su cuerpo, DROP TRIGGER
-- trg_clientes_excepciones_solo_admin y su función, DROP de _cargo_envio_con_excepcion y de las
-- columnas nuevas.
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
-- Premisas: los cuerpos vivos de producción en la 580 (después de la 575 y la 580 de rendición y de Bot-B8, 576).
-- ---------------------------------------------------------------------------
DO $premisas$
DECLARE
  r record;
  v text;
BEGIN
  FOR r IN SELECT * FROM (VALUES
    ('public.crear_pedido_completo(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid)', '18a774b42cba9bcb9cbfb7fbee0f0680'),
    ('public.crear_pedido_idempotente(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,text)', '153a687adf8278c7a5c1ae9c3872e4ed'),
    ('public.guardar_cliente(jsonb)', '4e291fa6c77c1406bad58400b493d70b'),
    ('public.cambiar_tipo_factura_pedido(bigint,character varying,uuid)', 'e89c546485841fe2373cc572c64b2cfa'),
    ('public.auditoria_definer_sin_rol()', '33af32ca1e9116e6dca510a20d00704a'),
    -- Con Bot-B8 (576) ya aplicada.
    ('public.crear_pedido_completo_bot(uuid,uuid)', '4f3a4932427cf745c0f647799fe89a47')
  ) AS t(f, h) LOOP
    IF to_regprocedure(r.f) IS NULL THEN
      RAISE EXCEPTION 'mig 581 · % no existe: rehacer sobre lo vigente', r.f;
    END IF;
    IF r.h IS NULL THEN CONTINUE; END IF;
    SELECT md5(prosrc) INTO v FROM pg_proc WHERE oid = r.f::regprocedure;
    IF v IS DISTINCT FROM r.h THEN
      RAISE EXCEPTION 'mig 581 · % cambió desde que se leyó (md5 %): rehacer sobre el cuerpo vigente', r.f, v;
    END IF;
  END LOOP;
  IF position('Tu usuario no es de la sucursal de este pedido' IN
              (SELECT prosrc FROM pg_proc WHERE oid = 'public.crear_pedido_completo_bot(uuid,uuid)'::regprocedure)) = 0 THEN
    RAISE EXCEPTION 'mig 581 · falta Bot-B8 (576_ola3_bot_red_de_abajo.sql): aplicarla antes';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute
              WHERE attrelid IN ('public.clientes'::regclass, 'public.pedidos'::regclass)
                AND attname IN ('sin_compra_minima', 'sin_cargo_envio', 'excepcion_minimo', 'excepcion_envio',
                                'excepcion_por', 'excepcion_at', 'excepcion_motivo')
                AND NOT attisdropped)
     OR to_regprocedure('public.crear_pedido_completo(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,jsonb)') IS NOT NULL
     OR to_regprocedure('public.crear_pedido_idempotente(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,text,jsonb)') IS NOT NULL
     OR to_regprocedure('public.clientes_excepciones_solo_admin()') IS NOT NULL
     OR to_regprocedure('public._cargo_envio_con_excepcion(numeric,bigint,text,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'mig 581 · ya hay algo de #1656 en la base: rehacer sobre lo vigente';
  END IF;
END
$premisas$;

-- Reemplaza un ancla que tiene que aparecer exactamente p_n veces.
CREATE FUNCTION pg_temp.parche(p_def text, p_ancla text, p_nuevo text, p_n int, p_que text)
RETURNS text LANGUAGE plpgsql AS $f$
DECLARE
  v_n int := (length(p_def) - length(replace(p_def, p_ancla, ''))) / length(p_ancla);
BEGIN
  IF v_n <> p_n THEN
    RAISE EXCEPTION 'mig 581 · %: el ancla aparece % vez/veces y se esperaba %', p_que, v_n, p_n;
  END IF;
  RETURN replace(p_def, p_ancla, p_nuevo);
END
$f$;

-- =========================================================================
-- 1 · Las marcas del cliente
-- =========================================================================
ALTER TABLE public.clientes
  ADD COLUMN sin_compra_minima boolean NOT NULL DEFAULT false,
  ADD COLUMN sin_cargo_envio   boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.clientes.sin_compra_minima IS
  '#1656 (decisión del dueño D4a): sus pedidos no tienen compra mínima. Sólo la cambia el admin (trg_clientes_excepciones_solo_admin). Rige el alta.';
COMMENT ON COLUMN public.clientes.sin_cargo_envio IS
  '#1656 (decisión del dueño D4a): sus pedidos no pagan cargo de envío. Sólo la cambia el admin (trg_clientes_excepciones_solo_admin). Rige el alta.';

-- Mismo molde que clientes_comodin_solo_admin: el server y las DEFINER no pasan por acá.
CREATE FUNCTION public.clientes_excepciones_solo_admin()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF current_user <> 'authenticated' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF (NEW.sin_compra_minima OR NEW.sin_cargo_envio) AND NOT es_admin() THEN
      RAISE EXCEPTION 'Sólo un administrador puede dejar a un cliente sin compra mínima o sin cargo de envío'
        USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;

  IF (NEW.sin_compra_minima IS DISTINCT FROM OLD.sin_compra_minima
      OR NEW.sin_cargo_envio IS DISTINCT FROM OLD.sin_cargo_envio)
     AND NOT es_admin() THEN
    RAISE EXCEPTION 'Sólo un administrador puede cambiar si un cliente tiene compra mínima o cargo de envío'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

-- Una función de trigger no necesita EXECUTE para nadie (CLAUDE.md).
REVOKE ALL ON FUNCTION public.clientes_excepciones_solo_admin() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER trg_clientes_excepciones_solo_admin
  BEFORE INSERT OR UPDATE OF sin_compra_minima, sin_cargo_envio ON public.clientes
  FOR EACH ROW EXECUTE FUNCTION public.clientes_excepciones_solo_admin();

-- guardar_cliente (INVOKER: el trigger de arriba corre) acepta las dos marcas.
DO $gc$
DECLARE
  v_def text := pg_get_functiondef('public.guardar_cliente(jsonb)'::regprocedure);
BEGIN
  v_def := pg_temp.parche(v_def,
$a$    'place_id', 'es_comodin'];
$a$,
$a$    'place_id', 'es_comodin', 'sin_compra_minima', 'sin_cargo_envio'];  -- #1656
$a$,
    1, 'guardar_cliente (c_campos)');
  EXECUTE v_def;
END
$gc$;

-- =========================================================================
-- El envío de un pedido con excepciones (D4d, decisión del dueño del 07/12)
-- =========================================================================
-- «Sin compra mínima sí paga envío. Con ambas habilitadas no paga envío.» Las dos marcas son
-- independientes:
--   · exceptuado del envío (sólo eso, o con el mínimo): 0;
--   · exceptuado sólo del mínimo: el envío de siempre. En escalas, un pedido bajo el mínimo
--     (que sin la excepción se rechazaba) paga como el tramo del medio: hasta el envío gratis.
--     Mínimo $ 10.000, gratis desde $ 30.000, envío $ 500: $ 4.000 entra y paga $ 500. En
--     cargo ya pagaba bajo el mínimo, y bloquear no cobra envío;
--   · sin excepciones: pedido_cargo_envio, igual que antes.
-- Lo usan el alta (crear_pedido_completo), el bot y el VB → ZZ/FC; su espejo es
-- cargoEnvioConExcepcion (src/utils/montoMinimo.ts y _shared/pricing/cargoEnvio.ts).
-- Sólo de server: la llaman funciones DEFINER.
CREATE FUNCTION public._cargo_envio_con_excepcion(p_total numeric, p_sucursal_id bigint,
                                                  p_exc_minimo text, p_exc_envio text)
RETURNS numeric
LANGUAGE plpgsql
STABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_cargo numeric;
  v_pol   public.politicas_comerciales%ROWTYPE;
BEGIN
  IF p_exc_envio IS NOT NULL THEN
    RETURN 0;
  END IF;
  v_cargo := public.pedido_cargo_envio(p_total, p_sucursal_id);
  IF p_exc_minimo IS NULL THEN
    RETURN v_cargo;
  END IF;
  -- Un cargo forzado (el cambio de cliente) o el mínimo omitido ya los resolvió
  -- pedido_cargo_envio.
  IF NULLIF(current_setting('app.cargo_envio_forzado', true), '') IS NOT NULL
     OR COALESCE(current_setting('app.omitir_minimo_pedido', true), '') = '1' THEN
    RETURN v_cargo;
  END IF;
  SELECT * INTO v_pol FROM public.politicas_comerciales WHERE sucursal_id = p_sucursal_id;
  IF NOT FOUND OR v_pol.modo_minimo_pedido IS DISTINCT FROM 'escalas' THEN
    RETURN v_cargo;
  END IF;
  -- Escalas sin el mínimo: paga desde el primer peso hasta el envío gratis.
  RETURN public.cargo_envio_pedido_puro(p_total, 'escalas', 0, v_pol.monto_envio_gratis,
                                        v_pol.cargo_envio_pedido);
END;
$$;

REVOKE ALL ON FUNCTION public._cargo_envio_con_excepcion(numeric, bigint, text, text)
  FROM PUBLIC, anon, authenticated;

-- =========================================================================
-- 2 · La excepción anotada en el pedido
-- =========================================================================
ALTER TABLE public.pedidos
  ADD COLUMN excepcion_minimo text,
  ADD COLUMN excepcion_envio  text,
  ADD COLUMN excepcion_por    uuid,
  ADD COLUMN excepcion_at     timestamptz,
  ADD COLUMN excepcion_motivo text;

-- Sin FK a perfiles a propósito: pedidos ya tiene varias, y una más rompe los embeds
-- pedidos → perfiles que no nombran su relación (trampa 5 de CLAUDE.md).
ALTER TABLE public.pedidos
  ADD CONSTRAINT pedidos_excepcion_minimo_check
    CHECK (excepcion_minimo IS NULL OR excepcion_minimo IN ('cliente', 'venta')) NOT VALID,
  ADD CONSTRAINT pedidos_excepcion_envio_check
    CHECK (excepcion_envio IS NULL OR excepcion_envio IN ('cliente', 'venta')) NOT VALID,
  -- La de una venta dice quién, cuándo y por qué (D4b, decisión del dueño del 07/12: el
  -- motivo es obligatorio; en blanco, también con tabs o saltos de línea, no vale).
  ADD CONSTRAINT pedidos_excepcion_venta_anotada
    CHECK ((excepcion_minimo IS DISTINCT FROM 'venta' AND excepcion_envio IS DISTINCT FROM 'venta')
           OR (excepcion_por IS NOT NULL AND excepcion_at IS NOT NULL
               AND NULLIF(btrim(excepcion_motivo, E' \t\n\r'), '') IS NOT NULL)) NOT VALID,
  -- Exceptuado del envío ⇒ sin cargo.
  ADD CONSTRAINT pedidos_excepcion_envio_sin_cargo
    CHECK (excepcion_envio IS NULL OR cargo_envio = 0) NOT VALID;
ALTER TABLE public.pedidos VALIDATE CONSTRAINT pedidos_excepcion_minimo_check;
ALTER TABLE public.pedidos VALIDATE CONSTRAINT pedidos_excepcion_envio_check;
ALTER TABLE public.pedidos VALIDATE CONSTRAINT pedidos_excepcion_venta_anotada;
ALTER TABLE public.pedidos VALIDATE CONSTRAINT pedidos_excepcion_envio_sin_cargo;

COMMENT ON COLUMN public.pedidos.excepcion_minimo IS
  '#1656: el pedido no tuvo compra mínima. ''cliente'' (la marca del cliente al darlo de alta) o ''venta'' (la exceptuó el admin al cargarlo). Lo escribe sólo el alta (sin grant de UPDATE).';
COMMENT ON COLUMN public.pedidos.excepcion_envio IS
  '#1656: el pedido no pagó cargo de envío (nace con cargo 0 y estado no_aplica). ''cliente'' o ''venta'', como excepcion_minimo.';
COMMENT ON COLUMN public.pedidos.excepcion_por IS
  '#1656: el admin que exceptuó la venta (sólo con ''venta'').';
COMMENT ON COLUMN public.pedidos.excepcion_motivo IS
  '#1656 (decisión del dueño D4b, 07/12): por qué el admin exceptuó la venta. Obligatorio.';

-- =========================================================================
-- 3 · crear_pedido_completo con p_excepcion
-- =========================================================================
DO $alta$
DECLARE
  v_def text := pg_get_functiondef('public.crear_pedido_completo(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid)'::regprocedure);
BEGIN
  v_def := pg_temp.parche(v_def,
$a$p_preventista_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb$a$,
$a$p_preventista_id uuid DEFAULT NULL::uuid, p_excepcion jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb$a$,
    1, 'crear_pedido_completo (firma)');

  v_def := pg_temp.parche(v_def,
$a$  v_tipo_factura TEXT := COALESCE(p_tipo_factura, 'ZZ');
$a$,
$a$  v_tipo_factura TEXT := COALESCE(p_tipo_factura, 'ZZ');
  -- #1656: de dónde viene cada excepción ('cliente' o 'venta'; NULL = no hay).
  v_exc_minimo TEXT;
  v_exc_envio  TEXT;
  v_exc_por    UUID;
  v_exc_at     TIMESTAMPTZ;
  v_exc_motivo TEXT;
$a$,
    1, 'crear_pedido_completo (variables)');

  v_def := pg_temp.parche(v_def,
$a$    v_cargo_envio := public.pedido_cargo_envio(v_total_calc, v_sucursal); -- mig 389 (#1220)
    v_cargo_estado := public._cargo_envio_estado_alta(v_cargo_envio, v_sucursal); -- cargo_1_base
    v_motivo_minimo := public.pedido_incumple_minimo(v_total_calc, v_sucursal);
$a$,
$a$    -- #1656 (decisión del dueño D4a): las excepciones a la compra mínima y al envío.
    IF NULLIF(current_setting('app.cambio_cliente_desde', true), '') IS NOT NULL THEN
      -- El cambio de cliente recrea un pedido que ya existía: conserva su excepción (y su
      -- cargo, que fuerza cambiar_cliente_pedido), no la del cliente nuevo.
      SELECT o.excepcion_minimo, o.excepcion_envio, o.excepcion_por, o.excepcion_at, o.excepcion_motivo
        INTO v_exc_minimo, v_exc_envio, v_exc_por, v_exc_at, v_exc_motivo
        FROM pedidos o
       WHERE o.id = NULLIF(current_setting('app.cambio_cliente_desde', true), '')::bigint;
    ELSE
      -- Por cliente: sus marcas, que pone sólo el admin.
      SELECT CASE WHEN c.sin_compra_minima THEN 'cliente' END,
             CASE WHEN c.sin_cargo_envio THEN 'cliente' END
        INTO v_exc_minimo, v_exc_envio
        FROM clientes c
       WHERE c.id = p_cliente_id AND c.sucursal_id = v_sucursal;
      -- Por venta: la pone sólo el admin al cargar el pedido, el encargado no (D4c), con su
      -- motivo obligatorio (D4b); decisiones del dueño del 07/12. es_admin() ya mira activo
      -- (#1474).
      IF jsonb_typeof(p_excepcion) = 'object'
         AND (p_excepcion->'minimo' = 'true'::jsonb OR p_excepcion->'envio' = 'true'::jsonb) THEN
        IF NOT COALESCE(public.es_admin(), false) THEN
          RETURN jsonb_build_object('success', false, 'errores', jsonb_build_array(
            'Sólo un administrador puede exceptuar una venta de la compra mínima o del cargo de envío. El pedido no se creó.'));
        END IF;
        v_exc_motivo := NULLIF(btrim(p_excepcion->>'motivo', E' \t\n\r'), '');
        IF v_exc_motivo IS NULL THEN
          RETURN jsonb_build_object('success', false, 'errores', jsonb_build_array(
            'Para exceptuar la venta de la compra mínima o del envío, escribí el motivo. El pedido no se creó.'));
        END IF;
        IF p_excepcion->'minimo' = 'true'::jsonb THEN
          v_exc_minimo := COALESCE(v_exc_minimo, 'venta');
        END IF;
        IF p_excepcion->'envio' = 'true'::jsonb THEN
          v_exc_envio := COALESCE(v_exc_envio, 'venta');
        END IF;
        IF 'venta' IN (v_exc_minimo, v_exc_envio) THEN
          v_exc_por := p_usuario_id;
          v_exc_at  := now();
        ELSE
          -- Las dos ya venían del cliente: la venta no agrega nada que anotar.
          v_exc_motivo := NULL;
        END IF;
      END IF;
    END IF;

    -- mig 389 (#1220); #1656 (D4d): el envío con las excepciones.
    v_cargo_envio := public._cargo_envio_con_excepcion(v_total_calc, v_sucursal, v_exc_minimo, v_exc_envio);
    -- #1656: exceptuado del envío nace 'no_aplica', que la edición no recalcula nunca.
    v_cargo_estado := CASE WHEN v_exc_envio IS NOT NULL THEN 'no_aplica'
                           ELSE public._cargo_envio_estado_alta(v_cargo_envio, v_sucursal) END; -- cargo_1_base
    v_motivo_minimo := CASE WHEN v_exc_minimo IS NOT NULL THEN NULL
                            ELSE public.pedido_incumple_minimo(v_total_calc, v_sucursal) END;
$a$,
    1, 'crear_pedido_completo (excepciones)');

  v_def := pg_temp.parche(v_def,
$a$sucursal_id, cargo_envio, cargo_envio_estado)
  VALUES ($a$,
$a$sucursal_id, cargo_envio, cargo_envio_estado,
                       excepcion_minimo, excepcion_envio, excepcion_por, excepcion_at, excepcion_motivo) -- #1656
  VALUES ($a$,
    1, 'crear_pedido_completo (INSERT, columnas)');
  v_def := pg_temp.parche(v_def,
$a$v_sucursal, v_cargo_envio, v_cargo_estado)
  RETURNING id INTO v_pedido_id;
$a$,
$a$v_sucursal, v_cargo_envio, v_cargo_estado,
          v_exc_minimo, v_exc_envio, v_exc_por, v_exc_at, v_exc_motivo)
  RETURNING id INTO v_pedido_id;
$a$,
    1, 'crear_pedido_completo (INSERT, valores)');

  EXECUTE v_def;
END
$alta$;

DROP FUNCTION public.crear_pedido_completo(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid);
REVOKE ALL ON FUNCTION public.crear_pedido_completo(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crear_pedido_completo(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,jsonb) TO authenticated, service_role;

-- =========================================================================
-- 4 · crear_pedido_idempotente (la cola sin señal) pasa p_excepcion
-- =========================================================================
DO $idem$
DECLARE
  v_def text := pg_get_functiondef('public.crear_pedido_idempotente(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,text)'::regprocedure);
BEGIN
  v_def := pg_temp.parche(v_def,
$a$p_offline_id text DEFAULT NULL::text)
 RETURNS jsonb$a$,
$a$p_offline_id text DEFAULT NULL::text, p_excepcion jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb$a$,
    1, 'crear_pedido_idempotente (firma)');
  v_def := pg_temp.parche(v_def,
$a$    p_fecha_entrega_programada, p_preventista_id
  );$a$,
$a$    p_fecha_entrega_programada, p_preventista_id, p_excepcion -- #1656
  );$a$,
    1, 'crear_pedido_idempotente (llamada)');
  EXECUTE v_def;
END
$idem$;

DROP FUNCTION public.crear_pedido_idempotente(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,text);
REVOKE ALL ON FUNCTION public.crear_pedido_idempotente(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,text,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.crear_pedido_idempotente(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,text,jsonb) TO authenticated, service_role;

-- =========================================================================
-- 5 · El bot: las marcas del cliente (el bot no exceptúa ventas)
-- =========================================================================
DO $bot$
DECLARE
  v_def text := pg_get_functiondef('public.crear_pedido_completo_bot(uuid,uuid)'::regprocedure);
BEGIN
  v_def := pg_temp.parche(v_def,
$a$  v_saldo_favor JSONB := '{}'::JSONB;
BEGIN
$a$,
$a$  v_saldo_favor JSONB := '{}'::JSONB;
  -- #1656: las marcas del cliente ('cliente' o NULL).
  v_exc_minimo TEXT;
  v_exc_envio  TEXT;
BEGIN
$a$,
    1, 'crear_pedido_completo_bot (variables)');

  v_def := pg_temp.parche(v_def,
$a$    v_cargo_envio := public.pedido_cargo_envio(v_total_calc, v_pendiente.sucursal_id); -- mig 389 (#1220)
    v_motivo_minimo := public.pedido_incumple_minimo(v_total_calc, v_pendiente.sucursal_id);
$a$,
$a$    -- #1656 (decisión del dueño D4a): las marcas del cliente, como crear_pedido_completo.
    -- La vista previa (previsualizar_pedido) las aplica igual, así cargo_mostrado coincide.
    SELECT CASE WHEN c.sin_compra_minima THEN 'cliente' END,
           CASE WHEN c.sin_cargo_envio THEN 'cliente' END
      INTO v_exc_minimo, v_exc_envio
      FROM clientes c
     WHERE c.id = v_pendiente.cliente_id AND c.sucursal_id = v_pendiente.sucursal_id;
    -- mig 389 (#1220); #1656 (D4d): el envío con las marcas, como crear_pedido_completo.
    v_cargo_envio := public._cargo_envio_con_excepcion(v_total_calc, v_pendiente.sucursal_id,
                                                       v_exc_minimo, v_exc_envio);
    v_motivo_minimo := CASE WHEN v_exc_minimo IS NOT NULL THEN NULL
                            ELSE public.pedido_incumple_minimo(v_total_calc, v_pendiente.sucursal_id) END;
$a$,
    1, 'crear_pedido_completo_bot (excepciones)');

  v_def := pg_temp.parche(v_def,
$a$    estado_pago, fecha_entrega_programada, sucursal_id, canal, cargo_envio, cargo_envio_estado
  )$a$,
$a$    estado_pago, fecha_entrega_programada, sucursal_id, canal, cargo_envio, cargo_envio_estado,
    excepcion_minimo, excepcion_envio -- #1656
  )$a$,
    1, 'crear_pedido_completo_bot (INSERT, columnas)');
  v_def := pg_temp.parche(v_def,
$a$    public._cargo_envio_estado_alta(v_cargo_envio, v_pendiente.sucursal_id) -- cargo_1_base
  )$a$,
$a$    CASE WHEN v_exc_envio IS NOT NULL THEN 'no_aplica' -- #1656
         ELSE public._cargo_envio_estado_alta(v_cargo_envio, v_pendiente.sucursal_id) END, -- cargo_1_base
    v_exc_minimo, v_exc_envio
  )$a$,
    1, 'crear_pedido_completo_bot (INSERT, valores)');
  EXECUTE v_def;
END
$bot$;

-- =========================================================================
-- cambiar_tipo_factura_pedido · VB → ZZ/FC respeta la excepción del envío
-- =========================================================================
-- El paso de VB a ZZ/FC recalcula el envío con la política de hoy (#1520 VTA-10). Un pedido
-- que nació con excepciones las conserva: exceptuado del envío vuelve sin envío (si no,
-- cargo_envio > 0 con excepcion_envio rompe pedidos_excepcion_envio_sin_cargo y el pedido
-- queda trabado en VB), y exceptuado sólo del mínimo paga el envío como en el alta (D4d).
DO $tipo$
DECLARE
  v_def text := pg_get_functiondef('public.cambiar_tipo_factura_pedido(bigint,character varying,uuid)'::regprocedure);
BEGIN
  v_def := pg_temp.parche(v_def,
$a$      v_cargo_estado := public._cargo_envio_estado_alta(v_cargo_envio, v_sucursal);
$a$,
$a$      v_cargo_estado := public._cargo_envio_estado_alta(v_cargo_envio, v_sucursal);
      -- #1656: el pedido exceptuado del envío vuelve sin envío, y el exceptuado sólo del
      -- mínimo paga el envío como en el alta (D4d, decisión del dueño del 07/12).
      DECLARE
        v_exc_minimo_1656 text;
        v_exc_envio_1656  text;
      BEGIN
        SELECT pe.excepcion_minimo, pe.excepcion_envio INTO v_exc_minimo_1656, v_exc_envio_1656
          FROM pedidos pe WHERE pe.id = p_pedido_id;
        IF v_exc_envio_1656 IS NOT NULL THEN
          v_cargo_envio  := 0;
          v_cargo_estado := 'no_aplica';
        ELSIF v_exc_minimo_1656 IS NOT NULL THEN
          v_cargo_envio  := COALESCE(public._cargo_envio_con_excepcion(round(v_total, 2), v_sucursal,
                                                                       v_exc_minimo_1656, NULL), 0);
          v_cargo_estado := public._cargo_envio_estado_alta(v_cargo_envio, v_sucursal);
        END IF;
      END;
$a$,
    1, 'cambiar_tipo_factura_pedido (VB a ZZ/FC con excepción del envío)');
  EXECUTE v_def;
END
$tipo$;

-- =========================================================================
-- SEG-A · la excepción de crear_pedido_idempotente sigue a su firma y su cuerpo nuevos
-- =========================================================================
-- auditoria_definer_sin_rol exime por firma + md5(prosrc). La idempotente delega el rol en
-- crear_pedido_completo; cambió de firma (p_excepcion) y de cuerpo.
DO $sega$
DECLARE
  v_def text := pg_get_functiondef('public.auditoria_definer_sin_rol()'::regprocedure);
  v_md5 text := (SELECT md5(prosrc) FROM pg_proc
                  WHERE oid = 'public.crear_pedido_idempotente(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,text,jsonb)'::regprocedure);
BEGIN
  v_def := pg_temp.parche(v_def,
    'crear_pedido_idempotente(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,text)''',
    'crear_pedido_idempotente(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,text,jsonb)''',
    1, 'auditoria_definer_sin_rol (firma)');
  v_def := pg_temp.parche(v_def, '''153a687adf8278c7a5c1ae9c3872e4ed''', quote_literal(v_md5),
    1, 'auditoria_definer_sin_rol (md5)');
  EXECUTE v_def;
END
$sega$;

-- ---------------------------------------------------------------------------
-- Poscondiciones
-- ---------------------------------------------------------------------------
DO $post$
DECLARE
  r record;
BEGIN
  -- Una sola firma de cada RPC del alta (PGRST203), y las viejas no están.
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
         AND proname IN ('crear_pedido_completo', 'crear_pedido_idempotente')) <> 2
     OR to_regprocedure('public.crear_pedido_completo(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,jsonb)') IS NULL
     OR to_regprocedure('public.crear_pedido_idempotente(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'mig 581 · las firmas del alta no quedaron como se esperaba';
  END IF;

  FOR r IN SELECT * FROM (VALUES
    ('public.crear_pedido_completo(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,jsonb)', 'v_exc_envio IS NOT NULL', 1),
    ('public.crear_pedido_completo(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,jsonb)', 'public._cargo_envio_con_excepcion(', 1),
    ('public.crear_pedido_completo(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,jsonb)', 'COALESCE(public.es_admin(), false)', 1),
    ('public.cambiar_tipo_factura_pedido(bigint,character varying,uuid)', 'public._cargo_envio_con_excepcion(', 1),
    ('public.crear_pedido_completo(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,jsonb)', 'excepcion_minimo, excepcion_envio, excepcion_por', 1),
    ('public.crear_pedido_idempotente(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,text,jsonb)', 'p_preventista_id, p_excepcion', 1),
    ('public.crear_pedido_completo_bot(uuid,uuid)', 'v_exc_envio IS NOT NULL', 1),
    ('public.crear_pedido_completo_bot(uuid,uuid)', 'public._cargo_envio_con_excepcion(', 1),
    ('public.crear_pedido_completo_bot(uuid,uuid)', 'Tu usuario no es de la sucursal de este pedido', 1),
    ('public.guardar_cliente(jsonb)', '''sin_compra_minima'', ''sin_cargo_envio''', 1)
  ) AS t(f, marca, n) LOOP
    IF (SELECT (length(prosrc) - length(replace(prosrc, r.marca, ''))) / length(r.marca)
          FROM pg_proc WHERE oid = r.f::regprocedure) <> r.n THEN
      RAISE EXCEPTION 'mig 581 · el parche de % no entró (% debía aparecer % veces)', r.f, r.marca, r.n;
    END IF;
  END LOOP;

  -- Seguridad y permisos: las del alta, DEFINER y para authenticated; el bot sólo server;
  -- guardar_cliente sigue INVOKER; nada para anon; todas con pg_temp.
  FOR r IN SELECT * FROM (VALUES
      ('public.crear_pedido_completo(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,jsonb)', true, true),
      ('public.crear_pedido_idempotente(bigint,numeric,uuid,jsonb,text,text,text,date,text,numeric,numeric,date,uuid,text,jsonb)', true, true),
      ('public.crear_pedido_completo_bot(uuid,uuid)', true, false),
      ('public.guardar_cliente(jsonb)', false, true)
    ) AS t(f, definer, api) LOOP
    IF (SELECT prosecdef FROM pg_proc WHERE oid = r.f::regprocedure) <> r.definer
       OR has_function_privilege('anon', r.f, 'EXECUTE')
       OR has_function_privilege('authenticated', r.f, 'EXECUTE') IS DISTINCT FROM r.api
       OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = r.f::regprocedure
                       AND EXISTS (SELECT 1 FROM unnest(proconfig) c WHERE c ~ '^search_path=.*pg_temp$')) THEN
      RAISE EXCEPTION 'mig 581 · % cambió de seguridad, de permisos o de search_path', r.f;
    END IF;
  END LOOP;
  IF has_function_privilege('authenticated', 'public.clientes_excepciones_solo_admin()', 'EXECUTE')
     OR has_function_privilege('anon', 'public.clientes_excepciones_solo_admin()', 'EXECUTE') THEN
    RAISE EXCEPTION 'mig 581 · la función del trigger quedó con EXECUTE para la API';
  END IF;
  -- El envío con excepciones es sólo de server, INVOKER y con pg_temp.
  IF has_function_privilege('authenticated', 'public._cargo_envio_con_excepcion(numeric,bigint,text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public._cargo_envio_con_excepcion(numeric,bigint,text,text)', 'EXECUTE')
     OR (SELECT prosecdef FROM pg_proc WHERE oid = 'public._cargo_envio_con_excepcion(numeric,bigint,text,text)'::regprocedure)
     OR NOT EXISTS (SELECT 1 FROM pg_proc WHERE oid = 'public._cargo_envio_con_excepcion(numeric,bigint,text,text)'::regprocedure
                     AND proconfig @> ARRAY['search_path=public, pg_temp']) THEN
    RAISE EXCEPTION 'mig 581 · _cargo_envio_con_excepcion quedó con EXECUTE para la API o sin su search_path';
  END IF;
  -- D4d, en números: escalas mínimo 10.000, gratis 30.000, envío 500.
  IF public.cargo_envio_pedido_puro(4000, 'escalas', 0, 30000, 500) <> 500
     OR public.cargo_envio_pedido_puro(30000, 'escalas', 0, 30000, 500) <> 0 THEN
    RAISE EXCEPTION 'mig 581 · la cuenta del envío sin mínimo no da lo que decidió el dueño';
  END IF;

  -- Las columnas nuevas de pedidos no se escriben por REST (UPDATE de pedidos va por columna).
  IF has_column_privilege('authenticated', 'public.pedidos', 'excepcion_envio', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.pedidos', 'excepcion_minimo', 'UPDATE')
     OR has_column_privilege('authenticated', 'public.pedidos', 'excepcion_motivo', 'UPDATE')
     OR has_column_privilege('anon', 'public.pedidos', 'excepcion_envio', 'SELECT') THEN
    RAISE EXCEPTION 'mig 581 · las columnas de la excepción del pedido quedaron escribibles por la API';
  END IF;

  -- SEG-A no ve ninguna definer sin guard de rol.
  IF (SELECT count(*) FROM public.auditoria_definer_sin_rol()) <> 0 THEN
    RAISE EXCEPTION 'mig 581 · SEG-A ve definers sin guard de rol';
  END IF;
  IF (SELECT (length(prosrc) - length(replace(prosrc, 'exceptuado del envío vuelve sin envío', ''))) / length('exceptuado del envío vuelve sin envío')
        FROM pg_proc WHERE oid = 'public.cambiar_tipo_factura_pedido(bigint,character varying,uuid)'::regprocedure) <> 1 THEN
    RAISE EXCEPTION 'mig 581 · el parche de cambiar_tipo_factura_pedido no entró';
  END IF;

  -- PRECIO-A sigue en 0 (el alta recreada conserva el piso).
  IF public.auditoria_funciones_pedido_items_sin_piso() <> 0 THEN
    RAISE EXCEPTION 'mig 581 · PRECIO-A ve % función(es) sin piso', public.auditoria_funciones_pedido_items_sin_piso();
  END IF;
END
$post$;

COMMIT;
